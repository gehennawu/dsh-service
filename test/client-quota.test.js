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

// ── v0.19 额度查询 ──────────────────────────────────────────────────────────────

function quotaRingRenderer(rpcCall, modelDirectories, options = {}) {
  return createRenderer(rpcCall, { modelDirectories, ...options })
}

test('quota ring follows the session provider, renders the tightest window, and opens the panel on click', async (t) => {
  const quotaCalls = []
  const storeListeners = new Set()
  const store = {
    snapshot: { current: null },
    subscribe(fn) { storeListeners.add(fn); return () => storeListeners.delete(fn) },
    getSnapshot() { return this.snapshot },
  }
  const modelDirectories = {
    directoryFor(sessionId) {
      assert.equal(sessionId, 'session-1')
      return {
        store,
        load() {
          store.snapshot = { current: { provider: 'opencode-go', model: 'deepseek-v4-flash' } }
          for (const fn of [...storeListeners]) fn()
          return Promise.resolve()
        },
      }
    },
  }
  const renderer = quotaRingRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') {
      quotaCalls.push(payload)
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [
            {
              provider: 'opencode-go',
              displayName: 'opencode-go',
              adapted: true,
              kind: 'opencode-go',
              refreshing: false,
              status: 'ok',
              windows: [
                { id: 'rolling', percent: 12, resetsAt: new Date(Date.now() + 6030_000).toISOString() },
                { id: 'weekly', percent: 40 },
                { id: 'monthly', percent: 85 },
              ],
              fetchedAt: Date.now(),
            },
            { provider: 'openrouter', displayName: 'openrouter', adapted: false },
          ],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, modelDirectories)

  await renderer.load()
  // 目录尚未加载：环静默隐藏，但挂载即触发一次目录加载。
  await renderer.flush()
  await renderer.flush()
  assert.equal(store.snapshot.current?.provider, 'opencode-go')
  // 快照到达后：最紧窗口是月度 85%，环出现且 dasharray 反映百分比。
  const trigger = renderer.findByTestId('quota-ring-trigger')
  const circles = []
  ;(function walk(node) {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node === null || node === undefined || typeof node !== 'object') return
    if (node.type === 'circle') circles.push(node)
    for (const child of node.children || []) walk(child)
  })(trigger)
  assert.equal(circles.length, 2)
  const circumference = 2 * Math.PI * 5.5
  assert.ok(String(circles[1].props.strokeDasharray).startsWith(String((circumference * 85) / 100)))
  assert.deepEqual(quotaCalls.filter(p => p.scope !== 'all'), [{ providers: ['opencode-go'], timezoneOffsetMinutes: 0, timeZone: 'UTC' }], 'first ring request waits for and targets the resolved provider')

  // 点击：开面板 + 再发一次 quota RPC（宿主决定缓存还是上游）。
  const callsBeforeClick = quotaCalls.length
  trigger.props.onClick()
  await renderer.flush()
  const panel = renderer.findByTestId('quota-ring-panel')
  assert.ok(panel)
  // 宽视口（无 matchMedia/document 的默认测试环境）：保持圆环上方 absolute 锚定几何。
  assert.equal(panel.props.style.position, 'absolute')
  assert.equal(panel.props.style.bottom, 'calc(100% + 8px)')
  assert.equal(panel.props.style.right, 0)
  const panelText = renderer.text()
  assert.match(panelText, /滚动 5 小时.*12%/)
  assert.match(panelText, /本周.*40%/)
  assert.match(panelText, /本月.*85%/)
  assert.match(panelText, /重置/) // rolling 的 resetsAt 在未来 → 出现重置倒计时
  // 头部表明「已用」，总进度条填充等于最紧窗口（月度 85%）。
  assert.match(panelText, /已用/)
  assert.equal(renderer.hasTest('quota-panel-used-bar'), false)
  assert.equal(renderer.hasTest('quota-panel-tightest-label'), false)
  // 每个窗口有独立进度条；重置时间是单独一行（独立节点），不与标签同行拼接。
  assert.equal(renderer.findByTestId('quota-window-bar-rolling').children[0].props.style.width, '12%')
  assert.equal(renderer.findByTestId('quota-window-bar-weekly').children[0].props.style.width, '40%')
  const rollingReset = renderer.findByTestId('quota-reset-rolling')
  // 官网口径：两个非零单位带分钟数（1 小时 40 分钟），措辞「……后重置」。
  assert.equal(String(rollingReset.children[0]), '1 小时 40 分钟后重置')
  assert.match(panelText, /1 小时 40 分钟/)
  assert.equal(renderer.hasTest('quota-reset-weekly'), false)
  assert.ok(quotaCalls.length > callsBeforeClick)

  // 环的轮询已在跑（refs>1）时打开「额度查询」标签：挂载即立即再查一次，不沿用旧快照。
  const callsBeforeTab = quotaCalls.length
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  assert.ok(quotaCalls.length > callsBeforeTab)
  assert.ok(renderer.hasTest('remote-quota-card'))

  // 切到未适配供应商：环整体消失（不占位）。
  store.snapshot = { current: { provider: 'openrouter' } }
  for (const fn of [...storeListeners]) fn()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-ring-trigger'), false)
})

test('quota ring routes cliproxy CPA windows by current model family (Claude, Gemini, Codex) and toggles all', async () => {
  const storeListeners = new Set()
  const store = {
    snapshot: { current: { provider: 'cpa', model: 'claude-sonnet-4-6' } },
    subscribe(fn) { storeListeners.add(fn); return () => storeListeners.delete(fn) },
    getSnapshot() { return this.snapshot },
  }
  const modelDirectories = {
    directoryFor: () => ({ store, load: () => Promise.resolve() }),
  }
  const cpaWindows = [
    { id: 'gemini-5h', kindKey: 'gemini-5h', percent: 20 },
    { id: 'gemini-week', kindKey: 'gemini-week', percent: 10 },
    { id: 'claude-5h', kindKey: 'claude-5h', percent: 0 },
    { id: 'claude-week', kindKey: 'claude-week', percent: 0 },
    { id: 'codex-5h', kindKey: 'codex-5h', percent: 5 },
    { id: 'codex-week', kindKey: 'codex-week', percent: 70 },
  ]
  const renderer = quotaRingRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          providers: [
            { provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', windows: cpaWindows },
          ],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, modelDirectories)

  await renderer.load()
  await renderer.flush()

  // 1) 当前模型是 claude-sonnet-4-6：环展示 Claude 0% 额度
  const trigger = renderer.findByTestId('quota-ring-trigger')
  assert.ok(trigger)
  assert.match(trigger.props.title, /CPA · Claude/)
  assert.match(trigger.props.title, /0%/)

  trigger.props.onClick()
  await renderer.flush()
  const panel = renderer.findByTestId('quota-ring-panel')
  assert.ok(panel)
  assert.match(renderer.text(), /CPA · Claude/)
  assert.match(renderer.text(), /5 小时/)
  assert.match(renderer.text(), /本周/)
  // 此时未点「查看全部」：不展示 Codex / Gemini 窗口
  assert.equal(renderer.hasTest('quota-window-bar-codex-5h'), false)
  assert.equal(renderer.hasTest('quota-window-bar-gemini-5h'), false)

  // 点击展开全部额度
  const toggleBtn = renderer.findByTestId('quota-ring-toggle-all')
  assert.ok(toggleBtn)
  assert.match(toggleBtn.children[0], /查看全部额度 \(6\)/)
  toggleBtn.props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-window-bar-codex-5h'), true)
  assert.equal(renderer.hasTest('quota-window-bar-gemini-5h'), true)
  // 展开全部后按 Gemini / Claude / Codex 分区
  assert.ok(renderer.findByTestId('quota-ring-family-gemini'))
  assert.ok(renderer.findByTestId('quota-ring-family-claude'))
  assert.ok(renderer.findByTestId('quota-ring-family-codex'))
  assert.equal(renderer.findByTestId('quota-ring-family-title-gemini').children.join(''), 'Gemini')
  assert.equal(renderer.findByTestId('quota-ring-family-title-claude').children.join(''), 'Claude')
  assert.equal(renderer.findByTestId('quota-ring-family-title-codex').children.join(''), 'Codex')

  // 2) 切到 gpt-5.5：自动折算为 Codex 上游，反映 70% 用量
  store.snapshot = { current: { provider: 'cpa', model: 'gpt-5.5' } }
  for (const fn of [...storeListeners]) fn()
  await renderer.flush()
  assert.match(renderer.text(), /CPA · Codex/)
  assert.match(renderer.text(), /本周.*70%/)
  assert.equal(renderer.hasTest('quota-window-bar-claude-5h'), false)

  // 3) 切到 gemini-3.1-pro：自动折算为 Gemini 上游，反映 20% 用量
  store.snapshot = { current: { provider: 'cpa', model: 'gemini-3.1-pro' } }
  for (const fn of [...storeListeners]) fn()
  await renderer.flush()
  assert.match(renderer.text(), /CPA · Gemini/)
  assert.match(renderer.text(), /5 小时.*20%/)
  assert.equal(renderer.hasTest('quota-window-bar-codex-5h'), false)
})

test('quota ring recovers when the first strict-session injection missed the directory', async () => {
  // 真机事实（v0.1.2-alpha.3 渲染器源码核实）：strict session 槽的 inject 产物按
  // (entry,binding) 缓存——刷新/首进旧会话时 directoryFor 可能因会话作用域尚未热身
  // 抛错，空 props 被缓存后圆环从此静默（用户报告的「刷新/新会话后圆环不见」）。
  // 本用例用 (entry,binding) 缓存语义复现：首次注入拿到空 props，服务就绪后同一
  // binding 内必须自愈。
  const storeListeners = new Set()
  const store = {
    snapshot: { current: null },
    subscribe(fn) { storeListeners.add(fn); return () => storeListeners.delete(fn) },
    getSnapshot() { return this.snapshot },
  }
  let directoryCalls = 0
  let loadCalls = 0
  let ready = false
  let resolveLoad = () => {}
  const directory = {
    store,
    load() {
      loadCalls += 1
      return new Promise((resolve) => {
        resolveLoad = () => {
          store.snapshot = { current: { provider: 'opencode-go', model: 'deepseek-v4-flash' } }
          for (const fn of [...storeListeners]) fn()
          resolve()
        }
      })
    },
  }
  const modelDirectories = {
    directoryFor(sessionId) {
      assert.equal(sessionId, 'session-1')
      directoryCalls += 1
      if (!ready) throw new Error('session directory is warming up')
      return directory
    },
  }
  const quotaPayloads = []
  const renderer = quotaRingRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') {
      quotaPayloads.push(payload)
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'opencode-go', displayName: 'opencode-go', adapted: true, kind: 'opencode-go',
            refreshing: false, status: 'ok',
            windows: [{ id: 'weekly', percent: 40, resetsAt: new Date(Date.now() + 3600_000).toISOString() }],
            fetchedAt: Date.now(),
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, modelDirectories, { strictSessionSlots: true, initialSessionId: 'session-1', mountOnly: ['conversation.input.right'] })

  await renderer.load()
  await renderer.flush()
  // 首次注入撞上目录未热身：inject 记 1 次；组件挂载立刻原地补解一次（attempt 0）
  // 仍失败 → 环不渲染、零 quota 请求、挂起 250ms 退避重试。
  assert.equal(directoryCalls, 2)
  assert.equal(renderer.hasTest('quota-ring-trigger'), false)
  assert.equal(quotaPayloads.length, 0)

  // 服务就绪后（同一 binding）：退避重试必须再次解析目录并触发加载。
  ready = true
  renderer.setModelDirectories(modelDirectories)
  await renderer.advanceTimer(250)
  assert.equal(directoryCalls, 3, 'retry must resolve the directory again within the same binding')
  assert.equal(loadCalls, 1)
  // 目录 current 未到：环仍隐藏，也不提前发 provider 级请求。
  assert.equal(renderer.hasTest('quota-ring-trigger'), false)
  assert.equal(quotaPayloads.length, 0)

  // 目录加载落地：环出现且唯一一次 quota 请求精确指向当前 provider。
  resolveLoad()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-ring-trigger'), true)
  assert.deepEqual(quotaPayloads, [{ providers: ['opencode-go'], timezoneOffsetMinutes: 0, timeZone: 'UTC' }])

  // strict 生命周期护栏：卸载即摘环；同会话重新挂载（新 binding）重新解析并恢复。
  renderer.setSessionSlot({ mounted: false })
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-ring-trigger'), false)
  renderer.setSessionSlot({ sessionId: 'session-1', mounted: true })
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-ring-trigger'), true)
  assert.equal(directoryCalls, 4, 'remount mints a new binding and resolves the directory again')
  assert.equal(loadCalls, 1)
  renderer.disposeFactory()
})

test('quota ring appears in place when directory data lands without a model switch (stable hook order)', async () => {
  // 用户症状：余额圆环只能通过切换模型才出现，不能始终保持。根因假设：
  // QuotaRing 在 row===null 提前返回之后才声明 bottomOffset 的 useState/useEffect——
  // 「目录未就绪（0 hooks）→ 数据落地同挂载重渲染（+2 hooks）」触发 React
  // “Rendered more hooks than during the previous render”，真机槽位错误边界吞掉后圆环
  // 消失；切换模型是重挂载，hooks 从第一次就一致，所以看起来“切一下就好了”。
  // harness 的 hookCounts 校验（QuotaRing 专属）正是这个症状的红灯。
  const storeListeners = new Set()
  const store = {
    snapshot: { current: null },
    subscribe(fn) { storeListeners.add(fn); return () => storeListeners.delete(fn) },
    getSnapshot() { return this.snapshot },
  }
  const modelDirectories = {
    directoryFor() {
      return {
        store,
        load() {
          return Promise.resolve()
        },
      }
    },
  }
  const renderer = quotaRingRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'deepseek-official', displayName: 'DeepSeek', adapted: true, kind: 'deepseek',
            refreshing: false, status: 'ok',
            windows: [{ id: 'balance-cny', text: '¥35.50', label: 'CNY', kindKey: 'balance' }],
            fetchedAt: Date.now(),
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, modelDirectories, { strictSessionSlots: true, initialSessionId: 'session-1' })

  await renderer.load()
  await renderer.flush()
  // 目录未就绪：环不渲染（正常），此时组件已按“空数据”形态记录 hook 数。
  assert.equal(renderer.hasTest('quota-ring-trigger'), false)

  // 数据原地落地（不切模型、不重挂载）：环必须在同一 binding 内出现。
  store.snapshot = { current: { provider: 'deepseek-official', model: 'deepseek-v4' } }
  for (const fn of [...storeListeners]) fn()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-ring-trigger'), true)
  renderer.disposeFactory()
})

test('ring keeps its panel open while refreshing and shows reset times once data lands', async () => {
  const storeListeners = new Set()
  const store = {
    snapshot: { current: null },
    subscribe(fn) { storeListeners.add(fn); return () => storeListeners.delete(fn) },
    getSnapshot() { return this.snapshot },
  }
  const modelDirectories = {
    directoryFor() {
      return {
        store,
        load() {
          store.snapshot = { current: { provider: 'opencode-go', model: 'deepseek-v4-flash' } }
          for (const fn of [...storeListeners]) fn()
          return Promise.resolve()
        },
      }
    },
  }
  // 前两笔（挂载拉取 + provider 补拉）返回「刷新中、无窗口」的行，之后返回完整窗口。
  let refreshed = false
  let quotaCalls = 0
  const refreshingPayload = {
    ok: true,
    value: {
      serverTime: Date.now(),
      providers: [{ provider: 'opencode-go', displayName: 'opencode-go', adapted: true, kind: 'opencode-go', refreshing: true, status: 'ok' }],
    },
  }
  const fullPayload = {
    ok: true,
    value: {
      serverTime: Date.now(),
      providers: [{
        provider: 'opencode-go',
        displayName: 'opencode-go',
        adapted: true,
        kind: 'opencode-go',
        refreshing: false,
        status: 'ok',
        windows: [{ id: 'weekly', percent: 40, resetsAt: new Date(Date.now() + 7530_000).toISOString() }],
        fetchedAt: Date.now(),
        resetCards: [{ id: 'rc-panel', provider: 'opencode-go', label: '周额度重置卡', expiresAt: '2099-06-01' }],
      }],
    },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') {
      quotaCalls += 1
      return refreshed ? fullPayload : refreshingPayload
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories })

  await renderer.load()
  await renderer.flush()
  await renderer.flush()
  // 有适配行但数据未到的刷新期：触发钮仍然可见（不再整环消失）。
  assert.equal(renderer.hasTest('quota-ring-trigger'), true)
  // 点击：面板保持打开（不再因无窗口数据整环卸载），显示「刷新中」。
  renderer.findByTestId('quota-ring-trigger').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-ring-panel'), true)
  assert.match(renderer.text(), /刷新中/)
  // 数据落地（落定接续补拉，不再等下一个轮询周期）：同一面板原地更新，重置时间无需二次点击。
  refreshed = true
  await renderer.advanceTimer(800)
  let landed = false
  for (let i = 0; i < 20 && !landed; i++) {
    await renderer.flush()
    landed = renderer.text().includes('本周')
  }
  assert.ok(landed)
  assert.equal(renderer.hasTest('quota-ring-panel'), true)
  assert.match(renderer.text(), /本周.*40%/)
  assert.match(renderer.text(), /2 小时 5 分钟后重置/)
  // 圆环面板的重置卡：单张时直接显示那张卡（不再有汇总行），行首是卡片图标。
  const panelCard = renderer.findByTestId('quota-panel-reset-card-0-0')
  assert.equal(panelCard.children[0].type, 'svg')
  assert.equal(panelCard.children[0].props['aria-hidden'], true)
  // 弹窗与额度页同款：图标绿色锚点、文字中性。
  assert.equal(panelCard.children[0].props.stroke, 'var(--dsw-alias-state-success-primary)')
  assert.equal(panelCard.props.style.color, 'var(--dsw-alias-label-secondary)')
  assert.match(String(panelCard.children[1].children), /重置卡 · 周额度重置卡/)
  assert.equal(renderer.hasTest('quota-panel-reset-more-0'), false, 'single card needs no collapse toggle')
  // 非 CPA 行没有「Codex 重置卡」分区标题：这张卡是 provider 级的，与 codex 无关。
  assert.equal(renderer.hasTest('quota-panel-reset-title'), false)

  // 关闭面板不再补发 quota RPC（此前开/关 toggle 都无条件拉一次）。
  const callsBeforeClose = quotaCalls
  renderer.findByTestId('quota-ring-trigger').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-ring-panel'), false)
  assert.equal(quotaCalls, callsBeforeClose)
})

test('the ring panel shows only each account\'s nearest reset card and collapses the rest', async () => {
  // 复现多账号场景：CPA 下两个 codex 账号各有多张卡。每账号默认只显示最近要到期的那张，
  // 其余折叠在「另有 N 张」后面（此前把所有卡混成一长串，多账号下分不清归属）。
  // 「最近到期」以当前时刻为基准：写死绝对日期会随时间流逝而失效（2026-09-21 的卡已过期，
  // 断言变成必然红），故统一用相对偏移生成，保证「未过期且最近」的排序在任何运行日都成立。
  const MINUTE_MS = 60 * 1000
  const HOUR_MS = 60 * MINUTE_MS
  const resetStamp = (offsetMs) => {
    const d = new Date(Date.now() + offsetMs)
    const pad = (n) => String(n).padStart(2, '0')
    const ymd = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
    return { raw: `${ymd}T${hm}`, shown: `${ymd} ${hm}` }
  }
  const gCard1 = resetStamp(2 * HOUR_MS)
  const gCard2 = resetStamp(26 * HOUR_MS)
  const gCard3 = resetStamp(50 * HOUR_MS)
  const rCard1 = resetStamp(20 * HOUR_MS)
  const rCard2 = resetStamp(40 * HOUR_MS)
  const store = {
    snapshot: { current: { provider: 'cpa' } },
    subscribe: () => () => {},
    getSnapshot() { return this.snapshot },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config',
            refreshing: false, status: 'ok', fetchedAt: Date.now(),
            windows: [
              { id: 'g-0-codex-5h', kindKey: 'codex-5h', label: 'gehenna8888@gmail.com', percent: 0 },
              { id: 'r-1-codex-5h', kindKey: 'codex-5h', label: 'relient8888@gmail.com', percent: 0 },
            ],
            // 刻意乱序：最近到期的排在中间，验证展示取「最近」而不是原序第一张。
            //
            // 日期**相对当前时间**推导，不写死字面量：写死会随日历腐烂——卡一旦落到过去就被
            // 判为已过期并 prune 掉，断言随之失败（本用例 2026-09-22 即因此变红，产品行为正确）。
            // 偏移量保持原有的相对次序（g1 最近 → g2 → r1 → r2 → g3）。
            resetCards: [
              { id: 'g2', provider: 'cpa', account: 'gehenna8888@gmail.com', expiresAt: gCard2.raw },
              { id: 'g1', provider: 'cpa', account: 'gehenna8888@gmail.com', expiresAt: gCard1.raw },
              { id: 'g3', provider: 'cpa', account: 'gehenna8888@gmail.com', expiresAt: gCard3.raw },
              { id: 'r2', provider: 'cpa', account: 'relient8888@gmail.com', expiresAt: rCard2.raw },
              { id: 'r1', provider: 'cpa', account: 'relient8888@gmail.com', expiresAt: rCard1.raw },
            ],
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories: { directoryFor: () => ({ store, load: () => Promise.resolve() }) } })
  await renderer.load()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('quota-ring-trigger').props.onClick()
  await renderer.flush()

  // 两个账号两组；分区默认折叠，只渲染「▸ Codex 重置卡」标题，点开才是账号分组内容。
  const resetTitle = renderer.findByTestId('quota-panel-reset-title')
  assert.match(String(resetTitle.children), /Codex 重置卡/)
  assert.equal(resetTitle.props['aria-expanded'], 'false')
  assert.equal(renderer.hasTest('quota-panel-reset-owner-0'), false, 'the section starts collapsed')
  assert.equal(renderer.hasTest('quota-panel-reset-card-0-0'), false, 'no card rows while collapsed')
  // 折叠态也默认露出全局最近一张卡的时间（用户点名），并带账号归属。
  const nearestRow = renderer.findByTestId('quota-panel-reset-nearest')
  assert.ok(String(nearestRow.children[1].children).includes('gehenna8888@gmail.com'))
  assert.ok(String(nearestRow.children[1].children).includes(gCard1.shown), 'the collapsed section still shows the nearest card expiry')
  resetTitle.props.onClick()
  await renderer.flush()

  // 展开后：每组只显示最近那一张（gehenna=最快到期、relient=各自最快到期），其余折叠。
  assert.equal(renderer.findByTestId('quota-panel-reset-title').props['aria-expanded'], 'true')
  assert.equal(renderer.hasTest('quota-panel-reset-nearest'), false, 'the collapsed summary row yields to the grouped rendering')
  assert.equal(String(renderer.findByTestId('quota-panel-reset-owner-0').children), 'gehenna8888@gmail.com')
  assert.equal(String(renderer.findByTestId('quota-panel-reset-owner-1').children), 'relient8888@gmail.com')
  assert.ok(String(renderer.findByTestId('quota-panel-reset-card-0-0').children[1].children).includes(gCard1.shown), 'gehenna shows its nearest card')
  assert.ok(String(renderer.findByTestId('quota-panel-reset-card-1-0').children[1].children).includes(rCard1.shown), 'relient shows its nearest card')
  // 弹窗侧同款配色：图标绿色锚点、文字中性（与额度页同一份 resetCardContent）。
  assert.equal(renderer.findByTestId('quota-panel-reset-card-0-0').children[0].props.stroke, 'var(--dsw-alias-state-success-primary)')
  assert.equal(renderer.findByTestId('quota-panel-reset-card-0-0').props.style.color, 'var(--dsw-alias-label-secondary)')
  assert.equal(renderer.hasTest('quota-panel-reset-card-0-1'), false, 'only the nearest card is shown per account')
  assert.equal(String(renderer.findByTestId('quota-panel-reset-more-0').children), '另有 2 张')
  assert.equal(String(renderer.findByTestId('quota-panel-reset-more-1').children), '另有 1 张')

  // 展开某账号 → 该账号全部卡按最近到期排序；其它账号不受影响。
  renderer.findByTestId('quota-panel-reset-more-0').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-panel-reset-more-0'), false)
  assert.ok(String(renderer.findByTestId('quota-panel-reset-card-0-1').children[1].children).includes(gCard2.shown))
  assert.ok(String(renderer.findByTestId('quota-panel-reset-card-0-2').children[1].children).includes(gCard3.shown))
  assert.equal(String(renderer.findByTestId('quota-panel-reset-more-1').children), '另有 1 张', 'the other account stays collapsed')

  // 收起恢复默认。
  renderer.findByTestId('quota-panel-reset-less-0').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-panel-reset-card-0-1'), false)
  assert.equal(String(renderer.findByTestId('quota-panel-reset-more-0').children), '另有 2 张')

  // 再点分区标题整体收起：回到只留标题行的初始态。
  renderer.findByTestId('quota-panel-reset-title').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('quota-panel-reset-title').props['aria-expanded'], 'false')
  assert.equal(renderer.hasTest('quota-panel-reset-owner-0'), false)
  assert.equal(renderer.hasTest('quota-panel-reset-card-0-0'), false)
  assert.ok(renderer.hasTest('quota-panel-reset-nearest'), 'collapsing again restores the nearest-card summary')
})

test('a provider-level reset card (no account) is grouped separately from account cards', async () => {
  const store = {
    snapshot: { current: { provider: 'cpa' } },
    subscribe: () => () => {},
    getSnapshot() { return this.snapshot },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config',
            refreshing: false, status: 'ok', fetchedAt: Date.now(),
            windows: [{ id: 'g-0-codex-5h', kindKey: 'codex-5h', label: 'gehenna8888@gmail.com', percent: 0 }],
            resetCards: [
              { id: 'whole', provider: 'cpa', expiresAt: '2026-09-21T23:47' },
              { id: 'acct', provider: 'cpa', account: 'gehenna8888@gmail.com', expiresAt: '2026-10-05T07:12' },
            ],
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories: { directoryFor: () => ({ store, load: () => Promise.resolve() }) } })
  await renderer.load()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('quota-ring-trigger').props.onClick()
  await renderer.flush()
  // 旧数据（无 account）归到独立的「重置卡」组，不混进任何账号；分区先点标题展开。
  renderer.findByTestId('quota-panel-reset-title').props.onClick()
  await renderer.flush()
  assert.match(String(renderer.findByTestId('quota-panel-reset-title').children), /Codex 重置卡/)
  assert.equal(String(renderer.findByTestId('quota-panel-reset-owner-0').children), '重置卡')
  assert.match(String(renderer.findByTestId('quota-panel-reset-card-0-0').children[1].children), /2026-09-21 23:47/)
  assert.equal(String(renderer.findByTestId('quota-panel-reset-owner-1').children), 'gehenna8888@gmail.com')
  assert.match(String(renderer.findByTestId('quota-panel-reset-card-1-0').children[1].children), /2026-10-05 07:12/)
})

test('a lone account-scoped reset-card group still names its account in the ring panel', async () => {
  // CPA 在 codex 账号额度用尽时会自动禁用账号（适配器跳过 disabled/unavailable）：
  // 该账号没有窗口，分区里只剩它的一张卡。账号名行若只在多组时才渲染，这张卡就
  // 完全没有归属可读——单账号组同样要标账号名。
  const store = {
    snapshot: { current: { provider: 'cpa' } },
    subscribe: () => () => {},
    getSnapshot() { return this.snapshot },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config',
            refreshing: false, status: 'ok', fetchedAt: Date.now(),
            // 只有另一个账号还有窗口；被禁用的 gehenna 账号零窗口、只剩重置卡。
            windows: [{ id: 'r-1-codex-5h', kindKey: 'codex-5h', label: 'relient8888@gmail.com', percent: 12 }],
            resetCards: [{ id: 'only', provider: 'cpa', account: 'gehenna8888@gmail.com', expiresAt: '2099-06-01' }],
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories: { directoryFor: () => ({ store, load: () => Promise.resolve() }) } })
  await renderer.load()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('quota-ring-trigger').props.onClick()
  await renderer.flush()
  // CPA 分区默认折叠：先点标题展开。
  renderer.findByTestId('quota-panel-reset-title').props.onClick()
  await renderer.flush()
  assert.equal(String(renderer.findByTestId('quota-panel-reset-owner-0').children), 'gehenna8888@gmail.com', 'a lone account group still shows the account name')
  assert.match(String(renderer.findByTestId('quota-panel-reset-card-0-0').children[1].children), /2099-06-01/)
})

test('date-only reset cards remain valid through the browser local DST day end', async () => {
  const previousTZ = process.env.TZ
  const realNow = Date.now
  try {
    process.env.TZ = 'America/New_York'
    let now = Date.parse('2026-03-09T02:00:00Z') // March 8 22:00 EDT, after UTC day end
    Date.now = () => now
    const store = { getSnapshot: () => ({ current: { provider: 'cpa' } }), subscribe: () => () => {} }
    const renderer = createRenderer(async (channel, endpoint) => {
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
      if (endpoint === 'quota') return { ok: true, value: { serverTime: now, providers: [{
        provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config',
        refreshing: false, status: 'ok', fetchedAt: now,
        windows: [{ id: 'a-codex-5h', kindKey: 'codex-5h', label: 'a@example.com', percent: 0 }],
        resetCards: [{ id: 'date', provider: 'cpa', account: 'a@example.com', expiresAt: '2026-03-08' }],
      }] } }
      throw new Error(`unexpected endpoint ${endpoint}`)
    }, { modelDirectories: { directoryFor: () => ({ store, load: () => Promise.resolve() }) } })
    await renderer.load()
    await renderer.flush()
    renderer.findByTestId('quota-ring-trigger').props.onClick()
    await renderer.flush()
    renderer.findByTestId('quota-panel-reset-title').props.onClick()
    await renderer.flush()
    let row = renderer.findByTestId('quota-panel-reset-card-0-0')
    assert.doesNotMatch(String(row.children[1].children), /已过期/)
    assert.match(String(row.children[1].children), /2026-03-08/)
    now = Date.parse('2026-03-09T04:00:00Z')
    renderer.findByTestId('quota-panel-reset-title').props.onClick()
    await renderer.flush()
    renderer.findByTestId('quota-panel-reset-title').props.onClick()
    await renderer.flush()
    row = renderer.findByTestId('quota-panel-reset-card-0-0')
    assert.match(String(row.children[1].children), /已过期/)
  } finally {
    Date.now = realNow
    if (previousTZ === undefined) delete process.env.TZ
    else process.env.TZ = previousTZ
  }
})

test('an expired reset card switches both its icon and its text to the warning color', async () => {
  // 配色契约的过期分支：未过期 = 绿图标 + 中性文字；过期 = 图标与文字一起转警示色
  // （与既有「过期标黄」口径一致，不再只靠「已过期」三字提示）。
  const store = {
    snapshot: { current: { provider: 'cpa' } },
    subscribe: () => () => {},
    getSnapshot() { return this.snapshot },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config',
            refreshing: false, status: 'ok', fetchedAt: Date.now(),
            windows: [{ id: 'g-0-codex-5h', kindKey: 'codex-5h', label: 'gehenna8888@gmail.com', percent: 0 }],
            resetCards: [{ id: 'stale', provider: 'cpa', account: 'gehenna8888@gmail.com', expiresAt: '2020-01-01T00:00' }],
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories: { directoryFor: () => ({ store, load: () => Promise.resolve() }) } })
  await renderer.load()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('quota-ring-trigger').props.onClick()
  await renderer.flush()
  // CPA 分区默认折叠：先点标题展开才看得到卡行。
  renderer.findByTestId('quota-panel-reset-title').props.onClick()
  await renderer.flush()

  const row = renderer.findByTestId('quota-panel-reset-card-0-0')
  assert.equal(row.props.style.color, 'var(--dsw-alias-state-warn-primary)')
  assert.equal(row.children[0].props.stroke, 'var(--dsw-alias-state-warn-primary)')
  assert.match(String(row.children[1].children), /已过期/)
})

test('quota ring panel centers lower in the conversation area via body portal on mobile viewports and reverts when widened', async () => {
  const storeListeners = new Set()
  const store = {
    snapshot: { current: { provider: 'opencode-go' } },
    subscribe(fn) { storeListeners.add(fn); return () => storeListeners.delete(fn) },
    getSnapshot() { return this.snapshot },
  }
  const modelDirectories = {
    directoryFor() {
      return { store, load() { return Promise.resolve() } }
    },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'opencode-go', displayName: 'opencode-go', adapted: true, kind: 'opencode-go',
            refreshing: false, status: 'ok',
            windows: [{ id: 'weekly', percent: 40, resetsAt: new Date(Date.now() + 3600_000).toISOString() }],
            fetchedAt: Date.now(),
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories })
  // 移动视口模拟：与整体适配同用 1023px 断点（matches 用 getter 保持活值），document.body 存在。
  // createRenderer 会重置 window，所以 mock 必须在其后、load 之前装上。
  const mediaListeners = new Set()
  const mediaQueries = []
  let narrow = true
  globalThis.window.matchMedia = (query) => {
    mediaQueries.push(query)
    return {
    media: query,
    get matches() { return narrow },
    addEventListener(type, listener) { mediaListeners.add(listener) },
    removeEventListener(type, listener) { mediaListeners.delete(listener) },
    }
  }
  const body = {}
  // querySelector 返回 null 让设置导航标记逻辑走「无 dialog 早退」路径（真实外壳里同理）；
  // MutationObserver 提供空实现（标记逻辑在无 dialog 时不会真正 observe）。
  class FakeMutationObserver {
    constructor() {}
    observe() {}
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = { body, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} }
  const findPortal = () => {
    let portal = null
    const walk = (node) => {
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (node === null || node === undefined || typeof node !== 'object') return
      if (node.type === '#portal') portal = node
      for (const child of node.children || []) walk(child)
    }
    for (const tree of renderer.roots()) walk(tree)
    return portal
  }
  try {
    await renderer.load()
    await renderer.flush()
    await renderer.flush()
    renderer.findByTestId('quota-ring-trigger').props.onClick()
    await renderer.flush()
    // 手机几何：跟整体移动端统一到 1023px 断点；水平居中，以底部为基准向上展开。
    const panel = renderer.findByTestId('quota-ring-panel')
    assert.ok(mediaQueries.includes('(max-width: 1023px)'))
    assert.equal(panel.props.style.position, 'fixed')
    assert.equal(panel.props.style.left, '50%')
    assert.equal(panel.props.style.bottom, '80px')
    assert.equal(panel.props.style.transform, 'translateX(-50%)')
    assert.match(panel.props.style.width, /^min\(280px/)
    assert.equal(panel.props.style.maxHeight, 'min(560px, calc(100dvh - 96px))')
    // portal 生效：面板经 #portal 节点挂到 document.body，脱离圆环 span 子树。
    const portal = findPortal()
    assert.ok(portal, 'panel should render through a portal node')
    assert.equal(portal.props.portalContainer, body)
    assert.match(renderer.text(), /本周.*40%/)

    // 拖宽窗口（断点离开）：面板实时迁回圆环上方锚定几何，open 态不丢。
    narrow = false
    for (const listener of [...mediaListeners]) listener({ matches: false })
    await renderer.flush()
    const anchored = renderer.findByTestId('quota-ring-panel')
    assert.equal(anchored.props.style.position, 'absolute')
    assert.equal(anchored.props.style.bottom, 'calc(100% + 8px)')
    assert.equal(anchored.props.style.right, 0)
    assert.equal(findPortal(), null)
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
    delete globalThis.window.matchMedia
  }
})

test('remaining-basis windows switch the panel word and invert the warn threshold', async () => {
  const storeListeners = new Set()
  const store = {
    snapshot: { current: { provider: 'minimax-cn' } },
    subscribe(fn) { storeListeners.add(fn); return () => storeListeners.delete(fn) },
    getSnapshot() { return this.snapshot },
  }
  const modelDirectories = {
    directoryFor() {
      return { store, load() { return Promise.resolve() } }
    },
  }
  // 剩余口径：percent=95 表示「剩余 95%」——头部应显「剩余」，且 95 不触发 ≥80 警黄。
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'minimax-cn',
            displayName: 'MiniMax Token Plan',
            adapted: true,
            kind: 'minimax',
            refreshing: false,
            status: 'ok',
            windows: [{ id: '5h', percent: 95, remaining: true, resetsAt: new Date(Date.now() + 3600_000).toISOString() }],
            fetchedAt: Date.now(),
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories })

  await renderer.load()
  await renderer.flush()
  await renderer.flush()
  renderer.findByTestId('quota-ring-trigger').props.onClick()
  await renderer.flush()
  assert.match(renderer.text(), /剩余/)
  assert.doesNotMatch(renderer.text(), /已用 · /)
  const bar = renderer.findByTestId('quota-window-bar-5h').children[0]
  assert.equal(bar.props.style.width, '95%')
  assert.equal(bar.props.style.background, 'var(--dsw-alias-state-success-primary)')
})

test('balance-only providers show remaining wording and skip the fake percent in the ring panel', async () => {
  // 纯文本窗口（余额类）没有「已用」概念：头部按剩余口径，aria 不带假百分比。
  const storeListeners = new Set()
  const store = {
    snapshot: { current: { provider: 'deepseek-official' } },
    subscribe(fn) { storeListeners.add(fn); return () => storeListeners.delete(fn) },
    getSnapshot() { return this.snapshot },
  }
  const modelDirectories = {
    directoryFor() { return { store, load() { return Promise.resolve() } } },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.25.0', instanceId: 'x' } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'deepseek-official',
            displayName: 'DeepSeek',
            adapted: true,
            kind: 'deepseek',
            refreshing: false,
            status: 'ok',
            windows: [{ id: 'balance-cny', text: '¥110.00', label: 'CNY', kindKey: 'balance' }],
            fetchedAt: Date.now(),
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories })

  await renderer.load()
  await renderer.flush()
  await renderer.flush()
  const trigger = renderer.findByTestId('quota-ring-trigger')
  assert.equal(trigger.props['aria-label'].includes('%'), false)
  trigger.props.onClick()
  await renderer.flush()
  const text = renderer.text()
  assert.match(text, /剩余/)
  assert.doesNotMatch(text, /已用/)
  assert.match(text, /CNY · 余额/)
  assert.match(text, /¥110\.00/)
})

test('balance-only provider renders fuel gauge and responds to manual calibration button', async () => {
  const storeListeners = new Set()
  const store = {
    snapshot: { current: { provider: 'deepseek-official' } },
    subscribe(fn) { storeListeners.add(fn); return () => storeListeners.delete(fn) },
    getSnapshot() { return this.snapshot },
  }
  const modelDirectories = {
    directoryFor() { return { store, load() { return Promise.resolve() } } },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.25.0', instanceId: 'x' } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'deepseek-official',
            displayName: 'DeepSeek',
            adapted: true,
            kind: 'deepseek',
            refreshing: false,
            status: 'ok',
            windows: [
              { id: 'balance-cny', text: '¥35.50', label: 'CNY', kindKey: 'balance' },
              { id: 'granted-cny', text: '¥10.00', label: 'CNY', kindKey: 'granted-balance' },
            ],
            fetchedAt: Date.now(),
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories })

  await renderer.load()
  await renderer.flush()
  await renderer.flush()
  const trigger = renderer.findByTestId('quota-ring-trigger')
  assert.ok(trigger, 'trigger must exist')

  // 打开面板
  trigger.props.onClick()
  await renderer.flush()

  // 断言大号油表与当前余额文本存在
  const bigGauge = renderer.findByTestId('quota-big-fuel-gauge')
  assert.ok(bigGauge, 'big fuel gauge must be rendered in panel')
  const balanceText = renderer.findByTestId('quota-gauge-balance-text')
  assert.equal(balanceText.children[0], '¥35.50')

  // 校准按钮存在并可点击
  const calibrateBtn = renderer.findByTestId('quota-gauge-calibrate-btn')
  assert.ok(calibrateBtn, 'calibrate button must exist')
  calibrateBtn.props.onClick()
  await renderer.flush()

  // 校准后余量达到 100%
  const panelText = renderer.text()
  assert.match(panelText, /余量 100%/)
  assert.match(panelText, /基准满额: ¥35\.50/)
})

test('manual calibration must not freeze recharge detection on later snapshots', async () => {
  // 规格（#todo-77 参数 2）：充值检测无条件生效；校准按钮只是「设当前为满额」的标定入口。
  // 旧实现用 customBaseline ?? resolveBalanceBaseline(...) 短路——校准后直到换 provider
  // 之前都不再进充值检测：¥35.50 校准后充值到 ¥100 再花到 ¥40，表盘仍钉死 100%/F ¥35.50。
  const storeListeners = new Set()
  const store = {
    snapshot: { current: { provider: 'deepseek-official' } },
    subscribe(fn) { storeListeners.add(fn); return () => storeListeners.delete(fn) },
    getSnapshot() { return this.snapshot },
  }
  const modelDirectories = {
    directoryFor() { return { store, load() { return Promise.resolve() } } },
  }
  let balanceText = '¥35.50'
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.25.0', instanceId: 'x' } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: Date.now(),
          providers: [{
            provider: 'deepseek-official',
            displayName: 'DeepSeek',
            adapted: true,
            kind: 'deepseek',
            refreshing: false,
            status: 'ok',
            windows: [{ id: 'balance-cny', text: balanceText, label: 'CNY', kindKey: 'balance' }],
            fetchedAt: Date.now(),
          }],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories })

  await renderer.load()
  await renderer.flush()
  await renderer.flush()
  const trigger = renderer.findByTestId('quota-ring-trigger')

  // 校准：35.50 即满额。
  trigger.props.onClick()
  await renderer.flush()
  renderer.findByTestId('quota-gauge-calibrate-btn').props.onClick()
  await renderer.flush()
  assert.match(renderer.text(), /基准满额: ¥35\.50/)

  // 充值到 ¥100：基准必须自动抬到 100（充值检测继续工作，不被校准冻结）。
  balanceText = '¥100.00'
  trigger.props.onClick() // 收起
  await renderer.flush()
  trigger.props.onClick() // 再展开（open 态点击会按当前 provider 补拉快照）
  await renderer.flush()
  await renderer.flush()
  assert.match(renderer.text(), /基准满额: ¥100\.00/)

  // 消费到 ¥40：相对新基准 100 显示 40%，而不是钉死 100%。
  balanceText = '¥40.00'
  trigger.props.onClick()
  await renderer.flush()
  trigger.props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.match(renderer.text(), /余量 40%/)
  assert.match(renderer.text(), /基准满额: ¥100\.00/)
})

test('xiaomi token plan card shows console buckets with absolute figures and the cookie credential entry', async () => {
  // 小米 Token Plan（v0.29）：套餐名文本窗口置顶 + 额度桶带 used/limit 原始数值（客户端缩写）；
  // 未配置行的凭据入口必须是「控制台 Cookie」文案——错标签会诱导把 tp- 推理密钥填进 Cookie 槽位。
  const now = Date.now()
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const quotaResponse = {
    ok: true,
    value: {
      serverTime: now,
      providers: [
        {
          provider: 'mimo', displayName: 'MiMo', adapted: true, kind: 'xiaomi-token-plan-cn', credentialEntryKey: 'editCookie', refreshing: false, status: 'ok',
          windows: [
            { id: 'plan', kindKey: 'plan-name', text: 'Pro 月度套餐' },
            { id: 'total_token', kindKey: 'total_token', percent: 12, used: 1357400000, limit: 11000000000, resetsAt: new Date(now + 3600_000).toISOString() },
          ],
          fetchedAt: now,
          usageUrl: 'https://platform.xiaomimimo.com/console/usage',
        },
        {
          provider: 'mimo2', displayName: 'MiMo relay', adapted: true, kind: 'xiaomi-token-plan-cn', credentialEntryKey: 'editCookie', refreshing: false, status: 'unconfigured',
          errorCode: 'credential-missing', nextAllowedAt: null,
          credentialHints: [
            { name: 'XIAOMI_MIMO_CONSOLE_COOKIE', configured: false },
            { name: 'MIMO_CONSOLE_COOKIE', configured: false },
          ],
        },
      ],
    },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.29.0', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.29.0', latest: '0.29.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') return quotaResponse
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const text = renderer.text('settings.section')
  // 卡片标题链到用户点名的控制台用量页。
  assert.equal(renderer.findByTestId('quota-usage-link-mimo').props.href, 'https://platform.xiaomimimo.com/console/usage')
  // 套餐名文本窗口 + 总额度桶：百分比与绝对数 figure 同行（「{{used}} / {{limit}}」控制台口径）。
  assert.match(text, /订阅套餐/)
  assert.match(text, /Pro 月度套餐/)
  assert.match(text, /套餐总额度/)
  // 无 unit 的窗口（token 数）继续走 K/M/B 缩写：量纲分流不能把 token 数也按金额渲染。
  assert.match(text, /12% · 1\.4B \/ 11B/)
  assert.doesNotMatch(text, /\$1\.4B/)
  // 有效期作为 resetsAt → 重置倒计时行（时长随执行耗时漂移，只断行存在与文案前缀）。
  const resetLine = renderer.findByTestId('quota-card-reset-mimo-total_token')
  assert.match(String(resetLine.children[0]), /后重置$/)
  // v0.39：凭据入口收进折叠的「配置」，先展开 mimo2 卡。
  assert.equal(renderer.hasTest('quota-advanced-toggle-mimo2'), false)
  await openQuotaCardConfig(renderer, 'mimo2')
  // 未配置行的凭据入口文案按 kind 分流为 Cookie 版。
  assert.ok(renderer.hasTest('quota-cred-edit-mimo2'))
  assert.match(renderer.text('settings.section'), /填写控制台 Cookie（网页登录态）/)
})

test('stepfun cards show money text windows and the credit-pool plan windows with the token credential entry', async () => {
  // StepFun（v0.39）：余额卡 = ¥ 文本窗（voucher 复用 granted-balance）；Step Plan 卡 = credit-pool/
  // topup-credit 百分比窗；未配置订阅行的凭据入口分流为「控制台令牌（Oasis-Token）」版。
  const now = Date.now()
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const quotaResponse = {
    ok: true,
    value: {
      serverTime: now,
      providers: [
        {
          provider: 'sf', displayName: 'StepFun', adapted: true, kind: 'stepfun', credentialEntryKey: 'edit', refreshing: false, status: 'ok',
          windows: [
            { id: 'balance', kindKey: 'balance', text: '¥123.45' },
            { id: 'granted-balance', kindKey: 'granted-balance', text: '¥3.45' },
          ],
          fetchedAt: now,
          usageUrl: 'https://platform.stepfun.com/plan-usage',
        },
        {
          provider: 'sfplan', displayName: 'Step Plan', adapted: true, kind: 'stepfun-step-plan', credentialEntryKey: 'editToken', refreshing: false, status: 'ok',
          windows: [
            { id: 'credit-pool', kindKey: 'credit-pool', percent: 10, resetsAt: new Date(now + 3600_000).toISOString() },
            { id: 'topup-credit', kindKey: 'topup-credit', percent: 1 },
          ],
          fetchedAt: now,
          usageUrl: 'https://platform.stepfun.com/plan-usage',
        },
        {
          provider: 'sfplan2', displayName: 'Step Plan2', adapted: true, kind: 'stepfun-step-plan', credentialEntryKey: 'editToken', refreshing: false, status: 'unconfigured',
          errorCode: 'credential-missing', nextAllowedAt: null,
          credentialHints: [
            { name: 'STEPFUN_TOKEN', configured: false },
            { name: 'STEPFUN_OASIS_TOKEN', configured: false },
          ],
        },
      ],
    },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.38.0', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.38.0', latest: '0.38.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') return quotaResponse
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const text = renderer.text('settings.section')
  // 余额文本窗（voucher 行复用「赠送余额（未过期）」词典键）；卡片标题链到用户点名的官网用量页。
  assert.match(text, /余额/)
  assert.match(text, /¥123\.45/)
  assert.match(text, /赠送余额（未过期）/)
  assert.match(text, /¥3\.45/)
  assert.equal(renderer.findByTestId('quota-usage-link-sf').props.href, 'https://platform.stepfun.com/plan-usage')
  // Step Plan 窗：credit-pool 百分比 + 重置倒计时行；topup 无重置不渲染该行。
  assert.match(text, /月度 Credit 池/)
  assert.match(text, /10%/)
  assert.ok(renderer.hasTest('quota-card-reset-sfplan-credit-pool'))
  assert.equal(renderer.hasTest('quota-card-reset-sfplan-topup-credit'), false)
  assert.match(text, /加油包 Credit/)
  assert.match(text, /1%/)
  // v0.39：凭据入口在折叠的「配置」区，先展开 sfplan2 卡。
  await openQuotaCardConfig(renderer, 'sfplan2')
  await renderer.flush()
  // 未配置订阅行的凭据入口分流为「控制台令牌（Oasis-Token）」版。
  assert.ok(renderer.hasTest('quota-cred-edit-sfplan2'))
  assert.match(renderer.text('settings.section'), /填写控制台令牌（Oasis-Token，浏览器登录态）/)
})

test('command-goat card shows the account balance, period spend, plan and usage windows', async () => {
  // Command Code 额度卡：余额 / 本周期已用 / 套餐是文本窗，5 小时与周窗是百分比窗
  // （宿主下发绝对 used/limit，客户端缩写）；卡片标题链到官方用量页。
  const now = Date.now()
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const quotaResponse = {
    ok: true,
    value: {
      serverTime: now,
      providers: [
        {
          provider: 'command-goat', displayName: 'command-goat', adapted: true, kind: 'command-goat', kindSource: 'auto',
          credentialEntryKey: 'edit', refreshing: false, status: 'ok',
          windows: [
            { id: 'balance', kindKey: 'balance', text: '$69.84' },
            { id: 'period-spend', kindKey: 'period-spend', text: '$0.12' },
            { id: 'plan', kindKey: 'plan-name', text: 'individual goat', resetsAt: new Date(now + 86400_000).toISOString() },
            { id: 'five-hour', kindKey: 'five-hour', percent: 50, used: 7, limit: 14, unit: 'usd', resetsAt: new Date(now + 3600_000).toISOString() },
            { id: 'weekly', kindKey: 'weekly', percent: 10, used: 3.5, limit: 35, unit: 'usd' },
          ],
          fetchedAt: now,
          usageUrl: 'https://commandcode.ai/settings/usage',
        },
        {
          provider: 'goat-relay', displayName: 'goat-relay', adapted: true, kind: 'command-goat', credentialEntryKey: 'edit',
          refreshing: false, status: 'unconfigured', errorCode: 'credential-rejected', errorDetail: "Invalid 'Authorization' header or token.",
          nextAllowedAt: null,
          credentialHints: [
            { name: 'COMMAND_GOAT_API_KEY', configured: false },
            { name: 'COMMAND_CODE_API_KEY', configured: false },
            { name: 'COMMANDCODE_API_KEY', configured: false },
          ],
        },
      ],
    },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '1.6.3', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '1.6.3', latest: '1.6.3', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') return quotaResponse
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const text = renderer.text('settings.section')
  // 文本窗：余额、本周期已用、套餐标识（planId 去分隔符）；绝对数窗不必缩写。
  assert.match(text, /余额/)
  assert.match(text, /\$69\.84/)
  assert.match(text, /本周期已用/)
  assert.match(text, /\$0\.12/)
  assert.match(text, /订阅套餐/)
  assert.match(text, /individual goat/)
  // 百分比窗：绝对数是美元（unit:'usd'）→ 两列都带 `$`，不是 token 缩写。
  assert.match(text, /5 小时额度/)
  assert.match(text, /50% · \$7\.00 \/ \$14\.00/)
  assert.match(text, /10% · \$3\.50 \/ \$35\.00/)
  assert.doesNotMatch(text, /50% · 7 \/ 14/)
  assert.ok(renderer.hasTest('quota-card-reset-command-goat-five-hour'))
  assert.ok(renderer.hasTest('quota-card-reset-command-goat-plan'))
  assert.equal(renderer.findByTestId('quota-usage-link-command-goat').props.href, 'https://commandcode.ai/settings/usage')
  assert.equal(renderer.findByTestId('quota-usage-link-command-goat').props.target, '_blank')
  // 适配来源标签：baseURL 自动识别。
  assert.match(text, /自动识别/)
  // 错 key 行的凭据入口文案是经典「填写 API 密钥」（额度面与推理面同 key），不是 Cookie/管理密钥版。
  await openQuotaCardConfig(renderer, 'goat-relay')
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /凭据被上游拒绝/)
  assert.match(renderer.text('settings.section'), /Invalid 'Authorization' header or token/)
  assert.ok(renderer.hasTest('quota-cred-edit-goat-relay'))
  assert.match(renderer.text('settings.section'), /填写 API 密钥/)
})

test('Vercel renders a USD balance without fake quota windows or reset times', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '2.0.8', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '2.0.8', latest: '2.0.8', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers: [
      { provider: 'vercel-ai-gateway', displayName: 'Vercel AI Gateway', adapted: true, kind: 'vercel-ai-gateway', status: 'ok', windows: [{ id: 'balance', kindKey: 'balance', text: '$95.50', unit: 'usd' }] },
    ] } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const text = renderer.text('settings.section')
  assert.match(text, /Vercel AI Gateway/)
  assert.match(text, /\$95\.50/)
  assert.doesNotMatch(text, /¥95|5 小时额度|本周|本月/)
  assert.equal(renderer.hasTest('quota-card-reset-vercel-ai-gateway-balance'), false)
})

test('Poe points stay non-monetary and ClinePass windows render reset times', async () => {
  const now = Date.now()
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '2.0.8', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '2.0.8', latest: '2.0.8', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'quota') return { ok: true, value: { serverTime: now, providers: [
      { provider: 'poe', displayName: 'Poe', adapted: true, kind: 'poe', status: 'ok', windows: [{ id: 'points', kindKey: 'points', text: '1234.25 points', unit: 'points' }] },
      { provider: 'clinepass', displayName: 'ClinePass', adapted: true, kind: 'clinepass', status: 'ok', windows: [{ id: 'five-hour', percent: 25, resetsAt: new Date(now + 3600000).toISOString() }, { id: 'weekly', percent: 50 }, { id: 'monthly', percent: 75 }] },
    ] } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const text = renderer.text('settings.section')
  assert.match(text, /剩余积分/)
  assert.match(text, /1234\.25 points/)
  assert.doesNotMatch(text, /[¥$]1234/)
  assert.match(text, /25%/)
  assert.match(text, /50%/)
  assert.match(text, /75%/)
  assert.ok(renderer.hasTest('quota-card-reset-clinepass-five-hour'))
})

test('quota kind dropdown offers command-goat alongside every other built-in adapter', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '1.6.3', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '1.6.3', latest: '1.6.3', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers: [{ provider: 'command-goat', displayName: 'command-goat', adapted: false }] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const kinds = renderer.findByTestId('quota-add-kind').children.flat(Infinity).map((option) => option.props.value)
  assert.deepEqual(kinds, ['', 'opencode-go', 'zai-coding-cn', 'openrouter', 'kimi', 'siliconflow', 'deepseek', 'stepfun', 'stepfun-step-plan', 'xiaomi-token-plan-cn', 'cliproxy', 'command-goat', 'poe', 'clinepass', 'vercel-ai-gateway'])
  const labels = renderer.findByTestId('quota-add-kind').children.flat(Infinity).map((option) => option.children).flat(Infinity)
  assert.ok(labels.includes('Command Code 账号额度'), `kind dropdown labels missing command-goat: ${JSON.stringify(labels)}`)
  assert.ok(labels.includes('Vercel AI Gateway 余额'))
})

test('quota ring renders nothing when the modelDirectories service is absent', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') return { ok: true, value: { providers: [], serverTime: 0 } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  assert.equal(renderer.hasTest('quota-ring-trigger'), false)
})

test('quota card switch pauses in place and deletion requires confirmation', async () => {
  let adapted = true
  let enabled = true
  let rejectDelete = false
  const writes = []
  const refreshes = []
  const credentialWrites = []
  const renderer = createRenderer(async (_channel, endpoint, payload) => {
    if (endpoint === 'quota') return { ok: true, value: { providers: [{ provider: 'opencode-go', displayName: 'OpenCode', adapted, enabled, kind: 'opencode-go', windows: [{ id: 'weekly', kindKey: 'weekly', percent: 10 }], credentialHints: [{ name: 'OPENCODE_API_KEY', configured: false }] }] } }
    if (endpoint === 'quota-credential-set') { credentialWrites.push(payload); return { ok: true } }
    if (endpoint === 'quota-refresh') { refreshes.push(payload); return rpcError('quota-paused') }
    if (endpoint === 'quota-config') {
      writes.push(payload)
      if (payload.kind === null) {
        if (rejectDelete) return rpcError('conflict')
        adapted = false
      } else enabled = payload.enabled
      return { ok: true }
    }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    return rpcError('unknown-endpoint')
  })
  await renderer.load()
  renderer.findButton('额度查询').props.onClick()
  await settle(renderer)
  const click = async (id) => { await deepFindId(renderer, id).props.onClick(); await settle(renderer) }
  const checked = () => renderer.findByTestId('quota-enabled-opencode-go').props['aria-checked']
  assert.equal(renderer.findByTestId('quota-actions-opencode-go').props.style.border, 'none', 'the actions trigger is a borderless icon button')
  assert.equal(checked(), 'true')
  assert.equal(renderer.hasTest('quota-delete-opencode-go'), false)
  await click('quota-enabled-opencode-go')
  assert.equal(checked(), 'false')
  assert.equal(renderer.hasTest('quota-provider-card-opencode-go'), true)
  assert.equal(renderer.hasTest('quota-paused-opencode-go'), true)
  assert.equal(renderer.hasTest('quota-card-bar-opencode-go-weekly'), false)
  assert.equal(renderer.findByTestId('quota-refresh-opencode-go').props.disabled, true)
  await openQuotaCardConfig(renderer, 'opencode-go')
  assert.equal(renderer.hasTest('quota-kind-select-opencode-go'), true)
  await click('quota-cred-edit-opencode-go')
  renderer.findByTestId('quota-cred-input-value').props.onChange({ target: { value: 'fixture-key' } })
  await settle(renderer)
  await click('quota-cred-save')
  assert.equal(credentialWrites.length, 1)
  assert.deepEqual(refreshes, [], 'editing a paused card does not force an upstream refresh')
  await deepFindId(renderer, 'quota-actions-opencode-go').props.onClick()
  await settle(renderer)
  await deepFind(renderer, (node) => node.props?.['data-quota-config-close'] !== undefined).props.onClick()
  await settle(renderer)
  assert.throws(() => deepFind(renderer, (node) => node.props?.['data-quota-config-close'] !== undefined), /was not rendered/, 'closing from the header removes the config header')
  // 测试替身不派发 blur：菜单仍处于展开态，补一次触发器点击恢复收起态。
  await click('quota-actions-opencode-go')
  await click('quota-enabled-opencode-go')
  assert.equal(checked(), 'true')
  await click('quota-actions-opencode-go')
  await click('quota-delete-opencode-go')
  assert.match(deepText(renderer), /模型渠道、凭据和重置卡记录不会删除/)
  assert.equal(writes.length, 2)
  await click('quota-delete-cancel')
  assert.equal(writes.length, 2)
  await click('quota-actions-opencode-go')
  await click('quota-delete-opencode-go')
  rejectDelete = true
  await click('quota-delete-confirm')
  assert.match(deepText(renderer), /conflict/)
  assert.equal(renderer.hasTest('quota-provider-card-opencode-go'), true)
  rejectDelete = false
  await click('quota-delete-confirm')
  assert.deepEqual(writes, [{ provider: 'opencode-go', enabled: false }, { provider: 'opencode-go', enabled: true }, { provider: 'opencode-go', kind: null }, { provider: 'opencode-go', kind: null }])
  assert.equal(renderer.hasTest('quota-provider-card-opencode-go'), false)
  assert.equal(renderer.hasTest('quota-add-provider'), true)
})

test('remote quota card lists providers, saves kind via whitelist RPC, and persists the poll choice', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const configCalls = []
  const cardCalls = []
  let zaiAdapted = false
  let zaiKind = null
  let zaiAutoSource = false
  let opencodeAdapted = false
  let allowZaiConfig = false
  let zaiCards = []
  const buildQuotaResponse = () => ({
    ok: true,
    value: {
      serverTime: Date.now(),
      providers: [
        ...(opencodeAdapted ? [{
          provider: 'opencode-go', displayName: 'OpenCode Go', adapted: true, kind: 'opencode-go', refreshing: false, status: 'ok',
          windows: [{ id: 'rolling', percent: 3, resetsAt: new Date(Date.now() + 7530_000).toISOString() }],
          fetchedAt: Date.now(), usageUrl: 'https://opencode.ai/',
        }] : [{ provider: 'opencode-go', displayName: 'OpenCode Go', adapted: false }]),
        ...(zaiAdapted ? [{
          provider: 'zai-coding-cn', displayName: 'zai-coding-cn', adapted: true, kind: zaiKind === null ? 'zai-coding-cn' : zaiKind,
          ...(zaiAutoSource ? { kindSource: 'auto' } : {}), refreshing: false, status: 'ok',
          windows: [{ id: 'rolling', percent: 3, resetsAt: new Date(Date.now() + 7530_000).toISOString() }],
          fetchedAt: Date.now(),
          ...(zaiCards.length > 0 ? { resetCards: zaiCards.map((card) => ({ provider: 'zai-coding-cn', ...card })) } : {}),
        }] : [{ provider: 'zai-coding-cn', displayName: 'zai-coding-cn', adapted: false }]),
        { provider: 'openrouter', displayName: 'openrouter', adapted: true, kind: 'opencode-go', kindSource: 'auto', refreshing: false, status: 'ok', windows: [{ id: 'weekly', percent: 14 }], fetchedAt: Date.now(), resetCards: [{ id: 'or-1', provider: 'openrouter', label: '周额度重置卡', expiresAt: '2099-06-01' }], usageUrl: 'https://opencode.ai/' },
      ],
    },
  })
  let quotaResponse = buildQuotaResponse()
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') return quotaResponse
    if (endpoint === 'quota-reset-card') {
      cardCalls.push(payload)
      if (payload.remove === true) zaiCards = zaiCards.filter((card) => card.id !== payload.id)
      else zaiCards = [...zaiCards, { id: `rc-${zaiCards.length + 1}`, ...(payload.expiresAt !== undefined ? { expiresAt: payload.expiresAt } : {}), ...(payload.label !== undefined ? { label: payload.label } : {}) }]
      quotaResponse = buildQuotaResponse()
      return { ok: true }
    }
    if (endpoint === 'quota-config') {
      configCalls.push(payload)
      if (payload.provider === 'zai-coding-cn') {
        // 仅在测试显式放行后接受（用于驱动「未知供应商」负路径断言）。
        if (!allowZaiConfig) return { ok: false, error: 'unknown-provider' }
      } else if (payload.provider !== 'opencode-go') {
        return { ok: false, error: 'unknown-provider' }
      }
      // 三种写法对齐宿主语义：clear 回退自动（fake 里保持适配、来源变 auto）；kind:null 显式停用；其余指定 kind。
      if (payload.provider === 'zai-coding-cn') {
        if (payload.clear === true) {
          zaiAdapted = true
          zaiAutoSource = true
        } else if (payload.kind === null) {
          zaiAdapted = false
          zaiAutoSource = false
        } else {
          zaiAdapted = true
          zaiAutoSource = false
          zaiKind = payload.kind
        }
      } else if (payload.provider === 'opencode-go') {
        opencodeAdapted = !(payload.clear === true || payload.kind === null)
      }
      quotaResponse = buildQuotaResponse()
      return { ok: true }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const text = renderer.text('settings.section')
  assert.match(text, /额度查询/)
  // 卡片分区：只有已适配的 openrouter 成卡；未适配供应商不渲染灰行，只进底部「手动适配」候选。
  assert.ok(renderer.hasTest('quota-provider-card-openrouter'))
  assert.equal(renderer.hasTest('quota-provider-card-zai-coding-cn'), false)
  assert.equal(renderer.hasTest('quota-provider-card-opencode-go'), false)
  // 手动适配行：供应商候选 = 未适配集合，类型下拉 = 全部内置 kind（zai 带本地化标签）。
  const candidateValues = renderer.findByTestId('quota-add-provider').children.flat(Infinity).map((option) => option.props.value)
  assert.deepEqual(candidateValues, ['', 'opencode-go', 'zai-coding-cn'])
  const addKindValues = renderer.findByTestId('quota-add-kind').children.flat(Infinity).map((option) => option.props.value)
  assert.deepEqual(addKindValues, ['', 'opencode-go', 'zai-coding-cn', 'openrouter', 'kimi', 'siliconflow', 'deepseek', 'stepfun', 'stepfun-step-plan', 'xiaomi-token-plan-cn', 'cliproxy', 'command-goat', 'poe', 'clinepass', 'vercel-ai-gateway'])
  assert.match(text, /智谱 GLM Coding Plan/)
  assert.equal(renderer.findByTestId('quota-add-submit').props.disabled, true)
  // 「配置」未展开时重置卡行不挂「移除」钮；展开后才出现（平时不出现破坏性按钮）。
  assert.equal(renderer.hasTest('quota-remove-openrouter-or-1'), false)
  // v0.39：类型切换在折叠的「配置」区，先展开 openrouter 卡。
  await openQuotaCardConfig(renderer, 'openrouter')
  await renderer.flush()
  assert.ok(renderer.hasTest('quota-remove-openrouter-or-1'), 'expanding 配置 reveals the per-card remove button')
  // 已适配卡片脚部下拉预选当前 kind。
  assert.equal(renderer.findByTestId('quota-kind-select-openrouter').props.value, 'opencode-go')
  // 已适配行展示窗口与更新时间；每个窗口带独立进度条（无「已用」头条）。
  assert.match(text, /本周.*14%/)
  // 自动推断的行带「自动识别」标签。
  assert.match(text, /自动识别/)
  assert.ok(renderer.hasTest('quota-auto-tag-openrouter'))
  assert.equal(renderer.findByTestId('quota-card-bar-openrouter-weekly').children[0].props.style.width, '14%')
  assert.equal(renderer.hasTest('quota-card-reset-openrouter-weekly'), false) // fixture 无 resetsAt → 不显示重置行
  // 手录重置卡行（v0.20 免次数）：行首卡片 SVG + 标题/到期两段。
  const cardLine = renderer.findByTestId('quota-reset-card-openrouter-or-1')
  assert.equal(cardLine.children[0].type, 'svg', 'each reset card row starts with the card icon')
  assert.equal(cardLine.children[0].props['aria-hidden'], true)
  // 重置卡区域的可辨识度：图标染绿（类别锚点），文字保持中性可读，不再两者同色。
  assert.equal(cardLine.children[0].props.stroke, 'var(--dsw-alias-state-success-primary)')
  assert.equal(cardLine.props.style.color, 'var(--dsw-alias-label-secondary)')
  assert.equal(String(cardLine.children[1].children[0].children), '重置卡 · 周额度重置卡')
  assert.equal(String(cardLine.children[1].children[1].children), '2099-06-01 到期')

  // 手动适配行选 opencode-go → quota-config 双白名单校验后保存并刷新成卡。
  renderer.findByTestId('quota-add-provider').props.onChange({ target: { value: 'opencode-go' } })
  await renderer.flush()
  renderer.findByTestId('quota-add-kind').props.onChange({ target: { value: 'opencode-go' } })
  await renderer.flush()
  assert.equal(renderer.findByTestId('quota-add-submit').props.disabled, false)
  renderer.findByTestId('quota-add-submit').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(configCalls, [{ provider: 'opencode-go', kind: 'opencode-go' }])
  assert.ok(renderer.hasTest('quota-provider-card-opencode-go'))
  // 官网用量页链接（用户点名）：opencode-go 标题即外链。
  assert.equal(renderer.findByTestId('quota-usage-link-opencode-go').props.href, 'https://opencode.ai/')
  assert.ok(renderer.hasTest('quota-add-adapt')) // zai 仍未适配，手动适配行保留
  const restCandidates = renderer.findByTestId('quota-add-provider').children.flat(Infinity).map((option) => option.props.value)
  assert.deepEqual(restCandidates, ['', 'zai-coding-cn']) // 已适配的 opencode-go 从候选中移除
  assert.match(renderer.text('settings.section'), /滚动 5 小时.*3%/)
  // 卡片窗口行同样三段式：进度条 + 重置时间单独一行。
  assert.equal(renderer.findByTestId('quota-card-bar-opencode-go-rolling').children[0].props.style.width, '3%')
  assert.equal(String(renderer.findByTestId('quota-card-reset-opencode-go-rolling').children[0]), '2 小时 5 分钟后重置')

  // 拒绝分支透出稳定错误文案（zai 未放行时经手动适配行提交）。
  renderer.findByTestId('quota-add-provider').props.onChange({ target: { value: 'zai-coding-cn' } })
  await renderer.flush()
  renderer.findByTestId('quota-add-kind').props.onChange({ target: { value: 'opencode-go' } })
  await renderer.flush()
  renderer.findByTestId('quota-add-submit').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /未知供应商/)
  assert.ok(renderer.hasTest('quota-add-adapt')) // 失败后 zai 仍是候选

  // 自动查询已整块移除：卡片顶部不再有轮询档位下拉，也不写旧 localStorage 键。
  assert.equal(renderer.hasTest('quota-poll-select'), false)
  assert.equal(localStorage.getItem('dsh-service-quota-poll'), null)
  assert.equal(renderer.pendingTimerDelays().some((delay) => delay === 60000 || delay === 120000 || delay === 300000), false)

  // 「额度查询」是独立标签：切回「模型统计」不再出现额度卡。
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('remote-quota-card'), false)
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()

  // 左列入口开关：默认关；开启注册 settings.section 条目（order 498），再关即注销。
  assert.equal(renderer.hasTest('quota-nav-switch'), false)
  const quotaCard = renderer.findByTestId('remote-quota-card')
  assert.doesNotMatch(nodeText(quotaCard), /额度查询/, 'embedded remote-quota-card must not duplicate the page title')
  await openSettingsShortcuts(renderer)
  const navSwitch = renderer.findByTestId('quota-nav-switch')
  assert.equal(navSwitch.props['aria-checked'], 'false')
  assert.equal(navSwitch.props['aria-label'], '设置页左列显示「额度查询」入口')
  assert.equal(subtreeHas(renderer.findByTestId('settings-shortcuts'), 'quota-nav-switch'), true)
  assert.equal(renderer.registrations()['settings.section'].some((entry) => entry.id === 'dsh-service-quota'), false)
  navSwitch.props.onClick()
  await renderer.flush()
  assert.equal(localStorage.getItem('dsh-service-shortcut-quota'), 'true')
  assert.equal(renderer.findByTestId('quota-nav-switch').props['aria-checked'], 'true')
  const navEntry = renderer.registrations()['settings.section'].find((entry) => entry.id === 'dsh-service-quota')
  assert.ok(navEntry)
  assert.equal(navEntry.order, 498)
  // 重渲染后旧节点闭包失效：二次关闭前重新取当前 switch 节点。
  renderer.findByTestId('quota-nav-switch').props.onClick()
  await renderer.flush()
  assert.equal(renderer.registrations()['settings.section'].some((entry) => entry.id === 'dsh-service-quota'), false)

  // 添加入口仅支持智谱与 CLIProxyAPI；其他渠道菜单没有此入口。
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  renderer.findByTestId('quota-actions-opencode-go').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-reset-menu-opencode-go'), false)

  // 放行后经手动适配行选择 zai-coding-cn：出现「添加重置卡」入口（完整文字独占一行）。
  allowZaiConfig = true
  renderer.findByTestId('quota-add-provider').props.onChange({ target: { value: 'zai-coding-cn' } })
  await renderer.flush()
  renderer.findByTestId('quota-add-kind').props.onChange({ target: { value: 'zai-coding-cn' } })
  await renderer.flush()
  renderer.findByTestId('quota-add-submit').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.ok(renderer.hasTest('quota-provider-card-zai-coding-cn'))
  const openReset = async () => {
    renderer.findByTestId('quota-actions-zai-coding-cn').props.onClick()
    await settle(renderer)
    const trigger = renderer.findByTestId('quota-reset-menu-zai-coding-cn')
    assert.match(String(trigger.children[0]), /添加重置卡/)
    trigger.props.onClick()
    await settle(renderer)
  }
  const field = (name) => deepFindId(renderer, `quota-reset-input-${name}`)
  const submit = () => deepFindId(renderer, 'quota-reset-dialog').props.onSubmit({ preventDefault() {} })
  assert.deepEqual(cardCalls, [])

  await openReset()
  assert.doesNotThrow(() => deepFindId(renderer, 'quota-reset-channel'))
  assert.equal(field('date').props.type, 'date')
  assert.equal(field('time').props.value, '')
  assert.equal(field('name').props.value, '')
  field('date').props.onChange({ target: { value: '2099-06-30' } })
  field('time').props.onChange({ target: { value: '08:00' } })
  field('name').props.onChange({ target: { value: '周额度重置卡' } })
  await settle(renderer)
  submit()
  await settle(renderer)
  assert.deepEqual(cardCalls, [{ provider: 'zai-coding-cn', expiresAt: '2099-06-30T08:00:00.000Z', label: '周额度重置卡', timezoneOffsetMinutes: 0, timeZone: 'UTC' }])
  assert.throws(() => deepFindId(renderer, 'quota-reset-dialog'))
  assert.ok(renderer.hasTest('quota-reset-card-zai-coding-cn-rc-1'))

  // 第二条只填到期日期；重新打开不会沿用上次的名称或时刻。
  await openReset()
  assert.equal(field('time').props.value, '')
  assert.equal(field('name').props.value, '')
  field('date').props.onChange({ target: { value: '2099-01-01' } })
  await settle(renderer)
  submit()
  await settle(renderer)
  assert.deepEqual(cardCalls[1], { provider: 'zai-coding-cn', expiresAt: '2099-01-01', timezoneOffsetMinutes: 0, timeZone: 'UTC' })
  assert.ok(renderer.hasTest('quota-reset-card-zai-coding-cn-rc-1'))
  assert.ok(renderer.hasTest('quota-reset-card-zai-coding-cn-rc-2'))
  const secondLineTexts = renderer.findByTestId('quota-reset-card-zai-coding-cn-rc-1').children.filter((child) => child != null)
  assert.equal(secondLineTexts[0].type, 'svg')
  assert.equal(String(secondLineTexts[1].children[0].children), '重置卡 · 周额度重置卡')
  assert.equal(String(secondLineTexts[1].children[1].children), '2099-06-30 08:00 到期')

  // 取消关闭表单。
  await openReset()
  deepFindId(renderer, 'quota-reset-cancel').props.onClick()
  await settle(renderer)
  assert.throws(() => deepFindId(renderer, 'quota-reset-dialog'))

  // 逐条移除：按宿主下发 id 只删那一条。
  await openQuotaCardConfig(renderer, 'zai-coding-cn')
  renderer.findByTestId('quota-remove-zai-coding-cn-rc-1').props.onClick()
  await renderer.flush()
  assert.deepEqual(cardCalls[2], { provider: 'zai-coding-cn', remove: true, id: 'rc-1', timezoneOffsetMinutes: 0, timeZone: 'UTC' })
  assert.equal(renderer.hasTest('quota-reset-card-zai-coding-cn-rc-1'), false)
  assert.ok(renderer.hasTest('quota-reset-card-zai-coding-cn-rc-2'))

  // 卡片脚部「跟随自动识别」：发 clear:true，卡片保留且自动识别标签点亮。
  renderer.findByTestId('quota-kind-select-zai-coding-cn').props.onChange({ target: { value: '__auto__' } })
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(configCalls[configCalls.length - 1], { provider: 'zai-coding-cn', clear: true })
  assert.ok(renderer.hasTest('quota-provider-card-zai-coding-cn'))
  assert.ok(renderer.hasTest('quota-auto-tag-zai-coding-cn'))

  // 删除：二次确认后发 kind:null，卡片消失并回到手动适配候选。
  renderer.findByTestId('quota-actions-zai-coding-cn').props.onClick()
  await settle(renderer)
  renderer.findByTestId('quota-delete-zai-coding-cn').props.onClick()
  await settle(renderer)
  await deepFindId(renderer, 'quota-delete-confirm').props.onClick()
  await settle(renderer)
  assert.deepEqual(configCalls[configCalls.length - 1], { provider: 'zai-coding-cn', kind: null })
  assert.equal(renderer.hasTest('quota-provider-card-zai-coding-cn'), false)
  const backCandidates = renderer.findByTestId('quota-add-provider').children.flat(Infinity).map((option) => option.props.value)
  assert.ok(backCandidates.includes('zai-coding-cn'))
})

test('overview grid tier follows measured width and no container query wraps fixed tooltips', async () => {
  // 概览的 RSS / 存储 / Git 提示框按视口坐标 fixed 定位：其任何祖先声明 container-type
  // 都会改变包含块。宽窄档位只能由实测宽度驱动，并且随节点重建重新测量。
  const [applySource, primitiveSource] = await Promise.all([
    readFile(new URL('../src/client/apply.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/client/visual-primitives.js', import.meta.url), 'utf8'),
  ])
  assert.doesNotMatch(applySource, /overview-widgets-container"\]\{[^}]*container/)
  assert.doesNotMatch(applySource, /@container dshsvc-overview\b/)
  assert.match(primitiveSource, /observer\.current\.disconnect\(\)/)
  // 版本卡在所有断点均独占整行。
  assert.doesNotMatch(applySource, /\.dshsvc-overview-cell\[data-widget="version"\][^'{]*\{grid-column:1\/-1\}/)
  assert.match(applySource, /\[data-tier="wide"\] \.dshsvc-overview-grid\{grid-template-columns:repeat\(6,minmax\(0,1fr\)\)\}/)
  for (const [width, tier] of [[390, 'compact'], [723, 'stack'], [724, 'dual'], [1093, 'dual'], [1094, 'wide']]) {
    const renderer = createRenderer(async (channel, endpoint) => endpoint === 'version'
      ? { ok: true, value: { current: '0.3.0', instanceId: 'tier' } } : { ok: false }, {
      wireRefs: true,
      refElement: (node) => node.props?.['data-testid'] === 'overview-widgets-container'
        ? { getBoundingClientRect: () => ({ width }) } : {},
    })
    await renderer.load()
    await settle(renderer)
    assert.equal(renderer.findByTestId('overview-widgets-container').props['data-tier'], tier)
    const versionCell = renderer.findNode((node) => node.props?.['data-widget'] === 'version').node
    assert.equal(versionCell.props['data-span'], 'full')
    assert.equal(versionCell.props['data-span-pref'], '3')
    renderer.findByTestId('overview-customize-toggle').props.onClick()
    await renderer.flush()
    // 排序与宽度入口在卡片顶栏：自定义模式下每张卡片带手柄、1/2 格切换、前后移动与隐藏按钮。
    assert.equal(renderer.findByTestId('overview-widgets-container').props['data-arrange'], 'true')
    assert.equal(renderer.hasTest('overview-widget-up-status'), false)
    assert.match(renderer.findByTestId('overview-card-grip-status').props['aria-label'], /^拖动排序：状态总览与提醒$/)
    assert.equal(renderer.hasTest('overview-card-span-2-runtime'), width >= 724)
    assert.equal(renderer.hasTest('overview-card-span-3-runtime'), width >= 1094)
    const cell = id => renderer.findNode(node => node.props?.['data-widget'] === id).node.props
    assert.equal(cell('status')['data-span-pref'], '3')
    for (const id of ['status', 'version']) {
      assert.equal(cell(id)['data-span'], 'full')
      assert.equal(renderer.hasTest(`overview-card-span-${id}`), false)
      assert.equal(renderer.hasTest(`overview-card-move-next-${id}`), true)
    }
    if (tier === 'wide') {
      assert.equal(cell('runtime')['data-span'], 'full')
      assert.equal(cell('usage')['data-span'], 'two-thirds')
      assert.equal(cell('storage')['data-span'], 'third')
      assert.equal(cell('usageTrend')['data-span'], 'two-thirds')
      assert.equal(cell('actions')['data-span'], 'third')
      renderer.findByTestId('overview-card-span-1-runtime').props.onClick()
      await renderer.flush()
      renderer.findByTestId('overview-card-span-3-runtime').props.onClick()
      await renderer.flush()
      assert.equal(cell('runtime')['data-span'], 'full')
      assert.equal(cell('version')['data-span'], 'full')
      assert.equal(cell('version')['data-span-auto'], undefined)
      assert.equal(JSON.parse(localStorage.getItem('dsh-service-overview-widgets')).spans.runtime, 3)
      renderer.findByTestId('overview-card-span-2-runtime').props.onClick()
      await renderer.flush()
      assert.equal(cell('runtime')['data-span'], 'two-thirds')
      renderer.findByTestId('overview-card-span-3-runtime').props.onClick()
      await renderer.flush()
      renderer.findByTestId('overview-customize-done').props.onClick()
      await renderer.flush()
      assert.equal(cell('version')['data-span'], 'full')
      assert.equal(cell('version')['data-span-pref'], '3')
    }
    renderer.disposeFactory()
  }
})

test('sidebar main panel: width defaults to 1320, persists per browser and resets', async () => {
  const key = 'dsh-service-panel-width'
  async function mount(saved) {
    const renderer = createRenderer(mainPanelRpc, {
      realisticInjection: true, mountOnly: ['main'], services: { layout: mainPanelLayout().layout },
      slotSpecs: { 'sidebar.panellist': MAIN_PANEL_SLOT_SPEC },
    })
    if (saved != null) localStorage.setItem(key, saved)
    await renderer.load(); await settle(renderer)
    const props = id => renderer.findByTestId(id).props
    const width = () => props('dsh-service-main-panel').style['--dshsvc-panel-max-width']
    props('panel-width-toggle').onClick(); await renderer.flush()
    return { renderer, props, width }
  }
  const a = await mount('99999')
  assert.equal(a.width(), '1320px')
  assert.equal(a.props('panel-width-reset').disabled, true)
  for (const [input, expected] of [['960', '960px'], ['2560', '2560px'], ['1543', '1543px'], ['bad', '1543px']]) {
    a.props('panel-width-slider').onChange({ target: { value: input } }); await a.renderer.flush()
    assert.equal(a.width(), expected)
  }
  const saved = localStorage.getItem(key)
  assert.equal(saved, '1543')
  a.renderer.disposeFactory()
  const b = await mount(saved)
  assert.equal(b.width(), '1543px')
  b.props('panel-width-reset').onClick(); await b.renderer.flush()
  assert.equal(b.width(), '1320px')
  assert.equal(localStorage.getItem(key), null)
  b.props('panel-width-toggle').onClick(); await b.renderer.flush()
  assert.equal(b.renderer.hasTest('panel-width-slider'), false)
  b.renderer.disposeFactory()
})

test('sidebar main panel: brand row switches the effective DSH theme and follows external changes without writing back', async () => {
  let snapshot = { preference: 'system', active: { colorScheme: 'dark' } }
  const writes = []
  const theme = {
    getTheme: () => snapshot,
    setTheme(id) {
      writes.push(id)
      snapshot = { preference: id, active: { colorScheme: id } }
      renderer.emitThemeChange(snapshot)
    },
  }
  const renderer = createRenderer(mainPanelRpc, {
    realisticInjection: true, mountOnly: ['main'],
    services: { theme, layout: mainPanelLayout().layout },
    slotSpecs: { 'sidebar.panellist': MAIN_PANEL_SLOT_SPEC },
  })
  await renderer.load()
  await renderer.setFeature('sidebarPanel', true)
  await settle(renderer)
  const brand = renderer.findNode(node => node.props?.className === 'dshsvc-brand-row').node
  assert.equal(brand.children.flat().at(-1).props['data-testid'], 'overview-theme-toggle')
  const button = () => renderer.findByTestId('overview-theme-toggle').props
  const initial = button()['aria-label']
  assert.match(initial, /浅色|light/)
  button().onClick()
  await renderer.flush()
  assert.match(button().title, /深色|dark/)
  button().onClick()
  await renderer.flush()
  assert.equal(button().title, initial)
  snapshot = { preference: 'system', active: { colorScheme: 'light' } }
  renderer.emitThemeChange(snapshot)
  await renderer.flush()
  assert.match(button()['aria-label'], /深色|dark/)
  assert.deepEqual(writes, ['light', 'dark'])
  renderer.disposeFactory()
})

test('main panel hides theme toggle cleanly when host theme shape is incompatible or throws', async () => {
  for (const theme of [
    { getTheme: () => ({}), setTheme() {} },
    { getTheme: () => { throw new Error('legacy-theme') }, setTheme() {} },
    { getTheme: () => ({ active: { colorScheme: 'dark' } }) },
  ]) {
    const renderer = createRenderer(mainPanelRpc, {
      realisticInjection: true, mountOnly: ['main'],
      services: { theme, layout: mainPanelLayout().layout },
      slotSpecs: { 'sidebar.panellist': MAIN_PANEL_SLOT_SPEC },
    })
    await renderer.load()
    await renderer.setFeature('sidebarPanel', true)
    await settle(renderer)
    assert.equal(renderer.hasTest('overview-theme-toggle'), false)
    renderer.disposeFactory()
  }
})

test('moving an overview card by keyboard keeps focus on its handle and leaves other keys alone', async () => {
  // 卡片节点随顺序重排会被移出再插回，焦点可能丢失：按 ↑↓←→ 移动后把手柄焦点带到新位置。
  const focused = []
  const renderer = createRenderer(async (channel, endpoint) => endpoint === 'version'
    ? { ok: true, value: { current: '0.3.0', instanceId: 'focus' } } : { ok: false }, {
    wireRefs: true,
    refElement: (node) => node.props?.['data-testid'] === 'overview-card-grip-runtime' ? { focus: () => { focused.push('runtime') } } : {},
  })
  await renderer.load()
  await settle(renderer)
  renderer.findByTestId('overview-customize-toggle').props.onClick()
  await renderer.flush()
  const order = () => JSON.parse(localStorage.getItem('dsh-service-overview-widgets'))?.order.slice(0, 3)
  assert.equal(order(), undefined, 'opening customize alone persists nothing')
  renderer.findByTestId('overview-card-grip-runtime').props.onKeyDown({ key: 'ArrowUp', preventDefault() {} })
  await renderer.flush()
  assert.deepEqual(order(), ['status', 'runtime', 'version'])
  assert.deepEqual(focused, ['runtime'])
  // 左右方向键同样生效（适配双栏网格直觉），且保持回焦。
  renderer.findByTestId('overview-card-grip-runtime').props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
  await renderer.flush()
  assert.deepEqual(order(), ['status', 'version', 'runtime'])
  renderer.findByTestId('overview-card-grip-runtime').props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} })
  await renderer.flush()
  assert.deepEqual(order(), ['status', 'runtime', 'version'])
  assert.deepEqual(focused, ['runtime', 'runtime', 'runtime'])
  // 其他按键不干预：手柄仍是普通按钮，Enter/空格的默认行为不受影响。
  renderer.findByTestId('overview-card-grip-runtime').props.onKeyDown({ key: 'Enter', preventDefault() { throw new Error('Enter must not be intercepted') } })
  await renderer.flush()
  assert.deepEqual(order(), ['status', 'runtime', 'version'])
  assert.deepEqual(focused, ['runtime', 'runtime', 'runtime'])
  const versionGrip = renderer.findByTestId('overview-card-grip-version')
  const after = renderer.findAllByTestIdPrefix('overview-card-grip-').map(node => node.props['data-testid'].slice('overview-card-grip-'.length))
  assert.ok(after.length > 3)
  versionGrip.props.onKeyDown({ key: 'ArrowDown', preventDefault() {} })
  await renderer.flush()
  const visible = JSON.parse(localStorage.getItem('dsh-service-overview-widgets')).order.filter(id => after.includes(id))
  assert.deepEqual(visible.slice(2, 4), [after[3], 'version'], 'skip hidden and absent cards')
  renderer.disposeFactory()
})

test('overview always shows status and version without hide controls even for previously hidden cards', async () => {
  const layout = { ...LEGACY_OVERVIEW_LAYOUT, enabled: { status: false, version: false, runtime: true } }
  const renderer = createRenderer(async () => ({ ok: false }), {
    initialStorage: { 'dsh-service-overview-widgets': JSON.stringify(layout) },
  })
  await renderer.load()
  await settle(renderer)
  for (const id of ['status', 'version']) assert.ok(renderer.findNode(node => node.props?.['data-widget'] === id))
  renderer.findByTestId('overview-customize-toggle').props.onClick()
  await renderer.flush()
  for (const id of ['status', 'version']) {
    assert.equal(renderer.hasTest(`overview-widget-toggle-${id}`), false)
    assert.equal(renderer.hasTest(`overview-card-hide-${id}`), false)
    assert.equal(renderer.hasTest(`overview-card-grip-${id}`), true)
  }
  renderer.findByTestId('overview-card-hide-runtime').props.onClick()
  await renderer.flush()
  const { enabled } = JSON.parse(localStorage.getItem('dsh-service-overview-widgets'))
  assert.equal(enabled.status, true)
  assert.equal(enabled.version, true)
  assert.equal(enabled.runtime, false)
  renderer.disposeFactory()
})

test('overview cards support 1/2-column width toggle, auto-fill when unpaired, bar controls, placeholder cards, and live drag preview with Escape cancel', async () => {
  const savedWrites = []
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0', instanceId: 'span-test' } }
    if (endpoint === 'config-set' && payload?.section === 'overviewWidgets') {
      savedWrites.push(payload.value)
      return { ok: true, value: payload.value }
    }
    return { ok: false }
  }, {
    wireRefs: true,
    initialStorage: legacyOverviewStorage(),
    refElement: (node) => node.props?.['data-testid'] === 'overview-widgets-container'
      ? { getBoundingClientRect: () => ({ width: 1000 }) } : {},
  })
  await renderer.load()
  await settle(renderer)
  const cellOf = (id) => renderer.findNode((node) => node.props?.['data-widget'] === id)?.node

  // 1. 非编辑态下无报错的 errors 卡自动隐藏；开启编辑态后显示占位卡，可调序与宽度。
  assert.equal(cellOf('errors'), undefined, 'empty errors card is auto-hidden outside customize mode')
  renderer.findByTestId('overview-customize-toggle').props.onClick()
  await renderer.flush()
  assert.equal(cellOf('errors')?.props['data-placeholder'], 'true')
  assert.equal(renderer.hasTest('overview-widget-placeholder-errors'), true)

  // 2. 旧配置的两张必显卡回归默认宽度，其他卡片仍可切换。
  assert.equal(cellOf('status').props['data-span-pref'], '3')
  renderer.findByTestId('overview-card-span-2-runtime').props.onClick()
  await renderer.flush()
  renderer.findByTestId('overview-card-span-1-runtime').props.onClick()
  await renderer.flush()
  assert.equal(cellOf('version').props['data-span-pref'], '3')
  assert.equal(cellOf('version').props['data-span'], 'full')
  assert.equal(cellOf('runtime').props['data-span'], 'half')
  assert.equal(JSON.parse(localStorage.getItem('dsh-service-overview-widgets')).spans.version, 3)
  assert.equal(JSON.parse(localStorage.getItem('dsh-service-overview-widgets')).spans.runtime, 1)
  assert.deepEqual(savedWrites, [])

  // 3. 编辑时落单的 1 格卡仍为半宽，退出编辑后才补满。
  renderer.findByTestId('overview-card-span-2-runtime').props.onClick()
  await renderer.flush()
  assert.equal(cellOf('runtime').props['data-span-pref'], '2')
  assert.equal(cellOf('runtime').props['data-span'], 'full')
  renderer.findByTestId('overview-card-span-2-actions').props.onClick()
  await renderer.flush()
  assert.equal(cellOf('quota').props['data-span'], 'half')
  assert.equal(cellOf('quota').props['data-span-auto'], undefined)
  renderer.findByTestId('overview-customize-done').props.onClick()
  await renderer.flush()
  assert.equal(cellOf('version').props['data-span'], 'full')
  assert.equal(cellOf('version').props['data-span-auto'], undefined)
  assert.equal(cellOf('quota').props['data-span-auto'], 'true')
  renderer.findByTestId('overview-customize-toggle').props.onClick()
  await renderer.flush()

  // 4. 顶栏快捷前移/后移与快捷隐藏按钮：首卡前移禁用，点击后移/隐藏即时生效。
  assert.equal(renderer.findByTestId('overview-card-move-prev-status').props.disabled, true)
  renderer.findByTestId('overview-card-move-next-status').props.onClick()
  await renderer.flush()
  assert.deepEqual(JSON.parse(localStorage.getItem('dsh-service-overview-widgets')).order.slice(0, 2), ['version', 'status'])
  renderer.findByTestId('overview-card-hide-errors').props.onClick()
  await renderer.flush()
  assert.equal(cellOf('errors'), undefined)
  assert.equal(renderer.findByTestId('overview-widget-toggle-errors').props['aria-checked'], false)

  // 5. 整块卡片拖拽实时预览重排 + 取消还原（点击内部按钮/链接不触发拖拽；非编辑态整卡无拖拽监听）。
  const gridCells = () => renderer.findAllByTestIdPrefix('overview-card-bar-').map((node) => node.props['data-testid'].slice('overview-card-bar-'.length))
  const beforeDrag = gridCells()
  const GRID = '.dshsvc-overview-grid'
  const grid = {
    children: beforeDrag.map((id, i) => ({ dataset: { widget: id }, getBoundingClientRect: () => ({ top: i * 60, bottom: i * 60 + 54, left: 0, right: 300 }) })),
    getBoundingClientRect: () => ({ top: 0, bottom: beforeDrag.length * 60, left: 0, right: 300 }),
  }
  const cardSurfaceProps = (id) => cellOf(id).props
  const gridProps = () => renderer.findNode(n => n.props?.className === 'dshsvc-overview-grid').node.props
  let captured
  const released = []
  grid.setPointerCapture = pid => { captured = pid }
  grid.releasePointerCapture = pid => { released.push(pid) }
  // 缺少网格祖先时静默忽略，不抛错也不启动拖拽
  cardSurfaceProps('version').onPointerDown({
    button: 0, pointerId: 10, clientX: 20, clientY: 20,
    target: { closest: () => null },
    currentTarget: { closest: () => null },
    preventDefault() {},
  })
  assert.equal(captured, undefined)
  // 点卡片内部按钮或链接不启动拖拽
  cardSurfaceProps('version').onPointerDown({
    button: 0, pointerId: 11, clientX: 20, clientY: 20,
    target: { closest: (sel) => (sel.includes('button') ? {} : null) },
    currentTarget: { closest: () => grid, setPointerCapture() { throw new Error('button press must not start drag') } },
    preventDefault() {},
  })
  // 按住整张卡片空白区域拖到下一张卡片：尚未松手即实时预览重排，但尚未写入存储
  const beforePreview = localStorage.getItem('dsh-service-overview-widgets')
  const dragEvt = {
    button: 0, pointerId: 12, clientX: 80, clientY: 20,
    target: { closest: () => null },
    currentTarget: { closest: (sel) => (sel === GRID ? grid : null), setPointerCapture() {} },
    preventDefault() {},
  }
  cardSurfaceProps('version').onPointerDown(dragEvt)
  assert.equal(captured, 12)
  await renderer.flush()
  dragEvt.clientY = 80
  gridProps().onPointerMove({ ...dragEvt, currentTarget: grid })
  await renderer.flush()
  assert.deepEqual(gridCells().slice(0, 2), ['status', 'version'], 'dragging previews reordered grid before pointerup')
  assert.equal(localStorage.getItem('dsh-service-overview-widgets'), beforePreview)
  // 取消拖动还原预览顺序、释放捕获且不持久化
  gridProps().onPointerCancel({ ...dragEvt, currentTarget: grid })
  await renderer.flush()
  assert.deepEqual(gridCells().slice(0, 2), ['version', 'status'], 'cancelled drag restores original visual order')
  assert.equal(localStorage.getItem('dsh-service-overview-widgets'), beforePreview)
  assert.deepEqual(released, [12])

  // 按 Escape 取消拖拽同样还原顺序并释放网格指针捕获
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window')
  const prevWindow = globalThis.window
  const listeners = new Map()
  const escWindow = {
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type) },
  }
  globalThis.window = escWindow
  try {
    const escEvt = { ...dragEvt, pointerId: 14, clientY: 20 }
    cardSurfaceProps('version').onPointerDown(escEvt)
    await renderer.flush()
    gridProps().onPointerMove({ ...escEvt, currentTarget: grid, clientY: 80 })
    await renderer.flush()
    assert.deepEqual(gridCells().slice(0, 2), ['status', 'version'])
    listeners.get('keydown')?.({ key: 'Escape', preventDefault() {} })
    await renderer.flush()
    assert.deepEqual(gridCells().slice(0, 2), ['version', 'status'])
    assert.deepEqual(released, [12, 14])
  } finally {
    if (hadWindow) globalThis.window = prevWindow
    else delete globalThis.window
  }

  // 向上拖时，实时重排会移走鼠标下原有的卡片；松开仍应提交起拖卡片。
  const mouse = { ...dragEvt, pointerId: 13, pointerType: 'mouse', clientY: 80 }
  cardSurfaceProps('status').onPointerDown(mouse)
  assert.equal(captured, 13, 'the stable grid owns capture, not the reordered card')
  mouse.currentTarget = grid
  mouse.clientY = 20
  gridProps().onPointerMove(mouse)
  await renderer.flush()
  assert.deepEqual(gridCells().slice(0, 2), ['status', 'version'])
  gridProps().onLostPointerCapture(mouse) // 子节点冒泡，不是网格失去捕获
  await renderer.flush()
  assert.equal(cellOf('status').props['data-dragging'], 'true')
  assert.equal(renderer.findByTestId('overview-shortcut-providers').props.disabled, true)
  assert.equal(renderer.findByTestId('overview-shortcut-providers').props.onClick, undefined)
  gridProps().onPointerUp({ ...mouse, target: grid })
  await renderer.flush()
  assert.deepEqual(gridCells().slice(0, 2), ['status', 'version'], 'mouse drop keeps the dragged card in its new slot')
  assert.deepEqual(JSON.parse(localStorage.getItem('dsh-service-overview-widgets')).order.slice(0, 2), ['status', 'version'])
  assert.deepEqual(savedWrites, [])

  // 退出编辑态后自动隐藏占位卡，且卡片不再挂拖拽监听
  renderer.findByTestId('overview-widget-toggle-errors').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-widget-placeholder-errors'), true)
  renderer.findByTestId('overview-customize-done').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-widget-placeholder-errors'), false)
  assert.equal(cellOf('version').props.onPointerDown, undefined)
  renderer.disposeFactory()
})

test('overview quick actions card renders icons for every subpage and lets users toggle, reorder, navigate, and reset shortcuts via the ⋯ menu', async () => {
  const writes = []
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0', instanceId: 'actions-test' } }
    if (endpoint === 'config-set' && payload?.section === 'overviewWidgets') {
      writes.push(payload.value)
      return { ok: true, value: payload.value }
    }
    return { ok: false }
  })
  await renderer.load()
  await settle(renderer)

  const shortcutIds = () => renderer.findAllByTestIdPrefix('overview-shortcut-').map((node) => node.props['data-testid'].slice('overview-shortcut-'.length))
  const defaults = ['providers', 'subagent', 'sessions', 'cleanup', 'backup']
  assert.deepEqual(shortcutIds(), defaults)
  assert.equal(renderer.findByTestId('overview-actions-menu').props.title, '自定义常用入口')
  // 每个默认入口都带 SVG 图标。
  for (const id of shortcutIds()) {
    const btn = renderer.findByTestId(`overview-shortcut-${id}`)
    assert.equal(btn.children[0]?.type, 'svg', `shortcut ${id} must render an SVG icon`)
  }

  // 添加告警和诊断、移除备份，并调整顺序。
  renderer.findByTestId('overview-actions-menu').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-actions-popover'), true)
  renderer.findByTestId('overview-actions-toggle-alerts').props.onClick()
  await renderer.flush()
  renderer.findByTestId('overview-actions-toggle-diagnostics').props.onClick()
  await renderer.flush()
  assert.deepEqual(shortcutIds(), [...defaults, 'alerts', 'diagnostics'])
  assert.equal(renderer.findByTestId('overview-shortcut-diagnostics').children[0]?.type, 'svg')
  assert.equal(renderer.findByTestId('overview-shortcut-backup').children[0]?.type, 'svg')
  renderer.findByTestId('overview-actions-toggle-backup').props.onClick()
  await renderer.flush()
  assert.deepEqual(shortcutIds(), ['providers', 'subagent', 'sessions', 'cleanup', 'alerts', 'diagnostics'])

  // 上移 diagnostics 到 alerts 之前，并持久化到 localStorage 与后端。
  renderer.findByTestId('overview-actions-up-diagnostics').props.onClick()
  await renderer.flush()
  const customized = ['providers', 'subagent', 'sessions', 'cleanup', 'diagnostics', 'alerts']
  assert.deepEqual(shortcutIds(), customized)
  assert.deepEqual(JSON.parse(localStorage.getItem('dsh-service-overview-widgets')).shortcuts, customized)
  assert.deepEqual(writes.at(-1), { shortcuts: customized })

  renderer.findByTestId('overview-customize-toggle').props.onClick()
  await renderer.flush()
  for (const id of shortcutIds()) {
    const shortcut = renderer.findByTestId(`overview-shortcut-${id}`).props
    assert.equal(shortcut.disabled, true)
    assert.equal(shortcut.onClick, undefined)
  }
  renderer.findByTestId('overview-customize-done').props.onClick()
  await renderer.flush()
  assert.ok(!renderer.findByTestId('overview-shortcut-alerts').props.disabled)
  // 点击新增的「告警规则」快捷入口可直接跳转到配置 → 告警规则页。
  renderer.findByTestId('overview-shortcut-alerts').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('config-alerts-page'), true)

  // 返回概览，重置常用入口回到默认 5 项。
  renderer.findButton('概览').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-actions-popover'), false, 'leaving overview closes the quick actions popover')
  renderer.findByTestId('overview-actions-menu').props.onClick()
  await renderer.flush()
  renderer.findByTestId('overview-actions-reset').props.onClick()
  await renderer.flush()
  assert.deepEqual(shortcutIds(), defaults)
  assert.equal(JSON.parse(localStorage.getItem('dsh-service-overview-widgets')).shortcuts, undefined)
  renderer.disposeFactory()
})

test('feature switches announce an in-flight save and recover from a rejected write', async () => {
  let release = null
  let rejectNext = true
  const renderer = createRenderer(async (channel, endpoint) => endpoint === 'version'
    ? { ok: true, value: { current: '0.3.0', instanceId: 'test' } } : { ok: false }, {
    featureSet: async (field) => {
      if (field !== 'gitActivity') return
      if (rejectNext) { rejectNext = false; throw new Error('host rejected the write') }
      await new Promise((resolve) => { release = resolve })
    },
  })
  await renderer.load()
  renderer.findButton('配置').props.onClick()
  await renderer.flush()
  const toggle = () => renderer.findByTestId('feature-switch-gitActivity')
  await toggle().props.onClick()
  await renderer.flush()
  assert.equal(toggle().props['aria-checked'], 'true', 'a rejected write leaves the switch unchanged')
  assert.match(nodeText(renderer.findByTestId('features-groups-root')), /无法保存「仓库提交活跃度」/)
  const pending = toggle().props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('features-groups-root').props['aria-busy'], true)
  assert.match(nodeText(renderer.findByTestId('features-saving')), /正在保存「仓库提交活跃度」/)
  assert.equal(toggle().props.disabled, true, 'the switch waits for its own write')
  await toggle().props.onClick()
  release()
  await pending
  await renderer.flush()
  assert.equal(renderer.findByTestId('features-groups-root').props['aria-busy'], false)
  assert.equal(renderer.hasTest('features-saving'), false)
  assert.equal(toggle().props['aria-checked'], 'false')
  renderer.disposeFactory()
})

test('subagent cumulative row switch is named and reports a failed save', async () => {
  const { rpc } = models3Fixture()
  const renderer = createRenderer(rpc, { featureSet: async (field) => { if (field === 'subagentModelsDock') throw new Error('nope') } })
  await renderer.load()
  await openModelsPage(renderer)
  renderer.findByTestId('models-tab-subagent').props.onClick()
  await settle(renderer)
  const toggle = renderer.findByTestId('subagent-dock-toggle')
  assert.equal(typeof toggle.props['aria-label'], 'string')
  assert.ok(toggle.props['aria-label'].length > 0)
  await toggle.props.onClick()
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('subagent-dock-error')), /无法保存累计行展示设置/)
  renderer.disposeFactory()
})

test('a failed route open offers retry instead of an endless loading state', async () => {
  let fail = true
  const { calls, rpc } = models3Fixture({ 'models3-open': () => (fail ? { ok: false, error: 'route-gone' } : { ok: true, value: MODELS3_OPEN_CPA }) })
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsPage(renderer)
  assert.match(renderer.findByTestId('model-route-open-cpa').props['aria-label'], /^CPA Relay · /)
  assert.equal(renderer.findByTestId('model-provider-list').props.role, 'group')
  renderer.findByTestId('model-route-open-cpa').props.onClick()
  await settle(renderer)
  assert.ok(renderer.hasTest('model-route-retry'))
  assert.doesNotMatch(nodeText(renderer.findByTestId('model-provider-content')), /加载中/)
  assert.equal(models3Calls(calls, 'models3-open').length, 1)
  fail = false
  renderer.findByTestId('model-route-retry').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('model-route-detail'), true)
  assert.equal(renderer.hasTest('model-route-retry'), false)
  renderer.disposeFactory()
})

test('the global backup picker in settings handles arrow keys and Escape without the host menu', async () => {
  const groups = [{ id: 'provA', models: [{ id: 'alt', name: 'Alt' }, { id: 'other', name: 'Other' }] }]
  const { rpc } = models3Fixture({
    'main-model-fallback-defaults': () => ({ ok: true, value: { available: true, enabled: true, provider: 'provA', model: 'alt' } }),
    'main-model-fallback-catalog': () => ({ ok: true, value: { groups } }),
  })
  const focused = []
  const items = [{ focus: () => focused.push(0) }, { focus: () => focused.push(1) }]
  const renderer = createRenderer(rpc, {
    wireRefs: true,
    refElement: (node) => node.props?.id === 'dshsvc-fallback-global-model-results' ? { querySelectorAll: () => items } : {},
  })
  await renderer.load()
  await openModelsPage(renderer)
  renderer.findByTestId('models-tab-fallback').props.onClick()
  await settle(renderer)
  renderer.findByTestId('main-model-fallback-model-summary').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest('main-model-fallback-search'), true)
  const picker = () => renderer.findNode((node) => node.props?.className === 'dshsvc-fallback-picker').node
  picker().props.onKeyDown({ key: 'ArrowDown', target: items[0], preventDefault() {} })
  picker().props.onKeyDown({ key: 'Home', target: items[1], preventDefault() {} })
  picker().props.onKeyDown({ key: 'End', target: items[1], preventDefault() {} })
  assert.deepEqual(focused, [1, 0, 1])
  let stopped = false
  picker().props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() { stopped = true } })
  await settle(renderer)
  assert.equal(stopped, true, 'Escape must not bubble into the settings dialog')
  assert.equal(renderer.hasTest('main-model-fallback-search'), false, 'Escape closes the picker')
  renderer.disposeFactory()
})

test('overview quota aligns currency with balance and refreshes visible providers once', async () => {
  let release
  const requested = []
  let reads = 0
  const renderer = createRenderer(async (_, endpoint, payload) => {
    if (endpoint === 'quota-refresh') {
      requested.push(payload.provider)
      return new Promise(resolve => { release = resolve })
    }
    if (endpoint !== 'quota') return { ok: false }
    reads++
    return { ok: true, value: { providers: [
      { provider: 'deepseek', adapted: true, windows: [{ id: 'balance-cny', kindKey: 'balance', label: 'CNY', text: reads === 1 ? '¥7.13' : '¥6.20' }] },
      { provider: 'paused', adapted: true, enabled: false },
      { provider: 'pending', adapted: true, enabled: true, kind: 'kimi', grant: { state: 'required' } },
    ] } }
  }, { mountOnly: ['settings.section'], initialStorage: legacyOverviewStorage() })
  await renderer.load()
  await settle(renderer)
  await renderer.advanceTimer(1000)
  const button = () => renderer.findByTestId('overview-refresh-quota').props
  const summary = () => nodeText(renderer.findByTestId('overview-quota-snapshot'))
  assert.match(summary(), /余额CNY¥7\.13/)
  button().onClick()
  button().onClick()
  await renderer.flush()
  assert.deepEqual(requested, ['deepseek'])
  assert.equal(button()['data-refresh-busy'], 'true')
  release({ ok: true })
  await settle(renderer)
  assert.equal(reads, 2)
  assert.equal(button()['data-refresh-phase'], 'success')
  assert.match(summary(), /余额CNY¥6\.20/)
  renderer.disposeFactory()
})

test('overview quota groups account windows and keeps the shared snapshot while either page refreshes', async () => {
  const requests = []
  const snapshot = percent => ({ ok: true, value: { providers: [
    { provider: 'gateway', kind: 'cliproxy', adapted: true, windows: [
      { id: 'month', kindKey: 'codex-month', label: 'account A', percent: 17 },
      { id: 'week', kindKey: 'codex-week', label: 'account A', percent },
      { id: 'short', kindKey: 'codex-5h', label: 'account A', percent: 28 },
      { id: 'claude', kindKey: 'claude-week', label: 'account B', percent: 11 },
      { id: 'other-week', kindKey: 'codex-week', label: 'other@example.com', percent: 32 },
    ] },
    { provider: 'zai-coding-cn', adapted: true, windows: [
      { id: 'time-limit-u5-n1', percent: 3 }, { id: 'tokens-limit-u6-n1', percent: 85 },
      { id: 'tokens-limit-u3-n5', percent: 0 },
    ] },
  ] } })
  const renderer = createRenderer(async (_, endpoint, payload) => {
    if (endpoint !== 'quota') return { ok: false }
    return new Promise(resolve => requests.push({ resolve, scope: payload.scope }))
  }, { mountOnly: ['settings.section'], initialStorage: legacyOverviewStorage() })
  await renderer.load()
  await settle(renderer)
  await renderer.advanceTimer(1000)
  assert.deepEqual(requests.map(r => r.scope), ['all'])
  requests[0].resolve(snapshot(4))
  await settle(renderer)
  const summary = () => nodeText(renderer.findByTestId('overview-quota-snapshot'))
  assert.match(summary(), /Codex.*5h已用 28%.*每周已用 4%.*本月已用 17%.*Claude.*每周已用 11%.*Codex.*每周已用 32%/)
  assert.match(summary(), /zai-coding-cn5h已用 0%每周已用 85%MCP已用 3%/)
  assert.doesNotMatch(summary(), /account A|account B|other@example\.com/)
  const bar = () => renderer.findByTestId('overview-quota-bar-gateway-week')
  const width = () => bar().children[0].props.style.width
  assert.equal(width(), '4%')
  assert.equal(bar().props.style.height, '4px')
  const list = renderer.findByTestId('overview-quota-snapshot').children.flat(Infinity).find(node => node?.props?.className === 'dshsvc-oq-list')
  assert.equal(list?.props?.['data-cols'], '2')
  const openQuota = renderer.findByTestId('overview-open-quota')
  assert.equal(openQuota.props.title, '查看额度详情')
  assert.equal(openQuota.props['aria-label'], openQuota.props.title)
  assert.equal(openQuota.children[0].type, 'svg')
  openQuota.props.onClick()
  await settle(renderer)
  const quotaWidth = () => renderer.findByTestId('quota-card-bar-gateway-week').children[0].props.style.width
  assert.equal(quotaWidth(), '4%')
  requests[1].resolve(snapshot(9))
  await settle(renderer)
  assert.equal(quotaWidth(), '9%')
  renderer.findByTestId('service-tab-overview').props.onClick()
  await settle(renderer)
  assert.equal(width(), '9%')
  await renderer.advanceTimer(1000)
  requests[2].resolve(snapshot(12))
  await settle(renderer)
  assert.equal(width(), '12%')
  assert.doesNotMatch(summary(), /account A|account B|other@example\.com/)
  assert.deepEqual(requests.map(r => r.scope), ['all', 'all', 'all'])
  renderer.disposeFactory()
})

test('quota grid shares cached data with overview and coalesces explicit refreshes', async () => {
  const providers = [
    ...[79, 80, 21, 20].map((percent, i) => ({ provider: `p${i}`, adapted: true, kind: 'kimi',
      windows: [{ id: 'rolling', percent, remaining: i >= 2 }] })),
    { provider: 'paused', enabled: false, adapted: true, kind: 'kimi', windows: [] },
    { provider: 'pending', adapted: true, enabled: true, kind: 'kimi', grant: { state: 'required' } },
    { provider: 'unadapted', adapted: false },
    { provider: 'money', adapted: true, kind: 'kimi', windows: [{ id: 'balance', text: '¥0.00' }] },
  ]
  let reads = 0
  const requests = []
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', instanceId: 'quota-grid' } }
    if (endpoint === 'quota') { reads++; return { ok: true, value: { providers, serverTime: Date.now() } } }
    if (endpoint === 'quota-refresh') {
      requests.push(payload.provider)
      return payload.provider === 'p1' ? { ok: false, error: 'refresh-cooldown', nextAllowedAt: Date.now() + 5000 } : { ok: true }
    }
    return { ok: false, error: 'unavailable' }
  }, { initialStorage: legacyOverviewStorage() })
  await renderer.load()
  await settle(renderer)
  await renderer.advanceTimer(1000)
  assert.equal(reads, 1, 'overview reads one shared snapshot')
  assert.ok(renderer.hasTest('overview-quick-actions'))
  renderer.findByTestId('overview-open-quota').props.onClick()
  await settle(renderer)
  assert.equal(reads, 2, 'quota page also refreshes once')
  assert.equal(renderer.findByTestId('quota-card-list').props.className, 'dshsvc-quota-grid')
  for (const i of [0, 1, 2, 3]) {
    const bar = renderer.findByTestId(`quota-card-bar-p${i}-rolling`)
    assert.equal(bar.children[0].props.style.background, `var(--dsw-alias-state-${i % 2 ? 'warn' : 'success'}-primary)`)
    assert.match(nodeText(renderer.findByTestId(`quota-card-window-p${i}-rolling`)), i >= 2 ? /剩余/ : /已用/)
  }
  assert.equal(renderer.hasTest('quota-card-bar-money-balance'), false)
  renderer.findByTestId('quota-reorder-toggle').props.onClick()
  await settle(renderer)
  renderer.findByTestId('quota-card-order-toggle-p3').props.onClick({ stopPropagation() {} })
  await settle(renderer)
  const before = reads
  const run = renderer.findByTestId('quota-refresh-visible').props.onClick
  await Promise.all([run(), run()])
  await settle(renderer)
  assert.deepEqual(requests, ['p0', 'p1', 'p2', 'money'])
  assert.equal(reads, before + 1, 'one shared snapshot read for all accepted providers')
  assert.match(renderer.text('settings.section'), /未能发起刷新：p1/)
  renderer.findByTestId('service-tab-overview').props.onClick()
  await settle(renderer)
  const summary = nodeText(renderer.findByTestId('overview-quota-snapshot'))
  assert.match(summary, /p0.*已用 79%.*p2.*剩余 21%.*¥0\.00/)
  assert.doesNotMatch(summary, /p3|unadapted/)
  while (renderer.pendingTimerDelays().includes(1000)) await renderer.advanceTimer(1000)
  assert.equal(reads, before + 2, 'returning to overview reads one fresh snapshot')
  renderer.disposeFactory()
})

test('quota cards support manual reordering persisted in localStorage', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  let snapshotProviders = [
    { provider: 'zai-row', displayName: '智谱', adapted: true, kind: 'zai-coding-cn', refreshing: false, status: 'ok', windows: [{ id: 'rolling', percent: 3 }], fetchedAt: Date.now(), usageUrl: 'https://open.bigmodel.cn/coding-plan/personal/usage' },
    { provider: 'kimi-row', displayName: 'Kimi', adapted: true, kind: 'kimi', refreshing: false, status: 'ok', windows: [{ id: 'balance', text: '¥12.34' }], fetchedAt: Date.now() },
    { provider: 'sf-row', displayName: '硅基流动', adapted: true, kind: 'siliconflow', refreshing: false, status: 'ok', windows: [{ id: 'balance', text: '¥8.00' }], fetchedAt: Date.now() },
  ]
  const buildQuotaResponse = () => ({ ok: true, value: { serverTime: Date.now(), providers: snapshotProviders } })
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') return buildQuotaResponse()
    if (endpoint === 'quota-refresh') return { ok: true }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const cardOrder = () => renderer.findByTestId('quota-card-list').children.flat(Infinity).map((child) => child.props['data-testid'])
  const panelOrder = () => renderer.findByTestId('quota-card-order-list').children.flat(Infinity).map((child) => child.props['data-testid'])
  // 官网用量页链接：zai 卡标题为外链（新标签页），kimi 未登记无链接。
  const zaiLink = renderer.findByTestId('quota-usage-link-zai-row')
  assert.equal(zaiLink.props.href, 'https://open.bigmodel.cn/coding-plan/personal/usage')
  assert.equal(zaiLink.props.target, '_blank')
  assert.equal(renderer.hasTest('quota-usage-link-kimi-row'), false)
  // 初始为快照序。
  assert.deepEqual(cardOrder(), ['quota-provider-card-zai-row', 'quota-provider-card-kimi-row', 'quota-provider-card-sf-row'])
  // 默认收起：无工具条与顶栏控件；≥2 张卡才显示「自定义卡片」开关，点击后展开紧凑芯片工具条与卡片顶栏。
  assert.equal(renderer.hasTest('quota-card-order-panel'), false)
  assert.equal(renderer.hasTest('quota-card-bar-zai-row'), false)
  assert.equal(renderer.hasTest('quota-reorder-toggle'), true)
  const navRow = renderer.findNode(node => node.props?.className === 'dshsvc-nav-row').node
  assert.equal(navRow.children.at(-1).props['data-testid'], 'quota-reorder-toggle')
  assert.equal(renderer.hasTest('overview-customize-toggle'), false)
  renderer.findByTestId('quota-reorder-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('quota-reorder-toggle').props['aria-expanded'], 'true')
  assert.equal(renderer.findByTestId('quota-reorder-toggle').props.title, '完成')
  assert.deepEqual(panelOrder(), ['quota-card-order-item-zai-row', 'quota-card-order-item-kimi-row', 'quota-card-order-item-sf-row'])
  // 进入编辑态后：卡片顶栏提供前移/后移、1/2 格宽度与快捷隐藏；首卡前移禁用、末卡后移禁用。
  assert.equal(renderer.findByTestId('quota-card-move-prev-zai-row').props.disabled, true)
  assert.equal(renderer.findByTestId('quota-card-move-next-zai-row').props.disabled, false)
  assert.equal(renderer.findByTestId('quota-card-move-next-sf-row').props.disabled, true)
  assert.equal(renderer.hasTest('quota-move-up-zai-row'), false)
  // 后移换位立即生效并整体落盘；顶部芯片条保持固定快照顺序不乱跳。
  renderer.findByTestId('quota-card-move-next-zai-row').props.onClick()
  await renderer.flush()
  assert.deepEqual(cardOrder(), ['quota-provider-card-kimi-row', 'quota-provider-card-zai-row', 'quota-provider-card-sf-row'])
  assert.deepEqual(JSON.parse(localStorage.getItem('dsh-service-quota-card-order')), ['kimi-row', 'zai-row', 'sf-row'])
  assert.equal(renderer.findByTestId('quota-card-move-prev-kimi-row').props.disabled, true)
  assert.deepEqual(panelOrder(), ['quota-card-order-item-zai-row', 'quota-card-order-item-kimi-row', 'quota-card-order-item-sf-row'])
  // 快捷隐藏：点卡片顶栏 × 隐藏 kimi，顶部芯片同步变为未勾选，芯片仍在可随时恢复。
  renderer.findByTestId('quota-card-hide-kimi-row').props.onClick()
  await renderer.flush()
  assert.deepEqual(cardOrder(), ['quota-provider-card-zai-row', 'quota-provider-card-sf-row'])
  assert.deepEqual(JSON.parse(localStorage.getItem('dsh-service-quota-card-hidden')), ['kimi-row'])
  assert.equal(renderer.findByTestId('quota-card-order-toggle-kimi-row').props['aria-checked'], false)
  // 全部隐藏：卡片列表整体让位给提示行，顶部芯片照常可操作（否则等于把自己锁死）。
  renderer.findByTestId('quota-card-order-toggle-zai-row').props.onClick({ stopPropagation: () => {} })
  await renderer.flush()
  renderer.findByTestId('quota-card-order-toggle-sf-row').props.onClick({ stopPropagation: () => {} })
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-card-list'), false)
  assert.ok(renderer.hasTest('quota-cards-all-hidden'))
  // 恢复默认：清空本地 order/hidden/spans 键并复位展示。
  renderer.findByTestId('quota-card-order-reset').props.onClick()
  await renderer.flush()
  assert.equal(localStorage.getItem('dsh-service-quota-card-order'), null)
  assert.equal(localStorage.getItem('dsh-service-quota-card-hidden'), null)
  assert.equal(localStorage.getItem('dsh-service-quota-card-spans'), null)
  assert.deepEqual(cardOrder(), ['quota-provider-card-zai-row', 'quota-provider-card-kimi-row', 'quota-provider-card-sf-row'])
  assert.ok(renderer.hasTest('quota-card-order-saved'))
  // 后移后点「完成」收起编辑态，排序保持落盘。
  renderer.findByTestId('quota-card-move-next-zai-row').props.onClick()
  await renderer.flush()
  assert.deepEqual(JSON.parse(localStorage.getItem('dsh-service-quota-card-order')), ['kimi-row', 'zai-row', 'sf-row'])
  // 快照里新出现的供应商即使排宿主清单第一位，也追加在记忆序之后。
  snapshotProviders = [
    { provider: 'openrouter-row', displayName: 'OpenRouter', adapted: true, kind: 'openrouter', refreshing: false, status: 'ok', windows: [{ id: 'credits', percent: 25 }], fetchedAt: Date.now() },
    ...snapshotProviders,
  ]
  renderer.findByTestId('quota-refresh-kimi-row').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(cardOrder(), ['quota-provider-card-kimi-row', 'quota-provider-card-zai-row', 'quota-provider-card-sf-row', 'quota-provider-card-openrouter-row'])
  // 点「完成」收起工具条与顶栏；只剩一张卡时「自定义卡片」开关整体消失。
  renderer.findByTestId('quota-card-order-done').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-card-order-panel'), false)
  assert.equal(renderer.hasTest('quota-card-bar-kimi-row'), false)
  assert.equal(renderer.findByTestId('quota-reorder-toggle').props.title, '自定义卡片')
  renderer.findByTestId('quota-reorder-toggle').props.onClick()
  await renderer.flush()
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('overview-customize-toggle').props['aria-expanded'], 'false')
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-card-order-panel'), false)
  snapshotProviders = [snapshotProviders.find((row) => row.provider === 'kimi-row')]
  renderer.findByTestId('quota-refresh-kimi-row').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-reorder-toggle'), false)
})

test('quota cards support 1/2-column width toggle, auto-fill, live header drag with cancel, and keyboard handle focus', async () => {
  const focused = []
  const writes = []
  const providers = [
    { provider: 'zai-row', displayName: '智谱', adapted: true, kind: 'zai-coding-cn', refreshing: false, status: 'ok', windows: [{ id: 'rolling', percent: 10 }], fetchedAt: Date.now() },
    { provider: 'kimi-row', displayName: 'Kimi', adapted: true, kind: 'kimi', refreshing: false, status: 'ok', windows: [{ id: 'balance', text: '¥12.34' }], fetchedAt: Date.now() },
    { provider: 'sf-row', displayName: '硅基流动', adapted: true, kind: 'siliconflow', refreshing: false, status: 'ok', windows: [{ id: 'balance', text: '¥8.00' }], fetchedAt: Date.now() },
  ]
  let measuredWidth = 1440
  // 栅格上限固定在两列：超宽容器也不得再切出第三列，卡片跨列只用 full / half。
  const applySource = await readFile(new URL('../src/client/apply.js', import.meta.url), 'utf8')
  assert.doesNotMatch(applySource, /\[data-quota-cols="3"\]/, 'no three-column quota grid rule')
  assert.doesNotMatch(applySource, /\[data-span="2"\]/, 'quota cards only use full / half spans')
  assert.match(applySource, /\[data-quota-cols="2"\] \.dshsvc-quota-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/)
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers } }
    if (endpoint === 'config-set' && payload?.section === 'quotaCards') {
      writes.push(payload.value)
      return { ok: true, value: payload.value }
    }
    return testSettingsNavRpc(channel, endpoint)
  }, {
    wireRefs: true,
    refElement: (node) => {
      if (node.props?.['data-testid'] === 'quota-surface-region') return { getBoundingClientRect: () => ({ width: measuredWidth }) }
      if (node.props?.['data-testid'] === 'quota-card-grip-kimi-row') return { focus: () => { focused.push('kimi-row') } }
      return {}
    },
  })
  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  await renderer.flush()

  const cardOf = (id) => renderer.findByTestId(`quota-provider-card-${id}`)
  const gridIds = () => renderer.findByTestId('quota-card-list').children.flat(Infinity).map((child) => child.props['data-quota-provider'])

  // 1. 超宽屏仍只有两列（data-quota-cols="2"）：前两张 1 格卡并排，落单的第三张自动补满整行。
  assert.equal(renderer.findByTestId('quota-surface-region').props['data-quota-cols'], '2')
  assert.equal(cardOf('zai-row').props['data-span'], 'half')
  assert.equal(cardOf('kimi-row').props['data-span'], 'half')
  assert.equal(cardOf('sf-row').props['data-span-pref'], '1')
  assert.equal(cardOf('sf-row').props['data-span'], 'full')
  assert.equal(cardOf('sf-row').props['data-span-auto'], 'true')

  // 2. 打开自定义卡片，把 zai-row 设为 2 格：两列下它独占整行，kimi-row 与 sf-row 在下一行并排。
  renderer.findByTestId('quota-reorder-toggle').props.onClick()
  await renderer.flush()
  assert.equal(cardOf('sf-row').props['data-span'], 'half')
  assert.equal(cardOf('sf-row').props['data-span-auto'], undefined)
  for (const id of ['zai-row', 'kimi-row']) {
    renderer.findByTestId(`quota-card-hide-${id}`).props.onClick()
    await renderer.flush()
  }
  assert.equal(renderer.findByTestId('quota-surface-region').props['data-quota-cols'], '2')
  assert.equal(cardOf('sf-row').props['data-span'], 'half')
  renderer.findByTestId('quota-card-order-reset').props.onClick()
  await renderer.flush()
  renderer.findByTestId('quota-card-span-2-zai-row').props.onClick()
  await renderer.flush()
  assert.equal(cardOf('zai-row').props['data-span-pref'], '2')
  assert.equal(cardOf('zai-row').props['data-span'], 'full')
  assert.equal(cardOf('zai-row').props['data-span-auto'], undefined)
  assert.equal(cardOf('kimi-row').props['data-span'], 'half')
  assert.equal(cardOf('kimi-row').props['data-span-auto'], undefined)
  assert.equal(cardOf('sf-row').props['data-span-pref'], '1')
  assert.equal(cardOf('sf-row').props['data-span'], 'half')
  assert.equal(cardOf('sf-row').props['data-span-auto'], undefined)
  assert.deepEqual(JSON.parse(localStorage.getItem('dsh-service-quota-card-spans')), { 'zai-row': 2 })
  assert.deepEqual(writes.at(-1)?.spans, { 'zai-row': 2 })

  // 3. 两张 2 格卡独占整行，孤卡 sf-row 仅退出编辑后补满。
  renderer.findByTestId('quota-card-span-2-kimi-row').props.onClick()
  await renderer.flush()
  assert.equal(cardOf('zai-row').props['data-span'], 'full')
  assert.equal(cardOf('zai-row').props['data-span-auto'], undefined)
  assert.equal(cardOf('kimi-row').props['data-span'], 'full')
  assert.equal(cardOf('kimi-row').props['data-span-auto'], undefined)
  assert.equal(cardOf('sf-row').props['data-span-pref'], '1')
  assert.equal(cardOf('sf-row').props['data-span'], 'half')
  assert.equal(cardOf('sf-row').props['data-span-auto'], undefined)
  renderer.findByTestId('quota-card-order-done').props.onClick()
  await renderer.flush()
  assert.equal(cardOf('sf-row').props['data-span'], 'full')
  assert.equal(cardOf('sf-row').props['data-span-auto'], 'true')
  renderer.findByTestId('quota-reorder-toggle').props.onClick()
  await renderer.flush()
  assert.equal(cardOf('sf-row').props['data-span'], 'half')

  // 4. 键盘方向键（↑↓←→）移动手柄后保持回焦。
  renderer.findByTestId('quota-card-grip-kimi-row').props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} })
  await renderer.flush()
  assert.deepEqual(gridIds(), ['kimi-row', 'zai-row', 'sf-row'])
  assert.deepEqual(focused, ['kimi-row'])
  renderer.findByTestId('quota-card-grip-kimi-row').props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
  await renderer.flush()
  assert.deepEqual(gridIds(), ['zai-row', 'kimi-row', 'sf-row'])
  assert.deepEqual(focused, ['kimi-row', 'kimi-row'])

  // 5. 整块卡片拖拽实时预览重排 + 取消还原 + 松手提交（点击内部按钮/外链不触发拖拽）。
  const GRID = '.dshsvc-quota-grid'
  const grid = {
    children: gridIds().map((id, i) => ({ dataset: { quotaProvider: id }, getBoundingClientRect: () => ({ top: i * 80, bottom: i * 80 + 70, left: 0, right: 320 }) })),
    getBoundingClientRect: () => ({ top: 0, bottom: 240, left: 0, right: 320 }),
  }
  const cardSurface = (id) => cardOf(id).props
  const quotaGrid = () => renderer.findByTestId('quota-card-list').props
  let captured
  const released = []
  grid.setPointerCapture = pid => { captured = pid }
  grid.releasePointerCapture = pid => { released.push(pid) }
  // 缺少网格祖先时静默忽略
  cardSurface('zai-row').onPointerDown({
    button: 0, pointerId: 20, clientX: 20, clientY: 20,
    target: { closest: () => null },
    currentTarget: { closest: () => null },
    preventDefault() {},
  })
  assert.equal(captured, undefined)
  cardSurface('zai-row').onPointerDown({
    button: 0, pointerId: 21, clientX: 20, clientY: 20,
    target: { closest: (sel) => (sel.includes('a') ? {} : null) },
    currentTarget: { closest: () => grid, setPointerCapture() { throw new Error('interactive element click must not drag') } },
    preventDefault() {},
  })
  const writesBeforeDrag = writes.length
  const evt = {
    button: 0, pointerId: 22, clientX: 80, clientY: 20,
    target: { closest: () => null },
    currentTarget: { closest: (sel) => (sel === GRID ? grid : null), setPointerCapture() {} },
    preventDefault() {},
  }
  cardSurface('zai-row').onPointerDown(evt)
  await renderer.flush()
  evt.clientY = 100
  assert.equal(captured, 22)
  quotaGrid().onPointerMove({ ...evt, currentTarget: grid })
  await renderer.flush()
  assert.deepEqual(gridIds(), ['kimi-row', 'zai-row', 'sf-row'], 'live preview reorders grid before drop')
  assert.equal(writes.length, writesBeforeDrag, 'preview does not persist before drop')
  quotaGrid().onLostPointerCapture({ ...evt, currentTarget: grid, target: grid })
  await renderer.flush()
  assert.deepEqual(gridIds(), ['zai-row', 'kimi-row', 'sf-row'], 'cancel restores original order')
  assert.equal(writes.length, writesBeforeDrag)

  // Escape 取消额度卡片拖拽时还原顺序并释放捕获
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window')
  const prevWindow = globalThis.window
  const quotaListeners = new Map()
  globalThis.window = {
    addEventListener(type, fn) { quotaListeners.set(type, fn) },
    removeEventListener(type, fn) { if (quotaListeners.get(type) === fn) quotaListeners.delete(type) },
  }
  try {
    const escEvt = { ...evt, pointerId: 23, clientY: 20 }
    cardSurface('zai-row').onPointerDown(escEvt)
    await renderer.flush()
    quotaGrid().onPointerMove({ ...escEvt, currentTarget: grid, clientY: 100 })
    await renderer.flush()
    assert.deepEqual(gridIds(), ['kimi-row', 'zai-row', 'sf-row'])
    quotaListeners.get('keydown')?.({ key: 'Escape', preventDefault() {} })
    await renderer.flush()
    assert.deepEqual(gridIds(), ['zai-row', 'kimi-row', 'sf-row'])
    assert.ok(released.includes(23))
  } finally {
    if (hadWindow) globalThis.window = prevWindow
    else delete globalThis.window
  }

  // 再次拖动并松手提交。
  evt.clientY = 20
  cardSurface('zai-row').onPointerDown(evt)
  await renderer.flush()
  evt.clientY = 100
  quotaGrid().onPointerMove({ ...evt, currentTarget: grid })
  await renderer.flush()
  quotaGrid().onPointerUp({ ...evt, currentTarget: grid })
  await renderer.flush()
  assert.deepEqual(gridIds(), ['kimi-row', 'zai-row', 'sf-row'])
  assert.equal(writes.length, writesBeforeDrag + 1)

  // 退出编辑态后整块卡片不再挂拖拽监听。
  renderer.findByTestId('quota-card-order-done').props.onClick()
  await renderer.flush()
  assert.equal(cardOf('kimi-row').props.onPointerDown, undefined)

  // 6. 中宽 2 列（900px）与窄屏 1 列（500px）档位切换验证。
  measuredWidth = 900
  renderer.unmount('settings.section')
  renderer.mount('settings.section')
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('quota-surface-region').props['data-quota-cols'], '2')
  assert.equal(cardOf('kimi-row').props['data-span'], 'full')

  measuredWidth = 500
  renderer.unmount('settings.section')
  renderer.mount('settings.section')
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('quota-surface-region').props['data-quota-cols'], '1')
  renderer.disposeFactory()
})

test('quota card used values share one label start and right-aligned percent slot', async () => {
  const providers = [
    {
      provider: 'align-row', displayName: '对齐', adapted: true, kind: 'kimi', refreshing: false, status: 'ok',
      windows: [
        { id: 'rolling', percent: 72 },
        { id: 'weekly', percent: 100 },
        { id: 'monthly', percent: 3 },
        { id: 'remaining', percent: 21, remaining: true },
      ],
      fetchedAt: Date.now(),
    },
  ]
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers } }
    return testSettingsNavRpc(channel, endpoint)
  })
  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  await renderer.flush()

  const collectSpans = (node, out = []) => {
    if (!node || typeof node !== 'object') return out
    if (node.type === 'span') out.push(node)
    for (const child of node.children || []) collectSpans(child, out)
    return out
  }
  for (const [id, basis, percent] of [
    ['rolling', '已用', '72%'],
    ['weekly', '已用', '100%'],
    ['monthly', '已用', '3%'],
    ['remaining', '剩余', '21%'],
  ]) {
    const row = renderer.findByTestId(`quota-card-window-align-row-${id}`)
    assert.equal(row.props.className, 'dshsvc-quota-window')
    assert.equal(row.children[0].props.className, 'dshsvc-quota-line')
    const spans = collectSpans(row)
    const wrapper = spans.find((span) => span.props?.style?.display === 'inline-flex')
    assert.ok(wrapper, `${id}: value wrapper lays out basis and value side by side`)
    assert.equal(wrapper.props.style.alignItems, 'baseline')
    assert.equal(wrapper.props.style.whiteSpace, 'normal')
    const basisNode = spans.find((span) => span.props?.style?.whiteSpace === 'pre')
    assert.ok(basisNode, `${id}: basis label keeps its trailing space`)
    assert.equal(nodeText(basisNode), `${basis} `)
    const slot = spans.find((span) => span.props?.style?.minWidth === '5.5ch')
    assert.ok(slot, `${id}: percent shares the fixed-width slot`)
    assert.equal(slot.props.style.display, 'inline-block')
    assert.equal(slot.props.style.textAlign, 'end')
    assert.equal(slot.props.style.fontVariantNumeric, 'tabular-nums')
    assert.equal(nodeText(slot), percent)
    assert.ok(nodeText(row).endsWith(`${basis} ${percent}`), `${id}: visible text keeps the basis and value`)
  }
  renderer.disposeFactory()
})

test('quota card order: backend sync, retry after failure, and local migration', async () => {
  const rpcCalls = []
  let configGetShouldFail = true
  let configSetShouldFail = false
  let remoteConfig = { order: ['sf-row', 'zai-row'], hidden: ['kimi-row'] }
  const providers = [
    { provider: 'zai-row', displayName: '智谱', adapted: true, kind: 'zai-coding-cn', refreshing: false, status: 'ok', windows: [{ id: 'rolling', percent: 3 }], fetchedAt: Date.now() },
    { provider: 'kimi-row', displayName: 'Kimi', adapted: true, kind: 'kimi', refreshing: false, status: 'ok', windows: [{ id: 'balance', text: '¥12.34' }], fetchedAt: Date.now() },
    { provider: 'sf-row', displayName: '硅基流动', adapted: true, kind: 'siliconflow', refreshing: false, status: 'ok', windows: [{ id: 'balance', text: '¥8.00' }], fetchedAt: Date.now() },
  ]
  const syncRpc = async (channel, endpoint, payload) => {
    rpcCalls.push({ endpoint, payload })
    if (endpoint === 'config-get') {
      if (configGetShouldFail) throw new Error('host restarting')
      return { ok: true, value: remoteConfig }
    }
    if (endpoint === 'config-set') {
      if (configSetShouldFail) throw new Error('host restarting')
      remoteConfig = payload.value
      return { ok: true, value: remoteConfig }
    }
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers } }
    return testSettingsNavRpc(channel, endpoint)
  }
  const openQuotaPage = async (renderer) => {
    await renderer.findButton('额度查询').props.onClick()
    await renderer.flush()
    await renderer.flush()
  }
  const cardOrder = (renderer) => renderer.findByTestId('quota-card-list').children.flat(Infinity).map((child) => child.props['data-testid'])
  const configCalls = () => rpcCalls.filter((call) => call.endpoint === 'config-set' && call.payload?.section === 'quotaCards')

  // 1. 首次拉取失败（宿主重启窗口）：本地配置保留、照常渲染，后端值不覆盖。
  const renderer = createRenderer(syncRpc, {
    initialStorage: { 'dsh-service-quota-card-order': JSON.stringify(['kimi-row', 'zai-row', 'sf-row']) },
  })
  await renderer.load()
  await openQuotaPage(renderer)
  assert.ok(rpcCalls.some((call) => call.endpoint === 'config-get' && call.payload?.section === 'quotaCards'), 'entering the quota page must pull the backend card config')
  assert.deepEqual(
    JSON.parse(localStorage.getItem('dsh-service-quota-card-order')),
    ['kimi-row', 'zai-row', 'sf-row'],
    'local config must survive a failed backend pull',
  )
  assert.deepEqual(cardOrder(renderer), ['quota-provider-card-kimi-row', 'quota-provider-card-zai-row', 'quota-provider-card-sf-row'])

  // 2. 重新进入额度页时重试成功：后端为权威事实源，覆盖本地。
  configGetShouldFail = false
  renderer.unmount('settings.section')
  renderer.mount('settings.section')
  await openQuotaPage(renderer)
  assert.deepEqual(JSON.parse(localStorage.getItem('dsh-service-quota-card-order')), ['sf-row', 'zai-row'])
  assert.deepEqual(JSON.parse(localStorage.getItem('dsh-service-quota-card-hidden')), ['kimi-row'])
  assert.deepEqual(cardOrder(renderer), ['quota-provider-card-sf-row', 'quota-provider-card-zai-row'])

  // 3. 写后端失败挂 pending：下次进入额度页自动重推本地已生效配置。
  rpcCalls.length = 0
  configSetShouldFail = true
  renderer.findByTestId('quota-reorder-toggle').props.onClick()
  await renderer.flush()
  renderer.findByTestId('quota-card-move-next-sf-row').props.onClick()
  await renderer.flush()
  assert.equal(configCalls().length, 1, 'failed write still attempted once')
  // 隐藏的卡片仍留在排序名单里（与设置栏标签同款：显隐与顺序是两份独立名单），只是不渲染。
  assert.deepEqual(configCalls()[0].payload.value, { order: ['zai-row', 'sf-row', 'kimi-row'], hidden: ['kimi-row'] })

  configSetShouldFail = false
  renderer.unmount('settings.section')
  renderer.mount('settings.section')
  await openQuotaPage(renderer)
  assert.equal(configCalls().length, 2, 'pending write should be re-pushed on next quota page entry')
  assert.deepEqual(configCalls()[1].payload.value, { order: ['zai-row', 'sf-row', 'kimi-row'], hidden: ['kimi-row'] }, 're-pushed value must match the locally applied config')

  // 4. 本地已有历史配置而后端为空 → 首次自动迁移；且只动自己的区块。
  rpcCalls.length = 0
  remoteConfig = null
  const migrateRenderer = createRenderer(syncRpc, {
    initialStorage: {
      'dsh-service-quota-card-order': JSON.stringify(['zai-row', 'sf-row', 'kimi-row']),
      'dsh-service-quota-card-hidden': JSON.stringify(['sf-row']),
    },
  })
  await migrateRenderer.load()
  await openQuotaPage(migrateRenderer)
  const migrateCall = configCalls()[0]
  assert.ok(migrateCall, 'local quota card config should auto-migrate to the backend')
  assert.deepEqual(migrateCall.payload.value, { order: ['zai-row', 'sf-row', 'kimi-row'], hidden: ['sf-row'] })
  // 迁移只写 quotaCards 区块：卡片配置绝不落到设置栏标签区块（后者另有自己的拉取/重置逻辑）。
  assert.equal(
    rpcCalls.some((call) => call.endpoint === 'config-set' && call.payload?.section === 'settingsNav' && call.payload.value !== null),
    false,
  )
})

test('deepseek balance card shows a peak/off-peak timeline following Beijing time', async () => {
  // 固定时刻驱动（Date.now 覆盖 + ctx.timer 桩推进）：周三 10:30 北京时间 = UTC 02:30，处于高峰中段。
  const wednesdayPeak = Date.UTC(2026, 0, 7, 2, 30)
  const realNow = Date.now
  Date.now = () => wednesdayPeak
  try {
    const deepseekWindows = [
      { id: 'balance-cny', text: '¥110.00', label: 'CNY', kindKey: 'balance' },
      { id: 'granted-cny', text: '¥10.00', label: 'CNY', kindKey: 'granted-balance' },
    ]
    const renderer = createRenderer(async (channel, endpoint) => {
      if (endpoint === 'version') return { ok: true, value: { current: '0.25.0', instanceId: 'x' } }
      if (endpoint === 'quota') {
        return {
          ok: true,
          value: {
            providers: [
              { provider: 'ds-official', displayName: 'DeepSeek 官方', adapted: true, kind: 'deepseek', refreshing: false, status: 'ok', windows: deepseekWindows, fetchedAt: wednesdayPeak },
              { provider: 'kimi-row', displayName: 'Kimi', adapted: true, kind: 'kimi', refreshing: false, status: 'ok', windows: [{ id: 'balance', text: '¥1.00' }], fetchedAt: wednesdayPeak },
            ],
            serverTime: wednesdayPeak,
          },
        }
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })
    await renderer.load()
    await renderer.findButton('额度查询').props.onClick()
    await renderer.flush()

    // 余额行：currency 作 label 与本地化窗口名拼接；赠金 > 0 追加一行。
    const text = renderer.text('settings.section')
    assert.match(text, /CNY · 余额/)
    assert.match(text, /¥110\.00/)
    assert.match(text, /CNY · 赠送余额（未过期）/)
    assert.match(text, /¥10\.00/)
    // 峰谷块只出现在 deepseek 卡上。
    assert.ok(renderer.hasTest('quota-provider-card-ds-official'))
    assert.ok(renderer.hasTest('quota-provider-card-kimi-row'))
    assert.ok(renderer.hasTest('quota-peak-timeline')) // 只有 deepseek 卡渲染峰谷块：全页仅一份（分段数 5 可证）

    // 高峰状态徽标；倒计时指向 12:00 转空闲（90 分钟）。
    const stateNode = renderer.findByTestId('quota-peak-state')
    assert.equal(stateNode.props['data-in-peak'], 'true')
    const nextNode = renderer.findByTestId('quota-peak-next')
    assert.match(String(nextNode.children[0]), /12:00 转空闲（1 小时 30 分钟后）/)
    // 两段式色带（用户点名）：第一段 = 当前时段剩余，第二段 = 下一个相反时段，宽度按实际时长。
    // 周三 10:30 高峰中段：剩余 90 分钟 + 空闲 12-14 的 120 分钟。
    const segments = renderer.findAllByTestIdPrefix('quota-peak-segment-')
    assert.deepEqual(segments.map((segment) => segment.props['data-peak']), ['true', 'false'])
    assert.equal(segments[0].props.style.left, '0%')
    assert.equal(segments[0].props.style.width, '42.8571%') // 90 / 210
    assert.equal(segments[1].props.style.left, '42.8571%')
    assert.equal(segments[1].props.style.width, '57.1429%') // 120 / 210
    // 段内只标「忙时/闲时」短词（精确时刻在倒计时与说明行）。
    assert.deepEqual(segments.map((segment) => String(segment.children[0].children[0])), ['忙时', '闲时'])
    // 左缘「当前」标线取代旧移动圆点（now 起点域下圆点恒在左缘）。
    assert.ok(renderer.hasTest('quota-peak-now'))
    assert.equal(renderer.hasTest('quota-peak-dot'), false)
    assert.equal(renderer.findAllByTestIdPrefix('quota-peak-axis-').length, 0)
    // 卡片内带规则说明行（官方定价页口径：高峰时段不含中国法定节假日，其余时段含节假日全天）。
    assert.match(renderer.text('settings.section'), /空闲时段价格为高峰时段价格的一半。高峰时段：北京时间周一至周五（不含中国法定节假日）09:00–12:00、14:00–18:00；其余时段，包括周末及中国法定节假日全天均为空闲时段。/)
    // 数据覆盖 2026 年（生成表含 2025/2026），故不出现降级提示。
    assert.equal(renderer.hasTest('quota-peak-caption-degraded'), false)

    // 切到周六 15:00 北京时间（UTC 07:00）：全天空闲——单条绿色分段、圆点 62.5%、下一个换挡是周一 09:00。
    Date.now = () => Date.UTC(2026, 0, 10, 7, 0)
    renderer.advanceTimer(30000)
    await renderer.flush()
    assert.equal(renderer.findByTestId('quota-peak-state').props['data-in-peak'], 'false')
    const weekendSegments = renderer.findAllByTestIdPrefix('quota-peak-segment-')
    // 周六 15:00 闲时：第一段跨周末到周一 9 点（93.33%），第二段是周一 9-12 忙时（6.67%，过窄不标字）。
    assert.deepEqual(weekendSegments.map((segment) => segment.props['data-peak']), ['false', 'true'])
    assert.equal(weekendSegments[0].props.style.width, '93.3333%')
    assert.equal(String(weekendSegments[0].children[0].children[0]), '闲时')
    assert.equal(weekendSegments[1].props.style.width, '6.6667%')
    assert.deepEqual(weekendSegments[1].children.filter(Boolean), [])
    assert.match(String(renderer.findByTestId('quota-peak-next').children[0]), /09:00 转高峰（1 天 18 小时后）/)
  } finally {
    Date.now = realNow
  }
})

test('zai-coding-cn card shows its own peak/off-peak timeline (weekdays 14:00–18:00 UTC+8)', async () => {
  // 固定时刻驱动（Date.now 覆盖 + ctx.timer 桩推进）：智谱 GLM Coding Plan 高峰 = 周一至周五
  // 14:00–18:00（北京时间）。场景一：周三 15:00 北京 = UTC 07:00，高峰中段。
  const realNow = Date.now
  Date.now = () => Date.UTC(2026, 0, 7, 7, 0)
  try {
    const wednesdayPeak = Date.UTC(2026, 0, 7, 7, 0)
    const renderer = createRenderer(async (channel, endpoint) => {
      if (endpoint === 'version') return { ok: true, value: { current: '1.3.0', instanceId: 'x' } }
      if (endpoint === 'quota') {
        return {
          ok: true,
          value: {
            providers: [
              { provider: 'zai-row', displayName: '智谱', adapted: true, kind: 'zai-coding-cn', refreshing: false, status: 'ok', windows: [{ id: 'rolling', percent: 11 }], fetchedAt: wednesdayPeak },
              { provider: 'kimi-row', displayName: 'Kimi', adapted: true, kind: 'kimi', refreshing: false, status: 'ok', windows: [{ id: 'balance', text: '¥1.00' }], fetchedAt: wednesdayPeak },
            ],
            serverTime: wednesdayPeak,
          },
        }
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })
    await renderer.load()
    await renderer.findButton('额度查询').props.onClick()
    await renderer.flush()

    // 忙时状态徽标；换挡倒计时指向 18:00 转空闲（3 小时）。
    assert.ok(renderer.hasTest('quota-provider-card-zai-row'))
    assert.equal(renderer.findByTestId('quota-peak-state').props['data-in-peak'], 'true')
    assert.match(String(renderer.findByTestId('quota-peak-next').children[0]), /18:00 转空闲（3 小时后）/)
    // 两段式色带：高峰剩余 180 分钟（13.0435%）+ 闲时到次日 14:00 的 1200 分钟（86.9565%）。
    const segments = renderer.findAllByTestIdPrefix('quota-peak-segment-')
    assert.deepEqual(segments.map((segment) => segment.props['data-peak']), ['true', 'false'])
    assert.equal(segments[0].props.style.width, '13.0435%')
    assert.equal(segments[1].props.style.left, '13.0435%')
    assert.equal(segments[1].props.style.width, '86.9565%')
    assert.deepEqual(segments.map((segment) => String(segment.children[0].children[0])), ['忙时', '闲时'])
    // 规则说明行为 GLM 专属文案（50% 抵扣、14:00–18:00），与 deepseek 说明行同键位不同键。
    assert.match(renderer.text('settings.section'), /非高峰时段模型调用按基础积分的 50% 抵扣。高峰时段：每周一至周五 14:00–18:00（UTC\+8）；其余时间为非高峰时段，周六和周日全天空闲。/)

    // 切到周六 15:00 北京时间（UTC 07:00）：周末全天空闲，下个高峰是周一 14:00。
    Date.now = () => Date.UTC(2026, 0, 10, 7, 0)
    renderer.advanceTimer(30000)
    await renderer.flush()
    assert.equal(renderer.findByTestId('quota-peak-state').props['data-in-peak'], 'false')
    const weekendSegments = renderer.findAllByTestIdPrefix('quota-peak-segment-')
    // 周六 15:00 闲时：第一段跨周末到周一 14 点（2820/3060 = 92.1569%），第二段是周一 14-18 忙时（7.8431%，过窄不标字）。
    assert.deepEqual(weekendSegments.map((segment) => segment.props['data-peak']), ['false', 'true'])
    assert.equal(weekendSegments[0].props.style.width, '92.1569%')
    assert.equal(String(weekendSegments[0].children[0].children[0]), '闲时')
    assert.equal(weekendSegments[1].props.style.width, '7.8431%')
    assert.deepEqual(weekendSegments[1].children.filter(Boolean), [])
    assert.match(String(renderer.findByTestId('quota-peak-next').children[0]), /14:00 转高峰（1 天 23 小时后）/)

    // 切到周三 13:00 北京时间（UTC 05:00）：闲时中段，60 分钟后 14:00 转高峰。
    Date.now = () => Date.UTC(2026, 0, 7, 5, 0)
    renderer.advanceTimer(30000)
    await renderer.flush()
    assert.equal(renderer.findByTestId('quota-peak-state').props['data-in-peak'], 'false')
    const idleSegments = renderer.findAllByTestIdPrefix('quota-peak-segment-')
    assert.deepEqual(idleSegments.map((segment) => segment.props['data-peak']), ['false', 'true'])
    assert.equal(idleSegments[0].props.style.width, '20%') // 60 / 300
    assert.equal(idleSegments[1].props.style.width, '80%') // 240 / 300
    assert.match(String(renderer.findByTestId('quota-peak-next').children[0]), /14:00 转高峰（1 小时后）/)
  } finally {
    Date.now = realNow
  }
})

test('deepseek peak/off-peak treats Chinese public holidays as all-day off-peak (National Day long break)', async () => {
  // 官方口径：高峰 = 周一至周五**不含中国法定节假日**；周末与节假日全天空闲；调休上班的
  // 周末仍算空闲。2026 年国庆 10/1–10/7 连休，且 10/10（周六）是调休上班日。
  // 本用例同时钉住旧实现的一条静默缺陷：长假中段向后扫 7 天取不到任何翻转，倒计时整块消失。
  const realNow = Date.now
  try {
    const quarantine = async (ms) => {
      Date.now = () => ms
      const renderer = createRenderer(async (channel, endpoint) => {
        if (endpoint === 'version') return { ok: true, value: { current: '1.10.0', instanceId: 'x' } }
        if (endpoint === 'quota') {
          return {
            ok: true,
            value: {
              providers: [{ provider: 'ds-official', displayName: 'DeepSeek 官方', adapted: true, kind: 'deepseek', refreshing: false, status: 'ok', windows: [{ id: 'balance-cny', text: '¥110.00', label: 'CNY', kindKey: 'balance' }], fetchedAt: ms }],
              serverTime: ms,
            },
          }
        }
        throw new Error(`unexpected endpoint ${endpoint}`)
      })
      await renderer.load()
      await renderer.findButton('额度查询').props.onClick()
      await renderer.flush()
      return renderer
    }

    // ① 国庆当天（2026-10-01 周四 11:00 北京 = UTC 03:00）：工作日但属法定节假日 → 空闲。
    //    旧实现只看星期，这里会是高峰。
    const holiday = await quarantine(Date.UTC(2026, 9, 1, 3, 0))
    assert.equal(holiday.findByTestId('quota-peak-state').props['data-in-peak'], 'false')
    // 状态徽标是普通空闲文案（假期名徽标已随月历设置一并取消：节假日只进判定层，不做专门显示）。
    assert.match(holiday.text('settings.section'), /当前空闲时段 · 半价计费/)
    // 下一次换挡是 10/8（周四）09:00 转高峰——假期结束后的首个工作日高峰边界。
    assert.match(String(holiday.findByTestId('quota-peak-next').children[0]), /09:00 转高峰（6 天 22 小时后）/)

    // ② 长假中段（2026-10-04 周日 12:00 北京 = UTC 04:00）：倒计时**必须仍然存在**。
    //    这是旧实现（dayOffset <= 6 的魔法上界）会静默丢失换挡行的场景。
    const midBreak = await quarantine(Date.UTC(2026, 9, 4, 4, 0))
    assert.equal(midBreak.findByTestId('quota-peak-state').props['data-in-peak'], 'false')
    assert.ok(midBreak.hasTest('quota-peak-next'), 'long holiday must still render the next switch-over line')
    assert.match(String(midBreak.findByTestId('quota-peak-next').children[0]), /09:00 转高峰/)

    // ③ 调休上班的周六（2026-10-10 = UTC 02:00）：仍为全天空闲（不因「上班」转忙时）。
    const makeupSaturday = await quarantine(Date.UTC(2026, 9, 10, 2, 0))
    assert.equal(makeupSaturday.findByTestId('quota-peak-state').props['data-in-peak'], 'false')

    // ④ 假期前一工作日（2026-09-30 周三 15:00 = UTC 07:00）：仍按分钟区间判高峰，
    //    证明节假日维度没有把普通工作日的判定一起改掉。
    const beforeHoliday = await quarantine(Date.UTC(2026, 8, 30, 7, 0))
    assert.equal(beforeHoliday.findByTestId('quota-peak-state').props['data-in-peak'], 'true')

    // ⑤ 2027 年数据已入表（上游 2026-11 发布）：春节假期中的周一（2027-02-08 11:00 北京）
    //    应为空闲，且不出现降级提示；调休上班的周日（2027-02-14）仍为全天空闲。
    const spring2027 = await quarantine(Date.UTC(2027, 1, 8, 3, 0))
    assert.equal(spring2027.findByTestId('quota-peak-state').props['data-in-peak'], 'false')
    assert.equal(spring2027.hasTest('quota-peak-caption-degraded'), false)
    const makeupSunday2027 = await quarantine(Date.UTC(2027, 1, 14, 2, 0))
    assert.equal(makeupSunday2027.findByTestId('quota-peak-state').props['data-in-peak'], 'false')

    // ⑥ 数据未覆盖年份（2028-01-03 周一 11:00 北京 = UTC 03:00）：退回纯星期判定（高峰），
    //    并显示降级提示——绝不静默把「没数据」当成「没假期」。
    const uncovered = await quarantine(Date.UTC(2028, 0, 3, 3, 0))
    assert.equal(uncovered.findByTestId('quota-peak-state').props['data-in-peak'], 'true')
    const degraded = uncovered.findByTestId('quota-peak-caption-degraded')
    assert.match(String(degraded.children[0]), /暂未收录 2028 年的中国法定节假日安排/)
    // 降级文案必须带处置指引：出现即 ≈ 用户插件过期，更新是唯一自助 remedy。
    assert.match(String(degraded.children[0]), /更新插件后即可自动收录当年安排/)
  } finally {
    Date.now = realNow
  }
})

test('zai-coding-cn is unaffected by Chinese public holidays (weekday-only rule)', async () => {
  // GLM Coding Plan 官方口径只看星期（周一至周五 14:00–18:00），**没有**节假日一说。
  // 两家共用判定助手，所以这条对照用例是防止「节假日」被误扩到 GLM 的护栏。
  const realNow = Date.now
  Date.now = () => Date.UTC(2026, 9, 1, 7, 0) // 2026-10-01 周四 15:00 北京（国庆当天）
  try {
    const renderer = createRenderer(async (channel, endpoint) => {
      if (endpoint === 'version') return { ok: true, value: { current: '1.10.0', instanceId: 'x' } }
      if (endpoint === 'quota') {
        return {
          ok: true,
          value: {
            providers: [{ provider: 'zai-row', displayName: '智谱', adapted: true, kind: 'zai-coding-cn', refreshing: false, status: 'ok', windows: [{ id: 'rolling', percent: 11 }], fetchedAt: Date.now() }],
            serverTime: Date.now(),
          },
        }
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })
    await renderer.load()
    await renderer.findButton('额度查询').props.onClick()
    await renderer.flush()
    // 国庆当天 15:00 落在 GLM 的高峰区间内 → 仍判高峰；且全程不出现任何节假日语境。
    assert.equal(renderer.findByTestId('quota-peak-state').props['data-in-peak'], 'true')
    assert.doesNotMatch(renderer.text('settings.section'), /假期/)
    assert.equal(renderer.hasTest('quota-peak-caption-degraded'), false)
  } finally {
    Date.now = realNow
  }
})

test('quota card header has a refresh icon that forces per-provider refresh', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const refreshCalls = []
  let quotaCalls = 0
  let refreshing = false
  let pendingSettle = false
  let percent = 5
  const buildQuotaResponse = () => ({
    ok: true,
    value: {
      serverTime: Date.now(),
      providers: [
        { provider: 'zai-coding-cn', displayName: 'zai-coding-cn', adapted: true, kind: 'zai-coding-cn', refreshing, status: 'ok',
          windows: [{ id: 'rolling', percent }], fetchedAt: Date.now() },
      ],
    },
  })
  let quotaResponse = buildQuotaResponse()
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') {
      quotaCalls += 1
      // 手动刷新后的第一次快照仍在途；下一次快照视为上游落定（窗口数值变化可断言）。
      if (pendingSettle) {
        pendingSettle = false
      } else if (refreshing) {
        refreshing = false
        percent = 9
      }
      quotaResponse = buildQuotaResponse()
      return quotaResponse
    }
    if (endpoint === 'quota-refresh') {
      refreshCalls.push(payload)
      refreshing = true
      pendingSettle = true
      quotaResponse = buildQuotaResponse()
      return { ok: true }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /滚动 5 小时.*5%/)

  // 图标在更新时间之前，aria 标记为「刷新」，默认可点；排序模式未开启时头部无 ↑↓（v0.25 收起式排序）。
  const cardRoot = renderer.findByTestId('quota-provider-card-zai-coding-cn')
  const rightCluster = cardRoot.children[0].children[1]
  assert.equal(rightCluster.children[0].props['data-testid'], 'quota-refresh-zai-coding-cn')
  assert.equal(rightCluster.children[0].props['aria-label'], '刷新')
  assert.equal(rightCluster.children[0].props.disabled, false)
  assert.equal(rightCluster.children[1].props['data-testid'], 'quota-enabled-zai-coding-cn')
  assert.equal(rightCluster.children[2].children[0].props['data-testid'], 'quota-actions-zai-coding-cn')
  assert.match(nodeText(cardRoot.children[1]), /更新于/)
  assert.equal(renderer.hasTest('quota-move-up-zai-coding-cn'), false)

  // 点击：发起 quota-refresh 并立即补拉快照；在途期间图标置灰防重入。
  const initialQuotaCalls = quotaCalls
  renderer.findByTestId('quota-refresh-zai-coding-cn').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.deepEqual(refreshCalls, [{ provider: 'zai-coding-cn' }])
  assert.ok(quotaCalls > initialQuotaCalls)
  assert.equal(renderer.findByTestId('quota-refresh-zai-coding-cn').props.disabled, false, 'in-flight refresh keeps keyboard focus')
  assert.equal(renderer.findByTestId('quota-refresh-zai-coding-cn').props['aria-disabled'], 'true')

  // 落定接续（fetchQuotaSnapshot 的 settle 补拉）接住上游结果：窗口数值更新、图标恢复可点；
  // 上游落定后 settle 链自动终止，不再有悬空定时器。
  await renderer.advanceTimer(800)
  assert.match(renderer.text('settings.section'), /滚动 5 小时.*9%/)
  assert.equal(renderer.findByTestId('quota-refresh-zai-coding-cn').props.disabled, false)
})

test('quota card falls back to type-level window labels and localizes stable error codes', async () => {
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
              // 未登记的窗口形状：完整 id 未命中词典 → 类型前缀（tokens-limit/credit-limit）兜底，绝不直出原始 id。
              provider: 'zai-coding-cn', displayName: 'zai-coding-cn', adapted: true, kind: 'zai-coding-cn', refreshing: false, status: 'ok',
              windows: [
                { id: 'tokens-limit-u9-n2', percent: 30 },
                { id: 'credit-limit-u2-n1', percent: 10, resetsAt: new Date(Date.now() + 3600_000).toISOString() },
              ],
              fetchedAt: Date.now(),
            },
            {
              // 重试耗尽的瞬时网络错误：错误码必须有本地化文案，不再落进「未知错误」。
              provider: 'openrouter', displayName: 'openrouter', adapted: true, kind: 'openrouter', refreshing: false, status: 'error', errorCode: 'network-transient',
            },
          ],
        },
      }
    }
    if (endpoint === 'quota-refresh') return { ok: false, error: 'not-adapted' }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const text = renderer.text('settings.section')
  assert.match(text, /Token 额度.*30%/)
  assert.match(text, /点数额度.*10%/)
  assert.doesNotMatch(text, /tokens-limit-u9-n2/)
  assert.doesNotMatch(text, /credit-limit-u2-n1/)
  assert.match(text, /网络不稳定（已自动重试）/)

  // 卡片渠道名前有厂家小图标：与对话框同源解析，档位决定渲染路径。
  // zhipu 是彩色档（background-image 原样上品牌色）；openrouter 是 mono 档（mask + currentColor）。
  const zaiIcon = renderer.findByTestId('quota-provider-icon-zai-coding-cn')
  assert.equal(zaiIcon.props['data-dshsvc-model-icon'], 'zhipu', 'card icon resolves the provider slug')
  assert.ok(String(zaiIcon.props.style.backgroundImage).startsWith('url("data:image/svg+xml,'), 'color-tier card icon uses background-image')
  assert.equal(zaiIcon.props.style.backgroundRepeat, 'no-repeat')
  const openrouterIcon = renderer.findByTestId('quota-provider-icon-openrouter')
  assert.equal(openrouterIcon.props['data-dshsvc-model-icon'], 'openrouter')
  assert.ok(String(openrouterIcon.props.style.WebkitMask).startsWith('url("data:image/svg+xml,'), 'mono card icon uses the mask data-URI')
  assert.equal(openrouterIcon.props.style.backgroundColor, 'currentColor', 'mono card icon follows the theme text colour')

  // 卡片图标与对话框同受 modelProviderIcons 开关管辖：关闭即全量摘除（不留卡片半截装饰），
  // 重新打开立即回来。这是验收标准「关闭即全量摘除」在卡片这条新增渲染路径上的落实。
  await renderer.setFeature('modelProviderIcons', false)
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-provider-icon-zai-coding-cn'), false, 'disabling the feature removes the color-tier card icon')
  assert.equal(renderer.hasTest('quota-provider-icon-openrouter'), false, 'disabling the feature removes the mono card icon')
  assert.ok(renderer.hasTest('quota-provider-card-zai-coding-cn'), 'the card itself must stay rendered — only the icon is gated')
  await renderer.setFeature('modelProviderIcons', true)
  await renderer.flush()
  assert.ok(renderer.hasTest('quota-provider-icon-zai-coding-cn'), 're-enabling restores the card icon')
  assert.ok(renderer.hasTest('quota-provider-icon-openrouter'), 're-enabling restores the mono card icon')

  // quota-refresh 拒绝（not-adapted）也走词典，不再直出原始键名 quota.unadapted。
  renderer.findByTestId('quota-refresh-zai-coding-cn').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /未适配/)
  assert.doesNotMatch(renderer.text('settings.section'), /quota\.unadapted/)
})

test('quota auto and hidden polling request only running-session providers while the quota page requests all providers', async () => {
  const storeA = {
    getSnapshot: () => ({ current: { provider: 'opencode-go' } }),
    subscribe: () => () => {},
  }
  const storeB = {
    getSnapshot: () => ({ current: { provider: 'openrouter' } }),
    subscribe: () => () => {},
  }
  const modelDirectories = {
    directoryFor(sessionId) {
      return { store: sessionId === 'running-b' ? storeB : storeA, load: () => Promise.resolve() }
    },
  }
  const quotaPayloads = []
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') {
      quotaPayloads.push(payload)
      return { ok: true, value: { serverTime: Date.now(), providers: [] } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories })
  renderer.setSessions({
    'running-a': { id: 'running-a', running: true },
    'running-b': { id: 'running-b', running: true },
    idle: { id: 'idle', running: false },
  })
  await renderer.load()
  await renderer.flush()
  assert.ok(quotaPayloads.some((payload) => Array.isArray(payload.providers) && payload.providers.includes('opencode-go')))
  assert.ok(quotaPayloads.some((payload) => Array.isArray(payload.providers) && payload.providers.includes('openrouter')))
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  assert.ok(quotaPayloads.some((payload) => payload.scope === 'all'))
})

test('quota queries are manual-only: no periodic timer is ever armed, and a running session does not start one', async () => {
  class FakeMutationObserver {
    constructor() {}
    observe() {}
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    visibilityState: 'hidden',
    addEventListener() {},
    removeEventListener() {},
  }
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const directoryStore = { getSnapshot: () => ({ current: { provider: 'opencode-go' } }), subscribe: () => () => {} }
  let quotaCalls = 0
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') {
      quotaCalls += 1
      return { ok: true, value: { serverTime: Date.now(), providers: [{ provider: 'opencode-go', displayName: 'opencode-go', adapted: true, kind: 'opencode-go', refreshing: false, status: 'ok', windows: [], fetchedAt: Date.now() }] } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories: { directoryFor: () => ({ store: directoryStore, load: () => Promise.resolve() }) } })
  try {
    await renderer.load()
    await renderer.flush()
    await renderer.findButton('额度查询').props.onClick()
    await renderer.flush()
    // 页面挂载只拉一次快照，不排任何周期定时器。
    const afterOpen = quotaCalls
    assert.ok(afterOpen >= 1, 'opening the quota page must fetch a snapshot once')
    assert.equal(renderer.pendingTimerDelays().some((delay) => delay >= 60000), false, 'no polling timer may be armed')

    // 关闭设置页，只留下会话圆环表面：不排周期表，时间流逝也没有任何外呼。
    renderer.unmount('settings.section')
    await renderer.flush()
    const callsBeforeHiddenIdle = quotaCalls
    assert.equal(renderer.pendingTimerDelays().some((delay) => delay >= 60000), false, 'unmounting must not arm a polling timer')
    assert.equal(quotaCalls, callsBeforeHiddenIdle, 'no background period may fire')

    // agent 启动也不会拉起周期：会话活跃只服务任务通知与活跃供应商集合。
    renderer.setSessions({ s1: { id: 's1', displayTitle: '后台 agent', running: true } })
    await renderer.flush()
    assert.equal(renderer.pendingTimerDelays().some((delay) => delay >= 60000), false, 'a running session must not arm a polling timer')
    assert.equal(quotaCalls, callsBeforeHiddenIdle, 'a running session must not trigger a quota RPC')
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})

test('settings nav rows get icon markers by localized label and follow text changes', async () => {
  function navButton(text) {
    return {
      textContent: text,
      attrs: new Set(),
      setAttribute(name) { this.attrs.add(name) },
      removeAttribute(name) { this.attrs.delete(name) },
    }
  }
  const navButtons = [
    navButton('服务控制'),
    navButton('额度查询'),
    navButton('重启'),
    navButton('子代理'),
    navButton('通用设置'),
  ]
  const nav = { querySelectorAll(selector) { return selector === 'button' ? navButtons : [] } }

  function assertMarked(button, attr) {
    assert.equal(button.attrs.has(attr), true)
  }
  const observers = []
  const injectedStyles = []
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this) }
    observe(target, options) { this.target = target; this.options = options }
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    body: {},
    head: { appendChild(el) { injectedStyles.push(el.textContent) } },
    // dataset 必须有：插件给注入的样式表打 data-plugin 归属标记（0.1.6-alpha.2 起加载器
    // 按该标记移除样式），缺了会让样式注入分支抛错、样式表静默不进 injectedStyles。
    createElement() { return { dataset: {} } },
    querySelector(selector) { return selector === '[role="dialog"] nav' ? nav : null },
    querySelectorAll(selector) {
      if (selector === '[role="dialog"] nav button') return navButtons
      const name = selector.slice(1, -1)
      return navButtons.filter((button) => button.attrs.has(name))
    },
    addEventListener() {},
    removeEventListener() {},
  }
  try {
    const renderer = createRenderer(async (channel, endpoint) => {
      assert.equal(channel, '/dsh-service')
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })
    await renderer.load()

    // 首次同步：各行按本地化文案命中并打标；无关行不打。
    // v0.39：技能/子代理左列入口撤销后，只剩四个标记行；「子代理」是无关行不打标。
    const bodyObserver = observers.find((observer) => observer.target === globalThis.document.body && observer.options?.characterData !== true)
    const navObserver = observers.find((observer) => observer.target === nav)
    assert.ok(bodyObserver, 'expected body observer for settings nav discovery')
    assert.ok(navObserver, 'expected scoped settings nav observer')
    assert.deepEqual(bodyObserver.options, { childList: true, subtree: true }, 'settings nav discovery should ignore chat text mutations')
    assert.deepEqual(navObserver.options, { childList: true, subtree: true, characterData: true }, 'localized text changes stay scoped to settings nav')
    assertMarked(navButtons[0], 'data-dsh-service-nav')
    assertMarked(navButtons[1], 'data-dsh-service-quota-nav')
    assertMarked(navButtons[2], 'data-dsh-service-restart-nav')
    assert.equal(navButtons[3].attrs.size, 0)
    assert.equal(navButtons[4].attrs.size, 0)

    // 外壳重渲染（观察器重跑 sync）：文案未变则标记幂等保留。
    navObserver.callback([], undefined)
    assertMarked(navButtons[0], 'data-dsh-service-nav')
    assertMarked(navButtons[1], 'data-dsh-service-quota-nav')

    // 文案不再匹配（行消失/换名）：标记被摘除，不会残留到别的行。
    navButtons[2].textContent = '别人的同名行'
    for (const observer of observers) observer.callback([], undefined)
    assert.equal(navButtons[2].attrs.size, 0)

    // CSS 已随 load 注入：回退方案（官方槽不可用/未渲染时）必须齐全——
    // 直子形态与 alpha.3 的 navIcon 包裹层形态各一条，且都带 official-icon 开关
    // （行上有 data-dshsvc-official-icon 时这些规则不参与，由官方图标承接）。
    const sheet = injectedStyles.join('')
    const fallback = (attr) => '[' + attr + ']:not([data-dshsvc-official-icon])'
    assert.ok(sheet.includes(fallback('data-dsh-service-nav') + '>svg:first-child'), 'legacy gear-hiding rule missing')
    for (const attr of ['data-dsh-service-nav', 'data-dsh-service-quota-nav', 'data-dsh-service-models-nav', 'data-dsh-service-restart-nav', 'data-dsh-service-sessions-nav']) {
      assert.ok(sheet.includes(fallback(attr) + ' [class*="navIcon"]'), attr + ' wrapper rule missing')
      assert.ok(sheet.includes(fallback(attr) + '::before'), attr + ' icon rule missing')
    // 行内出现我们注册的官方 svg 时，行上打开关；CSS 回退规则据此让位（老宿主无该 svg）。
    const officialRow = navButton('服务控制')
    officialRow.querySelector = (selector) => (selector === 'svg[data-dshsvc-official-icon]' ? {} : null)
    navButtons.push(officialRow)
    navObserver.callback([], undefined)
    assert.ok(officialRow.attrs.has('data-dshsvc-official-icon'), 'the row must switch to the official icon when our svg rendered')
    assert.equal(navButtons[0].attrs.has('data-dshsvc-official-icon'), false, 'rows without the official svg keep the CSS fallback')
    }
    assert.ok(sheet.includes('mask:url("data:image/svg+xml,'), 'mask data URI missing')
    // 回退规则不得无条件命中（否则官方槽渲染出的图标会被一起藏掉）
    assert.equal(sheet.includes('[data-dsh-service-nav] [class*="navIcon"]{display:none}'), false, 'fallback must be gated by the official-icon switch')
    assert.ok(sheet.includes('%3Cg transform=%27scale(0.66666667)%27 stroke-width=%272.25%27'), 'service mask fits its 36-unit paths into the legacy 24-unit canvas')
    assert.ok(sheet.includes('transform=%27rotate(180 18 18)%27'), 'service mask must include both halves')
    // 撤销入口的选择器不残留。
    assert.equal(sheet.includes('data-dsh-service-skills-nav'), false, 'skills nav selector must be gone')
    assert.equal(sheet.includes('data-dsh-service-subagent-nav'), false, 'subagent nav selector must be gone')
    // v0.39 令牌链铁律二：主题相关令牌必须锚在 body（:root 上声明的 var() 链会在根元素
    // 被浅色值定格，暗色覆盖失效——真机翻过车）。几何令牌（静态）不受此限。
    // 内容画布浅色 = 固定浅灰（用户点名：内容区灰色），深色 = 别名优先的暗底。
    assert.ok(sheet.includes('body{--dsh-svc-page-bg:#f4f5f7'), 'light theme tokens must anchor on body')
    assert.ok(sheet.includes('body[data-ds-dark-theme]{--dsh-svc-page-bg:var(--dsw-alias-bg-layer-1,#17181c)'), 'dark theme tokens must re-anchor on body')
    // Both activity legends share a neutral empty cell and four increasingly dark greens.
    assert.ok(sheet.includes('body[data-ds-dark-theme] [data-dshsvc-root]{--dsh-svc-git-0:#393d45;--dsh-svc-git-1:#9dd7ac;--dsh-svc-git-2:#6fc887;--dsh-svc-git-3:#41b963;--dsh-svc-git-4:#30914c}'), 'dark activity colors must run from light to dark')
    assert.ok(sheet.includes('body{--dsh-svc-surface-bg:var(--dsh-svc-card-bg)'), 'compat alias chain must anchor on body')
    assert.ok(sheet.includes('body{--dsh-svc-card-bg:#e6e9ef}') && sheet.includes('body[data-ds-dark-theme]{--dsh-svc-card-bg:#25272d}'), 'card tint must use distinct light gray in light theme and soft elevated charcoal gray in dark theme')
    assert.ok(sheet.includes('--dsh-svc-raised-bg:#eff1f5') && sheet.includes('--dsh-svc-raised-bg:#2e3138'), 'raised card surfaces must keep clear two-tier gray contrast in both themes')
    assert.ok(sheet.includes('[data-dshsvc-root],[data-testid="features-groups-root"]{--dsw-alias-label-primary:#16191f'), 'light theme text contrast must be calibrated inside plugin scope')
    assert.ok(sheet.includes('body[data-ds-dark-theme] [data-dshsvc-root],body[data-ds-dark-theme] [data-testid="features-groups-root"]{--dsw-alias-label-primary:#f2f4f8'), 'dark theme text contrast must be calibrated inside plugin scope')
    assert.equal(/:root\{--dsh-svc-(page|content|raised|text|border|surface|tab-active)/.test(sheet), false, 'theme tokens must not be declared on :root')
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
  }
})

test('classic-kind credential rows keep the API-key label while cliproxy uses the management-key one', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') return { ok: true, value: { providers: [{
      provider: 'or', displayName: 'OR', adapted: true, kind: 'openrouter', kindSource: 'config',
      refreshing: false, status: 'unconfigured', errorCode: 'credential-missing', nextAllowedAt: Date.now() - 1,
      credentialHints: [{ name: 'OPENROUTER_API_KEY', configured: false }],
    }], serverTime: Date.now() } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  // v0.39：凭据入口在折叠的「配置」区，先展开 or 卡。
  await openQuotaCardConfig(renderer, 'or')
  await renderer.flush()
  // 经典 kind 的凭据确实是 API key，文案保持「填写 API 密钥」。
  assert.equal(renderer.findByTestId('quota-cred-edit-or').children.join(''), '填写 API 密钥')
})

test('clearing a stored credential requires a second confirming click', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const rpcLog = []
  const buildProviders = () => [{
    provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config', credentialEntryKey: 'editManagement',
    refreshing: false, status: 'unconfigured', errorCode: 'credential-missing', nextAllowedAt: Date.now() - 1,
    credentialHints: [{ name: 'CPA_MANAGEMENT_KEY', configured: true }],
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
    if (endpoint === 'quota-credential-unset') return { ok: true }
    if (endpoint === 'quota-refresh') return { ok: true }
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
  // 已配置槽位 → 出现「清除已存」；第一击只武装（文案切换为确认态），不发任何 RPC。
  const clearButton = renderer.findByTestId('quota-cred-clear')
  assert.equal(clearButton.children.join(''), '清除已存')
  clearButton.props.onClick()
  await renderer.flush()
  assert.equal(rpcLog.some(([endpoint]) => endpoint === 'quota-credential-unset'), false)
  assert.equal(renderer.findByTestId('quota-cred-clear').children.join(''), '再次点击清除')
  // 第二击才真正下发清除，并随后强制重拉。
  renderer.findByTestId('quota-cred-clear').props.onClick()
  await renderer.flush()
  const unsetCall = rpcLog.find(([endpoint]) => endpoint === 'quota-credential-unset')
  assert.deepEqual(unsetCall[1], { provider: 'cpa', name: 'CPA_MANAGEMENT_KEY', preview: true })
  assert.ok(rpcLog.filter(([endpoint]) => endpoint === 'quota').length >= 2)
  assert.equal(rpcLog.some(([endpoint]) => endpoint === 'quota-refresh'), false)
})

test('a configured row keeps the credential entry so the stored secret can be rotated', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  const rpcLog = []
  const buildProviders = () => [{
    provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config', credentialEntryKey: 'editManagement',
    refreshing: false, status: 'ok', fetchedAt: Date.now(), windows: [],
    // 查询成功、凭据已配置：宿主照样下发线索（入口常驻），用户才能轮换密钥或换账号。
    credentialHints: [{ name: 'CPA_MANAGEMENT_KEY', configured: true, source: 'file', writable: true }],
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
    if (endpoint === 'quota-credential-set') return { ok: true }
    if (endpoint === 'quota-refresh') return { ok: true }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  await openQuotaCardConfig(renderer, 'cpa')
  await renderer.flush()
  // 已配置行不再隐藏入口：文案换成「修改凭据（已配置）」，进去能覆盖也能清除。
  assert.equal(renderer.findByTestId('quota-cred-edit-cpa').children.join(''), '修改凭据（已配置）')
  renderer.findByTestId('quota-cred-edit-cpa').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('quota-cred-clear').children.join(''), '清除已存')
  const input = renderer.findByTestId('quota-cred-input-value')
  input.props.onChange({ target: { value: 'rotated-key' } })
  await renderer.flush()
  renderer.findByTestId('quota-cred-save').props.onClick()
  await renderer.flush()
  const setCall = rpcLog.find(([endpoint]) => endpoint === 'quota-credential-set')
  assert.deepEqual(setCall[1], { provider: 'cpa', name: 'CPA_MANAGEMENT_KEY', value: 'rotated-key', preview: true })
})

const quotaGrantRow = (state, independent = false) => ({
  provider: 'cpa', displayName: 'CPA', adapted: true, enabled: true, kind: 'cliproxy', kindSource: 'config',
  refreshing: false, status: state === 'granted' ? 'ok' : 'unconfigured', errorCode: state === 'granted' ? undefined : 'credential-missing',
  credentialEntryKey: 'editManagement', credentialHints: [{ name: 'CPA_MANAGEMENT_KEY', configured: true, writable: true }],
  grant: { state, provider: 'cpa', ref: independent ? 'CPA_DEDICATED_REF' : 'CPA_MANAGEMENT_KEY', target: `https://api.example.test/#credential-target=${'a'.repeat(64)},https://console.example.test/path/#credential-target=${'b'.repeat(64)}`, kind: 'cliproxy', independent },
})

test('quota authorization uses the previewed credential scope and can be revoked and granted again', async () => {
  let grantState = 'required'
  let grantIndependent = false
  const rpcLog = []
    const makeRenderer = () => createRenderer(async (channel, endpoint, payload) => {
      rpcLog.push([endpoint, payload])
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
      if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
      if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
      if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
      if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
      if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
      if (endpoint === 'quota') return { ok: true, value: { providers: [quotaGrantRow(grantState, grantIndependent)], serverTime: Date.now() } }
      if (endpoint === 'quota-grant') {
        assert.deepEqual(payload, { provider: 'cpa', scope: { purpose: 'quota', provider: 'cpa', ref: 'CPA_MANAGEMENT_KEY', target: quotaGrantRow('required').grant.target, kind: 'cliproxy' } })
        grantState = 'granted'
        return { ok: true }
      }
      if (endpoint === 'quota-grant-revoke') {
        assert.deepEqual(payload, { provider: 'cpa' })
        grantState = 'required'
        return { ok: true }
      }
      if (endpoint === 'quota-refresh') return { ok: true }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })
    const renderer = makeRenderer()
    await renderer.load()
    await renderer.findButton('额度查询').props.onClick()
    await renderer.flush()
    assert.equal(renderer.findByTestId('quota-grant-state-cpa').children.join(''), '未启用')
    assert.equal(renderer.hasTest('quota-error-cpa'), false)
    assert.equal(renderer.hasTest('quota-enabled-cpa'), false)
    assert.equal(renderer.hasTest('quota-refresh-cpa'), false)
    assert.equal(renderer.hasTest('quota-grant-allow-cpa'), true)
    assert.equal(renderer.hasTest('quota-cred-independent-cpa'), false)
    renderer.findByTestId('quota-grant-allow-cpa').props.onClick()
    await renderer.flush()
    assert.match(renderer.findByTestId('quota-grant-state-cpa').children.join(''), /使用.*CPA_MANAGEMENT_KEY.*https:\/\/api\.example\.test.*自动刷新/)
    assert.equal(renderer.hasTest('quota-cred-independent-cpa'), true)
    renderer.findByTestId('quota-grant-cancel-cpa').props.onClick()
    await renderer.flush()
    assert.equal(rpcLog.some(([endpoint]) => endpoint === 'quota-grant'), false)
    await openQuotaCardConfig(renderer, 'cpa')
    await renderer.flush()
    assert.match(renderer.findByTestId('quota-grant-state-cpa').children.join(''), /未启用/)
    assert.match(renderer.text(), /修改凭据（已配置）/, 'existing credential remains editable before authorization')
    renderer.findByTestId('quota-grant-allow-cpa').props.onClick()
    await renderer.flush()
    renderer.findByTestId('quota-grant-confirm-cpa').props.onClick()
    await settle(renderer)
    assert.equal(rpcLog.filter(([endpoint]) => endpoint === 'quota-grant').length, 1)
    assert.match(renderer.findByTestId('quota-grant-state-cpa').children.join(''), /CPA_MANAGEMENT_KEY.*api\.example\.test.*共享凭据/)
    assert.match(renderer.findByTestId('quota-grant-state-cpa').children.join(''), /https:\/\/api\.example\.test, https:\/\/console\.example\.test · 共享凭据/)
    assert.doesNotMatch(renderer.findByTestId('quota-grant-state-cpa').children.join(''), /credential-target|aaaaaaaa|bbbbbbbb|\/path/)
    assert.equal(renderer.hasTest('quota-cred-independent-cpa'), true)
    const revoke = renderer.findByTestId('quota-grant-revoke-cpa')
    revoke.props.onClick()
    await renderer.flush()
    assert.equal(rpcLog.filter(([endpoint]) => endpoint === 'quota-grant-revoke').length, 0)
    assert.equal(renderer.findByTestId('quota-grant-revoke-cpa').children.join(''), '确认停用查询')
    renderer.findByTestId('quota-grant-revoke-cancel-cpa').props.onClick()
    await renderer.flush()
    assert.equal(renderer.findByTestId('quota-grant-revoke-cpa').children.join(''), '停用查询')
    renderer.findByTestId('quota-grant-revoke-cpa').props.onClick()
    await renderer.flush()
    renderer.findByTestId('quota-grant-revoke-cpa').props.onClick()
    await settle(renderer)
    assert.equal(rpcLog.filter(([endpoint]) => endpoint === 'quota-grant-revoke').length, 1)
    assert.ok(rpcLog.some(([endpoint]) => endpoint === 'quota'), 'revocation refreshes without querying upstream')
    assert.equal(renderer.hasTest('quota-grant-allow-cpa'), true)
    renderer.findByTestId('quota-grant-allow-cpa').props.onClick()
    await renderer.flush()
    renderer.findByTestId('quota-grant-confirm-cpa').props.onClick()
    await settle(renderer)
    assert.equal(rpcLog.filter(([endpoint]) => endpoint === 'quota-grant').length, 2)
    renderer.disposeFactory()
    const reopened = makeRenderer()
    await reopened.load()
    await reopened.findButton('额度查询').props.onClick()
    await settle(reopened)
    assert.equal(reopened.hasTest('quota-grant-cpa'), false)
    assert.equal(rpcLog.filter(([endpoint]) => endpoint === 'quota-grant').length, 2)
    reopened.disposeFactory()
})

test('a previewed authorization stays available when legacy credential hints are empty', async () => {
  const grants = []
  const renderer = createRenderer(async (_channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    if (endpoint === 'quota') {
      const row = quotaGrantRow(grants.length === 0 ? 'required' : 'granted', true)
      row.grant.generation = 4
      return { ok: true, value: { providers: [{ ...row, credentialHints: [] }], serverTime: Date.now() } }
    }
    if (endpoint === 'quota-grant') { grants.push(payload); return { ok: true } }
    if (endpoint === 'quota-refresh') return { ok: true }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await settle(renderer)
  await openQuotaCardConfig(renderer, 'cpa')
  await settle(renderer)
  assert.equal(renderer.hasTest('quota-cred-edit-cpa'), true)
  renderer.findByTestId('quota-grant-allow-cpa').props.onClick()
  await renderer.flush()
  assert.match(renderer.findByTestId('quota-grant-state-cpa').children.join(''), /CPA_DEDICATED_REF.*https:\/\/api\.example\.test/)
  assert.doesNotMatch(renderer.findByTestId('quota-grant-state-cpa').children.join(''), /credential-target|aaaaaaaa/)
  renderer.findByTestId('quota-grant-confirm-cpa').props.onClick()
  await settle(renderer)
  assert.deepEqual(grants[0], { provider: 'cpa', scope: { purpose: 'quota', provider: 'cpa', ref: 'CPA_DEDICATED_REF', target: quotaGrantRow('required').grant.target, kind: 'cliproxy', generation: 4 } })
  renderer.disposeFactory()
})

test('quota credential saves default to an independent reference and shared updates require confirmation', async () => {
  let grantState = 'granted'
  let grantIndependent = false
  const rpcLog = []
    const renderer = createRenderer(async (_channel, endpoint, payload) => {
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
      if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
      if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
      if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
      if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
      if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
      if (endpoint === 'quota') return { ok: true, value: { providers: [quotaGrantRow(grantState, grantIndependent)], serverTime: Date.now() } }
      if (endpoint === 'quota-credential-set') {
        rpcLog.push(payload)
        if (payload.confirm === true) { grantState = 'required'; return { ok: true, value: { ref: 'CPA_SHARED_REF', shared: true } } }
        if (payload.shared === true) return { ok: true, value: { ref: 'CPA_SHARED_REF', requiresConfirm: true, planId: 'set-plan', shared: true, users: [{ kind: 'model', label: '主力渠道', scope: 'provider:cpa' }, { kind: 'quota', label: 'CPA 额度' }], externalConsumersUnknown: true } }
        grantIndependent = true
        grantState = 'required'
        return { ok: true, value: { ref: 'CPA_DEDICATED_REF', shared: false } }
      }
      if (endpoint === 'quota-refresh') return { ok: true }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })
    await renderer.load()
    await renderer.findButton('额度查询').props.onClick()
    await renderer.flush()
    await openQuotaCardConfig(renderer, 'cpa')
    await renderer.flush()
    renderer.findByTestId('quota-cred-independent-cpa').props.onClick()
    await renderer.flush()
    assert.match(renderer.text(), /默认写入额度查询专用凭据/)
    assert.equal(renderer.findByTestId('quota-cred-shared').props.checked, false)
    renderer.findByTestId('quota-cred-input-value').props.onChange({ target: { value: 'dedicated-secret' } })
    await renderer.flush()
    renderer.findByTestId('quota-cred-save').props.onClick()
    await settle(renderer)
    assert.deepEqual(rpcLog[0], { provider: 'cpa', name: 'CPA_MANAGEMENT_KEY', value: 'dedicated-secret', preview: true })
    assert.equal(renderer.hasTest('quota-cred-confirm-cpa'), false)
    assert.match(renderer.findByTestId('quota-grant-state-cpa').children.join(''), /独立凭据/)

    renderer.findByTestId('quota-cred-edit-cpa').props.onClick()
    await renderer.flush()
    renderer.findByTestId('quota-cred-name-select').props.onChange({ target: { value: 'CPA_MANAGEMENT_KEY' } })
    await renderer.flush()
    renderer.findByTestId('quota-cred-shared').props.onChange({ target: { checked: true } })
    await renderer.flush()
    renderer.findByTestId('quota-cred-input-value').props.onChange({ target: { value: 'shared-secret' } })
    await renderer.flush()
    renderer.findByTestId('quota-cred-save').props.onClick()
    await settle(renderer)
    assert.deepEqual(rpcLog[1], { provider: 'cpa', name: 'CPA_MANAGEMENT_KEY', value: 'shared-secret', preview: true, shared: true })
    assert.equal(rpcLog.length, 2, 'preview must not mutate the shared credential')
    assert.match(renderer.text(), /确认更新共享凭据「CPA_SHARED_REF」/)
    assert.match(nodeText(renderer.findByTestId('quota-cred-confirm-users')), /主力渠道.*CPA 额度/)
    assert.match(renderer.text(), /未识别的外部使用者/)
    renderer.findByTestId('quota-cred-confirm-no').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('quota-cred-confirm-cpa'), false)
    assert.equal(rpcLog.length, 2)
    renderer.findByTestId('quota-cred-save').props.onClick()
    await settle(renderer)
    renderer.findByTestId('quota-cred-confirm-yes').props.onClick()
    await settle(renderer)
    assert.deepEqual(rpcLog[3], { provider: 'cpa', name: 'CPA_MANAGEMENT_KEY', value: 'shared-secret', planId: 'set-plan', confirm: true, shared: true })
    assert.equal(renderer.hasTest('quota-cred-editor-cpa'), false)
    renderer.disposeFactory()
})

test('clearing a quota-only credential uses the dedicated confirmation and preview reference', async () => {
  let grantState = 'granted'
  const rpcLog = []
  const renderer = createRenderer(async (_channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    if (endpoint === 'quota') return { ok: true, value: { providers: [{ ...quotaGrantRow(grantState, true), credentialHints: [] }], serverTime: Date.now() } }
    if (endpoint === 'quota-credential-unset') {
      rpcLog.push(payload)
      if (payload.confirm === true) { grantState = 'missing'; return { ok: true } }
      return { ok: true, value: { ref: 'CPA_DEDICATED_REF', requiresConfirm: true, planId: 'dedicated-unset', shared: false, users: [{ kind: 'quota', label: 'CPA 额度' }], externalConsumersUnknown: false } }
    }
    if (endpoint === 'quota-refresh') return { ok: true }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await settle(renderer)
  await openQuotaCardConfig(renderer, 'cpa')
  await settle(renderer)
  assert.match(renderer.findByTestId('quota-grant-state-cpa').children.join(''), /CPA_DEDICATED_REF.*独立凭据/)
  renderer.findByTestId('quota-cred-edit-cpa').props.onClick()
  await renderer.flush()
  assert.match(renderer.text(), /默认写入额度查询专用凭据/)
  renderer.findByTestId('quota-cred-clear').props.onClick()
  await renderer.flush()
  renderer.findByTestId('quota-cred-clear').props.onClick()
  await settle(renderer)
  assert.deepEqual(rpcLog[0], { provider: 'cpa', name: 'CPA_DEDICATED_REF', preview: true })
  assert.match(renderer.text(), /确认清除额度查询专用凭据「CPA_DEDICATED_REF」/)
  assert.equal(renderer.findByTestId('quota-cred-confirm-yes').children.join(''), '确认清除专用凭据')
  renderer.findByTestId('quota-cred-confirm-yes').props.onClick()
  await settle(renderer)
  assert.deepEqual(rpcLog[1], { provider: 'cpa', name: 'CPA_DEDICATED_REF', planId: 'dedicated-unset', confirm: true })
  renderer.disposeFactory()
})

test('clearing a shared quota credential shows its impact before confirmation', async () => {
  let grantState = 'granted'
  let grantIndependent = false
  const rpcLog = []
    const renderer = createRenderer(async (_channel, endpoint, payload) => {
      if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
      if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
      if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
      if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
      if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
      if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
      if (endpoint === 'quota') return { ok: true, value: { providers: [quotaGrantRow(grantState, grantIndependent)], serverTime: Date.now() } }
      if (endpoint === 'quota-credential-unset') {
        rpcLog.push(payload)
        if (payload.confirm === true) { grantState = 'missing'; return { ok: true } }
        return { ok: true, value: { ref: 'CPA_DEDICATED_REF', requiresConfirm: true, planId: 'unset-plan', shared: true, users: [{ kind: 'model', label: '主力渠道' }], externalConsumersUnknown: false } }
      }
      if (endpoint === 'quota-refresh') return { ok: true }
      throw new Error(`unexpected endpoint ${endpoint}`)
    })
    await renderer.load()
    await renderer.findButton('额度查询').props.onClick()
    await renderer.flush()
    await openQuotaCardConfig(renderer, 'cpa')
    await renderer.flush()
    renderer.findByTestId('quota-cred-edit-cpa').props.onClick()
    await renderer.flush()
    renderer.findByTestId('quota-cred-clear').props.onClick()
    await renderer.flush()
    renderer.findByTestId('quota-cred-clear').props.onClick()
    await settle(renderer)
    assert.deepEqual(rpcLog[0], { provider: 'cpa', name: 'CPA_MANAGEMENT_KEY', preview: true })
    assert.match(renderer.text(), /确认清除共享凭据/)
    assert.match(renderer.text(), /CPA_DEDICATED_REF/)
    assert.match(nodeText(renderer.findByTestId('quota-cred-confirm-users')), /主力渠道/)
    assert.equal(rpcLog.length, 1)
    renderer.findByTestId('quota-cred-confirm-yes').props.onClick()
    await settle(renderer)
    assert.deepEqual(rpcLog[1], { provider: 'cpa', name: 'CPA_DEDICATED_REF', planId: 'unset-plan', confirm: true })
    renderer.disposeFactory()
})

test('manual-only rows pause auto retry, rename the action to a manual reconnect, and localize the cooldown', async () => {
  const usageFixture = { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] }
  let refreshCalls = 0
  const buildProviders = () => [{
    provider: 'cpa', displayName: 'CPA', adapted: true, kind: 'cliproxy', kindSource: 'config', credentialEntryKey: 'editManagement',
    refreshing: false, status: 'error', errorCode: 'mgmt-banned',
    errorDetail: 'IP banned due to too many failed attempts. Try again in 29m10s',
    // 确定性失败已转手动：宿主不再给自动重试时刻，客户端也不得再承诺「{time} 后可重试」。
    manualOnly: true, nextAllowedAt: null,
    credentialHints: [{ name: 'CPA_MANAGEMENT_KEY', configured: true }],
  }]
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usageFixture }
    if (endpoint === 'quota') return { ok: true, value: { providers: buildProviders(), serverTime: Date.now() } }
    if (endpoint === 'quota-refresh') {
      refreshCalls += 1
      if (refreshCalls === 1) return { ok: true } // 手动连接放行
      return { ok: false, error: 'refresh-cooldown', nextAllowedAt: Date.now() + 4000 } // 冷却拒绝
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()
  const text = renderer.text()
  // 专属错误码本地化 + 上游原话（含剩余时间）+ 「自动重试已暂停」而非「{time} 后可重试」。
  assert.match(text, /已被 CLIProxyAPI 暂时封禁/)
  assert.match(text, /IP banned due to too many failed attempts\. Try again in 29m10s/)
  assert.match(text, /自动重试已暂停，请手动重试/)
  assert.doesNotMatch(text, /后可重试/)
  // 刷新按钮在手动模式下语义变成「重试连接」。
  assert.equal(renderer.findByTestId('quota-refresh-cpa').props.title, '重试连接')
  renderer.findByTestId('quota-refresh-cpa').props.onClick()
  await renderer.flush()
  assert.equal(refreshCalls, 1)
  // 冷却拒绝 → 本地化文案 + 剩余等待时刻，绝不显示 refresh-cooldown 原始码。
  renderer.findByTestId('quota-refresh-cpa').props.onClick()
  await renderer.flush()
  const banner = renderer.findByTestId('quota-config-error').children.join('')
  assert.match(banner, /操作过于频繁，请在 \d{2}:\d{2} 后再试/)
  assert.doesNotMatch(banner, /refresh-cooldown/)
})
