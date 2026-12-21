import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { createRenderer } from './client-renderer.js'

// 与真实宿主 createRpcDispatcher 的 strict envelope 同形。
const rpcError = (message) => ({ ok: false, error: { code: 'internal', message, details: {} } })

const scanValue = () => ({
  scannedAt: '2026-12-21T04:00:00.000Z',
  warnings: [{ code: 'profile-busy', profile: 'web' }],
  items: [
    { id: 'restore-plan-orphans', group: 'residue', kind: 'files', bytes: 62 * 1024 * 1024, count: 1200, detail: { displayPath: '~/.dsh/backups', directories: 1, oldestAgeHours: 2880 }, available: true },
    { id: 'pnpm-store-prune', group: 'store', kind: 'pnpm-prune', bytes: 654 * 1024 * 1024, count: 17146, detail: { displayPath: '~/.dsh/.pnpm-store/v11', orphanBytes: 654 * 1024 * 1024, referencedBytes: 45 * 1024 * 1024, tmpBytes: 20 * 1024 * 1024, profiles: 'web' }, available: true },
    { id: 'projcache-all', group: 'cache', kind: 'files', bytes: 32 * 1024 * 1024, count: 1370, detail: { displayPath: '~/.dsh/storages/session_projcache/sessions', total: 1370, live: 491 }, available: false, unavailableReason: 'active-work' },
  ],
})

function createCleanupRenderer(overrides = {}) {
  const calls = []
  // 渲染器替身的 rpc.call 形参是 (channel, endpoint, payload)。
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    calls.push([endpoint, payload])
    if (endpoint === 'health') return { ok: true, value: {} }
    if (endpoint === 'cleanup-scan') return { ok: true, value: overrides.scan ?? scanValue() }
    if (endpoint === 'cleanup-models') return { ok: true, value: { models: [{ provider: 'p', id: 'm', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } }] } }
    if (endpoint === 'cleanup-analyze') return rpcError('budget')
    if (endpoint === 'cleanup-analysis-status') return { ok: true, value: { ended: 1, seconds: 8, reasoning: 600, chars: 0, budget: 16384, finish: 'max-tokens' } }
    if (endpoint === 'cleanup-plan') {
      if (overrides.planError !== undefined) return rpcError(overrides.planError)
      return { ok: true, value: { planId: 'plan-1', expiresAt: '2026-12-21T04:05:00.000Z', totalBytes: payload.ids.length * 1024, items: payload.ids.map((id) => ({ id, group: 'residue', kind: 'files', bytes: 1024, count: 1, consequence: 'cleanup.consequence.' + id })) } }
    }
    if (endpoint === 'cleanup-commit') {
      if (overrides.commitError !== undefined) return rpcError(overrides.commitError)
      return { ok: true, value: { totalFreedBytes: 1024, results: [{ id: 'restore-plan-orphans', ok: true, freedBytes: 1024, count: 1 }, { id: 'pnpm-store-prune', ok: false, freedBytes: 0, count: 0, error: 'plugin-operation-running' }] } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { featureSettings: { modelUsage: false, quotaLookup: false, backupMaintenance: false, taskNotifications: false, healthDiagnostics: false, sessionManager: false, skillManager: false, subagentRoute: false } })
  return { renderer, calls }
}

async function openCleanupPage(renderer, refresh = true) {
  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('空间清理').props.onClick()
  await renderer.flush()
  if (refresh) {
    await renderer.findButton('手动刷新').props.onClick()
    await renderer.flush()
  }
}

test('空间清理词典：zh/en 键集合与占位符一致，宿主会返回的 id 都有标签/提示/后果', async () => {
  const source = await readFile(new URL('../src/client/space-cleanup.js', import.meta.url), 'utf8')
  const context = vm.createContext({})
  vm.runInContext(source + '\nthis.dict = SPACE_CLEANUP_I18N', context)
  const { zh, en } = context.dict
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  const placeholders = (text) => [...String(text).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
  for (const key of Object.keys(zh)) assert.deepEqual(placeholders(en[key]), placeholders(zh[key]), key)
  for (const id of ['restore-plan-orphans', 'projcache-orphans', 'modelsdev-cache', 'dsh-cache', 'startup-logs', 'plugin-manager-logs', 'pnpm-store-prune', 'projcache-all', 'market-catalog-served', 'market-discovery-legacy', 'market-logs', 'tmp-repo-copies', 'tmp-script-residue']) {
    for (const prefix of ['cleanup.item.', 'cleanup.hint.', 'cleanup.consequence.']) assert.equal(typeof zh[prefix + id], 'string', prefix + id)
  }
  for (const group of ['residue', 'store', 'cache', 'thirdparty', 'tmp']) assert.equal(typeof zh['cleanup.group.' + group], 'string')
  assert.equal(zh['tabs.cleanup'], '空间清理')
  assert.equal(en['tabs.cleanup'], 'Space cleanup')
})

test('空间清理：维护子标签不受功能门控；首扫只读；全部默认未勾选；预览按钮在无勾选时禁用', async () => {
  const { renderer, calls } = createCleanupRenderer()
  await openCleanupPage(renderer, false)
  assert.equal(calls.some(([endpoint]) => endpoint === 'cleanup-scan'), false)
  assert.match(renderer.text('settings.section'), /统一统计.*只有带复选框的项目可以清理/)
  await renderer.findButton('手动刷新').props.onClick()
  await renderer.flush()
  assert.equal(calls.filter(([endpoint]) => endpoint === 'cleanup-scan').length, 1)
  assert.equal(calls.some(([endpoint]) => endpoint === 'cleanup-plan' || endpoint === 'cleanup-commit'), false, 'nothing is planned or committed automatically')
  const text = renderer.text('settings.section')
  assert.match(text, /检查备份时解压的临时文件/)
  assert.match(text, /插件历史安装缓存/)
  assert.match(text, /不会卸载插件或更改设置.*可能需要联网重新下载部分文件/)
  assert.match(text, /62 MB/, 'bytes are human-readable')
  assert.match(text, /可清理缓存 654 MB · 临时文件 20 MB · 正在使用 45 MB（保留，不计入清理量）/)
  assert.match(text, /使用此缓存的环境：web/)
  assert.match(text, /“web”环境正在安装或更新插件/)
  assert.match(text, /扫描于/)
  const checks = renderer.findAllByTestIdPrefix('cleanup-check-')
  assert.equal(checks.length, 3)
  assert.ok(checks.every((check) => check.props.checked === false), 'no item is pre-selected')
  assert.equal(renderer.findByTestId('cleanup-preview').props.disabled, true)
  // 不可用条目：复选框禁用 + 原因可见。
  const unavailable = renderer.findByTestId('cleanup-check-projcache-all')
  assert.equal(unavailable.props.disabled, true)
  assert.match(renderer.text('settings.section'), /请等任务结束后重新扫描/)
  renderer.disposeFactory()
})

test('系统仪表盘：排除重复、不可用和目录外容量，选择联动不触发扫描', async () => {
  const system = { name: 'DSH', files: 12345, dirs: 2300, bytes: 1000, allocated: 1024, skipped: 0, duplicates: 0,
    disk: { total: 10000, free: 4000, available: 3500 },
    categories: [{ name: 'other', bytes: 1000, files: 12345, folders: [{ name: 'storages', bytes: 1000 }] }],
    tree: { name: 'DSH', bytes: 1000, children: [{ name: 'storages', bytes: 1000, children: [] }] }, types: [], largest: [] }
  const item = (id, bytes, folder, available = true) => ({ id, bytes, folder, available, group: 'cache', count: 1 })
  const items = [item('projcache-all', 400, 'storages'), item('projcache-orphans', 100, 'storages'), item('startup-logs', 50, 'logs', false), item('market-logs', 15, 'profiles')]
  const analysis = { items: [{ ...item('ssh-history:30', 900, null), group: 'extra' }], count: 1, cached: 1, evidence: [], unknown: [] }
  const plugins = { rows: [{ name: 'dshmarket', cleanupIds: ['market-logs'], installs: [], dataBytes: 23, installBytes: 47, cacheBytes: 0, logBytes: 15 },
    { name: 'heavy', cleanupIds: [], installs: [], dataBytes: 850, installBytes: 35, cacheBytes: 0, logBytes: 0 }] }
  const { renderer, calls } = createCleanupRenderer({ scan: { items, system, analysis, plugins } })
  await openCleanupPage(renderer)
  assert.ok(renderer.findByTestId('cleanup-filesystem'))
  assert.ok(renderer.findByTestId('cleanup-plugin-ranking'))
  const first = () => renderer.findAllByTestIdPrefix('cleanup-ranked-')[0].props['data-testid']
  assert.equal(first(), 'cleanup-ranked-heavy')
  renderer.findByTestId('cleanup-rank-sort').props.onChange({ target: { value: 'byEligible' } })
  renderer.findByTestId('project-category-other').props.onClick()
  await renderer.flush()
  assert.equal(first(), 'cleanup-ranked-dshmarket')
  assert.match(renderer.text(), /可清理空间分布.*415 B/)
  assert.equal(renderer.findByTestId('system-after').children[0], '1000 B')
  for (const id of ['projcache-all', 'projcache-orphans', 'ssh-history:30']) renderer.findByTestId('cleanup-check-' + id).props.onChange()
  await renderer.flush()
  assert.equal(renderer.findByTestId('system-selected').children[0], '400 B')
  assert.equal(renderer.findByTestId('system-after').children[0], '600 B')
  assert.ok(renderer.findByTestId('project-category-detail'))
  assert.equal(calls.filter(([key]) => key === 'cleanup-scan').length, 1)
  assert.ok(!calls.some(([key]) => key === 'cleanup-analyze' || key === 'project-start'))
  renderer.disposeFactory()
})

test('空间清理：勾选 → 预览（cleanup-plan 只传 id）→ 确认弹层列出后果 → 提交（cleanup-commit 只传 planId）→ 结果与复扫', async () => {
  const { renderer, calls } = createCleanupRenderer()
  await openCleanupPage(renderer)
  renderer.findByTestId('cleanup-check-restore-plan-orphans').props.onChange()
  renderer.findByTestId('cleanup-check-pnpm-store-prune').props.onChange()
  await renderer.flush()
  assert.match(renderer.findByTestId('cleanup-selected').children[0], /已选 2 项/)
  assert.equal(renderer.findByTestId('cleanup-preview').props.disabled, false)
  await renderer.findByTestId('cleanup-preview').props.onClick()
  await renderer.flush()
  const planCall = calls.find(([endpoint]) => endpoint === 'cleanup-plan')
  assert.deepEqual(planCall[1], { ids: ['restore-plan-orphans', 'pnpm-store-prune'] }, 'the browser sends only host-issued ids')
  const modal = renderer.findByTestId('cleanup-confirm-modal')
  assert.ok(modal)
  assert.match(renderer.text('settings.section'), /将清理以下 2 项/)
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-plan-').length, 2)
  assert.match(renderer.text('settings.section'), /如果需要离线重装或回退版本，建议取消并保留缓存/)
  assert.equal(calls.some(([endpoint]) => endpoint === 'cleanup-commit'), false, 'commit waits for the explicit confirmation')
  await renderer.findByTestId('cleanup-confirm').props.onClick()
  await renderer.flush()
  const commitCall = calls.find(([endpoint]) => endpoint === 'cleanup-commit')
  assert.deepEqual(commitCall[1], { planId: 'plan-1' })
  assert.equal(calls.filter(([endpoint]) => endpoint === 'cleanup-scan').length, 1, 'no automatic scan after commit')
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-check-').length, 0)
  const result = renderer.findByTestId('cleanup-result')
  assert.ok(result)
  assert.match(renderer.text('settings.section'), /共释放 1 KB/)
  assert.match(renderer.text('settings.section'), /已清理约 1 KB · 检查备份时解压的临时文件/)
  assert.match(renderer.text('settings.section'), /未完成：插件安装进行中，请稍后再试。/)
  assert.match(renderer.text('settings.section'), /部分项目未完成/)
  await renderer.findButton('手动刷新').props.onClick()
  await renderer.flush()
  assert.equal(calls.filter(([endpoint]) => endpoint === 'cleanup-scan').length, 2)
  assert.equal(renderer.findByTestId('cleanup-preview').props.disabled, true)
  renderer.disposeFactory()
})

test('空间清理：计划与提交的失败码经词典渲染；弹层可取消', async () => {
  const planned = createCleanupRenderer({ planError: 'active-work' })
  await openCleanupPage(planned.renderer)
  planned.renderer.findByTestId('cleanup-check-restore-plan-orphans').props.onChange()
  await planned.renderer.flush()
  await planned.renderer.findByTestId('cleanup-preview').props.onClick()
  await planned.renderer.flush()
  assert.match(planned.renderer.findByTestId('cleanup-error').children[0], /请等正在运行的任务结束后再清理/)
  assert.equal(planned.calls.some(([endpoint]) => endpoint === 'cleanup-commit'), false)
  planned.renderer.disposeFactory()

  const cancelled = createCleanupRenderer()
  await openCleanupPage(cancelled.renderer)
  cancelled.renderer.findByTestId('cleanup-check-restore-plan-orphans').props.onChange()
  await cancelled.renderer.flush()
  await cancelled.renderer.findByTestId('cleanup-preview').props.onClick()
  await cancelled.renderer.flush()
  await cancelled.renderer.findByTestId('cleanup-cancel').props.onClick()
  await cancelled.renderer.flush()
  assert.equal(cancelled.renderer.findAllByTestIdPrefix('cleanup-confirm-modal').length, 0)
  assert.equal(cancelled.calls.some(([endpoint]) => endpoint === 'cleanup-commit'), false)
  cancelled.renderer.disposeFactory()

  const failed = createCleanupRenderer({ commitError: 'cleanup-plan-expired' })
  await openCleanupPage(failed.renderer)
  failed.renderer.findByTestId('cleanup-check-restore-plan-orphans').props.onChange()
  await failed.renderer.flush()
  await failed.renderer.findByTestId('cleanup-preview').props.onClick()
  await failed.renderer.flush()
  await failed.renderer.findByTestId('cleanup-confirm').props.onClick()
  await failed.renderer.flush()
  assert.match(failed.renderer.findByTestId('cleanup-error').children[0], /预览已过期/)
  failed.renderer.disposeFactory()
})

test('plugin inventory displays unknown storage without exposing a delete action or duplicating cache choices', async () => {
  const item = { id: 'market-logs', group: 'thirdparty', kind: 'files', bytes: 300, count: 2, available: true }
  const base = { installs: [{ profile: 'web', source: 'package', bytes: 10 }], installBytes: 10, dataBytes: null, cacheBytes: 0, logBytes: 0, cleanupIds: [] }
  const plugins = { rows: [{ ...base, name: 'future' }, { ...base, name: 'dshmarket', cleanupIds: ['market-logs'], logBytes: 300 }] }
  const { renderer } = createCleanupRenderer({ scan: { items: [item], plugins } })
  await openCleanupPage(renderer)
  assert.match(renderer.text(), /插件空间占用（2）.*dshmarket.*可选清理 300 B.*其他插件占用（1）.*future.*未确认.*未统计/)
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-check-').length, 1)
  renderer.findByTestId('cleanup-check-market-logs').props.onChange()
  await renderer.flush()
  assert.equal(renderer.findByTestId('cleanup-preview').props.disabled, false)
  renderer.disposeFactory()
})

test('optional analysis loads lazily and failure leaves manual selections intact', async () => {
  const { renderer, calls } = createCleanupRenderer({ scan: { ...scanValue(), scanId: 's', plugins: { rows: [{ name: 'p', installs: [], cleanupIds: [], dataBytes: 8 }] } } })
  await openCleanupPage(renderer)
  assert.ok(renderer.findByTestId('cleanup-risk-chart'))
  assert.ok(!calls.some(([e]) => e === 'cleanup-models' || e === 'cleanup-analyze'))
  renderer.findByTestId('cleanup-check-restore-plan-orphans').props.onChange()
  renderer.findByTestId('cleanup-ai').props.onToggle({ currentTarget: { open: true } })
  await renderer.flush()
  renderer.findByTestId('cleanup-ai-model').props.onChange({ target: { value: '0' } })
  await renderer.flush()
  assert.ok(!calls.some(([e]) => e === 'cleanup-analyze'))
  renderer.findByTestId('cleanup-ai-effort').props.onChange({ target: { value: 'low' } })
  await renderer.flush()
  await renderer.findButton('开始分析').props.onClick()
  await renderer.flush()
  assert.equal(calls.find(([e]) => e === 'cleanup-analyze')[1].reasoningEffort, 'low')
  assert.match(renderer.text(), /已达到输出上限.*分析日志.*600.*max-tokens/)
  assert.equal(renderer.findButton('重新分析').props.disabled, false)
  assert.equal(renderer.findByTestId('cleanup-preview').props.disabled, false)
  renderer.disposeFactory()
})

test('cached extras count only one retention tier and reset its selection when days change', async () => {
  const items = [30, 60].map(days => ({ id: 'ssh-history:' + days, bytes: days === 30 ? 500 : 100, count: 2, detail: { retentionDays: days, files: ['a.json', 'a.log'] } }))
  const analysis = { items, count: 1, cached: 1, evidence: [], unknown: [] }
  const { renderer, calls } = createCleanupRenderer({ scan: { scanId: 'current', items: [], analysis } })
  await openCleanupPage(renderer)
  assert.match(renderer.text(), /新增可选清理.*500 B/)
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-check-').length, 1)
  renderer.findByTestId('cleanup-check-ssh-history:30').props.onChange()
  await renderer.flush()
  renderer.findByTestId('cleanup-ssh-days').props.onChange({ target: { value: '60' } })
  await renderer.flush()
  assert.equal(renderer.findByTestId('cleanup-preview').props.disabled, true)
  renderer.findByTestId('cleanup-check-ssh-history:60').props.onChange()
  await renderer.flush()
  await renderer.findByTestId('cleanup-preview').props.onClick()
  await renderer.flush()
  const payload = calls.find(([e]) => e === 'cleanup-plan')[1]
  assert.equal(payload.scanId, 'current')
  assert.deepEqual([...payload.ids], ['ssh-history:60'])
  assert.ok(!calls.some(([e]) => e === 'cleanup-analyze'))
  renderer.disposeFactory()
})

test('空间清理：英文界面与空结果', async () => {
  const { renderer } = createCleanupRenderer()
  await renderer.load()
  renderer.setLocale('en')
  await renderer.flush()
  await renderer.findButton('Maintenance').props.onClick()
  await renderer.flush()
  await renderer.findButton('Space cleanup').props.onClick()
  await renderer.flush()
  await renderer.findButton('Refresh').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /Cached plugin installation files/)
  assert.match(renderer.text('settings.section'), /Scanned at/)
  renderer.disposeFactory()

  const empty = createRenderer(async (_, endpoint) => endpoint === 'health' || endpoint === 'cleanup-scan' ? { ok: true, value: { scannedAt: '2026-12-21T04:00:00.000Z', items: [], warnings: [] } } : Promise.reject(new Error(endpoint)))
  await openCleanupPage(empty)
  assert.equal(empty.findByTestId('cleanup-empty').children[0], '没有发现可清理的内容。')
  assert.equal(empty.findAllByTestIdPrefix('cleanup-action-bar').length, 0, 'no action bar without entries')
  empty.disposeFactory()
})
