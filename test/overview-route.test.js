import assert from 'node:assert/strict'
import test from 'node:test'
import { createSubagentRouteInspector } from '../overview-route.js'

const custom = (provider, model, fallbacks = []) => ({
  mode: 'custom', provider, model, fallbacks: fallbacks.map(([p, m]) => ({ provider: p, model: m })),
})

function providers(...ids) {
  return { listProviders: () => ids.map((id) => ({ id, name: id })) }
}

const issue = (provider, model, fallbackCount = 0) => ({
  code: 'subagent-route-unavailable', provider, model, fallbackCount,
})

test('route check ignores disabled/incomplete configs and non-custom modes without reading services', () => {
  const inspector = createSubagentRouteInspector()
  let reads = 0
  const llm = { get listProviders() { reads += 1; throw new Error('must not read') } }
  for (const input of [
    { llm, config: custom('a', 'x'), enabled: false },
    { llm, config: { mode: 'inherit', provider: 'a', model: 'x' } },
    { llm, config: { mode: 'follow', provider: 'a', model: 'x' } },
    { llm, config: { mode: 'custom', provider: 'a' } },
    { llm, config: { mode: 'custom', provider: ' ', model: 'x' } },
    { config: custom('a', 'x') },
  ]) assert.equal(inspector.check(input), null)
  assert.equal(reads, 0)
})

test('without a model snapshot, route check proves a missing provider but never guesses a missing model', () => {
  const inspector = createSubagentRouteInspector()
  assert.deepEqual(inspector.check({
    llm: providers('other'), config: custom('gone', 'x', [['also-gone', 'y'], ['gone', 'x']]),
  }), issue('gone', 'x', 1))
  assert.equal(inspector.check({ llm: providers('live'), config: custom('live', 'x') }), null)
  assert.equal(inspector.check({ llm: providers('live'), config: custom('gone', 'x', [['live', 'y']]) }), null)
})

test('inspect distinguishes unknown evidence from non-custom and confirmed healthy states', () => {
  const inspector = createSubagentRouteInspector()
  assert.equal(inspector.inspect({ llm: providers('live'), config: custom('live', 'x') }), undefined,
    'a live provider without model evidence is unknown')
  assert.equal(inspector.inspect({ llm: providers('live'), config: custom('gone', 'x', [['live', 'y']]) }), undefined,
    'a missing provider with a live fallback needs complete model evidence')
  for (const llm of [
    null,
    {},
    { listProviders: () => { throw new Error('unavailable') } },
    { listProviders: () => null },
    { listProviders: () => [{ id: 'live' }, null] },
  ]) {
    assert.equal(inspector.inspect({ llm, config: custom('live', 'x') }), undefined)
  }
  assert.equal(inspector.inspect({ llm: providers('live'), config: custom('live', 'x'), enabled: false }), null)
  assert.equal(inspector.inspect({ llm: providers('live'), config: { mode: 'inherit', provider: 'live', model: 'x' } }), null)
  assert.equal(inspector.inspect({ llm: providers('live'), config: custom('live') }), undefined)
  assert.equal(inspector.check({ llm: providers('live'), config: custom('live', 'x') }), null,
    'check preserves its unknown -> null compatibility')
  assert.deepEqual(inspector.inspect({
    llm: providers('other'), config: custom('gone', 'x', [['also-gone', 'y'], ['gone', 'x']]),
  }), issue('gone', 'x', 1), 'all providers missing is still conclusive')
})

test('route snapshot cannot resurrect a disabled provider when the live fallback lacks its model', () => {
  const inspector = createSubagentRouteInspector()
  inspector.observe({ models: [{ provider: 'gone', id: 'x' }, { provider: 'live', id: 'z' }] }, { complete: true })
  assert.deepEqual(inspector.inspect({ llm: providers('live'), config: custom('gone', 'x', [['live', 'y']]) }), issue('gone', 'x', 1))
})

test('a complete successful local model-list snapshot detects deleted models and reuses it only in memory', () => {
  const inspector = createSubagentRouteInspector()
  const response = {
    models: [
      { provider: 'live', providerName: 'Live', id: 'present', name: 'Present' },
    ],
    current: { provider: 'live', model: 'present' },
  }
  let listProvidersCalls = 0
  let listModelsReads = 0
  const llm = {
    listProviders() { listProvidersCalls += 1; return [{ id: 'live' }] },
    get listModels() { listModelsReads += 1; throw new Error('network-capable directory must not be read') },
    get isModelInCatalog() { listModelsReads += 1; throw new Error('network-capable directory must not be read') },
  }
  assert.equal(inspector.observe(response, { complete: true }), true)
  assert.equal(inspector.check({ llm, config: custom('live', 'present') }), null)
  assert.deepEqual(inspector.check({ llm, config: custom('live', 'removed', [['live', 'also-removed']]) }), issue('live', 'removed', 1))
  assert.equal(listProvidersCalls, 2)
  assert.equal(listModelsReads, 0)
})

test('any routable candidate suppresses a route failure even when all others are missing', () => {
  const inspector = createSubagentRouteInspector()
  inspector.observe([{ provider: 'live', id: 'present' }], { complete: true })
  assert.equal(inspector.check({ llm: providers('live'), config: custom('gone', 'old', [['live', 'removed'], ['live', 'present']]) }), null)
})

test('partial, failed or malformed snapshots are unknown and discard an older snapshot', () => {
  const inspector = createSubagentRouteInspector()
  assert.equal(inspector.observe([{ provider: 'live', id: 'present' }], { complete: true }), true)
  assert.deepEqual(inspector.check({ llm: providers('live'), config: custom('live', 'removed') }), issue('live', 'removed'))
  assert.equal(inspector.observe([{ provider: 'live', id: 'removed' }]), false)
  assert.equal(inspector.check({ llm: providers('live'), config: custom('live', 'removed') }), null)
  inspector.observe([{ provider: 'live', id: 'present' }], { complete: true })
  assert.equal(inspector.observe({ models: [{ provider: 'live' }] }, { complete: true }), false)
  assert.equal(inspector.check({ llm: providers('live'), config: custom('live', 'removed') }), null)
  inspector.observe([{ provider: 'live', id: 'present' }], { complete: true })
  assert.equal(inspector.observe(null, { complete: true }), false)
  assert.equal(inspector.check({ llm: providers('live'), config: custom('live', 'removed') }), null)
})

test('model id matching is exact and repeated observations replace the snapshot', () => {
  const inspector = createSubagentRouteInspector()
  inspector.observe({ models: [{ provider: 'live', id: 'removed' }] }, { complete: true })
  inspector.observe({ models: [{ provider: 'live', id: 'model' }] }, { complete: true })
  assert.equal(inspector.check({ llm: providers('live'), config: custom('live', 'model') }), null)
  assert.deepEqual(inspector.check({ llm: providers('live'), config: custom('live', ' removed ') }), issue('live', 'removed'))
  inspector.invalidate()
  assert.equal(inspector.check({ llm: providers('live'), config: custom('live', 'model') }), null)
})

test('model snapshots expire without another RPC and are invalidatable on host changes', () => {
  let now = 1000
  const inspector = createSubagentRouteInspector({ ttlMs: 60_000, now: () => now })
  inspector.observe([{ provider: 'live', id: 'present' }], { complete: true })
  now += 59_999
  assert.deepEqual(inspector.check({ llm: providers('live'), config: custom('live', 'removed') }), issue('live', 'removed'))
  assert.equal(inspector.inspect({ llm: providers('live'), config: custom('live', 'present') }), null)
  now += 1
  assert.equal(inspector.check({ llm: providers('live'), config: custom('live', 'removed') }), null)
  assert.equal(inspector.inspect({ llm: providers('live'), config: custom('live', 'present') }), undefined,
    'an expired snapshot is unknown rather than healthy')
  assert.equal(inspector.inspect({ llm: providers('live'), config: custom('live', 'removed') }), undefined)
  assert.deepEqual(inspector.inspect({ llm: providers('other'), config: custom('live', 'removed') }), issue('live', 'removed'),
    'provider disappearance remains conclusive without a fresh snapshot')
  inspector.observe([{ provider: 'live', id: 'present' }], { complete: true })
  inspector.invalidate()
  assert.equal(inspector.check({ llm: providers('live'), config: custom('live', 'removed') }), null)
  assert.equal(inspector.inspect({ llm: providers('live'), config: custom('live', 'removed') }), undefined)
})

test('provider enumeration failure or malformed provider catalog stays unknown even with a model snapshot', () => {
  const inspector = createSubagentRouteInspector()
  inspector.observe([{ provider: 'live', id: 'removed' }], { complete: true })
  const malformed = [
    null,
    {},
    { listProviders: () => { throw new Error('unavailable') } },
    { listProviders: () => null },
    { listProviders: () => [{ id: 'live' }, null] },
  ]
  for (const llm of malformed) {
    assert.equal(inspector.check({ llm, config: custom('live', 'removed') }), null)
  }
})
