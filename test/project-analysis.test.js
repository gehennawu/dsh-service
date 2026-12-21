import assert from 'node:assert/strict'
import test from 'node:test'
import { createCleanupRoutes } from '../cleanup-routes.js'

test('项目分析只发送宿主聚合统计，不接受浏览器提供的文件、路径或类别', async () => {
  let project = { id: 'job', name: 'SECRET', categories: [
    { name: 'build', bytes: 700, files: 2, path: 'SECRET' },
    { name: 'SECRET', bytes: 300, files: 1 },
  ] }
  let calls = 0
  const routes = createCleanupRoutes({
    ctx: { get() {}, effect() {} }, rpcFailure: e => ({ ok: false, error: e.message }),
    getProject: () => project, listSkillModels: async () => ({ models: [{ provider: 'p', id: 'm' }] }),
    collectLlmText: async (_, { prompt }) => {
      calls++
      assert.deepEqual(JSON.parse(prompt), [{ name: 'build', bytes: 700, files: 2 }])
      return JSON.stringify({ findings: [{ index: 0, note: 'inspect', path: 'SECRET', bytes: 800, id: 'skin-backup' }, { index: 9, note: 'bad' }] })
    },
  })
  const run = routes['cleanup-analyze'].handle
  const args = { project: true, provider: 'p', model: 'm', scanId: 'job', path: 'SECRET', categories: ['SECRET'] }
  assert.equal((await run({ ...args, scanId: 'stale' })).error, 'stale')
  assert.equal((await run({ ...args, project: false })).error, 'stale')
  const result = await run(args)
  assert.deepEqual(result.value, { suggestions: [{ name: 'build', files: 2, bytes: 700, note: 'inspect' }] })
  assert.equal((await routes['cleanup-analysis-status'].handle(args)).value.phase, 'complete')
  project = null
  assert.equal((await run(args)).error, 'stale')
  assert.equal(calls, 1)
})
