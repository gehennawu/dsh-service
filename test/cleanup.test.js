import assert from 'node:assert/strict'
import { link, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createSpaceCleanup, isKnownItemId, measureTree } from '../space-cleanup.js'
import { createBackupIntegrity } from '../backup-integrity.js'
import { createStrictContext } from './strict-context.js'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const PLUGIN_PACKAGE = '@gehennawu/dsh-service'

async function tempDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function age(path, ms) {
  const at = new Date(Date.now() - ms)
  await utimes(path, at, at)
}

const itemById = (items, id) => items.find((item) => item.id === id)

// ── 直接构造夹具：扫描/计划/提交的纯逻辑面 ──

function makeCleanup({ dshHome, homeDir, tmpDir, activeWork = false, activeStaging = new Set(), spawn, includeTmp = false } = {}) {
  const calls = []
  const ctx = createStrictContext({
    services: {
      subprocess: { resolveExecutable: async (command) => command, spawn: spawn === undefined ? (spec) => stubSpawn(spec, calls) : (spec) => { calls.push(spec.argv); return spawn(spec) } },
      agents: { list: () => (activeWork ? [{ id: 'agent-1', status: 'running' }] : []) },
      jobs: { list: () => [] },
    },
  })
  const spaceCleanup = createSpaceCleanup({
    ctx,
    dshHome,
    homeDir,
    loadedPluginDir: join(dshHome, 'not-a-real-plugin-dir'),
    activeRestoreStaging: () => activeStaging,
    collectActiveWork: (context) => {
      const agents = context.get('agents')?.list() ?? []
      return { hasActive: agents.some((agent) => agent.status === 'running'), items: [] }
    },
    runCommandResult: async (context, argv) => {
      const subprocess = context.get('subprocess')
      const executable = await subprocess.resolveExecutable(argv[0])
      const handle = await subprocess.spawn({ argv: [executable, ...argv.slice(1)] })
      const outcome = await handle.done
      return { exitCode: outcome.exitCode ?? 1, signal: outcome.signal, stdout: handle.collected.stdout.readFrom(0).text, stderr: handle.collected.stderr.readFrom(0).text }
    },
    pluginPackage: PLUGIN_PACKAGE,
    tmpDir,
    includeTmp,
  })
  return { spaceCleanup, calls }
}

// 默认子进程桩：把「prune」真的做掉（删孤儿与 tmp），便于断言释放量。
async function stubSpawn(spec, calls) {
  calls.push(spec.argv)
  const storeDir = spec.argv[spec.argv.indexOf('--store-dir') + 1]
  const files = await measureTree(join(storeDir, 'files'))
  for (const file of files.files) {
    if (file.nlink === 1) await rm(file.path, { force: true })
  }
  await rm(join(storeDir, 'tmp'), { recursive: true, force: true })
  const text = (value) => ({ text: value, nextOffset: value.length, lossy: false })
  return { collected: { stdout: { readFrom: () => text('') }, stderr: { readFrom: () => text('') } }, done: Promise.resolve({ exitCode: 0, signal: null }) }
}

async function seedHome(t) {
  const dshHome = await tempDir(t, 'dsh-service-cleanup-home-')
  const backups = join(dshHome, 'backups')
  const uuidA = 'd41815f1-6db2-46c2-848e-8cb99ace7125'
  const uuidB = '0b1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
  const uuidC = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5e'
  await mkdir(join(backups, `.restore-plan-${uuidA}`), { recursive: true })
  await writeFile(join(backups, `.restore-plan-${uuidA}`, 'sessions.bin'), 'a'.repeat(2048))
  await age(join(backups, `.restore-plan-${uuidA}`), 2 * HOUR)
  // 太新的孤儿：不计入。
  await mkdir(join(backups, `.restore-plan-${uuidB}`), { recursive: true })
  await writeFile(join(backups, `.restore-plan-${uuidB}`, 'x.bin'), 'b'.repeat(4096))
  // 已提交恢复留下的暂存：有标记文件，归 cleanCommittedRestore 处理，不计入。
  await mkdir(join(backups, `.restore-plan-${uuidC}`), { recursive: true })
  await writeFile(join(backups, `.restore-plan-${uuidC}`, 'y.bin'), 'c'.repeat(1024))
  await age(join(backups, `.restore-plan-${uuidC}`), 2 * HOUR)
  await writeFile(join(dshHome, `.dsh-service-restore-committed-${uuidC}`), '{}')
  // 指向家外的符号链接：形状像暂存，但绝不跟随。
  await symlink(join(dshHome, 'sessions'), join(backups, `.restore-plan-aaaaaaaa-bbbb-4ccc-8ddd-eeeeffff0000`))

  const sessions = join(dshHome, 'sessions', '--workspace--')
  await mkdir(sessions, { recursive: true })
  await mkdir(join(sessions, 'session-live-1'), { recursive: true })
  await mkdir(join(sessions, 'bare-live-2'), { recursive: true })
  const projcache = join(dshHome, 'storages', 'session_projcache', 'sessions')
  await mkdir(projcache, { recursive: true })
  await writeFile(join(projcache, 'session-live-1.json'), '{}')
  await writeFile(join(projcache, 'bare-live-2.json'), '{}')
  await writeFile(join(projcache, 'session-gone-1.json'), ' '.repeat(300))
  await writeFile(join(projcache, 'gone-bare-2.json'), ' '.repeat(200))
  await writeFile(join(projcache, 'notes.txt'), 'not a record')

  await writeFile(join(dshHome, 'dsh-service-modelsdev.json'), '{}')

  await mkdir(join(dshHome, 'cache', 'attachments', 'request-images'), { recursive: true })
  await writeFile(join(dshHome, 'cache', 'attachments', 'request-images', 'old.png'), 'x'.repeat(100))
  await age(join(dshHome, 'cache', 'attachments', 'request-images', 'old.png'), 2 * DAY)
  await writeFile(join(dshHome, 'cache', 'attachments', 'request-images', 'fresh.png'), 'y'.repeat(50))

  await mkdir(join(dshHome, 'logs'), { recursive: true })
  await writeFile(join(dshHome, 'logs', 'startup-old.log'), 'l'.repeat(64))
  await age(join(dshHome, 'logs', 'startup-old.log'), 31 * DAY)
  await writeFile(join(dshHome, 'logs', 'startup-new.log'), 'n'.repeat(64))
  await writeFile(join(dshHome, 'logs', 'other.txt'), 'o'.repeat(64))
  await age(join(dshHome, 'logs', 'other.txt'), 40 * DAY)

  const profile = join(dshHome, 'profiles', 'web')
  const storeDir = join(dshHome, '.pnpm-store', 'v11')
  await mkdir(join(profile, 'node_modules'), { recursive: true })
  await writeFile(join(profile, 'node_modules', '.modules.yaml'), JSON.stringify({ storeDir, nodeLinker: 'hoisted' }))
  await mkdir(join(profile, '.plugin-manager', 'logs'), { recursive: true })
  await writeFile(join(profile, '.plugin-manager', 'logs', 'old.log'), 'p'.repeat(32))
  await age(join(profile, '.plugin-manager', 'logs', 'old.log'), 35 * DAY)
  await writeFile(join(profile, '.plugin-manager', 'logs', 'new.log'), 'q'.repeat(32))
  const busyProfile = join(dshHome, 'profiles', 'busy')
  await mkdir(join(busyProfile, '.plugin-manager', 'logs'), { recursive: true })
  await writeFile(join(busyProfile, '.plugin-manager', 'logs', 'old.log'), 'r'.repeat(32))
  await age(join(busyProfile, '.plugin-manager', 'logs', 'old.log'), 35 * DAY)

  // store：一个孤儿（nlink=1）、一个被引用（硬链接到 profile）、tmp 残留。
  const files = join(storeDir, 'files', '00')
  await mkdir(files, { recursive: true })
  await writeFile(join(files, 'orphan'), 'o'.repeat(1000))
  await writeFile(join(files, 'linked'), 'l'.repeat(500))
  await link(join(files, 'linked'), join(profile, 'node_modules', 'linked-pkg-file'))
  await mkdir(join(storeDir, 'tmp', '_tmp_x'), { recursive: true })
  await writeFile(join(storeDir, 'tmp', '_tmp_x', 'leftover'), 't'.repeat(300))

  // dshmarket：可删缓存 + 不可删状态。
  await mkdir(join(dshHome, 'dsh-market', 'catalog-served', 'v1'), { recursive: true })
  await writeFile(join(dshHome, 'dsh-market', 'catalog-served', 'v1', '0123456789abcdef.json'), 's'.repeat(400))
  await writeFile(join(dshHome, 'dsh-market', 'telemetry.json'), '{"id":"keep"}')
  const market = join(profile, '.dsh-market')
  await mkdir(market, { recursive: true })
  await writeFile(join(market, 'discovery-compatibility-v1.json'), 'd'.repeat(600))
  await writeFile(join(market, 'discovery-compatibility-v1.json.journal'), 'j'.repeat(600))
  await writeFile(join(market, 'discovery-github-compatibility-v1.json'), 'g'.repeat(500))
  await writeFile(join(market, 'log.ndjson'), '{}\n')
  await writeFile(join(market, 'drain.ndjson'), '{}\n')
  await writeFile(join(market, 'state.json'), '{"region":"cn"}')
  await writeFile(join(market, 'pending-rows.json'), '{"operations":[]}')

  return { dshHome, storeDir, profile, uuidA, uuidB, uuidC, busyProfile }
}

async function seedTmp(t, dshHome) {
  const tmpDir = await tempDir(t, 'dsh-service-cleanup-tmp-')
  // 仓库副本：顶层 package.json.name 等于本插件；内含指向家外的符号链接（不得跟随、不得计入）。
  const copy = join(tmpDir, 'anything-at-all')
  await mkdir(join(copy, 'scripts'), { recursive: true })
  await writeFile(join(copy, 'package.json'), JSON.stringify({ name: PLUGIN_PACKAGE }))
  await writeFile(join(copy, 'scripts', 'evidence.json'), 'e'.repeat(700))
  await symlink(join(dshHome, 'sessions'), join(copy, 'node_modules'))
  await age(copy, 2 * HOUR)
  // 包名不同的目录：不是本仓库副本。
  const other = join(tmpDir, 'tmp.abcdefghijklmnop')
  await mkdir(other)
  await writeFile(join(other, 'package.json'), JSON.stringify({ name: 'someone-else/tool' }))
  // 脚本残留：dshsvc 目录（旧）、.log 文件（排除）、wb-chain 目录（旧）、共享目录里的旧文件。
  const svc = join(tmpDir, 'dshsvc-icon-ink-1734464845000')
  await mkdir(svc)
  await writeFile(join(svc, 'report.json'), '{}')
  await age(svc, 25 * HOUR)
  const svcIso = join(tmpDir, 'dshsvc-team-e-2026-12-20T01-07-25-861Z')
  await mkdir(svcIso)
  await age(svcIso, 25 * HOUR)
  await writeFile(join(tmpDir, 'dshsvc-first-all-1221.log'), 'log')
  const fresh = join(tmpDir, 'dshsvc-fresh-1734464845000')
  await mkdir(fresh)
  const chain = join(tmpDir, 'wb-chain-abc123')
  await mkdir(chain)
  await writeFile(join(chain, 'out.json'), '{}')
  await age(chain, 25 * HOUR)
  await writeFile(join(tmpDir, 'editor-interactions-2026-12-19T01-02-03-004Z.png'), 'png')
  await age(join(tmpDir, 'editor-interactions-2026-12-19T01-02-03-004Z.png'), 25 * HOUR)
  const shared = join(tmpDir, 'dsh-service-verify')
  await mkdir(shared)
  await writeFile(join(shared, 'old.json'), '{}')
  await age(join(shared, 'old.json'), 8 * DAY)
  await writeFile(join(shared, 'new.json'), '{}')
  // 绝不能碰的相似前缀。
  for (const name of ['dsh-acp-bounds-abc', 'dsh-workspace-changes-xyz', 'tmp.zzzzzzzzzz']) {
    await mkdir(join(tmpDir, name))
    await writeFile(join(tmpDir, name, 'keep'), 'k')
    await age(join(tmpDir, name), 40 * DAY)
  }
  return { tmpDir, copy, svc, svcIso, chain, shared, other }
}

test('cleanup scan is read-only and lists only whitelisted entries with correct sizes', async (t) => {
  const { dshHome, storeDir, uuidA, busyProfile } = await seedHome(t)
  const { tmpDir, copy, svc, svcIso, chain, shared } = await seedTmp(t, dshHome)
  await writeFile(join(busyProfile, '.plugin-manager', 'run.json'), '{}')
  const before = JSON.stringify(await measureTree(dshHome))
  const { spaceCleanup } = makeCleanup({ dshHome, tmpDir, includeTmp: true })
  const scan = await spaceCleanup.scan()
  assert.equal(JSON.stringify(await measureTree(dshHome)), before, 'scan must not touch the home')
  assert.ok(scan.system.bytes > 0 && scan.system.disk.total > 0)
  assert.equal(scan.system.categories.reduce((n, entry) => n + entry.bytes, 0), scan.system.bytes)
  assert.equal(JSON.stringify(scan.system).includes(dshHome), false)
  assert.equal(itemById(scan.items, 'pnpm-store-prune').folder, '.pnpm-store')
  assert.equal(itemById(scan.items, 'tmp-repo-copies').folder, null)

  const restore = itemById(scan.items, 'restore-plan-orphans')
  assert.equal(restore.folder, 'backups')
  assert.equal(restore.count, 1)
  assert.equal(restore.bytes, 2048)
  assert.equal(restore.detail.directories, 1)
  assert.match(restore.detail.displayPath, /^~\/\.dsh\/backups$|^\$DSH_HOME\/backups$/)
  assert.equal(itemById(scan.items, 'restore-plan-orphans').detail.oldestAgeHours >= 2, true)

  const orphans = itemById(scan.items, 'projcache-orphans')
  assert.equal(orphans.count, 2)
  assert.equal(orphans.bytes, 500)
  const all = itemById(scan.items, 'projcache-all')
  assert.equal(all.count, 4)
  assert.equal(all.detail.total, 4)
  assert.equal(all.detail.live, 2)
  assert.equal(all.available, true, 'no active work in this fixture')

  assert.deepEqual([itemById(scan.items, 'modelsdev-cache').bytes, itemById(scan.items, 'modelsdev-cache').count], [2, 1])

  const cache = itemById(scan.items, 'dsh-cache')
  assert.equal(cache.count, 1)
  assert.equal(cache.detail.skipped, 1)

  const logs = itemById(scan.items, 'startup-logs')
  assert.equal(logs.count, 1)
  assert.equal(logs.detail.retentionDays, 30)

  const managerLogs = itemById(scan.items, 'plugin-manager-logs')
  assert.equal(managerLogs.count, 1, 'the busy profile is skipped')
  assert.equal(managerLogs.detail.profiles, 1)
  assert.ok(scan.warnings.some((warning) => warning.code === 'profile-busy' && warning.profile === 'busy'))

  const prune = itemById(scan.items, 'pnpm-store-prune')
  assert.equal(prune.kind, 'pnpm-prune')
  assert.equal(prune.detail.orphanBytes, 1000)
  assert.equal(prune.detail.orphanFiles, 1)
  assert.equal(prune.detail.referencedBytes, 500)
  assert.equal(prune.detail.tmpBytes, 300)
  assert.equal(prune.bytes, 1300)
  assert.equal(prune.detail.profiles, 'web')

  assert.equal(itemById(scan.items, 'market-catalog-served').bytes, 400)
  assert.equal(itemById(scan.items, 'market-discovery-legacy').count, 2)
  assert.equal(itemById(scan.items, 'market-logs').count, 2)

  const copies = itemById(scan.items, 'tmp-repo-copies')
  // package.json + scripts/evidence.json；指向家外的 node_modules 符号链接不计、不跟随。
  assert.equal(copies.count, 2, 'symlinked node_modules is not measured')
  assert.equal(copies.bytes, 700 + Buffer.byteLength(JSON.stringify({ name: PLUGIN_PACKAGE })))
  assert.equal(copies.detail.displayPath, '$TMPDIR')
  const residue = itemById(scan.items, 'tmp-script-residue')
  // svc/report.json(2) + svcIso（空）+ chain/out.json(2) + png(3) + shared/old.json(2)
  assert.equal(residue.detail.entries, 5)
  assert.equal(residue.count, 4)
  // 排除样本（dsh-acp-*、dsh-workspace-changes-*、tmp.*、dshsvc-*.log）各 1 字节均未计入。
  assert.equal(residue.bytes, 9)
  assert.ok(scan.items.every((item) => isKnownItemId(item.id)))
  const groupRank = { residue: 0, store: 1, cache: 2, thirdparty: 3, tmp: 4 }
  const ranks = scan.items.map((item) => groupRank[item.group])
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), 'items are grouped in display order')
  assert.ok(uuidA.length === 36 && storeDir.startsWith(tmpdir()) && busyProfile.endsWith('busy'))
})

test('cleanup plan rejects empty, unknown, oversized and unavailable selections without creating a plan', async (t) => {
  const { dshHome, profile } = await seedHome(t)
  const { tmpDir } = await seedTmp(t, dshHome)
  const { spaceCleanup } = makeCleanup({ dshHome, tmpDir })
  await assert.rejects(spaceCleanup.plan({ ids: [] }), /cleanup-nothing-selected/)
  await assert.rejects(spaceCleanup.plan({}), /cleanup-nothing-selected/)
  await assert.rejects(spaceCleanup.plan({ ids: ['../../etc/passwd'] }), /cleanup-unknown-item/)
  await assert.rejects(spaceCleanup.plan({ ids: Array.from({ length: 33 }, (_, index) => ['modelsdev-cache', 'dsh-cache'][index % 2]) }), /cleanup-too-many-items/)
  await assert.rejects(spaceCleanup.plan({ ids: ['pnpm-store-prune:1'] }), /cleanup-unknown-item/)
  await assert.rejects(spaceCleanup.plan({ ids: ['pnpm-store-prune:2'] }), /cleanup-item-unavailable/)
  await writeFile(join(profile, '.plugin-manager', 'run.json'), '{}')
  await assert.rejects(spaceCleanup.plan({ ids: ['pnpm-store-prune'] }), /plugin-operation-running/)
  await assert.rejects(spaceCleanup.commit({ planId: 'never-planned' }), /cleanup-plan-unknown/)
})

test('cleanup plan and commit preflights share the scan budget but never use the scan stat cache', async (t) => {
  const { dshHome, uuidA } = await seedHome(t)
  const { tmpDir } = await seedTmp(t, dshHome)
  const { spaceCleanup, calls } = makeCleanup({ dshHome, tmpDir })
  // 不用缓存：stat 桩一旦被调用即失败，预检仍必须成功，并经过预算的 step 计数。
  let steps = 0
  const plan = await spaceCleanup.plan({ ids: ['modelsdev-cache'] }, {
    background: false, signal: new AbortController().signal,
    step: async () => { steps += 1 },
    stat: async () => { throw new Error('preflight must not use the scan stat cache') },
  })
  assert.ok(steps > 0, 'the preflight walks through the budget step counter')
  assert.equal(plan.items.length, 1)
  // 预算中止（条目上限）：计划阶段以 scan-limit 失败，不留下计划。
  const abortingStep = () => {
    const controller = new AbortController()
    const error = Object.assign(new Error('scan-limit'), { name: 'AbortError' })
    return { background: false, signal: controller.signal, step: async () => { controller.abort(error); controller.signal.throwIfAborted() } }
  }
  await assert.rejects(spaceCleanup.plan({ ids: ['modelsdev-cache'] }, abortingStep()), /scan-limit/)
  // 信号已中止（超时/取消）：提交按条失败且不删除文件。
  const timedOut = new AbortController()
  timedOut.abort(Object.assign(new Error('scan-timeout'), { name: 'AbortError' }))
  const committed = await spaceCleanup.commit({ planId: plan.planId }, { background: false, signal: timedOut.signal })
  assert.deepEqual(committed.results.map((result) => [result.id, result.ok, result.error]), [['modelsdev-cache', false, 'item-changed']])
  assert.equal(committed.totalFreedBytes, 0)
  await readFile(join(dshHome, 'dsh-service-modelsdev.json'))
  // 复核扫描途中预算中止：同样按条失败，暂存目录原样保留。
  const staged = await spaceCleanup.plan({ ids: ['restore-plan-orphans'] })
  const guarded = await spaceCleanup.commit({ planId: staged.planId }, abortingStep())
  assert.deepEqual(guarded.results.map((result) => [result.id, result.ok, result.error]), [['restore-plan-orphans', false, 'item-changed']])
  await readFile(join(dshHome, 'backups', `.restore-plan-${uuidA}`, 'sessions.bin'))
  assert.deepEqual(calls, [], 'no prune subprocess was started')
})

test('cleanup plan and commit delete exactly the planned files, respect guards, and report freed bytes', async (t) => {
  const { dshHome, storeDir, profile, uuidA, uuidB, uuidC } = await seedHome(t)
  const { tmpDir, copy, svc, chain, other } = await seedTmp(t, dshHome)
  const { spaceCleanup, calls } = makeCleanup({ dshHome, tmpDir })
  for (const id of ['tmp-repo-copies', 'tmp-script-residue']) await assert.rejects(spaceCleanup.plan({ ids: [id] }), /cleanup-item-unavailable/)
  const plan = await spaceCleanup.plan({ ids: ['restore-plan-orphans', 'projcache-orphans', 'projcache-all', 'modelsdev-cache', 'dsh-cache', 'startup-logs', 'plugin-manager-logs', 'pnpm-store-prune', 'market-catalog-served', 'market-discovery-legacy', 'market-logs'] })
  assert.equal(plan.items.length, 11)
  assert.equal(itemById(plan.items, 'projcache-all').count, 2, 'orphans are removed from the all-records item when both are selected')
  assert.ok(plan.items.every((item) => typeof item.consequence === 'string' && item.consequence.startsWith('cleanup.consequence.')))
  assert.equal(plan.totalBytes, plan.items.reduce((sum, item) => sum + item.bytes, 0))
  assert.equal(JSON.stringify(plan).includes(dshHome), false, 'absolute home paths never leave the host')

  const committed = await spaceCleanup.commit({ planId: plan.planId })
  assert.deepEqual(committed.results.filter((result) => !result.ok), [], JSON.stringify(committed.results))
  assert.equal(committed.totalFreedBytes, plan.totalBytes)
  assert.deepEqual(calls, [['pnpm', 'store', 'prune', '--store-dir', storeDir, `--config.cache-dir=${join(storeDir, 'tmp')}`]])

  await assert.rejects(spaceCleanup.commit({ planId: plan.planId }), /cleanup-plan-unknown/, 'a plan is single-use')

  await assert.rejects(readFile(join(dshHome, 'backups', `.restore-plan-${uuidA}`, 'sessions.bin')))
  assert.equal((await readFile(join(dshHome, 'backups', `.restore-plan-${uuidB}`, 'x.bin'))).length, 4096, 'fresh staging untouched')
  assert.equal((await readFile(join(dshHome, 'backups', `.restore-plan-${uuidC}`, 'y.bin'))).length, 1024, 'committed staging left to its owner')
  await readdir(join(dshHome, 'sessions'), { recursive: true })
  assert.deepEqual((await readdir(join(dshHome, 'storages', 'session_projcache', 'sessions'))), ['notes.txt'])
  await assert.rejects(readFile(join(dshHome, 'dsh-service-modelsdev.json')))
  assert.deepEqual(await readdir(join(dshHome, 'cache', 'attachments', 'request-images')), ['fresh.png'])
  assert.deepEqual(await readdir(join(dshHome, 'logs')), ['other.txt', 'startup-new.log'])
  assert.deepEqual(await readdir(join(profile, '.plugin-manager', 'logs')), ['new.log'])
  await assert.rejects(readFile(join(storeDir, 'files', '00', 'orphan')))
  assert.equal((await readFile(join(storeDir, 'files', '00', 'linked'))).length, 500, 'referenced store file survives prune')
  await assert.rejects(readFile(join(storeDir, 'tmp', '_tmp_x', 'leftover')))
  await assert.rejects(readFile(join(dshHome, 'dsh-market', 'catalog-served', 'v1', '0123456789abcdef.json')))
  assert.equal((await readFile(join(dshHome, 'dsh-market', 'telemetry.json'), 'utf8')), '{"id":"keep"}')
  assert.deepEqual((await readdir(join(profile, '.dsh-market'))).sort(), ['discovery-compatibility-v1.json.journal', 'pending-rows.json', 'state.json'])
  await readFile(join(copy, 'package.json'))
  assert.equal((await readdir(join(dshHome, 'sessions', '--workspace--'))).length, 2, 'symlink target of the repo copy untouched')
  await readFile(join(svc, 'report.json'))
  await readFile(join(chain, 'out.json'))
  assert.equal((await readdir(other)).length, 1, 'foreign tmp.* directory untouched')
})

test('cleanup commit refuses items that changed after the plan or escape the allowed root', async (t) => {
  const { dshHome } = await seedHome(t)
  const { tmpDir } = await seedTmp(t, dshHome)
  const { spaceCleanup } = makeCleanup({ dshHome, tmpDir })
  const cacheFile = join(dshHome, 'cache', 'attachments', 'request-images', 'old.png')
  const drift = await spaceCleanup.plan({ ids: ['dsh-cache'] })
  await writeFile(cacheFile, 'x'.repeat(1000))
  const drifted = await spaceCleanup.commit({ planId: drift.planId })
  assert.deepEqual(drifted.results, [{ id: 'dsh-cache', ok: false, freedBytes: 0, count: 0, error: 'item-changed' }])
  assert.equal((await readFile(cacheFile)).length, 1000, 'changed file is not deleted')

  // 把目标换成指向家外的符号链接：提交前 lstat 识别为链接 → item-changed，目标不动。
  const swap = await spaceCleanup.plan({ ids: ['modelsdev-cache'] })
  await rm(join(dshHome, 'dsh-service-modelsdev.json'))
  await symlink(join(tmpDir, 'elsewhere'), join(dshHome, 'dsh-service-modelsdev.json'))
  await writeFile(join(tmpDir, 'elsewhere'), 'keep')
  const swapped = await spaceCleanup.commit({ planId: swap.planId })
  assert.equal(swapped.results[0].ok, false)
  assert.equal(swapped.results[0].error, 'item-changed')
  assert.equal((await readFile(join(tmpDir, 'elsewhere'), 'utf8')), 'keep')
})

test('cleanup guards: active work, busy profile, missing pnpm and failed prune are reported per item', async (t) => {
  const { dshHome, profile } = await seedHome(t)
  const { tmpDir } = await seedTmp(t, dshHome)
  const active = makeCleanup({ dshHome, tmpDir, activeWork: true })
  const activeScan = await active.spaceCleanup.scan()
  assert.equal(itemById(activeScan.items, 'projcache-all').available, false)
  assert.equal(itemById(activeScan.items, 'projcache-all').unavailableReason, 'active-work')
  assert.equal(itemById(activeScan.items, 'pnpm-store-prune').unavailableReason, 'active-work')
  await assert.rejects(active.spaceCleanup.plan({ ids: ['projcache-all'] }), /active-work/)
  assert.equal(itemById(activeScan.items, 'dsh-cache').available, true, 'plain residue stays available while agents run')

  const failing = makeCleanup({ dshHome, tmpDir, spawn: () => ({ collected: { stdout: { readFrom: () => ({ text: '' }) }, stderr: { readFrom: () => ({ text: 'ERR_PNPM_NO_STORE' }) } }, done: Promise.resolve({ exitCode: 1, signal: null }) }) })
  const failPlan = await failing.spaceCleanup.plan({ ids: ['pnpm-store-prune'] })
  const failed = await failing.spaceCleanup.commit({ planId: failPlan.planId })
  assert.deepEqual(failed.results, [{ id: 'pnpm-store-prune', ok: false, freedBytes: 0, count: 0, error: 'pnpm-failed' }])

  // 计划后才开始安装：提交时按 run.json 拒绝，且不启动子进程。
  const late = makeCleanup({ dshHome, tmpDir })
  const latePlan = await late.spaceCleanup.plan({ ids: ['pnpm-store-prune'] })
  await writeFile(join(profile, '.plugin-manager', 'run.json'), '{}')
  const lateResult = await late.spaceCleanup.commit({ planId: latePlan.planId })
  assert.deepEqual(lateResult.results, [{ id: 'pnpm-store-prune', ok: false, freedBytes: 0, count: 0, error: 'plugin-operation-running' }])
  assert.deepEqual(late.calls, [])
})

test('cleanup skips restore staging that the backup module still holds in memory', async (t) => {
  const dshHome = await tempDir(t, 'dsh-service-cleanup-active-')
  const staging = join(dshHome, 'backups', '.restore-plan-d41815f1-6db2-46c2-848e-8cb99ace7125')
  await mkdir(staging, { recursive: true })
  await writeFile(join(staging, 'sessions.bin'), 'a'.repeat(10))
  await age(staging, 3 * HOUR)
  const { spaceCleanup } = makeCleanup({ dshHome, tmpDir: join(dshHome, 'no-tmp'), activeStaging: new Set([staging]) })
  const scan = await spaceCleanup.scan()
  assert.equal(itemById(scan.items, 'restore-plan-orphans'), undefined)
  // 空的备份模块在未准备任何计划时不持有暂存；accessor 形态与 spaceCleanup 的消费口径一致。
  const integrity = createBackupIntegrity({ dshHome, resolveBackup: async () => undefined, getActiveWork: () => ({ hasActive: false }), isEnabled: () => true, runtimeEnv: {}, previousInstanceId: 'x', scheduleRestart: () => {}, listProfiles: async () => [] })
  assert.equal(integrity.activeStagingDirs().size, 0)
  await integrity.dispose()
})

test('cleanup plan expires after its TTL', async (t) => {
  const { dshHome } = await seedHome(t)
  const { tmpDir } = await seedTmp(t, dshHome)
  let clock = Date.now()
  const ctx = createStrictContext({ services: { subprocess: undefined } })
  const spaceCleanup = createSpaceCleanup({
    ctx, dshHome, loadedPluginDir: join(dshHome, 'x'), activeRestoreStaging: () => new Set(), collectActiveWork: () => ({ hasActive: false }),
    runCommandResult: async () => ({ exitCode: 1, signal: null, stdout: '', stderr: '' }), pluginPackage: PLUGIN_PACKAGE, tmpDir, now: () => clock,
  })
  const plan = await spaceCleanup.plan({ ids: ['modelsdev-cache'] })
  clock += 5 * 60 * 1000 + 1000
  await assert.rejects(spaceCleanup.commit({ planId: plan.planId }), /cleanup-plan-expired/)
})

test('shared pnpm store is reported once, never offered for cleanup, and unknown stores still warn', async t => {
  const dshHome = await tempDir(t, 'cleanup-shared-')
  const homeDir = String.raw`C:\Users\Administrator`
  const storeDir = homeDir + String.raw`\AppData\Local\pnpm\store\v11`
  const { spaceCleanup, calls } = makeCleanup({ dshHome, homeDir })
  for (const [profile, path] of [['web', storeDir], ['desktop', storeDir.toLowerCase()], ['other', storeDir + '-copy']]) {
    const dir = join(dshHome, 'profiles', profile, 'node_modules')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, '.modules.yaml'), JSON.stringify({ storeDir: path }))
  }
  const scan = await spaceCleanup.scan()
  assert.deepEqual(scan.warnings, [
    { code: 'store-unreadable', profile: 'other' },
    { code: 'store-shared', profile: 'desktop, web' },
  ])
  assert.equal(itemById(scan.items, 'pnpm-store-prune'), undefined)
  await assert.rejects(spaceCleanup.plan({ ids: ['pnpm-store-prune'] }))
  assert.deepEqual(calls, [])
})

test('macOS default shared pnpm store is reported once and never offered for cleanup', async t => {
  const dshHome = await tempDir(t, 'cleanup-macos-')
  const homeDir = '/Users/Administrator'
  const storeDir = homeDir + '/Library/pnpm/store/v11'
  const { spaceCleanup, calls } = makeCleanup({ dshHome, homeDir })
  for (const profile of ['desktop', 'web']) {
    const dir = join(dshHome, 'profiles', profile, 'node_modules')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, '.modules.yaml'), JSON.stringify({ storeDir }))
  }
  const scan = await spaceCleanup.scan()
  assert.deepEqual(scan.warnings, [{ code: 'store-shared', profile: 'desktop, web' }])
  assert.equal(itemById(scan.items, 'pnpm-store-prune'), undefined)
  await assert.rejects(spaceCleanup.plan({ ids: ['pnpm-store-prune'] }))
  assert.deepEqual(calls, [])
})

test('cleanup rejects store redirection, stale projection and restore eligibility, and late file additions', async t => {
  const { dshHome, profile, storeDir, uuidA } = await seedHome(t)
  const tmpDir = await tempDir(t, 'cleanup-external-')
  const { spaceCleanup, calls } = makeCleanup({ dshHome, tmpDir })
  const ids = ['pnpm-store-prune', 'projcache-orphans', 'restore-plan-orphans', 'modelsdev-cache']
  const plan = await spaceCleanup.plan({ ids })
  await writeFile(join(profile, 'node_modules', '.modules.yaml'), JSON.stringify({ storeDir: tmpDir }))
  await mkdir(join(dshHome, 'sessions', '--workspace--', 'session-gone-1'))
  await writeFile(join(dshHome, `.dsh-service-restore-committed-${uuidA}`), '{}')
  await writeFile(join(dshHome, 'dsh-service-modelsdev.json'), '[]')
  const result = await spaceCleanup.commit(plan)
  assert.deepEqual(result.results.map(r => r.error), ids.map(() => 'item-changed'))
  assert.deepEqual(calls, [])
  assert.equal(itemById((await spaceCleanup.scan()).items, ids[0]), undefined)
  await writeFile(join(profile, 'node_modules', '.modules.yaml'), JSON.stringify({ storeDir }))
  const next = await spaceCleanup.plan({ ids: [ids[0], 'market-catalog-served'] })
  await symlink(tmpDir, join(storeDir, 'files', '01'))
  const extra = join(dshHome, 'dsh-market/catalog-served/v1/new.json')
  await writeFile(extra, 'keep')
  assert.equal((await spaceCleanup.commit(next)).results[0].ok, false)
  assert.deepEqual(calls, [])
  assert.equal(await readFile(extra, 'utf8'), 'keep')
})

test('measureTree never follows symlinks and skips unreadable entries', async (t) => {
  const root = await tempDir(t, 'dsh-service-cleanup-measure-')
  const outside = await tempDir(t, 'dsh-service-cleanup-outside-')
  await writeFile(join(outside, 'big'), 'z'.repeat(5000))
  await symlink(outside, join(root, 'link-to-outside'))
  await symlink(join(outside, 'big'), join(root, 'link-to-file'))
  await writeFile(join(root, 'plain'), 'p'.repeat(10))
  const measured = await measureTree(root)
  assert.equal(measured.count, 1)
  assert.equal(measured.bytes, 10)
})

test('measureTree honors manual/background concurrency and invokes step per entry', async (t) => {
  const root = await tempDir(t, 'dsh-service-cleanup-budget-')
  for (let i = 0; i < 40; i += 1) await writeFile(join(root, `f${i}`), 'x')
  for (const [background, expected] of [[false, 16], [true, 4]]) {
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
    const measured = await measureTree(root, false, budget)
    assert.equal(measured.count, 40)
    assert.equal(measured.bytes, 40)
    assert.equal(max, expected)
    assert.ok(steps >= 41)
  }
})

test('scan uses caller budget for cached stats and stops on cancellation; isBusy checks recovery and plugin operations', async t => {
  const { dshHome, busyProfile } = await seedHome(t)
  const { tmpDir } = await seedTmp(t, dshHome)
  const { spaceCleanup } = makeCleanup({ dshHome, tmpDir })
  const seen = []
  const cache = new Map()
  let steps = 0
  const budget = {
    signal: new AbortController().signal,
    background: true,
    async step() { steps += 1 },
    async stat(path) {
      seen.push(path)
      if (cache.has(path)) return cache.get(path)
      const info = await lstat(path)
      cache.set(path, info)
      return info
    },
  }
  const scanned = await spaceCleanup.scan(budget)
  assert.ok(scanned.system.bytes > 0)
  assert.ok(steps > 0)
  assert.equal(scanned.items.some(item => item.group === 'tmp'), false, 'production scan skips tmp by default')
  assert.ok(seen.includes(join(dshHome, 'dsh-service-modelsdev.json')))
  await writeFile(join(dshHome, 'dsh-service-modelsdev.json'), 'm'.repeat(12345))
  const freshPlan = await spaceCleanup.plan({ ids: ['modelsdev-cache'] })
  assert.equal(freshPlan.items[0].bytes, 12345, 'planning must not reuse cached scan stats')
  assert.equal(await spaceCleanup.isBusy(), false)
  await writeFile(join(busyProfile, '.plugin-manager', 'run.json'), '{}')
  assert.equal(await spaceCleanup.isBusy(), true)
  await rm(join(busyProfile, '.plugin-manager', 'run.json'))
  await writeFile(join(dshHome, 'dsh-service-restore-journal.json'), '{}')
  assert.equal(await spaceCleanup.isBusy(), true)
  await rm(join(dshHome, 'dsh-service-restore-journal.json'))
  const staging = makeCleanup({ dshHome, tmpDir, activeStaging: new Set([join(dshHome, 'backups', '.restore-plan-x')]) })
  assert.equal(await staging.spaceCleanup.isBusy(), true)

  const controller = new AbortController()
  let calls = 0
  const cancelBudget = {
    signal: controller.signal,
    background: true,
    async step() {
      calls += 1
      if (calls === 5) controller.abort(new Error('scan-cancelled'))
    },
    stat: path => lstat(path),
  }
  await assert.rejects(spaceCleanup.scan(cancelBudget), /scan-cancelled|abort/i)
})

test('measureTree waits for all in-flight stats before surfacing a strict batch failure', async t => {
  const root = await tempDir(t, 'dsh-service-cleanup-batch-failure-')
  for (let i = 0; i < 4; i += 1) await writeFile(join(root, `f${i}`), 'x')
  let active = 0
  const budget = {
    signal: new AbortController().signal,
    async step() {},
    stat(path) {
      active += 1
      const failed = path === join(root, 'f0')
      return new Promise((resolve, reject) => {
        setTimeout(async () => {
          try {
            if (failed) throw new Error('strict-stat-failed')
            resolve(await lstat(path))
          } catch (error) { reject(error) } finally { active -= 1 }
        }, failed ? 2 : 25)
      })
    },
  }
  await assert.rejects(measureTree(root, true, budget), /strict-stat-failed/)
  assert.equal(active, 0, 'all launched stat calls settle before rejection')
})
