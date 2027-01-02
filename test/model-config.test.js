import test from 'node:test'
import assert from 'node:assert/strict'
import { createModelConfigRoutes, credentialTargetId } from '../model-config-routes.js'
import { createProviderAvailability } from '../provider-availability.js'
import { buildPiAiIndex } from '../model-workbench.js'
import { buildPiEvidence } from '../model-smart-fill.js'
import { MODEL_FIELDS, ROUTE_FIELDS, ROUTE_READONLY_FIELDS, COMPAT_GATES, displayProfile, containsSensitive, sensitiveHeader, validateField, patchFields } from '../model-config-schema.js'
import { createWriteScopeFixture, volatileProviderSchema } from './helpers/write-scope-fixture.js'
import { createCredentialGrantsFixture } from './helpers/credential-grants-fixture.js'
import { createQuotaCredentials } from '../quota-credentials.js'

test('built-in provider accepts and persists models outside its installed catalog', async () => {
  const env = host({ profiles: { builtin: { models: [{ id: 'existing' }] } } })
  const opened = await env.call('models3-open', { route: 'builtin' })
  assert.equal(opened.ok, true)
  const added = await env.call('models3-add-models', { sessionId: opened.value.sessionId, modelIds: ['outside-installed-catalog'] })
  assert.equal(added.ok, true, added.error)
  assert.deepEqual(env.raw.providers.builtin.models.map((model) => model.id), ['existing', 'outside-installed-catalog'])
  const reopened = await env.call('models3-open', { route: 'builtin' })
  assert.ok(reopened.value.profile.models.some((model) => model.id === 'outside-installed-catalog'))
})

test('pi-ai catalog is parsed once per process across models3 endpoints', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', models: [{ id: 'one' }] } } })
  assert.equal((await env.call('models3-snapshot', {})).ok, true)
  const opened = await env.call('models3-open', { route: 'relay' })
  assert.equal((await env.call('models3-fill', { route: 'relay', modelId: 'one' })).ok, true)
  assert.equal((await env.call('models3-add-models', { sessionId: opened.value.sessionId, modelIds: ['two'] })).ok, true)
  assert.equal((await env.call('models3-snapshot', {})).ok, true)
  // 目录（1 MB 上下、单次解析约 30 ms）按进程缓存：一次操作里多个端点不再各解析一遍。
  assert.equal(env.catalogCalls(), 1)
})

test('pi-ai catalog load failure is not cached and the next endpoint retries', async () => {
  let attempt = 0
  const env = host({
    profiles: {},
    catalogLoader: async () => {
      attempt += 1
      if (attempt === 1) throw new Error('disk')
      return { channelIds: new Set(['builtin']), byModelId: new Map() }
    },
  })
  const first = await env.call('models3-snapshot', {})
  assert.equal(first.ok, false)
  assert.equal(first.error, 'catalog-unavailable')
  const second = await env.call('models3-snapshot', {})
  assert.equal(second.ok, true)
  assert.equal(attempt, 2)
})

test('smart fill matches model identity without requiring a built-in provider protocol', async () => {
  let target
  const env = host({
    profiles: { builtin: { models: [{ id: 'extra-model' }] } },
    catalog: { channelIds: new Set(['builtin']), byModelId: new Map([['catalog-model', [{ channel: 'builtin', api: 'openai-completions' }]]]) },
    smartFill: async (value) => { target = value; return { groups: [], sources: [] } },
  })
  const result = await env.call('models3-fill', { route: 'builtin', modelId: 'extra-model' })
  assert.equal(result.ok, true, result.error)
  assert.equal(target.api, '')
  assert.equal(target.channel, '')
  assert.equal(target.modelOnly, true)
  assert.equal(target.modelId, 'extra-model')
  assert.equal(env.calls.length, 0)
})

const clone = (x) => structuredClone(x)
function host({ profiles, quotaUsers, inherited = {}, schema, providerAvailability, notifyProviderAvailability, secret = {}, failSave = false, failSnapshot = false, ref = {}, smartFill, storeMutate, catalogLoader, home, overlays, withProfileContext = true, catalog = { channelIds: new Set(['builtin']), byModelId: new Map() }, grants } = {}) {
  // Modern writes are classified by the real installed Loader packages reading
  // real patch files, so each host builds its own profile/home layout.
  const fixture = createWriteScopeFixture({ home, overlays })
  const raw = { providers: clone(profiles ?? { relay: { api: 'openai-completions', baseURL: 'http://127.0.0.1/v1', models: [{ id: 'one', unknown: { keep: 3 } }, { id: 'two' }], vendorExtra: true } }) }
  let revision = 1
  const calls = []
  const entry = {
    options: { id: 'renamed-owner', name: '@deepseek-ai/dsh-llm-pi-ai', config: raw },
    fiber: { state: 2, uid: 'test-owner', runtime: { Config: { toJSON: () => volatileProviderSchema() } } },
  }
  const settings = { describe: () => [{ ns: entry.options.id, revision, schema, value: { providers: raw.providers } }], mutate: async (ns, ops, expected) => {
    if (expected !== revision) { const err = new Error('stale'); err.code = 'SETTINGS_CONFLICT'; throw err }
    if (failSave) throw new Error('schema error includes NEVER_PRINT_SECRET')
    const next = clone(raw)
    for (const op of ops) {
      let parent = next; let base = inherited
      for (const key of op.path.slice(0, -1)) { parent = parent[key] ??= {}; base = base?.[key] }
      if (op.op === 'set') parent[op.path.at(-1)] = clone(op.value)
      else if (base?.[op.path.at(-1)] !== undefined) parent[op.path.at(-1)] = clone(base[op.path.at(-1)])
      else delete parent[op.path.at(-1)]
    }
    raw.providers = next.providers; revision++; calls.push({ ns, ops, expected })
  } }
  const state = { providers: {}, removed: {}, recovery: {}, validations: {} }
  const store = { load: async () => clone(state), mutate: async (fn) => { if (failSnapshot) throw new Error('disk'); const next = clone(state); await fn(next); if (storeMutate) await storeMutate(next, state, { raw, bump: () => revision++ }); Object.assign(state, next) } }
  const keys = clone(secret); const credentialCalls = []
  const credentials = { describe: async (id) => ({ configured: Object.hasOwn(keys, id), writable: true }), set: async (id, key) => { credentialCalls.push({ id }); keys[id] = key }, resolve: async (id) => ({ value: keys[id] }), unset: async () => { throw new Error('must never delete') } }
  const editor = {
    documentPath: fixture.documentPath,
    configuration: () => [{ entry, inherited, override: raw }],
    edit: async (target, change) => {
      if (failSave) throw new Error('schema error includes NEVER_PRINT_SECRET')
      if (target !== entry) throw new Error('owner replaced')
      const before = clone(raw)
      const next = change(clone(raw), clone(inherited))
      for (const key of Object.keys(raw)) delete raw[key]
      Object.assign(raw, next)
      calls.push({ ns: entry.options.id, expected: revision, before, after: clone(next) })
      revision++
    },
  }
  const services = {
    settings,
    configEditor: editor,
    credentials,
    ...(withProfileContext ? { profileContext: fixture.profileContext } : {}),
  }
  const ctx = new Proxy({ get: (id) => services[id] }, { get: (target, key) => { if (key !== 'get') throw new Error('undeclared service'); return target[key] } })
  let catalogCalls = 0
  const loadPiCatalog = async () => {
    catalogCalls += 1
    return catalogLoader === undefined ? catalog : catalogLoader(catalogCalls)
  }
  const cleared = []
  grants ??= createCredentialGrantsFixture()
  const routes = createModelConfigRoutes({ ctx, quotaUsers, workbenchStore: store, credentialGrants: grants, providerAvailability, notifyProviderAvailability, smartFill, loadPiCatalog, clearProviderAuth: id => cleared.push(id), loadSubagentRoute: async () => ref.subagent, loadAgentDefaultModelSelection: () => ref.main })
  const call = async (id, data) => routes[id].handle(data)
  const open = async () => (await call('models3-open', { route: 'relay' })).value
  return { raw, state, calls, keys, credentialCalls, call, open, cleared, routes, grants, bump: () => revision++, services, fixture, catalogCalls: () => catalogCalls }
}

test('model configuration audits writes and probes, not ordinary reads', () => {
  const { routes } = host()
  for (const [id, endpoint] of Object.entries(routes)) {
    const audited = /-commit$|^models3-(model-enabled|models-enabled-batch|bind-source|save-model|add-models|save-route|discover)$/.test(id)
    assert.equal(endpoint.audit === true, audited, id)
  }
})

test('provider disable and successful key replacement clear only the affected auth warning', async () => {
  const env = host({ providerAvailability: { enabled: () => true, modelEnabled: () => true, set: async () => ({ enabled: false }) } })
  const { sessionId } = await env.open()
  const disable = await env.call('models3-enabled-preview', { sessionId, enabled: false })
  assert.equal((await env.call('models3-enabled-commit', { planId: disable.value.planId })).ok, true)
  assert.deepEqual(env.cleared, ['relay'])
  const credential = await env.call('models3-credential-preview', { sessionId })
  assert.equal((await env.call('models3-credential-commit', { planId: credential.value.planId, key: 'fixture' })).value.saved, true)
  assert.deepEqual(env.cleared, ['relay', 'relay'])
})

test('advanced compat is gated by exact host schema, protocol, scope and enum', async () => {
  const schema = { uid: 1, refs: {
    1: { type: 'object', dict: { providers: 2 } }, 2: { type: 'dict', inner: 3 },
    3: { type: 'object', dict: { compat: 4, models: 8 } },
    4: { type: 'object', dict: { requiresToolsWithToolHistory: 5, promptCacheKeyMode: 6 } },
    5: { type: 'boolean' }, 6: { type: 'union', list: [7] }, 7: { type: 'const', value: 'auto' },
    8: { type: 'array', inner: 9 }, 9: { type: 'object', dict: { compat: 10 } },
    10: { type: 'object', dict: { supportsMessageThreads: 5 } },
  } }
  const profiles = { relay: { api: 'openai-completions', compat: { futureFlag: true }, models: [{ id: 'one' }] } }
  const env = host({ schema, profiles, inherited: { providers: { relay: { compat: { promptCacheKeyMode: 'auto' } } } } })
  const opened = await env.open()
  assert.deepEqual(opened.schema.routeCompatKeys, ['requiresToolsWithToolHistory', 'promptCacheKeyMode'])
  assert.deepEqual(opened.schema.modelCompatKeys, [])
  const saveRoute = (compat) => env.call('models3-save-route', { sessionId: opened.sessionId, patch: { compat } })
  assert.equal((await saveRoute({ promptCacheKeyMode: 'disabled' })).error, 'schema-invalid')
  assert.equal((await saveRoute({ supportsMessageThreads: true })).error, 'compat-not-offered')
  assert.equal((await env.call('models3-save-model', { sessionId: opened.sessionId, modelId: 'one', patch: { compat: { requiresToolsWithToolHistory: true } } })).error, 'compat-not-offered')
  assert.equal(env.calls.length, 0)
  assert.equal((await saveRoute({ requiresToolsWithToolHistory: true, promptCacheKeyMode: 'auto' })).ok, true)
  assert.deepEqual(env.raw.providers.relay.compat, { futureFlag: true, requiresToolsWithToolHistory: true, promptCacheKeyMode: 'auto' })
  const reopened = await env.open()
  assert.equal((await env.call('models3-save-route', { sessionId: reopened.sessionId, compatEdits: { futureFlag: null } })).error, 'compat-not-offered')
  assert.equal((await env.call('models3-save-route', { sessionId: reopened.sessionId, compatEdits: { promptCacheKeyMode: null } })).ok, true)
  // The guarded edit resolves an unset against the inherited layer, so the
  // persisted compat block keeps the inherited prompt-cache mode.
  assert.deepEqual(env.calls.at(-1).after.providers.relay.compat, { futureFlag: true, requiresToolsWithToolHistory: true, promptCacheKeyMode: 'auto' })
  assert.deepEqual(env.raw.providers.relay.compat, { futureFlag: true, requiresToolsWithToolHistory: true, promptCacheKeyMode: 'auto' })
  const old = host({ profiles })
  const oldOpened = await old.open()
  assert.deepEqual(oldOpened.schema.routeCompatKeys, [])
  assert.equal((await old.call('models3-save-route', { sessionId: oldOpened.sessionId, patch: { compat: { requiresToolsWithToolHistory: true } } })).error, 'compat-not-offered')
  assert.equal((await old.call('models3-save-route', { sessionId: oldOpened.sessionId, unset: ['compat'] })).error, 'compat-not-offered')
  assert.equal(old.calls.length, 0)
})
test('Gemini unknown host capability blocks creation before credentials and preserves raw edits', async () => {
  const env = host({ profiles: { relay: { api: 'google-generative-ai', apiKeyEnv: 'KEY', models: [{ id: 'one', reasoningEfforts: { max: 'legacy-wire' }, unknown: 7 }], vendor: true } } })
  const create = await env.call('models3-create-preview', { route: 'google', key: 'isolated-key', profile: { api: 'google-generative-ai', baseURL: 'https://gateway.example/v1beta', models: [{ id: 'new' }] } })
  assert.equal(create.error, 'protocol-unsupported')
  assert.equal(env.credentialCalls.length, 0)
  const opened = await env.open()
  assert.equal((await env.call('models3-save-model', { sessionId: opened.sessionId, modelId: 'one', patch: { name: 'Changed' } })).ok, true)
  assert.deepEqual(env.raw.providers.relay.models[0].reasoningEfforts, { max: 'legacy-wire' })
  assert.equal(env.raw.providers.relay.models[0].unknown, 7)
  const again = await env.open()
  const invalid = await env.call('models3-save-model', { sessionId: again.sessionId, modelId: 'one', patch: { reasoningEfforts: { high: 'arbitrary' } } })
  assert.equal(invalid.error, 'gemini-reasoning-invalid')
})
test('restoring inherited Google api cannot bypass unknown host capability', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', apiKeyEnv: 'KEY', models: [{ id: 'one' }] } }, inherited: { providers: { relay: { api: 'google-generative-ai' } } }, secret: { KEY: 'isolated-key' } })
  const opened = await env.open()
  const saved = await env.call('models3-save-route', { sessionId: opened.sessionId, patch: {}, unset: ['api'] })
  assert.equal(saved.error, 'protocol-unsupported')
  assert.equal(env.calls.length, 0)
})
test('Gemini catalog and smart fill omit off while keeping valid wires and other protocols unchanged', async () => {
  const api = 'google-generative-ai'
  const model = { api, id: 'one', baseUrl: 'https://example.org', reasoning: true, thinkingLevelMap: { off: null, low: 'low', high: 'high' } }
  const texts = { builtin: JSON.stringify({ [api]: { one: model } }) }
  const catalog = buildPiAiIndex(texts)
  const expected = { low: 'low', high: 'high' }
  assert.deepEqual(catalog.byModelId.get('one')[0].reasoningEfforts, expected)
  assert.deepEqual(buildPiEvidence(texts).records[0].reasoningEfforts, expected)
  const other = buildPiAiIndex({ vendor: JSON.stringify({ chat: { one: { ...model, api: 'openai-completions' } } }) })
  assert.deepEqual(other.byModelId.get('one')[0].reasoningEfforts, model.thinkingLevelMap)
  const env = host({ profiles: {}, catalog, smartFill: async () => ({ groups: [{ field: 'reasoningEfforts', candidates: [
    { value: model.thinkingLevelMap, adoptable: true, source: {} },
    { value: { off: null, high: 'bogus' }, adoptable: true, source: {} },
  ] }] }) })
  const result = await env.call('models3-fill', { route: 'builtin', modelId: 'one' })
  assert.deepEqual(result.value.groups[0].candidates.map(c => c.value), [expected])
  assert.equal(result.value.readonly[0].reason, 'gemini-reasoning-invalid')
  assert.throws(() => validateField('reasoningEfforts', model.thinkingLevelMap, { api }), /gemini-reasoning-invalid/)
})

test('first builtin route edit snapshots only written fields and undo removes the override', async () => {
  const env = host({ profiles: {} })
  const opened = await env.call('models3-open', { route: 'builtin' })
  const save = await env.call('models3-save-route', { sessionId: opened.value.sessionId, patch: { displayName: 'Custom' } })
  assert.equal(save.ok, true, save.error)
  assert.deepEqual(env.raw.providers.builtin, { displayName: 'Custom' })
  const preview = await env.call('models3-restore-preview', { route: 'builtin' })
  assert.equal(preview.ok, true, preview.error)
  assert.equal((await env.call('models3-restore-commit', { planId: preview.value.planId })).ok, true)
  assert.equal(env.raw.providers.builtin, undefined)
})

test('unwritten builtin supports credential setup and discovery still enforces HTTPS', async () => {
  const env = host({ profiles: {}, catalog: { channelIds: new Set(['builtin']), channels: [{ id: 'builtin', api: 'openai-completions', baseUrl: 'http://example.org' }], byModelId: new Map() } })
  const { sessionId } = (await env.call('models3-open', { route: 'builtin' })).value
  assert.equal((await env.call('models3-discover', { sessionId })).error, 'probe-insecure')
  const preview = await env.call('models3-credential-preview', { sessionId })
  assert.equal(preview.ok, true, preview.error)
  const commit = await env.call('models3-credential-commit', { planId: preview.value.planId, key: 'fixture' })
  assert.equal(commit.value.saved, true)
  assert.deepEqual(env.raw.providers.builtin, { apiKeyEnv: commit.value.ref })
})

test('Gemini smart fill never offers invalid wire mappings as adoptable', async () => {
  const env = host({ profiles: { relay: { api: 'google-generative-ai', models: [{ id: 'one' }] } }, smartFill: async () => ({ groups: [{ field: 'reasoningEfforts', candidates: [{ value: { max: 'maximum' }, adoptable: true, source: {} }] }] }) })
  const result = await env.call('models3-fill', { route: 'relay', modelId: 'one' })
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.groups, [])
  assert.equal(result.value.readonly[0].reason, 'gemini-reasoning-invalid')
})
test('new Profile editor: rejects prototype routes and treats dangerous model IDs only as own data keys', async () => {
  const env = host({ smartFill: async () => ({ groups: [{ field: 'contextWindow', options: [{ candidateId: 'cap', value: 128000, source: 'pi-ai', adoptable: true }] }], sources: [] }) })
  for (const id of ['__proto__', 'constructor', 'prototype']) {
    assert.equal((await env.call('models3-open', { route: id })).error, 'bad-route')
    assert.equal((await env.call('models3-fill', { route: id, modelId: 'one', api: 'openai-completions' })).error, 'bad-route')
  }
  const filled = await env.call('models3-fill', { route: 'relay', modelId: '__proto__' })
  assert.equal(filled.ok, true, filled.error)
  assert.equal((await env.call('models3-bind-source', { queryId: filled.value.queryId, sourceId: filled.value.candidates[0].id })).ok, true)
  assert.equal(Object.hasOwn(env.state.bindings.relay['openai-completions'], '__proto__'), true)
  assert.equal(Object.hasOwn(Object.prototype, 'openai-completions'), false)
})
test('new Profile editor: credential writes obey recovery gating and shared replacement requires an existing ref', async () => {
  const env = host(); const opened = await env.open()
  assert.equal((await env.call('models3-credential-preview', { sessionId: opened.sessionId, shared: true })).error, 'shared-ref-unavailable')
  const preview = await env.call('models3-credential-preview', { sessionId: opened.sessionId })
  env.state.recovery.relay = { reason: 'pending' }
  assert.equal((await env.call('models3-credential-commit', { planId: preview.value.planId, key: 'new' })).error, 'recovery-pending')
  assert.equal(env.credentialCalls.length, 0)
})
// 新字段经渠道编辑 RPC 写入并回读；越界组合在 RPC 层返回专用错误码。
test('new Profile editor: request image-count limits round-trip through the route RPC', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', baseURL: 'http://127.0.0.1/v1', models: [{ id: 'one' }] } } })
  const opened = await env.open()
  const saved = await env.call('models3-save-route', { sessionId: opened.sessionId, patch: { maxRequestImages: 30, imageOffloadCountQuantum: 5 } })
  assert.equal(saved.ok, true, saved.error)
  assert.equal(env.raw.providers.relay.maxRequestImages, 30)
  assert.equal(env.raw.providers.relay.imageOffloadCountQuantum, 5)
  const reopened = await env.call('models3-open', { route: 'relay' })
  assert.equal(reopened.value.profile.maxRequestImages, 30)
  assert.equal(reopened.value.profile.imageOffloadCountQuantum, 5)

  // 越界：单请求上限 30 却要每次卸载 100 张
  const bad = await env.call('models3-save-route', { sessionId: (await env.call('models3-open', { route: 'relay' })).value.sessionId, patch: { imageOffloadCountQuantum: 100 } })
  assert.equal(bad.ok, false)
  assert.equal(bad.error, 'image-offload-exceeds-limit')
  assert.equal(env.raw.providers.relay.imageOffloadCountQuantum, 5, 'a rejected patch must not touch the profile')
})

// pi-ai 0.2.3-alpha 起 `requestImageBudgetCount` / `requestImageMaxDimension` 属路由作用域：
// 快照必须携带、普通编辑原样保留，但插件没有对应编辑器与写入校验，写路径必须拒绝 set/unset，
// 不能借 unset 静默删除既有取值。
test('new Profile editor: pi image budget fields pass through snapshots but reject writes', async () => {
  const budget = { requestImageBudgetCount: 12, requestImageMaxDimension: 2000 }
  const env = host({ profiles: { relay: { api: 'openai-completions', baseURL: 'http://127.0.0.1/v1', models: [{ id: 'one' }], ...budget } } })
  const opened = await env.open()
  assert.equal(opened.profile.requestImageBudgetCount, 12, 'snapshot carries the stored budget count')
  assert.equal(opened.profile.requestImageMaxDimension, 2000, 'snapshot carries the stored max dimension')

  // 普通编辑只提交被改字段；未触及的图片预算原样留在配置里。
  const saved = await env.call('models3-save-route', { sessionId: opened.sessionId, patch: { baseURL: 'http://127.0.0.1/v2' } })
  assert.equal(saved.ok, true, saved.error)
  assert.equal(env.raw.providers.relay.requestImageBudgetCount, 12, 'ordinary edits pass the budget count through')
  assert.equal(env.raw.providers.relay.requestImageMaxDimension, 2000, 'ordinary edits pass the max dimension through')
  assert.equal(env.calls.at(-1).after.providers.relay.baseURL, 'http://127.0.0.1/v2')

  const unset = await env.call('models3-save-route', { sessionId: (await env.open()).sessionId, unset: ['requestImageMaxDimension'] })
  assert.equal(unset.ok, false, 'a client unset cannot delete the max dimension')
  assert.equal(unset.error, 'field-read-only')
  const set = await env.call('models3-save-route', { sessionId: (await env.open()).sessionId, patch: { requestImageBudgetCount: 5 } })
  assert.equal(set.ok, false, 'a client patch cannot author the budget count')
  assert.equal(set.error, 'field-read-only')
  assert.equal(env.calls.length, 1, 'rejected writes never reach the settings mutation')
  assert.equal(env.state.providers.relay.after.requestImageBudgetCount, 12)
  assert.equal(env.state.providers.relay.after.requestImageMaxDimension, 2000)
  assert.deepEqual(env.raw.providers.relay, { api: 'openai-completions', baseURL: 'http://127.0.0.1/v2', models: [{ id: 'one' }], ...budget })
})

test('new Profile editor: route creation cannot author pi image budget fields', async () => {
  const env = host()
  for (const field of ['requestImageBudgetCount', 'requestImageMaxDimension']) {
    const result = await env.call('models3-create-preview', { route: 'new-route', profile: { api: 'openai-completions', baseURL: 'https://example.com/v1', models: [{ id: 'one' }], [field]: 10 } })
    assert.equal(result.ok, false, `creating a route cannot set ${field}`)
    assert.equal(result.error, 'field-read-only')
  }
  assert.equal(env.calls.length, 0)
  assert.deepEqual(env.state.providers, {})
})

test('new Profile editor: pi image budget fields are read-only in the patch vocabulary', () => {
  assert.deepEqual([...ROUTE_READONLY_FIELDS].sort(), ['requestImageBudgetCount', 'requestImageMaxDimension'])
  for (const field of ROUTE_READONLY_FIELDS) {
    assert.ok(ROUTE_FIELDS.includes(field), `${field} stays in the installed vocabulary contract`)
    assert.throws(() => validateField(field, 10), /field-read-only/)
    assert.throws(() => patchFields({}, { [field]: 10 }, [], ROUTE_FIELDS), /field-read-only/)
    assert.throws(() => patchFields({ [field]: 10 }, {}, [field], ROUTE_FIELDS), /field-read-only/)
  }
  // 不在 patch/unset 里的既有值仍原样透传。
  const next = patchFields({ requestImageBudgetCount: 12, requestImageMaxDimension: 2000, models: [] }, { displayName: 'relay' }, [], ROUTE_FIELDS)
  assert.equal(next.requestImageBudgetCount, 12)
  assert.equal(next.requestImageMaxDimension, 2000)
})

test('new Profile editor: image-count defaults reject invalid saves before any write', async () => {
  for (const [limits, patch, unset] of [
    [{}, { imageOffloadCountQuantum: 51 }, []],
    [{ maxRequestImages: 100, imageOffloadCountQuantum: 80 }, {}, ['maxRequestImages']],
  ]) {
    const env = host({ profiles: { relay: { api: 'openai-completions', baseURL: 'https://example.com/v1', models: [{ id: 'one' }], ...limits } } })
    const before = clone(env.raw)
    const opened = await env.open()
    const result = await env.call('models3-save-route', { sessionId: opened.sessionId, patch, unset })
    assert.equal(result.error, 'image-offload-exceeds-limit')
    assert.deepEqual(env.raw, before)
    assert.equal(env.calls.length, 0)
    assert.deepEqual(env.state.providers, {}, 'rejection must precede recovery snapshot writes')
  }
})

test('new Profile editor: image-count validation uses the restored inherited values', async () => {
  for (const [inheritedLimits, patch, unset, expected] of [
    [{ maxRequestImages: 30 }, {}, ['maxRequestImages'], 'image-offload-exceeds-limit'],
    [{ maxRequestImages: 100 }, {}, ['maxRequestImages'], undefined],
    [{ imageOffloadCountQuantum: 90 }, { maxRequestImages: 60 }, ['imageOffloadCountQuantum'], 'image-offload-exceeds-limit'],
  ]) {
    const env = host({
      profiles: { relay: { api: 'openai-completions', baseURL: 'https://example.com/v1', models: [{ id: 'one' }], maxRequestImages: 100, imageOffloadCountQuantum: 80 } },
      inherited: { providers: { relay: inheritedLimits } },
    })
    const before = clone(env.raw)
    const opened = await env.open()
    const result = await env.call('models3-save-route', { sessionId: opened.sessionId, patch, unset })
    assert.equal(result.error, expected)
    if (expected) {
      assert.deepEqual(env.raw, before)
      assert.equal(env.calls.length, 0)
      assert.deepEqual(env.state.providers, {})
    } else {
      assert.equal(result.ok, true)
      assert.equal(env.raw.providers.relay.maxRequestImages, 100)
    }
  }
})

test('new Profile editor: image-count defaults reject invalid channel creation without side effects', async () => {
  const env = host()
  const profile = { api: 'openai-completions', baseURL: 'https://example.com/v1', models: [{ id: 'one' }], imageOffloadCountQuantum: 51 }
  const invalid = await env.call('models3-create-preview', { route: 'new-route', profile, key: 'not-stored' })
  assert.equal(invalid.error, 'image-offload-exceeds-limit')
  assert.equal(env.calls.length, 0)
  assert.equal(env.credentialCalls.length, 0)
  assert.deepEqual(env.state.providers, {})
  const valid = await env.call('models3-create-preview', { route: 'new-route', profile: { ...profile, maxRequestImages: 2, imageOffloadCountQuantum: 2 } })
  assert.equal(valid.ok, true)
})

test('new Profile editor: image-count defaults validate without materializing defaults', () => {
  assert.throws(() => patchFields({}, { imageOffloadCountQuantum: 51 }, [], ROUTE_FIELDS), /image-offload-exceeds-limit/)
  assert.deepEqual(patchFields({}, { maxRequestImages: 2 }, [], ROUTE_FIELDS), { maxRequestImages: 2 })
  assert.deepEqual(patchFields({}, { imageOffloadCountQuantum: 50 }, [], ROUTE_FIELDS), { imageOffloadCountQuantum: 50 })
})

test('new Profile editor: token-count metadata is not a secret and unknown benign fields survive', () => {
  assert.equal(containsSensitive({ inputTokens: 100, outputTokens: 20, maxOutputTokens: 4096 }), false)
  assert.equal(containsSensitive({ accessToken: 'secret' }), true)
})
test('new Profile editor: complete field vocabulary and per-protocol compat gates', () => {
  assert.deepEqual(MODEL_FIELDS, ['name', 'contextWindow', 'maxTokens', 'input', 'reasoningEfforts', 'compat'])
  assert.ok(ROUTE_FIELDS.includes('headers')); assert.ok(ROUTE_FIELDS.includes('requestImagePixelBudget'))
  for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages']) assert.ok(COMPAT_GATES[api].length)
  assert.doesNotThrow(() => validateField('compat', { supportsStore: false }, { api: 'openai-completions' }))
  assert.throws(() => validateField('compat', { supportsStore: false }, { api: 'anthropic-messages' }), /compat-not-offered/)
  assert.throws(() => validateField('compat', { supportsOpenAIGrammarTools: true }, { api: 'openai-responses' }), /compat-not-offered/)
  assert.throws(() => validateField('reasoningEfforts', { high: null }), /schema-invalid/)
  assert.doesNotThrow(() => validateField('reasoningEfforts', { high: 'custom-wire', off: null }))
  assert.doesNotThrow(() => validateField('baseURL', 'http://127.0.0.1/v1'))
  assert.throws(() => validateField('baseURL', 'file:///etc/passwd'), /bad-base-url/)
})
// 0.2.2-alpha.3 起 pi-ai 新增两个请求级图片数量参数：插件必须能透传/校验，
// 且写入前拦住宿主会直接抛错的组合（quantum 不得超过 maxRequestImages）。
test('new Profile editor: request image-count limits are validated and cross-checked', () => {
  assert.ok(ROUTE_FIELDS.includes('maxRequestImages'))
  assert.ok(ROUTE_FIELDS.includes('imageOffloadCountQuantum'))
  for (const field of ['maxRequestImages', 'imageOffloadCountQuantum']) {
    assert.doesNotThrow(() => validateField(field, 10))
    for (const bad of [0, -1, 1.5, '10', null]) assert.throws(() => validateField(field, bad), /schema-invalid/, `${field}=${String(bad)}`)
  }
  const raw = { displayName: 'relay', maxRequestImages: 20, models: [] }
  // 合法：卸载步长不超过上限
  assert.equal(patchFields(raw, { imageOffloadCountQuantum: 5 }, [], ROUTE_FIELDS, 'openai-completions').imageOffloadCountQuantum, 5)
  // 越界：在交给宿主完整配置校验前返回专用错误码
  assert.throws(() => patchFields(raw, { imageOffloadCountQuantum: 40 }, [], ROUTE_FIELDS, 'openai-completions'), /image-offload-exceeds-limit/)
  assert.throws(() => patchFields({ displayName: 'relay', models: [] }, { maxRequestImages: 3, imageOffloadCountQuantum: 4 }, [], ROUTE_FIELDS, 'openai-completions'), /image-offload-exceeds-limit/)
  // 缺省上限为 50，步长 9 合法且不物化默认值
  assert.doesNotThrow(() => patchFields({ displayName: 'relay', models: [] }, { imageOffloadCountQuantum: 9 }, [], ROUTE_FIELDS, 'openai-completions'))
  // 展示面按白名单透出，不泄漏其它键
  const dto = displayProfile({ ...raw, maxRequestImages: 20, imageOffloadCountQuantum: 4, secretish: 1 })
  assert.equal(dto.maxRequestImages, 20)
  assert.equal(dto.imageOffloadCountQuantum, 4)
  assert.equal('secretish' in dto, false)
})
test('new Profile editor: sensitive headers and unknown secret fields never reach Display DTO', () => {
  for (const name of ['Authorization', 'aUtHoRiZaTiOn', 'Proxy-Authorization', 'X-API-Key', 'Cookie', 'X-Auth-Token']) assert.equal(sensitiveHeader(name), true)
  const raw = { headers: { Authorization: 'SECRET_VALUE', 'X-Trace': 'public' }, token: 'SECRET_VALUE', models: [{ id: 'one', name: 'One', secret: 'SECRET_VALUE' }] }
  const dto = displayProfile(raw)
  assert.equal(JSON.stringify(dto).includes('SECRET_VALUE'), false)
  assert.deepEqual(dto.headers, { 'X-Trace': 'public' })
  assert.equal(containsSensitive(raw), true)
})
test('new Profile editor: resetting a replaced model-array field restores the matching inherited model value', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', models: [{ id: 'one', name: 'Override', contextWindow: 128000 }] } }, inherited: { providers: { relay: { api: 'openai-completions', models: [{ id: 'one', name: 'Inherited', contextWindow: 64000 }] } } } }); const opened = await env.open()
  assert.equal((await env.call('models3-save-model', { sessionId: opened.sessionId, modelId: 'one', patch: {}, unset: ['name', 'contextWindow'] })).ok, true)
  assert.deepEqual(env.raw.providers.relay.models, [{ id: 'one', name: 'Inherited', contextWindow: 64000 }])
})
test('new Profile editor: explicit unset survives JSON transport and preserves unknown model/route fields', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', baseURL: 'https://relay.example/v1', vendor: 3, models: [{ id: 'one', name: 'Remove', input: ['text'], unknown: { keep: 1 } }, { id: 'two', untouched: true }] } } })
  const opened = await env.open()
  const payload = JSON.parse(JSON.stringify({ sessionId: opened.sessionId, modelId: 'one', patch: { contextWindow: 128000, reasoningEfforts: false }, unset: ['name'] }))
  const saved = await env.call('models3-save-model', payload)
  assert.equal(saved.ok, true, saved.error)
  assert.equal(env.raw.providers.relay.models[0].name, undefined)
  assert.deepEqual(env.raw.providers.relay.models[0].unknown, { keep: 1 })
  assert.equal(env.raw.providers.relay.vendor, 3)
  assert.deepEqual(env.raw.providers.relay.models[1], { id: 'two', untouched: true })
  assert.equal(env.state.providers.relay.before.models[0].name, 'Remove')
  assert.equal(env.state.providers.relay.status, 'applied')
})
test('new Profile editor: edited snapshot cannot overwrite changes made since opening', async () => {
  const env = host(); const opened = await env.open(); env.bump()
  const saved = await env.call('models3-save-model', { sessionId: opened.sessionId, modelId: 'one', patch: { name: 'lost' } })
  assert.equal(saved.error, 'conflict'); assert.equal(env.calls.length, 0)
})
test('new Profile editor: revision changes during snapshot persistence are rejected inside the host write gate', async () => {
  let triggered = false
  const env = host({ storeMutate: async (_next, _state, controls) => { if (!triggered) { triggered = true; controls.raw.providers.relay.vendorExternal = 42; controls.bump() } } }); const opened = await env.open()
  const saved = await env.call('models3-save-model', { sessionId: opened.sessionId, modelId: 'one', patch: { name: 'Lost' } })
  assert.equal(saved.error, 'conflict'); assert.equal(env.calls.length, 0); assert.equal(env.raw.providers.relay.vendorExternal, 42)
  assert.deepEqual(env.state.providers, {})
})
test('new Profile editor: compat edits can restore offered-key inheritance while retaining unknown keys', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', models: [{ id: 'one', compat: { supportsStore: true, supportsUsageInStreaming: true, vendor: 7 } }] } } }); const opened = await env.open()
  const saved = await env.call('models3-save-model', { sessionId: opened.sessionId, modelId: 'one', patch: { compat: { supportsStore: false } } })
  assert.equal(saved.ok, true, saved.error)
  assert.deepEqual(env.raw.providers.relay.models[0].compat, { supportsStore: false, vendor: 7 })
})
test('new Profile editor: snapshot failure prevents config write', async () => {
  const env = host({ failSnapshot: true }); const opened = await env.open()
  const saved = await env.call('models3-save-model', { sessionId: opened.sessionId, modelId: 'one', patch: { name: 'lost' } })
  assert.equal(saved.ok, false); assert.equal(env.calls.length, 0)
})
test('new Profile editor: sensitive header profile is not copied to sidecar or deletable', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', headers: { 'X-Api-Key': 'SECRET' }, models: [{ id: 'one' }] } } }); const opened = await env.open()
  assert.equal(JSON.stringify(opened).includes('SECRET'), false)
  assert.equal((await env.call('models3-remove-preview', { sessionId: opened.sessionId })).error, 'sensitive-snapshot')
  assert.equal(env.calls.length, 0); assert.deepEqual(env.state.removed, {})
})
test('new Profile editor: primary and fallback subagent references block removal, unrelated primary model does not', async () => {
  const env = host({ ref: { main: { provider: 'relay', model: 'two' }, subagent: { mode: 'custom', provider: 'other', model: 'x', fallbacks: [{ provider: 'relay', model: 'one' }] } } }); const opened = await env.open()
  const preview = await env.call('models3-remove-preview', { sessionId: opened.sessionId, modelIds: ['one'] })
  assert.equal(preview.value.blocked, true); assert.deepEqual(preview.value.references.map((x) => x.kind), ['subagent-fallback'])
  const removed = await env.call('models3-remove-commit', { planId: preview.value.planId })
  assert.equal(removed.error, 'removal-blocked'); assert.equal(env.calls.length, 0)
})
test('existing model ID rename preserves fields and rejects duplicates or referenced identity removal', async () => {
  const env = host(); const opened = await env.open()
  const saved = await env.call('models3-save-model', { sessionId: opened.sessionId, originalModelId: 'one', modelId: 'renamed', patch: { name: 'Renamed' } })
  assert.equal(saved.ok, true, saved.error)
  assert.deepEqual(env.raw.providers.relay.models[0], { id: 'renamed', name: 'Renamed', unknown: { keep: 3 } })
  const reopened = await env.open()
  assert.equal((await env.call('models3-save-model', { sessionId: reopened.sessionId, originalModelId: 'renamed', modelId: 'two' })).error, 'duplicate-model')
  const blocked = host({ ref: { subagent: { mode: 'custom', provider: 'relay', model: 'one' } } }); const baseline = await blocked.open()
  assert.equal((await blocked.call('models3-save-model', { sessionId: baseline.sessionId, originalModelId: 'one', modelId: 'renamed' })).error, 'removal-blocked')
  assert.equal(blocked.calls.length, 0)
})
test('adding a model to an unconfigured built-in writes only the models key', async () => {
  const env = host({ profiles: {}, catalog: { channelIds: new Set(['builtin']), channels: [{ id: 'builtin', name: 'Builtin', api: 'openai-completions', baseUrl: 'https://vendor.example/v1' }], byModelId: new Map() } })
  const opened = await env.call('models3-open', { route: 'builtin' })
  const saved = await env.call('models3-add-models', { sessionId: opened.value.sessionId, modelIds: ['extra'] })
  assert.equal(saved.ok, true, saved.error)
  assert.deepEqual(env.raw.providers.builtin, { models: [{ id: 'extra' }] })
  assert.deepEqual(env.calls[0].after, { providers: { builtin: { models: [{ id: 'extra' }] } } })
})
test('renaming a disabled model is refused rather than silently enabling the new ID', async () => {
  const policy = { loading: Promise.resolve(), modelEnabled: (_provider, model) => model !== 'one' }
  const env = host({ providerAvailability: policy }); const opened = await env.open()
  const saved = await env.call('models3-save-model', { sessionId: opened.sessionId, originalModelId: 'one', modelId: 'new-id' })
  assert.equal(saved.error, 'disabled-model-rename')
  assert.equal(env.calls.length, 0)
  assert.equal(env.raw.providers.relay.models[0].id, 'one')
})
test('provider deletion preview includes exact primary and fallback conflicts', async () => {
  const env = host({ ref: { subagent: { mode: 'custom', provider: 'relay', model: 'one', fallbacks: [{ provider: 'relay', model: 'two' }] } } }); const opened = await env.open()
  const preview = await env.call('models3-remove-preview', { sessionId: opened.sessionId })
  assert.equal(preview.value.removeRoute, true)
  assert.equal(preview.value.blocked, true)
  assert.deepEqual(preview.value.references, [{ kind: 'subagent-route', provider: 'relay', model: 'one' }, { kind: 'subagent-fallback', provider: 'relay', model: 'two' }])
})
test('new Profile editor: restore preview refuses any subsequent external mutation', async () => {
  const env = host(); const opened = await env.open()
  assert.equal((await env.call('models3-save-model', { sessionId: opened.sessionId, modelId: 'one', patch: { name: 'Saved' } })).ok, true)
  env.raw.providers.relay.vendorExtra = false; env.bump()
  const preview = await env.call('models3-restore-preview', { route: 'relay' })
  assert.equal(preview.error, 'restore-conflict'); assert.equal(env.calls.length, 1)
})
test('new Profile editor: deletion survives list disappearance and restores complete non-sensitive profile', async () => {
  const env = host(); const before = clone(env.raw.providers.relay); const opened = await env.open()
  const preview = await env.call('models3-remove-preview', { sessionId: opened.sessionId })
  assert.equal((await env.call('models3-remove-commit', { planId: preview.value.planId })).ok, true)
  const list = await env.call('models3-snapshot')
  assert.equal(list.value.removedRoutes[0].route, 'relay')
  const rescue = await env.call('models3-restore-preview', { route: 'relay' })
  assert.equal((await env.call('models3-restore-commit', { planId: rescue.value.planId })).ok, true)
  assert.deepEqual(env.raw.providers.relay, before)
})
test('new Profile editor: handles cannot be replayed across operation kinds', async () => {
  const env = host(); const opened = await env.open()
  const remove = await env.call('models3-remove-preview', { sessionId: opened.sessionId })
  assert.equal((await env.call('models3-create-commit', { planId: remove.value.planId })).error, 'unknown-plan')
  const create = await env.call('models3-create-preview', { route: 'created', profile: { api: 'openai-completions', baseURL: 'http://localhost/v1', models: [{ id: 'new' }] } })
  assert.equal((await env.call('models3-remove-commit', { planId: create.value.planId })).error, 'unknown-plan')
  assert.equal(env.calls.length, 0)
})
test('new Profile editor: creation carries baseline and never writes credentials or makes discovery requests', async () => {
  const env = host()
  const preview = await env.call('models3-create-preview', { route: 'created', profile: { api: 'openai-completions', baseURL: 'http://localhost/v1', models: [{ id: 'new' }] } })
  assert.equal(preview.ok, true, preview.error); env.bump()
  const save = await env.call('models3-create-commit', { planId: preview.value.planId })
  assert.equal(save.error, 'conflict'); assert.equal(env.calls.length, 0); assert.equal(env.credentialCalls.length, 0)
})
test('provider creation checks recovery, snapshot and revision before writing credentials', async () => {
  for (const opts of [{ failSnapshot: true }, { storeMutate: async (_, __, controls) => controls.bump() }, { recovery: true }]) {
    const env = host(opts)
    if (opts.recovery) env.state.recovery.created = { pending: true }
    const preview = await env.call('models3-create-preview', { route: 'created', key: 'NEVER_PRINT_SECRET', profile: { api: 'openai-completions', baseURL: 'https://example.org', models: [{ id: 'one' }] } })
    const result = await env.call('models3-create-commit', { planId: preview.value.planId })
    assert.equal(result.ok, false)
    assert.equal(env.credentialCalls.length, 0)
    assert.equal(env.calls.length, 0)
  }
})
test('provider creation serializes duplicate commits and reports a retained credential if configuration fails', { timeout: 3000 }, async () => {
  const env = host({ failSave: true })
  const preview = await env.call('models3-create-preview', { route: 'created', key: 'NEVER_PRINT_SECRET', profile: { api: 'openai-completions', baseURL: 'https://example.org', models: [{ id: 'one' }] } })
  const commit = () => env.call('models3-create-commit', { planId: preview.value.planId })
  const [first, duplicate] = await Promise.all([commit(), commit()])
  assert.equal(env.credentialCalls.length, 1)
  assert.equal(duplicate.error, 'unknown-plan')
  assert.equal(first.value.saved, false)
  assert.equal(first.value.configurationFailed, true)
  assert.equal(first.value.credentialStored, true)
  assert.equal(env.keys[first.value.ref], 'NEVER_PRINT_SECRET')
  assert.equal(env.state.providers.created, undefined)
  assert.equal(JSON.stringify([first, duplicate, env.state]).includes('NEVER_PRINT_SECRET'), false)
})
test('new Profile editor: credential update is refused if baseline changes during snapshot persistence', async () => {
  let triggered = false
  const env = host({ storeMutate: async (_next, _state, controls) => { if (!triggered) { triggered = true; controls.bump() } } }); const opened = await env.open()
  const preview = await env.call('models3-credential-preview', { sessionId: opened.sessionId })
  const result = await env.call('models3-credential-commit', { planId: preview.value.planId, key: 'new' })
  assert.equal(result.error, 'conflict'); assert.equal(env.credentialCalls.length, 0); assert.equal(env.calls.length, 0)
})
test('new Profile editor: failed configuration after explicit shared key update reports actual effect and never unsets existing key', async () => {
  const env = host({ profiles: { relay: { apiKeyEnv: 'SHARED', api: 'openai-completions', models: [{ id: 'one' }] }, other: { apiKeyEnv: 'SHARED', models: [{ id: 'x' }] } }, secret: { SHARED: 'original' }, failSave: true })
  const opened = await env.open()
  const preview = await env.call('models3-credential-preview', { sessionId: opened.sessionId, shared: true })
  assert.deepEqual(preview.value.users, ['relay', 'other'])
  const saved = await env.call('models3-credential-commit', { planId: preview.value.planId, key: 'replacement' })
  assert.equal(saved.ok, true); assert.equal(saved.value.saved, false); assert.equal(saved.value.credentialStored, true)
  assert.equal(env.keys.SHARED, 'replacement'); assert.equal(JSON.stringify(saved).includes('replacement'), false)
})
test('new Profile editor: safe edits and restores retain sensitive headers without copying values to snapshots', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', headers: { Authorization: 'TOP_SECRET', 'X-Public': 'yes' }, models: [{ id: 'one' }, { id: 'two' }] } } }); const opened = await env.open()
  assert.equal((await env.call('models3-save-model', { sessionId: opened.sessionId, modelId: 'one', patch: { name: 'Changed' } })).ok, true)
  assert.equal(JSON.stringify(env.state).includes('TOP_SECRET'), false)
  assert.equal(env.raw.providers.relay.headers.Authorization, 'TOP_SECRET')
  const preview = await env.call('models3-restore-preview', { route: 'relay' })
  assert.equal(preview.ok, true, preview.error)
  assert.equal(JSON.stringify(preview).includes('TOP_SECRET'), false)
  assert.equal((await env.call('models3-restore-commit', { planId: preview.value.planId })).ok, true)
  assert.equal(env.raw.providers.relay.headers.Authorization, 'TOP_SECRET')
  assert.equal(env.raw.providers.relay.models[0].name, undefined)
})
test('new Profile editor: reference alias is never treated as exact channel evidence', async () => {
  let queried
  const env = host({ smartFill: async (target) => { queried = target; return { groups: [], sources: [] } } })
  assert.equal((await env.call('models3-fill', { route: 'relay', modelId: 'one', referenceModelId: 'vendor/alias' })).ok, true)
  assert.equal(queried.modelId, 'vendor/alias'); assert.equal(queried.channel, ''); assert.equal(env.calls.length, 0)
})
test('new Profile editor: smart-fill forwards a bounded identity witness for alias lookups', async () => {
  const env = host({ smartFill: async () => ({ groups: [], sources: [], identity: { requestedModelId: 'cn:one', modelId: 'one', via: 'alias', kind: 'scope-prefix', recognizedBy: ['pi-ai', 'modelparams', 'nonsense', 42], openRouterFallback: { secret: 'must-not-cross' } } }) })
  const filled = await env.call('models3-fill', { route: 'relay', modelId: 'one' })
  assert.equal(filled.ok, true, filled.error)
  assert.deepEqual(filled.value.identity, {
    requestedModelId: 'cn:one',
    modelId: 'one',
    via: 'alias',
    kind: 'scope-prefix',
    recognizedBy: ['pi-ai', 'modelparams'],
  }, 'only bounded identity fields cross the RPC; unknown entries and fallback internals do not')
  // 桩不提供 identity 时字段缺席（旧宿主/旧桩兼容），不伪造精确身份。
  const plain = host({ smartFill: async () => ({ groups: [], sources: [] }) })
  assert.equal((await plain.call('models3-fill', { route: 'relay', modelId: 'one' })).value.identity, undefined)
})
test('new Profile editor: smart-fill queries never write draft/config and read-only candidates cannot be promoted', async () => {
  let queries = 0
  const env = host({ smartFill: async () => { queries++; return { groups: [{ field: 'contextWindow', options: [{ candidateId: 'cap', value: 128000, source: 'pi-ai', adoptable: true }] }, { field: 'reasoningEfforts', options: [{ candidateId: 'foreign', value: { high: 'not-for-this-channel' }, source: 'pi-ai', adoptable: false, readOnly: true }] }], sources: [] } } })
  assert.equal((await env.call('models3-fill', { route: 'relay', modelId: 'one', enabled: false })).value.mode, 'off')
  assert.equal(queries, 0)
  const filled = await env.call('models3-fill', { route: 'relay', modelId: 'one' })
  assert.equal(queries, 1); assert.equal(env.calls.length, 0)
  assert.deepEqual(filled.value.groups.map((x) => x.field), ['contextWindow'])
  assert.equal(filled.value.readonly[0].field, 'reasoningEfforts')
})
test('smart-fill DTO reports explicit reasoning support independently of missing level candidates', async () => {
  for (const supported of [true, false]) {
    const env = host({ smartFill: async () => ({ groups: [{ field: 'reasoningEfforts', supported, options: [] }], sources: [] }) })
    const filled = await env.call('models3-fill', { route: 'relay', modelId: 'one' })
    assert.equal(filled.value.reasoningSupported, supported)
    assert.deepEqual(filled.value.groups, [])
  }
})
test('new Profile editor: runtime test requires valid successful finish and uses saved single model', async () => {
  for (const chunks of [[], [{ type: 'text-delta', text: 'partial' }], [{ type: 'finish', reason: { kind: 'error' } }], [{ type: 'finish', reason: { kind: 'aborted' } }], [{ type: 'finish', reason: { kind: 'stop' } }], [{ type: 'text-delta', text: 'cut off' }, { type: 'finish', reason: { kind: 'max-tokens' } }], [{ type: 'block-end', block: { type: 'text', text: 'OK' } }, { type: 'finish', reason: { kind: 'stop' } }], [{ type: 'text-delta', text: 'OK' }, { type: 'finish', reason: { kind: 'stop' } }]]) {
    const env = host(); let requested
    env.services.llm = { stream: async function* (options) { requested = options; yield* chunks } }
    const opened = await env.open()
    const preview = await env.call('models3-test-preview', { sessionId: opened.sessionId, modelId: 'two' })
    const tested = await env.call('models3-test-commit', { planId: preview.value.planId })
    assert.equal(tested.value.ok, chunks.at(-1)?.reason?.kind === 'stop' && chunks.some((x) => x.type === 'text-delta' || x.type === 'block-end'))
    assert.equal(requested.model, 'two'); assert.deepEqual(requested.messages[0].content, [{ type: 'text', text: 'ping' }]); assert.equal(requested.maxTokens, 30000)
  }
})
test('model test returns sanitized upstream failure and finish reason without persistence', async () => {
  const env = host()
  env.services.llm = { stream: async function* () { yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UPSTREAM_ERROR', status: 404, message: 'Unknown model; authorization=Bearer sk-secret123 https://gateway.example?key=private' } } } } }
  const opened = await env.open()
  const preview = await env.call('models3-test-preview', { sessionId: opened.sessionId, modelId: 'two' })
  const result = await env.call('models3-test-commit', { planId: preview.value.planId })
  assert.equal(result.value.ok, false)
  assert.equal(result.value.finishReason, 'error')
  assert.equal(result.value.failure.code, 'UPSTREAM_ERROR')
  assert.equal(result.value.failure.status, 404)
  assert.equal(result.value.failure.stage, 'stream')
  assert.equal(JSON.stringify(result).includes('sk-secret123'), false)
  assert.equal(JSON.stringify(result).includes('gateway.example'), false)
  assert.equal(env.state.validations?.relay, undefined)
})

test('new Profile editor: default key replacement uses new independent reference and retains existing credential', async () => {
  const env = host({ profiles: { relay: { apiKeyEnv: 'SHARED', api: 'openai-completions', models: [{ id: 'one' }] } }, secret: { SHARED: 'original' } }); const opened = await env.open()
  const preview = await env.call('models3-credential-preview', { sessionId: opened.sessionId })
  assert.notEqual(preview.value.ref, 'SHARED')
  assert.equal((await env.call('models3-credential-commit', { planId: preview.value.planId, key: 'new-secret' })).ok, true)
  assert.equal(env.keys.SHARED, 'original'); assert.equal(env.raw.providers.relay.apiKeyEnv, preview.value.ref)
})
test('new Profile editor: snapshot returns only configured routes and provides unconfigured built-in templates', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', models: [{ id: 'one' }] } } })
  const snapshot = await env.call('models3-snapshot')
  assert.equal(snapshot.ok, true)
  assert.deepEqual(snapshot.value.routes.map((r) => r.route), ['relay'])
  assert.deepEqual(snapshot.value.templates.map((t) => t.id), ['builtin'])
})
test('new Profile editor: creation with key writes credentials atomically during commit', async () => {
  const env = host()
  const preview = await env.call('models3-create-preview', {
    route: 'with-key',
    profile: { displayName: 'Keyed', api: 'openai-completions', baseURL: 'https://key.example/v1', models: [{ id: 'k1' }] },
    key: 'secret-api-key',
  })
  assert.equal(preview.ok, true)
  assert.equal(env.credentialCalls.length, 0, 'key is not written in preview')
  const commit = await env.call('models3-create-commit', { planId: preview.value.planId })
  assert.equal(commit.ok, true)
  assert.equal(commit.value.credentialStored, true)
  assert.equal(env.credentialCalls.length, 1)
  assert.equal(env.raw.providers['with-key'].apiKeyEnv, env.credentialCalls[0].id)
  assert.equal(env.keys[env.raw.providers['with-key'].apiKeyEnv], 'secret-api-key')
})

// Write target: only the profile's own patch is editable. The Workbench never
// guesses when the host would write a shared home patch or a command-line
// overlay, because a full config override there pins the current profile's
// providers into every profile.
const scopeHome = (id = 'renamed-owner') => [{ id, config: { providers: { fromHome: { api: 'openai-completions' } } } }]

test('write scope: a profile-owned entry is reported editable and saves normally', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', models: [{ id: 'one' }] } } })
  const snapshot = await env.call('models3-snapshot')
  assert.equal(snapshot.value.writeScope, 'profile')
  const opened = await env.open()
  assert.equal(opened.writeScope, 'profile')
  assert.equal(opened.readOnly, false)
  const saved = await env.call('models3-save-route', { sessionId: opened.sessionId, patch: { displayName: 'Relay' } })
  assert.equal(saved.ok, true, saved.error)
})

test('write scope: a shared home override is read-only and every write is refused before side effects', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', models: [{ id: 'one' }] } }, home: scopeHome(), smartFill: async () => ({ groups: [] }) })
  const opened = await env.open()
  assert.equal(opened.writeScope, 'shared-home')
  assert.equal(opened.readOnly, true)
  const filled = await env.call('models3-fill', { route: 'relay', modelId: 'one', enabled: true })
  assert.equal((await env.call('models3-bind-source', { queryId: filled.value.queryId, sourceId: '' })).error, 'model-config-write-scope-shared-home')
  assert.equal(env.state.bindings, undefined)
  const saved = await env.call('models3-save-route', { sessionId: opened.sessionId, patch: { displayName: 'Mine' } })
  assert.equal(saved.error, 'model-config-write-scope-shared-home')
  assert.equal(env.calls.length, 0)
  const model = await env.call('models3-save-model', { sessionId: opened.sessionId, modelId: 'one', patch: { name: 'Mine' } })
  assert.equal(model.error, 'model-config-write-scope-shared-home')
  assert.equal(env.raw.providers.relay.displayName, undefined)
})

test('write scope: a shared home target refuses credential writes before the credential service runs', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', apiKeyEnv: 'KEY', models: [{ id: 'one' }] } }, home: scopeHome() })
  const opened = await env.open()
  const preview = await env.call('models3-credential-preview', { sessionId: opened.sessionId })
  const committed = await env.call('models3-credential-commit', { planId: preview.value.planId, key: 'new-secret' })
  assert.equal(committed.error, 'model-config-write-scope-shared-home')
  assert.equal(env.credentialCalls.length, 0, 'the guard precedes any credential write')
  assert.equal(env.calls.length, 0)
})

test('write scope: a command-line overlay target is read-only', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', models: [{ id: 'one' }] } }, overlays: [scopeHome()] })
  const opened = await env.open()
  assert.equal(opened.writeScope, 'overlay')
  assert.equal(opened.readOnly, true)
  const saved = await env.call('models3-save-route', { sessionId: opened.sessionId, patch: { displayName: 'Mine' } })
  assert.equal(saved.error, 'model-config-write-scope-overlay')
  assert.equal(env.calls.length, 0)
})

test('write scope: an unknowable target is read-only and never falls back to the profile', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', models: [{ id: 'one' }] } }, withProfileContext: false })
  const opened = await env.open()
  assert.equal(opened.writeScope, 'unknown')
  assert.equal(opened.readOnly, true)
  const saved = await env.call('models3-save-route', { sessionId: opened.sessionId, patch: { displayName: 'Mine' } })
  assert.equal(saved.error, 'model-config-write-scope-unknown')
  assert.equal(env.calls.length, 0)
})

function availabilityFixture(initial = {}) {
  let state = clone(initial)
  let mutations = 0
  const policy = createProviderAvailability({
    load: async () => clone(state),
    mutate: async (fn) => {
      mutations += 1
      const next = clone(state)
      fn(next)
      state = next
    },
  })
  return { policy, state: () => state, mutations: () => mutations }
}

test('provider availability setModels updates multiple models atomically and skips no-op writes', async () => {
  const fixture = availabilityFixture()
  await fixture.policy.loading

  const disabled = await fixture.policy.setModels('relay', ['one', 'two', 'one'], false)
  assert.deepEqual(disabled, { route: 'relay', modelIds: ['one', 'two'], enabled: false })
  assert.equal(fixture.mutations(), 1)
  assert.equal(fixture.policy.modelEnabled('relay', 'one'), false)
  assert.equal(fixture.policy.modelEnabled('relay', 'two'), false)
  assert.deepEqual(fixture.state().disabledModels, { '["relay","one"]': true, '["relay","two"]': true })

  const noop = await fixture.policy.setModels('relay', ['one', 'two'], false)
  assert.deepEqual(noop, { route: 'relay', modelIds: [], enabled: false })
  assert.equal(fixture.mutations(), 1)

  const enabled = await fixture.policy.setModels('relay', ['one', 'two', 'three'], true)
  assert.deepEqual(enabled, { route: 'relay', modelIds: ['one', 'two'], enabled: true })
  assert.equal(fixture.mutations(), 2)
  assert.equal(fixture.policy.modelEnabled('relay', 'one'), true)
  assert.equal(fixture.policy.modelEnabled('relay', 'two'), true)
  assert.deepEqual(fixture.state().disabledModels, {})
})

test('models3-models-enabled-batch disables and re-enables models atomically with single notification', async () => {
  const availability = availabilityFixture()
  let notifications = 0
  const env = host({
    profiles: { relay: { api: 'openai-completions', baseURL: 'http://127.0.0.1/v1', models: [{ id: 'one' }, { id: 'two' }, { id: 'three' }] } },
    providerAvailability: availability.policy,
    notifyProviderAvailability: () => { notifications += 1 },
  })
  const opened = await env.open()

  const disabled = await env.call('models3-models-enabled-batch', {
    sessionId: opened.sessionId,
    modelIds: ['one', 'two', 'one'],
    enabled: false,
  })
  assert.equal(disabled.ok, true, disabled.error)
  assert.deepEqual(disabled.value, { route: 'relay', enabled: false, updated: ['one', 'two'], skipped: [], disabled: ['one', 'two'] })
  assert.equal(availability.mutations(), 1)
  assert.equal(notifications, 1)
  assert.equal(availability.policy.modelEnabled('relay', 'one'), false)
  assert.equal(availability.policy.modelEnabled('relay', 'two'), false)
  assert.equal(availability.policy.modelEnabled('relay', 'three'), true)

  // 重复停用已停用模型时不触发落盘也不重复通知。
  const redundant = await env.call('models3-models-enabled-batch', {
    sessionId: opened.sessionId,
    modelIds: ['one', 'two'],
    enabled: false,
  })
  assert.equal(redundant.ok, true, redundant.error)
  assert.deepEqual(redundant.value, { route: 'relay', enabled: false, updated: [], skipped: [], disabled: ['one', 'two'] })
  assert.equal(availability.mutations(), 1)
  assert.equal(notifications, 1)

  // 批量启用恢复全部已停用模型，已启用模型不计入 updated。
  const enabled = await env.call('models3-models-enabled-batch', {
    sessionId: opened.sessionId,
    modelIds: ['one', 'two', 'three'],
    enabled: true,
  })
  assert.equal(enabled.ok, true, enabled.error)
  assert.deepEqual(enabled.value, { route: 'relay', enabled: true, updated: ['one', 'two'], skipped: [], disabled: [] })
  assert.equal(availability.mutations(), 2)
  assert.equal(notifications, 2)
  assert.equal(availability.policy.modelEnabled('relay', 'one'), true)
  assert.equal(availability.policy.modelEnabled('relay', 'two'), true)
  assert.equal(availability.policy.modelEnabled('relay', 'three'), true)
})

test('models3-models-enabled-batch skips referenced models when disabling while disabling remaining ones', async () => {
  const availability = availabilityFixture()
  let notifications = 0
  const env = host({
    profiles: {
      relay: {
        api: 'openai-completions',
        baseURL: 'http://127.0.0.1/v1',
        models: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }, { id: 'm4' }],
      },
    },
    providerAvailability: availability.policy,
    notifyProviderAvailability: () => { notifications += 1 },
    ref: {
      main: { provider: 'relay', model: 'm1' },
      subagent: {
        mode: 'custom',
        provider: 'relay',
        model: 'm2',
        fallbacks: [
          { provider: 'relay', model: 'm1' },
          { provider: 'other', model: 'm3' },
        ],
      },
    },
  })
  const opened = await env.open()

  const disabled = await env.call('models3-models-enabled-batch', {
    sessionId: opened.sessionId,
    modelIds: ['m1', 'm2', 'm3', 'm4'],
    enabled: false,
  })
  assert.equal(disabled.ok, true, disabled.error)
  assert.deepEqual(disabled.value, { route: 'relay', enabled: false, updated: ['m3', 'm4'], skipped: ['m1', 'm2'], disabled: ['m3', 'm4'] })
  assert.equal(availability.mutations(), 1)
  assert.equal(notifications, 1)
  assert.equal(availability.policy.modelEnabled('relay', 'm1'), true)
  assert.equal(availability.policy.modelEnabled('relay', 'm2'), true)
  assert.equal(availability.policy.modelEnabled('relay', 'm3'), false)
  assert.equal(availability.policy.modelEnabled('relay', 'm4'), false)

  // 若请求的模型全部被引用，不落盘、不通知，全部进入 skipped。
  const allSkipped = await env.call('models3-models-enabled-batch', {
    sessionId: opened.sessionId,
    modelIds: ['m1', 'm2'],
    enabled: false,
  })
  assert.equal(allSkipped.ok, true, allSkipped.error)
  assert.deepEqual(allSkipped.value, { route: 'relay', enabled: false, updated: [], skipped: ['m1', 'm2'], disabled: [] })
  assert.equal(availability.mutations(), 1)
  assert.equal(notifications, 1)

  // 批量启用时不跳过被引用模型，仅实际变更项进入 updated。
  const reenabled = await env.call('models3-models-enabled-batch', {
    sessionId: opened.sessionId,
    modelIds: ['m1', 'm3'],
    enabled: true,
  })
  assert.equal(reenabled.ok, true, reenabled.error)
  assert.deepEqual(reenabled.value, { route: 'relay', enabled: true, updated: ['m3'], skipped: [], disabled: [] })
  assert.equal(availability.mutations(), 2)
  assert.equal(notifications, 2)
})

test('models3-models-enabled-batch rejects invalid payloads, empty arrays, oversize batches and unknown model IDs', async () => {
  const availability = availabilityFixture()
  let notifications = 0
  const env = host({
    profiles: { relay: { api: 'openai-completions', baseURL: 'http://127.0.0.1/v1', models: [{ id: 'one' }, { id: 'two' }] } },
    providerAvailability: availability.policy,
    notifyProviderAvailability: () => { notifications += 1 },
  })
  const opened = await env.open()

  const noPolicy = host({ profiles: { relay: { api: 'openai-completions', models: [{ id: 'one' }] } } })
  const noPolicyOpened = await noPolicy.open()
  assert.equal((await noPolicy.call('models3-models-enabled-batch', { sessionId: noPolicyOpened.sessionId, modelIds: ['one'], enabled: false })).error, 'bad-payload')

  assert.equal((await env.call('models3-models-enabled-batch', { sessionId: opened.sessionId, modelIds: [], enabled: false })).error, 'bad-payload')
  assert.equal((await env.call('models3-models-enabled-batch', { sessionId: opened.sessionId, modelIds: 'one', enabled: false })).error, 'bad-payload')
  assert.equal((await env.call('models3-models-enabled-batch', { sessionId: opened.sessionId, modelIds: ['one'], enabled: 'false' })).error, 'bad-payload')
  assert.equal((await env.call('models3-models-enabled-batch', { sessionId: opened.sessionId, modelIds: Array.from({ length: 501 }, () => 'one'), enabled: false })).error, 'bad-payload')

  assert.equal((await env.call('models3-models-enabled-batch', { sessionId: opened.sessionId, modelIds: [''], enabled: false })).error, 'bad-model-id')
  assert.equal((await env.call('models3-models-enabled-batch', { sessionId: opened.sessionId, modelIds: [123], enabled: false })).error, 'bad-model-id')
  assert.equal((await env.call('models3-models-enabled-batch', { sessionId: opened.sessionId, modelIds: ['bad id'], enabled: false })).error, 'bad-model-id')
  assert.equal((await env.call('models3-models-enabled-batch', { sessionId: opened.sessionId, modelIds: ['one', 'missing'], enabled: false })).error, 'bad-model-id')

  assert.equal(availability.mutations(), 0)
  assert.equal(notifications, 0)
  assert.equal(availability.policy.modelEnabled('relay', 'one'), true)
  assert.equal(availability.policy.modelEnabled('relay', 'two'), true)
})

test('models3-remove preview skips protected models for batch deletion and restores the full profile', async () => {
  const profiles = { relay: {
    api: 'openai-completions', baseURL: 'http://127.0.0.1/v1', displayName: 'Relay',
    models: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }, { id: 'm4' }],
  } }
  const ref = {
    main: { provider: 'relay', model: 'm1' },
    subagent: { mode: 'custom', provider: 'relay', model: 'm2', fallbacks: [{ provider: 'relay', model: 'm1' }] },
  }
  const env = host({ profiles: profiles, ref })
  const before = clone(env.raw.providers.relay)
  const opened = await env.open()
  const preview = await env.call('models3-remove-preview', { sessionId: opened.sessionId, modelIds: ['m1', 'm2', 'm3', 'm1'], skipReferenced: true })
  assert.equal(preview.ok, true, preview.error)
  assert.deepEqual(preview.value.requestedModelIds, ['m1', 'm2', 'm3'])
  assert.deepEqual(preview.value.removableModelIds, ['m3'])
  assert.deepEqual(preview.value.modelsRemoved, ['m3'])
  assert.equal(preview.value.remainingCount, 3)
  assert.equal(preview.value.blocked, false)
  assert.deepEqual(preview.value.skippedModels, [
    { id: 'm1', references: [
      { kind: 'agent-default-model', provider: 'relay', model: 'm1' },
      { kind: 'subagent-fallback', provider: 'relay', model: 'm1' },
    ] },
    { id: 'm2', references: [{ kind: 'subagent-route', provider: 'relay', model: 'm2' }] },
  ])
  assert.equal(env.calls.length, 0, 'preview does not write configuration')

  const committed = await env.call('models3-remove-commit', { planId: preview.value.planId })
  assert.equal(committed.ok, true, committed.error)
  assert.deepEqual(committed.value.modelsRemoved, ['m3'])
  assert.deepEqual(env.raw.providers.relay.models.map((model) => model.id), ['m1', 'm2', 'm4'])
  assert.equal(env.calls.length, 1)
  assert.equal(env.state.providers.relay.kind, 'transaction')
  assert.equal(env.state.providers.relay.status, 'applied')
  assert.equal((await env.call('models3-remove-commit', { planId: preview.value.planId })).error, 'unknown-plan')

  assert.ok(committed.value.restoreToken)
  assert.equal((await env.call('models3-restore-preview', { route: 'relay', restoreToken: 'older' })).error, 'restore-conflict')
  const rescue = await env.call('models3-restore-preview', { route: 'relay', restoreToken: committed.value.restoreToken })
  assert.equal(rescue.ok, true, rescue.error)
  const restored = await env.call('models3-restore-commit', { planId: rescue.value.planId })
  assert.equal(restored.ok, true, restored.error)
  assert.deepEqual(env.raw.providers.relay, before)
  assert.equal(env.credentialCalls.length, 0)
})

test('clear draft replaces models only when a nonempty list is ready, with reference checks and undo', async () => {
  const ref = { main: null }
  const env = host({ ref })
  const { sessionId } = await env.open()
  const before = clone(env.raw.providers.relay)
  const preview = await env.call('models3-remove-preview', { sessionId, modelIds: ['one', 'two'], skipReferenced: true, allowReplacement: true })
  assert.equal(preview.value?.replacement, true, preview.error)
  const replacePlanId = preview.value.planId
  assert.equal((await env.call('models3-remove-commit', { planId: replacePlanId })).error, 'unknown-plan')
  const payload = { sessionId, replacePlanId, modelIds: ['two', 'fresh'] }
  assert.equal((await env.call('models3-add-models', { ...payload, modelIds: [] })).ok, false)
  ref.main = { provider: 'relay', model: 'one' }
  assert.equal((await env.call('models3-add-models', payload)).error, 'removal-blocked')
  assert.equal(env.calls.length, 0)
  ref.main = null
  const result = await env.call('models3-add-models', payload)
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(env.raw.providers.relay, { ...before, models: [{ id: 'two' }, { id: 'fresh' }] })
  assert.equal(env.calls.length, 1)
  assert.equal(env.credentialCalls.length, 0)
  assert.ok(result.value.restoreToken)
  const undo = await env.call('models3-restore-preview', { route: 'relay', restoreToken: result.value.restoreToken })
  assert.equal((await env.call('models3-restore-commit', { planId: undo.value.planId })).ok, true)
  assert.deepEqual(env.raw.providers.relay, before)
})

test('a replacement preview is bound to its original session and supports a manually entered model', async () => {
  const env = host()
  const { sessionId } = await env.open()
  const preview = await env.call('models3-remove-preview', { sessionId, modelIds: ['one', 'two'], skipReferenced: true, allowReplacement: true })
  const payload = { sessionId, replacePlanId: preview.value.planId, modelId: 'one', add: true, patch: { name: 'New' } }
  assert.equal((await env.call('models3-save-model', { ...payload, sessionId: (await env.open()).sessionId })).error, 'unknown-plan')
  assert.equal(env.calls.length, 0)
  const result = await env.call('models3-save-model', payload)
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(env.raw.providers.relay.models, [{ id: 'one', name: 'New' }])
  assert.equal(env.credentialCalls.length, 0)
})

test('batch model deletion does not confirm an empty removable set or delete the last model', async () => {
  const ref = { main: { provider: 'relay', model: 'one' } }
  const env = host({ ref })
  const opened = await env.open()
  const blocked = await env.call('models3-remove-preview', { sessionId: opened.sessionId, modelIds: ['one'], skipReferenced: true })
  assert.equal(blocked.ok, true, blocked.error)
  assert.equal(blocked.value.blocked, true)
  assert.deepEqual(blocked.value.removableModelIds, [])
  assert.deepEqual(blocked.value.skippedModels.map((model) => model.id), ['one'])
  assert.equal((await env.call('models3-remove-commit', { planId: blocked.value.planId })).error, 'removal-blocked')
  assert.equal(env.calls.length, 0)

  const withProtected = await env.call('models3-remove-preview', { sessionId: opened.sessionId, modelIds: ['one', 'two'], skipReferenced: true })
  assert.equal(withProtected.ok, true, withProtected.error)
  assert.deepEqual(withProtected.value.removableModelIds, ['two'], 'a protected model can remain after deleting the rest')

  const unprotected = host()
  const unprotectedOpened = await unprotected.open()
  const all = await unprotected.call('models3-remove-preview', { sessionId: unprotectedOpened.sessionId, modelIds: ['one', 'two'], skipReferenced: true })
  assert.equal(all.error, 'last-model-undeletable')
  const first = await unprotected.call('models3-remove-preview', { sessionId: unprotectedOpened.sessionId, modelIds: ['two'], skipReferenced: true })
  assert.equal((await unprotected.call('models3-remove-commit', { planId: first.value.planId })).ok, true)
  assert.deepEqual(unprotected.raw.providers.relay.models.map((model) => model.id), ['one'])
  const reopened = await unprotected.open()
  const last = await unprotected.call('models3-remove-preview', { sessionId: reopened.sessionId, modelIds: ['one'], skipReferenced: true })
  assert.equal(last.error, 'last-model-undeletable')
  assert.equal(env.calls.length, 0)
  assert.equal(unprotected.calls.length, 1)
})

test('batch model deletion rechecks configuration and references before committing', async () => {
  const ref = { main: null, subagent: null }
  const changedConfig = host({ ref })
  const configSession = await changedConfig.open()
  const configPreview = await changedConfig.call('models3-remove-preview', { sessionId: configSession.sessionId, modelIds: ['one'], skipReferenced: true })
  changedConfig.raw.providers.relay.vendorExtra = false
  changedConfig.bump()
  assert.equal((await changedConfig.call('models3-remove-commit', { planId: configPreview.value.planId })).error, 'conflict')
  assert.deepEqual(changedConfig.raw.providers.relay.models.map((model) => model.id), ['one', 'two'])
  assert.equal(changedConfig.calls.length, 0)

  const changedRefs = host({ ref })
  const refSession = await changedRefs.open()
  const refPreview = await changedRefs.call('models3-remove-preview', { sessionId: refSession.sessionId, modelIds: ['one'], skipReferenced: true })
  assert.deepEqual(refPreview.value.removableModelIds, ['one'])
  ref.main = { provider: 'relay', model: 'one' }
  assert.equal((await changedRefs.call('models3-remove-commit', { planId: refPreview.value.planId })).error, 'removal-blocked')
  assert.deepEqual(changedRefs.raw.providers.relay.models.map((model) => model.id), ['one', 'two'])
  assert.equal(changedRefs.calls.length, 0)

  const changedReferences = await changedRefs.call('models3-remove-preview', { sessionId: refSession.sessionId, modelIds: ['one', 'two'], skipReferenced: true })
  assert.equal(changedReferences.ok, true, changedReferences.error)
  assert.deepEqual(changedReferences.value.skippedModels.map((model) => model.id), ['one'])
  const removed = await changedRefs.call('models3-remove-commit', { planId: changedReferences.value.planId })
  assert.equal(removed.ok, true, removed.error)
  assert.deepEqual(changedRefs.raw.providers.relay.models.map((model) => model.id), ['one'])
})

test('batch model deletion preview validates bounded explicit IDs and refuses writes without a snapshot', async () => {
  const env = host()
  const opened = await env.open()
  for (const invalid of [
    { modelIds: [], skipReferenced: true },
    { modelIds: 'one', skipReferenced: true },
    { modelIds: ['one'], skipReferenced: 'true' },
    { modelIds: Array.from({ length: 501 }, () => 'one'), skipReferenced: true },
    { modelIds: [''], skipReferenced: true },
    { modelIds: [123], skipReferenced: true },
    { modelIds: ['bad\u0000id'], skipReferenced: true },
    { skipReferenced: true },
  ]) {
    assert.equal((await env.call('models3-remove-preview', { sessionId: opened.sessionId, ...invalid })).error, 'bad-payload')
  }
  assert.equal((await env.call('models3-remove-preview', { sessionId: opened.sessionId, modelIds: ['bad id'], skipReferenced: true })).error, 'unknown-model')
  assert.equal((await env.call('models3-remove-preview', { sessionId: opened.sessionId, modelIds: ['one', 'missing'], skipReferenced: true })).error, 'unknown-model')
  assert.equal(env.calls.length, 0)

  const noSnapshot = host({ failSnapshot: true })
  const noSnapshotOpened = await noSnapshot.open()
  const preview = await noSnapshot.call('models3-remove-preview', { sessionId: noSnapshotOpened.sessionId, modelIds: ['one'], skipReferenced: true })
  assert.equal(preview.ok, true, preview.error)
  assert.equal((await noSnapshot.call('models3-remove-commit', { planId: preview.value.planId })).ok, false)
  assert.equal(noSnapshot.calls.length, 0)
  assert.deepEqual(noSnapshot.raw.providers.relay.models.map((model) => model.id), ['one', 'two'])
})

test('credential target binds an HTTPS origin to an irreversible path and query fingerprint', () => {
  const first = credentialTargetId('https://api.example/v1?tenant=secret-value')
  assert.match(first, /^https:\/\/api\.example\/#credential-target=[0-9a-f]{64}$/)
  assert.equal(first.includes('secret-value'), false)
  assert.equal(first.includes('/v1'), false)
  assert.equal(credentialTargetId('https://api.example/v1/?tenant=secret-value'), first)
  assert.notEqual(credentialTargetId('https://api.example/v1?tenant=other-value'), first)
  assert.notEqual(credentialTargetId('https://api.example/v2?tenant=secret-value'), first)
  assert.notEqual(credentialTargetId('https://api.example/v1?other=secret-value&tenant=x'), first)
  assert.equal(credentialTargetId('http://api.example/v1'), '')
  assert.equal(credentialTargetId('https://user:password@api.example/v1'), '')
})

test('saved credential discovery requires a target-bound grant and revocation is immediate', async () => {
  const baseURL = 'https://gateway.example/v1?tenant=secret-value'
  const env = host({ profiles: { relay: { api: 'openai-completions', baseURL, apiKeyEnv: 'KEY', models: [{ id: 'one' }] } }, secret: { KEY: 'saved-secret' } })
  const opened = await env.open()
  assert.equal(opened.credentialAuthorization.granted, false)
  assert.equal(opened.credentialAuthorization.target, credentialTargetId(baseURL))
  assert.equal((await env.call('models3-discover', { sessionId: opened.sessionId })).error, 'credential-authorization-required')
  const preview = await env.call('models3-authorization-preview', { sessionId: opened.sessionId })
  assert.equal(preview.ok, true, preview.error)
  assert.equal(preview.value.provider, 'relay')
  assert.equal(preview.value.ref, 'KEY')
  assert.equal(preview.value.kind, 'openai-completions')
  assert.equal(preview.value.target, credentialTargetId(baseURL))
  assert.equal(JSON.stringify(preview.value).includes('secret-value'), false)
  assert.equal(JSON.stringify(preview.value).includes('saved-secret'), false)
  assert.equal(env.grants.has(preview.value.scope), false)
  const committed = await env.call('models3-authorization-commit', { planId: preview.value.planId })
  assert.equal(committed.ok, true, committed.error)
  assert.equal(env.grants.has(preview.value.scope), true)
  assert.equal((await env.open()).credentialAuthorization.granted, true)
  env.grants.revoke(preview.value.scope)
  assert.equal((await env.call('models3-discover', { sessionId: opened.sessionId })).error, 'credential-authorization-required')
  const stale = await env.call('models3-authorization-commit', { planId: preview.value.planId })
  assert.equal(stale.error, 'unknown-plan')
})

test('a failed grant revocation blocks a target change before the configuration write', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', baseURL: 'https://gateway.example/v1', apiKeyEnv: 'KEY', models: [{ id: 'one' }] } } })
  const { sessionId } = await env.open()
  const preview = await env.call('models3-authorization-preview', { sessionId })
  await env.call('models3-authorization-commit', { planId: preview.value.planId })
  env.grants.revoke = () => { throw new Error('read-only') }
  const result = await env.call('models3-save-route', { sessionId, patch: { baseURL: 'https://new.example/v1' }, confirmTargetChange: true })
  assert.equal(result.error, 'credential-authorization-revoke-failed')
  assert.equal(env.raw.providers.relay.baseURL, 'https://gateway.example/v1')
  assert.equal(env.calls.length, 0)
})

test('changing a saved-credential target or protocol requires confirmation and never revives old grants', async () => {
  const firstURL = 'https://gateway.example/v1?tenant=first'
  const secondURL = 'https://gateway.example/v1?tenant=second'
  const env = host({ profiles: { relay: { api: 'openai-completions', baseURL: firstURL, apiKeyEnv: 'KEY', models: [{ id: 'one' }] } }, secret: { KEY: 'saved-secret' } })
  const opened = await env.open()
  const preview = await env.call('models3-authorization-preview', { sessionId: opened.sessionId })
  assert.equal((await env.call('models3-authorization-commit', { planId: preview.value.planId })).ok, true)
  const firstScope = preview.value.scope
  const denied = await env.call('models3-save-route', { sessionId: opened.sessionId, patch: { baseURL: secondURL } })
  assert.equal(denied.error, 'target-change-confirmation-required')
  assert.equal(env.raw.providers.relay.baseURL, firstURL)
  assert.equal(env.calls.length, 0)
  assert.equal(env.grants.has(firstScope), true)
  const saved = await env.call('models3-save-route', { sessionId: opened.sessionId, patch: { baseURL: secondURL }, confirmTargetChange: true })
  assert.equal(saved.ok, true, saved.error)
  assert.equal(env.grants.list().filter((entry) => entry.purpose === 'models').length, 0)
  const reopened = await env.open()
  assert.equal(reopened.credentialAuthorization.granted, false)
  const apiDenied = await env.call('models3-save-route', { sessionId: reopened.sessionId, patch: { api: 'openai-responses' } })
  assert.equal(apiDenied.error, 'target-change-confirmation-required')
  assert.equal((await env.call('models3-save-route', { sessionId: reopened.sessionId, patch: { api: 'openai-responses', baseURL: firstURL }, confirmTargetChange: true })).ok, true)
  assert.equal(env.grants.list().filter((entry) => entry.purpose === 'models').length, 0)
  const back = await env.open()
  const backDenied = await env.call('models3-save-route', { sessionId: back.sessionId, patch: { baseURL: secondURL } })
  assert.equal(backDenied.error, 'target-change-confirmation-required')
  assert.equal((await env.call('models3-save-route', { sessionId: back.sessionId, patch: { baseURL: secondURL }, confirmTargetChange: true })).ok, true)
  const returned = await env.open()
  assert.equal((await env.call('models3-save-route', { sessionId: returned.sessionId, patch: { baseURL: firstURL } })).error, 'target-change-confirmation-required')
  assert.equal((await env.call('models3-save-route', { sessionId: returned.sessionId, patch: { baseURL: firstURL }, confirmTargetChange: true })).ok, true)
  assert.equal(env.grants.has(firstScope), false)
})

test('deleting a provider revokes its grant and restore requires a fresh authorization', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', baseURL: 'https://gateway.example/v1', apiKeyEnv: 'KEY', models: [{ id: 'one' }] } }, secret: { KEY: 'saved-secret' } })
  const opened = await env.open()
  const preview = await env.call('models3-authorization-preview', { sessionId: opened.sessionId })
  assert.equal((await env.call('models3-authorization-commit', { planId: preview.value.planId })).ok, true)
  const quota = { purpose: 'quota', provider: 'relay', ref: 'KEY', target: 'https://gateway.example/#credential-target=' + 'a'.repeat(64), kind: 'deepseek' }
  env.grants.grant(quota)
  const removal = await env.call('models3-remove-preview', { sessionId: opened.sessionId })
  assert.equal(removal.ok, true, removal.error)
  assert.equal((await env.call('models3-remove-commit', { planId: removal.value.planId })).ok, true)
  assert.equal(env.grants.list().filter((entry) => entry.purpose === 'models').length, 0)
  assert.equal(env.grants.has(quota), false)
  const restore = await env.call('models3-restore-preview', { route: 'relay' })
  assert.equal(restore.ok, true, restore.error)
  assert.equal((await env.call('models3-restore-commit', { planId: restore.value.planId })).ok, true)
  assert.equal(env.raw.providers.relay.apiKeyEnv, 'KEY')
  assert.equal(env.grants.list().filter((entry) => entry.purpose === 'models').length, 0)
  const reopened = await env.open()
  assert.equal(reopened.credentialAuthorization.granted, false)
})

test('independent replacement keeps old shared grants while shared replacement revokes every reference consumer first', async () => {
  const profiles = {
    relay: { api: 'openai-completions', baseURL: 'https://gateway.example/relay', apiKeyEnv: 'SHARED', models: [{ id: 'one' }] },
    other: { api: 'openai-completions', baseURL: 'https://gateway.example/other', apiKeyEnv: 'SHARED', models: [{ id: 'two' }] },
  }
  const env = host({ profiles, secret: { SHARED: 'shared-secret' } })
  const quotaScope = { purpose: 'quota', provider: 'relay', ref: 'SHARED', target: 'https://quota.example/#credential-target=' + 'a'.repeat(64), kind: 'deepseek' }
  env.grants.grant(quotaScope)
  const relayOpen = await env.call('models3-open', { route: 'relay' })
  const relayPreview = await env.call('models3-authorization-preview', { sessionId: relayOpen.value.sessionId })
  assert.equal((await env.call('models3-authorization-commit', { planId: relayPreview.value.planId })).ok, true)
  const otherOpen = await env.call('models3-open', { route: 'other' })
  const otherPreview = await env.call('models3-authorization-preview', { sessionId: otherOpen.value.sessionId })
  assert.equal((await env.call('models3-authorization-commit', { planId: otherPreview.value.planId })).ok, true)
  const sharedPreview = await env.call('models3-credential-preview', { sessionId: relayOpen.value.sessionId, shared: true })
  assert.equal(sharedPreview.ok, true, sharedPreview.error)
  assert.ok(sharedPreview.value.users.includes('relay') && sharedPreview.value.users.includes('other'))
  assert.ok(sharedPreview.value.grantUsers.some((entry) => entry.purpose === 'quota' && entry.provider === 'relay' && entry.ref === 'SHARED'))
  assert.ok(sharedPreview.value.grantUsers.some((entry) => entry.purpose === 'models' && entry.provider === 'other'))
  const independent = await env.call('models3-credential-preview', { sessionId: relayOpen.value.sessionId, shared: false })
  assert.notEqual(independent.value.ref, 'SHARED')
  const independentCommit = await env.call('models3-credential-commit', { planId: independent.value.planId, key: 'independent-secret' })
  assert.equal(independentCommit.value.saved, true)
  assert.equal(env.raw.providers.relay.apiKeyEnv, independent.value.ref)
  assert.equal(env.keys.SHARED, 'shared-secret')
  assert.equal(env.keys[independent.value.ref], 'independent-secret')
  assert.equal(env.grants.has(quotaScope), true)
  assert.equal(env.grants.has(otherPreview.value.scope), true)
  assert.equal(env.grants.has(relayPreview.value.scope), false)
  assert.ok(env.grants.list().some((entry) => entry.purpose === 'models' && entry.provider === 'relay' && entry.ref === independent.value.ref))

  const otherAgain = await env.call('models3-open', { route: 'other' })
  const sharedPlan = await env.call('models3-credential-preview', { sessionId: otherAgain.value.sessionId, shared: true })
  assert.equal(sharedPlan.ok, true, sharedPlan.error)
  assert.deepEqual(sharedPlan.value.users, ['other'])
  assert.equal(sharedPlan.value.grantUsers.some((entry) => entry.purpose === 'quota'), true)
  const shared = await env.call('models3-credential-commit', { planId: sharedPlan.value.planId, key: 'new-shared-secret' })
  assert.equal(shared.value.saved, true)
  assert.equal(env.keys.SHARED, 'new-shared-secret')
  assert.equal(env.grants.has(quotaScope), false)
  // Other is the provider whose explicit replacement was confirmed, so only
  // its scope is re-granted after all shared consumers were revoked first.
  assert.equal(env.grants.has(otherPreview.value.scope), true)
  const remaining = env.grants.list().filter((entry) => entry.ref === 'SHARED')
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].purpose, 'models')
  assert.equal(remaining[0].provider, 'other')
})

test('shared replacement aborts before writes when cross-purpose revocation fails', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', baseURL: 'https://gateway.example/v1', apiKeyEnv: 'SHARED', models: [{ id: 'one' }] } }, secret: { SHARED: 'old-secret' } })
  const opened = await env.open()
  const preview = await env.call('models3-authorization-preview', { sessionId: opened.sessionId })
  assert.equal((await env.call('models3-authorization-commit', { planId: preview.value.planId })).ok, true)
  const sharedPreview = await env.call('models3-credential-preview', { sessionId: opened.sessionId, shared: true })
  assert.equal(sharedPreview.ok, true, sharedPreview.error)
  env.grants.failRevokeRef = true
  const denied = await env.call('models3-credential-commit', { planId: sharedPreview.value.planId, key: 'new-secret' })
  assert.equal(denied.error, 'credential-authorization-revoke-failed')
  assert.equal(env.keys.SHARED, 'old-secret')
  assert.equal(env.credentialCalls.length, 0)
  assert.equal(env.calls.length, 0)
  assert.equal(env.grants.has(preview.value.scope), true)
})

test('shared replacement rejects a changed set of authorized consumers before writing', async () => {
  const env = host({ quotaUsers: async () => ['pending'], profiles: { relay: { api: 'openai-completions', baseURL: 'https://gateway.example/v1', apiKeyEnv: 'SHARED', models: [{ id: 'one' }] } }, secret: { SHARED: 'old-secret' } })
  const opened = await env.open()
  const preview = await env.call('models3-credential-preview', { sessionId: opened.sessionId, shared: true })
  assert.equal(preview.ok, true, preview.error)
  assert.deepEqual(preview.value.quotaUsers, ['pending'])
  env.grants.grant({ purpose: 'quota', provider: 'relay', ref: 'SHARED', target: 'https://quota.example/#credential-target=' + 'b'.repeat(64), kind: 'deepseek' })
  const denied = await env.call('models3-credential-commit', { planId: preview.value.planId, key: 'new-secret' })
  assert.equal(denied.error, 'shared-users-changed')
  assert.equal(env.keys.SHARED, 'old-secret')
  assert.equal(env.credentialCalls.length, 0)
  assert.equal(env.calls.length, 0)
})

test('creating a provider with an entered key grants only that new reference and target', async () => {
  const env = host({ profiles: {} })
  const baseURL = 'https://fresh.example/v1?tenant=first'
  const preview = await env.call('models3-create-preview', { route: 'fresh', key: 'fresh-secret', profile: { api: 'openai-completions', baseURL, models: [{ id: 'one' }] } })
  assert.equal(preview.ok, true, preview.error)
  const committed = await env.call('models3-create-commit', { planId: preview.value.planId })
  assert.equal(committed.ok, true, committed.error)
  const ref = env.raw.providers.fresh.apiKeyEnv
  assert.match(ref, /^FRESH_API_KEY_/)
  const scopes = env.grants.list().filter((entry) => entry.purpose === 'models')
  assert.equal(scopes.length, 1)
  assert.equal(scopes[0].provider, 'fresh')
  assert.equal(scopes[0].ref, ref)
  assert.equal(scopes[0].target, credentialTargetId(baseURL))
  assert.equal(scopes[0].kind, 'openai-completions')
})

test('credential writes reject zero-width characters before revoking grants or touching stored keys', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', baseURL: 'https://gateway.example/v1', apiKeyEnv: 'SHARED', models: [{ id: 'one' }] } }, secret: { SHARED: 'original' } })
  const opened = await env.open()
  const authorization = await env.call('models3-authorization-preview', { sessionId: opened.sessionId })
  assert.equal((await env.call('models3-authorization-commit', { planId: authorization.value.planId })).ok, true)
  const grantsBefore = env.grants.list().length
  const preview = await env.call('models3-credential-preview', { sessionId: opened.sessionId, shared: true })
  assert.equal(preview.ok, true, preview.error)
  for (const key of ['sk-\u200bsecret', 'sk-\u200csecret', 'sk-\u200dsecret', 'sk-\ufeffsecret', 'sk-\u2060secret']) {
    assert.equal((await env.call('models3-credential-commit', { planId: preview.value.planId, key })).error, 'bad-key')
  }
  assert.equal(env.keys.SHARED, 'original')
  assert.equal(env.credentialCalls.length, 0)
  assert.equal(env.grants.list().length, grantsBefore)
  const create = await env.call('models3-create-preview', { route: 'fresh', key: 'sk-\u200bsecret', profile: { api: 'openai-completions', baseURL: 'https://fresh.example/v1', models: [{ id: 'one' }] } })
  assert.equal(create.error, 'bad-key')
  assert.equal(env.credentialCalls.length, 0)
})

test('authorization preview is bound to the credential generation it was created from', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', baseURL: 'https://gateway.example/v1', apiKeyEnv: 'SHARED', models: [{ id: 'one' }] } }, secret: { SHARED: 'old-secret' } })
  const opened = await env.open()
  const stale = await env.call('models3-authorization-preview', { sessionId: opened.sessionId })
  // Change the shared value from the quota panel: model configuration stays on
  // the same session baseline, so only the credential generation can reject.
  const quota = createQuotaCredentials({
    credentialGrants: env.grants,
    profiles: () => [{ name: 'relay', displayName: 'Relay', apiKeyEnv: 'SHARED', baseURL: 'https://quota.example.test', runtimeKind: 'deepseek' }],
    refreshConfig: async () => ({ kinds: { relay: 'deepseek' }, allowedHosts: {}, credentialRefs: {} }),
    resolveKind: () => ({ adapter: { kind: 'deepseek' }, kind: 'deepseek' }),
    credentialPolicy: () => ({ hints: ['SHARED'], format: (value) => `Bearer ${value}` }),
    grantTarget: () => 'https://quota.example.test',
    throttle: { resetGates() {}, forget() {} },
    credentials: () => env.services.credentials,
    env: {},
  })
  const quotaPreview = await quota.setCredential({ provider: 'relay', name: 'SHARED', value: 'new-secret', shared: true, preview: true })
  assert.equal(quotaPreview.ok, true, JSON.stringify(quotaPreview))
  const written = await quota.setCredential({ provider: 'relay', name: 'SHARED', value: 'new-secret', shared: true, planId: quotaPreview.value.planId, confirm: true })
  assert.equal(written.ok, true, JSON.stringify(written))
  assert.equal(env.keys.SHARED, 'new-secret')
  const denied = await env.call('models3-authorization-commit', { planId: stale.value.planId })
  assert.equal(denied.error, 'authorization-target-changed')
  const reopened = await env.open()
  const fresh = await env.call('models3-authorization-preview', { sessionId: reopened.sessionId })
  assert.equal(fresh.ok, true, fresh.error)
  assert.equal((await env.call('models3-authorization-commit', { planId: fresh.value.planId })).ok, true)
})

test('credential replacement preview is bound to the reference generation', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', baseURL: 'https://gateway.example/v1', apiKeyEnv: 'SHARED', models: [{ id: 'one' }] } }, secret: { SHARED: 'old-secret' } })
  const opened = await env.open()
  const first = await env.call('models3-credential-preview', { sessionId: opened.sessionId, shared: true })
  const second = await env.call('models3-credential-preview', { sessionId: opened.sessionId, shared: true })
  const written = await env.call('models3-credential-commit', { planId: first.value.planId, key: 'one' })
  assert.equal(written.value.saved, true)
  const stale = await env.call('models3-credential-commit', { planId: second.value.planId, key: 'two' })
  assert.equal(stale.error, 'conflict')
  assert.equal(env.keys.SHARED, 'one')
  assert.equal(env.credentialCalls.length, 1)
})

test('model and quota writes share the per-reference lock and generation', async () => {
  const env = host({ profiles: { relay: { api: 'openai-completions', baseURL: 'https://gateway.example/v1', apiKeyEnv: 'SHARED', models: [{ id: 'one' }] } }, secret: { SHARED: 'old-shared' } })
  const opened = await env.open()
  const modelPreview = await env.call('models3-credential-preview', { sessionId: opened.sessionId, shared: true })
  let started
  let release
  const startedPromise = new Promise((resolve) => { started = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  let blocking = false
  const originalSet = env.services.credentials.set
  env.services.credentials.set = async (ref, value) => {
    if (blocking) { blocking = false; started(); await gate }
    return originalSet(ref, value)
  }
  const quota = createQuotaCredentials({
    credentialGrants: env.grants,
    profiles: () => [{ name: 'relay', displayName: 'Relay', apiKeyEnv: 'SHARED', baseURL: 'https://quota.example.test', runtimeKind: 'deepseek' }],
    refreshConfig: async () => ({ kinds: { relay: 'deepseek' }, allowedHosts: {}, credentialRefs: {} }),
    resolveKind: () => ({ adapter: { kind: 'deepseek' }, kind: 'deepseek' }),
    credentialPolicy: () => ({ hints: ['SHARED'], format: (value) => `Bearer ${value}` }),
    grantTarget: () => 'https://quota.example.test',
    throttle: { resetGates() {}, forget() {} },
    credentials: () => env.services.credentials,
    env: {},
  })
  const quotaPreview = await quota.setCredential({ provider: 'relay', name: 'SHARED', value: 'quota-shared', shared: true, preview: true })
  assert.equal(quotaPreview.ok, true, JSON.stringify(quotaPreview))
  blocking = true
  const quotaWrite = quota.setCredential({ provider: 'relay', name: 'SHARED', value: 'quota-shared', shared: true, planId: quotaPreview.value.planId, confirm: true })
  await startedPromise
  const modelCommit = env.call('models3-credential-commit', { planId: modelPreview.value.planId, key: 'model-shared' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(env.credentialCalls.length, 0, 'model write must wait on the shared reference lock')
  assert.equal(env.keys.SHARED, 'old-shared')
  release()
  const [quotaResult, modelResult] = await Promise.all([quotaWrite, modelCommit])
  assert.equal(quotaResult.ok, true, JSON.stringify(quotaResult))
  assert.equal(modelResult.error, 'conflict')
  assert.equal(env.keys.SHARED, 'quota-shared')
  assert.equal(env.credentialCalls.length, 1)
})
