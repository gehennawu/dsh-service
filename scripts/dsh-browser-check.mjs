/**
 * Isolated browser regression for the feature settings card.
 * The caller owns the temporary DSH process, origin and authenticated cookie.
 * Only a loopback origin is accepted. No credentials or page output are returned.
 */
const DEFAULT_TIMEOUT_MS = 12_000
export const HEALTH_SEQUENCE = Object.freeze([200, 404, 404, 200, 200])
export const NARROW_WIDTHS = Object.freeze([390, 360])
const SWITCH = '[data-testid="feature-switch-healthz"]'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function validateTarget(origin, cookie) {
  if (typeof origin !== 'string' || typeof cookie !== 'string') throw new Error('invalid')
  let parsed
  try { parsed = new URL(origin) } catch (_) { throw new Error('invalid') }
  if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || !parsed.port
    || parsed.username || parsed.password || parsed.search || parsed.hash
    || (parsed.pathname !== '/' && parsed.pathname !== '')) throw new Error('invalid')
  if (!/^dsh-auth-[A-Za-z0-9._-]+=[A-Za-z0-9._~+/%:=-]+$/.test(cookie) || cookie.length > 4096) {
    throw new Error('invalid')
  }
  const separator = cookie.indexOf('=')
  return { origin: parsed.origin, cookie: { name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: parsed.origin } }
}

export async function dismissOnboarding(page) {
  for (let round = 0; round < 5; round += 1) {
    let acted = false
    for (const locator of [
      page.getByRole('button', { name: /^Continue$/ }).first(),
      page.getByRole('button', { name: /^(Configure later|Not now)$/ }).first(),
    ]) {
      if (await locator.count() > 0 && await locator.isVisible()) {
        await locator.click({ timeout: 4000 }).catch(() => {})
        await page.waitForTimeout(700)
        acted = true
      }
    }
    const close = page.locator('[role="dialog"] button[aria-label="Close"]').first()
    if (!acted && await close.count() > 0 && await close.isVisible()) {
      await close.click({ timeout: 4000 }).catch(() => {})
      await page.waitForTimeout(500)
      acted = true
    }
    if (!acted) break
  }
  if (await page.locator('[role="dialog"]').count() > 0) {
    await page.keyboard.press('Escape').catch(() => {})
  }
}

async function openFeatureConfig(page, timeoutMs) {
  const plugins = page.getByRole('button', { name: /^Plugins$/ }).first()
  const toggle = page.locator('[data-testid="feature-card-toggle"]').first()
  const deadline = Date.now() + timeoutMs
  let listRequested = false
  let detailRequested = false
  // 初次启动和刷新可能落在不同层级。列表异步填充，只点击一次已就绪的入口。
  while (!await toggle.isVisible()) {
    if (Date.now() >= deadline) throw new Error('configuration unavailable')
    if (!detailRequested) {
      if (!listRequested) await dismissOnboarding(page)
      const entry = page.getByRole('button', { name: /^(?:View )?DSH Service\b/i }).first()
      if (await entry.isVisible()) {
        await entry.click({ timeout: timeoutMs })
        detailRequested = true
      } else if (!listRequested && await plugins.isVisible()) {
        await plugins.click({ timeout: timeoutMs })
        listRequested = true
      }
    }
    await page.waitForTimeout(150)
  }
  if (await toggle.getAttribute('aria-expanded') !== 'true') {
    await toggle.click({ timeout: timeoutMs })
  }
  await page.waitForSelector(SWITCH, { state: 'visible', timeout: timeoutMs })
  return page.locator(SWITCH).first()
}

async function waitChecked(locator, expected, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let current = null
  do {
    try { current = await locator.getAttribute('aria-checked') } catch (_) { current = null }
    if (current === expected) return current
    await sleep(100)
  } while (Date.now() < deadline)
  throw new Error('switch state')
}

async function waitHealth(request, origin, expected, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  do {
    let response
    try {
      response = await request.get(`${origin}/healthz`, { timeout: timeoutMs, maxRedirects: 0 })
      const status = response.status()
      await response.dispose?.()
      if (status === expected) return status
    } catch (_) {
      if (response) {
        try { await response.dispose?.() } catch (_) {}
      }
    }
    await sleep(150)
  } while (Date.now() < deadline)
  throw new Error('health status')
}

export async function browserCheck({ origin, cookie } = {}, options = {}) {
  const statuses = []
  const widths = []
  let target
  try {
    target = validateTarget(origin, cookie)
  } catch (_) {
    return { ok: false, detail: '浏览器检查参数无效。', statuses, widths }
  }

  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS
  const loadPlaywright = options.loadPlaywright ?? (() => import('playwright'))
  let phase = '加载浏览器'
  let browser
  let pageErrors = 0
  let consoleErrors = 0
  try {
    const { chromium } = await loadPlaywright()
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })
    try {
      await context.addCookies([target.cookie])
    } catch (_) { throw new Error('cookie') }
    const page = await context.newPage()
    page.setDefaultTimeout(timeoutMs)
    page.on('pageerror', () => { pageErrors += 1 })
    page.on('console', (message) => { if (message.type() === 'error') consoleErrors += 1 })
    await page.route('**/*', async (route) => {
      try {
        const url = new URL(route.request().url())
        if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== target.origin) {
          // 外链徽章不出网。直接 abort 图片会让 Chromium 产生误导性的 console.error。
          if (route.request().resourceType() === 'image') {
            await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' })
          } else await route.abort()
        } else {
          await route.continue()
        }
      } catch (_) {
        try { await route.abort() } catch (_) {}
      }
    })
    const request = context.request ?? page.request
    const checkHealth = async () => {
      statuses.push(await waitHealth(request, target.origin, HEALTH_SEQUENCE[statuses.length], timeoutMs))
    }
    const clean = () => {
      if (pageErrors > 0 || consoleErrors > 0) throw new Error('page errors')
    }

    phase = '页面加载'
    await page.goto(`${target.origin}/`, { waitUntil: 'domcontentloaded', timeout: timeoutMs })
    await page.waitForTimeout(4000)
    clean()

    phase = '打开配置'
    let control = await openFeatureConfig(page, timeoutMs)
    clean()
    phase = '初始开关'
    await waitChecked(control, 'true', timeoutMs)
    phase = '初始健康检查'
    await checkHealth()

    phase = '关闭开关'
    await control.click({ timeout: timeoutMs })
    await waitChecked(control, 'false', timeoutMs)
    phase = '关闭后健康检查'
    await checkHealth()
    clean()

    phase = '刷新关闭状态'
    await page.reload({ waitUntil: 'domcontentloaded', timeout: timeoutMs })
    await page.waitForTimeout(2500)
    control = await openFeatureConfig(page, timeoutMs)
    await waitChecked(control, 'false', timeoutMs)
    phase = '刷新后关闭健康检查'
    await checkHealth()
    clean()

    phase = '重新开启'
    await control.click({ timeout: timeoutMs })
    await waitChecked(control, 'true', timeoutMs)
    phase = '开启后健康检查'
    await checkHealth()
    clean()

    phase = '刷新开启状态'
    await page.reload({ waitUntil: 'domcontentloaded', timeout: timeoutMs })
    await page.waitForTimeout(2500)
    control = await openFeatureConfig(page, timeoutMs)
    await waitChecked(control, 'true', timeoutMs)
    phase = '刷新后开启健康检查'
    await checkHealth()
    clean()

    for (const width of NARROW_WIDTHS) {
      phase = `窄屏${width}`
      await page.setViewportSize({ width, height: 844 })
      await page.waitForTimeout(400)
      const layout = await page.evaluate(() => {
        const element = document.querySelector('[data-testid="feature-switch-healthz"]')
        if (!element) return { visible: false, fits: false }
        const rect = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        return {
          visible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden',
          fits: document.documentElement.scrollWidth <= window.innerWidth,
        }
      })
      if (!layout?.visible || !layout?.fits) throw new Error('layout')
      widths.push(width)
      clean()
    }
    return { ok: true, detail: '隔离 Web 配置开关、刷新持久化、窄屏布局和页面运行检查通过。', statuses, widths }
  } catch (_) {
    return { ok: false, detail: `浏览器配置回归失败：${phase}。`, statuses, widths }
  } finally {
    if (browser) await browser.close().catch(() => {})
  }
}
