import assert from 'node:assert/strict'
import { mkdtemp, rm, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { createCleanupRoutes } from '../cleanup-routes.js'

test('项目空间解读只发送宿主聚合统计，不接受浏览器提供的文件、路径或类别', async () => {
  let project = {
    id: 'job',
    name: 'SECRET',
    categories: [
      { name: 'build', bytes: 700, files: 2, path: 'SECRET' },
      { name: 'SECRET', bytes: 300, files: 1 },
    ],
    types: [
      { name: '.js', bytes: 500, files: 2 },
      { name: '../evil', bytes: 100, files: 1 },
    ],
  }
  let calls = 0
  const routes = createCleanupRoutes({
    ctx: { get() {}, effect() {} }, rpcFailure: e => ({ ok: false, error: e.message }),
    getProject: () => project, listSkillModels: async () => ({ models: [{ provider: 'p', id: 'm' }] }),
    collectLlmText: async (_, { prompt }) => {
      calls++
      assert.deepEqual(JSON.parse(prompt), {
        categories: [{ name: 'build', bytes: 700, files: 2 }],
        topTypes: [{ name: '.js', bytes: 500, files: 2 }],
      })
      assert.doesNotMatch(prompt, /SECRET|evil/)
      return JSON.stringify({
        summary: '构建产物占比最高。',
        findings: [{ index: 0, note: 'inspect', path: 'SECRET', bytes: 800, id: 'skin-backup' }, { index: 9, note: 'bad' }],
      })
    },
  })
  const run = routes['cleanup-analyze'].handle
  const args = { project: true, provider: 'p', model: 'm', scanId: 'job', path: 'SECRET', categories: ['SECRET'] }
  assert.equal((await run({ ...args, scanId: 'stale' })).error, 'stale')
  assert.equal((await run({ ...args, project: false })).error, 'stale')
  const result = await run(args)
  assert.deepEqual(result.value, {
    summary: '构建产物占比最高。',
    suggestions: [{ name: 'build', files: 2, bytes: 700, note: 'inspect' }],
  })
  assert.equal((await routes['cleanup-analysis-status'].handle(args)).value.phase, 'complete')
  project = null
  assert.equal((await run(args)).error, 'stale')
  assert.equal(calls, 1)
})

test('系统空间解读只外发脱敏汇总，并按当前可清理白名单严格过滤推荐 ID', async () => {
  let seenPrompt
  const routes = createCleanupRoutes({
    ctx: { get() {}, effect() {} },
    rpcFailure: e => ({ ok: false, error: e.message }),
    listSkillModels: async () => ({ models: [{ provider: 'p', id: 'm' }] }),
    spaceCleanup: {
      scan: async () => ({
        items: [
          { id: 'pnpm-store-prune', group: 'store', bytes: 600, count: 10, available: true, detail: { displayPath: '/SECRET/path' } },
          { id: 'projcache-all', group: 'cache', bytes: 300, count: 5, available: false },
          { id: 'tmp-repo-copies', group: 'tmp', bytes: 999, count: 1, available: false },
        ],
        system: {
          bytes: 1000, allocated: 1200,
          disk: { total: 5000, free: 2500, available: 2000 },
          categories: [{ name: 'store', bytes: 600, files: 10 }, { name: 'SECRET_CAT', bytes: 400, files: 1 }],
          types: [{ name: '.json', bytes: 400, files: 5 }, { name: 'SECRET.bad', bytes: 100, files: 1 }],
        },
      }),
    },
    collectLlmText: async (_, { prompt }) => {
      seenPrompt = prompt
      return JSON.stringify({
        summary: '插件安装缓存占 60%，可优先清理。',
        suggestions: [
          { title: '清理安装缓存', level: 'review', note: '可释放约 600 B。' },
          { title: '非法等级降级', level: 'hack', note: '应规范为 review。' },
          { title: '', note: '缺标题应忽略' },
        ],
        recommendedIds: ['pnpm-store-prune', 'projcache-all', 'tmp-repo-copies', 'skin-backup', '../etc/passwd'],
      })
    },
  })
  const { scanId } = (await routes['cleanup-scan'].handle()).value
  const res = await routes['cleanup-analyze'].handle({ scanId, provider: 'p', model: 'm' })
  assert.equal(res.ok, true)
  assert.doesNotMatch(seenPrompt, /SECRET|tmp-repo-copies|projcache-all/)
  assert.deepEqual(res.value, {
    summary: '插件安装缓存占 60%，可优先清理。',
    suggestions: [
      { title: '清理安装缓存', level: 'review', note: '可释放约 600 B。' },
      { title: '非法等级降级', level: 'review', note: '应规范为 review。' },
    ],
    recommendedIds: ['pnpm-store-prune'],
  })
})

test('扫描历史持久化：重启后默认读取最近记录，手动扫描前自动归档上一次，提交清理归档清理前基准', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'space-history-'))
  t.after(async () => {
    assert.equal(await realpath(home), home)
    assert.ok(home.startsWith(join(tmpdir(), 'space-history-')))
    await rm(home, { recursive: true })
  })
  let round = 0
  const scans = [
    {
      scannedAt: '2026-12-21T01:00:00.000Z',
      warnings: [],
      items: [{ id: 'pnpm-store-prune', group: 'store', kind: 'pnpm-prune', bytes: 600, count: 10, folder: '.pnpm-store', available: true }],
      system: {
        name: 'DSH', bytes: 1500, allocated: 1600, files: 100, dirs: 20,
        disk: { total: 5000, free: 2500, available: 2000 },
        categories: [{ name: 'store', bytes: 600, files: 10 }, { name: 'sessions', bytes: 900, files: 90 }],
        tree: { name: 'DSH', bytes: 1500, children: [{ name: '.pnpm-store', bytes: 600 }, { name: 'sessions', bytes: 900 }] },
      },
    },
    {
      scannedAt: '2026-12-21T02:00:00.000Z',
      warnings: [],
      items: [{ id: 'pnpm-store-prune', group: 'store', kind: 'pnpm-prune', bytes: 100, count: 2, folder: '.pnpm-store', available: true }],
      system: {
        name: 'DSH', bytes: 1100, allocated: 1200, files: 95, dirs: 20,
        disk: { total: 5000, free: 2900, available: 2400 },
        categories: [{ name: 'store', bytes: 100, files: 2 }, { name: 'sessions', bytes: 1000, files: 93 }],
        tree: { name: 'DSH', bytes: 1100, children: [{ name: '.pnpm-store', bytes: 100 }, { name: 'sessions', bytes: 1000 }] },
      },
    },
    {
      scannedAt: '2026-12-21T03:00:00.000Z',
      warnings: [],
      items: [],
      system: {
        name: 'DSH', bytes: 1000, allocated: 1100, files: 93, dirs: 20,
        disk: { total: 5000, free: 3000, available: 2500 },
        categories: [{ name: 'sessions', bytes: 1000, files: 93 }],
        tree: { name: 'DSH', bytes: 1000, children: [{ name: 'sessions', bytes: 1000 }] },
      },
    },
  ]
  const makeRoutes = () => createCleanupRoutes({
    ctx: { get() {}, effect() {} },
    dshHome: home,
    rpcFailure: e => ({ ok: false, error: e.message }),
    listSkillModels: async () => ({ models: [] }),
    collectLlmText: async () => '{}',
    spaceCleanup: {
      scan: async () => scans[round++],
      plan: async () => ({ planId: 'p1', items: [], totalBytes: 0 }),
      commit: async () => ({ results: [], totalFreedBytes: 100 }),
    },
  })

  const routes1 = makeRoutes()
  // 初次为空
  assert.deepEqual((await routes1['cleanup-history'].handle()).value, { latest: null, history: [] })
  // 第 1 次手动扫描：保存 latest，暂无历史
  const s1 = (await routes1['cleanup-scan'].handle()).value
  assert.equal(s1.scannedAt, '2026-12-21T01:00:00.000Z')
  assert.deepEqual(s1.history, [])

  // 模拟宿主重启后的新实例：cleanup-history 默认返回最近一次扫描，不调用 scan()
  const routes2 = makeRoutes()
  const loaded = (await routes2['cleanup-history'].handle()).value
  assert.equal(round, 1)
  assert.equal(loaded.latest.scannedAt, '2026-12-21T01:00:00.000Z')
  assert.equal(loaded.latest.system.bytes, 1500)
  assert.ok(loaded.latest.scanId)
  assert.deepEqual(loaded.history, [])

  // 第 2 次手动扫描：先自动把第 1 次归档进 history
  const s2 = (await routes2['cleanup-scan'].handle()).value
  assert.equal(s2.scannedAt, '2026-12-21T02:00:00.000Z')
  assert.equal(s2.history.length, 1)
  assert.equal(s2.history[0].scannedAt, '2026-12-21T01:00:00.000Z')
  assert.equal(s2.history[0].bytes, 1500)
  assert.equal(s2.history[0].eligibleBytes, 600)
  assert.equal(s2.history[0].categories.store, 600)
  assert.equal(s2.history[0].folders['.pnpm-store'], 600)

  // 提交清理后：将清理前（第 2 次）自动归档进 history，清空 latest 避免重进展示旧清理项
  await routes2['cleanup-commit'].handle({ planId: 'p1' })
  const routes3 = makeRoutes()
  const afterCommit = (await routes3['cleanup-history'].handle()).value
  assert.equal(afterCommit.latest, null)
  assert.equal(afterCommit.history.length, 2)
  assert.equal(afterCommit.history[0].scannedAt, '2026-12-21T02:00:00.000Z')
  assert.equal(afterCommit.history[1].scannedAt, '2026-12-21T01:00:00.000Z')

  // 第 3 次手动扫描：返回最近 2 条历史供对比
  const s3 = (await routes3['cleanup-scan'].handle()).value
  assert.equal(s3.history.length, 2)
  assert.equal(s3.history[0].bytes, 1100)
  assert.equal(s3.history[1].bytes, 1500)
})
