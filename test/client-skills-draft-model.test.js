import assert from 'node:assert/strict'
import test from 'node:test'
import { createSkillsRpcFixture, baseSkillRenderer } from './helpers/client-test-helpers.js'

test('skill draft is applied with the model that generated it even after the selector changes', async () => {
  const fixture = createSkillsRpcFixture()
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('skill-header-alpha').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-describe-alpha').props.onClick()
  await renderer.flush()
  await renderer.flush()
  // 默认模型 m1 生成草稿。
  renderer.findByTestId('skill-describe-run').props.onClick()
  await renderer.flush()
  assert.deepEqual(fixture.state.describes, [{ id: 'id-alpha', provider: 'p', model: 'm1', lang: 'zh' }])
  // 草稿出现后把下拉改选为 m2：草稿仍属于生成它的 m1。
  renderer.findByTestId('skill-describe-model').props.onChange({ target: { value: 'p\u0000m2' } })
  await renderer.flush()
  assert.equal(renderer.findByTestId('skill-describe-model').props.value, 'p\u0000m2')
  renderer.findByTestId('skill-apply-confirm').props.onClick()
  await renderer.flush()
  assert.deepEqual(fixture.state.applies, [{
    id: 'id-alpha',
    patch: { description: 'AI 描述', usage: 'AI 用法' },
    model: 'p/m1',
  }])
  assert.equal(renderer.hasTest('skill-apply-done'), true)
})
