import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import { gzipSync, zstdCompress, zstdDecompressSync, constants as zlibConstants } from 'node:zlib'
import { promisify } from 'node:util'
import test from 'node:test'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import fsPromises from 'node:fs/promises'

import pluginDefault from '../index.js'
import { createHostContext } from './host-context-fixture.js'
import { createQuotaAdapterCatalog } from '../quota-adapters.js'
import { collectPlatformNotices, normalizeProfileMapping, restoreFailureCode } from '../backup-integrity.js'
import {
  apply, appendVaryToken, buildSubagentDispatchRecord,
  createDshHomeBytesCounter, createHealthRuntime, DEFAULT_FEATURE_SETTINGS, detectRuntimeEnv,
  ensureMobileResponseCompression, installMobileResponseCompression, isCompressibleJsonType,
  lastSubagentTurn, listSubagentDispatches, listSubagentModels, loadUnifiedConfig, name,
  parseSubagentRouteText, pickCompressionEncoding, publicSubagentReasoning, pushSubagentDispatchRecord,
  quotaProviderUnusable, usageSessionFailure, resolveSubagentInjection, pickSubagentCandidate,
  subagentRouteOrderedCandidates, noteSubagentRouteFailure, subagentRouteFailureViews,
  SUBAGENT_ROUTE_FAILURE_TTL_MS, SUBAGENT_ROUTE_FAILURE_MAX, runtimeEnvCheck, updateUnifiedConfigSection,
} from '../index.js'
import {
  buildCliproxyAccountPlan, cliproxyFetchGuard, cliproxyPinHostFromBaseURL, cliproxyProjectFor,
  createQuotaThrottle, fetchCliproxyUsage, fetchProviderUsage, fetchStepFunStepPlanUsage,
  fetchXiaomiTokenPlanUsage, inferQuotaKind, isResetCardExpired, normalizeAntigravityModels,
  normalizeAntigravityQuotaSummary, normalizeCodexRateLimit, normalizeCommandCodeQuota,
  normalizeDeepseekBalance, normalizeGeminiBuckets, normalizeKimiBalance, normalizeOpenRouterCredits,
  normalizeOpencodeUsage, normalizeSiliconFlowInfo, normalizeStepfunBalance,
  normalizeStepFunStepPlanUsage, normalizeXiaomiTokenPlanUsage, normalizeZaiCodingUsage,
  parseQuotaConfigText, pruneExpiredResetCards, quotaCredentialConfigured, quotaCredentialHintNames,
  quotaEndpointFor, quotaErrorCode, quotaQuerySuperseded, readLlmProviders,
  readLlmProvidersFromDescribe, resetCardExpiryMs, safeCliproxyOrigin, stepfunWebIdFromToken,
  unwrapCliproxyApiCallEnvelope, unwrapXiaomiConsoleEnvelope,
} from '../quota-routes.js'
import { evaluateSkillFile, extractSkillDraftJson } from '../skill-routes.js'
import {
  assistantMessageCarriesOnlyToolCalls, sessionEventCollapseKind, sessionEventText, titleRevisionKey,
} from '../session-routes.js'
import {
  pluginConfig,
  requireCjs,
  pluginVersion,
  installedDshVersion,
  tarOctal,
  tarString,
  tarArchive,
  validBackupArchive,
  backupArchiveWithProfilePatch,
  backupArchiveWithMeta,
  backupArchiveWithMetadata,
  localSubprocess,
  createHost,
  runGitActivityFixtureGit,
  initGitActivityRepo,
  commitGitActivityFixture,
  makeHome,
  OPENCODE_FIXTURE,
  quotaSettings,
  quotaHostOverrides,
  stubQuotaUpstream,
  settleQuotaHostWork,
  QUOTA_PROVIDERS,
  waitFor,
  grantQuota,
  unsetQuotaCredential,
} from './helpers/host-test-helpers.js'

/** 最小 subagents 注册表替身：记录两次入口的入参，可回读原始方法身份；可选在创建时同步派发 agent/created。 */
function fakeSubagents(emitCreated) {
  const calls = []
  const createdAgents = []
  const registry = {
    start(name, request) {
      calls.push({ entry: 'start', name, request })
      const agent = { id: 'agent-' + (calls.length + 1), options: request?.agentOptions || {}, session: {} }
      createdAgents.push(agent)
      emitCreated?.(agent)
      return Promise.resolve({ id: 'run-1' })
    },
    startContinuable(spec) {
      calls.push({ entry: 'startContinuable', name: spec.provider, request: spec.request })
      const agent = { id: 'agent-' + (calls.length + 1), options: spec.request?.agentOptions || {}, session: {} }
      createdAgents.push(agent)
      emitCreated?.(agent)
      return Promise.resolve({ childId: 'child-1' })
    },
  }
  return { registry, calls, createdAgents }
}

/** 最小 llm 服务替身：listProviders/listModels 提供白名单目录，stream 仅在位性检查用；可选 resolveModelInfo 供 reasoning metadata。 */
function fakeLlm(providers) {
  const modelInfo = new Map()
  return {
    listProviders: () => providers.map(([id, name]) => ({ id, name })),
    listModels: async (provider) => (providers.find(([id]) => id === provider)?.[2] ?? []).map((modelId) => ({ id: modelId, name: modelId })),
    stream: async function* () {},
    resolveModelInfo: async (provider, model) => {
      const info = modelInfo.get(provider + '\u0000' + model)
      return info === undefined ? { provider, id: model, name: model } : info
    },
    setModelInfo(provider, model, info) {
      modelInfo.set(provider + '\u0000' + model, info)
    },
  }
}

test('subagent session routes isolate live roots, survive restart and keep explicit requests authoritative', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-session-route-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const llm = fakeLlm([['p', 'Provider', ['one', 'two', 'backup']]])
  llm.setModelInfo('p', 'two', { provider: 'p', id: 'two', reasoning: { efforts: [{ id: 'high', name: 'High' }] } })
  const agents = new Map(['a', 'b', 'child'].map(id => [id, {
    session: { id, header: { origin: id === 'child' ? 'subagent' : 'user' } },
    model: { current: () => ({ provider: 'p', model: 'one' }) },
  }]))
  let official
  const subagentModelSelection = { defaultRoute: () => official }
  const start = () => {
    const subagents = { async startActivation(spec) { return spec } }
    const host = createHost({ featureSettings: {}, services: { agents, llm, subagents, subagentModelSelection }, env: { DSH_HOME: home } })
    const read = (sessionId, catalog) => host.handler('subagent-session-route', { sessionId, catalog })
    const save = (sessionId, config) => host.handler('subagent-session-route-save', { sessionId, ...config })
    const dispatch = async (id, agentOptions) => (await subagents.startActivation({ provider: 'spawn', parent: agents.get(id), agentOptions })).agentOptions
    return { host, read, save, dispatch }
  }
  const first = start()
  assert.deepEqual((await first.read('a')).value.effective, { provider: 'p', model: 'one', source: 'parent' })
  const custom = { mode: 'custom', provider: 'p', model: 'two', reasoningEffort: 'high' }
  assert.equal((await first.read('a')).value.mode, 'global')
  assert.equal((await first.read('a', true)).value.models.length, 3)
  for (const id of ['', 'missing', 'child', '__proto__']) assert.equal((await first.save(id, custom)).error, 'invalid-session')
  assert.equal((await first.save('a', { ...custom, model: 'unknown' })).error, 'invalid-model-route')
  assert.equal((await first.save('a', { ...custom, reasoningEffort: 'other' })).error, 'invalid-reasoning-effort')
  const results = await Promise.all([first.save('a', custom), first.save('b', { mode: 'follow' })])
  assert.deepEqual(results.map(r => r.value.effective.model), ['two', 'one'])
  official = { provider: 'host', model: 'family/forced' }
  assert.deepEqual((await first.read('a')).value.effective, { ...official, source: 'official' })
  official = undefined
  assert.equal((await first.host.handler('subagent-route', {})).value.mode, 'inherit')
  assert.deepEqual(await first.dispatch('a'), { provider: 'p', model: 'two', reasoningEffort: 'high' })
  assert.equal((await first.dispatch('b')).model, 'one')
  assert.equal(await first.dispatch('child'), undefined)
  const explicit = { provider: 'other', model: 'forced' }
  assert.deepEqual(await first.dispatch('a', explicit), explicit)
  assert.deepEqual(await first.dispatch('a', { model: 'half' }), { model: 'half' })
  first.host.dispose()
  const second = start()
  t.after(() => second.host.dispose())
  assert.equal((await second.dispatch('a')).reasoningEffort, 'high')
  assert.equal((await second.read('b')).value.mode, 'follow')
  assert.equal((await second.host.handler('subagent-route-save', { mode: 'custom', provider: 'p', model: 'backup', fallbacks: [{provider: 'p', model: 'two'}] })).ok, true)
  agents.get('b').model.current = () => ({ provider: 'removed', model: 'offline' })
  assert.equal((await second.dispatch('b')).model, 'two')
  assert.equal((await second.read('b')).value.effective.model, 'two')
  await second.save('a', { mode: 'global' })
  assert.equal((await second.dispatch('a')).model, 'backup')
  assert.deepEqual((await second.read('a')).value.effective, { provider: 'p', model: 'backup', source: 'global' })
  assert.equal((await second.save('b', custom)).ok, true)
  await second.host.updateFeatureSettings({ subagentRoute: false })
  assert.equal(await second.dispatch('b'), undefined)
  assert.equal((await second.save('b', custom)).ok, false)
  const routeFile = join(home, 'dsh-service-subagent-sessions.json')
  const stored = JSON.parse(await readFile(routeFile, 'utf8'))
  assert.deepEqual(stored.sessions.find(item => item.sessionId === 'b'), { sessionId: 'b', ...custom })
  await second.host.updateFeatureSettings({ subagentRoute: true })
  assert.deepEqual(await second.dispatch('b'), { provider: 'p', model: 'two', reasoningEffort: 'high' })
})

test('subagent session routes discard invalid persisted ids before rewriting', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-session-route-invalid-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const file = join(home, 'dsh-service-subagent-sessions.json')
  await writeFile(file, JSON.stringify({ version: 1, sessions: [
    { sessionId: 'bad\nid', mode: 'follow' },
    { sessionId: ' padded', mode: 'follow' },
    { sessionId: 7, mode: 'follow' },
    { sessionId: 'valid', mode: 'follow' },
  ] }))
  const llm = fakeLlm([['p', 'Provider', ['one']]])
  const agents = new Map(['valid', 'new'].map(id => [id, {
    session: { id, header: { origin: 'user' } },
    model: { current: () => ({ provider: 'p', model: 'one' }) },
  }]))
  const host = createHost({ featureSettings: {}, services: { agents, llm, subagentModelSelection: { defaultRoute: () => undefined } }, env: { DSH_HOME: home } })
  t.after(() => host.dispose())
  assert.equal((await host.handler('subagent-session-route', { sessionId: 'valid' })).value.mode, 'follow')
  const saved = await host.handler('subagent-session-route-save', { sessionId: 'new', mode: 'follow' })
  assert.equal(saved.ok, true)
  const stored = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(stored.sessions.map(item => item.sessionId), ['valid', 'new'])
})

test('subagent session routes cap new overrides at the limit without blocking updates or global reset', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-session-route-limit-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const file = join(home, 'dsh-service-subagent-sessions.json')
  const sessions = Array.from({ length: 4096 }, (_, index) => ({ sessionId: `session-${index}`, mode: 'follow' }))
  await writeFile(file, JSON.stringify({ version: 1, sessions }))
  const llm = fakeLlm([['p', 'Provider', ['one']]])
  const agents = new Map(['session-0', 'session-4095', 'new'].map(id => [id, {
    session: { id, header: { origin: 'user' } },
    model: { current: () => ({ provider: 'p', model: 'one' }) },
  }]))
  const host = createHost({ featureSettings: {}, services: { agents, llm, subagentModelSelection: { defaultRoute: () => undefined } }, env: { DSH_HOME: home } })
  t.after(() => host.dispose())
  const save = (sessionId, config) => host.handler('subagent-session-route-save', { sessionId, ...config })
  assert.equal((await save('new', { mode: 'follow' })).error, 'session-route-full')
  assert.equal((await save('session-0', { mode: 'follow' })).ok, true)
  assert.equal((await save('session-4095', { mode: 'global' })).ok, true)
  assert.equal((await save('new', { mode: 'follow' })).ok, true)
  const stored = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(stored.sessions.length, 4096)
  assert.equal(stored.sessions.some(item => item.sessionId === 'session-4095'), false)
  assert.equal(stored.sessions.some(item => item.sessionId === 'new'), true)
})

test('parseSubagentRouteText：损坏/版本不符/未知模式/custom 缺字段回退 inherit，合法输入截断保留', () => {
  const empty = { version: 1, mode: 'inherit' }
  assert.deepEqual(parseSubagentRouteText('{oops'), empty)
  assert.deepEqual(parseSubagentRouteText('null'), empty)
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 2, mode: 'custom', provider: 'a', model: 'b' })), empty)
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'pin' })), empty)
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom' })), empty)
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: 'p', model: '' })), empty)
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'follow' })), { version: 1, mode: 'follow' })
  const custom = parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: '  p  ', model: ' m ' }))
  assert.deepEqual(custom, { version: 1, mode: 'custom', provider: 'p', model: 'm' })
})

test('resolveSubagentInjection：显式路由永远赢、follow 读父会话 header、custom 校验可路由、inherit 不注入', () => {
  const explicit = { agentOptions: { provider: 'cpa' } }
  assert.equal(resolveSubagentInjection(explicit, { mode: 'custom', provider: 'x', model: 'y' }, { isRoutable: () => true }), undefined)
  assert.equal(resolveSubagentInjection({ agentOptions: { model: 'm1' } }, { mode: 'custom', provider: 'x', model: 'y' }, { isRoutable: () => true }), undefined)
  // follow：父会话最近一次请求路由被注入。
  const parent = { session: { requestHeader: () => ({ config: { provider: 'openrouter', model: 'ox-alpha' } }) } }
  assert.deepEqual(resolveSubagentInjection({ parent }, { mode: 'follow' }, { readParentHeader: (p) => p?.session?.requestHeader?.()?.config }), { provider: 'openrouter', model: 'ox-alpha' })
  // follow：空白会话无 header / header 缺字段 → 回落继承。
  assert.equal(resolveSubagentInjection({ parent: { session: { requestHeader: () => undefined } } }, { mode: 'follow' }, { readParentHeader: (p) => p?.session?.requestHeader?.()?.config }), undefined)
  assert.equal(resolveSubagentInjection({ parent: { session: { requestHeader: () => ({ config: { provider: 'p' } }) } } }, { mode: 'follow' }, { readParentHeader: (p) => p?.session?.requestHeader?.()?.config }), undefined)
  // follow：读取抛错不炸派生。
  assert.equal(resolveSubagentInjection({ parent: {} }, { mode: 'follow' }, { readParentHeader: () => { throw new Error('boom') } }), undefined)
  // custom：可路由才注入。
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash' }, { isRoutable: () => true }), { provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  assert.equal(resolveSubagentInjection({}, { mode: 'custom', provider: 'gone', model: 'm' }, { isRoutable: () => false }), undefined)
  // inherit / 未配置：一律不注入。
  assert.equal(resolveSubagentInjection({}, { mode: 'inherit' }, {}), undefined)
  assert.equal(resolveSubagentInjection({}, null, {}), undefined)
})

test('subagent-route 派发打分：额度健康优先于配置顺序，最近失败的路由被跳过，全失败仍按优先级兜底', () => {
  const config = { mode: 'custom', provider: 'a', model: 'm1', fallbacks: [{ provider: 'b', model: 'm2' }, { provider: 'c', model: 'm3' }] }
  // 额度健康 true 的候选排在 unknown 之前（b 虽在配置里靠后）。
  assert.deepEqual(
    resolveSubagentInjection({}, config, { isRoutable: () => true, isQuotaHealthy: (provider) => (provider === 'b' ? true : undefined) }),
    { provider: 'b', model: 'm2' },
  )
  // 主路由最近失败 → 跳过，选下一条。
  const failed = new Set(['a\u0000m1'])
  assert.deepEqual(
    resolveSubagentInjection({}, config, { isRoutable: () => true, isRecentlyFailed: (provider, model) => failed.has(provider + '\u0000' + model) }),
    { provider: 'b', model: 'm2' },
  )
  // 全部都在失败短名单里 → 不让派生失败，仍按优先级选第一条。
  assert.deepEqual(
    resolveSubagentInjection({}, config, { isRoutable: () => true, isRecentlyFailed: () => true }),
    { provider: 'a', model: 'm1' },
  )
  // 显式路由永远不参与打分。
  assert.equal(resolveSubagentInjection({ agentOptions: { provider: 'x', model: 'y' } }, config, { isRoutable: () => true }), undefined)
})

test('subagent-route 失败短名单：TTL 到期淘汰、重复失败刷新时间、容量有界', () => {
  const map = new Map()
  noteSubagentRouteFailure(map, 'p', 'm', { code: 'RATE_LIMIT' }, 0)
  assert.equal(subagentRouteFailureViews(map, 0).length, 1)
  assert.equal(subagentRouteFailureViews(map, 0)[0].remainingMs, SUBAGENT_ROUTE_FAILURE_TTL_MS)
  // 距 TTL 差 1ms 仍有效，到点即淘汰。
  assert.equal(subagentRouteFailureViews(map, SUBAGENT_ROUTE_FAILURE_TTL_MS - 1).length, 1)
  assert.equal(subagentRouteFailureViews(map, SUBAGENT_ROUTE_FAILURE_TTL_MS).length, 0)
  // 重复失败刷新 at（同一 key 不重复计数）。
  noteSubagentRouteFailure(map, 'p', 'm', { code: 'SERVER' }, 0)
  noteSubagentRouteFailure(map, 'p', 'm', { code: 'RATE_LIMIT', status: 429 }, 1000)
  assert.equal(subagentRouteFailureViews(map, 1000).length, 1)
  assert.equal(subagentRouteFailureViews(map, 1000)[0].code, 'RATE_LIMIT')
  assert.equal(subagentRouteFailureViews(map, 1000 + SUBAGENT_ROUTE_FAILURE_TTL_MS - 1).length, 1)
  assert.equal(subagentRouteFailureViews(map, 1000 + SUBAGENT_ROUTE_FAILURE_TTL_MS).length, 0)
  // 容量上限：超出后淘汰最旧条目。
  const capped = new Map()
  for (let index = 0; index < SUBAGENT_ROUTE_FAILURE_MAX + 8; index += 1) {
    noteSubagentRouteFailure(capped, 'p' + index, 'm', { code: 'SERVER' }, index)
  }
  assert.equal(capped.size, SUBAGENT_ROUTE_FAILURE_MAX)
})

test('subagent-route seam：包装 start/startContinuable 注入未显式路由的派生，disposer 还原原方法', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-seam-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash', 'deepseek-v4-pro']], ['cpa', 'CPA', ['gpt-5.6-sol']]])
  const { registry, calls } = fakeSubagents()
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })

  // 默认 inherit：零干预。
  await registry.start('spawn', { label: 'a', parent: { session: { requestHeader: () => ({ config: { provider: 'cpa', model: 'gpt-5.6-sol' } }) } } })
  assert.equal(calls[0].request.agentOptions, undefined)

  // follow：注入父会话最近一次请求的路由。
  await host.handler('subagent-route-save', { mode: 'follow' })
  await registry.startContinuable({ provider: 'spawn', label: 'b', request: { label: 'b', parent: { session: { requestHeader: () => ({ config: { provider: 'cpa', model: 'gpt-5.6-sol' } }) } } } })
  assert.deepEqual(calls[1].request.agentOptions, { provider: 'cpa', model: 'gpt-5.6-sol' })
  // follow：显式路由派生不干预。
  await registry.start('spawn', { label: 'c', parent: {}, agentOptions: { provider: 'cpa', model: 'gpt-5.6-sol' } })
  assert.deepEqual(calls[2].request.agentOptions, { provider: 'cpa', model: 'gpt-5.6-sol' })

  // custom：白名单校验 + 注入；不可路由渠道回落继承。
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom', provider: 'nope', model: 'x' })).error, 'invalid-model-route')
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'nope' })).error, 'invalid-model-route')
  const saved = await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  assert.equal(saved.ok, true)
  assert.deepEqual(saved, { ok: true, mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  await registry.start('spawn', { label: 'd', parent: {}, agentOptions: { maxTokens: 321 } })
  assert.deepEqual(calls[3].request.agentOptions, { maxTokens: 321, provider: 'deepseek-official', model: 'deepseek-v4-flash' })

  // 功能开关关闭 → 热回落零干预（seam 仍在但不再注入）。
  await host.updateFeatureSettings({ subagentRoute: false })
  await registry.start('spawn', { label: 'e', parent: {} })
  assert.equal(calls[4].request.agentOptions, undefined)
  await host.updateFeatureSettings({ subagentRoute: true })

  // 快照端点：available + 模式 + 模型目录。
  const snapshot = await host.handler('subagent-route', {})
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.value.available, true)
  assert.equal(snapshot.value.mode, 'custom')
  assert.equal(snapshot.value.provider, 'deepseek-official')
  assert.ok(snapshot.value.models.some((item) => item.provider === 'cpa' && item.id === 'gpt-5.6-sol'))

  // disposer：还原两个入口为初始方法（自身恒等）。
  const originalStart = registry.start
  const originalStartContinuable = registry.startContinuable
  host.dispose()
  assert.notEqual(registry.start, originalStart)
  assert.notEqual(registry.startContinuable, originalStartContinuable)
  // 还原后行为回落原生（注入不再发生——此处用「可再调用」验证方法可用）。
  await registry.start('spawn', { label: 'f', parent: {} })
  assert.equal(calls[5].request.agentOptions, undefined)
  const disposedSnapshot = await host.handler('subagent-route', {})
  assert.equal(disposedSnapshot.ok, true)
  assert.equal(disposedSnapshot.value.available, false)
})

test('subagent-route seam：新版 startActivation 注入并记录派发，保留外层参数及旧宿主隔离', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-activation-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['cpa', 'CPA', ['gpt-5.6-sol']], ['fallback', 'Fallback', ['m2']]])
  llm.setModelInfo('cpa', 'gpt-5.6-sol', { id: 'gpt-5.6-sol', reasoning: { efforts: [{ id: 'high' }] } })
  let host
  const calls = []
  const createdAgents = []
  const registry = {
    async startActivation(spec) {
      calls.push(spec)
      const agent = { id: `child-${calls.length}`, options: spec.request.agentOptions ?? {}, session: {} }
      createdAgents.push(agent)
      await host.fire('agent/created', { agent })
      return { childId: agent.id, result: Promise.resolve({}), dispose: async () => {} }
    },
  }
  const nativeStart = registry.startActivation
  host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  const parent = { id: 'parent-activation', session: { id: 'parent-activation', events: [{ data: { turn: 3 } }], requestHeader: () => ({ config: { provider: 'cpa', model: 'gpt-5.6-sol' } }) } }
  const signal = new AbortController().signal
  const spec = { provider: 'spawn', label: 'first child', signal, delivery: 'parent', childId: 'reserved-1', request: { parent, prompt: [{ type: 'text', text: 'hello' }], cwd: '/workspace' } }
  assert.equal((await host.handler('subagent-route', {})).value.available, true)
  await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'fallback', model: 'm2' }] })
  const result = await registry.startActivation(spec)
  assert.equal(result.childId, 'child-1')
  assert.deepEqual(calls[0], { ...spec, request: { ...spec.request, agentOptions: { provider: 'cpa', model: 'gpt-5.6-sol' } } })
  assert.equal(calls[0].signal, signal)
  assert.equal(spec.request.agentOptions, undefined, '原请求不被修改')
  const records = await host.handler('subagent-dispatches', { parentId: parent.id })
  assert.equal(records.value.records[0].childId, 'child-1', '异步 agent/created 仍带 ALS 派发上下文')
  assert.equal(records.value.records[0].source, 'routed')
  const failure = await host.fire('agent/request-error', { agent: createdAgents[0], provider: 'cpa', failure: { code: 'RATE_LIMIT', status: 429 }, signal }, async () => undefined)
  assert.deepEqual(failure, { kind: 'retry' }, '新入口的 agent/created 同样绑定候选回退')
  const fallback = await host.fire('agent/request', { agent: createdAgents[0], signal }, async () => ({ provider: 'cpa', model: 'gpt-5.6-sol' }))
  assert.deepEqual(fallback, { provider: 'fallback', model: 'm2' })
  await registry.startActivation({ ...spec, request: { ...spec.request, agentOptions: { provider: 'fallback', model: 'm2', maxTokens: 123 } } })
  assert.deepEqual(calls[1].request.agentOptions, { provider: 'fallback', model: 'm2', maxTokens: 123 }, '显式路由优先于全局配置')
  const explicit = await host.handler('subagent-dispatches', { parentId: parent.id })
  assert.equal(explicit.value.records[0].source, 'explicit')
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'cpa', model: 'gpt-5.6-sol', reasoningEffort: 'high', fallbacks: [{ provider: 'fallback', model: 'm2' }] })
  await registry.startActivation({ ...spec, request: { ...spec.request } })
  assert.deepEqual(calls[2].request.agentOptions, { provider: 'cpa', model: 'gpt-5.6-sol', reasoningEffort: 'high' })
  const effort = await host.fire('agent/request', { agent: createdAgents[2], signal }, async () => ({ provider: 'cpa', model: 'gpt-5.6-sol' }))
  assert.deepEqual(effort, { provider: 'cpa', model: 'gpt-5.6-sol', reasoningEffort: 'high' }, '新入口的首次请求补入思考等级')
  await host.updateFeatureSettings({ subagentRoute: false })
  await registry.startActivation(spec)
  assert.equal(calls[3], spec, '功能关闭时透传原始 spec')
  await host.updateFeatureSettings({ subagentRoute: true })
  host.dispose()
  assert.equal(registry.startActivation, nativeStart, 'Fiber 销毁后还原原方法')
  await registry.startActivation(spec)
  assert.equal(calls[4], spec)
  assert.equal((await host.handler('subagent-route', {})).value.available, false)
})

test('subagent-route seam：rc.2 顶层参数实际消费路由、等级、记录与失败短名单，保留所有启动字段', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-flat-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['primary', 'Primary', ['m1']], ['fallback', 'Fallback', ['m2']]])
  llm.setModelInfo('primary', 'm1', { reasoning: { efforts: [{ id: 'high' }] } })
  let host
  const calls = [], agents = []
  const registry = {
    async startActivation(spec) {
      assert.equal(this, registry)
      assert.equal(Object.hasOwn(spec, 'request'), false, 'rc.2 不消费嵌套 request')
      calls.push(spec)
      const agent = { id: `flat-${calls.length}`, options: spec.agentOptions ?? {}, session: {}, model: { select() {}, current: () => spec.agentOptions } }
      agents.push(agent)
      await host.fire('agent/created', { agent })
      return { childId: agent.id, name: spec.name, result: Promise.resolve({}), dispose: async () => {} }
    },
  }
  const native = registry.startActivation
  host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  t.after(() => host.dispose())
  const parent = { id: 'flat-parent', session: { id: 'flat-parent', events: [{ data: { turn: 4 } }], requestHeader: () => ({ config: { provider: 'primary', model: 'm1' } }) } }
  const spec = { provider: 'spawn', name: 'named', childId: 'reserved', label: 'flat', parent, prompt: [{ type: 'text', text: 'hello' }], cwd: '/workspace', maxDepth: 5, outputSchema: { type: 'object' }, signal: new AbortController().signal, delivery: 'caller' }
  await host.handler('subagent-route', {})
  await registry.startActivation(spec)
  assert.equal(calls[0], spec, 'inherit 保留原对象')
  await host.handler('subagent-route-save', { mode: 'follow' })
  await registry.startActivation(spec)
  assert.deepEqual(calls[1], { ...spec, agentOptions: { provider: 'primary', model: 'm1' } })
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'primary', model: 'm1', reasoningEffort: 'high', fallbacks: [{ provider: 'fallback', model: 'm2' }] })
  const withOptions = { ...spec, agentOptions: { maxTokens: 123 } }
  await registry.startActivation(withOptions)
  assert.deepEqual(calls[2], { ...withOptions, agentOptions: { maxTokens: 123, provider: 'primary', model: 'm1', reasoningEffort: 'high' } })
  assert.deepEqual(withOptions.agentOptions, { maxTokens: 123 }, '不修改调用方字段')
  let records = (await host.handler('subagent-dispatches', { parentId: parent.id })).value.records
  assert.equal(records[0].childId, 'flat-3')
  assert.equal(records[0].source, 'routed')
  assert.equal(records[0].reasoningEffort, 'high')
  assert.equal(records[0].turn, 4)
  const proposal = { provider: 'primary', model: 'm1', reasoningEffort: 'high' }
  assert.equal(await host.fire('agent/request', { agent: agents[2], signal: spec.signal }, async () => proposal), proposal, '新宿主 proposal 只读')
  await host.fire('agent/request-error', { agent: agents[2], provider: 'primary', failure: { code: 'RATE_LIMIT', status: 429 }, signal: spec.signal }, async () => undefined)
  await registry.startActivation(spec)
  assert.deepEqual(calls[3].agentOptions, { provider: 'fallback', model: 'm2' }, '下一派发跳过失败路由')
  const explicit = { ...spec, agentOptions: { provider: 'primary', model: 'm1', reasoningEffort: 'high' } }
  await registry.startActivation(explicit)
  assert.equal(calls[4], explicit, '显式路由不被失败短名单覆盖')
  records = (await host.handler('subagent-dispatches', { parentId: parent.id })).value.records
  assert.equal(records[0].source, 'explicit')
  for (const agentOptions of [{ provider: 'primary' }, { model: 'm1' }]) {
    const partial = { ...spec, agentOptions }
    await registry.startActivation(partial)
    assert.equal(calls.at(-1), partial, '半显式路由也必须让位')
  }
  await host.updateFeatureSettings({ subagentRoute: false })
  await registry.startActivation(spec)
  assert.equal(calls.at(-1), spec)
  await host.updateFeatureSettings({ subagentRoute: true })
  assert.equal((await host.handler('subagent-dispatches', {})).value.records.length, records.length + 2, '功能关闭不建记录')
  host.dispose()
  assert.equal(registry.startActivation, native)
  await registry.startActivation(spec)
  assert.equal(calls.at(-1), spec)
})

test('subagent-route seam：混合接口优先包装 startActivation，不重复包装旧入口', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-mixed-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const { registry } = fakeSubagents()
  const legacyStart = registry.start
  const legacyContinuable = registry.startContinuable
  const activation = async (spec) => ({ childId: spec.childId ?? 'child', result: Promise.resolve({}), dispose: async () => {} })
  registry.startActivation = activation
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm: fakeLlm([['cpa', 'CPA', ['m1']]]) }, env: { DSH_HOME: dshHome } })
  assert.notEqual(registry.startActivation, activation)
  assert.equal(registry.start, legacyStart)
  assert.equal(registry.startContinuable, legacyContinuable)
  assert.equal((await host.handler('subagent-route', {})).value.available, true)
  host.dispose()
  assert.equal(registry.startActivation, activation)
  assert.equal(registry.start, legacyStart)
  assert.equal(registry.startContinuable, legacyContinuable)
})

for (const flat of [false, true]) {
test(`subagent-route preset：${flat ? 'rc.2 顶层' : '历史嵌套'}独立预设能力门、显式优先与失效回落`, async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-preset-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['cpa', 'CPA', ['gpt-5.6-sol']]])
  let host
  const calls = []
  const providers = {
    // 与 0.2.1-alpha.3 官方实现同形：spawn 支持独立预设且不继承父代上下文；fork 两者皆反。
    spawn: { name: 'spawn', capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true }, inheritsParentContext: false },
    fork: { name: 'fork', capabilities: { agentOptions: true, agentPreset: false, outputSchema: true, depthLimit: true }, inheritsParentContext: true },
  }
  const presetIds = { current: ['researcher', 'broken-one'] }
  const agentPresets = {
    async list() {
      return presetIds.current.map((id) => id === 'broken-one'
        ? { id, broken: 'composition failed' }
        : { id, name: id === 'researcher' ? 'Researcher' : id })
    },
  }
  const registry = {
    getProvider(name) { return providers[name] },
    async startActivation(spec) {
      calls.push(spec)
      const agent = { id: `child-${calls.length}`, options: {}, session: {} }
      await host.fire('agent/created', { agent })
      return { childId: agent.id, result: Promise.resolve({}), dispose: async () => {} }
    },
  }
  host = createHost({ featureSettings: {}, services: { subagents: registry, llm, agentPresets }, env: { DSH_HOME: dshHome } })
  const parent = { session: { id: 'preset-parent', requestHeader: () => ({ config: { provider: 'cpa', model: 'gpt-5.6-sol' } }) } }
  const requestOf = (spec) => flat ? spec : spec.request
  const withRequest = (spec, patch) => flat ? { ...spec, ...patch } : { ...spec, request: { ...spec.request, ...patch } }
  const spec = (provider) => ({ provider, label: 'x', ...(flat ? { parent, prompt: [{ type: 'text', text: 'hi' }] } : { request: { parent, prompt: [{ type: 'text', text: 'hi' }] } }), signal: new AbortController().signal, delivery: 'parent' })

  // 快照：清单下发（broken 带标记）、默认无预设、presetSupported:true。
  const snapshot = await host.handler('subagent-route', {})
  assert.equal(snapshot.value.presetSupported, true)
  assert.deepEqual(snapshot.value.presets.map((entry) => entry.id), ['broken-one', 'researcher'])
  assert.match(snapshot.value.presets.find((entry) => entry.id === 'broken-one').broken, /composition failed/)
  assert.equal(snapshot.value.preset, undefined)

  // 保存端：未知 / broken 拒绝；合法值落盘；空串清除；payload 不携带键则保留原值。
  assert.equal((await host.handler('subagent-route-save', { mode: 'inherit', preset: 'nope' })).error, 'invalid-preset')
  assert.equal((await host.handler('subagent-route-save', { mode: 'inherit', preset: 'broken-one' })).error, 'invalid-preset')
  const savedPreset = await host.handler('subagent-route-save', { mode: 'inherit', preset: ' researcher ' })
  assert.equal(savedPreset.ok, true)
  assert.equal(savedPreset.preset, 'researcher')
  assert.equal((await host.handler('subagent-route', {})).value.preset, 'researcher')
  const diskWithPreset = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(diskWithPreset, { version: 1, mode: 'inherit', preset: 'researcher' })
  await host.handler('subagent-route-save', { mode: 'follow' })
  assert.equal((await host.handler('subagent-route', {})).value.preset, 'researcher', 'payload 不携带 preset 键时保留原值')
  const cleared = await host.handler('subagent-route-save', { mode: 'follow', preset: '' })
  assert.equal(cleared.ok, true)
  assert.equal(cleared.preset, undefined)
  assert.deepEqual(JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8')), { version: 1, mode: 'follow' }, '空预设不落盘（磁盘形状向后兼容）')
  await host.handler('subagent-route-save', { mode: 'inherit', preset: 'researcher' })

  // 注入：支持独立预设的 provider 注入并记录；继承父代上下文的不注入；显式指定永远赢。
  await registry.startActivation(spec('spawn'))
  assert.equal(requestOf(calls[0]).agentPreset, 'researcher')
  assert.equal((await host.handler('subagent-dispatches', { parentId: parent.id })).value.records[0].preset, 'researcher', '派发记录带预设')
  await registry.startActivation(spec('fork'))
  assert.equal(requestOf(calls[1]).agentPreset, undefined, '继承父代上下文的 provider 不注入')
  await registry.startActivation(withRequest(spec('spawn'), { agentPreset: 'mine' }))
  assert.equal(requestOf(calls[2]).agentPreset, 'mine', '调用方显式预设优先')
  assert.equal((await host.handler('subagent-dispatches', { parentId: parent.id })).value.records[0].preset, undefined, '显式来源不记预设')

  // 预设从清单消失 → 自动回落跟随父代，派生不失败。
  presetIds.current = []
  await registry.startActivation(spec('spawn'))
  assert.equal(requestOf(calls[3]).agentPreset, undefined)
  // 新版隐藏项仍可派发；只有宿主确认的旧别名才可用。
  presetIds.current = ['standard', 'minimal']
  agentPresets.remoteExportList = async () => ({ unavailable: { minimal: { id: 'minimal' }, cordis: { id: 'standard' } } })
  const saveAlias = () => host.handler('subagent-route-save', { mode: 'inherit', preset: 'cordis' })
  assert.equal((await saveAlias()).error, 'invalid-preset')
  agentPresets.resolve = async id => ({ id: id === 'cordis' ? 'standard' : id })
  assert.equal((await saveAlias()).preset, 'cordis')
  const modes = (await host.handler('subagent-route', {})).value.presets
  assert.equal(modes.find(row => row.id === 'minimal').hidden, true)
  assert.equal(modes.find(row => row.id === 'cordis').aliasOf, 'standard')
  await registry.startActivation(spec('spawn'))
  assert.equal(requestOf(calls.at(-1)).agentPreset, 'standard')
  presetIds.current.push('cordis')
  await registry.startActivation(spec('spawn'))
  assert.equal(requestOf(calls.at(-1)).agentPreset, 'cordis')
  agentPresets.remoteExportList = async () => { throw new Error('unavailable') }
  assert.equal((await host.handler('subagent-route', {})).value.presets.length, 3)
  presetIds.current = ['researcher']
  await host.handler('subagent-route-save', { mode: 'inherit', preset: 'researcher' })
  await host.updateFeatureSettings({ subagentRoute: false })
  const unmodified = spec('spawn')
  await registry.startActivation(unmodified)
  assert.equal(calls.at(-1), unmodified, '关闭功能不注入预设')

  // 无 agentPresets 服务的宿主：快照 presetSupported:false、保存拒绝、派生零注入（磁盘上的 preset 仍保留）。
  host.dispose()
  const legacyHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-preset-legacy-'))
  t.after(() => rm(legacyHome, { recursive: true, force: true }))
  const legacyCalls = []
  const legacyRegistry = {
    getProvider(name) { return providers[name] },
    async startActivation(spec) { legacyCalls.push(spec); return { childId: 'c', result: Promise.resolve({}), dispose: async () => {} } },
  }
  const legacyHost = createHost({ featureSettings: {}, services: { subagents: legacyRegistry, llm }, env: { DSH_HOME: legacyHome } })
  const legacySnapshot = await legacyHost.handler('subagent-route', {})
  assert.equal(legacySnapshot.value.presetSupported, false)
  assert.deepEqual(legacySnapshot.value.presets, [])
  assert.equal((await legacyHost.handler('subagent-route-save', { mode: 'inherit', preset: 'researcher' })).error, 'preset-unavailable')
  await legacyHost.handler('subagent-route-save', { mode: 'custom', provider: 'cpa', model: 'gpt-5.6-sol', preset: 'researcher' }).catch(() => {})
  assert.equal((await legacyHost.handler('subagent-route-save', { mode: 'inherit' })).ok, true)
  await legacyRegistry.startActivation(spec('spawn'))
  assert.equal(requestOf(legacyCalls[0]).agentPreset, undefined, '服务缺席时零注入')
  legacyHost.dispose()
})
}

test('subagent-route runtime fallback：retryable model errors rotate, while cancellation and client errors do not', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-runtime-429-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['primary', 'Primary', ['m1']], ['fallback', 'Fallback', ['m2']], ['last', 'Last', ['m3']], ['final', 'Final', ['m4']], ['timeout', 'Timeout', ['m5']], ['transport', 'Transport', ['m6']], ['empty', 'Empty', ['m7']], ['quota', 'Quota', ['m8']]])
  let host
  const { registry, calls, createdAgents } = fakeSubagents((agent) => host.emit('agent/created', { agent }))
  host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  await host.handler('subagent-route-save', {
    mode: 'custom', provider: 'primary', model: 'm1',
    fallbacks: [{ provider: 'fallback', model: 'm2' }, { provider: 'last', model: 'm3' }, { provider: 'final', model: 'm4' }, { provider: 'timeout', model: 'm5' }, { provider: 'transport', model: 'm6' }, { provider: 'empty', model: 'm7' }, { provider: 'quota', model: 'm8' }],
  })
  const parent = { session: { requestHeader: () => undefined } }
  await registry.start('spawn', { label: 'runtime fallback', parent })
  const agent = createdAgents[0]
  const firstRequest = await host.fire('agent/request', { agent }, async () => ({ ...calls[0].request.agentOptions }))
  assert.deepEqual(firstRequest, { provider: 'primary', model: 'm1' })
  const clientErrorAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'primary',
    failure: { code: 'INVALID_ARGS', status: 400, message: 'invalid request' },
    signal: new AbortController().signal,
  }, async () => ({ kind: 'normal-retry' }))
  assert.deepEqual(clientErrorAction, { kind: 'normal-retry' }, 'non-retryable request errors are left to the host policy')
  const missingAdapterAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'primary',
    failure: { code: 'NO_ADAPTER', message: 'no adapter registered' },
    signal: new AbortController().signal,
  }, async () => ({ kind: 'normal-retry' }))
  assert.deepEqual(missingAdapterAction, { kind: 'normal-retry' }, 'configuration errors do not rotate routes')
  const contextOverflowAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'primary',
    failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'context exceeded' },
    signal: new AbortController().signal,
  }, async () => ({ kind: 'normal-retry' }))
  assert.deepEqual(contextOverflowAction, { kind: 'normal-retry' }, 'changing providers does not fix an oversized prompt')
  const action = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'primary',
    failure: { code: 'RATE_LIMIT', status: 429, message: 'rate limited' },
    signal: new AbortController().signal,
  }, async () => undefined)
  assert.deepEqual(action, { kind: 'retry' }, '429 failures rotate to the next configured candidate')
  const firstFallbackRequest = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1' }))
  assert.deepEqual(firstFallbackRequest, { provider: 'fallback', model: 'm2' })
  await host.updateFeatureSettings({ subagentRoute: false })
  const requestWhileDisabled = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1' }))
  assert.deepEqual(requestWhileDisabled, { provider: 'primary', model: 'm1' }, 'disabling subagent routing stops an in-flight fallback override')
  await host.updateFeatureSettings({ subagentRoute: true })
  const transientAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'fallback',
    failure: { code: 'SERVER', status: 500, message: 'server error' },
    signal: new AbortController().signal,
  }, async () => ({ kind: 'normal-retry' }))
  assert.deepEqual(transientAction, { kind: 'retry' }, 'retryable model failures rotate instead of retrying an exhausted provider')
  const secondFallbackRequest = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1', reasoningEffort: 'xhigh' }))
  assert.deepEqual(secondFallbackRequest, { provider: 'last', model: 'm3' })
  const genericTransientAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'last',
    failure: { code: 'SERVER', status: 502, message: 'adapter request failed' },
    signal: new AbortController().signal,
  }, async () => ({ kind: 'normal-retry' }))
  assert.deepEqual(genericTransientAction, { kind: 'retry' }, 'transient failures rotate through configured routes')
  const retriedRequest = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1', reasoningEffort: 'xhigh' }))
  assert.deepEqual(retriedRequest, { provider: 'final', model: 'm4' }, 'fallback switches model and clears reasoning effort inherited from the failed candidate')
  const additionalRetryableFailures = [
    ['TIMEOUT', 'final', 'timeout', 'm5'],
    ['TRANSPORT', 'timeout', 'transport', 'm6'],
    ['EMPTY_RESPONSE', 'transport', 'empty', 'm7'],
    ['QUOTA', 'empty', 'quota', 'm8'],
  ]
  for (const [code, failedProvider, provider, model] of additionalRetryableFailures) {
    const action = await host.fire('agent/request-error', {
      agent, turn: 1, step: 1, provider: failedProvider,
      failure: { code, message: `${code} failure` },
      signal: new AbortController().signal,
    }, async () => undefined)
    assert.deepEqual(action, { kind: 'retry' }, `${code} rotates to a configured fallback`)
    const request = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1' }))
    assert.deepEqual(request, { provider, model }, `${code} selects its next configured route`)
  }
  const abortController = new AbortController()
  abortController.abort(new Error('stopped by parent'))
  const stoppedAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'last',
    failure: { code: 'ABORTED', status: 499, message: 'aborted' },
    signal: abortController.signal,
  }, async () => undefined)
  assert.equal(stoppedAction, undefined, 'manual or parent cancellation never requests a model retry')
  const exhaustedAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'final',
    failure: { code: 'SERVER', status: 500, message: 'still unavailable' },
    signal: new AbortController().signal,
  }, async () => undefined)
  assert.equal(exhaustedAction, undefined, 'the configured candidates are attempted at most once')
  const exhaustedRequest = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1' }))
  assert.deepEqual(exhaustedRequest, { provider: 'quota', model: 'm8' }, 'exhaustion cannot rotate back to a previously failed candidate')
  host.dispose()
})

test('subagent-route：新宿主（agent.model.select）上 agent/request 只读，等级经 AgentOptions 生效', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-readonly-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['primary', 'Primary', ['m1']], ['fallback', 'Fallback', ['m2']]])
  llm.setModelInfo('primary', 'm1', { id: 'm1', name: 'M1', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } })
  let emitCreated
  const { registry, createdAgents } = fakeSubagents((agent) => emitCreated?.(agent))
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  emitCreated = (agent) => { void host.fire('agent/created', { agent }) }
  await host.handler('subagent-route-save', {
    mode: 'custom', provider: 'primary', model: 'm1', reasoningEffort: 'high',
    fallbacks: [{ provider: 'fallback', model: 'm2' }],
  })
  await registry.start('spawn', { label: 'a', parent: {} })
  const agent = createdAgents[0]
  // 等级随 AgentOptions 一并下发：新宿主 preStep 的 selection 直接读到它。
  assert.deepEqual(agent.options, { provider: 'primary', model: 'm1', reasoningEffort: 'high' })

  // 新宿主判据（rc.3/rc.4 无 agent.model）：即使 proposal 缺 effort / 需要换路由，
  // 也不再修改 proposal —— 宿主会在瀑布之后硬校验并 throw。
  agent.model = { select: () => {} }
  const bare = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1' }))
  assert.deepEqual(bare, { provider: 'primary', model: 'm1' }, 'proposal must stay untouched after the fixed selection')
  const rotated = await host.fire('agent/request', { agent }, async () => ({ provider: 'fallback', model: 'm2' }))
  assert.deepEqual(rotated, { provider: 'fallback', model: 'm2' }, 'proposal must stay untouched after a fallback selection')
  host.dispose()
})

test('subagent-route：新宿主上 request-error 不轮换路由（同 step 选择固定），降级为首个可用路由', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-norotate-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['primary', 'Primary', ['m1']], ['fallback', 'Fallback', ['m2']]])
  let host
  const { registry, createdAgents } = fakeSubagents((agent) => host.emit('agent/created', { agent }))
  host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  await host.handler('subagent-route-save', {
    mode: 'custom', provider: 'primary', model: 'm1',
    fallbacks: [{ provider: 'fallback', model: 'm2' }],
  })
  await registry.start('spawn', { label: 'a', parent: {} })
  const agent = createdAgents[0]
  agent.model = { select: () => {} }
  const action = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'primary',
    failure: { code: 'RATE_LIMIT', status: 429, message: 'rate limited' },
    signal: new AbortController().signal,
  }, async () => undefined)
  assert.equal(action, undefined, 'fallback rotation is disabled on the new host contract')
  const request = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1' }))
  assert.deepEqual(request, { provider: 'primary', model: 'm1' }, 'the first eligible route stays selected')
  host.dispose()
})

for (const event of ['agent/request-error', 'agent/request-finish']) test(`subagent-route：${event} 记录可重试失败，下一次派发自动跳过该路由并下发给客户端`, async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-ledger-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['primary', 'Primary', ['m1']], ['fallback', 'Fallback', ['m2']]])
  let host
  const { registry, createdAgents } = fakeSubagents((agent) => host.emit('agent/created', { agent }))
  host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  await host.handler('subagent-route-save', {
    mode: 'custom', provider: 'primary', model: 'm1',
    fallbacks: [{ provider: 'fallback', model: 'm2' }],
  })
  await registry.start('spawn', { label: 'a', parent: {} })
  const agent = createdAgents[0]
  // 新宿主判据 + 选择来源：fail 记录按 current() 的 provider/model 归因。
  agent.model = { select: () => {}, current: () => ({ provider: 'primary', model: 'm1' }) }
  const failure = { code: 'RATE_LIMIT', status: 429, message: 'rate limited' }
  const payload = { agent, turn: 1, step: 1, signal: new AbortController().signal }
  const config = agent.model.current()
  if (event === 'agent/request-finish') {
    for (const kind of ['stop', 'aborted']) {
      assert.equal(await host.fire(event, { ...payload, config, reason: { kind, failure } }, async () => 'passed'), 'passed')
    }
    assert.equal((await host.handler('subagent-route', {})).value.recentFailures.length, 0)
    agent.model.current = () => ({ provider: 'fallback', model: 'm2' })
  }
  const action = await host.fire(event, event === 'agent/request-finish'
    ? { ...payload, config, reason: { kind: 'error', failure } }
    : { ...payload, provider: 'primary', failure }, async () => undefined)
  assert.equal(action, undefined, '新宿主不在同一步重试换路由')
  const snapshot = await host.handler('subagent-route', {})
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.value.recentFailures.length, 1)
  assert.deepEqual(
    { provider: snapshot.value.recentFailures[0].provider, model: snapshot.value.recentFailures[0].model, code: snapshot.value.recentFailures[0].code },
    { provider: 'primary', model: 'm1', code: 'RATE_LIMIT' },
  )
  assert.equal(snapshot.value.recentFailures[0].remainingMs > 0, true)
  // 下一次派发：primary 在失败短名单里 → 自动选 fallback。
  await registry.start('spawn', { label: 'b', parent: {} })
  assert.deepEqual(createdAgents[1].options, { provider: 'fallback', model: 'm2' })
  // 不可重试失败（参数错误）不写短名单。
  const before = (await host.handler('subagent-route', {})).value.recentFailures.length
  agent.model = { select: () => {}, current: () => ({ provider: 'fallback', model: 'm2' }) }
  await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'fallback',
    failure: { code: 'INVALID_ARGS', status: 400, message: 'invalid' },
    signal: new AbortController().signal,
  }, async () => undefined)
  assert.equal((await host.handler('subagent-route', {})).value.recentFailures.length, before, 'non-retryable failures never mark a route unhealthy')
  host.dispose()
})

test('subagent-route-save：unknown-mode 与功能门；切换模式保留自定义路由草稿并跨重启持久化', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-persist-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash', 'deepseek-v4-pro']]])
  const host = createHost({ featureSettings: {}, services: { subagents: fakeSubagents().registry, llm }, env: { DSH_HOME: dshHome } })

  assert.equal((await host.handler('subagent-route-save', { mode: 'pin' })).error, 'unknown-mode')
  assert.equal((await host.handler('subagent-route-save', {})).error, 'unknown-mode')
  // custom 缺 provider/model。
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom' })).error, 'invalid-model-route')
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official' })).error, 'invalid-model-route')

  // 保存 custom（含回退）→ 重启后从磁盘恢复。
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-pro' }] })
  const rebooted = createHost({ featureSettings: {}, services: { subagents: fakeSubagents().registry, llm }, env: { DSH_HOME: dshHome } })
  const snapshot = await rebooted.handler('subagent-route', {})
  assert.equal(snapshot.value.mode, 'custom')
  assert.equal(snapshot.value.provider, 'deepseek-official')
  assert.equal(snapshot.value.model, 'deepseek-v4-flash')
  assert.deepEqual(snapshot.value.fallbacks, [{ provider: 'deepseek-official', model: 'deepseek-v4-pro' }])

  // 切换模式不销毁草稿（用户点名）：均不生效（resolveSubagentInjection 对非 custom 主路由、
  // 对 inherit 回退零消费），快照仍下发供 UI 回填。回退按编辑器口径：inherit 页面没有编辑器、
  // payload 不会携带 → 草稿连回退原样保留；custom/follow 页面渲染完整编辑器、总是全量提交 →
  // 不携带 = 显式清空回退（provider/model 草稿仍保留）。
  await rebooted.handler('subagent-route-save', { mode: 'inherit' })
  const raw = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(raw, { version: 1, mode: 'inherit', provider: 'deepseek-official', model: 'deepseek-v4-flash', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-pro' }] })
  await rebooted.handler('subagent-route-save', { mode: 'follow' })
  const afterFollowRaw = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(afterFollowRaw, { version: 1, mode: 'follow', provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  const afterFollow = await rebooted.handler('subagent-route', {})
  assert.equal(afterFollow.value.mode, 'follow')
  assert.equal(afterFollow.value.provider, 'deepseek-official')
  assert.equal(afterFollow.value.model, 'deepseek-v4-flash')
  assert.equal(afterFollow.value.fallbacks, undefined)

  // 切回 custom：带上草稿原样保存即恢复生效（白名单校验照旧）。
  await rebooted.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  const restored = await rebooted.handler('subagent-route', {})
  assert.equal(restored.value.mode, 'custom')
  assert.equal(restored.value.provider, 'deepseek-official')

  // 功能关闭：读写两端都被门住。
  await rebooted.updateFeatureSettings({ subagentRoute: false })
  assert.equal((await rebooted.handler('subagent-route', {})).error, 'feature-disabled')
  assert.equal((await rebooted.handler('subagent-route-save', { mode: 'follow' })).error, 'feature-disabled')
})

test('parseSubagentRouteText：回退列表解析（trim/去重/上限/非法条目丢弃）；草稿字段三模式统一保留', () => {
  const custom = parseSubagentRouteText(JSON.stringify({
    version: 1, mode: 'custom', provider: 'p', model: 'm',
    fallbacks: [
      { provider: '  a  ', model: ' a1 ', reasoningEffort: '  low  ' },
      { provider: 'b', model: 'b1' },
      { provider: 'a', model: 'a1' },
      { provider: '', model: 'x' },
      'junk',
      { provider: 'c', model: 'c1', reasoningEffort: 42 },
    ],
  }))
  assert.deepEqual(custom.fallbacks, [
    { provider: 'a', model: 'a1', reasoningEffort: 'low' },
    { provider: 'b', model: 'b1' },
    { provider: 'c', model: 'c1' },
  ])
  const follow = parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'follow', fallbacks: [{ provider: 'x', model: 'y' }] }))
  assert.deepEqual(follow, { version: 1, mode: 'follow', fallbacks: [{ provider: 'x', model: 'y' }] })
  // v1.4.12 草稿保留：follow/inherit 也保留 provider/model/reasoningEffort 与回退（custom 主路由仍必填）。
  const followRoute = parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'follow', provider: ' p ', model: 'm', reasoningEffort: ' low ' }))
  assert.deepEqual(followRoute, { version: 1, mode: 'follow', provider: 'p', model: 'm', reasoningEffort: 'low' })
  const inheritDraft = parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'inherit', provider: 'p', model: 'm', fallbacks: [{ provider: 'x', model: 'y' }] }))
  assert.deepEqual(inheritDraft, { version: 1, mode: 'inherit', provider: 'p', model: 'm', fallbacks: [{ provider: 'x', model: 'y' }] })
  // 半个路由（缺 model）不算草稿；custom 缺主路由仍整体回退空档。
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'inherit', provider: 'p', model: '' })), { version: 1, mode: 'inherit' })
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: 'p', model: '' })), { version: 1, mode: 'inherit' })
  const many = parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'follow', fallbacks: Array.from({ length: 12 }, (_, i) => ({ provider: 'p' + i, model: 'm' })) }))
  assert.equal(many.fallbacks.length, 10)
})

test('resolveSubagentInjection：回退候选链——顺序选择、quota-skip、全不可用回落继承', () => {
  // a/b/c 都可路由；b 的额度态「不可服务」。
  const isRoutable = (provider) => ['a', 'b', 'c'].includes(provider)
  const isQuotaHealthy = (provider) => provider !== 'b'
  // custom：主路由可用时用主路由。
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'a', model: 'm1', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, isQuotaHealthy }), { provider: 'a', model: 'm1' })
  // custom：主路由不可路由 → 顺序落到回退（含 effort 透传）。
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'zz', model: 'm1', fallbacks: [{ provider: 'b', model: 'm2' }, { provider: 'c', model: 'm3', reasoningEffort: 'high' }] }, { isRoutable, isQuotaHealthy }), { provider: 'c', model: 'm3', reasoningEffort: 'high' })
  // custom：主路由 quota 不可用 → 落到回退。
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'b', model: 'm1', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, isQuotaHealthy }), { provider: 'c', model: 'm3' })
  // 全部 quota 不可用 → undefined（回落原生继承，不让派生失败）。
  assert.equal(resolveSubagentInjection({}, { mode: 'custom', provider: 'b', model: 'm1', fallbacks: [{ provider: 'b', model: 'm2' }] }, { isRoutable, isQuotaHealthy }), undefined)
  // 未提供 isQuotaHealthy → fail-open 不跳过。
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'b', model: 'm1' }, { isRoutable }), { provider: 'b', model: 'm1' })
  // follow：父路由优先；父路由 quota 不可用 → 回退；无 header → 回退兜底。
  const parentA = { session: { requestHeader: () => ({ config: { provider: 'a', model: 'm1' } }) } }
  const parentB = { session: { requestHeader: () => ({ config: { provider: 'b', model: 'm1' } }) } }
  const parentEmpty = { session: { requestHeader: () => undefined } }
  const readParentHeader = (parent) => parent?.session?.requestHeader?.()?.config
  assert.deepEqual(resolveSubagentInjection({ parent: parentA }, { mode: 'follow', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, isQuotaHealthy, readParentHeader }), { provider: 'a', model: 'm1' })
  assert.deepEqual(resolveSubagentInjection({ parent: parentB }, { mode: 'follow', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, isQuotaHealthy, readParentHeader }), { provider: 'c', model: 'm3' })
  assert.deepEqual(resolveSubagentInjection({ parent: parentEmpty }, { mode: 'follow', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, isQuotaHealthy, readParentHeader }), { provider: 'c', model: 'm3' })
  // inherit：无候选。
  assert.equal(resolveSubagentInjection({ parent: parentA }, { mode: 'inherit', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, readParentHeader }), undefined)
  // note 回调收到跳过原因。
  const notes = []
  resolveSubagentInjection({}, { mode: 'custom', provider: 'b', model: 'm1', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, isQuotaHealthy, note: (message) => notes.push(message) })
  assert.deepEqual(notes, ['b/m1 skipped (quota-unusable)'])
})

test('quotaProviderUnusable：失败码/上游 4xx/100% 窗口判不可用；瞬态/5xx/无数据/刷新中放行', () => {
  assert.equal(quotaProviderUnusable(undefined), false)
  assert.equal(quotaProviderUnusable({ refreshing: true, lastError: 'credential-rejected' }), false)
  assert.equal(quotaProviderUnusable({ lastError: 'credential-rejected' }), true)
  assert.equal(quotaProviderUnusable({ lastError: 'no-base-url' }), true)
  assert.equal(quotaProviderUnusable({ lastError: 'credential-missing' }), true)
  assert.equal(quotaProviderUnusable({ lastError: 'http-status:402' }), true)
  assert.equal(quotaProviderUnusable({ lastError: 'upstream-status:429' }), true)
  assert.equal(quotaProviderUnusable({ lastError: 'network' }), false)
  assert.equal(quotaProviderUnusable({ lastError: 'timeout' }), false)
  assert.equal(quotaProviderUnusable({ lastError: 'upstream-status:500' }), false)
  // 额度接口自身故障（业务信封 5xx）不代表渠道不可用：推理平面可能完全正常。
  assert.equal(quotaProviderUnusable({ lastError: 'upstream-error' }), false)
  assert.equal(quotaProviderUnusable({ lastError: 'no-subscription' }), true)
  assert.equal(quotaProviderUnusable({ windows: [{ percent: 100, label: 'x' }] }), true)
  assert.equal(quotaProviderUnusable({ windows: [{ percent: 99.9 }] }), false)
  assert.equal(quotaProviderUnusable({ windows: [{ text: '¥12' }] }), false)
})

test('createQuotaThrottle.peek：无状态返回 undefined 且不建条目；有状态只读返回', () => {
  const throttle = createQuotaThrottle()
  assert.equal(throttle.peek('never-seen'), undefined)
  // view 会建条目，peek 不会。
  throttle.view('seen')
  assert.notEqual(throttle.peek('seen'), undefined)
  const fresh = createQuotaThrottle()
  assert.equal(fresh.peek('anything'), undefined)
  assert.equal(fresh.peek('anything'), undefined)
})

test('buildSubagentDispatchRecord：routed/inherited/default/跳过四态与 turn 扫描', () => {
  const parent = {
    session: {
      id: 'parent-1',
      events: [
        { type: 'turn/start', data: { turn: 0 } },
        { type: 'step/start', data: { turn: 0, step: 0 } },
        { type: 'tool/call', data: { turn: 0, step: 0 } },
        { type: 'turn/end', data: { turn: 0, reason: { kind: 'completed' } } },
        { type: 'tool/call', data: { turn: 3, step: 1 } },
      ],
    },
  }
  // routed：注入值优先，effort 保留，turn 取最近带数字 turn 的事件（3）。
  const routed = buildSubagentDispatchRecord({ id: 'child-1' }, parent, { provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'xhigh', parent })
  assert.equal(routed.source, 'routed')
  assert.equal(routed.provider, 'cpa')
  assert.equal(routed.model, 'gpt-5.6-luna')
  assert.equal(routed.reasoningEffort, 'xhigh')
  assert.equal(routed.turn, 3)
  assert.equal(routed.childId, 'child-1')
  assert.equal(routed.parentId, 'parent-1')
  assert.ok(Number.isFinite(routed.at))
  // error 事件尾巴上的对象没有数字 turn → 回退扫描仍能找到 3。
  const routedWithErrorTail = buildSubagentDispatchRecord({ id: 'child-1' }, {
    session: { id: 'parent-1', events: [...parent.session.events, { type: 'compaction/start', data: { compactionId: 'x' } }] },
  }, { provider: 'cpa', model: 'gpt-5.6-luna' })
  assert.equal(routedWithErrorTail.turn, 3)
  // explicit：请求自带 route（source 来自 dispatch.source），显式思考等级一并记录。
  const explicit = buildSubagentDispatchRecord({ id: 'child-2' }, parent, { source: 'explicit', provider: 'openrouter', model: 'ox-alpha' })
  assert.equal(explicit.source, 'explicit')
  assert.equal(explicit.provider, 'openrouter')
  assert.equal(explicit.reasoningEffort, undefined)
  const explicitWithEffort = buildSubagentDispatchRecord({ id: 'child-2b' }, parent, { source: 'explicit', provider: 'openrouter', model: 'ox-alpha', reasoningEffort: 'high' })
  assert.equal(explicitWithEffort.source, 'explicit')
  assert.equal(explicitWithEffort.reasoningEffort, 'high')
  // inherited：无注入时读父会话 header；header 读取抛错不炸。
  const inherited = buildSubagentDispatchRecord({ id: 'child-3' }, {
    session: { id: 'parent-1', events: [], requestHeader: () => ({ config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } }) },
  }, { parent: {} }, { readParentHeader: (p) => p?.session?.requestHeader?.()?.config })
  assert.equal(inherited.source, 'inherited')
  assert.equal(inherited.provider, 'deepseek-official')
  assert.equal(inherited.model, 'deepseek-v4-flash')
  const headerThrow = buildSubagentDispatchRecord({ id: 'child-4' }, { session: { id: 'parent-1' } }, {}, { readParentHeader: () => { throw new Error('boom') } })
  assert.equal(headerThrow, undefined)
  // default：header 空时读 agent-default-model 选择。
  const byDefault = buildSubagentDispatchRecord({ id: 'child-5' }, { session: { id: 'parent-1' } }, {}, {
    readDefaultSelection: () => ({ provider: 'opencode-go', model: 'deepseek-v4-flash' }),
  })
  assert.equal(byDefault.source, 'default')
  assert.equal(byDefault.provider, 'opencode-go')
  // 全空跳过：无注入、无 header、无默认选择。
  assert.equal(buildSubagentDispatchRecord({ id: 'child-6' }, { session: { id: 'parent-1' } }, {}, {}), undefined)
  // 缺 id / 非字符串：跳过。
  assert.equal(buildSubagentDispatchRecord(null, parent, { provider: 'cpa', model: 'm' }), undefined)
  assert.equal(buildSubagentDispatchRecord({ id: '' }, parent, { provider: 'cpa', model: 'm' }), undefined)
  assert.equal(buildSubagentDispatchRecord({ id: 'c' }, { session: {} }, { provider: 'cpa', model: 'm' }), undefined)
  // alpha.4 只公开 snapshotEvents()；旧版仍走 events getter。
  assert.equal(lastSubagentTurn({ session: { snapshotEvents: () => [{ data: { turn: 7 } }] } }), 7)
  assert.equal(lastSubagentTurn({ session: { snapshotEvents: (from, to) => [{ data: { turn: 9 } }] } }), 9)
  // 新 API 异常时必须 fail-open，并回退旧 getter。
  assert.equal(lastSubagentTurn({ session: { snapshotEvents: () => { throw new Error('boom') }, events: [{ data: { turn: 6 } }] } }), 6)
  assert.equal(lastSubagentTurn({ session: { snapshotEvents: () => 'not-an-array', events: [{ data: { turn: 8 } }] } }), 8)
  assert.equal(lastSubagentTurn({ session: { snapshotEvents: () => 'not-an-array', get events() { throw new Error('old getter boom') } } }), undefined)
  // 非法 events / 超长扫描：异常安全（scanLimit 0 视为非法回落默认 50）。
  assert.equal(lastSubagentTurn({ session: { events: 'not-an-array' } }), undefined)
  assert.equal(lastSubagentTurn({ session: { events: [{ data: { turn: 1 } }] } }, 0), 1)
  assert.equal(lastSubagentTurn({ session: { events: [{ data: { turn: 1 } }, { data: { turn: 5 } }] } }, 1), 5)
  assert.equal(lastSubagentTurn({ session: { events: [{ data: { turn: 5 } }] } }, 5), 5)
})

test('pushSubagentDispatchRecord/listSubagentDispatches：childId 去重、环形上限、过滤与分页', () => {
  const ring = { order: [], byChild: new Map() }
  for (let index = 0; index < 5; index += 1) {
    assert.equal(pushSubagentDispatchRecord(ring, { childId: `c${index}`, parentId: 'p1', provider: 'a', model: 'm1', turn: 1, at: index }), true)
  }
  // 去重：同 childId 不再插入，ring 保持计数。
  assert.equal(pushSubagentDispatchRecord(ring, { childId: 'c2', parentId: 'p1', provider: 'b', model: 'm2', turn: 2, at: 9 }), false)
  assert.equal(ring.order.length, 5)
  assert.equal(ring.byChild.get('c2').provider, 'a')
  // 超限丢最旧（丢 c0）。
  assert.equal(pushSubagentDispatchRecord(ring, { childId: 'c5', parentId: 'p2', provider: 'c', model: 'm3', turn: 3, at: 10 }, 5), true)
  assert.equal(ring.order.length, 5)
  assert.equal(ring.byChild.has('c0'), false)
  // 过滤：parentId + turn；newest-first 顺序。
  const all = listSubagentDispatches(ring)
  assert.deepEqual(all.map((record) => record.childId), ['c5', 'c4', 'c3', 'c2', 'c1'])
  assert.deepEqual(listSubagentDispatches(ring, { parentId: 'p2' }).map((record) => record.childId), ['c5'])
  assert.deepEqual(listSubagentDispatches(ring, { turn: 1 }).map((record) => record.childId), ['c4', 'c3', 'c2', 'c1'])
  assert.deepEqual(listSubagentDispatches(ring, { parentId: 'p1', turn: 1 }).map((record) => record.childId), ['c4', 'c3', 'c2', 'c1'])
  // 分页：limit 生效且封顶；非法 limit 回默认。
  assert.equal(listSubagentDispatches(ring, { limit: 2 }).length, 2)
  const huge = listSubagentDispatches(ring, { limit: 9999 })
  assert.equal(huge.length, 5)
  assert.equal(listSubagentDispatches(ring, { limit: -1 }).length, 5)
  assert.equal(listSubagentDispatches(ring, { limit: 'nope' }).length, 5)
})

test('subagent-dispatches 端点：seam 记录 routed/explicit 两态、按父会话回合过滤、功能门与 disposer 后停止记录', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-dispatches-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['cpa', 'CPA', ['gpt-5.6-luna']], ['deepseek-official', 'DeepSeek', ['deepseek-v4-flash']]])
  llm.setModelInfo('cpa', 'gpt-5.6-luna', { id: 'gpt-5.6-luna', name: 'Luna', reasoning: { efforts: [{ id: 'xhigh', name: 'XHigh' }], defaultEffort: 'xhigh' } })
  const agentDefaultModel = { currentSelection: () => ({ provider: 'opencode-go', model: 'deepseek-v4-flash' }) }
  let emitCreated
  const { registry } = fakeSubagents((agent) => emitCreated?.(agent))
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm, agentDefaultModel }, env: { DSH_HOME: dshHome } })
  emitCreated = (agent) => { void host.fire('agent/created', { agent }) }
  const parentWithTurn = { session: { id: 'parent-1', events: [{ type: 'tool/call', data: { turn: 2, step: 0 } }] } }

  // 功能关闭：记录与端点都门住。
  await host.updateFeatureSettings({ subagentRoute: false })
  await registry.start('spawn', { label: 'disabled', parent: parentWithTurn })
  assert.deepEqual(await host.handler('subagent-dispatches', {}), { ok: false, error: 'feature-disabled' })
  await host.updateFeatureSettings({ subagentRoute: true })

  const controller = new AbortController()
  const cursor = (await host.handler('subagent-dispatches', { parentId: 'parent-1' })).value.revision
  const wait = (parentId, revision) => host.rawHandler('subagent-dispatch-wait', { parentId, revision }, controller.signal)
  const pending = wait('parent-1', cursor)
  const other = wait('parent-other', cursor)
  // custom 路由注入：记录 source=routed + effort + turn。
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'xhigh' })
  await registry.start('spawn', { label: 'a', parent: parentWithTurn })
  assert.equal((await pending).value.changed, true)
  assert.equal((await wait('parent-1', cursor)).value.changed, true, 'change before subscribe is not lost')
  controller.abort()
  assert.equal((await other).ok, false, 'other parents stay asleep until cancelled')
  let snapshot = await host.handler('subagent-dispatches', { parentId: 'parent-1' })
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.value.records.length, 1)
  const routed = snapshot.value.records[0]
  assert.equal(routed.provider, 'cpa')
  assert.equal(routed.model, 'gpt-5.6-luna')
  assert.equal(routed.reasoningEffort, 'xhigh')
  assert.equal(routed.source, 'routed')
  assert.equal(routed.turn, 2)
  assert.equal(routed.parentId, 'parent-1')
  assert.equal(routed.childId, 'agent-3')

  const child = { id: routed.childId, inheritedEventCount: 5 }
  const append = (seq, type, time, data = {}) => host.emit('session/event', child, { seq, type, time, data })
  const usage = { inputTokens: 13, outputTokens: 7, cacheReadTokens: 10 }
  append(3, 'assistant/message', 500, { usage })
  append(5, 'turn/start', 1000)
  append(6, 'assistant/message', 1300, { usage })
  append(7, 'turn/end', 2500, { reason: { kind: 'completed' } })
  const resumeController = new AbortController()
  const resumed = host.rawHandler('subagent-dispatch-wait', { parentId: 'parent-1', revision: snapshot.value.revision }, resumeController.signal)
  append(8, 'turn/start', 10000)
  assert.equal((await resumed).value.changed, true, 'a resumed child wakes idle detail subscriptions')
  const metrics = async () => (await host.handler('subagent-dispatches', { parentId: 'parent-1' })).value.records[0]
  assert.equal((await metrics()).status, 'running')
  append(9, 'assistant/message', 10100, { usage: { ...usage, totalTokens: 21 } })
  append(10, 'turn/end', 10500, { reason: { kind: 'error' } })
  const finished = await metrics()
  assert.equal(finished.elapsedMs, 2000)
  assert.equal(finished.status, 'error')
  assert.equal(finished.inputTokens, 26)
  assert.equal(finished.outputTokens, 14)
  assert.equal(finished.totalTokens, 41)

  // 显式路由（未注入）：source=explicit。
  await registry.start('spawn', { label: 'b', parent: parentWithTurn, agentOptions: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' } })
  snapshot = await host.handler('subagent-dispatches', { parentId: 'parent-1' })
  assert.equal(snapshot.value.records.length, 2)
  assert.equal(snapshot.value.records[0].source, 'explicit')
  assert.equal(snapshot.value.records[0].provider, 'deepseek-official')
  assert.equal(snapshot.value.records[0].reasoningEffort, 'high')

  // 功能关闭期间的派生没有记录（门住时 dispatch 无注入且不建上下文）。
  snapshot = await host.handler('subagent-dispatches', { parentId: 'parent-1' })
  assert.equal(snapshot.value.records.length, 2)

  // 过滤：无关父会话 / turn 命中 / turn 未命中。
  snapshot = await host.handler('subagent-dispatches', { parentId: 'parent-other' })
  assert.equal(snapshot.value.records.length, 0)
  snapshot = await host.handler('subagent-dispatches', { parentId: 'parent-1', turn: 2 })
  assert.equal(snapshot.value.records.length, 2)
  snapshot = await host.handler('subagent-dispatches', { parentId: 'parent-1', turn: 99 })
  assert.equal(snapshot.value.records.length, 0)

  // disposer 后 seam 还原、监听摘除：不再新增记录，已有记录仍可读。
  host.dispose()
  await registry.start('spawn', { label: 'c', parent: parentWithTurn })
  const afterDispose = await host.handler('subagent-dispatches', { parentId: 'parent-1' })
  assert.equal(afterDispose.value.records.length, 2)
})

test('subagent-route-save：回退列表白名单校验、持久化与 follow 快照回读', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-fallback-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash', 'deepseek-v4-pro']], ['cpa', 'CPA', ['gpt-5.6-sol']]])
  llm.setModelInfo('deepseek-official', 'deepseek-v4-flash', { provider: 'deepseek-official', id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } })
  const host = createHost({ featureSettings: {}, services: { subagents: fakeSubagents().registry, llm }, env: { DSH_HOME: dshHome } })

  // follow + 回退默认值：列表外条目整体拒绝（fail-closed）。
  assert.equal((await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'nope', model: 'x' }] })).error, 'invalid-fallback-route')
  assert.equal((await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max' }] })).error, 'invalid-fallback-route')
  // custom 需主路由有效；回退与主路由同闸，effort 复核。
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom', provider: 'nope', model: 'x', fallbacks: [{ provider: 'cpa', model: 'gpt-5.6-sol' }] })).error, 'invalid-model-route')
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', fallbacks: [{ provider: 'cpa', model: 'gpt-5.6-sol', reasoningEffort: 'max' }] })).error, 'invalid-fallback-route')

  // follow + 合法回退（含 effort）落盘并可回读；重复条目去重。
  const saved = await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' }, { provider: 'cpa', model: 'gpt-5.6-sol' }, { provider: 'cpa', model: 'gpt-5.6-sol' }] })
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.fallbacks, [
    { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' },
    { provider: 'cpa', model: 'gpt-5.6-sol' },
  ])
  const raw = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(raw, { version: 1, mode: 'follow', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' }, { provider: 'cpa', model: 'gpt-5.6-sol' }] })
  const snapshot = await host.handler('subagent-route', {})
  assert.equal(snapshot.value.mode, 'follow')
  assert.deepEqual(snapshot.value.fallbacks, [{ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' }, { provider: 'cpa', model: 'gpt-5.6-sol' }])

  // 重存 follow 不带回退 → 落盘清掉 fallbacks 字段。
  await host.handler('subagent-route-save', { mode: 'follow' })
  const after = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(after, { version: 1, mode: 'follow' })

  // custom + 回退：主路由与回退并存；inherit 保留草稿（主路由 + 回退原样留在盘上，不生效）。
  const customSaved = await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-pro', fallbacks: [{ provider: 'cpa', model: 'gpt-5.6-sol' }] })
  assert.equal(customSaved.ok, true)
  assert.equal(customSaved.mode, 'custom')
  assert.deepEqual(customSaved.fallbacks, [{ provider: 'cpa', model: 'gpt-5.6-sol' }])
  await host.handler('subagent-route-save', { mode: 'inherit' })
  const rawInherit = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(rawInherit, { version: 1, mode: 'inherit', provider: 'deepseek-official', model: 'deepseek-v4-pro', fallbacks: [{ provider: 'cpa', model: 'gpt-5.6-sol' }] })
  // 重启后回读 follow+custom 的持久化回退。
  await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-flash' }] })
  const rebooted = createHost({ featureSettings: {}, services: { subagents: fakeSubagents().registry, llm }, env: { DSH_HOME: dshHome } })
  const rebootedSnapshot = await rebooted.handler('subagent-route', {})
  assert.deepEqual(rebootedSnapshot.value.fallbacks, [{ provider: 'deepseek-official', model: 'deepseek-v4-flash' }])
})

test('subagent-route seam：回退链路——follow 父路由不可路由落到回退；custom 落盘回退同理', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-seam-fallback-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  // 预写 custom 配置（绕过 API 白名单闸）：主路由不在 llm 清单、首回退也不可路由 → 落到带 effort 的第二回退。
  await writeFile(join(dshHome, 'dsh-service-subagent-route.json'), JSON.stringify({
    version: 1, mode: 'custom', provider: 'not-installed', model: 'm',
    fallbacks: [
      { provider: 'not-installed-2', model: 'x' },
      { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high' },
    ],
  }), { mode: 0o600 })
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash', 'deepseek-v4-pro']]])
  llm.setModelInfo('deepseek-official', 'deepseek-v4-pro', { provider: 'deepseek-official', id: 'deepseek-v4-pro', name: 'Pro', reasoning: { efforts: [{ id: 'high', name: 'High' }] } })
  const { registry, calls } = fakeSubagents()
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  // 配置异步加载：await 一次快照确保 subagentRouteConfig 已从磁盘就位再派生。
  await host.handler('subagent-route', {})

  // custom：主路由与首回退均不可路由 → 顺序落到第二回退（effort 由候选透传，绑定路径与主路由同）。
  await registry.start('spawn', { label: 'a', parent: {} })
  assert.deepEqual(calls[0].request.agentOptions, { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high' })

  // follow + 回退：父路由的渠道已卸载 → 注入回退[0]。
  await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-flash' }] })
  await registry.start('spawn', { label: 'b', parent: { session: { requestHeader: () => ({ config: { provider: 'cpa', model: 'gpt-5.6-sol' } }) } } })
  assert.deepEqual(calls[1].request.agentOptions, { provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  host.dispose()
})

test('subagent-route：官方默认与手选独立读取，故障不阻断路由或暴露授权列表', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-service-model-policy-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const selection = { defaultRoute: () => ({ provider: 'demo', model: 'fixed' }), allowedRoutes: () => undefined }
  const host = createHost({ services: { subagentModelSelection: selection }, env: { DSH_HOME: home } })
  t.after(() => host.dispose())
  const policy = async () => (await host.handler('subagent-route', {})).value.hostPolicy
  assert.deepEqual(await policy(), { canChoose: false, defaultModel: 'demo/fixed' })
  selection.defaultRoute = () => undefined
  selection.allowedRoutes = () => []
  assert.deepEqual(await policy(), { canChoose: true, defaultModel: null })
  selection.allowedRoutes = () => { throw new Error('invalid settings') }
  assert.deepEqual(await policy(), { defaultModel: null })
  selection.defaultRoute = selection.allowedRoutes
  assert.equal(await policy(), undefined)
})

test('subagent-route-save：llm 缺席时带回退的 follow 保存被拒（llm-unavailable）', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-fallback-bare-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome } })
  assert.equal((await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'x', model: 'y' }] })).error, 'llm-unavailable')
  assert.equal((await host.handler('subagent-route-save', { mode: 'follow' })).ok, true)
})

test('subagent-route：宿主无 subagents/llm 服务时 available=false、模型清单为空、custom 保存被拒', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-bare-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome } })
  const snapshot = await host.handler('subagent-route', {})
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.value.available, false)
  assert.equal(snapshot.value.mode, 'inherit')
  assert.deepEqual(snapshot.value.models, [])
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom', provider: 'p', model: 'm' })).error, 'llm-unavailable')
  // follow 不需要 llm 目录，允许保存。
  assert.equal((await host.handler('subagent-route-save', { mode: 'follow' })).ok, true)
})

test('publicSubagentReasoning：把 adapter reasoning metadata 裁剪成安全普通 JSON', () => {
  assert.equal(publicSubagentReasoning(null), undefined)
  assert.equal(publicSubagentReasoning('x'), undefined)
  assert.equal(publicSubagentReasoning({}), undefined)
  assert.equal(publicSubagentReasoning({ efforts: [] }), undefined)
  assert.deepEqual(publicSubagentReasoning({
    efforts: [{ id: 'low', name: 'Low' }, { id: 'low', name: 'Duplicate' }, { id: '', name: 'empty' }, 42, { id: 'high', name: 'High', description: 'More deliberate' }],
    defaultEffort: 'low',
  }), { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High', description: 'More deliberate' }], defaultEffort: 'low' })
  // name 缺失回退 id；非空 description 保留。
  assert.deepEqual(publicSubagentReasoning({ efforts: [{ id: 'x', name: '' }, { id: 'y', name: 'Y', description: '' }] }), { efforts: [{ id: 'x', name: 'x' }, { id: 'y', name: 'Y' }] })
  // 只有 defaultEffort 时返回它。
  assert.deepEqual(publicSubagentReasoning({ defaultEffort: 'low' }), { defaultEffort: 'low' })
})

test('parseSubagentRouteText：version-1 带/不带 reasoningEffort 解析，空值与非字符串不保留', () => {
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: 'p', model: 'm' })), { version: 1, mode: 'custom', provider: 'p', model: 'm' })
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: 'p', model: 'm', reasoningEffort: 'low' })), { version: 1, mode: 'custom', provider: 'p', model: 'm', reasoningEffort: 'low' })
  // 空白/空字符串不保留；非字符串忽略。
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: 'p', model: 'm', reasoningEffort: '  ' })), { version: 1, mode: 'custom', provider: 'p', model: 'm' })
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: 'p', model: 'm', reasoningEffort: 7 })), { version: 1, mode: 'custom', provider: 'p', model: 'm' })
})

test('resolveSubagentInjection：custom 附带 reasoningEffort，inherit/follow 不携带', () => {
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'p', model: 'm', reasoningEffort: 'low' }, { isRoutable: () => true }), { provider: 'p', model: 'm', reasoningEffort: 'low' })
  // 空 reasoningEffort 不携带。
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'p', model: 'm', reasoningEffort: '' }, { isRoutable: () => true }), { provider: 'p', model: 'm' })
  // follow 只带 provider/model，不设置 reasoningEffort。
  const parent = { session: { requestHeader: () => ({ config: { provider: 'a', model: 'b' } }) } }
  assert.deepEqual(resolveSubagentInjection({ parent }, { mode: 'follow' }, { readParentHeader: (p) => p?.session?.requestHeader?.()?.config }), { provider: 'a', model: 'b' })
})

test('subagent-route：快照返回精确模型 reasoning metadata；保存校验等级、空值不持久化、跨重启恢复、切换模式保留草稿', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-reasoning-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash']]])
  llm.setModelInfo('deepseek-official', 'deepseek-v4-flash', { id: 'deepseek-v4-flash', name: 'Model A', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High', description: 'More deliberate' }], defaultEffort: 'low' } })
  const host = createHost({ featureSettings: {}, services: { subagents: fakeSubagents().registry, llm }, env: { DSH_HOME: dshHome } })

  const snap = await host.handler('subagent-route', {})
  assert.equal(snap.ok, true)
  const modelEntry = snap.value.models.find((item) => item.provider === 'deepseek-official' && item.id === 'deepseek-v4-flash')
  assert.deepEqual(modelEntry.reasoning, { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High', description: 'More deliberate' }], defaultEffort: 'low' })

  // 保存支持等级。
  const saved = await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })
  assert.deepEqual(saved, { ok: true, mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })

  // 空值代表「使用模型默认」→ 不持久化。
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: '' })
  const emptySnap = await host.handler('subagent-route', {})
  assert.equal(emptySnap.value.reasoningEffort, undefined)

  // 再次保存支持等级，跨重启恢复。
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' })
  const rebooted = createHost({ featureSettings: {}, services: { subagents: fakeSubagents().registry, llm }, env: { DSH_HOME: dshHome } })
  const restored = await rebooted.handler('subagent-route', {})
  assert.equal(restored.value.mode, 'custom')
  assert.equal(restored.value.reasoningEffort, 'low')

  // 不支持 / 非字符串。
  assert.equal((await rebooted.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'nope' })).error, 'invalid-reasoning-effort')
  assert.equal((await rebooted.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 5 })).error, 'invalid-reasoning-effort')

  // follow 保留 reasoningEffort 草稿（不生效，切回 custom 即恢复）。
  await rebooted.handler('subagent-route-save', { mode: 'follow' })
  const afterFollow = await rebooted.handler('subagent-route', {})
  assert.equal(afterFollow.value.mode, 'follow')
  assert.equal(afterFollow.value.reasoningEffort, 'low')

  // inherit 同样保留完整草稿（provider/model/reasoningEffort）。
  await rebooted.handler('subagent-route-save', { mode: 'inherit' })
  const raw = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(raw, { version: 1, mode: 'inherit', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' })
})

test('subagent-route：Custom 把 reasoningEffort 注入首个 agent/request，已建立值/显式路由/功能关闭不覆盖', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-inject-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash']]])
  llm.setModelInfo('deepseek-official', 'deepseek-v4-flash', { id: 'deepseek-v4-flash', name: 'Model A', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } })
  let emitCreated
  const { registry, createdAgents } = fakeSubagents((agent) => emitCreated?.(agent))
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  emitCreated = (agent) => { void host.fire('agent/created', { agent }) }

  await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })

  // 普通派生（无显式 provider/model）：provider/model/reasoningEffort 一并写进 AgentOptions
  // （0.2.2-alpha.2 起这是唯一受支持的等级注入面；旧宿主仍由首请求 waterfall 补标兜底）。
  await registry.start('spawn', { label: 'a', parent: {} })
  assert.deepEqual(createdAgents[0].options, { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })
  const proposal = await host.fire('agent/request', { agent: createdAgents[0] }, async () => ({ provider: 'deepseek-official', model: 'deepseek-v4-flash' }))
  assert.deepEqual(proposal, { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })

  // proposal 已自带 reasoningEffort → 不覆盖，且绑定视为已消费。
  const owned = await host.fire('agent/request', { agent: createdAgents[0] }, async () => ({ provider: 'p', model: 'm', reasoningEffort: 'low' }))
  assert.equal(owned.reasoningEffort, 'low')

  // 绑定已在首个请求结算后消费：后续 waterfall 不再补标（即使 proposal 缺该字段）。
  const subsequent = await host.fire('agent/request', { agent: createdAgents[0] }, async () => ({ provider: 'p', model: 'm' }))
  assert.equal(subsequent.reasoningEffort, undefined)

  // 显式 provider/model：seam 不注入，也无 reasoningEffort 绑定。
  await registry.start('spawn', { label: 'b', parent: {}, agentOptions: { provider: 'cpa', model: 'gpt-5.6-sol' } })
  const explicitProposal = await host.fire('agent/request', { agent: createdAgents[1] }, async () => ({ provider: 'cpa', model: 'gpt-5.6-sol' }))
  assert.equal(explicitProposal.reasoningEffort, undefined)

  // 功能关闭：seam 不注入 provider/model，request listener 也不注入 reasoningEffort。
  await host.updateFeatureSettings({ subagentRoute: false })
  await registry.start('spawn', { label: 'c', parent: {} })
  assert.deepEqual(createdAgents[2].options, {})
  const disabledProposal = await host.fire('agent/request', { agent: createdAgents[2] }, async () => ({ provider: 'p', model: 'm' }))
  assert.equal(disabledProposal.reasoningEffort, undefined)
})

test('subagent-route：等级随 proposal 实际目标模型运行时复审——漂移丢弃、判定失败 fail-open、绑定不复活', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-revalidate-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash']]])
  llm.setModelInfo('deepseek-official', 'deepseek-v4-flash', { id: 'deepseek-v4-flash', name: 'Model A', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } })
  let emitCreated
  const { registry, createdAgents } = fakeSubagents((agent) => emitCreated?.(agent))
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  emitCreated = (agent) => { void host.fire('agent/created', { agent }) }
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })
  await registry.start('spawn', { label: 'a', parent: {} })

  // 元数据漂移：请求实际路由到的模型不再声明该等级 → 按复审结果丢弃，不影响派生本身。
  llm.setModelInfo('deepseek-official', 'deepseek-v3', { id: 'deepseek-v3', name: 'Model B', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } })
  const drifted = await host.fire('agent/request', { agent: createdAgents[0] }, async () => ({ provider: 'deepseek-official', model: 'deepseek-v3' }))
  assert.equal(drifted.reasoningEffort, undefined)
  // 同一 agent 的绑定已随首请求消费。
  const again = await host.fire('agent/request', { agent: createdAgents[0] }, async () => ({ provider: 'deepseek-official', model: 'deepseek-v4-flash' }))
  assert.equal(again.reasoningEffort, undefined)

  // 无法判定（resolveModelInfo 失败）→ fail-open 放行，保持注入行为。
  llm.resolveModelInfo = () => Promise.reject(new Error('adapter offline'))
  await registry.start('spawn', { label: 'b', parent: {} })
  const degraded = await host.fire('agent/request', { agent: createdAgents[1] }, async () => ({ provider: 'deepseek-official', model: 'deepseek-v4-flash' }))
  assert.equal(degraded.reasoningEffort, 'high')
})
