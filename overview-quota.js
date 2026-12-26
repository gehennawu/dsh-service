// 概览的额度主动查询连续失败计数。只记录用户通过 quota-refresh 发起的真实上游结果；
// 后台自动查询、缓存命中、单飞拒绝、冷却拒绝与暂停渠道不会进入计数。状态仅在宿主内存，
// 不保留错误正文、端点、账号或凭据。配置开关和次数阈值由宿主/客户端共用纯函数校验。

const MAX_COUNTER = 1_000_000
const MAX_PROVIDER_LENGTH = 256
const MAX_TRACKED_PROVIDERS = 512

const validProvider = (provider) => typeof provider === 'string' && provider !== '' &&
  provider.length <= MAX_PROVIDER_LENGTH && !/[\u0000-\u001f\u007f]/.test(provider)

/**
 * 创建只读 health 暴露的连续失败仓。begin 仅由 quota-refresh 在接受一次手动强制查询后调用；
 * 所有 settle 由宿主 quotaThrottle 的观察者转发，只有存在手动 pending 的渠道才计数：
 * - success：清 pending 与该渠道连续失败；
 * - failure：清 pending 并递增连续失败；
 * - forget/resetGates：配置/暂停/停用/删除改变该渠道，清 pending 与旧失败；
 * - prune：渠道清单已移除它时清掉。
 * 被取消/作废的查询若紧跟 forget 会整体清除；普通超时（cancelled）仍作为一次真实失败计数。
 */
export function createQuotaQueryFailureTracker() {
  const failures = new Map()
  const pending = new Set()
  let disposed = false

  const forget = (provider) => {
    pending.delete(provider)
    failures.delete(provider)
  }
  const cancelPending = (provider) => { pending.delete(provider) }
  const trim = () => {
    while (failures.size + pending.size > MAX_TRACKED_PROVIDERS) {
      const victim = failures.keys().next().value ?? pending.values().next().value
      if (victim === undefined) break
      forget(victim)
    }
  }

  return {
    begin(provider) {
      if (disposed || !validProvider(provider)) return false
      pending.add(provider)
      trim()
      return true
    },
    settle(provider, outcome) {
      if (disposed || !validProvider(provider)) return false
      // 任意一次真实上游成功（包括后台补拉）都证明该渠道查询已恢复；后台失败不计入，
      // 只有手动主动查询失败才递增。
      if (outcome?.ok === true) {
        pending.delete(provider)
        failures.delete(provider)
        return true
      }
      if (!pending.has(provider)) return false
      pending.delete(provider)
      failures.set(provider, Math.min(MAX_COUNTER, (failures.get(provider) ?? 0) + 1))
      return true
    },
    cancelPending(provider) {
      if (validProvider(provider)) cancelPending(provider)
    },
    forget(provider) {
      if (validProvider(provider)) forget(provider)
    },
    prune(active) {
      const keep = active instanceof Set ? active : new Set(active ?? [])
      for (const provider of new Set([...failures.keys(), ...pending])) {
        if (!keep.has(provider)) forget(provider)
      }
    },
    clear() {
      failures.clear()
      pending.clear()
    },
    snapshot() {
      if (disposed) return Object.freeze([])
      return Object.freeze([...failures].sort(([a], [b]) => a.localeCompare(b)).map(([provider, failed]) => Object.freeze({ provider, failed })))
    },
    dispose() {
      disposed = true
      failures.clear()
      pending.clear()
    },
  }
}

/**
 * 把 quotaThrottle 的内置观察事件转发给失败仓。只注册并返回幂等解除函数，
 * 不改写节流器的方法；解除只影响本观察者，其他观察者和节流行为保持不变。
 */
export function observeQuotaThrottle(throttle, tracker) {
  if (typeof throttle?.observe !== 'function') throw new TypeError('quota throttle must provide observe()')
  const detach = throttle.observe((event) => {
    if (event?.type === 'settle') tracker.settle(event.provider, event.outcome)
    else if (event?.type === 'forget' || event?.type === 'resetGates') tracker.forget(event.provider)
    else if (event?.type === 'prune') tracker.prune(event.activeProviders)
  })
  let active = true
  return () => {
    if (!active) return
    active = false
    detach()
  }
}
