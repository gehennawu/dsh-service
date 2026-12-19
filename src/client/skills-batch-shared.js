// 跨标签与设置面板共享；关闭 UI 不取消宿主任务。分片由构建脚本拼入 client factory。
function createSkillsBatchShared({ ctx, rpcCall, featureEnabled, featureScope, currentUiLocale, SKILLS_MODEL_STORAGE_KEY, skillModelKey, resolveSkillModelChoice }) {
  const { useState, useEffect } = React
  const pendingKey = 'dsh-service-skills-batch-pending'
  const timer = ctx.get?.('timer') ?? ctx.timer
  const listeners = new Set()
  const skillsBatchListDirtyRef = { current: false }
  let batch = null
  let plan = null
  let error = ''
  let models = null
  let modelsError = ''
  let modelsRequest = null
  let modelItem = null
  let disposed = false
  const publishSkillsBatch = () => {
    if (!disposed) for (const listener of listeners) listener()
  }
  const useSkillsBatch = () => {
    const [, bump] = useState(0)
    useEffect(() => {
      const update = () => bump((v) => v + 1)
      listeners.add(update)
      return () => listeners.delete(update)
    }, [])
    return { batch, plan, models, modelItem, error, modelsError }
  }
  const hasPending = () => {
    try { return localStorage.getItem(pendingKey) === 'true' } catch (_) { return false }
  }
  const setSnapshot = (value) => {
    if (batch?.phase === 'running' && value.phase !== 'running') skillsBatchListDirtyRef.current = true
    batch = value
    if (value.phase === 'idle') plan = null
    try {
      if (value.phase === 'planned' || value.phase === 'running') localStorage.setItem(pendingKey, 'true')
      else localStorage.removeItem(pendingKey)
    } catch (_) {}
    publishSkillsBatch()
  }
  const request = async (endpoint, payload = {}) => {
    try { return await rpcCall(endpoint, payload) } catch (_) { return { ok: false, error: 'network' } }
  }

  // 首次采纳、前台恢复、开关重启和进度轮询共用一条串行链。
  // 暂停时只作废回包，不清除在途锁；恢复请求等旧请求结束再发。
  let wanted = false
  let checked = false
  let epoch = 0
  let inFlight = null
  let cancelTimer = null
  let delay = 2000
  const available = () => !disposed && featureEnabled('skillManager') && (typeof document === 'undefined' || document.visibilityState !== 'hidden')
  const invalidate = () => {
    epoch += 1
    cancelTimer?.()
    cancelTimer = null
    delay = 2000
  }
  const poll = () => {
    if (!available()) return Promise.resolve(batch)
    if (inFlight?.epoch === epoch) return inFlight.promise
    cancelTimer?.()
    cancelTimer = null
    const previous = inFlight?.promise
    const version = epoch
    const valid = () => version === epoch && available()
    const promise = (async () => {
      if (previous) await previous
      if (!valid()) return batch
      const res = await request('skills-batch-status')
      if (!valid()) return batch
      const success = res?.ok && typeof res.value?.phase === 'string'
      if (success) {
        checked = true
        delay = 2000
        setSnapshot(res.value)
      } else {
        delay = Math.min(delay * 2, 30000)
      }
      if (valid() && (batch?.phase === 'running' || (!success && hasPending()))) {
        cancelTimer = timer.timeout(() => { cancelTimer = null; void poll() }, delay)
      }
      return batch
    })().finally(() => { if (inFlight?.promise === promise) inFlight = null })
    inFlight = { epoch: version, promise }
    return promise
  }
  const adoptSkillsBatchStatus = () => {
    wanted = true
    return checked ? Promise.resolve(batch) : poll()
  }
  const resume = () => {
    if (available() && (batch?.phase === 'running' || (!checked && (wanted || hasPending())))) void poll()
  }
  ctx.effect(() => {
    let enabled = featureEnabled('skillManager')
    const unsubscribe = featureScope.subscribe(() => {
      const next = featureEnabled('skillManager')
      if (enabled === next) return
      enabled = next
      checked = false
      invalidate()
      resume()
    })
    const visibility = () => {
      if (available()) resume()
      else invalidate()
    }
    const page = typeof document === 'undefined' ? null : document
    page?.addEventListener?.('visibilitychange', visibility)
    return () => {
      disposed = true
      invalidate()
      unsubscribe()
      page?.removeEventListener?.('visibilitychange', visibility)
    }
  }, 'dsh-service skills batch polling lifecycle')

  const fetchSkillsBatchModels = (force = false) => {
    if (modelsRequest) return modelsRequest
    if (!force && models?.length && !modelsError) return Promise.resolve(models)
    modelsRequest = request('skills-models').then((res) => {
      if (disposed) return []
      if (!res?.ok || !Array.isArray(res.value?.models)) {
        modelsError = res?.error || 'network'
        return models ?? []
      }
      modelsError = ''
      models = res.value.models
      const selected = modelItem && models.find((item) => skillModelKey(item) === skillModelKey(modelItem))
      modelItem = selected ?? (models.length ? resolveSkillModelChoice(models, res.value.current) : null)
      return models
    }).finally(() => { modelsRequest = null })
    return modelsRequest
  }
  const rememberModel = () => {
    if (!modelItem) return
    try { localStorage.setItem(SKILLS_MODEL_STORAGE_KEY, JSON.stringify({ provider: modelItem.provider, model: modelItem.id })) } catch (_) {}
  }
  const changeSkillsBatchModel = (key) => {
    modelItem = models?.find((item) => skillModelKey(item) === key) ?? null
    rememberModel()
    publishSkillsBatch()
  }
  const fail = (message) => {
    error = message
    publishSkillsBatch()
    return false
  }
  const planSkillsBatchShared = async () => {
    error = ''
    await fetchSkillsBatchModels()
    if (disposed) return false
    if (modelsError) return fail('')
    if (!modelItem) return fail('models-empty')
    rememberModel()
    const selected = modelItem
    const res = await request('skills-batch-plan', { provider: selected.provider, model: selected.id })
    if (disposed) return false
    if (!res?.ok) return fail(res?.error || 'unknown')
    invalidate()
    checked = true
    plan = { ...res.value, modelItem: selected }
    setSnapshot({ phase: 'planned', total: plan.candidates.length + (plan.annotated?.length ?? 0), done: 0, failures: [], current: null, estBytes: plan.estBytes, logs: [] })
    return true
  }
  const startSkillsBatchShared = async (forceAnnotated = false) => {
    if (!plan || !batch || disposed) return false
    const res = await request('skills-batch-run', {
      planId: plan.planId,
      lang: currentUiLocale(),
      ...(forceAnnotated === true ? { forceAnnotated: true } : {}),
    })
    if (disposed) return false
    if (!res?.ok) return fail(res?.error || 'unknown')
    invalidate()
    checked = true
    error = ''
    setSnapshot({ ...batch, phase: 'running' })
    void poll()
    return true
  }
  const cancelSkillsBatchShared = async () => {
    const res = await request('skills-batch-cancel')
    if (disposed) return
    if (!res?.ok) return fail(res?.error || 'unknown')
    // 取消回执不代表循环已退出；待宿主确认终态再清除刷新恢复标志。
    error = ''
    invalidate()
    if (batch?.phase === 'running') void poll()
  }
  if (hasPending()) void adoptSkillsBatchStatus()
  return { adoptSkillsBatchStatus, cancelSkillsBatchShared, changeSkillsBatchModel, fetchSkillsBatchModels, planSkillsBatchShared, publishSkillsBatch, skillsBatchListDirtyRef, startSkillsBatchShared, useSkillsBatch }
}
