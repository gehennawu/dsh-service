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

// ─── v0.27 子代理模型路由 ────────────────────────────────────────────────────

// v1.11 起子代理路由是「模型配置」页的子页（维护页不再有重复入口）。
// 导航统一走 模型配置 → 子代理路由；各用例的断言保持原样，只换入口。
async function openSubagentPage(renderer) {
  renderer.findButton('模型配置').props.onClick()
  await renderer.flush()
  renderer.findButton('子代理路由').props.onClick()
  await renderer.flush()
  await renderer.flush()
}

function createSubagentRenderer(options = {}) {
  const state = {
    route: options.route ?? { available: true, mode: 'inherit' },
    models: options.models ?? [
      { provider: 'deepseek-official', providerName: 'DeepSeek', id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' },
      { provider: 'deepseek-official', providerName: 'DeepSeek', id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
      { provider: 'cpa', providerName: 'CPA', id: 'gpt-5.6-sol', name: 'GPT 5.6 Sol' },
    ],
    // 预设清单（v2.0.9）：缺省 = 旧宿主形态（presetSupported:false、空清单），payload 不带 preset 键。
    presets: options.presets,
    saves: [],
  }
  const renderer = createRenderer(async (channel, endpoint, payload = {}) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'subagent-route') {
      if (options.loadError) return { ok: false, error: options.loadError }
      // beforeRoute：可选的挂起钩子，用来观察「宿主尚未响应」时的首帧渲染。
      if (typeof options.beforeRoute === 'function') await options.beforeRoute()
      const presetSupported = state.presets !== undefined
      return { ok: true, value: { ...state.route, presetSupported, ...(presetSupported ? { presets: state.presets } : {}), models: state.models, current: { provider: 'cpa', model: 'gpt-5.6-sol' } } }
    }
    if (endpoint === 'subagent-route-save') {
      state.saves.push(payload)
      if (options.saveError) return { ok: false, error: options.saveError }
      // 镜像宿主 v1.4.12 草稿保留语义：切换模式不销毁 provider/model/reasoningEffort；
      // 回退列表 custom/follow 全量提交（缺省 = 清空），inherit 无编辑器 = 保留。
      const prior = state.route
      const draft = payload.mode === 'custom'
        ? { provider: payload.provider, model: payload.model, ...(payload.reasoningEffort !== undefined ? { reasoningEffort: payload.reasoningEffort } : {}) }
        : {
            ...(typeof prior.provider === 'string' ? { provider: prior.provider } : {}),
            ...(typeof prior.model === 'string' ? { model: prior.model } : {}),
            ...(typeof prior.reasoningEffort === 'string' ? { reasoningEffort: prior.reasoningEffort } : {}),
          }
      const savedFallbacks = payload.mode === 'inherit'
        ? (Array.isArray(prior.fallbacks) && prior.fallbacks.length > 0 ? { fallbacks: prior.fallbacks } : {})
        : (Array.isArray(payload.fallbacks) && payload.fallbacks.length > 0 ? { fallbacks: payload.fallbacks } : {})
      state.route = { available: true, mode: payload.mode, ...draft, ...savedFallbacks }
      // 镜像宿主预设语义：payload 携带 preset 键才写/清；空串 = 跟随父代（不落字段）。
      if (Object.prototype.hasOwnProperty.call(payload, 'preset')) {
        if (payload.preset === '') delete state.route.preset
        else state.route.preset = payload.preset
      }
      return { ok: true, ...state.route }
    }
    if (endpoint === 'version') return { ok: true, value: { current: '0.26.0', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'offline' }
    if (endpoint === 'permissions-plan') return { ok: false, error: 'disabled fixture' }
    if (endpoint === 'health') return { ok: true, value: { uptime: 0, rss: 0, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'activity') return { ok: true, value: { hasActive: false, items: [] } }
    if (endpoint === 'diagnostics') return { ok: true, value: { checks: [], status: 'ok' } }
    if (endpoint === 'quota') return { ok: true, value: { providers: [], serverTime: Date.now() } }
    if (endpoint === 'models3-snapshot') return { ok: true, value: { routes: [], removedRoutes: [] } }
    if (endpoint === 'web') return { ok: true, value: { instanceId: 'new-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { featureSettings: options.featureSettings, initialStorage: options.initialStorage })
  return { renderer, state }
}

test('subagent host policy warns only for plugin routing with a fixed host default', async () => {
  const { renderer, state } = createSubagentRenderer({ route: { available: true, mode: 'inherit', hostPolicy: { canChoose: false, defaultModel: 'demo/model' } } })
  await renderer.load()
  renderer.mount('settings.section')
  await openSubagentPage(renderer)
  const hint = () => nodeText(renderer.findByTestId('subagent-host-policy'))
  assert.match(hint(), /官方选模：已关闭.*demo\/model.*无需开启/)
  assert.equal(renderer.hasTest('subagent-host-conflict'), false)
  for (const mode of ['follow', 'custom']) {
    renderer.findByTestId('subagent-mode-' + mode).props.onClick()
    await renderer.flush()
    assert.match(hint(), /优先.*与父 Agent 相同/)
  }
  renderer.setLocale('en')
  await renderer.flush()
  assert.match(hint(), /Plugins → Official → Subagent.*This plugin .*takes priority.*Same as parent/)
  assert.deepEqual(state.saves, [])
})

test('subagent host policy distinguishes unknown settings from an unset default', async () => {
  for (const hostPolicy of [undefined, { canChoose: true, defaultModel: null }]) {
    const { renderer } = createSubagentRenderer({ route: { available: true, mode: 'follow', hostPolicy } })
    await renderer.load()
    renderer.mount('settings.section')
    await openSubagentPage(renderer)
    const hint = nodeText(renderer.findByTestId('subagent-host-policy'))
    assert.match(hint, /DSH 官方设置：插件 → 官方 → 子智能体.*本插件（当前页）无需开启官方的/)
    assert.equal(renderer.hasTest('subagent-host-conflict'), false)
    assert.equal(hint.includes('与父 Agent 相同'), !hostPolicy)
    assert.equal(hint.includes('官方未固定默认模型'), !!hostPolicy)
  }
})

test('subagent tab saves inherit/follow/custom through one button and retains custom selections', async () => {
  const { renderer, state } = createSubagentRenderer()
  await renderer.load()
  renderer.mount('settings.section')
  await openSubagentPage(renderer)

  assert.equal(renderer.hasTest('subagent-section'), true)
  assert.match(nodeText(renderer.findByTestId('subagent-sidebar')), /派发规则.*最近派发.*立即生效/)
  assert.equal(renderer.hasTest('subagent-primary'), false)
  assert.equal(renderer.findByTestId('subagent-mode-inherit').props['aria-pressed'], 'true')
  assert.match(renderer.findByTestId('subagent-mode-desc').children.join(''), /不注入任何路由/)

  // follow 保存：无需供应商/模型字段。
  renderer.findByTestId('subagent-mode-follow').props.onClick()
  await renderer.flush()
  assert.match(renderer.findByTestId('subagent-mode-desc').children.join(''), /当前实际使用的模型/)
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[0], { mode: 'follow' })
  assert.equal(renderer.hasTest('subagent-reset'), false)
  assert.equal(renderer.hasTest('subagent-saved'), true)

  // custom 默认选目录首项；切换 provider 后模型自动联动到该 provider 首项。
  renderer.findByTestId('subagent-mode-custom').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('subagent-saved'), false, 'changing the mode clears the previous save feedback')
  assert.match(nodeText(renderer.findByTestId('subagent-section')), /派发模式.*仅对未指定模型.*首选模型.*候选路由.*子代理会话模式/)
  assert.equal(renderer.findByTestId('subagent-provider').props.value, 'deepseek-official')
  assert.equal(renderer.findByTestId('subagent-model').props.value, 'deepseek-v4-flash')
  renderer.findByTestId('subagent-provider').props.onChange({ target: { value: 'cpa' } })
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-model').props.value, 'gpt-5.6-sol')
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[1], { mode: 'custom', provider: 'cpa', model: 'gpt-5.6-sol' })

  assert.equal(renderer.hasTest('subagent-reset'), false)
  renderer.findByTestId('subagent-mode-inherit').props.onClick()
  await renderer.flush()
  assert.equal(state.saves.length, 2)
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[2], { mode: 'inherit' })
  assert.equal(renderer.findByTestId('subagent-mode-inherit').props['aria-pressed'], 'true')
  // 切回「自定义」：草稿自动回填，无需重新选择（用户点名：切换模式不丢配置）。
  renderer.findByTestId('subagent-mode-custom').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-provider').props.value, 'cpa')
  assert.equal(renderer.findByTestId('subagent-model').props.value, 'gpt-5.6-sol')

  // v0.39：子代理的设置页左列入口已撤销——段内开关不复存在，也不再注册独立 section。
  assert.equal(renderer.hasTest('subagent-nav-switch'), false)
  assert.equal((renderer.registrations()['settings.section'] || []).some((entry) => entry.id === 'dsh-service-subagent'), false)
})

test('subagent tab exposes the independent agent preset select with host list, and keeps legacy hosts untouched', async () => {
  // 旧宿主形态（无预设清单）：选择器禁用 + 说明行，保存 payload 不携带 preset 键。
  const legacy = createSubagentRenderer()
  await legacy.renderer.load()
  legacy.renderer.mount('settings.section')
  await openSubagentPage(legacy.renderer)
  assert.equal(legacy.renderer.hasTest('subagent-preset-row'), true)
  assert.equal(legacy.renderer.findByTestId('subagent-preset').props.disabled, true)
  assert.match(legacy.renderer.findByTestId('subagent-preset-empty').children.join(''), /0\.2\.1-alpha\.3\+/)
  legacy.renderer.findByTestId('subagent-save').props.onClick()
  await legacy.renderer.flush()
  await legacy.renderer.flush()
  assert.equal(Object.prototype.hasOwnProperty.call(legacy.state.saves[0], 'preset'), false, '旧宿主 payload 不带 preset 键')

  // 新宿主形态：清单下发（broken 置灰）、默认跟随父代、保存携带 preset 并回读。
  const { renderer, state } = createSubagentRenderer({
    presets: [
      { id: 'researcher', name: 'Researcher' },
      { id: 'broken-one', broken: 'composition failed' },
      ...['chat', 'cordis', 'minimal', 'ptc', 'standard'].map(id => ({ id, hidden: id === 'minimal' })),
    ],
  })
  await renderer.load()
  renderer.mount('settings.section')
  await openSubagentPage(renderer)
  const select = renderer.findByTestId('subagent-preset')
  assert.equal(select.props.disabled, false)
  assert.equal(select.props.value, '')
  const options = select.children.filter((child) => child && child.type === 'option')
  assert.deepEqual(options.map((option) => option.props.value), ['', 'researcher', 'broken-one', 'chat', 'cordis', 'minimal', 'ptc', 'standard'])
  assert.deepEqual(options.map(option => option.children.join('')), [
    '跟随父 Agent（默认）', 'Researcher (researcher)', 'broken-one',
    '聊天模式 (chat)', '创造模式 (cordis)', '极简模式 (minimal)（新会话菜单隐藏）', '智能体模式 (ptc)', '传统模式 (standard)',
  ])
  assert.equal(options[2].props.disabled, true, 'broken 预设置灰不可选')
  assert.equal(renderer.hasTest('subagent-preset-empty'), false)

  select.props.onChange({ target: { value: 'researcher' } })
  await renderer.flush()
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[0], { mode: 'inherit', preset: 'researcher' })
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-preset').props.value, 'researcher', '保存后经 load 回读')

  // 清空（跟随父代）：空串提交，快照回读后字段消失。
  renderer.findByTestId('subagent-preset').props.onChange({ target: { value: '' } })
  await renderer.flush()
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[1], { mode: 'inherit', preset: '' })
  assert.equal(state.route.preset, undefined)
  renderer.setLocale('en')
  await renderer.flush()
  const english = renderer.findByTestId('subagent-preset')
  assert.equal(english.props['aria-label'], 'Subagent session mode')
  assert.equal(english.children[0].children.join(''), 'Inherit from parent (default)')
  assert.equal(english.children.at(-3).children.join(''), 'Minimal (minimal) (hidden in new sessions)')
  assert.equal(english.children.at(-1).children.join(''), 'Legacy mode (standard)')
  english.props.onChange({ target: { value: 'standard' } })
  await renderer.flush()
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  assert.deepEqual(state.saves[2], { mode: 'inherit', preset: 'standard' })
})

test('subagent tab restores the saved custom route after switching modes (draft retention)', async () => {
  // 场景：曾保存 custom(cpa/gpt-5.6-sol)，后切到 follow——快照仍携带草稿字段。
  const { renderer, state } = createSubagentRenderer({ route: { available: true, mode: 'follow', provider: 'cpa', model: 'gpt-5.6-sol' } })
  await renderer.load()
  renderer.mount('settings.section')
  await openSubagentPage(renderer)

  renderer.findByTestId('subagent-mode-custom').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-provider').props.value, 'cpa')
  assert.equal(renderer.findByTestId('subagent-model').props.value, 'gpt-5.6-sol')
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[0], { mode: 'custom', provider: 'cpa', model: 'gpt-5.6-sol' })
})

test('subagent tab preserves the reasoning effort across mode switches', async () => {
  const models = [
    { provider: 'deepseek-official', providerName: 'DeepSeek', id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } },
    { provider: 'deepseek-official', providerName: 'DeepSeek', id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
    { provider: 'cpa', providerName: 'CPA', id: 'gpt-5.6-sol', name: 'GPT 5.6 Sol' },
  ]
  // 场景：custom + 思考等级 high 已保存 → 切 follow 保存 → 切回 custom：等级原样恢复并可一键保存。
  const { renderer, state } = createSubagentRenderer({ models, route: { available: true, mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' } })
  await renderer.load()
  renderer.mount('settings.section')
  await openSubagentPage(renderer)
  assert.equal(renderer.findByTestId('subagent-reasoning-effort').props.value, 'high')

  renderer.findByTestId('subagent-mode-follow').props.onClick()
  await renderer.flush()
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[0], { mode: 'follow' })

  renderer.findByTestId('subagent-mode-custom').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-provider').props.value, 'deepseek-official')
  assert.equal(renderer.findByTestId('subagent-model').props.value, 'deepseek-v4-flash')
  assert.equal(renderer.findByTestId('subagent-reasoning-effort').props.value, 'high')
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[1], { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })
})

// v1.7.1：首帧秒开缓存——进入子代理页时先用上次成功快照画模式与草稿，宿主响应到达后再覆盖，
// 消除「先亮初始、再跳到自定义」的按钮/内容位移。
test('subagent first paint: cached route seeds the first frame so the mode does not jump after load', async () => {
  const cachedModels = [
    { provider: 'deepseek-official', providerName: 'DeepSeek', id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' },
    { provider: 'cpa', providerName: 'CPA', id: 'gpt-5.6-sol', name: 'GPT 5.6 Sol', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
  ]
  const cached = { mode: 'custom', provider: 'cpa', model: 'gpt-5.6-sol', reasoningEffort: 'high', fallbacks: [{ provider: 'cpa', model: 'gpt-5.6-sol' }], models: cachedModels, available: true }
  // 宿主端点挂起：模拟「响应尚未返回」的窗口，此时唯一能画出来的就是缓存。
  let release = () => {}
  const gate = new Promise((resolve) => { release = resolve })
  const pending = createSubagentRenderer({ route: { available: true, mode: 'custom', provider: 'cpa', model: 'gpt-5.6-sol', reasoningEffort: 'high' }, initialStorage: { 'dsh-service-subagent-route-cache': JSON.stringify(cached) }, beforeRoute: () => gate })
  await pending.renderer.load()
  pending.renderer.mount('settings.section')
  // 不等待 flush：进入子代理页后的第一帧就必须读缓存，而非等宿主响应（否则首帧先亮旧模式，出现「跳一下」窗口）。
  pending.renderer.findButton('模型配置').props.onClick()
  pending.renderer.findButton('子代理路由').props.onClick()
  // 首帧（宿主未响应）：模式已经是自定义，自定义区块与回退编辑器在位——不先画初始再跳。
  assert.equal(pending.renderer.findByTestId('subagent-mode-custom').props['aria-pressed'], 'true')
  assert.equal(pending.renderer.findByTestId('subagent-mode-inherit').props['aria-pressed'], 'false')
  assert.equal(pending.renderer.hasTest('subagent-custom'), true)
  assert.equal(pending.renderer.hasTest('subagent-fallback-block'), true)
  assert.equal(pending.renderer.findByTestId('subagent-provider').props.value, 'cpa')
  assert.equal(pending.renderer.findByTestId('subagent-model').props.value, 'gpt-5.6-sol')
  assert.equal(pending.renderer.findByTestId('subagent-reasoning-effort').props.value, 'high')
  // 首帧也不该出现「模型清单为空」这类只有真快照到达前会误报的告警。
  assert.equal(pending.renderer.hasTest('subagent-models-empty'), false)
  release()
  await pending.renderer.flush()
  await pending.renderer.flush()
  // 响应到达后仍是自定义（快照是权威事实源，缓存只作初值）。
  assert.equal(pending.renderer.findByTestId('subagent-mode-custom').props['aria-pressed'], 'true')

  // 无缓存：保持原行为，首帧落在默认「初始」。
  const cold = createSubagentRenderer()
  await cold.renderer.load()
  cold.renderer.mount('settings.section')
  await openSubagentPage(cold.renderer)
  assert.equal(cold.renderer.findByTestId('subagent-mode-inherit').props['aria-pressed'], 'true')
})

test('subagent route cache: written after a successful load/save and ignored when malformed', async () => {
  const { renderer, state } = createSubagentRenderer({ route: { available: true, mode: 'follow' } })
  await renderer.load()
  renderer.mount('settings.section')
  await openSubagentPage(renderer)
  // load 成功即落缓存（只含轻量路由字段，不含模型清单）。
  const written = JSON.parse(localStorage.getItem('dsh-service-subagent-route-cache'))
  assert.equal(written.mode, 'follow')
  assert.equal('models' in written, true, 'cache carries the catalog so the first frame can resolve provider/model names')
  assert.equal(written.models.length, 3)

  // 保存 custom 后 load 回填，缓存跟着更新到最新作者态（provider/model 按目录归一后的实际值）。
  renderer.findByTestId('subagent-mode-custom').props.onClick()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  const afterSave = JSON.parse(localStorage.getItem('dsh-service-subagent-route-cache'))
  assert.equal(afterSave.mode, 'custom')
  assert.equal(afterSave.provider, 'deepseek-official')
  assert.equal(afterSave.model, 'deepseek-v4-flash')
  assert.deepEqual(state.saves[0], { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash' })

  // 坏缓存（非法模式 / 非法 JSON / 缺模式）一律当没有：首帧回落默认「初始」，不炸渲染。
  for (const raw of ['{"mode":"bogus"}', 'not json', '{}', '{"mode":"custom","fallbacks":"nope"}']) {
    const broken = createSubagentRenderer({ initialStorage: { 'dsh-service-subagent-route-cache': raw } })
    await broken.renderer.load()
    broken.renderer.mount('settings.section')
    await openSubagentPage(broken.renderer)
    assert.equal(broken.renderer.findByTestId('subagent-mode-inherit').props['aria-pressed'], 'true', `bad cache ${raw} must be ignored`)
    assert.equal(broken.renderer.findByTestId('subagent-section') !== undefined, true)
  }
})

test('subagent fallback list: load/add/move/remove rows and save ordered fallbacks with follow and custom modes', async () => {
  const { renderer, state } = createSubagentRenderer()
  await renderer.load()
  renderer.mount('settings.section')
  await openSubagentPage(renderer)

  // inherit 无回退块；切到 follow 出现，初始为空提示。
  assert.equal(renderer.hasTest('subagent-fallback-block'), false)
  renderer.findByTestId('subagent-mode-follow').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('subagent-fallback-block'), true)
  assert.equal(renderer.hasTest('subagent-fallback-empty'), true)

  // 添加两条：默认取目录首项；第二条换供应商后模型联动。非排序模式下无箭头。
  renderer.findByTestId('subagent-fallback-add').props.onClick()
  await renderer.flush()
  renderer.findByTestId('subagent-fallback-add').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-fallback-provider-0').props.value, 'deepseek-official')
  assert.equal(renderer.hasTest('subagent-fallback-up-1'), false)
  renderer.findByTestId('subagent-fallback-provider-1').props.onChange({ target: { value: 'cpa' } })
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-fallback-model-1').props.value, 'gpt-5.6-sol')

  // 调整排序：开启后出现箭头（非文字按钮），▲ 上移第二条 → 顺序交换；再点完成退出。
  renderer.findByTestId('subagent-fallback-sort').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('subagent-fallback-up-1'), true)
  renderer.findByTestId('subagent-fallback-up-1').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-fallback-provider-0').props.value, 'cpa')
  renderer.findByTestId('subagent-fallback-sort').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('subagent-fallback-up-1'), false)
  // 移除第二条（deepseek）→ 只剩 cpa 一条。
  renderer.findByTestId('subagent-fallback-remove-1').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-fallback-provider-0').props.value, 'cpa')

  // 保存 follow 带回退列表。
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[0], { mode: 'follow', fallbacks: [{ provider: 'cpa', model: 'gpt-5.6-sol' }] })

  // custom 回落：回退列表由快照原样带回并随保存下发。
  renderer.findByTestId('subagent-mode-custom').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-provider').props.value, 'deepseek-official')
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[1], { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', fallbacks: [{ provider: 'cpa', model: 'gpt-5.6-sol' }] })
})

test('subagent fallback provider switch clears an incompatible reasoning effort (and keeps a compatible one)', async () => {
  const models = [
    { provider: 'alpha', providerName: 'Alpha', id: 'a1', name: 'A1', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
    { provider: 'beta', providerName: 'Beta', id: 'b1', name: 'B1' },
    { provider: 'gamma', providerName: 'Gamma', id: 'g1', name: 'G1', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
  ]
  const { renderer, state } = createSubagentRenderer({
    models,
    route: { available: true, mode: 'follow', fallbacks: [{ provider: 'alpha', model: 'a1', reasoningEffort: 'high' }] },
  })
  await renderer.load()
  renderer.mount('settings.section')
  await openSubagentPage(renderer)
  assert.equal(renderer.findByTestId('subagent-fallback-effort-0').props.value, 'high')
  // 切到同样支持 high 的供应商：等级保留，合法草稿不丢。
  renderer.findByTestId('subagent-fallback-provider-0').props.onChange({ target: { value: 'gamma' } })
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-fallback-model-0').props.value, 'g1')
  assert.equal(renderer.findByTestId('subagent-fallback-effort-0').props.value, 'high')
  // 切到不支持该等级的供应商：模型联动到首项，旧等级必须清除，否则保存会被宿主 invalid-fallback-route 拒绝。
  renderer.findByTestId('subagent-fallback-provider-0').props.onChange({ target: { value: 'beta' } })
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-fallback-model-0').props.value, 'b1')
  assert.equal(renderer.hasTest('subagent-fallback-effort-0'), false)
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[0], { mode: 'follow', fallbacks: [{ provider: 'beta', model: 'b1' }] })
  assert.equal(Object.prototype.hasOwnProperty.call(state.saves[0].fallbacks[0], 'reasoningEffort'), false)
})

test('subagent initial fetch disables every route editor (including modes and sorting) until it resolves', async () => {
  const models = [
    { provider: 'alpha', providerName: 'Alpha', id: 'a1', name: 'A1', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
    { provider: 'beta', providerName: 'Beta', id: 'b1', name: 'B1' },
  ]
  const cached = {
    mode: 'custom', provider: 'alpha', model: 'a1', reasoningEffort: 'high',
    fallbacks: [{ provider: 'alpha', model: 'a1', reasoningEffort: 'high' }, { provider: 'beta', model: 'b1' }],
    models, available: true,
  }
  let release = () => {}
  const gate = new Promise((resolve) => { release = resolve })
  const pending = createSubagentRenderer({
    models,
    route: { available: true, mode: 'custom', provider: 'beta', model: 'b1', fallbacks: [{ provider: 'beta', model: 'b1' }, { provider: 'alpha', model: 'a1', reasoningEffort: 'high' }] },
    initialStorage: { 'dsh-service-subagent-route-cache': JSON.stringify(cached) },
    beforeRoute: () => gate,
  })
  await pending.renderer.load()
  pending.renderer.mount('settings.section')
  pending.renderer.findButton('模型配置').props.onClick()
  pending.renderer.findButton('子代理路由').props.onClick()
  await pending.renderer.flush()
  // 首帧来自缓存且宿主尚未响应：加载期间路由编辑控件全部禁用（含模式、排序与移除）。
  for (const id of ['subagent-mode-inherit', 'subagent-mode-follow', 'subagent-mode-custom', 'subagent-provider', 'subagent-model', 'subagent-reasoning-effort', 'subagent-fallback-provider-0', 'subagent-fallback-model-0', 'subagent-fallback-effort-0', 'subagent-fallback-provider-1', 'subagent-fallback-model-1', 'subagent-fallback-add', 'subagent-fallback-remove-0', 'subagent-fallback-sort']) {
    assert.equal(pending.renderer.findByTestId(id).props.disabled, true, `${id} must be disabled while loading`)
  }
  release()
  await pending.renderer.flush()
  await pending.renderer.flush()
  assert.equal(pending.renderer.findByTestId('subagent-provider').props.value, 'beta')
  assert.equal(pending.renderer.findByTestId('subagent-model').props.value, 'b1')
  assert.equal(pending.renderer.findByTestId('subagent-fallback-provider-0').props.value, 'beta')
  assert.equal(pending.renderer.findByTestId('subagent-fallback-provider-1').props.value, 'alpha')
  assert.equal(pending.renderer.findByTestId('subagent-mode-custom').props.disabled, false)
  assert.equal(pending.renderer.findByTestId('subagent-provider').props.disabled, false)
  assert.equal(pending.renderer.findByTestId('subagent-fallback-provider-0').props.disabled, false)
  assert.equal(pending.renderer.findByTestId('subagent-fallback-sort').props.disabled, false)
})

test('subagent recent failures: snapshot failures are summarized and only matching candidate rows are badged', async () => {
  const route = {
    available: true,
    mode: 'custom',
    provider: 'deepseek-official',
    model: 'deepseek-v4-flash',
    fallbacks: [
      { provider: 'cpa', model: 'gpt-5.6-sol' },
      { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
    ],
    recentFailures: [
      { provider: 'deepseek-official', model: 'deepseek-v4-flash', code: 'RATE_LIMIT', at: 1, remainingMs: 120000 },
      { provider: 'cpa', model: 'gpt-5.6-sol', code: 'SERVER', at: 2, remainingMs: 60000 },
    ],
  }
  const { renderer } = createSubagentRenderer({ route })
  await renderer.load()
  renderer.mount('settings.section')
  await openSubagentPage(renderer)
  // 顶部摘要按快照逐条渲染（0/1），不虚构第三条。
  assert.equal(renderer.hasTest('subagent-recent-failures'), true)
  assert.equal(renderer.hasTest('subagent-recent-failure-0'), true)
  assert.equal(renderer.hasTest('subagent-recent-failure-1'), true)
  assert.equal(renderer.hasTest('subagent-recent-failure-2'), false)
  // 只有命中 provider/model 的候选行带「临时跳过」徽标；未命中的候选不误标。
  assert.equal(renderer.hasTest('subagent-fallback-recent-failure-0'), true)
  assert.equal(renderer.hasTest('subagent-fallback-recent-failure-1'), false)
})

test('subagent tab is feature-gated and renders host errors/unavailable status in localized text', async () => {
  const disabled = createSubagentRenderer({ featureSettings: { subagentRoute: false } }).renderer
  await disabled.load()
  disabled.mount('settings.section')
  assert.doesNotMatch(disabled.text(disabled.findByTestId('service-tab-list')), /子代理/)
  assert.equal((disabled.registrations()['settings.section'] || []).some((entry) => entry.id === 'dsh-service-subagent'), false)

  const unavailable = createSubagentRenderer({ route: { available: false, mode: 'inherit' } }).renderer
  await unavailable.load()
  unavailable.mount('settings.section')
  await openSubagentPage(unavailable)
  assert.match(unavailable.findByTestId('subagent-unavailable').children.join(''), /subagents 服务缺席/)

  const failed = createSubagentRenderer({ saveError: 'invalid-model-route' }).renderer
  await failed.load()
  failed.mount('settings.section')
  await openSubagentPage(failed)
  failed.findByTestId('subagent-mode-custom').props.onClick()
  await failed.flush()
  await failed.flush()
  failed.findByTestId('subagent-save').props.onClick()
  await failed.flush()
  assert.match(failed.findByTestId('subagent-error').children.join(''), /不在宿主清单内/)
})

test('subagent reasoning effort: custom 显示选择器、选项只来自当前模型、空值默认、切换模型清空旧等级、inherit/follow 不显示', async () => {
  const reasoningModels = [
    { provider: 'deepseek-official', providerName: 'DeepSeek', id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High', description: 'More deliberate' }], defaultEffort: 'low' } },
    { provider: 'deepseek-official', providerName: 'DeepSeek', id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
    { provider: 'cpa', providerName: 'CPA', id: 'gpt-5.6-sol', name: 'GPT 5.6 Sol' },
  ]
  const { renderer, state } = createSubagentRenderer({ models: reasoningModels })
  await renderer.load()
  renderer.mount('settings.section')
  await openSubagentPage(renderer)

  // inherit 默认不显示 reasoning selector。
  assert.equal(renderer.hasTest('subagent-reasoning-effort'), false)
  // follow 也不显示。
  renderer.findByTestId('subagent-mode-follow').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('subagent-reasoning-effort'), false)

  // custom 显示选择器，选项来自当前模型的 reasoning.efforts。
  renderer.findByTestId('subagent-mode-custom').props.onClick()
  await renderer.flush()
  await renderer.flush()
  const select = renderer.findByTestId('subagent-reasoning-effort')
  assert.equal(select.props.disabled, false)
  assert.deepEqual(select.children.map((option) => option.props.value), ['', 'low', 'high'])
  assert.equal(select.children[0].children.join(''), '使用模型默认（不指定）')
  assert.equal(select.children[1].children.join(''), 'Low')
  assert.equal(select.children[2].children.join(''), 'High')
  assert.equal(select.children[2].props.title, 'More deliberate')

  // 默认空值 → payload 不含 reasoningEffort。
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[0], { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash' })

  // 选择非空等级 → payload 含 reasoningEffort。
  renderer.findByTestId('subagent-reasoning-effort').props.onChange({ target: { value: 'high' } })
  await renderer.flush()
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[1], { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })

  // 切换到没有可选等级的模型 → selector disabled + unavailable hint + 旧等级被清空。
  renderer.findByTestId('subagent-model').props.onChange({ target: { value: 'deepseek-v4-pro' } })
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('subagent-reasoning-effort').props.disabled, true)
  assert.equal(renderer.hasTest('subagent-reasoning-effort-unavailable'), true)
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(state.saves[2], { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-pro' })
})

test('subagent reasoning effort: invalid-reasoning-effort 显示正确中文/英文错误', async () => {
  const { renderer } = createSubagentRenderer({ saveError: 'invalid-reasoning-effort' })
  await renderer.load()
  renderer.mount('settings.section')
  await openSubagentPage(renderer)
  renderer.findByTestId('subagent-mode-custom').props.onClick()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('subagent-save').props.onClick()
  await renderer.flush()
  assert.match(renderer.findByTestId('subagent-error').children.join(''), /思考等级不受该模型支持/)
  renderer.setLocale('en')
  await renderer.flush()
  assert.match(renderer.findByTestId('subagent-error').children.join(''), /not supported by the selected model/)
})

test('plugins.bundle.config slot is registered for @gehennawu/dsh-service and renders on page view', async () => {
  const renderer = createRenderer(async () => ({ ok: true, value: {} }), {
    initiallyUnmounted: ['settings.section'],
    slotProps: {
      'plugins.bundle.config': { view: 'page' },
    },
  })
  await renderer.load()
  const entries = renderer.registrations()['plugins.bundle.config']
  assert.ok(entries.some((entry) => entry.key === '@gehennawu/dsh-service'), 'plugins.bundle.config registered for this package')
  renderer.mount('plugins.bundle.config')
  await renderer.flush()
  assert.match(renderer.text('plugins.bundle.config'), /服务控制（dsh-service）/, 'renders feature settings card on page view')

  // summary 视图时不渲染卡片本体（返回 null）
  const summaryRenderer = createRenderer(async () => ({ ok: true, value: {} }), {
    initiallyUnmounted: ['settings.section'],
    slotProps: {
      'plugins.bundle.config': { view: 'summary' },
    },
  })
  await summaryRenderer.load()
  summaryRenderer.mount('plugins.bundle.config')
  await summaryRenderer.flush()
  assert.equal(summaryRenderer.text('plugins.bundle.config'), '', 'renders null on summary view')
})

test('subagent line: route aggregation and line text assembly', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'subagent-dispatches') return { ok: true, value: { records: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  const utils = renderer.moduleExports().subagentLine
  assert.equal(typeof utils.aggregateSubagentRoutes, 'function')
  assert.equal(typeof utils.subagentRouteListText, 'function')
  // 聚合：按 provider/model/effort 去键、保持首个出现顺序、同名计数。
  const entries = utils.aggregateSubagentRoutes([
    { provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'xhigh', source: 'routed' },
    { provider: 'opencode-go', model: 'deepseek-v4-flash', reasoningEffort: 'max', source: 'routed' },
    { provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'xhigh', source: 'routed' },
    { provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'low', source: 'routed' },
    null,
    { provider: '', model: 'x' },
  ])
  assert.deepEqual(entries, [
    { provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'xhigh', count: 2 },
    { provider: 'opencode-go', model: 'deepseek-v4-flash', reasoningEffort: 'max', count: 1 },
    { provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'low', count: 1 },
  ])
  assert.equal(utils.aggregateSubagentRoutes(undefined).length, 0)
  assert.equal(utils.aggregateSubagentRoutes('nope').length, 0)
  // 行文本：effort 括号、×n 仅计数>1、条目间「 · 」。
  assert.equal(utils.subagentRouteListText(entries), 'cpa/gpt-5.6-luna (xhigh) ×2 · opencode-go/deepseek-v4-flash (max) · cpa/gpt-5.6-luna (low)')
  assert.equal(utils.subagentRouteListText([]), '')
  // 词典：zh/en 都有累计行词条；回合尾行移除后旧键（unknown/countOne/countMany）不得残留。
  const zh = renderer.dictionaries('dsh-service').zh
  const en = renderer.dictionaries('dsh-service').en
  assert.match(zh['subagent.dock.label'], /子代理：/)
  assert.match(en['subagent.dock.label'], /Subagents/)
  assert.equal('subagent.turnTail.label' in zh, false)
  assert.equal('subagent.turnTail.unknown' in zh, false)
  assert.equal('subagent.turnTail.countOne' in en, false)
  assert.ok(Object.keys(zh).every((key) => key in en), 'zh/en key sets must match')
})

test('subagent details: report dispatch evidence without guessing manual selection or host policy', async () => {
  const slot = 'conversation.composer.dock'
  const records = ['routed', 'explicit', 'inherited', 'default', undefined, 'other'].map((source, index) => ({
    childId: `child-${index}`, provider: 'same', model: 'same-model', status: 'completed', source,
  }))
  const renderer = createRenderer(async (_, endpoint) => endpoint === 'subagent-dispatches'
    ? { ok: true, value: { records } } : { ok: false }, { mountOnly: [slot] })
  await renderer.load()
  renderer.mount(slot)
  await renderer.flush()
  renderer.findByTestId('subagent-models-dock').props.onClick()
  await renderer.flush()
  const text = renderer.text(slot)
  assert.match(text, /child-0.*插件注入.*child-1.*上游已指定.*child-2.*推定继承父模型.*child-3.*推定使用默认模型.*child-4.*child-5/s)
  assert.doesNotMatch(text, /手选|固定默认|subagent\.dock\.source/)
  assert.doesNotMatch(text.slice(text.indexOf('child-4')), /插件注入|上游已指定|推定/)
  renderer.findByTestId('subagent-close').props.onClick()
})

test('subagent details: separate agents, shared provider quota, live refresh, terminal wait and close', async () => {
  const slot = 'conversation.composer.dock'
  const records = [
    { childId: 'a', name: 'alpha', provider: 'test', model: 'm', status: 'running', elapsedMs: 1000 },
    { childId: 'b', name: 'beta', provider: 'test', model: 'm', status: 'completed', elapsedMs: 65000, inputTokens: 11, outputTokens: 3, totalTokens: 14 },
  ]
  const queries = []
  const waits = []
  let revision = 'rev-1'
  const renderer = createRenderer(async (channel, endpoint, payload, signal) => {
    if (endpoint === 'subagent-dispatches') return { ok: true, value: { records, revision } }
    if (endpoint === 'subagent-dispatch-wait') {
      return new Promise((resolve) => {
        waits.push({ payload, signal, resolve })
        signal.addEventListener('abort', () => resolve({ ok: false, error: 'unavailable' }), { once: true })
      })
    }
    if (endpoint === 'quota') {
      queries.push(payload.providers)
      if (queries.length === 1) return { ok: true, value: { providers: [{ provider: 'test', adapted: true, refreshing: true }] } }
      return { ok: true, value: { providers: [{ provider: 'test', adapted: true, windows: [{ id: 'bal', label: 'Balance', text: '$18.50' }] }] } }
    }
    throw new Error(endpoint)
  }, { mountOnly: [slot] })
  await renderer.load()
  renderer.mount(slot)
  await renderer.flush()
  renderer.findByTestId('subagent-models-dock').props.onClick()
  await renderer.flush()
  assert.match(renderer.text(slot), /刷新中/)
  await renderer.advanceTimer(800)
  assert.match(renderer.text(slot), /alpha.*运行中.*beta.*已完成.*1:05.*14 tok.*11.*3.*\$18\.50/s)
  assert.equal(renderer.text(slot).split('$18.50').length, 2)
  assert.match(renderer.text(slot), /beta.*渠道共享额度.*test.*\$18\.50/s)
  assert.equal(queries.filter((items) => items.join() === 'test').length, 2)
  assert.ok(renderer.pendingTimerDelays().includes(2000))
  // 展开详情存在活动派发：保留 2 秒指标刷新。
  assert.equal(waits.length, 0)
  records[0] = { ...records[0], status: 'aborted', elapsedMs: 3300 }
  revision = 'rev-2'
  await renderer.advanceTimer(2000)
  assert.match(renderer.text(slot), /alpha.*已取消.*0:03/s)
  // 全部进入终态：停掉 2 秒表，改为等待新派发事件。
  assert.equal(renderer.pendingTimerDelays().includes(2000), false)
  assert.equal(waits.length, 1)
  assert.deepEqual(waits[0].payload, { parentId: 'session-1', revision: 'rev-2' })
  assert.equal(waits[0].signal.aborted, false)
  // 新派发唤醒等待：活动记录重新点亮 2 秒刷新。
  records.push({ childId: 'c', name: 'gamma', provider: 'test', model: 'm', status: 'running', elapsedMs: 0 })
  revision = 'rev-3'
  waits[0].resolve({ ok: true, value: { changed: true } })
  await renderer.flush()
  await renderer.flush()
  assert.match(renderer.text(slot), /gamma.*运行中/s)
  assert.ok(renderer.pendingTimerDelays().includes(2000))
  records[2] = { ...records[2], status: 'completed', elapsedMs: 1500 }
  revision = 'rev-4'
  await renderer.advanceTimer(2000)
  assert.match(renderer.text(slot), /gamma.*已完成/s)
  assert.equal(renderer.pendingTimerDelays().includes(2000), false)
  assert.equal(waits.length, 2)
  renderer.findByTestId('subagent-close').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('subagent-details'), false)
  assert.equal(waits[1].signal.aborted, true)
  assert.equal(renderer.pendingTimerDelays().includes(2000), false)
})

test('subagent details: open the selected child by parent address and keep dialog on failure', async () => {
  const slot = 'conversation.composer.dock'
  const opened = []
  const records = ['a', 'b', 'session-1'].map(childId => ({ childId, name: 'worker', provider: 'test', model: 'm', status: 'completed' }))
  const renderer = createRenderer(async (_, endpoint) => endpoint === 'subagent-dispatches'
    ? { ok: true, value: { records } } : { ok: false }, {
    subagentAddress: () => undefined,
    services: { uiWorkspace: { openSession(target) {
      if (target.childSessionId === 'a') throw new Error('unavailable')
      opened.push(target)
    } } },
  })
  await renderer.load()
  renderer.mount(slot)
  await renderer.flush()
  renderer.findByTestId('subagent-models-dock').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('subagent-open-session-1'), false)
  renderer.findByTestId('subagent-open-a').props.onClick()
  await renderer.flush()
  assert.match(renderer.text(slot), /无法打开此会话/)
  renderer.findByTestId('subagent-open-b').props.onClick()
  await renderer.flush()
  assert.deepEqual(opened, [{ parentSessionId: 'session-1', childSessionId: 'b', mode: 'unknown' }])
  assert.equal(renderer.hasTest('subagent-details'), false)
})

test('subagent details: reuse a known address or pass the id on older hosts', async () => {
  const address = { parentSessionId: 'session-1', childSessionId: 'running-child', mode: 'continuable' }
  for (const known of [address, undefined]) {
    const opened = []
    const records = [{ childId: address.childSessionId, provider: 'test', model: 'm', status: 'running' }]
    const renderer = createRenderer(async (_, endpoint) => endpoint === 'subagent-dispatches'
      ? { ok: true, value: { records } } : { ok: false }, {
      subagentAddress: known && (() => known),
      services: { uiWorkspace: { openSession(target) { opened.push(target) } } },
    })
    await renderer.load()
    renderer.mount('conversation.composer.dock')
    await renderer.flush()
    renderer.findByTestId('subagent-models-dock').props.onClick()
    await renderer.flush()
    renderer.findByTestId('subagent-open-running-child').props.onClick()
    await renderer.flush()
    assert.deepEqual(opened, [known ?? address.childSessionId])
    assert.equal(renderer.pendingTimerDelays().includes(2000), false)
  }
})

test('subagent details: one footer per session, with distinct channels and matching model windows', async () => {
  const slot = 'conversation.composer.dock'
  const records = [['cpa', 'gpt-5'], ['cpa', 'claude-sonnet'], ['cpa', 'gpt-5'], ['other', 'model']]
    .map(([provider, model], i) => ({ provider, model, childId: `agent-${i}`, status: 'running' }))
  const renderer = createRenderer(async (_, endpoint) => {
    if (endpoint === 'subagent-dispatches') return { ok: true, value: { records } }
    if (endpoint === 'quota') return { ok: true, value: { providers: [
      { provider: 'cpa', adapted: true, kind: 'cliproxy', windows: ['codex', 'claude', 'gemini'].map(id => ({ id, label: id, text: `${id}-balance` })) },
      { provider: 'other', adapted: true, windows: [{ id: 'bal', label: 'Balance', text: 'other-balance' }] },
    ] } }
    throw new Error(endpoint)
  })
  await renderer.load()
  renderer.mount(slot)
  await renderer.flush()
  renderer.findByTestId('subagent-models-dock').props.onClick()
  await renderer.flush()
  const text = renderer.text(slot)
  assert.equal(renderer.hasTest('subagent-open-agent-0'), false)
  assert.match(text, /agent-3.*渠道共享额度.*cpa.*codex-balance.*claude-balance.*other.*other-balance/s)
  assert.equal(text.match(/渠道共享额度/g)?.length, 1)
  assert.equal(text.match(/-balance/g)?.length, 3)
  assert.doesNotMatch(text, /— tok/)
})

test('subagent dispatch cache keeps the 50 most recent sessions and refetches evicted ones', async () => {
  const dockProps = { sessionId: 's-0' }
  const calls = new Map()
  const renderer = createRenderer(async (_, endpoint, payload) => {
    assert.equal(endpoint, 'subagent-dispatches')
    calls.set(payload.parentId, (calls.get(payload.parentId) ?? 0) + 1)
    return { ok: true, value: { records: [], revision: `rev-${payload.parentId}` } }
  }, { slotProps: { 'conversation.composer.dock': dockProps } })
  await renderer.load()
  renderer.mount('conversation.composer.dock')
  await renderer.flush()
  for (let i = 1; i <= 50; i += 1) {
    dockProps.sessionId = `s-${i}`
    renderer.setSessions({})
    await renderer.flush()
  }
  assert.equal(calls.get('s-0'), 1)
  // s-0 是最久未用项：第 51 个会话写入后已被淘汰，再访问重新拉取。
  dockProps.sessionId = 's-0'
  renderer.setSessions({})
  await renderer.flush()
  assert.equal(calls.get('s-0'), 2)
  // 最近使用的 s-50 仍在缓存内（10 秒 TTL 内不发请求）。
  dockProps.sessionId = 's-50'
  renderer.setSessions({})
  await renderer.flush()
  assert.equal(calls.get('s-50'), 1)
  // 写入 s-0 后 LRU 尾部 s-1 成为被淘汰项。
  dockProps.sessionId = 's-1'
  renderer.setSessions({})
  await renderer.flush()
  assert.equal(calls.get('s-1'), 2)
  renderer.disposeFactory()
})

test('subagent dispatch cache protects an in-flight session from LRU eviction', async () => {
  const dockProps = { sessionId: 's-0' }
  const calls = new Map()
  let release
  const record = { childId: 'c-0', name: 'cached', provider: 'test', model: 'm', reasoningEffort: 'high', status: 'completed' }
  const renderer = createRenderer(async (_, endpoint, payload) => {
    assert.equal(endpoint, 'subagent-dispatches')
    const count = (calls.get(payload.parentId) ?? 0) + 1
    calls.set(payload.parentId, count)
    if (payload.parentId === 's-0' && count === 2) {
      return new Promise((resolve) => { release = resolve })
    }
    return { ok: true, value: { records: payload.parentId === 's-0' ? [record] : [], revision: `rev-${payload.parentId}-${count}` } }
  }, { slotProps: { 'conversation.composer.dock': dockProps } })
  await renderer.load()
  renderer.mount('conversation.composer.dock')
  await renderer.flush()
  // 打开详情强制刷新 s-0，第二次请求在途。
  renderer.findByTestId('subagent-models-dock').props.onClick()
  await renderer.flush()
  assert.equal(calls.get('s-0'), 2)
  assert.equal(typeof release, 'function')
  for (let i = 1; i <= 50; i += 1) {
    dockProps.sessionId = `s-${i}`
    renderer.setSessions({})
    await renderer.flush()
  }
  // 在途的 s-0 没有被 50 个新会话挤出：切回时仍用旧缓存立即显示，不发第三个请求。
  dockProps.sessionId = 's-0'
  renderer.setSessions({})
  await renderer.flush()
  assert.equal(calls.get('s-0'), 2)
  assert.match(renderer.findByTestId('subagent-models-dock').children.at(-1), /test\/m \(high\)/)
  release({ ok: true, value: { records: [record], revision: 'rev-s-0-3' } })
  await renderer.flush()
  await renderer.flush()
  // 容量由其他未受保护项承担：s-1 已被淘汰，再访问会重新拉取。
  dockProps.sessionId = 's-1'
  renderer.setSessions({})
  await renderer.flush()
  assert.equal(calls.get('s-1'), 2)
  renderer.disposeFactory()
})

test('subagent dispatch cache protects the mounted session from LRU eviction', async () => {
  const dockProps = { sessionId: 's-0' }
  const calls = new Map()
  const pending = new Map()
  const recordsFor = (id) => [{ childId: `c-${id}`, provider: 'test', model: 'm', reasoningEffort: 'high', status: 'completed' }]
  const renderer = createRenderer(async (_, endpoint, payload) => {
    assert.equal(endpoint, 'subagent-dispatches')
    const count = (calls.get(payload.parentId) ?? 0) + 1
    calls.set(payload.parentId, count)
    if (count === 1 && payload.parentId !== 's-0') {
      return new Promise((resolve) => pending.set(payload.parentId, resolve))
    }
    return { ok: true, value: { records: recordsFor(payload.parentId), revision: `rev-${payload.parentId}-${count}` } }
  }, { slotProps: { 'conversation.composer.dock': dockProps } })
  await renderer.load()
  renderer.mount('conversation.composer.dock')
  await renderer.flush()
  for (let i = 1; i <= 50; i += 1) {
    dockProps.sessionId = `s-${i}`
    renderer.setSessions({})
    await renderer.flush()
  }
  assert.equal(pending.size, 50)
  // 回到 s-0 挂载（命中旧缓存），此时才让其余 50 个请求依次落盘。
  dockProps.sessionId = 's-0'
  renderer.setSessions({})
  await renderer.flush()
  assert.match(renderer.findByTestId('subagent-models-dock').children.at(-1), /test\/m \(high\)/)
  for (let i = 1; i <= 50; i += 1) {
    const release = pending.get(`s-${i}`)
    pending.delete(`s-${i}`)
    release({ ok: true, value: { records: recordsFor(`s-${i}`), revision: `rev-s-${i}-1` } })
    await renderer.flush()
    await renderer.flush()
  }
  // 落盘 51 个会话时 s-0 最老但处于挂载态受保护，淘汰的是次老的 s-1。
  dockProps.sessionId = 's-1'
  renderer.setSessions({})
  await renderer.flush()
  assert.equal(calls.get('s-1'), 2)
  dockProps.sessionId = 's-50'
  renderer.setSessions({})
  await renderer.flush()
  assert.equal(calls.get('s-50'), 1)
  renderer.disposeFactory()
})

test('subagent dock waits for dispatch changes only during a turn and falls back after disconnect', async () => {
  let wake, signal, reads = 0
  const renderer = createRenderer(async (_, endpoint, payload, requestSignal) => {
    if (endpoint === 'subagent-dispatches') return { ok: true, value: { records: [], revision: String(++reads) } }
    if (endpoint === 'subagent-dispatch-wait') {
      signal = requestSignal
      return new Promise((resolve) => { wake = resolve })
    }
    throw new Error(endpoint)
  })
  await renderer.load()
  renderer.mount('conversation.composer.dock')
  await renderer.flush()
  assert.equal(signal, undefined)
  const running = (running) => renderer.setSessions({ 'session-1': { id: 'session-1', running } })
  running(true)
  await renderer.flush()
  assert.equal(renderer.pendingTimerDelays().includes(20000), false)
  wake({ ok: true, value: { changed: true } })
  await renderer.flush()
  assert.equal(reads, 3)
  wake({ ok: false })
  await renderer.flush()
  assert.equal(renderer.pendingTimerDelays().includes(20000), true)
  await renderer.advanceTimer(20000)
  assert.equal(signal.aborted, false)
  running(false)
  await renderer.flush()
  assert.equal(signal.aborted, true)
  assert.equal(renderer.pendingTimerDelays().includes(120000), false)
  renderer.disposeFactory()
})

test('subagent models dock row: session-level aggregate renders from dispatch records, polls on the timer chain, and is feature-gated', async () => {
  const calls = []
  let records = []
  let fail = false
  const dispatches = () => calls.filter((entry) => entry === 'subagent-dispatches').length
  const dockTimers = () => renderer.pendingTimerDelays().filter((delay) => delay === 20000 || delay === 120000)
  const renderer = createRenderer(async (channel, endpoint) => {
    calls.push(endpoint)
    if (endpoint === 'subagent-dispatches') {
      if (fail) throw new Error('boom')
      return { ok: true, value: { records } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  assert.ok(renderer.registrations()['conversation.composer.dock'].some((entry) => entry.id === 'dsh-service-subagent-models-dock'))
  renderer.mount('conversation.composer.dock')
  await renderer.flush()
  // 首拉只发一次（旧实现同一 tick 又发一次）；从未派发过且会话空闲 → 完全不留轮询表，
  // 旧口径在这里每 20s 空转一次 RPC（P3）。
  assert.equal(dispatches(), 1)
  assert.equal(renderer.hasTest('subagent-models-dock'), false)
  assert.deepEqual(dockTimers(), [])

  // 回合开始（running 边沿来自客户端会话快照推送）：立刻实拉并起 20s 链。
  records = [
    { childId: 'c1', parentId: 'session-1', turn: 1, provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'xhigh', source: 'routed' },
    { childId: 'c2', parentId: 'session-1', turn: 2, provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'xhigh', source: 'routed' },
  ]
  renderer.setSessions({ 'session-1': { id: 'session-1', running: true } })
  await renderer.flush()
  assert.equal(dispatches(), 2)
  const trigger = renderer.findByTestId('subagent-models-dock')
  assert.equal(trigger.children[0].children[0].props.href, '#dsw-icon-agents-outline-regular')
  assert.equal(trigger.children.at(-1), 'cpa/gpt-5.6-luna (xhigh) ×2')
  assert.equal(trigger.props['aria-label'], '子代理：cpa/gpt-5.6-luna (xhigh) ×2')
  assert.deepEqual(dockTimers(), [20000])
  // 布局契约：行挂输入卡下方 dock 行；「独占一行」的 flex:0 0 100% **不写在行内**——
  // 由 svcStyle 按形态限定（见下方 svcStyle 断言）：老宿主（0.1.5-rc.1/rc.2）上同槽位
  // 渲染为 uV2eYG_root（flex-direction:column）子项，行内 flex-basis:100% 在那里解析成
  // 「占满容器高度」，把一行文字撑成 ~150px 空壳（issue #3 底部异常空白）。
  // order:1 后移让官方统计+圆环共占第一行（0.1.6 形态）。
  const dockStyle = renderer.findByTestId('subagent-models-dock').props.style
  assert.equal('flex' in dockStyle, false)
  const rowStyle = renderer.findByTestId('subagent-models-row').props.style
  assert.equal('flex' in rowStyle, false)
  assert.equal(rowStyle.order, 1)
  assert.equal(rowStyle.justifyContent, 'center')
  assert.equal(dockStyle.width, 'fit-content')
  assert.equal(dockStyle.textOverflow, 'ellipsis')
  assert.equal(dockStyle.textAlign, 'center')
  assert.equal(dockStyle.maxWidth, '100%')
  assert.equal(dockStyle.padding, '0 4px')

  // 轮询自续链：advanceTimer(20000) 推进一次（force 强刷绕过 TTL 去重）。
  await renderer.advanceTimer(20000)
  assert.equal(dispatches(), 3)

  // 缺 turn 的派发记录（宿主允许缺 turn）同样计入累计行（v1.1.2 发布前评审修复）。
  records = [
    ...records,
    { childId: 'c3', parentId: 'session-1', provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'xhigh', source: 'default' },
  ]
  await renderer.advanceTimer(20000)
  assert.equal(dispatches(), 4)
  assert.equal(renderer.findByTestId('subagent-models-dock').children.at(-1), 'cpa/gpt-5.6-luna (xhigh) ×3')

  // 轮询轮内 RPC 失败：沿用旧缓存、已显示的行不闪断（v1.1.2 发布前评审修复），链继续。
  fail = true
  await renderer.advanceTimer(20000)
  assert.equal(dispatches(), 5)
  assert.equal(renderer.findByTestId('subagent-models-dock').children.at(-1), 'cpa/gpt-5.6-luna (xhigh) ×3')
  fail = false

  // 回合结束：补拉一次收尾，空闲无心跳。
  renderer.setSessions({ 'session-1': { id: 'session-1', running: false } })
  await renderer.flush()
  assert.equal(dispatches(), 6)
  assert.deepEqual(dockTimers(), [])

  // 重连时补查，即使空闲也能清除旧的派发记录。
  records = []
  renderer.emitConnectionReset()
  await renderer.flush()
  assert.equal(dispatches(), 7)
  assert.equal(renderer.text('conversation.composer.dock'), '')
  assert.equal(renderer.hasTest('subagent-models-dock'), false)
  assert.deepEqual(dockTimers(), [])

  // 路由功能关闭：条目注销。
  await renderer.setFeature('subagentRoute', false)
  assert.equal((renderer.registrations()['conversation.composer.dock'] ?? []).filter((item) => item.id === 'dsh-service-subagent-models-dock').length, 0)
  await renderer.setFeature('subagentRoute', true)
  assert.equal(renderer.registrations()['conversation.composer.dock'].some((item) => item.id === 'dsh-service-subagent-models-dock'), true)
  // 独立开关（v1.2）：subagentModelsDock 关闭同样注销；重开恢复。
  await renderer.setFeature('subagentModelsDock', false)
  assert.equal((renderer.registrations()['conversation.composer.dock'] ?? []).filter((item) => item.id === 'dsh-service-subagent-models-dock').length, 0)
  await renderer.setFeature('subagentModelsDock', true)
  assert.equal(renderer.registrations()['conversation.composer.dock'].some((item) => item.id === 'dsh-service-subagent-models-dock'), true)
})

test('subagent models dock row: hosts without a running field fall back to the legacy 20s chain', async () => {
  const calls = []
  const renderer = createRenderer(async (channel, endpoint) => {
    calls.push(endpoint)
    if (endpoint === 'subagent-dispatches') return { ok: true, value: { records: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  renderer.mount('conversation.composer.dock')
  await renderer.flush()
  assert.equal(calls.filter((entry) => entry === 'subagent-dispatches').length, 1)
  // 快照行里没有 running 字段（更老的宿主）：运行态不可知，不能当成「空闲」而停表，
  // 退回旧 20s 常驻口径（功能不降级）。
  renderer.setSessions({ 'session-1': { id: 'session-1' } })
  await renderer.flush()
  assert.equal(calls.filter((entry) => entry === 'subagent-dispatches').length, 2)
  await renderer.advanceTimer(20000)
  assert.equal(calls.filter((entry) => entry === 'subagent-dispatches').length, 3)
})

test('subagent models dock row: a full turn spent in the background is caught up once when visible again', async () => {
  const calls = []
  let records = []
  const dockTimers = () => renderer.pendingTimerDelays().filter((delay) => delay === 20000 || delay === 120000)
  const visListeners = new Set()
  globalThis.document = {
    visibilityState: 'hidden',
    addEventListener(type, handler) { if (type === 'visibilitychange') visListeners.add(handler) },
    removeEventListener(type, handler) { if (type === 'visibilitychange') visListeners.delete(handler) },
  }
  const fireVisibility = (state) => {
    globalThis.document.visibilityState = state
    for (const handler of [...visListeners]) handler()
  }
  const dispatches = () => calls.filter((entry) => entry === 'subagent-dispatches').length
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    calls.push(endpoint)
    if (endpoint === 'subagent-dispatches') return { ok: true, value: { records } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  try {
    await renderer.load()
    renderer.mount('conversation.composer.dock')
    await renderer.flush()
    // 挂载时页面在后台：首拉延后到可见边沿，不在后台空拉一次。
    assert.equal(dispatches(), 0, 'a hidden mount must not fetch in the background')
    assert.deepEqual(dockTimers(), [])

    // 一个完整回合（running 起 → 落）都在后台发生，并且这是该会话的首次派发。
    renderer.setSessions({ 'session-1': { id: 'session-1', running: true } })
    await renderer.flush()
    records = [{ childId: 'c1', parentId: 'session-1', turn: 1, provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'xhigh', source: 'routed' }]
    renderer.setSessions({ 'session-1': { id: 'session-1', running: false } })
    await renderer.flush()
    assert.equal(dispatches(), 0, 'background edges must not fetch')
    assert.deepEqual(dockTimers(), [])

    // 回到前台：即使此前没有任何记录，也必须补拉一次并显示这一回合的派发。
    fireVisibility('visible')
    await renderer.flush()
    assert.equal(dispatches(), 1, 'the foreground edge performs exactly one catch-up pull')
    assert.equal(renderer.findByTestId('subagent-models-dock').children.at(-1), 'cpa/gpt-5.6-luna (xhigh)')
    assert.deepEqual(dockTimers(), [], 'idle with records has no heartbeat')

    // 再切后台不轮询；再次回前台仍只补拉一次（不叠加链/不重复请求）。
    fireVisibility('hidden')
    await renderer.flush()
    assert.deepEqual(dockTimers(), [], 'hiding stops the chain')
    const beforeReturn = dispatches()
    fireVisibility('visible')
    await renderer.flush()
    assert.equal(dispatches(), beforeReturn + 1)
    assert.deepEqual(dockTimers(), [])

    // 记录清空后，前台补拉读到空集合即停表（不保留空转心跳）。
    records = []
    fireVisibility('hidden')
    await renderer.flush()
    fireVisibility('visible')
    await renderer.flush()
    assert.equal(renderer.hasTest('subagent-models-dock'), false)
    assert.deepEqual(dockTimers(), [])
  } finally {
    renderer.unmount('conversation.composer.dock')
    delete globalThis.document
  }
})

test('subagent models dock row: a foreground edge trailing-pulls over an older in-flight request', async () => {
  const calls = []
  let records = []
  const pending = []
  const dockTimers = () => renderer.pendingTimerDelays().filter((delay) => delay === 20000 || delay === 120000)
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
  const dispatches = () => calls.filter((entry) => entry === 'subagent-dispatches').length
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    calls.push(endpoint)
    if (endpoint === 'subagent-dispatches') {
      // 每次请求捕获发起时刻的记录快照：旧在途请求必须带回「边沿之前」的旧数据。
      const snapshot = records
      return new Promise((resolve) => pending.push(() => resolve({ ok: true, value: { records: snapshot } })))
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  try {
    await renderer.load()
    renderer.mount('conversation.composer.dock')
    await renderer.flush()
    assert.equal(dispatches(), 1, 'the visible mount starts its first pull')
    assert.equal(pending.length, 1)

    // 首个派发在这条请求在飞时发生；随后切后台再回前台。
    records = [{ childId: 'c1', parentId: 'session-1', turn: 1, provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'xhigh', source: 'routed' }]
    fireVisibility('hidden')
    await renderer.flush()
    fireVisibility('visible')
    await renderer.flush()
    assert.equal(dispatches(), 1, 'the old in-flight request is shared, not duplicated')

    // 旧请求只带回空集：若没有 trailing 强拉，前台边沿会被这条旧数据吃掉并停表。
    pending.shift()()
    await renderer.flush()
    assert.equal(dispatches(), 2, 'the foreground edge issues a trailing pull after the old request settles')
    assert.equal(renderer.hasTest('subagent-models-dock'), false, 'the stale empty snapshot must not paint a row')

    pending.shift()()
    await renderer.flush()
    assert.equal(renderer.findByTestId('subagent-models-dock').children.at(-1), 'cpa/gpt-5.6-luna (xhigh)')
    assert.deepEqual(dockTimers(), [])
  } finally {
    renderer.unmount('conversation.composer.dock')
    delete globalThis.document
  }
})

test('subagent models dock row: svcStyle claims a full line only on 0.1.6 dock rows, never inside the old host column', async () => {
  // 注入样式捕获：主渲染器环境没有 document，挂最小桩接住 svcStyle 文本（同 version card 用例）。
  const injectedStyles = []
  class FakeMutationObserver { observe() {} disconnect() {} }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    body: {},
    head: { appendChild(el) { injectedStyles.push(el.textContent) } },
    createElement() { return { dataset: {}, remove() {} } },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    visibilityState: 'visible',
  }
  try {
    const renderer = createRenderer(async (channel, endpoint) => {
      assert.equal(channel, '/dsh-service')
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.5-rc.2', pluginVersion: '1.0.0', instanceId: 'x' } }
      if (endpoint === 'check-update') return { ok: true, value: { plugin: { current: '1.0.0', latest: '1.0.0', tags: { latest: '1.0.0', next: '1.0.0' }, upToDate: true, url: 'https://github.com/gehennawu/dsh-service/releases' } } }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })
    await renderer.load()
    await renderer.flush()

    assert.match(injectedStyles.join('\n'), /\[data-dsh-service-subagent-models-dock\]:is\(:hover,:focus-visible\)\{background:var\(--dsw-alias-interactive-bg-hover\)\}/)
    // 0.1.6 dock 行：由组件挂载的 data-dshsvc-subagent-dock 属性替代 :has()，
    // 兼顾流式输出性能与独占一行的后代选择器语义。
    assert.match(injectedStyles.join('\n'), /\[data-dshsvc-subagent-dock\]\{flex-wrap:wrap;width:100%;row-gap:0\}/)
    assert.match(injectedStyles.join('\n'), /\[class\*="uV2eYG_dock"\] \[data-dsh-service-subagent-row\]\{flex:0 0 100%\}/)
    assert.doesNotMatch(injectedStyles.join('\n'), /\[data-dsh-service-subagent-models-dock\]\{flex:0 0 100%/)
    // 老宿主（0.1.5-rc.1/rc.2）上没有 uV2eYG_dock 元素：同槽位直接渲染为 uV2eYG_root
    // （flex-direction:column）子项，若累计行仍带 flex-basis:100% 会解析成「占满容器
    // 高度」，一行文字被撑成 ~150px 空壳（issue #3 底部异常空白）。后代选择器天然把
    // 老宿主排除在外；曾试过按父级 `:not([class*="uV2eYG_dock"])` 分流，但 0.1.6 上
    // 累计行的直接父级是 class 为空的槽位 wrapper（display:contents），会误伤新宿主。
    assert.doesNotMatch(injectedStyles.join('\n'), /:not\(\[class\*="uV2eYG_dock"\]\) > \[data-dsh-service-subagent-models-dock\]/)
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})

test('subagent page: composer subagent-info toggle defaults on, flips the independent feature, and persists', async () => {
  const { renderer } = createSubagentRenderer()
  await renderer.load()
  renderer.mount('settings.section')
  await openSubagentPage(renderer)
  // 默认开（DEFAULT_FEATURES subagentModelsDock: true）。
  assert.equal(renderer.hasTest('subagent-dock-toggle-row'), true)
  assert.equal(renderer.findByTestId('subagent-dock-toggle').props['aria-checked'], 'true')
  assert.match(renderer.findByTestId('subagent-dock-toggle-row').children[0].children[0].children.join(''), /输入框下方显示子代理信息/)
  // 切换 → feature 落盘（harness featureScope.set）。
  renderer.findByTestId('subagent-dock-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.featureSettings().subagentModelsDock, false)
  assert.equal(renderer.findByTestId('subagent-dock-toggle').props['aria-checked'], 'false')
  // 再开回来。
  renderer.findByTestId('subagent-dock-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.featureSettings().subagentModelsDock, true)
  // 英文文案。
  renderer.setLocale('en')
  await renderer.flush()
  assert.match(renderer.findByTestId('subagent-dock-toggle-row').children[0].children[0].children.join(''), /Show subagent info under the composer/)
})

// ── v0.30 移动端适配·客户端引擎 ─────────────────────────────────────────────

test('mobile adaptation engine mounts drawer furniture on narrow viewport, wires official layout service, and tears down symmetrically', async () => {
  // 最小可用假 DOM：支持属性选择器查询、父子树与事件分发
  class FakeElement {
    constructor(tag) {
      this.tagName = tag
      this.children = []
      this.attributes = new Map()
      this.style = {}
      this.dataset = {}
      this.parentNode = null
      this.className = ''
      this.listeners = new Map()
    }
    get isConnected() {
      let node = this
      while (node.parentNode !== null) node = node.parentNode
      return node === root
    }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child }
    remove() {
      if (this.parentNode === null) return
      const index = this.parentNode.children.indexOf(this)
      if (index >= 0) this.parentNode.children.splice(index, 1)
      this.parentNode = null
    }
    setAttribute(name, value) { this.attributes.set(name, String(value)) }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null }
    hasAttribute(name) { return this.attributes.has(name) }
    removeAttribute(name) { this.attributes.delete(name) }
    addEventListener(type, handler) { (this.listeners.get(type) || this.listeners.set(type, new Set()).get(type)).add(handler) }
    removeEventListener(type, handler) { this.listeners.get(type)?.delete(handler) }
    dispatch(type, event) { for (const handler of this.listeners.get(type) || []) handler(event || {}) }
  }
  const matchesSelector = (el, selector) => {
    for (const part of selector.split(',')) {
      const trimmed = part.trim()
      const match = /^\[([a-z-]+)\]$/i.exec(trimmed)
      if (match && el.attributes.has(match[1])) return true
    }
    return false
  }
  const walk = (node, visit_) => { visit_(node); for (const child of node.children) walk(child, visit_) }

  const root = new FakeElement('#root')
  const head = new FakeElement('head'); root.appendChild(head)
  const bodyEl = new FakeElement('body'); root.appendChild(bodyEl)
  const htmlEl = new FakeElement('html'); root.appendChild(htmlEl)

  // 外壳骨架：frame（含官方 data-shell-overlay 子层）+ 三栏
  const frame = new FakeElement('div')
  frame.className = 'pI_x6G_frame'
  frame.setAttribute('data-sidebar-collapsed', '')
  frame.setAttribute('data-details-collapsed', '')
  const sidebarCol = new FakeElement('div'); sidebarCol.className = 'pI_x6G_sidebarCol'
  const centerCol = new FakeElement('div'); centerCol.className = 'pI_x6G_centerCol'
  const detailsCol = new FakeElement('div'); detailsCol.className = 'pI_x6G_detailsCol'
  const overlayLayer = new FakeElement('div'); overlayLayer.setAttribute('data-shell-overlay', '')
  for (const el of [sidebarCol, centerCol, detailsCol, overlayLayer]) frame.appendChild(el)
  bodyEl.appendChild(frame)

  let observerInstance = null
  class FakeMutationObserver {
    constructor(callback) { observerInstance = callback }
    observe() {}
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    documentElement: htmlEl,
    head,
    body: bodyEl,
    createElement: (tag) => new FakeElement(tag),
    querySelector(selector) {
      let found = null
      for (const tree of [htmlEl, head, bodyEl]) {
        walk(tree, (el) => { if (found === null && el !== tree ? false : false) {} })
      }
      walk(root, (el) => { if (found === null && matchesSelector(el, selector)) found = el })
      return found
    },
    querySelectorAll(selector) {
      const found = []
      walk(root, (el) => { if (matchesSelector(el, selector)) found.push(el) })
      return found
    },
  }

  const layoutCalls = { toggleSidebar: 0, closeDetails: 0 }
  const rpc = async (_channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }

  const realDateNow = Date.now
  try {
    const renderer = createRenderer(rpc, { featureSettings: { mobileAdaptation: true }, services: { layout: {
      toggleSidebar() { layoutCalls.toggleSidebar += 1 },
      closeDetails() { layoutCalls.closeDetails += 1 },
    } } })
    // createRenderer 会重置 window，matchMedia 桩必须在其后、load 之前装上。
  const mediaListeners = new Set()
  let narrowViewport = false
  globalThis.window.matchMedia = (query) => ({
    media: query,
    get matches() { return narrowViewport },
    addEventListener(type, listener) { mediaListeners.add(listener) },
    removeEventListener(type, listener) { mediaListeners.delete(listener) },
  })

    await renderer.load()

    // 宽视口：零挂载（head 里可能有插件自带的导航图标样式，只断言引擎产物不存在）
    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), false)
    assert.equal(head.children.some((el) => el.dataset?.pluginCss === '@gehennawu/dsh-service/mobile.css'), false)
    assert.equal(frame.attributes.has('data-dshsvc-frame'), false)

    // 进入窄视口 → 引擎激活：作用域属性、样式表、三栏标记、backdrop/FAB 全部就位
    narrowViewport = true
    for (const listener of mediaListeners) listener()
    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), true)
    assert.equal(frame.attributes.has('data-dshsvc-frame'), true)
    assert.equal(sidebarCol.attributes.has('data-dshsvc-sidebar'), true)
    assert.equal(centerCol.attributes.has('data-dshsvc-center'), true)
    assert.equal(detailsCol.attributes.has('data-dshsvc-details'), true)
    const styleTag = head.children.find((el) => el.dataset?.pluginCss === '@gehennawu/dsh-service/mobile.css')
    assert.notEqual(styleTag, undefined)
    // 真机反馈两处：抽屉钮钉左上角（头部预留位），设置标签条横滑
    assert.match(styleTag.textContent, /data-dshsvc-fab\]:hover/)
    // 抽屉钮让位只写 padding-left（选择器按几何泛化到中心列任意页面头部）；
    // 会话头部自己的四边内边距另立一条（引擎标记属性 + 官方类哈希兜底）。
    // 旧写法把让位与会话头部的完整 padding 混在一条里，连带改写官方其它页面
    // 头部自己的内边距（插件面板页 padding-top 28→10、右 0→20，头行可用宽度
    // 再少 20px，真机 412px 简介与「添加插件」双双折行）。
    assert.match(styleTag.textContent, /\[data-dshsvc-center\] header \{ padding-left: 46px !important; \}/)
    assert.doesNotMatch(styleTag.textContent, /\[data-dshsvc-center\] header \{ padding: 10px/, 'the FAB clearance rule must not rewrite other pages’ header padding')
    // alpha.3 在帧首插了 data-sidebar-mask，子序号整体后移：中列已不是 :nth-child(2)，
    // 位置型选择器会静默指到侧栏列（真机实测让位规则整条失效）。必须用自有标记。
    assert.doesNotMatch(styleTag.textContent, /\[data-dshsvc-frame\] > :nth-child\(/, 'positional frame selectors must not come back')
    assert.match(
      styleTag.textContent,
      /header\[class\*="wSkVaW_header"\],\s*html\[data-dshsvc-mobile\] \[data-dshsvc-center\] header\[data-dshsvc-chat-header\] \{ padding: 10px 20px 0 46px !important; \}/,
    )
    // 顶栏移动端适配（2026-09-19）：右内边距 28→20、utilities 左距 20→4、
    // titleCluster 列距 10→6、计数组列距 10→4 且 flex:none 不可挤压
    // （:not(:has(switcherTrigger)) 守卫 lineage 切换器根），标题吃掉全部富余
    assert.match(styleTag.textContent, /\[class\*="wSkVaW_headerUtilities"\] \{ margin-left: 4px !important; \}/)
    assert.match(styleTag.textContent, /\[class\*="wSkVaW_titleCluster"\] \{ gap: 4px !important; \}/)
    assert.match(styleTag.textContent, /\[class\*="ZKlsPq_root"\] \{ gap: 4px !important; \}/)
    // 0.1.7-alpha.1 的 composer 底行在 trailing 内新包了一层 standardControls（官方 gap:12px）：
    // 外层 trailing 的收紧管不到它，≤480px 会把「圆环槽 + 模型触发钮」顶出容器。规则必须
    // 无条件在场（老宿主没有该元素，不命中即无副作用），且同时收窄间距与允许收缩。
    // 0.2.2-alpha.2 起 official observeControlRow 按「子项宽度和 + gap」判定 compact，
    // 间距再收 2px 用于把 expanded 状态塞回可用宽度（详见下方 composer 行断言）。
    assert.match(styleTag.textContent, /\[class\*="uV2eYG_standardControls"\] \{ gap: 4px !important; min-width: 0 !important; flex: 0 1 auto !important; \}/)
    assert.match(styleTag.textContent, /\[class\*="ZKlsPq_root"\]\[data-dshsvc-chip-root="count"\] \{ flex: none !important; \}/)
    // 动作芯片泊位 v6（2026-11-12 rc.2 官方 sprite 图标态）：模式回标题行（headerActions
    // 保持官方在流不泊），子代理+任务两枚计数芯片 ≤560 右锚泊入标签行成对。
    // rc.2 官方 trigger 自带 sprite 图标（layers/users）；胶囊直接复用官方 activitySlot，
    // 数字由 data-dshsvc-count + ::after 呈现（装饰全文档按 stem 查找，不再依赖
    // 沉浸路径的 header 打标）；任务运行中图标/底色闪烁；>560 官方在流
    const parkingGroup = styleTag.textContent.match(
      /@media \(max-width: 560px\) \{\s*html\[data-dshsvc-mobile\] \[data-dshsvc-center\] header:not\(\[class\*="wSkVaW_headerBlank"\]\) \{ position: relative !important; \}[\s\S]*?\n\}/,
    )
    assert.notEqual(parkingGroup, null, 'header chip parking must be gated by the 560px media query')
    assert.match(parkingGroup[0], /\[class\*="wSkVaW_tabs"\] \{ gap: 20px !important; \}/)
    // 0.2.3-alpha.1 起任务/子代理头部芯片并入会话面板：开关（稳定属性）≤560 视觉搬到
    // 标签行右缘旧子代理位，headerUtilities 只剩「更多」——标题 crumbs 实测 +36px。
    // 只位移官方按钮本体（不改尺寸/外观/开合逻辑），561+ 保持官方位置。
    assert.match(parkingGroup[0], /\[data-dshsvc-center\] header:not\(\[class\*="wSkVaW_headerBlank"\]\) \[data-session-panel-toggle\] \{[^}]*position: absolute !important/s)
    assert.match(parkingGroup[0], /\[data-session-panel-toggle\] \{[^}]*right: 16px !important/s)
    assert.match(parkingGroup[0], /\[data-session-panel-toggle\] \{[^}]*bottom: 4px !important/s)
    assert.match(parkingGroup[0], /\[data-session-panel-toggle\] \{[^}]*z-index: 2 !important/s)
    assert.doesNotMatch(parkingGroup[0], /\[data-session-panel-toggle\][^{]*\{[^}]*(width|height|border-radius)/s, 'panel toggle relocation must only move the official button')
    assert.doesNotMatch(styleTag.textContent, /\nhtml\[data-dshsvc-mobile\] \[data-session-panel-toggle\]/, 'panel toggle relocation must be gated by the 560px media query')
    // alpha.2 起官方给 titleCluster 加 overflow:clip + 右缘渐隐 mask；插件把两枚芯片
    // 绝对定位到标题行下方的 tab 行（落在 cluster 盒外），会被整块裁掉（真机 390：
    // 芯片 rect y43..71 vs cluster clip y7..43）。芯片在场时必须解除该层 clip/mask，
    // 无芯片时保留官方渐隐。
    assert.match(parkingGroup[0], /\[class\*="wSkVaW_titleCluster"\]\[data-dshsvc-has-chips\] \{[^}]*overflow: visible !important/s)
    assert.match(parkingGroup[0], /\[class\*="wSkVaW_titleCluster"\]\[data-dshsvc-has-chips\] \{[\s\S]*?mask: none !important/s)
    // alpha.2 真实 DOM 在 headerActions 与任务 div 之间还有 data-slot/display:contents 包装；
    // 任务 div 自身仍是 button 的直属父节点。不得要求它也是 headerActions 的直属子节点。
    const jobChip = '[class*="wSkVaW_headerActions"] div:has(> button[class*="QsffPG_trigger"])'
    assert.ok(parkingGroup[0].includes(`${jobChip} {`), '任务泊位需越过官方 slot 包装并命中旧新版任务 div')
    assert.doesNotMatch(parkingGroup[0], /wSkVaW_headerActions"\] > div:has\(> button\[class\*="QsffPG_trigger"\]\)/)
    // 紧凑态几何：任务 right:58、子代理 right:16，两枚都宽度自适应，More 永远在图标带左侧
    assert.match(parkingGroup[0], /div:has\(> button\[class\*="QsffPG_trigger"\]\) \{[^}]*right: 58px !important/s)
    assert.match(parkingGroup[0], /div:has\(> button\[class\*="QsffPG_trigger"\]\) \{[^}]*width: auto !important/s)
    assert.match(parkingGroup[0], /div:has\(> button\[class\*="QsffPG_trigger"\]\) \{[^}]*max-width: none !important/s)
    assert.match(parkingGroup[0], /\[class\*="ZKlsPq_root"\]\[data-dshsvc-chip-root="count"\] \{[^}]*right: 16px !important/s)
    assert.match(parkingGroup[0], /\[class\*="ZKlsPq_root"\]\[data-dshsvc-chip-root="count"\] \{[^}]*width: auto !important/s)
    assert.match(parkingGroup[0], /\[class\*="ZKlsPq_root"\]\[data-dshsvc-chip-root="count"\] \[class\*="ZKlsPq_separator"\] \{ display: none !important; \}/)
    // 两枚同形态：图标 + 数字胶囊（宽度自适应、7px 左右内边距）；同一底色/描边，箭头/圆点隐藏
    assert.match(parkingGroup[0], /\[class\*="QsffPG_trigger"\] \{ width: auto !important; min-width: 28px !important; padding: 0 7px !important; \}/)
    assert.match(parkingGroup[0], /\[class\*="ZKlsPq_trigger"\] \{ width: auto !important; min-width: 28px !important; padding: 0 7px !important; \}/)
    // 胶囊外观：2px 图标/数字间距、999px 圆角、bg-layer-2 底 + border-l1 内描边
    assert.match(parkingGroup[0], /gap: 2px !important;/)
    assert.match(parkingGroup[0], /border-radius: 999px !important;/)
    assert.match(parkingGroup[0], /background: var\(--dsw-alias-bg-layer-2,/)
    assert.match(parkingGroup[0], /box-shadow: inset 0 0 0 1px var\(--dsw-alias-border-l1,/)
    assert.match(parkingGroup[0], /\[class\*="QsffPG_trigger"\] > svg,\s*html\[data-dshsvc-mobile\] \[class\*="QsffPG_trigger"\] > \[class\*="QsffPG_triggerDot"\]/)
    // 两枚芯片的官方计数文本都隐藏，数字由 JS 抽到 data-dshsvc-count 后 ::after 只画数字
    assert.match(parkingGroup[0], /\[class\*="QsffPG_count"\] \{ display: none !important; \}/)
    assert.match(parkingGroup[0], /\[class\*="ZKlsPq_trigger"\] > \[class\*="ZKlsPq_count"\],/)
    assert.match(parkingGroup[0], /\[class\*="ZKlsPq_trigger"\] > span:not\(\[class\]\) \{ display: none !important; \}/)
    // rc.2 起官方 trigger 自带 sprite 图标（任务 layers / 子代理 users）：胶囊直接
    // 复用官方 activitySlot，不再自绘 mask；rc.2 运行 spinner（textModeActivity）隐藏
    assert.doesNotMatch(parkingGroup[0], /mask-image: url\("data:image\/svg\+xml/, 'official sprite icons must replace the self-drawn masks')
    assert.doesNotMatch(parkingGroup[0], /QsffPG_trigger"\]::before/)
    assert.match(parkingGroup[0], /\[class\*="QsffPG_trigger"\] \[class\*="QsffPG_textModeActivity"\],[^{}]*\{ display: none !important; \}/s)
    assert.doesNotMatch(parkingGroup[0], /\[class\*="ZKlsPq_activitySlot"\]\s*\{ display: none/, 'the official users icon must stay as the subagent pill icon')
    assert.match(parkingGroup[0], /\[class\*="QsffPG_activitySlot"\] > svg,[\s\S]*?width: 14px !important; height: 14px !important;/)
    assert.match(parkingGroup[0], /\[class\*="QsffPG_trigger"\]\[data-dshsvc-count\]::after,[\s\S]*?content: attr\(data-dshsvc-count\);[\s\S]*?margin-left: 0;/s)
    assert.doesNotMatch(parkingGroup[0], /content: "×"/, '子代理数字前不加乘号')
    // 动效：进场常驻；任务运行中官方图标（color）与胶囊底色同节奏闪烁，子代理无
    // 运行标记恒常亮（rc.2 trigger 无 spinner）
    assert.match(parkingGroup[0], /animation: dshsvc-chip-in 180ms ease-out;/)
    assert.match(parkingGroup[0], /\[class\*="QsffPG_trigger"\]\[data-dshsvc-chip-running\] \[class\*="QsffPG_activitySlot"\] \{\s*animation: dshsvc-chip-icon-blink 1200ms ease-in-out infinite;/)
    assert.doesNotMatch(parkingGroup[0], /::after \{[^}]*dshsvc-chip/, '运行信号只用图标闪烁，不加光点')
    // 胶囊底色与图标同节奏闪烁（1200ms），reduced-motion 下同被关闭
    assert.match(parkingGroup[0], /animation: dshsvc-chip-in 180ms ease-out, dshsvc-chip-pill-blink 1200ms ease-in-out infinite;/)
    assert.match(styleTag.textContent, /@keyframes dshsvc-chip-pill-blink \{/)
    assert.match(styleTag.textContent, /@keyframes dshsvc-chip-icon-blink \{/)
    assert.match(styleTag.textContent, /color-mix\(in srgb, var\(--dsw-alias-state-business-primary/)
    assert.doesNotMatch(parkingGroup[0], /ZKlsPq[^{}\n]*dshsvc-chip-(icon|pill)-blink/, 'rc.2 子代理胶囊无运行标记，不得常闪')
    assert.match(styleTag.textContent, /@keyframes dshsvc-chip-in \{/)
    assert.match(styleTag.textContent, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?animation: none !important;/)
    // 会话标题紧凑态（≤560）：16→13px 单行省略、crumbs 允许增长吸收 cluster 富余，
    // 渐隐解除后收回官方 20px 右内边距；lineage 切换器标题同步收紧
    assert.match(parkingGroup[0], /\[class\*="wSkVaW_crumbs"\] \{ flex: 1 1 auto !important; \}/)
    // 标题文本在 .wSkVaW_crumb 上自带 14px，必须直接命中 crumb 本体（改 nav 无效）
    assert.match(parkingGroup[0], /\[class\*="wSkVaW_crumb"\] \{ font-size: 13px !important; line-height: 18px !important; \}/)
    assert.match(parkingGroup[0], /\[class\*="ZKlsPq_switcherTrigger"\] \{ font-size: 13px !important; \}/)
    // 标题行的「第二次让位」：页头已为抽屉钮让 46px，titleRow 又让 28px ⇒ 真机 390
    // 标题白丢 28px。只归零标题行内边距（不动页头，标签行位置保持官方）。
    assert.match(styleTag.textContent, /\[class\*="wSkVaW_titleRow"\] \{ padding-inline-start: 0 !important; \}/)
    // 官方 20px 渐隐内边距与 -20px 负外边距是配对缓冲：只减内边距会让模式芯片压进
    // headerUtilities（真机 390 重叠 12px），因此不得在本插件里单方面改写这一对。
    assert.doesNotMatch(parkingGroup[0], /wSkVaW_titleCluster[^{}]*\{[^}]*padding-right: 4px/s)
    assert.doesNotMatch(parkingGroup[0], /wSkVaW_titleCluster[^{}]*\{[^}]*margin-right: -4px/s)
    // 防 More 反压：viewTabs 封顶，长标签 + 多 tab 时 More 不会进入右侧 82px 图标带
    assert.match(parkingGroup[0], /\[class\*="wSkVaW_viewTabs"\] \{ max-width: calc\(100vw - 215px\) !important; \}/)
    // 预设芯片右靠贴住更多钮：margin-left:auto 把富余收到标题与动作组之间
    assert.match(parkingGroup[0], /header:not\(\[class\*="wSkVaW_headerBlank"\]\) \[class\*="wSkVaW_headerActions"\] \{ margin-left: auto !important; \}/)
    assert.match(parkingGroup[0], /\[class\*="QsffPG_root"\] > \[class\*="QsffPG_menu"\],\s*html\[data-dshsvc-mobile\] \[class\*="ZKlsPq_menu"\] \{[^}]*left: auto !important/s)
    assert.match(parkingGroup[0], /\[class\*="QsffPG_root"\] > \[class\*="QsffPG_menu"\],\s*html\[data-dshsvc-mobile\] \[class\*="ZKlsPq_menu"\] \{[^}]*max-width: calc\(100vw - 122px\) !important/s)
    assert.doesNotMatch(parkingGroup[0], /\n  html\[data-dshsvc-mobile\] \[class\*="QsffPG_menu"\]/, '新版 portaled menu 不能继承旧版强制右锚')
    // 方案二：headerActions（预设芯片所在）必须保持官方在流，不得整体泊动
    assert.doesNotMatch(parkingGroup[0], /wSkVaW_headerActions"\] \{[^}]*position: absolute/, 'headerActions must stay in-flow so the preset chip remains in the title row')
    // 模式芯片恢复可见：官方 0.1.7-rc.1 起 AgentPresetLabel 自带
    // `@container (width<=540px){.SVAs4q_label{display:none}}`（容器=titleRow，
    // 移动端下 ≈ 视口 606px），把「创造模式」在全部手机宽度隐藏。覆盖必须无条件
    // 在场（不进 560 媒体查询，607px 视口也要生效）且限移动端作用域（≥1024 引擎
    // 拆卸后官方语义逐字不变）。
    assert.match(styleTag.textContent, /\nhtml\[data-dshsvc-mobile\] \[class\*="SVAs4q_label"\] \{ display: inline-flex !important; \}/)
    assert.doesNotMatch(styleTag.textContent, /\nhtml\[data-dshsvc-mobile\] \[class\*="QsffPG_root"\] \{ position: absolute/, 'ungated parking rule would also hit 561~1023px windows')
    // Agent Team 弹窗右锚（2026-09-20）：官方 TeamAction 面板自带 left:0，
    // 挂在头部右侧的 header.actions 槽上会整体右移越屏。三条断言锁死修法：
    // ① 头部（引擎稳定标记）成为定位上下文；② 触发钮根让出包含块；
    // ③ 面板改右锚 16px 并按 100vw−32px 封顶。
    // 必须无 @media 门：≥561px 官方头部是 static，只在 ≤560 修会漏掉 561~1023。
    assert.match(styleTag.textContent, /html\[data-dshsvc-mobile\] \[data-dshsvc-chat-header\] \{ position: relative !important; \}/)
    assert.match(styleTag.textContent, /html\[data-dshsvc-mobile\] \[data-team-action\] \{ position: static !important; \}/)
    assert.match(styleTag.textContent, /\[data-team-action\] \[role="dialog"\] \{[^}]*left: auto !important/s)
    assert.match(styleTag.textContent, /\[data-team-action\] \[role="dialog"\] \{[^}]*right: 16px !important/s)
    assert.match(styleTag.textContent, /\[data-team-action\] \[role="dialog"\] \{[^}]*max-width: calc\(100vw - 32px\) !important/s)
    // 不得落进 ≤560 泊位门：561~1023 官方头部是 static，只有把 position:relative
    // 覆盖到整个移动端，面板才不会落到页面流底部。泊位组里只应出现已有的
    // header chip parking 规则，不应出现 data-team-action。
    assert.doesNotMatch(parkingGroup[0], /data-team-action/, 'Agent Team panel rule must not be trapped inside the 560px parking gate')
    // 官方插件面板页（dsh-client-ui-plugin-manager 的 main 面板）头行移动端适配：
    // 官方 pageHead 是不换行的单行 flex，移动端中心列扣掉抽屉钮让位 46px 后，
    // 视口 ≲404px 简介与「添加插件」互相挤压（简介两行孤字、按钮文案折行溢出胶囊）。
    // 修法：允许换行 + 工具栏固有宽度并右对齐 + 按钮文案 nowrap。
    assert.match(styleTag.textContent, /\[data-plugin-panel\] > \[data-window-drag\] \{ flex-wrap: wrap !important; \}/)
    assert.match(styleTag.textContent, /\[data-plugin-panel\] > \[data-window-drag\] > :first-child \{ min-width: 0 !important; \}/)
    assert.match(styleTag.textContent, /\[data-plugin-panel\] > \[data-window-drag\] > \[class\*="X_2TxG_toolbar"\] \{[^}]*margin-left: auto !important/s)
    assert.match(styleTag.textContent, /\[data-plugin-panel\] > \[data-window-drag\] > \[class\*="X_2TxG_toolbar"\] \{[^}]*flex: none !important/s)
    assert.match(styleTag.textContent, /\[data-plugin-panel\] \[class\*="X_2TxG_addButton"\] \{ white-space: nowrap !important; \}/)
    // 真机反馈第二轮根因：左右列 absolute 后退出 grid 流，三列必须显式钉位防中列掉进 0px 轨
    assert.match(styleTag.textContent, /\[data-dshsvc-sidebar\] \{ grid-column: 1 !important; grid-row: 1 !important; \}/)
    assert.match(styleTag.textContent, /\[data-dshsvc-center\] \{ grid-column: 2 !important; grid-row: 1 !important; \}/)
    assert.match(styleTag.textContent, /\[data-dshsvc-details\] \{ grid-column: 3 !important; grid-row: 1 !important; \}/)
    // 真机反馈第二轮：模态顶部贴顶不留空（全屏面板），市场分区不吞标签条，统计条横滑
    assert.match(styleTag.textContent, /\[role="dialog"\]\[aria-modal="true"\]:not\(\[data-shortcut-modal="sidebar"\]\) \{[^}]*flex-direction: column/s)
    assert.match(styleTag.textContent, /\[role="dialog"\]\[aria-modal="true"\]:not\(\[data-shortcut-modal="sidebar"\]\) \{[^}]*top: 0 !important/s)
    assert.match(styleTag.textContent, /\[role="dialog"\]\[aria-modal="true"\]:not\(\[data-shortcut-modal="sidebar"\]\) \{[^}]*max-height: none !important/s)
    assert.match(styleTag.textContent, /\[role="dialog"\]\[aria-modal="true"\]:not\(\[data-shortcut-modal="sidebar"\]\) \{[^}]*border-radius: 0 !important/s)
    assert.match(styleTag.textContent, /\[role="dialog"\]:has\(\[data-dsh-market-root\]\) > nav \{ display: flex !important; \}/)
    // alpha.3：抽屉自身也是 role="dialog"，其 nav（侧栏面板列表）不得被设置页
    // 「竖列 → 顶部横滑条」规则命中（真机复现：插件/自动化任务/更多 被压成一行并裁切）
    assert.match(styleTag.textContent, /\[role="dialog"\]:not\(\[data-shortcut-modal="sidebar"\]\) nav \{[^}]*flex-direction: row !important/s)
    assert.doesNotMatch(styleTag.textContent, /NDN2W_root|Sh0Q9G_trigger/)
    // 自有上箭头 right 已由 JS 按官方按钮实测右缘计算：只移动官方回底按钮，
    // 不得再把自有箭头纳入同一 translateX，否则两者最终右缘会差一个平移量。
    assert.match(styleTag.textContent, /\[class\*="_toBottom"\]:not\(\[class\*="Slot"\]\):not\(\[data-dshsvc-user-jump\]\) \{[^}]*translateX/s)
    assert.doesNotMatch(styleTag.textContent, /\[data-dshsvc-user-jump\]\s*\{[^}]*translateX/s)
    // 真机反馈：消息尾部元信息行用「回合尾节点稳定属性 data-turn-tail + 末位子项」
    // 结构定位（0.1.2-alpha.2 起官方把聊天视图迁进 dsh-client-ui-chat，
    // data-time-hover-root 已删除），不依赖会随 DSH 构建漂移的 CSS-module 哈希类名。
    assert.match(styleTag.textContent, /\[data-chat-flow-kind="turn-tail"\] \[data-turn-tail\] > :last-child \{[^}]*min-width: 0 !important/s)
    assert.match(styleTag.textContent, /\[data-chat-flow-kind="turn-tail"\] \[data-turn-tail\] > :last-child > span:last-child \{[^}]*flex: 1 1 auto !important/s)
    assert.doesNotMatch(styleTag.textContent, /p-xYUq_/)
    // alpha.2 触摸横滑修复：官方 navList 带 overflow-y:auto，横排后计算值 overflow-x=auto
    // 会变成嵌套横滚容器并吃掉触摸手势；手机上必须把滚动语义交还给外层 nav。
    assert.match(styleTag.textContent, /\[role="dialog"\] \[class\*="navList"\] \{[^}]*flex-direction: row !important;[^}]*overflow: visible !important/s)
    // 移动端备份页：文件名/操作按钮不并排（文件名曾压到 ~120px 折 4 行）；
    // 信息段整行、操作段整行三等分，工具栏创建/导入等宽；版本徽标不折行。
    assert.match(styleTag.textContent, /\[data-testid="backup-toolbar-actions"\] \{[^}]*flex: 1 1 100% !important/s)
    assert.match(styleTag.textContent, /\[data-testid\^="backup-row-"\] > div:first-child \{[^}]*flex-wrap: wrap !important/s)
    assert.match(styleTag.textContent, /\[data-testid\^="backup-row-"\] > div:first-child > div:last-child > button \{[^}]*flex: 1 1 0 !important/s)
    assert.match(styleTag.textContent, /\[data-testid\^="backup-row-"\] > div:first-child > div:last-child > button \{[^}]*min-height: 44px !important/s)
    assert.match(styleTag.textContent, /\[data-testid\^="backup-row-version-"\] \{ white-space: normal !important; overflow-wrap: anywhere; \}/)
    // 手机端会话操作独占底行，标题和路径不受触控按钮挤压；
    // 列头无列可标，隐藏；批量态勾选框独占第一列跨三行。
    assert.match(styleTag.textContent, /\[data-dshsvc-session-row\] \{[^}]*display: grid !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-session-row\] \{[^}]*grid-template-rows: auto auto auto auto !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-session-info\] > \[data-testid\^="sessions-select-"\] \{[^}]*grid-row: 1 \/ span 3 !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-session-info\] \{ display: contents !important; \}/)
    assert.match(styleTag.textContent, /\[data-dshsvc-session-info\] > div \{ display: contents !important; \}/)
    assert.match(styleTag.textContent, /\[data-testid\^="sessions-title-"\] \{[^}]*text-overflow: ellipsis !important/s)
    assert.match(styleTag.textContent, /\[data-testid\^="sessions-meta-"\] \{[^}]*grid-row: 2 !important/s)
    assert.match(styleTag.textContent, /\[data-testid\^="sessions-meta-"\] \{[^}]*overflow-wrap: anywhere !important/s)
    assert.match(styleTag.textContent, /\[data-testid\^="sessions-size-"\] \{[^}]*grid-row: 3 !important[^}]*text-align: start !important/s)
    assert.match(styleTag.textContent, /\[data-testid\^="sessions-time-"\] \{[^}]*grid-row: 3 !important[^}]*text-align: end !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-session-actions\] \{[^}]*grid-column: 1 \/ -1 !important[^}]*grid-row: 4 !important[^}]*flex-wrap: wrap !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-session-actions\] > button \{[^}]*flex: 0 0 auto !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-session-actions\] > button \{[^}]*min-width: 44px !important[^}]*min-height: 44px !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-session-actions\] > button \{[^}]*font-size: 11.5px !important/s)
    assert.match(styleTag.textContent, /html\[data-dshsvc-mobile\] \.dshsvc-session-thead \{ display: none !important; \}/)
    assert.match(styleTag.textContent, /\[data-testid="sessions-toolbar"\] \{[^}]*grid-template-columns: repeat\(6, minmax\(0, 1fr\)\) !important/s)
    // 分段控件整行等分（三档范围不再各占 2 列）；排序 / 刷新 / 批量选择落在第二行。
    assert.match(styleTag.textContent, /\[data-testid="sessions-toolbar"\] > \[data-testid="sessions-scope-seg"\] \{[^}]*grid-column: 1 \/ -1 !important/s)
    assert.match(styleTag.textContent, /\[data-testid="sessions-toolbar"\] > select \{[^}]*grid-column: span 3 !important/s)
    // 刷新改成图标钮（与概览/额度同款），触屏热区 44px，不再有文字折行问题。
    assert.match(styleTag.textContent, /\[data-testid="sessions-toolbar"\] > \[data-testid="sessions-refresh"\] \{[^}]*min-height: 44px !important/s)
    assert.match(styleTag.textContent, /\[data-testid="sessions-search-row"\]:has\(> label:nth-of-type\(2\)\) > div\[data-testid="sessions-search-field"\] \{[^}]*flex: 1 1 100% !important/s)
    // 设置页头行给右上角关闭钮留位（真机「打开配置文件」曾被 X 压住）。
    assert.match(styleTag.textContent, /\[class\*="VOzbGW_header"\] \{\s*padding-right: 48px !important;\s*\}/)
    // 真机反馈第三轮：设置模态长在侧栏子树内（未 portal），抽屉隐藏禁用 transform
    // （transform 会造包含块把 fixed 模态锁进抽屉宽度），一律用 left/right 偏移。
    assert.doesNotMatch(styleTag.textContent, /data-dshsvc-(sidebar|details)\]\s*\{[^}]*transform/s)
    // 真机第六轮：钉位使 abs 子项包含块=0px grid area，百分比偏移对 0 宽取值失效、
    // 元素被超约束解算推回屏内盖住会话 —— 离屏偏移必须用 vw 长度。
    // 注：-105% 与 sidebar/details 上的 transform 仍全局禁止；悬浮按钮簇的
    // translateX 位移规则（Task A 右移）不在此列 —— 只作用于 34px 小按钮、
    // 不参与离屏布局，故断言收窄到列级。
    assert.doesNotMatch(styleTag.textContent, /-105%|data-dshsvc-(sidebar|details)\]\s*\{[^}]*translateX/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-sidebar\] \{[^}]*left: calc\(-100vw - 24px\) !important/s)
    // 真机第九轮：外壳侧栏内容原生固定 280px；外层拉到 320px 会在右侧造出 40px 空带。
    assert.match(styleTag.textContent, /\[data-dshsvc-sidebar\] \{[^}]*width: min\(100vw, 280px\) !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-sidebar\] \{[^}]*border-right: none !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-details\] \{[^}]*right: calc\(-100vw - 24px\) !important/s)
    // 真机第五轮：详情列移动端永久离屏（官方窄屏本就 0 宽），不得存在「打开态」规则
    assert.doesNotMatch(styleTag.textContent, /:not\(\[data-details-collapsed\]\) \[data-dshsvc-details\]/)
    assert.match(styleTag.textContent, /:not\(\[data-sidebar-collapsed\]\) \[data-dshsvc-sidebar\] \{[^}]*left: 0 !important/s)
    assert.match(styleTag.textContent, /\[role="dialog"\]\[aria-modal="true"\]:not\(\[data-shortcut-modal="sidebar"\]\) \{[^}]*height: 100% !important/s)
    // 模态打开、官方抽屉钮、官方遮罩由 html 状态属性门控，消除全局 body:has(...) 样式重算
    assert.doesNotMatch(styleTag.textContent, /body:has\(/, 'MOBILE_CSS must not use high-cost global body:has(...) selectors')
    assert.match(styleTag.textContent, /html\[data-dshsvc-mobile\]\[data-dshsvc-modal-open\] \[data-dshsvc-fab\] \{[^}]*display: none !important/s)
    assert.match(styleTag.textContent, /html\[data-dshsvc-mobile\]\[data-dshsvc-native-opener\] \[data-dshsvc-fab\] \{[^}]*display: none !important/s)
    assert.match(styleTag.textContent, /html\[data-dshsvc-mobile\]\[data-dshsvc-native-mask\] \[data-dshsvc-backdrop\] \{[^}]*display: none !important/s)
    // 2026-09-15 用户点名：移除底部沉浸把手（常驻小胶囊钮）——DOM/样式/词典全清
    assert.doesNotMatch(styleTag.textContent, /data-dshsvc-handle/)
    assert.match(styleTag.textContent, /\[class\*="VOzbGW_close"\] \{[^}]*position: absolute !important/s)
    assert.doesNotMatch(styleTag.textContent, /\[role="dialog"\] nav \{[^}]*padding: 8px 12px/s)
    // composer 底行收紧间距与左右内边距，移除 flex-wrap: nowrap 强制以兼容官方 observeControlRow 测宽。
    // 0.2.2-alpha.2 起官方测宽会把「差 4px」判成 compact（模型名整块收掉），手机端再让出
    // 内边距 10→8、列距 4→2、trailing 间距 6→4，短名模型（480 档）恢复完整展示。
    assert.match(styleTag.textContent, /\[class\*="uV2eYG_row"\] \{[^}]*padding-left: 8px !important/s)
    assert.match(styleTag.textContent, /\[class\*="uV2eYG_row"\] \{[^}]*column-gap: 2px !important/s)
    assert.match(styleTag.textContent, /\[class\*="uV2eYG_trailing"\] \{ gap: 4px !important; min-width: 0 !important; margin-left: auto !important; \}/)
    assert.doesNotMatch(styleTag.textContent, /\[class\*="uV2eYG_row"\] \{[^}]*flex-wrap: nowrap/s)
    assert.match(styleTag.textContent, /html\[data-dshsvc-mobile\] \[class\*="JObwrW_trigger"\] \{ max-width: 38vw !important; \}/)
    // 真机第八轮：设置关闭钮圆形底衬随钮置顶；工作区侧板开关浮在面板上方。
    assert.match(styleTag.textContent, /\[class\*="VOzbGW_close"\] \{[^}]*border-radius: 999px !important/s)
    assert.match(styleTag.textContent, /\[class\*="nArs4W_toggleButton"\] \{[^}]*z-index: 45 !important/s)
    // 模型选择按钮自适应：官方 DSH（≥0.1.7/0.2.0）已改为 observeControlRow 动态测宽
    // （放得下显示名称，放不下才打 data-model-compact 收成图标），不再由 <=480px 强制覆盖隐藏。
    // 放宽 45cqw 硬限宽，紧凑态下思考程度依然常驻显示。
    assert.doesNotMatch(styleTag.textContent, /\[class\*="_7KE1Ra_triggerLabel"\],\s*html\[data-dshsvc-mobile\] \[class\*="_7KE1Ra_triggerEffort"\] \{ display: none !important; \}/)
    assert.doesNotMatch(styleTag.textContent, /@media \(max-width: 480px\) \{\s*html\[data-dshsvc-mobile\] \[class\*="_7KE1Ra_triggerIcon"\] \{ display: block !important; \}/)
    assert.match(styleTag.textContent, /\[class\*="_7KE1Ra_trigger"\] \{[^}]*max-width: none !important/s)
    assert.match(styleTag.textContent, /\[class\*="uV2eYG_row"\]\[data-model-compact\] \[class\*="_7KE1Ra_triggerEffort"\] \{[^}]*display: inline-block !important/s)
    assert.match(styleTag.textContent, /\[class\*="uV2eYG_row"\]\[data-model-compact\] \[class\*="_7KE1Ra_triggerEffort"\] \{[^}]*flex-shrink: 0 !important/s)
    // 移动端模型选择菜单：隐藏搜索框防键盘强行弹起遮挡
    assert.match(styleTag.textContent, /\[class\*="_7KE1Ra_searchRow"\][^}]*display: none !important/s)
    assert.match(styleTag.textContent, /_7KE1Ra_menu"\] > div:has\(> \[role="searchbox"\], > span > \[role="searchbox"\]\):not\(:has\(\[data-dshsvc-main-model-fallback-pane\]\)\)/)
    // 死规则审计（2026-09-15）：0.1.5-rc.2 外壳已无含 toolbar/inputTriggers 的类名
    // （活页面命中 0），两条泛化空转规则清理；"composer" 仍命中（composerSeat）保留。
    assert.doesNotMatch(styleTag.textContent, /\nhtml\[data-dshsvc-mobile\] \[class\*="toolbar" i\]/)
    assert.doesNotMatch(styleTag.textContent, /\nhtml\[data-dshsvc-mobile\] \[class\*="inputTriggers" i\]/)
    assert.match(styleTag.textContent, /\[class\*="composer" i\] \{ min-width: 0 !important; max-width: 100% !important; \}/)
    // 统计条与外部上下文圆环（2026-09-15 / 2026-09-18 用户点名「保证一行可以显示完」）：
    // 0.1.6 官方把上下文圆环移入输入框外部下方的 uV2eYG_dock，与统计胶囊并列。
    // 收紧 uV2eYG_root/dock 间距与内边距，降字号至 11px（≤375px 降至 10px）；官方条目
    // 仍共占一行（列距 3px），子代理累计行独占第二行且行距归零（row-gap 0）。
    assert.match(styleTag.textContent, /\[class\*="uV2eYG_root"\] \{[^}]*padding-left: 8px !important/s)
    assert.match(styleTag.textContent, /\[class\*="uV2eYG_dock"\] \{[^}]*gap: 0 3px !important/s)
    assert.match(styleTag.textContent, /\[class\*="uV2eYG_dock"\] \{[^}]*flex-wrap: wrap !important/s)
    assert.match(styleTag.textContent, /\[class\*="bOPqQW_root"\] \{[^}]*flex-wrap: nowrap !important/s)
    assert.match(styleTag.textContent, /\[class\*="bOPqQW_root"\] \{[^}]*padding-left: 2px !important/s)
    assert.match(styleTag.textContent, /\[class\*="bOPqQW_root"\] \{[^}]*column-gap: 3px !important/s)
    assert.match(styleTag.textContent, /\[class\*="bOPqQW_root"\] \{[^}]*font-size: 11px !important/s)
    assert.doesNotMatch(styleTag.textContent, /\[class\*="bOPqQW_root"\] \{[^}]*flex-wrap: wrap !important/s)
    assert.match(styleTag.textContent, /\[class\*="bOPqQW_root"\] > \* \{ flex: 0 1 auto !important; min-width: 0 !important; \}/)
    // 子项 grow 必须为 0：老宿主（0.1.5-rc.2）这条行是「整行宽 + justify-content:center」，
    // flex-grow 会先吃掉富余宽度，而行内 pill 是 flex-start ⇒ 整组被钉在行左端（「统计是歪的」）。
    assert.doesNotMatch(styleTag.textContent, /\[class\*="bOPqQW_root"\] > \* \{[^}]*flex: 1 1 auto/s)
    // 0.2.1-alpha.1 适配（双模式并存）：官方把统计行拆成活动/用量两个 dock 条目
    // （`id:'activity'`/`'usage'`），**行根 `.root` 被删除**（`bOPqQW_root` 产物归零），
    // 旧的 bOPqQW_root 规则原样保留给老宿主；新宿主里等价于「行内子项」的是条目根
    // —— 带官方新钩子 `data-composer-stat` 的 anchor（`<span data-composer-stat><span.pill>`）。
    // 故新增一条同形约束 + 把新锚纳入 ≤375px 字号阶梯；bOPqQW_pill/label/sep 两版同名继续覆盖。
    assert.match(styleTag.textContent, /html\[data-dshsvc-mobile\] \[data-composer-stat\] \{[^}]*flex: 0 1 auto !important/s)
    assert.match(styleTag.textContent, /html\[data-dshsvc-mobile\] \[data-composer-stat\] \{[^}]*min-width: 0 !important/s)
    assert.match(styleTag.textContent, /@media \(max-width: 375px\) \{[^}]*\[data-composer-stat\][^}]*font-size: 10px !important/s)
    assert.match(styleTag.textContent, /\[class\*="bOPqQW_pill"\] \{[^}]*padding-left: 2px !important/s)
    assert.match(styleTag.textContent, /\[class\*="bOPqQW_pill"\] \{[^}]*font-size: 11px !important/s)
    assert.match(styleTag.textContent, /\[class\*="bOPqQW_label"\] \{[^}]*text-overflow: ellipsis !important/s)
    assert.match(styleTag.textContent, /\[class\*="JObwrW_trigger"\] \{[^}]*font-size: 11px !important/s)
    assert.match(styleTag.textContent, /@media \(max-width: 375px\) \{[^}]*font-size: 10px !important/s)
    const backdrop = bodyEl.children.find((el) => el.attributes.has('data-dshsvc-backdrop'))
    const fab = bodyEl.children.find((el) => el.attributes.has('data-dshsvc-fab'))
    assert.notEqual(backdrop, undefined)
    assert.notEqual(fab, undefined)
    assert.equal(fab.getAttribute('aria-label'), '打开侧栏菜单')
    assert.match(fab.style.left, /safe-area-inset-left/)
    assert.match(fab.style.top, /safe-area-inset-top/)
    assert.equal(fab.style.width, '32px')
    assert.ok(fab.innerHTML.includes('<svg'), 'drawer toggle must render an icon, not text')
    // 初始折叠：抽屉关 → backdrop 藏、FAB 显
    assert.equal(backdrop.style.display, 'none')
    assert.equal(fab.style.display, 'flex')

    // 真机触屏短按会派发 pointerdown → pointerup → click；无论 click 延迟多久，
    // 同一手势都只能翻转一次。旧实现以 350ms 时间窗区分回声，主线程忙时 click
    // 晚到就二次翻转，短按看起来打不开、长按取消 click 反而能打开。
    let now = 10_000
    Date.now = () => now
    fab.dispatch('pointerdown', { pointerType: 'touch', button: 0 })
    now += 500
    fab.dispatch('click', { detail: 1 })
    assert.equal(layoutCalls.toggleSidebar, 1)
    frame.removeAttribute('data-sidebar-collapsed')
    observerInstance([], () => {})
    assert.equal(backdrop.style.display, 'block')
    assert.equal(fab.style.display, 'none', 'open drawer must hide the fab (close via native toggle / scrim tap)')
    assert.equal(fab.getAttribute('aria-label'), '打开侧栏菜单')

    // 侧栏内容层不得再代理关闭。原生右上角按钮自身先 toggle，若事件冒泡到
    // sidebarCol 又 toggle 一次，就会关闭后立即重开；普通条目点击也不该被劫持。
    sidebarCol.dispatch('click')
    assert.equal(layoutCalls.toggleSidebar, 1)

    // backdrop 点击：抽屉开着时收抽屉
    frame.removeAttribute('data-sidebar-collapsed')
    observerInstance([], () => {})
    backdrop.dispatch('click')
    assert.equal(layoutCalls.toggleSidebar, 2)

    // 只有详情列场景：移动端详情列永久离屏，引擎自愈式 closeDetails，backdrop 不参与
    frame.setAttribute('data-sidebar-collapsed', '')
    frame.removeAttribute('data-details-collapsed')
    observerInstance([], () => {})
    assert.equal(layoutCalls.closeDetails, 1)
    assert.equal(backdrop.style.display, 'none')

    // 功能开关热关闭：全量卸载
    await renderer.setFeature?.('mobileAdaptation', false)
    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), false)
    assert.equal(head.children.some((el) => el.dataset?.pluginCss === '@gehennawu/dsh-service/mobile.css'), false)
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-fab')), false)
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-backdrop')), false)
    assert.equal(frame.attributes.has('data-dshsvc-frame'), false)
    assert.equal(sidebarCol.attributes.has('data-dshsvc-sidebar'), false)
    assert.equal(centerCol.attributes.has('data-dshsvc-center'), false)

    // 热重开即时恢复
    await renderer.setFeature?.('mobileAdaptation', true)
    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), true)
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-fab')), true)
    assert.equal(frame.attributes.has('data-dshsvc-frame'), true)

    // 回到宽视口 → 再次卸载
    narrowViewport = false
    for (const listener of mediaListeners) listener()
    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), false)
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-fab')), false)
  } finally {
    Date.now = realDateNow
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})

test('maintenance narrow layouts and touch targets do not depend on the optional mobile adaptation feature', async () => {
  const applySource = await readFile(new URL('../src/client/apply.js', import.meta.url), 'utf8')
  assert.match(applySource, /\[data-testid="sessions-overview"\]\{container-type:inline-size;container-name:dshsvc-sessions-overview\}/)
  assert.match(applySource, /@container dshsvc-sessions-overview \(min-width:262px\) and \(width < 399px\)\{\[data-dshsvc-root\] \[data-testid="sessions-metrics"\]>:last-child:nth-child\(odd\)\{grid-column:1\/-1\}\}/)
  assert.match(applySource, /@container dshsvc-sessions-overview \(min-width:536px\) and \(width < 673px\)\{\[data-dshsvc-root\] \[data-testid="sessions-metrics"\]>:last-child:nth-child\(odd\)\{grid-column:1\/-1\}\}/)
  assert.match(applySource, /\[data-testid="cleanup-system-view"\]\{container-type:inline-size;container-name:dshsvc-cleanup-report\}/)
  assert.equal((applySource.match(/\[data-testid\^="cleanup-detail-toggle-"\]\{min-width:44px!important;min-height:44px!important\}/g) || []).length >= 2, true)
  assert.match(applySource, /@container dshsvc-cleanup-report \(max-width:560px\)\{[^}]*\[data-testid\^="cleanup-detail-toggle-"\]/)
  assert.match(applySource, /@container dshsvc-restart \(width < 718px\)\{[^}]*\.dshsvc-restart-check\{border-inline-start:0!important;padding-inline-start:0!important/)
  assert.match(applySource, /\.dshsvc-backup-meta-sep\{display:inline\}/)
})

test('mobile adaptation 0.1.5 rightbar mode: official rightbar drives the right drawer while legacy details stays retired', async () => {
  // 0.1.5 影响报告 §4：官方 layout 移除 Details 列（openDetails/closeDetails、
  // data-details-collapsed、detailsCol 全部消失），改为 rightbarCol + data-rightbar-*。
  // 引擎按 layout 服务能力判形态：新宿主右缘手势驱动 ctx.layout.openRightbar/closeRightbar，
  // FAB 随 rightbarOpen 让位；旧宿主 data-details-collapsed 语义原样保留（双形态）。
  class FakeElement {
    constructor(tag) {
      this.tagName = tag
      this.children = []
      this.attributes = new Map()
      this.style = {}
      this.dataset = {}
      this.parentNode = null
      this.className = ''
      this.listeners = new Map()
      this.scrollWidth = 0
      this.clientWidth = 0
    }
    get isConnected() {
      let node = this
      while (node.parentNode !== null) node = node.parentNode
      return node === root
    }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child }
    remove() {
      if (this.parentNode === null) return
      const index = this.parentNode.children.indexOf(this)
      if (index >= 0) this.parentNode.children.splice(index, 1)
      this.parentNode = null
    }
    setAttribute(name, value) { this.attributes.set(name, String(value)) }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null }
    hasAttribute(name) { return this.attributes.has(name) }
    removeAttribute(name) { this.attributes.delete(name) }
    addEventListener(type, handler) { (this.listeners.get(type) || this.listeners.set(type, new Set()).get(type)).add(handler) }
    dispatch(type, event) { for (const handler of this.listeners.get(type) || []) handler(event || {}) }
    click() { this.dispatch('click', {}) }
  }
  const matchesSelector = (el, selector) => {
    for (const part of selector.split(',')) {
      const pairs = part.trim().match(/\[([a-z-]+)(?:="([^"]*)")?\]/gi)
      if (pairs === null) continue
      if (pairs.join('') !== part.trim()) continue
      const ok = pairs.every((pair) => {
        const m = /^\[([a-z-]+)(?:="([^"]*)")?\]$/i.exec(pair)
        if (m === null) return false
        if (m[2] === undefined) return el.attributes.has(m[1])
        return el.attributes.get(m[1]) === m[2]
      })
      if (ok) return true
    }
    return false
  }
  const walk = (node, visit_) => { visit_(node); for (const child of node.children) walk(child, visit_) }

  const root = new FakeElement('#root')
  const head = new FakeElement('head'); root.appendChild(head)
  const bodyEl = new FakeElement('body'); root.appendChild(bodyEl)
  const htmlEl = new FakeElement('html'); root.appendChild(htmlEl)

  // 0.1.5 外壳骨架：frame（侧栏/右栏均折叠态）+ rightbarCol 三栏 + overlay 子层。
  // 刻意不带 data-details-collapsed 与 detailsCol——旧代码在此会读出 detailsOpen 恒真。
  const frame = new FakeElement('div')
  frame.className = 'f_frame'
  frame.setAttribute('data-sidebar-collapsed', '')
  frame.setAttribute('data-rightbar-collapsed', '')
  const sidebarCol = new FakeElement('div'); sidebarCol.className = 'f_sidebarCol'
  const centerCol = new FakeElement('div'); centerCol.className = 'f_centerCol'
  const rightbarCol = new FakeElement('div'); rightbarCol.className = 'f_rightbarCol'; rightbarCol.setAttribute('data-rightbar-col', '')
  const overlayLayer = new FakeElement('div'); overlayLayer.setAttribute('data-shell-overlay', '')
  for (const el of [sidebarCol, centerCol, rightbarCol, overlayLayer]) frame.appendChild(el)
  bodyEl.appendChild(frame)

  // 官方右栏展开与收起组件夹具：折叠时挂载 expand 钮，展开时挂载 panel 与 toggle 钮
  const expandBtn = new FakeElement('button'); expandBtn.setAttribute('data-sidebar-right-expand', '')
  const toggleBtn = new FakeElement('button'); toggleBtn.setAttribute('data-sidebar-right-toggle', '')
  const rightbarPanel = new FakeElement('div'); rightbarPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
  rightbarPanel.setAttribute('data-sidebar-right-open', '')
  rightbarPanel.appendChild(toggleBtn)
  bodyEl.appendChild(expandBtn)
  expandBtn.addEventListener('click', () => { layoutCalls.openRightbar.push([false, true]) })
  toggleBtn.addEventListener('click', () => { layoutCalls.closeRightbar += 1 })

  const observerCallbacks = []
  const observeCalls = []
  class FakeMutationObserver {
    constructor(callback) { observerCallbacks.push(callback) }
    observe(target, options) { observeCalls.push({ target, options }) }
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    documentElement: htmlEl,
    head,
    body: bodyEl,
    createElement: (tag) => new FakeElement(tag),
    querySelector(selector) {
      let found = null
      walk(root, (el) => { if (found === null && matchesSelector(el, selector)) found = el })
      return found
    },
    querySelectorAll(selector) {
      const found = []
      walk(root, (el) => { if (matchesSelector(el, selector)) found.push(el) })
      return found
    },
  }

  const layoutCalls = { toggleSidebar: 0, openRightbar: [], closeRightbar: 0 }
  const rpc = async (_channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.5-rc.1', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true, upstreamManaged: false } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }

  try {
    const renderer = createRenderer(rpc, { featureSettings: { mobileAdaptation: true }, services: { layout: {
      toggleSidebar() { layoutCalls.toggleSidebar += 1 },
      openRightbar(track, fullscreen) { layoutCalls.openRightbar.push([track, fullscreen]) },
      closeRightbar() { layoutCalls.closeRightbar += 1 },
    } } })
    globalThis.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
    globalThis.window.innerWidth = 390
    globalThis.window.location = { search: '?dshsvc-mobile-debug=1', reload() {} }
    const windowListeners = new Map()
    globalThis.window.addEventListener = (type, handler) => {
      ;(windowListeners.get(type) || windowListeners.set(type, new Set()).get(type)).add(handler)
    }
    globalThis.window.removeEventListener = (type, handler) => { windowListeners.get(type)?.delete(handler) }
    globalThis.getComputedStyle = () => ({ overflowX: 'hidden' })
    await renderer.load()

    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), true)
    const fab = bodyEl.children.find((el) => el.attributes.has('data-dshsvc-fab'))
    assert.notEqual(fab, undefined)
    const chipText = () => {
      const chip = bodyEl.children.find((el) => el.attributes.has('data-dshsvc-debug'))
      return chip !== undefined && chip.textContent !== undefined ? chip.textContent : ''
    }
    const sync = () => observerCallbacks[observerCallbacks.length - 1]([], () => {})
    const touchAt = (x, y) => ({ touches: [{ clientX: x, clientY: y }], target: null })

    // frame 观察者订阅 data-rightbar-collapsed（右栏开合主驱动）
    const frameObserve = observeCalls.map((entry) => entry.options).find((options) => Array.isArray(options?.attributeFilter) && options.attributeFilter.includes('data-rightbar-collapsed'))
    assert.notEqual(frameObserve, undefined, 'the frame observer must track data-rightbar-collapsed')

    // 双关闭态：FAB 可见；新形态下 detailsOpen 恒关（frame 无 data-details-collapsed 不再误报常开）
    assert.equal(fab.style.display, 'flex')
    assert.match(chipText(), /预览列 关/)
    assert.match(chipText(), /右栏 关/)

    // —— 1. 右缘左滑开官方右栏：openRightbar(false, true)（窄屏浮层全屏语义）——
    htmlEl.dispatch('touchstart', touchAt(388, 300))
    htmlEl.dispatch('touchmove', touchAt(360, 298))
    htmlEl.dispatch('touchmove', touchAt(326, 298))
    assert.deepEqual(layoutCalls.openRightbar, [[false, true]], 'right-edge leftward swipe opens the official rightbar in fullscreen-float mode')
    assert.match(chipText(), /右开/)
    expandBtn.remove()
    bodyEl.appendChild(rightbarPanel)
    frame.removeAttribute('data-rightbar-collapsed')
    sync()
    assert.equal(fab.style.display, 'none', 'official rightbar open must hide the fab')
    assert.match(chipText(), /右栏 开/)

    // —— 2. 右栏开着：任意起点右往左滑关闭 closeRightbar ——
    htmlEl.dispatch('touchstart', touchAt(120, 300))
    htmlEl.dispatch('touchmove', touchAt(185, 300))
    assert.equal(layoutCalls.closeRightbar, 1, 'rightward swipe anywhere closes the open official rightbar')
    rightbarPanel.remove()
    bodyEl.appendChild(expandBtn)
    frame.setAttribute('data-rightbar-collapsed', '')
    sync()
    assert.equal(fab.style.display, 'flex')

    // —— 3. 左抽屉语义不受影响 ——
    htmlEl.dispatch('touchstart', touchAt(6, 300))
    htmlEl.dispatch('touchmove', touchAt(64, 302))
    assert.equal(layoutCalls.toggleSidebar, 1, 'left drawer gestures are untouched in rightbar mode')

    // —— 4. 卸载对称：data-dshsvc-rightbar 标记随手势件一起摘除 ——
    await renderer.setFeature('mobileAdaptation', false)
    assert.equal(frame.attributes.has('data-dshsvc-rightbar'), false, 'rightbar markers are removed on teardown')
    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), false)
  } finally {
    delete globalThis.MutationObserver
    delete globalThis.document
    delete globalThis.window.matchMedia
    delete globalThis.window.innerWidth
    delete globalThis.window.location
    delete globalThis.window.addEventListener
    delete globalThis.window.removeEventListener
    delete globalThis.getComputedStyle
  }
})

test('mobile adaptation debug chip renders diagnostics and counts JS errors only with the debug param', async () => {
  class FakeElement {
    constructor(tag) {
      this.tagName = tag; this.children = []; this.attributes = new Map()
      this.style = {}; this.dataset = {}; this.parentNode = null; this.className = ''; this.listeners = new Map()
    }
    get isConnected() { let n = this; while (n.parentNode !== null) n = n.parentNode; return n === rootNode }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c }
    remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null } }
    setAttribute(k, v) { this.attributes.set(k, String(v)) }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null }
    hasAttribute(k) { return this.attributes.has(k) }
    removeAttribute(k) { this.attributes.delete(k) }
    addEventListener(t, h) { (this.listeners.get(t) || this.listeners.set(t, new Set()).get(t)).add(h) }
    removeEventListener(t, h) { this.listeners.get(t)?.delete(h) }
    dispatch(t) { for (const h of this.listeners.get(t) || []) h({}) }
  }
  const rootNode = new FakeElement('#root')
  const head = new FakeElement('head'); rootNode.appendChild(head)
  const bodyEl = new FakeElement('body'); rootNode.appendChild(bodyEl)
  const htmlEl = new FakeElement('html'); rootNode.appendChild(htmlEl)
  const frame = new FakeElement('div'); frame.className = 'pI_x6G_frame'; frame.setAttribute('data-sidebar-collapsed', '')
  const sidebarCol = new FakeElement('div'); sidebarCol.className = 'sidebarCol'; frame.appendChild(sidebarCol)
  const centerCol = new FakeElement('div'); centerCol.className = 'centerCol'; frame.appendChild(centerCol)
  const detailsCol = new FakeElement('div'); detailsCol.className = 'detailsCol'; frame.appendChild(detailsCol)
  const overlayLayer = new FakeElement('div'); overlayLayer.setAttribute('data-shell-overlay', ''); frame.appendChild(overlayLayer)
  bodyEl.appendChild(frame)

  class FakeMutationObserver { constructor() {} observe() {} disconnect() {} }
  globalThis.MutationObserver = FakeMutationObserver
  const windowListeners = new Map()
  globalThis.document = {
    documentElement: htmlEl, head, body: bodyEl,
    createElement: (tag) => new FakeElement(tag),
    querySelector(selector) {
      let found = null
      const scan = (node) => { if (found === null && node.attributes?.has?.(selector.replace(/[[\]]/g, ''))) found = node; for (const c of node.children || []) scan(c) }
      scan(rootNode)
      return found
    },
    querySelectorAll() { return [] },
  }
  const rpc = async (_channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }
  try {
    const renderer = createRenderer(rpc, { featureSettings: { mobileAdaptation: true }, services: { layout: { toggleSidebar() {}, closeDetails() {} } } })
    globalThis.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
    globalThis.window.addEventListener = (type, handler) => { (windowListeners.get(type) || windowListeners.set(type, new Set()).get(type)).add(handler) }
    globalThis.window.removeEventListener = (type, handler) => { windowListeners.get(type)?.delete(handler) }
    globalThis.window.location = { search: '?dshsvc-mobile-debug=1', reload() {} }
    await renderer.load()
    const chip = bodyEl.children.find((el) => el.attributes.has('data-dshsvc-debug'))
    assert.notEqual(chip, undefined, 'debug param must mount the diagnostics chip')
    assert.equal(chip.title, '移动端诊断')
    assert.match(chip.textContent, /视口/)
    assert.match(chip.textContent, /JS 错误 0/)

    windowListeners.get('error').forEach((handler) => handler(new Error('boom')))
    windowListeners.get('error').forEach((handler) => handler(new Error('boom again')))
    assert.match(chip.textContent, /JS 错误 2/)
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
    delete globalThis.window.location.search
  }
})

test('mobile adaptation survives cold narrow load before the shell frame mounts', async () => {
  // 真机反馈第二轮根因：手机直接窄屏冷加载时 AppFrame 尚未挂载，
  // 引擎激活那一刻找不到 [data-shell-overlay] → 抽屉件全没建、官方 rail 残留。
  class FakeElement {
    constructor(tag) {
      this.tagName = tag; this.children = []; this.attributes = new Map()
      this.style = {}; this.dataset = {}; this.parentNode = null; this.className = ''; this.listeners = new Map()
    }
    get isConnected() { let n = this; while (n.parentNode !== null) n = n.parentNode; return n === rootNode }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c }
    remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null } }
    setAttribute(k, v) { this.attributes.set(k, String(v)) }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null }
    hasAttribute(k) { return this.attributes.has(k) }
    removeAttribute(k) { this.attributes.delete(k) }
    addEventListener(t, h) { (this.listeners.get(t) || this.listeners.set(t, new Set()).get(t)).add(h) }
    dispatch(t) { for (const h of this.listeners.get(t) || []) h({}) }
  }
  const rootNode = new FakeElement('#root')
  const head = new FakeElement('head'); rootNode.appendChild(head)
  const bodyEl = new FakeElement('body'); rootNode.appendChild(bodyEl)
  const htmlEl = new FakeElement('html'); rootNode.appendChild(htmlEl)
  // 注意：故意不放外壳骨架 —— 模拟冷加载瞬间

  const observers = []
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this) }
    observe(target, options) { this.target = target; this.options = options }
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    documentElement: htmlEl, head, body: bodyEl,
    createElement: (tag) => new FakeElement(tag),
    querySelector(selector) {
      const bare = selector.replace(/[[\]]/g, '')
      let found = null
      const scan = (node) => {
        if (found === null && node.attributes?.has?.(bare)) found = node
        for (const c of node.children || []) scan(c)
      }
      scan(rootNode)
      return found
    },
    querySelectorAll() { return [] },
  }
  const rpc = async (_channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }
  try {
    let toggles = 0
    const renderer = createRenderer(rpc, { featureSettings: { mobileAdaptation: true }, services: { layout: { toggleSidebar() { toggles += 1 }, closeDetails() {} } } })
    globalThis.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
    await renderer.load()

    // 作用域属性与样式表立即生效，但抽屉件必须缺席、等待骨架
    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), true)
    const styleTag = head.children.find((el) => el.dataset?.pluginCss === '@gehennawu/dsh-service/mobile.css')
    assert.notEqual(styleTag, undefined)
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-fab')), false)
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-backdrop')), false)
    assert.ok(observers.length >= 1, 'engine must watch for the late shell mount')
    const mountObservers = observers.filter((observer) => observer.target === htmlEl && observer.options?.childList === true)
    assert.ok(mountObservers.length >= 1)
    const unrelatedAdded = { nodeType: 1, matches() { return false }, querySelector() { return null } }
    for (const observer of mountObservers) {
      observer.callback([{ type: 'childList', target: htmlEl, addedNodes: [unrelatedAdded], removedNodes: [] }])
    }
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-fab')), false, 'unrelated document additions must not probe for the shell')

    // 外壳此刻才挂载 → 重试观察者补建全部抽屉件并打齐标记
    const frame = new FakeElement('div'); frame.className = 'pI_x6G_frame'
    frame.setAttribute('data-sidebar-collapsed', '')
    frame.setAttribute('data-details-collapsed', '')
    const sidebarCol = new FakeElement('div'); sidebarCol.className = 'pI_x6G_sidebarCol'
    const centerCol = new FakeElement('div'); centerCol.className = 'pI_x6G_centerCol'
    const detailsCol = new FakeElement('div'); detailsCol.className = 'pI_x6G_detailsCol'
    const overlayLayer = new FakeElement('div'); overlayLayer.setAttribute('data-shell-overlay', '')
    for (const el of [sidebarCol, centerCol, detailsCol, overlayLayer]) frame.appendChild(el)
    bodyEl.appendChild(frame)

    const shellAddition = { nodeType: 1, matches() { return false }, querySelector(selector) { return selector === '[data-shell-overlay]' ? overlayLayer : null } }
    for (const observer of mountObservers) {
      observer.callback([{ type: 'childList', target: htmlEl, addedNodes: [shellAddition], removedNodes: [] }])
    }

    assert.equal(frame.attributes.has('data-dshsvc-frame'), true)
    assert.equal(sidebarCol.attributes.has('data-dshsvc-sidebar'), true)
    assert.equal(centerCol.attributes.has('data-dshsvc-center'), true)
    assert.equal(detailsCol.attributes.has('data-dshsvc-details'), true)
    const backdrop = bodyEl.children.find((el) => el.attributes.has('data-dshsvc-backdrop'))
    const fab = bodyEl.children.find((el) => el.attributes.has('data-dshsvc-fab'))
    assert.notEqual(backdrop, undefined)
    assert.notEqual(fab, undefined)
    assert.equal(fab.getAttribute('aria-label'), '打开侧栏菜单')
    assert.equal(fab.style.display, 'flex')
    assert.equal(backdrop.style.display, 'none')

    // 工作区侧板观察器只关注侧板相关变化，聊天区持续输出不能触发 50/400/900ms 的校准链。
    const workspaceObserver = observers.find((observer) => observer.target === bodyEl && observer.options?.attributes === true)
    assert.ok(workspaceObserver)
    assert.deepEqual(workspaceObserver.options.attributeFilter, [
      'class', 'style', 'hidden', 'aria-label', 'role', 'aria-modal',
      'data-phase', 'data-conversation-scroll', 'data-composer-seat',
      'data-sidebar-opener', 'data-sidebar-mask',
      'data-sidebar-right-open', 'data-sidebar-right-expand',
    ])
    const originalSetTimeout = globalThis.setTimeout
    const scheduled = []
    globalThis.setTimeout = (callback, delay) => { scheduled.push({ callback, delay }); return 0 }
    try {
      workspaceObserver.callback([{ type: 'childList', target: centerCol, addedNodes: [unrelatedAdded], removedNodes: [] }])
      assert.deepEqual(scheduled, [], 'unrelated chat mutations must not schedule workspace sync')
      const panelAddition = { nodeType: 1, matches(selector) { return selector.includes('[class*="nArs4W_panel"]') }, querySelector() { return null } }
      workspaceObserver.callback([{ type: 'childList', target: bodyEl, addedNodes: [panelAddition], removedNodes: [] }])
      assert.deepEqual(scheduled.map((entry) => entry.delay), [50, 400, 900])
    } finally {
      globalThis.setTimeout = originalSetTimeout
    }

    // 补建后的交互件功能完整：FAB 开抽屉 → 开着时 FAB 收起（关闭走原生钮/遮罩）
    fab.dispatch('click')
    assert.equal(toggles, 1)
    frame.removeAttribute('data-sidebar-collapsed')
    for (const observer of observers) observer.callback([], () => {})
    assert.equal(fab.style.display, 'none')
    assert.equal(fab.getAttribute('aria-label'), '打开侧栏菜单')
    assert.equal(backdrop.style.display, 'block')

  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})
