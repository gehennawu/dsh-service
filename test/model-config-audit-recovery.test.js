import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModelConfigRoutes } from '../model-config-routes.js'
import { createProviderAvailability } from '../provider-availability.js'
import { createWorkbenchStore, emptyWorkbenchSidecar, profileFingerprint, WORKBENCH_SIDECAR_FILE } from '../model-workbench.js'
import { createWriteScopeFixture, volatileProviderSchema } from './helpers/write-scope-fixture.js'
import { createCredentialGrantsFixture } from './helpers/credential-grants-fixture.js'

const clone = (value) => structuredClone(value)

function memoryStore(sidecar = {}) {
  let state = clone({ ...emptyWorkbenchSidecar(), ...sidecar })
  return {
    get state() { return state },
    load: async () => clone(state),
    mutate: async (work) => {
      const next = clone(state)
      const outcome = await work(next)
      state = next
      return outcome
    },
  }
}

function availabilityFixture(initial = {}) {
  let state = clone(initial)
  let mutations = 0
  const policy = createProviderAvailability({
    load: async () => clone(state),
    mutate: async (fn) => { mutations += 1; const next = clone(state); fn(next); state = next },
  })
  return { policy, state: () => state, mutations: () => mutations }
}

function host({ profiles, fixture = createWriteScopeFixture({}), workbenchStore, providerAvailability, loadMainModelFallbackConfig, sidecar = {} } = {}) {
  const raw = { providers: clone(profiles ?? { relay: { api: 'openai-completions', baseURL: 'http://127.0.0.1/v1', models: [{ id: 'one' }, { id: 'two' }, { id: 'three' }] } }) }
  let revision = 1
  const calls = []
  const entry = {
    options: { id: 'audit-owner', name: '@deepseek-ai/dsh-llm-pi-ai', config: raw },
    fiber: { state: 2, uid: 'audit-owner', runtime: { Config: { toJSON: () => volatileProviderSchema() } } },
  }
  const settings = {
    describe: () => [{ ns: entry.options.id, revision, value: { providers: raw.providers } }],
    mutate: async () => { throw new Error('modern host must edit through configEditor') },
  }
  const editor = {
    documentPath: fixture.documentPath,
    configuration: () => [{ entry, inherited: {}, override: raw }],
    edit: async (target, change) => {
      if (target !== entry) throw new Error('owner replaced')
      const next = change(clone(raw), {})
      for (const key of Object.keys(raw)) delete raw[key]
      Object.assign(raw, next)
      revision += 1
      calls.push({ target: entry.options.id, revision })
    },
  }
  const services = { settings, configEditor: editor, profileContext: fixture.profileContext }
  const ctx = new Proxy({ get: (id) => services[id] }, { get: (target, key) => { if (key !== 'get') throw new Error('undeclared service'); return target[key] } })
  const store = workbenchStore ?? memoryStore(sidecar)
  const routes = createModelConfigRoutes({
    ctx,
    workbenchStore: store,
    credentialGrants: createCredentialGrantsFixture(),
    providerAvailability,
    loadMainModelFallbackConfig,
    loadPiCatalog: async () => ({ channelIds: new Set(), byModelId: new Map() }),
  })
  return { raw, calls, store, call: async (id, data) => routes[id].handle(data), open: async () => (await routes['models3-open'].handle({ route: 'relay' })).value }
}

function fallbackConfig({ global: globalRoute, sessions = [] } = {}) {
  return { global: globalRoute ?? { enabled: false }, sessions: new Map(sessions) }
}

test('main model fallback global and session references block removal and batch disable', async () => {
  const availability = availabilityFixture()
  const config = fallbackConfig({
    global: { enabled: true, provider: 'relay', model: 'one' },
    sessions: [
      ['s-one', { enabled: true, provider: 'relay', model: 'two' }],
      ['s-two', { enabled: false, provider: 'relay', model: 'two' }],
      ['s-three', { enabled: true, provider: 'other', model: 'unrelated' }],
    ],
  })
  const env = host({ providerAvailability: availability.policy, loadMainModelFallbackConfig: async () => config })
  const opened = await env.open()
  assert.equal(typeof opened.sessionId, 'string')

  const removal = await env.call('models3-remove-preview', { sessionId: opened.sessionId, modelIds: ['one', 'two'] })
  assert.equal(removal.ok, true, removal.error)
  assert.equal(removal.value.blocked, true)
  assert.deepEqual(removal.value.references, [
    { kind: 'main-model-fallback-global', provider: 'relay', model: 'one' },
    { kind: 'main-model-fallback-session', provider: 'relay', model: 'two' },
  ])
  assert.equal((await env.call('models3-remove-commit', { planId: removal.value.planId })).error, 'removal-blocked')
  assert.equal(env.calls.length, 0)

  const skip = await env.call('models3-remove-preview', { sessionId: opened.sessionId, modelIds: ['one', 'two', 'three'], skipReferenced: true })
  assert.equal(skip.ok, true, skip.error)
  assert.deepEqual(skip.value.skippedModels.map((row) => row.id), ['one', 'two'])
  assert.deepEqual(skip.value.removableModelIds, ['three'])
  assert.equal(skip.value.remainingCount, 2)

  assert.equal((await env.call('models3-model-enabled', { sessionId: opened.sessionId, modelId: 'one', enabled: false, expected: true })).error, 'model-availability-preview-required')
  const batch = await env.call('models3-models-enabled-batch', { sessionId: opened.sessionId, modelIds: ['one', 'two', 'three'], enabled: false })
  assert.equal(batch.ok, true, batch.error)
  assert.deepEqual(batch.value.skipped, ['one', 'two'])
  assert.deepEqual(batch.value.updated, ['three'])
  assert.equal(availability.policy.modelEnabled('relay', 'one'), true)
  assert.equal(availability.policy.modelEnabled('relay', 'two'), true)
  assert.equal(availability.policy.modelEnabled('relay', 'three'), false)
})

test('main model fallback references added after preview reject availability and removal commits', async () => {
  let config = fallbackConfig()
  const availability = availabilityFixture()
  const env = host({ providerAvailability: availability.policy, loadMainModelFallbackConfig: async () => config })
  const opened = await env.open()
  const availabilityPreview = await env.call('models3-enabled-preview', { sessionId: opened.sessionId, enabled: false, modelId: 'one' })
  assert.deepEqual(availabilityPreview.value.references, [])
  const removalPreview = await env.call('models3-remove-preview', { sessionId: opened.sessionId, modelIds: ['one'] })
  assert.equal(removalPreview.value.blocked, false)
  config = fallbackConfig({ sessions: [['s-one', { enabled: true, provider: 'relay', model: 'one' }]] })
  assert.equal((await env.call('models3-enabled-commit', { planId: availabilityPreview.value.planId })).error, 'availability-references-changed')
  assert.equal((await env.call('models3-remove-commit', { planId: removalPreview.value.planId })).error, 'removal-blocked')
  assert.equal(availability.policy.modelEnabled('relay', 'one'), true)
  assert.equal(env.calls.length, 0)
})

test('restore commit rechecks its token inside the serialized write gate', async () => {
  const fixture = createWriteScopeFixture({})
  const state = {
    removed: {
      relay: {
        kind: 'removed', token: 'record-relay',
        before: { displayName: 'Relay Old', api: 'openai-completions', baseURL: 'http://127.0.0.1/v1', models: [{ id: 'one' }] },
        after: null, expectedAfter: profileFingerprint(null), protectedHeaders: false, baseline: 'baseline', at: 1700000000000, status: 'applied',
      },
    },
  }
  let gate = null
  const store = {
    get state() { return state },
    armNextLoad() {
      let release, markEntered
      const entered = new Promise((resolve) => { markEntered = resolve })
      const gatePromise = new Promise((resolve) => { release = resolve })
      gate = async () => { const snapshot = clone(state); markEntered(); await gatePromise; return snapshot }
      return { entered, release }
    },
    async load() { if (gate) { const run = gate; gate = null; return run() } return clone(state) },
    async mutate(work) { const next = clone(state); const outcome = await work(next); for (const key of Object.keys(state)) delete state[key]; Object.assign(state, next); return outcome },
  }
  const env = host({ profiles: {}, fixture, workbenchStore: store, sidecar: state })
  const restorePreview = await env.call('models3-restore-preview', { route: 'relay' })
  assert.equal(restorePreview.ok, true, restorePreview.error)
  const forgetPreview = await env.call('models3-forget-preview', { route: 'relay' })
  assert.equal(forgetPreview.ok, true, forgetPreview.error)

  const hook = store.armNextLoad()
  const restoring = env.call('models3-restore-commit', { planId: restorePreview.value.planId })
  await hook.entered
  const forgetting = env.call('models3-forget-commit', { planId: forgetPreview.value.planId })
  // Let queued microtasks run: the forget commit must wait behind the restore's gate.
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(state.removed?.relay?.token, 'record-relay', 'concurrent forget must not delete before restore finishes')
  hook.release()
  const [restored, forgotten] = await Promise.all([restoring, forgetting])
  assert.equal(restored.ok, true, restored.error)
  assert.equal(forgotten.ok, false)
  assert.equal(forgotten.error, 'forget-conflict')
  assert.deepEqual(env.raw.providers.relay.models, [{ id: 'one' }])
  assert.equal(state.removed?.relay, undefined)
})

test('corrupt sidecar blocks model availability, reads and created-provider commits', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-service-sidecar-corrupt-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, WORKBENCH_SIDECAR_FILE), '{"schemaVersion":1,"disabledProviders":{"relay":true', 'utf8')
  const store = createWorkbenchStore(dir)
  const availability = createProviderAvailability(store)
  await assert.rejects(availability.loading, { code: 'WORKBENCH_SIDECAR_CORRUPT' })
  const env = host({ workbenchStore: store, providerAvailability: availability })
  const opened = await env.call('models3-open', { route: 'relay' })
  assert.equal(opened.ok, false)
  assert.equal(opened.error, 'workbench-sidecar-corrupt')
  const snapshot = await env.call('models3-snapshot', {})
  assert.equal(snapshot.ok, false)
  assert.equal(snapshot.error, 'workbench-sidecar-corrupt')
  const preview = await env.call('models3-enabled-preview', { sessionId: 'any', enabled: false, modelId: 'one' })
  assert.equal(preview.error, 'workbench-sidecar-corrupt')
  const created = await env.call('models3-create-preview', { route: 'created', profile: { api: 'openai-completions', baseURL: 'https://example.org', models: [{ id: 'one' }] } })
  assert.equal(created.ok, true, created.error)
  const commit = await env.call('models3-create-commit', { planId: created.value.planId })
  assert.equal(commit.ok, false)
  assert.equal(commit.error, 'workbench-sidecar-corrupt')
  assert.equal(env.calls.length, 0)
})
