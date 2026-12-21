import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, symlink, rm, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pluginStorage } from '../plugin-storage.js'
import { isKnownItemId } from '../space-cleanup.js'
import { createCleanupRoutes } from '../cleanup-routes.js'

test('analysis validates effort, reports safe progress and distinguishes failure modes', async () => {
  let options, mode = 'quota'
  const routes = createCleanupRoutes({ ctx: { effect() {}, get() {} },
    spaceCleanup: { scan: async () => ({ plugins: { rows: [{ name: 'demo', installs: [] }] } }) },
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

test('analysis binds the scan and model, emits only fixed signals and never returns model actions', async t => {
  const home = await mkdtemp(join(tmpdir(), 'plugin-analysis-'))
  t.after(async () => {
    assert.equal(await realpath(home), home)
    assert.ok(home.startsWith(join(tmpdir(), 'plugin-analysis-')))
    await rm(home, { recursive: true })
  })
  const dir = join(home, 'profiles/web/node_modules/demo')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'index.js'), 'writeFile(homedir(), "SECRET")')
  await writeFile(join(home, 'private'), 'credential')
  await symlink(join(home, 'private'), join(dir, 'client.js'))
  let calls = 0
  const routes = createCleanupRoutes({ ctx: { effect() {}, get() {} }, dshHome: home,
    spaceCleanup: { scan: async () => ({ plugins: { rows: [{ name: 'demo', installs: [{ profile: 'web', source: 'package', bytes: 44 }] }] } }) },
    listSkillModels: async () => ({ models: [{ provider: 'p', id: 'm' }] }), rpcFailure: () => ({ ok: false }),
    collectLlmText: async (_, { prompt }) => {
      calls++
      const [facts] = JSON.parse(prompt)
      assert.deepEqual(facts.signals, ['homedir', 'writeFile'])
      assert.deepEqual(facts.snippets, ['writefile → homedir'])
      assert.doesNotMatch(prompt, /SECRET|credential|private/)
      return '{"findings":[{"index":0,"probes":["cache","../../bad"],"note":"check","path":"bad"},{"index":4,"note":"invalid"}]}'
    } })
  const { scanId } = (await routes['cleanup-scan'].handle()).value
  const run = routes['cleanup-analyze'].handle
  assert.equal((await run({ scanId, provider: 'p', model: 'bad' })).ok, false)
  assert.equal(calls, 0)
  const payload = { scanId, provider: 'p', model: 'm' }
  assert.deepEqual((await run(payload)).value.items, [])
  assert.equal((await run(payload)).value.cached, 1)
  assert.equal(calls, 1)
  assert.equal((await run({ ...payload, force: true })).value.cached, 0)
  await writeFile(join(dir, 'index.js'), 'writeFile(homedir(), "SECRET2")')
  assert.equal((await run(payload)).value.cached, 0)
  await routes['cleanup-scan'].handle()
  assert.equal((await run(payload)).ok, false)
  assert.equal(calls, 3)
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
