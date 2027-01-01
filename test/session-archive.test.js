import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionsRoutes } from '../session-routes.js'

function fixture({ persistenceListSnapshots, sessionTitleCache } = {}) {
  const listeners = new Map()
  const disposers = []
  const calls = []
  const records = ['a', 'b'].map(id => ({ header: { id, cwd: '/workspace/' + id, createdAt: 1 }, live: false }))
  const registry = { archivedSessionIds: [], async archiveSession(id) { calls.push(id); this.archivedSessionIds.push(id) } }
  const services = { sessionQuery: { async listSessions() { return records } }, workspaceRegistry: registry }
  const ctx = { get: key => services[key], on: (key, fn) => { listeners.set(key, fn); return () => listeners.delete(key) }, effect: fn => disposers.push(fn()) }
  // persistenceListSnapshots 是兼容夹具：现实现已不使用，保留注入以便同一组用例
  // 能在修复前的 revision 快路上复现红测（塌成 `{}` 的缺失 revision / 读取后新 revision）。
  const routes = createSessionsRoutes({ ctx, sessionIsLive: () => false, persistenceListSnapshots, sessionTitleCache })
  const invoke = (key, payload) => routes[key].handle(payload)
  return { invoke, calls, records, registry, services, listeners, emit: info => listeners.get('worktree/cleanup')(info), dispose: () => disposers.forEach(fn => fn()) }
}

function deletionFixture() {
  const records = [{ header: { id: 'a' } }, { header: { id: 'b' } }]
  const deleted = []
  let history = []
  const registry = {
    archivedSessionIds: ['a', 'b'], canDeleteSessions: true,
    async deleteSession(id, options) {
      this.afterLock?.(id)
      if (options && !await options.precondition()) return []
      deleted.push(id)
      return [id]
    },
  }
  const services = { workspaceRegistry: registry, sessionPersistence: { capabilities: () => ({ delete: true }) },
    sessionQuery: { listSessions: async () => records } }
  const routes = createSessionsRoutes({
    ctx: { get: key => services[key] }, sessionIsLive: () => false, sessionDeletePlans: new Map(),
    SESSIONS_DELETE_PLAN_TTL_MS: 300000, sessionBytesCache: new Map(), sessionViewCache: {},
    listSessionsForManage: async () => ({ items: records }),
    resolveSessionsForDelete: async (_, ids) => ids.map(id => ({ id, dir: '/' + id, archived: true })),
    loadDeletedSessions: async () => ({ items: history }), saveDeletedSessions: async (_, next) => { history = next.items },
    rpcTechnicalFailure: error => { throw error },
  })
  return { records, registry, deleted, history: () => history.map(item => item.id),
    list: () => routes['sessions-list'].handle({}), plan: payload => routes['sessions-delete-plan'].handle(payload),
    execute: plan => routes['sessions-delete'].handle({ planId: plan.value.planId }) }
}

test('deletion checks relationships inside the registry lock and rolls back only the refused record', async () => {
  const f = deletionFixture()
  const plan = await f.plan({ ids: ['a', 'b'] })
  assert.deepEqual(plan.value.consequences, ['deletes-session-log', 'deletes-bound-schedules'])
  f.registry.afterLock = id => {
    if (id === 'b') f.records.push({ header: { id: 'child', parentSession: id, origin: 'side' } })
  }
  assert.deepEqual((await f.execute(plan)).value.results, [{ id: 'a', ok: true }, { id: 'b', ok: false, error: 'delete-linked' }])
  assert.deepEqual(f.deleted, ['a'])
  assert.deepEqual(f.history(), ['a'])
})

test('single deletion rechecks archived state under lock and respects unsupported storage', async () => {
  const f = deletionFixture()
  const plan = await f.plan({ id: 'a' })
  assert.ok(plan.value.consequences.includes('deletes-bound-schedules'))
  f.registry.afterLock = () => { f.registry.archivedSessionIds = [] }
  assert.equal((await f.execute(plan)).error, 'session-not-archived')
  assert.deepEqual(f.history(), [])
  assert.deepEqual(f.deleted, [])
  f.registry.canDeleteSessions = false
  assert.equal((await f.list()).value.canDelete, false)
  assert.equal((await f.plan({ id: 'a' })).error, 'delete-unsupported')
})

test('older registry keeps the one-argument API and original preview', async () => {
  const f = deletionFixture()
  delete f.registry.canDeleteSessions
  f.registry.deleteSession = async (...args) => { assert.deepEqual(args, ['a']); return args }
  const plan = await f.plan({ id: 'a' })
  assert.deepEqual(plan.value.consequences, ['deletes-session-log'])
  assert.equal((await f.execute(plan)).ok, true)
})

test('archive requires a one-time Host plan; preview is read-only and rejects ID override', async () => {
  const f = fixture()
  assert.equal((await f.invoke('sessions-archive', { id: 'a' })).error, 'archive-confirmation-required')
  const plan = await f.invoke('sessions-archive-plan', { ids: ['a', 'a'] })
  assert.equal(plan.value.sessions.length, 1)
  assert.equal(plan.value.sessions[0].worktree, 'unknown')
  assert.equal(plan.value.requiresConfirmation, true, 'missing log capabilities must not allow one-click archive')
  assert.equal((await f.invoke('sessions-archive', { planId: plan.value.planId, withoutConfirmation: true })).error, 'archive-confirmation-required')
  assert.deepEqual(f.calls, [])
  assert.equal((await f.invoke('sessions-archive', { planId: plan.value.planId, id: 'b' })).ok, false)
  const result = await f.invoke('sessions-archive', { planId: plan.value.planId })
  assert.equal(result.value.results[0].archived, true)
  assert.equal(result.value.results[0].cleanup.status, 'unknown')
  assert.deepEqual(f.calls, ['a'])
  assert.equal((await f.invoke('sessions-archive', { planId: plan.value.planId })).error, 'unknown-archive-plan')
})

// Cordis returns a fresh service wrapper at each lookup, not the provided object.
function withRegistryWrappers(f) {
  let target = f.registry
  Object.defineProperty(f.services, 'workspaceRegistry', {
    get: () => new Proxy(target, {
      get: (service, key, receiver) => key === Symbol.for('cordis.original') ? service : Reflect.get(service, key, receiver),
    }),
    set: value => { target = value },
  })
}

test('single and batch archive accept fresh wrappers of the same registry', async () => {
  for (const ids of [['a'], ['a', 'b']]) {
    const f = fixture()
    withRegistryWrappers(f)
    f.services.sessionQuery.readSession = async () => ({ inheritedEventCount: 0, events: [] })
    const plan = await f.invoke('sessions-archive-plan', { ids })
    assert.equal(plan.value.requiresConfirmation, false)
    const result = await f.invoke('sessions-archive', { planId: plan.value.planId, withoutConfirmation: true })
    assert.deepEqual(result.value.results.map(({ id, archived, error }) => ({ id, archived, error })),
      ids.map(id => ({ id, archived: true, error: undefined })))
    assert.deepEqual(f.calls, ids)
  }
})

test('batch archive stops remaining items when the registered service is replaced', async () => {
  const f = fixture()
  withRegistryWrappers(f)
  f.services.sessionQuery.readSession = async () => ({ inheritedEventCount: 0, events: [] })
  const replacementCalls = []
  const replacement = { archivedSessionIds: [], async archiveSession(id) { replacementCalls.push(id) } }
  const archive = f.registry.archiveSession.bind(f.registry)
  f.registry.archiveSession = async id => {
    await archive(id)
    f.services.workspaceRegistry = replacement
  }
  const plan = await f.invoke('sessions-archive-plan', { ids: ['a', 'b'] })
  assert.equal(plan.value.requiresConfirmation, false)
  const result = await f.invoke('sessions-archive', { planId: plan.value.planId, withoutConfirmation: true })
  assert.equal(result.value.results[0].archived, true)
  assert.deepEqual(result.value.results[1], { id: 'b', archived: false, error: 'archive-plan-stale' })
  assert.deepEqual(f.calls, ['a'])
  assert.deepEqual(replacementCalls, [])
})

test('only a verified hiding-only archive plan permits execution without confirmation', async () => {
  const f = fixture()
  const candidate = { type: 'plugin:worktree/created', seq: 1, ignorable: true, data: { path: '/owned', branch: 'topic', baseCommit: 'abc', repositoryRoot: '/repo' } }
  f.services.sessionQuery.readSession = async id => ({ inheritedEventCount: 0, events: id === 'b' ? [candidate] : [] })
  const mixed = await f.invoke('sessions-archive-plan', { ids: ['a', 'b'] })
  assert.equal(mixed.value.requiresConfirmation, true)
  assert.equal((await f.invoke('sessions-archive', { planId: mixed.value.planId, withoutConfirmation: true })).error, 'archive-confirmation-required')
  assert.deepEqual(f.calls, [], 'no item in a mixed batch is archived before confirmation')

  f.services.sessionQuery.readSession = async () => ({ inheritedEventCount: 2, events: [candidate] })
  const safe = await f.invoke('sessions-archive-plan', { ids: ['a'] })
  assert.equal(safe.value.requiresConfirmation, false, 'an inherited worktree reference is not owned by this session')
  const result = await f.invoke('sessions-archive', { planId: safe.value.planId, withoutConfirmation: true })
  assert.deepEqual(result.value.results.map(({ id, archived }) => ({ id, archived })), [{ id: 'a', archived: true }])
  assert.deepEqual(f.calls, ['a'])

  f.services.sessionQuery.readSession = async () => ({ inheritedEventCount: 0, events: [{ ...candidate, data: { path: '/legacy' } }] })
  const uncertain = await f.invoke('sessions-archive-plan', { ids: ['b'] })
  assert.equal(uncertain.value.requiresConfirmation, true, 'unrecognized owned records are not treated as proof of safety')
})

test('one-click archive stops a later item that gains a worktree candidate during the batch', async () => {
  const f = fixture()
  let eventsForB = []
  f.services.sessionQuery.readSession = async id => ({ inheritedEventCount: 0, events: id === 'b' ? eventsForB : [] })
  const archive = f.registry.archiveSession.bind(f.registry)
  f.registry.archiveSession = async id => {
    await archive(id)
    if (id === 'a') eventsForB = [{ type: 'plugin:worktree/created', seq: 1, ignorable: true, data: { path: '/new', branch: 'topic', baseCommit: 'abc', repositoryRoot: '/repo' } }]
  }
  const plan = await f.invoke('sessions-archive-plan', { ids: ['a', 'b'] })
  assert.equal(plan.value.requiresConfirmation, false)
  const result = await f.invoke('sessions-archive', { planId: plan.value.planId, withoutConfirmation: true })
  assert.deepEqual(f.calls, ['a'])
  assert.deepEqual(result.value.results[1], { id: 'b', archived: false, error: 'archive-confirmation-required' })
})

test('archive expired, changed, live, missing and disposed plans never execute', async () => {
  const f = fixture()
  assert.equal((await f.invoke('sessions-archive-plan', { ids: ['missing'] })).ok, false)
  const overLimit = await f.invoke('sessions-archive-plan', { ids: Array(501).fill('a') })
  assert.equal(overLimit.ok, false)
  assert.equal(overLimit.error, 'archive-limit-exceeded', 'over-limit must not share the invalid-ids code')
  let plan = await f.invoke('sessions-archive-plan', { ids: ['a'] })
  f.records[0].header.cwd = '/changed'
  assert.equal((await f.invoke('sessions-archive', { planId: plan.value.planId })).error, 'archive-plan-stale')
  f.records[0].live = true
  assert.equal((await f.invoke('sessions-archive-plan', { ids: ['a'] })).error, 'live-session-rejected')
  f.records[0].live = false
  plan = await f.invoke('sessions-archive-plan', { ids: ['a'] })
  const original = Date.now
  try {
    Date.now = () => plan.value.expiresAt
    assert.equal((await f.invoke('sessions-archive', { planId: plan.value.planId })).error, 'archive-plan-expired')
  } finally { Date.now = original }
  plan = await f.invoke('sessions-archive-plan', { ids: ['a'] })
  f.dispose()
  assert.equal((await f.invoke('sessions-archive', { planId: plan.value.planId })).ok, false)
  assert.deepEqual(f.calls, [])
})

test('archive submit re-reads and strictly revalidates the preview', async () => {
  const f = fixture()
  // 模拟持久化清单存在但没有 revision：perf 版会把两次 undefined 折成 `{}` 误判未变化。
  f.services.sessionPersistence = { async listSnapshots() { return [{ header: { id: 'a' } }] } }
  let reads = 0
  let titleReads = 0
  let title = 'Preview title'
  f.services.sessionQuery.readSession = async () => { reads += 1; return { inheritedEventCount: 0, events: [] } }
  f.services.sessionQuery.readTitleSnapshots = async ids => {
    titleReads += 1
    return ids.map(sessionId => ({ sessionId, status: 'fulfilled', value: { title: { title } } }))
  }
  const plan = await f.invoke('sessions-archive-plan', { ids: ['a'] })
  assert.equal(plan.value.sessions[0].title, 'Preview title')
  assert.equal(reads, 1)
  assert.equal(titleReads, 1)
  // 预览对象不得携带内部 revision 等缓存字段。
  assert.deepEqual(Object.keys(plan.value).sort(), ['cleanup', 'consequences', 'expiresAt', 'planId', 'requiresConfirmation', 'sessions'].sort())
  const result = await f.invoke('sessions-archive', { planId: plan.value.planId })
  assert.equal(result.value.results[0].archived, true)
  assert.equal(reads, 2, 'submit must re-read the session log')
  assert.equal(titleReads, 2, 'submit must re-read the official title snapshots')
})

test('archive confirmation rejects a changed title without consulting the stale title cache', async () => {
  const f = fixture({ sessionTitleCache: new Map([['a', { title: 'Stale cached title', revision: 'r1' }]]) })
  let title = 'Preview title'
  f.services.sessionQuery.readTitleSnapshots = async ids => ids.map(sessionId => ({ sessionId, status: 'fulfilled', value: { title: { title } } }))
  const plan = await f.invoke('sessions-archive-plan', { ids: ['a'] })
  assert.equal(plan.value.sessions[0].title, 'Preview title', 'archive preview uses official snapshots, not the cache')
  title = 'Changed title'
  assert.equal((await f.invoke('sessions-archive', { planId: plan.value.planId })).error, 'archive-plan-stale')
  assert.deepEqual(f.calls, [])
})

test('batch archive reads each log twice, exposes live progress, and clears it when done', async () => {
  const f = fixture()
  let reads = 0
  f.services.sessionQuery.readSession = async () => { reads += 1; return { inheritedEventCount: 0, events: [] } }
  const gates = { a: null, b: null }
  f.registry.archiveSession = async (id) => { await new Promise((resolve) => { gates[id] = resolve }) }
  const plan = await f.invoke('sessions-archive-plan', { ids: ['a', 'b'] })
  assert.equal(reads, 2, 'plan reads each log once')
  const executing = f.invoke('sessions-archive', { planId: plan.value.planId })
  const progressNow = await f.invoke('sessions-archive-progress', { planId: plan.value.planId })
  assert.deepEqual(progressNow.value, { done: 0, total: 2 })
  await new Promise((resolve) => setImmediate(resolve))
  gates.a()
  await new Promise((resolve) => setImmediate(resolve))
  const progressHalf = await f.invoke('sessions-archive-progress', { planId: plan.value.planId })
  assert.equal(progressHalf.value.done, 1, 'progress advances as items settle')
  gates.b()
  await new Promise((resolve) => setImmediate(resolve))
  const result = await executing
  assert.equal(result.value.results.every((item) => item.archived), true)
  assert.equal((await f.invoke('sessions-archive-progress', { planId: plan.value.planId })).error, 'unknown-archive-plan', 'progress record is dropped when execution finishes')
  assert.equal(reads, 4, 'each log is read twice (plan + per-item), not three times')
})

test('archive one-click submit downgrades a changed log to per-item refusal', async () => {
  const f = fixture({ persistenceListSnapshots: async service => service.listSnapshots() })
  f.services.sessionPersistence = { async listSnapshots() { return [{ header: { id: 'a' } }] } }
  let snapshot = { inheritedEventCount: 0, events: [] }
  f.services.sessionQuery.readSession = async () => snapshot
  const plan = await f.invoke('sessions-archive-plan', { ids: ['a'] })
  assert.equal(plan.value.requiresConfirmation, false)
  snapshot = { inheritedEventCount: 0, events: [{ type: 'plugin:worktree/created', seq: 1, ignorable: true, data: { path: '/new', branch: 'topic', baseCommit: 'abc', repositoryRoot: '/repo' } }] }
  const result = await f.invoke('sessions-archive', { planId: plan.value.planId, withoutConfirmation: true })
  assert.equal(result.value.results[0].archived, false)
  assert.equal(result.value.results[0].error, 'archive-confirmation-required', 'a risk appearing after preview must not archive without explicit confirmation')
  assert.deepEqual(f.calls, [])
})

test('archive confirmation rejects a log change landing between the preview read and revision capture', async () => {
  let revisions = { a: 'r1' }
  const f = fixture({ persistenceListSnapshots: async () => Object.entries(revisions).map(([id, revision]) => ({ header: { id }, revision })) })
  f.services.sessionPersistence = {}
  let snapshot = { inheritedEventCount: 0, events: [] }
  let reads = 0
  f.services.sessionQuery.readSession = async () => {
    reads += 1
    const current = snapshot
    // 旧实现先读清单、再读日志、最后才取 revision；这里模拟日志在两次观测之间前进到 r2。
    if (reads === 1) revisions = { a: 'r2' }
    return current
  }
  f.services.sessionQuery.readTitleSnapshots = async ids => ids.map(sessionId => ({ sessionId, status: 'fulfilled', value: { title: { title: 'Preview title' } } }))
  const plan = await f.invoke('sessions-archive-plan', { ids: ['a'] })
  assert.equal(plan.value.sessions[0].worktree, 'none-recorded')
  snapshot = { inheritedEventCount: 0, events: [{ type: 'plugin:worktree/created', seq: 1, ignorable: true, data: { path: '/new', branch: 'topic', baseCommit: 'abc', repositoryRoot: '/repo' } }] }
  const revalidated = await f.invoke('sessions-archive', { planId: plan.value.planId })
  assert.equal(revalidated.value.results[0].archived, false)
  assert.equal(revalidated.value.results[0].error, 'archive-plan-stale', 'a risk change is caught per item at submit')
  assert.deepEqual(f.calls, [])
})

test('archive confirmation rechecks identity state and disposal after awaits', async () => {
  const archived = fixture()
  const archivedPlan = await archived.invoke('sessions-archive-plan', { ids: ['a'] })
  archived.registry.archivedSessionIds = ['a']
  assert.equal((await archived.invoke('sessions-archive', { planId: archivedPlan.value.planId })).error, 'archive-plan-stale')
  assert.deepEqual(archived.calls, [])

  const disposed = fixture()
  let reads = 0
  disposed.services.sessionQuery.readSession = async () => {
    reads += 1
    if (reads === 2) disposed.dispose()
    return { inheritedEventCount: 0, events: [] }
  }
  const disposedPlan = await disposed.invoke('sessions-archive-plan', { ids: ['a'] })
  const disposedResult = await disposed.invoke('sessions-archive', { planId: disposedPlan.value.planId })
  assert.equal(disposedResult.value.results[0].archived, false)
  assert.equal(disposedResult.value.results[0].error, 'archive-plan-stale', 'disposal detected during the submit re-read still refuses the archive')
  assert.deepEqual(disposed.calls, [])
})

test('archive batch reports partial failure without rollback; cleanup events are revision guarded', async () => {
  const f = fixture()
  f.registry.archiveSession = async id => {
    if (id === 'b') { const error = new Error('active'); error.name = 'WorkspaceActiveSessionError'; throw error }
    f.registry.archivedSessionIds.push(id)
    f.emit({ sessionId: id, path: '/checkout', cleanup: { revision: 2, status: 'scheduled' } })
  }
  const plan = await f.invoke('sessions-archive-plan', { ids: ['a', 'b'] })
  const result = await f.invoke('sessions-archive', { planId: plan.value.planId })
  assert.deepEqual(result.value.results.map(item => item.archived), [true, false])
  assert.equal(result.value.results[1].error, 'active-session-rejected')
  for (const cleanup of [{ revision: 2, status: 'removed' }, { revision: 1, status: 'retained' }, { revision: 2, status: 'scheduled' }]) f.emit({ sessionId: 'a', cleanup })
  let status = await f.invoke('sessions-archive-status', { ids: ['a'] })
  assert.equal(status.value.items[0].cleanup.status, 'removed')
  f.registry.archivedSessionIds = []
  status = await f.invoke('sessions-archive-status', { ids: ['a'] })
  assert.equal(status.value.items[0].cleanup.status, 'unknown', 'unarchive never claims files restored')
})


test('preview sanitizes backend failures, returns titles, and releases cleanup listener', async () => {
  const f = fixture()
  f.services.sessionQuery.readTitleSnapshots = async ids => ids.map(sessionId => ({ sessionId, status: 'fulfilled', value: { title: { title: 'Recognizable title' } } }))
  const plan = await f.invoke('sessions-archive-plan', { ids: ['a'] })
  assert.equal(plan.value.sessions[0].title, 'Recognizable title')
  assert.equal(plan.value.sessions[0].archived, false)
  f.services.sessionQuery.listSessions = async () => { throw new Error('/secret/backend/path') }
  assert.equal(JSON.stringify(await f.invoke('sessions-archive-plan', { ids: ['a'] })).includes('/secret'), false)
  f.dispose()
  assert.equal(f.listeners.has('worktree/cleanup'), false)
})

test('archive preview classifies only explicit host rejections, never backend error messages', async () => {
  const f = fixture()
  f.services.sessionQuery.listSessions = async () => { throw new Error('session-not-found') }
  const result = await f.invoke('sessions-archive-plan', { ids: ['a'] })
  assert.deepEqual(result, { ok: false, error: 'archive-preview-unavailable' })
})

test('concurrent preview requests cannot exceed plan limit', async () => {
  const f = fixture()
  const results = await Promise.all(Array.from({ length: 120 }, () => f.invoke('sessions-archive-plan', { ids: ['a'] })))
  assert.equal(results.filter(result => result.ok).length, 100)
  assert.equal(results.filter(result => result.error === 'archive-plan-limit').length, 20)
})


test('archive candidate follows strict owned records and is revalidated', async () => {
  const f = fixture()
  const candidate = { path: '/owned', branch: 'topic', baseCommit: 'abc', repositoryRoot: '/repo' }
  const record = (seq, data, ignorable = true) => ({ type: 'plugin:worktree/created', seq, ignorable, data })
  const snapshot = { inheritedEventCount: 5, events: [record(1, { ...candidate, path: '/inherited' }), record(5, { ...candidate, extra: true }), record(6, candidate, false), record(7, candidate), record(8, { ...candidate, path: '/later' })] }
  f.services.sessionQuery.readSession = async () => snapshot
  const plan = await f.invoke('sessions-archive-plan', { ids: ['a'] })
  assert.equal(plan.value.sessions[0].worktree, 'candidate')
  assert.deepEqual(plan.value.sessions[0].worktreeCandidate, candidate)
  snapshot.events[3].data = { ...candidate, path: '/changed' }
  const strictRevalidated = await f.invoke('sessions-archive', { planId: plan.value.planId })
  assert.equal(strictRevalidated.value.results[0].archived, false)
  assert.equal(strictRevalidated.value.results[0].error, 'archive-plan-stale')
  assert.deepEqual(f.calls, [])
  snapshot.events = [record(1, candidate)]
  assert.equal((await f.invoke('sessions-archive-plan', { ids: ['a'] })).value.sessions[0].worktree, 'none-recorded')
  delete snapshot.inheritedEventCount
  assert.equal((await f.invoke('sessions-archive-plan', { ids: ['a'] })).value.sessions[0].worktree, 'unknown')
  f.services.sessionQuery.readSession = async () => { throw new Error('backend unavailable') }
  assert.equal((await f.invoke('sessions-archive-plan', { ids: ['a'] })).ok, false)
})
