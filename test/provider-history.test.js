import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createModelConfigRoutes } from '../model-config-routes.js'
import {
  WORKBENCH_SIDECAR_FILE,
  createWorkbenchStore,
} from '../model-workbench.js'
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

test('models3-test-commit returns immediate results without reading or writing legacy history', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-history-route-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const file = join(dshHome, WORKBENCH_SIDECAR_FILE)
  const legacy = JSON.stringify({ schemaVersion: 1, availabilityHistory: { relay: [{ at: 1, ok: true, kind: 'call' }] }, disabledModels: { other: true } })
  await writeFile(file, legacy)
  const state = await createWorkbenchStore(dshHome).load()
  assert.equal(state.availabilityHistory, undefined)
  assert.deepEqual(state.disabledModels, { other: true })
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
  assert.equal(initial.value.routes[0].availability, undefined)
  const opened = await host.call('models3-open', { route: 'relay' })
  assert.equal(opened.value.availability, undefined)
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
  assert.equal(typeof passed.durationMs, 'number')
  assert.equal(passed.availability, undefined)
  mode = 'fail'
  const failed = await commit()
  assert.equal(failed.ok, false)
  assert.equal(failed.failure.status, 429)
  assert.equal(failed.availability, undefined)
  assert.doesNotMatch(JSON.stringify(failed), /sk-secret-123|gateway\.example/)
  assert.equal(host.llmCalls.length, 2)
  assert.equal(await readFile(file, 'utf8'), legacy)
})
