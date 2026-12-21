import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createSpaceCleanup, EXTRA_ITEM_IDS, isExtraItemId } from '../space-cleanup.js'
import { createCleanupRoutes } from '../cleanup-routes.js'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-21T06:00:00.000Z')
const OLD_31 = '11111111-1111-4111-8111-111111111111'
const OLD_61 = '22222222-2222-4222-8222-222222222222'
const OLD_91 = '33333333-3333-4333-8333-333333333333'
const ACTIVE = '44444444-4444-4444-8444-444444444444'
const CORRUPT = '55555555-5555-4555-8555-555555555555'
const MISMATCH = '66666666-6666-4666-8666-666666666666'
const ONLY_JSON = '77777777-7777-4777-8777-777777777777'
const ONLY_LOG = '88888888-8888-4888-8888-888888888888'
const LINKED = '99999999-9999-4999-8999-999999999999'

const ago = (days) => new Date(NOW - days * DAY).toISOString()
const itemById = (items, id) => items.find((item) => item.id === id)

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-service-extra-'))
  t.after(async () => {
    assert.ok(root.startsWith(join(tmpdir(), 'dsh-service-extra-')))
    await rm(root, { recursive: true, force: true })
  })
  const homeDir = join(root, 'user-home')
  const dshHome = join(root, 'dsh-home')
  const logsDir = join(homeDir, '.dsh', 'ssh-ops-logs')
  const tmpDir = join(root, 'tmp')
  await mkdir(logsDir, { recursive: true })
  await mkdir(dshHome, { recursive: true })
  await mkdir(tmpDir, { recursive: true })
  const cleanup = createSpaceCleanup({
    ctx: { get: () => undefined },
    dshHome,
    homeDir,
    tmpDir,
    loadedPluginDir: join(root, 'not-a-plugin'),
    activeRestoreStaging: () => new Set(),
    collectActiveWork: () => ({ hasActive: false, items: [] }),
    runCommandResult: async () => ({ exitCode: 1, signal: null, stdout: '', stderr: '' }),
    pluginPackage: '@gehennawu/dsh-service',
    now: () => NOW,
  })
  async function pair(base, endedAt, { meta = {}, log = 'SECRET_LOG_TERMINAL' } = {}) {
    await writeFile(join(logsDir, base + '.json'), JSON.stringify({
      sessionId: base, endedAt, secret: 'SECRET_META_FIELD', ...meta,
    }))
    await writeFile(join(logsDir, base + '.log'), log)
  }
  await pair(OLD_31, ago(31))
  await pair(OLD_61, ago(61))
  await pair(OLD_91, ago(91))
  await pair(ACTIVE, null)
  await writeFile(join(logsDir, CORRUPT + '.json'), '{not-json')
  await writeFile(join(logsDir, CORRUPT + '.log'), 'SECRET_LOG_TERMINAL')
  await pair(MISMATCH, ago(100), { meta: { sessionId: 'another-session' } })
  await writeFile(join(logsDir, ONLY_JSON + '.json'), JSON.stringify({ sessionId: ONLY_JSON, endedAt: ago(100) }))
  await writeFile(join(logsDir, ONLY_LOG + '.log'), 'SECRET_LOG_TERMINAL')
  const outside = join(root, 'outside.json')
  await writeFile(outside, JSON.stringify({ sessionId: LINKED, endedAt: ago(100) }))
  await symlink(outside, join(logsDir, LINKED + '.json'))
  await writeFile(join(logsDir, LINKED + '.log'), 'SECRET_LOG_TERMINAL')
  await writeFile(join(homeDir, '.dsh', 'ssh-ops-transfer-journal.json'), 'SECRET_TRANSFER')
  const current = join(dshHome, 'dream-skin.json')
  const backup = join(dshHome, 'dream-skin.json.bak')
  await writeFile(current, '{"current":true}')
  await writeFile(backup, '{"backup":true}')
  await writeFile(join(dshHome, 'dream-skin.json.tmp'), 'other')
  return { root, homeDir, dshHome, logsDir, tmpDir, cleanup, pair, current, backup, outside }
}

test('discovery caches rules across loads, never file lists or deletion authority', async t => {
  const f = await setup(t)
  const dir = join(f.dshHome, 'profiles/web')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify({ dependencies: { 'dsh-ssh-ops': '1', 'dsh-dream-skin': '1', demo: '1' } }))
  await mkdir(join(f.dshHome, 'demo-cache'))
  await writeFile(join(f.dshHome, 'demo-cache/hidden'), 'secret')
  let calls = 0
  const make = () => createCleanupRoutes({ ctx: { effect() {}, get() {} }, dshHome: f.dshHome, spaceCleanup: f.cleanup,
    listSkillModels: async () => ({ models: [{ provider: 'p', id: 'm' }] }), rpcFailure: e => ({ ok: false, error: e.message }),
    collectLlmText: async (_, { prompt }) => {
      calls++
      assert.doesNotMatch(prompt, /SECRET|11111111|hidden|dream-skin.json/)
      return JSON.stringify({ findings: JSON.parse(prompt).map((_, index) => ({ index, probes: ['cache', '../bad'] })) })
    } })
  const routes = make()
  const { scanId } = (await routes['cleanup-scan'].handle()).value
  const plan = { scanId, ids: ['skin-backup'] }
  assert.equal((await routes['cleanup-plan'].handle(plan)).ok, false)
  const result = (await routes['cleanup-analyze'].handle({ scanId, provider: 'p', model: 'm' })).value
  assert.equal(result.items.length, 4)
  assert.equal(result.unknown[0].bytes, 6)
  assert.equal((await routes['cleanup-plan'].handle(plan)).ok, true)
  await writeFile(f.current, 'broken')
  const cached = (await make()['cleanup-scan'].handle()).value.analysis
  assert.equal(cached.cached, 3)
  assert.equal(cached.items.length, 3)
  assert.equal(calls, 1)
})

test('extra discovery exposes only verified pair filenames and skin backup, never through ordinary scan', async (t) => {
  const f = await setup(t)
  const scan = await f.cleanup.scan()
  assert.deepEqual(scan.items.filter((item) => isExtraItemId(item.id)), [])
  assert.ok(EXTRA_ITEM_IDS.every((id) => !itemById(scan.items, id)))

  const items30 = await f.cleanup.extra(['ssh-history:30'])
  assert.equal(items30.length, 1)
  const item30 = items30[0]
  assert.equal(item30.id, 'ssh-history:30')
  assert.equal(item30.group, 'extra')
  assert.equal(item30.kind, 'files')
  assert.equal(item30.available, true)
  assert.equal(item30.detail.retentionDays, 30)
  assert.equal('targets' in item30, false)
  assert.ok(item30.count > 0)
  assert.equal(item30.detail.files.length, item30.count)
  assert.deepEqual(item30.detail.files, [
    OLD_31 + '.json', OLD_31 + '.log',
    OLD_61 + '.json', OLD_61 + '.log',
    OLD_91 + '.json', OLD_91 + '.log',
  ])
  assert.ok(item30.detail.files.every((name) => /^[A-Za-z0-9._-]+$/.test(name) && !name.includes('/')))
  assert.equal('retentionDays' in (await f.cleanup.extra(['skin-backup']))[0].detail, false)

  const items60 = await f.cleanup.extra(['ssh-history:60'])
  assert.deepEqual(items60[0].detail.files, [
    OLD_61 + '.json', OLD_61 + '.log',
    OLD_91 + '.json', OLD_91 + '.log',
  ])
  const items90 = await f.cleanup.extra(['ssh-history:90'])
  assert.deepEqual(items90[0].detail.files, [OLD_91 + '.json', OLD_91 + '.log'])
  const bag = JSON.stringify([...items30, ...items60, ...items90, ...(await f.cleanup.extra(['skin-backup']))])
  assert.doesNotMatch(bag, /SECRET_LOG|SECRET_META|SECRET_TRANSFER|another-session|outside\.json/)

  const skin = await f.cleanup.extra(['skin-backup'])
  assert.equal(skin.length, 1)
  assert.deepEqual(skin[0].detail.files, ['dream-skin.json.bak'])
  assert.equal(skin[0].group, 'extra')
  assert.equal('targets' in skin[0], false)

  await assert.rejects(f.cleanup.extra(['ssh-history:10']), /cleanup-unknown-item/)
  await assert.rejects(f.cleanup.extra(['../skin-backup']), /cleanup-unknown-item/)
})

test('extra plan rejects unknown ids and multiple SSH tiers and previews the exact file list', async (t) => {
  const f = await setup(t)
  await assert.rejects(f.cleanup.plan({ ids: ['ssh-history:30', 'ssh-history:60'] }), /cleanup-extra-conflict/)
  await assert.rejects(f.cleanup.plan({ ids: ['ssh-history:30', 'ssh-history:90'] }), /cleanup-extra-conflict/)
  await assert.rejects(f.cleanup.plan({ ids: ['ssh-history:10'] }), /cleanup-unknown-item/)
  await assert.rejects(f.cleanup.plan({ ids: ['../dream-skin.json.bak'] }), /cleanup-unknown-item/)
  await assert.rejects(f.cleanup.plan({ ids: ['ssh-history:120'] }), /cleanup-unknown-item/)

  const plan = await f.cleanup.plan({ ids: ['ssh-history:60', 'skin-backup'] })
  assert.equal(plan.items.length, 2)
  const ssh = itemById(plan.items, 'ssh-history:60')
  assert.equal(ssh.retentionDays, 60)
  assert.deepEqual(ssh.files, [
    OLD_61 + '.json', OLD_61 + '.log',
    OLD_91 + '.json', OLD_91 + '.log',
  ])
  const skin = itemById(plan.items, 'skin-backup')
  assert.deepEqual(skin.files, ['dream-skin.json.bak'])
  assert.equal(plan.totalBytes, plan.items.reduce((sum, item) => sum + item.bytes, 0))

  // 单一的 SSH 档位不能在同一计划里重复选择，去重后仍是一项。
  const duplicate = await f.cleanup.plan({ ids: ['ssh-history:30', 'ssh-history:30'] })
  assert.equal(duplicate.items.length, 1)
})

test('extra commit deletes only old paired SSH files and leaves transfer records, active and unpaired files', async (t) => {
  const f = await setup(t)
  const plan = await f.cleanup.plan({ ids: ['ssh-history:30'] })
  const result = await f.cleanup.commit({ planId: plan.planId })
  assert.equal(result.results.length, 1)
  assert.equal(result.results[0].ok, true)
  const names = new Set(await readdir(f.logsDir))
  for (const base of [OLD_31, OLD_61, OLD_91]) {
    assert.equal(names.has(base + '.json'), false)
    assert.equal(names.has(base + '.log'), false)
  }
  assert.ok(names.has(ACTIVE + '.json') && names.has(ACTIVE + '.log'))
  assert.ok(names.has(CORRUPT + '.json') && names.has(CORRUPT + '.log'))
  assert.ok(names.has(MISMATCH + '.json') && names.has(MISMATCH + '.log'))
  assert.ok(names.has(ONLY_JSON + '.json') && names.has(ONLY_LOG + '.log'))
  assert.ok(names.has(LINKED + '.json') && names.has(LINKED + '.log'))
  assert.equal(await readFile(join(f.homeDir, '.dsh', 'ssh-ops-transfer-journal.json'), 'utf8'), 'SECRET_TRANSFER')
  assert.equal(await readFile(join(f.dshHome, 'dream-skin.json'), 'utf8'), '{"current":true}')
  assert.equal(await readFile(join(f.dshHome, 'dream-skin.json.bak'), 'utf8'), '{"backup":true}')
  assert.deepEqual(await f.cleanup.extra(['ssh-history:30']), [])
})

test('extra skin cleanup removes only the old backup while preserving current settings', async (t) => {
  const f = await setup(t)
  const plan = await f.cleanup.plan({ ids: ['skin-backup'] })
  assert.deepEqual(plan.items[0].files, ['dream-skin.json.bak'])
  const result = await f.cleanup.commit({ planId: plan.planId })
  assert.equal(result.results[0].ok, true)
  await assert.rejects(readFile(f.backup))
  assert.equal(await readFile(f.current, 'utf8'), '{"current":true}')
  assert.equal(await readFile(join(f.dshHome, 'dream-skin.json.tmp'), 'utf8'), 'other')
  assert.deepEqual(await f.cleanup.extra(['skin-backup']), [])
})

test('extra commit rechecks pair activity, metadata changes and current settings', async (t) => {
  const f = await setup(t)
  const changed = await f.cleanup.plan({ ids: ['ssh-history:30'] })
  await writeFile(join(f.logsDir, OLD_31 + '.log'), 'SECRET_LOG_CHANGED')
  const changedResult = await f.cleanup.commit({ planId: changed.planId })
  assert.equal(changedResult.results[0].ok, false)
  assert.equal(changedResult.results[0].error, 'item-changed')
  assert.equal(await readFile(join(f.logsDir, OLD_61 + '.log'), 'utf8'), 'SECRET_LOG_TERMINAL')
  assert.equal(await readFile(join(f.logsDir, OLD_91 + '.json'), 'utf8').then((text) => JSON.parse(text).sessionId), OLD_91)

  const becameActive = await f.cleanup.plan({ ids: ['ssh-history:30'] })
  await f.pair(OLD_61, null)
  const activeResult = await f.cleanup.commit({ planId: becameActive.planId })
  assert.equal(activeResult.results[0].ok, false)
  assert.equal(activeResult.results[0].error, 'item-changed')
  assert.ok(await readFile(join(f.logsDir, OLD_61 + '.json'), 'utf8'))

  const skin = await f.cleanup.plan({ ids: ['skin-backup'] })
  await rm(f.current)
  const skinResult = await f.cleanup.commit({ planId: skin.planId })
  assert.equal(skinResult.results[0].ok, false)
  assert.equal(skinResult.results[0].error, 'item-changed')
  assert.equal(await readFile(f.backup, 'utf8'), '{"backup":true}')
})
