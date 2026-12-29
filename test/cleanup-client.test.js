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
    if (endpoint === 'cleanup-scan-version') {
      if (typeof overrides.version === 'function') return overrides.version()
      return { ok: true, value: overrides.version ?? { scanId: overrides.history?.latest?.scanId, running: overrides.history?.running ?? null } }
    }
    if (endpoint === 'cleanup-scan-cancel') return overrides.cancel?.({ scanId: payload.scanId }) ?? { ok: true, value: {} }
    if (endpoint === 'cleanup-settings-save') return { ok: true, value: { settings: { ...payload, intervalHours: payload.intervalMinutes / 60 }, history: [] } }
    if (endpoint === 'cleanup-scan') return overrides.scanCall ? overrides.scanCall(payload) : { ok: true, value: overrides.scan ?? scanValue() }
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

test('共享缓存用普通提示，未知缓存仍用警告色', async () => {
  const { renderer } = createCleanupRenderer({ scan: { ...scanValue(), items: [], warnings: [
    { code: 'store-shared', profile: 'desktop, web' }, { code: 'store-unreadable', profile: 'other' },
  ] } })
  await openCleanupPage(renderer)
  const info = renderer.findByTestId('cleanup-warning-store-shared')
  assert.match(nodeText(info), /desktop, web.*共享.*未纳入清理/)
  assert.notEqual(info.props.style.color, 'var(--dsh-svc-warning)')
  assert.equal(renderer.findByTestId('cleanup-warning-store-unreadable').props.style.color, 'var(--dsh-svc-warning)')
})

test('自动扫描只在确认后保存，设置不会触发扫描、清理或模型调用', async () => {
  const settings = { enabled: false, intervalHours: 24, retentionMode: 'count', retentionValue: 100 }
  const { renderer, calls } = createCleanupRenderer({ history: { latest: null, history: [], settings } })
  await openCleanupPage(renderer, false)
  const control = name => renderer.findByTestId('cleanup-settings-' + name).props
  assert.equal(control('enabled').role, 'switch')
  assert.equal(control('enabled')['aria-checked'], false)
  assert.equal(control('summary')['aria-haspopup'], 'dialog')
  const summary = () => nodeText(renderer.findByTestId('cleanup-settings-summary'))
  assert.match(summary(), /定时扫描.*已关闭.*保留 100 条.*设置/)
  assert.doesNotMatch(summary(), /下次：/)
  assert.equal(hasTestId(renderer, 'cleanup-settings-panel'), false)
  control('enabled').onClick()
  await renderer.flush()
  control('retention-value').onChange({ target: { value: '9' } })
  await renderer.flush()
  control('cancel').onClick()
  await renderer.flush()
  assert.equal(control('enabled')['aria-checked'], false)
  assert.equal(calls.some(([e]) => e === 'cleanup-settings-save'), false)
  control('enabled').onClick()
  await renderer.flush()
  assert.equal(control('retention-value').value, '100')
  control('unit').onChange({ target: { value: 'hours' } })
  control('interval').onChange({ target: { value: '5' } })
  control('time').onChange({ target: { value: '08:00' } })
  control('date').onChange({ target: { value: '2099-12-21' } })
  control('retention-value').onChange({ target: { value: '1001' } })
  await renderer.flush()
  await control('confirm').onClick()
  await renderer.flush()
  assert.equal(calls.some(([e]) => e === 'cleanup-settings-save'), false)
  assert.equal(control('enabled')['aria-checked'], false)
  control('retention-value').onChange({ target: { value: '50' } })
  await renderer.flush()
  await control('confirm').onClick()
  await renderer.flush()
  assert.equal(control('enabled')['aria-checked'], true)
  assert.match(nodeText(renderer.findByTestId('cleanup-settings-next')), /2099-12-21 08:00/)
  assert.match(summary(), /已开启.*每 5 小时.*下次：2099-12-21 08:00.*保留 50 条/)
  control('summary').onClick()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('cleanup-settings-confirm')), /确认保存/)
  control('interval').onChange({ target: { value: '6' } })
  control('date').onChange({ target: { value: '2099-12-21' } })
  control('time').onChange({ target: { value: '08:00' } })
  control('retention-mode').onChange({ target: { value: 'days' } })
  await renderer.flush()
  control('retention-value').onChange({ target: { value: '14' } })
  await renderer.flush()
  assert.equal(control('retention-value').value, '14')
  assert.match(nodeText(renderer.findByTestId('cleanup-settings-confirm-body')), /6 小时/)
  assert.equal(calls.filter(([e]) => e === 'cleanup-settings-save').length, 1)
  await control('confirm').onClick()
  await renderer.flush()
  assert.deepEqual(calls.filter(([e]) => e.startsWith('cleanup-') && e !== 'cleanup-history'), [
    ['cleanup-settings-save', { enabled: true, intervalMinutes: 300, startAt: new Date('2099-12-21T08:00:00').getTime(), retentionMode: 'count', retentionValue: 50 }],
    ['cleanup-settings-save', { enabled: true, intervalMinutes: 360, startAt: new Date('2099-12-21T08:00:00').getTime(), retentionMode: 'days', retentionValue: 14 }],
  ])
  assert.match(nodeText(renderer.findByTestId('cleanup-settings-status')), /已开启.*6 小时/)
  assert.match(summary(), /保留 14 天/)
  control('enabled').onClick()
  await renderer.flush()
  await control('confirm').onClick()
  await renderer.flush()
  assert.equal(control('enabled')['aria-checked'], false)
  renderer.disposeFactory()
})

test('间隔自动预填，手动改时刻不改日期，按最终输入保存', async () => {
  const settings = { enabled: false, intervalHours: 24, retentionMode: 'count', retentionValue: 30 }
  const { renderer, calls } = createCleanupRenderer({ history: { latest: null, history: [], settings } })
  await openCleanupPage(renderer, false)
  const control = name => renderer.findByTestId('cleanup-settings-' + name).props
  control('enabled').onClick()
  await renderer.flush()
  const before = Date.now()
  const displayed = () => new Date(`${control('date').value}T${control('time').value}:00`).getTime()
  assert.ok(Math.abs(displayed() - before - 86400000) < 61000)
  for (const [key, value] of [['unit', 'minutes'], ['interval', '45']]) control(key).onChange({ target: { value } })
  await renderer.flush()
  assert.ok(Math.abs(displayed() - before - 45 * 60000) < 61000)
  const date = control('date').value
  control('time').onChange({ target: { value: '02:00' } })
  await renderer.flush()
  assert.equal(control('date').value, date)
  assert.equal(hasTestId(renderer, 'cleanup-settings-reset'), false)
  control('interval').onChange({ target: { value: '90' } })
  await renderer.flush()
  assert.ok(Math.abs(displayed() - before - 90 * 60000) < 61000)
  control('interval').onChange({ target: { value: '45' } })
  control('date').onChange({ target: { value: '2099-12-22' } })
  control('time').onChange({ target: { value: '02:00' } })
  await renderer.flush()
  assert.equal(control('time').value, '02:00')
  await control('confirm').onClick()
  await renderer.flush()
  const { startAt, intervalMinutes } = calls.find(([endpoint]) => endpoint === 'cleanup-settings-save')[1]
  assert.equal(intervalMinutes, 45)
  assert.equal(startAt, new Date('2099-12-22T02:00:00').getTime())
  assert.equal(new Date(startAt).getHours(), 2)
  assert.equal(new Date(startAt).getMinutes(), 0)
  renderer.disposeFactory()
})

test('历史条数上限 1000，实时估算含最新快照的总占用，不发额外请求', async () => {
  const settings = { enabled: false, intervalHours: 24, retentionMode: 'count', retentionValue: 30 }
  const estimate = { baseBytes: 1025, entryBytes: 512, maxBytes: 4194304 }
  const { renderer, calls } = createCleanupRenderer({ history: { settings, estimate, history: [] } })
  await openCleanupPage(renderer, false)
  renderer.findByTestId('cleanup-settings-summary').props.onClick()
  await renderer.flush()
  const input = renderer.findByTestId('cleanup-settings-retention-value').props
  const text = () => nodeText(renderer.findByTestId('cleanup-settings-estimate'))
  assert.equal(input.max, 1000)
  assert.match(text(), /16 KB.*最新快照/)
  const before = calls.length
  input.onChange({ target: { value: '1000' } })
  await renderer.flush()
  assert.match(text(), /501 KB/)
  assert.equal(calls.length, before)
  renderer.disposeFactory()
})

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
  assert.equal(Object.keys(zh).some(key => key.startsWith('cleanup.ai')), false)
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
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-hint-').length, 1, 'one inspector, not a long hint in each row')
  assert.ok(renderer.findByTestId('cleanup-details-pnpm-store-prune'))
  renderer.findByTestId('cleanup-sort-bytes').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-item-')[0].props['data-testid'], 'cleanup-item-restore-plan-orphans')
  renderer.findByTestId('cleanup-detail-toggle-projcache-all').props.onClick()
  await renderer.flush()
  assert.ok(renderer.findByTestId('cleanup-details-projcache-all'))
  assert.equal(hasTestId(renderer, 'cleanup-toggle-current'), false)
  assert.equal(hasTestId(renderer, 'cleanup-comparison'), false)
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

test('空间清理窄屏：扫描区纵向整行，定时扫描卡标题与说明分行', async () => {
  const settings = { enabled: true, intervalHours: 24, retentionMode: 'count', retentionValue: 1000 }
  const { renderer } = createCleanupRenderer({ history: { latest: null, history: [], settings } })
  await openCleanupPage(renderer, false)
  const toolbar = renderer.findByTestId('cleanup-toolbar')
  assert.equal(toolbar.props.className, 'dshsvc-cleanup-toolbar')
  const targetGroup = renderer.findNode((node) => node.props?.className === 'dshsvc-cleanup-toolbar-target')
  const actionsGroup = renderer.findNode((node) => node.props?.className === 'dshsvc-cleanup-toolbar-actions')
  const settingsLink = renderer.findNode((node) => node.props?.className === 'dshsvc-cleanup-settings-link')
  assert.ok(targetGroup, 'target group rendered')
  assert.ok(actionsGroup, 'actions group rendered')
  assert.ok(settingsLink, 'settings entry rendered')
  assert.ok(targetGroup.node.children.some((child) => child?.props?.['data-testid'] === 'cleanup-target'))
  assert.ok(actionsGroup.node.children.some((child) => child?.props?.['data-testid'] === 'cleanup-rescan'))

  // 窄面板由容器查询接管：工具栏纵向整行、定时扫描卡标题与说明分行；不是按视口宽度写死。
  const applySource = await readFile(new URL('../src/client/apply.js', import.meta.url), 'utf8')
  assert.match(applySource, /\.dshsvc-cleanup-toolbar\{container-type:inline-size;container-name:dshsvc-cleanup\}/)
  assert.match(applySource, /\[data-testid="cleanup-settings"\]\{container-type:inline-size;container-name:dshsvc-cleanup-settings\}/)
  assert.match(applySource, /@container dshsvc-cleanup \(max-width:560px\)\{/)
  assert.match(applySource, /\.dshsvc-cleanup-toolbar-target\{flex:1 1 100% !important\}/)
  assert.match(applySource, /\.dshsvc-cleanup-toolbar-target>select\{flex:1 1 auto;min-width:0;min-block-size:var\(--dsh-svc-control-h,36px\)\}/)
  assert.match(applySource, /\.dshsvc-cleanup-toolbar-actions\{flex:1 1 100% !important;flex-direction:column!important;align-items:stretch!important\}/)
  assert.match(applySource, /\.dshsvc-cleanup-toolbar-actions>\[data-testid="cleanup-rescan"\]\{width:100%;min-block-size:var\(--dsh-svc-control-h-primary,40px\)\}/)
  assert.match(applySource, /@container dshsvc-cleanup-settings \(max-width:560px\)\{/)
  assert.match(applySource, /\[data-testid="cleanup-settings-status"\]\{flex-direction:column!important;align-items:flex-start!important;gap:4px!important\}/)
  assert.match(applySource, /\.dshsvc-cleanup-settings-link\{align-self:flex-start;padding-top:1px\}/)
  assert.match(applySource, /'@media \(pointer:coarse\)\{',\n\s*'\[data-dshsvc-root\] \.dshsvc-cleanup-toolbar select,\[data-dshsvc-root\] \.dshsvc-cleanup-toolbar \.dshsvc-btn--sm\{min-block-size:var\(--dsh-svc-control-h,36px\)\}',/)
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
  assert.match(nodeText(renderer.findByTestId('system-right-panel')), /暂无历史扫描记录/)
  assert.equal(hasTestId(renderer, 'cleanup-history-trend'), false)
  assert.equal(renderer.findByTestId('cleanup-selected').props.role, 'status')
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
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-folder-status-').length, 0)
  assert.doesNotMatch(nodeText(renderer.findByTestId('project-rank-storages')), /低风险|需核对|可选清理|无可清理项/)
  assert.match(nodeText(renderer.findByTestId('project-rank-storages')), /storages.*1000 B/)
  assert.equal(renderer.findByTestId('system-after').children[0], '1000 B')
  renderer.findByTestId('cleanup-select-low').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('system-selected').children[0], '100 B')
  assert.equal(renderer.findByTestId('system-after').children[0], '900 B')
  renderer.findByTestId('cleanup-detail-toggle-projcache-all').props.onClick()
  await renderer.flush()
  const comparison = () => nodeText(renderer.findByTestId('cleanup-comparison'))
  assert.match(comparison(), /\+300 B.*100 B.*400 B/)
  renderer.findByTestId('cleanup-check-projcache-all').props.onChange()
  await renderer.flush()
  assert.match(comparison(), /-300 B.*400 B.*100 B/)
  renderer.findByTestId('cleanup-detail-toggle-projcache-orphans').props.onClick()
  await renderer.flush()
  assert.match(comparison(), /0 B.*400 B.*400 B.*已包含/)
  renderer.findByTestId('cleanup-fold-low').props.onClick()
  await renderer.flush()
  assert.equal(hasTestId(renderer, 'cleanup-check-projcache-orphans'), false)
  renderer.findByTestId('cleanup-group-select-low').props.onClick()
  renderer.findByTestId('cleanup-fold-low').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('cleanup-check-projcache-orphans').props.checked, false)
  renderer.findByTestId('cleanup-toggle-current').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('cleanup-check-projcache-orphans').props.checked, true)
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
  await renderer.load()
  await renderer.flush()
  // 全新布局默认开启空间占用概览卡：只读一次已保存的历史，不触发扫描。
  assert.ok(renderer.findByTestId('overview-storage-card'))
  assert.equal(calls.some(([e]) => e === 'cleanup-history'), false)
  await renderer.advanceTimer(2200)
  assert.equal(calls.filter(([e]) => e === 'cleanup-history').length, 1)
  assert.equal(calls.some(([e]) => e === 'cleanup-scan'), false)
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('空间清理').props.onClick()
  await renderer.flush()
  // 进入清理页再读一次本地历史；与概览卡相互独立，不自动调用 cleanup-scan。
  assert.equal(calls.filter(([e]) => e === 'cleanup-history').length, 2)
  assert.equal(calls.some(([e]) => e === 'cleanup-scan'), false)
  assert.match(renderer.findByTestId('cleanup-scanned-at').children[0], /历史记录/)
  // 默认展示历史对比（对比上一次：1600 -> 1000，减少 600 B）
  assert.ok(renderer.findByTestId('cleanup-history-compare'))
  assert.match(nodeText(renderer.findByTestId('storage-stat-eligible')), /500 B/)
  assert.match(renderer.text('settings.section'), /空间占用历史对比.*-600 B/)
  assert.ok(renderer.findByTestId('history-cat-store'))
  assert.ok(renderer.findByTestId('history-folder-.pnpm-store'))
  // 折线趋势图：时间轴、悬停/聚焦详情、本次不可点击
  assert.ok(renderer.findByTestId('cleanup-history-trend'))
  assert.match(nodeText(renderer.findByTestId('history-trend-xaxis')), /\d{2}-\d{2}.*\d{2}:\d{2}.*本次.*\d{2}:\d{2}/)
  const currentPoint = renderer.findByTestId('history-trend-current')
  assert.equal(currentPoint.props.onClick, undefined)
  // 「本次」点可聚焦查看明细，但不是按钮：以带标签的图形暴露给读屏。
  assert.equal(currentPoint.props.role, 'img')
  assert.ok(currentPoint.props['aria-label'])
  const olderPoint = renderer.findByTestId('history-trend-1')
  olderPoint.props.onMouseEnter()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('cleanup-history-trend-detail')), /历史记录.*700 B/)
  olderPoint.props.onMouseLeave()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('cleanup-history-trend-detail')), /Tab/)
  // 切换基准为更早的历史记录（700 -> 1000，增加 +300 B）
  renderer.findByTestId('cleanup-history-baseline').props.onChange({ target: { value: '1' } })
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /\+300 B/)
  // 点击趋势节点切回上一次基准
  renderer.findByTestId('history-trend-0').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /-600 B/)
  // 键盘 Enter / Space 与选中状态
  const olderNode = renderer.findByTestId('history-trend-1')
  olderNode.props.onFocus()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('cleanup-history-trend-detail')), /历史记录.*700 B/)
  let prevented = false
  renderer.findByTestId('history-trend-1').props.onKeyDown({ key: 'Enter', preventDefault() { prevented = true } })
  await renderer.flush()
  assert.equal(prevented, true)
  assert.equal(renderer.findByTestId('history-trend-1').props['aria-pressed'], true)
  assert.equal(renderer.findByTestId('history-trend-0').props['aria-pressed'], false)
  assert.match(renderer.text('settings.section'), /\+300 B/)
  renderer.findByTestId('history-trend-0').props.onKeyDown({ key: ' ', preventDefault() {} })
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /-600 B/)
  renderer.disposeFactory()
})

test('趋势折线图仅在至少两条历史时显示，最近最多展示 30 条历史与本次，下拉仍保留全部历史', async () => {
  const system = {
    name: 'DSH', bytes: 100000, allocated: 100000, files: 100, dirs: 10,
    disk: { total: 500000, free: 300000, available: 250000 },
    categories: completeSystemCategories({ store: 100000 }),
    tree: { name: 'DSH', bytes: 100000, children: [{ name: '.pnpm-store', bytes: 100000, children: [] }] },
  }
  const latest = { scanId: 'trend-latest', scannedAt: '2026-12-21T02:00:00.000Z', eligibleBytes: 0, warnings: [], items: [], system }
  const entry = {
    scannedAt: '2026-12-21T01:00:00.000Z', bytes: 90000, allocated: 91000, eligibleBytes: 0, files: 90, dirs: 10,
    categories: completeCategoryMap({ store: 90000 }), folders: { '.pnpm-store': 90000 }, categoriesComplete: true, foldersComplete: true,
  }
  const oneHistory = createCleanupRenderer({ history: { latest, history: [entry] } })
  await openCleanupPage(oneHistory.renderer, false)
  assert.ok(oneHistory.renderer.findByTestId('cleanup-history-compare'))
  assert.equal(hasTestId(oneHistory.renderer, 'cleanup-history-baseline'), false)
  assert.equal(hasTestId(oneHistory.renderer, 'cleanup-history-trend'), false)
  assert.equal(hasTestId(oneHistory.renderer, 'cleanup-history-trend-detail'), false)
  oneHistory.renderer.disposeFactory()

  const manyHistory = Array.from({ length: 35 }, (_, index) => ({
    ...entry,
    scannedAt: new Date(Date.parse('2026-12-21T01:00:00.000Z') - index * 3600000).toISOString(),
    bytes: 90000 - index * 100,
  }))
  const many = createCleanupRenderer({ history: { latest, history: manyHistory } })
  await openCleanupPage(many.renderer, false)
  assert.equal(many.renderer.findByTestId('cleanup-history-baseline').children.flat().length, 35)
  const pointIds = many.renderer.findAllByTestIdPrefix('history-trend-')
    .map(node => node.props?.['data-testid'])
    .filter(id => /^history-trend-\d+$/.test(id))
  assert.equal(pointIds.length, 30)
  assert.ok(pointIds.includes('history-trend-0'))
  assert.ok(pointIds.includes('history-trend-29'))
  assert.equal(pointIds.includes('history-trend-30'), false)
  assert.ok(many.renderer.findByTestId('history-trend-current'))
  assert.equal(many.renderer.findByTestId('history-trend-current').props.onClick, undefined)
  assert.ok(many.renderer.findByTestId('history-trend-svg').props.style.minWidth >= 720)
  assert.equal(many.renderer.findByTestId('cleanup-history-trend-scroll').props.style.overflowX, 'auto')
  const lastAxisGroup = many.renderer.findByTestId('history-trend-xaxis').children.flat().at(-1)
  const lastAxisLabel = lastAxisGroup.children.at(-1)
  const trendSvg = many.renderer.findByTestId('history-trend-svg')
  const svgWidth = Number(String(trendSvg.props.viewBox).split(' ')[2])
  assert.equal(lastAxisLabel.props.textAnchor, 'end')
  assert.ok(lastAxisLabel.props.x <= svgWidth - 20, 'last date label stays inside the viewBox with right padding')
  assert.ok(many.renderer.findByTestId('history-trend-xaxis').children.flat().length <= 5,
    'long histories keep at most five time-axis labels')
  many.renderer.disposeFactory()

  // 六条数据在最小画布宽度下放不开全部标签，自动抽稀但保留首尾。
  const six = createCleanupRenderer({ history: { latest, history: manyHistory.slice(0, 5) } })
  await openCleanupPage(six.renderer, false)
  const sixLabels = six.renderer.findByTestId('history-trend-xaxis').children.flat()
  assert.ok(sixLabels.length < 6 && sixLabels.length >= 2, 'time-axis labels thin out on narrow canvases')
  assert.equal(sixLabels.at(-1).children.at(-1).props.textAnchor, 'end')
  assert.equal(nodeText(sixLabels.at(-1)).startsWith('本次'), true)
  six.renderer.disposeFactory()
})

test('趋势折线图使用动态纵轴与清晰时间标注，支持悬停/聚焦详情和键盘切换，且不显示 +0%', async () => {
  const baseline = {
    scannedAt: '2026-12-21T01:00:00.000Z', bytes: 100000, allocated: 100000, eligibleBytes: 100, files: 100, dirs: 10,
    categories: completeCategoryMap({ store: 100000 }), folders: { '.pnpm-store': 100000 },
    categoriesComplete: true, foldersComplete: true,
  }
  const previous = { ...baseline, scannedAt: '2026-12-21T00:00:00.000Z', bytes: 99000 }
  const latest = {
    scanId: 'trend-scale', scannedAt: '2026-12-21T02:00:00.000Z', eligibleBytes: 100, warnings: [], items: [],
    system: {
      name: 'DSH', bytes: 100100, allocated: 100100, files: 100, dirs: 10,
      disk: { total: 500000, free: 300000, available: 250000 },
      categories: completeSystemCategories({ store: 100100 }),
      tree: { name: 'DSH', bytes: 100100, children: [{ name: '.pnpm-store', bytes: 100100, children: [] }] },
    },
  }
  const { renderer } = createCleanupRenderer({ history: { latest, history: [baseline, previous] } })
  await openCleanupPage(renderer, false)
  const deltaBytes = () => nodeText(renderer.findByTestId('history-delta-bytes'))
  const detail = () => nodeText(renderer.findByTestId('cleanup-history-trend-detail'))
  assert.match(deltaBytes(), /\+100 B/)
  assert.doesNotMatch(deltaBytes(), /%/)
  const yLabels = renderer.findByTestId('history-trend-yaxis').children.flat().map(nodeText)
  assert.equal(yLabels.length, 3)
  assert.equal(yLabels.includes('0 B'), false, 'small changes use a zoomed dynamic range')
  const xAxis = nodeText(renderer.findByTestId('history-trend-xaxis'))
  assert.match(xAxis, /\d{2}-\d{2}.*\d{2}:\d{2}.*本次.*\d{2}:\d{2}/)
  assert.match(renderer.findByTestId('history-trend-line').props.d, /^M [\d.]+ [\d.]+ L [\d.]+ [\d.]+ L [\d.]+ [\d.]+$/)
  assert.match(detail(), /悬停.*Tab/)

  renderer.findByTestId('history-trend-1').props.onMouseEnter()
  await renderer.flush()
  assert.match(detail(), /历史记录.*96\.68 KB/)
  renderer.findByTestId('history-trend-1').props.onMouseLeave()
  await renderer.flush()
  assert.match(detail(), /Tab/)

  renderer.findByTestId('history-trend-1').props.onFocus()
  await renderer.flush()
  assert.match(detail(), /历史记录/)
  let prevented = false
  renderer.findByTestId('history-trend-1').props.onKeyDown({ key: 'Enter', preventDefault() { prevented = true } })
  await renderer.flush()
  assert.equal(prevented, true)
  assert.match(deltaBytes(), /\+1\.1 KB/)
  assert.equal(renderer.findByTestId('history-trend-1').props['aria-pressed'], true)
  renderer.findByTestId('history-trend-0').props.onKeyDown({ key: ' ', preventDefault() {} })
  await renderer.flush()
  assert.match(deltaBytes(), /\+100 B/)
  assert.equal(renderer.findByTestId('history-trend-0').props['aria-pressed'], true)
  assert.equal(renderer.findByTestId('history-trend-current').props.onClick, undefined)
  renderer.disposeFactory()
})

test('趋势纵轴与节点容量在 1.40 GiB 附近相差 5 MiB 时仍可区分', async () => {
  const gib = 1024 ** 3
  const mib = 1024 ** 2
  const baselineBytes = Math.round(1.4 * gib)
  const currentBytes = baselineBytes + 5 * mib
  const previous = {
    scannedAt: '2026-12-21T00:00:00.000Z', bytes: baselineBytes - mib, allocated: baselineBytes - mib, eligibleBytes: 0, files: 100, dirs: 10,
    categories: completeCategoryMap({ store: baselineBytes - mib }), folders: { '.pnpm-store': baselineBytes - mib },
    categoriesComplete: true, foldersComplete: true,
  }
  const baseline = { ...previous, scannedAt: '2026-12-21T01:00:00.000Z', bytes: baselineBytes, allocated: baselineBytes,
    categories: completeCategoryMap({ store: baselineBytes }), folders: { '.pnpm-store': baselineBytes } }
  const latest = {
    scanId: 'trend-precision', scannedAt: '2026-12-21T02:00:00.000Z', eligibleBytes: 0, warnings: [], items: [],
    system: {
      name: 'DSH', bytes: currentBytes, allocated: currentBytes, files: 100, dirs: 10,
      disk: { total: 8 * gib, free: 4 * gib, available: 3 * gib },
      categories: completeSystemCategories({ store: currentBytes }),
      tree: { name: 'DSH', bytes: currentBytes, children: [{ name: '.pnpm-store', bytes: currentBytes, children: [] }] },
    },
  }
  const { renderer } = createCleanupRenderer({ history: { latest, history: [baseline, previous] } })
  await openCleanupPage(renderer, false)
  const yLabels = renderer.findByTestId('history-trend-yaxis').children.flat().map(nodeText)
  assert.equal(yLabels.length, 3)
  assert.equal(new Set(yLabels).size, 3, 'all three Y ticks remain distinguishable near 1.40 GiB')
  assert.equal(yLabels.includes('1.4 GB'), false)
  const detail = () => nodeText(renderer.findByTestId('cleanup-history-trend-detail'))
  renderer.findByTestId('history-trend-0').props.onMouseEnter()
  await renderer.flush()
  assert.match(detail(), /1\.400 GB/)
  renderer.findByTestId('history-trend-0').props.onMouseLeave()
  renderer.findByTestId('history-trend-1').props.onMouseEnter()
  await renderer.flush()
  assert.match(detail(), /1\.399 GB/)
  assert.match(renderer.findByTestId('history-trend-current').props['aria-label'], /1\.405 GB/)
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

test('后台扫描仅提示，点击加载最新结果不触发扫描', async () => {
  const history = { latest: scanValue(), history: [] }
  const { renderer, calls } = createCleanupRenderer({ history })
  await renderer.load()
  await renderer.flush()
  assert.ok(renderer.findByTestId('overview-storage-card'))
  await renderer.advanceTimer(2200)
  assert.equal(calls.filter(([e]) => e === 'cleanup-history').length, 1)
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('空间清理').props.onClick()
  await renderer.flush()
  assert.equal(calls.filter(([e]) => e === 'cleanup-history').length, 2)
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-ai').length, 0)
  history.latest = { ...scanValue(), scanId: 'new', scannedAt: '2026-12-23T02:00:00Z' }
  await renderer.advanceTimer(60000)
  assert.ok(renderer.findByTestId('cleanup-load-latest'))
  assert.equal(calls.filter(([e]) => e === 'cleanup-history').length, 2)
  await renderer.findByTestId('cleanup-load-latest').props.onClick()
  await renderer.flush()
  assert.equal(hasTestId(renderer, 'cleanup-load-latest'), false)
  assert.equal(calls.filter(([e]) => e === 'cleanup-history').length, 3)
  assert.equal(calls.some(([e]) => e === 'cleanup-scan'), false)
  renderer.disposeFactory()
})

test('手动扫描可取消，取消后保留原报告、勾选和已选目标，不留下短轮询', async () => {
  let resolveScan
  const pending = new Promise(resolve => { resolveScan = resolve })
  let version = { scanId: 'scan-1', running: null }
  const { renderer, calls } = createCleanupRenderer({
    history: { latest: scanValue(), history: [] },
    version: () => ({ ok: true, value: version }),
    scanCall: () => pending,
  })
  try {
    await openCleanupPage(renderer, false)
    const priorStamp = nodeText(renderer.findByTestId('cleanup-scanned-at'))
    renderer.findByTestId('cleanup-check-restore-plan-orphans').props.onChange()
    await renderer.flush()
    renderer.findByTestId('cleanup-rescan').props.onClick()
    await renderer.flush()
    assert.ok(renderer.findByTestId('cleanup-scan-progress'))
    assert.equal(hasTestId(renderer, 'cleanup-scan-cancel'), false, 'wait for the host-issued running id')
    version = { scanId: 'scan-1', running: { id: 'run-1', background: false } }
    await renderer.advanceTimer(150)
    assert.equal(renderer.findByTestId('cleanup-scan-cancel').props.disabled, false)
    assert.match(nodeText(renderer.findByTestId('cleanup-scan-progress')), /正在扫描/)
    assert.doesNotMatch(nodeText(renderer.findByTestId('cleanup-scan-progress')), /后台定时/)
    assert.equal(renderer.findByTestId('cleanup-preview').props.disabled, true)
    assert.ok(renderer.pendingTimerDelays().includes(700))
    assert.ok(renderer.findByTestId('cleanup-list-card'), 'old report remains visible during scanning')
    version = { scanId: 'scan-1', running: null }
    renderer.findByTestId('cleanup-scan-cancel').props.onClick()
    await renderer.flush()
    assert.deepEqual(calls.find(([endpoint]) => endpoint === 'cleanup-scan-cancel')[1], { scanId: 'run-1' })
    assert.equal(renderer.findByTestId('cleanup-scan-cancel').props.disabled, true)
    assert.match(renderer.text(), /正在取消/)
    resolveScan(rpcError('scan-cancelled'))
    await renderer.flush()
    assert.match(nodeText(renderer.findByTestId('cleanup-scan-cancelled')), /已取消扫描，保留原报告/)
    assert.equal(renderer.findByTestId('cleanup-check-restore-plan-orphans').props.checked, true)
    assert.equal(renderer.findByTestId('cleanup-preview').props.disabled, false)
    assert.equal(hasTestId(renderer, 'cleanup-scan-progress'), false)
    assert.ok(renderer.findByTestId('cleanup-list-card'))
    assert.equal(nodeText(renderer.findByTestId('cleanup-scanned-at')), priorStamp)
    assert.equal(calls.filter(([endpoint]) => endpoint === 'cleanup-scan').length, 1)
    assert.equal(renderer.pendingTimerDelays().includes(700), false)
  } finally {
    renderer.disposeFactory()
  }
})

test('后台扫描显示可取消提示，取消后保留旧报告；新快照手动加载后才替换', async () => {
  let version = { scanId: 'scan-1', running: { id: 'bg-1', background: true } }
  const history = { latest: scanValue(), history: [], running: version.running }
  const { renderer, calls } = createCleanupRenderer({
    history,
    version: () => ({ ok: true, value: version }),
  })
  try {
    await openCleanupPage(renderer, false)
    const priorStamp = nodeText(renderer.findByTestId('cleanup-scanned-at'))
    assert.match(nodeText(renderer.findByTestId('cleanup-scan-progress')), /后台定时扫描中/)
    version = { scanId: 'scan-1', running: null }
    renderer.findByTestId('cleanup-scan-cancel').props.onClick()
    await renderer.flush()
    assert.deepEqual(calls.find(([endpoint]) => endpoint === 'cleanup-scan-cancel')[1], { scanId: 'bg-1' })
    await renderer.advanceTimer(700)
    assert.equal(hasTestId(renderer, 'cleanup-scan-progress'), false)
    assert.match(nodeText(renderer.findByTestId('cleanup-scan-cancelled')), /已取消扫描/)
    assert.equal(nodeText(renderer.findByTestId('cleanup-scanned-at')), priorStamp)
    history.latest = { ...scanValue(), scanId: 'scan-2', scannedAt: '2026-12-23T01:00:00Z' }
    version = { scanId: 'scan-2', running: { id: 'bg-2', background: true }, nextAt: 1900000000000 }
    await renderer.advanceTimer(60000)
    assert.ok(renderer.findByTestId('cleanup-load-latest'))
    assert.equal(nodeText(renderer.findByTestId('cleanup-scanned-at')), priorStamp, 'new background result is not loaded automatically')
    assert.match(nodeText(renderer.findByTestId('cleanup-scan-progress')), /后台定时扫描中/)
    // A new background scan is active, so loading waits until it finishes.
    assert.equal(renderer.findByTestId('cleanup-load-latest').props.disabled, true)
    version = { scanId: 'scan-2', running: null }
    await renderer.advanceTimer(700)
    await renderer.findByTestId('cleanup-load-latest').props.onClick()
    await renderer.flush()
    assert.notEqual(nodeText(renderer.findByTestId('cleanup-scanned-at')), priorStamp)
    assert.equal(hasTestId(renderer, 'cleanup-load-latest'), false)
    assert.equal(calls.filter(([endpoint]) => endpoint === 'cleanup-scan').length, 0)
  } finally {
    renderer.disposeFactory()
  }
})

test('系统扫描错误保留原报告并按错误码显示简明原因', async () => {
  for (const [code, pattern] of [['scan-timeout', /扫描超时，已保留原报告/], ['scan-limit', /资源限制.*保留原报告/], ['scan-busy', /已有扫描或高负载任务/], ['scan-incomplete', /不完整.*未更新原报告/]]) {
    const { renderer } = createCleanupRenderer({
      history: { latest: scanValue(), history: [] },
      scanCall: async () => rpcError(code),
    })
    try {
      await openCleanupPage(renderer, false)
      const priorStamp = nodeText(renderer.findByTestId('cleanup-scanned-at'))
      renderer.findByTestId('cleanup-rescan').props.onClick()
      await renderer.flush()
      assert.match(nodeText(renderer.findByTestId('cleanup-scan-error')), pattern)
      assert.ok(renderer.findByTestId('cleanup-list-card'))
      assert.equal(nodeText(renderer.findByTestId('cleanup-scanned-at')), priorStamp)
    } finally {
      renderer.disposeFactory()
    }
  }
})

test('没有旧报告时也能从后台扫描提示加载最新结果', async () => {
  let version = { scanId: null, running: { id: 'bg-empty', background: true } }
  const history = { latest: null, history: [], running: version.running }
  const { renderer, calls } = createCleanupRenderer({
    history,
    version: () => ({ ok: true, value: version }),
  })
  try {
    await openCleanupPage(renderer, false)
    assert.equal(hasTestId(renderer, 'cleanup-list-card'), false)
    assert.match(nodeText(renderer.findByTestId('cleanup-scan-progress')), /后台定时扫描中/)
    version = { scanId: 'fresh-1', running: null, nextAt: 1900000000000 }
    history.latest = { ...scanValue(), scanId: 'fresh-1' }
    await renderer.advanceTimer(700)
    assert.ok(renderer.findByTestId('cleanup-load-latest'))
    assert.equal(hasTestId(renderer, 'cleanup-list-card'), false, 'completion does not replace an empty page automatically')
    await renderer.findByTestId('cleanup-load-latest').props.onClick()
    await renderer.flush()
    assert.ok(renderer.findByTestId('cleanup-list-card'))
    assert.equal(hasTestId(renderer, 'cleanup-load-latest'), false)
    assert.equal(calls.filter(([endpoint]) => endpoint === 'cleanup-scan').length, 0)
  } finally {
    renderer.disposeFactory()
  }
})

test('旧宿主不支持运行标识或取消端点时仍可正常扫描，不显示取消入口', async () => {
  let resolves = 0
  let resolveScan
  const { renderer, calls } = createCleanupRenderer({
    version: () => ({ ok: false, error: 'unknown-endpoint' }),
    scanCall: () => new Promise(resolve => {
      resolveScan = resolve
    }),
  })
  try {
    await openCleanupPage(renderer, false)
    renderer.findByTestId('cleanup-rescan').props.onClick()
    await renderer.flush()
    await renderer.advanceTimer(150)
    assert.ok(calls.some(([endpoint]) => endpoint === 'cleanup-scan-version'))
    assert.equal(hasTestId(renderer, 'cleanup-scan-cancel'), false)
    resolveScan({ ok: true, value: { ...scanValue(), scanId: 'old-host-new' } })
    await renderer.flush()
    resolves += 1
    assert.equal(resolves, 1)
    assert.equal(calls.some(([endpoint]) => endpoint === 'cleanup-scan-cancel'), false)
    assert.equal(hasTestId(renderer, 'cleanup-scan-progress'), false)
    assert.ok(renderer.findByTestId('cleanup-list-card'))
  } finally {
    renderer.disposeFactory()
  }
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

test('回归修复：关闭定时扫描不卡过期时间、确认钮非危险红、状态与层级/英文标点/插件排行/趋势当前点均正确', async () => {
  const soonStart = Date.now() + 20 * 1000
  const settings = { enabled: true, intervalHours: 24, startAt: soonStart, retentionMode: 'count', retentionValue: 100 }
  const system = {
    name: 'DSH', bytes: 2000, allocated: 2200, files: 100, dirs: 10, skipped: 0, duplicates: 0,
    disk: { total: 5000, free: 3000, available: 2500 },
    categories: completeSystemCategories({ store: 1200, sessions: 800 }),
    tree: { name: 'DSH', bytes: 2000, children: [{ name: '.pnpm-store', bytes: 1200, children: [] }, { name: 'sessions', bytes: 800, children: [] }] },
    types: [], largest: [],
  }
  const items = [
    { id: 'projcache-all', group: 'cache', kind: 'files', bytes: 400, count: 2, folder: 'storages', available: true },
    { id: 'projcache-orphans', group: 'residue', kind: 'files', bytes: 100, count: 1, folder: 'storages', available: true },
    { id: 'market-logs', group: 'thirdparty', kind: 'files', bytes: 150, count: 1, folder: 'profiles', available: false, unavailableReason: 'active-work' },
  ]
  const plugins = {
    rows: [
      { name: 'dshmarket', cleanupIds: ['market-logs'], installs: [], dataBytes: 20, installBytes: 30, cacheBytes: 0, logBytes: 150 },
    ],
  }
  const historyList = [
    { scannedAt: '2026-12-21T01:00:00.000Z', bytes: 1900, allocated: 2000, eligibleBytes: 400, files: 95, dirs: 10, categories: completeCategoryMap({ store: 1100, sessions: 800 }), folders: { '.pnpm-store': 1100, sessions: 800 }, categoriesComplete: true, foldersComplete: true },
    { scannedAt: '2026-12-20T01:00:00.000Z', bytes: 1800, allocated: 1900, eligibleBytes: 300, files: 90, dirs: 10, categories: completeCategoryMap({ store: 1000, sessions: 800 }), folders: { '.pnpm-store': 1000, sessions: 800 }, categoriesComplete: true, foldersComplete: true },
  ]
  const latest = { scanId: 'reg-1', scannedAt: '2026-12-21T02:00:00.000Z', eligibleBytes: 400, warnings: [], items, system, plugins }
  const { renderer, calls } = createCleanupRenderer({
    history: { latest, history: historyList, settings },
  })
  await openCleanupPage(renderer, false)

  // 1) 布局层级：分布与历史同排，其后是全宽方块图与清理项目；不渲染 AI 解读。
  assert.equal(renderer.findAllByTestIdPrefix('cleanup-ai').length, 0)
  const fullText = renderer.text('settings.section')
  assert.ok(fullText.indexOf('空间分布') < fullText.indexOf('空间占用方块图'))
  assert.ok(fullText.indexOf('空间占用方块图') < fullText.indexOf('可清理项目'))
  assert.match(nodeText(renderer.findByTestId('system-right-panel')), /空间占用历史对比/)
  assert.match(fullText, /空间分布.*空间占用历史对比.*空间占用方块图.*可清理项目/s)
  // 可清理项目卡片有明确边框与表面背景
  assert.ok(renderer.findByTestId('cleanup-list-card').props.style.border)

  // 2) 趋势图「本次」节点支持悬停/聚焦查看详情，且保持不可点击
  const currentDot = renderer.findByTestId('history-trend-current')
  assert.equal(currentDot.props.onClick, undefined)
  assert.equal(currentDot.props.role, 'img')
  currentDot.props.onMouseEnter()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('cleanup-history-trend-detail')), /本次.*1\.95 KB/)
  currentDot.props.onMouseLeave()
  await renderer.flush()

  // 3) 关闭定时扫描：不展示间隔/时间输入框，确认按钮为 primary（非 danger），且即使原 startAt 在当前分钟内仍可顺利保存
  renderer.findByTestId('cleanup-settings-enabled').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('cleanup-settings-confirm').props['data-variant'], 'primary')
  assert.equal(hasTestId(renderer, 'cleanup-settings-interval'), false)
  assert.equal(hasTestId(renderer, 'cleanup-settings-time'), false)
  await renderer.findByTestId('cleanup-settings-confirm').props.onClick()
  await renderer.flush()
  const savedPayload = calls.find(([e]) => e === 'cleanup-settings-save')[1]
  assert.equal(savedPayload.enabled, false)
  assert.equal(savedPayload.startAt, undefined)
  assert.equal(renderer.findByTestId('cleanup-settings-enabled').props['aria-checked'], false)

  // 4) 不可用日志不得混入插件排行「用户数据」
  renderer.findByTestId('cleanup-plugin-ranking-toggle').props.onClick()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('cleanup-ranked-dshmarket')), /用户数据 20 B/)
  assert.doesNotMatch(nodeText(renderer.findByTestId('cleanup-ranked-dshmarket')), /用户数据 170 B/)

  // 5) 同时勾选孤儿与全部会话缓存时展示「已包含在全部会话缓存中」提示，切目标再切回保留分类展开态
  renderer.findByTestId('cleanup-select-all').props.onClick()
  renderer.findByTestId('project-category-store').props.onClick()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('cleanup-item-projcache-orphans')), /已包含在全部会话缓存中/)
  renderer.findByTestId('cleanup-target').props.onChange({ target: { value: 'project' } })
  await renderer.flush()
  renderer.findByTestId('cleanup-target').props.onChange({ target: { value: 'system' } })
  await renderer.flush()
  assert.ok(renderer.findByTestId('project-category-detail'), 'category detail preserved across target switch')

  // 6) 英文界面不含硬编码中文标点
  renderer.setLocale('en')
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('cleanup-preview')), /Review cleanup \(400 B\)/)
  assert.doesNotMatch(nodeText(renderer.findByTestId('cleanup-preview')), /[（）]/)
  renderer.disposeFactory()
})

test('回归修复：全失败提交保留原报告；手动扫描遇忙不清除后台扫描态；后台扫描期间确认弹层禁确认但允许取消', async () => {
  let version = { scanId: 'scan-1', running: { id: 'bg-9', background: true } }
  const { renderer } = createCleanupRenderer({
    history: { latest: scanValue(), history: [], running: version.running },
    version: () => ({ ok: true, value: version }),
    scanCall: async () => rpcError('scan-busy'),
  })
  await openCleanupPage(renderer, false)
  // 后台扫描进行中：进度条和取消按钮可见
  assert.ok(renderer.findByTestId('cleanup-scan-progress'))
  assert.ok(renderer.findByTestId('cleanup-scan-cancel'))
  // 后台扫描结束后先打开确认弹窗，再模拟新后台扫描启动
  version = { scanId: 'scan-1', running: null }
  await renderer.advanceTimer(700)
  renderer.findByTestId('cleanup-check-restore-plan-orphans').props.onChange()
  await renderer.flush()
  await renderer.findByTestId('cleanup-preview').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('cleanup-confirm').props.disabled, false)
  version = { scanId: 'scan-1', running: { id: 'bg-10', background: true } }
  await renderer.advanceTimer(60000)
  assert.equal(renderer.findByTestId('cleanup-confirm').props.disabled, true)
  assert.equal(renderer.findByTestId('cleanup-cancel').props.disabled, false)
  renderer.findByTestId('cleanup-cancel').props.onClick()
  await renderer.flush()
  assert.equal(hasTestId(renderer, 'cleanup-confirm-modal'), false)
  renderer.disposeFactory()

  // 全部条目失败的清理提交不清空原扫描视图
  const allFail = createRenderer(async (_, endpoint) => {
    if (endpoint === 'health') return { ok: true, value: {} }
    if (endpoint === 'cleanup-history') return { ok: true, value: { latest: scanValue(), history: [] } }
    if (endpoint === 'cleanup-plan') return { ok: true, value: { planId: 'p1', expiresAt: '2099-01-01T00:00:00Z', totalBytes: 1024, items: [{ id: 'restore-plan-orphans', group: 'residue', kind: 'files', bytes: 1024, count: 1, consequence: 'cleanup.consequence.restore-plan-orphans' }] } }
    if (endpoint === 'cleanup-commit') return { ok: true, value: { totalFreedBytes: 0, results: [{ id: 'restore-plan-orphans', ok: false, freedBytes: 0, count: 0, error: 'item-changed' }] } }
    return { ok: true, value: {} }
  }, { featureSettings: { modelUsage: false, quotaLookup: false, backupMaintenance: false, taskNotifications: false, healthDiagnostics: false, sessionManager: false, skillManager: false, subagentRoute: false } })
  await openCleanupPage(allFail, false)
  allFail.findByTestId('cleanup-check-restore-plan-orphans').props.onChange()
  await allFail.flush()
  await allFail.findByTestId('cleanup-preview').props.onClick()
  await allFail.flush()
  await allFail.findByTestId('cleanup-confirm').props.onClick()
  await allFail.flush()
  assert.ok(allFail.findByTestId('cleanup-result'))
  assert.ok(allFail.findByTestId('cleanup-list-card'), 'all-failed commit retains the current scan list')
  allFail.disposeFactory()
})
