// rc.5 仅派发失败（agent/request-error）；0.4 起每次尝试都派发 agent/request-finish，
// 正常完成和取消必须原样放行。
// 支持按宿主能力选择监听模式（request-finish / request-error / dual），并对同次
// (agent, failure) 去重，避免定制宿主双触发造成重复记账或重复回退；可选在首次观测到
// agent/request-finish 后自动卸载旧监听器。

const VALID_MODES = new Set(['request-finish', 'request-error', 'dual'])

export function detectPreferredRequestEventMode({ dshVersion, ctx } = {}) {
  if (typeof dshVersion === 'string') {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(dshVersion.trim())
    if (match !== null) {
      const major = Number(match[1])
      const minor = Number(match[2])
      if (major > 0 || minor >= 4) return 'request-finish'
      return 'request-error'
    }
  }
  try {
    if (ctx && typeof ctx.get === 'function' && ctx.get('std:timer') !== undefined) return 'request-finish'
  } catch (_) {}
  return 'dual'
}

export function resolveRequestFailureMode(options = {}) {
  if (typeof options?.mode === 'string' && VALID_MODES.has(options.mode)) return options.mode
  return 'dual'
}

export function listenRequestFailure(scope, onFailure, clearCandidate, options = {}) {
  const mode = resolveRequestFailureMode(options)
  const pruneLegacyOnFinish = options?.pruneLegacyOnFinish === true
  const onObserve = typeof options?.onObserve === 'function' ? options.onObserve : null
  const seenFailures = new WeakMap()

  const alreadyHandled = (agent, failure) => {
    if (!agent || typeof agent !== 'object' || !failure || typeof failure !== 'object') return false
    let set = seenFailures.get(agent)
    if (set === undefined) {
      set = new WeakSet()
      seenFailures.set(agent, set)
    }
    if (set.has(failure)) return true
    set.add(failure)
    return false
  }

  let stopLegacy = null
  let stopFinish = null
  const detachLegacy = () => {
    const fn = stopLegacy
    stopLegacy = null
    fn?.()
  }

  if (mode === 'dual' || mode === 'request-error') {
    stopLegacy = scope.on('agent/request-error', (payload, next) => {
      onObserve?.('request-error')
      if (alreadyHandled(payload?.agent, payload?.failure)) return next?.()
      return onFailure(payload, next)
    }, { prepend: true })
  }

  if (mode === 'dual' || mode === 'request-finish') {
    stopFinish = scope.on('agent/request-finish', (payload, next) => {
      onObserve?.('request-finish')
      if (pruneLegacyOnFinish) detachLegacy()
      const { agent, reason, config, signal } = payload
      clearCandidate?.(agent)
      if (reason?.kind !== 'error' || signal?.aborted || !reason.failure
        || typeof config?.provider !== 'string' || !config.provider
        || typeof config.model !== 'string' || !config.model) return next()
      if (alreadyHandled(agent, reason.failure)) return next()
      return onFailure({ ...payload, provider: config.provider, failure: reason.failure }, next, config)
    }, { prepend: true })
  }

  return () => {
    stopFinish?.()
    stopFinish = null
    detachLegacy()
  }
}
