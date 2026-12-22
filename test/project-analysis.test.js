import assert from 'node:assert/strict'
import { mkdtemp, rm, realpath, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { createCleanupRoutes, nextScanTime } from '../cleanup-routes.js'
import { createStrictContext } from './strict-context.js'

const makeContext = () => createStrictContext({ services: { llm: undefined }, properties: { effect() {} } })

test('1000 条历史达到 4 MiB 时精简旧目录明细，重启后仍保留全部摘要', async t => {
  const home = await mkdtemp(join(tmpdir(), 'history-limit-'))
  t.after(async () => {
    assert.equal(await realpath(home), home)
    assert.ok(home.startsWith(join(tmpdir(), 'history-limit-')))
    await rm(home, { recursive: true })
  })
  const file = join(home, 'dsh-service-space-history.json')
  const settings = { enabled: false, intervalHours: 24, retentionMode: 'count', retentionValue: 1000 }
  const folders = Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['a'.repeat(194) + i, 1]))
  const history = Array.from({ length: 1000 }, (_, i) => ({ scannedAt: new Date(1700000000000 - i * 60000).toISOString(), bytes: 20, folders, foldersComplete: true }))
  await writeFile(file, JSON.stringify({ version: 1, history, settings }))
  const routes = () => createCleanupRoutes({ ctx: makeContext(), dshHome: home, rpcFailure: e => ({ ok: false, error: e.message }) })
  assert.equal((await routes()['cleanup-settings-save'].handle(settings)).ok, true)
  assert.ok((await stat(file)).size <= 4194304)
  const saved = (await routes()['cleanup-history'].handle()).value.history
  assert.equal(saved.length, 1000)
  assert.equal(saved[0].foldersComplete, true)
  assert.equal(saved.at(-1).foldersComplete, false)
  assert.equal(saved.at(-1).bytes, 20)
})

test('系统空间解读只外发脱敏汇总，并按当前可清理白名单严格过滤推荐 ID', async () => {
  let seenPrompt
  const routes = createCleanupRoutes({
    ctx: makeContext(),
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
    ctx: makeContext(),
    dshHome: home,
    rpcFailure: e => ({ ok: false, error: e.message }),
    listSkillModels: async () => ({ models: [{ provider: 'p', id: 'm' }] }),
    collectLlmText: async (_, { prompt }) => {
      assert.equal(JSON.parse(prompt).totalBytes, 1500)
      return JSON.stringify({ summary: 'first', suggestions: [{ title: 'a', note: '1' }, { title: 'b', note: '2' }] })
    },
    spaceCleanup: {
      scan: async () => scans[round++],
      plan: async () => ({ planId: 'p1', items: [], totalBytes: 0 }),
      commit: async () => ({ results: [], totalFreedBytes: 100 }),
    },
  })

  const routes1 = makeRoutes()
  // 初次为空
  assert.deepEqual((await routes1['cleanup-history'].handle()).value, { latest: null, history: [], estimate: null, nextAt: null, running: null, settings: { enabled: false, intervalHours: 24, retentionMode: 'count', retentionValue: 100 } })
  // 第 1 次手动扫描：保存 latest，暂无历史
  const s1 = (await routes1['cleanup-scan'].handle()).value
  assert.equal(s1.scannedAt, '2026-12-21T01:00:00.000Z')
  assert.deepEqual(s1.history, [])
  assert.ok(s1.estimate.entryBytes > 0)

  // 模拟宿主重启后的新实例：cleanup-history 默认返回最近一次扫描，不调用 scan()
  const routes2 = makeRoutes()
  const loaded = (await routes2['cleanup-history'].handle()).value
  assert.equal(round, 1)
  assert.equal(loaded.latest.scannedAt, '2026-12-21T01:00:00.000Z')
  assert.equal(loaded.latest.system.bytes, 1500)
  assert.equal(loaded.latest.scanId, s1.scanId)
  assert.equal((await routes2['cleanup-scan-version'].handle()).value.scanId, s1.scanId)
  assert.deepEqual(loaded.history, [])

  // 第 2 次手动扫描：先自动把第 1 次归档进 history
  const s2 = (await routes2['cleanup-scan'].handle()).value
  assert.equal(s2.scannedAt, '2026-12-21T02:00:00.000Z')
  assert.equal(s2.history.length, 1)
  assert.equal(s2.history[0].analysis, undefined, 'RPC history omits host-only analysis blob')
  assert.ok(s2.estimate.entryBytes > Buffer.byteLength(JSON.stringify(s2.history[0])) + 1)
  assert.equal(s2.history[0].scannedAt, '2026-12-21T01:00:00.000Z')
  assert.equal(s2.history[0].bytes, 1500)
  assert.equal(s2.history[0].eligibleBytes, 600)
  assert.equal(s2.history[0].categories.store, 600)
  assert.equal(s2.history[0].folders['.pnpm-store'], 600)
  const firstPayload = { scanId: s1.scanId, provider: 'p', model: 'm' }
  assert.equal((await makeRoutes()['cleanup-analyze'].handle(firstPayload)).value.summary, 'first')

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
  assert.equal((await makeRoutes()['cleanup-analyze'].handle(firstPayload)).error, 'stale')
})

test('冷启动并发读取、扫描和清理顺序一致，归档保留临时文件及第 16 个目录', async t => {
  const home = await mkdtemp(join(tmpdir(), 'history-race-'))
  t.after(async () => {
    assert.equal(await realpath(home), home)
    assert.ok(home.startsWith(join(tmpdir(), 'history-race-')))
    await rm(home, { recursive: true })
  })
  const latest = {
    scannedAt: '2026-12-21T01:00:00Z',
    system: { bytes: 16, categories: [{ name: 'temp', bytes: 16, files: 16 }],
      tree: { children: Array.from({ length: 16 }, (_, i) => ({ name: `dir${i}`, bytes: 1 })) } },
    items: [
      { id: 'projcache-all', group: 'cache', available: true, bytes: 10, folder: 'storages' },
      { id: 'projcache-orphans', group: 'residue', available: true, bytes: 3, folder: 'storages' },
      { id: '/SECRET', group: 'cache', available: true, bytes: 1, folder: 'x' },
      { id: 'startup-logs', group: 'SECRET', available: true, bytes: 7, folder: 'logs' },
    ],
  }
  await writeFile(join(home, 'dsh-service-space-history.json'), JSON.stringify({ version: 1, latest, history: [] }))
  let count = 1, prompt, scans = 0
  const create = () => createCleanupRoutes({
    ctx: makeContext(), dshHome: home, rpcFailure: e => ({ ok: false, error: e.message }),
    listSkillModels: async () => ({ models: [{ provider: 'p', id: 'm' }] }),
    collectLlmText: async (_, opts) => {
      prompt = opts.prompt
      return JSON.stringify({ summary: 'ok', suggestions: Array.from({ length: count }, (_, i) => ({ title: String(i), note: 'ok' })), recommendedIds: ['/SECRET', 'startup-logs'] })
    },
    spaceCleanup: {
      scan: async () => { scans++; return { ...latest, scannedAt: '2026-12-21T02:00:00Z', items: latest.items.slice(0, 2) } },
      commit: async () => { assert.equal(scans, 1); return { results: [] } },
    },
  })
  const routes = create()
  const read = routes['cleanup-history'].handle
  const [first, second] = await Promise.all([read(), read()])
  assert.equal(first.value.latest.eligibleBytes, 10)
  assert.deepEqual(second, first)
  const analyze = () => routes['cleanup-analyze'].handle({ provider: 'p', model: 'm', scanId: first.value.latest.scanId })
  assert.equal((await analyze()).error, 'format')
  count = 5
  const result = await analyze()
  assert.equal(result.value.suggestions.length, 4)
  assert.deepEqual(result.value.recommendedIds, [])
  assert.doesNotMatch(prompt, /SECRET|startup-logs/)
  assert.deepEqual(JSON.parse(prompt).cleanableItems.map(item => item.id), ['projcache-all', 'projcache-orphans'])
  assert.deepEqual(JSON.parse(prompt).categories, latest.system.categories)
  const scan = routes['cleanup-scan'].handle
  const [a, b, commit] = await Promise.all([scan(), scan(), routes['cleanup-commit'].handle({ planId: 'p' })])
  assert.equal(commit.ok, true)
  assert.equal(a.value.eligibleBytes, 10)
  assert.equal(a.value.scanId, b.value.scanId)
  const saved = (await create()['cleanup-history'].handle()).value
  assert.equal(saved.latest, null)
  assert.equal(saved.history.length, 2)
  assert.equal(saved.history[1].categories.temp, 16)
  assert.equal(saved.history[1].folders.dir15, 1)
  assert.equal(saved.history[1].foldersComplete, true)
})

test('定时扫描默认关闭，严格校验、重启恢复、间隔调度、历史保留及销毁', async t => {
  const now = Date.parse('2026-12-22T00:00:00Z')
  t.mock.timers.enable({ apis: ['Date'], now })
  const home = await mkdtemp(join(tmpdir(), 'scan-settings-'))
  t.after(async () => {
    assert.equal(await realpath(home), home)
    assert.ok(home.startsWith(join(tmpdir(), 'scan-settings-')))
    await rm(home, { recursive: true })
  })
  const timers = new Set()
  let scans = 0, dispose, busy = true, installing = true
  const start = () => createCleanupRoutes({
    ctx: createStrictContext({
      services: { timer: { timeout(callback, delay) {
        const task = { callback, delay }
        timers.add(task)
        return () => timers.delete(task)
      } } },
      properties: { effect(fn) { dispose = fn() } },
    }),
    dshHome: home, rpcFailure: e => ({ ok: false, error: e.message }),
    hostBusy: () => busy,
    spaceCleanup: { isBusy: async () => installing, async scan(budget) {
      assert.equal(budget.background, true)
      const age = [72, 12, 6, 2][scans++]
      return { scannedAt: new Date(Date.now() - age * 3600000).toISOString(), system: { bytes: scans, categories: [] }, items: [] }
    } },
  })
  const routes = start()
  const save = routes['cleanup-settings-save'].handle
  const settings = (await routes['cleanup-history'].handle()).value.settings
  assert.equal(timers.size, 0)
  for (const patch of [{ enabled: 1 }, { intervalHours: 0 }, { retentionMode: 'week' }, { retentionValue: 1001 }, { retentionValue: 1.5 }, { retentionMode: 'days', retentionValue: 366 }]) {
    assert.equal((await save({ ...settings, ...patch })).error, 'bad-payload')
  }
  for (const intervalMinutes of [14, 43201, '45', 15.1]) assert.equal((await save({ ...settings, intervalMinutes })).error, 'bad-payload')
  const on = { ...settings, enabled: true, intervalHours: 6, retentionValue: 1000, startAt: now + 2 * 3600000 }
  assert.equal((await save(on)).ok, true)
  assert.equal(scans, 0)
  const [old] = timers
  assert.equal(old.delay, 2 * 3600000)
  t.mock.timers.tick(old.delay + 1234)
  await old.callback()
  assert.equal(scans, 0)
  busy = false
  for (const expected of [0, 1]) {
    const [retry] = timers
    assert.equal(retry.delay, 60000)
    t.mock.timers.tick(retry.delay)
    await retry.callback()
    assert.equal(scans, expected)
    installing = false
  }
  assert.equal([...timers][0].delay, 6 * 3600000 - 1234 - 120000)
  assert.equal(scans, 1)
  assert.equal(timers.size, 1)
  dispose()
  assert.equal(timers.size, 0)
  const restored = start()
  const read = restored['cleanup-history'].handle
  assert.deepEqual((await read()).value.settings, on)
  assert.equal(timers.size, 1)
  await old.callback()
  assert.equal(scans, 1)
  for (let i = 0; i < 3; i++) {
    const [task] = timers
    t.mock.timers.tick(task.delay)
    await task.callback()
  }
  assert.equal((await read()).value.history.length, 3)
  const update = restored['cleanup-settings-save'].handle
  const days = await update({ ...on, retentionMode: 'days', retentionValue: 1 })
  assert.deepEqual(days.value.history.map(entry => entry.bytes), [3, 2])
  const [last] = timers
  const off = await update({ ...settings, retentionValue: 1 })
  assert.deepEqual(off.value.history.map(entry => entry.bytes), [3])
  assert.equal(timers.size, 0)
  await last.callback()
  assert.equal(scans, 4)
  dispose()
  const final = (await start()['cleanup-history'].handle()).value
  assert.equal(final.latest.system.bytes, 4)
  assert.equal(final.history.length, 1)
  assert.equal(timers.size, 0)
  dispose()
})

test('固定起点：重启跳过错过的计划，45 分钟间隔不累积耗时', () => {
  const startAt = Date.parse('2026-12-22T08:00:00+08:00')
  const settings = { startAt, intervalHours: 0.75 }
  assert.equal(nextScanTime(settings, startAt - 1), startAt)
  assert.equal(nextScanTime(settings, startAt + 47 * 60000), startAt + 90 * 60000)
})

test('扫描期间保存设置不阻塞，全失败提交保留快照，首次漏扫仍返回只读结果且不污染基线', async t => {
  const home = await mkdtemp(join(tmpdir(), 'cleanup-fixes-'))
  t.after(async () => {
    assert.equal(await realpath(home), home)
    assert.ok(home.startsWith(join(tmpdir(), 'cleanup-fixes-')))
    await rm(home, { recursive: true })
  })
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let mode = 'partial'
  let commitResults = [{ id: 'modelsdev-cache', ok: false, freedBytes: 0, count: 0, error: 'item-changed' }]
  const routes = createCleanupRoutes({
    ctx: makeContext(),
    dshHome: home,
    rpcFailure: e => ({ ok: false, error: e.message }),
    spaceCleanup: {
      async scan() {
        if (mode === 'wait') {
          entered.resolve()
          await release.promise
        }
        return {
          scannedAt: mode === 'partial' ? '2026-12-22T01:00:00.000Z' : '2026-12-22T02:00:00.000Z',
          items: [{ id: 'modelsdev-cache', group: 'residue', kind: 'files', bytes: 512, count: 1, folder: 'dsh-service-modelsdev.json', available: true }],
          warnings: [],
          system: { name: 'DSH', bytes: 1000, allocated: 1000, files: 2, dirs: 1, incomplete: mode === 'partial', categories: [], tree: { name: 'DSH', bytes: 1000, children: [] } },
        }
      },
      async commit() { return { results: commitResults, totalFreedBytes: 0 } },
    },
  })
  // 1) 无已有完整快照时，首次漏扫仍返回只读结果供清理，但不持久化为 store.latest
  const firstPartial = await routes['cleanup-scan'].handle()
  assert.equal(firstPartial.ok, true)
  assert.equal(firstPartial.value.system.incomplete, true)
  assert.equal(firstPartial.value.eligibleBytes, 512)
  assert.equal((await routes['cleanup-history'].handle()).value.latest, null)

  // 2) 慢扫描进行中，保存设置立即完成不被阻塞
  mode = 'wait'
  const slowScan = routes['cleanup-scan'].handle()
  await entered.promise
  const savedSettings = await routes['cleanup-settings-save'].handle({ enabled: false, intervalMinutes: 60, retentionMode: 'count', retentionValue: 50 })
  assert.equal(savedSettings.ok, true)
  assert.equal(savedSettings.value.settings.retentionValue, 50)
  release.resolve()
  const completed = await slowScan
  assert.equal(completed.ok, true)
  assert.equal((await routes['cleanup-history'].handle()).value.latest.scanId, completed.value.scanId)

  // 3) 全部条目失败的 commit 不清空/不归档 store.latest
  const failedCommit = await routes['cleanup-commit'].handle({ planId: 'p1' })
  assert.equal(failedCommit.ok, true)
  assert.equal((await routes['cleanup-history'].handle()).value.latest.scanId, completed.value.scanId)
  assert.deepEqual((await routes['cleanup-history'].handle()).value.history, [])

  // 4) 部分成功则正常归档并清空 latest
  commitResults = [{ id: 'modelsdev-cache', ok: true, freedBytes: 512, count: 1 }]
  const okCommit = await routes['cleanup-commit'].handle({ planId: 'p2' })
  assert.equal(okCommit.ok, true)
  const after = (await routes['cleanup-history'].handle()).value
  assert.equal(after.latest, null)
  assert.equal(after.history.length, 1)
})
