// Host half of @gehennawu/dsh-service
// 「服务控制」：版本信息 + 检查更新 + 一键重启 dsh web
import { AsyncLocalStorage } from 'node:async_hooks'
import { execFile } from 'node:child_process'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { Buffer } from 'node:buffer'
import { constants as fsConstants, existsSync, readFileSync, realpathSync } from 'node:fs'
import { access, chmod, cp, link, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, statfs, unlink, writeFile } from 'node:fs/promises'
import { cpus, freemem, homedir, loadavg, totalmem, uptime } from 'node:os'
import { BlockList } from 'node:net'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import https from 'node:https'
import { brotliCompress, constants as zlibConstants, gzip, zstdCompress } from 'node:zlib'
import { promisify } from 'node:util'
import { ServerResponse as NodeServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { classifyUpdateNetworkError, createUpdateNetworkTracker } from './update-network.js'
import { createSkillFailureMonitor } from './overview-skills.js'
import { createSubagentRouteInspector } from './overview-route.js'
import { createOverviewAuthTracker } from './overview-auth.js'
import { createScheduleFailureMonitor } from './overview-schedule.js'
import { createIncompatiblePluginMonitor } from './overview-incompatible.js'
import { createQuotaQueryFailureTracker, observeQuotaThrottle } from './overview-quota.js'
import { createUsageSyncFailureMonitor } from './overview-usage.js'
import { normalizeAlertLimits } from './overview-policy.js'

const GIT_ACTIVITY_CACHE_MS = 60 * 1000
const GIT_ACTIVITY_CACHE_MAX = 16
const GIT_ACTIVITY_TIMEOUT_MS = 5000
const GIT_ACTIVITY_MAX_BUFFER = 8 * 1024 * 1024
const gitExecFile = promisify(execFile)

function normalizeGitActivityOffsetMinutes(value) {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? Math.max(-840, Math.min(840, numeric)) : 0
}

function gitLocalDayKey(ms, offsetMinutes = 0) {
  const offset = normalizeGitActivityOffsetMinutes(offsetMinutes)
  const shifted = new Date(ms - offset * 60000)
  const y = shifted.getUTCFullYear()
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const d = String(shifted.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function parseGitActivityQuery(payload = {}, now = Date.now()) {
  const stamp = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const offsetMinutes = normalizeGitActivityOffsetMinutes(payload?.timezoneOffsetMinutes)
  const todayKey = gitLocalDayKey(stamp, offsetMinutes)
  const currentYear = Number(todayKey.slice(0, 4))
  const rawYear = Number(payload?.year)
  const year = Number.isInteger(rawYear) && rawYear >= 1970 && rawYear <= currentYear ? rawYear : currentYear
  return { now: stamp, offsetMinutes, todayKey, currentYear, year }
}

function gitRepoDisplayName(commonDir, fallbackPath, workspaceTitle) {
  const cleanCommon = typeof commonDir === 'string' ? commonDir.replace(/[\\/]+$/, '') : ''
  if (cleanCommon !== '') {
    const base = basename(cleanCommon)
    if (base === '.git') {
      const parent = basename(dirname(cleanCommon))
      if (parent !== '') return parent
    } else if (base !== '') {
      return base
    }
  }
  const title = typeof workspaceTitle === 'string' ? workspaceTitle.trim() : ''
  if (title !== '') return title
  return basename(fallbackPath) || fallbackPath
}

async function collectGitActivity(ctx, options = {}) {
  const query = parseGitActivityQuery(options, options.now === undefined ? Date.now() : options.now)
  const { now, offsetMinutes, todayKey, currentYear, year: targetYear } = query
  const startKey = `${targetYear}-01-01`
  const endKey = targetYear === currentYear ? todayKey : `${targetYear}-12-31`
  const workspaceRegistry = ctx.get('workspaceRegistry')
  const workspaces = workspaceRegistry?.list?.() ?? []
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  const execOpts = { timeout: GIT_ACTIVITY_TIMEOUT_MS, maxBuffer: GIT_ACTIVITY_MAX_BUFFER, windowsHide: true, env }
  const seenCommonDirs = new Set()
  const seenPaths = new Set()
  const yearSet = new Set([currentYear, targetYear])
  const repos = []
  const days = {}
  let gitAvailable = true

  for (const ws of workspaces) {
    const wsPath = workspaceDirectory(workspaceRegistry, ws)
    if (wsPath === undefined || seenPaths.has(wsPath)) continue
    seenPaths.add(wsPath)
    if (!existsSync(wsPath)) continue
    let commonDirRaw = ''
    try {
      const res = await gitExecFile('git', ['-C', wsPath, 'rev-parse', '--git-common-dir'], execOpts)
      commonDirRaw = String(res?.stdout ?? '').trim()
    } catch (error) {
      if (error?.code === 'ENOENT') { gitAvailable = false; break }
      continue
    }
    if (commonDirRaw === '') continue
    const commonDir = resolve(wsPath, commonDirRaw)
    if (seenCommonDirs.has(commonDir)) continue
    seenCommonDirs.add(commonDir)
    const repoId = createHash('sha1').update(commonDir).digest('hex').slice(0, 10)
    const repoName = gitRepoDisplayName(commonDir, wsPath, ws?.title)
    let logOut = ''
    try {
      const res = await gitExecFile('git', ['-C', wsPath, 'log', '--branches', '--format=%at'], execOpts)
      logOut = String(res?.stdout ?? '')
    } catch (error) {
      if (error?.code === 'ENOENT') { gitAvailable = false; break }
      continue
    }
    let repoTotal = 0
    if (logOut !== '') {
      const lines = logOut.split('\n')
      for (let i = 0; i < lines.length; i += 1) {
        const raw = lines[i].trim()
        if (raw === '') continue
        const sec = Number(raw)
        if (!Number.isFinite(sec) || sec <= 0) continue
        const dayKey = gitLocalDayKey(sec * 1000, offsetMinutes)
        const y = Number(dayKey.slice(0, 4))
        if (y >= 1970 && y <= currentYear) yearSet.add(y)
        if (dayKey < startKey || dayKey > endKey) continue
        let bucket = days[dayKey]
        if (bucket === undefined) {
          bucket = { total: 0, repos: {} }
          days[dayKey] = bucket
        }
        bucket.total += 1
        bucket.repos[repoId] = (bucket.repos[repoId] || 0) + 1
        repoTotal += 1
      }
    }
    if (repoTotal > 0 || targetYear === currentYear) {
      repos.push({ id: repoId, name: repoName, commits: repoTotal })
    }
  }

  repos.sort((a, b) => b.commits - a.commits || a.name.localeCompare(b.name))
  const years = Array.from(yearSet).sort((a, b) => b - a).slice(0, 10)
  return { generatedAt: now, available: gitAvailable, year: targetYear, years, repos, days }
}
import z from '@deepseek-ai/schemastery'
import { runAcl, inspectCredential, repairCredential, windowsPermissionRisks } from './windows-acl.js'
import { createBackupIntegrity } from './backup-integrity.js'
import { createSkillsRoutes } from './skill-routes.js'
import { createSessionsRoutes, sessionOperationState } from './session-routes.js'
import { createQuotaRoutes } from './quota-routes.js'
import { createSubagentRoutes } from './subagent-routes.js'
import { createMainModelFallback } from './main-model-fallback.js'
import { listenRequestFailure, detectPreferredRequestEventMode } from './request-failure.js'
import { collectCompatSelfCheck } from './compat-self-check.js'
import { createBackupRoutes } from './backup-routes.js'
import { createCleanupRoutes } from './cleanup-routes.js'
import { createScanCoordinator } from './scan-coordinator.js'
import { createProjectRoutes } from './project-space.js'
import { workspaceDirectory } from './workspace-directory.js'
import { createSpaceCleanup } from './space-cleanup.js'
import { createModelConfigRoutes } from './model-config-routes.js'
import { createProviderAvailability, installProviderAvailability } from './provider-availability.js'
import { createWorkbenchStore, loadPiAiCatalog } from './model-workbench.js'
import {
  WORKBENCH_SIDECAR_VERSION,
  applySuggestions,
  applyUndo,
  arbitrateModelSuggestions,
  buildPiAiIndex,
  abilityPatch,
  consensusFields,
  createFreshnessManager,
  deriveKeyRefFor,
  diffModelLists,
  emptyWorkbenchSidecar,
  fetchModelsProbe,
  hostnameOf,
  indexModelParamsDev,
  isPrivateIpAddress,
  loadModelParamsSnapshot,
  loadWorkbenchSidecar,
  modelParamsCandidates,
  modelParamsDevEfforts,
  modelPatchFromPiAi,
  openRouterModelFacts,
  openRouterVerifySource,
  pickOpenRouterMatch,
  modelsProbeLookup,
  normalizeBaseURLForMatch,
  parseModelListing,
  probeBaseURLCheck,
  profileFingerprint,
  readLlmProfiles,
  saveModelParamsSnapshot,
  saveWorkbenchSidecar,
  selfCheckModelsPatch,
  suggestRouteId,
  suggestionId,
  undoPreviewModels,
} from './model-workbench.js'
import { collectPluginHealth, pluginCheckItem, restartPluginEntry, summarizePluginFailures } from './plugin-health.js'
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
const name = 'dsh-service'
// 插件硬依赖仅 connection。0.1.5-rc.1 官方在 connection.rpc.handle 中误加了
// owner.webServer 直接访问（见 ensureConnectionRpcWebServerSeam 防御补丁）；
// 补丁已通过 target.get('webServer') 消除属性守卫拦截，故无需将 webServer 提升为硬依赖，
// 保持其为纯可选服务（仅用于 /healthz、备份下载及 RPC 路由承载）。
const inject = ['connection']
const DSH_PACKAGE = '@deepseek-ai/dsh'
const PLUGIN_PACKAGE = '@gehennawu/dsh-service'
const SETTINGS_NAMESPACE = 'dsh-service'
const DEFAULT_FEATURE_SETTINGS = Object.freeze({
  healthDiagnostics: true,
  modelUsage: true,
  quotaLookup: true,
  backupMaintenance: true,
  spaceCleanup: true,
  // 概览「仓库提交活跃度」卡独立开关；默认开保持升级前行为，关闭后隐藏卡片并拒绝宿主统计请求。
  gitActivity: true,
  taskNotifications: true,
  healthz: true,
  skillManager: true,
  subagentRoute: true,
  mainModelFallback: true,
  // v1.2：输入框底部常驻子代理模型累计行（独立于路由功能，可在子代理页单独关闭）。
  subagentModelsDock: true,
  // v0.31 用户点名：移动端适配默认改为关闭（需要时到插件配置卡打开）。
  mobileAdaptation: false,
  // v0.35：会话管理（查看/导出/归档/搜索/删除）。
  sessionManager: true,
  // v1.6 用户点名：官方右栏文件预览的「编辑」档位（写盘走会话沙箱 + 版本守卫）。
  fileEditor: true,
  // v1.8 新增：composer 模型按钮显示厂家/渠道图标（宽态加在模型名前，
  // 窄态替换官方默认图标；未适配渠道保留官方默认图标）。
  modelProviderIcons: true,
  // v1.10 新增：模型配置工作台（供应商与模型 / 子代理路由），写路径经两段式确认。
  modelCatalog: true,
  // v2.3（P1）：运维面板的侧栏独立页面。默认开启，可在插件配置里关闭。
  sidebarPanel: true,
})
/** 标记为「可热更新」的 Config 字段（0.1.7-alpha.1 的表单与原地热更新以此为准）。 */
const volatileField = (schema) => (typeof schema?.extra === 'function' ? schema.extra('volatile', true) : schema)
/** 特性开关字段表：以 DEFAULT_FEATURE_SETTINGS 为唯一事实源，两条设置协议各自据此建 schema，
 * 默认值不可能与运行期默认表漂移。 */
const buildFeatureSettingsSchema = (wrapField) => z.object(Object.fromEntries(
  Object.entries(DEFAULT_FEATURE_SETTINGS).map(([key, fallback]) => [key, wrapField(z.boolean().default(fallback))]),
))
/** 0.1.7-alpha.1 的插件 Config schema：字段声明 volatile，宿主据此原地提交新值 + 发
 * 实例局部的 `loader/volatile-update`，开关改动无需重启插件。 */
const FeatureSettingsSchema = buildFeatureSettingsSchema(volatileField)
/** 0.1.5~0.1.6 的 settings 命名空间 schema：**字段必须是普通值，绝不能带 volatile**。
 *
 * 该版本的设置面是 `settings.register` → `describe()` → 客户端 `settingsScope`，整条链路
 * 走 JSON 过线；而 volatile 字段解析出来是「不带自身可枚举数据的引用对象」，序列化即 `{}`。
 * 官方客户端 `SettingsScopeController.decode()` 会用回填的 schema 校验该值，`{}` 必然不合格，
 * 于是快照永远停在 `status='loading'`：开关全部 disabled、值退回 schema 默认（真机上表现为
 * 「所有开关变灰、点不动，且与 settings.yaml 里的实际值不符」）。故本协议另建普通 schema。 */
const FeatureSettingsSectionSchema = buildFeatureSettingsSchema((schema) => schema)
const NPM_REGISTRY = 'https://registry.npmjs.org/'
// registry 两个数据源的响应上界分开设：dist-tags 路由只该回几百字节（实测 67 B），保留原
// 256 KiB 已经极宽；完整 packument 是兜底路由、天生大——@deepseek-ai/dsh 2026-10-24 已
// 267,842 B，若与 dist-tags 共用 256 KiB，这条兜底对 DSH 永远走不通、等于死代码。按实测
// ~11 KB/版本的增长，4 MiB 够再用两年以上，同时仍是硬边界（内存占用与 10s 超时都有界）。
const MAX_NPM_DIST_TAGS_BYTES = 256 * 1024
const MAX_NPM_PACKUMENT_BYTES = 4 * 1024 * 1024
// 「本次更新内容」：release 正文由宿主抓取后按纯文本下发，客户端就地渲染。
// 目标仓库与路径段是宿主常量（浏览器不参与拼装），版本段只接受 semver 字符集——
// GitHub 对 HTML 响应统一 `x-frame-options: deny`，iframe 载体（官方右栏浏览器 tab）
// 永远拿不到正文，只能由宿主绕过 iframe 取数据。
const GITHUB_API = 'https://api.github.com'
const RELEASE_REPOS = Object.freeze({ dsh: 'deepseek-ai/DeepSeek-Harness', plugin: 'gehennawu/dsh-service' })
const MAX_RELEASE_RESPONSE_BYTES = 512 * 1024
const MAX_RELEASE_NOTES_CHARS = 20000
const RELEASE_TAG_VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/
const MAX_BACKUP_TRANSFER_BYTES = 256 * 1024 * 1024
const MAX_BACKUP_COMPRESSED_BYTES = 512 * 1024 * 1024
const MAX_BACKUP_ESTIMATE_ENTRIES = 200000
const BACKUP_ESTIMATE_TAR_ENTRY_OVERHEAD_BYTES = 2048
const BACKUP_CONFIG_FILES = Object.freeze(['settings.yaml', 'cordis.patch.yml', 'AGENTS.md', 'dsh-service-config.json'])
const BACKUP_PROFILE_FILES = Object.freeze(['package.json', 'cordis.patch.yml'])
const BACKUP_STORAGE_FILES = Object.freeze(['workspace.json', 'schedule.json'])
const MAX_STORAGE_META_READ_BYTES = 8 * 1024 * 1024
const instanceId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
const backupIdSecret = randomBytes(32)
// 归档命名：`dsh-backup-<UTC 时间戳>[-dsh<备份时的 DSH 版本>].tar.gz`。版本段是可选的，
// 老版本插件所出的归档（无版本段）与「版本号读不出来」两种情形共用同一条无版本写法，
// 因此正则必须同时接受两形——否则旧归档会从列表里消失、导入也会被当成非法文件名。
// 版本段 = 至少含一个数字的 semver 形串（`0.1.7-rc.1` 一类），长度封顶 64、首字符为
// 字母或数字：既避免 `..` 之类的路径把戏，也把「读不出运行版本」的哨兵值 `unknown`
// 挡在门外——少了「必须含数字」这一条，未解析出 DSH 包的宿主会写出 `-dshunknown`。
const BACKUP_VERSION_RE = /^(?=.*[0-9])[0-9A-Za-z][0-9A-Za-z.-]{0,63}$/
// BACKUP_NAME 的版本捕获组必须与 BACKUP_VERSION_RE 同源：两处各写一遍，迟早出现
// 「写得出的名字解析不回来」。由 .source 派生，单一事实源。
const BACKUP_VERSION_PATTERN = BACKUP_VERSION_RE.source.slice(1, -1)
// 版本段后必须紧跟扩展名：`(?=...)` 里的「必须含数字」同理不能丢。
const BACKUP_NAME = new RegExp(`^dsh-backup-\\d{8}-\\d{6}(?:-dsh(${BACKUP_VERSION_PATTERN}))?\\.tar\\.gz$`)
// 归档内元数据：唯一权威的「备份时」事实。文件名里的版本段是它的廉价镜像，供列表
// 零成本展示（列表只 stat 文件，绝不为了显示版本号去解压每个归档）。
// 路径常量与备份完整性侧（backup-integrity.js 的 META_PATH）必须逐字一致，否则
// 「自己写的归档自己不认」——两边各有测试钉住同一串。
const BACKUP_META_DIR = 'meta'
const BACKUP_META_FILE = 'backup.json'
const BACKUP_META_VERSION = 1
const USAGE_INDEX_VERSION = 7
// 深度权限检查的并发度：每个条目两次系统调用，12 路足以把 14 s 的等待压到秒级，
// 又不至于把瞬时 fd 占用抬得太高。
const DEEP_CHECK_CONCURRENCY = 12
const USAGE_INDEX_FILE = 'dsh-service-usage-index.json'
// 迁移发生在加载期（不落盘）；首个成功刷新必须把版本升级写回，否则每次启动都要再迁移。
const migratedUsageIndexes = new WeakSet()
// 桶口径已对齐（= 当前折叠口径）的最低索引版本：口径在 v5 定稿，v5/v6 的折叠函数与当前
// **逐字节相同**（v6 只加了 detached / failedSessions 记账字段），故加载 v5 及以后的桶可
// 直接沿用；**低于它的必须重折**（v4 及更早把「无 usage 的步骤」也计为步骤）。
// 反向写法（「非当前版本就重折」「不在已知表里就重折」）会把纯记账升版当成口径变更：
// v5→v6 那次折叠函数一字未改，却把全部会话拖进全量重读，旧日志读不动时就变成每次刷新都
// 重读重报（真机 132 会话全量重读、44 个误报——它们 revision 未变，本可安全跳过）。
// 新增索引版本号时**无需**改动本常量：新版本默认落在「已对齐」一侧。
const USAGE_FOLD_ALIGNED_FROM_INDEX_VERSION = 5
// 报错滚动窗口：一个常量同时约束「折叠时是否收录」（recentErrorTime）、「出参前修剪」
// （publicUsage）与「落盘前修剪」（refreshUsageIndex），三者必须一致，否则会出现
// 收录了却被下一轮清掉的半衰状态。窗口只影响报错计数，与永久保留的用量无关。
const USAGE_ERROR_WINDOW_MS = 48 * 60 * 60 * 1000
// 官方右栏文件编辑（v1.6 用户点名）：浏览器只送资源地址，宿主解析会话后按 ctx.fs +
// sandboxPolicy 读写；单文件上限双向生效（读取、保存、撤销通道都受它约束）。
const FILE_RESOURCE_PREFIX = 'dsh-resource://file/session/'
const FILE_EDITOR_MAX_BYTES = 2 * 1024 * 1024

// 技能管理（v0.22）：来源 rank 表复制自 @deepseek-ai/dsh-skill-filesystem 0.1.1-rc.2
// 常量，只用于展示与同名遮蔽判定；官方升级改值时此处同步。
const SKILL_SOURCE_RANK = Object.freeze({ 'project-dsh': 100, 'project-agents': 200, custom: 300, 'user-dsh': 400, 'user-agents': 500, bundled: 600 })
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SKILLS_INDEX_VERSION = 2
const SKILLS_INDEX_FILE = 'dsh-service-skills-index.json'
const MAX_SKILL_FILE_BYTES = 512 * 1024
const SKILL_DESCRIBE_TIMEOUT_MS = 90 * 1000
const SKILL_DESCRIBE_MAX_TOKENS = 2000
const SKILL_DESCRIBE_ATTEMPTS = 3
const SKILL_DESCRIPTION_MAX_CHARS = 200
const SKILL_USAGE_MAX_CHARS = 300
const skillsIdSecret = randomBytes(32)
// 官方解析器整条剔除的 legacy 调用键 → 规范键与语义换算。invert:true 表示 legacy 真值
// 等价规范键「不写行」（如 modelInvocable:true ≡ 无 disable-model-invocation）。
const SKILL_LEGACY_KEYS = {
  disableModelInvocation: { canonical: 'disable-model-invocation', invert: false },
  modelInvocable: { canonical: 'disable-model-invocation', invert: true },
  userInvocable: { canonical: 'user-invocable', invert: true },
}

// 已删除会话的插件侧记录（官方无删除 API）：删除 = 删会话目录 + 记此清单，
// 供「已删除」筛选展示与归档视图过滤死条目；不存内容、不可恢复。
const SESSIONS_DELETED_VERSION = 1
const SESSIONS_DELETED_FILE = 'dsh-service-sessions-deleted.json'
const SESSIONS_VIEW_PAGE_SIZE = 100
// v0.37 搜索命中窗口：center 模式围绕命中 seq 前后各取 N 条（直接切片已缓存快照，不另 readEvent）。
const SESSIONS_VIEW_CONTEXT = 15
const SESSIONS_SEARCH_PER_SESSION_LIMIT = 5
const SESSIONS_SEARCH_TOTAL_LIMIT = 50
const SESSIONS_SEARCH_INDEX_LIMIT = 20
const SESSIONS_DELETE_PLAN_TTL_MS = 5 * 60 * 1000
// sessions-bytes 宿主缓存（v0.36 懒加载：去掉「—」占位、行体积按需拉取）：apply() 状态，
// 宿主不重启就在，浏览器刷新/面板重开直接命中不重扫。
const SESSIONS_BYTES_TTL_MS = 5 * 60 * 1000
const SESSIONS_BYTES_MAX_IDS = 200
const SESSIONS_BYTES_MAX_ENTRIES = 1000
// 详情快照缓存（v0.36 查看渲染优化）：live 会话 30s 后重读保新鲜，冷会话长期复用至槽位失效/删除。
const SESSIONS_VIEW_LIVE_TTL_MS = 30 * 1000
// 会话标题缓存（v1.1.3 列表加载优化）：0.1.2-alpha.3 的 readTitleSnapshots 经 SessionCorpus.
// projectMany → persistence.inspect 对每个冷会话全量解析整份 JSONL 日志且零官方缓存——会话一多，
// 每次 sessions-list 都是整库日志重读，远贵于体积 stat。标题按 revision（stat 指纹，跨重启稳定）
// 键控缓存：冷会话文件不变标题不变，只对新增/revision 变更/live 超时条目重读；缓存持久化到
// DSH_HOME（仅标题+revision，不含内容），宿主重启后首个列表加载同样命中。
const SESSIONS_TITLE_FILE = 'dsh-service-session-titles.json'
const SESSIONS_TITLE_VERSION = 1
const SESSIONS_TITLE_MAX_ENTRIES = 2000
const SESSIONS_TITLE_LIVE_TTL_MS = 30 * 1000
const SESSIONS_TITLE_COLD_TTL_MS = 5 * 60 * 1000
// 详情里视为「工具消息」的事件类型前缀（官方 0.1.5 装机包 SessionEventMap 核实：tool/call、
// tool/result、tool/ptc-dispatch、tool/ptc-dispatch-start 全落在 tool/ 命名空间）——按前缀归类，
// 官方日后新增工具事件类型无需改表。另有「通篇只有工具调用的 assistant/message」同归此类，
// 判定见 assistantMessageCarriesOnlyToolCalls。
const SESSION_TOOL_TYPE_PREFIX = 'tool/'

// 详情/检索里视为「机制性噪声」的事件类型：折叠展示计数，用户可展开。
const SESSION_NOISE_TYPES = new Set([
  'turn/start', 'step/start', 'step/end', 'assistant/chunk', 'request/header',
  'token/meter', 'compaction', 'session/created', 'goal/status',
  // 0.1.5 会话格式 V3：系统提示词入史为 system/message 事件——内容在 data.message.content
  // 里、sessionEventText 白名单外（渲染为空文本），详情页会出空白卡，归入噪声直接隐藏。
  'system/message',
])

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
// 子代理路由（v0.27）三态常量：inherit=不干预 / follow=读父会话最近请求路由注入 / custom=固定路由。
const SUBAGENT_ROUTE_VERSION = 1
const SUBAGENT_ROUTE_FILE = 'dsh-service-subagent-route.json'
const SUBAGENT_ROUTE_MODES = ['inherit', 'follow', 'custom']
const MAX_SUBAGENT_ROUTE_BYTES = 64 * 1024
const MAX_SUBAGENT_ROUTE_FIELD = 256
// 子代理回退（v1.1）：候选上限；「额度态不可服务」的 lastError 码集——配置/凭据/上游 4xx 类
// 「已知现在不能用」；network/timeout/5xx 等瞬态不在此列（回退要的是确定性故障而非一次抖动）。
const SUBAGENT_ROUTE_FALLBACK_MAX = 10
// 运行期失败短名单（0.2.2-alpha.2 起）：宿主把本步模型固定、agent/request 只读，运行期已无法
// 换路由；改为把「可重试的模型请求失败」按 provider/model 记入短名单，后续派发优先避开 5 分钟。
// 只记录可重试的模型失败（取消/参数/上下文超限等不记），避免把路由错误误判成渠道不健康。
const SUBAGENT_ROUTE_FAILURE_TTL_MS = 5 * 60 * 1000
const SUBAGENT_ROUTE_FAILURE_MAX = 64
function subagentRouteFailureKey(provider, model) {
  return `${provider}\u0000${model}`
}
function pruneSubagentRouteFailures(map, now = Date.now()) {
  for (const [key, entry] of map) {
    if (now - entry.at >= SUBAGENT_ROUTE_FAILURE_TTL_MS) map.delete(key)
  }
}
function noteSubagentRouteFailure(map, provider, model, failure, now = Date.now()) {
  if (typeof provider !== 'string' || provider === '' || typeof model !== 'string' || model === '') return
  pruneSubagentRouteFailures(map, now)
  const key = subagentRouteFailureKey(provider, model)
  map.delete(key)
  const code = typeof failure?.code === 'string' && failure.code !== ''
    ? failure.code
    : Number.isFinite(failure?.status) ? `HTTP ${failure.status}` : 'model-error'
  map.set(key, { provider, model, code, at: now })
  while (map.size > SUBAGENT_ROUTE_FAILURE_MAX) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}
function subagentRouteFailureViews(map, now = Date.now()) {
  pruneSubagentRouteFailures(map, now)
  return [...map.values()].map((entry) => ({
    provider: entry.provider,
    model: entry.model,
    code: entry.code,
    at: entry.at,
    remainingMs: Math.max(0, SUBAGENT_ROUTE_FAILURE_TTL_MS - (now - entry.at)),
  }))
}

// 子代理派发记录（v1.2）：内存环形上限与端点单页上限。记录不落盘——宿主进程重启即清，
// 页面刷新不丢（记录在宿主内存）；客户端按父会话聚合成输入框下方累计行。
// 单页上限 = 环形容量：一次请求即可取回环内全部记录，客户端无需分页
// （超出环容量的记录本就被环形淘汰，不存在「静默少计」窗口）。
const SUBAGENT_DISPATCH_MAX = 400
const SUBAGENT_DISPATCH_PAGE_DEFAULT = 50
const SUBAGENT_DISPATCH_PAGE_MAX = 400
const QUOTA_UNUSABLE_ERROR_RE = /^(credential-missing|credential-rejected|credentials-unavailable|no-base-url|no-subscription|host-not-pinned|mgmt-disabled|transport-unavailable|bad-payload)/i
const QUOTA_UNUSABLE_STATUS_RE = /^(?:http-status|upstream-status):4\d\d$/i

// 统一配置文件（v1.6.4）：收敛各功能独立配置，避免文件碎片化；修改/清除单项配置不影响其他字段。
const UNIFIED_CONFIG_FILE = 'dsh-service-config.json'
const UNIFIED_CONFIG_VERSION = 1
const MAX_UNIFIED_CONFIG_BYTES = 128 * 1024
const CONFIG_ALLOWED_SECTIONS = Object.freeze(['settingsNav', 'quotaCards', 'overviewWidgets'])
const NAV_ITEM_ID_RE = /^[A-Za-z0-9._-]{1,64}$/
const MAX_NAV_ITEMS = 64

// 升级目标白名单：命令与包名全来自宿主常量，浏览器不传任何输入；
// TARGET_RE 与 dsh-market 同源，只放行「包名@版本」字符集。
const TARGET_RE = /^[A-Za-z0-9@:./_#+~^=-]+$/
const RELEASE_AGE_OVERRIDE = '--config.minimumReleaseAge=0'
const FETCH_TIMEOUT_OVERRIDE = '--config.fetchTimeout=600000'
// 当前正在运行的插件源码目录：定位「本插件由哪个 profile 挂载」时与磁盘副本做 realpath 匹配。
const loadedPluginDir = dirname(fileURLToPath(import.meta.url))

// 运行中宿主版本的探测。DSH 包由宿主安装，不作为插件依赖打包进来，插件只能自己找。
// 候选按「离真正在跑的进程有多近」排序（2026-10-03 修复：旧实现只有后两条，
// 非全局前缀安装——npx / `npm i --prefix` / 隔离 profile——会静默读到机器上另一份安装）：
//   ① 当前进程入口 `process.argv[1]`（先 realpath 穿透 `.bin` 软链）逐级向上找
//      `name === '@deepseek-ai/dsh'` 的 package.json —— 这是真正在跑的那份；
//   ② 从插件自身路径 require（历史行为，profile 与宿主同树时命中）；
//   ③ 镜像/容器里的历史全局路径（兼容既有部署）。
// 任一候选的版本串都要过 BACKUP_VERSION_RE（含数字、长度封顶）才采纳，否则继续回落；
// 全部失败返回 'unknown'，绝不让坏值进版本卡、更新判定与备份文件名。
const LEGACY_GLOBAL_DSH_MANIFEST = '/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json'

function readDshVersion(options = {}) {
  const readText = options.readFileSync ?? readFileSync
  const resolveReal = options.realpathSync ?? realpathSync
  const loadManifest = options.requireManifest ?? ((path) => require(path))
  const argv1 = options.argv1 ?? process.argv[1]
  const accepted = (value) => (typeof value === 'string' && BACKUP_VERSION_RE.test(value) ? value : null)
  const entryManifestVersion = (path) => {
    try {
      const manifest = JSON.parse(readText(path, 'utf8'))
      if (manifest === null || typeof manifest !== 'object' || manifest.name !== DSH_PACKAGE) return null
      return accepted(manifest.version)
    } catch (_) {
      return null
    }
  }
  if (typeof argv1 === 'string' && argv1 !== '') {
    let entry = argv1
    try { entry = resolveReal(argv1) } catch (_) {}
    // 目录链深度设上限：拿不到 realpath 或入口在异常位置时不至于无限上溯。
    let directory = dirname(entry)
    for (let depth = 0; depth < 12; depth += 1) {
      const version = entryManifestVersion(join(directory, 'package.json'))
      if (version !== null) return version
      const parent = dirname(directory)
      if (parent === directory) break
      directory = parent
    }
  }
  try {
    const version = accepted(loadManifest(`${DSH_PACKAGE}/package.json`)?.version)
    if (version !== null) return version
  } catch (_) {}
  try {
    const version = accepted(loadManifest(LEGACY_GLOBAL_DSH_MANIFEST)?.version)
    if (version !== null) return version
  } catch (_) {}
  return 'unknown'
}

let dshVersion = readDshVersion()
// Older or unidentified launchers keep the original diagnostics and reload path.
const legacyPluginHealth = !atLeastSemver(dshVersion, '0.3.0-rc.1')
let pluginVersion = 'unknown'
try { pluginVersion = require('./package.json').version } catch (_) {}

// Node 最低要求只读 package.json engines 一处（与版本号同源），启动时解析一次。
let requiredNodeMajor = 22
try {
  const enginesNode = require('./package.json').engines?.node || ''
  requiredNodeMajor = parseInt(enginesNode.replace(/[^0-9].*$/, ''), 10) || 22
} catch (_) {}

function isSemverIdentifier(value) {
  if (value.length === 0) return false
  return [...value].every((char) => (char >= '0' && char <= '9') || (char >= 'A' && char <= 'Z') || (char >= 'a' && char <= 'z') || char === '-')
}

function isNumericSemverIdentifier(value) {
  return value.length > 0 && [...value].every((char) => char >= '0' && char <= '9')
}

function parseSemver(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  const buildParts = trimmed.split('+')
  if (buildParts.length > 2 || (buildParts.length === 2 && !buildParts[1].split('.').every((part) => isSemverIdentifier(part)))) return null
  const versionPart = buildParts[0]
  const dashIndex = versionPart.indexOf('-')
  const corePart = dashIndex === -1 ? versionPart : versionPart.slice(0, dashIndex)
  const prereleasePart = dashIndex === -1 ? '' : versionPart.slice(dashIndex + 1)
  if (dashIndex !== -1 && prereleasePart.length === 0) return null
  const core = corePart.split('.')
  if (core.length !== 3 || !core.every((part) => isNumericSemverIdentifier(part) && (part.length === 1 || !part.startsWith('0')))) return null
  const prerelease = prereleasePart === '' ? [] : prereleasePart.split('.')
  if (!prerelease.every((part) => isSemverIdentifier(part) && !(isNumericSemverIdentifier(part) && part.length > 1 && part.startsWith('0')))) return null
  return { major: Number(core[0]), minor: Number(core[1]), patch: Number(core[2]), prerelease }
}

function compareSemver(left, right) {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (!a || !b) return 0
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    if (index >= a.prerelease.length) return -1
    if (index >= b.prerelease.length) return 1
    const leftPart = a.prerelease[index]
    const rightPart = b.prerelease[index]
    if (leftPart === rightPart) continue
    const leftNumeric = /^[0-9]+$/.test(leftPart)
    const rightNumeric = /^[0-9]+$/.test(rightPart)
    if (leftNumeric && rightNumeric) return Number(leftPart) > Number(rightPart) ? 1 : -1
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
    return leftPart > rightPart ? 1 : -1
  }
  return 0
}

function atLeastSemver(current, target) {
  if (parseSemver(current) && parseSemver(target)) return compareSemver(current, target) >= 0
  return current === target
}

// 只请求固定的 npm registry 包元数据：不接受来自浏览器的 URL 或包名，避免 SSRF。
// 检查更新只需要三个 tag，因此优先读 `/-/package/<pkg>/dist-tags`（实测 67 B）；完整
// packument（全部版本清单）只作兜底——它的体积随上游发版单调增长，本插件曾因
// @deepseek-ai/dsh 在 0.2.1-rc.3 发布后达到 267,842 B、越过当时的 256 KiB 共享上限，导致
// 「检查更新」整条失败。dist-tags 路由不可用或回执不可解析时才退回 packument：scoped
// 包缺失时 dist-tags 回 401、packument 回 404，后者才是判「未发布」的可靠信号。
// 传输类失败（断网/超时/响应超限）不换路重试：换条路一样失败，只会把等待翻倍。
function npmDistTagsUrl(packageName) {
  return `${NPM_REGISTRY}-/package/${encodeURIComponent(packageName)}/dist-tags`
}

function npmPackumentUrl(packageName) {
  return NPM_REGISTRY + encodeURIComponent(packageName)
}

function requestNpmRegistryJson(url, maxBytes) {
  return new Promise((resolve, reject) => {
    let settled = false
    const fail = (error, retryable = false) => {
      if (settled) return
      settled = true
      if (retryable) error.registryRetryable = true
      reject(error)
    }
    const succeed = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }

    const request = https.get(url, {
      timeout: 10000,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'dsh-service',
      },
    }, (response) => {
      const status = response.statusCode || 0
      if (status < 200 || status >= 300) {
        response.resume()
        // 路由缺失/包缺失（含 scoped 包在 dist-tags 路由上的 401）都换 packument 再判一次。
        const error = new Error(`npm registry 返回 HTTP ${status}`)
        error.registryHttpStatus = status
        fail(error, true)
        return
      }

      let body = ''
      let bytes = 0
      response.setEncoding('utf8')
      response.on('data', (chunk) => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > maxBytes) {
          const error = new Error('npm registry 响应过大')
          error.registryResponseInvalid = true
          fail(error)
          request.destroy()
          return
        }
        body += chunk
      })
      response.on('error', fail)
      response.on('end', () => {
        if (settled) return
        let data
        try {
          data = JSON.parse(body)
        } catch (_) {
          const error = new Error('解析 npm 响应失败')
          error.registryResponseInvalid = true
          fail(error, true)
          return
        }
        succeed(data)
      })
    })
    request.on('error', fail)
    request.on('timeout', () => {
      request.destroy()
      const error = new Error('请求 npm registry 超时')
      error.updateNetworkCode = 'timeout'
      fail(error)
    })
  })
}

// dist-tags 路由直接回 `{ latest, next, alpha, ... }`；packument 把它们放在 `dist-tags`
// 键下。两个来源共用这一份归一：非 semver 的 tag 丢弃，取三者中最高者作为「可用新版本」。
function publishedVersionsFromTags(distTags) {
  const source = distTags !== null && typeof distTags === 'object' ? distTags : {}
  const normalizeTag = (value) => {
    const version = typeof value === 'string' ? value.trim() : ''
    return parseSemver(version) === null ? null : version
  }
  const tags = {
    latest: normalizeTag(source.latest),
    next: normalizeTag(source.next),
    alpha: normalizeTag(source.alpha),
  }
  const versions = [tags.latest, tags.next, tags.alpha].filter((version) => parseSemver(version) !== null)
  if (versions.length === 0) {
    // 回执形状不对也值得换 packument 再判一次（镜像改写/路由回错页）。
    const error = new Error('npm 响应中没有有效的 latest、next 或 alpha 版本')
    error.registryResponseInvalid = true
    error.registryRetryable = true
    throw error
  }
  const latest = versions.reduce((selected, version) => compareSemver(version, selected) > 0 ? version : selected)
  return { latest, tags }
}

async function fetchPublishedVersions(packageName) {
  try {
    return publishedVersionsFromTags(await requestNpmRegistryJson(npmDistTagsUrl(packageName), MAX_NPM_DIST_TAGS_BYTES))
  } catch (error) {
    if (error?.registryRetryable !== true) throw error
    // 兜底路由天生大（packument 含全部版本清单），用单独的上界；dist-tags 那条保持 256 KiB。
    return publishedVersionsFromTags((await requestNpmRegistryJson(npmPackumentUrl(packageName), MAX_NPM_PACKUMENT_BYTES))?.['dist-tags'])
  }
}

// 「本次更新内容」的 GitHub release 正文抓取。与 fetchPublishedVersions 同规：
// 目标由宿主常量拼出，**零浏览器输入拼接**——`kind` 只用于选仓库，版本段过
// RELEASE_TAG_VERSION_RE 字符集校验（不过即拒，不编码、不猜测）。
// 只认 0.1.6-alpha.2 一类 tag：DSH 仓的 tag 带 `dsh-v` 前缀，插件仓不带。
function releaseTagFor(kind, version) {
  if (typeof version !== 'string' || !RELEASE_TAG_VERSION_RE.test(version)) return null
  if (kind === 'dsh') return `dsh-v${version}`
  if (kind === 'plugin') return `v${version}`
  return null
}

function fetchReleaseNotes(kind, version = null) {
  return new Promise((resolve, reject) => {
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    const succeed = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }

    const history = version === null
    const tag = releaseTagFor(kind, version)
    const repository = RELEASE_REPOS[kind]
    if ((!history && tag === null) || repository === undefined) {
      fail(new Error('invalid-release-target'))
      return
    }

    const url = `${GITHUB_API}/repos/${repository}/releases` + (history ? '?per_page=8' : `/tags/${tag}`)
    const request = https.get(url, {
      timeout: 10000,
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'dsh-service',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    }, (response) => {
      const status = response.statusCode || 0
      if (status < 200 || status >= 300) {
        response.resume()
        fail(new Error(status === 404 ? 'release-not-found' : `GitHub API 返回 HTTP ${status}`))
        return
      }

      let body = ''
      let bytes = 0
      response.setEncoding('utf8')
      response.on('data', (chunk) => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > MAX_RELEASE_RESPONSE_BYTES * (history ? 4 : 1)) {
          fail(new Error('GitHub API 响应过大'))
          request.destroy()
          return
        }
        body += chunk
      })
      response.on('error', fail)
      response.on('end', () => {
        if (settled) return
        try {
          const result = JSON.parse(body)
          if (!history) return succeed(releaseEntry(result, version, tag))
          const entries = new Map()
          const prefix = kind === 'dsh' ? 'dsh-v' : 'v'
          for (const item of result.slice(0, 8)) {
            if (item?.draft || typeof item?.tag_name !== 'string' || !item.tag_name.startsWith(prefix)) continue
            const v = item.tag_name.slice(prefix.length)
            if (parseSemver(v) !== null && releaseTagFor(kind, v) === item.tag_name) entries.set(v, releaseEntry(item, v, item.tag_name))
          }
          succeed([...entries.values()])
        } catch (_) {
          fail(new Error('解析 GitHub release 响应失败'))
        }

        function releaseEntry(data, version, tag) {
          const rawNotes = typeof data?.body === 'string' ? data.body : ''
          // 正文只作为**纯文本**下发：不解析 HTML、不改写结构，客户端按不可信文本渲染。
          // 超长一律截断（release 正文是给人看的，不是数据面）。
          // 唯一的规范化是剔掉 HTML 标签：上游 DSH 仓的正文用 `<h3 id=…>` 作小节锚点
          // （GitHub 自带的中英双栏导航），客户端 markdown 渲染器按设计拒绝原始 HTML，
          // 不剔就会把标签当字面文本显示出来。剔除只会减少内容，绝不引入标记。
          const flattened = rawNotes.replace(/<[^>]*>/g, '')
          const truncated = flattened.length > MAX_RELEASE_NOTES_CHARS
          return {
            version,
            tag: typeof data?.tag_name === 'string' ? data.tag_name : tag,
            title: typeof data?.name === 'string' && data.name !== '' ? data.name : tag,
            notes: truncated ? flattened.slice(0, MAX_RELEASE_NOTES_CHARS) : flattened,
            truncated,
            // 截断阈值随行下发：客户端文案里的字符数不再各写一份常量。
            notesLimit: MAX_RELEASE_NOTES_CHARS,
            publishedAt: typeof data?.published_at === 'string' ? data.published_at : null,
            prerelease: data?.prerelease === true,
            url: typeof data?.html_url === 'string' ? data.html_url : `https://github.com/${repository}/releases/tag/${tag}`,
          }
        }
      })
    })
    request.on('error', fail)
    request.on('timeout', () => {
      request.destroy()
      fail(new Error('请求 GitHub release 超时'))
    })
  })
}

function resolveDshHome() {
  const configured = process.env.DSH_HOME?.trim()
  return configured ? resolve(configured) : join(homedir(), '.dsh')
}

function formatBackupTimestamp(date) {
  const digits = (value) => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}${digits(date.getUTCMonth() + 1)}${digits(date.getUTCDate())}-${digits(date.getUTCHours())}${digits(date.getUTCMinutes())}${digits(date.getUTCSeconds())}`
}

// 文件名里的版本段：只有通过字符集校验的版本号才写进文件名，读不出来（'unknown'、空串、
// 老宿主未安装包）时静默省略——宁可没有这段，也不要让一个非法字符把备份文件名变成垃圾。
function backupNameVersionSuffix(version) {
  return typeof version === 'string' && BACKUP_VERSION_RE.test(version) ? `-dsh${version}` : ''
}

// 归档内元数据（`meta/backup.json`）：恢复预检据此显示「这份备份出在哪个 DSH 版本」，
// 与文件名里的版本段互为印证。内容全部来自宿主常量与运行版本，浏览器不参与任何字段。
function backupMetadataPayload(version, createdAt, extra = {}) {
  const payload = {
    version: BACKUP_META_VERSION,
    dshVersion: typeof version === 'string' ? version : '',
    pluginVersion: typeof pluginVersion === 'string' ? pluginVersion : '',
    createdAt: createdAt instanceof Date ? createdAt.toISOString() : new Date().toISOString(),
    // 来源平台/架构（v0.47）：跨设备恢复时用来提示「这份快照出自哪个系统」。
    // 与其它字段一样全部来自宿主常量，浏览器不参与；旧版插件读新归档时忽略这两个键。
    platform: process.platform,
    arch: process.arch,
  }
  if (extra?.storageVersions && Object.keys(extra.storageVersions).length > 0) {
    payload.storageVersions = extra.storageVersions
  }
  if (Array.isArray(extra?.includedStorages) && extra.includedStorages.length > 0) {
    payload.includedStorages = extra.includedStorages
  }
  return Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8')
}

function normalizeBackupStorageSelection(raw) {
  if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) return []
  const selected = []
  if (raw.workspace === true) selected.push('workspace.json')
  if (raw.schedule === true) selected.push('schedule.json')
  return selected
}

async function readStorageDomainInfo(filePath) {
  let info
  try { info = await lstat(filePath) } catch (error) {
    if (error?.code === 'ENOENT') return { present: false, bytes: 0, version: null }
    return { present: false, bytes: 0, version: null, unreadable: true }
  }
  if (info.isSymbolicLink() || !info.isFile()) return { present: false, bytes: 0, version: null, unsafe: true }
  let version = null
  if (info.size > 0 && info.size <= MAX_STORAGE_META_READ_BYTES) {
    try {
      const parsed = JSON.parse(await readFile(filePath, 'utf8'))
      if (Number.isInteger(parsed?.unit?.version)) version = parsed.unit.version
    } catch (_) {}
  }
  return { present: true, bytes: info.size, version }
}

async function inspectStoragesMeta(dshHome) {
  const root = join(dshHome, 'storages')
  const empty = {
    present: false,
    optional: {
      workspace: { present: false, bytes: 0, version: null },
      schedule: { present: false, bytes: 0, version: null },
    },
    excludedCount: 0,
    excludedNames: [],
    storageVersions: {},
  }
  let rootInfo
  try { rootInfo = await lstat(root) } catch (_) { return empty }
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) return empty
  const workspace = await readStorageDomainInfo(join(root, 'workspace.json'))
  const schedule = await readStorageDomainInfo(join(root, 'schedule.json'))
  const excludedNames = []
  try {
    const entries = await readdir(root, { withFileTypes: true })
    for (const entry of entries) {
      if (BACKUP_STORAGE_FILES.includes(entry.name)) continue
      excludedNames.push(entry.name)
    }
    excludedNames.sort()
  } catch (_) {}
  const storageVersions = {}
  if (workspace.version !== null) storageVersions.workspace = workspace.version
  if (schedule.version !== null) storageVersions.schedule = schedule.version
  return {
    present: workspace.present || schedule.present || excludedNames.length > 0,
    optional: { workspace, schedule },
    excludedCount: excludedNames.length,
    excludedNames: excludedNames.slice(0, 12),
    storageVersions,
  }
}

// 目标平台的事实来源：执行恢复的那台机器的进程平台。声明式覆盖只服务测试与验证
// （与 DSH_SERVICE_RUNTIME_ENV 同规），它只能影响只读提示与错误措辞，**不放宽**任何
// 归档校验——否则「声明成 Linux」就成了把 Windows 非法文件名塞进写入路径的后门。
function readBackupPlatform() {
  const declared = process.env.DSH_SERVICE_BACKUP_PLATFORM
  return typeof declared === 'string' && /^[a-z][a-z0-9_-]{0,15}$/.test(declared) ? declared : process.platform
}

// 目标机可用于承载恢复内容的 profile 名清单（宿主侧 readdir 事实，浏览器只在该清单内
// 选名字）。名字口径与备份侧白名单同规：单一路径段、长度封顶。
async function listLocalProfiles(dshHome) {
  const root = join(dshHome, 'profiles')
  let entries
  try { entries = await readdir(root, { withFileTypes: true }) } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
  const profiles = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9._-]{1,64}$/.test(entry.name) || entry.name === '.' || entry.name === '..') continue
    profiles.push({
      name: entry.name,
      hasManifest: await pathExists(join(root, entry.name, 'package.json')),
      hasPatch: await pathExists(join(root, entry.name, 'cordis.patch.yml')),
    })
  }
  return profiles.sort((a, b) => a.name.localeCompare(b.name))
}

// 从归档名解析版本段（列表展示用，零 I/O）。只有 Host 自己签发的名字会走到这里，
// 但正则本身也保证不会把任意文本当版本号回给浏览器。
function backupVersionFromName(name) {
  const match = BACKUP_NAME.exec(name)
  return match === null || match[1] === undefined ? null : match[1]
}

// 归档创建时刻：从文件名的时间戳段反解，保证「文件名说的时间」与「元数据说的时间」
// 永远是同一个瞬间（各自取一次 `new Date()` 会在跨秒时打架）。
function backupCreatedAtFromName(name) {
  const match = /^dsh-backup-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(name)
  if (match === null) return new Date().toISOString()
  const [, year, month, day, hour, minute, second] = match
  const parsed = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`)
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString()
}

function backupId(name) {
  return createHmac('sha256', backupIdSecret).update(name).digest('base64url')
}

async function pathExists(path) {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

async function backupItemForId(dshHome, id) {
  if (typeof id !== 'string' || id.length === 0) return undefined
  const snapshot = await listBackups(dshHome)
  const item = snapshot.items.find((candidate) => candidate.id === id)
  if (item === undefined) return undefined
  // nameVersion 随 source 下传完整性检查：归档内查不到 meta/backup.json 时（旧插件所出），
  // 报告退回文件名里的版本段，界面上仍有「这份备份出在哪个 DSH 版本」可看。
  return { ...item, nameVersion: backupVersionFromName(item.name), path: join(dshHome, 'backups', basename(item.name)), mtimeMs: Date.parse(item.createdAt) }
}

const BACKUP_STAT_CONCURRENCY = 4
// 与备份预估的目录约束一致；首次备份前目录可以不存在，不创建探测文件。
async function backupDirectoryIssue(dshHome) {
  const dir = join(dshHome, 'backups')
  try {
    const info = await lstat(dir)
    if (!info.isDirectory()) return 'invalid'
    return await hasAgentAccess(dir, true) ? null : 'access'
  } catch (error) {
    if (error?.code !== 'ENOENT') return 'access'
    try {
      await access(dshHome, fsConstants.W_OK | fsConstants.X_OK)
      return null
    } catch (_) { return 'access' }
  }
}

async function listBackups(dshHome) {
  const backupDir = join(dshHome, 'backups')
  await mkdir(backupDir, { recursive: true, mode: 0o700 })
  const entries = (await readdir(backupDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && BACKUP_NAME.test(entry.name))
  const items = []
  const readItem = async (entry) => {
    const info = await stat(join(backupDir, entry.name))
    const nameVersion = backupVersionFromName(entry.name)
    items.push({
      id: backupId(entry.name),
      name: entry.name,
      sizeBytes: info.size,
      createdAt: info.mtime.toISOString(),
      // 旧归档（无版本段）与老版本插件所出归档回 null：客户端据此退回中性文案，
      // 不编造版本、也不显示「未知版本」这种噪声。
      dshVersion: nameVersion,
    })
  }
  // 固定数量的读取任务共享队列。失败后停止派发并等在途读取结束，不返回残缺清单。
  let next = 0
  let failure
  const worker = async () => {
    while (!failure && next < entries.length) {
      try { await readItem(entries[next++]) } catch (error) { failure ??= error }
    }
  }
  await Promise.all(Array.from({ length: Math.min(BACKUP_STAT_CONCURRENCY, entries.length) }, worker))
  if (failure) throw failure
  items.sort((a, b) => b.name.localeCompare(a.name))
  return { items, totalBytes: items.reduce((total, item) => total + item.sizeBytes, 0) }
}

// tar 的退出码分三档（GNU tar / bsdtar 同构）：0 = 成功；1 = 「有文件在读取期间变化」这类
// 警告，归档**已经写出**，只是某个文件不是精确副本；≥2 或信号 = 真失败，归档不可信。
// staging 树由本次备份独占，tar 运行期间没有任何写入者，故退出码 1 只可能来自文件系统的
// 元数据结算（ZFS-FUSE 上刚写入文件的 ctime 会延迟刷新，实测静态树插件路径 8 次 6 次触发），
// 属于误报——真实完整性由归档解析器逐条目核对（verifyArchivedTree），不靠退出码裁决。
async function runTar(ctx, cwd, argv) {
  const subprocess = ctx.get('subprocess')
  if (subprocess === undefined) throw new Error('subprocess-unavailable')
  const executable = await subprocess.resolveExecutable('tar')
  let spawnArgv = [executable, ...argv]
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
    const shell = await subprocess.resolveExecutable('cmd.exe')
    spawnArgv = [shell, '/d', '/s', '/c', executable, ...argv]
  }
  const handle = subprocess.spawn({
    argv: spawnArgv,
    cwd,
    env: { ...process.env, TAR_OPTIONS: undefined, GZIP: undefined },
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: 16 * 1024 },
      stderr: { maxBytes: 64 * 1024 },
    },
    graceMs: 5000,
  })
  const outcome = await handle.done
  const stderr = handle.collected.stderr?.readFrom(0).text || ''
  if (outcome.exitCode === 0 && outcome.signal === null) return false
  if (outcome.exitCode === 1 && outcome.signal === null) {
    ctx.logger?.warn?.(`dsh-service: tar reported a volatile source while archiving; verifying the archive against staging: ${stderr.trim().slice(0, 300) || 'no diagnostics'}`)
    return true
  }
  const detail = stderr.trim() || outcome.signal || outcome.exitCode
  const error = new Error(`tar-failed: ${detail}`)
  error.code = 'tar-failed'
  throw error
}

function isRetryableBackupError(error) {
  if (error?.code === 'backup-source-changed' || error?.code === 'backup-archive-incomplete') return true
  return ['EINTR', 'ENOENT', 'EBUSY'].includes(error?.code)
}

function markBackupError(error, fallback = 'backup-failed') {
  if (error instanceof Error && typeof error.code === 'string') return error
  const wrapped = new Error(error?.message || String(error) || fallback)
  wrapped.code = fallback
  return wrapped
}

const RPC_TECHNICAL_FAILURE = Symbol('dsh-service.rpc-technical-failure')

function rpcFailure(error) {
  const normalized = markBackupError(error)
  const message = normalized.message || normalized.code || 'internal-error'
  return { ok: false, error: { code: 'internal', message, details: {} } }
}

function rpcTechnicalFailure(error, extras = {}) {
  const result = { ...rpcFailure(error), ...extras }
  Object.defineProperty(result, RPC_TECHNICAL_FAILURE, { value: error })
  return result
}

function validateRpcPayload(payload) {
  // 兼容既有 optional-chaining 语义：无载荷与 primitive 都按空对象处理；数组/对象保留给端点 validator。
  if (payload === undefined || payload === null || (typeof payload !== 'object' && typeof payload !== 'function')) return {}
  return payload
}

function strictRpcResult(result) {
  if (result === null || typeof result !== 'object' || typeof result.ok !== 'boolean') throw new Error('invalid-rpc-response')
  if (result.ok === true) return result
  const error = result.error
  if (
    error !== null && typeof error === 'object'
    && error.code === 'internal'
    && typeof error.message === 'string'
    && error.details !== null && typeof error.details === 'object' && !Array.isArray(error.details)
  ) return result
  return { ...result, error: rpcFailure(error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'internal-error')).error }
}

function rpcErrorMessage(result) {
  if (result?.ok !== false) return undefined
  if (typeof result.error === 'string') return result.error
  if (result.error !== null && typeof result.error === 'object' && typeof result.error.message === 'string') return result.error.message
  return 'internal-error'
}

/** 合并各功能域的端点表；重复键是拆分回归（两个模块声明同一端点），立即抛错。 */
function mergeRouteTables(tables) {
  const merged = {}
  for (const table of tables) {
    for (const key of Object.keys(table)) {
      if (key in merged) throw new Error(`dsh-service: duplicate rpc endpoint "${key}"`)
      merged[key] = table[key]
    }
  }
  return merged
}

function createRpcDispatcher({ endpoints, featureEnabled = () => true, logger, now = Date.now }) {
  const registry = new Map(Object.entries(endpoints))
  const logTechnicalError = (endpoint, error) => {
    try {
      logger?.error?.(`dsh-service: rpc technical error endpoint=${endpoint}: ${error?.stack || error?.message || String(error)}`)
    } catch (_) {}
  }
  return async (endpoint, payload, signal) => {
    const definition = typeof endpoint === 'string' ? registry.get(endpoint) : undefined
    if (definition === undefined) return rpcFailure(new Error('unknown-endpoint'))
    const startedAt = now()
    const audit = (outcome, result) => {
      if (definition.audit !== true) return
      const code = rpcErrorMessage(result)
      try {
        logger?.info?.(`dsh-service: rpc audit endpoint=${endpoint} outcome=${outcome} durationMs=${Math.max(0, now() - startedAt)}${code === undefined ? '' : ` code=${code}`}`)
      } catch (_) {}
    }
    if (definition.feature !== undefined && !featureEnabled(definition.feature)) {
      const result = rpcFailure(new Error('feature-disabled'))
      audit('rejected', result)
      return result
    }
    let normalizedPayload
    try {
      normalizedPayload = (definition.validate ?? validateRpcPayload)(payload)
    } catch (error) {
      const result = rpcFailure(error)
      audit('rejected', result)
      return result
    }
    try {
      const result = strictRpcResult(await definition.handle(normalizedPayload, endpoint, signal))
      const technicalError = result[RPC_TECHNICAL_FAILURE]
      if (technicalError !== undefined) logTechnicalError(endpoint, technicalError)
      audit(technicalError !== undefined ? 'failed' : result.ok ? 'ok' : 'rejected', result)
      return result
    } catch (error) {
      logTechnicalError(endpoint, error)
      const result = rpcFailure(error)
      audit('failed', result)
      return result
    }
  }
}

// ── 官方右栏文件编辑（v1.6 用户点名）：地址解析与错误码归一（宿主半的纯函数层）──────
// 地址文法与 @deepseek-ai/dsh-util-workspace-path 的 sessionFileAddress/parseFileAddress
// 同口径：`dsh-resource://file/session/<encoded id>/<encoded path>`，`?`/`#` 后缀忽略，
// 路径逐段 decodeURIComponent。插件不 import 官方包（依赖里没有），这里保持最小同口径实现：
// 任一段解码失败或路径为空即整体拒绝——浏览器送来的地址是「不可信输入」，宁可拒绝不可猜。
function decodeFileAddressSegment(segment) {
  try {
    return decodeURIComponent(segment)
  } catch (_) {
    return undefined
  }
}

function parseSessionFileAddress(address) {
  if (typeof address !== 'string' || !address.startsWith(FILE_RESOURCE_PREFIX)) return undefined
  const end = address.search(/[?#]/)
  // 显式执行主机不是本机文件授权；不能去掉 host 后复用相同路径。
  if (address[end] === '?' && new URLSearchParams(address.slice(end + 1).split('#')[0]).has('host')) return undefined
  const segments = address.slice(FILE_RESOURCE_PREFIX.length, end === -1 ? undefined : end).split('/')
  const rawId = segments.shift()
  if (rawId === undefined || rawId === '') return undefined
  const sessionId = decodeFileAddressSegment(rawId)
  if (sessionId === undefined || sessionId === '') return undefined
  if (segments.length === 0) return undefined
  const path = []
  for (const segment of segments) {
    const decoded = decodeFileAddressSegment(segment)
    if (decoded === undefined) return undefined
    path.push(decoded)
  }
  const joined = path.join('/')
  if (joined === '') return undefined
  return { sessionId, path: joined }
}

// ctx.fs 的错误码 → 客户端词典码。未列出的码原样透出（客户端兜底 internal），
// 便于排障时仍能看到真实原因。
const FILE_EDITOR_ERROR_CODES = Object.freeze({
  FS_STALE_VERSION: 'file-stale',
  FS_NOT_FOUND: 'file-not-found',
  FS_NOT_REGULAR_FILE: 'not-regular-file',
  FS_NOT_DIRECTORY: 'not-regular-file',
  FS_TOO_LARGE: 'too-large',
  FS_NOT_TEXT: 'binary-file',
  FS_SANDBOX_DENIED: 'file-forbidden',
  FS_PERMISSION_DENIED: 'file-forbidden',
})

function fileEditorErrorCode(error, fallback = 'file-failed') {
  const code = typeof error?.code === 'string' ? error.code : ''
  return FILE_EDITOR_ERROR_CODES[code] ?? fallback
}

function fileEditorFailure(code) {
  const error = new Error(code)
  error.code = code
  return rpcFailure(error)
}

/**
 * 把浏览器送来的资源地址解析成宿主侧的读写目标。
 *
 * 会话必须是**活的**（`ctx.sessions.get` 取得到且 `header.cwd` 非空）：工作区根只能由宿主给，
 * 冷会话（只剩持久化记录）没有权威根可用，一律拒绝——「不接受浏览器送 root」是安全教义硬约束。
 * @param ctx - 插件上下文，只读 `sessions`/`fs`/`sandboxPolicy` 三个可选服务。
 * @param address - `dsh-resource://file/session/<sessionId>/<path>` 资源地址。
 * @returns 成功时给出 fs、目标与沙箱策略；失败时给出可直接返回的 RPC 失败信封。
 */
async function resolveFileEditorTarget(ctx, address) {
  const parsed = parseSessionFileAddress(address)
  if (parsed === undefined) return { ok: false, failure: fileEditorFailure('invalid-address') }
  const sessions = ctx.get('sessions')
  const session = typeof sessions?.get === 'function' ? sessions.get(parsed.sessionId) : undefined
  const cwd = typeof session?.header?.cwd === 'string' && session.header.cwd !== '' ? session.header.cwd : undefined
  if (session === undefined || cwd === undefined) return { ok: false, failure: fileEditorFailure('session-not-live') }
  const workingDirectory = ctx.get('workingDirectory')
  if (typeof workingDirectory?.host === 'function') {
    if (workingDirectory.host(session) != null) return { ok: false, failure: fileEditorFailure('file-forbidden') }
  } else if (typeof ctx.get('workspaceRegistry')?.deleteSession === 'function' && session.seq !== 0) {
    return { ok: false, failure: fileEditorFailure('file-forbidden') }
  }
  const fs = ctx.get('fs')
  if (fs == null || typeof fs.resolve !== 'function' || typeof fs.stat !== 'function' || typeof fs.readText !== 'function' || typeof fs.writeText !== 'function') {
    return { ok: false, failure: fileEditorFailure('unavailable') }
  }
  let target
  try {
    target = await fs.resolve(parsed.path, { cwd })
  } catch (error) {
    return { ok: false, failure: fileEditorFailure(fileEditorErrorCode(error, 'invalid-address')) }
  }
  const sandbox = ctx.get('sandboxPolicy')
  // A resource address is not a permission grant. Never fall back to an
  // unscoped filesystem policy when the session policy service is absent.
  if (typeof sandbox?.resolve !== 'function') return { ok: false, failure: fileEditorFailure('unavailable') }
  const policy = sandbox.resolve({ session })
  if (policy == null || !['read-only', 'workspace-write', 'danger-full-access'].includes(policy.mode)) {
    return { ok: false, failure: fileEditorFailure('unavailable') }
  }
  return { ok: true, fs, target, policy, sessionId: parsed.sessionId, path: parsed.path }
}

// stat 与读取之间文件可能膨胀，而 readText 契约没有 maxBytes——优先走官方 streamText
// 流式读取，累计字节超过上限立即中止（for-await 抛出会触发迭代器 return，后端负责关流），
// 不给巨型文件整读进内存的机会；旧后端没有 streamText 时退回整读后校验（原有行为）。
async function readBoundedFileText(fs, target) {
  if (typeof fs.streamText !== 'function') {
    const text = await fs.readText(target)
    if (Buffer.byteLength(text, 'utf8') > FILE_EDITOR_MAX_BYTES) {
      throw Object.assign(new Error('file too large'), { code: 'FS_TOO_LARGE' })
    }
    return text
  }
  let text = ''
  let bytes = 0
  for await (const chunk of await fs.streamText(target)) {
    text += chunk
    bytes += Buffer.byteLength(chunk, 'utf8')
    if (bytes > FILE_EDITOR_MAX_BYTES) {
      throw Object.assign(new Error('file too large'), { code: 'FS_TOO_LARGE' })
    }
  }
  return text
}

async function assertSafeBackupTree(path) {
  const info = await lstat(path)
  if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw Object.assign(new Error('backup-source-unsafe'), { code: 'backup-source-unsafe' })
  if (info.isFile()) return
  for (const entry of await readdir(path, { withFileTypes: true })) {
    await assertSafeBackupTree(join(path, entry.name))
  }
}

async function copyStableFile(source, target, onCopied) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const before = await lstat(source)
    if (!before.isFile() || before.isSymbolicLink()) throw Object.assign(new Error('backup-source-unsafe'), { code: 'backup-source-unsafe' })
    await cp(source, target)
    const after = await lstat(source)
    if (before.dev === after.dev && before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs) {
      if (typeof onCopied === 'function') onCopied(before.size)
      return
    }
    await rm(target, { force: true })
  }
  throw Object.assign(new Error('backup-source-changed'), { code: 'backup-source-changed' })
}

async function copyBackupTree(source, target, onFile) {
  const info = await lstat(source)
  if (info.isSymbolicLink() || !info.isDirectory()) throw Object.assign(new Error('backup-source-unsafe'), { code: 'backup-source-unsafe' })
  await mkdir(target, { recursive: true, mode: 0o700 })
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const sourceChild = join(source, entry.name)
    const targetChild = join(target, entry.name)
    const childInfo = await lstat(sourceChild)
    if (childInfo.isSymbolicLink()) throw Object.assign(new Error('backup-source-unsafe'), { code: 'backup-source-unsafe' })
    if (childInfo.isDirectory()) await copyBackupTree(sourceChild, targetChild, onFile)
    else if (childInfo.isFile()) await copyStableFile(sourceChild, targetChild, onFile)
    else throw Object.assign(new Error('backup-source-unsafe'), { code: 'backup-source-unsafe' })
  }
}

// 备份进度的总量预估：与复制同口径的只读 stat 走树（链接/特殊文件计 0，复制阶段会拒绝）。
async function sumBackupTree(path) {
  let info
  try { info = await lstat(path) } catch (error) {
    if (error?.code === 'ENOENT') return 0
    throw error
  }
  if (info.isSymbolicLink() || !info.isDirectory()) return info.isFile() ? info.size : 0
  let total = 0
  for (const entry of await readdir(path, { withFileTypes: true })) total += await sumBackupTree(join(path, entry.name))
  return total
}

// 备份空间预估的辅助：只做 lstat/readdir/statfs，不写盘、不跟随符号链接，也不把源路径回给客户端。
function createBackupEstimateIssues() {
  const entries = new Map()
  return {
    add(code, scope, count = 1) {
      const key = `${scope}\u0000${code}`
      const current = entries.get(key)
      if (current !== undefined) current.count += count
      else entries.set(key, { code, scope, count })
    },
    list() { return [...entries.values()] },
  }
}

function estimateFsFailureCode(error) {
  return error?.code === 'EACCES' || error?.code === 'EPERM' ? 'permission-denied' : 'backup-source-unreadable'
}

function safeEstimateSum(left, right) {
  const sum = left + right
  return Number.isSafeInteger(sum) && sum >= 0 ? sum : Number.MAX_SAFE_INTEGER
}

function isSessionPayloadName(name) {
  return /^session(?:[.-].*)?\.(?:jsonl|jsonl\.zstd)$/.test(name)
}

// 持久化定位路径只允许在 sessions 根内逐级 lstat：根或中间目录是符号链接就不进入。
async function lstatPersistenceEntry(root, entryPath) {
  const rel = relative(root, entryPath)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return { unsafe: true }
  const parts = rel.split(sep)
  if (parts.some((part) => part === '' || part === '.' || part === '..' || part.includes('/') || part.includes('\\'))) {
    return { unsafe: true }
  }
  let current = root
  let info = await lstat(current)
  if (info.isSymbolicLink() || !info.isDirectory()) return { unsafe: true }
  for (let index = 0; index < parts.length; index += 1) {
    current = join(current, parts[index])
    info = await lstat(current)
    if (info.isSymbolicLink()) return { unsafe: true }
    if (index === parts.length - 1) return info.isFile() ? { info } : { unsafe: true }
    if (!info.isDirectory()) return { unsafe: true }
  }
  return { unsafe: true }
}

async function estimateBackupSessions(ctx, dshHome, issues) {
  const result = { count: 0, files: 0, directories: 0, bytes: 0, complete: true, mode: 'filesystem' }
  const mark = (code, count = 1) => {
    issues.add(code, 'sessions', count)
    result.complete = false
  }
  const root = join(dshHome, 'sessions')
  const persistence = typeof ctx?.get === 'function' ? ctx.get('sessionPersistence') : undefined
  const seam = persistence !== undefined && persistence.supportsRawArtifacts === true
    && typeof persistence.listSnapshots === 'function' && typeof persistence.readRaw === 'function'
    && typeof persistence.locate === 'function'
  let persistedEntries
  if (seam) {
    try { persistedEntries = await locatePersistedSessions(persistence, root) } catch (_) { persistedEntries = undefined }
  }
  if (persistedEntries !== undefined) {
    result.mode = 'persistence'
    for (const entry of persistedEntries) {
      let info
      try {
        const inspected = await lstatPersistenceEntry(root, entry.path)
        if (inspected.unsafe) { mark('backup-source-unsafe'); continue }
        info = inspected.info
      } catch (error) {
        mark(error?.code === 'ENOENT' ? 'backup-source-missing' : estimateFsFailureCode(error))
        continue
      }
      result.count += 1
      result.files += 1
      result.bytes = safeEstimateSum(result.bytes, info.size)
    }
    return result
  }
  let rootInfo
  try { rootInfo = await lstat(root) } catch (error) {
    if (error?.code === 'ENOENT') return result
    mark(estimateFsFailureCode(error))
    return result
  }
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) { mark('backup-source-unsafe'); return result }
  const state = { entries: 0, truncated: false }
  const walk = async (dir) => {
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch (error) {
      mark(estimateFsFailureCode(error))
      return
    }
    for (const entry of entries) {
      if (state.entries >= MAX_BACKUP_ESTIMATE_ENTRIES) {
        if (!state.truncated) mark('backup-source-truncated')
        state.truncated = true
        return
      }
      state.entries += 1
      const child = join(dir, entry.name)
      let info
      try { info = await lstat(child) } catch (error) {
        mark(error?.code === 'ENOENT' ? 'backup-source-changed' : estimateFsFailureCode(error))
        continue
      }
      if (info.isSymbolicLink()) { mark('backup-source-unsafe'); continue }
      if (info.isDirectory()) {
        result.directories += 1
        await walk(child)
        if (state.truncated) return
      } else if (info.isFile()) {
        result.files += 1
        result.bytes = safeEstimateSum(result.bytes, info.size)
        if (isSessionPayloadName(entry.name)) result.count += 1
      } else mark('backup-source-unsafe')
    }
  }
  await walk(root)
  return result
}

async function estimateBackupConfig(dshHome, issues) {
  const result = { files: 0, missing: 0, bytes: 0, complete: true }
  for (const file of BACKUP_CONFIG_FILES) {
    let info
    try { info = await lstat(join(dshHome, file)) } catch (error) {
      if (error?.code === 'ENOENT') { result.missing += 1; continue }
      issues.add(estimateFsFailureCode(error), 'config')
      result.complete = false
      continue
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      issues.add('backup-source-unsafe', 'config')
      result.complete = false
      continue
    }
    result.files += 1
    result.bytes = safeEstimateSum(result.bytes, info.size)
  }
  return result
}

async function estimateBackupProfiles(dshHome, issues) {
  const result = { profiles: 0, files: 0, bytes: 0, complete: true }
  const root = join(dshHome, 'profiles')
  let rootInfo
  try { rootInfo = await lstat(root) } catch (error) {
    if (error?.code === 'ENOENT') return result
    issues.add(estimateFsFailureCode(error), 'profiles')
    result.complete = false
    return result
  }
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    issues.add('backup-source-unsafe', 'profiles')
    result.complete = false
    return result
  }
  let entries
  try { entries = await readdir(root, { withFileTypes: true }) } catch (error) {
    issues.add(estimateFsFailureCode(error), 'profiles')
    result.complete = false
    return result
  }
  for (const entry of entries) {
    // 与 createBackupAttempt 同口径：仅排除非目录、`.`/`..` 与带路径分隔符的名字。
    if (!entry.isDirectory() || entry.name === '.' || entry.name === '..' || entry.name.includes('/') || entry.name.includes('\\')) continue
    const dir = join(root, entry.name)
    let manifest
    try { manifest = await lstat(join(dir, 'package.json')) } catch (error) {
      if (error?.code === 'ENOENT') continue
      issues.add(estimateFsFailureCode(error), 'profiles')
      result.complete = false
      continue
    }
    if (manifest.isSymbolicLink() || !manifest.isFile()) {
      issues.add('backup-source-unsafe', 'profiles')
      result.complete = false
      continue
    }
    let patch
    try { patch = await lstat(join(dir, 'cordis.patch.yml')) } catch (error) {
      if (error?.code === 'ENOENT') patch = null
      else {
        issues.add(estimateFsFailureCode(error), 'profiles')
        result.complete = false
        patch = null
      }
    }
    if (patch !== null && (patch.isSymbolicLink() || !patch.isFile())) {
      issues.add('backup-source-unsafe', 'profiles')
      result.complete = false
      continue
    }
    result.profiles += 1
    result.files += 1
    result.bytes = safeEstimateSum(result.bytes, manifest.size)
    if (patch !== null) {
      result.files += 1
      result.bytes = safeEstimateSum(result.bytes, patch.size)
    }
  }
  return result
}

async function estimateBackupAvailableBytes(backupDir, issues) {
  let info
  try { info = await lstat(backupDir) } catch (error) {
    if (error?.code !== 'ENOENT') {
      issues.add('backup-filesystem-unavailable', 'backup-filesystem')
      return null
    }
  }
  if (info !== undefined && (info.isSymbolicLink() || !info.isDirectory())) {
    issues.add('backup-directory-unavailable', 'backup-filesystem')
    return null
  }
  let current = resolve(backupDir)
  for (let attempt = 0; attempt < 256; attempt += 1) {
    try {
      const stats = await statfs(current, { bigint: true })
      if (stats.bsize <= 0n) {
        issues.add('backup-filesystem-unavailable', 'backup-filesystem')
        return null
      }
      const bytes = stats.bavail * stats.bsize
      const max = BigInt(Number.MAX_SAFE_INTEGER)
      return Number(bytes > max ? max : bytes)
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        issues.add('backup-filesystem-unavailable', 'backup-filesystem')
        return null
      }
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  }
  issues.add('backup-filesystem-unavailable', 'backup-filesystem')
  return null
}

async function estimateBackupStorages(dshHome, selectedFiles, issues) {
  const result = { files: 0, bytes: 0, selected: [...selectedFiles], complete: true }
  if (selectedFiles.length === 0) return result
  const root = join(dshHome, 'storages')
  let rootInfo
  try { rootInfo = await lstat(root) } catch (error) {
    if (error?.code === 'ENOENT') return result
    issues.add(estimateFsFailureCode(error), 'storages')
    result.complete = false
    return result
  }
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    issues.add('backup-source-unsafe', 'storages')
    result.complete = false
    return result
  }
  for (const file of selectedFiles) {
    if (!BACKUP_STORAGE_FILES.includes(file)) continue
    let info
    try { info = await lstat(join(root, file)) } catch (error) {
      if (error?.code === 'ENOENT') continue
      issues.add(estimateFsFailureCode(error), 'storages')
      result.complete = false
      continue
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      issues.add('backup-source-unsafe', 'storages')
      result.complete = false
      continue
    }
    result.files += 1
    result.bytes = safeEstimateSum(result.bytes, info.size)
  }
  return result
}

async function estimateBackup(ctx, dshHome, dshVersion, options = {}) {
  const issues = createBackupEstimateIssues()
  let available = true
  let homeReadable = true
  try {
    const info = await lstat(dshHome)
    if (!info.isDirectory() && !info.isSymbolicLink()) {
      issues.add('backup-source-unsafe', 'home')
      available = false
      homeReadable = false
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      issues.add(estimateFsFailureCode(error), 'home')
      available = false
      homeReadable = false
    }
  }
  const selectedStorages = normalizeBackupStorageSelection(options?.includeStorages)
  const sessions = homeReadable
    ? await estimateBackupSessions(ctx, dshHome, issues)
    : { count: 0, files: 0, directories: 0, bytes: 0, complete: false, mode: 'filesystem' }
  const config = homeReadable
    ? await estimateBackupConfig(dshHome, issues)
    : { files: 0, missing: 0, bytes: 0, complete: false }
  const profiles = homeReadable
    ? await estimateBackupProfiles(dshHome, issues)
    : { profiles: 0, files: 0, bytes: 0, complete: false }
  const storages = homeReadable
    ? await estimateBackupStorages(dshHome, selectedStorages, issues)
    : { files: 0, bytes: 0, selected: selectedStorages, complete: false }
  const storageMeta = homeReadable ? await inspectStoragesMeta(dshHome) : null
  const metaBytes = backupMetadataPayload(dshVersion, new Date(), {
    storageVersions: storageMeta?.storageVersions,
    includedStorages: selectedStorages,
  }).length
  const totalBytes = safeEstimateSum(
    safeEstimateSum(safeEstimateSum(safeEstimateSum(sessions.bytes, config.bytes), profiles.bytes), storages.bytes),
    metaBytes,
  )
  const availableBytes = await estimateBackupAvailableBytes(join(dshHome, 'backups'), issues)
  if (availableBytes === null) available = false
  const stagingBytes = totalBytes
  const archiveFileCount = safeEstimateSum(sessions.files, safeEstimateSum(config.files, safeEstimateSum(profiles.files, storages.files))) + 1
  const archiveBytes = safeEstimateSum(
    totalBytes,
    safeEstimateSum(Math.max(64 * 1024, Math.ceil(totalBytes / 100)), archiveFileCount * BACKUP_ESTIMATE_TAR_ENTRY_OVERHEAD_BYTES),
  )
  const requiredBytes = safeEstimateSum(stagingBytes, archiveBytes)
  const complete = available && sessions.complete && config.complete && profiles.complete && storages.complete
  const sufficient = availableBytes === null
    ? null
    : availableBytes < requiredBytes
      ? false
      : complete
        ? true
        : null
  return {
    available,
    complete,
    checkedAt: Date.now(),
    issues: issues.list(),
    sections: {
      sessions,
      config,
      profiles,
      ...(selectedStorages.length > 0 ? { storages } : {}),
      meta: { bytes: metaBytes },
    },
    ...(storageMeta !== null ? {
      coverage: {
        included: ['sessions', 'config', 'profiles', ...selectedStorages.map((name) => `storages/${name}`)],
        excluded: ['attachments', 'credentials', 'node_modules', 'pnpm-store', 'storages-cache-and-third-party'],
        storages: storageMeta,
      },
    } : {}),
    totalBytes,
    temporary: {
      stagingBytes,
      archiveBytes,
      requiredBytes,
      availableBytes,
      sufficient,
      approximate: true,
    },
    limits: { maxArchiveBytes: MAX_BACKUP_COMPRESSED_BYTES },
  }
}

// —— 会话目录持久化 seam（v0.45.1）——
// 活跃 agent 会话的 .jsonl.zstd 持续追加，文件复制 + stat 前后校验必然失败（backup-source-changed）。
// 会话读取改走 sessionPersistence 的承诺前缀 seam：readRaw 内部 stat-读-stat 自循环等待稳定窗口，
// 永不因写入失败；内容写回时按后端物理格式重编码（node:zlib 原生 zstd、校验和帧、
// 首帧=恰一行 header，与 dsh-session-persistence-jsonl 的写入布局一致）。
const zstdCompressAsync = promisify(zstdCompress)
const zstdFrameOptions = { params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 } }

async function compressZstdFrame(input) {
  return zstdCompressAsync(input, zstdFrameOptions)
}

// 列出持久化会话的合法归档相对路径（同步到 locate 输出的物理路径，越界即跳过）。
async function locatePersistedSessions(persistence, sessionsRoot) {
  const entries = []
  for (const snapshot of await persistence.listSnapshots()) {
    let location
    try { location = persistence.locate(snapshot.header) } catch (_) { continue }
    if (typeof location?.path !== 'string') continue
    const rel = relative(sessionsRoot, location.path)
    // relative() 在 Windows 返回原生反斜杠；只拒绝越界或不能安全归档的路径段。
    if (rel.includes('\0') || /^[A-Za-z]:/.test(rel) || rel.split(sep).some((part) => part === '' || part === '.' || part === '..' || part.includes('/') || part.includes('\\'))) continue
    entries.push({ id: String(snapshot.header.id), path: location.path, rel })
  }
  return entries
}

// 把持久化会话写入暂存树：readRaw 稳定读取 → zstd 重编码（header 独立首帧）→ 逐会话上报进度；
// 损坏日志回退物理字节复制（旧语义：逐字节保真，由恢复后后端自行裁决）。
async function stagePersistedSessions(persistence, sessionsRoot, targetRoot, entries, onCopied) {
  for (const entry of entries) {
    const target = join(targetRoot, entry.rel)
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    let content
    try {
      const raw = await persistence.readRaw(entry.id)
      content = typeof raw?.content === 'string' ? raw.content : undefined
    } catch (_) { content = undefined }
    if (content === undefined) {
      await copyStableFile(entry.path, target)
      try { const info = await stat(target); onCopied(info.size) } catch (_) {}
      continue
    }
    const newline = content.indexOf('\n')
    let encoded
    if (newline < 0) {
      encoded = await compressZstdFrame(content)
    } else {
      const header = content.slice(0, newline + 1)
      const body = content.slice(newline + 1)
      const frames = [await compressZstdFrame(header)]
      if (body.length > 0) frames.push(await compressZstdFrame(body))
      encoded = Buffer.concat(frames)
    }
    await writeFile(target, encoded, { mode: 0o600 })
    onCopied(encoded.length)
  }
}

async function publishBackupExclusively(source, target) {
  // link 原子拒绝同名目标；不能退回可能覆盖既有归档的 rename。
  try {
    await link(source, target)
  } catch (error) {
    if (error?.code === 'EEXIST') throw Object.assign(new Error('backup-name-collision'), { code: 'backup-name-collision' })
    if (['EACCES', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(error?.code)) {
      throw new Error('backup-publish-link-failed', { cause: error })
    }
    throw error
  }
}

// 暂存清理不改变发布结果；Windows 上扫描器可能短暂占用刚关闭的文件。
function discardBackupTemporary(path) {
  return rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {})
}

async function createBackupAttempt(ctx, dshHome, backupDir, name, validateArchive, onProgress = () => {}, verifyArchive, options = {}) {
  // 会话目录优先走持久化 seam（稳定读取，v0.45.1）；不可用（旧宿主/后端缺失/读取失败）时回退
  // fs.cp 整树复制 + stat 前后校验，第二次整次重试兜底，失败不发布不完整归档。
  const workspace = join(backupDir, `.staging-${randomUUID()}`)
  await mkdir(workspace, { recursive: true, mode: 0o700 })
  const temporary = join(backupDir, `.${name}.${randomUUID()}.tmp`)
  try {
    // 进度：复制阶段按真实字节上报；打包/校验阶段上报归档体积（大小 ≈ 源字节，zstd 数据近不可压缩）。
    const sessionsSource = join(dshHome, 'sessions')
    const configNames = BACKUP_CONFIG_FILES
    // 每个 profile 的常驻常规文件：0.1.7-alpha.1 起 `cordis.patch.yml` 是 Profile 的用户配置层
    // （bundle 之上、settings 的真正落点），只带 package.json 会「备份成功但配置全丢」。
    const profileNames = BACKUP_PROFILE_FILES
    const selectedStorages = normalizeBackupStorageSelection(options?.includeStorages)
    const storageMeta = await inspectStoragesMeta(dshHome)
    const storagesSource = join(dshHome, 'storages')
    const actualStorages = []
    let storagesBytes = 0
    if (selectedStorages.length > 0 && await pathExists(storagesSource)) {
      const rootInfo = await lstat(storagesSource)
      if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw Object.assign(new Error('backup-source-unsafe'), { code: 'backup-source-unsafe' })
      for (const file of selectedStorages) {
        const srcPath = join(storagesSource, file)
        if (!(await pathExists(srcPath))) continue
        const info = await lstat(srcPath)
        if (!info.isFile() || info.isSymbolicLink()) throw Object.assign(new Error('backup-source-unsafe'), { code: 'backup-source-unsafe' })
        actualStorages.push(file)
        storagesBytes += info.size
      }
    }
    // 备份时版本信息（归档 `meta/backup.json`）先落定载荷：它要计入总量口径，
    // 才不至于让复制阶段出现「已复制 > 总量」的假象。
    const metaPayload = backupMetadataPayload(dshVersion, backupCreatedAtFromName(name), {
      storageVersions: storageMeta?.storageVersions,
      includedStorages: actualStorages,
    })
    const metaBytes = metaPayload.length
    let configBytes = 0
    for (const file of configNames) configBytes += await sumBackupTree(join(dshHome, file))
    let profilesBytes = 0
    const profilesRoot = join(dshHome, 'profiles')
    if (await pathExists(profilesRoot)) {
      for (const entry of await readdir(profilesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        for (const file of profileNames) {
          try {
            const info = await lstat(join(profilesRoot, entry.name, file))
            if (info.isFile()) profilesBytes += info.size
          } catch (_) {}
        }
      }
    }
    // seam 探测 + 会话条目定位（失败即整体回退文件复制）。
    const persistence = ctx.get('sessionPersistence')
    let persistedEntries
    const persistenceSeam = persistence !== undefined && persistence.supportsRawArtifacts === true
      && typeof persistence.listSnapshots === 'function' && typeof persistence.readRaw === 'function'
      && typeof persistence.locate === 'function'
    if (persistenceSeam) {
      try { persistedEntries = await locatePersistedSessions(persistence, sessionsSource) } catch (_) { persistedEntries = undefined }
    }
    let sessionsBytes = 0
    if (persistedEntries !== undefined) {
      for (const entry of persistedEntries) {
        try { const info = await lstat(entry.path); if (info.isFile()) sessionsBytes += info.size } catch (_) {}
      }
    } else if (await pathExists(sessionsSource)) sessionsBytes = await sumBackupTree(sessionsSource)
    const totalBytes = sessionsBytes + configBytes + profilesBytes + storagesBytes + metaBytes
    let copiedBytes = 0
    // 快照形状恒定：任何阶段都带全部字段，客户端轮询无需按阶段判形。
    const report = (phase, archiveBytes) => onProgress({ phase, copiedBytes, totalBytes, archiveBytes })
    const onCopied = (bytes) => {
      copiedBytes += bytes
      report('copy', 0)
    }
    report('copy', 0)

    const sessionsTarget = join(workspace, 'sessions')
    if (persistedEntries !== undefined) {
      await mkdir(sessionsTarget, { recursive: true, mode: 0o700 })
      await stagePersistedSessions(persistence, sessionsSource, sessionsTarget, persistedEntries, onCopied)
    } else {
      if (await pathExists(sessionsSource)) {
        const info = await lstat(sessionsSource)
        if (!info.isDirectory() || info.isSymbolicLink()) throw Object.assign(new Error('backup-source-unsafe'), { code: 'backup-source-unsafe' })
        await copyBackupTree(sessionsSource, sessionsTarget, onCopied)
      } else await mkdir(sessionsTarget, { recursive: true })
    }

    const configDir = join(workspace, 'config')
    await mkdir(configDir, { recursive: true })
    for (const file of configNames) {
      const source = join(dshHome, file)
      if (await pathExists(source)) {
        const info = await lstat(source)
        if (!info.isFile() || info.isSymbolicLink()) throw Object.assign(new Error('backup-source-unsafe'), { code: 'backup-source-unsafe' })
        await copyStableFile(source, join(configDir, file), onCopied)
      }
    }

    const profilesSource = join(dshHome, 'profiles')
    const profilesTarget = join(workspace, 'profiles')
    await mkdir(profilesTarget, { recursive: true })
    if (await pathExists(profilesSource)) {
      const info = await lstat(profilesSource)
      if (!info.isDirectory() || info.isSymbolicLink()) throw Object.assign(new Error('backup-source-unsafe'), { code: 'backup-source-unsafe' })
      for (const entry of await readdir(profilesSource, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === '.' || entry.name === '..' || entry.name.includes('/') || entry.name.includes('\\')) continue
        const manifest = join(profilesSource, entry.name, 'package.json')
        if (!(await pathExists(manifest))) continue
        const manifestInfo = await lstat(manifest)
        if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) throw Object.assign(new Error('backup-source-unsafe'), { code: 'backup-source-unsafe' })
        const target = join(profilesTarget, entry.name)
        await mkdir(target, { recursive: true })
        await copyStableFile(manifest, join(target, 'package.json'), onCopied)
        // Profile 补丁层：存在才收；符号链接/非常规文件一律拒绝（与 package.json 同护栏）。
        const patch = join(profilesSource, entry.name, 'cordis.patch.yml')
        if (await pathExists(patch)) {
          const patchInfo = await lstat(patch)
          if (!patchInfo.isFile() || patchInfo.isSymbolicLink()) throw Object.assign(new Error('backup-source-unsafe'), { code: 'backup-source-unsafe' })
          await copyStableFile(patch, join(target, 'cordis.patch.yml'), onCopied)
        }
      }
    }

    if (actualStorages.length > 0) {
      const storagesTarget = join(workspace, 'storages')
      await mkdir(storagesTarget, { recursive: true, mode: 0o700 })
      for (const file of actualStorages) {
        await copyStableFile(join(storagesSource, file), join(storagesTarget, file), onCopied)
      }
    }

    await assertSafeBackupTree(workspace)
    // 备份时版本信息：写进归档 `meta/backup.json`，与文件名里的版本段互为印证。
    // 放在暂存树与打包之间——先写后打，tar 的条目集合天然包含它；字节计入复制阶段
    // （`copiedBytes` 是「已复制」而非「已从源读取」的诚实口径，进度条不会超 100%）。
    await mkdir(join(workspace, BACKUP_META_DIR), { recursive: true, mode: 0o700 })
    await writeFile(join(workspace, BACKUP_META_DIR, BACKUP_META_FILE), metaPayload, { mode: 0o600 })
    onCopied(metaPayload.length)
    onProgress({ phase: 'archive', copiedBytes, totalBytes, archiveBytes: 0 })
    // 打包阶段采样临时归档体积（500ms best-effort）：tar 结束即停；停标后完成的采样不再上报，避免阶段回跳。
    let sampling = false
    let sampleArchive = null
    try {
      sampling = true
      sampleArchive = (async () => {
        while (sampling) {
          await new Promise((resolve) => setTimeout(resolve, 500))
          if (!sampling) break
          try {
            const info = await stat(temporary)
            if (!sampling) break
            onProgress({ phase: 'archive', copiedBytes, totalBytes, archiveBytes: info.size })
          } catch (_) {}
        }
      })()
      const tarRoots = ['sessions', 'config', 'profiles', 'meta', ...(actualStorages.length > 0 ? ['storages'] : [])]
      const volatileSource = await runTar(ctx, workspace, ['-czf', temporary, ...tarRoots])
      // 退出码 1 只说明 tar 认为某个文件在读取期间变化过，不能据此判定归档好坏：
      // 拿归档回头核对暂存树，逐条目全等才继续，任何差异都判为不完整并拒绝发布。
      if (volatileSource) {
        if (typeof verifyArchive !== 'function') throw Object.assign(new Error('backup-source-changed'), { code: 'backup-source-changed' })
        const volatileInfo = await stat(temporary)
        await verifyArchive({ id: backupId(name), name, path: temporary, sizeBytes: volatileInfo.size, mtimeMs: volatileInfo.mtimeMs }, workspace)
      }
    } finally {
      sampling = false
      if (sampleArchive !== null) await sampleArchive.catch(() => {})
    }
    const archiveInfo = await stat(temporary)
    if (typeof validateArchive === 'function') {
      onProgress({ phase: 'validate', copiedBytes, totalBytes, archiveBytes: archiveInfo.size })
      if (archiveInfo.size <= 0 || archiveInfo.size > MAX_BACKUP_COMPRESSED_BYTES) throw Object.assign(new Error('backup-size-limit'), { code: 'backup-size-limit' })
      const report = await validateArchive({ id: backupId(name), name, path: temporary, sizeBytes: archiveInfo.size, mtimeMs: archiveInfo.mtimeMs })
      if (report?.validForRestore !== true) {
        const issue = report?.issues?.[0]?.code
        const error = Object.assign(new Error(issue || 'backup-archive-invalid'), { code: issue || 'backup-archive-invalid' })
        throw error
      }
    }
    const finalPath = join(backupDir, name)
    if (await pathExists(finalPath)) throw new Error('backup-name-collision')
    onProgress({ phase: 'publish', copiedBytes, totalBytes, archiveBytes: archiveInfo.size })
    await publishBackupExclusively(temporary, finalPath)
    try { await chmod(finalPath, 0o600) } catch (_) {}
  } finally {
    await discardBackupTemporary(temporary)
    await discardBackupTemporary(workspace)
  }
}

async function createBackup(ctx, dshHome, backupDir, name, validateArchive, onProgress = () => {}, verifyArchive, options = {}) {
  const snapshot = await listBackups(dshHome)
  if (snapshot.items.some((item) => item.name === name)) throw new Error('backup-name-collision')
  let lastError
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await createBackupAttempt(ctx, dshHome, backupDir, name, validateArchive, onProgress, verifyArchive, options)
      const result = await listBackups(dshHome)
      return { item: result.items.find((item) => item.name === name), ...result }
    } catch (error) {
      lastError = error
      if (attempt === 0 && isRetryableBackupError(error)) continue
      throw error
    }
  }
  throw lastError
}

async function deleteBackup(dshHome, id) {
  if (typeof id !== 'string' || id.length === 0) return undefined
  const snapshot = await listBackups(dshHome)
  const item = snapshot.items.find((candidate) => candidate.id === id)
  if (item === undefined) return undefined
  await unlink(join(dshHome, 'backups', basename(item.name)))
  return listBackups(dshHome)
}

async function exportBackup(dshHome, downloadTokens, id) {
  const item = await backupItemForId(dshHome, id)
  if (item === undefined) return undefined
  const info = await lstat(item.path)
  if (!info.isFile()) return undefined
  const now = Date.now()
  for (const [key, entry] of downloadTokens) if (entry.expires <= now) downloadTokens.delete(key)
  while (downloadTokens.size >= 64) downloadTokens.delete(downloadTokens.keys().next().value)
  const token = randomUUID()
  downloadTokens.set(token, { name: item.name, path: item.path, dev: info.dev, ino: info.ino, size: info.size, ctimeMs: info.ctimeMs, expires: now + 60000 })
  return { name: item.name, url: `/dsh-backup-download?token=${token}` }
}

// 备份归档的文件名在创建时即固定为「时间戳 + 备份时的 DSH 版本」，导入侧只做文件名
// 白名单校验（版本段可选，见 BACKUP_NAME）：导入是「把用户手里的归档原样放回 backups 目录」，
// 版本事实以归档内的 meta/backup.json 为准，不改名、不重写。
async function importBackup(dshHome, name, encoded, validatePath) {
  if (typeof name !== 'string' || !BACKUP_NAME.test(name) || typeof encoded !== 'string' || encoded.length === 0) return undefined
  // 只线性扫描字符；对大文件使用重复分组正则会耗尽 V8 正则调用栈。
  // 长度、填充位置和解码后重新编码的逐字节一致性仍共同约束规范 Base64。
  if (encoded.length > Math.ceil(MAX_BACKUP_TRANSFER_BYTES / 3) * 4 + 8 || encoded.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(encoded)) return undefined
  const padding = encoded.indexOf('=')
  if (padding !== -1 && (padding < encoded.length - 2 || !/^[A-Za-z0-9+/]{2,3}={1,2}$/.test(encoded.slice(-4)))) return undefined
  const data = Buffer.from(encoded, 'base64')
  if (data.length === 0 || data.length > MAX_BACKUP_TRANSFER_BYTES || data.toString('base64') !== encoded) return undefined
  const backupDir = join(dshHome, 'backups')
  await mkdir(backupDir, { recursive: true, mode: 0o700 })
  const target = join(backupDir, basename(name))
  if (basename(name) !== name) return undefined
  const temporary = join(backupDir, `.${name}.${randomUUID()}.import`)
  if (await pathExists(target)) return undefined
  try {
    await writeFile(temporary, data, { mode: 0o600 })
    if (typeof validatePath === 'function') {
      const report = await validatePath({ id: backupId(name), name, path: temporary, sizeBytes: data.length, mtimeMs: Date.now() })
      if (report?.validForRestore !== true) throw Object.assign(new Error('backup-archive-invalid'), { code: 'backup-archive-invalid' })
    }
    try { await publishBackupExclusively(temporary, target) } catch (error) {
      if (error?.code === 'backup-name-collision') return undefined
      throw error
    }
  } finally {
    await discardBackupTemporary(temporary)
  }
  return listBackups(dshHome)
}

function usageHour(time) {
  return new Date(time).toISOString().slice(0, 13)
}

function localDayForHour(hour, timezoneOffsetMinutes = 0) {
  const offset = Number.isFinite(Number(timezoneOffsetMinutes)) ? Math.max(-840, Math.min(840, Number(timezoneOffsetMinutes))) : 0
  const utcTime = Date.parse(`${hour}:00:00.000Z`)
  return new Date(utcTime - offset * 60 * 1000).toISOString().slice(0, 10)
}

// 小时桶 → 本地「星期 × 小时」格键（打卡图）。与 localDayForHour 同一套时区折算：
// 先按客户端偏移平移 UTC 时刻，再用 getUTC* 读取平移后的本地分量，不依赖宿主所在时区。
// weekday 以周一为 0，与客户端热力日历的行序一致。
function localWeekdayHourForHour(hour, timezoneOffsetMinutes = 0) {
  const offset = Number.isFinite(Number(timezoneOffsetMinutes)) ? Math.max(-840, Math.min(840, Number(timezoneOffsetMinutes))) : 0
  const utcTime = Date.parse(`${hour}:00:00.000Z`)
  if (!Number.isFinite(utcTime)) return undefined
  const shifted = new Date(utcTime - offset * 60 * 1000)
  return { weekday: (shifted.getUTCDay() + 6) % 7, hour: shifted.getUTCHours() }
}

// 项目文件夹被删时只在「按项目」维度隐藏其入口；总量、日期桶与模型明细仍保留该段历史用量。
function usageProjectMissing(project) {
  if (typeof project?.path !== 'string' || project.path.length === 0) return false
  try {
    return !existsSync(project.path)
  } catch (_) {
    return false
  }
}

function emptyUsageTotals() {
  return { steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

function addUsageTotals(target, source) {
  target.steps += source.steps || 0
  target.inputTokens += source.inputTokens || 0
  target.outputTokens += source.outputTokens || 0
  target.cacheReadTokens += source.cacheReadTokens || 0
  target.cacheWriteTokens += source.cacheWriteTokens || 0
  return target
}

function cacheHitRate(totals) {
  const denominator = totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens
  return denominator === 0 ? 0 : totals.cacheReadTokens / denominator
}

function projectForSession(registry, { id, cwd }, previous) {
  // 新宿主允许同目录多工作区、跨目录归属。未归属会话只按 cwd 自成一组。
  if (registry?.environments != null) {
    try {
      const owner = registry.resolveBySession(id)
      if (owner != null) {
        return { id: String(owner.id), title: String(owner.title || owner.id), path: workspaceDirectory(registry, owner) ?? null }
      }
    } catch {
      if (previous) return previous
    }
    return cwdProject(cwd)
  }
  if (typeof cwd !== 'string' || cwd.length === 0) return { id: 'ungrouped', title: 'Ungrouped', path: null }
  let workspaces = []
  if (registry !== undefined) {
    try {
      const listed = registry.list()
      workspaces = Array.isArray(listed) ? listed : [...listed]
    } catch (_) {}
  }
  const absoluteCwd = resolve(cwd)
  let selected
  for (const workspace of workspaces) {
    const workspacePath = workspaceDirectory(registry, workspace)
    if (workspacePath === undefined) continue
    const child = relative(workspacePath, absoluteCwd)
    if (child === '..' || child.startsWith(`..${sep}`) || resolve(workspacePath, child) !== absoluteCwd) continue
    if (selected === undefined || workspacePath.length > selected.path.length) {
      selected = { id: String(workspace.id), title: String(workspace.title || workspace.id), path: workspacePath }
    }
  }
  return selected || cwdProject(cwd)
}

function cwdProject(cwd) {
  if (typeof cwd !== 'string' || cwd.length === 0) return { id: 'ungrouped', title: 'Ungrouped', path: null }
  const path = resolve(cwd)
  return { id: `cwd:${path}`, title: basename(path) || path, path }
}

function revisionKey(revision) {
  return typeof revision === 'string' ? revision : JSON.stringify(revision)
}

function createUsageIndex() {
  return { version: USAGE_INDEX_VERSION, updatedAt: 0, sessions: {}, failedSessions: [] }
}

// 版本迁移：**只在确知折叠口径落后时才重折**（见 USAGE_FOLD_ALIGNED_FROM_INDEX_VERSION）。
// 所有旧摘要一律保留——未标记 detached 的条目可能源文件已在升级前被删除（此前未标 detached），
// 也可能源文件仍在；绝不能在迁移时丢弃，更不能无差别重折。口径已对齐的版本直接沿用旧桶
// （revision 未变的会话连读都不读）；只有口径落后才打 rebuildPending 强制从 seq 0 重折。标记
// 跨重启保留：源已删则转 detached 留全历史，源仍在则重折成功才替换、失败保留旧摘要下次再试。
function migrateUsageIndex(parsed) {
  const fromIndexVersion = Number.isSafeInteger(parsed?.version) ? parsed.version : 0
  const needsRefold = fromIndexVersion < USAGE_FOLD_ALIGNED_FROM_INDEX_VERSION
  const sessions = {}
  if (parsed?.sessions !== null && typeof parsed?.sessions === 'object') {
    for (const [id, session] of Object.entries(parsed.sessions)) {
      if (session !== null && typeof session === 'object') {
        const migrated = structuredClone(session)
        // detached 条目没有重折材料（源文件已删），永远只保留不重折。
        if (needsRefold && migrated.detached !== true) {
          migrated.rebuildPending = true
        } else {
          // 口径未变（或条目不可重折）：清掉历史升级可能残留的待重建标记，否则它会让这个
          // 会话在每次刷新时被反复全量重读——旧日志读不动时正是「每次刷新都报失败」的来源。
          delete migrated.rebuildPending
        }
        sessions[id] = migrated
      }
    }
  }
  return { version: USAGE_INDEX_VERSION, updatedAt: 0, sessions, failedSessions: [] }
}

async function loadUsageIndex(dshHome) {
  try {
    const parsed = JSON.parse(await readFile(join(dshHome, USAGE_INDEX_FILE), 'utf8'))
    if (typeof parsed?.sessions !== 'object' || parsed.sessions === null) return createUsageIndex()
    if (parsed.version !== USAGE_INDEX_VERSION) {
      const migrated = migrateUsageIndex(parsed)
      migratedUsageIndexes.add(migrated)
      return migrated
    }
    return parsed
  } catch (error) {
    if (error?.code === 'ENOENT') return createUsageIndex()
    return createUsageIndex()
  }
}

async function saveUsageIndex(dshHome, index) {
  await mkdir(dshHome, { recursive: true })
  const target = join(dshHome, USAGE_INDEX_FILE)
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(index), { mode: 0o600 })
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true })
  }
}

// ── 远端额度（v0.18）：kind 映射存取、方言解析、节流状态机 ─────────────

function createEmptyQuotaConfig() {
  return { version: QUOTA_CONFIG_VERSION, kinds: {}, resetCards: [], allowedHosts: {}, realmCaps: {}, paused: {} }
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
  return { version: QUOTA_CONFIG_VERSION, kinds, resetCards: normalizeResetCards(parsed.resetCards), allowedHosts: normalizeQuotaAllowedHosts(parsed.allowedHosts), realmCaps: normalizeQuotaRealmCaps(parsed.realmCaps), paused: normalizeQuotaPaused(parsed.paused) }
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
  await mkdir(dshHome, { recursive: true })
  const target = join(dshHome, QUOTA_CONFIG_FILE)
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(config), { mode: 0o600 })
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true })
  }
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
  }
}

/** 一个 provider 配置对象 → 额度行的统一归一化（两代配置源共用同一形状契约）。 */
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

/** settings llm-pi-ai 段 → provider 行；级联提取，任一代配置源不可用即安全降级为空表。
 * 旧版（0.1.5~0.1.6）读 `settings.get`；新版（0.1.7-alpha.1）无 get，改读 `describe()`。
 * 都没有时返回空表——调用方 `readQuotaProfiles` 会用运行时渠道别名兜底。 */
function readLlmProviders(settings) {
  try {
    if (typeof settings?.get === 'function') {
      const section = settings.get('llm-pi-ai')
      const direct = normalizeLlmProviderEntries(section?.providers)
      if (direct.length > 0) return direct
    }
  } catch (_) {
    // 旧读法抛错（例如新版 services 的 get 已不可用）→ 继续尝试新版读法。
  }
  return readLlmProvidersFromDescribe(settings)
}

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

// Key 发现链：settings apiKeyEnv → 凭据库按 kind 线索名 → 环境变量（含旧名兼容）。
// 全落空 → undefined（credential-missing）；显式声明了 apiKeyEnv 却取不到 → credentials-unavailable
// （有明确意图却无处取 key，与「从未配置」区分）。
async function discoverQuotaCredential(ctx, kind, profile) {
  const policy = quotaCredentialPolicy(kind, profile)
  const attempted = [...policy.hints]
  const formatCredential = (value) => policy.format(value)
  const envHas = (name) => typeof process.env[name] === 'string' && process.env[name].trim() !== ''
  const credentials = ctx.get('credentials')
  if (credentials !== undefined && typeof credentials.resolve === 'function') {
    for (const name of attempted) {
      try {
        const hit = await Promise.resolve(credentials.resolve(name))
        if (hit !== undefined && typeof hit.value === 'string' && hit.value !== '') {
          return formatCredential(hit.value)
        }
      } catch (_) {}
    }
  } else if (profile.apiKeyEnv !== '' && !attempted.some(envHas)) {
    throw new Error('credentials-unavailable')
  }
  for (const name of attempted) {
    const value = process.env[name]
    if (typeof value === 'string' && value.trim() !== '') return formatCredential(value.trim())
  }
  return undefined
}

// 凭据可用性探测（v0.31：自动识别的 DeepSeek 行在 API KEY 未配置时整行不下发）。
// 走与真实查询相同的发现链，发现即视为配置完成；任何异常按未配置处理——调用方静默隐藏该行，
// 绝不外呼、绝不下发错误提示（进入余额查询标签页自动识别一次、失败不提示）。
async function quotaCredentialConfigured(ctx, kind, profile) {
  try {
    return typeof (await discoverQuotaCredential(ctx, kind, profile)) === 'string'
  } catch (_) {
    return false
  }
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

function usageFailure(event) {
  if (event.type === 'llm/retry') return event.data?.failure
  if (event.type === 'turn/end' && event.data?.reason?.kind === 'error') return event.data.reason.error
  return undefined
}

function recentErrorTime(time) {
  return Number.isFinite(time) && time >= Date.now() - USAGE_ERROR_WINDOW_MS
}

function addUsageError(session, event, model) {
  const failure = usageFailure(event)
  if (failure === undefined) return false
  if (!recentErrorTime(event.time)) return true
  if (session.modelErrors === undefined) session.modelErrors = {}
  const provider = event.type === 'llm/retry' && typeof event.data?.provider === 'string' ? event.data.provider : model.provider
  const errorModel = provider === model.provider ? model.model : 'unknown'
  const code = typeof failure.code === 'string' && failure.code.length > 0 ? failure.code : 'UNKNOWN'
  const status = Number.isSafeInteger(failure.status) ? failure.status : null
  const key = `${provider}/${errorModel}|${code}|${status === null ? '-' : status}`
  const current = session.modelErrors[key] || { key, provider, model: errorModel, code, status, message: String(failure.message || code), recentTimes: [] }
  current.recentTimes.push(event.time)
  session.modelErrors[key] = current
  return true
}

function toolResultBlock(event) {
  if (event.type !== 'tool/result') return undefined
  const message = event.data?.message
  if (message?.role === 'tool' || typeof message?.toolCallId === 'string') return message
  const content = message?.content
  return Array.isArray(content) ? content.find((block) => block?.type === 'tool-result') : undefined
}

function toolFailureCode(tool, code, message, isError) {
  const value = String(code || '').trim()
  if (/ABORT|CANCEL/i.test(value)) return undefined
  // Only the terminal status line belongs to Bash; stdout may quote other exits or cancellation logs.
  const exit = tool === 'bash' && message.match(/(?:^|\n)\[exit code:\s*(-?\d+)\]\s*$/i)
  if (exit && Number(exit[1]) !== 0) return `EXIT_${exit[1]}`
  if (!isError) return undefined
  if (value && value !== 'UNKNOWN' && value !== 'Error') return value
  if (/^\s*(?:(?:AbortError|Error):\s*)?(?:(?:operation|request|tool call|the operation was)\s+)?(?:aborted|cancelled|canceled)\b/i.test(message)) return undefined
  if (/requires reading\b/i.test(message)) return 'FS_NOT_OBSERVED'
  if (/cannot read[^\n]*as an image/i.test(message)) return 'IMAGE_NOT_SUPPORTED'
  if (/old_string was not found/i.test(message)) return 'OLD_STRING_NOT_FOUND'
  if (/no such file or directory|path[^\n]*not found/i.test(message)) return 'PATH_NOT_FOUND'
  if (/file access denied|permission denied|EACCES/i.test(message)) return 'PERMISSION_DENIED'
  if (/timed out|timeout/i.test(message)) return 'TOOL_TIMEOUT'
  return 'TOOL_ERROR'
}

function toolFailureMessage(tool, code) {
  if (code === 'FS_NOT_OBSERVED') return `${tool} requires reading <path> first — read the file, then retry`
  if (code === 'IMAGE_NOT_SUPPORTED') return `${tool} failed: the current model does not support image input; switch to an image-capable model`
  if (code === 'OLD_STRING_NOT_FOUND') return `${tool}: old_string was not found in <path>`
  if (code === 'PATH_NOT_FOUND') return `${tool} search failed: <path> not found`
  if (code === 'PERMISSION_DENIED') return `${tool} failed: permission denied for <path>`
  if (code === 'TOOL_TIMEOUT') return `${tool} timed out`
  if (code.startsWith('EXIT_')) return `${tool} command exited with code ${code.slice(5)}`
  return `${tool} failed (${code})`
}

function addToolError(session, event) {
  let tool
  let block
  if (event.type === 'tool/call') {
    if (session.toolCalls === undefined) session.toolCalls = {}
    session.toolCalls[String(event.data?.callId)] = String(event.data?.name || 'unknown')
    return true
  }
  if (event.type === 'tool/result') {
    if (event.surfaceOp !== 'append') return true
    block = toolResultBlock(event)
    const callId = String(block?.toolCallId || '')
    tool = session.toolCalls?.[callId] || 'unknown'
    if (session.toolCalls !== undefined) delete session.toolCalls[callId]
  } else if (event.type === 'tool/code-dispatch' || event.type === 'tool/ptc-dispatch') {
    tool = String(event.data?.name || 'unknown')
    block = event.data
  } else {
    return false
  }
  if (!recentErrorTime(event.time)) return true
  const text = Array.isArray(block?.content) ? block.content.findLast(item => item?.type === 'text')?.text : ''
  const code = toolFailureCode(tool, event.data?.error?.code, String(text || ''), block?.isError === true)
  if (code === undefined) return true
  if (session.toolErrors === undefined) session.toolErrors = {}
  const key = `${tool}|${code}`
  const current = session.toolErrors[key] || { key, tool, code, message: toolFailureMessage(tool, code), recentTimes: [] }
  current.recentTimes.push(event.time)
  session.toolErrors[key] = current
  return true
}

function pruneSessionErrors(session, cutoff) {
  let changed = false
  for (const field of ['modelErrors', 'toolErrors']) {
    for (const [key, error] of Object.entries(session[field] || {})) {
      const recent = Array.isArray(error.recentTimes) ? error.recentTimes : []
      const kept = recent.filter((time) => time >= cutoff)
      if (kept.length !== recent.length) changed = true
      error.recentTimes = kept
      if (kept.length === 0) {
        delete session[field][key]
        changed = true
      }
    }
  }
  return changed
}

// 只读预检：错误桶里的时间仍全部落在窗口内且非空时，本次刷新不必复制会话对象。
function hasPrunableUsageErrors(session, cutoff) {
  for (const field of ['modelErrors', 'toolErrors']) {
    const errors = session[field]
    if (errors === undefined || errors === null) continue
    for (const error of Object.values(errors)) {
      const recent = Array.isArray(error.recentTimes) ? error.recentTimes : []
      if (recent.length === 0) return true
      for (const time of recent) {
        if (!(time >= cutoff)) return true
      }
    }
  }
  return false
}

// 模型/工具报错聚合单一实现：折叠路径就地修剪后再汇总，概览摘要只读过滤不修剪。
// 仅在统计视图中归并 cwd 回退项。注册表里尚无用量的工作区和索引中保留的
// 历史工作区都参与歧义判断；不能用标题或父目录猜测会话归属。
function usageProjectAliases(index, registry) {
  const aliases = new Map()
  if (registry?.environments == null) return aliases
  const byPath = new Map()
  try {
    for (const workspace of registry.list()) {
      const path = workspaceDirectory(registry, workspace)
      if (!path || !workspace.id) continue
      const id = String(workspace.id)
      if (byPath.has(path) && byPath.get(path)?.id !== id) byPath.set(path, null)
      else byPath.set(path, { id, title: String(workspace.title || id), path })
    }
  } catch { return aliases }
  const fallbackPaths = new Set()
  for (const { project } of Object.values(index.sessions ?? {})) {
    const path = project?.path
    const owner = byPath.get(path)
    if (!owner) continue
    if (project.id === `cwd:${path}`) fallbackPaths.add(path)
    else if (project.id !== owner.id) byPath.set(path, null)
  }
  for (const path of fallbackPaths) {
    const owner = byPath.get(path)
    if (owner) aliases.set(`cwd:${path}`, owner)
  }
  return aliases
}

function collectUsageErrors(index, recentCutoff, aliases, prune = false) {
  const modelErrors = new Map()
  const toolErrors = new Map()
  for (const session of Object.values(index.sessions ?? {})) {
    if (prune) pruneSessionErrors(session, recentCutoff)
    const project = aliases.get(session.project.id) ?? session.project
    for (const error of Object.values(session.modelErrors || {})) {
      const times = Array.isArray(error.recentTimes) ? error.recentTimes : []
      const count = prune ? times.length : times.filter((time) => time >= recentCutoff).length
      if (count === 0) continue
      const key = `${project.id}|${error.key}`
      const aggregate = modelErrors.get(key) || {
        key: error.key, provider: error.provider, model: error.model, code: error.code,
        status: error.status, message: error.message, count: 0,
        projectId: project.id, projectTitle: project.title,
      }
      aggregate.count += count
      modelErrors.set(key, aggregate)
    }
    for (const error of Object.values(session.toolErrors || {})) {
      const times = Array.isArray(error.recentTimes) ? error.recentTimes : []
      const count = prune ? times.length : times.filter((time) => time >= recentCutoff).length
      if (count === 0) continue
      const key = `${project.id}|${error.key}`
      const aggregate = toolErrors.get(key) || {
        key: error.key, tool: error.tool, code: error.code, message: error.message, count: 0,
        projectId: project.id, projectTitle: project.title,
      }
      aggregate.count += count
      toolErrors.set(key, aggregate)
    }
  }
  const errorSort = (a, b) => b.count - a.count || a.key.localeCompare(b.key) || a.projectId.localeCompare(b.projectId)
  return { models: [...modelErrors.values()].sort(errorSort), tools: [...toolErrors.values()].sort(errorSort) }
}

// 概览只读摘要：不展开全量用量桶，不改写错误桶，读取同一份 48 小时窗口口径。
function usageErrorSummary(index, registry, now = Date.now()) {
  return {
    updatedAt: index.updatedAt,
    errors: collectUsageErrors(index, now - USAGE_ERROR_WINDOW_MS, usageProjectAliases(index, registry)),
  }
}

// 就地刷新时只复制会被改写的会话对象；错误桶要连条目一起浅拷贝，避免把旧索引共享的
// 对象改坏（保存失败时旧索引仍必须可用）。
function cloneUsageSessionForMutation(session) {
  const copy = { ...session }
  for (const field of ['modelErrors', 'toolErrors']) {
    const errors = session[field]
    if (errors === undefined || errors === null) continue
    const cloned = {}
    for (const [key, error] of Object.entries(errors)) {
      cloned[key] = { ...error, recentTimes: Array.isArray(error.recentTimes) ? [...error.recentTimes] : [] }
    }
    copy[field] = cloned
  }
  return copy
}

function validSessionOffset(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0) ? value : undefined
}

// —— 0.1.5 会话持久化双形态 seam（0.1.3-alpha.1 起公共面只剩 create/open/flush/stat/list，
// handle.read 返回 {eventState, events} 信封、inheritedEventCount 在 handle 上；旧
// listSnapshots/readFrom/readRaw 已移除）。以下两个函数是全插件唯一的 persistence 形状
// 收口：消费方只面对 {header, revision} 快照数组与 {events, inheritedEventCount} 读片，
// 不感知运行时差异。backup 的 readRaw 物理字节 seam 新公共面不再提供（物理整树 tar 回退
// 即 0.1.5 语义），不做双形态。
function persistenceListSnapshots(persistence) {
  // 两个方法在 0.1.1-rc.2 ~ 0.1.2-rc.1 上**同时在位且语义不同**：listSnapshots() 给
  // {header, revision}，list() 只给裸 header（当时 list 的契约就是「只列 metadata」）。
  // 先探测 list() 会拿到裸 header，消费方读 record.header.id 即 undefined.id 抛错——
  // 旧宿主上表现为模型统计永远建不起索引（其余功能不依赖这个形状，故只有统计坏掉）。
  // 0.1.3-alpha.2 起反过来：listSnapshots 移除，list() 的返回值升级成
  // {header, revision, sizeBytes}。故按「语义正确者优先」探测，与版本号无关。
  if (typeof persistence.listSnapshots === 'function') return persistence.listSnapshots()
  return persistence.list()
}

async function persistenceReadSlice(persistence, header, fromSeq) {
  if (typeof persistence.open === 'function') {
    const handle = await persistence.open(header.id, 'read')
    try {
      const read = await handle.read(fromSeq)
      return { events: usageReadEvents(read), inheritedEventCount: handle.inheritedEventCount }
    } finally {
      try { await handle.close() } catch (_) {}
    }
  }
  return persistence.readFrom(header.id, fromSeq)
}

// alpha.4 moves the fork cut out of SessionHeader and into body-bearing reads;
// older DSH releases expose it as header/meta.seedLength. Keep this normalization
// at the persistence seam so the usage fold never has to know which runtime spoke.
function inheritedEventCountFor(record, read) {
  const fromRead = validSessionOffset(read?.inheritedEventCount)
  if (fromRead !== undefined) return fromRead
  const fromMeta = validSessionOffset(read?.meta?.seedLength)
  if (fromMeta !== undefined) return fromMeta
  const fromHeader = validSessionOffset(record?.header?.seedLength)
  return fromHeader ?? 0
}

function usageReadStart(previous) {
  return previous === undefined ? 0 : Math.max(0, previous.lastSeq + 1)
}

function usageReadEvents(read) {
  if (!Array.isArray(read?.events)) throw new Error('invalid-session-events')
  return read.events
}

function foldUsageEvents(project, previous, events, inheritedEventCount = 0) {
  const cut = validSessionOffset(inheritedEventCount) ?? 0
  const session = previous || { revision: '', lastSeq: cut - 1, project, currentModel: null, hours: {} }
  session.project = project
  for (const event of events) {
    if (event.seq < cut) continue
    session.lastSeq = Math.max(session.lastSeq, event.seq)
    if (event.type === 'request/header') {
      const provider = event.data?.header?.config?.provider
      const model = event.data?.header?.config?.model
      if (typeof provider === 'string' && typeof model === 'string') session.currentModel = { provider, model, id: `${provider}/${model}` }
      continue
    }
    const model = session.currentModel || { provider: 'unknown', model: 'unknown', id: 'unknown/unknown' }
    if (addToolError(session, event)) continue
    if (addUsageError(session, event, model)) continue
    if (event.type !== 'assistant/message') continue
    // 提供方未上报 token 用量的步骤直接忽略：不计步骤、不建模型桶、不提示。
    if (event.data?.usage === undefined) continue
    const hour = usageHour(event.time)
    const bucket = session.hours[hour] || (session.hours[hour] = { totals: emptyUsageTotals(), models: {} })
    const modelBucket = bucket.models[model.id] || (bucket.models[model.id] = { id: model.id, provider: model.provider, model: model.model, totals: emptyUsageTotals() })
    const usage = event.data.usage
    const delta = emptyUsageTotals()
    delta.steps = 1
    delta.inputTokens = Number(usage.inputTokens) || 0
    delta.outputTokens = Number(usage.outputTokens) || 0
    delta.cacheReadTokens = Number(usage.cacheReadTokens) || 0
    delta.cacheWriteTokens = Number(usage.cacheWriteTokens) || 0
    addUsageTotals(bucket.totals, delta)
    addUsageTotals(modelBucket.totals, delta)
  }
  return session
}

// The index file is external input: a hand-edited or truncated cache must never break the RPC.
function usageFailedSessions(index) {
  return Array.isArray(index?.failedSessions) ? index.failedSessions.filter((failure) => failure !== null && typeof failure === 'object') : []
}

// publicUsage 是全索引的展开（548 会话 / 225 KB 量级），同一份索引在「读缓存 + 刷新」
// 两条路径上被连续取两次；按索引对象 + updatedAt + 时区记忆一槽即可，60 s 后失效以让
// 48 h 报错窗口自然滚出。WeakMap 不快照，索引换代后旧条目可回收。
const PUBLIC_USAGE_CACHE_TTL_MS = 60 * 1000
const publicUsageCache = new WeakMap()
function cachedPublicUsage(index, timezoneOffsetMinutes = 0, registry) {
  const offset = Number.isFinite(timezoneOffsetMinutes) ? timezoneOffsetMinutes : 0
  // `projects[].missing` 来自磁盘存在性，不是索引内容；项目目录被删/恢复时索引可以零变化，
  // 所以缓存键必须带上各项目路径的存在位，否则会继续下发旧的 missing。
  const visibility = usageProjectVisibilityKey(index)
  const aliases = usageProjectAliases(index, registry)
  const aliasKey = JSON.stringify([...aliases])
  const cached = publicUsageCache.get(index)
  if (cached !== undefined
    && cached.updatedAt === index.updatedAt
    && cached.offset === offset
    && cached.visibility === visibility
    && cached.aliasKey === aliasKey
    && Date.now() - cached.at < PUBLIC_USAGE_CACHE_TTL_MS) return cached.value
  const value = publicUsage(index, offset, aliases)
  publicUsageCache.set(index, { updatedAt: index.updatedAt, offset, visibility, aliasKey, at: Date.now(), value })
  return value
}

function usageProjectVisibilityKey(index) {
  const paths = new Set()
  for (const session of Object.values(index.sessions)) {
    const projectPath = session?.project?.path
    if (typeof projectPath === 'string' && projectPath.length > 0) paths.add(projectPath)
  }
  let key = ''
  for (const projectPath of [...paths].sort()) {
    let exists = true
    try { exists = existsSync(projectPath) } catch (_) { exists = true }
    key += exists ? '1' : '0'
  }
  return key
}

function publicUsage(index, timezoneOffsetMinutes, aliases) {
  const failedSessions = usageFailedSessions(index)
  const allSessions = Object.values(index.sessions)
  // 保留条目仍计入总量与日期桶（它们就是历史用量），但在会话计数里单列，
  // 否则界面上的「已索引 N 个会话」会包含磁盘上已不存在的会话。
  const detachedSessions = allSessions.filter((session) => session.detached === true).length
  const indexedSessions = allSessions.length
  const result = { updatedAt: index.updatedAt, indexedSessions, detachedSessions, successfulSessions: indexedSessions - failedSessions.filter((failure) => failure.stale).length, failedSessions, totals: emptyUsageTotals(), days: {}, hours: {}, errors: { models: [], tools: [] } }
  const projects = new Map()
  const projectVisibility = new Map()
  const projectLastUsed = new Map()
  const recentCutoff = Date.now() - USAGE_ERROR_WINDOW_MS
  for (const session of allSessions) {
    const project = aliases.get(session.project.id) ?? session.project
    projects.set(project.id, project)
    // 项目文件夹被删只影响「按项目」筛选入口的可见性；用量本身照旧进总量与日期桶。
    if (!projectVisibility.has(project.id)) projectVisibility.set(project.id, !usageProjectMissing(project))
    for (const [hour, source] of Object.entries(session.hours || {})) {
      const hourTokens = (source?.totals?.inputTokens || 0) + (source?.totals?.outputTokens || 0) + (source?.totals?.cacheReadTokens || 0) + (source?.totals?.cacheWriteTokens || 0)
      if ((source?.totals?.steps || 0) > 0 || hourTokens > 0) {
        const hourTime = Date.parse(`${hour}:00:00.000Z`)
        if (Number.isFinite(hourTime) && hourTime > (projectLastUsed.get(project.id) || 0)) {
          projectLastUsed.set(project.id, hourTime)
        }
      }
      const day = localDayForHour(hour, timezoneOffsetMinutes)
      const dayBucket = result.days[day] || (result.days[day] = { totals: emptyUsageTotals(), projects: new Map() })
      addUsageTotals(dayBucket.totals, source.totals)
      addUsageTotals(result.totals, source.totals)
      const projectBucket = dayBucket.projects.get(project.id) || { ...project, totals: emptyUsageTotals(), models: new Map() }
      addUsageTotals(projectBucket.totals, source.totals)
      for (const model of Object.values(source.models)) {
        const modelBucket = projectBucket.models.get(model.id) || { id: model.id, provider: model.provider, model: model.model, totals: emptyUsageTotals() }
        addUsageTotals(modelBucket.totals, model.totals)
        projectBucket.models.set(model.id, modelBucket)
      }
      dayBucket.projects.set(project.id, projectBucket)
      // 打卡图（星期 × 小时）：与 days 同为「已有原始数据的一次重排」，不新增持久化字段。
      // 只带 totals 与项目拆分（不带模型明细），实测体积约为带模型版本的 1/2。
      const slot = localWeekdayHourForHour(hour, timezoneOffsetMinutes)
      if (slot !== undefined) {
        const key = `${slot.weekday}-${slot.hour}`
        const hourBucket = result.hours[key] || (result.hours[key] = { weekday: slot.weekday, hour: slot.hour, totals: emptyUsageTotals(), projects: new Map() })
        addUsageTotals(hourBucket.totals, source.totals)
        const hourProject = hourBucket.projects.get(project.id) || { id: project.id, title: project.title, totals: emptyUsageTotals() }
        addUsageTotals(hourProject.totals, source.totals)
        hourBucket.projects.set(project.id, hourProject)
      }
    }
  }
  result.errors = collectUsageErrors(index, recentCutoff, aliases, true)
  const finishTotals = (totals) => ({ ...totals, cacheHitRate: cacheHitRate(totals) })
  result.totals = finishTotals(result.totals)
  // missing 只对「项目文件夹已不存在」的条目为真，客户端据此隐藏项目分页按钮；
  // lastUsedAt 为该项目最近一次有统计记录的小时桶时间戳（无记录为 0），默认按最近有统计降序排列。
  result.projects = [...projects.values()]
    .map((project) => ({
      ...project,
      lastUsedAt: projectLastUsed.get(project.id) || 0,
      missing: projectVisibility.get(project.id) === false,
    }))
    .sort((a, b) => (b.lastUsedAt - a.lastUsedAt) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
  for (const bucket of Object.values(result.days)) {
    bucket.totals = finishTotals(bucket.totals)
    bucket.projects = [...bucket.projects.values()].map((project) => ({
      ...project,
      totals: finishTotals(project.totals),
      models: [...project.models.values()].map((model) => ({ ...model, totals: finishTotals(model.totals) })).sort((a, b) => a.id.localeCompare(b.id)),
    })).sort((a, b) => a.title.localeCompare(b.title))
  }
  result.hours = Object.values(result.hours).map((bucket) => ({
    ...bucket,
    totals: finishTotals(bucket.totals),
    projects: [...bucket.projects.values()].map((project) => ({ ...project, totals: finishTotals(project.totals) })).sort((a, b) => a.id.localeCompare(b.id)),
  })).sort((a, b) => a.weekday - b.weekday || a.hour - b.hour)
  return result
}

function usageSessionFailure(id, error, stage, stale) {
  // Do not persist arbitrary exception text: it can contain paths, message bodies or credentials.
  // 会话格式迁移拒绝的识别有**三条独立线索**，任一命中即归类为 format-migration-failed：
  //   ① 官方错误类名 `SessionFormatUnsupportedMigrationError`（0.1.7-alpha.1 V3→V4 在缺少
  //      历史 child facts 时 fail-closed 抛出）；
  //   ② 稳定机器码（下游包装层可能把它挂到 error.code）；
  //   ③ 错误文案里的 `dsh-session-format-* refuses this format`（0.1.3~0.1.6 既有口径）。
  // 只认文案会在官方改措辞时静默退化成「读失败」，故优先认类名与码，文案仅作兜底。
  const name = typeof error?.name === 'string' ? error.name : ''
  const code = typeof error?.code === 'string' ? error.code : ''
  const text = String(error?.message || '')
  const migration = name === 'SessionFormatUnsupportedMigrationError'
    || code === 'SESSION_FORMAT_UNSUPPORTED_MIGRATION'
    || /dsh-session-format-.*refuses this format/.test(text)
  const failureCode = migration ? 'format-migration-failed' : stage === 'fold' ? 'session-fold-failed' : 'session-read-failed'
  const message = migration ? 'Session format migration was refused.' : stage === 'fold' ? 'Session events could not be indexed.' : 'Session could not be opened or read.'
  return { id, code: failureCode, message, stale }
}

// Old folds left flat results in toolCalls. Avoid decoding the entire cold archive:
// JSONL revisions include mtimeNs; opaque backends also have the call map and hour buckets.
const TOOL_ERROR_VERSION = 1
function needsToolReplay(previous, cutoff) {
  if (!previous || previous.toolErrorVersion === TOOL_ERROR_VERSION) return false
  if (Object.keys(previous.toolErrors || {}).length) return true
  // The old fold created this map on the first tool/call, even for successful calls.
  if (!previous.toolCalls) return false
  const mtime = /^\d+:-?\d+:\d+:(\d{18,}):\d+(?::|$)/.exec(previous.revision)
  if (mtime) return Number(mtime[1]) / 1e6 >= cutoff
  const hour = usageHour(cutoff)
  return Object.keys(previous.toolCalls || {}).length > 0 || Object.keys(previous.hours || {}).some(key => key >= hour)
}

async function refreshUsageIndex(ctx, dshHome, currentIndex, attempt) {
  const persistence = ctx.get('sessionPersistence')
  if (persistence == null || (typeof persistence.open !== 'function' && typeof persistence.readFrom !== 'function')) throw new Error('session-persistence-unavailable')
  const snapshots = await persistenceListSnapshots(persistence)
  attempt?.observeSnapshots(snapshots)
  // This is our JSON-only usage cache, not a live Host object. Publish only after save succeeds:
  // the top-level map is copied, and any session object we rewrite is copied first, so a failed
  // save leaves the previously published index untouched.
  const index = { ...currentIndex, sessions: { ...currentIndex.sessions } }
  const failedSessions = []
  let changed = false
  // 快照缺 header（后端换代/损坏目录）时只跳过该条，不让整个折叠任务中断：
  // 一条脏记录不该把其余健康会话的 Token 统计一起拖掉。
  const usableSnapshots = snapshots.filter((record) => record?.header !== undefined && record.header !== null)
  for (const record of snapshots) {
    if (record?.header !== undefined && record.header !== null) continue
    failedSessions.push({ id: 'unknown', code: 'session-read-failed', message: 'Session metadata was unreadable.', stale: false })
  }
  const liveIds = new Set(usableSnapshots.map((record) => String(record.header.id)))
  // 保留策略：会话被删（或项目文件夹被删）都不再扣减已统计的贡献——条目永久留在索引里，
  // 只打 detached 标记供界面区分，hours/lastSeq 等桶数据一字不动；会话回来时自动摘掉标记。
  // 这样总量与热力图始终是「索引建立以来的完整历史」，不再随删除缩水。
  const detachedAt = Date.now()
  const recentCutoff = detachedAt - USAGE_ERROR_WINDOW_MS
  // Live/deleted markers and expired error buckets are reconciled in one pass. Clone a
  // session only when one of those changes is real; untouched sessions keep their old object.
  for (const [id, session] of Object.entries(index.sessions)) {
    let copy
    if (liveIds.has(id)) {
      // live 会话的 rebuildPending 只能由成功重折清除（失败要跨重启继续重试）。
      if (session.detached === true) {
        copy = cloneUsageSessionForMutation(session)
        delete copy.detached
        delete copy.detachedAt
        changed = true
      }
    } else if (session.detached !== true || session.rebuildPending) {
      copy = cloneUsageSessionForMutation(session)
      if (session.detached !== true) {
        copy.detached = true
        copy.detachedAt = detachedAt
      }
      delete copy.rebuildPending
      changed = true
    }
    if (hasPrunableUsageErrors(copy ?? session, recentCutoff)) {
      copy ??= cloneUsageSessionForMutation(session)
      if (pruneSessionErrors(copy, recentCutoff)) changed = true
    }
    if (copy !== undefined) index.sessions[id] = copy
  }
  // Build the work list from metadata only, then process revised/new sessions before
  // same-revision replay/rebuild repairs. Unchanged sessions never open persistence reads.
  const revisedTargets = []
  const repairTargets = []
  const registry = ctx.get('workspaceRegistry')
  for (let position = 0; position < usableSnapshots.length; position += 1) {
    const record = usableSnapshots[position]
    const id = String(record.header.id)
    const revision = revisionKey(record.revision)
    const previous = index.sessions[id]
    const isRebuild = previous?.rebuildPending === true
    const replayTools = !isRebuild && needsToolReplay(previous, recentCutoff)
    if (previous?.revision === revision && !isRebuild && !replayTools) {
      // 工作区改名、移交或切换环境不会改变会话 revision。只更新元数据，不重读日志。
      if (previous && registry?.environments != null) {
        const old = previous.project
        const project = projectForSession(registry, record.header, old)
        if (old?.id !== project.id || old.title !== project.title || old.path !== project.path) {
          index.sessions[id] = { ...previous, project }
          changed = true
        }
      }
      continue
    }
    const target = { position, record, id, revision, previous, isRebuild, replayTools }
    if (previous?.revision !== revision) revisedTargets.push(target)
    else repairTargets.push(target)
  }
  const usableFailures = []
  const foldTarget = async (target) => {
    const { position, record, id, revision } = target
    // Re-read previous after earlier targets: duplicate snapshot ids (external input) must
    // fold incrementally instead of reusing a stale cursor.
    let previous = target.previous
    let isRebuild = target.isRebuild
    let replayTools = target.replayTools
    if (index.sessions[id] !== previous) {
      previous = index.sessions[id]
      isRebuild = previous?.rebuildPending === true
      replayTools = !isRebuild && needsToolReplay(previous, recentCutoff)
      if (previous?.revision === revision && !isRebuild && !replayTools) return
    }
    const fromSeq = isRebuild || replayTools ? 0 : usageReadStart(previous)
    let stage = 'read'
    try {
      const read = await persistenceReadSlice(persistence, record.header, fromSeq)
      const inheritedEventCount = inheritedEventCountFor(record, read)
      const events = usageReadEvents(read)
      stage = 'fold'
      const foldBase = isRebuild ? undefined : (previous === undefined ? undefined : structuredClone(previous))
      let fresh = events
      if (replayTools) {
        // Replace only tool state through the saved cursor. New events still go through
        // the ordinary fold exactly once, including results for previously pending calls.
        delete foldBase.toolCalls
        delete foldBase.toolErrors
        const start = usageReadStart(previous)
        for (const event of events) {
          if (event.seq >= inheritedEventCount && event.seq < start) addToolError(foldBase, event)
        }
        fresh = events.filter(event => event.seq >= start)
      }
      const project = projectForSession(registry, record.header, previous?.project)
      const next = foldUsageEvents(project, foldBase, fresh, inheritedEventCount)
      next.toolErrorVersion = TOOL_ERROR_VERSION
      next.revision = revision
      delete next.rebuildPending
      index.sessions[id] = next
      changed = true
    } catch (error) {
      usableFailures.push({ position, failure: usageSessionFailure(id, error, stage, previous !== undefined) })
    }
  }
  for (const target of revisedTargets) await foldTarget(target)
  for (const target of repairTargets) await foldTarget(target)
  // Preserve failure ordering by snapshot position even though changed sessions fold first.
  if (usableFailures.length > 0) {
    usableFailures.sort((a, b) => a.position - b.position)
    for (const entry of usableFailures) failedSessions.push(entry.failure)
  }
  const previousFailures = usageFailedSessions(currentIndex)
  const failuresChanged = failedSessions.length !== previousFailures.length
    || failedSessions.some((failure, position) => {
      const current = previousFailures[position]
      return current === undefined
        || current.id !== failure.id
        || current.code !== failure.code
        || current.stale !== failure.stale
        || current.message !== failure.message
    })
  // 零变化（含空刷新）不落盘、不推进 updatedAt：publicUsage 的缓存键与界面「上次更新」
  // 都据此判断，避免每次切回标签页都重写整个索引。
  if (!changed && !failuresChanged && !migratedUsageIndexes.has(currentIndex)) return currentIndex
  index.failedSessions = failedSessions
  index.updatedAt = Date.now()
  await saveUsageIndex(dshHome, index)
  return index
}

function modeString(mode) {
  return '0' + (mode & 0o777).toString(8).padStart(3, '0')
}

async function runFixedCommand(ctx, argv) {
  const result = await runCommandResult(ctx, argv)
  if (result.exitCode !== 0 || result.signal !== null) {
    throw new Error(`${argv[0]}-failed: ${(result.stderr || '').trim() || result.signal || result.exitCode}`)
  }
}

// 非抛出的命令执行：返回退出码/信号/stdout/stderr，供升级流程做失败分类与一次性恢复。
async function runCommandResult(ctx, argv) {
  const subprocess = ctx.get('subprocess')
  if (subprocess === undefined) throw new Error('subprocess-unavailable')
  const executable = await subprocess.resolveExecutable(argv[0])
  let spawnArgv = [executable, ...argv.slice(1)]
  // Windows 上白名单命令（如 npm/dsh）经 PATHEXT 解析为 .cmd/.bat 脚本；subprocess 服务的
  // spawn 不带 shell，Node 对 .cmd/.bat 一律抛 EINVAL，无法直接执行。固定包一层
  // cmd.exe /d /s /c + 已解析的绝对路径，全部参数仍是宿主白名单常量，无输入拼接。
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
    const shell = await subprocess.resolveExecutable('cmd.exe')
    spawnArgv = [shell, '/d', '/s', '/c', executable, ...argv.slice(1)]
  }
  const handle = subprocess.spawn({
    argv: spawnArgv,
    // '/' 不是合法的 Windows 目录路径；固定改用系统目录，POSIX 保持根目录。
    cwd: process.platform === 'win32' ? (process.env.SystemRoot || 'C:\\Windows') : '/',
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: 64 * 1024 },
      stderr: { maxBytes: 512 * 1024 },
    },
    graceMs: 5000,
  })
  const outcome = await handle.done
  const stderr = handle.collected.stderr?.readFrom(0).text || ''
  const stdout = handle.collected.stdout?.readFrom(0).text || ''
  return { exitCode: outcome.exitCode ?? 1, signal: outcome.signal, stdout, stderr }
}

// 定位「安装了本插件的 profile」。只读扫描 DSH_HOME/profiles/*/package.json，浏览器不传
// 任何路径/名字；多候选时优先匹配当前正在运行的插件源码目录（realpath），避免同秒竞态。
async function resolveUpgradeProfile(dshHome) {
  const profilesDir = join(dshHome, 'profiles')
  let entries
  try {
    entries = await readdir(profilesDir, { withFileTypes: true })
  } catch (_) {
    throw new Error('no-profile-found')
  }
  const candidates = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'node_modules') continue
    const dir = join(profilesDir, entry.name)
    let manifest
    try {
      manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    } catch (_) {
      continue
    }
    const spec = manifest?.dependencies?.[PLUGIN_PACKAGE]
    if (typeof spec !== 'string') continue
    candidates.push({ name: entry.name, dir, spec })
  }
  if (candidates.length === 0) throw new Error('no-profile-found')
  let loadedReal = null
  try { loadedReal = await realpath(loadedPluginDir) } catch (_) {}
  const matches = []
  if (loadedReal !== null) {
    for (const candidate of candidates) {
      let installedReal = null
      try { installedReal = await realpath(join(candidate.dir, 'node_modules', PLUGIN_PACKAGE)) } catch (_) {}
      if (installedReal === loadedReal) matches.push(candidate)
    }
  }
  const selected = matches.length === 1 ? matches[0] : (candidates.length === 1 ? candidates[0] : null)
  if (selected === null) throw new Error('ambiguous-profile')
  let workspace = false
  try { workspace = (await stat(join(selected.dir, 'pnpm-workspace.yaml'))).isFile() } catch (_) {}
  return { name: selected.name, dir: selected.dir, spec: selected.spec, workspace }
}

async function readInstalledPluginVersion(profile) {
  try {
    const manifest = JSON.parse(await readFile(join(profile.dir, 'node_modules', PLUGIN_PACKAGE, 'package.json'), 'utf8'))
    const version = typeof manifest?.version === 'string' ? manifest.version : ''
    return version === '' ? null : version
  } catch (_) {
    return null
  }
}

// 磁盘上「DSH 实际加载那一份」插件版本（profile node_modules 的 package.json）。
// 升级落地后它立刻变新，而内存里的 pluginVersion 要等进程重启才变——两者不一致即
// 「已装好、待重启生效」，客户端据此收起升级按钮并改示重启指引（用户点名，2026-09-12）。
// 任何解析失败（无 profile / 多义 / 文件读不到）一律返回 null，客户端按旧宿主降级。
async function installedPluginVersionOrNull(dshHome) {
  try {
    return await readInstalledPluginVersion(await resolveUpgradeProfile(dshHome))
  } catch (_) {
    return null
  }
}

// pnpm 失败分类：dsh plugin 转发 pnpm 时只报「pnpm failed in profile directory」，不报原因；
// 必须按输出特征识别真实失败（踩坑见 KNOWLEDGE.md「pnpm 失败模式识别与自动恢复」）。
function classifyUpgradeFailure(output) {
  const text = String(output || '')
  if (text.includes('ERR_PNPM_PUBLIC_HOIST_PATTERN_DIFF')) {
    return { code: 'hoist-pattern-diff', recoverable: true, message: 'hoist-pattern-diff' }
  }
  if (text.includes('ERR_PNPM_ADDING_TO_ROOT')) {
    return { code: 'adding-to-root', recoverable: false, message: 'adding-to-root' }
  }
  if (/--workspace-root may only be used inside a workspace/i.test(text)) {
    return { code: 'not-a-workspace', recoverable: false, message: 'not-a-workspace' }
  }
  if (text.includes('ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION') || text.includes('ERR_PNPM_NO_MATURE_MATCHING_VERSION')) {
    return { code: 'release-age-violation', recoverable: true, message: 'release-age-violation' }
  }
  if (text.includes('ERR_PNPM_IGNORED_BUILDS')) {
    return { code: 'ignored-builds', recoverable: false, message: 'ignored-builds' }
  }
  if (/ERR_PNPM_FETCH_5\d\d|ERR_PNPM_META_FETCH_FAIL|FetchError|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|socket hang up|network timeout/i.test(text)) {
    return { code: 'transient-network', recoverable: true, message: 'transient-network' }
  }
  if (/operation was aborted due to timeout|TimeoutError|error \(23\)/i.test(text)) {
    return { code: 'fetch-timeout', recoverable: true, message: 'fetch-timeout' }
  }
  if (text.includes('pnpm not found on PATH')) {
    return { code: 'pnpm-missing', recoverable: false, message: 'pnpm-missing' }
  }
  return null
}

// 一键升级：走「dsh plugin --profile <p> add <pkg>@<版本>」，落在 DSH 真正读取的 profile
// node_modules，替代旧的无升级语义的 npm install -g。命令、包名、版本全部宿主白名单常量。
// 安全教义守卫：活动工作拒用、link/file 拒绝、latest 不高于当前版本拒绝（防降级）一律先于网络。
// runtimeEnv 来自 apply() 的 detectRuntimeEnv()：疑似终端手动启动时安装成功不调度 exit(42)。
async function upgradePlugin(ctx, dshHome, runtimeEnv, maintenanceBusy) {
  const busy = () => maintenanceBusy() || collectActiveWork(ctx).hasActive
  if (busy()) throw new Error('active-work')

  const profile = await resolveUpgradeProfile(dshHome)
  if (profile.spec.startsWith('link:')) throw new Error('link-install')
  if (profile.spec.startsWith('file:')) throw new Error('file-install')

  const published = await fetchPublishedVersions(PLUGIN_PACKAGE)
  const targetVersion = published.latest
  const disk = await readInstalledPluginVersion(profile)
  const baseline = disk && parseSemver(disk) !== null && compareSemver(disk, pluginVersion) > 0 ? disk : pluginVersion
  if (parseSemver(targetVersion) !== null && parseSemver(baseline) !== null && compareSemver(targetVersion, baseline) <= 0) {
    throw new Error('no-newer-version')
  }
  const target = `${PLUGIN_PACKAGE}@${targetVersion}`
  if (!TARGET_RE.test(PLUGIN_PACKAGE) || !TARGET_RE.test(target) || !/^[A-Za-z0-9][A-Za-z0-9._+\-]*$/.test(targetVersion)) {
    throw new Error('invalid-upgrade-target')
  }

  const addArgs = profile.workspace ? ['add', '-w'] : ['add']
  const dshArgs = ['dsh', 'plugin', '--profile', profile.name]
  const run = (extra) => runCommandResult(ctx, [...dshArgs, ...extra])
  const ok = (result) => result.exitCode === 0 && result.signal === null

  // pnpm 中断（signal 非 null）表示进程被终止，不做自动恢复。
  if (busy()) throw new Error('active-work')
  let result = await run([...addArgs, target])
  if (!ok(result) && result.signal === null) {
    const failure = classifyUpgradeFailure(`${result.stderr}\n${result.stdout}`)
    if (failure !== null) {
      if (failure.code === 'hoist-pattern-diff') {
        const rebuild = await run(['install', '--no-frozen-lockfile'])
        if (ok(rebuild)) result = await run([...addArgs, target])
      } else if (failure.code === 'release-age-violation' || failure.code === 'fetch-timeout') {
        const override = failure.code === 'release-age-violation' ? RELEASE_AGE_OVERRIDE : FETCH_TIMEOUT_OVERRIDE
        if (!addArgs.includes(override)) result = await run([addArgs[0], override, ...addArgs.slice(1), target])
      } else if (failure.code === 'transient-network') {
        result = await run([...addArgs, target])
      } else {
        throw new Error(failure.code)
      }
    }
  }

  if (!ok(result)) {
    const failure = classifyUpgradeFailure(`${result.stderr}\n${result.stdout}`)
    throw new Error(failure !== null ? failure.code : `dsh-failed: ${(result.stderr || '').trim().slice(-400) || result.signal || result.exitCode}`)
  }

  // pnpm 干净退出 ≠ 真升级：minimumReleaseAge 会静默保住旧版。重读磁盘安装版本确认变化，只在其进了才重启。
  const installed = await readInstalledPluginVersion(profile)
  if (installed === null) throw new Error('installed-version-unreadable')
  const advanced = parseSemver(installed) !== null && parseSemver(baseline) !== null
    ? compareSemver(installed, baseline) > 0
    : installed !== baseline
  if (!advanced) throw new Error('upgrade-stale')

  // 手动终端启动环境没有进程管理器拉起 exit(42)：保持旧版本继续服务，把重启时机交给用户。
  // requiresManualRestart 让客户端改走「手动重启指引」而不是恢复轮询（不会有新实例）。
  if (runtimeEnv?.manualStartLikely === true || busy()) {
    return { result: 'upgraded', profile: profile.name, previous: baseline, installed, requiresManualRestart: true }
  }

  scheduleRestart(ctx, runtimeEnv, busy)
  return { result: 'upgraded', profile: profile.name, previous: baseline, installed }
}

async function permissionRootsMatch(plan) {
  for (const root of plan.roots) {
    try {
      if (await realpath(root.source) !== root.path) return false
      const info = await stat(root.path)
      if (!info.isDirectory() || info.dev !== root.dev || info.ino !== root.ino || info.uid !== root.uid || info.gid !== root.gid) return false
    } catch { return false }
  }
  return true
}

async function permissionSnapshot(ctx, dshHome, plans) {
  if (process.platform !== 'win32' && (process.platform !== 'linux' || typeof process.getuid !== 'function' || typeof process.getgid !== 'function')) {
    return { supported: false }
  }
  const workspaceRegistry = ctx.get('workspaceRegistry')
  const entries = [{ label: 'DSH_HOME', path: dshHome }]
  if (workspaceRegistry !== undefined) {
    for (const workspace of workspaceRegistry.list()) {
      const path = workspaceDirectory(workspaceRegistry, workspace)
      if (path === undefined || entries.some((entry) => entry.path === path)) continue
      entries.push({ label: String(workspace.title || workspace.id), path })
    }
  }
  if (process.platform === 'win32') {
    const planId = randomUUID()
    let roots, credential, failed = false
    try { roots = await runAcl({ action: 'roots', paths: entries.map(entry => entry.path) }) } catch { failed = true }
    const items = entries.map((entry, i) => ({ ...entry, mode: 'ACL', owner: '?', writable: false, ...roots?.items?.[i] }))
    try { credential = await inspectCredential(dshHome) } catch { failed = true }
    const risks = await windowsPermissionRisks(dshHome, credential)
    if (credential || failed) items.push({
      label: '.credentials.yaml', path: join(dshHome, '.credentials.yaml'), owner: credential?.owner ?? '?',
      mode: credential ? 'ACL' : 'ACL ?', writable: credential?.safe, credential: true,
    })
    const repairable = !failed && credential?.repairable === true && credential.user === roots?.user
    plans.set(planId, { paths: entries.map(entry => entry.path), credential: repairable ? credential : undefined, expires: Date.now() + 600000 })
    for (const [key, plan] of plans) if (plan.expires < Date.now() || plans.size > 64) plans.delete(key)
    return { supported: true, platform: 'win32', planId, items, targetOwner: roots?.user ?? '?', repairable,
      risks, aclUnavailable: failed || items.some(item => item.error), previousAcl: repairable ? credential.sddl : undefined }
  }
  const items = []
  const roots = []
  for (const entry of entries) {
    try {
      const path = await realpath(entry.path)
      if (dirname(path) === path) throw new Error('unsafe-permission-root')
      const info = await stat(path)
      if (!info.isDirectory()) continue
      roots.push({ path, source: entry.path, dev: info.dev, ino: info.ino, uid: info.uid, gid: info.gid })
      if (items.some(item => item.path === path)) continue
      items.push({
        label: entry.label,
        path,
        owner: `${info.uid}:${info.gid}`,
        mode: modeString(info.mode),
        writable: await hasAgentAccess(path, true),
      })
    } catch (error) {
      items.push({
        label: entry.label,
        path: entry.path,
        owner: 'unavailable',
        mode: '----',
        writable: false,
        error: error?.code || error?.message || String(error),
      })
    }
  }
  const planId = randomUUID()
  const home = roots.find(root => root.source === dshHome)?.path
  plans.set(planId, { roots, home, paths: roots.map(root => root.path), expires: Date.now() + 600000 })
  for (const [key, plan] of plans) if (plan.expires < Date.now() || plans.size > 64) plans.delete(key)
  return {
    supported: true,
    canChown: process.getuid() === 0,
    planId,
    targetOwner: `${process.getuid()}:${process.getgid()}`,
    items,
  }
}

export function isAtOrUnderPath(ancestor, path, paths = { relative, isAbsolute, sep }) {
  const child = paths.relative(ancestor, path)
  return child === '' || (!paths.isAbsolute(child) && child !== '..' && !child.startsWith(`..${paths.sep}`))
}

// 只有宿主自己的凭据文档使用 owner-only 契约；工作区里的同名文件按 Agent 可写性检查。
function isCredentialsDocument(path, dshHome) {
  return path === join(dshHome, '.credentials.yaml')
}

async function hasAgentAccess(path, directory) {
  try {
    await access(path, directory ? fsConstants.R_OK | fsConstants.W_OK | fsConstants.X_OK : fsConstants.R_OK | fsConstants.W_OK)
    return true
  } catch (_) {
    return false
  }
}

async function deepCheckPermissions(dshHome, plans, planId) {
  if (typeof planId !== 'string') return undefined
  const plan = plans.get(planId)
  if (!plan || plan.expires < Date.now()) return undefined
  const windows = process.platform === 'win32'
  if (!windows && !await permissionRootsMatch(plan)) return undefined
  const paths = plan.paths
  const uid = windows ? null : process.getuid()
  const gid = windows ? null : process.getgid()
  const startedAt = Date.now()
  const result = { scanned: 0, ownerIssues: 0, directoryModeIssues: 0, fileModeIssues: 0, unreadable: 0, samples: [] }
  const queue = []
  if (windows) {
    try {
      const credential = await inspectCredential(dshHome)
      if (credential?.exposed) {
        result.fileModeIssues++
        result.samples.push({ path: credential.path, issue: 'credential-acl', detail: 'ACL' })
      }
    } catch { result.unreadable++ }
  }
  const inspect = async (path) => {
    let info
    try {
      info = await lstat(path)
      result.scanned += 1
    } catch (error) {
      result.unreadable += 1
      if (result.samples.length < 50) result.samples.push({ path, issue: 'unreadable', detail: error?.code || error?.message || String(error) })
      return
    }
    if (info.isSymbolicLink() || (windows && relative(join(dshHome, '.credentials.yaml'), path) === '')) return
    const issues = []
    const mode = info.mode & 0o777
    if (!windows && (info.isDirectory() || info.isFile()) && (info.uid !== uid || info.gid !== gid)) {
      result.ownerIssues++
      issues.push('owner')
    }
    if (!windows && plan.home && isCredentialsDocument(path, plan.home)) {
      const accessible = await hasAgentAccess(path, false)
      if ((mode & 0o077) !== 0 || !accessible) { result.fileModeIssues += 1; issues.push('file-access') }
      if (issues.length > 0 && result.samples.length < 50) result.samples.push({ path, issue: issues.join(','), detail: modeString(info.mode) })
      return
    }
    if (info.isDirectory()) {
      if (!(await hasAgentAccess(path, true))) { result.directoryModeIssues += 1; issues.push('directory-access') }
    } else if (windows && info.isFile()) {
      // Read-only workspace files and cached attachments are not repair targets.
      try { await access(path, fsConstants.R_OK) } catch { result.unreadable++; issues.push('unreadable') }
    } else if (info.isFile() && !(await hasAgentAccess(path, false))) {
      result.fileModeIssues += 1
      issues.push('file-access')
    }
    if (issues.length > 0 && result.samples.length < 50) result.samples.push({ path, issue: issues.join(','), detail: windows ? 'ACL' : modeString(info.mode) })
    if (!info.isDirectory()) return
    let entries
    try { entries = await readdir(path, { withFileTypes: true }) } catch (error) {
      result.unreadable += 1
      if (result.samples.length < 50) result.samples.push({ path, issue: 'unreadable', detail: error?.code || error?.message || String(error) })
      return
    }
    for (const entry of entries) {
      if (entry.name === '.git') continue
      queue.push(join(path, entry.name))
    }
  }
  // 工作区注册表常含嵌套路径（如 /workspace 与 /workspace/projects/<x>）：被其他根
  // 覆盖的路径只随外层根扫描一次，否则同一批文件会被 stat 两到三次，异常也被重复计数。
  const roots = []
  for (const path of [...paths].sort((a, b) => a.length - b.length)) {
    if (roots.some((root) => isAtOrUnderPath(root, path))) continue
    roots.push(path)
  }
  // 深度检查是用户主动触发的长操作（本机 33.9 万条目串行约 14 s）：用固定并发池
  // 摊平每文件两次系统调用的等待，计数与样本上限语义不变（JS 单线程，结果不交错）。
  queue.push(...roots)
  const workers = Math.min(DEEP_CHECK_CONCURRENCY, queue.length)
  await Promise.all(Array.from({ length: workers }, async () => {
    for (;;) {
      const path = queue.pop()
      if (path === undefined) return
      await inspect(path)
    }
  }))
  result.durationMs = Date.now() - startedAt
  return result
}

async function repairPermissions(ctx, dshHome, plans, planId) {
  if (typeof planId !== 'string') return undefined
  const plan = plans.get(planId)
  if (!plan || plan.expires < Date.now()) return undefined
  plans.delete(planId)
  if (process.platform === 'win32') {
    if (!plan.credential) return undefined
    await repairCredential(dshHome, plan.credential)
    return permissionSnapshot(ctx, dshHome, plans)
  }
  if (!await permissionRootsMatch(plan)) return undefined
  const paths = plan.paths
  const uid = process.getuid()
  const owned = uid === 0 ? [] : ['-uid', String(uid)]
  // 非特权 find 可能因其他属主的不可进入目录返回非零；仍处理可达文件，最后报告失败。
  let incomplete
  const runPass = async argv => {
    try { await runFixedCommand(ctx, argv) } catch (error) {
      if (uid === 0 || !error?.message?.startsWith('find-failed:')) throw error
      incomplete ??= error
    }
  }
  const roots = []
  for (const path of [...paths].sort((a, b) => a.length - b.length)) {
    if (roots.some((root) => isAtOrUnderPath(root, path))) continue
    roots.push(path)
  }
  for (const path of roots) {
    // 先逐个恢复目录遍历能力；使用 `{} ;` 让 find 在进入子目录前立即 chmod，且完整跳过 .git。
    const find = ['find', path, '-name', '.git', '-prune', '-o']
    await runPass([...find, '-type', 'd', ...owned, '-exec', 'chmod', 'u+rwx', '{}', ';'])
    if (uid === 0) await runFixedCommand(ctx, [...find, '(', '-type', 'd', '-o', '-type', 'f', ')', '-exec', 'chown', '-h', `${uid}:${process.getgid()}`, '--', '{}', '+'])
    await runPass([...find, '-type', 'f', ...owned, '-exec', 'chmod', 'u+rw', '{}', '+'])
  }
  if (plan.home) try {
    const credentials = join(plan.home, '.credentials.yaml')
    const info = await lstat(credentials)
    if (info.isFile() && (uid === 0 || info.uid === uid)) await runFixedCommand(ctx, ['chmod', '600', '--', credentials])
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (incomplete) throw incomplete
  return permissionSnapshot(ctx, dshHome, plans)
}

// 运行环境检查（v0.17）：managed/declared → ok；疑似手动启动 → warning 但带 advisory 标记
//（黄色行内提示，不参与 overall 聚合、不点亮标签 ⚠ 与顶部提醒——用户复核口径）；unknown →
// info。detail 是客户端映射词典的令牌。桌面端（Electron）由应用自身托管重启，是明确的 ok
// 事实，不再落 unknown 的含糊提示，且优先于 manual 判定。
function runtimeEnvCheck(runtimeEnv) {
  if (runtimeEnv === undefined || runtimeEnv === null) return null
  if (runtimeEnv.electronShell === true) return { id: 'runtime-env', status: 'ok', detail: 'desktop' }
  if (runtimeEnv.manualStartLikely === true) return { id: 'runtime-env', status: 'warning', detail: 'manual', advisory: true }
  if (runtimeEnv.supervisorKind === 'declared') return { id: 'runtime-env', status: 'ok', detail: 'declared' }
  if (typeof runtimeEnv.supervisorKind === 'string' && runtimeEnv.supervisorKind.length > 0) {
    return { id: 'runtime-env', status: 'ok', detail: runtimeEnv.supervisorKind }
  }
  return { id: 'runtime-env', status: 'info', detail: 'unknown' }
}

async function collectDiagnostics(ctx, dshHome, runtimeEnv, options = {}) {
  const checks = []
  const add = (id, status, detail) => checks.push({ id, status, ...(detail === undefined ? {} : { detail: String(detail) }) })

  const persistence = ctx.get('sessionPersistence')
  if (persistence === undefined) add('session-storage', 'error', 'unavailable')
  else {
    try { add('session-storage', 'ok', (await persistenceListSnapshots(persistence)).length) } catch (error) { add('session-storage', 'error', error?.message || error) }
  }

  const registry = ctx.get('workspaceRegistry')
  let workspaceCount = 0
  if (registry === undefined) add('workspace-registry', 'warning', 'unavailable')
  else {
    try {
      const listed = registry.list()
      workspaceCount = Array.isArray(listed) ? listed.length : [...listed].length
      add('workspace-registry', 'ok', workspaceCount)
    } catch (error) { add('workspace-registry', 'error', error?.message || error) }
  }

  try {
    const info = await stat(dshHome)
    add('dsh-home', info.isDirectory() ? 'ok' : 'error', process.platform === 'win32' ? 'ACL' : modeString(info.mode))
  } catch (error) { add('dsh-home', 'error', error?.code || error?.message || error) }

  try {
    const backups = await listBackups(dshHome)
    // 没有备份不算警告（v0.14 口径的落地）：空列表是信息级提示，不点亮标签 ⚠、不影响 overall。
    add('backup-storage', backups.items.length === 0 ? 'info' : 'ok', `${backups.items.length}:${backups.totalBytes}`)
  } catch (error) { add('backup-storage', 'error', error?.code || error?.message || error) }

  const subprocess = ctx.get('subprocess')
  if (subprocess === undefined) add('tar', 'error', 'subprocess-unavailable')
  else {
    try { add('tar', 'ok', await subprocess.resolveExecutable('tar')) } catch (error) { add('tar', 'error', error?.message || error) }
  }

  if (process.platform === 'win32' || (process.platform === 'linux' && typeof process.getuid === 'function' && typeof process.getgid === 'function')) {
    try {
      const snapshot = await permissionSnapshot(ctx, dshHome, new Map())
      if (snapshot.platform === 'win32') {
        // An incomplete ACL check is neither a failure nor proof of safe permissions.
        if (snapshot.risks.length) add('permissions', 'warning', snapshot.risks.join(','))
        else if (!snapshot.aclUnavailable) add('permissions', 'ok', 'windows')
      } else {
        const abnormal = snapshot.items.filter((item) => item.writable === false).length
        add('permissions', abnormal === 0 ? 'ok' : 'warning', abnormal)
      }
    } catch (error) { if (process.platform !== 'win32') add('permissions', 'warning', error?.message || error) }
  }

  const runtimeCheck = runtimeEnvCheck(runtimeEnv)
  if (runtimeCheck !== null) checks.push(runtimeCheck)

  // Node 运行时版本检查：低于 package.json engines 的最低 major 时告警。
  // detail 形如 "v22.14.0:22"（当前版本:要求 major），客户端按 backup-storage 同款分隔符解析。
  const nodeMajor = parseInt(process.versions.node, 10)
  add('node-version', Number.isFinite(nodeMajor) && nodeMajor >= requiredNodeMajor ? 'ok' : 'warning', `${process.version}:${requiredNodeMajor}`)

  // v1.3 插件健康检查：只检查异常——loader 缺席降级为 info 检查项、不带异常行数组；
  // 停用条目（无论内置/自定义）一律不算异常，正常插件不下发（官方设置页已有完整清单与开关）。
  let pluginReport
  if (legacyPluginHealth) {
    try {
      pluginReport = await collectPluginHealth(ctx)
    } catch {
      pluginReport = { available: false, total: 0, issues: [] }
    }
    if (!pluginReport.available) add('plugins', 'info', 'unavailable')
    else {
      const pluginCheck = pluginCheckItem(pluginReport)
      if (pluginCheck.status === 'info') pluginCheck.advisory = true
      checks.push(pluginCheck)
    }
  }

  // 使用统计索引（工作区实现，未发布）：统计链路自身的健康度。单会话折读失败会让用量静默少算，
  // 此前只在模型统计页的全局警告里可见，诊断清单没有任何一项覆盖它。
  // 功能关闭时宿主根本不刷新索引（usage/usage-refresh 均受 modelUsage 门控），报「失败」
  // 只会是陈旧误导，故整项省略而不是降级成 info 行。
  // 追加在清单尾部：不动前五项 id 顺序契约（既有测试与客户端渲染顺序都依赖它）。
  if (options.usageEnabled === true) {
    let index = null
    try { index = await options.usageIndex } catch (_) { index = null }
    if (index === null || typeof index !== 'object') add('usage-index', 'info', 'unavailable')
    else {
      const failed = usageFailedSessions(index).length
      const indexed = index.sessions !== null && typeof index.sessions === 'object' ? Object.keys(index.sessions).length : 0
      const updatedAt = Number.isFinite(Number(index.updatedAt)) ? Number(index.updatedAt) : 0
      // updatedAt=0 = 从未建立索引（用户还没打开过模型统计页）：不是故障，报 info。
      // 失败会话是「部分成功」语义：报 info 提示而非 warning——统计仍可用，
      // 只是少算了这些会话，不拉高 overall 为 warning，不点亮诊断标签 ⚠，不进概览可行动项。
      if (updatedAt === 0) add('usage-index', 'info', 'never')
      else add('usage-index', failed > 0 ? 'info' : 'ok', `${failed}:${indexed}:${updatedAt}`)
    }
  }

  let status = 'ok'
  // advisory 警告（手动启动环境的黄色提示）只做行内呈现：不把 overall 拉成 warning。
  if (checks.some((check) => check.status === 'error')) status = 'error'
  else if (checks.some((check) => check.status === 'warning' && check.advisory !== true)) status = 'warning'
  const storageMeta = await inspectStoragesMeta(dshHome).catch(() => null)
  const compat = collectCompatSelfCheck({
    ctx,
    dshHome,
    dshVersion: options.dshVersion ?? dshVersion,
    pluginVersion,
    pluginRoot: options.pluginRoot ?? loadedPluginDir,
    requestEventMode: options.requestEventMode ?? detectPreferredRequestEventMode({ dshVersion: options.dshVersion ?? dshVersion, ctx }),
    storageMeta,
  })
  return {
    status,
    checkedAt: Date.now(),
    checks,
    compat,
    ...(pluginReport?.available ? { pluginIssues: pluginReport.issues } : {}),
  }
}

// 按需枚举会话记录。JSONL 后端会遍历目录并 stat；首行 header 未缓存或修订变化时
// 还要打开并读取文件，但不会扫描标题或事件。此成本不进入 health 轮询。
async function collectPersistedSessionCount(ctx) {
  const sessionQuery = ctx.get('sessionQuery')
  if (sessionQuery === undefined || typeof sessionQuery.listSessions !== 'function') {
    return { available: false, persisted: 0 }
  }
  try {
    const records = await sessionQuery.listSessions()
    if (!Array.isArray(records)) return { available: false, persisted: 0 }
    return { available: true, persisted: records.filter((record) => record?.persisted === true).length }
  } catch (_) {
    return { available: false, persisted: 0 }
  }
}

const HEALTH_DISK_LOW_RATIO = 0.1
const HEALTH_DISK_LOW_BYTES = 5 * 1024 * 1024 * 1024

export function diskHealthFromSpace(totalBytes, availableBytes) {
  if (!Number.isFinite(totalBytes) || !Number.isFinite(availableBytes)) return null
  if (totalBytes <= 0 || availableBytes < 0 || availableBytes > totalBytes) return null
  return {
    availableBytes,
    totalBytes,
    low: availableBytes < HEALTH_DISK_LOW_BYTES && availableBytes / totalBytes < HEALTH_DISK_LOW_RATIO,
  }
}

async function collectDiskHealth(dshHome) {
  if (typeof dshHome !== 'string' || dshHome === '') return null
  try {
    const info = await statfs(dshHome, { bigint: true })
    const totalBytes = Number(info.blocks * info.bsize)
    const availableBytes = Number(info.bavail * info.bsize)
    return diskHealthFromSpace(totalBytes, availableBytes)
  } catch (_) {
    return null
  }
}

const DSH_HOME_BYTES_CACHE_MS = 5 * 60 * 1000
const DSH_HOME_BYTES_FAILURE_CACHE_MS = 30 * 1000
const DSH_HOME_BYTES_SCAN_MS = 3000
const DSH_HOME_BYTES_MAX_ENTRIES = 100000

// 只遍历宿主已知目录中的真实文件；符号链接不参与计数，也绝不作为目录继续下钻。
// 上限触发或任一条目读取失败返回 null，不把部分结果当成 DSH_HOME 体积。
export function createDshHomeBytesCounter(dshHome, {
  readdirImpl = readdir,
  lstatImpl = lstat,
  now = () => performance.now(),
  cacheMs = DSH_HOME_BYTES_CACHE_MS,
  failureCacheMs = DSH_HOME_BYTES_FAILURE_CACHE_MS,
  maxEntries = DSH_HOME_BYTES_MAX_ENTRIES,
  maxDurationMs = DSH_HOME_BYTES_SCAN_MS,
} = {}) {
  let cached = null
  let cacheUntil = -Infinity
  let inFlight = null
  let disposed = false

  const scan = async () => {
    if (typeof dshHome !== 'string' || dshHome === '') return null
    const started = now()
    let total = 0
    let visited = 0
    const queue = [dshHome]
    try {
      const rootInfo = await lstatImpl(dshHome)
      if (disposed || rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) return null
      for (let index = 0; index < queue.length; index++) {
        const dir = queue[index]
        if (disposed || now() - started > maxDurationMs) return null
        if (dir !== dshHome) {
          const info = await lstatImpl(dir)
          if (info.isSymbolicLink()) continue
          if (!info.isDirectory()) continue
        }
        const entries = await readdirImpl(dir, { withFileTypes: true })
        visited += entries.length
        if (disposed || visited > maxEntries) return null
        // 有界批量读取元数据，避免大量小文件的串行等待，也不一次提交整棵目录树。
        for (let offset = 0; offset < entries.length; offset += 16) {
          if (disposed || now() - started > maxDurationMs) return null
          const paths = entries.slice(offset, offset + 16).filter(entry => !entry.isSymbolicLink()).map(entry => join(dir, entry.name))
          const stats = await Promise.all(paths.map(path => lstatImpl(path)))
          for (const [i, info] of stats.entries()) {
            if (info.isDirectory()) queue.push(paths[i])
            else if (info.isFile()) total += info.size
          }
        }
        // 大目录单次 readdir 后仍有时间预算检查；避免一次响应一直占住扫描 Promise。
        if (disposed || now() - started > maxDurationMs) return null
      }
    } catch (_) {
      return null
    }
    return total
  }

  const get = async () => {
    if (inFlight !== null) return inFlight
    if (now() < cacheUntil) return cached
    if (disposed) return null
    inFlight = scan().then((value) => {
      cached = value
      cacheUntil = now() + (value === null ? failureCacheMs : cacheMs)
      return value
    }).catch(() => null).finally(() => {
      inFlight = null
    })
    return inFlight
  }

  return {
    get,
    dispose() {
      disposed = true
      cached = null
      cacheUntil = -Infinity
      inFlight = null
    },
  }
}

const EVENT_LOOP_DELAY_RESOLUTION_MS = 20
const HEALTH_SAMPLE_MIN_INTERVAL_MS = 1000

export function createHealthRuntime(dshHome, {
  storage: storageOptions,
  monitorFactory = monitorEventLoopDelay,
  now = () => performance.now(),
  cpuUsage = () => process.cpuUsage(),
  minSampleIntervalMs = HEALTH_SAMPLE_MIN_INTERVAL_MS,
} = {}) {
  let previousCpu = null
  let previousAt = null
  let lastCpuPercent = null
  let delayMonitor = null
  let lastDelayAt = -Infinity
  let lastEventLoopDelayMs = null
  let disposed = false
  const storage = createDshHomeBytesCounter(dshHome, storageOptions)

  const sample = () => {
    const memory = process.memoryUsage()
    if (disposed) return { memory, cpuPercent: null, eventLoopDelayMs: null }
    const at = now()
    let cpuPercent = lastCpuPercent
    if (previousCpu === null || previousAt === null) {
      previousCpu = cpuUsage()
      previousAt = at
      cpuPercent = null
    } else if (at - previousAt >= minSampleIntervalMs) {
      const usage = cpuUsage()
      const elapsedUs = (at - previousAt) * 1000
      const usedUs = (usage.user - previousCpu.user) + (usage.system - previousCpu.system)
      if (elapsedUs > 0 && usedUs >= 0) {
        cpuPercent = usedUs / elapsedUs * 100
        lastCpuPercent = cpuPercent
      }
      previousCpu = usage
      previousAt = at
    }
    if (!disposed && delayMonitor === null) {
      try {
        delayMonitor = monitorFactory({ resolution: EVENT_LOOP_DELAY_RESOLUTION_MS })
        delayMonitor.enable()
        lastDelayAt = at
      } catch (_) {
        delayMonitor = null
      }
    }
    let eventLoopDelayMs = lastEventLoopDelayMs
    if (delayMonitor !== null && at - lastDelayAt >= minSampleIntervalMs) {
      const meanNs = delayMonitor.mean
      if (Number.isFinite(meanNs)) {
        // 直方图均值包含调度间隔；扣除它才是空闲时的额外等待。读取后重置，避免长期均值掩盖近期卡顿。
        eventLoopDelayMs = Math.max(0, meanNs / 1e6 - EVENT_LOOP_DELAY_RESOLUTION_MS)
        lastEventLoopDelayMs = eventLoopDelayMs
        lastDelayAt = at
        if (typeof delayMonitor.reset === 'function') delayMonitor.reset()
      }
    }
    return {
      memory,
      cpuPercent,
      eventLoopDelayMs,
    }
  }

  return {
    sample,
    storageBytes: storage.get,
    dispose() {
      disposed = true
      storage.dispose()
      if (delayMonitor !== null) {
        try { delayMonitor.disable() } catch (_) {}
        delayMonitor = null
      }
      previousCpu = null
      previousAt = null
      lastCpuPercent = null
      lastDelayAt = -Infinity
      lastEventLoopDelayMs = null
    },
  }
}

const DARWIN_SWAP_UNIT_BYTES = {
  B: 1,
  K: 1024,
  M: 1024 ** 2,
  G: 1024 ** 3,
  T: 1024 ** 4,
}

export function parseDarwinSwapUsage(text) {
  if (typeof text !== 'string' || text === '') return { swapTotalBytes: null, swapUsedBytes: null }
  const totalMatch = /\btotal\s*=\s*(\d+(?:\.\d+)?)\s*([BKMGT])\b/i.exec(text)
  const usedMatch = /\bused\s*=\s*(\d+(?:\.\d+)?)\s*([BKMGT])\b/i.exec(text)
  if (!totalMatch || !usedMatch) return { swapTotalBytes: null, swapUsedBytes: null }
  const swapTotalBytes = Math.round(Number(totalMatch[1]) * DARWIN_SWAP_UNIT_BYTES[totalMatch[2].toUpperCase()])
  const swapUsedBytes = Math.round(Number(usedMatch[1]) * DARWIN_SWAP_UNIT_BYTES[usedMatch[2].toUpperCase()])
  const valid = Number.isSafeInteger(swapTotalBytes) && swapTotalBytes >= 0
    && Number.isSafeInteger(swapUsedBytes) && swapUsedBytes >= 0
    && swapUsedBytes <= swapTotalBytes
  return valid ? { swapTotalBytes, swapUsedBytes } : { swapTotalBytes: null, swapUsedBytes: null }
}

function readDarwinSwapUsage() {
  return new Promise((resolve) => {
    try {
      execFile('/usr/sbin/sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8', timeout: 1500, windowsHide: true }, (error, stdout) => {
        resolve(error ? '' : String(stdout ?? ''))
      })
    } catch {
      resolve('')
    }
  })
}

// Linux 读 /proc 暴露整机视图，非 Linux（macOS/Windows）通过 node:os 采样整机 CPU 与内存（macOS 另读 vm.swapusage）。
export function createSystemSampler({
  read = readFile,
  now = () => performance.now(),
  platform = process.platform,
  readCpus = cpus,
  readTotalMem = totalmem,
  readFreeMem = freemem,
  readDarwinSwap = readDarwinSwapUsage,
} = {}) {
  let previous, pending, cached, sampledAt = -Infinity
  async function sample() {
    if (platform !== 'linux') {
      let swap = { swapTotalBytes: null, swapUsedBytes: null }
      if (platform === 'darwin') {
        let swapText = ''
        try { swapText = await readDarwinSwap() } catch {}
        swap = parseDarwinSwapUsage(swapText)
      }
      const at = now()
      let list = []
      try {
        const raw = readCpus()
        if (Array.isArray(raw)) list = raw
      } catch {}
      let cpuPercent = null
      let total = 0
      let idle = 0
      let cpuValid = list.length > 0
      for (const entry of list) {
        const times = entry?.times
        const parts = [times?.user, times?.nice, times?.sys, times?.idle, times?.irq]
        if (!parts.every(n => Number.isSafeInteger(n) && n >= 0)) {
          cpuValid = false
          break
        }
        total += parts[0] + parts[1] + parts[2] + parts[3] + parts[4]
        idle += parts[3]
      }
      if (cpuValid && Number.isSafeInteger(total) && Number.isSafeInteger(idle)) {
        if (previous && at - sampledAt <= 30000) {
          const elapsed = total - previous.total
          const waiting = idle - previous.idle
          if (elapsed > 0 && waiting >= 0 && waiting <= elapsed) cpuPercent = (elapsed - waiting) / elapsed * 100
        }
        previous = { total, idle }
      } else previous = null
      let totalMem = NaN
      let availableMem = NaN
      try { totalMem = readTotalMem() } catch {}
      try { availableMem = readFreeMem() } catch {}
      const valid = Number.isSafeInteger(totalMem) && totalMem > 0
        && Number.isSafeInteger(availableMem) && availableMem >= 0 && availableMem <= totalMem
      cached = {
        cpuPercent,
        cores: list.length > 0 ? list.length : null,
        totalBytes: valid ? totalMem : null,
        availableBytes: valid ? availableMem : null,
        usedBytes: valid ? totalMem - availableMem : null,
        swapTotalBytes: swap.swapTotalBytes,
        swapUsedBytes: swap.swapUsedBytes,
        load: platform === 'win32' ? null : loadavg(),
        uptimeSeconds: uptime(),
      }
      sampledAt = at
      return cached
    }
    const [statText, memory] = await Promise.all(['/proc/stat', '/proc/meminfo'].map(async path => {
      try { return await read(path, 'utf8') } catch { return '' }
    }))
    const at = now()
    const ticks = /^cpu\s+(.+)$/m.exec(statText)?.[1].trim().split(/\s+/).slice(0, 8).map(Number)
    let cpuPercent = null
    if (ticks?.length === 8 && ticks.every(n => Number.isSafeInteger(n) && n >= 0)) {
      // guest 已包含在 user/nice；idle 和 iowait 均不计入执行时间。
      const total = ticks.reduce((a, b) => a + b, 0)
      const idle = ticks[3] + ticks[4]
      if (previous && at - sampledAt <= 30000) {
        const elapsed = total - previous.total
        const waiting = idle - previous.idle
        if (elapsed > 0 && waiting >= 0 && waiting <= elapsed) cpuPercent = (elapsed - waiting) / elapsed * 100
      }
      previous = { total, idle }
    } else previous = null
    const total = Number(/^MemTotal:\s+(\d+) kB$/m.exec(memory)?.[1]) * 1024
    const available = Number(/^MemAvailable:\s+(\d+) kB$/m.exec(memory)?.[1]) * 1024
    const swapTotal = Number(/^SwapTotal:\s+(\d+) kB$/m.exec(memory)?.[1]) * 1024
    const swapFree = Number(/^SwapFree:\s+(\d+) kB$/m.exec(memory)?.[1]) * 1024
    const swapValid = Number.isSafeInteger(swapTotal) && Number.isSafeInteger(swapFree) && swapFree <= swapTotal
    const valid = Number.isSafeInteger(total) && total > 0 && Number.isSafeInteger(available) && available <= total
    cached = {
      cpuPercent, cores: statText.match(/^cpu\d+\s/gm)?.length ?? null,
      totalBytes: valid ? total : null, availableBytes: valid ? available : null,
      usedBytes: valid ? total - available : null,
      swapTotalBytes: swapValid ? swapTotal : null, swapUsedBytes: swapValid ? swapTotal - swapFree : null,
      load: loadavg(), uptimeSeconds: uptime(),
    }
    sampledAt = at
    return cached
  }
  return () => {
    if (now() - sampledAt < HEALTH_SAMPLE_MIN_INTERVAL_MS) return Promise.resolve(cached)
    return pending ??= sample().finally(() => { pending = null })
  }
}

function collectRuntimeMetrics(runtime) {
  const metrics = runtime.sample()
  const memory = metrics.memory
  return {
    uptimeSeconds: process.uptime(),
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    heapTotalBytes: memory.heapTotal,
    externalBytes: memory.external,
    cpuPercent: metrics.cpuPercent,
    eventLoopDelayMs: metrics.eventLoopDelayMs,
  }
}

async function collectOverviewMetrics(runtime, options) {
  if (!options.system) return collectRuntimeMetrics(runtime)
  const system = await options.system()
  return options.includeProcess ? { system, ...collectRuntimeMetrics(runtime) } : { system }
}

async function collectHealth(ctx, dshHome, runtime, options = {}) {
  const sessionsService = ctx.get('sessions')
  const activity = collectActiveWork(ctx)
  return {
    ...await collectOverviewMetrics(runtime, options),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    liveSessions: sessionsService === undefined ? 0 : sessionsService.list().length,
    activeAgents: activity.items.filter((item) => item.type === 'agent').length,
    activeJobs: activity.items.filter((item) => item.type === 'job').length,
    pluginFailures: summarizePluginFailures(ctx),
    disk: await collectDiskHealth(dshHome),
    dshHomeBytes: options.includeStorage === true ? await runtime.storageBytes() : null,
  }
}

function collectActiveWork(ctx) {
  const agentsService = ctx.get('agents')
  const jobsService = ctx.get('jobs')
  const sharedTerminalsService = ctx.get('terminals')
  const agents = agentsService === undefined ? [] : agentsService.list()
  const items = []

  for (const agent of agents) {
    if (agent.status !== 'running') continue
    const id = String(agent.id)
    items.push({ type: 'agent', id, label: id, status: 'running' })
  }

  if (jobsService !== undefined) {
    const jobsById = new Map()
    for (const caller of [undefined, ...agents]) {
      for (const job of jobsService.list(caller)) {
        if (job.status !== 'running' && job.status !== 'stopping') continue
        jobsById.set(String(job.id), job)
      }
    }
    for (const job of jobsById.values()) {
      items.push({
        type: 'job',
        id: String(job.id),
        label: String(job.label || job.id),
        status: job.status,
        ...(job.ownerSession === undefined ? {} : { ownerSession: String(job.ownerSession) }),
      })
    }
  }

  const terminalsById = new Map()
  for (const owner of agents) {
    let terminalsService = sharedTerminalsService
    try {
      terminalsService = owner.ctx?.get('terminals') ?? sharedTerminalsService
    } catch (_) {}
    if (terminalsService === undefined) continue
    try {
      for (const terminal of terminalsService.list(owner)) {
        if (terminal.status?.kind !== 'running') continue
        const id = String(terminal.sessionId)
        terminalsById.set(id, { terminal, owner })
      }
    } catch (_) {}
  }
  for (const { terminal, owner } of terminalsById.values()) {
    items.push({
      type: 'terminal',
      id: String(terminal.sessionId),
      label: String(terminal.name || `${terminal.type} terminal`),
      status: 'running',
      ownerSession: String(owner.id),
    })
  }

  return { hasActive: items.length > 0, items }
}

// ---- 运行环境探测（v0.16：Windows 终端手动启动场景，用户点名）----
// 重启 = process.exit(42)，依赖外层进程管理器拉起（见 AGENTS.md）；PowerShell/CMD 手动
// 启动时没有任何东西会把它拉起来。这里只用跨平台被动信号（env + 固定路径 fs + Node 自带
// isTTY，零 spawn、浏览器零输入）把环境分成三态：
//   supervisorKind 非 null —— 检测到管理器，exit 后会被自动拉起，维持自动重启；
//   manualStartLikely=true —— 无管理器且 stdin/stdout 双 TTY（终端直启特征），升级后宿主
//                            不自动退出，客户端改示手动重启指引；
//   其余 —— unknown（输出重定向、NSSM/WinSW 等包装器），维持现状不折腾。
// 探测不到的包装器可用 DSH_SERVICE_RUNTIME_ENV=managed|manual|desktop 由用户显式声明。
// 第四态 electronShell=true 是正交的平台事实（DSH 桌面端），三态取值不变：桌面端既没有
// supervisor 标记、stdio 也非 TTY，本会落 unknown，靠这一位才能改走桌面端重启引导。
const RUNTIME_SUPERVISOR_ENV = [
  ['pm2', ['pm_id', 'PM2_HOME', 'pm_uptime']],
  ['systemd', ['INVOCATION_ID', 'JOURNAL_STREAM', 'NOTIFY_SOCKET']],
  ['supervisord', ['SUPERVISOR_ENABLED', 'SUPERVISOR_PROCESS_NAME']],
  ['kubernetes', ['KUBERNETES_SERVICE_HOST']],
]

// 桌面端（DSH Desktop）判据：桌面端的 Host 是 Electron 以 RunAsNode 承载的子进程，该进程里
// `process.versions.electron` 有值（2026-09-28 Windows 真机实测：electron 44.0.0 / node 24.18.1，
// 同进程 ELECTRON_RUN_AS_NODE=1，stdin/stdout 均非 TTY）。只认版本号字段：它是进程自身的运行时
// 事实，不像 env 那样会随父进程继承给普通子进程，也不会对 iframe/嵌入帧误判（`'dshDesktop' in
// globalThis` 在嵌入帧里同样成立，不能当判据）。非 Electron 的桌面封装可显式声明
// DSH_SERVICE_RUNTIME_ENV=desktop。
function isElectronRuntime(versions) {
  return versions !== null && typeof versions === 'object'
    && typeof versions.electron === 'string' && versions.electron.length > 0
}

function detectRuntimeEnv(options = {}) {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const versions = options.versions ?? process.versions
  const stdinIsTTY = options.stdinIsTTY ?? (process.stdin ? process.stdin.isTTY === true : false)
  const stdoutIsTTY = options.stdoutIsTTY ?? (process.stdout ? process.stdout.isTTY === true : false)
  // 默认探测器只在未被注入时执行；win32 直接短路（/.dockerenv 与 /proc 不存在），单测全部显式传原语。
  const dockerEnvExists = options.dockerEnvExists ?? (platform === 'win32' ? false : (() => { try { return existsSync('/.dockerenv') } catch (_) { return false } })())
  const cgroupText = options.cgroupText ?? (platform === 'win32' ? '' : (() => { try { return readFileSync('/proc/1/cgroup', 'utf8') } catch (_) { return '' } })())

  const forced = typeof env.DSH_SERVICE_RUNTIME_ENV === 'string' ? env.DSH_SERVICE_RUNTIME_ENV.trim().toLowerCase() : ''
  const electronShell = forced === 'desktop' || isElectronRuntime(versions)
  // 桌面端标记只在成立时出现在返回对象里：其余平台的原返回逐字不变，既有三态用例与下游
  // deepEqual 断言不受影响。判据只喂给「重启 / 升级 / 诊断」的用户可见行为，不作安全门槛。
  const shell = (result) => (electronShell ? { ...result, electronShell: true } : result)

  if (forced === 'manual') return shell({ platform, supervisorKind: null, manualStartLikely: true })
  if (forced === 'managed') return shell({ platform, supervisorKind: 'declared', manualStartLikely: false })
  // 显式声明桌面端：不再往下看 supervisor 标记与 TTY（桌面端那些信号都不代表会被拉起）。
  if (forced === 'desktop') return shell({ platform, supervisorKind: null, manualStartLikely: false })

  for (const [kind, keys] of RUNTIME_SUPERVISOR_ENV) {
    if (keys.some((key) => env[key] !== undefined && env[key] !== '')) {
      return shell({ platform, supervisorKind: kind, manualStartLikely: false })
    }
  }
  // /.dockerenv 与 /proc 只在 POSIX 内核上存在；win32 原生进程不做这两个探测。
  if (platform !== 'win32') {
    if (dockerEnvExists === true) return shell({ platform, supervisorKind: 'docker', manualStartLikely: false })
    if (/docker/i.test(cgroupText)) return shell({ platform, supervisorKind: 'docker', manualStartLikely: false })
    if (/containerd|kubepods|lxc|podman/i.test(cgroupText)) return shell({ platform, supervisorKind: 'container', manualStartLikely: false })
  }
  if (stdinIsTTY === true && stdoutIsTTY === true) return shell({ platform, supervisorKind: null, manualStartLikely: true })
  return shell({ platform, supervisorKind: null, manualStartLikely: false })
}

// 桌面端不退出：壳把 Host 的任何非 0 退出判为崩溃，写 crash report 并弹原生「启动失败」对话框
// （退出 / 重启 / 禁用第三方插件），没有自动重拉，且官方没有任何可编程重启 RPC。因此桌面端一律
// 不 exit(42)，把「已是最新状态、需要重启」这一事实交给调用方转述（客户端改示桌面端重启指引）。
// 返回值：scheduled=false + desktopManaged=true 时调用方不得再启动恢复轮询（不会出现新实例）。
function scheduleRestart(ctx, runtimeEnv, blocked = () => false) {
  if (runtimeEnv !== undefined && runtimeEnv !== null && runtimeEnv.electronShell === true) {
    return { scheduled: false, desktopManaged: true }
  }
  const doExit = () => {
    try {
      if (blocked()) return
      // 退出码 42 交给 Docker/systemd/pm2 的重启策略处理。
      process.exit(42)
    } catch (error) {
      console.error('dsh-service: exit failed', error?.message || error)
    }
  }
  const timer = ctx.get('std:timer') ?? ctx.get('timer')
  if (timer !== undefined) timer.timeout(doExit, 500)
  else doExit()
  return { scheduled: true, desktopManaged: false }
}

// ─── 技能管理（v0.22）：扫描 / frontmatter 手术 / AI 补全 ─────────────────────
// 管理事实源是文件扫描而非运行时注册表：要能看到被同名遮蔽的候选、无效条目，
// 且不依赖 preset standing mount。启停与补全全部落在 frontmatter 行级手术上。

function skillIdFor(path) {
  return createHmac('sha256', skillsIdSecret).update(path).digest('base64url')
}

function bodyHashOf(raw, bodyStart) {
  return createHash('sha256').update(raw.slice(bodyStart)).digest('hex')
}

/** 定位 frontmatter：返回内部区间索引；无 frontmatter 返回 undefined。 */
function locateSkillFrontmatter(raw) {
  const firstLineEnd = raw.indexOf('\n')
  if (firstLineEnd < 0) return undefined
  if (raw.slice(0, firstLineEnd).replace(/\r$/, '') !== '---') return undefined
  let lineStart = firstLineEnd + 1
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline
    if (raw.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') {
      return { headStart: firstLineEnd + 1, headEnd: lineStart, bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1 }
    }
    if (nextNewline < 0) return undefined
    lineStart = nextNewline + 1
  }
  return undefined
}

function unquoteScalar(text) {
  const trimmed = text.trim()
  if (trimmed.length >= 2) {
    const quote = trimmed[0]
    if ((quote === '"' || quote === '\'') && trimmed.endsWith(quote)) return trimmed.slice(1, -1)
  }
  return trimmed
}

/** 官方解析器同款宽松布尔：true/false、yes/no、on/off、1/0；其余 undefined。 */
function parseLooseBoolean(value) {
  if (typeof value !== 'string') return undefined
  switch (value.trim().toLowerCase()) {
    case 'true': case 'yes': case 'on': case '1': return true
    case 'false': case 'no': case 'off': case '0': return false
    default: return undefined
  }
}

// 保守解析 frontmatter 顶层字段：只承诺管理动作需要的简单标量；块标量/嵌套结构归 complex
// （展示用拼接文本），绝不假装理解完整 YAML——官方解析器若因复杂结构得出不同结论，
// 条目会以 invalid 或只读形态出现，不会误写。
function parseSkillFrontmatterData(raw) {
  const located = locateSkillFrontmatter(raw)
  if (located === undefined) return undefined
  const inner = raw.slice(located.headStart, located.headEnd)
  const lines = inner.split(/\r?\n/)
  const fields = new Map()
  const TOP_LEVEL = /^([A-Za-z][A-Za-z0-9_-]*):(?:[ \t]*(.*))?$/
  for (let index = 0; index < lines.length;) {
    const match = lines[index].match(TOP_LEVEL)
    if (match === null) { index += 1; continue }
    const key = match[1]
    let rest = typeof match[2] === 'string' ? match[2].trim() : ''
    index += 1
    let complex = false
    let text = rest
    if (rest === '' || rest === '|' || rest === '>' || rest.startsWith('|') || rest.startsWith('>') || rest.startsWith('[') || rest.startsWith('{')) {
      complex = true
      const collected = []
      if (rest !== '' && rest !== '|' && rest !== '>') collected.push(rest.replace(/^[|>][+-]?[0-9]*$/, '').trim())
      while (index < lines.length && lines[index].match(TOP_LEVEL) === null) {
        collected.push(lines[index].replace(/^[ \t]+/, ''))
        index += 1
      }
      text = collected.filter((part) => part !== '').join(' ')
    } else if (rest.startsWith('"') && !rest.endsWith('"')) {
      complex = true
      const collected = [rest]
      while (index < lines.length && !lines[index].endsWith('"')) { collected.push(lines[index].trim()); index += 1 }
      text = collected.join(' ')
    }
    fields.set(key, { value: complex ? text : unquoteScalar(rest), complex })
  }
  return { fields, inner, headStart: located.headStart, headEnd: located.headEnd, bodyStart: located.bodyStart }
}

/** 由解析出的字段求调用位状态；官方语义：缺席即允许，宽松布尔失败按允许处理。 */
function resolveSkillInvocationState(parsed) {
  const legacyKeys = Object.keys(SKILL_LEGACY_KEYS).filter((key) => parsed.fields.has(key))
  const disable = parsed.fields.get('disable-model-invocation')
  const userKey = parsed.fields.get('user-invocable')
  return {
    modelInvocable: parseLooseBoolean(disable?.value) !== true,
    userInvocable: parseLooseBoolean(userKey?.value) !== false,
    legacyKeys,
  }
}

/** 单文件评估：产出列表条目核心（不含来源/可写等扫描上下文）。 */
function evaluateSkillFile(raw) {
  const parsed = parseSkillFrontmatterData(raw)
  if (parsed === undefined) return { invalid: 'missing-frontmatter' }
  const invocation = resolveSkillInvocationState(parsed)
  const nameField = parsed.fields.get('name')
  const descriptionField = parsed.fields.get('description')
  const usageField = parsed.fields.get('whenToUse')
  const name = String(nameField?.value ?? '')
  if (name === '') return { invalid: 'missing-name', invocation }
  if (!SKILL_NAME_RE.test(name)) return { invalid: 'invalid-name', invocation }
  if (invocation.legacyKeys.length > 0) return { name, description: String(descriptionField?.value ?? ''), invocation, invalid: 'legacy-invocation-key:' + invocation.legacyKeys.join(',') }
  const description = String(descriptionField?.value ?? '')
  if (description === '') return { invalid: 'missing-description', invocation }
  return {
    name,
    description,
    usage: usageField !== undefined ? String(usageField.value ?? '') : '',
    invocation,
  }
}

/** 在 frontmatter 内做顶层行级手术的原语：返回新的完整文件文本。 */
function rewriteFrontmatterInner(raw, located, nextLines) {
  return raw.slice(0, located.headStart) + nextLines.join('\n') + '\n' + raw.slice(located.headEnd)
}

function splitHeaderLines(located, raw) {
  const lines = raw.slice(located.headStart, located.headEnd).split(/\r?\n/)
  // 收尾空串来自「关闭 --- 前的换行」，不还原会在每次手术时累积空行。
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

// 启停开关：model → 规范键 disable-model-invocation（禁用行值 true）；user → user-invocable（禁用行值 false）。
// enable=true 删键行（缺席即允许），enable=false 原位写入或改值。
function setSkillInvocationKey(raw, kind, enable) {
  const located = locateSkillFrontmatter(raw)
  if (located === undefined) throw new Error('missing-frontmatter')
  const canonical = kind === 'model' ? 'disable-model-invocation' : 'user-invocable'
  const disabledLine = kind === 'model' ? 'disable-model-invocation: true' : 'user-invocable: false'
  const lines = splitHeaderLines(located, raw)
  const matcher = new RegExp('^' + canonical + ':(?:[ \t].*)?$')
  const next = []
  let existing = false
  for (const line of lines) {
    if (matcher.test(line)) {
      existing = true
      if (!enable) next.push(disabledLine)
      continue
    }
    next.push(line)
  }
  if (!existing && !enable) next.unshift(disabledLine)
  return rewriteFrontmatterInner(raw, located, next)
}

/** legacy 调用键一键修复：换算为规范键或删除默认真值行；不可解析的布尔保持原样。 */
function fixLegacySkillInvocationKeys(raw) {
  const located = locateSkillFrontmatter(raw)
  if (located === undefined) throw new Error('missing-frontmatter')
  const lines = splitHeaderLines(located, raw)
  const next = []
  const renamed = []
  for (const line of lines) {
    const legacy = Object.keys(SKILL_LEGACY_KEYS).find((key) => line.startsWith(key + ':'))
    if (legacy === undefined) { next.push(line); continue }
    const { canonical, invert } = SKILL_LEGACY_KEYS[legacy]
    const value = parseLooseBoolean(line.slice(legacy.length + 1))
    if (value === undefined) { next.push(line); continue }
    // 换算语义：legacy 值等价于「该调用位被禁用」时才保留规范禁用行，否则删行。
    const disabled = invert ? !value : value
    renamed.push(legacy)
    if (disabled) next.push(canonical === 'disable-model-invocation' ? 'disable-model-invocation: true' : 'user-invocable: false')
  }
  return { text: rewriteFrontmatterInner(raw, located, next), changed: renamed.length > 0, renamed }
}

/** 扫描根固定五类；工作区路径精确去重（权限面板同口径）。custom 来源 v1 不扫。 */
function buildSkillRoots(ctx, dshHome) {
  const roots = []
  const seenProjects = new Set()
  const workspaceRegistry = ctx.get('workspaceRegistry')
  if (typeof workspaceRegistry?.list === 'function') {
    for (const workspace of workspaceRegistry.list()) {
      const projectRoot = workspaceDirectory(workspaceRegistry, workspace)
      if (projectRoot === undefined || seenProjects.has(projectRoot)) continue
      seenProjects.add(projectRoot)
      roots.push({ source: 'project-dsh', projectRoot, dir: join(projectRoot, '.dsh', 'skills'), writable: true })
      roots.push({ source: 'project-agents', projectRoot, dir: join(projectRoot, '.agents', 'skills'), writable: true })
    }
  }
  const agentsHome = process.env.DSH_AGENTS_HOME?.trim() || join(homedir(), '.agents')
  roots.push({ source: 'user-dsh', dir: join(dshHome, 'skills'), writable: true })
  roots.push({ source: 'user-agents', dir: join(agentsHome, 'skills'), writable: true })
  const bundledDir = process.env.DSH_BUNDLED_SKILL_DIR?.trim()
  if (bundledDir !== undefined && bundledDir !== '') roots.push({ source: 'bundled', dir: bundledDir, writable: false })
  return roots
}

/** 全量扫描：一层深度发现目录 bundle 与扁平 .md，逐文件评估并标注同名遮蔽。
 *  fileCache 只跳过「读文件 + 解析」这一步：目录发现、realpath 去重、权限与 stat
 *  每次都重跑，缓存命中判据是 stat 的 size+mtimeMs 指纹（先记录后复用）。 */
async function scanSkillEntries(ctx, dshHome, fileCache) {
  const roots = []
  const entries = []
  // 同一物理目录可能被两条根规则同时命中（典型：HOME 本身注册为工作区时，
  // ~/.agents/skills 既是 user-agents 又是该工作区的 project-agents）。按解析路径
  // 去重、保留 rank 最高（数字最小）的来源标签，否则整个目录的候选都会双份并互相标遮蔽。
  const effectiveRoots = new Map()
  for (const def of buildSkillRoots(ctx, dshHome)) {
    let resolvedDir
    try {
      if (def.projectRoot) {
        // 工作区根由宿主登记，其下的 .dsh/.agents 和 skills 均须为真实目录。
        if (!(await lstat(dirname(def.dir))).isDirectory() || !(await lstat(def.dir)).isDirectory()) continue
      } else if (!(await stat(def.dir)).isDirectory()) continue
      resolvedDir = await realpath(def.dir)
      if (def.projectRoot && !isAtOrUnderPath(await realpath(def.projectRoot), resolvedDir)) continue
    } catch (_) { continue }
    const previous = effectiveRoots.get(resolvedDir)
    const rank = SKILL_SOURCE_RANK[def.source] ?? 999
    if (previous === undefined || rank < previous.rank) {
      effectiveRoots.set(resolvedDir, { ...def, dir: resolvedDir, rank })
    }
  }
  for (const def of effectiveRoots.values()) {
    const dirWritable = def.writable && await hasAgentAccess(def.dir, true)
    roots.push({ source: def.source, dir: def.dir, writable: dirWritable })
    let dirents
    try {
      dirents = await readdir(def.dir, { withFileTypes: true })
    } catch (error) {
      roots[roots.length - 1].error = error?.code || error?.message || String(error)
      continue
    }
    for (const dirent of [...dirents].sort((left, right) => left.name.localeCompare(right.name))) {
      const bundlePath = join(def.dir, dirent.name)
      const path = dirent.isDirectory() ? join(bundlePath, 'SKILL.md') : dirent.isFile() && dirent.name.endsWith('.md') ? bundlePath : undefined
      if (path === undefined) continue
      const base = { id: skillIdFor(path), path, source: def.source, rank: def.rank, dir: def.dir, writable: dirWritable && await hasAgentAccess(path, false) }
      try {
        const info = await lstat(path)
        if (!info.isFile()) continue
        if (info.size > MAX_SKILL_FILE_BYTES) { entries.push({ ...base, invalid: 'too-large' }); continue }
        const cached = fileCache?.get(path)
        if (cached !== undefined && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
          entries.push({ ...base, ...cached.evaluated, bodyHash: cached.bodyHash, bytes: info.size })
          continue
        }
        const raw = await readFile(path, 'utf8')
        const evaluated = evaluateSkillFile(raw)
        const bodyHash = bodyHashOf(raw, locateSkillFrontmatter(raw)?.bodyStart ?? 0)
        fileCache?.set(path, { size: info.size, mtimeMs: info.mtimeMs, evaluated, bodyHash })
        entries.push({ ...base, ...evaluated, bodyHash, bytes: info.size })
      } catch (error) {
        entries.push({ ...base, invalid: 'read-error:' + (error?.code || error?.message || String(error)).slice(0, 80) })
      }
    }
  }
  // 本轮未再出现的路径从缓存剔除：技能被删除/改名后缓存不残留悬挂条目。
  if (fileCache !== undefined) {
    const seen = new Set(entries.map((entry) => entry.path))
    for (const key of [...fileCache.keys()]) if (!seen.has(key)) fileCache.delete(key)
  }
  const winners = new Map()
  for (const entry of entries) {
    if (entry.invalid !== undefined) continue
    const current = winners.get(entry.name)
    const better = current === undefined
      || entry.rank < current.rank
      || (entry.rank === current.rank && (entry.path < current.path))
    if (better) winners.set(entry.name, entry)
  }
  for (const entry of entries) {
    if (entry.invalid === undefined && winners.get(entry.name) !== entry) entry.shadowed = true
  }
  entries.sort((left, right) => left.rank - right.rank || (left.name ?? '').localeCompare(right.name ?? '') || left.path.localeCompare(right.path))
  return { roots, entries }
}

async function loadSkillsIndex(dshHome) {
  try {
    const parsed = JSON.parse(await readFile(join(dshHome, SKILLS_INDEX_FILE), 'utf8'))
    if (parsed?.version !== SKILLS_INDEX_VERSION || typeof parsed.entries !== 'object' || parsed.entries === null) return {}
    const entries = {}
    for (const [path, record] of Object.entries(parsed.entries)) {
      if (typeof path !== 'string' || typeof record?.bodyHash !== 'string') continue
      // v2 起记录携带 AI 注释本体（仅面板展示，不写技能文件）；无 note 的记录视为无效丢弃。
      const note = record.note
      if (note === undefined || note === null) continue
      if (typeof note.description !== 'string' || note.description === '' || typeof note.usage !== 'string') continue
      entries[path] = { bodyHash: record.bodyHash, note: { description: note.description, usage: note.usage }, ...(typeof record.model === 'string' ? { model: record.model } : {}), ...(typeof record.at === 'number' ? { at: record.at } : {}) }
    }
    return entries
  } catch (_) { return {} }
}

async function saveSkillsIndex(dshHome, entries) {
  await mkdir(dshHome, { recursive: true })
  const target = join(dshHome, SKILLS_INDEX_FILE)
  const temporary = `${target}.tmp-${randomUUID()}`
  await writeFile(temporary, JSON.stringify({ version: SKILLS_INDEX_VERSION, entries }), { mode: 0o600 })
  await rename(temporary, target)
}

/** 批量候选：非 invalid、非遮蔽；未注释或正文已变的进候选，已注释（正文未变）单列待确认覆盖。 */
function selectSkillBatchCandidates(entries, index) {
  const candidates = []
  const annotated = []
  const skipped = []
  for (const entry of entries) {
    if (entry.invalid !== undefined) skipped.push({ id: entry.id, name: entry.name ?? '', reason: entry.invalid })
    else if (entry.shadowed === true) skipped.push({ id: entry.id, name: entry.name, reason: 'shadowed' })
    else {
      const record = index[entry.path]
      if (record?.note !== undefined && record.bodyHash === entry.bodyHash) annotated.push({ id: entry.id, name: entry.name, source: entry.source })
      else candidates.push({ id: entry.id, name: entry.name, source: entry.source })
    }
  }
  return { candidates, annotated, skipped }
}

function publicSkillEntry(entry, index) {
  const record = entry.path !== undefined ? index[entry.path] : undefined
  const noteFresh = record !== undefined && record.bodyHash === entry.bodyHash && record.note !== undefined
  return {
    id: entry.id,
    name: entry.name ?? '',
    description: entry.description ?? '',
    usage: entry.usage ?? '',
    invocation: {
      model: entry.invocation?.modelInvocable !== false,
      user: entry.invocation?.userInvocable !== false,
    },
    source: entry.source,
    writable: entry.writable === true,
    shadowed: entry.shadowed === true,
    ...(entry.invalid !== undefined ? { invalid: entry.invalid } : {}),
    ...(record?.note !== undefined ? { note: { ...record.note, stale: !noteFresh }, model: record.model, at: record.at } : {}),
    annotated: noteFresh,
  }
}

/** 变更类动作共用通道：重扫定位签名 ID（浏览器零路径输入），校验后执行手术。 */
async function mutateSkillEntryById(ctx, dshHome, index, id, allowInvalid, mutate, fileCache) {
  if (typeof id !== 'string' || id === '') return { ok: false, error: 'unknown-skill' }
  const { entries } = await scanSkillEntries(ctx, dshHome, fileCache)
  const entry = entries.find((candidate) => candidate.id === id)
  if (entry === undefined) return { ok: false, error: 'unknown-skill' }
  if (entry.invalid !== undefined && !(allowInvalid === true && entry.invalid.startsWith('legacy-invocation-key:'))) return { ok: false, error: 'invalid-skill', detail: entry.invalid }
  if (entry.writable !== true) return { ok: false, error: 'read-only-source' }
  const before = await lstat(entry.path)
  if (!before.isFile() || before.nlink !== 1 || await realpath(entry.path) !== entry.path) return { ok: false, error: 'read-only-source' }
  const raw = await readFile(entry.path, 'utf8')
  const outcome = mutate(raw, entry)
  if (outcome.text !== raw) {
    const temp = join(dirname(entry.path), `.skill-${randomUUID()}.tmp`)
    const file = await open(temp, 'wx', 0o600)
    try {
      try {
        await file.writeFile(outcome.text, 'utf8')
        const created = await file.stat()
        if (created.uid !== before.uid || created.gid !== before.gid) await file.chown(before.uid, before.gid)
        await file.chmod(before.mode & 0o777)
      } finally { await file.close() }
      const current = await lstat(entry.path)
      if (current.ino !== before.ino || current.dev !== before.dev || current.ctimeMs !== before.ctimeMs ||
          await realpath(entry.path) !== entry.path) return { ok: false, error: 'unknown-skill' }
      await rename(temp, entry.path)
    } finally { await unlink(temp).catch(() => {}) }
    // 宿主自身写入主动失效缓存：不依赖 mtime 指纹在极端情况下（同毫秒同尺寸）的判断。
    fileCache?.delete(entry.path)
  }
  const evaluated = evaluateSkillFile(outcome.text)
  const freshLocated = locateSkillFrontmatter(outcome.text)
  const fresh = { ...entry, ...evaluated, bodyHash: bodyHashOf(outcome.text, freshLocated?.bodyStart ?? 0) }
  if (evaluated.invalid === undefined) delete fresh.invalid
  return { ok: true, entry: publicSkillEntry(fresh, index), entryPath: entry.path }
}

// 补全输出语言白名单：只认 'zh'，其余一切输入（含缺省/伪造）一律按 'en' 处理——
// 与 DSH locale 服务的 en 兜底语义一致；语言是枚举开关，浏览器永远送不进自由文本。
function normalizeSkillDescribeLang(value) {
  return value === 'zh' ? 'zh' : 'en'
}

function skillDescribeSystemPrompt(lang) {
  // 输出语言跟随 DSH 界面语言（客户端下发 effective locale 枚举）：中文环境出简体中文，
  // 英文环境出英文；无论哪种，都不跟随技能正文自身的语言。
  const languageRule = lang === 'zh'
    ? '"description" and "whenToUse" MUST be written in Simplified Chinese regardless of the skill body language'
    : '"description" and "whenToUse" MUST be written in English regardless of the skill body language'
  return [
    'You write catalog metadata for agent-harness skills.',
    'Reply with STRICT JSON only, no markdown fences, no extra keys, no commentary:',
    '{"description":"...","whenToUse":"..."}',
    'Rules: ' + languageRule + '; "description" is ONE routing sentence (max ' + SKILL_DESCRIPTION_MAX_CHARS + ' characters) saying what the skill does and when to pick it; "whenToUse" is short usage guidance (max ' + SKILL_USAGE_MAX_CHARS + ' characters); never use line breaks inside either value.',
  ].join(' ')
}

function sanitizeSkillDraftText(value, maxChars) {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex -- 控制字符按不可信输入剔除
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .trim()
    .slice(0, maxChars)
}

function extractSkillDraftJson(text) {
  // 模型输出按不可信数据处理：先剥掉会破坏 JSON.parse 的裸控制字符（保留换行/回车/制表）。
  const cleaned = String(text ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('no-json-object')
  const parsed = JSON.parse(cleaned.slice(start, end + 1))
  const description = sanitizeSkillDraftText(parsed?.description, SKILL_DESCRIPTION_MAX_CHARS)
  if (description === '') throw new Error('empty-description')
  return { description, usage: sanitizeSkillDraftText(parsed?.whenToUse, SKILL_USAGE_MAX_CHARS) }
}

// 日志事件为结构化 {code, params}：宿主只发稳定代码，本地化文案由客户端词典渲染，
// 宿主侧不拼任何用户可见语言（AGENTS.md 双语约束）。
async function collectLlmText(llm, options) {
  const controller = new AbortController()
  const timeoutHandle = setTimeout(() => controller.abort(new Error('describe-timeout')), options.timeoutMs ?? SKILL_DESCRIBE_TIMEOUT_MS)
  // 外部取消（批量取消 / Fiber 销毁）级联到本地 controller，立即中断在途流。
  const onExternalAbort = () => controller.abort(new Error('batch-cancelled'))
  if (options.signal !== undefined) options.signal.addEventListener('abort', onExternalAbort)
  // 等待首包/长输出的可观测性：每 10 秒向日志回调报告一次已等待时长。
  const startedAt = Date.now()
  const waitTicker = options.onEvent === undefined ? undefined : setInterval(() => {
    options.onEvent('wait', { secs: Math.round((Date.now() - startedAt) / 1000) })
  }, 10 * 1000)
  try {
    let text = ''
    let reasoningChars = 0
    let finishKind = null
    let blockText
    const stream = llm.stream({
      provider: options.provider,
      model: options.model,
      system: options.system ?? skillDescribeSystemPrompt(normalizeSkillDescribeLang(options.lang)),
      ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
      messages: [createSkillDescribeMessage(options.prompt)],
      maxTokens: options.maxTokens ?? SKILL_DESCRIBE_MAX_TOKENS,
      signal: controller.signal,
    })
    let firstChunkSeen = false
    let receivedChars = 0
    for await (const chunk of stream) {
      if (options.onChunk) {
        controller.signal.throwIfAborted()
        options.onChunk(chunk)
      }
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
        if (!firstChunkSeen) {
          firstChunkSeen = true
          options.onEvent?.('first-delta')
        }
        receivedChars += chunk.text.length
        if (chunk.text.length > 0 && receivedChars % 200 < chunk.text.length) options.onEvent?.('progress', { chars: receivedChars })
        text += chunk.text
      } else if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
        // 推理流不进正文，但要计数并在日志里可见：推理耗尽预算正是「正文 0 字符」的头号原因。
        if (!firstChunkSeen) {
          firstChunkSeen = true
          options.onEvent?.('first-reasoning')
        }
        reasoningChars += chunk.text.length
      } else if (chunk?.type === 'block-end' && chunk.block !== undefined && chunk.block !== null && chunk.block.type === 'text' && typeof chunk.block.text === 'string') {
        // 个别适配器不发 text-delta，只在整块里给正文：先存着，流结束后正文仍为空时兜底。
        if (blockText === undefined) blockText = chunk.block.text
      } else if (chunk?.type === 'finish' && chunk.reason !== undefined && chunk.reason !== null) {
        finishKind = typeof chunk.reason === 'object' ? String(chunk.reason.kind ?? '') : String(chunk.reason)
        if (finishKind === '') finishKind = null
      }
    }
    if (text === '' && finishKind !== null) {
      options.onEvent?.(reasoningChars > 0 ? 'finish-reasoning-only' : 'finish-empty', { kind: finishKind, ...(reasoningChars > 0 ? { chars: reasoningChars } : {}) })
    }
    if (text === '' && typeof blockText === 'string' && blockText !== '') {
      options.onEvent?.('block-extract', { chars: blockText.length })
      text = blockText
    }
    if (text === '') {
      // 空输出给出带结束码的明确错误，不再落进误导性的 no-json-object。
      throw new Error('empty-output' + (finishKind !== null ? ':' + finishKind : ''))
    }
    return text
  } catch (error) {
    if (options.onChunk && controller.signal.aborted) throw controller.signal.reason
    throw error
  } finally {
    clearTimeout(timeoutHandle)
    if (waitTicker !== undefined) clearInterval(waitTicker)
    if (options.signal !== undefined) options.signal.removeEventListener('abort', onExternalAbort)
  }
}

// dsh-llm 的消息构造走 createUserMessage；此处只依赖其形状，避免拉起可选依赖。
function createSkillDescribeMessage(prompt) {
  return { role: 'user', content: [{ type: 'text', text: prompt }] }
}

async function describeSkillDraft(llm, entryName, rawContent, provider, model, onEvent, options = {}) {
  const prompt = 'Skill name: ' + entryName + '\n\nSkill file content:\n' + rawContent.slice(0, 16000)
  let lastError
  for (let attempt = 0; attempt < SKILL_DESCRIBE_ATTEMPTS; attempt += 1) {
    // 外部取消（批量取消 / Fiber 销毁）不重试：立即以稳定错误码出栈。
    if (options.signal?.aborted) throw new Error('batch-cancelled')
    try {
      onEvent?.('attempt', { n: attempt + 1, total: SKILL_DESCRIBE_ATTEMPTS, route: provider + '/' + model })
      // 重试时逐级放大输出预算：推理型模型可能耗尽配额却产不出正文。
      const text = await collectLlmText(llm, { provider, model, prompt, onEvent, maxTokens: SKILL_DESCRIBE_MAX_TOKENS * Math.pow(4, attempt), signal: options.signal, lang: options.lang })
      onEvent?.('received', { chars: text.length })
      const draft = extractSkillDraftJson(text)
      onEvent?.('parsed')
      return draft
    } catch (error) {
      if (options.signal?.aborted) throw new Error('batch-cancelled')
      const message = String((error && error.message) || error).slice(0, 120)
      onEvent?.(attempt < SKILL_DESCRIBE_ATTEMPTS - 1 ? 'failed-retry' : 'failed', { message })
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

/** 模型清单白名单：describe/批量运行时以此复核 provider/model 组合。 */
async function listSkillModels(llm, agentDefaultModel, inspector) {
  const providers = typeof llm.listProviders === 'function' ? llm.listProviders() : []
  let complete = Array.isArray(providers) && providers.length > 0
  const models = []
  const seen = new Set()
  for (const provider of Array.isArray(providers) ? providers : []) {
    if (typeof provider?.id !== 'string') { complete = false; continue }
    let providerModels
    try {
      providerModels = await llm.listModels(provider.id)
    } catch (_) { complete = false; continue }
    if (!Array.isArray(providerModels)) complete = false
    for (const model of Array.isArray(providerModels) ? providerModels : []) {
      if (typeof model?.id !== 'string') { complete = false; continue }
      const key = provider.id + '\u0000' + model.id
      if (seen.has(key)) continue
      seen.add(key)
      models.push({ provider: provider.id, providerName: typeof provider.name === 'string' ? provider.name : provider.id, id: model.id, name: typeof model.name === 'string' ? model.name : model.id })
    }
  }
  let current
  try {
    const selection = agentDefaultModel?.currentSelection?.()
    if (typeof selection?.provider === 'string' && typeof selection?.model === 'string') current = { provider: selection.provider, model: selection.model }
  } catch (_) {}
  inspector?.observe(models, { complete })
  return { models, ...(current !== undefined ? { current } : {}) }
}

// 适配器私有 reasoning metadata → 可下发 JSON：efforts 只留 id/name/非空 description，去重保序；
// defaultEffort 非空才保留；无效则 undefined——绝不把适配器内部对象或函数发到 Web。
function publicSubagentReasoning(reasoning) {
  if (reasoning === null || typeof reasoning !== 'object') return undefined
  const source = Array.isArray(reasoning.efforts) ? reasoning.efforts : []
  const efforts = []
  const seen = new Set()
  for (const entry of source) {
    if (entry === null || typeof entry !== 'object') continue
    const id = typeof entry.id === 'string' ? entry.id : ''
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    const name = typeof entry.name === 'string' && entry.name !== '' ? entry.name : id
    const description = typeof entry.description === 'string' && entry.description !== '' ? entry.description : undefined
    efforts.push(description !== undefined ? { id, name, description } : { id, name })
  }
  const defaultEffort = typeof reasoning.defaultEffort === 'string' && reasoning.defaultEffort !== '' ? reasoning.defaultEffort : undefined
  if (efforts.length === 0 && defaultEffort === undefined) return undefined
  return { ...(efforts.length > 0 ? { efforts } : {}), ...(defaultEffort !== undefined ? { defaultEffort } : {}) }
}

// 子代理模型清单：沿用 skills-models 的 provider/model 白名单口径，为每个模型附加
// publicSubagentReasoning 裁剪的 reasoning metadata；resolveModelInfo 缺席或单模型解析失败
// 时保留原有目录项（不让整个快照失败）。
async function listSubagentModels(llm, agentDefaultModel, inspector) {
  const catalog = await listSkillModels(llm, agentDefaultModel, inspector)
  const resolve = llm !== undefined && typeof llm.resolveModelInfo === 'function'
    ? (provider, model) => llm.resolveModelInfo(provider, model)
    : null
  const models = []
  for (const item of catalog.models) {
    let reasoning
    if (resolve !== null) {
      try {
        const info = await resolve(item.provider, item.id)
        const publicReasoning = info !== null && typeof info === 'object' ? publicSubagentReasoning(info.reasoning) : undefined
        if (publicReasoning !== undefined) reasoning = publicReasoning
      } catch (_) {}
    }
    models.push(reasoning !== undefined ? { ...item, reasoning } : item)
  }
  return { ...catalog, models }
}

/** 子代理路由配置的空档（inherit）：与未安装本功能的原生行为完全一致。 */
function createEmptySubagentRoute() {
  // 不含 preset 键：空预设不落盘，磁盘形状与 v2.0.8 及之前逐字节兼容（注入端按 absent = 跟随父代）。
  return { version: SUBAGENT_ROUTE_VERSION, mode: 'inherit' }
}

/**
 * 解析磁盘上的子代理路由配置：损坏/版本不符/未知模式回退 inherit（零侵入，不因坏配置破坏派生）。
 * v1.4.12 起草稿保留：provider/model/reasoningEffort/fallbacks 在三个模式下统一保留（custom 仍必填
 * 主路由）——模式只决定是否生效（resolveSubagentInjection 仅在 custom 消费主路由、follow/custom
 * 消费回退），切换模式保存不再销毁已保存的自定义配置。
 */
function parseSubagentRouteText(text) {
  const fallback = createEmptySubagentRoute()
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (_) {
    return fallback
  }
  if (parsed?.version !== SUBAGENT_ROUTE_VERSION || !SUBAGENT_ROUTE_MODES.includes(parsed.mode)) return fallback
  // 回退列表（v1.1）custom/follow 共用：逐条 trim+截断、剔除空字段与重复路由（同 provider+model 只留首个）。
  const fallbacks = []
  if (Array.isArray(parsed.fallbacks)) {
    for (const entry of parsed.fallbacks) {
      if (fallbacks.length >= SUBAGENT_ROUTE_FALLBACK_MAX) break
      if (entry === null || typeof entry !== 'object') continue
      const provider = typeof entry.provider === 'string' ? entry.provider.trim().slice(0, MAX_SUBAGENT_ROUTE_FIELD) : ''
      const model = typeof entry.model === 'string' ? entry.model.trim().slice(0, MAX_SUBAGENT_ROUTE_FIELD) : ''
      if (provider === '' || model === '') continue
      const reasoningEffort = typeof entry.reasoningEffort === 'string' ? entry.reasoningEffort.trim().slice(0, MAX_SUBAGENT_ROUTE_FIELD) : ''
      if (fallbacks.some((item) => item.provider === provider && item.model === model)) continue
      fallbacks.push({ provider, model, ...(reasoningEffort !== '' ? { reasoningEffort } : {}) })
    }
  }
  const provider = typeof parsed.provider === 'string' ? parsed.provider.trim().slice(0, MAX_SUBAGENT_ROUTE_FIELD) : ''
  const model = typeof parsed.model === 'string' ? parsed.model.trim().slice(0, MAX_SUBAGENT_ROUTE_FIELD) : ''
  // custom 主路由必填：缺任一字段整体回退空档（历史行为不变）；草稿模式下缺字段仅视为「无草稿」。
  if (parsed.mode === 'custom' && (provider === '' || model === '')) return fallback
  // reasoningEffort 是可选的 adapter 自有等级 ID：只有字符串、trim 后非空才保留（空串视为默认）。
  const reasoningEffort = provider !== '' && model !== '' && typeof parsed.reasoningEffort === 'string' ? parsed.reasoningEffort.trim().slice(0, MAX_SUBAGENT_ROUTE_FIELD) : ''
  // 独立 Agent 预设（v2.0.9）：与模式无关的全局字段；空串 = 跟随父代。存在性校验在保存端做
  // （磁盘配置容忍失效 id——旧宿主/预设被删时注入端按 provider 能力门跳过，不阻塞派生）。
  const preset = typeof parsed.preset === 'string' ? parsed.preset.trim().slice(0, MAX_SUBAGENT_ROUTE_FIELD) : ''
  return {
    version: SUBAGENT_ROUTE_VERSION,
    mode: parsed.mode,
    ...(provider !== '' && model !== '' ? { provider, model } : {}),
    ...(reasoningEffort !== '' ? { reasoningEffort } : {}),
    ...(fallbacks.length > 0 ? { fallbacks } : {}),
    ...(preset !== '' ? { preset } : {}),
  }
}

async function loadSubagentRoute(dshHome) {
  try {
    const target = join(dshHome, SUBAGENT_ROUTE_FILE)
    const info = await stat(target)
    if (info.size > MAX_SUBAGENT_ROUTE_BYTES) return createEmptySubagentRoute()
    return parseSubagentRouteText(await readFile(target, 'utf8'))
  } catch (_) {
    return createEmptySubagentRoute()
  }
}

async function saveSubagentRoute(dshHome, config) {
  await mkdir(dshHome, { recursive: true })
  const target = join(dshHome, SUBAGENT_ROUTE_FILE)
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(config), { mode: 0o600 })
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true })
  }
}

function sanitizeSettingsNavConfig(value) {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || Array.isArray(value)) return null

  let order = null
  if (Array.isArray(value.order)) {
    order = value.order
      .filter((id) => typeof id === 'string' && NAV_ITEM_ID_RE.test(id.trim()))
      .map((id) => id.trim())
      .slice(0, MAX_NAV_ITEMS)
  }

  let hidden = []
  if (Array.isArray(value.hidden)) {
    hidden = value.hidden
      .filter((id) => typeof id === 'string' && id.trim() !== 'dsh-service' && NAV_ITEM_ID_RE.test(id.trim()))
      .map((id) => id.trim())
      .slice(0, MAX_NAV_ITEMS)
  }

  return {
    order,
    hidden,
  }
}

// 额度卡排序、显隐与列宽：order 名单 + hidden 名单 + 可选 spans（provider→1|2）映射，名单成员是
// **供应商名**而非 slot id——供应商名由 settings / llm 渠道清单派生，字符集可能含
// 中文、空格、`@` 等（`llm-pi-ai` 的 provider 键就是用户自定义字符串），故这里不套
// NAV_ITEM_ID_RE，只做长度与类型约束；真正的内容白名单在客户端（快照里不存在的
// provider 不渲染、也不参与排序），宿主不猜测当前有哪些供应商、更不接受任意路径类输入。
const QUOTA_CARD_ITEM_MAX = 128
function sanitizeQuotaCardsConfig(value) {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || Array.isArray(value)) return null

  const nameOk = (name) => typeof name === 'string' && name.trim() !== '' && name.trim().length <= QUOTA_CARD_ITEM_MAX

  let order = null
  if (Array.isArray(value.order)) {
    order = value.order.filter(nameOk).map((name) => name.trim()).slice(0, MAX_NAV_ITEMS)
  }

  let hidden = []
  if (Array.isArray(value.hidden)) {
    hidden = value.hidden.filter(nameOk).map((name) => name.trim()).slice(0, MAX_NAV_ITEMS)
  }

  let spans = null
  if (value.spans && typeof value.spans === 'object' && !Array.isArray(value.spans)) {
    spans = {}
    for (const [rawName, span] of Object.entries(value.spans)) {
      if ((span !== 1 && span !== 2) || !nameOk(rawName)) continue
      if (Object.keys(spans).length >= MAX_NAV_ITEMS) break
      spans[rawName.trim()] = span
    }
  }

  return spans === null ? { order, hidden } : { order, hidden, spans }
}

// 概览组件布局：order 名单成员是插件自定的组件 id，enabled 是 id→布尔映射，spans 是 id→1|2 列宽映射。
// 组件 id 的内容白名单在客户端（normalizeOverviewWidgetLayout 读取端兜底：未知 id 丢弃、缺失 id 补齐），
// 宿主只做类型/长度/数量约束，不硬编码组件清单——新增组件不需要同步改宿主白名单。
const OVERVIEW_WIDGET_ID_MAX = 64
function sanitizeOverviewWidgetsConfig(value) {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || Array.isArray(value)) return null

  const idOk = (id) => {
    const trimmed = typeof id === 'string' ? id.trim() : ''
    return trimmed !== '' && trimmed.length <= OVERVIEW_WIDGET_ID_MAX
  }

  let order = null
  if (Array.isArray(value.order)) {
    order = value.order.filter(idOk).map((id) => id.trim()).slice(0, MAX_NAV_ITEMS)
  }

  let enabled = null
  if (value.enabled && typeof value.enabled === 'object' && !Array.isArray(value.enabled)) {
    enabled = {}
    for (const [rawId, flag] of Object.entries(value.enabled)) {
      if (typeof flag !== 'boolean' || !idOk(rawId)) continue
      if (Object.keys(enabled).length >= MAX_NAV_ITEMS) break
      enabled[rawId.trim()] = flag
    }
  }

  let spans = null
  if (value.spans && typeof value.spans === 'object' && !Array.isArray(value.spans)) {
    spans = {}
    for (const [rawId, span] of Object.entries(value.spans)) {
      if ((span !== 1 && span !== 2) || !idOk(rawId)) continue
      if (Object.keys(spans).length >= MAX_NAV_ITEMS) break
      spans[rawId.trim()] = span
    }
  }

  let shortcuts = null
  if (Array.isArray(value.shortcuts)) {
    shortcuts = [...new Set(value.shortcuts.filter(idOk).map((id) => id.trim()))].slice(0, MAX_NAV_ITEMS)
  }

  const result = { order, enabled }
  if (spans !== null) result.spans = spans
  if (shortcuts !== null) result.shortcuts = shortcuts
  return result
}

async function loadUnifiedConfig(dshHome) {
  try {
    const target = join(dshHome, UNIFIED_CONFIG_FILE)
    const info = await stat(target)
    if (info.size > MAX_UNIFIED_CONFIG_BYTES) return { version: UNIFIED_CONFIG_VERSION }
    const parsed = JSON.parse(await readFile(target, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed
    }
    return { version: UNIFIED_CONFIG_VERSION }
  } catch (_) {
    return { version: UNIFIED_CONFIG_VERSION }
  }
}

async function saveUnifiedConfig(dshHome, config) {
  await mkdir(dshHome, { recursive: true })
  const target = join(dshHome, UNIFIED_CONFIG_FILE)
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    const payload = JSON.stringify(config, null, 2)
    await writeFile(temporary, payload, { mode: 0o600 })
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true })
  }
}

// 统一配置写串行化（按 dshHome 分链）：读-改-写整个文件必须排队，否则两台设备
// 同时首次迁移（并发 config-set）会在读旧快照后互相覆盖，丢失先写区块。
const unifiedConfigWriteChains = new Map()
function updateUnifiedConfigSection(dshHome, section, value, onlyIfAbsent = false) {
  const previous = unifiedConfigWriteChains.get(dshHome) ?? Promise.resolve()
  const result = previous.then(async () => {
    const current = await loadUnifiedConfig(dshHome)
    // 迁移前的 GET 可能已过时；必须在同一条写队列里判断，不能覆盖刚保存的布局或重置标记。
    if (onlyIfAbsent && current[section] != null) return current
    const updated = Object.assign({}, current, { version: UNIFIED_CONFIG_VERSION })
    if (value === null || value === undefined) {
      delete updated[section]
    } else {
      updated[section] = value
    }
    await saveUnifiedConfig(dshHome, updated)
    return updated
  })
  const tail = result.then(() => undefined, () => undefined)
  unifiedConfigWriteChains.set(dshHome, tail)
  void tail.then(() => {
    if (unifiedConfigWriteChains.get(dshHome) === tail) unifiedConfigWriteChains.delete(dshHome)
  })
  return result
}

// 额度态「不可服务」判定（子代理回退候选过滤用）：lastError 命中配置/凭据/上游 4xx 码集，
// 或任一显示窗口 percent≥100（已用尽）。无数据 / 刷新中 / 瞬态错误视为可用——fail-open，
// 不因额度数据缺席或一次网络抖动误伤正常渠道。
function isRetryableSubagentRouteFailure(failure, signal) {
  if (signal?.aborted === true || failure?.code === 'ABORTED' || (typeof failure?.code === 'string' && /CANCEL|STOP|INTERRUPT/i.test(failure.code))) return false
  const code = typeof failure?.code === 'string' ? failure.code : ''
  if (['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'QUOTA'].includes(code)) return true
  // DSH adapters normalize provider failures without a Harness-owned code to UNKNOWN;
  // only retry those when status independently confirms a transient upstream failure.
  if (code !== 'UNKNOWN') return false
  const status = failure?.status
  return status === 408 || status === 429 || (Number.isInteger(status) && status >= 500 && status <= 599)
}

function quotaProviderUnusable(view) {
  if (view === undefined || view === null) return false
  if (view.refreshing === true) return false
  if (typeof view.lastError === 'string' && view.lastError !== '') {
    if (QUOTA_UNUSABLE_ERROR_RE.test(view.lastError) || QUOTA_UNUSABLE_STATUS_RE.test(view.lastError)) return true
  }
  if (Array.isArray(view.windows)) {
    for (const window of view.windows) {
      if (window !== null && typeof window === 'object' && typeof window.percent === 'number' && window.percent >= 100) return true
    }
  }
  return false
}

// 子代理派生注入（seam 核心，纯函数便于测试）：
// - 请求已显式携带 provider/model → 不干预（显式永远赢，含预设钉死与其他插件注入）；
// - custom → 候选序 = [配置路由, ...回退]；follow → [父会话最新路由, ...回退]；inherit → 无候选；
// - 候选全不可用 → undefined（回落原生继承，不让派生失败）。options.note 用于记录跳过原因。
// 0.2.2-alpha.2 重设计：候选在选择前先按「额度健康 > 配置顺序」排序，并优先避开最近失败的
// provider/model；全部候选都在失败短名单里时仍按优先级选一条（不让派生失败）。
function subagentRouteOrderedCandidates(request, config, options = {}) {
  const ordered = []
  const seen = new Set()
  for (const [index, candidate] of subagentRouteCandidates(request, config, options).entries()) {
    const key = subagentRouteFailureKey(candidate.provider, candidate.model)
    if (seen.has(key)) continue
    seen.add(key)
    if (options.isRoutable !== undefined && !options.isRoutable(candidate.provider, candidate.model)) {
      options.note?.(`${candidate.provider}/${candidate.model} skipped (not routable)`)
      continue
    }
    const quotaHealth = typeof options.isQuotaHealthy === 'function' ? options.isQuotaHealthy(candidate.provider) : undefined
    if (quotaHealth === false) {
      options.note?.(`${candidate.provider}/${candidate.model} skipped (quota-unusable)`)
      continue
    }
    ordered.push({ candidate, quotaRank: quotaHealth === true ? 0 : 1, index })
  }
  ordered.sort((left, right) => left.quotaRank - right.quotaRank || left.index - right.index)
  return ordered.map((entry) => entry.candidate)
}

function pickSubagentCandidate(ordered, options = {}) {
  if (!Array.isArray(ordered) || ordered.length === 0) return undefined
  const now = typeof options.now === 'number' ? options.now : Date.now()
  const isRecentlyFailed = typeof options.isRecentlyFailed === 'function' ? options.isRecentlyFailed : () => false
  const fresh = ordered.filter((candidate) => !isRecentlyFailed(candidate.provider, candidate.model, now))
  if (fresh.length === 0) {
    options.note?.('all candidates are in the recent-failure list; falling back to priority order')
  } else if (fresh.length < ordered.length) {
    options.note?.(`${ordered.length - fresh.length} candidate(s) skipped (recent failure)`)
  }
  return (fresh.length > 0 ? fresh : ordered)[0]
}

function resolveSubagentInjection(request, config, options = {}) {
  return pickSubagentCandidate(subagentRouteOrderedCandidates(request, config, options), options)
}

function subagentRouteCandidates(request, config, options = {}) {
  const agentOptions = request?.agentOptions
  const explicitProvider = typeof agentOptions?.provider === 'string' && agentOptions.provider !== ''
  const explicitModel = typeof agentOptions?.model === 'string' && agentOptions.model !== ''
  if (explicitProvider || explicitModel) return []
  const candidates = []
  if (config?.mode === 'follow') {
    let header
    try {
      header = options.readParentHeader?.(request?.parent)
    } catch (_) {
      header = undefined
    }
    if (typeof header?.provider === 'string' && header.provider !== '' && typeof header?.model === 'string' && header.model !== '') {
      candidates.push({ provider: header.provider, model: header.model })
    }
  } else if (config?.mode === 'custom' && typeof config.provider === 'string' && config.provider !== '' && typeof config.model === 'string' && config.model !== '') {
    const reasoningEffort = typeof config.reasoningEffort === 'string' && config.reasoningEffort !== '' ? config.reasoningEffort : undefined
    candidates.push({ provider: config.provider, model: config.model, ...(reasoningEffort !== undefined ? { reasoningEffort } : {}) })
  }
  // 回退只属于 follow/custom：inherit 不消费任何候选（配置可能按 v1.4.12 草稿保留回退条目，
  // 这里是纯函数层的纵深防御，保证 inherit 恒零干预）。
  if ((config?.mode === 'follow' || config?.mode === 'custom') && Array.isArray(config?.fallbacks)) {
    for (const entry of config.fallbacks) {
      if (entry === null || typeof entry !== 'object') continue
      const provider = typeof entry.provider === 'string' ? entry.provider : ''
      const model = typeof entry.model === 'string' ? entry.model : ''
      if (provider === '' || model === '') continue
      const reasoningEffort = typeof entry.reasoningEffort === 'string' && entry.reasoningEffort !== '' ? entry.reasoningEffort : undefined
      candidates.push({ provider, model, ...(reasoningEffort !== undefined ? { reasoningEffort } : {}) })
    }
  }
  return candidates
}

// ── 子代理派发记录（v1.2）：创建时「实际生效路由」快照 ────────────────────────
// 数据面三态：routed=插件注入 / inherited=父会话最近请求路由 / default=agent-default-model。
// 纯函数便于测试；错误一律 fail-closed——记录失败绝不影响子代理派生本体。

/** 子代理派发记录：childId 去重键 + 生效路由 + 父会话创建时所在回合。 */
function buildSubagentDispatchRecord(agent, parent, dispatch, options = {}) {
  const childId = agent?.session?.id ?? agent?.id
  const parentId = parent?.session?.id
  if (typeof childId !== 'string' || childId === '' || typeof parentId !== 'string' || parentId === '') return undefined
  const providedProvider = typeof dispatch?.provider === 'string' && dispatch.provider !== '' ? dispatch.provider : undefined
  const providedModel = typeof dispatch?.model === 'string' && dispatch.model !== '' ? dispatch.model : undefined
  const providedSource = providedProvider !== undefined && providedModel !== undefined ? (dispatch?.source === 'explicit' ? 'explicit' : 'routed') : undefined
  const reasoningEffort = typeof dispatch?.reasoningEffort === 'string' && dispatch.reasoningEffort !== '' ? dispatch.reasoningEffort : undefined
  let provider = providedProvider
  let model = providedModel
  let source = providedSource
  if (source === undefined) {
    let header
    try {
      header = options.readParentHeader?.(parent)
    } catch (_) {
      header = undefined
    }
    if (typeof header?.provider === 'string' && header.provider !== '' && typeof header?.model === 'string' && header.model !== '') {
      provider = header.provider
      model = header.model
      source = 'inherited'
    }
  }
  if (source === undefined) {
    let selection
    try {
      selection = options.readDefaultSelection?.()
    } catch (_) {
      selection = undefined
    }
    if (typeof selection?.provider === 'string' && selection.provider !== '' && typeof selection?.model === 'string' && selection.model !== '') {
      provider = selection.provider
      model = selection.model
      source = 'default'
    }
  }
  if (typeof provider !== 'string' || provider === '' || typeof model !== 'string' || model === '') return undefined
  const record = { childId, parentId, provider, model, source, at: Date.now() }
  if (typeof dispatch?.label === 'string') record.label = dispatch.label.slice(0, 160)
  let turn
  try {
    turn = lastSubagentTurn(parent, options.scanLimit)
  } catch (_) {
    turn = undefined
  }
  if (typeof turn === 'number' && Number.isFinite(turn)) record.turn = turn
  if (reasoningEffort !== undefined) record.reasoningEffort = reasoningEffort
  // 独立 Agent 预设（v2.0.9）：仅记录插件注入的值；调用方显式携带时不记（来源不是本插件）。
  if (typeof dispatch?.preset === 'string' && dispatch.preset !== '') record.preset = dispatch.preset
  return record
}

// 只消费新追加的子会话事件，不扫描 fork 继承的消息，也不持有会话或消息正文。
function updateSubagentMetrics(record, event) {
  const { type, time, data } = event
  if (type === 'turn/start') {
    record.status = 'running'
    record.startedAt = time
  } else if (type === 'turn/end') {
    const reason = data.reason?.kind
    record.status = ['completed', 'error', 'aborted', 'blocked', 'max-tokens', 'interrupted', 'forked'].includes(reason) ? reason : 'unknown'
    record.elapsedMs = (record.elapsedMs ?? 0) + Math.max(0, time - (record.startedAt ?? record.at))
    delete record.startedAt
  } else if (type === 'assistant/message' && data.usage) {
    const { inputTokens, outputTokens, totalTokens } = data.usage
    if (!Number.isFinite(inputTokens) || !Number.isFinite(outputTokens)) return
    record.inputTokens = (record.inputTokens ?? 0) + inputTokens
    record.outputTokens = (record.outputTokens ?? 0) + outputTokens
    record.totalTokens = (record.totalTokens ?? 0) + (Number.isFinite(totalTokens) ? totalTokens : inputTokens + outputTokens)
  }
}

/** 父会话事件尾向上扫最近一条带数字 `data.turn` 的事件（≤scanLimit 条）；无则 undefined。 */
function lastSubagentTurn(parent, scanLimit = 50) {
  let events
  try {
    if (typeof parent?.session?.snapshotEvents === 'function') events = parent.session.snapshotEvents()
  } catch (_) {
    events = undefined
  }
  if (!Array.isArray(events)) {
    try { events = parent?.session?.events } catch (_) { events = undefined }
  }
  if (!Array.isArray(events)) return undefined
  const limit = Number.isFinite(scanLimit) && scanLimit > 0 ? scanLimit : 50
  const from = Math.max(0, events.length - limit)
  for (let index = events.length - 1; index >= from; index -= 1) {
    const data = events[index]?.data
    if (data !== null && typeof data === 'object' && typeof data.turn === 'number' && Number.isFinite(data.turn)) return data.turn
  }
  return undefined
}

/** 派发记录环形容器：childId 去重、超限丢最旧。返回是否新插入。 */
function pushSubagentDispatchRecord(ring, record, max = SUBAGENT_DISPATCH_MAX) {
  const order = ring.order
  const byChild = ring.byChild
  if (order.length >= max && !byChild.has(record.childId)) {
    const oldest = order.shift()
    if (oldest !== undefined) byChild.delete(oldest)
  }
  if (byChild.has(record.childId)) return false
  byChild.set(record.childId, record)
  order.push(record.childId)
  return true
}

/** 只读过滤：按父会话/回合截取 newest-first 页面。 */
function listSubagentDispatches(ring, payload = {}) {
  const parentId = typeof payload?.parentId === 'string' && payload.parentId !== '' ? payload.parentId : undefined
  const turn = typeof payload?.turn === 'number' && Number.isFinite(payload.turn) ? payload.turn : undefined
  const limit = Math.min(
    SUBAGENT_DISPATCH_PAGE_MAX,
    typeof payload?.limit === 'number' && Number.isFinite(payload.limit) && payload.limit > 0 ? Math.floor(payload.limit) : SUBAGENT_DISPATCH_PAGE_DEFAULT,
  )
  const records = []
  const order = ring.order
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const record = ring.byChild.get(order[index])
    if (record === undefined) continue
    if (parentId !== undefined && record.parentId !== parentId) continue
    if (turn !== undefined && record.turn !== turn) continue
    // 运行耗时在宿主侧取差，避免远程浏览器与服务器时钟偏差。
    records.push(record.startedAt == null ? record : {
      ...record, elapsedMs: (record.elapsedMs ?? 0) + Math.max(0, Date.now() - record.startedAt),
    })
    if (records.length >= limit) break
  }
  return records
}


// ── 移动端适配·宿主半（v0.30）：大 JSON 响应透明压缩 ─────────────────────────
// 长会话的 history JSON 可达数十 MB，手机网络下首屏极慢。给 http.ServerResponse.prototype
// 打补丁：JSON 响应延迟到 end 收尾，按请求 Accept-Encoding 选 br > gzip 异步压缩；
// 小体积与其他 content-type 字节级透传。插件卸载或功能关闭时经 disposer 还原原型。
// 设计边界：ndjson / event-stream 这类增量流即使带 json 字样也绝不缓冲；
// 不经 writeHead 显式带头对象的响应（statusCode + setHeader、Node 隐式头）识别不到，
// 一律透传。

/** 不值得压缩的下限：更小的 JSON 按原始头字节级回放。 */
const MOBILE_COMPRESS_MIN_BYTES = 4 * 1024
/** 超过该体积跳过压缩：避免「原文 + 压缩结果」双份内存尖峰。 */
const MOBILE_COMPRESS_MAX_BYTES = 64 * 1024 * 1024
const MOBILE_BROTLI_QUALITY = 5
const MOBILE_GZIP_LEVEL = 6

// content-type 是否值得走延迟压缩：JSON 且非增量流。
function isCompressibleJsonType(contentType) {
  const value = String(contentType ?? '').toLowerCase()
  if (!value.includes('json')) return false
  // ndjson / event-stream 是持续增量流，整体缓冲会破坏消费语义。
  return !value.includes('ndjson') && !value.includes('event-stream')
}

// Accept-Encoding 选编解码器：br 优先于 gzip；都不接受返回 null（透传）。
function pickCompressionEncoding(acceptEncoding) {
  const accepted = String(acceptEncoding ?? '').toLowerCase()
  if (/\bbr\b/.test(accepted)) return 'br'
  if (/\bgzip\b/.test(accepted)) return 'gzip'
  return null
}

// ── 会话管理（v0.35）：查看/导出/归档/搜索/删除 ─────────────────────────
// 官方能力边界见 AGENTS.md「会话管理官方能力全貌」：官方有 sessionQuery（listSessions/
// readTitleSnapshots/filterSessions/filterEvents 文本谓词）、workspaceRegistry.archiveSession、
// /api/session.export；官方 sqlite 全文搜索默认禁用（openAt:never）；官方无会话删除 API。
// 本插件的搜索走 filterEvents 语义文本谓词（不依赖 sqlite）；删除 = 删会话目录 + 插件侧
// 已删除清单（不动官方存储，残留 archivedSessionIds 死 id 无 UI 影响）。

/** 已删除会话清单：{version, items: [{id, title, cwd, deletedAt}]} */
function createEmptyDeletedSessions() {
  return { version: SESSIONS_DELETED_VERSION, items: [] }
}

async function loadDeletedSessions(dshHome, strict = false) {
  try {
    const parsed = JSON.parse(await readFile(join(dshHome, SESSIONS_DELETED_FILE), 'utf8'))
    if (parsed?.version !== SESSIONS_DELETED_VERSION || !Array.isArray(parsed.items)) throw new Error('invalid-deletion-history')
    const items = parsed.items.filter((item) => item && typeof item.id === 'string')
    if (strict && items.length !== parsed.items.length) throw new Error('invalid-deletion-history')
    return { version: SESSIONS_DELETED_VERSION, items }
  } catch (error) {
    if (strict && error.code !== 'ENOENT') throw error
    return createEmptyDeletedSessions()
  }
}

async function saveDeletedSessions(dshHome, data) {
  await mkdir(dshHome, { recursive: true })
  const target = join(dshHome, SESSIONS_DELETED_FILE)
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(data), { mode: 0o600 })
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true })
  }
}

// 标题缓存磁盘持久化：{version, items: {id: {title, revision?, live}}}——只存标题与指纹，
// 不含任何会话内容；损坏/版本不符整体丢弃（回退全量拉取，宁慢勿错）。at 不落盘：
// 加载后按 0 处理，revision 对不上或缺失时自然判定过期重读。
async function loadSessionTitles(dshHome) {
  try {
    const parsed = JSON.parse(await readFile(join(dshHome, SESSIONS_TITLE_FILE), 'utf8'))
    if (parsed?.version !== SESSIONS_TITLE_VERSION || typeof parsed.items !== 'object' || parsed.items === null) return new Map()
    const entries = new Map()
    for (const [id, entry] of Object.entries(parsed.items)) {
      if (typeof id !== 'string' || id === '') continue
      if (typeof entry?.title !== 'string' || typeof entry.revision !== 'string') continue
      entries.set(id, { title: entry.title, revision: entry.revision, live: entry.live === true, at: 0 })
    }
    return entries
  } catch (_) {
    return new Map()
  }
}

async function saveSessionTitles(dshHome, cache) {
  const items = {}
  for (const [id, entry] of cache) {
    if (typeof entry?.title !== 'string') continue
    items[id] = { title: entry.title, ...(typeof entry.revision === 'string' ? { revision: entry.revision } : {}), live: entry.live === true }
  }
  await mkdir(dshHome, { recursive: true })
  const target = join(dshHome, SESSIONS_TITLE_FILE)
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify({ version: SESSIONS_TITLE_VERSION, items }), { mode: 0o600 })
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true })
  }
}

/**
 * assistant/message 是否「通篇只有工具调用」——含 tool-call 块、且没有任何非空文本块。
 * 官方 agent-loop 把工具调用写进 assistant/message 的 content（append 后才发 tool/call + tool/result），
 * 真实长会话里这类消息占绝大多数（52k 事件样本：873 条 assistant/message，其中 526 条通篇工具调用），
 * 详情页逐条铺开就是「工具相关消息」的主噪音源，故与 tool/* 事件同归折叠块。
 */
function assistantMessageCarriesOnlyToolCalls(event) {
  const content = event?.data?.message?.content
  if (!Array.isArray(content)) return false
  let hasToolCall = false
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    if (block.type === 'tool-call') { hasToolCall = true; continue }
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') return false
  }
  return hasToolCall
}

/** 详情列表的事件归类：'noise'（机制性系统事件）/ 'tool'（工具消息）/ undefined（原样渲染）。 */
function sessionEventCollapseKind(event) {
  const type = event?.type
  if (typeof type !== 'string') return undefined
  if (SESSION_NOISE_TYPES.has(type)) return 'noise'
  if (type.startsWith(SESSION_TOOL_TYPE_PREFIX)) return 'tool'
  if (type === 'assistant/message' && assistantMessageCarriesOnlyToolCalls(event)) return 'tool'
  return undefined
}

/**
 * 单个会话的事件文本（官方 extractSessionEventText 语义，不依赖官方内部包）。
 * **一处有意偏离官方**（v1.6.x 用户点名「tool 相关的消息默认折叠」）：既有文本又有工具调用的
 * assistant/message，正文只留文本——工具调用的 name/arguments 由紧随其后的 tool/call 事件
 * （同一份内容）承载，展开工具消息折叠块即可看到，界面整体不丢信息；通篇只有工具调用的
 * assistant/message 本身就在折叠块里，保留原文，展开后仍见当时的参数。
 */
function sessionEventText(event) {
  if (typeof event !== 'object' || event === null) return ''
  const data = event.data
  if (typeof data !== 'object' || data === null) return ''
  const joinText = (parts) => parts
    .filter((part) => typeof part === 'string')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('\n')
  const blockText = (block) => {
    if (typeof block !== 'object' || block === null) return []
    switch (block.type) {
      case 'text': return typeof block.text === 'string' ? [block.text] : []
      case 'tool-call': return [block.name, block.arguments]
      case 'tool-result': return Array.isArray(block.content) ? block.content.flatMap(blockText) : []
      case 'reasoning':
      case 'image':
      default: return []
    }
  }
  const contentText = (content, options) => joinText(Array.isArray(content)
    ? content.flatMap((block) => (options?.skipToolCalls === true && block?.type === 'tool-call' ? [] : blockText(block)))
    : [])
  const turnEndText = (reason) => {
    switch (reason?.kind) {
      case 'error': return joinText(['error', reason.error?.message])
      case 'aborted': return 'aborted'
      case 'max-tokens':
      case 'interrupted': return reason.kind
      case 'completed':
      default: return ''
    }
  }
  switch (event.type) {
    case 'user/message': return contentText(data.content)
    case 'assistant/message': return contentText(data.message?.content, { skipToolCalls: !assistantMessageCarriesOnlyToolCalls(event) })
    case 'tool/call': return joinText([data.name, data.arguments])
    case 'tool/result': return joinText([contentText(data.message?.content), data.error?.name, data.error?.code])
    case 'todo/write': return joinText(Array.isArray(data.todos) ? data.todos.flatMap((todo) => [todo.status, todo.content]) : [])
    case 'turn/end': return turnEndText(data.reason)
    default: return ''
  }
}

/** 会话目录大小（字节）；会话档案或定位缺失时返回 null。 */
async function sessionDirectoryBytes(ctx, header) {
  try {
    const sessionPersistence = ctx.get('sessionPersistence')
    const location = sessionPersistence?.locate?.(header)
    const dir = typeof location?.path === 'string' ? dirname(location.path) : undefined
    if (dir === undefined) return null
    let total = 0
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) continue
      try {
        const info = await stat(join(dir, entry.name))
        total += info.isFile() ? info.size : 0
      } catch (_) {}
    }
    return total
  } catch (_) {
    return null
  }
}

// 标题相关 revision 键：0.1.7-alpha.1 起，历史（迁移代际）会话的 revision 是
// `${fileRevision}:${corpusHash}` —— fileRevision 自身恰为 5 段（dev:ino:size:mtimeNs:ctimeNs），
// corpusHash 是**全语料**摘要（官方 historicalCorpusRevision 遍历所有会话文件 stat 求和）。
// 后果：任一会话有一次追加，全部历史会话的 revision 立刻变化。
// 标题只由本会话自己的事件折叠而来，语料摘要与标题无关，故比较时剥掉尾部的语料段；
// 本会话文件一变（身份 5 段变化）仍然立刻失效。官方同样按「生命周期身份」而非 revision
// 绑定投影缓存（SessionProjectionCache#cachedPredecessorTitle 用 lifecycleIdentityOf），
// 这里的收窄与之一致。格式不符（段数 ≤5 或非 6 段）时原样返回，不猜结构。
function titleRevisionKey(revision) {
  if (typeof revision !== 'string') return revision
  const segments = revision.split(':')
  if (segments.length !== 6) return revision
  return segments.slice(0, 5).join(':')
}

// 标题缓存条目是否仍新鲜：有 revision 源（sessionPersistence.listSnapshots 可用）时按指纹
// 精确判定——文件没变标题就不变，冷会话永久命中；快照清单里缺席的 id（纯内存 live 会话）
// 及 revision 源不可用时按 TTL 兜底。宁重读不展示旧标题。
// 比较用 titleRevisionKey 归一的键：0.1.5~0.1.6 的 5 段 revision 原样，0.1.7 的 6 段剥掉
// 全局语料摘要（已落盘的旧条目含 6 段原值，归一后同样命中，无需清缓存）。
function sessionTitleFresh(entry, record, revisions, now) {
  if (entry === undefined) return false
  if (revisions !== null) {
    const revision = revisions.get(record.header.id)
    if (revision !== undefined) return titleRevisionKey(entry.revision) === titleRevisionKey(revision)
    return now - entry.at < SESSIONS_TITLE_LIVE_TTL_MS
  }
  const ttl = record.live === true ? SESSIONS_TITLE_LIVE_TTL_MS : SESSIONS_TITLE_COLD_TTL_MS
  return now - entry.at < ttl
}

// 会话管理列表：live + 冷会话合并，标注归档/已删除，补标题。列表不携带体积——
// 体积走 sessions-bytes 懒加载（v0.36：全量下发意味着打开/切换就要逐个 readdir+stat）。
// v1.1.3：readTitleSnapshots 对每个冷会话全量解析整份日志（官方零缓存），改为 revision
// 键控缓存——列表加载只对新增/变更条目重读，重复加载/面板重开零整库扫描；listing 与
// 已删除清单并行获取。
async function listSessionsForManage(ctx, dshHome, scope = 'all', titleCache = null) {
  const sessionQuery = ctx.get('sessionQuery')
  const workspaceRegistry = ctx.get('workspaceRegistry')
  const canUnarchive = workspaceRegistry !== undefined && typeof workspaceRegistry.unarchiveSession === 'function'
  const available = sessionQuery !== undefined && typeof sessionQuery.listSessions === 'function'
  if (!available) {
    return { available: false, items: [], archivedIds: [], deleted: [], canUnarchive: false }
  }
  if (scope === 'deleted') {
    return { available: true, items: [], archivedIds: [], deleted: (await loadDeletedSessions(dshHome)).items, canUnarchive }
  }
  const now = Date.now()
  // revision 源：缓存启用时尽早并行拉取（一次 header-only 目录遍历 + 每会话一次 stat，
  // 与 listSessions 内部同量级）；不可用/失败回落 null → TTL 兜底。
  const sessionPersistence = titleCache !== null ? ctx.get('sessionPersistence') : undefined
  const revisionsPromise = sessionPersistence !== undefined && (typeof sessionPersistence.listSnapshots === 'function' || typeof sessionPersistence.list === 'function')
    ? persistenceListSnapshots(sessionPersistence).then((snapshots) => {
      const revisions = new Map()
      for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
        if (typeof snapshot?.header?.id === 'string' && typeof snapshot.revision === 'string') revisions.set(snapshot.header.id, snapshot.revision)
      }
      return revisions
    }).catch(() => null)
    : Promise.resolve(null)
  const [records, deletedSnapshot] = await Promise.all([
    sessionQuery.listSessions(),
    loadDeletedSessions(dshHome),
  ])
  const deleted = deletedSnapshot.items
  const revisions = await revisionsPromise
  const archivedIds = workspaceRegistry !== undefined && Array.isArray(workspaceRegistry.archivedSessionIds)
    ? [...workspaceRegistry.archivedSessionIds]
    : []
  const archivedSet = new Set(archivedIds)
  const deletedSet = new Set(deleted.map((item) => item.id))
  // scope=archived 只保留归档条目（含 live 会话被归档的情况）；此时仍需标题。
  const recordsInScope = scope === 'archived'
    ? records.filter((record) => archivedSet.has(record.header.id))
    : records
  // 标题折叠（缓存优先）：只重读新增/revision 变更/live 超时的条目；fulfilled 才入缓存
  //（rejected 留空且不缓存，下次自动重试）。缓存条目按插入序 LRU 式淘汰封顶。
  const staleRecords = []
  if (titleCache !== null) {
    for (const record of recordsInScope) {
      if (deletedSet.has(record.header.id)) continue
      if (!sessionTitleFresh(titleCache.get(record.header.id), record, revisions, now)) staleRecords.push(record)
    }
  } else {
    for (const record of recordsInScope) {
      if (!deletedSet.has(record.header.id)) staleRecords.push(record)
    }
  }
  const titles = new Map()
  if (typeof sessionQuery.readTitleSnapshots === 'function' && staleRecords.length > 0) {
    const observed = await sessionQuery.readTitleSnapshots(staleRecords.map((record) => record.header.id))
    for (const entry of observed) {
      if (entry?.sessionId !== undefined && entry?.status === 'fulfilled' && entry.value?.title?.title !== undefined) {
        titles.set(entry.sessionId, entry.value.title.title)
      }
    }
    if (titleCache !== null) {
      const recordById = new Map(staleRecords.map((record) => [record.header.id, record]))
      for (const [id, title] of titles) {
        const record = recordById.get(id)
        if (record === undefined) continue
        titleCache.set(id, { title, revision: revisions !== null ? revisions.get(id) : undefined, at: now, live: record.live === true })
      }
      while (titleCache.size > SESSIONS_TITLE_MAX_ENTRIES) {
        const oldest = titleCache.keys().next().value
        if (oldest === undefined) break
        titleCache.delete(oldest)
      }
      // 落盘随 RPC 收敛（不留在 Fiber 外）：仅本次确实重读过标题才写，原子替换 0600。
      if (titles.size > 0) {
        try { await saveSessionTitles(dshHome, titleCache) } catch (_) {}
      }
    }
  }
  const items = []
  for (const record of recordsInScope) {
    const id = record.header.id
    if (deletedSet.has(id)) continue
    // 子代理识别（官方 SessionHeader 字段）：origin='subagent' 是官方产品分类
    // （dsh-subagent 创建时写入，官方自身也按此圈定）；delegationDepth>0 兜底
    // 老日志缺 origin 的子代理；parentSession 只是 fork 血统（普通 fork 也写），不作判据。
    const subagent = record.header.origin === 'subagent'
      || (typeof record.header.delegationDepth === 'number' && record.header.delegationDepth > 0)
    items.push({
      id,
      title: titles.get(id) ?? (titleCache !== null ? titleCache.get(id)?.title : undefined) ?? '',
      cwd: record.header.cwd ?? null,
      createdAt: record.header.createdAt ?? 0,
      live: record.live === true,
      persisted: record.persisted === true,
      archived: archivedSet.has(id),
      subagent,
    })
  }
  items.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
  return { available: true, items, archivedIds, deleted, canUnarchive }
}

// 批量取会话体积（sessions-bytes 用）：命中缓存秒回、不碰磁盘；未命中再做一次
// listSessions 定位 + 目标目录 stat。缓存键=会话 id（live 体积随增长变化，TTL 兜底、
// 删除主动失效）；未知会话返回 null（不缓存，列表里本就不该出现）。
async function resolveSessionBytesForIds(ctx, ids, cache) {
  const bytes = {}
  const misses = []
  const now = Date.now()
  for (const id of ids) {
    const hit = cache.get(id)
    if (hit !== undefined && now - hit.at < SESSIONS_BYTES_TTL_MS) bytes[id] = hit.bytes
    else misses.push(id)
  }
  if (misses.length === 0) return bytes
  const sessionQuery = ctx.get('sessionQuery')
  let headerById = null
  if (sessionQuery !== undefined && typeof sessionQuery.listSessions === 'function') {
    headerById = new Map()
    try {
      for (const record of await sessionQuery.listSessions()) {
        if (record?.header?.id !== undefined) headerById.set(record.header.id, record.header)
      }
    } catch (_) {
      headerById = null
    }
  }
  // 未命中目录 stat 并发执行（8 路封顶）：首个列表加载的 stat 风暴从串行排队压成小批并行。
  const SESSIONS_BYTES_STAT_CONCURRENCY = 8
  let statCursor = 0
  const statWorkers = Array.from({ length: Math.min(SESSIONS_BYTES_STAT_CONCURRENCY, misses.length) }, async () => {
    while (statCursor < misses.length) {
      const id = misses[statCursor++]
      const header = headerById === null ? undefined : headerById.get(id)
      if (header === undefined) {
        bytes[id] = null
        continue
      }
      const value = await sessionDirectoryBytes(ctx, header)
      cache.set(id, { bytes: value, at: Date.now() })
      if (cache.size > SESSIONS_BYTES_MAX_ENTRIES) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      bytes[id] = value
    }
  })
  await Promise.all(statWorkers)
  return bytes
}

// 分页读取会话事件：readSession 全量后按 seq 游标切片，单槽位宿主缓存（v0.36：冷会话
// 文件不变长期复用、live 会话 30s TTL 兜底新鲜度）；v0.37 center 模式忽略 cursor，围绕命中
// seq ±SESSIONS_VIEW_CONTEXT 条窗口（命中行不一定居中，被行首/行尾裁剪），回传实际 centerSeq，
// nextCursor 指向窗口末条可继续翻页。
async function viewSessionPage(ctx, id, cursor, cacheRef, limit = SESSIONS_VIEW_PAGE_SIZE, center) {
  const sessionQuery = ctx.get('sessionQuery')
  if (sessionQuery === undefined || typeof sessionQuery.readSession !== 'function') return { ok: false, error: 'session-query-unavailable' }
  const live = sessionIsLive(ctx, id)
  const hit = cacheRef !== null && cacheRef.id === id && cacheRef.snapshot !== null && (!cacheRef.live || Date.now() - cacheRef.at < SESSIONS_VIEW_LIVE_TTL_MS)
  let snapshot
  if (hit) {
    snapshot = cacheRef.snapshot
  } else {
    try {
      snapshot = await sessionQuery.readSession(id)
    } catch (error) {
      if (error?.code === 'SESSION_QUERY_NOT_FOUND' || /not found/i.test(String(error?.message || error))) return { ok: false, error: 'session-not-found' }
      return { ok: false, error: error?.message || String(error) }
    }
    // 单槽位：详情同一时刻只浏览一个会话，直接整槽替换；live 只对当前快照记 live 标志。
    cacheRef.id = id
    cacheRef.snapshot = snapshot
    cacheRef.at = Date.now()
    cacheRef.live = live
  }
  const events = Array.isArray(snapshot.events) ? snapshot.events : []
  const total = events.length
  let start
  let centerSeq
  if (center !== undefined && Number.isSafeInteger(center) && total > 0) {
    // seq 有序但不必连续。命中已不存在时定位到其后第一条，越过末尾则取最后一条。
    const match = events.findIndex(event => Number(event.seq) >= center)
    const index = match === -1 ? total - 1 : match
    start = Math.max(0, index - SESSIONS_VIEW_CONTEXT)
    limit = Math.min(total, index + SESSIONS_VIEW_CONTEXT + 1) - start
    centerSeq = Number(events[index].seq)
  } else {
    if (cursor === undefined) {
      start = 0
    } else {
      const nextIndex = events.findIndex((event) => Number(event.seq) > Number(cursor))
      start = nextIndex === -1 ? total : nextIndex
    }
  }
  const slice = events.slice(start, start + limit)
  const items = slice.map((event) => {
    const seq = Number(event.seq)
    // v1.6.x（用户点名）：工具消息与系统事件同样默认折叠——客户端按这两个标志各自合并连续
    // 同类事件成块（noise=机制性系统事件、tool=工具消息），未标记的事件原样渲染。
    const kind = sessionEventCollapseKind(event)
    return {
      seq,
      type: event.type,
      time: typeof event.time === 'number' ? event.time : undefined,
      text: sessionEventText(event),
      noise: kind === 'noise',
      tool: kind === 'tool',
    }
  })
  return {
    ok: true,
    value: {
      session: {
        id: snapshot.session?.id ?? id,
        title: undefined,
        cwd: snapshot.session?.cwd ?? null,
        createdAt: snapshot.session?.createdAt ?? 0,
      },
      items,
      nextCursor: start + items.length < total ? items.at(-1)?.seq : undefined,
      total,
      ...(centerSeq !== undefined ? { centerSeq } : {}),
    },
  }
}

// 内容搜索：优先官方全文索引；不支持索引时回落到有预算的逐会话文本扫描。
async function searchSessionsContent(ctx, dshHome, query, scope = 'all', titleCache = null) {
  const sessionQuery = ctx.get('sessionQuery')
  const result = { available: sessionQuery !== undefined && (typeof sessionQuery.searchSessions === 'function' || typeof sessionQuery.filterEvents === 'function'), query, scope, hits: [] }
  if (!result.available) return result
  const q = typeof query === 'string' ? query.trim() : ''
  if (q === '') return result
  const listed = await listSessionsForManage(ctx, dshHome, 'all', titleCache)
  if (!listed.available) return result
  // scope=all 搜全部会话（含 live，readSession/filterEvents 均支持 live 快照）；archived 只搜归档冷会话。
  const targets = scope === 'archived'
    ? listed.items.filter((item) => item.archived && !item.live)
    : listed.items
  if (targets.length === 0) return result
  const titleById = new Map(targets.map((item) => [item.id, item.title]))
  // 先让 FTS 按归档会话 ID 限定语料，再排名 / 截断；否则归档结果可能全被全局前 N 条挤掉。
  if (typeof sessionQuery.searchSessions === 'function') {
    let page
    try {
      page = await sessionQuery.searchSessions({
        query: q,
        limit: SESSIONS_SEARCH_INDEX_LIMIT,
        ...(scope === 'archived' ? { sessionFilters: [{ kind: 'id', values: [...titleById.keys()] }] } : {}),
      })
    } catch (_) {
      page = undefined
    }
    if (page !== undefined) {
      const hits = []
      for (const hit of Array.isArray(page.items) ? page.items : []) {
        const id = typeof hit?.header?.id === 'string' ? hit.header.id : ''
        if (id === '' || !titleById.has(id)) continue
        // `searchEvents` 每次都会重跑整语料 reconcile（官方实现里与 searchSessions 同价），
        // 逐会话再调 20 次会把一次搜索拖成几分钟；索引路径只取官方已返回的最强匹配。
        const doc = hit.bestMatch
        if (doc === undefined || doc === null) continue
        hits.push({
          sessionId: id,
          title: titleById.get(id) ?? '',
          items: [{
            seq: Number(doc.seq),
            type: doc.type,
            snippet: typeof doc.snippet === 'string' ? doc.snippet : typeof doc.text === 'string' ? doc.text : sessionEventText(doc),
          }],
        })
        if (hits.length >= SESSIONS_SEARCH_INDEX_LIMIT) break
      }
      result.hits = hits
      return result
    }
  }
  if (typeof sessionQuery.filterEvents !== 'function') return result
  let total = 0
  for (const item of targets) {
    if (total >= SESSIONS_SEARCH_TOTAL_LIMIT) break
    let docs
    try {
      const filters = [{ kind: 'text', text: q }]
      docs = await sessionQuery.filterEvents(item.id, filters)
    } catch (_) {
      continue
    }
    const remaining = SESSIONS_SEARCH_TOTAL_LIMIT - total
    const bounded = (Array.isArray(docs) ? docs : []).slice(0, Math.min(SESSIONS_SEARCH_PER_SESSION_LIMIT, remaining))
    if (bounded.length === 0) continue
    result.hits.push({
      sessionId: item.id,
      title: titleById.get(item.id) ?? '',
      items: bounded.map((doc) => ({
        seq: Number(doc.seq),
        type: doc.type,
        snippet: typeof doc.snippet === 'string' ? doc.snippet : typeof doc.text === 'string' ? doc.text : sessionEventText(doc),
      })),
    })
    total += bounded.length
  }
  return result
}

/** 会话是否存在（live 或 persistence）；缺失返回 false。 */
async function sessionExists(ctx, id) {
  const sessions = ctx.get('sessions')
  if (sessions?.get?.(id) !== undefined) return true
  const sessionQuery = ctx.get('sessionQuery')
  try {
    const record = (await sessionQuery.listSessions()).find((entry) => entry.header?.id === id)
    return record !== undefined
  } catch (_) {
    return false
  }
}

/** 会话当前是否 live（运行中，删除必须拒绝）。 */
function sessionIsLive(ctx, id) {
  return ctx.get('sessions')?.get?.(id) !== undefined
}

// 一份会话表快照；标题和目录只读选中项，限制同时解码的日志数量。
async function resolveSessionsForDelete(ctx, ids, progress) {
  const sessionQuery = ctx.get('sessionQuery')
  if (typeof sessionQuery?.listSessions !== 'function') return []
  const records = await sessionQuery.listSessions()
  const recordsById = new Map(records.map((record) => [record?.header?.id, record]))
  const sessionPersistence = ctx.get('sessionPersistence')
  const archived = new Set(ctx.get('workspaceRegistry')?.archivedSessionIds ?? [])
  const targets = []
  for (const id of ids) {
    const record = recordsById.get(id)
    const header = record?.header
    const location = header && sessionPersistence?.locate?.(header)
    if (typeof location?.path !== 'string' || !isAbsolute(location.path)) return []
    const dir = dirname(resolve(location.path))
    if (dir === dirname(dir)) return []
    const state = sessionOperationState({ id, record, archived, isLive: sessionIsLive(ctx, id) })
    targets.push({ id, cwd: header.cwd ?? null, archived: state.archived, live: state.live, dir })
  }
  for (let i = 0; i < targets.length; i += 16) {
    const chunk = targets.slice(i, i + 16)
    let titles
    try { titles = await sessionQuery.readTitleSnapshots?.(chunk.map(item => item.id)) } catch (_) {}
    await Promise.all(chunk.map(async (item, j) => {
      item.title = titles?.[j]?.value?.title?.title ?? ''
      item.bytes = await sessionDirectoryBytes(ctx, recordsById.get(item.id)?.header)
      if (progress) progress.done++
    }))
  }
  return targets
}

// 向既有 Vary 值追加 token；已有（大小写不敏感）则原样返回。
function appendVaryToken(existing, token) {
  const current = existing === null || existing === undefined ? '' : String(existing)
  if (current.toLowerCase().includes(token.toLowerCase())) return current
  return current === '' ? token : `${current}, ${token}`
}

// zlib 异步压缩完整 body（不阻塞事件循环）。
function compressBodyAsync(body, encoding) {
  return new Promise((resolvePromise, rejectPromise) => {
    const settle = (error, result) => (error ? rejectPromise(error) : resolvePromise(result))
    if (encoding === 'br') {
      brotliCompress(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: MOBILE_BROTLI_QUALITY } }, settle)
    } else {
      gzip(body, { level: MOBILE_GZIP_LEVEL }, settle)
    }
  })
}

// 超限块保留给原生 write/end；不要先复制整段字符串再检查体积。
function bufferPendingChunk(pending, chunk, encoding) {
  if (chunk == null) return true
  const size = Buffer.byteLength(chunk, encoding)
  if (pending.bytes + size > MOBILE_COMPRESS_MAX_BYTES) return false
  if (size > 0) {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, encoding) : Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    pending.chunks.push(bytes)
    pending.bytes += bytes.length
  }
  return true
}

// 解析 Node write/end 的可选参数序列（encoding 字符串 / callback）。
function parseStreamRestArgs(rest) {
  const parsed = { callbacks: [] }
  for (const item of rest) {
    if (typeof item === 'string') parsed.encoding = item
    else if (typeof item === 'function') parsed.callbacks.push(item)
  }
  return parsed
}

// 以暂存的原始实参回放 writeHead（透传路径：头集合与调用方所写完全一致）。
function replayStoredWriteHead(res, originalWriteHead, storedArgs) {
  if (storedArgs.length === 0) return originalWriteHead.call(res, 200)
  return originalWriteHead.apply(res, storedArgs)
}

// 回放 writeHead，但把头集合替换为压缩路径的最终头对象。
function replayStoredWriteHeadWithHeaders(res, originalWriteHead, storedArgs, headers) {
  const args = storedArgs.slice()
  if (typeof args[1] === 'string') args[2] = headers
  else args[1] = headers
  return originalWriteHead.apply(res, args)
}

// 安装大 JSON 响应透明压缩补丁。进程内单例：重复安装返回既有 disposer。
function installMobileResponseCompression() {
  const proto = NodeServerResponse.prototype
  // 已装补丁的守卫放在 ensure 层；此处仍做二次防御，避免测试直调时叠加。
  if (proto.writeHead?.name === 'mobileCompressWriteHead') return () => {}
  const originalWriteHead = proto.writeHead
  const originalWrite = proto.write
  const originalEnd = proto.end

  /** @type {WeakMap<import('node:http').ServerResponse, object>} 每响应延迟状态，仅 JSON 响应收尾前存在。 */
  const pendingByResponse = new WeakMap()

  function mobileCompressWriteHead(...args) {
    try {
      const headerArg = typeof args[1] === 'string' ? args[2] : args[1]
      // 只有「显式携带头对象」的 writeHead 才考虑延迟：Node 的隐式头路径
      // (_implicitHeader → writeHead(statusCode)) 也走这里，若延迟会让原始
      // end 在未发头的 socket 上直写 body，破坏线上的帧结构。
      // setHeader 风格的响应因此保持透传（fail-open）。
      if (headerArg === null || typeof headerArg !== 'object' || Array.isArray(headerArg)) {
        return originalWriteHead.apply(this, args)
      }
      // 判定用头集合 = 当前已 setHeader 的 + 本次 writeHead 实参里的（后者覆盖前者），
      // 让「setHeader 后再 writeHead(200, {…})」这类写法也能被识别。
      const headers = Object.create(null)
      for (const [key, value] of Object.entries(headerArg)) headers[key.toLowerCase()] = value
      const merged = { ...this.getHeaders(), ...headers }
      const encoding = pickCompressionEncoding(this.req?.headers?.['accept-encoding'])
      if (
        encoding === null ||
        merged['content-encoding'] !== undefined ||
        merged['transfer-encoding'] !== undefined ||
        !isCompressibleJsonType(merged['content-type'])
      ) return originalWriteHead.apply(this, args)
      // 延迟收尾：先不发头、不落盘，等 end 时按实际体积决定压缩还是原样回放。
      pendingByResponse.set(this, { writeHeadArgs: args.slice(), headers, chunks: [], bytes: 0, encoding })
      return this
    } catch (_) {
      // 判定阶段的任何意外都退回透传，不影响宿主原有响应行为。
      return originalWriteHead.apply(this, args)
    }
  }

  function flushPending(res, pending) {
    pendingByResponse.delete(res)
    replayStoredWriteHead(res, originalWriteHead, pending.writeHeadArgs)
    for (const bytes of pending.chunks) originalWrite.call(res, bytes)
  }

  function mobileCompressWrite(chunk, ...rest) {
    const pending = pendingByResponse.get(this)
    if (pending === undefined) return originalWrite.call(this, chunk, ...rest)
    const { encoding, callbacks } = parseStreamRestArgs(rest)
    if (!bufferPendingChunk(pending, chunk, encoding)) {
      flushPending(this, pending)
      return originalWrite.call(this, chunk, ...rest)
    }
    // 缓冲期的 write 回调立即以成功触发：这些 JSON 路由无人依赖背压/drain 时序，
    // 与其让调用方挂在一个永不触发的回调上，不如语义上视作「已接收」。
    for (const callback of callbacks) {
      try { callback(null) } catch (_) {}
    }
    return true
  }

  function mobileCompressEnd(chunk, ...rest) {
    const pending = pendingByResponse.get(this)
    if (pending === undefined) {
      return chunk === undefined
        ? originalEnd.apply(this, rest)
        : originalEnd.call(this, chunk, ...rest)
    }
    if (typeof chunk === 'function') { rest = [chunk]; chunk = undefined }
    const { encoding, callbacks: [endCallback] } = parseStreamRestArgs(rest)
    if (!bufferPendingChunk(pending, chunk, encoding)) {
      flushPending(this, pending)
      return originalEnd.call(this, chunk, ...rest)
    }
    pendingByResponse.delete(this)
    const body = pending.chunks.length === 1 ? pending.chunks[0] : Buffer.concat(pending.chunks, pending.bytes)
    pending.chunks.length = 0

    // 透传收尾：原始 writeHead 实参 + 原始 body，字节级等价于未打补丁的行为。
    const finishPassthrough = () => {
      replayStoredWriteHead(this, originalWriteHead, pending.writeHeadArgs)
      if (body.length === 0) return originalEnd.call(this, endCallback)
      return originalEnd.call(this, body, endCallback)
    }

    if (body.length < MOBILE_COMPRESS_MIN_BYTES) return finishPassthrough()

    // 最终头集合 = 已 setHeader 的 + 暂存 writeHead 实参里的（后者覆盖前者，符合
    // Node writeHead 语义）。注意补丁延迟了原始 writeHead，getHeaders() 里不会有
    // 实参头的身影，必须显式并进来；writeHead 之后又 setHeader 的路径同样兼容。
    const finalHeaders = { ...this.getHeaders(), ...pending.headers }
    if (finalHeaders['content-encoding'] !== undefined || finalHeaders['transfer-encoding'] !== undefined ||
        !isCompressibleJsonType(finalHeaders['content-type'])) return finishPassthrough()

    finalHeaders['content-encoding'] = pending.encoding
    delete finalHeaders['content-length']
    finalHeaders.vary = appendVaryToken(finalHeaders.vary, 'Accept-Encoding')

    compressBodyAsync(body, pending.encoding).catch(() => null).then((compressed) => {
      if (this.destroyed || this.headersSent || this.writableEnded) throw new Error('response no longer writable')
      if (compressed === null) return finishPassthrough()
      finalHeaders['content-length'] = compressed.length
      replayStoredWriteHeadWithHeaders(this, originalWriteHead, pending.writeHeadArgs, finalHeaders)
      originalEnd.call(this, compressed, endCallback)
    }).catch(error => {
      try { if (!this.destroyed && !this.writableEnded) this.destroy() } catch (_) {}
      try { endCallback?.(error) } catch (_) {}
    })
    return this
  }

  proto.writeHead = mobileCompressWriteHead
  proto.write = mobileCompressWrite
  proto.end = mobileCompressEnd
  return () => {
    if (proto.writeHead === mobileCompressWriteHead) proto.writeHead = originalWriteHead
    if (proto.write === mobileCompressWrite) proto.write = originalWrite
    if (proto.end === mobileCompressEnd) proto.end = originalEnd
  }
}

let activeMobileCompressionDispose = null

// 单例入口：确保补丁处于安装状态，返回独立托管 disposer——任一包装释放都会真正还原补丁
// 并清掉单例标记，后续再 ensure 会重新安装（绝不出现「标记还在、补丁已摘」的假活状态）。
function ensureMobileResponseCompression() {
  if (activeMobileCompressionDispose === null) activeMobileCompressionDispose = installMobileResponseCompression()
  const inner = activeMobileCompressionDispose
  let released = false
  return () => {
    if (released || activeMobileCompressionDispose === null) return
    released = true
    activeMobileCompressionDispose = null
    inner()
  }
}


// quota-credential-set / quota-credential-unset 共用处理器：两个端点只差「写/清」一步，
// provider 白名单、kind 解析与 hint 校验全同——单一实现防止双份拷贝漂移。
async function quotaCredentialEndpoint(ctx, refreshQuotaConfig, throttle, payload, rpcEndpoint) {
  try {
    const providerName = typeof payload?.provider === 'string' ? payload.provider : ''
    const profileForProvider = readQuotaProfiles(ctx.get('settings'), ctx.get('llm')).find((candidate) => candidate.name === providerName)
    if (profileForProvider === undefined) return { ok: false, error: 'unknown-provider' }
    const config = await refreshQuotaConfig()
    const { kind } = resolveQuotaKind(config, profileForProvider)
    if (kind === undefined) return { ok: false, error: 'not-adapted' }
    const name = typeof payload?.name === 'string' ? payload.name : ''
    if (!quotaCredentialHintNames(kind, profileForProvider).includes(name)) return { ok: false, error: 'unknown-hint' }
    const credentials = ctx.get('credentials')
    if (credentials === undefined) return { ok: false, error: 'credentials-unavailable' }
    if (rpcEndpoint === 'quota-credential-set') {
      if (typeof credentials.set !== 'function') return { ok: false, error: 'credentials-unavailable' }
      // 去掉粘贴带入的首尾空白；空值与超长值在宿主侧拦下（凭据库本身也拒绝空串）。
      const value = typeof payload?.value === 'string' ? payload.value.trim() : ''
      if (value === '' || value.length > 4096 || /[\r\n\0]/.test(value)) return { ok: false, error: 'invalid-value' }
      try {
        await credentials.set(name, value)
      } catch (error) {
        // 可写性由宿主凭据服务裁决后回传：0.2.1-alpha.3 起托管存储优先、env 层不再只读，
        // 旧版「进程环境层遮蔽 ⇒ describe().writable=false 且 set 必拒」的成因已不适用；
        // 这里不预判成因，宿主报什么错就透传什么（seam 契约的显式报错）。
        return { ok: false, error: 'credential-write-failed', detail: sanitizeQuotaErrorDetail(error?.message) }
      }
      // 新凭据落库即清掉该 provider 的退避/冷却闸门：旧失败是旧凭据造成的，
      // 客户端紧随其后的 quota-refresh 应立刻发上游，而不是干等退避走完。
      throttle.resetGates(providerName)
      return { ok: true }
    }
    if (typeof credentials.unset !== 'function') return { ok: false, error: 'credentials-unavailable' }
    try {
      await credentials.unset(name)
    } catch (error) {
      return { ok: false, error: 'credential-write-failed', detail: sanitizeQuotaErrorDetail(error?.message) }
    }
    throttle.resetGates(providerName)
    return { ok: true }
  } catch (error) {
    return rpcTechnicalFailure(error)
  }
}

const SERVICE_RPC_CHANNEL = '/dsh-service'

// 0.1.1-rc.2 has a Host fence but no authenticated browser session.
const localPeers = new BlockList()
localPeers.addSubnet('127.0.0.0', 8)
localPeers.addAddress('::1', 'ipv6')
function legacyLocalRequest(req) {
  const address = req.socket?.remoteAddress
  return typeof address === 'string' && localPeers.check(address, address.includes(':') ? 'ipv6' : 'ipv4')
    && /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?$/i.test(req.headers?.host ?? '')
    && ['forwarded', 'x-forwarded-for', 'x-real-ip'].every(key => req.headers[key] === undefined)
}

function serviceAccess(connection) {
  const oldAuth = typeof connection.requestRejection === 'function'
  const admits = typeof connection.admit === 'function'
  const legacy = !oldAuth && !admits && typeof connection.createPeer !== 'function'
  // OperatorPeer predates principal. Never infer a legacy host from a missing request peer.
  const needsOwner = typeof connection.createPeer === 'function' || (!oldAuth && admits)
  const allowed = peer => peer?.principal?.kind === 'owner'
    || (!needsOwner && peer?.principal === undefined)
  return {
    mount(ctx, server, dispatch) {
      const handler = (endpoint, payload, signal, peer) => allowed(peer)
        ? dispatch(endpoint, payload, signal) : rpcFailure(new Error('owner-required'))
      if (!legacy) return connection.rpc.handle(SERVICE_RPC_CHANNEL, handler)
      // Only this release requires options and reads owner.webServer directly.
      // Scope the adapter to this registration, never mutate Connection's prototype.
      const owner = {
        effect: (...args) => ctx.effect(...args),
        webServer: { register(route) {
          if (route.path !== SERVICE_RPC_CHANNEL) throw new Error('unexpected legacy RPC route')
          return server.register({ ...route, handler(req, res, ...args) {
            if (legacyLocalRequest(req)) return route.handler(req, res, ...args)
            res.writeHead(403)
            res.end()
          } })
        } },
      }
      return connection.register(owner, SERVICE_RPC_CHANNEL, handler, { authority: 'loopback' })
    },
    downloadRejection(req, peer) {
      if (legacy) return legacyLocalRequest(req) ? undefined : 403
      if (!oldAuth) return allowed(peer) ? undefined : 403 // WebServer auth: required
      try {
        if (!admits) return connection.requestRejection(req) === undefined ? undefined : 403
        const result = connection.admit(req)
        if (result?.peer && !('rejection' in result) && allowed(result.peer)) return undefined
        return result?.rejection === 401 ? 401 : 403
      } catch { return 403 }
    },
  }
}

function apply(ctx, featureConfig) {
  const dshHome = resolveDshHome()
  const healthRuntime = createHealthRuntime(dshHome)
  const sampleSystem = createSystemSampler()
  ctx.effect(() => () => healthRuntime.dispose(), 'dsh-service health runtime metrics')
  let featureSettings = DEFAULT_FEATURE_SETTINGS
  const featureSettingsListeners = new Set()
  const publishFeatureSettings = () => {
    for (const listener of featureSettingsListeners) listener(featureSettings)
  }
  // 特性开关的宿主侧持久化接缝（跨版本能力探测，不做版本号分流）。两个来源按优先级叠放，
  // 谁先/后到位都不互相覆盖：
  //   • 0.1.5~0.1.6：`settings.register(ns, schema, {base})` → scope.get/watch（settings.yaml）。
  //   • 0.1.7-alpha.1：`settings` 服务仍在但 register/get 已移除，配置改由当前 Profile 的
  //     插件 Config 托管（`plugin.Config` + volatile 字段 + `loader/volatile-update`）。
  // 注意 0.1.6 的 cordis 同样支持 `plugin.Config`，所以新老两条路可能同时存在；旧 register
  // 才是该版本的权威来源，故它一旦注册成功就压过 Config 值（Config 只作新版兜底）。
  // 两方都不在时（测试替身/精简环境）保持内存默认值，绝不抛非受控异常。
  let legacyFeatureValue
  let configFeatureValue
  let fallbackGeneration = 0
  const refreshFeatureSettings = () => {
    const wasEnabled = featureSettings.mainModelFallback !== false
    const next = legacyFeatureValue ?? configFeatureValue
    featureSettings = next === undefined ? DEFAULT_FEATURE_SETTINGS : Object.assign({}, DEFAULT_FEATURE_SETTINGS, next)
    if (wasEnabled !== (featureSettings.mainModelFallback !== false)) fallbackGeneration++
    publishFeatureSettings()
  }
  const readFeatureConfig = (config) => {
    if (config === null || typeof config !== 'object') return undefined
    const read = (key) => {
      const field = config[key]
      // 0.1.7 的 volatile 字段是引用对象（get()）；0.1.6 的同一 schema 被解释成普通值。
      return field !== null && typeof field === 'object' && typeof field.get === 'function' ? field.get() : field
    }
    const next = {}
    let present = false
    for (const key of Object.keys(DEFAULT_FEATURE_SETTINGS)) {
      const value = read(key)
      if (typeof value === 'boolean') {
        next[key] = value
        present = true
      }
    }
    return present ? next : undefined
  }
  // 旧协议（settings.register）的解析结果归一：正常情况就是普通布尔值，但若某代 schemastery
  // 把字段解析成 volatile 引用（`.get()`），这里同样解引用——否则 `featureEnabled` 会因为
  // 「引用对象 !== false」而把关闭的开关当成打开（真机曾以 /healthz 仍 200 的形式暴露）。
  const readFeatureSection = (section) => readFeatureConfig(section)
  ctx.inject(['settings'], (settingsCtx) => {
    try {
      const settings = settingsCtx.settings
      // 新版 Host 的 SettingsForms 没有 register：配置由 plugin.Config 承载，跳过。
      if (typeof settings?.register !== 'function') return
      // 旧协议必须用**普通字段** schema：volatile 字段过线即 `{}`，会被官方客户端判为无效
      // 表单而卡在 loading（见 FeatureSettingsSectionSchema 的注释）。
      const scope = settings.register(SETTINGS_NAMESPACE, FeatureSettingsSectionSchema, { base: DEFAULT_FEATURE_SETTINGS })
      legacyFeatureValue = readFeatureSection(scope.get())
      refreshFeatureSettings()
      if (typeof scope.watch === 'function') settingsCtx.effect(() => scope.watch((value) => {
        legacyFeatureValue = readFeatureSection(value) ?? readFeatureSection(scope.get())
        refreshFeatureSettings()
      }), 'dsh-service feature settings watch')
    } catch (error) {
      ctx.logger?.warn?.(`dsh-service: feature settings unavailable: ${error?.message || error}`)
    }
  })
  const featureEnabled = (key) => featureSettings?.[key] !== false
  // 新版宿主的热更新入口：volatile Config 字段就地在引用上更新，事件只给路径；
  // 恒从 config 读取当前值（与内存缓存无关），保证开关即时生效、无需重启。
  const adoptFeatureConfig = (config) => {
    const next = readFeatureConfig(config)
    if (next === undefined) return
    configFeatureValue = next
    refreshFeatureSettings()
  }
  // 新版宿主把插件 Config 作为 apply 的第二实参传入（cordis runtime.callback(ctx, config)）；
  // 老宿主不传或传 undefined，此时只走 register 路径。
  if (featureConfig !== undefined && featureConfig !== null) {
    adoptFeatureConfig(featureConfig)
    ctx.on('loader/volatile-update', () => adoptFeatureConfig(featureConfig))
  }
  // 进程运行环境在生命周期内不变：挂载时探测一次，version RPC 与升级分支共用。
  const runtimeEnv = detectRuntimeEnv()
  const permissionPlans = new Map()
  const downloadTokens = new Map()
  let backupOperation = Promise.resolve()
  let backupQueueSize = 0
  let maintenanceWrites = 0
  let upgradeInFlight = null
  const maintenanceBusy = () => backupQueueSize > 0 || maintenanceWrites > 0
  const restartBlocked = () => maintenanceBusy() || upgradeInFlight !== null
  const withBackupLock = (operation) => {
    backupQueueSize++
    // 启动回滚必须先完成；恢复失败时禁止从不一致的目录生成备份。
    const current = backupOperation.then(backupIntegrity.ensureRecovered).then(operation).finally(() => { backupQueueSize-- })
    backupOperation = current.catch(() => {})
    return current
  }
  // 备份创建进度快照（v0.45）：单飞（withBackupLock 串行）所以单对象足够；一律整体替换字段。
  const backupProgress = { active: false }
  const setBackupProgress = (value) => {
    for (const key of Object.keys(backupProgress)) delete backupProgress[key]
    Object.assign(backupProgress, { active: true, ...value })
  }
  const clearBackupProgress = () => {
    for (const key of Object.keys(backupProgress)) delete backupProgress[key]
    backupProgress.active = false
  }
  const backupIntegrity = createBackupIntegrity({
    dshHome,
    resolveBackup: (id) => backupItemForId(dshHome, id),
    getActiveWork: () => ({ hasActive: maintenanceWrites > 0 || upgradeInFlight !== null || collectActiveWork(ctx).hasActive }),
    isEnabled: () => featureEnabled('backupMaintenance'),
    runtimeEnv,
    previousInstanceId: instanceId,
    scheduleRestart: () => scheduleRestart(ctx, runtimeEnv, restartBlocked),
    resumeCommittedCleanup: true,
    // 目标平台与目标 profile 清单都由宿主侧事实提供：恢复发生在哪台机器上，
    // 就以哪台机器的进程平台与 profiles 目录为准，浏览器不参与判定。
    platform: readBackupPlatform(),
    // 工厂只要名字清单（映射校验用）；端点另取带 hasManifest/hasPatch 的完整形态。
    listProfiles: async () => (await listLocalProfiles(dshHome)).map((profile) => profile.name),
    dshVersion,
    inspectStorages: () => inspectStoragesMeta(dshHome),
  })
  // 空间清理：只读扫描 → 两段式计划/提交；pnpm store prune 经 runCommandResult 白名单通道。
  // 目标全部由宿主按固定规则重新解析，浏览器只回传条目 id（规格：docs/planning/space-cleanup.md）。
  const scanCoordinator = createScanCoordinator({ timer: ctx.get('std:timer') ?? ctx.get('timer') })
  const spaceCleanup = createSpaceCleanup({
    ctx,
    dshHome,
    loadedPluginDir,
    activeRestoreStaging: () => backupIntegrity.activeStagingDirs(),
    collectActiveWork,
    runCommandResult,
    pluginPackage: PLUGIN_PACKAGE,
  })
  // 会话管理（v0.35）：删除两段式计划（planId → {id, path, bytes}），TTL 过期自动驱逐。
  const sessionDeletePlans = new Map()
  // 会话体积懒加载缓存（v0.36）：宿主进程不重启就一直在——浏览器刷新/面板重开直接命中，
  // 不用重新 readdir+stat（归档冷会话体积不变；live 会话靠 TTL 兜底、删除时主动失效）。
  const sessionBytesCache = new Map()
  // 会话标题缓存（v1.1.3）：revision 键控 + 磁盘持久化，宿主启动即异步预加载，
  // 首个 sessions-list 前等待填充完成（失败静默回落全量拉取）。
  const sessionTitleCache = new Map()
  const sessionTitlesReady = loadSessionTitles(dshHome).then((entries) => {
    for (const [id, entry] of entries) sessionTitleCache.set(id, entry)
  }).catch(() => {})
  // 会话详情快照缓存（v0.36）：单槽位只留最近打开的会话，翻页零重复 readSession。
  const sessionViewCache = { id: null, snapshot: null, at: 0, live: false }
  // 首次真正读取用量时才加载持久索引，插件启动/概览不触发磁盘读取。
  let usageIndexPromise
  const getUsageIndex = () => {
    usageIndexPromise ??= loadUsageIndex(dshHome)
    return usageIndexPromise
  }
  const gitActivityCache = new Map()
  const gitActivityInflight = new Map()
  let usageRefreshPromise
  let updateCache
  let updatePromise
  const updateNetworkTracker = createUpdateNetworkTracker()
  const decorateUpdateResult = (result, minimum) => {
    const updateNetwork = updateNetworkTracker.view(Date.now(), minimum)
    if (result.ok === true) return Object.assign({}, result, { value: Object.assign({}, result.value, { updateNetwork }) })
    return Object.assign({}, result, { updateNetwork })
  }
  // release 正文缓存：键 `kind@版本`——同一 kind 的「当前版本」与「可用新版本」各占一槽，
  // 版本一变即自然失效，不必手工清理。
  const releaseNotesCache = new Map()
  const releaseHistoryCache = new Map()
  const quotaThrottle = createQuotaThrottle()
  const quotaQueryFailures = createQuotaQueryFailureTracker()
  const detachQuotaObserver = observeQuotaThrottle(quotaThrottle, quotaQueryFailures)
  const usageSync = createUsageSyncFailureMonitor()
  const incompatiblePlugins = createIncompatiblePluginMonitor({ ctx })
  ctx.effect(() => () => {
    detachQuotaObserver()
    quotaQueryFailures.dispose()
    usageSync.dispose()
    incompatiblePlugins.dispose()
  }, 'dsh-service overview alert monitors')
  // 模型配置工作台（v1.10）：侧车仓库持有写前快照/绑定/验证摘要/人工恢复态。
  // 写串行化在仓库内部；目录随 DSH 升级才变，进程内缓存一次。
  const modelProfileDir = ctx.get('profileContext')?.dir ?? process.env.DSH_PROFILE_DIR
  const workbenchStore = createWorkbenchStore(typeof modelProfileDir === 'string' && modelProfileDir !== '' ? modelProfileDir : join(dshHome, 'dsh-service-model-config', 'legacy'))
  const providerAvailability = createProviderAvailability(workbenchStore)
  const notifyProviderAvailability = () => ctx.emit('llm/adapters-updated')
  ctx.inject(['llm'], (scope) => {
    const llm = scope.get('llm') ?? ctx.get('llm')
    if (!llm) return
    const dispose = installProviderAvailability(llm, providerAvailability, notifyProviderAvailability)
    scope.effect(() => dispose)
  })
  // 技能管理（v0.22）：侧车索引缓存 + 批量补全状态。批量随 Fiber 销毁中止。
  // 可重赋值的 let 一律以 { current } 箱体跨模块传递：端点工厂解构是值快照，
  // let 重赋值不会穿过解构边界；箱体靠对象身份保持活绑定。
  const skillsIndexRef = { current: loadSkillsIndex(dshHome) }
  // 技能文件解析缓存：键=绝对路径，值=stat 指纹（size+mtimeMs）+ 评估结果。
  // 列表/定位类接口每次都重跑目录发现与 stat，只跳过未变文件的读盘与解析。
  const skillFileCache = new Map()
  const skillFailureMonitor = createSkillFailureMonitor({ scan: () => scanSkillEntries(ctx, dshHome, skillFileCache) })
  const skillsBatchRef = { current: null }
  // 单条补全的运行日志环形缓冲：客户端在「生成中」期间轮询展示。
  // 条目是结构化 {at, code, params}，本地化文案由客户端词典渲染。
  const describeJobs = new Map()
  const makeDescribeJobLogger = (jobKey) => {
    if (!describeJobs.has(jobKey) && describeJobs.size >= 20) describeJobs.delete(describeJobs.keys().next().value)
    const job = { logs: [] }
    job.push = (code, params = {}) => {
      job.logs.push({ at: Date.now(), code, params })
      if (job.logs.length > 60) job.logs.shift()
    }
    describeJobs.set(jobKey, job)
    return job
  }
  // 侧车索引写串行化（quota-config 同款）：所有写从同一内存快照复制、保存成功后替换快照，
  // 避免单条注释保存与批量循环的读改写交错互相覆盖（丢注释或把磁盘回退到旧快照）。
  let skillsIndexWrites = Promise.resolve()
  const serializeSkillsIndexWrite = (work) => {
    const result = skillsIndexWrites.then(async () => {
      const current = { ...(await skillsIndexRef.current) }
      const outcome = await work(current)
      if (outcome?.save === false) return outcome?.value
      await saveSkillsIndex(dshHome, current)
      skillsIndexRef.current = Promise.resolve(current)
      return outcome?.value
    })
    skillsIndexWrites = result.then(() => undefined, () => undefined)
    return result
  }
  // 在途 LLM 调用注册表：批量取消与 Fiber 销毁都从这里立即 abort（规格承诺的 AbortController 取消）。
  const skillsActiveControllers = new Set()
  const registerSkillCall = () => {
    const call = new AbortController()
    skillsActiveControllers.add(call)
    return {
      signal: call.signal,
      abort: (reason) => call.abort(reason),
      done: () => skillsActiveControllers.delete(call),
    }
  }
  ctx.effect(() => () => {
    if (skillsBatchRef.current !== null) skillsBatchRef.current.aborted = true
    for (const call of skillsActiveControllers) {
      try { call.abort(new Error('batch-cancelled')) } catch (_) {}
    }
    skillsActiveControllers.clear()
    skillFailureMonitor.dispose()
    skillFileCache.clear()
  }, 'dsh-service skills batch teardown')
  // ── 子代理路由（v0.27）：三态配置 + subagents seam ─────────────────────
  // 内存态即 seam 读取的事实源：保存端点落盘成功后原地替换，派生路径零读盘。
  const subagentRouteRef = { current: createEmptySubagentRoute() }
  const routeInspector = createSubagentRouteInspector()
  const observeModels = (list) => (llm, defaults) => list(llm, defaults, routeInspector)
  const overviewAuth = createOverviewAuthTracker()
  const scheduleMonitor = createScheduleFailureMonitor({ ctx })
  ctx.effect(() => {
    const offModels = ctx.on?.('llm/models-updated', routeInspector.invalidate)
    const offAdapters = ctx.on?.('llm/adapters-updated', routeInspector.invalidate)
    const offAuth = ctx.on?.('session/event', (session, event) => {
      if (!['request/context', 'model/selection', 'llm/retry', 'turn/end', 'assistant/message'].includes(event?.type)) return
      try { overviewAuth.recordSessionEvent(session, event) } catch (_) {}
    })
    return () => {
      offModels?.()
      offAdapters?.()
      offAuth?.()
      overviewAuth.dispose()
      scheduleMonitor.dispose()
    }
  }, 'dsh-service overview observers')
  const subagentRouteLoadPromise = Promise.resolve().then(async () => {
    subagentRouteRef.current = await loadSubagentRoute(dshHome)
  })
  // 配置写串行化（quota-config 同款）：所有写先等首次加载完成再从同一内存快照复制，
  // 避免与启动加载竞态把磁盘回退成 inherit。
  let subagentRouteWrites = Promise.resolve()
  const serializeSubagentRouteWrite = (work) => {
    const result = subagentRouteWrites.then(async () => {
      await subagentRouteLoadPromise
      const current = { ...subagentRouteRef.current }
      const outcome = await work(current)
      if (outcome?.save === false) return outcome.value
      await saveSubagentRoute(dshHome, current)
      subagentRouteRef.current = current
      return outcome.value
    })
    subagentRouteWrites = result.then(() => undefined, () => undefined)
    return result
  }
  // seam 是否已挂上（宿主 subagents 服务存在时由下面的 inject 置真）：快照端点据此告知客户端。
  const subagentSeamRef = { current: false }
  // 子代理派发记录环（v1.2）：apply 级持有，RPC 端点与 seam 共同读写（seam 写入、端点只读）。
  const dispatchRing = { order: [], byChild: new Map() }
  // Hold authenticated requests until the corresponding cursor changes. No idle timer.
  const waiters = new Set()
  const wake = (key) => {
    for (const waiter of waiters) if (key === undefined || waiter.key === key) waiter.finish()
  }
  const waitForChange = (key, signal) => {
    if (!signal?.addEventListener || signal.aborted || waiters.size >= 128) return Promise.resolve(false)
    return new Promise((resolve) => {
      const finish = () => {
        waiters.delete(waiter)
        signal.removeEventListener('abort', finish)
        resolve(!signal.aborted)
      }
      const waiter = { key, finish }
      waiters.add(waiter)
      signal.addEventListener('abort', finish, { once: true })
    })
  }
  const wakeAll = () => wake()
  featureSettingsListeners.add(wakeAll)
  ctx.effect(() => () => { featureSettingsListeners.delete(wakeAll); wakeAll() })
  const revisions = new Map()
  const initialRevision = randomUUID()
  dispatchRing.revision = (parentId) => revisions.get(parentId) ?? initialRevision
  const dispatchChanged = (parentId) => {
    revisions.delete(parentId)
    revisions.set(parentId, randomUUID())
    if (revisions.size > SUBAGENT_DISPATCH_MAX) revisions.delete(revisions.keys().next().value)
    wake(`dispatch:${parentId}`)
  }
  // 运行期失败短名单（0.2.2-alpha.2 重设计）：seam 写入、派发路径只读、RPC 快照下发展示。
  // 宿主把本步模型固定后无法在运行期换路由，改为让后续派发避开刚失败的 provider/model（TTL 5 分钟）。
  const subagentRouteFailures = new Map()
  // 按宿主能力包装子代理启动入口：新版 startActivation，旧版 start/startContinuable。
  // 未显式指定模型的派生按配置注入 agentOptions，其余原样透传；Fiber 销毁时还原原方法。
  ctx.inject(['subagents'], (scope) => {
    const subagents = scope.subagents
    const hasActivation = typeof subagents?.startActivation === 'function'
    const hasLegacyStarts = typeof subagents?.start === 'function' && typeof subagents?.startContinuable === 'function'
    if (!hasActivation && !hasLegacyStarts) return
    const isRoutable = (provider, model) => {
      if (model !== undefined && !providerAvailability.modelEnabled(provider, model)) return false
      const llm = ctx.get('llm')
      if (llm === undefined || typeof llm.listProviders !== 'function') return false
      try {
        return llm.listProviders().some((entry) => entry?.id === provider)
      } catch (_) {
        return false
      }
    }
    const readParentHeader = (parent) => parent?.session?.requestHeader?.()?.config
    // 0.2.2-alpha.2 起 reasoningEffort 属于 AgentOptions（rc.3 起即有该字段），可直接随
    // provider/model 一并注入派发请求；旧宿主若在装配层剥掉它会回落 agent/request 补标。
    // 用 AsyncLocalStorage 把「本次创建上下文」带进同步派发的 agent/created 监听器（v1.2：
    // 载荷 = 注入路由（有则）+ 父 agent 引用；记录构建与既有 effort 绑定都从这里取）：
    // - effort 绑定：WeakMap<agent, target> 绑定到该 child；新宿主经 AgentOptions 生效，
    //   旧宿主由 agent/request waterfall 在最终 proposal 阶段补入。绑定是一次性的：首个请求
    //   结算后即消费（无论补标成功与否），之后交给请求自身/会话内状态，避免官方模型选择装配层
    //   刻意剥离继承值后我们在后续请求上反复复活旧等级。
    // - 派发记录：childId → {provider, model, reasoningEffort?, source, turn, at} 环形快照，
    //   供客户端对话页「子代理累计行」读取（subagent-dispatches 端点）。
    const pendingDispatchStorage = new AsyncLocalStorage()
    const managedEfforts = new WeakMap()
    const managedRoutes = new WeakMap()
    // 经由本插件 seam 创建的 agent：运行期失败短名单只记录这些派生的请求失败（不污染主会话）。
    const managedAgents = new WeakSet()
    let fallbackUnavailableWarned = false
    const isSubagentManaged = (agent) => agent !== null && typeof agent === 'object' && (managedEfforts.has(agent) || managedRoutes.has(agent))
    // 运行时等级复审缓存：`${provider}\u0000${model}` → Promise<Set<supportedIds> | null>。
    // null 表示无法判定（resolveModelInfo 缺席/失败/中止），按 fail-open 放行保持原行为；
    // 只有「证实不支持」才丢弃。Promise 共享以合并并发派生的重复查询；结果仅在 fiber 存续期内有效。
    const effortSupportCache = new Map()
    const resolveSupportedEfforts = (provider, model, signal) => {
      const llm = ctx.get('llm')
      if (llm === undefined || typeof llm.resolveModelInfo !== 'function') return null
      const key = `${provider}\u0000${model}`
      let cached = effortSupportCache.get(key)
      if (cached === undefined) {
        cached = Promise.resolve()
          .then(() => llm.resolveModelInfo(provider, model, signal))
          .then(
            (info) => new Set((info !== null && typeof info === 'object' ? publicSubagentReasoning(info.reasoning)?.efforts ?? [] : []).map((entry) => entry.id)),
            () => null,
          )
        effortSupportCache.set(key, cached)
      }
      return cached
    }
    // 候选路由的额度态闸（v1.1）：额度查询标记该 provider「不可服务」时跳过（回退生效场景）。
    // 无额度数据/功能关闭一律放行（fail-open）——额度态只是候选过滤器，绝不让派生失败。
    const isQuotaHealthy = (provider) => {
      if (!featureEnabled('quotaLookup')) return undefined
      const view = quotaThrottle.peek(provider)
      if (view === undefined) return undefined
      return quotaProviderUnusable(view) === false
    }
    const applyInjection = async (request) => {
      const explicit = request?.agentOptions?.provider
      if (typeof explicit === 'string' && explicit) providerAvailability.assertEnabled(explicit, request?.agentOptions?.model)
      // 功能关闭：零记录（完全静默，与原生行为一致）——记录是 subagentRoute 功能的一部分。
      if (!featureEnabled('subagentRoute')) return { request, dispatch: undefined }
      const now = Date.now()
      const routeOptions = {
        isRoutable,
        readParentHeader,
        isQuotaHealthy,
        isRecentlyFailed: (provider, model, at) => {
          pruneSubagentRouteFailures(subagentRouteFailures, at)
          return subagentRouteFailures.has(subagentRouteFailureKey(provider, model))
        },
        now,
        note: (message) => ctx.logger?.info?.(`dsh-service: subagent route ${message}`),
      }
      const orderedRoutes = subagentRouteOrderedCandidates(request, subagentRouteRef.current, routeOptions)
      const injected = pickSubagentCandidate(orderedRoutes, routeOptions)
      const injectedIndex = orderedRoutes.findIndex((candidate) => candidate.provider === injected?.provider && candidate.model === injected?.model)
      const eligibleRoutes = injectedIndex < 0 ? [] : orderedRoutes.slice(injectedIndex)
      // 显式路由（本插件不干预的派生，如官方 subagent-model-selection 开启时 LLM 主动选的模型）
      // 也带进派发记录：source='explicit'，显示时不误标「继承」；显式携带的思考等级一并记录，
      // 否则累计行会漏掉 (effort)。
      const explicitProvider = typeof request?.agentOptions?.provider === 'string' && request.agentOptions.provider !== '' ? request.agentOptions.provider : undefined
      const explicitModel = typeof request?.agentOptions?.model === 'string' && request.agentOptions.model !== '' ? request.agentOptions.model : undefined
      const explicitEffort = typeof request?.agentOptions?.reasoningEffort === 'string' && request.agentOptions.reasoningEffort !== '' ? request.agentOptions.reasoningEffort : undefined
      if (injected === undefined) {
        if (explicitProvider !== undefined && explicitModel !== undefined) {
          return { request, dispatch: { parent: request?.parent, source: 'explicit', provider: explicitProvider, model: explicitModel, ...(explicitEffort !== undefined ? { reasoningEffort: explicitEffort } : {}) } }
        }
        return { request, dispatch: { parent: request?.parent } }
      }
      const { reasoningEffort, ...agentPatch } = injected
      if (injected.provider !== undefined && injected.model !== undefined) {
        ctx.logger?.info?.(`dsh-service: subagent route seam applied ${injected.provider}/${injected.model} to a subagent without an explicit route`)
      }
      let effort = typeof reasoningEffort === 'string' && reasoningEffort !== '' ? reasoningEffort : undefined
      // 0.2.2-alpha.2 起宿主在 agent/request 之后硬校验本步 provider/model/reasoningEffort 不可改
      // （见 agent-loop prepareRequest 的 "use agent.model.select() before step preparation"）。
      // 子代理请求的 AgentOptions.reasoningEffort 会直接进入本步 selection，是唯一受支持的
      // 等级注入面；注入前按目标路由复审等级是否仍受支持（与旧 request 侧复审同口径）。
      if (effort !== undefined && injected.provider !== undefined && injected.model !== undefined) {
        const supported = await resolveSupportedEfforts(injected.provider, injected.model)
        if (supported !== null && !supported.has(effort)) {
          ctx.logger?.warn?.(`dsh-service: subagent route reasoning effort "${effort}" is not supported by ${injected.provider}/${injected.model}; dropped`)
          effort = undefined
        }
      }
      const decorated = {
        ...request,
        agentOptions: {
          ...(request?.agentOptions ?? {}),
          ...agentPatch,
          ...(effort !== undefined ? { reasoningEffort: effort } : {}),
        },
      }
      return { request: decorated, dispatch: { parent: request?.parent, provider: injected.provider, model: injected.model, ...(effort !== undefined ? { reasoningEffort: effort } : {}), routeCandidates: eligibleRoutes } }
    }
    // 独立 Agent 预设（v2.0.9）：官方 0.2.1-alpha.3 起 startActivation 的请求面新增
    // request.agentPreset（统一设置子代理角色与工具；省略 = 跟随父代当前预设）。注入门完全
    // 对齐官方 tool-subagent 的 assertProvider：provider.capabilities.agentPreset === true 且
    // !provider.inheritsParentContext（fork 类继承父代上下文的 provider 不支持）。调用方显式
    // 携带的 agentPreset 永远赢。其余一切不明朗情形（服务缺席、清单读不到、预设已删/broken、
    // 能力不明）一律 fail-closed 不注入——给不支持的 provider 注入该字段会被宿主
    // assertCapabilities 拒绝、派生直接失败，「不生效」永远好过「失败」。每次派发现查清单
    // （预设集极小、变更低频），保证预设被删后自动回落跟随父代。仅 startActivation 路径装饰：
    // 旧版 start/startContinuable 的宿主请求类型没有该字段，其 provider 能力面也不含 agentPreset。
    const resolvePresetForSpec = async (spec, request) => {
      const configured = typeof subagentRouteRef.current.preset === 'string' ? subagentRouteRef.current.preset : ''
      if (configured === '') return undefined
      if (typeof request?.agentPreset === 'string' && request.agentPreset !== '') return undefined
      let declared
      try {
        const registry = ctx.get('agentPresets')
        if (registry === undefined || registry === null || typeof registry.list !== 'function') return undefined
        declared = await registry.list()
      } catch (_) {
        return undefined
      }
      const hit = (Array.isArray(declared) ? declared : []).find((entry) => entry !== null && typeof entry === 'object' && entry.id === configured)
      if (hit === undefined || (typeof hit.broken === 'string' && hit.broken !== '')) {
        ctx.logger?.info?.(`dsh-service: subagent preset "${configured}" skipped: not in the host preset list`)
        return undefined
      }
      let provider
      try {
        provider = typeof subagents.getProvider === 'function' ? subagents.getProvider(spec?.provider) : undefined
      } catch (_) {
        provider = undefined
      }
      if (provider === null || typeof provider !== 'object') return undefined
      if (provider.capabilities?.agentPreset !== true || provider.inheritsParentContext === true) {
        ctx.logger?.info?.(`dsh-service: subagent preset "${configured}" skipped: provider "${spec?.provider ?? ''}" does not support independent presets`)
        return undefined
      }
      return configured
    }
    const runWithDispatch = (dispatch, work) => {
      if (dispatch === undefined) return work()
      return pendingDispatchStorage.run(dispatch, work)
    }
    const originalStartActivation = subagents.startActivation
    const originalStart = subagents.start
    const originalStartContinuable = subagents.startContinuable
    if (hasActivation) {
      subagents.startActivation = async (spec) => {
        await providerAvailability.loading
        // rc.2 uses a flat spec; alpha.2–rc.1 carry the request in an envelope.
        // Select the consumed request layer without changing transport provider/name/signal.
        const nested = spec?.request !== null && typeof spec?.request === 'object'
        const request = nested ? spec.request : spec
        const { request: decorated, dispatch } = await applyInjection(request)
        if (dispatch === undefined) return originalStartActivation.call(subagents, spec)
        dispatch.label = spec.label ?? request.label
        const preset = await resolvePresetForSpec(spec, decorated)
        const finalRequest = preset !== undefined ? { ...decorated, agentPreset: preset } : decorated
        if (preset !== undefined) dispatch.preset = preset
        const finalSpec = finalRequest === request ? spec : nested ? { ...spec, request: finalRequest } : finalRequest
        const activation = await runWithDispatch(dispatch, () => originalStartActivation.call(subagents, finalSpec))
        const record = dispatchRing.byChild.get(activation?.childId)
        if (record && typeof activation.name === 'string') record.name = activation.name
        return activation
      }
    } else {
      subagents.start = async (name, request) => {
        await providerAvailability.loading
        const { request: decorated, dispatch } = await applyInjection(request)
        return runWithDispatch(dispatch, () => originalStart.call(subagents, name, decorated))
      }
      subagents.startContinuable = async (spec) => {
        await providerAvailability.loading
        const { request: decorated, dispatch } = await applyInjection(spec.request)
        return runWithDispatch(dispatch, () => originalStartContinuable.call(subagents, { ...spec, request: decorated }))
      }
    }
    // agent/created（0.1.6 起由 announce await ctx.serial 异步串行派发；0.1.5 及之前同步派发在创建栈内）：
    // 记录派发路由 + 绑定等级（仅当确有非空等级）。监听器内部全 try/catch 严格保证绝不抛错，
    // 避免 0.1.6 serial 派发失败时 reject 整个 Agent 创建。
    // agent/request：旧宿主在最终 proposal 阶段补入 reasoningEffort；新宿主（以 agent.model.select
    // 存在为判据）改为只读——等级已经由 applyInjection 写进 AgentOptions，任何 proposal 改动都会被
    // 宿主硬校验 throw。补标前按 proposal 实际 provider/model 复审等级仍受支持（适配器元数据漂移
    // 即丢弃并告警），与 isRoutable 的「实时判定、不让派生失败」契约同 philosophy。
    // 注册在插件根 ctx：任何作用域标记的 agent 事件都会被未打标的根监听器全局收到（dsh-scope filter）。
    const disposeMetrics = typeof ctx.on === 'function' ? ctx.on('session/event', (session, event) => {
      const record = dispatchRing.byChild.get(session.id)
      if (record && event.seq >= (session.inheritedEventCount ?? 0)) {
        // 已完成的子会话可能被再次唤起，不一定重新触发 agent/created。
        const resumed = event.type === 'turn/start' && record.status != null && record.status !== 'running'
        updateSubagentMetrics(record, event)
        if (resumed) dispatchChanged(record.parentId)
      }
    }) : undefined
    const disposeCreated = typeof ctx.on === 'function' ? ctx.on('agent/created', ({ agent }) => {
      const dispatch = pendingDispatchStorage.getStore()
      if (dispatch !== undefined) {
        try {
          const record = buildSubagentDispatchRecord(agent, dispatch.parent, dispatch, {
            readParentHeader,
            readDefaultSelection: () => {
              const service = ctx.get('agentDefaultModel')
              if (service === undefined || typeof service.currentSelection !== 'function') return undefined
              return service.currentSelection()
            },
          })
          if (record !== undefined) {
            if (pushSubagentDispatchRecord(dispatchRing, record)) dispatchChanged(record.parentId)
            ctx.logger?.info?.(`dsh-service: subagent dispatch recorded ${record.childId} ${record.provider}/${record.model} (${record.source})`)
          }
        } catch (error) {
          ctx.logger?.warn?.(`dsh-service: subagent dispatch record failed: ${error?.message ?? String(error)}`)
        }
      } else if (agent?.session?.header?.parentSession && subagentRouteRef.current.mode !== 'inherit') {
        ctx.logger?.warn?.(`dsh-service: subagent "${agent?.id}" created without ALS dispatch context, subagent route skipped`)
      }
      if (dispatch !== undefined && agent !== null && typeof agent === 'object') managedAgents.add(agent)
      const effort = dispatch?.reasoningEffort
      if (typeof effort === 'string' && effort !== '' && agent !== null && typeof agent === 'object') managedEfforts.set(agent, effort)
      if (Array.isArray(dispatch?.routeCandidates) && dispatch.routeCandidates.length > 1 && agent !== null && typeof agent === 'object') {
        managedRoutes.set(agent, { candidates: dispatch.routeCandidates, index: 0 })
      }
    }) : null
    const disposeRequest = typeof ctx.on === 'function' ? ctx.on('agent/request', async (payload, next) => {
      const proposal = await next()
      const agent = payload?.agent
      if (!isSubagentManaged(agent)) return proposal
      // 0.2.2-alpha.2 起 agent/request 只读：宿主在瀑布之后硬校验 provider/model/reasoningEffort
      // 必须与 preStep 固定的 selection 一致，改动即 throw（且 throw 早于模型调用，
      // agent/request-error 不会触发）。agent.model.select 是新宿主判据（rc.3/rc.4 无该服务）；
      // 等级已由 applyInjection 写入 AgentOptions，这里不再修改 proposal。
      if (typeof agent.model?.select === 'function') {
        managedEfforts.delete(agent)
        managedRoutes.delete(agent)
        return proposal
      }
      const effort = managedEfforts.get(agent)
      managedEfforts.delete(agent)
      if (!featureEnabled('subagentRoute')) return proposal
      const routeState = managedRoutes.get(agent)
      if (routeState !== undefined && routeState.index > 0 && proposal !== null && typeof proposal === 'object') {
        const route = routeState.candidates[routeState.index]
        if (route !== undefined) {
          const { reasoningEffort: _failedRouteEffort, ...withoutFailedRouteEffort } = proposal
          return { ...withoutFailedRouteEffort, provider: route.provider, model: route.model, ...(route.reasoningEffort !== undefined ? { reasoningEffort: route.reasoningEffort } : {}) }
        }
      }
      if (proposal === null || typeof proposal !== 'object') return proposal
      if (!(typeof effort === 'string' && effort !== '') || proposal.reasoningEffort !== undefined) return proposal
      const targetProvider = typeof proposal.provider === 'string' ? proposal.provider : ''
      const targetModel = typeof proposal.model === 'string' ? proposal.model : ''
      if (targetProvider === '' || targetModel === '') return proposal
      const supported = await resolveSupportedEfforts(targetProvider, targetModel, payload?.signal)
      if (supported !== null && !supported.has(effort)) {
        ctx.logger?.warn?.(`dsh-service: subagent route reasoning effort "${effort}" is no longer supported by ${targetProvider}/${targetModel}; dropped`)
        return proposal
      }
      return { ...proposal, reasoningEffort: effort }
    }) : null
    const disposeRequestError = typeof ctx.on === 'function' ? listenRequestFailure(ctx, ({ agent, failure, provider, signal }, next, config) => {
      if (!featureEnabled('subagentRoute')) return next()
      const modernHost = config != null || typeof agent?.model?.select === 'function'
      const retryable = signal?.aborted !== true && isRetryableSubagentRouteFailure(failure, signal)
      // 新宿主同一 step 的重试恒用 preStep 固定的 selection（"重试保留同一选择"），没有任何
      // 受支持的换路由扩展点；继续按旧路径轮换只会在下一次 agent/request 触发硬校验。这里降级为
      // 不轮换（保留首个可用路由），原错误上抛给上层。
      if (modernHost) {
        // 失败短名单（0.2.2-alpha.2 重设计）：运行期换不了路由，但把「刚失败的路由」记下来让
        // 后续派发避开（TTL 5 分钟）。只记可重试的模型失败——取消、参数错误、上下文超限换路由
        // 也修不好，记进去只会误伤健康渠道。旧宿主继续用运行期轮换，不写短名单。
        if (retryable && managedAgents.has(agent)) {
          let selection
          try {
            selection = typeof agent.model?.current === 'function' ? agent.model.current() : undefined
          } catch (_) {
            selection = undefined
          }
          const failedRouteState = managedRoutes.get(agent)
          const failedProvider = typeof provider === 'string' && provider !== '' ? provider : selection?.provider
          const failedModel = config?.model ?? selection?.model ?? failedRouteState?.candidates?.[failedRouteState.index]?.model
          noteSubagentRouteFailure(subagentRouteFailures, failedProvider, failedModel, failure)
        }
        if (managedRoutes.has(agent) && !fallbackUnavailableWarned) {
          fallbackUnavailableWarned = true
          ctx.logger?.warn?.('dsh-service: subagent route runtime fallback is unavailable on DSH >= 0.2.2-alpha.2; the failed route is recorded and skipped for 5 minutes on the next dispatch')
        }
        managedRoutes.delete(agent)
        return next()
      }
      const routeState = agent !== null && typeof agent === 'object' ? managedRoutes.get(agent) : undefined
      if (!retryable || routeState === undefined) return next()
      if (routeState.index + 1 >= routeState.candidates.length) {
        ctx.logger?.info?.(`dsh-service: subagent route exhausted after ${failure?.code ?? failure?.status ?? 'model error'} at ${provider ?? 'unknown provider'}`)
        return next()
      }
      const failed = routeState.candidates[routeState.index]
      routeState.index += 1
      const selected = routeState.candidates[routeState.index]
      ctx.logger?.info?.(`dsh-service: subagent route fallback (${failure?.code ?? failure?.status ?? 'model error'}) ${failed.provider}/${failed.model} -> ${selected.provider}/${selected.model}`)
      return { kind: 'retry' }
    }) : null
    subagentSeamRef.current = true
    scope.effect(() => () => {
      if (hasActivation) subagents.startActivation = originalStartActivation
      else {
        subagents.start = originalStart
        subagents.startContinuable = originalStartContinuable
      }
      if (typeof disposeCreated === 'function') disposeCreated()
      if (typeof disposeMetrics === 'function') disposeMetrics()
      if (typeof disposeRequest === 'function') disposeRequest()
      if (typeof disposeRequestError === 'function') disposeRequestError()
      effortSupportCache.clear()
      subagentRouteFailures.clear()
      subagentSeamRef.current = false
    }, 'dsh-service subagent route seam teardown')
  })
  let quotaConfig = createEmptyQuotaConfig()
  let quotaConfigLoaded = false
  let quotaConfigLastCheckedAt = 0
  let quotaConfigMtimeMs = 0
  const quotaConfigPath = join(dshHome, QUOTA_CONFIG_FILE)
  // 最近一次请求上带的客户端时区偏移：无时区形态的重置卡到期串（纯日期 / datetime-local）
  // 必须按「用户墙上时间」解释，宿主容器时区（多为 UTC）不是用户的时区。额度/健康等读路径
  // 都带这个字段，记录最后一次即可；拿不到时宁可不判定（见 resetCardExpiryMs），也不按错时区删卡。
  let quotaClientOffset
  let quotaClientTimeZone
  const rememberQuotaClientOffset = (payload) => {
    if (payload?.timeZone !== undefined || payload?.timezoneOffsetMinutes !== undefined) {
      quotaClientOffset = quotaTimezoneOffset(payload?.timezoneOffsetMinutes)
      // 显式非法时区留给判定器拒绝；旧客户端只带偏移时不得沿用另一客户端的时区。
      quotaClientTimeZone = payload?.timeZone
    }
    return quotaClientOffset
  }
  // 过期重置卡自动移除：剔除内存快照里的过期条目，有变更才落盘（避免每次读都写文件）。
  // 读失败不影响本次结果——内存已剔除，下次读再试。TTL 快路径、TTL 到期后 mtime 未变、
  // 重新加载三条路都要过这关：mtime 未变就永远不会重新加载，缺了这一路，「停在概览页
  // 只靠 health 轮询」时运行期到点的卡在内存里清不掉。
  const pruneExpiredQuotaResetCards = async () => {
    const offset = quotaClientOffset
    // 先固化无时区 datetime 卡（一次迁移，之后任何时区都读得一致），再按偏移剔除过期卡。
    const canonicalized = normalizeResetCardInstants(quotaConfig, offset, quotaClientTimeZone)
    const pruned = pruneExpiredResetCards(quotaConfig, Date.now(), offset, quotaClientTimeZone)
    if (!canonicalized && !pruned) return
    try {
      await saveQuotaConfig(dshHome, quotaConfig)
      quotaConfigMtimeMs = (await stat(quotaConfigPath)).mtimeMs
    } catch (_) { quotaConfigLoaded = false }
  }
  // 读路径也可能迁移或清理重置卡。与显式写入共用队列，锁内刷新不重复入队。
  let quotaConfigWrites = Promise.resolve()
  const withQuotaConfigLock = work => {
    const result = quotaConfigWrites.then(work)
    quotaConfigWrites = result.then(() => undefined, () => undefined)
    return result
  }
  const refreshQuotaConfigCache = () => withQuotaConfigLock(() => refreshQuotaConfigLocked(false))
  const refreshQuotaConfigLocked = async force => {
    const now = Date.now()
    if (!force && quotaConfigLoaded && now - quotaConfigLastCheckedAt < QUOTA_CONFIG_STAT_TTL_MS) {
      await pruneExpiredQuotaResetCards()
      return quotaConfig
    }
    quotaConfigLastCheckedAt = now
    let mtimeMs = 0
    try {
      const info = await stat(quotaConfigPath)
      if (info.size > MAX_QUOTA_CONFIG_BYTES) {
        quotaConfig = createEmptyQuotaConfig()
        quotaConfigLoaded = true
        quotaConfigMtimeMs = info.mtimeMs
        return quotaConfig
      }
      mtimeMs = info.mtimeMs
    } catch (_) {}
    if (force || !quotaConfigLoaded || mtimeMs !== quotaConfigMtimeMs) {
      quotaConfig = await loadQuotaConfig(dshHome)
      quotaConfigLoaded = true
      quotaConfigMtimeMs = mtimeMs
    }
    await pruneExpiredQuotaResetCards()
    return quotaConfig
  }
  // 配置写串行化：所有写都从同一内存快照复制，保存成功后再替换快照，避免并发覆盖和热路径重复读盘。
  const serializeQuotaConfigWrite = (work) => withQuotaConfigLock(async () => {
      const current = copyQuotaConfig(await refreshQuotaConfigLocked(true))
      const outcome = await work(current)
      if (outcome?.save === false) return outcome.value
      await saveQuotaConfig(dshHome, current)
      quotaConfig = current
      quotaConfigLoaded = true
      quotaConfigLastCheckedAt = Date.now()
      try { quotaConfigMtimeMs = (await stat(quotaConfigPath)).mtimeMs } catch (_) {}
      return outcome?.value
    })
  const quotaAbortControllers = new Set()
  let quotaDisposed = false
  let quotaActiveCount = 0
  const quotaPending = []
  const runNextQuotaWork = () => {
    while (!quotaDisposed && quotaActiveCount < QUOTA_MAX_CONCURRENCY && quotaPending.length > 0) {
      const work = quotaPending.shift()
      quotaActiveCount += 1
      Promise.resolve().then(work).finally(() => {
        quotaActiveCount = Math.max(0, quotaActiveCount - 1)
        runNextQuotaWork()
      })
    }
  }
  const enqueueQuotaWork = (work) => {
    if (quotaDisposed) return false
    quotaPending.push(work)
    runNextQuotaWork()
    return true
  }
  // 暂停态下不得把窗口/错误写回缓存：即使请求在暂停前已发出，落定后也立即作废——
  // 旧客户端与圆环只看节流表里的缓存字段，留着它们会继续显示过期额度或旧错误。
  const settleQuotaOutcome = (profile, adapter, outcome) => {
    quotaThrottle.settle(profile.name, outcome)
    // 暂停 / 删除（kind:null）/ 换成另一个 kind 后的落定一律作废：在途请求可能带着删除前
    // 的窗口或错误，写回缓存会让旧客户端、圆环与子代理额度闸继续读陈旧数据。
    if (!quotaDisposed && quotaQuerySuperseded(quotaConfig, profile, adapter)) quotaThrottle.forget(profile.name)
  }
  // 远端额度：后台补拉一次。index.js 只提供节流/生命周期/受控传输 context；所有方言、
  // 端点、凭据策略与编排都通过同一 Adapter interface 执行，不再区分 parser/fetcher 形状。
  // options.manual=true 只由 quota-refresh（手动重试/连接）传入：跳过手动模式与三道时间闸，
  // 是「确定性失败转手动」之后唯一还能打上游的路径。
  const kickQuotaRefresh = (profile, adapter, config, options = {}) => {
    const decision = quotaThrottle.attempt(profile.name, Date.now(), { manual: options.manual === true })
    if (!decision.ok) return
    const queued = enqueueQuotaWork(async () => {
      if (!decision.isCurrent()) return
      // 排队期间用户可能刚暂停或删除：出网前再看一眼当前配置，作废的查询绝不发请求。
      if (quotaQuerySuperseded(quotaConfig, profile, adapter)) {
        quotaThrottle.settle(profile.name, { ok: false, code: 'cancelled' })
        quotaThrottle.forget(profile.name)
        return
      }
      const controller = new AbortController()
      quotaAbortControllers.add(controller)
      const deadline = setTimeout(() => controller.abort(), QUOTA_PROVIDER_DEADLINE_MS)
      let credentialPromise
      try {
        if (adapter === undefined) throw new Error('bad-payload:kind')
        const context = Object.freeze({
          profile: Object.freeze({ ...profile }),
          config: Object.freeze({
            ...config,
            kinds: Object.freeze({ ...(config?.kinds ?? {}) }),
            allowedHosts: Object.freeze(Object.fromEntries(
              Object.entries(config?.allowedHosts ?? {}).map(([provider, hosts]) => [provider, Object.freeze([...(hosts ?? [])])]),
            )),
            // 油表分母的 provider 级覆盖：Adapter 只读，绝不回写。
            realmCaps: Object.freeze(Object.fromEntries(
              Object.entries(config?.realmCaps ?? {}).map(([provider, caps]) => [provider, Object.freeze({ ...(caps ?? {}) })]),
            )),
          }),
          signal: controller.signal,
          fetchJson: fetchProviderUsage,
          requestJson: requestQuotaJson,
          sanitizeErrorDetail: sanitizeQuotaErrorDetail,
          credential() {
            credentialPromise ??= discoverQuotaCredential(ctx, adapter.kind, profile)
            return credentialPromise
          },
        })
        const payload = await adapter.fetchUsage(context)
        const normalized = adapter.normalize(payload)
        if (!Array.isArray(normalized?.windows)) throw new Error('bad-payload:shape')
        if (!quotaDisposed && decision.isCurrent()) settleQuotaOutcome(profile, adapter, { ok: true, windows: normalized.windows })
      } catch (error) {
        if (!quotaDisposed && decision.isCurrent()) {
          // 统一失败信封：稳定错误码（http-status:401 带状态码后缀）+ 上游原话 + 渠道事实
          // （失败端点 / 失败账号）。三者都由客户端一处渲染，各渠道不再各写一套提示。
          const detail = sanitizeQuotaErrorDetail(error?.detail)
          const endpoint = sanitizeQuotaErrorDetail(error?.endpoint)
          const account = sanitizeQuotaErrorDetail(error?.account)
          settleQuotaOutcome(profile, adapter, {
            ok: false,
            code: quotaErrorCode(error),
            ...(detail !== undefined ? { detail } : {}),
            ...(endpoint !== undefined ? { endpoint } : {}),
            ...(account !== undefined ? { account } : {}),
          })
        }
      } finally {
        clearTimeout(deadline)
        quotaAbortControllers.delete(controller)
      }
    })
    if (!queued && !quotaDisposed) quotaThrottle.settle(profile.name, { ok: false, code: 'cancelled' })
  }
  ctx.effect(() => () => permissionPlans.clear(), 'dsh-service permission plans')
  ctx.effect(() => () => { backupIntegrity.dispose().catch(() => {}) }, 'dsh-service backup restore plans')
  ctx.effect(() => () => spaceCleanup.dispose(), 'dsh-service cleanup plans')
  ctx.effect(() => () => sessionDeletePlans.clear(), 'dsh-service session delete plans')
  ctx.effect(() => () => sessionBytesCache.clear(), 'dsh-service session bytes cache')
  ctx.effect(() => () => sessionTitleCache.clear(), 'dsh-service session title cache')
  ctx.effect(() => () => { sessionViewCache.id = null; sessionViewCache.snapshot = null }, 'dsh-service session view cache')
  ctx.effect(() => () => {
    quotaDisposed = true
    quotaPending.length = 0
    for (const controller of quotaAbortControllers) controller.abort()
    quotaAbortControllers.clear()
  }, 'dsh-service quota upstream disposal')
  // ── 移动端适配（v0.30）：大 JSON 响应压缩随功能开关热挂卸 ────────────────
  let mobileCompressionDispose = null
  const syncMobileCompression = () => {
    if (featureEnabled('mobileAdaptation')) {
      if (mobileCompressionDispose === null) mobileCompressionDispose = ensureMobileResponseCompression()
    } else if (mobileCompressionDispose !== null) {
      mobileCompressionDispose()
      mobileCompressionDispose = null
    }
  }
  ctx.effect(() => {
    featureSettingsListeners.add(syncMobileCompression)
    syncMobileCompression()
    return () => {
      featureSettingsListeners.delete(syncMobileCompression)
      if (mobileCompressionDispose !== null) {
        mobileCompressionDispose()
        mobileCompressionDispose = null
      }
    }
  }, 'dsh-service mobile response compression')
  const commands = ctx.get('commands')
  if (commands !== undefined) {
    ctx.effect(() => commands.register({
      name: 'restart',
      description: 'Restart the DSH Web process after checking active work',
      handler: async (invocation) => {
        if (invocation.rawInput.trim() !== '') return { kind: 'error', text: '/restart does not accept arguments.' }
        if (restartBlocked()) return { kind: 'error', text: 'Restart refused: maintenance in progress.' }
        const activity = collectActiveWork(ctx)
        if (activity.hasActive) return { kind: 'error', text: `Restart refused: ${activity.items.length} active item(s) detected. Use the Service Control restart tab to review them.` }
        // 桌面端不退出（见 scheduleRestart）：命令反馈必须说清「要重启的是应用」，否则用户
        // 会以为宿主进程会自己回来。
        if (scheduleRestart(ctx, runtimeEnv, restartBlocked).desktopManaged) {
          return { kind: 'success', text: 'DSH Desktop manages this process: quit and reopen the app to restart it.' }
        }
        return { kind: 'success', text: 'Restart scheduled. The DSH Web process will exit in 0.5 seconds.' }
      },
    }), 'dsh-service restart command')
  }
  const mountWebServerRoutes = (ownerCtx, webServer, access) => {
    let healthzDispose = null
    const syncHealthzRoute = () => {
      if (healthzDispose !== null) {
        healthzDispose()
        healthzDispose = null
      }
      if (!featureEnabled('healthz')) return
      healthzDispose = webServer.register({
        kind: 'exact',
        path: '/healthz',
        handler: (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405)
            res.end()
            return
          }
          res.writeHead(200)
          res.end()
        },
      })
    }
    syncHealthzRoute()
    featureSettingsListeners.add(syncHealthzRoute)
    ownerCtx.effect(() => () => {
      featureSettingsListeners.delete(syncHealthzRoute)
      if (healthzDispose !== null) healthzDispose()
    }, 'dsh-service healthz route')
    ownerCtx.effect(() => () => downloadTokens.clear(), 'dsh-service backup download tokens')
    ownerCtx.effect(() => webServer.register({
      kind: 'exact',
      path: '/dsh-backup-download',
      auth: 'required',
      handler: async (req, res, peer) => {
        const rejection = access.downloadRejection(req, peer)
        if (rejection !== undefined) { res.writeHead(rejection); res.end(); return }
        if (!featureEnabled('backupMaintenance')) { res.writeHead(403); res.end(); return }
        if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return }
        const url = new URL(req.url, 'http://localhost')
        const token = url.searchParams.get('token')
        if (!token) { res.writeHead(400); res.end(); return }
        const entry = downloadTokens.get(token)
        if (!entry || Date.now() >= entry.expires) { downloadTokens.delete(token); res.writeHead(404); res.end(); return }
        // 在任何异步 I/O 前消费 GET 令牌，HEAD 只校验元数据。
        if (req.method === 'GET') downloadTokens.delete(token)
        let file
        try {
          file = await open(entry.path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
          const info = await file.stat()
          if (!info.isFile() || info.dev !== entry.dev || info.ino !== entry.ino || info.size !== entry.size || info.ctimeMs !== entry.ctimeMs) {
            downloadTokens.delete(token)
            res.writeHead(404); res.end(); return
          }
          res.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${entry.name}"`, 'Content-Length': info.size, 'Cache-Control': 'no-store' })
          if (req.method === 'HEAD' || info.size === 0) { res.end(); return }
          await pipeline(file.createReadStream({ end: info.size - 1 }), res)
        } catch (error) {
          if (res.destroyed) return
          if (res.headersSent) { res.destroy(); return }
          res.writeHead(['ENOENT', 'ELOOP'].includes(error?.code) ? 404 : 500)
          res.end()
        } finally {
          await file?.close().catch(() => {})
        }
      },
    }), 'dsh-service backup download route')
  }

  // 「本次更新内容」的共用落库：两个入口（当前运行版本 / 可用新版本）只在「版本号从哪来」上
  // 不同，抓取、缓存与错误码归一完全共用。缓存键带版本——同一 kind 的两个版本各占一槽，
  // 否则「点开当前版本文案」与「点开新版文案」会互相驱逐，每切一次都重打一次 GitHub。
  const releaseNotesResult = async (kind, target, now) => {
    if (parseSemver(target) === null) return { ok: false, error: 'invalid-release-target' }
    const key = `${kind}@${target}`
    const cached = releaseNotesCache.get(key)
    if (cached !== undefined && now - cached.checkedAt < cached.ttl) {
      return cached.ok
        ? { ok: true, value: Object.assign({}, cached.value, { cached: true }) }
        : { ok: false, error: cached.error, cached: true }
    }
    try {
      const value = await fetchReleaseNotes(kind, target)
      // 已发布 tag 的正文不可变：成功结果长 TTL；失败短 TTL，避免上游抖动时反复打 GitHub。
      releaseNotesCache.set(key, { ok: true, value, checkedAt: now, ttl: 60 * 60 * 1000 })
      return { ok: true, value }
    } catch (error) {
      const code = error?.message === 'release-not-found' ? 'release-not-found' : 'release-unavailable'
      // `release-not-found` 是上游发布时序，不是故障：DSH 先发 npm、release 稍后补
      // （实测最长 95 分钟，期间 check-update 已报「有新版本」而正文必然 404）。
      // 这种「随时可能变好」的结果**不缓存**，否则用户刚点开看到待定态、Release 随即上线，
      // 他还要再等一个 TTL 才看得到正文。真故障（网络/限额）保留 60s 负缓存，防反复打上游。
      if (code === 'release-not-found') releaseNotesCache.delete(key)
      else releaseNotesCache.set(key, { ok: false, error: code, checkedAt: now, ttl: 60 * 1000 })
      return { ok: false, error: code }
    }
  }
  // 可用新版本的宿主侧解析：先用 check-update 的 10 分钟缓存（同一份「是否有新版本」事实），
  // 缓存冷时直接读 npm dist-tags 取最新版——比整轮双包 check-update 便宜，也保证刚看到
  // 「有新版本」就能点开对应的正文。任一环节失败或没有更新的版本（客户端状态可能已过期）
  // 都回落到当前版本：正文照样读得到，不因一次 registry 抖动弹空错。
  const releaseNotesLatestTarget = async (kind, packageName, now) => {
    const installed = kind === 'plugin' ? await installedPluginVersionOrNull(dshHome) : null
    const baseline = parseSemver(installed) !== null ? installed : (kind === 'dsh' ? dshVersion : pluginVersion)
    const cachedLatest = updateCache?.ok === true && now - updateCache.checkedAt < updateCache.ttl
      ? updateCache.value?.[kind]?.latest
      : null
    let latest = parseSemver(cachedLatest) !== null ? cachedLatest : null
    if (latest === null) {
      try { latest = (await fetchPublishedVersions(packageName)).latest } catch (_) { latest = null }
    }
    if (latest === null || parseSemver(baseline) === null || compareSemver(latest, baseline) <= 0) return baseline
    return latest
  }

  // DSH 的 Connection RPC channel 只能是单层绝对路径；子功能统一登记在内部注册表。
  // 核心域端点：与 commands / webServer / 移动端压缩装配耦合最深，留在本文件。
  // 功能域端点在各 *-routes.js 模块，依赖显式注入；mergeRouteTables 拒绝重复键。
  const coreRoutes = {
    'subagent-dispatch-wait': { feature: 'subagentRoute', handle: async ({ parentId, revision }, _, signal) => {
      if (typeof parentId !== 'string' || !parentId || typeof revision !== 'string') return rpcFailure('bad-payload')
      if (revision === dispatchRing.revision(parentId) && !await waitForChange(`dispatch:${parentId}`, signal)) return rpcFailure('unavailable')
      return featureEnabled('subagentRoute') ? { ok: true, value: { changed: true } } : rpcFailure('feature-disabled')
    } },
    'version': { handle: async (payload, rpcEndpoint) => {
      // runtimeEnv 随进程身份（instanceId）一起返回：概览展示、升级前置确认与重启警告共用，
      // 客户端对缺字段的老宿主静默降级。
      // installedVersion = 磁盘上已安装的版本（升级后立刻变新）：与 pluginVersion（运行中进程
      // 的版本）不一致即「已装好、待重启生效」，供客户端收起升级按钮并改示重启指引。
      const storageMeta = await inspectStoragesMeta(dshHome).catch(() => null)
      const compat = collectCompatSelfCheck({
        ctx,
        dshHome,
        dshVersion,
        pluginVersion,
        pluginRoot: loadedPluginDir,
        requestEventMode: detectPreferredRequestEventMode({ dshVersion, ctx }),
        storageMeta,
      })
      return { ok: true, value: { current: dshVersion, pluginVersion, installedVersion: await installedPluginVersionOrNull(dshHome), instanceId, runtimeEnv, compat } }

    } },
    'check-update': { handle: async (payload, rpcEndpoint) => {
      const now = Date.now()
      const minimum = normalizeAlertLimits({ network: payload?.networkThreshold }).network
      const cachedFresh = updateCache !== undefined && now - updateCache.checkedAt < updateCache.ttl
      const cachedResponse = () => updateCache.ok
        ? { ok: true, value: Object.assign({}, updateCache.value, { cached: true }) }
        : { ok: false, error: updateCache.error, cached: true }
      let forceRetry = false
      const retryEligible = cachedFresh && updateNetworkTracker.view(now).failed > 0
      if (payload?.retry === true && retryEligible) {
        // An explicit retry may bypass a fresh failure/partial-network cache immediately. Only
        // subsequent forced retries wait for the cooldown. Cache hits never advance the streak.
        if (!updateNetworkTracker.canRetry(now)) return decorateUpdateResult(cachedResponse(), minimum)
        updateNetworkTracker.markRetry(now)
        forceRetry = true
      }
      if (cachedFresh && !forceRetry) {
        return decorateUpdateResult(cachedResponse(), minimum)
      }
      let leader = false
      try {
        if (updatePromise === undefined) {
          leader = true
          updatePromise = Promise.allSettled([
            fetchPublishedVersions(DSH_PACKAGE),
            fetchPublishedVersions(PLUGIN_PACKAGE),
          ]).finally(() => { updatePromise = undefined })
        }
        const [dshResult, pluginResult] = await updatePromise
        if (leader) {
          const roundFailures = []
          if (dshResult.status === 'rejected') {
            const code = classifyUpdateNetworkError(dshResult.reason)
            if (code !== null) roundFailures.push({ kind: 'dsh', code })
          }
          if (pluginResult.status === 'rejected') {
            const code = classifyUpdateNetworkError(pluginResult.reason)
            if (code !== null) roundFailures.push({ kind: 'plugin', code })
          }
          updateNetworkTracker.recordRound(roundFailures)
        }
        const dsh = dshResult.status === 'fulfilled'
          ? { current: dshVersion, latest: dshResult.value.latest, tags: dshResult.value.tags, upToDate: atLeastSemver(dshVersion, dshResult.value.latest), status: 'available', url: 'https://github.com/deepseek-ai/DeepSeek-Harness/releases' }
          : { current: dshVersion, latest: null, tags: { latest: null, next: null, alpha: null }, upToDate: null, status: 'unavailable', url: 'https://github.com/deepseek-ai/DeepSeek-Harness/releases' }
        const pluginError = pluginResult.status === 'rejected' ? String(pluginResult.reason?.message || pluginResult.reason) : ''
        // upToDate 按「磁盘已安装版本」判定：升级落地但进程还没重启时运行版本旧、磁盘已是新版，
        // 再报「有新版本」会把用户引回已经做过的升级（用户点名，2026-09-12）。installed 随行返回，
        // 客户端用它 + version 的运行版本判定「已装好、待重启生效」。
        const installedVersion = await installedPluginVersionOrNull(dshHome)
        const pluginBaseline = installedVersion === null ? pluginVersion : installedVersion
        const plugin = pluginResult.status === 'fulfilled'
          ? { current: pluginVersion, installed: installedVersion, latest: pluginResult.value.latest, tags: pluginResult.value.tags, upToDate: atLeastSemver(pluginBaseline, pluginResult.value.latest), status: 'available', url: 'https://github.com/gehennawu/dsh-service/releases' }
          : { current: pluginVersion, installed: installedVersion, latest: null, tags: { latest: null, next: null, alpha: null }, upToDate: null, status: pluginError.includes('HTTP 404') ? 'unpublished' : 'unavailable', url: 'https://github.com/gehennawu/dsh-service/releases' }
        if (dsh.status === 'unavailable' && plugin.status === 'unavailable') throw dshResult.reason
        const value = { checkedAt: now, cached: false, dsh, plugin }
        if (leader) updateCache = { ok: true, value, checkedAt: now, ttl: 10 * 60 * 1000 }
        return decorateUpdateResult({ ok: true, value }, minimum)
      } catch (error) {
        const message = error?.message || String(error)
        if (leader) updateCache = { ok: false, error: message, checkedAt: now, ttl: 60 * 1000 }
        return decorateUpdateResult({ ok: false, error: message, cached: false }, minimum)
      }

    } },
    // 「本次更新内容」（版本卡行内展开）：GitHub 对 HTML 响应统一 `x-frame-options: deny`，
    // iframe 载体（官方右栏浏览器 tab）拿不到 release 正文，只能由宿主取数据、按纯文本下发。
    // 载荷只有 kind 一个**闭集**字段：版本号一律宿主侧解析（插件取磁盘已装、DSH 取运行版本），
    // 浏览器既不送 URL 也不送版本串——安全教义「零输入拼接」不因本端点放宽。
    'release-history': { handle: async (payload) => {
      const kind = payload?.kind
      if (kind !== 'dsh' && kind !== 'plugin') return { ok: false, error: 'unknown-kind' }
      const now = Date.now()
      const cached = releaseHistoryCache.get(kind)
      if (cached && now < cached.until) return cached.request
      const request = fetchReleaseNotes(kind).then(value => ({ ok: true, value }), () => {
        releaseHistoryCache.delete(kind)
        return { ok: false, error: 'release-unavailable' }
      })
      releaseHistoryCache.set(kind, { until: now + 600000, request })
      return request
    } },
    'release-notes': { handle: async (payload, rpcEndpoint) => {
      const kind = payload?.kind
      if (kind !== 'dsh' && kind !== 'plugin') return { ok: false, error: 'unknown-kind' }
      // 插件优先取磁盘已装版本（与 check-update 的 upToDate 同基准：升级落地未重启时
      // 用户看的就是新版正文）；DSH 无磁盘视图，取运行版本。
      const installed = kind === 'plugin' ? await installedPluginVersionOrNull(dshHome) : null
      const target = parseSemver(installed) !== null ? installed : (kind === 'dsh' ? dshVersion : pluginVersion)
      return releaseNotesResult(kind, target, Date.now())

    } },
    // 「有新版本」时点状态文本展开的正文（版本卡行内展开）：展示的是**可升级到的那个新版本**
    // 的 release 信息，而不是当前运行版本的。与 `release-notes` 同一条抓取/缓存链路，差别只在
    // 「版本号从哪来」：这里必须先把该 kind 的**可用新版本**在宿主侧解析出来，浏览器依旧只送
    // 闭集 kind——载荷不放宽到版本串，安全教义「零输入拼接」在这一路上同样成立。
    // 两层兜底：先用 check-update 的 10 分钟缓存；缓存冷（或落在其 TTL 之外）时直接读 npm
    // registry 的 dist-tags 取最新版，比整轮 check-update 双包查询更便宜，也保证「有新版本」
    // 之后点开一定有目标版本。
    'release-notes-latest': { handle: async (payload, rpcEndpoint) => {
      const kind = payload?.kind
      if (kind !== 'dsh' && kind !== 'plugin') return { ok: false, error: 'unknown-kind' }
      const now = Date.now()
      const packageName = kind === 'dsh' ? DSH_PACKAGE : PLUGIN_PACKAGE
      const target = await releaseNotesLatestTarget(kind, packageName, now)
      if (target === null) return { ok: false, error: 'no-newer-version' }
      return releaseNotesResult(kind, target, now)

    } },
    'upgrade': { audit: true, handle: async (payload, rpcEndpoint) => {
      // 桌面端短路（先于任何 subprocess）：桌面端升级动作要 spawn `dsh plugin --profile desktop add`，
      // 而 bundled runtime 的 bin 不进 Host PATH，且官方明确 CLI 不能启动/改写 profiles/desktop
      // （该 profile 由 Electron 独占）⇒ 必然失败。官方通道是桌面端自带的插件管理页，直接告诉
      // 用户走那条路，不产生任何 subprocess 调用。
      if (runtimeEnv.electronShell === true) return rpcFailure(new Error('desktop-managed-upgrade'))
      try {
        upgradeInFlight ??= upgradePlugin(ctx, dshHome, runtimeEnv, maintenanceBusy).finally(() => { upgradeInFlight = null })
        const value = await upgradeInFlight
        // 升级落地即作废更新缓存：下一次 check-update 要按新的磁盘版本重算「是否有新版本」，
        // 否则升级后 10 分钟内仍会从缓存里读到旧的 upToDate。
        updateCache = undefined
        return { ok: true, value }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'activity': { handle: async (payload, rpcEndpoint) => {
      return { ok: true, value: collectActiveWork(ctx) }

    } },
    // 概览「持久化会话」按需计数：客户端只在进入概览时打一次，不参与 health 轮询。
    'sessions-count': { handle: async () => {
      return { ok: true, value: await collectPersistedSessionCount(ctx) }
    } },
    'health': { handle: async (payload, rpcEndpoint) => {
      const options = {
        system: payload?.system === true ? sampleSystem : null,
        includeProcess: payload?.includeProcess === true,
        includeStorage: payload?.includeStorage === true,
      }
      if (payload?.mode === 'runtime') return { ok: true, value: await collectOverviewMetrics(healthRuntime, options) }
      if (payload?.mode === 'storage') return { ok: true, value: {
        disk: await collectDiskHealth(dshHome), dshHomeBytes: await healthRuntime.storageBytes(),
      } }
      const offset = quotaClientOffset
      const zone = quotaClientTimeZone
      const value = await collectHealth(ctx, dshHome, healthRuntime, options)
      const limits = normalizeAlertLimits(payload?.alertLimits)
      value.modelAuthFailures = overviewAuth.snapshot(limits.auth)
      value.modelAuthRecovered = overviewAuth.recoveredProviders()
      value.scheduleFailures = await scheduleMonitor.inspect(limits.schedule)
      value.incompatiblePlugins = await incompatiblePlugins.inspect()
      if (featureEnabled('modelUsage')) value.usageSyncFailure = usageSync.inspect(limits.usage)
      if (featureEnabled('backupMaintenance')) value.backupDirectoryIssue = await backupDirectoryIssue(dshHome)
      if (featureEnabled('skillManager')) value.skillFailures = await skillFailureMonitor.refresh()
      if (featureEnabled('subagentRoute')) {
        await subagentRouteLoadPromise
        const issue = routeInspector.inspect({ llm: ctx.get('llm'), config: subagentRouteRef.current })
        if (issue !== undefined) value.routeIssue = issue
      }
      // 复用过期清理的配置快照，只返回临期数量和最近一张的渠道、时刻，不传账号和备注。
      if (featureEnabled('quotaLookup')) {
        value.quotaQueryFailures = quotaQueryFailures.snapshot()
        const expiryWindow = limits.expiry * 86400000
        const { resetCards } = await refreshQuotaConfigCache()
        const now = Date.now()
        let count = 0, nearest = Infinity, provider
        for (const card of resetCards) {
          const at = resetCardExpiryMs(card.expiresAt, offset, zone)
          if (at === null || at <= now || at > now + expiryWindow) continue
          count++
          if (at < nearest) { nearest = at; provider = card.provider }
        }
        if (count) value.resetCardExpiry = { count, nearest, provider }
      }
      return { ok: true, value }

    } },
    'diagnostics': { feature: 'healthDiagnostics', handle: async (payload, rpcEndpoint) => {
      // usageIndex 按需启动并复用同一个 promise（不在检查里重读磁盘 JSON——索引可达数百 KB）；
      // modelUsage 关闭时整个 usage-index 检查项缺席，避免用陈旧索引报假故障。
      return {
        ok: true,
        value: await collectDiagnostics(ctx, dshHome, runtimeEnv, {
          usageEnabled: featureEnabled('modelUsage'),
          usageIndex: featureEnabled('modelUsage') ? getUsageIndex() : undefined,
          dshVersion,
          pluginRoot: loadedPluginDir,
          requestEventMode: detectPreferredRequestEventMode({ dshVersion, ctx }),
        }),
      }

    } },
    'plugin-restart': { feature: 'healthDiagnostics', audit: true, handle: async (payload, rpcEndpoint) => {
      if (!legacyPluginHealth) return rpcFailure(new Error('feature-disabled'))
      try {
        const result = await restartPluginEntry(ctx, payload?.entryId)
        if (result.ok) return { ok: true, value: {} }
        // 稳定业务码（unknown-plugin / loader-unavailable / plugin-disabled / not-failed /
        // restart-failed）走严格 RPC 归一（strictRpcResult），客户端词典映射；restart-failed
        // 的底层错误原文并入 message（码: 详情 后缀语义）。
        return rpcFailure(new Error(result.code === 'restart-failed' ? `restart-failed: ${result.error}` : result.code))
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'usage': { feature: 'modelUsage', handle: async (payload, rpcEndpoint) => {
      return { ok: true, value: cachedPublicUsage(await getUsageIndex(), payload?.timezoneOffsetMinutes, ctx.get('workspaceRegistry')) }

    } },
    'usage-errors': { feature: 'modelUsage', handle: async () => {
      return { ok: true, value: usageErrorSummary(await getUsageIndex(), ctx.get('workspaceRegistry')) }
    } },
    'git-activity': { feature: 'gitActivity', handle: async (payload) => {
      const { now, offsetMinutes, year } = parseGitActivityQuery(payload)
      const force = payload?.force === true
      const cacheKey = `${offsetMinutes}:${year}`
      if (!force) {
        const cached = gitActivityCache.get(cacheKey)
        if (cached !== undefined && now - cached.generatedAt < GIT_ACTIVITY_CACHE_MS) {
          gitActivityCache.delete(cacheKey)
          gitActivityCache.set(cacheKey, cached)
          return { ok: true, value: cached }
        }
        if (cached !== undefined) gitActivityCache.delete(cacheKey)
      }
      let inflight = gitActivityInflight.get(cacheKey)
      if (inflight === undefined) {
        inflight = collectGitActivity(ctx, { timezoneOffsetMinutes: offsetMinutes, year, now })
          .then((result) => {
            gitActivityCache.delete(cacheKey)
            gitActivityCache.set(cacheKey, result)
            while (gitActivityCache.size > GIT_ACTIVITY_CACHE_MAX) {
              gitActivityCache.delete(gitActivityCache.keys().next().value)
            }
            return result
          })
          .finally(() => { gitActivityInflight.delete(cacheKey) })
        gitActivityInflight.set(cacheKey, inflight)
      }
      return { ok: true, value: await inflight }
    } },
    'usage-refresh': { feature: 'modelUsage', handle: async (payload, rpcEndpoint) => {
      if (usageRefreshPromise === undefined) {
        usageRefreshPromise = getUsageIndex().then(async (index) => {
          const attempt = usageSync.begin(index)
          try {
            const next = await refreshUsageIndex(ctx, dshHome, index, attempt)
            attempt.finish(next)
            usageIndexPromise = Promise.resolve(next)
            return next
          } catch (error) { attempt.fail(); throw error }
        }).finally(() => { usageRefreshPromise = undefined })
      }
      return { ok: true, value: cachedPublicUsage(await usageRefreshPromise, payload?.timezoneOffsetMinutes, ctx.get('workspaceRegistry')) }

    } },
    'permissions-plan': { feature: 'healthDiagnostics', audit: true, handle: async (payload, rpcEndpoint) => {
      return { ok: true, value: await permissionSnapshot(ctx, dshHome, permissionPlans) }

    } },
    'permissions-deep': { feature: 'healthDiagnostics', handle: async (payload, rpcEndpoint) => {
      const value = await deepCheckPermissions(dshHome, permissionPlans, payload?.planId)
      if (value === undefined) return { ok: false, error: 'unknown-permission-plan' }
      return { ok: true, value }

    } },
    'permissions-repair': { feature: 'healthDiagnostics', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        const value = await repairPermissions(ctx, dshHome, permissionPlans, payload?.planId)
        if (value === undefined) return { ok: false, error: 'unknown-permission-plan' }
        return { ok: true, value }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'web': { audit: true, handle: async (payload, rpcEndpoint) => {
      const activity = collectActiveWork(ctx)
      if (restartBlocked() || (activity.hasActive && payload?.force !== true)) {
        return { ok: false, error: 'active-work', value: activity }
      }

      const restart = scheduleRestart(ctx, runtimeEnv, restartBlocked)
      return {
        ok: true,
        value: {
          // 只下发客户端真正消费的实例 id；重启反馈文案由客户端词典渲染（双语约束）。
          instanceId,
          // 桌面端不退出（见 scheduleRestart）：显式告知客户端「不会有新实例」，客户端据此
          // 改示桌面端重启指引、不启动恢复轮询（与升级落地那条 requiresManualRestart 同语义）。
          ...(restart.desktopManaged ? { requiresManualRestart: true } : {}),
        },
      }

    } },
    'file-read': { feature: 'fileEditor', handle: async (payload) => {
      const resolved = await resolveFileEditorTarget(ctx, payload?.address)
      if (resolved.ok !== true) return resolved.failure
      const { fs, target } = resolved
      try {
        const info = await fs.stat(target)
        if (info === undefined) return fileEditorFailure('file-not-found')
        if (info.type !== 'file') return fileEditorFailure('not-regular-file')
        if (typeof info.size === 'number' && info.size > FILE_EDITOR_MAX_BYTES) return fileEditorFailure('too-large')
        const text = await readBoundedFileText(fs, target)
        const bytes = Buffer.byteLength(text, 'utf8')
        if (bytes > FILE_EDITOR_MAX_BYTES) return fileEditorFailure('too-large')
        return { ok: true, value: { path: target.displayPath, text, version: info.version, bytes } }
      } catch (error) {
        return fileEditorFailure(fileEditorErrorCode(error))
      }
    } },
    'file-write': { feature: 'fileEditor', audit: true, handle: async (payload) => {
      const text = typeof payload?.text === 'string' ? payload.text : undefined
      if (text === undefined) return fileEditorFailure('invalid-payload')
      if (Buffer.byteLength(text, 'utf8') > FILE_EDITOR_MAX_BYTES) return fileEditorFailure('too-large')
      // force = 用户在冲突横幅上确认「用我的内容覆盖磁盘」；此时不带走版本守卫（无条件写）。
      const force = payload?.force === true
      const version = typeof payload?.version === 'string' && payload.version !== '' ? payload.version : undefined
      if (!force && version === undefined) return fileEditorFailure('invalid-payload')
      const resolved = await resolveFileEditorTarget(ctx, payload?.address)
      if (resolved.ok !== true) return resolved.failure
      const { fs, target, policy } = resolved
      try {
        const outcome = await fs.writeText(target, text, force ? undefined : { kind: 'replaceIfVersion', version }, undefined, policy)
        // 广播观察：官方预览的「文件已变化」提示与文件变动视图都挂在这条链路上；
        // 监听器抛错只影响它自己，绝不能反过来把已落盘的保存报成失败。
        try { ctx.emit('fs/observed', target, { kind: 'present', version: outcome.version }, undefined) } catch (_) {}
        const before = typeof outcome.before === 'string' && Buffer.byteLength(outcome.before, 'utf8') <= FILE_EDITOR_MAX_BYTES ? outcome.before : undefined
        return { ok: true, value: { path: target.displayPath, version: outcome.version, operation: outcome.operation, bytes: Buffer.byteLength(outcome.after, 'utf8'), ...(before !== undefined ? { before } : {}) } }
      } catch (error) {
        return fileEditorFailure(fileEditorErrorCode(error))
      }
    } },
    'config-get': { handle: async (payload) => {
      try {
        const config = await loadUnifiedConfig(dshHome)
        const section = typeof payload?.section === 'string' ? payload.section : undefined
        if (section !== undefined) {
          if (!CONFIG_ALLOWED_SECTIONS.includes(section)) return { ok: false, error: 'invalid-section' }
          return { ok: true, value: config[section] ?? null }
        }
        return { ok: true, value: config }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }
    } },
    'config-set': { audit: true, handle: async (payload) => {
      const section = typeof payload?.section === 'string' ? payload.section : ''
      if (!CONFIG_ALLOWED_SECTIONS.includes(section)) return { ok: false, error: 'invalid-section' }
      try {
        let sanitized = null
        if (section === 'settingsNav') {
          sanitized = sanitizeSettingsNavConfig(payload?.value)
          if (payload?.value !== null && payload?.value !== undefined && sanitized === null) {
            return { ok: false, error: 'invalid-section-value' }
          }
        }
        if (section === 'quotaCards') {
          sanitized = sanitizeQuotaCardsConfig(payload?.value)
          if (payload?.value !== null && payload?.value !== undefined && sanitized === null) {
            return { ok: false, error: 'invalid-section-value' }
          }
        }
        if (section === 'overviewWidgets') {
          sanitized = sanitizeOverviewWidgetsConfig(payload?.value)
          if (payload?.value !== null && payload?.value !== undefined && sanitized === null) {
            return { ok: false, error: 'invalid-section-value' }
          }
        }
        const migrating = section === 'overviewWidgets' && payload?.onlyIfAbsent === true
        const updated = await updateUnifiedConfigSection(dshHome, section, sanitized, migrating)
        return { ok: true, value: updated[section] ?? null }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }
    } },
  }
  const mainModelFallback = createMainModelFallback({
    ctx,
    notifySwap: () => wake('swap'),
    waitForSwap: (signal) => waitForChange('swap', signal),
    dir: typeof modelProfileDir === 'string' && modelProfileDir !== '' ? modelProfileDir : dshHome,
    providerAvailability,
    rpcTechnicalFailure,
    listModels: listSubagentModels,
    featureGeneration: () => featureEnabled('mainModelFallback') ? fallbackGeneration : null,
  })
  ctx.effect(() => mainModelFallback.dispose)
  ctx.inject(['agents', 'llm'], (scope) => { mainModelFallback.install(scope) })
  const rpcEndpoints = mergeRouteTables([
    coreRoutes,
    mainModelFallback.routes,
    createSkillsRoutes({ ctx, describeJobs, dshHome, makeDescribeJobLogger, registerSkillCall, serializeSkillsIndexWrite, skillFileCache, skillsBatchRef, skillsIndexRef, SKILL_DESCRIPTION_MAX_CHARS, SKILL_USAGE_MAX_CHARS, bodyHashOf, describeSkillDraft, evaluateSkillFile, fixLegacySkillInvocationKeys, listSkillModels: observeModels(listSkillModels), locateSkillFrontmatter, mutateSkillEntryById, name, normalizeSkillDescribeLang, publicSkillEntry, rpcTechnicalFailure, sanitizeSkillDraftText, scanSkillEntries, selectSkillBatchCandidates, setSkillInvocationKey }),
    createSessionsRoutes({ ctx, dshHome, sessionBytesCache, sessionDeletePlans, sessionTitleCache, sessionTitlesReady, sessionViewCache, SESSIONS_BYTES_MAX_IDS, SESSIONS_DELETE_PLAN_TTL_MS, SESSIONS_VIEW_PAGE_SIZE, listSessionsForManage, loadDeletedSessions, name, resolveSessionBytesForIds, resolveSessionsForDelete, rpcFailure, rpcTechnicalFailure, saveDeletedSessions, searchSessionsContent, sessionExists, sessionIsLive, viewSessionPage }),
    createQuotaRoutes({ ctx, kickQuotaRefresh, quotaThrottle, quotaQueryFailures, refreshQuotaConfigCache, serializeQuotaConfigWrite, MAX_QUOTA_PROVIDER_NAME, MAX_QUOTA_RESET_CARDS, MAX_QUOTA_RESET_CARDS_PER_PROVIDER, MAX_QUOTA_RESET_CARD_ACCOUNT, canonicalResetCardExpiresAt, QUOTA_ADAPTER_BY_KIND, name, quotaCredentialConfigured, quotaCredentialEndpoint, quotaCredentialHintNames, quotaProviderPaused, readQuotaProfiles, resolveQuotaKind, rpcTechnicalFailure }),
    createSubagentRoutes({ ctx, providerAvailability, dispatchRing, serializeSubagentRouteWrite, subagentRouteRef, subagentRouteLoadPromise, subagentSeamRef, MAX_SUBAGENT_ROUTE_FIELD, SUBAGENT_ROUTE_FALLBACK_MAX, SUBAGENT_ROUTE_MODES, listSubagentDispatches, listSubagentModels: observeModels(listSubagentModels), listRecentRouteFailures: () => subagentRouteFailureViews(subagentRouteFailures), rpcTechnicalFailure }),
    createBackupRoutes({ ctx, backupIntegrity, backupProgress, clearBackupProgress, downloadTokens, dshHome, dshVersion, setBackupProgress, withBackupLock, backupNameVersionSuffix, createBackup, deleteBackup, estimateBackup, exportBackup, formatBackupTimestamp, importBackup, inspectStoragesMeta, listBackups, listLocalProfiles, name, rpcFailure }),
    createProjectRoutes({ ctx, rpcFailure, coordinator: scanCoordinator }),
    createCleanupRoutes({ spaceCleanup, rpcFailure, ctx, dshHome,
      coordinator: scanCoordinator, hostBusy: () => backupQueueSize > 0 || collectActiveWork(ctx).hasActive,
      isEnabled: () => featureEnabled('spaceCleanup'),
      subscribeEnabled: (listener) => {
        let last = featureEnabled('spaceCleanup')
        const onChange = () => {
          const enabled = featureEnabled('spaceCleanup')
          if (enabled === last) return
          last = enabled
          listener()
        }
        featureSettingsListeners.add(onChange)
        return () => featureSettingsListeners.delete(onChange)
      } }),
    createModelConfigRoutes({
      ctx,
      clearProviderAuth: provider => overviewAuth.clear(provider),
      loadPiCatalog: loadPiAiCatalog,
      workbenchStore,
      providerAvailability,
      notifyProviderAvailability,
      // 移除守卫的只读引用面：子代理路由配置 + 官方默认模型选择（都是宿主侧事实，浏览器不参与）。
      loadSubagentRoute: async () => {
        await subagentRouteLoadPromise
        return subagentRouteRef.current
      },
      loadAgentDefaultModelSelection: () => {
        const service = ctx.get('agentDefaultModel')
        if (service === undefined || typeof service.currentSelection !== 'function') return undefined
        return service.currentSelection()
      },
      writeSubagentRoute: serializeSubagentRouteWrite,
      listSubagentModels,
      dshHome,
      pluginVersion,
    }),
  ])

  // 仅统计已通过功能及参数校验的破坏性写入。强制重启也不得中断磁盘变更。
  for (const key of ['cleanup-commit', 'sessions-delete']) {
    const route = rpcEndpoints[key]
    const handle = route.handle
    route.handle = async (...args) => {
      maintenanceWrites++
      try { return await handle(...args) } finally { maintenanceWrites-- }
    }
  }
  const dispatchEndpoint = createRpcDispatcher({ endpoints: rpcEndpoints, featureEnabled, logger: ctx.logger })
  // 只接受额度时区端点的上下文；usage 的固定偏移不能覆盖额度的 IANA 时区规则。
  const dispatchRpc = (endpoint, payload, signal) => {
    if (endpoint === 'skills-list') skillFailureMonitor.invalidate()
    if (endpoint === 'quota' || endpoint === 'quota-reset-card' || endpoint === 'health') rememberQuotaClientOffset(payload)
    return dispatchEndpoint(endpoint, payload, signal)
  }
  // Always bind HTTP routes to the WebServer dependency's lifetime, regardless of startup order.
  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.get('webServer')
    const access = serviceAccess(webCtx.get('connection') ?? webCtx.connection)
    mountWebServerRoutes(webCtx, webServer, access)
    try {
      access.mount(webCtx, webServer, dispatchRpc)
    } catch (error) {
      // No direct route: a host without a compatible authenticated registration fails closed.
      webCtx.logger?.error?.(`dsh-service: connection RPC not mounted (${error?.message || error})`)
    }
  })
}

export {
  DEFAULT_FEATURE_SETTINGS,
  SKILL_SOURCE_RANK,
  appendVaryToken,
  apply,
  assistantMessageCarriesOnlyToolCalls,
  buildCliproxyAccountPlan,
  buildSubagentDispatchRecord,
  cliproxyFetchGuard,
  cliproxyPinHostFromBaseURL,
  cliproxyProjectFor,
  createQuotaThrottle,
  detectRuntimeEnv,
  ensureMobileResponseCompression,
  evaluateSkillFile,
  extractSkillDraftJson,
  fetchCliproxyUsage,
  fetchCommandCodeQuota,
  fetchProviderUsage,
  fetchStepFunStepPlanUsage,
  fetchXiaomiTokenPlanUsage,
  fileEditorErrorCode,
  fixLegacySkillInvocationKeys,
  inferQuotaKind,
  inject,
  installMobileResponseCompression,
  isCompressibleJsonType,
  lastSubagentTurn,
  listSessionsForManage,
  listSubagentModels,
  listSubagentDispatches,
  locateSkillFrontmatter,
  name,
  normalizeAntigravityModels,
  normalizeAntigravityQuotaSummary,
  normalizeCodexRateLimit,
  normalizeCommandCodeQuota,
  normalizeDeepseekBalance,
  normalizeGeminiBuckets,
  normalizeKimiBalance,
  normalizeOpencodeUsage,
  normalizeOpenRouterCredits,
  normalizeSiliconFlowInfo,
  normalizeStepfunBalance,
  normalizeStepFunStepPlanUsage,
  normalizeXiaomiTokenPlanUsage,
  normalizeZaiCodingUsage,
  parseQuotaConfigText,
  isResetCardExpired,
  pruneExpiredResetCards,
  resetCardExpiryMs,
  parseSessionFileAddress,
  parseSkillFrontmatterData,
  parseSubagentRouteText,
  pickCompressionEncoding,
  publicSubagentReasoning,
  pushSubagentDispatchRecord,
  quotaCredentialConfigured,
  quotaCredentialHintNames,
  quotaEndpointFor,
  quotaErrorCode,
  quotaProviderUnusable,
  quotaQuerySuperseded,
  readDshVersion,
  readLlmProviders,
  readLlmProvidersFromDescribe,
  normalizeLlmProviderEntries,
  usageSessionFailure,
  resolveFileEditorTarget,
  resolveSkillInvocationState,
  resolveSubagentInjection,
  pickSubagentCandidate,
  subagentRouteOrderedCandidates,
  noteSubagentRouteFailure,
  subagentRouteFailureViews,
  SUBAGENT_ROUTE_FAILURE_TTL_MS,
  SUBAGENT_ROUTE_FAILURE_MAX,
  runtimeEnvCheck,
  safeCliproxyOrigin,
  sanitizeSkillDraftText,
  searchSessionsContent,
  selectSkillBatchCandidates,
  sessionEventCollapseKind,
  sessionEventText,
  titleRevisionKey,
  setSkillInvocationKey,
  skillIdFor,
  stepfunWebIdFromToken,
  unwrapCliproxyApiCallEnvelope,
  unwrapXiaomiConsoleEnvelope,
  viewSessionPage,
  loadUnifiedConfig,
  saveUnifiedConfig,
  updateUnifiedConfigSection,
  sanitizeSettingsNavConfig,
  sanitizeOverviewWidgetsConfig,
  // 模型配置工作台（v1.10）：领域纯函数经 index.js 再导出，测试从 '../index.js' 导入的
  // 既有约定保持不变（旧分支 test/workbench.test.js 即此形状）。
  WORKBENCH_SIDECAR_VERSION,
  applySuggestions,
  applyUndo,
  arbitrateModelSuggestions,
  buildPiAiIndex,
  createWorkbenchStore,
  deriveKeyRefFor,
  diffModelLists,
  emptyWorkbenchSidecar,
  fetchModelsProbe,
  hostnameOf,
  isPrivateIpAddress,
  loadWorkbenchSidecar,
  modelPatchFromPiAi,
  modelsProbeLookup,
  normalizeBaseURLForMatch,
  parseModelListing,
  probeBaseURLCheck,
  profileFingerprint,
  readLlmProfiles,
  saveWorkbenchSidecar,
  selfCheckModelsPatch,
  suggestRouteId,
  suggestionId,
  undoPreviewModels,
  // P3.5 补充源（modelparams.dev）与多源共识：同样经 index.js 再导出供测试直达。
  abilityPatch,
  consensusFields,
  createFreshnessManager,
  indexModelParamsDev,
  loadModelParamsSnapshot,
  modelParamsCandidates,
  modelParamsDevEfforts,
  openRouterModelFacts,
  openRouterVerifySource,
  pickOpenRouterMatch,
  saveModelParamsSnapshot,
}
// 插件 Config：0.1.7-alpha.1 起宿主配置面由 Profile 的插件 Config 托管；声明它即可让
// 功能开关出现在插件管理页，并让宿主经 `loader/volatile-update` 热更新（无需重启）。
// 0.1.5~0.1.6 的 cordis 同样识别 Config，但该版本仍以 `settings.register` 的命名空间为准
// （installSection 兼容层之外的第二来源），故两边共存、由 apply 内的优先级叠放消歧。
export default {
  name,
  inject,
  Config: FeatureSettingsSchema,
  DEFAULT_FEATURE_SETTINGS,
  apply,
  SKILL_SOURCE_RANK,
  appendVaryToken,
  assistantMessageCarriesOnlyToolCalls,
  buildCliproxyAccountPlan,
  cliproxyFetchGuard,
  cliproxyPinHostFromBaseURL,
  cliproxyProjectFor,
  createQuotaThrottle,
  detectRuntimeEnv,
  ensureMobileResponseCompression,
  evaluateSkillFile,
  extractSkillDraftJson,
  fetchCliproxyUsage,
  fetchCommandCodeQuota,
  fetchProviderUsage,
  fetchStepFunStepPlanUsage,
  fetchXiaomiTokenPlanUsage,
  fileEditorErrorCode,
  fixLegacySkillInvocationKeys,
  inferQuotaKind,
  inject,
  installMobileResponseCompression,
  isCompressibleJsonType,
  lastSubagentTurn,
  listSessionsForManage,
  listSubagentModels,
  listSubagentDispatches,
  locateSkillFrontmatter,
  name,
  normalizeAntigravityModels,
  normalizeAntigravityQuotaSummary,
  normalizeCodexRateLimit,
  normalizeCommandCodeQuota,
  normalizeDeepseekBalance,
  normalizeGeminiBuckets,
  normalizeKimiBalance,
  normalizeOpencodeUsage,
  normalizeOpenRouterCredits,
  normalizeSiliconFlowInfo,
  normalizeStepfunBalance,
  normalizeStepFunStepPlanUsage,
  normalizeXiaomiTokenPlanUsage,
  normalizeZaiCodingUsage,
  parseQuotaConfigText,
  isResetCardExpired,
  pruneExpiredResetCards,
  resetCardExpiryMs,
  parseSessionFileAddress,
  parseSkillFrontmatterData,
  parseSubagentRouteText,
  pickCompressionEncoding,
  publicSubagentReasoning,
  pushSubagentDispatchRecord,
  quotaCredentialConfigured,
  quotaCredentialHintNames,
  quotaEndpointFor,
  quotaErrorCode,
  quotaProviderUnusable,
  quotaQuerySuperseded,
  readDshVersion,
  readLlmProviders,
  readLlmProvidersFromDescribe,
  normalizeLlmProviderEntries,
  usageSessionFailure,
  resolveFileEditorTarget,
  resolveSkillInvocationState,
  resolveSubagentInjection,
  pickSubagentCandidate,
  subagentRouteOrderedCandidates,
  noteSubagentRouteFailure,
  subagentRouteFailureViews,
  SUBAGENT_ROUTE_FAILURE_TTL_MS,
  SUBAGENT_ROUTE_FAILURE_MAX,
  runtimeEnvCheck,
  safeCliproxyOrigin,
  sanitizeSkillDraftText,
  searchSessionsContent,
  selectSkillBatchCandidates,
  sessionEventCollapseKind,
  sessionEventText,
  titleRevisionKey,
  setSkillInvocationKey,
  skillIdFor,
  stepfunWebIdFromToken,
  unwrapCliproxyApiCallEnvelope,
  unwrapXiaomiConsoleEnvelope,
  viewSessionPage,
  loadUnifiedConfig,
  saveUnifiedConfig,
  updateUnifiedConfigSection,
  sanitizeSettingsNavConfig,
  sanitizeOverviewWidgetsConfig,
}
