// rc.5 仅派发失败（agent/request-error）；0.4 起每次尝试都派发 agent/request-finish，
// 正常完成和取消必须原样放行。
// 同时监听两种事件，并对同次 (agent, failure) 去重，避免双触发造成重复记账或重复回退。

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

export function listenRequestFailure(scope, onFailure, clearCandidate) {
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

  const stopLegacy = scope.on('agent/request-error', (payload, next) => {
    if (alreadyHandled(payload?.agent, payload?.failure)) return next?.()
    return onFailure(payload, next)
  }, { prepend: true })

  const stopFinish = scope.on('agent/request-finish', (payload, next) => {
    const { agent, reason, config, signal } = payload
    if (reason?.kind !== 'error' || signal?.aborted || !reason.failure
      || typeof config?.provider !== 'string' || !config.provider
      || typeof config.model !== 'string' || !config.model) {
      clearCandidate?.(agent)
      return next()
    }
    // 重复的失败不是新的尝试，不能抹掉第一次派发登记的候选。
    if (alreadyHandled(agent, reason.failure)) return next()
    clearCandidate?.(agent)
    return onFailure({ ...payload, provider: config.provider, failure: reason.failure }, next, config)
  }, { prepend: true })

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    stopLegacy?.()
    stopFinish?.()
  }
}
