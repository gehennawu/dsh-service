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

// ── 会话管理（v0.35）───────────────────────────────────────────────

function sessionManagerServices() {
  const eventsBySession = {
    'session-alpha': [
      { seq: 0, type: 'session/created', time: 1000, data: {} },
      { seq: 1, type: 'user/message', time: 1001, data: { content: [{ type: 'text', text: '你好，帮我查一下' }] } },
      { seq: 2, type: 'assistant/message', time: 1002, data: { message: { content: [{ type: 'text', text: '好的，正在查询' }] } } },
      { seq: 3, type: 'tool/call', time: 1003, data: { name: 'bash', arguments: '{"command":"ls"}' } },
      { seq: 4, type: 'tool/result', time: 1004, data: { message: { content: [{ type: 'text', text: 'output' }] } } },
      { seq: 5, type: 'assistant/message', time: 1005, data: { message: { content: [{ type: 'text', text: '查询完成：余额充足' }] } } },
    ],
    'session-beta': [
      { seq: 0, type: 'user/message', time: 2000, data: { content: [{ type: 'text', text: 'alpha 测试会话' }] } },
    ],
  }
  const headers = {
    'session-alpha': { id: 'session-alpha', createdAt: 1000, cwd: '/workspace' },
    'session-beta': { id: 'session-beta', createdAt: 2000, cwd: '/workspace/projects' },
  }
  const persistence = {
    supportsRawArtifacts: true,
    locate(meta) {
      return { kind: 'jsonl', path: `/sessions-root/${encodeURIComponent(meta.cwd ?? '_no-cwd')}/${meta.id}/session.jsonl` }
    },
  }
  const sessionQuery = {
    async listSessions() {
      return [
        { header: { ...headers['session-alpha'] }, live: true, persisted: true },
        { header: { ...headers['session-beta'] }, live: false, persisted: true },
      ]
    },
    async readSession(id) {
      const events = eventsBySession[id]
      if (events === undefined) {
        const error = new Error(`session '${id}' not found`)
        error.code = 'SESSION_QUERY_NOT_FOUND'
        throw error
      }
      return { session: { ...headers[id] }, events: events.map((event) => ({ ...event })) }
    },
    async readTitleSnapshots(ids) {
      return ids.map((sessionId) => ({
        sessionId,
        status: 'fulfilled',
        value: { session: headers[sessionId], title: { title: `标题-${sessionId}` } },
      }))
    },
    async filterEvents(sessionId, filters) {
      const textFilter = filters.find((filter) => filter.kind === 'text')
      if (textFilter === undefined) return []
      const query = textFilter.text.trim().toLowerCase()
      return (eventsBySession[sessionId] ?? [])
        .filter((event) => JSON.stringify(event).toLowerCase().includes(query))
        .map((event) => ({
          seq: event.seq,
          type: event.type,
          time: event.time,
          surface: 'current',
          sessionId,
          text: event.data?.content?.[0]?.text ?? '',
        }))
    },
  }
  const workspaceRegistry = {
    archivedSessionIds: ['session-beta'],
    async archiveSession(id) {
      if (id === 'session-missing') {
        const error = new Error('cannot archive unknown session')
        error.name = 'WorkspaceUnknownSessionError'
        throw error
      }
      if (!this.archivedSessionIds.includes(id)) this.archivedSessionIds = [...this.archivedSessionIds, id]
    },
  }
  const sessions = {
    get(id) {
      return id === 'session-alpha' ? { id } : undefined
    },
  }
  return { sessionQuery, persistence, workspaceRegistry, sessions, headers, eventsBySession, persistence }
}

test('session management list merges live/cold sessions, archive marks, titles, and deleted filter (no eager sizes)', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  // v0.36：列表不下发体积（体积走 sessions-bytes 懒加载），因此无需构造会话目录。
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions }, env: { DSH_HOME: dshHome } })
  const result = await handler('sessions-list', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.available, true)
  const byId = new Map(result.value.items.map((item) => [item.id, item]))
  assert.equal(byId.size, 2)
  assert.equal(byId.get('session-alpha').live, true)
  assert.equal(byId.get('session-alpha').archived, false)
  assert.equal(byId.get('session-alpha').title, '标题-session-alpha')
  assert.equal(byId.get('session-beta').live, false)
  assert.equal(byId.get('session-beta').archived, true)
  assert.equal(byId.get('session-beta').title, '标题-session-beta')
  assert.equal(byId.get('session-beta').bytes, undefined, 'list items carry no size field — sizes are lazy-loaded')
  assert.deepEqual(result.value.archivedIds, ['session-beta'])
  assert.deepEqual(result.value.deleted, [])

  // v0.35 用户反馈：默认视图只拉归档 scope——只回归档条目，不逐会话扫描。
  const archivedResult = await handler('sessions-list', { scope: 'archived' })
  assert.equal(archivedResult.ok, true)
  assert.deepEqual(archivedResult.value.items.map((item) => item.id), ['session-beta'])
  assert.deepEqual(archivedResult.value.archivedIds, ['session-beta'])

  // deleted scope 只回已删除记录（不含会话条目）。
  const deletedResult = await handler('sessions-list', { scope: 'deleted' })
  assert.equal(deletedResult.ok, true)
  assert.deepEqual(deletedResult.value.items, [])
  assert.deepEqual(deletedResult.value.deleted, [])
  const unknownScope = await handler('sessions-list', { scope: 'bogus' })
  assert.deepEqual(unknownScope.value.items.map((item) => item.id), ['session-beta', 'session-alpha'], 'unknown scope falls back to full list (created desc)')
})

test('session management list marks subagent sessions via origin with delegationDepth fallback', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-subagent-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  // 官方 SessionHeader 字段语义（装机包 dsh-session 核实）：origin='subagent' 为产品分类，
  // delegationDepth>0 为派生深度兜底；parentSession 只是 fork 血统（普通 fork 也写），不算子代理。
  const sessionQuery = {
    async listSessions() {
      return [
        { header: { id: 'session-origin', createdAt: 4000, cwd: '/workspace', origin: 'subagent', parentSession: 'session-top' }, live: false, persisted: true },
        { header: { id: 'session-depth', createdAt: 3000, cwd: '/workspace', delegationDepth: 2 }, live: false, persisted: true },
        { header: { id: 'session-fork', createdAt: 2000, cwd: '/workspace', parentSession: 'session-other' }, live: false, persisted: true },
        { header: { id: 'session-top', createdAt: 1000, cwd: '/workspace' }, live: true, persisted: true },
      ]
    },
    async readTitleSnapshots(ids) {
      return ids.map((sessionId) => ({ sessionId, status: 'fulfilled', value: { session: { id: sessionId }, title: { title: `标题-${sessionId}` } } }))
    },
  }
  const { handler } = createHost({ services: { sessionQuery, workspaceRegistry: { archivedSessionIds: [] } }, env: { DSH_HOME: dshHome } })
  const result = await handler('sessions-list', {})
  assert.equal(result.ok, true)
  const byId = new Map(result.value.items.map((item) => [item.id, item]))
  assert.equal(byId.size, 4)
  assert.equal(byId.get('session-origin').subagent, true, "origin='subagent' marks a subagent session")
  assert.equal(byId.get('session-depth').subagent, true, 'delegationDepth>0 alone also marks a subagent session (legacy-log fallback)')
  assert.equal(byId.get('session-fork').subagent, false, 'fork lineage (parentSession only) is not a subagent')
  assert.equal(byId.get('session-top').subagent, false, 'top-level sessions are not subagents')
})

test('session management sizes are lazy-loaded, cached in-process and reusable without restart', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-bytes-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const baseListSessions = services.sessionQuery.listSessions
  services.sessionQuery.listSessions = async () => [
    ...(await baseListSessions()),
    { header: { id: 'session-orphan', createdAt: 500, cwd: '/workspace/missing' }, live: false, persisted: true },
  ]
  // 真实目录：alpha（live 也有目录）+ beta（冷+归档），另有一个列表中存在但目录缺失的 orphan。
  const alphaDir = join(dshHome, 'sessions-root', 'session-alpha')
  const betaDir = join(dshHome, 'sessions-root', 'session-beta')
  await mkdir(alphaDir, { recursive: true })
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(alphaDir, 'session.jsonl'), '{"seq":0}\n') // 10 字节
  await writeFile(join(betaDir, 'session.jsonl'), '{"seq":0}\n{"seq":1}\n') // 20 字节
  const persistence = {
    locate(meta) { return { kind: 'jsonl', path: join(dshHome, 'sessions-root', meta.id, 'session.jsonl') } },
  }
  const { handler } = createHost({
    services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions, sessionPersistence: persistence },
    env: { DSH_HOME: dshHome },
  })

  // 第一次：缺缓存 → listSessions 定位 + 逐目录 stat；未知会话返回 null。
  const first = await handler('sessions-bytes', { ids: ['session-beta', 'session-alpha', 'session-orphan', 'session-missing', 'session-beta'] })
  assert.equal(first.ok, true)
  assert.equal(first.value.bytes['session-beta'], 20)
  assert.equal(first.value.bytes['session-alpha'], 10)
  assert.equal(first.value.bytes['session-orphan'], null, 'listed session with a missing archive returns null')
  assert.equal(first.value.bytes['session-missing'], null, 'unknown session returns null (not cached)')
  await rm(betaDir, { recursive: true, force: true })
  const missingArchive = await handler('sessions-bytes', { ids: ['session-beta'] })
  assert.equal(missingArchive.value.bytes['session-beta'], 20, 'a previously cached archive size remains available until invalidated')

  // 第二次：同一宿主实例（不重启）→ 全命中缓存，零 listSessions、零磁盘访问。
  const originalListSessions = services.sessionQuery.listSessions
  let listSessionsCalls = 0
  services.sessionQuery.listSessions = async (...args) => {
    listSessionsCalls += 1
    return originalListSessions(...args)
  }
  const second = await handler('sessions-bytes', { ids: ['session-beta', 'session-alpha'] })
  assert.equal(second.ok, true)
  assert.equal(second.value.bytes['session-beta'], 20, 'cached size returned')
  assert.equal(second.value.bytes['session-alpha'], 10, 'cached size returned')
  assert.equal(listSessionsCalls, 0, 'cache hits skip the listSessions scan entirely')

  // 只对未命中的 id 才查（半命中）：beta 已有缓存，missing 未缓存 → 一次 listSessions。
  const third = await handler('sessions-bytes', { ids: ['session-beta', 'session-missing'] })
  assert.equal(third.ok, true)
  assert.equal(third.value.bytes['session-beta'], 20)
  assert.equal(third.value.bytes['session-missing'], null)
  assert.equal(listSessionsCalls, 1, 'partial hit performs one listSessions for the miss only')

  // payload 校验：非数组 / 空数组拒绝，id 去重且只收字符串。
  assert.deepEqual(await handler('sessions-bytes', { ids: 'nope' }), { ok: false, error: 'invalid-session-ids' })
  assert.deepEqual(await handler('sessions-bytes', { ids: [] }), { ok: false, error: 'invalid-session-ids' })
  const mixed = await handler('sessions-bytes', { ids: ['session-beta', 7, '', 'session-beta'] })
  assert.equal(mixed.ok, true)
  assert.deepEqual(Object.keys(mixed.value.bytes), ['session-beta'])
})

test('usage reads keep the committed snapshot while concurrent refresh callers share one transaction', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-flight-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  let unblock
  let entered
  const gate = new Promise(resolve => { unblock = resolve })
  const started = new Promise(resolve => { entered = resolve })
  let blocked = false
  let revision = 'r1'
  let reads = 0
  const now = Date.now()
  const persistence = {
    list: async () => [{ header: { id: 'one', cwd: '/fixture' }, revision }],
    async readFrom(id, offset) {
      reads += 1
      if (blocked) { entered(); await gate }
      return { events: [
        { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'test' } } } },
        { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 10 } } },
        ...(revision === 'r2' ? [{ type: 'assistant/message', seq: 2, time: now, data: { usage: { inputTokens: 20 } } }] : []),
      ].filter(event => event.seq >= offset) }
    },
  }
  const host = createHost({ env: { DSH_HOME: dshHome }, services: { sessionPersistence: persistence } })
  t.after(host.dispose)
  t.after(() => unblock())
  const first = (await host.handler('usage-refresh', {})).value
  blocked = true
  revision = 'r2'
  const pending = host.handler('usage-refresh', {})
  await started
  const concurrent = host.handler('usage-refresh', {})
  try { assert.deepEqual((await host.handler('usage', {})).value, first) }
  finally { unblock() }
  const [one, two] = await Promise.all([pending, concurrent])
  assert.deepEqual(one, two)
  assert.equal(one.value.totals.inputTokens, 30)
  assert.equal(reads, 2)
  assert.deepEqual((await host.handler('usage', {})).value, one.value)
})

test('usage refresh preserves committed totals on fold and global failures without losing retry offsets', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-atomic-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  let revision = 'r1'
  let malformed = false
  let failList = false
  let events = [
    { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'test' } } } },
    { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 10 } } },
  ]
  const offsets = []
  const persistence = {
    async list() { if (failList) throw new Error('storage-unavailable'); return [{ header: { id: 'one', cwd: '/fixture' }, revision }] },
    async open() { return { async read(offset) {
      offsets.push(offset)
      if (malformed) return { events: null }
      return { events: events.filter(event => event === null || event.seq >= offset) }
    }, async close() {} } },
  }
  const host = createHost({ env: { DSH_HOME: dshHome }, services: { sessionPersistence: persistence } })
  t.after(host.dispose)
  const first = (await host.handler('usage-refresh', {})).value
  revision = 'r2'
  events.push({ type: 'assistant/message', seq: 2, time: now, data: { usage: { inputTokens: 20 } } }, null)
  const partial = await host.handler('usage-refresh', {})
  assert.equal(partial.ok, true)
  assert.equal(partial.value.totals.inputTokens, 10, 'partially folded events must not pollute cached totals')
  assert.equal(partial.value.failedSessions[0].code, 'session-fold-failed')
  malformed = true
  const invalid = await host.handler('usage-refresh', {})
  assert.equal(invalid.value.failedSessions[0]?.code, 'session-read-failed', 'malformed read envelopes must not commit the revision as empty success')
  malformed = false
  events = events.filter(Boolean)
  failList = true
  assert.equal((await host.handler('usage-refresh', {})).ok, false)
  failList = false
  const beforeWrite = (await host.handler('usage', {})).value
  const target = join(dshHome, 'dsh-service-usage-index.json')
  const original = await readFile(target)
  await rm(target)
  await mkdir(target)
  assert.equal((await host.handler('usage-refresh', {})).ok, false, 'index rename failure is global')
  assert.deepEqual((await host.handler('usage', {})).value, beforeWrite, 'failed save does not publish memory cache')
  await rm(target, { recursive: true })
  await writeFile(target, original)
  const recovered = (await host.handler('usage-refresh', {})).value
  assert.equal(recovered.totals.inputTokens, 30)
  assert.deepEqual(recovered.failedSessions, [])
  assert.deepEqual(offsets, [0, 2, 2, 2, 2])
  assert.equal(first.totals.inputTokens, 10)
  const unavailable = createHost({ env: { DSH_HOME: dshHome } })
  t.after(unavailable.dispose)
  assert.equal((await unavailable.handler('usage-refresh', {})).ok, false)
  const incompatible = createHost({ env: { DSH_HOME: dshHome }, services: { sessionPersistence: { list: persistence.list } } })
  t.after(incompatible.dispose)
  assert.equal((await incompatible.handler('usage-refresh', {})).ok, false, 'missing persistence read API is a global service failure')
})

test('usage refresh isolates unreadable sessions, persists partial results, and retries unchanged failures', async (t) => {
  for (const phase of ['open', 'read', 'legacy']) await t.test(phase, async (t) => {
    const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-partial-'))
    t.after(() => rm(dshHome, { recursive: true, force: true }))
    const now = Date.now()
    let broken = true
    let ids = ['good-before', 'bad', 'good-after']
    let closes = 0
    const events = [
      { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'test' } } } },
      { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 10, outputTokens: 2 } } },
    ]
    const failure = new Error('@deepseek-ai/dsh-session-format-v0-to-v1 refuses this format v0 Session: user/message 8 source summary requires notice form; raw log: D:\\private\\session; token=secret-value')
    let revision = 'r1'
    const list = async () => ids.map(id => ({ header: { id, cwd: '/fixture' }, revision }))
    const read = async (id) => {
      if (id === 'bad' && broken) throw failure
      return { events }
    }
    const persistence = phase === 'legacy' ? { listSnapshots: list, readFrom: read } : {
      list,
      async open(id) {
        if (phase === 'open' && id === 'bad' && broken) throw failure
        return { read: () => read(id), inheritedEventCount: 0, close: async () => { closes += 1 } }
      },
    }
    const makeHost = () => {
      const host = createHost({ env: { DSH_HOME: dshHome }, services: { sessionPersistence: persistence } })
      t.after(host.dispose)
      return host
    }
    let host = makeHost()
    const first = await host.handler('usage-refresh', {})
    assert.equal(first.ok, true)
    assert.equal(first.value.totals.inputTokens, 20)
    assert.equal(first.value.successfulSessions, 2)
    assert.equal(first.value.indexedSessions, 2)
    assert.deepEqual(first.value.failedSessions.map(({ id, code, stale }) => ({ id, code, stale })), [{ id: 'bad', code: 'format-migration-failed', stale: false }])
    assert.doesNotMatch(JSON.stringify(first.value.failedSessions), /private|secret-value|raw log/)
    if (phase === 'read') assert.equal(closes, 3)
    host = makeHost()
    assert.deepEqual((await host.handler('usage', {})).value, first.value)
    broken = false
    const recovered = await host.handler('usage-refresh', {})
    assert.equal(recovered.value.totals.inputTokens, 30)
    assert.equal(recovered.value.successfulSessions, 3)
    assert.deepEqual(recovered.value.failedSessions, [])
    ids = ['good-before', 'good-after']
    const deleted = await host.handler('usage-refresh', {})
    // 保留策略：被删的 bad 其贡献留在索引里，总量不缩水，只单列 detached 计数。
    assert.equal(deleted.value.totals.inputTokens, 30)
    assert.equal(deleted.value.detachedSessions, 1)
    ids = ['bad']
    broken = true
    // 保留策略下条目不再因删除而消失，故这里必须靠 revision 变化逼出重读（旧版靠「删除后重加」）。
    revision = 'r2'
    const allFailed = (await host.handler('usage-refresh', {})).value
    assert.equal(allFailed.detachedSessions, 2, 'the two dropped sessions stay as detached history')
    assert.equal(allFailed.successfulSessions, 2)
    assert.equal(allFailed.failedSessions.length, 1)
    host = makeHost()
    assert.deepEqual((await host.handler('usage', {})).value, allFailed)
    ids = []
    const removedFailure = (await host.handler('usage-refresh', {})).value
    assert.deepEqual(removedFailure.failedSessions, [])
    assert.equal(removedFailure.detachedSessions, 3)
    // 全部会话删除后，历史用量仍然完整保留。
    assert.equal(removedFailure.totals.inputTokens, 30)
    assert.equal(removedFailure.indexedSessions, 3)
  })
})

test('usage refresh rides the 0.1.5 handle-shaped persistence: open/read/close, inherited cut, and error-safe close', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-handle-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const day = new Date(now).toLocaleDateString('en-CA')
  let revision = 'rev-1'
  let opens = 0
  let closes = 0
  let lastOffset
  let failReads = false
  let events = [
    { type: 'request/header', seq: 0, time: now - 2000, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } }, reason: 'initial' } },
    // 0.1.5 V3：系统提示词入史为 system/message——不进用量/错误折算。
    { type: 'system/message', seq: 1, time: now - 1900, data: { turn: 0, step: 0, message: { role: 'system', content: [{ type: 'text', text: 'be helpful' }] } } },
    { type: 'assistant/message', seq: 2, time: now - 1000, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 10 } } },
  ]
  const persistence = {
    list: async () => [{ header: { id: 'session-v3', version: 3, createdAt: now, cwd: '/workspace/project/src' }, revision }],
    async open(id, access) {
      assert.equal(id, 'session-v3')
      assert.equal(access, 'read')
      opens += 1
      return {
        inheritedEventCount: 0,
        async read(offset) {
          if (failReads) throw new Error('log-busy')
          lastOffset = offset
          return { eventState: 'shared-frozen', events: events.filter((event) => event.seq >= (offset ?? 0)) }
        },
        async close() { closes += 1 },
      }
    },
  }
  const { handler } = createHost({
    services: {
      sessionPersistence: persistence,
      workspaceRegistry: { list: () => [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }] },
    },
    env: { DSH_HOME: dshHome },
  })

  const first = await handler('usage-refresh', {})
  assert.equal(first.ok, true)
  assert.equal(first.value.indexedSessions, 1)
  assert.equal(opens, 1)
  assert.equal(closes, 1, 'the read handle is closed on the happy path')
  assert.equal(lastOffset, 0)
  assert.deepEqual(first.value.days[day].totals, {
    steps: 1,
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 300,
    cacheWriteTokens: 10,
    cacheHitRate: 300 / 410,
  })

  const unchanged = await handler('usage-refresh', {})
  assert.equal(unchanged.ok, true)
  assert.equal(opens, 1, 'unchanged revisions skip the handle entirely')

  revision = 'rev-2'
  events = events.concat([
    { type: 'assistant/message', seq: 3, time: now + 1, data: { turn: 1, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
  ])
  const resumed = await handler('usage-refresh', {})
  assert.equal(resumed.ok, true)
  assert.equal(opens, 2)
  assert.equal(lastOffset, 3, 'the incremental read resumes from lastSeq + 1')
  assert.deepEqual(resumed.value.days[day].totals.inputTokens, 110)

  // read 抛错隔离为部分成功，保留旧缓存，但 close 仍须执行。
  failReads = true
  revision = 'rev-3'
  const failed = await handler('usage-refresh', {})
  assert.equal(failed.ok, true)
  assert.equal(failed.value.successfulSessions, 0)
  assert.equal(failed.value.totals.inputTokens, 110)
  assert.equal(failed.value.failedSessions[0].stale, true)
  assert.equal(closes, 3, 'the read handle is closed even when the read rejects')
  failReads = false
  const recovered = await handler('usage-refresh', {})
  assert.equal(recovered.ok, true)
  assert.equal(recovered.value.indexedSessions, 1)

  // 诊断计数走 list()。
  const diagnostics = await handler('diagnostics', {})
  assert.equal(diagnostics.ok, true)
  assert.deepEqual(diagnostics.value.checks.find((check) => check.id === 'session-storage'), { id: 'session-storage', status: 'ok', detail: '1' })
})

test('session list titles ride the 0.1.5 list()-shaped persistence and stay revision-cached', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-titles-list-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const revisions = new Map([['session-alpha', 'rev-a'], ['session-beta', 'rev-b']])
  let titleCalls = 0
  let titleIds = []
  const sessionQuery = {
    async listSessions() {
      return [...revisions.keys()].map((id) => ({ header: { id, createdAt: 1000, cwd: '/workspace/projects' }, live: false, persisted: true }))
    },
    async readTitleSnapshots(ids) {
      titleCalls += 1
      titleIds = [...ids]
      return ids.map((sessionId) => ({ sessionId, status: 'fulfilled', value: { title: { title: `标题-${sessionId}` } } }))
    },
  }
  const sessionPersistence = {
    list: async () => [...revisions].map(([id, revision]) => ({ header: { id }, revision })),
  }
  const hostOptions = () => ({
    services: { sessionQuery, sessionPersistence, workspaceRegistry: { archivedSessionIds: [] }, sessions: { get: () => undefined } },
    env: { DSH_HOME: dshHome },
  })

  const first = createHost(hostOptions())
  const firstList = await first.handler('sessions-list', {})
  assert.equal(firstList.ok, true)
  assert.equal(titleCalls, 1)
  assert.deepEqual([...titleIds].sort(), ['session-alpha', 'session-beta'])

  const secondList = await first.handler('sessions-list', {})
  assert.equal(secondList.ok, true)
  assert.equal(titleCalls, 1, 'list() 提供的 revision 维持标题缓存命中')

  revisions.set('session-alpha', 'rev-a2')
  const thirdList = await first.handler('sessions-list', {})
  assert.equal(thirdList.ok, true)
  assert.equal(titleCalls, 2)
  assert.deepEqual(titleIds, ['session-alpha'])
})

test('session list titles are revision-cached, only refetched on change, and survive host restarts', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-titles-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const headers = {
    'session-alpha': { id: 'session-alpha', createdAt: 1000, cwd: '/workspace/projects' },
    'session-beta': { id: 'session-beta', createdAt: 900, cwd: '/workspace/projects' },
  }
  // readTitleSnapshots 在真实宿主里对每个冷会话全量解析整份日志——用计数器断言只按需发生。
  let titleCalls = 0
  let titleIds = []
  const revisions = new Map([['session-alpha', 'rev-a'], ['session-beta', 'rev-b']])
  const sessionQuery = {
    async listSessions() {
      return [
        { header: { ...headers['session-alpha'] }, live: false, persisted: true },
        { header: { ...headers['session-beta'] }, live: false, persisted: true },
      ]
    },
    async readTitleSnapshots(ids) {
      titleCalls += 1
      titleIds = [...ids]
      return ids.map((sessionId) => ({ sessionId, status: 'fulfilled', value: { title: { title: `标题-${sessionId}` } } }))
    },
  }
  const sessionPersistence = {
    async listSnapshots() {
      return [...revisions].map(([id, revision]) => ({ header: { id }, revision }))
    },
  }
  const hostOptions = () => ({
    services: { sessionQuery, sessionPersistence, workspaceRegistry: { archivedSessionIds: [] }, sessions: { get: () => undefined } },
    env: { DSH_HOME: dshHome },
  })

  // 首次：无缓存 → 一次全量标题拉取（2 ids），并携带当次 revision 入缓存。
  const first = createHost(hostOptions())
  const firstList = await first.handler('sessions-list', {})
  assert.equal(firstList.ok, true)
  assert.equal(titleCalls, 1)
  assert.deepEqual([...titleIds].sort(), ['session-alpha', 'session-beta'])
  assert.equal(firstList.value.items.find((item) => item.id === 'session-alpha').title, '标题-session-alpha')

  // 第二次：revision 未变 → 零整库日志重读，标题照常展示。
  const secondList = await first.handler('sessions-list', {})
  assert.equal(secondList.ok, true)
  assert.equal(titleCalls, 1, 'unchanged revisions skip the full-log title read entirely')
  assert.equal(secondList.value.items.find((item) => item.id === 'session-beta').title, '标题-session-beta', 'titles are served from cache')

  // revision 变更 → 只重读变更的那个会话。
  revisions.set('session-alpha', 'rev-a2')
  const thirdList = await first.handler('sessions-list', {})
  assert.equal(thirdList.ok, true)
  assert.equal(titleCalls, 2)
  assert.deepEqual(titleIds, ['session-alpha'], 'only the revision-changed session is refetched')

  // 等待落盘：磁盘缓存必须已含 rev-a2 再模拟宿主重启，避免写入竞态。
  const titlesFile = join(dshHome, 'dsh-service-session-titles.json')
  for (let i = 0; i < 200; i += 1) {
    try {
      const persisted = JSON.parse(await readFile(titlesFile, 'utf8'))
      if (persisted?.items?.['session-alpha']?.revision === 'rev-a2') break
    } catch (_) {}
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  // 宿主重启（同 DSH_HOME）：内存缓存已空，磁盘缓存 + revision 指纹命中 → 首个列表零重读。
  titleCalls = 0
  const restarted = createHost(hostOptions())
  const restartedList = await restarted.handler('sessions-list', {})
  assert.equal(restartedList.ok, true)
  assert.equal(titleCalls, 0, 'restart reuses the persisted title cache via stat revisions')
  assert.equal(restartedList.value.items.find((item) => item.id === 'session-alpha').title, '标题-session-alpha')
  assert.equal(restartedList.value.items.find((item) => item.id === 'session-beta').title, '标题-session-beta')
})

// 0.1.7-alpha.1 起历史会话的 revision = `${fileRevision}:${corpusHash}`（6 段），corpusHash 是
// 全语料 stat 摘要：任一会话有一次追加，全部历史会话的 revision 都变。若照原值比较，标题缓存
// 会被全局击穿（真机实测 129 条缓存仅 2 条命中，首次打开会话管理要对每个历史会话冷读整份日志）。
// 标题只取决于本会话自身事件，故比较剥掉尾部语料段；本会话文件一变仍然立刻失效。
test('historical four/five-segment titles survive an unrelated session append on 0.1.7 hosts', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-svc-titles-corpus-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const headers = {
    'session-alpha': { id: 'session-alpha', createdAt: 1000, cwd: '/workspace/projects' },
    'session-beta': { id: 'session-beta', createdAt: 900, cwd: '/workspace/projects' },
  }
  let titleCalls = 0
  let titleIds = []
  // 历史代际会话：身份 5 段 + 全局语料摘要 1 段。
  const fileIdentity = (n) => `1048638:${n}:75536:1789443278480986985:1789443278480986985`
  const revisions = new Map([
    ['session-alpha', `${fileIdentity(1)}:corpus-one`],
    ['session-beta', `${fileIdentity(2)}:corpus-one`],
  ])
  const sessionQuery = {
    async listSessions() {
      return [
        { header: { ...headers['session-alpha'] }, live: false, persisted: true },
        { header: { ...headers['session-beta'] }, live: false, persisted: true },
      ]
    },
    async readTitleSnapshots(ids) {
      titleCalls += 1
      titleIds = [...ids]
      return ids.map((sessionId) => ({ sessionId, status: 'fulfilled', value: { title: { title: `标题-${sessionId}` } } }))
    },
  }
  const sessionPersistence = {
    async listSnapshots() {
      return [...revisions].map(([id, revision]) => ({ header: { id }, revision }))
    },
  }
  const hostOptions = () => ({
    services: { sessionQuery, sessionPersistence, workspaceRegistry: { archivedSessionIds: [] }, sessions: { get: () => undefined } },
    env: { DSH_HOME: dshHome },
  })

  const host = createHost(hostOptions())
  const firstList = await host.handler('sessions-list', {})
  assert.equal(firstList.ok, true)
  assert.equal(titleCalls, 1, 'first listing reads every title once')

  // 另一个会话发生一次追加：语料摘要变化，两个历史会话的 revision 尾段全变。
  revisions.set('session-alpha', `${fileIdentity(1)}:corpus-two`)
  revisions.set('session-beta', `${fileIdentity(2)}:corpus-two`)
  const secondList = await host.handler('sessions-list', {})
  assert.equal(secondList.ok, true)
  assert.equal(titleCalls, 1, 'a corpus-wide hash change alone must not refetch any title')
  assert.equal(secondList.value.items.find((item) => item.id === 'session-alpha').title, '标题-session-alpha')
  assert.equal(secondList.value.items.find((item) => item.id === 'session-beta').title, '标题-session-beta')

  // 但本会话自身文件真的变了（身份 5 段变化）必须重读，且只重读它。
  revisions.set('session-beta', `${fileIdentity(9)}:corpus-two`)
  const thirdList = await host.handler('sessions-list', {})
  assert.equal(thirdList.ok, true)
  assert.equal(titleCalls, 2, 'the session whose own file changed is refetched')
  assert.deepEqual(titleIds, ['session-beta'], 'only the genuinely changed session is refetched')
})

// titleRevisionKey 是宿主半的公共路径，老版本同样会跑到，故必须证明它对
// 0.1.1-rc.2 ~ 0.1.6-alpha.2 的 revision 形状**零改动**：这些版本没有 corpus 段，
// 若归一误伤（例如把某个有意义的尾段当语料段剥掉），老宿主上会出现「会话变了却命中旧标题」。
// 形状取自各版本真实 npm 包源码：fileRevision 恒为 dev:ino:size:mtimeNs:ctimeNs 五段；
// 进程内 live 会话为 `memory:sessionPersistence:<n>` 三段（`this.name` 即服务名）。
test('titleRevisionKey leaves every pre-0.1.7 revision shape byte-identical', () => {
  // 老版本一文件身份 5 段（0.1.1-rc.2 ~ 0.1.6-alpha.2 实测源码一致）。
  const oldFile = '1048638:75536:1789443278480986985:1789443278480986985:123456789'
  assert.equal(titleRevisionKey(oldFile), oldFile, 'pre-0.1.7 file revision must pass through unchanged')
  // 进程内 live 令牌（三段，含服务名与自增计数）。
  for (const token of ['memory:sessionPersistence:1', 'memory:sessionPersistence:42']) {
    assert.equal(titleRevisionKey(token), token, 'in-memory token must pass through unchanged')
  }
  // 0.1.7 当前代际文件仍是 5 段，同样原样通过。
  assert.equal(titleRevisionKey(oldFile), oldFile)
  // 只有 0.1.7 历史代际的 6 段才剥尾段，且剥掉的必须只有第 6 段。
  const historical = `${oldFile}:02afc03b60685e445dda3424121af07a6b5b56398685ff52602e044a6a488106`
  assert.equal(titleRevisionKey(historical), oldFile, 'the corpus segment alone is stripped')
  // 非字符串与异常形状不做任何猜测（原样返回，交给调用方比较）。
  for (const odd of [undefined, null, 42, '', 'a:b', 'a:b:c:d:e:f:g', 'x:y:z:w:v:u:t:s']) {
    assert.equal(titleRevisionKey(odd), odd, `unexpected shape must be returned as-is: ${String(odd)}`)
  }
})

test('session event text matches the official semantic extractor contract, minus folded tool traffic', () => {
  const cases = [
    { type: 'user/message', data: { content: [{ type: 'text', text: ' first ' }, { type: 'reasoning', text: 'hidden' }, { type: 'text', text: 'second' }] } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'bash', arguments: '{"command":"pwd"}' }, { type: 'tool-result', content: [{ type: 'text', text: 'done' }] }] } } },
    { type: 'tool/call', data: { name: 'read', arguments: '{"path":"README.md"}' } },
    { type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'output' }] }, error: { name: 'ToolError', code: 'EFAIL' } } },
    { type: 'todo/write', data: { todos: [{ status: 'completed', content: 'ship it' }] } },
    { type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'boom' } } } },
    { type: 'turn/end', data: { reason: { kind: 'aborted' } } },
    { type: 'turn/end', data: { reason: { kind: 'max-tokens' } } },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    { type: 'turn/start', data: {} },
    // v1.6.x 有意偏离官方：既有文本又有工具调用的 assistant/message 只留文本——工具调用的
    // name/arguments 由紧随其后的 tool/call 事件（同一份内容）承载，展开工具消息折叠块可见。
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '先看一眼仓库' }, { type: 'tool-call', name: 'bash', arguments: '{"command":"ls"}' }] } } },
    // 通篇只有工具调用的 assistant/message 本身就在折叠块里：保留原文（展开折叠块仍见参数）。
    { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'thinking' }, { type: 'tool-call', name: 'edit', arguments: '{"file_path":"a.js"}' }] } } },
  ]
  assert.deepEqual(cases.map(sessionEventText), [
    'first\nsecond',
    'bash\n{"command":"pwd"}\ndone',
    'read\n{"path":"README.md"}',
    'output\nToolError\nEFAIL',
    'completed\nship it',
    'error\nboom',
    'aborted',
    'max-tokens',
    '',
    '',
    '先看一眼仓库',
    'edit\n{"file_path":"a.js"}',
  ])
})

test('session event collapse kinds fold tool traffic and keep the noise contract', () => {
  assert.equal(sessionEventCollapseKind({ type: 'turn/start' }), 'noise', 'mechanism events stay noise')
  assert.equal(sessionEventCollapseKind({ type: 'session/created' }), 'noise')
  assert.equal(sessionEventCollapseKind({ type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }] } }), undefined, 'readable events stay inline')
  assert.equal(sessionEventCollapseKind({ type: 'tool/call', data: { name: 'bash', arguments: '{}' } }), 'tool')
  assert.equal(sessionEventCollapseKind({ type: 'tool/result', data: {} }), 'tool')
  // 官方 SessionEventMap 里工具事件全在 tool/ 命名空间（tool/call、tool/result、tool/ptc-dispatch…），
  // 按前缀归类：日后新增工具事件类型无需改表。
  assert.equal(sessionEventCollapseKind({ type: 'tool/ptc-dispatch', data: {} }), 'tool')
  assert.equal(sessionEventCollapseKind({ type: 'tool/ptc-dispatch-start', data: {} }), 'tool')
  assert.equal(
    sessionEventCollapseKind({ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'thinking' }, { type: 'tool-call', name: 'bash', arguments: '{}' }] } } }),
    'tool',
    'an assistant message carrying nothing but tool calls folds with its tool events',
  )
  assert.equal(
      sessionEventCollapseKind({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'done' }, { type: 'tool-call', name: 'bash', arguments: '{}' }] } } }),
      undefined,
      'an assistant message with readable text stays inline',
  )
  assert.equal(
      sessionEventCollapseKind({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '   ' }, { type: 'tool-call', name: 'bash', arguments: '{}' }] } } }),
      'tool',
      'whitespace-only text does not keep a tool-carrying message inline',
  )
  assert.equal(sessionEventCollapseKind({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'answer' }] } } }), undefined)
  assert.equal(sessionEventCollapseKind({ type: 'assistant/message', data: {} }), undefined)
  assert.equal(sessionEventCollapseKind({}), undefined)
  assert.equal(sessionEventCollapseKind(null), undefined)
  // 归类谓词直接钉形状边界（非对象块、空文本块、只有 tool-result 的消息）。
  assert.equal(assistantMessageCarriesOnlyToolCalls({ data: { message: { content: [null, { type: 'tool-call', name: 'x', arguments: '{}' }] } } }), true)
  assert.equal(assistantMessageCarriesOnlyToolCalls({ data: { message: { content: [{ type: 'text', text: '' }, { type: 'tool-call', name: 'x', arguments: '{}' }] } } }), true, 'empty text blocks do not count as readable text')
  assert.equal(assistantMessageCarriesOnlyToolCalls({ data: { message: { content: [{ type: 'tool-result', content: [] }] } } }), false, 'no tool-call block means not a tool-carrying message')
  assert.equal(assistantMessageCarriesOnlyToolCalls({}), false)
})

test('session management view pages events with seq cursor and marks noise types', async (t) => {
  const services = sessionManagerServices()
  // v0.36：详情快照单槽位缓存——翻页/重复查看同一会话不再重复 readSession。
  const originalReadSession = services.sessionQuery.readSession
  let readSessionCalls = 0
  services.sessionQuery.readSession = async (...args) => {
    readSessionCalls += 1
    return originalReadSession(...args)
  }
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery }, featureSettings: { sessionManager: true } })

  const first = await handler('sessions-view', { id: 'session-alpha', cursor: undefined })
  assert.equal(first.ok, true)
  assert.equal(first.value.session.id, 'session-alpha')
  assert.equal(first.value.total, 6)
  assert.equal(first.value.items.length, 6)
  assert.ok(first.value.nextCursor === undefined)
  assert.equal(first.value.items[0].noise, true, 'session/created is a noise type')
  assert.equal(first.value.items[1].text, '你好，帮我查一下')
  assert.equal(first.value.items[2].text, '好的，正在查询')
  assert.equal(first.value.items[2].tool, false, 'a text-only assistant message stays inline')
  // v1.6.x（用户点名「tool 相关的消息也默认折叠」）：工具事件带 tool 标志下发，客户端据此折叠。
  assert.equal(first.value.items[3].type, 'tool/call')
  assert.equal(first.value.items[3].tool, true, 'tool/call ships the tool flag')
  assert.equal(first.value.items[3].noise, false, 'tool events are not noise')
  assert.equal(first.value.items[4].type, 'tool/result')
  assert.equal(first.value.items[4].tool, true, 'tool/result ships the tool flag')
  assert.equal(first.value.items[5].tool, false, 'the closing assistant message stays inline')
  assert.equal(readSessionCalls, 1, 'first page reads the session once')

  // 同一会话再次查看（翻页/重进详情）：缓存命中 → 零重复读取。
  const second = await handler('sessions-view', { id: 'session-alpha', cursor: undefined })
  assert.equal(second.ok, true)
  assert.equal(second.value.total, 6)
  assert.equal(readSessionCalls, 1, 'reopening the same session reuses the cached snapshot')

  // 换会话：单槽位整体替换 → 重读一次。
  const beta = await handler('sessions-view', { id: 'session-beta', cursor: undefined })
  assert.equal(beta.ok, true)
  assert.equal(beta.value.total, 1)
  assert.equal(readSessionCalls, 2, 'switching sessions replaces the single slot with one read')

  // 换回 alpha：槽位已被替换 → 再读一次，之后命中缓存。
  const alphaAgain = await handler('sessions-view', { id: 'session-alpha', cursor: undefined })
  assert.equal(alphaAgain.ok, true)
  assert.equal(alphaAgain.value.total, 6)
  assert.equal(readSessionCalls, 3, 'switching back re-reads after slot replacement')
  const alphaThird = await handler('sessions-view', { id: 'session-alpha', cursor: undefined })
  assert.equal(alphaThird.ok, true)
  assert.equal(readSessionCalls, 3, 'subsequent views of the current slot hit the cache')

  const missing = await handler('sessions-view', { id: 'session-missing' })
  assert.deepEqual(missing, { ok: false, error: 'session-not-found' })

  const badId = await handler('sessions-view', { id: '' })
  assert.deepEqual(badId, { ok: false, error: 'invalid-session-id' })

  const atEnd = await handler('sessions-view', { id: 'session-alpha', cursor: 5 })
  assert.deepEqual(atEnd.value.items, [], 'cursor at the final seq returns an empty page')
  assert.equal(atEnd.value.nextCursor, undefined)
  const beyondEnd = await handler('sessions-view', { id: 'session-alpha', cursor: 999 })
  assert.deepEqual(beyondEnd.value.items, [], 'cursor beyond the final seq must not restart from page one')
  assert.equal(beyondEnd.value.nextCursor, undefined)
})

test('session management view pages sparse sequences without dropping the tail', async () => {
  const events = Array.from({ length: 103 }, (_, index) => ({ seq: 1000 + index * 10, type: 'user/message' }))
  const sessionQuery = { readSession: async id => ({ session: { id }, events }) }
  const { handler } = createHost({ services: { sessionQuery }, featureSettings: { sessionManager: true } })
  const view = async args => (await handler('sessions-view', { id: 'session-alpha', ...args })).value
  const first = await view({})
  assert.equal(first.nextCursor, 1990)
  const last = await view({ cursor: first.nextCursor })
  assert.deepEqual(last.items.map(item => item.seq), [2000, 2010, 2020])
  assert.equal(last.nextCursor, undefined)
  assert.deepEqual((await view({ cursor: 2020 })).items, [])
})

test('session management view locates sparse search hits and bounds missing sequences', async () => {
  const events = Array.from({ length: 60 }, (_, index) => ({ seq: 1000 + index * 10, type: 'user/message' }))
  const sessionQuery = { readSession: async id => ({ session: { id }, events }) }
  const { handler } = createHost({ services: { sessionQuery }, featureSettings: { sessionManager: true } })
  const view = async center => (await handler('sessions-view', { id: 'session-alpha', center })).value
  const hit = await view(1300)
  assert.equal(hit.centerSeq, 1300)
  assert.equal(hit.items[15].seq, 1300)
  assert.equal(hit.nextCursor, 1450)
  assert.equal((await view(1297)).centerSeq, 1300)
  assert.equal((await view(0)).centerSeq, 1000)
  assert.equal((await view(2000)).centerSeq, 1590)
})

test('session management view centers a hit window around a seq with clamped bounds and paging', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-window-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  // 60 条用户消息（无噪音），验证窗口切片边界。
  const events = Array.from({ length: 60 }, (_, seq) => ({ seq, type: 'user/message', time: 1000 + seq, data: { content: [{ type: 'text', text: 'event ' + seq }] } }))
  services.sessionQuery.readSession = async (id) => ({ session: { id, createdAt: 1000, cwd: '/workspace' }, events: events.map((event) => ({ ...event })) })
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery }, featureSettings: { sessionManager: true } })

  // 中间命中：窗口 = [15, 45]，共 31 条；centerSeq 回传；nextCursor 指向窗口末条可续页。
  const mid = await handler('sessions-view', { id: 'session-alpha', center: 30 })
  assert.equal(mid.ok, true)
  assert.equal(mid.value.centerSeq, 30)
  assert.equal(mid.value.total, 60)
  assert.equal(mid.value.items.length, 31)
  assert.equal(mid.value.items[0].seq, 15)
  assert.equal(mid.value.items[30].seq, 45)
  assert.equal(mid.value.nextCursor, 45, 'paging may continue beyond the window end')

  // 行首附近命中：窗口被左端裁剪。
  const early = await handler('sessions-view', { id: 'session-alpha', center: 2 })
  assert.equal(early.ok, true)
  assert.equal(early.value.centerSeq, 2)
  assert.equal(early.value.items.length, 18, 'window starts at 0 and extends past the hit')
  assert.equal(early.value.items[0].seq, 0)

  // 行尾命中：窗口被右端裁剪，nextCursor 不再续页。
  const late = await handler('sessions-view', { id: 'session-alpha', center: 59 })
  assert.equal(late.ok, true)
  assert.equal(late.value.centerSeq, 59)
  assert.equal(late.value.items.length, 16, 'window ends at the last event')
  assert.equal(late.value.items[late.value.items.length - 1].seq, 59)
  assert.ok(late.value.nextCursor === undefined)

  // 越界 center 钳制到事件范围。
  const over = await handler('sessions-view', { id: 'session-alpha', center: 999 })
  assert.equal(over.ok, true)
  assert.equal(over.value.centerSeq, 59, 'center clamped to the last seq')

  // 无 center 时保持既有 cursor 分页语义（不混入窗口模式字段）。
  const page = await handler('sessions-view', { id: 'session-alpha', cursor: 45 })
  assert.equal(page.ok, true)
  assert.equal(page.value.items[0].seq, 46)
  assert.ok(page.value.centerSeq === undefined, 'cursor paging does not report centerSeq')
})

test('usage refresh skips rewriting the index when nothing changed', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-stable-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'stable', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'r1' }],
    readFrom: async () => ({
      events: [
        { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'test-model' } } } },
        { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
      ],
    }),
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const first = await handler('usage-refresh', {})
  assert.equal(first.ok, true)
  const before = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  const second = await handler('usage-refresh', {})
  assert.equal(second.ok, true)
  // updatedAt 只在真的有变化时推进：空刷新不落盘、也不刷新「上次更新」。
  assert.equal(second.value.updatedAt, first.value.updatedAt)
  const after = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.deepEqual(after, before)
})

test('session management search scans cold and archived sessions with budget bounds and respects scope', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-search-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions }, env: { DSH_HOME: dshHome } })

  const all = await handler('sessions-search', { query: '查询', scope: 'all' })
  assert.equal(all.ok, true)
  assert.equal(all.value.available, true)
  // alpha 命中 3 处文本含「查询」，beta 无。
  const alphaHit = all.value.hits.find((hit) => hit.sessionId === 'session-alpha')
  assert.equal(alphaHit.title, '标题-session-alpha')
  assert.ok(alphaHit.items.length >= 1)
  assert.equal(all.value.hits.filter((hit) => hit.sessionId === 'session-beta').length, 0)

  const archived = await handler('sessions-search', { query: '查询', scope: 'archived' })
  assert.equal(archived.ok, true)
  // 归档区只有 session-beta（无「查询」命中）→ 无命中。
  assert.equal(archived.value.hits.length, 0)

  const empty = await handler('sessions-search', { query: '  ', scope: 'all' })
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.value.hits, [])
})

test('session management search returns the official semantic document text as the snippet', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-search-text-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  services.sessionQuery.filterEvents = async (sessionId) => sessionId === 'session-alpha'
    ? [{ sessionId, seq: 2, type: 'assistant/message', time: 1002, surface: 'current', text: '官方语义片段' }]
    : []
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions }, env: { DSH_HOME: dshHome } })

  const result = await handler('sessions-search', { query: '片段', scope: 'all' })
  assert.equal(result.ok, true)
  assert.equal(result.value.hits[0].items[0].snippet, '官方语义片段')
})

test('session management search enforces a global fifty-hit budget', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-search-budget-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const headers = Array.from({ length: 11 }, (_, index) => ({ id: 'session-' + index, createdAt: 2000 - index, cwd: '/workspace' }))
  services.sessionQuery.listSessions = async () => headers.map((header) => ({ header, live: false, persisted: true }))
  services.sessionQuery.readTitleSnapshots = async (ids) => ids.map((sessionId) => ({ sessionId, status: 'fulfilled', value: { session: headers.find((header) => header.id === sessionId), title: { title: sessionId } } }))
  services.sessionQuery.filterEvents = async (sessionId) => Array.from({ length: 5 }, (_, index) => ({ sessionId, seq: index, type: 'user/message', time: index, surface: 'current', text: sessionId + '-hit-' + index }))
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: { archivedSessionIds: [] } }, env: { DSH_HOME: dshHome } })

  const result = await handler('sessions-search', { query: 'hit', scope: 'all' })
  assert.equal(result.ok, true)
  assert.equal(result.value.hits.flatMap((hit) => hit.items).length, 50)
  assert.equal(result.value.hits.length, 10)
  assert.equal(result.value.hits.some((hit) => hit.sessionId === 'session-10'), false)
})

test('session management search prefers the official FTS index and falls back only without it', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-search-index-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  let filterCalls = 0
  let indexedQuery
  let indexed = true
  const originalFilter = services.sessionQuery.filterEvents
  services.sessionQuery.filterEvents = async (...args) => { filterCalls += 1; return originalFilter(...args) }
  services.sessionQuery.searchSessions = async (request) => {
    if (!indexed) throw new Error('session search is unavailable')
    indexedQuery = request
    return {
      items: [{
        header: { id: 'session-alpha' },
        live: false,
        persisted: true,
        bestMatch: { sessionId: 'session-alpha', seq: 2, type: 'assistant/message', time: 1002, surface: 'current', snippet: '索引片段' },
      }],
    }
  }
  let eventSearches = 0
  services.sessionQuery.searchEvents = async ({ sessionId }) => {
    eventSearches += 1
    return { items: [{ sessionId, seq: 2, type: 'assistant/message', time: 1002, surface: 'current', snippet: '索引片段' }] }
  }
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions }, env: { DSH_HOME: dshHome } })

  const hit = await handler('sessions-search', { query: '查询', scope: 'all' })
  assert.equal(hit.ok, true)
  assert.equal(indexedQuery.query, '查询')
  assert.equal(filterCalls, 0, 'the indexed path must not read per-session logs')
  assert.equal(hit.value.hits[0].sessionId, 'session-alpha')
  assert.equal(hit.value.hits[0].items[0].snippet, '索引片段')
  // 每次 searchEvents 都会重跑整语料 reconcile，索引路径不得逐命中再调。
  assert.equal(eventSearches, 0, 'the indexed path must not re-reconcile the corpus per hit')

  // 归档区过滤仍按插件既有语义：索引命中但不在归档集合里的会话不出现。
  const archived = await handler('sessions-search', { query: '查询', scope: 'archived' })
  assert.equal(archived.ok, true)
  assert.deepEqual(archived.value.hits, [])

  // 索引不可用（未挂载 sqlite / 老宿主）→ 回落逐会话 filterEvents。
  indexed = false
  const fallback = await handler('sessions-search', { query: '查询', scope: 'all' })
  assert.equal(fallback.ok, true)
  assert.ok(filterCalls > 0, 'without the index the scan fallback must still run')
  assert.ok(fallback.value.hits.length > 0)
})

test('archived search finds a hit even when the first global page has only unarchived matches', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-archived-search-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const records = Array.from({ length: 21 }, (_, i) => ({ header: { id: `session-${i}`, createdAt: i }, live: false, persisted: true }))
  const host = createHost({ env: { DSH_HOME: dshHome }, services: {
    workspaceRegistry: { archivedSessionIds: ['session-20'] },
    sessionQuery: {
      listSessions: async () => records,
      searchSessions: async ({ limit, sessionFilters = [] }) => ({ items: records
        .filter(({ header }) => sessionFilters.every((filter) => filter.kind === 'id' && filter.values.includes(header.id)))
        .slice(0, limit)
        .map((record) => ({ ...record, bestMatch: { seq: 2, type: 'assistant/message', snippet: 'common term' } })) }),
    },
  } })
  t.after(() => host.dispose())
  const response = await host.handler('sessions-search', { query: 'common term', scope: 'archived' })
  assert.equal(response.ok, true)
  assert.deepEqual(response.value.hits.map((hit) => hit.sessionId), ['session-20'])
})

test('session management export validates existence and reuses official ZIP URL', async (t) => {
  const services = sessionManagerServices()
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery } })

  const ok = await handler('sessions-export', { id: 'session-beta' })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.includesDescendants, true)
  assert.equal(ok.value.url, '/api/session.export?sessionId=session-beta&includeDescendants=true')

  const missing = await handler('sessions-export', { id: 'session-missing' })
  assert.deepEqual(missing, { ok: false, error: 'session-not-found' })
  const badId = await handler('sessions-export', { id: '' })
  assert.deepEqual(badId, { ok: false, error: 'invalid-session-id' })
})

test('session management archive requires host plan before calling workspace registry', async (t) => {
  const services = sessionManagerServices()
  services.workspaceRegistry.archivedSessionIds = []
  const host = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions } })
  t.after(() => host.dispose())
  const { handler } = host
  assert.deepEqual(await handler('sessions-archive', { id: 'session-beta' }), { ok: false, error: 'archive-confirmation-required' })
  const plan = await handler('sessions-archive-plan', { ids: ['session-beta'] })
  assert.equal(plan.ok, true)
  assert.deepEqual(services.workspaceRegistry.archivedSessionIds, [], '预览零变更')
  const ok = await handler('sessions-archive', { planId: plan.value.planId })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.results[0].archived, true)
  assert.deepEqual(services.workspaceRegistry.archivedSessionIds, ['session-beta'])
  const missing = await handler('sessions-archive-plan', { ids: ['session-missing'] })
  assert.deepEqual(missing, { ok: false, error: 'session-not-found' })
})

test('session management unarchive calls workspace registry unarchiveSession and handles legacy host', async () => {
  const services = sessionManagerServices()
  services.workspaceRegistry.unarchiveSession = async function (id) {
    this.archivedSessionIds = this.archivedSessionIds.filter((item) => item !== id)
  }
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry } })

  const ok = await handler('sessions-unarchive', { id: 'session-beta' })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.archived, false)
  assert.deepEqual(ok.value.archivedSessionIds, [])

  const invalid = await handler('sessions-unarchive', { id: '' })
  assert.deepEqual(invalid, { ok: false, error: 'invalid-session-id' })

  // 模拟旧版 DSH（< 0.1.6 无 unarchiveSession 方法）：平滑返回 unarchive-unsupported
  const legacyServices = sessionManagerServices()
  const { handler: legacyHandler } = createHost({ services: { sessionQuery: legacyServices.sessionQuery, workspaceRegistry: legacyServices.workspaceRegistry } })
  const unsupported = await legacyHandler('sessions-unarchive', { id: 'session-beta' })
  assert.deepEqual(unsupported, { ok: false, error: 'unarchive-unsupported' })
})

test('alpha.2 registry delete refuses linked sessions before confirmation and immediately before execution', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-registry-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const records = [{ header: { id: 'root' } }]
  const removed = []
  const { handler } = createHost({ env: { DSH_HOME: home }, services: {
    workspaceRegistry: { archivedSessionIds: ['root'], async deleteSession(id) { removed.push(id); return [id] } },
    sessionPersistence: { capabilities: () => ({ delete: true }), locate: () => ({ path: join(home, 'root', 'session.jsonl') }) },
    sessionQuery: { listSessions: async () => records }, sessions: { get: () => undefined },
  } })
  const preview = () => handler('sessions-delete-plan', { id: 'root' })
  const plan = await preview()
  records.push({ header: { id: 'child', origin: 'side', parentSession: 'root' } })
  assert.equal((await preview()).error, 'delete-linked')
  assert.equal((await handler('sessions-delete', { planId: plan.value.planId })).error, 'delete-linked')
  assert.deepEqual(removed, [])
  records.pop()
  assert.equal((await handler('sessions-delete', { planId: (await preview()).value.planId })).ok, true)
  assert.deepEqual(removed, ['root'])

  // sessionQuery 缺席时返回明确错误码，不抛出未捕获异常
  const { handler: missingQueryHandler } = createHost({ env: { DSH_HOME: home }, services: {
    workspaceRegistry: { archivedSessionIds: ['root'], async deleteSession(id) { return [id] } },
    sessionPersistence: { capabilities: () => ({ delete: true }), locate: () => ({ path: join(home, 'root', 'session.jsonl') }) },
    sessions: { get: () => undefined },
  } })
  assert.deepEqual(await missingQueryHandler('sessions-delete-plan', { id: 'root' }), { ok: false, error: 'delete-failed' })
})

test('session management 0.4 delete requires backend support and releases reservations on rejection or rollback', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-service-delete-lease-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const id = 'leased'
  const dir = join(home, id)
  await mkdir(dir)
  const registry = { archivedSessionIds: [id], environments: {} }
  const persistence = { locate: () => ({ path: join(dir, 'session.jsonl') }), stat: async () => ({ header: { id } }) }
  const { handler } = createHost({ env: { DSH_HOME: home }, services: {
    workspaceRegistry: registry, sessions: { get: () => undefined }, sessionPersistence: persistence,
    sessionQuery: { listSessions: async () => [{ header: { id } }] },
  } })
  const plan = () => handler('sessions-delete-plan', { id })
  const execute = async () => handler('sessions-delete', { planId: (await plan()).value.planId })
  assert.equal((await plan()).ok, false)
  let mode = 'busy', releases = 0, deletes = 0
  persistence.reserveDeletion = async key => {
    assert.equal(key, id)
    if (mode === 'busy') throw new Error('writer holds lease')
    if (mode === 'unarchive') registry.archivedSessionIds = []
    return {
      async delete() { deletes++; if (mode === 'fail') throw new Error('storage failure') },
      async release() { releases++ },
    }
  }
  persistence.capabilities = () => ({ delete: false })
  assert.equal((await plan()).ok, false)
  persistence.capabilities = () => ({ delete: true })
  assert.equal((await execute()).ok, false)
  mode = 'unarchive'
  assert.equal((await execute()).error, 'session-not-archived')
  registry.archivedSessionIds = [id]
  mode = 'fail'
  assert.equal((await execute()).ok, false)
  const history = async () => JSON.parse(await readFile(join(home, 'dsh-service-sessions-deleted.json'), 'utf8')).items
  assert.deepEqual(await history(), [])
  mode = 'success'
  assert.equal((await execute()).ok, true)
  assert.equal(releases, 3)
  assert.equal(deletes, 2)
  assert.deepEqual((await history()).map(item => item.id), [id])
  assert.ok((await stat(dir)).isDirectory(), 'the plugin must never rm the backend directory')
})

test('session management delete keeps the archive when recording the deletion fails', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-delete-record-fail-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dshHomeFile = join(root, 'not-a-directory')
  await writeFile(dshHomeFile, 'occupied')
  const services = sessionManagerServices()
  const betaDir = join(root, 'cold-root', 'session-beta')
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(betaDir, 'session.jsonl'), '{"seq":0}\n')
  const persistence = { locate: () => ({ kind: 'jsonl', path: join(betaDir, 'session.jsonl') }) }
  const { handler } = createHost({
    services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions, sessionPersistence: persistence },
    env: { DSH_HOME: dshHomeFile },
  })

  const plan = await handler('sessions-delete-plan', { id: 'session-beta' })
  assert.equal(plan.ok, true)
  const result = await handler('sessions-delete', { planId: plan.value.planId })
  assert.equal(result.ok, false)
  assert.equal((await stat(betaDir)).isDirectory(), true, 'the archived log remains when the deletion record cannot be persisted')
})

test('session management batch delete: 264 previews share a lookup, expiry starts after preview, execution rechecks each session', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 })
  const home = await mkdtemp(join(tmpdir(), 'dsh-batch-delete-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const ids = Array.from({ length: 264 }, (_, i) => `mock-${i}`)
  const requestId = 'test-delete-264'
  let lists = 0
  let live
  let planId
  let previewProgress
  let executionProgress
  let clearResult
  const registry = {
    archivedSessionIds: [...ids],
    async unarchiveSession(id) {
      if (id !== ids[0]) return
      t.mock.timers.tick(800000) // 已经确认的任务，即使跨过截止时间也继续逐项复检。
      live = ids[1]
      this.archivedSessionIds.pop()
      executionProgress = await handler('sessions-delete-progress', { planId })
      clearResult = await handler('sessions-clear-deleted', { all: true })
    },
  }
  const { handler } = createHost({ env: { DSH_HOME: home }, services: {
    workspaceRegistry: registry, sessions: { get: id => id === live ? {} : undefined },
    sessionPersistence: { locate: ({ id }) => ({ path: join(home, id, 'session.jsonl') }) },
    sessionQuery: {
      async listSessions() { lists++; return ids.map(id => ({ header: { id } })) },
      async readTitleSnapshots(chunk) {
        t.mock.timers.tick(60000)
        previewProgress = await handler('sessions-delete-progress', { requestId })
        return chunk.map(id => ({ status: 'fulfilled', value: { title: { title: id } } }))
      },
    },
  } })
  for (const id of ids) await mkdir(join(home, id))
  const preview = await handler('sessions-delete-plan', { ids, requestId })
  const ready = Date.now()
  assert.equal(preview.ok, true, preview.error)
  assert.equal(lists, 1)
  assert.equal(previewProgress.value.total, 264)
  assert.equal(preview.value.expiresAt, ready + 728000)
  assert.deepEqual(preview.value.sessions.map(s => s.title), ids)
  assert.ok(preview.value.sessions.every(s => !('dir' in s)))
  planId = preview.value.planId
  t.mock.timers.tick(600000)
  const result = await handler('sessions-delete', { planId })
  assert.equal(executionProgress.value.total, 264)
  assert.equal(clearResult.error, 'delete-busy')
  assert.equal(result.value.results.filter(r => r.ok).length, 262)
  assert.equal(result.value.results[1].error, 'live-session-rejected')
  assert.equal(result.value.results.at(-1).error, 'session-not-archived')
  await stat(join(home, live))
  await stat(join(home, ids.at(-1)))
  await assert.rejects(stat(join(home, ids[0])), { code: 'ENOENT' })
  const history = JSON.parse(await readFile(join(home, 'dsh-service-sessions-deleted.json'), 'utf8'))
  assert.deepEqual(history.items.map(item => item.id), ids.slice(0, -1).filter(id => id !== live))
  assert.equal((await handler('sessions-delete', { planId })).error, 'unknown-delete-plan')
  assert.equal((await handler('sessions-delete-progress', { planId })).ok, false)
  live = undefined
  const expired = await handler('sessions-delete-plan', { ids: [ids[1]], requestId })
  t.mock.timers.tick(300001)
  assert.equal((await handler('sessions-delete', { planId: expired.value.planId })).error, 'delete-plan-expired')
  await stat(join(home, ids[1]))
})

test('session management batch delete rejects unsafe previews and preserves unreadable history', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-delete-guard-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const ids = ['test-a', 'test-b']
  const registry = { archivedSessionIds: [ids[0]] }
  const { handler } = createHost({ env: { DSH_HOME: home }, services: {
    workspaceRegistry: registry, sessions: { get: () => undefined },
    sessionQuery: { listSessions: async () => ids.map(id => ({ header: { id } })) },
    sessionPersistence: { locate: ({ id }) => ({ path: join(home, id, 'session.jsonl') }) },
  } })
  for (const id of ids) await mkdir(join(home, id))
  assert.equal((await handler('sessions-delete-plan', { ids })).error, 'session-not-archived')
  registry.archivedSessionIds = ids
  assert.equal((await handler('sessions-delete-plan', { ids: [...ids, 'unknown'] })).error, 'session-not-found')
  assert.equal((await handler('sessions-delete-plan', { ids: [...ids, ...ids] })).ok, false)
  const history = join(home, 'dsh-service-sessions-deleted.json')
  await writeFile(history, 'truncated')
  const plan = await handler('sessions-delete-plan', { ids })
  assert.equal((await handler('sessions-delete', { planId: plan.value.planId })).ok, false)
  assert.equal(await readFile(history, 'utf8'), 'truncated')
  for (const id of ids) await stat(join(home, id))
})

test('session management delete is two-phase: plan lists consequences, live rejected, execution removes directory and records deleted', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-delete-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  // beta 是冷会话（非 live），其目录指向 dshHome 之下以便断言删除落盘。
  const betaDir = join(dshHome, 'cold-root', 'session-beta')
  const missingDir = join(dshHome, 'cold-root', 'session-missing-archive')
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(betaDir, 'session.jsonl'), '{"seq":0}\n')
  const persistence = {
    locate(meta) {
      if (meta.id === 'session-beta') return { kind: 'jsonl', path: join(betaDir, 'session.jsonl') }
      return { kind: 'jsonl', path: `/sessions-root/${meta.id}/session.jsonl` }
    },
  }
  const { handler } = createHost({
    services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions, sessionPersistence: persistence },
    env: { DSH_HOME: dshHome },
  })

  // v0.35 用户反馈：plan 阶段只定位目标会话，不做全量列表重扫——listSessions 调用保持 1 次。
  const originalListSessions = services.sessionQuery.listSessions
  let listSessionsCalls = 0
  services.sessionQuery.listSessions = async (...args) => {
    listSessionsCalls += 1
    return originalListSessions(...args)
  }

  // live 会话 plan 拒绝
  const livePlan = await handler('sessions-delete-plan', { id: 'session-alpha' })
  assert.deepEqual(livePlan, { ok: false, error: 'live-session-rejected' })
  assert.equal(listSessionsCalls, 1, 'live rejection performs exactly one listSessions lookup')

  // 未归档冷会话也拒绝：删除能力仅属于归档区。
  services.workspaceRegistry.archivedSessionIds = []
  const unarchivedPlan = await handler('sessions-delete-plan', { id: 'session-beta' })
  assert.deepEqual(unarchivedPlan, { ok: false, error: 'session-not-archived' })
  assert.equal(listSessionsCalls, 2, 'unarchived rejection performs exactly one lookup')
  services.workspaceRegistry.archivedSessionIds = ['session-beta']

  // 未知会话拒绝
  const unknownPlan = await handler('sessions-delete-plan', { id: 'session-missing' })
  assert.deepEqual(unknownPlan, { ok: false, error: 'session-not-found' })
  assert.equal(listSessionsCalls, 3, 'unknown session: one lookup per plan request')

  // 已归档冷会话 plan 返回后果清单（仍只做一次目标定位，不触发全量字节扫描循环）
  const plan = await handler('sessions-delete-plan', { id: 'session-beta' })
  assert.equal(plan.ok, true)
  assert.equal(typeof plan.value.planId, 'string')
  assert.equal(plan.value.session.id, 'session-beta')
  assert.equal(plan.value.session.archived, true)
  assert.deepEqual(plan.value.consequences, ['deletes-session-log'])
  assert.equal(listSessionsCalls, 4, 'archived plan performs exactly one listSessions lookup per request')

  // v0.36：plan 前取一次体积（冷目录实际 10 字节），供删除后验证缓存失效。
  const beforeBytes = await handler('sessions-bytes', { ids: ['session-beta'] })
  assert.equal(beforeBytes.ok, true)
  assert.equal(beforeBytes.value.bytes['session-beta'], 10)

  // 伪造 planId 拒绝
  const forged = await handler('sessions-delete', { planId: 'forged' })
  assert.deepEqual(forged, { ok: false, error: 'unknown-delete-plan' })

  // 确认删除：目录消失 + 记录写入 + 列表不再包含该会话
  const confirmed = await handler('sessions-delete', { planId: plan.value.planId })
  assert.equal(confirmed.ok, true)
  assert.equal(confirmed.value.deleted, true)
  await assert.rejects(() => stat(betaDir))
  const deletedFile = join(dshHome, 'dsh-service-sessions-deleted.json')
  const recorded = JSON.parse(await readFile(deletedFile, 'utf8'))
  assert.equal(recorded.version, 1)
  assert.equal(recorded.items[0].id, 'session-beta')
  assert.equal(recorded.items[0].title, '标题-session-beta')
  assert.ok(recorded.items[0].cwd === '/workspace/projects')

  // planId 一次性消费；删除主动失效体积缓存，目录已缺失时回 null。
  assert.deepEqual(await handler('sessions-delete', { planId: plan.value.planId }), { ok: false, error: 'unknown-delete-plan' })
  const afterBytes = await handler('sessions-bytes', { ids: ['session-beta'] })
  assert.equal(afterBytes.ok, true)
  assert.equal(afterBytes.value.bytes['session-beta'], null, 'delete invalidates the size cache and missing archive returns null')

  const afterList = await handler('sessions-list', {})
  assert.equal(afterList.ok, true)
  assert.equal(afterList.value.items.some((item) => item.id === 'session-beta'), false)
  assert.equal(afterList.value.deleted.some((item) => item.id === 'session-beta'), true)
})

test('session management single delete plan expires after five minutes through the real host wiring', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 })
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-delete-ttl-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const betaDir = join(dshHome, 'cold-root', 'session-beta')
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(betaDir, 'session.jsonl'), '{"seq":0}\n')
  const { handler } = createHost({
    services: {
      sessionQuery: services.sessionQuery,
      workspaceRegistry: services.workspaceRegistry,
      sessions: services.sessions,
      sessionPersistence: { locate: ({ id }) => ({ kind: 'jsonl', path: join(dshHome, 'cold-root', id, 'session.jsonl') }) },
    },
    env: { DSH_HOME: dshHome },
  })

  const abandoned = await handler('sessions-delete-plan', { id: 'session-beta' })
  const expired = await handler('sessions-delete-plan', { id: 'session-beta' })
  assert.equal(expired.ok, true)
  t.mock.timers.tick(5 * 60 * 1000)
  assert.equal((await handler('sessions-delete', { planId: expired.value.planId })).error, 'delete-plan-expired')
  await stat(betaDir)

  const valid = await handler('sessions-delete-plan', { id: 'session-beta' })
  assert.equal(valid.ok, true)
  assert.equal((await handler('sessions-delete', { planId: abandoned.value.planId })).error, 'unknown-delete-plan')
  t.mock.timers.tick(5 * 60 * 1000 - 1)
  assert.equal((await handler('sessions-delete', { planId: valid.value.planId })).value.deleted, true)
  await assert.rejects(stat(betaDir), { code: 'ENOENT' })
})

test('session management delete syncs official session list and archive set instead of waiting for a browser reload', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-delete-sync-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const betaDir = join(dshHome, 'cold-root', 'session-beta')
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(betaDir, 'session.jsonl'), '{"seq":0}\n')
  const unarchived = []
  services.workspaceRegistry.unarchiveSession = async function (id) {
    unarchived.push(id)
    this.archivedSessionIds = this.archivedSessionIds.filter((item) => item !== id)
  }
  const persistence = {
    locate(meta) {
      if (meta.id === 'session-beta') return { kind: 'jsonl', path: join(betaDir, 'session.jsonl') }
      return { kind: 'jsonl', path: `/sessions-root/${meta.id}/session.jsonl` }
    },
  }
  const { handler, emitted } = createHost({
    services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions, sessionPersistence: persistence },
    env: { DSH_HOME: dshHome },
  })

  const plan = await handler('sessions-delete-plan', { id: 'session-beta' })
  const confirmed = await handler('sessions-delete', { planId: plan.value.planId })
  assert.equal(confirmed.ok, true)
  // 官方客户端的会话列表只吃 session/disposed 派生的 api-session/removed；
  // 插件在官方 API 之外 rm 日志目录，必须自己补发，否则官方侧栏与归档页留幽灵行到刷新为止。
  assert.deepEqual(
    emitted.filter((entry) => entry.event === 'api-session/removed').map((entry) => entry.args[0]),
    ['session-beta'],
  )
  // 归档集合里的死 id 同样要清掉：官方归档页对「集合里有、会话已不在」的条目显示为不可恢复。
  assert.deepEqual(unarchived, ['session-beta'])
  assert.deepEqual(services.workspaceRegistry.archivedSessionIds, [])
})

test('session management delete still succeeds and notifies clients when the host cannot unarchive', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-delete-legacy-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const betaDir = join(dshHome, 'cold-root', 'session-beta')
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(betaDir, 'session.jsonl'), '{"seq":0}\n')
  const persistence = {
    locate(meta) {
      if (meta.id === 'session-beta') return { kind: 'jsonl', path: join(betaDir, 'session.jsonl') }
      return { kind: 'jsonl', path: `/sessions-root/${meta.id}/session.jsonl` }
    },
  }
  const { handler, emitted } = createHost({
    services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions, sessionPersistence: persistence },
    env: { DSH_HOME: dshHome },
  })

  const plan = await handler('sessions-delete-plan', { id: 'session-beta' })
  const confirmed = await handler('sessions-delete', { planId: plan.value.planId })
  assert.equal(confirmed.ok, true)
  assert.deepEqual(emitted.filter((entry) => entry.event === 'api-session/removed').map((entry) => entry.args[0]), ['session-beta'])
})

test('session management clear deleted removes tombstones by id or all, and updates deleted list', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-clear-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const { handler } = createHost({
    services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions },
    env: { DSH_HOME: dshHome },
  })

  // 空参数或非法 id 被拒
  const emptyCall = await handler('sessions-clear-deleted', {})
  assert.deepEqual(emptyCall, { ok: false, error: 'invalid-session-ids' })
  const emptyIds = await handler('sessions-clear-deleted', { ids: [] })
  assert.deepEqual(emptyIds, { ok: false, error: 'invalid-session-ids' })
  const blankIds = await handler('sessions-clear-deleted', { ids: ['', '   ', null] })
  assert.deepEqual(blankIds, { ok: false, error: 'invalid-session-ids' })

  // 写入两条初始已删除记录
  const deletedFile = join(dshHome, 'dsh-service-sessions-deleted.json')
  await writeFile(deletedFile, JSON.stringify({
    version: 1,
    items: [
      { id: 'del-1', title: 'Deleted one', cwd: '/workspace', deletedAt: 1000 },
      { id: 'del-2', title: 'Deleted two', cwd: '/workspace', deletedAt: 2000 },
      { id: 'del-3', title: 'Deleted three', cwd: '/workspace', deletedAt: 3000 },
    ],
  }), 'utf8')

  // 初始验证 deleted scope 返回 3 条
  const initial = await handler('sessions-list', { scope: 'deleted' })
  assert.equal(initial.ok, true)
  assert.equal(initial.value.deleted.length, 3)

  // 清除单条/多条：del-1
  const clearOne = await handler('sessions-clear-deleted', { ids: ['del-1'] })
  assert.deepEqual(clearOne, { ok: true, value: { cleared: true, count: 1, ids: ['del-1'] } })

  const afterOne = await handler('sessions-list', { scope: 'deleted' })
  assert.equal(afterOne.ok, true)
  assert.deepEqual(afterOne.value.deleted.map((item) => item.id), ['del-2', 'del-3'])

  // 清除多条：del-2
  const clearMulti = await handler('sessions-clear-deleted', { ids: ['del-2', 'del-nonexistent'] })
  assert.deepEqual(clearMulti, { ok: true, value: { cleared: true, count: 1, ids: ['del-2'] } })

  const afterMulti = await handler('sessions-list', { scope: 'deleted' })
  assert.equal(afterMulti.ok, true)
  assert.deepEqual(afterMulti.value.deleted.map((item) => item.id), ['del-3'])

  // 全选清除：all: true 清除剩余所有记录
  const clearAll = await handler('sessions-clear-deleted', { all: true })
  assert.deepEqual(clearAll, { ok: true, value: { cleared: true, count: 1, ids: ['del-3'] } })

  const afterAll = await handler('sessions-list', { scope: 'deleted' })
  assert.equal(afterAll.ok, true)
  assert.deepEqual(afterAll.value.deleted, [])

  // 再次全选清除（空记录）：返回 count: 0
  const clearEmpty = await handler('sessions-clear-deleted', { all: true })
  assert.deepEqual(clearEmpty, { ok: true, value: { cleared: true, count: 0, ids: [] } })
})
