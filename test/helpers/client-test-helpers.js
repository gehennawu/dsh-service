import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRenderer } from '../client-renderer.js'

// 旧默认布局夹具：只验证卡片交互机制的用例显式沿用旧布局，避免与默认组合耦合。
const LEGACY_OVERVIEW_LAYOUT = {
  order: ['status', 'version', 'runtime', 'errors', 'usage', 'usageTrend', 'storage', 'gitActivity', 'quota', 'actions'],
  enabled: { status: true, version: true, runtime: true, errors: true, usage: false, usageTrend: false, storage: false, gitActivity: false, quota: true, actions: true },
  spans: { status: 2, version: 2, runtime: 1, errors: 1, usage: 1, usageTrend: 1, storage: 1, gitActivity: 2, quota: 1, actions: 1 },
}

const legacyOverviewStorage = () => ({ 'dsh-service-overview-widgets': JSON.stringify(LEGACY_OVERVIEW_LAYOUT) })

// 与真实宿主 createRpcDispatcher 的 strict envelope 同形：{code:'internal', message, details:{}}。
// 客户端 rpcCall 会经 normalizeRpcResult 把 message 拍平成字符串再交给消费方。
const rpcError = (message) => ({ ok: false, error: { code: 'internal', message, details: {} } })

// 共享图表浮层现在由标题行 + 行节点构成；测试按可见文本/aria-label 断言。
const chartTooltipText = (node) => {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(chartTooltipText).filter((text) => text !== '').join('\n')
  if (typeof node === 'object') {
    const children = node.children !== undefined ? node.children : node.props?.children
    return Array.isArray(children)
      ? children.map(chartTooltipText).filter((text) => text !== '').join(' ')
      : chartTooltipText(children)
  }
  return ''
}

// 健康诊断是维护子页（信息架构修订）：先开「维护」再点「健康诊断」子标签；
// 子标签点击自带 30s 节流的自动诊断（与旧顶层标签入口同口径）。
async function openHealthPage(renderer) {
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('健康诊断').props.onClick()
  await renderer.flush()
}

// 特性设置门面的隔离测试入口：工厂在模块加载时即挂上 exports（与 apply 无关），
// 因此借一个一次性 renderer 取到它，再在自定义 ctx 上覆盖服务缺席与晚到两种形态。
// mountOnly: [] 不渲染任何槽——这里只验证门面本身，不牵动面板组件。
const facadeReact = { useState: (value) => [value, () => {}], useEffect: () => {} }

async function featureSettingsFactory() {
  const renderer = createRenderer(async () => ({ ok: true, value: {} }), { featureSettings: {}, mountOnly: [] })
  await renderer.load()
  const factory = renderer.moduleExports().featureSettings.create
  renderer.disposeFactory()
  return factory
}

async function openSettingsShortcuts(renderer) {
  renderer.findByTestId('service-tab-configuration').props.onClick()
  await renderer.flush()
  renderer.findByTestId('config-tab-navOrder').props.onClick()
  await renderer.flush()
  assert.ok(renderer.hasTest('settings-shortcuts'))
}

// ---- 运行环境检测与手动启动提示（v0.16）----

function stubPanelRpc(extra = {}) {
  return async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') {
      return { ok: true, value: Object.assign({ current: '0.1.0-rc.7', pluginVersion: '0.9.0', instanceId: 'old-instance' }, extra.version || {}) }
    }
    if (endpoint === 'check-update') return { ok: true, value: {
      dsh: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', tags: { latest: '0.1.0-rc.7', next: null }, upToDate: true, status: 'available', url: 'https://github.com/deepseek-ai/DeepSeek-Harness/releases' },
      plugin: { current: '0.9.0', latest: '0.10.0', tags: { latest: '0.10.0', next: null }, upToDate: false, status: 'available', url: 'https://github.com/gehennawu/dsh-service/releases' },
    } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {} } }
    if (endpoint === 'activity') return { ok: true, value: { hasActive: false, items: [] } }
    if (extra.endpoints && extra.endpoints[endpoint] !== undefined) return extra.endpoints[endpoint]()
    throw new Error(`unexpected endpoint ${endpoint}`)
  }
}

async function openQuotaCardConfig(renderer, provider) {
  renderer.findByTestId('quota-actions-' + provider).props.onClick()
  await renderer.flush()
  const config = renderer.findByTestId('quota-advanced-toggle-' + provider)
  assert.equal(nodeText(config), '配置')
  config.props.onClick()
  await renderer.flush()
  const close = deepFind(renderer, (node) => node.props?.['data-quota-config-close'] !== undefined)
  assert.equal(nodeText(close), '收起配置')
  return close
}

// ─── v0.22 技能管理 ──────────────────────────────────────────────────────────

function createSkillsRpcFixture() {
  const state = {
    entries: [
      { id: 'id-alpha', name: 'alpha', description: 'Alpha desc', usage: '', invocation: { model: true, user: true }, source: 'project-dsh', writable: true, shadowed: false, annotated: false },
      { id: 'id-beta', name: 'beta', description: 'Beta desc', usage: 'Use beta', invocation: { model: false, user: true }, source: 'user-agents', writable: true, shadowed: false, annotated: false },
      { id: 'id-gamma', name: 'gamma', description: 'Gamma desc', usage: '', invocation: { model: false, user: false }, source: 'bundled', writable: false, shadowed: false, annotated: true },
      { id: 'id-delta', name: 'delta', description: 'Delta desc', usage: '', invocation: { model: true, user: true }, source: 'user-agents', writable: true, shadowed: false, invalid: 'legacy-invocation-key:modelInvocable', annotated: false },
    ],
    toggles: [],
    fixes: [],
    applies: [],
    describes: [],
    batchPlans: [],
    batchRuns: [],
    adoptPlanned: false,
    listCalls: 0,
  }
  const clone = (entry) => JSON.parse(JSON.stringify(entry))
  const handler = async (channel, endpoint, payload = {}) => {
    if (endpoint === 'skills-list') {
      state.listCalls += 1
      return { ok: true, value: { roots: [], entries: state.entries.map(clone), llmAvailable: true } }
    }
    if (endpoint === 'skills-toggle') {
      state.toggles.push(payload)
      const entry = state.entries.find((candidate) => candidate.id === payload.id)
      entry.invocation[payload.field] = payload.enable
      return { ok: true, value: { entry: clone(entry) } }
    }
    if (endpoint === 'skills-fix-keys') {
      state.fixes.push(payload)
      const entry = state.entries.find((candidate) => candidate.id === payload.id)
      delete entry.invalid
      return { ok: true, value: { entry: clone(entry) } }
    }
    if (endpoint === 'skills-models') {
      return { ok: true, value: { models: [{ provider: 'p', providerName: 'Prov', id: 'm1', name: 'Model One' }, { provider: 'p', providerName: 'Prov', id: 'm2', name: 'Model Two' }], current: { provider: 'p', model: 'm2' } } }
    }
    if (endpoint === 'skills-describe') {
      state.describes.push(payload)
      return { ok: true, value: { draft: { description: 'AI 描述', usage: 'AI 用法' } } }
    }
    if (endpoint === 'skills-note-save') {
      state.applies.push(payload)
      const entry = state.entries.find((candidate) => candidate.id === payload.id)
      entry.note = { description: payload.patch.description, usage: payload.patch.usage, stale: false }
      entry.annotated = true
      return { ok: true, value: { entry: clone(entry) } }
    }
    if (endpoint === 'skills-describe-log') {
      // 宿主下发结构化 {at, code, params}；本地化由客户端词典渲染。
      return { ok: true, value: { logs: [
        { at: Date.now(), code: 'located', params: { name: 'alpha', chars: 128 } },
        { at: Date.now(), code: 'attempt', params: { n: 1, total: 3, route: 'p/m1' } },
        { at: Date.now(), code: 'parsed', params: {} },
      ] } }
    }
    if (endpoint === 'skills-note-clear') {
      const entry = state.entries.find((candidate) => candidate.id === payload.id)
      delete entry.note
      entry.annotated = false
      return { ok: true, value: { entry: clone(entry) } }
    }
    if (endpoint === 'skills-batch-plan') {
      state.batchPlans.push(payload)
      return { ok: true, value: { planId: 'plan-1', candidates: [{ id: 'id-beta', name: 'beta', source: 'user-agents' }], annotated: [{ id: 'id-alpha', name: 'alpha', source: 'project-dsh' }], skipped: [{ id: 'id-gamma', name: 'gamma', reason: 'missing-frontmatter' }], estBytes: 2048 } }
    }
    if (endpoint === 'skills-batch-run') {
      state.batchRuns.push(payload)
      return { ok: true, value: { started: true, total: 1 } }
    }
    if (endpoint === 'skills-batch-status') {
      if (state.adoptPlanned === true && state.batchRuns.length === 0) {
        return { ok: true, value: { phase: 'planned', total: 2, done: 0, failures: [], current: null, estBytes: 1024, logs: [] } }
      }
      if (state.batchRuns.length === 0) return { ok: true, value: { phase: 'idle', total: 0, done: 0, failures: [], current: null, estBytes: 0, logs: [] } }
      return { ok: true, value: { phase: 'done', total: 1, done: 1, failures: [], current: null, estBytes: 2048, logs: [{ at: Date.now(), name: 'beta', code: 'parsed', params: {} }] } }
    }
    if (endpoint === 'skills-batch-cancel') return { ok: true, value: { phase: 'cancelled' } }
    return null
  }
  return { state, handler }
}

function baseSkillRenderer(rpcFixture, options = {}) {
  return createRenderer(async (channel, endpoint, payload) => {
    const handled = rpcFixture.handler(channel, endpoint, payload)
    if (handled !== null) return handled
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: false, error: 'offline' }
    if (endpoint === 'permissions-plan') return { ok: false, error: 'disabled fixture' }
    if (endpoint === 'health') return { ok: true, value: { uptime: 0, rss: 0, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'activity') return { ok: true, value: { hasActive: false, items: [] } }
    if (endpoint === 'diagnostics') return { ok: true, value: { checks: [], status: 'ok' } }
    if (endpoint === 'quota') return { ok: true, value: { providers: [], serverTime: Date.now() } }
    if (endpoint === 'web') return { ok: true, value: { instanceId: 'new-instance' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, options)
}

// ── 会话管理（v0.35）───────────────────────────────────────────────

function sessionManagerRenderer(rpcCall, options = {}) {
  return createRenderer(rpcCall, { featureSettings: { sessionManager: true, ...(options.featureSettings || {}) }, ...options })
}

const SESSION_LIST_VALUE = {
  available: true,
  items: [
    { id: 'session-live', title: 'Live session', cwd: '/workspace', createdAt: 3000, live: true, persisted: true, archived: false, bytes: 2048 },
    { id: 'session-cold', title: 'Cold session', cwd: '/workspace/projects', createdAt: 2000, live: false, persisted: true, archived: false, bytes: 4096 },
    { id: 'session-archived', title: 'Archived one', cwd: '/workspace', createdAt: 1000, live: false, persisted: true, archived: true, bytes: 1024 },
  ],
  archivedIds: ['session-archived'],
  deleted: [{ id: 'session-gone', title: 'Gone session', cwd: '/tmp', deletedAt: 1500 }],
}

function createSessionRpcMock({ onCall, ...overrides } = {}) {
  const defaults = {
    version: () => ({ ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }),
    'check-update': () => ({ ok: false, error: 'offline' }),
    'permissions-plan': () => ({ ok: true, value: { supported: false } }),
    health: () => ({ ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }),
    activity: () => ({ ok: true, value: { hasActive: false, items: [] } }),
    diagnostics: () => ({ ok: true, value: { checks: [], status: 'ok' } }),
    quota: () => ({ ok: true, value: { providers: [], serverTime: Date.now() } }),
    web: () => ({ ok: true, value: { instanceId: 'new-instance' } }),
    'sessions-list': (payload) => {
      const scope = payload?.scope || 'all'
      if (scope === 'archived') return { ok: true, value: { available: true, items: SESSION_LIST_VALUE.items.filter((item) => item.archived), archivedIds: SESSION_LIST_VALUE.archivedIds, deleted: [] } }
      if (scope === 'deleted') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: SESSION_LIST_VALUE.deleted } }
      return { ok: true, value: SESSION_LIST_VALUE }
    },
    'sessions-bytes': (payload) => {
      const bytes = {}
      for (const id of payload?.ids || []) {
        const found = SESSION_LIST_VALUE.items.find((item) => item.id === id)
        bytes[id] = found ? found.bytes : null
      }
      return { ok: true, value: { bytes } }
    },
    'sessions-search': () => ({ ok: true, value: { available: true, query: '', scope: 'all', hits: [] } }),
    'sessions-clear-deleted': (payload) => {
      const ids = payload?.ids || []
      return { ok: true, value: { cleared: true, count: ids.length, ids } }
    },
    'sessions-archive-plan': (payload) => ({ ok: true, value: { planId: 'archive:' + payload.ids.join(','), expiresAt: Date.now() + 300000, sessions: payload.ids.map(id => ({ id, cwd: '/workspace', worktree: 'unknown' })) } }),
    'sessions-archive': (payload) => ({ ok: true, value: { results: payload.planId.replace('archive:', '').split(',').map(id => ({ id, archived: true, cleanup: { status: 'unknown' } })) } }),
    'sessions-archive-status': (payload) => ({ ok: true, value: { items: payload.ids.map(id => ({ id, archived: true, cleanup: { status: 'removed', revision: 1 } })) } }),
    'sessions-unarchive': (payload) => ({ ok: true, value: { archived: false, id: payload.id, archivedSessionIds: [] } }),
  }
  return async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    onCall?.(endpoint, payload)
    const handler = overrides[endpoint] ?? defaults[endpoint]
    if (handler !== undefined) return typeof handler === 'function' ? handler(payload, endpoint) : handler
    throw new Error(`unexpected endpoint ${endpoint}`)
  }
}

// 会话行动作全部直出为图标（查看 / 下载 / 归档或恢复 / 删除或清除），不再有「更多」菜单。
async function clickSessionRowAction(renderer, id, action) {
  const item = renderer.findByTestId('sessions-row-' + action + '-' + id)
  const result = item.props.onClick({ stopPropagation() {} })
  if (result !== null && result !== undefined && typeof result.then === 'function') await result
  return item
}

const testSettingsNavRpc = async (channel, endpoint) => {
  if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
  if (endpoint === 'check-update') return { ok: false, error: 'offline' }
  if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
  if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
  if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
  if (endpoint === 'usage' || endpoint === 'usage-refresh') return { ok: true, value: { updatedAt: Date.now(), indexedSessions: 0, totals: {}, projects: [], days: {} } }
  return { ok: true, value: {} }
}

// ─────────────────────────────────────────────────────────────────────────────
// v1.11 模型配置（src/client/model-config.js，models3 端点）：渠道纵向折叠手风琴、
// 内置目录优先分组、单模型编辑面板、智能填充（一键填入 + 一次确认）与保存冲突。
// 锁的是**当前已批准的界面行为**：不再有可单独采纳/拒绝的建议、参考来源绑定或
// 只读依据卡片；删除走简化确认弹窗（含引用阻塞）；启停直接提交不等二次确认。
// 与宿主端 test/model-config.test.js 互补——那边锁协议与事务，这边锁渲染与交互。
// ─────────────────────────────────────────────────────────────────────────────

const MODELS3_SCHEMA = {
  modelFields: ['name', 'contextWindow', 'maxTokens', 'input', 'reasoningEfforts', 'compat'],
  routeFields: ['displayName', 'api', 'baseURL', 'apiKeyEnv', 'defaultContextWindow', 'defaultMaxTokens', 'defaultInput', 'compat', 'headers', 'reasoning', 'thinkingBudgets', 'cacheRetention', 'transport', 'timeoutMs', 'retryPolicy'],
  levels: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  protocols: ['openai-completions', 'openai-responses', 'anthropic-messages'],
  compatGates: {
    'openai-completions': ['supportsStore', 'supportsReasoningEffort', 'maxTokensField'],
    'openai-responses': ['supportsMaxOutputTokens'],
    'anthropic-messages': ['supportsTemperature'],
  },
  compatEnums: { maxTokensField: ['max_completion_tokens', 'max_tokens'] },
  routeEnums: { api: ['openai-completions', 'openai-responses', 'anthropic-messages'], reasoning: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], cacheRetention: ['none', 'short', 'long'], transport: ['sse', 'websocket', 'websocket-cached', 'auto'] },
}

const MODELS3_SNAPSHOT = {
  // 服务端顺序刻意把自定义渠道排在前面：客户端必须按「内置目录优先」重新分组。
  routes: [
    { route: 'cpa', displayName: 'CPA Relay', source: 'custom', configured: true, modelCount: 2, runtimeLoaded: true, lastValidation: { ok: true, at: 1 } },
    { route: 'builtin-gw', displayName: 'Builtin Gateway', source: 'builtin', configured: false, modelCount: 1, runtimeLoaded: false, lastValidation: null },
  ],
  templates: [
    { id: 'tmpl-ai', name: 'Template AI', api: 'openai-completions', baseURL: 'https://api.template.ai/v1', models: [{ id: 't1', name: 'T1' }, { id: 't2', name: 'T2' }] },
  ],
  removedRoutes: [],
}

const MODELS3_OPEN_CPA = {
  route: 'cpa',
  profile: {
    displayName: 'CPA Relay',
    api: 'openai-completions',
    baseURL: 'https://gw.example.com/v1',
    apiKeyEnv: 'CPA_API_KEY',
    defaultContextWindow: 200000,
    headers: { 'X-Trace': 'public' },
    models: [
      { id: 'm1', name: 'One', contextWindow: 131072, maxTokens: 8192, input: ['text'], reasoningEfforts: { high: 'high' } },
      { id: 'm2' },
    ],
  },
  inherited: {},
  explicit: {},
  effective: { displayName: 'CPA Relay', api: 'openai-completions', baseURL: 'https://gw.example.com/v1', models: [{ id: 'm1', name: 'One' }] },
  schema: MODELS3_SCHEMA,
  sessionId: 's-cpa',
  readOnly: false,
  inheritedRoute: false,
  fingerprint: 'fp1',
}

const MODELS3_OPEN_BUILTIN = {
  route: 'builtin-gw',
  profile: { displayName: 'Builtin Gateway', api: 'openai-completions', baseURL: 'https://builtin.example/v1', models: [{ id: 'b1', name: 'Builtin One' }] },
  inherited: {},
  explicit: {},
  effective: { displayName: 'Builtin Gateway' },
  catalogModels: [{ id: 'b1', api: 'openai-completions', name: 'Builtin One' }],
  schema: MODELS3_SCHEMA,
  sessionId: 's-builtin-gw',
  readOnly: false,
  inheritedRoute: false,
  fingerprint: 'fp-builtin',
}

const MODELS3_OPEN_RELAY2 = {
  route: 'relay2',
  profile: { displayName: 'Relay Two', api: 'openai-completions', baseURL: 'https://relay2.example/v1', models: [{ id: 'one' }, { id: 'two' }] },
  inherited: {},
  explicit: {},
  effective: { displayName: 'Relay Two' },
  schema: MODELS3_SCHEMA,
  sessionId: 's-relay2',
  readOnly: false,
  inheritedRoute: false,
  fingerprint: 'fp2',
}

// models3 DTO 替身：默认端点与宿主同名同形；用例只在需要时覆盖个别端点。
function models3Fixture(overrides = {}) {
  const calls = []
  const base = async (channel, endpoint, payload = {}) => {
    assert.equal(channel, '/dsh-service')
    if (Object.hasOwn(overrides, endpoint)) {
      const override = overrides[endpoint]
      return typeof override === 'function' ? override(payload) : override
    }
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'i' } }
    if (endpoint === 'check-update') return { ok: false, error: 'offline' }
    if (endpoint === 'health') return { ok: true, value: { uptime: 0, rss: 0, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'permissions-plan') return { ok: false, error: 'disabled fixture' }
    if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
    if (endpoint === 'quota') return { ok: true, value: { providers: [], serverTime: 0 } }
    if (endpoint === 'diagnostics') return { ok: true, value: { checks: [], status: 'ok' } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'activity') return { ok: true, value: { hasActive: false, items: [] } }
    if (endpoint === 'subagent-route') return { ok: true, value: { available: true, mode: 'inherit', models: [] } }
    if (endpoint === 'models3-snapshot') return { ok: true, value: MODELS3_SNAPSHOT }
    if (endpoint === 'models3-open') return { ok: true, value: payload.route === 'builtin-gw' ? MODELS3_OPEN_BUILTIN : payload.route === 'relay2' ? MODELS3_OPEN_RELAY2 : MODELS3_OPEN_CPA }
    if (endpoint === 'models3-fill') return { ok: true, value: { mode: 'on', groups: [], sources: [], readonly: [] } }
    return { ok: true, value: {} }
  }
  const rpc = async (channel, endpoint, payload = {}) => {
    calls.push({ endpoint, payload })
    return base(channel, endpoint, payload)
  }
  return { calls, rpc }
}

const models3Calls = (calls, endpoint) => calls.filter((call) => call.endpoint === endpoint)

const settle = async (renderer, times = 2) => { for (let index = 0; index < times; index += 1) await renderer.flush() }

const openModelsPage = async (renderer) => { renderer.findButton('模型配置').props.onClick(); await settle(renderer) }

const openModelsRoute = async (renderer, route) => { await openModelsPage(renderer); renderer.findByTestId('model-route-open-' + route).props.onClick(); await settle(renderer) }

const openModelsModel = async (renderer, id) => { renderer.findByTestId('model-open-' + id).props.onClick(); await settle(renderer) }

const nodeText = (node) => {
  if (Array.isArray(node)) return node.map(nodeText).join('')
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node !== 'object') return String(node)
  return (node.children || []).map(nodeText).join('')
}

const byAria = (renderer, label) => {
  const hit = renderer.findNode((node) => node.props?.['aria-label'] === label)
  assert.ok(hit, `aria-label ${JSON.stringify(label)} was not rendered`)
  return hit.node
}

// 最大输出 token 的说明收在带圈问号 tooltip 里：模拟悬停/聚焦后再读内容。
const openMaxTokensHelp = (renderer) => renderer.findByTestId('model-maxTokens-help').props.onMouseEnter({ currentTarget: { getBoundingClientRect: () => ({ left: 10, bottom: 20 }) } })

const labelCheckbox = (renderer, includes) => {
  const hit = renderer.findNode((node) => node.type === 'label' && nodeText(node).includes(includes))
  assert.ok(hit, `label containing ${JSON.stringify(includes)} was not rendered`)
  let box
  const walk = (node) => {
    if (box !== undefined || node === null || node === undefined || typeof node !== 'object') return
    if (node.props?.type === 'checkbox') { box = node; return }
    for (const child of node.children || []) walk(child)
  }
  walk(hit.node)
  assert.ok(box, `no checkbox inside the label containing ${JSON.stringify(includes)}`)
  return box
}

// 冲突对照里的「此字段使用最新值」按钮：每字段一行，按钮无 testid，故按行内 <b>field</b> 定位。
const latestRowButton = (renderer, field) => {
  const hit = renderer.findNode((node) => {
    if (node.type !== 'div' || !Array.isArray(node.children)) return false
    const bold = node.children.find((child) => child !== null && typeof child === 'object' && child.type === 'b')
    return bold !== undefined && nodeText(bold) === field && nodeText(node).includes('最新配置') && nodeText(node).includes('我的草稿')
  })
  assert.ok(hit, `latest/draft comparison row for ${JSON.stringify(field)} was not rendered`)
  let button
  const walk = (node) => {
    if (button !== undefined || node === null || node === undefined || typeof node !== 'object') return
    if (node.type === 'button' && nodeText(node).includes('此字段使用最新值')) { button = node; return }
    for (const child of node.children || []) walk(child)
  }
  walk(hit.node)
  assert.ok(button, `use-latest button for ${JSON.stringify(field)} was not rendered`)
  return button
}

const subtreeHas = (node, testId) => {
  let found = false
  const walk = (current) => {
    if (found || current === null || current === undefined || typeof current !== 'object') return
    if (Array.isArray(current)) { for (const child of current) walk(child); return }
    if (current.props?.['data-testid'] === testId) { found = true; return }
    for (const child of current.children || []) walk(child)
  }
  walk(node)
  return found
}

// 官方 Modal 在客户端测试替身里没有提供（ui-primitives 只替身 Markdown 组件），
// 弹窗标题/footer 常作为 props 承载，真实外壳会把它挂进 portal，替身只遍历 children。
// 因此对弹窗控件补一个会下钻 props 的查找器；普通渲染树仍走 findByTestId/byAria。
const deepFind = (renderer, predicate) => {
  let match
  const walk = (node) => {
    if (match !== undefined || node === null || node === undefined || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    if (predicate(node)) { match = node; return }
    for (const child of node.children || []) walk(child)
    for (const value of Object.values(node.props || {})) if (value !== null && typeof value === 'object') walk(value)
  }
  for (const tree of renderer.roots()) walk(tree)
  assert.ok(match, 'the requested modal control was not rendered')
  return match
}

const deepFindId = (renderer, id) => deepFind(renderer, (node) => node.props?.['data-testid'] === id || node.props?.id === id)

const deepFindAria = (renderer, label) => deepFind(renderer, (node) => node.props?.['aria-label'] === label)

// 弹窗子树在替身里以未求值的元素挂在 props 上：文本断言同样要下钻 props。
const deepText = (renderer) => {
  const parts = []
  const walk = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    if (typeof node !== 'object') { parts.push(String(node)); return }
    for (const child of node.children || []) walk(child)
    for (const value of Object.values(node.props || {})) if (value !== null && typeof value === 'object') walk(value)
  }
  for (const tree of renderer.roots()) walk(tree)
  return parts.join('')
}

const deepLabelCheckbox = (renderer, includes) => {
  const label = deepFind(renderer, (node) => node.type === 'label' && nodeText(node).includes(includes))
  let box
  const walk = (node) => {
    if (box !== undefined || node === null || node === undefined || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    if (node.props?.type === 'checkbox') { box = node; return }
    for (const child of node.children || []) walk(child)
  }
  walk(label)
  assert.ok(box, `no checkbox inside the modal label containing ${JSON.stringify(includes)}`)
  return box
}

// 弹窗按钮在替身里是未求值的 Button 函数元素（type 是函数，文本在 children）。
const deepButton = (renderer, label) => deepFind(renderer, (node) => (node.type === 'button' || typeof node.type === 'function') && typeof node.props?.onClick === 'function' && nodeText(node) === label)

const idNode = (renderer, id) => renderer.findNode((node) => node.props?.id === id)?.node

async function openSessionManagerList(renderer) {
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
}

// ── P1 侧栏主面板（sidebarPanel）────────────────────────────────────────────
//
// 规格：docs/planning/main-panel.md「P1」。三道门全过才成对注册 main 与
// sidebar.panellist：功能开关（默认关）、layout 服务在位、sidebar.panellist 槽已声明。
// realisticInjection 让 harness 的 slots.inject / ctx.inject 按真实 cordis 语义
// 「未就绪即不回调」，配合 declareSlot / provideService 验证晚到与缺席两条路径。

/** 官方 layout 服务替身：面板选中态与 selectPanel 调用都留痕。 */
function mainPanelLayout() {
  const calls = []
  const state = { activePanelId: null }
  return {
    calls,
    state,
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId: state.activePanelId }) },
      selectPanel(panelId) {
        calls.push(panelId)
        state.activePanelId = panelId
      },
    },
  }
}

const MAIN_PANEL_SLOT_SPEC = { kind: 'list', scope: 'root' }

/** 主面板渲染所需的最小只读端点集合（ServicePanel 概览挂载即拉取）。 */
async function mainPanelRpc(_channel, endpoint) {
  if (endpoint === 'version') return { ok: true, value: { current: '0.2.3-alpha.2', pluginVersion: '2.1.8', instanceId: 'fixture' } }
  if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.2.3-alpha.2', latest: '0.2.3-alpha.2', upToDate: true }, plugin: { current: '2.1.8', latest: '2.1.8', upToDate: true } } }
  if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 1, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
  if (endpoint === 'usage') return { ok: true, value: { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } } }
  if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
  if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
  if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: 0, checks: [] } }
  return { ok: false, error: 'fixture' }
}

function assertPlainModelName(renderer, id) {
  const row = renderer.findByTestId('usage-model-row-' + id)
  const name = row.children[0].children[0].children.find(child => child?.type === 'span' && child.children.includes(id))
  assert.ok(name, id)
  assert.equal(name.props.title, undefined)
  assert.doesNotMatch(name.props.className || '', /dshsvc-number-hint/)
}

export {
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
}
