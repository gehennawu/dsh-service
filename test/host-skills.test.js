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

// ─── v0.22 技能管理 ──────────────────────────────────────────────────────────

const SKILL_FILE_ALPHA = '---\nname: alpha\ndescription: "Alpha skill"\n---\n\nAlpha body.\n'

const SKILL_FILE_BETA = '---\nname: beta\ndescription: "Beta skill"\nwhenToUse: "Use beta for tests"\n---\n\nBeta body.\n'

const SKILL_FILE_LEGACY = '---\nname: gamma\ndescription: "Gamma skill"\nmodelInvocable: false\n---\n\nGamma body.\n'

function withAgentsHome(agentsHome, run) {
  const previous = process.env.DSH_AGENTS_HOME
  process.env.DSH_AGENTS_HOME = agentsHome
  return Promise.resolve()
    .then(run)
    .finally(() => {
      if (previous === undefined) delete process.env.DSH_AGENTS_HOME
      else process.env.DSH_AGENTS_HOME = previous
    })
}

async function createSkillFixture(t) {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-skills-home-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-skills-ws-'))
  const agentsHome = await mkdtemp(join(tmpdir(), 'dsh-service-skills-agents-'))
  t.after(() => Promise.all([
    rm(dshHome, { recursive: true, force: true }),
    rm(workspace, { recursive: true, force: true }),
    rm(agentsHome, { recursive: true, force: true }),
  ]))
  await mkdir(join(dshHome, 'skills'), { recursive: true })
  await mkdir(join(workspace, '.dsh', 'skills', 'alpha'), { recursive: true })
  await mkdir(join(agentsHome, 'skills'), { recursive: true })
  await writeFile(join(workspace, '.dsh', 'skills', 'alpha', 'SKILL.md'), SKILL_FILE_ALPHA)
  await writeFile(join(agentsHome, 'skills', 'beta.md'), SKILL_FILE_BETA)
  await writeFile(join(agentsHome, 'skills', 'gamma.md'), SKILL_FILE_LEGACY)
  await writeFile(join(agentsHome, 'skills', 'alpha.md'), SKILL_FILE_ALPHA.replace('Alpha body.', 'Shadow copy.'))
  return { dshHome, workspace, agentsHome }
}

test('0.4 workspace main directories drive Git, skills, permission plans and folder browsing', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const repo = await initGitActivityRepo(workspace)
  await commitGitActivityFixture(repo, 'workspace commit', new Date().toISOString())
  const roots = new Map([['one', workspace], ['two', workspace], ['git', repo], ['invalid', 'relative']])
  const registry = {
    list: () => ['gone', 'invalid', 'one', 'two', 'git'].map(id => ({ id, defaultEnvironmentId: id, path: agentsHome })),
    environments: { mainDirectory(id) {
      if (!roots.has(id)) throw new Error('missing environment')
      return roots.get(id)
    } },
  }
  const { handler } = createHost({ services: { workspaceRegistry: registry }, env: { DSH_HOME: dshHome } })
  const plan = await handler('permissions-plan', {})
  assert.deepEqual(plan.value.items.map(item => item.path), [dshHome, workspace, repo])
  const folders = await handler('project-folders', {})
  assert.equal(folders.value.partial, true)
  assert.equal(folders.value.folders.length, 2)
  const git = await handler('git-activity', {})
  assert.equal(git.value.repos.length, 1)
  await withAgentsHome(agentsHome, async () => {
    const listed = await handler('skills-list', {})
    assert.deepEqual(listed.value.entries.filter(e => e.source === 'project-dsh').map(e => e.name), ['alpha'])
  })
})

test('usage merges cwd fallback with a unique workspace only in the public view', async (t) => {
  const { dshHome, workspace } = await createSkillFixture(t)
  const now = Date.now()
  const hour = '2026-12-01T12'
  const session = (id, title, inputTokens) => {
    const totals = { steps: 1, inputTokens }
    return {
      project: { id, title, path: workspace },
      hours: { [hour]: { totals, models: { m: { id: 'm', totals } } } },
      modelErrors: { e: { key: 'e', recentTimes: [now] } },
      toolErrors: { t: { key: 't', recentTimes: [now] } },
    }
  }
  const sessions = { a: session(`cwd:${workspace}`, 'directory', 3), b: session('one', 'Project', 7) }
  const file = join(dshHome, 'dsh-service-usage-index.json')
  const raw = JSON.stringify({ version: 7, updatedAt: now, sessions, failedSessions: [] })
  await writeFile(file, raw)
  const workspaces = [{ id: 'one', title: 'Project', defaultEnvironmentId: 'one' }]
  const workspaceRegistry = { environments: { mainDirectory: () => workspace }, list: () => workspaces }
  const { handler } = createHost({ services: { workspaceRegistry }, env: { DSH_HOME: dshHome } })
  const usage = async () => (await handler('usage', {})).value
  const value = await usage()
  assert.deepEqual(value.projects.map(p => [p.id, p.title]), [['one', 'Project']])
  assert.equal(value.totals.inputTokens, 10)
  assert.equal(value.indexedSessions, 2)
  const day = value.days['2026-12-01']
  for (const bucket of [day, value.hours[0]]) {
    assert.deepEqual(bucket.projects.map(p => [p.id, p.totals.inputTokens]), [['one', 10]])
  }
  assert.equal(day.projects[0].models[0].totals.inputTokens, 10)
  for (const errors of [value.errors, (await handler('usage-errors', {})).value.errors]) {
    for (const rows of [errors.models, errors.tools]) assert.deepEqual(rows.map(e => [e.projectId, e.count]), [['one', 2]])
  }
  // 第二个工作区即使尚无用量，也不能再推断目录归属；缓存必须同步失效。
  workspaces.push({ id: 'two', title: 'Other', defaultEnvironmentId: 'two' })
  assert.deepEqual((await usage()).projects.map(p => p.id).sort(), [`cwd:${workspace}`, 'one'])
  assert.equal(await readFile(file, 'utf8'), raw)
})

test('0.4 usage follows session ownership even with unchanged revisions and shared directories', async (t) => {
  const { dshHome, workspace } = await createSkillFixture(t)
  let reads = 0
  const snapshots = ['a', 'b', 'free'].map(id => ({ header: { id, cwd: id === 'a' ? '/elsewhere' : workspace }, revision: '1' }))
  const owners = new Map([['a', 'one'], ['b', 'two']])
  const registry = {
    environments: { mainDirectory: () => workspace },
    list: () => ['one', 'two'].map(id => ({ id, title: 'Shared', defaultEnvironmentId: id })),
    resolveBySession(id) { return this.list().find(ws => ws.id === owners.get(id)) },
  }
  const sessionPersistence = {
    listSnapshots: async () => snapshots,
    readFrom: async () => {
      reads++
      return { events: [{ seq: 0, type: 'assistant/message', time: Date.now(), data: { usage: { inputTokens: 7 } } }] }
    },
  }
  const { handler } = createHost({ services: { sessionPersistence, workspaceRegistry: registry }, env: { DSH_HOME: dshHome } })
  const refresh = async () => {
    const { value } = await handler('usage-refresh', {})
    assert.equal(value.totals.inputTokens, 21)
    assert.equal(reads, 3)
    return value.projects.map(p => p.id).sort()
  }
  assert.deepEqual(await refresh(), [`cwd:${workspace}`, 'one', 'two'])
  owners.set('a', 'two')
  assert.deepEqual(await refresh(), [`cwd:${workspace}`, 'two'])
  owners.clear()
  assert.deepEqual(await refresh(), ['cwd:/elsewhere', `cwd:${workspace}`].sort())
})

test('skills-list rejects links at either project skill path component', async t => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const other = join(workspace, 'other')
  await mkdir(join(other, '.dsh'), { recursive: true })
  await symlink(agentsHome, join(workspace, '.agents'))
  await symlink(join(agentsHome, 'skills'), join(other, '.dsh', 'skills'))
  const { handler } = createHost({ env: { DSH_HOME: dshHome }, services: { workspaceRegistry: { list: () => [{ path: workspace }, { path: other }] } } })
  await withAgentsHome(agentsHome, async () => {
    const entries = (await handler('skills-list', {})).value.entries
    assert.deepEqual(entries.filter(row => row.name === 'beta').map(row => row.source), ['user-agents'])
    assert.ok(entries.some(row => row.name === 'alpha' && row.source === 'project-dsh'))
  })
})

test('skills-toggle serializes concurrent field edits and atomically preserves mode and body', async t => {
  const { dshHome, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  await withAgentsHome(agentsHome, async () => {
    const path = join(agentsHome, 'skills', 'beta.md')
    await chmod(path, 0o640)
    // Keep the original inode open across both atomic replacements so ext4 cannot
    // immediately recycle before.ino on the second rename (inode ABA reuse).
    const beforeHandle = await fsPromises.open(path, 'r')
    try {
      const before = await beforeHandle.stat()
      const { id } = (await handler('skills-list', {})).value.entries.find(row => row.name === 'beta')
      const results = await Promise.all(['model', 'user'].map(field => handler('skills-toggle', { id, field, enable: false })))
      assert.ok(results.every(result => result.ok))
      const row = (await handler('skills-list', {})).value.entries.find(row => row.id === id)
      assert.deepEqual(row.invocation, { model: false, user: false })
      const after = await stat(path)
      assert.notEqual(after.ino, before.ino)
      assert.equal(after.mode & 0o777, 0o640)
      assert.ok((await readFile(path, 'utf8')).endsWith('Beta body.\n'))
      assert.deepEqual((await readdir(dirname(path))).sort(), ['alpha.md', 'beta.md', 'gamma.md'])
    } finally {
      await beforeHandle.close()
    }
  })
})

test('skills-toggle preserves the original on rename failure, cleans temp and releases the edit queue', async t => {
  const { dshHome, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  await withAgentsHome(agentsHome, async () => {
    const path = join(agentsHome, 'skills', 'beta.md')
    const { id } = (await handler('skills-list', {})).value.entries.find(row => row.name === 'beta')
    const toggle = () => handler('skills-toggle', { id, field: 'user', enable: false })
    const original = fsPromises.rename
    fsPromises.rename = async (from, to) => {
      if (to === path) throw new Error('simulated-rename-failure')
      return original(from, to)
    }
    syncBuiltinESMExports()
    try { assert.equal((await toggle()).ok, false) }
    finally { fsPromises.rename = original; syncBuiltinESMExports() }
    assert.equal(await readFile(path, 'utf8'), SKILL_FILE_BETA)
    assert.deepEqual((await readdir(dirname(path))).sort(), ['alpha.md', 'beta.md', 'gamma.md'])
    assert.equal((await toggle()).ok, true)
  })
})

test('skills-list scans roots, marks shadows and legacy entries; toggle round-trips the frontmatter key', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({
    services: { workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] } },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const listed = await handler('skills-list', {})
    assert.equal(listed.ok, true)
    const byName = new Map(listed.value.entries.map((entry) => [entry.name + ':' + entry.source, entry]))
    const alphaProject = byName.get('alpha:project-dsh')
    const alphaShadow = byName.get('alpha:user-agents')
    assert.notEqual(alphaProject, undefined)
    assert.notEqual(alphaShadow, undefined)
    assert.equal(alphaProject.shadowed, false)
    assert.equal(alphaShadow.shadowed, true)
    assert.equal(alphaProject.invocation.model, true)
    assert.equal(alphaProject.writable, true)
    assert.equal(alphaProject.annotated, false)

    const beta = byName.get('beta:user-agents')
    assert.equal(beta.usage, 'Use beta for tests')
    const gamma = byName.get('gamma:user-agents')
    assert.match(gamma.invalid, /^legacy-invocation-key:modelInvocable$/)

    // 签名 ID 可逆：伪造 ID 拒绝。
    assert.equal((await handler('skills-toggle', { id: 'forged-id', field: 'user', enable: false })).error, 'unknown-skill')

    // 两段开关：关 = 写规范键；开 = 删键行，且往返后文件与初始内容一致。
    const betaPath = join(agentsHome, 'skills', 'beta.md')
    const disabled = await handler('skills-toggle', { id: beta.id, field: 'user', enable: false })
    assert.equal(disabled.ok, true)
    assert.equal(disabled.value.entry.invocation.user, false)
    assert.match(await readFile(betaPath, 'utf8'), /user-invocable: false/)
    const reEnabled = await handler('skills-toggle', { id: beta.id, field: 'user', enable: true })
    assert.equal(reEnabled.value.entry.invocation.user, true)
    assert.equal(await readFile(betaPath, 'utf8'), SKILL_FILE_BETA)

    // 幂等：重复关闭不叠加行。
    await handler('skills-toggle', { id: beta.id, field: 'user', enable: false })
    const twice = await readFile(betaPath, 'utf8')
    await handler('skills-toggle', { id: beta.id, field: 'user', enable: false })
    assert.equal(await readFile(betaPath, 'utf8'), twice)
    await handler('skills-toggle', { id: beta.id, field: 'user', enable: true })
  })
})

// 统计技能文件读取次数：只计入 fixture 的技能目录，忽略侧车索引等同进程读盘。
function countSkillFileReads() {
  const reads = []
  const original = fsPromises.readFile
  fsPromises.readFile = async (path, ...rest) => {
    if (typeof path === 'string' && path.includes('skills/')) reads.push(path)
    return original(path, ...rest)
  }
  syncBuiltinESMExports()
  return {
    reads,
    restore() {
      fsPromises.readFile = original
      syncBuiltinESMExports()
    },
  }
}

test('skills-list reuses parsed entries for unchanged files and re-reads changed ones', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({
    services: { workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] } },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const counter = countSkillFileReads()
    t.after(() => counter.restore())

    const first = await handler('skills-list', {})
    assert.equal(first.ok, true)
    const readsAfterFirst = counter.reads.length
    assert.equal(readsAfterFirst, 4)

    // 目录、权限与 stat 每次照跑，但未变文件不再读盘、不再重新解析。
    const second = await handler('skills-list', {})
    assert.equal(counter.reads.length, readsAfterFirst)
    assert.deepEqual(second.value.entries, first.value.entries)

    // 同字节数改动 + mtime 前移：stat 指纹变化 → 只重读该文件且结果更新。
    const betaPath = join(agentsHome, 'skills', 'beta.md')
    const sameSize = SKILL_FILE_BETA.replace('"Beta skill"', '"Beta skil2"')
    assert.equal(sameSize.length, SKILL_FILE_BETA.length)
    await writeFile(betaPath, sameSize)
    const bumped = new Date(Date.now() + 5000)
    await utimes(betaPath, bumped, bumped)

    const third = await handler('skills-list', {})
    assert.equal(counter.reads.length, readsAfterFirst + 1)
    assert.equal(third.value.entries.find((entry) => entry.name === 'beta').description, 'Beta skil2')

    // 文件删除后条目随之消失（缓存不产出幽灵条目）。
    await rm(betaPath)
    const fourth = await handler('skills-list', {})
    assert.equal(fourth.value.entries.some((entry) => entry.name === 'beta'), false)
  })
})

test('web restart response carries the instance id and no pre-rendered message', async () => {
  const { handler } = createHost()
  const restart = await handler('web', {})
  assert.equal(restart.ok, true)
  assert.equal(typeof restart.value.instanceId, 'string')
  // 重启反馈文案由客户端词典渲染（locale 双语约束），宿主不下发任何用户可见字符串。
  assert.equal('message' in restart.value, false)
})

test('bundled skills are listed read-only and reject toggle and fix', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-skills-bundled-home-'))
  const bundledDir = await mkdtemp(join(tmpdir(), 'dsh-service-skills-bundled-dir-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(bundledDir, { recursive: true, force: true })]))
  await mkdir(bundledDir, { recursive: true })
  await writeFile(join(bundledDir, 'core.md'), SKILL_FILE_BETA)
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  // DSH_BUNDLED_SKILL_DIR 在扫描期读取（createHost 的 env 注入只覆盖 apply 阶段），手动设置并恢复。
  const previousBundled = process.env.DSH_BUNDLED_SKILL_DIR
  process.env.DSH_BUNDLED_SKILL_DIR = bundledDir
  try {
    const listed = await handler('skills-list', {})
    assert.equal(listed.ok, true)
    const core = listed.value.entries.find((entry) => entry.name === 'beta' && entry.source === 'bundled')
    assert.notEqual(core, undefined)
    assert.equal(core.writable, false)
    assert.equal((await handler('skills-toggle', { id: core.id, field: 'model', enable: false })).error, 'read-only-source')
    assert.equal((await handler('skills-fix-keys', { id: core.id })).error, 'read-only-source')
  } finally {
    if (previousBundled === undefined) delete process.env.DSH_BUNDLED_SKILL_DIR
    else process.env.DSH_BUNDLED_SKILL_DIR = previousBundled
  }
})

test('skills-fix-keys rewrites legacy invocation keys with semantic conversion', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({
    services: { workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] } },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const listed = await handler('skills-list', {})
    const gamma = listed.value.entries.find((entry) => entry.name === 'gamma')
    const fixed = await handler('skills-fix-keys', { id: gamma.id })
    assert.equal(fixed.ok, true)
    assert.equal(fixed.value.entry.invalid, undefined)
    assert.equal(fixed.value.entry.invocation.model, false)
    const text = await readFile(join(agentsHome, 'skills', 'gamma.md'), 'utf8')
    assert.doesNotMatch(text, /modelInvocable/)
    assert.match(text, /disable-model-invocation: true/)
  })
})

test('feature-disabled gate blocks every skills endpoint', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-skills-gate-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome }, featureSettings: { skillManager: false } })
  for (const endpoint of ['skills-list', 'skills-models', 'skills-batch-status', 'skills-batch-cancel']) {
    assert.equal((await host.handler(endpoint, {})).error, 'feature-disabled', endpoint)
  }
})

function skillLlmMock(state) {
  return {
    listProviders: () => [{ id: 'prov', name: 'Provider' }],
    listModels: async (provider) => provider === 'prov' ? [{ id: 'm1', name: 'Model One' }] : [],
    stream(options) {
      state.streamCalls.push(options)
      const text = state.responses.shift() ?? '{"description":"fallback","whenToUse":""}'
      return (async function* generate() {
        yield { type: 'text-delta', index: 0, text }
      })()
    },
  }
}

test('skills-describe validates the model whitelist and applies a sanitized draft with sidecar annotation', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const llmState = {
    streamCalls: [],
    responses: ['Here you go:\n```json\n{"description":"新的描述句子","whenToUse":"新的用法说明"}\n```'],
  }
  const { handler } = createHost({
    services: {
      workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
      llm: skillLlmMock(llmState),
      agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
    },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const models = await handler('skills-models', {})
    assert.equal(models.ok, true)
    assert.deepEqual(models.value.models.map((item) => item.provider + '/' + item.id), ['prov/m1'])
    assert.deepEqual(models.value.current, { provider: 'prov', model: 'm1' })

    const listed = await handler('skills-list', {})
    const beta = listed.value.entries.find((entry) => entry.name === 'beta')
    // 白名单外的 route 拒绝。
    assert.equal((await handler('skills-describe', { id: beta.id, provider: 'other', model: 'm1' })).error, 'invalid-model-route')
    const described = await handler('skills-describe', { id: beta.id, provider: 'prov', model: 'm1' })
    assert.equal(described.ok, true)
    assert.deepEqual(described.value.draft, { description: '新的描述句子', usage: '新的用法说明' })
    // prompt 由宿主模板构造：系统提示含 STRICT JSON 约定，用户消息带技能正文。
    const streamOptions = llmState.streamCalls[0]
    assert.match(streamOptions.system, /STRICT JSON/)
    assert.match(streamOptions.messages[0].content[0].text, /Beta body/)
    // 补全输出语言跟随界面语言：请求未带 lang 时按英文兜底（与 DSH locale 的 en fallback 一致）。
    assert.match(streamOptions.system, /MUST be written in English/)
    assert.doesNotMatch(streamOptions.system, /Simplified Chinese/)
    // 显式 lang:'zh' 切到简体中文规则，其余 JSON 约定保持不变。
    llmState.responses.push('{"description":"中文描述","whenToUse":"中文用法"}')
    const describedZh = await handler('skills-describe', { id: beta.id, provider: 'prov', model: 'm1', lang: 'zh' })
    assert.equal(describedZh.ok, true)
    assert.deepEqual(describedZh.value.draft, { description: '中文描述', usage: '中文用法' })
    assert.match(llmState.streamCalls[1].system, /MUST be written in Simplified Chinese/)
    assert.doesNotMatch(llmState.streamCalls[1].system, /written in English/)
    assert.match(llmState.streamCalls[1].system, /STRICT JSON/)
    // 语言是白名单枚举：伪造值绝不进 prompt，一律落回英文模板。
    await handler('skills-describe', { id: beta.id, provider: 'prov', model: 'm1', lang: 'en\ndefinitely-not' })
    assert.doesNotMatch(llmState.streamCalls[2].system, /Simplified Chinese/)
    assert.match(llmState.streamCalls[2].system, /MUST be written in English/)

    // 运行日志可回读：包含调用路由与解析成功标记。
    const logs = await handler('skills-describe-log', { id: beta.id })
    assert.equal(logs.ok, true)
    // 日志条目是结构化 {at, code, params}：宿主不再拼本地化文案。
    const logLine = (code) => logs.value.logs.find((entry) => entry.code === code)
    assert.match(String(logLine('located').params.name), /beta/)
    assert.equal(logLine('attempt').params.route, 'prov/m1')
    assert.notEqual(logLine('parsed'), undefined)

    const saved = await handler('skills-note-save', { id: beta.id, patch: { description: described.value.draft.description, usage: described.value.draft.usage }, model: 'prov/m1' })
    assert.equal(saved.ok, true)
    assert.equal(saved.value.entry.annotated, true)
    assert.deepEqual(saved.value.entry.note, { description: '新的描述句子', usage: '新的用法说明', stale: false })
    // 注释只进侧车索引：技能文件必须保持原样。
    assert.equal(await readFile(join(agentsHome, 'skills', 'beta.md'), 'utf8'), SKILL_FILE_BETA)
    const index = JSON.parse(await readFile(join(dshHome, 'dsh-service-skills-index.json'), 'utf8'))
    assert.equal(index.version, 2)
    const record = Object.values(index.entries)[0]
    assert.deepEqual(record.note, { description: '新的描述句子', usage: '新的用法说明' })
    assert.equal(record.model, 'prov/m1')
    // 清除注释后回到未注释态，文件依旧原样。
    const cleared = await handler('skills-note-clear', { id: beta.id })
    assert.equal(cleared.ok, true)
    assert.equal(cleared.value.entry.annotated, false)
    assert.equal(cleared.value.entry.note, undefined)
    assert.equal(await readFile(join(agentsHome, 'skills', 'beta.md'), 'utf8'), SKILL_FILE_BETA)
  })
})

test('skills batch plan/run/status fills unannotated candidates, lists annotated ones, and gates their forced re-fill on explicit confirm', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const llmState = {
    streamCalls: [],
    responses: [
      '{"description":"Delta desc","whenToUse":"Delta usage"}',
      '{"description":"Gamma desc","whenToUse":"Gamma usage"}',
      '{"description":"Alpha redone","whenToUse":""}',
      '{"description":"Beta redone","whenToUse":""}',
    ],
  }
  const { handler } = createHost({
    services: {
      workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
      llm: skillLlmMock(llmState),
      agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
    },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const planned = await handler('skills-batch-plan', { provider: 'prov', model: 'm1' })
    assert.equal(planned.ok, true)
    // 候选 = alpha(project winner，未注释) + beta；alpha 的 user-agents 遮蔽副本与 gamma(invalid) 跳过。
    assert.deepEqual(planned.value.candidates.map((candidate) => candidate.name), ['alpha', 'beta'])
    assert.deepEqual(planned.value.annotated, [])
    assert.equal(planned.value.skipped.some((item) => item.reason === 'shadowed'), true)
    assert.equal(planned.value.skipped.some((item) => item.reason.startsWith('legacy-invocation-key:')), true)

    const run = await handler('skills-batch-run', { planId: planned.value.planId, lang: 'zh' })
    assert.equal(run.value.started, true)
    let finalStatus = null
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const status = await handler('skills-batch-status', {})
      if (status.value.phase !== 'running') {
        finalStatus = status.value
        assert.equal(status.value.phase, 'done')
        assert.equal(status.value.done, 2)
        assert.equal(status.value.failures.length, 0)
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    // 批量日志随状态返回：含逐条目与模型路由信息。
    assert.notEqual(finalStatus, null)
    assert.ok(finalStatus.logs.length > 0)
    assert.ok(finalStatus.logs.every((entry) => typeof entry.code === 'string'))
    assert.ok(finalStatus.logs.some((entry) => entry.name === 'alpha' && entry.code === 'item-start'))
    assert.ok(finalStatus.logs.some((entry) => entry.code === 'attempt' && entry.params.route === 'prov/m1'))
    // 按调用顺序：第一条候选 alpha、第二条 beta；草稿只进侧车索引，技能文件零改动。
    assert.equal(llmState.streamCalls.length, 2)
    assert.match(llmState.streamCalls[0].messages[0].content[0].text, /Alpha body/)
    assert.match(llmState.streamCalls[1].messages[0].content[0].text, /Beta body/)
    // run 时刻下发的 lang 定格整批补全语言：两条都走简体中文模板。
    assert.match(llmState.streamCalls[0].system, /MUST be written in Simplified Chinese/)
    assert.match(llmState.streamCalls[1].system, /MUST be written in Simplified Chinese/)
    assert.equal(await readFile(join(workspace, '.dsh', 'skills', 'alpha', 'SKILL.md'), 'utf8'), SKILL_FILE_ALPHA)
    assert.equal(await readFile(join(agentsHome, 'skills', 'beta.md'), 'utf8'), SKILL_FILE_BETA)
    const index = JSON.parse(await readFile(join(dshHome, 'dsh-service-skills-index.json'), 'utf8'))
    assert.equal(index.version, 2)
    assert.equal(Object.keys(index.entries).length, 2)
    for (const record of Object.values(index.entries)) {
      assert.match(record.note.description, /(Delta|Gamma) desc/)
      assert.equal(typeof record.bodyHash, 'string')
    }
    // 二次规划：两条都已注释，不再进候选，但单列为 annotated（注释过≠不能再次补全）。
    const replanned = await handler('skills-batch-plan', { provider: 'prov', model: 'm1' })
    assert.equal(replanned.ok, true)
    assert.equal(replanned.value.candidates.length, 0)
    assert.deepEqual(replanned.value.annotated.map((candidate) => candidate.name), ['alpha', 'beta'])
    // 未显式确认的强制覆盖被拒绝：计划保持 planned、零 LLM 调用。
    const rejected = await handler('skills-batch-run', { planId: replanned.value.planId, lang: 'zh' })
    assert.equal(rejected.ok, false)
    assert.equal(rejected.error, 'annotated-confirm-required')
    assert.equal(llmState.streamCalls.length, 2)
    assert.equal((await handler('skills-batch-status', {})).value.phase, 'planned')
    // 显式确认后强制重跑：已注释条目被覆盖、进度按合并清单计。
    const forced = await handler('skills-batch-run', { planId: replanned.value.planId, lang: 'zh', forceAnnotated: true })
    assert.equal(forced.ok, true)
    let forcedStatus = null
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const status = await handler('skills-batch-status', {})
      if (status.value.phase !== 'running') {
        forcedStatus = status.value
        assert.equal(status.value.phase, 'done')
        assert.equal(status.value.done, 2)
        assert.equal(status.value.failures.length, 0)
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.notEqual(forcedStatus, null)
    assert.equal(llmState.streamCalls.length, 4)
    assert.match(llmState.streamCalls[2].messages[0].content[0].text, /Alpha body/)
    assert.match(llmState.streamCalls[3].messages[0].content[0].text, /Beta body/)
    const overwritten = JSON.parse(await readFile(join(dshHome, 'dsh-service-skills-index.json'), 'utf8'))
    const notes = Object.values(overwritten.entries).map((record) => record.note.description)
    assert.ok(notes.includes('Alpha redone') && notes.includes('Beta redone'))
    // 技能文件依旧零改动；两名条目保持已注释（覆盖后仍是注释态，不会再次进未确认候选）。
    assert.equal(await readFile(join(workspace, '.dsh', 'skills', 'alpha', 'SKILL.md'), 'utf8'), SKILL_FILE_ALPHA)
    assert.equal(await readFile(join(agentsHome, 'skills', 'beta.md'), 'utf8'), SKILL_FILE_BETA)
  })
})

test('skill pure helpers: loose booleans, draft sanitizing, and multi-line description splice', () => {
  assert.equal(evaluateSkillFile('no frontmatter').invalid, 'missing-frontmatter')
  assert.equal(evaluateSkillFile('---\nname: Bad Name\ndescription: x\n---\nb').invalid, 'invalid-name')
  assert.equal(evaluateSkillFile('---\nname: ok\n---\nb').invalid, 'missing-description')
  assert.deepEqual(evaluateSkillFile(SKILL_FILE_BETA).invocation, { modelInvocable: true, userInvocable: true, legacyKeys: [] })

  const draft = extractSkillDraftJson('noise {"description":"a\\nb\u0000c","whenToUse":"u"} trailing')
  // 裸 NUL 在 parse 前剥除，\n 转义解析后折叠为单个空格。
  assert.equal(draft.description, 'a bc')
  assert.throws(() => extractSkillDraftJson('{"description":"   "}'))

})

test('a directory hit by both the workspace and user root rules is scanned once under the higher-priority source', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-skills-dup-home-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-skills-dup-ws-'))
  t.after(() => Promise.all([
    rm(dshHome, { recursive: true, force: true }),
    rm(workspace, { recursive: true, force: true }),
  ]))
  await mkdir(join(workspace, '.agents', 'skills'), { recursive: true })
  await writeFile(join(workspace, '.agents', 'skills', 'beta.md'), SKILL_FILE_BETA)
  const { handler } = createHost({
    services: { workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] } },
    env: { DSH_HOME: dshHome },
  })
  // HOME 指向工作区父目录的部署里，~/.agents/skills 与 <workspace>/.agents/skills 是同一目录：
  // 必须只出一组候选（project-agents 赢），而不是双份互标遮蔽。
  await withAgentsHome(join(workspace, '.agents'), async () => {
    const listed = await handler('skills-list', {})
    assert.equal(listed.ok, true)
    const betas = listed.value.entries.filter((entry) => entry.name === 'beta')
    assert.equal(betas.length, 1)
    assert.equal(betas[0].source, 'project-agents')
    assert.equal(betas[0].shadowed, false)
    const agentRoots = listed.value.roots.filter((root) => root.source === 'project-agents' || root.source === 'user-agents')
    assert.equal(agentRoots.length, 1)
    assert.equal(agentRoots[0].source, 'project-agents')
  })
})

test('skills-describe surfaces empty-output finish reasons and recovers via bigger budget or whole-block fallback', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-skills-empty-home-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-skills-empty-ws-'))
  t.after(() => Promise.all([
    rm(dshHome, { recursive: true, force: true }),
    rm(workspace, { recursive: true, force: true }),
  ]))
  await mkdir(join(workspace, '.agents', 'skills'), { recursive: true })
  await writeFile(join(workspace, '.agents', 'skills', 'beta.md'), SKILL_FILE_BETA)
  // 响应脚本：第一轮只给推理流并以 max-tokens 截断；重试（4 倍预算）返回正文。
  const llmState = { streamCalls: [] }
  const buildLlm = (responses) => ({
    listProviders: () => [{ id: 'prov', name: 'Provider' }],
    listModels: async () => [{ id: 'm1', name: 'Model One' }],
    stream(options) {
      llmState.streamCalls.push(options)
      const response = responses.shift()
      return (async function* generate() {
        if (response === '__REASONING_TRUNCATED__') {
          yield { type: 'reasoning-delta', index: 0, text: 'thinking...' }
          yield { type: 'finish', reason: { kind: 'max-tokens' } }
          return
        }
        if (response && response.__BLOCK__) {
          yield { type: 'block-end', index: 0, block: { type: 'text', text: response.__BLOCK__ } }
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: response }
      })()
    },
  })

  const { handler } = createHost({
    services: {
      workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
      llm: buildLlm(['__REASONING_TRUNCATED__', '__REASONING_TRUNCATED__', '{"description":"恢复后的中文描述","whenToUse":"恢复后的用法"}']),
      agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
    },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(join(workspace, '.agents'), async () => {
    const listed = await handler('skills-list', {})
    const beta = listed.value.entries.find((entry) => entry.name === 'beta')
    const described = await handler('skills-describe', { id: beta.id, provider: 'prov', model: 'm1' })
    assert.equal(described.ok, true)
    assert.deepEqual(described.value.draft, { description: '恢复后的中文描述', usage: '恢复后的用法' })
    const entries = (await handler('skills-describe-log', { id: beta.id })).value.logs
    const byCode = (code) => entries.filter((entry) => entry.code === code)
    const finishEntry = byCode('finish-reasoning-only')[0]
    assert.equal(finishEntry.params.kind, 'max-tokens')
    assert.equal(llmState.streamCalls.length, 3)
    assert.equal(byCode('attempt')[2].params.n, 3)
    assert.match(byCode('failed-retry')[0].params.message, /^empty-output:max-tokens$/)
    assert.notEqual(byCode('parsed')[0], undefined)

    // 整块兜底：适配器不发 text-delta 时从 block-end 提取。
    const fallbackHost = createHost({
      services: {
        workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
        llm: buildLlm([{ __BLOCK__: '{"description":"整块描述","whenToUse":""}' }]),
        agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
      },
      env: { DSH_HOME: dshHome },
    })
    const described2 = await fallbackHost.handler('skills-describe', { id: beta.id, provider: 'prov', model: 'm1' })
    assert.equal(described2.ok, true)
    assert.equal(described2.value.draft.description, '整块描述')
  })
})

test('skills-batch-plan validates the model route against the whitelist', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({
    services: {
      workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
      llm: skillLlmMock({ streamCalls: [], responses: [] }),
      agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
    },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    // 白名单外的 provider/model 组合拒绝：批量路由与单条 describe 同一道闸。
    assert.equal((await handler('skills-batch-plan', { provider: 'other', model: 'm1' })).error, 'invalid-model-route')
    assert.equal((await handler('skills-batch-plan', { provider: 'prov', model: 'nope' })).error, 'invalid-model-route')
    const planned = await handler('skills-batch-plan', { provider: 'prov', model: 'm1' })
    assert.equal(planned.ok, true)
  })
})

test('skills-batch-cancel interrupts the in-flight LLM call and settles without retrying', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const streamCalls = []
  const llm = {
    listProviders: () => [{ id: 'prov', name: 'Provider' }],
    listModels: async () => [{ id: 'm1', name: 'Model One' }],
    stream(options) {
      streamCalls.push(options)
      // 挂起直到 signal 中断：模拟一条慢生成。
      return (async function* () {
        await new Promise((resolve, reject) => {
          if (options.signal?.aborted) { reject(new Error('batch-cancelled')); return }
          options.signal?.addEventListener('abort', () => reject(new Error('batch-cancelled')))
        })
      })()
    },
  }
  const { handler } = createHost({
    services: {
      workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
      llm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
    },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const planned = await handler('skills-batch-plan', { provider: 'prov', model: 'm1' })
    assert.equal((await handler('skills-batch-run', { planId: planned.value.planId })).ok, true)
    // 等第一条进入在途（stream 调用发生）再取消。
    for (let attempt = 0; attempt < 100 && streamCalls.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.equal(streamCalls.length, 1)
    const cancelled = await handler('skills-batch-cancel', {})
    assert.equal(cancelled.ok, true)
    let settled = null
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const status = await handler('skills-batch-status', {})
      if (status.value.phase !== 'running') { settled = status.value; break }
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    // 取消中断在途调用：批次落为 cancelled、零完成、不重试、不记条目失败。
    assert.notEqual(settled, null)
    assert.equal(settled.phase, 'cancelled')
    assert.equal(settled.done, 0)
    assert.equal(settled.failures.length, 0)
    assert.equal(streamCalls.length, 1)
    // 未带 lang 的批量运行按英文模板兜底。
    assert.match(streamCalls[0].system, /MUST be written in English/)
  })
})

test('concurrent skills-note-save writes are serialized and both persist', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({
    services: { workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] } },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const listed = await handler('skills-list', {})
    const alpha = listed.value.entries.find((entry) => entry.name === 'alpha' && entry.source === 'project-dsh')
    const beta = listed.value.entries.find((entry) => entry.name === 'beta')
    // 并发保存两条注释：写队列串行化后磁盘上两条都在（旧实现互相覆盖会丢一条）。
    await Promise.all([
      handler('skills-note-save', { id: alpha.id, patch: { description: 'A 注释', usage: '' } }),
      handler('skills-note-save', { id: beta.id, patch: { description: 'B 注释', usage: '' } }),
    ])
    const index = JSON.parse(await readFile(join(dshHome, 'dsh-service-skills-index.json'), 'utf8'))
    const notes = Object.values(index.entries).map((record) => record.note.description).sort()
    assert.deepEqual(notes, ['A 注释', 'B 注释'])
  })
})
