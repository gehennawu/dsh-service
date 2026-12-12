import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// 手机端会话交互 · DSH 0.3.0-rc.1 形状回归（独立用例）。
//
// 0.3.0-rc.1 真机（390×844）取证：`[data-conversation-scroll]` 到相位根之间是
//   scrollBody → (匿名 div) → q08b7a_layer → div[data-slot="conversation.hero.frame"]
//   → wSkVaW_body → (匿名 div) → wSkVaW_root[data-phase="active"]
// 共 6 层；帧根只剩 data-sidebar-drawer / data-rightbar-collapsed，
// **没有** data-details-collapsed（官方 0.3 线已把详情列并入右栏）。
// 本用例把这两条形状钉住：相位根必须仍可被逐层上溯命中，且帧根缺
// data-details-collapsed 时不得因此误判「详情列打开」并调用已消失的 closeDetails。
//
// 分片源码不是模块（与 src/client.js 拼接成同一 factory 作用域），故按源码求值。

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const mobileSource = readFileSync(resolve(root, 'src/client/mobile.js'), 'utf8')

/** 取「属性 + 标签」选择器子集：`[a]`、`[a="v"]`、`[a*="v"]`、`tag[...]`、逗号列表。 */
function matchesSelector(el, selector) {
  for (const part of selector.split(',')) {
    const trimmed = part.trim()
    const tagMatch = /^([a-z][a-z0-9-]*)/i.exec(trimmed)
    if (tagMatch && el.tagName.toUpperCase() !== tagMatch[1].toUpperCase()) continue
    const predicates = [...trimmed.matchAll(/\[([a-z-]+)(?:(\*?=)"([^"]*)")?\]/gi)]
    if (predicates.length === 0 && tagMatch === null) continue
    let ok = true
    for (const [, name, op, value] of predicates) {
      if (!el.attributes.has(name)) { ok = false; break }
      if (op === undefined) continue
      const actual = el.attributes.get(name)
      if (op === '=' && actual !== value) { ok = false; break }
      if (op === '*=' && !actual.includes(value)) { ok = false; break }
    }
    if (ok) return true
  }
  return false
}

function createFakeDom() {
  class FakeElement {
    constructor(tag) {
      this.tagName = tag
      this.children = []
      this.attributes = new Map()
      this.style = { setProperty(name, value) { this[name] = value } }
      this.dataset = {}
      this.parentNode = null
      this.className = ''
      this.listeners = new Map()
      this.scrollTop = 0
      this.scrollHeight = 0
      this.clientHeight = 0
      this.innerHTML = ''
    }
    get isConnected() {
      let node = this
      while (node.parentNode !== null) node = node.parentNode
      return node === rootEl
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
    addEventListener(type, handler) {
      const set = this.listeners.get(type) || new Set()
      this.listeners.set(type, set)
      set.add(handler)
    }
    removeEventListener(type, handler) { this.listeners.get(type)?.delete(handler) }
    dispatch(type, event) { for (const handler of this.listeners.get(type) || []) handler(event || {}) }
    getBoundingClientRect() { return { width: 390, height: this.clientHeight, top: 0, left: 0, right: 390, bottom: this.clientHeight, x: 0, y: 0 } }
    querySelector() { return null }
    querySelectorAll() { return [] }
    closest() { return null }
  }

  const rootEl = new FakeElement('#root')
  const head = new FakeElement('head'); rootEl.appendChild(head)
  const bodyEl = new FakeElement('body'); rootEl.appendChild(bodyEl)
  const htmlEl = new FakeElement('html'); rootEl.appendChild(htmlEl)

  const walk = (node, visit) => { visit(node); for (const child of node.children) walk(child, visit) }
  const findAll = (selector) => {
    const found = []
    walk(rootEl, (el) => { if (matchesSelector(el, selector)) found.push(el) })
    return found
  }
  const fakeDocument = {
    documentElement: htmlEl,
    head,
    body: bodyEl,
    createElement: (tag) => new FakeElement(tag),
    querySelector: (selector) => findAll(selector)[0] ?? null,
    querySelectorAll: (selector) => findAll(selector),
  }

  const mediaListeners = new Set()
  const fakeWindow = {
    innerWidth: 390,
    innerHeight: 844,
    location: { search: '' },
    matchMedia: () => ({
      get matches() { return fakeWindow.__narrow === true },
      addEventListener: (_type, listener) => mediaListeners.add(listener),
      removeEventListener: (_type, listener) => mediaListeners.delete(listener),
    }),
    addEventListener() {},
    removeEventListener() {},
  }

  return { rootEl, head, bodyEl, htmlEl, fakeDocument, fakeWindow, mediaListeners, FakeElement }
}

/** 在受控全局里求值分片，返回引擎实例。 */
function loadEngine(dom, { layout }) {
  const saved = {}
  const keys = ['document', 'window', 'MutationObserver', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle']
  for (const key of keys) saved[key] = globalThis[key]

  class StubObserver { observe() {} disconnect() {} unobserve() {} }
  globalThis.document = dom.fakeDocument
  globalThis.window = dom.fakeWindow
  globalThis.MutationObserver = StubObserver
  globalThis.ResizeObserver = StubObserver
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
  globalThis.getComputedStyle = () => ({ visibility: 'visible', opacity: '1', pointerEvents: 'auto' })

  try {
    const factory = new Function(
      'ctx', 't', 'featureEnabled', 'createConversationNav',
      `${mobileSource}\nreturn { createMobileAdaptation }`,
    )
    const mod = factory(
      { get: (name) => (name === 'layout' ? layout : undefined) },
      (key) => key,
      (name) => name === 'mobileAdaptation',
      () => ({ isToBottomButton: () => false }),
    )
    return {
      engine: mod.createMobileAdaptation({
        ctx: { get: (name) => (name === 'layout' ? layout : undefined) },
        t: (key) => key,
        featureEnabled: (name) => name === 'mobileAdaptation',
        createConversationNav: () => ({ isToBottomButton: () => false }),
      }),
      restore() { for (const key of keys) globalThis[key] = saved[key] },
    }
  } catch (error) {
    for (const key of keys) globalThis[key] = saved[key]
    throw error
  }
}

/**
 * 复刻 0.3.0-rc.1 真机会话骨架与状态。
 * 帧根：data-sidebar-drawer + data-rightbar-collapsed，无 data-details-collapsed。
 */
function buildRc1Shell(dom) {
  const { FakeElement, bodyEl } = dom
  const frame = new FakeElement('div')
  frame.className = 'pI_x6G_frame'
  frame.setAttribute('data-sidebar-drawer', '')
  frame.setAttribute('data-sidebar-collapsed', '')
  frame.setAttribute('data-rightbar-collapsed', '')
  const overlayLayer = new FakeElement('div'); overlayLayer.setAttribute('data-shell-overlay', '')
  const sidebarCol = new FakeElement('div'); sidebarCol.className = 'pI_x6G_sidebarCol'
  const centerCol = new FakeElement('div'); centerCol.className = 'pI_x6G_centerCol'
  const rightbarCol = new FakeElement('div'); rightbarCol.className = 'pI_x6G_rightbarCol'
  for (const el of [overlayLayer, sidebarCol, centerCol, rightbarCol]) frame.appendChild(el)
  bodyEl.appendChild(frame)

  // scrollBody 自身就是滚动容器，向上六层到相位根。
  const phaseRoot = new FakeElement('div')
  phaseRoot.className = 'wSkVaW_root'
  phaseRoot.setAttribute('data-phase', 'active')
  const header = new FakeElement('header'); header.className = 'wSkVaW_header'
  phaseRoot.appendChild(header)
  const bodyWrap = new FakeElement('div'); bodyWrap.className = 'wSkVaW_body'
  phaseRoot.appendChild(bodyWrap)
  const anonymous = new FakeElement('div'); bodyWrap.appendChild(anonymous)
  const heroSlot = new FakeElement('div'); heroSlot.setAttribute('data-slot', 'conversation.hero.frame')
  anonymous.appendChild(heroSlot)
  const layer = new FakeElement('div'); layer.className = 'q08b7a_layer'
  heroSlot.appendChild(layer)
  const middle = new FakeElement('div'); layer.appendChild(middle)
  const scroller = new FakeElement('div')
  scroller.className = 'wSkVaW_scrollBody'
  scroller.setAttribute('data-conversation-scroll', '')
  scroller.scrollTop = 200
  scroller.scrollHeight = 3200
  scroller.clientHeight = 768
  middle.appendChild(scroller)
  const seat = new FakeElement('div'); seat.setAttribute('data-composer-seat', '')
  scroller.appendChild(seat)

  const mainSlot = new FakeElement('div'); mainSlot.setAttribute('data-slot', 'main')
  mainSlot.appendChild(phaseRoot)
  centerCol.appendChild(mainSlot)
  return { frame, phaseRoot, header, scroller, seat }
}

function activate(dom, engine) {
  engine.evaluate()
  dom.fakeWindow.__narrow = true
  for (const listener of dom.mediaListeners) listener()
}

test('rc.1 帧根无 data-details-collapsed 时仍正常激活，且不误调已消失的 closeDetails', () => {
  const dom = createFakeDom()
  const calls = { closeDetails: 0, toggleSidebar: 0 }
  const layout = { toggleSidebar() { calls.toggleSidebar += 1 }, openRightbar() {}, closeRightbar() {}, closeDetails() { calls.closeDetails += 1 } }
  const { engine, restore } = loadEngine(dom, { layout })
  try {
    const shell = buildRc1Shell(dom)
    assert.equal(shell.frame.hasAttribute('data-details-collapsed'), false, 'rc.1 帧根本来就没有该属性')

    activate(dom, engine)

    assert.equal(dom.htmlEl.hasAttribute('data-dshsvc-mobile'), true, '窄屏应激活移动端作用域')
    assert.equal(shell.frame.hasAttribute('data-dshsvc-frame'), true, '帧根应被打上自有标记')
    assert.equal(calls.closeDetails, 0, '官方右栏在位时不得走旧详情的关闭路径')
  } finally {
    engine.dispose()
    restore()
  }
})

test('rc.1 六层包裹下的相位根仍可命中：头部打标并在会话内滑动触发沉浸/回显', () => {
  const dom = createFakeDom()
  const layout = { toggleSidebar() {}, openRightbar() {}, closeRightbar() {} }
  const { engine, restore } = loadEngine(dom, { layout })
  try {
    const shell = buildRc1Shell(dom)
    activate(dom, engine)

    // 逐层上溯命中 phase=active ⇒ 头部打标（修复前写死两层会扑空）
    assert.equal(shell.header.hasAttribute('data-dshsvc-chat-header'), true, '相位根上溯必须命中并给 header 打标')

    const scrollEvent = () => ({ target: shell.scroller })
    dom.htmlEl.dispatch('touchstart', { touches: [{ clientX: 100, clientY: 500 }] })
    // 首个 scroll 只建基线（真机同样是拖拽第一帧），随后前进 80px 才计入累加器。
    shell.scroller.scrollTop = 200
    dom.htmlEl.dispatch('scroll', scrollEvent())
    // 前进 80px（真机：手指上滑 = 阅读前进）→ 隐藏
    shell.scroller.scrollTop = 280
    dom.htmlEl.dispatch('scroll', scrollEvent())
    assert.equal(dom.htmlEl.hasAttribute('data-dshsvc-immersive'), true, '前进越过阈值应进入沉浸')

    // 新触摸 + 反向 40px → 回显
    dom.htmlEl.dispatch('touchstart', { touches: [{ clientX: 100, clientY: 500 }] })
    shell.scroller.scrollTop = 240
    dom.htmlEl.dispatch('scroll', scrollEvent())
    assert.equal(dom.htmlEl.hasAttribute('data-dshsvc-immersive'), false, '回看越过回显阈值应立即退出沉浸')
  } finally {
    engine.dispose()
    restore()
  }
})
