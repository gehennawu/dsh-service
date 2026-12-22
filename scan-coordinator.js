import { lstat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { setImmediate as yieldLoop, setTimeout as pause } from 'node:timers/promises'

// 各阶段共用预算；预览、执行等未提供预算的路径只使用实时 lstat。
// `cache:false` 供清理预检/提交使用：复用预算的条目上限、让出、超时与取消，但不复用 stat 缓存——
// 删除前的身份复核必须基于实时 lstat。
export function createScanControl(budget, baseSignal, { cache = true } = {}) {
  const signals = [baseSignal, budget?.signal].filter(Boolean)
  const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0]
  const background = budget?.background === true
  const check = () => signal?.throwIfAborted()
  let ticks = 0
  return {
    signal, background, check,
    concurrency: background ? 4 : 16,
    pluginConcurrency: background ? 4 : 8,
    async step() {
      check()
      if (budget?.step) await budget.step()
      else if (++ticks % 256 === 0) await yieldLoop()
      check()
    },
    async stat(path) {
      check()
      try { return await (cache && budget?.stat ? budget.stat(path) : lstat(path)) }
      finally { check() }
    },
  }
}

// 每个插件实例一个名额，取消后要等遍历退出再释放。
export function createScanCoordinator({ timer, limit = 1_000_000, cacheLimit = 32768, readStat = lstat } = {}) {
  let current
  function acquire(kind) {
    if (current) return null
    const controller = new AbortController()
    const { signal } = controller
    const background = kind === 'scheduled'
    const timeout = (background ? 10 : 5) * 60000
    const deadline = Date.now() + timeout
    const expire = () => controller.abort(new Error('scan-timeout'))
    const cancelTimer = timer?.timeout ? timer.timeout(expire, timeout) : (() => {
      const handle = setTimeout(expire, timeout)
      handle.unref()
      return () => clearTimeout(handle)
    })()
    const cache = new Map()
    let entries = 0, gate, pathBytes = 0
    const check = () => {
      if (Date.now() >= deadline) expire()
      signal.throwIfAborted()
    }
    const budget = {
      id: randomUUID(), kind, background, signal,
      async step() {
        check()
        if (++entries > limit) {
          controller.abort(new Error('scan-limit'))
          signal.throwIfAborted()
        }
        // 同一批并发任务共同等待，不允许其他 worker 绕过后台节流。
        if (!gate && entries % (background ? 128 : 256) === 0) {
          gate = (background ? pause(12) : yieldLoop()).finally(() => { gate = undefined })
        }
        if (gate) { await gate; check() }
      },
      async stat(path) {
        check()
        const cached = cache.get(path)
        if (cached) return cached
        const info = await readStat(path)
        check()
        // 只复用同次只读扫描中的文件元数据；目录仍需现场检查，项目单遍无需缓存。
        if (kind !== 'project' && info.isFile() && cache.size < cacheLimit && pathBytes + path.length * 2 <= 8 * 1024 * 1024) {
          cache.set(path, info)
          pathBytes += path.length * 2
        }
        return info
      },
      cancel() { controller.abort(new Error('scan-cancelled')) },
      release() {
        if (current !== budget) return
        cancelTimer?.()
        cache.clear()
        current = undefined
      },
    }
    current = budget
    return budget
  }
  return { acquire, get busy() { return !!current } }
}
