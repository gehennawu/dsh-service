import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../src/client/skills-batch-shared.js', import.meta.url), 'utf8')

const flush = async () => {
  await new Promise((resolve) => setImmediate(resolve))
  await Promise.resolve()
}

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createHarness(options = {}) {
  let featureOn = options.featureOn !== false
  let handler = options.handler ?? (async () => ({ ok: true, value: { phase: 'idle', total: 0, done: 0, failures: [], current: null, logs: [] } }))
  const calls = []
  const storage = new Map(Object.entries(options.storage ?? {}))
  const timers = new Map()
  let timerSequence = 0
  const timerService = {
    timeout(callback, delay) {
      const id = ++timerSequence
      timers.set(id, { callback, delay })
      return () => { timers.delete(id) }
    },
  }
  const featureListeners = new Set()
  const visibilityListeners = new Set()
  const disposers = []
  const doc = {
    visibilityState: 'visible',
    addEventListener(type, listener) {
      if (type === 'visibilitychange') visibilityListeners.add(listener)
    },
    removeEventListener(type, listener) {
      if (type === 'visibilitychange') visibilityListeners.delete(listener)
    },
  }
  const context = vm.createContext({
    React: { useState: (initial) => [initial, () => {}], useEffect: () => {} },
    localStorage: {
      getItem: (key) => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => { storage.set(key, String(value)) },
      removeItem: (key) => { storage.delete(key) },
    },
    document: doc,
  })
  vm.runInContext(source, context)
  const featureScope = {
    subscribe(listener) {
      featureListeners.add(listener)
      return () => featureListeners.delete(listener)
    },
  }
  const ctx = {
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return typeof dispose === 'function' ? dispose : () => {}
    },
    get(name) {
      if (name === 'timer') return timerService
      return undefined
    },
  }
  const rpcCall = async (endpoint, payload) => {
    const call = { endpoint, payload }
    calls.push(call)
    return await handler(endpoint, payload)
  }
  const api = context.createSkillsBatchShared({
    serviceTimer: timerService,
    ctx,
    rpcCall,
    featureEnabled: () => featureOn,
    featureScope,
    currentUiLocale: () => 'zh',
    SKILLS_MODEL_STORAGE_KEY: 'dsh-service-skills-model',
    skillModelKey: (item) => item.provider + '\u0000' + item.id,
    resolveSkillModelChoice: (models, current) => {
      if (current && typeof current === 'object') {
        const matched = models.find((item) => item.provider === current.provider && item.id === current.model)
        if (matched !== undefined) return matched
      }
      return models[0] ?? null
    },
  })
  const statusCalls = () => calls.filter((call) => call.endpoint === 'skills-batch-status')
  const delays = () => [...timers.values()].map((timer) => timer.delay)
  return {
    api,
    storage,
    doc,
    calls,
    statusCalls,
    delays,
    timerCount: () => timers.size,
    visibilityListenerCount: () => visibilityListeners.size,
    featureListenerCount: () => featureListeners.size,
    snapshot: () => api.useSkillsBatch(),
    setHandler(next) { handler = next },
    async fireTimer(delay) {
      const entry = [...timers.entries()].find(([, timer]) => delay === undefined || timer.delay === delay)
      assert.ok(entry, `expected timer ${delay === undefined ? '' : delay + 'ms'}`)
      timers.delete(entry[0])
      entry[1].callback()
      await flush()
    },
    setFeature(enabled) {
      featureOn = enabled
      for (const listener of [...featureListeners]) listener()
    },
    setVisibility(state) {
      doc.visibilityState = state
      for (const listener of [...visibilityListeners]) listener()
    },
    dispose() {
      for (const dispose of disposers.splice(0)) dispose()
    },
  }
}

const statusEnvelope = (phase, done = 0) => ({
  ok: true,
  value: { phase, total: 4, done, failures: [], current: null, logs: [] },
})

test('model fetch retries after failure, coalesces concurrent calls and force-refreshes cache', async () => {
  const requests = []
  const h = createHarness({
    handler: (endpoint) => {
      assert.equal(endpoint, 'skills-models')
      const request = deferred()
      requests.push(request)
      return request.promise
    },
  })
  const first = h.api.fetchSkillsBatchModels()
  const second = h.api.fetchSkillsBatchModels()
  assert.equal(requests.length, 1, 'concurrent model requests share one in-flight call')
  requests[0].reject(new Error('offline'))
  const failedResults = await Promise.all([first, second])
  assert.equal(failedResults.length, 2)
  assert.equal(failedResults[0].length, 0)
  assert.equal(failedResults[1].length, 0)
  assert.equal(h.snapshot().modelsError, 'network')
  assert.equal(h.snapshot().error, '')
  assert.equal(h.snapshot().models, null, 'failure must not cache an empty model list')

  const retry = h.api.fetchSkillsBatchModels()
  const concurrentForce = h.api.fetchSkillsBatchModels(true)
  assert.equal(requests.length, 2, 'a failure is retryable and concurrent retries coalesce')
  requests[1].resolve({
    ok: true,
    value: {
      models: [
        { provider: 'p1', id: 'm1', providerName: 'P1', name: 'M1' },
        { provider: 'p2', id: 'm2', providerName: 'P2', name: 'M2' },
      ],
      current: { provider: 'p2', model: 'm2' },
    },
  })
  const [retried, forcedShared] = await Promise.all([retry, concurrentForce])
  assert.deepEqual(retried.map((item) => item.id), ['m1', 'm2'])
  assert.equal(forcedShared, retried, 'concurrent force request shares the same result')
  assert.equal(h.snapshot().modelsError, '')
  assert.equal(h.snapshot().modelItem.id, 'm2')
  assert.equal(h.snapshot().models.length, 2)

  const cached = await h.api.fetchSkillsBatchModels()
  assert.equal(cached, retried, 'successful result is cached')
  assert.equal(requests.length, 2, 'cache hit avoids another RPC')

  const refresh = h.api.fetchSkillsBatchModels(true)
  assert.equal(requests.length, 3, 'force refresh bypasses success cache')
  assert.equal(h.snapshot().models.length, 2, 'old list remains visible while refreshing')
  requests[2].resolve({
    ok: true,
    value: { models: [{ provider: 'p3', id: 'm3', providerName: 'P3', name: 'M3' }], current: null },
  })
  assert.deepEqual((await refresh).map((item) => item.id), ['m3'])
  assert.equal(h.snapshot().models.length, 1)
  assert.equal(h.snapshot().modelItem.id, 'm3')

  const failedRefresh = h.api.fetchSkillsBatchModels(true)
  assert.equal(requests.length, 4)
  requests[3].reject(new Error('offline'))
  assert.deepEqual((await failedRefresh).map((item) => item.id), ['m3'], 'failed refresh keeps previous cache')
  assert.equal(h.snapshot().models.length, 1)
  assert.equal(h.snapshot().modelsError, 'network')

  const recover = h.api.fetchSkillsBatchModels(true)
  assert.equal(requests.length, 5)
  requests[4].resolve({
    ok: true,
    value: { models: [{ provider: 'p4', id: 'm4', providerName: 'P4', name: 'M4' }], current: null },
  })
  assert.deepEqual((await recover).map((item) => item.id), ['m4'])
  assert.equal(h.snapshot().modelsError, '')
})

test('model error stays distinct from plan errors and successful plan clears stale model error', async () => {
  let modelMode = 'fail'
  let planMode = 'success'
  const h = createHarness({
    handler: async (endpoint) => {
      if (endpoint === 'skills-models') {
        if (modelMode === 'fail') throw new Error('offline')
        if (modelMode === 'empty') return { ok: true, value: { models: [], current: null } }
        return { ok: true, value: { models: [{ provider: 'p1', id: 'm1' }], current: null } }
      }
      if (endpoint === 'skills-batch-plan') {
        if (planMode === 'fail') return { ok: false, error: 'invalid-model-route' }
        return {
          ok: true,
          value: { planId: 'plan-1', candidates: [{ id: 'c1', name: 'c1' }], annotated: [], skipped: [], estBytes: 12 },
        }
      }
      return { ok: true, value: {} }
    },
  })
  assert.equal(await h.api.planSkillsBatchShared(), false)
  assert.equal(h.calls.filter((call) => call.endpoint === 'skills-batch-plan').length, 0)
  assert.equal(h.snapshot().error, '', 'model failure must not be overwritten as models-empty')
  assert.equal(h.snapshot().modelsError, 'network')

  modelMode = 'empty'
  assert.equal(await h.api.planSkillsBatchShared(), false)
  assert.equal(h.snapshot().error, 'models-empty')
  assert.equal(h.snapshot().modelsError, '')
  const modelCallsAfterEmpty = h.calls.filter((call) => call.endpoint === 'skills-models').length
  assert.equal(await h.api.planSkillsBatchShared(), false)
  assert.equal(h.snapshot().error, 'models-empty')
  assert.equal(h.calls.filter((call) => call.endpoint === 'skills-models').length, modelCallsAfterEmpty + 1, 'empty success is not cached as a usable model list')

  modelMode = 'success'
  assert.deepEqual((await h.api.fetchSkillsBatchModels(true)).map((item) => item.id), ['m1'])
  planMode = 'fail'
  assert.equal(await h.api.planSkillsBatchShared(), false)
  assert.equal(h.snapshot().error, 'invalid-model-route')
  assert.equal(h.snapshot().modelsError, '')

  planMode = 'success'
  assert.equal(await h.api.planSkillsBatchShared(), true)
  assert.equal(h.snapshot().error, '')
  assert.equal(h.snapshot().batch.phase, 'planned')

  // 强制刷新失败但旧列表仍在：只可用于展示；计划必须重试模型清单，不能拿旧缓存继续生成。
  h.setHandler(async (endpoint) => {
    if (endpoint === 'skills-models') return { ok: false, error: 'feature-disabled' }
    if (endpoint === 'skills-batch-plan') {
      return {
        ok: true,
        value: { planId: 'plan-2', candidates: [{ id: 'c1', name: 'c1' }], annotated: [], skipped: [], estBytes: 12 },
      }
    }
    return { ok: true, value: {} }
  })
  assert.deepEqual((await h.api.fetchSkillsBatchModels(true)).map((item) => item.id), ['m1'])
  assert.equal(h.snapshot().modelsError, 'feature-disabled')
  const modelCallsBefore = h.calls.filter((call) => call.endpoint === 'skills-models').length
  const planCallsBefore = h.calls.filter((call) => call.endpoint === 'skills-batch-plan').length
  assert.equal(await h.api.planSkillsBatchShared(), false)
  assert.equal(h.calls.filter((call) => call.endpoint === 'skills-models').length, modelCallsBefore + 1)
  assert.equal(h.calls.filter((call) => call.endpoint === 'skills-batch-plan').length, planCallsBefore, '旧缓存不得继续生成计划')
  assert.equal(h.snapshot().error, '', '模型重试失败不能覆盖成计划错误')
  assert.equal(h.snapshot().modelsError, 'feature-disabled')
  assert.notEqual(h.snapshot().plan?.planId, 'plan-2')

  h.setHandler(async (endpoint) => {
    if (endpoint === 'skills-models') {
      return { ok: true, value: { models: [{ provider: 'p1', id: 'm1' }, { provider: 'p2', id: 'm2' }], current: null } }
    }
    if (endpoint === 'skills-batch-plan') {
      return {
        ok: true,
        value: { planId: 'plan-3', candidates: [{ id: 'c1', name: 'c1' }], annotated: [], skipped: [], estBytes: 12 },
      }
    }
    return { ok: true, value: {} }
  })
  assert.equal(await h.api.planSkillsBatchShared(), true)
  assert.equal(h.snapshot().modelsError, '')
  assert.equal(h.snapshot().error, '')
  assert.equal(h.snapshot().models.length, 2)
})

test('feature off/on re-adopts host state and clears a stale running batch', async () => {
  const statusRequests = []
  const h = createHarness({
    storage: { 'dsh-service-skills-batch-pending': 'true' },
    handler: (endpoint) => {
      assert.equal(endpoint, 'skills-batch-status')
      const request = deferred()
      statusRequests.push(request)
      return request.promise
    },
  })
  assert.equal(statusRequests.length, 1, 'pending marker triggers initial adoption')
  statusRequests[0].resolve(statusEnvelope('running', 1))
  await flush()
  assert.equal(h.snapshot().batch.phase, 'running')
  assert.deepEqual(h.delays(), [2000])
  assert.equal(h.storage.get('dsh-service-skills-batch-pending'), 'true')

  h.setFeature(false)
  assert.equal(h.timerCount(), 0, 'turning the feature off stops polling')
  assert.equal(h.snapshot().batch.phase, 'running')

  h.setFeature(true)
  assert.equal(statusRequests.length, 2, 'turning the feature back on rechecks host state')
  statusRequests[1].resolve(statusEnvelope('done', 4))
  await flush()
  assert.equal(h.snapshot().batch.phase, 'done')
  assert.equal(h.timerCount(), 0, 'settled host state does not restart polling')
  assert.equal(h.storage.has('dsh-service-skills-batch-pending'), false)
  assert.equal(h.api.skillsBatchListDirtyRef.current, true)
})

test('feature off/on while a status request is pending serializes a fresh request and drops the stale reply', async () => {
  const statusRequests = []
  const h = createHarness({
    storage: { 'dsh-service-skills-batch-pending': 'true' },
    handler: (endpoint) => {
      assert.equal(endpoint, 'skills-batch-status')
      const request = deferred()
      statusRequests.push(request)
      return request.promise
    },
  })
  assert.equal(statusRequests.length, 1)
  h.setFeature(false)
  h.setFeature(true)
  assert.equal(statusRequests.length, 1, 'the fresh request waits behind the in-flight status call')

  statusRequests[0].resolve(statusEnvelope('running', 1))
  await flush()
  assert.equal(statusRequests.length, 2, 'invalidated reply does not block or publish; fresh request starts')
  assert.equal(h.snapshot().batch, null, 'stale reply from before re-enable is ignored')
  assert.equal(h.timerCount(), 0)

  statusRequests[1].resolve(statusEnvelope('running', 2))
  await flush()
  assert.equal(h.snapshot().batch.done, 2)
  assert.deepEqual(h.delays(), [2000])
})

test('feature re-enable keeps retrying with backoff when the recovery status query fails', async () => {
  const statusRequests = []
  const h = createHarness({
    featureOn: false,
    storage: { 'dsh-service-skills-batch-pending': 'true' },
    handler: (endpoint) => {
      assert.equal(endpoint, 'skills-batch-status')
      const request = deferred()
      statusRequests.push(request)
      return request.promise
    },
  })
  assert.equal(statusRequests.length, 0, 'disabled feature does not query host state')
  h.setFeature(true)
  assert.equal(statusRequests.length, 1, 're-enable queries host state for the pending marker')

  statusRequests[0].resolve({ ok: false, error: 'network' })
  await flush()
  assert.equal(h.snapshot().batch, null)
  assert.equal(h.storage.get('dsh-service-skills-batch-pending'), 'true')
  assert.equal(h.timerCount(), 1, 'failed recovery query schedules a retry')
  const firstDelay = h.delays()[0]
  assert.ok(firstDelay > 0)

  await h.fireTimer()
  assert.equal(statusRequests.length, 2)
  statusRequests[1].reject(new Error('offline'))
  await flush()
  assert.equal(h.timerCount(), 1, 'thrown recovery failure also schedules a retry')
  const secondDelay = h.delays()[0]
  assert.ok(secondDelay > firstDelay, 'recovery retry backs off instead of keeping the same cadence')

  await h.fireTimer()
  assert.equal(statusRequests.length, 3)
  statusRequests[2].resolve(statusEnvelope('running', 1))
  await flush()
  assert.equal(h.snapshot().batch.phase, 'running')
  assert.deepEqual(h.delays(), [2000], 'recovered query returns to normal poll cadence')
})

test('polling is serial, backs off on failures and resets after success', async () => {
  const statusRequests = []
  const h = createHarness({
    storage: { 'dsh-service-skills-batch-pending': 'true' },
    handler: (endpoint) => {
      assert.equal(endpoint, 'skills-batch-status')
      const request = deferred()
      statusRequests.push(request)
      return request.promise
    },
  })
  statusRequests[0].resolve(statusEnvelope('running', 1))
  await flush()
  assert.deepEqual(h.delays(), [2000])

  await h.fireTimer(2000)
  assert.equal(statusRequests.length, 2)
  assert.equal(h.timerCount(), 0, 'next poll is not armed while the current one is in flight')
  statusRequests[1].resolve({ ok: false, error: 'network' })
  await flush()
  assert.equal(h.snapshot().batch.done, 1, 'poll failure keeps latest snapshot')
  assert.deepEqual(h.delays(), [4000], 'first failure backs off to 4s')

  await h.fireTimer(4000)
  assert.equal(statusRequests.length, 3)
  statusRequests[2].reject(new Error('offline'))
  await flush()
  assert.deepEqual(h.delays(), [8000], 'second failure backs off to 8s')

  await h.fireTimer(8000)
  assert.equal(statusRequests.length, 4)
  statusRequests[3].resolve(statusEnvelope('running', 3))
  await flush()
  assert.equal(h.snapshot().batch.done, 3)
  assert.deepEqual(h.delays(), [2000], 'successful poll resets cadence')
})

test('hidden page pauses polling, visible resumes promptly, serializes behind in-flight and drops stale reply', async () => {
  const statusRequests = []
  const h = createHarness({
    storage: { 'dsh-service-skills-batch-pending': 'true' },
    handler: (endpoint) => {
      assert.equal(endpoint, 'skills-batch-status')
      const request = deferred()
      statusRequests.push(request)
      return request.promise
    },
  })
  statusRequests[0].resolve(statusEnvelope('running', 1))
  await flush()
  assert.deepEqual(h.delays(), [2000])

  await h.fireTimer(2000)
  assert.equal(statusRequests.length, 2)
  assert.equal(h.timerCount(), 0)

  h.setVisibility('hidden')
  h.setVisibility('visible')
  assert.equal(statusRequests.length, 2, 'visible edge waits for the in-flight poll before starting a fresh one')
  statusRequests[1].resolve(statusEnvelope('done', 4))
  await flush()
  assert.equal(statusRequests.length, 3, 'stale hidden-window reply triggers immediate trailing poll')
  assert.equal(h.snapshot().batch.phase, 'running', 'stale done reply must not overwrite state')
  assert.equal(h.snapshot().batch.done, 1)
  assert.equal(h.timerCount(), 0, 'trailing poll is in flight, not on a timer')

  statusRequests[2].resolve(statusEnvelope('running', 3))
  await flush()
  assert.equal(h.snapshot().batch.done, 3)
  assert.deepEqual(h.delays(), [2000])

  h.setVisibility('hidden')
  assert.equal(h.timerCount(), 0, 'hidden page drops scheduled poll')
  h.setVisibility('visible')
  assert.equal(statusRequests.length, 4, 'visible edge starts an immediate fresh poll')
  statusRequests[3].resolve(statusEnvelope('done', 4))
  await flush()
  assert.equal(h.snapshot().batch.phase, 'done')
  assert.equal(h.timerCount(), 0)
})

test('dispose clears timer/listeners and drops in-flight replies without scheduling more work', async () => {
  const statusRequests = []
  const h = createHarness({
    storage: { 'dsh-service-skills-batch-pending': 'true' },
    handler: (endpoint) => {
      assert.equal(endpoint, 'skills-batch-status')
      const request = deferred()
      statusRequests.push(request)
      return request.promise
    },
  })
  statusRequests[0].resolve(statusEnvelope('running', 1))
  await flush()
  await h.fireTimer(2000)
  assert.equal(statusRequests.length, 2)

  h.dispose()
  assert.equal(h.timerCount(), 0)
  assert.equal(h.visibilityListenerCount(), 0)
  assert.equal(h.featureListenerCount(), 0)

  statusRequests[1].resolve(statusEnvelope('done', 4))
  await flush()
  assert.equal(h.snapshot().batch.phase, 'running', 'reply arriving after dispose is ignored')
  assert.equal(h.storage.get('dsh-service-skills-batch-pending'), 'true')
  assert.equal(statusRequests.length, 2)
  assert.equal(h.timerCount(), 0)

  h.setVisibility('hidden')
  h.setVisibility('visible')
  h.setFeature(false)
  h.setFeature(true)
  assert.equal(statusRequests.length, 2, 'disposed instance never issues new RPC or timers')
  assert.equal(h.timerCount(), 0)

  const pendingAdopt = []
  const h2 = createHarness({
    storage: { 'dsh-service-skills-batch-pending': 'true' },
    handler: (endpoint) => {
      assert.equal(endpoint, 'skills-batch-status')
      const request = deferred()
      pendingAdopt.push(request)
      return request.promise
    },
  })
  h2.dispose()
  pendingAdopt[0].resolve(statusEnvelope('running', 1))
  await flush()
  assert.equal(h2.snapshot().batch, null, 'pending adoption reply is dropped after dispose')
  assert.equal(h2.timerCount(), 0)
})
