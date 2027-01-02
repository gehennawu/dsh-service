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

test('mobile adaptation immersive engine hides chat chrome on downward gesture (cumulative) and restores via upward gesture, bottom arrival, and focus reveal (no resident handle since 2026-09-15)', async () => {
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
    dispatch(t, event) { for (const h of this.listeners.get(t) || []) h(event || {}) }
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

  // 外壳会话骨架（v0.36.1 真机取证修正：header 藏在官方槽位包裹层里，非直接子元素）
  // root[data-phase] > div[data-slot=conversation.session.header] > header
  //                  + scroller[data-conversation-scroll] > composerSeat[data-composer-seat]
  const convRoot = new FakeElement('div'); convRoot.setAttribute('data-phase', 'active')
  const headerWrap = new FakeElement('div'); headerWrap.setAttribute('data-slot', 'conversation.session.header')
  const headerEl = new FakeElement('header')
  const scroller = new FakeElement('div'); scroller.setAttribute('data-conversation-scroll', '')
  const seat = new FakeElement('div'); seat.setAttribute('data-composer-seat', '')
  headerWrap.appendChild(headerEl)
  convRoot.appendChild(headerWrap)
  convRoot.appendChild(scroller)
  scroller.appendChild(seat)
  centerCol.appendChild(convRoot)
  scroller.scrollTop = 0
  scroller.scrollHeight = 2000
  scroller.clientHeight = 600

  class FakeMutationObserver { constructor() {} observe() {} disconnect() {} }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    documentElement: htmlEl, head, body: bodyEl,
    createElement: (tag) => new FakeElement(tag),
    querySelector(selector) {
      let found = null
      const scan = (node) => { if (found === null && node.attributes?.has?.(selector.replace(/[[\]]/g, ''))) found = node; for (const c of node.children || []) scan(c) }
      scan(rootNode)
      return found
    },
    querySelectorAll(selector) {
      // 引擎卸载清扫按「逗号分隔属性选择器清单」摘标记——桩需支持该形态
      const parts = selector.split(',').map((p) => p.trim()).filter(Boolean)
      const found = []
      const scan = (node) => {
        if (node !== rootNode && parts.some((p) => /^\[[a-z-]+\]$/i.test(p) && node.attributes.has(p.slice(1, -1)))) found.push(node)
        for (const c of node.children || []) scan(c)
      }
      scan(rootNode)
      return found
    },
  }
  const rpc = async (_channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }

  const immersiveOn = () => htmlEl.attributes.has('data-dshsvc-immersive')
  const freshGesture = () => htmlEl.dispatch('touchstart', {})
  const scrollToY = (y) => { scroller.scrollTop = y; htmlEl.dispatch('scroll', { target: scroller }) }

  try {
    const renderer = createRenderer(rpc, { featureSettings: { mobileAdaptation: true }, services: { layout: { toggleSidebar() {}, closeDetails() {} } } })
    globalThis.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
    globalThis.window.location = { search: '', reload() {} }
    await renderer.load()

    // 样式层：composer 滑出裁剪区、头部测高变量回退常量、reduced-motion 关动画
    const styleTag = head.children.find((el) => el.dataset?.pluginCss === '@gehennawu/dsh-service/mobile.css')
    // 2026-09-15 几何返工：沉浸时把 composer 座移出文档流 + 淡出。不再用 transform ——
    // 变换后的视觉溢出会被计入滚动容器可滚动区域（实测 +147px），造成「底部空一大段」，
    // 回显时那截又消失导致「最后一段被输入框压住」。
    assert.match(styleTag.textContent, /\[data-dshsvc-immersive\] \[data-composer-seat\] \{[^}]*position: absolute !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-immersive\] \[data-composer-seat\] \{[^}]*opacity: 0 !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-immersive\] \[data-composer-seat\] \{[^}]*pointer-events: none !important/s)
    assert.doesNotMatch(styleTag.textContent, /\[data-dshsvc-immersive\] \[data-composer-seat\] \{[^}]*translateY/s)
    assert.match(styleTag.textContent, /margin-top: calc\(0px - var\(--dshsvc-header-h, 76px\)\)/s)
    // 2026-11-05 抖动修复：margin-top 是布局属性，逐帧过渡 = 沉浸切换每帧全量重排
    // （实测 8-11 次 layout-shift/次）。头部过渡只留 transform（合成器），空间一步收齐；
    // 滑动期间靠不透明底色盖住已上移的内容，不得与文字叠加。
    const headerRule = styleTag.textContent.match(/html\[data-dshsvc-mobile\] \[data-dshsvc-chat-header\] \{(?:\\n|\s)+transition:[^}]*\}/s)
    assert.ok(headerRule, 'mobile chat header transition rule must exist')
    assert.doesNotMatch(headerRule[0], /margin-top[^;]*var\(--ds-transition/, 'header transition must not animate margin-top (per-frame relayout = jitter)')
    assert.match(headerRule[0], /background-color: var\(--dsw-alias-bg-base/, 'header needs opaque bg to mask content during the transform slide')
    // 模型名翻转修复：沉浸座钉静息实测宽（--dshsvc-seat-w），不得再用 right:0 铺满
    // （containing block 变宽 → 行可用宽 +7px 摆动 → observeControlRow 翻转模型名）。
    assert.match(styleTag.textContent, /\[data-dshsvc-immersive\] \[data-composer-seat\] \{[^}]*width: var\(--dshsvc-seat-w, 100%\)/s)
    assert.doesNotMatch(styleTag.textContent, /\[data-dshsvc-immersive\] \[data-composer-seat\] \{[^}]*right: 0/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-immersive\] \[data-dshsvc-fab\] \{[^}]*opacity: 0 !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-immersive\] \[data-dshsvc-fab\] \{[^}]*pointer-events: none !important/s)
    assert.match(styleTag.textContent, /\[data-dshsvc-immersive\] \[data-dshsvc-fab\] \{[^}]*transform: translateY\(calc\(0px - var\(--dshsvc-header-h, 76px\)/s)
    assert.match(styleTag.textContent, /html\[data-dshsvc-mobile\] \[data-dshsvc-fab\] \{[^}]*transition: transform/s)
    assert.match(styleTag.textContent, /@media \(prefers-reduced-motion: reduce\) \{\s*html\[data-dshsvc-mobile\]\[data-dshsvc-immersive\] [^}]*\[data-dshsvc-fab\]/s)

    // 用户点名移除常驻把手：body 下不得再挂 data-dshsvc-handle，样式表里也不得残留
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-handle')), false, 'resident handle must no longer mount')
    assert.doesNotMatch(styleTag.textContent, /data-dshsvc-handle/)

    // 程序化滚动免疫：无手势窗口时分步位移绝不翻转状态，也绝不残留累加
    scrollToY(60)
    scrollToY(120)
    scrollToY(180)
    assert.equal(immersiveOn(), false)

    // touchend 不是手势窗口刷新源：否则抬手后 800ms 内的程序化滚动会被误判为用户拖拽。
    const realDateNow = Date.now
    let gestureNow = 10_000
    Date.now = () => gestureNow
    freshGesture()
    gestureNow += 700
    htmlEl.dispatch('touchend', {})
    gestureNow += 200
    scroller.scrollTop = 250
    htmlEl.dispatch('scroll', { target: scroller })
    assert.equal(immersiveOn(), false, 'touchend must not extend the gesture window')
    // 回归场景只验证窗口是否延长；恢复后把滚动基线拉回原位置，避免影响后续方向累加用例。
    scrollToY(180)
    Date.now = realDateNow

    // 真机拖拽形态回归（v0.36.1 核心）：单事件只有几像素、靠连续累加越过阈值
    const dragTo = (targetY, step) => {
      const dir = Math.sign(targetY - scroller.scrollTop)
      let y = scroller.scrollTop
      while ((dir > 0 && y < targetY) || (dir < 0 && y > targetY)) {
        const next = Math.abs(targetY - y) < step ? targetY : y + dir * step
        scroller.scrollTop = next
        htmlEl.dispatch('scroll', { target: scroller })
        y = next
      }
    }

    // 下滑小步累加（每步 6px，越过 64 即触发）→ 隐藏；标记穿透槽位包裹层、
    // 落在真正有盒子的 header 上（v0.36.1 真机两连取证：wrapper 是 display:contents）
    freshGesture()
    dragTo(264, 6)
    assert.equal(immersiveOn(), true)
    assert.equal(headerEl.attributes.has('data-dshsvc-chat-header'), true)
    assert.equal(headerWrap.attributes.has('data-dshsvc-chat-header'), false)

    // 上滑小步累加越过迟滞带 → 回显
    freshGesture()
    dragTo(240, 6)
    assert.equal(immersiveOn(), false)

    // 底部到达回显：用户手势逐步带回底部时优先于继续隐藏
    freshGesture()
    dragTo(420, 20)
    assert.equal(immersiveOn(), true)
    freshGesture()
    dragTo(1450, 40)
    assert.equal(immersiveOn(), false, 'user-driven arrival near the bottom must reveal chrome')

    // 聚焦回显保留，但不再硬阻断后续滑动（v0.36.1：首版把「打完字读历史」压死）。
    // 底部区内向下重新收起不受 bottom 分支影响——它只拦「已沉浸时到达底部」。
    freshGesture()
    dragTo(1600, 12)
    assert.equal(immersiveOn(), true)
    htmlEl.dispatch('focusin', { target: seat })
    assert.equal(immersiveOn(), false, 'focus inside composer reveals chrome immediately')
    freshGesture()
    dragTo(1720, 10)
    assert.equal(immersiveOn(), true, 'directional hiding works again even right after typing context')

    // 上滑回显（把手的替代路径）
    freshGesture()
    dragTo(1560, 10)
    assert.equal(immersiveOn(), false)

    // 回显贴底补偿（2026-09-15）：沉浸态下停在内容末尾时回显，必须把滚动位置重新对齐到
    // 末尾 —— 沉浸期移出文档流的坐位收回会让可滚动长度变长，不补偿就把最后一段压到输入框下。
    gestureNow += 2000                                   // 手势窗口过期 → 下一次程序化滚动免疫
    scrollToY(600)                                       // 程序化回中部（不翻转沉浸态）
    freshGesture()
    dragTo(1100, 8)                                      // delta>0 累加越过 64 → 隐藏
    assert.equal(immersiveOn(), true, '隐藏手势后应进入沉浸态')
    gestureNow += 2000
    scrollToY(1200)                                      // 底部区之外（2000-600-80=1320 为界）
    assert.equal(immersiveOn(), true, '程序化滚动不应翻转沉浸态')
    freshGesture()
    dragTo(1360, 10)                                     // 手势滑入底部区 → 引擎「到底回显」
    assert.equal(immersiveOn(), false, '到底回显应展开头部与输入框')
    assert.equal(scroller.scrollTop, 1360, '回显当下不得抢手指位置（贴底补偿要等停稳）')
    await new Promise((resolve) => setTimeout(resolve, 340))
    assert.equal(scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight, '停稳后若仍在末尾应补一次贴底（对齐到最大滚动位置）')
    // 反向负例：重建一次「隐藏 → 往回读 → 回显」，补偿不得把人拽到底
    gestureNow += 2000
    scrollToY(600)
    freshGesture()
    dragTo(1100, 8)
    assert.equal(immersiveOn(), true)
    gestureNow += 2000
    scrollToY(1200)
    freshGesture()
    dragTo(1360, 10)                                     // 到底回显
    assert.equal(immersiveOn(), false)
    gestureNow += 2000
    scroller.scrollTop = 900                             // 回显后用户往回读了 460px（程序化模拟）
    htmlEl.dispatch('scroll', { target: scroller })
    await new Promise((resolve) => setTimeout(resolve, 340))
    assert.equal(scroller.scrollTop, 900, '已往回读时贴底补偿必须放弃，不得把人拽到底')

    // 点官方「回到底部」按钮必须立即回显（2026-09-15 真机反馈：点回底后 composer 不回来，
    // 要手动上滑一点再下滑、还得试几次）。官方 toBottom 只做一次 `scrollTop = scrollHeight`
    // 的瞬时赋值 → 引擎免疫层眼里和流式贴底同形，只有点击目标能表达「用户到底了」。
    gestureNow += 2000
    scrollToY(600)
    freshGesture()
    dragTo(1100, 8)                                      // 手势隐藏
    assert.equal(immersiveOn(), true)
    // 否定面：普通点击（closest 不认账）不得掀开沉浸
    htmlEl.dispatch('click', { target: { closest: () => null } })
    assert.equal(immersiveOn(), true, '非回底按钮的点击不得回显')
    htmlEl.dispatch('click', { target: {} })             // 无 closest 的节点也不得抛错/回显
    assert.equal(immersiveOn(), true)
    let closestArg = null
    const toBottomBtn = { closest(sel) { closestArg = sel; return toBottomBtn } }
    freshGesture()                                       // 真实点按：touchstart 先到（会清方向锁）
    htmlEl.dispatch('click', { target: toBottomBtn })
    assert.equal(immersiveOn(), false, '点官方回到底部按钮必须立即回显')
    assert.match(String(closestArg), /_toBottom/, '按钮识别必须落在官方 _toBottom 词干上')
    // 同一次点按开出的 800ms 手势窗口里，官方跳转（scrollTop = scrollHeight）会留下同向
    // 前进位移：跳 64~200px 时正是隐藏阈值区间，方向锁必须吞掉它，不得刚回显又藏回
    dragTo(1220, 40)
    assert.equal(immersiveOn(), false, '回底跳转的剩余位移不得把刚回显的界面再藏回去')

    // 点回底后的一次停稳贴底：官方跳转按「点按当下」的滚动高度算目标，而回显刚把坐位
    // 收回文档流、真实末尾更远 → 不补就停在距底一段（最后一段压在输入框下）。已往回读则放弃。
    gestureNow += 2000
    scrollToY(600)
    freshGesture()
    dragTo(1100, 8)
    assert.equal(immersiveOn(), true)
    freshGesture()
    htmlEl.dispatch('click', { target: toBottomBtn })
    assert.equal(immersiveOn(), false)
    scrollToY(scroller.scrollHeight)                     // 官方 toBottom：scrollTop = scrollHeight
    await new Promise((resolve) => setTimeout(resolve, 340))
    assert.equal(scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight, '点回底后必须补一次贴底对齐（官方跳转用的是点击当下的高度）')
    // 负例：停稳前用户已经往回读 → 对齐必须放弃
    gestureNow += 2000
    dragTo(600, 10)
    freshGesture()
    dragTo(1100, 8)
    assert.equal(immersiveOn(), true)
    freshGesture()
    htmlEl.dispatch('click', { target: toBottomBtn })
    scrollToY(1450)                                      // 官方跳到底（假桩不 clamp）
    gestureNow += 2000
    scrollToY(1000)                                      // 停稳前用户往回读了 450px
    await new Promise((resolve) => setTimeout(resolve, 340))
    assert.equal(scroller.scrollTop, 1000, '已往回读时点回底的贴底对齐必须放弃，不得把人拽到底')

    // 已在内容末尾的沉浸态：往回一点就该回显（末尾之后没有「前进」内容，24px 迟滞带
    // 在这里只会让人以为失灵）。先在中途隐藏。
    gestureNow += 2000
    scrollToY(600)
    freshGesture()
    dragTo(1100, 8)
    assert.equal(immersiveOn(), true)
    freshGesture()
    scrollToY(1092)                                      // 中途往回 8px（未到末尾）
    assert.equal(immersiveOn(), true, '未在末尾时迟滞带照旧：8px 不足以回显（防翻页闪烁）')
    gestureNow += 2000
    scrollToY(1340)                                      // 程序化到距末尾 60px（底部区内）
    freshGesture()
    dragTo(1480, 12)                                     // 起点已在区内 → 不走到底回显，靠累加隐藏
    assert.equal(immersiveOn(), true, '末尾处的沉浸态（区内起滑）先要到手')
    freshGesture()
    scrollToY(scroller.scrollTop - 8)                    // 单个 −8px 事件
    assert.equal(immersiveOn(), false, '末尾处往回一点即回显，不再等 24px 迟滞带')

    // 开关热关闭：属性/标记/挂件全部对称拆除，二次关闭幂等
    await renderer.setFeature('mobileAdaptation', false)
    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), false)
    assert.equal(htmlEl.attributes.has('data-dshsvc-immersive'), false)
    assert.equal(headerEl.attributes.has('data-dshsvc-chat-header'), false)
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-handle')), false)
    await renderer.setFeature('mobileAdaptation', false)
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-handle')), false)
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
    delete globalThis.window.location.search
  }
})

test('mobile adaptation immersive engine tolerates the 0.1.2-alpha.2 skeleton (body wrapper between the phase root and the scroll body)', async () => {
  // 0.1.2-alpha.2 ConversationRoot 树（dsh-client-ui-conversation bundle 源码核实）：
  //   root[data-phase] > [header 槽包裹层 > header, body 包裹层(.wSkVaW_body)]
  //   body 包裹层 > [scroller[data-conversation-scroll] > [slot, seat[data-composer-seat]],
  //                 WidthHandle[data-width-handle=left], WidthHandle[data-width-handle=right]]
  // 滚动容器不再是带 data-phase 的 root 的直接子元素 → 引擎必须上溯一层找相位，
  // 否则 chatAvailable=false、沉浸/把手/头部标记整体哑火（alpha.2 真机报告）。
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
    dispatch(t, event) { for (const h of this.listeners.get(t) || []) h(event || {}) }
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

  const convRoot = new FakeElement('div'); convRoot.setAttribute('data-phase', 'active')
  const headerWrap = new FakeElement('div'); headerWrap.setAttribute('data-slot', 'conversation.session.header')
  const headerEl = new FakeElement('header')
  const bodyWrap = new FakeElement('div'); bodyWrap.className = 'wSkVaW_body'
  const scroller = new FakeElement('div'); scroller.setAttribute('data-conversation-scroll', '')
  const seat = new FakeElement('div'); seat.setAttribute('data-composer-seat', '')
  const leftHandle = new FakeElement('div'); leftHandle.setAttribute('data-width-handle', 'left')
  const rightHandle = new FakeElement('div'); rightHandle.setAttribute('data-width-handle', 'right')
  headerWrap.appendChild(headerEl)
  convRoot.appendChild(headerWrap)
  convRoot.appendChild(bodyWrap)
  bodyWrap.appendChild(scroller)
  bodyWrap.appendChild(leftHandle)
  bodyWrap.appendChild(rightHandle)
  scroller.appendChild(seat)
  centerCol.appendChild(convRoot)
  scroller.scrollTop = 0
  scroller.scrollHeight = 2000
  scroller.clientHeight = 600

  class FakeMutationObserver { constructor() {} observe() {} disconnect() {} }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    documentElement: htmlEl, head, body: bodyEl,
    createElement: (tag) => new FakeElement(tag),
    querySelector(selector) {
      let found = null
      const scan = (node) => { if (found === null && node.attributes?.has?.(selector.replace(/[[\]]/g, ''))) found = node; for (const c of node.children || []) scan(c) }
      scan(rootNode)
      return found
    },
    querySelectorAll(selector) {
      const parts = selector.split(',').map((p) => p.trim()).filter(Boolean)
      const found = []
      const scan = (node) => {
        if (node !== rootNode && parts.some((p) => /^\[[a-z-]+\]$/i.test(p) && node.attributes.has(p.slice(1, -1)))) found.push(node)
        for (const c of node.children || []) scan(c)
      }
      scan(rootNode)
      return found
    },
  }
  const rpc = async (_channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }

  const immersiveOn = () => htmlEl.attributes.has('data-dshsvc-immersive')
  const freshGesture = () => htmlEl.dispatch('touchstart', {})
  const dragTo = (targetY, step) => {
    const dir = Math.sign(targetY - scroller.scrollTop)
    let y = scroller.scrollTop
    while ((dir > 0 && y < targetY) || (dir < 0 && y > targetY)) {
      const next = Math.abs(targetY - y) < step ? targetY : y + dir * step
      scroller.scrollTop = next
      htmlEl.dispatch('scroll', { target: scroller })
      y = next
    }
  }

  try {
    const renderer = createRenderer(rpc, { featureSettings: { mobileAdaptation: true }, services: { layout: { toggleSidebar() {}, closeDetails() {} } } })
    globalThis.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
    globalThis.window.location = { search: '', reload() {} }
    await renderer.load()

    // 相位必须透过 body 包裹层上溯到 root：会话可滚（chatAvailable）→ 滑动沉浸可用、头部标记打上
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-handle')), false, 'resident handle was removed (2026-09-15)')
    assert.equal(headerEl.attributes.has('data-dshsvc-chat-header'), true, 'header tag must land on the real header through the wrapper')
    assert.equal(headerWrap.attributes.has('data-dshsvc-chat-header'), false, 'display:contents wrapper must stay untagged')

    // 下滑累加 → 隐藏；上滑 → 回显
    freshGesture()
    dragTo(264, 6)
    assert.equal(immersiveOn(), true)
    freshGesture()
    dragTo(240, 6)
    assert.equal(immersiveOn(), false)

    // 开关热关闭：属性/标记/挂件全部对称拆除
    await renderer.setFeature('mobileAdaptation', false)
    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), false)
    assert.equal(htmlEl.attributes.has('data-dshsvc-immersive'), false)
    assert.equal(headerEl.attributes.has('data-dshsvc-chat-header'), false)
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-handle')), false)
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
    delete globalThis.window.location.search
  }
})

test('mobile adaptation immersive engine climbs past stacked display:contents slot layers (0.2.3 brand wrapper around the scroll body)', async () => {
  // 0.2.3-alpha.2 真机形状（2026-11-29 活体取证，长会话 room=19934px）：
  //   root[data-phase] > body(.wSkVaW_body)
  //     > [data-slot]（官方 hero.frame 槽位包裹层，display:contents）
  //       > .q08b7a_layer（品牌像素鲸鱼层的 display:contents 包裹）
  //         > scroller[data-conversation-scroll] > seat[data-composer-seat]
  // 相位根比 scrollBody 高 3 层：旧实现「最多上溯两层」拿不到 data-phase，
  // chatAvailable 恒 false ⇒ 手动滚动完全不触发沉浸（真机报告「怎么不生效了」）。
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
    dispatch(t, event) { for (const h of this.listeners.get(t) || []) h(event || {}) }
  }
  const rootNode = new FakeElement('#root')
  const head = new FakeElement('head'); rootNode.appendChild(head)
  const bodyEl = new FakeElement('body'); rootNode.appendChild(bodyEl)
  const htmlEl = new FakeElement('html'); rootNode.appendChild(htmlEl)
  const frame = new FakeElement('div'); frame.className = 'pI_x6G_frame'; frame.setAttribute('data-sidebar-collapsed', '')
  const centerCol = new FakeElement('div'); centerCol.className = 'centerCol'; frame.appendChild(centerCol)
  bodyEl.appendChild(frame)

  const convRoot = new FakeElement('div'); convRoot.setAttribute('data-phase', 'active')
  const headerWrap = new FakeElement('div'); headerWrap.setAttribute('data-slot', 'conversation.session.header')
  const headerEl = new FakeElement('header')
  const bodyWrap = new FakeElement('div'); bodyWrap.className = 'wSkVaW_body'
  const heroSlot = new FakeElement('div'); heroSlot.setAttribute('data-slot', 'conversation.hero.frame')
  const brandLayer = new FakeElement('div'); brandLayer.className = 'q08b7a_layer'
  const scroller = new FakeElement('div'); scroller.setAttribute('data-conversation-scroll', '')
  const seat = new FakeElement('div'); seat.setAttribute('data-composer-seat', '')
  headerWrap.appendChild(headerEl)
  convRoot.appendChild(headerWrap)
  convRoot.appendChild(bodyWrap)
  bodyWrap.appendChild(heroSlot)
  heroSlot.appendChild(brandLayer)
  brandLayer.appendChild(scroller)
  scroller.appendChild(seat)
  centerCol.appendChild(convRoot)
  scroller.scrollTop = 0
  scroller.scrollHeight = 2000
  scroller.clientHeight = 600

  class FakeMutationObserver { constructor() {} observe() {} disconnect() {} }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    documentElement: htmlEl, head, body: bodyEl,
    createElement: (tag) => new FakeElement(tag),
    querySelector(selector) {
      let found = null
      const scan = (node) => { if (found === null && node.attributes?.has?.(selector.replace(/[[\]]/g, ''))) found = node; for (const c of node.children || []) scan(c) }
      scan(rootNode)
      return found
    },
    querySelectorAll(selector) {
      const parts = selector.split(',').map((p) => p.trim()).filter(Boolean)
      const found = []
      const scan = (node) => {
        if (node !== rootNode && parts.some((p) => /^\[[a-z-]+\]$/i.test(p) && node.attributes.has(p.slice(1, -1)))) found.push(node)
        for (const c of node.children || []) scan(c)
      }
      scan(rootNode)
      return found
    },
  }
  const rpc = async (_channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0', instanceId: 'x' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }

  const immersiveOn = () => htmlEl.attributes.has('data-dshsvc-immersive')
  const freshGesture = () => htmlEl.dispatch('touchstart', {})
  const dragTo = (targetY, step) => {
    const dir = Math.sign(targetY - scroller.scrollTop)
    let y = scroller.scrollTop
    while ((dir > 0 && y < targetY) || (dir < 0 && y > targetY)) {
      const next = Math.abs(targetY - y) < step ? targetY : y + dir * step
      scroller.scrollTop = next
      htmlEl.dispatch('scroll', { target: scroller })
      y = next
    }
  }

  try {
    const renderer = createRenderer(rpc, { featureSettings: { mobileAdaptation: true }, services: { layout: { toggleSidebar() {}, closeDetails() {} } } })
    globalThis.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
    globalThis.window.location = { search: '', reload() {} }
    await renderer.load()

    // 跨两层 display:contents 仍要找到相位根：会话可滚 → chatAvailable、头部标记打上
    assert.equal(headerEl.attributes.has('data-dshsvc-chat-header'), true, 'header tag must land through the stacked slot layers')
    assert.equal(heroSlot.attributes.has('data-dshsvc-chat-header'), false, 'display:contents slot wrapper must stay untagged')
    assert.equal(brandLayer.attributes.has('data-dshsvc-chat-header'), false, 'brand layer must stay untagged')

    freshGesture()
    dragTo(264, 6)
    assert.equal(immersiveOn(), true, 'manual downward scroll must still enter immersive')
    freshGesture()
    dragTo(240, 6)
    assert.equal(immersiveOn(), false, 'manual upward scroll must reveal chrome')

    await renderer.setFeature('mobileAdaptation', false)
    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), false)
    assert.equal(htmlEl.attributes.has('data-dshsvc-immersive'), false)
    assert.equal(headerEl.attributes.has('data-dshsvc-chat-header'), false)
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
    delete globalThis.window.location.search
  }
})

test('user reply jump: mounts the up-arrow above the to-bottom button, steps up through user replies on every click, and tears down on dispose', async () => {
  // 全平台引擎（与 mobileAdaptation 无关）：挂在官方 to-bottom 槽位（哈希前缀随包拆分
  // 漂移：rc.2 Md3f7G_ → 0.1.2-alpha.2 EvIC1a_，聊天视图迁进 dsh-client-ui-chat）内，
  // 点击按 [data-chat-flow-kind="user"] 行定位「上一条」平滑跳转，逐击步进。
  class FakeElement {
    constructor(tag) {
      this.tagName = tag; this.children = []; this.attributes = new Map()
      this.style = {}; this.dataset = {}; this.parentNode = null; this.className = ''; this.listeners = new Map()
      this.rect = { top: 0, left: 0, width: 0, height: 0 }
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
    dispatch(t, event) { for (const h of this.listeners.get(t) || []) h(event || {}) }
    click() { this.dispatch('click', {}) }
    getBoundingClientRect() { return { top: this.rect.top, left: this.rect.left, width: this.rect.width, height: this.rect.height, right: this.rect.left + this.rect.width, bottom: this.rect.top + this.rect.height } }
    querySelectorAll(selector) {
      const m = selector.match(/^\[([a-z-]+)="?([^"]*)"?\]$/)
      const found = []
      const scan = (node) => {
        if (node !== this && m !== null) {
          const attr = node.attributes.get(m[1])
          if (attr !== undefined && (m[2] === '' || attr === m[2])) found.push(node)
        }
        for (const c of node.children || []) scan(c)
      }
      scan(this)
      return found
    }
    querySelector(selector) {
      const cls = selector.match(/^\[class\*="([^"]+)"\](:not\(\[class\*="([^"]+)"\]\))?$/)
      const desc = selector.match(/^\[class\*="([^"]+)"\] ([a-z]+)$/)
      if (cls !== null) {
        let found = null
        const scan = (node) => {
          if (found !== null) return
          if (node !== this && node.className.includes(cls[1]) && (cls[2] === undefined || !node.className.includes(cls[2]))) { found = node; return }
          for (const c of node.children || []) scan(c)
        }
        scan(this)
        return found
      }
      if (desc !== null) {
        const box = this.querySelector(`[class*="${desc[1]}"]`)
        if (box !== null) {
          for (const c of box.children) if ((c.tagName || '').toUpperCase() === desc[2].toUpperCase()) return c
        }
      }
      return null
    }
    scrollTo(opts) { this.scrollTop = opts.top; (this.scrollCalls = this.scrollCalls || []).push(opts); if (typeof this.onScrollTo === 'function') this.onScrollTo(opts.top) }
  }
  const rootNode = new FakeElement('#root')
  const head = new FakeElement('head'); rootNode.appendChild(head)
  const bodyEl = new FakeElement('body'); rootNode.appendChild(bodyEl)
  const htmlEl = new FakeElement('html'); rootNode.appendChild(htmlEl)

  // 主对话视图骨架：滚动容器 + 官方回到底部槽位 + 三条用户回复行
  const scroller = new FakeElement('div'); scroller.setAttribute('data-conversation-scroll', '')
  scroller.scrollCalls = []
  // 真实浏览器语义：scrollTop 直接赋值 = 引擎唯一滚动路径（v0.36.6 起，不再 scrollTo smooth），
  // 赋值即触发滚动 → 布局更新 → rect 变化，等同 updateFlows 的真实时机
  let scrollerTop = 0
  Object.defineProperty(scroller, 'scrollTop', {
    get() { return scrollerTop },
    set(value) {
      scrollerTop = value
      scroller.scrollCalls.push(value)
      if (typeof scroller.onScrollTo === 'function') scroller.onScrollTo(value)
    },
  })
  scroller.scrollTop = 0
  const slot = new FakeElement('div'); slot.className = 'EvIC1a_toBottomSlot'
  const officialBottom = new FakeElement('button'); officialBottom.className = 'EvIC1a_toBottom'
  slot.appendChild(officialBottom)
  scroller.appendChild(slot)
  const mkUser = (docTop) => { const r = new FakeElement('div'); r.setAttribute('data-chat-flow-kind', 'user'); r.docTop = docTop; r.rect.top = docTop; scroller.appendChild(r); return r }
  mkUser(3000); mkUser(4000); mkUser(4900)
  // flowTop = 行文档坐标 − 视口顶（scrollTop），与真实 getBoundingClientRect 语义一致
  const updateFlows = () => { for (const r of scroller.children.filter((c) => c.attributes.has('data-chat-flow-kind'))) r.rect.top = r.docTop - scroller.scrollTop }
  scroller.onScrollTo = () => updateFlows() // scrollTop 赋值（含劫持拉回）后 rect 同步，等同真实布局更新
  bodyEl.appendChild(scroller)

  const observers = []
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; observers.push(this) }
    observe() {}
    disconnect() {}
  }
  globalThis.MutationObserver = FakeMutationObserver
  globalThis.document = {
    documentElement: htmlEl, head, body: bodyEl,
    createElement: (tag) => new FakeElement(tag),
    querySelector(selector) {
      const cls = selector.match(/^\[class\*="([^"]+)"\]$/)
      let found = null
      const scan = (node) => {
        if (found === null) {
          if (cls !== null) { if (node.className.includes(cls[1])) found = node }
          else if (node.attributes?.has?.(selector.replace(/[[\]]/g, ''))) found = node
        }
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
    const renderer = createRenderer(rpc, { featureSettings: {} }) // mobileAdaptation 关闭：本引擎独立于它
    await renderer.load()

    // 挂载：槽位内出现上箭头按钮 + hover 样式注入 head
    const btn = slot.children.find((el) => el.attributes.has('data-dshsvc-user-jump'))
    assert.notEqual(btn, undefined, 'up-arrow must mount into the official to-bottom slot')
    assert.equal(btn.getAttribute('aria-label'), '上一条用户回复')
    assert.equal(btn.style.bottom, '42px')
    assert.equal(btn.style.borderRadius, '100px')
    assert.equal(btn.style.right, '0px', 'desktop right alignment mirrors the official button edge (fake rects coincide)')
    assert.ok(head.children.some((el) => (el.textContent || '').includes('[data-dshsvc-user-jump]:hover')), 'hover style must be injected')
    // v0.36.5：顶部的显隐由「可达目标 / 加载更早」驱动——初始视口在顶部、无目标无更早 → 隐藏
    assert.equal(btn.style.display, 'none', 'top of loaded history hides the up-arrow')

    // 视口顶在 5000：三条用户行 docTop 3000/4000/4900 → flowTop -2000/-1000/-100
    scroller.scrollTop = 5000
    updateFlows()
    htmlEl.dispatch('scroll', {}) // 滚动事件驱动显隐刷新 → 有上一条可跳 → 显示
    assert.equal(btn.style.display, 'flex')

    // 点一次：上一条 = flowTop<4 的最后一行（u3 at -100）→ 5000-100-12=4888
    // （v0.36.6：瞬时 scrollTop 直接赋值，与官方同款；setter 已同步 flows）
    btn.dispatch('click', {})
    assert.equal(scroller.scrollTop, 4888)
    updateFlows() // u3=12, u2=-888, u1=-1888

    // 再点：u2（-888）→ 4888-888-12=3988
    btn.dispatch('click', {})
    assert.equal(scroller.scrollTop, 3988)
    updateFlows() // u2=12, u1=-988

    // 再点：u1（-988）→ 3988-988-12=2988
    btn.dispatch('click', {})
    assert.equal(scroller.scrollTop, 2988)
    updateFlows() // u1=12

    // 已到第一条：没有 flowTop<4 的行 → 忽略（不再滚动）
    const before = scroller.scrollCalls.length
    btn.dispatch('click', {})
    assert.equal(scroller.scrollCalls.length, before)
    // 跳无可跳且无「加载更早」→ 按钮隐藏（用户点名：达到最顶部后隐藏）
    htmlEl.dispatch('scroll', {})
    assert.equal(btn.style.display, 'none', 'reaching the top hides the up-arrow')

    // 目标在未加载历史里：顶部有官方「加载更早」按钮 → 自动点击并在加载后跳到新目标
    const olderBox = new FakeElement('div'); olderBox.className = 'EvIC1a_older'; scroller.appendChild(olderBox)
    const olderBtn = new FakeElement('button'); olderBox.appendChild(olderBtn)
    let olderClicks = 0
    olderBtn.addEventListener('click', () => {
      olderClicks += 1
      mkUser(1500) // 官方加载更早后出现一条更早的用户回复（docTop 1500）
      updateFlows()
      scroller.scrollTop = 9000 // 官方 loadOlderAnchored 的锚点行为会把视口劫持走
      updateFlows()
    })
    for (const observer of observers) observer.callback([], () => {}) // 加载更早按钮出现 → 按钮恢复显示
    assert.equal(btn.style.display, 'flex', 'load-older availability keeps the up-arrow visible')
    btn.dispatch('click', {})
    assert.equal(olderClicks, 1, 'missing target must trigger the official load-older button')
    await renderer.advanceTimer(220) // Fiber 托管的 220ms 重试窗：拉回基准视口 → 加载完成 → 跳转
    assert.equal(scroller.scrollTop, 1488) // 基准 2988 + (1500-2988) - 12
    // 官方锚点劫持到 9000 后必须被即时拉回基准（v0.36.6：scrollTop 直接赋值）
    const hijackAt = scroller.scrollCalls.lastIndexOf(9000)
    assert.ok(hijackAt !== -1 && scroller.scrollCalls.indexOf(2988, hijackAt) !== -1, 'anchor hijack must be reverted instantly')
    // 历史全部加载完（加载更早按钮消失）且已到最顶 → 再次隐藏
    olderBox.remove()
    for (const observer of observers) observer.callback([], () => {})
    assert.equal(btn.style.display, 'none', 'history exhausted at the top hides the up-arrow again')

    // disabled 的「加载更早」（官方 loading 态）：只等待、绝不点击，且每个 220ms
    // 窗口照常消耗重试配额——20 个窗口后必须停表，不得退化成无限等待。
    const disabledBox = new FakeElement('div'); disabledBox.className = 'EvIC1a_older'; scroller.appendChild(disabledBox)
    const disabledBtn = new FakeElement('button'); disabledBtn.disabled = true; disabledBox.appendChild(disabledBtn)
    let disabledClicks = 0
    disabledBtn.addEventListener('click', () => { disabledClicks += 1 })
    for (const observer of observers) observer.callback([], () => {})
    btn.dispatch('click', {})
    for (let i = 0; i < 20; i += 1) await renderer.advanceTimer(220)
    assert.equal(disabledClicks, 0, 'disabled load-older must never be clicked')
    assert.ok(!renderer.pendingTimerDelays().includes(220), 'retry budget must run out and stop scheduling')
    disabledBox.remove()

    // 槽位重建（React 卸载重挂）→ observer 重新挂载新按钮
    slot.remove()
    const slot2 = new FakeElement('div'); slot2.className = 'EvIC1a_toBottomSlot'
    scroller.appendChild(slot2)
    for (const observer of observers) observer.callback([], () => {})
    const btn2 = slot2.children.find((el) => el.attributes.has('data-dshsvc-user-jump'))
    assert.notEqual(btn2, undefined, 'observer must re-mount after slot recreation')
    assert.notEqual(btn2, btn)

    // 官方回合导航条（0.1.2-alpha.2 TurnNavigator，@container ≤900px 隐藏）共存：
    // 曾实验「rail 可见即让位」被用户实测否决（官方 rail 回合级跳转、本按钮逐条
    // 步进，语义位置都不同）→ 上箭头显隐只由可达目标驱动，rail 在场不隐藏按钮；
    // 探针在无 getComputedStyle 的桩环境自然返回 false，行为与真机一致。
    scroller.scrollTop = 5000
    updateFlows() // 三条用户行 flowTop -2000/-1000/-100 → 有可跳目标
    const rail = new FakeElement('div'); rail.className = 'eGxaPq_rail'; scroller.appendChild(rail)
    globalThis.getComputedStyle = () => ({ display: 'flex' })
    for (const observer of observers) observer.callback([], () => {})
    assert.equal(btn2.style.display, 'flex', 'official turn navigator visible must NOT hide the up-arrow (coexists)')
    assert.equal(btn2.isConnected, true)
    delete globalThis.getComputedStyle
    rail.remove()

    // 官方拖动调宽跟随（v1.1.1 用户反馈）：官方 WidthHandle 改内容宽 → 槽位
    // padding-right 变化 → 官方按钮右移；absolute right 是挂载时量的一次性偏移，
    // 不会跟随。引擎用 ResizeObserver 盯槽位 content-box（padding 变化即触发），
    // 实时重测「slot 右缘 − 官方按钮右缘」；拖动期间右缘持续贴住官方按钮。
    const ros = []
    class FakeResizeObserver {
      constructor(callback) { this.callback = callback; ros.push(this) }
      observe() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = FakeResizeObserver
    // 槽位重建 → mount() 为按钮挂新槽位并附上新 RO
    slot2.remove()
    const slot3 = new FakeElement('div'); slot3.className = 'EvIC1a_toBottomSlot'
    scroller.appendChild(slot3)
    slot3.rect.width = 400
    const official3 = new FakeElement('button'); official3.className = 'EvIC1a_toBottom'
    official3.rect.width = 100
    slot3.appendChild(official3)
    for (const observer of observers) observer.callback([], () => {})
    const btn3 = slot3.children.find((el) => el.attributes.has('data-dshsvc-user-jump'))
    assert.notEqual(btn3, undefined, 'observer must re-mount the up-arrow into the new slot')
    assert.equal(btn3.style.right, '300px', 'initial gap = slot right (400) - official right (100)')
    assert.ok(ros.length > 0, 'slot ResizeObserver must be attached on mount')
    // 模拟 WidthHandle 拖动：内容宽变化 → 槽位右缘与官方按钮右缘相对位移
    slot3.rect.width = 600
    official3.rect.width = 450
    ros.at(-1).callback([], () => {})
    assert.equal(btn3.style.right, '150px', 'width drag must re-align the up-arrow to the official button')
    // 反向拖到内容占满：官方按钮右缘回到槽位右缘 → 零偏移
    slot3.rect.width = 500
    official3.rect.width = 500
    ros.at(-1).callback([], () => {})
    assert.equal(btn3.style.right, '0px', 'full-width content re-aligns to zero gap')

    // dispose：按钮与样式全部移除、观察者断开
    renderer.disposeFactory()
    assert.equal(slot3.children.some((el) => el.attributes.has('data-dshsvc-user-jump')), false)
    assert.ok(!head.children.some((el) => (el.textContent || '').includes('[data-dshsvc-user-jump]:hover')))
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
    delete globalThis.getComputedStyle
    delete globalThis.ResizeObserver
  }
})

test('mobile adaptation edge gestures drive the left drawer and the official rightbar drawer, and stay inert when unavailable', async () => {
  // 边缘手势四向开合（2026-09 用户点名）：
  //   左缘右滑开官方左抽屉 / 开着时任意起点右往左滑关；
  //   右缘左滑开官方右栏 / 开着时任意起点左往右滑关；官方右栏未就绪手势无效。
  // 官方右侧栏控制缝（DSH 0.1.5-rc.1 核实）：
  //   [data-sidebar-right-expand]=折叠态展开钮、[data-sidebar-right-toggle]=展开态收起钮、
  //   [data-sidebar-right-open]=展开态面板标记、frame[data-rightbar-collapsed]=外壳轨折叠态。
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
      this.clickCalls = 0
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
    click() { this.clickCalls += 1 } // 程序化 click：真实 DOM 走原生 click 派发同路径
  }
  // 支持裸属性、带值属性与带值复合（[role="dialog"][aria-modal="true"]）的迷你匹配器
  const matchesSelector = (el, selector) => {
    for (const part of selector.split(',')) {
      const trimmed = part.trim()
      const pairs = trimmed.match(/\[([a-z-]+)(?:="([^"]*)")?\]/gi)
      if (pairs === null) continue
      if (pairs.join('') !== trimmed) continue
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
  // 外壳骨架：折叠态 frame + rightbarCol 三栏 + overlay 子层
  const frame = new FakeElement('div')
  frame.className = 'pI_x6G_frame'
  frame.setAttribute('data-sidebar-collapsed', '')
  frame.setAttribute('data-details-collapsed', '')
  frame.setAttribute('data-rightbar-collapsed', '')
  const sidebarCol = new FakeElement('div'); sidebarCol.className = 'pI_x6G_sidebarCol'
  const centerCol = new FakeElement('div'); centerCol.className = 'pI_x6G_centerCol'
  const detailsCol = new FakeElement('div'); detailsCol.className = 'pI_x6G_detailsCol'
  const rightbarCol = new FakeElement('div'); rightbarCol.className = 'pI_x6G_rightbarCol'; rightbarCol.setAttribute('data-rightbar-col', '')
  const overlayLayer = new FakeElement('div'); overlayLayer.setAttribute('data-shell-overlay', '')
  for (const el of [sidebarCol, centerCol, detailsCol, rightbarCol, overlayLayer]) frame.appendChild(el)
  bodyEl.appendChild(frame)

  // 官方右栏展开与收起按钮夹具：未挂载前右缘手势必须无效
  const expandBtn = new FakeElement('button'); expandBtn.setAttribute('data-sidebar-right-expand', '')
  const toggleBtn = new FakeElement('button'); toggleBtn.setAttribute('data-sidebar-right-toggle', '')
  const rightbarPanel = new FakeElement('div'); rightbarPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
  rightbarPanel.appendChild(toggleBtn)
  // 横滚内容夹具（CodeMirror 式）：scrollWidth > clientWidth
  const hScroller = new FakeElement('div'); hScroller.scrollWidth = 800; hScroller.clientWidth = 300
  // 裁剪型溢出夹具：横向溢出被 overflow-x:hidden 裁掉（会话滚动体带宽代码块的
  // 真实形态）——v1 横滚守卫只看 scrollWidth 把它误判成横滚区，整页手势全灭
  const hClipper = new FakeElement('div'); hClipper.scrollWidth = 800; hClipper.clientWidth = 300

  const observerCallbacks = []
  class FakeMutationObserver {
    constructor(callback) { observerCallbacks.push(callback) }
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
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true, upstreamManaged: false } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage') return { ok: true, value: { indexedSessions: 0, projects: [], days: [], models: [], totals: {}, errors: [] } }
    if (endpoint === 'quota') return { ok: true, value: { serverTime: Date.now(), providers: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }

  try {
    const renderer = createRenderer(rpc, { featureSettings: { mobileAdaptation: true }, services: { layout: {
      toggleSidebar() { layoutCalls.toggleSidebar += 1 },
      closeDetails() { layoutCalls.closeDetails += 1 },
      openRightbar() {},
      closeRightbar() {},
    } } })
    globalThis.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
    globalThis.window.innerWidth = 390
    // 开 debug 参数：遥测行写入诊断条，测试直接断言芯片文本（含词典化原因值）
    globalThis.window.location = { search: '?dshsvc-mobile-debug=1', reload() {} }
    // debug 分支会往 window 挂 error/resize 监听（诊断条用），与 debug 芯片测试同款桩
    const windowListeners = new Map()
    globalThis.window.addEventListener = (type, handler) => {
      ;(windowListeners.get(type) || windowListeners.set(type, new Set()).get(type)).add(handler)
    }
    globalThis.window.removeEventListener = (type, handler) => { windowListeners.get(type)?.delete(handler) }
    // 横滚守卫的 computed overflow-x 桩：hScroller=auto（真横滚）、hClipper=hidden
    // （裁剪型溢出，不得误杀）、其余 visible。真实浏览器走 CSSOM，桩仅喂测试。
    globalThis.getComputedStyle = (el) => ({ overflowX: el === hScroller ? 'auto' : 'hidden' })
    await renderer.load()

    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), true)
    const fab = bodyEl.children.find((el) => el.attributes.has('data-dshsvc-fab'))
    assert.notEqual(fab, undefined)
    const chipText = () => {
      const chip = bodyEl.children.find((el) => el.attributes.has('data-dshsvc-debug'))
      return chip !== undefined && chip.textContent !== undefined ? chip.textContent : ''
    }
    // buildSurfaces 先建 workspace 再建 frame 观察者 → 最后一个即 frame 回调（同步读改）
    const sync = () => observerCallbacks[observerCallbacks.length - 1]([], () => {})
    const touchAt = (x, y, extra) => ({ touches: [{ clientX: x, clientY: y }], target: extra?.target ?? null })

    // —— 1. 官方右栏未就绪：右缘手势无效；左缘右滑开官方左抽屉 ——
    htmlEl.dispatch('touchstart', touchAt(388, 300))
    htmlEl.dispatch('touchmove', touchAt(360, 300))
    htmlEl.dispatch('touchmove', touchAt(326, 300))
    assert.equal(expandBtn.clickCalls, 0, 'right-edge gesture must be inert while no rightbar is mounted')

    htmlEl.dispatch('touchstart', touchAt(6, 300))
    htmlEl.dispatch('touchmove', touchAt(30, 302))
    htmlEl.dispatch('touchmove', touchAt(64, 302))
    assert.equal(layoutCalls.toggleSidebar, 1, 'left-edge rightward swipe opens the official drawer')
    // 遥测词典化：fire 后芯片显示本地化的种类标签与生效标记
    assert.match(chipText(), /左开/)
    assert.ok(chipText().includes('✓'))
    frame.removeAttribute('data-sidebar-collapsed')
    sync()
    assert.equal(fab.style.display, 'none')

    // 同一触摸内 fired 锁定：越阈后继续滑不重复翻转
    htmlEl.dispatch('touchmove', touchAt(140, 302))
    assert.equal(layoutCalls.toggleSidebar, 1)
    htmlEl.dispatch('touchend', {})

    // —— 2. 左抽屉开着：任意起点右往左滑关闭 ——
    htmlEl.dispatch('touchstart', touchAt(220, 400))
    htmlEl.dispatch('touchmove', touchAt(180, 402))
    htmlEl.dispatch('touchmove', touchAt(160, 402))
    assert.equal(layoutCalls.toggleSidebar, 2, 'leftward swipe anywhere closes the open left drawer')
    frame.setAttribute('data-sidebar-collapsed', '')
    sync()

    // 纵向主导作废：左缘起滑先下垂再横移，绝不能开抽屉（滚动/沉浸优先）
    htmlEl.dispatch('touchstart', touchAt(8, 200))
    htmlEl.dispatch('touchmove', touchAt(4, 230))
    htmlEl.dispatch('touchmove', touchAt(90, 230))
    assert.equal(layoutCalls.toggleSidebar, 2)

    // 多指（捏合）取消
    htmlEl.dispatch('touchstart', { touches: [{ clientX: 6, clientY: 100 }, { clientX: 30, clientY: 120 }], target: null })
    htmlEl.dispatch('touchmove', touchAt(80, 120))
    assert.equal(layoutCalls.toggleSidebar, 2)

    // 中途并指（评审 Spec 防御）：单指起滑后第二指落下 → move 阶段复查作废追踪
    htmlEl.dispatch('touchstart', touchAt(8, 300))
    htmlEl.dispatch('touchmove', touchAt(40, 300))
    htmlEl.dispatch('touchmove', { touches: [{ clientX: 80, clientY: 300 }, { clientX: 100, clientY: 320 }], target: null })
    htmlEl.dispatch('touchmove', touchAt(120, 300))
    assert.equal(layoutCalls.toggleSidebar, 2, 'a second finger joining mid-gesture must void the tracker')
    assert.match(chipText(), /多指/)

    // 双抽屉全关 + 非贴边起点：开启语义对齐关闭手势——任意起点横移即可开
    // （真机第三轮用户点名：贴边限制太严）。+x 开左抽屉、−x 开右栏（缺席则该向无效）
    htmlEl.dispatch('touchstart', touchAt(120, 300))
    htmlEl.dispatch('touchmove', touchAt(200, 300))
    assert.equal(layoutCalls.toggleSidebar, 3, 'interior rightward swipe opens the left drawer (close-gesture ergonomics)')
    frame.setAttribute('data-sidebar-collapsed', '')
    sync()
    htmlEl.dispatch('touchstart', touchAt(150, 300))
    htmlEl.dispatch('touchmove', touchAt(80, 300))
    assert.equal(layoutCalls.toggleSidebar, 3)
    assert.equal(expandBtn.clickCalls, 0, 'leftward swipe stays inert while no right-sidebar is mounted')
    // 遥测区分失败形态：左滑方向无效必须记录「右栏缺席」，而非笼统未触发
    assert.match(chipText(), /右栏缺席/)

    // —— 3. 官方右栏上线：进入会话挂载展开钮，右缘左滑开右栏 ——
    // 真实宿主下，SidebarPanel 连同其中的收起按钮 [data-sidebar-right-toggle] 在折叠态下
    // 依然常驻 DOM（仅未打 data-sidebar-right-open、带 aria-hidden="true"）。
    // 此时折叠态绝不可误报为展开态，左抽屉 FAB 必须保持可见，且向右滑必须开左抽屉。
    rightbarPanel.setAttribute('aria-hidden', 'true')
    bodyEl.appendChild(rightbarPanel)
    bodyEl.appendChild(expandBtn)
    sync()
    assert.equal(fab.style.display, 'flex', 'left drawer fab must stay visible when rightbar is mounted but collapsed')

    // 在右栏折叠态下，向右滑必须打开左抽屉，绝不可误判为「关闭右栏」
    const currentToggleSidebar = layoutCalls.toggleSidebar
    htmlEl.dispatch('touchstart', touchAt(100, 300))
    htmlEl.dispatch('touchmove', touchAt(180, 300))
    assert.equal(layoutCalls.toggleSidebar, currentToggleSidebar + 1, 'rightward swipe opens left drawer when rightbar is collapsed')
    assert.equal(toggleBtn.clickCalls, 0, 'opening the left drawer must not toggle the collapsed rightbar')
    layoutCalls.toggleSidebar = currentToggleSidebar // 下文的既有累计断言保持独立
    frame.setAttribute('data-sidebar-collapsed', '')
    sync()

    htmlEl.dispatch('touchstart', touchAt(388, 300))
    htmlEl.dispatch('touchmove', touchAt(360, 298))
    htmlEl.dispatch('touchmove', touchAt(330, 298))
    assert.equal(expandBtn.clickCalls, 1, 'leftward swipe from the right edge opens the official rightbar')
    // 手机全屏态：同一面板始终挂载，frame 的零宽轨折叠标记始终保留。
    expandBtn.remove()
    rightbarPanel.setAttribute('data-sidebar-right-open', '')
    rightbarPanel.removeAttribute('aria-hidden')
    sync()
    assert.equal(fab.style.display, 'none', 'right drawer open must hide the fab')

    // —— 4. 官方右栏开着：横滚内容内起点不关，其余起点左往右滑关 ——
    bodyEl.appendChild(hScroller)
    htmlEl.dispatch('touchstart', touchAt(120, 300, { target: hScroller }))
    htmlEl.dispatch('touchmove', touchAt(190, 300))
    assert.equal(toggleBtn.clickCalls, 0, 'horizontal scrolling content keeps its own swipe semantics')
    hScroller.remove()
    htmlEl.dispatch('touchstart', touchAt(120, 300))
    htmlEl.dispatch('touchmove', touchAt(185, 300))
    assert.equal(toggleBtn.clickCalls, 1, 'rightward swipe anywhere closes the open right drawer')
    rightbarPanel.removeAttribute('data-sidebar-right-open')
    rightbarPanel.setAttribute('aria-hidden', 'true')
    bodyEl.appendChild(expandBtn)
    frame.setAttribute('data-rightbar-collapsed', '')
    sync()
    assert.equal(fab.style.display, 'flex', 'right drawer closed restores the fab')

    // —— 5. 模态全屏态：边缘手势整套禁用 ——
    const modal = new FakeElement('div')
    modal.setAttribute('role', 'dialog')
    modal.setAttribute('aria-modal', 'true')
    bodyEl.appendChild(modal)
    htmlEl.dispatch('touchstart', touchAt(8, 300))
    htmlEl.dispatch('touchmove', touchAt(80, 300))
    assert.equal(layoutCalls.toggleSidebar, 3)
    htmlEl.dispatch('touchstart', touchAt(388, 300))
    htmlEl.dispatch('touchmove', touchAt(320, 300))
    assert.equal(expandBtn.clickCalls, 1)
    modal.remove()

    // —— 6. touchend 清追踪器：抬手后迟到的 move 不再翻转 ——
    htmlEl.dispatch('touchstart', touchAt(8, 300))
    htmlEl.dispatch('touchend', {})
    htmlEl.dispatch('touchmove', touchAt(90, 300))
    assert.equal(layoutCalls.toggleSidebar, 3)

    // —— 6b. 系统手势接管（touchcancel）补完：真机「贴边开不了、关正常」的主因。
    // 浏览器认领边缘横滑后以 touchcancel 收场，页面拿不到后续 move——此刻用取消
    // 事件的最终触点按放宽阈值补完，被截走的横滑转化为成功开合。
    htmlEl.dispatch('touchstart', touchAt(8, 300))
    htmlEl.dispatch('touchmove', touchAt(28, 303))
    htmlEl.dispatch('touchcancel', { changedTouches: [{ clientX: 36, clientY: 304 }], target: null })
    assert.equal(layoutCalls.toggleSidebar, 4, 'a system-stolen edge swipe completes on touchcancel')

    // 补完阈值(6)内的短横移被取消：不放行（静止触被系统取消 dx≈0 的形态）
    htmlEl.dispatch('touchstart', touchAt(8, 300))
    htmlEl.dispatch('touchcancel', { changedTouches: [{ clientX: 12, clientY: 300 }], target: null })
    assert.equal(layoutCalls.toggleSidebar, 4)

    // 纵向主导的原生滚动被接管：斜率检查拒绝补完
    htmlEl.dispatch('touchstart', touchAt(8, 300))
    htmlEl.dispatch('touchmove', touchAt(10, 340))
    htmlEl.dispatch('touchcancel', { changedTouches: [{ clientX: 12, clientY: 380 }], target: null })
    assert.equal(layoutCalls.toggleSidebar, 4, 'vertical scroll takeover must not complete an edge gesture')

    // 完整抬手但未达触发阈且无坐标的 touchend（桩 {}）：不补完也不崩
    htmlEl.dispatch('touchstart', touchAt(8, 300))
    htmlEl.dispatch('touchmove', touchAt(40, 300))
    htmlEl.dispatch('touchend', {})
    assert.equal(layoutCalls.toggleSidebar, 4)

    // —— 6b2. 快速短拂补完（仅贴边起滑的开启追踪）：未达完整阈就抬手的快拂，
    // 类原生抽屉的速度语义；位移不足 32px 的短拖仍不放行 ——
    htmlEl.dispatch('touchstart', touchAt(8, 300))
    htmlEl.dispatch('touchmove', touchAt(44, 302))
    htmlEl.dispatch('touchend', { changedTouches: [{ clientX: 52, clientY: 304 }], target: null })
    assert.equal(layoutCalls.toggleSidebar, 5, 'a fast short flick from the edge completes the open on touchend')

    // 关闭追踪不做短拂放大：开着时 -40px 快速抬手不关（完整阈仍是 56）
    frame.removeAttribute('data-sidebar-collapsed')
    sync()
    htmlEl.dispatch('touchstart', touchAt(200, 400))
    htmlEl.dispatch('touchmove', touchAt(160, 402))
    htmlEl.dispatch('touchend', { changedTouches: [{ clientX: 160, clientY: 402 }], target: null })
    assert.equal(layoutCalls.toggleSidebar, 5, 'the close path keeps its full 56px threshold')
    frame.setAttribute('data-sidebar-collapsed', '')
    sync()

    // —— 6c. 官方右栏同样受益：右缘起滑被系统接管 → 取消补完开右栏 ——
    htmlEl.dispatch('touchstart', touchAt(386, 300))
    htmlEl.dispatch('touchcancel', { changedTouches: [{ clientX: 350, clientY: 298 }], target: null })
    assert.equal(expandBtn.clickCalls, 2, 'stolen right-edge swipe opens the official rightbar on touchcancel')
    sync()

    // —— 6c2. 非贴边起滑不享受放宽补完：cancel 达阈也不补（系统竞争只在边缘）——
    htmlEl.dispatch('touchstart', touchAt(150, 300))
    htmlEl.dispatch('touchcancel', { changedTouches: [{ clientX: 158, clientY: 300 }], target: null })
    assert.equal(layoutCalls.toggleSidebar, 5)
    assert.equal(expandBtn.clickCalls, 2, 'non-edge origins complete only via the full threshold')

    // —— 6c3. 非贴边左滑 + 右栏在场：完整触发阈开右栏（方向任意起点结算）——
    htmlEl.dispatch('touchstart', touchAt(200, 300))
    htmlEl.dispatch('touchmove', touchAt(140, 300))
    assert.equal(expandBtn.clickCalls, 3, 'interior leftward swipe opens the official rightbar')
    assert.equal(layoutCalls.toggleSidebar, 5)

    // —— 6d. 贴边起滑但落在【真横滚】内容内：开启追踪不起 ——
    bodyEl.appendChild(hScroller)
    htmlEl.dispatch('touchstart', touchAt(6, 300, { target: hScroller }))
    htmlEl.dispatch('touchmove', touchAt(90, 300))
    assert.equal(layoutCalls.toggleSidebar, 5, 'edge swipe inside horizontally scrollable content must not open the drawer')
    hScroller.remove()

    // —— 6e. 裁剪型溢出（overflow-x:hidden）不是横滚语义：不误杀边缘手势 ——
    // 会话滚动体带宽代码块时横向溢出被裁掉，v1 守卫只看 scrollWidth 曾把
    // 整个对话页判成横滚区，真机表现为「开不了、关正常」
    bodyEl.appendChild(hClipper)
    htmlEl.dispatch('touchstart', touchAt(6, 300, { target: hClipper }))
    htmlEl.dispatch('touchmove', touchAt(70, 302))
    assert.equal(layoutCalls.toggleSidebar, 6, 'clipped horizontal overflow must not block the edge open')
    hClipper.remove()

    // —— 6f. 0.2.2-alpha.3：侧栏抽屉自身也是 role="dialog" aria-modal（aria-label=导航），
    // 不得被模态门控当成「模态打开」——否则抽屉开着时滑动手势（滑关/滑开）会被自己
    // 误杀（真机复现：开抽屉后左滑不关）。豁免按官方标记 data-shortcut-modal="sidebar"，
    // 真模态（无该标记）仍然整套禁用。 ——
    const drawerDialog = new FakeElement('div')
    drawerDialog.setAttribute('role', 'dialog')
    drawerDialog.setAttribute('aria-modal', 'true')
    drawerDialog.setAttribute('data-shortcut-modal', 'sidebar')
    bodyEl.appendChild(drawerDialog)
    htmlEl.dispatch('touchstart', touchAt(6, 300))
    htmlEl.dispatch('touchmove', touchAt(90, 300))
    assert.equal(layoutCalls.toggleSidebar, 7, 'the drawer being a dialog must not disable the edge gesture')
    drawerDialog.remove()

    // —— 7. 热关闭对称拆除 ——
    await renderer.setFeature?.('mobileAdaptation', false)
    assert.equal(htmlEl.attributes.has('data-dshsvc-mobile'), false)
    assert.equal(bodyEl.children.some((el) => el.attributes.has('data-dshsvc-fab')), false)
    htmlEl.dispatch('touchstart', touchAt(6, 300))
    htmlEl.dispatch('touchmove', touchAt(90, 300))
    assert.equal(layoutCalls.toggleSidebar, 7, 'no edge gestures after the engine is off')
  } finally {
    delete globalThis.document
    delete globalThis.MutationObserver
    delete globalThis.window.innerWidth
    delete globalThis.window.location.search
    delete globalThis.getComputedStyle
  }
})

test('session manager tab lists sessions with archive marks, size info, and deleted filter', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push(endpoint + (payload && payload.scope ? ':' + payload.scope : '')),
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  // 切到「维护 → 会话管理」：v0.35 默认停在「仅归档」视图（不全量拉取）。
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  assert.ok(calls.includes('sessions-list:archived'), 'default view requests the archived scope only')
  assert.equal(calls.includes('sessions-list:all'), false, 'no full refresh on open')
  // 默认仅归档：只显示归档行
  assert.equal(renderer.hasTest('sessions-row-session-live'), false, 'default archived view hides live sessions')
  assert.equal(renderer.hasTest('sessions-row-session-cold'), false, 'default archived view hides cold sessions')
  assert.equal(renderer.hasTest('sessions-row-session-archived'), true)
  assert.equal(renderer.hasTest('sessions-tag-archived-session-archived'), true, 'archived session shows archived tag')
  // 归档行：第三枚图标是「恢复」（不再是归档）；删除仍在「更多」菜单里。
  assert.equal(renderer.hasTest('sessions-row-archive-session-archived'), false, 'archived session has no archive icon')
  assert.equal(renderer.hasTest('sessions-row-unarchive-session-archived'), true, 'archived session shows the unarchive icon directly')
  assert.equal(renderer.findByTestId('sessions-row-unarchive-session-archived').props['aria-label'], '恢复')
  assert.equal(renderer.hasTest('sessions-row-delete-session-archived'), true, 'archived cold session keeps delete in the more menu')
  // v0.36：体积懒加载——打开即请求可见行体积；行内显示大小、无「—」占位。
  assert.ok(calls.includes('sessions-bytes'), 'lazy bytes RPC fires for visible rows')
  // 体积独立成列（sessions-size-*）：列头「体积」之下、数字右对齐；未返回前不占位（无「—」）。
  const archivedSize = nodeText(renderer.findByTestId('sessions-size-session-archived'))
  assert.equal(archivedSize.includes('—'), false, 'no dash placeholder for sizes')
  assert.ok(archivedSize.includes('1.0 KB'), 'lazy-loaded size appears after the bytes RPC resolves')
  // 移动端布局钩子：手机断点把行改成「信息整行 + 操作整行」，靠这三个属性定位；
  // 工具栏/搜索行同时是移动端栅格规则的锚点（没有 testid 时只能按结构猜，升降级易漂）。
  assert.equal(renderer.findByTestId('sessions-toolbar').props['data-testid'], 'sessions-toolbar')
  assert.equal(renderer.findByTestId('sessions-search-row').props['data-testid'], 'sessions-search-row')
  assert.equal(renderer.findByTestId('sessions-row-session-archived').props['data-dshsvc-session-row'], 'true')
  assert.ok(renderer.findNode((node) => node.props?.['data-dshsvc-session-info'] === 'true'), 'row info column is addressable')
  assert.ok(renderer.findNode((node) => node.props?.['data-dshsvc-session-actions'] === 'true'), 'row action column is addressable')

  // 切到「全部」：全量拉取 → live/cold 行出现
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.ok(calls.includes('sessions-list:all'))
  assert.equal(renderer.hasTest('sessions-row-session-live'), true)
  assert.equal(renderer.hasTest('sessions-row-session-cold'), true)
  assert.equal(renderer.hasTest('sessions-tag-live-session-live'), true, 'live session shows running tag')
  // 归档图标常驻行内：运行中 → 灰色禁用占位；冷会话 → 可点归档；两者都不再有「更多」菜单（无低频项）。
  assert.equal(renderer.hasTest('sessions-row-more-session-live'), false, 'live row has no low-frequency actions to put in a menu')
  const liveArchive = renderer.findByTestId('sessions-row-archive-session-live')
  assert.equal(liveArchive.props.disabled, true, 'running session archive icon is a disabled placeholder')
  assert.equal(liveArchive.props.title, '运行中的会话无法归档')
  assert.match(liveArchive.props.className, /dshsvc-btn--quiet/)
  assert.equal(renderer.hasTest('sessions-row-more-session-live'), false)
  assert.equal(renderer.hasTest('sessions-row-delete-session-live'), false, 'live session has no delete button')
  const coldArchive = renderer.findByTestId('sessions-row-archive-session-cold')
  assert.equal(coldArchive.props.disabled, false, 'cold session archive icon is enabled')
  assert.equal(renderer.hasTest('sessions-row-more-session-cold'), false, 'cold row archive moved out of the more menu')
  assert.equal(renderer.hasTest('sessions-row-delete-session-cold'), false, 'unarchived cold session has no delete button')
  assert.equal(renderer.hasTest('sessions-row-delete-session-archived'), true, 'archived cold session stays deletable')

  // 已删除筛选（scope=deleted）
  await renderer.findByTestId('sessions-filter-deleted').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-row-session-gone'), true, 'deleted record shown in deleted filter')
  assert.equal(renderer.hasTest('sessions-row-delete-session-gone'), false, 'deleted record is read-only')
  assert.equal(renderer.hasTest('sessions-row-clear-session-gone'), true, 'deleted record only offers clearing')
})

test('session manager row unarchive restores archived session and updates list', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-unarchive': (payload) => ({ ok: true, value: { archived: false, id: payload.id } }),
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()

  assert.equal(renderer.hasTest('sessions-row-unarchive-session-archived'), true)
  await renderer.findByTestId('sessions-row-unarchive-session-archived').props.onClick()
  await renderer.flush()

  assert.deepEqual(calls.filter((c) => c.endpoint === 'sessions-unarchive').map((c) => c.payload.id), ['session-archived'])
  assert.equal(renderer.hasTest('sessions-row-session-archived'), false, 'unarchived session is pruned from archived view')
})

test('session manager unarchive follows the current filter after an in-flight scope switch', async () => {
  for (const start of ['archived', 'all']) {
    let resolveUnarchive
    const renderer = sessionManagerRenderer(createSessionRpcMock({
      'sessions-unarchive': () => new Promise((resolve) => { resolveUnarchive = resolve }),
    }))
    await renderer.load()
    renderer.mount('settings.section')
    await renderer.flush()
    await renderer.findButton('维护').props.onClick()
    await renderer.flush()
    await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
    await renderer.flush()
    if (start === 'all') {
      await renderer.findByTestId('sessions-filter-all').props.onClick()
      await renderer.flush()
    }
    renderer.findByTestId('sessions-row-unarchive-session-archived').props.onClick()
    await renderer.flush()
    const target = start === 'archived' ? 'all' : 'archived'
    await renderer.findByTestId('sessions-filter-' + target).props.onClick()
    await renderer.flush()
    resolveUnarchive({ ok: true, value: { archived: false } })
    await renderer.flush()
    assert.equal(renderer.hasTest('sessions-row-session-archived'), target === 'all', start + ' → ' + target)
    assert.equal(renderer.hasTest('sessions-tag-archived-session-archived'), false)
  }
})

test('session manager restores live archived sessions individually and in batches without enabling deletion', async () => {
  for (const batch of [false, true]) {
    const calls = []
    const renderer = sessionManagerRenderer(createSessionRpcMock({
      onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
      'sessions-list': () => ({ ok: true, value: {
        available: true, canUnarchive: true,
        items: SESSION_LIST_VALUE.items.filter((item) => item.archived).map((item) => ({ ...item, live: true })),
        archivedIds: ['session-archived'], deleted: [],
      } }),
    }))
    await renderer.load()
    renderer.mount('settings.section')
    await renderer.flush()
    await renderer.findButton('维护').props.onClick()
    await renderer.flush()
    await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
    await renderer.flush()
    // 运行中的已归档会话：恢复图标直出、没有删除入口（也没有「更多」菜单可开）。
    assert.equal(renderer.hasTest('sessions-row-more-session-archived'), false)
    assert.equal(renderer.hasTest('sessions-row-delete-session-archived'), false)
    if (batch) {
      await renderer.findByTestId('sessions-batch-toggle').props.onClick()
      await renderer.flush()
      await renderer.findByTestId('sessions-select-all').props.onClick()
      await renderer.flush()
      assert.equal(renderer.findByTestId('sessions-batch-delete').props.disabled, true)
      assert.equal(renderer.findByTestId('sessions-batch-unarchive').props.disabled, false)
      await renderer.findByTestId('sessions-batch-unarchive').props.onClick()
    } else {
      assert.equal(renderer.hasTest('sessions-row-unarchive-session-archived'), true)
      await renderer.findByTestId('sessions-row-unarchive-session-archived').props.onClick()
    }
    await renderer.flush()
    assert.deepEqual(calls.filter((call) => call.endpoint === 'sessions-unarchive').map((call) => call.payload.id), ['session-archived'])
    assert.equal(renderer.hasTest('sessions-row-session-archived'), false)
  }
})

test('session manager row unarchive is hidden on legacy host lacking unarchive capability', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': () => ({
      ok: true,
      value: {
        available: true,
        canUnarchive: false,
        items: SESSION_LIST_VALUE.items.filter((item) => item.archived),
        archivedIds: SESSION_LIST_VALUE.archivedIds,
        deleted: [],
      },
    }),
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()

  assert.equal(renderer.hasTest('sessions-row-unarchive-session-archived'), false, 'legacy host hides the unarchive icon')
  // 归档槽回退为灰色占位（已归档、不可恢复）。
  const legacyPlaceholder = renderer.findByTestId('sessions-row-archive-session-archived')
  assert.equal(legacyPlaceholder.props.disabled, true)
  assert.equal(legacyPlaceholder.props.title, '已归档')
  assert.equal(renderer.hasTest('sessions-row-delete-session-archived'), true, 'legacy host still offers the archival delete action')
})

test('session manager list supports project (cwd) sorting rendered as grouped sections', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock())
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  const rowIds = () => renderer.findAllByTestIdPrefix('sessions-row-').filter((node) => !/^sessions-row-(view|export|archive|unarchive|delete|more|menu)-/.test(node.props['data-testid'])).map((node) => node.props['data-testid'])
  // 默认排序：创建时间倒序（live 3000 → cold 2000 → archived 1000）
  assert.deepEqual(rowIds(), ['sessions-row-session-live', 'sessions-row-session-cold', 'sessions-row-session-archived'])
  // 排序下拉包含「按项目」选项（zh/en 词典平衡由词典用例覆盖）
  const sortSelect = renderer.findByTestId('sessions-sort')
  const projectOption = sortSelect.children.find((option) => option.props.value === 'project')
  assert.notEqual(projectOption, undefined, 'sort dropdown offers the project option')
  assert.equal(projectOption.children[0], '按项目')
  // 切到「按项目」：按 cwd 分区显示——每个工作区一个分区头（路径 + 会话数），且默认折叠
  sortSelect.props.onChange({ target: { value: 'project' } })
  const groups = renderer.findAllByTestIdPrefix('sessions-project-group-')
  assert.equal(groups.length, 2, 'one section per project')
  assert.deepEqual(groups.map((node) => node.props['data-testid']), ['sessions-project-group-0', 'sessions-project-group-1'])
  assert.equal(renderer.findByTestId('sessions-project-header-0').props['data-project'], '/workspace')
  assert.equal(renderer.findByTestId('sessions-project-count-0').children[0], '2 个会话')
  // 默认折叠：分区头常驻、行不渲染；分区头带可点击语义与展开指示
  assert.equal(renderer.findByTestId('sessions-project-header-0').props['data-collapsed'], 'true')
  assert.equal(renderer.findByTestId('sessions-project-header-0').props['aria-expanded'], 'false')
  assert.equal(renderer.findByTestId('sessions-project-header-0').props.role, 'button')
  assert.ok(renderer.findByTestId('sessions-project-header-0').children.some((child) => child?.type === 'span'
    && child.children?.some((descendant) => descendant?.type === 'svg')), 'the project header uses an SVG disclosure glyph')
  assert.doesNotMatch(nodeText(renderer.findByTestId('sessions-project-header-0')), /[▸▾]/, 'the project header no longer renders a text glyph')
  assert.deepEqual(rowIds(), [], 'project sections are collapsed by default')
  // 点击分区头展开：行出现、同项目内最新在前；计数与 aria 同步翻转
  renderer.findByTestId('sessions-project-header-0').props.onClick()
  assert.equal(renderer.findByTestId('sessions-project-header-0').props['data-collapsed'], 'false')
  assert.equal(renderer.findByTestId('sessions-project-header-0').props['aria-expanded'], 'true')
  const group0Tests = renderer.findAllByTestIdPrefix('sessions-project-group-')[0].children.flat(Infinity).map((child) => child !== null && child !== undefined ? child.props?.['data-testid'] : undefined)
  assert.deepEqual(group0Tests.filter((id) => id !== undefined && id.startsWith('sessions-row-')), ['sessions-row-session-live', 'sessions-row-session-archived'], 'same project groups newest first')
  // 其他分区保持折叠，逐个展开
  assert.equal(renderer.findByTestId('sessions-project-header-1').props['data-collapsed'], 'true')
  assert.equal(rowIds().includes('sessions-row-session-cold'), false)
  renderer.findByTestId('sessions-project-header-1').props.onClick()
  assert.deepEqual(rowIds(), ['sessions-row-session-live', 'sessions-row-session-archived', 'sessions-row-session-cold'])
  // 再点收起第一个分区：只渲染展开的分区行
  renderer.findByTestId('sessions-project-header-0').props.onClick()
  assert.deepEqual(rowIds(), ['sessions-row-session-cold'])
  // 切换排序后滚动恢复上下文仍可计算（listScrollKey 含 sort）
  // 切回「按标题」：标题字母序，且回到平铺（无分区头）
  renderer.findByTestId('sessions-sort').props.onChange({ target: { value: 'title' } })
  assert.deepEqual(rowIds(), ['sessions-row-session-archived', 'sessions-row-session-cold', 'sessions-row-session-live'])
  assert.equal(renderer.findAllByTestIdPrefix('sessions-project-group-').length, 0, 'non-project sorts stay flat')
  // 再切回默认：创建时间倒序恢复
  renderer.findByTestId('sessions-sort').props.onChange({ target: { value: 'createdDesc' } })
  assert.deepEqual(rowIds(), ['sessions-row-session-live', 'sessions-row-session-cold', 'sessions-row-session-archived'])
})

test('long session lists render in batches while select-all, search, and project sections use the full set', async () => {
  const bulk = Array.from({ length: 75 }, (_, index) => {
    const suffix = String(index).padStart(2, '0')
    return {
      id: 'bulk-session-' + suffix,
      title: 'Bulk ' + suffix,
      cwd: index < 60 ? '/workspace/alpha' : '/workspace/beta',
      createdAt: 100000 - index,
      live: false,
      persisted: true,
      archived: false,
      bytes: 128 + index,
    }
  })
  const hits = Array.from({ length: 60 }, (_, index) => ({
    sessionId: 'bulk-hit-' + String(index).padStart(2, '0'),
    title: 'Hit ' + index,
    items: [{ seq: index + 1, snippet: 'bulk match ' + index }],
  }))
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': (payload) => {
      if (payload?.scope === 'archived') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: [] } }
      if (payload?.scope === 'deleted') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: [] } }
      return { ok: true, value: { available: true, items: bulk, archivedIds: [], deleted: [] } }
    },
    'sessions-bytes': (payload) => ({ ok: true, value: { bytes: Object.fromEntries((payload?.ids || []).map((id) => [id, 128])) } }),
    'sessions-search': (payload) => ({ ok: true, value: { available: true, query: payload?.query || '', scope: payload?.scope || 'all', hits } }),
  }))
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()

  const rowIds = () => renderer.findAllByTestIdPrefix('sessions-row-').filter((node) => !/^sessions-row-(view|export|archive|unarchive|delete|clear|more|menu)-/.test(node.props['data-testid'])).map((node) => node.props['data-testid'])
  assert.equal(rowIds().length, 50, 'only the first batch builds session rows')
  assert.equal(rowIds()[0], 'sessions-row-bulk-session-00')
  assert.equal(rowIds().includes('sessions-row-bulk-session-50'), false)
  assert.equal(renderer.findByTestId('sessions-list-show-more').children.join(''), '显示更多（剩余 25）')

  // 批量全选覆盖完整可见集合（75），不是只选中已渲染的前 50 行。
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-select-all').children.join(''), '全选全部 75 项（含 25 项未显示）')
  await renderer.findByTestId('sessions-select-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-selected-count').children.join(''), '已选择 75 项（含 25 项未显示）')
  renderer.findByTestId('sessions-list-show-more').props.onClick()
  await renderer.flush()
  assert.equal(rowIds().length, 75)
  assert.equal(renderer.hasTest('sessions-list-show-more'), false)
  assert.equal(renderer.findByTestId('sessions-selected-count').children.join(''), '已选择 75 项', 'the warning clears once every selected row is shown')
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()

  // 搜索结果同样分批渲染，显示更多后末页命中可用。
  renderer.findByTestId('sessions-search-input').props.onChange({ target: { value: 'bulk' } })
  await renderer.flush()
  await renderer.advanceTimer(300)
  await renderer.flush()
  assert.equal(renderer.findAllByTestIdPrefix('sessions-hit-open-').length, 50)
  assert.equal(renderer.findByTestId('sessions-search-show-more').children.join(''), '显示更多（剩余 10）')
  renderer.findByTestId('sessions-search-show-more').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findAllByTestIdPrefix('sessions-hit-open-').length, 60)
  assert.equal(renderer.hasTest('sessions-hit-open-bulk-hit-59'), true)
  assert.equal(renderer.hasTest('sessions-search-show-more'), false)

  // 按项目分组：分组计数仍按完整项目计算，展开后跨分组共享渲染批次预算。
  renderer.findByTestId('sessions-search-input').props.onChange({ target: { value: '' } })
  await renderer.flush()
  renderer.findByTestId('sessions-sort').props.onChange({ target: { value: 'project' } })
  await renderer.flush()
  assert.equal(renderer.findAllByTestIdPrefix('sessions-project-group-').length, 2)
  assert.deepEqual(rowIds(), [], 'project sections stay collapsed by default')
  await renderer.findByTestId('sessions-project-header-0').props.onClick()
  await renderer.flush()
  assert.equal(rowIds().length, 50)
  assert.equal(renderer.findByTestId('sessions-list-show-more').children.join(''), '显示更多（剩余 10）')
  await renderer.findByTestId('sessions-project-header-1').props.onClick()
  await renderer.flush()
  assert.equal(rowIds().length, 50, 'both expanded projects share the batch budget')
  assert.equal(rowIds().includes('sessions-row-bulk-session-60'), true, 'the second expanded project keeps at least one visible row')
  assert.equal(rowIds().includes('sessions-row-bulk-session-49'), false, 'the earlier project yields one row of budget to avoid an empty section')
  assert.equal(renderer.findByTestId('sessions-project-count-1').children.join(''), '15 个会话')
  assert.equal(renderer.findByTestId('sessions-list-show-more').children.join(''), '显示更多（剩余 25）')
  renderer.findByTestId('sessions-list-show-more').props.onClick()
  await renderer.flush()
  assert.equal(rowIds().length, 75)
  assert.equal(renderer.hasTest('sessions-list-show-more'), false)
})

test('session manager batch mode supports multi-select, actions, select all, clear all, and resets across views', async () => {
  const calls = []
  const downloaded = []
  const previousFetch = globalThis.fetch
  const previousDocument = globalThis.document
  globalThis.fetch = async (url, options) => {
    downloaded.push({ url, method: options?.method })
    return { ok: true, status: 200 }
  }
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'a')
      return { href: '', download: '', click() { downloaded.push({ href: this.href, download: this.download }) } }
    },
  }
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-export': (payload) => ({ ok: true, value: { url: '/api/session.export?sessionId=' + payload.id + '&includeDescendants=true', includesDescendants: true } }),
    'sessions-archive': (payload) => ({ ok: true, value: { results: payload.planId.replace('archive:', '').split(',').map(id => ({ id, archived: true, cleanup: { status: 'unknown' } })) } }),
    'sessions-delete-plan': (payload) => ({ ok: true, value: { planId: 'plan:' + payload.ids.join(','), sessions: payload.ids.map((id) => ({ ...SESSION_LIST_VALUE.items.find((item) => item.id === id), bytes: 1024, archived: true })), consequences: ['deletes-session-log'], expiresAt: Date.now() + 300000 } }),
    'sessions-delete': (payload) => ({ ok: true, value: { results: payload.planId.replace('plan:', '').split(',').map((id) => ({ id, ok: true })) } }),
  }))

  try {
    await renderer.load()
    renderer.mount('settings.section')
    await renderer.flush()
    await renderer.findButton('维护').props.onClick()
    await renderer.flush()
    await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
    await renderer.flush()

    assert.equal(renderer.hasTest('sessions-batch-toggle'), true, 'normal session list exposes batch selection')
    assert.equal(renderer.hasTest('sessions-select-session-archived'), false, 'row checkboxes stay hidden before entering batch mode')
    assert.equal(renderer.findByTestId('sessions-row-session-archived').props.onClick, undefined, 'ordinary rows do not replace their explicit action buttons')
    await renderer.findByTestId('sessions-batch-toggle').props.onClick()
    await renderer.flush()
    assert.equal(renderer.findByTestId('sessions-batch-toggle').children[0], '退出批量')
    assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 0 项')
    assert.equal(renderer.hasTest('sessions-select-session-archived'), true)
    assert.equal(renderer.hasTest('sessions-row-view-session-archived'), false, 'batch mode hides per-row actions')
    assert.equal(renderer.hasTest('sessions-row-more-session-archived'), false, 'batch mode also hides the row action menu trigger')

    await renderer.findByTestId('sessions-row-session-archived').props.onClick()
    await renderer.flush()
    assert.equal(renderer.findByTestId('sessions-select-session-archived').props.checked, true, 'clicking anywhere on a batch row selects it')
    await renderer.findByTestId('sessions-row-session-archived').props.onClick()
    await renderer.flush()
    assert.equal(renderer.findByTestId('sessions-select-session-archived').props.checked, false, 'clicking a selected batch row clears it')
    let checkboxClickStopped = false
    renderer.findByTestId('sessions-select-session-archived').props.onClick({ stopPropagation() { checkboxClickStopped = true } })
    assert.equal(checkboxClickStopped, true, 'checkbox clicks do not bubble into the row and toggle twice')
    await renderer.findByTestId('sessions-select-session-archived').props.onChange({ target: { checked: true } })
    await renderer.flush()
    assert.equal(renderer.findByTestId('sessions-select-session-archived').props.checked, true)
    assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 1 项')
    const selectedRow = renderer.findByTestId('sessions-row-session-archived')
    assert.equal(selectedRow.props.style.background, 'transparent', 'selection must not replace the row background color')
    assert.match(selectedRow.props.style.boxShadow, /brand-primary/, 'selection uses a narrow accent marker instead')
    assert.equal(renderer.findByTestId('sessions-batch-export').props.disabled, false)
    assert.equal(renderer.findByTestId('sessions-batch-archive').props.disabled, true, 'already archived rows are not archive candidates')
    assert.equal(renderer.findByTestId('sessions-batch-unarchive').props.disabled, false, 'already archived rows are unarchive candidates')
    assert.equal(renderer.findByTestId('sessions-batch-delete').props.disabled, false)
    assert.equal(renderer.findByTestId('sessions-select-all').children[0], '取消全选', 'single visible row means manual selection reaches all-selected state')

    await renderer.findByTestId('sessions-batch-export').props.onClick()
    await renderer.flush()
    assert.deepEqual(calls.filter((call) => call.endpoint === 'sessions-export').map((call) => call.payload.id), ['session-archived'])
    assert.ok(downloaded.some((item) => item.download === 'dsh-session-session-archived.zip'), 'batch export triggers the official download path')

    await renderer.findByTestId('sessions-select-all').props.onClick()
    await renderer.flush()
    assert.equal(renderer.findByTestId('sessions-select-session-archived').props.checked, false)
    assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 0 项')
    assert.equal(renderer.findByTestId('sessions-select-all').children[0], '全选')

    await renderer.findByTestId('sessions-filter-all').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('sessions-batch-bar'), false, 'changing filters exits batch mode')
    await renderer.findByTestId('sessions-batch-toggle').props.onClick()
    await renderer.flush()
    await renderer.findByTestId('sessions-select-session-cold').props.onChange({ target: { checked: true } })
    await renderer.flush()
    assert.equal(renderer.findByTestId('sessions-batch-archive').props.disabled, false)
    assert.equal(renderer.findByTestId('sessions-batch-delete').props.disabled, true)
    await renderer.findByTestId('sessions-batch-archive').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('sessions-archive-modal'), true)
    assert.equal(calls.filter(call => call.endpoint === 'sessions-archive').length, 0, 'preview must not archive')
    await renderer.findByTestId('sessions-archive-confirm').props.onClick()
    await renderer.flush()
    assert.deepEqual(calls.filter((call) => call.endpoint === 'sessions-archive').map((call) => call.payload.planId), ['archive:session-cold'])
    assert.equal(renderer.hasTest('sessions-tag-archived-session-cold'), true, 'batch archive updates the local row immediately')

    await renderer.findByTestId('sessions-select-all').props.onClick()
    await renderer.flush()
    assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 3 项')
    assert.equal(renderer.findByTestId('sessions-select-session-live').props.checked, true)
    assert.equal(renderer.findByTestId('sessions-select-session-cold').props.checked, true)
    assert.equal(renderer.findByTestId('sessions-select-session-archived').props.checked, true)

    await renderer.findByTestId('sessions-batch-delete').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('sessions-delete-modal'), true, 'batch delete still requires the confirmation modal')
    const batchPlanCalls = calls.filter((call) => call.endpoint === 'sessions-delete-plan')
    assert.equal(batchPlanCalls.length, 1, 'batch delete requests one plan for the whole selection')
    assert.deepEqual(batchPlanCalls[0].payload.ids, ['session-cold', 'session-archived'], 'only archived non-live selections receive delete plans')
    assert.match(batchPlanCalls[0].payload.requestId, /^[A-Za-z0-9-]{8,100}$/, 'the client supplies a bounded random request id')
    await renderer.findByTestId('sessions-delete-confirm').props.onClick()
    await renderer.flush()
    assert.deepEqual(calls.filter((call) => call.endpoint === 'sessions-delete').map((call) => call.payload.planId), ['plan:session-cold,session-archived'])
    assert.equal(renderer.hasTest('sessions-row-session-live'), true, 'live selections are never deleted')
    assert.equal(renderer.hasTest('sessions-row-session-cold'), false)
    assert.equal(renderer.hasTest('sessions-row-session-archived'), false)
    assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 1 项', 'selection prunes deleted rows and keeps the remaining live row')

    await renderer.findByTestId('sessions-batch-toggle').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('sessions-batch-bar'), false)
    assert.equal(renderer.hasTest('sessions-row-view-session-live'), true, 'leaving batch mode restores row actions')

    const searchInput = renderer.findByTestId('sessions-search-input')
    searchInput.props.onChange({ target: { value: 'answer' } })
    await renderer.flush()
    assert.equal(renderer.hasTest('sessions-batch-toggle'), false, 'search results do not expose batch selection')

    await renderer.findByTestId('sessions-filter-deleted').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('sessions-batch-toggle'), true, 'deleted records support batch selection for clearing')
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch
    else globalThis.fetch = previousFetch
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
})

test('session manager identifies subagent sessions with a badge, a subagent-only filter, and one-click batch selection', async () => {
  const subagentList = {
    available: true,
    items: [
      { id: 'session-main', title: 'Main talk', cwd: '/workspace', createdAt: 5000, live: true, persisted: true, archived: false, subagent: false },
      { id: 'session-sub-one', title: 'Sub one', cwd: '/workspace', createdAt: 4000, live: false, persisted: true, archived: false, subagent: true },
      { id: 'session-sub-two', title: 'Sub two', cwd: '/workspace', createdAt: 3000, live: false, persisted: true, archived: false, subagent: true },
      { id: 'session-archived-main', title: 'Archived main', cwd: '/workspace', createdAt: 2000, live: false, persisted: true, archived: true, subagent: false },
      { id: 'session-forked', title: 'Forked talk', cwd: '/workspace', createdAt: 1000, live: false, persisted: true, archived: false, subagent: false },
    ],
    archivedIds: ['session-archived-main'],
    deleted: [{ id: 'session-gone', title: 'Gone session', cwd: '/tmp', deletedAt: 500 }],
  }
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': (payload) => {
      const scope = payload?.scope || 'all'
      if (scope === 'archived') return { ok: true, value: { available: true, items: subagentList.items.filter((item) => item.archived), archivedIds: subagentList.archivedIds, deleted: [] } }
      if (scope === 'deleted') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: subagentList.deleted } }
      return { ok: true, value: subagentList }
    },
  }))
  const rowIds = () => renderer.findAllByTestIdPrefix('sessions-row-').filter((node) => !/^sessions-row-(view|export|archive|unarchive|delete|more|menu)-/.test(node.props['data-testid'])).map((node) => node.props['data-testid'])

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()

  // 默认普通模式：批量条不可见
  assert.equal(renderer.hasTest('sessions-batch-bar'), false, 'panel opens in normal mode by default')

  // 默认「仅归档」视图：归档的非子代理行无徽标；子代理限定是复选框（收纳后与「仅搜归档」同行）
  assert.equal(renderer.hasTest('sessions-tag-subagent-session-archived-main'), false, 'non-subagent rows carry no subagent badge')
  const subagentBox = renderer.findByTestId('sessions-filter-subagent')
  assert.equal(subagentBox.props.type, 'checkbox')
  assert.equal(subagentBox.props.checked, false)

  // 进入批量：归档视图无子代理行 → 「选中子代理」整键隐藏（隐藏代替禁用）
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-batch-select-subagents'), false, 'the quick select stays hidden when no subagent rows are visible')

  // 切「全部」（切筛选退出批量）：子代理行带徽标，非子代理行（含纯 fork 血统）不带
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-batch-bar'), false, 'changing filters exits batch mode')
  assert.equal(renderer.hasTest('sessions-tag-subagent-session-sub-one'), true)
  assert.equal(renderer.hasTest('sessions-tag-subagent-session-sub-two'), true)
  assert.equal(renderer.hasTest('sessions-tag-subagent-session-main'), false)
  assert.equal(renderer.hasTest('sessions-tag-subagent-session-forked'), false)
  assert.equal(renderer.hasTest('sessions-tag-subagent-session-archived-main'), false)
  assert.deepEqual(rowIds().length, 5)

  // 仅子代理复选框：普通态同样可用，勾选后只剩子代理行，取消恢复全量
  renderer.findByTestId('sessions-filter-subagent').props.onChange({ target: { checked: true } })
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-filter-subagent').props.checked, true)
  assert.deepEqual(rowIds(), ['sessions-row-session-sub-one', 'sessions-row-session-sub-two'])
  renderer.findByTestId('sessions-filter-subagent').props.onChange({ target: { checked: false } })
  await renderer.flush()
  assert.deepEqual(rowIds().length, 5)

  // 批量态一键选中子代理：追加语义（不清既有选择）、重复点击不重复计数
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-batch-select-subagents').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 2 项')
  assert.equal(renderer.findByTestId('sessions-select-session-sub-one').props.checked, true)
  assert.equal(renderer.findByTestId('sessions-select-session-sub-two').props.checked, true)
  assert.equal(renderer.findByTestId('sessions-select-session-main').props.checked, false)
  await renderer.findByTestId('sessions-batch-select-subagents').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 2 项', 'repeated clicks must not duplicate the selection')

  // 全选后勾选仅子代理：隐藏行同步出选择集（计数裁剪），复选框不退出批量态
  await renderer.findByTestId('sessions-select-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 5 项')
  renderer.findByTestId('sessions-filter-subagent').props.onChange({ target: { checked: true } })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-batch-bar'), true, 'the subagent qualifier stays available inside batch mode')
  assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 2 项', 'hidden non-subagent rows are pruned from the selection')
  assert.deepEqual(rowIds(), ['sessions-row-session-sub-one', 'sessions-row-session-sub-two'])

  // 「已删除」视图：复选框隐藏（墓碑记录无子代理标志）
  await renderer.findByTestId('sessions-filter-deleted').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-filter-subagent'), false, 'the subagent qualifier stays hidden in the deleted view')
})

test('session manager overview charts filter the list and prune batch selections', async () => {
  const now = new Date()
  const monthKeyOf = (value) => { const date = new Date(value); return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') }
  const thisMonth = new Date(now.getFullYear(), now.getMonth(), 15, 12).getTime()
  const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 15, 12).getTime()
  const thisKey = monthKeyOf(thisMonth)
  const prevKey = monthKeyOf(prevMonth)
  const threeAgo = new Date(now.getFullYear(), now.getMonth() - 3, 15, 12).getTime()
  const gapKey = monthKeyOf(new Date(now.getFullYear(), now.getMonth() - 2, 15, 12).getTime())
  const overviewItems = [
    { id: 'ov-live', title: 'Overview live', cwd: '/p1', createdAt: thisMonth, live: true, persisted: true, archived: false, subagent: false },
    { id: 'ov-arch', title: 'Overview archived', cwd: '/p1', createdAt: prevMonth, live: false, persisted: true, archived: true, subagent: false },
    { id: 'ov-sub', title: 'Overview subagent', cwd: '/p2', createdAt: prevMonth, live: false, persisted: true, archived: false, subagent: true },
    { id: 'ov-gap', title: 'Overview gap', cwd: '/p3', createdAt: threeAgo, live: false, persisted: true, archived: false, subagent: false },
    { id: 'ov-old', title: 'Overview old', cwd: '/p3', createdAt: 3000, live: false, persisted: true, archived: false, subagent: false },
  ]
  const overviewValue = { available: true, items: overviewItems, archivedIds: ['ov-arch'], deleted: [] }
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': (payload) => {
      const scope = payload?.scope || 'all'
      if (scope === 'archived') return { ok: true, value: { ...overviewValue, items: overviewItems.filter((item) => item.archived) } }
      if (scope === 'deleted') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: [] } }
      return { ok: true, value: overviewValue }
    },
    'sessions-bytes': () => ({ ok: true, value: { bytes: { 'ov-live': 1024, 'ov-arch': 2048, 'ov-sub': 512, 'ov-gap': 256, 'ov-old': 256 } } }),
  }))
  const rowIds = () => renderer.findAllByTestIdPrefix('sessions-row-').filter((node) => !/^sessions-row-(view|export|archive|unarchive|delete|clear|more|menu)-/.test(node.props['data-testid'])).map((node) => node.props['data-testid'])
  const metricText = (testId) => {
    const value = renderer.findByTestId(testId).children[1]
    return Array.isArray(value.children) ? value.children.join('') : String(value.children)
  }

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()

  // 默认仅归档视图：总览只聚合当前 scope（1 项），不提前暴露全量
  assert.equal(metricText('sessions-overview-metric-total'), '1')

  // 切「全部」：指标五格 = facet 全量聚合（不受任何筛选影响）
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.equal(metricText('sessions-overview-metric-total'), '5')
  assert.equal(metricText('sessions-overview-metric-active'), '1')
  assert.equal(metricText('sessions-overview-metric-archived'), '1')
  assert.equal(metricText('sessions-overview-metric-subagent'), '1')
  assert.equal(metricText('sessions-overview-metric-bytes'), '4.0 KB')

  // 圆环分段 + 图例 + 月份柱（跳零：窗口内的零月份不出柱）+ 年度柱（窗口前每年一根）都在场
  assert.notEqual(renderer.findByTestId('sessions-overview-donut-segment-/p1'), undefined)
  assert.notEqual(renderer.findByTestId('sessions-overview-donut-segment-/p2'), undefined)
  assert.notEqual(renderer.findByTestId('sessions-overview-donut-segment-/p3'), undefined)
  assert.notEqual(renderer.findByTestId('sessions-overview-month-' + thisKey), undefined)
  assert.notEqual(renderer.findByTestId('sessions-overview-month-' + prevKey), undefined)
  assert.equal(renderer.hasTest('sessions-overview-month-' + gapKey), false, 'zero months inside the window are skipped')
  assert.notEqual(renderer.findByTestId('sessions-overview-year-1970'), undefined)
  assert.equal(renderer.findByTestId('sessions-overview-month-' + thisKey).props.style.flex, '1 1 0', 'bars flex to fill the container instead of scrolling')

  // 年度柱下钻：点 1970 → 该年月份（跳零）+ 返回钮；返回后年度柱恢复
  await renderer.findByTestId('sessions-overview-year-1970').props.onClick()
  await renderer.flush()
  assert.notEqual(renderer.findByTestId('sessions-overview-month-1970-01'), undefined)
  assert.notEqual(renderer.findByTestId('sessions-overview-back'), undefined)
  assert.equal(renderer.hasTest('sessions-overview-year-1970'), false, 'year bars give way to the drilled year months')
  await renderer.findByTestId('sessions-overview-back').props.onClick()
  await renderer.flush()
  assert.notEqual(renderer.findByTestId('sessions-overview-year-1970'), undefined)

  // 点圆环分段：列表只剩该项目行，项目 chip 出现
  await renderer.findByTestId('sessions-overview-donut-segment-/p1').props.onClick()
  await renderer.flush()
  assert.equal(rowIds().length, 2, 'project segment filters the rows')
  assert.notEqual(renderer.findByTestId('sessions-overview-chip-project'), undefined)

  // 叠加月份柱（交集语义）：上月 → 只剩 ov-arch；再点同柱取消月份
  await renderer.findByTestId('sessions-overview-month-' + prevKey).props.onClick()
  await renderer.flush()
  assert.deepEqual(rowIds(), ['sessions-row-ov-arch'])
  assert.notEqual(renderer.findByTestId('sessions-overview-chip-month'), undefined)
  await renderer.findByTestId('sessions-overview-month-' + prevKey).props.onClick()
  await renderer.flush()
  assert.equal(rowIds().length, 2, 'clicking the active month bar clears the month filter')

  // 图例按钮同语义：点 /p2 → 只剩子代理行；再点取消
  await renderer.findByTestId('sessions-overview-legend-/p2').props.onClick()
  await renderer.flush()
  assert.deepEqual(rowIds(), ['sessions-row-ov-sub'])
  await renderer.findByTestId('sessions-overview-legend-/p2').props.onClick()
  await renderer.flush()
  assert.equal(rowIds().length, 5)

  // chip × 清除对应筛选；「清除图表筛选」一键全清
  await renderer.findByTestId('sessions-overview-donut-segment-/p1').props.onClick()
  await renderer.findByTestId('sessions-overview-month-' + prevKey).props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-overview-chip-project').props.onClick()
  await renderer.flush()
  assert.equal(rowIds().length, 2, 'project chip clears only the project filter')
  assert.equal(renderer.hasTest('sessions-overview-chip-project'), false)
  assert.notEqual(renderer.findByTestId('sessions-overview-chip-month'), undefined)
  await renderer.findByTestId('sessions-overview-chip-clear').props.onClick()
  await renderer.flush()
  assert.equal(rowIds().length, 5)
  assert.equal(renderer.hasTest('sessions-overview-chips'), false, 'chip row disappears when no chart filter is active')

  // 折叠：图表与指标都收起，再展开恢复
  await renderer.findByTestId('sessions-overview-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-overview-donut'), false, 'collapsing hides the charts')
  assert.equal(renderer.hasTest('sessions-overview-metric-total'), false, 'collapsing hides the metrics')
  await renderer.findByTestId('sessions-overview-toggle').props.onClick()
  await renderer.flush()
  assert.notEqual(renderer.findByTestId('sessions-overview-metric-total'), undefined)

  // 批量态：图表筛选不退出批量、选择集自动裁剪
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  renderer.findByTestId('sessions-select-ov-live').props.onChange({ target: { checked: true } })
  renderer.findByTestId('sessions-select-ov-arch').props.onChange({ target: { checked: true } })
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 2 项')
  await renderer.findByTestId('sessions-overview-month-' + prevKey).props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-batch-bar'), true, 'chart filters do not exit batch mode')
  assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 1 项', 'rows hidden by chart filters are pruned from the selection')
  await renderer.findByTestId('sessions-overview-chip-clear').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 1 项', 'pruning is destructive: clearing the filter does not restore rows hidden at selection time')
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()

  // 切 scope 与搜索词同批清空图表筛选
  await renderer.findByTestId('sessions-overview-month-' + prevKey).props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-filter-archived').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-overview-chip-month'), false, 'changing scope clears chart filters')

  // 指标格点击：已归档格切换 scope；子代理格 toggle 正交筛选；总会话格清除图表筛选
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-overview-metric-archived').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-row-ov-live'), false, 'archived metric cell switches to the archived scope')
  assert.equal(renderer.hasTest('sessions-row-ov-arch'), true)
  renderer.findByTestId('sessions-overview-metric-subagent').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-row-ov-arch'), false, 'subagent metric cell toggles the subagent qualifier')
  renderer.findByTestId('sessions-overview-metric-subagent').props.onClick()
  renderer.findByTestId('sessions-overview-metric-total').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-row-ov-arch'), true, 'total metric cell clears chart filters without touching the scope')
})

test('session overview year bars aggregate the full calendar year alongside the rolling month window', async (t) => {
  const previousTZ = process.env.TZ
  process.env.TZ = 'Asia/Shanghai'
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-03-15T12:00:00Z') })
  const at = (year, month, day) => new Date(year, month, day, 12).getTime()
  const items = [
    { id: 'fy-jan-1', title: 'Jan 1', cwd: '/p1', createdAt: at(2025, 0, 5), live: false, persisted: true, archived: false },
    { id: 'fy-jan-2', title: 'Jan 2', cwd: '/p1', createdAt: at(2025, 0, 10), live: false, persisted: true, archived: false },
    { id: 'fy-jan-3', title: 'Jan 3', cwd: '/p1', createdAt: at(2025, 0, 15), live: false, persisted: true, archived: false },
    { id: 'fy-apr-1', title: 'Apr 1', cwd: '/p1', createdAt: at(2025, 3, 10), live: false, persisted: true, archived: false },
    { id: 'fy-apr-2', title: 'Apr 2', cwd: '/p1', createdAt: at(2025, 3, 20), live: false, persisted: true, archived: false },
  ]
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': () => ({ ok: true, value: { available: true, items, archivedIds: [], deleted: [] } }),
    'sessions-bytes': () => ({ ok: true, value: { bytes: {} } }),
  }))
  try {
    await openSessionManagerList(renderer)
    const yearBar = renderer.findByTestId('sessions-overview-year-2025')
    assert.match(yearBar.props.title, /2025.*· 5$/, 'year bar counts January sessions outside the window plus April sessions inside it')
    await yearBar.props.onClick()
    await renderer.flush()
    assert.match(renderer.findByTestId('sessions-overview-month-2025-01').props.title, /2025-01: 3$/)
    assert.match(renderer.findByTestId('sessions-overview-month-2025-04').props.title, /2025-04: 2$/, 'drilled months retain the part of the year already visible in the rolling window')
  } finally {
    renderer.disposeFactory()
    t.mock.timers.reset()
    if (previousTZ === undefined) delete process.env.TZ
    else process.env.TZ = previousTZ
  }
})

test('session manager batch archive shows live progress while the host executes', async () => {
  let releaseArchive = null
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint) => calls.push(endpoint),
    'sessions-list': (payload) => {
      const scope = payload?.scope || 'all'
      if (scope !== 'all') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: [] } }
      return { ok: true, value: { available: true, items: [
        { id: 'pg-a', title: 'Progress A', cwd: '/workspace', createdAt: 3000, live: false, persisted: true, archived: false, bytes: 100 },
        { id: 'pg-b', title: 'Progress B', cwd: '/workspace', createdAt: 2000, live: false, persisted: true, archived: false, bytes: 200 },
      ], archivedIds: [], deleted: [] } }
    },
    'sessions-archive': (payload) => new Promise((resolve) => {
      releaseArchive = () => resolve({ ok: true, value: { results: payload.planId.replace('archive:', '').split(',').map(id => ({ id, archived: true, cleanup: { status: 'unknown' } })) } })
    }),
    'sessions-archive-progress': (payload) => ({ ok: true, value: { done: 1, total: payload.planId.replace('archive:', '').split(',').length } }),
  }))
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()

  // 全选两行 → 归档 → 确认模态 → 确认执行（RPC 人为挂起）
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-select-all').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-batch-archive').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-archive-modal'), true)
  await renderer.findByTestId('sessions-archive-confirm').props.onClick()
  await renderer.flush()

  // 执行在途：进度行出现并随轮询更新；落定后进度清除、结果摘要出现
  assert.equal(renderer.hasTest('sessions-archive-progress'), true)
  const progressNode = renderer.findByTestId('sessions-archive-progress')
  const progressText = Array.isArray(progressNode.children) ? progressNode.children.join('') : String(progressNode.children)
  assert.match(progressText, /正在归档 1\/2/)
  assert.equal(renderer.pendingTimerDelays().includes(800), true, 'archive progress chains a cancellable timer')
  const progressCallsBeforeSettle = calls.filter((endpoint) => endpoint === 'sessions-archive-progress').length
  releaseArchive()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-archive-progress'), false, 'progress line clears when execution settles')
  assert.equal(renderer.hasTest('sessions-tag-archived-pg-a'), true, 'settled archive syncs row archived tags')
  const announcement = renderer.findByTestId('sessions-archive-announcement')
  const announcementText = Array.isArray(announcement.children) ? announcement.children.join('') : String(announcement.children)
  assert.match(announcementText, /2\/2/, 'all-success settles via the live announcement, not a result block')
  assert.equal(renderer.pendingTimerDelays().includes(800), false, 'settlement cancels the archive progress timer')
  assert.equal(calls.filter((endpoint) => endpoint === 'sessions-archive-progress').length, progressCallsBeforeSettle)
})

test('session manager unmount cancels pending archive progress polling', async () => {
  let releaseArchive = null
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint) => calls.push(endpoint),
    'sessions-list': () => ({ ok: true, value: { available: true, items: [
      { id: 'um-a', title: 'Unmount A', cwd: '/workspace', createdAt: 3000, live: false, persisted: true, archived: false, bytes: 100 },
      { id: 'um-b', title: 'Unmount B', cwd: '/workspace', createdAt: 2000, live: false, persisted: true, archived: false, bytes: 200 },
    ], archivedIds: [], deleted: [] } }),
    'sessions-archive': () => new Promise((resolve) => {
      releaseArchive = () => resolve({ ok: true, value: { results: [
        { id: 'um-a', archived: true, cleanup: { status: 'unknown' } },
        { id: 'um-b', archived: true, cleanup: { status: 'unknown' } },
      ] } })
    }),
    'sessions-archive-progress': () => ({ ok: true, value: { done: 1, total: 2 } }),
  }))
  await openSessionManagerList(renderer)
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-select-all').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-batch-archive').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-archive-confirm').props.onClick()
  await renderer.flush()
  assert.equal(renderer.pendingTimerDelays().includes(800), true)
  const progressCalls = calls.filter((endpoint) => endpoint === 'sessions-archive-progress').length
  renderer.unmount('settings.section')
  assert.equal(renderer.pendingTimerDelays().includes(800), false, 'unmount cancels the pending archive progress timer')
  await renderer.flush()
  assert.equal(calls.filter((endpoint) => endpoint === 'sessions-archive-progress').length, progressCalls, 'no archive progress RPC is sent after unmount')
  releaseArchive()
  await renderer.flush()
  renderer.disposeFactory()
})

test('session manager batch delete previews once with progress after 800ms and rejects failed previews as a whole', async () => {
  let releasePlan = null
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-delete-plan': () => new Promise((resolve) => {
      releasePlan = () => resolve({ ok: false, error: 'delete-busy' })
    }),
    'sessions-delete-progress': () => ({ ok: true, value: { done: 1, total: 1 } }),
  }))
  await openSessionManagerList(renderer)
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-select-all').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-batch-delete').props.onClick()
  await renderer.flush()

  const planCalls = calls.filter((call) => call.endpoint === 'sessions-delete-plan')
  assert.equal(planCalls.length, 1, 'the whole batch uses one preview request')
  assert.deepEqual(planCalls[0].payload.ids, ['session-archived'])
  assert.match(planCalls[0].payload.requestId, /^[A-Za-z0-9-]{8,100}$/, 'requestId is a bounded alphanumeric-hyphen token')
  assert.equal(renderer.hasTest('sessions-delete-modal'), false, 'confirmation waits for the complete preview')
  assert.match(renderer.findByTestId('sessions-delete-progress').children.join(''), /正在准备删除 0\/1/)
  assert.equal(calls.filter((call) => call.endpoint === 'sessions-delete-progress').length, 0, 'no progress RPC is sent before the first 800ms interval')
  await renderer.advanceTimer(800)
  await renderer.flush()
  const progressCalls = calls.filter((call) => call.endpoint === 'sessions-delete-progress')
  assert.equal(progressCalls.length, 1)
  assert.deepEqual(progressCalls[0].payload, { requestId: planCalls[0].payload.requestId })
  assert.match(renderer.findByTestId('sessions-delete-progress').children.join(''), /正在准备删除 1\/1/)

  releasePlan()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-delete-modal'), false, 'a rejected preview never opens confirmation or deletes partially')
  assert.equal(renderer.hasTest('sessions-delete-progress'), false)
  assert.equal(calls.filter((call) => call.endpoint === 'sessions-delete').length, 0)
  assert.match(renderer.findByTestId('sessions-batch-error').children.join(''), /另一个删除或清理操作正在执行/)
  assert.equal(renderer.pendingTimerDelays().includes(800), false, 'settlement cancels the progress timer')
  const dictionaries = renderer.dictionaries('dsh-service')
  assert.match(dictionaries.en['sessions.delete.error.busy'], /delete or cleanup/i)
  assert.equal('sessions.delete.error.expired' in dictionaries.zh, true)
  assert.equal('sessions.delete.error.expired' in dictionaries.en, true)
  renderer.disposeFactory()
})

test('session manager batch delete polls execution progress and aggregates mapped per-item failures', async () => {
  let releaseDelete = null
  const deletedIds = new Set()
  const rows = [
    { id: 'del-a', title: 'Delete A', cwd: '/workspace', createdAt: 3000, live: false, persisted: true, archived: true, bytes: 100 },
    { id: 'del-b', title: 'Delete B', cwd: '/workspace', createdAt: 2000, live: false, persisted: true, archived: true, bytes: 200 },
    { id: 'del-c', title: 'Delete C', cwd: '/workspace', createdAt: 1000, live: false, persisted: true, archived: true, bytes: 300 },
  ]
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-list': () => {
      const items = rows.filter((row) => !deletedIds.has(row.id))
      return { ok: true, value: { available: true, items, archivedIds: items.map((row) => row.id), deleted: [] } }
    },
    'sessions-delete-plan': (payload) => ({
      ok: true,
      value: {
        planId: 'batch-plan',
        sessions: payload.ids.map((id) => ({ ...rows.find((row) => row.id === id) })),
        consequences: ['deletes-session-log', 'deletes-bound-schedules'],
        expiresAt: Date.now() + 300000,
      },
    }),
    'sessions-delete': () => new Promise((resolve) => {
      releaseDelete = () => {
        deletedIds.add('del-a')
        resolve({ ok: true, value: { results: [
          { id: 'del-a', ok: true },
          { id: 'del-b', ok: false, error: 'delete-plan-expired' },
          { id: 'del-c', ok: false, error: 'delete-failed' },
        ] } })
      }
    }),
    'sessions-delete-progress': () => ({ ok: true, value: { done: 1, total: 3 } }),
  }))
  await openSessionManagerList(renderer)
  await renderer.findByTestId('sessions-filter-archived').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-select-all').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-batch-delete').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-delete-modal'), true)
  assert.match(renderer.findByTestId('sessions-delete-schedules').children.join(''), /定时任务/)
  await renderer.findByTestId('sessions-delete-confirm').props.onClick()
  await renderer.flush()

  assert.match(renderer.findByTestId('sessions-delete-progress').children.join(''), /正在删除 0\/3/)
  assert.equal(calls.filter((call) => call.endpoint === 'sessions-delete-progress').length, 0, 'execution progress waits for the first interval')
  await renderer.advanceTimer(800)
  await renderer.flush()
  const progressCalls = calls.filter((call) => call.endpoint === 'sessions-delete-progress')
  assert.equal(progressCalls.length, 1)
  assert.deepEqual(progressCalls[0].payload, { planId: 'batch-plan' })
  assert.match(renderer.findByTestId('sessions-delete-progress').children.join(''), /正在删除 1\/3/)

  releaseDelete()
  await renderer.flush()
  await renderer.flush()
  assert.equal(calls.filter((call) => call.endpoint === 'sessions-delete').length, 1)
  assert.equal(renderer.hasTest('sessions-delete-modal'), false)
  assert.equal(renderer.hasTest('sessions-delete-progress'), false)
  assert.equal(renderer.hasTest('sessions-row-del-a'), false, 'successful rows disappear immediately')
  assert.equal(renderer.hasTest('sessions-row-del-b'), true, 'failed rows remain visible')
  assert.equal(renderer.hasTest('sessions-row-del-c'), true, 'failed rows remain visible')
  assert.equal(renderer.findByTestId('sessions-selected-count').children.join(''), '已选择 2 项', 'only successful rows are pruned from the selection')
  assert.equal(renderer.findByTestId('sessions-delete-results-summary').children.join(''), '删除结果：1/3 个会话')
  const expiredDetail = renderer.findByTestId('sessions-delete-result-del-b').children.join('')
  assert.match(expiredDetail, /删除计划已过期/)
  assert.equal(expiredDetail.includes('delete-plan-expired'), false, 'raw error codes are mapped before display')
  assert.match(renderer.findByTestId('sessions-delete-result-del-c').children.join(''), /会话删除失败，请刷新列表查看/)
  assert.equal(renderer.hasTest('sessions-batch-error'), false, 'partial item failures use the aggregated results block')
  renderer.setLocale('en')
  assert.equal(renderer.findByTestId('sessions-delete-results-summary').children.join(''), 'Delete results: 1/3 sessions')
  assert.match(renderer.findByTestId('sessions-delete-result-del-b').children.join(''), /delete plan expired/i)
  assert.match(renderer.findByTestId('sessions-delete-result-del-c').children.join(''), /could not be deleted/i)
  renderer.disposeFactory()
})

test('session manager batch delete treats a transport failure as unknown, refreshes the list, and never retries', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-delete-plan': (payload) => ({
      ok: true,
      value: {
        planId: 'timeout-plan',
        sessions: payload.ids.map((id) => ({ ...SESSION_LIST_VALUE.items.find((item) => item.id === id) })),
        consequences: ['deletes-session-log'],
        expiresAt: Date.now() + 300000,
      },
    }),
    'sessions-delete': () => Promise.reject(new Error('transport timeout')),
  }))
  await openSessionManagerList(renderer)
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-select-all').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-batch-delete').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-delete-confirm').props.onClick()
  await renderer.flush()
  await renderer.flush()

  assert.equal(calls.filter((call) => call.endpoint === 'sessions-delete').length, 1, 'an uncertain delete is never retried')
  assert.equal(renderer.hasTest('sessions-delete-modal'), false)
  assert.equal(renderer.hasTest('sessions-delete-progress'), false)
  assert.match(renderer.findByTestId('sessions-batch-error').children.join(''), /删除结果待核实/)
  const listCalls = calls.filter((call) => call.endpoint === 'sessions-list')
  assert.equal(listCalls.length >= 2, true, 'the client refreshes the read-only list to reconcile the unknown outcome')
  assert.equal(renderer.pendingTimerDelays().includes(800), false, 'settlement cancels progress polling')
  await renderer.flush()
  assert.equal(calls.filter((call) => call.endpoint === 'sessions-delete').length, 1, 'no timer or refresh retries the destructive call')
  renderer.disposeFactory()
})

test('session manager shows a legacy-host hint when the subagent filter finds no flags in the list', async () => {
  const legacyList = {
    available: true,
    items: [
      { id: 'session-old-a', title: 'Old A', cwd: '/workspace', createdAt: 2000, live: false, persisted: true, archived: false },
      { id: 'session-old-b', title: 'Old B', cwd: '/workspace', createdAt: 1000, live: false, persisted: true, archived: false },
    ],
    archivedIds: [],
    deleted: [],
  }
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': (payload) => {
      const scope = payload?.scope || 'all'
      if (scope === 'archived') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: [] } }
      if (scope === 'deleted') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: [] } }
      return { ok: true, value: legacyList }
    },
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  // 切「全部」让列表带条目
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-subagent-legacy-hint'), false, 'no hint before enabling the qualifier')
  renderer.findByTestId('sessions-filter-subagent').props.onChange({ target: { checked: true } })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-subagent-legacy-hint'), true, 'legacy host (no subagent flags) explains the empty filtered list')
  assert.equal(renderer.findByTestId('sessions-subagent-legacy-hint').children[0], '当前插件宿主较旧，列表未携带子代理标志；升级插件并重启 dsh 后「仅子代理」才会生效')
})

test('session manager deleted records support single clear, multi-select clear, and select-all clear with confirmation', async () => {
  const calls = []
  const initialDeleted = [
    { id: 'del-alpha', title: 'Deleted Alpha', cwd: '/workspace', deletedAt: 3000 },
    { id: 'del-beta', title: 'Deleted Beta', cwd: '/workspace', deletedAt: 2000 },
    { id: 'del-gamma', title: 'Deleted Gamma', cwd: '/workspace', deletedAt: 1000 },
  ]
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-list': (payload) => {
      const scope = payload?.scope || 'all'
      if (scope === 'deleted') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: initialDeleted } }
      return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: initialDeleted } }
    },
    'sessions-clear-deleted': (payload) => {
      const ids = payload?.ids || []
      return { ok: true, value: { cleared: true, count: ids.length, ids } }
    },
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()

  // 切换到已删除筛选
  await renderer.findByTestId('sessions-filter-deleted').props.onClick()
  await renderer.flush()

  // 验证三条记录展示，每行有清除按钮，无删除按钮
  assert.equal(renderer.hasTest('sessions-row-del-alpha'), true)
  assert.equal(renderer.hasTest('sessions-row-del-beta'), true)
  assert.equal(renderer.hasTest('sessions-row-del-gamma'), true)
  assert.equal(renderer.hasTest('sessions-row-clear-del-alpha'), true)
  assert.equal(renderer.hasTest('sessions-row-delete-del-alpha'), false)

  // 1. 单条清除流程：点击清除 -> 弹出两段式确认模态 -> 点击取消 -> 模态关闭且记录仍在
  await renderer.findByTestId('sessions-row-clear-del-alpha').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-clear-modal'), true)
  await renderer.findByTestId('sessions-clear-cancel').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-clear-modal'), false)
  assert.equal(renderer.hasTest('sessions-row-del-alpha'), true)

  // 再次点击清除 -> 确认清除 -> 调用 RPC 并从视图移除 del-alpha
  await renderer.findByTestId('sessions-row-clear-del-alpha').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-clear-confirm').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-clear-modal'), false)
  assert.equal(renderer.hasTest('sessions-row-del-alpha'), false)
  assert.equal(renderer.hasTest('sessions-row-del-beta'), true)
  assert.equal(renderer.hasTest('sessions-row-del-gamma'), true)
  assert.deepEqual(calls.filter((c) => c.endpoint === 'sessions-clear-deleted').map((c) => c.payload.ids), [['del-alpha']])

  // 2. 批量选择（多选）清除流程：进入批量态
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-batch-bar'), true)
  assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 0 项')
  assert.equal(renderer.findByTestId('sessions-batch-clear').props.disabled, true)

  // 选中 del-beta
  await renderer.findByTestId('sessions-row-del-beta').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 1 项')
  assert.equal(renderer.findByTestId('sessions-batch-clear').props.disabled, false)
  assert.equal(renderer.findByTestId('sessions-batch-clear').children[0], '清除 (1)')

  // 点击批量清除 -> 确认模态 -> 确认
  await renderer.findByTestId('sessions-batch-clear').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-clear-modal'), true)
  assert.equal(renderer.hasTest('sessions-clear-list'), true)
  await renderer.findByTestId('sessions-clear-confirm').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-clear-modal'), false)
  assert.equal(renderer.hasTest('sessions-row-del-beta'), false)
  assert.equal(renderer.hasTest('sessions-row-del-gamma'), true)
  assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 0 项')
  assert.equal(renderer.findByTestId('sessions-batch-result').children[0], '已完成清除：1 项')

  // 3. 全选清除流程：点击全选 -> 选中剩余的 del-gamma -> 批量清除
  await renderer.findByTestId('sessions-select-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-selected-count').children[0], '已选择 1 项')
  assert.equal(renderer.findByTestId('sessions-select-all').children[0], '取消全选')

  await renderer.findByTestId('sessions-batch-clear').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-clear-modal'), true)
  await renderer.findByTestId('sessions-clear-confirm').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-clear-modal'), false)
  assert.equal(renderer.hasTest('sessions-row-del-gamma'), false)

  // 全部清除后列表显示空提示
  assert.match(renderer.text(), /暂无删除记录/)

  // 退出批量态
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-batch-bar'), false)
})

test('session manager clear error path renders message text instead of crashing the panel on strict rpc error objects', async () => {
  // 真壳回归（白屏根因）：宿主/派发层对 ok:false 一律回 rpcErrorSchema 枚举对象
  // （如 {code:'internal',message:'unknown-endpoint',details:{}}——宿主未重载新端点、
  // 磁盘写失败等都走它）。真实 React 把对象 children 判 #31 → 整个 settings.section
  // 槽位错误边界吞成白屏。替身 createElement 已开 #31 严格语义，此测试在坏代码上
  // 必炸、修复后必须存活。
  const initialDeleted = [
    { id: 'del-alpha', title: 'Deleted Alpha', cwd: '/workspace', deletedAt: 3000 },
    { id: 'del-beta', title: 'Deleted Beta', cwd: '/workspace', deletedAt: 2000 },
  ]
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': (payload) => {
      const scope = payload?.scope || 'all'
      if (scope === 'deleted') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: initialDeleted } }
      return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: initialDeleted } }
    },
    // 真壳派发层对未知端点的返回形状（逐字节同款）
    'sessions-clear-deleted': () => ({ ok: false, error: { code: 'internal', message: 'unknown-endpoint', details: {} } }),
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-filter-deleted').props.onClick()
  await renderer.flush()

  // 单条清除失败：模态保持打开、错误以可读文本呈现、面板其余部分照常渲染（无白屏）
  await renderer.findByTestId('sessions-row-clear-del-alpha').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-clear-confirm').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-clear-modal'), true, 'failed single clear keeps the confirm modal open')
  assert.match(renderer.text(), /unknown-endpoint/)
  assert.equal(renderer.hasTest('sessions-row-del-alpha'), true, 'panel still renders rows after error')
  assert.equal(renderer.hasTest('sessions-row-del-beta'), true)
  assert.equal(renderer.hasTest('sessions-filter-deleted'), true, 'filter bar still alive (no section crash)')

  // 取消后行仍在
  await renderer.findByTestId('sessions-clear-cancel').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-row-del-alpha'), true)

  // 批量清除失败：同形状错误进批量错误条（也是 children 渲染），面板同样必须存活
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-row-del-alpha').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-batch-clear').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-clear-confirm').props.onClick()
  await renderer.flush()
  assert.match(renderer.findByTestId('sessions-batch-error').children.join(''), /unknown-endpoint/)
  assert.equal(renderer.hasTest('sessions-row-del-alpha'), true, 'panel still renders rows after batch error')
})

test('session manager detail pages events, loads more with seq cursor, and triggers export', async () => {
  const calls = []
  const viewResponses = {
      'session-cold': {
        ok: true,
        value: {
          session: { id: 'session-cold', title: 'Cold session', cwd: '/workspace/projects', createdAt: 2000 },
          items: [
            { seq: 0, type: 'user/message', time: 2001, text: 'first question', noise: false },
            { seq: 1, type: 'assistant/message', time: 2002, text: 'first answer', noise: false },
            { seq: 2, type: 'session/created', time: 2000, text: '', noise: true },
          ],
          nextCursor: undefined,
          total: 3,
        },
      },
  }
  const renderer = sessionManagerRenderer(createSessionRpcMock({
      onCall: (endpoint) => calls.push(endpoint),
    'sessions-list': () => ({ ok: true, value: SESSION_LIST_VALUE }),
    'sessions-view': () => viewResponses['session-cold'],
    'sessions-export': () => ({ ok: true, value: { url: '/api/session.export?sessionId=session-cold&includeDescendants=true', includesDescendants: true } }),
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-row-view-session-cold').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-detail'), true)
  assert.equal(renderer.hasTest('sessions-event-0'), true)
  assert.equal(renderer.hasTest('sessions-event-1'), true)
  // v0.36（用户点名「查看渲染优化」）：系统事件默认折叠为一块——不再逐条渲染卡片。
  assert.equal(renderer.hasTest('sessions-event-2'), false, 'noise event is collapsed into a block by default')
  assert.equal(renderer.hasTest('sessions-noisewall-2'), true, 'collapsed noise block rendered with its first seq as the key')
  await renderer.findByTestId('sessions-noisewall-toggle-2').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-event-2'), true, 'expanding the noise block reveals its events')
  assert.equal(renderer.findByTestId('sessions-event-type-2').children[0], '系统事件', 'noise event labeled as system event')
  // 收起后再折叠。
  await renderer.findByTestId('sessions-noisewall-toggle-2').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-event-2'), false, 'collapsing hides the noise events again')
  // v0.36 用户点名：正文走官方 MarkdownText（platform seed 替身渲染 data-testid=md-markdown）。
  assert.equal(renderer.hasTest('sessions-event-text-0'), true, 'event body container present')
  const mdText = renderer.findByTestId('sessions-event-text-0').children[0]
  assert.ok(mdText !== undefined && mdText.type === 'div' && mdText.props['data-testid'] === 'md-markdown', 'official MarkdownText wrapped the event body')
  assert.equal(mdText.children[0], 'first question', 'text flows through the official renderer')
  assert.equal(renderer.hasTest('sessions-detail-back'), true)
  assert.equal(renderer.hasTest('sessions-detail-export'), true)
  assert.equal(renderer.hasTest('sessions-detail-more'), false, 'no load-more when all events loaded')
})

test('session manager detail open button uses uiWorkspace.openSession when available', async () => {
  const opened = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': () => ({ ok: true, value: SESSION_LIST_VALUE }),
    'sessions-view': () => ({ ok: true, value: { session: { id: 'session-cold', title: 'Cold session' }, items: [] } }),
  }), {
    services: {
      uiWorkspace: {
        openSession(id) { opened.push(id) },
      },
    },
  })
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-row-view-session-cold').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-detail-open'), true)
  renderer.findByTestId('sessions-detail-open').props.onClick()
  assert.deepEqual(opened, ['session-cold'], 'uiWorkspace.openSession was called with session id')
})

test('session manager folds tool messages by default and expands them on demand', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': () => ({ ok: true, value: SESSION_LIST_VALUE }),
    // v1.6.x（用户点名「tool 相关的消息也默认折叠」）：宿主给工具消息打 tool 标志——
    // tool/call、tool/result 与「通篇只有工具调用」的 assistant/message 都归此类。
    'sessions-view': () => ({ ok: true, value: { session: { id: 'session-cold', title: 'Cold session' }, items: [
      { seq: 0, type: 'user/message', time: 2000, text: '帮我看看', noise: false, tool: false },
      { seq: 1, type: 'assistant/message', time: 2001, text: 'edit\n{"file_path":"a.js"}', noise: false, tool: true },
      { seq: 2, type: 'tool/call', time: 2002, text: 'bash\n{"command":"ls"}', noise: false, tool: true },
      { seq: 3, type: 'tool/result', time: 2003, text: 'output', noise: false, tool: true },
      { seq: 4, type: 'step/end', time: 2004, text: '', noise: true, tool: false },
      { seq: 5, type: 'assistant/message', time: 2005, text: '看完了', noise: false, tool: false },
    ], nextCursor: undefined, total: 6 } }),
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-row-view-session-cold').props.onClick()
  await renderer.flush()

  // 普通事件原样渲染，工具消息连续三条合并为一块（默认折叠）。
  assert.equal(renderer.hasTest('sessions-event-0'), true)
  assert.equal(renderer.hasTest('sessions-event-1'), false, 'a tool-only assistant message is folded')
  assert.equal(renderer.hasTest('sessions-event-2'), false, 'tool/call is folded')
  assert.equal(renderer.hasTest('sessions-event-3'), false, 'tool/result is folded')
  assert.equal(renderer.hasTest('sessions-toolwall-1'), true, 'consecutive tool messages collapse into one block keyed by the first seq')
  const collapsedToolToggle = renderer.findByTestId('sessions-toolwall-toggle-1')
  assert.equal(nodeText(collapsedToolToggle).trim(), '3 条工具消息', 'the collapsed line reports the tool-message count')
  assert.ok(collapsedToolToggle.children.some((child) => child?.type === 'svg'), 'the collapsed line uses an SVG disclosure glyph')
  assert.doesNotMatch(nodeText(collapsedToolToggle), /[▸▾]/, 'the disclosure glyph is no longer a text prefix')
  // 系统事件块与工具消息块各自成块、不混排。
  assert.equal(renderer.hasTest('sessions-noisewall-4'), true, 'the noise run right after the tool run keeps its own block')
  assert.equal(renderer.hasTest('sessions-event-5'), true, 'the readable assistant message stays inline')
  // 展开：三条工具消息明细逐条出现（类型沿用原始事件类型，便于看工具流量）。
  await renderer.findByTestId('sessions-toolwall-toggle-1').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-event-1'), true)
  assert.equal(renderer.hasTest('sessions-event-2'), true)
  assert.equal(renderer.hasTest('sessions-event-3'), true)
  assert.equal(renderer.findByTestId('sessions-event-type-2').children[0], 'tool/call', 'folded tool cards keep their raw event type')
  const expandedToolToggle = renderer.findByTestId('sessions-toolwall-toggle-1')
  assert.equal(nodeText(expandedToolToggle).trim(), '收起', 'the expanded line offers collapse')
  assert.ok(expandedToolToggle.children.some((child) => child?.type === 'svg'), 'the expanded line uses an SVG disclosure glyph')
  // 收起后再折叠。
  await renderer.findByTestId('sessions-toolwall-toggle-1').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-event-2'), false, 'collapsing hides the tool messages again')
})

test('session manager expands a folded block when a search hit lands inside it', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': () => ({ ok: true, value: SESSION_LIST_VALUE }),
    'sessions-search': () => ({ ok: true, value: { available: true, query: 'bash', scope: 'all', hits: [{ sessionId: 'session-cold', title: 'Cold session', items: [{ seq: 2, type: 'tool/call', snippet: 'bash {"command":"ls"}' }] }] } }),
    // 命中落在工具消息块内：块默认展开，命中行带 HIT 徽章与 jump 锚点（v0.37 定位前提）。
    'sessions-view': () => ({ ok: true, value: { session: { id: 'session-cold' }, items: [
      { seq: 0, type: 'assistant/message', time: 2000, text: '', noise: false, tool: true },
      { seq: 1, type: 'tool/call', time: 2001, text: 'read\n{"path":"a.js"}', noise: false, tool: true },
      { seq: 2, type: 'tool/call', time: 2002, text: 'bash\n{"command":"ls"}', noise: false, tool: true },
      { seq: 3, type: 'tool/result', time: 2003, text: 'output', noise: false, tool: true },
    ], nextCursor: undefined, total: 60, centerSeq: 2 } }),
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  renderer.findByTestId('sessions-search-input').props.onChange({ target: { value: 'bash' } })
  await renderer.flush()
  await renderer.advanceTimer(300)
  await renderer.flush()
  await renderer.findByTestId('sessions-hit-open-session-cold').props.onClick()
  await renderer.flush()

  assert.equal(renderer.hasTest('sessions-toolwall-0'), true, 'the tool block is rendered')
  assert.equal(renderer.hasTest('sessions-event-2'), true, 'a block containing the hit opens by default')
  assert.equal(renderer.hasTest('sessions-jump-target-2'), true, 'the hit inside the block keeps its jump anchor')
  assert.equal(renderer.hasTest('sessions-jump-badge-2'), true, 'the hit inside the block shows the HIT badge')
  // 用户显式收起优先于「命中即展开」：收起后明细（含命中行）隐藏。
  await renderer.findByTestId('sessions-toolwall-toggle-0').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-event-2'), false, 'an explicit collapse wins over the hit auto-expand')
})

test('session manager restores the list scroll position after returning from detail', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint) => calls.push(endpoint),
    'sessions-list': () => ({ ok: true, value: SESSION_LIST_VALUE }),
    'sessions-view': () => ({ ok: true, value: { session: { id: 'session-cold', title: 'Cold session' }, items: [{ seq: 0, type: 'user/message', time: 2001, text: 'hi', noise: false }], nextCursor: undefined, total: 1 } }),
  }))

  // v0.37 假滚动容器 = 官方 .VOzbGW_options 的替身：列表长到可滚、scrollTop 站在 640。
  // 点击行的 DOM 祖先链：view 按钮 → 行包装 → 这个滚动容器（inline overflow-y:auto）。
  const scrollContainer = { nodeType: 1, scrollTop: 640, scrollHeight: 3000, clientHeight: 400, style: { overflowY: 'auto' } }
  const rowWrap = { nodeType: 1, style: {}, parentNode: scrollContainer }
  const buttonNode = { nodeType: 1, style: {}, parentNode: rowWrap }

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  // 点「查看」时带上真实点击事件 → 组件沿祖先链找到滚动容器并记下 scrollTop。
  renderer.findByTestId('sessions-row-view-session-cold').props.onClick({ currentTarget: buttonNode })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-detail'), true)
  // 详情里滚动到别处（模拟长详情把容器 scrollTop 带走）。
  scrollContainer.scrollTop = 120
  // 返回列表：筛选/排序/搜索上下文未变 → 恢复 640（不再回到顶部）。
  await renderer.findByTestId('sessions-detail-back').props.onClick()
  await renderer.flush()
  assert.equal(scrollContainer.scrollTop, 640, 'back from detail restores the saved list scroll position')
  assert.equal(renderer.hasTest('sessions-row-session-cold'), true, 'list rendered again')
  // 无点击事件（老调用方/坏事件）时不保存也不崩溃：再进再出，容器位置保持现状。
  renderer.findByTestId('sessions-row-view-session-cold').props.onClick()
  await renderer.flush()
  scrollContainer.scrollTop = 200
  await renderer.findByTestId('sessions-detail-back').props.onClick()
  await renderer.flush()
  assert.equal(scrollContainer.scrollTop, 200, 'no event → nothing saved → back leaves the scroll untouched')
})

test('session manager does not restore scroll onto a different filter, and restores for search-hit returns', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint) => calls.push(endpoint),
    'sessions-list': () => ({ ok: true, value: SESSION_LIST_VALUE }),
    'sessions-search': () => ({ ok: true, value: { available: true, query: 'answer', scope: 'all', hits: [{ sessionId: 'session-cold', title: 'Cold session', items: [{ seq: 1, type: 'assistant/message', snippet: 'first answer' }] }] } }),
    'sessions-view': () => ({ ok: true, value: { session: { id: 'session-cold', title: 'Cold session' }, items: [], nextCursor: undefined, total: 0 } }),
  }))

  const scrollContainer = { nodeType: 1, scrollTop: 640, scrollHeight: 3000, clientHeight: 400, style: { overflowY: 'auto' } }
  const rowWrap = { nodeType: 1, style: {}, parentNode: scrollContainer }
  const buttonNode = { nodeType: 1, style: {}, parentNode: rowWrap }

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  // 带事件进详情（保存 640），在详情里滚动到 120，然后切「全部」筛选。
  renderer.findByTestId('sessions-row-view-session-cold').props.onClick({ currentTarget: buttonNode })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-detail'), true)
  scrollContainer.scrollTop = 120
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.notEqual(scrollContainer.scrollTop, 640, 'filter changed mid-detail → old position is NOT restored onto the new list')
  // 切回「仅归档」，再从搜索结果进详情：搜索命中路径同样恢复。
  await renderer.findByTestId('sessions-filter-archived').props.onClick()
  await renderer.flush()
  const searchInput = renderer.findByTestId('sessions-search-input')
  searchInput.props.onChange({ target: { value: 'answer' } })
  await renderer.flush()
  await renderer.advanceTimer(300)
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-hit-open-session-cold'), true)
  scrollContainer.scrollTop = 640
  renderer.findByTestId('sessions-hit-open-session-cold').props.onClick({ currentTarget: buttonNode })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-detail-return-search'), true)
  scrollContainer.scrollTop = 40
  await renderer.findByTestId('sessions-detail-return-search').props.onClick()
  await renderer.flush()
  assert.equal(scrollContainer.scrollTop, 640, 'returning from a search-hit detail restores the search results scroll position')
})

test('session manager search opens a hit window with highlight, context, and match navigation', async () => {
  const calls = []
  const viewCenters = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint) => calls.push(endpoint),
    'sessions-search': () => ({ ok: true, value: { available: true, query: 'answer', scope: 'all', hits: [{ sessionId: 'session-cold', title: 'Cold session', items: [{ seq: 1, type: 'assistant/message', snippet: 'first answer' }] }] } }),
    'sessions-view': (payload) => {
      viewCenters.push(payload && payload.center !== undefined ? payload.center : null)
      // v0.37：命中窗口视图——围绕 center 的上下文窗口，命中行的 text 与上下文都全量返回。
      return { ok: true, value: { session: { id: 'session-cold' }, items: [
        { seq: 0, type: 'session/created', time: 2000, text: '', noise: true },
        { seq: 1, type: 'assistant/message', time: 2002, text: 'first answer', noise: false },
        { seq: 2, type: 'user/message', time: 2003, text: 'follow-up here', noise: false },
      ], nextCursor: undefined, total: 100, centerSeq: 1 } }
    },
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  const searchInput = renderer.findByTestId('sessions-search-input')
  searchInput.props.onChange({ target: { value: 'answer' } })
  await renderer.flush()
  // 搜索防抖 300ms 走 Fiber 托管的 ctx.timer。
  await renderer.advanceTimer(300)
  await renderer.flush()
  assert.ok(calls.includes('sessions-search'))
  assert.equal(renderer.hasTest('sessions-hit-session-cold'), true)
  assert.equal(renderer.hasTest('sessions-hit-open-session-cold'), true)
  assert.equal(renderer.hasTest('sessions-hit-highlight-session-cold-0'), true, 'the matching snippet text is highlighted')
  // v0.37：点开命中 → 直接以首个命中 seq 为中心拉上下文窗口（不再从头分页的浪费调用）。
  await renderer.findByTestId('sessions-hit-open-session-cold').props.onClick()
  await renderer.flush()
  assert.deepEqual(viewCenters, [1], 'search hit opens centered on the first matched seq')
  assert.equal(renderer.hasTest('sessions-detail'), true)
  assert.equal(renderer.hasTest('sessions-detail-return-search'), true, 'back-to-search button kept')
  assert.equal(renderer.hasTest('sessions-jump-view'), true)
  // 命中行高亮 + 定位 testid；上下文事件也渲染（不再只有孤立的 type · #seq 列表）。
  assert.equal(renderer.hasTest('sessions-jump-target-1'), true, 'matched event wrapped with the jump target testid')
  assert.equal(renderer.hasTest('sessions-jump-badge-1'), true, 'matched event shows the HIT badge')
  assert.equal(renderer.hasTest('sessions-event-1'), true, 'matched event still renders its full event card inside the wrapper')
  assert.equal(renderer.hasTest('sessions-event-2'), true, 'context event after the hit is rendered')
  assert.equal(renderer.hasTest('sessions-hit-event-1'), false, 'the old flat type · #seq list is gone')
  // 窗口里的噪音事件仍折叠（与普通详情一致）。
  assert.equal(renderer.hasTest('sessions-noisewall-0'), true, 'noise events inside the window stay collapsed')
  // 命中导航条：seq 芯片 + 上一个/下一个（单命中时两者都禁用）。
  assert.equal(renderer.hasTest('sessions-jump-chip-1'), true)
  assert.equal(renderer.findByTestId('sessions-jump-prev').props.disabled, true, 'no previous match at the first hit')
  assert.equal(renderer.findByTestId('sessions-jump-next').props.disabled, true, 'no next match with a single hit')
})

test('session manager invalidates stale searches on query, scope, filter, clear, and unmount', async () => {
  const pending = []
  let searchCalls = 0
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-search': (payload) => {
      searchCalls += 1
      return new Promise((resolve) => pending.push({
        payload,
        resolve: () => resolve({
          ok: true,
          value: {
            available: true,
            query: payload.query,
            scope: payload.scope,
            hits: [{ sessionId: 'session-' + payload.query, title: 'Hit ' + payload.query, items: [{ seq: 1, type: 'user/message', snippet: payload.query }] }],
          },
        }),
      }))
    },
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  // 默认落在「仅归档」；切到「全部」才有 scope 复选框，且与搜索正交。
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  const input = () => renderer.findByTestId('sessions-search-input')

  input().props.onChange({ target: { value: 'a' } })
  await renderer.flush()
  await renderer.advanceTimer(300)
  await renderer.flush()
  assert.equal(searchCalls, 1)
  assert.equal(pending[0].payload.query, 'a')

  // 输入变化：旧响应在飞时立即作废旧代并清掉旧 hits（不靠旧响应完成才清）。
  input().props.onChange({ target: { value: 'ab' } })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-hit-session-a'), false, 'typing clears the previous query hits immediately')
  pending[0].resolve()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-hit-session-a'), false, 'a stale response must not render after the query changed')
  assert.equal(renderer.hasTest('sessions-hit-session-ab'), false, 'the new query has not resolved yet')

  await renderer.advanceTimer(300)
  await renderer.flush()
  assert.equal(searchCalls, 2)
  assert.equal(pending[1].payload.query, 'ab')
  pending[1].resolve()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-hit-session-ab'), true)

  // scope 变更：立即清掉上一查询的 hits，旧响应不得回填。
  renderer.findByTestId('sessions-search-archived').props.onChange({ target: { checked: true } })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-hit-session-ab'), false, 'scope change clears the previous hits immediately')
  await renderer.advanceTimer(300)
  await renderer.flush()
  assert.equal(searchCalls, 3)
  assert.equal(pending[2].payload.scope, 'archived')
  pending[2].resolve()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-hit-session-ab'), true)

  // 清空按钮：在飞请求作废，清空后不得再显示它的 hits。
  input().props.onChange({ target: { value: 'c' } })
  await renderer.flush()
  await renderer.advanceTimer(300)
  await renderer.flush()
  assert.equal(searchCalls, 4)
  renderer.findByTestId('sessions-search-clear').props.onClick()
  await renderer.flush()
  assert.equal(input().props.value, '')
  pending[3].resolve()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-hit-session-c'), false, 'clearing invalidates an in-flight response')

  // 筛选变更：同样立即作废在飞查询。
  input().props.onChange({ target: { value: 'd' } })
  await renderer.flush()
  await renderer.advanceTimer(300)
  await renderer.flush()
  assert.equal(searchCalls, 5)
  await renderer.findByTestId('sessions-filter-archived').props.onClick()
  await renderer.flush()
  pending[4].resolve()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-hit-session-d'), false, 'changing the filter invalidates an in-flight response')
  // 测试替身不批处理 setState：过滤变更的两个 set 会留下一个中间态 300ms 定时器
  // （真实 React 同一次事件会合并成一次渲染）。先排空它，避免 advanceTimer 吃掉新定时器。
  while (renderer.pendingTimerDelays().includes(300)) await renderer.advanceTimer(300)

  // 卸载：在飞响应落地不得抛错/回填（此后渲染树中不再有搜索行）。
  input().props.onChange({ target: { value: 'e' } })
  await renderer.flush()
  await renderer.advanceTimer(300)
  await renderer.flush()
  assert.equal(searchCalls, 6)
  renderer.unmount('settings.section')
  pending[5].resolve()
  await renderer.flush()
  assert.equal(renderer.text().includes('session-e'), false, 'a response landing after unmount is dropped')
})

test('session manager hit window navigates between matches via card chips, prev/next, and navigator chips', async () => {
  const calls = []
  const centers = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint) => calls.push(endpoint),
    // 同会话 4 处命中（用户反馈里那类 #7 #8 #431 #533 的稀疏分布）。
    'sessions-search': () => ({ ok: true, value: { available: true, query: 'todo', scope: 'all', hits: [{ sessionId: 'session-cold', title: 'Cold session', items: [
      { seq: 7, type: 'user/message', snippet: 'a' },
      { seq: 8, type: 'user/message', snippet: 'b' },
      { seq: 431, type: 'assistant/message', snippet: 'c' },
      { seq: 533, type: 'assistant/message', snippet: 'd' },
    ] }] } }),
    'sessions-view': (payload) => {
      const center = payload && payload.center !== undefined ? payload.center : null
      centers.push(center)
      return { ok: true, value: { session: { id: 'session-cold' }, items: [
        { seq: center, type: 'user/message', time: 1000 + (center || 0), text: 'match at ' + center, noise: false },
      ], nextCursor: undefined, total: 600, centerSeq: center } }
    },
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  const searchInput = renderer.findByTestId('sessions-search-input')
  searchInput.props.onChange({ target: { value: 'todo' } })
  await renderer.flush()
  await renderer.advanceTimer(300)
  await renderer.flush()
  // 命中卡上 4 个 seq 芯片（多命中时显示）。
  assert.equal(renderer.hasTest('sessions-hit-seq-session-cold-7'), true)
  assert.equal(renderer.hasTest('sessions-hit-seq-session-cold-533'), true)
  // 点卡上芯片 #431：直接以该命中为中心打开窗口（不绕「打开→翻跳」）。
  await renderer.findByTestId('sessions-hit-seq-session-cold-431').props.onClick()
  await renderer.flush()
  assert.deepEqual(centers, [431], 'card seq chip jumps straight to that match')
  assert.equal(renderer.hasTest('sessions-jump-target-431'), true)
  // 上一个 → 8；再下一个 → 回到 431；最后到 533 时 next 禁用。
  await renderer.findByTestId('sessions-jump-prev').props.onClick()
  await renderer.flush()
  assert.deepEqual(centers, [431, 8], 'prev moves to the previous match')
  await renderer.findByTestId('sessions-jump-next').props.onClick()
  await renderer.flush()
  assert.deepEqual(centers, [431, 8, 431], 'next moves forward again')
  await renderer.findByTestId('sessions-jump-chip-533').props.onClick()
  await renderer.flush()
  assert.deepEqual(centers, [431, 8, 431, 533], 'navigator chip jumps to its match')
  assert.equal(renderer.findByTestId('sessions-jump-next').props.disabled, true, 'next disabled at the last match')
  assert.equal(renderer.findByTestId('sessions-jump-prev').props.disabled, false, 'prev enabled with earlier matches')
  // 返回搜索结果，点整卡 → 自动以首个命中（7）为中心。
  await renderer.findByTestId('sessions-detail-return-search').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-hit-seq-session-cold-7'), true, 'back on the search result cards')
  await renderer.findByTestId('sessions-hit-open-session-cold').props.onClick()
  await renderer.flush()
  assert.deepEqual(centers, [431, 8, 431, 533, 7], 'opening the card centers on the first match')
})

test('session manager hides permanent deletion when the host backend cannot delete', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': () => ({ ok: true, value: { ...SESSION_LIST_VALUE, canDelete: false } }),
  }))
  await openSessionManagerList(renderer)
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-row-delete-session-archived'), false)
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-batch-export'), true)
  assert.equal(renderer.hasTest('sessions-batch-delete'), false)
})

test('session manager delete is two-phase with consequences and rejects live sessions', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push(endpoint + (payload && payload.scope ? ':' + payload.scope : '')),
    'sessions-list': (payload) => {
      const scope = payload && payload.scope ? payload.scope : 'all'
      if (scope === 'archived') return { ok: true, value: { available: true, items: SESSION_LIST_VALUE.items.filter((item) => item.archived), archivedIds: SESSION_LIST_VALUE.archivedIds, deleted: [] } }
      if (scope === 'deleted') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: [...SESSION_LIST_VALUE.deleted, { id: 'session-archived', title: 'Archived one', cwd: '/workspace', deletedAt: 3000 }] } }
      return { ok: true, value: SESSION_LIST_VALUE }
    },
    'sessions-delete-plan': () => ({ ok: true, value: { planId: 'plan-1', session: { id: 'session-archived', title: 'Archived one', cwd: '/workspace', bytes: 1024, archived: true }, consequences: ['deletes-session-log', 'deletes-bound-schedules'] } }),
    'sessions-delete': () => ({ ok: true, value: { deleted: true, id: 'session-archived' } }),
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  // 全部视图：冷会话没有删除入口、归档图标直出；归档会话可删除。
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-row-delete-session-cold'), false)
  assert.equal(renderer.hasTest('sessions-row-archive-session-cold'), true)
  assert.equal(renderer.hasTest('sessions-row-more-session-cold'), false)
  await renderer.findByTestId('sessions-row-delete-session-archived').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-delete-modal'), true)
  assert.match(renderer.findByTestId('sessions-delete-schedules').children.join(''), /定时任务/)
  assert.ok(calls.includes('sessions-delete-plan'))
  await renderer.findByTestId('sessions-delete-cancel').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-delete-modal'), false)
  // 再次发起 → 确认
  await renderer.findByTestId('sessions-row-delete-session-archived').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-delete-confirm').props.onClick()
  await renderer.flush()
  assert.ok(calls.includes('sessions-delete'))
  assert.equal(renderer.hasTest('sessions-delete-modal'), false)
  // v0.35 用户反馈：删除后本地更新，不重拉当前视图列表；行即时消失。
  const listCalls = calls.filter((name) => name.startsWith('sessions-list')).length
  assert.equal(renderer.hasTest('sessions-row-session-archived'), false, 'deleted archived row disappears from the list immediately')
  assert.equal(renderer.hasTest('sessions-delete-modal'), false)
  // 切已删除筛选：宿主 scope=deleted 返回已落盘的归档会话记录。
  await renderer.findByTestId('sessions-filter-deleted').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-row-session-archived'), true, 'deleted archived record appears under the deleted filter')
  assert.equal(calls.filter((name) => name.startsWith('sessions-list')).length, listCalls + 1, 'switching to deleted refetches only that scope')
})

test('session manager fills row sizes lazily and shows no dash placeholder beforehand', async () => {
  const calls = []
  let resolveBytes
  const bytesGate = new Promise((resolve) => { resolveBytes = resolve })
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push(endpoint + (payload && payload.scope ? ':' + payload.scope : '')),
    'sessions-bytes': async () => {
      // 体积响应被闸住：断言「在途无占位」后手动放行，再断言大小出现。
      await bytesGate
      return { ok: true, value: { bytes: { 'session-archived': 1024 } } }
    },
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  // 列表已落地但体积仍在途：请求已发出，行内没有任何「—」占位，也没有体积。
  assert.ok(calls.includes('sessions-bytes'), 'bytes request issued lazily after the list lands')
  assert.ok(calls.includes('sessions-list:archived'), 'default view still requests the archived scope only')
  const sizeCell = nodeText(renderer.findByTestId('sessions-size-session-archived'))
  assert.equal(sizeCell.includes('—'), false, 'no dash placeholder while size is pending')
  assert.equal(sizeCell.includes('KB'), false, 'size not shown until the bytes RPC resolves')
  // 放行体积响应 → 行内出现大小。
  resolveBytes()
  await renderer.flush()
  await renderer.flush()
  const sizeAfter = nodeText(renderer.findByTestId('sessions-size-session-archived'))
  assert.ok(sizeAfter.includes('1.0 KB'), 'size appears after the lazy bytes RPC resolves')
})

test('session manager reuses loaded scope caches when switching filters, refresh forces refetch', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push(endpoint + (payload && payload.scope ? ':' + payload.scope : '')),
  }))

  const listCalls = () => calls.filter((name) => name.startsWith('sessions-list')).length
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  // 打开默认仅归档：只拉一次 archived。
  assert.equal(listCalls(), 1)
  assert.equal(calls.filter((name) => name === 'sessions-list:archived').length, 1)
  // 切「全部」：新 scope → 拉一次。
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 2)
  assert.equal(calls.filter((name) => name === 'sessions-list:all').length, 1)
  // 切回「仅归档」：缓存命中 → 零 RPC。
  await renderer.findByTestId('sessions-filter-archived').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 2, 'switching back to a loaded scope reuses the cache — no refetch')
  assert.equal(renderer.hasTest('sessions-row-session-archived'), true, 'cached archived rows still render')
  assert.equal(renderer.hasTest('sessions-row-session-cold'), false, 'archived view stays subset-scoped')
  // 再切「全部」：同样缓存命中，零 RPC。
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 2, 'switching to a loaded scope reuses the cache — no refetch')
  // 「刷新」按钮：强制重拉当前 scope（全部）。
  await renderer.findByTestId('sessions-refresh').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 3, 'refresh forces exactly one refetch of the current scope')
  assert.equal(calls.filter((name) => name === 'sessions-list:all').length, 2)
  // 新 scope（已删除）仍是按需首拉一次。
  await renderer.findByTestId('sessions-filter-deleted').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 4, 'deleted scope first use fetches once')
  assert.equal(renderer.hasTest('sessions-row-session-gone'), true)
  // 切回「全部」：all 缓存仍在 → 零 RPC。
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 4, 'already-loaded scope stays cached after visiting others')
})

test('session manager reuses module-level caches when the panel is closed and reopened', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push(endpoint + (payload && payload.scope ? ':' + payload.scope : '')),
  }))
  const listCalls = () => calls.filter((name) => name.startsWith('sessions-list')).length
  const bytesCalls = () => calls.filter((name) => name === 'sessions-bytes').length

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 1, 'first open fetches the archived scope once')
  assert.equal(bytesCalls(), 1, 'first open lazily fetches sizes once')
  // 切「全部」也缓存一份（体积对新行再取一次）。
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 2)
  assert.equal(bytesCalls(), 2)
  // 关闭面板（组件卸载）→ 再打开：缓存仍在 → 秒显；同时后台静默刷新当前 scope 一次。
  renderer.unmount('settings.section')
  await renderer.flush()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  // v0.36 用户选定「秒显 + 后台静默刷新」：列表即显（下方断言行可见）但会发一次静默刷新。
  assert.equal(listCalls(), 3, 'reopening shows cached data instantly and refreshes quietly once')
  assert.equal(bytesCalls(), 2, 'reopening reuses cached sizes — no bytes refetch')
  assert.equal(renderer.hasTest('sessions-row-session-archived'), true, 'cached archived rows render immediately')
  // 已加载过的 scope 缓存重开后全部保留：切「全部」仍零请求。
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 3, 'all scope cache survives reopen')
  assert.equal(renderer.hasTest('sessions-row-session-cold'), true)
  assert.equal(renderer.hasTest('sessions-row-session-live'), true)
})

test('session manager shows cached data instantly on reopen, refreshes quietly in the background, and never overwrites a switched view', async () => {
  const calls = []
  let archivedReopenCalls = 0
  let resolveReopen
  let reopenGate
  const holdReopen = () => {
      reopenGate = new Promise((resolve) => { resolveReopen = resolve })
      return reopenGate
  }
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push(endpoint + (payload && payload.scope ? ':' + payload.scope : '')),
    'sessions-list': async (payload) => {
      const scope = payload && payload.scope ? payload.scope : 'all'
      if (scope === 'archived') {
        archivedReopenCalls += 1
        if (archivedReopenCalls === 1) return { ok: true, value: { available: true, items: SESSION_LIST_VALUE.items.filter((item) => item.archived), archivedIds: SESSION_LIST_VALUE.archivedIds, deleted: [] } }
        // 重开面板后的静默刷新返回「有变更」的数据：标题改了、归档区多了一个会话。
        await holdReopen()
        return {
          ok: true,
          value: {
            available: true,
            items: [
              { id: 'session-archived', title: 'Archived renamed', cwd: '/workspace', createdAt: 1000, live: false, persisted: true, archived: true },
              { id: 'session-new2', title: 'Brand new archived', cwd: '/workspace/x', createdAt: 900, live: false, persisted: true, archived: true },
            ],
            archivedIds: ['session-archived', 'session-new2'],
            deleted: [],
          },
        }
      }
      if (scope === 'deleted') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: SESSION_LIST_VALUE.deleted } }
      return { ok: true, value: SESSION_LIST_VALUE }
    },
  }))
  const listCalls = () => calls.filter((name) => name.startsWith('sessions-list')).length

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 1, 'first open fetches archived once')
  assert.equal(renderer.findByTestId('sessions-row-session-archived').children !== undefined, true)
  // 关闭再打开：无需等待，缓存立即可见（秒显），静默刷新请求已发出但被闸住。
  renderer.unmount('settings.section')
  await renderer.flush()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 2, 'background silent refresh issued on reopen')
  assert.equal(renderer.hasTest('sessions-row-session-archived'), true, 'cached row is visible instantly while refresh is in flight')
  // 刷新在途时用户切到「全部」：该 scope 从未加载过 → 首拉一次（正常行为）。
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 3, 'switching to all during in-flight refresh fetches the never-loaded scope once')
  assert.equal(renderer.hasTest('sessions-row-session-live'), true)
  // 释放静默刷新响应：视图已切走 → 不覆盖当前「全部」视图。
  resolveReopen()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-row-session-live'), true, 'switched view is not overwritten by a stale archived response')
  assert.equal(renderer.hasTest('sessions-row-session-archived'), true, 'archived row stays visible in the all view as before')
  // 切回「仅归档」：缓存已被静默刷新原地更新 → 零请求、看到新数据（改名 + 新增会话）。
  await renderer.findByTestId('sessions-filter-archived').props.onClick()
  await renderer.flush()
  assert.equal(listCalls(), 3, 'returning to archived reuses the refreshed cache — no refetch')
  assert.equal(renderer.hasTest('sessions-row-session-new2'), true, 'silently refreshed cache contains the new session')
})

test('session manager detail falls back to plain text when the shell lacks the markdown seed', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': () => ({ ok: true, value: SESSION_LIST_VALUE }),
    'sessions-view': () => ({ ok: true, value: { session: { id: 'session-cold' }, items: [{ seq: 0, type: 'user/message', time: 2001, text: '**bold** and `code`', noise: false }], nextCursor: undefined, total: 1 } }),
  }), { noUiPrimitives: true })

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-row-view-session-cold').props.onClick()
  await renderer.flush()
  // 老外壳（seed 无 ui-primitives）：官方渲染器不可用 → 回落 pre-wrap 纯文本，原文按字面显示。
  assert.equal(renderer.hasTest('md-markdown'), false, 'no official renderer on legacy shells')
  assert.equal(renderer.hasTest('sessions-event-text-0'), true, 'plain-text fallback container present')
  const fallback = renderer.findByTestId('sessions-event-text-0').children[0]
  assert.ok(fallback !== undefined && fallback.type === 'div')
  assert.equal(fallback.children[0], '**bold** and `code`', 'markdown source shown literally when the official renderer is unavailable')
})

test('session manager unwraps a namespace-wrapped official MarkdownText (ESM interop shell)', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': () => ({ ok: true, value: SESSION_LIST_VALUE }),
    'sessions-view': () => ({ ok: true, value: { session: { id: 'session-cold' }, items: [{ seq: 0, type: 'user/message', time: 2001, text: 'hello **world**', noise: false }], nextCursor: undefined, total: 1 } }),
  }), { nestedMarkdown: true })

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-row-view-session-cold').props.onClick()
  await renderer.flush()
  // v0.36 真实 shell 复现：MarkdownText 是 {default: fn} 命名空间对象——必须解包才渲染。
  assert.equal(renderer.hasTest('sessions-event-text-0'), true, 'event body container present')
  const inner = renderer.findByTestId('sessions-event-text-0').children[0]
  assert.ok(inner !== undefined && inner.type === 'div' && inner.props['data-testid'] === 'md-markdown', 'namespace-wrapped MarkdownText unwrapped and rendered')
  assert.equal(inner.children[0], 'hello **world**', 'text flows through the unwrapped renderer')
})

test('session manager accepts the memo-wrapped official MarkdownText (real shell shape) instead of falling back', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': () => ({ ok: true, value: SESSION_LIST_VALUE }),
    'sessions-view': () => ({ ok: true, value: { session: { id: 'session-cold' }, items: [{ seq: 0, type: 'user/message', time: 2001, text: 'hello **world**', noise: false }], nextCursor: undefined, total: 1 } }),
  }), { memoMarkdown: true })

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-row-view-session-cold').props.onClick()
  await renderer.flush()
  // v0.36 真实 shell 形态：MarkdownText = React.memo 返回对象（$$typeof/type/compare）。
  // 它是合法组件类型——探测必须直通交给 createElement，而不是回落纯文本。
  assert.equal(renderer.hasTest('sessions-event-text-0'), true, 'event body container present')
  const inner = renderer.findByTestId('sessions-event-text-0').children[0]
  assert.ok(inner !== undefined && inner.type !== undefined && inner.type.$$typeof === Symbol.for('react.memo'),
      'memo-wrapped MarkdownText accepted as a renderable component (not falling back)')
  assert.equal(inner.props && inner.props.text, 'hello **world**', 'text flows to the memo-wrapped renderer')
})

test('session manager detail survives a fenced code block in event text: MarkdownText receives labels (v1.4.2 regression, DSH 0.1.2-alpha.4)', async () => {
  // 回归：alpha.4 外壳的 MarkdownText 渲染代码块时无条件读 labels.code.copyLabel/copiedLabel；
  // 旧实现只传 { text } → 事件文本含 ``` 栅栏时整节崩溃（「查看点开后空白」根因）。
  // 替身已在 seed 层复现该崩溃语义；断言插件调用始终携带 labels。
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': () => ({ ok: true, value: SESSION_LIST_VALUE }),
    'sessions-view': () => ({ ok: true, value: { session: { id: 'session-cold', title: 'Cold session' }, items: [
      { seq: 0, type: 'user/message', time: 2001, text: '模板：\n```\n# 标题\n```\n结束', noise: false },
    ], nextCursor: undefined, total: 1 } }),
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  // alpha.4 真机复现：点「查看」渲染含代码栅栏的事件 → 不再抛 TypeError、整节不空白。
  await renderer.findByTestId('sessions-row-view-session-cold').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-detail'), true, 'detail still renders (no section crash)')
  const mdText = renderer.findByTestId('sessions-event-text-0').children[0]
  assert.ok(mdText !== undefined && mdText.type === 'div' && mdText.props['data-testid'] === 'md-markdown', 'MarkdownText rendered the fenced body')
  const copyLabel = mdText.props['data-labels-code-copy']
  assert.ok(typeof copyLabel === 'string' && copyLabel !== '', 'labels.code.copyLabel was passed to MarkdownText')
})

test('session manager interactive ux: title click opens detail, search clear button resets query, project toggle-all expands and collapses', async () => {
  const rpcMock = createSessionRpcMock({
    'sessions-list': () => ({
      ok: true,
      value: {
        canUnarchive: true,
        items: [
          { id: 'session-alpha', title: 'Alpha Session', cwd: '/workspace/proj-a', createdAt: 1729738000000, bytes: 2048, live: false, archived: true },
          { id: 'session-beta', title: 'Beta Session', cwd: '/workspace/proj-b', createdAt: 1729739000000, bytes: 4096, live: false, archived: true },
        ],
        deleted: [],
      },
    }),
    'sessions-view': () => ({
      ok: true,
      value: {
        session: { id: 'session-alpha', title: 'Alpha Session' },
        items: [{ seq: 0, type: 'user/message', time: 1729738000000, text: 'Hello', noise: false }],
        nextCursor: undefined,
        total: 1,
      },
    }),
  })
  const renderer = sessionManagerRenderer(rpcMock)
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()

  // 1. 点击标题直接进入详情
  assert.equal(renderer.hasTest('sessions-title-session-alpha'), true)
  const stopProp = () => {}
  await renderer.findByTestId('sessions-title-session-alpha').props.onClick({ stopPropagation: stopProp })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-detail'), true, 'clicking title opens session detail')
  // 返回列表
  await renderer.findByTestId('sessions-detail-back').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-detail'), false, 'back returns to list')

  // 2. 搜索框内输入出现清空按钮，点击清空
  assert.equal(renderer.hasTest('sessions-search-clear'), false, 'clear button absent when query empty')
  await renderer.findByTestId('sessions-search-input').props.onChange({ target: { value: 'Alpha' } })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-search-clear'), true, 'clear button appears when query is non-empty')
  await renderer.findByTestId('sessions-search-clear').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-search-input').props.value, '', 'clicking clear resets search value')
  assert.equal(renderer.hasTest('sessions-search-clear'), false)

  // 3. 切到「按项目」排序，测试一键全部展开/收起
  await renderer.findByTestId('sessions-sort').props.onChange({ target: { value: 'project' } })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-project-toggle-all'), true, 'project toggle-all button appears for multiple projects')
  assert.equal(renderer.findByTestId('sessions-project-header-0').props['data-collapsed'], 'true')
  assert.equal(renderer.findByTestId('sessions-project-header-1').props['data-collapsed'], 'true')
  // 点击全部展开
  await renderer.findByTestId('sessions-project-toggle-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-project-header-0').props['data-collapsed'], 'false')
  assert.equal(renderer.findByTestId('sessions-project-header-1').props['data-collapsed'], 'false')
  // 点击全部折叠
  await renderer.findByTestId('sessions-project-toggle-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-project-header-0').props['data-collapsed'], 'true')
  assert.equal(renderer.findByTestId('sessions-project-header-1').props['data-collapsed'], 'true')
})
