// 概览的额度主动查询连续失败计数。只记录用户通过 quota-refresh 发起的真实上游结果；
// 后台自动查询、缓存命中、单飞拒绝、冷却拒绝与暂停渠道不会进入计数。状态仅在宿主内存，
// 不保留错误正文、端点、账号或凭据。配置开关和次数阈值由宿主/客户端共用纯函数校验。

export const QUOTA_QUERY_FAILURE_MIN_THRESHOLD = 1
export const QUOTA_QUERY_FAILURE_MAX_THRESHOLD = 10
export const QUOTA_QUERY_FAILURE_DEFAULT_THRESHOLD = 3
const MAX_COUNTER = 1_000_000
const MAX_PROVIDER_LENGTH = 256
const MAX_TRACKED_PROVIDERS = 512

const validProvider = (provider) => typeof provider === 'string' && provider !== '' &&
  provider.length <= MAX_PROVIDER_LENGTH && !/[\u0000-\u001f\u007f]/.test(provider)

/** 配置项合法值必须是 1–10 的整数；缺失/非法值回退默认值，不把用户输入直接用作计数边界。 */
export function normalizeQuotaQueryFailureThreshold(value, fallback = QUOTA_QUERY_FAILURE_DEFAULT_THRESHOLD) {
  if (Number.isSafeInteger(value) && value >= QUOTA_QUERY_FAILURE_MIN_THRESHOLD && value <= QUOTA_QUERY_FAILURE_MAX_THRESHOLD) return value
  return Number.isSafeInteger(fallback) && fallback >= QUOTA_QUERY_FAILURE_MIN_THRESHOLD && fallback <= QUOTA_QUERY_FAILURE_MAX_THRESHOLD
    ? fallback
    : QUOTA_QUERY_FAILURE_DEFAULT_THRESHOLD
}

/**
 * 创建只读 health 暴露的连续失败仓。begin 仅由 quota-refresh 在接受一次手动强制查询后调用；
 * 所有 settle 由宿主 quotaThrottle 的包装器转发，只有存在手动 pending 的渠道才计数：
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
 * 在 index.js 创建 quotaThrottle 后立即包装原始对象的 settle/forget/resetGates/prune；
 * 不替换对象身份，因此所有既有调用点都会经过同一通知路径。返回幂等解除函数。
 */
export function observeQuotaThrottle(throttle, tracker) {
  const original = {
    settle: throttle.settle,
    forget: throttle.forget,
    resetGates: throttle.resetGates,
    prune: throttle.prune,
  }
  let active = true
  throttle.settle = function settle(provider, outcome, ...rest) {
    const result = original.settle.call(this, provider, outcome, ...rest)
    if (active) tracker.settle(provider, outcome)
    return result
  }
  throttle.forget = function forget(provider, ...rest) {
    const result = original.forget.call(this, provider, ...rest)
    if (active) tracker.forget(provider)
    return result
  }
  throttle.resetGates = function resetGates(provider, ...rest) {
    const result = original.resetGates.call(this, provider, ...rest)
    if (active) tracker.forget(provider)
    return result
  }
  throttle.prune = function prune(activeProviders, ...rest) {
    const result = original.prune.call(this, activeProviders, ...rest)
    if (active) tracker.prune(activeProviders)
    return result
  }
  return () => {
    if (!active) return
    active = false
    for (const [key, method] of Object.entries(original)) throttle[key] = method
  }
}
