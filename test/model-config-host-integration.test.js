// Execute the installed SettingsForms lock callback and pi-ai schema, not a
// look-alike settings mock. Persistence below is isolated to this test's memory.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createModelConfigRoutes } from '../model-config-routes.js'
import { createProviderAvailability } from '../provider-availability.js'
import { pathToFileURL } from 'node:url'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { modelsProbeLookup } from '../model-workbench.js'
import { modelCompatCapabilities } from '../model-workbench-settings.js'
import { createCredentialGrantsFixture } from './helpers/credential-grants-fixture.js'
const root = '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/'
let SettingsForms, Config
try {
  ;({ SettingsForms } = await import(pathToFileURL(root + 'dsh-settings/lib/index.js')))
  ;({ Config } = await import(pathToFileURL(root + 'dsh-llm-pi-ai/lib/index.js')))
} catch (_) {}
const clone = (value) => structuredClone(value)
const installAnchor = join(dirname(dirname(root.slice(0, -1))), 'package.json')
const isolatedHome = mkdtempSync(join(tmpdir(), 'dsh-model-contract-'))
test.after(() => rmSync(isolatedHome, { recursive: true, force: true }))
const isolatedDir = join(isolatedHome, 'profiles', 'web')
mkdirSync(isolatedDir, { recursive: true })
const isolatedProfile = { home: isolatedHome, dir: isolatedDir, patchPath: join(isolatedDir, 'cordis.patch.yml'), overlayPaths: [], installAnchor }
function profileFixture(t, { homePatch = [], overlay, onEdit } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-scope-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, 'profiles', 'web'); mkdirSync(dir, { recursive: true })
  const patchPath = join(dir, 'cordis.patch.yml')
  const overlayPath = join(home, 'overlay.yml')
  if (overlay !== undefined) writeFileSync(overlayPath, JSON.stringify(overlay))
  const homePath = join(home, 'cordis.patch.yml')
  const setHome = (value) => writeFileSync(homePath, JSON.stringify(value))
  setHome(homePatch)
  const host = makeHost({ profileContext: { home, dir, patchPath, overlayPaths: overlay === undefined ? [] : [overlayPath], installAnchor } })
  // A test can move the live layer after a session or plan was captured.
  host.setHome = setHome
  if (onEdit) {
    const edit = host.editor.edit
    host.editor.edit = (target, change) => edit(target, (current, base) => { onEdit(setHome, current); return change(current, base) })
  }
  return host
}
function makeHost(services = {}, loadSubagentRoute, credentialGrants = createCredentialGrantsFixture()) {
  const raw = { ordinary: { survives: true }, providers: { relay: { api: 'openai-completions', baseURL: 'http://localhost/v1', models: [{ id: 'one', name: 'Inherited Name', unknown: { untouched: true } }, { id: 'two' }], unknown: 4 } } }
  const inherited = { providers: { relay: { displayName: 'Inherited Provider', defaultContextWindow: 64000 } } }
  // 两代 SettingsForms 分别读取 state/uid/config 与 isReady/id/effectiveConfig。
  const fiber = {
    state: 2, uid: 'pi-owner', runtime: { Config }, config: null,
    get isReady() { return this.state === 2 },
    get id() { return this.uid },
    get effectiveConfig() { return this.config },
    ctx: { get: () => undefined },
  }
  const entry = { id: 'loader-entry', options: { id: 'pi-profile', name: '@deepseek-ai/dsh-llm-pi-ai', config: raw }, fiber }
  const reconcile = () => { const parsed = Config(raw); if (parsed instanceof Error) throw parsed; entry.fiber.config = parsed }
  reconcile()
  let lock = Promise.resolve(); let swaps = 0
  const editor = {
    documentPath: (services.profileContext ?? isolatedProfile).patchPath,
    entries: () => [entry],
    configuration: () => [{ entry, inherited: clone(inherited), override: clone(raw) }],
    edit: async (target, change) => {
      const work = lock.then(async () => { assert.equal(target, entry); const next = change(clone(raw), clone(inherited)); Config(next); raw.providers = next.providers; if (next.ordinary) raw.ordinary = next.ordinary; reconcile(); swaps++ })
      lock = work.catch(() => {}); return work
    },
  }
  const settings = Object.create(SettingsForms.prototype)
  settings.ownerContext = { configEditor: editor, emit() {} }
  settings.revisions = new Map(); settings.presentations = new Map()
  const state = { providers: {}, removed: {}, bindings: {}, validations: {}, recovery: {} }
  const workbenchStore = { load: async () => clone(state), mutate: async (fn) => { const next = clone(state); fn(next); Object.assign(state, next) } }
  const providerAvailability = createProviderAvailability(workbenchStore)
  const routes = createModelConfigRoutes({ ctx: { get: (key) => ({ settings, configEditor: editor, profileContext: isolatedProfile, ...services })[key] }, workbenchStore, credentialGrants, providerAvailability, loadSubagentRoute, loadPiCatalog: async () => ({ channelIds: new Set(), byModelId: new Map() }) })
  return { raw, entry, editor, settings, state, routes, credentialGrants, count: () => swaps }
}

async function authorizeSavedDiscovery(host, sessionId) {
  const preview = await host.routes['models3-authorization-preview'].handle({ sessionId })
  assert.equal(preview.ok, true, preview.error)
  const commit = await host.routes['models3-authorization-commit'].handle({ planId: preview.value.planId })
  assert.equal(commit.ok, true, commit.error)
}
test('OpenRouter: add all 391 missing models in one save and reopen all 392', { skip: !SettingsForms || !Config }, async () => {
  const host = makeHost()
  const existing = host.raw.providers.relay.models[0]
  host.raw.providers.relay.models = [existing]
  const open = () => host.routes['models3-open'].handle({ route: 'relay' })
  const { sessionId } = (await open()).value
  const modelIds = ['anthropic/moonshotai/kimi-k3.2-flash[1m]', 'anthropic/tencent/hy4.1-flash:tee[1m]',
    ...Array.from({ length: 389 }, (_, i) => `vendor/model-${i}`)]
  const add = (ids) => host.routes['models3-add-models'].handle({ sessionId, modelIds: ids })
  const saved = await add(modelIds)
  assert.equal(saved.ok, true, saved.error)
  assert.equal(host.count(), 1)
  assert.deepEqual(host.raw.providers.relay.models, [existing, ...modelIds.map(id => ({ id }))])
  assert.deepEqual((await open()).value.profile.models.map(m => m.id), [existing.id, ...modelIds])
})
test('model additions count existing rows and reject overflow without partial writes', { skip: !SettingsForms || !Config }, async () => {
  const host = makeHost()
  const { sessionId } = (await host.routes['models3-open'].handle({ route: 'relay' })).value
  const add = modelIds => host.routes['models3-add-models'].handle({ sessionId, modelIds })
  const ids = Array.from({ length: 999 }, (_, i) => `vendor/model-${i}`)
  assert.equal((await add(ids)).error, 'too-many-models')
  assert.equal((await add(['bad\nid'])).error, 'bad-model-id')
  assert.equal((await add(['one'])).error, 'duplicate-model')
  assert.equal(host.count(), 0)
  assert.equal((await add(ids.slice(1))).ok, true)
  assert.equal(host.raw.providers.relay.models.length, 1000)
})
test('model workbench opens an unknown write scope read-only and rejects saving without side effects', { skip: !SettingsForms || !Config }, async () => {
  const host = makeHost({ profileContext: { home: '/missing-context' } })
  const before = clone(host.raw)
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  assert.equal(opened.ok, true, opened.error)
  assert.equal(opened.value.writeScope, 'unknown')
  assert.equal(opened.value.readOnly, true)
  const saved = await host.routes['models3-save-route'].handle({ sessionId: opened.value.sessionId, patch: { displayName: 'Not written' } })
  assert.equal(saved.error, 'model-config-write-scope-unknown')
  assert.equal(host.count(), 0)
  assert.deepEqual(host.raw, before)
  assert.deepEqual(host.state.providers, {})
})
test('model workbench refuses shared or overlay writes and allows a verified profile save', { skip: !SettingsForms || !Config }, async (t) => {
  const patch = [{ id: 'pi-profile', config: { providers: {} } }]
  for (const [scope, options] of [['shared-home', { homePatch: patch }], ['overlay', { overlay: patch }], ['profile', {}]]) {
    const host = profileFixture(t, options)
    const opened = await host.routes['models3-open'].handle({ route: 'relay' })
    assert.equal(opened.value.writeScope, scope)
    assert.equal(opened.value.readOnly, scope !== 'profile')
    const saved = await host.routes['models3-save-route'].handle({ sessionId: opened.value.sessionId, patch: { displayName: 'Changed' } })
    if (scope === 'profile') {
      assert.equal(saved.ok, true, saved.error)
      assert.equal(host.raw.providers.relay.displayName, 'Changed')
    } else {
      assert.equal(saved.error, `model-config-write-scope-${scope}`)
      assert.equal(host.count(), 0)
      assert.deepEqual(host.state.providers, {})
    }
  }
})
test('model workbench rejects an equal home override added after the write lock begins', { skip: !SettingsForms || !Config }, async (t) => {
  const host = profileFixture(t, { onEdit: (setHome, current) => setHome([{ id: 'pi-profile', config: current }]) })
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  assert.equal(opened.value.writeScope, 'profile')
  const saved = await host.routes['models3-save-route'].handle({ sessionId: opened.value.sessionId, patch: { displayName: 'Not written' } })
  assert.equal(saved.error, 'model-config-write-scope-changed')
  assert.equal(host.count(), 0)
  assert.deepEqual(host.state.providers, {})
})
test('model workbench treats an identical config on a new layer as a moved session target', { skip: !SettingsForms || !Config }, async (t) => {
  const host = profileFixture(t)
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  assert.equal(opened.value.writeScope, 'profile')
  // Same content, different layer: no content fingerprint can distinguish these targets.
  host.setHome([{ id: 'pi-profile', config: clone(host.raw) }])
  // Diagnostics stay on the live config; only the write is refused.
  const test = await host.routes['models3-test-preview'].handle({ sessionId: opened.value.sessionId, modelId: 'one' })
  assert.equal(test.ok, true, test.error)
  for (const endpoint of ['models3-enabled-preview', 'models3-remove-preview', 'models3-credential-preview']) {
    const result = await host.routes[endpoint].handle({ sessionId: opened.value.sessionId, enabled: false })
    assert.equal(result.error, 'model-config-write-scope-changed', endpoint)
  }
  const saved = await host.routes['models3-save-route'].handle({ sessionId: opened.value.sessionId, patch: { displayName: 'Not written' } })
  assert.equal(saved.error, 'model-config-write-scope-changed')
  assert.equal(host.count(), 0)
  assert.deepEqual(host.state.providers, {})
  assert.equal(host.raw.providers.relay.displayName, undefined)
})
test('model workbench reports scope drift before a simultaneous content conflict', { skip: !SettingsForms || !Config }, async (t) => {
  const host = profileFixture(t)
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  host.raw.providers.relay.displayName = 'Concurrent change'
  host.setHome([{ id: 'pi-profile', config: clone(host.raw) }])
  const saved = await host.routes['models3-save-route'].handle({ sessionId: opened.value.sessionId, patch: { displayName: 'Draft' } })
  assert.equal(saved.error, 'model-config-write-scope-changed')
  assert.equal(host.count(), 0)
})
test('model workbench refuses a create plan whose pinned layer moved under identical config', { skip: !SettingsForms || !Config }, async (t) => {
  const host = profileFixture(t)
  const profile = { api: 'openai-completions', baseURL: 'https://fresh.example/v1', models: [{ id: 'fresh-model' }] }
  const preview = await host.routes['models3-create-preview'].handle({ route: 'fresh', profile })
  assert.equal(preview.ok, true, preview.error)
  host.setHome([{ id: 'pi-profile', config: clone(host.raw) }])
  const committed = await host.routes['models3-create-commit'].handle({ planId: preview.value.planId })
  assert.equal(committed.error, 'model-config-write-scope-changed')
  assert.equal(host.count(), 0)
  assert.equal(host.raw.providers.fresh, undefined)
  assert.deepEqual(host.state.providers, {})
})
test('model workbench refuses a remove plan whose pinned layer moved under identical config', { skip: !SettingsForms || !Config }, async (t) => {
  const host = profileFixture(t)
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  const preview = await host.routes['models3-remove-preview'].handle({ sessionId: opened.value.sessionId, modelIds: ['two'] })
  assert.equal(preview.ok, true, preview.error)
  host.setHome([{ id: 'pi-profile', config: clone(host.raw) }])
  const committed = await host.routes['models3-remove-commit'].handle({ planId: preview.value.planId })
  assert.equal(committed.error, 'model-config-write-scope-changed')
  assert.equal(host.count(), 0)
  assert.equal(host.raw.providers.relay.models.length, 2)
  assert.deepEqual(host.state.providers, {})
})
test('installed schema exposes Gemini capability and guarded creation requires a key', { skip: !SettingsForms || !Config }, async () => {
  const host = makeHost()
  const snapshot = await host.routes['models3-snapshot'].handle({})
  assert.ok(snapshot.value.protocols.includes('google-generative-ai'))
  const profile = { api: 'google-generative-ai', baseURL: 'https://gateway.example/v1beta', models: [{ id: 'gemini-example' }] }
  assert.equal((await host.routes['models3-create-preview'].handle({ route: 'gemini', profile })).error, 'gemini-key-required')
  const preview = await host.routes['models3-create-preview'].handle({ route: 'gemini', profile, key: 'isolated-key' })
  assert.equal(preview.ok, true, preview.error)
  assert.equal(host.count(), 0)
})
test('installed SettingsForms persists supported compat at each exact scope', { skip: !SettingsForms || !Config }, async () => {
  const host = makeHost()
  const { booleans } = modelCompatCapabilities(Config.toJSON(), 'route')
  const supported = booleans.includes('requiresToolsWithToolHistory')
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  assert.equal(opened.value.schema.routeCompatKeys.includes('requiresToolsWithToolHistory'), supported)
  const route = await host.routes['models3-save-route'].handle({ sessionId: opened.value.sessionId, compatEdits: { requiresToolsWithToolHistory: true } })
  if (!supported) {
    assert.equal(route.error, 'compat-not-offered')
    assert.equal(host.count(), 0)
    return
  }
  assert.equal(route.ok, true, route.error)
  assert.deepEqual(host.raw.providers.relay.compat, { requiresToolsWithToolHistory: true })
  const model = await host.routes['models3-open'].handle({ route: 'relay' })
  const saved = await host.routes['models3-save-model'].handle({ sessionId: model.value.sessionId, modelId: 'one', compatEdits: { promptCacheKeyMode: 'disabled' } })
  assert.equal(saved.ok, true, saved.error)
  assert.deepEqual(host.raw.providers.relay.models[0].compat, { promptCacheKeyMode: 'disabled' })
  assert.deepEqual(host.raw.providers.relay.models[0].unknown, { untouched: true })
  const reopen = await host.routes['models3-open'].handle({ route: 'relay' })
  const unset = await host.routes['models3-save-route'].handle({ sessionId: reopen.value.sessionId, compatEdits: { requiresToolsWithToolHistory: null } })
  assert.equal(unset.ok, true, unset.error)
  assert.equal(Object.hasOwn(host.raw.providers.relay.compat ?? {}, 'requiresToolsWithToolHistory'), false)
})
test('Gemini redundant api patch retains historical wire while a real switch requires resolved key', { skip: !SettingsForms || !Config }, async () => {
  const host = makeHost()
  Object.assign(host.raw.providers.relay, { api: 'google-generative-ai', apiKeyEnv: 'MISSING' })
  host.raw.providers.relay.models[0].reasoningEfforts = { max: 'legacy' }
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  const saved = await host.routes['models3-save-route'].handle({ sessionId: opened.value.sessionId, patch: { api: 'google-generative-ai', displayName: 'Changed' } })
  assert.equal(saved.ok, true, saved.error)
  assert.deepEqual(host.raw.providers.relay.models[0].reasoningEfforts, { max: 'legacy' })
  const switching = makeHost()
  switching.raw.providers.relay.apiKeyEnv = 'MISSING'
  const session = await switching.routes['models3-open'].handle({ route: 'relay' })
  assert.equal((await switching.routes['models3-save-route'].handle({ sessionId: session.value.sessionId, patch: { api: 'google-generative-ai' } })).error, 'gemini-key-required')
  assert.equal(switching.count(), 0)
})
test('installed Gemini saved discovery uses protected credential and preserves complete raw', { skip: !SettingsForms || !Config }, async (t) => {
  const host = makeHost({ credentials: { resolve: async () => ({ value: 'isolated-key' }) } })
  Object.assign(host.raw.providers.relay, { api: 'google-generative-ai', baseURL: 'https://gateway.example/v1beta', apiKeyEnv: 'KEY' })
  const before = clone(host.raw)
  t.mock.method(modelsProbeLookup, 'impl', async () => [{ address: '8.8.8.8', family: 4 }])
  let options
  t.mock.method(https, 'request', (input, callback) => {
    options = input
    const request = new EventEmitter()
    request.destroy = (error) => request.emit('error', error)
    request.end = () => queueMicrotask(() => {
      const response = new EventEmitter(); response.statusCode = 200; response.resume = () => {}
      callback(response); response.emit('data', Buffer.from(JSON.stringify({ models: [{ name: 'models/gemini-example', displayName: 'Example' }] }))); response.emit('end')
    })
    return request
  })
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  assert.equal(opened.value.credentialAuthorization?.granted, false)
  assert.equal((await host.routes['models3-discover'].handle({ sessionId: opened.value.sessionId })).error, 'credential-authorization-required')
  await authorizeSavedDiscovery(host, opened.value.sessionId)
  const result = await host.routes['models3-discover'].handle({ sessionId: opened.value.sessionId })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(result.value.candidates, [{ id: 'gemini-example', name: 'Example' }])
  assert.equal(options.headers['x-goog-api-key'], 'isolated-key')
  assert.equal(JSON.stringify(result).includes('isolated-key'), false)
  assert.deepEqual(host.raw, before); assert.equal(host.count(), 0)
})
test('installed SettingsForms: saved Anthropic discovery resolves credentials without writing configuration', { skip: !SettingsForms || !Config }, async (t) => {
  let ref
  const host = makeHost({ credentials: { resolve: async (key) => { ref = key; return { value: 'isolated-secret' } } } })
  Object.assign(host.raw.providers.relay, { api: 'anthropic-messages', baseURL: 'https://gateway.example/api/v1', apiKeyEnv: 'ISOLATED_KEY' })
  const before = clone(host.raw)
  t.mock.method(modelsProbeLookup, 'impl', async () => [{ address: '8.8.8.8', family: 4 }])
  let options
  t.mock.method(https, 'request', (requestOptions, callback) => {
    options = requestOptions
    const request = new EventEmitter()
    request.destroy = (error) => { if (error) request.emit('error', error) }
    request.end = () => queueMicrotask(() => {
      const response = new EventEmitter(); response.statusCode = 200; response.resume = () => {}
      callback(response)
      response.emit('data', Buffer.from(JSON.stringify({ data: [{ id: 'claude-example', display_name: 'Claude Example' }] })))
      response.emit('end')
    })
    return request
  })
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  await authorizeSavedDiscovery(host, opened.value.sessionId)
  const result = await host.routes['models3-discover'].handle({ sessionId: opened.value.sessionId })
  assert.equal(result.ok, true, result.error)
  assert.equal(ref, 'ISOLATED_KEY')
  assert.equal(options.path, '/api/v1/models?limit=1000')
  assert.equal(options.headers['x-api-key'], 'isolated-secret')
  assert.equal(options.headers.authorization, undefined)
  assert.deepEqual(result.value.candidates, [{ id: 'claude-example', name: 'Claude Example' }])
  assert.equal(JSON.stringify(result).includes('isolated-secret'), false)
  assert.deepEqual(host.raw, before); assert.equal(host.count(), 0)
})

test('installed SettingsForms: saved openai-responses discovery uses saved credentials and never mutates the profile', { skip: !SettingsForms || !Config }, async (t) => {
  let resolvedRef; let options
  const host = makeHost({ credentials: { resolve: async (key) => { resolvedRef = key; return { value: 'responses-isolated-secret' } } } })
  Object.assign(host.raw.providers.relay, { api: 'openai-responses', baseURL: 'https://gateway.example/prefix/v1', apiKeyEnv: 'RESPONSES_KEY' })
  const before = clone(host.raw)
  t.mock.method(modelsProbeLookup, 'impl', async () => [{ address: '8.8.8.8', family: 4 }])
  t.mock.method(https, 'request', (requestOptions, callback) => {
    options = requestOptions
    const request = new EventEmitter()
    request.destroy = (error) => { if (error) request.emit('error', error) }
    request.end = () => queueMicrotask(() => {
      const response = new EventEmitter(); response.statusCode = 200; response.resume = () => {}
      callback(response); response.emit('data', Buffer.from(JSON.stringify({ data: [{ id: 'gpt-responses-example', name: 'Responses Example' }] }))); response.emit('end')
    })
    return request
  })
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  await authorizeSavedDiscovery(host, opened.value.sessionId)
  const result = await host.routes['models3-discover'].handle({ sessionId: opened.value.sessionId })
  assert.equal(result.ok, true, result.error)
  assert.equal(resolvedRef, 'RESPONSES_KEY')
  assert.equal(options.path, '/prefix/v1/models')
  assert.equal(options.method, 'GET')
  assert.equal(options.headers.authorization, 'Bearer responses-isolated-secret')
  assert.equal(options.headers['x-api-key'], undefined)
  assert.deepEqual(result.value.candidates, [{ id: 'gpt-responses-example', name: 'Responses Example' }])
  assert.equal(JSON.stringify(result).includes('responses-isolated-secret'), false)
  assert.deepEqual(host.raw, before); assert.equal(host.count(), 0)
})
test('saved discovery rechecks the grant after DNS and sends no key-bearing request after revocation', { skip: !SettingsForms || !Config }, async (t) => {
  const host = makeHost({ credentials: { resolve: async () => ({ value: 'isolated-secret' }) } })
  Object.assign(host.raw.providers.relay, { baseURL: 'https://gateway.example/v1', apiKeyEnv: 'KEY' })
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  const preview = await host.routes['models3-authorization-preview'].handle({ sessionId: opened.value.sessionId })
  assert.equal(preview.ok, true, preview.error)
  assert.equal((await host.routes['models3-authorization-commit'].handle({ planId: preview.value.planId })).ok, true)
  let entered; let release
  const atDns = new Promise((resolve) => { entered = resolve })
  const dnsGate = new Promise((resolve) => { release = resolve })
  t.mock.method(modelsProbeLookup, 'impl', async () => { entered(); await dnsGate; return [{ address: '8.8.8.8', family: 4 }] })
  let requests = 0
  t.mock.method(https, 'request', () => { requests += 1; throw new Error('must-not-send') })
  const pending = host.routes['models3-discover'].handle({ sessionId: opened.value.sessionId })
  await atDns
  assert.equal(host.credentialGrants.revoke(preview.value.scope), true)
  release()
  const result = await pending
  assert.equal(result.error, 'probe-authorization-revoked')
  assert.equal(requests, 0)
})

test('installed SettingsForms: availability preview/commit retains complete profile and rejects stale plans', { skip: !SettingsForms || !Config }, async () => {
  const host = makeHost()
  const before = clone(host.raw)
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  const preview = await host.routes['models3-enabled-preview'].handle({ sessionId: opened.value.sessionId, enabled: false })
  assert.equal(preview.ok, true)
  assert.equal(host.state.disabledProviders, undefined)
  const committed = await host.routes['models3-enabled-commit'].handle({ planId: preview.value.planId })
  assert.equal(committed.ok, true)
  assert.equal(host.state.disabledProviders.relay, true)
  assert.deepEqual(host.raw, before)
  const snapshot = await host.routes['models3-snapshot'].handle({})
  assert.equal(snapshot.value.routes[0].enabled, false)
  const stale = await host.routes['models3-enabled-preview'].handle({ sessionId: opened.value.sessionId, enabled: true })
  host.raw.providers.relay.external = true
  const rejected = await host.routes['models3-enabled-commit'].handle({ planId: stale.value.planId })
  assert.equal(rejected.error, 'conflict')
  assert.equal(host.state.disabledProviders.relay, true)
})

test('model availability preview scopes subagent references and rejects newly added references at commit', { skip: !SettingsForms || !Config }, async () => {
  const routing = { mode: 'custom', provider: 'relay', model: 'one', fallbacks: [] }
  const host = makeHost({}, async () => routing)
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  const preview = (modelId) => host.routes['models3-enabled-preview'].handle({ sessionId: opened.value.sessionId, enabled: false, modelId })
  const commit = (planId) => host.routes['models3-enabled-commit'].handle({ planId })
  assert.equal((await preview('missing')).error, 'bad-model-id')
  const one = await preview('one')
  assert.deepEqual(one.value.references, [{ kind: 'subagent-route', provider: 'relay', model: 'one' }])
  assert.equal(one.value.modelId, 'one')
  assert.equal((await host.routes['models3-model-enabled'].handle({ sessionId: opened.value.sessionId, modelId: 'one', enabled: false, expected: true })).error, 'model-availability-preview-required')
  const two = await preview('two')
  assert.deepEqual(two.value.references, [])
  assert.equal(host.state.disabledModels, undefined)
  routing.fallbacks.push({ provider: 'relay', model: 'two' })
  assert.equal((await commit(two.value.planId)).error, 'availability-references-changed')
  assert.equal(host.state.disabledModels, undefined)
  assert.equal((await commit(one.value.planId)).ok, true)
  assert.deepEqual(host.state.disabledModels, { '["relay","one"]': true })
  assert.equal(host.state.disabledProviders, undefined)
  assert.equal(host.count(), 0)
})

test('installed SettingsForms: real schema writes keep unknown keys, inherited defaults and guarded revision', { skip: !SettingsForms || !Config }, async () => {
  const host = makeHost()
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  assert.equal(opened.ok, true, opened.error)
  const changed = await host.routes['models3-save-model'].handle({ sessionId: opened.value.sessionId, modelId: 'one', patch: { contextWindow: 128000, compat: { supportsStore: false } }, unset: ['name'] })
  assert.equal(changed.ok, true, changed.error)
  assert.equal(host.raw.providers.relay.models[0].name, undefined)
  assert.deepEqual(host.raw.providers.relay.models[0].unknown, { untouched: true })
  assert.equal(host.raw.providers.relay.unknown, 4)
  assert.deepEqual(host.raw.ordinary, { survives: true })
  assert.equal(host.raw.providers.relay.defaultMaxTokens, undefined, 'Effective schema defaults stay out of raw writes')
  const reopened = await host.routes['models3-open'].handle({ route: 'relay' })
  host.raw.providers.relay.extraExternal = true
  const conflict = await host.routes['models3-save-route'].handle({ sessionId: reopened.value.sessionId, patch: { displayName: 'lost' } })
  assert.equal(conflict.error, 'conflict'); assert.equal(host.count(), 1)
})
test('installed SettingsForms: unset restores the inherited scalar instead of deleting it', { skip: !SettingsForms || !Config }, async () => {
  const host = makeHost(); host.raw.providers.relay.defaultContextWindow = 128000
  const opened = await host.routes['models3-open'].handle({ route: 'relay' })
  const save = await host.routes['models3-save-route'].handle({ sessionId: opened.value.sessionId, patch: {}, unset: ['defaultContextWindow'] })
  assert.equal(save.ok, true, save.error); assert.equal(host.raw.providers.relay.defaultContextWindow, 64000)
  const restore = await host.routes['models3-restore-preview'].handle({ route: 'relay' })
  assert.equal(restore.ok, true, restore.error)
})
test('installed SettingsForms: callback within write queue rejects a revision changed after snapshot I/O', { skip: !SettingsForms || !Config }, async () => {
  const host = makeHost()
  const captured = host.settings.describe()[0].revision
  host.raw.providers.relay.unknown = 5
  await assert.rejects(host.settings.mutate('pi-profile', [{ op: 'set', path: ['providers', 'relay', 'displayName'], value: 'lost' }], captured), { name: 'SettingsConflictError' })
  assert.equal(host.raw.providers.relay.displayName, undefined); assert.equal(host.count(), 0)
})
