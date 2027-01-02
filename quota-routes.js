// 远端额度（quota）深模块：收口配置读写与归一化、重置卡时区判定、渠道适配转发、
// 凭据线索探测、受控出网请求与节流状态机及 RPC 路由；对外暴露内核函数与精简路由工厂。

import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import https from 'node:https'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { writeJsonAtomic } from './host-fs.js'
import { QUOTA_CREDENTIAL_REF_RE } from './quota-credentials.js'
import {
  buildCliproxyAccountPlan as buildCliproxyAccountPlanAdapter,
  cliproxyFetchGuard as cliproxyFetchGuardAdapter,
  cliproxyPinHostFromBaseURL as cliproxyPinHostFromBaseURLAdapter,
  cliproxyProjectFor as cliproxyProjectForAdapter,
  createQuotaAdapterCatalog,
  fetchCliproxyUsage as fetchCliproxyAdapterUsage,
  fetchCommandCodeQuota as fetchCommandCodeQuotaAdapter,
  fetchStepFunStepPlanUsage as fetchStepFunStepPlanAdapterUsage,
  fetchXiaomiTokenPlanUsage as fetchXiaomiTokenPlanAdapterUsage,
  normalizeAntigravityModels as normalizeAntigravityModelsAdapter,
  normalizeAntigravityQuotaSummary as normalizeAntigravityQuotaSummaryAdapter,
  normalizeCodexRateLimit as normalizeCodexRateLimitAdapter,
  normalizeCommandCodeQuota as normalizeCommandCodeQuotaAdapter,
  normalizeDeepseekBalance as normalizeDeepseekBalanceAdapter,
  normalizeGeminiBuckets as normalizeGeminiBucketsAdapter,
  normalizeKimiBalance as normalizeKimiBalanceAdapter,
  normalizeOpencodeUsage as normalizeOpencodeUsageAdapter,
  normalizeOpenRouterCredits as normalizeOpenRouterCreditsAdapter,
  normalizeSiliconFlowInfo as normalizeSiliconFlowInfoAdapter,
  normalizeStepfunBalance as normalizeStepfunBalanceAdapter,
  normalizeStepFunStepPlanUsage as normalizeStepFunStepPlanUsageAdapter,
  normalizeXiaomiTokenPlanUsage as normalizeXiaomiTokenPlanUsageAdapter,
  normalizeZaiCodingUsage as normalizeZaiCodingUsageAdapter,
  MAX_QUOTA_REALM_CAPS,
  prepareQuotaAdapterConfig,
  sanitizeRealmCaps,
  quotaAdapterEndpoints,
  quotaAdapterRealmCaps,
  quotaAdapterUsageUrl,
  quotaGrantTarget,
  quotaErrorCode as quotaAdapterErrorCode,
  quotaErrorDetailFromText as quotaErrorDetailFromTextAdapter,
  recognizeQuotaAdapter,
  safeCliproxyOrigin as safeCliproxyOriginAdapter,
  sanitizeQuotaErrorDetail as sanitizeQuotaErrorDetailAdapter,
  stepfunWebIdFromToken as stepfunWebIdFromTokenAdapter,
  unwrapCliproxyApiCallEnvelope as unwrapCliproxyApiCallEnvelopeAdapter,
  unwrapXiaomiConsoleEnvelope as unwrapXiaomiConsoleEnvelopeAdapter,
} from './quota-adapters.js'

const require = createRequire(import.meta.url)
let pluginVersion = 'unknown'
try { pluginVersion = require('./package.json').version } catch (_) {}
const name = 'dsh-service'

// 远端额度（v0.18）：Adapter seam——每个具体渠道只通过统一 interface 被调用：
// {kind, recognize, credentialPolicy, fetchUsage, normalize}；新增渠道只扩充 quota-adapters.js，
// index.js 负责节流、生命周期、RPC 装配，不识别方言形状。
const QUOTA_CONFIG_VERSION = 1
const QUOTA_CONFIG_FILE = 'dsh-service-quota.json'
const QUOTA_ADAPTERS = createQuotaAdapterCatalog()
const QUOTA_ADAPTER_BY_KIND = new Map(QUOTA_ADAPTERS.map((adapter) => [adapter.kind, adapter]))
const QUOTA_KINDS = [...QUOTA_ADAPTER_BY_KIND.keys()]
const QUOTA_UPSTREAM_TIMEOUT_MS = 15000
const QUOTA_PROVIDER_DEADLINE_MS = 50 * 1000
const QUOTA_SUCCESS_TTL_MS = 60000
const QUOTA_MIN_INTERVAL_MS = 15000
const QUOTA_MANUAL_COOLDOWN_MS = 5000
const QUOTA_BACKOFF_BASE_MS = 30000
const QUOTA_BACKOFF_MAX_MS = 15 * 60 * 1000
// 确定性失败矩阵：自动重试不会改变结果，只会白打上游（CPA 还会累计 fail2ban 失败次数、把 IP 打进 30 分钟封禁）。
// 命中即把该 provider 转入「手动模式」——此后只认手动重试这一条路，直到一次成功落定或用户改配置/凭据。
// 表外（network / network-transient / timeout / 5xx / upstream-error / cancelled）是可能自愈的瞬时失败，
// 保留指数退避自动重试。与 QUOTA_UNUSABLE_ERROR_RE 无关：这里只决定「还要不要自动打上游」。
const QUOTA_MANUAL_ONLY_ERROR_RE = /^(credential-missing|credential-rejected|credentials-unavailable|no-base-url|no-subscription|host-not-pinned|mgmt-disabled|mgmt-banned|transport-unavailable|bad-payload|http-status:4\d\d|upstream-status:4\d\d)/i
const QUOTA_CONFIG_STAT_TTL_MS = 5000
const QUOTA_MAX_CONCURRENCY = 4
const MAX_QUOTA_RESPONSE_BYTES = 1024 * 1024
const MAX_QUOTA_CONFIG_BYTES = 256 * 1024
const MAX_QUOTA_PROVIDERS = 256
const MAX_QUOTA_PROVIDER_NAME = 128
const MAX_QUOTA_RESET_CARDS = 500
const MAX_QUOTA_RESET_CARDS_PER_PROVIDER = 10
// 账号级重置卡（v1.9.1）：CLIProxyAPI 一行多账号，重置卡可按「provider + account」细分。
// account 是账号标识（邮箱/名称），沿用与卡片名同级的截断与计数约束。
const MAX_QUOTA_RESET_CARD_ACCOUNT = 128

// ── 远端额度（v0.18）：kind 映射存取、方言解析、节流状态机 ─────────────

function createEmptyQuotaConfig() {
  return { version: QUOTA_CONFIG_VERSION, kinds: {}, resetCards: [], allowedHosts: {}, realmCaps: {}, paused: {}, credentialRefs: {} }
}

// 额度专用凭据引用表：只存引用名（永不存值）。每个 provider 至多一个，非法/未知值丢弃。
function normalizeQuotaCredentialRefs(raw) {
  const out = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
  let count = 0
  for (const [provider, ref] of Object.entries(raw)) {
    if (count >= MAX_QUOTA_PROVIDERS) break
    if (typeof provider !== 'string' || provider.length === 0 || provider.length > MAX_QUOTA_PROVIDER_NAME) continue
    if (typeof ref !== 'string' || !QUOTA_CREDENTIAL_REF_RE.test(ref)) continue
    out[provider] = ref
    count += 1
  }
  return out
}

/** 钉住表主机名归一：小写、去尾点；拒绝 IP 字面量与非法形状。合法返回归一值，否则 undefined。 */
function normalizeQuotaHostname(value) {
  if (typeof value !== 'string') return undefined
  const host = value.trim().toLowerCase().replace(/\.$/, '')
  if (host.length === 0 || host.length > 253) return undefined
  if (host.includes(':')) return undefined
  // IP 字面量的全部数值编码一并拒收：getaddrinfo 对十六进制（0x7f000001 / 0x7f.0.0.1）、纯整数
  // （2130706433）、八进制（0177.0.0.1）标签都会解析成 IP——「每个标签都是纯数字或 0x 十六进制」
  // 即按 IP 对待；数字标签混在真域名里（如 127.0.0.1.nip.io）不受影响。
  if (host.split('.').every((label) => /^(0x[0-9a-f]+|\d+)$/.test(label))) return undefined
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(host)) return undefined
  return host
}

// allowedHosts 解析：provider 键沿用 kinds 白名单形状，每家至多 4 条去重主机名；非法条目整键丢弃。
function normalizeQuotaAllowedHosts(raw) {
  if (typeof raw !== 'object' || raw === null) return {}
  const out = {}
  let count = 0
  for (const [provider, hosts] of Object.entries(raw)) {
    if (count >= MAX_QUOTA_PROVIDERS) break
    if (typeof provider !== 'string' || provider.length === 0 || provider.length > MAX_QUOTA_PROVIDER_NAME) continue
    if (!Array.isArray(hosts)) continue
    const normalized = []
    for (const candidate of hosts) {
      if (normalized.length >= 4) break
      const host = normalizeQuotaHostname(candidate)
      if (host !== undefined && !normalized.includes(host)) normalized.push(host)
    }
    if (normalized.length > 0) {
      out[provider] = normalized
      count += 1
    }
  }
  return out
}

// realmCaps 解析：油表分母的 provider 级覆盖（`{provider: {realm: tokens}}`）。
// 区的键只允许 `[a-z0-9_-]{1,32}`（它是上游区域码，不是文案）；值必须是正整数 tokens，
// 每分钟上限 1e12 防手滑多打个零。非法条目整键丢弃——坏配置只能让油表回落默认/文字行，
// 绝不能让 fetch 抛错把整行打成错误态。
function normalizeQuotaRealmCaps(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out = {}
  let providerCount = 0
  for (const [provider, caps] of Object.entries(raw)) {
    if (providerCount >= MAX_QUOTA_PROVIDERS) break
    if (typeof provider !== 'string' || provider.length === 0 || provider.length > MAX_QUOTA_PROVIDER_NAME) continue
    // 单 provider 的条目归一只维护在 quota-adapters（RPC 写路径共用同一份校验）。
    const normalized = sanitizeRealmCaps(caps, MAX_QUOTA_REALM_CAPS)
    if (Object.keys(normalized).length === 0) continue
    out[provider] = normalized
    providerCount += 1
  }
  return out
}

// 暂停状态解析：provider 级「暂停额度查询」开关，独立于 kinds / allowedHosts / resetCards 存续，
// 缺省 = 启用。只接受显式 true（非法值等同启用，绝不误暂停）；provider 键沿用其它区块的限长白名单。
function normalizeQuotaPaused(raw) {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out = {}
  let count = 0
  for (const [provider, value] of Object.entries(raw)) {
    if (count >= MAX_QUOTA_PROVIDERS) break
    if (typeof provider !== 'string' || provider.length === 0 || provider.length > MAX_QUOTA_PROVIDER_NAME) continue
    if (value !== true) continue
    out[provider] = true
    count += 1
  }
  return out
}

// 重置卡到期串的两种「无时区」写法：纯日期与 datetime-local（面板录入格式）。
// 两者都不带偏移，intl 语义是「用户墙上时间的这个点」，因此必须有客户端时区才能换算成绝对时刻。
const RESET_CARD_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const RESET_CARD_NAIVE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/

/** 客户端时区偏移（分钟，JS getTimezoneOffset 语义）→ 合法范围整数；非法一律视为「未知」（undefined）。 */
function quotaTimezoneOffset(value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || Math.abs(value) > 840) return undefined
  return value
}

function quotaTimeZone(value) {
  if (typeof value !== 'string' || value.length > 100) return undefined
  try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone } catch (_) { return undefined }
}

// 用目标日期的 IANA 时区规则解释存量墙上时间；不存在的 DST 跳跃时刻保留待人工修正。
function resetCardWallTimeMs(raw, timeZone) {
  const wallText = raw.length === 10 ? `${raw}T23:59:59.999` : raw
  const wall = Date.parse(`${wallText}Z`)
  if (!Number.isFinite(wall)) return null
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })
  const wallAt = (at) => {
    const p = Object.fromEntries(formatter.formatToParts(new Date(at)).map(({ type, value }) => [type, value]))
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`) + ((at % 1000) + 1000) % 1000
  }
  const candidates = []
  // 在目标墙上时刻两侧采样候选偏移，覆盖 DST 两档；反向映射相等才接受，避免跳跃日静默纠正。
  for (const delta of [-36, 0, 36]) {
    const sample = wall + delta * 3600000
    const candidate = wall - (wallAt(sample) - sample)
    if (wallAt(candidate) === wall) candidates.push(candidate)
  }
  return candidates.length === 0 ? null : Math.min(...candidates)
}

/**
 * 重置卡到期时刻（毫秒）：
 *   - 带偏移/时区的绝对串（`2026-09-30T08:00:00Z`、`+08:00`）→ Date.parse 的真实时刻，与时区无关；
 *   - 只到日的串（`2026-09-30`）→ **该自然日在客户端时区里的 23:59:59.999**。裸日期被 Date.parse
 *     当作当日零点 UTC，会让「9-30 到期」的卡在 9-30 零点刚过就判过期，与「当天还有效」的直觉相反。
 *   - datetime-local 串（`2026-09-30T08:00`）→ 该墙上时间在**客户端时区**里的绝对时刻。
 *     此前按宿主时区（容器 UTC）解释，与浏览器渲染各算一套：UTC+8 用户在界面上看到「已过期」，
 *     宿主却仍判未过期——既不自动移除，还继续当临期卡提示。
 *   - 优先使用客户端 IANA 时区的目标日期规则；仅旧客户端缺时区名时兼容合法固定偏移。
 *   - 无时区形态且没有合法时区信息 → null（宁可留着也不按宿主时区删卡/标过期）。
 *   - 缺失/无法解析 → null（永不过期，只手动移除）。
 */
function resetCardExpiryMs(expiresAt, timezoneOffsetMinutes, timeZone) {
  if (typeof expiresAt !== 'string') return null
  const raw = expiresAt.trim()
  if (raw === '') return null
  if (RESET_CARD_DATE_RE.test(raw) || RESET_CARD_NAIVE_RE.test(raw)) {
    // 显式提供的时区非法时不得降级成可能错误的偏移，更不能触发删除。
    if (timeZone !== undefined) {
      const zone = quotaTimeZone(timeZone)
      return zone === undefined ? null : resetCardWallTimeMs(raw, zone)
    }
    const offset = quotaTimezoneOffset(timezoneOffsetMinutes)
    if (offset === undefined) return null
    // 把「墙上时间」按 offset 平移成 UTC：getTimezoneOffset 是「本地→UTC 需要加的分钟数」，
    // 故 UTC = 墙上时间 + offset（UTC+8 → -480 → 减 8 小时）。
    const wall = Date.parse(raw.length === 10 ? `${raw}T00:00:00.000Z` : `${raw}Z`)
    if (!Number.isFinite(wall)) return null
    const endOfDay = raw.length === 10 ? 24 * 60 * 60 * 1000 - 1 : 0
    return wall + endOfDay + offset * 60 * 1000
  }
  // 非标准无偏移串不得落回宿主本地 Date.parse（例如空格代替 T）。
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/i.test(raw)) return null
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : null
}

/** 已过期（到期时刻严格早于 now）的重置卡：宿主读配置时自动剔除。 */
function isResetCardExpired(card, now = Date.now(), timezoneOffsetMinutes, timeZone) {
  const at = resetCardExpiryMs(card?.expiresAt, timezoneOffsetMinutes, timeZone)
  return at !== null && at < now
}

/**
 * 自动移除已过期的重置卡。读路径（refreshQuotaConfigCache）在加载后调用：
 * 有剔除才落盘，避免每次读都写文件。返回值同时告诉调用方「是否发生过变更」。
 * 无时区形态的卡必须带上客户端偏移才参与判定，否则会按宿主时区误删。
 */
function pruneExpiredResetCards(config, now = Date.now(), timezoneOffsetMinutes, timeZone) {
  if (!Array.isArray(config?.resetCards) || config.resetCards.length === 0) return false
  const kept = config.resetCards.filter((card) => !isResetCardExpired(card, now, timezoneOffsetMinutes, timeZone))
  if (kept.length === config.resetCards.length) return false
  config.resetCards = kept
  return true
}

/**
 * 把无时区的 datetime-local 到期串固化成绝对时刻（ISO，带 Z）：一次迁移，之后任何时区都读得一致。
 * 纯日期串刻意保持原样——「9-30 到期」是本地日期承诺，改成绝对时刻会在界面上多出一个时间点，
 * 且它每次判定都用客户端时区的目标日期规则算当日末尾，无需固化。
 * 拿不到时区信息时原样返回，无法解析时同样原样返回（保留人工可核查的原文）。
 */
function canonicalResetCardExpiresAt(expiresAt, timezoneOffsetMinutes, timeZone) {
  if (typeof expiresAt !== 'string') return expiresAt
  const raw = expiresAt.trim()
  if (!RESET_CARD_NAIVE_RE.test(raw)) return expiresAt
  const at = resetCardExpiryMs(raw, timezoneOffsetMinutes, timeZone)
  return at === null ? expiresAt : new Date(at).toISOString()
}

/** 把配置里所有无时区 datetime 卡固化为绝对时刻。有改写才返回 true（调用方据此落盘）。 */
function normalizeResetCardInstants(config, timezoneOffsetMinutes, timeZone) {
  if (!Array.isArray(config?.resetCards)) return false
  let changed = false
  for (const card of config.resetCards) {
    if (card === null || typeof card !== 'object') continue
    const next = canonicalResetCardExpiresAt(card.expiresAt, timezoneOffsetMinutes, timeZone)
    if (next !== card.expiresAt) {
      card.expiresAt = next
      changed = true
    }
  }
  return changed
}

// 重置卡条目（v0.19 手填过渡方案：官方无 API Key 可查的端点）：provider 必填，label/expiresAt 可选；
// id 缺失时按原始位置合成稳定 id（老数据兼容），写入口生成的 id 原样保留。
// v1.9.1 起另可带 account（CLIProxyAPI 多账号细分），缺省 = 整 provider 共享的卡，老数据零迁移。
function normalizeResetCards(raw) {
  if (!Array.isArray(raw)) return []
  const cards = []
  const perProvider = new Map()
  for (let index = 0; index < raw.length && cards.length < MAX_QUOTA_RESET_CARDS; index += 1) {
    const card = raw[index]
    if (card === null || typeof card !== 'object') continue
    const provider = typeof card.provider === 'string' && card.provider.trim() !== '' ? card.provider.trim().slice(0, MAX_QUOTA_PROVIDER_NAME) : ''
    if (provider === '') continue
    const providerCount = perProvider.get(provider) ?? 0
    if (providerCount >= MAX_QUOTA_RESET_CARDS_PER_PROVIDER) continue
    const normalized = { id: typeof card.id === 'string' && card.id.trim() !== '' ? card.id.trim().slice(0, 64) : `legacy-${index}`, provider }
    if (typeof card.account === 'string' && card.account.trim() !== '') normalized.account = card.account.trim().slice(0, MAX_QUOTA_RESET_CARD_ACCOUNT)
    if (typeof card.label === 'string' && card.label.trim() !== '') normalized.label = card.label.trim().slice(0, 40)
    if (typeof card.expiresAt === 'string' && card.expiresAt.trim() !== '') normalized.expiresAt = card.expiresAt.trim().slice(0, 32)
    cards.push(normalized)
    perProvider.set(provider, providerCount + 1)
  }
  return cards
}

/** 解析磁盘上的 kind 映射：损坏/版本不符回退空映射，未知 kind 条目丢弃（白名单外不认）。 */
function parseQuotaConfigText(text) {
  const fallback = createEmptyQuotaConfig()
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (_) {
    return fallback
  }
  if (parsed?.version !== QUOTA_CONFIG_VERSION || typeof parsed.kinds !== 'object' || parsed.kinds === null) return fallback
  const kinds = {}
  let kindCount = 0
  for (const [provider, kind] of Object.entries(parsed.kinds)) {
    if (kindCount >= MAX_QUOTA_PROVIDERS) break
    // null = 显式停用（即使 baseURL 可自动推断也不外呼），必须保留。
    if (typeof provider === 'string' && provider.length > 0 && provider.length <= MAX_QUOTA_PROVIDER_NAME && (kind === null || QUOTA_KINDS.includes(kind))) {
      kinds[provider] = kind
      kindCount += 1
    }
  }
  return { version: QUOTA_CONFIG_VERSION, kinds, resetCards: normalizeResetCards(parsed.resetCards), allowedHosts: normalizeQuotaAllowedHosts(parsed.allowedHosts), realmCaps: normalizeQuotaRealmCaps(parsed.realmCaps), paused: normalizeQuotaPaused(parsed.paused), credentialRefs: normalizeQuotaCredentialRefs(parsed.credentialRefs) }
}

async function loadQuotaConfig(dshHome) {
  try {
    const target = join(dshHome, QUOTA_CONFIG_FILE)
    const info = await stat(target)
    if (info.size > MAX_QUOTA_CONFIG_BYTES) return createEmptyQuotaConfig()
    return parseQuotaConfigText(await readFile(target, 'utf8'))
  } catch (_) {
    return createEmptyQuotaConfig()
  }
}

async function saveQuotaConfig(dshHome, config) {
  await writeJsonAtomic(join(dshHome, QUOTA_CONFIG_FILE), config)
}

function copyQuotaConfig(config) {
  const allowedHosts = {}
  for (const [provider, hosts] of Object.entries(config?.allowedHosts ?? {})) {
    allowedHosts[provider] = Array.isArray(hosts) ? [...hosts] : []
  }
  const realmCaps = {}
  for (const [provider, caps] of Object.entries(config?.realmCaps ?? {})) {
    realmCaps[provider] = { ...(caps ?? {}) }
  }
  return {
    version: QUOTA_CONFIG_VERSION,
    kinds: { ...(config?.kinds ?? {}) },
    resetCards: Array.isArray(config?.resetCards) ? config.resetCards.map((card) => ({ ...card })) : [],
    allowedHosts,
    realmCaps,
    paused: { ...(config?.paused ?? {}) },
    credentialRefs: { ...(config?.credentialRefs ?? {}) },
  }
}

/** 将 provider 配置归一为额度行。 */
function normalizeLlmProviderEntries(providers) {
  if (typeof providers !== 'object' || providers === null || Array.isArray(providers)) return []
  return Object.entries(providers)
    .filter(([providerName]) => typeof providerName === 'string' && providerName.length > 0 && providerName.length <= MAX_QUOTA_PROVIDER_NAME)
    .slice(0, MAX_QUOTA_PROVIDERS)
    .map(([providerName, profile]) => ({
      name: providerName,
      displayName: typeof profile?.displayName === 'string' && profile.displayName.length > 0 ? profile.displayName.slice(0, 128) : providerName,
      baseURL: typeof profile?.baseURL === 'string' ? profile.baseURL.trim().replace(/\/+$/, '') : '',
      apiKeyEnv: typeof profile?.apiKeyEnv === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(profile.apiKeyEnv) ? profile.apiKeyEnv : '',
    }))
}

/** 从 `settings.describe()` 描述符里取 llm-pi-ai 段并归一（0.1.7-alpha.1 的读法）。 */
function readLlmProvidersFromDescribe(settings) {
  if (settings === null || typeof settings !== 'object' || typeof settings.describe !== 'function') return []
  let descriptors
  try {
    descriptors = settings.describe()
  } catch (_) {
    return []
  }
  if (!Array.isArray(descriptors)) return []
  const entry = descriptors.find((row) => row?.ns === 'llm-pi-ai')
  if (entry === undefined) return []
  // `value` 是 Host 已解析好的生效配置（bundle 默认 + 用户覆盖**已合并**，含 redaction 后的
  // 非密字段），优先用它。不能用 user 浅盖在 value 之上——那会把 bundle 层声明的渠道整批挤掉
  // （providers 是 dict，浅合并等于整体替换）。value 缺席时才退到 user 原始覆盖层。
  const resolved = normalizeLlmProviderEntries(entry.value?.providers)
  if (resolved.length > 0) return resolved
  return normalizeLlmProviderEntries(entry.user?.providers)
}

// 保留原有导出；描述符不可用时由 readQuotaProfiles 用运行时渠道兜底。
const readLlmProviders = readLlmProvidersFromDescribe

// 运行时 llm 渠道 → Adapter.recognize 判定是否形成额度行。listProviders() 真实契约是
// [{id,name,…}] 对象数组（dsh-llm 源码核实），字符串条目仅向后兼容；渠道别名表由 Adapter 持有。
function readRuntimeQuotaChannels(llm) {
  if (llm === undefined || llm === null || typeof llm.listProviders !== 'function') return []
  let providers
  try {
    providers = llm.listProviders()
  } catch (_) {
    return []
  }
  if (!Array.isArray(providers)) return []
  const channels = []
  for (const entry of providers) {
    const id = typeof entry === 'string' ? entry : entry !== null && typeof entry === 'object' ? entry.id : undefined
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_QUOTA_PROVIDER_NAME) continue
    const profile = { name: id, baseURL: '', apiKeyEnv: '', runtimeChannel: id }
    const adapter = recognizeQuotaAdapter(QUOTA_ADAPTERS, profile)
    if (adapter === undefined) continue
    const displayName = typeof entry === 'object' && entry !== null && typeof entry.name === 'string' && entry.name.trim() !== ''
      ? entry.name.trim().slice(0, 128)
      : id
    channels.push({ ...profile, displayName, runtimeKind: adapter.kind })
  }
  return channels
}

/** 额度查询的供应商清单 = settings 路由在前 + 运行时别名渠道殿后（settings 同名条目优先）。 */
function readQuotaProfiles(settings, llm) {
  const profiles = readLlmProviders(settings)
  const known = new Set(profiles.map((profile) => profile.name))
  for (const channel of readRuntimeQuotaChannels(llm)) {
    if (!known.has(channel.name)) profiles.push(channel)
  }
  return profiles
}

// opencode-go 方言 → 窗口：真实端点只有 percent 与 resetsAt（ISO），无金额字段；
// percent 一等公民，缺字段/非数字跳过该窗口，percent 截到 [0,100]。
const normalizeOpencodeUsage = normalizeOpencodeUsageAdapter

/** kind → 上游端点候选数组（兼容既有纯函数测试；事实与校验都由 Adapter 持有）。 */
function quotaEndpointFor(kind, baseURL) {
  return quotaAdapterEndpoints(QUOTA_ADAPTER_BY_KIND.get(kind), { baseURL })
}

/** 由 profile 形状唯一识别 Adapter；0 条或歧义都不猜。 */
function inferQuotaKind(baseURL) {
  return recognizeQuotaAdapter(QUOTA_ADAPTERS, { baseURL })?.kind
}

// 兼容既有公共导出：实现与配置安全事实已经归入 quota-adapters.js。
const cliproxyPinHostFromBaseURL = cliproxyPinHostFromBaseURLAdapter
const safeCliproxyOrigin = safeCliproxyOriginAdapter
const cliproxyFetchGuard = cliproxyFetchGuardAdapter

// 单 provider 的 kind 解析（quota 与 quota-refresh 共用）：
// 配置显式 kind > 配置 null（手动停用，永不外呼）> baseURL 自动推断 > 运行时渠道别名；未命中返回空对象。
function resolveQuotaKind(config, profile) {
  if (Object.prototype.hasOwnProperty.call(config.kinds, profile.name)) {
    const configured = config.kinds[profile.name]
    if (configured === null) return {}
    const adapter = QUOTA_ADAPTER_BY_KIND.get(configured)
    return adapter === undefined ? {} : { adapter, kind: adapter.kind, kindSource: 'config' }
  }
  const adapter = recognizeQuotaAdapter(QUOTA_ADAPTERS, profile)
  return adapter === undefined ? {} : { adapter, kind: adapter.kind, kindSource: 'auto' }
}

/** provider 级暂停开关：缺省启用；只有配置里显式写 true 才算暂停。与 kind 解析彼此独立。 */
function quotaProviderPaused(config, providerName) {
  return config?.paused?.[providerName] === true
}

/** 当前配置是否已让这次查询作废：暂停，或适配已删除/换成另一个 kind（排队期间被改配置）。
 * 排队入口与落定两处共用——只在入口判一次，删除后排队的工作仍会出网；只在入口判，
 * 在途请求落定还会把删除前的窗口/错误写回缓存。 */
function quotaQuerySuperseded(config, profile, adapter) {
  if (adapter === undefined) return true
  if (quotaProviderPaused(config, profile.name)) return true
  // 按 kind 比较而不是对象身份：Adapter 单例由 catalog 持有，但测试/兼容路径可能拿到等价实例。
  return resolveQuotaKind(config, profile).kind !== adapter.kind
}

// 凭据线索与写入口策略（与发现链同序）：settings apiKeyEnv 在前、kind hints 殿后，去重。
// quota-credential-* 只收这份白名单——零输入拼接：浏览器传来的名字必须命中宿主派生清单，
// 顺带保证 CredentialRef 文法（POSIX shell 标识符）合法。
function quotaCredentialPolicy(kind, profile = {}) {
  const adapter = QUOTA_ADAPTER_BY_KIND.get(kind)
  return adapter === undefined
    ? { hints: [], entryKey: 'edit', format: (value) => `Bearer ${value}` }
    : adapter.credentialPolicy(profile)
}

function quotaCredentialHintNames(kind, profile) {
  return [...quotaCredentialPolicy(kind, profile).hints]
}

// 凭据可用性探测只读 describe/环境变量存在性，绝不 resolve 明文：授权前的快照/可见性
// 不能因为探测而接触秘密。真正解析只发生在明确授权之后的查询路径。
async function quotaCredentialConfigured(ctx, kind, profile) {
  const service = ctx.get('credentials')
  for (const name of quotaCredentialHintNames(kind, profile)) {
    if (typeof process.env[name] === 'string' && process.env[name].trim() !== '') return true
    if (service !== undefined && typeof service.describe === 'function') {
      try { if ((await Promise.resolve(service.describe(name)))?.configured === true) return true } catch (_) {}
    }
  }
  return false
}

// zai-coding-cn（智谱 GLM Coding Plan）方言：data.limits[] 每项一个窗口。
// TOKENS_LIMIT unit:3/6 = 5h 滚动/每周 Token 窗口（unit:3 无调用时官方不返回 nextResetTime）；
// TIME_LIMIT = MCP 月度配额；id=type+unit+number 保证稳定，缺失回退 type-index。
// percentage 一等公民；绝对值字段可选且多数不下发，不造数。
// 展示序：Token 窗在前、点数次之、MCP 垫底（上游固定 TIME_LIMIT 首位，用户最关心编码 Token 窗）。
function normalizeZaiCodingUsage(payload) {
  return normalizeZaiCodingUsageAdapter(payload)
}

/** OpenRouter credits（{data:{total_credits,total_usage}}）→ 单百分比窗口。 */
function normalizeOpenRouterCredits(payload) {
  return normalizeOpenRouterCreditsAdapter(payload)
}

/** Kimi / Moonshot 余额（{available_balance:<分>}）→ 文本窗口（无总量不适合百分比）。 */
function normalizeKimiBalance(payload) {
  return normalizeKimiBalanceAdapter(payload)
}

/** SiliconFlow 用户信息（{data:{balance}}）→ 文本窗口。 */
function normalizeSiliconFlowInfo(payload) {
  return normalizeSiliconFlowInfoAdapter(payload)
}

// DeepSeek 官方余额：balance_infos 每币种一行总额，赠金>0 追加一行（granted 未过期，total 含赠金+充值）。
// currency 作 label（纯数据，多币种区分），窗口名走客户端词典（宿主不拼用户可见句子）；
// is_available 不改写金额——0 余额数字本身已说明问题，不伪造状态文案。
function normalizeDeepseekBalance(payload) {
  return normalizeDeepseekBalanceAdapter(payload)
}

// Adapter 侧金额归一：字符串/数字均可，负数/非有限/空白串拒绝——Number('') 是 0，
// 会把上游缺数据伪装成 ¥0.00；保留两位小数。
// StepFun 余额：{type, balance, total_cash_balance, total_voucher_balance} → 文本窗口。
// 控制台按人民币计费（无币种字段）；total_voucher_balance 赠金>0 追加一行（kindKey 复用 granted-balance）；
// balance 缺失/非法丢弃整条（不伪造 ¥0.00——Number('') 是 0 的坑见 normalizeDeepseekMoney 注释）。
function normalizeStepfunBalance(payload) {
  return normalizeStepfunBalanceAdapter(payload)
}

// StepFun 金额归一同款坑（官方文档 float，兼容字符串下发）：负数/非有限/空白串拒绝（Number('') 是 0）。
// ─── 小米 MiMo Token Plan（xiaomi-token-plan-cn）控制台查询 ─────────────────
// 数据源是控制台同源 API（platform.xiaomimimo.com SPA bundle 核实）：前端统一走
// `/api/v1` 前缀 + same-origin Cookie，无任何 API-key 查询端点。两个 GET 都是宿主常量，
// Cookie 凭据只发往这两个固定地址。「套餐使用情况」页 = detail（套餐名/有效期）+ usage（额度桶）。
// 控制台信封 {code,message,data} 解包：code∈{0,200} 成功（与控制台前端同一口径）；
// code=401（登录态失效）→ credential-rejected；其余非零 → bad-payload 透出 message。
function unwrapXiaomiConsoleEnvelope(payload) {
  return unwrapXiaomiConsoleEnvelopeAdapter(payload)
}

// usage.items[] → 窗口：percent(0..1 小数) ×100 截断（控制台同款 min(100,max(0,100p))），
// 缺 percent 的桶跳过（不显示假进度）；compensation_total_token 在 limit===0 时丢弃（控制台不渲染）。
// used/limit 原值随窗口下发、客户端做 K/M/B 缩写——数字不是文案，宿主不拼句子。
// detail.planName 有值 → 文本窗口置顶；currentPeriodEnd 未过期时作 resetsAt（订阅清零点，失效不挂未来时刻）。
function normalizeXiaomiTokenPlanUsage(detailData, usageData) {
  return normalizeXiaomiTokenPlanUsageAdapter(detailData, usageData)
}

// 小米 Token Plan 编排：detail + usage 两次固定 GET，Cookie 认证——查询平面与 settings baseURL
// 完全无关（无候选链、无钉住域）。credential 是裸 Cookie（容错 `Cookie:` 前缀）；
// HTTP 401/403 与信封 code:401 统一归一 credential-rejected（Cookie 失效是唯一常见故障）。
async function fetchXiaomiTokenPlanUsage({ credential, signal }) {
  return fetchXiaomiTokenPlanAdapterUsage({ credential, signal, requestJson: requestQuotaJson })
}


// ─── StepFun Step Plan（stepfun-step-plan）控制台 BFF 查询 ───────────────────
// 数据源是控制台同源 Connect-JSON BFF（platform.stepfun.com SPA bundle 核实）：方法
// POST /api/step.openapi.devcenter.Dashboard/QueryStepPlanRateLimit，body {}，认证走
// Oasis-Token + Oasis-Webid 头（web_id 必须等于 token JWT 的 device_id）。无候选链、
// 无钉住域——查询平面与 settings baseURL 完全无关。
// Oasis-Webid 从 Oasis-Token 解出：device_id 在 JWT payload；`access...refresh` 对取 refresh 半（CodexBar 同款）。
function stepfunWebIdFromToken(token) {
  return stepfunWebIdFromTokenAdapter(token)
}

// QueryStepPlanRateLimit 响应 → 窗口（v0.38）。status!==1 返回空（fetcher 转 bad-payload）。
// 两代计费并存，先按形状判别：旧版 Token Plan = reset_time 有活值（>0），窗口字段 0/缺省表示
// 「无窗口未配置」而非「用光」，绝不把 0 当耗尽；新版 Credit 月池（plan_family=2）的额度在
// plan_credit_rate_limit：subscription/topup 剩余比例（0..1）+ credit_buckets（绝对 Credit 数），
// buckets 全有效按 total 加权合成一窗（CodexBar totalCreditLeftRate 同款），否则回退两比例窗；
// resetsAt 取 subscription_credit_reset_time（月池清零时刻）。
function normalizeStepFunStepPlanUsage(payload) {
  return normalizeStepFunStepPlanUsageAdapter(payload)
}

// StepFun Step Plan 编排：单次固定 POST（Connect-JSON，body {}）。credential 是裸 Oasis-Token，
// web_id 由 token 派生（无独立凭据位）。HTTP 401/403 统一归一 credential-rejected（登录态失效/
// 令牌与 web_id 不匹配是唯一常见故障）；status!==1 归 bad-payload 透出 desc；
// status==1 但无任何窗口 → no-subscription（未订阅 Step Plan）。
async function fetchStepFunStepPlanUsage({ credential, signal }) {
  return fetchStepFunStepPlanAdapterUsage({ credential, signal, requestJson: requestQuotaJson })
}

// ─── Command Code（command-goat）账号额度查询 ────────────────────────────────
// 查询面完全固定（api.commandcode.ai 的 alpha 面，与 settings baseURL 无关）：whoami 取 orgId →
// credits（三源余额 + 五小时/周窗 used/cap）→ subscriptions（套餐与计费周期）→ usage/summary
// （周期花费）。认证与推理同 key（Bearer <用户 key>），凭据线索走 settings apiKeyEnv 在前、
// COMMAND_CODE_API_KEY 殿后。归一化：余额/花费是文本窗、窗口是百分比窗（宿主下发绝对数，
// 客户端做缩写），全部由 Adapter 持有——index.js 只做装配。
function normalizeCommandCodeQuota(payload) {
  return normalizeCommandCodeQuotaAdapter(payload)
}

async function fetchCommandCodeQuota({ credential, signal }) {
  return fetchCommandCodeQuotaAdapter({ credential, signal, requestJson: requestQuotaJson })
}


// ─── CLIProxyAPI（cliproxy）管理面编排 ──────────────────────────────────────
// 上游官方额度端点注册表（经 CPA api-call 代调，header 的 $TOKEN$ 由 CPA 替换为对应账号凭据）。
// 形状来源：muyouzhi6/astrbot_plugin_cliproxy_stats + CPA main 分支源码（2026-08 核实）；
// 全部折算成统一「已用 %」口径（remainingFraction 类字段做纯 clamp，不做 ≤1 启发式——教训见 KNOWLEDGE.md）。
// Codex rate_limit → 窗口（used_percent 已用口径；reset_at unix 秒）；secondary_window 可为 null；
// 窗口名由 limit_window_seconds 推导。
function normalizeCodexRateLimit(rateLimit) {
  return normalizeCodexRateLimitAdapter(rateLimit)
}

/** GeminiCLI retrieveUserQuota 的 buckets → 窗口（remainingFraction∈[0,1] 折算为已用 %）。 */
function normalizeGeminiBuckets(buckets) {
  return normalizeGeminiBucketsAdapter(buckets)
}

/** Antigravity fetchAvailableModels 的 models{} → 窗口（quotaInfo.remainingFraction 折算已用 %）。 */
function normalizeAntigravityModels(models) {
  return normalizeAntigravityModelsAdapter(models)
}

/** Antigravity retrieveUserQuotaSummary 的 groups[] → 窗口（池化配额已用 %）。 */
function normalizeAntigravityQuotaSummary(groups) {
  return normalizeAntigravityQuotaSummaryAdapter(groups)
}

/** api-call 信封解包：{status_code:int, body:string|object} → {statusCode, payload}。 */
function unwrapCliproxyApiCallEnvelope(envelope) {
  return unwrapCliproxyApiCallEnvelopeAdapter(envelope)
}

/** GeminiCLI project 提取：优先 auth-files 条目的 project_id 字段，回落文件名 gemini-{email}-{project}.json。 */
function cliproxyProjectFor(entry) {
  return cliproxyProjectForAdapter(entry)
}

/** auth-files 条目 → api-call 计划；不支持的类型或缺关键参数（如 project 推不出）返回 null 跳过。 */
function buildCliproxyAccountPlan(entry) {
  return buildCliproxyAccountPlanAdapter(entry)
}

// CLIProxyAPI 编排：auth-files 列账号 → 并发池逐账号 api-call 代调上游官方额度 → 合并窗口。
// 预算：账号≤8、调用≤12、并发 3、窗口≤32；部分失败不拖垮整行（有成功窗口即返回），
// 全失败抛首个稳定错误码；守卫、凭据策略与编排都由 Adapter 自己完成。
async function fetchCliproxyUsage({ profile, config, credential, signal }) {
  return fetchCliproxyAdapterUsage({ profile, config, credential, signal, requestJson: requestQuotaJson })
}

/** 稳定错误码提取：fetchProviderUsage 抛错时 message 即错误码（可带 :detail）。 */
function quotaErrorCode(error) {
  return quotaAdapterErrorCode(error)
}

function sanitizeQuotaErrorDetail(value) {
  return sanitizeQuotaErrorDetailAdapter(value)
}

/** 上游错误正文 → 可下发的 errorDetail（归一成人话 + 凭据脱敏 + 长度上限），Adapter 侧同一实现。 */
function quotaErrorDetailFromText(raw, secrets) {
  return quotaErrorDetailFromTextAdapter(raw, secrets)
}

// 非 2xx 响应体只读头部一小段用于拼错误详情：上游原话（「Authentication Fails」「insufficient
// balance」「rate limit exceeded」）是排查错误原因的唯一线索，此前被 response.resume() 整体丢弃。
const MAX_QUOTA_ERROR_BODY_BYTES = 8 * 1024

/** 读取非 2xx 响应体（上限 limit）：拿够即停并把剩余交给 socket 排空，绝不把大页面拖进超时。 */
function collectQuotaErrorBody(response, limit = MAX_QUOTA_ERROR_BODY_BYTES) {
  return new Promise((resolve) => {
    let text = ''
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve(text)
    }
    const onData = (chunk) => {
      text += chunk
      if (Buffer.byteLength(text) < limit) return
      finish()
      response.removeListener('data', onData)
      response.removeListener('end', finish)
      response.removeListener('error', finish)
      response.removeListener('aborted', finish)
      response.resume?.()
    }
    response.setEncoding?.('utf8')
    response.on('data', onData)
    response.on('end', finish)
    response.on('error', finish)
    response.on('aborted', finish)
  })
}

/** 失败信封装配：错误码后缀（http-status:401）解析成结构化 status，details 走 error.detail。 */
function quotaFailure(error, detail) {
  const match = /^(?:http-status|upstream-status):(\d{3})$/.exec(typeof error?.message === 'string' ? error.message : '')
  if (match !== null) error.status = Number(match[1])
  const text = sanitizeQuotaErrorDetail(detail)
  if (text !== undefined) error.detail = text
  return error
}

// 瞬时网络错误码白名单（Cloudflare/CDN 间歇断连等）：值得自动重试。
const QUOTA_TRANSIENT_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH',
  'ENETUNREACH', 'EPIPE', 'EAI_AGAIN',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT', 'UND_ERR_READ_ERROR',
])

/** 单次上游 GET：15s 超时、64KB 上限、Bearer 可选；支持 Fiber 销毁时 abort。 */
function fetchProviderUsageOnce(endpoint, authorization, options = {}) {
  return new Promise((resolve, reject) => {
    let settled = false
    // 脱敏名单：上游可能把 Authorization 原样回显，整头值与裸 token 都要抹掉。
    const secrets = [authorization]
    const fail = (code, transient = false, detail) => {
      if (settled) return
      settled = true
      const error = new Error(code)
      error.quotaTransient = transient
      reject(quotaFailure(error, detail))
    }
    if (options.signal?.aborted === true) { fail('cancelled'); return }
    const request = https.get(endpoint, {
      timeout: QUOTA_UPSTREAM_TIMEOUT_MS,
      signal: options.signal,
      headers: {
        Accept: 'application/json',
        'user-agent': `dsh-service/${pluginVersion} (DeepSeek Harness plugin)`,
        ...(authorization === '' ? {} : { Authorization: authorization }),
      },
    }, (response) => {
      const status = response.statusCode || 0
      if (status < 200 || status >= 300) {
        // 读一小段错误正文再落定：`{"error":{"message":"Authentication Fails..."}}` 这类原话
        // 是「错 key / 欠费 / 限流 / 路径变更」的唯一区分依据。
        collectQuotaErrorBody(response).then((text) => {
          fail(`http-status:${status}`, false, quotaErrorDetailFromText(text, secrets))
        })
        return
      }
      let body = ''
      let bytes = 0
      response.setEncoding('utf8')
      response.on('data', (chunk) => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > MAX_QUOTA_RESPONSE_BYTES) {
          fail('bad-payload:oversize')
          request.destroy()
          return
        }
        body += chunk
      })
      response.on('error', () => fail('network'))
      response.on('end', () => {
        try {
          resolve(JSON.parse(body))
        } catch (_) {
          fail('bad-payload:json')
        }
      })
    })
    request.on('error', (error) => {
      const code = error?.cause?.code ?? error?.code
      if (options.signal?.aborted === true || code === 'ABORT_ERR') { fail('cancelled'); return }
      fail(typeof code === 'string' && QUOTA_TRANSIENT_CODES.has(code) ? 'network-transient' : 'network',
        typeof code === 'string' && QUOTA_TRANSIENT_CODES.has(code))
    })
    request.on('timeout', () => {
      request.destroy()
      fail('timeout', true)
    })
  })
}

function abortableDelay(delay, signal) {
  if (signal?.aborted === true) return Promise.reject(new Error('cancelled'))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, delay)
    function done() {
      signal?.removeEventListener?.('abort', aborted)
      resolve()
    }
    function aborted() {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', aborted)
      reject(new Error('cancelled'))
    }
    signal?.addEventListener?.('abort', aborted, { once: true })
  })
}

/** 瞬时错误退避重试骨架：共 3 次尝试、300/600ms 退避，仅 quotaTransient 错误续命；支持整体取消。 */
async function retryQuotaTransient(attempt, signal) {
  let lastError
  for (let attemptNo = 1; attemptNo <= 3; attemptNo++) {
    if (attemptNo > 1) await abortableDelay(300 * (attemptNo - 1), signal)
    try {
      return await attempt()
    } catch (error) {
      lastError = error
      if (error?.quotaTransient !== true) break
    }
  }
  throw lastError
}

/** 带重试的上游 GET：仅瞬时网络错误退避重试（共 3 次尝试，300/600ms），支持整体取消。 */
async function fetchProviderUsage(endpoint, authorization, options = {}) {
  return retryQuotaTransient(() => fetchProviderUsageOnce(endpoint, authorization, options), options.signal)
}

// 单次 JSON 请求（GET/POST）：CLIProxyAPI 管理面专用，与 GET 版同超时/上限/瞬时错误白名单。
// options.cookie（小米控制台）：Cookie 头直发登录态，与 Authorization 互斥；
// options.headers（StepFun）：附加自定义头（宿主常量构造，浏览器零输入），放默认头之后可覆盖。
function requestQuotaJsonOnce(endpoint, options = {}) {
  return new Promise((resolve, reject) => {
    let settled = false
    const fail = (code, transient = false, detail) => {
      if (settled) return
      settled = true
      const error = new Error(code)
      error.quotaTransient = transient
      reject(quotaFailure(error, detail))
    }
    if (options.signal?.aborted === true) { fail('cancelled'); return }
    const body = typeof options.body === 'string' ? options.body : ''
    const extraHeaders = options.headers !== null && typeof options.headers === 'object' ? options.headers : {}
    // 脱敏名单：Cookie / Oasis-Token 等自定义头可能被上游错误页原样回显。
    const secrets = [options.authorization, options.cookie, ...Object.values(extraHeaders)]
    const request = https.request(endpoint, {
      method: options.method === 'POST' ? 'POST' : 'GET',
      timeout: QUOTA_UPSTREAM_TIMEOUT_MS,
      signal: options.signal,
      headers: {
        Accept: 'application/json',
        'user-agent': `dsh-service/${pluginVersion} (DeepSeek Harness plugin)`,
        ...(body === '' ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
        ...(options.authorization === undefined || options.authorization === '' ? {} : { Authorization: options.authorization }),
        ...(typeof options.cookie === 'string' && options.cookie !== '' ? { Cookie: options.cookie } : {}),
        ...extraHeaders,
      },
    }, (response) => {
      const status = response.statusCode || 0
      if (status < 200 || status >= 300) {
        collectQuotaErrorBody(response).then((text) => {
          fail(`http-status:${status}`, false, quotaErrorDetailFromText(text, secrets))
        })
        return
      }
      let payload = ''
      let bytes = 0
      response.setEncoding('utf8')
      response.on('data', (chunk) => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > MAX_QUOTA_RESPONSE_BYTES) {
          fail('bad-payload:oversize')
          request.destroy()
          return
        }
        payload += chunk
      })
      response.on('error', () => fail('network'))
      response.on('end', () => {
        try {
          resolve(JSON.parse(payload))
        } catch (_) {
          fail('bad-payload:json')
        }
      })
    })
    request.on('error', (error) => {
      const code = error?.cause?.code ?? error?.code
      if (options.signal?.aborted === true || code === 'ABORT_ERR') { fail('cancelled'); return }
      fail(typeof code === 'string' && QUOTA_TRANSIENT_CODES.has(code) ? 'network-transient' : 'network',
        typeof code === 'string' && QUOTA_TRANSIENT_CODES.has(code))
    })
    request.on('timeout', () => {
      request.destroy()
      fail('timeout', true)
    })
    if (body !== '') request.write(body)
    request.end()
  })
}

/** 带重试的 JSON 请求：与 GET 版同一套瞬时错误白名单退避。 */
async function requestQuotaJson(endpoint, options = {}) {
  return retryQuotaTransient(() => requestQuotaJsonOnce(endpoint, options), options.signal)
}

// 每 provider 节流状态机（内存态，重启清零）。一切来源共用同一判定，优先序：
// 单飞去重 > 确定性失败后的手动模式 > 失败指数退避（30s×2 封顶 15min）> 成功 TTL 60s >
// 最小上游间隔 15s（与 attempt() 判定序一致）；手动模式只由「一次成功落定」或用户写操作
// （resetGates）解除，中途不会因时间流逝自动恢复。now 由调用方注入，测试可推进假时钟。
function createQuotaThrottle(options = {}) {
  const successTtlMs = options.successTtlMs ?? QUOTA_SUCCESS_TTL_MS
  const minIntervalMs = options.minIntervalMs ?? QUOTA_MIN_INTERVAL_MS
  const manualCooldownMs = options.manualCooldownMs ?? QUOTA_MANUAL_COOLDOWN_MS
  const backoffBaseMs = options.backoffBaseMs ?? QUOTA_BACKOFF_BASE_MS
  const backoffMaxMs = options.backoffMaxMs ?? QUOTA_BACKOFF_MAX_MS
  const entries = new Map()
  const observers = new Set()
  const notify = (event) => {
    for (const observer of [...observers]) {
      try { observer(event) } catch (_) {}
    }
  }
  const entryOf = (provider) => {
    let entry = entries.get(provider)
    if (entry === undefined) {
      entry = { lastSuccessAt: 0, lastUpstreamAt: 0, lastManualAt: 0, backoffUntil: 0, failures: 0, inflight: false, manualOnly: false, windows: undefined, fetchedAt: 0, lastError: undefined, lastErrorDetail: undefined, lastErrorEndpoint: undefined, lastErrorAccount: undefined }
      entries.set(provider, entry)
    }
    return entry
  }
  return {
    /** 只读侦察（不建条目）：无状态返回 undefined——子代理回退用它过滤「额度态不可服务」候选，不污染节流表。 */
    peek(provider) {
      const entry = entries.get(provider)
      if (entry === undefined) return undefined
      return {
        refreshing: entry.inflight,
        windows: entry.windows,
        fetchedAt: entry.fetchedAt > 0 ? entry.fetchedAt : undefined,
        lastError: entry.lastError,
        lastErrorDetail: entry.lastErrorDetail,
        lastErrorEndpoint: entry.lastErrorEndpoint,
        lastErrorAccount: entry.lastErrorAccount,
      }
    },
    /** 只读快照：缓存窗口、是否刷新中、是否已转手动、下次允许自动发起上游的时间（null=进行中/手动模式）。 */
    view(provider, now = Date.now()) {
      const entry = entryOf(provider)
      return {
        refreshing: entry.inflight,
        windows: entry.windows,
        fetchedAt: entry.fetchedAt > 0 ? entry.fetchedAt : undefined,
        lastError: entry.lastError,
        lastErrorDetail: entry.lastErrorDetail,
        lastErrorEndpoint: entry.lastErrorEndpoint,
        lastErrorAccount: entry.lastErrorAccount,
        // 手动模式：自动路径一律拒发，故没有「下次自动重试时刻」可报（客户端据此换文案）。
        manualOnly: entry.manualOnly === true,
        nextAllowedAt: entry.inflight || entry.manualOnly
          ? null
          : Math.max(entry.backoffUntil, entry.lastUpstreamAt + minIntervalMs, entry.lastSuccessAt + successTtlMs),
      }
    },
    /** 申请一次上游调用。允许则置单飞并返回 ok；拒绝时给出稳定原因与 nextAllowedAt
     * （优先序：单飞 > 手动模式 > 退避 > 成功 TTL > 最小间隔）。
     * options.manual=true 是「用户手动连接」：跳过手动模式与三道时间闸，只受 force() 的冷却约束。 */
    attempt(provider, now = Date.now(), options = {}) {
      const entry = entryOf(provider)
      if (entry.inflight) return { ok: false, reason: 'inflight', nextAllowedAt: null }
      if (options.manual !== true) {
        if (entry.manualOnly) return { ok: false, reason: 'manual-only', nextAllowedAt: null }
        if (now < entry.backoffUntil) return { ok: false, reason: 'backoff', nextAllowedAt: entry.backoffUntil }
        if (now - entry.lastSuccessAt < successTtlMs) {
          return { ok: false, reason: 'fresh', nextAllowedAt: entry.lastSuccessAt + successTtlMs }
        }
        if (entry.lastUpstreamAt > 0 && now - entry.lastUpstreamAt < minIntervalMs) {
          return { ok: false, reason: 'interval', nextAllowedAt: entry.lastUpstreamAt + minIntervalMs }
        }
      }
      entry.inflight = true
      entry.lastUpstreamAt = now
      // 条目身份就是配置代次；重置后旧任务不能触碰新条目的单飞位与结果。
      return { ok: true, isCurrent: () => entries.get(provider) === entry }
    },
    /** 上游落定：成功清退避并缓存窗口；失败按失败次数指数退避（封顶 15min）。 */
    settle(provider, outcome, now = Date.now()) {
      const entry = entryOf(provider)
      entry.inflight = false
      if (outcome.ok === true) {
        entry.lastSuccessAt = now
        entry.failures = 0
        entry.backoffUntil = 0
        // 唯一解锁点（除 resetGates 的用户写操作外）：一次成功落定即回归自动模式。
        entry.manualOnly = false
        entry.windows = outcome.windows ?? []
        entry.fetchedAt = now
        entry.lastError = undefined
        entry.lastErrorDetail = undefined
        entry.lastErrorEndpoint = undefined
        entry.lastErrorAccount = undefined
        notify({ type: 'settle', provider, outcome })
        return
      }
      entry.failures += 1
      const delay = Math.min(backoffBaseMs * 2 ** (entry.failures - 1), backoffMaxMs)
      entry.backoffUntil = now + delay
      entry.lastError = typeof outcome.code === 'string' ? outcome.code : 'unknown'
      // 确定性失败（换凭据/改配置才可能恢复）→ 转手动模式：自动快照不再重打上游。
      // 瞬时失败保持自动退避，等下一轮快照接续。
      if (QUOTA_MANUAL_ONLY_ERROR_RE.test(entry.lastError)) entry.manualOnly = true
      entry.lastErrorDetail = typeof outcome.detail === 'string' && outcome.detail !== '' ? outcome.detail : undefined
      // 渠道特有事实（多候选链的失败端点 / CPA 的失败账号）：只作附注，与错误码、上游原话分开存。
      entry.lastErrorEndpoint = sanitizeQuotaErrorDetail(outcome.endpoint)
      entry.lastErrorAccount = sanitizeQuotaErrorDetail(outcome.account)
      notify({ type: 'settle', provider, outcome })
    },
    /** 手动重试的准入判定：只受单飞与不可绕过的硬冷却约束——手动模式与失败退避都由调用方的
     * attempt({ manual: true }) 跳过（用户明确要求「仅可手动连接报错的渠道」，手动不该比自动更受限）。 */
    force(provider, now = Date.now()) {
      const entry = entryOf(provider)
      if (entry.inflight) return { ok: false, reason: 'inflight', nextAllowedAt: null }
      if (entry.lastManualAt > 0 && now - entry.lastManualAt < manualCooldownMs) {
        return { ok: false, reason: 'cooldown', nextAllowedAt: entry.lastManualAt + manualCooldownMs }
      }
      entry.lastManualAt = now
      return { ok: true }
    },
    // 凭据/适配变更后的闸门重置（保存 key/Cookie、改适配类型时调用）：旧失败是旧配置造成的，
    // 新配置独立单飞；旧请求仍占全局并发预算，但不再阻塞新凭据。
    // 这也是手动模式唯一的「非成功解锁」路径——保存凭据/改适配本身就是用户的手动动作，
    // 且凭据类错误的「手动连接」正是保存后立刻重试。与 force() 的区别：连硬冷却一并清掉。
    resetGates(provider) {
      entries.delete(provider)
      notify({ type: 'resetGates', provider })
      return { ok: true }
    },
    // 缓存作废：暂停/恢复查询或适配删除后，旧窗口与旧错误不得再下发——旧客户端与圆环只看这些
    // 缓存字段，留着它们就会在暂停期间继续显示过期额度或错误。仍在途的请求保留 inflight 标志
    // （不放开并发重入），只清数据与闸门；其落定后由调用方按暂停态再清一次。
    forget(provider) {
      const entry = entries.get(provider)
      if (entry === undefined) {
        notify({ type: 'forget', provider })
        return
      }
      if (entry.inflight === true) {
        entry.windows = undefined
        entry.fetchedAt = 0
        entry.lastError = undefined
        entry.lastErrorDetail = undefined
        entry.lastErrorEndpoint = undefined
        entry.lastErrorAccount = undefined
        entry.failures = 0
        entry.backoffUntil = 0
        entry.lastManualAt = 0
        entry.lastUpstreamAt = 0
        entry.lastSuccessAt = 0
        entry.manualOnly = false
        notify({ type: 'forget', provider })
        return
      }
      entries.delete(provider)
      notify({ type: 'forget', provider })
    },
    prune(activeProviders) {
      const active = activeProviders instanceof Set ? activeProviders : new Set(activeProviders ?? [])
      for (const [provider, entry] of entries) {
        if (!active.has(provider) && entry.inflight !== true) entries.delete(provider)
      }
      notify({ type: 'prune', activeProviders: active })
    },
    /** 注册节流动作观察者并返回幂等解除函数；观察者失败不影响节流状态。 */
    observe(observer) {
      if (typeof observer !== 'function') throw new TypeError('quota throttle observer must be a function')
      const subscription = (event) => observer(event)
      observers.add(subscription)
      return () => { observers.delete(subscription) }
    },
  }
}

export {
  QUOTA_CONFIG_FILE,
  QUOTA_ADAPTERS,
  QUOTA_ADAPTER_BY_KIND,
  QUOTA_KINDS,
  QUOTA_UPSTREAM_TIMEOUT_MS,
  QUOTA_PROVIDER_DEADLINE_MS,
  QUOTA_CONFIG_STAT_TTL_MS,
  QUOTA_MAX_CONCURRENCY,
  QUOTA_MANUAL_ONLY_ERROR_RE,
  MAX_QUOTA_CONFIG_BYTES,
  MAX_QUOTA_PROVIDER_NAME,
  MAX_QUOTA_RESET_CARDS,
  MAX_QUOTA_RESET_CARDS_PER_PROVIDER,
  MAX_QUOTA_RESET_CARD_ACCOUNT,
  createEmptyQuotaConfig,
  parseQuotaConfigText,
  loadQuotaConfig,
  saveQuotaConfig,
  copyQuotaConfig,
  quotaTimezoneOffset,
  quotaTimeZone,
  resetCardExpiryMs,
  isResetCardExpired,
  pruneExpiredResetCards,
  canonicalResetCardExpiresAt,
  normalizeResetCardInstants,
  normalizeLlmProviderEntries,
  readLlmProviders,
  readLlmProvidersFromDescribe,
  readQuotaProfiles,
  quotaEndpointFor,
  inferQuotaKind,
  resolveQuotaKind,
  quotaProviderPaused,
  quotaQuerySuperseded,
  quotaCredentialPolicy,
  quotaCredentialHintNames,
  quotaCredentialConfigured,
  normalizeOpencodeUsage,
  normalizeZaiCodingUsage,
  normalizeOpenRouterCredits,
  normalizeKimiBalance,
  normalizeSiliconFlowInfo,
  normalizeDeepseekBalance,
  normalizeStepfunBalance,
  unwrapXiaomiConsoleEnvelope,
  normalizeXiaomiTokenPlanUsage,
  fetchXiaomiTokenPlanUsage,
  stepfunWebIdFromToken,
  normalizeStepFunStepPlanUsage,
  fetchStepFunStepPlanUsage,
  normalizeCommandCodeQuota,
  fetchCommandCodeQuota,
  normalizeCodexRateLimit,
  normalizeGeminiBuckets,
  normalizeAntigravityModels,
  normalizeAntigravityQuotaSummary,
  unwrapCliproxyApiCallEnvelope,
  cliproxyFetchGuard,
  cliproxyPinHostFromBaseURL,
  safeCliproxyOrigin,
  cliproxyProjectFor,
  buildCliproxyAccountPlan,
  fetchCliproxyUsage,
  quotaErrorCode,
  sanitizeQuotaErrorDetail,
  quotaErrorDetailFromText,
  fetchProviderUsage,
  requestQuotaJson,
  createQuotaThrottle,
}

const DEFAULT_QUOTA_ROUTE_DEPS = {
  name: 'dsh-service',
  MAX_QUOTA_PROVIDER_NAME,
  MAX_QUOTA_RESET_CARDS,
  MAX_QUOTA_RESET_CARDS_PER_PROVIDER,
  MAX_QUOTA_RESET_CARD_ACCOUNT,
  canonicalResetCardExpiresAt,
  QUOTA_ADAPTER_BY_KIND,
  quotaCredentialConfigured,
  quotaCredentialHintNames,
  quotaProviderPaused,
  readQuotaProfiles,
  resolveQuotaKind,
}

export function createQuotaRoutes(options = {}) {
  const defined = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined))
  const {
    ctx,
    kickQuotaRefresh,
    quotaThrottle,
    refreshQuotaConfigCache,
    serializeQuotaConfigWrite,
    MAX_QUOTA_PROVIDER_NAME,
    MAX_QUOTA_RESET_CARDS,
    MAX_QUOTA_RESET_CARDS_PER_PROVIDER,
    MAX_QUOTA_RESET_CARD_ACCOUNT,
    canonicalResetCardExpiresAt,
    QUOTA_ADAPTER_BY_KIND,
    name,
    quotaCredentialConfigured,
    quotaCredentials,
    quotaCredentialHintNames,
    quotaProviderPaused,
    readQuotaProfiles,
    resolveQuotaKind,
    rpcTechnicalFailure,
    quotaQueryFailures,
  } = { ...DEFAULT_QUOTA_ROUTE_DEPS, ...defined }

  return {
    'quota': { feature: 'quotaLookup', handle: async (payload, rpcEndpoint) => {
      try {
        const providers = readQuotaProfiles(ctx.get('settings'), ctx.get('llm'))
        quotaThrottle.prune(new Set(providers.map((profile) => profile.name)))
        const config = await refreshQuotaConfigCache()
        const allResetCards = Array.isArray(config.resetCards) ? config.resetCards : []
        const resetCardsByProvider = new Map()
        for (const card of allResetCards) {
          const bucket = resetCardsByProvider.get(card.provider) ?? []
          bucket.push(card)
          resetCardsByProvider.set(card.provider, bucket)
        }
        const requestedProviders = Array.isArray(payload?.providers)
          ? new Set(payload.providers.filter((provider) => typeof provider === 'string' && provider.length <= MAX_QUOTA_PROVIDER_NAME))
          : null
        const refreshAll = payload?.scope === 'all' || requestedProviders === null
        // 凭据窗口的数据源：**已适配行一律附带**候选线索名的配置状态，不再以「未配置」为门槛——
        // 已保存的凭据（密钥轮换、换账号、填错想改）此前没有任何 GUI 修改入口（用户点名）。
        // describe 只回配置与否/来源/可写，绝不带值，且是内存查询；凭据服务缺席时省略字段，
        // 客户端随之隐藏入口、退回文案指引。
        const describeCredentialHints = async (kind, profile) => {
          const credentials = ctx.get('credentials')
          if (credentials === undefined || typeof credentials.describe !== 'function') return undefined
          const described = []
          for (const name of quotaCredentialHintNames(kind, profile)) {
            try {
              const info = await Promise.resolve(credentials.describe(name))
              described.push({
                name,
                configured: info?.configured === true,
                ...(typeof info?.source === 'string' ? { source: info.source } : {}),
                ...(info?.writable === false ? { writable: false } : {}),
              })
            } catch (_) {
              described.push({ name, configured: false })
            }
          }
          return described
        }
        const rows = []
        for (const profile of providers) {
          // kind 解析优先序：配置显式 kind > 配置 null（手动停用，永不外呼）> baseURL 自动推断。
          const { adapter, kind, kindSource } = resolveQuotaKind(config, profile)
          if (adapter === undefined || kind === undefined) {
            // 未适配（无 kind/已停用/白名单外且不可推断）：灰色行，宿主绝不主动外呼。
            rows.push({ provider: profile.name, displayName: profile.displayName, adapted: false })
            continue
          }
          // 某些自动识别 Adapter 在凭据未配置时应整行静默隐藏；可见性属于 Adapter 凭据策略，
          // index.js 只消费统一 policy，不再按 kind 写特例。显式适配仍照常显示填写入口。
          const credentialPolicy = adapter.credentialPolicy(profile)
          const paused = quotaProviderPaused(config, profile.name)
          const inspected = quotaCredentials === undefined ? undefined : await quotaCredentials.inspect(profile.name)
          const grant = inspected?.ok === true ? inspected.value : undefined
          const grantState = grant?.state
          // 暂停行豁免自动凭据门：暂停后凭据若失效，行被隐藏就再也点不到「恢复」或改凭据，
          // 只能手改配置文件——暂停状态本身必须保持可见、可配置。
          if (!paused && kindSource === 'auto' && credentialPolicy.autoVisibility === 'credential-gated'
            && (quotaCredentials === undefined ? !(await quotaCredentialConfigured(ctx, kind, profile)) : grantState === 'missing')) continue
          const providerResetCards = resetCardsByProvider.get(profile.name) ?? []
          const credentialHints = await describeCredentialHints(kind, profile)
          // 暂停：保留适配与全部配置（安全 pin/分母/重置卡/凭据入口），但不下发任何窗口或错误——
          // 旧客户端与圆环没有 enabled 概念，只能靠「没有窗口/错误」避免继续展示旧数据；
          // 同时不再 kick，暂停期间零上游请求。恢复后由下一次快照重新拉取（暂停时缓存已作废）。
          if (paused) {
            rows.push({
              provider: profile.name,
              displayName: profile.displayName,
              adapted: true,
              enabled: false,
              kind,
              ...(kindSource !== undefined ? { kindSource } : {}),
              status: 'ok',
              ...(providerResetCards.length > 0 ? { resetCards: providerResetCards } : {}),
              ...(credentialHints !== undefined ? { credentialHints } : {}),
              credentialEntryKey: credentialPolicy.entryKey,
              ...(grant !== undefined ? { grant } : {}),
              ...(typeof quotaAdapterUsageUrl(adapter) === 'string' && quotaAdapterUsageUrl(adapter) !== '' ? { usageUrl: quotaAdapterUsageUrl(adapter) } : {}),
              ...(() => {
                const caps = quotaAdapterRealmCaps(adapter, config?.realmCaps?.[profile.name])
                return caps === undefined ? {} : { realmCaps: caps }
              })(),
            })
            continue
          }
          // 未授权的渠道只展示授权入口：不 kick、不借首屏查询顺手取凭据或出网。
          if ((refreshAll || requestedProviders.has(profile.name)) && quotaCredentials !== undefined && grantState === 'granted') kickQuotaRefresh(profile, adapter, config)
          const view = quotaThrottle.view(profile.name)
          const windows = Array.isArray(view.windows) ? view.windows : []
          // 「凭据类」错误 = 填/换一份凭据就能恢复的状态，客户端按 unconfigured 渲染填写表单。
          // credential-rejected（v0.29 修复）：Cookie/key 被上游拒绝时恰恰最需要重新填入——
          // 漏掉它会把卡片锁死在错误态，用户找不到任何入口（GUI 反馈「失效后无法再次填入」）。
          const credentialClass = view.lastError === 'credential-missing' || view.lastError === 'no-base-url' || view.lastError === 'credentials-unavailable' || view.lastError === 'credential-rejected'
          rows.push({
            provider: profile.name,
            displayName: profile.displayName,
            adapted: true,
            enabled: true,
            kind,
            ...(kindSource !== undefined ? { kindSource } : {}),
            refreshing: view.refreshing,
            status: grantState === 'required' && windows.length === 0 && !view.refreshing ? 'authorization-required' : grantState === 'missing' && windows.length === 0 && !view.refreshing ? 'unconfigured' : credentialClass && !view.refreshing ? 'unconfigured' : view.lastError !== undefined && windows.length === 0 ? 'error' : 'ok',
            ...(grant !== undefined ? { grant } : {}),
            ...(grantState === 'missing' && windows.length === 0 && !view.refreshing && view.lastError === undefined ? { errorCode: 'credential-missing' } : {}),
            ...(windows.length > 0 ? { windows, fetchedAt: view.fetchedAt } : {}),
            ...(view.lastError !== undefined ? { errorCode: view.lastError } : {}),
            ...(view.lastErrorDetail !== undefined ? { errorDetail: view.lastErrorDetail } : {}),
            ...(view.lastErrorEndpoint !== undefined ? { errorEndpoint: view.lastErrorEndpoint } : {}),
            ...(view.lastErrorAccount !== undefined ? { errorAccount: view.lastErrorAccount } : {}),
            nextAllowedAt: view.nextAllowedAt,
            // 确定性失败后的手动模式：客户端据此把「{time} 后可重试」换成「自动重试已暂停」。
            ...(view.manualOnly === true ? { manualOnly: true } : {}),
            ...(providerResetCards.length > 0 ? { resetCards: providerResetCards } : {}),
            ...(credentialHints !== undefined ? { credentialHints } : {}),
            // 凭据入口语义由 Adapter policy 下发稳定键，客户端只负责本地化，不再对 kind 重复分支。
            credentialEntryKey: adapter.credentialPolicy(profile).entryKey,
            // 官网用户页余额网址由具体 Adapter 持有（宿主常量白名单；无则缺省）。
            ...(typeof quotaAdapterUsageUrl(adapter) === 'string' && quotaAdapterUsageUrl(adapter) !== '' ? { usageUrl: quotaAdapterUsageUrl(adapter) } : {}),
            // 油表分母（默认 + 配置覆盖）：只有声明了默认值的 Adapter 才有，客户端据此渲染
            // 「每日模型量」输入框；未声明的渠道不下发，UI 自然不出现这块。
            ...(() => {
              const caps = quotaAdapterRealmCaps(adapter, config?.realmCaps?.[profile.name])
              return caps === undefined ? {} : { realmCaps: caps }
            })(),
          })
        }
        return { ok: true, value: { providers: rows, serverTime: Date.now() } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'quota-refresh': { feature: 'quotaLookup', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        // 手动重试/连接入口：provider 过白名单且 kind 已适配；这是「确定性失败转手动模式」之后
        // 唯一还能打上游的路径（kick 带 manual 标记，跳过手动模式与退避/TTL/间隔三道闸）。
        // 单飞仍生效（在途时本次点击为 no-op）；只受不可绕过的手动冷却约束；上游结果经后续
        // quota 快照带出，不在此等待。
        const providerName = typeof payload?.provider === 'string' ? payload.provider : ''
        const profile = readQuotaProfiles(ctx.get('settings'), ctx.get('llm')).find((candidate) => candidate.name === providerName)
        if (profile === undefined) return { ok: false, error: 'unknown-provider' }
        const config = await refreshQuotaConfigCache()
        const { adapter } = resolveQuotaKind(config, profile)
        if (adapter === undefined) return { ok: false, error: 'not-adapted' }
        // 暂停即不出网：手动连接也不例外（恢复查询后按钮才可用）。放在 force 之前，
        // 不消耗手动冷却，避免用户恢复后立刻点刷新却被「刚刚」拦住。
        if (quotaProviderPaused(config, providerName)) return { ok: false, error: 'quota-paused' }
        if (quotaCredentials === undefined) return { ok: false, error: 'grant-store-unavailable' }
        const inspected = await quotaCredentials.inspect(providerName)
        if (inspected?.ok === true && inspected.value.state !== 'granted') {
          return { ok: false, error: inspected.value.state === 'required' ? 'grant-required' : 'credential-missing' }
        }
        const forced = quotaThrottle.force(providerName)
        if (!forced.ok) {
          if (forced.reason === 'inflight') return { ok: true }
          return { ok: false, error: 'refresh-cooldown', nextAllowedAt: forced.nextAllowedAt }
        }
        // 只有通过 force 接受、真正发起的手动查询才进入连续失败计数。缓存命中、单飞/冷却拒绝
        // 在上方已经返回；自动 quota 快照不调用 begin。结果由宿主 settle 包装器配对。
        quotaQueryFailures?.begin(providerName)
        try {
          kickQuotaRefresh(profile, adapter, config, { manual: true })
        } catch (error) {
          quotaQueryFailures?.cancelPending(providerName)
          throw error
        }
        return { ok: true }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'quota-config': { feature: 'quotaLookup', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        const providerName = typeof payload?.provider === 'string' ? payload.provider : ''
        // 三种写法，语义对齐配置文件解析（显式 kind > 显式 null 停用 > 自动推断）：
        // {clear:true} 删掉覆盖键回退自动推断；{kind:null} 存显式停用（baseURL 可推断也不外呼）；{kind:<name>} 指定适配。
        const profileForProvider = readQuotaProfiles(ctx.get('settings'), ctx.get('llm')).find((candidate) => candidate.name === providerName)
        if (profileForProvider === undefined) return { ok: false, error: 'unknown-provider' }
        // 暂停开关是独立字段：{provider, enabled:boolean}，与改适配（kind/clear）互斥——
        // 同一请求里混用无法判定「保留 adapter 但暂停」的语义，直接拒绝。严格布尔，
        // 只接受宿主清单里**已适配**的渠道（未适配行没有可暂停的查询）。
        const hasEnabled = payload !== null && typeof payload === 'object' && Object.prototype.hasOwnProperty.call(payload, 'enabled')
        if (hasEnabled) {
          if (Object.prototype.hasOwnProperty.call(payload, 'kind') || Object.prototype.hasOwnProperty.call(payload, 'clear')) {
            return { ok: false, error: 'conflicting-fields' }
          }
          if (typeof payload.enabled !== 'boolean') return { ok: false, error: 'invalid-enabled' }
          const enabled = payload.enabled
          const result = await serializeQuotaConfigWrite(async (config) => {
            const { adapter } = resolveQuotaKind(config, profileForProvider)
            if (adapter === undefined) return { save: false, value: { ok: false, error: 'not-adapted' } }
            if (enabled) delete config.paused[providerName]
            else config.paused[providerName] = true
            // 切换暂停态即作废旧窗口/旧错误：旧客户端与圆环只看缓存字段，不清就会显示过期数据。
            quotaThrottle.forget(providerName)
            return { value: { ok: true } }
          })
          if (result?.ok === true && quotaCredentials !== undefined) quotaCredentials.reconcile(providerName, await refreshQuotaConfigCache())
          return result
        }
        const result = await serializeQuotaConfigWrite(async (config) => {
          const previousKind = resolveQuotaKind(config, profileForProvider).kind
          if (payload?.clear === true) {
            delete config.kinds[providerName]
            delete config.allowedHosts[providerName]
          } else {
            const kind = payload?.kind
            const adapter = kind === null ? undefined : QUOTA_ADAPTER_BY_KIND.get(kind)
            if (kind !== null && adapter === undefined) return { save: false, value: { ok: false, error: 'unknown-kind' } }
            if (adapter === undefined) {
              // 显式停用不保留任何 Adapter 私有安全状态。
              delete config.allowedHosts[providerName]
            } else {
              // 配置校验/钉住派生由具体 Adapter 决定；index.js 只应用统一结果。
              const prepared = prepareQuotaAdapterConfig(adapter, profileForProvider)
              if (prepared.ok !== true) return { save: false, value: { ok: false, error: prepared.error } }
              if (Array.isArray(prepared.allowedHosts) && prepared.allowedHosts.length > 0) {
                config.allowedHosts[providerName] = [...prepared.allowedHosts]
              } else {
                delete config.allowedHosts[providerName]
              }
            }
            config.kinds[providerName] = kind
            // 删除卡片（显式停用）同时清掉暂停状态：以后通过「手动适配」重新添加时默认启用。
            if (kind === null) delete config.paused[providerName]
          }
          // 适配变更即清闸（v0.29 用户反馈：填完凭据/改完类型就该立刻重试，不继承旧失败的退避）。
          // 删除（显式 null）还要作废旧窗口/旧错误：适配已不存在，缓存只会让旧客户端、圆环与
          // 子代理额度闸继续展示/消费已删渠道的数据，故用 forget 而非 resetGates。
          if (payload?.clear !== true && payload?.kind === null) quotaThrottle.forget(providerName)
          else quotaThrottle.resetGates(providerName)
          // 适配协议改变会改变凭据格式（API Key/Cookie/Token）；旧专用引用必须清掉重新配置/授权。
          if (resolveQuotaKind(config, profileForProvider).kind !== previousKind && config.credentialRefs !== undefined) {
            delete config.credentialRefs[providerName]
          }
          return { value: { ok: true } }
        })
        if (result?.ok === true && quotaCredentials !== undefined) quotaCredentials.reconcile(providerName, await refreshQuotaConfigCache())
        return result
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'quota-realm-caps': { feature: 'quotaLookup', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        // 油表分母的 provider 级覆盖：{provider, caps:{realm: tokens}} 写入，{clear:true} 恢复默认。
        // 只接受已适配且**声明了默认分母**的 Adapter——其它渠道写进来
        // 也没有消费者，反而会污染配置文件。provider 必须来自宿主自己的渠道清单。
        const providerName = typeof payload?.provider === 'string' ? payload.provider : ''
        const profileForProvider = readQuotaProfiles(ctx.get('settings'), ctx.get('llm')).find((candidate) => candidate.name === providerName)
        if (profileForProvider === undefined) return { ok: false, error: 'unknown-provider' }
        const config = await refreshQuotaConfigCache()
        const { adapter } = resolveQuotaKind(config, profileForProvider)
        if (adapter === undefined) return { ok: false, error: 'not-adapted' }
        if (quotaAdapterRealmCaps(adapter, {}) === undefined) return { ok: false, error: 'realm-caps-unsupported' }
        let nextCaps = {}
        if (payload?.clear !== true) {
          nextCaps = sanitizeRealmCaps(payload?.caps)
          if (Object.keys(nextCaps).length === 0) return { ok: false, error: 'invalid-caps' }
        }
        return await serializeQuotaConfigWrite(async (draft) => {
          if (Object.keys(nextCaps).length === 0) delete draft.realmCaps[providerName]
          else draft.realmCaps[providerName] = nextCaps
          // 分母变了，缓存里的窗口还是旧口径：清闸让客户端随后那次手动刷新真的打上游重算。
          quotaThrottle.resetGates(providerName)
          return { value: { ok: true, value: { realmCaps: nextCaps } } }
        })
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'quota-credential-set': { feature: 'quotaLookup', audit: true, handle: payload => quotaCredentials === undefined ? { ok: false, error: 'grant-store-unavailable' } : quotaCredentials.setCredential(payload) },
    'quota-credential-unset': { feature: 'quotaLookup', audit: true, handle: payload => quotaCredentials === undefined ? { ok: false, error: 'grant-store-unavailable' } : quotaCredentials.unsetCredential(payload) },
    'quota-grant': { feature: 'quotaLookup', audit: true, handle: payload => quotaCredentials === undefined ? { ok: false, error: 'grant-store-unavailable' } : quotaCredentials.grant(payload) },
    'quota-grant-revoke': { feature: 'quotaLookup', audit: true, handle: payload => quotaCredentials === undefined ? { ok: false, error: 'grant-store-unavailable' } : quotaCredentials.grantRevoke(payload) },
    'quota-reset-card': { feature: 'quotaLookup', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        // 手录重置卡（v0.19 过渡方案；v0.20 免次数、每 provider 可多条）的面板写入口：
        // provider 过宿主清单白名单；{remove:true,id} 删除宿主下发 id 对应的那一条，
        // 其余载荷为追加一条（label/expiresAt 截断限长），单 provider 上限 10 条防配置膨胀。
        // v1.9.1：可带 account（CLIProxyAPI 多账号细分）——同一 provider 下按账号分别记事。
        // 与 label 同等对待：只是随卡存下的展示标识，截断限长，绝不进命令/路径/URL，
        // 因而无需（也不能）对着上游清单做白名单校验——那会在写路径上引入一次外呼。
        const providerName = typeof payload?.provider === 'string' ? payload.provider : ''
        if (!readQuotaProfiles(ctx.get('settings'), ctx.get('llm')).some((candidate) => candidate.name === providerName)) {
          return { ok: false, error: 'unknown-provider' }
        }
        const accountName = typeof payload?.account === 'string' && payload.account.trim() !== ''
          ? payload.account.trim().slice(0, MAX_QUOTA_RESET_CARD_ACCOUNT)
          : ''
        return await serializeQuotaConfigWrite(async (config) => {
          const allCards = Array.isArray(config.resetCards) ? config.resetCards : []
          if (payload?.remove === true) {
            const cardId = typeof payload?.id === 'string' ? payload.id : ''
            // 删除按 id 精确定位（同 provider 下 id 唯一），account 不参与匹配。
            config.resetCards = allCards.filter((card) => !(card.provider === providerName && card.id === cardId))
          } else {
            if (allCards.length >= MAX_QUOTA_RESET_CARDS || allCards.filter((card) => card.provider === providerName).length >= MAX_QUOTA_RESET_CARDS_PER_PROVIDER) {
              return { save: false, value: { ok: false, error: 'too-many-cards' } }
            }
            const card = { id: `rc-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`, provider: providerName }
            if (accountName !== '') card.account = accountName
            if (typeof payload?.label === 'string' && payload.label.trim() !== '') card.label = payload.label.trim().slice(0, 40)
            // 新客户端发送按目标日期解析的 ISO；存量客户端裸串按请求时区固化，不能依赖宿主时区。
            // 缺少时区信息或无法解析时保留原文，不做无依据的改写。
            if (typeof payload?.expiresAt === 'string' && payload.expiresAt.trim() !== '') {
              card.expiresAt = String(canonicalResetCardExpiresAt(
                payload.expiresAt.trim(),
                payload?.timezoneOffsetMinutes,
                payload?.timeZone,
              )).slice(0, 32)
            }
            config.resetCards = [...allCards, card]
          }
          return { value: { ok: true } }
        })
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
  }
}
