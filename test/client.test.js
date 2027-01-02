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

test('panel constructs only the selected page, including after leaving usage', async () => {
  const createdIds = new Set()
  const renderer = createRenderer(async (_, endpoint) => {
    if (endpoint === 'health') return { ok: true, value: {} }
    if (endpoint === 'usage' || endpoint === 'usage-refresh') return { ok: true, value: { indexedSessions: 0, days: {} } }
    throw new Error(endpoint)
  }, { createdIds })
  await renderer.load()
  assert.ok(createdIds.has('health-display'))
  for (const id of ['usage-card', 'usage-punch-grid', 'health-card', 'maintenance-card']) assert.ok(!createdIds.has(id), id)
  createdIds.clear()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.ok(createdIds.has('usage-card'))
  assert.ok(!createdIds.has('health-display'))
  assert.ok(!createdIds.has('usage-punch-grid'))
  createdIds.clear()
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  for (const id of ['usage-card', 'health-display', 'health-card', 'maintenance-card']) assert.ok(!createdIds.has(id), id)
  renderer.disposeFactory()
})

test('feature settings facade binds the static inject list to no settings service on any host version', async () => {
  const renderer = createRenderer(async () => ({ ok: true, value: {} }), { featureSettings: {}, mountOnly: [] })
  await renderer.load()
  // 设置服务是可选服务：静态声明 configForms 会在服务缺席的引导竞态/精简环境上
  // 阻断客户端激活（Cordis Proxy 直接抛 cannot get property without inject）。
  assert.deepEqual(renderer.moduleExports().inject, ['slots', 'connection', 'locale', 'sessions'])
  // 真实 apply 路径确实做了能力探测（现行宿主命中 configForms）。
  assert.ok(renderer.settingsProbes().configForms > 0, 'the facade must probe configForms')
  renderer.disposeFactory()
})

test('feature settings facade reads and writes through configForms on current hosts', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'check-update') return { ok: false, error: 'offline' }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { featureSettings: { modelUsage: true } })
  await renderer.load()
  assert.equal(renderer.settingsBackend(), 'configForms')
  assert.ok(renderer.configFormsBinds() > 0, 'the facade must bind the configForms backend')

  // 现行路径照常读写：开关落回同一个 scope（get('dsh-service') 命中同一形态快照）。
  await renderer.setFeature('modelUsage', false)
  assert.equal(renderer.featureSettings().modelUsage, false)
  await renderer.setFeature('modelUsage', true)
  assert.equal(renderer.featureSettings().modelUsage, true)
  renderer.disposeFactory()
})

test('feature settings facade falls back to an in-memory machine when no settings service exists', async () => {
  const create = await featureSettingsFactory()
  const ctx = {
    get: () => undefined,
    inject: () => () => {},
  }
  const facade = create({ ctx, namespace: 'dsh-service', defaults: { modelUsage: true }, React: facadeReact })
  assert.equal(facade.featureScope.kind(), 'memory')
  // 两方皆无时不抛错、不发未受控异常；开关在内存里读写一致地退化（writable=false 表示
  // 没有持久化面，但读取值仍然跟随本地写入，界面不会凭空跳回默认值）。
  assert.equal(facade.featureEnabled('modelUsage'), true)
  assert.equal(facade.featureScope.getSnapshot().writable, false)
  await facade.featureScope.set('modelUsage', false)
  assert.equal(facade.featureEnabled('modelUsage'), false)
  await facade.featureScope.unset('modelUsage')
  assert.equal(facade.featureEnabled('modelUsage'), true)
  assert.equal(facade.featureScope.getSnapshot().status, 'ready')
})

test('feature settings facade upgrades to a late configForms service and ignores it after dispose', async () => {
  const create = await featureSettingsFactory()
  const listeners = []
  const services = new Map()
  const ctx = {
    get: (name) => services.get(name),
    inject: (deps, callback) => {
      const name = Array.isArray(deps) ? deps[0] : deps
      listeners.push({ name, callback })
      return () => {}
    },
  }
  const facade = create({ ctx, namespace: 'dsh-service', defaults: { modelUsage: true }, React: facadeReact })
  assert.equal(facade.featureScope.kind(), 'memory')

  // configForms 晚到：平滑接入并读取其快照。
  let subscriptions = 0
  const forms = { getSnapshot: () => ({ status: 'ready', value: { modelUsage: false }, revision: 0, writable: true, mode: 'host' }), subscribe: () => { subscriptions++; return () => { subscriptions-- } }, set: async () => {} }
  services.set('configForms', { get: () => forms })
  const attach = () => listeners.find(entry => entry.name === 'configForms').callback({ configForms: services.get('configForms') })
  const withdraw = attach()
  assert.equal(facade.featureScope.kind(), 'configForms')
  assert.equal(facade.featureEnabled('modelUsage'), false)
  assert.equal(subscriptions, 1)
  withdraw()
  assert.equal(subscriptions, 0)
  assert.equal(facade.featureScope.kind(), 'memory')
  assert.equal(facade.featureSnapshot().writable, false)
  attach()

  // 销毁后不再接入新的服务通知（dispose 收口，不产生半开订阅）。
  facade.featureScope.dispose()
  assert.equal(subscriptions, 0)
  services.set('configForms', { get: () => ({ getSnapshot: () => ({ status: 'ready', value: { modelUsage: true }, revision: 0, writable: true, mode: 'host' }), subscribe: () => () => {} }) })
  for (const listener of listeners.filter((entry) => entry.name === 'configForms')) listener.callback({ configForms: services.get('configForms') })
  assert.equal(facade.featureScope.kind(), 'configForms', 'dispose must not change the bound kind')
  assert.equal(facade.featureEnabled('modelUsage'), false, 'dispose must stop adopting new snapshots')
})

test('service overview stays mounted without a Cordis timer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const renderer = createRenderer(async () => ({ ok: false, error: 'offline' }), { timerUnavailable: true })
  try {
    await renderer.load()
    await renderer.flush()
    assert.ok(renderer.hasTest('service-tab-overview'))
    assert.ok(renderer.hasTest('overview-widgets-container'))
  } finally { renderer.disposeFactory() }
})

test('plugin configuration card saves feature switches and disabled features disappear from Client public slots', async () => {
  const calls = []
  const renderer = createRenderer(async (channel, endpoint) => {
    calls.push(endpoint)
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'offline' }
    if (endpoint === 'permissions-plan') return { ok: false, error: 'disabled fixture' }
    if (endpoint === 'health') return { ok: true, value: { uptime: 0, rss: 0, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'activity') return { ok: true, value: { hasActive: false, items: [] } }
    if (endpoint === 'diagnostics') return { ok: true, value: { checks: [], status: 'ok' } }
    if (endpoint === 'quota') return { ok: true, value: { providers: [], serverTime: Date.now() } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'web') return { ok: true, value: { instanceId: 'new-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, {
    featureSettings: { modelUsage: false, quotaLookup: false, backupMaintenance: false, taskNotifications: false },
    slotProps: { 'plugins.bundle.config': { view: 'page' } },
    notificationPermission: 'granted',
  })

  await renderer.load()
  assert.equal(renderer.registrations()['settings.plugin.item'], undefined)
  assert.ok(renderer.registrations()['plugins.bundle.config'].some((entry) => entry.key === '@gehennawu/dsh-service'))
  renderer.mount('plugins.bundle.config')
  assert.match(renderer.text('plugins.bundle.config'), /服务控制（dsh-service）.*控制可选功能和外部能力.*立即生效，无需重启/)
  assert.doesNotMatch(renderer.text('plugins.bundle.config'), /模型统计|额度查询|备份维护|任务通知|\/healthz 探活端点/)
  const featureCardToggle = renderer.findByTestId('feature-card-toggle')
  assert.equal(featureCardToggle.props['aria-expanded'], 'false')
  featureCardToggle.props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('feature-card-toggle').props['aria-expanded'], 'true')
  // 卡片开关体 = 分组式 FeatureGroups（运行与观测/模型/维护/交互/外部能力）。
  assert.match(renderer.text('plugins.bundle.config'), /服务控制（dsh-service）.*运行与观测.*模型统计.*额度查询.*模型.*模型配置.*子代理模型.*主模型限额回退.*维护.*健康诊断.*会话管理.*技能管理.*备份维护.*交互.*任务通知.*移动端适配.*外部能力.*\/healthz 探活端点/)
  // v0.39：通知不再是顶层标签（配置→通知 常驻，功能关闭时仅置灰标注），
  // 所以这里只断言被关功能对应的内容不出现。
  assert.doesNotMatch(renderer.text('settings.section'), /模型统计|额度查询|备份维护/)
  assert.equal(renderer.hasSlot('conversation.input.left'), false)
  assert.equal(renderer.hasSlot('conversation.input.right'), false)
  // 会话订阅计数：本测试只关了 modelUsage/quotaLookup/backupMaintenance/taskNotifications
  // 里的一部分——taskNotifications 仍开着，它持有的那份订阅是既有行为；模型厂家图标
  // （modelProviderIcons 未关）又各持一份。不变量是「功能全关时不留空闲订阅」，
  // 不是「永远不订阅」。下面显式验证关掉图标功能后计数回落。
  const sessionsBeforeIconOff = renderer.sessionSubscriptionCount()
  assert.ok(sessionsBeforeIconOff >= 1, 'enabled features should hold their session subscriptions')
  assert.equal(calls.includes('usage'), false)
  assert.equal(calls.includes('backup-list'), false)
  assert.equal(calls.includes('quota'), false)

  // 关掉「模型厂家图标」→ 它那份会话订阅必须被摘除（证明订阅随功能挂/卸，
  // 而不是永久占用）。
  await renderer.setFeature('modelProviderIcons', false)
  await renderer.flush()
  assert.equal(
    renderer.sessionSubscriptionCount(),
    sessionsBeforeIconOff - 1,
    'disabling the icon feature must release exactly its own session subscription',
  )
  await renderer.setFeature('modelProviderIcons', true)
  await renderer.flush()
  assert.equal(renderer.sessionSubscriptionCount(), sessionsBeforeIconOff, 're-enabling restores it')

  const modelSwitch = renderer.findByTestId('feature-switch-modelUsage')
  modelSwitch.props.onClick()
  await renderer.flush()
  assert.equal(renderer.featureSettings().modelUsage, true)
  assert.match(renderer.text('settings.section'), /模型统计/)
  await renderer.advanceTimer(1500)
  assert.equal(calls.includes('usage'), true, 'enabling model usage reveals the default overview usage card and loads its data')
  assert.equal(calls.includes('usage-errors'), true, 'the overview only reads the lightweight errors summary')

  await renderer.setFeature('backupMaintenance', true)
  // v0.39：备份维护收敛为维护子页——进入「维护」后子导航里应出现「备份维护」。
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /备份维护/)
  assert.equal(calls.includes('backup-list'), true)

  await renderer.setFeature('taskNotifications', true)
  assert.equal(renderer.hasSlot('conversation.input.left'), true)
  // 三份会话订阅各自跟着功能挂/卸：任务通知（既有）、模型厂家图标（v1.8，按会话切换重算
  // 渠道图标）、子代理累计行（P3：用会话快照的 running 边沿决定要不要轮询派发记录）。
  assert.equal(renderer.sessionSubscriptionCount(), 3)

  await renderer.setFeature('quotaLookup', true)
  assert.match(renderer.text('settings.section'), /额度查询/)
  assert.equal(renderer.hasSlot('conversation.input.right'), true)
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  assert.equal(calls.includes('quota'), true)
})

test('health diagnostics switch hides the tab, gates diagnostics RPCs, and hot-restores', async () => {
  const calls = []
  const renderer = createRenderer(async (channel, endpoint) => {
    calls.push(endpoint)
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'offline' }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'activity') return { ok: true, value: { hasActive: false, items: [] } }
    if (endpoint === 'diagnostics') return { ok: true, value: { checks: [], status: 'ok' } }
    if (endpoint === 'quota') return { ok: true, value: { providers: [], serverTime: Date.now() } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, days: {}, totals: {}, errors: {}, projects: [], indexedSessions: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'web') return { ok: true, value: { instanceId: 'new-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { featureSettings: { healthDiagnostics: false }, slotProps: { 'plugins.bundle.config': { view: 'page' } } })

  await renderer.load()
  // 关闭态：维护子页不渲染健康诊断，权限浅检查与完整诊断都不发请求（真门控，不是只隐藏）。
  renderer.mount('settings.section')
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  assert.doesNotMatch(renderer.text('settings.section'), /健康诊断/)
  assert.equal(calls.includes('permissions-plan'), false)
  assert.equal(calls.includes('diagnostics'), false)
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()

  // 插件配置卡的胶囊开关：默认关，点击立即恢复子页并发起权限浅检查。
  renderer.mount('plugins.bundle.config')
  renderer.findByTestId('feature-card-toggle').props.onClick()
  await renderer.flush()
  const healthSwitch = renderer.findByTestId('feature-switch-healthDiagnostics')
  assert.equal(healthSwitch.props['aria-checked'], 'false')
  healthSwitch.props.onClick()
  await renderer.flush()
  assert.equal(renderer.featureSettings().healthDiagnostics, true)
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /健康诊断/)
  assert.equal(calls.includes('permissions-plan'), true)

  // 点进健康诊断子页自动跑一次完整诊断。
  renderer.findButton('健康诊断').props.onClick()
  await renderer.flush()
  assert.equal(calls.includes('diagnostics'), true)

  // 再次关闭：子页即时消失（回落首个可用子页）；概览的运行指标轮询不受本开关影响。
  await renderer.setFeature('healthDiagnostics', false)
  assert.doesNotMatch(renderer.text('settings.section'), /健康诊断/)
  assert.equal(calls.filter((endpoint) => endpoint === 'health').length > 0, true)
})

test('service panel defers backup and permission reads until a page consumes them and does not refetch version on return', async () => {
  const calls = []
  const renderer = createRenderer(async (_, endpoint) => {
    calls.push(endpoint)
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'lazy' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true }, plugin: { current: '2.0.0', latest: '2.0.0', upToDate: true } } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'sessions-count') return { ok: true, value: { available: true, persisted: 0 } }
    if (endpoint === 'diagnostics') return { ok: true, value: { checks: [], status: 'ok' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { featureSettings: { healthDiagnostics: false, backupMaintenance: false, modelUsage: false, quotaLookup: false, subagentRoute: false, taskNotifications: false, modelProviderIcons: false } })
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  const count = (name) => calls.filter((entry) => entry === name).length
  assert.equal(count('version'), 1)
  assert.equal(count('check-update'), 1)
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  await renderer.setFeature('backupMaintenance', true)
  await renderer.setFeature('healthDiagnostics', true)
  assert.equal(count('backup-list'), 0, 'enabling features on another page does not start their reads')
  assert.equal(count('permissions-plan'), 0)
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  assert.equal(count('backup-list'), 1)
  assert.equal(count('permissions-plan'), 1)
  assert.equal(count('version'), 1, 'returning to overview reuses the loaded version')
  assert.equal(count('check-update'), 1, 'returning to overview reuses the update result')
  await renderer.findButton('维护').props.onClick()
  await renderer.findByTestId('maintenance-tab-backup').props.onClick()
  await renderer.flush()
  assert.equal(count('backup-list'), 1, 'opening backup after overview reuses its loaded list')
  renderer.disposeFactory()
})

test('mobile adaptation does not request viewport matching or listeners while disabled', async () => {
  // 隔离额度圆环自己的窄屏媒体查询，仅统计移动适配引擎的创建次数。
  const renderer = createRenderer(async (_, endpoint) => { throw new Error(`unexpected endpoint ${endpoint}`) }, {
    featureSettings: { quotaLookup: false },
  })
  let requested = 0
  let listeners = 0
  window.matchMedia = () => {
    requested += 1
    return { matches: false, addEventListener() { listeners += 1 }, removeEventListener() {} }
  }
  await renderer.load()
  assert.equal(requested, 0)
  assert.equal(listeners, 0)
  await renderer.setFeature('mobileAdaptation', true)
  assert.equal(requested, 1)
  assert.equal(listeners, 1)
  await renderer.setFeature('mobileAdaptation', false)
  await renderer.setFeature('mobileAdaptation', true)
  assert.equal(requested, 1, 're-enabling reuses the viewport query')
  assert.equal(listeners, 1)
  renderer.disposeFactory()
})

test('plugin registers balanced zh and en dictionaries', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  const dictionaries = renderer.dictionaries('dsh-service')
  assert.ok(dictionaries)
  assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort())
  const { readClientSource } = await import('../scripts/client-source.mjs')
  const { source } = await readClientSource()
  const block = source.split('// BEGIN shared locale keys')[1].split('// END shared locale keys')[0]
  const overrides = await readFile(new URL('../src/client/model-config-i18n.js', import.meta.url), 'utf8')
  const original = new Function(`${block}\n${overrides}\nreturn { zh, en }`)()
  for (const lang of ['zh', 'en']) {
    assert.ok(Object.keys(original[lang]).length > 1000)
    for (const [key, value] of Object.entries(original[lang])) assert.equal(dictionaries[lang][key], value, `${lang}.${key}`)
  }
})

test('health panel loads immediately, only polls system metrics every ten seconds, and stops after unmount', async () => {
  let healthCalls = 0
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'health') {
      assert.equal(payload.system, true)
      assert.equal(payload.includeProcess, true)
      assert.equal(payload.mode, healthCalls === 0 ? undefined : 'runtime')
      healthCalls += 1
      return {
        ok: true,
        value: {
          system: { uptimeSeconds: 3661, usedBytes: 157286400 },
          liveSessions: 2,
          persistedSessions: 7,
          activeAgents: 1,
          activeJobs: 3,
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, {
    initiallyUnmounted: ['settings.section'],
    featureSettings: { modelUsage: false, spaceCleanup: false, quotaLookup: false, gitActivity: false },
  })

  await renderer.load()
  assert.equal(healthCalls, 0)

  renderer.mount('settings.section')
  await renderer.flush()
  assert.equal(healthCalls, 1)
  assert.match(renderer.text('settings.section'), /运行时间.*1小时1分钟/)
  assert.match(renderer.text('settings.section'), /已用内存.*150 MB/)
  await renderer.advanceTimer(600)
  assert.deepEqual(renderer.pendingTimerDelays(), [10000])

  assert.equal(await renderer.advanceTimer(), 10000)
  assert.equal(healthCalls, 2)
  assert.deepEqual(renderer.pendingTimerDelays(), [10000])

  renderer.unmount('settings.section')
  assert.deepEqual(renderer.pendingTimerDelays(), [])
  assert.equal(healthCalls, 2)
})

test('overview expiry only refreshes checks on entry; runtime polls preserve alerts and storage', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const modes = []
  const renderer = createRenderer(async (_, endpoint, payload) => {
    if (endpoint !== 'health') return { ok: false, error: 'offline' }
    modes.push(payload.mode ?? 'full')
    if (payload.mode === 'runtime') return { ok: true, value: { rssBytes: 1024, cpuPercent: 8 } }
    return { ok: true, value: { rssBytes: 512, disk: { totalBytes: 100, availableBytes: 40 }, scheduleFailures: { failed: 1, names: ['weekly-audit'] } } }
  })
  await renderer.load()
  await settle(renderer)
  now += 61000
  await renderer.advanceTimer(10000)
  assert.deepEqual(modes, ['full', 'runtime'])
  assert.match(renderer.text(), /weekly-audit/)
  assert.match(nodeText(renderer.findByTestId('overview-card-storage')), /60%/)
  const revisit = async () => {
    renderer.findButton('模型统计').props.onClick()
    await renderer.flush()
    assert.equal(renderer.pendingTimerDelays().includes(600), false)
    renderer.findButton('概览').props.onClick()
    await settle(renderer)
  }
  await revisit()
  await revisit()
  assert.deepEqual(modes.slice(2), ['full', 'runtime'])
  renderer.disposeFactory()
})

test('health visibility edges keep a single-flight request and exactly one poll chain', async () => {
  let healthCalls = 0
  const pending = []
  const visListeners = new Set()
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener(type, handler) { if (type === 'visibilitychange') visListeners.add(handler) },
    removeEventListener(type, handler) { if (type === 'visibilitychange') visListeners.delete(handler) },
  }
  const fireVisibility = (state) => {
    globalThis.document.visibilityState = state
    for (const handler of [...visListeners]) handler()
  }
  try {
    const renderer = createRenderer(async (channel, endpoint) => {
      assert.equal(channel, '/dsh-service')
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'health-visibility' } }
      if (endpoint === 'health') {
        healthCalls += 1
        return new Promise((resolve) => pending.push(() => resolve({
          ok: true,
          value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, activeAgents: 0, activeJobs: 0 },
        })))
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    }, {
      initiallyUnmounted: ['settings.section'],
      featureSettings: { modelUsage: false, spaceCleanup: false, quotaLookup: false, gitActivity: false },
    })

    await renderer.load()
    renderer.mount('settings.section')
    await renderer.flush()
    assert.equal(healthCalls, 1, 'the overview issues exactly one immediate health request')
    await renderer.advanceTimer(600)
    assert.deepEqual(renderer.pendingTimerDelays(), [], 'no timer is armed while the request is still in flight')

    // 请求在飞时切后台再回前台：前台补拉不得并发第二次请求，也不得留下第二条链。
    fireVisibility('hidden')
    await renderer.flush()
    fireVisibility('visible')
    await renderer.flush()
    assert.equal(healthCalls, 1, 'the in-flight request already covers the foreground edge')
    await renderer.advanceTimer(600)
    assert.deepEqual(renderer.pendingTimerDelays(), [], 'still no timer before the request settles')

    pending.shift()()
    await renderer.flush()
    assert.equal(healthCalls, 1)
    assert.deepEqual(renderer.pendingTimerDelays(), [10000], 'exactly one poll chain is armed after settling')

    // 隐藏期间不轮询、不留空转定时器；恢复可见立即补一次。
    fireVisibility('hidden')
    await renderer.flush()
    assert.deepEqual(renderer.pendingTimerDelays(), [], 'hiding clears the poll chain')
    assert.equal(healthCalls, 1)
    fireVisibility('visible')
    await renderer.flush()
    assert.equal(healthCalls, 2, 'returning to the foreground refreshes immediately')
    pending.shift()()
    await renderer.flush()
    await renderer.advanceTimer(600)
    assert.deepEqual(renderer.pendingTimerDelays(), [10000])

    renderer.unmount('settings.section')
    await renderer.flush()
    assert.deepEqual(renderer.pendingTimerDelays(), [], 'unmount clears the poll chain')
    fireVisibility('visible')
    await renderer.flush()
    assert.equal(healthCalls, 2, 'unmount removes the health visibility listener')
  } finally {
    delete globalThis.document
  }
})

test('service panel puts versions first and renders switchable provider-prefixed usage charts by project', async () => {
  const day = new Date().toLocaleDateString('en-CA')
  let refreshes = 0
  let usageReads = 0
  const usage = {
    updatedAt: Date.now() - 301000,
    indexedSessions: 2,
    totals: { steps: 5, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 3000, cacheWriteTokens: 100, cacheHitRate: 3000 / 4100 },
    projects: [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }],
    errors: {
      models: [
        { key: 'deepseek/deepseek-chat|RATE_LIMIT|429', provider: 'deepseek', model: 'deepseek-chat', code: 'RATE_LIMIT', status: 429, message: 'rate limit exceeded', count: 4, projectId: 'project-1', projectTitle: 'Project One' },
        { key: 'deepseek/deepseek-chat|AUTH|401', provider: 'deepseek', model: 'deepseek-chat', code: 'AUTH', status: 401, message: 'invalid api key', count: 2, projectId: 'project-1', projectTitle: 'Project One' },
      ],
      tools: [
        { key: 'edit|FS_NOT_OBSERVED', tool: 'edit', code: 'FS_NOT_OBSERVED', message: 'edit requires reading <path> first — read the file, then retry', count: 5, projectId: 'project-1', projectTitle: 'Project One' },
        { key: 'grep|PATH_NOT_FOUND', tool: 'grep', code: 'PATH_NOT_FOUND', message: 'grep search failed: <path> not found', count: 2, projectId: 'project-1', projectTitle: 'Project One' },
      ],
    },
    days: {
      [day]: {
        totals: { steps: 5, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 3000, cacheWriteTokens: 100, cacheHitRate: 3000 / 4100 },
        projects: [{ id: 'project-1', title: 'Project One', path: '/workspace/project', totals: { steps: 14, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 3000, cacheWriteTokens: 100, cacheHitRate: 3000 / 4100 }, models: [
          { id: 'deepseek/deepseek-chat', provider: 'deepseek', model: 'deepseek-chat', totals: { steps: 5, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 3000, cacheWriteTokens: 100, cacheHitRate: 3000 / 4100 } },
          { id: 'openai/gpt-5', provider: 'openai', model: 'gpt-5', totals: { steps: 4, inputTokens: 900, outputTokens: 180, cacheReadTokens: 2000, cacheWriteTokens: 80, cacheHitRate: 0.6 } },
          { id: 'anthropic/claude', provider: 'anthropic', model: 'claude', totals: { steps: 3, inputTokens: 800, outputTokens: 160, cacheReadTokens: 1000, cacheWriteTokens: 60, cacheHitRate: 0.5 } },
          { id: 'google/gemini', provider: 'google', model: 'gemini', totals: { steps: 2, inputTokens: 700, outputTokens: 140, cacheReadTokens: 500, cacheWriteTokens: 40, cacheHitRate: 0.4 } },
        ] }],

      },
    },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: usage.updatedAt, errors: usage.errors } }
    if (endpoint === 'usage') { usageReads += 1; return { ok: true, value: usage } }
    if (endpoint === 'usage-refresh') { refreshes += 1; return { ok: true, value: usage } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { initialStorage: legacyOverviewStorage() })

  await renderer.load()
  assert.equal(usageReads, 0, 'opening the panel does not read the usage snapshot')
  assert.equal(refreshes, 0, 'opening the panel does not fold usage statistics')
  const overviewText = renderer.text('settings.section')
  // 六页单行导航：概览→模型统计→额度查询→模型配置→维护→配置（通知并入配置页、健康诊断并入维护页）。
  const primaryLabels = nodeText(renderer.findByTestId('service-tab-list'))
  assert.match(primaryLabels, /概览.*模型统计.*额度查询.*模型配置.*维护.*配置/)
  assert.doesNotMatch(primaryLabels, /健康诊断/)
  assert.equal(renderer.hasTest('service-nav-picker'), false, 'narrow navigation uses scrollable tabs instead of a native select dropdown')
  assert.doesNotMatch(overviewText, /服务控制提醒/)
  assert.match(overviewText, /版本信息.*资源监控.*系统 CPU 占用.*已用内存.*可用内存.*运行时间.*总内存.*平台.*Node 版本/)
  assert.equal(renderer.hasTest('overview-backup-card'), false, 'backup snapshot card is hidden by default until enabled by user')
  assert.match(overviewText, /报错信息.*最近 48 小时.*模型报错.*2 类.*工具报错.*2 类/)
  const overviewPanel = renderer.text(renderer.findByTestId('tab-panel'))
  assert.doesNotMatch(overviewPanel, /立即健康检查|文件权限|模型使用|备份管理|服务重启/)
  const overviewErrors = renderer.findByTestId('overview-errors-region')
  assert.equal(overviewErrors.props.style.border, undefined, 'only the overview cell owns the panel border')
  assert.equal(renderer.findByTestId('overview-errors-title').children[0], '报错信息')
  assert.doesNotMatch(renderer.text(overviewErrors), /报错信息/)
  await renderer.findButton('模型报错（2 类）').props.onClick()
  await renderer.flush()
  let expandedText = renderer.text('settings.section')
  assert.match(expandedText, /最近 48 小时.*RATE_LIMIT.*429.*4 次.*AUTH.*401.*2 次/)
  assert.ok(expandedText.indexOf('RATE_LIMIT') < expandedText.indexOf('AUTH'))
  assert.doesNotMatch(expandedText, /历史累计|FS_NOT_OBSERVED|PATH_NOT_FOUND/)
  await renderer.findButton('工具报错（2 类）').props.onClick()
  await renderer.flush()
  expandedText = renderer.text('settings.section')
  assert.match(expandedText, /edit.*FS_NOT_OBSERVED.*5 次.*grep.*PATH_NOT_FOUND.*2 次/)
  assert.doesNotMatch(expandedText, /\/workspace\/|README\.md|client\.js/)
  await openHealthPage(renderer)
  const healthText = renderer.text('settings.section')
  // 维护·健康诊断子页：「立即健康检查」驻留页头右缘，子标签行在页头之后、区块标题回到内容区。
  assert.match(healthText, /立即健康检查/)
  assert.match(healthText, /健康诊断.*会话管理.*技能.*备份维护.*重启/)
  assert.doesNotMatch(healthText, /版本信息|资源监控|模型使用/)
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.ok(usageReads >= 1, 'entering the usage page reads the cached snapshot')
  const text = renderer.text('settings.section')
  // 统计卡不再有「token 结构」标题与「按日期展示…」说明行，直接进入项目分页与图表。
  assert.doesNotMatch(text, /token 结构|按日期展示输入、输出和缓存 token。/)
  const projectTabs = renderer.findByTestId('usage-project-tabs')
  const activeProjectTab = renderer.findButton('全部项目')
  const usageChart = renderer.findByTestId('usage-chart')
  assert.equal(projectTabs.props.style.borderBottom.includes('solid'), true)
  assert.equal(activeProjectTab.props.style.color, 'var(--dsw-alias-brand-primary)')
  assert.equal(activeProjectTab.props.style.borderBottom, '2px solid var(--dsw-alias-brand-primary)')
  assert.ok(usageChart.props.style.background)
  assert.equal(renderer.findByTestId('usage-y-axis').props['aria-label'], 'token 纵轴')
  assert.equal(renderer.findAllByTestIdPrefix('usage-grid-').length, 5)
  assert.match(text, /4\.3千.*3\.23千.*2\.15千.*1\.08千.*0/)
  assert.match(usageChart.props.style.borderBottom, /solid/)
  assert.match(text, /输入 tok.*输出 tok.*缓存 tok/)
  const statisticsRegion = renderer.findByTestId('usage-statistics-region')
  assert.equal(statisticsRegion.props.style.background, 'transparent')
  assert.match(text, /今日.*输入 tok.*输出 tok.*缓存 tok.*成功模型步骤.*缓存命中率/)
  assert.match(text, /近 7 天.*输入 tok.*输出 tok.*缓存 tok.*成功模型步骤.*缓存命中率/)
  assert.match(text, /token 总量.*4\.3千/)
  assert.equal(renderer.findAllByTestIdPrefix('usage-summary-today-').length, 6)
  assert.equal(renderer.findAllByTestIdPrefix('usage-summary-range-').length, 6)
  for (const id of ['usage-period-today', 'usage-period-range']) {
    const periodCard = renderer.findByTestId(id)
    assert.equal(periodCard.props.style.background, 'var(--dsh-svc-raised-bg)')
    assert.equal(periodCard.props.style.border, '1px solid var(--dsw-alias-border-l1)')
  }
  assert.match(text, /1千|3千|4\.1千/)
  assert.match(text, /5 次/)
  assert.match(text, /deepseek\/deepseek-chat.*openai\/gpt-5.*anthropic\/claude/)
  assert.doesNotMatch(text, /google\/gemini/)
  assert.match(text, /展开其余 1 个模型/)
  // v0.31 用户点名：模型明细默认按「今日」口径排序（原近 7 天）。
  assert.match(text, /按今日 token 从多到少排列/)
  assert.match(text, /模型 \/ 渠道\s*token 总量\s*占比\s*输入 token\s*输出 token\s*缓存 token/)
  assert.match(text, /deepseek\/deepseek-chat\s*4\.3千\s*39\.6%\s*1千\s*200\s*3\.1千/)
  assert.equal(renderer.findByTestId('usage-model-sort-hint').children[0], '按今日 token 从多到少排列')
  assert.equal(renderer.findByTestId('usage-model-scope-today').props.style.color, 'var(--dsw-alias-brand-primary)')
  assert.notEqual(renderer.findByTestId('usage-model-scope-week').props.style.color, 'var(--dsw-alias-brand-primary)')
  assert.notEqual(renderer.findByTestId('usage-model-scope-all').props.style.color, 'var(--dsw-alias-brand-primary)')
  let topModelBars = renderer.findAllByTestIdPrefix('usage-model-bar-')
  assert.deepEqual(topModelBars.map((bar) => Number(bar.props['data-value'])), [4300, 3160, 2020])
  assert.equal(topModelBars[0].props['aria-label'], 'deepseek/deepseek-chat：今日 4.3千 token')
  assert.match(renderer.findByTestId('usage-range-7').props.title, /共 7 天，含今天/)
  assertPlainModelName(renderer, 'deepseek/deepseek-chat')
  assert.equal(topModelBars[0].children[0].props.style.width, '39.59%')
  assert.equal(topModelBars[1].children[0].props.style.width, '29.1%')
  assert.equal(renderer.findAllByTestIdPrefix('usage-model-segment-').length, 9)
  await renderer.findButton('展开其余 1 个模型').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /google\/gemini.*收起模型列表/)
  topModelBars = renderer.findAllByTestIdPrefix('usage-model-bar-')
  assert.deepEqual(topModelBars.map((bar) => Number(bar.props['data-value'])), [4300, 3160, 2020, 1380])
  assert.equal(topModelBars[3].children[0].props.style.width, '12.71%')
  assert.equal(topModelBars[0].children[0].props.style.width, '39.59%', 'expanding the list does not change the denominator')
  assert.equal(renderer.findAllByTestIdPrefix('usage-model-segment-').length, 12)
  await renderer.findButton('收起模型列表').props.onClick()
  await renderer.flush()
  assert.doesNotMatch(renderer.text('settings.section'), /google\/gemini/)
  const segments = renderer.findAllByTestIdPrefix('usage-segment-')
  assert.ok(segments.length >= 3)
  const visibleSegment = segments.find((segment) => Number(segment.props['data-value']) > 0)
  assert.ok(visibleSegment)
  visibleSegment.props.onMouseEnter({ clientX: 220, clientY: 140 })
  await renderer.flush()
  const tooltip = renderer.findByTestId('usage-tooltip')
  assert.equal(tooltip.props.style.position, 'fixed')
  assert.equal(tooltip.props.style.left, '232px')
  assert.equal(tooltip.props.style.top, '152px')
  // 悬停显示完整数值，命中率取宿主加权值 3000/4100 ≈ 73.2%；有缓存写入时展开读取/写入两行。
  const usageTipText = chartTooltipText(tooltip)
  assert.equal(usageTipText.includes(`日期：${day}\n输入 1,000 token\n输出 200 token\n缓存 Token 3,100 token\n读取 3,000 token\n写入 100 token\n总量 4,300 token\n成功模型步骤 5 次\n缓存命中率 73.2%`), true)
  assert.equal(tooltip.props.role, 'tooltip')
  visibleSegment.props.onMouseLeave()
  await renderer.flush()
  assert.doesNotMatch(renderer.text('settings.section'), /日期：.*输入.*Token/)
  assert.match(text, /缓存命中率/)
  assert.match(text, /Project One/)
  assert.doesNotMatch(text, /模型报错|工具报错|RATE_LIMIT|AUTH|FS_NOT_OBSERVED|PATH_NOT_FOUND|历史累计/)
  const plot = renderer.findByTestId('usage-plot')
  const xAxis = renderer.findByTestId('usage-x-axis')
  const bars = renderer.findAllByTestIdPrefix('usage-bar-')
  assert.equal(plot.props.style.height, '164px')
  assert.equal(xAxis.props.style.position, 'absolute')
  assert.equal(xAxis.props.style.bottom, '0')
  assert.equal(bars.length, 7)
  assert.equal(bars.some((bar) => Number.parseFloat(bar.props.style.height) > 112), true)
  // 进入统计页的边沿会补一次（挂载那次 + 进页那次），故此处只断言「已经补过」，不看确切次数。
  assert.ok(refreshes >= 1, 'entering the usage page folds at least once')
  assert.match(renderer.text('settings.section'), /输入 tok.*缓存命中率.*73\.2%/)
  const beforeManualRefresh = refreshes
  const unit = () => renderer.findByTestId('usage-token-format')
  assert.equal(unit().children[0], 'M/B')
  unit().props.onClick()
  await renderer.flush()
  assert.equal(unit().children[0], '万/亿')
  assert.equal(localStorage.getItem('dsh-service-usage-token-format'), 'en')
  const todayTotal = renderer.findByTestId('usage-summary-today-0').children[1]
  assert.equal(nodeText(todayTotal), '4.3K')
  assert.match(todayTotal.children[0].props.title, /4,300/)
  assert.match(renderer.findByTestId(`usage-heatmap-cell-${day}`).props['aria-label'], /4\.3K/)
  assert.match(renderer.findAllByTestIdPrefix('usage-model-bar-')[0].props['aria-label'], /4\.3K/)
  unit().props.onClick()
  await renderer.flush()
  assert.match(renderer.findByTestId(`usage-heatmap-cell-${day}`).props['aria-label'], /4\.3千/)
  assert.equal(refreshes, beforeManualRefresh)
  await renderer.findByTestId('usage-refresh').props.onClick()
  await renderer.flush()
  assert.equal(refreshes, beforeManualRefresh + 1, 'the manual click issues exactly one extra fold')
})

test('overview errors merge identical kinds across projects in the all-projects view and stay per-project under the filter', async () => {
  const day = new Date().toLocaleDateString('en-CA')
  // 真机形态：宿主按 项目×错误 分桶下发，同一 tool·code 在多个项目里各占一条。
  const usageErrors = {
    updatedAt: Date.now(),
    errors: {
      models: [
        { key: 'deepseek/deepseek-chat|RATE_LIMIT|429', provider: 'deepseek', model: 'deepseek-chat', code: 'RATE_LIMIT', status: 429, message: 'rate limit exceeded', count: 3, projectId: 'p1', projectTitle: 'Project One' },
        { key: 'deepseek/deepseek-chat|RATE_LIMIT|429', provider: 'deepseek', model: 'deepseek-chat', code: 'RATE_LIMIT', status: 429, message: 'rate limit exceeded', count: 1, projectId: 'p2', projectTitle: 'Project Two' },
      ],
      tools: [
        { key: 'bash|EXIT_1', tool: 'bash', code: 'EXIT_1', message: 'bash command exited with code 1', count: 40, projectId: 'p1', projectTitle: 'Project One' },
        { key: 'bash|EXIT_1', tool: 'bash', code: 'EXIT_1', message: 'bash command exited with code 1', count: 30, projectId: 'p2', projectTitle: 'Project Two' },
        { key: 'bash|EXIT_1', tool: 'bash', code: 'EXIT_1', message: 'bash command exited with code 1', count: 20, projectId: 'p3', projectTitle: 'Project Three' },
        { key: 'apply_patch|FS_PATCH_MISMATCH', tool: 'apply_patch', code: 'FS_PATCH_MISMATCH', message: 'apply_patch failed (FS_PATCH_MISMATCH)', count: 13, projectId: 'p1', projectTitle: 'Project One' },
        { key: 'apply_patch|FS_PATCH_MISMATCH', tool: 'apply_patch', code: 'FS_PATCH_MISMATCH', message: 'apply_patch failed (FS_PATCH_MISMATCH)', count: 7, projectId: 'p2', projectTitle: 'Project Two' },
        { key: 'ssh_exec|TOOL_ERROR', tool: 'ssh_exec', code: 'TOOL_ERROR', message: 'ssh_exec failed (TOOL_ERROR)', count: 9, projectId: 'p1', projectTitle: 'Project One' },
      ],
    },
  }
  const dayTotals = { steps: 5, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 3000, cacheWriteTokens: 100, cacheHitRate: 3000 / 4100 }
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 3,
    totals: dayTotals,
    projects: [
      { id: 'p1', title: 'Project One', path: '/w1' },
      { id: 'p2', title: 'Project Two', path: '/w2' },
      { id: 'p3', title: 'Project Three', path: '/w3' },
    ],
    errors: usageErrors.errors,
    days: {
      [day]: {
        totals: dayTotals,
        projects: [
          { id: 'p1', title: 'Project One', path: '/w1', totals: dayTotals, models: [] },
          { id: 'p2', title: 'Project Two', path: '/w2', totals: dayTotals, models: [] },
          { id: 'p3', title: 'Project Three', path: '/w3', totals: dayTotals, models: [] },
        ],
      },
    },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'inst-error-merge' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, platform: 'linux', arch: 'x64', nodeVersion: 'v24.22.3', liveSessions: 1, persistedSessions: 3, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'sessions-count') return { ok: true, value: { available: true, persisted: 3 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: usageErrors }
    if (endpoint === 'usage' || endpoint === 'usage-refresh') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { initialStorage: legacyOverviewStorage() })

  await renderer.load()
  await renderer.flush()

  // 全部项目视图（默认）：同 tool·code / provider·model·code·status 必须合并为一行，
  // 否则同一错误在每个项目里各占一行，看起来全是重复报错。
  assert.match(renderer.text('settings.section'), /报错信息.*最近 48 小时.*模型报错.*1 类.*工具报错.*3 类/)
  await renderer.findButton('模型报错（1 类）').props.onClick()
  await renderer.flush()
  let expandedText = renderer.text('settings.section')
  assert.match(expandedText, /deepseek\/deepseek-chat · RATE_LIMIT · 429.*4 次.*2 个项目/)
  assert.equal(renderer.findAllByTestIdPrefix('overview-error-bar-model-').length, 1)
  await renderer.findButton('工具报错（3 类）').props.onClick()
  await renderer.flush()
  expandedText = renderer.text('settings.section')
  // bash·EXIT_1 三项目 40+30+20 合并为一行 90 次；apply_patch 13+7 合并为一行 20 次；单项 ssh_exec 不加项目标注。
  assert.equal(renderer.findAllByTestIdPrefix('overview-error-bar-tool-').length, 3)
  assert.match(expandedText, /bash · EXIT_1.*90 次.*3 个项目.*apply_patch · FS_PATCH_MISMATCH.*20 次.*2 个项目.*ssh_exec · TOOL_ERROR.*9 次/)
  assert.doesNotMatch(expandedText, /40 次|30 次|13 次|7 次/)
  // 切到具体项目再回概览：恢复「跟随项目筛选」的原始粒度（不合并、不标注项目数）。
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  await renderer.findButton('Project Two').props.onClick()
  await renderer.flush()
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /模型报错.*1 类.*工具报错.*2 类/)
  const filteredText = renderer.text('settings.section')
  assert.equal(renderer.findAllByTestIdPrefix('overview-error-bar-tool-').length, 2)
  assert.match(filteredText, /bash · EXIT_1.*30 次.*apply_patch · FS_PATCH_MISMATCH.*7 次/)
  assert.doesNotMatch(filteredText, /个项目|90 次|20 次/)

  renderer.disposeFactory()
})

test('usage chart window switch redraws bars, summary card, and axis labels across 7/14/30/all', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const dayAt = (offset) => { const date = new Date(); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() - offset); return date }
  const dayKey = (offset) => { const date = dayAt(offset); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` }
  const dayLabel = (offset) => { const date = dayAt(offset); return `${date.getMonth() + 1}/${date.getDate()}` }
  // 相对当天铺 5 个稀疏日桶：今天/6 天前在 7 天窗内，13 天前只在 14 天窗内，20 天前只在 30 天窗内，
  // 40 天前只有累计看得见——四档窗口各有独占日，档位串窗即红。
  const dayTotals = (input) => ({ steps: input, inputTokens: input, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 })
  const dayBucket = (input) => ({ totals: dayTotals(input), projects: [{ id: 'p1', title: 'P1', path: '/p1', totals: dayTotals(input), models: [{ id: 'provider/model', totals: dayTotals(input) }] }] })
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 1,
    totals: dayTotals(4200),
    projects: [{ id: 'p1', title: 'P1', path: '/p1' }],
    errors: { models: [], tools: [] },
    days: Object.fromEntries([[0, 1000], [6, 500], [13, 700], [20, 900], [40, 1100]].map(([offset, input]) => [dayKey(offset), dayBucket(input)])),
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'usage-range' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 1, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    if (endpoint === 'usage-refresh') return { ok: true, value: { ...usage, updatedAt: ++usage.updatedAt } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()

  const bars = () => renderer.findAllByTestIdPrefix('usage-bar-')
  // 渲染替身的 text() 只认槽名；对单个节点递归收集字符串子树。
  const textOfNode = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return typeof node === 'string' ? node : ''
    if (Array.isArray(node)) return node.map(textOfNode).join('')
    return textOfNode(node.children)
  }
  const rangeCardText = () => textOfNode(renderer.findByTestId('usage-period-range').children)
  // 渲染替身把 map 结果作为单子节点嵌套一层：children[0] 才是逐日标签槽数组。
  const xLabels = () => renderer.findByTestId('usage-x-axis').children[0].map((child) => (child.children.length > 0 ? child.children[0] : ''))
  const assertActiveRange = (activeId) => {
    const slots = renderer.findByTestId('usage-x-axis').children[0]
    assert.equal(slots.at(-1).props.style.justifyContent, ['all', '30'].includes(activeId) ? 'flex-end' : 'center')
    assert.equal(slots.at(-1).props.style.whiteSpace, 'nowrap')
    assert.equal(slots[1].props.style.justifyContent, 'center')
    const gap = renderer.findByTestId('usage-x-axis').props.style.gap
    assert.equal(renderer.findByTestId('usage-plot').children[0].props.style.gap, gap)
    assert.equal(gap === 'clamp(8px, 4%, 40px)', activeId === '7')
    for (const rangeId of ['7', '14', '30', 'all']) {
      const tab = renderer.findByTestId(`usage-range-${rangeId}`)
      assert.equal(tab.props['aria-pressed'], rangeId === activeId)
      if (rangeId === activeId) assert.equal(tab.props.style.color, 'var(--dsw-alias-brand-primary)')
      else assert.notEqual(tab.props.style.color, 'var(--dsw-alias-brand-primary)')
    }
  }
  const switchRange = async (rangeId) => {
    await renderer.findByTestId(`usage-range-${rangeId}`).props.onClick()
    await renderer.flush()
  }

  // 默认近 7 天：视图与旧版完全一致（7 根柱、逐日标签、窗口卡只含今天+6 天前）。
  const header = renderer.findByTestId('usage-region-header')
  assert.equal(header.props.className, 'dshsvc-usage-header')
  assert.ok(!renderer.findByTestId('usage-statistics-region').props.className?.includes('dshsvc-usage-header'), 'chart tooltips stay outside the query container')
  const rangeTabs = renderer.findByTestId('usage-range-tabs')
  const refreshButton = renderer.findByTestId('usage-refresh')
  const actions = renderer.findNode((node) => node.props?.className === 'dshsvc-usage-actions').node
  assert.ok(header.children.includes(actions))
  assert.equal(actions.children[0], rangeTabs)
  assert.deepEqual(actions.children[1].children, [renderer.findByTestId('usage-token-format'), refreshButton])
  assert.equal(rangeTabs.props.className, 'dshsvc-usage-ranges')
  assert.match(refreshButton.props.className, /\bdshsvc-usage-refresh\b/)
  assert.equal(refreshButton.children[0].type, 'svg')
  assert.equal(refreshButton.props.title, '刷新统计')
  assert.match(refreshButton.props.className, /dshsvc-refresh-btn/)
  assertActiveRange('7')
  assert.equal(bars().length, 7)
  assert.deepEqual(xLabels(), [dayLabel(6), dayLabel(5), dayLabel(4), dayLabel(3), dayLabel(2), dayLabel(1), dayLabel(0)])
  assert.match(rangeCardText(), /近 7 天.*token 总量\s*1\.5千/)
  assert.doesNotMatch(rangeCardText(), /2\.2千/)

  await switchRange('14')
  assertActiveRange('14')
  assert.equal(bars().length, 14)
  assert.equal(bars()[0].props['data-testid'], `usage-bar-${dayKey(13)}`)
  // 标签锚定右端隔 2 天：今天必标（末槽），向左每 2 槽一标，空槽占位。
  assert.deepEqual(xLabels(), ['', dayLabel(12), '', dayLabel(10), '', dayLabel(8), '', dayLabel(6), '', dayLabel(4), '', dayLabel(2), '', dayLabel(0)])
  assert.equal(renderer.findByTestId('usage-plot').children[0].props.style.gap, '3px')
  assert.match(rangeCardText(), /近 14 天.*token 总量\s*2\.2千/)
  assert.doesNotMatch(rangeCardText(), /3\.1千/)

  await switchRange('30')
  assertActiveRange('30')
  assert.equal(bars().length, 30)
  assert.equal(bars()[0].props['data-testid'], `usage-bar-${dayKey(29)}`)
  assert.deepEqual(xLabels(), ['', '', '', '', dayLabel(25), '', '', '', '', dayLabel(20), '', '', '', '', dayLabel(15), '', '', '', '', dayLabel(10), '', '', '', '', dayLabel(5), '', '', '', '', dayLabel(0)])
  assert.equal(renderer.findByTestId('usage-plot').children[0].props.style.gap, '2px')
  assert.match(rangeCardText(), /近 30 天.*token 总量\s*3\.1千/)

  // 累计：从索引最早日期铺到今天（含中间空日共 41 根柱），40 天前的独占日进图。
  await switchRange('all')
  assertActiveRange('all')
  assert.equal(bars().length, 41)
  assert.equal(bars()[0].props['data-testid'], `usage-bar-${dayKey(40)}`)
  assert.equal(xLabels().filter(Boolean).length, 7, 'all-time labels thin to at most eight ticks')
  assert.equal(xLabels().at(-1), dayLabel(0))
  assert.match(rangeCardText(), /累计.*token 总量\s*4\.2千/)
  assert.equal(renderer.findByTestId('usage-chart-summary').children[0], '索引内累计用量 4.2千 token')

  // 刷新使模型聚合缓存重算；主图保持累计时，明细的近 7 天仍只取固定周窗口。
  await renderer.findByTestId('usage-model-scope-week').props.onClick()
  await renderer.findByTestId('usage-refresh').props.onClick()
  await renderer.flush()
  assertActiveRange('all')
  assert.equal(renderer.findByTestId('usage-model-bar-provider/model').props['data-value'], 1500)

  // 切回近 7 天：双向覆盖，回到默认视图。
  await switchRange('7')
  assertActiveRange('7')
  assert.equal(bars().length, 7)
  assert.match(rangeCardText(), /近 7 天.*token 总量\s*1\.5千/)

  // 纵轴、汇总和柱状图标签随显示模式切换，原始数据不变。
  usage.days = { [dayKey(0)]: dayBucket(1_000_000_000), [dayKey(1)]: dayBucket(999_900_000) }
  await renderer.findByTestId('usage-refresh').props.onClick()
  await renderer.flush()
  const axisLabels = renderer.findByTestId('usage-y-axis').children[0].map((tick) => tick.children[0])
  assert.deepEqual(axisLabels, ['10亿', '7.5亿', '5亿', '2.5亿', '0'])
  assert.match(rangeCardText(), /token 总量\s*20亿/)
  assert.equal(renderer.findByTestId(`usage-segment-${dayKey(1)}-inputTokens`).props['data-value'], 999_900_000)
  assert.equal(renderer.findNode((node) => node.props?.['aria-label'] === `${dayLabel(1)} 总用量 10亿 token`)?.node.type, 'div')
})

test('usage partial failures stay visible globally, explain stale rows in zh/en, and clear after recovery', async () => {
  const day = new Date().toLocaleDateString('en-CA')
  const totals = { steps: 2, inputTokens: 120, outputTokens: 30, cacheReadTokens: 40, cacheWriteTokens: 5, cacheHitRate: 40 / 165 }
  const usageWithFailure = {
    updatedAt: Date.now(),
    indexedSessions: 2,
    successfulSessions: 1,
    failedSessions: [{ id: 'legacy-v0', code: 'format-migration-failed', message: 'Session format migration was refused.', stale: true }],
    totals,
    projects: [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }],
    errors: { models: [], tools: [] },
    days: { [day]: { totals, projects: [{ id: 'project-1', title: 'Project One', path: '/workspace/project', totals, models: [] }] } },
  }
  const cleanUsage = { ...usageWithFailure, indexedSessions: 2, successfulSessions: 2, failedSessions: [] }
  let refreshes = 0
  let allowCleanRefresh = false
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'usage-partial' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageWithFailure }
    // 挂载/进页的自动补拉（新口径）一律回同一份带失败的载荷，让「跳过会话告警」断言测的是
    // 载荷本身而不是「恰好在 5 分钟窗口内所以没刷新」；只有测试显式放行后（模拟用户点「刷新统计」）
    // 才回干净数据。用开关而不是调用计数：自动补拉的出现次数会随触发边沿调整，计数断言很脆。
    if (endpoint === 'usage-refresh') { refreshes += 1; return { ok: true, value: allowCleanRefresh ? cleanUsage : usageWithFailure } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()

  assert.equal(renderer.hasTest('usage-statistics-region'), true, 'partial success keeps the chart')
  assert.equal(renderer.hasTest('usage-failure-warning'), true, 'failure warning is outside the statistics gate')
  assert.match(renderer.text('settings.section'), /全部项目.*成功统计 1 个会话，跳过 1 个会话/)
  assert.match(renderer.text('settings.section'), /统计结果可能包含.*旧缓存数据/)
  assert.doesNotMatch(renderer.text('settings.section'), /legacy-v0/)
  renderer.findByTestId('usage-failure-details-toggle').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /legacy-v0.*会话格式转换被拒绝/)
  assert.match(renderer.text('settings.section'), /保留上次统计（已过期，仍计入总量）/)

  renderer.setLocale('en')
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /Global session indexing.*1 sessions indexed successfully, 1 skipped/)
  assert.match(renderer.text('settings.section'), /Totals may include retained cached data/)
  assert.match(renderer.text('settings.section'), /legacy-v0.*Session format migration was refused/)
  assert.match(renderer.text('settings.section'), /Retained stale statistics \(included in totals\)/)

  // 放行干净数据后手动点刷新：告警才清除。
  allowCleanRefresh = true
  const beforeManual = refreshes
  renderer.findByTestId('usage-refresh').props.onClick()
  await renderer.flush()
  assert.equal(refreshes, beforeManual + 1, 'the manual click issues exactly one fold')
  assert.equal(renderer.hasTest('usage-failure-warning'), false, 'a clean manual refresh clears the warning')
  assert.equal(renderer.hasTest('usage-statistics-region'), true)
})

test('usage all-failed payload shows warning without indexed sessions and recovers on refresh', async () => {
  const failedUsage = {
    updatedAt: Date.now(),
    indexedSessions: 0,
    successfulSessions: 0,
    failedSessions: [{ id: 'broken-session', code: 'session-read-failed', message: '会话读取失败', stale: false }],
    totals: {},
    projects: [],
    errors: { models: [], tools: [] },
    days: {},
  }
  const recoveredUsage = {
    ...failedUsage,
    indexedSessions: 1,
    successfulSessions: 1,
    failedSessions: [],
  }
  let refreshes = 0
  let allowRecovery = false
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'usage-all-failed' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 1, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: failedUsage }
    // 挂载即无条件补拉（新口径）：首轮回同一份全失败载荷，让「全失败仍可见」测的是载荷本身；
    // 手动点「刷新统计」才回恢复后的数据。
    // 同上一用例：自动补拉一律回全失败载荷，只有测试放行（模拟手动刷新）才回恢复后的数据。
    if (endpoint === 'usage-refresh') { refreshes += 1; return { ok: true, value: allowRecovery ? recoveredUsage : failedUsage } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  renderer.setLocale('en')
  await renderer.flush()

  assert.equal(renderer.hasTest('usage-failure-warning'), true, 'all failures remain visible with indexedSessions=0')
  assert.equal(renderer.hasTest('usage-statistics-region'), false)
  assert.match(renderer.text('settings.section'), /Global session indexing.*0 sessions indexed successfully, 1 skipped/)
  renderer.findByTestId('usage-failure-details-toggle').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /broken-session.*Session could not be opened or read.*No cached data, excluded from totals/)

  allowRecovery = true
  const beforeManual = refreshes
  renderer.findButton('Refresh usage').props.onClick()
  await renderer.flush()
  assert.equal(refreshes, beforeManual + 1, 'the manual click issues exactly one fold')
  assert.equal(renderer.hasTest('usage-failure-warning'), false)
})

test('usage failure warning can be dismissed and stays dismissed until a new failure appears', async () => {
  const day = new Date().toLocaleDateString('en-CA')
  const totals = { steps: 1, inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }
  const usageWith = (failedSessions) => ({
    updatedAt: Date.now(),
    indexedSessions: 1 + failedSessions.length,
    successfulSessions: 1,
    failedSessions,
    totals,
    projects: [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }],
    errors: { models: [], tools: [] },
    days: { [day]: { totals, projects: [{ id: 'project-1', title: 'Project One', path: '/workspace/project', totals, models: [] }] } },
  })
  const original = [{ id: 'legacy-v0', code: 'session-read-failed', message: 'x', stale: true }]
  let current = usageWith(original)
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'usage-dismiss' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: current }
    if (endpoint === 'usage-refresh') return { ok: true, value: current }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('usage-failure-warning'), true, 'the warning is visible before dismissal')

  renderer.findByTestId('usage-failure-dismiss').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('usage-failure-warning'), false, 'dismissing hides the warning')
  assert.equal(typeof localStorage.getItem('dsh-service-usage-failures-dismissed'), 'string', 'the dismissal is remembered')

  // 同一组失败：刷新后仍然静音（指纹未变）
  renderer.findByTestId('usage-refresh').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('usage-failure-warning'), false, 'the same failure set stays dismissed across refreshes')

  // 出现新的失败会话：指纹变化 → 告警必须重新出现，不能被「关一次」永久静音
  current = usageWith([...original, { id: 'another-bad-session', code: 'format-migration-failed', message: 'y', stale: true }])
  renderer.findByTestId('usage-refresh').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('usage-failure-warning'), true, 'a new skipped session resurfaces the warning')

  // 只改顺序（同一集合）不得误判为新失败
  renderer.findByTestId('usage-failure-dismiss').props.onClick()
  await renderer.flush()
  current = usageWith([...current.failedSessions].reverse())
  renderer.findByTestId('usage-refresh').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('usage-failure-warning'), false, 'reordering the same failure set must not resurface the warning')
})

test('usage failure warning dismissal persists across a fresh mount', async () => {
  const day = new Date().toLocaleDateString('en-CA')
  const totals = { steps: 1, inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }
  const failures = [{ id: 'legacy-v0', code: 'session-read-failed', message: 'x', stale: true }]
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 2,
    successfulSessions: 1,
    failedSessions: failures,
    totals,
    projects: [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }],
    errors: { models: [], tools: [] },
    days: { [day]: { totals, projects: [{ id: 'project-1', title: 'Project One', path: '/workspace/project', totals, models: [] }] } },
  }
  const createUsageRenderer = (initialStorage) => createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'usage-dismiss-remount' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    if (endpoint === 'usage-refresh') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { initialStorage })

  const first = createUsageRenderer()
  await first.load()
  first.mount('settings.section')
  await first.flush()
  await first.findButton('模型统计').props.onClick()
  await first.flush()
  assert.equal(first.hasTest('usage-failure-warning'), true)
  first.findByTestId('usage-failure-dismiss').props.onClick()
  await first.flush()
  assert.equal(first.hasTest('usage-failure-warning'), false)
  const storedFingerprint = localStorage.getItem('dsh-service-usage-failures-dismissed')
  assert.equal(typeof storedFingerprint, 'string', 'the dismissal fingerprint is written to storage')

  // 重开设置页（新挂载 + 从持久化键恢复，模拟刷新页面）：关闭状态必须读回，不能又冒出来。
  const second = createUsageRenderer({ 'dsh-service-usage-failures-dismissed': storedFingerprint })
  await second.load()
  second.mount('settings.section')
  await second.flush()
  await second.findButton('模型统计').props.onClick()
  await second.flush()
  assert.equal(second.hasTest('usage-failure-warning'), false, 'the dismissal survives a fresh mount')

  // 清掉记忆键 → 告警恢复（用户可主动找回）
  const third = createUsageRenderer()
  await third.load()
  third.mount('settings.section')
  await third.flush()
  await third.findButton('模型统计').props.onClick()
  await third.flush()
  assert.equal(third.hasTest('usage-failure-warning'), true, 'clearing the stored key brings the warning back')
})

test('usage old payload without failedSessions remains compatible', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'usage-legacy' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 1, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: Date.now(), indexedSessions: 1, totals: {}, projects: [], days: {}, errors: {} } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('usage-failure-warning'), false)
  assert.equal(renderer.hasTest('usage-refresh-fallback'), false)
})

test('usage model list re-sorts and relabels when switching between total and today scopes', async () => {
  const formatDay = (offset) => {
    const date = new Date()
    date.setDate(date.getDate() - offset)
    return date.toLocaleDateString('en-CA')
  }
  const totals = (steps, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens) => ({ steps, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, cacheHitRate: cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens) })
  const projectModels = (models) => [{ id: 'project-1', title: 'Project One', path: '/workspace/project', totals: { steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }, models }]
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 2,
    totals: {},
    projects: [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }],
    errors: { models: [], tools: [] },
    days: {
      [formatDay(9)]: {
        // 窗口外的旧用量：只进「累计」口径，让 claude 在累计下反超 gpt-5。
        totals: totals(2, 800, 200, 800, 200),
        projects: projectModels([
          { id: 'anthropic/claude', provider: 'anthropic', model: 'claude', totals: totals(2, 800, 200, 800, 200) },
        ]),
      },
      [formatDay(1)]: {
        totals: totals(8, 2500, 500, 7500, 250),
        projects: projectModels([
          // 昨日 gemini 独大：总量口径登顶，今日口径无数据跌出前三。
          { id: 'google/gemini', provider: 'google', model: 'gemini', totals: totals(6, 2000, 400, 6000, 200) },
          { id: 'deepseek/deepseek-chat', provider: 'deepseek', model: 'deepseek-chat', totals: totals(2, 500, 100, 1500, 50) },
        ]),
      },
      [formatDay(0)]: {
        totals: totals(12, 2700, 540, 6000, 240),
        projects: projectModels([
          { id: 'deepseek/deepseek-chat', provider: 'deepseek', model: 'deepseek-chat', totals: totals(5, 1000, 200, 3000, 100) },
          { id: 'openai/gpt-5', provider: 'openai', model: 'gpt-5', totals: totals(4, 900, 180, 2000, 80) },
          { id: 'anthropic/claude', provider: 'anthropic', model: 'claude', totals: totals(3, 800, 160, 1000, 60) },
        ]),
      },
    },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()

  const barValues = () => renderer.findAllByTestIdPrefix('usage-model-bar-').map((bar) => Number(bar.props['data-value']))
  // 默认今日口径：只聚合今天的数据——gemini 无今日用量消失，claude 进入前三且无折叠。
  assert.equal(renderer.findByTestId('usage-model-sort-hint').children[0], '按今日 token 从多到少排列')
  assert.equal(renderer.findByTestId('usage-model-scope-today').props.style.color, 'var(--dsw-alias-brand-primary)')
  assert.deepEqual(barValues(), [4300, 3160, 2020])
  assert.doesNotMatch(renderer.text('settings.section'), /google\/gemini/)
  assert.equal(renderer.findByTestId('usage-model-bar-deepseek/deepseek-chat').props['aria-label'], 'deepseek/deepseek-chat：今日 4.3千 token')
  // 切到近 7 天：昨日巨量的 gemini 登顶 [8600, 6450, 3160]，claude 被折叠（第 9 天旧用量不计入）。
  await renderer.findByTestId('usage-model-scope-week').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('usage-model-sort-hint').children[0], '按近 7 天 token 从多到少排列')
  assert.deepEqual(barValues(), [8600, 6450, 3160])
  assert.equal(nodeText(renderer.findByTestId('usage-model-share-google/gemini')), '42.5%', 'share includes the hidden fourth model')
  const heatCells = renderer.findAllByTestIdPrefix('usage-heatmap-cell-')
  assert.equal(heatCells.filter(cell => cell.props.tabIndex === 0).length, 1)
  const focusTarget = { getBoundingClientRect: () => ({ left: 30, top: 40, width: 20, height: 20 }) }
  heatCells[0].props.onFocus({ currentTarget: focusTarget })
  await renderer.flush()
  assert.equal(renderer.hasTest('usage-heatmap-tooltip'), true)
  heatCells[0].props.onBlur()
  await renderer.flush()
  assert.equal(renderer.hasTest('usage-heatmap-tooltip'), false)
  assert.match(renderer.text('settings.section'), /展开其余 1 个模型/)
  assert.equal(renderer.findByTestId('usage-model-bar-google/gemini').props['aria-label'], 'google/gemini：近 7 天 8.6千 token')
  // 切到累计：第 9 天旧用量并入，claude（4020）反超 gpt-5 进入前三。
  await renderer.findByTestId('usage-model-scope-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('usage-model-sort-hint').children[0], '按累计 token 从多到少排列')
  assert.deepEqual(barValues(), [8600, 6450, 4020])
  assert.match(renderer.text('settings.section'), /展开其余 1 个模型/)
  assert.equal(renderer.findByTestId('usage-model-bar-anthropic/claude').props['aria-label'], 'anthropic/claude：累计 4.02千 token')
  // 切回默认今日口径：排序恢复初始视图。
  await renderer.findByTestId('usage-model-scope-today').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('usage-model-sort-hint').children[0], '按今日 token 从多到少排列')
  assert.deepEqual(barValues(), [4300, 3160, 2020])
  assert.doesNotMatch(renderer.text('settings.section'), /google\/gemini/)
})

test('usage model list renders provider icons, responds to quota adaptation, and respects feature toggle', async () => {
  const today = new Date().toLocaleDateString('en-CA')
  const totals = (steps, inputTokens, outputTokens) => ({
    steps, inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0,
  })
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 1,
    projects: [{ id: 'p1', title: 'Workspace', path: '/tmp/ws' }],
    days: {
      [today]: {
        totals: totals(6, 600, 60),
        projects: [{
          id: 'p1',
          totals: totals(6, 600, 60),
          models: [
            { id: 'opencode-go/deepseek-v4.1-flash', provider: 'opencode-go', model: 'deepseek-v4.1-flash', totals: totals(3, 300, 30) },
            { id: 'cpa/gpt-6.3-astra', provider: 'cpa', model: 'gpt-6.3-astra', totals: totals(2, 200, 20) },
            { id: 'zai-coding-cn/glm-5.3-flash', provider: 'zai-coding-cn', model: 'glm-5.3-flash', totals: totals(1, 100, 10) },
          ],
        }],
      },
    },
  }
  const renderer = createRenderer(async (_, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.2.3-alpha.3', instanceId: 'i1' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.2.3-alpha.3', latest: '0.2.3-alpha.3', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 1, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()

  const opencodeIcon = renderer.findByTestId('usage-model-icon-opencode-go/deepseek-v4.1-flash')
  assert.equal(opencodeIcon.props['data-dshsvc-model-icon'], 'opencode')
  assert.ok(String(opencodeIcon.props.style.WebkitMask).startsWith('url("data:image/svg+xml,'))
  assert.equal(opencodeIcon.props.style.backgroundColor, 'currentColor')

  const zaiIcon = renderer.findByTestId('usage-model-icon-zai-coding-cn/glm-5.3-flash')
  assert.equal(zaiIcon.props['data-dshsvc-model-icon'], 'zhipu')
  assert.ok(String(zaiIcon.props.style.backgroundImage).startsWith('url("data:image/svg+xml,'))

  assert.equal(renderer.hasTest('usage-model-icon-cpa/gpt-6.3-astra'), false)

  renderer.moduleExports().modelProviderIcons.quotaStore.publish({
    serverTime: Date.now(),
    providers: [{ provider: 'cpa', adapted: true, kind: 'cliproxy', kindSource: 'config', windows: [] }],
  })
  await renderer.flush()
  assert.equal(renderer.findByTestId('usage-model-icon-cpa/gpt-6.3-astra').props['data-dshsvc-model-icon'], 'cliproxy')

  await renderer.setFeature('modelProviderIcons', false)
  await renderer.flush()
  assert.equal(renderer.hasTest('usage-model-icon-opencode-go/deepseek-v4.1-flash'), false)
  assert.equal(renderer.hasTest('usage-model-icon-cpa/gpt-6.3-astra'), false)
  assert.equal(renderer.hasTest('usage-model-icon-zai-coding-cn/glm-5.3-flash'), false)
  assert.ok(renderer.hasTest('usage-model-row-cpa/gpt-6.3-astra'))
})

test('usage hover reuses daily buckets and a replacement snapshot invalidates even with identical timestamps', async () => {
  const key = new Date().toLocaleDateString('en-CA')
  let reads = 0
  const snapshot = (inputTokens) => {
    const totals = { steps: 1, inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
    return { updatedAt: 123, indexedSessions: 1, projects: [], days: {
      get [key]() { reads++; return { totals, projects: [] } },
    } }
  }
  let current = snapshot(101)
  const renderer = createRenderer(async (_, endpoint) => {
    if (endpoint === 'usage' || endpoint === 'usage-refresh') return { ok: true, value: current }
    throw new Error(endpoint)
  })
  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  const cell = () => renderer.findByTestId(`usage-heatmap-cell-${key}`).props
  const baseline = reads
  assert.ok(baseline > 0)
  cell().onMouseEnter({ clientX: 5, clientY: 5 })
  await renderer.flush()
  assert.equal(reads, baseline, 'hover must not traverse the source again')
  cell().onMouseLeave()
  current = snapshot(202)
  await renderer.findByTestId('usage-refresh').props.onClick()
  await renderer.flush()
  assert.equal(cell()['data-value'], 202)
  const zh = cell()['aria-label']
  renderer.setLocale('en')
  await renderer.flush()
  assert.notEqual(cell()['aria-label'], zh)
  renderer.disposeFactory()
})

// 热力日历：覆盖宿主索引内**全部**日期（不止主图的 7 天），列按 ISO 周一对齐、强度四档、
// 随项目筛选联动，并渲染在统计卡最下方（模型列表之后）。
// 日用量热力日历：按自然年展示，列对齐周一，支持年份切换；小时打卡图保持原样。
test('usage heatmap calendar covers the full calendar year, switches years, and follows the project filter', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const todayKey = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
  const currentYear = today.getFullYear()
  const previousYear = currentYear - 1
  const prevKey = (month, day) => `${previousYear}-${pad(month)}-${pad(day)}`
  const totals = (tokens, steps) => ({
    steps,
    inputTokens: tokens,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheHitRate: 0.5,
  })
  const projectModels = (models) => [{ id: 'project-1', title: 'Project One', path: '/workspace/project', totals: totals(0, 0), models }]
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 1,
    totals: {},
    projects: [
      { id: 'project-1', title: 'Project One', path: '/workspace/project' },
      { id: 'project-2', title: 'Project Two', path: '/workspace/project-two' },
    ],
    errors: { models: [], tools: [] },
    days: {
      [prevKey(1, 1)]: { totals: totals(100, 1), projects: projectModels([]) },
      [prevKey(1, 15)]: { totals: totals(40, 1), projects: projectModels([]) },
      [prevKey(2, 1)]: { totals: totals(200, 1), projects: projectModels([]) },
      [prevKey(3, 1)]: { totals: totals(201, 1), projects: projectModels([]) },
      [prevKey(4, 1)]: {
        totals: totals(50, 2),
        projects: [...projectModels([]), { id: 'project-2', title: 'Project Two', path: '/workspace/project-two', totals: totals(900, 5), models: [] }],
      },
      [prevKey(12, 31)]: { totals: totals(400, 8), projects: projectModels([]) },
      [todayKey]: { totals: totals(400, 8), projects: projectModels([]) },
    },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()

  const expectedColumns = (year) => {
    const start = new Date(year, 0, 1)
    const end = new Date(year, 11, 31)
    const gridStart = new Date(start)
    gridStart.setDate(gridStart.getDate() - ((gridStart.getDay() + 6) % 7))
    let count = 0
    for (const cursor = new Date(gridStart); cursor.getTime() <= end.getTime(); cursor.setDate(cursor.getDate() + 7)) count += 1
    return count
  }
  const daysInYear = (year) => (new Date(year, 1, 29).getMonth() === 1 ? 366 : 365)
  const currentYearDayCount = Math.round((Date.UTC(currentYear, today.getMonth(), today.getDate()) - Date.UTC(currentYear, 0, 1)) / 86400000) + 1

  const heatmap = renderer.findByTestId('usage-heatmap')
  assert.match(heatmap.props.style.border, /solid/)
  assert.equal(renderer.findByTestId('usage-heatmap-title').children[0], '每日用量日历')
  // 热力块头不含汇总提示行，仅保留标题与维度切换。
  assert.equal(renderer.findAllByTestIdPrefix('usage-heatmap-summary').length, 0)

  // 默认显示当前年：从 1 月 1 日到今天，未来日期不渲染。
  const currentCells = renderer.findAllByTestIdPrefix('usage-heatmap-cell-')
  const currentKeys = currentCells.map((cell) => cell.props['data-testid'].replace('usage-heatmap-cell-', ''))
  assert.equal(currentKeys[0], `${currentYear}-01-01`)
  assert.equal(currentKeys.at(-1), todayKey, 'current-year grid must end on today')
  assert.equal(currentKeys.length, currentYearDayCount)
  assert.equal(currentCells.filter((cell) => cell.props.tabIndex === 0).length, 1, 'exactly one cell is the tab stop')
  const currentColumns = renderer.findByTestId('usage-heatmap-grid').children[0]
  assert.equal(currentColumns.length, expectedColumns(currentYear))
  for (const column of currentColumns) assert.equal(column.children[0].length, 7)
  assert.equal(renderer.findByTestId('usage-heatmap-scroll').props.style.overflowX, 'auto')
  assert.equal(currentCells[0].props.className, 'dshsvc-git-cell')
  const currentStats = nodeText(renderer.findByTestId('usage-calendar-stats'))
  assert.match(currentStats, new RegExp(`^${currentYear}`))
  assert.match(currentStats, /活跃 1 天/)
  assert.match(currentStats, new RegExp(`峰值日 ${todayKey}`))
  const yearButtons = renderer.findByTestId('usage-heatmap-years')
  assert.equal(yearButtons.props.role, 'group')
  assert.equal(renderer.findByTestId(`usage-heatmap-year-${currentYear}`).props['aria-pressed'], true)
  assert.equal(renderer.findByTestId(`usage-heatmap-year-${previousYear}`).props['aria-pressed'], false)

  // 切到上一年：展示完整自然年（1/1–12/31），年外日期不渲染（仅隐藏占位）。
  await renderer.findByTestId(`usage-heatmap-year-${previousYear}`).props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId(`usage-heatmap-year-${previousYear}`).props['aria-pressed'], true)
  const cells = renderer.findAllByTestIdPrefix('usage-heatmap-cell-')
  const cellKeys = cells.map((cell) => cell.props['data-testid'].replace('usage-heatmap-cell-', ''))
  assert.equal(cellKeys.length, daysInYear(previousYear))
  assert.equal(cellKeys[0], `${previousYear}-01-01`)
  assert.equal(cellKeys.at(-1), `${previousYear}-12-31`)
  assert.equal(renderer.hasTest(`usage-heatmap-cell-${previousYear - 1}-12-31`), false)
  assert.equal(renderer.hasTest(`usage-heatmap-cell-${previousYear + 1}-01-01`), false)
  const columns = renderer.findByTestId('usage-heatmap-grid').children[0]
  assert.equal(columns.length, expectedColumns(previousYear))
  for (const column of columns) assert.equal(column.children[0].length, 7)
  const statsText = nodeText(renderer.findByTestId('usage-calendar-stats'))
  assert.match(statsText, new RegExp(`^${previousYear}`))
  assert.match(statsText, /活跃 6 天/)
  assert.match(statsText, new RegExp(`峰值日 ${prevKey(12, 31)}`))

  // 峰值 400，10%、25%、50% 边界归入对应强度档。
  const cellByKey = new Map(cells.map((cell) => [cell.props['data-testid'].replace('usage-heatmap-cell-', ''), cell]))
  for (const [key, level] of [[prevKey(1, 1), 2], [prevKey(1, 15), 1], [prevKey(2, 1), 3], [prevKey(3, 1), 4], [prevKey(4, 1), 2], [prevKey(12, 31), 4], [prevKey(1, 2), 0]]) {
    const cell = cellByKey.get(key).props
    assert.equal(cell['data-level'], level)
    assert.ok(cell.style.background.startsWith(`var(--dsh-svc-git-${level},`))
    assert.equal(cell.style.background, renderer.findByTestId(`usage-heatmap-legend-${level}`).props.style.background)
  }
  assert.equal(Number(cellByKey.get(prevKey(12, 31)).props['data-value']), 400)
  // 无记录日：level 0，且 aria 仍给出可读日期（屏幕阅读器不应遇到空白格）。
  const emptyCell = cellByKey.get(prevKey(1, 2))
  assert.match(emptyCell.props['aria-label'], /：0 token · 0 次模型步骤$/)
  assert.equal(Number(emptyCell.props['data-value']), 0)
  // 图例五档（0..4）齐全。
  assert.equal(renderer.findAllByTestIdPrefix('usage-heatmap-legend-').length, 5)

  // 悬浮提示：fixed 跟随指针，内容为当日明细。
  cellByKey.get(prevKey(12, 31)).props.onMouseEnter({ clientX: 300, clientY: 400 })
  await renderer.flush()
  const tooltip = renderer.findByTestId('usage-heatmap-tooltip')
  assert.equal(tooltip.props.style.position, 'fixed')
  assert.equal(tooltip.props.style.left, '312px')
  assert.equal(tooltip.props.style.top, '412px')
  const heatTipText = chartTooltipText(tooltip)
  assert.match(heatTipText, new RegExp(`^${prevKey(12, 31)}\nToken 用量 400 token\n模型步骤 8 次$`))
  // 指针微移：更新坐标且不变 id 时平滑跟随
  cellByKey.get(prevKey(12, 31)).props.onMouseMove({ clientX: 305, clientY: 415 })
  await renderer.flush()
  const movedTooltip = renderer.findByTestId('usage-heatmap-tooltip')
  assert.equal(movedTooltip.props.style.left, '317px')
  assert.equal(movedTooltip.props.style.top, '427px')
  cellByKey.get(prevKey(12, 31)).props.onMouseLeave()
  await renderer.flush()
  assert.equal(renderer.findByTestId('usage-heatmap-grid').props.role, 'group', 'the group must expose its individually labelled days')
  assert.equal(cellByKey.get(prevKey(12, 31)).props.role, 'img')

  // 项目筛选联动：切到 project-2 后只统计该项目的用量。
  await renderer.findByTestId('usage-project-tab-project-2').props.onClick()
  await renderer.flush()
  const filteredStats = nodeText(renderer.findByTestId('usage-calendar-stats'))
  assert.match(filteredStats, /活跃 1 天/)
  assert.match(filteredStats, new RegExp(`峰值日 ${prevKey(4, 1)}`))
  assert.equal(renderer.findAllByTestIdPrefix('usage-heatmap-cell-').filter((cell) => Number(cell.props['data-value']) > 0).length, 1)

  // 位置：必须排在模型列表之后（统计卡最下方）。
  const located = renderer.findNode((node) => node.props?.['data-testid'] === 'usage-card')
  const order = []
  const walk = (node) => {
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    if (node === null || typeof node !== 'object') return
    if (typeof node.props?.['data-testid'] === 'string') order.push(node.props['data-testid'])
    for (const child of node.children || []) walk(child)
  }
  walk(located.node)
  assert.ok(order.includes('usage-model-list'), 'model list must be rendered')
  assert.ok(order.indexOf('usage-model-list') < order.indexOf('usage-heatmap'), 'heatmap must come after the model list')
})

// 与概览复用自适应年度网格，仅窄屏需要横向滚动。
test('usage heatmap fits the selected calendar year using the overview grid', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const currentYear = today.getFullYear()
  const previousYear = currentYear - 1
  const previousYearDays = new Date(previousYear, 1, 29).getMonth() === 1 ? 366 : 365
  const days = {}
  for (let offset = 0; offset < previousYearDays; offset += 1) {
    const date = new Date(previousYear, 0, 1 + offset)
    const key = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    const total = { steps: 1, inputTokens: 100 + offset, outputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 1, cacheHitRate: 0.3 }
    days[key] = { totals: total, projects: [{ id: 'p1', title: 'P1', path: '/p1', totals: total, models: [] }] }
  }
  const todayKey = `${currentYear}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`
  const todayTotal = { steps: 1, inputTokens: 50, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
  days[todayKey] = { totals: todayTotal, projects: [{ id: 'p1', title: 'P1', path: '/p1', totals: todayTotal, models: [] }] }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: Date.now(), indexedSessions: 1, totals: {}, projects: [{ id: 'p1', title: 'P1', path: '/p1' }], days, errors: { models: [], tools: [] } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()

  const currentYearDayCount = Math.round((Date.UTC(currentYear, today.getMonth(), today.getDate()) - Date.UTC(currentYear, 0, 1)) / 86400000) + 1
  assert.equal(renderer.findAllByTestIdPrefix('usage-heatmap-cell-').length, currentYearDayCount)
  await renderer.findByTestId(`usage-heatmap-year-${previousYear}`).props.onClick()
  await renderer.flush()
  const cells = renderer.findAllByTestIdPrefix('usage-heatmap-cell-')
  assert.equal(cells.length, previousYearDays)
  assert.equal(cells.length > 140, true, 'full-year grid must not be capped at 20 weeks')
  const columns = renderer.findByTestId('usage-heatmap-grid').children[0]
  const start = new Date(previousYear, 0, 1)
  const end = new Date(previousYear, 11, 31)
  const gridStart = new Date(start)
  gridStart.setDate(gridStart.getDate() - ((gridStart.getDay() + 6) % 7))
  let expectedColumns = 0
  for (const cursor = new Date(gridStart); cursor.getTime() <= end.getTime(); cursor.setDate(cursor.getDate() + 7)) expectedColumns += 1
  assert.equal(columns.length, expectedColumns)
  for (const column of columns) assert.equal(column.children[0].length, 7)
  const grid = renderer.findByTestId('usage-heatmap-grid')
  assert.equal(grid.props.className, 'dshsvc-git-grid')
  assert.equal(grid.props.style.gridTemplateColumns, `repeat(${expectedColumns}, minmax(0, 1fr))`)
  assert.equal(cells[0].props.className, 'dshsvc-git-cell')
  assert.equal(cells[0].props.style.width, undefined)
  assert.equal(cells[0].props.style.height, undefined)
  const scroll = renderer.findByTestId('usage-heatmap-scroll')
  assert.equal(scroll.props.style.overflowX, 'auto')
  assert.match(nodeText(renderer.findByTestId('usage-calendar-stats')), new RegExp(`活跃 ${previousYearDays} 天`))
})

test('usage heatmap year grid columns always follow the calendar year layout', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const currentYear = today.getFullYear()
  const previousYears = [currentYear - 1, currentYear - 2, currentYear - 3]
  const days = {}
  const totals = { steps: 1, inputTokens: 50, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
  for (const year of previousYears) {
    days[`${year}-01-01`] = { totals, projects: [{ id: 'p1', title: 'P1', path: '/p1', totals, models: [] }] }
  }
  days[`${currentYear}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`] = { totals, projects: [{ id: 'p1', title: 'P1', path: '/p1', totals, models: [] }] }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'test-inst' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1024, liveSessions: 1, persistedSessions: 1, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: Date.now(), indexedSessions: 1, totals: {}, projects: [{ id: 'p1', title: 'P1', path: '/p1' }], days, errors: { models: [], tools: [] } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  for (const year of previousYears) {
    await renderer.findByTestId(`usage-heatmap-year-${year}`).props.onClick()
    await renderer.flush()
    const start = new Date(year, 0, 1)
    const end = new Date(year, 11, 31)
    const gridStart = new Date(start)
    gridStart.setDate(gridStart.getDate() - ((gridStart.getDay() + 6) % 7))
    let expectedColumns = 0
    for (const cursor = new Date(gridStart); cursor.getTime() <= end.getTime(); cursor.setDate(cursor.getDate() + 7)) expectedColumns += 1
    const columns = renderer.findByTestId('usage-heatmap-grid').children[0]
    assert.equal(columns.length, expectedColumns, `${year} must use its own full-year week layout`)
    for (const column of columns) assert.equal(column.children[0].length, 7)
    const daysInYear = new Date(year, 1, 29).getMonth() === 1 ? 366 : 365
    assert.equal(renderer.findAllByTestIdPrefix('usage-heatmap-cell-').length, daysInYear)
  }
})

// 无任何日期键时（空索引）不渲染热力日历块，也不抛错。
// 打卡图（星期 × 小时）：默认日视图，切到「小时」后渲染 7×24 格、24 列刻度与独立汇总文案。
// 宽度预算与日视图同一套约束：24 列在 484px 内只能用 16px 格（24×16 + 23×4 = 476），
// 20px 格需 572px 会溢出——这条守住「改格尺寸/列数必须复算预算」。
test('usage heatmap switches to a weekday-hour punch card whose 24 columns fit the width budget', async () => {
  const days = {}
  const totals = { steps: 4, inputTokens: 100, outputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 1, cacheHitRate: 0.3 }
  const today = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  days[`${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`] = {
    totals,
    projects: [{ id: 'p1', title: 'P1', path: '/p1', totals, models: [] }],
  }
  // 宿主下发的打卡图桶：周三 8 时（weekday 2，周一为 0）与周日 23 时。
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 1,
    totals,
    projects: [{ id: 'p1', title: 'P1', path: '/p1' }],
    errors: { models: [], tools: [] },
    days,
    hours: [
      { weekday: 2, hour: 8, totals, projects: [{ id: 'p1', title: 'P1', totals }] },
      { weekday: 6, hour: 23, totals: { ...totals, inputTokens: 400 }, projects: [{ id: 'p1', title: 'P1', totals: { ...totals, inputTokens: 400 } }] },
    ],
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()

  // 默认日视图：无打卡格。
  assert.equal(renderer.findByTestId('usage-heatmap-scope-day'), renderer.findByTestId('usage-heatmap-scope-day'))
  assert.equal(renderer.findAllByTestIdPrefix('usage-punch-cell-').length, 0)

  await renderer.findByTestId('usage-heatmap-scope-hour').props.onClick()
  await renderer.flush()

  const cells = renderer.findAllByTestIdPrefix('usage-punch-cell-')
  assert.equal(cells.length, 168, '7 weekdays × 24 hours must all render (empty slots included)')
  const hit = cells.find((cell) => cell.props['data-testid'] === 'usage-punch-cell-2-8')
  assert.equal(hit.props['data-value'], 116, 'the Wednesday 08:00 bucket must carry its tokens')
  assert.match(hit.props['aria-label'], /周三 08 时/)
  const emptyCell = cells.find((cell) => cell.props['data-testid'] === 'usage-punch-cell-0-0')
  assert.equal(emptyCell.props['data-level'], 0)
  // 宽度预算：24 列 × 16px + 23 × 4px 间距 = 476px ≤ 484px。
  assert.equal(hit.props.style.width, '16px')
  assert.equal(renderer.findByTestId('usage-heatmap-title').children[0], '用量打卡图（星期 × 小时）')
  // 切回日视图恢复日历格。
  await renderer.findByTestId('usage-heatmap-scope-day').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findAllByTestIdPrefix('usage-punch-cell-').length, 0)
  assert.ok(renderer.findAllByTestIdPrefix('usage-heatmap-cell-').length > 0)
})

// 项目文件夹已删除：入口按钮必须隐藏，但「全部」口径仍包含它的用量。
test('usage project tabs hide projects whose folder is gone while totals keep their usage', async () => {
  const totals = { steps: 2, inputTokens: 50, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
  const day = (() => { const d = new Date(); const pad = (v) => String(v).padStart(2, '0'); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` })()
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 2,
    totals,
    projects: [
      { id: 'p-live', title: 'Live Project', path: '/live' },
      { id: 'p-gone', title: 'Gone Project', path: '/gone', missing: true },
    ],
    errors: { models: [], tools: [] },
    days: { [day]: { totals, projects: [] } },
    hours: [],
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()

  const tabs = renderer.findByTestId('usage-project-tabs')
  const labels = JSON.stringify(tabs)
  assert.match(labels, /Live Project/)
  assert.doesNotMatch(labels, /Gone Project/, 'a project whose folder is gone must not offer a filter entry')
  // 全部口径的汇总数字不受影响（用量仍在总量里）。
  assert.equal(renderer.findByTestId('usage-summary-today-0').children[1].children[0].children[0], '55')
})

test('usage project tabs sort by most recent statistics, collapse overflow behind +N, and preserve active selection', async (t) => {
  // 七天样本必须在同一日历年内，否则元旦前后年视图只计入部分样本。
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 15, 12).getTime() })
  const totals = { steps: 2, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
  const dayKey = (offset) => {
    const d = new Date()
    d.setDate(d.getDate() - offset)
    const pad = (v) => String(v).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }
  // 8 个可见项目 + 1 个已删除项目：故意按字母序输入，但最近有统计的时间不同；
  // 同时故意不提供 lastUsedAt，验证客户端在旧宿主上按 usage.days 也能按最近有统计排序。
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 8,
    totals,
    projects: [
      { id: 'p-a', title: 'Alpha', path: '/a' },
      { id: 'p-b', title: 'Beta', path: '/b' },
      { id: 'p-c', title: 'Charlie', path: '/c' },
      { id: 'p-d', title: 'Delta', path: '/d' },
      { id: 'p-e', title: 'Echo', path: '/e' },
      { id: 'p-f', title: 'Hotel', path: '/f/Hotel' },
      { id: 'p-g', title: 'Golf', path: '/g' },
      { id: 'p-h', title: 'Hotel', path: '/h/Hotel' },
      { id: 'p-gone', title: 'Gone', path: '/gone', missing: true },
    ],
    errors: { models: [], tools: [] },
    days: {
      [dayKey(0)]: { totals, projects: [{ id: 'p-h', title: 'Hotel', totals, models: [] }] },
      [dayKey(1)]: { totals, projects: [{ id: 'p-f', title: 'Foxtrot', totals, models: [] }] },
      [dayKey(2)]: { totals, projects: [{ id: 'p-d', title: 'Delta', totals, models: [] }] },
      [dayKey(3)]: { totals, projects: [{ id: 'p-b', title: 'Beta', totals, models: [] }] },
      [dayKey(4)]: { totals, projects: [{ id: 'p-g', title: 'Golf', totals, models: [] }] },
      [dayKey(5)]: { totals, projects: [{ id: 'p-e', title: 'Echo', totals, models: [] }] },
      [dayKey(6)]: { totals, projects: [{ id: 'p-c', title: 'Charlie', totals, models: [] }] },
      // p-a 没有任何统计记录，应排最后。
    },
    hours: [],
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', instanceId: 'inst-proj-collapse' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 8, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()

  const shownProjectIds = () => renderer
    .findAllByTestIdPrefix('usage-project-tab-')
    .map((node) => node.props['data-testid'].slice('usage-project-tab-'.length))

  // 默认折叠：全部项目 + 最近有统计的前 5 个（Hotel, Hotel, Delta, Beta, Golf），剩余 3 个折叠为 +3。
  assert.equal(renderer.findByTestId('usage-project-tabs').props.className, 'dshsvc-usage-projects')
  assert.equal(renderer.findByTestId('usage-project-tabs-row').props['data-expanded'], 'false')
  assert.equal(renderer.findByTestId('usage-project-tabs-list').props.className, 'dshsvc-usage-project-list')
  assert.deepEqual(shownProjectIds(), ['all', 'p-h', 'p-f', 'p-d', 'p-b', 'p-g'])
  assert.equal(nodeText(renderer.findByTestId('usage-project-tab-p-h')), 'h/Hotel')
  assert.equal(nodeText(renderer.findByTestId('usage-project-tab-p-f')), 'f/Hotel')
  assert.match(nodeText(renderer.findByTestId('usage-calendar-stats')), /活跃 7 天/)
  let toggle = renderer.findByTestId('usage-project-tabs-toggle')
  assert.equal(toggle.children[0], '+3')
  assert.equal(toggle.props['data-hidden-count'], 3)
  assert.equal(toggle.props['aria-expanded'], 'false')
  assert.equal(toggle.props['aria-label'], '展开其余 3 个项目')

  // 点击 +3 展开全部 8 个可见项目（已删除的 p-gone 不出现），并按最近有统计顺序排列。
  await toggle.props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('usage-project-tabs-row').props['data-expanded'], 'true')
  assert.deepEqual(shownProjectIds(), ['all', 'p-h', 'p-f', 'p-d', 'p-b', 'p-g', 'p-e', 'p-c', 'p-a'])
  toggle = renderer.findByTestId('usage-project-tabs-toggle')
  assert.equal(toggle.children[0], '收起')
  assert.equal(toggle.props['aria-expanded'], 'true')

  // 选中位于折叠区的项目 p-c 后再收起：折叠态将当前选中项前置紧邻「全部项目」（窄屏横滑时立即可见，仍维持 5 个项目 + +3）。
  await renderer.findByTestId('usage-project-tab-p-c').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('usage-project-tabs-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('usage-project-tabs-row').props['data-expanded'], 'false')
  assert.deepEqual(shownProjectIds(), ['all', 'p-c', 'p-h', 'p-f', 'p-d', 'p-b'])
  assert.equal(renderer.findByTestId('usage-project-tab-p-c').props.style.color, 'var(--dsw-alias-brand-primary)')
  assert.equal(renderer.findByTestId('usage-project-tabs-toggle').children[0], '+3')

  // 切回「全部项目」后，折叠态恢复为最近 5 个项目。
  await renderer.findByTestId('usage-project-tab-all').props.onClick()
  await renderer.flush()
  assert.deepEqual(shownProjectIds(), ['all', 'p-h', 'p-f', 'p-d', 'p-b', 'p-g'])
})

test('usage project tabs prefer host lastUsedAt order and hide collapse toggle when visible projects fit limit', async () => {
  const totals = { steps: 1, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
  const today = (() => { const d = new Date(); const pad = (v) => String(v).padStart(2, '0'); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` })()
  // 总共 6 个项目但有 2 个已删除 → 可见仅 4 个（≤5），不显示折叠按钮；同一天内按宿主下发的小时级 lastUsedAt 排序。
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 4,
    totals,
    projects: [
      { id: 'p-1', title: 'Alpha', path: '/1', lastUsedAt: Date.parse('2026-08-20T08:00:00.000Z') },
      { id: 'p-2', title: 'Beta', path: '/2', lastUsedAt: Date.parse('2026-08-20T16:00:00.000Z') },
      { id: 'p-3', title: 'Charlie', path: '/3', lastUsedAt: Date.parse('2026-08-20T12:00:00.000Z') },
      { id: 'p-4', title: 'Delta', path: '/4', lastUsedAt: 0 },
      { id: 'p-gone-1', title: 'Gone 1', path: '/g1', missing: true, lastUsedAt: Date.parse('2026-08-21T00:00:00.000Z') },
      { id: 'p-gone-2', title: 'Gone 2', path: '/g2', missing: true, lastUsedAt: Date.parse('2026-08-21T01:00:00.000Z') },
    ],
    errors: { models: [], tools: [] },
    days: {
      [today]: {
        totals,
        projects: [
          { id: 'p-1', title: 'Alpha', totals, models: [] },
          { id: 'p-2', title: 'Beta', totals, models: [] },
          { id: 'p-3', title: 'Charlie', totals, models: [] },
        ],
      },
    },
    hours: [],
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', instanceId: 'inst-proj-fit' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 4, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()

  assert.deepEqual(
    renderer.findAllByTestIdPrefix('usage-project-tab-').map((node) => node.props['data-testid'].slice('usage-project-tab-'.length)),
    ['all', 'p-2', 'p-3', 'p-1', 'p-4'],
  )
  assert.equal(renderer.hasTest('usage-project-tabs-toggle'), false, 'must not show collapse button when visible projects fit within limit')
})

test('usage forecast follows the selected project without new requests or counting today', async () => {
  const calls = []
  const totals = { steps: 1, inputTokens: 200, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 }
  const usage = { updatedAt: Date.now(), indexedSessions: 1, totals, projects: [{ id: 'p', title: 'Sample' }], days: {}, hours: [], errors: { models: [], tools: [] } }
  for (let i = 0; i < 5; i++) {
    const day = new Date()
    day.setDate(day.getDate() - i)
    const key = [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-')
    usage.days[key] = { totals, projects: i < 4 ? [{ id: 'p', totals, models: [] }] : [] }
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    calls.push(endpoint)
    return endpoint === 'usage' ? { ok: true, value: usage } : { ok: false, error: 'offline' }
  })
  await renderer.load()
  renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('usage-forecast').props['data-status'], 'ready')
  const region = renderer.findByTestId('usage-statistics-region')
  const order = region.children.map(child => child?.props?.['data-testid'])
  assert.ok(order.indexOf('usage-chart') >= 0 && order.indexOf('usage-forecast') > order.indexOf('usage-chart'))
  assert.ok(order.indexOf('usage-forecast') < order.indexOf('usage-model-list'))
  const trendLayout = renderer.findByTestId('usage-forecast').props.style
  assert.equal(trendLayout.background, undefined)
  assert.equal(trendLayout.display, 'flex')
  assert.equal(trendLayout.flexWrap, 'wrap')
  const summary = renderer.findByTestId('usage-period-today').props.style
  for (const id of ['average', 'comparison', 'extra']) {
    const style = renderer.findByTestId('usage-trend-' + id).props.style
    assert.equal(style.flex, '1 1 145px')
    assert.equal(style.boxSizing, 'border-box')
    for (const key of ['background', 'border', 'borderRadius', 'padding']) assert.equal(style[key], summary[key])
  }
  const count = calls.length
  const selector = () => renderer.findByTestId('usage-trend-selector')
  assert.equal(selector().props.value, 'month')
  assert.equal(renderer.hasTest('usage-trend-help'), false)
  assert.doesNotMatch(renderer.text(), /未来 7 天预测|用量趋势/)
  assert.equal(renderer.hasTest('usage-trend-info'), false)
  assert.match(nodeText(renderer.findByTestId('usage-trend-comparison')), /较上周（\d\d\.\d\d – \d\d\.\d\d）/)
  selector().props.onChange({ target: { value: 'today' } })
  await renderer.flush()
  assert.equal(renderer.hasTest('usage-trend-help'), false)
  assert.equal(globalThis.localStorage.getItem('dsh-service-usage-trend-metric'), 'today')
  assert.match(nodeText(renderer.findByTestId('usage-trend-extra')), /175%/)
  renderer.findButton('Sample').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('usage-forecast').props['data-status'], 'ready')
  assert.equal(selector().props.value, 'today')
  assert.doesNotMatch(nodeText(renderer.findByTestId('usage-trend-extra')), /175%/)
  assert.equal(calls.length, count)
})

// 命中率兜底：旧宿主不传 cacheHitRate 时，客户端必须按同一加权式回算
// ΣcacheRead ÷ Σ(input+cacheRead+cacheWrite)——比率不可跨桶相加，别退化成日值平均。
test('usage tooltip derives the weighted cache hit rate when the host omits it', async () => {
  const totals = { steps: 7, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 3000, cacheWriteTokens: 100 }
  const day = (() => { const d = new Date(); const pad = (v) => String(v).padStart(2, '0'); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` })()
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 1,
    totals,
    projects: [{ id: 'p1', title: 'P1', path: '/p1' }],
    errors: { models: [], tools: [] },
    days: { [day]: { totals, projects: [{ id: 'p1', title: 'P1', path: '/p1', totals, models: [] }] } },
    hours: [],
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  const segment = renderer.findAllByTestIdPrefix('usage-segment-').find((el) => Number(el.props['data-value']) > 0)
  assert.ok(segment, 'a non-empty segment must exist to hover')
  segment.props.onMouseEnter({ clientX: 10, clientY: 10 })
  await renderer.flush()
  const text = chartTooltipText(renderer.findByTestId('usage-tooltip'))
  // 3000 / (1000 + 3000 + 100) = 73.17% → 73.2%
  assert.match(text, /缓存命中率 73\.2%/)
  assert.match(text, /总量 4,300 token/)
  assert.match(text, /成功模型步骤 7 次/)
})

// 热力块头只保留标题 + 维度切换，不渲染汇总提示行。
test('usage heatmap header carries only the title and the scope toggle', async () => {
  const totals = { steps: 1, inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
  const day = (() => { const d = new Date(); const pad = (v) => String(v).padStart(2, '0'); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` })()
  const usage = {
    updatedAt: Date.now(),
    indexedSessions: 3,
    totals,
    projects: [{ id: 'p1', title: 'P1', path: '/p1' }],
    errors: { models: [], tools: [] },
    days: { [day]: { totals, projects: [] } },
    hours: [],
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('usage-heatmap-title').children[0], '每日用量日历')
  assert.equal(renderer.findAllByTestIdPrefix('usage-heatmap-summary').length, 0)
  assert.ok(renderer.findByTestId('usage-heatmap-scope-day'))
  assert.ok(renderer.findByTestId('usage-heatmap-scope-hour'))
})

test('usage heatmap is omitted when the index carries no days', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: Date.now(), indexedSessions: 1, totals: {}, projects: [{ id: 'p', title: 'P', path: '/p' }], days: {}, errors: { models: [], tools: [] } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findAllByTestIdPrefix('usage-heatmap').length, 0)
})

// 嵌套一致性：热力图必须与图表/模型列表同属 `usage-statistics-region` 的子块。
// 挂到 `usage-card` 上（跳过 region）会让它比上方各块宽 13px/侧、左右边缘对不齐——真机上肉眼可见的「脱节」。
test('usage heatmap is nested inside the statistics region alongside the chart and model list', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  const key = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const total = { steps: 3, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 500, cacheWriteTokens: 10, cacheHitRate: 0.3 }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: Date.now(), indexedSessions: 1, totals: {}, projects: [{ id: 'p1', title: 'P1', path: '/p1' }], days: { [key]: { totals: total, projects: [{ id: 'p1', title: 'P1', path: '/p1', totals: total, models: [] }] } }, errors: { models: [], tools: [] } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()

  // 三个块必须是同一父节点下的兄弟，且该父节点是统计区。
  const owner = new Map()
  const record = (node, parent) => {
    if (Array.isArray(node)) { for (const child of node) record(child, parent); return }
    if (node === null || typeof node !== 'object') return
    const id = node.props?.['data-testid']
    if (typeof id === 'string' && ['usage-chart', 'usage-model-list', 'usage-heatmap'].includes(id)) owner.set(id, parent?.props?.['data-testid'] ?? null)
    for (const child of node.children || []) record(child, node)
  }
  for (const tree of [renderer.findByTestId('usage-card')]) record(tree, undefined)
  for (const id of ['usage-chart', 'usage-model-list', 'usage-heatmap']) {
    assert.equal(owner.get(id), 'usage-statistics-region', `${id} must be a direct child of usage-statistics-region`)
  }
  // 容器语言与模型列表一致（同 padding / radius / 背景令牌）。
  const heatmapStyle = renderer.findByTestId('usage-heatmap').props.style
  const modelListStyle = renderer.findByTestId('usage-model-list').props.style
  assert.equal(heatmapStyle.borderRadius, modelListStyle.borderRadius)
  assert.equal(heatmapStyle.background, modelListStyle.background)
  assert.equal(heatmapStyle.border, modelListStyle.border)
  assert.equal(heatmapStyle.padding.split(' ')[0], modelListStyle.padding.split(' ')[0], 'horizontal padding must match the model list')
  assert.equal(heatmapStyle.marginTop, modelListStyle.marginTop)
})

// 顶层页块的容器约定：每页/子页的最外层块统一用工厂级 `svcCardStyle()`
// （padding 4px 0 14px + marginBottom 12px），且**不自带 marginTop**——页内首块的起点由
// tab-panel 的 paddingTop 决定。此前概览/额度/配置三页各自用 marginTop:18px / 10px 手工下沉，
// 使它们的首块比其它页低 18px / 10px（真机取证的「页内偏移」）。
test('every page and sub-page root block shares the svcCardStyle container convention', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: Date.now(), indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
    if (endpoint === 'quota') return { ok: true, value: { providers: [], serverTime: Date.now() } }
    if (endpoint === 'diagnostics') return { ok: true, value: { checks: [], status: 'ok' } }
    if (endpoint === 'models3-snapshot') return { ok: true, value: { routes: [], removedRoutes: [] } }
    if (endpoint === 'subagent-route') return { ok: true, value: { available: true, mode: 'inherit', models: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()

  // 卡片约定：三段齐备且不得带 marginTop（下沉会破坏页内首块对齐）。
  const CARD = { padding: '4px 0 14px', marginBottom: '12px' }
  const assertCard = (id) => {
    const style = renderer.findByTestId(id).props.style
    assert.equal(style.padding, CARD.padding, `${id} must use the shared card padding`)
    assert.equal(style.marginBottom, CARD.marginBottom, `${id} must use the shared card bottom margin`)
    assert.equal(style.marginTop, undefined, `${id} must not carry its own top margin`)
  }
  // 顶层页块：点开对应标签后测量卡式容器（三段齐备、无自带 marginTop）。
  const openTab = async (label) => { await renderer.findButton(label).props.onClick(); await renderer.flush() }
  await openTab('模型统计')
  assertCard('usage-card')
  // 健康诊断是维护子页：先开维护再点子标签。
  await openTab('维护')
  await openTab('健康诊断')
  assertCard('health-card')
  await openTab('额度查询')
  assertCard('remote-quota-card')
  // 维护页默认子页（健康诊断）的根块同样是卡式容器；其余子页沿用。
  await openTab('维护')
  assertCard('health-card')
  await openTab('会话管理')
  assertCard('sessions-section')
  // 子代理已迁到「模型配置」页的子标签（维护页不再有重复入口）：其根块沿用卡式容器。
  await openTab('模型配置')
  await openTab('子代理路由')
  assertCard('subagent-workspace')
  assert.equal(renderer.findByTestId('subagent-section').props.style.padding, '16px')
})

test('service panel uses distinct cards, display surfaces, and semantic action colors', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.7.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: Date.now(), indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()

  // v0.39 视觉基础层：面板根节点带命名空间作用域锚 + 当前内部页标记 + 内容宽容器类。
  const panelRoot = renderer.findByTestId('service-panel-root')
  assert.equal(panelRoot.props['data-dshsvc-root'], '')
  assert.equal(panelRoot.props['data-dshsvc-page'], 'overview')
  assert.equal(panelRoot.props.className, 'dshsvc-page')

  const tabs = renderer.findByTestId('service-tab-list')
  const panel = renderer.findByTestId('tab-panel')
  const overviewSurface = renderer.findByTestId('health-display')
  const activeOverviewTab = renderer.findButton('概览')
  // 宽屏与窄屏统一使用横向可滚标签，不再渲染原生下拉选择器；主题、边缘渐隐和选中外观交给 CSS。
  assert.equal(tabs.props.className, 'dshsvc-tabs')
  assert.equal(tabs.props.role, 'tablist')
  assert.equal(activeOverviewTab.props.style, undefined)
  assert.equal(renderer.hasTest('service-nav-picker'), false)
  assert.equal(activeOverviewTab.props['aria-selected'], 'true')
  // 模拟横向溢出容器：onScroll 仅在对应方向有余量时挂出渐隐属性，切换激活项时自动水平滚入视野。
  const scrollAttrs = new Map()
  const scrollCalls = []
  const tabBoxes = {
    overview: { left: 0, width: 90 },
    usage: { left: 94, width: 100 },
    quota: { left: 198, width: 100 },
    models: { left: 302, width: 100 },
    maintenance: { left: 406, width: 90 },
    configuration: { left: 500, width: 90 },
  }
  let currentTabId = 'overview'
  const fakeTabList = {
    scrollWidth: 590,
    clientWidth: 320,
    scrollLeft: 0,
    getBoundingClientRect: () => ({ left: 0, width: 320 }),
    querySelector: (selector) => {
      if (selector !== '[role="tab"][aria-selected="true"]') return null
      const box = tabBoxes[currentTabId]
      return box ? { getBoundingClientRect: () => ({ left: box.left - fakeTabList.scrollLeft, width: box.width }) } : null
    },
    setAttribute: (name, value) => scrollAttrs.set(name, value),
    removeAttribute: (name) => scrollAttrs.delete(name),
    scrollTo: (opts) => {
      scrollCalls.push(opts)
      if (typeof opts?.left === 'number') fakeTabList.scrollLeft = opts.left
    },
  }
  tabs.props.ref.current = fakeTabList
  tabs.props.onScroll({ currentTarget: fakeTabList })
  assert.equal(scrollAttrs.get('data-scroll-left'), undefined)
  assert.equal(scrollAttrs.get('data-scroll-right'), 'true')
  fakeTabList.scrollLeft = 120
  tabs.props.onScroll({ currentTarget: fakeTabList })
  assert.equal(scrollAttrs.get('data-scroll-left'), 'true')
  assert.equal(scrollAttrs.get('data-scroll-right'), 'true')
  fakeTabList.scrollLeft = 270
  tabs.props.onScroll({ currentTarget: fakeTabList })
  assert.equal(scrollAttrs.get('data-scroll-left'), 'true')
  assert.equal(scrollAttrs.get('data-scroll-right'), undefined)
  fakeTabList.scrollLeft = 0
  tabs.props.onScroll({ currentTarget: fakeTabList })
  let focused = -1
  const buttons = [0, 1].map(index => ({ focus: () => { focused = index } }))
  buttons[0].parentElement = { querySelectorAll: () => buttons }
  activeOverviewTab.props.onKeyDown({ currentTarget: buttons[0], key: 'ArrowLeft', preventDefault() {} })
  assert.equal(focused, 1, 'arrow navigation wraps without activating the tab')
  assert.equal(panel.props.style.boxShadow, undefined)
  assert.equal(panel.props.style.border, undefined)
  assert.equal(panel.props.style.background, undefined)
  assert.equal(overviewSurface.props.style.background, undefined)
  assert.equal(overviewSurface.props.style.color, 'var(--dsh-svc-text)')
  assert.equal(overviewSurface.props.style.border, undefined)
  await openHealthPage(renderer)
  const healthRegion = renderer.findByTestId('health-diagnostics-region')
  assert.equal(healthRegion.props.style.border, '1px solid var(--dsh-svc-border)')
  assert.equal(healthRegion.props.style.background, 'var(--dsh-svc-card-bg)')
  assert.equal(healthRegion.props.style.color, 'var(--dsh-svc-text)')
  const healthAction = renderer.findButton('立即健康检查')
  assert.equal(healthAction.props['data-variant'], 'neutral')
  assert.match(healthAction.props.className, /dshsvc-btn--neutral/)
  assert.equal(healthAction.props.style, undefined)
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findButton('刷新统计').props['data-variant'], 'neutral')
  assert.match(renderer.findButton('刷新统计').props.className, /dshsvc-btn--neutral/)
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  // V4：创建备份是备份页唯一主操作，使用品牌实底；导入备份保持次要层级。
  const createBackup = renderer.findButton('创建备份')
  assert.equal(createBackup.props['data-variant'], undefined)
  assert.match(createBackup.props.className, /dshsvc-btn--primary/)
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('重启').props.onClick()
  await renderer.flush()
  const restartRegion = renderer.findByTestId('restart-region')
  assert.equal(restartRegion.props.style.border, '1px solid var(--dsh-svc-border)')
  assert.equal(restartRegion.props.style.background, 'var(--dsh-svc-card-bg)')
  assert.equal(restartRegion.props.style.color, 'var(--dsh-svc-text)')
  // v0.39 安全教义回归：重启初次出现 = 危险描边（dangerGhost），实底只留给最终确认。
  const restart = renderer.findButton('重启 dsh web')
  assert.equal(restart.props['data-variant'], 'dangerGhost')
  assert.match(restart.props.className, /dshsvc-btn--dangerGhost/)
  assert.equal(restart.props.style, undefined)
  // 切到远端主标签「配置」：滚动条应自动水平滚向该项且贴合右边界，同时子标签栏直接可见可切换。
  currentTabId = 'configuration'
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('config-tab-features').props['aria-selected'], 'true')
  assert.equal(renderer.findByTestId('config-tab-list').props.className, 'dshsvc-subtabs')
  assert.equal(fakeTabList.scrollLeft, 270, 'switching to an offscreen tab scrolls it horizontally into view')
  assert.equal(scrollAttrs.get('data-scroll-left'), 'true')
  assert.equal(scrollAttrs.get('data-scroll-right'), undefined)
})

test('tab and top alerts identify health and backup failures without treating an empty backup list as failure', async () => {
  const permissions = { supported: true, planId: 'p1', targetOwner: '1000:1000', items: [{ label: 'DSH_HOME', path: '/home/node/.dsh', owner: '0:0', mode: '0555', writable: false }] }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.8.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: Date.now(), indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
    if (endpoint === 'backup-list') return { ok: false, error: 'storage unavailable' }
    if (endpoint === 'permissions-plan') return { ok: true, value: permissions }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  const text = renderer.text('settings.section')
  // 六页导航：健康诊断并入维护子页——健康/权限故障随页面聚合进维护 ⚠（顶层不再单列诊断标签），
  // 备份/重启故障同点维护 ⚫；维护子页上的诊断子标签再点自己的 ⚠（见下方子页断言）。
  assert.equal(renderer.hasTest('tab-dot-maintenance'), true)
  assert.equal(renderer.hasTest('tab-dot-overview'), false, 'overview has no failure')
  assert.equal(renderer.hasTest('tab-dot-configuration'), false, 'configuration has no failure')
  assert.equal(renderer.hasTest('tab-dot-usage'), false, 'usage has no failure')
  // 主标签收敛六页：概览→模型统计→额度查询→模型配置→维护→配置（v1.10 模型配置插在额度之后）。
  assert.equal(renderer.hasTest('service-tab-diagnostics'), false, 'health diagnostics is a maintenance subpage, not a primary tab')
  assert.deepEqual(renderer.findAllByTestIdPrefix('service-tab-').map((node) => node.props['data-testid']), [
    'service-tab-list',
    'service-tab-overview', 'service-tab-usage', 'service-tab-quota', 'service-tab-models',
    'service-tab-maintenance', 'service-tab-configuration',
  ], 'order: overview → usage → quota → models → maintenance → configuration')
  // 重启不再是顶层标签：收敛为维护子页（maintenance-tab-*）。
  assert.equal(renderer.hasTest('top-tab-restart'), false, 'no legacy top tabs remain')
  assert.equal(renderer.hasTest('service-tab-restart'), false, 'restart is a maintenance subpage, not a primary tab')
  // 顶部提醒只列顶层页名：健康诊断故障并入「维护」。
  assert.match(text, /服务控制提醒.*维护/)
  assert.doesNotMatch(text.split('概览')[0], /健康诊断/)
  assert.equal(renderer.hasTest('overview-review-diagnostics'), true)
  // 维护页内：健康诊断子标签自带故障 ⚠。
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('tab-dot-diagnostics'), true, 'the diagnostics sub-tab carries its own warning dot')
})

test('maintenance aggregate page: diagnostics default, localStorage persistence, fallback, and no duplicate subagent entry', async () => {
  const rpc = async (channel, endpoint, payload = {}) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'offline' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'models3-snapshot') return { ok: true, value: { routes: [], removedRoutes: [] } }
    if (endpoint === 'subagent-route') return { ok: true, value: { available: true, mode: 'inherit', models: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }
  // 首次进入维护页：默认「健康诊断」（子页首位），无 localStorage 记忆；子代理不再是维护子页。
  const first = createRenderer(rpc)
  await first.load()
  await first.findButton('维护').props.onClick()
  await first.flush()
  assert.equal(first.findByTestId('maintenance-tab-diagnostics').props['aria-selected'], 'true')
  assert.equal(first.hasTest('maintenance-tab-subagent'), false, 'subagent is not duplicated under maintenance')
  assert.equal(first.findByTestId('service-panel-root').props['data-dshsvc-page'], 'maintenance')
  // 默认落页不自动发诊断请求；点子标签才跑（与旧顶层标签入口同口径）。
  assert.equal(first.hasTest('diagnostics-recheck'), true, 'the header action invites the first check')
  // 用户切到「技能」：写入记忆键。
  await first.findByTestId('maintenance-tab-skills').props.onClick()
  await first.flush()
  assert.equal(localStorage.getItem('dsh-service-maintenance-tab'), 'skills')

  // 冷启动带记忆：直接落在已存储子页。
  const stored = createRenderer(rpc)
  localStorage.setItem('dsh-service-maintenance-tab', 'backup')
  await stored.load()
  await stored.findButton('维护').props.onClick()
  await stored.flush()
  assert.equal(stored.findByTestId('maintenance-tab-backup').props['aria-selected'], 'true')

  // 记忆的子页被功能关闭：整页移除，回退到白名单首项（健康诊断）。
  const fallback = createRenderer(rpc, { featureSettings: { backupMaintenance: false } })
  localStorage.setItem('dsh-service-maintenance-tab', 'backup')
  await fallback.load()
  await fallback.findButton('维护').props.onClick()
  await fallback.flush()
  assert.equal(fallback.hasTest('maintenance-tab-backup'), false, 'disabled subpage is removed')
  assert.equal(fallback.findByTestId('maintenance-tab-diagnostics').props['aria-selected'], 'true', 'falls back to the first available page')

  // 子代理路由的唯一入口在「模型配置」页的子标签下。
  await first.findButton('模型配置').props.onClick()
  await first.flush()
  assert.equal(first.hasTest('models-tab-subagent'), true, 'the models page owns the subagent subpage')
  await first.findByTestId('models-tab-subagent').props.onClick()
  await first.flush()
  await first.flush()
  assert.equal(first.hasTest('subagent-section'), true)
})

test('disabling the active primary page returns the panel to overview', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'offline' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('service-panel-root').props['data-dshsvc-page'], 'usage')
  // 当前页对应功能被关闭：标签即时消失，面板回退概览。
  await renderer.setFeature('modelUsage', false)
  await renderer.flush()
  assert.equal(renderer.hasTest('service-tab-usage'), false)
  assert.equal(renderer.findByTestId('service-panel-root').props['data-dshsvc-page'], 'overview')
})

test('overview layout aggregates status and actionable items without core action buttons', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.8.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
    if (endpoint === 'backup-list') return { ok: false, error: 'storage unavailable' }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  // 备份失败（error 级）→ 状态摘要 error 文案 + 可行动项出现；错误项带「备份」文本。
  const orderText = renderer.text('settings.section')
  assert.match(orderText, /有 1 项需要处理/)
  assert.equal(renderer.hasTest('overview-actionables'), true)
  assert.match(renderer.text('settings.section'), /备份操作失败/)
  // 默认仪表盘顺序：状态总览 → 版本信息 → 资源监控。
  const firstRuntime = orderText.indexOf('资源监控')
  const firstVersion = orderText.indexOf('版本信息dsh-service')
  assert.ok(orderText.indexOf('有 1 项需要处理') < firstRuntime, 'status summary precedes runtime metrics')
  assert.ok(firstVersion > 0 && firstVersion < firstRuntime, 'version card precedes runtime metrics')
  assert.equal(renderer.hasTest('overview-backup-card'), false, 'backup snapshot card is off by default')
  // 核心操作按钮已移除：概览不再渲染健康检查/额度查询/创建备份入口。
  assert.equal(renderer.hasTest('overview-core-actions'), false, 'overview core actions row must be gone')
  assert.equal(renderer.hasTest('overview-action-health'), false)
  assert.equal(renderer.hasTest('overview-action-quota'), false)
  assert.equal(renderer.hasTest('overview-action-backup'), false)
  assert.doesNotMatch(orderText, /概览.{0,40}创建备份/, 'no create-backup shortcut on the overview panel')
  // 入口虽移除，顶层导航与各功能页自身不受影响：额度查询页仍可直接到达。
  const quotaTab = renderer.findButton('额度查询')
  assert.ok(quotaTab, 'quota tab remains reachable from the top nav')
})

test('overview status is informational when only update or empty-backup hints exist, and hidden when nothing is wrong beyond that', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.8.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true }, plugin: { current: '0.8.0', latest: '0.9.0', upToDate: false, url: 'https://github.com/gehennawu/dsh-service/releases' } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  // 有可用更新 + 空备份 → info 级：两条提示进可行动项，状态摘要为提示文案。
  assert.match(renderer.text('settings.section'), /有 2 条提示/)
  assert.match(renderer.text('settings.section'), /检测到新版本可用/)
  assert.match(renderer.text('settings.section'), /还没有备份，建议创建一份/)
  // 干净场景（已是最新 + 已有备份）：无任何可行动项，状态摘要为正常运行。
  const clean = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.8.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b1' }], totalBytes: 1024 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await clean.load()
  assert.equal(clean.hasTest('overview-actionables'), false, 'no actionable region when nothing needs attention')
  assert.match(clean.text('settings.section'), /所有系统运行正常/)
})

test('overview skips stale backup reminders when the newest backup is 29 days old', async () => {
  const items = [31, 29].map(days => ({ id: `b${days}`, createdAt: new Date(Date.now() - days * 86400000).toISOString() }))
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'backup-list') return { ok: true, value: { items, totalBytes: 1024 } }
    return { ok: false, error: 'offline' }
  })
  await renderer.load()
  assert.doesNotMatch(renderer.text(), /建议检查备份/)
})

test('overview reviews stale backups only after loading and links to maintenance without creating a backup', async () => {
  const calls = []
  const gate = Promise.withResolvers()
  const renderer = createRenderer(async (channel, endpoint) => {
    calls.push(endpoint)
    if (endpoint === 'version') return { ok: true, value: { current: '99.0.0', instanceId: 'host' } }
    if (endpoint === 'backup-list') return gate.promise
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1 } }
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'quota') return { ok: true, value: { providers: [] } }
    return { ok: false, error: 'offline' }
  }, { initialStorage: legacyOverviewStorage() })
  await renderer.load()
  assert.doesNotMatch(renderer.text(), /还没有备份|超过 30 天/)
  // 高于已验证基线的宿主不再生成概览提示：该信息只留在 README 兼容声明里，不作为概览可行动项。
  assert.doesNotMatch(renderer.text(), /高于已验证版本|部分功能尚未验证/)
  const item = { id: 'old', name: 'old.tar.gz', sizeBytes: 1024, createdAt: new Date(Date.now() - 31 * 86400000).toISOString() }
  gate.resolve({ ok: true, value: { items: [item], totalBytes: 1024 } })
  await renderer.flush()
  assert.match(renderer.text(), /超过 30 天/)
  renderer.findByTestId('overview-review-backup').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('backup-list'), true)
  assert.deepEqual(calls.filter((key) => key.startsWith('backup-')), ['backup-list'])
})

test('overview ignores the obsolete timezone-unsafe reset card field', async () => {
  const healthPayload = { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0, resetCardsExpiringSoon: [{ provider: 'zai-coding-cn', label: '周额度重置卡' }] }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true }, plugin: { current: '0.9.0', latest: '0.9.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: healthPayload }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b1' }], totalBytes: 1024 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  // 没有其它待办项 → 可行动项区整块不出现，也不出现重置卡文案。
  assert.equal(renderer.hasTest('overview-actionables'), false)
  assert.doesNotMatch(renderer.text('settings.section'), /重置卡|到期/)
  assert.match(renderer.text('settings.section'), /所有系统运行正常/)
})

test('overview groups new alerts, retries a network failure and links expiring cards to quota', async () => {
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: false, error: 'offline' }
    if (endpoint === 'health') return { ok: true, value: {
      disk: { low: true, availableBytes: 1024 ** 3 }, pluginFailures: { failed: 2, names: ['sample', 'other'] },
      resetCardExpiry: { count: 3, nearest: Date.now() + 86400000, provider: 'demo' },
    } }
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.5', pluginVersion: '2.1.0', installedVersion: '2.2.0', instanceId: 'test' } }
    if (endpoint === 'check-update') return payload.retry ? { ok: true, value: { plugin: { upToDate: true } } } : { ok: false, error: 'offline', updateNetwork: { code: 'dns', kind: 'both' } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b' }], totalBytes: 1 } }
    return { ok: true, value: { providers: [], errors: { models: [], tools: [] } } }
  })
  await renderer.load()
  const expand = renderer.findByTestId('overview-expand-alerts')
  assert.equal(nodeText(expand), '+3')
  assert.equal(expand.props['aria-label'], '展开其余 3 条')
  const customize = renderer.findByTestId('overview-customize-toggle')
  assert.equal(customize.props.title, '自定义卡片')
  assert.equal(customize.children[0].type, 'svg')
  assert.deepEqual(customize.children[0].children.map(node => node.type), ['rect', 'rect', 'rect', 'rect'])
  assert.equal(renderer.hasTest('overview-review-quota'), false)
  renderer.findByTestId('overview-expand-alerts').props.onClick()
  await renderer.flush()
  const text = renderer.text()
  for (const pattern of [/仅剩 1 GB/, /2 个插件加载失败.*sample/, /配置尚未同步/, /3 张重置卡将在 7 天内到期.*demo/, /重启服务后生效/, /DNS 设置/, /有 6 项需要注意/]) assert.match(text, pattern)
  await renderer.findByTestId('overview-retry-update').props.onClick()
  await renderer.flush()
  assert.doesNotMatch(renderer.text(), /DNS 设置/)
  const viewQuota = renderer.findByTestId('overview-review-quota')
  assert.equal(viewQuota.children[0].type, 'svg')
  assert.equal(viewQuota.props.title, viewQuota.props['aria-label'])
  assert.equal(viewQuota.props['aria-label'], '查看额度查询')
  viewQuota.props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-status'), false)
})

test('overview prioritizes backup directory errors, collapses and restores ignored warnings via action menu', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'health') return { ok: true, value: {
      backupDirectoryIssue: 'access', routeIssue: { code: 'subagent-route-unavailable' },
      modelAuthFailures: [{ provider: 'demo-auth' }], skillFailures: { failed: 2, names: ['bad-skill'] },
      scheduleFailures: { failed: 1, names: ['daily-report'] },
    } }
    if (endpoint === 'backup-list') return { ok: false, error: 'EACCES' }
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    return { ok: true, value: { errors: { models: [], tools: [] } } }
  })
  await renderer.load()
  assert.match(renderer.text(), /有 5 项需要处理.*备份目录无法访问.*demo-auth.*子代理自定义路由.*\+2/)
  assert.equal(renderer.findByTestId('overview-expand-alerts').props.title, '展开其余 2 条')
  assert.equal(renderer.hasTest('overview-alert-menu-0'), false, 'errors cannot be ignored or disabled')
  assert.doesNotMatch(renderer.text(), /daily-report|bad-skill/)
  renderer.findByTestId('overview-expand-alerts').props.onClick()
  await renderer.flush()
  assert.match(renderer.text(), /daily-report.*bad-skill/)
  assert.equal(renderer.findByTestId('overview-expand-alerts').props['aria-label'], '收起')
  // 打开自定义浮层菜单：仅包含忽略本次提醒、关闭此类提醒、告警规则（无稍后提醒/天数项）。
  renderer.findByTestId('overview-alert-menu-1').props.onClick()
  await renderer.flush()
  const popup = renderer.findByTestId('overview-alert-menu-popup-1')
  assert.equal(popup.props.role, 'menu')
  assert.doesNotMatch(nodeText(popup), /天后|稍后/)
  renderer.findByTestId('overview-alert-ignore-1').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-alert-menu-popup-1'), false)
  assert.doesNotMatch(renderer.text(), /demo-auth/)
  assert.match(renderer.text(), /有 4 项需要处理.*恢复隐藏的提醒（1）/)
  renderer.findByTestId('overview-restore-alerts').props.onClick()
  await renderer.flush()
  assert.match(renderer.text(), /demo-auth/)
  renderer.findByTestId('overview-expand-alerts').props.onClick()
  await renderer.flush()
  assert.doesNotMatch(renderer.text(), /daily-report|bad-skill/)
  renderer.findByTestId('overview-review-subagent').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-status'), false)
})

test('overview ignored warning survives reopening, drops legacy snooze entries, and never reports hidden warning as healthy', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'health') return { ok: true, value: { scheduleFailures: { failed: 1, names: ['weekly-audit'] } } }
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b' }], totalBytes: 1 } }
    return { ok: true, value: { errors: { models: [], tools: [] } } }
  }, {
    initialStorage: {
      'dsh-service-alert-policy-v1': JSON.stringify({
        muted: { 'alert-1': { type: 'schedule', until: Date.now() + 86400000 } },
      }),
    },
  })
  await renderer.load()
  // 历史遗留的带时间戳推迟记录被忽略清理，提醒正常展示。
  assert.match(renderer.text(), /weekly-audit/)
  renderer.findByTestId('overview-alert-menu-0').props.onClick()
  await renderer.flush()
  renderer.findByTestId('overview-alert-ignore-0').props.onClick()
  await renderer.flush()
  assert.doesNotMatch(localStorage.getItem('dsh-service-alert-policy-v1'), /weekly-audit/)
  renderer.unmount('settings.section')
  renderer.mount('settings.section')
  await renderer.flush()
  assert.match(renderer.text(), /当前没有待处理的提醒.*恢复隐藏的提醒（1）/)
  assert.doesNotMatch(renderer.text(), /weekly-audit|所有系统运行正常/)
})

test('overview ignores survive unknown route and auth samples, not confirmed recovery', async () => {
  const routeIssue = { provider: 'route-provider', model: 'missing', fallbackCount: 1 }
  const modelAuthFailures = [{ provider: 'alpha-secret' }]
  const health = { routeIssue, modelAuthFailures, scheduleFailures: { failed: 1, names: ['first-task'] } }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'health') return { ok: true, value: { ...health } }
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b' }], totalBytes: 1 } }
    return { ok: true, value: { errors: { models: [], tools: [] } } }
  })
  const refresh = async () => { await renderer.advanceTimer(10000); await renderer.flush() }
  const stored = () => localStorage.getItem('dsh-service-alert-policy-v1')
  await renderer.load()
  for (let i = 0; i < 3; i++) {
    renderer.findByTestId('overview-alert-menu-0').props.onClick()
    await renderer.flush()
    renderer.findByTestId('overview-alert-ignore-0').props.onClick()
    await renderer.flush()
  }
  assert.doesNotMatch(stored(), /alpha-secret|route-provider|first-task/)
  delete health.routeIssue
  health.modelAuthFailures = []
  health.scheduleFailures = { failed: 3, names: ['second-task', 'first-task'] }
  await refresh()
  assert.equal(Object.keys(JSON.parse(stored()).muted).length, 3)
  health.routeIssue = { ...routeIssue, fallbackCount: 2 }
  health.modelAuthFailures = [...modelAuthFailures, { provider: 'beta-new' }]
  await refresh()
  assert.match(renderer.text(), /beta-new/)
  assert.doesNotMatch(renderer.text(), /alpha-secret|子代理自定义路由|second-task/)
  Object.assign(health, { routeIssue: null, modelAuthFailures: [], modelAuthRecovered: ['alpha-secret'], scheduleFailures: { failed: 0 } })
  await refresh()
  assert.equal(Object.keys(JSON.parse(stored()).muted).length, 0)
  Object.assign(health, { routeIssue, modelAuthFailures, modelAuthRecovered: [], scheduleFailures: { failed: 1, names: ['first-task'] } })
  await refresh()
  assert.match(renderer.text(), /alpha-secret.*子代理自定义路由.*first-task/)
})

test('overview alert settings support individual restore, thresholds, ignoring one occurrence and disabling a type', async () => {
  const health = { disk: { totalBytes: 40 * 1024 ** 3, availableBytes: 20 * 1024 ** 3 },
    quotaQueryFailures: [{ provider: 'quota-demo', failed: 3 }], incompatiblePlugins: { failed: 1, names: ['blocked-plugin'] },
    memoryPressure: { sustained: true, usagePercent: 93, highSince: 123 }, usageSyncFailure: { pendingNewSessions: 2, consecutiveFailures: 3 } }
  let lastLimits
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'health') { lastLimits = payload.alertLimits; return { ok: true, value: { ...health } } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b' }], totalBytes: 6 * 1024 ** 3 } }
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    return { ok: true, value: { errors: { models: [], tools: [] } } }
  })
  await renderer.load()
  const click = async id => { renderer.findByTestId(id).props.onClick(); await renderer.flush() }
  const action = async kind => {
    await click('overview-alert-menu-0')
    await click(`overview-alert-${kind}-0`)
  }
  await click('overview-expand-alerts')
  assert.match(renderer.text(), /quota-demo.*2 个会话未计入.*blocked-plugin.*备份占用 6 GB/)
  assert.doesNotMatch(renderer.text(), /容器内存使用率|93%/, 'ignore legacy host memory alerts')
  await action('ignore')
  await action('ignore')
  await action('settings')
  assert.equal(renderer.hasTest('config-alerts-page'), true)
  assert.match(renderer.text(), /已忽略的提醒/)
  assert.doesNotMatch(renderer.text(), /已推迟的提醒|恢复时间/)
  assert.equal(renderer.findAllByTestIdPrefix('alert-toggle-').length, 20)
  assert.match(nodeText(renderer.findByTestId('config-alerts-page')), /红色错误始终显示/)
  assert.ok(renderer.hasTest('alerts-rules-grid'))
  assert.match(renderer.text(), /告警规则/)
  assert.match(nodeText(renderer.findByTestId('alerts-enabled-count')), /20 \/ 20/)
  await click('alert-filter-storage')
  assert.equal(renderer.findAllByTestIdPrefix('alert-toggle-').length, 5)
  assert.equal(renderer.hasTest('alert-limit-diskGB'), true)
  assert.equal(renderer.hasTest('alert-toggle-auth'), false)
  assert.equal(renderer.hasTest('alert-restore-usage'), true)
  await click('alert-filter-all')
  await click('alert-restore-usage')
  assert.equal(renderer.hasTest('alert-restore-quota'), true)
  await click('alert-toggle-incompatible')
  assert.match(nodeText(renderer.findByTestId('alerts-enabled-count')), /19 \/ 20/)
  assert.equal(renderer.hasTest('alert-toggle-memory'), false)
  for (const [key, value] of [['largePct', '15'], ['expiry', '14']]) {
    renderer.findByTestId(`alert-limit-${key}`).props.onBlur({ target: { value } })
    await renderer.flush()
  }
  renderer.findButton('概览').props.onClick()
  await renderer.flush()
  assert.equal(lastLimits.expiry, 14)
  assert.equal('memoryMinutes' in lastLimits || 'memoryPct' in lastLimits, false)
  assert.doesNotMatch(renderer.text(), /quota-demo|blocked-plugin|备份占用 6 GB/)
  assert.match(renderer.text(), /2 个会话未计入/)
  health.quotaQueryFailures = []
  await renderer.advanceTimer(10000)
  await renderer.flush()
  health.quotaQueryFailures = [{ provider: 'quota-demo', failed: 3 }]
  await renderer.advanceTimer(10000)
  await renderer.flush()
  assert.match(renderer.text(), /quota-demo/)
  await action('disable')
  assert.doesNotMatch(renderer.text(), /quota-demo/)
})

test('a manual-launch runtime environment no longer occupies the overview actionable list', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance', runtimeEnv: { platform: 'linux', supervisorKind: null, manualStartLikely: true } } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true }, plugin: { current: '0.9.0', latest: '0.9.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, platform: 'linux', arch: 'x64', nodeVersion: 'v22.14.0', liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b1' }], totalBytes: 1024 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [
      { id: 'runtime-env', status: 'warning', detail: 'manual', advisory: true },
      { id: 'node-version', status: 'ok', detail: 'v22.14.0:22' },
    ] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  // 概览：手动启动环境是常驻环境事实，不生成状态项/可行动项，状态摘要回到「所有系统运行正常」（用户点名，2026-09-12）。
  assert.equal(renderer.hasTest('overview-actionables'), false, 'manual-launch runtime env must not create overview attention items')
  assert.equal(renderer.hasTest('overview-status'), true)
  assert.match(renderer.text('settings.section'), /所有系统运行正常/)
  assert.doesNotMatch(renderer.text('settings.section'), /疑似终端手动启动/)
  // 健康诊断：黄色行内提示与诊断口径照旧（只在诊断页呈现，且不点横幅/标签 ⚠）。
  await openHealthPage(renderer)
  assert.match(renderer.text('settings.section'), /运行环境.*疑似终端手动启动，重启后不会自动拉起/)
  assert.doesNotMatch(renderer.text('settings.section'), /健康提醒/)
  assert.doesNotMatch(renderer.text('settings.section'), /服务控制提醒/)
  assert.equal(renderer.hasTest('tab-dot-health'), false)
})

test('quota windows at high usage no longer surface as overview attention items', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'diagnostics') return { ok: true, value: { checks: [], status: 'ok' } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b1' }], totalBytes: 1024 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'zai-row', displayName: '智谱', adapted: true, kind: 'zai-coding-cn', refreshing: false, status: 'ok', fetchedAt: Date.now(),
            windows: [{ id: 'rolling', percent: 95, resetsAt: new Date(Date.now() + 3600_000).toISOString() }],
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  // 先进额度页把 ≥80% 窗口灌进 quota store，再回概览：额度高占用不再生成可行动项（v1.4.1 用户点名移除）。
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-actionables'), false, 'quota windows must not create overview attention items')
  assert.equal(renderer.hasTest('overview-status'), true)
  assert.match(renderer.text('settings.section'), /所有系统运行正常/)
})

test('configuration page aggregates features and notifications without subpage memory', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'offline' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted' })
  await renderer.load()
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  // 恒开在「功能」子页，无记忆；分组标题渲染。
  assert.equal(renderer.findByTestId('config-tab-features').props['aria-selected'], 'true')
  assert.equal(renderer.hasTest('config-tab-history'), false)
  assert.match(renderer.text('settings.section'), /运行与观测/)
  assert.match(renderer.text('settings.section'), /交互/)
  // v0.39 页面头部：标题随当前页切换，描述一行呈现（text() 只认槽名，节点文本用展平器）。
  const header = renderer.findByTestId('svc-page-header')
  const flattenNode = (node) => {
    let out = ''
    const walk = (current) => {
      if (Array.isArray(current)) { for (const child of current) walk(child); return }
      if (current === null || typeof current !== 'object') return
      for (const child of current.children || []) {
        if (typeof child === 'string') out += child
        else walk(child)
      }
    }
    walk(node)
    return out
  }
  assert.match(flattenNode(header), /配置/)
  assert.match(flattenNode(header), /功能开关、任务通知、告警规则与设置栏标签管理。/)
  // 切到「通知」子页；任务通知功能关闭时页面保留并置灰标注。
  await renderer.findByTestId('config-tab-notifications').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('config-tab-notifications').props['aria-selected'], 'true')
  await renderer.setFeature('taskNotifications', false)
  await renderer.flush()
  assert.equal(renderer.hasTest('config-notifications-page'), true)
  assert.match(renderer.text('settings.section'), /重新开启后通知才会生效/)
})

test('settings mount automatically shows separate DSH and plugin update states with release links', async () => {
  let updateCalls = 0
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'check-update') {
      updateCalls += 1
      return { ok: true, value: {
        dsh: { current: '0.1.0-rc.7', latest: '0.2.0', tags: { latest: '0.1.0-rc.7', next: '0.2.0', alpha: '0.3.0-alpha.1' }, upToDate: false, url: 'https://github.com/deepseek-ai/DeepSeek-Harness/releases' },
        plugin: { current: '0.9.0', latest: '0.9.0', tags: { latest: '0.9.0', next: '0.9.0' }, upToDate: true, url: 'https://github.com/gehennawu/dsh-service/releases' },
      } }
    }
    // 「有新版本」时点状态文本：读的是**可升级到的那一版**的 release 正文（release-notes-latest），
    // 不再是当前/最新版本对比 + npmjs / npmmirror 链接的旧弹层。载荷仍只有闭集 kind。
    if (endpoint === 'release-notes-latest') {
      assert.deepEqual(payload, { kind: 'dsh' })
      return { ok: true, value: { version: '0.2.0', tag: 'dsh-v0.2.0', title: 'dsh-v0.2.0', notes: '- 新增热力日历', truncated: false, notesLimit: 20000, publishedAt: '2026-09-21T07:28:11Z', prerelease: false } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { initiallyUnmounted: ['settings.section'] })

  await renderer.load()
  assert.equal(updateCalls, 0)
  renderer.mount('settings.section')
  await renderer.flush()
  assert.equal(updateCalls, 1)
  const text = renderer.text('settings.section')
  assert.match(text, /DSH 0\.1\.0-rc\.7.*有新版本.*0\.2\.0/)
  assert.doesNotMatch(text, /正式版|预览版/, 'channel lines are no longer inline in the version row')
  assert.equal(renderer.findByTestId('version-plugin-link').props.style.color, 'var(--dsw-alias-label-primary)')
  for (const id of ['version-plugin-link', 'version-dsh-link']) {
    const style = renderer.findByTestId(id).props.style
    assert.equal(style.fontFamily, 'inherit')
    assert.equal(style.fontSize, '12px')
    assert.equal(style.lineHeight, '18px')
    assert.equal(style.fontWeight, 500)
    assert.equal(style.fontVariantNumeric, 'tabular-nums')
  }
  assert.match(text, /dsh-service.*0\.9\.0.*已是最新版本/)
  assert.doesNotMatch(text, /检查更新/)
  assert.equal(renderer.findByTestId('version-dsh-link').props.href, 'https://github.com/deepseek-ai/DeepSeek-Harness/releases')
  assert.equal(renderer.findByTestId('version-plugin-link').props.href, 'https://github.com/gehennawu/dsh-service/releases')
  assert.equal(renderer.findByTestId('version-plugin-link').props.title, '跳转到 GitHub 查看 dsh-service 发布记录')
  assert.equal(renderer.findByTestId('version-dsh-link').props.title, '跳转到 GitHub 查看 DSH 发布记录')
  assert.equal(renderer.findByTestId('version-dsh-icon').children[0].props.fill, 'currentColor')
  assert.equal(renderer.findByTestId('version-plugin-icon').children[0].props.stroke, 'currentColor')

  // 状态指示：可点击的「有新版本」用透明底 + 主题色文字与右侧箭头；已是最新用成功色对勾，
  // 两者都不再铺橙色实底。展开时箭头转向，折叠后复位。
  const availableStatus = renderer.findButton('有新版本：0.2.0')
  assert.equal(availableStatus.props.style.background, 'transparent')
  assert.equal(availableStatus.props.style.border, 0)
  assert.equal(availableStatus.props.style.color, 'var(--dsh-svc-brand)')
  assert.equal(availableStatus.props.style.minHeight, '28px')
  assert.equal(availableStatus.props['aria-expanded'], false)
  assert.equal(availableStatus.props['aria-label'], '查看 0.2.0 的更新日志')
  const availableChevron = availableStatus.children.at(-1)
  assert.equal(availableChevron.type, 'svg')
  assert.equal(availableChevron.props.stroke, 'currentColor')
  assert.equal(availableChevron.props.style.transform, 'none')
  const latestStatus = renderer.findNode((node) => node.props?.className === 'dshsvc-version-status-pill'
    && nodeText(node) === '已是最新版本')
  assert.ok(latestStatus, 'the up-to-date status pill is rendered')
  assert.equal(latestStatus.node.type, 'div', 'the up-to-date status is non-interactive')
  assert.equal(latestStatus.node.props.style.background, 'transparent')
  assert.equal(latestStatus.node.props.style.border, 0)
  assert.equal(latestStatus.node.props.style.color, 'var(--dsw-alias-label-secondary)')
  const latestCheck = latestStatus.node.children.find((child) => child?.props?.['aria-hidden'] === true)
  assert.ok(latestCheck, 'the up-to-date status keeps a check mark')
  assert.equal(latestCheck.props.style.color, 'var(--dsh-svc-success)')
  const latestCheckSvg = latestCheck.children.find((child) => child?.type === 'svg')
  assert.equal(latestCheckSvg?.children[0]?.props?.d, 'M20 6 9 17l-5-5')

  // 适配声明整条移除（2026-09-21）：版本号行只剩 「dsh-service 版本号」+ 状态/入口，
  // 不再出现任何 DSH 适配区间文案，也不再有常驻声明节点。
  assert.doesNotMatch(text, /适配 DSH|0\.1\.1-rc\.2 ~ /, 'the standing adaptation notice is gone')
  assert.equal(renderer.hasTest('version-dsh-support-bound'), false, 'no support-bound node remains')
  assert.match(text, /dsh-service 0\.9\.0\s*更新日志\s*已是最新版本/, 'the row is version + notes entry + status')

  // 「更新日志」入口挂在**当前版本号之后**：与状态侧分开，
  // 读作「这一版改了什么」的注脚——两行都有，且都在版本号所在的 identity 列里。
  for (const id of ['plugin', 'dsh']) {
    const entry = renderer.findNode((node) => node.props?.['data-testid'] === `version-${id}-notes-toggle`)
    const versionLink = renderer.findNode((node) => node.props?.['data-testid'] === `version-${id}-link`)
    assert.ok(entry.parent, 'the notes entry must live in a parent node')
    assert.equal(entry.parent, versionLink.parent, 'the notes entry follows the version number in the same column')
    assert.ok(entry.parent.children.indexOf(entry.node) > entry.parent.children.indexOf(versionLink.node),
      'the notes entry is rendered after the current version number')
    assert.equal(entry.node.children[0]?.type, 'span', 'the changelog label precedes the chevron')
    const entryChevron = entry.node.children.at(-1)
    assert.equal(entryChevron.type, 'svg', 'the changelog chevron follows the label')
    assert.equal(entryChevron.props['aria-hidden'], true, 'the decorative chevron is hidden from assistive tech')
  }

  // 两行共享一套列：displaySurface 带 .dshsvc-version-surface，两行都落在它里面、共用
  // identity 包装（display:contents，label/版本号/入口直接进列）。结构不变是外点判定
  // （closest('[data-testid="version-card"]')）与上面两条结构断言的前提，这里钉住它。
  const surface = renderer.findNode((node) => node.props?.className === 'dshsvc-version-surface')
  assert.ok(surface, 'the version card body carries the shared-column surface class')
  assert.equal(surface.node.children.filter((child) => child?.props?.className === 'dshsvc-version-row').length, 2,
    'both version rows live in the shared-column surface')

  // 「有新版本：…」的状态文本可点击（主题色右箭头），点击行内展开**新版** release 正文
  const expandedStatus = renderer.findButton('有新版本：0.2.0')
  await expandedStatus.props.onClick()
  await renderer.flush()
  const openStatus = renderer.findButton('有新版本：0.2.0')
  assert.equal(openStatus.props['aria-expanded'], true)
  assert.equal(openStatus.props['aria-label'], '收起更新日志')
  assert.equal(openStatus.children.at(-1).props.style.transform, 'rotate(90deg)', 'the right-side chevron turns while expanded')
  assert.match(renderer.text('settings.section'), /新增热力日历/)
  assert.match(renderer.text('settings.section'), /版本 0\.2\.0/, 'the new-version body names the version it describes')
  assert.match(renderer.text('settings.section'), /发布于 2026-09-21/)
  assert.equal(renderer.hasTest('version-dsh-notes-latest-body'), true)
  assert.equal(renderer.hasTest('version-channel-details'), false, 'the npm channel popup is gone')
  assert.doesNotMatch(renderer.text('settings.section'), /npmjs|npmmirror/)
  assert.doesNotMatch(renderer.text('shell.overlay'), /正式版|预览版/, 'no overlay popup involved')

  // 再点状态文本收起，行内信息消失
  await renderer.findButton('有新版本：0.2.0').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('version-dsh-notes'), false)
  assert.equal(renderer.findButton('有新版本：0.2.0').props['aria-expanded'], false)
  assert.equal(renderer.findButton('有新版本：0.2.0').props['aria-label'], '查看 0.2.0 的更新日志')
  assert.equal(renderer.findButton('有新版本：0.2.0').children.at(-1).props.style.transform, 'none')
  assert.doesNotMatch(renderer.text('sidebar.footer.action'), /DSH 有更新/, 'sidebar update badge removed')
})

test('the plugin row also expands the new-version release notes from its status text', async () => {
  // 插件行此前状态文本不可点（旧弹层只服务 DSH 行）；本轮两行行为一致：插件行有新版本时
  // 同样点状态文本读新版正文，走的是 plugin kind 的 release-notes-latest。
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'x' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'check-update') return { ok: true, value: {
      dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true, url: 'https://github.com/deepseek-ai/DeepSeek-Harness/releases' },
      plugin: { current: '0.9.0', latest: '0.10.0', upToDate: false, status: 'available', url: 'https://github.com/gehennawu/dsh-service/releases' },
    } }
    if (endpoint === 'release-notes-latest') {
      assert.deepEqual(payload, { kind: 'plugin' })
      return { ok: true, value: { version: '0.10.0', tag: 'v0.10.0', notes: '- 插件新版正文', truncated: false, notesLimit: 20000 } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  assert.match(renderer.text('settings.section'), /dsh-service.*有新版本.*0\.10\.0/)
  await renderer.findButton('有新版本：0.10.0').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('version-plugin-notes-latest-body'), true)
  assert.match(renderer.text('settings.section'), /插件新版正文/)
  // 显示槽唯一：插件行展开时 DSH 行没有面板。
  assert.equal(renderer.hasTest('version-dsh-notes'), false)
})

test('version card expands the release notes inline and renders them without an iframe', async () => {
  // GitHub 对 HTML 响应统一 `x-frame-options: deny`：官方右栏的浏览器 tab（iframe 载体）
  // 永远载不出 release 页面。本用例钉住替代路径——宿主取正文、客户端就地渲染，
  // 整个展开过程既不新建 iframe 也不跳转外部地址。
  // 计数渲染树里的 iframe/webview 节点：这条断言是「不靠嵌入、不靠插件」的可执行表达。
  const countFrames = (renderer) => {
    let frames = 0
    const walk = (node) => {
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (node === null || typeof node !== 'object') return
      if (node.type === 'iframe' || node.type === 'webview') frames += 1
      for (const child of node.children || []) walk(child)
    }
    for (const tree of renderer.roots()) walk(tree)
    return frames
  }
  const calls = []
  const notes = 'v1.9.4（2026-09-21）\n\n### 新增 / 修复\n- 模型统计：新增日用量热力日历。\n\n### Added / Fixed\n- Model statistics: added a daily usage heatmap.'
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    calls.push({ endpoint, payload })
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '1.9.4', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true }, plugin: { current: '1.9.4', latest: '1.9.4', upToDate: true } } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'release-history') return { ok: true, value: Array.from({ length: 8 }, (_, i) => ({ version: `1.8.${7-i}`, notes: `previous release ${7-i}` })) }
    if (endpoint === 'release-notes') {
      assert.deepEqual(payload, { kind: 'plugin' }, 'the payload carries only the closed kind field')
      return { ok: true, value: { version: '1.9.4', tag: 'v1.9.4', title: 'v1.9.4', notes, truncated: false, notesLimit: 20000, publishedAt: '2026-09-21T07:28:11Z', prerelease: false, url: 'https://github.com/gehennawu/dsh-service/releases/tag/v1.9.4' } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  // 未展开时没有任何正文请求，版本行内也不存在 notes 面板 / iframe。
  assert.equal(renderer.hasTest('version-plugin-notes'), false)
  assert.equal(calls.filter((call) => call.endpoint === 'release-notes').length, 0)
  assert.equal(countFrames(renderer), 0, 'the version card must never embed an iframe')

  await renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
  await renderer.flush()
  // 展开后正文经「宿主取回」的一条 RPC 落地，就地渲染为文本节点——不是 iframe、不是导航。
  assert.equal(calls.filter((call) => call.endpoint === 'release-notes').length, 1)
  assert.equal(renderer.hasTest('version-plugin-notes'), true)
  assert.match(renderer.text('settings.section'), /模型统计：新增日用量热力日历/)
  assert.match(renderer.text('settings.section'), /added a daily usage heatmap/)
  // 元信息行：发布日期 + 非预发布不带 pre-release 标。
  assert.match(renderer.text('settings.section'), /发布于 2026-09-21/)
  assert.doesNotMatch(renderer.text('settings.section'), /预发布/)
  // 正文渲染进官方 MarkdownText 替身（非 iframe、非 <a> 跳转）。
  const body = renderer.findByTestId('version-plugin-notes-current-body')
  assert.equal(body.children[0].props['data-testid'], 'md-markdown')
  assert.equal(body.children[0].children[0], notes)
  assert.equal(renderer.findByTestId('version-plugin-notes-toggle').props['aria-expanded'], 'true')
  renderer.findByTestId('overview-customize-toggle').props.onClick()
  await renderer.flush()
  const preview = renderer.findByTestId('version-plugin-notes-current-body').children[0]
  assert.equal(preview.type, 'div')
  assert.equal(preview.children[0], notes)
  renderer.findByTestId('overview-customize-done').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('version-plugin-notes-current-body').children[0].props['data-testid'], 'md-markdown')

  const chip = v => renderer.findByTestId(`version-plugin-release-${v}`)
  assert.equal(chip('1.9.4').props['aria-pressed'], true)
  assert.equal(renderer.hasTest('version-plugin-release-1.8.0'), false)
  chip('1.8.7').props.onClick()
  await renderer.flush()
  assert.equal(chip('1.8.7').props['aria-pressed'], true)
  assert.match(renderer.text('settings.section'), /previous release 7/)
  assert.doesNotMatch(renderer.text('settings.section'), /模型统计：新增日用量热力日历/)

  // 收起：正文消失；再展开直接命中面板内缓存，不重发 RPC。
  await renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('version-plugin-notes'), false)
  await renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('version-plugin-notes'), true)
  assert.equal(calls.filter((call) => call.endpoint === 'release-notes').length, 1, 're-expanding must reuse the in-panel cache')
  assert.equal(chip('1.9.4').props['aria-pressed'], true)
  assert.equal(calls.filter(call => call.endpoint === 'release-history').length, 1)
  assert.equal(countFrames(renderer), 0, 'expanded or not, the release body is never an embedded frame')
})

test('release notes panel covers the DSH row, the empty body, truncation, the pending state and upstream failures', async () => {
  const notesFor = {
    dsh: { notes: '', truncated: false, prerelease: true, publishedAt: null },
    plugin: { notes: 'x'.repeat(30), truncated: true, prerelease: false, publishedAt: '2026-09-21T07:28:11Z' },
  }
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '1.9.4', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true }, plugin: { current: '1.9.4', latest: '1.9.4', upToDate: true } } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'release-notes') {
      const fixture = notesFor[payload.kind]
      // 严格信封：真实宿主一律回 {code,message,details} 对象（客户端 normalizeRpcResult 拍平成
      // 字符串）。裸字符串是同套件的历史惯例，但它在真机上会被外壳判 schema 非法改写——见
      // docs/knowledge/rpc-contract.md 的 strict RPC 条。新端点一律按线上形状写夹具。
      if (fixture === undefined) return rpcError('release-not-found')
      return { ok: true, value: { version: '1.9.4', tag: 'v1.9.4', title: 'v1.9.4', notesLimit: 20000, ...fixture } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  // DSH 行也有入口：没有正文时给「这一版没有填写更新说明」，不崩、不留空白卡。
  await renderer.findByTestId('version-dsh-notes-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('version-dsh-notes-current-empty'), true)
  assert.match(renderer.text('settings.section'), /这一版没有填写更新说明/)
  assert.match(renderer.text('settings.section'), /预发布/)
  // 展开另一行会接管显示槽：同一时刻只有一份正文面板。
  await renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('version-dsh-notes'), false)
  assert.equal(renderer.hasTest('version-plugin-notes'), true)
  assert.match(renderer.text('settings.section'), /内容过长，仅显示前 20000 个字符/)

  // 未建 Release（404 语义）与上游失败各有稳定文案，绝不把错误码裸漏到界面。
  // 上游先发 npm、release 稍后补（DSH 实测最长 95 分钟）：这段窗口里 check-update 已经报
  // 「有新版本」而正文必然 404。它是**待定态**，不是错误——中性文案 + 重试按钮，
  // 不得用 role="alert" 或危险色把它讲成故障；点「重试」要真的再打一次宿主。
  let notFoundCalls = 0
  let releaseAppeared = false
  const notFound = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '1.9.4', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: false, error: 'not relevant' }
    if (endpoint === 'release-notes') {
      notFoundCalls += 1
      if (!releaseAppeared) return rpcError('release-not-found')
      return { ok: true, value: { version: '1.9.4', tag: 'v1.9.4', notes: 'release 补上了', truncated: false } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await notFound.load()
  await notFound.findByTestId('version-plugin-notes-toggle').props.onClick()
  await notFound.flush()
  const pending = notFound.findByTestId('version-plugin-notes-current-pending')
  assert.equal(notFound.hasTest('version-plugin-notes-current-error'), false, 'a missing release is not an error state')
  assert.equal(pending.props.role, undefined, 'pending must not announce itself as an alert')
  const pendingText = notFound.text('settings.section')
  assert.match(pendingText, /发布说明还没上线/)
  assert.doesNotMatch(pendingText, /release-not-found/, 'the raw code never reaches the UI')
  // 待定态的按钮标签是「重试」而不是「收起」——内容还没拿到，收起没有意义。
  assert.equal(notFound.findByTestId('version-plugin-notes-current-retry').children[0], '重试')
  assert.equal(notFoundCalls, 1)

  // release 上线后点「重试」：同一挂载内直接拿到正文（不需要收起再展开、不需要刷新页面）。
  releaseAppeared = true
  await notFound.findByTestId('version-plugin-notes-current-retry').props.onClick()
  await notFound.flush()
  assert.equal(notFoundCalls, 2)
  assert.equal(notFound.hasTest('version-plugin-notes-current-pending'), false, 'the pending state clears once the release exists')
  assert.equal(notFound.hasTest('version-plugin-notes-current-body'), true)
  assert.match(notFound.text('settings.section'), /release 补上了/)

  const failed = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '1.9.4', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: false, error: 'not relevant' }
    if (endpoint === 'release-notes') throw new Error('network down')
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await failed.load()
  await failed.findByTestId('version-plugin-notes-toggle').props.onClick()
  await failed.flush()
  assert.equal(failed.hasTest('version-plugin-notes-current-error'), true)
  assert.match(failed.text('settings.section'), /读取更新内容失败，请稍后重试/)
})

test('changelog keeps the installed version chip when the host lacks release-history', async () => {
  const renderer = createRenderer(async (_, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0', pluginVersion: '2.3.1' } }
    if (endpoint === 'release-notes') return { ok: true, value: { version: '2.3.1', notes: 'installed notes' } }
    return rpcError('unknown-endpoint')
  })
  await renderer.load()
  renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /installed notes/)
  assert.equal(renderer.hasTest('version-plugin-release-2.3.1'), true, 'missing installed version chip')
  assert.match(renderer.text('settings.section'), /重启 DSH 后刷新页面/)
})

test('release notes fall back to pre-wrapped plain text when the shell has no markdown renderer', async () => {
  // 老外壳 seed 缺席：正文仍必须可读（回落 pre-wrap），不得因为拿不到官方渲染器就整卡空白。
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '1.9.4', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: false, error: 'not relevant' }
    if (endpoint === 'release-notes') return { ok: true, value: { version: '1.9.4', tag: 'v1.9.4', notes: '- 纯文本回落', truncated: false } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { noUiPrimitives: true })
  await renderer.load()
  await renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
  await renderer.flush()
  const body = renderer.findByTestId('version-plugin-notes-current-body')
  assert.equal(body.children[0].props.style.whiteSpace, 'pre-wrap')
  assert.match(renderer.text('settings.section'), /纯文本回落/)
})

test('release notes panel closes on an outside click or Escape, but not on a click inside the version card', async () => {
  // 面板是行内展开不是模态：读完（或在读的过程中决定不看）必须有第二个出口。
  // 判据刻意收在版本卡上，而不是「整页随便点」——版本卡里还有另一行入口、
  // 升级按钮与通道下拉，点到它们面板不该自己关了（那会让「切到 DSH 行」这种操作失真）。
  const docListeners = new Map()
  globalThis.document = {
    addEventListener(type, handler) { (docListeners.get(type) || docListeners.set(type, new Set()).get(type)).add(handler) },
    removeEventListener(type, handler) { docListeners.get(type)?.delete(handler) },
  }
  const fire = (type, event) => { for (const handler of docListeners.get(type) || []) handler(event) }
  const panelChild = {}
  const panelNode = { contains: (target) => target === panelNode || target === panelChild }
  const fireOutside = () => fire('pointerdown', { target: { closest: () => null } })
  try {
    let notesCalls = 0
    const renderer = createRenderer(async (channel, endpoint) => {
      assert.equal(channel, '/dsh-service')
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '1.9.4', instanceId: 'x' } }
      if (endpoint === 'check-update') return { ok: false, error: 'not relevant' }
      if (endpoint === 'release-notes') {
        notesCalls += 1
        return { ok: true, value: { version: '1.9.4', tag: 'v1.9.4', notes: '正文', truncated: false } }
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })
    await renderer.load()
    assert.equal(docListeners.get('pointerdown')?.size ?? 0, 0, 'a collapsed panel must not park a document listener')

    await renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('version-plugin-notes'), true)
    assert.equal(docListeners.get('pointerdown')?.size, 1)
    assert.equal(docListeners.get('keydown')?.size, 1)

    // 行内点击（版本卡子树内任意位置）：面板留着。
    fire('pointerdown', { target: { closest: (selector) => (selector === '[data-testid="version-card"]' ? {} : null) } })
    await renderer.flush()
    assert.equal(renderer.hasTest('version-plugin-notes'), true, 'a click inside the card keeps the panel open')
    // 面板本体（ref.contains）：即使 closest 缺席也留着。
    renderer.findByTestId('version-plugin-notes').props.ref.current = panelNode
    fire('pointerdown', { target: panelChild })
    await renderer.flush()
    assert.equal(renderer.hasTest('version-plugin-notes'), true, 'a click inside the panel body keeps it open')

    // 卡片之外：收起，且入口回到折叠态；正文仍在缓存里，再点开不重发请求。
    fireOutside()
    await renderer.flush()
    assert.equal(renderer.hasTest('version-plugin-notes'), false, 'an outside click collapses the panel')
    assert.equal(renderer.findByTestId('version-plugin-notes-toggle').props['aria-expanded'], 'false')
    assert.equal(docListeners.get('pointerdown')?.size ?? 0, 0, 'a collapsed panel releases the document listeners')

    await renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
    await renderer.flush()
    assert.equal(notesCalls, 1, 'the collapsed panel keeps its cache: no re-request')
    assert.equal(renderer.hasTest('version-plugin-notes'), true)

    // Esc 同效。
    fire('keydown', { key: 'Escape' })
    await renderer.flush()
    assert.equal(renderer.hasTest('version-plugin-notes'), false, 'Escape collapses the panel')
    assert.equal(renderer.findByTestId('version-plugin-notes-toggle').props['aria-expanded'], 'false')
  } finally {
    delete globalThis.document
  }
})

test('a release notes response landing after the panel was dismissed stays collapsed', async () => {
  // 外点关闭把面板收起了，但在飞的 release-notes 还会落地。旧实现无条件 setState，
  // 面板会自己又弹回来——「点了别处却关不掉」。这里让响应挂在测试手里精确复现那个时序。
  const docListeners = new Map()
  globalThis.document = {
    addEventListener(type, handler) { (docListeners.get(type) || docListeners.set(type, new Set()).get(type)).add(handler) },
    removeEventListener(type, handler) { docListeners.get(type)?.delete(handler) },
  }
  let release = null
  let notesCalls = 0
  try {
    const renderer = createRenderer(async (channel, endpoint) => {
      assert.equal(channel, '/dsh-service')
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '1.9.4', instanceId: 'x' } }
      if (endpoint === 'check-update') return { ok: false, error: 'not relevant' }
      if (endpoint === 'release-notes') {
        notesCalls += 1
        return new Promise((resolve) => {
          release = () => resolve({ ok: true, value: { version: '1.9.4', tag: 'v1.9.4', notes: '迟到的正文', truncated: false } })
        })
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })
    await renderer.load()
    const opening = renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('version-plugin-notes-current-loading'), true, 'the panel is open while the request flies')

    for (const handler of docListeners.get('pointerdown') || []) handler({ target: { closest: () => null } })
    await renderer.flush()
    assert.equal(renderer.hasTest('version-plugin-notes'), false, 'the outside click collapses it while loading')

    release()
    await opening
    await renderer.flush()
    assert.equal(renderer.hasTest('version-plugin-notes'), false, 'the late response must not re-open the panel')
    assert.equal(renderer.findByTestId('version-plugin-notes-toggle').props['aria-expanded'], 'false')

    // 正文没白取：仍在面板内缓存里，再展开零 RPC。
    await renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
    await renderer.flush()
    assert.equal(notesCalls, 1, 'the in-flight response is still cached after the dismissal')
    assert.equal(renderer.hasTest('version-plugin-notes-current-body'), true)
  } finally {
    delete globalThis.document
  }
})

test('release notes entry withdraws itself when the running host predates the endpoint', async () => {
  // 浏览器半刷新即换、宿主半要重启才换：升级落地未重启的窗口里 release-notes 回 unknown-endpoint。
  // 入口应整体收起（而不是每次点开都弹错），也不得把 unknown-endpoint 裸漏到界面。
  let notesCalls = 0
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '1.9.4', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: false, error: 'not relevant' }
    if (endpoint === 'release-notes') {
      notesCalls += 1
      return rpcError('unknown-endpoint')
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  assert.equal(renderer.hasTest('version-plugin-notes-toggle'), true, 'the entry exists until the host answers')
  await renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
  await renderer.flush()
  assert.equal(notesCalls, 1)
  assert.equal(renderer.hasTest('version-plugin-notes'), false, 'no error card for an unsupported host')
  assert.equal(renderer.hasTest('version-plugin-notes-toggle'), false, 'the entry withdraws itself')
  assert.equal(renderer.hasTest('version-dsh-notes-toggle'), false, 'both rows withdraw together')
  assert.doesNotMatch(renderer.text('settings.section'), /unknown-endpoint/)
})

test('a host that predates release-notes-latest only downgrades the new-version entry, not the current-version one', async () => {
  // 浏览器半刷新即换、宿主半要重启才换：升级落地未重启的窗口里，宿主已有 release-notes
  // （v1.9.5 起）但没有新的 release-notes-latest。此时当前版入口必须照常可用，
  // 只有「有新版本」的状态文本退回不可点的纯文本——两个能力事实分开记的必要性。
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '1.9.5', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: {
      dsh: { current: '0.1.0-rc.7', latest: '0.2.0', upToDate: false, url: 'https://github.com/deepseek-ai/DeepSeek-Harness/releases' },
      plugin: { current: '1.9.5', latest: '1.9.5', upToDate: true, url: 'https://github.com/gehennawu/dsh-service/releases' },
    } }
    if (endpoint === 'release-notes') {
      assert.deepEqual(payload, { kind: 'dsh' })
      return { ok: true, value: { version: '0.1.0-rc.7', tag: 'dsh-v0.1.0-rc.7', notes: '当前版正文', truncated: false } }
    }
    if (endpoint === 'release-notes-latest') return rpcError('unknown-endpoint')
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  // 新端点尚未被探测到之前，状态文本仍可点；点一次拿到 unknown-endpoint 后即退回纯文本。
  await renderer.findButton('有新版本：0.2.0').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('version-dsh-notes'), false, 'no error card for an unsupported host')
  assert.equal(renderer.hasTest('version-dsh-notes-latest-toggle'), false, 'the entry withdraws itself')
  assert.doesNotMatch(renderer.text('settings.section'), /unknown-endpoint/)
  const downgradedStatus = renderer.findNode((node) => node.props?.className === 'dshsvc-version-status-pill'
    && nodeText(node) === '有新版本：0.2.0')
  assert.ok(downgradedStatus, 'the new-version status stays visible after the downgrade')
  assert.equal(downgradedStatus.node.type, 'div', 'an old host without latest notes is no longer clickable')
  assert.equal(downgradedStatus.node.props.style.color, 'var(--dsw-alias-label-secondary)', 'the downgraded status drops the interactive brand color')
  assert.equal(downgradedStatus.node.children.some((child) => child?.type === 'svg'), false, 'the downgraded status drops the chevron')
  // 当前版入口完全不受影响：点开照常读到正文。
  await renderer.findByTestId('version-dsh-notes-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('version-dsh-notes-current-body'), true)
  assert.match(renderer.text('settings.section'), /当前版正文/)
})

test('version card carries no DSH adaptation notice on any running version, two rows on narrow containers', async () => {
  // 适配声明整条移除（2026-09-21）：版本号行只剩「版本号 + 状态/入口」，越界运行版本也不再标红。
  // 这里遍历原先用于锁红线边界的版本档，逐档断言"任何档位都不出现声明"，防止文案以别的形态回流。
  //
  // 注入样式捕获：主渲染器环境没有 document，这里挂最小桩接住 svcStyle 文本；
  // 同时补齐 nav 标记效果依赖的 MutationObserver/querySelector 面（有桩即走真实分支）。
  const injectedStyles = []
  class FakeMutationObserver { observe() {} disconnect() {} }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    body: {},
    head: { appendChild(el) { injectedStyles.push(el.textContent) } },
    // 真实 DOM 元素必有 dataset（插件按 alpha.2 的 style[data-plugin] 归属约定写它）。
    createElement() { return { dataset: {}, remove() {} } },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    visibilityState: 'visible',
  }
  try {
    const versions = ['0.1.2-rc.1', '0.1.5-rc.2', '0.1.6-alpha.2', '0.1.6-alpha.3', '0.1.6', '0.1.7-alpha.2', '0.1.7-alpha.3', '0.1.7-rc.1', '0.1.7-rc.2', '0.1.7-rc.3', '0.2.0-rc.1', '0.2.0-rc.2', '0.2.0', '0.2.1-alpha.1', '0.2.1-alpha.2', 'unknown']
    for (const current of versions) {
      const renderer = createRenderer(async (channel, endpoint) => {
        assert.equal(channel, '/dsh-service')
        if (endpoint === 'version') return { ok: true, value: { current, pluginVersion: '1.9.4', instanceId: 'x' } }
        if (endpoint === 'check-update') return { ok: true, value: { plugin: { current: '1.9.4', latest: '1.9.4', tags: { latest: '1.9.4', next: '1.9.4' }, upToDate: true, url: 'https://github.com/gehennawu/dsh-service/releases' } } }
        throw new Error(`unexpected endpoint ${endpoint}`)
      }, { initiallyUnmounted: ['settings.section'] })
      await renderer.load()
      renderer.mount('settings.section')
      await renderer.flush()

      const text = renderer.text('settings.section')
      assert.doesNotMatch(text, /适配 DSH|Adapted for DSH/, `${current}: no adaptation notice`)
      assert.doesNotMatch(text, /0\.1\.1-rc\.2/, `${current}: no version-range text`)
      assert.equal(renderer.hasTest('version-dsh-support-bound'), false, `${current}: no support-bound node`)
      // 版本号与状态仍在：移除声明不得把整行一起带走。
      assert.match(text, /dsh-service 1\.9\.4/, `${current}: the plugin version still renders`)
      assert.equal(renderer.findByTestId('version-plugin-notes-toggle').props['data-testid'], 'version-plugin-notes-toggle')
    }

    // 两行共享列（宽容器）：surface 建 4 列网格、row 用 subgrid 落进去、identity 走
    // display:contents 让 label/版本号/入口直接进列、版本号右对齐（余量留在它**前面**，
    // 使版本号与入口按钮的间距固定）、status 归第 4 列靠右。这套规则是「两行入口按钮
    // 左右缘齐平、且与版本号长度无关」的承重件，任一条缺失都会退回旧的 space-between
    // 错位行为，故逐条钉住。
    // 窄容器（≤480px）转而由容器查询负责：两行契约（identity 整行 + status 整行）要求
    // 逐条撤回上面的 grid/contents——subgrid 失去父网格会退化成单列堆叠，不撤就没了两行。
    // 声明已删，对应的 .dshsvc-version-note 规则必须一并消失（不留死规则）。
    const css = injectedStyles.join('')
    const supportsStart = css.indexOf('@supports (grid-template-columns:subgrid){')
    assert.ok(supportsStart >= 0, 'the shared-column grid layer is declared behind @supports')
    for (const [rule, label] of [
      ['.dshsvc-version-surface{display:grid !important;grid-template-columns:max-content max-content max-content minmax(0,1fr);column-gap:16px}', 'the surface declares the four shared columns'],
      ['.dshsvc-version-row{display:grid !important;grid-template-columns:subgrid;justify-content:normal !important;align-items:center}', 'each row subgrids into the shared columns'],
      ['.dshsvc-version-identity{display:contents !important}', 'identity dissolves so its children land in the shared columns'],
      ['code{margin-left:0 !important;justify-self:end}', 'the version number is right-aligned so the gap before the entry stays fixed'],
      ['.dshsvc-version-status{grid-column:4;justify-self:end}', 'status is pinned to the last column and right-aligned'],
    ]) {
      const at = css.indexOf(rule, supportsStart)
      assert.ok(at > supportsStart, label)
    }
    const narrowStart = css.indexOf('@container dshsvc-version (max-width:480px){')
    assert.ok(narrowStart >= 0, 'narrow container query present')
    assert.ok(narrowStart > supportsStart, 'the narrow overrides come after the shared-column layer')
    for (const [rule, label] of [
      ['.dshsvc-version-surface{display:block !important}', 'the narrow card drops the shared grid'],
      ['.dshsvc-version-row{display:flex !important;justify-content:space-between !important;gap:6px !important;padding:12px 2px !important}', 'the narrow row returns to flex'],
      ['.dshsvc-version-identity{flex-basis:100%;display:flex !important;flex-wrap:wrap;align-items:center;gap:8px}', 'identity takes the full first row and keeps gaps between its items on narrow containers'],
      ['justify-self:auto !important', 'the narrow row resets the wide right-alignment on the version number'],
      // 窄容器同样两行同列：版本号 flex:1 吃掉行内余量并把文本右对齐（余量落在 label 与
      // 版本号之间，版本号与入口按钮之间只剩 gap），入口按钮 margin-left:auto 靠右——
      // 两行行宽相同，于是两行的版本号右缘与入口按钮左右缘各自齐平。这是移动端实拍里
      // 缺失的那条对齐，逐条钉住。
      ['flex:1 1 auto;text-align:right}', 'the narrow version number absorbs the row slack and right-aligns so both rows line up'],
      ['.dshsvc-version-identity>button{flex:none;margin-left:auto}', 'the narrow notes entry keeps its size and stays flush right'],
      ['.dshsvc-version-status{grid-column:auto !important;justify-self:stretch !important;flex-basis:100%;justify-content:flex-start !important}', 'status takes the second row on narrow containers'],
    ]) {
      const at = css.indexOf(rule, narrowStart)
      assert.ok(at > narrowStart, label)
    }
    assert.equal(css.indexOf('.dshsvc-version-note', narrowStart), -1,
      'the removed notice must not leave a dead CSS rule behind')
    // 两处展开态背景统一使用主题 interactive token；粗指针热区与减少动效覆盖两个版本控件。
    assert.ok(css.includes('[data-dshsvc-root] .dshsvc-version-changelog-btn[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.08));color:var(--dsh-svc-brand)}'),
      'the changelog entry uses the shared interactive background token when expanded')
    assert.ok(css.includes('[data-dshsvc-root] button.dshsvc-version-status-pill:is(:hover,:focus-visible,[aria-expanded="true"]){background:var(--dsw-alias-interactive-bg-hover) !important}'),
      'the status pill uses the shared interactive background token')
    assert.ok(css.includes('@media (pointer:coarse){[data-dshsvc-root] button.dshsvc-version-status-pill,[data-dshsvc-root] .dshsvc-version-changelog-btn{min-height:36px !important}}'),
      'both version controls keep a 36px target on coarse pointers')
    assert.ok(css.includes('@media (prefers-reduced-motion:reduce){[data-dshsvc-root] :is(.dshsvc-version-status-pill,.dshsvc-version-changelog-btn) svg{transition:none !important}}'),
      'reduced motion covers both version chevrons')
    assert.match(css, /\[data-dshsvc-root\] \.dshsvc-version-changelog-btn\{[^}]*min-height:28px;box-sizing:border-box;[^}]*\}/,
      'the desktop changelog entry keeps the same 28px minimum height as the status pill')
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})

test('the new-version release body keeps untrusted upstream text inert and never renders a channel link', async () => {
  // 旧「查看详情」弹层整条移除（2026-09-22）：当前/最新版本对比与 npmjs / npmmirror 链接不再有
  // 任何渲染路径。这条用例改为钉住替代物——新版正文按不可信文本渲染（MarkdownText 拒原始 HTML），
  // 且界面上不出现任何 npm 链接、不因上游正文里的字符拼出 URL。
  const notes = '<h3 id="cn">旧标签</h3>\n- 正文里的 <script>alert(1)</script> 不应成为标记'
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return {
      ok: true,
      value: {
        dsh: { current: '0.1.0-rc.7', latest: 'bad/version', upToDate: false, url: 'https://github.com/deepseek-ai/DeepSeek-Harness/releases' },
        plugin: { current: '0.9.0', latest: '0.9.0', upToDate: true, url: 'https://github.com/gehennawu/dsh-service/releases' },
      },
    }
    if (endpoint === 'release-notes-latest') {
      assert.deepEqual(payload, { kind: 'dsh' }, 'only the closed kind field is sent, never a version string')
      return { ok: true, value: { version: 'bad/version', tag: 'dsh-vbad/version', notes, truncated: false, notesLimit: 20000 } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  assert.doesNotMatch(renderer.text('settings.section'), /正式版|预览版/)
  await renderer.findButton('有新版本：bad/version').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /正文里的/)
  // 上游正文原样交给渲染器（客户端不做 HTML 解析），且渲染树里没有 channel 链接残留。
  assert.equal(renderer.findAllByTestIdPrefix('version-dsh-channel-').length, 0, 'the npm channel links are gone with the old popup')
  assert.doesNotMatch(renderer.text('settings.section'), /npmjs|npmmirror/)
})

test('opening health diagnostics runs once and reuses its short-lived result until explicitly refreshed', async () => {
  let calls = 0
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'not relevant' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') { calls += 1; return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [{ id: 'permissions', status: 'ok', detail: '0' }] } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  assert.equal(calls, 0)
  await openHealthPage(renderer)
  assert.equal(calls, 1)
  assert.match(renderer.text('settings.section'), /文件权限.*检查正常/)
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  await openHealthPage(renderer)
  assert.equal(calls, 1)
  await renderer.findButton('重新诊断').props.onClick()
  await renderer.flush()
  assert.equal(calls, 2)
})

test('health check button runs deep diagnostics and displays individual results', async () => {
  let calls = 0
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') {
      calls += 1
      return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [{ id: 'session-storage', status: 'ok', detail: '2' }, { id: 'backup-storage', status: 'info', detail: '0:0' }] } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await openHealthPage(renderer)
  assert.equal(calls, 1)
  // 空备份是信息级提示：文案照常展示，但没有健康提醒横幅。
  assert.doesNotMatch(renderer.text('settings.section'), /健康提醒/)
  assert.match(renderer.text('settings.section'), /会话存储.*可用，共 2 个会话快照/)
  assert.match(renderer.text('settings.section'), /备份存储.*备份目录可用，当前暂无备份/)
  assert.doesNotMatch(renderer.text('settings.section'), /0:0/)
  assert.match(nodeText(renderer.findByTestId('diagnostics-summary')), /宿主检查 · 2.*错误 0.*警告 0.*提示 1.*正常 1/)
})

test('diagnostics deduplicates retries, retains last report on failure and clears the alert on recovery', async () => {
  let count = 0
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0', instanceId: 'test' } }
    if (endpoint === 'diagnostics' && ++count !== 2) return { ok: true, value: { status: 'ok', checks: [{ id: 'session-storage', status: 'ok', detail: '4' }] } }
    return { ok: false }
  })
  await renderer.load()
  await openHealthPage(renderer)
  const retry = renderer.findByTestId('diagnostics-recheck').props.onClick
  await Promise.all([retry(), retry()])
  await settle(renderer)
  assert.equal(count, 2)
  assert.match(nodeText(renderer.findByTestId('diagnostics-error')), /上次报告/)
  assert.ok(renderer.hasTest('health-check-session-storage'))
  await retry()
  await settle(renderer)
  assert.equal(count, 3)
  assert.equal(renderer.hasTest('diagnostics-error'), false)
  renderer.disposeFactory()
})

test('health diagnostics omits file permissions check when host is non-Linux', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'not relevant' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [{ id: 'session-storage', status: 'ok', detail: '3' }, { id: 'workspace-registry', status: 'ok', detail: '1' }, { id: 'dsh-home', status: 'ok', detail: '0755' }, { id: 'backup-storage', status: 'ok', detail: '2:1024' }, { id: 'tar', status: 'ok', detail: '/usr/bin/tar' }] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await openHealthPage(renderer)
  assert.doesNotMatch(renderer.text('settings.section'), /文件权限|File permissions/)
  assert.match(renderer.text('settings.section'), /会话存储/)
  assert.match(renderer.text('settings.section'), /tar/)
})

test('Windows ACL: only explicit risks flag the panel; hardening requires confirmation', async () => {
  for (const state of ['optional', 'unavailable', 'exposed']) {
    const risks = state === 'exposed' ? ['credentialExposed'] : []
    const plan = { supported: true, platform: 'win32', risks, targetOwner: 'SID', planId: 'p', previousAcl: 'old-sddl',
      aclUnavailable: state === 'unavailable', repairable: state !== 'unavailable',
      items: [{ label: 'DSH_HOME', path: 'C:/home', writable: false, mode: 'ACL' }] }
    const renderer = createRenderer(async (_, endpoint) => {
      if (endpoint === 'permissions-plan') return { ok: true, value: plan }
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
      if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
      return { ok: false, error: 'not relevant' }
    })
    await renderer.load()
    await openHealthPage(renderer)
    assert.equal(renderer.text('settings.section').includes('查看权限 · 1'), risks.length > 0)
    await renderer.findByTestId('permissions-toggle').props.onClick()
    await renderer.flush()
    const text = renderer.text('settings.section')
    assert.equal(text.includes('其他用户可能看到密钥'), risks.length > 0)
    assert.equal(text.includes('无法完整读取 Windows 权限'), plan.aclUnavailable)
    assert.doesNotMatch(text, /根目录异常|修复权限/)
    if (plan.repairable) {
      await renderer.findButton('加固凭据权限').props.onClick()
      await renderer.flush()
      assert.match(renderer.text('settings.section'), /关闭权限继承.*old-sddl.*确认加固/)
    }
  }
})

test('permission panel shows the host plan and requires explicit confirmation before repair', async () => {
  const repairs = []
  const before = {
    supported: true,
    canChown: false,
    planId: 'permission-plan-1',
    targetOwner: '1000:1000',
    items: [
      { label: 'DSH_HOME', path: '/home/node/.dsh', owner: '0:0', mode: '0700', writable: true },
      { label: 'Project', path: '/workspace/project', owner: '0:0', mode: '0555', writable: false },
    ],
  }
  const after = {
    supported: true,
    planId: 'permission-plan-2',
    targetOwner: '1000:1000',
    items: [
      { label: 'DSH_HOME', path: '/home/node/.dsh', owner: '1000:1000', mode: '0700', writable: true },
      { label: 'Project', path: '/workspace/project', owner: '1000:1000', mode: '0755', writable: true },
    ],
  }
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: before }
    if (endpoint === 'permissions-deep') return { ok: true, value: { scanned: 12, durationMs: 3, ownerIssues: 1, directoryModeIssues: 1, fileModeIssues: 2, unreadable: 0, samples: [] } }
    if (endpoint === 'permissions-repair') {
      repairs.push(payload)
      return { ok: true, value: after }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await openHealthPage(renderer)
  const initialText = renderer.text('settings.section')
  assert.match(initialText, /健康诊断.*文件权限/)
  // v0.39：权限与修复默认折叠——摘要警告与目标属主都在折叠区内，展开前不可见。
  assert.doesNotMatch(initialText, /健康提醒.*发现 1 个根目录异常/)
  assert.doesNotMatch(initialText, /目标属主：1000:1000/)
  assert.doesNotMatch(initialText, /模型使用/)
  assert.doesNotMatch(initialText, /\/home\/node\/\.dsh/)
  // 展开后：警告摘要、属主、详情与修复流程按原语义继续。
  await renderer.findByTestId('permissions-toggle').props.onClick()
  await renderer.flush()
  const expandedText = renderer.text('settings.section')
  assert.match(expandedText, /健康提醒.*发现 1 个根目录异常/)
  assert.equal((expandedText.match(/发现 1 个根目录异常/g) || []).length, 1, 'the permission warning is shown once')
  assert.match(expandedText, /目标属主：1000:1000/)
  await renderer.findButton('查看详情').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /DSH_HOME.*0:0.*0700/)
  await renderer.findButton('深度检查').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /扫描 12 项.*属主或组不同 1.*目录不可编辑 1.*文件不可编辑 2/)

  await renderer.findButton('修复权限').props.onClick()
  await renderer.flush()
  assert.equal(repairs.length, 0)
  assert.match(renderer.text('settings.section'), /跳过 \.git.*补充 Agent 读写权限.*保留已有执行位/)
  assert.match(renderer.text('settings.section'), /不会更改属主/)

  await renderer.findButton('确认修复').props.onClick()
  await renderer.flush()
  assert.deepEqual(repairs, [{ planId: before.planId }])
  assert.match(renderer.text('settings.section'), /DSH_HOME.*1000:1000.*0700/)
})

test('health diagnostics lists only abnormal plugins and reloads failed ones with a two-stage confirm', async () => {
  const restartCalls = []
  let diagnosticsCalls = 0
  let marketFailed = true
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'not relevant' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') {
      diagnosticsCalls += 1
      return {
        ok: true,
        value: {
          status: marketFailed ? 'error' : 'ok',
          checkedAt: Date.now(),
          checks: [
            { id: 'session-storage', status: 'ok', detail: '1' },
            { id: 'plugins', status: marketFailed ? 'error' : 'ok', detail: marketFailed ? '6:1:1:2' : '4:0:0:0' },
          ],
          // 只有异常插件下发：运行中的官方插件与已停用的自定义插件都不在列表里。
          pluginIssues: marketFailed
            ? [
                { entryId: 'include:market', moduleName: 'dshmarket', phase: 'failed', error: 'config invalid' },
                { entryId: 'include:waiting', moduleName: '@scope/pending', phase: 'pending', missingDeps: ['settings', 'llm'] },
                { entryId: 'include:disposed', moduleName: 'pkg-disposed', phase: 'disposed' },
                { entryId: 'include:unknown', moduleName: 'pkg-unknown', phase: 'unknown' },
              ]
            : [],
        },
      }
    }
    if (endpoint === 'plugin-restart') {
      restartCalls.push(payload)
      return { ok: true, value: {} }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await openHealthPage(renderer)
  const initialText = renderer.text('settings.section')
  // 检查行内摘要：失败与等待依赖分段显示，停用/正常插件不进统计文案。
  assert.match(nodeText(renderer.findByTestId('health-check-list')), /^插件错误1 个插件失败，1 个插件未就绪.*会话存储/)
  // 异常插件行直接可见（无折叠清单）：失败行带错误与重新加载，等待依赖行带缺失依赖。
  assert.notEqual(renderer.findByTestId('plugin-issue-include:market'), undefined)
  assert.notEqual(renderer.findByTestId('plugin-issue-include:waiting'), undefined)
  assert.match(initialText, /dshmarket.*失败.*错误：config invalid/)
  assert.match(initialText, /@scope\/pending.*等待依赖.*依赖缺失：settings, llm/)
  assert.match(initialText, /pkg-disposed.*已释放/)
  assert.match(initialText, /pkg-unknown.*未知状态/)
  // 运行中的内置插件与已停用插件不渲染任何行。
  assert.equal(renderer.hasTest('plugin-issue-include:llm'), false)
  assert.equal(renderer.findByTestId('plugin-issue-include:disposed').props['data-testid'], 'plugin-issue-include:disposed')
  assert.equal(renderer.findByTestId('plugin-issue-include:unknown').props['data-testid'], 'plugin-issue-include:unknown')
  assert.doesNotMatch(renderer.text('settings.section'), /@deepseek-ai\/dsh-llm/)

  // 两段式：第一次点击只进入确认，不发 RPC；取消可退出。
  await renderer.findByTestId('plugin-restart-include:market').props.onClick()
  await renderer.flush()
  assert.equal(restartCalls.length, 0)
  assert.notEqual(renderer.findByTestId('plugin-restart-confirm-include:market'), undefined)
  assert.match(renderer.text('settings.section'), /重新加载「dshmarket」/)
  await renderer.findButton('取消').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('plugin-restart-confirm-include:market'), false)

  // 确认：发 RPC + 强刷诊断；宿主返回已恢复后异常行消失、摘要回到正常。
  await renderer.findByTestId('plugin-restart-include:market').props.onClick()
  await renderer.flush()
  marketFailed = false
  await renderer.findByTestId('plugin-restart-confirm-include:market').props.onClick()
  await renderer.flush()
  assert.deepEqual(restartCalls, [{ entryId: 'include:market' }])
  assert.equal(diagnosticsCalls, 2, 'successful reload forces a diagnostics refresh')
  assert.equal(renderer.hasTest('plugin-issue-include:market'), false)
  assert.equal(renderer.hasTest('plugin-issue-include:waiting'), false)
  assert.match(nodeText(renderer.findByTestId('health-check-plugins')), /插件正常共 4 个插件，状态正常/)
})

test('plugin reload surfaces a mapped failure and reopens with a fresh confirm', async () => {
  let diagnosticsCalls = 0
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'not relevant' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') {
      diagnosticsCalls += 1
      return {
        ok: true,
        value: {
          status: 'error',
          checkedAt: Date.now(),
          checks: [{ id: 'plugins', status: 'error', detail: '1:1:0' }],
          pluginIssues: [{ entryId: 'broken', moduleName: 'pkg-broken', phase: 'failed', error: 'boom' }],
        },
      }
    }
    if (endpoint === 'plugin-restart') return { ok: false, error: 'unknown-plugin' }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await openHealthPage(renderer)
  await renderer.findByTestId('plugin-restart-broken').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('plugin-restart-confirm-broken').props.onClick()
  await renderer.flush()
  assert.equal(diagnosticsCalls, 1, 'a rejected reload does not force a diagnostics refresh')
  assert.match(renderer.text('settings.section'), /重新加载失败：未找到该插件/)
  // 重试按钮仍可再次打开确认流程，错误在再次点击时清空。
  await renderer.findByTestId('plugin-restart-broken').props.onClick()
  await renderer.flush()
  assert.doesNotMatch(renderer.text('settings.section'), /重新加载失败/)
})

test('plugin check degrades to an informational row when the host has no loader and renders no issue list', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'not relevant' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [{ id: 'plugins', status: 'info', detail: 'unavailable' }] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await openHealthPage(renderer)
  assert.match(renderer.text('settings.section'), /插件体检不可用（宿主未暴露 Loader）/)
  assert.equal(renderer.hasTest('plugin-issue-list'), false)
})

test('permission panel stays hidden when the host reports a non-Linux platform', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  assert.doesNotMatch(renderer.text('settings.section'), /文件权限|File permissions/)
})

test('backup panel creates, lists, and requires a second click before deleting a host-listed backup', async () => {
  const calls = []
  let finishExport
  const first = {
    id: 'signed-backup-1',
    name: 'dsh-backup-20250819-120000.tar.gz',
    sizeBytes: 1536,
    createdAt: '2025-08-19T12:00:00.000Z',
  }
  const second = {
    id: 'signed-backup-2',
    name: 'dsh-backup-20250819-130000-dsh0.1.7-rc.1.tar.gz',
    sizeBytes: 2048,
    createdAt: '2025-08-19T13:00:00.000Z',
    dshVersion: '0.1.7-rc.1',
  }
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    calls.push({ endpoint, payload })
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [first], totalBytes: first.sizeBytes } }
    if (endpoint === 'backup-export') return new Promise(resolve => { finishExport = resolve })
    if (endpoint === 'backup-progress') return { ok: true, value: { active: false } }
    if (endpoint === 'backup-create') return { ok: true, value: { item: second, items: [second, first], totalBytes: 3584 } }
    if (endpoint === 'backup-delete') {
      assert.deepEqual(payload, { id: first.id })
      return { ok: true, value: { items: [second], totalBytes: second.sizeBytes } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /备份与恢复/)
  assert.match(nodeText(renderer.findByTestId('backup-kpi-storage')), /1\.5 KB/)
  assert.doesNotMatch(renderer.text('settings.section'), /总体积/, 'the summary no longer repeats the total volume copy')
  assert.match(renderer.text('settings.section'), /dsh-backup-20250819-120000\.tar\.gz/)
  // 无版本段的老归档：行内不出现版本行（不给用户看「未知版本」噪声）。
  assert.equal(renderer.hasTest('backup-row-version-signed-backup-1'), false)
  assert.doesNotMatch(renderer.text('settings.section'), /展开备份记录/)

  await renderer.findButton('创建备份').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /dsh-backup-20250819-130000-dsh0\.1\.7-rc\.1\.tar\.gz/)
  // 带版本段的新归档：行内直接显示备份时的 DSH 版本。
  const badge = renderer.findByTestId('backup-row-version-signed-backup-2')
  assert.equal(nodeText(badge), 'DSH 0.1.7-rc.1')
  assert.match(badge.props.title, /备份时 DSH 版本：0\.1\.7-rc\.1.*运行中 DSH：0\.1\.0-rc\.7.*晚于运行版本/)
  const exportRow = id => renderer.findByTestId('backup-export-signed-backup-' + id)
  const pending = exportRow(2).props.onClick()
  exportRow(1).props.onClick()
  await renderer.flush()
  assert.equal(calls.filter(c => c.endpoint === 'backup-export').length, 1)
  assert.match(nodeText(exportRow(2)), /导出中/)
  assert.equal(nodeText(exportRow(1)), '导出')
  assert.equal(exportRow(1).props.disabled, true)
  finishExport({ ok: false }); await pending; await renderer.flush()
  assert.equal(exportRow(1).props.disabled, false)
  assert.match(nodeText(renderer.findByTestId('backup-kpi-storage')), /3\.5 KB/)

  await renderer.findButton('删除').props.onClick()
  await renderer.flush()
  assert.equal(calls.filter((call) => call.endpoint === 'backup-delete').length, 0)
  assert.match(renderer.text('settings.section'), /确认删除这个备份/)

  await renderer.findButton('确认删除').props.onClick()
  await renderer.flush()
  assert.equal(calls.filter((call) => call.endpoint === 'backup-delete').length, 1)
  assert.doesNotMatch(renderer.text('settings.section'), /dsh-backup-20250819-120000\.tar\.gz/)
  assert.match(nodeText(renderer.findByTestId('backup-kpi-storage')), /2 KB/)
})

test('backup panel shows live progress during creation and clears it when the host finishes', async () => {
  const first = { id: 'signed-backup-1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  const second = { id: 'signed-backup-2', name: 'dsh-backup-20250819-130000.tar.gz', sizeBytes: 2048, createdAt: '2025-08-19T13:00:00.000Z' }
  let releaseCreate
  const createGate = new Promise((resolve) => { releaseCreate = resolve })
  let progressActive = true
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [first], totalBytes: first.sizeBytes } }
    if (endpoint === 'backup-progress') {
      return { ok: true, value: progressActive ? { active: true, phase: 'copy', copiedBytes: 512, totalBytes: 2048, archiveBytes: 0 } : { active: false } }
    }
    if (endpoint === 'backup-create') {
      await createGate
      return { ok: true, value: { item: second, items: [second, first], totalBytes: 3584 } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()

  const click = renderer.findButton('创建备份').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /正在复制会话数据/)
  assert.match(renderer.text('settings.section'), /（1\/4）/)
  assert.match(renderer.text('settings.section'), /512 B \/ 2 KB/)
  assert.ok(renderer.pendingTimerDelays().includes(1000), 'progress polling chains a 1000ms timer')

  progressActive = false
  releaseCreate()
  await click
  await renderer.flush()
  assert.doesNotMatch(renderer.text('settings.section'), /正在复制会话数据/)
  assert.match(renderer.text('settings.section'), /dsh-backup-20250819-130000\.tar\.gz/)
  assert.equal(renderer.pendingTimerDelays().includes(1000), false, 'progress polling stops after completion')
})

test('backup progress bar never regresses when a later snapshot reports a lower percent (monotonic guard)', async () => {
  const first = { id: 'signed-backup-1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  const second = { id: 'signed-backup-2', name: 'dsh-backup-20250819-130000.tar.gz', sizeBytes: 2048, createdAt: '2025-08-19T13:00:00.000Z' }
  let releaseCreate
  const createGate = new Promise((resolve) => { releaseCreate = resolve })
  // 队列：复制完成 30% →（模拟重试）复制从 0 重跑 → 结束。
  const snapshots = [
    { active: true, phase: 'copy', copiedBytes: 2048, totalBytes: 2048, archiveBytes: 0 },
    { active: true, phase: 'copy', copiedBytes: 0, totalBytes: 2048, archiveBytes: 0 },
    { active: false },
  ]
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [first], totalBytes: first.sizeBytes } }
    if (endpoint === 'backup-progress') return { ok: true, value: snapshots.length > 0 ? snapshots.shift() : { active: false } }
    if (endpoint === 'backup-create') {
      await createGate
      return { ok: true, value: { item: second, items: [second, first], totalBytes: 3584 } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()

  const click = renderer.findButton('创建备份').props.onClick()
  await renderer.flush()
  const fillWidth = () => {
    const node = renderer.findByTestId('backup-progress')
    return node.children[1].children[0].props.style.width
  }
  assert.equal(fillWidth(), '30%', 'copy completed within its weight band')
  // 第二次快照（疑似重试）原始百分比为 0——单调守卫让条幅保持 30% 不回退。
  await renderer.advanceTimer(1000)
  assert.equal(fillWidth(), '30%', 'percent never regresses')
  assert.match(renderer.text('settings.section'), /正在复制会话数据/)

  releaseCreate()
  await click
  await renderer.flush()
  assert.doesNotMatch(renderer.text('settings.section'), /正在复制会话数据/)
  assert.equal(renderer.pendingTimerDelays().includes(1000), false)
})

test('backup progress polling pauses while hidden, resumes immediately and serializes requests', async (t) => {
  const first = { id: 'signed-backup-1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  const second = { id: 'signed-backup-2', name: 'dsh-backup-20250819-130000.tar.gz', sizeBytes: 2048, createdAt: '2025-08-19T13:00:00.000Z' }
  const releaseCreate = Promise.withResolvers()
  const slowProgress = Promise.withResolvers()
  let progressReads = 0
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [first], totalBytes: first.sizeBytes } }
    if (endpoint === 'backup-progress') {
      progressReads += 1
      if (progressReads === 2) return slowProgress.promise
      return { ok: true, value: { active: true, phase: 'copy', copiedBytes: 512, totalBytes: 2048, archiveBytes: 0 } }
    }
    if (endpoint === 'backup-create') {
      await releaseCreate.promise
      return { ok: true, value: { item: second, items: [second, first], totalBytes: 3584 } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  const previous = globalThis.document
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous })
  const listeners = new Set()
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener(type, fn) { if (type === 'visibilitychange') listeners.add(fn) },
    removeEventListener(type, fn) { if (type === 'visibilitychange') listeners.delete(fn) },
  }
  const show = (state) => {
    globalThis.document.visibilityState = state
    for (const fn of [...listeners]) fn()
  }

  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  const baseListenerCount = listeners.size
  const click = renderer.findButton('创建备份').props.onClick()
  await renderer.flush()
  assert.equal(progressReads, 1)
  assert.ok(renderer.pendingTimerDelays().includes(1000))

  show('hidden')
  assert.equal(renderer.pendingTimerDelays().includes(1000), false, 'hiding clears the progress timer')
  show('visible')
  await renderer.flush()
  assert.equal(progressReads, 2, 'returning to foreground refreshes immediately')
  assert.equal(renderer.pendingTimerDelays().includes(1000), false, 'no timer is armed while the request is in flight')
  show('hidden')
  show('visible')
  await renderer.flush()
  assert.equal(progressReads, 2, 'visibility edges never overlap an in-flight progress request')

  slowProgress.resolve({ ok: true, value: { active: true, phase: 'copy', copiedBytes: 1024, totalBytes: 2048, archiveBytes: 0 } })
  await renderer.flush()
  await renderer.flush()
  assert.equal(progressReads, 3, 'a foreground resume coalesces into one trailing refresh')
  assert.ok(renderer.pendingTimerDelays().includes(1000))
  await renderer.advanceTimer(1000)
  await renderer.flush()
  assert.equal(progressReads, 4)
  assert.deepEqual(renderer.pendingTimerDelays().filter((delay) => delay === 1000), [1000], 'only one progress chain stays armed')

  show('hidden')
  assert.equal(renderer.pendingTimerDelays().includes(1000), false)
  show('visible')
  await renderer.flush()
  assert.equal(progressReads, 5)
  releaseCreate.resolve()
  await click
  await renderer.flush()
  assert.equal(renderer.hasTest('backup-progress'), false)
  assert.equal(renderer.pendingTimerDelays().includes(1000), false)
  assert.equal(listeners.size, baseListenerCount, 'completion removes the backup visibility listener')
  show('hidden')
  show('visible')
  await renderer.flush()
  assert.equal(progressReads, 5, 'visibility changes after completion cannot restart progress polling')
})

test('backup estimate is on demand, retries on older hosts, distinguishes partial and low space, never writes', async () => {
  const calls = []
  let attempt = 0
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint.startsWith('backup-')) calls.push(endpoint)
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'backup-estimate') {
      assert.deepEqual(payload, {})
      if (++attempt === 1) return { ok: false, error: 'unknown-endpoint' }
      return { ok: true, value: {
        checkedAt: Date.now(), available: attempt > 2, complete: attempt > 2, totalBytes: 2048,
        sections: { sessions: { files: 3, bytes: 1024 }, config: { files: 1, bytes: 512 }, profiles: { files: 2, bytes: 384 }, meta: { bytes: 128 } },
        temporary: { requiredBytes: 4096, availableBytes: attempt > 2 ? 1024 : null, sufficient: attempt > 2 ? false : null },
      } }
    }
    return { ok: false, error: 'offline' }
  })
  await renderer.load()
  if (renderer.hasTest('overview-expand-alerts')) {
    renderer.findByTestId('overview-expand-alerts').props.onClick()
    await renderer.flush()
  }
  renderer.findByTestId('overview-review-backup').props.onClick()
  await renderer.flush()
  assert.deepEqual(calls, ['backup-list'])
  const estimate = async () => {
    await renderer.findByTestId('backup-estimate').props.onClick()
    await renderer.flush()
  }
  await estimate()
  assert.match(renderer.text(), /暂时无法估算/)
  await estimate()
  assert.match(renderer.text(), /3 个文件 · 1 KB/)
  assert.match(renderer.text(), /可用 未知/)
  assert.match(renderer.text(), /空间信息不完整/)
  assert.doesNotMatch(renderer.text(), /低于预计需求/)
  await estimate()
  assert.match(renderer.text(), /低于预计需求/)
  assert.doesNotMatch(renderer.text(), /空间信息不完整/)
  assert.deepEqual(calls, ['backup-list', 'backup-estimate', 'backup-estimate', 'backup-estimate'])
})

test('backup restore inspects, prepares, renders consequences, and commits only the host plan id', async () => {
  const calls = []
  const item = { id: 'signed-backup-1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  const report = {
    validForRestore: true,
    status: 'ok',
    archive: { entryCount: 12, logicalBytes: 4096 },
    archiveFormat: 'v2',
    dshVersion: '0.1.7-rc.1',
    sections: { sessions: { files: 3, dirs: 2, bytes: 2048 }, config: { files: [{ name: 'settings.yaml' }] }, profiles: { count: 1, patchFiles: [{ name: 'web' }] } },
    issues: [],
  }
  const plan = {
    planId: 'restore-plan-1',
    expiresAt: Date.now() + 300000,
    targets: { sessions: { action: 'replace' }, config: { replace: ['settings.yaml'], remove: ['AGENTS.md'] }, profiles: { upsert: ['web'], patches: ['web'], untouched: true } },
  }
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    calls.push({ endpoint, payload })
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: item.sizeBytes } }
    if (endpoint === 'backup-inspect') { assert.deepEqual(payload, { id: item.id }); return { ok: true, value: report } }
    if (endpoint === 'backup-restore-prepare') { assert.deepEqual(payload, { id: item.id }); return { ok: true, value: plan } }
    if (endpoint === 'backup-restore-commit') { assert.deepEqual(payload, { planId: plan.planId }); return { ok: true, value: { restoredFrom: item.name, restart: { scheduled: true, previousInstanceId: 'old-instance' } } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('恢复').props.onClick()
  await renderer.flush()

  assert.deepEqual(calls.filter((call) => call.endpoint.startsWith('backup-restore') || call.endpoint === 'backup-inspect').map((call) => call.endpoint), ['backup-inspect', 'backup-restore-prepare'])
  assert.doesNotMatch(calls.map((call) => call.endpoint).join(','), /backup-restore,/)
  const text = renderer.text('settings.section')
  assert.match(text, /完整性检查通过/)
  assert.match(text, /共 12 个条目，解压后 4 KB/)
  assert.match(text, /会话目录将整体替换/)
  assert.match(text, /配置覆盖 1 项，移除 1 项/)
  assert.match(text, /覆盖 1 个 profile/)
  // 归档格式标签 + Profile 补丁层恢复行：v2 归档必须明说会恢复 cordis.patch.yml。
  assert.match(renderer.findByTestId('backup-archive-format').children.join(''), /v2（含 Profile 补丁层）/)
  assert.match(renderer.findByTestId('backup-plan-profile-patches').children.join(''), /恢复 1 个 profile 的 cordis\.patch\.yml/)
  // 备份时的 DSH 版本：恢复前展示（报告优先，计划兜底）。
  assert.match(renderer.findByTestId('backup-source-version').children.join(''), /备份时 DSH 版本：0\.1\.7-rc\.1/)

  await renderer.findButton('确认恢复').props.onClick()
  await renderer.flush()
  assert.equal(calls.filter((call) => call.endpoint === 'backup-restore-commit').length, 1)
  assert.deepEqual(renderer.pendingTimerDelays().filter((delay) => delay !== 10000), [1000])
})

test('backup restore surfaces cross-platform notices and lets the user pick the target profile', async () => {
  const calls = []
  const item = { id: 'signed-backup-2', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  const report = {
    validForRestore: true,
    status: 'ok',
    archive: { entryCount: 9, logicalBytes: 2048 },
    archiveFormat: 'v2',
    dshVersion: '0.2.1-alpha.1',
    sourcePlatform: 'linux',
    sections: { sessions: { files: 2, dirs: 1, bytes: 1024 }, config: { files: [] }, profiles: { count: 1, patchFiles: [{ name: 'web' }] } },
    notices: [{ code: 'source-platform-differs', detail: 'linux' }],
    issues: [],
  }
  const planFor = (target, manifest) => ({
    planId: `plan-${target}-${manifest}`,
    diff: { version: 1,
      sessions: { counts: { removed: 21 }, items: { removed: ['session-old'] } },
      config: { counts: { added: 1 }, items: { added: ['settings.yaml'] } },
      profiles: { counts: { replaced: 1, kept: manifest ? 0 : 1 }, items: { replaced: [`${target}/cordis.patch.yml`], kept: [`${target}/package.json`] } },
    },
    expiresAt: Date.now() + 300000,
    notices: [{ code: 'target-path-length', detail: '300' }, { code: 'legacy-agents', detail: target },
      ...(manifest ? [{ code: target === 'web' ? 'cua-selected' : 'cua-dependency', detail: target }] : [])],
    targets: {
      config: { replace: [], remove: [] },
      profiles: { mapping: [{ source: 'web', target, manifest, patch: true }], upsert: manifest ? [target] : [], patches: [target] },
    },
  })
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    calls.push({ endpoint, payload })
    if (endpoint === 'version') return { ok: true, value: { current: '0.2.1-alpha.1', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: item.sizeBytes } }
    if (endpoint === 'backup-inspect') return { ok: true, value: report }
    if (endpoint === 'backup-target-profiles') return { ok: true, value: { profiles: [{ name: 'desktop', hasManifest: true, hasPatch: true }, { name: 'web' }], active: 'desktop' } }
    if (endpoint === 'backup-restore-prepare') {
      if (payload.profiles === undefined) return { ok: true, value: planFor('web', true) }
      // 显式映射必须原样送达宿主（浏览器只回传宿主清单内的名字）。
      const entry = payload.profiles[0]
      return { ok: true, value: planFor(entry.target, entry.manifest === true) }
    }
    if (endpoint === 'backup-restore-commit') return { ok: true, value: { restoredFrom: item.name, restart: { scheduled: false, requiresManualRestart: true } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('恢复').props.onClick()
  await renderer.flush()

  // 跨平台提示按宿主下发的 code 渲染（计划版优先），并附 detail。
  assert.equal(renderer.findByTestId('backup-restore-notices').children.flat().length, 3)
  assert.match(renderer.text('settings.section'), /目标 web 的补丁可能含旧版 agent-loop\.agents/)
  assert.match(renderer.text('settings.section'), /目标 web 选用了旧版自动电脑操作/)
  assert.match(renderer.text('settings.section'), /0\.3\.0-rc\.3 起，macOS 和 Windows 默认开启自动电脑操作/)
  assert.match(renderer.text('settings.section'), /目标路径最长将达 300 个字符/)
  // 目标 profile 选择器：候选=宿主清单 ∪ 源名，默认停在宿主确认过的映射上。
  const select = renderer.findByTestId('backup-mapping-target-web')
  const options = select.children.flat().filter((child) => child?.props?.value !== undefined)
  assert.deepEqual(options.map((option) => option.props.value), ['desktop', 'web'])
  assert.equal(select.props.value, 'web')
  assert.equal(renderer.findByTestId('backup-mapping-manifest-web').props.checked, true)
  assert.match(renderer.text(), /移除 21.*session-old.*另有 20 项未列出/)
  assert.match(renderer.text(), /新增 1.*settings.yaml/)
  assert.match(renderer.text(), /web\/cordis.patch.yml/)

  // 改成 desktop：重跑 prepare 且带上显式映射；manifest 默认关闭后不再覆盖插件清单。
  select.props.onChange({ target: { value: 'desktop' } })
  await renderer.flush()
  const prepareCalls = calls.filter((call) => call.endpoint === 'backup-restore-prepare')
  assert.equal(prepareCalls.length, 2)
  assert.deepEqual(prepareCalls[1].payload, { id: item.id, profiles: [{ source: 'web', target: 'desktop', manifest: false }] })
  assert.equal(renderer.findByTestId('backup-mapping-target-web').props.value, 'desktop')
  assert.equal(renderer.findByTestId('backup-mapping-manifest-web').props.checked, false)
  assert.match(renderer.text(), /保留 1.*desktop\/package.json/)
  renderer.findByTestId('backup-mapping-manifest-web').props.onChange({ target: { checked: true } })
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /目标 desktop 仅安装了旧版自动电脑操作.*不代表功能已关闭/)

  renderer.findByTestId('backup-mapping-manifest-web').props.onChange({ target: { checked: false } })
  await renderer.flush()
  const afterManifest = calls.filter((call) => call.endpoint === 'backup-restore-prepare')
  assert.deepEqual(afterManifest[3].payload, { id: item.id, profiles: [{ source: 'web', target: 'desktop', manifest: false }] })
  assert.match(renderer.text(), /覆盖 1.*desktop\/cordis.patch.yml.*保留 1.*desktop\/package.json/)
  assert.doesNotMatch(renderer.text(), /web\/cordis.patch.yml/)
  assert.doesNotMatch(renderer.text('settings.section'), /仅安装了旧版自动电脑操作/)
  assert.match(renderer.text('settings.section'), /ui-cua\.enabled 为 false/)

  // 提交仍然只回传宿主签发的一次性 planId。
  await renderer.findButton('确认恢复').props.onClick()
  await renderer.flush()
  const commit = calls.filter((call) => call.endpoint === 'backup-restore-commit')
  assert.equal(commit.length, 1)
  assert.deepEqual(commit[0].payload, { planId: 'plan-desktop-false' })
})

test('backup restore drops the old confirmation if remapping fails', async () => {
  const item = { id: 'backup', name: 'backup.tar.gz', sizeBytes: 123, createdAt: new Date().toISOString() }
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: 123 } }
    if (endpoint === 'backup-inspect') return { ok: true, value: { validForRestore: true, archive: { entryCount: 1, logicalBytes: 123 }, sections: {} } }
    if (endpoint === 'backup-target-profiles') return { ok: true, value: { profiles: [{ name: 'desktop' }] } }
    if (endpoint === 'backup-restore-prepare' && !payload.profiles) return { ok: true, value: {
      planId: 'original', expiresAt: Date.now() + 300000, targets: { profiles: { mapping: [{ source: 'web', target: 'web', manifest: true }] } },
    } }
    return { ok: false, error: 'offline' }
  })
  await renderer.load()
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('恢复').props.onClick()
  await renderer.flush()
  assert.match(renderer.text(), /确认恢复/)
  await renderer.findByTestId('backup-mapping-target-web').props.onChange({ target: { value: 'desktop' } })
  await renderer.flush()
  assert.doesNotMatch(renderer.text(), /确认恢复/)
  assert.equal(renderer.hasTest('backup-mapping-target-web'), false)
})

test('backup restore maps a locked target to actionable guidance', async () => {
  const item = { id: 'signed-backup-3', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.2.1-alpha.1', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: item.sizeBytes } }
    if (endpoint === 'backup-inspect') return { ok: true, value: { validForRestore: true, archive: { entryCount: 3, logicalBytes: 10 }, sections: { sessions: { files: 1 }, config: { files: [] }, profiles: { count: 0, patchFiles: [] } }, issues: [] } }
    if (endpoint === 'backup-restore-prepare') return { ok: true, value: { planId: 'locked-plan', expiresAt: Date.now() + 300000, targets: { config: { replace: [], remove: [] }, profiles: { mapping: [], upsert: [], patches: [] } } } }
    if (endpoint === 'backup-restore-commit') return { ok: false, error: 'restore-files-locked' }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('恢复').props.onClick()
  await renderer.flush()
  await renderer.findButton('确认恢复').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /目标文件被占用/)
})

test('backup restore explains that a v1 archive carries no profile patch layer', async () => {
  const item = { id: 'signed-backup-1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: item.sizeBytes } }
    // 旧版插件所出的归档：没有 archiveFormat 字段也没有 patchFiles（向后兼容的缺省形状）。
    if (endpoint === 'backup-inspect') return { ok: true, value: { validForRestore: true, archive: { entryCount: 3, logicalBytes: 10 }, sections: { sessions: { files: 1 }, config: { files: [] }, profiles: { count: 1, patchFiles: [] } }, issues: [] } }
    if (endpoint === 'backup-restore-prepare') return { ok: true, value: { planId: 'legacy-plan', expiresAt: Date.now() + 300000, targets: { config: { replace: [], remove: [] }, profiles: { upsert: ['web'], patches: [] } }, consequences: ['sessions-replaced', 'profile-manifests-replaced', 'profile-patches-absent', 'service-restart-required'] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('恢复').props.onClick()
  await renderer.flush()

  // 缺字段按 v1 展示（不是空白，也不是 v2）；计划里明说 patch 不会被覆盖或删除。
  assert.match(renderer.findByTestId('backup-archive-format').children.join(''), /v1（不含 Profile 补丁层）/)
  assert.match(renderer.findByTestId('backup-plan-profile-patches').children.join(''), /现有配置保持不变，不会被覆盖或删除/)
  // 两次都没有版本信息：整行不渲染，也不显示「未知版本」。
  assert.equal(renderer.hasTest('backup-source-version'), false)
})

test('backup restore falls back to the plan report summary for the backup-time DSH version', async () => {
  const item = { id: 'signed-backup-1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: item.sizeBytes } }
    // 报告里没有 dshVersion（老宿主所出），只有预检计划摘要带着版本——界面必须用计划兜底。
    if (endpoint === 'backup-inspect') return { ok: true, value: { validForRestore: true, archive: { entryCount: 3, logicalBytes: 10 }, sections: { sessions: { files: 1 }, config: { files: [] }, profiles: { count: 1, patchFiles: [] } }, issues: [] } }
    if (endpoint === 'backup-restore-prepare') return { ok: true, value: { planId: 'legacy-plan', expiresAt: Date.now() + 300000, reportSummary: { dshVersion: '0.1.6-alpha.3' }, targets: { config: { replace: [], remove: [] }, profiles: { upsert: ['web'], patches: [] } }, consequences: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('恢复').props.onClick()
  await renderer.flush()
  assert.match(renderer.findByTestId('backup-source-version').children.join(''), /备份时 DSH 版本：0\.1\.6-alpha\.3/)
})

test('backup restore blocks confirmation for an invalid integrity report', async () => {
  const item = { id: 'signed-backup-1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  const calls = []
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    calls.push({ endpoint, payload })
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: item.sizeBytes } }
    if (endpoint === 'backup-inspect') return { ok: true, value: { validForRestore: false, status: 'error', archive: { entryCount: 1, logicalBytes: 0 }, sections: { sessions: { files: 0 }, config: { files: [] }, profiles: { count: 0 } }, issues: [{ code: 'backup-entry-traversal' }] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('恢复').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /归档不可恢复.*归档含越界或不安全路径/)
  assert.equal(calls.some((call) => call.endpoint === 'backup-restore-prepare'), false)
  assert.throws(() => renderer.findButton('确认恢复'))
})

test('backup restore manual result shows restart instructions without starting recovery polling', async () => {
  const item = { id: 'signed-backup-1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  let versionCalls = 0
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') { versionCalls += 1; return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: item.sizeBytes } }
    if (endpoint === 'backup-inspect') return { ok: true, value: { validForRestore: true, archive: { entryCount: 3, logicalBytes: 10 }, sections: { sessions: { files: 1 }, config: { files: [] }, profiles: { count: 0 } }, issues: [] } }
    if (endpoint === 'backup-restore-prepare') return { ok: true, value: { planId: 'manual-plan', expiresAt: Date.now() + 300000, targets: { config: { replace: [], remove: [] }, profiles: { upsert: [] } } } }
    if (endpoint === 'backup-restore-commit') return { ok: true, value: { restart: { scheduled: false, requiresManualRestart: true, previousInstanceId: 'old-instance' } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('恢复').props.onClick()
  await renderer.flush()
  await renderer.findButton('确认恢复').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /恢复完成，需要手动重启.*Ctrl\+C/)
  assert.equal(versionCalls, 1)
  assert.deepEqual(renderer.pendingTimerDelays().filter((delay) => delay !== 10000), [], 'recovery polling did not start')
})

test('backup page shows pending old-data cleanup after restoring and after reload', async () => {
  const item = { id: 'b1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1, createdAt: '2025-08-19T12:00:00.000Z' }
  let pending = false
  const openBackupPage = async () => {
    const renderer = createRenderer(async (_channel, endpoint) => {
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7' } }
      if (endpoint === 'health') return { ok: false }
      if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: 1, restoreCleanupPending: pending } }
      if (endpoint === 'backup-inspect') return { ok: true, value: { validForRestore: true, archive: { entryCount: 1, logicalBytes: 1 }, sections: { sessions: { files: 1 }, config: { files: [] }, profiles: { count: 0 } }, issues: [] } }
      if (endpoint === 'backup-restore-prepare') return { ok: true, value: { planId: 'cleanup-plan', expiresAt: Date.now() + 300000, targets: { config: { replace: [], remove: [] }, profiles: { upsert: [] } } } }
      if (endpoint === 'backup-restore-commit') {
        pending = true
        return { ok: true, value: { restoreCleanupPending: true, restart: { requiresManualRestart: true } } }
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })
    await renderer.load()
    await renderer.findButton('维护').props.onClick()
    await renderer.flush()
    await renderer.findButton('备份维护').props.onClick()
    await renderer.flush()
    return renderer
  }
  const renderer = await openBackupPage()
  assert.doesNotMatch(renderer.text('settings.section'), /旧数据待清理/)
  await renderer.findButton('恢复').props.onClick()
  await renderer.flush()
  await renderer.findButton('确认恢复').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /恢复完成.*旧数据待清理/s)
  assert.match((await openBackupPage()).text('settings.section'), /旧数据待清理/)
  pending = false
  assert.doesNotMatch((await openBackupPage()).text('settings.section'), /旧数据待清理/)
})

test('desktop backup restore asks for a desktop app restart instead of the terminal instructions', async () => {
  const item = { id: 'signed-backup-1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  let versionCalls = 0
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') { versionCalls += 1; return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance', runtimeEnv: { platform: 'win32', supervisorKind: null, manualStartLikely: false, electronShell: true } } } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: item.sizeBytes } }
    if (endpoint === 'backup-inspect') return { ok: true, value: { validForRestore: true, archive: { entryCount: 3, logicalBytes: 10 }, sections: { sessions: { files: 1 }, config: { files: [] }, profiles: { count: 0 } }, issues: [] } }
    if (endpoint === 'backup-restore-prepare') return { ok: true, value: { planId: 'desktop-plan', expiresAt: Date.now() + 300000, targets: { config: { replace: [], remove: [] }, profiles: { upsert: [] } } } }
    if (endpoint === 'backup-restore-commit') return { ok: true, value: { restart: { scheduled: false, requiresManualRestart: true, previousInstanceId: 'old-instance' } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('恢复').props.onClick()
  await renderer.flush()
  await renderer.findButton('确认恢复').props.onClick()
  await renderer.flush()
  // 桌面端：宿主不 exit(42)，指引必须说「重启应用」而不是「在终端按 Ctrl+C」。
  assert.match(renderer.text('settings.section'), /恢复完成，需要重启桌面应用/)
  assert.match(renderer.text('settings.section'), /请在桌面端退出应用后重新打开/)
  assert.doesNotMatch(renderer.text('settings.section'), /Ctrl\+C/)
  assert.equal(versionCalls, 1)
  assert.deepEqual(renderer.pendingTimerDelays().filter((delay) => delay !== 10000), [], 'recovery polling did not start')
})

test('backup manual restart notice survives switching tabs and returning', async () => {
  const item = { id: 'signed-backup-1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  const renderer = createRenderer(async (_channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: item.sizeBytes } }
    if (endpoint === 'backup-inspect') return { ok: true, value: { validForRestore: true, archive: { entryCount: 3, logicalBytes: 10 }, sections: { sessions: { files: 1 }, config: { files: [] }, profiles: { count: 0 } }, issues: [] } }
    if (endpoint === 'backup-restore-prepare') return { ok: true, value: { planId: 'manual-plan', expiresAt: Date.now() + 300000, targets: { config: { replace: [], remove: [] }, profiles: { upsert: [] } } } }
    if (endpoint === 'backup-restore-commit') return { ok: true, value: { restart: { scheduled: false, requiresManualRestart: true, previousInstanceId: 'old-instance' } } }
    return { ok: false, error: 'not relevant' }
  })
  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('恢复').props.onClick()
  await renderer.flush()
  await renderer.findButton('确认恢复').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('backup-manual-restart'), true)
  // 切到概览再返回备份维护，手动重启提示必须保留。
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('backup-manual-restart'), true)
  assert.match(renderer.text('settings.section'), /恢复完成，需要手动重启/)
  renderer.disposeFactory()
})

test('backup create progress polling pauses on tab switch and resumes with monotonic percent upon return', async () => {
  const first = { id: 'signed-backup-1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  const second = { id: 'signed-backup-2', name: 'dsh-backup-20250819-130000.tar.gz', sizeBytes: 2048, createdAt: '2025-08-19T13:00:00.000Z' }
  let releaseCreate
  const createGate = new Promise((resolve) => { releaseCreate = resolve })
  const snapshots = [
    { active: true, phase: 'copy', copiedBytes: 2048, totalBytes: 2048, archiveBytes: 0 },
    { active: true, phase: 'archive', copiedBytes: 2048, totalBytes: 2048, archiveBytes: 1024 },
  ]
  const renderer = createRenderer(async (_channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [first], totalBytes: first.sizeBytes } }
    if (endpoint === 'backup-progress') return { ok: true, value: snapshots.length > 0 ? snapshots.shift() : { active: true, phase: 'validate', copiedBytes: 2048, totalBytes: 2048, archiveBytes: 2048 } }
    if (endpoint === 'backup-create') {
      await createGate
      return { ok: true, value: { item: second, items: [second, first], totalBytes: 3584 } }
    }
    return { ok: false, error: 'not relevant' }
  })
  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()

  const click = renderer.findButton('创建备份').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('backup-progress'), true)
  assert.equal(renderer.pendingTimerDelays().includes(1000), true)

  // 切去概览时停止 1000ms 轮询定时器；切回备份页后立即恢复进度展示与 1000ms 轮询。
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  assert.equal(renderer.pendingTimerDelays().includes(1000), false)

  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('backup-progress'), true)
  assert.equal(renderer.pendingTimerDelays().includes(1000), true)

  releaseCreate()
  await click
  await renderer.flush()
  assert.equal(renderer.hasTest('backup-progress'), false)
  assert.equal(renderer.pendingTimerDelays().includes(1000), false)
  renderer.disposeFactory()
})

test('backup import busy lock survives switching tabs while FileReader is in flight', async (t) => {
  const OriginalFileReader = globalThis.FileReader
  let activeReader = null
  globalThis.FileReader = class MockFileReader {
    readAsArrayBuffer() {
      activeReader = this
      this.result = new Uint8Array([1, 2, 3]).buffer
    }
  }
  t.after(() => { globalThis.FileReader = OriginalFileReader })

  const item = { id: 'signed-backup-1', name: 'dsh-backup-20250819-120000.tar.gz', sizeBytes: 1536, createdAt: '2025-08-19T12:00:00.000Z' }
  const renderer = createRenderer(async (_channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: item.sizeBytes } }
    if (endpoint === 'backup-import') return { ok: true, value: { items: [item], totalBytes: item.sizeBytes } }
    return { ok: false, error: 'not relevant' }
  })
  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()

  const findFileInput = () => renderer.findNode((node) => node.type === 'input' && node.props?.type === 'file')?.node
  const input = findFileInput()
  assert.ok(input, 'file input must exist')
  input.props.onChange({ target: { files: [{ name: 'import.tar.gz' }], value: 'import.tar.gz' } })
  await renderer.flush()
  assert.ok(activeReader, 'FileReader started')

  // 切走再返回：导入锁和创建按钮禁用态必须保持。
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findButton('创建备份').props.disabled, true)
  assert.equal(findFileInput().props.disabled, true)

  await activeReader.onload()
  await renderer.flush()
  assert.equal(renderer.findButton('创建备份').props.disabled, false)
  assert.equal(findFileInput().props.disabled, false)
  renderer.disposeFactory()
})

test('backup records show the first ten without a click and expand locally', async () => {
  const items = Array.from({ length: 13 }, (_, i) => ({ id: `record-${i}`, name: `archive-${i}.tar.gz`, sizeBytes: 10, createdAt: Date.now() - i * 1000 }))
  const calls = []
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0', instanceId: 'test' } }
    if (endpoint.startsWith('backup-')) calls.push(endpoint)
    if (endpoint === 'backup-list') return { ok: true, value: { items, totalBytes: 130 } }
    return { ok: false }
  })
  await renderer.load()
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('备份维护').props.onClick()
  await settle(renderer)
  assert.equal(renderer.findAllByTestIdPrefix('backup-export-').length, 10)
  assert.match(nodeText(renderer.findByTestId('backup-kpi-storage')), /13 份/)
  renderer.findByTestId('backup-expand-records').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findAllByTestIdPrefix('backup-export-').length, 13)
  renderer.findButton('删除').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('backup-expand-records').props.disabled, true)
  renderer.findButton('取消').props.onClick()
  await renderer.flush()
  renderer.findByTestId('backup-expand-records').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findAllByTestIdPrefix('backup-export-').length, 10)
  assert.deepEqual(calls, ['backup-list'])
  renderer.disposeFactory()
})

test('a failed first backup-list releases its load flag and can be retried from the backup page', async () => {
  let attempts = 0
  const item = { id: 'b1', name: 'backup.tar.gz', sizeBytes: 10, createdAt: Date.now() }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0', instanceId: 'test' } }
    if (endpoint === 'backup-list') {
      attempts += 1
      if (attempts < 3) return { ok: false, error: 'storage unavailable' }
      return { ok: true, value: { items: [item], totalBytes: item.sizeBytes } }
    }
    return { ok: false, error: 'offline' }
  })
  await renderer.load()
  await settle(renderer)
  assert.equal(attempts, 1, 'overview starts the first backup-list read')
  assert.match(renderer.text(), /备份操作失败/)
  // 首次失败后切到备份页：标志已复位，重新发起读取（第二次仍失败 → 页面显示错误与重试按钮）。
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('备份维护').props.onClick()
  await renderer.flush()
  assert.equal(attempts, 2, 're-entering the backup page refetches after a failed first load')
  assert.equal(renderer.hasTest('backup-list-retry'), true)
  assert.match(renderer.text(), /备份操作失败/)
  // 点击重试：第三次成功，列表出现、错误与重试按钮清除。
  renderer.findByTestId('backup-list-retry').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(attempts, 3)
  assert.equal(renderer.hasTest('backup-list'), true)
  assert.equal(renderer.hasTest('backup-list-retry'), false)
  assert.doesNotMatch(renderer.text(), /备份操作失败/)
  renderer.disposeFactory()
})

test('notification settings explain permission limits and never prompt while the feature is off', async () => {
  for (const [permission, enabled, message] of [
    [undefined, true, /不支持系统通知/], ['denied', true, /站点设置/],
    ['default', false, /仅作展示/], ['granted', false, /仅作展示/], ['default', true, /通知权限/],
  ]) {
    const renderer = createRenderer(async (channel, endpoint) => endpoint === 'version'
      ? { ok: true, value: { current: '0.3.0', instanceId: 'test' } } : { ok: false },
    { notificationPermission: permission, featureSettings: { taskNotifications: enabled } })
    await renderer.load()
    renderer.findButton('配置').props.onClick()
    await renderer.flush()
    renderer.findButton('通知').props.onClick()
    await renderer.flush()
    const text = () => nodeText(renderer.findByTestId('config-notifications-page'))
    assert.match(text(), message)
    if (permission === 'default') {
      let requests = 0
      globalThis.Notification.requestPermission = async () => { requests++; throw new Error('blocked') }
      const request = renderer.findByTestId('notify-permission-request')
      assert.equal(request.props.disabled, !enabled)
      await Promise.all([request.props.onClick(), request.props.onClick()])
      await renderer.flush()
      assert.equal(requests, enabled ? 1 : 0)
      if (enabled) assert.match(text(), /无法请求通知权限/)
    } else assert.equal(renderer.hasTest('notify-permission-request'), false)
    if (permission === 'granted') {
      assert.equal(renderer.findSwitches().length, 4)
      assert.ok(renderer.findSwitches().every(node => node.props.onClick === undefined))
    }
    renderer.disposeFactory()
  }
})

test('restart rejects malformed activity, deduplicates checks and ignores stale confirmation after cancel', async () => {
  const calls = []
  let activity = { hasActive: true, items: [] }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0', instanceId: 'test' } }
    if (endpoint === 'activity' || endpoint === 'web') calls.push(endpoint)
    if (endpoint === 'activity') return { ok: true, value: activity }
    return { ok: false }
  })
  await renderer.load()
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('重启').props.onClick()
  await renderer.flush()
  assert.deepEqual(calls, [])
  const check = renderer.findButton('重启 dsh web').props.onClick
  await Promise.all([check(), check()])
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('restart-check')), /检查运行状态失败/)
  assert.doesNotMatch(renderer.text('settings.section'), /仍要重启|确认重启/)
  activity = { hasActive: false, items: [] }
  await check()
  await renderer.flush()
  const confirm = renderer.findButton('确认重启').props.onClick
  renderer.findButton('取消').props.onClick()
  await renderer.flush()
  await confirm()
  assert.deepEqual(calls, ['activity', 'activity'])
  renderer.disposeFactory()
})

test('service panel lists active work and requires an explicit force restart', async () => {
  const calls = []
  const activity = {
    hasActive: true,
    items: [
      { type: 'agent', id: 'agent-1', label: 'agent-1', status: 'running' },
      { type: 'job', id: 'bash-1', label: 'pnpm test', status: 'running', ownerSession: 'agent-1' },
      { type: 'terminal', id: 'terminal-1', label: 'dev shell', status: 'running', ownerSession: 'agent-1' },
    ],
  }
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    calls.push({ channel, endpoint, payload })
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'activity') return { ok: true, value: activity }
    if (endpoint === 'web') return { ok: true, value: { message: 'restart scheduled', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('重启').props.onClick()
  await renderer.flush()
  await renderer.findButton('重启 dsh web').props.onClick()
  await renderer.flush()

  // v0.39 按钮语义：最终确认（仍要重启）= 危险实底；取消 = 幽灵描边。
  const forceConfirm = renderer.findButton('仍要重启')
  assert.equal(forceConfirm.props['data-variant'], 'danger')
  assert.match(forceConfirm.props.className, /dshsvc-btn--danger/)
  assert.equal(forceConfirm.props.style, undefined)

  assert.match(renderer.text(), /检测到 3 项运行中的工作/)
  assert.match(renderer.text(), /pnpm test/)
  assert.match(renderer.text(), /dev shell/)
  assert.equal(calls.some((call) => call.endpoint === 'web'), false)

  await renderer.findButton('取消').props.onClick()
  await renderer.flush()
  assert.doesNotMatch(renderer.text(), /检测到 3 项运行中的工作/)
  assert.equal(calls.some((call) => call.endpoint === 'web'), false)

  // 回到初次出现态：重启入口恢复危险描边（dangerGhost），不是实底。
  const initialRestart = renderer.findButton('重启 dsh web')
  assert.equal(initialRestart.props['data-variant'], 'dangerGhost')
  assert.match(initialRestart.props.className, /dshsvc-btn--dangerGhost/)
  assert.equal(initialRestart.props.style, undefined)

  await renderer.findButton('重启 dsh web').props.onClick()
  await renderer.flush()
  await renderer.findButton('仍要重启').props.onClick()
  await renderer.flush()

  assert.deepEqual(calls.find((call) => call.endpoint === 'web'), {
    channel: '/dsh-service',
    endpoint: 'web',
    payload: { force: true },
  })
  assert.match(renderer.text(), /重启指令已发出/)
})

test('settings left nav restart entry is opt-in, defaults to hidden, and persists the toggle', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  // 默认关闭：只注册服务控制一页
  assert.deepEqual(renderer.registrations()['settings.section'].map((s) => s.id), ['dsh-service'])
  assert.equal(localStorage.getItem('dsh-service-shortcut-restart'), null)

  // 业务页面不再显示入口开关。
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('重启').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('restart-nav-switch'), false)
  await openSettingsShortcuts(renderer)
  renderer.findByTestId('restart-nav-switch').props.onClick()
  await renderer.flush()
  const sections = renderer.registrations()['settings.section']
  assert.deepEqual(sections.map((s) => s.id), ['dsh-service', 'dsh-service-restart'])
  assert.ok(sections[1].order > sections[0].order, 'restart entry sits below the service control page in the left nav')
  assert.equal(sections[1].label(), '重启')
  assert.equal(localStorage.getItem('dsh-service-shortcut-restart'), 'true')
  renderer.setLocale('en')
  await renderer.flush()
  assert.equal(sections[1].label(), 'Restart')
  renderer.setLocale('zh')
  await renderer.flush()

  // 关闭后条目移除并持久化
  renderer.findByTestId('restart-nav-switch').props.onClick()
  await renderer.flush()
  assert.deepEqual(renderer.registrations()['settings.section'].map((s) => s.id), ['dsh-service'])
  assert.equal(localStorage.getItem('dsh-service-shortcut-restart'), 'false')
})

test('settings shortcuts restore a previously hidden session entry without duplicate switches', async () => {
  const { rpc } = models3Fixture()
  const renderer = createRenderer(rpc, { initialStorage: {
    'dsh-service-shortcut-sessions': 'true',
    'dsh-service-settings-nav-hidden': JSON.stringify(['dsh-service-sessions', 'plugins']),
  } })
  await renderer.load()
  await openSettingsShortcuts(renderer)
  const toggle = () => renderer.findByTestId('sessions-nav-switch')
  assert.equal(toggle().props['aria-checked'], 'false')
  toggle().props.onClick()
  await settle(renderer)
  assert.equal(toggle().props['aria-checked'], 'true')
  assert.deepEqual(JSON.parse(localStorage.getItem('dsh-service-settings-nav-hidden')), ['plugins'])
  assert.equal(renderer.hasTest('nav-order-toggle-dsh-service-sessions'), false)
  assert.equal(renderer.findByTestId('restart-nav-switch').props['aria-checked'], 'false')
  toggle().props.onClick()
  await settle(renderer)
  assert.equal(localStorage.getItem('dsh-service-shortcut-sessions'), 'false')
  assert.equal(renderer.registrations()['settings.section'].some(entry => entry.id === 'dsh-service-sessions'), false)
})

test('left-nav shortcut keys migrate once to the shortcut-* namespace', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  // 旧键遗留值：迁移只发生一次——首次读取即写入新键，此后只认新键。
  localStorage.setItem('dsh-service-restart-nav', 'true')
  localStorage.setItem('dsh-service-quota-nav', 'false')
  await renderer.load()
  assert.equal(localStorage.getItem('dsh-service-shortcut-restart'), 'true', 'legacy restart value migrates to the new key')
  assert.equal(localStorage.getItem('dsh-service-shortcut-quota'), 'false', 'legacy quota value migrates to the new key')
  // 重启入口按迁移值注册；额度查询保持关闭；skills/subagent 入口已撤销不再可注册。
  const sections = renderer.registrations()['settings.section']
  assert.deepEqual(sections.map((s) => s.id), ['dsh-service', 'dsh-service-restart'])
  // 旧键值不再被读取：改写旧键不影响已迁移状态（新键已是唯一事实源）。
  localStorage.setItem('dsh-service-restart-nav', 'false')
  await renderer.load()
  assert.deepEqual(renderer.registrations()['settings.section'].map((s) => s.id), ['dsh-service', 'dsh-service-restart'])
})

test('dedicated restart page runs the same activity check, force, and sent flow as the restart tab', async () => {
  const calls = []
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    calls.push({ endpoint, payload })
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'activity') return { ok: true, value: { hasActive: true, items: [{ type: 'job', id: 'bash-1', label: 'pnpm test', status: 'running' }] } }
    if (endpoint === 'web') return { ok: true, value: { message: 'restart scheduled', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await openSettingsShortcuts(renderer)
  renderer.findByTestId('restart-nav-switch').props.onClick()
  await renderer.flush()
  assert.deepEqual(renderer.registrations()['settings.section'].map((s) => s.id), ['dsh-service', 'dsh-service-restart'])
  // 专属入口的按钮在「服务控制」之后渲染，点它即走共享流程
  await renderer.findButton('重启 dsh web').props.onClick()
  await renderer.flush()
  assert.deepEqual(calls.find((call) => call.endpoint === 'activity').payload, {})
  assert.match(renderer.text('settings.section'), /检测到 1 项运行中的工作/)
  assert.equal(calls.some((call) => call.endpoint === 'web'), false)

  await renderer.findButton('取消').props.onClick()
  await renderer.flush()
  assert.doesNotMatch(renderer.text('settings.section'), /检测到 1 项运行中的工作/)

  await renderer.findButton('重启 dsh web').props.onClick()
  await renderer.flush()
  await renderer.findButton('仍要重启').props.onClick()
  await renderer.flush()
  assert.deepEqual(calls.find((call) => call.endpoint === 'web').payload, { force: true })
  assert.match(renderer.text('settings.section'), /重启指令已发出/)
})

test('restart recovery overlay ignores the old instance and reloads for a new instance', async () => {
  let versionCalls = 0
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') {
      versionCalls += 1
      if (versionCalls <= 2) return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
      if (versionCalls === 3) throw new Error('connection refused')
      return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'new-instance' } }
    }
    if (endpoint === 'activity') return { ok: true, value: { hasActive: false, items: [] } }
    if (endpoint === 'web') return { ok: true, value: { message: 'restart scheduled', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  assert.equal(renderer.hasSlot('shell.overlay'), true)
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('重启').props.onClick()
  await renderer.flush()
  await renderer.findButton('重启 dsh web').props.onClick()
  await renderer.flush()
  await renderer.findButton('确认重启').props.onClick()
  await renderer.flush()

  assert.match(renderer.text('shell.overlay'), /服务重启中/)
  assert.ok(renderer.pendingTimerDelays().includes(1000))

  await renderer.advanceTimer(1000)
  assert.equal(renderer.reloadCount(), 0)
  assert.ok(renderer.pendingTimerDelays().includes(2000))

  await renderer.advanceTimer(2000)
  assert.equal(renderer.reloadCount(), 0)
  assert.ok(renderer.pendingTimerDelays().includes(4000))

  await renderer.advanceTimer(4000)
  assert.equal(renderer.reloadCount(), 1)
})

test('runtime locale switch updates the settings panel, activity warning, and restart overlay', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'activity') return {
      ok: true,
      value: {
        hasActive: true,
        items: [{ type: 'job', id: 'bash-1', label: 'pnpm test', status: 'running' }],
      },
    }
    if (endpoint === 'web') return { ok: true, value: { message: 'restart scheduled', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  assert.match(renderer.text('settings.section'), /版本信息/)
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('重启').props.onClick()
  await renderer.flush()
  await renderer.findButton('重启 dsh web').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /检测到 1 项运行中的工作/)

  renderer.setLocale('en')
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /Service restart/)
  assert.match(renderer.text('settings.section'), /Detected 1 active item/)
  assert.doesNotMatch(renderer.text('settings.section'), /版本信息|检测到/)

  await renderer.findButton('Force restart').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('shell.overlay'), /Restarting service/)
  assert.doesNotMatch(renderer.text('shell.overlay'), /服务重启中/)
})

test('restart recovery offers manual reload after sixty seconds', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'activity') return { ok: true, value: { hasActive: false, items: [] } }
    if (endpoint === 'web') return { ok: true, value: { message: 'restart scheduled', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('重启').props.onClick()
  await renderer.flush()
  await renderer.findButton('重启 dsh web').props.onClick()
  await renderer.flush()
  await renderer.findButton('确认重启').props.onClick()
  await renderer.flush()
  renderer.unmount('settings.section')

  let elapsed = 0
  while (!renderer.text('shell.overlay').includes('服务尚未恢复')) {
    elapsed += await renderer.advanceTimer()
    assert.ok(elapsed <= 60000)
  }

  assert.equal(elapsed, 60000)
  assert.equal(renderer.reloadCount(), 0)
  await renderer.findButton('手动刷新').props.onClick()
  assert.equal(renderer.reloadCount(), 1)
})

test('host-side /restart reloads the page on the next connection generation without the settings panel', async () => {
  // 场景：在对话里用 /restart（宿主命令，commands.register → exit(42)），
  // 进程被管理器拉起后页面不自动刷新。原因 = 该路径不经过客户端「重启」按钮，
  // 没有 previousInstanceId，客户端从未比对 instanceId，也就没人发起刷新。
  // 判据与按钮路径一致：只有 instanceId 变化才算「新进程已起」。
  let versionCalls = 0
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') {
      versionCalls += 1
      // 首个世代 = 老进程（基线）；老进程退出前的一次重连仍是同一 id；新世代 = 新进程。
      return { ok: true, value: { current: '0.1.0-rc.7', instanceId: versionCalls <= 2 ? 'old-instance' : 'new-instance' } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  assert.equal(renderer.reloadCount(), 0)
  // 启动期只拉一次 version：进程身份基线与设置面板共享同一份快照（P3）。
  assert.equal(versionCalls, 1)

  // 老进程退出前的一次重连：instanceId 未变，绝不刷新。
  renderer.emitConnectionReset()
  await renderer.flush()
  assert.equal(renderer.reloadCount(), 0, 'a reconnect to the same process must not reload')

  // 新进程上线：connection 起新世代 → 判定新进程 → 刷新。
  renderer.emitConnectionReset()
  await renderer.flush()
  assert.equal(renderer.reloadCount(), 1, 'a new process instance must reload the page')
})

test('notification switches render four independent toggles (incl. bell visibility) and persist each choice', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted' })

  await renderer.load()
  // 通知区块已从概览拆出：概览标签无开关，「通知」标签内才有
  assert.equal(renderer.findSwitches().length, 0)
  assert.doesNotMatch(renderer.text('settings.section'), /任务通知/)
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  await renderer.findButton('通知').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /主会话任务结束，或会话需要授权、抉择时发送浏览器通知；子代理完成任务不通知。/)
  assert.doesNotMatch(renderer.text('settings.section'), /关闭时下面两个开关暂停生效|页面刷新后保持|会话完成一轮任务时提醒|需要授权、审阅计划或选择答案时提醒/)
  assert.equal(renderer.hasTest('notify-cards-grid'), true)
  assert.equal(renderer.hasTest('notify-permission-badge'), true)
  assert.equal(renderer.findByTestId('notify-cards-grid').children[0].props.style.margin, '16px 16px 0')
  const notifyRows = renderer.findAllByTestIdPrefix('notify-row-')
  assert.equal(notifyRows.length, 4)
  assert.deepEqual(notifyRows.map((row) => row.props.style.padding), ['10px 16px', '10px 16px', '10px 16px', '10px 16px'], 'notification switches share the panel inset and render as uniform grouped list rows')
  assert.deepEqual(notifyRows.map((row) => Boolean(row.props.style.borderTop)), [false, true, true, true], 'notification rows are separated by hairline dividers')
  let switches = renderer.findSwitches()
  assert.equal(switches.length, 4, 'master + done + input + bell-visibility switches')
  assert.deepEqual(switches.map((node) => node.props['aria-checked']), ['false', 'true', 'true', 'true'])
  assert.equal(switches[1].props.onClick, undefined, 'sub switches are paused while master is off')
  // 铃铛显隐独立于总开关：总开关关闭时仍可隐藏/恢复输入框旁的快捷入口。
  assert.equal(typeof switches[3].props.onClick, 'function')

  switches[0].props.onClick()
  await renderer.flush()
  switches = renderer.findSwitches()
  assert.deepEqual(switches.map((node) => node.props['aria-checked']), ['true', 'true', 'true', 'true'])
  assert.equal(typeof switches[1].props.onClick, 'function')

  switches[2].props.onClick()
  await renderer.flush()
  switches = renderer.findSwitches()
  assert.deepEqual(switches.map((node) => node.props['aria-checked']), ['true', 'true', 'false', 'true'])
  assert.equal(localStorage.getItem('dsh-service-notify'), 'true')
  assert.equal(localStorage.getItem('dsh-service-notify-done'), null)
  assert.equal(localStorage.getItem('dsh-service-notify-input'), 'false')
  assert.equal(localStorage.getItem('dsh-service-notify-bell'), null)

  // 关掉铃铛显隐 → conversation.input.left 条目即时注销、选择持久化；再开回来条目恢复。
  // 注意 hasSlot 首次注册后恒真，条目在否要看 registrations 的存活清单。
  const bellEntries = () => (renderer.registrations()['conversation.input.left'] ?? []).filter((entry) => entry.id === 'dsh-service-notify')
  assert.equal(bellEntries().length, 1)
  switches[3].props.onClick()
  await renderer.flush()
  assert.equal(localStorage.getItem('dsh-service-notify-bell'), 'false')
  assert.equal(bellEntries().length, 0)
  renderer.findSwitches()[3].props.onClick()
  await renderer.flush()
  assert.equal(localStorage.getItem('dsh-service-notify-bell'), 'true')
  assert.equal(bellEntries().length, 1)
})

test('bell visibility stays hidden on reload after a persisted off choice', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted' })

  // createRenderer 之后、load 之前播种持久化选择（模拟上次会话把铃铛藏了）。
  globalThis.localStorage.setItem('dsh-service-notify-bell', 'false')
  await renderer.load()
  assert.equal((renderer.registrations()['conversation.input.left'] ?? []).some((entry) => entry.id === 'dsh-service-notify'), false, 'persisted bell-off hides the composer entry immediately')
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  await renderer.findButton('通知').props.onClick()
  await renderer.flush()
  const switches = renderer.findSwitches()
  assert.deepEqual(switches.map((node) => node.props['aria-checked']), ['false', 'true', 'true', 'false'])
})

test('clicking a browser notification focuses the dsh page and closes the popup', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted' })

  await renderer.load()
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  await renderer.findButton('通知').props.onClick()
  await renderer.flush()
  renderer.findSwitches()[0].props.onClick()
  await renderer.flush()

  renderer.setSessions({ 's1': { id: 's1', displayTitle: 'A', running: true } })
  renderer.setSessions({ 's1': { id: 's1', displayTitle: 'A', running: false } })
  const instances = renderer.notificationInstances()
  assert.equal(instances.length, 1)
  assert.equal(renderer.focusCount(), 0)
  instances[0].onclick()
  assert.equal(renderer.focusCount(), 1, 'notification click focuses the dsh page')
})

test('browser fallback notifications baseline, deliver one committed swap, and respect the master switch', async () => {
  let sequence = 1
  let wake, waiting
  const renderer = createRenderer(async (channel, endpoint, payload, signal) => {
    if (endpoint === 'version') return { ok: true, value: { current: '2.1.9', instanceId: 'instance' } }
    if (endpoint === 'main-model-fallback-notices') {
      if (payload.wait) {
        waiting = signal
        await new Promise((resolve) => { wake = resolve; signal.addEventListener('abort', resolve) })
      }
      return { ok: true, value: { push: true, epoch: 'epoch', sequence,
        events: payload.epoch ? [1, 2, 3].filter((n) => n <= sequence).map((n) => ({ sequence: n, primary: 'B', backup: 'A' })) : [] } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted', initialStorage: { 'dsh-service-notify': 'true' } })
  await renderer.load()
  assert.deepEqual(renderer.notifications(), [])
  sequence = 2
  assert.equal(renderer.pendingTimerDelays().includes(5000), false)
  wake()
  await renderer.flush()
  assert.deepEqual(renderer.notifications(), [{ title: '主备模型已互换', body: '已切到 B 并完成续跑，A 已成为本对话的后备模型。' }])
  const beforeReset = waiting
  renderer.emitConnectionReset()
  await renderer.flush()
  assert.equal(beforeReset.aborted, true)
  assert.equal(renderer.notifications().length, 1)
  sequence = 3
  renderer.emitConnectionReset()
  await renderer.flush()
  assert.equal(renderer.notifications().length, 2)
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  await renderer.findButton('通知').props.onClick()
  await renderer.flush()
  renderer.findSwitches()[0].props.onClick()
  assert.equal(waiting.aborted, true)
  assert.equal(renderer.pendingTimerDelays().includes(5000), false)
  renderer.disposeFactory()
})

test('fallback waits back off even if catch-up works, and disposal cancels retries', async () => {
  const renderer = createRenderer(async (_, endpoint, payload) => {
    if (endpoint !== 'main-model-fallback-notices' || payload.wait) throw new Error('offline')
    return { ok: true, value: { epoch: 'epoch', sequence: 0, push: true, events: [] } }
  }, { notificationPermission: 'granted', initialStorage: { 'dsh-service-notify': 'true' } })
  await renderer.load()
  assert.ok(renderer.pendingTimerDelays().includes(1000))
  await renderer.advanceTimer(1000)
  assert.ok(renderer.pendingTimerDelays().includes(2000))
  renderer.disposeFactory()
  assert.equal(renderer.pendingTimerDelays().includes(2000), false)
})

test('session edges notify for task completion and pending interaction with kind labels', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted' })

  await renderer.load()
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  await renderer.findButton('通知').props.onClick()
  await renderer.flush()
  renderer.findSwitches()[0].props.onClick()
  await renderer.flush()

  renderer.setSessions({ 's1': { id: 's1', displayTitle: '重构面板', running: true } })
  assert.deepEqual(renderer.notifications(), [], 'baseline snapshot rings nothing')

  renderer.setSessions({ 's1': { id: 's1', displayTitle: '重构面板', running: false } })
  assert.deepEqual(renderer.notifications(), [
    { title: '任务完成', body: '重构面板 已完成本轮任务' },
  ])

  // 待审状态按真实拓扑走 sessionStatus 快照（list 行永远没有 pendingInteraction 字段）
  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: { kind: 'question', key: 'q1', sessionId: 's1' } }]])
  assert.deepEqual(renderer.notifications().slice(1), [
    { title: '需要你的确认', body: '重构面板（等待选择答案）' },
  ])

  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: undefined }]])
  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: { kind: 'approval', key: 'a1', sessionId: 's1' } }]])
  assert.deepEqual(renderer.notifications().slice(2), [
    { title: '需要你的确认', body: '重构面板（等待授权）' },
  ])

  // 回归钉：list 行上残留 pendingInteraction（旧测试的假形状）不得驱动任何通知
  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: undefined }]])
  renderer.setSessions({ 's1': { id: 's1', displayTitle: '重构面板', running: false, pendingInteraction: 'approval' } })
  assert.equal(renderer.notifications().length, 3, 'pendingInteraction on list rows must never ring')
})

test('subagent completion stays silent while root completion and subagent interactions notify', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted' })

  await renderer.load()
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  await renderer.findButton('通知').props.onClick()
  await renderer.flush()
  renderer.findSwitches()[0].props.onClick()
  await renderer.flush()

  renderer.setSessions({
    root: { id: 'root', displayTitle: '主会话', running: true },
    child: { id: 'child', displayTitle: '子代理', parentId: 'root', origin: 'subagent', running: true },
  })
  assert.deepEqual(renderer.notifications(), [], 'baseline snapshot rings nothing')

  renderer.setSessions({
    root: { id: 'root', displayTitle: '主会话', running: false },
    child: { id: 'child', displayTitle: '子代理', parentId: 'root', origin: 'subagent', running: false },
  })
  assert.deepEqual(renderer.notifications(), [
    { title: '任务完成', body: '主会话 已完成本轮任务' },
  ], 'root completion notifies but subagent completion stays silent')

  renderer.setSessions({
    root: { id: 'root', displayTitle: '主会话', running: false },
    child: { id: 'child', displayTitle: '子代理', parentId: 'root', origin: 'subagent', running: false },
  })
  renderer.setSessionStatus([
    ['child', { running: false, pendingInteraction: { kind: 'approval', key: 'a1', sessionId: 'child' } }],
  ])
  renderer.setSessionStatus([
    ['child', { running: false, pendingInteraction: undefined }],
  ])
  renderer.setSessionStatus([
    ['child', { running: false, pendingInteraction: { kind: 'plan-review', key: 'p1', sessionId: 'child' } }],
  ])
  renderer.setSessionStatus([
    ['child', { running: false, pendingInteraction: undefined }],
  ])
  renderer.setSessionStatus([
    ['child', { running: false, pendingInteraction: { kind: 'question', key: 'q1', sessionId: 'child' } }],
  ])
  assert.deepEqual(renderer.notifications().slice(1), [
    { title: '需要你的确认', body: '子代理（等待授权）' },
    { title: '需要你的确认', body: '子代理（等待审阅计划）' },
    { title: '需要你的确认', body: '子代理（等待选择答案）' },
  ], 'subagent approval, plan review, and question notifications remain enabled')
})

test('notification kinds are gated by the master and per-kind switches', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted' })

  await renderer.load()
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  await renderer.findButton('通知').props.onClick()
  await renderer.flush()
  const master = () => renderer.findSwitches()[0]
  master().props.onClick()
  await renderer.flush()
  renderer.setSessions({ 's1': { id: 's1', displayTitle: 'A', running: true } })

  master().props.onClick()
  await renderer.flush()
  renderer.setSessions({ 's1': { id: 's1', displayTitle: 'A', running: false } })
  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: { kind: 'approval', key: 'a0', sessionId: 's1' } }]])
  assert.deepEqual(renderer.notifications(), [], 'master off gates both kinds')

  master().props.onClick()
  await renderer.flush()
  renderer.setSessions({ 's1': { id: 's1', displayTitle: 'A', running: true } })
  renderer.setSessionStatus([['s1', { running: true, pendingInteraction: undefined }]])
  renderer.setSessionStatus([['s1', { running: true, pendingInteraction: { kind: 'plan-review', key: 'p0', sessionId: 's1' } }]])
  assert.deepEqual(renderer.notifications(), [
    { title: '需要你的确认', body: 'A（等待审阅计划）' },
  ], 'master back on lets the input edge ring with the plan-review label')

  renderer.setSessions({ 's1': { id: 's1', displayTitle: 'A', running: true } })
  const doneSwitch = () => renderer.findSwitches()[1]
  doneSwitch().props.onClick()
  await renderer.flush()
  renderer.setSessions({ 's1': { id: 's1', displayTitle: 'A', running: false } })
  assert.equal(renderer.notifications().length, 1, 'done toggle off suppresses completion')
})

test('connection reset rebuilds the baseline so replayed frames ring nothing', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted' })

  await renderer.load()
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  await renderer.findButton('通知').props.onClick()
  await renderer.flush()
  renderer.findSwitches()[0].props.onClick()
  await renderer.flush()

  renderer.setSessions({ 's1': { id: 's1', displayTitle: 'A', running: true } })
  renderer.emitConnectionReset()
  renderer.setSessions({ 's1': { id: 's1', displayTitle: 'A', running: false } })
  assert.deepEqual(renderer.notifications(), [], 'first snapshot after reset only rebuilds the baseline')

  renderer.setSessions({ 's1': { id: 's1', displayTitle: 'A', running: true } })
  renderer.setSessions({ 's1': { id: 's1', displayTitle: 'A', running: false } })
  assert.equal(renderer.notifications().length, 1, 'edges after re-baseline ring again')

  // 状态源基线同样随连接重置重建：重置后首个快照只记录，不响铃
  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: { kind: 'approval', key: 'a2', sessionId: 's1' } }]])
  assert.equal(renderer.notifications().length, 2, 'pending edge rings before reset bookkeeping')

  renderer.emitConnectionReset()
  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: { kind: 'approval', key: 'a3', sessionId: 's1' } }]])
  assert.equal(renderer.notifications().length, 2, 'first status snapshot after reset only rebuilds the baseline')

  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: undefined }]])
  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: { kind: 'approval', key: 'a4', sessionId: 's1' } }]])
  assert.equal(renderer.notifications().length, 3, 'pending edges after status re-baseline ring again')
})

test('legacy runtime without uiSession keeps completion notifications and stays silent on interaction', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted', legacyRuntime: true })

  await renderer.load()
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  await renderer.findButton('通知').props.onClick()
  await renderer.flush()
  renderer.findSwitches()[0].props.onClick()
  await renderer.flush()
  renderer.setSessions({ 's1': { id: 's1', displayTitle: '旧运行时', running: true } })
  renderer.setSessions({ 's1': { id: 's1', displayTitle: '旧运行时', running: false } })
  assert.deepEqual(renderer.notifications(), [
    { title: '任务完成', body: '旧运行时 已完成本轮任务' },
  ], 'completion path works without the status service')
})

test('legacy host exposing sessionStatus as a plain uiSession property still rings interaction notifications', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted', legacySessionStatusProperty: true })

  await renderer.load()
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()
  await renderer.findButton('通知').props.onClick()
  await renderer.flush()
  // 打开「授权与提问通知」（总开关此时默认开，第一个开关即该子项）。
  renderer.findSwitches()[0].props.onClick()
  await renderer.flush()

  // 只在待审状态上出现边沿（基线先由空快照建立），完成通知路径与它无关。
  renderer.setSessions({ 's1': { id: 's1', displayTitle: '旧版属性', running: false } })
  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: undefined }]])
  assert.deepEqual(renderer.notifications(), [], 'baseline snapshot rings nothing')
  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: { kind: 'approval', key: 'legacy-a', sessionId: 's1' } }]])
  assert.deepEqual(renderer.notifications(), [
    { title: '需要你的确认', body: '旧版属性（等待授权）' },
  ], 'the plain uiSession.sessionStatus property drives the pending edge')

  // 连接重置后属性源同样只重建基线，不补响铃。
  renderer.emitConnectionReset()
  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: { kind: 'question', key: 'legacy-q', sessionId: 's1' } }]])
  assert.equal(renderer.notifications().length, 1, 'first snapshot after reset only rebuilds the baseline')
  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: undefined }]])
  renderer.setSessionStatus([['s1', { running: false, pendingInteraction: { kind: 'question', key: 'legacy-q2', sessionId: 's1' } }]])
  assert.equal(renderer.notifications().length, 2, 'edges after re-baseline ring again')
  assert.deepEqual(renderer.notifications()[1], { title: '需要你的确认', body: '旧版属性（等待选择答案）' })
})

test('upgrade failure surfaces the host error detail instead of only the generic message', async () => {
  let upgradeCalls = 0
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: {
      dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', tags: { latest: '0.1.0-rc.7', next: null }, upToDate: true, status: 'available', url: 'https://github.com/deepseek-ai/DeepSeek-Harness/releases' },
      plugin: { current: '0.9.0', latest: '0.10.0', tags: { latest: '0.10.0', next: null }, upToDate: false, status: 'available', url: 'https://github.com/gehennawu/dsh-service/releases' },
    } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'upgrade') {
      upgradeCalls += 1
      return { ok: false, error: 'npm-failed: spawn EINVAL' }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('升级插件').props.onClick()
  await renderer.flush()
  assert.equal(upgradeCalls, 1)
  assert.match(renderer.text('settings.section'), /插件升级失败（npm-failed: spawn EINVAL）/)
  assert.doesNotMatch(renderer.text('settings.section'), /升级中/)
})

test('upgrade failure with a known guard code renders the localized message', async () => {
  let upgradeCalls = 0
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: {
      dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', tags: { latest: '0.1.0-rc.7', next: null }, upToDate: true, status: 'available', url: 'https://github.com/deepseek-ai/DeepSeek-Harness/releases' },
      plugin: { current: '0.9.0', latest: '0.10.0', tags: { latest: '0.10.0', next: null }, upToDate: false, status: 'available', url: 'https://github.com/gehennawu/dsh-service/releases' },
    } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'upgrade') {
      upgradeCalls += 1
      return { ok: false, error: 'link-install' }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('升级插件').props.onClick()
  await renderer.flush()
  assert.equal(upgradeCalls, 1)
  assert.match(renderer.text('settings.section'), /开发模式/)
  assert.doesNotMatch(renderer.text('settings.section'), /插件升级失败（/)
  assert.doesNotMatch(renderer.text('settings.section'), /升级中/)
})

test('manual-launch environment confirms before upgrade and shows hand-restart guidance without recovery polling', async () => {
  let upgradeCalls = 0
  let webRestarts = 0
  const renderer = createRenderer(stubPanelRpc({
    version: { runtimeEnv: { platform: 'win32', supervisorKind: null, manualStartLikely: true } },
    endpoints: {
      upgrade: () => {
        upgradeCalls += 1
        return { ok: true, value: { result: 'upgraded', profile: 'web', previous: '0.9.0', installed: '0.10.0', requiresManualRestart: true } }
      },
      web: () => {
        webRestarts += 1
        return { ok: true, value: { message: 'exiting', instanceId: 'old-instance' } }
      },
    },
  }), { initialStorage: legacyOverviewStorage() })

  await renderer.load()
  for (const ms of [600, 1000]) await renderer.advanceTimer(ms)
  // 版本卡不再显示运行环境行（用户复核口径）；升级前仍需确认后果。
  assert.doesNotMatch(renderer.text('settings.section'), /运行环境：/)
  await renderer.findButton('升级插件').props.onClick()
  await renderer.flush()
  assert.equal(upgradeCalls, 0, 'first click only opens the consequence confirmation')
  assert.match(renderer.text('settings.section'), /升级前请确认/)
  await renderer.findButton('仍要升级').props.onClick()
  await renderer.flush()
  assert.equal(upgradeCalls, 1)
  assert.match(renderer.text('settings.section'), /升级完成，需要手动重启/)
  assert.match(renderer.text('settings.section'), /重新启动 dsh/)
  assert.equal(renderer.pendingTimerDelays().filter((delay) => delay !== 10000).length, 0, 'no recovery polling while the process keeps running')

  // 重启标签：确认流程展示同源警告；发出后等待文案换成手动拉起说明。
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('重启').props.onClick()
  await renderer.flush()
  renderer.findByTestId('restart-manual-warn')
  await renderer.findButton('重启 dsh web').props.onClick()
  await renderer.flush()
  await renderer.findButton('确认重启').props.onClick()
  await renderer.flush()
  assert.equal(webRestarts, 1)
  assert.match(renderer.text('settings.section'), /服务不会自动拉起/)
})

// 桌面端（DSH Desktop，Electron）：宿主由应用托管，升级必须走应用自带的插件管理页，
// 重启也不会自己回来（宿主端点不 exit(42)，返回 requiresManualRestart）。
const DESKTOP_RUNTIME = { platform: 'darwin', supervisorKind: null, manualStartLikely: false, electronShell: true }

// 官方插件管理器在 main 槽位上的 plugins 面板：inject 面暴露 openUpdate / ensureVersions 与状态存储。
function officialManagerHarness(list) {
  const calls = { openBundle: [], ensure: [], check: [], openUpdate: [] }
  let snapshot = { versions: {} }
  const listeners = new Set()
  const publish = (packageName, check) => {
    snapshot = { versions: { ...snapshot.versions, [packageName]: check } }
    for (const listener of listeners) listener()
  }
  const face = {
    ensureVersions: (name) => { calls.ensure.push(name); if (!snapshot.versions[name]) publish(name, { phase: 'checking' }) },
    checkVersions: (name) => { calls.check.push(name); publish(name, { phase: 'checking' }) },
    openUpdate: (...args) => calls.openUpdate.push(args),
    pluginManager: { getSnapshot: () => snapshot, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) } },
  }
  return {
    calls,
    settle: () => { if (list) publish('@gehennawu/dsh-service', { phase: 'done', list, checkedAt: 1 }) },
    services: { pluginNavigation: { openBundle: (name) => calls.openBundle.push(name) } },
    slotEntries: { main: [{ options: { key: 'plugins' }, module: '@deepseek-ai/dsh-client-ui-plugin-manager', inject: () => face }] },
  }
}

test('desktop upgrade opens the official update dialog once the version list is ready and never calls the CLI RPC', async () => {
  let upgradeCalls = 0
  const harness = officialManagerHarness({ status: 'listed', installed: '0.9.0', registry: 'npm', versions: [
    { version: '0.11.0-rc.1', bundle: true, prerelease: true },
    { version: '0.10.0', bundle: true },
  ] })
  const renderer = createRenderer(stubPanelRpc({
    version: { runtimeEnv: DESKTOP_RUNTIME },
    endpoints: { upgrade: () => { upgradeCalls += 1; return { ok: false, error: 'desktop-managed-upgrade' } } },
  }), { services: harness.services, slotEntries: harness.slotEntries })
  await renderer.load()
  const button = renderer.findButton('升级插件')
  assert.equal(button.props.disabled, false, '有官方更新面时按钮可点')
  assert.equal(renderer.hasTest('upgrade-desktop-note'), false, '不再显示手动指引')
  assert.doesNotMatch(renderer.text('settings.section'), /请在桌面端的插件管理页/)

  const opening = button.props.onClick()
  await renderer.flush()
  assert.deepEqual(harness.calls.openBundle, ['@gehennawu/dsh-service'], '先把官方详情页切到前台（确认窗口挂在该页内）')
  assert.deepEqual(harness.calls.ensure, ['@gehennawu/dsh-service'])
  assert.equal(renderer.findButton('正在打开更新…').props.disabled, true, '等待版本检查期间禁止重复点击')
  assert.deepEqual(harness.calls.openUpdate, [], '版本列表就绪前不弹窗')

  harness.settle()
  await opening
  await renderer.flush()
  assert.deepEqual(harness.calls.openUpdate, [['@gehennawu/dsh-service', '0.10.0']], '按官方口径跳过预发布版本')
  assert.equal(harness.calls.check.length, 0, '列表已列出且目标更新时不重复检查')
  assert.equal(renderer.findButton('升级插件').props.disabled, false)
  assert.equal(upgradeCalls, 0, '桌面端不触发命令行升级')
})

test('desktop upgrade rechecks a stale or refused list once, then leaves the official page to explain', async () => {
  for (const first of [{ status: 'refused', problem: 'unknown', reason: 'offline', attempts: [] }, { status: 'listed', installed: '0.10.0', registry: 'npm', versions: [{ version: '0.10.0', bundle: true }] }]) {
    const harness = officialManagerHarness(first)
    const renderer = createRenderer(stubPanelRpc({ version: { runtimeEnv: DESKTOP_RUNTIME } }), { services: harness.services, slotEntries: harness.slotEntries })
    await renderer.load()
    const opening = renderer.findButton('升级插件').props.onClick()
    await renderer.flush()
    await renderer.flush()
    harness.settle()
    await renderer.flush()
    assert.deepEqual(harness.calls.check, ['@gehennawu/dsh-service'], `${first.status}: 重新检查一次`)
    harness.settle()
    await opening
    assert.deepEqual(harness.calls.openUpdate, [], '没有比已装更新的目标就不弹窗')
    assert.deepEqual(harness.calls.openBundle, ['@gehennawu/dsh-service'], '停在官方详情页')
  }
})

test('desktop upgrade falls back to opening the official plugin page, and to the guide when neither exists', async () => {
  let opened = []
  const navigate = createRenderer(stubPanelRpc({ version: { runtimeEnv: DESKTOP_RUNTIME } }), { services: { pluginNavigation: { openBundle: (name) => opened.push(name) } } })
  await navigate.load()
  const button = navigate.findButton('升级插件')
  assert.equal(button.props.disabled, false)
  assert.equal(navigate.hasTest('upgrade-desktop-note'), false)
  await button.props.onClick()
  await navigate.flush()
  assert.deepEqual(opened, ['@gehennawu/dsh-service'])

  let upgradeCalls = 0
  const guide = createRenderer(stubPanelRpc({
    version: { runtimeEnv: DESKTOP_RUNTIME },
    endpoints: { upgrade: () => { upgradeCalls += 1; return { ok: false, error: 'desktop-managed-upgrade' } } },
  }))
  await guide.load()
  const greyed = guide.findButton('升级插件')
  assert.equal(greyed.props.disabled, true, '没有官方入口时置灰，而不是让用户点了才吃错误码')
  assert.equal(guide.hasTest('upgrade-desktop-note'), true)
  assert.match(guide.text('settings.section'), /请在桌面端的插件管理页更新本插件/)
  await greyed.props.onClick()
  await guide.flush()
  assert.equal(upgradeCalls, 0, '置灰态不触发命令行升级')
})

test('desktop restart is a read-only guidance card in both locales and makes no restart or activity calls', async () => {
  let webRestarts = 0
  let activityChecks = 0
  const baseRpc = stubPanelRpc({
    version: { runtimeEnv: { platform: 'win32', supervisorKind: null, manualStartLikely: false, electronShell: true } },
    endpoints: {
      web: () => {
        webRestarts += 1
        return { ok: true, value: { instanceId: 'old-instance', requiresManualRestart: true } }
      },
    },
  })
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'activity') activityChecks += 1
    return baseRpc(channel, endpoint)
  })

  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('重启').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('restart-card'), true)
  assert.equal(renderer.hasTest('restart-desktop-guidance'), true)
  assert.match(renderer.text('settings.section'), /重启桌面应用/)
  assert.match(renderer.text('settings.section'), /请从桌面应用的托盘或菜单退出 DSH，然后重新打开应用/)
  assert.match(renderer.text('settings.section'), /仅提供重启说明，不会发送重启指令或关闭应用/)
  assert.equal(renderer.hasTest('restart-region'), false, '桌面端没有重启操作区')
  assert.equal(renderer.hasTest('restart-desktop-warn'), false, '不再显示会让人以为能点重启的确认警告')
  assert.equal(renderer.hasTest('restart-manual-warn'), false, '桌面端不是「疑似终端手动启动」')
  assert.doesNotMatch(renderer.text('settings.section'), /重启 dsh web|确认重启|仍要重启/)
  assert.equal(webRestarts, 0, '桌面端只读卡片不触发重启请求')
  assert.equal(activityChecks, 0, '桌面端只读卡片不触发活动检查')

  renderer.setLocale('en')
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /Restart the desktop app/)
  assert.match(renderer.text('settings.section'), /Quit DSH from the desktop app's tray or menu, then open the app again/)
  assert.match(renderer.text('settings.section'), /does not send a restart request or close the app/)
})

// 已装好待重启（installedVersion 领先运行版本）是宿主事实而不是点击残留：重挂载/刷新页面后
// 依然收起升级按钮并改示「已安装 X，重启后生效」（用户报「以为没升级成功」，2026-09-12）。
const installedAheadRpc = ({ installed = '1.5.2', running = '1.5.1', manual = true } = {}) => async (channel, endpoint) => {
  assert.equal(channel, '/dsh-service')
  if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: running, installedVersion: installed, instanceId: 'old-instance', runtimeEnv: { platform: 'win32', supervisorKind: manual ? null : 'pm2', manualStartLikely: manual } } }
  if (endpoint === 'check-update') return { ok: true, value: {
    dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', tags: { latest: '0.1.0-rc.7', next: null }, upToDate: true, status: 'available', url: 'https://github.com/deepseek-ai/DeepSeek-Harness/releases' },
    plugin: { current: running, installed, latest: '1.5.2', tags: { latest: '1.5.2', next: null }, upToDate: installed === '1.5.2', status: 'available', url: 'https://github.com/gehennawu/dsh-service/releases' },
  } }
  if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
  if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b1' }], totalBytes: 1024 } }
  if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
  if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
  throw new Error(`unexpected endpoint ${endpoint}`)
}

test('an installed-but-not-restarted upgrade hides the upgrade button on a fresh mount', async () => {
  const renderer = createRenderer(installedAheadRpc())
  await renderer.load()
  assert.match(renderer.text('settings.section'), /已安装 1\.5\.2，重启后生效/)
  assert.doesNotMatch(renderer.text('settings.section'), /升级插件/)
  assert.equal(renderer.hasTest('upgrade-manual-pending'), true, 'manual environment keeps the hand-restart guidance')
  assert.equal(renderer.hasTest('overview-review-restart'), true)
  assert.doesNotMatch(renderer.text(), /检测到新版本可用/)
})

test('after the process finally restarts the card returns to the ordinary up-to-date state', async () => {
  const renderer = createRenderer(installedAheadRpc({ running: '1.5.2', installed: '1.5.2' }))
  await renderer.load()
  assert.match(renderer.text('settings.section'), /已是最新版本/)
  assert.doesNotMatch(renderer.text('settings.section'), /重启后生效/)
  assert.doesNotMatch(renderer.text('settings.section'), /升级插件/)
  assert.equal(renderer.hasTest('upgrade-manual-pending'), false)
})

test('a managed environment with a pending restart drops the button without the manual guidance', async () => {
  const renderer = createRenderer(installedAheadRpc({ manual: false }))
  await renderer.load()
  assert.match(renderer.text('settings.section'), /已安装 1\.5\.2，重启后生效/)
  assert.doesNotMatch(renderer.text('settings.section'), /升级插件/)
  assert.equal(renderer.hasTest('upgrade-manual-pending'), false, 'recovery polling owns the managed case')
})

test('a legacy host without an installed version keeps the upgrade button and the old flow', async () => {
  const renderer = createRenderer(stubPanelRpc({ version: { pluginVersion: '1.5.1' } }))
  await renderer.load()
  assert.match(renderer.text('settings.section'), /有新版本：0\.10\.0/)
  await renderer.findButton('升级插件')
})

test('an upgrade that lands without a restart switches the card to the restart-pending state', async () => {
  let installed = '1.5.1'
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '1.5.1', installedVersion: installed, instanceId: 'old-instance', runtimeEnv: { platform: 'win32', supervisorKind: null, manualStartLikely: true } } }
    if (endpoint === 'check-update') {
      const landed = installed !== '1.5.1'
      return { ok: true, value: {
        dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', tags: { latest: '0.1.0-rc.7', next: null }, upToDate: true, status: 'available', url: 'https://github.com/deepseek-ai/DeepSeek-Harness/releases' },
        plugin: { current: '1.5.1', installed, latest: '1.5.2', tags: { latest: '1.5.2', next: null }, upToDate: landed, status: 'available', url: 'https://github.com/gehennawu/dsh-service/releases' },
      } }
    }
    if (endpoint === 'upgrade') {
      installed = '1.5.2'
      return { ok: true, value: { result: 'upgraded', profile: 'web', previous: '1.5.1', installed: '1.5.2', requiresManualRestart: true } }
    }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b1' }], totalBytes: 1024 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { initialStorage: legacyOverviewStorage() })

  await renderer.load()
  for (const ms of [600, 1000]) await renderer.advanceTimer(ms)
  assert.match(renderer.text('settings.section'), /有新版本：1\.5\.2/)
  await renderer.findButton('升级插件').props.onClick()
  await renderer.flush()
  await renderer.findButton('仍要升级').props.onClick()
  await renderer.flush()
  // 升级落地后凭刷新到的 installedVersion 立刻切换：按钮消失、状态改示重启后生效、指引同现。
  assert.doesNotMatch(renderer.text('settings.section'), /升级插件/)
  assert.match(renderer.text('settings.section'), /已安装 1\.5\.2，重启后生效/)
  assert.equal(renderer.hasTest('upgrade-manual-pending'), true)
  assert.equal(renderer.pendingTimerDelays().filter((delay) => delay !== 10000).length, 0, 'no recovery polling while the process keeps running')
})

test('managed environment upgrades immediately, keeps recovery polling, and labels the supervisor', async () => {
  let upgradeCalls = 0
  const renderer = createRenderer(stubPanelRpc({
    version: { runtimeEnv: { platform: 'linux', supervisorKind: 'pm2', manualStartLikely: false } },
    endpoints: {
      upgrade: () => {
        upgradeCalls += 1
        return { ok: true, value: { result: 'upgraded', profile: 'web', previous: '0.9.0', installed: '0.10.0' } }
      },
    },
  }))

  await renderer.load()
  await renderer.findButton('升级插件').props.onClick()
  await renderer.flush()
  assert.equal(upgradeCalls, 1, 'no confirmation gate when a process manager is detected')
  assert.doesNotMatch(renderer.text('settings.section'), /需要手动重启/)
  assert.ok(renderer.pendingTimerDelays().some((delay) => delay !== 10000), 'recovery polling is armed as before')
})

test('version responses without the runtime env field keep the legacy upgrade behavior', async () => {
  let upgradeCalls = 0
  const renderer = createRenderer(stubPanelRpc({
    endpoints: {
      upgrade: () => {
        upgradeCalls += 1
        return { ok: true, value: { result: 'upgraded', profile: 'web', previous: '0.9.0', installed: '0.10.0' } }
      },
    },
  }))

  await renderer.load()
  assert.doesNotMatch(renderer.text('settings.section'), /运行环境：/, 'no runtime env line for old hosts')
  await renderer.findButton('升级插件').props.onClick()
  await renderer.flush()
  assert.equal(upgradeCalls, 1, 'legacy hosts skip the confirmation gate entirely')
})

test('same-tick double invocation of the upgrade button issues a single upgrade RPC', async () => {
  let upgradeCalls = 0
  const renderer = createRenderer(stubPanelRpc({
    endpoints: {
      upgrade: () => {
        upgradeCalls += 1
        return { ok: true, value: { result: 'upgraded', profile: 'web', previous: '0.9.0', installed: '0.10.0', requiresManualRestart: true } }
      },
    },
  }))

  await renderer.load()
  const click = renderer.findButton('升级插件').props.onClick
  click()
  click()
  await renderer.flush()
  assert.equal(upgradeCalls, 1, 'module-level in-flight flag blocks same-tick re-entry that closure state cannot')
})

test('upgrade click before the version snapshot lands still waits for it and shows the confirmation', async () => {
  let upgradeCalls = 0
  let resolveVersion
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return new Promise((resolve) => { resolveVersion = resolve })
    if (endpoint === 'check-update') return { ok: true, value: {
      dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', tags: { latest: '0.1.0-rc.7', next: null }, upToDate: true, status: 'available', url: 'https://github.com/deepseek-ai/DeepSeek-Harness/releases' },
      plugin: { current: '0.9.0', latest: '0.10.0', tags: { latest: '0.10.0', next: null }, upToDate: false, status: 'available', url: 'https://github.com/gehennawu/dsh-service/releases' },
    } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'upgrade') {
      upgradeCalls += 1
      return { ok: true, value: { result: 'upgraded', profile: 'web', previous: '0.9.0', installed: '0.10.0', requiresManualRestart: true } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  // check-update 已返回、version 仍挂起：按钮可点，但处理器必须等共享快照落地再判环境。
  const pending = renderer.findButton('升级插件').props.onClick()
  await renderer.flush()
  assert.equal(upgradeCalls, 0, 'no upgrade RPC while the environment is still unknown')
  resolveVersion({ ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance', runtimeEnv: { platform: 'win32', supervisorKind: null, manualStartLikely: true } } })
  await pending
  await renderer.flush()
  assert.equal(upgradeCalls, 0, 'the manual confirmation gate is applied once the environment resolves')
  assert.match(renderer.text('settings.section'), /升级前请确认/)
})

test('malformed runtime env shapes degrade to legacy behavior', async () => {
  // 形状不对（manualStartLikely 非布尔）→ 视同旧宿主：不设确认门，直接按现状行为升级。
  let upgradeCalls = 0
  const malformed = createRenderer(stubPanelRpc({
    version: { runtimeEnv: { platform: 'win32', supervisorKind: null, manualStartLikely: 'true' } },
    endpoints: {
      upgrade: () => {
        upgradeCalls += 1
        return { ok: true, value: { result: 'upgraded', profile: 'web', previous: '0.9.0', installed: '0.10.0', requiresManualRestart: true } }
      },
    },
  }))
  await malformed.load()
  await malformed.findButton('升级插件').props.onClick()
  await malformed.flush()
  assert.equal(upgradeCalls, 1, 'gate never arms on an untrusted shape')
})

test('overview shows platform and node version metrics and diagnostics renders the runtime-env and node checks', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance', runtimeEnv: { platform: 'win32', supervisorKind: null, manualStartLikely: true } } }
    if (endpoint === 'check-update') return { ok: false, error: 'unavailable' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, platform: 'win32', arch: 'x64', nodeVersion: 'v20.11.0', liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'warning', checkedAt: Date.now(), checks: [
      { id: 'runtime-env', status: 'warning', detail: 'manual', advisory: true },
      { id: 'node-version', status: 'warning', detail: 'v20.11.0:22' },
    ] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  // 运行环境标题旁显示平台与 Node 版本（win32 映射为 Windows）。
  assert.equal(renderer.findByTestId('overview-env-platform').children[0].props['data-runtime-icon'], 'win32')
  assert.match(renderer.text('settings.section'), /平台/)
  assert.match(renderer.text('settings.section'), /Windows · x64/)
  assert.match(renderer.text('settings.section'), /Node 版本/)
  assert.match(renderer.text('settings.section'), /v20\.11\.0/)
  assert.match(renderer.text('settings.section'), /资源监控/)

  // 健康诊断：两个新检查项的可读化文案；node-version 警告（非 advisory）点亮诊断子标签 ⚠
  // 并聚合进维护主标签 ⚠；runtime-env 是 advisory，只做行内呈现不点 ⚠。
  await openHealthPage(renderer)
  assert.match(renderer.text('settings.section'), /运行环境.*疑似终端手动启动，重启后不会自动拉起/)
  assert.match(renderer.text('settings.section'), /Node 运行时.*v20\.11\.0 低于插件要求的 22\.x/)
  assert.equal(renderer.hasTest('tab-dot-diagnostics'), true)
  assert.equal(renderer.hasTest('tab-dot-maintenance'), true)
})

test('diagnostics renders a recognized supervisor and a satisfied node version as ok', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance', runtimeEnv: { platform: 'linux', supervisorKind: 'docker', manualStartLikely: false } } }
    if (endpoint === 'check-update') return { ok: false, error: 'unavailable' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, platform: 'linux', arch: 'arm64', nodeVersion: 'v22.14.0', liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [
      { id: 'runtime-env', status: 'ok', detail: 'docker' },
      { id: 'node-version', status: 'ok', detail: 'v22.14.0:22' },
    ] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  assert.match(renderer.text('settings.section'), /Linux · arm64/)
  await openHealthPage(renderer)
  assert.match(renderer.text('settings.section'), /运行环境.*由Docker 容器管理，重启后会自动拉起/)
  assert.match(renderer.text('settings.section'), /Node 运行时.*v22\.14\.0，满足 ≥22 要求/)
  assert.equal(renderer.hasTest('tab-dot-health'), false)
})

test('a failing usage index shows a readable diagnostics row as info and does not enter overview attention items', async () => {
  const updatedAt = Date.UTC(2026, 0, 2, 3, 4)
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'unavailable' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, platform: 'linux', arch: 'x64', nodeVersion: 'v22.14.0', liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    // 诊断时间固定，但备份保持新鲜，避免混入独立的备份提醒。
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b', sizeBytes: 1, createdAt: new Date().toISOString() }], totalBytes: 1 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [
      { id: 'usage-index', status: 'info', detail: `2:7:${updatedAt}` },
    ] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted' })

  await renderer.load()
  // 诊断数据只在进入诊断页时拉取（既有行为），故概览的检查项派生项也要先访问过一次诊断页。
  assert.equal(renderer.hasTest('overview-actionables'), false)
  await openHealthPage(renderer)
  assert.match(renderer.text('settings.section'), /使用统计索引.*2 个会话未能索引（统计少算），已索引 7 个，更新于 2026-01-02 03:04/)
  assert.equal(renderer.hasTest('health-check-usage-index'), true)
  assert.equal(renderer.hasTest('tab-dot-diagnostics'), false)

  // 回到概览：索引部分失败是提示（info），不进概览可行动项。
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-actionables'), false)
})

test('a healthy usage index renders as ok and never enters overview attention items', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'unavailable' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, platform: 'linux', arch: 'x64', nodeVersion: 'v22.14.0', liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b', sizeBytes: 1, createdAt: new Date().toISOString() }], totalBytes: 1 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [
      { id: 'usage-index', status: 'ok', detail: `0:3:${Date.UTC(2026, 5, 6, 7, 8)}` },
    ] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'granted' })

  await renderer.load()
  assert.equal(renderer.hasTest('overview-actionables'), false, 'a healthy usage index must not create overview attention items')
  await openHealthPage(renderer)
  assert.match(renderer.text('settings.section'), /使用统计索引.*已索引 3 个会话，更新于 2026-06-06 07:08/)
})

test('the notification-permission row is client-owned: appended after host checks, warning when denied, and invisible to overview alerts', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'unavailable' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, platform: 'linux', arch: 'x64', nodeVersion: 'v22.14.0', liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b', sizeBytes: 1, createdAt: new Date().toISOString() }], totalBytes: 1 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [
      { id: 'session-storage', status: 'ok', detail: '1' },
    ] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'denied' })

  await renderer.load()
  // 被拒的浏览器通知不会响，但那是浏览器侧事实、不是宿主故障：不进概览可行动项、不点 ⚠。
  assert.equal(renderer.hasTest('overview-actionables'), false, 'notification permission must not create overview attention items')
  assert.equal(renderer.hasTest('tab-dot-diagnostics'), false)
  await openHealthPage(renderer)
  const text = renderer.text('settings.section')
  // 追加在宿主检查项之后：会话存储行在前，通知权限行在后。
  assert.ok(text.indexOf('会话存储') < text.indexOf('通知权限'), 'the client-owned row follows the host checks')
  assert.match(text, /通知权限.*浏览器已拒绝系统通知，需在浏览器站点设置里恢复/)
  // 宿主 checks 仍是纯粹的宿主报告：客户端不往里伪造条目。
  assert.equal(renderer.hasTest('health-check-notification-permission'), true)

  // 尚未询问（default）同样是「通知不会响」的 warning。
  const undecided = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'unavailable' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, platform: 'linux', arch: 'x64', nodeVersion: 'v22.14.0', liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b', sizeBytes: 1, createdAt: new Date().toISOString() }], totalBytes: 1 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [{ id: 'session-storage', status: 'ok', detail: '1' }] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { notificationPermission: 'default' })
  await undecided.load()
  await openHealthPage(undecided)
  assert.match(undecided.text('settings.section'), /通知权限.*浏览器尚未授权系统通知/)

  // 功能关闭时整行不渲染（不给关掉通知的用户留无意义的行）。
  await renderer.setFeature('taskNotifications', false)
  assert.equal(renderer.hasTest('health-check-notification-permission'), false)
})

test('the notification-permission row defers to the browser when system notifications are unsupported', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'unavailable' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, platform: 'linux', arch: 'x64', nodeVersion: 'v22.14.0', liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [{ id: 'b', sizeBytes: 1, createdAt: new Date().toISOString() }], totalBytes: 1 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [{ id: 'session-storage', status: 'ok', detail: '1' }] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  // notificationPermission 缺省 = 不注入 Notification（老浏览器/非安全上下文）。
  await renderer.load()
  await openHealthPage(renderer)
  assert.match(renderer.text('settings.section'), /通知权限.*当前浏览器不支持系统通知/)
})

test('a manual-launch runtime-env check renders yellow inline but raises no alerts', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance', runtimeEnv: { platform: 'win32', supervisorKind: null, manualStartLikely: true } } }
    if (endpoint === 'check-update') return { ok: false, error: 'unavailable' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, platform: 'win32', arch: 'x64', nodeVersion: 'v22.14.0', liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [
      { id: 'runtime-env', status: 'warning', detail: 'manual', advisory: true },
      { id: 'node-version', status: 'ok', detail: 'v22.14.0:22' },
    ] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await openHealthPage(renderer)
  // 黄色行内提示保留：检查文案照常展示；但不出现健康提醒横幅、服务控制提醒与任何 ⚠ 标志。
  assert.match(renderer.text('settings.section'), /运行环境.*疑似终端手动启动，重启后不会自动拉起/)
  assert.doesNotMatch(renderer.text('settings.section'), /健康提醒/)
  assert.doesNotMatch(renderer.text('settings.section'), /服务控制提醒/)
  assert.doesNotMatch(renderer.text('settings.section'), /⚠/)
})

test('an unknown runtime environment renders as informational without warning marks', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance', runtimeEnv: { platform: 'linux', supervisorKind: null, manualStartLikely: false } } }
    if (endpoint === 'check-update') return { ok: false, error: 'unavailable' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, platform: 'linux', arch: 'x64', nodeVersion: 'v22.14.0', liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [
      { id: 'runtime-env', status: 'info', detail: 'unknown' },
      { id: 'node-version', status: 'ok', detail: 'v22.14.0:22' },
    ] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await openHealthPage(renderer)
  // info 检查项：可读文案照常展示补救提示，但不产生健康提醒横幅、不点亮标签 ⚠。
  assert.match(renderer.text('settings.section'), /运行环境.*未检测到进程管理器，无法确认重启后是否自动拉起/)
  assert.match(renderer.text('settings.section'), /DSH_SERVICE_RUNTIME_ENV=managed/)
  assert.doesNotMatch(renderer.text('settings.section'), /健康提醒/)
  assert.equal(renderer.hasTest('tab-dot-health'), false)
})

test('a desktop runtime-env check reports the Electron shell as managed, not unknown', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance', runtimeEnv: { platform: 'win32', supervisorKind: null, manualStartLikely: false, electronShell: true } } }
    if (endpoint === 'check-update') return { ok: false, error: 'unavailable' }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, platform: 'win32', arch: 'x64', nodeVersion: 'v22.14.0', liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [
      { id: 'runtime-env', status: 'ok', detail: 'desktop' },
      { id: 'node-version', status: 'ok', detail: 'v22.14.0:22' },
    ] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await openHealthPage(renderer)
  // 桌面端是明确的 ok 事实：既不落 unknown 的含糊提示，也不误报成手动启动。
  assert.match(renderer.text('settings.section'), /运行环境.*由桌面端托管（Electron）/)
  assert.doesNotMatch(renderer.text('settings.section'), /未检测到进程管理器/)
  assert.doesNotMatch(renderer.text('settings.section'), /疑似终端手动启动/)
  assert.doesNotMatch(renderer.text('settings.section'), /健康提醒/)
})
