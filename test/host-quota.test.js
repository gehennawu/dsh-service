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

test('opencode-go parser maps percent-only windows and tolerates missing fields', () => {
  assert.deepEqual(normalizeOpencodeUsage(OPENCODE_FIXTURE), {
    windows: [
      { id: 'rolling', percent: 0, resetsAt: '2026-08-23T11:16:13.823Z' },
      { id: 'weekly', percent: 14, resetsAt: '2026-08-24T00:00:00.823Z' },
      { id: 'monthly', percent: 7, resetsAt: '2026-09-21T06:16:35.823Z' },
    ],
  })
  // 非数字 percent 逐窗口跳过、截断到 [0,100]、未知窗口 id 忽略、resetsAt 缺失不造数。
  assert.deepEqual(
    normalizeOpencodeUsage({
      usage: {
        rolling: { percent: 150 },
        weekly: { percent: -5 },
        monthly: { percent: 'x', resetsAt: 'ignored' },
        extra: { percent: 3 },
      },
    }).windows,
    [
      { id: 'rolling', percent: 100 },
      { id: 'weekly', percent: 0 },
    ],
  )
  assert.deepEqual(normalizeOpencodeUsage(undefined).windows, [])
  assert.deepEqual(normalizeOpencodeUsage({ usage: null }).windows, [])
})

test('quota config parsing falls back safely on corruption and drops unknown kinds', () => {
  const emptyConfig = { version: 1, kinds: {}, resetCards: [], allowedHosts: {}, realmCaps: {}, paused: {}, credentialRefs: {} }
  assert.deepEqual(parseQuotaConfigText('not json'), emptyConfig)
  assert.deepEqual(parseQuotaConfigText('{"version":99,"kinds":{"p":"opencode-go"}}'), emptyConfig)
  assert.deepEqual(parseQuotaConfigText('{"version":1,"kinds":{"p":"mystery","q":"opencode-go"}}'), { ...emptyConfig, kinds: { q: 'opencode-go' } })
  assert.deepEqual(parseQuotaConfigText('{"version":1,"kinds":[] }'), emptyConfig)
  // null = 显式停用，必须原样保留。
  assert.deepEqual(parseQuotaConfigText('{"version":1,"kinds":{"p":null,"q":"opencode-go"}}'), { ...emptyConfig, kinds: { p: null, q: 'opencode-go' } })
  // resetCards（v0.20 免次数）：provider 必填，label/expiresAt 可选，remaining 不再保留；id 缺失按原始位置合成。
  // realmCaps（油表分母覆盖）：合法条目保留、非法条目整条丢弃，且不影响其它区块。
  const withRealmCaps = parseQuotaConfigText(JSON.stringify({
    version: 1,
    kinds: { wb: 'workbuddy' },
    realmCaps: { wb: { cn: 300000000, global: '150000000', bad: -1, 'no space': 5 }, other: 'nope', ghost: {} },
  }))
  assert.deepEqual(withRealmCaps.realmCaps, { wb: { cn: 300000000, global: 150000000 } })
  assert.deepEqual(withRealmCaps.kinds, {}, 'removed WorkBuddy adaptation is ignored without changing legacy caps')
  assert.deepEqual(parseQuotaConfigText(JSON.stringify({ version: 1, kinds: {}, realmCaps: [1, 2] })).realmCaps, {})
  const withCards = parseQuotaConfigText(JSON.stringify({
    version: 1,
    kinds: {},
    resetCards: [
      { provider: 'zai-coding-cn', label: '周额度重置卡', remaining: 2.4, expiresAt: '2026-09-01' },
      { provider: 'zai-coding-cn', remaining: -3 },
      { remaining: 1 },
      { provider: 'x' },
      'garbage',
      null,
    ],
  }))
  assert.deepEqual(withCards.resetCards, [
    { id: 'legacy-0', provider: 'zai-coding-cn', label: '周额度重置卡', expiresAt: '2026-09-01' },
    { id: 'legacy-1', provider: 'zai-coding-cn' },
    { id: 'legacy-3', provider: 'x' },
  ])
  // paused（暂停额度查询）：只收显式 true；缺省/非法值等同启用，非法 provider 键整条丢弃。
  const withPaused = parseQuotaConfigText(JSON.stringify({
    version: 1,
    kinds: { p: 'opencode-go' },
    paused: { p: true, q: 'yes', r: 1, s: false, '': true, ['x'.repeat(129)]: true },
  }))
  assert.deepEqual(withPaused.paused, { p: true })
  assert.deepEqual(parseQuotaConfigText(JSON.stringify({ version: 1, kinds: {}, paused: [true] })).paused, {})
})

test('reset card expiry interprets the wall-clock string in the client timezone, not the host one', () => {
  const dayEndUtc = Date.parse('2026-09-30T00:00:00Z') + 24 * 60 * 60 * 1000 - 1
  // 纯日期在 UTC 客户端（offset 0）：当日 23:59:59.999 —— 「9-30 到期」整天还有效，
  // 不是当天零点一过就失效。
  assert.equal(resetCardExpiryMs('2026-09-30', 0), dayEndUtc)
  // 同一张卡在 UTC+8 客户端（getTimezoneOffset = -480）：那是北京时间 9-30 的末尾，
  // 换算成绝对时刻比 UTC 的当日末尾早 8 小时。
  const dayEndPlus8 = Date.parse('2026-09-30T15:59:59.999Z')
  assert.equal(resetCardExpiryMs('2026-09-30', -480), dayEndPlus8)
  // datetime-local 是「用户墙上时间」：UTC+8 的 08:00 就是 00:00Z，与宿主时区无关。
  assert.equal(resetCardExpiryMs('2026-09-30T08:00', 0), Date.parse('2026-09-30T08:00:00Z'))
  assert.equal(resetCardExpiryMs('2026-09-30T08:00', -480), Date.parse('2026-09-30T00:00:00Z'))
  assert.equal(resetCardExpiryMs('2026-09-30T08:00', 300), Date.parse('2026-09-30T13:00:00Z'))
  // 带偏移的绝对串：任何客户端时区都是同一时刻。
  assert.equal(resetCardExpiryMs('2026-09-30T08:00:00Z', 0), Date.parse('2026-09-30T08:00:00Z'))
  assert.equal(resetCardExpiryMs('2026-09-30T08:00:00Z', -480), Date.parse('2026-09-30T08:00:00Z'))
  assert.equal(resetCardExpiryMs('2026-09-30T08:00:00+08:00', 300), Date.parse('2026-09-30T08:00:00+08:00'))
  // 无时区串但拿不到客户端偏移：不判定（null），绝不按宿主时区猜——那正是「界面已过期、
  // 宿主仍判未过期」的成因（本机容器 UTC，浏览器 UTC+8 时同一张卡两边结论相反）。
  assert.equal(resetCardExpiryMs('2026-09-30', undefined), null)
  assert.equal(resetCardExpiryMs('2026-09-30T08:00', undefined), null)
  assert.equal(resetCardExpiryMs('2026-09-30', 'nonsense'), null)
  // 缺失/不可解析 → 永不过期。
  assert.equal(resetCardExpiryMs('', 0), null)
  assert.equal(resetCardExpiryMs('   ', 0), null)
  assert.equal(resetCardExpiryMs('not-a-date', 0), null)
  assert.equal(resetCardExpiryMs(undefined, 0), null)
  assert.equal(resetCardExpiryMs(12345, 0), null)

  // 到期判定：严格早于 now 才算过期（正好等于到期时刻仍算有效）。
  assert.equal(isResetCardExpired({ expiresAt: '2026-09-30' }, dayEndUtc - 1, 0), false)
  assert.equal(isResetCardExpired({ expiresAt: '2026-09-30' }, dayEndUtc, 0), false)
  assert.equal(isResetCardExpired({ expiresAt: '2026-09-30' }, dayEndUtc + 1, 0), true)
  // 同一时刻、同一张卡：UTC+8 已过期而 UTC 尚未 —— 这正是修复前两边打架的那一幕。
  const straddle = Date.parse('2026-09-30T16:30:00Z')
  assert.equal(isResetCardExpired({ expiresAt: '2026-09-30' }, straddle, 0), false, 'UTC: 9-30 尚未结束')
  assert.equal(isResetCardExpired({ expiresAt: '2026-09-30' }, straddle, -480), true, 'UTC+8: 9-30 已结束')
  // 无到期时间：只手动移除，永不自动过期。
  assert.equal(isResetCardExpired({}, Date.now(), 0), false)
})

test('reset card expiry uses target-date DST rules and rejects invalid timezone inputs', () => {
  const zone = 'America/New_York'
  assert.equal(resetCardExpiryMs('2026-12-01T08:00', 240, zone), Date.parse('2026-12-01T13:00:00Z'))
  assert.equal(resetCardExpiryMs('2026-07-01T08:00', 300, zone), Date.parse('2026-07-01T12:00:00Z'))
  assert.equal(resetCardExpiryMs('2026-03-08', 300, zone), Date.parse('2026-03-09T03:59:59.999Z'))
  assert.equal(resetCardExpiryMs('2026-11-01', 240, zone), Date.parse('2026-11-02T04:59:59.999Z'))
  assert.equal(resetCardExpiryMs('2026-11-01T01:30', 300, zone), Date.parse('2026-11-01T05:30:00Z'), 'overlap selects the earlier instant like browser Date')
  assert.equal(resetCardExpiryMs('2026-03-08T02:30', 300, zone), null, 'nonexistent legacy wall time is not migrated or pruned')
  for (const offset of [false, [], '0', 841, -841, 1.5]) assert.equal(resetCardExpiryMs('2026-12-01T08:00', offset), null)
  assert.equal(resetCardExpiryMs('2026-12-01T08:00', 240, 'Invalid/Zone'), null)
  const config = { resetCards: [{ id: 'winter', expiresAt: '2026-12-01T08:00' }] }
  assert.equal(pruneExpiredResetCards(config, Date.parse('2026-12-01T12:30Z'), 240, zone), false)
  assert.equal(pruneExpiredResetCards(config, Date.parse('2026-12-01T13:01Z'), 240, zone), true)
})

test('pruneExpiredResetCards drops only expired cards and reports whether anything changed', () => {
  const config = {
    version: 1,
    kinds: {},
    resetCards: [
      { id: 'past', provider: 'zai-coding-cn', expiresAt: '2020-01-01' },
      { id: 'future', provider: 'zai-coding-cn', expiresAt: '2099-01-01' },
      { id: 'never', provider: 'opencode-go' },
    ],
  }
  const changed = pruneExpiredResetCards(config, Date.now(), 0)
  assert.equal(changed, true)
  assert.deepEqual(config.resetCards.map((card) => card.id), ['future', 'never'])
  // 第二次跑无过期项 → 报告「无变更」，调用方据此避免重复落盘。
  assert.equal(pruneExpiredResetCards(config, Date.now(), 0), false)
  assert.deepEqual(config.resetCards.map((card) => card.id), ['future', 'never'])
  // 拿不到客户端偏移时，无时区卡不参与判定 → 不误删（保留人工核查的机会）。
  const unknownTz = { resetCards: [{ id: 'naive', provider: 'zai', expiresAt: '2020-01-01' }] }
  assert.equal(pruneExpiredResetCards(unknownTz, Date.now(), undefined), false)
  assert.deepEqual(unknownTz.resetCards.map((card) => card.id), ['naive'])
  // 空/缺字段安全。
  assert.equal(pruneExpiredResetCards({ resetCards: [] }, Date.now(), 0), false)
  assert.equal(pruneExpiredResetCards({}, Date.now(), 0), false)
  assert.equal(pruneExpiredResetCards(undefined, Date.now(), 0), false)
})

test('readLlmProviders uses the resolved descriptor without consulting legacy settings.get', () => {
  const providers = { cpa: { displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' } }
  const expected = [{ name: 'cpa', displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' }]

  let getCalls = 0
  assert.deepEqual(readLlmProviders({
    get: () => { getCalls++; return { providers: { stale: {} } } },
    ...quotaSettings(providers),
  }), expected)
  assert.equal(getCalls, 0)
  assert.deepEqual(readLlmProviders({ describe: () => [{ ns: 'llm-pi-ai', user: { providers } }] }), expected)

  // 已解析的 value 优先，避免用户层覆盖掉其他 provider。
  const descriptors = [{
    ns: 'llm-pi-ai',
    schema: {},
    value: { providers: { bundle: { baseURL: 'https://bundle.example' }, cpa: { displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' } } },
    user: { providers: { cpa: { displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' } } },
    revision: 3,
  }]
  assert.deepEqual(readLlmProvidersFromDescribe({ describe: () => descriptors }), [
    { name: 'bundle', displayName: 'bundle', baseURL: 'https://bundle.example', apiKeyEnv: '' },
    ...expected,
  ])
  assert.deepEqual(readLlmProviders({ describe: () => descriptors }), [
    { name: 'bundle', displayName: 'bundle', baseURL: 'https://bundle.example', apiKeyEnv: '' },
    ...expected,
  ])

  // 形状不符或 describe 抛错时安全降级为空表。
  assert.deepEqual(readLlmProviders({}), [])
  assert.deepEqual(readLlmProviders({ get: () => { throw new Error('removed') } }), [])
  assert.deepEqual(readLlmProviders({ get: () => { throw new Error('removed') }, describe: () => { throw new Error('boom') } }), [])
  assert.deepEqual(readLlmProvidersFromDescribe({ describe: () => [{ ns: 'other', value: {} }] }), [])
  assert.deepEqual(readLlmProvidersFromDescribe({ describe: () => 'nope' }), [])
  assert.deepEqual(readLlmProvidersFromDescribe(undefined), [])
})

test('usageSessionFailure classifies V4 migration refusals by class name, machine code, and legacy wording', () => {
  // 0.1.7-alpha.1 的 V3→V4 fail-closed：错误类名是稳定标识，不能只认文案。
  const named = Object.assign(new Error('somewhere deep'), { name: 'SessionFormatUnsupportedMigrationError' })
  assert.equal(usageSessionFailure('s1', named, 'read', false).code, 'format-migration-failed')
  assert.equal(usageSessionFailure('s1', named, 'fold', true).code, 'format-migration-failed')
  // 机器码（下游包装层把类名拍成码）。
  assert.equal(usageSessionFailure('s1', Object.assign(new Error('x'), { code: 'SESSION_FORMAT_UNSUPPORTED_MIGRATION' }), 'read', false).code, 'format-migration-failed')
  // 旧口径文案兜底（0.1.3~0.1.6）。
  assert.equal(usageSessionFailure('s1', new Error('@deepseek-ai/dsh-session-format-v2-to-v3 refuses this format v2 Session: x'), 'read', false).code, 'format-migration-failed')
  // 其余错误仍按阶段分档，不被迁移规则吞掉。
  assert.equal(usageSessionFailure('s1', new Error('random'), 'read', false).code, 'session-read-failed')
  assert.equal(usageSessionFailure('s1', new Error('random'), 'fold', true).code, 'session-fold-failed')
  // 绝不把原始异常文本落盘（可能含路径/凭据）。
  const leaky = new Error('path=/home/node/.dsh/secret token=abc')
  const failure = usageSessionFailure('s1', leaky, 'read', false)
  assert.equal(JSON.stringify(failure).includes('secret'), false)
  assert.equal(JSON.stringify(failure).includes('abc'), false)
})

test('readLlmProviders normalizes profiles and tolerates missing settings service', () => {
  assert.deepEqual(readLlmProviders(undefined), [])
  assert.deepEqual(readLlmProviders({ get: () => undefined }), [])
  assert.deepEqual(readLlmProviders({ get: () => { throw new Error('boom') } }), [])
  assert.deepEqual(
    readLlmProviders(quotaSettings({
      a: { displayName: 'A 供应商', baseURL: 'https://a.example///', apiKeyEnv: 'A_KEY' },
      b: { models: [] },
    })),
    [
      { name: 'a', displayName: 'A 供应商', baseURL: 'https://a.example', apiKeyEnv: 'A_KEY' },
      { name: 'b', displayName: 'b', baseURL: '', apiKeyEnv: '' },
    ],
  )
})

test('quota throttle enforces single-flight, TTL, min interval, and capped exponential backoff', () => {
  const throttle = createQuotaThrottle({ successTtlMs: 60_000, minIntervalMs: 15_000, backoffBaseMs: 30_000, backoffMaxMs: 15 * 60_000 })
  let now = 1_000_000
  // 单飞：进行中一律拒绝且 nextAllowedAt 未知。
  assert.equal(throttle.attempt('p', now).ok, true)
  const busy = throttle.attempt('p', now + 1)
  assert.equal(busy.ok, false)
  assert.equal(busy.reason, 'inflight')
  assert.equal(busy.nextAllowedAt, null)
  throttle.settle('p', { ok: true, windows: [{ id: 'weekly', percent: 14 }] }, now + 2)
  const view = throttle.view('p', now + 2)
  assert.equal(view.refreshing, false)
  assert.deepEqual(view.windows, [{ id: 'weekly', percent: 14 }])
  assert.equal(view.fetchedAt, now + 2)
  assert.equal(view.lastError, undefined)
  // 成功 TTL 内拒绝（fresh），TTL 恰好过期后放行。
  assert.equal(throttle.attempt('p', now + 3).reason, 'fresh')
  assert.equal(throttle.attempt('p', now + 2 + 60_000).ok, true)
  throttle.settle('p', { ok: true, windows: [] }, now + 2 + 60_000)

  // 最小上游间隔：TTL 置 0 单独验证 15s 间隔规则。
  const tight = createQuotaThrottle({ successTtlMs: 0, minIntervalMs: 15_000, backoffBaseMs: 30_000, backoffMaxMs: 60_000 })
  const t0 = 500_000
  assert.equal(tight.attempt('p', t0).ok, true)
  tight.settle('p', { ok: true, windows: [{ id: 'rolling', percent: 1 }] }, t0 + 1)
  const intervalDenial = tight.attempt('p', t0 + 10_000)
  assert.equal(intervalDenial.reason, 'interval')
  assert.equal(intervalDenial.nextAllowedAt, t0 + 15_000)
  assert.equal(tight.attempt('p', t0 + 15_000).ok, true)

  // 失败指数退避（瞬时类）：30s 起步 ×2、封顶 60s（此实例配置），成功后清零。
  // 确定性码（4xx/凭据类/坏载荷）走「手动模式」而非退避，见下一个用例。
  const backoff = createQuotaThrottle({ successTtlMs: 0, minIntervalMs: 0, backoffBaseMs: 30_000, backoffMaxMs: 60_000 })
  const b0 = 900_000
  assert.equal(backoff.attempt('a', b0).ok, true)
  backoff.settle('a', { ok: false, code: 'network' }, b0)
  let denial = backoff.attempt('a', b0 + 1)
  assert.equal(denial.reason, 'backoff')
  assert.equal(denial.nextAllowedAt, b0 + 30_000)
  assert.equal(backoff.attempt('a', b0 + 30_000).ok, true)
  backoff.settle('a', { ok: false, code: 'timeout' }, b0 + 30_000)
  denial = backoff.attempt('a', b0 + 31_000)
  assert.equal(denial.nextAllowedAt, b0 + 90_000)
  assert.equal(backoff.attempt('a', b0 + 90_000).ok, true)
  backoff.settle('a', { ok: false, code: 'http-status:503' }, b0 + 90_000)
  denial = backoff.attempt('a', b0 + 91_000)
  assert.equal(denial.nextAllowedAt, b0 + 150_000)
  assert.equal(backoff.view('a', b0 + 91_000).lastError, 'http-status:503')
  assert.equal(backoff.view('a', b0 + 91_000).manualOnly, false) // 5xx 不锁：上游故障可能自愈
  assert.equal(backoff.attempt('a', b0 + 150_000).ok, true)
  backoff.settle('a', { ok: true, windows: [{ id: 'monthly', percent: 2 }] }, b0 + 150_000)
  assert.equal(backoff.view('a', b0 + 151_000).lastError, undefined)
  assert.deepEqual(backoff.view('a', b0 + 151_000).windows, [{ id: 'monthly', percent: 2 }])
})

test('quota throttle latches deterministic failures into manual-only and keeps manual retry available', () => {
  const throttle = createQuotaThrottle({ successTtlMs: 60_000, minIntervalMs: 15_000, manualCooldownMs: 5_000, backoffBaseMs: 30_000, backoffMaxMs: 60_000 })
  const t0 = 700_000

  // 确定性失败（凭据被上游拒绝）→ 手动模式：自动路径一律拒绝，且不再报「下次自动重试时刻」。
  assert.equal(throttle.attempt('p', t0).ok, true)
  throttle.settle('p', { ok: false, code: 'credential-rejected', detail: 'Authentication Fails' }, t0)
  const latched = throttle.attempt('p', t0 + 1)
  assert.equal(latched.ok, false)
  assert.equal(latched.reason, 'manual-only')
  assert.equal(latched.nextAllowedAt, null)
  const view = throttle.view('p', t0 + 1)
  assert.equal(view.manualOnly, true)
  assert.equal(view.nextAllowedAt, null)
  assert.equal(view.lastError, 'credential-rejected')
  // 时间流逝不会解锁（严格：只有手动成功才回归自动）。
  assert.equal(throttle.attempt('p', t0 + 30 * 60_000).reason, 'manual-only')

  // 手动重试：跳过手动模式与退避/TTL/间隔，但受不可绕过的手动冷却约束。
  assert.equal(throttle.force('p', t0 + 2).ok, true)
  assert.equal(throttle.attempt('p', t0 + 2, { manual: true }).ok, true)
  // 手动重试又失败 → 重新锁定（不会因为「刚手动过」就放开自动）。
  throttle.settle('p', { ok: false, code: 'credential-rejected' }, t0 + 3)
  assert.equal(throttle.attempt('p', t0 + 4).reason, 'manual-only')
  assert.equal(throttle.force('p', t0 + 4).reason, 'cooldown')      // 冷却内的第二次点击
  assert.equal(throttle.force('p', t0 + 4).nextAllowedAt, t0 + 2 + 5_000)
  // 再过冷却后手动成功 → 解锁并回归自动（TTL 仍按成功时刻计算）。
  assert.equal(throttle.force('p', t0 + 10_000).ok, true)
  assert.equal(throttle.attempt('p', t0 + 10_000, { manual: true }).ok, true)
  throttle.settle('p', { ok: true, windows: [] }, t0 + 10_001)
  const unlocked = throttle.view('p', t0 + 10_002)
  assert.equal(unlocked.manualOnly, false)
  assert.equal(unlocked.nextAllowedAt, t0 + 10_001 + 60_000)

  // 用户写操作（保存凭据 / 改适配）清锁：那本身就是手动动作，且凭据类错误的「手动连接」
  // 正是保存后立刻重试。
  assert.equal(throttle.attempt('q', t0).ok, true)
  throttle.settle('q', { ok: false, code: 'mgmt-banned', detail: 'IP banned due to too many failed attempts' }, t0)
  assert.equal(throttle.view('q', t0 + 1).manualOnly, true)
  assert.equal(throttle.resetGates('q').ok, true)
  assert.equal(throttle.view('q', t0 + 1).manualOnly, false)
  assert.equal(throttle.attempt('q', t0 + 1).ok, true)

  // 矩阵抽样：4xx / 坏载荷 / 无订阅 / 管理面未启用都锁；瞬时类不锁。
  const latchedCodes = ['http-status:401', 'upstream-status:403', 'bad-payload:shape', 'no-subscription', 'mgmt-disabled', 'host-not-pinned', 'transport-unavailable', 'no-base-url']
  for (const [index, code] of latchedCodes.entries()) {
    const provider = `latched-${index}`
    throttle.attempt(provider, t0)
    throttle.settle(provider, { ok: false, code }, t0)
    assert.equal(throttle.view(provider, t0 + 1).manualOnly, true, `${code} 应转手动`)
  }
  for (const [index, code] of ['network', 'network-transient', 'timeout', 'http-status:500', 'upstream-error', 'cancelled'].entries()) {
    const provider = `transient-${index}`
    throttle.attempt(provider, t0)
    throttle.settle(provider, { ok: false, code }, t0)
    assert.equal(throttle.view(provider, t0 + 1).manualOnly, false, `${code} 不应转手动`)
  }
})

test('fetchProviderUsage GETs the given endpoint with Bearer and reports stable error codes', async (t) => {
  const originalGet = https.get
  t.after(() => { https.get = originalGet })
  {
    https.get = (url, options, callback) => {
      assert.equal(String(url), 'https://x.example/v1/usage') // 端点由 quotaEndpointFor 解析后透传
      assert.equal(options.headers.Authorization, 'Bearer k')
      const response = new EventEmitter()
      response.statusCode = 200
      response.setEncoding = () => {}
      const request = new EventEmitter()
      request.destroy = () => {}
      process.nextTick(() => {
        callback(response)
        response.emit('data', '{"usage":{}}')
        response.emit('end')
      })
      return request
    }
    assert.deepEqual(await fetchProviderUsage('https://x.example/v1/usage', 'Bearer k'), { usage: {} })
  }
  {
    // 非 2xx 也要读完错误正文（真实响应必然 end）：状态码进错误码后缀，上游原话进 error.detail。
    https.get = (url, options, callback) => {
      const response = new EventEmitter()
      response.statusCode = 403
      response.setEncoding = () => {}
      const request = new EventEmitter()
      request.destroy = () => {}
      process.nextTick(() => {
        callback(response)
        response.emit('data', JSON.stringify({ error: { message: 'Authentication Fails, Your api key: ****abcd is invalid' } }))
        response.emit('end')
      })
      return request
    }
    await assert.rejects(fetchProviderUsage('https://x.example/usage', ''), (error) =>
      quotaErrorCode(error) === 'http-status:403'
      && error.status === 403
      && error.detail === 'Authentication Fails, Your api key: ****abcd is invalid')
  }
  {
    https.get = (url, options, callback) => {
      const response = new EventEmitter()
      response.statusCode = 200
      response.setEncoding = () => {}
      const request = new EventEmitter()
      request.destroy = () => {}
      process.nextTick(() => {
        callback(response)
        response.emit('data', 'oops')
        response.emit('end')
      })
      return request
    }
    await assert.rejects(fetchProviderUsage('https://x.example/usage', ''), (error) => quotaErrorCode(error) === 'bad-payload')
  }
  {
    https.get = (url, options, callback) => {
      const response = new EventEmitter()
      response.statusCode = 200
      response.setEncoding = () => {}
      const request = new EventEmitter()
      request.destroy = () => {}
      process.nextTick(() => {
        callback(response)
        response.emit('data', 'x'.repeat(80 * 1024))
        response.emit('end')
      })
      return request
    }
    await assert.rejects(fetchProviderUsage('https://x.example/usage', ''), (error) => quotaErrorCode(error) === 'bad-payload')
  }
})

test('fetchProviderUsage turns the upstream error body into a redacted, bounded reason', async (t) => {
  const originalGet = https.get
  t.after(() => { https.get = originalGet })
  const stub = (status, body) => {
    https.get = (url, options, callback) => {
      const response = new EventEmitter()
      response.statusCode = status
      response.setEncoding = () => {}
      const request = new EventEmitter()
      request.destroy = () => {}
      process.nextTick(() => {
        callback(response)
        if (body !== undefined) response.emit('data', body)
        response.emit('end')
      })
      return request
    }
  }

  // DeepSeek 式 OpenAI 错误信封：状态码随错误码后缀下发，message 进 detail（用户点名的排查线索）。
  stub(401, JSON.stringify({ error: { message: 'Authentication Fails, Your api key: ****abcd is invalid', type: 'authentication_error' } }))
  await assert.rejects(fetchProviderUsage('https://x.example/usage', 'Bearer sk-secret-1234567890'), (error) =>
    quotaErrorCode(error) === 'http-status:401'
    && error.status === 401
    && error.detail === 'Authentication Fails, Your api key: ****abcd is invalid')

  // 上游把 Authorization 原样回显（或错误页含 token）时必须脱敏：整头值与裸值都抹成 ***。
  stub(400, JSON.stringify({ message: 'bad header: Bearer sk-secret-1234567890 / sk-secret-1234567890' }))
  await assert.rejects(fetchProviderUsage('https://x.example/usage', 'Bearer sk-secret-1234567890'), (error) =>
    error.detail === 'bad header: *** / ***')

  // 非 JSON（CDN/网关 HTML 错误页）去标签退化成一行，绝不把整页塞进提示。
  stub(429, '<html><head><title>429</title></head><body><h1>Too Many Requests</h1></body></html>')
  await assert.rejects(fetchProviderUsage('https://x.example/usage', ''), (error) =>
    quotaErrorCode(error) === 'http-status:429' && error.detail === '429 Too Many Requests')

  // 只有状态码、没有正文：detail 缺省但状态码仍在，界面照样能显示「HTTP 500」。
  stub(500, undefined)
  await assert.rejects(fetchProviderUsage('https://x.example/usage', ''), (error) =>
    quotaErrorCode(error) === 'http-status:500' && error.detail === undefined)

  // 错误详情只读头部一小段：超大错误页不会把失败拖到超时，也不会整页进内存。
  stub(502, `<html>${'x'.repeat(64 * 1024)}</html>`)
  await assert.rejects(fetchProviderUsage('https://x.example/usage', ''), (error) =>
    quotaErrorCode(error) === 'http-status:502' && typeof error.detail === 'string' && error.detail.length <= 256)
})

test('quotaErrorCode keeps transport status suffixes and normalizes internal detail tails', () => {
  assert.equal(quotaErrorCode(new Error('http-status:401')), 'http-status:401')
  assert.equal(quotaErrorCode(new Error('upstream-status:404')), 'upstream-status:404')
  assert.equal(quotaErrorCode(new Error('bad-payload:shape')), 'bad-payload')
  assert.equal(quotaErrorCode(new Error('credential-rejected')), 'credential-rejected')
})

test('quota RPC lists all providers, adapts only whitelisted kinds, and calls upstream once per TTL', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'opencode-go': 'opencode-go', 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [{ id: 'card-1', provider: 'zai-coding-cn', label: '周额度重置卡', expiresAt: '2099-01-01' }],
  }))
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push({ url: String(url), auth: options.headers?.Authorization })
    const body = String(url).includes('bigmodel.cn') ? JSON.stringify(ZAI_FIXTURE) : JSON.stringify(OPENCODE_FIXTURE)
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', body)
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k-123'))

  assert.equal(await grantQuota(host, 'opencode-go'), true)
  assert.equal(await grantQuota(host, 'zai-coding-cn'), true)

  const first = await host.handler('quota', {})
  assert.equal(first.ok, true)
  const rows = first.value.providers
  assert.equal(rows.length, 3)
  assert.equal(rows.find((row) => row.provider === 'relay-unknown').adapted, false)
  const adapted = rows.find((row) => row.provider === 'opencode-go')
  assert.equal(adapted.adapted, true)
  assert.equal(adapted.kind, 'opencode-go')
  assert.equal(adapted.refreshing, true)
  await waitFor(() => requests.length >= 1, 'first upstream call')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))

  const second = await host.handler('quota', {})
  const row = second.value.providers.find((entry) => entry.provider === 'opencode-go')
  assert.equal(row.refreshing, false)
  assert.equal(row.status, 'ok')
  assert.equal(row.windows.length, 3)
  assert.ok(row.fetchedAt > 0)
  assert.deepEqual(row.windows[1], { id: 'weekly', percent: 14, resetsAt: '2026-08-24T00:00:00.823Z' })
  // TTL + 单飞：两个已适配 provider 各打一次上游；opencode 走 {baseURL}/usage，zai 走宿主常量端点。
  assert.deepEqual([...new Set(requests.map((request) => request.url))].sort(), [
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    'https://opencode.ai/zen/go/v1/usage',
  ])
  assert.equal(requests[0].auth, 'Bearer k-123')
  // 手录重置卡挂到对应 provider 行；zai 窗口来自智谱方言解析器。
  const zaiRow = second.value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  assert.deepEqual(zaiRow.resetCards, [{ id: 'card-1', provider: 'zai-coding-cn', label: '周额度重置卡', expiresAt: '2099-01-01' }])
  assert.deepEqual(zaiRow.windows.map((window) => window.id), ['tokens-limit-u3-n5', 'tokens-limit-u6-n1', 'time-limit-u5-n1'])
  assert.equal(row.resetCards, undefined)
})

test('quota RPC carries the account field of account-scoped reset cards through to the provider row', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-rc-account-row-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [
      { id: 'acct-a', provider: 'zai-coding-cn', account: 'codex-a@example.com', label: 'A 号周卡' },
      { id: 'whole', provider: 'zai-coding-cn', label: '整体卡' },
    ],
  }))
  const originalGet = https.get
  https.get = (url, options, callback) => {
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify(ZAI_FIXTURE))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  const result = await host.handler('quota', {})
  assert.equal(result.ok, true)
  const zaiRow = result.value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  // account 必须原样经 quota RPC 下发（客户端据此把卡归到对应账号块）。
  assert.deepEqual(zaiRow.resetCards, [
    { id: 'acct-a', provider: 'zai-coding-cn', account: 'codex-a@example.com', label: 'A 号周卡' },
    { id: 'whole', provider: 'zai-coding-cn', label: '整体卡' },
  ])
})

test('a reset card saved through the RPC comes back on the quota row with its account intact', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-rc-account-rt-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const originalGet = https.get
  https.get = (url, options, callback) => {
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify(ZAI_FIXTURE))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  // 经 RPC 写卡（不是直接改磁盘），再读回来——覆盖「保存后卡片没出现在账号下」这条真实路径。
  assert.equal((await host.handler('quota-reset-card', { provider: 'zai-coding-cn', account: 'codex-a@example.com', label: 'A 号周卡' })).ok, true)
  const result = await host.handler('quota', {})
  const zaiRow = result.value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  assert.equal(zaiRow.resetCards.length, 1)
  assert.equal(zaiRow.resetCards[0].account, 'codex-a@example.com')
  assert.equal(zaiRow.resetCards[0].label, 'A 号周卡')
})

test('quota RPC can refresh only an explicit host-known provider subset while still returning the full snapshot', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-scope-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'opencode-go': 'opencode-go', 'zai-coding-cn': 'zai-coding-cn' },
  }))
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
      response.emit('data', String(url).includes('bigmodel.cn') ? JSON.stringify(ZAI_FIXTURE) : JSON.stringify(OPENCODE_FIXTURE))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  assert.equal(await grantQuota(host, 'opencode-go'), true)
  const first = await host.handler('quota', { providers: ['opencode-go', 'unknown', 'opencode-go'] })
  assert.equal(first.ok, true)
  assert.equal(first.value.providers.length, 3)
  await waitFor(() => requests.length >= 1, 'scoped upstream call')
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(requests, ['https://opencode.ai/zen/go/v1/usage'])
})

test('quota RPC reports unconfigured credentials and upstream errors with a retry countdown', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-err-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' } }))
  const originalGet = https.get
  let upstreamStatus = 0
  https.get = (url, options, callback) => {
    const response = new EventEmitter()
    response.statusCode = upstreamStatus
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify({ message: 'service temporarily unavailable' }))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })

  // 凭据缺失：不打上游，状态 unconfigured + 稳定错误码；确定性失败 → 手动模式
  // （没有「下次自动重试时刻」可报，客户端据 manualOnly 换文案）。
  const missingCred = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, undefined))
  await missingCred.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const missingRow = (await missingCred.handler('quota', {})).value.providers.find((row) => row.provider === 'opencode-go')
  assert.equal(missingRow.status, 'unconfigured')
  assert.equal(missingRow.errorCode, 'credential-missing')
  assert.equal(missingRow.grant.state, 'missing')
  assert.equal(missingRow.manualOnly, undefined)

  // 上游 503（瞬时类）：状态 error，不锁手动模式，退避给出未来自动重试时间。
  upstreamStatus = 503
  const failing = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  assert.equal(await grantQuota(failing, 'opencode-go'), true)
  await failing.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const errorRow = (await failing.handler('quota', {})).value.providers.find((row) => row.provider === 'opencode-go')
  assert.equal(errorRow.status, 'error')
  // 状态码随错误码后缀透出（5xx 也算「具体原因」），上游原话进详情。
  assert.equal(errorRow.errorCode, 'http-status:503')
  assert.equal(errorRow.errorDetail, 'service temporarily unavailable')
  assert.equal(errorRow.manualOnly, undefined)
  assert.ok(errorRow.nextAllowedAt > Date.now() - 1000)
})

test('a rejected API key surfaces the upstream reason and keeps the credential entry (deepseek)', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-key-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'ds-key': 'deepseek' } }))
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push({ url: String(url), auth: options.headers?.Authorization })
    const response = new EventEmitter()
    response.statusCode = 401 // DeepSeek 对错 key 的真实回答：401 + OpenAI 错误信封
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify({
        error: { message: 'Authentication Fails, Your api key: ****wxyz is invalid', type: 'authentication_error', code: 'invalid_request_error' },
      }))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ 'ds-key': { baseURL: '', apiKeyEnv: 'DEEPSEEK_API_KEY' } }),
      credentials: {
        resolve: async () => ({ value: 'sk-wrong-key' }),
        describe: async () => ({ configured: true, writable: true }),
      },
    },
  })
  assert.equal(await grantQuota(host, 'ds-key'), true)
  await host.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'ds-key')
  // 端点与认证头照旧；错 key 归入凭据类 → 行回 unconfigured，就地出现填写入口（不留死路）。
  assert.equal(requests[0].url, 'https://api.deepseek.com/user/balance')
  assert.equal(requests[0].auth, 'Bearer sk-wrong-key')
  assert.equal(row.status, 'unconfigured')
  assert.equal(row.errorCode, 'credential-rejected')
  // 具体原因（上游原话）随行下发——用户此前只能看到「上游返回错误状态 · HH:MM 后可重试」。
  assert.equal(row.errorDetail, 'Authentication Fails, Your api key: ****wxyz is invalid')
  assert.ok(Array.isArray(row.credentialHints))
  assert.ok(row.credentialHints.some((hint) => hint.name === 'DEEPSEEK_API_KEY' && hint.configured === true))
})

test('quota-config validates provider and kind against host-side whitelists before writing', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cfg-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  assert.deepEqual(await host.handler('quota-config', { provider: 'nope', kind: 'opencode-go' }), { ok: false, error: 'unknown-provider' })
  assert.deepEqual(await host.handler('quota-config', { provider: 'relay-unknown', kind: 'mystery' }), { ok: false, error: 'unknown-kind' })
  assert.deepEqual(await host.handler('quota-config', { provider: '', kind: null }), { ok: false, error: 'unknown-provider' })
  // 动态端点 kind 只能绑定到该 kind 注册 host；未认领的空端点路由没有 opencode host，拒绝凭据外发组合。
  assert.deepEqual(await host.handler('quota-config', { provider: 'relay-unknown', kind: 'opencode-go' }), { ok: false, error: 'unsafe-provider-endpoint' })
  assert.equal((await host.handler('quota-config', { provider: 'relay-unknown', kind: 'openrouter' })).ok, true)
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  assert.equal(parseQuotaConfigText(await readFile(storedPath, 'utf8')).kinds['relay-unknown'], 'openrouter')
  // quota-config 保存不得丢掉手录重置卡。
  await writeFile(storedPath, JSON.stringify({ version: 1, kinds: {}, resetCards: [{ id: 'keep-1', provider: 'zai-coding-cn', label: '老卡', expiresAt: '2099-01-01' }] }))
  assert.equal((await host.handler('quota-config', { provider: 'relay-unknown', kind: 'openrouter' })).ok, true)
  assert.deepEqual(parseQuotaConfigText(await readFile(storedPath, 'utf8')).resetCards, [{ id: 'keep-1', provider: 'zai-coding-cn', label: '老卡', expiresAt: '2099-01-01' }])
  // kind:null 现在存「显式停用」（baseURL 可推断也不外呼）；clear:true 才删键回退自动推断。
  assert.equal((await host.handler('quota-config', { provider: 'relay-unknown', kind: null })).ok, true)
  assert.equal(parseQuotaConfigText(await readFile(storedPath, 'utf8')).kinds['relay-unknown'], null)
  // 显式停用后，即使 baseURL 命中推断白名单也保持未适配灰行。
  const disabledView = await host.handler('quota', {})
  assert.equal(disabledView.ok, true)
  const disabledRow = disabledView.value.providers.find((row) => row.provider === 'relay-unknown')
  assert.equal(disabledRow.adapted, false)
  assert.equal(disabledRow.kindSource, undefined)
  assert.equal((await host.handler('quota-config', { provider: 'relay-unknown', clear: true })).ok, true)
  assert.equal(parseQuotaConfigText(await readFile(storedPath, 'utf8')).kinds['relay-unknown'], undefined)
})

test('quota-config pause persists independently, hides cached windows, and stops all upstream traffic', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-pause-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  const storedCards = [{ id: 'card-keep', provider: 'opencode-go', label: '保留卡', expiresAt: '2099-01-01' }]
  await writeFile(storedPath, JSON.stringify({
    version: 1,
    kinds: { 'opencode-go': 'opencode-go' },
    resetCards: storedCards,
    realmCaps: { 'opencode-go': { weekly: 100 } },
  }))
  const requests = stubQuotaUpstream(t)
  // 只留一个已适配渠道：zai 在该 fixture 里会按 baseURL 自动识别，会让「暂停零请求」的计数
  // 被另一个（未暂停的）渠道的合法刷新干扰。
  const pauseProviders = { 'opencode-go': QUOTA_PROVIDERS['opencode-go'], 'relay-unknown': QUOTA_PROVIDERS['relay-unknown'] }
  const host = createHost(quotaHostOverrides(dshHome, pauseProviders, 'k-123'))
  assert.equal(await grantQuota(host, 'opencode-go'), true)

  const first = await host.handler('quota', { providers: ['opencode-go'] })
  assert.equal(first.value.providers.find((row) => row.provider === 'opencode-go').enabled, true)
  await waitFor(() => requests.length >= 1, 'initial upstream call')
  await settleQuotaHostWork()
  const warm = (await host.handler('quota', {})).value.providers.find((row) => row.provider === 'opencode-go')
  assert.equal(warm.status, 'ok')
  assert.equal(warm.windows.length, 3)
  const requestsBeforePause = requests.length

  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: false }), { ok: true })
  const pausedFile = JSON.parse(await readFile(storedPath, 'utf8'))
  // 暂停是独立状态：适配保留（kinds），安全配置/重置卡/分母原样。
  assert.deepEqual(pausedFile.paused, { 'opencode-go': true })
  assert.equal(pausedFile.kinds['opencode-go'], 'opencode-go')
  assert.deepEqual(pausedFile.resetCards, storedCards)
  assert.deepEqual(pausedFile.realmCaps, { 'opencode-go': { weekly: 100 } })

  // 暂停行不得带任何窗口/错误/重试时刻：旧客户端与圆环没有 enabled 概念，只会按字段在场渲染，
  // 字段缺席才能保证它们不展示旧数据。
  for (const scope of [{}, { scope: 'all' }, { providers: ['opencode-go'] }]) {
    const snapshot = await host.handler('quota', scope)
    const row = snapshot.value.providers.find((entry) => entry.provider === 'opencode-go')
    assert.equal(row.adapted, true)
    assert.equal(row.enabled, false)
    assert.equal(row.kind, 'opencode-go')
    assert.equal(row.status, 'ok')
    assert.equal(row.windows, undefined)
    assert.equal(row.fetchedAt, undefined)
    assert.equal(row.errorCode, undefined)
    assert.equal(row.errorDetail, undefined)
    assert.equal(row.nextAllowedAt, undefined)
    assert.deepEqual(row.resetCards, storedCards)
  }
  await settleQuotaHostWork()
  assert.equal(requests.length, requestsBeforePause, 'paused snapshots perform zero upstream requests')

  // 手动刷新被拒且不消耗手动冷却（放在 force 之前判定）。
  assert.deepEqual(await host.handler('quota-refresh', { provider: 'opencode-go' }), { ok: false, error: 'quota-paused' })
  await settleQuotaHostWork()
  assert.equal(requests.length, requestsBeforePause)

  // 持久化：同一 dshHome 的新宿主实例从磁盘读到暂停态，仍然零上游请求。
  const restarted = createHost(quotaHostOverrides(dshHome, pauseProviders, 'k-123'))
  const restartedRow = (await restarted.handler('quota', { scope: 'all' })).value.providers.find((entry) => entry.provider === 'opencode-go')
  assert.equal(restartedRow.enabled, false)
  assert.equal(restartedRow.windows, undefined)
  await settleQuotaHostWork()
  assert.equal(requests.length, requestsBeforePause)

  // 恢复：暂停键消失、旧缓存已作废，下一次快照真的重新出网。
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: true }), { ok: true })
  const resumedFile = JSON.parse(await readFile(storedPath, 'utf8'))
  assert.equal(resumedFile.paused['opencode-go'], undefined)
  const resumed = await host.handler('quota', { providers: ['opencode-go'] })
  assert.equal(resumed.value.providers.find((entry) => entry.provider === 'opencode-go').enabled, true)
  await waitFor(() => requests.length > requestsBeforePause, 'resumed upstream call')
  await settleQuotaHostWork()
  const resumedRow = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'opencode-go')
  assert.equal(resumedRow.windows.length, 3)
})

test('pausing drops a cached upstream error so existing clients stop rendering it', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-pause-error-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' } }))
  const requests = stubQuotaUpstream(t, { status: 401, payload: { error: { message: 'invalid key' } } })
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'bad-key'))
  assert.equal(await grantQuota(host, 'opencode-go'), true)

  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'failing upstream call')
  await settleQuotaHostWork()
  const failing = (await host.handler('quota', {})).value.providers.find((row) => row.provider === 'opencode-go')
  assert.equal(failing.enabled, true)
  assert.equal(typeof failing.errorCode, 'string')
  assert.notEqual(failing.errorCode, '')
  const requestsBeforePause = requests.length

  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: false }), { ok: true })
  const paused = (await host.handler('quota', {})).value.providers.find((row) => row.provider === 'opencode-go')
  assert.equal(paused.enabled, false)
  assert.equal(paused.errorCode, undefined)
  assert.equal(paused.errorDetail, undefined)
  assert.equal(paused.windows, undefined)
  assert.equal(paused.status, 'ok')
  await settleQuotaHostWork()
  assert.equal(requests.length, requestsBeforePause)
})

test('quota-config pause keeps auto-adapted rows visible after the credential disappears', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-pause-cred-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const providers = { 'ds-key': { baseURL: 'https://api.deepseek.com/v1', apiKeyEnv: 'DEEPSEEK_API_KEY' } }
  stubQuotaUpstream(t, { status: 401, payload: { error: { message: 'invalid key' } } })
  const host = createHost({ env: { DSH_HOME: dshHome }, services: { settings: quotaSettings(providers) } })
  // 无凭据时 deepseek 是自动识别行：默认被凭据门整行隐藏。
  const hidden = (await host.handler('quota', { scope: 'all' })).value.providers
  assert.equal(hidden.some((row) => row.provider === 'ds-key'), false)
  // 先配好凭据 → 行可见并可暂停。
  host.provideService('credentials', { resolve: async () => ({ value: 'sk-key' }), describe: async () => ({ configured: true, writable: true }) })
  const visible = (await host.handler('quota', {})).value.providers.find((row) => row.provider === 'ds-key')
  assert.equal(visible.adapted, true)
  assert.equal(visible.enabled, true)
  await settleQuotaHostWork()
  assert.deepEqual(await host.handler('quota-config', { provider: 'ds-key', enabled: false }), { ok: true })
  // 凭据消失（服务返回 undefined）：暂停行仍必须可见，否则用户既恢复不了查询也改不了凭据。
  host.provideService('credentials', { resolve: async () => undefined, describe: async () => ({ configured: false, writable: true }) })
  const paused = (await host.handler('quota', {})).value.providers.find((row) => row.provider === 'ds-key')
  assert.ok(paused !== undefined, 'paused auto-adapted row stays visible without credentials')
  assert.equal(paused.enabled, false)
  assert.deepEqual(paused.credentialHints, [{ name: 'DEEPSEEK_API_KEY', configured: false }])
})

test('quota-config enabled rejects unadapted providers, non-booleans, and mixed kind/clear payloads', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-enabled-validation-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))

  assert.deepEqual(await host.handler('quota-config', { provider: 'nope', enabled: true }), { ok: false, error: 'unknown-provider' })
  assert.deepEqual(await host.handler('quota-config', { provider: 'relay-unknown', enabled: false }), { ok: false, error: 'not-adapted' })

  assert.equal((await host.handler('quota-config', { provider: 'opencode-go', kind: 'opencode-go' })).ok, true)
  for (const enabled of ['false', 'true', 0, 1, null]) {
    assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled }), { ok: false, error: 'invalid-enabled' })
  }
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: true, kind: 'opencode-go' }), { ok: false, error: 'conflicting-fields' })
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: false, kind: null }), { ok: false, error: 'conflicting-fields' })
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: true, clear: true }), { ok: false, error: 'conflicting-fields' })

  // 拒绝的请求一律不落盘：适配与暂停状态都保持原样。
  let stored = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(stored.kinds, { 'opencode-go': 'opencode-go' })
  assert.deepEqual(stored.paused, {})
  // 旧宿主对未知 kind 的安全拒绝路径不变。
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', kind: 'mystery' }), { ok: false, error: 'unknown-kind' })

  // 自动识别的已适配行同样可以暂停（enabled 只看宿主当前是否已适配，不区分适配来源）。
  assert.deepEqual(await host.handler('quota-config', { provider: 'zai-coding-cn', enabled: false }), { ok: true })
  stored = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(stored.paused, { 'zai-coding-cn': true })

  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: false }), { ok: true })
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: true }), { ok: true })
  stored = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(stored.paused['opencode-go'], undefined)
  assert.equal(stored.kinds['opencode-go'], 'opencode-go')
})

test('deleting a quota card (kind:null) clears pause and cached data while preserving model, credentials, cards, and caps', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-delete-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  const providers = { cpa: { baseURL: 'https://pin.example.org/base', apiKeyEnv: 'CLIPROXY_API_KEY' } }
  const providersSnapshot = JSON.parse(JSON.stringify(providers))
  const storedCards = [{ id: 'cpa-card', provider: 'cpa', label: '保留卡', expiresAt: '2099-01-01' }]
  const storedCaps = { cpa: { daily: 500 } }
  await writeFile(storedPath, JSON.stringify({ version: 1, kinds: {}, resetCards: storedCards, realmCaps: storedCaps }))
  const requests = stubQuotaUpstream(t, { status: 500, payload: { message: 'boom' } })
  const managementRequests = stubHttpsRequest(t, () => ({ status: 500 }))
  let credentialWrites = 0
  const credentials = {
    resolve: async () => ({ value: 'mgmt-secret' }),
    describe: async () => ({ configured: true, writable: true }),
    set: async () => { credentialWrites += 1 },
    delete: async () => { credentialWrites += 1 },
  }
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings(providers),
      credentials,
    },
  })

  // 适配：pin 由宿主从 settings baseURL 派生（浏览器零输入）；随后暂停。
  assert.equal((await host.handler('quota-config', { provider: 'cpa', kind: 'cliproxy' })).ok, true)
  let config = JSON.parse(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.allowedHosts.cpa, ['pin.example.org'])
  assert.deepEqual(await host.handler('quota-config', { provider: 'cpa', enabled: false }), { ok: true })
  config = JSON.parse(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.paused, { cpa: true })
  assert.deepEqual(config.allowedHosts.cpa, ['pin.example.org'], 'pausing keeps the pinned host')

  // 删除（kind:null）：回未适配候选；清暂停、清 pin、丢弃缓存；模型/凭据/重置卡/分母原样。
  assert.deepEqual(await host.handler('quota-config', { provider: 'cpa', kind: null }), { ok: true })
  config = JSON.parse(await readFile(storedPath, 'utf8'))
  assert.equal(config.kinds.cpa, null)
  assert.equal(config.allowedHosts.cpa, undefined)
  assert.equal(config.paused.cpa, undefined)
  assert.deepEqual(config.resetCards, storedCards)
  assert.deepEqual(config.realmCaps, storedCaps)
  assert.deepEqual(providers, providersSnapshot, 'model channel configuration is untouched')
  assert.equal(credentialWrites, 0, 'delete never writes credentials')
  const removed = (await host.handler('quota', { scope: 'all' })).value.providers.find((row) => row.provider === 'cpa')
  assert.equal(removed.adapted, false)
  assert.equal(removed.enabled, undefined)
  await settleQuotaHostWork()
  assert.equal(requests.length, 0, 'a deleted card performs no upstream requests')
  assert.equal(managementRequests.length, 0, 'a deleted card does not query the management plane')

  // 再添加：暂停状态不被继承（默认启用），pin 重新派生，其余配置仍原样。
  assert.equal((await host.handler('quota-config', { provider: 'cpa', kind: 'cliproxy' })).ok, true)
  config = JSON.parse(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.paused, {})
  assert.deepEqual(config.allowedHosts.cpa, ['pin.example.org'])
  assert.deepEqual(config.resetCards, storedCards)
  assert.deepEqual(config.realmCaps, storedCaps)
  assert.deepEqual(providers, providersSnapshot)
  assert.equal(credentialWrites, 0)
  // 只读取重新添加后的配置，不启动会跨越测试边界的异步管理面请求。
  const added = (await host.handler('quota', { providers: [] })).value.providers.find((row) => row.provider === 'cpa')
  assert.equal(added.adapted, true)
  assert.equal(added.enabled, true)
  assert.equal(managementRequests.length, 0)
})

test('quotaQuerySuperseded cancels queued work after pause, delete, or kind change', () => {
  const adapters = createQuotaAdapterCatalog()
  const opencode = adapters.find((adapter) => adapter.kind === 'opencode-go')
  const openrouter = adapters.find((adapter) => adapter.kind === 'openrouter')
  const profile = { name: 'p', baseURL: '', apiKeyEnv: '' }
  // 正常适配：不取消。
  assert.equal(quotaQuerySuperseded({ kinds: { p: 'opencode-go' }, paused: {} }, profile, opencode), false)
  // 暂停。
  assert.equal(quotaQuerySuperseded({ kinds: { p: 'opencode-go' }, paused: { p: true } }, profile, opencode), true)
  // 删除卡片写 kind:null（显式停用）。
  assert.equal(quotaQuerySuperseded({ kinds: { p: null }, paused: {} }, profile, opencode), true)
  // 排队期间换了适配类型：旧 adapter 的查询必须作废。
  assert.equal(quotaQuerySuperseded({ kinds: { p: 'openrouter' }, paused: {} }, profile, opencode), true)
  assert.equal(quotaQuerySuperseded({ kinds: { p: 'openrouter' }, paused: {} }, profile, openrouter), false)
  // 自动识别行没有显式 kinds 键，仍算有效适配。
  const autoProfile = { name: 'q', baseURL: 'https://opencode.ai/zen/go/v1', apiKeyEnv: '' }
  assert.equal(quotaQuerySuperseded({ kinds: {}, paused: {} }, autoProfile, opencode), false)
})

test('pausing while a quota request is in flight discards its late result', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-pause-inflight-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' } }))
  const originalGet = https.get
  const requests = []
  let release
  const gate = new Promise((resolve) => { release = resolve })
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(async () => {
      await gate
      callback(response)
      response.emit('data', JSON.stringify(OPENCODE_FIXTURE))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  assert.equal(await grantQuota(host, 'opencode-go'), true)

  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'in-flight upstream request')
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: false }), { ok: true })
  release()
  await settleQuotaHostWork(12)

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'opencode-go')
  assert.equal(row.enabled, false)
  assert.equal(row.windows, undefined, 'late in-flight result must not refill the cache while paused')
  assert.equal(row.errorCode, undefined)
})

test('quota throttle forget drops cached windows and errors without opening a concurrent slot', () => {
  const throttle = createQuotaThrottle({ successTtlMs: 60_000, minIntervalMs: 15_000, backoffBaseMs: 30_000, backoffMaxMs: 60_000 })
  const now = 1_000_000
  assert.equal(throttle.attempt('p', now).ok, true)
  throttle.settle('p', { ok: true, windows: [{ id: 'weekly', percent: 14 }] }, now + 1)
  assert.deepEqual(throttle.view('p', now + 2).windows, [{ id: 'weekly', percent: 14 }])

  throttle.forget('p')
  const cleared = throttle.view('p', now + 2)
  assert.equal(cleared.windows, undefined)
  assert.equal(cleared.lastError, undefined)
  // 缓存作废同时清掉 TTL/退避：立即允许重新拉取（暂停恢复后不能干等旧 TTL）。
  assert.equal(throttle.attempt('p', now + 2).ok, true)
  throttle.forget('p')
  const inflight = throttle.view('p', now + 3)
  assert.equal(inflight.refreshing, true, 'forget must not clear the in-flight single-flight flag')
  assert.equal(inflight.windows, undefined)
  assert.equal(throttle.attempt('p', now + 3).reason, 'inflight')
  throttle.settle('p', { ok: true, windows: [{ id: 'weekly', percent: 15 }] }, now + 4)
  assert.deepEqual(throttle.view('p', now + 5).windows, [{ id: 'weekly', percent: 15 }])
  throttle.forget('missing')
})

// ── v0.19 zai-coding-cn（智谱 GLM Coding Plan）────────────────────────────────

// 真实端点 GET https://open.bigmodel.cn/api/monitor/usage/quota/limit 的响应 fixture（2026-08 实测）。
const ZAI_FIXTURE = {
  code: 200,
  msg: '操作成功',
  success: true,
  data: {
    limits: [
      { type: 'TIME_LIMIT', unit: 5, number: 1, usage: 100, currentValue: 2, remaining: 98, percentage: 2, nextResetTime: 1789351336998, usageDetails: [{ modelCode: 'search-prime', usage: 2 }] },
      { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 0 },
      { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 58, nextResetTime: 1787882536998 },
    ],
    level: 'lite',
  },
}

test('zai-coding-cn parser maps every limit window and tolerates idle windows without reset time', () => {
  assert.deepEqual(normalizeZaiCodingUsage(ZAI_FIXTURE), {
    windows: [
      // 展示序：Token 窗在前（上游 TIME_LIMIT 首位被排到最后，GUI 点名 MCP 放第三排）。
      // 5 小时滚动窗口无调用时官方不下发 nextResetTime → 不造重置时间。
      { id: 'tokens-limit-u3-n5', percent: 0 },
      { id: 'tokens-limit-u6-n1', percent: 58, resetsAt: new Date(1787882536998).toISOString() },
      { id: 'time-limit-u5-n1', percent: 2, resetsAt: new Date(1789351336998).toISOString() },
    ],
  })
  // 非数字 percentage 跳过、percent 截断 [0,100]、缺 data/limits 返回空。
  const partial = normalizeZaiCodingUsage({
    data: { limits: [
      { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 150 },
      { type: 'TIME_LIMIT' },
      'garbage',
      null,
    ] },
  })
  assert.deepEqual(partial.windows, [{ id: 'tokens-limit-u3-n5', percent: 100 }])
  assert.deepEqual(normalizeZaiCodingUsage(undefined).windows, [])
  assert.deepEqual(normalizeZaiCodingUsage({ data: {} }).windows, [])
  // unit/number 缺失时 id 回退 type-index。
  assert.deepEqual(
    normalizeZaiCodingUsage({ data: { limits: [{ type: 'TOKENS_LIMIT', percentage: 7 }] } }).windows,
    [{ id: 'tokens-limit-0', percent: 7 }],
  )
  // 回归：percentage 与反推值都是 0-100 口径，绝不做「≤1 视为小数比例」放大——
  // 1% 必须是 1（曾被放大成 100），反推 50/5000=1% 同理（曾被二次放大成 100）。
  assert.deepEqual(
    normalizeZaiCodingUsage({ data: { limits: [
      { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 1 },
      { type: 'CREDIT_LIMIT', unit: 2, number: 1, usage: 5000, currentValue: 50 },
    ] } }).windows,
    [{ id: 'tokens-limit-u3-n5', percent: 1 }, { id: 'credit-limit-u2-n1', percent: 1 }],
  )
})

test('quota merges runtime llm channels via the alias table (deepseek-official) without extra rows', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-channel-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  // 全程离线：https.get 整体替换为假上游——别名渠道配了凭据后的真实外呼也落在这个桩上。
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
      if (String(url).includes('api.deepseek.com')) {
        response.emit('data', JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '12.34', granted_balance: '0', topped_up_balance: '12.34' }] }))
      } else {
        response.emit('data', '{"usage":{}}')
      }
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ 'relay-unknown': { apiKeyEnv: 'OPENROUTER_API_KEY' } }),
      // 真实契约：listProviders() 下发 [{id,name}] 对象数组（dsh-llm 源码核实）；字符串条目兼容容忍。
      llm: { listProviders: () => [{ id: 'pi-catalog-noise', name: 'Noise' }, { id: 'deepseek-official', name: 'DeepSeek' }, 'legacy-string'] },
      // 最小凭据服务：resolve 走环境变量，describe 只回「未配置」——供凭据填写窗口的数据源断言。
      credentials: {
        resolve: async (name) => (typeof process.env[name] === 'string' && process.env[name] !== '' ? { value: process.env[name] } : undefined),
        describe: async () => ({ configured: false }),
      },
    },
  })

  // v0.31 用户点名：自动识别的 DeepSeek 行在 API KEY 未配置时整行不下发——不出现卡片、不外呼。
  const first = await host.handler('quota', {})
  assert.equal(first.ok, true)
  const byProvider = new Map(first.value.providers.map((row) => [row.provider, row]))
  assert.equal(byProvider.has('deepseek-official'), false, 'unconfigured auto deepseek must be hidden')
  assert.equal(byProvider.get('relay-unknown').usageUrl, undefined)
  assert.equal(byProvider.has('pi-catalog-noise'), false)
  assert.equal(byProvider.has('legacy-string'), false)

  // 配置好 DEEPSEEK_API_KEY 后，下一次快照（即进入额度页那次拉取）自动识别完成、行自动现身；
  // 假上游接住由此触发的唯一一次余额查询（TTL 内不再重复）。
  process.env.DEEPSEEK_API_KEY = 'k'
  t.after(() => { delete process.env.DEEPSEEK_API_KEY })
  assert.equal(await grantQuota(host, 'deepseek-official'), true)
  const second = await host.handler('quota', {})
  assert.equal(second.ok, true)
  const dsRow = second.value.providers.find((row) => row.provider === 'deepseek-official')
  assert.ok(dsRow, 'configured deepseek-official row missing')
  assert.equal(dsRow.adapted, true)
  assert.equal(dsRow.kind, 'deepseek')
  assert.equal(dsRow.kindSource, 'auto')
  assert.equal(dsRow.displayName, 'DeepSeek') // 渠道对象的 name 作展示名
  assert.equal(dsRow.usageUrl, 'https://platform.deepseek.com/usage') // 官网用户页随 kind 下发
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.filter((url) => url.includes('api.deepseek.com')).length, 1)

  // 显式停用（kind:null）优先于别名自动适配；clear 回退后恢复自动识别。
  const saved = await host.handler('quota-config', { provider: 'deepseek-official', kind: null })
  assert.equal(saved.ok, true)
  assert.equal((await host.handler('quota', {})).value.providers.find((row) => row.provider === 'deepseek-official').adapted, false)
  await host.handler('quota-config', { provider: 'deepseek-official', clear: true })
  assert.ok((await host.handler('quota', {})).value.providers.find((row) => row.provider === 'deepseek-official').adapted)

  // 撤掉凭据后回退自动识别 → 行再次隐藏；但显式在 UI 适配过的不受隐匿门限制：
  // 照常出现 unconfigured 卡片（带凭据填写线索），用户主动选择的入口不能消失。
  delete process.env.DEEPSEEK_API_KEY
  await host.handler('quota-config', { provider: 'deepseek-official', kind: 'deepseek' })
  // 此时无凭据且无授权：手动刷新也不得取明文或出网。
  assert.equal((await host.handler('quota-refresh', { provider: 'deepseek-official' })).error, 'credential-missing')
  const manualFirst = await host.handler('quota', {})
  const manualRow = manualFirst.value.providers.find((row) => row.provider === 'deepseek-official')
  assert.ok(manualRow, 'explicitly adapted deepseek row must stay visible even without key')
  assert.equal(manualRow.kindSource, 'config')
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  const manualSettled = await host.handler('quota', {})
  const settledRow = manualSettled.value.providers.find((row) => row.provider === 'deepseek-official')
  assert.equal(settledRow.status, 'unconfigured')
  assert.equal(settledRow.errorCode, 'credential-missing')
  assert.ok(Array.isArray(settledRow.credentialHints))
  assert.ok(settledRow.credentialHints.some((hint) => hint.name === 'DEEPSEEK_API_KEY' && hint.configured === false))

  // 别名渠道在白名单语义里与 settings 路由同权：凭据写入窗口接受它、未知名字仍拒绝。
  const credForm = await host.handler('quota-credential-set', { provider: 'deepseek-official', name: 'DEEPSEEK_API_KEY', value: 'k' })
  assert.notEqual(credForm.error, 'unknown-provider')
  assert.equal((await host.handler('quota-reset-card', { provider: 'no-such-provider' })).error, 'unknown-provider')

  await new Promise((resolve) => setImmediate(resolve))
  // 除假上游中转的 deepseek 域以外无任何出网请求（未认领的空端点路由绝不发起）。
  assert.equal(requests.some((url) => !url.includes('api.deepseek.com')), false)
})

test('quotaCredentialConfigured checks describe/env without resolving plaintext and fails silent', async () => {
  const profile = { name: 'deepseek-official', displayName: 'DeepSeek', baseURL: '', apiKeyEnv: '' }
  // 凭据服务缺席且环境变量未设 → 未配置。
  assert.equal(await quotaCredentialConfigured({ get: () => undefined }, 'deepseek', profile), false)
  // 只有 resolve 没有 describe 时也不能为了探测而取明文。
  assert.equal(await quotaCredentialConfigured({ get: () => ({ resolve: async () => ({ value: 'k' }) }) }, 'deepseek', profile), false)
  // describe 报 configured / 环境变量存在 → 配置完成；describe 抛错静默按未配置。
  assert.equal(await quotaCredentialConfigured({ get: () => ({ describe: async () => ({ configured: true }) }) }, 'deepseek', profile), true)
  assert.equal(await quotaCredentialConfigured({ get: () => ({ describe: async () => { throw new Error('boom') } }) }, 'deepseek', profile), false)
  process.env.DEEPSEEK_API_KEY = 'k-env'
  try {
    assert.equal(await quotaCredentialConfigured({ get: () => undefined }, 'deepseek', profile), true)
  } finally {
    delete process.env.DEEPSEEK_API_KEY
  }
})

test('inferQuotaKind matches an exact registered hostname or subdomain and refuses deceptive URLs', () => {
  assert.equal(inferQuotaKind('https://open.bigmodel.cn/api/coding/paas/v4'), 'zai-coding-cn')
  assert.equal(inferQuotaKind('https://api.open.bigmodel.cn/v1'), 'zai-coding-cn')
  assert.equal(inferQuotaKind('https://api.z.ai/api/coding/paas/v4'), undefined) // 未登记的宿主不猜
  assert.equal(inferQuotaKind('https://open.bigmodel.cn.attacker.example/steal'), undefined)
  assert.equal(inferQuotaKind('https://attacker.example/path/open.bigmodel.cn'), undefined)
  assert.equal(inferQuotaKind(''), undefined)
})

test('quota RPC auto-infers the kind from baseURL and honors explicit null as disabled', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-auto-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  // 配置为空：bigmodel 命中推断 → 自动适配；relay-unknown 既无宿主可推断、名字也不归任何 Adapter → 灰行；
  // zai-coding-cn 显式 null → 手动停用，即使可推断也不外呼。
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'zai-disabled': null } }))
  const providers = {
    'zai-bigmodel': { baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' },
    'zai-disabled': { baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' },
    'relay-unknown': { apiKeyEnv: 'OPENROUTER_API_KEY' },
  }
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const body = String(url).includes('bigmodel.cn') ? JSON.stringify(ZAI_FIXTURE) : '{}'
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', body)
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, providers, 'k'))

  assert.equal(await grantQuota(host, 'zai-bigmodel'), true)

  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'auto upstream call')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  const res = await host.handler('quota', {})
  assert.equal(res.ok, true)
  const rows = res.value.providers
  assert.equal(rows.length, 3)
  const autoRow = rows.find((row) => row.provider === 'zai-bigmodel')
  assert.equal(autoRow.adapted, true)
  assert.equal(autoRow.kind, 'zai-coding-cn')
  assert.equal(autoRow.kindSource, 'auto')
  assert.equal(autoRow.windows.length, 3)
  const disabledRow = rows.find((row) => row.provider === 'zai-disabled')
  assert.equal(disabledRow.adapted, false)
  assert.equal(rows.find((row) => row.provider === 'relay-unknown').adapted, false)
  assert.equal(rows.find((row) => row.provider === 'zai-bigmodel').usageUrl, 'https://open.bigmodel.cn/coding-plan/personal/usage')
  // 只有自动适配的那一行打了上游。
  assert.deepEqual(requests, ['https://open.bigmodel.cn/api/monitor/usage/quota/limit'])
})

test('balance parsers map credits percent and text balances', () => {
  assert.deepEqual(
    normalizeOpenRouterCredits({ data: { total_credits: 200, total_usage: 50 } }).windows,
    [{ id: 'credits', percent: 25 }],
  )
  assert.deepEqual(normalizeOpenRouterCredits({ data: { total_credits: 0 } }).windows, [])
  // 免费/未充值渠道 key：官方 credits 端点照常 200、total_credits 为 0——给可读余额文本，
  // 不再落进「空窗口 → 响应格式异常」的误报分支。
  assert.deepEqual(
    normalizeOpenRouterCredits({ data: { total_credits: 0, total_usage: 0 } }).windows,
    [{ id: 'credits', text: '$0.00' }],
  )
  assert.deepEqual(normalizeKimiBalance({ available_balance: 1234 }).windows, [{ id: 'balance', text: '¥1234.00' }])
  assert.deepEqual(normalizeKimiBalance({ balance: 88.5 }).windows, [{ id: 'balance', text: '¥88.50' }])
  assert.deepEqual(normalizeSiliconFlowInfo({ data: { balance: 12 } }).windows, [{ id: 'balance', text: '¥12.00' }])
})

test('Kimi balance uses yuan across 100 and distinguishes missing balances from zero', () => {
  for (const [value, text] of [[0, '¥0.00'], [49.58894, '¥49.59'], [99.99, '¥99.99'], [100, '¥100.00'], ['1234.56', '¥1234.56']]) {
    assert.deepEqual(normalizeKimiBalance({ data: { available_balance: value } }).windows, [{ id: 'balance', text }])
  }
  for (const value of [null, '', '  ', false, [], 'unknown']) {
    assert.deepEqual(normalizeKimiBalance({ data: { available_balance: value } }).windows, [])
    assert.deepEqual(normalizeSiliconFlowInfo({ data: { remaining: value } }).windows, [])
  }
  assert.equal(normalizeSiliconFlowInfo({ data: { balance: '0' } }).windows[0].text, '¥0.00')
})

test('deepseek balance parser maps currency windows and tolerates missing fields', () => {
  // 官方文档 fixture（api-docs.deepseek.com/zh-cn/api/get-user-balance，2026-08 核实）：
  // 金额是字符串，total_balance = granted_balance + topped_up_balance。
  assert.deepEqual(normalizeDeepseekBalance({
    is_available: true,
    balance_infos: [{ currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' }],
  }).windows, [
    { id: 'balance-cny', text: '¥110.00', label: 'CNY', kindKey: 'balance' },
    { id: 'granted-cny', text: '¥10.00', label: 'CNY', kindKey: 'granted-balance' },
  ])
  // 赠金为 0 不追加赠金行；金额字符串直接是数字也收。
  assert.deepEqual(
    normalizeDeepseekBalance({ balance_infos: [{ currency: 'USD', total_balance: '9.5', granted_balance: '0.00' }] }).windows,
    [{ id: 'balance-usd', text: '$9.50', label: 'USD', kindKey: 'balance' }],
  )
  // 非人民币/美元币种不带符号、后缀 ISO 码；重复币种去重；坏条目（负数/缺金额/null）逐条丢弃。
  assert.deepEqual(
    normalizeDeepseekBalance({ balance_infos: [
      { currency: 'eur', total_balance: '7' },
      { currency: 'EUR', total_balance: '8.00' },
      { currency: 'CNY', total_balance: '-1' },
      { currency: 'CNY' },
      null,
    ] }).windows,
    [{ id: 'balance-eur', text: '7.00 EUR', label: 'EUR', kindKey: 'balance' }],
  )
  assert.deepEqual(normalizeDeepseekBalance(null).windows, [])
  assert.deepEqual(normalizeDeepseekBalance({ balance_infos: 'nope' }).windows, [])
  // 空串/空白金额是上游缺数据不是零余额：Number('') === 0 会伪装成 ¥0.00，必须整条丢弃。
  assert.deepEqual(
    normalizeDeepseekBalance({ balance_infos: [{ currency: 'CNY', total_balance: '', granted_balance: ' ' }] }).windows,
    [],
  )
  // 宿主常量端点链与 baseURL 自动推断（含子域与 /v1 路径后缀）。
  assert.deepEqual(quotaEndpointFor('deepseek', ''), ['https://api.deepseek.com/user/balance'])
  assert.equal(inferQuotaKind('https://api.deepseek.com/v1'), 'deepseek')
  assert.equal(inferQuotaKind('https://api.deepseek.com'), 'deepseek')
})

test('zai parser derives percentage from currentValue/usage when missing (CREDIT_LIMIT)', () => {
  const parsed = normalizeZaiCodingUsage({
    data: { limits: [
      { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 2000, currentValue: 27 },
      { type: 'TIME_LIMIT', percentage: 2 },
    ] },
  })
  assert.deepEqual(parsed.windows, [
    { id: 'credit-limit-u3-n5', percent: 1 },
    { id: 'time-limit-1', percent: 2 },
  ])
})

test('fetchProviderUsage retries transient network errors with a fresh request', async (t) => {
  const originalGet = https.get
  t.after(() => { https.get = originalGet })
  const attempts = []
  https.get = (url, options, callback) => {
    attempts.push(String(url))
    if (attempts.length === 1) {
      const request = new EventEmitter()
      process.nextTick(() => {
        const error = new Error('socket hang up')
        error.code = 'ECONNRESET'
        request.emit('error', error)
      })
      return request
    }
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', '{"ok":true}')
      response.emit('end')
    })
    return request
  }
  assert.deepEqual(await fetchProviderUsage('https://x.example/usage', ''), { ok: true })
  assert.equal(attempts.length, 2)
})

test('quota RPC classifies the zai dual-domain candidate chain and its business envelope', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-chain-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [],
  }))
  const providers = { 'zai-coding-cn': { baseURL: '', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' } }
  const originalGet = https.get
  const requests = []
  let envelopeBody = JSON.stringify({ code: 1001, msg: 'token expired or incorrect: Bearer env-key / env-key' })
  https.get = (url, options, callback) => {
    requests.push(options.headers.Authorization === 'Bearer env-key')
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', envelopeBody)
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, providers, null)) // 凭据库无值 → 走 env 兜底
  process.env.ZAI_CODING_CN_API_KEY = 'env-key'
  t.after(() => { delete process.env.ZAI_CODING_CN_API_KEY })
  assert.equal(await grantQuota(host, 'zai-coding-cn'), true)

  // 空窗口 + 业务信封里的**鉴权码**（1001 = 未收到/无效凭据）：不是「响应格式异常」，
  // 而是凭据被拒——两个候选都试过，链尾归 credential-rejected，行回 unconfigured 以便就地重填。
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 2, 'both candidates')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  assert.equal(row.status, 'unconfigured')
  assert.equal(row.errorCode, 'credential-rejected')
  assert.equal(row.errorDetail, 'token expired or incorrect: *** / ***')
  assert.equal(JSON.stringify(row).includes('env-key'), false)
  assert.equal(row.errorEndpoint, 'open.bigmodel.cn')

  // env 兜底生效：请求确实带上了环境变量里的 key（Bearer）。
  assert.ok(requests.every(Boolean))
  envelopeBody = JSON.stringify(ZAI_FIXTURE)
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', envelopeBody)
      response.emit('end')
    })
    return request
  }
  // 前两连败已进入退避：换全新宿主实例（节流清零）验证正常路径。
  const okHost = createHost(quotaHostOverrides(dshHome, providers, null))
  assert.equal(await grantQuota(okHost, 'zai-coding-cn'), true)
  const okRow = (await okHost.handler('quota', {})).value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  await waitFor(() => requests.length >= 3, 'recovered upstream call')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  const okRowAfter = (await okHost.handler('quota', {})).value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  assert.equal(okRowAfter.windows.length, 3)
  assert.equal(okRowAfter.errorDetail, undefined)
})

test('quota business envelope codes map to stable families instead of bad-payload', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-envelope-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
  }))
  const providers = { 'zai-coding-cn': { baseURL: '', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' } }
  const originalGet = https.get
  t.after(() => { https.get = originalGet })
  process.env.ZAI_CODING_CN_API_KEY = 'env-key'
  t.after(() => { delete process.env.ZAI_CODING_CN_API_KEY })

  // HTTP 200 + 业务信封：每次换新宿主实例（节流清零），只关心落定后的稳定错误码族。
  const rowFor = async (body) => {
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
        response.emit('data', JSON.stringify(body))
        response.emit('end')
      })
      return request
    }
    const host = createHost(quotaHostOverrides(dshHome, providers, 'k'))
    assert.equal(await grantQuota(host, 'zai-coding-cn'), true)
    await host.handler('quota', {})
    await waitFor(() => requests.length >= 1, 'upstream call')
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
    return (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  }

  // 凭据有效、套餐生效时上游自报服务故障（实测智谱形态：两个域名都回这个信封）：
  // 载荷格式没问题，报「响应格式异常」会让用户去查迁移/配置，方向全错。
  const upstreamRow = await rowFor({ code: 500, msg: '内部服务器错误', success: false })
  assert.equal(upstreamRow.status, 'error')
  assert.equal(upstreamRow.errorCode, 'upstream-error')
  assert.equal(upstreamRow.errorDetail, '内部服务器错误')
  // 套餐已到期（1309）与产品类型不匹配的 key（1315）各有更准确的族。
  assert.equal((await rowFor({ code: 1309, msg: '您的 GLM Coding Plan 套餐已到期', success: false })).errorCode, 'no-subscription')
  assert.equal((await rowFor({ code: 1315, msg: '该 API Key 仅限企业编程套餐场景使用', success: false })).errorCode, 'credential-rejected')
  // 未知码不猜族：仍按 bad-payload 透出上游原话（保留诊断线索）。
  const unknownRow = await rowFor({ code: 1210, msg: 'API 调用参数有误', success: false })
  assert.equal(unknownRow.errorCode, 'bad-payload')
  assert.equal(unknownRow.errorDetail, 'API 调用参数有误')
})

test('quota candidate chain switches domains only on 401/403, not on other 4xx', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-chain404-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
  }))
  const providers = { 'zai-coding-cn': { baseURL: '', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' } }
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 404 // 端点不存在：不属于 Key 不互通，换域没有意义
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', '{"error":{"message":"not found"}}')
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, providers, 'k'))
  assert.equal(await grantQuota(host, 'zai-coding-cn'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'first candidate')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  // 只有第一个候选被请求过；错误码原样透出 http-status:404，并带上失败端点（双候选链）。
  assert.equal(requests.length, 1)
  assert.equal(requests[0], 'https://open.bigmodel.cn/api/monitor/usage/quota/limit')
  assert.equal(row.errorCode, 'http-status:404')
  assert.equal(row.errorEndpoint, 'open.bigmodel.cn')
  assert.equal(row.errorDetail, 'not found')
  // 401/403 才换域：同一链上给 403 应该打到第二个候选。
  requests.length = 0
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 403
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', '{"error":{"message":"invalid api key"}}')
      response.emit('end')
    })
    return request
  }
  const host2 = createHost(quotaHostOverrides(dshHome, providers, 'k'))
  assert.equal(await grantQuota(host2, 'zai-coding-cn'), true)
  await host2.handler('quota-refresh', { provider: 'zai-coding-cn' })
  await waitFor(() => requests.length >= 2, 'both candidates on 403')
  assert.equal(requests[1], 'https://api.z.ai/api/monitor/usage/quota/limit')
})

test('quota RPC reports no-base-url and credentials-unavailable as stable codes', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-codes-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'opencode-no-base': 'opencode-go', 'opencode-no-cred': 'opencode-go' },
  }))
  // opencode-go 走 {baseURL}/usage 约定：baseURL 为空 → 端点链为空 → no-base-url（不再落到 ERR_INVALID_URL）。
  const providers = {
    'opencode-no-base': { baseURL: '', apiKeyEnv: 'OPENCODE_GO_API_KEY' },
    'opencode-no-cred': { baseURL: 'https://opencode.ai/zen/go/v1/', apiKeyEnv: 'OPENCODE_DECLARED_KEY' },
  }
  const originalGet = https.get
  let upstreamCalls = 0
  https.get = (...args) => {
    upstreamCalls += 1
    return originalGet(...args)
  }
  t.after(() => { https.get = originalGet })
  // 无凭据服务覆盖 + 声明的 apiKeyEnv 环境变量也不存在 → credentials-unavailable（而非笼统 credential-missing）。
  const host = createHost(quotaHostOverrides(dshHome, providers, undefined))
  await host.handler('quota', {})
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  const rows = (await host.handler('quota', {})).value.providers
  const noBaseRow = rows.find((entry) => entry.provider === 'opencode-no-base')
  const noCredRow = rows.find((entry) => entry.provider === 'opencode-no-cred')
  assert.equal(noBaseRow.errorCode, 'credential-missing')
  assert.equal(noBaseRow.status, 'unconfigured')
  assert.equal(noCredRow.errorCode, 'credential-missing')
  assert.equal(noCredRow.status, 'unconfigured')
  assert.equal(noBaseRow.grant.state, 'missing')
  assert.equal(noCredRow.grant.state, 'missing')
  assert.equal(upstreamCalls, 0) // 未授权且无凭据：都在外呼之前短路
})

test('quota RPC auto-adapts built-in channels that only carry an API key', async (t) => {
  // 官方「模型」页给内置渠道（pi-ai 注册表渠道）启用时只写 apiKeyEnv：上游 baseUrl 只在注册表数据里，
  // settings 不写。旧实现按 baseURL 宿主识别 → 这类行永远灰着；用户手填过 baseURL 或手写 kind 时
  // 则报 no-base-url。内置渠道必须自动适配，opencode-go 走 Adapter 自带的注册表默认端点。
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-builtin-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: {}, resetCards: [], allowedHosts: {}, realmCaps: {} }))
  const requests = []
  const originalGet = https.get
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      const body = String(url).includes('bigmodel.cn')
        ? JSON.stringify(ZAI_FIXTURE)
        : String(url).includes('openrouter.ai') ? JSON.stringify({ data: { total_credits: 200, total_usage: 50 } }) : JSON.stringify(OPENCODE_FIXTURE)
      response.emit('data', body)
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const providers = {
    'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY' },
    'zai-coding-cn': { apiKeyEnv: 'ZAI_CODING_CN_API_KEY' },
    openrouter: { apiKeyEnv: 'OPENROUTER_API_KEY' },
    // 名字不归任何 Adapter 的空端点路由：仍必须灰着，绝不能借默认端点把凭据发去 opencode.ai。
    'opencode-no-base': { apiKeyEnv: 'OPENCODE_GO_API_KEY' },
    // 同名路由却显式声明了外域端点：不认领、不外呼（手写 kind 时稳定报 no-base-url，凭据不得改道）。
    'opencode-relay': { baseURL: 'https://relay.example/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY' },
  }
  const host = createHost(quotaHostOverrides(dshHome, providers, 'k-123'))
  assert.equal(await grantQuota(host, 'opencode-go'), true)
  assert.equal(await grantQuota(host, 'zai-coding-cn'), true)
  assert.equal(await grantQuota(host, 'openrouter'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 3, 'every built-in row hit its own endpoint')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))

  const rows = (await host.handler('quota', {})).value.providers
  const opencodeRow = rows.find((entry) => entry.provider === 'opencode-go')
  const zaiRow = rows.find((entry) => entry.provider === 'zai-coding-cn')
  assert.equal(opencodeRow.adapted, true)
  assert.equal(opencodeRow.kindSource, 'auto')
  assert.equal(opencodeRow.status, 'ok')
  assert.deepEqual(opencodeRow.windows.map((window) => window.id), ['rolling', 'weekly', 'monthly'])
  assert.equal(zaiRow.adapted, true)
  assert.equal(zaiRow.kindSource, 'auto')
  assert.equal(zaiRow.errorCode, undefined)
  const openrouterRow = rows.find((entry) => entry.provider === 'openrouter')
  assert.equal(openrouterRow.adapted, true)
  assert.equal(openrouterRow.kindSource, 'auto')
  assert.deepEqual(openrouterRow.windows, [{ id: 'credits', percent: 25 }])
  assert.equal(rows.find((entry) => entry.provider === 'opencode-no-base').adapted, false)
  assert.equal(rows.find((entry) => entry.provider === 'opencode-relay').adapted, false)

  // 试图把手写 kind 绑到「同名但声明了外域端点」的路由：端点不在白名单 → 认领失败 → 绑定被拒，
  // 绝不能让默认端点把凭据送去 opencode.ai。
  const refused = await host.handler('quota-config', { provider: 'opencode-relay', kind: 'opencode-go' })
  assert.equal(refused.ok, false)
  assert.equal(refused.error, 'unsafe-provider-endpoint')
  const relayRow = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'opencode-relay')
  assert.equal(relayRow.adapted, false)
  assert.deepEqual([...new Set(requests)].sort(), [
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    'https://opencode.ai/zen/go/v1/usage',
    'https://openrouter.ai/api/v1/credits',
  ])
})

test('quota config writes cannot overtake an in-flight cached reset card prune', { timeout: 5000 }, async t => {
  const home = await makeHome(t)
  const path = join(home, 'dsh-service-quota.json')
  const base = Date.now()
  let now = base
  t.mock.method(Date, 'now', () => now)
  await writeFile(path, JSON.stringify({ version: 1, kinds: {}, resetCards: [
    { id: 'dying', provider: 'opencode-go', expiresAt: new Date(base + 1000).toISOString() },
  ] }))
  const host = createHost(quotaHostOverrides(home, QUOTA_PROVIDERS, 'k'))
  await host.handler('health', { timezoneOffsetMinutes: 0 })
  now += 2000
  const original = fsPromises.rename
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let writes = 0
  fsPromises.rename = async (from, to) => {
    if (to === path && ++writes === 1) { entered.resolve(); await release.promise }
    return original(from, to)
  }
  syncBuiltinESMExports()
  try {
    const read = host.handler('health', { timezoneOffsetMinutes: 0 })
    await entered.promise
    const edit = host.handler('quota-config', { provider: 'opencode-go', kind: 'opencode-go' })
    await new Promise(resolve => setTimeout(resolve, 30))
    const pendingWrites = writes
    release.resolve()
    const results = await Promise.all([read, edit])
    assert.ok(results.every(r => r.ok))
    assert.equal(pendingWrites, 1)
    const saved = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(saved.kinds['opencode-go'], 'opencode-go')
    assert.deepEqual(saved.resetCards, [])
  } finally { release.resolve(); fsPromises.rename = original; syncBuiltinESMExports() }
})

test('concurrent quota-config writes are serialized without losing updates', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-race-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  // 不等待第一笔完成就发第二笔：无串行化时两笔各自 load 旧配置、后 save 者覆盖先 save 者。
  const [first, second] = await Promise.all([
    host.handler('quota-config', { provider: 'opencode-go', kind: 'opencode-go' }),
    host.handler('quota-config', { provider: 'zai-coding-cn', kind: 'zai-coding-cn' }),
  ])
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  const config = parseQuotaConfigText(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'))
  assert.equal(config.kinds['opencode-go'], 'opencode-go')
  assert.equal(config.kinds['zai-coding-cn'], 'zai-coding-cn')
})

test('quota-reset-card validates provider, appends multiple cards, and removes by host id', async (t) => {

  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-rc-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  // 未知 provider 拒绝。
  assert.deepEqual(await host.handler('quota-reset-card', { provider: 'nope', label: 'x' }), { ok: false, error: 'unknown-provider' })
  // 免次数追加：id 宿主生成，label/expiresAt 截断可选，同 provider 可连续多条。
  assert.equal((await host.handler('quota-reset-card', { provider: 'zai-coding-cn', label: '周额度重置卡', expiresAt: '2026-09-30T08:00' })).ok, true)
  assert.equal((await host.handler('quota-reset-card', { provider: 'zai-coding-cn' })).ok, true)
  assert.equal((await host.handler('quota-reset-card', { provider: 'opencode-go', label: '5小时重置卡' })).ok, true)
  let config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  const zaiCards = config.resetCards.filter((card) => card.provider === 'zai-coding-cn')
  assert.equal(zaiCards.length, 2)
  assert.match(zaiCards[0].id, /^rc-/)
  assert.deepEqual(zaiCards[0], { id: zaiCards[0].id, provider: 'zai-coding-cn', label: '周额度重置卡', expiresAt: '2026-09-30T08:00' })
  assert.deepEqual(zaiCards[1], { id: zaiCards[1].id, provider: 'zai-coding-cn' })
  // remove:true + id 只删那一条，其他 provider 的卡互不影响。
  assert.equal((await host.handler('quota-reset-card', { provider: 'zai-coding-cn', remove: true, id: zaiCards[0].id })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.resetCards.map((card) => card.id), [zaiCards[1].id, ...config.resetCards.filter((card) => card.provider === 'opencode-go').map((card) => card.id)])
  // 单 provider 上限 10 条，超出拒绝 too-many-cards。
  for (let i = 0; i < 9; i += 1) {
    assert.equal((await host.handler('quota-reset-card', { provider: 'zai-coding-cn', label: `卡${i}` })).ok, true)
  }
  assert.deepEqual(await host.handler('quota-reset-card', { provider: 'zai-coding-cn', label: '第11张' }), { ok: false, error: 'too-many-cards' })
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards.filter((card) => card.provider === 'zai-coding-cn').length, 10)
})

test('expired reset cards are pruned from disk on read, keyed to the client timezone', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-expiry-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  // 客户端偏移取 0（UTC，与本机容器一致），让「今日/昨日」的构造与判定同处一个时区。
  await writeFile(storedPath, JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [
      // 绝对时刻串：任何时区都读得一致。2 小时后到期 → 未过期，保留。
      { id: 'soon', provider: 'zai-coding-cn', label: '临期卡', expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString() },
      // 已过去 2 小时 → 过期，读路径必须剔除。
      { id: 'stale', provider: 'zai-coding-cn', label: '昨日卡', expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() },
      { id: 'future', provider: 'zai-coding-cn', label: '远期卡', expiresAt: '2099-01-01' },
      { id: 'never', provider: 'zai-coding-cn', label: '永久卡' },
    ],
  }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  // health 同时推进过期清理并返回 7 天内到期的摘要。
  const health = await host.handler('health', { timezoneOffsetMinutes: 0 })
  assert.equal(health.ok, true)
  assert.equal(health.value.resetCardExpiry.count, 1)
  assert.equal(health.value.resetCardExpiry.provider, 'zai-coding-cn')
  assert.equal('label' in health.value.resetCardExpiry, false)
  assert.equal('resetCardsExpiringSoon' in health.value, false)
  // 读配置即自动移除过期卡并落盘：昨日卡消失，其余保留。
  const config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.resetCards.map((card) => card.id), ['soon', 'future', 'never'])
  // 再次 health：磁盘已干净，无重复改写。
  const second = await host.handler('health', { timezoneOffsetMinutes: 0 })
  const config2 = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config2.resetCards.map((card) => card.id), ['soon', 'future', 'never'])
  assert.equal('resetCardsExpiringSoon' in second.value, false)
})

test('a naive datetime card is canonicalized to an absolute instant once the client offset is known', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-canon-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  await writeFile(storedPath, JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [{ id: 'naive', provider: 'zai-coding-cn', label: '裸时刻卡', expiresAt: '2099-03-01T00:00' }],
  }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  // 没有客户端偏移时不做无依据的改写：原文保持，也不据此删卡。
  assert.equal((await host.handler('health', {})).ok, true)
  let config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[0].expiresAt, '2099-03-01T00:00')
  // 带上 UTC+8 偏移后：固化成绝对时刻（北京时间 2099-03-01 00:00 = 2099-02-28T16:00Z）。
  assert.equal((await host.handler('health', { timezoneOffsetMinutes: -480 })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[0].expiresAt, '2099-02-28T16:00:00.000Z')
  // 固化是幂等的：再来一次不再改写。
  assert.equal((await host.handler('health', { timezoneOffsetMinutes: -480 })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[0].expiresAt, '2099-02-28T16:00:00.000Z')
  // 纯日期卡刻意不固化：「9-30 到期」是本地日期承诺，改绝对时刻会在界面多出时间点。
  await writeFile(storedPath, JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [{ id: 'bare', provider: 'zai-coding-cn', expiresAt: '2099-09-30' }],
  }))
  assert.equal((await host.handler('health', { timezoneOffsetMinutes: -480 })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[0].expiresAt, '2099-09-30')
})

test('reset card RPC and legacy migration use the target IANA timezone rather than the current offset', async (t) => {
  const dshHome = await makeHome(t)
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  await writeFile(storedPath, JSON.stringify({ version: 1, kinds: {}, resetCards: [
    { id: 'legacy', provider: 'zai-coding-cn', expiresAt: '2099-12-01T08:00' },
  ] }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  const timezone = { timezoneOffsetMinutes: 240, timeZone: 'America/New_York' }
  assert.equal((await host.handler('health', timezone)).ok, true)
  let config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[0].expiresAt, '2099-12-01T13:00:00.000Z')
  assert.equal((await host.handler('quota-reset-card', { provider: 'zai-coding-cn', expiresAt: '2099-12-02T08:00', ...timezone })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[1].expiresAt, '2099-12-02T13:00:00.000Z')
})

test('health counts the inclusive seven-day reset window using client end-of-day', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-reset-window-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.parse('2026-12-26T16:00:00Z')
  t.mock.method(Date, 'now', () => now)
  const week = 7 * 86400000
  const expiries = ['2026-12-26', '2026-12-27', new Date(now + week).toISOString(), new Date(now + week + 1).toISOString(), null]
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1, kinds: {}, resetCards: expiries.map((expiresAt, i) => ({ id: `card${i}`, provider: 'zai-coding-cn', label: 'private', expiresAt })),
  }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  const health = await host.handler('health', { timeZone: 'Asia/Shanghai', timezoneOffsetMinutes: -480 })
  assert.deepEqual(health.value.resetCardExpiry, { count: 2, nearest: now + 86400000 - 1, provider: 'zai-coding-cn' })
})

test('health prunes an expired reset card when the config TTL elapses without an mtime change', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-ttl-expiry-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  const base = Date.now()
  await writeFile(storedPath, JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [
      // 4 秒后到期的精确时刻卡（完整 ISO 串，避开 datetime-local 的分钟截断）：
      // 首次加载在 7 天窗口内；mock 时间推进 6 秒后既过期、又跨过 5s 配置 TTL。
      { id: 'dying', provider: 'zai-coding-cn', label: '临期卡', expiresAt: new Date(base + 4000).toISOString() },
      // 远期卡：prune 后必须继续留在磁盘与配置里。
      { id: 'keep', provider: 'zai-coding-cn', label: '远期卡', expiresAt: '2099-01-01' },
    ],
  }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  // mock 时钟：缓存的 TTL 判定与到期判定都在调用点读 Date.now，推进 mock 即可跨过两者，
  // 文件 mtime 保持不变——这正是「TTL 到期但配置没被改写」的读路径。
  const realNow = Date.now
  let mockNow = base
  Date.now = () => mockNow
  try {
    // 第一次 health：TTL 首载（或快路径），卡未过期 → 仍留在磁盘。
    const first = await host.handler('health', { timezoneOffsetMinutes: 0 })
    assert.equal(first.ok, true)
    assert.equal('resetCardsExpiringSoon' in first.value, false)
    assert.equal(first.value.resetCardExpiry.count, 1)
    let config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
    assert.deepEqual(config.resetCards.map((card) => card.id), ['dying', 'keep'])
    // 推进 6 秒（> 5s TTL 且已跨过到期时刻）：慢路径 stat 后 mtime 未变、不重新加载，
    // 该分支同样要 prune——否则停在面板只靠 health 轮询时，运行期到点的卡清不掉。
    mockNow += 6000
    const second = await host.handler('health', { timezoneOffsetMinutes: 0 })
    assert.equal(second.ok, true)
    assert.equal(second.value.resetCardExpiry, undefined)
    // 内存剔除后落盘：磁盘只剩远期卡。
    config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
    assert.deepEqual(config.resetCards.map((card) => card.id), ['keep'])
    // 紧随的第三次 health 走 TTL 快路径，两条路都保持干净。
    const third = await host.handler('health', { timezoneOffsetMinutes: 0 })
    assert.equal(third.ok, true)
    config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
    assert.deepEqual(config.resetCards.map((card) => card.id), ['keep'])
  } finally {
    Date.now = realNow
  }
})

test('quota-reset-card stores an optional account scope so one CLIProxyAPI provider can hold per-account cards', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-rc-account-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const cpaProviders = { cpa: { baseURL: 'https://cpa.example.com', apiKeyEnv: 'CPA_KEY' } }
  const host = createHost(quotaHostOverrides(dshHome, cpaProviders, 'k'))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  // 同一 provider 下为两个 codex 账号各建一张卡（外加一张 provider 级卡）。
  assert.equal((await host.handler('quota-reset-card', { provider: 'cpa', account: 'codex-a@example.com', label: 'A 号周卡', expiresAt: '2099-01-01' })).ok, true)
  assert.equal((await host.handler('quota-reset-card', { provider: 'cpa', account: 'codex-b@example.com', label: 'B 号周卡' })).ok, true)
  assert.equal((await host.handler('quota-reset-card', { provider: 'cpa', label: '整体卡' })).ok, true)
  let config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.resetCards.map((card) => ({ provider: card.provider, account: card.account, label: card.label })), [
    { provider: 'cpa', account: 'codex-a@example.com', label: 'A 号周卡' },
    { provider: 'cpa', account: 'codex-b@example.com', label: 'B 号周卡' },
    { provider: 'cpa', account: undefined, label: '整体卡' },
  ])
  // account 与 label 同等对待：截断限长（128），不影响删除按 id 精确定位。
  const longAccount = 'x'.repeat(200)
  assert.equal((await host.handler('quota-reset-card', { provider: 'cpa', account: longAccount })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[3].account.length, 128)
  const target = config.resetCards.find((card) => card.account === 'codex-a@example.com')
  assert.equal((await host.handler('quota-reset-card', { provider: 'cpa', remove: true, id: target.id })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards.some((card) => card.account === 'codex-a@example.com'), false)
  // 同 provider 的其余账号卡与整体卡不受影响（删除按 id，不按 account）。
  assert.deepEqual(config.resetCards.map((card) => card.account), ['codex-b@example.com', undefined, 'x'.repeat(128)])
})

test('health does not touch the quota config when quota lookup is disabled', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-expiry-off-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  // 放一张明显过期的卡：功能关闭时 health 不得去读/改写额度配置，卡必须原样留在磁盘。
  await writeFile(storedPath, JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [{ id: 'stale', provider: 'zai-coding-cn', label: '过期卡', expiresAt: '2020-01-01' }],
  }))
  const overrides = quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k')
  const host = createHost({ ...overrides, featureSettings: { quotaLookup: false } })
  const health = await host.handler('health', { timezoneOffsetMinutes: 0 })
  assert.equal(health.ok, true)
  assert.equal('resetCardsExpiringSoon' in health.value, false)
  assert.equal(health.value.resetCardExpiry, undefined)
  // 功能关闭 → 不因 health 轮询触发额度配置读改写，过期卡保持原样。
  const config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.resetCards.map((card) => card.id), ['stale'])
})

test('quota-refresh bypasses success TTL once but retains a hard manual cooldown', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-refresh-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  // 只让 opencode-go 可适配（zai 的 bigmodel baseURL 会被自动推断接入，干扰请求数断言）。
  const refreshProviders = {
    'opencode-go': { baseURL: 'https://opencode.ai/zen/go/v1/', apiKeyEnv: 'OPENCODE_GO_API_KEY' },
    'relay-unknown': { apiKeyEnv: 'OPENROUTER_API_KEY' },
  }
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' }, resetCards: [] }))
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push({ url: String(url), auth: options.headers?.Authorization })
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify(OPENCODE_FIXTURE))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, refreshProviders, 'k-123'))
  assert.equal(await grantQuota(host, 'opencode-go'), true)

  // 双白名单：未登记 provider 与未适配 provider 都拒绝。
  assert.deepEqual(await host.handler('quota-refresh', { provider: 'nope' }), { ok: false, error: 'unknown-provider' })
  assert.deepEqual(await host.handler('quota-refresh', { provider: 'relay-unknown' }), { ok: false, error: 'not-adapted' })

  // 首次快照触发常规拉取；随后立即手动刷新——虽在成功 TTL/最小间隔内，也必须再打一次上游。
  assert.equal((await host.handler('quota', {})).ok, true)
  await waitFor(() => requests.length >= 1, 'first upstream call')
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve))
  assert.equal((await host.handler('quota-refresh', { provider: 'opencode-go' })).ok, true)
  await waitFor(() => requests.length >= 2, 'forced upstream call')
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, 2)
  assert.equal(new URL(requests[1].url).pathname, '/zen/go/v1/usage')
  // 紧接着再次强刷命中不可绕过的硬冷却，不产生第三次上游请求。
  const cooled = await host.handler('quota-refresh', { provider: 'opencode-go' })
  assert.equal(cooled.ok, false)
  assert.equal(cooled.error, 'refresh-cooldown')
  assert.equal(typeof cooled.nextAllowedAt, 'number')
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, 2)

  // 强刷结果经后续快照带出：行回到 ok 且窗口齐全。
  const view = await host.handler('quota', {})
  const row = view.value.providers.find((entry) => entry.provider === 'opencode-go')
  assert.equal(row.status, 'ok')
  assert.equal(row.windows.length, 3)
})

test('quota endpoint resolver returns fixed chains and accepts only safe registered dynamic hosts', () => {
  assert.deepEqual(quotaEndpointFor('zai-coding-cn', ''), [
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    'https://api.z.ai/api/monitor/usage/quota/limit',
  ])
  assert.deepEqual(quotaEndpointFor('zai-coding-cn', 'https://open.bigmodel.cn/api/coding/paas/v4'), [
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    'https://api.z.ai/api/monitor/usage/quota/limit',
  ])
  assert.deepEqual(quotaEndpointFor('openrouter', ''), ['https://openrouter.ai/api/v1/credits'])
  assert.deepEqual(quotaEndpointFor('opencode-go', 'https://opencode.ai/zen/go/v1'), ['https://opencode.ai/zen/go/v1/usage'])
  assert.deepEqual(quotaEndpointFor('opencode-go', 'https://api.opencode.ai/custom'), ['https://api.opencode.ai/custom/usage'])
  assert.deepEqual(quotaEndpointFor('opencode-go', 'http://opencode.ai/zen/go/v1'), [])
  assert.deepEqual(quotaEndpointFor('opencode-go', 'https://opencode.ai.attacker.example/steal'), [])
  assert.deepEqual(quotaEndpointFor('opencode-go', 'https://user:pass@opencode.ai/steal'), [])
  assert.deepEqual(quotaEndpointFor('opencode-go', 'https://127.0.0.1/steal'), [])
})

// ─── v0.24 CLIProxyAPI 账号额度（cliproxy 管理面）───────────────────────────

const CLIPROXY_CODEX_FIXTURE = {
  rate_limit: {
    primary_window: { used_percent: 42.6, reset_at: 1756000000, limit_window_seconds: 18000 },
    secondary_window: { used_percent: 7, reset_at: 1756500000, limit_window_seconds: 604800 },
  },
  plan_type: 'team',
}

const CLIPROXY_GEMINI_BUCKETS_FIXTURE = {
  buckets: [
    { modelId: 'gemini-2.5-pro', remainingFraction: 0.9, resetTime: '2026-09-01T00:00:00Z' },
    { modelId: 'gemini-2.5-flash', remainingFraction: 1, resetTime: '2026-09-01T00:00:00Z' },
    { modelId: 'broken-no-fraction' },
  ],
}

test('cliproxy upstream parsers fold codex/gemini/antigravity shapes into used-percent windows', () => {
  // Codex：used_percent 已用口径 + unix 秒重置；缺字段的窗口跳过。
  const codex = normalizeCodexRateLimit(CLIPROXY_CODEX_FIXTURE.rate_limit)
  // 桶位由 limit_window_seconds 推导（18000→5h、604800→week），已用多的排前面。
  assert.deepEqual(codex.map((w) => [w.kindKey, w.percent]), [['codex-5h', 43], ['codex-week', 7]])
  assert.equal(codex[0].resetsAt, new Date(1756000000 * 1000).toISOString())
  assert.equal(normalizeCodexRateLimit(null).length, 0)
  assert.deepEqual(normalizeCodexRateLimit({ primary_window: { used_percent: 'NaN-ish' } }), [])
  // 用户实测踩中的形状：主槽位本身就是周额度（604800s），secondary 为 null。
  const weeklyPrimary = normalizeCodexRateLimit({ primary_window: { used_percent: 12, reset_at: 1756000000, limit_window_seconds: 604800 }, secondary_window: null })
  assert.deepEqual(weeklyPrimary.map((w) => [w.id, w.kindKey, w.percent]), [['codex-week', 'codex-week', 12]])
  // 缺窗口长度时回退位置命名。
  assert.deepEqual(normalizeCodexRateLimit({ primary_window: { used_percent: 1 } }).map((w) => w.kindKey), ['codex-primary'])

  // GeminiCLI：remainingFraction∈[0,1] 折算已用%（clamp 不启发式），剩得最少的排前面。
  const gemini = normalizeGeminiBuckets(CLIPROXY_GEMINI_BUCKETS_FIXTURE.buckets)
  assert.deepEqual(gemini.map((w) => [w.id, w.kindKey, w.percent]), [
    ['gemini-2-5-pro', 'gemini-2.5-pro', 10],
    ['gemini-2-5-flash', 'gemini-2.5-flash', 0],
  ])
  assert.equal(gemini[0].resetsAt, '2026-09-01T00:00:00.000Z')
  // 越界 clamp：1.7 视为满、-0.5 视为空。
  assert.deepEqual(normalizeGeminiBuckets([{ modelId: 'x', remainingFraction: 1.7 }]).map((w) => w.percent), [0])
  assert.deepEqual(normalizeGeminiBuckets([{ modelId: 'x', remainingFraction: -0.5 }]).map((w) => w.percent), [100])
  assert.equal(normalizeGeminiBuckets('nope').length, 0)

  // Antigravity：models{}.quotaInfo（camel/snake 双形态），同样按剩余升序。
  const antigravity = normalizeAntigravityModels({
    'claude-sonnet-4-5': { quotaInfo: { remainingFraction: 0.25, resetTime: 1756000000 } },
    'gpt-oss-120b-medium': { quota_info: { remaining_fraction: 0.5 } },
    chat_20706: { isInternal: true, quotaInfo: { remainingFraction: 1 } },
    broken: {},
  })
  assert.deepEqual(antigravity.map((w) => [w.kindKey, w.percent]), [['claude-sonnet-4-5', 75], ['gpt-oss-120b-medium', 50]])

  // 支持数组形态和直接挂在 entry 上的 remainingFraction
  const antigravityArray = normalizeAntigravityModels([
    { name: 'gemini-3-pro', quotaInfo: { remainingFraction: 0.8 } },
    { name: 'gemini-3-flash', remainingFraction: 0.9 },
    { name: 'internal-tool', isInternal: true, remainingFraction: 1 },
  ])
  assert.deepEqual(antigravityArray.map((w) => [w.kindKey, w.percent]), [['gemini-3-pro', 20], ['gemini-3-flash', 10]])

  // Antigravity retrieveUserQuotaSummary 池化结构（1.8KB 官方配额汇总）
  const summary = normalizeAntigravityQuotaSummary([
    {
      displayName: 'Gemini Models',
      buckets: [
        { bucketId: 'gemini-weekly', window: 'weekly', resetTime: '2026-09-10T13:48:45Z', remainingFraction: 0.95 },
        { bucketId: 'gemini-5h', window: '5h', resetTime: '2026-09-03T18:48:45Z', remainingFraction: 0.78 },
      ],
    },
    {
      displayName: 'Claude and GPT models',
      buckets: [
        { bucketId: '3p-weekly', window: 'weekly', resetTime: '2026-09-10T14:48:53Z', remainingFraction: 1 },
        { bucketId: '3p-5h', window: '5h', resetTime: '2026-09-03T19:48:53Z', remainingFraction: 0.8 },
      ],
    },
  ])
  assert.deepEqual(summary.map((w) => [w.kindKey, w.percent]), [
    ['gemini-5h', 22],
    ['gemini-week', 5],
    ['claude-5h', 20],
    ['claude-week', 0],
  ])
})

test('cliproxy api-call envelope and account plan builders follow the management contract', () => {
  // 信封解包：body 字符串 / 对象 / 坏 JSON / 非对象。
  assert.deepEqual(unwrapCliproxyApiCallEnvelope({ status_code: 200, body: '{"a":1}' }), { statusCode: 200, payload: { a: 1 } })
  assert.deepEqual(unwrapCliproxyApiCallEnvelope({ status_code: '200', body: { a: 1 } }), { statusCode: 200, payload: { a: 1 } })
  assert.deepEqual(unwrapCliproxyApiCallEnvelope({ status_code: 200, body: 'not-json{' }), { statusCode: 200, payload: null })
  assert.deepEqual(unwrapCliproxyApiCallEnvelope({ status_code: 403, body: '"x"' }), { statusCode: 403, payload: null })
  assert.deepEqual(unwrapCliproxyApiCallEnvelope(null), { statusCode: 0, payload: null })

  // project 提取：条目字段优先，回落文件名 gemini-{email}-{project}.json。
  assert.equal(cliproxyProjectFor({ project_id: ' direct-project ', name: 'gemini-x@gmail.com-file-name.json' }), 'direct-project')
  assert.equal(cliproxyProjectFor({ name: 'gemini-user@gmail.com-focused-brace-480503-c1.json' }), 'focused-brace-480503-c1')
  assert.equal(cliproxyProjectFor({ name: 'codex-something.json' }), '')
  assert.equal(cliproxyProjectFor({ name: 'gemini-nodash@local' }), '')

  // 计划构建：codex GET wham、antigravity 六候选带 UA（daily 池优先，CPA 流量默认打 daily）、
  // gemini 带 project、其余不支持。
  const codexPlan = buildCliproxyAccountPlan({ provider: 'codex' })
  assert.equal(codexPlan.calls.length, 1)
  assert.equal(codexPlan.calls[0].method, 'GET')
  assert.ok(codexPlan.calls[0].url.includes('chatgpt.com/backend-api/wham/usage'))
  assert.equal(codexPlan.calls[0].header.Authorization, 'Bearer $TOKEN$')
  const antigravityPlan = buildCliproxyAccountPlan({ type: 'antigravity' })
  assert.equal(antigravityPlan.calls.length, 3)
  assert.ok(antigravityPlan.calls.every((call) => call.method === 'POST' && call.data === '{}'))
  assert.match(antigravityPlan.calls[0].header['User-Agent'], /antigravity\//)
  // v1.4.8 复核：候选收敛为 daily-only——daily 是 CPA antigravity 流量的真实去向（executor
  // "Consumer credentials default to daily"）；prod 是独立空池且管理面无法识别企业 base_url，
  // 错池数字比窗口缺席更糟，任何候选都不得指向 cloudcode-pa。
  for (const call of antigravityPlan.calls) {
    assert.ok(call.url.startsWith('https://daily-cloudcode-pa.'), call.url)
  }
  assert.ok(antigravityPlan.calls[0].url.endsWith('/v1internal:retrieveUserQuotaSummary'))
  const geminiPlan = buildCliproxyAccountPlan({ provider: 'gemini-cli', name: 'gemini-u@gmail.com-p1.json' })
  assert.deepEqual(JSON.parse(geminiPlan.calls[0].data), { project: 'p1' })
  assert.equal(buildCliproxyAccountPlan({ provider: 'gemini-cli', name: 'no-project.json' }), null)
  assert.equal(buildCliproxyAccountPlan({ provider: 'claude' }), null)
  assert.equal(buildCliproxyAccountPlan({}), null)
})

test('cliproxy origin guard and pin derivation reject unsafe baseURLs', () => {
  // 钉住派生：HTTPS + DNS 域名 + 默认端口才收；IP/明文/自定义端口/userinfo 一律拒。
  assert.equal(cliproxyPinHostFromBaseURL('https://cli.example.org/api'), 'cli.example.org')
  assert.equal(cliproxyPinHostFromBaseURL('https://cli.example.org:443/'), 'cli.example.org')
  assert.equal(cliproxyPinHostFromBaseURL('https://CLI.Example.Org./api'), 'cli.example.org')
  assert.equal(cliproxyPinHostFromBaseURL('http://cli.example.org/api'), undefined)
  assert.equal(cliproxyPinHostFromBaseURL('https://127.0.0.1:8317'), undefined)
  // IP 字面量的非十进制编码：十六进制（整体/逐段）、纯整数、八进制标签都能被 getaddrinfo
  // 解析成 IP（实测 0x7f000001 → 127.0.0.1），钉住派生与外呼守卫一律拒收。
  assert.equal(cliproxyPinHostFromBaseURL('https://0x7f000001'), undefined)
  assert.equal(cliproxyPinHostFromBaseURL('https://0x7f.0.0.1/api'), undefined)
  assert.equal(cliproxyPinHostFromBaseURL('https://2130706433'), undefined)
  assert.equal(cliproxyPinHostFromBaseURL('https://0177.0.0.1'), undefined)
  // 数字标签混在真域名里不是 IP（nip.io 这类通配 DNS 服务仍可用）。
  assert.equal(cliproxyPinHostFromBaseURL('https://127.0.0.1.nip.io'), '127.0.0.1.nip.io')
  assert.equal(cliproxyPinHostFromBaseURL('https://user:pass@cli.example.org'), undefined)
  assert.equal(cliproxyPinHostFromBaseURL('https://cli.example.org:8443'), undefined)
  assert.equal(cliproxyPinHostFromBaseURL('not a url'), undefined)

  // origin 守卫：精确命中钉住表才放行；子域不算命中（不做子串猜测）。
  const pinned = ['cli.example.org']
  assert.equal(safeCliproxyOrigin('https://cli.example.org/api', pinned), 'https://cli.example.org')
  assert.equal(safeCliproxyOrigin('https://evil.cli.example.org/api', pinned), undefined)
  assert.equal(safeCliproxyOrigin('https://cli.example.org.attacker.example/', pinned), undefined)
  assert.equal(safeCliproxyOrigin('https://cli.example.org', []), undefined)
  // 守卫同样拒收十六进制 IP 编码（即使手工把这种条目写进钉住表也不放行）。
  assert.equal(safeCliproxyOrigin('https://0x7f000001', ['0x7f000001']), undefined)

  // fetch 守卫：baseURL 缺失 → no-base-url；未钉/失配 → host-not-pinned；命中 → 放行。
  assert.equal(cliproxyFetchGuard({ name: 'cpa', baseURL: '' }, {}), 'no-base-url')
  assert.equal(cliproxyFetchGuard({ name: 'cpa', baseURL: 'https://cli.example.org' }, { allowedHosts: {} }), 'host-not-pinned')
  assert.equal(cliproxyFetchGuard({ name: 'cpa', baseURL: 'https://other.example.org' }, { allowedHosts: { cpa: ['cli.example.org'] } }), 'host-not-pinned')
  assert.equal(cliproxyFetchGuard({ name: 'cpa', baseURL: 'https://cli.example.org/x' }, { allowedHosts: { cpa: ['cli.example.org'] } }), null)
})

/** https.request 桩：按 URL/方法返回固定信封；记录全部请求供断言。
 * 注意在请求创建时同步捕获条目：并发请求的 nextTick 回调乱序到达，事后取末尾元素会串话。 */
function stubHttpsRequest(t, handler) {
  const originalRequest = https.request
  const requests = []
  https.request = (url, options, callback) => {
    const entry = { url: String(url), method: options.method || 'GET', auth: options.headers?.Authorization, cookie: options.headers?.Cookie, headers: options.headers }
    requests.push(entry)
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    request.write = (chunk) => { entry.body = String(chunk) }
    request.end = () => {
      process.nextTick(async () => {
        const outcome = await handler(entry)
        response.statusCode = outcome.status ?? 200
        callback(response)
        if (outcome.payload !== undefined) response.emit('data', JSON.stringify(outcome.payload))
        response.emit('end')
      })
    }
    return request
  }
  t.after(() => { https.request = originalRequest })
  return requests
}

const CLIPROXY_FILES = {
  files: [
    { auth_index: 'idx-codex', provider: 'codex', email: 'codex-user@example.com', name: 'codex-user@example.com.json' },
    { auth_index: 'idx-gemini', provider: 'gemini-cli', email: 'gm@gmail.com', name: 'gemini-gm@gmail.com-my-prj.json' },
    { auth_index: 'idx-claude', provider: 'claude', email: 'cl@example.com' }, // 不支持 → 跳过
    { auth_index: 'idx-qwen', provider: 'qwen', disabled: true },               // 禁用 → 跳过
    { provider: 'antigravity' },                                                // 缺 auth_index → 跳过
  ],
}

test('cliproxy RPC merges per-account windows via the management plane without touching the proxy key', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  const resolvedNames = []
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ cpa: { displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' } }),
      // 凭据服务按名字区分：管理密钥线索命中 mgmt-secret；代理 key 线索若被误试则记录下来。
      credentials: { resolve: async (name) => {
        resolvedNames.push(name)
        return name === 'CPA_MANAGEMENT_KEY' ? { value: 'mgmt-secret' } : { value: 'proxy-key-value' }
      } },
    },
  })
  const requests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v0/management/auth-files')) return { payload: CLIPROXY_FILES }
    const body = JSON.parse(request.body ?? '{}')
    if (body.url === 'https://chatgpt.com/backend-api/wham/usage') {
      return { payload: { status_code: 200, header: {}, body: JSON.stringify(CLIPROXY_CODEX_FIXTURE) } }
    }
    if (body.url === 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota') {
      return { payload: { status_code: 200, body: CLIPROXY_GEMINI_BUCKETS_FIXTURE } } // 对象形态 body 也兼容
    }
    return { status: 500 }
  })
  assert.equal(await grantQuota(host, 'cpa'), true)

  const first = await host.handler('quota', {})
  assert.equal(first.ok, true)
  await waitFor(() => requests.filter((r) => r.url.endsWith('/api-call')).length >= 2, 'two api-calls')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  // 凭据发现只试管理密钥线索——代理 key（apiKeyEnv）绝不发往管理面（fail2ban 教训写进实现）。
  assert.deepEqual(resolvedNames, ['CPA_MANAGEMENT_KEY'])
  assert.ok(requests.length >= 3)
  assert.ok(requests.every((request) => request.auth === 'Bearer mgmt-secret'))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'cpa')
  assert.equal(row.status, 'ok')
  assert.equal(row.kind, 'cliproxy')
  assert.equal(row.kindSource, 'config')
  assert.equal(row.credentialEntryKey, 'editManagement')
  const byKind = new Map(row.windows.map((window) => [window.kindKey, window]))
  assert.equal(byKind.get('codex-5h').percent, 43)
  assert.equal(byKind.get('codex-5h').label, 'codex-user@example.com')
  assert.equal(byKind.get('codex-5h').resetsAt, new Date(1756000000 * 1000).toISOString())
  assert.deepEqual(row.windows.filter((window) => window.label === 'gm@gmail.com').map((window) => window.percent).sort(), [0, 10])
  // api-call 请求体走管理契约：auth_index + $TOKEN$ 头由 CPA 代换。
  const codexCall = JSON.parse(requests.find((request) => request.body?.includes('wham/usage'))?.body ?? '{}')
  assert.equal(codexCall.auth_index, 'idx-codex')
  assert.equal(codexCall.header.Authorization, 'Bearer $TOKEN$')
})

test('cliproxy RPC merges Antigravity accounts when upstream fetchAvailableModels exceeds 64KB', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-ag-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ cpa: { displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' } }),
      credentials: { resolve: async (name) => (name === 'CPA_MANAGEMENT_KEY' ? { value: 'mgmt-secret' } : undefined) },
    },
  })
  // 构造 >64KB 的 Antigravity 模型响应（模拟真实 Google Cloud Code 返回的大量系统提示词/实验参数）
  const largeModels = {
    'claude-sonnet-4-6': {
      displayName: 'Claude Sonnet 4.6 (Thinking)',
      quotaInfo: { remainingFraction: 0.75, resetTime: '2026-09-03T19:00:00Z' },
      padding: 'x'.repeat(70 * 1024),
    },
    'gemini-3-flash': {
      displayName: 'Gemini 3 Flash',
      quotaInfo: { remainingFraction: 0.9, resetTime: '2026-09-03T19:00:00Z' },
      padding: 'y'.repeat(20 * 1024),
    },
  }
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v0/management/auth-files')) {
      return {
        payload: {
          files: [
            { auth_index: 'idx-antigravity', provider: 'antigravity', email: 'ag@example.com' },
          ],
        },
      }
    }
    if (request.url.endsWith('/v0/management/api-call')) {
      return { payload: { status_code: 200, body: JSON.stringify({ models: largeModels }) } }
    }
    return { status: 500 }
  })

  assert.equal(await grantQuota(host, 'cpa'), true)

  const first = await host.handler('quota', {})
  assert.equal(first.ok, true)
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'cpa')
  assert.equal(row.status, 'ok')
  const byKind = new Map(row.windows.map((w) => [w.kindKey, w]))
  assert.ok(byKind.has('claude-sonnet-4-6'), 'claude-sonnet-4-6 should be parsed from Antigravity')
  assert.equal(byKind.get('claude-sonnet-4-6').percent, 25)
  assert.equal(byKind.get('claude-sonnet-4-6').label, 'ag@example.com')
})

test('cliproxy RPC falls back to auth-file quota signals when Codex wham/usage is unavailable', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-codex-fallback-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ cpa: { displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' } }),
      credentials: { resolve: async (name) => (name === 'CPA_MANAGEMENT_KEY' ? { value: 'mgmt-secret' } : undefined) },
    },
  })
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v0/management/auth-files')) {
      return {
        payload: {
          files: [
            {
              auth_index: 'idx-codex-fallback',
              provider: 'codex',
              email: 'codex-fallback@example.com',
              quota: {
                signals: {
                  // 相对时间（2026-09 时敏教训：固定魔法数会随真实日期过期——
                  // 原 fixture 副窗重置点在发布次日即沦为过去，测试无预兆转红）：
                  // 主窗重置点=过去（死窗，下方断言其被丢弃）、副窗=未来（保留）。
                  'X-Codex-Primary-Used-Percent': '21',
                  'X-Codex-Primary-Reset-At': String(Math.floor(Date.now() / 1000) - 3600),
                  'X-Codex-Secondary-Used-Percent': '73',
                  'X-Codex-Secondary-Reset-At': String(Math.floor(Date.now() / 1000) + 7 * 86400),
                },
              },
            },
          ],
        },
      }
    }
    // 模拟 ChatGPT wham/usage 报 404
    if (request.url.endsWith('/v0/management/api-call')) {
      return { payload: { status_code: 404, body: '' } }
    }
    return { status: 500 }
  })

  assert.equal(await grantQuota(host, 'cpa'), true)
  const first = await host.handler('quota', {})
  assert.equal(first.ok, true)
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'cpa')
  assert.equal(row.status, 'ok')
  // v1.3.1 修订：快照窗口重置点已过（fixture 主窗重置点取过去时刻）＝快照描述的
  // 窗口已结束，是死数据 → 直接丢弃；未过期的副窗保留但带 stale 标记（客户端渲染「缓存」徽标）。
  const byKind = new Map(row.windows.map((w) => [w.kindKey, w]))
  assert.equal(byKind.get('codex-5h'), undefined)
  assert.equal(byKind.get('codex-week').percent, 73)
  assert.equal(byKind.get('codex-week').label, 'codex-fallback@example.com')
  assert.equal(byKind.get('codex-week').stale, true)
})

test('cliproxy RPC surfaces mgmt-disabled and host-not-pinned as stable error codes', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-err-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy', unpinned: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  let authFilesStatus = 404
  const requests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v0/management/auth-files')) return { status: authFilesStatus }
    return {}
  })
  const host = createHost(quotaHostOverrides(dshHome, {
    cpa: { baseURL: 'https://cli.example.org' },
    unpinned: { baseURL: 'https://moved.example.org' },
  }, 'mgmt-secret'))
  assert.equal(await grantQuota(host, 'cpa'), true)
  await host.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const rows = (await host.handler('quota', {})).value.providers
  const cpaRow = rows.find((row) => row.provider === 'cpa')
  assert.equal(cpaRow.status, 'error')
  assert.equal(cpaRow.errorCode, 'mgmt-disabled') // secret-key 为空时 CPA 管理路由整体 404
  const unpinnedRow = rows.find((row) => row.provider === 'unpinned')
  assert.equal(unpinnedRow.status, 'unconfigured')
  assert.equal(unpinnedRow.grant.state, 'missing') // 未钉住目标不能授权，先于出网/取明文阻断
  assert.ok(requests.every((request) => !request.url.includes('moved.example.org'))) // 未钉住的域从未被打
})

test('cliproxy management key rejection counts as a credential error and keeps the fill-in entry', async (t) => {
  // 回归：错管理密钥此前归 http-status:401（非凭据类）→ 行落 error 且 credentialHints 整块缺席，
  // 界面上连一个能改回密钥的入口都没有。与其余 11 个 kind 对齐后，行回 unconfigured 并带线索。
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-badkey-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  const requests = stubHttpsRequest(t, () => ({ status: 401, payload: { error: 'invalid management key' } }))
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ cpa: { displayName: 'CPA', apiKeyEnv: 'CPA_PROXY_KEY', baseURL: 'https://cli.example.org' } }),
      credentials: {
        resolve: async () => ({ value: 'wrong-management-key' }),
        describe: async () => ({ configured: true, source: 'file', writable: true }),
      },
    },
  })
  assert.equal(await grantQuota(host, 'cpa'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'management call')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'cpa')
  assert.equal(row.status, 'unconfigured') // 不是锁死的 error 态
  assert.equal(row.errorCode, 'credential-rejected')
  assert.equal(row.errorDetail, 'invalid management key') // 上游原话照旧透出
  assert.equal(row.credentialEntryKey, 'editManagement')
  assert.deepEqual(row.credentialHints.map((hint) => [hint.name, hint.configured]), [
    ['CPA_MANAGEMENT_KEY', true],
    ['CLIPROXY_MANAGEMENT_KEY', true],
  ])
  assert.equal(row.manualOnly, true) // 确定性失败：自动重试停摆，只留手动
  assert.ok(requests.every((request) => request.auth === 'Bearer wrong-management-key'))
})

test('cliproxy fail2ban ban gets its own error code and stops automatic retries', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-ban-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  const bannedBody = { error: 'IP banned due to too many failed attempts. Try again in 29m10s' }
  const requests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v0/management/auth-files')) return { status: 403, payload: bannedBody }
    return {}
  })
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ cpa: { displayName: 'CPA', apiKeyEnv: 'CPA_PROXY_KEY', baseURL: 'https://cli.example.org' } }),
      credentials: { resolve: async () => ({ value: 'mgmt-secret' }), describe: async () => ({ configured: true, source: 'file', writable: true }) },
    },
  })
  assert.equal(await grantQuota(host, 'cpa'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'management call')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'cpa')
  assert.equal(row.status, 'error')
  assert.equal(row.errorCode, 'mgmt-banned') // 专属码：不是「上游返回错误状态 (HTTP 403)」
  assert.equal(row.errorDetail, 'IP banned due to too many failed attempts. Try again in 29m10s')
  assert.equal(row.manualOnly, true)
  assert.equal(row.nextAllowedAt, null)

  // 封禁只影响管理面（真机实测 /v1 推理面不受影响）：不进「额度态不可服务」名单，
  // 不因为管理面被封就把该渠道从子代理候选里摘掉；而同为 4xx 的其它错误照旧判不可服务。
  assert.equal(quotaProviderUnusable({ refreshing: false, lastError: row.errorCode, windows: [] }), false)
  assert.equal(quotaProviderUnusable({ refreshing: false, lastError: 'http-status:403', windows: [] }), true)

  // 封禁期间自动快照不再打上游；手动重试仍放行——这就是「仅可手动连接报错的渠道」。
  const before = requests.length
  await host.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, before)
  const refreshed = await host.handler('quota-refresh', { provider: 'cpa' })
  assert.equal(refreshed.ok, true)
  await waitFor(() => requests.length >= before + 1, 'manual retry hits upstream')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve)) // 等本轮落定，否则冷却判定被单飞短路
  // 紧接着的第二次手动点击命中冷却（冷却码由客户端本地化，不再有 refresh-backoff 分支）。
  const cooled = await host.handler('quota-refresh', { provider: 'cpa' })
  assert.equal(cooled.ok, false)
  assert.equal(cooled.error, 'refresh-cooldown')
  assert.equal(typeof cooled.nextAllowedAt, 'number')
})

test('cliproxy RPC names the failing account and upstream reason instead of one family code', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-reason-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v0/management/auth-files')) {
      return { payload: { files: [{ auth_index: 'idx-codex', provider: 'codex', email: 'codex-user@example.com' }] } }
    }
    // 代调回来的官方响应：401 + 上游原话（此前只回一个 upstream-status 家族码，账号与原话都丢）。
    return { payload: { status_code: 401, body: JSON.stringify({ error: { message: 'Provided authentication token is expired. Please try signing in again.' } }) } }
  })
  const host = createHost(quotaHostOverrides(dshHome, { cpa: { baseURL: 'https://cli.example.org' } }, 'mgmt-secret'))
  assert.equal(await grantQuota(host, 'cpa'), true)
  await host.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'cpa')
  assert.equal(row.status, 'error')
  assert.equal(row.errorCode, 'upstream-status:401')
  assert.equal(row.errorAccount, 'codex-user@example.com')
  assert.equal(row.errorDetail, 'Provided authentication token is expired. Please try signing in again.')
})

test('quota-config pins the cliproxy domain on save and clears it with the kind', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-pin-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost(quotaHostOverrides(dshHome, {
    cpa: { baseURL: 'https://pin.example.org/base' },
    plain: { baseURL: 'http://insecure.example.org' },
    empty: { baseURL: '' },
  }, 'k'))
  const saved = await host.handler('quota-config', { provider: 'cpa', kind: 'cliproxy' })
  assert.equal(saved.ok, true)
  let config = JSON.parse(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'))
  assert.deepEqual(config.allowedHosts.cpa, ['pin.example.org']) // 服务端从 settings 派生，浏览器零输入

  // 明文 http 与缺失 baseURL 分别拒绝，且不留半截钉住记录。
  assert.equal((await host.handler('quota-config', { provider: 'plain', kind: 'cliproxy' })).error, 'unsafe-provider-endpoint')
  assert.equal((await host.handler('quota-config', { provider: 'empty', kind: 'cliproxy' })).error, 'no-base-url')

  // 显式停用摘除钉住记录；clear 同样摘除。
  await host.handler('quota-config', { provider: 'cpa', kind: null })
  config = JSON.parse(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'))
  assert.equal(config.allowedHosts.cpa, undefined)
  await host.handler('quota-config', { provider: 'cpa', kind: 'cliproxy' })
  await host.handler('quota-config', { provider: 'cpa', clear: true })
  config = JSON.parse(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'))
  assert.equal(config.allowedHosts.cpa, undefined)
  // 换成非管理面 kind 时旧钉住记录一并清理。
  await host.handler('quota-config', { provider: 'cpa', kind: 'openrouter' }).catch(() => {})
  config = JSON.parse(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'))
  assert.equal(config.allowedHosts.cpa, undefined)
})

test('resetGates clears backoff and cooldown so a saved credential retries immediately', async (t) => {
  // 单元口径：force 只做单飞与手动冷却判定——手动重试不再被失败退避拦住（那正是「填错后
  // 无法重试」的老毛病）；resetGates 由宿主写入口触发，连手动模式/冷却一起清，随后的自动
  // 快照即可直接重试（保存凭据后的立即重试走的就是这条路）。
  const throttle = createQuotaThrottle({ successTtlMs: 0, minIntervalMs: 15_000, backoffBaseMs: 30_000, backoffMaxMs: 60_000 })
  const now = 900_000
  assert.equal(throttle.attempt('p', now).ok, true)
  throttle.settle('p', { ok: false, code: 'http-status:401' }, now)
  assert.equal(throttle.attempt('p', now + 1).reason, 'manual-only')   // 确定性失败：自动停摆
  assert.equal(throttle.force('p', now + 1).ok, true)                  // 手动不受退避/锁定阻拦
  assert.equal(throttle.attempt('p', now + 1, { manual: true }).ok, true)
  throttle.settle('p', { ok: false, code: 'http-status:401' }, now + 2)
  assert.equal(throttle.force('p', now + 3).reason, 'cooldown')        // 手动有不可绕过的冷却
  throttle.resetGates('p')
  assert.equal(throttle.view('p', now + 4).manualOnly, false)          // 写操作清锁
  assert.equal(throttle.force('p', now + 4).ok, true)                  // 连硬冷却一并清
  assert.equal(throttle.attempt('p', now + 4).ok, true)                // 换凭据后自动快照直接重试

  const old = throttle.attempt('q', now)
  assert.equal(old.ok, true)
  assert.equal(throttle.resetGates('q').ok, true)
  assert.equal(old.isCurrent(), false)
  assert.equal(throttle.attempt('q', now + 1).ok, true)
  assert.equal(throttle.attempt('q', now + 2).reason, 'inflight')
})

test('quota credential replacement accepts a new refresh and ignores the old late 401', async t => {
  const home = await makeHome(t)
  const provider = 'opencode-go'
  let key = 'old'
  const { handler } = createHost({ env: { DSH_HOME: home }, services: {
    settings: quotaSettings({ [provider]: { baseURL: 'https://opencode.ai/zen/go/v1' } }),
    credentials: { resolve: async () => ({ value: key }), set: async (_, value) => { key = value } },
  } })
  const original = https.get
  t.after(() => { https.get = original })
  const replies = []
  https.get = (_, options, callback) => {
    const req = new EventEmitter()
    req.destroy = () => {}
    replies.push(statusCode => {
      const res = Object.assign(new EventEmitter(), { statusCode, setEncoding() {}, resume() {} })
      callback(res)
      res.emit('data', JSON.stringify(OPENCODE_FIXTURE))
      res.emit('end')
    })
    return req
  }
  assert.equal(await grantQuota({ handler }, provider), true)
  await handler('quota', {})
  await settleQuotaHostWork(10)
  assert.equal(replies.length, 1)
  assert.equal((await handler('quota-credential-set', { provider, name: 'OPENCODE_GO_API_KEY', value: 'new' })).ok, true)
  // 换值会撤销旧授权：未重新授权时手动刷新也不得带新值出网。
  assert.equal((await handler('quota-refresh', { provider })).error, 'grant-required')
  assert.equal(await grantQuota({ handler }, provider), true)
  assert.equal((await handler('quota-refresh', { provider })).ok, true)
  await settleQuotaHostWork(10)
  replies[1]?.(200)
  await settleQuotaHostWork(10)
  replies[0](401)
  await settleQuotaHostWork(10)
  assert.equal(replies.length, 2)
  const row = (await handler('quota', {})).value.providers.find(item => item.provider === provider)
  assert.equal(row.status, 'ok')
  assert.ok(row.windows.length > 0)
  assert.equal(row.errorCode, undefined)
})

test('saving a credential clears the gates and the next snapshot fires upstream right away', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cred-retry-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { mimo: 'xiaomi-token-plan-cn' } }))
  let cookieValue = 'stale-cookie'
  let healthy = false
  let dedicatedRef = ''
  const credCalls = []
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ mimo: { displayName: 'MiMo', baseURL: '', apiKeyEnv: 'MIMO_TP_KEY' } }),
      credentials: {
        resolve: async () => ({ value: cookieValue }),
        describe: async (name) => ({ name, configured: name === 'XIAOMI_MIMO_CONSOLE_COOKIE' || name === dedicatedRef }),
        set: async (name, value) => { credCalls.push([name, value]); cookieValue = value },
      },
    },
  })
  const requests = stubHttpsRequest(t, (request) => {
    if (!healthy) return { status: 401 }
    if (request.url.endsWith('/tokenPlan/detail')) return { payload: XIAOMI_DETAIL_FIXTURE }
    if (request.url.endsWith('/tokenPlan/usage')) return { payload: XIAOMI_USAGE_FIXTURE }
    return { status: 404 }
  })
  assert.equal(await grantQuota(host, 'mimo'), true)

  // 第一轮：Cookie 失效 → 失败退避（30 秒起步）。
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'first attempt')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  // 存入新 Cookie：宿主清闸。不走真实时钟——若闸门没清，下面的快照 kick 会因退避被拒。
  healthy = true
  const saved = await host.handler('quota-credential-set', { provider: 'mimo', name: 'XIAOMI_MIMO_CONSOLE_COOKIE', value: 'fresh-cookie' })
  assert.equal(saved.ok, true)
  dedicatedRef = saved.value.ref
  assert.equal(credCalls.length, 1)
  assert.match(credCalls[0][0], /^DSH_QUOTA_mimo_/) // 专用引用，不覆盖模型/环境共享 Cookie
  assert.deepEqual([credCalls[0][1]], ['fresh-cookie'])
  // 改值已撤销授权；重新授权后再快照才携带新 Cookie 出网。
  assert.equal(await grantQuota(host, 'mimo'), true)

  await host.handler('quota', {})
  await waitFor(() => requests.length >= 3, 'immediate retry detail+usage')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'mimo')
  assert.equal(row.status, 'ok')
  assert.ok(requests.slice(-2).every((request) => request.cookie === 'fresh-cookie')) // 重试带着新值
})

test('fetchCliproxyUsage tolerates partial account failures and enforces the call budget', async (t) => {
  const profile = { name: 'cpa', baseURL: 'https://cli.example.org' }
  const context = { allowedHosts: { cpa: ['cli.example.org'] } }
  const credential = 'Bearer mgmt-secret'
  const manyFiles = {
    files: Array.from({ length: 12 }, (_, index) => ({
      auth_index: `idx-${index}`,
      provider: 'codex',
      email: `u${index}@example.com`,
    })),
  }

  // 全部上游失败：抛首个稳定错误码（upstream-status:状态码）+ 失败账号 + 上游原话（CPA 一行多账号，
  // 只回一个家族码用户无从下手）。
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: manyFiles }
    return { payload: { status_code: 500, body: '{"error":{"message":"upstream exploded"}}' } }
  })
  await assert.rejects(fetchCliproxyUsage({ profile, config: context, credential, signal: undefined }), (error) =>
    quotaErrorCode(error) === 'upstream-status:500'
    && error.account === 'u0@example.com'
    && error.detail === 'upstream exploded')

  // 部分失败：一个账号上游 403，其余成功 → 返回成功账号窗口，不拖垮整行。
  let firstCallSeen = false
  const partialRequests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: { files: manyFiles.files.slice(0, 3) } }
    const body = JSON.parse(request.body ?? '{}')
    if (body.auth_index === 'idx-0' && !firstCallSeen) {
      firstCallSeen = true
      return { payload: { status_code: 403, body: '{}' } }
    }
    return { payload: { status_code: 200, body: JSON.stringify(CLIPROXY_CODEX_FIXTURE) } }
  })
  const windows = await fetchCliproxyUsage({ profile, config: context, credential, signal: undefined })
  assert.ok(windows.length >= 4) // idx-1 与 idx-2 各两窗
  assert.equal(new Set(windows.map((window) => window.label)).has('u0@example.com'), false)

  // 预算上限：账号数截到 8、api-call 总次数 ≤12。
  const budgetRequests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: manyFiles }
    return { payload: { status_code: 200, body: JSON.stringify(CLIPROXY_CODEX_FIXTURE) } }
  })
  const okWindows = await fetchCliproxyUsage({ profile, config: context, credential, signal: undefined })
  assert.equal(budgetRequests.filter((request) => request.url.endsWith('/api-call')).length <= 12, true)
  assert.equal(okWindows.length <= 32, true)
})

test('fetchCliproxyUsage separates management-plane failures from account-level upstream failures', async (t) => {
  // 管理面失败（我们的 key/封禁/管理面没开）与账号级上游失败（HTTP 200 信封里的 status_code）
  // 是两回事：前者必须给出可行动的错误码，后者仍走 upstream-status。
  const profile = { name: 'cpa', baseURL: 'https://cli.example.org' }
  const context = { allowedHosts: { cpa: ['cli.example.org'] } }
  const credential = 'Bearer mgmt-secret'

  // 管理密钥被拒（401 invalid management key）→ 凭据类，与其余渠道同款。
  stubHttpsRequest(t, () => ({ status: 401, payload: { error: 'invalid management key' } }))
  await assert.rejects(fetchCliproxyUsage({ profile, config: context, credential, signal: undefined }), (error) =>
    quotaErrorCode(error) === 'credential-rejected' && error.detail === 'invalid management key')

  // fail2ban 封禁（403）→ 专属码 + 上游原话（含剩余时间），绝不与「密钥错」混为一谈。
  stubHttpsRequest(t, () => ({ status: 403, payload: { error: 'IP banned due to too many failed attempts. Try again in 29m10s' } }))
  await assert.rejects(fetchCliproxyUsage({ profile, config: context, credential, signal: undefined }), (error) =>
    quotaErrorCode(error) === 'mgmt-banned'
    && error.detail === 'IP banned due to too many failed attempts. Try again in 29m10s')

  // 403 的另一语义（上游原文 remote management disabled）：仍归管理面未启用，不给重填密钥的错觉。
  stubHttpsRequest(t, () => ({ status: 403, payload: { error: 'remote management disabled' } }))
  await assert.rejects(fetchCliproxyUsage({ profile, config: context, credential, signal: undefined }), (error) =>
    quotaErrorCode(error) === 'mgmt-disabled' && error.detail === 'remote management disabled')

  // api-call 途中管理密钥失效：不再是裸 upstream-status 家族码，而是凭据类（可重填）。
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: { files: [{ auth_index: 'idx-0', provider: 'codex', email: 'u0@example.com' }] } }
    return { status: 401, payload: { error: 'invalid management key' } }
  })
  await assert.rejects(fetchCliproxyUsage({ profile, config: context, credential, signal: undefined }), (error) =>
    quotaErrorCode(error) === 'credential-rejected' && error.account === 'u0@example.com')

  // 账号级上游 401（HTTP 200 信封）不受影响：仍是 upstream-status:401 + 账号 + 原话。
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: { files: [{ auth_index: 'idx-0', provider: 'codex', email: 'u0@example.com' }] } }
    return { payload: { status_code: 401, body: '{"error":{"message":"token expired"}}' } }
  })
  await assert.rejects(fetchCliproxyUsage({ profile, config: context, credential, signal: undefined }), (error) =>
    quotaErrorCode(error) === 'upstream-status:401' && error.detail === 'token expired')
})

test('fetchCliproxyUsage keeps window ids unique when codex windows collide on the same bucket code', async (t) => {
  const profile = { name: 'cpa', baseURL: 'https://cli.example.org' }
  const context = { allowedHosts: { cpa: ['cli.example.org'] } }
  // 两窗恰好同秒长度（都折算 codex-5h 桶码）：解析器会产出同码窗口，合并器必须保 id 唯一
  // ——重复 id 会复制 React key/testid；kindKey 不动，展示名仍按窗口码本地化。
  const colliding = {
    rate_limit: {
      primary_window: { used_percent: 40, reset_at: 1756000000, limit_window_seconds: 18000 },
      secondary_window: { used_percent: 10, reset_at: 1756500000, limit_window_seconds: 18000 },
    },
  }
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: { files: [{ auth_index: 'idx-0', provider: 'codex', email: 'u@example.com' }] } }
    return { payload: { status_code: 200, body: JSON.stringify(colliding) } }
  })
  const windows = await fetchCliproxyUsage({ profile, config: context, credential: 'Bearer k', signal: undefined })
  assert.equal(windows.length, 2)
  assert.deepEqual(windows.map((window) => window.id), ['u-example-com-0-codex-5h', 'u-example-com-0-codex-5h~'])
  assert.deepEqual(windows.map((window) => window.kindKey), ['codex-5h', 'codex-5h'])
})

test('fetchCliproxyUsage keeps account and Codex window order stable when calls finish out of order', async (t) => {
  const profile = { name: 'cpa', baseURL: 'https://cli.example.org' }
  const context = { allowedHosts: { cpa: ['cli.example.org'] } }
  const files = {
    files: [
      { auth_index: 'idx-a', provider: 'codex', email: 'a@example.com' },
      { auth_index: 'idx-b', provider: 'codex', email: 'b@example.com' },
    ],
  }
  const payloadFor = (authIndex) => authIndex === 'idx-a'
    ? { rate_limit: { primary_window: { used_percent: 80, limit_window_seconds: 18000 }, secondary_window: { used_percent: 10, limit_window_seconds: 604800 } } }
    : { rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18000 }, secondary_window: { used_percent: 80, limit_window_seconds: 604800 } } }
  stubHttpsRequest(t, async (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: files }
    const body = JSON.parse(request.body ?? '{}')
    if (body.auth_index === 'idx-a') await new Promise((resolve) => setTimeout(resolve, 15))
    return { payload: { status_code: 200, body: JSON.stringify(payloadFor(body.auth_index)) } }
  })

  const windows = await fetchCliproxyUsage({ profile, config: context, credential: 'Bearer k', signal: undefined })
  assert.deepEqual(windows.map((window) => [window.label, window.kindKey]), [
    ['a@example.com', 'codex-5h'],
    ['a@example.com', 'codex-week'],
    ['b@example.com', 'codex-5h'],
    ['b@example.com', 'codex-week'],
  ])
})

test('fetchCliproxyUsage marks snapshot fallback windows stale and drops windows whose reset has passed', async (t) => {
  const profile = { name: 'cpa', baseURL: 'https://cli.example.org' }
  const context = { allowedHosts: { cpa: ['cli.example.org'] } }
  // auth-files 内嵌 quota.signals 是 CPA 上次代调时缓存的快照，age 无上界（实测可到昨天）：
  // 主窗重置点已过（快照描述的窗口已结束=死数据），副窗重置点在未来（仍是可用近似值）。
  const pastReset = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const futureReset = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString()
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) {
      return {
        payload: {
          files: [{
            auth_index: 'idx-0',
            provider: 'codex',
            email: 'u@example.com',
            quota: { signals: { 'X-Codex-Primary-Used-Percent': '1', 'X-Codex-Primary-Reset-At': pastReset, 'X-Codex-Secondary-Used-Percent': '5', 'X-Codex-Secondary-Reset-At': futureReset } },
          }],
        },
      }
    }
    // 实时 api-call 失败 → 回退快照窗口。
    return { payload: { status_code: 500, body: 'boom' } }
  })
  const windows = await fetchCliproxyUsage({ profile, config: context, credential: 'Bearer k', signal: undefined })
  // 已过重置点的快照窗口直接丢弃：面板绝不显示「重置时间在过去」的窗口。
  assert.equal(windows.some((window) => window.kindKey === 'codex-5h'), false)
  // 未过期的快照窗口保留，但必须带 stale 标记（客户端渲染「缓存」徽标，与实时窗口可区分）。
  const week = windows.find((window) => window.kindKey === 'codex-week')
  assert.notEqual(week, undefined)
  assert.equal(week.stale, true)
})

test('fetchCliproxyUsage never falls back to the prod pool: daily summary failure lands on daily model-level data', async (t) => {
  const profile = { name: 'cpa', baseURL: 'https://cli.example.org' }
  const context = { allowedHosts: { cpa: ['cli.example.org'] } }
  // prod（cloudcode-pa）对同一账号返回合法形状的空池数字（2026-09-04 真机实测）——即使它 200
  // 可解析，也绝不能成为 daily 失败时的数据源；daily 摘要挂了应落到 daily 的模型级端点。
  const requests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) {
      return { payload: { files: [{ auth_index: 'idx-0', provider: 'antigravity', email: 'ag@example.com' }] } }
    }
    const body = JSON.parse(request.body ?? '{}')
    const url = String(body.url ?? '')
    if (url === 'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary') {
      return { payload: { status_code: 429, body: '' } }
    }
    if (url.startsWith('https://cloudcode-pa.')) {
      return {
        payload: {
          status_code: 200,
          body: JSON.stringify({ groups: [{ displayName: 'Gemini Models', buckets: [
            { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.85, resetTime: new Date(Date.now() + 6 * 24 * 3600 * 1000).toISOString() },
            { bucketId: 'gemini-5h', window: '5h', remainingFraction: 1, resetTime: new Date(Date.now() + 5 * 3600 * 1000).toISOString() },
          ] }] }),
        },
      }
    }
    if (url === 'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels') {
      return {
        payload: {
          status_code: 200,
          body: JSON.stringify({ models: { 'gemini-3-pro': { quotaInfo: { remainingFraction: 0.62, resetTime: new Date(Date.now() + 2 * 3600 * 1000).toISOString() } } } }),
        },
      }
    }
    return { payload: { status_code: 404, body: '' } }
  })
  const windows = await fetchCliproxyUsage({ profile, config: context, credential: 'Bearer k', signal: undefined })
  // 数据必须来自 daily 的模型级端点（同池），prod 空池数字一次都不许出现。
  const proModel = windows.find((window) => window.kindKey === 'gemini-3-pro')
  assert.notEqual(proModel, undefined)
  assert.equal(proModel.percent, 38)
  assert.equal(proModel.label, 'ag@example.com')
  // 注意不能用子串匹配：daily-cloudcode-pa.googleapis.com 包含 cloudcode-pa.googleapis.com。
  const prodCalled = requests.some((request) => {
    try { return String(JSON.parse(request.body ?? '{}').url ?? '').startsWith('https://cloudcode-pa.') } catch { return false }
  })
  assert.equal(prodCalled, false)
})

// ─── 小米 MiMo Token Plan（xiaomi-token-plan-cn）────────────────────────────
// 形状来源：platform.xiaomimimo.com 控制台 SPA bundle（2026-09 核实）——信封 {code,message,data}、
// usage.items[] 每项 {name, percent(0..1 小数), used, limit}，与「套餐使用情况」页同源。

const XIAOMI_DETAIL_FIXTURE = {
  code: 200,
  message: 'ok',
  data: {
    planCode: 'tp_pro_monthly',
    planName: 'Pro 月度套餐',
    expired: false,
    currentPeriodEnd: '2026-06-27T23:59:59Z',
    enableAutoRenew: false,
    hasAutoRenewSubscribed: false,
    clawEnabled: false,
  },
}

const XIAOMI_USAGE_FIXTURE = {
  code: 0,
  message: 'ok',
  data: {
    usage: {
      items: [
        { name: 'total_token', percent: 0.1234, used: 1357400000, limit: 11000000000 },
        { name: 'compensation_total_token', percent: 0.05, used: 164213564, limit: 3284271284 },
      ],
    },
  },
}

test('normalizeXiaomiTokenPlanUsage maps console usage buckets into unified windows', () => {
  const windows = normalizeXiaomiTokenPlanUsage(XIAOMI_DETAIL_FIXTURE.data, XIAOMI_USAGE_FIXTURE.data)
  assert.deepEqual(windows, [
    // 套餐名是纯数据：文本窗口置顶，本地化标签在客户端词典。
    { id: 'plan', kindKey: 'plan-name', text: 'Pro 月度套餐' },
    // percent 是 0..1 小数（×100 截断取整）；used/limit 原始数值透传；resetsAt = 订阅有效期。
    { id: 'total_token', kindKey: 'total_token', percent: 12, used: 1357400000, limit: 11000000000, resetsAt: new Date('2026-06-27T23:59:59Z').toISOString() },
    { id: 'compensation_total_token', kindKey: 'compensation_total_token', percent: 5, used: 164213564, limit: 3284271284, resetsAt: new Date('2026-06-27T23:59:59Z').toISOString() },
  ])

  // 控制台同款规则：补偿积分 limit===0 不渲染；缺 percent 的桶跳过；重复 name 去重。
  const partial = normalizeXiaomiTokenPlanUsage(
    { planCode: 'x', planName: ' Standard ', expired: true, currentPeriodEnd: '2020-01-01T00:00:00Z' },
    { usage: { items: [
      { name: 'total_token', percent: 0.5, used: 5, limit: 10 },
      { name: 'compensation_total_token', percent: 0.5, used: 1, limit: 0 }, // 无补偿积分 → 丢弃
      { name: 'mystery_bucket', used: 1, limit: 2 },                          // 缺 percent → 跳过
      { name: 'total_token', percent: 0.9, used: 9, limit: 10 },              // 重复 → 去重
      'junk',                                                                  // 非对象 → 跳过
    ] } },
  )
  assert.deepEqual(partial, [
    { id: 'plan', kindKey: 'plan-name', text: 'Standard' },
    // 已失效套餐不挂 resetsAt（避免误导性的未来倒计时）。
    { id: 'total_token', kindKey: 'total_token', percent: 50, used: 5, limit: 10 },
  ])
  assert.deepEqual(normalizeXiaomiTokenPlanUsage(undefined, undefined), [])
  assert.deepEqual(normalizeXiaomiTokenPlanUsage({}, { usage: { items: 'nope' } }), [])
})

test('unwrapXiaomiConsoleEnvelope accepts success codes and rejects login/business errors stably', () => {
  assert.deepEqual(unwrapXiaomiConsoleEnvelope({ code: 0, data: { a: 1 } }), { a: 1 })
  assert.deepEqual(unwrapXiaomiConsoleEnvelope({ code: 200, data: null }), {})
  assert.throws(() => unwrapXiaomiConsoleEnvelope({ code: 401, message: 'login required' }),
    (error) => quotaErrorCode(error) === 'credential-rejected' && error.detail === 'login required')
  assert.throws(() => unwrapXiaomiConsoleEnvelope({ code: 50001, message: 'inner error' }),
    (error) => quotaErrorCode(error) === 'bad-payload' && error.detail === 'inner error')
  for (const bad of [null, 'str', {}, { data: {} }]) {
    assert.throws(() => unwrapXiaomiConsoleEnvelope(bad), (error) => quotaErrorCode(error) === 'bad-payload')
  }
})

test('fetchXiaomiTokenPlanUsage sends the session cookie to fixed endpoints only', async (t) => {
  // 成功路径：两个固定 GET 都带裸 Cookie（无 Authorization），detail 先于 usage。
  const okRequests = stubHttpsRequest(t, (request) => {
    if (request.url === 'https://platform.xiaomimimo.com/api/v1/tokenPlan/detail') return { payload: XIAOMI_DETAIL_FIXTURE }
    if (request.url === 'https://platform.xiaomimimo.com/api/v1/tokenPlan/usage') return { payload: XIAOMI_USAGE_FIXTURE }
    return { status: 404 }
  })
  const windows = await fetchXiaomiTokenPlanUsage({ credential: 'sid=abc; userId=42', signal: undefined })
  assert.equal(windows.length, 3)
  assert.ok(okRequests.every((request) => request.auth === undefined))
  assert.deepEqual(okRequests.map((request) => request.cookie), ['sid=abc; userId=42', 'sid=abc; userId=42'])

  // 粘贴带入的「Cookie:」前缀（带或不带空格）剥掉再上头。
  const prefixRequests = stubHttpsRequest(t, () => ({ payload: XIAOMI_DETAIL_FIXTURE }))
  await fetchXiaomiTokenPlanUsage({ credential: 'Cookie: sid=xyz', signal: undefined })
  assert.ok(prefixRequests.every((request) => request.cookie === 'sid=xyz'))

  // 空 Cookie（凭据链全落空后不该发生，仍防御）→ credential-missing。
  await assert.rejects(fetchXiaomiTokenPlanUsage({ credential: '', signal: undefined }),
    (error) => quotaErrorCode(error) === 'credential-missing')
})

test('fetchXiaomiTokenPlanUsage normalizes login failures and missing subscriptions', async (t) => {
  // HTTP 401（登录态失效）→ credential-rejected，别让用户对着状态码猜。
  stubHttpsRequest(t, () => ({ status: 401 }))
  await assert.rejects(fetchXiaomiTokenPlanUsage({ credential: 'sid=abc', signal: undefined }),
    (error) => quotaErrorCode(error) === 'credential-rejected')

  // HTTP 200 但信封 code:401 同样归一。
  stubHttpsRequest(t, () => ({ payload: { code: 401, message: 'not logged in' } }))
  await assert.rejects(fetchXiaomiTokenPlanUsage({ credential: 'sid=abc', signal: undefined }),
    (error) => quotaErrorCode(error) === 'credential-rejected')

  // 无订阅（detail 无 planCode 且无可用额度桶）→ 独立稳定错误码。
  stubHttpsRequest(t, (request) => request.url.endsWith('/detail')
    ? { payload: { code: 200, data: {} } }
    : { payload: { code: 200, data: { usage: { items: [] } } } })
  await assert.rejects(fetchXiaomiTokenPlanUsage({ credential: 'sid=abc', signal: undefined }),
    (error) => quotaErrorCode(error) === 'no-subscription')

  // 上游 500 维持 http-status 稳定码（后缀带具体状态码）。
  stubHttpsRequest(t, () => ({ status: 500 }))
  await assert.rejects(fetchXiaomiTokenPlanUsage({ credential: 'sid=abc', signal: undefined }),
    (error) => quotaErrorCode(error) === 'http-status:500')
})

test('xiaomi-token-plan-cn RPC auto-infers from the CN gateway host and keeps the tp- key off the console plane', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-mimo-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const resolvedNames = []
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ mimo: { displayName: 'MiMo', baseURL: 'https://token-plan-cn.xiaomimimo.com/v1', apiKeyEnv: 'MIMO_TP_KEY' } }),
      credentials: { resolve: async (name) => {
        resolvedNames.push(name)
        return { value: 'session-cookie-value' }
      }, describe: async () => ({ configured: true, source: 'file', writable: true }) },
    },
  })
  const requests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/tokenPlan/detail')) return { payload: XIAOMI_DETAIL_FIXTURE }
    if (request.url.endsWith('/tokenPlan/usage')) return { payload: XIAOMI_USAGE_FIXTURE }
    return { status: 404 }
  })

  assert.equal(await grantQuota(host, 'mimo'), true)
  assert.equal(await host.handler('quota', {}).then((res) => res.ok), true)
  await waitFor(() => requests.length >= 2, 'two console calls')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  // 凭据发现只试控制台 Cookie 线索——apiKeyEnv（tp- 推理密钥）绝不发往控制台平面。
  assert.deepEqual(resolvedNames, ['XIAOMI_MIMO_CONSOLE_COOKIE'])
  assert.ok(requests.every((request) => request.auth === undefined))
  assert.ok(requests.every((request) => request.cookie === 'session-cookie-value'))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'mimo')
  assert.equal(row.status, 'ok')
  assert.equal(row.kind, 'xiaomi-token-plan-cn')
  assert.equal(row.kindSource, 'auto') // baseURL 宿主唯一命中自动推断
  assert.equal(row.credentialEntryKey, 'editCookie')
  assert.equal(row.usageUrl, 'https://platform.xiaomimimo.com/console/usage')
  const byId = new Map(row.windows.map((window) => [window.id, window]))
  assert.equal(byId.get('plan').text, 'Pro 月度套餐')
  assert.equal(byId.get('total_token').percent, 12)
  assert.equal(byId.get('total_token').used, 1357400000)
  assert.equal(byId.get('compensation_total_token').percent, 5)
  // 凭据入口常驻：已配置成功的行同样带线索（密钥轮换/换账号才有地方改），只是没有错误码。
  assert.ok(Array.isArray(row.credentialHints))
  assert.deepEqual(row.credentialHints.map((hint) => [hint.name, hint.configured]), [['XIAOMI_MIMO_CONSOLE_COOKIE', true], ['MIMO_CONSOLE_COOKIE', true]])
  assert.equal(row.manualOnly, undefined)

  // 手动适配不受 baseURL 端点检查拦截（查询平面固定，中转域/空 baseURL 也能凭 Cookie 查额度）。
  const relayHost = createHost(quotaHostOverrides(dshHome, { relay: { baseURL: '' } }, 'sid=abc'))
  const adapted = await relayHost.handler('quota-config', { provider: 'relay', kind: 'xiaomi-token-plan-cn' })
  assert.equal(adapted.ok, true)
  const config = JSON.parse(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'))
  assert.equal(config.kinds.relay, 'xiaomi-token-plan-cn')
})

test('xiaomi token plan card stays fillable after the console cookie is rejected', async (t) => {
  // Cookie 失效是最典型的「需要重新填入」场景：行必须保持 unconfigured 并带线索状态，
  // 否则用户面对「Cookie 已失效」错误却找不到任何填写入口（GUI 反馈回归，v0.31.2 修复）。
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-mimo-reject-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const describedNames = []
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ mimo: { displayName: 'MiMo', baseURL: 'https://token-plan-cn.xiaomimimo.com/v1', apiKeyEnv: 'MIMO_TP_KEY' } }),
      credentials: {
        resolve: async () => ({ value: 'stale-cookie' }),
        describe: async (name) => { describedNames.push(name); return { configured: true, source: 'file' } },
      },
    },
  })
  const requests = stubHttpsRequest(t, () => ({ status: 401 }))
  assert.equal(await grantQuota(host, 'mimo'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'one console call')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'mimo')
  assert.equal(row.status, 'unconfigured') // 不是锁死的 error 态——凭据表单入口回来了
  assert.equal(row.errorCode, 'credential-rejected')
  assert.ok(Array.isArray(row.credentialHints) && row.credentialHints.length > 0)
  // describe 只试 Cookie 线索名，绝不试探 tp- 推理密钥槽位（每次快照各 describe 一轮，去重断言）。
  assert.deepEqual([...new Set(describedNames)], ['XIAOMI_MIMO_CONSOLE_COOKIE', 'MIMO_CONSOLE_COOKIE'])
})

// ─── StepFun（v0.38）：余额（/v1/accounts）+ Step Plan 订阅（控制台 BFF）────────────────

const STEPFUN_ACCOUNTS_FIXTURE = { object: 'account', type: 'prepaid', balance: 123.45, total_cash_balance: 120.0, total_voucher_balance: 3.45 }

// 旧版 Token Plan：5h/周滚动窗口，left_rate 是 0..1 剩余比例；reset_time 字符串/整数皆可。
const STEPFUN_RATE_LIMIT_LEGACY_FIXTURE = {
  status: 1,
  five_hour_usage_left_rate: 1,
  weekly_usage_left_rate: 0.8,
  five_hour_usage_reset_time: '1777528800',
  weekly_usage_reset_time: 1780000000,
}

// 新版 Credit 月池（plan_family=2）：窗口字段为 0/"0"（无窗口，不是用光）；额度在 plan_credit_rate_limit。
const STEPFUN_RATE_LIMIT_CREDIT_FIXTURE = {
  status: 1,
  plan_family: 2,
  five_hour_usage_left_rate: 0,
  weekly_usage_left_rate: 0,
  five_hour_usage_reset_time: '0',
  weekly_usage_reset_time: 0,
  plan_credit_rate_limit: {
    subscription_credit_left_rate: 0.875,
    subscription_credit_reset_time: '1790000000',
    topup_credit_left_rate: 0.99,
    credit_buckets: [
      { credit_total: 1600000000, credit_residual: 1400000000, expire_at: 1800000000, next_reset_at: 1790000000 },
      { credit_total: 400000000, credit_residual: 400000000, expire_at: 1810000000, next_reset_at: 1810000000 },
    ],
  },
}

/** 造一个带 device_id 的 JWT（index.js 的 stepfunJwtDeviceId 用 base64url payload）。 */
function jwtWithDeviceId(deviceId, extra) {
  const payload = Buffer.from(JSON.stringify({ device_id: deviceId, ...(extra ?? {}) })).toString('base64url')
  return `header.${payload}.signature`
}

test('normalizeStepfunBalance maps the official accounts payload into money text windows', () => {
  // 官方文档示例形状：金额是 float，balance 为主窗、赠金 >0 追加一行（kindKey 复用 granted-balance）。
  assert.deepEqual(normalizeStepfunBalance(STEPFUN_ACCOUNTS_FIXTURE), {
    windows: [
      { id: 'balance', text: '¥123.45', kindKey: 'balance' },
      { id: 'granted-balance', text: '¥3.45', kindKey: 'granted-balance' },
    ],
  })
  // 无赠金（voucher 0）只出一行；字符串金额照收。
  assert.deepEqual(normalizeStepfunBalance({ balance: '26', total_voucher_balance: 0 }), {
    windows: [
      { id: 'balance', text: '¥26.00', kindKey: 'balance' },
    ],
  })
  // balance 缺失/非法（含空白串——Number('') 是 0 的坑）→ 整条丢弃，不伪造 ¥0.00。
  assert.deepEqual(normalizeStepfunBalance({ balance: '' }), { windows: [] })
  assert.deepEqual(normalizeStepfunBalance(undefined), { windows: [] })
  assert.deepEqual(normalizeStepfunBalance({ balance: -5 }), { windows: [] })
  assert.deepEqual(normalizeStepfunBalance({ balance: 'abc' }), { windows: [] })
})

test('stepfunWebIdFromToken derives the Oasis-Webid from the token JWT device_id', () => {
  const access = jwtWithDeviceId('dev-access')
  const refresh = jwtWithDeviceId('dev-refresh')
  // 纯 access 半可解；`access...refresh` 对取 refresh 半优先（CodexBar 同款，浏览器 cookie 就是这种形态）。
  assert.equal(stepfunWebIdFromToken(access), 'dev-access')
  assert.equal(stepfunWebIdFromToken(`${access}...${refresh}`), 'dev-refresh')
  assert.equal(stepfunWebIdFromToken(`${jwtWithDeviceId('')}...${refresh}`), 'dev-refresh')
  // 解不出（非 JWT / 缺 device_id / 空）→ undefined。
  assert.equal(stepfunWebIdFromToken('not-a-jwt'), undefined)
  assert.equal(stepfunWebIdFromToken(jwtWithDeviceId('')), undefined)
  assert.equal(stepfunWebIdFromToken(''), undefined)
  assert.equal(stepfunWebIdFromToken(undefined), undefined)
})

test('normalizeStepFunStepPlanUsage classifies the two plan families by shape and never reads 0-window as used-up', () => {
  // 旧版 Token Plan：活窗口值存在 → 5h/周两窗，left_rate 折算已用 %；reset 字符串/整数都归一为 ISO。
  const legacy = normalizeStepFunStepPlanUsage(STEPFUN_RATE_LIMIT_LEGACY_FIXTURE)
  assert.deepEqual(legacy, [
    { id: 'five-hour', kindKey: 'five-hour', percent: 0, resetsAt: new Date(1777528800 * 1000).toISOString() },
    { id: 'weekly', kindKey: 'weekly', percent: 20, resetsAt: new Date(1780000000 * 1000).toISOString() },
  ])

  // 新版 Credit 月池：窗口字段 0/"0" 是「无窗口未配置」→ 走 plan_credit_rate_limit；
  // buckets 全有效时按 total 加权合成一窗（订阅 1600M 剩 1400M + 加油包 400M 全剩 = 剩 1800/2000 = 90% → 已用 10%）。
  const credit = normalizeStepFunStepPlanUsage(STEPFUN_RATE_LIMIT_CREDIT_FIXTURE)
  assert.deepEqual(credit, [
    { id: 'credit-pool', kindKey: 'credit-pool', percent: 10, resetsAt: new Date(1790000000 * 1000).toISOString() },
  ])

  // 新版无 buckets（或不完整）→ 回退 subscription/topup 两个剩余比例窗。
  const noBuckets = normalizeStepFunStepPlanUsage({
    status: 1,
    plan_family: 2,
    five_hour_usage_reset_time: 0,
    weekly_usage_reset_time: 0,
    plan_credit_rate_limit: { subscription_credit_left_rate: 0.5, topup_credit_left_rate: 0.9 },
  })
  assert.deepEqual(noBuckets, [
    { id: 'credit-pool', kindKey: 'credit-pool', percent: 50 },
    { id: 'topup-credit', kindKey: 'topup-credit', percent: 10 },
  ])

  // camelCase 形态照收（Connect protobuf JSON 两形态都出现过）。
  const camel = normalizeStepFunStepPlanUsage({ status: 1, planCreditRateLimit: { subscriptionCreditLeftRate: 0.75, subscriptionCreditResetTime: 1790000000 } })
  assert.deepEqual(camel, [{ id: 'credit-pool', kindKey: 'credit-pool', percent: 25, resetsAt: new Date(1790000000 * 1000).toISOString() }])

  // status 非 1 / 非对象 / 无任何窗口 → 空（fetcher 转 bad-payload / no-subscription）。
  assert.deepEqual(normalizeStepFunStepPlanUsage({ status: 2, desc: 'x' }), [])
  assert.deepEqual(normalizeStepFunStepPlanUsage({ status: 1 }), [])
  assert.deepEqual(normalizeStepFunStepPlanUsage(null), [])
  // 率缺失时旧版窗跳过（reset 有值但率全无 → 只保留存在的窗）。
  assert.deepEqual(normalizeStepFunStepPlanUsage({ status: 1, five_hour_usage_reset_time: 1, weekly_usage_reset_time: 1, weekly_usage_left_rate: 0.5 }), [
    { id: 'weekly', kindKey: 'weekly', percent: 50, resetsAt: new Date(1000).toISOString() },
  ])
})

test('fetchStepFunStepPlanUsage POSTs the Connect-JSON RPC with Oasis headers derived from the token', async (t) => {
  const token = jwtWithDeviceId('dev-123')
  const requests = stubHttpsRequest(t, () => ({ payload: STEPFUN_RATE_LIMIT_CREDIT_FIXTURE }))
  const windows = await fetchStepFunStepPlanUsage({ credential: token, signal: undefined })
  assert.equal(windows.length, 1)
  assert.equal(requests.length, 1)
  const entry = requests[0]
  // 固定端点 + POST + body {} + Oasis 全家头（token 与派生 web_id 各自落位，无 Authorization 无 Cookie）。
  assert.equal(entry.url, 'https://platform.stepfun.com/api/step.openapi.devcenter.Dashboard/QueryStepPlanRateLimit')
  assert.equal(entry.method, 'POST')
  assert.equal(entry.body, '{}')
  assert.equal(entry.headers['Oasis-Token'], token)
  assert.equal(entry.headers['Oasis-Webid'], 'dev-123')
  assert.equal(entry.headers['Oasis-appID'], '10300')
  assert.equal(entry.headers['Oasis-Platform'], 'web')
  assert.equal(entry.auth, undefined)
  assert.equal(entry.cookie, undefined)

  // 粘贴带入的「Oasis-Token:」/「Cookie:」前缀剥掉再上头。
  const prefixRequests = stubHttpsRequest(t, () => ({ payload: STEPFUN_RATE_LIMIT_LEGACY_FIXTURE }))
  await fetchStepFunStepPlanUsage({ credential: `Oasis-Token: ${jwtWithDeviceId('dev-prefix')}`, signal: undefined })
  assert.equal(prefixRequests[0].headers['Oasis-Token'], jwtWithDeviceId('dev-prefix'))
})

test('fetchStepFunStepPlanUsage normalizes credential/session/business failures stably', async (t) => {
  // 空凭据（发现链全落空后不该发生，仍防御）。
  await assert.rejects(fetchStepFunStepPlanUsage({ credential: '', signal: undefined }),
    (error) => quotaErrorCode(error) === 'credential-missing')

  // token 解不出 device_id（web_id 与 token 不匹配是唯一常见认证失败）→ credential-rejected。
  await assert.rejects(fetchStepFunStepPlanUsage({ credential: 'not-a-jwt', signal: undefined }),
    (error) => quotaErrorCode(error) === 'credential-rejected')

  // HTTP 401（登录态失效）→ credential-rejected。
  stubHttpsRequest(t, () => ({ status: 401 }))
  await assert.rejects(fetchStepFunStepPlanUsage({ credential: jwtWithDeviceId('dev-1'), signal: undefined }),
    (error) => quotaErrorCode(error) === 'credential-rejected')

  // status 非 1（业务失败）→ bad-payload 并透出 desc。
  stubHttpsRequest(t, () => ({ payload: { status: 0, desc: 'plan expired', code: 120000 } }))
  await assert.rejects(fetchStepFunStepPlanUsage({ credential: jwtWithDeviceId('dev-1'), signal: undefined }),
    (error) => quotaErrorCode(error) === 'bad-payload' && error.detail === 'plan expired')

  // status 1 但无任何窗口（未订阅 Step Plan）→ no-subscription。
  stubHttpsRequest(t, () => ({ payload: { status: 1 } }))
  await assert.rejects(fetchStepFunStepPlanUsage({ credential: jwtWithDeviceId('dev-1'), signal: undefined }),
    (error) => quotaErrorCode(error) === 'no-subscription')

  // 上游 500 维持 http-status 稳定码（后缀带具体状态码）。
  stubHttpsRequest(t, () => ({ status: 500 }))
  await assert.rejects(fetchStepFunStepPlanUsage({ credential: jwtWithDeviceId('dev-1'), signal: undefined }),
    (error) => quotaErrorCode(error) === 'http-status:500')
})

test('stepfun auto-infers balance from the API host; step-plan adapts without a baseURL and never probes the API key', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-stepfun-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const resolvedNames = []
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({
        sf: { displayName: 'StepFun', baseURL: 'https://api.stepfun.com/v1', apiKeyEnv: 'SF_API_KEY' },
        sfplan: { displayName: 'StepPlan', baseURL: 'https://api.stepfun.com/step_plan/v1', apiKeyEnv: 'SF_API_KEY' },
      }),
      credentials: {
        resolve: async (name) => {
          resolvedNames.push(name)
          // 余额 kind 用 API key；订阅 kind 用 Oasis token（带 device_id 的 JWT）。
          return name === 'SF_API_KEY' || name === 'STEPFUN_API_KEY' ? { value: 'sk-stepfun-abc' } : { value: jwtWithDeviceId('dev-rpc') }
        },
      },
    },
  })
  const requests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v1/accounts')) return { payload: STEPFUN_ACCOUNTS_FIXTURE }
    if (request.url.includes('QueryStepPlanRateLimit')) return { payload: STEPFUN_RATE_LIMIT_CREDIT_FIXTURE }
    return { status: 404 }
  })
  // 经典链余额端点走 https.get（与 https.request 桩互补）：返回同一 fixture。
  const originalGet = https.get
  const getHits = []
  t.after(() => { https.get = originalGet })
  https.get = (url, options, callback) => {
    getHits.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    request.write = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify(STEPFUN_ACCOUNTS_FIXTURE))
      response.emit('end')
    })
    return request
  }

  // 订阅行的适配先落盘（fixed 查询面：baseURL 为空也不拦）；
  // 余额行靠 baseURL 唯一命中自动推断，不写配置。
  const adapted = await host.handler('quota-config', { provider: 'sfplan', kind: 'stepfun-step-plan' })
  assert.equal(adapted.ok, true)
  assert.equal(await grantQuota(host, 'sf'), true)
  assert.equal(await grantQuota(host, 'sfplan'), true)
  assert.equal(await host.handler('quota', {}).then((res) => res.ok), true)
  await waitFor(() => requests.filter((r) => r.url.includes('QueryStepPlanRateLimit')).length >= 1, 'one rate-limit call')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  const rows = (await host.handler('quota', {})).value.providers
  const balanceRow = rows.find((entry) => entry.provider === 'sf')
  assert.equal(balanceRow.kind, 'stepfun')
  assert.equal(balanceRow.kindSource, 'auto')
  assert.equal(balanceRow.status, 'ok')
  assert.equal(balanceRow.credentialEntryKey, 'edit')
  assert.equal(balanceRow.usageUrl, 'https://platform.stepfun.com/plan-usage')
  assert.deepEqual(balanceRow.windows.map((w) => w.text), ['¥123.45', '¥3.45'])
  // 余额请求走 https.get（Bearer 同 API key），仅命中固定 com 端点一次。
  assert.deepEqual(getHits, ['https://api.stepfun.com/v1/accounts'])

  const planRow = rows.find((entry) => entry.provider === 'sfplan')
  assert.equal(planRow.kind, 'stepfun-step-plan')
  assert.equal(planRow.kindSource, 'config')
  assert.equal(planRow.status, 'ok')
  assert.equal(planRow.credentialEntryKey, 'editToken')
  assert.deepEqual(planRow.windows.map((w) => [w.id, w.percent]), [['credit-pool', 10]])
  const planRequest = requests.find((r) => r.url.includes('QueryStepPlanRateLimit'))
  assert.equal(planRequest.headers['Oasis-Webid'], 'dev-rpc')
  assert.equal(planRequest.auth, undefined)

  // 凭据发现链：余额行从 settings apiKeyEnv（SF_API_KEY）命中即止（不回退 STEPFUN_API_KEY）；
  // 订阅行只试 Oasis token 线索名（第一个命中即止）——settings 的 API key 声明绝不进控制台平面。
  assert.deepEqual(resolvedNames.filter((n) => n === 'SF_API_KEY' || n === 'STEPFUN_API_KEY'), ['SF_API_KEY'])
  assert.ok(resolvedNames.includes('STEPFUN_TOKEN'))
  assert.ok(!resolvedNames.includes('STEPFUN_OASIS_TOKEN'))
  assert.deepEqual(quotaCredentialHintNames('stepfun-step-plan', { apiKeyEnv: 'SF_API_KEY' }), ['STEPFUN_TOKEN', 'STEPFUN_OASIS_TOKEN'])
})

test('command-goat adapts from the api host and renders credits, plan and usage windows from the fixed account plane', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-commandcode-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const resolvedNames = []
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({
        'command-goat': { displayName: 'command-goat', baseURL: 'https://api.commandcode.ai/provider/v1', apiKeyEnv: 'COMMAND_GOAT_API_KEY' },
      }),
      credentials: { resolve: async (name) => { resolvedNames.push(name); return { value: 'user_live_key' } } },
    },
  })
  const requests = stubHttpsRequest(t, (request) => {
    const path = request.url.split('?')[0]
    if (path.endsWith('/alpha/whoami')) return { payload: { success: true, user: { userName: 'woodyair' }, org: null } }
    if (path.endsWith('/alpha/billing/credits')) {
      return { payload: { credits: { monthlyCredits: 69.836433772, purchasedCredits: 0, freeCredits: 0 },
        windowLimits: { limited: true, fiveHour: { used: 7, cap: 14, resetAt: 1789645175513 }, weekly: { used: 3.5, cap: 35, resetAt: 1790231975513 } } } }
    }
    if (path.endsWith('/alpha/billing/subscriptions')) {
      return { payload: { success: true, data: { planId: 'individual-goat', status: 'active', currentPeriodStart: '2026-09-17T06:28:04.000Z', currentPeriodEnd: '2026-10-17T06:28:04.000Z' } } }
    }
    if (path.endsWith('/alpha/usage/summary')) return { payload: { totalCount: 11, totalCost: 0.12465959800000001, totalTokens: 2219164 } }
    return { status: 404 }
  })

  assert.equal(await grantQuota(host, 'command-goat'), true)
  assert.equal(await host.handler('quota', {}).then((res) => res.ok), true)
  await waitFor(() => requests.length >= 4, 'four fixed account-plane calls')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'command-goat')
  assert.equal(row.kind, 'command-goat')
  assert.equal(row.kindSource, 'auto')
  assert.equal(row.status, 'ok')
  assert.equal(row.credentialEntryKey, 'edit')
  assert.equal(row.usageUrl, 'https://commandcode.ai/settings/usage')
  assert.deepEqual(row.windows.map((window) => [window.id, window.percent ?? window.text]), [
    ['balance', '$69.84'],
    ['period-spend', '$0.12'],
    ['plan', 'individual goat'],
    ['five-hour', 50],
    ['weekly', 10],
  ])
  assert.equal(row.windows.find((window) => window.id === 'five-hour').limit, 14)
  // 量纲随窗口下发：客户端据此渲染 `$` 而不是 token 缩写。
  assert.equal(row.windows.find((window) => window.id === 'five-hour').unit, 'usd')
  // 四点全在固定账号面，全部带同 key 的 Bearer；查询串锚在订阅周期起点。
  assert.deepEqual(requests.map((request) => request.url.replace('https://api.commandcode.ai', '')), [
    '/alpha/whoami',
    '/alpha/billing/credits',
    '/alpha/billing/subscriptions',
    `/alpha/usage/summary?since=${encodeURIComponent('2026-09-17T06:28:04.000Z')}`,
  ])
  for (const request of requests) assert.equal(request.auth, 'Bearer user_live_key')
  // 凭据线索：settings apiKeyEnv 命中即止，绝不改试其它同名槽位。
  assert.deepEqual(resolvedNames, ['COMMAND_GOAT_API_KEY'])

  // 组织号（org.id 有值）→ 四端点都带 orgId，认证面之外不再重复探测。
  const orgHost = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({
        'command-goat': { displayName: 'command-goat', baseURL: '', apiKeyEnv: 'COMMAND_GOAT_API_KEY' },
      }),
      credentials: { resolve: async () => ({ value: 'user_org_key' }) },
    },
  })
  const orgRequests = stubHttpsRequest(t, (request) => {
    const path = request.url.split('?')[0]
    if (path.endsWith('/alpha/whoami')) return { payload: { success: true, org: { id: 'org-42', login: 'acme' } } }
    if (path.endsWith('/alpha/billing/credits')) return { payload: { credits: { monthlyCredits: 1 } } }
    if (path.endsWith('/alpha/billing/subscriptions')) return { payload: { success: true, data: { planId: 'teams-pro' } } }
    if (path.endsWith('/alpha/usage/summary')) return { payload: { totalCost: 4 } }
    return { status: 404 }
  })
  assert.equal(await grantQuota(orgHost, 'command-goat'), true)
  await orgHost.handler('quota', {})
  await waitFor(() => orgRequests.length >= 4, 'four org-scoped calls')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const orgRow = (await orgHost.handler('quota', {})).value.providers.find((entry) => entry.provider === 'command-goat')
  assert.equal(orgRow.kind, 'command-goat', 'empty baseURL claims the route id')
  assert.deepEqual(orgRow.windows.map((window) => window.id), ['balance', 'period-spend', 'plan'])
  assert.deepEqual(orgRequests.filter((request) => request.url.includes('orgId=org-42')).length, 3)
})

test('command-goat normalizer is re-exported from the host half for direct consumers', () => {
  // index.js 的公开导出是既有 kind 的一致契约（stepfun 同款）：宿主测试直接断言，
  // 防止「Adapter 里改了归一化、index 侧包装漏接线」这类只在发布后暴露的静默漂移。
  assert.deepEqual(normalizeCommandCodeQuota({
    credits: { credits: { monthlyCredits: 10, purchasedCredits: 0, freeCredits: 0 }, windowLimits: { fiveHour: { used: 5, cap: 10 } } },
  }).windows, [
    { id: 'balance', kindKey: 'balance', text: '$10.00' },
    { id: 'five-hour', kindKey: 'five-hour', percent: 50, used: 5, limit: 10, unit: 'usd' },
  ])
})

test('command-goat reports a rejected key as a credential failure and keeps the credential form available', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-commandcode-401-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({
        'command-goat': { displayName: 'command-goat', baseURL: 'https://api.commandcode.ai/provider/v1', apiKeyEnv: 'COMMAND_GOAT_API_KEY' },
      }),
      credentials: {
        resolve: async () => ({ value: 'user_wrong' }),
        describe: async (name) => ({ name, configured: name === 'COMMAND_GOAT_API_KEY', writable: true }),
      },
    },
  })
  const requests = stubHttpsRequest(t, () => ({
    status: 401,
    payload: { success: false, error: { code: 'UNAUTHORIZED', status: 401, message: "Invalid 'Authorization' header or token." } },
  }))

  assert.equal(await grantQuota(host, 'command-goat'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'one whoami attempt')
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'command-goat')
  // 错 key 归凭据类：行回 unconfigured（卡片保留填写入口），上游原话与线索状态一并下发。
  assert.equal(row.status, 'unconfigured')
  assert.equal(row.errorCode, 'credential-rejected')
  assert.match(row.errorDetail, /Invalid 'Authorization' header or token/)
  assert.deepEqual(row.credentialHints.map((hint) => hint.name), ['COMMAND_GOAT_API_KEY', 'COMMAND_CODE_API_KEY', 'COMMANDCODE_API_KEY'])
  // 认证面已经判定凭据无效：不拿同一把错 key 继续打另外三个端点。
  assert.equal(requests.length, 1)
})

test('quota credential hints, dedicated writes and previewed clearing round-trip through the credentials store', async (t) => {
  // 线索名清单：经典 kind = apiKeyEnv 在前、keyHints 殿后去重；管理面 kind 不含代理 key。
  assert.deepEqual(quotaCredentialHintNames('opencode-go', { apiKeyEnv: 'OPENCODE_GO_API_KEY' }), ['OPENCODE_GO_API_KEY', 'OPENCODE_API_KEY'])
  assert.deepEqual(quotaCredentialHintNames('cliproxy', { apiKeyEnv: 'CPA_API_KEY' }), ['CPA_MANAGEMENT_KEY', 'CLIPROXY_MANAGEMENT_KEY'])

  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cred-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' }, resetCards: [], allowedHosts: {} }))
  const credCalls = []
  const credentials = {
    resolve: async () => undefined,
    describe: async (name) => (name === 'OPENCODE_API_KEY' ? { configured: true, source: 'env', writable: false } : { configured: false }),
    set: async (name, value) => { credCalls.push(['set', name, value]) },
    unset: async (name) => { credCalls.push(['unset', name]) },
  }
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ 'opencode-go': { baseURL: 'https://opencode.ai/zen/go/v1' } }),
      credentials,
    },
  })
  const upstream = stubHttpsRequest(t, () => ({ status: 500 }))
  const snapshot = await host.handler('quota', {})
  const row = snapshot.value.providers.find((entry) => entry.provider === 'opencode-go')
  // 未授权：只展示已配置线索和授权入口，不查询上游。
  assert.equal(row.status, 'authorization-required')
  assert.equal(row.grant.state, 'required')
  assert.equal(row.grant.ref, 'OPENCODE_API_KEY')
  assert.equal(row.refreshing, false)
  assert.equal(upstream.length, 0)
  // 快照只带配置状态/来源/可写位，绝不带值。
  assert.deepEqual(row.credentialHints, [
    { name: 'OPENCODE_GO_API_KEY', configured: false },
    { name: 'OPENCODE_API_KEY', configured: true, source: 'env', writable: false },
  ])

  // 写入守卫：白名单外名字、空值、未知 provider 分别拒绝；合法值裁剪后落库。
  assert.equal((await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'EVIL_NAME', value: 'x' })).error, 'unknown-hint')
  assert.equal((await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: '   ' })).error, 'invalid-value')
  for (const value of ['a\rb', 'a\nb', 'a\0b']) assert.equal((await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value })).error, 'invalid-value')
  assert.equal((await host.handler('quota-credential-set', { provider: 'nope', name: 'X', value: 'x' })).error, 'unknown-provider')
  const saved = await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: '  sk-live-1  ' })
  assert.equal(saved.ok, true)
  assert.match(saved.value.ref, /^DSH_QUOTA_opencode_go_/)
  assert.equal(saved.value.shared, false)
  assert.deepEqual(credCalls, [['set', saved.value.ref, 'sk-live-1']])
  assert.equal((await host.handler('quota-credential-unset', { provider: 'opencode-go', name: saved.value.ref })).error, 'confirm-required')
  const cleared = await unsetQuotaCredential(host, 'opencode-go', saved.value.ref)
  assert.equal(cleared.ok, true)
  assert.deepEqual(credCalls[1], ['unset', saved.value.ref])

  // set 抛错（如进程环境层遮蔽该名字）→ 稳定错误码，绝不回传可能夹带秘密的 error.message。
  credentials.set = async () => { throw new Error('ref is shadowed by a read-only source') }
  const failed = await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: 'x' })
  assert.equal(failed.error, 'credential-write-failed')
  assert.equal(failed.detail, undefined)
  assert.equal(JSON.stringify(failed).includes('shadowed'), false)

  // 凭据服务缺席（或只有 resolve 没有 describe/set）：快照行省略 credentialHints，写入报不可用。
  const bare = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, null))
  await bare.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const bareRow = (await bare.handler('quota', {})).value.providers.find((entry) => entry.provider === 'opencode-go')
  assert.equal(bareRow.credentialHints, undefined)
  assert.equal((await bare.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: 'x' })).error, 'credentials-unavailable')
})

// ─── 子代理路由（v0.27）────────────────────────────────────────────────

test('quota host authorizes before resolving, revokes cache immediately, and confirms shared writes/deletes', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-auth-host-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' } }))
  const values = new Map([['OPENCODE_GO_API_KEY', 'shared-key']])
  const resolveCalls = [], setCalls = [], unsetCalls = []
  const credentials = {
    resolve: async name => { resolveCalls.push(name); return values.has(name) ? { value: values.get(name) } : undefined },
    describe: async name => ({ configured: values.has(name), writable: true }),
    set: async (name, value) => { setCalls.push([name, value]); values.set(name, value) },
    unset: async name => { unsetCalls.push(name); values.delete(name) },
  }
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ 'opencode-go': { baseURL: 'https://opencode.ai/zen/go/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY' } }),
      credentials,
    },
  })
  const requests = stubQuotaUpstream(t, { status: 200, payload: OPENCODE_FIXTURE })
  const first = await host.handler('quota', {})
  const required = first.value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(required.grant.state, 'required')
  assert.equal(required.status, 'authorization-required')
  assert.equal(requests.length, 0, 'no network before authorization')
  assert.equal(resolveCalls.length, 0, 'no plaintext credential before authorization')
  assert.equal((await host.handler('quota-refresh', { provider: 'opencode-go' })).error, 'grant-required')
  assert.equal(requests.length, 0)
  assert.equal(resolveCalls.length, 0)
  assert.equal(await grantQuota(host, 'opencode-go'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'authorized upstream query')
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests[0].auth, 'Bearer shared-key')
  assert.deepEqual(resolveCalls, ['OPENCODE_GO_API_KEY'])
  const warm = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(warm.status, 'ok')
  assert.equal(warm.grant.state, 'granted')
  assert.equal(warm.windows.length, 3)
  assert.deepEqual(await host.handler('quota-grant-revoke', { provider: 'opencode-go' }), { ok: true })
  const revoked = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(revoked.status, 'authorization-required')
  assert.equal(revoked.windows, undefined, 'revocation clears cached windows')
  await settleQuotaHostWork()
  assert.equal(requests.length, 1, 'revoked provider stops querying')
  assert.equal(resolveCalls.length, 1)
  const preview = await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: 'rotated', shared: true, preview: true })
  assert.equal(preview.ok, true)
  assert.equal(preview.value.requiresConfirm, true)
  assert.equal(preview.value.ref, 'OPENCODE_GO_API_KEY')
  assert.ok(preview.value.users.some(user => user.kind === 'model'))
  assert.equal(setCalls.length, 0)
  assert.equal((await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: 'rotated', shared: true })).error, 'confirm-required')
  assert.equal((await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: 'other', shared: true, confirm: true, planId: preview.value.planId })).error, 'plan-changed')
  assert.equal((await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: 'rotated', shared: true, confirm: true, planId: preview.value.planId })).ok, true)
  assert.deepEqual(setCalls, [['OPENCODE_GO_API_KEY', 'rotated']])
  const afterSet = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(afterSet.grant.state, 'required', 'new shared value has no inherited authorization')
  const deletePreview = await host.handler('quota-credential-unset', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', preview: true })
  assert.equal(deletePreview.value.requiresConfirm, true)
  assert.equal(deletePreview.value.ref, 'OPENCODE_GO_API_KEY')
  assert.ok(deletePreview.value.users.some(user => user.kind === 'model'))
  assert.equal((await host.handler('quota-credential-unset', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY' })).error, 'confirm-required')
  assert.equal((await host.handler('quota-credential-unset', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', confirm: true, planId: deletePreview.value.planId })).ok, true)
  assert.deepEqual(unsetCalls, ['OPENCODE_GO_API_KEY'])
  const gone = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(gone.grant.state, 'missing')
  assert.equal(gone.status, 'unconfigured')
})

test('quota config kind/target changes revoke grants and returning to the old kind does not revive them', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-target-change-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' } }))
  const values = new Map([['OPENCODE_GO_API_KEY', 'shared-key']])
  const credentials = {
    resolve: async name => values.has(name) ? { value: values.get(name) } : undefined,
    describe: async name => ({ configured: values.has(name), writable: true }),
    set: async () => {}, unset: async () => {},
  }
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ 'opencode-go': { baseURL: 'https://opencode.ai/zen/go/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY' } }),
      credentials,
    },
  })
  const requests = stubQuotaUpstream(t, { status: 200, payload: OPENCODE_FIXTURE })
  assert.equal(await grantQuota(host, 'opencode-go'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'authorized request')
  await settleQuotaHostWork()
  assert.equal((await host.handler('quota-config', { provider: 'opencode-go', kind: 'kimi' })).ok, true)
  assert.equal((await host.handler('quota', { providers: [] })).value.providers.find(row => row.provider === 'opencode-go').grant.state, 'required')
  assert.equal((await host.handler('quota-config', { provider: 'opencode-go', kind: 'opencode-go' })).ok, true)
  const back = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(back.grant.state, 'required', 'old target/kind grant must not revive')
  assert.equal(back.windows, undefined)
  await settleQuotaHostWork()
  assert.equal(requests.length, 1)
})
