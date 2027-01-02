import assert from 'node:assert/strict'
import test from 'node:test'
import { createQuotaAdapterCatalog, quotaGrantTarget } from '../quota-adapters.js'
import { createQuotaCredentials, deriveQuotaCredentialRef, quotaGrantScope } from '../quota-credentials.js'
import { createCredentialRefGates } from '../credential-grants.js'

function createStores() {
  let rows = [], seq = 0, failRevoke = false
  const listeners = new Set()
  const refGates = createCredentialRefGates()
  const ensure = () => { if (failRevoke) throw new Error('disk-full-secret') }
  const same = (a, b) => ['purpose', 'provider', 'kind', 'ref', 'target'].every(key => a[key] === b?.[key])
  const store = {
    list: () => rows.map(row => ({ ...row })),
    has: scope => rows.some(row => same(row, scope)),
    grant(scope) { ensure(); const old = rows.find(row => row.purpose === scope.purpose && row.provider === scope.provider); rows = rows.filter(row => row !== old); const row = { ...scope, id: `id-${++seq}` }; rows.push(row); if (old) for (const fn of listeners) fn(old); return true },
    revoke(scope) { ensure(); const old = rows.find(row => same(row, scope) && (!scope.id || row.id === scope.id)); if (!old) return false; rows = rows.filter(row => row !== old); for (const fn of listeners) fn(old); return true },
    revokeRef(ref) { ensure(); const old = rows.filter(row => row.ref === ref); rows = rows.filter(row => row.ref !== ref); for (const row of old) for (const fn of listeners) fn(row); return old.length },
    onRevoke(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    ...refGates,
  }
  return { store, rows: () => rows, setFail: value => { failRevoke = value } }
}

function harness(overrides = {}) {
  const stores = overrides.stores ?? createStores()
  const state = {
    profiles: overrides.profiles ?? [{ name: 'alpha', displayName: 'Alpha', apiKeyEnv: 'ALPHA_KEY', baseURL: '', runtimeKind: 'alpha' }],
    kind: overrides.kind ?? 'alpha',
    target: overrides.target ?? 'https://api.example.test',
    hints: overrides.hints ?? ['ALPHA_KEY'],
    config: { kinds: {}, allowedHosts: {}, credentialRefs: {}, ...(overrides.config ?? {}) },
  }
  const creds = {
    values: new Map(Object.entries(overrides.values ?? { ALPHA_KEY: 'shared-secret', 'DSH_QUOTA_alpha_placeholder': 'unused' })),
    resolveCalls: 0, setCalls: [], unsetCalls: [], failSet: false, failUnset: false,
    resolve: async ref => { creds.resolveCalls += 1; return creds.values.has(ref) ? { value: creds.values.get(ref) } : undefined },
    describe: async ref => ({ configured: creds.values.has(ref) || ref in (overrides.env ?? {}) }),
    set: async (ref, value) => { if (creds.failSet) throw new Error('secret-value-leak'); creds.setCalls.push([ref, value]); creds.values.set(ref, value) },
    unset: async ref => { if (creds.failUnset) throw new Error('secret-value-leak'); creds.unsetCalls.push(ref); creds.values.delete(ref) },
  }
  const forgetCalls = []
  const controller = createQuotaCredentials({
    credentialGrants: stores.store,
    profiles: () => state.profiles,
    refreshConfig: async () => state.config,
    serializeConfigWrite: async work => { const draft = structuredClone(state.config); const out = await work(draft); state.config = draft; return out.value },
    resolveKind: (_config, profile) => ({ adapter: { kind: state.kind }, kind: overrideKind(state.kind, profile) }),
    credentialPolicy: () => ({ hints: state.hints, format: value => `Bearer ${value}` }),
    grantTarget: () => state.target,
    throttle: { forget: name => forgetCalls.push(name), resetGates: () => {} },
    credentials: () => overrides.noCredentials ? undefined : creds,
    env: overrides.env ?? {},
  })
  return { controller, state, creds, stores, forgetCalls }
}

function overrideKind(kind, profile) { return profile.runtimeKind ?? kind }

test('quotaGrantTarget binds origins and hashes dynamic paths without query or secrets', () => {
  const catalog = createQuotaAdapterCatalog()
  const byKind = Object.fromEntries(catalog.map(adapter => [adapter.kind, adapter]))
  assert.equal(quotaGrantTarget(byKind.deepseek, { name: 'deepseek', baseURL: '' }, {}), 'https://api.deepseek.com')
  assert.equal(quotaGrantTarget(byKind['zai-coding-cn'], { name: 'zai-coding-cn', baseURL: '' }, {}), 'https://api.z.ai,https://open.bigmodel.cn')
  const a = quotaGrantTarget(byKind['opencode-go'], { name: 'opencode-go', baseURL: 'https://opencode.ai/zen/go/v1?token=secret' }, {})
  const b = quotaGrantTarget(byKind['opencode-go'], { name: 'opencode-go', baseURL: 'https://opencode.ai/custom/path?x=1' }, {})
  assert.match(a, /^https:\/\/opencode\.ai\/#credential-target=[a-f0-9]{64}$/)
  assert.match(b, /^https:\/\/opencode\.ai\/#credential-target=[a-f0-9]{64}$/)
  assert.notEqual(a, b)
  assert.equal(quotaGrantTarget(byKind.cliproxy, { name: 'cpa', baseURL: 'https://cpa.example.test/base?x=1' }, { allowedHosts: { cpa: ['cpa.example.test'] } }), 'https://cpa.example.test')
})

test('no grant means no resolve and no authorization before previewed scope matches', async () => {
  const { controller, creds, stores } = harness()
  const before = await controller.inspect('alpha')
  assert.deepEqual(before.value, { state: 'required', ref: 'ALPHA_KEY', target: 'https://api.example.test', kind: 'alpha', independent: false, configured: true, generation: 0 })
  assert.equal(controller.authorize('alpha', { kinds: {}, allowedHosts: {}, credentialRefs: {} }), undefined)
  await assert.rejects(controller.resolve('alpha', 'alpha', { name: 'alpha' }, {}, 'ALPHA_KEY'), /grant-required/)
  assert.equal(creds.resolveCalls, 0)
  const scope = quotaGrantScope({ provider: 'alpha', ref: 'ALPHA_KEY', kind: 'alpha', target: 'https://api.example.test' })
  assert.deepEqual(await controller.grant({ provider: 'alpha', scope: { ...scope, target: 'https://other.example.test' } }), { ok: false, error: 'grant-changed' })
  assert.equal(stores.rows().length, 0)
  assert.deepEqual(await controller.grant({ provider: 'alpha', scope }), { ok: true })
  assert.equal((await controller.inspect('alpha')).value.state, 'granted')
  assert.equal(await controller.resolve('alpha', 'alpha', { name: 'alpha' }, {}, 'ALPHA_KEY'), 'Bearer shared-secret')
  assert.equal(creds.resolveCalls, 1)
})

test('target change revokes immediately; failed revoke never revives old grant', async () => {
  const { controller, state, stores } = harness()
  const scope = quotaGrantScope({ provider: 'alpha', ref: 'ALPHA_KEY', kind: 'alpha', target: state.target })
  await controller.grant({ provider: 'alpha', scope })
  const oldTarget = state.target
  state.target = 'https://new.example.test'
  assert.equal(controller.authorize('alpha', { kinds: {}, allowedHosts: {}, credentialRefs: {} }), undefined)
  assert.equal(stores.rows().length, 0, 'stale grant is revoked before returning')
  const failed = harness({ stores, target: oldTarget })
  const failedScope = quotaGrantScope({ provider: 'alpha', ref: 'ALPHA_KEY', kind: 'alpha', target: oldTarget })
  await failed.controller.grant({ provider: 'alpha', scope: failedScope })
  stores.setFail(true)
  failed.state.target = 'https://third.example.test'
  assert.equal(failed.controller.authorize('alpha', failed.state.config), undefined)
  assert.equal(stores.rows().length, 1, 'failed revoke leaves the row for retry')
  stores.setFail(false)
  failed.state.target = oldTarget
  assert.equal(failed.controller.authorize('alpha', failed.state.config), undefined, 'invalidated id is not trusted when target returns')
  assert.equal((await failed.controller.inspect('alpha')).value.state !== 'granted', true)
})

test('independent set writes dedicated ref and does not overwrite shared hint', async () => {
  const { controller, state, creds, stores } = harness()
  const dedicated = deriveQuotaCredentialRef('alpha')
  const result = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: ' dedicated ', preview: true })
  assert.equal(result.ok, true)
  assert.deepEqual(creds.setCalls, [[dedicated, 'dedicated']])
  assert.equal(state.config.credentialRefs.alpha, dedicated)
  assert.equal(creds.values.get('ALPHA_KEY'), 'shared-secret')
  assert.equal(stores.rows().length, 0)
  const inspected = await controller.inspect('alpha')
  assert.equal(inspected.value.ref, dedicated)
  assert.equal(inspected.value.state, 'required')
  assert.equal(inspected.value.independent, true)
  await controller.grant({ provider: 'alpha', scope: { ...quotaGrantScope({ provider: 'alpha', ref: dedicated, kind: 'alpha', target: state.target }), generation: inspected.value.generation } })
  assert.equal(await controller.resolve('alpha', 'alpha', { name: 'alpha' }, state.config, dedicated), 'Bearer dedicated')
})

test('shared set needs preview confirmation, revokes cross-purpose grants and rejects changed users/value', async () => {
  const { controller, state, creds, stores } = harness()
  state.profiles.push({ name: 'pending' })
  assert.deepEqual(await controller.quotaUsers('ALPHA_KEY'), ['alpha', 'pending'])
  const preview = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'new-shared', shared: true, preview: true })
  assert.equal(preview.ok, true)
  assert.equal(preview.value.requiresConfirm, true)
  assert.equal(preview.value.shared, true)
  assert.equal(preview.value.externalConsumersUnknown, true)
  assert.ok(preview.value.users.some(user => user.kind === 'model'))
  assert.ok(preview.value.users.some(user => user.kind === 'quota' && user.label === 'pending'))
  assert.equal(creds.setCalls.length, 0)
  assert.equal((await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'new-shared', shared: true })).error, 'confirm-required')
  const wrong = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'different', shared: true, confirm: true, planId: preview.value.planId })
  assert.equal(wrong.error, 'plan-changed')
  assert.equal(stores.rows().length, 0)
  assert.equal((await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'new-shared', shared: true, confirm: true, planId: preview.value.planId })).ok, true)
  assert.deepEqual(creds.setCalls, [['ALPHA_KEY', 'new-shared']])
  assert.equal(state.config.credentialRefs.alpha, 'ALPHA_KEY')
})

test('shared plans distinguish identical display names and recheck consumers beyond the visible limit', async () => {
  const { controller, state, creds } = harness()
  for (let i = 0; i < 70; i++) state.profiles.push({ name: 'route-' + i, displayName: 'Demo', apiKeyEnv: 'ALPHA_KEY' })
  const input = { provider: 'alpha', name: 'ALPHA_KEY', value: 'replacement', shared: true }
  const { value } = await controller.setCredential({ ...input, preview: true })
  assert.equal(value.truncated, true)
  assert.equal(value.users.length, 64)
  assert.equal(new Set(value.users.map(user => user.label)).size, 64)
  state.profiles.push({ name: 'zz-extra', displayName: 'Demo', apiKeyEnv: 'ALPHA_KEY' })
  const result = await controller.setCredential({ ...input, planId: value.planId, confirm: true })
  assert.equal(result.error, 'plan-changed')
  assert.deepEqual(creds.setCalls, [])
})

test('confirm rechecks users: a newly added consumer invalidates the previewed plan', async () => {
  const { controller, state, creds } = harness()
  const preview = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'new-shared', shared: true, preview: true })
  state.profiles.push({ name: 'beta', displayName: 'Beta', apiKeyEnv: 'ALPHA_KEY', baseURL: '', runtimeKind: 'beta' })
  const result = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'new-shared', shared: true, confirm: true, planId: preview.value.planId })
  assert.equal(result.error, 'plan-changed')
  assert.equal(creds.setCalls.length, 0)
})

test('dedicated ref used elsewhere requires confirmation and shared set failure never leaks message', async () => {
  const dedicated = deriveQuotaCredentialRef('alpha')
  const { controller, state, creds } = harness({ profiles: [
    { name: 'alpha', displayName: 'Alpha', apiKeyEnv: dedicated, baseURL: '', runtimeKind: 'alpha' },
    { name: 'beta', displayName: 'Beta', apiKeyEnv: dedicated, baseURL: '', runtimeKind: 'beta' },
  ] })
  const direct = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'v' })
  assert.equal(direct.error, 'confirm-required')
  const preview = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'v', preview: true })
  assert.equal(preview.value.requiresConfirm, true)
  assert.equal(preview.value.shared, false)
  assert.ok(preview.value.users.some(user => user.kind === 'model'))
  const plain = harness()
  plain.creds.failSet = true
  const failed = await plain.controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'v', preview: true })
  assert.equal(failed.error, 'credential-write-failed')
  assert.equal(failed.detail, undefined)
  assert.equal(JSON.stringify(failed).includes('secret-value-leak'), false)
})

test('unset requires preview confirm, revokes ref grants, clears selection and cache', async () => {
  const dedicated = deriveQuotaCredentialRef('alpha')
  const stores = createStores()
  const { controller, state, creds, forgetCalls } = harness({ stores, values: { [dedicated]: 'dedicated-secret' }, config: { credentialRefs: { alpha: dedicated } } })
  stores.store.grant(quotaGrantScope({ provider: 'alpha', ref: dedicated, kind: 'alpha', target: state.target }))
  stores.store.grant({ purpose: 'models', provider: 'alpha', kind: 'openai', ref: dedicated, target: 'https://api.example.test' })
  const preview = await controller.unsetCredential({ provider: 'alpha', name: dedicated, preview: true })
  assert.equal(preview.ok, true)
  assert.equal(preview.value.ref, dedicated)
  assert.equal(preview.value.requiresConfirm, true)
  assert.equal(creds.unsetCalls.length, 0)
  assert.equal((await controller.unsetCredential({ provider: 'alpha', name: dedicated, planId: preview.value.planId, confirm: true })).ok, true)
  assert.deepEqual(creds.unsetCalls, [dedicated])
  assert.deepEqual(stores.rows(), [])
  assert.equal(state.config.credentialRefs.alpha, undefined)
  assert.deepEqual(forgetCalls, ['alpha'])
})

test('missing credential and grant store failures fail closed without resolving', async () => {
  const stores = createStores()
  const { controller, creds } = harness({ stores, values: { ALPHA_KEY: 'present' }, env: {} })
  const state = await controller.inspect('alpha')
  assert.equal(state.value.state, 'required')
  stores.setFail(true)
  assert.equal((await controller.grant({ provider: 'alpha', scope: quotaGrantScope({ provider: 'alpha', ref: 'ALPHA_KEY', kind: 'alpha', target: 'https://api.example.test' }) })).error, 'grant-store-unavailable')
  assert.equal(creds.resolveCalls, 0)
})

test('authorize rejects changed hint candidates and arbitrary selected refs; unset only targets explicit name', async () => {
  const { controller, state, stores } = harness()
  const oldScope = quotaGrantScope({ provider: 'alpha', ref: 'OLD_KEY', kind: 'alpha', target: state.target })
  stores.store.grant(oldScope)
  state.hints = ['NEW_KEY']
  assert.equal(controller.authorize('alpha', state.config), undefined)
  assert.equal(stores.rows().length, 0, 'old hint grant revoked when apiKeyEnv candidates change')
  state.hints = ['ALPHA_KEY']
  const arbitrary = quotaGrantScope({ provider: 'alpha', ref: 'ARBITRARY', kind: 'alpha', target: state.target })
  stores.store.grant(arbitrary)
  state.config.credentialRefs.alpha = 'ARBITRARY'
  assert.equal((await controller.inspect('alpha')).value.state, 'required')
  assert.equal((await controller.inspect('alpha')).value.ref, 'ALPHA_KEY')
  assert.equal(controller.authorize('alpha', state.config), undefined)
  const scope = quotaGrantScope({ provider: 'alpha', ref: 'ALPHA_KEY', kind: 'alpha', target: state.target })
  assert.equal((await controller.grant({ provider: 'alpha', scope })).ok, true)
  assert.equal(controller.authorize('alpha', state.config).ref, 'ALPHA_KEY')
  const dedicated = deriveQuotaCredentialRef('alpha')
  state.config.credentialRefs.alpha = dedicated
  const preview = await controller.unsetCredential({ provider: 'alpha', name: 'ALPHA_KEY', preview: true })
  assert.equal(preview.value.ref, 'ALPHA_KEY', 'unset must not substitute configured dedicated ref')
  assert.equal(preview.value.shared, true)
})

test('replacing a dedicated credential revokes its existing authorization', async () => {
  const dedicated = deriveQuotaCredentialRef('alpha')
  const stores = createStores()
  const { controller, state, creds } = harness({ stores, values: { [dedicated]: 'old-dedicated' }, config: { credentialRefs: { alpha: dedicated } } })
  const scope = quotaGrantScope({ provider: 'alpha', ref: dedicated, kind: 'alpha', target: state.target })
  await controller.grant({ provider: 'alpha', scope })
  assert.equal(stores.rows().length, 1)
  assert.equal((await controller.setCredential({ provider: 'alpha', name: dedicated, value: 'new-dedicated', preview: true })).ok, true)
  assert.equal(stores.rows().length, 0, 'rotating dedicated value invalidates old grant')
  assert.equal((await controller.inspect('alpha')).value.state, 'required')
  assert.equal(creds.values.get(dedicated), 'new-dedicated')
})

test('shared credential writes advance generation so a stale confirmation fails even after another panel inspects again', async () => {
  const { controller, state, stores } = harness()
  const oldScope = { ...quotaGrantScope({ provider: 'alpha', ref: 'ALPHA_KEY', kind: 'alpha', target: state.target }), generation: 0 }
  const preview = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'new-shared', shared: true, preview: true })
  assert.equal(preview.ok, true)
  const written = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'new-shared', shared: true, planId: preview.value.planId, confirm: true })
  assert.equal(written.ok, true)
  // Panel B re-inspects after the write, so provider-level preview state is overwritten.
  const inspected = await controller.inspect('alpha')
  assert.equal(inspected.value.state, 'required')
  assert.ok(inspected.value.generation > 0)
  // Panel A still holds the pre-write confirmation generation and must be rejected.
  assert.deepEqual(await controller.grant({ provider: 'alpha', scope: oldScope }), { ok: false, error: 'grant-changed' })
  assert.equal(stores.rows().length, 0)
  const fresh = await controller.grant({ provider: 'alpha', scope: { ...oldScope, generation: inspected.value.generation } })
  assert.deepEqual(fresh, { ok: true })
  assert.equal(stores.rows().length, 1)
  assert.equal(await controller.resolve('alpha', 'alpha', { name: 'alpha' }, state.config, 'ALPHA_KEY'), 'Bearer new-shared')
})

test('a write in flight holds the reference lock so a concurrent grant cannot authorize the old value', async () => {
  const { controller, state, creds, stores } = harness()
  const oldScope = { ...quotaGrantScope({ provider: 'alpha', ref: 'ALPHA_KEY', kind: 'alpha', target: state.target }), generation: 0 }
  const preview = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'new-shared', shared: true, preview: true })
  let started
  let release
  const startedPromise = new Promise((resolve) => { started = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  creds.set = async (ref, value) => {
    started()
    await gate
    creds.setCalls.push([ref, value])
    creds.values.set(ref, value)
  }
  const writing = controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'new-shared', shared: true, planId: preview.value.planId, confirm: true })
  await startedPromise
  const granting = controller.grant({ provider: 'alpha', scope: oldScope })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(stores.rows().length, 0, 'stale grant must wait and must not land during the write')
  release()
  const [written, stale] = await Promise.all([writing, granting])
  assert.equal(written.ok, true)
  assert.equal(stale.error, 'grant-changed')
  assert.equal(stores.rows().length, 0)
  assert.equal(creds.values.get('ALPHA_KEY'), 'new-shared')
})

test('an old replacement preview is rejected after the same reference changed', async () => {
  const { controller, creds } = harness()
  const first = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'one', shared: true, preview: true })
  const second = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'two', shared: true, preview: true })
  const applied = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'two', shared: true, planId: second.value.planId, confirm: true })
  assert.equal(applied.ok, true)
  const stale = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value: 'one', shared: true, planId: first.value.planId, confirm: true })
  assert.equal(stale.error, 'plan-changed')
  assert.equal(creds.values.get('ALPHA_KEY'), 'two')
})

test('zero-width credential values are rejected before revoking grants or writing', async () => {
  const { controller, state, creds, stores } = harness()
  const scope = { ...quotaGrantScope({ provider: 'alpha', ref: 'ALPHA_KEY', kind: 'alpha', target: state.target }), generation: 0 }
  assert.equal((await controller.grant({ provider: 'alpha', scope })).ok, true)
  const rowsBefore = stores.rows().length
  for (const value of ['sk-\u200bsecret', 'sk-\u200csecret', 'sk-\u200dsecret', 'sk-\ufeffsecret', 'sk-\u2060secret']) {
    const result = await controller.setCredential({ provider: 'alpha', name: 'ALPHA_KEY', value, shared: true, preview: true })
    assert.equal(result.error, 'invalid-value')
  }
  assert.equal(creds.values.get('ALPHA_KEY'), 'shared-secret')
  assert.equal(creds.setCalls.length, 0)
  assert.equal(stores.rows().length, rowsBefore)
})
