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

test('skills tab renders three groups with badges, filters, and double-confirm toggles', async () => {
  const fixture = createSkillsRpcFixture()
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  assert.equal(renderer.hasTest('skill-entry-alpha'), false)
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()

  assert.equal(renderer.hasTest('skills-section'), true)
  const skillsRefresh = renderer.findByTestId('skills-refresh')
  assert.match(skillsRefresh.props.className, /dshsvc-refresh-btn/)
  assert.doesNotMatch(skillsRefresh.props.className, /dshsvc-btn--neutral/)
  assert.equal(skillsRefresh.props['aria-label'], '刷新技能列表')
  assert.equal(skillsRefresh.props.title, '刷新技能列表')
  assert.ok(skillsRefresh.children.some((child) => child?.type === 'svg'), 'skills refresh uses an SVG glyph')
  assert.match(renderer.text('settings.section'), /只比较已扫描的同名技能文件.*运行时注册/)
  assert.equal(renderer.hasTest('skills-group-auto'), true)
  assert.equal(renderer.hasTest('skills-group-manual'), true)
  assert.equal(renderer.hasTest('skills-group-disabled'), true)
  assert.equal(renderer.findAllByTestIdPrefix('skill-entry-').length, 4)

  // 名称过滤：纯前端，命中 alpha 后其余条目消失。
  renderer.findByTestId('skills-filter').props.onChange({ target: { value: 'alp' } })
  await renderer.flush()
  assert.equal(renderer.hasTest('skill-entry-alpha'), true)
  assert.equal(renderer.hasTest('skill-entry-beta'), false)
  renderer.findByTestId('skills-filter').props.onChange({ target: { value: '' } })
  await renderer.flush()

  // 条目默认折叠：开关在折叠体里，先点开 beta 的头部行才能操作。
  assert.equal(renderer.hasTest('skill-switch-model-beta'), false)
  renderer.findByTestId('skill-header-beta').props.onClick()
  await renderer.flush()

  // 两段式开关：第一击只进入待确认，不发 RPC；第二击才下发 enable=true（点亮模型可见）。
  const betaSwitch = renderer.findByTestId('skill-switch-model-beta')
  assert.equal(betaSwitch.props['aria-checked'], 'false')
  betaSwitch.props.onClick()
  await renderer.flush()
  assert.equal(fixture.state.toggles.length, 0)
  assert.equal(renderer.findByTestId('skill-switch-model-beta').props.title, '再次点击生效')
  renderer.findByTestId('skill-switch-model-beta').props.onClick()
  await renderer.flush()
  assert.deepEqual(fixture.state.toggles, [{ id: 'id-beta', field: 'model', enable: true }])
  assert.equal(renderer.findByTestId('skill-switch-model-beta').props['aria-checked'], 'true')

  // 无效条目组：delta 带 legacy ⚠ 与修复按钮（⚠ 是警告不是细节，折叠态也照常露出）；
  // 修复与开关同款两段式——第一击只进入待确认不发 RPC。
  assert.equal(renderer.hasTest('skills-invalid-group'), true)
  renderer.findByTestId('skill-fix-delta').props.onClick()
  await renderer.flush()
  assert.equal(fixture.state.fixes.length, 0)
  assert.equal(renderer.findByTestId('skill-fix-delta').children.join(''), '再次点击生效')
  // 第二击才真正下发修复；条目转正后无效组消失。
  renderer.findByTestId('skill-fix-delta').props.onClick()
  await renderer.flush()
  assert.deepEqual(fixture.state.fixes, [{ id: 'id-delta' }])
  assert.equal(renderer.hasTest('skills-invalid-group'), false)
})

test('skills list defaults to collapsed entries with a top expand-all toggle', async () => {
  const fixture = createSkillsRpcFixture()
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()

  // 默认全部折叠：折叠体、开关与 ✨ 都不在树里，只剩可点的头部行。
  assert.equal(renderer.hasTest('skill-body-alpha'), false)
  assert.equal(renderer.hasTest('skill-switch-model-alpha'), false)
  assert.equal(renderer.hasTest('skill-describe-alpha'), false)
  assert.equal(renderer.findByTestId('skill-header-alpha').props['aria-expanded'], 'false')
  // 无效条目的 ⚠ 行即使在折叠态也露出（含一键修复入口），并且始终挂在折叠体之外。
  assert.equal(renderer.hasTest('skill-fix-delta'), true)
  const collapsedInvalid = renderer.findNode((node) => node.props?.['data-testid'] === 'skill-fix-delta')
  assert.ok(collapsedInvalid)
  assert.equal(collapsedInvalid.parent?.props?.['data-testid'], undefined)
  renderer.findByTestId('skill-header-delta').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skill-body-delta'), true)
  const expandedInvalid = renderer.findNode((node) => node.props?.['data-testid'] === 'skill-fix-delta')
  assert.ok(expandedInvalid)
  assert.notEqual(expandedInvalid.parent?.props?.['data-testid'], 'skill-body-delta')

  // 单条点击独立开合：alpha 展开不牵动 beta。
  renderer.findByTestId('skill-header-alpha').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skill-body-alpha'), true)
  assert.equal(renderer.hasTest('skill-switch-model-alpha'), true)
  assert.equal(renderer.findByTestId('skill-header-alpha').props['aria-expanded'], 'true')
  assert.equal(renderer.hasTest('skill-body-beta'), false)
  assert.equal(renderer.findByTestId('skills-expand-all').children.join(''), '全部展开')
  renderer.findByTestId('skill-header-alpha').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skill-body-alpha'), false)

  // 顶部按钮一键展开全部可见条目，按钮自身切成「全部折叠」。
  renderer.findByTestId('skills-expand-all').props.onClick()
  await renderer.flush()
  for (const name of ['alpha', 'beta', 'gamma', 'delta']) assert.equal(renderer.hasTest('skill-body-' + name), true, name + ' expanded')
  assert.equal(renderer.findByTestId('skills-expand-all').children.join(''), '全部折叠')

  // 过滤态下按钮只作用于命中的条目：全收 alpha，被过滤掉的 beta/gamma/delta 保持展开。
  renderer.findByTestId('skills-filter').props.onChange({ target: { value: 'alp' } })
  await renderer.flush()
  assert.equal(renderer.findByTestId('skills-expand-all').children.join(''), '全部折叠')
  renderer.findByTestId('skills-expand-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skill-body-alpha'), false)
  assert.equal(renderer.findByTestId('skills-expand-all').children.join(''), '全部展开')

  renderer.findByTestId('skills-filter').props.onChange({ target: { value: '' } })
  await renderer.flush()
  assert.equal(renderer.hasTest('skill-body-beta'), true)
  assert.equal(renderer.hasTest('skill-body-alpha'), false)
  assert.equal(renderer.findByTestId('skills-expand-all').children.join(''), '全部展开')
  renderer.findByTestId('skills-expand-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skill-body-alpha'), true)
  assert.equal(renderer.findByTestId('skills-expand-all').children.join(''), '全部折叠')
})

test('long skill lists render in batches while filters, groups, and expand-all cover every match', async () => {
  const fixture = createSkillsRpcFixture()
  fixture.state.entries = Array.from({ length: 65 }, (_, index) => {
    const suffix = String(index).padStart(2, '0')
    return {
      id: 'batch-skill-' + suffix,
      name: 'batch-skill-' + suffix,
      description: 'Batch ' + suffix,
      usage: '',
      invocation: index < 40 ? { model: true, user: true } : index < 60 ? { model: false, user: true } : { model: false, user: false },
      source: 'user-agents',
      writable: true,
      shadowed: false,
      annotated: false,
    }
  })
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()

  const entries = () => renderer.findAllByTestIdPrefix('skill-entry-')
  assert.equal(entries().length, 30, 'only the first batch builds DOM rows')
  assert.equal(renderer.findByTestId('skills-list-show-more').children.join(''), '显示更多（剩余 35）')
  assert.equal(renderer.hasTest('skills-group-auto'), true)
  assert.equal(renderer.hasTest('skills-group-manual'), false)
  assert.equal(renderer.hasTest('skills-group-disabled'), false)

  // 全部展开作用于完整命中集，不只是当前生成的 30 行。
  await renderer.findByTestId('skills-expand-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findAllByTestIdPrefix('skill-body-').length, 30)
  renderer.findByTestId('skills-list-show-more').props.onClick()
  await renderer.flush()
  assert.equal(entries().length, 60)
  assert.equal(renderer.findAllByTestIdPrefix('skill-body-').length, 60, 'newly revealed rows already honor expand-all')
  assert.equal(renderer.findByTestId('skills-list-show-more').children.join(''), '显示更多（剩余 5）')
  renderer.findByTestId('skills-list-show-more').props.onClick()
  await renderer.flush()
  assert.equal(entries().length, 65)
  assert.equal(renderer.findAllByTestIdPrefix('skill-body-').length, 65)
  assert.equal(renderer.hasTest('skills-list-show-more'), false)
  assert.equal(renderer.hasTest('skills-group-manual'), true)
  assert.equal(renderer.hasTest('skills-group-disabled'), true)

  // 过滤仍覆盖完整列表：位于末页的目标直接可见；改变过滤条件后回到首屏批次。
  renderer.findByTestId('skills-filter').props.onChange({ target: { value: 'batch-skill-64' } })
  await renderer.flush()
  assert.equal(entries().length, 1)
  assert.equal(renderer.hasTest('skill-entry-batch-skill-64'), true)
  assert.equal(renderer.hasTest('skills-list-show-more'), false)
  renderer.findByTestId('skills-filter').props.onChange({ target: { value: '' } })
  await renderer.flush()
  assert.equal(entries().length, 30)
  assert.equal(renderer.hasTest('skills-list-show-more'), true)
})

test('open skill describe drafts survive reordering beyond the rendered page and list filters', async () => {
  const fixture = createSkillsRpcFixture()
  const makeEntry = (id, invocation) => ({
    id,
    name: id,
    description: 'Desc ' + id,
    usage: '',
    invocation,
    source: 'user-agents',
    writable: true,
    shadowed: false,
    annotated: false,
  })
  fixture.state.entries = [
    ...Array.from({ length: 30 }, (_, index) => makeEntry('manual-' + String(index).padStart(2, '0'), { model: false, user: true })),
    makeEntry('draft-target', { model: true, user: true }),
    ...Array.from({ length: 29 }, (_, index) => makeEntry('auto-' + String(index).padStart(2, '0'), { model: true, user: true })),
  ]
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()

  await renderer.findByTestId('skill-header-draft-target').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('skill-describe-draft-target').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skill-describe-dialog'), true)
  assert.match(renderer.text('settings.section'), /AI 补全说明 — draft-target/)

  // 切掉模型调用后条目移到手工组末尾，排在首批 30 行之外；已打开的草稿对话框仍留在页面上。
  renderer.findByTestId('skill-switch-model-draft-target').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-switch-model-draft-target').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(fixture.state.toggles.at(-1).enable, false)
  assert.equal(renderer.hasTest('skill-entry-draft-target'), false, 'the edited entry moved beyond the rendered page')
  assert.equal(renderer.hasTest('skill-describe-dialog'), true, 'the open draft stays attached outside the rendered slice')
  assert.match(renderer.text('settings.section'), /AI 补全说明 — draft-target/)

  // 过滤掉该条目也不会把仍在编辑的草稿一起隐藏。
  renderer.findByTestId('skills-filter').props.onChange({ target: { value: 'no-such-skill' } })
  await renderer.flush()
  assert.equal(renderer.findAllByTestIdPrefix('skill-entry-').length, 0)
  assert.equal(renderer.hasTest('skill-describe-dialog'), true)
  assert.match(renderer.text('settings.section'), /AI 补全说明 — draft-target/)
})

test('AI describe dialog loads models, drafts a preview diff, and writes after explicit confirm', async () => {
  const fixture = createSkillsRpcFixture()
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()

  renderer.findByTestId('skill-header-alpha').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-describe-alpha').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('skill-describe-dialog'), true)
  // 默认模型取 localStorage（空）→ 首个模型 m1。
  assert.equal(renderer.findByTestId('skill-describe-model').props.value.startsWith('p\u0000'), true)

  renderer.findByTestId('skill-describe-run').props.onClick()
  await renderer.flush()
  assert.deepEqual(fixture.state.describes, [{ id: 'id-alpha', provider: 'p', model: 'm1', lang: 'zh' }])
  assert.match(renderer.text(), /AI 描述/)
  assert.match(renderer.text(), /Alpha desc/)
  assert.equal(renderer.hasTest('skill-diff-usage'), true)

  renderer.findByTestId('skill-apply-confirm').props.onClick()
  await renderer.flush()
  assert.deepEqual(fixture.state.applies, [{ id: 'id-alpha', patch: { description: 'AI 描述', usage: 'AI 用法' }, model: 'p/m1' }])
  assert.equal(renderer.hasTest('skill-apply-done'), true)
  // 注释以独立块展示在条目下方：只含描述与用法两行，不再带标题说明。
  assert.equal(renderer.hasTest('skill-note-alpha'), true)
  assert.equal(renderer.text().includes('仅面板展示'), false)
  // v0.31 用户点名：描述/用法/注释占满技能展示区宽度——折叠体里「文本 | 开关」双栏 + 注释块
  // 独占整行（不再嵌在左列里被开关列挤窄）；折叠头部行只留名称徽标。
  const entryNode = renderer.findByTestId('skill-entry-alpha')
  const directIds = entryNode.children.filter((child) => child !== null && child.props && child.props['data-testid']).map((child) => child.props['data-testid'])
  assert.deepEqual(directIds, ['skill-header-alpha', 'skill-body-alpha'])
  const headerRow = entryNode.children[0]
  assert.equal(headerRow.props.style.display, 'flex', 'collapsed header keeps the name row')
  const bodyNode = renderer.findByTestId('skill-body-alpha')
  const bodyIds = bodyNode.children.filter((child) => child !== null && child.props && child.props['data-testid']).map((child) => child.props['data-testid'])
  assert.deepEqual(bodyIds, ['skill-note-alpha'], 'the note block spans the whole entry width')
  const bodyColumns = bodyNode.children[0]
  assert.equal(bodyColumns.props.style.flexWrap, 'wrap', 'the narrow skill body stacks description and controls')
  assert.equal(bodyColumns.children[1].props.style.marginInlineStart, 'auto', 'wrapped controls stay right-aligned')
  // 运行日志盒保留最后一次生成的过程记录（结构化条目经词典渲染）。
  assert.equal(renderer.hasTest('skill-describe-log'), true)
  assert.match(renderer.text(), /解析成功，草稿就绪/)
  assert.deepEqual(JSON.parse(globalThis.localStorage.getItem('dsh-service-skills-model')), { provider: 'p', model: 'm1' })
})

async function openSkillForRecovery(fixture) {
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('skill-header-alpha').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-describe-alpha').props.onClick()
  await renderer.flush()
  return renderer
}

test('skill model lists recover independently after transport and RPC errors', async () => {
  const fixture = createSkillsRpcFixture()
  const original = fixture.handler
  let calls = 0
  fixture.handler = async (channel, endpoint, payload) => {
    if (endpoint === 'skills-models') {
      if (++calls === 1) return { ok: false, error: 'network' }
      if (calls === 2) throw new Error('offline')
    }
    return original(channel, endpoint, payload)
  }
  const renderer = await openSkillForRecovery(fixture)
  renderer.findByTestId('skill-models-retry').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skill-describe-model'), true)
  renderer.findByTestId('skills-batch-toggle').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skills-batch-models-retry').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-batch-model'), true)
  assert.equal(renderer.hasTest('skills-batch-models-retry'), false)
  assert.equal(calls, 4)
})

test('late skill draft and logs cannot overwrite a different dialog', async () => {
  const fixture = createSkillsRpcFixture()
  const original = fixture.handler
  const draft = Promise.withResolvers()
  const logs = Promise.withResolvers()
  fixture.handler = (channel, endpoint, payload) => {
    if (endpoint === 'skills-describe') return draft.promise
    if (endpoint === 'skills-describe-log') return logs.promise
    return original(channel, endpoint, payload)
  }
  const renderer = await openSkillForRecovery(fixture)
  renderer.findByTestId('skill-describe-run').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-header-beta').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-describe-beta').props.onClick()
  await renderer.flush()
  draft.resolve({ ok: true, value: { draft: { description: 'stale draft', usage: null } } })
  logs.resolve({ ok: true, value: { logs: [{ at: Date.now(), code: 'parsed', params: {} }] } })
  await renderer.flush()
  assert.equal(renderer.hasTest('skill-describe-run'), true)
  assert.equal(renderer.hasTest('skill-describe-log'), false)
  assert.equal(renderer.hasTest('skill-apply-confirm'), false)
  assert.ok(!renderer.pendingTimerDelays().includes(1600))
})

test('skill log polling pauses, backs off, serializes the final read and never polls after completion', async (t) => {
  const fixture = createSkillsRpcFixture()
  const original = fixture.handler
  const draft = Promise.withResolvers()
  const slow = Promise.withResolvers()
  let reads = 0
  fixture.handler = (channel, endpoint, payload) => {
    if (endpoint === 'skills-describe') return draft.promise
    if (endpoint === 'skills-describe-log') {
      if (++reads === 1) return { ok: false, error: 'network' }
      if (reads === 2) return slow.promise
    }
    return original(channel, endpoint, payload)
  }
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
  const renderer = await openSkillForRecovery(fixture)
  renderer.findByTestId('skill-describe-run').props.onClick()
  await renderer.flush()
  assert.equal(reads, 1)
  assert.ok(renderer.pendingTimerDelays().includes(3200))
  show('hidden')
  assert.ok(!renderer.pendingTimerDelays().includes(3200))
  show('visible')
  show('hidden')
  show('visible')
  draft.resolve({ ok: true, value: { draft: { description: 'ready', usage: null } } })
  await renderer.flush()
  assert.equal(reads, 2)
  slow.resolve({ ok: true, value: { logs: [] } })
  await renderer.flush()
  await renderer.flush()
  assert.match(renderer.text(), /解析成功，草稿就绪/)
  show('hidden')
  show('visible')
  assert.equal(reads, 3)
})

test('skill log polling uses a 1600ms cadence and caps failure backoff at 12800ms', async () => {
  const fixture = createSkillsRpcFixture()
  const original = fixture.handler
  const draft = Promise.withResolvers()
  let reads = 0
  let fail = true
  fixture.handler = (channel, endpoint, payload) => {
    if (endpoint === 'skills-describe') return draft.promise
    if (endpoint === 'skills-describe-log') {
      reads += 1
      return fail ? { ok: false, error: 'network' } : { ok: true, value: { logs: [] } }
    }
    return original(channel, endpoint, payload)
  }
  const renderer = await openSkillForRecovery(fixture)
  renderer.findByTestId('skill-describe-run').props.onClick()
  await renderer.flush()
  assert.equal(reads, 1)
  assert.ok(renderer.pendingTimerDelays().includes(3200), 'first failure backs off to 3200ms')
  await renderer.advanceTimer(3200)
  assert.equal(reads, 2)
  assert.ok(renderer.pendingTimerDelays().includes(6400))
  await renderer.advanceTimer(6400)
  assert.equal(reads, 3)
  assert.ok(renderer.pendingTimerDelays().includes(12800))
  await renderer.advanceTimer(12800)
  assert.equal(reads, 4)
  assert.ok(renderer.pendingTimerDelays().includes(12800), 'failure backoff stays capped at 12800ms')
  fail = false
  await renderer.advanceTimer(12800)
  assert.equal(reads, 5)
  assert.ok(renderer.pendingTimerDelays().includes(1600), 'success restores the normal 1600ms cadence')
  await renderer.advanceTimer(1600)
  assert.equal(reads, 6)
  assert.ok(renderer.pendingTimerDelays().includes(1600))
  draft.resolve({ ok: true, value: { draft: { description: 'ready', usage: null } } })
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.pendingTimerDelays().includes(1600), false, 'completion stops the log poll')
})

test('skill run logs render timestamps in local time instead of UTC', async () => {
  const fixture = createSkillsRpcFixture()
  const at = 1735689600000 // 2026-01-01T00:00:00Z
  const originalHandler = fixture.handler
  fixture.handler = async (channel, endpoint, payload) => {
    if (endpoint === 'skills-describe-log') {
      return { ok: true, value: { logs: [
        { at, code: 'located', params: { name: 'alpha', chars: 128 } },
        { at: at + 1000, code: 'parsed', params: {} },
      ] } }
    }
    return originalHandler(channel, endpoint, payload)
  }
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('skill-header-alpha').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-describe-alpha').props.onClick()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('skill-describe-run').props.onClick()
  await renderer.flush()
  await renderer.flush()

  const pad = (value) => String(value).padStart(2, '0')
  const date = new Date(at)
  const expectedLocal = pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
  const utcTime = pad(date.getUTCHours()) + ':' + pad(date.getUTCMinutes()) + ':' + pad(date.getUTCSeconds())
  // 日志前缀随本机时区渲染；本机时区与 UTC 不同的环境里，UTC 时钟不得出现。
  assert.match(renderer.text(), new RegExp('\\[' + expectedLocal + '\\]'))
  if (utcTime !== expectedLocal) assert.doesNotMatch(renderer.text(), new RegExp('\\[' + utcTime + '\\]'))
})

test('batch card plans, starts, and settles through the status poll with a refreshed catalog', async () => {
  const fixture = createSkillsRpcFixture()
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()
  await renderer.flush()
  // 批量入口默认折叠为单个按钮；点击展开完整卡片。
  assert.equal(renderer.hasTest('skills-batch-card'), false)
  renderer.findByTestId('skills-batch-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-batch-card'), true)
  const batchCollapse = renderer.findByTestId('skills-batch-collapse')
  assert.equal(nodeText(batchCollapse).trim(), '收起')
  assert.ok(batchCollapse.children.some((child) => child?.type === 'svg'), 'batch collapse uses an SVG glyph')
  const listCallsAfterLoad = fixture.state.listCalls

  // 批量卡片自带模型下拉：默认取会话默认模型（fixture current = p/m2），可改选。
  const batchSelect = renderer.findByTestId('skills-batch-model')
  assert.equal(batchSelect.props.value.startsWith('p\u0000'), true)
  assert.equal(batchSelect.props.disabled, false)
  batchSelect.props.onChange({ target: { value: 'p\u0000m1' } })
  await renderer.flush()
  assert.equal(renderer.findByTestId('skills-batch-model').props.value, 'p\u0000m1')

  renderer.findByTestId('skills-batch-plan').props.onClick()
  await renderer.flush()
  assert.match(renderer.text(), /候选 1 项/)
  assert.match(renderer.text(), /已注释将覆盖 1 项/)
  assert.match(renderer.text(), /待开始（核对候选后点击「开始批量补全」）/)
  assert.match(renderer.text(), /跳过 1 项/)

  // 计划含已注释条目：第一击只武装「确认强制补全」（不发 RPC），第二击才真正启动并带 forceAnnotated。
  renderer.findByTestId('skills-batch-start').props.onClick()
  await renderer.flush()
  assert.equal(fixture.state.batchRuns.length, 0)
  assert.equal(renderer.findByTestId('skills-batch-start').children.join(''), '确认强制补全（覆盖 1 项已注释）')
  // 将覆盖清单可展开：逐条显示被覆盖的技能名。
  assert.equal(renderer.hasTest('skills-batch-annotated-item'), false)
  renderer.findByTestId('skills-batch-annotated-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-batch-annotated-item'), true)
  const annotatedItems = renderer.findAllByTestIdPrefix('skills-batch-annotated-item')
  assert.equal(annotatedItems.length, 1)
  assert.equal(annotatedItems[0].children.join(''), 'alpha')

  renderer.findByTestId('skills-batch-start').props.onClick()
  await renderer.flush()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(fixture.state.batchPlans, [{ provider: 'p', model: 'm1' }])
  assert.deepEqual(fixture.state.batchRuns, [{ planId: 'plan-1', lang: 'zh', forceAnnotated: true }])
  assert.match(renderer.text(), /已完成/)
  assert.match(renderer.text(), /进度 1\/1/)
  // 落定后运行日志自动折叠：只留开关行；点击展开回看过程记录。
  const logToggle = renderer.findByTestId('skills-batch-log-toggle')
  assert.equal(logToggle.children[0].type, 'svg')
  assert.equal(logToggle.children[0].props.style.transform, undefined)
  assert.equal(renderer.hasTest('skills-batch-log'), false)
  logToggle.props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-batch-log'), true)
  assert.match(renderer.text(), /解析成功，草稿就绪/)
  // 后台语义：切走再切回，进度不丢（状态在工厂作用域，不随组件卸载）。
  // 日志盒为组件局部状态：重新挂载后回到默认折叠，与真实 React 卸载重置行为一致。
  renderer.findButton('概览').props.onClick()
  await renderer.flush()
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.match(renderer.text(), /已完成/)
  assert.match(renderer.text(), /进度 1\/1/)
  // 折叠开关在重挂载后依然有效（测试桩复用同名组件的局部状态，展开/收起都可能，
  // 因此只断言点击切换有效，不断言具体初值——真实 React 卸载即重置为折叠）。
  const remountToggle = renderer.findByTestId('skills-batch-log-toggle')
  const expandedBefore = renderer.hasTest('skills-batch-log')
  remountToggle.props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-batch-log'), !expandedBefore)
  // 落定后列表自动刷新拿最新 annotated 标记；选择已写入 localStorage。
  assert.ok(fixture.state.listCalls > listCallsAfterLoad)
  assert.deepEqual(JSON.parse(globalThis.localStorage.getItem('dsh-service-skills-model')), { provider: 'p', model: 'm1' })
})

test('an adopted planned batch without a local plan recovers through the plan button', async () => {
  const fixture = createSkillsRpcFixture()
  fixture.state.adoptPlanned = true
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()
  await renderer.flush()

  // 宿主遗留 planned 任务：批量卡片自动展开（在途任务自动可见），无需点击入口。
  // 宿主停在 planned 但本端无计划：不显示开始按钮，而是回到空闲态给出「生成计划」。
  assert.equal(renderer.hasTest('skills-batch-start'), false)
  const planButton = renderer.findByTestId('skills-batch-plan')
  assert.equal(planButton.props.disabled, false)
  planButton.props.onClick()
  await renderer.flush()
  // 重新计划后恢复正常两段流程。
  assert.match(renderer.text(), /候选 1 项/)
  assert.equal(renderer.hasTest('skills-batch-start'), true)
})

test('skills tab renders localized error text instead of crashing on failed loads and rejected toggles', async () => {
  const fixture = createSkillsRpcFixture()
  // 只读条目 gamma 的开关被宿主拒绝 read-only-source；此前 mapSkillErrorMessage 引用
  // 不存在的 translate 自由变量，任何错误渲染都会 ReferenceError 把整个技能页炸掉。
  const originalHandler = fixture.handler
  fixture.handler = async (channel, endpoint, payload) => {
    if (endpoint === 'skills-toggle' && payload.id === 'id-gamma') return { ok: false, error: 'read-only-source' }
    return originalHandler(channel, endpoint, payload)
  }
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-section'), true)

  // 双击只读条目开关 → 宿主拒绝 → 错误行显示词典文案而非原始错误码，页面不崩溃。
  renderer.findByTestId('skill-header-gamma').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-switch-model-gamma').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-switch-model-gamma').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-error'), true)
  assert.match(renderer.text(), /只读来源/)
  assert.doesNotMatch(renderer.text(), /read-only-source/)
})

test('skills batch plan shows an expandable skipped list with per-entry reasons and no stale read-only claim', async () => {
  const fixture = createSkillsRpcFixture()
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('skills-batch-toggle').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skills-batch-plan').props.onClick()
  await renderer.flush()
  await renderer.flush()

  // 摘要不再宣称「只读」跳过（只读目录早已是合法候选）；已注释条目另列「将覆盖」不计入跳过。
  const summary = renderer.findByTestId('skills-batch-candidates').children.join('')
  assert.doesNotMatch(summary, /只读/)
  assert.match(summary, /跳过 1 项/)
  assert.doesNotMatch(summary, /已注释将覆盖 0 项/)

  // 跳过清单可展开：逐条显示名称与本地化原因（已注释条目不再混在跳过清单里）。
  assert.equal(renderer.hasTest('skills-batch-skipped-item'), false)
  renderer.findByTestId('skills-batch-skipped-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-batch-skipped-item'), true)
  assert.match(renderer.text(), /gamma：缺 frontmatter/)
  assert.doesNotMatch(renderer.text(), /alpha：已注释/)
})

test('AI completion requests carry the active UI language so host prompts follow the DSH locale', async () => {
  const fixture = createSkillsRpcFixture()
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()

  // 英文环境发起补全：请求带 lang:'en'；切回中文另开一条补全：lang 跟随切换。
  renderer.findByTestId('skill-header-alpha').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-describe-alpha').props.onClick()
  await renderer.flush()
  await renderer.flush()
  renderer.setLocale('en')
  await renderer.flush()
  renderer.findByTestId('skill-describe-run').props.onClick()
  await renderer.flush()
  assert.equal(fixture.state.describes.length, 1)
  renderer.setLocale('zh')
  await renderer.flush()
  renderer.findByTestId('skill-header-beta').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-describe-beta').props.onClick()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('skill-describe-run').props.onClick()
  await renderer.flush()
  assert.deepEqual(fixture.state.describes.map((payload) => payload.lang), ['en', 'zh'])
})

test('describe dialog shows the panel-only disclaimer before saving a note', async () => {
  const fixture = createSkillsRpcFixture()
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('skill-header-alpha').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-describe-alpha').props.onClick()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('skill-describe-run').props.onClick()
  await renderer.flush()

  // 草稿就绪后、确认保存前，「仅面板展示」免责声明可见（此前只在批量 hint 里出现）。
  assert.equal(renderer.hasTest('skill-note-disclaimer'), true)
  assert.match(renderer.findByTestId('skill-note-disclaimer').children.join(''), /不写入 SKILL\.md/)

  // 保存后的完成文案说「注释已保存」，不再说「已写入」。
  renderer.findByTestId('skill-apply-confirm').props.onClick()
  await renderer.flush()
  assert.match(renderer.findByTestId('skill-apply-done').children.join(''), /注释已保存/)
})

test('AI describe dialog renders directly below the target skill item instead of at the top of the section', async () => {
  const fixture = createSkillsRpcFixture()
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()

  // 未打开补全前：无补全设置框
  assert.equal(renderer.hasTest('skill-describe-dialog'), false)

  // 为 alpha（位于 auto 组）开启补全
  renderer.findByTestId('skill-header-alpha').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-describe-alpha').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('skill-describe-dialog'), true)

  // 补全设置框不得出现在 skills-section 顶层直接子节点中
  const sectionNode = renderer.findByTestId('skills-section')
  const sectionDirectIds = sectionNode.children.filter((c) => c && c.props && c.props['data-testid']).map((c) => c.props['data-testid'])
  assert.equal(sectionDirectIds.includes('skill-describe-dialog'), false, 'describe dialog must not be at section top')

  // 补全设置框必须直接位于 skill-entry-alpha 下方（在同一个分组内相邻）
  const autoGroup = renderer.findByTestId('skills-group-auto')
  const autoChildIds = autoGroup.children.flat(Infinity).filter((c) => c && c.props && c.props['data-testid']).map((c) => c.props['data-testid'])
  assert.deepEqual(autoChildIds, ['skill-entry-alpha', 'skill-describe-dialog'])

  // 切换为 beta（位于 manual 组）开启补全：设置框必须移到 beta 下方，auto 组不再包含设置框
  renderer.findByTestId('skill-header-beta').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skill-describe-beta').props.onClick()
  await renderer.flush()
  await renderer.flush()
  const autoGroupAfter = renderer.findByTestId('skills-group-auto')
  const autoChildIdsAfter = autoGroupAfter.children.flat(Infinity).filter((c) => c && c.props && c.props['data-testid']).map((c) => c.props['data-testid'])
  assert.deepEqual(autoChildIdsAfter, ['skill-entry-alpha'])
  const manualGroup = renderer.findByTestId('skills-group-manual')
  const manualChildIds = manualGroup.children.flat(Infinity).filter((c) => c && c.props && c.props['data-testid']).map((c) => c.props['data-testid'])
  assert.deepEqual(manualChildIds, ['skill-entry-beta', 'skill-describe-dialog'])
})

test('ordinary client startup skips skills batch recovery without a pending marker', async () => {
  const fixture = createSkillsRpcFixture()
  const originalHandler = fixture.handler
  let statusCalls = 0
  fixture.handler = async (channel, endpoint, payload) => {
    if (endpoint === 'skills-batch-status') statusCalls += 1
    return originalHandler(channel, endpoint, payload)
  }
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  await renderer.flush()
  assert.equal(statusCalls, 0)
})

test('a pending skills batch marker restores the host-side running badge without visiting the skills tab', async () => {
  const fixture = createSkillsRpcFixture()
  const originalHandler = fixture.handler
  let statusCalls = 0
  fixture.handler = async (channel, endpoint, payload) => {
    if (endpoint === 'skills-batch-status') {
      statusCalls += 1
      if (fixture.state.batchRuns.length === 0) {
        // 页面刷新后的宿主态：批量正在运行（本端计划已丢）。
        return { ok: true, value: { phase: 'running', total: 3, done: 1, failures: [], current: 'beta', estBytes: 128, logs: [] } }
      }
    }
    return originalHandler(channel, endpoint, payload)
  }
  const renderer = baseSkillRenderer(fixture, { initialStorage: { 'dsh-service-skills-batch-pending': 'true' } })
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-tab-badge'), true)
  assert.equal(renderer.findByTestId('skills-tab-badge').children[0], '1/3')
  assert.equal(statusCalls, 1)
  renderer.disposeFactory()
})

test('cliproxy windows render as「账号 · 本地化窗口名」and management errors have localized copy', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [
            {
              provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config',
              refreshing: false, status: 'ok', fetchedAt: Date.now(),
              windows: [
                // 宿主下发 label（账号标识）+ kindKey（稳定代码）；词典收录的走本地化，未收录的裸模型名兜底。
                { id: 'codex-user-example-com-0-codex-5h', kindKey: 'codex-5h', label: 'codex-user@example.com', percent: 43 },
                { id: 'gm-gmail-com-1-gemini-2-5-pro', kindKey: 'gemini-2.5-pro', label: 'gm@gmail.com', percent: 10 },
                { id: 'codex-user-example-com-0-codex-week', kindKey: 'codex-week', label: 'codex-user@example.com', percent: 7 },
              ],
            },
            {
              provider: 'cpa2', displayName: 'CPA 备用', adapted: true, kind: 'cliproxy', kindSource: 'config',
              refreshing: false, status: 'error', errorCode: 'mgmt-disabled',
            },
          ],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const text = renderer.text()
  // 两段式组合文案：账号（数据）· 本地化窗口名（词典）——宿主不拼用户可见句子。
  assert.match(text, /codex-user@example\.com · 5 小时/)
  assert.match(text, /codex-user@example\.com · 本周/)
  for (const [id, period] of [['5h', '5 小时'], ['week', '本周']]) {
    const row = renderer.findByTestId(`quota-card-window-cpa-codex-user-example-com-0-codex-${id}`)
    assert.equal(row.props.className, 'dshsvc-quota-window')
    const line = row.children[0]
    assert.equal(line.props.className, 'dshsvc-quota-line dshsvc-cpa-line')
    assert.equal(line.children[0].props.title, 'codex-user@example.com')
    assert.equal(nodeText(line.children[1]), ` · ${period}`)
  }
  assert.match(text, /gm@gmail\.com · gemini-2\.5-pro/) // 模型名未收录 → 裸模型名兜底
  assert.equal(renderer.findByTestId('quota-card-window-cpa-gm-gmail-com-1-gemini-2-5-pro').children[0].props['data-model-label'], '')
  assert.match(text, /43%/)
  // 稳定错误码 mgmt-disabled 的本地化文案。
  assert.match(text, /CLIProxyAPI 管理面未启用/)
  // CPA 卡片按 Gemini / Codex 分区
  assert.ok(renderer.findByTestId('quota-card-family-cpa-gemini'))
  assert.ok(renderer.findByTestId('quota-card-family-cpa-codex'))
  assert.equal(renderer.findByTestId('quota-card-family-title-cpa-gemini').children.join(''), 'Gemini')
  assert.equal(renderer.findByTestId('quota-card-family-title-cpa-codex').children.join(''), 'Codex')
})

test('CLIProxyAPI adds reset cards from one dialog with explicit Codex account ownership', async (t) => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const cardCalls = []
  const quotaCalls = []
  let paused = false
  let onlyGemini = false
  let noAccounts = false
  let finishWrite
  let failWrite = false
  // 假宿主持有卡状态：新增卡片后 quota RPC 要把新卡回传给客户端（复现真实往返，
  // 否则「保存成功但卡片没出现在对应账号下」这类 bug 会被静态 fixture 掩盖）。
  let savedCards = [
    { id: 'rc-a', provider: 'cpa', account: 'codex-a@example.com', label: 'A 号周卡', expiresAt: '2099-01-01' },
    { id: 'rc-b', provider: 'cpa', account: 'codex-b@example.com', label: 'B 号周卡', expiresAt: '2099-02-01' },
    { id: 'rc-old', provider: 'cpa', account: 'Old+Account@example.com', expiresAt: '2099-02-01' },
  ]
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota-config') {
      paused = payload.enabled === false
      return { ok: true }
    }
    if (endpoint === 'quota-reset-card') {
      cardCalls.push(payload)
      if (failWrite) return new Promise((resolve) => { finishWrite = resolve })
      if (payload?.remove === true) savedCards = savedCards.filter((card) => card.id !== payload.id)
      else savedCards = [...savedCards, { id: `rc-new-${savedCards.length}`, ...payload }]
      return { ok: true }
    }
    if (endpoint === 'quota') {
      quotaCalls.push(payload)
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config',
            enabled: !paused, refreshing: false, status: 'ok', fetchedAt: Date.now(),
            // 两个 codex 账号（同 provider 内）+ 一个 gemini 账号；账号级重置卡按 account 归属。
            windows: [
              ...(!paused && !onlyGemini ? [
              { id: 'a-0-codex-5h', kindKey: 'codex-5h', label: 'codex-a@example.com', percent: 43 },
              { id: 'a-0-codex-week', kindKey: 'codex-week', label: 'codex-a@example.com', percent: 7 },
              { id: 'b-1-codex-5h', kindKey: 'codex-5h', label: 'codex-b@example.com', percent: 12 },
              { id: 'c-1-codex-5h', kindKey: 'codex-5h', label: 'window-only', percent: 12 },
              { id: 'd-1-codex-5h', kindKey: 'codex-5h', label: '  ', percent: 12 },
              ] : []),
              { id: 'gm-2-gemini-pro', kindKey: 'gemini-2.5-pro', label: 'gm@gmail.com', percent: 10 },
            ],
            resetCards: noAccounts ? [] : savedCards,
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  // 每个 codex 账号一个块（testid 带账号 slug），gemini 不改结构（仍无账号块）。
  assert.ok(renderer.findByTestId('quota-cpa-account-cpa-codex-a-example-com'))
  assert.ok(renderer.findByTestId('quota-cpa-account-cpa-codex-b-example-com'))
  assert.equal(renderer.hasTest('quota-cpa-account-cpa-gm-gmail-com'), false)
  // 各账号块内只出现属于自己的重置卡。
  const blockA = renderer.findByTestId('quota-cpa-account-cpa-codex-a-example-com')
  const blockB = renderer.findByTestId('quota-cpa-account-cpa-codex-b-example-com')
  const flatText = (node) => JSON.stringify(node)
  assert.match(flatText(blockA), /A 号周卡/)
  assert.doesNotMatch(flatText(blockA), /B 号周卡/)
  assert.match(flatText(blockB), /B 号周卡/)
  assert.doesNotMatch(flatText(blockB), /A 号周卡/)
  // 追加时带 account 归属（否则两张卡都会挂到 provider 级）。
  assert.equal(renderer.findAllByTestIdPrefix('quota-reset-card-cpa-rc-').length, 3)
  // 有窗口时不重复邮箱；没有窗口的账号仍能直接识别。
  assert.doesNotMatch(nodeText(renderer.findByTestId('quota-reset-card-cpa-rc-a')), /codex-a@example\.com/)
  assert.doesNotMatch(nodeText(renderer.findByTestId('quota-reset-card-cpa-rc-b')), /codex-b@example\.com/)
  assert.match(nodeText(renderer.findByTestId('quota-reset-card-cpa-rc-old')), /Old\+Account@example\.com/)

  const openReset = async () => {
    renderer.findByTestId('quota-actions-cpa').props.onClick()
    await settle(renderer)
    assert.equal(renderer.findAllByTestIdPrefix('quota-reset-menu-').length, 1)
    renderer.findByTestId('quota-reset-menu-cpa').props.onClick()
    await settle(renderer)
  }
  const dialog = (name) => deepFindId(renderer, `quota-reset-${name}`)
  const change = (name, value) => dialog(name).props.onChange({ target: { value } })
  const submit = () => dialog('dialog').props.onSubmit({ preventDefault() {} })
  await openReset()
  const options = dialog('account-select').children.flat(Infinity).map(({ props }) => props.value)
  assert.deepEqual(options, ['', 'account:codex-a@example.com', 'account:codex-b@example.com', 'account:window-only', 'account:Old+Account@example.com', 'manual'])
  assert.equal(dialog('card-save').props.disabled, true)
  submit()
  assert.deepEqual(cardCalls, [])
  change('account-select', 'account:codex-a@example.com')
  change('input-date', '2099-03-01')
  change('input-time', '00:00')
  await settle(renderer)
  submit()
  await settle(renderer)
  assert.deepEqual(cardCalls, [{ provider: 'cpa', account: 'codex-a@example.com', expiresAt: '2099-03-01T00:00:00.000Z', timezoneOffsetMinutes: 0, timeZone: 'UTC' }])
  assert.throws(() => dialog('dialog'))
  assert.match(flatText(renderer.findByTestId('quota-cpa-account-cpa-codex-a-example-com')), /rc-new-3/)
  assert.doesNotMatch(flatText(renderer.findByTestId('quota-cpa-account-cpa-codex-b-example-com')), /rc-new-3/)
  // 真正经过浏览器保存路径：当前偏移不论冬夏，目标日期都必须按纽约规则固化。
  const previousTZ = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    for (const [date, iso] of [['2099-12-01', '2099-12-01T13:00:00.000Z'], ['2099-07-01', '2099-07-01T12:00:00.000Z']]) {
      await openReset()
      change('account-select', 'account:codex-a@example.com')
      change('input-date', date)
      change('input-time', '08:00')
      await settle(renderer)
      submit()
      await settle(renderer)
      assert.equal(cardCalls.at(-1).expiresAt, iso)
      assert.equal(cardCalls.at(-1).timeZone, 'America/New_York')
    }
  } finally {
    if (previousTZ === undefined) delete process.env.TZ
    else process.env.TZ = previousTZ
  }
  const toggleEnabled = async () => {
    await renderer.findByTestId('quota-enabled-cpa').props.onClick()
    await settle(renderer)
  }
  await toggleEnabled()
  await openReset()
  assert.ok(dialog('account-select').children.flat(Infinity).some(({ props }) => props.value === 'account:Old+Account@example.com'))
  change('account-select', 'manual')
  await settle(renderer)
  change('input-manualAccount', '   ')
  await settle(renderer)
  assert.equal(dialog('card-save').props.disabled, true)
  change('input-manualAccount', '  New+Account@example.com ')
  change('input-date', '2099-05-01')
  await settle(renderer)
  failWrite = true
  const countBefore = cardCalls.length
  const readsBefore = quotaCalls.length
  submit()
  submit()
  await settle(renderer)
  assert.equal(cardCalls.length, countBefore + 1, 'rapid submits share one write')
  assert.equal(dialog('card-save').props.disabled, true)
  finishWrite(rpcError('too-many-cards'))
  await settle(renderer)
  assert.match(dialog('error').children.join(''), /数量已达上限/)
  assert.equal(dialog('input-manualAccount').props.value, '  New+Account@example.com ')
  assert.equal(dialog('input-date').props.value, '2099-05-01')
  assert.equal(quotaCalls.length, readsBefore)
  failWrite = false
  submit()
  await settle(renderer)
  assert.equal(cardCalls.at(-1).account, 'New+Account@example.com')
  assert.equal(cardCalls.at(-1).expiresAt, '2099-05-01')
  assert.deepEqual(quotaCalls.slice(readsBefore).map(({ providers, scope }) => ({ providers, scope })), [{ providers: [], scope: undefined }])
  assert.ok(renderer.hasTest('quota-paused-cpa'))
  assert.ok(renderer.hasTest('quota-reset-card-cpa-rc-new-6'))
  assert.throws(() => dialog('dialog'))

  onlyGemini = true
  await toggleEnabled()
  assert.ok(renderer.hasTest('quota-card-family-cpa-gemini'))
  assert.ok(renderer.hasTest('quota-card-family-cpa-codex'))
  assert.match(flatText(renderer.findByTestId('quota-cpa-account-cpa-new-account-example-com')), /rc-new-6/)
  assert.equal(renderer.findAllByTestIdPrefix('quota-card-edit-').length, 0)

  // 无任何候选时直接提供手填；UTC 日期还是前一天时，日期仍按浏览器本地今天预填。
  noAccounts = true
  await toggleEnabled()
  try {
    process.env.TZ = 'Asia/Shanghai'
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-08T17:00:00Z') })
    await openReset()
    assert.throws(() => dialog('account-select'))
    assert.equal(dialog('input-manualAccount').props.value, '')
    assert.equal(dialog('input-date').props.value, '2026-12-09')
    assert.equal(dialog('card-save').props.disabled, true)
    const writesBefore = cardCalls.length
    change('input-manualAccount', 'new-account')
    change('input-time', '00:30')
    await settle(renderer)
    submit()
    await settle(renderer)
    assert.equal(cardCalls.length, writesBefore)
    assert.match(dialog('error').children.join(''), /到期时间已过/)
    assert.equal(dialog('input-time').props.value, '00:30')
  } finally {
    t.mock.timers.reset()
    if (previousTZ === undefined) delete process.env.TZ
    else process.env.TZ = previousTZ
  }
})

test('reset cards group by label and expiry only in display mode', async () => {
  const provider = 'zai-coding-cn'
  const resetCards = ['2099-02-01', '2099-01-01', '2099-01-01', '2099-01-01', '2099-01-01'].map((expiresAt, i) => ({ provider, id: `r${i}`, expiresAt, label: i === 4 ? 'VIP' : '' }))
  const row = { provider, displayName: provider, kind: provider, adapted: true, status: 'ok', windows: [], resetCards }
  const renderer = createRenderer(async (_, endpoint) => endpoint === 'quota' ? { ok: true, value: { providers: [row], serverTime: Date.now() } } : { ok: false, error: 'offline' })
  await renderer.load()
  renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const cards = () => renderer.findAllByTestIdPrefix(`quota-reset-card-${provider}-`)
  assert.equal(cards().length, 3)
  assert.match(nodeText(cards()[0]), /重置卡 ×3.*2099-01-01/)
  assert.match(nodeText(cards()[1]), /VIP/)
  assert.match(nodeText(cards()[2]), /2099-02-01/)
  await openQuotaCardConfig(renderer, provider)
  assert.equal(cards().length, 5)
  for (const card of resetCards) assert.ok(renderer.hasTest(`quota-remove-${provider}-${card.id}`))
})

test('an account-scoped reset card stays visible while the row has no windows yet', async () => {
  // 回归：保存后行会短暂回到 refreshing/无窗口（宿主重新查询中），查询失败的账号同样拿不到窗口。
  // 账号块的成员若只由窗口推导，卡就会凭空消失（「添加成功但没按账号位置显示」）。
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const baseCards = [{ id: 'rc-a', provider: 'cpa', account: 'codex-a@example.com', label: 'A 号周卡' }]
  const renderRow = ({ windows, refreshing, errorCode }) => ({
    provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config',
    refreshing: refreshing === true, status: errorCode !== undefined ? 'error' : 'ok', fetchedAt: Date.now(),
    ...(errorCode !== undefined ? { errorCode } : {}),
    ...(windows.length > 0 ? { windows } : {}),
    resetCards: baseCards,
  })
  const codexWindow = { id: 'a-0-codex-5h', kindKey: 'codex-5h', label: 'codex-a@example.com', percent: 43 }
  let scenario = 'refreshing'
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') {
      const row = scenario === 'refreshing'
        ? renderRow({ windows: [], refreshing: true })
        : scenario === 'error'
          ? renderRow({ windows: [], errorCode: 'upstream-status:401' })
          : renderRow({ windows: [codexWindow] })
      return { ok: true, value: { serverTime: Date.now(), providers: [row] } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const flat = (id) => JSON.stringify(renderer.findByTestId(id))
  // refreshing + 无窗口：账号卡仍要出现（这是保存后立刻发生的状态）。
  assert.ok(renderer.hasTest('quota-cpa-account-cpa-codex-a-example-com'), 'account block must exist while refreshing')
  assert.match(flat('quota-cpa-account-cpa-codex-a-example-com'), /A 号周卡/)
  // 查询失败 + 无窗口：同样不能丢卡。经该卡的「刷新」入口重发 quota（无自动轮询，手动触发）。
  scenario = 'error'
  renderer.findByTestId('quota-refresh-cpa').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.ok(renderer.hasTest('quota-cpa-account-cpa-codex-a-example-com'), 'account block must exist on a failed account query')
  assert.match(flat('quota-cpa-account-cpa-codex-a-example-com'), /A 号周卡/)
})

test('quota error rows render one unified line: family copy, HTTP status, endpoint, account, upstream reason', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const retryAt = Date.now() + 3600_000
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [
            // 传输层失败：错误码带状态码后缀 + 多候选链的失败端点 + 上游原话 + 重试时刻。
            {
              provider: 'zai-key', displayName: 'Z.ai', adapted: true, kind: 'zai-coding-cn', kindSource: 'config',
              refreshing: false, status: 'error', errorCode: 'http-status:503', errorEndpoint: 'api.z.ai',
              errorDetail: 'bad gateway', nextAllowedAt: retryAt,
            },
            // CPA 全账号失败：状态码 + 失败账号 + 上游原话（此前只有一个 upstream-status 家族码）。
            {
              provider: 'cpa-key', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config',
              refreshing: false, status: 'error', errorCode: 'upstream-status:401',
              errorAccount: 'codex-user@example.com', errorDetail: 'token expired', nextAllowedAt: Date.now() - 1,
            },
            // 上游拒绝凭据：家族码走词典，详情只带上游原话。
            {
              provider: 'ds-key', displayName: 'DeepSeek', adapted: true, kind: 'deepseek', kindSource: 'config',
              refreshing: false, status: 'unconfigured', errorCode: 'credential-rejected',
              errorDetail: 'Authentication Fails, Your api key: ****wxyz is invalid', nextAllowedAt: Date.now() - 1,
              credentialHints: [{ name: 'DEEPSEEK_API_KEY', configured: true }],
            },
            // HTTP 200 的业务信封自报服务故障：没有 HTTP 状态码后缀，只有家族码 + 失败端点 + 上游原话。
            {
              provider: 'zai-up-key', displayName: 'Z.ai', adapted: true, kind: 'zai-coding-cn', kindSource: 'config',
              refreshing: false, status: 'error', errorCode: 'upstream-error', errorEndpoint: 'open.bigmodel.cn',
              errorDetail: '内部服务器错误', nextAllowedAt: Date.now() - 1,
            },
          ],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const clock = new Date(retryAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const zaiLine = renderer.findByTestId('quota-error-zai-key').children.join('')
  assert.equal(zaiLine, `上游返回错误状态 (HTTP 503 · api.z.ai · bad gateway) · ${clock} 后可重试`)
  const cpaLine = renderer.findByTestId('quota-error-cpa-key').children.join('')
  assert.equal(cpaLine, '上游官方接口返回错误状态 (HTTP 401 · codex-user@example.com · token expired)')
  const dsLine = renderer.findByTestId('quota-error-ds-key').children.join('')
  assert.equal(dsLine, '凭据被上游拒绝，请重新填写（控制台类渠道请重新从浏览器复制登录态） (Authentication Fails, Your api key: ****wxyz is invalid)')
  const upLine = renderer.findByTestId('quota-error-zai-up-key').children.join('')
  assert.equal(upLine, '上游服务故障（额度接口报错，稍后自动重试） (open.bigmodel.cn · 内部服务器错误)')
  // 带后缀的错误码不得掉进「未知错误」兜底。
  assert.doesNotMatch(renderer.text(), /未知错误/)
})

test('stale cliproxy snapshot windows render a cached badge while live windows stay unmarked', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [
            {
              provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config',
              refreshing: false, status: 'ok', fetchedAt: Date.now(),
              windows: [
                // 实时 api-call 失败回退的快照窗口（宿主打 stale 标，重置点已过的死窗口宿主已丢弃）。
                { id: 'u0-example-com-0-codex-week', kindKey: 'codex-week', label: 'u0@example.com', percent: 5, resetsAt: new Date(Date.now() + 3600_000).toISOString(), stale: true },
                { id: 'u1-example-com-1-codex-week', kindKey: 'codex-week', label: 'u1@example.com', percent: 73, resetsAt: new Date(Date.now() + 3600_000).toISOString() },
              ],
            },
          ],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  // stale 窗口带「缓存」徽标与悬停说明；实时窗口不带任何标记。
  const staleBadge = renderer.findByTestId('quota-card-stale-cpa-u0-example-com-0-codex-week')
  assert.equal(staleBadge.children.join(''), '缓存')
  assert.match(String(staleBadge.props.title), /CPA 上次缓存的快照/)
  assert.equal(renderer.findByTestId('quota-card-window-cpa-u1-example-com-1-codex-week') !== undefined, true)
  let liveStaleBadge
  try {
    liveStaleBadge = renderer.findByTestId('quota-card-stale-cpa-u1-example-com-1-codex-week')
  } catch (_) {
    liveStaleBadge = null
  }
  assert.equal(liveStaleBadge, null)
})

test('unconfigured quota rows offer an inline credential form that writes via the store RPC', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const rpcLog = []
  let credentialConfigured = false
  const buildProviders = () => [{
    provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config', credentialEntryKey: 'editManagement',
    refreshing: false, status: 'unconfigured', errorCode: 'credential-missing',
    nextAllowedAt: Date.now() - 1,
    credentialHints: [{ name: 'CPA_MANAGEMENT_KEY', configured: credentialConfigured }],
  }]
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    rpcLog.push([endpoint, payload])
    if (endpoint === 'quota') return { ok: true, value: { providers: buildProviders(), serverTime: Date.now() } }
    if (endpoint === 'quota-credential-set') {
      credentialConfigured = true
      return { ok: true }
    }
    if (endpoint === 'quota-refresh') return { ok: true }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  // v0.39：凭据入口在折叠的「配置」区，先展开 cpa 卡。
  await openQuotaCardConfig(renderer, 'cpa')
  await renderer.flush()
  // 未配置行：错误文案旁出现表单入口；cliproxy 行的按钮文案是「管理密钥」而非「API 密钥」
  // ——那是 CPA 网页登录的 remote-management key，写错标签会诱导用户填代理 key 撞封禁。
  assert.match(renderer.text(), /凭据未配置/)
  assert.equal(renderer.findByTestId('quota-cred-edit-cpa').children.join(''), '填写管理密钥（网页登录的 key）')
  renderer.findByTestId('quota-cred-edit-cpa').props.onClick()
  await renderer.flush()
  const input = renderer.findByTestId('quota-cred-input-value')
  input.props.onChange({ target: { value: 'mgmt-secret' } })
  await renderer.flush()
  // 已配置=false 时没有「清除已存」按钮；保存后凭据写入撤销旧授权，仅刷新快照而不探测上游。
  assert.equal(renderer.hasTest('quota-cred-clear'), false)
  renderer.findByTestId('quota-cred-save').props.onClick()
  await renderer.flush()
  const setCall = rpcLog.find(([endpoint]) => endpoint === 'quota-credential-set')
  assert.deepEqual(setCall[1], { provider: 'cpa', name: 'CPA_MANAGEMENT_KEY', value: 'mgmt-secret', preview: true })
  assert.ok(rpcLog.filter(([endpoint]) => endpoint === 'quota').length >= 2)
  assert.equal(rpcLog.some(([endpoint]) => endpoint === 'quota-refresh'), false)
})

test('credential form defaults to the configured alias and marks the primary name', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const buildProviders = () => [{
    provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config', credentialEntryKey: 'editManagement',
    refreshing: false, status: 'unconfigured', errorCode: 'credential-missing', nextAllowedAt: Date.now() - 1,
    // 别名链：主名未配置、别名已配置（用户先填错主名后改对别名的真实场景）。
    credentialHints: [
      { name: 'CPA_MANAGEMENT_KEY', configured: false },
      { name: 'CLIPROXY_MANAGEMENT_KEY', configured: true },
    ],
  }]
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') return { ok: true, value: { providers: buildProviders(), serverTime: Date.now() } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  // v0.39：凭据入口在折叠的「配置」区，先展开 cpa 卡。
  await openQuotaCardConfig(renderer, 'cpa')
  await renderer.flush()
  renderer.findByTestId('quota-cred-edit-cpa').props.onClick()
  await renderer.flush()
  // 默认选中「已配置」的别名（不是主名）；下拉按发现顺序列出两个别名槽。
  const selectNode = renderer.findByTestId('quota-cred-name-select')
  assert.equal(selectNode.props.value, 'CLIPROXY_MANAGEMENT_KEY')
  assert.deepEqual(selectNode.children.flat(Infinity).map((option) => option.props.value), ['CPA_MANAGEMENT_KEY', 'CLIPROXY_MANAGEMENT_KEY'])
})
