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

test('permission RPC signs a frozen Linux plan, rejects forged ids, and repairs directory and file modes', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-permissions-home-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-permissions-workspace-'))
  const outside = await mkdtemp(join(tmpdir(), 'dsh-service-permissions-outside-'))
  t.after(() => Promise.all([
    rm(dshHome, { recursive: true, force: true }),
    rm(workspace, { recursive: true, force: true }),
    rm(outside, { recursive: true, force: true }),
  ]))
  const nestedDir = join(workspace, 'nested')
  const executableFile = join(nestedDir, 'script.sh')
  const readOnlyFile = join(nestedDir, 'read-only.txt')
  const gitObjectDir = join(workspace, '.git', 'objects', 'aa')
  const gitObject = join(gitObjectDir, 'object')
  const credentials = join(dshHome, '.credentials.yaml')
  const workspaceCredentials = join(workspace, '.credentials.yaml')
  const externalTarget = join(outside, 'external-target.txt')
  const externalLink = join(workspace, 'external-link')
  await mkdir(nestedDir)
  await mkdir(gitObjectDir, { recursive: true })
  await writeFile(executableFile, '#!/bin/sh\nexit 0\n')
  await writeFile(readOnlyFile, 'read-only fixture')
  await writeFile(gitObject, 'git object fixture')
  await writeFile(credentials, 'credential fixture')
  await writeFile(workspaceCredentials, 'workspace fixture')
  await writeFile(externalTarget, 'external target')
  await symlink(externalTarget, externalLink)
  await chmod(dshHome, 0o775)
  await chmod(workspace, 0o777)
  await chmod(executableFile, 0o555)
  await chmod(readOnlyFile, 0o400)
  await chmod(gitObject, 0o444)
  await chmod(credentials, 0o644)
  await chmod(workspaceCredentials, 0o400)
  await chmod(externalTarget, 0o400)
  await chmod(nestedDir, 0o000)

  const { handler } = createHost({
    services: {
      subprocess: localSubprocess(),
      workspaceRegistry: { list: () => [{ id: 'workspace-1', title: 'Project', path: workspace }] },
    },
    env: { DSH_HOME: dshHome },
  })

  const planned = await handler('permissions-plan', {})
  assert.equal(planned.ok, true)
  assert.equal(planned.value.supported, true)
  assert.equal(planned.value.targetOwner, `${process.getuid()}:${process.getgid()}`)
  assert.equal(planned.value.items.length, 2)
  assert.deepEqual(planned.value.items.map((item) => item.path), [dshHome, workspace])
  assert.deepEqual(planned.value.items.map((item) => item.mode), ['0775', '0777'])
  assert.equal(typeof planned.value.planId, 'string')
  assert.notEqual(planned.value.planId, '')
  const concurrentPlan = await handler('permissions-plan', {})
  assert.equal(concurrentPlan.ok, true)
  assert.notEqual(concurrentPlan.value.planId, planned.value.planId)

  const forged = await handler('permissions-repair', { planId: 'forged-plan' })
  assert.deepEqual(forged, { ok: false, error: 'unknown-permission-plan' })

  const repaired = await handler('permissions-repair', { planId: planned.value.planId })
  assert.equal(repaired.ok, true)
  assert.equal(repaired.value.supported, true)
  assert.equal(repaired.value.items.every((item) => item.owner === `${process.getuid()}:${process.getgid()}`), true)
  assert.deepEqual(repaired.value.items.map((item) => item.mode), ['0775', '0777'])
  assert.equal((await stat(nestedDir)).mode & 0o777, 0o700)
  assert.equal((await stat(executableFile)).mode & 0o777, 0o755)
  assert.equal((await stat(readOnlyFile)).mode & 0o777, 0o600)
  assert.equal((await stat(gitObject)).mode & 0o777, 0o444)
  assert.equal((await stat(credentials)).mode & 0o777, 0o600)
  assert.equal((await stat(workspaceCredentials)).mode & 0o777, 0o600)
  assert.equal((await stat(externalTarget)).mode & 0o777, 0o400)

  const postRepairPlan = await handler('permissions-plan', {})
  const postRepairDeep = await handler('permissions-deep', { planId: postRepairPlan.value.planId })
  assert.equal(postRepairDeep.ok, true)
  assert.deepEqual({
    ownerIssues: postRepairDeep.value.ownerIssues,
    directoryModeIssues: postRepairDeep.value.directoryModeIssues,
    fileModeIssues: postRepairDeep.value.fileModeIssues,
    unreadable: postRepairDeep.value.unreadable,
    samples: postRepairDeep.value.samples,
  }, { ownerIssues: 0, directoryModeIssues: 0, fileModeIssues: 0, unreadable: 0, samples: [] })

  const replayed = await handler('permissions-repair', { planId: planned.value.planId })
  assert.deepEqual(replayed, { ok: false, error: 'unknown-permission-plan' })
})

test('permission deep check scans only host-planned roots and reports bounded anomalies without changing files', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-deep-home-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-deep-workspace-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(workspace, { recursive: true, force: true })]))
  await mkdir(join(workspace, 'nested'))
  await writeFile(join(dshHome, '.credentials.yaml'), 'credential fixture')
  await writeFile(join(workspace, '.credentials.yaml'), 'workspace fixture')
  await writeFile(join(workspace, 'nested', 'bad.txt'), 'test')
  await chmod(join(dshHome, '.credentials.yaml'), 0o644)
  await chmod(join(workspace, '.credentials.yaml'), 0o644)
  await chmod(workspace, 0o555)
  await chmod(join(workspace, 'nested'), 0o700)
  await chmod(join(workspace, 'nested', 'bad.txt'), 0o400)
  await symlink(workspace, join(workspace, 'nested', 'loop'))
  const { handler } = createHost({ services: { workspaceRegistry: { list: () => [{ id: 'project', path: workspace }] }, subprocess: localSubprocess() }, env: { DSH_HOME: dshHome } })
  const plan = await handler('permissions-plan', {})
  const deep = await handler('permissions-deep', { planId: plan.value.planId })
  assert.equal(deep.ok, true)
  assert.equal(deep.value.scanned >= 5, true)
  assert.equal(deep.value.scanned < 10, true)
  assert.equal(deep.value.directoryModeIssues, 1)
  assert.equal(deep.value.fileModeIssues, 2)
  assert.equal(deep.value.samples.some((sample) => sample.path === join(dshHome, '.credentials.yaml') && sample.detail === '0644'), true)
  assert.equal(deep.value.samples.some((sample) => sample.path === join(workspace, '.credentials.yaml')), false)
  assert.equal(deep.value.samples.length >= 2, true)
  assert.equal((await stat(join(workspace, 'nested'))).mode & 0o777, 0o700)

  await chmod(join(dshHome, '.credentials.yaml'), 0o400)
  const ownerOnlyPlan = await handler('permissions-plan', {})
  const ownerOnlyDeep = await handler('permissions-deep', { planId: ownerOnlyPlan.value.planId })
  assert.equal(ownerOnlyDeep.ok, true)
  assert.equal(ownerOnlyDeep.value.fileModeIssues, 2)
  assert.equal(ownerOnlyDeep.value.samples.some((sample) => sample.path === join(dshHome, '.credentials.yaml')), true)

  const repaired = await handler('permissions-repair', { planId: plan.value.planId })
  assert.equal(repaired.ok, true)
  assert.equal((await stat(join(workspace, 'nested'))).mode & 0o777, 0o700)
  assert.equal((await stat(join(dshHome, '.credentials.yaml'))).mode & 0o777, 0o600)
  const forged = await handler('permissions-deep', { planId: 'forged' })
  assert.deepEqual(forged, { ok: false, error: 'unknown-permission-plan' })
})

test('permission plans pin canonical roots, reject relinking and repair only owned files as non-root', async t => {
  const base = await makeHome(t)
  const home = join(base, 'home')
  const alias = join(base, 'alias')
  const outside = join(base, 'outside')
  await mkdir(home); await mkdir(outside); await symlink(home, alias)
  const credential = join(home, '.credentials.yaml')
  await writeFile(credential, 'fixture', { mode: 0o644 })
  await chmod(credential, 0o644)
  const argv = []
  const subprocess = localSubprocess()
  const spawn = subprocess.spawn
  subprocess.spawn = spec => { argv.push(spec.argv); return spawn(spec) }
  const { handler } = createHost({ env: { DSH_HOME: alias }, services: { subprocess } })
  const plan = async () => (await handler('permissions-plan', {})).value
  const initial = await plan()
  assert.equal(initial.items[0].path, home)
  const deep = await handler('permissions-deep', { planId: initial.planId })
  assert.ok(deep.value.samples.some(s => s.path === credential))
  await fs.promises.unlink(alias)
  await symlink(outside, alias)
  assert.equal((await handler('permissions-repair', { planId: initial.planId })).error, 'unknown-permission-plan')
  assert.equal(argv.length, 0)
  await fs.promises.unlink(alias)
  await symlink(home, alias)
  assert.equal((await handler('permissions-repair', { planId: (await plan()).planId })).ok, true)
  assert.equal((await stat(credential)).mode & 0o777, 0o600)
  if (process.getuid() !== 0) {
    assert.ok(argv.every(command => !command.includes('chown')))
    assert.ok(argv.filter(command => command[0] === 'find').every(command => command.includes('-uid')))
  }
})

test('permission repair continues non-root file pass after a blocked directory but reports incomplete repair', { skip: process.getuid?.() === 0 || process.platform !== 'linux' }, async t => {
  const home = await makeHome(t)
  const file = join(home, 'owned')
  await writeFile(file, 'fixture', { mode: 0o400 })
  const subprocess = localSubprocess()
  const spawn = subprocess.spawn
  subprocess.spawn = spec => spec.argv.includes('u+rwx')
    ? { done: Promise.resolve({ exitCode: 1, signal: null }), collected: { stdout: { readFrom: () => ({ text: '' }) }, stderr: { readFrom: () => ({ text: 'Permission denied' }) } } }
    : spawn(spec)
  const { handler } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const { planId } = (await handler('permissions-plan', {})).value
  assert.equal((await handler('permissions-repair', { planId })).ok, false)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
})

test('permission deep check counts foreign owners and limits outstanding plans', async t => {
  const home = await makeHome(t)
  const { handler } = createHost({ env: { DSH_HOME: home } })
  const plan = async () => (await handler('permissions-plan', {})).value
  const { planId } = await plan()
  const original = fs.promises.lstat
  fs.promises.lstat = async (...args) => {
    const info = await original(...args)
    if (args[0] === home) info.uid++
    return info
  }
  syncBuiltinESMExports()
  try {
    const result = await handler('permissions-deep', { planId })
    assert.equal(result.value.ownerIssues, 1)
  } finally { fs.promises.lstat = original; syncBuiltinESMExports() }
  for (let i = 0; i < 64; i++) await plan()
  assert.equal((await handler('permissions-deep', { planId })).error, 'unknown-permission-plan')
})

test('permission deep check scans nested workspace roots exactly once and skips git metadata', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-nested-home-'))
  const parent = await mkdtemp(join(tmpdir(), 'dsh-service-nested-parent-'))
  const standalone = await mkdtemp(join(tmpdir(), 'dsh-service-nested-standalone-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(parent, { recursive: true, force: true }), rm(standalone, { recursive: true, force: true })]))
  // 注册表常见形态：/workspace、/workspace/projects 与 /workspace/projects/<x> 同时注册。
  const child = join(parent, 'projects', 'child')
  const gitObjectDir = join(child, '.git', 'objects', 'aa')
  await mkdir(child, { recursive: true })
  await mkdir(gitObjectDir, { recursive: true })
  await writeFile(join(child, 'editable.dat'), 'x')
  await writeFile(join(gitObjectDir, 'object'), 'git')
  await chmod(join(child, 'editable.dat'), 0o600)
  await chmod(join(gitObjectDir, 'object'), 0o444)
  const { handler } = createHost({ services: { workspaceRegistry: { list: () => [
    { id: 'child', title: 'Child', path: child },
    { id: 'parent', title: 'Parent', path: parent },
    { id: 'standalone', title: 'Standalone', path: standalone },
  ] }, subprocess: localSubprocess() }, env: { DSH_HOME: dshHome } })
  const plan = await handler('permissions-plan', {})
  const deep = await handler('permissions-deep', { planId: plan.value.planId })
  assert.equal(deep.ok, true)
  // 每个非 Git 节点只 stat 一次：dshHome、parent、projects、child、editable.dat、standalone。
  assert.equal(deep.value.scanned, 6)
  assert.equal(deep.value.directoryModeIssues, 0)
  assert.equal(deep.value.fileModeIssues, 0)
  assert.equal(deep.value.samples.length, 0)
})

test('usage lists sessions through the legacy persistence shape whose list() returns bare headers', async (t) => {
  // DSH 0.1.1-rc.2 ~ 0.1.2-rc.1 的 sessionPersistence 同时在位 list() 与 listSnapshots()，
  // 但当时 list() 的契约是「只列 metadata」——返回裸 header（无 revision），
  // listSnapshots() 才返回 {header, revision}。若优先探测 list()，消费方读 record.header.id
  // 得到 undefined.id 而抛错，模型统计在该宿主上永远建不起索引（其余功能不依赖此形状）。
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-legacy-list-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const day = new Date(now).toLocaleDateString('en-CA')
  const header = { id: 'legacy-1', version: 0, createdAt: now, cwd: '/workspace/project' }
  const events = [
    { type: 'request/header', seq: 0, time: now - 2000, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
    { type: 'assistant/message', seq: 1, time: now - 1000, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 10 } } },
  ]
  const persistence = {
    // 旧 list()：裸 header 数组；旧 listSnapshots()：带 revision 的快照。
    list: async () => [header],
    listSnapshots: async () => [{ header, revision: 'rev-legacy' }],
    readFrom: async (id, fromSeq) => ({ meta: {}, events: events.filter((event) => event.seq >= fromSeq) }),
  }
  const { handler } = createHost({
    services: { sessionPersistence: persistence, workspaceRegistry: { list: () => [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }] } },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true, 'the legacy list() shape must not fail the refresh')
  assert.equal(result.value.indexedSessions, 1)
  assert.deepEqual(result.value.failedSessions, [])
  assert.equal(result.value.totals.steps, 1)
  assert.equal(result.value.totals.inputTokens, 100)
  assert.deepEqual(result.value.days[day].totals, {
    steps: 1,
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 300,
    cacheWriteTokens: 10,
    cacheHitRate: 300 / 410,
  })
  // revision 必须取自 listSnapshots()：增量刷新靠它跳过未变会话，丢了就每轮全量重折。
  const stored = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.equal(stored.sessions['legacy-1'].revision, 'rev-legacy')
  // 增量语义仍然成立：revision 未变时不重读事件。
  const unchanged = await handler('usage-refresh', {})
  assert.equal(unchanged.ok, true)
  assert.equal(unchanged.value.totals.steps, 1)
})

test('usage index loads lazily on the first usage read instead of at host mount', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-lazy-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  await new Promise((resolve) => setImmediate(resolve))
  const written = {
    version: 7,
    updatedAt: 1700000000000,
    sessions: {
      late: {
        revision: 'r1',
        lastSeq: 0,
        project: { id: 'p1', title: 'P1', path: '/p1' },
        hours: {},
        modelErrors: {},
        toolErrors: {},
      },
    },
    failedSessions: [],
  }
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(written))
  const read = await handler('usage', {})
  assert.equal(read.ok, true)
  assert.equal(read.value.indexedSessions, 1, 'the index written after mount is picked up on first read')
  assert.equal(read.value.updatedAt, written.updatedAt)
})

test('usage-errors returns the read-only 48h model and tool error summary without folding', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-errors-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const expired = now - 49 * 60 * 60 * 1000
  const modelKey = 'deepseek/deepseek-chat|RATE_LIMIT|429'
  const toolKey = 'edit|FS_NOT_OBSERVED'
  const session = (revision, modelTimes, toolTimes) => ({
    revision,
    lastSeq: 0,
    project: { id: 'p1', title: 'P1', path: '/p1' },
    hours: {},
    modelErrors: {
      [modelKey]: {
        key: modelKey, provider: 'deepseek', model: 'deepseek-chat', code: 'RATE_LIMIT',
        status: 429, message: 'rate limited', recentTimes: modelTimes,
      },
    },
    toolErrors: {
      [toolKey]: {
        key: toolKey, tool: 'edit', code: 'FS_NOT_OBSERVED', message: 'read first', recentTimes: toolTimes,
      },
    },
  })
  const index = {
    version: 7,
    updatedAt: now - 1000,
    sessions: {
      a: session('r1', [now - 1000, now - 2000, expired], [now - 500, expired]),
      b: session('r2', [now - 3000], [expired]),
    },
    failedSessions: [],
  }
  const indexPath = join(dshHome, 'dsh-service-usage-index.json')
  const raw = JSON.stringify(index)
  await writeFile(indexPath, raw)
  let folds = 0
  const { handler } = createHost({
    services: {
      sessionPersistence: {
        listSnapshots: async () => { folds += 1; return [] },
        readFrom: async () => { folds += 1; return { meta: {}, events: [] } },
      },
      workspaceRegistry: { list: () => [] },
    },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('usage-errors', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.updatedAt, index.updatedAt)
  assert.equal(result.value.errors.models.length, 1)
  assert.equal(result.value.errors.models[0].count, 3, 'recent errors aggregate across sessions and drop expired samples')
  assert.equal(result.value.errors.models[0].projectId, 'p1')
  assert.equal(result.value.errors.tools.length, 1)
  assert.equal(result.value.errors.tools[0].count, 1)
  assert.equal(folds, 0, 'the summary never triggers a fold')
  assert.equal(await readFile(indexPath, 'utf8'), raw, 'the summary never rewrites the index')
  const full = await handler('usage', {})
  assert.deepEqual(result.value.errors, full.value.errors, 'the lightweight summary matches the full payload errors')
})

test('usage RPC builds and incrementally refreshes exact daily provider, model, and project totals', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const day = new Date(now).toLocaleDateString('en-CA')
  let revision = 'rev-1'
  let reads = 0
  let events = [
    { type: 'request/header', seq: 0, time: now - 2000, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } }, reason: 'initial' } },
    { type: 'assistant/message', seq: 1, time: now - 1000, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 10 } } },
    { type: 'llm/retry', seq: 2, time: now - 900, data: { retryId: 'r1', turn: 1, step: 0, provider: 'deepseek', mode: 'normal', policyKey: 'default', retry: 1, maxRetries: 2, delayMs: 100, failure: { code: 'RATE_LIMIT', status: 429, message: 'request id abc123 rate limit exceeded after 1.2s' } } },
    { type: 'llm/retry', seq: 3, time: now - 800, data: { retryId: 'r2', turn: 1, step: 0, provider: 'deepseek', mode: 'normal', policyKey: 'default', retry: 2, maxRetries: 2, delayMs: 200, failure: { code: 'RATE_LIMIT', status: 429, message: 'request id xyz789 rate limit exceeded after 2.4s' } } },
    { type: 'turn/end', seq: 4, time: now - 700, data: { turn: 2, reason: { kind: 'error', error: { code: 'AUTH', status: 401, message: 'invalid api key' } } } },
  ]
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'session-1', version: 0, createdAt: now, cwd: '/workspace/project/src' }, revision }],
    async readFrom(id, fromSeq) {
      reads += 1
      assert.equal(id, 'session-1')
      return { meta: { id, version: 0, createdAt: now, cwd: '/workspace/project/src' }, events: events.filter((event) => event.seq >= fromSeq) }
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
  assert.equal(reads, 1)
  assert.deepEqual(first.value.days[day].totals, {
    steps: 1,
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 300,
    cacheWriteTokens: 10,
    cacheHitRate: 300 / 410,
  })
  assert.equal(first.value.days[day].projects[0].id, 'project-1')
  assert.equal(first.value.days[day].projects[0].models[0].id, 'deepseek/deepseek-chat')
  assert.deepEqual(first.value.errors, {
    models: [
      { key: 'deepseek/deepseek-chat|RATE_LIMIT|429', provider: 'deepseek', model: 'deepseek-chat', code: 'RATE_LIMIT', status: 429, message: 'request id abc123 rate limit exceeded after 1.2s', count: 2, projectId: 'project-1', projectTitle: 'Project One' },
      { key: 'deepseek/deepseek-chat|AUTH|401', provider: 'deepseek', model: 'deepseek-chat', code: 'AUTH', status: 401, message: 'invalid api key', count: 1, projectId: 'project-1', projectTitle: 'Project One' },
    ],
    tools: [],
  })

  const unchanged = await handler('usage-refresh', {})
  assert.equal(unchanged.ok, true)
  assert.equal(reads, 1)

  revision = 'rev-2'
  events = events.concat([
    { type: 'request/header', seq: 5, time: now, data: { header: { config: { provider: 'openai', model: 'gpt-5' } }, reason: 'change' } },
    { type: 'assistant/message', seq: 6, time: now + 1, data: { turn: 1, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 50, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
  ])
  const resumed = await handler('usage-refresh', {})
  assert.equal(resumed.ok, true)
  assert.equal(reads, 2)
  assert.equal(resumed.value.days[day].totals.steps, 2)
  assert.deepEqual(resumed.value.days[day].projects[0].models.map((model) => model.id).sort(), ['deepseek/deepseek-chat', 'openai/gpt-5'])

  const cached = await handler('usage', {})
  assert.equal(cached.ok, true)
  assert.equal(cached.value.days[day].totals.steps, 2)
  assert.equal(reads, 2)

  const restarted = createHost({ services: { sessionPersistence: persistence, workspaceRegistry: { list: () => [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }] } }, env: { DSH_HOME: dshHome } })
  const persisted = await restarted.handler('usage', {})
  assert.equal(persisted.ok, true)
  assert.equal(persisted.value.days[day].totals.steps, 2)
  await restarted.handler('usage-refresh', {})
  assert.equal(reads, 2)
})

test('usage refresh folds revised sessions first, skips unchanged reads, and prunes only expired errors', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-incremental-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const header = (id) => ({ id, version: 0, createdAt: now, cwd: '/workspace/project' })
  let snapshots = [
    { header: header('fresh'), revision: 'fresh-r1' },
    { header: header('replay'), revision: 'replay-r1' },
    { header: header('changed'), revision: 'changed-r1' },
    { header: header('deleted'), revision: 'deleted-r1' },
  ]
  const events = {
    fresh: [
      { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'fresh' } } } },
      { type: 'turn/end', seq: 1, time: now, data: { turn: 1, reason: { kind: 'error', error: { code: 'AUTH', status: 401, message: 'invalid api key' } } } },
      { type: 'assistant/message', seq: 2, time: now, data: { usage: { inputTokens: 10 } } },
    ],
    replay: [
      { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'replay' } } } },
      { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 5 } } },
      { type: 'tool/call', seq: 2, time: now, data: { callId: 'call-1', name: 'bash' } },
      { type: 'tool/result', seq: 3, time: now, surfaceOp: 'append', data: { message: { role: 'tool', toolCallId: 'call-1', isError: true, content: [{ type: 'text', text: '[exit code: 1]' }] } } },
    ],
    changed: [
      { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'changed' } } } },
      { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 10 } } },
    ],
    deleted: [
      { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'deleted' } } } },
      { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 7 } } },
    ],
  }
  const reads = []
  const persistence = {
    listSnapshots: async () => snapshots,
    readFrom: async (id, fromSeq) => {
      reads.push({ id, fromSeq })
      return { meta: {}, events: events[id].filter((event) => event.seq >= fromSeq) }
    },
  }
  const host = createHost({ env: { DSH_HOME: dshHome }, services: { sessionPersistence: persistence } })
  t.after(host.dispose)
  const first = await host.handler('usage-refresh', {})
  assert.equal(first.ok, true)
  assert.equal(reads.length, 4)
  host.dispose()

  const file = join(dshHome, 'dsh-service-usage-index.json')
  const stored = JSON.parse(await readFile(file, 'utf8'))
  const oldTime = now - 49 * 60 * 60 * 1000
  const freshError = Object.values(stored.sessions.fresh.modelErrors).find((error) => error.code === 'AUTH')
  assert.ok(freshError)
  freshError.recentTimes = [oldTime, ...freshError.recentTimes]
  stored.sessions.deleted.modelErrors = {
    expired: { key: 'test/deleted|AUTH|401', provider: 'test', model: 'deleted', code: 'AUTH', status: 401, message: 'old', recentTimes: [oldTime] },
  }
  stored.sessions.replay.toolErrorVersion = 0
  delete stored.sessions.replay.toolErrors
  stored.sessions.replay.toolCalls = { 'legacy-call': 'bash' }
  await writeFile(file, JSON.stringify(stored))

  reads.length = 0
  snapshots = snapshots.filter((record) => record.header.id !== 'deleted')
  snapshots.find((record) => record.header.id === 'changed').revision = 'changed-r2'
  events.changed.push({ type: 'assistant/message', seq: 2, time: now, data: { usage: { inputTokens: 20 } } })
  const restarted = createHost({ env: { DSH_HOME: dshHome }, services: { sessionPersistence: persistence } })
  t.after(restarted.dispose)
  const refreshed = await restarted.handler('usage-refresh', {})
  assert.equal(refreshed.ok, true)
  assert.deepEqual(reads, [
    { id: 'changed', fromSeq: 2 },
    { id: 'replay', fromSeq: 0 },
  ], 'revised sessions fold before compatibility replay; unchanged sessions never read')
  assert.equal(refreshed.value.totals.inputTokens, 52)
  assert.equal(refreshed.value.detachedSessions, 1)
  assert.equal(refreshed.value.errors.models.filter((error) => error.model === 'fresh')[0]?.count, 1)
  assert.equal(refreshed.value.errors.models.some((error) => error.model === 'deleted'), false)
  assert.deepEqual(refreshed.value.errors.tools.map((error) => [error.key, error.count]), [['bash|EXIT_1', 1]])

  const after = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(after.sessions.fresh.modelErrors[Object.keys(after.sessions.fresh.modelErrors)[0]].recentTimes.length, 1)
  assert.deepEqual(after.sessions.deleted.modelErrors, {})
  assert.equal(after.sessions.deleted.detached, true)
  assert.equal(after.sessions.deleted.detachedAt >= now, true)
  assert.equal(after.sessions.deleted.lastSeq, 1)
  assert.equal(after.sessions.replay.toolErrorVersion, 1)
  assert.equal(after.sessions.changed.revision, 'changed-r2')
  assert.equal(after.sessions.changed.lastSeq, 2)
})

test('usage RPC groups UTC-hour buckets into the browser local calendar day', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-local-day-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const eventTime = Date.UTC(2026, 7, 19, 17, 30)
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'session-local-day', version: 0, createdAt: eventTime, cwd: '/workspace/project' }, revision: 'rev-1' }],
    readFrom: async () => ({
      meta: { id: 'session-local-day', version: 0, createdAt: eventTime, cwd: '/workspace/project' },
      events: [
        { type: 'request/header', seq: 0, time: eventTime - 1, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
        { type: 'assistant/message', seq: 1, time: eventTime, data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 10 } } },
      ],
    }),
  }
  const { handler } = createHost({
    services: {
      sessionPersistence: persistence,
      workspaceRegistry: { list: () => [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }] },
    },
    env: { DSH_HOME: dshHome },
  })

  const refreshed = await handler('usage-refresh', { timezoneOffsetMinutes: -480 })
  assert.equal(refreshed.ok, true)
  assert.equal(refreshed.value.days['2026-08-20'].totals.steps, 1)
  assert.equal(refreshed.value.days['2026-08-19'], undefined)

  const cached = await handler('usage', { timezoneOffsetMinutes: -480 })
  assert.equal(cached.ok, true)
  assert.equal(cached.value.days['2026-08-20'].totals.inputTokens, 100)
})

test('usage repairs flat tool results once without replaying tokens or inherited failures', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-tool-repair-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const file = join(dshHome, 'dsh-service-usage-index.json')
  const now = Date.now()
  const events = []
  const push = (type, data) => events.push({ type, seq: events.length, time: now, surfaceOp: 'append', data })
  const result = (name, text, code) => {
    const callId = `call-${events.length}`
    push('tool/call', { callId, name })
    push('tool/result', { message: { role: 'tool', toolCallId: callId, isError: !!code, content: [{ type: 'text', text }] }, error: code ? { code } : undefined })
  }
  result('read', 'inherited', 'PARENT')
  push('assistant/message', { usage: { inputTokens: 13 } })
  result('edit', 'private-path', 'FS_EDIT_NOT_FOUND')
  result('bash', 'cancelled: 0, timeout tests\n[exit code: 1]')
  result('bash', '[exit code: 4]\n[exit code: 0]')
  result('bash', 'aborted', 'ABORT_ERR')
  push('tool/ptc-dispatch', { name: 'read', isError: true, error: { code: 'FS_NOT_FOUND' }, content: [] })
  const reads = []
  const persistence = {
    listSnapshots: async () => [{ header: { id: 's', createdAt: now, cwd: '/workspace/project' }, revision: String(events.length) }],
    readFrom: async (_, start) => { reads.push(start); return { inheritedEventCount: 2, events: events.slice(start) } },
  }
  const refresh = () => createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } }).handler('usage-refresh', {})
  const check = (res) => {
    assert.equal(res.ok, true)
    assert.equal(res.value.totals.inputTokens, 13)
    assert.deepEqual(res.value.errors.tools.map(e => [e.key, e.count]), [['bash|EXIT_1', 1], ['edit|FS_EDIT_NOT_FOUND', 1], ['read|FS_NOT_FOUND', 1]])
  }
  check(await refresh())
  const index = JSON.parse(await readFile(file, 'utf8'))
  delete index.sessions.s.toolErrorVersion
  delete index.sessions.s.toolErrors
  index.sessions.s.toolCalls = { 'call-3': 'edit' }
  await writeFile(file, JSON.stringify(index))
  check(await refresh())
  check(await refresh())
  assert.deepEqual(reads, [0, 0])
  assert.doesNotMatch(await readFile(file, 'utf8'), /private-path|call-3/)

  // An unreadable replay must keep the cursor and retry even after restart.
  await writeFile(file, JSON.stringify(index))
  const read = persistence.readFrom
  persistence.readFrom = async () => { throw new Error('unavailable') }
  const failed = await refresh()
  assert.equal(failed.value.failedSessions[0].stale, true)
  assert.equal(failed.value.totals.inputTokens, 13)
  persistence.readFrom = read
  push('assistant/message', { usage: { inputTokens: 7 } })
  const recovered = await refresh()
  assert.equal(recovered.value.totals.inputTokens, 20)
  assert.equal(recovered.value.errors.tools.length, 3)
  const cursor = events.length
  result('bash', '[exit code: 1]')
  const incremental = await refresh()
  assert.equal(incremental.value.errors.tools.find(item => item.key === 'bash|EXIT_1').count, 2)
  assert.equal(incremental.value.totals.inputTokens, 20)
  assert.deepEqual(reads, [0, 0, 0, cursor])
})

test('usage RPC groups direct and code-dispatched tool failures inside the 48-hour window without persisting paths', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-tool-errors-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  // 窗口外样本必须比 48h 更早；沿用旧的 25h 会落回窗口内，断言只会因多一条记录而失败，
  // 看不出是窗口失效——边界值随 USAGE_ERROR_WINDOW_MS 一起改。
  const old = now - 49 * 60 * 60 * 1000
  // 窗口内靠上的样本（30h 前）：24h 口径下会被排除、48h 口径下必须计入，
  // 与上面的 49h 样本一起把窗口夹在 [30h, 49h) 区间内。
  const older = now - 30 * 60 * 60 * 1000
  const events = [
    { type: 'tool/call', seq: 0, time: now - 5000, data: { turn: 0, step: 0, callId: 'call-1', name: 'edit', arguments: '{"file_path":"/workspace/a/README.md"}' } },
    { type: 'tool/result', seq: 1, time: now - 4900, surfaceOp: 'append', sourceEventSeqs: [0], data: { turn: 0, step: 0, message: { id: 'm1', role: 'user', source: { kind: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'call-1', isError: true, content: [{ type: 'text', text: 'Error: edit requires reading "/workspace/a/README.md" first — read the file, then retry' }] }] }, error: { name: 'Error', code: 'FS_NOT_OBSERVED' } } },
    { type: 'tool/call', seq: 2, time: now - 4000, data: { turn: 0, step: 1, callId: 'call-2', name: 'edit', arguments: '{"file_path":"/workspace/b/client.js"}' } },
    { type: 'tool/result', seq: 3, time: now - 3900, surfaceOp: 'append', sourceEventSeqs: [2], data: { turn: 0, step: 1, message: { id: 'm2', role: 'user', source: { kind: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'call-2', isError: true, content: [{ type: 'text', text: 'Error: edit requires reading "/workspace/b/client.js" first — read the file, then retry' }] }] }, error: { name: 'Error', code: 'FS_NOT_OBSERVED' } } },
    { type: 'tool/code-dispatch-start', seq: 4, time: now - 3000, data: { rootCallId: 'root', parentCallId: 'root', subCallId: 'root:code:0', name: 'grep', arguments: { path: '/missing/one' } } },
    { type: 'tool/code-dispatch', seq: 5, time: now - 2900, data: { rootCallId: 'root', parentCallId: 'root', subCallId: 'root:code:0', name: 'grep', arguments: { path: '/missing/one' }, isError: true, content: [{ type: 'text', text: 'Error: grep search failed (exit 2): rg: /missing/one: No such file or directory (os error 2)' }] } },
    { type: 'tool/code-dispatch', seq: 6, time: now - 2800, data: { rootCallId: 'root', parentCallId: 'root', subCallId: 'root:code:1', name: 'bash', arguments: { command: 'false' }, isError: false, content: [{ type: 'text', text: '[exit code: 1]' }] } },
    { type: 'tool/call', seq: 7, time: old - 100, data: { turn: 0, step: 2, callId: 'old-call', name: 'write', arguments: '{"file_path":"/old/path"}' } },
    { type: 'tool/result', seq: 8, time: old, surfaceOp: 'append', sourceEventSeqs: [7], data: { turn: 0, step: 2, message: { id: 'm3', role: 'user', source: { kind: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'old-call', isError: true, content: [{ type: 'text', text: 'Error: write failed for /old/path' }] }] }, error: { name: 'FsError', code: 'EACCES' } } },
    { type: 'tool/call', seq: 9, time: older - 100, data: { turn: 0, step: 3, callId: 'older-call', name: 'read', arguments: '{"file_path":"/workspace/c/README.md"}' } },
    { type: 'tool/result', seq: 10, time: older, surfaceOp: 'append', sourceEventSeqs: [9], data: { turn: 0, step: 3, message: { id: 'm4', role: 'user', source: { kind: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'older-call', isError: true, content: [{ type: 'text', text: 'Error: read failed: permission denied for /workspace/c/README.md' }] }] }, error: { name: 'FsError' } } },
  ]
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'tool-session', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'tool-rev' }],
    readFrom: async () => ({ meta: {}, events }),
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence, workspaceRegistry: { list: () => [{ id: 'project', title: 'Project', path: '/workspace/project' }] } }, env: { DSH_HOME: dshHome } })

  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.errors.tools, [
    { key: 'edit|FS_NOT_OBSERVED', tool: 'edit', code: 'FS_NOT_OBSERVED', message: 'edit requires reading <path> first — read the file, then retry', count: 2, projectId: 'project', projectTitle: 'Project' },
    { key: 'bash|EXIT_1', tool: 'bash', code: 'EXIT_1', message: 'bash command exited with code 1', count: 1, projectId: 'project', projectTitle: 'Project' },
    { key: 'grep|PATH_NOT_FOUND', tool: 'grep', code: 'PATH_NOT_FOUND', message: 'grep search failed: <path> not found', count: 1, projectId: 'project', projectTitle: 'Project' },
    { key: 'read|PERMISSION_DENIED', tool: 'read', code: 'PERMISSION_DENIED', message: 'read failed: permission denied for <path>', count: 1, projectId: 'project', projectTitle: 'Project' },
  ])
  const stored = await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8')
  assert.doesNotMatch(stored, /\/workspace\/a|\/workspace\/b|\/workspace\/c|\/missing\/one|\/old\/path/)
})

test('usage indexes a read_image failure with no error code as IMAGE_NOT_SUPPORTED', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-image-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const events = [
    { type: 'tool/call', seq: 0, time: now - 5000, data: { turn: 0, step: 0, callId: 'img-1', name: 'read_image', arguments: '{"file_path":"/workspace/pic.png"}' } },
    { type: 'tool/result', seq: 1, time: now - 4900, surfaceOp: 'append', sourceEventSeqs: [0], data: {
      turn: 0, step: 0, message: { id: 'm1', role: 'user', source: { kind: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'img-1', isError: true, content: [{ type: 'text', text: 'Error: cannot read "/workspace/pic.png" as an image: model "deepseek-v4" does not declare image input; switch to an image-capable model to read images' }] }] } } },
  ]
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'img-session', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'img-rev' }],
    readFrom: async () => ({ meta: {}, events }),
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence, workspaceRegistry: { list: () => [{ id: 'project', title: 'Project', path: '/workspace/project' }] } }, env: { DSH_HOME: dshHome } })

  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.errors.tools, [
    { key: 'read_image|IMAGE_NOT_SUPPORTED', tool: 'read_image', code: 'IMAGE_NOT_SUPPORTED', message: 'read_image failed: the current model does not support image input; switch to an image-capable model', count: 1, projectId: 'project', projectTitle: 'Project' },
  ])
  const stored = await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8')
  assert.doesNotMatch(stored, /deepseek-v4|pic\.png/)
})

test('usage index skips inherited fork events and retains deleted sessions', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-fork-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const time = new Date(2026, 7, 19, 8).getTime()
  let snapshots = [{ header: { id: 'fork', version: 0, createdAt: time, cwd: '/workspace', seedLength: 2 }, revision: 'a' }]
  const persistence = {
    listSnapshots: async () => snapshots,
    readFrom: async () => ({ meta: { ...snapshots[0].header, seedLength: 2 }, events: [
      { type: 'request/header', seq: 0, time, data: { header: { config: { provider: 'inherited', model: 'old' } }, reason: 'seed' } },
      { type: 'assistant/message', seq: 1, time, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 999, outputTokens: 999, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
      { type: 'request/header', seq: 2, time, data: { header: { config: { provider: 'anthropic', model: 'claude' } }, reason: 'resume' } },
      { type: 'assistant/message', seq: 3, time, data: { turn: 1, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 60, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
    ] }),
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const built = await handler('usage-refresh', {})
  assert.equal(built.value.totals.steps, 1)
  assert.equal(built.value.totals.inputTokens, 60)
  snapshots = []
  const deleted = await handler('usage-refresh', {})
  // 保留策略：会话被删后其贡献永久留在索引里，只打 detached 标记；总量不缩水。
  assert.equal(deleted.value.totals.steps, 1)
  assert.equal(deleted.value.totals.inputTokens, 60)
  assert.equal(deleted.value.indexedSessions, 1)
  assert.equal(deleted.value.detachedSessions, 1)
  // 会话回来时自动摘掉标记，用量不重复计入。
  snapshots = [{ header: { id: 'fork', version: 0, createdAt: time, cwd: '/workspace', seedLength: 2 }, revision: 'a' }]
  const restored = await handler('usage-refresh', {})
  assert.equal(restored.value.totals.steps, 1)
  assert.equal(restored.value.totals.inputTokens, 60)
  assert.equal(restored.value.detachedSessions, 0)
})

test('usage index reads alpha.4 inheritedEventCount while retaining old header fallback', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-alpha4-fork-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const time = new Date(2026, 7, 19, 8).getTime()
  const header = { id: 'alpha4-fork', version: 0, createdAt: time, cwd: '/workspace', isSeeded: true }
  let snapshots = [{ header, revision: 'a' }]
  let events = [
    { type: 'request/header', seq: 0, time, data: { header: { config: { provider: 'inherited', model: 'old' } }, reason: 'seed' } },
    { type: 'assistant/message', seq: 1, time, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 999, outputTokens: 999, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
    { type: 'request/header', seq: 2, time, data: { header: { config: { provider: 'anthropic', model: 'claude' } }, reason: 'resume' } },
    { type: 'assistant/message', seq: 3, time, data: { turn: 1, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 60, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
  ]
  const reads = []
  const persistence = {
    listSnapshots: async () => snapshots,
    readFrom: async (id, fromSeq) => {
      reads.push({ id, fromSeq })
      return { meta: header, inheritedEventCount: 2, fromSeq, events: events.filter((event) => event.seq >= fromSeq) }
    },
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const built = await handler('usage-refresh', {})
  assert.equal(built.value.totals.steps, 1)
  assert.equal(built.value.totals.inputTokens, 60)
  assert.deepEqual(reads, [{ id: 'alpha4-fork', fromSeq: 0 }])

  snapshots = [{ header, revision: 'b' }]
  events = events.concat([
    { type: 'request/header', seq: 4, time, data: { header: { config: { provider: 'openai', model: 'gpt-5' } }, reason: 'next' } },
    { type: 'assistant/message', seq: 5, time, data: { turn: 2, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 40, outputTokens: 8, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
  ])
  const resumed = await handler('usage-refresh', {})
  assert.equal(resumed.value.totals.steps, 2)
  assert.equal(resumed.value.totals.inputTokens, 100)
  assert.deepEqual(reads, [{ id: 'alpha4-fork', fromSeq: 0 }, { id: 'alpha4-fork', fromSeq: 4 }])
})

test('usage ignores assistant steps whose provider reports no token data', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-no-tokens-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const day = new Date(now).toLocaleDateString('en-CA')
  const events = [
    { type: 'request/header', seq: 0, time: now - 2000, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } }, reason: 'initial' } },
    { type: 'assistant/message', seq: 1, time: now - 1000, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] } } },
    { type: 'assistant/message', seq: 2, time: now - 500, data: { turn: 0, step: 1, message: { role: 'assistant', content: [] }, usage: { inputTokens: 40, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
  ]
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'no-usage-session', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'rev-1' }],
    readFrom: async () => ({ meta: {}, events }),
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence, workspaceRegistry: { list: () => [{ id: 'project', title: 'Project', path: '/workspace/project' }] } }, env: { DSH_HOME: dshHome } })

  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.days[day].totals.steps, 1)
  assert.equal(result.value.days[day].totals.inputTokens, 40)
  assert.equal(result.value.days[day].totals.outputTokens, 10)
  assert.equal(result.value.days[day].totals.cacheReadTokens, 0)
  assert.deepEqual(result.value.days[day].projects[0].models.map((model) => model.id), ['deepseek/deepseek-chat'])
  assert.equal('missingUsage' in result.value.days[day].totals, false)
  assert.equal('missingUsage' in result.value.days[day].projects[0].models[0].totals, false)
})

test('usage retention keeps deleted sessions in totals and exposes the hourly punch-card grid', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-retain-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  // 固定 UTC 时刻，避免用例随运行时的本地时区漂移：08:00Z 在 tz=0 下即 8 时。
  const eventTime = Date.UTC(2026, 7, 19, 8, 30)
  const projectDir = join(dshHome, 'kept-project')
  await mkdir(projectDir, { recursive: true })
  const header = { id: 'retained', version: 0, createdAt: eventTime, cwd: projectDir }
  let snapshots = [{ header, revision: 'r1' }]
  const events = [
    { type: 'request/header', seq: 0, time: eventTime, data: { header: { config: { provider: 'test', model: 'test-model' } } } },
    { type: 'assistant/message', seq: 1, time: eventTime, data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
  ]
  const persistence = {
    list: async () => snapshots,
    open: async () => ({ inheritedEventCount: 0, read: async (from) => ({ events: events.filter((event) => event.seq >= (from ?? 0)) }), close: async () => {} }),
  }
  const { handler } = createHost({
    services: { sessionPersistence: persistence, workspaceRegistry: { list: () => [{ id: 'project-1', title: 'Project One', path: projectDir }] } },
    env: { DSH_HOME: dshHome },
  })
  const built = await handler('usage-refresh', {})
  assert.equal(built.value.detachedSessions, 0)
  // 小时桶（星期 × 小时）随载荷下发：2026-08-19 是周三 → weekday 2（周一为 0）。
  const slot = built.value.hours.find((bucket) => bucket.totals.steps === 1)
  assert.ok(slot, 'the hourly punch-card grid must carry the folded bucket')
  assert.equal(slot.weekday, 2)
  assert.equal(slot.hour, 8)
  assert.equal(slot.totals.inputTokens, 100)
  assert.equal(slot.projects[0].id, 'project-1')

  // 删除会话：历史用量必须原样保留，只标记 detached。
  snapshots = []
  const deleted = await handler('usage-refresh', {})
  assert.equal(deleted.value.detachedSessions, 1)
  assert.equal(deleted.value.indexedSessions, 1)
  assert.equal(deleted.value.totals.inputTokens, 100)
  assert.equal(deleted.value.totals.steps, 1)
  // 项目文件夹仍存在 → 项目入口照常可见。
  assert.equal(deleted.value.projects.find((project) => project.id === 'project-1').missing, false)
  assert.equal(deleted.value.hours.length, 1)

  // 项目文件夹消失：只在项目维度标记 missing，总量与小时桶不受影响。
  const missingDir = join(dshHome, 'gone-project')
  await mkdir(missingDir, { recursive: true })
  snapshots = [{ header: { ...header, id: 'other', cwd: missingDir }, revision: 'r1' }]
  const withMissing = await handler('usage-refresh', {})
  const other = withMissing.value.projects.find((project) => project.id === `cwd:${missingDir}`)
  assert.equal(other.missing, false, 'project folder currently exists')
  await rm(missingDir, { recursive: true, force: true })
  const afterRemoval = await handler('usage-refresh', {})
  assert.equal(afterRemoval.value.projects.find((project) => project.id === `cwd:${missingDir}`).missing, true)
  assert.equal(afterRemoval.value.totals.inputTokens, 200, 'missing project still counts toward the total')
})

test('usage projects sort by most recent recorded statistics with alphabetical tie-breaker', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-project-recency-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const dirs = {}
  for (const name of ['alpha', 'beta', 'gamma', 'delta', 'zeta']) {
    dirs[name] = join(dshHome, name)
    await mkdir(dirs[name], { recursive: true })
  }
  const workspaces = [
    { id: 'p-alpha', title: 'Alpha', path: dirs.alpha },
    { id: 'p-beta', title: 'Beta', path: dirs.beta },
    { id: 'p-gamma', title: 'Gamma', path: dirs.gamma },
    { id: 'p-delta', title: 'Delta', path: dirs.delta },
    { id: 'p-zeta', title: 'Zeta', path: dirs.zeta },
  ]
  const eventsBySession = {
    's-alpha': [
      { seq: 0, time: Date.parse('2026-08-18T08:00:00.000Z'), type: 'request/header', data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
      { seq: 1, time: Date.parse('2026-08-18T08:15:00.000Z'), type: 'assistant/message', data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
    ],
    's-beta': [
      { seq: 0, time: Date.parse('2026-08-20T09:00:00.000Z'), type: 'request/header', data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
      { seq: 1, time: Date.parse('2026-08-20T09:10:00.000Z'), type: 'assistant/message', data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
    ],
    's-gamma': [
      { seq: 0, time: Date.parse('2026-08-20T09:00:00.000Z'), type: 'request/header', data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
      { seq: 1, time: Date.parse('2026-08-20T09:20:00.000Z'), type: 'assistant/message', data: { usage: { inputTokens: 50, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
    ],
    's-zeta': [
      { seq: 0, time: Date.parse('2026-08-20T15:00:00.000Z'), type: 'request/header', data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
      { seq: 1, time: Date.parse('2026-08-20T15:05:00.000Z'), type: 'assistant/message', data: { usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
    ],
    // Delta 只有会话但没有 token 统计，应排在最后。
    's-delta': [
      { seq: 0, time: Date.parse('2026-08-21T12:00:00.000Z'), type: 'request/header', data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
    ],
  }
  const snapshots = [
    { header: { id: 's-alpha', cwd: dirs.alpha }, revision: 'r1' },
    { header: { id: 's-beta', cwd: dirs.beta }, revision: 'r1' },
    { header: { id: 's-gamma', cwd: dirs.gamma }, revision: 'r1' },
    { header: { id: 's-delta', cwd: dirs.delta }, revision: 'r1' },
    { header: { id: 's-zeta', cwd: dirs.zeta }, revision: 'r1' },
  ]
  const { handler } = createHost({
    services: {
      sessionPersistence: {
        listSnapshots: async () => snapshots,
        readFrom: async (id) => ({ meta: {}, events: eventsBySession[id] || [] }),
      },
      workspaceRegistry: { list: () => workspaces },
    },
    env: { DSH_HOME: dshHome },
  })
  const built = await handler('usage-refresh', {})
  assert.equal(built.ok, true)
  // Zeta (08-20T15) > Beta & Gamma (08-20T09, 同小时按名称 Beta < Gamma) > Alpha (08-18T08) > Delta (无统计, lastUsedAt=0)
  assert.deepEqual(
    built.value.projects.map((project) => project.id),
    ['p-zeta', 'p-beta', 'p-gamma', 'p-alpha', 'p-delta'],
  )
  assert.equal(built.value.projects[0].lastUsedAt, Date.parse('2026-08-20T15:00:00.000Z'))
  assert.equal(built.value.projects[4].lastUsedAt, 0)
})

test('usage index version mismatch retains deleted sessions without detached flag as detached history', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-rebuild-deleted-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const ghostHours = { '2026-08-19T07': { totals: { steps: 2, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }, models: {} } }
  const keptHours = { '2026-08-19T08': { totals: { steps: 1, inputTokens: 60, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0 }, models: {} } }
  const stale = {
    version: 4,
    updatedAt: now,
    sessions: {
      // ghost 在升级前源文件已被删除，但旧索引未打 detached 标记——绝不能在版本升级时丢失历史数据！
      ghost: { revision: 'r1', lastSeq: 2, project: { id: 'p1', title: 'Ghost' }, currentModel: null, hours: ghostHours },
      // kept 是已经带有 detached 标记的会话
      kept: { revision: 'r2', lastSeq: 3, project: { id: 'p2', title: 'Kept', path: '/gone/project' }, currentModel: null, hours: keptHours, detached: true, detachedAt: now },
    },
  }
  await mkdir(dshHome, { recursive: true })
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(stale))
  const persistence = {
    listSnapshots: async () => [],
    readFrom: async () => ({ meta: {}, events: [] }),
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true)
  // ghost 与 kept 两个会话全部完好保留在索引中，历史 token 不缩水
  assert.equal(result.value.indexedSessions, 2)
  assert.equal(result.value.detachedSessions, 2, 'ghost is safely converted to detached history instead of dropped')
  assert.equal(result.value.totals.steps, 3)
  assert.equal(result.value.totals.inputTokens, 160)
  const stored = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.equal(stored.version, 7)
  assert.equal(stored.sessions.ghost.detached, true)
  assert.equal(stored.sessions.ghost.rebuildPending, undefined)
  assert.equal(stored.sessions.kept.detached, true)
})

test('usage index version bump without a fold-contract change keeps every bucket and reads nothing', async (t) => {
  // v5→v6 只加了 detached / failedSessions 记账字段，折叠函数逐字节未变（口径在 v5 定稿）。
  // 那时把「索引版本变了」当成「口径变了」而强制全量重折，会让 v5 索引升到 v6 时重读全部会话：
  // 旧日志读不动时每次刷新都重报一批「会话读取失败」，且失败不清标记、永远重试。
  // 升级索引版本号**不等于**折叠口径变更，故 v5/v6 桶必须原样沿用、一次日志都不读。
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-bump-no-refold-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const hours = { '2026-08-19T08': { totals: { steps: 2, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }, models: {} } }
  const stale = {
    version: 5,
    updatedAt: now,
    sessions: {
      'live-1': { revision: 'r-same', lastSeq: 1, project: { id: 'p', title: 'Live' }, currentModel: null, hours },
      // 真实场景：这一条会被 v6 迁移错误地打上 rebuildPending，此后每轮都重读重报。
      'stuck-1': { revision: 'r-stuck', lastSeq: 1, project: { id: 'p', title: 'Stuck' }, currentModel: null, hours, rebuildPending: true },
    },
  }
  await mkdir(dshHome, { recursive: true })
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(stale))
  const readOffsets = []
  const persistence = {
    listSnapshots: async () => [
      { header: { id: 'live-1', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'r-same' },
      { header: { id: 'stuck-1', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'r-stuck' },
    ],
    readFrom: async (id, fromSeq) => { readOffsets.push(`${id}:${fromSeq}`); throw new Error('legacy log unreadable') },
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true)
  assert.deepEqual(readOffsets, [], 'an aligned fold contract must not re-read any session log')
  assert.deepEqual(result.value.failedSessions, [], 'no session may be reported as read-failed')
  assert.equal(result.value.indexedSessions, 2)
  // 历史桶一字不动地留下，总量不缩水
  assert.equal(result.value.totals.steps, 4)
  assert.equal(result.value.totals.inputTokens, 200)
  const stored = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.equal(stored.version, 7)
  // 误加的历史标记必须被清掉，否则它会跨重启继续触发全量重读
  assert.equal(stored.sessions['live-1'].rebuildPending, undefined)
  assert.equal(stored.sessions['stuck-1'].rebuildPending, undefined)
})

test('usage index version mismatch rebuilds live sessions from seq 0 when the fold contract is older', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-rebuild-live-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const oldHours = { '2026-08-19T08': { totals: { steps: 1, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }, models: {} } }
  const stale = {
    // v4 的桶口径落后（当时无 usage 的步骤也计为步骤），必须从 seq 0 重折。
    version: 4,
    updatedAt: now,
    sessions: {
      'live-1': { revision: 'r-same', lastSeq: 1, project: { id: 'p', title: 'Live' }, currentModel: null, hours: oldHours },
    },
  }
  await mkdir(dshHome, { recursive: true })
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(stale))
  const readOffsets = []
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'live-1', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'r-same' }],
    readFrom: async (id, fromSeq) => {
      readOffsets.push(fromSeq)
      return {
        events: [
          { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'anthropic', model: 'claude' } } } },
          { type: 'assistant/message', seq: 1, time: now, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 150, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
        ],
      }
    },
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true)
  // 必须从 seq 0 开始全量重折（而不是增量），不能因为 revision 相同而跳过
  assert.deepEqual(readOffsets, [0])
  // 新折读结果替换旧摘要，token 准确为 150，绝不能在旧值 100 上重复累加为 250
  assert.equal(result.value.totals.steps, 1)
  assert.equal(result.value.totals.inputTokens, 150)
  const stored = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.equal(stored.version, 7)
  assert.equal(stored.sessions['live-1'].rebuildPending, undefined)
})

test('usage index version mismatch preserves old summary on rebuild failure and keeps rebuildPending across restarts', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-rebuild-fail-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const oldHours = { '2026-08-19T08': { totals: { steps: 1, inputTokens: 80, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }, models: {} } }
  const stale = {
    // v4 桶口径落后 → 迁移会打 rebuildPending；读取失败时该标记必须跨重启保留以便重试。
    version: 4,
    updatedAt: now,
    sessions: {
      fragile: { revision: 'r1', lastSeq: 1, project: { id: 'p', title: 'Fragile' }, currentModel: null, hours: oldHours },
    },
  }
  await mkdir(dshHome, { recursive: true })
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(stale))
  let failRead = true
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'fragile', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'r1' }],
    readFrom: async (id, fromSeq) => {
      if (failRead) throw new Error('simulated-disk-read-failure')
      return {
        events: [
          { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'anthropic', model: 'claude' } } } },
          { type: 'assistant/message', seq: 1, time: now, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 90, outputTokens: 15, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
        ],
      }
    },
  }
  const host1 = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const result1 = await host1.handler('usage-refresh', {})
  assert.equal(result1.ok, true)
  assert.equal(result1.value.failedSessions[0]?.code, 'session-read-failed')
  assert.equal(result1.value.failedSessions[0]?.stale, true)
  // 重折失败时旧摘要不丢，总量依然能统计到
  assert.equal(result1.value.totals.inputTokens, 80)
  const stored1 = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.equal(stored1.version, 7)
  assert.equal(stored1.sessions.fragile.rebuildPending, true, 'rebuildPending must persist to disk on failure')

  // 模拟宿主重启：重新初始化 host 读取存盘的索引，rebuildPending 跨重启保留
  failRead = false
  const host2 = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const result2 = await host2.handler('usage-refresh', {})
  assert.equal(result2.ok, true)
  assert.deepEqual(result2.value.failedSessions, [])
  // 恢复后成功重折，新值 90 替换旧值 80，rebuildPending 清除
  assert.equal(result2.value.totals.inputTokens, 90)
  const stored2 = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.equal(stored2.sessions.fragile.rebuildPending, undefined)
})

test('usage index tolerates missing and malformed persisted failure lists in both RPCs', async (t) => {
  for (const [label, failedSessions] of [['missing', undefined], ['null', null], ['not an array', 'not-an-array'], ['null entry', [null]]]) {
    await t.test(label, async (t) => {
      const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-tampered-'))
      t.after(() => rm(dshHome, { recursive: true, force: true }))
      const tampered = {
        version: 7,
        updatedAt: Date.now(),
        failedSessions,
        sessions: { kept: { revision: 'r', lastSeq: 0, project: { id: 'p', title: 'Kept' }, currentModel: null, hours: {} } },
      }
      await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(tampered))
      const persistence = { listSnapshots: async () => [{ header: { id: 'unreadable' }, revision: 'r' }], readFrom: async () => { throw new Error('fixture unavailable') } }
      const host = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
      t.after(() => host.dispose())
      const cached = await host.handler('usage', {})
      assert.equal(cached.ok, true)
      assert.deepEqual(cached.value.failedSessions, [])
      assert.equal(cached.value.indexedSessions, 1)
      const refreshed = await host.handler('usage-refresh', {})
      assert.equal(refreshed.ok, true)
      assert.deepEqual(refreshed.value.failedSessions.map(({ id }) => id), ['unreadable'])
      assert.equal(refreshed.value.indexedSessions, 1)
    })
  }
})

test('backup creation tolerates tar volatile-source warnings when the archive provably covers staging', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-retry-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions', 'workspace'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session.jsonl'), '{"type":"session"}\n')

  // ZFS-FUSE 等挂载会让 tar 对静态 staging 树误报「读取期间变化」（退出码 1，归档完整）。
  // 真跑 tar 产出真实归档，但把退出码/stderr 伪造成该告警形态。
  const realSubprocess = localSubprocess()
  let tarCalls = 0
  const subprocess = {
    resolveExecutable: realSubprocess.resolveExecutable,
    spawn(spec) {
      tarCalls += 1
      const handle = realSubprocess.spawn(spec)
      return {
        collected: {
          stdout: handle.collected.stdout,
          stderr: { readFrom: () => ({ text: 'sessions/workspace/session.jsonl: file changed as we read it\n' }) },
        },
        done: handle.done.then((outcome) => ({ ...outcome, exitCode: 1, signal: null })),
      }
    },
  }
  const { handler, rawHandler } = createHost({ services: { subprocess }, env: { DSH_HOME: dshHome } })

  const result = await handler('backup-create', {})
  assert.equal(result.ok, true, JSON.stringify(result))
  const rawFailure = await rawHandler('backup-delete', { id: 'forged' })
  assert.equal(typeof rawFailure.error, 'object')
  assert.equal(rawFailure.error.code, 'internal')
  assert.equal(rawFailure.error.message, 'unknown-backup')
  assert.equal((await handler('backup-inspect', { id: result.value.item.id })).value.validForRestore, true)
  assert.equal(tarCalls, 1, 'a verified archive is published without retrying the whole backup')
  assert.equal((await handler('backup-list', {})).value.items.length, 1)
  assert.deepEqual((await readdir(join(dshHome, 'backups'))).filter((name) => name.startsWith('.staging-')), [])
})

test('backup creation rejects a volatile-source archive that does not cover the staging tree', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-incomplete-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions', 'workspace'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session.jsonl'), '{"type":"session"}\n')
  await writeFile(join(dshHome, 'sessions', 'workspace', 'other.jsonl'), '{"type":"session"}\n')

  // 真跑 tar，但用 --exclude 漏掉一个已暂存文件，模拟「警告为真、归档确实缺内容」。
  const realSubprocess = localSubprocess()
  const subprocess = {
    resolveExecutable: realSubprocess.resolveExecutable,
    spawn(spec) {
      const [flag, output, ...operands] = spec.argv.slice(1)
      assert.equal(flag, '-czf')
      const patched = ['--exclude', 'session.jsonl', flag, output, ...operands]
      const handle = realSubprocess.spawn({ ...spec, argv: [spec.argv[0], ...patched] })
      return {
        collected: {
          stdout: handle.collected.stdout,
          stderr: { readFrom: () => ({ text: 'sessions/workspace/session.jsonl: file changed as we read it\n' }) },
        },
        done: handle.done.then((outcome) => ({ ...outcome, exitCode: 1, signal: null })),
      }
    },
  }
  const { handler } = createHost({ services: { subprocess }, env: { DSH_HOME: dshHome } })

  const result = await handler('backup-create', {})
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.error, 'backup-archive-incomplete')
  assert.equal((await handler('backup-list', {})).value.items.length, 0)
  assert.deepEqual((await readdir(join(dshHome, 'backups'))).filter((name) => name.startsWith('.staging-')), [])
})

test('backup creation keeps failing on tar errors that are not volatile-source warnings', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-fatal-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions', 'workspace'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session.jsonl'), '{"type":"session"}\n')

  const realSubprocess = localSubprocess()
  const subprocess = {
    resolveExecutable: realSubprocess.resolveExecutable,
    spawn(spec) {
      const handle = realSubprocess.spawn(spec)
      return {
        collected: {
          stdout: handle.collected.stdout,
          stderr: { readFrom: () => ({ text: 'tar: sessions/workspace/session.jsonl: Cannot open: Input/output error\n' }) },
        },
        done: handle.done.then((outcome) => ({ ...outcome, exitCode: 2, signal: null })),
      }
    },
  }
  const { handler } = createHost({ services: { subprocess }, env: { DSH_HOME: dshHome } })

  const result = await handler('backup-create', {})
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.error.startsWith('tar-failed'), true)
  assert.equal((await handler('backup-list', {})).value.items.length, 0)
})

test('backup progress RPC exposes phase snapshots during creation and goes idle afterwards', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-progress-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const sessionBytes = 4096
  await mkdir(join(dshHome, 'sessions', 'workspace'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session.jsonl'), 'x'.repeat(sessionBytes))

  const realSubprocess = localSubprocess()
  let releaseTar
  const tarGate = new Promise((resolve) => { releaseTar = resolve })
  let tarCalls = 0
  const subprocess = {
    resolveExecutable: realSubprocess.resolveExecutable,
    spawn(spec) {
      tarCalls += 1
      if (tarCalls === 1) {
        return {
          collected: { stderr: { readFrom: () => ({ text: '' }) } },
          done: tarGate.then(() => ({ exitCode: 0, signal: null })),
        }
      }
      return realSubprocess.spawn(spec)
    },
  }
  const { handler } = createHost({ services: { subprocess }, env: { DSH_HOME: dshHome } })

  assert.deepEqual(await handler('backup-progress', {}), { ok: true, value: { active: false } })

  const creating = handler('backup-create', {})
  let snapshot
  for (let index = 0; index < 200; index += 1) {
    snapshot = (await handler('backup-progress', {})).value
    if (snapshot.active === true && snapshot.phase === 'archive') break
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal(snapshot.active, true, JSON.stringify(snapshot))
  assert.equal(snapshot.phase, 'archive')
  // 总量口径 = 会话整树 + 三份配置 + 各 profile 清单 + 归档元数据（meta），
  // 复制结束时 copiedBytes 必须已经补上 meta 的字节，不得出现「已复制 > 总量」。
  assert.equal(snapshot.totalBytes, snapshot.copiedBytes)
  assert.ok(snapshot.totalBytes > sessionBytes, 'meta bytes are counted into the copy phase总byte口径')
  assert.equal(snapshot.archiveBytes, 0)

  releaseTar()
  const created = await creating
  assert.equal(created.ok, true, JSON.stringify(created))
  assert.deepEqual(await handler('backup-progress', {}), { ok: true, value: { active: false } })
  assert.equal((await handler('backup-inspect', { id: created.value.item.id })).value.validForRestore, true)
})

test('backup creation stages sessions through the persistence raw-artifact seam and encodes backend-compatible zstd frames', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-seam-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'settings.yaml'), 'theme: system\n')
  // 会话文件不存在也没关系：seam 只读承诺前缀文本，不读物理字节。
  const header = '{"type":"session/header","id":"s1","cwd":"/workspace"}\n'
  const events = '{"type":"user/message"}\n{"type":"assistant/message"}\n'
  const content = header + events
  const union = {
    supportsRawArtifacts: true,
    async listSnapshots() {
      return [{ header: { id: 's1', cwd: '/workspace' }, revision: 'r1' }]
    },
    async readRaw(id) {
      assert.equal(id, 's1')
      return { meta: { id: 's1' }, filename: 'session.jsonl', content }
    },
    locate(entry) {
      assert.equal(entry.id, 's1')
      return { kind: 'jsonl', path: join(dshHome, 'sessions', '..project-a', 'enc-id-1', 'session.jsonl.zstd') }
    },
  }
  const { handler } = createHost({
    services: { subprocess: localSubprocess(), sessionPersistence: union },
    env: { DSH_HOME: dshHome },
  })

  const created = await handler('backup-create', {})
  assert.equal(created.ok, true, JSON.stringify(created))

  const extractDir = join(dshHome, 'extracted')
  await mkdir(extractDir, { recursive: true })
  await new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xzf', join(dshHome, 'backups', created.value.item.name), '-C', extractDir])
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr)))
  })
  const artifact = join(extractDir, 'sessions', '..project-a', 'enc-id-1', 'session.jsonl.zstd')
  const bytes = await readFile(artifact)
  // 首帧必须恰好是一行 header（后端 assertZstdHeaderFrame 约束）；分帧压缩保证首帧独立。
  const compressAsync = promisify(zstdCompress)
  const headerAlone = await compressAsync(header, { params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 } })
  assert.equal(zstdDecompressSync(bytes.subarray(0, headerAlone.length)).toString('utf8'), header, 'first frame is exactly the header line')
  // 事件帧必须存在：文件大于仅 header 帧，且去掉首帧后的余量能解出事件原文。
  assert.equal(zstdDecompressSync(bytes.subarray(headerAlone.length)).toString('utf8'), events, 'event frame carries the event payload')
  assert.ok(bytes.length > headerAlone.length + 8, 'event frame is attached')
  assert.equal((await handler('backup-inspect', { id: created.value.item.id })).value.validForRestore, true)
  assert.deepEqual((await readdir(join(dshHome, 'backups'))).filter((name) => name.startsWith('.staging-')), [])
})

test('backup-list bounds parallel stats, filters non-archives and drains on failure', async (t) => {
  const home = await makeHome(t, 'dsh-backup-stats-')
  const dir = join(home, 'backups')
  await mkdir(dir, { recursive: true })
  const names = Array.from({ length: 13 }, (_, n) => `dsh-backup-20261221-1100${String(n).padStart(2, '0')}.tar.gz`)
  for (const name of names) await writeFile(join(dir, name), 'abc')
  await writeFile(join(dir, 'ignore.txt'), 'unrelated')
  await symlink(names[0], join(dir, 'dsh-backup-20261221-110059.tar.gz'))
  const host = createHost({ env: { DSH_HOME: home } })
  t.after(host.dispose)
  const original = fsPromises.stat
  let active = 0, peak = 0, calls = 0, fail = false
  fsPromises.stat = async (path, ...args) => {
    if (typeof path !== 'string' || dirname(path) !== dir) return original(path, ...args)
    const n = ++calls
    peak = Math.max(peak, ++active)
    try {
      await new Promise((resolve) => setImmediate(resolve))
      if (fail && n === 1) throw new Error('stat failed')
      return await original(path, ...args)
    } finally { active-- }
  }
  syncBuiltinESMExports()
  try {
    const result = await host.handler('backup-list', {})
    assert.equal(peak, 4)
    assert.equal(calls, names.length)
    assert.deepEqual(result.value.items.map((row) => row.name), names.reverse())
    assert.equal(result.value.totalBytes, 39)
    fail = true
    calls = 0
    assert.equal((await host.handler('backup-list', {})).ok, false)
    assert.equal(active, 0)
    assert.equal(calls, 4)
  } finally {
    fsPromises.stat = original
    syncBuiltinESMExports()
  }
})

test('backup RPC creates the fixed archive shape, lists totals, rejects forged ids, and deletes listed backups', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions', 'workspace', 'session-1'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web', 'node_modules', 'ignored'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session-1', 'events.jsonl'), '{"type":"test"}\n')
  await writeFile(join(dshHome, 'settings.yaml'), 'theme: system\n')
  await writeFile(join(dshHome, 'cordis.patch.yml'), '- id: local\n')
  // 统一配置文件随备份收录（恢复预检白名单同步放行）。
  await writeFile(join(dshHome, 'dsh-service-config.json'), JSON.stringify({ version: 1, settingsNav: { order: ['plugins', 'dsh-service'], hidden: [] } }), { mode: 0o600 })
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"web-profile"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'node_modules', 'ignored', 'secret.txt'), 'exclude me')
  await writeFile(join(dshHome, '.credentials.yaml'), 'secret: do-not-back-up\n')

  const { handler } = createHost({
    services: { subprocess: localSubprocess() },
    env: { DSH_HOME: dshHome },
  })

  const created = await handler('backup-create', {})
  assert.equal(created.ok, true)
  // 文件名带备份时的 DSH 版本段。本测试环境里 `installedDshVersion` 既可能是真实版本，
  // 也可能是包解析失败时的哨兵 `unknown`（后者必须被**省略**，不能写成 `-dshunknown`）。
  const expectedVersionSuffix = /^(?=.*[0-9])[0-9A-Za-z][0-9A-Za-z.-]{0,63}$/.test(installedDshVersion) ? `-dsh${installedDshVersion}` : ''
  assert.match(created.value.item.name, new RegExp(`^dsh-backup-\\d{8}-\\d{6}${expectedVersionSuffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.tar\\.gz$`))
  assert.doesNotMatch(created.value.item.name, /dshunknown/)

  const archivePath = join(dshHome, 'backups', created.value.item.name)
  const archiveEntries = await new Promise((resolve, reject) => {
    const child = spawn('tar', ['-tzf', archivePath])
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => code === 0 ? resolve(stdout.trim().split('\n')) : reject(new Error(stderr)))
  })
  assert.ok(archiveEntries.includes('sessions/workspace/session-1/events.jsonl'))
  assert.ok(archiveEntries.includes('config/settings.yaml'))
  assert.ok(archiveEntries.includes('config/cordis.patch.yml'))
  assert.ok(archiveEntries.includes('config/dsh-service-config.json'))
  assert.ok(archiveEntries.includes('profiles/web/package.json'))
  // 备份时版本信息随归档落地（唯一的「备份时」权威记录）。
  assert.ok(archiveEntries.includes('meta/backup.json'))
  assert.equal(archiveEntries.some((entry) => entry.includes('node_modules')), false)
  assert.equal(archiveEntries.some((entry) => entry.includes('credentials')), false)

  const listed = await handler('backup-list', {})
  assert.equal(listed.ok, true)
  assert.equal(listed.value.items.length, 1)
  assert.equal(listed.value.items[0].id, created.value.item.id)
  // 列表零解压地给出文件名里的版本段；无版本段的老归档为 null。
  assert.equal(listed.value.items[0].dshVersion, expectedVersionSuffix === '' ? null : installedDshVersion)
  assert.equal(listed.value.totalBytes, listed.value.items[0].sizeBytes)
  assert.ok(listed.value.totalBytes > 0)

  const forged = await handler('backup-delete', { id: 'forged-id' })
  assert.deepEqual(forged, { ok: false, error: 'unknown-backup' })
  assert.equal(await readFile(archivePath).then(() => true), true)

  const importedArchive = validBackupArchive()
  const imported = await handler('backup-import', { name: 'dsh-backup-20250819-120000.tar.gz', data: importedArchive.toString('base64') })
  assert.equal(imported.ok, true)
  assert.equal(imported.value.items.length, 2)
  const duplicate = await handler('backup-import', { name: 'dsh-backup-20250819-120000.tar.gz', data: importedArchive.toString('base64') })
  assert.deepEqual(duplicate, { ok: false, error: 'invalid-backup' })
  const deleted = await handler('backup-delete', { id: listed.value.items[0].id })
  assert.equal(deleted.ok, true)
  assert.equal(deleted.value.items.length, 1)
  assert.equal(deleted.value.totalBytes, imported.value.items.find((item) => item.name === 'dsh-backup-20250819-120000.tar.gz').sizeBytes)
})

test('backup creation refuses unsafe publication when hard links are unavailable', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-no-link-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  const { handler } = createHost({ services: { subprocess: localSubprocess() }, env: { DSH_HOME: dshHome } })
  const link = fsPromises.link
  const unavailable = t.mock.method(fsPromises, 'link', async (source, target) => {
    if (dirname(target) === backupDir) throw Object.assign(new Error('hard links unavailable'), { code: 'ENOTSUP' })
    return link(source, target)
  })
  syncBuiltinESMExports()
  try {
    assert.deepEqual(await handler('backup-create', {}), { ok: false, error: 'backup-publish-link-failed' })
  } finally {
    unavailable.mock.restore()
    syncBuiltinESMExports()
  }
  assert.deepEqual(await readdir(backupDir), [])
})

test('backup creation preserves an archive published by another writer at the same name', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-publication-race-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  const { handler } = createHost({ services: { subprocess: localSubprocess() }, env: { DSH_HOME: dshHome } })
  const prior = validBackupArchive()
  const link = fsPromises.link
  const race = t.mock.method(fsPromises, 'link', async (source, target) => {
    if (dirname(target) === backupDir) await writeFile(target, prior, { flag: 'wx' })
    return link(source, target)
  })
  syncBuiltinESMExports()
  try {
    assert.deepEqual(await handler('backup-create', {}), { ok: false, error: 'backup-name-collision' })
  } finally {
    race.mock.restore()
    syncBuiltinESMExports()
  }
  const names = await readdir(backupDir)
  assert.equal(names.length, 1)
  assert.deepEqual(await readFile(join(backupDir, names[0])), prior)
})

test('backup import preserves an archive published by another writer at the same name', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-import-publication-race-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  const name = 'dsh-backup-20250819-120000.tar.gz'
  const target = join(backupDir, name)
  const prior = backupArchiveWithMeta()
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  const beforePublication = (publish) => async (source, destination) => {
    if (destination === target) await writeFile(target, prior, { flag: 'wx' })
    return publish(source, destination)
  }
  const race = ['link', 'rename'].map((method) => t.mock.method(fsPromises, method, beforePublication(fsPromises[method])))
  syncBuiltinESMExports()
  try {
    const imported = await handler('backup-import', { name, data: validBackupArchive().toString('base64') })
    assert.deepEqual(imported, { ok: false, error: 'invalid-backup' })
  } finally {
    for (const mock of race) mock.mock.restore()
    syncBuiltinESMExports()
  }
  assert.deepEqual(await readFile(target), prior)
  assert.deepEqual(await readdir(backupDir), [name])
})

test('backup-import accepts a large valid archive without overflowing Base64 validation', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-large-import-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  // 6 MiB of incompressible session data produces over 8 MiB of Base64 (the original regex stack limit).
  const archive = tarArchive([
    { name: 'sessions/', type: '5' },
    { name: 'sessions/workspace/', type: '5' },
    { name: 'sessions/workspace/session-1.jsonl', data: randomBytes(6 * 1024 * 1024) },
    { name: 'config/', type: '5' },
    { name: 'profiles/', type: '5' },
  ])
  const encoded = archive.toString('base64')
  assert.ok(encoded.length > 8 * 1024 * 1024)
  const name = 'dsh-backup-20250819-120000.tar.gz'
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  const imported = await handler('backup-import', { name, data: encoded })
  assert.equal(imported.ok, true, JSON.stringify(imported.error))
  assert.deepEqual(await readFile(join(dshHome, 'backups', name)), archive)
  assert.equal((await handler('backup-inspect', { id: imported.value.items[0].id })).value.validForRestore, true)
})

test('backup-import rejects noncanonical and misplaced Base64 before writing an archive', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-base64-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  const encoded = validBackupArchive().toString('base64')
  const malformed = [
    encoded.slice(0, -1), // not a multiple of four
    `=${encoded.slice(1)}`, // padding before the last quartet
    `${encoded.slice(0, -4)}A===`, // three padding characters
    `${encoded.slice(0, -4)}AA=A`, // padding before data
    `${encoded.slice(0, -4)}AA==\n`, // extraneous whitespace
  ]
  for (const data of malformed) {
    const imported = await handler('backup-import', { name: 'dsh-backup-20250819-120000.tar.gz', data })
    assert.deepEqual(imported, { ok: false, error: 'invalid-backup' })
  }
  assert.equal((await handler('backup-list', {})).value.items.length, 0)
})

test('backup integrity preflight inspects, plans, restores once, and rejects replay', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-preflight-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await mkdir(join(dshHome, 'sessions', 'old'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web', 'node_modules', 'kept'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'old', 'event.jsonl'), '{"type":"old"}\n')
  await writeFile(join(dshHome, 'settings.yaml'), 'theme: old\n')
  await writeFile(join(dshHome, 'AGENTS.md'), 'remove me\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"old-profile"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'node_modules', 'kept', 'module.txt'), 'keep me')
  await writeFile(join(dshHome, '.credentials.yaml'), 'secret: keep\n')
  const name = 'dsh-backup-20250819-120000.tar.gz'
  await writeFile(join(dshHome, 'backups', name), validBackupArchive())

  const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome } })
  const listed = await handler('backup-list', {})
  const id = listed.value.items[0].id

  const inspected = await handler('backup-inspect', { id })
  assert.equal(inspected.ok, true)
  assert.equal(inspected.value.validForRestore, true)
  assert.equal(inspected.value.status, 'ok')
  assert.equal(inspected.value.source.name, name)
  assert.match(inspected.value.source.sha256, /^[a-f0-9]{64}$/)
  assert.deepEqual(inspected.value.sections.config.files.map((item) => item.name), ['settings.yaml'])
  assert.equal(inspected.value.sections.profiles.count, 1)
  assert.equal(inspected.value.sections.sessions.files, 1)

  const prepared = await handler('backup-restore-prepare', { id })
  assert.equal(prepared.ok, true)
  assert.equal(typeof prepared.value.planId, 'string')
  assert.equal(prepared.value.source.sha256, inspected.value.source.sha256)
  assert.equal(prepared.value.targets.sessions.action, 'replace')
  assert.deepEqual(prepared.value.targets.config.remove, ['AGENTS.md'])
  assert.deepEqual(prepared.value.targets.profiles.upsert, ['web'])

  const committed = await handler('backup-restore-commit', { planId: prepared.value.planId })
  assert.equal(committed.ok, true)
  assert.equal(committed.value.restoredFrom, name)
  assert.equal(committed.value.restart.scheduled, true)
  const exit = t.mock.method(process, 'exit', () => {})
  const nextWrite = handler('backup-delete', { id: 'missing' })
  scheduled.find(entry => entry.delay === 500).callback()
  assert.equal(exit.mock.callCount(), 0)
  await nextWrite
  const retries = scheduled.filter(entry => entry.delay === 500)
  assert.equal(retries.length, 2)
  retries[1].callback()
  assert.deepEqual(exit.mock.calls[0].arguments, [42])
  assert.equal(committed.value.restart.previousInstanceId, committed.value.previousInstanceId)
  assert.equal(scheduled.some((entry) => entry.delay === 500), true)
  assert.equal(await readFile(join(dshHome, 'sessions', 'workspace', 'session-1.jsonl'), 'utf8'), '{"type":"restored"}\n')
  await assert.rejects(readFile(join(dshHome, 'sessions', 'old', 'event.jsonl')), { code: 'ENOENT' })
  assert.equal(await readFile(join(dshHome, 'settings.yaml'), 'utf8'), 'theme: restored\n')
  await assert.rejects(readFile(join(dshHome, 'AGENTS.md')), { code: 'ENOENT' })
  assert.equal(JSON.parse(await readFile(join(dshHome, 'profiles', 'web', 'package.json'), 'utf8')).restored, true)
  assert.equal(await readFile(join(dshHome, 'profiles', 'web', 'node_modules', 'kept', 'module.txt'), 'utf8'), 'keep me')
  assert.equal(await readFile(join(dshHome, '.credentials.yaml'), 'utf8'), 'secret: keep\n')

  assert.deepEqual(await handler('backup-restore-commit', { planId: prepared.value.planId }), { ok: false, error: 'restore-plan-used' })
  assert.deepEqual(await handler('backup-restore', { id }), { ok: false, error: 'restore-preflight-required' })
})

test('backup integrity rejects traversal, links, duplicates, unexpected entries, malformed manifests, and invalid imports', async (t) => {
  const cases = [
    ['traversal', [{ name: '../escape', data: 'bad' }], 'backup-entry-traversal'],
    ['link', [{ name: 'sessions/', type: '5' }, { name: 'sessions/link', type: '2', linkname: '/tmp/target' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' }], 'backup-entry-link'],
    ['duplicate', [{ name: 'sessions/', type: '5' }, { name: 'sessions/a', data: 'one' }, { name: 'sessions/a', data: 'two' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' }], 'backup-entry-duplicate'],
    ['unexpected', [{ name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'config/.credentials.yaml', data: 'secret' }, { name: 'profiles/', type: '5' }], 'backup-entry-unexpected'],
    ['profile', [{ name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' }, { name: 'profiles/web/', type: '5' }, { name: 'profiles/web/package.json', data: 'not json' }], 'backup-profile-invalid'],
  ]
  for (const [label, entries, issueCode] of cases) {
    const dshHome = await mkdtemp(join(tmpdir(), `dsh-service-backup-invalid-${label}-`))
    t.after(() => rm(dshHome, { recursive: true, force: true }))
    await mkdir(join(dshHome, 'backups'), { recursive: true })
    const name = 'dsh-backup-20250819-120000.tar.gz'
    await writeFile(join(dshHome, 'backups', name), tarArchive(entries))
    const { handler } = createHost({ env: { DSH_HOME: dshHome } })
    const listed = await handler('backup-list', {})
    const inspected = await handler('backup-inspect', { id: listed.value.items[0].id })
    assert.equal(inspected.ok, true, label)
    assert.equal(inspected.value.validForRestore, false, label)
    assert.equal(inspected.value.status, 'error', label)
    assert.equal(inspected.value.issues.some((issue) => issue.code === issueCode || (label === 'traversal' && issue.code === 'backup-entry-platform')), true, label)
    assert.deepEqual(await handler('backup-restore-prepare', { id: listed.value.items[0].id }), { ok: false, error: 'backup-archive-invalid' }, label)
  }

  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-invalid-import-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  const imported = await handler('backup-import', { name: 'dsh-backup-20250819-120000.tar.gz', data: Buffer.from('not a tar archive').toString('base64') })
  assert.deepEqual(imported, { ok: false, error: 'backup-archive-invalid' })
  assert.equal((await handler('backup-list', {})).value.items.length, 0)
})

test('restore preflight consumes expired and drifted plans without changing live data or scheduling restart', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-drift-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await mkdir(join(dshHome, 'sessions'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'current.jsonl'), 'current\n')
  const name = 'dsh-backup-20250819-120000.tar.gz'
  const archivePath = join(dshHome, 'backups', name)
  await writeFile(archivePath, validBackupArchive())
  const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome } })
  const id = (await handler('backup-list', {})).value.items[0].id

  const sourcePlan = await handler('backup-restore-prepare', { id })
  await writeFile(archivePath, validBackupArchive({ entries: [
    { name: 'sessions/', type: '5' }, { name: 'sessions/changed', data: 'changed' },
    { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' },
  ] }))
  assert.deepEqual(await handler('backup-restore-commit', { planId: sourcePlan.value.planId }), { ok: false, error: 'restore-source-changed' })
  assert.deepEqual(await handler('backup-restore-commit', { planId: sourcePlan.value.planId }), { ok: false, error: 'restore-plan-used' })

  await writeFile(archivePath, validBackupArchive())
  const targetPlan = await handler('backup-restore-prepare', { id })
  await writeFile(join(dshHome, 'sessions', 'current.jsonl'), 'changed-after-plan\n')
  assert.deepEqual(await handler('backup-restore-commit', { planId: targetPlan.value.planId }), { ok: false, error: 'restore-target-changed' })
  assert.equal(await readFile(join(dshHome, 'sessions', 'current.jsonl'), 'utf8'), 'changed-after-plan\n')
  assert.equal(scheduled.some((entry) => entry.delay === 500), false)
})

test('Windows restore reports an occupied target during commit fingerprinting without modifying live data', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-restore-fingerprint-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  const targetFile = join(dshHome, 'sessions', 'current.jsonl')
  await mkdir(backupDir)
  await mkdir(dirname(targetFile))
  await writeFile(join(backupDir, 'dsh-backup-20250819-120000.tar.gz'), validBackupArchive())
  await writeFile(targetFile, 'current\n')
  const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_BACKUP_PLATFORM: 'win32' } })
  const id = (await handler('backup-list', {})).value.items[0].id
  const prepared = await handler('backup-restore-prepare', { id })
  assert.equal(prepared.ok, true, JSON.stringify(prepared))

  const openStream = fs.createReadStream
  const locked = t.mock.method(fs, 'createReadStream', (path, ...args) => {
    if (path !== targetFile) return openStream(path, ...args)
    return new Readable({ read() { this.destroy(Object.assign(new Error('target file is in use'), { code: 'EBUSY' })) } })
  })
  syncBuiltinESMExports()
  try {
    const planId = prepared.value.planId
    assert.deepEqual(await handler('backup-restore-commit', { planId }), { ok: false, error: 'restore-files-locked' })
    assert.deepEqual(await handler('backup-restore-commit', { planId }), { ok: false, error: 'restore-plan-used' })
    assert.deepEqual(await handler('backup-restore-prepare', { id }), { ok: false, error: 'restore-files-locked' })
  } finally {
    locked.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(await readFile(targetFile, 'utf8'), 'current\n')
  assert.deepEqual(scheduled, [])
  assert.deepEqual(await readdir(backupDir), ['dsh-backup-20250819-120000.tar.gz'])
  assert.equal((await handler('backup-restore-prepare', { id })).ok, true)
})

test('Windows restore retries transient renames and rolls back when a staged rename stays occupied', async (t) => {
  for (const blocked of [false, true]) {
    await t.test(blocked ? 'keeps original data when the lock persists' : 'restores when the lock clears', async (t) => {
      const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-restore-rename-'))
      t.after(() => rm(dshHome, { recursive: true, force: true }))
      const backupDir = join(dshHome, 'backups')
      const sessions = join(dshHome, 'sessions')
      const archiveName = 'dsh-backup-20250819-120000.tar.gz'
      await mkdir(backupDir)
      await mkdir(sessions)
      await writeFile(join(backupDir, archiveName), validBackupArchive())
      await writeFile(join(sessions, 'current.jsonl'), 'current\n')
      await writeFile(join(dshHome, 'settings.yaml'), 'theme: current\n')
      const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_BACKUP_PLATFORM: 'win32', DSH_SERVICE_RUNTIME_ENV: 'manual' } })
      const id = (await handler('backup-list', {})).value.items[0].id
      const prepared = await handler('backup-restore-prepare', { id })
      assert.equal(prepared.ok, true, JSON.stringify(prepared))

      const rename = fsPromises.rename
      let attempts = 0
      const lock = t.mock.method(fsPromises, 'rename', async (from, to) => {
        if (to === sessions && from.startsWith(join(backupDir, '.restore-plan-'))) {
          attempts += 1
          if (blocked || attempts === 1) throw Object.assign(new Error('target file is in use'), { code: 'EBUSY' })
        }
        return rename(from, to)
      })
      syncBuiltinESMExports()
      let committed
      try {
        committed = await handler('backup-restore-commit', { planId: prepared.value.planId })
      } finally {
        lock.mock.restore()
        syncBuiltinESMExports()
      }
      if (blocked) {
        assert.deepEqual(committed, { ok: false, error: 'restore-files-locked' })
        assert.equal(attempts, 6)
        assert.equal(await readFile(join(sessions, 'current.jsonl'), 'utf8'), 'current\n')
        assert.equal(await readFile(join(dshHome, 'settings.yaml'), 'utf8'), 'theme: current\n')
      } else {
        assert.equal(committed.ok, true, JSON.stringify(committed))
        assert.equal(attempts, 2)
        assert.equal(await readFile(join(sessions, 'workspace', 'session-1.jsonl'), 'utf8'), '{"type":"restored"}\n')
      }
      assert.deepEqual(scheduled, [])
      assert.deepEqual(await readdir(backupDir), [archiveName])
    })
  }
})

test('electron shell restore commits without exit(42) and returns app-restart guidance', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-desktop-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await writeFile(join(dshHome, 'backups', 'dsh-backup-20250819-120000.tar.gz'), validBackupArchive())
  const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_RUNTIME_ENV: 'desktop' } })
  const id = (await handler('backup-list', {})).value.items[0].id
  const plan = await handler('backup-restore-prepare', { id })
  const committed = await handler('backup-restore-commit', { planId: plan.value.planId })
  assert.equal(committed.ok, true, JSON.stringify(committed))
  assert.equal(committed.value.restart.requiresManualRestart, true)
  assert.equal(committed.value.restart.scheduled, false)
  assert.deepEqual(scheduled, [])
  assert.equal(await readFile(join(dshHome, 'sessions', 'workspace', 'session-1.jsonl'), 'utf8'), '{"type":"restored"}\n')
})

test('manual runtime restore commits without scheduling exit and returns hand-restart guidance', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-manual-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await writeFile(join(dshHome, 'backups', 'dsh-backup-20250819-120000.tar.gz'), validBackupArchive())
  const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_RUNTIME_ENV: 'manual' } })
  const id = (await handler('backup-list', {})).value.items[0].id
  const plan = await handler('backup-restore-prepare', { id })
  const committed = await handler('backup-restore-commit', { planId: plan.value.planId })
  assert.equal(committed.ok, true)
  assert.equal(committed.value.restart.scheduled, false)
  assert.equal(committed.value.restart.requiresManualRestart, true)
  assert.deepEqual(scheduled, [])
})

test('restore keeps committed data and retries blocked cleanup after restart', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-restore-cleanup-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  await mkdir(backupDir)
  await mkdir(join(dshHome, 'sessions'))
  await writeFile(join(dshHome, 'sessions', 'current.jsonl'), 'current\n')
  await writeFile(join(backupDir, 'dsh-backup-20250819-120000.tar.gz'), validBackupArchive())
  const openHost = () => createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_BACKUP_PLATFORM: 'win32', DSH_SERVICE_RUNTIME_ENV: 'manual' } }).handler
  const handler = openHost()
  const id = (await handler('backup-list', {})).value.items[0].id
  const prepared = await handler('backup-restore-prepare', { id })
  assert.equal(prepared.ok, true)
  const rollback = join(backupDir, `.restore-rollback-${prepared.value.planId}`)
  const untracked = join(backupDir, '.restore-rollback-11111111-1111-4111-8111-111111111111')
  await mkdir(untracked)
  const remove = fsPromises.rm
  const cleanup = t.mock.method(fsPromises, 'rm', async (path, ...args) => {
    if (path === rollback) {
      throw Object.assign(new Error('rollback directory is in use'), { code: 'EBUSY' })
    }
    return remove(path, ...args)
  })
  syncBuiltinESMExports()
  try {
    const committed = await handler('backup-restore-commit', { planId: prepared.value.planId })
    assert.equal(committed.ok, true, JSON.stringify(committed))
    assert.equal(committed.value.restoreCleanupPending, true)
    assert.equal((await openHost()('backup-list', {})).value.restoreCleanupPending, true)
    assert.equal(await readFile(join(rollback, 'sessions', 'current.jsonl'), 'utf8'), 'current\n')
  } finally {
    cleanup.mock.restore()
    syncBuiltinESMExports()
  }
  const listed = await openHost()('backup-list', {})
  assert.equal(listed.ok, true)
  assert.notEqual(listed.value.restoreCleanupPending, true)
  assert.deepEqual((await readdir(backupDir)).sort(), ['.restore-rollback-11111111-1111-4111-8111-111111111111', 'dsh-backup-20250819-120000.tar.gz'])
  assert.equal(await readFile(join(dshHome, 'sessions', 'workspace', 'session-1.jsonl'), 'utf8'), '{"type":"restored"}\n')
})

test('restore rolls back if it cannot persist the commit point', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-restore-commit-point-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  const archiveName = 'dsh-backup-20250819-120000.tar.gz'
  const oldSession = join(dshHome, 'sessions', 'current.jsonl')
  await mkdir(backupDir)
  await mkdir(dirname(oldSession))
  await writeFile(oldSession, 'current\n')
  await writeFile(join(backupDir, archiveName), validBackupArchive())
  const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_BACKUP_PLATFORM: 'linux' } })
  const id = (await handler('backup-list', {})).value.items[0].id
  const prepared = await handler('backup-restore-prepare', { id })
  assert.equal(prepared.ok, true)
  const rename = fsPromises.rename
  const fail = t.mock.method(fsPromises, 'rename', async (from, to) => {
    if (from === join(dshHome, 'dsh-service-restore-journal.json')) throw Object.assign(new Error('cannot persist commit'), { code: 'EIO' })
    return rename(from, to)
  })
  syncBuiltinESMExports()
  try {
    assert.deepEqual(await handler('backup-restore-commit', { planId: prepared.value.planId }), { ok: false, error: 'restore-failed' })
  } finally {
    fail.mock.restore()
    syncBuiltinESMExports()
  }
  assert.deepEqual(scheduled, [])
  assert.equal(await readFile(oldSession, 'utf8'), 'current\n')
  assert.deepEqual(await readdir(backupDir), [archiveName])
  assert.notEqual((await handler('backup-list', {})).value.restoreCleanupPending, true)
})

test('backup archives carry each profile cordis.patch.yml and report the archive format', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-patch-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions', 'workspace', 'session-1'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session-1', 'events.jsonl'), '{"type":"test"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"web-profile"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), '- id: local\n  config:\n    flag: true\n')
  // 无补丁的第二个 profile：只应带 package.json，不该被伪造出一个空 patch。
  await mkdir(join(dshHome, 'profiles', 'headless'), { recursive: true })
  await writeFile(join(dshHome, 'profiles', 'headless', 'package.json'), '{"name":"headless-profile"}\n')

  const { handler } = createHost({ services: { subprocess: localSubprocess() }, env: { DSH_HOME: dshHome } })
  const created = await handler('backup-create', {})
  assert.equal(created.ok, true, JSON.stringify(created))

  const archiveEntries = await new Promise((resolve, reject) => {
    const child = spawn('tar', ['-tzf', join(dshHome, 'backups', created.value.item.name)])
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => code === 0 ? resolve(stdout.trim().split('\n')) : reject(new Error(stderr)))
  })
  assert.ok(archiveEntries.includes('profiles/web/package.json'))
  assert.ok(archiveEntries.includes('profiles/web/cordis.patch.yml'), 'the profile patch layer must ship in the archive')
  assert.ok(archiveEntries.includes('profiles/headless/package.json'))
  assert.equal(archiveEntries.includes('profiles/headless/cordis.patch.yml'), false)

  const inspected = await handler('backup-inspect', { id: created.value.item.id })
  assert.equal(inspected.value.validForRestore, true, JSON.stringify(inspected))
  assert.equal(inspected.value.archiveFormat, 'v2')
  assert.deepEqual(inspected.value.sections.profiles.patchFiles.map((item) => item.name), ['web'])

  const plan = await handler('backup-restore-prepare', { id: created.value.item.id })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.deepEqual(plan.value.targets.profiles.patches, ['web'])
  assert.ok(plan.value.consequences.includes('profile-patches-replaced'))
  assert.equal(plan.value.reportSummary.profilePatches, 1)
})

test('archives record the DSH version at backup time and restore preflight surfaces it', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-meta-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions', 'workspace'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session.jsonl'), '{"type":"test"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"web-profile"}\n')

  const { handler } = createHost({ services: { subprocess: localSubprocess() }, env: { DSH_HOME: dshHome } })
  const created = await handler('backup-create', {})
  assert.equal(created.ok, true, JSON.stringify(created))

  // 归档内元数据是「备份时」版本的权威记录。
  const extractDir = join(dshHome, 'extracted')
  await mkdir(extractDir, { recursive: true })
  await new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xzf', join(dshHome, 'backups', created.value.item.name), '-C', extractDir])
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr)))
  })
  const meta = JSON.parse(await readFile(join(extractDir, 'meta', 'backup.json'), 'utf8'))
  assert.equal(meta.version, 1)
  assert.equal(meta.dshVersion, installedDshVersion === 'unknown' ? '' : installedDshVersion)
  assert.equal(meta.pluginVersion, pluginVersion)
  assert.equal(Number.isNaN(Date.parse(meta.createdAt)), false)
  // 来源平台/架构：宿主常量写入，供跨设备恢复提示「这份快照出自哪个系统」。
  assert.equal(meta.platform, process.platform)
  assert.equal(meta.arch, process.arch)
  // 元数据里的时间必须与文件名时间戳同源（各自取一次 now 会跨秒打架）。
  const nameStamp = /^dsh-backup-(\d{8})-(\d{6})/.exec(created.value.item.name)
  assert.equal(meta.createdAt.startsWith(`${nameStamp[1].slice(0, 4)}-${nameStamp[1].slice(4, 6)}-${nameStamp[1].slice(6, 8)}T${nameStamp[2].slice(0, 2)}:${nameStamp[2].slice(2, 4)}:${nameStamp[2].slice(4, 6)}`), true)

  const inspected = await handler('backup-inspect', { id: created.value.item.id })
  assert.equal(inspected.value.validForRestore, true, JSON.stringify(inspected))
  assert.equal(inspected.value.metadata?.dshVersion ?? '', meta.dshVersion)
  assert.equal(inspected.value.dshVersion ?? '', meta.dshVersion)
  // 元数据分区不参与恢复：不会变成任何目标的恢复项。
  const plan = await handler('backup-restore-prepare', { id: created.value.item.id })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.equal(plan.value.reportSummary.dshVersion ?? '', meta.dshVersion)
  assert.deepEqual(plan.value.targets.profiles.upsert, ['web'])
  assert.equal(JSON.stringify(plan.value.targets).includes('meta'), false)
})

test('cross-platform notices report source platform, long paths, and case folding without blocking restore', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-notices-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  // 仅大小写不同的两条会话目录：在大小写不敏感的卷上会折叠成同一个目标。
  const archive = backupArchiveWithMetadata(
    { version: 1, dshVersion: '0.2.1-alpha.1', pluginVersion: '2.0.6', createdAt: '2026-09-24T03:00:00.000Z', platform: 'darwin', arch: 'arm64' },
    { entries: [
      { name: 'sessions/', type: '5' },
      { name: 'sessions/project-a/', type: '5' },
      { name: 'sessions/project-a/session.jsonl', data: '{"type":"a"}\n' },
      { name: 'sessions/Project-A/', type: '5' },
      { name: 'sessions/Project-A/session.jsonl', data: '{"type":"b"}\n' },
      { name: 'config/', type: '5' },
      { name: 'config/settings.yaml', data: 'theme: restored\n' },
      { name: 'profiles/', type: '5' },
      { name: 'profiles/web/', type: '5' },
      { name: 'profiles/web/package.json', data: '{"name":"web-profile"}\n' },
      { name: 'meta/', type: '5' },
      { name: 'meta/backup.json', data: `${JSON.stringify({ version: 1, dshVersion: '0.2.1-alpha.1', platform: 'darwin', arch: 'arm64' })}\n` },
    ] })
  const name = 'dsh-backup-20250819-120000.tar.gz'
  await writeFile(join(dshHome, 'backups', name), archive)
  const { handler } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_BACKUP_PLATFORM: 'win32' } })
  const id = (await handler('backup-list', {})).value.items[0].id
  const inspected = await handler('backup-inspect', { id })
  assert.equal(inspected.ok, true, JSON.stringify(inspected))
  // 提示是只读信息，绝不改变可恢复性。
  assert.equal(inspected.value.validForRestore, true)
  assert.equal(inspected.value.sourcePlatform, 'darwin')
  assert.equal(inspected.value.sourceArch, 'arm64')
  const codes = inspected.value.notices.map((notice) => notice.code)
  assert.ok(codes.includes('source-platform-differs'), JSON.stringify(inspected.value.notices))
  assert.ok(codes.includes('target-case-collision'), JSON.stringify(inspected.value.notices))
  // 计划阶段按映射后的路径重算，提示同样随计划下发。
  const plan = await handler('backup-restore-prepare', { id })
  assert.ok(plan.value.notices.some((notice) => notice.code === 'target-case-collision'))
  // 超长路径由纯函数直接断言：真机 tar 才带长名扩展，测试夹具的 100 字节名字段写不出长路径。
  const longPath = `sessions/${'p'.repeat(230)}/session.jsonl`
  const longNotice = collectPlatformNotices([longPath], { platform: 'win32', dshHome, sourcePlatform: 'darwin' })
  assert.ok(longNotice.some((notice) => notice.code === 'target-path-length'), JSON.stringify(longNotice))
  assert.ok(Number(longNotice.find((notice) => notice.code === 'target-path-length').detail) > 259)
  assert.deepEqual(collectPlatformNotices([longPath], { platform: 'linux', dshHome }), [])
})

test('restore preflight flags an unwritable sessions directory as a read-only notice', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-probe-'))
  t.after(async () => {
    await chmod(join(dshHome, 'sessions'), 0o700).catch(() => {})
    await rm(dshHome, { recursive: true, force: true })
  })
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await mkdir(join(dshHome, 'sessions'), { recursive: true })
  await writeFile(join(dshHome, 'backups', 'dsh-backup-20250819-120000.tar.gz'), validBackupArchive())
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  const id = (await handler('backup-list', {})).value.items[0].id
  await chmod(join(dshHome, 'sessions'), 0o500)
  const plan = await handler('backup-restore-prepare', { id })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  const probe = plan.value.notices.find((notice) => notice.code === 'target-sessions-unwritable')
  assert.ok(probe, JSON.stringify(plan.value.notices))
  assert.equal(typeof probe.detail, 'string')
})

test('restore previews legacy agent and CUA migrations only for mapped writes, without rewriting backups', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-migrations-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'))
  await mkdir(join(dshHome, 'profiles', 'local'), { recursive: true })
  await writeFile(join(dshHome, 'profiles', 'local', 'package.json'), '{}')
  const retired = '@deepseek-ai/dsh-cua-bundle'
  const selected = JSON.stringify({ dependencies: { [retired]: '*' }, dsh: { profile: { bundles: [retired] } } })
  const patch = '- id: agent-loop\n  config:\n    agents: [private-name]\n'
  const archive = tarArchive([
    { name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' },
    { name: 'profiles/web/package.json', data: selected },
    { name: 'profiles/web/cordis.patch.yml', data: patch },
    { name: 'profiles/other/package.json', data: JSON.stringify({ dependencies: { [retired]: '*' } }) },
    { name: 'profiles/large/cordis.patch.yml', data: '#'.repeat(1024 * 1024 + 1) },
    { name: 'profiles/other/cordis.patch.yml', data: '- id: agent-loop\n  # agents: []\n- id: unrelated\n  config: { agents: [other] }\n' },
  ])
  await writeFile(join(dshHome, 'backups', 'dsh-backup-20250819-120000.tar.gz'), archive)
  const { handler } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_RUNTIME_ENV: 'manual' } })
  const id = (await handler('backup-list', {})).value.items[0].id
  const prepare = (manifest) => handler('backup-restore-prepare', { id, profiles: [
    { source: 'web', target: 'local', manifest }, { source: 'other', target: 'other' },
    { source: 'large', target: 'large' },
  ] })
  const skipped = await prepare(false)
  assert.equal(skipped.ok, true, JSON.stringify(skipped))
  assert.deepEqual(skipped.value.notices, [
    { code: 'legacy-agents', detail: 'local' }, { code: 'cua-dependency', detail: 'other' },
    { code: 'migration-unchecked', detail: 'large' },
  ])
  const plan = await prepare(true)
  assert.ok(plan.value.notices.some(n => n.code === 'cua-selected' && n.detail === 'local'))
  assert.equal(JSON.stringify(plan).includes('private-name'), false)
  assert.equal((await handler('backup-restore-commit', { planId: plan.value.planId })).ok, true)
  assert.equal(await readFile(join(dshHome, 'profiles/local/cordis.patch.yml'), 'utf8'), patch)
  assert.equal(await readFile(join(dshHome, 'profiles/local/package.json'), 'utf8'), selected)
})

test('backup-target-profiles lists local profiles and restore honours an explicit profile mapping', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-mapping-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'desktop'), { recursive: true })
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"local-web"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), '- id: local-web\n')
  await writeFile(join(dshHome, 'profiles', 'desktop', 'package.json'), '{"name":"local-desktop"}\n')
  await writeFile(join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml'), '- id: local-desktop\n')
  const name = 'dsh-backup-20250819-120000.tar.gz'
  await writeFile(join(dshHome, 'backups', name), backupArchiveWithProfilePatch())
  const { handler } = createHost({ env: { DSH_HOME: dshHome, DSH_PROFILE: 'desktop', DSH_SERVICE_RUNTIME_ENV: 'manual' } })

  const targets = await handler('backup-target-profiles', {})
  assert.equal(targets.ok, true, JSON.stringify(targets))
  assert.deepEqual(targets.value.profiles.map((profile) => profile.name), ['desktop', 'web'])
  // active 取宿主进程的 DSH_PROFILE：测试进程自身也带着 ambient 值，显式覆盖后再断言。
  const ambientProfile = process.env.DSH_PROFILE
  process.env.DSH_PROFILE = 'desktop'
  try {
    assert.equal((await handler('backup-target-profiles', {})).value.active, 'desktop')
    process.env.DSH_PROFILE = 'ghost'
    assert.equal((await handler('backup-target-profiles', {})).value.active, null)
  } finally {
    if (ambientProfile === undefined) delete process.env.DSH_PROFILE
    else process.env.DSH_PROFILE = ambientProfile
  }
  assert.equal(targets.value.profiles.find((profile) => profile.name === 'desktop').hasPatch, true)

  const id = (await handler('backup-list', {})).value.items[0].id
  // 跨名映射默认不覆盖目标 manifest：桌面端的 bundle 清单不能被 web profile 的清单顶掉。
  const mapped = await handler('backup-restore-prepare', { id, profiles: [{ source: 'web', target: 'desktop' }] })
  assert.equal(mapped.ok, true, JSON.stringify(mapped))
  assert.deepEqual(mapped.value.targets.profiles.mapping, [{ source: 'web', target: 'desktop', manifest: false, patch: true }])
  assert.deepEqual(mapped.value.targets.profiles.upsert, [])
  assert.deepEqual(mapped.value.targets.profiles.patches, ['desktop'])
  assert.ok(mapped.value.consequences.includes('profile-mapped'))
  assert.ok(mapped.value.consequences.includes('profile-manifest-skipped'))
  const committed = await handler('backup-restore-commit', { planId: mapped.value.planId })
  assert.equal(committed.ok, true, JSON.stringify(committed))
  assert.equal(await readFile(join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8'), '- id: restored\n  config:\n    flag: true\n')
  assert.equal(await readFile(join(dshHome, 'profiles', 'desktop', 'package.json'), 'utf8'), '{"name":"local-desktop"}\n')
  assert.equal(await readFile(join(dshHome, 'profiles', 'web', 'package.json'), 'utf8'), '{"name":"local-web"}\n')

  // 显式勾选后才覆盖 manifest。
  await writeFile(join(dshHome, 'backups', name), backupArchiveWithProfilePatch())
  const withManifest = await handler('backup-restore-prepare', { id, profiles: [{ source: 'web', target: 'desktop', manifest: true }] })
  assert.deepEqual(withManifest.value.targets.profiles.upsert, ['desktop'])
  assert.equal((await handler('backup-restore-commit', { planId: withManifest.value.planId })).ok, true)
  assert.equal(await readFile(join(dshHome, 'profiles', 'desktop', 'package.json'), 'utf8'), '{"name":"web-profile","restored":true}\n')

  // 目标必须是宿主清单内的名字或与源同名；其余一律拒绝，且不产生计划。
  for (const mapping of [
    [{ source: 'web', target: 'ghost' }],
    [{ source: 'nope', target: 'desktop' }],
    [{ source: 'web', target: 'desktop' }, { source: 'web', target: 'desktop' }],
    'not-an-array',
  ]) {
    const rejected = await handler('backup-restore-prepare', { id, profiles: mapping })
    assert.deepEqual(rejected, { ok: false, error: 'restore-mapping-invalid' }, JSON.stringify(mapping))
  }
  // 省略映射时保持既有语义：同名 + 覆盖 manifest。
  const identity = await handler('backup-restore-prepare', { id })
  assert.deepEqual(identity.value.targets.profiles.mapping, [{ source: 'web', target: 'web', manifest: true, patch: true }])
})

test('restore failure classification maps Windows lock errnos only on win32', () => {
  for (const code of ['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']) {
    assert.equal(restoreFailureCode({ code }, 'win32'), 'restore-files-locked')
    assert.equal(restoreFailureCode({ code }, 'linux'), 'restore-failed')
  }
  assert.equal(restoreFailureCode({ code: 'ENOENT' }, 'win32'), 'restore-failed')
  assert.equal(restoreFailureCode(new Error('plain'), 'win32'), 'restore-failed')
  // 映射校验的边界：越界条数、非对象条目、manifest 非布尔一律拒绝。
  const archived = ['web', 'headless']
  const local = ['desktop', 'web']
  assert.equal(normalizeProfileMapping([{ source: 'web', target: 'desktop' }], archived, local).mapping[0].manifest, false)
  assert.equal(normalizeProfileMapping([{ source: 'web', target: 'web' }], archived, local).mapping[0].manifest, true)
  assert.equal(normalizeProfileMapping(undefined, archived, local).mapping.length, 2)
  assert.equal(normalizeProfileMapping(new Array(33).fill({ source: 'web', target: 'web' }), archived, local).error, 'restore-mapping-invalid')
  assert.equal(normalizeProfileMapping([null], archived, local).error, 'restore-mapping-invalid')
  assert.equal(normalizeProfileMapping([{ source: 'web', target: 'web', manifest: 'yes' }], archived, local).error, 'restore-mapping-invalid')
})

test('an imported archive keeps its versioned filename and preflight falls back to it when meta is absent', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-import-version-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  const { handler } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_RUNTIME_ENV: 'manual' } })

  // 带版本段的文件名（本版插件的产物）与不带版本段的老名字都必须被接受；
  // 老归档连 meta 分区都没有（validBackupArchive = v1 形态）。
  const versioned = await handler('backup-import', { name: 'dsh-backup-20260819-120000-dsh0.1.7-rc.1.tar.gz', data: backupArchiveWithMeta('0.1.7-rc.1').toString('base64') })
  assert.equal(versioned.ok, true, JSON.stringify(versioned))
  const legacy = await handler('backup-import', { name: 'dsh-backup-20260819-130000-dsh0.1.6-alpha.3.tar.gz', data: validBackupArchive().toString('base64') })
  assert.equal(legacy.ok, true, JSON.stringify(legacy))

  // 文件名里的版本段与内容元数据各说各话时，以归档内记录为准（名字只是廉价镜像）。
  const id = (await handler('backup-list', {})).value.items.find((item) => item.name === 'dsh-backup-20260819-120000-dsh0.1.7-rc.1.tar.gz').id
  const inspected = await handler('backup-inspect', { id })
  assert.equal(inspected.value.dshVersion, '0.1.7-rc.1')
  assert.equal(inspected.value.metadata?.dshVersion, '0.1.7-rc.1')

  // 老归档（无 meta 分区）仍可恢复，预检退回文件名里的版本段。
  const legacyId = (await handler('backup-list', {})).value.items.find((item) => item.name === 'dsh-backup-20260819-130000-dsh0.1.6-alpha.3.tar.gz').id
  const legacyInspect = await handler('backup-inspect', { id: legacyId })
  assert.equal(legacyInspect.value.validForRestore, true, JSON.stringify(legacyInspect))
  assert.equal(legacyInspect.value.metadata, null)
  assert.equal(legacyInspect.value.dshVersion, '0.1.6-alpha.3')
  const plan = await handler('backup-restore-prepare', { id: legacyId })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.equal(plan.value.reportSummary.dshVersion, '0.1.6-alpha.3')
  assert.equal(plan.value.reportSummary.metadata, null)
  assert.equal((await handler('backup-restore-commit', { planId: plan.value.planId })).ok, true)
  // meta 分区不得落进 DSH_HOME：它是只读信息，不是恢复目标。
  assert.equal(await readFile(join(dshHome, 'meta', 'backup.json'), 'utf8').then(() => true).catch(() => false), false)
})

test('a backup filename with a malformed version segment stays rejected', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-name-guard-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  for (const name of [
    'dsh-backup-20260819-120000-dsh.tar.gz',
    'dsh-backup-20260819-120000-dshunknown.tar.gz',
    'dsh-backup-20260819-120000-dshrc.tar.gz',
    'dsh-backup-20260819-120000-dsh0.1.7/../x.tar.gz',
    'dsh-backup-20260819-120000-dsh0.1.7 x.tar.gz',
    `dsh-backup-20260819-120000-dsh${'a'.repeat(65)}.tar.gz`,
    `dsh-backup-20260819-120000-dsh${'1'.repeat(65)}.tar.gz`,
  ]) {
    const imported = await handler('backup-import', { name, data: backupArchiveWithMeta().toString('base64') })
    assert.deepEqual(imported, { ok: false, error: 'invalid-backup' }, name)
  }
  assert.deepEqual((await handler('backup-list', {})).value.items, [])
})

test('meta entries outside the single metadata file stay rejected', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-meta-guard-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  let index = 0
  for (const [label, extra] of [
    ['nested', [{ name: 'meta/', type: '5' }, { name: 'meta/nested/backup.json', data: '{}' }]],
    ['alias', [{ name: 'meta/', type: '5' }, { name: 'meta/backup.yaml', data: 'dshVersion: 1' }]],
    ['duplicate', [{ name: 'meta/', type: '5' }, { name: 'meta/backup.json', data: '{"dshVersion":"0.1.7"}' }, { name: 'meta/backup.json', data: '{"dshVersion":"0.1.6"}' }]],
  ]) {
    const imported = await handler('backup-import', { name: `dsh-backup-20260819-15000${index++}.tar.gz`, data: backupArchiveWithMeta('0.1.7', { entries: [
      { name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' }, ...extra,
    ] }).toString('base64') })
    assert.deepEqual(imported, { ok: false, error: 'backup-archive-invalid' }, label)
  }
  assert.deepEqual((await handler('backup-list', {})).value.items, [])
})

test('a corrupt metadata payload degrades the version display without blocking restore', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-meta-lenient-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  const { handler } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_RUNTIME_ENV: 'manual' } })
  const imported = await handler('backup-import', { name: 'dsh-backup-20260819-120000-dsh0.1.7-rc.1.tar.gz', data: backupArchiveWithMeta('0.1.7', { entries: [
    { name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' },
    { name: 'meta/', type: '5' }, { name: 'meta/backup.json', data: 'not json at all' },
  ] }).toString('base64') })
  assert.equal(imported.ok, true, JSON.stringify(imported))
  const id = imported.value.items[0].id
  const inspected = await handler('backup-inspect', { id })
  // 元数据是纯展示信息：坏 JSON 不得把可恢复的归档判成损坏，只是显示退回文件名版本段。
  assert.equal(inspected.value.validForRestore, true, JSON.stringify(inspected))
  assert.equal(inspected.value.metadata, null)
  assert.equal(inspected.value.dshVersion, '0.1.7-rc.1')
})

test('restoring a v2 archive writes the profile patch back, and an old v1 archive leaves it untouched', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-restore-patch-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"current"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), '- id: current\n')
  // 用户在执行恢复前又改了一版配置：v2 恢复必须把它换成快照内容。
  const { handler } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_RUNTIME_ENV: 'manual' } })

  const imported = await handler('backup-import', { name: 'dsh-backup-20250819-120000.tar.gz', data: backupArchiveWithProfilePatch().toString('base64') })
  assert.equal(imported.ok, true, JSON.stringify(imported))
  const v2Id = (await handler('backup-list', {})).value.items.find((item) => item.name === 'dsh-backup-20250819-120000.tar.gz').id
  const v2Inspect = await handler('backup-inspect', { id: v2Id })
  assert.equal(v2Inspect.value.archiveFormat, 'v2')
  const v2Plan = await handler('backup-restore-prepare', { id: v2Id })
  assert.equal(v2Plan.ok, true, JSON.stringify(v2Plan))
  assert.deepEqual(v2Plan.value.targets.profiles.patches, ['web'])
  assert.equal((await handler('backup-restore-commit', { planId: v2Plan.value.planId })).ok, true)
  assert.equal(await readFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8'), '- id: restored\n  config:\n    flag: true\n')
  assert.equal(JSON.parse(await readFile(join(dshHome, 'profiles', 'web', 'package.json'), 'utf8')).restored, true)

  // 旧版 v1 归档：不含补丁层。恢复成功，但现有 patch 必须原样保留（既不覆盖也不删除）。
  const userEdited = '- id: user-edited-after-snapshot\n'
  await writeFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), userEdited)
  await writeFile(join(dshHome, 'backups', 'dsh-backup-20250819-130000.tar.gz'), validBackupArchive())
  const v1Id = (await handler('backup-list', {})).value.items.find((item) => item.name === 'dsh-backup-20250819-130000.tar.gz').id
  const v1Inspect = await handler('backup-inspect', { id: v1Id })
  assert.equal(v1Inspect.value.archiveFormat, 'v1')
  assert.deepEqual(v1Inspect.value.sections.profiles.patchFiles, [])
  const v1Plan = await handler('backup-restore-prepare', { id: v1Id })
  assert.equal(v1Plan.ok, true, JSON.stringify(v1Plan))
  assert.deepEqual(v1Plan.value.targets.profiles.patches, [])
  assert.ok(v1Plan.value.consequences.includes('profile-patches-absent'))
  assert.equal((await handler('backup-restore-commit', { planId: v1Plan.value.planId })).ok, true)
  assert.equal(await readFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8'), userEdited, 'a v1 archive must not remove the profile patch it never carried')
})

test('profile patch entries outside the exact whitelist stay rejected', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-restore-patch-guard-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })

  let index = 0
  for (const [label, entries] of [
    ['nested', [
      { name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' },
      { name: 'profiles/web/', type: '5' },
      { name: 'profiles/web/package.json', data: '{"name":"web"}\n' },
      { name: 'profiles/web/nested/cordis.patch.yml', data: '- id: x\n' },
    ]],
    ['other-name', [
      { name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' },
      { name: 'profiles/web/', type: '5' },
      { name: 'profiles/web/package.json', data: '{"name":"web"}\n' },
      { name: 'profiles/web/cordis.patch.yaml', data: '- id: x\n' },
    ]],
    ['symlink', [
      { name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' },
      { name: 'profiles/web/', type: '5' },
      { name: 'profiles/web/cordis.patch.yml', type: '2', linkname: '/etc/passwd' },
    ]],
  ]) {
    // 恢复白名单是精确文件名匹配：白名单外的条目在**导入/检查**阶段即被拒，不进入暂存树，
    // 更不会在提交时落到磁盘（nested 子目录、别名后缀、符号链接三条都不能绕过）。
    const imported = await handler('backup-import', { name: `dsh-backup-20250819-14000${index++}.tar.gz`, data: tarArchive(entries).toString('base64') })
    assert.deepEqual(imported, { ok: false, error: 'backup-archive-invalid' }, label)
  }
  assert.deepEqual(await handler('backup-list', {}).then((value) => value.value.items), [])
})

test('feature gate covers backup integrity and restore preflight endpoints', async () => {
  const { handler } = createHost({ featureSettings: { backupMaintenance: false } })
  for (const endpoint of ['backup-inspect', 'backup-restore-prepare', 'backup-restore-commit']) {
    assert.deepEqual(await handler(endpoint, {}), { ok: false, error: 'feature-disabled' }, endpoint)
  }
})

test('RPC dispatcher registers one native channel and normalizes every wire failure', async () => {
  const host = createHost({ featureSettings: { healthDiagnostics: false } })
  assert.equal(host.rpcRegistration.channel, '/dsh-service')
  assert.equal(host.rpcRegistration.options, undefined)

  const cases = [
    ['diagnostics', 42, 'feature-disabled'],
    ['sessions-view', 42, 'invalid-session-id'],
    ['skills-toggle', { field: 'bad', enable: true }, 'invalid-field'],
    ['sessions-view', {}, 'invalid-session-id'],
    ['missing-endpoint', { secret: 'must-not-be-logged' }, 'unknown-endpoint'],
  ]
  for (const [endpoint, payload, message] of cases) {
    const raw = await host.rawHandler(endpoint, payload)
    assert.equal(raw.ok, false, endpoint)
    assert.deepEqual(raw.error, { code: 'internal', message, details: {} }, endpoint)
    assert.equal((await host.handler(endpoint, payload)).error, message, endpoint)
  }
})

test('RPC uses the authenticated host route, accepts remote peers and fails closed if registration fails', async () => {
  const routes = []
  const webServer = {
    register(route) {
      routes.push(route)
      return () => {
        const idx = routes.indexOf(route)
        if (idx >= 0) routes.splice(idx, 1)
      }
    },
  }

  // Connection owns authentication and the HTTP bridge; no private register hook is needed.
  const ownerPeer = { principal: { kind: 'owner' } }
  const mockConnection = {
    admit() { throw new Error('WebServer already authenticated this request') },
    rpc: {
      handle(channel, handler) {
        return webServer.register({ kind: 'prefix', path: channel, auth: 'required', handler: async (req, res) => {
          const result = await handler('health', {}, undefined, ownerPeer)
          res.writeHead(200)
          res.end(result.ok ? 'native RPC' : 'failed')
        } })
      },
    },
  }
  const host = createHost({
    services: {
      connection: mockConnection,
      webServer,
    },
  })
  const rpc = routes.find((route) => route.path === '/dsh-service')
  assert.ok(rpc)
  const download = routes.find((route) => route.path === '/dsh-backup-download')
  assert.equal(download.auth, 'required')
  let downloadStatus
  await download.handler({ method: 'GET', url: '/dsh-backup-download?token=invalid', headers: { host: '192.168.0.27:3081' }, socket: { remoteAddress: '192.168.0.28' } }, {
    writeHead(code) { downloadStatus = code }, end() {},
  }, ownerPeer)
  assert.equal(downloadStatus, 404, 'remote downloads still require a valid one-time token')
  assert.equal(rpc.auth, 'required')
  const call = async (host, remoteAddress) => {
    let status
    let body
    await rpc.handler({ headers: { host }, socket: { remoteAddress } }, {
      writeHead(code) { status = code }, end(value) { body = value },
    })
    return { status, body }
  }
  assert.deepEqual(await call('example.test', '127.0.0.1'), { status: 200, body: 'native RPC' })
  assert.deepEqual(await call('192.168.0.27:3081', '192.168.0.28'), { status: 200, body: 'native RPC' })
  assert.deepEqual(await call('127.0.0.1:3080', '::ffff:127.0.0.1'), { status: 200, body: 'native RPC' })
  assert.deepEqual(await call('[::1]:3080', '::1'), { status: 200, body: 'native RPC' })

  // 注册失败不能退回一个不确定是否经过宿主鉴权的直接路由。
  const fallbackRoutes = []
  const fallbackWebServer = {
    register(route) {
      fallbackRoutes.push(route)
      return () => {
        const idx = fallbackRoutes.indexOf(route)
        if (idx >= 0) fallbackRoutes.splice(idx, 1)
      }
    },
  }
  class BrokenConnection {
    rpc = { handle: (...args) => this.register(...args) }
    register() { throw new Error('completely-broken-transport') }
  }
  const brokenConnection = new BrokenConnection()
  const fallbackHost = createHost({
    services: {
      connection: brokenConnection,
      webServer: fallbackWebServer,
    },
  })
  assert.equal(fallbackRoutes.some((r) => r.path === '/dsh-service'), false)
  assert.match(fallbackHost.logs.error.join('\n'), /completely-broken-transport/)
})

test('backup download streams once, preserves tokens on HEAD and rejects replaced archives', async t => {
  const home = await makeHome(t)
  const dir = join(home, 'backups')
  await mkdir(dir)
  const path = join(dir, 'dsh-backup-20250101-000000.tar.gz')
  const data = randomBytes(512 * 1024)
  await writeFile(path, data)
  let download
  const webServer = { register(route) {
    if (route.path === '/dsh-backup-download') download = route.handler
    return () => {}
  } }
  const host = createHost({ env: { DSH_HOME: home }, services: { webServer } })
  t.after(() => host.dispose())
  const id = (await host.handler('backup-list', {})).value.items[0].id
  const issue = async () => (await host.handler('backup-export', { id })).value.url
  const request = async (method, url) => {
    const chunks = []
    const res = new Writable({ highWaterMark: 1024, write(chunk, encoding, done) { chunks.push(chunk); setImmediate(done) } })
    res.writeHead = (status, headers) => { res.status = status; res.headers = headers; res.headersSent = true }
    await download({ method, url }, res)
    return { status: res.status, headers: res.headers, chunks }
  }
  const url = await issue()
  assert.equal((await request('POST', url)).status, 405)
  const head = await request('HEAD', url)
  assert.equal(head.status, 200)
  assert.equal(head.headers['Content-Length'], data.length)
  assert.equal(head.chunks.length, 0)
  const [a, b] = await Promise.all([request('GET', url), request('GET', url)])
  assert.equal(a.status, 200)
  assert.equal(b.status, 404)
  assert.ok(a.chunks.length > 1)
  assert.deepEqual(Buffer.concat(a.chunks), data)
  const interrupted = await issue()
  const statuses = []
  const sink = new Writable({ write(chunk, encoding, done) { done(new Error('client disconnected')) } })
  sink.writeHead = status => { statuses.push(status); sink.headersSent = true }
  await download({ method: 'GET', url: interrupted }, sink)
  assert.deepEqual(statuses, [200])
  assert.equal(sink.destroyed, true)
  assert.equal((await request('GET', interrupted)).status, 404)
  const stale = await issue()
  await fs.promises.rename(path, path + '.moved')
  await writeFile(path, 'replacement')
  assert.equal((await request('GET', stale)).status, 404)
  const oldest = await issue()
  for (let i = 0; i < 64; i++) await issue()
  assert.equal((await request('GET', oldest)).status, 404)
})

test('owner checks use host identity, not payload; legacy downloads authenticate before token lookup', async () => {
  const owner = { principal: { kind: 'owner' } }
  const guest = { principal: { kind: 'guest' } }
  for (const [connection, peer, expected] of [
    [{ admit() {} }, owner, 404],
    [{ admit() {} }, guest, 403],
    [{ admit() {} }, undefined, 403],
    [{ admit() {} }, {}, 403],
    [{ requestRejection() {}, createPeer() {}, admit: () => ({ peer: guest }) }, guest, 403],
    [{ requestRejection() {}, createPeer() {}, admit: () => ({ peer: owner }) }, owner, 404],
    [{ requestRejection() {}, admit: () => ({ peer: {} }) }, {}, 404],
    [{ requestRejection() {} }, undefined, 404],
    [{ requestRejection() { return 403 } }, undefined, 403],
    [{ requestRejection() { throw new Error('not ready') } }, undefined, 403],
  ]) {
    let rpc, download
    connection.rpc = { handle(channel, handler) { rpc = handler } }
    const webServer = { register(route) {
      if (route.path === '/dsh-backup-download') download = route.handler
      return () => {}
    } }
    const host = createHost({ services: { webServer, connection } })
    const result = await rpc('version', { peer: owner }, undefined, peer)
    if (expected === 403 && connection.admit) assert.equal(result.error.message, 'owner-required')
    else assert.equal(result.ok, true)
    let status
    await download({ method: 'GET', url: '/dsh-backup-download?token=bad' }, { writeHead(code) { status = code }, end() {} }, peer)
    assert.equal(status, expected)
    host.dispose()
  }
})

test('authenticated RPC retries only the old webServer injection guard with the injected owner', async () => {
  const routes = new Map()
  const webServer = { register(route) {
    routes.set(route.path, route)
    return () => routes.delete(route.path)
  } }
  for (const error of ['duplicate channel', 'cannot get property "webServer" without inject']) {
    const connection = {
      requestRejection() {}, admit() {},
      rpc: { handle() { throw new Error(error) } },
      register(owner, path, handler) {
        return owner.effect(() => owner.webServer.register({ path, handler, native: true }))
      },
    }
    const host = createHost({ services: { webServer, connection } })
    try {
      const route = routes.get('/dsh-service')
      if (error === 'duplicate channel') assert.equal(route, undefined)
      else {
        assert.equal(route?.native, true)
        assert.equal((await route.handler('version', {}, undefined, {})).ok, true)
        assert.equal((await route.handler('version', {}, undefined, { principal: { kind: 'guest' } })).error.message, 'owner-required')
      }
    } finally { host.dispose() }
    assert.equal(routes.size, 0)
  }
})

test('pre-login Connection requires loopback Host and socket on both routes', async () => {
  const routes = new Map()
  const webServer = { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path) } }
  let options
  const connection = { register(owner, path, handler, opts) {
    options = opts
    return owner.effect(() => owner.webServer.register({ path, handler(req, res) { res.writeHead(200); res.end() } }))
  } }
  const host = createHost({ services: { connection, webServer } })
  assert.deepEqual(options, { authority: 'loopback' })
  for (const [name, address, forwarded, local] of [
    ['localhost:3080', '127.0.0.1', false, true], ['[::1]', '::1', false, true],
    ['localhost', '192.168.0.28', false, false], ['example.test', '127.0.0.1', false, false],
    ['localhost', '127.0.0.1', true, false],
  ]) {
    for (const path of ['/dsh-service', '/dsh-backup-download']) {
      let status
      const headers = { host: name, ...(forwarded ? { forwarded: 'for=example' } : {}) }
      await routes.get(path)({ method: 'GET', headers, socket: { remoteAddress: address }, url: path }, { writeHead(code) { status = code }, end() {} })
      assert.equal(status, !local ? 403 : path === '/dsh-service' ? 200 : 400)
    }
  }
  host.dispose()
  assert.equal(routes.size, 0)
})

test('RPC and auxiliary routes follow an initially present WebServer through replacement', () => {
  const makeServer = () => ({
    routes: new Map(),
    register(route) {
      this.routes.set(route.path, route)
      return () => this.routes.delete(route.path)
    },
  })
  const first = makeServer()
  const second = makeServer()
  const host = createHost({ services: { webServer: first }, featureSettings: {} })
  const auxiliary = ['/dsh-backup-download', '/dsh-service', '/healthz']
  assert.deepEqual([...first.routes.keys()].sort(), auxiliary)
  host.withdrawService('webServer')
  assert.equal(first.routes.size, 0)
  host.provideService('webServer', second)
  assert.deepEqual([...second.routes.keys()].sort(), auxiliary)
  host.dispose()
  assert.equal(second.routes.size, 0)
})

test('RPC channel waits for webServer when connection activates before it (DSH 0.2.3-alpha.1)', () => {
  const routes = []
  const webServer = {
    register(route) {
      routes.push(route)
      return () => {
        const idx = routes.indexOf(route)
        if (idx >= 0) routes.splice(idx, 1)
      }
    },
  }
  // alpha.1 的 HostConnectionService.register：webServer 缺席时直接抛
  // "connection: RPC channels require a WebServer"，不再用属性守卫掩盖。
  class Connection {
    admit() {}
    rpc = { handle: (...args) => this.register({ get: () => this.webServer }, ...args) }
    register(owner, channel, handler) {
      owner.get('webServer').register({ kind: 'prefix', path: channel, handler })
    }
  }
  const connection = new Connection()
  const host = createHost({ services: { connection }, featureSettings: {} })
  assert.equal(routes.length, 0, 'nothing is registered before webServer exists')
  assert.equal(host.logs.error.length, 0, 'the retry path does not report a failure before the service arrives')

  connection.webServer = webServer
  host.provideService('webServer', webServer)
  assert.ok(routes.some((r) => r.path === '/dsh-service' && r.kind === 'prefix'), 'the channel is registered once webServer arrives')
})

test('main model quota fallback endpoints remain private and follow the feature switch', async () => {
  const host = createHost({ featureSettings: {} })
  assert.deepEqual(await host.handler('main-model-fallback', { sessionId: 'not-a-live-agent' }), {
    ok: true, value: { available: false, enabled: false },
  })
  assert.deepEqual(await host.handler('main-model-fallback-save', { sessionId: '' }), {
    ok: false, error: 'invalid-session',
  })
  await host.pushVolatileConfig({ mainModelFallback: false })
  for (const endpoint of ['main-model-fallback', 'main-model-fallback-save', 'main-model-fallback-notices']) {
    assert.deepEqual(await host.handler(endpoint, { sessionId: 'not-a-live-agent' }), { ok: false, error: 'feature-disabled' })
  }
  await host.pushVolatileConfig({ mainModelFallback: true })
  assert.equal((await host.handler('main-model-fallback', { sessionId: 'not-a-live-agent' })).ok, true)
})

test('RPC dispatcher records unexpected handler failures as technical errors', async () => {
  const host = createHost({
    services: {
      agents: {
        list() { throw new Error('database-offline') },
      },
    },
  })
  const raw = await host.rawHandler('health', {})
  assert.deepEqual(raw, { ok: false, error: { code: 'internal', message: 'database-offline', details: {} } })
  assert.equal(host.logs.error.length, 1)
  assert.match(host.logs.error[0], /technical error endpoint=health/)
  assert.match(host.logs.error[0], /database-offline/)
})

test('RPC dispatcher preserves failure extras and audits operations without payload data', async () => {
  const host = createHost({ services: { agents: { list: () => [{ id: 'agent-1', status: 'running' }] } } })
  const raw = await host.rawHandler('web', { force: false, secret: 'must-not-be-logged' })
  assert.equal(raw.ok, false)
  assert.equal(raw.error.message, 'active-work')
  assert.equal(raw.value.hasActive, true)
  assert.equal(host.logs.info.length, 1)
  assert.match(host.logs.info[0], /rpc audit endpoint=web outcome=rejected/)
  assert.equal(host.logs.info[0].includes('must-not-be-logged'), false)
  assert.deepEqual(host.logs.error, [])
})

test('plugin Config alone drives feature switches; a later settings service does not override it', async () => {
  // 统一 Config 后开关不再依赖 settings 服务：宿主不提供 settings 时照常生效，
  // settings 服务晚到也不接管开关（没有旧的命名空间注册，更没有优先级叠放）。
  const { handler, logs, provideSettings } = createHost({
    featureSettings: { healthDiagnostics: false },
    settingsInitiallyAvailable: false,
  })

  assert.deepEqual(await handler('diagnostics', {}), { ok: false, error: 'feature-disabled' })
  provideSettings()
  assert.deepEqual(await handler('diagnostics', {}), { ok: false, error: 'feature-disabled' })
  assert.deepEqual(logs.warn, [])
})

test('plugin Config declares one hot-updatable field per feature switch', () => {
  // 配置面由 Profile 的插件 Config 承载；此处以 schema 事实钉住契约：
  // 每个开关都是可热更新字段（.extra('volatile', true)），且默认值与运行期默认表逐项一致。
  assert.ok(pluginConfig, 'the plugin must export its Config schema')
  const json = pluginConfig.toJSON()
  const fields = Object.values(json.refs ?? {}).filter((row) => row?.type === 'boolean')
  assert.equal(fields.length, Object.keys(DEFAULT_FEATURE_SETTINGS).length)
  for (const field of fields) assert.equal(field.meta?.volatile, true, 'every switch must be hot-updatable')
  // 直接调用 schema 得到 volatile 引用（get()）；宿主 apply 侧的 readFeatureConfig 负责解引用。
  const resolved = pluginConfig({})
  const plain = {}
  for (const [key, value] of Object.entries(resolved)) {
    plain[key] = value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
  }
  assert.deepEqual(plain, DEFAULT_FEATURE_SETTINGS)
})

test('feature switches activate from the plugin Config; the legacy namespace never registers', async () => {
  const routes = []
  const host = createHost({
    featureSettings: { healthDiagnostics: false, modelUsage: false, quotaLookup: false, backupMaintenance: false, healthz: false },
    services: { webServer: { register(route) { routes.push(route); return () => {} } } },
  })

  // 设置替身的 register 是哨兵：任何旧命名空间注册尝试都会立刻炸出来。
  assert.deepEqual(host.logs.error, [])
  assert.deepEqual(host.logs.warn, [])
  // 关闭的开关经 Config 生效（apply 第二实参读入），对应端点回 feature-disabled。
  assert.deepEqual(await host.handler('diagnostics', {}), { ok: false, error: 'feature-disabled' })
  assert.deepEqual(await host.handler('usage', {}), { ok: false, error: 'feature-disabled' })
  assert.equal(routes.some((route) => route.path === '/healthz'), false)
})

test('plugin Config edits reach the Host through loader/volatile-update without a restart', async () => {
  const host = createHost({
    featureSettings: { healthDiagnostics: false, modelUsage: false },
  })

  assert.deepEqual(await host.handler('diagnostics', {}), { ok: false, error: 'feature-disabled' })
  assert.deepEqual(await host.handler('usage', {}), { ok: false, error: 'feature-disabled' })

  // 宿主就地提交 volatile 值并广播事件：插件应重读引用、无需重启即放行端点。
  await host.pushVolatileConfig({ healthDiagnostics: true, modelUsage: true })
  assert.notDeepEqual(await host.handler('diagnostics', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await host.handler('usage', {}), { ok: false, error: 'feature-disabled' })
})

test('feature switch defaults come from the Config schema and disabled capabilities hot-enable through public Host seams', async () => {
  const routes = []
  const { handler, updateFeatureSettings } = createHost({
    featureSettings: { healthDiagnostics: false, modelUsage: false, quotaLookup: false, backupMaintenance: false, spaceCleanup: false, gitActivity: false, healthz: false, subagentRoute: false, sessionManager: false },
    services: {
      webServer: {
        register(route) {
          routes.push(route)
          return () => {}
        },
      },
    },
  })

  assert.equal(routes.some((route) => route.path === '/healthz'), false)
  assert.equal(routes.some((route) => route.path === '/dsh-backup-download'), true)

  for (const endpoint of ['diagnostics', 'permissions-plan', 'permissions-deep', 'permissions-repair', 'plugin-restart', 'usage', 'usage-errors', 'usage-refresh', 'git-activity', 'quota', 'quota-refresh', 'quota-config', 'quota-reset-card', 'backup-list', 'backup-create', 'backup-export', 'backup-delete', 'backup-inspect', 'backup-restore-prepare', 'backup-restore-commit', 'backup-restore', 'backup-import', 'subagent-route', 'subagent-route-save', 'subagent-dispatches', 'sessions-list', 'sessions-bytes', 'sessions-view', 'sessions-search', 'sessions-export', 'sessions-archive-plan', 'sessions-archive-status', 'sessions-archive', 'sessions-unarchive', 'sessions-delete-plan', 'sessions-delete', 'cleanup-settings-save', 'cleanup-scan-version', 'cleanup-history', 'cleanup-scan', 'cleanup-scan-cancel', 'cleanup-plan', 'cleanup-commit', 'project-folders', 'project-start', 'project-status', 'project-cancel']) {
    assert.deepEqual(await handler(endpoint, {}), { ok: false, error: 'feature-disabled' }, endpoint)
  }

  await updateFeatureSettings({ healthDiagnostics: true, modelUsage: true, quotaLookup: true, backupMaintenance: true, spaceCleanup: true, gitActivity: true })
  assert.notDeepEqual(await handler('cleanup-history', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('project-folders', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('diagnostics', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('permissions-plan', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('permissions-deep', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('permissions-repair', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('usage', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('usage-errors', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('git-activity', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('quota', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('backup-list', {}), { ok: false, error: 'feature-disabled' })
})

test('legacy fileEditor setting is accepted without restoring editor RPCs', async () => {
  assert.equal(Object.hasOwn(DEFAULT_FEATURE_SETTINGS, 'fileEditor'), false)
  assert.doesNotThrow(() => pluginConfig({ fileEditor: true }))
  assert.equal(Object.hasOwn(pluginConfig({}), 'fileEditor'), false)

  let io = 0
  const host = createHost({
    featureSettings: { fileEditor: true },
    services: {
      fs: {
        resolve() { io += 1 },
        stat() { io += 1 },
        readText() { io += 1 },
        writeText() { io += 1 },
      },
      sessions: { get() { io += 1 } },
      sandboxPolicy: { resolve() { io += 1 } },
    },
  })
  const address = 'dsh-resource://file/session/session-1/note.md'
  assert.deepEqual(await host.handler('file-read', { address }), { ok: false, error: 'unknown-endpoint' })
  assert.deepEqual(await host.handler('file-write', { address, text: 'x', version: 'v', force: true }), { ok: false, error: 'unknown-endpoint' })
  assert.equal(io, 0)
  assert.deepEqual(host.logs.error, [])
})

test('git-activity counts local branches only and normalizes year and timezone offsets', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 5, 15, 12) })
  const root = await mkdtemp(join(tmpdir(), 'dsh-service-git-activity-'))
  let host
  try {
    const repo = await initGitActivityRepo(root)
    const iso = new Date(Date.now() - 120_000).toISOString()
    await commitGitActivityFixture(repo, 'local branch commit', iso)
    const branch = await runGitActivityFixtureGit(['rev-parse', '--abbrev-ref', 'HEAD'], repo)
    await runGitActivityFixtureGit(['checkout', '--detach'], repo)
    await commitGitActivityFixture(repo, 'tag only commit', new Date(Date.now() - 90_000).toISOString())
    await runGitActivityFixtureGit(['tag', 'only-tag'], repo)
    await commitGitActivityFixture(repo, 'remote tracking only commit', new Date(Date.now() - 60_000).toISOString())
    const remoteCommit = await runGitActivityFixtureGit(['rev-parse', 'HEAD'], repo)
    await runGitActivityFixtureGit(['update-ref', 'refs/remotes/origin/feature', remoteCommit], repo)
    await runGitActivityFixtureGit(['checkout', branch], repo)

    host = createHost({
      featureSettings: {},
      services: { workspaceRegistry: { list: () => [{ id: 'repo', title: 'Activity Repo', path: repo }] } },
      env: { DSH_HOME: join(root, 'home') },
    })
    const currentYear = new Date().getFullYear()
    const invalidYear = await host.handler('git-activity', { year: 9999, timezoneOffsetMinutes: 0 })
    assert.equal(invalidYear.ok, true)
    assert.equal(invalidYear.value.year, currentYear)
    assert.equal(invalidYear.value.available, true)
    assert.equal(invalidYear.value.repos.length, 1)
    assert.equal(invalidYear.value.repos[0].commits, 1, 'only the local branch commit is counted')
    const total = Object.values(invalidYear.value.days).reduce((sum, bucket) => sum + bucket.total, 0)
    assert.equal(total, 1, 'tag-only and remote-tracking-only commits are excluded')

    const high = await host.handler('git-activity', { timezoneOffsetMinutes: 9999 })
    const highClamped = await host.handler('git-activity', { timezoneOffsetMinutes: 840 })
    assert.deepEqual(high, highClamped, 'offsets above +14h clamp to +840 minutes')
    const low = await host.handler('git-activity', { timezoneOffsetMinutes: -9999 })
    const lowClamped = await host.handler('git-activity', { timezoneOffsetMinutes: -840 })
    assert.deepEqual(low, lowClamped, 'offsets below -14h clamp to -840 minutes')
  } finally {
    host?.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('git-activity caches per offset/year in a bounded LRU and force bypasses the cache', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 5, 15, 12) })
  const root = await mkdtemp(join(tmpdir(), 'dsh-service-git-cache-'))
  let host
  try {
    const repo = await initGitActivityRepo(root)
    await commitGitActivityFixture(repo, 'first commit', new Date(Date.now() - 120_000).toISOString())
    host = createHost({
      featureSettings: {},
      services: { workspaceRegistry: { list: () => [{ id: 'repo', path: repo }] } },
      env: { DSH_HOME: join(root, 'home') },
    })
    const year = new Date().getFullYear()
    const call = (offset, force = false) => host.handler('git-activity', { year, timezoneOffsetMinutes: offset, force })
    const total = (response) => Object.values(response.value.days).reduce((sum, bucket) => sum + bucket.total, 0)

    const first = await call(0)
    assert.equal(first.ok, true)
    assert.equal(total(first), 1)
    await commitGitActivityFixture(repo, 'second commit', new Date(Date.now() - 60_000).toISOString())
    assert.deepEqual(await call(0), first, 'same offset/year hits the cached snapshot')
    const forced = await call(0, true)
    assert.equal(total(forced), 2, 'force bypasses the cached snapshot')

    for (let offset = 1; offset <= 16; offset += 1) {
      const filled = await call(offset)
      assert.equal(filled.ok, true)
    }
    await commitGitActivityFixture(repo, 'third commit', new Date(Date.now() - 30_000).toISOString())
    const evicted = await call(0)
    assert.equal(total(evicted), 3, 'the least-recently-used key was evicted after 16 newer cache keys')
  } finally {
    host?.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('healthz feature setting unregisters and re-registers the route without restarting the plugin', async () => {
  const routes = []
  const active = new Set()
  const { updateFeatureSettings } = createHost({
    featureSettings: {},
    services: {
      webServer: {
        register(route) {
          routes.push(route)
          active.add(route.path)
          return () => active.delete(route.path)
        },
      },
    },
  })

  assert.equal(active.has('/healthz'), true)
  await updateFeatureSettings({ healthz: false })
  assert.equal(active.has('/healthz'), false)
  await updateFeatureSettings({ healthz: true })
  assert.equal(active.has('/healthz'), true)
  assert.equal(routes.filter((route) => route.path === '/healthz').length, 2)
})

test('healthz serves empty liveness responses and unregisters with the plugin fiber', async () => {
  const routes = []
  let unregisters = 0
  const { dispose } = createHost({
    services: {
      webServer: {
        register(nextRoute) {
          routes.push(nextRoute)
          return () => { unregisters += 1 }
        },
      },
    },
  })

  const route = routes.find((r) => r.path === '/healthz')
  assert.ok(route, 'healthz route should be registered')
  assert.deepEqual({ kind: route.kind, path: route.path }, { kind: 'exact', path: '/healthz' })

  for (const [method, expectedStatus] of [['GET', 200], ['HEAD', 200], ['POST', 405]]) {
    let statusCode
    let body = 'not-ended'
    const response = {
      writeHead(status) { statusCode = status },
      end(value) { body = value === undefined ? '' : String(value) },
    }
    await route.handler({ method }, response)
    assert.equal(statusCode, expectedStatus)
    assert.equal(body, '')
  }

  dispose()
  assert.ok(unregisters >= 1, 'at least healthz should be unregistered')
})

test('diagnostics RPC returns one overall report with storage, workspace, backup, executable, permission, and update checks', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-diagnostics-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-diagnostics-workspace-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(workspace, { recursive: true, force: true })]))
  await chmod(dshHome, 0o755)
  await chmod(workspace, 0o755)
  const { handler } = createHost({
    services: {
      sessionPersistence: { listSnapshots: async () => [{ header: { id: 's1' }, revision: '1' }] },
      workspaceRegistry: { list: () => [{ id: 'project', title: 'Project', path: workspace }] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
    },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  assert.match(result.value.status, /^(ok|warning)$/)
  assert.equal(typeof result.value.checkedAt, 'number')
  assert.deepEqual(result.value.checks.slice(0, 5).map((check) => check.id), ['session-storage', 'workspace-registry', 'dsh-home', 'backup-storage', 'tar'])
  assert.equal(result.value.checks.find((check) => check.id === 'session-storage').detail, '1')
  assert.equal(result.value.checks.find((check) => check.id === 'workspace-registry').detail, '1')
  assert.equal(result.value.checks.find((check) => check.id === 'permissions').status, 'ok')
  // 空备份是信息级提示（不算警告）：脚手架无其他告警源时 overall 应为 ok。
  const backupCheck = result.value.checks.find((check) => check.id === 'backup-storage')
  assert.deepEqual(backupCheck, { id: 'backup-storage', status: 'info', detail: '0:0' })
  assert.equal(result.value.status, 'ok')
  // createHost 默认强制 DSH_SERVICE_RUNTIME_ENV=managed → runtime-env 为 ok/declared；
  // node-version 的 detail 是「当前版本:要求 major」，本机 Node 满足 engines 时为 ok。
  assert.deepEqual(result.value.checks.find((check) => check.id === 'runtime-env'), { id: 'runtime-env', status: 'ok', detail: 'declared' })
  const nodeCheck = result.value.checks.find((check) => check.id === 'node-version')
  assert.match(nodeCheck.detail, /^v\d+\.\d+\.\d+:\d+$/)
  assert.equal(nodeCheck.status, 'ok')
})

test('diagnostics appends a usage-index check reporting indexed sessions, freshness, and failed sessions', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-index-check-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(dshHome, { recursive: true })
  const now = Date.now()
  const index = {
    version: 7,
    updatedAt: now,
    sessions: { a: { revision: 'r', lastSeq: 0 }, b: { revision: 'r', lastSeq: 0 } },
    failedSessions: [{ id: 'bad', code: 'session-fold-failed', stale: false }],
  }
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(index))
  const { handler } = createHost({
    services: {
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
    },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  // detail 三段 failed:indexed:updatedAt，追加在既有检查项之后（前五项顺序契约不动）。
  assert.deepEqual(result.value.checks.find((item) => item.id === 'usage-index'), { id: 'usage-index', status: 'info', detail: `1:2:${now}` })
  assert.equal(result.value.checks[0].id, 'session-storage')
  // 失败会话是「部分成功」语义：info 提示而非 warning，整体 status 保持 ok。
  assert.equal(result.value.status, 'ok')
})

test('diagnostics reports a healthy usage index as ok and a never-built index as info', async (t) => {
  const healthyHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-index-ok-'))
  const freshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-index-never-'))
  t.after(() => Promise.all([rm(healthyHome, { recursive: true, force: true }), rm(freshHome, { recursive: true, force: true })]))
  await mkdir(healthyHome, { recursive: true })
  await mkdir(freshHome, { recursive: true })
  const now = Date.now()
  await writeFile(join(healthyHome, 'dsh-service-usage-index.json'), JSON.stringify({ version: 7, updatedAt: now, sessions: { a: {} }, failedSessions: [] }))
  const makeHost = (dshHome) => createHost({
    services: {
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
    },
    env: { DSH_HOME: dshHome },
  })
  const healthy = await makeHost(healthyHome).handler('diagnostics', {})
  assert.deepEqual(healthy.value.checks.find((item) => item.id === 'usage-index'), { id: 'usage-index', status: 'ok', detail: `0:1:${now}` })
  // updatedAt=0（用户从未打开模型统计页）→ info，不是故障、不影响 overall。
  const never = await makeHost(freshHome).handler('diagnostics', {})
  assert.deepEqual(never.value.checks.find((item) => item.id === 'usage-index'), { id: 'usage-index', status: 'info', detail: 'never' })
  assert.equal(never.value.status, 'ok', 'a never-built index is informational, not a warning')
})

test('diagnostics omits the usage-index check when the model usage feature is disabled', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-index-gated-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(dshHome, { recursive: true })
  // 索引本身带失败会话，但功能关闭时宿主根本不刷新它：报 warning 只会是陈旧误导，故整项缺席。
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify({ version: 7, updatedAt: Date.now(), sessions: { a: {} }, failedSessions: [{ id: 'bad', code: 'session-fold-failed', stale: false }] }))
  const { handler } = createHost({
    services: {
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
    },
    featureSettings: { modelUsage: false },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.checks.some((item) => item.id === 'usage-index'), false)
})

// Resolve the running version from an isolated launcher, not the CI machine's global DSH.
async function launcherApply(t, version) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-launcher-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }))
  const previous = process.argv[1]
  try {
    process.argv[1] = join(root, 'cli.js')
    return (await import(`../index.js?launcher=${version}`)).apply
  } finally { process.argv[1] = previous }
}

test('diagnostics on rc.1 and later skips plugin enumeration and refuses stale reloads', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-health-modern-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  for (const version of ['0.3.0-rc.1', '0.3.0', '0.4.0-alpha.1']) {
    let scans = 0
    const { handler } = createHost({
      activate: await launcherApply(t, version), env: { DSH_HOME: home },
      services: { loader: { entries() { scans++; return [] } } },
    })
    assert.equal((await handler('version', {})).value.current, version)
    const { value } = await handler('diagnostics', {})
    assert.ok(value.checks.some(check => check.id === 'node-version'))
    assert.equal(value.checks.some(check => check.id === 'plugins'), false)
    assert.equal(Object.hasOwn(value, 'pluginIssues'), false)
    assert.deepEqual(await handler('plugin-restart', { entryId: 'broken' }), { ok: false, error: 'feature-disabled' })
    assert.equal(scans, 0)
  }
})

test('diagnostics degrades the plugins check to info when the loader service is absent', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-no-loader-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-no-loader-workspace-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(workspace, { recursive: true, force: true })]))
  await chmod(dshHome, 0o755)
  await chmod(workspace, 0o755)
  const { handler } = createHost({
    activate: await launcherApply(t, 'dev-1'),
    services: {
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
    },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.checks.find((check) => check.id === 'plugins'), { id: 'plugins', status: 'info', detail: 'unavailable' })
  assert.equal(result.value.pluginIssues, undefined, 'no plugin issues without the loader')
  assert.equal(result.value.status, 'ok', 'info does not affect the overall status')
})

test('diagnostics exposes disposed and unknown plugin states without leaking failure details', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-plugin-state-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-plugin-state-workspace-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(workspace, { recursive: true, force: true })]))
  await chmod(dshHome, 0o755)
  await chmod(workspace, 0o755)
  const secret = 'sk-live-abcdefghijklmnopqrstuvwxyz0123456789'
  const { handler } = createHost({
    activate: await launcherApply(t, '0.2.3-alpha.4'),
    services: {
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
      loader: {
        entries: () => [
          { id: 'disposed', options: { name: 'pkg-disposed' }, fiber: { state: 4, inject: {}, store: {} } },
          { id: 'unknown', options: { name: 'pkg-unknown' }, fiber: { state: 99, inject: {}, store: {} } },
          { id: 'failed', options: { name: 'pkg-failed' }, fiber: { state: 3, inject: {}, store: {}, _error: new Error(`Bearer ${secret} path=/home/node/.dsh/${secret}`) } },
          { id: 'fresh', options: { name: 'pkg-fresh' }, fiber: { state: 1, inject: {}, store: {} } },
        ],
      },
    },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.pluginIssues.map(({ entryId, phase }) => ({ entryId, phase })), [
    { entryId: 'disposed', phase: 'disposed' },
    { entryId: 'unknown', phase: 'unknown' },
    { entryId: 'failed', phase: 'failed' },
  ])
  assert.deepEqual(result.value.checks.find((check) => check.id === 'plugins'), { id: 'plugins', status: 'error', detail: '4:1:0:2' })
  const failure = result.value.pluginIssues.find((issue) => issue.entryId === 'failed')
  assert.doesNotMatch(failure.error, new RegExp(secret))
  assert.doesNotMatch(failure.error, /\/home\/node\/\.dsh/)
  assert.match(failure.error, /<redacted-path>/)
})

test('diagnostics carries per-plugin rows and a failed plugin escalates the report', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-with-loader-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-with-loader-workspace-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(workspace, { recursive: true, force: true })]))
  await chmod(dshHome, 0o755)
  await chmod(workspace, 0o755)
  const { handler } = createHost({
    activate: await launcherApply(t, '0.3.0-alpha.1'),
    services: {
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
      loader: {
        ctx: { baseUrl: 'file:///home/node/.dsh/profiles/web/' },
        entries: () => [
          { id: 'include:group', options: { name: 'group', group: true } },
          { id: 'include:llm', options: { name: '@deepseek-ai/dsh-llm' }, fiber: { state: 2, inject: {}, store: {} } },
          { id: 'include:dsh-service', options: { name: '@gehennawu/dsh-service' }, fiber: { state: 2, inject: { connection: null }, store: { connection: {} } } },
          { id: 'include:market', options: { name: 'dshmarket' }, fiber: { state: 3, inject: {}, store: {}, _error: new Error('config invalid') } },
          { id: 'include:off', options: { name: 'dsh-off' }, disabled: true },
        ],
      },
    },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  const pluginCheck = result.value.checks.find((check) => check.id === 'plugins')
  assert.deepEqual(pluginCheck, { id: 'plugins', status: 'error', detail: '3:1:0:0' }, 'total counts enabled entries only; disabled (built-in or custom) are excluded')
  assert.equal(result.value.status, 'error')
  assert.equal(result.value.pluginIssues.length, 1, 'only abnormal entries are delivered')
  assert.deepEqual(result.value.pluginIssues[0], {
    entryId: 'include:market',
    moduleName: 'dshmarket',
    phase: 'failed',
    error: 'config invalid',
  })
  assert.deepEqual(result.value.checks.find((check) => check.id === 'plugins'), { id: 'plugins', status: 'error', detail: '3:1:0:0' })
  assert.equal(result.value.pluginIssues.some((issue) => issue.entryId === 'include:llm'), false, 'active built-in plugins are not listed')
  assert.equal(result.value.pluginIssues.some((issue) => issue.entryId === 'include:off'), false, 'disabled plugins are not listed')
})

test('plugin-restart endpoint reloads only failed fibers of listed entries', async (t) => {
  const restarted = []
  const { handler, logs } = createHost({
    activate: await launcherApply(t, '0.3.0-alpha.1'),
    featureSettings: {},
    services: {
      loader: {
        entries: () => [
          { id: 'ok', options: { name: 'pkg-ok' }, fiber: { state: 2, inject: {}, store: {} } },
          {
            id: 'broken',
            options: { name: 'pkg-broken' },
            fiber: {
              state: 3,
              inject: {},
              store: {},
              _error: new Error('boom'),
              restart: async () => { restarted.push('broken') },
            },
          },
          { id: 'off', options: { name: 'pkg-off' }, disabled: true },
        ],
      },
    },
  })
  assert.deepEqual(await handler('plugin-restart', { entryId: 'broken' }), { ok: true, value: {} })
  assert.deepEqual(restarted, ['broken'])

  // publicHandler 把严格 RPC 错误信封归一为字符串码（等价客户端 rpcCall wrapper 语义）。
  assert.deepEqual(await handler('plugin-restart', { entryId: 'nope' }), { ok: false, error: 'unknown-plugin' })
  assert.deepEqual(await handler('plugin-restart', { entryId: 'ok' }), { ok: false, error: 'not-failed' })
  assert.deepEqual(await handler('plugin-restart', { entryId: 'off' }), { ok: false, error: 'plugin-disabled' })
  assert.deepEqual(await handler('plugin-restart', {}), { ok: false, error: 'unknown-plugin' })
  assert.ok(logs.info.some((line) => String(line).includes('endpoint=plugin-restart')), 'restart is audited')
})

test('health RPC reports process and service metrics without scanning the session corpus', async () => {
  const runningAgent = { id: 'agent-running', status: 'running' }
  const idleAgent = { id: 'agent-idle', status: 'idle' }
  const sharedJob = { id: 'job-1', label: 'build', status: 'running' }
  const beforeUptime = process.uptime()

  const { handler } = createHost({
    services: {
      sessions: { list: () => [{ id: 'live-1' }, { id: 'live-2' }] },
      agents: { list: () => [runningAgent, idleAgent] },
      jobs: {
        list(caller) {
          if (caller === idleAgent) return []
          return [sharedJob]
        },
      },
      terminals: { list: () => [] },
    },
  })

  const result = await handler('health', {})

  assert.equal(result.ok, true)
  assert.deepEqual({
    liveSessions: result.value.liveSessions,
    activeAgents: result.value.activeAgents,
    activeJobs: result.value.activeJobs,
  }, {
    liveSessions: 2,
    activeAgents: 1,
    activeJobs: 1,
  })
  assert.equal('persistedSessions' in result.value, false, 'the health card no longer scans the corpus for a count')
  assert.ok(result.value.uptimeSeconds >= beforeUptime)
  assert.ok(result.value.uptimeSeconds <= process.uptime())
  assert.ok(Number.isInteger(result.value.rssBytes))
  assert.ok(result.value.rssBytes > 0)
  assert.ok(result.value.heapUsedBytes > 0)
  assert.ok(result.value.heapTotalBytes >= result.value.heapUsedBytes)
  assert.ok(result.value.externalBytes >= 0)
  assert.equal(result.value.cpuPercent, null, 'the first health call establishes the CPU baseline')
  assert.ok(result.value.eventLoopDelayMs === null || (Number.isFinite(result.value.eventLoopDelayMs) && result.value.eventLoopDelayMs >= 0))
  assert.equal(result.value.dshHomeBytes, null, 'regular health never scans DSH_HOME')
  // v0.17 静态进程事实：平台/arch/Node 版本随每次 health 轮询返回。
  assert.equal(result.value.platform, process.platform)
  assert.equal(result.value.arch, process.arch)
  assert.equal(result.value.nodeVersion, process.version)
})

test('system sampler excludes guest duplication and iowait, shares reads and resets after a gap', async () => {
  const { createSystemSampler } = await import('../index.js')
  let at = 0, reads = 0
  let cpu = 'cpu  100 0 20 80 0 0 0 0 10 0'
  const sample = createSystemSampler({ platform: 'linux', now: () => at, read: async path => {
    reads++
    if (cpu === null) throw new Error('unavailable')
    return path === '/proc/stat' ? `${cpu}\ncpu0 1\ncpu1 2\n` : 'MemTotal: 1000 kB\nMemFree: 20 kB\nMemAvailable: 400 kB\nSwapTotal: 100 kB\nSwapFree: 70 kB\n'
  } })
  const [first, other] = await Promise.all([sample(), sample()])
  assert.equal(first, other)
  assert.equal(first.cpuPercent, null)
  assert.equal(first.cores, 2)
  assert.equal(first.usedBytes, 600 * 1024)
  assert.equal(first.swapUsedBytes, 30 * 1024)
  assert.equal(first.swapTotalBytes, 100 * 1024)
  assert.equal(await sample(), first)
  assert.equal(reads, 2)
  at = 10000
  cpu = 'cpu  120 0 25 145 10 0 0 0 21 0'
  assert.equal((await sample()).cpuPercent, 25)
  at += 31000
  cpu = 'cpu  140 0 25 165 10 0 0 0 21 0'
  assert.equal((await sample()).cpuPercent, null)
  at += 10000
  cpu = null
  const missing = await sample()
  assert.equal(missing.cpuPercent, null)
  assert.equal(missing.memoryEstimated, true)
  assert.ok(missing.totalBytes > 0 && missing.usedBytes >= 0)
  assert.equal(missing.swapUsedBytes, null)
})

test('overview full and lightweight requests use system metrics without process data', async (t) => {
  const host = createHost()
  t.after(host.dispose)
  for (const mode of [undefined, 'runtime']) {
    const result = await host.handler('health', { mode, system: true })
    assert.equal(result.ok, true)
    assert.equal('rssBytes' in result.value, false)
    assert.equal('cpuPercent' in result.value, false)
    assert.equal('disk' in result.value, !mode)
    assert.ok(result.value.system.totalBytes > 0)
    assert.equal(result.value.system.cpuPercent, null)
  }
})

test('dual scope samples share one request without repeating checks on ticks', async (t) => {
  const host = createHost()
  t.after(host.dispose)
  for (const mode of [undefined, 'runtime']) {
    const result = await host.handler('health', { mode, system: true, includeProcess: true })
    assert.equal(result.ok, true)
    assert.ok(result.value.system.totalBytes > 0)
    assert.ok(result.value.rssBytes > 0)
    assert.equal('disk' in result.value, !mode)
    assert.equal('scheduleFailures' in result.value, !mode)
  }
})

test('runtime polling only samples process metrics, even with a storage flag', async (t) => {
  const host = createHost()
  t.after(host.dispose)
  const result = await host.handler('health', { mode: 'runtime', includeStorage: true })
  assert.equal(result.ok, true)
  assert.deepEqual(Object.keys(result.value).sort(), ['cpuPercent', 'eventLoopDelayMs', 'externalBytes', 'heapTotalBytes', 'heapUsedBytes', 'rssBytes', 'uptimeSeconds'])
  assert.ok(result.value.rssBytes > 0)
})

test('health tracks CPU between calls and returns valid delay samples', async (t) => {
  const host = createHost()
  t.after(host.dispose)
  const first = await host.handler('health', {})
  assert.equal(first.ok, true)
  assert.equal(first.value.cpuPercent, null)
  await new Promise((resolve) => setTimeout(resolve, 1050))
  const second = await host.handler('health', {})
  assert.equal(second.ok, true)
  assert.ok(Number.isFinite(second.value.cpuPercent) && second.value.cpuPercent >= 0)
  assert.ok(second.value.eventLoopDelayMs === null || (Number.isFinite(second.value.eventLoopDelayMs) && second.value.eventLoopDelayMs >= 0))
  assert.equal(second.value.dshHomeBytes, null)
})

test('runtime sampler resets event-loop history after valid samples and throttles rapid requests', () => {
  let enabled = 0
  let disabled = 0
  let resets = 0
  let cpuCalls = 0
  let now = 0
  const cpuSamples = [
    { user: 100, system: 0 },
    { user: 10_000, system: 1_000 },
    { user: 19_900, system: 2_000 },
    { user: 90_000, system: 9_000 },
  ]
  const histogram = {
    mean: NaN,
    enable() { enabled++ },
    disable() { disabled++ },
    reset() { resets++ },
  }
  const runtime = createHealthRuntime('', {
    now: () => now,
    cpuUsage: () => cpuSamples[cpuCalls++],
    monitorFactory(options) {
      assert.equal(options.resolution, 20)
      return histogram
    },
  })
  const first = runtime.sample()
  assert.equal(first.cpuPercent, null)
  assert.equal(first.eventLoopDelayMs, null, 'first sample before a timer tick stays unknown')
  histogram.mean = 20.5e6
  now = 250
  const rapid = runtime.sample()
  assert.equal(rapid.cpuPercent, null)
  assert.equal(rapid.eventLoopDelayMs, null)
  assert.equal(cpuCalls, 1, 'rapid requests reuse the previous CPU interval')
  assert.equal(resets, 0)
  now = 1000
  const sampled = runtime.sample()
  assert.equal(sampled.cpuPercent, 1.09)
  assert.equal(sampled.eventLoopDelayMs, 0.5)
  assert.equal(resets, 1, 'valid sample resets the histogram for the next interval')
  histogram.mean = 35e6
  now = 1500
  const cached = runtime.sample()
  assert.equal(cached.cpuPercent, 1.09)
  assert.equal(cached.eventLoopDelayMs, 0.5)
  assert.equal(resets, 1, 'rapid requests neither reset the histogram nor change the displayed value')
  now = 2000
  const next = runtime.sample()
  assert.equal(next.cpuPercent, 1.09)
  assert.equal(next.eventLoopDelayMs, 15)
  assert.equal(resets, 2)
  runtime.dispose()
  assert.equal(enabled, 1)
  assert.equal(disabled, 1)
  assert.equal(runtime.sample().cpuPercent, null)
  assert.equal(runtime.sample().eventLoopDelayMs, null)
  runtime.dispose()
  assert.equal(disabled, 1, 'disposal is idempotent and does not restart the monitor')
})

test('DSH_HOME byte counting is bounded, ignores symlinks, caches and shares an in-flight scan', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let reads = 0
  let now = 0
  const entries = {
    '/home': [
      { name: 'a.txt', type: 'file', bytes: 5 },
      { name: 'sub', type: 'dir' },
      { name: 'link.txt', type: 'symlink', bytes: 100 },
    ],
    '/home/sub': [{ name: 'b.txt', type: 'file', bytes: 7 }],
  }
  const paths = new Map([
    ['/home', { type: 'dir', size: 0 }],
    ['/home/a.txt', { type: 'file', size: 5 }],
    ['/home/sub/b.txt', { type: 'file', size: 7 }],
    ['/home/sub', { type: 'dir', size: 0 }],
    ['/home/link.txt', { type: 'symlink', size: 100 }],
  ])
  const dirent = (entry) => ({
    name: entry.name,
    isSymbolicLink: () => entry.type === 'symlink',
    isDirectory: () => entry.type === 'dir',
    isFile: () => entry.type === 'file',
  })
  const info = (path) => {
    const value = paths.get(path)
    if (value === undefined) throw new Error('ENOENT')
    return {
      size: value.size,
      isSymbolicLink: () => value.type === 'symlink',
      isDirectory: () => value.type === 'dir',
      isFile: () => value.type === 'file',
    }
  }
  const counter = createDshHomeBytesCounter('/home', {
    now: () => now,
    cacheMs: 1000,
    failureCacheMs: 100,
    readdirImpl: async (path) => {
      reads++
      if (path === '/home' && reads === 1) await gate
      if (entries[path] === undefined) throw new Error('ENOENT')
      return entries[path].map(dirent)
    },
    lstatImpl: async (path) => info(path),
  })

  const first = counter.get()
  const concurrent = counter.get()
  release()
  assert.deepEqual(await Promise.all([first, concurrent]), [12, 12], 'the linked target is not counted')
  assert.equal(reads, 2, 'only the root and real subdirectory are scanned once')
  now = 500
  assert.equal(await counter.get(), 12)
  assert.equal(reads, 2, 'cached results do not rescan the directory')

  now = 1500
  entries['/home'].push({ name: 'c.txt', type: 'file', bytes: 3 })
  paths.set('/home/c.txt', { type: 'file', size: 3 })
  assert.equal(await counter.get(), 15, 'expired cache refreshes the size')

  const bounded = createDshHomeBytesCounter('/home', {
    readdirImpl: async (path) => entries[path].map(dirent),
    lstatImpl: async (path) => info(path),
    maxEntries: 2,
  })
  assert.equal(await bounded.get(), null, 'budget exhaustion is unavailable, never a partial size')

  let elapsed = 0
  const timed = createDshHomeBytesCounter('/home', {
    now: () => (elapsed += 300),
    readdirImpl: async (path) => entries[path].map(dirent),
    lstatImpl: async (path) => info(path),
    maxDurationMs: 500,
  })
  assert.equal(await timed.get(), null, 'scan duration budget yields unavailable, never partial bytes')

  let failReads = 0
  now = 0
  const failing = createDshHomeBytesCounter('/home', {
    now: () => now,
    failureCacheMs: 100,
    cacheMs: 1000,
    lstatImpl: async (path) => info(path),
    readdirImpl: async () => { failReads++; throw new Error('EACCES') },
  })
  assert.equal(await failing.get(), null)
  assert.equal(await failing.get(), null)
  assert.equal(failReads, 1, 'failed scans are cached instead of retrying each poll')
  now = 100
  assert.equal(await failing.get(), null)
  assert.equal(failReads, 2)
})

test('health includes DSH_HOME bytes only when requested and returns null on failure', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-health-home-'))
  const outside = await mkdtemp(join(tmpdir(), 'dsh-service-health-outside-'))
  t.after(() => Promise.all([
    rm(dshHome, { recursive: true, force: true }),
    rm(outside, { recursive: true, force: true }),
  ]))
  await mkdir(join(dshHome, 'nested'))
  await writeFile(join(dshHome, 'a.txt'), '12345')
  await writeFile(join(dshHome, 'nested', 'b.txt'), '1234567')
  await writeFile(join(outside, 'outside.txt'), 'x'.repeat(100))
  await symlink(join(outside, 'outside.txt'), join(dshHome, 'link.txt'))
  const host = createHost({ env: { DSH_HOME: dshHome } })
  t.after(host.dispose)

  assert.equal((await host.handler('health', {})).value.dshHomeBytes, null)
  const first = await host.handler('health', { includeStorage: true })
  assert.equal(first.ok, true)
  assert.equal(first.value.dshHomeBytes, 12, 'only files inside DSH_HOME count; symlink target is ignored')
  await writeFile(join(dshHome, 'new.txt'), 'abc')
  assert.equal((await host.handler('health', { includeStorage: true })).value.dshHomeBytes, 12, 'fresh cached value is reused')

  const missing = createHost({ env: { DSH_HOME: join(dshHome, 'missing') } })
  t.after(missing.dispose)
  assert.equal((await missing.handler('health', { includeStorage: true })).value.dshHomeBytes, null)
})

test('health RPC uses zero for unavailable optional services', async () => {
  const { handler } = createHost()

  const result = await handler('health', {})

  assert.equal(result.ok, true)
  assert.deepEqual({
    liveSessions: result.value.liveSessions,
    activeAgents: result.value.activeAgents,
    activeJobs: result.value.activeJobs,
  }, {
    liveSessions: 0,
    activeAgents: 0,
    activeJobs: 0,
  })
})

test('health RPC no longer touches the session corpus', async () => {
  let scanned = 0
  const { handler } = createHost({
    services: {
      sessionQuery: { listSessions: async () => { scanned += 1; throw new Error('storage unavailable') } },
    },
  })

  const result = await handler('health', {})

  assert.equal(result.ok, true)
  assert.equal(scanned, 0, 'health must stay a memory-only read; corpus enumeration moved out with persistedSessions')
})

test('sessions-count RPC counts persisted records on demand and stays out of health', async () => {
  let calls = 0
  const { handler } = createHost({
    services: {
      sessionQuery: {
        listSessions: async () => {
          calls += 1
          return [
            { header: { id: 'persisted-a' }, persisted: true },
            { header: { id: 'live-b' }, persisted: false },
            { header: { id: 'persisted-c' }, persisted: true },
          ]
        },
      },
    },
  })

  const counted = await handler('sessions-count', {})
  assert.equal(counted.ok, true)
  assert.deepEqual(counted.value, { available: true, persisted: 2 })
  assert.equal(calls, 1)

  const health = await handler('health', {})
  assert.equal(health.ok, true)
  assert.equal(Object.hasOwn(health.value, 'persistedSessions'), false, 'health stays memory-only')
  assert.equal(calls, 1, 'health must not enumerate the corpus')

  const again = await handler('sessions-count', {})
  assert.deepEqual(again.value, { available: true, persisted: 2 })
  assert.equal(calls, 2, 'every on-demand call re-reads the corpus once')
})

test('sessions-count RPC degrades to unavailable without sessionQuery or on failure', async () => {
  const { handler } = createHost({})
  assert.deepEqual((await handler('sessions-count', {})).value, { available: false, persisted: 0 })

  const { handler: failing } = createHost({
    services: { sessionQuery: { listSessions: async () => { throw new Error('storage unavailable') } } },
  })
  const failed = await failing('sessions-count', {})
  assert.equal(failed.ok, true)
  assert.deepEqual(failed.value, { available: false, persisted: 0 })
})

test('activity RPC reports running agents, jobs, and agent-scoped terminals without duplicates', async () => {
  let runningAgent
  const terminalService = {
    list(owner) {
      if (owner !== runningAgent) return []
      return [{
        sessionId: 'terminal-1',
        name: 'dev shell',
        type: 'local',
        status: { kind: 'running' },
      }]
    },
  }
  runningAgent = { id: 'agent-running', status: 'running', ctx: { get: (service) => service === 'terminals' ? terminalService : undefined } }
  const idleAgent = { id: 'agent-idle', status: 'idle', ctx: { get: () => undefined } }
  const sharedJob = {
    id: 'bash-1',
    kind: 'bash',
    label: 'pnpm test',
    ownerSession: 'agent-running',
    status: 'running',
  }

  const { handler } = createHost({
    services: {
      agents: { list: () => [runningAgent, idleAgent] },
      jobs: {
        list(caller) {
          if (caller === runningAgent) return [sharedJob]
          if (caller === idleAgent) return []
          return [sharedJob]
        },
      },

    },
  })

  const result = await handler('activity', {})

  assert.deepEqual(result, {
    ok: true,
    value: {
      hasActive: true,
      items: [
        { type: 'agent', id: 'agent-running', label: 'agent-running', status: 'running' },
        { type: 'job', id: 'bash-1', label: 'pnpm test', status: 'running', ownerSession: 'agent-running' },
        { type: 'terminal', id: 'terminal-1', label: 'dev shell', status: 'running', ownerSession: 'agent-running' },
      ],
    },
  })
})

test('activity tolerates an agent with an unavailable scoped terminal service', async () => {
  const malformedAgent = {
    id: 'agent-without-terminal-realm',
    status: 'running',
    ctx: { get: () => { throw new Error('terminal realm unavailable') } },
  }
  const { handler } = createHost({
    services: {
      agents: { list: () => [malformedAgent] },
      jobs: { list: () => [] },
    },
  })

  const activity = await handler('activity', {})
  assert.deepEqual(activity, {
    ok: true,
    value: {
      hasActive: true,
      items: [{ type: 'agent', id: malformedAgent.id, label: malformedAgent.id, status: 'running' }],
    },
  })
  const health = await handler('health', {})
  assert.equal(health.ok, true)
  assert.equal(health.value.activeAgents, 1)
})

test('idle restart schedules exit without requiring force', async () => {
  const { handler, scheduled } = createHost({
    services: {
      agents: { list: () => [{ id: 'agent-idle', status: 'idle' }] },
      jobs: { list: () => [] },
      terminals: { list: () => [] },
    },
  })

  const result = await handler('web', {})
  assert.equal(result.ok, true)
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].delay, 500)
})

test('restart is blocked by active work unless force is explicit', async () => {
  const runningAgent = { id: 'agent-running', status: 'running' }
  const { handler, scheduled } = createHost({
    services: {
      agents: { list: () => [runningAgent] },
      jobs: { list: () => [] },
      terminals: { list: () => [] },
    },
  })

  const blocked = await handler('web', {})
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error, 'active-work')
  assert.equal(blocked.value.items.length, 1)
  assert.equal(scheduled.length, 0)

  const forced = await handler('web', { force: true })
  assert.equal(forced.ok, true)
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].delay, 500)
})

test('update RPC checks DSH and plugin versions once and reuses the successful cache', async (t) => {
  const originalGet = https.get
  const requests = []
  // Keep the mock ahead of the installed version even after the test host is upgraded.
  const nextMajor = installedDshVersion.match(/^(\d+)\./)?.[1] ?? '0'
  const dshTags = { latest: '0.1.0-rc.7', next: '0.2.0-rc.1', alpha: `${BigInt(nextMajor) + 1n}.0.0-alpha.1` }
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      const isDsh = String(url).includes('%40deepseek-ai%2Fdsh')
      const tags = isDsh ? dshTags : { latest: '0.10.1', next: '0.11.0', alpha: '0.12.0-alpha.1' }
      // dist-tags 路由直接回 tag 表；packument 兜底把同一份数据放在 `dist-tags` 键下。
      response.emit('data', JSON.stringify(String(url).includes('/-/package/') ? tags : { 'dist-tags': tags }))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost()
  const first = await host.handler('check-update', {})
  const second = await host.handler('check-update', {})
  assert.equal(first.ok, true)
  assert.equal(first.value.dsh.current, installedDshVersion)
  assert.equal(first.value.dsh.latest, dshTags.alpha)
  assert.deepEqual(first.value.dsh.tags, dshTags)
  assert.equal(first.value.dsh.upToDate, false)
  assert.equal(first.value.plugin.current, pluginVersion)
  assert.equal(first.value.plugin.latest, '0.12.0-alpha.1')
  assert.deepEqual(first.value.plugin.tags, { latest: '0.10.1', next: '0.11.0', alpha: '0.12.0-alpha.1' })
  assert.equal(first.value.plugin.upToDate, true)
  assert.equal(first.value.cached, false)
  assert.equal(second.value.cached, true)
  assert.equal(requests.length, 2)

  if (installedDshVersion !== 'unknown') {
    dshTags.latest = dshTags.next = dshTags.alpha = installedDshVersion
    const sameVersion = await createHost().handler('check-update', {})
    assert.equal(sameVersion.ok, true)
    assert.equal(sameVersion.value.dsh.latest, installedDshVersion)
    assert.equal(sameVersion.value.dsh.upToDate, true)
  }
})

test('update RPC preserves the DSH result when the unpublished plugin package returns 404', async (t) => {
  const originalGet = https.get
  https.get = (url, options, callback) => {
    const response = new EventEmitter()
    response.statusCode = String(url).includes('%40deepseek-ai%2Fdsh') ? 200 : 404
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (response.statusCode === 200) {
        const tags = { latest: '0.1.0-rc.7', next: '0.1.0-rc.7' }
        response.emit('data', JSON.stringify(String(url).includes('/-/package/') ? tags : { 'dist-tags': tags }))
        response.emit('end')
      }
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost()
  const result = await host.handler('check-update', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.dsh.upToDate, true)
  assert.equal(result.value.plugin.status, 'unpublished')
  assert.equal(result.value.plugin.current, pluginVersion)
  assert.equal(result.value.plugin.latest, null)
})

test('check-update reads only the registry dist-tags routes and never downloads the packument', async (t) => {
  // 回归：2026-10-23 @deepseek-ai/dsh 的 packument 长到 267,842 B、越过当时的 256 KiB
  // 共享上限后，检查更新整条失败（版本卡显示「暂时无法检查最新版本」）。检查更新只需要
  // 三个 tag，数据源必须是 dist-tags 路由；一旦有人改回 packument，这个用例的 URL 断言就红。
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    const target = String(url)
    requests.push(target)
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (!target.includes('/-/package/')) {
        // 兜底路由一旦被请求，就回一个超过 4 MiB 兜底上限的正文——本用例必须完全不碰它。
        response.emit('data', 'x'.repeat(4 * 1024 * 1024 + 1))
        response.emit('end')
        return
      }
      const tags = target.includes('%40deepseek-ai%2Fdsh')
        ? { latest: '0.2.1-rc.2', next: '0.2.1-rc.3', alpha: '0.2.1-alpha.5' }
        : { latest: '9.9.9', next: '9.9.9' }
      response.emit('data', JSON.stringify(tags))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost()
  const result = await handler('check-update', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.dsh.status, 'available')
  assert.equal(result.value.dsh.latest, '0.2.1-rc.3', 'the highest of latest/next/alpha wins, as before')
  assert.deepEqual(requests.sort(), [
    'https://registry.npmjs.org/-/package/%40deepseek-ai%2Fdsh/dist-tags',
    'https://registry.npmjs.org/-/package/%40gehennawu%2Fdsh-service/dist-tags',
  ])
})

test('a failing dist-tags route falls back to the packument', async (t) => {
  // 两个互不相同的失败面：DSH 的路由回 404（镜像未实现该路由），插件的回执不是 JSON。
  // 兜底后两包都恢复可用；scoped 包缺失时 dist-tags 回 401、packument 回 404，
  // 因此「未发布」判定仍然走 packument 那条路（见上一个用例）。
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    const target = String(url)
    requests.push(target)
    const isDistTags = target.includes('/-/package/')
    const isDsh = target.includes('%40deepseek-ai%2Fdsh')
    const response = new EventEmitter()
    response.statusCode = isDistTags && isDsh ? 404 : 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (response.statusCode === 200) {
        const tags = { latest: '0.2.1-rc.2', next: '0.2.1-rc.2' }
        response.emit('data', isDistTags ? 'not json' : JSON.stringify({ 'dist-tags': tags }))
        response.emit('end')
      }
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost()
  const result = await handler('check-update', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.dsh.status, 'available')
  assert.equal(result.value.dsh.latest, '0.2.1-rc.2')
  assert.equal(result.value.plugin.status, 'available')
  assert.equal(result.value.plugin.latest, '0.2.1-rc.2')
  assert.equal(requests.filter((url) => url.includes('/-/package/')).length, 2)
  assert.deepEqual(requests.filter((url) => !url.includes('/-/package/')).sort(), [
    'https://registry.npmjs.org/%40deepseek-ai%2Fdsh',
    'https://registry.npmjs.org/%40gehennawu%2Fdsh-service',
  ])
})

test('registry transport failures fail fast without a packument retry', async (t) => {
  // 断网/超时换条路一样失败；再打一次 packument 只会把面板等待翻倍（10s → 20s）。
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => { request.emit('error', new Error('registry unreachable')) })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost()
  const result = await handler('check-update', {})
  assert.equal(result.ok, false)
  assert.equal(requests.length, 2, 'one request per package; transport failures must not double the wait')
})

test('the npm response size cap still bounds the dist-tags route at 256 KiB', async (t) => {
  // 上限是防上游超大正文吃内存的安全护栏：dist-tags 路由保留原 256 KiB；超限也不换路重试。
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', 'x'.repeat(300 * 1024))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost()
  const result = await handler('check-update', {})
  assert.equal(result.ok, false)
  assert.equal(requests.length, 2, 'an oversized response fails fast instead of retrying the fallback route')
})

test('the packument fallback accepts a DSH-sized body that the old 256 KiB bound rejected', async (t) => {
  // 兜底路由的独立上界必须高于 DSH 当前 packument 体积（2026-10-24 实测 267,842 B），
  // 否则「dist-tags 路由失败 → 退回 packument」对 DSH 是死代码；同时它也只是兜底，
  // 不该把 4 MiB 级正文常态化下载（主路仍是 67 B 的 dist-tags）。
  const originalGet = https.get
  const requests = []
  const dshPackument = JSON.stringify({
    'dist-tags': { latest: '0.2.1-rc.2', next: '0.2.1-rc.3', alpha: null },
    padding: 'x'.repeat(270 * 1024),
  })
  assert.ok(Buffer.byteLength(dshPackument) > 256 * 1024, 'the body must exceed the old shared cap')
  assert.ok(Buffer.byteLength(dshPackument) < 4 * 1024 * 1024, 'and stay under the dedicated fallback cap')
  https.get = (url, options, callback) => {
    const target = String(url)
    requests.push(target)
    const isDistTags = target.includes('/-/package/')
    const response = new EventEmitter()
    response.statusCode = isDistTags ? 404 : 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (response.statusCode === 200) {
        response.emit('data', target.includes('%40deepseek-ai%2Fdsh') ? dshPackument : JSON.stringify({ 'dist-tags': { latest: '9.9.9' } }))
        response.emit('end')
      }
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost()
  const result = await handler('check-update', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.dsh.latest, '0.2.1-rc.3')
  assert.equal(result.value.plugin.latest, '9.9.9')
  assert.equal(requests.filter((url) => url.includes('/-/package/')).length, 2)
  assert.equal(requests.filter((url) => !url.includes('/-/package/')).length, 2)
})

test('the packument fallback keeps its own 4 MiB hard bound', async (t) => {
  // 提高上界不等于取消上界：兜底路由同样是硬边界，超限快速失败且不再换路。
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    const target = String(url)
    requests.push(target)
    const isDistTags = target.includes('/-/package/')
    const response = new EventEmitter()
    response.statusCode = isDistTags ? 404 : 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (response.statusCode === 200) {
        response.emit('data', 'x'.repeat(4 * 1024 * 1024 + 1))
        response.emit('end')
      }
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost()
  const result = await handler('check-update', {})
  assert.equal(result.ok, false)
  assert.equal(requests.length, 4, 'two dist-tags + two packument requests; no further retry after exceeding the bound')
})

test('version and restart responses expose one stable process instance id', async () => {
  const { handler } = createHost()

  const first = await handler('version', {})
  const second = await handler('version', {})
  const restart = await handler('web', {})

  assert.equal(first.ok, true)
  assert.equal(typeof first.value.instanceId, 'string')
  assert.notEqual(first.value.instanceId, '')
  assert.equal(second.value.instanceId, first.value.instanceId)
  assert.equal(restart.value.instanceId, first.value.instanceId)
})

test('version reports the on-disk installed version next to the running one', async (t) => {
  // 升级落地后磁盘是新版、内存里的 pluginVersion 仍是旧版：这一对事实就是「已装好待重启」的判据。
  const home = await makeHome(t, 'dsh-service-version-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '9.9.9' })
  const { handler } = createHost({ env: { DSH_HOME: home } })
  const result = await handler('version', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.pluginVersion, pluginVersion)
  assert.equal(result.value.installedVersion, '9.9.9')

  // 没有可用 profile（或读不到已安装清单）时返回 null：客户端按旧宿主降级，不误判成待重启。
  const empty = await makeHome(t, 'dsh-service-version-none-')
  const bare = createHost({ env: { DSH_HOME: empty } })
  assert.equal((await bare.handler('version', {})).value.installedVersion, null)
})

test('check-update judges the plugin against the installed version, not the running one', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t, 'dsh-service-update-installed-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '9.9.9' })
  const { handler } = createHost({ env: { DSH_HOME: home } })
  const result = await handler('check-update', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.plugin.current, pluginVersion)
  assert.equal(result.value.plugin.installed, '9.9.9')
  assert.equal(result.value.plugin.upToDate, true, 'disk already at latest must not report an update')
})

test('a successful upgrade invalidates the cached update check', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t, 'dsh-service-upgrade-cache-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion })
  const { service: subprocess } = upgradeSubprocess({ dshHome: home })
  const { handler } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const before = await handler('check-update', {})
  assert.equal(before.value.cached, false)
  assert.equal(before.value.plugin.installed, pluginVersion)

  const upgraded = await handler('upgrade', {})
  assert.equal(upgraded.ok, true)
  assert.equal(upgraded.value.installed, '9.9.9')

  const after = await handler('check-update', {})
  assert.equal(after.value.cached, false, 'upgrade must invalidate the cached update check')
  assert.equal(after.value.plugin.installed, '9.9.9')
  assert.equal(after.value.plugin.upToDate, true)
})

// GitHub releases API 替身：只接受**宿主常量拼出的** URL，把实际请求记进 requests 供用例
// 断言「零输入拼接」（版本段必须来自宿主，不能来自浏览器），其余按 respond 决定正文/状态。
function mockReleaseApi(t, { status = 200, body = {}, respond } = {}) {
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = typeof respond === 'function' ? respond(String(url)) : status
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (response.statusCode === 200) {
        response.emit('data', JSON.stringify(body))
        response.emit('end')
      }
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  return requests
}

test('release-notes fetches the release body from a host-built GitHub URL and strips HTML', async (t) => {
  const home = await makeHome(t, 'dsh-service-notes-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '9.9.9' })
  const requests = mockReleaseApi(t, {
    body: {
      tag_name: 'v9.9.9',
      name: 'v9.9.9',
      body: '<h3 id="cn">新增功能</h3>\n\n- 修复了一个问题\n\n<h3 id="en">Added</h3>\n\n- Fixed a thing\n',
      published_at: '2026-09-21T07:28:11Z',
      prerelease: false,
      html_url: 'https://github.com/gehennawu/dsh-service/releases/tag/v9.9.9',
    },
  })
  const { handler } = createHost({ env: { DSH_HOME: home } })
  const result = await handler('release-notes', { kind: 'plugin' })
  assert.equal(result.ok, true)
  // 版本一律宿主侧解析（优先磁盘已装版本，与 check-update 的 upToDate 同基准）。
  assert.equal(result.value.version, '9.9.9')
  assert.equal(result.value.tag, 'v9.9.9')
  // 上游 DSH 仓正文用 `<h3 id=…>` 作小节锚点：客户端 markdown 拒原始 HTML，不剔除会显示成字面标签。
  assert.doesNotMatch(result.value.notes, /<h3/)
  assert.match(result.value.notes, /新增功能/)
  assert.match(result.value.notes, /- 修复了一个问题/)
  assert.equal(result.value.truncated, false)
  assert.equal(result.value.publishedAt, '2026-09-21T07:28:11Z')
  assert.equal(result.value.prerelease, false)
  // 唯一出网地址 = 宿主常量拼出的固定 API 路径；载荷只有 kind，浏览器不参与任何 URL 片段。
  assert.deepEqual(requests, ['https://api.github.com/repos/gehennawu/dsh-service/releases/tags/v9.9.9'])
})

test('release-history filters tags by repository, strips HTML and caches the list', async (t) => {
  const requests = mockReleaseApi(t, { body: [
    { tag_name: 'dsh-v0.3.0-rc.4', body: '<b>changes</b>' },
    { tag_name: 'v2.0.0' }, { tag_name: 'dsh-vbad' }, { tag_name: 'dsh-v1.0.0', draft: true },
  ] })
  const { handler } = createHost()
  assert.equal((await handler('release-history', { kind: 'other' })).error, 'unknown-kind')
  const result = await handler('release-history', { kind: 'dsh' })
  assert.deepEqual(result.value.map(v => [v.version, v.notes]), [['0.3.0-rc.4', 'changes']])
  await handler('release-history', { kind: 'dsh' })
  assert.equal(requests.length, 1)
  assert.match(requests[0], /DeepSeek-Harness\/releases\?per_page=8$/)
})

test('release-notes maps the DSH kind to the dsh-v tag and caches the successful body', async (t) => {
  const requests = mockReleaseApi(t, {
    body: { tag_name: `dsh-v${installedDshVersion}`, name: 'x', body: 'note body', prerelease: true },
  })
  const { handler } = createHost()
  const first = await handler('release-notes', { kind: 'dsh' })
  assert.equal(first.ok, true)
  assert.equal(first.value.version, installedDshVersion)
  assert.match(requests[0], new RegExp(`/repos/deepseek-ai/DeepSeek-Harness/releases/tags/dsh-v${installedDshVersion.replace(/[.+]/g, '\\$&')}$`))
  const second = await handler('release-notes', { kind: 'dsh' })
  assert.equal(second.value.cached, true)
  assert.equal(second.value.notes, 'note body')
  assert.equal(requests.length, 1, 'a published release body is immutable — the second read must hit the cache')
})

test('release-notes only accepts the closed kind set and reports an unpublished tag distinctly', async (t) => {
  const requests = mockReleaseApi(t, { respond: (url) => (url.includes('/tags/v9.9.9') ? 404 : 200) })
  const home = await makeHome(t, 'dsh-service-notes-404-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '9.9.9' })
  const { handler } = createHost({ env: { DSH_HOME: home } })

  // 闭集校验：浏览器送来的 kind 只有两个合法取值——URL、版本、仓库名都不接受输入拼接。
  const bad = await handler('release-notes', { kind: 'https://evil.example/x' })
  assert.equal(bad.ok, false)
  assert.equal(bad.error, 'unknown-kind')
  assert.equal((await handler('release-notes', {})).error, 'unknown-kind')
  assert.equal(requests.length, 0, 'a rejected kind must never leave the host')

  const missing = await handler('release-notes', { kind: 'plugin' })
  assert.equal(missing.ok, false)
  assert.equal(missing.error, 'release-not-found')
  assert.equal(requests.length, 1)
})

test('revoking during an in-flight query clears state and allows a fresh authorized request', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-revoke-inflight-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' } }))
  const values = new Map([['OPENCODE_GO_API_KEY', 'shared-key']])
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ 'opencode-go': { baseURL: 'https://opencode.ai/zen/go/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY' } }),
      credentials: {
        resolve: async name => ({ value: values.get(name) }),
        describe: async name => ({ configured: values.has(name), writable: true }),
        set: async () => {}, unset: async () => {},
      },
    },
  })
  const original = https.get
  t.after(() => { https.get = original })
  const releases = []
  let calls = 0
  https.get = (_url, _options, callback) => {
    calls += 1
    const request = new EventEmitter()
    request.destroy = () => {}
    request.on = EventEmitter.prototype.on
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const deliver = () => {
      callback(response)
      response.emit('data', JSON.stringify(OPENCODE_FIXTURE))
      response.emit('end')
    }
    if (calls === 1) releases.push(deliver)
    else process.nextTick(deliver)
    return request
  }
  assert.equal(await grantQuota(host, 'opencode-go'), true)
  await host.handler('quota', {})
  await waitFor(() => calls >= 1, 'first in-flight request')
  assert.deepEqual(await host.handler('quota-grant-revoke', { provider: 'opencode-go' }), { ok: true })
  await settleQuotaHostWork()
  const revoked = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(revoked.status, 'authorization-required')
  assert.equal(revoked.windows, undefined)
  assert.equal(revoked.errorCode, undefined)
  assert.equal((await host.handler('quota-refresh', { provider: 'opencode-go' })).error, 'grant-required')
  assert.equal(await grantQuota(host, 'opencode-go'), true)
  await host.handler('quota', {})
  await waitFor(() => calls >= 2, 'fresh request after re-authorization')
  await settleQuotaHostWork()
  releases[0]()
  await settleQuotaHostWork()
  const fresh = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(fresh.status, 'ok')
  assert.equal(fresh.windows.length, 3)
  assert.equal(calls, 2)
})

test('release-notes does not cache a missing release, so it appears as soon as it is published', async (t) => {
  // 上游是先发 npm 再补 release（DSH 实测最长间隔 95 分钟）：这段窗口里 check-update 已经
  // 报「有新版本」而正文必然 404。404 是「随时可能变好」的结果，不能进负缓存——否则用户
  // 刚看到待定态、release 随即上线，他还要再等一个 TTL 才读得到正文。
  const home = await makeHome(t, 'dsh-service-notes-nocache-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '9.9.9' })
  let published = false
  const requests = mockReleaseApi(t, {
    respond: () => (published ? 200 : 404),
    body: { tag_name: 'v9.9.9', name: 'v9.9.9', body: '补上的说明' },
  })
  const { handler } = createHost({ env: { DSH_HOME: home } })

  const first = await handler('release-notes', { kind: 'plugin' })
  assert.equal(first.ok, false)
  assert.equal(first.error, 'release-not-found')
  assert.equal(requests.length, 1)

  // release 上线后立刻重试即可拿到正文：中间不该有 60s 负缓存挡着。
  published = true
  const second = await handler('release-notes', { kind: 'plugin' })
  assert.equal(second.ok, true)
  assert.equal(second.value.notes, '补上的说明')
  assert.equal(requests.length, 2, 'a 404 must not be cached — the retry has to reach GitHub')
  assert.notEqual(second.value.cached, true)
})

test('release-notes-latest resolves the available new version on the host side and reuses the check-update cache', async (t) => {
  // 「有新版本」时点状态文本读的是**可升级到的那一版**的正文。版本号一律宿主侧解析：
  // 先用 check-update 的 10 分钟缓存里的 latest，缓存冷时直接读 npm dist-tags。
  // 浏览器只送闭集 kind——不放宽到版本串，安全教义的「零输入拼接」在这条路上同样成立。
  const home = await makeHome(t, 'dsh-service-notes-latest-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '1.9.5' })
  const npmRequests = []
  const releaseRequests = []
  const originalGet = https.get
  https.get = (url, options, callback) => {
    const target = String(url)
    const isNpm = target.startsWith('https://registry.npmjs.org/')
    const response = new EventEmitter()
    // statusCode 必须在 callback 之前定好：宿主在回调里就读它判 2xx。
    response.statusCode = 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (isNpm) {
        npmRequests.push(target)
        const tags = { latest: '1.9.9', next: '1.9.9' }
        response.emit('data', JSON.stringify(target.includes('/-/package/') ? tags : { 'dist-tags': tags }))
        response.emit('end')
        return
      }
      releaseRequests.push(target)
      response.emit('data', JSON.stringify({ tag_name: 'v1.9.9', name: 'v1.9.9', body: '新版正文', published_at: '2026-09-22T01:52:00Z', prerelease: false }))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost({ env: { DSH_HOME: home } })

  // 先走一次 check-update 把缓存种上（模拟用户看到「有新版本」的那一刻）。
  const update = await handler('check-update', {})
  assert.equal(update.value.plugin.latest, '1.9.9')
  const beforeNpm = npmRequests.length

  const result = await handler('release-notes-latest', { kind: 'plugin' })
  assert.equal(result.ok, true)
  assert.equal(result.value.version, '1.9.9', 'the body belongs to the version the user can upgrade to')
  assert.equal(result.value.notes, '新版正文')
  assert.deepEqual(releaseRequests, ['https://api.github.com/repos/gehennawu/dsh-service/releases/tags/v1.9.9'])
  assert.equal(npmRequests.length, beforeNpm, 'the check-update cache supplies latest — no extra registry round trip')

  // 同版本重复点开走缓存；当前版入口的正文各占一槽，不会互相驱逐。
  const again = await handler('release-notes-latest', { kind: 'plugin' })
  assert.equal(again.value.cached, true)
  assert.equal(releaseRequests.length, 1)
  const current = await handler('release-notes', { kind: 'plugin' })
  assert.equal(current.value.version, '1.9.5', 'the current-version entry still reads the installed version')
  assert.equal(releaseRequests.length, 2, 'the two version faces keep separate cache slots')
})

test('release-notes-latest falls back to the current version when npm reports nothing newer', async (t) => {
  // 客户端状态可能已过期（check-update 缓存来自上一次），或 registry 抖动取不到 latest：
  // 这时不该弹空错——回落读当前版本正文，点开仍有内容，且不出网拼任何浏览器输入。
  const home = await makeHome(t, 'dsh-service-notes-latest-fallback-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '1.9.5' })
  const releaseRequests = mockReleaseApi(t, {
    body: { tag_name: 'v1.9.5', name: 'v1.9.5', body: '当前版正文' },
  })
  const originalGet = https.get
  https.get = (url, options, callback) => {
    if (String(url).startsWith('https://registry.npmjs.org/')) {
      // registry 抖动：不抛异常，走「拿不到 latest」的分支。
      throw new Error('registry unreachable')
    }
    return originalGet.call(https, url, options, callback)
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost({ env: { DSH_HOME: home } })
  const result = await handler('release-notes-latest', { kind: 'plugin' })
  assert.equal(result.ok, true)
  assert.equal(result.value.version, '1.9.5')
  assert.equal(result.value.notes, '当前版正文')
  assert.deepEqual(releaseRequests, ['https://api.github.com/repos/gehennawu/dsh-service/releases/tags/v1.9.5'])
})

test('release-notes-latest only accepts the closed kind set and never leaves the host for it', async (t) => {
  const requests = mockReleaseApi(t, { body: { tag_name: 'x', body: 'x' } })
  const { handler } = createHost()
  for (const bad of [{ kind: 'https://evil.example/x' }, { kind: 'plugin@1.2.3' }, {}]) {
    const result = await handler('release-notes-latest', bad)
    assert.equal(result.ok, false)
    assert.equal(result.error, 'unknown-kind')
  }
  assert.equal(requests.length, 0, 'a rejected kind must never leave the host')
})

test('optional commands service registers a guarded /restart command and cleans it up', async () => {
  const host = createHost({ commands: true })
  assert.equal(host.registeredCommands.length, 1)
  const command = host.registeredCommands[0]
  assert.equal(command.name, 'restart')
  assert.match(command.description, /restart/i)
  const success = await command.handler({ rawInput: '   ' })
  assert.deepEqual(success, { kind: 'success', text: 'Restart scheduled. The DSH Web process will exit in 0.5 seconds.' })
  assert.deepEqual(host.scheduled.map((entry) => entry.delay), [500])
  const invalid = await command.handler({ rawInput: ' now' })
  assert.deepEqual(invalid, { kind: 'error', text: '/restart does not accept arguments.' })
  const activeHost = createHost({ commands: true, services: { agents: { list: () => [{ id: 'agent-1', status: 'running' }] } } })
  const blocked = await activeHost.registeredCommands[0].handler({ rawInput: '' })
  assert.deepEqual(blocked, { kind: 'error', text: 'Restart refused: 1 active item(s) detected. Use the Service Control restart tab to review them.' })
  assert.deepEqual(activeHost.scheduled, [])
  host.dispose()
  activeHost.dispose()
})

test('host plugin keeps the dsh-service public identity', () => {
  assert.equal(name, 'dsh-service')
})

// ---- 一键升级（profile 中继 + 白名单收口）----

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)))

// 被测临时环境的 profile 脚手架：写入 manifest、可选 pnpm-workspace.yaml 与已安装副本
// （真实目录或指向本仓库的 symlink，后者用于「当前加载副本」匹配测试）。
async function scaffoldProfile(dshHome, { name = 'web', spec = '0.13.0', workspace = true, installedVersion, linkToRepo = false }) {
  const dir = join(dshHome, 'profiles', name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: `dsh-profile-${name}`, private: true, dependencies: { '@gehennawu/dsh-service': spec } }))
  if (workspace) await writeFile(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
  if (linkToRepo) {
    await mkdir(join(dir, 'node_modules', '@gehennawu'), { recursive: true })
    await symlink(repoRoot, join(dir, 'node_modules', '@gehennawu', 'dsh-service'), 'dir')
  } else if (installedVersion !== undefined) {
    const pkgDir = join(dir, 'node_modules', '@gehennawu', 'dsh-service')
    await mkdir(pkgDir, { recursive: true })
    await writeFile(join(pkgDir, 'package.json'), JSON.stringify({ name: '@gehennawu/dsh-service', version: installedVersion }))
  }
  return dir
}

// 模拟 subprocess：记录 argv，可选按 logical argv 命中一次性失败行为（pnpm 各特征），
// 成功且 simulateInstall 时把目标版本写进 profile 的 node_modules（模拟 registry 安装落盘）。
function upgradeSubprocess({ dshHome, simulateInstall = true, executables = { dsh: '/usr/bin/dsh' }, behaviors = [] }) {
  const spawned = []
  const resolved = []
  const service = {
    resolveExecutable: async (command) => {
      resolved.push(command)
      const found = executables[command]
      if (found === undefined) throw new Error(`not found: ${command}`)
      return found
    },
    spawn(spec) {
      spawned.push(spec)
      const win32Routed = /[/\\]cmd(\.exe)?$/i.test(spec.argv[0]) && spec.argv[1] === '/d'
      const logical = win32Routed ? spec.argv.slice(5) : spec.argv.slice(1)
      const behavior = behaviors.find((entry) => !entry.used && entry.match(logical))
      if (behavior !== undefined) behavior.used = true
      const exitCode = behavior === undefined ? 0 : behavior.exitCode
      const signal = exitCode === -1 ? 'SIGKILL' : null
      const stderr = behavior === undefined ? '' : (behavior.stderr || '')
      const stdout = behavior === undefined ? '' : (behavior.stdout || '')
      if (simulateInstall && exitCode === 0 && signal === null && logical.includes('add')) {
        const profileName = logical[logical.indexOf('--profile') + 1]
        const target = logical[logical.length - 1]
        const version = target.slice(target.lastIndexOf('@') + 1)
        const installed = join(dshHome, 'profiles', profileName, 'node_modules', '@gehennawu', 'dsh-service', 'package.json')
        mkdirSync(dirname(installed), { recursive: true })
        writeFileSync(installed, JSON.stringify({ name: '@gehennawu/dsh-service', version }))
      }
      return {
        collected: {
          stdout: { readFrom: () => ({ text: stdout }) },
          stderr: { readFrom: () => ({ text: stderr }) },
        },
        done: Promise.resolve({ exitCode, signal }),
      }
    },
  }
  return { spawned, resolved, service }
}

function mockPluginRegistry(t, latest = '9.9.9') {
  const originalGet = https.get
  https.get = (url, options, callback) => {
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      const tags = { latest, next: latest }
      response.emit('data', JSON.stringify(String(url).includes('/-/package/') ? tags : { 'dist-tags': tags }))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
}

test('upgrade deadline terminates the managed range and retains the restart lock through exit', async t => {
  mockPluginRegistry(t)
  const home = await makeHome(t)
  await scaffoldProfile(home, { installedVersion: pluginVersion })
  const started = Promise.withResolvers()
  const done = Promise.withResolvers()
  const exited = Promise.withResolvers()
  let terminated = false
  let deadline
  const subprocess = {
    resolveExecutable: async () => '/usr/bin/dsh',
    spawn() {
      started.resolve()
      return {
        done: done.promise,
        terminate() { terminated = true; done.resolve({ signal: 'SIGTERM' }) },
        waitForExit: () => exited.promise,
      }
    },
  }
  const timer = { timeout(fn, delay) { if (delay === 900_000) deadline = fn; return () => {} } }
  const { handler } = createHost({ env: { DSH_HOME: home }, services: { subprocess, 'std:timer': timer } })
  const pending = handler('upgrade', {})
  await started.promise
  assert.equal(typeof deadline, 'function')
  deadline()
  assert.equal(terminated, true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await handler('web', { force: true })).error, 'active-work')
  exited.resolve(true)
  assert.match((await pending).error, /upgrade-timeout/)
  assert.equal((await handler('web', {})).ok, true)
})

test('upgrade shares one install, blocks forced restart and defers exit if work starts during installation', async t => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { installedVersion: pluginVersion })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const agents = { list: () => spawned.length ? [{ id: 'new-work', status: 'running' }] : [] }
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess, agents } })
  const [first, second, restart] = await Promise.all([handler('upgrade', {}), handler('upgrade', {}), handler('web', { force: true })])
  assert.equal(spawned.length, 1)
  assert.equal(first.ok, true)
  assert.deepEqual(first, second)
  assert.equal(first.value.requiresManualRestart, true)
  assert.equal(restart.error, 'active-work')
  assert.equal(scheduled.length, 0)
})

test('upgrade never replaces a newer on-disk installation or repeats an installed update', async t => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { installedVersion: '10.0.0' })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  assert.equal((await handler('upgrade', {})).error, 'no-newer-version')
  await scaffoldProfile(home, { installedVersion: '9.9.9' })
  assert.equal((await handler('upgrade', {})).error, 'no-newer-version')
  assert.equal(spawned.length, 0)
  assert.equal(scheduled.length, 0)
})

test('restart and upgrade wait for maintenance writes even with force, then release after a rejected request', async t => {
  const home = await makeHome(t)
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home } })
  for (const endpoint of ['backup-delete', 'backup-restore-commit', 'sessions-delete', 'cleanup-commit']) {
    const [write, restart, upgrade] = await Promise.all([
      handler(endpoint, { id: 'missing', planId: 'missing' }), handler('web', { force: true }), handler('upgrade', {}),
    ])
    assert.equal(write.ok, false, endpoint)
    assert.equal(restart.error, 'active-work', endpoint)
    assert.equal(upgrade.error, 'active-work', endpoint)
  }
  // 清理扫描自带后台计时器，仅统计 500ms 的进程退出调度。
  const exits = () => scheduled.filter(item => item.delay === 500).length
  assert.equal(exits(), 0)
  assert.equal((await handler('web', {})).ok, true)
  assert.equal(exits(), 1)
})

test('upgrade refuses while active work exists', async (t) => {
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler, scheduled } = createHost({
    env: { DSH_HOME: home },
    services: { subprocess, agents: { list: () => [{ id: 'agent-a', status: 'running' }] }, jobs: { list: () => [] } },
  })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, 'active-work')
  assert.equal(spawned.length, 0)
  assert.equal(scheduled.length, 0)
})

test('upgrade refuses link: and file: installs and reports missing profiles', async (t) => {
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: 'link:/workspace/projects/dsh-service' })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const linkHost = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const link = await linkHost.handler('upgrade', {})
  assert.equal(link.ok, false)
  assert.equal(link.error, 'link-install')
  assert.equal(spawned.length, 0)

  const fileHome = await makeHome(t, 'dsh-service-upgrade-file-')
  await scaffoldProfile(fileHome, { spec: 'file:/workspace/junk/dsh-service' })
  const { service: subprocess2 } = upgradeSubprocess({ dshHome: fileHome })
  const fileHost = createHost({ env: { DSH_HOME: fileHome }, services: { subprocess: subprocess2 } })
  const file = await fileHost.handler('upgrade', {})
  assert.equal(file.ok, false)
  assert.equal(file.error, 'file-install')

  const emptyHome = await makeHome(t, 'dsh-service-upgrade-empty-')
  await mkdir(join(emptyHome, 'profiles'), { recursive: true })
  const { service: subprocess3 } = upgradeSubprocess({ dshHome: emptyHome })
  const missingHost = createHost({ env: { DSH_HOME: emptyHome }, services: { subprocess: subprocess3 } })
  const missing = await missingHost.handler('upgrade', {})
  assert.equal(missing.ok, false)
  assert.equal(missing.error, 'no-profile-found')
})

test('upgrade refuses to downgrade when latest is not newer than the loaded version', async (t) => {
  mockPluginRegistry(t, '0.1.0')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, 'no-newer-version')
  assert.equal(spawned.length, 0)
  assert.equal(scheduled.length, 0)
})

test('upgrade runs dsh plugin add against the discovered workspace profile and restarts', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const { service: subprocess, spawned, resolved } = upgradeSubprocess({ dshHome: home })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, true)
  assert.deepEqual(resolved, ['dsh'])
  assert.equal(spawned.length, 1)
  assert.deepEqual(spawned[0].argv, ['/usr/bin/dsh', 'plugin', '--profile', 'web', 'add', '-w', '@gehennawu/dsh-service@9.9.9'])
  assert.equal(spawned[0].cwd, '/')
  assert.deepEqual(result.value, { result: 'upgraded', profile: 'web', previous: pluginVersion, installed: '9.9.9' })
  assert.deepEqual(scheduled.map((entry) => entry.delay), [500])
})

test('upgrade omits -w when the profile is not a pnpm workspace', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { name: 'tui', spec: '^0.13.0', installedVersion: pluginVersion, workspace: false })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, true)
  assert.deepEqual(spawned[0].argv, ['/usr/bin/dsh', 'plugin', '--profile', 'tui', 'add', '@gehennawu/dsh-service@9.9.9'])
})

test('upgrade fails as ambiguous when several profiles install the plugin and none matches', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { name: 'tui', spec: '^0.13.0', installedVersion: '0.13.0', workspace: false })
  await scaffoldProfile(home, { name: 'web', spec: '^0.13.0', installedVersion: '0.13.0', workspace: true })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, 'ambiguous-profile')
  assert.equal(spawned.length, 0)
})

test('upgrade selects the multi-profile winner by matching the loaded plugin copy', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { name: 'tui', spec: '^0.13.0', installedVersion: '0.13.0', workspace: false })
  await scaffoldProfile(home, { name: 'web', spec: '^0.13.0', workspace: true, linkToRepo: true })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, simulateInstall: false })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  // 选中 web（当前加载副本指向本仓库）而非报 ambiguous；web 版本与运行副本一致 → 视为陈旧，不重启。
  assert.equal(result.ok, false)
  assert.equal(result.error, 'upgrade-stale')
  assert.deepEqual(spawned[0].argv, ['/usr/bin/dsh', 'plugin', '--profile', 'web', 'add', '-w', '@gehennawu/dsh-service@9.9.9'])
  assert.equal(scheduled.length, 0)
})

test('upgrade does not restart when pnpm exits 0 but the installed version did not change', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, simulateInstall: false })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, 'upgrade-stale')
  assert.equal(spawned.length, 1)
  assert.equal(scheduled.length, 0)
})

test('upgrade fails when the installed version cannot be read after pnpm succeeds', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', workspace: true })
  const { service: subprocess } = upgradeSubprocess({ dshHome: home, simulateInstall: false })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, 'installed-version-unreadable')
  assert.equal(scheduled.length, 0)
})

test('upgrade rebuilds a stale pnpm-major modules dir and retries the add once', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const behaviors = [
    { match: (l) => l.includes('add') && !l.includes('install'), exitCode: 7, stderr: 'ERR_PNPM_PUBLIC_HOIST_PATTERN_DIFF: public-hoist-pattern[] differs' },
  ]
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, behaviors })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, true)
  assert.equal(spawned.length, 3)
  assert.deepEqual(spawned.map((spec) => spec.argv.slice(1)), [
    ['plugin', '--profile', 'web', 'add', '-w', '@gehennawu/dsh-service@9.9.9'],
    ['plugin', '--profile', 'web', 'install', '--no-frozen-lockfile'],
    ['plugin', '--profile', 'web', 'add', '-w', '@gehennawu/dsh-service@9.9.9'],
  ])
  assert.ok(scheduled.length >= 1, 'restart is scheduled after the recovered upgrade')
})

test('upgrade retries once with minimumReleaseAge=0 after pnpm blocks a too-young release', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const behaviors = [
    { match: (l) => l.includes('add') && !l.includes('minimumReleaseAge'), exitCode: 1, stderr: 'ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION\nVerification failed during install:' },
  ]
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, behaviors })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, true)
  assert.equal(spawned.length, 2)
  assert.deepEqual(spawned[1].argv.slice(1), ['plugin', '--profile', 'web', 'add', '--config.minimumReleaseAge=0', '-w', '@gehennawu/dsh-service@9.9.9'])
  assert.ok(scheduled.length >= 1)
})

test('upgrade retries a transient network failure once with the original command', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const behaviors = [
    { match: (l) => l.includes('add'), exitCode: 1, stderr: 'FetchError: request to https://registry failed, reason: socket hang up' },
  ]
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, behaviors })
  const { handler } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, true)
  assert.equal(spawned.length, 2)
  assert.deepEqual(spawned[1].argv, spawned[0].argv)
})

test('upgrade surfaces a residual unknown pnpm failure without restarting', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const behaviors = [
    { match: (l) => l.includes('add'), exitCode: 5, stderr: 'mystery boom' },
  ]
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, behaviors })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.match(result.error, /^dsh-failed: mystery boom/)
  assert.equal(spawned.length, 1)
  assert.equal(scheduled.length, 0)
})

test('upgrade reports when pnpm is missing on PATH', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const behaviors = [
    { match: (l) => l.includes('add'), exitCode: 127, stderr: 'dsh: pnpm not found on PATH — install pnpm to manage profile plugins' },
  ]
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, behaviors })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, 'pnpm-missing')
  assert.equal(spawned.length, 1)
  assert.equal(scheduled.length, 0)
})

test('upgrade wraps a resolved dsh.cmd through cmd.exe on Windows with a valid cwd', async (t) => {
  const originalPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  t.after(() => Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true }))
  const originalSystemRoot = process.env.SystemRoot
  process.env.SystemRoot = 'C:\\FakeWindows'
  t.after(() => {
    if (originalSystemRoot === undefined) delete process.env.SystemRoot
    else process.env.SystemRoot = originalSystemRoot
  })

  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const { service: subprocess, spawned, resolved } = upgradeSubprocess({
    dshHome: home,
    executables: { dsh: 'C:\\Program Files\\nodejs\\dsh.CMD', 'cmd.exe': 'C:\\Windows\\System32\\cmd.exe' },
  })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })

  const result = await handler('upgrade', {})

  assert.equal(result.ok, true)
  assert.deepEqual(resolved, ['dsh', 'cmd.exe'])
  assert.equal(spawned.length, 1)
  assert.deepEqual(spawned[0].argv, ['C:\\Windows\\System32\\cmd.exe', '/d', '/s', '/c', 'C:\\Program Files\\nodejs\\dsh.CMD', 'plugin', '--profile', 'web', 'add', '-w', '@gehennawu/dsh-service@9.9.9'])
  assert.equal(spawned[0].cwd, 'C:\\FakeWindows')
  assert.ok(scheduled.length >= 1, 'restart is scheduled after a successful upgrade')
})

// ---- 运行环境探测（v0.16）----

test('runtime env classifies supervisors, manual terminals, and unknown contexts from passive signals', () => {
  // 全原语注入，不碰真实 env/fs/TTY：任何环境跑结果都一致。
  const base = { env: {}, platform: 'linux', stdinIsTTY: false, stdoutIsTTY: false, dockerEnvExists: false, cgroupText: '' }
  assert.deepEqual(detectRuntimeEnv({ ...base, env: { pm_id: '0' } }), { platform: 'linux', supervisorKind: 'pm2', manualStartLikely: false })
  assert.equal(detectRuntimeEnv({ ...base, env: { INVOCATION_ID: 'x' } }).supervisorKind, 'systemd')
  assert.equal(detectRuntimeEnv({ ...base, env: { NOTIFY_SOCKET: '/run/systemd/notify' } }).supervisorKind, 'systemd')
  assert.equal(detectRuntimeEnv({ ...base, env: { SUPERVISOR_ENABLED: '1' } }).supervisorKind, 'supervisord')
  assert.equal(detectRuntimeEnv({ ...base, env: { KUBERNETES_SERVICE_HOST: '10.96.0.1' } }).supervisorKind, 'kubernetes')
  assert.equal(detectRuntimeEnv({ ...base, dockerEnvExists: true }).supervisorKind, 'docker')
  assert.equal(detectRuntimeEnv({ ...base, cgroupText: '12:pids:/docker/abc123' }).supervisorKind, 'docker')
  assert.equal(detectRuntimeEnv({ ...base, cgroupText: '9:cpuset:/kubepods/burstable/podxyz' }).supervisorKind, 'container')

  // 双 TTY 且无正向信号 → 疑似终端手动启动；缺任一 TTY（输出重定向、服务包装器）回落 unknown。
  const manual = detectRuntimeEnv({ ...base, stdinIsTTY: true, stdoutIsTTY: true })
  assert.deepEqual(manual, { platform: 'linux', supervisorKind: null, manualStartLikely: true })
  assert.equal(detectRuntimeEnv({ ...base, stdinIsTTY: true, stdoutIsTTY: false }).manualStartLikely, false)
  assert.equal(detectRuntimeEnv({ ...base, stdinIsTTY: false, stdoutIsTTY: true }).manualStartLikely, false)

  // 正向信号优先于 TTY：docker run -it 开发场景不因交互终端误报手动启动。
  assert.equal(detectRuntimeEnv({ ...base, dockerEnvExists: true, stdinIsTTY: true, stdoutIsTTY: true }).manualStartLikely, false)

  // win32 原生进程不做 /.dockerenv 与 /proc 探测，双 TTY 判定不受影响。
  const win32 = { ...base, platform: 'win32', dockerEnvExists: true, cgroupText: 'docker' }
  assert.equal(detectRuntimeEnv(win32).supervisorKind, null)
  assert.equal(detectRuntimeEnv({ ...win32, stdinIsTTY: true, stdoutIsTTY: true }).manualStartLikely, true)

  // DSH_SERVICE_RUNTIME_ENV 显式声明压过一切探测；无法识别的取值被忽略。
  assert.deepEqual(detectRuntimeEnv({ ...base, env: { DSH_SERVICE_RUNTIME_ENV: 'manual' } }), { platform: 'linux', supervisorKind: null, manualStartLikely: true })
  assert.deepEqual(detectRuntimeEnv({ ...base, env: { DSH_SERVICE_RUNTIME_ENV: 'managed' } }), { platform: 'linux', supervisorKind: 'declared', manualStartLikely: false })
  assert.equal(detectRuntimeEnv({ ...base, env: { DSH_SERVICE_RUNTIME_ENV: 'yes', pm_id: '1' } }).supervisorKind, 'pm2')

  // 真实进程只断言形状：具体分类取决于运行容器，不属于用例契约。
  const live = detectRuntimeEnv()
  assert.equal(typeof live.platform, 'string')
  assert.equal(typeof live.manualStartLikely, 'boolean')
})

test('upgrade in a declared manual environment installs without exiting and version carries the runtime env', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler, scheduled } = createHost({
    env: { DSH_SERVICE_RUNTIME_ENV: 'manual', DSH_HOME: home },
    services: { subprocess },
  })

  const version = await handler('version', {})
  assert.equal(version.ok, true)
  assert.equal(version.value.runtimeEnv.manualStartLikely, true)
  assert.equal(version.value.runtimeEnv.supervisorKind, null)

  const result = await handler('upgrade', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, { result: 'upgraded', profile: 'web', previous: pluginVersion, installed: '9.9.9', requiresManualRestart: true })
  assert.equal(spawned.length, 1)
  assert.equal(scheduled.length, 0, 'no exit is scheduled when nothing would restart the process')
})

test('diagnostics keeps a declared manual environment advisory: yellow inline, overall stays ok', async (t) => {
  const home = await makeHome(t, 'dsh-service-diag-manual-')
  const { handler } = createHost({
    env: { DSH_SERVICE_RUNTIME_ENV: 'manual', DSH_HOME: home },
    services: {
      sessionPersistence: { listSnapshots: async () => [{ header: { id: 's1' }, revision: '1' }] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
    },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.checks.find((check) => check.id === 'runtime-env'), { id: 'runtime-env', status: 'warning', detail: 'manual', advisory: true })
  // advisory 警告不把 overall 拉成 warning：没有其他告警源时整体仍是 ok。
  assert.equal(result.value.status, 'ok')
})

test('runtime env check maps each environment to ok, advisory warning, or a non-alarming info', () => {
  // 疑似手动终端启动 → warning + advisory：黄色行内提示，不参与 overall 聚合、不点亮标签 ⚠。
  assert.deepEqual(runtimeEnvCheck({ platform: 'win32', supervisorKind: null, manualStartLikely: true }), { id: 'runtime-env', status: 'warning', detail: 'manual', advisory: true })
  // 已识别管理器与用户声明 → ok。
  assert.deepEqual(runtimeEnvCheck({ platform: 'linux', supervisorKind: 'docker', manualStartLikely: false }), { id: 'runtime-env', status: 'ok', detail: 'docker' })
  assert.deepEqual(runtimeEnvCheck({ platform: 'linux', supervisorKind: 'declared', manualStartLikely: false }), { id: 'runtime-env', status: 'ok', detail: 'declared' })
  // unknown → info：维持现状本是默认路径，不算警告，不点亮标签 ⚠。
  assert.deepEqual(runtimeEnvCheck({ platform: 'linux', supervisorKind: null, manualStartLikely: false }), { id: 'runtime-env', status: 'info', detail: 'unknown' })
  // 桌面端（Electron）是明确的 ok 事实，不再落 unknown；且优先于 manual（桌面端不会被谁拉起，
  // 但那是「应用托管」而不是「疑似终端手动启动」，两者文案与语义不同）。
  assert.deepEqual(runtimeEnvCheck({ platform: 'win32', supervisorKind: null, manualStartLikely: false, electronShell: true }), { id: 'runtime-env', status: 'ok', detail: 'desktop' })
  assert.deepEqual(runtimeEnvCheck({ platform: 'win32', supervisorKind: null, manualStartLikely: true, electronShell: true }), { id: 'runtime-env', status: 'ok', detail: 'desktop' })
  // 宿主未提供运行环境（老版本/异常）→ 不产生该检查项。
  assert.equal(runtimeEnvCheck(undefined), null)
  assert.equal(runtimeEnvCheck(null), null)
})

// ---- DSH 桌面端（Electron）判据（2026-09-28 Windows 真机实测）----

test('runtime env recognises the Electron desktop shell without touching the legacy tri-state', () => {
  // 判据来源：Windows 桌面端真机实测——Host 是 Electron 以 RunAsNode 承载的子进程，进程内
  // process.versions.electron === '44.0.0'（node 24.18.1），ELECTRON_RUN_AS_NODE=1，
  // stdin/stdout 均非 TTY（所以旧探测只会落 unknown）。
  const base = { env: {}, platform: 'win32', stdinIsTTY: false, stdoutIsTTY: false, dockerEnvExists: false, cgroupText: '' }
  const electron = { electron: '44.0.0', node: '24.18.1' }

  // 桌面端：三态取值与旧平台同形（无管理器、非手动），只多一个 electronShell 位。
  assert.deepEqual(detectRuntimeEnv({ ...base, versions: electron }), { platform: 'win32', supervisorKind: null, manualStartLikely: false, electronShell: true })
  // 判据只看版本号字段，不看 platform（Linux 桌面端未在验证范围，但判据同形）。
  assert.deepEqual(detectRuntimeEnv({ ...base, platform: 'linux', versions: electron }), { platform: 'linux', supervisorKind: null, manualStartLikely: false, electronShell: true })
  // 与三态正交：继承来的 supervisor 标记照旧被识别，优先级交给消费方（重启/升级/诊断先看桌面端位）。
  assert.deepEqual(detectRuntimeEnv({ ...base, env: { NOTIFY_SOCKET: '/run/systemd/notify' }, versions: electron }), { platform: 'win32', supervisorKind: 'systemd', manualStartLikely: false, electronShell: true })
  // TTY 特征同样不改变桌面端位（桌面端 stdio 不是 TTY，这里只证明两个判定互不干扰）。
  assert.deepEqual(detectRuntimeEnv({ ...base, versions: electron, stdinIsTTY: true, stdoutIsTTY: true }), { platform: 'win32', supervisorKind: null, manualStartLikely: true, electronShell: true })

  // 非 Electron / 字段形状不对：字段完全不出现——旧平台的返回对象逐字不变，既有 deepEqual 断言不受影响。
  for (const versions of [{ node: '24.18.1' }, { electron: '' }, { electron: 44 }, { electron: null }, null, undefined]) {
    assert.equal('electronShell' in detectRuntimeEnv({ ...base, versions }), false, `electronShell must stay absent for ${JSON.stringify(versions)}`)
  }

  // 显式声明口（非 Electron 的桌面封装）：与 manual/managed 同一条通路，压过后续探测。
  assert.deepEqual(detectRuntimeEnv({ ...base, env: { DSH_SERVICE_RUNTIME_ENV: 'desktop' } }), { platform: 'win32', supervisorKind: null, manualStartLikely: false, electronShell: true })
  assert.deepEqual(detectRuntimeEnv({ ...base, env: { DSH_SERVICE_RUNTIME_ENV: 'desktop', pm_id: '1' } }), { platform: 'win32', supervisorKind: null, manualStartLikely: false, electronShell: true })
})

test('desktop host never exits on restart and refuses the CLI upgrade path', async (t) => {
  const home = await makeHome(t, 'dsh-service-desktop-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler, scheduled, registeredCommands } = createHost({
    commands: true,
    env: { DSH_HOME: home, DSH_SERVICE_RUNTIME_ENV: 'desktop' },
    services: {
      subprocess,
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      agents: { list: () => [] },
      jobs: { list: () => [] },
      terminals: { list: () => [] },
    },
  })

  const version = await handler('version', {})
  assert.equal(version.ok, true)
  assert.equal(version.value.runtimeEnv.electronShell, true)
  assert.equal(version.value.runtimeEnv.manualStartLikely, false)

  // 重启：不调度 exit(42)（桌面壳会把它判成 Host 崩溃），并显式告知客户端「不会有新实例」。
  const restart = await handler('web', {})
  assert.equal(restart.ok, true)
  assert.equal(restart.value.requiresManualRestart, true)
  assert.equal(typeof restart.value.instanceId, 'string')
  assert.deepEqual(scheduled, [], 'desktop host must not schedule process.exit(42)')

  // /restart 命令同一条判据：不退出，反馈改说「重启应用」。
  const command = await registeredCommands[0].handler({ rawInput: '' })
  assert.equal(command.kind, 'success')
  assert.match(command.text, /DSH Desktop/)
  assert.deepEqual(scheduled, [], 'the desktop /restart command must not schedule an exit either')

  // 一键升级：端点短路，绝不 spawn dsh CLI（CLI 在桌面端不能启动/改写 profiles/desktop）。
  const upgrade = await handler('upgrade', {})
  assert.equal(upgrade.ok, false)
  assert.equal(upgrade.error, 'desktop-managed-upgrade')
  assert.deepEqual(spawned, [], 'desktop upgrade must not spawn the dsh CLI')

  // 诊断：运行环境行是明确的桌面端事实。
  const diagnostics = await handler('diagnostics', {})
  assert.equal(diagnostics.ok, true)
  assert.deepEqual(diagnostics.value.checks.find((check) => check.id === 'runtime-env'), { id: 'runtime-env', status: 'ok', detail: 'desktop' })
})

// ── v0.30 移动端适配·宿主半：大 JSON 响应透明压缩 ──────────────────────────

test('mobile compression pure helpers classify content types, encodings and vary tokens', () => {
  assert.equal(isCompressibleJsonType('application/json'), true)
  assert.equal(isCompressibleJsonType('application/json; charset=utf-8'), true)
  assert.equal(isCompressibleJsonType('APPLICATION/JSON'), true)
  assert.equal(isCompressibleJsonType('application/x-ndjson'), false)
  assert.equal(isCompressibleJsonType('text/event-stream'), false)
  assert.equal(isCompressibleJsonType('text/html'), false)
  assert.equal(isCompressibleJsonType(undefined), false)

  assert.equal(pickCompressionEncoding('br, gzip, deflate'), 'br')
  assert.equal(pickCompressionEncoding('gzip, deflate'), 'gzip')
  assert.equal(pickCompressionEncoding('deflate'), null)
  assert.equal(pickCompressionEncoding(undefined), null)
  // 子串不算协商命中：brotli/gzip 必须是独立 token
  assert.equal(pickCompressionEncoding('gzipper'), null)

  assert.equal(appendVaryToken(undefined, 'Accept-Encoding'), 'Accept-Encoding')
  assert.equal(appendVaryToken('User-Agent', 'Accept-Encoding'), 'User-Agent, Accept-Encoding')
  assert.equal(appendVaryToken('accept-encoding', 'Accept-Encoding'), 'accept-encoding')
})

test('mobile compression patches a real http server: gzip/br large JSON, verbatim small JSON, untouched html and SSE', async (t) => {
  const { createServer } = await import('node:http')
  const { gunzipSync, brotliDecompressSync } = await import('node:zlib')
  const dispose = ensureMobileResponseCompression()
  t.after(() => dispose())

  const bigJson = JSON.stringify({ history: Array.from({ length: 800 }, (_, i) => ({ role: 'user', text: `message-${i}-` + 'x'.repeat(40) })) })
  assert.ok(bigJson.length > 4 * 1024, 'fixture should exceed the compress threshold')

  const server = createServer((req, res) => {
    if (req.url === '/json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(bigJson)
    } else if (req.url === '/small') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    } else if (req.url === '/html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<html>' + 'y'.repeat(64 * 1024) + '</html>')
    } else if (req.url === '/sse') {
      res.writeHead(200, { 'content-type': 'text/event-stream; content-type-ish-json=1' })
      res.end('data: '.repeat(2048))
    } else if (req.url === '/setheader') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.setHeader('x-extra', 'kept')
      res.end(bigJson)
    } else if (req.url === '/no-args-writehead') {
      res.statusCode = 200
      res.setHeader('content-type', 'application/json')
      res.end(bigJson)
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  t.after(() => new Promise((resolvePromise) => server.close(() => resolvePromise())))
  const port = server.address().port

  const request = ({ path, acceptEncoding = 'gzip, deflate, br', method = 'GET' }) => new Promise((resolvePromise, rejectPromise) => {
    const request_ = http.request({ host: '127.0.0.1', port, path, method, headers: acceptEncoding === undefined ? {} : { 'accept-encoding': acceptEncoding } }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolvePromise({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    request_.on('error', rejectPromise)
    request_.end()
  })

  // 大 JSON + 仅 gzip：压缩生效、解压相等、长度头与实际字节一致、Vary 追加
  const gzipped = await request({ path: '/json', acceptEncoding: 'gzip, deflate' })
  assert.equal(gzipped.status, 200)
  assert.equal(gzipped.headers['content-encoding'], 'gzip')
  assert.ok(String(gzipped.headers.vary).toLowerCase().includes('accept-encoding'))
  assert.equal(gzipped.body.length, Number(gzipped.headers['content-length']))
  assert.equal(gunzipSync(gzipped.body).toString('utf8'), bigJson)

  // br 优先
  const brotlied = await request({ path: '/json', acceptEncoding: 'br, gzip' })
  assert.equal(brotlied.headers['content-encoding'], 'br')
  assert.equal(brotliDecompressSync(brotlied.body).toString('utf8'), bigJson)

  // 客户端不接受压缩 → 原样透传
  const identity = await request({ path: '/json', acceptEncoding: 'identity' })
  assert.equal(identity.headers['content-encoding'], undefined)
  assert.equal(identity.body.toString('utf8'), bigJson)
  assert.equal(identity.headers.vary, undefined)

  // 小 JSON：不压缩，body 字节级一致
  const small = await request({ path: '/small' })
  assert.equal(small.headers['content-encoding'], undefined)
  assert.equal(small.body.toString('utf8'), '{"ok":true}')

  // HTML 与 SSE：即便体积大也字节级透传（SSE 的 content-type 里含 "json" 样式子串也不行）
  const html = await request({ path: '/html' })
  assert.equal(html.headers['content-encoding'], undefined)
  const sse = await request({ path: '/sse' })
  assert.equal(sse.headers['content-encoding'], undefined)

  // writeHead 之后 setHeader：最终头集合保留后设的头
  const withExtra = await request({ path: '/setheader', acceptEncoding: 'gzip' })
  assert.equal(withExtra.headers['content-encoding'], 'gzip')
  assert.equal(withExtra.headers['x-extra'], 'kept')

  // 无实参 writeHead 路径（statusCode + setHeader）：设计上识别不到，透传不压缩
  const implicit = await request({ path: '/no-args-writehead' })
  assert.equal(implicit.headers['content-encoding'], undefined)
  assert.equal(implicit.body.toString('utf8'), bigJson)

  // HEAD：响应头应与 GET 同语义（含协商出的压缩头），body 本就不上线
  const head = await request({ path: '/json', method: 'HEAD', acceptEncoding: 'gzip' })
  assert.equal(head.status, 200)
  assert.equal(head.headers['content-encoding'], 'gzip')
  assert.equal(head.body.length, 0)
})

test('mobile compression disposer restores the original prototype methods and keeps serving responses', async (t) => {
  const { createServer } = await import('node:http')
  const proto = (await import('node:http')).ServerResponse.prototype
  const beforeWriteHead = proto.writeHead
  const beforeWrite = proto.write
  const beforeEnd = proto.end

  const dispose = installMobileResponseCompression()
  assert.notEqual(proto.writeHead, beforeWriteHead)
  dispose()
  assert.equal(proto.writeHead, beforeWriteHead)
  assert.equal(proto.write, beforeWrite)
  assert.equal(proto.end, beforeEnd)

  // 还原后服务器照常工作（补丁期间建立的连接不受影响）
  const dispose2 = ensureMobileResponseCompression()
  const disposeAgain = ensureMobileResponseCompression() // 单例：同一份 disposer
  disposeAgain()
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"after":"dispose"}')
  })
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  t.after(() => new Promise((resolvePromise) => server.close(() => resolvePromise())))
  const port = server.address().port
  const payload = await new Promise((resolvePromise, rejectPromise) => {
    const request_ = http.request({ host: '127.0.0.1', port, path: '/' , headers: { 'accept-encoding': 'gzip' } }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolvePromise({ headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    request_.on('error', rejectPromise)
    request_.end()
  })
  assert.equal(payload.headers['content-encoding'], undefined)
  assert.equal(payload.body, '{"after":"dispose"}')
})

test('mobileAdaptation feature gate installs and restores response compression hot', async (t) => {
  const proto = (await import('node:http')).ServerResponse.prototype
  const beforeWriteHead = proto.writeHead
  t.after(() => {
    if (proto.writeHead !== beforeWriteHead) proto.writeHead = beforeWriteHead
  })

  const host = createHost({ featureSettings: { mobileAdaptation: false } })
  assert.equal(proto.writeHead, beforeWriteHead, 'patch must stay off when the feature starts disabled')

  await host.updateFeatureSettings({ mobileAdaptation: true })
  assert.notEqual(proto.writeHead, beforeWriteHead, 'enabling the feature must install the patch without restart')

  await host.updateFeatureSettings({ mobileAdaptation: false })
  assert.equal(proto.writeHead, beforeWriteHead, 'disabling the feature must restore the prototype')
})

test('unified config：统一配置文件读写、白名单校验与单功能隔离更新', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-unified-config-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome } })

  // 1. 初始状态：配置文件不存在时 config-get 返回默认结构
  const initial = await host.handler('config-get', {})
  assert.equal(initial.ok, true)
  assert.deepEqual(initial.value, { version: 1 })

  // 查未设置的 section 返回 null
  const initialNav = await host.handler('config-get', { section: 'settingsNav' })
  assert.equal(initialNav.ok, true)
  assert.equal(initialNav.value, null)

  // 查非法 section 拒绝
  assert.deepEqual(await host.handler('config-get', { section: 'malicious' }), { ok: false, error: 'invalid-section' })

  // 2. config-set 校验：非法 section 或非法值拒绝
  assert.deepEqual(await host.handler('config-set', { section: 'malicious', value: {} }), { ok: false, error: 'invalid-section' })
  assert.deepEqual(await host.handler('config-set', { section: 'settingsNav', value: 'not-an-object' }), { ok: false, error: 'invalid-section-value' })
  assert.deepEqual(await host.handler('config-set', { section: 'settingsNav', value: 123 }), { ok: false, error: 'invalid-section-value' })

  // 3. 保存 settingsNav：白名单过滤、dsh-service 锁定不隐藏、原子落盘 0600
  const saved = await host.handler('config-set', {
    section: 'settingsNav',
    value: {
      order: ['plugins', 'dsh-service', 'general', 'bad/id', 'ok_item-1'],
      hidden: ['models', 'dsh-service', 'bad id!'],
      extraField: 'should-be-stripped',
    },
  })
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.value, {
    order: ['plugins', 'dsh-service', 'general', 'ok_item-1'],
    hidden: ['models'],
  })

  // 验证磁盘文件内容与权限
  const configFile = join(dshHome, 'dsh-service-config.json')
  const diskRaw = JSON.parse(await readFile(configFile, 'utf8'))
  assert.equal(diskRaw.version, 1)
  assert.deepEqual(diskRaw.settingsNav, {
    order: ['plugins', 'dsh-service', 'general', 'ok_item-1'],
    hidden: ['models'],
  })
  assert.equal(diskRaw.settingsNav.extraField, undefined)
  const fileStat = await stat(configFile)
  assert.equal(fileStat.mode & 0o777, 0o600)

  // 4. 多功能模块隔离验证：模拟其他模块在配置文件中已有数据
  diskRaw.otherModule = { enabled: true, foo: 'bar' }
  await writeFile(configFile, JSON.stringify(diskRaw, null, 2), { mode: 0o600 })

  // 更新 settingsNav，otherModule 必须完好无损
  await host.handler('config-set', {
    section: 'settingsNav',
    value: { order: ['general', 'dsh-service'], hidden: [] },
  })
  const afterUpdate = JSON.parse(await readFile(configFile, 'utf8'))
  assert.deepEqual(afterUpdate.otherModule, { enabled: true, foo: 'bar' })
  assert.deepEqual(afterUpdate.settingsNav, { order: ['general', 'dsh-service'], hidden: [] })

  // 重置/清除 settingsNav（value: null），otherModule 仍然完好无损
  const resetRes = await host.handler('config-set', { section: 'settingsNav', value: null })
  assert.equal(resetRes.ok, true)
  assert.equal(resetRes.value, null)

  const afterReset = JSON.parse(await readFile(configFile, 'utf8'))
  assert.deepEqual(afterReset.otherModule, { enabled: true, foo: 'bar' })
  assert.equal(afterReset.settingsNav, undefined)
})

test('unified config：额度卡排序区块读写与设置栏标签区块互不干扰', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cards-config-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome } })

  // 1. 未设置时返回 null；非法值与非法 section 一律拒绝。
  assert.equal((await host.handler('config-get', { section: 'quotaCards' })).value, null)
  assert.deepEqual(await host.handler('config-set', { section: 'quotaCards', value: 'nope' }), { ok: false, error: 'invalid-section-value' })
  assert.deepEqual(await host.handler('config-set', { section: 'quotaCardzz', value: {} }), { ok: false, error: 'invalid-section' })

  // 2. 供应商名不是 slot id：允许中文、空格与 `@`（llm-pi-ai 的 provider 键由用户自定义），
  //    只做类型/非空/长度约束；空串、非字符串与超长项被过滤，未知字段被剥离。
  const saved = await host.handler('config-set', {
    section: 'quotaCards',
    value: {
      order: ['智谱 中转', 'relay@corp', '', 42, 'x'.repeat(129), 'kimi-row'],
      hidden: ['硅基流动', 'relay@corp', null],
      extraField: 'should-be-stripped',
    },
  })
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.value, {
    order: ['智谱 中转', 'relay@corp', 'kimi-row'],
    hidden: ['硅基流动', 'relay@corp'],
  })
  const savedWithSpans = await host.handler('config-set', {
    section: 'quotaCards',
    value: {
      order: ['智谱 中转', 'relay@corp', 'kimi-row'],
      hidden: ['硅基流动'],
      spans: { '智谱 中转': 2, 'relay@corp': 1, invalid: 3, str: '2', '': 2, ['z'.repeat(129)]: 2 },
    },
  })
  assert.equal(savedWithSpans.ok, true)
  assert.deepEqual(savedWithSpans.value, {
    order: ['智谱 中转', 'relay@corp', 'kimi-row'],
    hidden: ['硅基流动'],
    spans: { '智谱 中转': 2, 'relay@corp': 1 },
  })
  const cappedSpans = await host.handler('config-set', {
    section: 'quotaCards',
    value: { spans: Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`p${i}`, 2])) },
  })
  assert.equal(cappedSpans.ok, true)
  assert.equal(Object.keys(cappedSpans.value.spans).length, 64)

  // 3. 落盘原子且权限 0600；区块与设置栏标签并存互不覆盖。
  await host.handler('config-set', { section: 'quotaCards', value: { order: ['智谱 中转', 'relay@corp', 'kimi-row'], hidden: ['硅基流动', 'relay@corp'] } })
  await host.handler('config-set', { section: 'settingsNav', value: { order: ['general', 'dsh-service'], hidden: ['plugins'] } })
  const configFile = join(dshHome, 'dsh-service-config.json')
  const diskRaw = JSON.parse(await readFile(configFile, 'utf8'))
  assert.deepEqual(diskRaw.quotaCards, { order: ['智谱 中转', 'relay@corp', 'kimi-row'], hidden: ['硅基流动', 'relay@corp'] })
  assert.deepEqual(diskRaw.settingsNav, { order: ['general', 'dsh-service'], hidden: ['plugins'] })
  assert.equal((await stat(configFile)).mode & 0o777, 0o600)
  const shortcuts = await host.handler('config-set', { section: 'overviewWidgets', value: { shortcuts: ['providers'] } })
  assert.deepEqual(shortcuts.value, { ...diskRaw.overviewWidgets, shortcuts: ['providers'] })
  assert.deepEqual((await host.handler('config-get', { section: 'overviewWidgets' })).value, shortcuts.value)

  // 4. 重置只清自己这一块，设置栏标签配置必须完好。
  assert.deepEqual(await host.handler('config-set', { section: 'quotaCards', value: null }), { ok: true, value: null })
  const afterReset = JSON.parse(await readFile(configFile, 'utf8'))
  assert.equal(afterReset.quotaCards, undefined)
  assert.deepEqual(afterReset.settingsNav, { order: ['general', 'dsh-service'], hidden: ['plugins'] })
})

test('unified config：概览组件布局区块读写与其它区块互不干扰', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-overview-widgets-config-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome } })

  // 1. 未设置时返回 null；非法值与非法 section 一律拒绝。
  assert.equal((await host.handler('config-get', { section: 'overviewWidgets' })).value, null)
  assert.deepEqual(await host.handler('config-set', { section: 'overviewWidgets', value: 'nope' }), { ok: false, error: 'invalid-section-value' })
  assert.deepEqual(await host.handler('config-set', { section: 'overviewWidget', value: {} }), { ok: false, error: 'invalid-section' })

  // 2. 组件 id 只做类型/非空/长度约束（内容白名单在客户端读取端兜底）；enabled 只保留
  //    布尔映射，spans 只保留 1|2 映射，非法值与非法 id 条目被过滤，数量封顶 64，未知字段被剥离。
  const saved = await host.handler('config-set', {
    section: 'overviewWidgets',
    value: {
      order: ['usage', 'status', '', 42, 'x'.repeat(65), 'storage'],
      enabled: { usage: true, storage: false, broken: 'yes', '': true, 42: 1 },
      extraField: 'should-be-stripped',
    },
  })
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.value, {
    order: ['usage', 'status', 'storage'],
    enabled: { usage: true, storage: false },
  })
  const savedWithSpans = await host.handler('config-set', {
    section: 'overviewWidgets',
    value: {
      order: ['status', 'version', 'runtime'],
      enabled: { status: true, version: true, runtime: true },
      spans: { status: 1, version: 2, runtime: 3, extra: 4, bad: '2', zero: 0, '': 2, ['y'.repeat(65)]: 1 },
      shortcuts: ['diagnostics', 'alerts', 'diagnostics', '', 99, 'z'.repeat(65), 'cleanup'],
    },
  })
  assert.equal(savedWithSpans.ok, true)
  assert.deepEqual(savedWithSpans.value, {
    order: ['status', 'version', 'runtime'],
    enabled: { status: true, version: true, runtime: true },
    spans: { status: 1, version: 2, runtime: 3 },
    shortcuts: ['diagnostics', 'alerts', 'cleanup'],
  })
  const capped = await host.handler('config-set', {
    section: 'overviewWidgets',
    value: {
      enabled: Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`w${i}`, true])),
      spans: Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`w${i}`, (i % 2) + 1])),
    },
  })
  assert.equal(capped.ok, true)
  assert.equal(Object.keys(capped.value.enabled).length, 64)
  assert.equal(Object.keys(capped.value.spans).length, 64)

  // 3. 落盘 0600，与设置栏标签区块并存互不覆盖。（先回写目标值，磁盘取最后一次写入状态）
  await host.handler('config-set', { section: 'overviewWidgets', value: { order: ['usage', 'status', 'storage'], enabled: { usage: true, storage: false } } })
  await host.handler('config-set', { section: 'settingsNav', value: { order: ['general', 'dsh-service'], hidden: ['plugins'] } })
  const configFile = join(dshHome, 'dsh-service-config.json')
  const diskRaw = JSON.parse(await readFile(configFile, 'utf8'))
  assert.deepEqual(diskRaw.overviewWidgets, { order: ['usage', 'status', 'storage'], enabled: { usage: true, storage: false } })
  assert.deepEqual(diskRaw.settingsNav, { order: ['general', 'dsh-service'], hidden: ['plugins'] })
  assert.equal((await stat(configFile)).mode & 0o777, 0o600)

  // 4. 重置只清自己这一块。
  assert.deepEqual(await host.handler('config-set', { section: 'overviewWidgets', value: null }), { ok: true, value: null })
  const afterReset = JSON.parse(await readFile(configFile, 'utf8'))
  assert.equal(afterReset.overviewWidgets, undefined)
  assert.deepEqual(afterReset.settingsNav, { order: ['general', 'dsh-service'], hidden: ['plugins'] })
  // 并发迁移只能填补空缺，不能覆盖已排入写队列的重置。
  const marker = { order: [], enabled: {} }
  const [, migrated] = await Promise.all([
    host.handler('config-set', { section: 'overviewWidgets', value: marker }),
    host.handler('config-set', { section: 'overviewWidgets', value: saved.value, onlyIfAbsent: true }),
  ])
  assert.deepEqual(migrated.value, marker)
  assert.deepEqual((await host.handler('config-get', { section: 'overviewWidgets' })).value, marker)
})

test('unified config：峰谷节假日不再有配置区块（判定层只认构建期内联的生成表）', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-holidays-config-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome } })

  // 月历补丁层取消后 `quotaHolidays` 已从白名单移除：读写一律 invalid-section，
  // 不再有专门的日期校验与 invalid-holiday-date 信封。
  assert.deepEqual(await host.handler('config-get', { section: 'quotaHolidays' }), { ok: false, error: 'invalid-section' })
  assert.deepEqual(await host.handler('config-set', { section: 'quotaHolidays', value: { added: ['2027-10-01'], removed: [] } }), { ok: false, error: 'invalid-section' })
  assert.deepEqual(await host.handler('config-set', { section: 'quotaHolidays', value: null }), { ok: false, error: 'invalid-section' })

  // 其他区块不受牵连；配置文件也不应凭空出现 quotaHolidays 键。
  assert.deepEqual(await host.handler('config-set', { section: 'quotaCards', value: { order: ['kimi-row'], hidden: [] } }), { ok: true, value: { order: ['kimi-row'], hidden: [] } })
  const configFile = join(dshHome, 'dsh-service-config.json')
  const diskRaw = JSON.parse(await readFile(configFile, 'utf8'))
  assert.equal(diskRaw.quotaHolidays, undefined)
  assert.deepEqual(diskRaw.quotaCards, { order: ['kimi-row'], hidden: [] })
})

test('unified config：并发写串行化——两台设备同时迁移不丢区块', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-unified-config-race-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))

  // 模拟两台设备并发 config-set 各自的配置：串行链保证两个区块都落盘，不互相覆盖丢失。
  await Promise.all([
    updateUnifiedConfigSection(dshHome, 'settingsNav', { order: ['general', 'dsh-service'], hidden: [] }),
    updateUnifiedConfigSection(dshHome, 'deviceTwo', { mark: 'second-device' }),
  ])
  const merged = await loadUnifiedConfig(dshHome)
  assert.deepEqual(merged.settingsNav, { order: ['general', 'dsh-service'], hidden: [] })
  assert.deepEqual(merged.deviceTwo, { mark: 'second-device' })
  assert.equal(merged.version, 1)
})

test('空间清理：端点经 dispatcher 注册，扫描只读、计划/提交两段式、prune 走白名单 argv', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-cleanup-host-home-'))
  const tmpRoot = await mkdtemp(join(tmpdir(), 'dsh-service-cleanup-host-tmp-'))
  const previousTmpdir = process.env.TMPDIR
  t.after(async () => {
    if (previousTmpdir === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previousTmpdir
    await rm(dshHome, { recursive: true, force: true })
    await rm(tmpRoot, { recursive: true, force: true })
  })
  const profile = join(dshHome, 'profiles', 'web')
  await mkdir(join(profile, 'node_modules'), { recursive: true })
  await writeFile(join(profile, 'node_modules', '.modules.yaml'), JSON.stringify({ storeDir: join(dshHome, '.pnpm-store', 'v11') }))
  await writeFile(join(dshHome, 'dsh-service-modelsdev.json'), '{}')
  await writeFile(join(dshHome, 'dsh-service-quota.json'), '{"keep":true}')
  const storeDir = join(dshHome, '.pnpm-store', 'v11')
  await mkdir(join(storeDir, 'files', '00'), { recursive: true })
  await writeFile(join(storeDir, 'files', '00', 'orphan'), 'o'.repeat(4096))
  await mkdir(join(dshHome, 'sessions', '--w--', 'session-1'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', '--w--', 'session-1', 'meta.json'), '{}')
  await mkdir(join(dshHome, 'storages', 'session_projcache', 'sessions'), { recursive: true })
  await writeFile(join(dshHome, 'storages', 'session_projcache', 'sessions', 'gone.json'), '{}')
  await mkdir(join(tmpRoot, 'dshsvc-probe-x-1734464845000'), { recursive: true })
  const stale = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
  await utimes(join(tmpRoot, 'dshsvc-probe-x-1734464845000'), stale, stale)

  const argv = []
  const subprocess = {
    resolveExecutable: async (command) => command,
    spawn(spec) {
      argv.push(spec.argv)
      return {
        collected: { stdout: { readFrom: () => ({ text: 'Removed 1 file (4 KB)' }) }, stderr: { readFrom: () => ({ text: '' }) } },
        done: rm(join(storeDir, 'files', '00', 'orphan'), { force: true }).then(() => ({ exitCode: 0, signal: null })),
      }
    },
  }
  const { handler, rawHandler } = createHost({ services: { subprocess }, env: { DSH_HOME: dshHome, TMPDIR: tmpRoot } })

  // 扫描：只读，列出全部可清条目；活动数据（quota.json）与 sessions 永不出现。
  const scanned = await handler('cleanup-scan', {})
  assert.equal(scanned.ok, true, JSON.stringify(scanned))
  const ids = scanned.value.items.map((item) => item.id)
  // 生产扫描不枚举系统临时目录；投影缓存孤儿仍属于全部记录。
  assert.deepEqual(ids, ['projcache-orphans', 'modelsdev-cache', 'pnpm-store-prune', 'projcache-all'])
  assert.ok(!JSON.stringify(scanned.value).includes(dshHome), 'display paths never leak the absolute home')
  assert.equal(await readFile(join(dshHome, 'dsh-service-modelsdev.json'), 'utf8'), '{}')

  // 计划：未知 id / 空 / 伪造路径都被拒且不留计划。
  assert.deepEqual(await handler('cleanup-plan', { ids: [join(dshHome, 'sessions')] }), { ok: false, error: 'cleanup-unknown-item' })
  assert.deepEqual(await handler('cleanup-plan', { ids: [] }), { ok: false, error: 'cleanup-nothing-selected' })
  assert.deepEqual(await handler('cleanup-commit', { planId: 'forged' }), { ok: false, error: 'cleanup-plan-unknown' })

  assert.deepEqual(await handler('cleanup-plan', { ids: ['tmp-script-residue'] }), { ok: false, error: 'cleanup-item-unavailable' })
  const plan = await handler('cleanup-plan', { ids: ['modelsdev-cache', 'projcache-orphans', 'pnpm-store-prune'] })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.equal(plan.value.items.length, 3)
  assert.equal(plan.value.items.every((item) => item.consequence.startsWith('cleanup.consequence.')), true)

  const committed = await handler('cleanup-commit', { planId: plan.value.planId })
  assert.equal(committed.ok, true, JSON.stringify(committed))
  // 结果顺序跟随用户勾选顺序（即计划顺序）。
  assert.deepEqual(committed.value.results.map((result) => [result.id, result.ok]), [['modelsdev-cache', true], ['projcache-orphans', true], ['pnpm-store-prune', true]])
  assert.equal(committed.value.totalFreedBytes, plan.value.totalBytes)
  assert.deepEqual(argv, [['pnpm', 'store', 'prune', '--store-dir', storeDir, `--config.cache-dir=${join(storeDir, 'tmp')}`]])
  assert.deepEqual(await handler('cleanup-commit', { planId: plan.value.planId }), { ok: false, error: 'cleanup-plan-unknown' })
  await assert.rejects(readFile(join(dshHome, 'dsh-service-modelsdev.json')))
  await assert.rejects(readFile(join(storeDir, 'files', '00', 'orphan')))
  await assert.rejects(readFile(join(dshHome, 'storages', 'session_projcache', 'sessions', 'gone.json')))
  await readdir(join(tmpRoot, 'dshsvc-probe-x-1734464845000'))
  assert.equal(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'), '{"keep":true}')
  assert.equal((await readdir(join(dshHome, 'sessions', '--w--', 'session-1'))).length, 1, 'sessions untouched')
  const rescanned = await rawHandler('cleanup-scan', {})
  assert.deepEqual(rescanned.value.items.map((item) => item.id), [])
})
