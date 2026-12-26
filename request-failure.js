// rc.5 仅派发失败；0.4 起每次尝试都派发 finish，正常完成和取消必须原样放行。
export function listenRequestFailure(scope, onFailure, clearCandidate) {
  const stopLegacy = scope.on('agent/request-error', onFailure, { prepend: true })
  const stopFinish = scope.on('agent/request-finish', (payload, next) => {
    const { agent, reason, config, signal } = payload
    clearCandidate?.(agent)
    if (reason?.kind !== 'error' || signal?.aborted || !reason.failure
      || typeof config?.provider !== 'string' || !config.provider
      || typeof config.model !== 'string' || !config.model) return next()
    return onFailure({ ...payload, provider: config.provider, failure: reason.failure }, next, config)
  }, { prepend: true })
  return () => { stopFinish?.(); stopLegacy?.() }
}
