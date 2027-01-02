import { createRenderer } from './client-renderer.js'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { MODEL_WRITE_SCOPES } from '../model-workbench-settings.js'
import {
  LEGACY_OVERVIEW_LAYOUT,
  legacyOverviewStorage,
  rpcError,
  chartTooltipText,
  openHealthPage,
  facadeReact,
  featureSettingsFactory,
  openSettingsShortcuts,
  stubPanelRpc,
  openQuotaCardConfig,
  createSkillsRpcFixture,
  baseSkillRenderer,
  sessionManagerRenderer,
  SESSION_LIST_VALUE,
  createSessionRpcMock,
  clickSessionRowAction,
  testSettingsNavRpc,
  MODELS3_SCHEMA,
  MODELS3_SNAPSHOT,
  MODELS3_OPEN_CPA,
  MODELS3_OPEN_BUILTIN,
  MODELS3_OPEN_RELAY2,
  models3Fixture,
  models3Calls,
  settle,
  openModelsPage,
  openModelsRoute,
  openModelsModel,
  nodeText,
  byAria,
  openMaxTokensHelp,
  labelCheckbox,
  latestRowButton,
  subtreeHas,
  deepFind,
  deepFindId,
  deepFindAria,
  deepText,
  deepLabelCheckbox,
  deepButton,
  idNode,
  openSessionManagerList,
  mainPanelLayout,
  MAIN_PANEL_SLOT_SPEC,
  mainPanelRpc,
  assertPlainModelName,
} from './helpers/client-test-helpers.js'

test('configuration has no standalone key page; provider menu only resets matching model fetches', async () => {
  const scope = { provider: 'cpa', kind: 'openai-completions', purpose: 'models', ref: 'API_KEY', target: 'https://example.org/#credential-target=' + 'a'.repeat(64) }
  const revoked = []
  const { rpc, calls } = models3Fixture({
    'models3-open': { ok: true, value: { ...MODELS3_OPEN_CPA, credentialAuthorization: { ...scope, granted: true } } },
    'credential-grants': { ok: true, value: [
      { ...scope, purpose: 'quota', id: 'quota' }, { ...scope, provider: 'other', id: 'other' },
      { ...scope, target: 'https://other.example', id: 'changed' }, { ...scope, id: 'row-1' },
    ] },
    'credential-grant-revoke': payload => { revoked.push(payload.id); return { ok: true, value: [] } },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('config-tab-grants'), false)
  assert.doesNotMatch(renderer.text('settings.section'), /高级设置|密钥使用管理/)
  await openModelsRoute(renderer, 'cpa')
  assert.equal(models3Calls(calls, 'credential-grants').length, 0)
  for (const action of ['cancel', 'confirm']) {
    renderer.findByTestId('model-route-menu').props.onClick()
    await settle(renderer)
    renderer.findByTestId('model-reset-discovery').props.onClick()
    await settle(renderer)
    assert.match(renderer.text('settings.section'), /API_KEY.*example.org/)
    assert.doesNotMatch(renderer.text('settings.section'), /credential-target/)
    assert.deepEqual(revoked, [])
    deepFindId(renderer, 'model-reset-' + action).props.onClick()
    await settle(renderer)
  }
  assert.deepEqual(revoked, ['row-1'])
  renderer.findByTestId('model-route-menu').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-reset-discovery'), false)
  assert.match(renderer.text('settings.section'), /下次获取模型列表时将重新确认/)
  renderer.disposeFactory()
})

test('settings nav order: invalid localStorage arrays fall back as a whole', async () => {
  const initialSlots = {
    'settings.section': [
      { options: { id: 'general', order: 0, label: () => '通用' }, component: () => null },
      { options: { id: 'models', order: 10, label: () => '模型' }, component: () => null },
      { options: { id: 'plugins', order: 30, label: () => '插件' }, component: () => null },
    ],
  }
  const renderer = createRenderer(testSettingsNavRpc, {
    initialSlots,
    initialStorage: {
      'dsh-service-settings-nav-order': JSON.stringify(['plugins', 'bad/id', 'general']),
      'dsh-service-settings-nav-hidden': JSON.stringify(['models', 42]),
    },
  })
  await renderer.load()
  const entries = renderer.slots.entries('settings.section')
  assert.ok(entries.some((entry) => entry.options.id === 'models'), 'one invalid member must discard the whole hidden preference')
  const sorted = [...entries].sort((a, b) => a.options.order - b.options.order).map((entry) => entry.options.id)
  assert.deepEqual(sorted.slice(0, 3), ['general', 'models', 'plugins'], 'one invalid member must discard the whole order preference')
})

test('settings nav order: entries() maps orders from localStorage and filters hidden items', async () => {
  const initialSlots = {
    'settings.section': [
      { options: { id: 'general', order: 0, label: () => '通用' }, component: () => null },
      { options: { id: 'models', order: 10, label: () => '模型' }, component: () => null },
      { options: { id: 'plugins', order: 30, label: () => '插件' }, component: () => null },
      { options: { id: 'archived-sessions', order: 40, label: () => '已归档会话' }, component: () => null },
    ],
  }
  const renderer = createRenderer(testSettingsNavRpc, {
    initialSlots,
    initialStorage: {
      'dsh-service-settings-nav-order': JSON.stringify(['plugins', 'dsh-service', 'general']),
      'dsh-service-settings-nav-hidden': JSON.stringify(['archived-sessions', 'dsh-service']),
    },
  })
  await renderer.load()
  const entries = renderer.slots.entries('settings.section')
  const ids = entries.map((e) => e.options.id)
  assert.ok(ids.includes('plugins'))
  assert.ok(ids.includes('dsh-service'))
  assert.ok(ids.includes('general'))
  assert.ok(ids.includes('models'))
  assert.ok(!ids.includes('archived-sessions'), 'archived-sessions should be filtered out')

  // Sorted by order (matching DSH shell behavior)
  const sorted = [...entries].sort((a, b) => a.options.order - b.options.order).map((e) => e.options.id)
  assert.deepEqual(sorted.slice(0, 3), ['plugins', 'dsh-service', 'general'])
  // Unlisted models should be at the end
  assert.equal(sorted[3], 'models')

  // 工厂卸载时必须注销包装期间转发给原生 Slot 的订阅，不能只清插件自己的监听集合。
  const nativeSubscriptionsBefore = renderer.slotSubscriptionCount('settings.section')
  renderer.slots.subscribe('settings.section', () => {})
  assert.equal(renderer.slotSubscriptionCount('settings.section'), nativeSubscriptionsBefore + 1)
  renderer.disposeFactory()
  assert.equal(renderer.slotSubscriptionCount('settings.section'), nativeSubscriptionsBefore)
})

test('settings nav order: management page allows reordering, toggling visibility, and resetting', async () => {
  const initialSlots = {
    'settings.section': [
      { options: { id: 'general', order: 0, label: () => '通用' }, component: () => null },
      { options: { id: 'models', order: 10, label: () => '模型' }, component: () => null },
      { options: { id: 'plugins', order: 30, label: () => '插件' }, component: () => null },
    ],
  }
  const renderer = createRenderer(testSettingsNavRpc, {
    initialSlots,
  })
  await renderer.load()

  // Subscribe to settings.section
  let notifiedCount = 0
  renderer.slots.subscribe('settings.section', () => { notifiedCount += 1 })
  const v1 = renderer.slots.getVersion('settings.section')

  // Navigate to Configuration -> Settings Nav tab
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  const navTab = renderer.findByTestId('config-tab-navOrder')
  assert.ok(navTab)
  await navTab.props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('config-tab-navOrder').props['aria-selected'], 'true')
  assert.ok(renderer.hasTest('config-nav-order-page'))
  assert.deepEqual(renderer.findByTestId('nav-order-workspace').children.map(child => child.props['data-testid']), ['nav-order-preview', 'nav-order-list'])
  assert.equal(renderer.findByTestId('nav-order-title').children[0], '设置栏标签排序与显隐')
  assert.match(renderer.text('settings.section'), /设置栏标签排序与显隐.*恢复默认排序.*保存排序/)
  // 管理页不再出现操作说明行（拖拽/箭头/显隐提示），页头只留标题 + 操作按钮。
  assert.doesNotMatch(renderer.text('settings.section'), /可通过拖拽|调整标签顺序|隐藏不常用标签/)

  // All entries present
  assert.ok(renderer.hasTest('nav-order-item-general'))
  assert.ok(renderer.hasTest('nav-order-item-models'))
  assert.ok(renderer.hasTest('nav-order-item-plugins'))
  assert.ok(renderer.hasTest('nav-order-item-dsh-service'))
  const navOrderIndex = renderer.findByTestId('nav-order-item-models').children[0].children[1]
  assert.equal(navOrderIndex.props.style.width, '2ch')
  assert.equal(navOrderIndex.props.style.textAlign, 'end')
  const preview = () => renderer.findAllByTestIdPrefix('nav-preview-').map(node => node.props['data-testid'].slice('nav-preview-'.length))
  assert.ok(preview().includes('plugins'))

  // dsh-service visibility toggle is disabled
  const dshToggle = renderer.findByTestId('nav-order-toggle-dsh-service')
  assert.equal(dshToggle.props.disabled, true)

  // Move models down
  const modelsDown = renderer.findByTestId('nav-order-down-models')
  assert.ok(modelsDown)
  await modelsDown.props.onClick({ stopPropagation() {} })
  await renderer.flush()

  // Verify subscriber was notified and version bumped
  assert.ok(notifiedCount > 0)
  assert.ok(renderer.slots.getVersion('settings.section') > v1)

  // Verify storage was updated
  const storedOrder = JSON.parse(globalThis.localStorage.getItem('dsh-service-settings-nav-order'))
  assert.ok(Array.isArray(storedOrder))
  assert.ok(storedOrder.indexOf('models') > 0)
  assert.deepEqual(preview(), storedOrder)

  // Toggle visibility of plugins
  const pluginsToggle = renderer.findByTestId('nav-order-toggle-plugins')
  assert.equal(pluginsToggle.props['aria-checked'], 'true')
  await pluginsToggle.props.onClick({ stopPropagation() {} })
  await renderer.flush()

  const storedHidden = JSON.parse(globalThis.localStorage.getItem('dsh-service-settings-nav-hidden'))
  assert.ok(storedHidden.includes('plugins'))
  assert.deepEqual(preview(), storedOrder.filter(id => id !== 'plugins'))

  // Verify entries() in slots filtered plugins out
  const entriesAfterHide = renderer.slots.entries('settings.section')
  assert.ok(!entriesAfterHide.some((e) => e.options.id === 'plugins'))

  // Click Save
  const saveBtn = renderer.findByTestId('nav-order-save')
  await saveBtn.props.onClick()
  await renderer.flush()
  assert.ok(renderer.hasTest('nav-order-saved-tip'))

  // Reset to default
  const resetBtn = renderer.findByTestId('nav-order-reset')
  await resetBtn.props.onClick()
  await renderer.flush()

  assert.equal(globalThis.localStorage.getItem('dsh-service-settings-nav-order'), null)
  assert.equal(globalThis.localStorage.getItem('dsh-service-settings-nav-hidden'), null)
  const entriesAfterReset = renderer.slots.entries('settings.section')
  assert.ok(entriesAfterReset.some((e) => e.options.id === 'plugins'))
})

test('settings nav order: backend sync on startup and local migration', async () => {
  const rpcCalls = []
  let remoteConfig = { order: ['models', 'general', 'dsh-service'], hidden: ['plugins'] }

  const syncRpc = async (channel, endpoint, payload) => {
    rpcCalls.push({ endpoint, payload })
    // 本测试只裁决 settingsNav 区块：其余区块（如概览组件布局，挂载即拉取）一律回空值、不碰远端状态。
    if (endpoint === 'config-get') {
      return { ok: true, value: payload?.section === 'settingsNav' ? remoteConfig : null }
    }
    if (endpoint === 'config-set') {
      if (payload?.section === 'settingsNav') remoteConfig = payload.value
      return { ok: true, value: payload?.section === 'settingsNav' ? remoteConfig : null }
    }
    return testSettingsNavRpc(channel, endpoint)
  }

  const initialSlots = {
    'settings.section': [
      { options: { id: 'general', order: 0, label: () => '通用' }, component: () => null },
      { options: { id: 'models', order: 10, label: () => '模型' }, component: () => null },
      { options: { id: 'plugins', order: 30, label: () => '插件' }, component: () => null },
    ],
  }

  // 1. 启动时从后端同步配置并覆盖本地
  const renderer = createRenderer(syncRpc, { initialSlots })
  await renderer.load()
  await renderer.flush()

  // 验证 config-get 被调用
  assert.ok(rpcCalls.some((c) => c.endpoint === 'config-get' && c.payload?.section === 'settingsNav'))

  // 验证 entries() 已经应用了后端的排序与隐藏（plugins 隐藏，models 在前）
  const entries = renderer.slots.entries('settings.section')
  assert.ok(!entries.some((e) => e.options.id === 'plugins'), 'plugins should be hidden per backend config')
  const sorted = [...entries].sort((a, b) => a.options.order - b.options.order).map((e) => e.options.id)
  assert.deepEqual(sorted, ['models', 'general', 'dsh-service'])

  // 2. 验证本地已有配置但后端为空时（首次自动迁移）
  rpcCalls.length = 0
  remoteConfig = null
  const rendererMigrate = createRenderer(syncRpc, {
    initialSlots,
    initialStorage: {
      'dsh-service-settings-nav-order': JSON.stringify(['general', 'plugins', 'dsh-service']),
      'dsh-service-settings-nav-hidden': JSON.stringify(['models']),
    },
  })
  await rendererMigrate.load()
  await rendererMigrate.flush()

  // 验证 config-set 被调用以迁移本地配置
  const migrateCall = rpcCalls.find((c) => c.endpoint === 'config-set' && c.payload?.section === 'settingsNav')
  assert.ok(migrateCall, 'should auto-migrate local settings to backend')
  assert.equal(migrateCall.payload.section, 'settingsNav')
  assert.deepEqual(migrateCall.payload.value, {
    order: ['general', 'plugins', 'dsh-service'],
    hidden: ['models'],
  })
})

test('overview widgets layout: seed only new browser stores and only sync shortcuts', async () => {
  const key = 'dsh-service-overview-widgets'
  const writes = []
  const remote = { order: ['storage'], enabled: { usageTrend: true }, spans: { runtime: 2 }, shortcuts: ['providers'] }
  const rpc = async (_, endpoint, payload) => {
    if (payload?.section !== 'overviewWidgets') return { ok: false }
    if (endpoint === 'config-set') writes.push(payload.value)
    return { ok: true, value: remote }
  }
  const open = async initialStorage => {
    const renderer = createRenderer(rpc, { initialStorage })
    await renderer.load()
    await settle(renderer)
    return renderer
  }
  const saved = () => JSON.parse(localStorage.getItem(key))
  const first = await open({ [key]: JSON.stringify({ order: ['runtime', 'usageTrend'], spans: { runtime: 1 } }) })
  first.findByTestId('overview-customize-toggle').props.onClick()
  await first.flush()
  first.findByTestId('overview-widget-toggle-usageTrend').props.onClick({ stopPropagation() {} })
  await first.flush()
  const snapshot = localStorage.getItem(key)
  assert.equal(saved().order[0], 'runtime')
  assert.equal(saved().spans.runtime, 1)
  assert.equal(saved().enabled.usageTrend, false)
  assert.deepEqual(saved().shortcuts, ['providers'])
  first.disposeFactory()
  const second = await open({})
  assert.equal(saved().order[0], 'storage')
  assert.equal(saved().spans.runtime, 2)
  assert.equal(saved().enabled.usageTrend, true)
  second.disposeFactory()
  const reopened = await open({ [key]: snapshot })
  assert.equal(localStorage.getItem(key), snapshot)
  reopened.findByTestId('overview-customize-toggle').props.onClick()
  await reopened.flush()
  reopened.findByTestId('overview-customize-reset').props.onClick()
  await reopened.flush()
  assert.equal(saved().spans.runtime, 3)
  assert.deepEqual(saved().shortcuts, ['providers'])
  assert.deepEqual(writes, [])
  reopened.disposeFactory()
})

test('overview waits for the initial server layout before scheduling hidden cards', async () => {
  let resolveRead
  const delayed = new Promise(resolve => { resolveRead = resolve })
  const renderer = createRenderer(async (_, endpoint, payload) => payload?.section === 'overviewWidgets' && endpoint === 'config-get' ? delayed : { ok: false })
  await renderer.load()
  await renderer.flush()
  const scheduled = () => renderer.pendingTimerDelays().filter(ms => ms === 2200 || ms === 2500)
  assert.deepEqual(scheduled(), [])
  resolveRead({ ok: true, value: { enabled: { storage: false, gitActivity: false, usage: false, usageTrend: false } } })
  await settle(renderer)
  assert.deepEqual(scheduled(), [])
  assert.equal(renderer.hasTest('overview-card-storage'), false)
  renderer.disposeFactory()
})

test('overview fallback ignores a late server layout after local reset and survives reopening', async () => {
  const key = 'dsh-service-overview-widgets'
  let resolveRead
  const delayed = new Promise(resolve => { resolveRead = resolve })
  const rpc = async (_, endpoint, payload) => payload?.section === 'overviewWidgets' && endpoint === 'config-get' ? delayed : { ok: false }
  const renderer = createRenderer(rpc)
  await renderer.load()
  await renderer.flush()
  renderer.findByTestId('overview-customize-toggle').props.onClick()
  await renderer.flush()
  renderer.findByTestId('overview-customize-reset').props.onClick()
  await renderer.flush()
  resolveRead({ ok: true, value: { order: ['runtime'], spans: { runtime: 1 } } })
  await settle(renderer)
  const snapshot = localStorage.getItem(key)
  assert.equal(JSON.parse(snapshot).spans.runtime, 3)
  renderer.disposeFactory()
  const reopened = createRenderer(rpc, { initialStorage: { [key]: snapshot } })
  await reopened.load()
  await settle(reopened)
  assert.equal(localStorage.getItem(key), snapshot)
  reopened.disposeFactory()
})

test('settings nav order: backend sync retries after failure and re-pushes pending writes', async () => {
  const rpcCalls = []
  let configGetShouldFail = true
  let remoteConfig = null
  let configSetShouldFail = false

  const syncRpc = async (channel, endpoint, payload) => {
    rpcCalls.push({ endpoint, payload })
    // 其余区块（概览组件布局）不参与本测试裁决：回空值即可，不碰远端状态与失败开关。
    if (payload?.section !== 'settingsNav') {
      if (endpoint === 'config-get') return { ok: true, value: null }
      if (endpoint === 'config-set') return { ok: true, value: null }
    }
    if (endpoint === 'config-get') {
      if (configGetShouldFail) throw new Error('host restarting')
      return { ok: true, value: remoteConfig }
    }
    if (endpoint === 'config-set') {
      if (configSetShouldFail) throw new Error('host restarting')
      remoteConfig = payload.value
      return { ok: true, value: remoteConfig }
    }
    return testSettingsNavRpc(channel, endpoint)
  }

  const initialSlots = {
    'settings.section': [
      { options: { id: 'general', order: 0, label: () => '通用' }, component: () => null },
      { options: { id: 'models', order: 10, label: () => '模型' }, component: () => null },
      { options: { id: 'plugins', order: 30, label: () => '插件' }, component: () => null },
    ],
  }

  // 1. 首次拉取失败（宿主重启窗口）：本地配置保留，下次打开面板重试成功并应用后端配置
  const renderer = createRenderer(syncRpc, {
    initialSlots,
    initialStorage: {
      'dsh-service-settings-nav-order': JSON.stringify(['plugins', 'dsh-service', 'general']),
    },
  })
  await renderer.load()
  await renderer.flush()
  assert.deepEqual(
    JSON.parse(globalThis.localStorage.getItem('dsh-service-settings-nav-order')),
    ['plugins', 'dsh-service', 'general'],
    'local config must survive a failed backend pull',
  )

  configGetShouldFail = false
  remoteConfig = { order: ['models', 'general', 'dsh-service'], hidden: [] }
  renderer.unmount('settings.section')
  renderer.mount('settings.section')
  await renderer.flush()
  assert.deepEqual(
    JSON.parse(globalThis.localStorage.getItem('dsh-service-settings-nav-order')),
    ['models', 'general', 'dsh-service'],
    'retry after remount should apply the backend config',
  )

  // 2. 写后端失败挂 pending：下次打开面板时自动重推本地配置
  rpcCalls.length = 0
  configSetShouldFail = true
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('config-tab-navOrder').props.onClick()
  await renderer.flush()
  const saveCallsBefore = rpcCalls.filter((c) => c.endpoint === 'config-set').length
  await renderer.findByTestId('nav-order-save').props.onClick()
  await renderer.flush()
  assert.equal(rpcCalls.filter((c) => c.endpoint === 'config-set').length, saveCallsBefore + 1, 'failed write still attempted once')

  configSetShouldFail = false
  renderer.unmount('settings.section')
  renderer.mount('settings.section')
  await renderer.flush()
  const setCalls = rpcCalls.filter((c) => c.endpoint === 'config-set')
  assert.equal(setCalls.length, saveCallsBefore + 2, 'pending write should be re-pushed on next panel open')
  assert.deepEqual(remoteConfig, {
    order: ['models', 'general', 'dsh-service', 'plugins'],
    hidden: [],
  }, 're-pushed value must match the local display order')
})

test('settings nav order: ok:false pulls retry and pending local writes win over stale remote data', async () => {
  const rpcCalls = []
  let configGetMode = 'error-response'
  let configSetShouldFail = false
  let remoteConfig = { order: ['models', 'general', 'dsh-service'], hidden: ['plugins'] }
  const syncRpc = async (channel, endpoint, payload) => {
    rpcCalls.push({ endpoint, payload })
    // 其余区块（概览组件布局）不参与本测试裁决：回空值即可，不碰远端状态。
    if (payload?.section !== 'settingsNav') {
      if (endpoint === 'config-get') return { ok: true, value: null }
      if (endpoint === 'config-set') return { ok: true, value: null }
    }
    if (endpoint === 'config-get') {
      if (configGetMode === 'error-response') return { ok: false, error: 'restarting' }
      return { ok: true, value: remoteConfig }
    }
    if (endpoint === 'config-set') {
      if (configSetShouldFail) return { ok: false, error: 'restarting' }
      remoteConfig = payload.value
      return { ok: true, value: remoteConfig }
    }
    return testSettingsNavRpc(channel, endpoint)
  }
  const initialSlots = {
    'settings.section': [
      { options: { id: 'general', order: 0, label: () => '通用' }, component: () => null },
      { options: { id: 'models', order: 10, label: () => '模型' }, component: () => null },
      { options: { id: 'plugins', order: 30, label: () => '插件' }, component: () => null },
    ],
  }
  const localOrder = ['plugins', 'dsh-service', 'general', 'models']
  const renderer = createRenderer(syncRpc, {
    initialSlots,
    initialStorage: { 'dsh-service-settings-nav-order': JSON.stringify(localOrder) },
  })
  await renderer.load()
  await renderer.flush()
  assert.equal(rpcCalls.filter((call) => call.endpoint === 'config-get' && call.payload?.section === 'settingsNav').length, 1)

  // ok:false 不是成功同步：下一次打开必须重试。
  configGetMode = 'success'
  renderer.unmount('settings.section')
  renderer.mount('settings.section')
  await renderer.flush()
  assert.equal(rpcCalls.filter((call) => call.endpoint === 'config-get' && call.payload?.section === 'settingsNav').length, 2)

  // 独立实例制造真实竞态：首次拉取失败（backendSynced=false），随后本地写失败挂 pending；
  // 下次拉取成功拿到旧远端时，本地 pending 必须优先重推，不能被旧值覆盖。
  configGetMode = 'error-response'
  configSetShouldFail = false
  remoteConfig = { order: ['models', 'general', 'dsh-service'], hidden: [] }
  const pendingRenderer = createRenderer(syncRpc, { initialSlots })
  await pendingRenderer.load()
  await pendingRenderer.flush()
  await pendingRenderer.findButton('配置').props.onClick()
  await pendingRenderer.flush()
  await pendingRenderer.findByTestId('config-tab-navOrder').props.onClick()
  await pendingRenderer.flush()
  const pendingLocal = { order: ['general', 'models', 'plugins', 'dsh-service'], hidden: ['plugins'] }
  configSetShouldFail = true
  await pendingRenderer.findByTestId('nav-order-toggle-plugins').props.onClick({ stopPropagation() {} })
  await pendingRenderer.flush()
  await pendingRenderer.findByTestId('nav-order-save').props.onClick()
  await pendingRenderer.flush()
  configSetShouldFail = false
  configGetMode = 'success'
  pendingRenderer.unmount('settings.section')
  pendingRenderer.mount('settings.section')
  await pendingRenderer.flush()
  assert.deepEqual(remoteConfig, pendingLocal, 'stale remote data must not overwrite a pending local write')
})

// ─── v1.8 模型厂家/渠道图标 ──────────────────────────────────
// 覆盖面：纯解析（精确表 / 前缀别名 / 分段兜底 / 未命中回落）、tier 与 data-URI
// 生成、CSS 两组门（窄态替换 + 未适配零规则）、以及 DOM 层「命中挂属性 / 未命中
// 摘属性」与 effect 析构对称。

test('model provider icons: exact table, prefix aliases, segment fallback, and unmapped providers resolve to null', async () => {
  const renderer = createRenderer(async () => { throw new Error('no rpc expected') })
  await renderer.load()
  const icons = renderer.moduleExports().modelProviderIcons
  assert.equal(typeof icons.resolve, 'function')

  // ① 内置 provider 精确命中（含区域/计费变体共享同一 slug）
  assert.equal(icons.resolve('openai').slug, 'openai')
  assert.equal(icons.resolve('openai-codex').slug, 'openai')
  assert.equal(icons.resolve('anthropic').slug, 'anthropic')
  assert.equal(icons.resolve('google').slug, 'gemini')
  assert.equal(icons.resolve('google-vertex').slug, 'vertexai')
  assert.equal(icons.resolve('amazon-bedrock').slug, 'bedrock')
  assert.equal(icons.resolve('azure-openai-responses').slug, 'azure')
  assert.equal(icons.resolve('github-copilot').slug, 'github')
  assert.equal(icons.resolve('zai-codeinting-cn'.replace('codeinting', 'coding')).slug, 'zhipu')
  assert.equal(icons.resolve('xiaomi-token-plan-ams').slug, 'xiaomi')
  assert.equal(icons.resolve('qwen-token-plan-individual').slug, 'qwen')
  assert.equal(icons.resolve('kimi-coding').slug, 'kimi')
  // Cline（编码工具品牌）：单色档；图形为「机器人头 + 天线」两条路径，眼睛靠子路径
  // 绕向挖空（上游把 fill-rule 写在根标签，生成期已保留进图形本体，见 docs-static 用例）。
  assert.equal(icons.resolve('cline').slug, 'cline')
  assert.equal(icons.resolve('Cline').slug, 'cline')
  assert.equal(icons.resolve('cline').spec.c, 0, 'Cline mark must be mono tier (currentColor source)')
  assert.equal((icons.resolve('cline').spec.m.match(/<path/g) || []).length, 2, 'Cline mark draws head + antenna as two paths')

  // ② 自定义渠道名走前缀/别名（本机真实值）
  assert.equal(icons.resolve('opencode-goo').slug, 'opencode')
  assert.equal(icons.resolve('opencode-go-f').slug, 'opencode')
  assert.equal(icons.resolve('openrouter-f').slug, 'openrouter')
  assert.equal(icons.resolve('siliconflow').slug, 'siliconcloud')
  // Cline 的自定义后缀渠道名（分隔符限定 - _ .，'clinet-x' 这类不算）
  assert.equal(icons.resolve('cline-official').slug, 'cline')
  assert.equal(icons.resolve('cline.pro').slug, 'cline')

  // ③ 大小写与空白归一
  assert.equal(icons.resolve('  OpenAI  ').slug, 'openai')
  assert.equal(icons.resolve('DeepSeek').slug, 'deepseek')

  // ③b 图标库未收录、本地手绘的品牌（CUSTOM_SVG）：Command Code（commandcode.ai）
  assert.equal(icons.resolve('command-goat').slug, 'commandcode')
  assert.equal(icons.resolve('commandcode').slug, 'commandcode')
  assert.equal(icons.resolve('command-code').slug, 'commandcode')
  assert.equal(icons.resolve('Command-Code').slug, 'commandcode')
  // 手绘的是 ⌘ 符号线条（stroke，无填充）：mono 档靠 alpha 出形，必须是 0 档
  assert.equal(icons.resolve('command-goat').spec.c, 0, 'custom Command Code mark must be mono (stroke silhouette)')

  // ③c CLIProxyAPI（CPA）手绘标：外框为内凹菱形，中心为水平镜像反转的 OpenAI 花瓣漩涡
  assert.equal(icons.resolve('cliproxy').slug, 'cliproxy')
  const cpaSpec = icons.resolve('cliproxy').spec
  assert.equal(cpaSpec.c, 0, 'cliproxy mark must be mono tier (c: 0) following currentColor')
  assert.ok(cpaSpec.m.includes('scale(-0.835, 0.835)'), 'cliproxy mark must mirror OpenAI swirl horizontally')
  assert.ok(cpaSpec.m.includes('stroke="currentColor"') || cpaSpec.m.includes('stroke='), 'cliproxy mark must carry outer diamond stroke')

  // ③c2 WorkBuddy / WorkBuddy2API 中转网关：官方 WorkBuddy 品牌标（workbuddy.cn favicon
  // 的 40×40 矢量版，本地 CUSTOM_SVG），按渠道名称、别名与前缀匹配。
  for (const name of ['workbuddy2api-panel', 'workbuddy2api', 'workbuddy', 'WorkBuddy2API-Panel']) {
    assert.equal(icons.resolve(name).slug, 'workbuddy', `${name} must resolve to the WorkBuddy mark`)
  }
  assert.equal(icons.resolve('wb2api-relay').slug, 'workbuddy', 'wb2api prefix must resolve to the WorkBuddy mark')
  const workbuddySpec = icons.resolve('workbuddy2api-panel').spec
  assert.equal(workbuddySpec.c, 1, 'WorkBuddy mark must be color tier (official green gradient plate)')
  assert.ok(workbuddySpec.m.includes('url(#paint0_linear'), 'WorkBuddy mark must keep the official gradient plate')
  assert.ok(workbuddySpec.m.includes('#0EC8A9') && workbuddySpec.m.includes('#01C886'), 'WorkBuddy mark must keep the official brand gradient stops')
  assert.equal(icons.resolve('my-wb-relay', { quotaKind: 'workbuddy' }), null, 'removed quota kind provides no icon fallback')

  // 判定是否显示在对话框的条件是用户在余额查询里手动适配过 CLIProxyAPI：
  // 未在余额查询中手动适配时，cpa 渠道解析为 null（不显示）；显式标记已适配时解析为 cliproxy
  assert.equal(icons.resolve('cpa'), null, 'cpa without quota adaptation must resolve to null')
  assert.equal(icons.resolve('cpa', { quotaKind: 'cliproxy' }).slug, 'cliproxy', 'cpa adapted as cliproxy in quota resolves to cliproxy')
  assert.equal(icons.resolve('cpa', { quotaKind: null }), null, 'cpa with no quota adaptation resolves to null')
  assert.equal(icons.resolve('cliproxy', { forComposer: true }), null, 'bare cliproxy channel in composer without adaptation resolves to null')
  assert.equal(icons.resolve('cliproxy', { forComposer: true, quotaKind: 'cliproxy' }).slug, 'cliproxy')
  assert.equal(icons.resolve('my-custom-proxy', { quotaKind: 'cliproxy' }).slug, 'cliproxy', 'any custom provider adapted as cliproxy in quota resolves to cliproxy')

  // ③d 余额查询手动适配作为识别的**兜底来源**（渠道名匹配不中时）：适配成哪个 kind，
  // 就显示哪个 kind 的厂家图标——CPA 只是这张通用表里的一行。
  assert.equal(icons.resolve('my-relay', { quotaKind: 'openrouter' }).slug, 'openrouter')
  assert.equal(icons.resolve('my-relay', { quotaKind: 'zai-coding-cn' }).slug, 'zhipu')
  assert.equal(icons.resolve('my-relay', { quotaKind: 'command-goat' }).slug, 'commandcode')
  assert.equal(icons.resolve('my-relay', { quotaKind: 'stepfun-step-plan' }).slug, 'stepfun')
  assert.equal(icons.resolve('my-relay', { quotaKind: 'mystery-kind' }), null, 'unknown adapted kind must not invent an icon')
  // 名字能识别时以名字为准：适配类型不得覆盖渠道名识别结果。
  assert.equal(icons.resolve('openrouter-f', { quotaKind: 'cliproxy' }).slug, 'openrouter', 'channel-name match outranks the quota adaptation')
  assert.equal(icons.resolve('deepseek', { quotaKind: 'cliproxy' }).slug, 'deepseek', 'channel-name match outranks the quota adaptation')
  // 显式停用（kind: null）不算适配，仍是 null；覆盖钮显式给 null 同样压制兜底。
  assert.equal(icons.resolve('cpa-2', { quotaKind: null }), null)
  // 每个 kind 映射都必须指向真实存在的图形（防表格与数据漂移）。
  for (const [kind, slug] of Object.entries(icons.quotaKindSlugs)) {
    assert.ok(icons.slugs.includes(slug), `quota kind ${kind} maps to unknown slug ${slug}`)
    assert.equal(icons.resolve('unknown-relay', { quotaKind: kind }).slug, slug, `quota kind ${kind} must fall back to ${slug}`)
  }
  // ⌘ 必须是真的 ⌘ 构造：四条边（<path>）+ 四个向外鼓出的环（<circle>）。
  // 这里刻意分别锁「边」与「环」两种图元——首版把环心放在方框角点上，用的是
  // <rect> + 四个 <circle>，几何上「有框有环」但读起来是「四环 + 中间一个 X」，
  // 完全不像 ⌘（真机放大才看出来）。断言两种图元都在，能挡住这种退化。
  const cmdMark = icons.resolve('command-goat').spec.m
  assert.ok(cmdMark.includes('<path'), 'custom mark must draw its four edges as a path')
  assert.ok(cmdMark.includes('<rect') === false, 'custom mark must not use a corner-centred rect construction (reads as an X, not ⌘)')
  // 校验 ⌘ 的几何自洽：四条边 + 四个环，且**环与边精确相切**。
  // 解析用显式形状，不靠宽松正则——首版正则把环心坐标当成了路径坐标，导致
  // 断言恒真（故意破坏数据也测不出来）。
  const pathD = (cmdMark.match(/<path d="([^"]+)"/) || [])[1]
  assert.ok(pathD, 'custom mark must draw its four edges as a path')
  // 路径形如 M-7.6 -4.6H7.6M-7.6 4.6H7.6M-4.6 -7.6V7.6M4.6 -7.6V7.6
  const segs = [...pathD.matchAll(/M(-?[\d.]+) (-?[\d.]+)([HV])(-?[\d.]+)/g)]
    .map((m) => ({ x1: +m[1], y1: +m[2], axis: m[3], to: +m[4] }))
  assert.equal(segs.length, 4, 'custom mark must have four edge segments')
  const loops = [...cmdMark.matchAll(/<circle cx="(-?[\d.]+)" cy="(-?[\d.]+)" r="([\d.]+)"/g)]
    .map((m) => ({ cx: +m[1], cy: +m[2], r: +m[3] }))
  assert.equal(loops.length, 4, 'custom mark must carry its four corner loops')

  const radii = new Set(loops.map((l) => l.r))
  assert.equal(radii.size, 1, 'all four loops must share one radius')
  const r = loops[0].r

  // 核心不变量：环心到中心的距离 == 方框半边长 + 环半径。
  // 这等价于「环恰好鼓在方框外、并与边的端点相切」——旧版声明了 r 却不满足它
  // （环心 5.1 / 边 8.1 / r 2.5 → 差 0.5），线与环之间留出可见断口，整体散架。
  const frameHalf = Math.abs(segs[0].y1)          // 横边的 |y| 即方框半边长
  for (const loop of loops) {
    const reach = Math.max(Math.abs(loop.cx), Math.abs(loop.cy))
    assert.ok(
      Math.abs(reach - (frameHalf + r)) < 1e-9,
      `loop centre must sit exactly one radius outside the frame (reach ${reach} vs frame ${frameHalf} + r ${r} = ${frameHalf + r})`,
    )
  }
  // 相邻环不得重叠（重叠会糊成一块实心）。
  for (let i = 0; i < loops.length; i++) {
    for (let j = i + 1; j < loops.length; j++) {
      const gap = Math.hypot(loops[i].cx - loops[j].cx, loops[i].cy - loops[j].cy) - 2 * r
      assert.ok(gap > 0, `adjacent loops must not overlap (gap ${gap.toFixed(3)})`)
    }
  }

  // 图标库「收录了但在这个尺寸下不可用」的品牌：Xiaomi 用原研哉 2021 全彩超椭圆标（形态 A）替换 xiaomimimo 组合标。
  // 库里那份是「Xiaomi / MIMO」两行文字组合标，15px 下两行各不足 7px 高、糊成一团。
  // 彩色形态 A 包含：超椭圆底板（#FF6900）+ 纯白 MI 字标，属于彩色档（c: 1），通过 background-image 渲染。
  const miSpec = icons.resolve('xiaomi-token-plan-cn').spec
  assert.equal(icons.resolve('xiaomi').slug, 'xiaomi')
  assert.equal(icons.resolve('mimo').slug, 'xiaomi')
  assert.equal(miSpec.c, 1, 'Xiaomi mi mark must be color tier (c: 1) with brand orange superellipse')
  assert.equal((miSpec.m.match(/<path/g) || []).length, 2, 'mi mark has two paths (orange superellipse + white letters)')
  assert.ok(miSpec.m.includes('#FF6900'), 'mi mark must include Xiaomi brand orange #FF6900')
  assert.ok(!miSpec.m.includes('<text'), 'mi mark must not rely on text layout')
  assert.ok(!miSpec.m.includes('<rect'), 'mi mark must use the Kenya Hara superellipse curve, not raw <rect>')

  // 尺寸对齐额度圆环：15px，且每个图标的 viewBox 必须是**正方形**且
  // **贴合图形**——这是「所有图标看起来一样大」的前提。生成器用画布量「含描边的
  // 真实墨迹」再收紧；漏掉这一步各品牌留白不同，同一尺寸会画出参差大小。
  // 尺寸走 CSS 变量（基准 15px），便于按图标做「光学修正」（满框形状如 ⌘ 收 10%）。
  assert.match(icons.css, new RegExp(`width: var\\(${icons.sizeVar}, ${icons.basePx}px\\) !important`), 'icon width must fall back to the 15px base')
  assert.match(icons.css, new RegExp(`height: var\\(${icons.sizeVar}, ${icons.basePx}px\\) !important`))
  assert.equal(icons.basePx, 15, 'base icon size must match the quota ring calibration')
  for (const slug of icons.slugs) {
    const spec = icons.resolve(slug).spec
    const vb = String(spec.v).trim().split(/\s+/).map(Number)
    assert.equal(vb.length, 4, `${slug} viewBox must have four numbers`)
    assert.ok(vb.every((n) => Number.isFinite(n)), `${slug} viewBox numbers must be finite`)
    assert.ok(
      Math.abs(vb[2] - vb[3]) < 0.01,
      `${slug} viewBox must be square so every mark renders at one visual size (got ${spec.v})`,
    )
    assert.ok(vb[2] > 0 && vb[3] > 0, `${slug} viewBox must have positive extents`)
  }

  // 自定义 viewBox 必须被带上（有些品牌不是 24 格）。
  const customUri = icons.dataUri({ v: '0 0 32 32', m: '<path d="M0 0h32v32H0z"/>', c: 0 }, true)
  assert.match(decodeURIComponent(customUri), /viewBox="0 0 32 32"/, 'custom viewBox must survive into the data-URI')
})

test('model provider icons: CSS gates narrow-mode replacement and stays inert for unmapped providers', async () => {
  const renderer = createRenderer(async () => { throw new Error('no rpc expected') })
  await renderer.load()
  const icons = renderer.moduleExports().modelProviderIcons
  const css = icons.css

  // 宽态：模型名前加图标（触发钮 flex 行的首个子项），且**只认自有属性**为门。
  // 这是桌面端修复的核心：官方类名哈希随构建漂移（npm 0.2.0-rc.1 = `_7KE1Ra_`、
  // 桌面端 0.2.0-rc.1 = `u91W7W_`、桌面端 0.2.0-rc.2 = `wq12jW_`，三套互不相同），
  // 只要绘制选择器里出现官方哈希，桌面端就一条都命中不到 → 图标静默失效（不报错、
  // 开关看着还是开的）。故绘制规则只允许认 triggerAttr（引擎按官方稳定锚点运行期打标）。
  assert.ok(
    css.includes(`[${icons.triggerAttr}][${icons.attr}]::before`),
    'wide mode prepends an icon via ::before on the engine-marked trigger button',
  )
  // 绘制规则里不得再出现官方类名哈希：凡是给触发器画 ::before 的规则逐条断言不含哈希形态。
  for (const line of css.split('\n')) {
    if (!line.includes('::before') || !line.includes('{')) continue
    assert.equal(
      line.includes('_7KE1Ra_') || line.includes('class*='),
      false,
      'no drawing rule may key on the official class hash (desktop builds use another namespace): ' + line.trim(),
    )
  }
  assert.match(css, /content: '' !important/, 'pseudo element needs content to render')

  // mono 走 mask + currentColor（自动跟随深浅主题）；color 档切到 background-image。
  assert.match(css, /background-color: currentColor !important/)
  assert.match(css, /-webkit-mask: var\(--dshsvc-model-icon\)/)
  assert.ok(css.includes(`[${icons.seatAttr}="color"]`), 'color tier has its own rule')
  assert.match(css, /background-image: var\(--dshsvc-model-icon\) !important/)

  // 窄态替换：官方通用图标必须让位，两条门（≤480px 与官方容器查询）都要在。
  assert.match(css, /@media \(max-width: 480px\)/, 'mobile breakpoint gate present')
  assert.match(css, /@container \(width<=360px\)/, 'official narrow-container gate mirrored')
  assert.match(css, /\[data-model-compact\]/, 'data-model-compact gate present')
  const iconHideRules = css.match(/\[class\*="_7KE1Ra_triggerIcon"\] \{ display: none !important; \}/g) || []
  assert.equal(iconHideRules.length, 3, 'official icon must be hidden in narrow-mode gates')
  // 特异性必须高于 mobile.css 那条 display:block!important（同为 (0,2,1) 时靠顺序会输，
  // 真机实测窄态因此出现两枚图标）——隐藏规则得同时带两个自有属性 → (0,3,1)。
  for (const line of css.split('\n')) {
    if (!line.includes('_7KE1Ra_triggerIcon') || !line.includes('display: none')) continue
    assert.ok(
      line.includes(`[${icons.seatAttr}][${icons.attr}]`),
      'the official-icon hide rule must out-specify mobile.css by carrying both our attributes: ' + line.trim(),
    )
  }

  // 每一组规则都必须以自有属性为门：未适配渠道（属性没挂）不能有任何效果。
  // 逐条检查含 _7KE1Ra_ 的规则选择器都带 seatAttr。
  for (const line of css.split('\n')) {
    if (!line.includes('_7KE1Ra_') || !line.includes('{')) continue
    assert.ok(
      line.includes(`[${icons.seatAttr}]`) || line.includes(`[${icons.seatAttr}="`),
      `every official-icon rule must be gated by our attribute: ${line.trim()}`,
    )
  }

  // ── 模型选择弹窗的分组标题（厂家/渠道商） ──────────────────────────────
  // 与座上那枚同一套数据/渲染路径，但挂载机制不同：菜单是运行期 portal 出来的，
  // 每组是**不同**的 provider，没有稳定独占座；图标作为**插入节点**排在渠道名**前**。
  // 关键回归：不能用标题的伪元素——伪元素只能排在标题既有内容之后（渠道名后）。
  assert.ok(css.includes(`[${icons.menuGroupAttr}]`), 'menu group rules are keyed by our own gate attribute')
  assert.ok(css.includes(`[${icons.menuGroupIconAttr}]`), 'menu group icon node carries its own attribute')
  assert.ok(
    css.includes(`[${icons.menuGroupAttr}] [${icons.menuGroupIconAttr}]`),
    'menu group rule must descend from the gated title to the icon node',
  )
  // 分区标题的规则不得给标题本体加 ::before/::after（位置会跑到渠道名后）。
  for (const line of css.split('\n')) {
    if (!line.includes(`[${icons.menuGroupAttr}]`) || !line.includes('{')) continue
    assert.equal(
      line.includes('::before') || line.includes('::after'),
      false,
      'menu group icon must be an inserted node, not a pseudo element (a pseudo element would land after the channel name): ' + line.trim(),
    )
  }
  // 彩色档分区规则同样以门属性开头，保证 !important 级联下与单色规则可比、且顺序胜出。
  assert.match(
    css,
    new RegExp(`\\[${icons.menuGroupAttr}\\]\\[${icons.seatAttr}="color"\\] \\[${icons.menuGroupIconAttr}\\]`),
    'color tier has its own gated menu-group rule',
  )
  assert.match(css, /margin-right: 5px !important/, 'menu group icon keeps a gap from the channel name')
  assert.match(css, /vertical-align: -2px !important/, 'menu group icon aligns to the title baseline')
  assert.equal(icons.menuGroupPx, 13, 'menu group icon sits at the 12px title scale')

  // 刻意不引用移动端作用域属性：本功能与移动端适配开关无关，且避免与移动端引擎
  // 的挂载断言互相牵连（首版就是这样把 mobile adapt 用例弄红的）。
  assert.equal(css.includes('data-dshsvc-mobile'), false, 'icon CSS must not depend on the mobile-adaptation scope attribute')
})

test('model provider icons: DOM engine applies the mapped icon, clears it for unmapped providers, and tears down symmetrically', async () => {
  const injectedStyles = []
  const attrs = new Map()
  const styleProps = new Map()
  const seat = {
    setAttribute(name, value) { attrs.set(name, value) },
    removeAttribute(name) { attrs.delete(name) },
    hasAttribute(name) { return attrs.has(name) },
    style: {
      setProperty(name, value) { styleProps.set(name, value) },
      removeProperty(name) { styleProps.delete(name) },
    },
  }
  // 可触发的 MutationObserver：真机里 composer 座出现/重建会引发 DOM 变更，
  // 引擎据此重算；替身必须能复现这一步，否则「座后到」的路径测不到。
  const observerCallbacks = []
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb }
    observe() { observerCallbacks.push(this.cb) }
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    body: {},
    documentElement: {},
    head: { appendChild(el) { injectedStyles.push(el.textContent) } },
    // dataset 必须有：引擎给样式表打 plugin/pluginCss 标记（与其它功能同规），
    // 缺了会让 createElement 分支抛错并被容错吞掉，样式表静默不注入。
    createElement() { return { dataset: {}, remove() {} } },
    querySelector: (sel) => (sel === '[data-composer-seat]' ? seat : null),
    querySelectorAll: (sel) => (sel.includes('model-icon-seat') && attrs.has('data-dshsvc-model-icon-seat') ? [seat] : []),
    contains: () => true,
    addEventListener() {},
    removeEventListener() {},
    visibilityState: 'visible',
  }

  // 可切换 provider 的目录桩：订阅回调驱动引擎重新解析。
  let provider = 'openrouter-f'
  const directoryListeners = new Set()
  const directory = {
    store: {
      getSnapshot: () => ({ current: { provider } }),
      subscribe(listener) { directoryListeners.add(listener); return () => directoryListeners.delete(listener) },
    },
    load: () => Promise.resolve(),
  }
  const setProvider = (next) => {
    provider = next
    for (const listener of directoryListeners) listener()
  }

  try {
    const renderer = createRenderer(async () => { throw new Error('no rpc expected') }, {
      modelDirectories: { directoryFor: () => directory },
      featureSettings: { modelProviderIcons: true },
    })
    await renderer.load()
    // 会话快照要有 current，引擎才去找目录（setSessions 会把 current 置空）。
    renderer.setCurrentSession('session-1')
    // 真机里这会伴随 composer DOM 变更 → MutationObserver 回调；替身手动补这一步。
    for (const cb of observerCallbacks) cb()
    await renderer.flush()

    // 命中：属主属性 + 变量 + tier 标记都落到座上（未命中则不挂）。
    assert.equal(attrs.get('data-dshsvc-model-icon'), 'openrouter', 'mapped provider writes the slug attribute')
    assert.equal(attrs.get('data-dshsvc-model-icon-seat'), 'mono')
    assert.ok(styleProps.get('--dshsvc-model-icon')?.startsWith('url("data:image/svg+xml,'), 'mono path writes a mask-ready data-URI')
    assert.ok(injectedStyles.some((text) => text.includes('data-dshsvc-model-icon-trigger')), 'icon stylesheet is injected')

    // 切到未适配渠道：属性和变量必须摘干净，官方默认图标完全照旧。
    // （cpa 无映射；command-goat 现已配上 Command Code 手绘标，不再适合当反例。）
    setProvider('cpa')
    assert.equal(attrs.has('data-dshsvc-model-icon'), false, 'unmapped provider must not keep the slug attribute')
    assert.equal(attrs.has('data-dshsvc-model-icon-seat'), false, 'unmapped provider must not keep the seat attribute')
    assert.equal(styleProps.has('--dshsvc-model-icon'), false, 'unmapped provider must not keep the icon variable')

    // 再切回已适配：恢复图标（证明是「按 provider 重算」而不是一次性）。
    setProvider('deepseek')
    assert.equal(attrs.get('data-dshsvc-model-icon'), 'deepseek')

    // 彩色档写 color 标记（deepseek 的品牌色两态对比度达标，走 background-image 路径）。
    assert.equal(attrs.get('data-dshsvc-model-icon-seat'), 'color')

    // 析构对称：effect 释放后属性、变量、样式表全部摘除。
    // 工厂卸载会同时摘除额度环槽条目，所有目录订阅都应释放。
    assert.ok(directoryListeners.size > 0)
    renderer.disposeFactory()
    assert.equal(attrs.has('data-dshsvc-model-icon'), false, 'teardown removes the slug attribute')
    assert.equal(attrs.has('data-dshsvc-model-icon-seat'), false, 'teardown removes the seat attribute')
    assert.equal(styleProps.has('--dshsvc-model-icon'), false, 'teardown removes the icon variable')
    assert.equal(directoryListeners.size, 0, 'factory teardown releases both icon and slot subscriptions')
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})

test('model provider icons: locates the composer trigger by official anchors instead of the drifting class hash', async () => {
  // 真机缺陷（DSH 桌面端）：官方 ModelSelect 的 CSS Module 类名哈希随构建漂移——npm 0.2.0-rc.1
  // 是 `_7KE1Ra_`、桌面端 0.2.0-rc.1 是 `u91W7W_`、桌面端 0.2.0-rc.2 是 `wq12jW_`（桌面端那套
  // 95 个前缀与发行包无一相同）。旧实现把绘制规则写死在 `button[class*="_7KE1Ra_trigger"]` 上，
  // 桌面端一条都命中不到 → 图标静默失效（不报错、开关看着还是开的）。修法：引擎按官方稳定锚点
  // 运行期定位触发钮并打自**有属性**，绘制规则只认自有属性。
  // 本用例逐个锚点断言「三条路各自都能定位触发钮」，且第一档故意用桌面端真实哈希类名
  // （wq12jW_trigger）：结论必须与类名无关，换哪套哈希都一样。
  const flavors = [
    { name: 'slot host (desktop, hash wq12jW_)', className: 'wq12jW_trigger', slot: true, legacy: false, aria: false },
    { name: 'legacy hash (npm 0.2.0-rc.1)', className: '_7KE1Ra_trigger', slot: false, legacy: true, aria: false },
    { name: 'aria-haspopup (unknown hash)', className: 'zzUnknown_trigger', slot: false, legacy: false, aria: true },
  ]
  for (const flavor of flavors) {
    const triggerAttrs = new Map()
    const triggerVars = new Map()
    // 官方触发钮的 aria-label 来自官方词典（zh/en），是兜底锚点唯一的正信号。
    const triggerStatic = { 'aria-label': '选择模型，当前 DeepSeek V4.1 Flash · High' }
    const trigger = {
      setAttribute(n, v) { triggerAttrs.set(n, v) },
      removeAttribute(n) { triggerAttrs.delete(n) },
      hasAttribute(n) { return triggerAttrs.has(n) },
      getAttribute(n) { return triggerAttrs.has(n) ? triggerAttrs.get(n) : (triggerStatic[n] ?? null) },
      style: { setProperty(n, v) { triggerVars.set(n, v) }, removeProperty(n) { triggerVars.delete(n) } },
      querySelector: () => null,
    }
    // 干扰项（真机同款）：同一个座里的「选择工作区」钮也是 aria-haspopup=menu，且 DOM 顺序在前。
    const decoyAttrs = new Map([['aria-label', '选择工作区']])
    const decoy = {
      setAttribute(n, v) { decoyAttrs.set(n, v) },
      removeAttribute(n) { decoyAttrs.delete(n) },
      hasAttribute(n) { return decoyAttrs.has(n) },
      getAttribute(n) { return decoyAttrs.has(n) ? decoyAttrs.get(n) : null },
      style: { setProperty() {}, removeProperty() {} },
      querySelector: () => null,
    }
    const seatAttrs = new Map()
    const seatVars = new Map()
    const seat = {
      setAttribute(n, v) { seatAttrs.set(n, v) },
      removeAttribute(n) { seatAttrs.delete(n) },
      hasAttribute(n) { return seatAttrs.has(n) },
      getAttribute(n) { return seatAttrs.has(n) ? seatAttrs.get(n) : null },
      style: { setProperty(n, v) { seatVars.set(n, v) }, removeProperty(n) { seatVars.delete(n) } },
      querySelector(sel) {
        if (flavor.slot && sel.includes('data-slot="conversation.input.model"')) return trigger
        if (flavor.legacy && sel.includes('_7KE1Ra_trigger')) return trigger
        return null
      },
      querySelectorAll(sel) {
        // ③ 兜底锚点走这里：干扰项排在前，引擎必须靠官方「模型」文案跳过它。
        if (flavor.aria && sel.includes('aria-haspopup')) return [decoy, trigger]
        return []
      },
    }
    const observerCallbacks = []
    class FakeMutationObserver {
      constructor(cb) { this.cb = cb }
      observe() { observerCallbacks.push(this.cb) }
      disconnect() {}
    }
    globalThis.MutationObserver = FakeMutationObserver
    globalThis.document = {
      body: {},
      documentElement: {},
      head: { appendChild() {} },
      createElement() { return { dataset: {}, remove() {} } },
      // 座外一律拿不到触发钮：真机里 slot 宿主就在座内，本用例只验座内这条路。
      querySelector: (sel) => (sel === '[data-composer-seat]' ? seat : null),
      querySelectorAll: (sel) => {
        if (sel.includes('data-dshsvc-model-icon-trigger')) return triggerAttrs.has('data-dshsvc-model-icon-trigger') ? [trigger] : []
        if (sel.includes('model-icon-seat') && seatAttrs.has('data-dshsvc-model-icon-seat')) return [seat]
        return []
      },
      contains: () => true,
      addEventListener() {},
      removeEventListener() {},
      visibilityState: 'visible',
    }

    let provider = 'openrouter-f'
    const directoryListeners = new Set()
    const directory = {
      store: {
        getSnapshot: () => ({ current: { provider } }),
        subscribe(listener) { directoryListeners.add(listener); return () => directoryListeners.delete(listener) },
      },
      load: () => Promise.resolve(),
    }
    try {
      const renderer = createRenderer(async () => { throw new Error('no rpc expected') }, {
        modelDirectories: { directoryFor: () => directory },
        featureSettings: { modelProviderIcons: true },
      })
      await renderer.load()
      const icons = renderer.moduleExports().modelProviderIcons
      renderer.setCurrentSession('session-1')
      for (const cb of observerCallbacks) cb()
      await renderer.flush()

      // 触发钮拿到自有属性（绘制规则的门）、就近变量，以及官方图标让位变量。
      // 兜底锚点必须跳过同座内的「选择工作区」钮（真机同款干扰项，DOM 顺序还在模型钮之前）。
      assert.equal(decoyAttrs.has(icons.triggerAttr), false, `${flavor.name}: a non-model aria-haspopup button must never be marked`)
      assert.equal(triggerAttrs.get(icons.triggerAttr), 'openrouter', `${flavor.name}: trigger carries our own attribute`)
      assert.equal(triggerAttrs.get(icons.attr), 'openrouter', `${flavor.name}: trigger carries the slug attribute`)
      assert.equal(triggerAttrs.get(icons.seatAttr), 'mono', `${flavor.name}: trigger carries the tier attribute`)
      assert.ok(String(triggerVars.get('--dshsvc-model-icon')).startsWith('url("data:image/svg+xml,'), `${flavor.name}: trigger carries the icon variable`)
      assert.equal(triggerVars.get(icons.officialIconVar), 'none', `${flavor.name}: the official trigger icon is told to stand down`)

      // 未适配渠道：触发钮上的痕迹全摘，官方图标（含让位变量）恢复原样。
      provider = 'cpa'
      for (const listener of directoryListeners) listener()
      assert.equal(triggerAttrs.has(icons.triggerAttr), false, `${flavor.name}: unmapped provider clears the trigger attribute`)
      assert.equal(triggerVars.has(icons.officialIconVar), false, `${flavor.name}: unmapped provider restores the official icon`)

      // 再切回已适配 + 析构对称（triggerAttr 与让位变量都必须摘掉，否则留下残影）。
      provider = 'openrouter-f'
      for (const listener of directoryListeners) listener()
      assert.equal(triggerAttrs.get(icons.triggerAttr), 'openrouter', `${flavor.name}: re-resolves after switching back`)
      renderer.disposeFactory()
      assert.equal(triggerAttrs.has(icons.triggerAttr), false, `${flavor.name}: teardown clears the trigger attribute`)
      assert.equal(triggerVars.has(icons.officialIconVar), false, `${flavor.name}: teardown restores the official icon`)
    } finally {
      delete globalThis.document
      delete globalThis.MutationObserver
    }
  }
})

test('model provider icons: switching sessions re-resolves the icon even when the composer DOM is untouched', async () => {
  // 回归（真机实测）：宽视口切会话时 composer 座**不重建**（MutationObserver 不回调），
  // 而目录订阅还挂在旧会话的 store 上 → 属性停在旧渠道的图标上。真机表现：390/430/480
  // 因重建 composer 而正确，481/1280 仍显示上一个渠道的品牌。修法是显式订阅会话列表。
  const attrs = new Map()
  const seat = {
    setAttribute(n, v) { attrs.set(n, v) },
    removeAttribute(n) { attrs.delete(n) },
    hasAttribute(n) { return attrs.has(n) },
    style: { setProperty() {}, removeProperty() {} },
  }
  class FakeMutationObserver { observe() {} disconnect() {} }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    body: {}, documentElement: {},
    head: { appendChild() {} },
    createElement() { return { dataset: {}, remove() {} } },
    querySelector: (sel) => (sel === '[data-composer-seat]' ? seat : null),
    querySelectorAll: () => [],
    contains: () => true,
    addEventListener() {}, removeEventListener() {}, visibilityState: 'visible',
  }

  // 两个会话各有自己的目录与 provider。
  const listeners = new Map([['s1', new Set()], ['s2', new Set()]])
  const makeDir = (id, provider) => ({
    store: {
      getSnapshot: () => ({ current: { provider } }),
      subscribe(fn) { listeners.get(id).add(fn); return () => listeners.get(id).delete(fn) },
    },
    load: () => Promise.resolve(),
  })
  const dirs = { s1: makeDir('s1', 'openrouter-f'), s2: makeDir('s2', 'deepseek') }
  try {
    const renderer = createRenderer(async () => { throw new Error('no rpc expected') }, {
      modelDirectories: { directoryFor: (id) => dirs[id] },
      featureSettings: { modelProviderIcons: true },
    })
    await renderer.load()
    renderer.setCurrentSession('s1')
    await renderer.flush()
    assert.equal(attrs.get('data-dshsvc-model-icon'), 'openrouter', 'session 1 resolves its own provider')

    // 切会话：不触发任何 DOM 变更，也不动旧会话的 store——只靠会话列表订阅感知。
    renderer.setCurrentSession('s2')
    await renderer.flush()
    assert.equal(attrs.get('data-dshsvc-model-icon'), 'deepseek', 'switching sessions must re-resolve the icon without any DOM mutation')

    // 再切回：必须也能回来（证明是双向重绑，不是一次性）。
    renderer.setCurrentSession('s1')
    await renderer.flush()
    assert.equal(attrs.get('data-dshsvc-model-icon'), 'openrouter')

    renderer.disposeFactory()
    assert.equal([...listeners.values()].reduce((n, s) => n + s.size, 0), 0, 'teardown must release every directory subscription')
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})

test('model provider icons: resolves session via retainedBy.mainView when snapshot has no current field (DSH 0.1.6)', async () => {
  const attrs = new Map()
  const styleProps = new Map()
  const seat = {
    setAttribute(name, value) { attrs.set(name, value) },
    removeAttribute(name) { attrs.delete(name) },
    hasAttribute(name) { return attrs.has(name) },
    style: {
      setProperty(name, value) { styleProps.set(name, value) },
      removeProperty(name) { styleProps.delete(name) },
    },
  }
  globalThis.document = {
    createElement(tag) { return { tagName: tag.toUpperCase(), dataset: {}, textContent: '', remove() {} } },
    head: { appendChild() {} },
    querySelector(sel) { return sel === '[data-composer-seat]' ? seat : null },
    querySelectorAll() { return [] },
    documentElement: { hasAttribute: () => false },
    contains: () => true,
    addEventListener() {},
    removeEventListener() {},
    visibilityState: 'visible',
  }
  globalThis.MutationObserver = class {
    observe() {}
    disconnect() {}
  }
  const directory = {
    store: {
      getSnapshot: () => ({ current: { provider: 'openrouter-f' } }),
      subscribe() { return () => {} },
    },
    load: () => Promise.resolve(),
  }
  try {
    const renderer = createRenderer(async () => { throw new Error('no rpc expected') }, {
      modelDirectories: { directoryFor: () => directory },
      featureSettings: { modelProviderIcons: true },
    })
    await renderer.load()
    // DSH 0.1.6 真实运行时结构：快照无 current 字段，以 retainedBy.mainView: 1 标识主会话
    renderer.setMainViewSession('session-v16', {
      'session-v16': { id: 'session-v16', retainedBy: { mainView: 1 } },
      'session-other': { id: 'session-other', retainedBy: { mainView: 0 } },
    })
    await renderer.flush()
    assert.equal(attrs.get('data-dshsvc-model-icon'), 'openrouter', 'resolves icon from retainedBy.mainView session')
    assert.equal(attrs.get('data-dshsvc-model-icon-seat'), 'mono')
    renderer.disposeFactory()
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})

test('model provider icons: feature toggle off leaves the official icon untouched and re-enables hot', async () => {
  const attrs = new Map()
  const styleProps = new Map()
  const seat = {
    setAttribute(name, value) { attrs.set(name, value) },
    removeAttribute(name) { attrs.delete(name) },
    hasAttribute(name) { return attrs.has(name) },
    style: {
      setProperty(name, value) { styleProps.set(name, value) },
      removeProperty(name) { styleProps.delete(name) },
    },
  }
  class FakeMutationObserver { observe() {} disconnect() {} }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    body: {},
    documentElement: {},
    head: { appendChild() {} },
    createElement() { return { dataset: {}, remove() {} } },
    querySelector: (sel) => (sel === '[data-composer-seat]' ? seat : null),
    querySelectorAll: () => [],
    contains: () => true,
    addEventListener() {},
    removeEventListener() {},
    visibilityState: 'visible',
  }
  const directory = {
    store: { getSnapshot: () => ({ current: { provider: 'deepseek' } }), subscribe: () => () => {} },
    load: () => Promise.resolve(),
  }
  try {
    const renderer = createRenderer(async () => { throw new Error('no rpc expected') }, {
      modelDirectories: { directoryFor: () => directory },
      featureSettings: { modelProviderIcons: false },
    })
    await renderer.load()
    renderer.setCurrentSession('session-1')
    await renderer.flush()
    assert.equal(attrs.has('data-dshsvc-model-icon'), false, 'feature off: no icon attribute, official default icon stays')

    // 热开：立即生效。
    await renderer.setFeature('modelProviderIcons', true)
    await renderer.flush()
    assert.equal(attrs.get('data-dshsvc-model-icon'), 'deepseek', 'hot-enable applies the icon')

    // 热关：立即摘除，回到官方默认图标。
    await renderer.setFeature('modelProviderIcons', false)
    await renderer.flush()
    assert.equal(attrs.has('data-dshsvc-model-icon'), false, 'hot-disable removes the icon again')
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})

test('model provider icons: cached quota-adapted kind keeps CPA icon before opening quota page and obeys live snapshot once published', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'models3-snapshot') {
      return {
        ok: true,
        value: {
          routes: [{ route: 'cpa', displayName: 'CPA', custom: true, configured: true, enabled: true, writable: true, models: [] }],
          templates: [],
          protocols: ['openai-completions'],
          removed: [],
        },
      }
    }
    if (endpoint === 'models3-open-route') {
      return {
        ok: true,
        value: {
          sessionId: 's1',
          route: 'cpa',
          writable: true,
          profile: { displayName: 'CPA', api: 'openai-completions', baseURL: 'https://example.com/v1', models: [] },
        },
      }
    }
    if (endpoint === 'quota') return { ok: true, value: { providers: [] } }
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0', instanceId: 'cpa-icon' } }
    return { ok: false }
  }, {
    initialStorage: { 'dsh-service-quota-icon-kinds': JSON.stringify({ cpa: 'cliproxy' }), 'dsh-service-overview-widgets': JSON.stringify({ enabled: { quota: false } }) },
  })
  await renderer.load()
  await renderer.findButton('模型配置').props.onClick()
  await renderer.flush()
  await renderer.flush()
  // 未打开过额度页前，直接命中本地缓存的手动适配 kind，CPA 显示星芒图标而非立方体回退。
  assert.equal(renderer.hasTest('model-provider-icon-cpa'), true)
  assert.equal(renderer.hasTest('model-provider-fallback-cpa'), false)

  // 一旦打开额度页收到不含 cpa 的实时快照，本地缓存清空，回到模型页即时回落立方体。
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(localStorage.getItem('dsh-service-quota-icon-kinds'), null)
  await renderer.findButton('模型配置').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('model-provider-icon-cpa'), false)
  assert.equal(renderer.hasTest('model-provider-fallback-cpa'), true)
  renderer.disposeFactory()
})

test('model provider icons: CLIProxyAPI icon displays on composer seat only when adapted in quota, and responds hot to quota changes', async () => {
  const attrs = new Map()
  const styleProps = new Map()
  const seat = {
    setAttribute(n, v) { attrs.set(n, v) },
    removeAttribute(n) { attrs.delete(n) },
    hasAttribute(n) { return attrs.has(n) },
    style: {
      setProperty(n, v) { styleProps.set(n, v) },
      removeProperty(n) { styleProps.delete(n) },
    },
  }
  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    body: {},
    documentElement: {},
    head: { appendChild() {} },
    createElement() { return { dataset: {}, remove() {} } },
    querySelector: (sel) => (sel === '[data-composer-seat]' ? seat : null),
    querySelectorAll: () => [],
    contains: () => true,
    addEventListener() {},
    removeEventListener() {},
    visibilityState: 'visible',
  }

  let currentProvider = 'cpa'
  const listeners = new Set()
  const directory = {
    store: {
      getSnapshot: () => ({ current: { provider: currentProvider } }),
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    },
    load: () => Promise.resolve(),
  }

  let quotaResponse = { ok: true, value: { providers: [] } }
  try {
    const renderer = createRenderer(async (channel, endpoint) => {
      if (endpoint === 'quota') return quotaResponse
      if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
      if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
      return { ok: true, value: {} }
    }, {
      modelDirectories: { directoryFor: () => directory },
      featureSettings: { modelProviderIcons: true },
    })
    await renderer.load()
    renderer.setCurrentSession('session-1')
    await renderer.flush()

    const icons = renderer.moduleExports().modelProviderIcons
    assert.equal(typeof icons.quotaStore?.publish, 'function')

    // 1. 用户未在余额查询中适配 cpa：对话框不显示 cliproxy 图标（回落官方默认图标）
    assert.equal(attrs.has('data-dshsvc-model-icon'), false, 'cpa without quota adaptation must not display icon on composer seat')

    // 2. 用户在余额查询中手动适配了 cpa（kind: cliproxy, kindSource: config）：
    // 触发 quota 快照更新，对话框座立即响应挂上 cliproxy 图标
    icons.quotaStore.publish({
      serverTime: Date.now(),
      providers: [
        { provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config', windows: [] },
      ],
    })
    await renderer.flush()

    assert.equal(attrs.get('data-dshsvc-model-icon'), 'cliproxy', 'cpa adapted as cliproxy in quota displays cliproxy icon')
    assert.equal(attrs.get('data-dshsvc-model-icon-seat'), 'mono')
    assert.ok(styleProps.get('--dshsvc-model-icon')?.startsWith('url("data:image/svg+xml,'))

    // 2b. 余额查询卡片上：已适配的 cpa 渠道名前同样显示 cliproxy 厂家小图标
    // （打开标签会触发一次全量 RPC，替身必须返回同一份适配快照，否则会把 store 覆盖回空）
    quotaResponse = {
      ok: true,
      value: {
        serverTime: Date.now(),
        providers: [
          { provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config', windows: [] },
        ],
      },
    }
    await renderer.findButton('额度查询').props.onClick()
    await renderer.flush()
    assert.ok(renderer.hasTest('quota-provider-card-cpa'), 'adapted cpa renders a quota card')
    const cardIcon = renderer.findByTestId('quota-provider-icon-cpa')
    assert.equal(cardIcon.props['data-dshsvc-model-icon'], 'cliproxy', 'quota card title carries the cliproxy mark once adapted')
    assert.ok(String(cardIcon.props.style.WebkitMask).startsWith('url("data:image/svg+xml,'), 'card icon renders via the mono mask path')
    await renderer.findButton('概览').props.onClick()
    await renderer.flush()

    // 3. 任意自定义命名的渠道，只要在余额查询中手动适配过 CLIProxyAPI，也会在对话框中显示 cliproxy 图标
    currentProvider = 'my-custom-proxy'
    for (const fn of listeners) fn()
    await renderer.flush()
    assert.equal(attrs.has('data-dshsvc-model-icon'), false, 'my-custom-proxy not yet in quota snapshot has no icon')

    icons.quotaStore.publish({
      serverTime: Date.now(),
      providers: [
        { provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config', windows: [] },
        { provider: 'my-custom-proxy', displayName: 'My Proxy', adapted: true, kind: 'cliproxy', kindSource: 'config', windows: [] },
      ],
    })
    await renderer.flush()
    assert.equal(attrs.get('data-dshsvc-model-icon'), 'cliproxy', 'my-custom-proxy adapted as cliproxy displays cliproxy icon')

    // 3b. 同名渠道改成别的适配类型：图标跟着适配类型换（余额查询手动适配是识别的兜底来源）。
    icons.quotaStore.publish({
      serverTime: Date.now(),
      providers: [
        { provider: 'my-custom-proxy', displayName: 'My Proxy', adapted: true, kind: 'openrouter', kindSource: 'config', windows: [] },
      ],
    })
    await renderer.flush()
    assert.equal(attrs.get('data-dshsvc-model-icon'), 'openrouter', 'switching the adapted kind switches the fallback icon')

    // 3c. 仅由 baseURL 自动推断出来的类型（kindSource: auto）不算「手动适配」，不显示图标。
    icons.quotaStore.publish({
      serverTime: Date.now(),
      providers: [
        { provider: 'my-custom-proxy', displayName: 'My Proxy', adapted: true, kind: 'openrouter', kindSource: 'auto', windows: [] },
      ],
    })
    await renderer.flush()
    assert.equal(attrs.has('data-dshsvc-model-icon'), false, 'auto-inferred kind is not a manual adaptation')

    // 3d. 名字能识别的渠道以名字为准：openrouter-f 即使被适配成 cliproxy，也仍显示 OpenRouter 标
    //     （适配类型是识别的兜底来源，不覆盖渠道名识别结果）。
    currentProvider = 'openrouter-f'
    for (const fn of listeners) fn()
    icons.quotaStore.publish({
      serverTime: Date.now(),
      providers: [
        { provider: 'my-custom-proxy', displayName: 'My Proxy', adapted: true, kind: 'cliproxy', kindSource: 'config', windows: [] },
        { provider: 'openrouter-f', displayName: 'OpenRouter F', adapted: true, kind: 'cliproxy', kindSource: 'config', windows: [] },
      ],
    })
    await renderer.flush()
    assert.equal(attrs.get('data-dshsvc-model-icon'), 'openrouter', 'channel-name match outranks quota adaptation on the live seat')

    // 4. 用户在余额查询中取消了适配：对话框图标立即摘除
    currentProvider = 'my-custom-proxy'
    for (const fn of listeners) fn()
    icons.quotaStore.publish({
      serverTime: Date.now(),
      providers: [
        { provider: 'my-custom-proxy', displayName: 'My Proxy', adapted: false, windows: [] },
      ],
    })
    await renderer.flush()
    assert.equal(attrs.has('data-dshsvc-model-icon'), false, 'unadapting removes the icon immediately')

    // 5. 析构清理
    renderer.disposeFactory()
    assert.equal(attrs.has('data-dshsvc-model-icon'), false)
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})

test('model provider icons: model menu group titles get the provider mark before the channel name', async () => {
  // 需求：模型选择弹窗（composer 模型钮 → 「模型」二级列表）里，每个厂家/渠道商分组
  // 标题**前**也显示同一枚图标；没适配的渠道保持官方标题原样。
  // 关键回归：
  //   ① 图标必须排在渠道名**前**（伪元素只能排到后面，故必须是插入节点）；
  //   ② 幂等——引擎会被自己插入动作唤起的 MutationObserver 重入，不能越插越多；
  //   ③ 未命中渠道的组不得留下任何自有属性/节点；
  //   ④ 与座同一道开关与配额兜底门（cliproxy 只在余额查询里手动适配后出现）。
  const attrs = new Map()
  const seat = {
    setAttribute(n, v) { attrs.set(n, v) },
    removeAttribute(n) { attrs.delete(n) },
    hasAttribute(n) { return attrs.has(n) },
    style: { setProperty() {}, removeProperty() {} },
  }
  const observerCallbacks = []
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb }
    observe() { observerCallbacks.push(this.cb) }
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver

  // 极简 Element 替身：够支撑 querySelectorAll / querySelector / insertBefore / remove。
  const makeNode = (text) => {
    const node = {
      textContent: text,
      firstChild: null,
      children: [],
      parent: null,
      dataset: {},
      attributes: new Map(),
      style: {
        props: new Map(),
        setProperty(n, v) { this.props.set(n, v) },
        removeProperty(n) { this.props.delete(n) },
      },
      setAttribute(n, v) { this.attributes.set(n, v) },
      removeAttribute(n) { this.attributes.delete(n) },
      hasAttribute(n) { return this.attributes.has(n) },
      getAttribute(n) { return this.attributes.has(n) ? this.attributes.get(n) : null },
      matches() { return false },
      insertBefore(child, before) {
        const at = before === null || before === undefined ? this.children.length : this.children.indexOf(before)
        this.children.splice(at < 0 ? this.children.length : at, 0, child)
        child.parent = this
        this.firstChild = this.children[0] ?? null
        return child
      },
      querySelector(sel) { return this.children.find((child) => child.matches(sel)) ?? null },
      querySelectorAll(sel) { return this.children.filter((child) => child.matches(sel)) },
      remove() {
        if (this.parent !== null) {
          this.parent.children = this.parent.children.filter((child) => child !== this)
          this.parent.firstChild = this.parent.children[0] ?? null
          this.parent = null
        }
      },
    }
    return node
  }
  const titles = ['DeepSeek', 'cpa', 'openrouter-f'].map((name) => makeNode(name))
  const titled = (name) => titles.find((t) => t.textContent === name)
  const trigger = makeNode('')
  trigger.setAttribute('aria-controls', 'model-menu')
  trigger.setAttribute('aria-label', '选择模型')
  seat.querySelectorAll = sel => sel.includes('aria-haspopup') ? [trigger] : []
  const menu = { querySelectorAll: sel => sel === '[data-menu-group-heading]' ? titles : [] }
  // 菜单关闭 = 官方 portal 卸载，标题整体从文档消失（真机行为）。替身用这个开关模拟。
  let menuClosed = false
  globalThis.document = {
    body: {},
    documentElement: {},
    head: { appendChild() {} },
    createElement() {
      const icon = makeNode('')
      // 引擎按自有属性找回自己插入的那一枚（querySelector / querySelectorAll 走 matches）。
      icon.matches = (sel) => sel.includes('data-dshsvc-model-group-icon')
      return icon
    },
    getElementById: id => !menuClosed && id === 'model-menu' ? menu : null,
    querySelector: (sel) => (sel === '[data-composer-seat]' ? seat : null),
    querySelectorAll: (sel) => {
      if (sel.includes('data-dshsvc-model-group-icon')) return titles.flatMap((t) => t.children)
      if (sel.includes('data-dshsvc-model-group')) return titles.filter((t) => t.hasAttribute('data-dshsvc-model-group'))
      if (sel.includes('model-icon-seat') && attrs.has('data-dshsvc-model-icon-seat')) return [seat]
      return []
    },
    contains: () => true,
    addEventListener() {}, removeEventListener() {}, visibilityState: 'visible',
  }

  const directory = {
    store: { getSnapshot: () => ({ current: { provider: 'openrouter-f' } }), subscribe: () => () => {} },
    load: () => Promise.resolve(),
  }
  try {
    const renderer = createRenderer(async () => { throw new Error('no rpc expected') }, {
      modelDirectories: { directoryFor: () => directory },
      featureSettings: { modelProviderIcons: true },
    })
    await renderer.load()
    const icons = renderer.moduleExports().modelProviderIcons
    // 真机里「菜单打开」是一次 DOM 变更 → MutationObserver 回调 → 引擎重算；替身手动补这一步。
    const rerun = async () => {
      for (const cb of observerCallbacks) cb()
      await renderer.flush()
    }
    await rerun()

    const deepseekTitle = titled('DeepSeek')
    const cpaTitle = titled('cpa')
    const openrouterTitle = titled('openrouter-f')

    // ① 命中渠道：图标节点被插到 firstChild（渠道名**前**），标题带自有门属性。
    assert.equal(openrouterTitle.firstChild?.getAttribute(icons.menuGroupIconAttr), 'openrouter', 'menu title prepends the mapped provider mark')
    assert.equal(openrouterTitle.getAttribute(icons.menuGroupAttr), 'openrouter', 'menu title carries our gate attribute')
    assert.equal(openrouterTitle.getAttribute(icons.seatAttr), 'mono', 'openrouter mark renders via the mono path')
    assert.equal(openrouterTitle.firstChild.getAttribute('aria-hidden'), 'true', 'inserted mark is decorative for assistive tech')
    assert.ok(
      String(openrouterTitle.firstChild.style.props.get(icons.sizeVar === undefined ? '' : '--dshsvc-model-icon')).startsWith('url("data:image/svg+xml,'),
      'icon node carries its own mask variable',
    )
    assert.equal(deepseekTitle.firstChild?.getAttribute(icons.menuGroupIconAttr), 'deepseek', 'every mapped group gets its own mark')

    // ② 幂等：重入重算不得越插越多（否则 MutationObserver 会自激）。
    await rerun()
    await rerun()
    assert.equal(openrouterTitle.children.length, 1, 're-running must not stack extra icons')
    assert.equal(deepseekTitle.children.length, 1, 're-running must not stack extra icons')

    // ③ 未命中渠道（cpa 未在余额查询里手动适配）：官方标题零改动。
    assert.equal(cpaTitle.children.length, 0, 'unmapped group keeps the official title untouched')
    assert.equal(cpaTitle.hasAttribute(icons.menuGroupAttr), false, 'unmapped group must not carry our gate attribute')

    // ④ 与座同一道配额门：手动适配成 cliproxy → 标题立即长出 CPA 标；撤回 → 立即摘干净。
    icons.quotaStore.publish({
      serverTime: Date.now(),
      providers: [{ provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config', windows: [] }],
    })
    await renderer.flush()
    assert.equal(cpaTitle.firstChild?.getAttribute(icons.menuGroupIconAttr), 'cliproxy', 'manually adapted group gets its provider mark in the menu')
    icons.quotaStore.publish({ serverTime: Date.now(), providers: [] })
    await renderer.flush()
    assert.equal(cpaTitle.children.length, 0, 'unadapting removes the menu mark immediately')
    assert.equal(cpaTitle.hasAttribute(icons.menuGroupAttr), false)

    // ⑤ 功能开关热生效：关闭 → 全部摘除；重开 → 恢复。
    //    （真机实测过的缺陷：stop() 把引擎置 disposed，重开若不复位，订阅挂上了但
    //     每次重算都被 disposed 早退挡掉——表现为「关一次再开，图标再也不回来」。）
    await renderer.setFeature('modelProviderIcons', false)
    await renderer.flush()
    assert.equal(openrouterTitle.children.length, 0, 'feature off removes every title mark')
    assert.equal(openrouterTitle.hasAttribute(icons.menuGroupAttr), false, 'feature off removes the title gate attribute')
    await renderer.setFeature('modelProviderIcons', true)
    await renderer.flush()
    await rerun()
    assert.equal(
      openrouterTitle.firstChild?.getAttribute(icons.menuGroupIconAttr),
      'openrouter',
      'hot re-enable must bring the title marks back (engine revival)',
    )

    // ⑦ 菜单关闭：规格口径是「菜单关闭也走 clearMenuGroups() 全量摘除」。替身把标题从
    //    文档摘掉后，引擎须主动扫除我方留在标题上的节点与属性——不能依赖「官方卸载
    //    顺带带走我方节点」这一实现细节；再开菜单要能重新装饰。
    menuClosed = true
    await rerun()
    assert.equal(openrouterTitle.children.length, 0, 'menu close sweeps the inserted icon')
    assert.equal(openrouterTitle.hasAttribute(icons.menuGroupAttr), false, 'menu close sweeps the title gate attribute')
    menuClosed = false
    await rerun()
    assert.equal(
      openrouterTitle.firstChild?.getAttribute(icons.menuGroupIconAttr),
      'openrouter',
      'reopening the menu redecorates after a close sweep',
    )

    // ⑥ 析构：插入的节点与标题属性全部摘除（不留残影）。
    renderer.disposeFactory()
    assert.equal(openrouterTitle.children.length, 0, 'teardown removes inserted menu icons')
    assert.equal(openrouterTitle.hasAttribute(icons.menuGroupAttr), false, 'teardown removes the title gate attribute')
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})

test('model provider icons: model menu group titles survive official class-hash drift, and other menus stay untouched', async () => {
  // 桌面端缺陷的另一半：0.2.0-rc.2 起分组标题改用官方 MenuGroup primitive
  // （`<section role="group" aria-labelledby data-menu-group><div data-menu-group-heading>`），
  // 而旧实现把查询写成 `[class*="_7KE1Ra_groups"] [data-menu-group-heading]`——那个祖先类名
  // 哈希在桌面端不命中（桌面端 0.2.0-rc.2 是 `wq12jW_`），于是弹窗里的分组图标在桌面端全灭。
  // 修法：用**触发钮 aria-controls 指向的菜单根**限定范围（ARIA 语义、与类名哈希无关），
  // 只在菜单根内查稳定数据属性 `[data-menu-group-heading]`。
  // 本用例同时锁死范围限定：MenuGroup 是官方通用 primitive，别的菜单（插件管理页、
  // 输入触发器）也用同一个 data-menu-group-heading——全局裸查会把厂家图标画到无关菜单上。
  const makeNode = (text) => {
    const node = {
      textContent: text,
      firstChild: null,
      children: [],
      parent: null,
      dataset: {},
      attributes: new Map(),
      style: {
        props: new Map(),
        setProperty(n, v) { this.props.set(n, v) },
        removeProperty(n) { this.props.delete(n) },
      },
      setAttribute(n, v) { this.attributes.set(n, v) },
      removeAttribute(n) { this.attributes.delete(n) },
      hasAttribute(n) { return this.attributes.has(n) },
      getAttribute(n) { return this.attributes.has(n) ? this.attributes.get(n) : null },
      matches() { return false },
      insertBefore(child, before) {
        const at = before === null || before === undefined ? this.children.length : this.children.indexOf(before)
        this.children.splice(at < 0 ? this.children.length : at, 0, child)
        child.parent = this
        this.firstChild = this.children[0] ?? null
        return child
      },
      querySelector(sel) { return this.children.find((child) => child.matches(sel)) ?? null },
      querySelectorAll(sel) { return this.children.filter((child) => child.matches(sel)) },
      remove() {
        if (this.parent !== null) {
          this.parent.children = this.parent.children.filter((child) => child !== this)
          this.parent.firstChild = this.parent.children[0] ?? null
          this.parent = null
        }
      },
    }
    return node
  }

  const seat = makeNode('')
  const trigger = makeNode('')
  // 官方 ModelSelect 的触发钮在菜单打开时才挂 aria-controls（桌面端 0.2.0-rc.2 产物实测：
  // `"aria-controls": open ? `${id}-menu` : void 0`）。菜单根就是它指向的 portal 节点。
  trigger.setAttribute('aria-controls', 'model-menu-1')
  // 兜底锚点③要求 aria-label/title 提到模型：真机实测同一个座里「选择工作区」钮也是
  // aria-haspopup=menu，且 DOM 顺序在前，所以单靠 aria-haspopup 不足以指认模型钮。
  trigger.setAttribute('aria-label', '选择模型，当前 DeepSeek V4.1 Flash')
  seat.querySelectorAll = (sel) => (sel.includes('aria-haspopup') ? [trigger] : [])

  const inMenu = ['DeepSeek', 'openrouter-f'].map((name) => {
    const node = makeNode(name)
    node.setAttribute('data-menu-group-heading', '')
    return node
  })
  const titled = (name) => inMenu.find((node) => node.textContent === name)
  const localHeading = makeNode('DeepSeek')
  localHeading.setAttribute('data-menu-group-heading', '')
  localHeading.closest = selector => selector.includes('[data-dshsvc-subagent-session-model-pane]') ? menu : null
  const localIcon = makeNode('')
  localHeading.insertBefore(localIcon, null)
  inMenu.push(localHeading)
  // 无关菜单里的分组标题：同样带 data-menu-group-heading（官方 primitive 通用形态）。
  const unrelated = makeNode('无关菜单的分组')
  unrelated.setAttribute('data-menu-group-heading', '')
  let menuOpen = true
  const menu = makeNode('')
  menu.querySelectorAll = (sel) => {
    if (sel.includes('data-menu-group-heading')) return menuOpen ? inMenu : []
    return []
  }

  const observerCallbacks = []
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb }
    observe() { observerCallbacks.push(this.cb) }
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    body: {},
    documentElement: {},
    head: { appendChild() {} },
    createElement() {
      const icon = makeNode('')
      // 引擎按自有属性找回自己插入的那一枚（querySelector / querySelectorAll 走 matches）。
      icon.matches = (sel) => sel.includes('data-dshsvc-model-group-icon')
      return icon
    },
    getElementById: (id) => (id === 'model-menu-1' ? menu : null),
    querySelector: (sel) => (sel === '[data-composer-seat]' ? seat : null),
    querySelectorAll: (sel) => {
      // 故意把**无关菜单**的分组标题也返给全局查询：一旦引擎退化成全局裸查，它就会被误伤。
      if (sel.includes('data-menu-group-heading')) return [...(menuOpen ? inMenu : []), unrelated]
      if (sel.includes('groupTitle')) return [unrelated]
      if (sel.includes('data-dshsvc-model-group-icon')) return [...inMenu, unrelated].flatMap((node) => node.children)
      if (sel.includes('data-dshsvc-model-group')) return [...inMenu, unrelated].filter((node) => node.hasAttribute('data-dshsvc-model-group'))
      if (sel.includes('data-dshsvc-model-icon-trigger')) return [trigger]
      if (sel.includes('model-icon-seat')) return [seat]
      return []
    },
    contains: () => true,
    addEventListener() {},
    removeEventListener() {},
    visibilityState: 'visible',
  }

  const directory = {
    store: { getSnapshot: () => ({ current: { provider: 'openrouter-f' } }), subscribe: () => () => {} },
    load: () => Promise.resolve(),
  }
  try {
    const renderer = createRenderer(async () => { throw new Error('no rpc expected') }, {
      modelDirectories: { directoryFor: () => directory },
      featureSettings: { modelProviderIcons: true },
    })
    await renderer.load()
    const icons = renderer.moduleExports().modelProviderIcons
    // 真机里「菜单打开」是一次 DOM 变更 → MutationObserver 回调 → 引擎重算；替身手动补这一步。
    const rerun = async () => {
      for (const cb of observerCallbacks) cb()
      await renderer.flush()
    }
    await rerun()

    const openrouterTitle = titled('openrouter-f')
    assert.equal(
      openrouterTitle.firstChild?.getAttribute(icons.menuGroupIconAttr),
      'openrouter',
      'MenuGroup heading prepends the mapped provider mark',
    )
    assert.equal(openrouterTitle.getAttribute(icons.menuGroupAttr), 'openrouter')
    assert.equal(titled('DeepSeek').firstChild?.getAttribute(icons.menuGroupIconAttr), 'deepseek')
    assert.equal(localHeading.children.length, 1, 'subagent picker already renders its provider icon')
    assert.equal(localHeading.firstChild, localIcon)
    // 范围限定：模型菜单之外的 MenuGroup 不得被装饰（一个属性、一个节点都不许留）。
    assert.equal(unrelated.hasAttribute(icons.menuGroupAttr), false, 'a MenuGroup outside the model menu must not be decorated')
    assert.equal(unrelated.children.length, 0, 'no icon node may be inserted into another menu')

    // 菜单关闭（官方 portal 卸载）→ 全量摘除：属性与插入的节点都不能留。
    menuOpen = false
    await rerun()
    assert.equal(openrouterTitle.hasAttribute(icons.menuGroupAttr), false)
    assert.equal(openrouterTitle.children.length, 0)
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})

test('holiday calendar settings are removed entirely; the generated table only drives the peak determination', async () => {
  // 月历设置与显示整层取消：额度页不再渲染任何节假日入口，也不再发生 quotaHolidays 配置
  // 往返；节假日只作为 deepseek 峰谷判定的内部维度。历史遗留的本地补丁键必须被无视——
  // 国庆当天不得因为旧 removed 名单被翻回高峰。
  const realNow = Date.now
  Date.now = () => Date.UTC(2026, 9, 1, 3, 0) // 2026-10-01 周四 11:00 北京（国庆当天）
  try {
    const configCalls = []
    const renderer = createRenderer(async (channel, endpoint, payload) => {
      if (endpoint === 'version') return { ok: true, value: { current: '1.10.0', instanceId: 'x' } }
      if (endpoint === 'config-get' || endpoint === 'config-set') { configCalls.push(payload); return { ok: true, value: null } }
      if (endpoint === 'quota') {
        return {
          ok: true,
          value: {
            providers: [{ provider: 'ds-official', displayName: 'DeepSeek 官方', adapted: true, kind: 'deepseek', refreshing: false, status: 'ok', windows: [{ id: 'balance-cny', text: '¥110.00', label: 'CNY', kindKey: 'balance' }], fetchedAt: Date.now() }],
            serverTime: Date.now(),
          },
        }
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    }, {
      initialStorage: { 'dsh-service-quota-holiday-patch': JSON.stringify({ added: ['2026-10-12'], removed: ['2026-10-01'] }) },
    })
    await renderer.load()
    await renderer.findButton('额度查询').props.onClick()
    await renderer.flush()

    // 任何节假日设置入口都不复存在。
    assert.equal(renderer.hasTest('quota-holidays-toggle'), false)
    assert.equal(renderer.hasTest('quota-holidays-calendar'), false)
    // 判定层保留：国庆当天 11:00 仍判空闲，且旧补丁的 removed 不再生效。
    assert.equal(renderer.findByTestId('quota-peak-state').props['data-in-peak'], 'false')
    // 零节假日配置往返：不再读写 quotaHolidays 区块。
    assert.equal(configCalls.filter((payload) => payload?.section === 'quotaHolidays').length, 0)
  } finally {
    Date.now = realNow
  }
})

test('usage loads only on entering the usage page, then refreshes on real edges and never while hidden at midnight', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  // 固定在一个「本地当天已过 4 分钟」的时刻：索引 updatedAt 也在 4 分钟前，
  // 即**落在旧实现的 5 分钟新鲜度窗口内**——这正是用户「不手动刷新就没有今天统计」的场景。
  //
  // 时刻必须**相对真实当天**构造：渲染器算「今日」用的是 `new Date()`（真实时钟，不受
  // 本用例覆盖的 Date.now 影响），若把夹具日期写死，用例只在当天恰好等于那个日子时通过。
  const now = new Date()
  now.setHours(14, 30, 0, 0)
  const realNow = Date.now
  Date.now = () => now.getTime()
  let usageCalls = 0
  let refreshCalls = 0
  const usageCallOrder = []
  let todayInput = 1000
  const buildUsage = () => {
    const totals = { steps: 1, inputTokens: todayInput, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
    return {
      updatedAt: now.getTime() - 4 * 60 * 1000,
      indexedSessions: 1,
      successfulSessions: 1,
      failedSessions: [],
      totals,
      projects: [{ id: 'p1', title: 'P1', path: '/p1' }],
      errors: { models: [], tools: [] },
      days: { [dayKey(now)]: { totals, projects: [{ id: 'p1', title: 'P1', path: '/p1', totals, models: [] }] } },
    }
  }
  try {
    // 最小 document 桩：本用例要驱动 visibilitychange 边沿（主渲染器环境默认没有 document）。
    const visListeners = new Set()
    globalThis.document = {
      visibilityState: 'visible',
      addEventListener(type, handler) { if (type === 'visibilitychange') visListeners.add(handler) },
      removeEventListener(type, handler) { if (type === 'visibilitychange') visListeners.delete(handler) },
    }
    const fireVisibility = (state) => { globalThis.document.visibilityState = state; for (const fn of [...visListeners]) fn() }
    const renderer = createRenderer(async (channel, endpoint) => {
      assert.equal(channel, '/dsh-service')
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'usage-edges' } }
      if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
      if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 1, activeAgents: 0, activeJobs: 0 } }
      if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
      if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
      if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: now.getTime() - 4 * 60 * 1000, errors: { models: [], tools: [] } } }
      if (endpoint === 'usage') { usageCalls += 1; usageCallOrder.push('usage'); return { ok: true, value: buildUsage() } }
      if (endpoint === 'usage-refresh') {
        refreshCalls += 1
        usageCallOrder.push('refresh')
        todayInput += 1000 // 每次折叠都把今天的用量往前推一档
        return { ok: true, value: buildUsage() }
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    }, {
      initialStorage: legacyOverviewStorage(),
      featureSettings: { quotaLookup: false },
    })

    await renderer.load()
    renderer.mount('settings.section')
    await renderer.flush()

    assert.equal(usageCalls, 0, 'opening on overview does not read usage')
    assert.equal(refreshCalls, 0, 'opening on overview does not fold usage')

    await renderer.findButton('模型统计').props.onClick()
    await renderer.flush()
    // 进入统计页才按需加载：先读一次缓存把首屏画出来，再折叠一次补到最新；两步按序发生。
    assert.equal(usageCalls, 1, 'entering the usage page reads the cached snapshot first')
    assert.equal(refreshCalls, 1, 'entering the usage page folds once even though the index is under five minutes old')
    assert.deepEqual(usageCallOrder.slice(0, 2), ['usage', 'refresh'], 'the cached read precedes the fold')
    assert.match(renderer.text('settings.section'), /输入 token\s*2千/, 'the freshly folded value is rendered')

    // 关键：**没有固定周期**——统计页不再挂任何分钟级轮询定时器。
    // 排除既有的健康轮询（本功能之外的固定存在），只看统计自己有没有排分钟级轮询。
    assert.equal(
      renderer.pendingTimerDelays().filter((delay) => delay !== 10000).length,
      1,
      'only the day-boundary timer may be parked while the usage page is open (no polling chain)',
    )

    // 统计页没有 10 s 轮询（健康轮询只在概览页挂链）；空闲不会带来任何额外折叠。
    const afterEnter = refreshCalls
    assert.equal(renderer.pendingTimerDelays().filter((delay) => delay === 10000).length, 0, 'no 10 s poll on the usage page')
    assert.equal(refreshCalls, afterEnter, 'idling on the usage page must not refold on a timer')

    // 边沿①：从后台切回前台（visibilitychange → 可见）补一次。
    assert.ok(visListeners.size >= 1, 'the usage page subscribes to visibilitychange')
    fireVisibility('hidden')
    await renderer.flush()
    assert.equal(refreshCalls, afterEnter, 'becoming hidden must not fold')
    fireVisibility('visible')
    await renderer.flush()
    assert.equal(refreshCalls, afterEnter + 1, 'becoming visible again folds once')

    // 边沿②：跨本地零点。排的是「到下一个本地 0:00:01」的定时器；隐藏期间只重排不拉取。
    const beforeMidnight = refreshCalls
    const midnightDelays = renderer.pendingTimerDelays().filter((delay) => delay > 0 && delay !== 10000)
    assert.equal(midnightDelays.length, 1, 'exactly one day-boundary timer is parked')
    // 2026-10-11 14:30 本地 → 次日 0:00:01 = 9h30m01s = 34201000ms
    assert.equal(midnightDelays[0], 34201000, 'the timer is aligned to the next local midnight (+1s grace)')
    fireVisibility('hidden')
    await renderer.advanceTimer(midnightDelays[0])
    await renderer.flush()
    assert.equal(refreshCalls, beforeMidnight, 'crossing local midnight while hidden does not fetch')
    const hiddenRearmed = renderer.pendingTimerDelays().filter((delay) => delay > 0 && delay !== 10000)
    assert.equal(hiddenRearmed.length, 1, 'the day-boundary timer re-arms even when hidden')
    fireVisibility('visible')
    await renderer.flush()
    assert.equal(refreshCalls, beforeMidnight + 1, 'returning visible catches up once after a hidden midnight')
    // 可见时跨零点补一次，并重排下一天：不会退化成周期轮询。
    const visibleMidnight = renderer.pendingTimerDelays().filter((delay) => delay > 0 && delay !== 10000)
    assert.equal(visibleMidnight.length, 1, 'exactly one day-boundary timer is parked')
    await renderer.advanceTimer(visibleMidnight[0])
    await renderer.flush()
    assert.equal(refreshCalls, beforeMidnight + 2, 'crossing local midnight while visible folds once')
    const nextMidnight = renderer.pendingTimerDelays().filter((delay) => delay > 0 && delay !== 10000)
    assert.equal(nextMidnight.length, 1, 'the day-boundary timer re-arms for the following day')

    // 切走统计页 → 断链：零点定时器与可见性监听一并撤掉。
    await renderer.findButton('概览').props.onClick()
    await renderer.flush()
    await renderer.advanceTimer(600)
    assert.equal(
      renderer.pendingTimerDelays().filter((delay) => delay > 0 && delay !== 10000).length,
      0,
      'leaving the usage page must withdraw the day-boundary timer',
    )
    const afterLeaving = refreshCalls
    await renderer.advanceTimer(10000)
    await renderer.flush()
    assert.equal(refreshCalls, afterLeaving, 'no fold is issued once the usage page is left')

    // 回到统计页 → 进页边沿补一次，并重新挂上零点定时器。
    await renderer.findButton('模型统计').props.onClick()
    await renderer.flush()
    assert.equal(refreshCalls, afterLeaving + 1, 'returning to the usage page folds once')
    assert.equal(
      renderer.pendingTimerDelays().filter((delay) => delay > 0 && delay !== 10000).length,
      1,
      'the day-boundary timer is re-armed on return',
    )

    renderer.unmount('settings.section')
    assert.equal(renderer.pendingTimerDelays().length, 0, 'unmounting leaves no timer behind')
    const afterUnmount = refreshCalls
    fireVisibility('visible')
    await renderer.flush()
    assert.equal(refreshCalls, afterUnmount, 'unmounting withdraws the usage visibility listener')
  } finally {
    Date.now = realNow
    delete globalThis.document
  }
})

test('usage paints the cached snapshot first on entering the usage page and folds behind it', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const now = new Date()
  now.setHours(10, 0, 0, 0)
  const realNow = Date.now
  Date.now = () => now.getTime()
  const totals = (inputTokens) => ({ steps: 1, inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 })
  const payload = (updatedAt, inputTokens) => {
    const dayTotals = totals(inputTokens)
    return {
      updatedAt,
      indexedSessions: 1,
      successfulSessions: 1,
      failedSessions: [],
      totals: dayTotals,
      projects: [{ id: 'p1', title: 'P1', path: '/p1' }],
      errors: { models: [], tools: [] },
      days: { [dayKey(now)]: { totals: dayTotals, projects: [{ id: 'p1', title: 'P1', path: '/p1', totals: dayTotals, models: [] }] } },
    }
  }
  const cachedUsage = payload(now.getTime() - 120000, 1000)
  const freshUsage = payload(now.getTime(), 3000)
  let usageCalls = 0
  let refreshCalls = 0
  let releaseRefresh = null
  try {
    const renderer = createRenderer(async (channel, endpoint) => {
      assert.equal(channel, '/dsh-service')
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'usage-first-paint' } }
      if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
      if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 1, activeAgents: 0, activeJobs: 0 } }
      if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
      if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
      if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: now.getTime(), errors: { models: [], tools: [] } } }
      if (endpoint === 'usage') { usageCalls += 1; return { ok: true, value: cachedUsage } }
      if (endpoint === 'usage-refresh') {
        refreshCalls += 1
        return new Promise((resolve) => { releaseRefresh = () => resolve({ ok: true, value: freshUsage }) })
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    }, {
      initialStorage: legacyOverviewStorage(),
      featureSettings: { quotaLookup: false },
    })

    await renderer.load()
    renderer.mount('settings.section')
    await renderer.flush()
    assert.equal(usageCalls, 0, 'mounting on overview does not read the cached snapshot')
    assert.equal(refreshCalls, 0, 'mounting on overview does not fold')

    await renderer.findButton('模型统计').props.onClick()
    await renderer.flush()
    assert.equal(usageCalls, 1, 'the cached snapshot is read on first entering the usage page')
    assert.equal(refreshCalls, 1, 'the fold is already running')
    assert.equal(typeof releaseRefresh, 'function')
    // 折叠还在飞：首屏已经用缓存画出来，并明确显示「刷新中…」而不是空白等待。
    assert.match(renderer.text('settings.section'), /输入 token\s*1千/, 'the cached value paints before the fold settles')
    assert.equal(renderer.findByTestId('usage-refresh').props['aria-label'], '刷新中…')
    assert.equal(renderer.findByTestId('usage-refresh').props['aria-disabled'], 'true')

    releaseRefresh()
    await renderer.flush()
    assert.match(renderer.text('settings.section'), /输入 token\s*3千/, 'the fold replaces the cached value when it lands')
    assert.equal(renderer.findByTestId('usage-refresh').props['aria-label'], '刷新统计')
    assert.equal(renderer.findByTestId('usage-refresh').props['aria-disabled'], 'false')
    assert.equal(usageCalls, 1, 'the cached snapshot is not re-read on later folds')
  } finally {
    Date.now = realNow
  }
})

test('leaving the usage page before the cached snapshot arrives cancels the queued usage-refresh', async () => {
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 0,
    successfulSessions: 0,
    failedSessions: [],
    totals: {},
    projects: [],
    errors: { models: [], tools: [] },
    days: {},
    hours: {},
  }
  let usageCalls = 0
  let refreshCalls = 0
  let releaseUsage = null
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'usage-leave' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 1, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: Date.now(), errors: { models: [], tools: [] } } }
    if (endpoint === 'usage') {
      usageCalls += 1
      if (usageCalls === 1) return new Promise((resolve) => { releaseUsage = () => resolve({ ok: true, value: usage }) })
      return { ok: true, value: usage }
    }
    if (endpoint === 'usage-refresh') { refreshCalls += 1; return { ok: true, value: usage } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, {
    initialStorage: legacyOverviewStorage(),
    featureSettings: { quotaLookup: false },
  })
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.equal(usageCalls, 1)
  assert.equal(refreshCalls, 0, 'the fold waits for the cached read')
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  releaseUsage()
  await renderer.flush()
  assert.equal(refreshCalls, 0, 'a late cached read after leaving the page must not start usage-refresh')
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.equal(usageCalls, 2, 'returning retries the cached read')
  assert.equal(refreshCalls, 1, 'returning continues to the fold once')
})

test('usage does not refold on any timer while the page idles, but a midnight crossing still lands', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const realNow = Date.now
  // 23:00 打开面板（索引新鲜），随后跨过本地零点：新的一天还没有任何桶。
  //
  // 两个日期桶**相对真实当天**推导：渲染器取「今日」用 `new Date()`（真实时钟），
  // 所以「新的一天」必须是真实当天，否则夹具与渲染器各按一套日期，用例会随日历翻页失效。
  const realToday = new Date()
  realToday.setHours(0, 0, 0, 0)
  const dayTwo = realToday                                      // 真实当天（刷新后才出现）
  const dayOne = new Date(realToday.getTime() - 24 * 60 * 60 * 1000) // 前一天
  let nowMs = new Date(realToday.getTime() + 23 * 60 * 60 * 1000).getTime() // 当天 23:00
  Date.now = () => nowMs
  let refreshCalls = 0
  const totalsFor = (input) => ({ steps: 1, inputTokens: input, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 })
  const usageFor = () => ({
    updatedAt: nowMs,
    indexedSessions: 1,
    successfulSessions: 1,
    failedSessions: [],
    totals: totalsFor(1000),
    projects: [{ id: 'p1', title: 'P1', path: '/p1' }],
    errors: { models: [], tools: [] },
    days: {
      [dayKey(dayOne)]: { totals: totalsFor(1000), projects: [{ id: 'p1', title: 'P1', path: '/p1', totals: totalsFor(1000), models: [] }] },
      // 只有当宿主被重新折叠之后，新的一天才会出现在载荷里。
      ...(refreshCalls > 0 ? { [dayKey(dayTwo)]: { totals: totalsFor(500), projects: [{ id: 'p1', title: 'P1', path: '/p1', totals: totalsFor(500), models: [] }] } } : {}),
    },
  })
  try {
    const renderer = createRenderer(async (channel, endpoint) => {
      assert.equal(channel, '/dsh-service')
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'usage-midnight' } }
      if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
      if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 1, activeAgents: 0, activeJobs: 0 } }
      if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
      if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
      if (endpoint === 'usage') return { ok: true, value: usageFor() }
      if (endpoint === 'usage-refresh') { refreshCalls += 1; return { ok: true, value: usageFor() } }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })

    await renderer.load()
    renderer.mount('settings.section')
    await renderer.flush()
    await renderer.findButton('模型统计').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('usage-statistics-region'), true)

    // 敞着不动：**没有任何分钟级轮询定时器**被挂上——唯一的非健康定时器是跨零点那个，
    // 量级 > 1 小时。旧 60s 自续链会在这里挂一个 60000 的定时器，本断言即红。
    const parked = renderer.pendingTimerDelays().filter((delay) => delay !== 10000)
    assert.equal(parked.length, 1, 'exactly one non-health timer is parked')
    assert.ok(parked[0] > 3600000, `the parked timer must be the day boundary, not a polling chain (got ${parked[0]})`)

    // 统计页不挂 10 s 轮询，空闲不得带来任何额外折叠。
    const settled = refreshCalls
    assert.equal(renderer.pendingTimerDelays().filter((delay) => delay === 10000).length, 0, 'no 10 s poll on the usage page')
    assert.equal(refreshCalls, settled, 'idling must not refold on a timer')

    // 跨过零点并触发那天唯一一个零点定时器。
    nowMs = new Date(realToday.getTime() + 24 * 60 * 60 * 1000 + 2000).getTime()
    const midnight = renderer.pendingTimerDelays().filter((delay) => delay > 0 && delay !== 10000)
    assert.equal(midnight.length, 1, 'the day-boundary timer is parked')
    await renderer.advanceTimer(midnight[0])
    await renderer.flush()
    assert.equal(refreshCalls, settled + 1, 'the midnight edge folds once')
    // 新一天的桶已经在载荷里 → 「今日」卡不再是旧日期的数字。
    assert.match(renderer.text('settings.section'), /输入 token\s*500/, 'the new local day shows up without a manual refresh')
  } finally {
    Date.now = realNow
  }
})

test('a manual usage refresh shares the busy flag and never overlaps an automatic fold', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  // 与另两个用例同法：日期相对真实当天推导（渲染器取「今日」用真实时钟）。
  const now = new Date()
  now.setHours(9, 0, 0, 0)
  const realNow = Date.now
  Date.now = () => now.getTime()
  const totals = { steps: 1, inputTokens: 1000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
  const usage = {
    updatedAt: now.getTime(),
    indexedSessions: 1,
    successfulSessions: 1,
    failedSessions: [],
    totals,
    projects: [{ id: 'p1', title: 'P1', path: '/p1' }],
    errors: { models: [], tools: [] },
    days: { [dayKey(now)]: { totals, projects: [{ id: 'p1', title: 'P1', path: '/p1', totals, models: [] }] } },
  }
  let refreshCalls = 0
  let holdFolds = false
  const pending = []
  const visListeners = new Set()
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener(type, handler) { if (type === 'visibilitychange') visListeners.add(handler) },
    removeEventListener(type, handler) { if (type === 'visibilitychange') visListeners.delete(handler) },
  }
  const fireVisibility = (state) => { globalThis.document.visibilityState = state; for (const fn of [...visListeners]) fn() }
  try {
    const renderer = createRenderer(async (channel, endpoint) => {
      assert.equal(channel, '/dsh-service')
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'usage-busy' } }
      if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
      if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 1, activeAgents: 0, activeJobs: 0 } }
      if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
      if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
      if (endpoint === 'usage') return { ok: true, value: usage }
      if (endpoint === 'usage-refresh') {
        refreshCalls += 1
        // 由测试决定是否挂起：自动（挂载/进页/边沿）那几次立即兑现，
        // 测试用 holdFolds 让「正在飞的那一次」挂起，以观察忙碌态与串行闸。
        if (!holdFolds) return { ok: true, value: usage }
        return new Promise((resolve) => pending.push(() => resolve({ ok: true, value: usage })))
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })

    await renderer.load()
    renderer.mount('settings.section')
    await renderer.flush()
    await renderer.findButton('模型统计').props.onClick()
    await renderer.flush()
    const autoFolds = refreshCalls
    assert.ok(autoFolds >= 1, 'the automatic folds happened')

    // 点在飞的刷新：按钮进入「刷新中…」且被禁用，重复点击不会并发第二次折叠。
    holdFolds = true
    const refreshButton = renderer.findByTestId('usage-refresh')
    refreshButton.props.onClick()
    await renderer.flush()
    assert.equal(refreshCalls, autoFolds + 1, 'the manual refresh is issued once')
    assert.equal(renderer.findByTestId('usage-refresh').props['data-refresh-busy'], 'true')
    assert.equal(renderer.findByTestId('usage-refresh').props['aria-label'], '刷新中…', 'the busy label is shown while the fold is in flight')
    assert.equal(renderer.findByTestId('usage-refresh').props['aria-disabled'], 'true', 'the button is disabled while in flight')
    renderer.findByTestId('usage-refresh').props.onClick()
    await renderer.flush()
    assert.equal(refreshCalls, autoFolds + 1, 'a second click while in flight must not start another fold')

    while (pending.length > 0) pending.shift()()
    await renderer.flush()
    assert.equal(renderer.findByTestId('usage-refresh').props['aria-label'], '刷新统计', 'the busy label clears once the fold settles')

    // 自动（边沿）同步同样必须点亮「刷新中…」：折叠可长达数十秒，静默等待看起来就像没刷新。
    assert.ok(visListeners.size >= 1, 'visibilitychange is subscribed')
    const beforeEdge = refreshCalls
    fireVisibility('visible')
    await renderer.flush()
    assert.equal(refreshCalls, beforeEdge + 1, 'the visibility edge issued a fold')
    assert.equal(renderer.findByTestId('usage-refresh').props['data-refresh-busy'], 'true', 'automatic refresh spins the icon')
    assert.equal(renderer.findByTestId('usage-refresh').props['aria-disabled'], 'true')
    while (pending.length > 0) pending.shift()()
    await renderer.flush()
    assert.equal(renderer.findByTestId('usage-refresh').props['aria-label'], '刷新统计', 'the label clears after the automatic fold settles')
  } finally {
    Date.now = realNow
    delete globalThis.document
  }
})
