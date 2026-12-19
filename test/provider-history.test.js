import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createModelConfigRoutes } from '../model-config-routes.js'
import {
  WORKBENCH_SIDECAR_FILE,
  createWorkbenchStore,
  emptyWorkbenchSidecar,
  loadWorkbenchSidecar,
  saveWorkbenchSidecar,
} from '../model-workbench.js'
import {
  classifyProviderFailure,
  normalizeProviderHistory,
  normalizeProviderHistoryMap,
  providerHistoryFor,
  recordProviderAvailability,
  summarizeProviderHistory,
} from '../provider-availability.js'

test('provider failure classification keeps stable categories for existing detection errors', () => {
  const cases = [
    ['probe-status:401', 'auth'],
    ['invalid_api_key', 'auth'],
    ['credential-unresolvable', 'auth'],
    ['probe-status:429', 'rate-limit'],
    ['too many requests', 'rate-limit'],
    ['probe-timeout', 'timeout'],
    ['stream-timeout', 'timeout'],
    ['probe-status:404', 'model-missing'],
    ['unknown model', 'model-missing'],
    [{ code: 'UPSTREAM_ERROR', status: 404, message: 'Unknown model' }, 'model-missing'],
    ['probe-dns-empty', 'network'],
    [{ code: 'ECONNREFUSED', message: 'socket closed' }, 'network'],
    ['probe-redirect:302', 'protocol'],
    ['probe-bad-json', 'protocol'],
    ['probe-bad-listing', 'protocol'],
    ['probe-protocol-unsupported', 'protocol'],
    ['probe-ip-literal', 'protocol'],
    ['probe-credentials', 'protocol'],
    ['provider-missing', 'config'],
    ['resolve-model-missing', 'config'],
    ['llm-service-missing', 'config'],
    ['insufficient_quota', 'quota'],
    ['probe-status:500', 'server'],
    ['probe-status:503', 'server'],
    ['something-unexpected', 'unknown'],
  ]
  for (const [input, expected] of cases) {
    assert.equal(classifyProviderFailure(input), expected, JSON.stringify(input))
  }
})

test('history records are bounded, ordered and contain only allowlisted sanitized fields', () => {
  const sidecar = {}
  for (let index = 0; index < 25; index += 1) {
    const ok = index % 3 !== 0
    recordProviderAvailability(sidecar, 'relay', {
      kind: index % 2 === 0 ? 'call' : 'probe',
      ok,
      at: 1000 + index * 1000,
      durationMs: 10 + index,
      category: 'raw-message must not persist',
      message: 'Bearer sk-secret',
      url: 'https://gateway.example?key=secret',
    })
  }
  const records = sidecar.availabilityHistory.relay
  assert.equal(records.length, 20)
  assert.equal(records[0].at, 6000)
  assert.equal(records.at(-1).at, 25000)
  for (const record of records) {
    assert.deepEqual(Object.keys(record).sort(), ['at', 'durationMs', okKind(record), okFlag(record), ...(record.ok ? [] : ['category'])].sort())
    assert.equal(Object.hasOwn(record, 'message'), false)
    assert.equal(Object.hasOwn(record, 'url'), false)
    assert.equal(JSON.stringify(record).includes('secret'), false)
  }
  const summary = summarizeProviderHistory(records)
  assert.equal(summary.total, 20)
  assert.equal(summary.recent.length, 10)
  assert.equal(summary.recent[0].at, 25000)
  assert.equal(summary.recent.at(-1).at, 16000)
  assert.equal(summary.lastCheckAt, 25000)
  assert.equal(summary.averageDurationMs, Math.round(records.reduce((sum, record) => sum + record.durationMs, 0) / 20))
  assert.equal(summary.lastDurationMs, 34)
})

function okFlag(record) { return record.ok === true || record.ok === false ? 'ok' : 'invalid-ok' }
function okKind(record) { return record.kind === 'validate' || record.kind === 'probe' || record.kind === 'call' ? 'kind' : 'invalid-kind' }

test('history normalizes old/malformed rows and never reads prototype properties by route name', () => {
  const raw = {
    relay: [
      null,
      { at: 'soon', ok: true },
      { at: 1, ok: true, kind: 'bogus', secret: 'not-allowed' },
      { at: 2, ok: false, category: 'not-a-category', message: 'Bearer token' },
      { at: 3, ok: false, kind: 'call', category: 'rate-limit', durationMs: -1 },
    ],
  }
  const normalized = normalizeProviderHistoryMap(raw)
  assert.equal(normalized.relay.length, 3)
  assert.deepEqual(normalized.relay[0], { at: 1, ok: true, kind: 'validate' })
  assert.deepEqual(normalized.relay[1], { at: 2, ok: false, kind: 'validate', category: 'unknown' })
  assert.deepEqual(normalized.relay[2], { at: 3, ok: false, kind: 'call', category: 'rate-limit' })
  assert.equal(JSON.stringify(normalized).includes('secret'), false)
  assert.equal(providerHistoryFor({}, 'toString'), undefined)
  assert.equal(providerHistoryFor({}, '__proto__'), undefined)
  const own = normalizeProviderHistoryMap(JSON.parse('{"toString":[{"at":5,"ok":true,"kind":"call"}]}'))
  assert.equal(providerHistoryFor(own, 'toString').length, 1)
  assert.deepEqual(normalizeProviderHistoryMap(own).toString, [{ at: 5, ok: true, kind: 'call' }])
})

test('history route capacity evicts the least recently updated route and supports route name toString', () => {
  const sidecar = {}
  for (let index = 0; index < 70; index += 1) {
    const route = `route-${String(index).padStart(2, '0')}`
    recordProviderAvailability(sidecar, route, { kind: 'call', ok: true, at: 1000 + index })
  }
  assert.equal(Object.keys(sidecar.availabilityHistory).length, 64)
  assert.equal(Object.hasOwn(sidecar.availabilityHistory, 'route-00'), false)
  assert.equal(Object.hasOwn(sidecar.availabilityHistory, 'route-69'), true)
  recordProviderAvailability(sidecar, 'toString', { kind: 'call', ok: false, at: 9000, category: 'auth' })
  assert.equal(providerHistoryFor(sidecar.availabilityHistory, 'toString')[0].category, 'auth')
  assert.equal(Object.keys(sidecar.availabilityHistory).length, 64)
  assert.equal(Object.hasOwn(sidecar.availabilityHistory, 'route-05'), false)
  const summary = summarizeProviderHistory(providerHistoryFor(sidecar.availabilityHistory, 'toString'))
  assert.equal(summary.successRate, 0)
  assert.equal(summary.lastFailureCategory, 'auth')
})

test('summary reports success rate, live rate, durations, categories and recovery time', () => {
  const sidecar = {}
  const entries = [
    { kind: 'call', ok: false, at: 1000, durationMs: 100, category: 'auth' },
    { kind: 'validate', ok: false, at: 2000, category: 'timeout' },
    { kind: 'call', ok: true, at: 3000, durationMs: 300 },
    { kind: 'probe', ok: false, at: 4000, durationMs: 50, category: 'rate-limit' },
    { kind: 'call', ok: true, at: 5000, durationMs: 150 },
  ]
  for (const entry of entries) recordProviderAvailability(sidecar, 'relay', entry)
  const summary = summarizeProviderHistory(sidecar.availabilityHistory.relay)
  assert.equal(summary.total, 5)
  assert.equal(summary.successes, 2)
  assert.equal(summary.failures, 3)
  assert.equal(summary.successRate, 40)
  assert.deepEqual(summary.live, { total: 4, successes: 2, failures: 2, successRate: 50 })
  assert.equal(summary.lastSuccessAt, 5000)
  assert.equal(summary.lastFailureAt, 4000)
  assert.equal(summary.lastFailureCategory, 'rate-limit')
  assert.equal(summary.recoveredAt, 5000)
  assert.equal(summary.lastOk, true)
  assert.deepEqual(summary.categories, { timeout: 1, auth: 1, 'rate-limit': 1 })
  assert.equal(summary.averageDurationMs, 150)
  assert.equal(summary.lastDurationMs, 150)
  assert.deepEqual(summary.recent.map((record) => record.at), [5000, 4000, 3000, 2000, 1000])
  recordProviderAvailability(sidecar, 'relay', { kind: 'call', ok: false, at: 6000, category: 'server' })
  const failing = summarizeProviderHistory(sidecar.availabilityHistory.relay)
  assert.equal(failing.recoveredAt, null)
  assert.equal(failing.lastOk, false)
  assert.equal(failing.lastFailureAt, 6000)
})

test('workbench sidecar keeps compatibility with old files and stores only sanitized history', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-history-store-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, WORKBENCH_SIDECAR_FILE), JSON.stringify({ schemaVersion: 1, validations: { relay: { ok: false } } }), 'utf8')
  const loaded = await loadWorkbenchSidecar(dshHome)
  assert.deepEqual(loaded.availabilityHistory, {})
  assert.equal(emptyWorkbenchSidecar().availabilityHistory !== undefined, true)
  loaded.availabilityHistory = { relay: [{ at: 10, ok: false, category: 'auth', message: 'Bearer secret', url: 'https://x' }] }
  await saveWorkbenchSidecar(dshHome, loaded)
  const store = createWorkbenchStore(dshHome)
  const state = await store.load()
  assert.deepEqual(state.availabilityHistory.relay, [{ at: 10, ok: false, kind: 'validate', category: 'auth' }])
  await store.mutate((draft) => {
    recordProviderAvailability(draft, 'relay', { kind: 'call', ok: true, at: 20, durationMs: 12 })
  })
  const onDisk = JSON.parse(await readFile(join(dshHome, WORKBENCH_SIDECAR_FILE), 'utf8'))
  assert.deepEqual(onDisk.validations.relay, { ok: false })
  assert.equal(onDisk.availabilityHistory.relay.length, 2)
  assert.equal(JSON.stringify(onDisk).includes('secret'), false)
  assert.equal(JSON.stringify(onDisk).includes('https://x'), false)
})

function createConfigHost({ dshHome, profiles, stream }) {
  const settings = {
    get: (ns) => ns === 'llm-pi-ai' ? { providers: profiles } : undefined,
    describe: () => [{ ns: 'llm-pi-ai', value: { providers: profiles } }],
    mutate: async () => {},
  }
  const llmCalls = []
  const llm = {
    listProviders: async () => Object.keys(profiles).map((id) => ({ id, name: id })),
    listModels: async (route) => (profiles[route]?.models ?? []).map((model) => ({ id: model.id })),
    resolveModelInfo: async (route, modelId) => ({ route, id: modelId }),
    stream: (options) => {
      llmCalls.push(options)
      return stream(options)
    },
  }
  const ctx = { get: (name) => name === 'settings' ? settings : name === 'llm' ? llm : undefined }
  const store = createWorkbenchStore(dshHome)
  const routes = createModelConfigRoutes({
    ctx,
    workbenchStore: store,
    loadPiCatalog: async () => ({ channels: [], channelIds: new Set(), byHost: new Map(), byModelId: new Map(), whiteHosts: new Set() }),
    loadSubagentRoute: async () => ({ version: 1, mode: 'inherit' }),
    loadAgentDefaultModelSelection: () => undefined,
  })
  const call = async (endpoint, payload) => routes[endpoint].handle(payload)
  return { call, store, llmCalls }
}

function streamOf(chunks) {
  return (async function* () { yield* chunks })()
}

test('models3-test-commit records availability history without extra calls or leaking raw errors', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-history-route-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, WORKBENCH_SIDECAR_FILE), JSON.stringify({ schemaVersion: 1, validations: { relay: { ok: false } } }), 'utf8')
  const profiles = { relay: { displayName: 'Relay', api: 'openai-completions', baseURL: 'https://gw.example.com/v1', apiKeyEnv: '', models: [{ id: 'm1' }] } }
  let mode = 'ok'
  const host = createConfigHost({
    dshHome,
    profiles,
    stream: () => streamOf(mode === 'ok'
      ? [{ type: 'text-delta', text: 'OK' }, { type: 'finish', reason: { kind: 'stop' } }]
      : [{ type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMITED', status: 429, message: 'Bearer sk-secret-123 https://gateway.example?key=topsecret' } } }]),
  })

  const initial = await host.call('models3-snapshot', {})
  assert.equal(initial.ok, true)
  assert.equal(initial.value.routes[0].availability.total, 0)
  const opened = await host.call('models3-open', { route: 'relay' })
  assert.equal(opened.value.availability.total, 0)
  assert.equal(host.llmCalls.length, 0)

  const commit = async () => {
    const preview = await host.call('models3-test-preview', { sessionId: opened.value.sessionId, modelId: 'm1' })
    assert.equal(preview.ok, true)
    const result = await host.call('models3-test-commit', { planId: preview.value.planId })
    assert.equal(result.ok, true)
    return result.value
  }

  const passed = await commit()
  assert.equal(passed.ok, true)
  assert.equal(passed.availability.total, 1)
  assert.equal(passed.availability.successRate, 100)
  assert.equal(passed.availability.recent[0].kind, 'call')
  assert.equal(passed.availability.recent[0].ok, true)
  assert.equal(typeof passed.availability.recent[0].durationMs, 'number')
  assert.equal(host.llmCalls.length, 1)
  const afterPass = await host.call('models3-snapshot', {})
  assert.equal(afterPass.value.routes[0].availability.total, 1)
  assert.equal((await host.call('models3-open', { route: 'relay' })).value.availability.total, 1)
  assert.equal(host.llmCalls.length, 1, 'reading history and snapshots must not invoke the model')

  mode = 'rate-limit'
  const failed = await commit()
  assert.equal(failed.ok, false)
  assert.equal(failed.availability.total, 2)
  assert.equal(failed.availability.successRate, 50)
  assert.equal(failed.availability.lastFailureCategory, 'rate-limit')
  assert.equal(failed.availability.lastFailureAt, failed.at)
  assert.equal(failed.availability.recoveredAt, null)
  assert.deepEqual(failed.availability.categories, { 'rate-limit': 1 })
  assert.equal(failed.availability.recent[0].category, 'rate-limit')
  assert.equal(host.llmCalls.length, 2)
  assert.equal(JSON.stringify(failed.availability).includes('sk-secret-123'), false)
  assert.equal(JSON.stringify(failed.availability).includes('gateway.example'), false)
  const onDisk = JSON.parse(await readFile(join(dshHome, WORKBENCH_SIDECAR_FILE), 'utf8'))
  const stored = onDisk.availabilityHistory.relay
  assert.equal(stored.length, 2)
  assert.deepEqual(Object.keys(stored[0]).sort(), ['at', 'durationMs', 'kind', 'ok'].sort())
  assert.deepEqual(Object.keys(stored[1]).sort(), ['at', 'durationMs', 'category', 'kind', 'ok'].sort())
  assert.equal(JSON.stringify(onDisk).includes('sk-secret-123'), false)
  assert.equal(JSON.stringify(onDisk).includes('gateway.example'), false)
  assert.equal(JSON.stringify(onDisk).includes('topsecret'), false)
  assert.equal(onDisk.validations.relay.ok, failed.ok, 'existing latest-validation summary still persists')

  mode = 'ok'
  const recovered = await commit()
  assert.equal(recovered.ok, true)
  assert.equal(recovered.availability.total, 3)
  assert.equal(recovered.availability.recoveredAt, recovered.at)
  assert.equal(recovered.availability.lastFailureCategory, 'rate-limit')
  assert.equal(host.llmCalls.length, 3)
})

test('models3 routes tolerate a corrupt history partition and retain legacy validations', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-history-corrupt-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(dshHome, { recursive: true })
  await writeFile(join(dshHome, WORKBENCH_SIDECAR_FILE), JSON.stringify({
    schemaVersion: 1,
    validations: { relay: { ok: true, at: 1 }, other: { ok: true, at: 2 } },
    availabilityHistory: { relay: [{ at: 'bad', ok: 'yes', secret: 'x' }, null], 'evil route': [{ at: 1, ok: true }] },
  }), 'utf8')
  const profiles = { relay: { displayName: 'Relay', api: 'openai-completions', baseURL: 'https://gw.example.com/v1', apiKeyEnv: '', models: [{ id: 'm1' }] } }
  const host = createConfigHost({ dshHome, profiles, stream: () => streamOf([{ type: 'text-delta', text: 'OK' }, { type: 'finish', reason: { kind: 'stop' } }]) })
  const snapshot = await host.call('models3-snapshot', {})
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.value.routes[0].availability.total, 0)
  assert.equal(snapshot.value.routes[0].lastValidation.ok, true)
  const opened = await host.call('models3-open', { route: 'relay' })
  assert.equal(opened.value.availability.total, 0)
  const preview = await host.call('models3-test-preview', { sessionId: opened.value.sessionId, modelId: 'm1' })
  const result = await host.call('models3-test-commit', { planId: preview.value.planId })
  assert.equal(result.ok, true)
  assert.equal(result.value.availability.total, 1)
  const disk = JSON.parse(await readFile(join(dshHome, WORKBENCH_SIDECAR_FILE), 'utf8'))
  assert.equal(disk.validations.other.ok, true, 'other legacy validation summaries are not dropped by a commit')
  assert.equal(disk.availabilityHistory.relay.length, 1)
  assert.equal(JSON.stringify(disk).includes('secret'), false)
})

test('a history write failure never changes the existing models3 test result', async () => {
  const profiles = { relay: { displayName: 'Relay', api: 'openai-completions', baseURL: 'https://gw.example.com/v1', apiKeyEnv: '', models: [{ id: 'm1' }] } }
  const settings = {
    get: (ns) => ns === 'llm-pi-ai' ? { providers: profiles } : undefined,
    describe: () => [{ ns: 'llm-pi-ai', value: { providers: profiles } }],
    mutate: async () => {},
  }
  let streamCalls = 0
  const llm = {
    listProviders: async () => [{ id: 'relay' }],
    listModels: async () => [{ id: 'm1' }],
    resolveModelInfo: async () => ({ id: 'm1' }),
    stream: () => {
      streamCalls += 1
      return streamOf([{ type: 'text-delta', text: 'OK' }, { type: 'finish', reason: { kind: 'stop' } }])
    },
  }
  const ctx = { get: (name) => name === 'settings' ? settings : name === 'llm' ? llm : undefined }
  const routes = createModelConfigRoutes({
    ctx,
    workbenchStore: { load: async () => ({}), mutate: async () => { throw new Error('sidecar read-only') } },
    loadPiCatalog: async () => ({ channels: [], channelIds: new Set(), byHost: new Map(), byModelId: new Map(), whiteHosts: new Set() }),
    loadSubagentRoute: async () => ({ version: 1, mode: 'inherit' }),
    loadAgentDefaultModelSelection: () => undefined,
  })
  const call = (endpoint, payload) => routes[endpoint].handle(payload)
  const opened = await call('models3-open', { route: 'relay' })
  assert.equal(opened.ok, true)
  assert.equal(opened.value.availability.total, 0)
  const preview = await call('models3-test-preview', { sessionId: opened.value.sessionId, modelId: 'm1' })
  const result = await call('models3-test-commit', { planId: preview.value.planId })
  assert.equal(result.ok, true)
  assert.equal(result.value.ok, true)
  assert.equal(result.value.availability, undefined)
  assert.equal(streamCalls, 1, 'recording failure adds no retry or probe')
})
