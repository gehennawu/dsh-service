import assert from 'node:assert/strict'
import test from 'node:test'
import { browserCheck } from '../scripts/dsh-browser-check.mjs'

const ORIGIN = 'http://127.0.0.1:4321'
const COOKIE = 'dsh-auth-test=safe-value'

function fakePlaywright(options = {}) {
  const state = {
    checked: true, expanded: false, width: 1440, closed: 0, cookies: [], requests: [],
    aborts: [], continues: [], launchArgs: null, routeHandlers: [], errors: [],
  }
  const listeners = { pageerror: [], console: [] }
  const button = (visible) => ({
    first() { return this },
    async count() { return visible ? 1 : 0 },
    async isVisible() { return visible },
    async click() {},
  })
  const toggle = {
    first() { return this },
    async isVisible() { return !options.delayed || state.detailOpen === true },
    async count() { return 1 },
    async getAttribute(name) {
      if (name === 'aria-expanded') return String(state.expanded)
      if (name === 'aria-checked') return String(state.checked)
      return null
    },
    async click() {
      state.expanded = true
    },
  }
  const control = {
    first() { return this },
    async count() { return 1 },
    async isVisible() { return true },
    async getAttribute(name) { return name === 'aria-checked' ? String(state.checked) : null },
    async click() {
      if (options.stuckToggle) return
      state.checked = !state.checked
    },
  }
  const page = {
    request: null,
    setDefaultTimeout() {},
    on(event, cb) { listeners[event].push(cb) },
    async route(pattern, handler) { assert.equal(pattern, '**/*'); state.routeHandlers.push(handler) },
    async goto() {
      if (options.pageError) listeners.pageerror.forEach((cb) => cb(new Error(COOKIE)))
      if (options.consoleError) listeners.console.forEach((cb) => cb({ type: () => 'error', text: () => COOKIE }))
    },
    async reload() { state.detailOpen = false; state.listOpen = false; state.expanded = false },
    async waitForTimeout() {},
    getByRole(role, { name }) {
      assert.equal(role, 'button')
      if (options.delayed && name.test('Plugins')) {
        return { ...button(true), async click() { state.listOpen = true; state.polls = 0 } }
      }
      if (options.delayed && name.test('View DSH Service')) {
        return { ...button(state.listOpen && ++state.polls > 1), async click() { state.detailOpen = true } }
      }
      return button(name instanceof RegExp && (name.test('Plugins') || name.test('View DSH Service')))
    },
    locator(selector) {
      if (selector === '[data-testid="feature-card-toggle"]') return toggle
      if (selector === '[data-testid="feature-switch-healthz"]') return control
      return button(false)
    },
    async waitForSelector(selector) {
      if (options.delayed && !state.detailOpen) throw new Error('not open')
      if (!['[data-testid="feature-card-toggle"]', '[data-testid="feature-switch-healthz"]'].includes(selector)) {
        throw new Error('bad selector')
      }
    },
    async setViewportSize({ width }) { state.width = width },
    async evaluate() {
      return { visible: options.switchHiddenAt !== state.width, fits: options.overflowAt !== state.width }
    },
    keyboard: { async press() {} },
  }
  const request = {
    async get(url, opts) {
      state.requests.push({ url, opts })
      if (options.throwRequest) throw new Error(COOKIE)
      return { status: () => options.healthStatus ?? (state.checked ? 200 : 404), async dispose() {} }
    },
  }
  const context = {
    request,
    async addCookies(cookies) { state.cookies.push(...cookies) },
    async newPage() { page.request = request; return page },
  }
  const browser = {
    async newContext(options) { state.contextOptions = options; return context },
    async close() { state.closed += 1 },
  }
  const playwright = { chromium: { async launch(args) { state.launchArgs = args; return browser } } }
  return { playwright, state }
}

test('browserCheck drives the full off/reload/on flow with loopback-only cookie requests', async () => {
  const { playwright, state } = fakePlaywright()
  const result = await browserCheck({ origin: ORIGIN, cookie: COOKIE }, { loadPlaywright: async () => playwright, timeoutMs: 100 })
  assert.deepEqual(result, {
    ok: true,
    detail: '隔离 Web 配置开关、刷新持久化、窄屏布局和页面运行检查通过。',
    statuses: [200, 404, 404, 200, 200],
    widths: [390, 360],
  })
  assert.equal(state.closed, 1)
  assert.equal(state.checked, true)
  assert.deepEqual(state.cookies, [{ name: 'dsh-auth-test', value: 'safe-value', url: ORIGIN }])
  assert.deepEqual(state.requests.map((entry) => entry.url), Array(5).fill(`${ORIGIN}/healthz`))
  assert.equal(state.launchArgs.headless, true)
  assert.equal(state.contextOptions.locale, 'en-US')
  assert.equal(state.contextOptions.viewport.width, 1440)
})

test('browserCheck waits for asynchronously listed plugin after every navigation', async () => {
  const { playwright } = fakePlaywright({ delayed: true })
  const result = await browserCheck({ origin: ORIGIN, cookie: COOKIE }, { loadPlaywright: async () => playwright })
  assert.equal(result.ok, true, result.detail)
})

test('browserCheck rejects non-loopback origins and malformed cookies before loading Playwright', async () => {
  for (const input of [
    { origin: 'http://localhost:4321', cookie: COOKIE },
    { origin: 'https://127.0.0.1:4321', cookie: COOKIE },
    { origin: 'http://127.0.0.1', cookie: COOKIE },
    { origin: 'http://127.0.0.1:4321/path', cookie: COOKIE },
    { origin: 'http://user@127.0.0.1:4321', cookie: COOKIE },
    { origin: 'http://127.0.0.1:4321/?token=x', cookie: COOKIE },
    { origin: ORIGIN, cookie: 'session=secret' },
    { origin: ORIGIN, cookie: 'dsh-auth-test=' },
    { origin: ORIGIN, cookie: 'dsh-auth-test=one; two=three' },
    { origin: ORIGIN, cookie: 'dsh-auth-test=a\r\nInjected: yes' },
  ]) {
    let loaded = false
    const result = await browserCheck(input, {
      loadPlaywright: async () => { loaded = true; return {} }, timeoutMs: 20,
    })
    assert.equal(loaded, false, JSON.stringify(input))
    assert.equal(result.ok, false)
    assert.deepEqual(result.statuses, [])
    assert.deepEqual(result.widths, [])
    assert.doesNotMatch(result.detail, /secret|token|one|Injected/)
  }
})

test('browserCheck returns a bounded failure without exposing loader or request secrets', async () => {
  const loaderFailure = await browserCheck({ origin: ORIGIN, cookie: COOKIE }, {
    timeoutMs: 20,
    loadPlaywright: async () => { throw new Error(`${COOKIE} token=leaky`) },
  })
  assert.equal(loaderFailure.ok, false)
  assert.deepEqual(loaderFailure.statuses, [])
  assert.deepEqual(loaderFailure.widths, [])
  assert.doesNotMatch(loaderFailure.detail, /safe-value|leaky/)

  for (const options of [{ throwRequest: true }, { healthStatus: 403 }]) {
    const { playwright, state } = fakePlaywright(options)
    const result = await browserCheck({ origin: ORIGIN, cookie: COOKIE }, {
      loadPlaywright: async () => playwright, timeoutMs: 20,
    })
    assert.equal(result.ok, false)
    assert.deepEqual(result.statuses, [])
    assert.deepEqual(result.widths, [])
    assert.doesNotMatch(result.detail, /safe-value|leaky/)
    assert.equal(state.closed, 1)
  }
})

test('page and console errors fail the check while still closing the browser', async () => {
  for (const option of ['pageError', 'consoleError']) {
    const { playwright, state } = fakePlaywright({ [option]: true })
    const result = await browserCheck({ origin: ORIGIN, cookie: COOKIE }, {
      loadPlaywright: async () => playwright, timeoutMs: 50,
    })
    assert.equal(result.ok, false)
    assert.match(result.detail, /页面加载/)
    assert.doesNotMatch(result.detail, /safe-value/)
    assert.equal(state.closed, 1)
  }
})

test('only widths whose switch is visible and fit the viewport are returned', async () => {
  for (const [option, width, expected] of [
    ['overflowAt', 390, [390]],
    ['overflowAt', 360, [390]],
    ['switchHiddenAt', 390, [390]],
    ['switchHiddenAt', 360, [390]],
  ]) {
    const { playwright, state } = fakePlaywright({ [option]: width })
    const result = await browserCheck({ origin: ORIGIN, cookie: COOKIE }, {
      loadPlaywright: async () => playwright, timeoutMs: 50,
    })
    assert.equal(result.ok, false)
    assert.match(result.detail, new RegExp(`窄屏${width}`))
    assert.deepEqual(result.widths, width === 390 ? [] : expected)
    assert.deepEqual(result.statuses, [200, 404, 404, 200, 200])
    assert.equal(state.closed, 1)
  }
})

test('page routing blocks external HTTP but passes local traffic', async () => {
  const { playwright, state } = fakePlaywright()
  await browserCheck({ origin: ORIGIN, cookie: COOKIE }, { loadPlaywright: async () => playwright, timeoutMs: 50 })
  const handler = state.routeHandlers[0]
  const images = []
  const visit = async (url, type = 'fetch') => {
    const route = {
      async abort() { state.aborts.push(url) },
      async continue() { state.continues.push(url) },
      async fulfill(response) { images.push(response) },
      request: () => ({ url: () => url, resourceType: () => type }),
    }
    await handler(route)
  }
  await visit('https://example.invalid/data')
  await visit('https://example.invalid/badge.svg', 'image')
  assert.equal(images.length, 1)
  assert.equal(images[0].contentType, 'image/svg+xml')
  assert.equal(images[0].status, 200)
  await visit(`${ORIGIN}/api/data`)
  assert.deepEqual(state.aborts, ['https://example.invalid/data'])
  assert.deepEqual(state.continues, [`${ORIGIN}/api/data`])
})
