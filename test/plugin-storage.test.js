import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, symlink, rm, realpath, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pluginStorage } from '../plugin-storage.js'
import { isKnownItemId } from '../space-cleanup.js'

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
