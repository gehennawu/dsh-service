import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { modelSettingsFor } from '../model-workbench-settings.js'
import { createModelConfigRoutes } from '../model-config-routes.js'
import { createWriteScopeFixture, volatileProviderSchema } from './helpers/write-scope-fixture.js'

const packageName = '@deepseek-ai/dsh-llm-pi-ai'
function modernHost({ ns = 'my-models', profiles = {}, inherited = {}, extra = {}, home } = {}) {
  const fixture = createWriteScopeFixture({ home })
  let revision = 4
  const raw = { ...extra, providers: structuredClone(profiles) }
  const writes = []
  const entry = {
    options: { id: ns, name: packageName, config: raw },
    fiber: { state: 2, runtime: { Config: { toJSON: () => volatileProviderSchema() } } },
  }
  const settings = {
    // The resolved form includes defaults which must NEVER enter the write baseline.
    describe: () => [{ ns, revision, value: { providers: Object.fromEntries(Object.entries(raw.providers).map(([id, row]) => [id, { defaultMaxTokens: 32768, ...row }])) } }],
    mutate: async (target, ops, expected) => {
      assert.equal(target, ns)
      if (expected !== revision) { const error = new Error('stale'); error.code = 'SETTINGS_CONFLICT'; throw error }
      const next = structuredClone(raw)
      for (const op of ops) {
        let parent = next
        for (const key of op.path.slice(0, -1)) parent = parent[key] ??= {}
        if (op.op === 'unset') delete parent[op.path.at(-1)]
        else parent[op.path.at(-1)] = structuredClone(op.value)
      }
      raw.providers = next.providers
      writes.push({ target, ops, expected }); revision++
    },
  }
  const editor = {
    documentPath: fixture.documentPath,
    configuration: () => [{ entry, inherited, override: raw }],
    // ConfigEditor.edit applies the guarded callback under the host lock.
    edit: async (target, change) => {
      assert.equal(target, entry)
      const before = structuredClone(raw)
      const next = change(structuredClone(raw), structuredClone(inherited))
      for (const key of Object.keys(raw)) delete raw[key]
      Object.assign(raw, next)
      writes.push({ target: ns, expected: revision, before, after: structuredClone(next) })
      revision++
    },
  }
  const ctx = { get: (key) => ({ settings, configEditor: editor, profileContext: fixture.profileContext })[key] }
  const state = { providers: {}, removed: {}, recovery: {}, validations: {} }
  const store = { load: async () => structuredClone(state), mutate: async (fn) => { fn(state) } }
  const routes = createModelConfigRoutes({
    ctx, uuid: randomUUID, workbenchStore: store,
    loadPiCatalog: async () => ({ channels: [], channelIds: new Set(), byModelId: new Map(), byHost: new Map() }),
    loadSubagentRoute: async () => ({ mode: 'inherit' }), loadAgentDefaultModelSelection: () => undefined,
  })
  return { ctx, settings, editor, entry, raw, routes, writes, store, fixture, bump: () => revision++ }
}
const profiles = () => ({ relay: { api: 'openai-completions', baseURL: 'https://relay.example/v1', apiKeyEnv: 'RELAY_KEY', vendorExtra: { preserve: true }, models: [{ id: 'one', compat: { vendor: true }, unknown: 3 }, { id: 'two' }] } })

test('model settings: Profile entry id is resolved by package, raw unknown fields survive and defaults stay inherited', async () => {
  const host = modernHost({ profiles: profiles(), extra: { ordinary: { keep: 1 } } })
  const access = modelSettingsFor(host.ctx)
  assert.equal(access.namespace, 'my-models')
  const row = access.get('llm-pi-ai').providers.relay
  assert.deepEqual(row.vendorExtra, { preserve: true })
  assert.equal(row.defaultMaxTokens, undefined)
  row.models[0].compat.vendor = false
  assert.equal(host.raw.providers.relay.models[0].compat.vendor, true, 'read snapshots are detached')
  await access.mutate('llm-pi-ai', [{ op: 'set', path: ['providers', 'relay', 'displayName'], value: 'Relay' }])
  assert.deepEqual(host.raw.ordinary, { keep: 1 })
  assert.equal(host.raw.providers.relay.defaultMaxTokens, undefined)
  assert.deepEqual(host.writes[0].expected, 4)
})

test('model settings: captured revision rejects writes after asynchronous work rather than re-reading it', async () => {
  const host = modernHost({ profiles: profiles() })
  const access = modelSettingsFor(host.ctx)
  host.bump()
  await assert.rejects(access.mutate('llm-pi-ai', [{ op: 'set', path: ['providers', 'relay', 'displayName'], value: 'lost' }]), { code: 'SETTINGS_CONFLICT' })
  assert.equal(host.writes.length, 0)
})

test('model settings: multiple, inactive, missing and expression-backed owners fail closed', () => {
  const host = modernHost()
  const original = host.editor.configuration
  host.editor.configuration = () => [...original(), { entry: { options: { id: 'other', name: packageName, config: {} } }, inherited: {} }]
  assert.throws(() => modelSettingsFor(host.ctx), /model-config-ambiguous/)
  host.editor.configuration = () => []
  assert.throws(() => modelSettingsFor(host.ctx), /model-config-unavailable/)
  host.editor.configuration = original
  host.settings.describe = () => []
  assert.throws(() => modelSettingsFor(host.ctx), /model-config-unavailable/)
  const expression = modernHost()
  expression.raw.providers = { __jsExpr: 'process.env.CONFIG' }
  assert.throws(() => modelSettingsFor(expression.ctx), /model-config-expression/)
})

test('model routes: modern host reads, edits, removes and restores the complete raw route without materializing defaults', async () => {
  const host = modernHost({ profiles: profiles() })
  const before = structuredClone(host.raw.providers.relay)
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  assert.equal(opened.ok, true, opened.error)
  const patched = await host.routes['models3-save-model'].handle({ sessionId: opened.value.sessionId, modelId: 'one', patch: { contextWindow: 128000 } })
  assert.equal(patched.ok, true, patched.error)
  assert.equal(host.raw.providers.relay.models[0].unknown, 3)
  assert.deepEqual(host.raw.providers.relay.models[1], before.models[1])
  const saved = structuredClone(host.raw.providers.relay)
  const openedForRemove = await host.routes['models3-open'].handle({ route: 'relay' })
  assert.equal(openedForRemove.ok, true, openedForRemove.error)
  const preview = await host.routes['models3-remove-preview'].handle({ sessionId: openedForRemove.value.sessionId })
  assert.equal(preview.ok, true, preview.error)
  const removed = await host.routes['models3-remove-commit'].handle({ planId: preview.value.planId })
  assert.equal(removed.ok, true, removed.error)
  assert.equal(host.raw.providers.relay, undefined)
  const restorePreview = await host.routes['models3-restore-preview'].handle({ route: 'relay' })
  assert.equal(restorePreview.ok, true, restorePreview.error)
  const restored = await host.routes['models3-restore-commit'].handle({ planId: restorePreview.value.planId })
  assert.equal(restored.ok, true, restored.error)
  assert.deepEqual(host.raw.providers.relay, saved)
  assert.equal(host.writes.every(({ target }) => target === 'my-models'), true)
})

test('model routes: inherited route deletion is refused instead of resetting to bundle defaults', async () => {
  const host = modernHost({ profiles: profiles(), inherited: { providers: profiles() } })
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  assert.equal(opened.ok, true, opened.error)
  const preview = await host.routes['models3-remove-preview'].handle({ sessionId: opened.value.sessionId })
  assert.equal(preview.ok, true, preview.error)
  assert.equal(preview.value.blocked, true)
  const removed = await host.routes['models3-remove-commit'].handle({ planId: preview.value.planId })
  assert.equal(removed.error, 'model-config-inherited-route')
  assert.equal(host.writes.length, 0)
})

test('model routes: a shared home target refuses route writes instead of editing every profile', async () => {
  const host = modernHost({ profiles: profiles(), home: [{ id: 'my-models', config: { providers: { relay: { displayName: 'Home' } } } }] })
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  assert.equal(opened.ok, true, opened.error)
  assert.equal(opened.value.readOnly, true)
  assert.equal(opened.value.writeScope, 'shared-home')
  const patched = await host.routes['models3-save-model'].handle({ sessionId: opened.value.sessionId, modelId: 'one', patch: { contextWindow: 128000 } })
  assert.equal(patched.error, 'model-config-write-scope-shared-home')
  assert.equal(host.writes.length, 0)
  assert.equal(host.raw.providers.relay.models[0].contextWindow, undefined)
})

test('model routes: a prepared plan refuses an identical home override added before commit', async () => {
  const host = modernHost({ profiles: profiles() })
  const before = structuredClone(host.raw.providers.relay)
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  assert.equal(opened.ok, true, opened.error)
  const preview = await host.routes['models3-remove-preview'].handle({ sessionId: opened.value.sessionId })
  assert.equal(preview.ok, true, preview.error)
  // The home override repeats the current config, so the content fingerprint still matches.
  host.fixture.writeHome([{ id: 'my-models', config: structuredClone(host.raw) }])
  const committed = await host.routes['models3-remove-commit'].handle({ planId: preview.value.planId })
  assert.equal(committed.error, 'model-config-write-scope-changed')
  assert.deepEqual(host.raw.providers.relay, before)
  assert.equal(host.writes.length, 0)
})
