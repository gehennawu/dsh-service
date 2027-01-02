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

test('models page renders inside the primary tab, fetches a zero-network snapshot, and lists providers', async () => {
  const { calls, rpc } = models3Fixture()
  const renderer = createRenderer(rpc)
  await renderer.load()
  // 标签在，但进页前没有任何 models3 请求（零网络默认）。
  assert.equal(renderer.hasTest('service-tab-models'), true)
  assert.deepEqual(models3Calls(calls, 'models3-snapshot'), [])
  await openModelsPage(renderer)
  const snapshots = models3Calls(calls, 'models3-snapshot')
  assert.equal(snapshots.length, 1)
  assert.deepEqual(snapshots[0].payload, {}, 'the snapshot endpoint takes no payload')
  assert.equal(renderer.hasTest('models-page'), true)
  assert.equal(renderer.findByTestId('models-tab-providers').props['aria-selected'], 'true')
  assert.equal(renderer.findByTestId('models-tab-subagent').props['aria-selected'], 'false')
  assert.equal(renderer.hasTest('model-providers'), true)
  // 分组按来源重排：内置目录优先，自定义供应商在后（与服务端行序无关）。
  const list = nodeText(renderer.findByTestId('model-provider-list'))
  assert.ok(list.indexOf('内置目录') >= 0 && list.indexOf('自定义供应商') >= 0, 'both source groups are labelled')
  assert.ok(list.indexOf('内置目录') < list.indexOf('Builtin Gateway'), 'the built-in group comes first')
  assert.ok(list.indexOf('Builtin Gateway') < list.indexOf('自定义供应商'), 'built-in rows precede the custom group header')
  assert.ok(list.indexOf('自定义供应商') < list.indexOf('CPA Relay'), 'custom rows follow their group header')
  // 容器尚未测量时，不提前打开任何供应商。
  assert.equal(renderer.findByTestId('model-route-open-cpa').props['aria-current'], false)
  assert.equal(renderer.findByTestId('model-route-open-builtin-gw').props['aria-current'], false)
  assert.equal(renderer.findAllByTestIdPrefix('model-provider-content').length, 0)
  assert.equal(renderer.hasTest('model-route-detail'), false)
  assert.equal(renderer.hasTest('model-provider-sidebar'), false, 'there is no separate sidebar layout')
  // 状态点只表达配置来源，不再渲染运行时/测试散文。
  assert.match(renderer.findByTestId('model-route-open-cpa').props['aria-label'], /配置已保存$/)
  assert.match(renderer.findByTestId('model-route-open-builtin-gw').props['aria-label'], /配置继承目录$/)
  assert.doesNotMatch(renderer.text('settings.section'), /运行时已加载|运行时未加载|尚未做真实调用测试/)
  // 子代理是「模型配置」页的子标签。
  renderer.findByTestId('models-tab-subagent').props.onClick()
  await settle(renderer)
  assert.equal(renderer.findByTestId('models-tab-subagent').props['aria-selected'], 'true')
  assert.equal(renderer.hasTest('subagent-section'), true)
  assert.equal(renderer.hasTest('model-providers'), false, 'switching subpage unmounts the providers panel')
  assert.equal(models3Calls(calls, 'models3-snapshot').length, 1, 'switching subpages does not refetch the snapshot')
})

test('models page explains where to restore fallback when all model features are off', async () => {
  const { calls, rpc } = models3Fixture()
  const renderer = createRenderer(rpc, { featureSettings: { subagentRoute: false, mainModelFallback: false } })
  await renderer.load()
  await openModelsPage(renderer)
  assert.equal(renderer.hasTest('model-providers'), true)
  assert.equal(renderer.hasTest('models-tab-providers'), true)
  assert.equal(renderer.hasTest('models-tab-fallback'), true)
  assert.equal(renderer.hasTest('models-tab-subagent'), false)
  assert.equal(models3Calls(calls, 'subagent-route').length, 0, 'the subagent route is never queried while its feature is off')
})

test('models page gates its providers and subagent subpages independently', async () => {
  // modelCatalog 关、subagentRoute 开：主标签仍在（子代理独立可达），供应商子页消失且零 models3 请求。
  const { calls, rpc } = models3Fixture()
  const renderer = createRenderer(rpc, { featureSettings: { modelCatalog: false, mainModelFallback: false } })
  await renderer.load()
  assert.equal(renderer.hasTest('service-tab-models'), true, 'closing model editing must not hide the still-enabled subagent routing')
  await openModelsPage(renderer)
  assert.equal(renderer.hasTest('models-page'), true)
  assert.equal(renderer.hasTest('model-providers'), false, 'the disabled providers subpage is removed')
  assert.equal(renderer.hasTest('models-tab-providers'), false, 'a single remaining subpage renders without the sub-tab bar')
  assert.equal(renderer.hasTest('subagent-section'), true, 'the subagent subpage owns the page')
  assert.equal(calls.some((call) => call.endpoint.startsWith('models3-')), false, 'a disabled providers subpage never fetches its endpoints')
  // 关闭供应商和子代理后，回退总开关仍可用。
  const off = models3Fixture()
  const offRenderer = createRenderer(off.rpc, { featureSettings: { modelCatalog: false, subagentRoute: false, mainModelFallback: false } })
  await offRenderer.load()
  assert.equal(offRenderer.hasTest('service-tab-models'), true)
  await openModelsPage(offRenderer)
  assert.equal(offRenderer.hasTest('main-model-fallback-master-switch'), false)
  assert.match(offRenderer.text('settings.section'), /可在「插件配置」中重新开启/)
  assert.equal(offRenderer.hasTest('main-model-fallback-switch'), false)
  assert.equal(off.calls.some((call) => call.endpoint.startsWith('models3-') || call.endpoint === 'subagent-route'), false, 'a disabled page never fetches its endpoints')
})

test('models page is one interface with no hidden localStorage mode switch', async () => {
  const { calls, rpc } = models3Fixture()
  const renderer = createRenderer(rpc, { initialStorage: { 'dsh-service-models-workbench': 'legacy' } })
  await renderer.load()
  await openModelsPage(renderer)
  // 浏览器里残留旧的 legacy 标记也不改变默认路径（该键已退役）。
  assert.equal(renderer.hasTest('model-providers'), true)
  assert.equal(models3Calls(calls, 'models3-snapshot').length, 1)
})

test('models page surfaces a failed snapshot and recovers on refresh', async () => {
  let fail = true
  const { calls, rpc } = models3Fixture({ 'models3-snapshot': () => (fail ? rpcError('unknown-endpoint') : { ok: true, value: MODELS3_SNAPSHOT }) })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)
  // 端点缺席不得炸面板：页面照常渲染，只是没有渠道行。
  assert.equal(renderer.hasTest('models-page'), true)
  assert.equal(renderer.findAllByTestIdPrefix('model-route-open-').length, 0)
  assert.match(nodeText(renderer.findByTestId('model-config-error')), /unknown-endpoint/, 'the failure code is surfaced, not swallowed')
  fail = false
  const routesRefresh = renderer.findByTestId('model-routes-refresh')
  assert.match(routesRefresh.props.className, /dshsvc-refresh-btn/)
  assert.doesNotMatch(routesRefresh.props.className, /dshsvc-btn--neutral/)
  assert.ok(routesRefresh.children.some((child) => child?.type === 'svg'), 'model routes refresh uses an SVG glyph')
  routesRefresh.props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-snapshot').length, 2)
  assert.equal(renderer.findAllByTestIdPrefix('model-route-open-').length, 2, 'a successful refresh repopulates the list')
})

test('models page flags an invalid provider ID as it is typed', async () => {
  const { calls, rpc } = models3Fixture()
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)
  renderer.findByTestId('model-route-create').props.onClick()
  await settle(renderer)

  const field = () => byAria(renderer, '渠道标识（小写字母、数字、连字符）')
  const save = () => renderer.findByTestId('model-create-save')
  assert.equal(renderer.hasTest('model-create-id-error'), false, 'opening a blank form does not show an error')
  for (const value of ['CDASD', '1abc', 'a_b', '中文', 'a b', 'abc--def', 'abc-', 'a'.repeat(65)]) {
    field().props.onChange({ target: { value } })
    await settle(renderer)
    assert.equal(field().props['aria-invalid'], true, `flags ${value} before save`)
    const error = renderer.findByTestId('model-create-id-error')
    assert.equal(renderer.findByTestId('model-create-id-feedback').props.id, field().props['aria-describedby'])
    assert.match(nodeText(error), /以小写字母开头/)
    assert.equal(save().props.disabled, true)
  }
  // A complete draft still cannot reach preview, even if the click handler is called directly.
  byAria(renderer, 'API地址').props.onChange({ target: { value: 'https://relay.example/v1' } })
  byAria(renderer, '手动模型 ID（空白或逗号分隔）').props.onChange({ target: { value: 'one' } })
  await settle(renderer)
  await save().props.onClick()
  assert.equal(models3Calls(calls, 'models3-create-preview').length, 0)
  assert.equal(models3Calls(calls, 'models3-create-commit').length, 0)

  field().props.onChange({ target: { value: 'cdasd-2' } })
  await settle(renderer)
  assert.ok(!field().props['aria-invalid'])
  assert.equal(renderer.hasTest('model-create-id-error'), false)
  assert.equal(save().props.disabled, false)

  field().props.onChange({ target: { value: '' } })
  byAria(renderer, '渠道显示名称').props.onChange({ target: { value: 'Draft' } })
  await settle(renderer)
  await save().props.onClick()
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('model-create-id-error')), /请输入渠道标识/)
  assert.equal(models3Calls(calls, 'models3-create-preview').length, 0)
})

test('models page keeps the creation draft and reports the retained credential reference after a partial save', async () => {
  const { rpc } = models3Fixture({
    'models3-create-preview': () => ({ ok: true, value: { planId: 'new' } }),
    'models3-create-commit': () => ({ ok: true, value: { saved: false, credentialStored: true, configurationFailed: true, ref: 'RELAY_KEY_123' } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)
  renderer.findByTestId('model-route-create').props.onClick()
  await settle(renderer)
  for (const [label, value] of [['渠道标识（小写字母、数字、连字符）', 'relay2'], ['API地址', 'https://relay2.example/v1'], ['手动模型 ID（空白或逗号分隔）', 'one'], ['API Key', 'PRIVATE_TEST_VALUE']]) {
    byAria(renderer, label).props.onChange({ target: { value } })
  }
  await settle(renderer)
  await renderer.findByTestId('model-create-save').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-create-route'), true)
  assert.equal(byAria(renderer, 'API Key').props.value, '')
  assert.equal(byAria(renderer, 'API地址').props.value, 'https://relay2.example/v1')
  assert.match(renderer.text('settings.section'), /密钥已写入.*RELAY_KEY_123/)
})

test('models page creates a custom provider through preview and commit, then opens it', async () => {
  let created = false
  const extra = { route: 'relay2', displayName: 'Relay Two', source: 'custom', configured: true, modelCount: 2, runtimeLoaded: true, lastValidation: null }
  const { calls, rpc } = models3Fixture({
    'models3-snapshot': () => ({ ok: true, value: { ...MODELS3_SNAPSHOT, routes: created ? [...MODELS3_SNAPSHOT.routes, extra] : MODELS3_SNAPSHOT.routes } }),
    'models3-create-preview': (payload) => ({ ok: true, value: { planId: 'plan-create', route: payload.route, profile: {}, credentialStored: !!payload.key } }),
    'models3-create-commit': () => { created = true; return { ok: true, value: { route: 'relay2', saved: true, undoable: true, credentialValueRestored: false } } },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)
  renderer.findByTestId('model-route-create').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-create-route'), true)
  // 当前界面不再渲染任何「创建不会探测/不会写密钥」的边界散文卡片。
  assert.doesNotMatch(renderer.text('settings.section'), /创建不会探测渠道或写入密钥/)
  assert.doesNotMatch(renderer.text('settings.section'), /只有点击才使用当前渠道凭据在线发现/)
  // 进入创建页不触网：没有发现/凭据/打开请求。
  assert.equal(models3Calls(calls, 'models3-discover').length, 0)
  assert.equal(models3Calls(calls, 'models3-credential-preview').length, 0)
  byAria(renderer, '渠道标识（小写字母、数字、连字符）').props.onChange({ target: { value: 'relay2' } })
  byAria(renderer, '渠道显示名称').props.onChange({ target: { value: 'Relay Two' } })
  byAria(renderer, 'API地址').props.onChange({ target: { value: 'https://relay2.example/v1' } })
  byAria(renderer, '手动模型 ID（空白或逗号分隔）').props.onChange({ target: { value: 'one, two one' } })
  await settle(renderer)
  renderer.findByTestId('model-create-save').props.onClick()
  await settle(renderer)
  const preview = models3Calls(calls, 'models3-create-preview')
  assert.equal(preview.length, 1)
  assert.deepEqual(preview[0].payload, {
    route: 'relay2',
    profile: { displayName: 'Relay Two', api: 'openai-completions', baseURL: 'https://relay2.example/v1', models: [{ id: 'one' }, { id: 'two' }] },
  }, 'manual ids are de-duplicated into the preview payload')
  const commit = models3Calls(calls, 'models3-create-commit')
  assert.equal(commit.length, 1, 'the write happens only after the explicit preview')
  assert.deepEqual(commit[0].payload, { planId: 'plan-create' })
  // 创建成功后回到首页并展开新渠道（宿主快照已包含它）。
  assert.equal(renderer.hasTest('model-create-route'), false)
  assert.equal(renderer.findByTestId('model-route-open-relay2').props['aria-current'], true)
  assert.equal(renderer.hasTest('model-route-detail'), true)
  assert.match(renderer.text('settings.section'), /Relay Two/)
})

test('models page offers template dropdown, candidate models unchecked by default, and left nav shortcut switch', async () => {
  const { calls, rpc } = models3Fixture({
    'models3-create-preview': (payload) => ({ ok: true, value: { planId: 'plan-create-tmpl', route: payload.route, profile: {}, credentialStored: !!payload.key } }),
    'models3-create-commit': () => ({ ok: true, value: { route: 'tmpl-ai', saved: true, undoable: true, credentialValueRestored: false } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)

  assert.equal(renderer.hasTest('models-nav-switch'), false)
  await openSettingsShortcuts(renderer)
  assert.equal(renderer.hasTest('models-nav-switch'), true)
  assert.equal(renderer.findByTestId('models-nav-switch').props['aria-checked'], 'false')
  const navVersionBefore = renderer.slots.getVersion('settings.section')
  renderer.findByTestId('models-nav-switch').props.onClick()
  await settle(renderer)
  assert.equal(renderer.findByTestId('models-nav-switch').props['aria-checked'], 'true')
  assert.ok(renderer.slots.getVersion('settings.section') > navVersionBefore, 'turning on the left-nav entry still registers the section')
  await openModelsPage(renderer)

  // 2. 添加渠道：模板下拉框带出身份与候选模型
  renderer.findByTestId('model-route-create').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-create-template'), true)
  renderer.findByTestId('model-create-template').props.onChange({ target: { value: 'tmpl-ai' } })
  await settle(renderer)
  assert.equal(byAria(renderer, '渠道标识（小写字母、数字、连字符）').props.value, 'tmpl-ai')
  assert.equal(byAria(renderer, '渠道显示名称').props.value, 'Template AI')
  assert.equal(byAria(renderer, 'API地址').props.value, 'https://api.template.ai/v1')

  // 3. 候选模型默认全部不勾选
  assert.match(renderer.text('settings.section'), /选择模型/)
  const t1Checkbox = labelCheckbox(renderer, 't1')
  const t2Checkbox = labelCheckbox(renderer, 't2')
  assert.equal(t1Checkbox.props.checked, false, 'candidate models are NOT checked by default')
  assert.equal(t2Checkbox.props.checked, false, 'candidate models are NOT checked by default')

  // 4. 未勾选任何模型时保存：提示错误，不发出 preview
  renderer.findByTestId('model-create-save').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-create-preview').length, 0, 'blocks write when zero models are selected')
  assert.match(renderer.text('settings.section'), /请至少勾选或输入一个模型/)

  // 5. 勾选 t1、输入密钥后保存：只写勾选项与密钥
  t1Checkbox.props.onChange({ target: { checked: true } })
  byAria(renderer, 'API Key').props.onChange({ target: { value: 'my-tmpl-key' } })
  await settle(renderer)
  renderer.findByTestId('model-create-save').props.onClick()
  await settle(renderer)
  const preview = models3Calls(calls, 'models3-create-preview')
  assert.equal(preview.length, 1)
  assert.deepEqual(preview[0].payload, {
    route: 'tmpl-ai',
    profile: { displayName: 'Template AI', api: 'openai-completions', baseURL: 'https://api.template.ai/v1', models: [{ id: 't1' }] },
    key: 'my-tmpl-key',
  })
})

test('Gemini creation follows host protocol capabilities and requires a key without automatic discovery', async () => {
  for (const supported of [false, true]) {
    const protocols = [...MODELS3_SCHEMA.protocols, ...(supported ? ['google-generative-ai'] : [])]
    const { calls, rpc } = models3Fixture({
      'models3-snapshot': () => ({ ok: true, value: { ...MODELS3_SNAPSHOT, protocols } }),
      'models3-create-preview': () => ({ ok: true, value: { planId: 'google-create' } }),
    })
    const renderer = createRenderer(rpc)
    await renderer.load()
    await openModelsPage(renderer)
    renderer.findByTestId('model-route-create').props.onClick()
    await settle(renderer)
    const api = byAria(renderer, '协议')
    assert.equal(nodeText(api).includes('google-generative-ai'), supported)
    api.props.onChange({ target: { value: 'google-generative-ai' } })
    byAria(renderer, '渠道标识（小写字母、数字、连字符）').props.onChange({ target: { value: 'google-test' } })
    byAria(renderer, '手动模型 ID（空白或逗号分隔）').props.onChange({ target: { value: 'gemini-test' } })
    await settle(renderer)
    assert.match(byAria(renderer, 'API地址').props.placeholder, /v1beta/)
    assert.equal(renderer.hasTest('model-create-gemini-hint'), true)
    assert.equal(models3Calls(calls, 'models3-discover').length, 0)
    renderer.findByTestId('model-create-save').props.onClick()
    await settle(renderer)
    assert.equal(models3Calls(calls, 'models3-create-preview').length, 0)
    assert.match(nodeText(renderer.findByTestId('model-config-error')), supported ? /API Key/ : /当前宿主不支持/)
    if (supported) {
      byAria(renderer, 'API Key').props.onChange({ target: { value: 'fixture-key' } })
      await settle(renderer)
      renderer.findByTestId('model-create-save').props.onClick()
      await settle(renderer)
      assert.equal(models3Calls(calls, 'models3-create-preview')[0].payload.profile.api, 'google-generative-ai')
    }
  }
})

test('Gemini model editor offers four fixed reasoning wires and preserves legacy maps on unrelated edits', async () => {
  const opened = structuredClone(MODELS3_OPEN_CPA)
  opened.profile.api = 'google-generative-ai'
  opened.profile.models[0].reasoningEfforts = { high: 'HIGH', max: 'unsupported-old-wire' }
  const { calls, rpc } = models3Fixture({ 'models3-open': () => ({ ok: true, value: opened }) })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, opened.profile.models[0].id)
  assert.equal(renderer.hasTest('model-gemini-reasoning-hint'), true)
  assert.equal(renderer.hasTest('model-gemini-legacy-wire'), true)
  for (const level of ['minimal', 'low', 'medium', 'high']) assert.equal(renderer.hasTest('models-effort-' + level), true)
  for (const level of ['xhigh', 'max']) assert.equal(renderer.hasTest('models-effort-' + level), false)
  assert.equal(renderer.findByTestId('model-wire-high').props.readOnly, true)
  assert.equal(renderer.findByTestId('model-wire-max').props.value, 'unsupported-old-wire')
  assert.equal(models3Calls(calls, 'models3-save-model-preview').length, 0)
})

test('mixed-protocol catalogs surface the route-level api override hint in create and edit views', async () => {
  const AZURE_TMPL = { id: 'tmpl-ai', name: 'Template AI', api: 'azure-openai-responses', baseURL: '', apis: ['azure-openai-responses', 'openai-completions'], models: [{ id: 't1', name: 'T1' }, { id: 't2', name: 'T2' }] }

  // 创建视图：选中混合协议模板时提示，切回自定义消失。
  const createFixture = models3Fixture({
    'models3-snapshot': () => ({ ok: true, value: { ...MODELS3_SNAPSHOT, templates: [AZURE_TMPL] } }),
  })
  const createView = createRenderer(createFixture.rpc)
  await createView.load()
  await openModelsPage(createView)
  createView.findByTestId('model-route-create').props.onClick()
  await settle(createView)
  assert.equal(createView.hasTest('model-create-mixed-api-hint'), false, 'custom template shows no hint')
  createView.findByTestId('model-create-template').props.onChange({ target: { value: 'tmpl-ai' } })
  await settle(createView)
  assert.match(nodeText(createView.findByTestId('model-create-mixed-api-hint')), /azure-openai-responses, openai-completions/)
  assert.match(nodeText(createView.findByTestId('model-create-mixed-api-hint')), /覆盖/)

  // 编辑视图：宿主对混合目录内置渠道下发 catalogApis，路由编辑器提示。
  const edit = models3Fixture({
    'models3-open': (payload) => ({
      ok: true,
      value: payload.route === 'builtin-gw'
        ? { ...MODELS3_OPEN_BUILTIN, builtin: true, catalogApis: ['azure-openai-responses', 'openai-completions'] }
        : MODELS3_OPEN_CPA,
    }),
  })
  const editRenderer = createRenderer(edit.rpc)
  await editRenderer.load()
  await openModelsRoute(editRenderer, 'builtin-gw')
  assert.match(nodeText(editRenderer.findByTestId('model-mixed-api-hint')), /azure-openai-responses/)

  // 单协议目录不下发 catalogApis ⇒ 无提示（CPA 渠道为自定义形态，直接断言无该 testid）。
  await openModelsRoute(editRenderer, 'cpa')
  assert.equal(editRenderer.hasTest('model-mixed-api-hint'), false)
})

test('models page create view searches long template candidate lists', async () => {
  const models = Array.from({ length: 8 }, (_, index) => ({ id: 'tmpl-' + String(index + 1).padStart(2, '0'), name: 'Template ' + (index + 1) }))
  const many = { id: 'tmpl-many', name: 'Template Many', api: 'openai-completions', baseURL: 'https://many.example/v1', models }
  const { calls, rpc } = models3Fixture({
    'models3-snapshot': () => ({ ok: true, value: { ...MODELS3_SNAPSHOT, templates: [...MODELS3_SNAPSHOT.templates, many] } }),
    'models3-create-preview': (payload) => ({ ok: true, value: { planId: 'plan-create-search', route: payload.route, profile: {} } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)
  renderer.findByTestId('model-route-create').props.onClick()
  await settle(renderer)
  // 候选不多时不占一行搜索；长候选清单（>5）才渲染搜索框。
  renderer.findByTestId('model-create-template').props.onChange({ target: { value: 'tmpl-ai' } })
  await settle(renderer)
  assert.equal(renderer.hasTest('model-create-search'), false, 'short candidate lists stay compact')
  renderer.findByTestId('model-create-template').props.onChange({ target: { value: 'tmpl-many' } })
  await settle(renderer)
  assert.equal(renderer.hasTest('model-create-search'), true, 'long candidate lists expose search')
  // 过滤只留匹配候选；无匹配时给出可见提示而不是空白滚动区。
  renderer.findByTestId('model-create-search').props.onChange({ target: { value: 'tmpl-03' } })
  await settle(renderer)
  assert.equal(renderer.findNode((node) => node.type === 'label' && nodeText(node).includes('tmpl-04')), undefined)
  assert.equal(renderer.hasTest('model-create-no-match'), false)
  renderer.findByTestId('model-create-search').props.onChange({ target: { value: 'no-such-model' } })
  await settle(renderer)
  assert.equal(renderer.hasTest('model-create-no-match'), true)
  // 回到匹配项后“选择所有”只作用于可见候选；已勾选项不会被后续过滤掉。
  renderer.findByTestId('model-create-search').props.onChange({ target: { value: 'tmpl-03' } })
  await settle(renderer)
  renderer.findButton('选择所有未添加项').props.onClick()
  await settle(renderer)
  renderer.findByTestId('model-create-search').props.onChange({ target: { value: 'tmpl-07' } })
  await settle(renderer)
  renderer.findButton('选择所有未添加项').props.onClick()
  await settle(renderer)
  renderer.findByTestId('model-create-search').props.onChange({ target: { value: '' } })
  await settle(renderer)
  // 并集语义：先前过滤下勾选的 tmpl-03 仍在，后一次只看得到 tmpl-07；未点的 tmpl-04 不受影响。
  assert.equal(labelCheckbox(renderer, 'tmpl-03').props.checked, true)
  assert.equal(labelCheckbox(renderer, 'tmpl-07').props.checked, true)
  assert.equal(labelCheckbox(renderer, 'tmpl-04').props.checked, false)
  renderer.findByTestId('model-create-save').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-create-preview')[0].payload.profile.models, [{ id: 'tmpl-03' }, { id: 'tmpl-07' }])
})

test('models page create view searches on-demand discovered candidates', async () => {
  const candidates = Array.from({ length: 12 }, (_, index) => ({ id: 'disc-' + String(index + 1).padStart(2, '0'), name: 'Discovery ' + (index + 1) }))
  const { calls, rpc } = models3Fixture({
    'models3-discover': () => ({ ok: true, value: { route: 'probe', usedCredential: true, candidates } }),
    'models3-create-preview': (payload) => ({ ok: true, value: { planId: 'plan-discover-search', route: payload.route, profile: {} } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)
  renderer.findByTestId('model-route-create').props.onClick()
  await settle(renderer)
  byAria(renderer, '渠道标识（小写字母、数字、连字符）').props.onChange({ target: { value: 'probe' } })
  byAria(renderer, 'API地址').props.onChange({ target: { value: 'https://probe.example/v1' } })
  await settle(renderer)
  renderer.findByTestId('model-create-discover').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-create-search'), true, 'discovered candidate lists expose search')
  renderer.findByTestId('model-create-search').props.onChange({ target: { value: 'disc-07' } })
  await settle(renderer)
  assert.equal(renderer.findNode((node) => node.type === 'label' && nodeText(node).includes('disc-08')), undefined)
  labelCheckbox(renderer, 'disc-07').props.onChange({ target: { checked: true } })
  await settle(renderer)
  // 重新在线发现会清空搜索词并换回完整候选清单，已勾选项按既有行为保留。
  renderer.findByTestId('model-create-discover').props.onClick()
  await settle(renderer)
  assert.equal(renderer.findByTestId('model-create-search').props.value, '', 'a fresh discovery resets the search term')
  labelCheckbox(renderer, 'disc-08')
  assert.equal(labelCheckbox(renderer, 'disc-07').props.checked, true)
  renderer.findByTestId('model-create-save').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-create-preview')[0].payload.profile.models, [{ id: 'disc-07' }])
})

test('model settings honors every host write scope and falls back to a localized unknown reason', async () => {
  for (const [writeScope, writable] of [...Object.entries(MODEL_WRITE_SCOPES), ['future-layer', false], [undefined, false]]) {
    const access = { writeScope, readOnly: writeScope === undefined }
    const { calls, rpc } = models3Fixture({
      'models3-snapshot': { ok: true, value: { ...MODELS3_SNAPSHOT, ...access } },
      'models3-open': { ok: true, value: { ...MODELS3_OPEN_CPA, ...access } },
      'models3-fill': { ok: true, value: { mode: 'on', groups: [{ key: 'name', field: 'name', path: ['name'], candidates: [{ id: 'n1', value: 'Suggested', source: 'modelparams' }] }], sources: [], readonly: [] } },
    })
    const renderer = createRenderer(rpc)
    await renderer.load()
    await openModelsPage(renderer)
    assert.equal(!!renderer.findByTestId('model-route-create').props.disabled, !writable)
    const reason = Object.hasOwn(MODEL_WRITE_SCOPES, writeScope) ? writeScope : 'unknown'
    if (!writable) {
      assert.equal(renderer.findByTestId('model-write-scope').props['data-write-scope'], reason)
      assert.doesNotMatch(renderer.findByTestId('model-route-create').props.title, /models\.smart\./)
    }
    renderer.findByTestId('model-route-open-cpa').props.onClick(); await settle(renderer)
    assert.equal(renderer.hasTest('model-route-save'), writable)
    if (writable) continue
    assert.equal(renderer.findByTestId('model-write-scope').props['data-write-scope'], reason)
    // 只读页不能再改出永远存不掉的草稿：字段、新建与重命名入口都停用。
    assert.equal(renderer.findByTestId('model-field-baseURL').props.readOnly, true)
    assert.equal(renderer.findByTestId('model-add').props.disabled, true)
    renderer.findByTestId('model-route-menu').props.onClick(); await settle(renderer)
    assert.equal(renderer.findByTestId('model-route-rename').props.disabled, true)
    renderer.findByTestId('model-route-menu').props.onClick(); await settle(renderer)
    await openModelsModel(renderer, 'm1')
    assert.equal(renderer.findByTestId('model-detail-save').props.disabled, true)
    assert.equal(renderer.findByTestId('model-field-name').props.readOnly, true)
    assert.equal(renderer.findByTestId('model-field-contextWindow').props.readOnly, true)
    const toggle = renderer.findByTestId('model-smart-toggle')
    assert.ok(!toggle.props.disabled)
    toggle.props.onClick(); await settle(renderer)
    assert.equal(models3Calls(calls, 'models3-fill').length, 1)
    assert.equal(renderer.hasTest('model-suggestion-name'), true)
    assert.equal(renderer.findByTestId('model-smart-auto-fill').props.disabled, true)
    renderer.findByTestId('model-detail-save').props.onClick(); await settle(renderer)
    assert.equal(models3Calls(calls, 'models3-save-model').length, 0)
  }
})

test('model settings denies discovery selections in read-only mode', async () => {
  const { rpc } = models3Fixture({
    'models3-open': { ok: true, value: { ...MODELS3_OPEN_CPA, writeScope: 'overlay' } },
    'models3-discover': { ok: true, value: { candidates: [{ id: 'm3', name: 'Third' }] } },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  renderer.findByTestId('model-discover').props.onClick(); await settle(renderer)
  assert.equal(deepLabelCheckbox(renderer, 'm3').props.disabled, true)
  assert.equal(deepButton(renderer, '选择所有未添加项').props.disabled, true)
})

for (const refusal of ['changed', 'shared-home', 'overlay', 'unknown']) test(`model settings keeps route drafts but releases leave guard after scope refusal: ${refusal}`, async () => {
  let opens = 0
  const schema = { ...MODELS3_OPEN_CPA.schema, routeCompatKeys: ['requiresToolsWithToolHistory'] }
  const { calls, rpc } = models3Fixture({
    'models3-open': () => ({ ok: true, value: { ...MODELS3_OPEN_CPA, schema, sessionId: `scope-${++opens}`, writeScope: opens === 1 ? 'profile' : 'shared-home', readOnly: opens > 1 } }),
    'models3-save-route': { ok: false, error: `model-config-write-scope-${refusal}` },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  assert.equal(renderer.hasTest('model-write-scope'), false)
  renderer.findByTestId('route-compat-requiresToolsWithToolHistory').props.onChange({ target: { value: 'true' } }); await settle(renderer)
  renderer.findByTestId('model-field-baseURL').props.onChange({ target: { value: 'https://changed.example/v1' } }); await settle(renderer)
  renderer.findByTestId('model-route-save').props.onClick(); await settle(renderer, 3)
  assert.equal(opens, 2, 'a refused layer change re-reads the opened scope')
  assert.equal(renderer.findByTestId('model-write-scope').props['data-write-scope'], 'shared-home')
  assert.equal(renderer.hasTest('model-route-save'), false)
  assert.equal(renderer.findByTestId('model-field-baseURL').props.value, 'https://changed.example/v1')
  assert.equal(renderer.findByTestId('route-compat-requiresToolsWithToolHistory').props.value, 'true')
  assert.equal(renderer.findByTestId('model-route-create').props.disabled, true)
  assert.equal(models3Calls(calls, 'models3-save-route').length, 1)
  renderer.findByTestId('model-route-open-builtin-gw').props.onClick(); await settle(renderer)
  assert.equal(renderer.findByTestId('model-route-open-builtin-gw').props['aria-current'], true)
})

test('model settings uses refreshed read-only session for tests without replacing the model draft', async () => {
  let opens = 0
  const { calls, rpc } = models3Fixture({
    'models3-open': () => ({ ok: true, value: { ...MODELS3_OPEN_CPA, sessionId: `session-${++opens}`, writeScope: opens === 1 ? 'profile' : 'overlay' } }),
    'models3-save-model': rpcError('model-config-write-scope-changed'),
    'models3-test-preview': { ok: false, error: 'test-unavailable' },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  renderer.findByTestId('model-field-name').props.onChange({ target: { value: 'Draft' } }); await settle(renderer)
  renderer.findByTestId('model-detail-save').props.onClick(); await settle(renderer, 3)
  assert.equal(renderer.findByTestId('model-field-name').props.value, 'Draft')
  assert.equal(renderer.findByTestId('model-field-name').props.readOnly, true)
  renderer.findByTestId('model-detail-test').props.onClick(); await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-test-preview')[0].payload.sessionId, 'session-2')
  renderer.findByTestId('model-detail-back').props.onClick(); await settle(renderer)
  assert.equal(renderer.findByTestId('model-add').props.disabled, true)
})

test('model advanced compatibility only sends a host-confirmed named edit', async () => {
  const opened = { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, compat: { hiddenVendorField: true, requiresToolsWithToolHistory: true } }, schema: { ...MODELS3_OPEN_CPA.schema, routeCompatKeys: ['requiresToolsWithToolHistory'] } }
  const { calls, rpc } = models3Fixture({ 'models3-open': () => ({ ok: true, value: opened }) })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  assert.equal(renderer.findByTestId('route-compat-requiresToolsWithToolHistory').props.value, 'true')
  assert.equal(renderer.hasTest('route-compat-hiddenVendorField'), false)
  renderer.findByTestId('route-compat-requiresToolsWithToolHistory').props.onChange({ target: { value: '' } })
  await settle(renderer)
  renderer.findByTestId('model-route-save').props.onClick()
  await settle(renderer)
  const [{ payload }] = models3Calls(calls, 'models3-save-route')
  assert.deepEqual(payload.patch, {})
  assert.deepEqual(payload.compatEdits, { requiresToolsWithToolHistory: null })
})

test('models page route detail edits connection and replaces the key through preview and commit', async () => {
  let credentialCommits = 0
  const { calls, rpc } = models3Fixture({
    'models3-credential-preview': () => ({ ok: true, value: { planId: 'plan-cred', ref: 'CPA_KEY_NEW', shared: false, users: ['cpa'], externalConsumersUnknown: true, configured: false } }),
    'models3-credential-commit': () => {
      credentialCommits += 1
      return credentialCommits === 1
        ? { ok: true, value: { saved: true, credentialStored: true, ref: 'CPA_KEY_NEW', shared: false, undoable: true } }
        : { ok: true, value: { saved: false, credentialStored: true, ref: 'CPA_KEY_NEW', shared: false, configurationFailed: true, undoable: false } }
    },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  assert.deepEqual(models3Calls(calls, 'models3-open')[0].payload, { route: 'cpa' })
  assert.equal(renderer.hasTest('model-route-detail'), true)
  // 连接信息：地址/协议可编辑；密钥标签是「API密钥」，输入框不回显旧值。
  const keyInput = byAria(renderer, 'API密钥')
  assert.equal(keyInput.props.type, 'password')
  assert.equal(keyInput.props.value, '', 'the key field never echoes the old value')
  assert.equal(keyInput.props.placeholder, '留空保持不变，输入新密钥以更换')
  assert.match(renderer.text('settings.section'), /更新密钥/)
  // 不再渲染凭据/发现的边界散文卡片。
  assert.doesNotMatch(renderer.text('settings.section'), /默认分配当前渠道独立凭据引用/)
  assert.doesNotMatch(renderer.text('settings.section'), /只有点击才使用当前渠道凭据在线发现/)

  // 重命名走菜单里的极简弹窗，确认后只改草稿。
  renderer.findByTestId('model-route-menu').props.onClick()
  await settle(renderer)
  renderer.findByTestId('model-route-rename').props.onClick()
  await settle(renderer)
  deepFindAria(renderer, '渠道显示名称').props.onChange({ target: { value: 'CPA Relay MK2' } })
  await settle(renderer)
  deepFindId(renderer, 'model-route-rename-confirm').props.onClick()
  await settle(renderer)
  renderer.findByTestId('model-route-save').props.onClick()
  await settle(renderer)
  const routeSave = models3Calls(calls, 'models3-save-route')
  assert.equal(routeSave.length, 1)
  assert.deepEqual(routeSave[0].payload.patch, { displayName: 'CPA Relay MK2' }, 'only the edited display name is sent')
  assert.deepEqual(routeSave[0].payload.unset, [])

  // 地址可直接编辑并保存。
  byAria(renderer, 'API地址').props.onChange({ target: { value: 'https://new.example/v1' } })
  await settle(renderer)
  renderer.findByTestId('model-route-save').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-save-route')[1].payload.patch, { baseURL: 'https://new.example/v1' })

  // 换密钥：先预览后果，再显式确认（当前界面不再有「共享引用」勾选）。
  byAria(renderer, 'API密钥').props.onChange({ target: { value: 'sk-abc' } })
  await settle(renderer)
  renderer.findByTestId('model-key-preview').props.onClick()
  await settle(renderer)
  const credentialPreview = models3Calls(calls, 'models3-credential-preview')
  assert.equal(credentialPreview.length, 1)
  assert.deepEqual(credentialPreview[0].payload, { sessionId: 's-cpa', shared: false })
  assert.equal(renderer.hasTest('model-plan'), true)
  assert.match(renderer.text('settings.section'), /为当前渠道单独保存密钥：CPA_KEY_NEW.*其他渠道不受影响/)
  deepFindId(renderer, 'model-plan-confirm').props.onClick()
  await settle(renderer)
  const credentialCommit = models3Calls(calls, 'models3-credential-commit')
  assert.equal(credentialCommit.length, 1, 'the credential is written only after the explicit confirmation')
  assert.deepEqual(credentialCommit[0].payload, { planId: 'plan-cred', key: 'sk-abc' })

  // 配置更新失败（凭据已写入）：必须明确反馈实际后果，且清空密钥输入。
  byAria(renderer, 'API密钥').props.onChange({ target: { value: 'sk-def' } })
  await settle(renderer)
  renderer.findByTestId('model-key-preview').props.onClick()
  await settle(renderer)
  deepFindId(renderer, 'model-plan-confirm').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-credential-commit').length, 2)
  assert.match(renderer.text('settings.section'), /密钥已写入，但配置更新失败/)
  assert.equal(byAria(renderer, 'API密钥').props.value, '', 'a partial failure clears the key input instead of pretending success')
})

test('models page saved-credential discovery asks for target authorization, shows its protocol and reuses confirmation after reopening', async () => {
  let granted = false
  const target = 'https://gw.example.com/#credential-target=' + 'a'.repeat(64)
  const { calls, rpc } = models3Fixture({
    'models3-open': () => ({ ok: true, value: { ...MODELS3_OPEN_CPA, credentialAuthorization: { granted, target, kind: 'openai-completions', ref: 'CPA_API_KEY', purpose: 'models' } } }),
    'models3-discover': () => granted ? { ok: true, value: { candidates: [{ id: 'm3', name: 'Three' }] } } : { ok: false, error: 'credential-authorization-required' },
    'models3-authorization-preview': () => ({ ok: true, value: { planId: 'plan-auth', scope: { purpose: 'models', provider: 'cpa', ref: 'CPA_API_KEY', target, kind: 'openai-completions' }, provider: 'cpa', displayName: 'CPA Relay', ref: 'CPA_API_KEY', target, kind: 'openai-completions', purpose: 'models', alreadyGranted: false } }),
    'models3-authorization-commit': () => { granted = true; return { ok: true, value: { authorized: true, scope: { purpose: 'models', provider: 'cpa', ref: 'CPA_API_KEY', target, kind: 'openai-completions' } } } },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  assert.equal(renderer.hasTest('model-key-authorization'), false)
  renderer.findByTestId('model-discover').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-discover').length, 1)
  assert.equal(models3Calls(calls, 'models3-authorization-preview').length, 1)
  const preview = nodeText(deepFindId(renderer, 'model-authorization-preview'))
  assert.match(preview, /渠道\s*cpa/)
  assert.match(preview, /CPA_API_KEY/)
  assert.match(preview, /https:\/\/gw\.example\.com/)
  assert.match(preview, /openai-completions/)
  assert.doesNotMatch(preview, /credential-target=/)
  assert.doesNotMatch(preview, /models\.smart\.authorization/)
  assert.equal(deepFindId(renderer, 'model-authorization-confirm').props.disabled, false)
  deepFindId(renderer, 'model-authorization-confirm').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-authorization-commit')[0].payload, { planId: 'plan-auth' })
  assert.equal(models3Calls(calls, 'models3-discover').length, 2)
  assert.equal(renderer.hasTest('model-key-authorization'), false)
  assert.match(nodeText(deepFindId(renderer, 'model-discovery')), /m3/)
  renderer.disposeFactory()
  const reopened = createRenderer(rpc)
  await reopened.load()
  await openModelsRoute(reopened, 'cpa')
  reopened.findByTestId('model-discover').props.onClick()
  await settle(reopened)
  assert.match(nodeText(deepFindId(reopened, 'model-discovery')), /m3/)
  assert.equal(models3Calls(calls, 'models3-authorization-preview').length, 1)
  assert.equal(models3Calls(calls, 'models3-authorization-commit').length, 1)
  reopened.disposeFactory()
})

test('models page saves a changed target only after explicit confirmation', async () => {
  let saves = 0
  const { calls, rpc } = models3Fixture({
    'models3-save-route': (payload) => {
      saves += 1
      return payload.confirmTargetChange === true
        ? { ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }
        : { ok: false, error: 'target-change-confirmation-required' }
    },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  byAria(renderer, 'API地址').props.onChange({ target: { value: 'https://new.example/v1' } })
  await settle(renderer)
  renderer.findByTestId('model-route-save').props.onClick()
  await settle(renderer)
  const first = models3Calls(calls, 'models3-save-route')
  assert.equal(first.length, 1)
  assert.equal(first[0].payload.confirmTargetChange, undefined)
  const change = nodeText(deepFindId(renderer, 'model-target-change'))
  assert.match(change, /https:\/\/gw\.example\.com\/v1/)
  assert.match(change, /https:\/\/new\.example\/v1/)
  assert.match(change, /下次获取模型列表时需重新确认/)
  deepFindId(renderer, 'model-target-change-confirm').props.onClick()
  await settle(renderer)
  const saves2 = models3Calls(calls, 'models3-save-route')
  assert.equal(saves2.length, 2)
  assert.equal(saves2[1].payload.confirmTargetChange, true)
  assert.equal(saves2[1].payload.patch.baseURL, 'https://new.example/v1')
  assert.equal(saves, 2)
})

test('models page shared key preview exposes identified channels and cross-purpose grant holders', async () => {
  const oldTarget = 'https://gw.example.com/#credential-target=' + 'b'.repeat(64)
  const { calls, rpc } = models3Fixture({
    'models3-credential-preview': (payload) => payload.shared
      ? { ok: true, value: { planId: 'plan-shared', ref: 'CPA_API_KEY', shared: true, users: ['cpa', 'other'], externalConsumersUnknown: true, configured: true, target: oldTarget, kind: 'openai-completions',
        grantUsers: [{ purpose: 'models', provider: 'other', ref: 'CPA_API_KEY', target: oldTarget, kind: 'openai-completions' }, { purpose: 'quota', provider: 'cpa', ref: 'CPA_API_KEY', target: 'https://quota.example/#credential-target=' + 'c'.repeat(64), kind: 'deepseek' }], grantUsersUnavailable: false } }
      : { ok: true, value: { planId: 'plan-ind', ref: 'CPA_API_KEY_NEW', shared: false, users: ['cpa'], externalConsumersUnknown: true, configured: false, target: oldTarget, kind: 'openai-completions' } },
    'models3-credential-commit': () => ({ ok: true, value: { saved: true, credentialStored: true, ref: 'CPA_API_KEY', shared: true, undoable: true, credentialAuthorized: true } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  byAria(renderer, 'API密钥').props.onChange({ target: { value: 'sk-shared' } })
  await settle(renderer)
  renderer.findByTestId('model-key-preview').props.onClick()
  await settle(renderer)
  assert.match(nodeText(deepFindId(renderer, 'model-credential-consequences')), /CPA_API_KEY_NEW/)
  assert.equal(deepFindId(renderer, 'model-key-shared-preview').props.disabled, false)
  deepFindId(renderer, 'model-key-shared-preview').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-credential-preview')[1].payload.shared, true)
  const consequences = nodeText(deepFindId(renderer, 'model-credential-consequences'))
  assert.match(consequences, /cpa, other/)
  assert.match(consequences, /额度查询/)
  assert.match(consequences, /获取模型列表/)
  assert.match(consequences, /替换共享密钥会影响以下渠道.*需重新确认/)
  assert.doesNotMatch(nodeText(deepFindId(renderer, 'model-credential-consequences')), /credential-target=/)
  assert.match(nodeText(renderer.findByTestId('model-plan')), /获取模型列表，不影响 DSH 正常模型推理/)
  deepFindId(renderer, 'model-plan-confirm').props.onClick()
  await settle(renderer)
  const commit = models3Calls(calls, 'models3-credential-commit')
  assert.equal(commit.length, 1)
  assert.deepEqual(commit[0].payload, { planId: 'plan-shared', key: 'sk-shared' })
})

test('models page deletes models and providers after a preview and blocks referenced removal', async () => {
  const { calls, rpc } = models3Fixture({
    'models3-remove-preview': (payload) => (Array.isArray(payload.modelIds) && payload.modelIds.includes('m2')
      ? { ok: true, value: { planId: 'plan-blocked', route: 'cpa', references: [{ kind: 'subagent-route', provider: 'cpa', model: 'm2' }], blocked: true, modelsRemoved: ['m2'], credentialRetained: true, before: {} } }
      : { ok: true, value: { planId: 'plan-remove', route: 'cpa', references: [], blocked: false, removeRoute: !Array.isArray(payload.modelIds), modelsRemoved: Array.isArray(payload.modelIds) ? payload.modelIds : ['m1', 'm2'], credentialRetained: true, before: {} } }),
    'models3-remove-commit': () => ({ ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  // 模型删除：简化确认弹窗（无边界散文），预览与确认是两次不同点击。
  renderer.findByTestId('model-delete-m1').props.onClick()
  await settle(renderer)
  const firstPreview = models3Calls(calls, 'models3-remove-preview')
  assert.equal(firstPreview.length, 1)
  assert.deepEqual(firstPreview[0].payload, { sessionId: 's-cpa', modelIds: ['m1'] })
  assert.equal(models3Calls(calls, 'models3-remove-commit').length, 0, 'the preview never writes')
  assert.ok(deepFindId(renderer, 'model-plan'), 'the simplified delete modal renders')
  assert.match(deepText(renderer), /确定删除以下模型吗/)
  assert.equal(idNode(renderer, 'model-removal-conflicts'), undefined)
  assert.doesNotMatch(deepText(renderer), /仅恢复配置与凭据引用；删除保留凭据/)
  assert.equal(deepFindId(renderer, 'model-plan-confirm').props.disabled, false)
  deepFindId(renderer, 'model-plan-confirm').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-remove-commit')[0].payload, { planId: 'plan-remove' })

  // 被子代理引用的模型：预览列出引用事实，确认按钮禁用且不写入。
  renderer.findByTestId('model-delete-m2').props.onClick()
  await settle(renderer)
  const conflicts = deepFindId(renderer, 'model-removal-conflicts')
  assert.ok(conflicts, 'the referenced model surfaces a conflicts block')
  const conflictText = nodeText(conflicts)
  assert.match(conflictText, /无法删除：以下设置仍在引用/)
  assert.match(conflictText, /子代理主模型/)
  assert.match(conflictText, /cpa \/ m2/)
  assert.match(deepText(renderer), /请先在子代理设置或默认模型设置中更换这些引用/)
  assert.equal(deepFindId(renderer, 'model-plan-confirm').props.disabled, true, 'a referenced model cannot be removed')
  assert.equal(models3Calls(calls, 'models3-remove-commit').length, 1, 'the blocked confirm never fires a write')

  // 渠道删除：走同一弹窗，不带 modelIds 的整渠道预览。
  renderer.findByTestId('model-route-menu').props.onClick()
  await settle(renderer)
  renderer.findByTestId('model-route-delete').props.onClick()
  await settle(renderer)
  const routePreview = models3Calls(calls, 'models3-remove-preview').at(-1)
  assert.deepEqual(routePreview.payload, { sessionId: 's-cpa' })
  const routePlan = nodeText(deepFindId(renderer, 'model-plan'))
  assert.match(routePlan, /确定删除以下渠道及其模型配置吗？API 密钥保留。/)
  assert.match(routePlan, /cpa/)
  deepFindId(renderer, 'model-plan-confirm').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-remove-commit').at(-1).payload, { planId: 'plan-remove' })
})

test('models page restores the last removal from the list page and surfaces restore conflicts', async () => {
  const snapshot = { routes: MODELS3_SNAPSHOT.routes, removedRoutes: [{ route: 'gone', displayName: 'Old Relay', at: 1, taken: false }] }
  const { calls, rpc } = models3Fixture({
    'models3-snapshot': { ok: true, value: snapshot },
    'models3-restore-preview': (payload) => (payload.route === 'gone'
      ? { ok: true, value: { planId: 'plan-restore', route: 'gone', before: {}, restore: { displayName: 'Old Relay', models: [{ id: 'x' }] }, removesRoute: false, credentialValueRestored: false } }
      : rpcError('restore-conflict')),
    'models3-restore-commit': () => ({ ok: true, value: { route: 'gone', saved: true, undoable: true } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)
  assert.equal(renderer.hasTest('model-removed-routes'), true)
  renderer.findByTestId('model-removed-gone').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-restore-preview')[0].payload, { route: 'gone' })
  assert.match(renderer.text('settings.section'), /删除保留凭据，恢复不会写回旧密钥/)
  renderer.findByTestId('model-restore-confirm').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-restore-commit')[0].payload, { planId: 'plan-restore' })

  // 恢复冲突：外部后续修改时拒绝恢复，错误本地化且不写入。
  const conflict = models3Fixture({
    'models3-snapshot': { ok: true, value: snapshot },
    'models3-restore-preview': () => rpcError('restore-conflict'),
  })
  const conflictRenderer = createRenderer(conflict.rpc)
  await conflictRenderer.load()
  await openModelsPage(conflictRenderer)
  conflictRenderer.findByTestId('model-removed-gone').props.onClick()
  await settle(conflictRenderer)
  assert.match(nodeText(conflictRenderer.findByTestId('model-config-error')), /拒绝恢复/)
  assert.equal(models3Calls(conflict.calls, 'models3-restore-commit').length, 0)
})

test('models page add panel discovers on demand with search and multi-select', async () => {
  const { calls, rpc } = models3Fixture({
    'models3-discover': () => ({ ok: true, value: { route: 'cpa', usedCredential: true, candidates: [
      { id: 'm1', name: 'Already Here' },
      { id: 'm2', name: 'Second' },
      { id: 'm3', name: 'Third' },
    ] } }),
    'models3-add-models': () => ({ ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  // 进入渠道详情不自动发现模型列表。
  assert.equal(models3Calls(calls, 'models3-discover').length, 0)
  renderer.findByTestId('model-discover').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-discover')[0].payload, { sessionId: 's-cpa' })
  const discovery = deepFindId(renderer, 'model-discovery')
  assert.ok(discovery, 'the discovery modal renders')
  // 已添加的模型不可再次勾选。
  assert.equal(deepLabelCheckbox(renderer, 'm1').props.disabled, true, 'an already-configured model cannot be picked twice')
  assert.match(nodeText(discovery), /已添加/)
  // 全选排除已添加项，清空后可从搜索过滤里单选。
  deepButton(renderer, '选择所有未添加项').props.onClick()
  await settle(renderer)
  deepButton(renderer, '清空选择').props.onClick()
  await settle(renderer)
  deepFindAria(renderer, '搜索模型 ID 或名称').props.onChange({ target: { value: 'sec' } })
  await settle(renderer)
  assert.ok(deepFindId(renderer, 'model-discovery'))
  deepLabelCheckbox(renderer, 'm2').props.onChange({ target: { checked: true } })
  await settle(renderer)
  deepFindId(renderer, 'model-add-batch').props.onClick()
  await settle(renderer)
  const batch = models3Calls(calls, 'models3-add-models')
  assert.equal(batch.length, 1)
  assert.deepEqual(batch[0].payload, { sessionId: 's-cpa', modelIds: ['m2'] })
  assert.equal(renderer.hasTest('model-route-detail'), true, 'adding discovered models keeps the channel detail open')
  assert.equal(renderer.hasTest('model-providers'), true)
})

test('adding discovered models keeps the channel page across an unchanged feature notification', async () => {
  // 复现：独立左栏「模型配置」入口下，添加模型会写配置；宿主设置面随写更新再次通知
  // feature 订阅（值未变）。导航入口的 sync 不得因此注销/重注册整个设置区块，否则
  // Providers 的本地选中态被卸载，页面会从渠道详情退回模型配置首页。
  const { calls, rpc } = models3Fixture({
    'models3-discover': () => ({ ok: true, value: { route: 'cpa', usedCredential: true, candidates: [{ id: 'm3', name: 'Third' }] } }),
    'models3-add-models': () => ({ ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }),
  })
  const renderer = createRenderer(rpc, { initialStorage: { 'dsh-service-shortcut-models': 'true' } })
  await renderer.load()
  await openModelsPage(renderer)
  assert.equal(renderer.hasTest('models-page'), true, 'the independent settings entry renders the models section')
  renderer.findByTestId('model-route-open-cpa').props.onClick()
  await settle(renderer)
  assert.equal(renderer.findByTestId('model-route-open-cpa').props['aria-current'], true)
  renderer.findByTestId('model-discover').props.onClick()
  await settle(renderer)
  assert.ok(deepFindId(renderer, 'model-discovery'), 'the discovery modal renders')
  deepFindId(renderer, 'model-add-batch').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-add-models').length, 1)
  assert.equal(renderer.hasTest('model-route-detail'), true, 'a successful add keeps the channel detail')
  // 功能订阅在无关配置写入后仍会回调；值未变时不得注销/重注册整个设置区块。
  const versionBefore = renderer.slots.getVersion('settings.section')
  await renderer.setFeature('modelCatalog', true)
  await settle(renderer)
  assert.equal(renderer.slots.getVersion('settings.section'), versionBefore, 'an unchanged feature value never re-registers the settings section')
  assert.equal(renderer.hasTest('models-page'), true)
  assert.equal(renderer.findByTestId('model-route-open-cpa').props['aria-current'], true, 'the channel accordion stays open across the notification')
  assert.equal(renderer.hasTest('model-route-detail'), true, 'the channel page is not replaced by the models home')
})

test('models page adds a new model, defaulting smart fill off, and saves it with add:true', async () => {
  const { calls, rpc } = models3Fixture({
    'models3-save-model': () => ({ ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  renderer.findByTestId('model-add').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-detail'), true)
  assert.equal(renderer.hasTest('model-new-id'), true, 'a new draft exposes the model id field')
  assert.equal(renderer.hasTest('model-test-m1'), true, 'the provider list stays mounted behind the editor')
  assert.equal(renderer.findByTestId('model-detail-test').props.disabled, true, 'an unsaved model cannot run a live test')
  assert.equal(renderer.findByTestId('model-smart-toggle').props['aria-checked'], false, 'smart fill defaults off on entry')
  assert.equal(models3Calls(calls, 'models3-fill').length, 0, 'entering a new draft never queries metadata')
  // 未填 ID 时即使开启胶囊也不查询（没有可查身份）。
  renderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-fill').length, 0, 'an empty model id never issues a fill query')
  renderer.findByTestId('model-new-id').props.onChange({ target: { value: 'm-new' } })
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-fill').length, 1, 'once the id exists the enabled capsule queries')
  assert.deepEqual(models3Calls(calls, 'models3-fill')[0].payload, { route: 'cpa', modelId: 'm-new', api: 'openai-completions' })
  // 新模型没有外部资料，但按渠道默认窗口仍有最大输出建议，因此不再显示空态。
  assert.equal(renderer.hasTest('model-smart-empty'), false, 'the window-based output recommendation is offered')
  assert.equal(renderer.hasTest('model-suggestion-maxTokensRecommendation'), true)
  // 字段标签：可见标签是渠道工作台用词，aria 标签是模型编辑用词。
  assert.match(renderer.text('settings.section'), /上下文窗口/)
  byAria(renderer, '模型显示名称').props.onChange({ target: { value: 'New One' } })
  byAria(renderer, '上下文容量').props.onChange({ target: { value: '1M' } })
  byAria(renderer, '模型最大输出').props.onChange({ target: { value: '256K' } })
  byAria(renderer, '输入模态').props.onChange({ target: { value: 'image' } })
  await settle(renderer)
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  const saves = models3Calls(calls, 'models3-save-model')
  assert.equal(saves.length, 1)
  assert.deepEqual(saves[0].payload, {
    sessionId: 's-cpa',
    modelId: 'm-new',
    add: true,
    patch: { name: 'New One', contextWindow: 1000000, maxTokens: 256000, input: ['text', 'image'] },
    unset: [],
  })
  // 保存成功后回到渠道详情（面板收起）。
  assert.equal(renderer.hasTest('model-route-detail'), true)
  assert.equal(renderer.hasTest('model-detail'), false)
})

test('models page saved model detail writes only changed fields, parses K/M, and keeps invalid input as a draft', async () => {
  const { calls, rpc } = models3Fixture({
    'models3-save-model': () => ({ ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  assert.equal(renderer.hasTest('model-detail'), true)
  assert.equal(renderer.hasTest('model-new-id'), false, 'a saved model does not use the new-draft id testid')
  assert.equal(renderer.findByTestId('model-field-contextWindow').props.value, '131072', 'the capacity field starts from the saved row')
  assert.equal(renderer.findByTestId('model-field-maxTokens').props.value, '8192')
  assert.equal(byAria(renderer, '上下文容量').props['aria-label'], '上下文容量', 'the capacity field uses the current model-editing label')
  assert.equal(byAria(renderer, '模型最大输出').props['aria-label'], '模型最大输出')
  assert.equal(renderer.findByTestId('model-detail-save').props.disabled, true, 'a clean draft disables save')
  byAria(renderer, '上下文容量').props.onChange({ target: { value: '256K' } })
  byAria(renderer, '模型最大输出').props.onChange({ target: { value: '12X' } })
  await settle(renderer)
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-save-model').length, 0, 'unreadable capacity blocks the write instead of sending NaN')
  assert.match(nodeText(renderer.findByTestId('model-config-error')), /参数组合或输入无效/, 'the invalid input is explained')
  assert.equal(byAria(renderer, '模型最大输出').props.value, '12X', 'the raw invalid text stays as the draft')
  byAria(renderer, '模型最大输出').props.onChange({ target: { value: '12M' } })
  await settle(renderer)
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  const saves = models3Calls(calls, 'models3-save-model')
  assert.equal(saves.length, 1)
  assert.deepEqual(saves[0].payload, {
    sessionId: 's-cpa',
    modelId: 'm1',
    originalModelId: 'm1',
    add: false,
    patch: { contextWindow: 256000, maxTokens: 12000000 },
    unset: [],
  }, 'only the changed fields are sent; M suffixed capacities parse into token counts')
})

test('models page saved model detail keeps untouched capabilities while editing input and reasoning wires', async () => {
  const { calls, rpc } = models3Fixture({
    'models3-save-model': () => ({ ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  byAria(renderer, '输入模态').props.onChange({ target: { value: 'image' } })
  // 文本模态锁定：勾选且不可取消；图片模态可切换。
  assert.equal(byAria(renderer, '文本输入').props.checked, true)
  assert.equal(byAria(renderer, '文本输入').props.disabled, true, 'text input is locked on')
  assert.equal(byAria(renderer, '图片输入').props.disabled, false)
  // 思考映射整组编辑：档位勾选暴露对应 wire 值输入。
  assert.equal(byAria(renderer, 'high wire').props.value, 'high', 'an existing mapping exposes its current wire value')
  byAria(renderer, 'high wire').props.onChange({ target: { value: 'high-2024' } })
  // 协议兼容参数不再在页面提供入口（advanced 折叠区已移除）。
  assert.equal(renderer.hasTest('model-advanced-parameters'), false)
  assert.equal(renderer.hasTest('model-compat-editor'), false)
  await settle(renderer)
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  const saves = models3Calls(calls, 'models3-save-model')
  assert.equal(saves.length, 1)
  assert.deepEqual(saves[0].payload.patch, {
    input: ['text', 'image'],
    reasoningEfforts: { high: 'high-2024' },
  }, 'untouched name/contextWindow/maxTokens are never rewritten')
})

test('models page edits an existing model ID and sends the original id as originalModelId', async () => {
  const { calls, rpc } = models3Fixture({
    'models3-save-model': () => ({ ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  const idInput = byAria(renderer, '模型 ID')
  assert.notEqual(idInput.props.readOnly, true, 'the id of an existing model stays editable')
  assert.equal(idInput.props.value, 'm1')
  idInput.props.onChange({ target: { value: 'm1-renamed' } })
  byAria(renderer, '模型显示名称').props.onChange({ target: { value: 'Renamed' } })
  await settle(renderer)
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  const saves = models3Calls(calls, 'models3-save-model')
  assert.equal(saves.length, 1)
  assert.deepEqual(saves[0].payload, {
    sessionId: 's-cpa',
    modelId: 'm1-renamed',
    originalModelId: 'm1',
    add: false,
    patch: { name: 'Renamed' },
    unset: [],
  }, 'renaming sends the new id plus the original baseline id, never re-adding the model')
})

test('models page lets a saved model name be cleared to empty and saved as unset', async () => {
  // 回归：名称曾按「草稿为空就回填解析值」渲染，导致已保存名称清空后又被填回，
  // 再次编辑永远无法留空。刷新后的第二次打开证明空名称确实持久化。
  let savedName = 'One'
  const openCpa = () => ({
    ok: true,
    value: {
      ...MODELS3_OPEN_CPA,
      profile: {
        ...MODELS3_OPEN_CPA.profile,
        models: MODELS3_OPEN_CPA.profile.models.map((model) => model.id === 'm1' ? { ...model, ...(savedName === undefined ? { name: undefined } : { name: savedName }) } : model),
      },
      effective: {
        ...MODELS3_OPEN_CPA.effective,
        models: [{ id: 'm1', ...(savedName === undefined ? {} : { name: savedName }) }],
      },
    },
  })
  const { calls, rpc } = models3Fixture({
    'models3-open': (payload) => payload.route === 'cpa' ? openCpa() : { ok: false, error: 'unknown-route' },
    'models3-save-model': (payload) => {
      if (payload.unset?.includes('name')) savedName = undefined
      else if (Object.hasOwn(payload.patch ?? {}, 'name')) savedName = payload.patch.name
      return { ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }
    },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  assert.equal(byAria(renderer, '模型显示名称').props.value, 'One', 'the saved name is shown when editing')
  byAria(renderer, '模型显示名称').props.onChange({ target: { value: '' } })
  await settle(renderer)
  const empty = byAria(renderer, '模型显示名称')
  assert.equal(empty.props.value, '', 'an emptied name stays empty instead of restoring the saved value')
  assert.equal(empty.props.placeholder, 'One', 'the saved name remains available as a placeholder hint')
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  const saves = models3Calls(calls, 'models3-save-model')
  assert.equal(saves.length, 1)
  assert.deepEqual(saves[0].payload, {
    sessionId: 's-cpa',
    modelId: 'm1',
    originalModelId: 'm1',
    add: false,
    patch: {},
    unset: ['name'],
  }, 'clearing the name sends an explicit unset rather than the old value')

  // 再次进入编辑（独立渲染，模拟重新打开页面）：空名称仍为空，不会回填。
  const reopened = createRenderer(rpc)
  await reopened.load()
  await openModelsRoute(reopened, 'cpa')
  await openModelsModel(reopened, 'm1')
  assert.equal(byAria(reopened, '模型显示名称').props.value, '', 'the cleared name survives reopening')
})

test('models page renders reasoning level labels in English rather than localized names', async () => {
  const { rpc } = models3Fixture()
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  const text = renderer.text('settings.section')
  for (const level of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']) assert.ok(text.includes(level), `the raw level id ${level} is shown`)
  // 词典里的本地化档位名不得出现在标签上：档位 ID 就是显示名。
  assert.doesNotMatch(text, /最低|极高|最高/)
  assert.equal(renderer.hasTest('models-effort-minimal'), true)
  assert.equal(renderer.hasTest('models-effort-max'), true)
  assert.equal(byAria(renderer, 'high').props.checked, true, 'the saved mapping checks the raw level id')
  // 高级选择器保留英文 wire 语义。
  const select = byAria(renderer, '思考等级与协议值')
  assert.deepEqual(select.children.map((option) => option.props.value), ['inherit', 'false', 'map'])
})

test('models page smart fill stays off until toggled, fills all through one confirmation, and never binds sources', async () => {
  const groups = [
    { key: 'name', field: 'name', path: ['name'], candidates: [{ id: 'n1', value: 'One Renamed', source: 'modelparams' }] },
    { key: 'contextWindow', field: 'contextWindow', path: ['contextWindow'], candidates: [{ id: 'c1', value: 256000, source: 'modelparams' }] },
    { key: 'reasoningEfforts', field: 'reasoningEfforts', path: ['reasoningEfforts'], candidates: [{ id: 'r1', value: { low: 'low', high: 'high' }, source: 'pi-ai' }] },
    { key: 'compat.supportsStore', field: 'compat', path: ['compat', 'supportsStore'], candidates: [{ id: 'k1', value: true, source: 'pi-ai' }] },
    { key: 'output', field: 'output', path: ['output'], candidates: [{ id: 'o1', value: ['text'], source: 'modelparams' }] },
  ]
  const { calls, rpc } = models3Fixture({
    'models3-fill': () => ({ ok: true, value: { mode: 'on', network: true, reasoningSupported: true, groups, sources: [{ sourceId: 'pi-ai', status: 'ok' }, { sourceId: 'modelparams', status: 'cached', fetchedAt: 1 }], readonly: [{ field: 'maxTokens', value: 999999, kind: 'api-parameter-max' }] } }),
    'models3-save-model': () => ({ ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  // 默认 OFF：不发任何资料请求，也没有建议区或一键填入。
  assert.equal(renderer.findByTestId('model-smart-toggle').props['aria-checked'], false)
  assert.equal(renderer.hasTest('model-smart-auto-fill'), false)
  assert.equal(models3Calls(calls, 'models3-fill').length, 0)
  renderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(renderer)
  const fills = models3Calls(calls, 'models3-fill')
  assert.equal(fills.length, 1)
  assert.deepEqual(fills[0].payload, { route: 'cpa', modelId: 'm1', api: 'openai-completions' })
  assert.equal(renderer.hasTest('model-smart-inline-bar'), true)
  assert.equal(renderer.findAllByTestIdPrefix('model-smart-auto-fill').length, 1, 'exactly one Fill all control exists')
  assert.equal(renderer.hasTest('model-suggestion-name'), true)
  // 一键填入必须挂在对折开关**下方**的启用区块里，而不是开关行内。
  const article = renderer.findByTestId('model-detail')
  const childIndex = (testId) => article.children.findIndex((child) => subtreeHas(child, testId))
  assert.ok(childIndex('model-smart-toggle') >= 0 && childIndex('model-smart-auto-fill') >= 0)
  assert.ok(childIndex('model-smart-toggle') < childIndex('model-smart-auto-fill'), 'Fill all sits below the toggle')
  const toggleRow = renderer.findNode((node) => Array.isArray(node.children) && node.children.some((child) => child?.props?.['data-testid'] === 'model-smart-toggle'))
  assert.ok(toggleRow, 'the toggle row is rendered')
  assert.equal(subtreeHas(toggleRow.node, 'model-smart-auto-fill'), false, 'Fill all is not part of the toggle row')
  // 已批准的界面没有逐条采纳/拒绝、参考来源绑定或只读依据卡片。
  assert.equal(renderer.hasTest('model-accept-name'), false)
  assert.equal(renderer.hasTest('model-reject-name'), false)
  assert.equal(renderer.hasTest('model-source-bind'), false)
  assert.equal(renderer.hasTest('model-field-output'), false, 'output stays a read-only fact, never an editable field')
  assert.doesNotMatch(renderer.text('settings.section'), /采纳建议|本轮拒绝建议|参考来源|只读来源依据与参数范围|记住参考关联/)
  assert.equal(calls.some((call) => call.endpoint === 'models3-bind-source'), false)
  // 预览不前移草稿。
  assert.equal(byAria(renderer, '模型显示名称').props.value, 'One')
  assert.equal(byAria(renderer, '上下文容量').props.value, '131072')
  assert.equal(models3Calls(calls, 'models3-save-model').length, 0)
  // 一键填入 → 一次确认 → 整组写入草稿。
  renderer.findByTestId('model-smart-auto-fill').props.onClick()
  await settle(renderer)
  assert.match(deepText(renderer), /将以下建议值填入对应输入框/)
  deepFindId(renderer, 'model-smart-fill-confirm').props.onClick()
  await settle(renderer)
  assert.equal(byAria(renderer, '模型显示名称').props.value, 'One Renamed')
  assert.equal(byAria(renderer, '上下文容量').props.value, '256000')
  assert.equal(byAria(renderer, '模型最大输出').props.value, '8192', 'fields without suggestions keep the saved value')
  assert.equal(byAria(renderer, 'low').props.checked, true)
  assert.equal(byAria(renderer, 'high').props.checked, true)
  assert.equal(renderer.hasTest('model-compat-editor'), false, 'compat is not offered without a visible editor')
  // 保存只提交手改 + 已采纳项；越界的 output 建议绝不进入载荷。
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  const saves = models3Calls(calls, 'models3-save-model')
  assert.equal(saves.length, 1)
  assert.deepEqual(saves[0].payload.patch, {
    name: 'One Renamed',
    contextWindow: 256000,
    reasoningEfforts: { low: 'low', high: 'high' },
  })
  assert.equal('output' in saves[0].payload.patch, false, 'out-of-scope suggestions never leak into the write payload')
})

test('models page keeps provider details simple and saves only identity fields', async () => {
  const { calls, rpc } = models3Fixture({
    'models3-save-route': () => ({ ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  // 普通用户界面不再出现高级渠道参数：超时、重试、headers、渠道 compat、继承层说明均不渲染。
  assert.equal(renderer.hasTest('model-route-advanced'), false)
  assert.equal(renderer.hasTest('model-field-timeoutMs'), false)
  assert.equal(renderer.hasTest('model-field-defaultContextWindow'), false)
  assert.equal(renderer.hasTest('model-layer-notes'), false)
  assert.equal(renderer.hasTest('model-route-compat-protocol-hint'), false)
  // 身份与连接仍可编辑，保存只提交改动字段。
  assert.equal(byAria(renderer, 'API地址').props.value, 'https://gw.example.com/v1')
  byAria(renderer, 'API地址').props.onChange({ target: { value: 'https://gw2.example.com/v1' } })
  await settle(renderer)
  renderer.findByTestId('model-route-save').props.onClick()
  await settle(renderer)
  const saves = models3Calls(calls, 'models3-save-route')
  assert.equal(saves.length, 1)
  assert.deepEqual(saves[0].payload.patch, { baseURL: 'https://gw2.example.com/v1' })
  assert.deepEqual(saves[0].payload.unset, [])
})

test('models page treats an emptied field as inheritance without layer notes', async () => {
  const opened = {
    ...MODELS3_OPEN_CPA,
    explicit: { displayName: 'CPA Relay', models: [{ id: 'm1', name: 'One', contextWindow: 131072, maxTokens: 8192 }] },
    inherited: { displayName: 'Inherited Relay', models: [{ id: 'm1', contextWindow: 64000, maxTokens: 4096 }] },
  }
  const { calls, rpc } = models3Fixture({
    'models3-open': (payload) => ({ ok: true, value: payload.route === 'builtin-gw' ? MODELS3_OPEN_BUILTIN : opened }),
    'models3-save-model': () => ({ ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  // 普通用户界面不显示显式/继承/生效值说明；清空仍表示恢复继承。
  assert.equal(renderer.findByTestId('model-field-contextWindow').props.value, '131072')
  assert.doesNotMatch(renderer.text('settings.section'), /当前 Profile 显式值|当前生效值|恢复继承/)
  assert.equal(renderer.hasTest('model-inherit-contextWindow'), false)
  renderer.findByTestId('model-field-contextWindow').props.onChange({ target: { value: '' } })
  await settle(renderer)
  assert.equal(renderer.findByTestId('model-field-contextWindow').props.value, '')
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  const saves = models3Calls(calls, 'models3-save-model')
  assert.equal(saves.length, 1)
  assert.deepEqual(saves[0].payload.unset, ['contextWindow'], 'restoring inheritance unsets the explicit override')
})

test('models page keeps reasoning wire mapping folded and removes model compat editing', async () => {
  const { calls, rpc } = models3Fixture({
    'models3-save-model': () => ({ ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  // 协议兼容参数不再提供入口；思考 wire 仍折叠在“协议值映射（高级）”里。
  assert.equal(renderer.hasTest('model-advanced-parameters'), false)
  assert.equal(renderer.hasTest('model-compat-editor'), false)
  assert.equal(renderer.hasTest('model-compat-protocol-hint'), false)
  assert.equal(renderer.findByTestId('model-reasoning-mode').props.value, 'map')
  assert.equal(renderer.hasTest('model-reasoning-wire-editor'), true)
  assert.equal(renderer.findByTestId('model-wire-high').props.value, 'high')
  renderer.findByTestId('model-wire-high').props.onChange({ target: { value: 'high-2024' } })
  await settle(renderer)
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-save-model')[0].payload.patch, { reasoningEfforts: { high: 'high-2024' } })
})

test('models page keeps the save button usable when the transport fails', async () => {
  const { rpc } = models3Fixture({ 'models3-save-model': () => Promise.reject(new Error('socket closed')) })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  byAria(renderer, '模型显示名称').props.onChange({ target: { value: 'Offline Edit' } })
  await settle(renderer)
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  // 传输层失败：给出错误、复位忙碌状态、保留草稿，用户可以重试。
  assert.match(nodeText(renderer.findByTestId('model-config-error')), /操作未完成：operation-failed/)
  assert.equal(renderer.findByTestId('model-detail-save').props.disabled, false, 'a rejected transport call must not lock the save button')
  assert.equal(byAria(renderer, '模型显示名称').props.value, 'Offline Edit', 'the draft survives the failure')
})

test('models page create view keeps selections that fall outside the refreshed candidate list', async () => {
  const { rpc } = models3Fixture({
    'models3-discover': () => ({ ok: true, value: { route: 'tmpl-ai', usedCredential: false, candidates: [{ id: 'x1', name: 'X1' }, { id: 'x2', name: 'X2' }] } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)
  renderer.findByTestId('model-route-create').props.onClick()
  await settle(renderer)
  renderer.findByTestId('model-create-template').props.onChange({ target: { value: 'tmpl-ai' } })
  await settle(renderer)
  labelCheckbox(renderer, 't1').props.onChange({ target: { checked: true } })
  await settle(renderer)
  // 在线发现换了一批候选：旧勾选仍保留，但必须显式说明它在当前列表之外。
  renderer.findByTestId('model-create-discover').props.onClick()
  await settle(renderer)
  const summary = nodeText(renderer.findByTestId('model-create-selected'))
  assert.match(summary, /已选择 1 项/)
  assert.match(summary, /1 项不在当前列表中/)
  renderer.findByTestId('model-create-remove-hidden').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-create-selected'), false, 'removing the hidden selection clears the summary')
  // 全选只作用于当前可见候选。
  renderer.findButton('选择所有未添加项').props.onClick()
  await settle(renderer)
  assert.equal(labelCheckbox(renderer, 'x1').props.checked, true)
  assert.equal(labelCheckbox(renderer, 'x2').props.checked, true)
})

test('models page localizes model identity and modality controls in English', async () => {
  const { rpc } = models3Fixture()
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  // 切到英文后控件文案与无障碍名必须跟随词典，不能残留中文硬编码。
  renderer.setLocale('en')
  await settle(renderer)
  assert.equal(byAria(renderer, 'Model ID').props.value, 'm1')
  assert.equal(byAria(renderer, 'Text input').props.checked, true)
  assert.equal(byAria(renderer, 'Image input').props.disabled, false)
  assert.equal(byAria(renderer, 'Text output').props.disabled, true)
})

test('models page smart fill states an alias lookup without changing the adoption path', async () => {
  const groups = [{ key: 'contextWindow', field: 'contextWindow', path: ['contextWindow'], candidates: [{ id: 'c1', value: 256000, source: 'modelparams' }] }]
  const fill = (identity) => ({ ok: true, value: { mode: 'on', network: true, reasoningSupported: true, groups, sources: [], readonly: [], identity } })
  const aliasFixture = models3Fixture({
    'models3-fill': () => fill({ requestedModelId: 'cn:one', modelId: 'one', via: 'alias', kind: 'scope-prefix', recognizedBy: ['pi-ai', 'modelparams'] }),
  })
  const renderer = createRenderer(aliasFixture.rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  renderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(renderer)
  const note = renderer.findByTestId('model-smart-alias')
  assert.match(nodeText(note), /cn:one/)
  assert.match(nodeText(note), /「one」/)
  assert.match(nodeText(note), /模型身份参考/)
  // 别名提示不改变采纳路径：仍需一键填入 + 二次确认。
  assert.equal(byAria(renderer, '上下文容量').props.value, '131072')
  renderer.findByTestId('model-smart-auto-fill').props.onClick()
  await settle(renderer)
  assert.match(deepText(renderer), /将以下建议值填入对应输入框/)
  deepFindId(renderer, 'model-smart-fill-confirm').props.onClick()
  await settle(renderer)
  assert.equal(byAria(renderer, '上下文容量').props.value, '256000')
  // 精确身份（无 identity）不显示别名提示。
  const exactFixture = models3Fixture({ 'models3-fill': () => fill(undefined) })
  const exactRenderer = createRenderer(exactFixture.rpc)
  await exactRenderer.load()
  await openModelsRoute(exactRenderer, 'cpa')
  await openModelsModel(exactRenderer, 'm1')
  exactRenderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(exactRenderer)
  assert.equal(exactRenderer.hasTest('model-smart-alias'), false)
})

test('alpha.2 compaction budget is independent of maxTokens and drops legacy suggestions', async () => {
  const { rpc } = models3Fixture({ version: { ok: true, value: { current: '0.4.0-alpha.2' } } })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  openMaxTokensHelp(renderer)
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('model-maxTokens-budget')), /98304/)
  renderer.findByTestId('model-field-maxTokens').props.onChange({ target: { value: '80000' } })
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('model-maxTokens-budget')), /98304/)
  assert.equal(renderer.hasTest('model-maxTokens-recommend'), false)
  renderer.disposeFactory()
})

test('models page explains maxTokens as a request reservation and flags values that disable compaction', async () => {
  const { rpc } = models3Fixture({
    'models3-fill': () => ({ ok: true, value: { mode: 'on', network: false, reasoningSupported: true, groups: [], sources: [], readonly: [{ field: 'maxTokens', value: 235929, kind: 'capability-ceiling' }] } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  // 说明默认不占版面：悬停问号后才出现语义提示。
  assert.equal(renderer.hasTest('model-maxTokens-hint'), false, 'the explanation is hidden until the help icon is hovered')
  openMaxTokensHelp(renderer)
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('model-maxTokens-hint')), /单次请求的输出预留/)
  assert.match(nodeText(renderer.findByTestId('model-maxTokens-hint')), /不是模型能力上限/)
  // m1 生效值：窗口 131072 / maxTokens 8192 → min(104857, 131072−8192−65536)=57344
  assert.match(nodeText(renderer.findByTestId('model-maxTokens-budget')), /57344/)
  // 调到接近窗口的值 → 自动压缩阈值 ≤ 0，提示为禁用而非数字。
  renderer.findByTestId('model-field-maxTokens').props.onChange({ target: { value: '80000' } })
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('model-maxTokens-budget')), /自动压力压缩不可用/)
  // retain ≥ threshold 也会让 DSH 抛 TargetPressureConfigError：131072−55536−65536=10000，
  // retain=floor((131072−55536)×0.16)=12085 ≥ 10000，页面也必须报不可用而不是“约 10000”。
  renderer.findByTestId('model-field-maxTokens').props.onChange({ target: { value: '55536' } })
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('model-maxTokens-budget')), /自动压力压缩不可用/)
  // 合理值恢复数字估算：131072−16000−65536=49536。
  renderer.findByTestId('model-field-maxTokens').props.onChange({ target: { value: '16000' } })
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('model-maxTokens-budget')), /49536/)
  // 智能填充只把目录能力上限当只读信息展示，不进入建议/自动填入。
  renderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('model-maxTokens-capability')), /235929/)
  assert.equal(renderer.hasTest('model-suggestion-maxTokens'), false, 'the capability ceiling is never offered as a fill suggestion')

  // 只有 capability-ceiling 的只读项才展示为「目录声明上限」；其它只读 maxTokens 事实不冒充能力上限。
  const otherReadonly = createRenderer(models3Fixture({
    'models3-fill': () => ({ ok: true, value: { mode: 'on', network: false, reasoningSupported: true, groups: [], sources: [], readonly: [{ field: 'maxTokens', value: 999999, kind: 'api-parameter-max' }] } }),
  }).rpc)
  await otherReadonly.load()
  await openModelsRoute(otherReadonly, 'cpa')
  await openModelsModel(otherReadonly, 'm1')
  otherReadonly.findByTestId('model-smart-toggle').props.onClick()
  await settle(otherReadonly)
  assert.equal(otherReadonly.hasTest('model-maxTokens-capability'), false)

})

test('models page estimates maxTokens without materializing catalog-only defaults', async () => {
  // 模型条目未显式配置 maxTokens 时，compaction 的 reserved 实为 0（目录/通道默认不物化进请求头）：
  // m2 无 maxTokens，生效窗口取 profile.defaultContextWindow=200000 → 阈值 = 200000 − 0 − 65536 = 134464，
  // 而不是按目录能力上限报危险。
  const { rpc } = models3Fixture()
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm2')
  openMaxTokensHelp(renderer)
  await settle(renderer)
  assert.equal(renderer.findByTestId('model-field-maxTokens').props.value, '')
  assert.match(nodeText(renderer.findByTestId('model-maxTokens-budget')), /134464/)

  // 目录/通道默认值即使存在也不物化进请求头（compaction reserved 仍为 0）：
  // profile.defaultMaxTokens=999999 时输入框会显示继承值，但阈值仍按 reserved=0 计算。
  const catalogDefault = createRenderer(models3Fixture({
    'models3-open': (payload) => payload.route === 'builtin-gw'
      ? { ok: true, value: MODELS3_OPEN_BUILTIN }
      : { ok: true, value: { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, defaultContextWindow: 200000, defaultMaxTokens: 999999, models: [{ id: 'm2' }] } } },
  }).rpc)
  await catalogDefault.load()
  await openModelsRoute(catalogDefault, 'cpa')
  await openModelsModel(catalogDefault, 'm2')
  openMaxTokensHelp(catalogDefault)
  await settle(catalogDefault)
  assert.equal(catalogDefault.findByTestId('model-field-maxTokens').props.value, '', 'an inherited default never materializes into the draft input')
  assert.match(nodeText(catalogDefault.findByTestId('model-maxTokens-budget')), /134464/, 'but the estimate never subtracts a catalog-only default')
  assert.doesNotMatch(catalogDefault.text('settings.section'), /当前生效值/, 'no effective-value note is rendered')
})

test('models page recommends an output reservation from the context window', async () => {
  const openWithWindow = (contextWindow) => models3Fixture({
    'models3-open': (payload) => payload.route === 'builtin-gw'
      ? { ok: true, value: MODELS3_OPEN_BUILTIN }
      : { ok: true, value: { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, defaultContextWindow: contextWindow, models: [{ id: 'm1' }] } } },
  })
  const openWindow = async (contextWindow) => {
    const { rpc } = openWithWindow(contextWindow)
    const renderer = createRenderer(rpc)
    await renderer.load()
    await openModelsRoute(renderer, 'cpa')
    await openModelsModel(renderer, 'm1')
    openMaxTokensHelp(renderer)
    await settle(renderer)
    return renderer
  }
  // 没有独立的“填入建议值”按钮：推荐值随智能填充“一键填入”一起进草稿。
  const applyFill = async (renderer) => {
    renderer.findByTestId('model-smart-toggle').props.onClick()
    await settle(renderer)
    renderer.findByTestId('model-smart-auto-fill').props.onClick()
    await settle(renderer)
    deepFindId(renderer, 'model-smart-fill-confirm').props.onClick()
    await settle(renderer)
  }
  // 1M 上下文：建议 64K，填入后阈值 = min(800000, 1000000−65536−65536) = 800000。
  const million = await openWindow(1000000)
  assert.match(nodeText(million.findByTestId('model-maxTokens-recommend')), /64K/)
  assert.match(nodeText(million.findByTestId('model-maxTokens-recommend')), /800000/, 'the suggestion states the resulting compaction threshold')
  assert.equal(million.hasTest('model-maxTokens-apply-recommend'), false, 'no standalone apply button exists')
  await applyFill(million)
  assert.equal(million.findByTestId('model-field-maxTokens').props.value, '65536')
  assert.match(nodeText(million.findByTestId('model-maxTokens-budget')), /800000/)
  // 256K 上下文：建议 32K，填入后阈值 = 262144−32768−65536 = 163840。
  const quarter = await openWindow(262144)
  assert.match(nodeText(quarter.findByTestId('model-maxTokens-recommend')), /32K/)
  assert.match(nodeText(quarter.findByTestId('model-maxTokens-recommend')), /163840/)
  await applyFill(quarter)
  assert.equal(quarter.findByTestId('model-field-maxTokens').props.value, '32768')
  assert.match(nodeText(quarter.findByTestId('model-maxTokens-budget')), /163840/)
})

test('models page suggests leaving maxTokens empty when the window leaves no safe reservation', async () => {
  const { rpc } = models3Fixture({
    'models3-open': (payload) => payload.route === 'builtin-gw'
      ? { ok: true, value: MODELS3_OPEN_BUILTIN }
      : { ok: true, value: { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, defaultContextWindow: 70000, models: [{ id: 'm1' }] } } },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  openMaxTokensHelp(renderer)
  await settle(renderer)
  // 70000 − 78020 < 0：任何显式预留都满足不了 retain < threshold，只能建议留空。
  assert.match(nodeText(renderer.findByTestId('model-maxTokens-recommend')), /建议留空/)
  assert.equal(renderer.hasTest('model-maxTokens-apply-recommend'), false)
})

test('models page recommends 8K for 131072 windows and degrades to 2K near the leave-empty boundary', async () => {
  const openWithWindow = (contextWindow) => models3Fixture({
    'models3-open': (payload) => payload.route === 'builtin-gw'
      ? { ok: true, value: MODELS3_OPEN_BUILTIN }
      : { ok: true, value: { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, defaultContextWindow: contextWindow, models: [{ id: 'm1' }] } } },
  })
  const openWindow = async (contextWindow) => {
    const renderer = createRenderer(openWithWindow(contextWindow).rpc)
    await renderer.load()
    await openModelsRoute(renderer, 'cpa')
    await openModelsModel(renderer, 'm1')
    openMaxTokensHelp(renderer)
    await settle(renderer)
    return renderer
  }
  // 131072：60% 目标不可达，退化为最小安全档 8K，填入后阈值 57344。
  const small = await openWindow(131072)
  assert.match(nodeText(small.findByTestId('model-maxTokens-recommend')), /8K/)
  assert.match(nodeText(small.findByTestId('model-maxTokens-recommend')), /57344/)
  // 80068：硬安全边界只剩 2048，建议值退化为 2K（不再是 2 的幂），填入后阈值 12484。
  const boundary = await openWindow(80068)
  assert.match(nodeText(boundary.findByTestId('model-maxTokens-recommend')), /2K/)
  assert.match(nodeText(boundary.findByTestId('model-maxTokens-recommend')), /12484/)
})

test('models page smart fill distinguishes supported reasoning with no levels from missing metadata', async () => {
  let supported = true
  const { calls, rpc } = models3Fixture({
    'models3-fill': () => ({ ok: true, value: { mode: 'on', groups: [], sources: [], readonly: [], reasoningSupported: supported } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  renderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('model-smart-empty')), /此模型未获取到建议值/)
  assert.match(nodeText(renderer.findByTestId('model-smart-reasoning-empty')), /此模型支持开启思考，但未获取到思考等级建议值/)
  // 资料不支持思考：换成另一条明确的「不代表已声明等级」提示。
  supported = false
  renderer.findByTestId('model-smart-refresh').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-fill').length, 2)
  assert.match(nodeText(renderer.findByTestId('model-smart-reasoning-empty')), /资料中支持思考不代表已声明具体等级/)
  assert.doesNotMatch(nodeText(renderer.findByTestId('model-smart-reasoning-empty')), /此模型支持开启思考/)
})

test('models page smart fill drops a late reply after switching off and keeps the latest query', async () => {
  const resolver = []
  const { calls, rpc } = models3Fixture({ 'models3-fill': () => new Promise((resolve) => { resolver.push(resolve) }) })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  renderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(renderer)
  assert.equal(resolver.length, 1)
  assert.equal(renderer.hasTest('model-smart-loading'), true, 'an in-flight query is visible')
  // 关闭：停止/忽略在途任务，撤去未确认建议。
  renderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-smart-loading'), false)
  assert.equal(renderer.hasTest('model-smart-auto-fill'), false)
  assert.equal(resolver.length, 1, 'turning off never issues a request')
  // 晚到结果不得复活已关闭的建议，也不得改写草稿。
  resolver[0]({ ok: true, value: { groups: [{ key: 'contextWindow', field: 'contextWindow', path: ['contextWindow'], candidates: [{ id: 'x', value: 1, source: 's' }] }], sources: [], readonly: [] } })
  await settle(renderer, 3)
  assert.equal(renderer.hasTest('model-suggestion-contextWindow'), false, 'a late reply after OFF is ignored')
  assert.equal(byAria(renderer, '上下文容量').props.value, '131072', 'a late reply never overwrites the draft')
  // 再次开启：新查询为准，旧结果不覆盖新模型结果。
  renderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(renderer)
  assert.equal(resolver.length, 2)
  resolver[1]({ ok: true, value: { groups: [{ key: 'maxTokens', field: 'maxTokens', path: ['maxTokens'], candidates: [{ id: 'y', value: 2, source: 's' }] }], sources: [], readonly: [] } })
  await settle(renderer, 3)
  assert.equal(renderer.hasTest('model-suggestion-maxTokens'), true, 'the newest query result renders')
  assert.equal(renderer.hasTest('model-suggestion-contextWindow'), false, 'the stale result never renders alongside it')
  assert.equal(models3Calls(calls, 'models3-fill').length, 2)
})

test('models page keeps drafts through fill errors and save conflicts, then compares the latest state', async () => {
  let fillError = 'conflict'
  let opens = 0
  const latest = { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, models: [{ ...MODELS3_OPEN_CPA.profile.models[0], name: 'Server Renamed', contextWindow: 262144 }, MODELS3_OPEN_CPA.profile.models[1]] } }
  const { calls, rpc } = models3Fixture({
    'models3-fill': () => ({ ok: false, error: fillError }),
    'models3-save-model': () => ({ ok: false, error: 'conflict' }),
    'models3-open': () => { opens += 1; return { ok: true, value: opens === 1 ? MODELS3_OPEN_CPA : latest } },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  renderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('model-config-error')), /草稿仍保留/, 'a fill failure keeps the draft and explains itself')
  assert.equal(renderer.hasTest('model-smart-inline-bar'), false)
  // 未知错误码走通用文案，不泄露宿主内部信息。
  fillError = 'mystery-code'
  renderer.findByTestId('model-smart-refresh').props.onClick()
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('model-config-error')), /操作未完成：mystery-code/)
  // 保存冲突：草稿与原始输入保留，不自动重放、不强制覆盖。
  byAria(renderer, '模型显示名称').props.onChange({ target: { value: 'Edited' } })
  await settle(renderer)
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-save-model').length, 1)
  assert.match(nodeText(renderer.findByTestId('model-config-error')), /配置或版本在编辑后发生变化/)
  assert.equal(byAria(renderer, '模型显示名称').props.value, 'Edited', 'the conflicting draft is retained')
  assert.equal(renderer.hasTest('model-detail'), true, 'a conflict never navigates away')
  // 冲突对照：读取最新值并逐字段展示「最新配置 / 我的草稿」，绝不自动覆盖。
  assert.equal(renderer.hasTest('model-conflict'), true)
  renderer.findByTestId('model-conflict-compare').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-open').length, 2, 'comparison re-reads the route, it never writes')
  const conflictText = nodeText(renderer.findByTestId('model-conflict'))
  assert.match(conflictText, /最新配置: Server Renamed/)
  assert.match(conflictText, /我的草稿: Edited/)
  // 逐字段采用最新值只改该字段的草稿。
  latestRowButton(renderer, 'name').props.onClick()
  await settle(renderer)
  assert.equal(byAria(renderer, '模型显示名称').props.value, 'Server Renamed')
  assert.equal(byAria(renderer, '上下文容量').props.value, '131072', 'other fields keep the draft')
  // 以最新基线继续编辑：冲突态清除，且不触发任何写入。
  renderer.findByTestId('model-conflict-rebase').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-conflict'), false, 'rebasing clears the conflict state')
  assert.equal(models3Calls(calls, 'models3-save-model').length, 1, 'rebasing never writes')
})

test('models page route conflict compares latest fields and rebases without writing', async () => {
  let opens = 0
  const latest = { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, baseURL: 'https://remote.example/v1' } }
  const { calls, rpc } = models3Fixture({
    'models3-open': () => { opens += 1; return { ok: true, value: opens === 1 ? MODELS3_OPEN_CPA : latest } },
    'models3-save-route': () => ({ ok: false, error: 'conflict' }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  byAria(renderer, 'API地址').props.onChange({ target: { value: 'https://local.example/v1' } })
  await settle(renderer)
  renderer.findByTestId('model-route-save').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-save-route').length, 1)
  assert.deepEqual(models3Calls(calls, 'models3-save-route')[0].payload.patch, { baseURL: 'https://local.example/v1' })
  assert.equal(renderer.hasTest('model-route-conflict'), true)
  assert.equal(byAria(renderer, 'API地址').props.value, 'https://local.example/v1', 'the route draft is retained')
  renderer.findByTestId('model-route-compare').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-open').length, 2)
  assert.match(nodeText(renderer.findByTestId('model-route-conflict')), /最新配置: https:\/\/remote.example\/v1/)
  latestRowButton(renderer, 'baseURL').props.onClick()
  await settle(renderer)
  assert.equal(byAria(renderer, 'API地址').props.value, 'https://remote.example/v1')
  renderer.findByTestId('model-route-rebase').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-route-conflict'), false)
  assert.equal(models3Calls(calls, 'models3-save-route').length, 1, 'rebasing never writes')
})

test('models page ignores legacy per-suggestion acceptance and source-binding payloads', async () => {
  const filled = { ok: true, value: {
    mode: 'on', network: true, reasoningSupported: true, groups: [
      { key: 'contextWindow', field: 'contextWindow', path: ['contextWindow'], candidates: [{ id: 'c1', value: 256000, source: 'modelparams' }] },
    ],
    readonly: [{ field: 'output', value: ['text'], kind: 'capability', source: 'modelparams' }], sources: [{ sourceId: 'modelparams', status: 'ok' }],
    queryId: 'q1', selectedSource: '', bindingNeedsReview: true,
    candidates: [{ id: 'modelparams', name: 'modelparams' }, { id: 'openrouter', name: 'openrouter' }],
  } }
  const { calls, rpc } = models3Fixture({
    'models3-fill': () => filled,
    'models3-bind-source': () => ({ ok: true, value: { route: 'cpa', bound: true } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  renderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(renderer)
  // 宿主仍可能回传旧字段；界面必须完全忽略它们。
  assert.equal(renderer.hasTest('model-source-bind'), false)
  assert.equal(renderer.hasTest('model-source-unbind'), false)
  assert.equal(renderer.hasTest('model-accept-contextWindow'), false)
  assert.equal(renderer.hasTest('model-reject-contextWindow'), false)
  assert.doesNotMatch(renderer.text('settings.section'), /参考来源|记住参考关联|只读来源依据与参数范围|已保存/)
  assert.equal(calls.some((call) => call.endpoint === 'models3-bind-source'), false, 'the client never binds a source')
  // 建议仍在，且只能整组一键填入。
  assert.equal(renderer.hasTest('model-suggestion-contextWindow'), true)
  assert.equal(renderer.findAllByTestIdPrefix('model-smart-auto-fill').length, 1)
  assert.equal(models3Calls(calls, 'models3-fill').length, 1, 'legacy fields never trigger a re-query')
})

test('models page built-in providers support configuring models and connection parameters', async () => {
  const { calls, rpc } = models3Fixture()
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'builtin-gw')
  assert.deepEqual(models3Calls(calls, 'models3-open')[0].payload, { route: 'builtin-gw' })
  assert.equal(renderer.hasTest('model-route-detail'), true)
  // 内置渠道支持配置模型与连接，不虚构可写的 output 字段。
  assert.equal(renderer.findByTestId('model-open-b1').props.disabled, false, 'a built-in catalog model row stays editable')
  assert.equal(renderer.hasTest('model-delete-b1'), true)
  assert.equal(renderer.hasTest('model-add'), true)
  assert.equal(renderer.hasTest('model-discover'), true)
  assert.equal(renderer.hasTest('model-field-output'), false, 'no write slot is invented for a non-persistable output field')
  assert.equal(renderer.hasTest('model-route-save'), true, 'built-in connection parameters can be saved')
  // 协议来自宿主动态目录：只读展示，不可本地改写。
  const protocol = byAria(renderer, '协议')
  assert.equal(protocol.props.readOnly, true)
  assert.equal(protocol.props.value, 'openai-completions')
})

test('sidebar model drafts guard external panel navigation but not ordinary clicks', async t => {
  const renderer = createRenderer(models3Fixture().rpc)
  await renderer.load()
  await openModelsPage(renderer)
  const previous = globalThis.document
  t.after(() => { globalThis.document = previous })
  const listeners = new Set()
  const keys = new Set()
  globalThis.document = {
    addEventListener(type, fn) { (type === 'click' ? listeners : keys).add(fn) },
    removeEventListener(type, fn) { (type === 'click' ? listeners : keys).delete(fn) },
  }
  renderer.findByTestId('model-route-create').props.onClick()
  await settle(renderer)
  renderer.findByTestId('model-create-route').props.ref.current = { closest: () => ({}) }
  byAria(renderer, 'API地址').props.onChange({ target: { value: 'https://example.org' } })
  await settle(renderer)
  let blocked = 0
  window.confirm = () => false
  const click = navigation => {
    const target = { closest: selector => selector.includes('_panelRow') ? navigation : null }
    for (const listener of listeners) listener({ target, preventDefault() { blocked++ } })
  }
  click(null)
  assert.equal(blocked, 0)
  click({ closest: () => null, getAttribute: () => null })
  assert.equal(blocked, 1)
  const row = { matches: selector => selector.includes('treeitem'), closest: selector => selector.includes('data-row-key') ? row : null, getAttribute: () => null }
  for (const listener of keys) listener({ key: 'Enter', target: row, preventDefault() { blocked++ } })
  assert.equal(blocked, 2)
  renderer.unmount('settings.section')
  assert.equal(listeners.size, 0)
  assert.equal(keys.size, 0)
})

test('keyed provider cards subscribe independently and release their hooks on unmount', async () => {
  const slot = 'settings.models.provider-card'
  const renderer = createRenderer(models3Fixture().rpc, { mountOnly: [] })
  await renderer.load()
  const store = renderer.moduleExports().modelProviderIcons.quotaStore
  const baseline = store.listeners.size
  const count = renderer.registrationsWithComponents(slot).length
  assert.ok(count > 1)
  renderer.mount(slot)
  await renderer.flush()
  assert.equal(store.listeners.size, baseline + count)
  renderer.unmount(slot)
  assert.equal(store.listeners.size, baseline)
  renderer.mount(slot)
  renderer.unmount(slot)
  await renderer.flush()
  assert.equal(store.listeners.size, baseline)
})

test('official provider quota card renders cached text, parts, basis and fetched time without querying upstream', async () => {
  const slot = 'settings.models.provider-card'
  const { rpc, calls } = models3Fixture()
  const renderer = createRenderer(rpc, { mountOnly: [slot], slotProps: { [slot]: { configured: true, provider: { provider: 'sample' } } } })
  await renderer.load()
  const store = renderer.moduleExports().modelProviderIcons.quotaStore
  const fetchedAt = Date.now()
  const show = async (window, overrides = {}) => {
    store.publish({ providers: [{ provider: 'sample', adapted: true, enabled: true, fetchedAt, windows: [window], ...overrides }] })
    await renderer.flush()
    return renderer.hasTest('provider-card-quota-sample') ? nodeText(renderer.findByTestId('provider-card-quota-sample')) : ''
  }
  const points = { id: 'points', text: '1234.25 points' }
  const text = await show(points)
  assert.match(text, /1234\.25 points/)
  assert.ok(text.includes(new Date(fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })))
  assert.match(await show({ id: 'plan', parts: [{ text: '1K' }, { text: '2K' }] }), /1K · 2K/)
  assert.match(await show({ id: 'daily', percent: 0 }), /已用.*0%/)
  assert.match(await show({ id: 'daily', percent: 65, remaining: true }), /剩余.*65%/)
  assert.match(await show({ id: 'balance', text: '¥-3.00' }), /¥-3\.00/)
  assert.equal(await show({ id: 'broken' }), '')
  assert.equal(await show(points, { adapted: false }), '')
  assert.equal(await show(points, { enabled: false }), '')
  assert.equal(calls.filter(({ endpoint }) => endpoint === 'quota' || endpoint === 'quota-refresh').length, 0)
})

test('models footer respects dirty drafts and never replays a consumed tab after remount', async () => {
  const renderer = createRenderer(models3Fixture().rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  byAria(renderer, '模型显示名称').props.onChange({ target: { value: 'draft' } })
  await settle(renderer)
  let confirms = 0
  window.confirm = () => { confirms++; return false }
  renderer.findByTestId('models-footer-quota-link').props.onClick()
  await settle(renderer)
  assert.equal(confirms, 1)
  assert.equal(byAria(renderer, '模型显示名称').props.value, 'draft')
  window.confirm = () => true
  renderer.findByTestId('models-footer-quota-link').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-detail'), false)
  renderer.unmount('settings.section')
  renderer.mount('settings.section')
  await settle(renderer)
  assert.equal(renderer.findByTestId('service-tab-overview').props['aria-selected'], 'true')
})

test('models footer uses visible settings navigation instead of the drawer or hidden shortcut', async t => {
  const renderer = createRenderer(models3Fixture().rpc)
  await renderer.load()
  renderer.unmount('settings.section')
  const clicks = []
  const previous = globalThis.document
  t.after(() => { globalThis.document = previous })
  const nav = { querySelectorAll: () => [
    { textContent: '额度查询', style: { display: 'none' }, click: () => clicks.push('hidden') },
    { textContent: '服务控制', click: () => clicks.push('service') },
  ] }
  globalThis.document = {
    querySelector: selector => selector.includes('data-shortcut-modal="settings"') ? nav : null,
    querySelectorAll: () => [{ textContent: '额度查询', click: () => clicks.push('drawer') }],
  }
  renderer.findByTestId('models-footer-quota-link').props.onClick()
  globalThis.document = previous
  assert.deepEqual(clicks, ['service'])
  renderer.mount('settings.section')
  await settle(renderer)
  assert.equal(renderer.findByTestId('service-tab-quota').props['aria-selected'], 'true')
})

test('models page warns before discarding a dirty draft on back navigation', async () => {
  const { rpc } = models3Fixture()
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  // 干净草稿：返回无需确认。
  await openModelsModel(renderer, 'm1')
  renderer.findByTestId('model-detail-back').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-route-detail'), true)
  // 编辑后返回：默认拒绝离开（未确认时保留草稿）。
  await openModelsModel(renderer, 'm1')
  byAria(renderer, '模型显示名称').props.onChange({ target: { value: 'Changed' } })
  await settle(renderer)
  renderer.findByTestId('model-detail-back').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-detail'), true, 'a dirty draft blocks navigation without confirmation')
  const confirms = []
  globalThis.window.confirm = (message) => { confirms.push(message); return false }
  renderer.findByTestId('model-detail-back').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-detail'), true)
  assert.equal(confirms.length, 1)
  assert.match(confirms[0], /未保存/)
  // 确认后才真正离开，草稿被丢弃。
  globalThis.window.confirm = () => true
  renderer.findByTestId('model-detail-back').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-route-detail'), true)
  delete globalThis.window.confirm
})

test('models page conflict rebase keeps the local draft (including invalid input) and only writes on explicit save', async () => {
  let saves = 0
  let opens = 0
  // 最新基线也修改未触碰的 contextWindow：rebase 必须带入该值，不能静默覆盖外部修改。
  const latest = { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, models: [{ ...MODELS3_OPEN_CPA.profile.models[0], name: 'Server Renamed', contextWindow: 256000 }, MODELS3_OPEN_CPA.profile.models[1]] } }
  const { calls, rpc } = models3Fixture({
    'models3-open': () => { opens += 1; return { ok: true, value: opens === 1 ? MODELS3_OPEN_CPA : latest } },
    'models3-save-model': () => { saves += 1; return saves === 1 ? { ok: false, error: 'conflict' } : { ok: true, value: { route: 'cpa', saved: true, undoable: true, recoveryRecorded: true, credentialValueRestored: false } } },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  byAria(renderer, '模型显示名称').props.onChange({ target: { value: 'Local Name' } })
  await settle(renderer)
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-conflict'), true)
  // 「读取最新值」必须显式点击：仅出现冲突不触网、不覆盖草稿。
  assert.equal(models3Calls(calls, 'models3-open').length, 1, 'showing the conflict never re-reads the latest state')
  renderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-conflict'), true, 'successful metadata query cannot dismiss an unresolved save conflict')
  assert.equal(byAria(renderer, '模型显示名称').props.value, 'Local Name')
  // 冲突态下再把最大输出改成不可解析的文本：本地校验会拒绝写，但草稿必须原样留着。
  byAria(renderer, '模型最大输出').props.onChange({ target: { value: '12X' } })
  await settle(renderer)
  renderer.findByTestId('model-conflict-compare').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-open').length, 2, 'the comparison is an explicit read')
  const compared = nodeText(renderer.findByTestId('model-conflict'))
  assert.match(compared, /最新配置: Server Renamed/)
  assert.match(compared, /我的草稿: Local Name/)
  assert.match(compared, /最新配置: 8192 · 我的草稿: 12X/, 'the unparseable draft text is shown as-is beside the latest value')
  // 对照本身不自动采纳任何最新值。
  assert.equal(byAria(renderer, '模型显示名称').props.value, 'Local Name')
  assert.equal(byAria(renderer, '模型最大输出').props.value, '12X')
  // 以最新为基线继续编辑：草稿（含无效值）整体保留，只清冲突态，不写入。
  renderer.findByTestId('model-conflict-rebase').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-conflict'), false, 'rebasing clears the conflict state')
  assert.equal(byAria(renderer, '模型显示名称').props.value, 'Local Name', 'rebasing keeps the local draft')
  assert.equal(byAria(renderer, '模型最大输出').props.value, '12X', 'rebasing keeps even an invalid draft value')
  assert.equal(byAria(renderer, '上下文容量').props.value, '256000', 'untouched fields adopt external changes instead of being reverted on save')
  assert.equal(saves, 1, 'rebasing never writes')
  // 无效值仍被本地校验拦下：不发出第二次写。
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  assert.equal(saves, 1, 'the retained invalid value blocks the write instead of sending NaN')
  assert.match(nodeText(renderer.findByTestId('model-config-error')), /参数组合或输入无效/)
  // 修好后保存：相对**最新基线**只提交本地改动。
  byAria(renderer, '模型最大输出').props.onChange({ target: { value: '20K' } })
  await settle(renderer)
  renderer.findByTestId('model-detail-save').props.onClick()
  await settle(renderer)
  assert.equal(saves, 2)
  assert.deepEqual(models3Calls(calls, 'models3-save-model')[1].payload, {
    sessionId: 's-cpa', modelId: 'm1', originalModelId: 'm1', add: false, patch: { name: 'Local Name', maxTokens: 20000 }, unset: [],
  }, 'after rebasing, only the local deltas against the latest baseline are written')
})

test('models page blocks sub-tab and primary-tab switches while a model draft is dirty', async () => {
  delete globalThis.window.confirm
  const { rpc } = models3Fixture()
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  byAria(renderer, '模型显示名称').props.onChange({ target: { value: 'Dirty Draft' } })
  await settle(renderer)
  // 无确认函数：离开守卫默认拒绝。
  renderer.findByTestId('models-tab-subagent').props.onClick()
  await settle(renderer)
  assert.equal(renderer.findByTestId('models-tab-providers').props['aria-selected'], 'true', 'a dirty draft blocks the models sub-tab switch')
  assert.equal(renderer.hasTest('model-detail'), true)
  assert.equal(renderer.hasTest('subagent-section'), false)
  // 用户拒绝确认：仍留在详情，草稿不丢。
  const confirms = []
  globalThis.window.confirm = (message) => { confirms.push(message); return false }
  renderer.findByTestId('models-tab-subagent').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-detail'), true)
  assert.equal(renderer.hasTest('subagent-section'), false)
  assert.equal(confirms.length, 1)
  assert.match(confirms[0], /未保存/)
  // 主标签切换受同一守卫：确认前不换页。
  renderer.findByTestId('service-tab-usage').props.onClick()
  await settle(renderer)
  assert.equal(renderer.findByTestId('service-tab-models').props['aria-selected'], 'true', 'the primary tab switch is guarded too')
  assert.equal(renderer.findByTestId('service-tab-usage').props['aria-selected'], 'false')
  assert.equal(renderer.hasTest('model-detail'), true)
  assert.equal(confirms.length, 2)
  // 确认后子标签才真正切换。
  globalThis.window.confirm = () => true
  renderer.findByTestId('models-tab-subagent').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('subagent-section'), true)
  assert.equal(renderer.hasTest('model-detail'), false, 'the confirmed switch discards the draft')
  delete globalThis.window.confirm
})

test('models page live test requires an explicit confirmation with content, budget and timeout', async () => {
  let commitOk = true
  // 行内测试的进度计时用 window.setInterval；测试替身的 window 没有它，
  // 这里按真实语义补上最小实现，避免用例结束后残留未捕获的定时器错误。
  const intervals = []
  const { calls, rpc } = models3Fixture({
    'models3-test-preview': (payload) => ({ ok: true, value: { planId: 'plan-test-' + payload.modelId, text: 'ping', system: 'Reply with OK.', maxTokens: 30000, timeoutMs: 120000, mayCharge: true, scope: 'basic-text-call' } }),
    'models3-test-commit': () => ({ ok: true, value: { ok: commitOk, durationMs: 150, failure: commitOk ? undefined : { code: 'TIMEOUT' } } }),
  })
  const renderer = createRenderer(rpc)
  globalThis.window.setInterval = (callback) => { intervals.push(callback); return intervals.length }
  globalThis.window.clearInterval = () => {}
  try {
    await renderer.load()
    await openModelsRoute(renderer, 'cpa')
    const rowTest = renderer.findByTestId('model-test-m1')
    assert.equal(rowTest.props['aria-label'], '主动测试保存状态 m1')
    assert.equal(renderer.hasTest('model-plan'), false, 'no plan card exists before the row test')
    // 可能计费的真实调用：点击只出确认卡，不发起调用。
    rowTest.props.onClick()
    await settle(renderer)
    assert.deepEqual(models3Calls(calls, 'models3-test-preview')[0].payload, { sessionId: 's-cpa', modelId: 'm1' })
    assert.equal(models3Calls(calls, 'models3-test-commit').length, 0, 'the preview never starts the billable call')
    const details = nodeText(renderer.findByTestId('model-test-details'))
    assert.match(details, /固定短文本/, 'the confirmation states what will be sent')
    assert.match(details, /maxTokens=30000/)
    assert.match(details, /120000ms/)
    assert.match(details, /可能计费/)
    assert.equal(renderer.findByTestId('model-plan-confirm').props.disabled, false)
    renderer.findByTestId('model-plan-confirm').props.onClick()
    await settle(renderer)
    assert.deepEqual(models3Calls(calls, 'models3-test-commit')[0].payload, { planId: 'plan-test-m1' })
    assert.match(renderer.text('settings.section'), /基础文本调用成功.*150 ms/)
    assert.equal(renderer.hasTest('model-route-history'), false)
    // 失败结果必须显式报告为失败，不伪装成功。
    commitOk = false
    renderer.findByTestId('model-test-m1').props.onClick()
    await settle(renderer)
    renderer.findByTestId('model-plan-confirm').props.onClick()
    await settle(renderer)
    assert.equal(models3Calls(calls, 'models3-test-commit').length, 2)
    assert.match(renderer.text('settings.section'), /基础文本调用失败或未完成.*150 ms.*TIMEOUT/)
    // 窄行（只有 id）同样先确认；行测试按 item.id 发起。
    renderer.findByTestId('model-test-m2').props.onClick()
    await settle(renderer)
    assert.deepEqual(models3Calls(calls, 'models3-test-preview').at(-1).payload, { sessionId: 's-cpa', modelId: 'm2' })
    // 详情页把草稿与生效值分开：未声明的容量不再被旧值填回输入框。
    await openModelsModel(renderer, 'm2')
    assert.equal(renderer.findByTestId('model-detail').props['data-model-id'], 'm2')
    assert.equal(renderer.findByTestId('model-field-contextWindow').props.value, '', 'an inherited provider default never fills the draft')
    assert.doesNotMatch(renderer.text('settings.section'), /当前生效值/)
    assert.equal(renderer.findByTestId('model-field-maxTokens').props.value, '', 'an undefined provider default renders empty')
  } finally {
    delete globalThis.window.setInterval
    delete globalThis.window.clearInterval
  }
})

test('models page live test from the saved model detail asks before spending tokens', async () => {
  const { calls, rpc } = models3Fixture({
    'models3-test-preview': () => ({ ok: true, value: { planId: 'plan-detail', text: 'ping', maxTokens: 30000, timeoutMs: 120000, mayCharge: true } }),
    'models3-test-commit': () => ({ ok: true, value: { ok: true } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  // 干净的已保存模型可以直接测试。
  const detailTest = renderer.findByTestId('model-detail-test')
  assert.equal(detailTest.props.disabled, false)
  detailTest.props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-test-preview')[0].payload, { sessionId: 's-cpa', modelId: 'm1' })
  assert.equal(models3Calls(calls, 'models3-test-commit').length, 0, 'the detail test also stops at the confirmation step')
  assert.match(nodeText(renderer.findByTestId('model-test-plan')), /maxTokens=30000/)
  renderer.findByTestId('model-test-confirm').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-test-commit')[0].payload, { planId: 'plan-detail' })
})

test('models homepage availability switch with no affected references commits immediately', async () => {
  const snapshot = structuredClone(MODELS3_SNAPSHOT)
  snapshot.routes[0].enabled = true
  const { calls, rpc } = models3Fixture({
    'models3-snapshot': () => ({ ok: true, value: structuredClone(snapshot) }),
    'models3-enabled-preview': (payload) => ({ ok: true, value: { planId: payload.modelId ?? 'enabled-plan', modelId: payload.modelId, enabled: payload.enabled, configurationRetained: true } }),
    'models3-enabled-commit': ({ planId }) => { if (planId === 'enabled-plan') snapshot.routes[0].enabled = false; return { ok: true, value: { enabled: false } } },
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  const toggle = renderer.findByTestId('model-route-enabled')
  assert.equal(toggle.props['aria-checked'], true)
  toggle.props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-enabled-preview')[0].payload, { sessionId: 's-cpa', enabled: false })
  assert.equal(models3Calls(calls, 'models3-enabled-commit').length, 1, 'the route switch commits immediately, no plan step')
  assert.equal(renderer.hasTest('model-plan'), false, 'no confirmation card is rendered for the availability switch')
  assert.equal(renderer.findByTestId('model-route-enabled').props['aria-checked'], false)
  assert.equal(models3Calls(calls, 'models3-save-route').length, 0)
  assert.equal(models3Calls(calls, 'models3-remove-commit').length, 0)
  // 单模型开关同样直接提交（带 expected 乐观并发），不等二次确认。
  const snapshotsBefore = models3Calls(calls, 'models3-snapshot').length
  renderer.findByTestId('model-enabled-m1').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-enabled-preview').at(-1).payload, { sessionId: 's-cpa', modelId: 'm1', enabled: false })
  assert.deepEqual(models3Calls(calls, 'models3-enabled-commit').at(-1).payload, { planId: 'm1' })
  assert.equal(models3Calls(calls, 'models3-snapshot').length > snapshotsBefore, true, 'a successful switch refreshes the snapshot')
})

test('models homepage availability switch confirms the affected references before disabling', async () => {
  const snapshot = structuredClone(MODELS3_SNAPSHOT)
  snapshot.routes[0].enabled = true
  const { calls, rpc } = models3Fixture({
    'models3-snapshot': () => ({ ok: true, value: structuredClone(snapshot) }),
    'models3-enabled-preview': () => ({ ok: true, value: { planId: 'enabled-plan', enabled: false, previous: true, references: [{ kind: 'subagent-route', provider: 'cpa', model: 'm1' }], configurationRetained: true, credentialRetained: true } }),
    'models3-enabled-commit': () => ({ ok: true, value: { enabled: false } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  renderer.findByTestId('model-route-enabled').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-enabled-commit').length, 0, 'a referenced provider never flips before confirmation')
  const dialog = deepFind(renderer, node => node.props?.open && node.props.title === '停用渠道：cpa')
  assert.match(deepText({ roots: () => [dialog] }), /子代理主模型/, 'references belong inside the confirmation dialog')
  const plan = nodeText(deepFindId(renderer, 'model-availability-references'))
  assert.match(plan, /子代理主模型/)
  assert.match(plan, /cpa \/ m1/)
  assert.match(plan, /配置与密钥保留/)
  assert.ok(deepFind(renderer, (node) => node.props?.title === '停用渠道：cpa'))
  deepFindId(renderer, 'model-plan-confirm').props.onClick()
  await settle(renderer)
  assert.deepEqual(models3Calls(calls, 'models3-enabled-commit')[0].payload, { planId: 'enabled-plan' })
})

test('models page shows a modal when deletion or disabling fails', async () => {
  const { calls, rpc } = models3Fixture({
    'models3-remove-preview': (payload) => payload.modelIds ? rpcError('last-model-undeletable') : { ok: true, value: { planId: 'remove-route', route: 'cpa', removeRoute: true } },
    'models3-remove-commit': () => rpcError('removal-blocked'),
    'models3-enabled-preview': () => rpcError('conflict'),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  const click = async (id) => { await deepFindId(renderer, id).props.onClick(); await settle(renderer) }
  const assertErrorModal = async (text) => {
    assert.equal(renderer.hasTest('model-config-error'), false, 'no bottom-of-page error')
    assert.match(nodeText(deepFindId(renderer, 'model-action-error')), text)
    await click('model-action-error-dismiss')
    assert.throws(() => deepFindId(renderer, 'model-action-error'), /was not rendered/)
  }
  await click('model-delete-m1')
  await assertErrorModal(/不能删除自定义渠道的最后一个模型/)
  assert.equal(models3Calls(calls, 'models3-remove-commit').length, 0)
  await click('model-route-menu')
  await click('model-route-delete')
  await click('model-plan-confirm')
  await assertErrorModal(/子代理引用/)
  await click('model-enabled-m1')
  await assertErrorModal(/配置或状态已发生变化，未执行此操作/)
  assert.equal(deepFindId(renderer, 'model-enabled-m1').props['aria-checked'], true)
})

test('models page previews exact model references and will not submit an older provider-wide plan', async () => {
  let olderHost = false
  const { calls, rpc } = models3Fixture({
    'models3-enabled-preview': () => ({ ok: true, value: { planId: 'preview', enabled: false, ...(olderHost ? {} : { modelId: 'm1' }), references: [{ kind: 'subagent-fallback', provider: 'cpa', model: 'm1' }] } }),
    'models3-enabled-commit': () => ({ ok: true, value: { enabled: false, modelId: 'm1' } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  const click = async (id) => { await deepFindId(renderer, id).props.onClick(); await settle(renderer) }
  await click('model-enabled-m1')
  assert.match(nodeText(deepFindId(renderer, 'model-availability-references')), /子代理回退模型.*cpa \/ m1/)
  assert.ok(deepFind(renderer, (node) => node.props?.title === '停用模型：m1'))
  await click('model-disable-cancel')
  assert.equal(models3Calls(calls, 'models3-enabled-commit').length, 0)
  olderHost = true
  await click('model-enabled-m1')
  assert.match(nodeText(deepFindId(renderer, 'model-action-error')), /不支持按模型预览/)
  assert.equal(models3Calls(calls, 'models3-enabled-commit').length, 0)
  await click('model-action-error-dismiss')
  olderHost = false
  await click('model-enabled-m1')
  await click('model-plan-confirm')
  assert.equal(models3Calls(calls, 'models3-enabled-commit').length, 1)
  assert.equal(deepFindId(renderer, 'model-enabled-m1').props['aria-checked'], false)
})

test('subagent settings load recent dispatches only on demand and keep results on failure', async () => {
  let reads = 0
  const { rpc } = models3Fixture({ 'subagent-dispatches': payload => {
    assert.deepEqual(payload, { limit: 10 })
    return ++reads === 1 ? { ok: true, value: { records: [{ childId: 'worker', provider: 'abc', model: 'xyz', status: 'running' }] } } : { ok: false }
  } })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)
  renderer.findByTestId('models-tab-subagent').props.onClick()
  await settle(renderer)
  assert.equal(reads, 0)
  const load = renderer.findByTestId('subagent-history-read').props.onClick
  await Promise.all([load(), load()])
  await settle(renderer)
  assert.equal(reads, 1)
  assert.match(nodeText(renderer.findByTestId('subagent-history')), /worker.*abc.*xyz/)
  await load()
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('subagent-history')), /失败.*worker/)
  renderer.disposeFactory()
})

test('provider filter excludes model names and keeps models in the right pane', async () => {
  const snapshot = structuredClone(MODELS3_SNAPSHOT)
  snapshot.routes[0].modelIndex = [{ id: 'm1', name: 'One', api: '' }]
  for (let i = 0; i < 8; i++) snapshot.routes.push({ route: `extra${i}`, displayName: `Extra${i}` })
  const { calls, rpc } = models3Fixture({ 'models3-snapshot': { ok: true, value: snapshot } })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)
  renderer.findByTestId('model-tree-search').props.onChange({ target: { value: 'CPA' } })
  await settle(renderer)
  assert.equal(renderer.hasTest('model-route-open-builtin-gw'), false)
  assert.equal(models3Calls(calls, 'models3-open').length, 0)
  assert.equal(renderer.findAllByTestIdPrefix('model-tree-item-').length, 0)
  assert.doesNotMatch(nodeText(renderer.findByTestId('model-provider-list')), /One/)
  renderer.findByTestId('model-route-open-cpa').props.onClick()
  await settle(renderer)
  renderer.findByTestId('model-open-m1').props.onClick()
  await settle(renderer)
  assert.equal(renderer.findByTestId('model-detail').props['data-model-id'], 'm1')
  assert.equal(renderer.hasTest('model-route-detail'), true)
  renderer.findByTestId('model-detail-back').props.onClick()
  await settle(renderer)
  assert.equal(renderer.findByTestId('model-tree-search').props.value, 'CPA')
  assert.equal(renderer.hasTest('model-detail'), false)
  assert.equal(models3Calls(calls, 'models3-open').length, 1)
  renderer.disposeFactory()
})

test('model workspace follows measured width and moves focus only when the list is hidden', async () => {
  for (const width of [600, 1200]) {
    const focused = []
    const { rpc } = models3Fixture()
    const renderer = createRenderer(rpc, { wireRefs: true, refElement: (node) => {
      const id = node.props?.['data-testid']
      if (id === 'model-workspace') return { getBoundingClientRect: () => ({ width }) }
      if (id === 'model-provider-content' || id === 'model-provider-placeholder') return { focus: () => focused.push('detail') }
      return {}
    } })
    await renderer.load()
    await openModelsPage(renderer)
    assert.equal(renderer.findByTestId('model-workspace').props['data-narrow'], width <= 819)
    assert.equal(renderer.hasTest('model-route-detail'), width > 819)
    assert.equal(renderer.hasTest('model-provider-placeholder'), width <= 819)
    const trigger = { focus: (options) => focused.push(['origin', options]) }
    renderer.findByTestId('model-route-open-cpa').props.onClick({ currentTarget: trigger })
    await settle(renderer)
    assert.equal(renderer.findByTestId('model-route-open-cpa').props['aria-current'], true)
    if (width <= 819) renderer.findByTestId('model-tree-back').props.onClick()
    else assert.equal(renderer.hasTest('model-tree-back'), false)
    await settle(renderer)
    // 宽屏两栏并列：焦点留在用户操作的控件上；窄栏列表被隐藏：进入详情，返回时回到原按钮。
    assert.deepEqual(focused, width <= 819 ? ['detail', ['origin', { preventScroll: true }]] : [])
    renderer.disposeFactory()
  }
})

test('models homepage switches a single provider detail on click', async () => {
  const { calls, rpc } = models3Fixture()
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)
  assert.equal(renderer.hasTest('model-workspace'), true)
  assert.equal(renderer.hasTest('model-provider-placeholder'), true)
  assert.equal(renderer.findByTestId('model-route-open-cpa').props['aria-current'], false)
  assert.equal(renderer.findByTestId('model-route-open-builtin-gw').props['aria-current'], false)
  renderer.findByTestId('model-route-open-cpa').props.onClick()
  await settle(renderer)
  assert.equal(renderer.findByTestId('model-route-open-cpa').props['aria-current'], true)
  assert.equal(renderer.findAllByTestIdPrefix('model-provider-content').length, 1)
  assert.equal(renderer.hasTest('model-route-detail'), true)
  assert.deepEqual(models3Calls(calls, 'models3-open').at(-1).payload, { route: 'cpa' })
  assert.equal(renderer.findByTestId('model-route-open-builtin-gw').props['aria-current'], false, 'opening one row keeps the others collapsed')
  // 打开另一个渠道：同一时刻只有一个正文。
  renderer.findByTestId('model-route-open-builtin-gw').props.onClick()
  await settle(renderer)
  assert.equal(renderer.findByTestId('model-route-open-builtin-gw').props['aria-current'], true)
  assert.equal(renderer.findByTestId('model-route-open-cpa').props['aria-current'], false)
  assert.equal(renderer.findAllByTestIdPrefix('model-provider-content').length, 1)
  assert.deepEqual(models3Calls(calls, 'models3-open').at(-1).payload, { route: 'builtin-gw' })
  // 重复点击同一供应商不折叠、不再打开新会话。
  const opens = models3Calls(calls, 'models3-open').length
  renderer.findByTestId('model-route-open-builtin-gw').props.onClick()
  await settle(renderer)
  assert.equal(renderer.findByTestId('model-route-open-builtin-gw').props['aria-current'], true)
  assert.equal(renderer.findAllByTestIdPrefix('model-provider-content').length, 1)
  assert.equal(models3Calls(calls, 'models3-open').length, opens)
  assert.equal(models3Calls(calls, 'models3-discover').length, 0)
  assert.equal(models3Calls(calls, 'models3-fill').length, 0)
})

test('models page explains the smart-fill toggle and provider switch through focus and hover tooltips', async () => {
  const { rpc } = models3Fixture()
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  // 渠道启停：悬停与聚焦都弹出边界说明，离开/失焦/Esc 收起。
  const routeToggle = renderer.findByTestId('model-route-enabled')
  routeToggle.props.onMouseEnter({ clientX: 120, clientY: 60 })
  await settle(renderer)
  assert.equal(renderer.hasTest('model-route-enabled-help'), true)
  assert.match(nodeText(renderer.findByTestId('model-route-enabled-help')), /关闭后该渠道不再可选/)
  renderer.findByTestId('model-route-enabled').props.onMouseLeave()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-route-enabled-help'), false)
  renderer.findByTestId('model-route-enabled').props.onFocus({ currentTarget: { getBoundingClientRect: () => ({ right: 40, bottom: 30 }) } })
  await settle(renderer)
  assert.equal(renderer.hasTest('model-route-enabled-help'), true)
  renderer.findByTestId('model-route-enabled').props.onKeyDown({ key: 'Escape' })
  await settle(renderer)
  assert.equal(renderer.hasTest('model-route-enabled-help'), false)

  // 智能填充：悬停与聚焦都说明「不获取渠道列表、不发推理请求」。
  // 提示层用的是 id（不是 testid），与真实 DOM 的可访问性关联一致。
  await openModelsModel(renderer, 'm1')
  const smartToggle = renderer.findByTestId('model-smart-toggle')
  assert.equal(smartToggle.props['aria-describedby'], undefined)
  smartToggle.props.onMouseEnter({ currentTarget: { getBoundingClientRect: () => ({ left: 10, bottom: 20 }) } })
  await settle(renderer)
  const help = idNode(renderer, 'model-smart-help')
  assert.ok(help, 'the smart-fill tooltip renders on hover')
  assert.match(nodeText(help), /不会获取当前渠道模型列表，也不会发送推理请求/)
  assert.equal(renderer.findByTestId('model-smart-toggle').props['aria-describedby'], 'model-smart-help')
  renderer.findByTestId('model-smart-toggle').props.onMouseLeave()
  await settle(renderer)
  assert.equal(idNode(renderer, 'model-smart-help'), undefined)
  renderer.findByTestId('model-smart-toggle').props.onFocus({ currentTarget: { getBoundingClientRect: () => ({ left: 10, bottom: 20 }) } })
  await settle(renderer)
  assert.ok(idNode(renderer, 'model-smart-help'), 'focus also opens the tooltip')
  renderer.findByTestId('model-smart-toggle').props.onBlur()
  await settle(renderer)
  assert.equal(idNode(renderer, 'model-smart-help'), undefined)
})

test('models page clears a stale smart-fill error once a retry succeeds', async () => {
  let ok = false
  const { calls, rpc } = models3Fixture({
    'models3-fill': () => (ok ? { ok: true, value: { mode: 'on', groups: [], sources: [], readonly: [] } } : { ok: false, error: 'network-down' }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')
  await openModelsModel(renderer, 'm1')
  renderer.findByTestId('model-smart-toggle').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-config-error'), true, 'the failed query surfaces its error')
  ok = true
  renderer.findByTestId('model-smart-refresh').props.onClick()
  await settle(renderer)
  assert.equal(models3Calls(calls, 'models3-fill').length, 2)
  assert.equal(renderer.hasTest('model-config-error'), false, 'a successful retry clears the stale error')
})

// 词典笔误守卫：不同导航项必须映射到不同英文文案（2.1.1 曾把 tabs.usage 写成 Models，
// 与 tabs.models 撞名，英文界面下「模型统计」被显示成「模型配置」）。
test('client dictionaries keep distinct English labels for distinct navigation tabs', async () => {
  const { readClientSource } = await import('../scripts/client-source.mjs')
  const { source } = await readClientSource()
  // 两个词典都是同缩进的 `const zh/en = { ... }` 字面量，截到同缩进闭括号为止
  const dict = (decl) => {
    const start = source.indexOf(decl)
    const body = source.slice(start + decl.length - 1)
    const end = body.indexOf('\n    }')
    const block = body.slice(0, end === -1 ? body.length : end)
    const entries = {}
    for (const match of block.matchAll(/'([\w.]+)':\s*'((?:[^'\\]|\\.)*)'/g)) entries[match[1]] = match[2]
    return entries
  }
  const zhStart = source.indexOf('const zh = {')
  const enStart = source.indexOf('const en = {')
  assert.ok(zhStart > 0 && enStart > 0, 'both dictionaries must exist in the client source')
  const zh = dict('const zh = {')
  const en = dict('const en = {')
  for (const key of ['tabs.overview', 'tabs.usage', 'tabs.models', 'tabs.quota']) {
    assert.ok(key in zh && key in en, `${key} must exist in both dictionaries`)
    assert.notEqual(zh[key], en[key], `${key} must be translated`)
  }
  const labels = ['tabs.overview', 'tabs.usage', 'tabs.models', 'tabs.quota'].map((key) => en[key])
  assert.equal(new Set(labels).size, labels.length, 'English tab labels must be distinct')
  assert.notEqual(en['tabs.usage'], en['tabs.models'], 'usage must not reuse the models label')
  assert.equal(zh['skills.refresh'], '刷新技能列表')
  assert.equal(en['skills.refresh'], 'Refresh skill list')
  for (const key of ['sessions.glyph.expand', 'sessions.glyph.collapse']) {
    assert.equal(key in zh, false, `${key} must be removed from the zh dictionary`)
    assert.equal(key in en, false, `${key} must be removed from the en dictionary`)
  }
})

// 0.2.2-alpha.3 的官方图标槽：注册 id 必须与 settings.section 的 id 一一对应，
// 渲染出的 svg 带 data-dshsvc-official-icon 标记——CSS 靠它判断「官方图标已接管」，
// 不再藏包裹层、不再画 mask（老宿主没有该槽与标记，回退规则照常生效）。
test('settings nav icons register into the official settings.section.icon slot', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.2.2-alpha.3', instanceId: 'fixture' } }
    return { ok: false, error: 'fixture' }
  })
  await renderer.load()

  const entries = renderer.registrationsWithComponents('settings.section.icon')
  const byId = new Map(entries.map((entry) => [entry.options.id, entry]))
  // 注册 id 必须与 settings.section 的 id 一一对应；后四个分节由各自的快捷入口开关
  // 按需注册，外壳对未注册的 id 直接跳过（幂等），所以这里按已知 id 全量断言。
  const expected = {
    'dsh-service': 'service',
    'dsh-service-quota': 'quota',
    'dsh-service-models': 'models',
    'dsh-service-restart': 'restart',
    'dsh-service-sessions': 'sessions',
  }
  assert.deepEqual([...byId.keys()].sort(), Object.keys(expected).sort())
  // 常驻分节此刻确实已注册（其余随开关出现，id 由 createNavEntryToggle 固定）
  const sectionIds = (renderer.registrations()['settings.section'] ?? []).map((entry) => entry.id)
  assert.ok(sectionIds.includes('dsh-service'), 'the always-on section must own a matching icon id')

  // 渲染契约：带官方标记的 svg，尺寸跟随 owner 传入的 size（外壳传 16）
  for (const [id, iconName] of Object.entries(expected)) {
    const entry = byId.get(id)
    const node = entry.component({ size: 16, active: false })
    assert.equal(node.type, 'svg')
    assert.equal(node.props.width, 16)
    assert.equal(node.props.height, 16)
    assert.equal(node.props.viewBox, iconName === 'service' ? '0 0 36 36' : '0 0 24 24')
    assert.equal(node.props.stroke, 'currentColor')
    assert.equal(node.props['data-dshsvc-official-icon'], iconName)
    assert.ok(Array.isArray(node.children) && node.children.length > 0, `${id} must draw its paths`)
    assert.equal(entry.component({}).props.width, 16, 'a missing size falls back to 16')
  }
})
