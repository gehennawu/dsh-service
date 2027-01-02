import assert from 'node:assert/strict'
import test from 'node:test'
import { createSubagentRouteInspector } from '../overview-route.js'
import { listSkillModels } from '../skill-routes.js'

const custom = (provider, model, fallbacks = []) => ({
  mode: 'custom', provider, model, fallbacks: fallbacks.map(([p, m]) => ({ provider: p, model: m })),
})
const issue = (provider, model, fallbackCount = 0) => ({
  code: 'subagent-route-unavailable', provider, model, fallbackCount,
})
const providers = (...ids) => ({ listProviders: () => ids.map((id) => ({ id, name: id })) })

test('route inspector drops observations started before an invalidation', () => {
  const inspector = createSubagentRouteInspector()
  const stale = inspector.begin()
  assert.equal(inspector.observe([{ provider: 'live', id: 'old' }], { complete: true, generation: stale }), true)
  assert.deepEqual(inspector.inspect({ llm: providers('live'), config: custom('live', 'old') }), null)
  // 模型更新事件抵达：旧代次的快照与结果都应作文废。
  inspector.invalidate()
  const fresh = inspector.begin()
  assert.equal(inspector.observe([{ provider: 'live', id: 'fresh' }], { complete: true, generation: fresh }), true)
  assert.equal(inspector.observe([{ provider: 'live', id: 'old' }], { complete: true, generation: stale }), false)
  assert.deepEqual(inspector.inspect({ llm: providers('live'), config: custom('live', 'fresh') }), null)
  assert.deepEqual(inspector.inspect({ llm: providers('live'), config: custom('live', 'old') }), issue('live', 'old'))
  // 旧代次的失败结果也不能清掉新代次已发布的快照。
  assert.equal(inspector.observe([{ provider: 'live', id: 'old' }], { generation: stale }), false)
  assert.equal(inspector.observe({ models: [{ provider: 'live' }] }, { complete: true, generation: stale }), false)
  assert.deepEqual(inspector.inspect({ llm: providers('live'), config: custom('live', 'fresh') }), null)
})

test('listSkillModels does not republish a model list invalidated mid-enumeration', async () => {
  const inspector = createSubagentRouteInspector()
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  let first = true
  const llm = {
    listProviders: () => [{ id: 'prov', name: 'Provider' }],
    listModels: async () => {
      if (first) {
        started.resolve()
        await gate.promise
        return [{ id: 'old', name: 'Old' }]
      }
      return [{ id: 'fresh', name: 'Fresh' }]
    },
  }
  const pending = listSkillModels(llm, { currentSelection: () => ({ provider: 'prov', model: 'fresh' }) }, inspector)
  await started.promise
  // 枚举后续渠道期间宿主发出模型更新事件（index.js 的事件监听调用 invalidate）。
  inspector.invalidate()
  first = false
  gate.resolve()
  const stale = await pending
  assert.deepEqual(stale.models.map((model) => model.id), ['old'])
  assert.equal(inspector.inspect({ llm, config: custom('prov', 'old') }), undefined,
    'the stale enumeration must not publish a snapshot over the update')
  const fresh = await listSkillModels(llm, { currentSelection: () => ({ provider: 'prov', model: 'fresh' }) }, inspector)
  assert.deepEqual(fresh.models.map((model) => model.id), ['fresh'])
  assert.deepEqual(fresh.current, { provider: 'prov', model: 'fresh' })
  assert.equal(inspector.inspect({ llm, config: custom('prov', 'fresh') }), null)
  assert.deepEqual(inspector.inspect({ llm, config: custom('prov', 'old') }), issue('prov', 'old'))
})
