import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'acorn'
import { readClientSource } from '../scripts/client-source.mjs'

// 窄屏离线真布局回归：不连接任何宿主，不读取凭据，不发起 HTTP 请求。
// 版本卡加载真实插件 CSS 源码片段并复刻其行 DOM；会话模型菜单直接运行真实的
// model-menu-store.js + subagent-session.js 源码片段，使用 DSH 本地 React 19 渲染，
// 以模拟 slots/RPC 驱动同一套模式切换、选模型、思考等级与返回全局流程。
const E2E = '/workspace/.dsh-e2e'
const REACT_LIB = process.env.DSHSVC_REACT_LIB || '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-react/lib'
const REACT_FILES = ['client.rolldown-runtime.js', 'client.react.js', 'client.react-dom.js', 'client.react-dom-client.js', 'client.js']
const WIDTHS = [320, 360, 390, 430]
const VIEWPORT_HEIGHT = 844

function prepareBrowserEnv() {
  const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH || join(E2E, 'browsers')
  if (!existsSync(browsers)) return false
  process.env.PLAYWRIGHT_BROWSERS_PATH = browsers
  const libRoot = join(E2E, 'libs', 'root')
  const libPath = join(libRoot, 'usr/lib/x86_64-linux-gnu')
  const lib64Path = join(libRoot, 'lib/x86_64-linux-gnu')
  if (existsSync(libPath) || existsSync(lib64Path)) {
    const extra = [libPath, lib64Path].filter(existsSync).join(':')
    process.env.LD_LIBRARY_PATH = [extra, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':')
  }
  const fonts = join(E2E, 'etc/fonts/fonts.conf')
  if (existsSync(fonts)) process.env.FONTCONFIG_FILE = process.env.FONTCONFIG_FILE || fonts
  return true
}

const browserEnvReady = prepareBrowserEnv()
const reactReady = REACT_FILES.every((file) => existsSync(join(REACT_LIB, file)))
let chromium
if (browserEnvReady && reactReady) {
  try { chromium = (await import('playwright')).chromium } catch (_) {}
}
const skip = !browserEnvReady
  ? '本次环境没有 /workspace/.dsh-e2e 浏览器环境'
  : !reactReady
    ? '本地没有 DSH React 客户端运行时文件'
    : !chromium
      ? '没有可用的 playwright 模块'
      : false

function near(a, b, tolerance = 1) {
  return typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tolerance
}

function findAssignment(source, ast, objectName, propertyName) {
  let found
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (node.type === 'AssignmentExpression'
      && node.left.type === 'MemberExpression'
      && node.left.object.name === objectName
      && node.left.property.name === propertyName) found = node.right
    for (const [key, value] of Object.entries(node)) {
      if (key === 'start' || key === 'end') continue
      if (Array.isArray(value)) value.forEach(walk)
      else if (value && typeof value === 'object' && value.type) walk(value)
    }
  }
  walk(ast)
  return found
}

async function extractPluginCss() {
  const { source } = await readClientSource()
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'script' })
  const assignment = findAssignment(source, ast, 'svcStyle', 'textContent')
  assert.ok(assignment, '客户端源码中缺少 svcStyle.textContent 样式赋值')
  const visualSource = await readFile('src/client/visual-primitives.js', 'utf8')
  const visualAst = parse(visualSource, { ecmaVersion: 'latest', sourceType: 'script' })
  let primitiveCss = ''
  const findCss = (node) => {
    if (!node || typeof node !== 'object') return
    if (node.type === 'VariableDeclarator' && node.id?.name === 'SVC_PRIMITIVE_CSS' && node.init) {
      primitiveCss = new Function('return (' + visualSource.slice(node.init.start, node.init.end) + ')')()
      return
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'start' || key === 'end') continue
      if (Array.isArray(value)) value.forEach(findCss)
      else if (value && typeof value === 'object' && value.type) findCss(value)
    }
  }
  findCss(visualAst)
  assert.ok(primitiveCss.includes('.dshsvc-btn'), '未能抽取 SVC_PRIMITIVE_CSS')
  const expression = source.slice(assignment.start, assignment.end)
  const css = new Function('navIconStyleRules', 'SVC_PRIMITIVE_CSS', 'return (' + expression + ')')([], primitiveCss)
  assert.ok(typeof css === 'string' && css.includes('@container dshsvc-version'), '未能抽取版本卡容器查询 CSS')
  return css
}

function extractTranslations(source) {
  const translations = {}
  for (const line of source.split('\n')) {
    const match = line.match(/^\s*'(subagentSessionModel\.[^']+)':\s*'(.*)',$/)
    if (match && !(match[1] in translations)) translations[match[1]] = match[2].replace(/\\'/g, "'").replace(/\\\\/g, '\\')
  }
  assert.ok(Object.keys(translations).length > 30, '未能抽取会话菜单词典')
  return translations
}

const REACT_LOADER = [
  'window.__offlineRegistry = new Map();',
  'window.__ModuleLoader__ = {',
  '  load(def) {',
  '    let entry = window.__offlineRegistry.get(def.id);',
  '    if (!entry) { entry = { chunks: new Map(), main: null, provides: {} }; window.__offlineRegistry.set(def.id, entry); }',
  '    if (def.chunk) entry.chunks.set(def.chunk, def); else entry.main = def;',
  '    if (def.provides) Object.assign(entry.provides, def.provides);',
  '  },',
  '};',
  'window.__bootOfflineReact = function () {',
  '  const entry = window.__offlineRegistry.get("@deepseek-ai/dsh-client-ui-react");',
  '  if (!entry) throw new Error("offline React module registry missing");',
  '  const cache = new Map();',
  '  function chunk(spec) {',
  '    const name = spec.replace(/^\\.\\//, "");',
  '    if (cache.has(name)) return cache.get(name);',
  '    const def = entry.chunks.get(name);',
  '    if (!def) throw new Error("missing local React chunk " + name);',
  '    const exports = def.factory(chunk);',
  '    cache.set(name, exports);',
  '    return exports;',
  '  }',
  '  const React = entry.provides.react(chunk);',
  '  const ReactDOM = entry.provides["react-dom"](chunk);',
  '  const ReactDOMClient = entry.provides["react-dom/client"](chunk);',
  '  if (!React || typeof React.createElement !== "function" || !ReactDOM || typeof ReactDOMClient.createRoot !== "function") throw new Error("local React runtime incomplete");',
  '  return { React, ReactDOM, createRoot: ReactDOMClient.createRoot };',
  '};',
].join('\n')

const BASE_TOKENS = [
  'body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Helvetica Neue",Helvetica,Arial,sans-serif;font-size:13px;color:#1f2328;' +
  '--dsw-alias-label-primary:#1f2328;--dsw-alias-label-secondary:#57606a;--dsw-alias-label-tertiary:#6e7781;--dsw-alias-label-caption:#6e7781;' +
  '--dsw-alias-border-l1:#d0d7de;--dsw-alias-border-l2:#d0d7de;--dsw-alias-bg-layer-2:#f6f8fa;--dsw-alias-bg-layer-3:#eef1f4;' +
  '--dsw-alias-interactive-bg-hover:rgba(128,128,128,.08);--dsw-alias-state-warn-primary:#d97706;--dsw-alias-state-error-primary:#dc2626;' +
  '--dsw-alias-state-success-primary:#16a34a;--dsw-alias-state-business-primary:#2563eb;--dsw-radius-md:8px;--dsw-focus-ring-color:#2563eb;' +
  '--dsh-svc-text:#16191f;--dsh-svc-raised-bg:#eff1f5;--dsh-svc-border:#d4d9e2;--dsh-svc-brand:#2563eb;--dsh-svc-brand-text:#fff;--dsh-svc-success:#16a34a;--dsh-svc-warning:#d97706;--dsh-svc-danger:#dc2626;}',
].join('\n')

const STATUS_PILL_STYLE = 'display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:0 5px;min-height:28px;border-radius:6px;border:0;background:transparent;font:inherit;font-size:12px;font-weight:450;line-height:18px;font-variant-numeric:tabular-nums;text-align:start;color:var(--dsw-alias-label-secondary);cursor:default'
const VERSION_BADGE_STYLE = 'font-family:inherit;font-size:12px;font-weight:500;line-height:18px;font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--dsw-alias-label-primary);background:var(--dsh-svc-raised-bg);border:0;border-radius:6px;padding:2px 8px;margin-left:16px;text-decoration:none'

function versionRowHtml(id, label, version, topBorder) {
  return [
    '<div class="dshsvc-version-row" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 16px;padding:10px 6px;border-radius:8px;' + (topBorder ? 'border-top:1px solid var(--dsw-alias-border-l1);' : '') + '">',
    '  <div class="dshsvc-version-identity" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0">',
    '    <span style="display:inline-flex;align-items:center;gap:8px;font-size:13px;font-weight:650;white-space:nowrap;color:var(--dsw-alias-label-primary)">',
    '      <span data-testid="version-' + id + '-icon" aria-hidden="true" style="display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;color:var(--dsw-alias-label-primary);flex-shrink:0"><span style="width:22px;height:22px;display:block;border-radius:50%;background:currentColor;opacity:.22"></span></span>',
    '      ' + label,
    '    </span>',
    '    <a data-testid="version-' + id + '-link" href="#version-' + id + '" style="' + VERSION_BADGE_STYLE + '">' + version + '</a>',
    '    <button type="button" data-testid="version-' + id + '-notes-toggle" aria-expanded="false" class="dshsvc-version-changelog-btn"><span>更新日志</span><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0;display:block;transition:transform 150ms ease"><path d="M9 6l6 6-6 6"></path></svg></button>',
    '  </div>',
    '  <div class="dshsvc-version-status" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px;font-size:12px;min-width:0;overflow-wrap:anywhere">',
    '    <div class="dshsvc-version-status-pill" style="' + STATUS_PILL_STYLE + '"><span aria-hidden="true" style="display:inline-flex;color:var(--dsh-svc-success)">✓</span><span style="min-width:0;overflow-wrap:anywhere">已是最新版本</span></div>',
    '  </div>',
    '</div>',
  ].join('')
}

function versionPageHtml() {
  return [
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>',
    BASE_TOKENS,
    'body{box-sizing:border-box;padding:0 35px;}',
    '</style></head><body>',
    '<div data-dshsvc-root>',
    '<div data-testid="version-card" style="padding:4px 0 14px;margin-bottom:12px;color:var(--dsw-alias-label-primary)">',
    '  <div style="font-size:16px;font-weight:600;margin:0 0 12px;color:var(--dsw-alias-label-primary)">版本信息</div>',
    '  <div class="dshsvc-version-surface" style="min-width:0;color:var(--dsh-svc-text)">',
    versionRowHtml('plugin', 'dsh-service', '2.4.4', false),
    versionRowHtml('dsh', 'DSH', '0.4.1-alpha.1', true),
    '  </div>',
    '</div>',
    '</div>',
    '</body></html>',
  ].join('')
}

function menuPageHtml() {
  return [
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>',
    BASE_TOKENS,
    'body{min-height:100vh;}',
    '#stage{padding:160px 12px 0;}',
    '[data-model-menu]{box-sizing:border-box;width:240px;max-width:calc(100vw - 24px);padding:4px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:#fff;box-shadow:0 8px 24px rgba(0,0,0,.12);}',
    '[data-model-menu] > .scrollable{max-height:360px;overflow-y:auto;}',
    'input{font:inherit;color:inherit;}',
    '</style></head><body>',
    '<div id="stage"><div id="menu" data-model-menu role="menu" aria-label="模型与推理等级"><div class="scrollable" id="scroll"><div id="react-root"></div></div></div></div>',
    '</body></html>',
  ].join('')
}

function buildMenuBootstrap(modelStoreSource, sessionSource, translations) {
  const models = [
    { provider: 'deepseek', providerName: 'DeepSeek 账号', id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash', reasoning: { efforts: [{ id: 'low', name: 'Low', description: '' }, { id: 'high', name: 'High', description: '' }, { id: 'max', name: 'Max', description: '' }], defaultEffort: 'high' } },
    { provider: 'deepseek', providerName: 'DeepSeek 账号', id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', reasoning: { efforts: [{ id: 'high', name: 'High', description: '' }], defaultEffort: 'high' } },
    { provider: 'zai-coding-cn', providerName: 'zai-coding-cn', id: 'glm-5.3', name: 'GLM-5.3', reasoning: null },
    { provider: 'opencode-go', providerName: 'opencode-go', id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash', reasoning: { efforts: [{ id: 'low', name: 'Low', description: '' }, { id: 'high', name: 'High', description: '' }], defaultEffort: 'high' } },
  ]
  return [
    '(function () {',
    '  const React = window.__offlineReact.React;',
    '  if (!React) throw new Error("offline React runtime missing");',
    '  const require = (name) => {',
    '    if (name === "@deepseek-ai/dsh-client-ui-primitives") return {};',
    '    throw new Error("unexpected runtime dependency " + name);',
    '  };',
    '  const translations = ' + JSON.stringify(translations) + ';',
    '  const translate = (key, params) => {',
    '    const template = Object.prototype.hasOwnProperty.call(translations, key) ? translations[key] : key;',
    '    return String(template).replace(/\\{(\\w+)\\}/g, (_, name) => params && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : "{" + name + "}");',
    '  };',
    '  const t = translate;',
    '  const useTranslation = () => translate;',
    '  const modelIconNode = () => null;',
    '  const useFeatures = () => ({ value: { subagentRoute: true }, snapshot: { status: "ready", value: { subagentRoute: true } } });',
    '  const fixture = window.__offlineFixture = { saves: [], calls: [], reads: 0 };',
    '  const models = ' + JSON.stringify(models) + ';',
    '  const rpcCall = (endpoint, payload) => {',
    '    fixture.calls.push({ endpoint, payload });',
    '    if (endpoint === "subagent-session-route") {',
    '      fixture.reads += 1;',
    '      return Promise.resolve({ ok: true, value: { available: true, mode: "global", effective: { provider: "deepseek", model: "deepseek-v4.1-flash", source: "parent" }, ...(payload && payload.catalog ? { models: models.map((model) => ({ ...model })) } : {}) } });',
    '    }',
    '    if (endpoint === "subagent-session-route-save") {',
    '      fixture.saves.push(payload);',
    '      return Promise.resolve({ ok: false, error: "offline-save-disabled" });',
    '    }',
    '    return Promise.resolve({ ok: false, error: "unknown-endpoint" });',
    '  };',
    '  const registered = new Map();',
    '  const ctx = {',
    '    slots: {',
    '      inject(name, callback) { callback(); return function () {}; },',
    '      register(options, Component) {',
    '        if (registered.has(options.name)) throw new Error("duplicate slot " + options.name);',
    '        registered.set(options.name, { options, Component });',
    '        return () => { registered.delete(options.name); };',
    '      },',
    '    },',
    '    on() { return function () {}; },',
    '    effect() {},',
    '    logger: { info() {}, warn() {}, error() {} },',
    '  };',
    modelStoreSource,
    sessionSource,
    '  const model = createSubagentSessionModel({ ctx, rpcCall, t, useTranslation, useFeatures });',
    '  window.__offlineDispose = model.start();',
    '  window.__offlineSlots = registered;',
    '  const { createRoot } = window.__offlineReact;',
    '  function App() {',
    '    const [paneKey, setPaneKey] = React.useState(null);',
    '    const openPane = (info) => { if (info && info.key) setPaneKey(info.key); };',
    '    if (paneKey !== null) {',
    '      const entry = registered.get("conversation.input.model.pane");',
    '      if (!entry) throw new Error("pane slot missing");',
    '      return React.createElement(entry.Component, { sessionId: "root-session", key: paneKey, title: "子代理模型" });',
    '    }',
    '    const entry = registered.get("conversation.input.model.options");',
    '    if (!entry) throw new Error("options slot missing");',
    '    return React.createElement(entry.Component, { sessionId: "root-session", openPane, useSession: null, useSessions: null });',
    '  }',
    '  createRoot(document.getElementById("react-root")).render(React.createElement(App));',
    '})();',
  ].join('\n')
}

async function openOfflinePage(browser, width, html, { withReact = false } = {}) {
  const context = await browser.newContext({ offline: true, viewport: { width, height: VIEWPORT_HEIGHT }, isMobile: true, hasTouch: true, locale: 'zh-CN' })
  const page = await context.newPage()
  const pageErrors = []
  const networkRequests = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  page.on('request', (request) => { if (/^https?:/i.test(request.url())) networkRequests.push(request.url()) })
  await page.setContent(html)
  if (withReact) {
    await page.addScriptTag({ content: REACT_LOADER })
    for (const file of REACT_FILES) {
      await page.addScriptTag({ content: await readFile(join(REACT_LIB, file), 'utf8') })
    }
    await page.addScriptTag({ content: 'window.__offlineReact = window.__bootOfflineReact();' })
    const ready = await page.evaluate(() => Boolean(window.__offlineReact && window.__offlineReact.React && window.__offlineReact.createRoot))
    assert.equal(ready, true, '本地 React 运行时未加载成功')
  }
  return { context, page, pageErrors, networkRequests }
}

async function measureVersionCard(page) {
  return page.evaluate(() => {
    const box = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
    }
    const card = document.querySelector('[data-testid="version-card"]')
    const rows = [...card.querySelectorAll('.dshsvc-version-row')]
    const read = (row, id) => {
      const version = row.querySelector(`[data-testid="version-${id}-link"]`) || row.querySelector('.dshsvc-version-identity code')
      const toggle = row.querySelector(`[data-testid="version-${id}-notes-toggle"]`)
      const status = row.querySelector('.dshsvc-version-status')
      return {
        version: version ? { ...box(version), text: version.textContent, clientWidth: version.clientWidth, scrollWidth: version.scrollWidth } : null,
        toggle: toggle ? { ...box(toggle), clientWidth: toggle.clientWidth, scrollWidth: toggle.scrollWidth } : null,
        status: box(status),
        row: box(row),
        rowOverflow: row.scrollWidth - row.clientWidth,
      }
    }
    return {
      card: { ...box(card), clientWidth: card.clientWidth, scrollWidth: card.scrollWidth },
      rows: rows.length,
      plugin: read(rows[0], 'plugin'),
      dsh: read(rows[1], 'dsh'),
    }
  })
}

function assertVersionCard(measurement, width) {
  const { card, rows, plugin, dsh } = measurement
  const label = JSON.stringify(measurement)
  assert.equal(rows, 2, `版本卡应有插件与 DSH 两行: ${label}`)
  assert.ok(card.scrollWidth <= card.clientWidth + 1, `版本卡横向溢出: ${label}`)
  assert.ok(card.left >= -1 && card.right <= width + 1, `版本卡超出窄屏视口: ${label}`)
  for (const [id, cell] of [['plugin', plugin], ['dsh', dsh]]) {
    assert.ok(cell.version && cell.toggle && cell.status && cell.row, `${id} 版本行缺少布局元素: ${label}`)
    assert.ok(cell.rowOverflow <= 1, `${id} 版本行横向溢出: ${label}`)
    assert.ok(cell.version.scrollWidth <= cell.version.clientWidth + 1, `${id} 版本号被横向截断: ${label}`)
    assert.ok(cell.toggle.scrollWidth <= cell.toggle.clientWidth + 1, `${id} 更新日志入口被横向截断: ${label}`)
    assert.ok(cell.version.left >= -1 && cell.version.right <= width + 1, `${id} 版本号超出窄屏视口: ${label}`)
    assert.ok(cell.toggle.left >= -1 && cell.toggle.right <= width + 1, `${id} 更新日志入口超出窄屏视口: ${label}`)
  }
  assert.ok(near(plugin.toggle.left, dsh.toggle.left), `两行更新日志入口左缘未对齐: ${label}`)
  assert.ok(near(plugin.toggle.right, dsh.toggle.right), `两行更新日志入口右缘未对齐: ${label}`)
  assert.ok(near(plugin.status.right, dsh.status.right), `两行状态右缘未对齐: ${label}`)
  assert.ok(near(plugin.toggle.right, plugin.status.right), `插件行更新日志与状态右缘未对齐: ${label}`)
  assert.ok(near(dsh.toggle.right, dsh.status.right), `DSH 行更新日志与状态右缘未对齐: ${label}`)
  for (const [id, cell] of [['plugin', plugin], ['dsh', dsh]]) {
    assert.ok(near(cell.toggle.right, cell.row.right, 4), `${id} 更新日志入口未贴齐行右缘: ${label}`)
  }
  const wrapped = (cell) => cell.toggle.top > cell.version.top + 12
  if (!wrapped(plugin) && !wrapped(dsh)) {
    assert.ok(near(plugin.version.right, dsh.version.right), `两行版本号右缘未对齐: ${label}`)
  } else {
    for (const [id, cell] of [['plugin', plugin], ['dsh', dsh]]) {
      if (wrapped(cell)) assert.ok(near(cell.version.right, cell.row.right, 4), `${id} 折行版本号未贴齐行右缘: ${label}`)
    }
  }
}

async function measureMenu(page) {
  return page.evaluate(() => {
    const box = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
    }
    const pane = document.querySelector('[data-testid="subagent-session-model-pane"]')
    if (!pane) return null
    const menu = pane.closest('[data-model-menu]') || pane.closest('[role="menu"]')
    return {
      viewport: { width: innerWidth, height: innerHeight },
      mode: pane.getAttribute('data-mode'),
      pane: { ...box(pane), clientWidth: pane.clientWidth, scrollWidth: pane.scrollWidth, clientHeight: pane.clientHeight, scrollHeight: pane.scrollHeight },
      menu: box(menu),
      controls: [...pane.querySelectorAll('button')]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
        .map((el) => ({
          testid: el.getAttribute('data-testid'),
          text: (el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60),
          checked: el.getAttribute('aria-checked'),
          ...box(el),
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
        })),
    }
  })
}

function assertMenuFits(measurement, width, label) {
  const state = `${label}: ${JSON.stringify(measurement)}`
  assert.ok(measurement, `${label} 未渲染会话模型面板`)
  const { pane, menu, controls, viewport } = measurement
  assert.ok(pane.scrollWidth <= pane.clientWidth + 1, `${label} 面板横向溢出: ${state}`)
  assert.ok(pane.clientHeight <= pane.scrollHeight + 1, `${label} 面板高度测量异常: ${state}`)
  assert.ok(pane.left >= -1 && pane.right <= viewport.width + 1, `${label} 面板超出视口宽度: ${state}`)
  assert.ok(pane.top >= -1 && pane.bottom <= viewport.height + 1, `${label} 面板超出视口高度: ${state}`)
  if (menu) {
    assert.ok(menu.left >= -1 && menu.right <= viewport.width + 1, `${label} 模型菜单超出视口宽度: ${state}`)
    assert.ok(menu.top >= -1 && menu.bottom <= viewport.height + 1, `${label} 模型菜单超出视口高度: ${state}`)
  }
  assert.ok(controls.length > 0, `${label} 面板没有可操作控件`)
  for (const control of controls) {
    assert.ok(control.left >= -1 && control.right <= viewport.width + 1, `${label} 控件 ${control.testid} 超出窄屏视口: ${state}`)
    assert.ok(control.scrollWidth <= control.clientWidth + 1, `${label} 控件 ${control.testid} 内容被横向截断: ${state}`)
  }
}

const pluginCss = await extractPluginCss()
const clientSourceText = await readFile('src/client.js', 'utf8')
const translations = extractTranslations(clientSourceText)
const modelStoreSource = await readFile('src/client/model-menu-store.js', 'utf8')
const sessionSource = await readFile('src/client/subagent-session.js', 'utf8')
const menuBootstrap = buildMenuBootstrap(modelStoreSource, sessionSource, translations)

test('窄屏离线真布局：版本号对齐与会话模型菜单操作', { skip, timeout: 180_000 }, async (t) => {
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  try {
    for (const width of WIDTHS) {
      await t.test(`${width}px 版本卡对齐（真实 CSS 片段）`, async () => {
        const session = await openOfflinePage(browser, width, versionPageHtml())
        try {
          await session.page.addStyleTag({ content: pluginCss })
          const measurement = await measureVersionCard(session.page)
          assertVersionCard(measurement, width)
          assert.deepEqual(session.pageErrors, [], `${width}px 页面运行错误`)
          assert.deepEqual(session.networkRequests, [], `${width}px 不应产生 HTTP 请求`)
        } finally {
          await session.context.close()
        }
      })

      await t.test(`${width}px 会话模型菜单可操作且不保存`, async () => {
        const session = await openOfflinePage(browser, width, menuPageHtml(), { withReact: true })
        const { page } = session
        try {
          await page.addScriptTag({ content: menuBootstrap })
          await page.locator('[data-testid="subagent-session-model-option"]').waitFor({ state: 'visible', timeout: 10_000 })
          await page.locator('[data-testid="subagent-session-model-option"]').click()
          await page.locator('[data-testid="subagent-session-model-mode-global"]').waitFor({ state: 'visible', timeout: 10_000 })
          let measurement = await measureMenu(page)
          assert.equal(measurement.mode, 'global', `${width}px 新会话草稿初始模式应为 global`)
          assertMenuFits(measurement, width, `${width}px 全局模式`)
          for (const mode of ['global', 'follow', 'custom']) {
            assert.equal(await page.locator(`[data-testid="subagent-session-model-mode-${mode}"]`).count(), 1, `${width}px 缺少模式 ${mode}`)
          }

          await page.locator('[data-testid="subagent-session-model-mode-follow"]').click()
          await page.waitForTimeout(100)
          measurement = await measureMenu(page)
          assert.equal(measurement.mode, 'follow', `${width}px 点击跟随主模型后应切换模式`)
          assert.equal(await page.locator('[data-testid="subagent-session-model-mode-follow"]').getAttribute('aria-checked'), 'true', `${width}px 跟随主模型未选中`)
          assertMenuFits(measurement, width, `${width}px 跟随模式`)

          await page.locator('[data-testid="subagent-session-model-mode-custom"]').click()
          await page.locator('[data-testid="subagent-session-model-picker-back"]').waitFor({ state: 'visible', timeout: 10_000 })
          await page.waitForTimeout(100)
          measurement = await measureMenu(page)
          assert.ok(measurement.controls.some((control) => control.testid === 'subagent-session-model-model-option'), `${width}px 未展示可选模型`)
          assertMenuFits(measurement, width, `${width}px 模型列表`)

          await page.locator('[data-testid="subagent-session-model-model-option"]').first().click()
          await page.locator('[data-testid="subagent-session-model-change-mode"]').waitFor({ state: 'visible', timeout: 10_000 })
          await page.waitForTimeout(100)
          measurement = await measureMenu(page)
          assert.equal(measurement.mode, 'custom', `${width}px 选模型后应进入指定模型模式`)
          assertMenuFits(measurement, width, `${width}px 指定模型`)
          assert.equal(await page.locator('[data-testid="subagent-session-model-summary"]').count(), 1, `${width}px 缺少已选模型摘要`)
          assert.equal(await page.locator('[data-testid="subagent-session-model-save"]').isVisible(), true, `${width}px 保存按钮不可见`)

          const effortToggle = page.locator('[data-testid="subagent-session-model-effort-toggle"]')
          if (await effortToggle.isVisible()) {
            await effortToggle.click()
            await page.waitForTimeout(100)
            measurement = await measureMenu(page)
            const efforts = measurement.controls.filter((control) => control.testid === 'subagent-session-model-effort-option')
            assert.ok(efforts.length > 0, `${width}px 展开思考等级后没有选项`)
            assertMenuFits(measurement, width, `${width}px 思考等级展开`)
            await page.locator('[data-testid="subagent-session-model-effort-option"]').last().click()
            await page.waitForTimeout(100)
          } else {
            assert.equal(await page.locator('[data-testid="subagent-session-model-effort-unsupported"]').isVisible(), true, `${width}px 缺少思考等级控件或说明`)
          }

          await page.locator('[data-testid="subagent-session-model-change-mode"]').click()
          await page.locator('[data-testid="subagent-session-model-mode-global"]').waitFor({ state: 'visible', timeout: 10_000 })
          await page.locator('[data-testid="subagent-session-model-mode-global"]').click()
          await page.waitForTimeout(100)
          measurement = await measureMenu(page)
          assert.equal(measurement.mode, 'global', `${width}px 返回全局模式失败`)
          assert.equal(await page.locator('[data-testid="subagent-session-model-mode-global"]').getAttribute('aria-checked'), 'true', `${width}px 全局模式未选中`)
          assertMenuFits(measurement, width, `${width}px 返回全局模式`)
          const fixture = await page.evaluate(() => ({ saves: window.__offlineFixture.saves, calls: window.__offlineFixture.calls, reads: window.__offlineFixture.reads }))
          assert.equal(fixture.saves.length, 0, `${width}px 未点击保存却触发了保存 RPC`)
          assert.ok(fixture.reads > 0, `${width}px 未走本地模拟读取 RPC`)
          assert.deepEqual(session.pageErrors, [], `${width}px 页面运行错误`)
          assert.deepEqual(session.networkRequests, [], `${width}px 不应产生 HTTP 请求`)
        } finally {
          await session.context.close()
        }
      })
    }
  } finally {
    await browser.close()
  }
})
