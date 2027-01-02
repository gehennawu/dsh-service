// Host deep module: model-configuration core helpers (pi-ai catalog lookup,
// profile fingerprinting, public-URL/SSRF probe guard, pre-write model patch
// self-check, and serialized sidecar store).
//
// 安全教义：
//   - 零输入拼接：在线发现只请求宿主读出的 baseURL，经 `probeBaseURLCheck` 与
//     `assertPublicHost` 公网护栏（HTTPS-only、443、拒 IP 字面量、DNS 全地址校验、
//     直连钉住 IP、禁重定向）；模型 id 等只作数据写入，绝不进 shell/路径/命令。
//   - 先记录后变更：侧车仓库以 0600 原子写持久化删除/回滚与可用性状态；
//     仅文件不存在时初始化为空仓，损坏/版本不匹配/读取失败整体 fail-closed，
//     阻断写入与启用直至恢复。

import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as nodeModule from 'node:module'
import { lookup as dnsLookup } from 'node:dns/promises'
import https from 'node:https'
import { writeJsonAtomic } from './host-fs.js'
import { credentialValueValid } from './credential-grants.js'

/** 宿主包名（只用于锚点校验；DSH 由宿主安装，不作为插件依赖打包）。 */
const DSH_PACKAGE = '@deepseek-ai/dsh'
/** 在宿主里实际挂载的 pi-ai 适配器：优先以它解析，命中的才是运行时真正加载的那份目录。 */
const LLM_PI_AI_PACKAGE = '@deepseek-ai/dsh-llm-pi-ai'
/** pi-ai 包名与内置目录相对包根的路径（data/*.json 每文件一个渠道）。 */
const PI_AI_PACKAGE = '@earendil-works/pi-ai'
const PI_AI_DATA_SUBPATH = ['dist', 'providers', 'data']
/** 锚点上溯深度上限（与 index.js 的 readDshVersion 同口径，异常路径不无限上溯）。 */
const ANCHOR_MAX_DEPTH = 12
/** `module.findPackageJSON` 在 Node 22.14 / 23.2 才出现；老宿主没有它时走手工候选。 */
const findPackageJSON = typeof nodeModule.findPackageJSON === 'function' ? nodeModule.findPackageJSON : null

/** 侧车（写前快照 / 绑定 / 验证摘要）单文件分区；schemaVersion 不匹配即 fail-closed。 */
const WORKBENCH_SIDECAR_VERSION = 1
const WORKBENCH_SIDECAR_FILE = 'dsh-service-model-workbench.json'
/** 计划/检查句柄 TTL：30 分钟无活动过期（与定稿一致，无计时器，按时间戳判定）。 */
const WORKBENCH_PLAN_TTL_MS = 30 * 60 * 1000
/** 在线发现（{baseURL}/models）与响应上限。 */
const MODELS_PROBE_TIMEOUT_MS = 10000
const MAX_MODELS_PROBE_BYTES = 4 * 1024 * 1024
/** 解压后上限：与传输上限分开，防压缩炸弹（与目录抓取同一口径）。 */
const MAX_MODELS_PROBE_INFLATED_BYTES = 8 * 1024 * 1024
/** 模型表上限与字段上限（写前自检用；超出即拒绝而非静默截断）。 */
const MAX_MODELS_PROFILE_ROWS = 1000
const MAX_MODEL_ID_LENGTH = 256

/** DSH 思考等级固定 7 档（pi-ai ThinkingLevel 类型锁死）——超档值只能丢弃。 */
const THINKING_LEVELS_SET = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
/** 自定义路由可声明的协议白名单（llm-pi-ai supportedProtocols 同款）。 */
const MODELS_PROTOCOLS = ['openai-completions', 'openai-responses', 'anthropic-messages']
const MODEL_CONFIG_DISCOVERY_PROTOCOLS = [...MODELS_PROTOCOLS, 'google-generative-ai']
/** 官方 CustomProviderCard 同款 route 正则。 */
const MODELS_ROUTE_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
/** 凭据 ref 文法 = POSIX shell 标识符（credentials 服务同款校验）。 */
const MODELS_KEY_REF_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
/** 模型 id 契约（v0.43 放宽）：上游 wire id 原样保留，仅拒控制字符与超长。
 * 旧白名单正则会拒掉 amazon.nova-*:0、@cf/*、*:free 等真实 ID（实测 pi-ai 目录 84 个不匹配）。 */
const MODEL_ID_RE = /^[^\p{Cc}]{1,256}$/u

/** 探测 DNS 解析的可替换 holder（默认 node:dns/promises lookup；测试注入假解析，生产不变）。 */
export const modelsProbeLookup = { impl: dnsLookup }

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// ─────────────────────────────────────────────────────────────────────────────
// 规范化与指纹
// ─────────────────────────────────────────────────────────────────────────────

/** 键排序的稳定序列化：任何字段漂移都会改变指纹（含未知字段，保真读取的基线）。 */
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** 完整 route profile 的规范化 SHA-256（settings revision 缺失时的冲突检测基线）。 */
export function profileFingerprint(profile) {
  return createHash('sha256').update(stableStringify(profile ?? null)).digest('hex')
}

/** 官方 deriveKeyRef 同款：route 大写化、非字母数字→`_`。 */
export function deriveKeyRefFor(route) {
  return `${route.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
}

/** 路由查询面 baseURL：settings 显式值优先；空值时回落 pi-ai 内置渠道同名条目的 baseUrl
/** URL → 规范化 hostname（小写、去尾点）；非 HTTPS 或非法返回 undefined。 */
export function hostnameOf(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  let parsed
  try {
    parsed = new URL(raw.trim())
  } catch (_) {
    return undefined
  }
  if (parsed.protocol !== 'https:') return undefined
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  return host === '' ? undefined : host
}

/**
 * pi-ai 的 thinkingLevelMap → DSH 的 reasoningEfforts（零推导，越档丢弃）。
 *
 * `off` 语义坑（pi-ai 目录与 llm-pi-ai 约定不一致）：llm-pi-ai 要求 dict 显式写 `off:`
 * （空值/null）才声明「支持关闭」，未声明会被钉成 null（= 不支持关闭）；而 pi-ai 目录里
 * off 缺省即「支持关闭」。通常补 `off: null`，但 Gemini 原生协议不接受该档。
 */
export function piAiReasoningEfforts(thinkingLevelMap, reasoning, api) {
  if (reasoning !== true || !isPlainObject(thinkingLevelMap)) return undefined
  const map = {}
  let hasLevel = false
  for (const level of THINKING_LEVELS_SET) {
    const wire = thinkingLevelMap[level]
    if (wire === undefined) continue
    if (wire === null) {
      if (level === 'off') map.off = null
      continue
    }
    if (typeof wire !== 'string' || wire === '') continue
    map[level] = wire
    if (level !== 'off') hasLevel = true
  }
  if (!hasLevel) return undefined
  if (api === 'google-generative-ai') delete map.off
  else if (!('off' in map)) map.off = null
  return map
}

/**
 * pi-ai 内置目录（data/*.json）→ 索引。texts = {渠道名: 文件文本}，纯函数便于测试。
 *
 * 产出：channels（去重后的渠道+地址）、channelIds、byHost、byModelId（跨渠道同名模型候选）、
 * whiteHosts。`{location}` 型模板地址不可能是任何路由的事实源，不进 channels/whiteHosts，
 * 但仍保留 channelIds（内置渠道判定与地址无关）。
 */
export function buildPiAiIndex(texts) {
  const channels = []
  const channelIds = new Set()
  const byHost = new Map()
  const byModelId = new Map()
  const whiteHosts = new Set()
  for (const [channel, text] of Object.entries(texts)) {
    if (channel === '' || channel.startsWith('.')) continue
    let data
    try {
      data = JSON.parse(text)
    } catch (_) {
      continue
    }
    const seenHosts = new Set()
    let channelHasEntry = false
    for (const [groupApi, group] of Object.entries(data ?? {})) {
      if (!isPlainObject(group)) continue
      for (const entry of Object.values(group)) {
        if (!isPlainObject(entry)) continue
        channelHasEntry = true
        const baseUrl = typeof entry.baseUrl === 'string' && entry.baseUrl.trim() !== '' ? entry.baseUrl.trim() : ''
        const host = hostnameOf(baseUrl)
        if (host !== undefined && !host.includes('{')) {
          whiteHosts.add(host)
          if (!seenHosts.has(host)) {
            seenHosts.add(host)
            channels.push({ id: channel, name: channel, baseUrl, host })
            if (!byHost.has(host)) byHost.set(host, [])
            byHost.get(host).push({ id: channel, name: channel, baseUrl, host })
          }
        }
        const id = typeof entry.id === 'string' && entry.id !== '' ? entry.id : ''
        if (id === '') continue
        const record = {
          id,
          api: typeof entry.api === 'string' ? entry.api : undefined,
          compat: isPlainObject(entry.compat) ? structuredClone(entry.compat) : undefined,
          output: Array.isArray(entry.output) ? [...entry.output] : undefined,
          channel,
          provider: typeof entry.provider === 'string' ? entry.provider : channel,
          name: typeof entry.name === 'string' ? entry.name : id,
          baseUrl,
          reasoning: typeof entry.reasoning === 'boolean' ? entry.reasoning : undefined,
          contextWindow: Number.isInteger(entry.contextWindow) ? entry.contextWindow : undefined,
          maxTokens: Number.isInteger(entry.maxTokens) ? entry.maxTokens : undefined,
          input: Array.isArray(entry.input) && entry.input.length > 0
            ? entry.input.filter((mode) => mode === 'text' || mode === 'image').slice(0, 2)
            : undefined,
          reasoningEfforts: piAiReasoningEfforts(entry.thinkingLevelMap, entry.reasoning, entry.api ?? groupApi),
        }
        if (!byModelId.has(id)) byModelId.set(id, [])
        byModelId.get(id).push(record)
      }
    }
    if (channelHasEntry) channelIds.add(channel)
  }
  return { channels, channelIds, byHost, byModelId, whiteHosts }
}

/** 把锚点规范成真实存在的绝对路径；file URL、相对路径、包根与入口文件都接受。 */
function normalizeAnchor(anchor) {
  if (typeof anchor !== 'string' || anchor === '') return null
  let value = anchor
  if (value.startsWith('file://')) {
    try { value = fileURLToPath(value) } catch (_) { return null }
  }
  if (!isAbsolute(value)) value = resolve(value)
  try {
    statSync(value)
    return realpathSync(value)
  } catch (_) {
    return null
  }
}

function readManifest(manifestPath) {
  try {
    const value = JSON.parse(readFileSync(manifestPath, 'utf8'))
    return isPlainObject(value) && typeof value.name === 'string' ? value : null
  } catch (_) {
    return null
  }
}

/** 词法包含（不解软链：pnpm 的包路径保留 node_modules 逻辑位置，跟随后再判会误杀）。 */
function containsPath(root, candidate) {
  if (typeof root !== 'string' || typeof candidate !== 'string') return false
  const rel = relative(root, candidate)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/**
 * 从入口向上找 `name === '@deepseek-ai/dsh'` 的 package.json。
 * 只认包名，不认目录名：安装前缀可任意命名，同名不同包也不会被当宿主。
 */
function findDshPackage(anchorPath) {
  let directory = anchorPath
  try {
    if (!statSync(anchorPath).isDirectory()) directory = dirname(anchorPath)
  } catch (_) {
    return null
  }
  for (let depth = 0; depth < ANCHOR_MAX_DEPTH; depth += 1) {
    const packageJson = join(directory, 'package.json')
    const manifest = readManifest(packageJson)
    if (manifest !== null && manifest.name === DSH_PACKAGE) return { root: directory, packageJson, manifest }
    const parent = dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  return null
}

/** 宿主包所在的 `node_modules`（npm 提升层）；布局异常时返回 null，调用方只信包内候选。 */
function dshInstallRoot(packageRoot) {
  const scope = dirname(packageRoot)
  const root = dirname(scope)
  return basename(scope) === '@deepseek-ai' && basename(root) === 'node_modules' ? root : null
}

/**
 * 用 Node 自身的解析规则找包：从 base（同为 manifest 路径）起，嵌套与提升布局都覆盖。
 * 结果必须落在本次锚定的安装树内，杜绝“同机另一套全局安装”被错误借用。
 */
function resolvePackage(packageName, base, allowedRoots, resolver = findPackageJSON) {
  if (typeof resolver !== 'function') return null
  try {
    const packageJson = resolver(packageName, base)
    if (typeof packageJson !== 'string') return null
    const root = dirname(packageJson)
    if (!allowedRoots.some((allowed) => containsPath(allowed, root))) return null
    const manifest = readManifest(packageJson)
    return manifest !== null && manifest.name === packageName ? { root, packageJson, manifest } : null
  } catch (_) {
    return null
  }
}

/** 老宿主没有 findPackageJSON，或它解析到安装树外时，按 Node 的 node_modules 上溯顺序找包。 */
function findPackageOnDisk(packageName, baseRoots, ceiling, allowedRoots) {
  const parts = packageName.split('/')
  for (const base of baseRoots) {
    if (typeof base !== 'string' || base === '') continue
    let directory = base
    for (let depth = 0; depth < ANCHOR_MAX_DEPTH * 2; depth += 1) {
      if (basename(directory) !== 'node_modules') {
        const packageJson = join(directory, 'node_modules', ...parts, 'package.json')
        const root = dirname(packageJson)
        if (allowedRoots.some((allowed) => containsPath(allowed, root))) {
          const manifest = readManifest(packageJson)
          if (manifest !== null && manifest.name === packageName) return { root, packageJson, manifest }
        }
      }
      if (ceiling !== null && directory === ceiling) break
      const parent = dirname(directory)
      if (parent === directory) break
      directory = parent
    }
  }
  return null
}

/**
 * 定位运行中宿主的 pi-ai 安装：以进程入口（或 `link:` 插件的宿主前缀）为锚点，
 * 先找该宿主的 `dsh-llm-pi-ai` 适配器，再从适配器所在模块解析 pi-ai——与 Node 对
 * 适配器 `import('@earendil-works/pi-ai')` 的解析一致（npm 提升/嵌套都命中）。
 *
 * 适配器缺席、适配器解析不到自己的 pi-ai、入口不属于任何 DSH 安装时一律返回 null：
 * 同一安装树里可能有与适配器不匹配的 pi-ai 副本，此时借 DSH manifest 的解析结果等于
 * 用错目录，宁可让调用方降级也不冒充目标版本。
 *
 * 锚点缺失或解析结果落在安装树外时同样返回 null；
 * 绝不回落到硬编码的全局目录（那会把同机另一套安装的目录冒充目标版本）。
 */
export function locatePiAiInstall(anchor, options = {}) {
  const entry = anchor === undefined ? process.argv[1] : anchor
  // 测试注入点：老宿主没有 module.findPackageJSON 时传 null 可强制走手工候选。
  const resolver = isPlainObject(options) && 'findPackageJSON' in options ? options.findPackageJSON : findPackageJSON
  const anchorPath = normalizeAnchor(entry)
  if (anchorPath === null) return null
  const dsh = findDshPackage(anchorPath)
  if (dsh === null) return null
  const installRoot = dshInstallRoot(dsh.root)
  const allowedRoots = installRoot === null ? [dsh.root] : [dsh.root, installRoot]
  // 上溯到安装前缀为止（node_modules 的父目录），绝不越过本次锚定的安装树。
  const ceiling = installRoot === null ? dsh.root : dirname(installRoot)
  const llmPiAi = resolvePackage(LLM_PI_AI_PACKAGE, dsh.packageJson, allowedRoots, resolver)
    ?? findPackageOnDisk(LLM_PI_AI_PACKAGE, [dsh.root], ceiling, allowedRoots)
  if (llmPiAi === null) return null
  // 只从适配器所在模块解析，绝不改从 DSH manifest 借另一份 pi-ai。
  let piAi = resolvePackage(PI_AI_PACKAGE, llmPiAi.packageJson, allowedRoots, resolver)
  if (piAi === null) piAi = findPackageOnDisk(PI_AI_PACKAGE, [llmPiAi.root], ceiling, allowedRoots)
  if (piAi === null) return null
  const dataDir = join(piAi.root, ...PI_AI_DATA_SUBPATH)
  try {
    if (!statSync(dataDir).isDirectory()) return null
  } catch (_) {
    return null
  }
  return {
    dataDir,
    packageJson: piAi.packageJson,
    version: typeof piAi.manifest.version === 'string' ? piAi.manifest.version : null,
    dshPackageJson: dsh.packageJson,
  }
}

/**
 * 运行中宿主实际使用的 pi-ai 数据目录（`dist/providers/data`）；定位不到返回 null。
 * 可传 anchor 供测试注入真实前缀入口；不传时以 `process.argv[1]` 为锚点。
 * 返回值只可能是本次锚定安装树内的目录，布局漂移或旧宿主无锚点时安全降级。
 */
export function locatePiAiDataDir(anchor, options) {
  const install = locatePiAiInstall(anchor, options)
  return install === null ? null : install.dataDir
}

/**
 * 定位本次锚定宿主的 `@deepseek-ai/dsh` 包清单；定位不到返回 null。
 * 保留此导出用于既有的目录消费者，语义已从“任意可解析位置”收紧为“运行入口所在的安装”。
 */
export function locateDshPackageJson(anchor) {
  const entry = anchor === undefined ? process.argv[1] : anchor
  const anchorPath = normalizeAnchor(entry)
  if (anchorPath === null) return null
  const dsh = findDshPackage(anchorPath)
  return dsh === null ? null : dsh.packageJson
}

/** 读取 pi-ai 内置目录；布局漂移、未安装或锚点不明时返回空索引（调用方降级，不判失败）。 */
export async function loadPiAiCatalog(options = {}) {
  const anchor = typeof options === 'string' ? options : isPlainObject(options) ? options.anchor : undefined
  const dataDir = locatePiAiDataDir(anchor)
  if (dataDir === null) return buildPiAiIndex({})
  try {
    const files = await readdir(dataDir)
    const texts = {}
    for (const file of files) {
      if (!file.endsWith('.json') || file.startsWith('.')) continue
      const channel = file.slice(0, -5)
      if (channel.includes('.bak')) continue
      try {
        texts[channel] = await readFile(join(dataDir, file), 'utf8')
      } catch (_) {
        // 单文件读取失败跳过，其余照常（部分目录可用优于整体失败）
      }
    }
    return buildPiAiIndex(texts)
  } catch (_) {
    return buildPiAiIndex({})
  }
}

/** 幂等目录缓存：pi-ai 目录（1 MB 上下、单次解析约 30 ms）只随 DSH 升级变化，
 *  进程内解析一次足够。失败不缓存（promise 归零），下一个消费者重试。
 *  宿主半与客户端半同包发布：DSH 就地升级后能力字段要等宿主重启才变，与本缓存口径一致。 */
export function createPiCatalogCache(loadCatalog) {
  let promise = null
  return () => {
    if (promise === null) {
      promise = Promise.resolve().then(loadCatalog).catch(() => {
        promise = null
        throw new Error('catalog-unavailable')
      })
    }
    return promise
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 公网护栏与在线发现
// ─────────────────────────────────────────────────────────────────────────────

const PRIVATE_IPV4_CIDRS = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['198.18.0.0', 15],
  ['192.0.2.0', 24], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]

function ipv4ToInt(address) {
  const parts = address.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const octet = Number(part)
    if (octet > 255) return null
    value = (value << 8) | octet
  }
  return value >>> 0
}

/** IPv4 保留段判定（每点分段按十进制解析，`0x`/前导零的十进制解释已在段正则里拒绝）。 */
export function isPrivateIpv4(address) {
  const value = ipv4ToInt(address)
  if (value === null) return false
  for (const [network, bits] of PRIVATE_IPV4_CIDRS) {
    const base = ipv4ToInt(network)
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
    if ((value & mask) === (base & mask)) return true
  }
  return false
}

/** 私网/保留地址判定（IPv4 段 + IPv6 回环/链路本地/唯一本地/组播/文档段）。 */
export function isPrivateIpAddress(address) {
  if (typeof address !== 'string' || address === '') return false
  const bare = address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address
  // IPv4 映射形态 ::ffff:1.2.3.4 按其 IPv4 部分判定
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(bare)
  if (mapped !== null) return isPrivateIpv4(mapped[1])
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(bare)) return isPrivateIpv4(bare)
  const lower = bare.toLowerCase()
  if (lower === '::1' || lower === '::') return true
  if (/^fe[89ab][0-9a-f]:/.test(lower)) return true
  if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true
  if (/^ff[0-9a-f]{2}:/.test(lower)) return true
  if (/^2001:db8:/.test(lower)) return true
  return false
}

/** 拒绝 DNS 解析到的私网/保留地址：任一解析结果落在保留段即整体拒绝（防 rebinding）。 */
export async function assertPublicHost(host) {
  const results = await modelsProbeLookup.impl(host, { all: true })
  const rows = Array.isArray(results) ? results : [results]
  if (rows.length === 0) throw new Error('probe-dns-empty')
  for (const row of rows) {
    const address = typeof row?.address === 'string' ? row.address : ''
    if (address === '' || isPrivateIpAddress(address)) throw new Error('probe-not-public')
  }
  return rows
}

/**
 * 在线发现的地址护栏（v0.43：任意公网 HTTPS，取消 pi-ai 白名单——白名单使任意中转网关
 * 无法在线发现）。SSRF 面由 HTTPS-only + 端口空或 443 + 拒 IP 字面量/模板 + DNS 保留段
 * 拒绝 + 钉住直连 IP 带 Host 头兜住。非公网/HTTP/非 443 地址仍允许保存与手填，只是禁在线发现。
 */
export function probeBaseURLCheck(baseURL) {
  let parsed
  try {
    parsed = new URL(typeof baseURL === 'string' ? baseURL.trim() : '')
  } catch (_) {
    return { ok: false, code: 'bad-base-url' }
  }
  if (parsed.protocol !== 'https:') return { ok: false, code: 'probe-insecure' }
  if (parsed.username !== '' || parsed.password !== '') return { ok: false, code: 'probe-credentials' }
  if (parsed.port !== '' && parsed.port !== '443') return { ok: false, code: 'probe-bad-port' }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  if (host === '' || host.includes('{')) return { ok: false, code: 'probe-bad-host' }
  // 拒 IP 字面量：钉住直连的前提是「域名 → DNS → 公网地址」，字面量绕过整条链。
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(bare) || bare.includes(':')) return { ok: false, code: 'probe-ip-literal' }
  return { ok: true, parsed, host }
}

/**
 * 取一次协议对应的模型列表（Anthropic 为 /v1/models）：DNS 全地址公网校验 → 钉住首个解析地址直连（带 Host 头，
 * 防 DNS rebinding）→ 不跟随重定向 → 10s 超时 → 传输 ≤4MB 且解压后 ≤8MB。
 * 列表解析产出 {id, name, contextWindow, maxTokens}，超长/重复 id 跳过不截断。
 */
export async function fetchModelsProbe(baseURL, apiKey, api = 'openai-completions', beforeRequest) {
  const controller = new AbortController()
  let timer
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => { reject(new Error('probe-timeout')); controller.abort() }, MODELS_PROBE_TIMEOUT_MS)
  })
  try { return await Promise.race([fetchModelsProbeBounded(baseURL, apiKey, api, controller.signal, beforeRequest), expired]) }
  finally { clearTimeout(timer) }
}

async function fetchModelsProbeBounded(baseURL, apiKey, api, deadline, beforeRequest) {
  if (!MODEL_CONFIG_DISCOVERY_PROTOCOLS.includes(api)) throw new Error('probe-protocol-unsupported')
  if (apiKey !== undefined && apiKey !== '' && !credentialValueValid(apiKey)) throw new Error('bad-key')
  const checked = probeBaseURLCheck(baseURL)
  if (!checked.ok) throw new Error(checked.code)
  const parsed = checked.parsed
  const addresses = await assertPublicHost(checked.host)
  if (deadline.aborted) throw new Error('probe-timeout')
  // Revocation must take effect before any key-bearing request leaves the process,
  // including while DNS resolution was awaiting. Failing closed on a missing/throwing
  // gate also covers callers that no longer possess a valid authorization.
  if (typeof beforeRequest === 'function') {
    let allowed = false
    try { allowed = (await beforeRequest()) === true } catch (_) { allowed = false }
    if (!allowed) throw new Error('probe-authorization-revoked')
  }
  const pinned = typeof addresses[0]?.address === 'string' ? addresses[0].address : ''
  if (pinned === '') throw new Error('probe-dns-empty')
  const basePath = parsed.pathname.replace(/\/+$/, '')
  const query = new URLSearchParams(parsed.search)
  if (api === 'anthropic-messages') query.set('limit', '1000')
  if (api === 'google-generative-ai') { query.set('pageSize', '1000'); query.delete('pageToken') }
  const listingPath = api === 'anthropic-messages' ? `${basePath.endsWith('/v1') ? basePath.slice(0, -3) : basePath}/v1/models` : `${basePath}/models`
  const path = `${listingPath}${query.size ? '?' + query.toString() : ''}`
  const headers = { host: parsed.hostname, accept: 'application/json', 'accept-encoding': 'identity' }
  if (api === 'anthropic-messages') {
    headers['anthropic-version'] = '2023-06-01'
    if (typeof apiKey === 'string' && apiKey !== '') headers['x-api-key'] = apiKey
  } else if (api === 'google-generative-ai') {
    if (typeof apiKey === 'string' && apiKey !== '') headers['x-goog-api-key'] = apiKey
  } else if (typeof apiKey === 'string' && apiKey !== '') headers.authorization = `Bearer ${apiKey}`
  const body = await new Promise((resolve, reject) => {
    const request = https.request(
      {
        host: pinned, port: 443, path, method: 'GET', headers, timeout: MODELS_PROBE_TIMEOUT_MS,
        // 证书按 Host 头校验的目标域名验证，直连 IP 不改变 TLS 身份。
        servername: parsed.hostname, signal: deadline,
      },
      (response) => {
        const status = response.statusCode ?? 0
        if (response.headers?.['content-encoding'] && response.headers['content-encoding'] !== 'identity') {
          request.destroy(); reject(new Error('probe-encoding-unsupported')); return
        }
        // 不跟随重定向：3xx 视为失败（拦 SSRF 跳板）。
        if (status >= 300 && status < 400) {
          request.destroy()
          reject(new Error(`probe-redirect:${status}`))
          return
        }
        if (status < 200 || status >= 300) {
          request.destroy()
          reject(new Error(`probe-status:${status}`))
          return
        }
        const chunks = []
        let received = 0
        response.on('data', (chunk) => {
          received += chunk.length
          if (received > MAX_MODELS_PROBE_BYTES) {
            request.destroy(new Error('probe-too-large'))
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
        response.on('error', reject)
      },
    )
    request.on('timeout', () => request.destroy(new Error('probe-timeout')))
    request.on('error', reject)
    request.end()
  })
  if (Buffer.byteLength(body, 'utf8') > MAX_MODELS_PROBE_INFLATED_BYTES) throw new Error('probe-too-large')
  return api === 'google-generative-ai' ? parseGeminiModelListing(body) : parseModelListing(body)
}

export function parseGeminiModelListing(body) {
  let payload
  try { payload = JSON.parse(body) } catch (_) { throw new Error('probe-bad-json') }
  if (!Array.isArray(payload?.models)) throw new Error('probe-bad-listing')
  const rows = []
  const seen = new Set()
  for (const entry of payload.models) {
    if (!isPlainObject(entry)) continue
    if (Array.isArray(entry.supportedGenerationMethods) && !entry.supportedGenerationMethods.includes('generateContent')) continue
    const id = typeof entry.name === 'string' ? entry.name.replace(/^models\//, '').trim() : ''
    if (!MODEL_ID_RE.test(id) || seen.has(id)) continue
    seen.add(id)
    const row = { id, name: typeof entry.displayName === 'string' && entry.displayName.trim() ? entry.displayName.trim().slice(0, 128) : id }
    if (Number.isSafeInteger(entry.inputTokenLimit) && entry.inputTokenLimit > 0) row.contextWindow = entry.inputTokenLimit
    if (Number.isSafeInteger(entry.outputTokenLimit) && entry.outputTokenLimit > 0) row.maxTokens = entry.outputTokenLimit
    rows.push(row)
  }
  return rows
}

/** {baseURL}/models 响应 → 规范化候选行（宽容各家字段名，id 必需）。 */
export function parseModelListing(body) {
  let payload
  try {
    payload = JSON.parse(body)
  } catch (_) {
    throw new Error('probe-bad-json')
  }
  const rows = Array.isArray(payload) ? payload
    : Array.isArray(payload?.data) ? payload.data
      : Array.isArray(payload?.models) ? payload.models
        : []
  const seen = new Set()
  const out = []
  for (const row of rows) {
    if (!isPlainObject(row)) continue
    const rawId = typeof row.id === 'string' ? row.id.trim() : typeof row.name === 'string' ? row.name.trim() : ''
    // 超长/重复 id 跳过而不截断：截断会造成前缀碰撞，把两个模型压成一个。
    if (rawId === '' || rawId.length > MAX_MODEL_ID_LENGTH || seen.has(rawId)) continue
    seen.add(rawId)
    const contextWindow = Number.isInteger(row.context_window) ? row.context_window
      : Number.isInteger(row.context_length) ? row.context_length
        : Number.isInteger(row.contextWindow) ? row.contextWindow : undefined
    const maxTokens = Number.isInteger(row.max_output_tokens) ? row.max_output_tokens
      : Number.isInteger(row.max_tokens) ? row.max_tokens
        : Number.isInteger(row.maxTokens) ? row.maxTokens : undefined
    const entry = { id: rawId }
    const displayName = typeof row.display_name === 'string' && row.display_name.trim() ? row.display_name : row.name
    if (typeof displayName === 'string' && displayName.trim() !== '') entry.name = displayName.trim().slice(0, 128)
    if (contextWindow !== undefined && contextWindow > 0) entry.contextWindow = contextWindow
    if (maxTokens !== undefined && maxTokens > 0) entry.maxTokens = maxTokens
    out.push(entry)
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// 写前自检
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 模型表全量自检（与 llm-pi-ai 的 assertServiceable 同向但更早失败，稳定错误码）。
 *
 * looseCapabilities：展示判定专用。内置渠道的能力字段由目录继承（官方 resolveRouteModels
 * 对缺失/空值回落目录 base），空值/null/省略都不构成「配置有误」；写路径一律严格。
 */
export function selfCheckModelsPatch(models, { looseCapabilities = false } = {}) {
  const errors = []
  if (!Array.isArray(models) || models.length === 0) return { ok: false, errors: ['empty-models'] }
  const seen = new Set()
  for (const [index, model] of models.entries()) {
    const label = `#${index + 1}`
    const id = model?.id
    if (typeof id !== 'string' || id.trim() === '' || id.length > MAX_MODEL_ID_LENGTH || !MODEL_ID_RE.test(id)) {
      errors.push(`${label}:${model?.id ?? ''}|bad-id`)
      continue
    }
    if (seen.has(id)) {
      errors.push(`${label}:${id}|duplicate`)
      continue
    }
    seen.add(id)
    if (model.name !== undefined && (typeof model.name !== 'string' || model.name.length > 128)) errors.push(`${label}:${id}|bad-name`)
    if (model.contextWindow !== undefined && (!Number.isInteger(model.contextWindow) || model.contextWindow <= 0)) errors.push(`${label}:${id}|bad-context`)
    if (model.maxTokens !== undefined && (!Number.isInteger(model.maxTokens) || model.maxTokens <= 0)) errors.push(`${label}:${id}|bad-max-tokens`)
    if (looseCapabilities) continue
    if (model.input !== undefined) {
      if (!Array.isArray(model.input) || model.input.length === 0 || model.input.some((mode) => mode !== 'text' && mode !== 'image')) {
        errors.push(`${label}:${id}|bad-input`)
      }
    }
    if (model.reasoningEfforts !== undefined && model.reasoningEfforts !== false) {
      const efforts = model.reasoningEfforts
      if (!isPlainObject(efforts)) {
        errors.push(`${label}:${id}|bad-efforts`)
      } else {
        let hasLevel = false
        for (const [level, wire] of Object.entries(efforts)) {
          if (!THINKING_LEVELS_SET.has(level)) {
            errors.push(`${label}:${id}|bad-efforts`)
            break
          }
          // off 宽容：null 或空串都表示「支持关闭、不发送参数」（schemastery 归一化可能给空串）。
          if (wire !== null && !(level === 'off' && wire === '')) {
            if (typeof wire !== 'string' || wire.length === 0) {
              errors.push(`${label}:${id}|bad-efforts`)
              break
            }
            if (level !== 'off') hasLevel = true
          }
        }
        if (!hasLevel) errors.push(`${label}:${id}|no-effort-level`)
      }
    }
  }
  if (models.length > MAX_MODELS_PROFILE_ROWS) errors.push('too-many-models')
  return { ok: errors.length === 0, errors }
}

// ─────────────────────────────────────────────────────────────────────────────
// 侧车仓库：providers / bindings / validations / undo / recovery
// ─────────────────────────────────────────────────────────────────────────────

export function emptyWorkbenchSidecar() {
  return { schemaVersion: WORKBENCH_SIDECAR_VERSION, providers: {}, removed: {}, bindings: {}, validations: {}, undo: {}, recovery: {} }
}

/** 侧车错误：message 用稳定 code（RPC 直接回传），code 用大写形式（宿主调用方判定）。 */
function workbenchSidecarError(code) {
  const error = new Error(code)
  error.code = code.toUpperCase().replaceAll('-', '_')
  return error
}

/** 读侧车：仅 ENOENT 视为空仓；非法 JSON/schemaVersion 不匹配/分区非对象/读取失败均拒绝，
 * 不能把损坏文件静默当成空仓，否则已禁用条目会被放行且后续写入覆盖旧快照。 */
export async function loadWorkbenchSidecar(dshHome) {
  let raw
  try {
    raw = JSON.parse(await readFile(join(dshHome, WORKBENCH_SIDECAR_FILE), 'utf8'))
  } catch (failure) {
    if (failure?.code === 'ENOENT') return emptyWorkbenchSidecar()
    throw workbenchSidecarError(failure instanceof SyntaxError ? 'workbench-sidecar-corrupt' : 'workbench-sidecar-unreadable')
  }
  if (!isPlainObject(raw) || raw.schemaVersion !== WORKBENCH_SIDECAR_VERSION) throw workbenchSidecarError('workbench-sidecar-corrupt')
  const restored = emptyWorkbenchSidecar()
  for (const key of ['providers', 'removed', 'bindings', 'validations', 'undo', 'recovery', 'disabledProviders', 'disabledModels']) {
    if (raw[key] === undefined) continue
    if (!isPlainObject(raw[key])) throw workbenchSidecarError('workbench-sidecar-corrupt')
    restored[key] = raw[key]
  }
  return restored
}

/** 0600 原子写（临时文件 + rename）；失败不留下半套状态。 */
export async function saveWorkbenchSidecar(dshHome, sidecar) {
  await writeJsonAtomic(join(dshHome, WORKBENCH_SIDECAR_FILE), { schemaVersion: WORKBENCH_SIDECAR_VERSION, ...sidecar })
}

/** 写串行化容器：所有分区写从同一内存快照复制、保存成功后才替换快照——并发写互不覆盖，
 * 保存失败时内存与磁盘保持一致（失败即抛，不产生半套状态）。 */
export function createWorkbenchStore(dshHome) {
  let state = null
  let writes = Promise.resolve()
  const load = async () => {
    if (state === null) state = await loadWorkbenchSidecar(dshHome)
    return state
  }
  const mutate = (work) => {
    const result = writes.then(async () => {
      const current = structuredClone(await load())
      const outcome = await work(current)
      await saveWorkbenchSidecar(dshHome, current)
      state = current
      return outcome
    })
    writes = result.then(() => undefined, () => undefined)
    return result
  }
  return { load, mutate }
}

export {
  WORKBENCH_SIDECAR_VERSION,
  WORKBENCH_SIDECAR_FILE,
  WORKBENCH_PLAN_TTL_MS,
  MODELS_PROBE_TIMEOUT_MS,
  MAX_MODELS_PROBE_BYTES,
  MAX_MODELS_PROBE_INFLATED_BYTES,
  MAX_MODELS_PROFILE_ROWS,
  MAX_MODEL_ID_LENGTH,
  THINKING_LEVELS_SET,
  MODELS_PROTOCOLS,
  MODELS_ROUTE_RE,
  MODELS_KEY_REF_RE,
  MODEL_ID_RE,
}
