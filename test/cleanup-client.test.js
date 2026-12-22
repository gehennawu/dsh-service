import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { createRenderer } from './client-renderer.js'
import { SYSTEM_CATEGORY_NAMES } from '../project-space.js'

// 与真实宿主 createRpcDispatcher 的 strict envelope 同形。
const rpcError = (message) => ({ ok: false, error: { code: 'internal', message, details: {} } })
const nodeText = (node) => {
  if (Array.isArray(node)) return node.map(nodeText).join('')
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node !== 'object') return String(node)
  return nodeText(node.children)
}
const hasTestId = (renderer, id) => renderer.findAllByTestIdPrefix(id).some(node => node.props?.['data-testid'] === id)
const completeSystemCategories = (values = {}) => SYSTEM_CATEGORY_NAMES.map(name => ({
  name, bytes: Number(values[name]) || 0, files: values[name] ? 1 : 0, folders: [],
}))
const completeCategoryMap = (values = {}) => Object.fromEntries(SYSTEM_CATEGORY_NAMES.map(name => [name, Number(values[name]) || 0]))

const scanValue = () => ({
  scanId: 'scan-1',
  scannedAt: '2026-12-21T04:00:00.000Z',
  warnings: [{ code: 'profile-busy', profile: 'web' }],
  items: [
    { id: 'restore-plan-orphans', group: 'residue', kind: 'files', bytes: 62 * 1024 * 1024, count: 1200, detail: { displayPath: '~/.dsh/backups', directories: 1, oldestAgeHours: 2880 }, available: true },
    { id: 'pnpm-store-prune', group: 'store', kind: 'pnpm-prune', bytes: 654 * 1024 * 1024, count: 17146, detail: { displayPath: '~/.dsh/.pnpm-store/v11', orphanBytes: 654 * 1024 * 1024, referencedBytes: 45 * 1024 * 1024, tmpBytes: 20 * 1024 * 1024, profiles: 'web' }, available: true },
    { id: 'projcache-all', group: 'cache', kind: 'files', bytes: 32 * 1024 * 1024, count: 1370, detail: { displayPath: '~/.dsh/storages/session_projcache/sessions', total: 1370, live: 491 }, available: false, unavailableReason: 'active-work' },
    { id: 'tmp-repo-copies', group: 'tmp', kind: 'files', bytes: 4 * 1024 * 1024 * 1024, count: 1, detail: { displayPath: '$TMPDIR', directories: 1 }, available: false, unavailableReason: 'scan-only' },
  ],
})

function createCleanupRenderer(overrides = {}) {
  const calls = []
  // 渲染器替身的 rpc.call 形参是 (channel, endpoint, payload)。
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    calls.push([endpoint, payload])
    if (endpoint === 'health') return { ok: true, value: {} }
    if (endpoint === 'cleanup-history') return { ok: true, value: overrides.history ?? { latest: null, history: [] } }
    if (endpoint === 'cleanup-scan') return { ok: true, value: overrides.scan ?? scanValue() }
    if (endpoint === 'cleanup-models') return { ok: true, value: { models: [{ provider: 'p', id: 'm', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } }] } }
    if (endpoint === 'cleanup-analyze') return overrides.analyze ?? rpcError('budget')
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

async function openCleanupPage(renderer, scan = true) {
  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('空间清理').props.onClick()
  await renderer.flush()
  if (scan) {
    await renderer.findByTestId('cleanup-rescan').props.onClick()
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
  assert.match(zh['cleanup.ai.systemInfo'], /系统总占用.*实际分配.*文件系统容量.*可用空间.*扫描是否完整/)
  assert.match(en['cleanup.ai.systemInfo'], /total and allocated storage.*filesystem capacity and available space.*whether the scan is incomplete/)
  assert.match(zh['cleanup.ai.systemInfo'], /ID.*分组.*数量.*容量.*风险/)
  assert.match(en['cleanup.ai.systemInfo'], /IDs, groups, counts, sizes and risk flags/)
})

test('空间清理：单页目标下拉 + 唯一「开始扫描」按钮；隐藏开发临时文件与插件只读附表', async () => {
  const { renderer, calls } = createCleanupRenderer()
  await openCleanupPage(renderer, false)
  assert.equal(calls.some(([endpoint]) => endpoint === 'cleanup-scan'), false)
  assert.ok(renderer.findByTestId('cleanup-target'))
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-view-').length, 0, 'tabs replaced by target dropdown')
  assert.equal(renderer.findByTestId('cleanup-rescan').children[0], '开始扫描')
  assert.doesNotMatch(renderer.text('settings.section'), /手动刷新/)
  await renderer.findByTestId('cleanup-rescan').props.onClick()
  await renderer.flush()
  assert.equal(calls.filter(([endpoint]) => endpoint === 'cleanup-scan').length, 1)
  assert.equal(calls.some(([endpoint]) => endpoint === 'cleanup-plan' || endpoint === 'cleanup-commit'), false)
  // tmp 项和已安装插件附表均不再渲染
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-group-tmp').length, 0)
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-plugins').length, 0)
  const itemIds = renderer.findAllByTestIdPrefix('cleanup-item-').map((node) => node.props['data-testid'])
  assert.deepEqual(itemIds, ['cleanup-item-pnpm-store-prune', 'cleanup-item-restore-plan-orphans', 'cleanup-item-projcache-all'])
  const compactText = renderer.text('settings.section')
  assert.match(compactText, /检查备份时解压的临时文件/)
  assert.match(compactText, /插件历史安装缓存/)
  assert.match(compactText, /62 MB/)
  assert.doesNotMatch(compactText, /开发临时文件|已安装插件空间占用|AI 补充发现/)
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-hint-').length, 0, 'long hints collapsed by default')
  renderer.findByTestId('cleanup-detail-toggle-pnpm-store-prune').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /不会卸载插件或更改设置.*可能需要联网重新下载部分文件/)
  assert.match(renderer.text('settings.section'), /使用此缓存的环境：web/)
  const checks = renderer.findAllByTestIdPrefix('cleanup-check-')
  assert.equal(checks.length, 3)
  assert.ok(checks.every((check) => check.props.checked === false))
  assert.equal(renderer.findByTestId('cleanup-preview').props.disabled, true)
  assert.equal(renderer.findByTestId('cleanup-check-projcache-all').props.disabled, true)
  renderer.disposeFactory()
})

test('系统仪表盘：排除重复、不可用和目录外容量，保留双图，快捷勾选低风险与清空联动不触发扫描', async () => {
  const system = { name: 'DSH', files: 12345, dirs: 2300, bytes: 1000, allocated: 1024, skipped: 0, duplicates: 0,
    disk: { total: 10000, free: 4000, available: 3500 },
    categories: [{ name: 'other', bytes: 1000, files: 12345, folders: [{ name: 'storages', bytes: 1000 }] }],
    tree: { name: 'DSH', bytes: 1000, children: [{ name: 'storages', bytes: 1000, children: [] }] }, types: [], largest: [] }
  const item = (id, bytes, folder, available = true) => ({ id, bytes, folder, available, group: 'cache', count: 1 })
  const items = [item('projcache-all', 400, 'storages'), item('projcache-orphans', 100, 'storages'), item('startup-logs', 50, 'logs', false), item('market-logs', 15, 'profiles')]
  const plugins = { rows: [{ name: 'dshmarket', cleanupIds: ['market-logs'], installs: [], dataBytes: 23, installBytes: 47, cacheBytes: 0, logBytes: 15 },
    { name: 'heavy', cleanupIds: [], installs: [], dataBytes: 850, installBytes: 35, cacheBytes: 0, logBytes: 0 }] }
  const { renderer, calls } = createCleanupRenderer({ scan: { scanId: 's1', items, system, plugins } })
  await openCleanupPage(renderer)
  assert.ok(renderer.findByTestId('cleanup-filesystem'))
  assert.ok(renderer.findByTestId('project-donut-svg'))
  assert.ok(renderer.findByTestId('project-treemap'))
  assert.equal(renderer.findAllByTestIdPrefix('project-types-section').length, 0)
  assert.equal(renderer.findAllByTestIdPrefix('project-largest-section').length, 0)
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-breakdown').length, 0)
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-risk-chart').length, 0)
  assert.ok(renderer.findByTestId('cleanup-plugin-ranking'))
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-ranked-').length, 0)
  renderer.findByTestId('cleanup-plugin-ranking-toggle').props.onClick()
  await renderer.flush()
  const first = () => renderer.findAllByTestIdPrefix('cleanup-ranked-')[0].props['data-testid']
  assert.equal(first(), 'cleanup-ranked-heavy')
  renderer.findByTestId('cleanup-rank-sort').props.onChange({ target: { value: 'byEligible' } })
  renderer.findByTestId('project-category-other').props.onClick()
  await renderer.flush()
  assert.equal(first(), 'cleanup-ranked-dshmarket')
  assert.match(renderer.text(), /可清理估算.*415 B/)
  assert.match(nodeText(renderer.findByTestId('cleanup-folder-status-storages')), /可选清理 400 B/)
  assert.equal(renderer.findByTestId('system-after').children[0], '1000 B')
  renderer.findByTestId('cleanup-select-low').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('system-selected').children[0], '100 B')
  assert.equal(renderer.findByTestId('system-after').children[0], '900 B')
  renderer.findByTestId('cleanup-check-projcache-all').props.onChange()
  await renderer.flush()
  assert.equal(renderer.findByTestId('system-selected').children[0], '400 B')
  assert.equal(renderer.findByTestId('system-after').children[0], '600 B')
  renderer.findByTestId('cleanup-clear').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('system-selected').children[0], '0 B')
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
  assert.deepEqual(planCall[1], { ids: ['pnpm-store-prune', 'restore-plan-orphans'] }, 'the browser sends only host-issued ids')
  const modal = renderer.findByTestId('cleanup-confirm-modal')
  assert.ok(modal)
  assert.match(renderer.text('settings.section'), /将清理以下 2 项/)
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-plan-').length, 2)
  assert.match(renderer.text('settings.section'), /如果需要离线重装或回退版本，建议取消并保留缓存/)
  assert.equal(calls.some(([endpoint]) => endpoint === 'cleanup-commit'), false)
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
  await renderer.findByTestId('cleanup-rescan').props.onClick()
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

test('AI 空间解读：懒加载模型，展示总览与建议，并支持按建议勾选白名单项（不自动删除）', async () => {
  const { renderer, calls } = createCleanupRenderer({
    analyze: {
      ok: true,
      value: {
        summary: '插件历史缓存占最大比重，建议优先清理。',
        suggestions: [
          { title: '清理安装缓存', level: 'review', note: '可释放约 654 MB。' },
          { title: '保留聊天会话', level: 'keep', note: '会话数据需到会话管理处理。' },
        ],
        recommendedIds: ['pnpm-store-prune', 'projcache-all', 'unknown-id'],
      },
    },
  })
  await openCleanupPage(renderer)
  assert.ok(renderer.findByTestId('cleanup-ai'))
  assert.ok(!calls.some(([e]) => e === 'cleanup-models' || e === 'cleanup-analyze'))
  renderer.findByTestId('cleanup-ai').props.onToggle({ currentTarget: { open: true } })
  await renderer.flush()
  renderer.findByTestId('cleanup-ai-model').props.onChange({ target: { value: '0' } })
  await renderer.flush()
  await renderer.findButton('开始解读').props.onClick()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('cleanup-ai')), /所在文件系统容量与可用空间.*扫描是否完整.*ID、分组、数量、容量和风险标记/)
  assert.ok(renderer.findByTestId('cleanup-ai-result'))
  assert.match(renderer.text('settings.section'), /插件历史缓存占最大比重.*清理安装缓存.*保留聊天会话/)
  assert.match(renderer.text('settings.section'), /推荐优先勾选 1 项.*插件历史安装缓存/)
  // 按建议勾选只勾可用的白名单推荐项，绝不触发删除
  renderer.findByTestId('cleanup-ai-apply').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('cleanup-check-pnpm-store-prune').props.checked, true)
  assert.equal(renderer.findByTestId('cleanup-check-projcache-all').props.checked, false)
  assert.equal(renderer.findByTestId('cleanup-ai-apply').props.disabled, true)
  assert.equal(calls.some(([e]) => e === 'cleanup-plan' || e === 'cleanup-commit'), false)
  renderer.disposeFactory()
})

test('AI 空间解读失败时保留手动勾选并展示分析日志', async () => {
  const { renderer, calls } = createCleanupRenderer()
  await openCleanupPage(renderer)
  renderer.findByTestId('cleanup-check-restore-plan-orphans').props.onChange()
  renderer.findByTestId('cleanup-ai').props.onToggle({ currentTarget: { open: true } })
  await renderer.flush()
  renderer.findByTestId('cleanup-ai-model').props.onChange({ target: { value: '0' } })
  await renderer.flush()
  renderer.findByTestId('cleanup-ai-effort').props.onChange({ target: { value: 'low' } })
  await renderer.flush()
  await renderer.findButton('开始解读').props.onClick()
  await renderer.flush()
  assert.equal(calls.find(([e]) => e === 'cleanup-analyze')[1].reasoningEffort, 'low')
  assert.match(renderer.text(), /已达到输出上限.*分析日志.*600.*max-tokens/)
  assert.equal(renderer.findButton('重新解读').props.disabled, false)
  assert.equal(renderer.findByTestId('cleanup-preview').props.disabled, false)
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
  await renderer.findButton('Start scan').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /Cached plugin installation files/)
  assert.match(renderer.text('settings.section'), /Scanned at/)
  renderer.disposeFactory()

  const empty = createRenderer(async (_, endpoint) => {
    if (endpoint === 'health') return { ok: true, value: {} }
    if (endpoint === 'cleanup-history') return { ok: true, value: { latest: null, history: [] } }
    if (endpoint === 'cleanup-scan') return { ok: true, value: { scannedAt: '2026-12-21T04:00:00.000Z', items: [], warnings: [] } }
    return Promise.reject(new Error(endpoint))
  })
  await openCleanupPage(empty)
  assert.equal(empty.findByTestId('cleanup-empty').children[0], '没有发现可清理的内容。')
  assert.equal(empty.findAllByTestIdPrefix('cleanup-action-bar').length, 0, 'no action bar without entries')
  empty.disposeFactory()
})

test('默认展示最近扫描记录（不自动扫描），支持与历史记录对比并切换对比基准', async () => {
  const savedLatest = {
    scanId: 'saved-1',
    scannedAt: '2026-12-21T02:00:00.000Z',
    eligibleBytes: 500,
    warnings: [],
    items: [{ id: 'pnpm-store-prune', group: 'store', kind: 'pnpm-prune', bytes: 200, count: 2, folder: '.pnpm-store', available: true }],
    system: {
      name: 'DSH', bytes: 1000, allocated: 1100, files: 100, dirs: 10,
      disk: { total: 5000, free: 3000, available: 2500 },
      categories: [{ name: 'store', bytes: 200, files: 2 }, { name: 'sessions', bytes: 800, files: 98 }],
      tree: { name: 'DSH', bytes: 1000, children: [{ name: '.pnpm-store', bytes: 200, children: [] }, { name: 'sessions', bytes: 800, children: [] }] },
    },
  }
  const historyList = [
    {
      scannedAt: '2026-12-21T01:00:00.000Z',
      bytes: 1600, allocated: 1700, eligibleBytes: 800, files: 120, dirs: 10,
      categories: { store: 800, sessions: 800 },
      folders: { '.pnpm-store': 800, sessions: 800 },
    },
    {
      scannedAt: '2026-12-20T01:00:00.000Z',
      bytes: 700, allocated: 800, eligibleBytes: 100, files: 80, dirs: 10,
      categories: { store: 100, sessions: 600 },
      folders: { '.pnpm-store': 100, sessions: 600 },
    },
  ]
  const { renderer, calls } = createCleanupRenderer({
    history: { latest: savedLatest, history: historyList },
  })
  await openCleanupPage(renderer, false)
  // 打开页面只调 cleanup-history，不自动调用 cleanup-scan
  assert.equal(calls.filter(([e]) => e === 'cleanup-history').length, 1)
  assert.equal(calls.some(([e]) => e === 'cleanup-scan'), false)
  assert.match(renderer.findByTestId('cleanup-scanned-at').children[0], /历史记录/)
  // 默认展示历史对比（对比上一次：1600 -> 1000，减少 600 B）
  assert.ok(renderer.findByTestId('cleanup-history-compare'))
  assert.match(nodeText(renderer.findByTestId('storage-stat-eligible')), /500 B/)
  assert.match(renderer.text('settings.section'), /空间占用历史对比.*-600 B/)
  assert.ok(renderer.findByTestId('history-cat-store'))
  assert.ok(renderer.findByTestId('history-folder-.pnpm-store'))
  // 切换基准为更早的历史记录（700 -> 1000，增加 +300 B）
  renderer.findByTestId('cleanup-history-baseline').props.onChange({ target: { value: '1' } })
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /\+300 B/)
  // 点击趋势柱切回上一次基准
  renderer.findByTestId('history-trend-0').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /-600 B/)
  renderer.disposeFactory()
})

test('可清理估算优先使用宿主 eligibleBytes，旧宿主回退与仪表盘、历史和清单一致', async () => {
  const system = {
    name: 'DSH', bytes: 2000, allocated: 2200, files: 100, dirs: 10, skipped: 0, duplicates: 0,
    disk: { total: 5000, free: 3000, available: 2500 },
    categories: completeSystemCategories({ store: 2000 }),
    tree: { name: 'DSH', bytes: 2000, children: [{ name: 'storages', bytes: 2000, children: [] }] },
    types: [], largest: [],
  }
  const items = [
    { id: 'projcache-all', group: 'cache', kind: 'files', bytes: 400, count: 2, folder: 'storages', available: true },
    { id: 'projcache-orphans', group: 'residue', kind: 'files', bytes: 100, count: 1, folder: 'storages', available: true },
    { id: 'market-logs', group: 'thirdparty', kind: 'files', bytes: 15, count: 1, folder: 'profiles', available: true },
    { id: 'modelsdev-cache', group: 'residue', kind: 'files', bytes: 60, count: 1, folder: null, available: true },
  ]
  const baseline = {
    scannedAt: '2026-12-21T01:00:00.000Z', bytes: 2000, allocated: 2200, eligibleBytes: 500, files: 100, dirs: 10,
    categories: completeCategoryMap({ store: 2000 }), folders: { storages: 2000 }, categoriesComplete: true, foldersComplete: true,
  }
  const scan = { scanId: 'eligible-1', scannedAt: '2026-12-21T02:00:00.000Z', warnings: [], items, system, plugins: { rows: [] } }

  const current = createCleanupRenderer({ scan: { ...scan, eligibleBytes: 555, history: [baseline] } })
  await openCleanupPage(current.renderer)
  assert.match(nodeText(current.renderer.findByTestId('storage-stat-eligible')), /555 B/)
  assert.match(nodeText(current.renderer.findByTestId('cleanup-list-card')), /约 555 B/)
  assert.match(nodeText(current.renderer.findByTestId('history-delta-eligible')), /\+55 B.*500 B → 555 B/)
  current.renderer.disposeFactory()

  const legacy = createCleanupRenderer({ scan: { ...scan, history: [{ ...baseline, eligibleBytes: 415 }] } })
  await openCleanupPage(legacy.renderer)
  assert.match(nodeText(legacy.renderer.findByTestId('storage-stat-eligible')), /415 B/)
  assert.match(nodeText(legacy.renderer.findByTestId('cleanup-list-card')), /约 415 B/)
  assert.match(nodeText(legacy.renderer.findByTestId('history-delta-eligible')), /无变化.*415 B → 415 B/)
  legacy.renderer.disposeFactory()
})

test('历史对比：不完整历史映射中缺失的分类或目录不当作零，也不误报当前新增项', async () => {
  const system = {
    name: 'DSH', bytes: 1000, allocated: 1000, files: 10, dirs: 5, skipped: 0, duplicates: 0,
    categories: completeSystemCategories({ store: 400, sessions: 300, temp: 200, plugins: 100 }),
    tree: { name: 'DSH', bytes: 1000, children: [
      { name: '.pnpm-store', bytes: 400, children: [] }, { name: 'sessions', bytes: 300, children: [] },
      { name: 'cache', bytes: 200, children: [] }, { name: 'profiles', bytes: 100, children: [] },
    ] },
    types: [], largest: [],
  }
  const legacyBaseline = {
    scannedAt: '2026-12-21T01:00:00.000Z', bytes: 1000, allocated: 1000, eligibleBytes: 0, files: 10, dirs: 5,
    categories: { store: 400, sessions: 300, retired: 50 },
    folders: { '.pnpm-store': 400, sessions: 300, retired: 50 },
    foldersComplete: false,
  }
  const scan = { scanId: 'history-legacy', scannedAt: '2026-12-21T02:00:00.000Z', warnings: [], items: [], system, plugins: { rows: [] }, history: [legacyBaseline] }
  const { renderer } = createCleanupRenderer({ scan })
  await openCleanupPage(renderer)
  assert.ok(renderer.findByTestId('history-cat-retired'), 'keys recorded in the incomplete history remain comparable')
  assert.ok(renderer.findByTestId('history-folder-retired'))
  assert.equal(hasTestId(renderer, 'history-cat-temp'), false)
  assert.equal(hasTestId(renderer, 'history-cat-plugins'), false)
  assert.equal(hasTestId(renderer, 'history-folder-cache'), false)
  assert.equal(hasTestId(renderer, 'history-folder-profiles'), false)
  renderer.disposeFactory()
})

test('历史对比：当前目录树裁剪或漏扫时，不把缺失的当前目录当作零；完整历史仍可比较临时文件分类', async () => {
  for (const flag of ['treeTrimmed', 'incomplete']) {
    const system = {
      name: 'DSH', bytes: 1000, allocated: 1000, files: 10, dirs: 5, skipped: 0, duplicates: 0, [flag]: true,
      categories: completeSystemCategories({ store: 400, sessions: 300, temp: 200, plugins: 100 }),
      tree: { name: 'DSH', bytes: 1000, children: [
        { name: '.pnpm-store', bytes: 400, children: [] }, { name: 'cache', bytes: 200, children: [] },
      ] },
      types: [], largest: [],
    }
    const completeBaseline = {
      scannedAt: '2026-12-21T01:00:00.000Z', bytes: 1000, allocated: 1000, eligibleBytes: 0, files: 10, dirs: 5,
      categories: completeCategoryMap({ store: 400, sessions: 300, temp: 150, plugins: 100 }),
      folders: { '.pnpm-store': 400, sessions: 300, removed: 50 },
      categoriesComplete: true, foldersComplete: true,
    }
    const scan = { scanId: 'history-' + flag, scannedAt: '2026-12-21T02:00:00.000Z', warnings: [], items: [], system, plugins: { rows: [] }, history: [completeBaseline] }
    const { renderer } = createCleanupRenderer({ scan })
    await openCleanupPage(renderer)
    assert.match(nodeText(renderer.findByTestId('history-cat-temp')), /\+50 B/)
    assert.ok(renderer.findByTestId('history-folder-cache'), 'newly appearing folders are valid against a complete baseline')
    assert.equal(hasTestId(renderer, 'history-folder-sessions'), false, flag + ' must not treat missing current folders as zero')
    assert.equal(hasTestId(renderer, 'history-folder-removed'), false)
    renderer.disposeFactory()
  }
})

test('历史对比：当前分类不完整时忽略缺失分类，不把完整历史中的分类当作零', async () => {
  const system = {
    name: 'DSH', bytes: 1000, allocated: 1000, files: 10, dirs: 5, skipped: 0, duplicates: 0,
    categories: completeSystemCategories({ store: 400, temp: 200 }).filter(entry => entry.name !== 'logs'),
    tree: { name: 'DSH', bytes: 1000, children: [
      { name: '.pnpm-store', bytes: 400, children: [] }, { name: 'cache', bytes: 200, children: [] },
    ] },
    types: [], largest: [],
  }
  const baseline = {
    scannedAt: '2026-12-21T01:00:00.000Z', bytes: 1000, allocated: 1000, eligibleBytes: 0, files: 10, dirs: 5,
    categories: completeCategoryMap({ store: 400, temp: 200, logs: 100 }),
    folders: { '.pnpm-store': 400, cache: 200 }, categoriesComplete: true, foldersComplete: true,
  }
  const scan = { scanId: 'history-categories', scannedAt: '2026-12-21T02:00:00.000Z', warnings: [], items: [], system, plugins: { rows: [] }, history: [baseline] }
  const { renderer } = createCleanupRenderer({ scan })
  await openCleanupPage(renderer)
  assert.ok(renderer.findByTestId('cleanup-history-compare'))
  assert.equal(hasTestId(renderer, 'history-cat-logs'), false)
  renderer.disposeFactory()
})

test('AI 分析进度轮询使用 ctx.timer.timeout，并随分析完成取消', async () => {
  let releaseAnalyze
  const analyze = new Promise((resolve) => { releaseAnalyze = resolve })
  const { renderer, calls } = createCleanupRenderer({ analyze })
  await openCleanupPage(renderer)
  renderer.findByTestId('cleanup-ai').props.onToggle({ currentTarget: { open: true } })
  await renderer.flush()
  renderer.findByTestId('cleanup-ai-model').props.onChange({ target: { value: '0' } })
  await renderer.flush()
  const pending = renderer.findButton('开始解读').props.onClick()
  await renderer.flush()
  assert.ok(renderer.pendingTimerDelays().includes(800))
  await renderer.advanceTimer(800)
  assert.equal(calls.filter(([endpoint]) => endpoint === 'cleanup-analysis-status').length, 1)
  assert.ok(renderer.pendingTimerDelays().includes(1200))
  releaseAnalyze({ ok: true, value: { summary: '分析完成', suggestions: [], recommendedIds: [] } })
  await pending
  await renderer.flush()
  assert.ok(renderer.findByTestId('cleanup-ai-result'))
  assert.equal(renderer.pendingTimerDelays().includes(1200), false)
  renderer.disposeFactory()
})

test('下拉目标切换到项目目录并使用同一「开始扫描」按钮，不渲染项目 AI 分析', async () => {
  const calls = []
  const report = {
    jobId: 'proj-1', name: 'demo', bytes: 2048, allocated: 4096, files: 4, dirs: 2, skipped: 0, duplicates: 0,
    tree: { name: 'demo', bytes: 2048, files: 4, children: [{ name: 'src', bytes: 2048, files: 4, children: [] }] },
    categories: [{ name: 'source', bytes: 2048, files: 4, folders: [{ name: 'src', bytes: 2048 }] }],
    types: [{ name: '.js', bytes: 2048, files: 4 }],
    largest: [{ path: 'src/index.js', size: 2048, mtime: 1700000000000 }],
  }
  const renderer = createRenderer(async (_, endpoint, payload) => {
    calls.push([endpoint, payload])
    if (endpoint === 'health') return { ok: true, value: {} }
    if (endpoint === 'cleanup-history') return { ok: true, value: { latest: null, history: [] } }
    if (endpoint === 'project-folders') return { ok: true, value: { folders: [], current: { id: 'f1', name: 'demo' }, parents: [], partial: false } }
    if (endpoint === 'project-start') return { ok: true, value: { jobId: 'proj-1' } }
    if (endpoint === 'project-status') return { ok: true, value: { state: 'done', files: 4, dirs: 2, bytes: 2048, skipped: 0, seconds: 1, report } }
    throw new Error('unexpected ' + endpoint)
  }, { featureSettings: { modelUsage: false, quotaLookup: false, backupMaintenance: false, taskNotifications: false, healthDiagnostics: false, sessionManager: false, skillManager: false, subagentRoute: false } })
  await openCleanupPage(renderer, false)
  renderer.findByTestId('cleanup-target').props.onChange({ target: { value: 'project' } })
  await renderer.flush()
  assert.equal(calls.some(([e]) => e === 'project-folders' || e === 'project-start'), false)
  await renderer.findByTestId('cleanup-rescan').props.onClick()
  await renderer.flush()
  assert.ok(renderer.findByTestId('project-picker'))
  await renderer.findByTestId('project-select-here').props.onClick()
  await renderer.flush()
  assert.ok(renderer.findByTestId('project-donut-svg'))
  assert.ok(renderer.findByTestId('project-treemap'))
  assert.equal(renderer.findAllByTestIdPrefix('project-ai').length, 0)
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-ai').length, 0)
  assert.equal(calls.some(([e]) => e === 'cleanup-models' || e === 'cleanup-analyze'), false)
  const startsBefore = calls.filter(([e]) => e === 'project-start').length
  await renderer.findByTestId('cleanup-rescan').props.onClick()
  await renderer.flush()
  assert.equal(calls.filter(([e]) => e === 'project-start').length, startsBefore + 1)
  renderer.disposeFactory()
})
