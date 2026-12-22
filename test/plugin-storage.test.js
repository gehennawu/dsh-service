import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, symlink, rm, realpath, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pluginStorage } from '../plugin-storage.js'
import { isKnownItemId } from '../space-cleanup.js'
import { createCleanupRoutes } from '../cleanup-routes.js'
import { createStrictContext } from './strict-context.js'

const makeContext = () => createStrictContext({ services: { llm: undefined }, properties: { effect() {} } })

test('analysis validates effort, reports safe progress and distinguishes failure modes', async () => {
  let options, mode = 'quota'
  const routes = createCleanupRoutes({ ctx: makeContext(),
    spaceCleanup: { scan: async () => ({
      items: [{ id: 'modelsdev-cache', group: 'residue', bytes: 100, count: 1, available: true }],
      system: { bytes: 500, allocated: 512, categories: [{ name: 'other', bytes: 500, files: 1 }], types: [] },
    }) },
    listSkillModels: async () => ({ models: [{ provider: 'p', id: 'm', reasoning: { efforts: [{ id: 'low' }] } }] }),
    rpcFailure: e => ({ ok: false, error: e.message }),
    collectLlmText: async (_, opts) => {
      options = opts
      opts.onChunk({ type: 'reasoning-delta', text: 'SECRET' })
      if (mode === 'timeout') throw new Error('describe-timeout')
      if (mode === 'format') return 'not-json'
      opts.onChunk({ type: 'finish', reason: mode === 'quota' ? { kind: 'error', failure: { status: 402, message: 'SECRET' } } : { kind: 'max-tokens' } })
      throw new Error('empty-output')
    } })
  const { scanId } = (await routes['cleanup-scan'].handle()).value
  const payload = { scanId, provider: 'p', model: 'm', reasoningEffort: 'low' }
  const run = routes['cleanup-analyze'].handle
  assert.equal((await run({ ...payload, reasoningEffort: 'bad' })).error, 'effort')
  assert.equal(options, undefined)
  for (mode of ['quota', 'budget', 'timeout', 'format']) {
    assert.equal((await run(payload)).error, mode)
    const log = (await routes['cleanup-analysis-status'].handle({ scanId })).value
    assert.equal(log.reasoning, 6)
    assert.doesNotMatch(JSON.stringify(log), /SECRET/)
    assert.equal(options.reasoningEffort, 'low')
    assert.ok(options.maxTokens > 4096)
  }
})

test('analysis stays bound to the displayed scan across rescans and expires on cleanup', async () => {
  let calls = 0
  let bytes = 500
  const routes = createCleanupRoutes({ ctx: makeContext(),
    spaceCleanup: { commit: async () => ({ results: [] }), scan: async () => ({
      items: [{ id: 'modelsdev-cache', group: 'residue', bytes: 100, count: 1, available: true, detail: { displayPath: '/private/SECRET' } }],
      system: { bytes, allocated: 512, categories: [{ name: 'other', bytes, files: 1 }], types: [] },
    }) },
    listSkillModels: async () => ({ models: [{ provider: 'p', id: 'm' }] }), rpcFailure: () => ({ ok: false }),
    collectLlmText: async (_, { prompt }) => {
      calls++
      assert.equal(JSON.parse(prompt).totalBytes, 500)
      assert.doesNotMatch(prompt, /SECRET|private/)
      return '{"summary":"ok","suggestions":[{"title":"t","level":"low","note":"n"},{"title":"t2","level":"review","note":"n2"}],"recommendedIds":["modelsdev-cache","../../bad"]}'
    } })
  const { scanId } = (await routes['cleanup-scan'].handle()).value
  const run = routes['cleanup-analyze'].handle
  assert.equal((await run({ scanId, provider: 'p', model: 'bad' })).ok, false)
  assert.equal(calls, 0)
  const payload = { scanId, provider: 'p', model: 'm' }
  const result = await run(payload)
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.recommendedIds, ['modelsdev-cache'])
  assert.equal(calls, 1)
  bytes = 900
  await routes['cleanup-scan'].handle()
  assert.equal((await run(payload)).ok, true)
  assert.equal((await routes['cleanup-analysis-status'].handle(payload)).value.phase, 'complete')
  await routes['cleanup-commit'].handle({ planId: 'mock' })
  assert.equal((await run(payload)).ok, false)
  assert.equal(calls, 2)
})

test('profiles share data once; unknown packages, links and local creations never grant deletion', async t => {
  const home = await mkdtemp(join(tmpdir(), 'plugin-storage-'))
  t.after(async () => {
    assert.equal(await realpath(home), home)
    assert.ok(home.startsWith(join(tmpdir(), 'plugin-storage-')))
    await rm(home, { recursive: true })
  })
  const id = '12345678-1234-1234-1234-123456789abc'
  for (const profile of ['web', 'acp']) {
    const dir = join(home, 'profiles', profile)
    const pkg = join(dir, 'node_modules', '@demo/new')
    await mkdir(join(pkg, 'node_modules'), { recursive: true })
    await writeFile(join(dir, 'package.json'), JSON.stringify({ dependencies: { '@demo/new': 'file:/private-path', 'dsh-dream-skin': 'link:/private-path', '@deepseek-ai/dsh-base': '1', '../escape': '1' } }))
    await writeFile(join(pkg, 'package.json'), '{}')
    await writeFile(join(pkg, 'node_modules/ignored'), 'secret')
    await symlink(home, join(pkg, 'external'))
  }
  const view = join(home, 'profiles/web/created-plugins', id)
  await mkdir(view, { recursive: true })
  await writeFile(join(view, 'package.json'), JSON.stringify({name: '@dsh-local/view-' + id}))
  await writeFile(join(home, 'dream-skin.json'), 'protected')
  const { rows, partial } = await pluginStorage(home, ['web', 'acp'], [])
  assert.equal(partial, true)
  assert.equal(rows.length, 3)
  const future = rows.find(r => r.name === '@demo/new')
  assert.equal(future.installBytes, 4)
  assert.equal(future.dataBytes, null)
  const skin = rows.find(r => r.name === 'dsh-dream-skin')
  assert.equal(skin.dataBytes, 9)
  assert.equal(skin.installBytes, null)
  assert.equal(rows.every(r => !r.cleanupIds.length && !isKnownItemId(r.name)), true)
  assert.doesNotMatch(JSON.stringify(rows), /private-path|protected|secret/)
  const user = join(home, 'system-user')
  const logs = join(user, '.dsh/ssh-ops-logs')
  await mkdir(logs, { recursive: true })
  await writeFile(join(logs, 'one.log'), 'private')
  await writeFile(join(logs, 'one.json'), '{}')
  await writeFile(join(user, '.dsh/ssh-ops-transfer-journal.json'), '[]')
  await symlink(join(home, 'dream-skin.json'), join(logs, 'outside.log'))
  await writeFile(join(home, 'profiles/web/package.json'), JSON.stringify({dependencies:{'dsh-ssh-ops':'1', dshmarket:'1'}}))
  const next = await pluginStorage(home, ['web'], [{id:'market-logs',bytes:58,detail:{plugin:'dshmarket'}}], user)
  const ssh = next.rows.find(r => r.name === 'dsh-ssh-ops')
  assert.equal(ssh.recordBytes, 11)
  assert.deepEqual(ssh.cleanupIds, [])
  assert.equal(next.rows.find(r => r.name === 'dshmarket').logBytes, 58)
  assert.doesNotMatch(JSON.stringify(next), /private|one\.log|system-user/)
})

test('plugin walk uses budget stat/step with manual/background concurrency and propagates cancellation', async t => {
  const home = await mkdtemp(join(tmpdir(), 'plugin-storage-budget-'))
  t.after(async () => {
    assert.equal(await realpath(home), home)
    assert.ok(home.startsWith(join(tmpdir(), 'plugin-storage-budget-')))
    await rm(home, { recursive: true })
  })
  const profile = join(home, 'profiles/web')
  const pkg = join(profile, 'node_modules/@demo/walk')
  await mkdir(pkg, { recursive: true })
  await writeFile(join(profile, 'package.json'), JSON.stringify({ dependencies: { '@demo/walk': '1' } }))
  await writeFile(join(pkg, 'package.json'), '{}')
  for (let i = 0; i < 30; i += 1) await writeFile(join(pkg, `f${i}`), 'x')
  for (const [background, expected] of [[false, 8], [true, 4]]) {
    let steps = 0, active = 0, max = 0
    const budget = {
      signal: new AbortController().signal,
      background,
      async step() { steps += 1 },
      async stat(path) {
        active += 1
        max = Math.max(max, active)
        await new Promise(resolve => setTimeout(resolve, 2))
        try { return await lstat(path) } finally { active -= 1 }
      },
    }
    const { rows } = await pluginStorage(home, ['web'], [], join(home, 'user'), budget)
    assert.equal(rows.find(row => row.name === '@demo/walk').installBytes, 32)
    assert.equal(max, expected)
    assert.ok(steps > 30)
  }
  const controller = new AbortController()
  let calls = 0
  const cancelBudget = {
    signal: controller.signal,
    background: true,
    async step() {
      calls += 1
      if (calls === 3) controller.abort(new Error('plugin-cancel'))
    },
    stat: path => lstat(path),
  }
  await assert.rejects(pluginStorage(home, ['web'], [], join(home, 'user'), cancelBudget), /plugin-cancel|abort/i)
})
