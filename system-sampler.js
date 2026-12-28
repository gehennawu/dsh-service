import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import { win32 } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const pageFileQuery = "$ErrorActionPreference='Stop'; $p=@(Get-CimInstance -ClassName Win32_PageFileUsage | Select-Object AllocatedBaseSize,CurrentUsage); ConvertTo-Json -Compress -InputObject $p"
const bytes = n => Number.isSafeInteger(n) && n >= 0

function linuxCpu(text) {
  const ticks = /^cpu[ \t]+(.+)$/m.exec(text)?.[1].trim().split(/\s+/).slice(0, 8).map(Number)
  if (ticks?.length !== 8 || !ticks.every(bytes)) return null
  // guest 已包含在 user/nice；idle 和 iowait 均不计入执行时间。
  return { source: 'proc', cores: text.match(/^cpu\d+\s/gm)?.length ?? null,
    total: ticks.reduce((a, b) => a + b, 0), idle: ticks[3] + ticks[4] }
}

function nodeCpu(osApi, platform) {
  const cpus = osApi.cpus()
  if (!Array.isArray(cpus) || !cpus.length) return null
  let total = 0, idle = 0
  for (const entry of cpus) {
    const times = entry?.times
    const parts = [times?.user, times?.nice, times?.sys, times?.idle, times?.irq]
    // Windows 的 system 时间已包含中断时间；原始计数不合法时整轮 CPU 不可用。
    if (!parts.every(bytes)) return null
    total += times.user + times.nice + times.sys + times.idle + (platform === 'win32' ? 0 : times.irq)
    idle += times.idle
    if (!bytes(total) || !bytes(idle)) return null
  }
  return { source: 'node', cores: cpus.length, total, idle }
}

function macAvailable(text) {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1])
  const free = Number(/^Pages free:\s+(\d+)\./m.exec(text)?.[1])
  const inactive = Number(/^Pages inactive:\s+(\d+)\./m.exec(text)?.[1])
  // 非活跃页并非全部可回收，界面标示为估算；不重复加计 purgeable。
  return pageSize > 0 ? (free + inactive) * pageSize : NaN
}

const SWAP_UNIT_BYTES = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }

function macSwap(text) {
  if (typeof text !== 'string' || !text) return [NaN, NaN]
  const value = key => {
    const match = new RegExp(`\\b${key}\\s*=\\s*(\\d+(?:\\.\\d+)?)\\s*([BKMGT])\\b`, 'i').exec(text)
    return match ? Math.round(Number(match[1]) * SWAP_UNIT_BYTES[match[2].toUpperCase()]) : NaN
  }
  return [value('total'), value('used')]
}

function windowsSwap(text) {
  const files = JSON.parse(text)
  if (!Array.isArray(files)) return null
  let total = 0, used = 0
  for (const file of files) {
    if (!bytes(file.AllocatedBaseSize) || !bytes(file.CurrentUsage)) return null
    total += file.AllocatedBaseSize
    used += file.CurrentUsage
  }
  return [total * 1024 ** 2, used * 1024 ** 2]
}

export function createSystemSampler({ platform = process.platform, osApi = os, read = readFile,
  run = exec, now = () => performance.now(), signal, minInterval = 1000 } = {}) {
  let previous, pending, cached, sampledAt = -Infinity
  let swap, swapUntil = -Infinity
  async function command(file, args) {
    try {
      const result = await run(file, args, { timeout: 2500, maxBuffer: 64 * 1024, windowsHide: true,
        shell: false, signal, env: { ...process.env, LC_ALL: 'C' } })
      return result?.stdout
    } catch { return '' }
  }
  async function nativeSwap() {
    if (now() < swapUntil) return swap
    try {
      if (platform === 'win32') {
        const exe = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        swap = windowsSwap(await command(exe, ['-NoProfile', '-NonInteractive', '-Command', pageFileQuery]))
      } else if (platform === 'darwin') {
        swap = macSwap(await command('/usr/sbin/sysctl', ['-n', 'vm.swapusage']))
      }
    } catch { swap = null }
    swapUntil = now() + 30000
    return swap
  }
  async function proc(path) {
    try { return await read(path, 'utf8') } catch { return '' }
  }
  async function sample() {
    const linux = platform === 'linux'
    const [stat, memory, vm, native] = await Promise.all([
      linux ? proc('/proc/stat') : '', linux ? proc('/proc/meminfo') : '',
      platform === 'darwin' ? command('/usr/bin/vm_stat', []) : '', linux ? null : nativeSwap(),
    ])
    // Linux 始终优先采用整机视图，不按容器配额换算。
    let cpu = linuxCpu(stat)
    if (!cpu) {
      try { cpu = nodeCpu(osApi, platform) } catch { cpu = null }
    }
    const at = now()
    let cpuPercent = null
    if (cpu && previous && cpu.source === previous.source && cpu.cores === previous.cores && at - sampledAt <= 30000) {
      const elapsed = cpu.total - previous.total
      const idle = cpu.idle - previous.idle
      if (elapsed > 0 && idle >= 0 && idle <= elapsed) cpuPercent = (elapsed - idle) / elapsed * 100
    }
    previous = cpu
    const kb = key => Number(new RegExp(`^${key}:\\s+(\\d+) kB$`, 'm').exec(memory)?.[1]) * 1024
    let total = kb('MemTotal'), available = kb('MemAvailable')
    const validMemory = () => bytes(total) && total > 0 && bytes(available) && available <= total
    const estimated = !validMemory() && platform !== 'win32'
    if (!validMemory()) {
      try { total = osApi.totalmem() } catch { total = NaN }
      try { available = macAvailable(vm) } catch { available = NaN }
      if (!validMemory()) {
        try { available = osApi.freemem() } catch { available = NaN }
      }
    }
    const valid = validMemory()
    const [swapTotal, swapUsed] = linux ? [kb('SwapTotal'), kb('SwapTotal') - kb('SwapFree')] : native ?? []
    const swapValid = bytes(swapTotal) && bytes(swapUsed) && swapUsed <= swapTotal
    cached = {
      cpuPercent, cores: cpu?.cores ?? null,
      totalBytes: valid ? total : null, availableBytes: valid ? available : null,
      usedBytes: valid ? total - available : null, memoryEstimated: estimated,
      swapTotalBytes: swapValid ? swapTotal : null, swapUsedBytes: swapValid ? swapUsed : null,
      pageFile: platform === 'win32', load: null, uptimeSeconds: null,
    }
    if (platform !== 'win32') {
      try { cached.load = osApi.loadavg() } catch {}
    }
    try { cached.uptimeSeconds = osApi.uptime() } catch {}
    // 先完成缓存对象，再推进采样时间；构造失败不会让旧缓存看起来仍然新鲜。
    sampledAt = at
    return cached
  }
  return () => {
    if (now() - sampledAt < minInterval) return Promise.resolve(cached)
    return pending ??= sample().finally(() => { pending = null })
  }
}
