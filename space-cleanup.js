// 空间清理：只读扫描 → 两段式计划/提交；pnpm store prune 走白名单子进程通道。
// 依赖显式注入（工厂解构名单即本模块完整依赖面）。路径白名单写死在本文件，浏览器只回传条目 id：
// 每个目标在计划与提交时都按同一规则重新解析，realpath 后必须仍在允许根下，符号链接一律不跟随。
// 规格与验收：docs/planning/space-cleanup.md。

import { createHash, randomUUID } from 'node:crypto'
import { lstat, readdir, readFile, realpath, unlink, rmdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep, dirname } from 'node:path'
import { COMMITTED_RESTORE_PREFIX, RESTORE_PLAN_ID_RE } from './backup-integrity.js'
import { pluginStorage } from './plugin-storage.js'
import { scanSystemSpace } from './project-space.js'

const PLAN_TTL_MS = 5 * 60 * 1000
const MAX_PLAN_ITEMS = 32
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const AGE = Object.freeze({ restorePlan: HOUR, cacheFile: DAY, log: 30 * DAY, tmpEntry: DAY, sharedEntry: 7 * DAY, repoCopy: HOUR })
const WALK_CONCURRENCY = 64
const PACKAGE_JSON_MAX_BYTES = 64 * 1024

const GROUP_ORDER = ['residue', 'store', 'cache', 'thirdparty', 'tmp']
const ITEM_GROUP = Object.freeze({
  'restore-plan-orphans': 'residue',
  'projcache-orphans': 'residue',
  'modelsdev-cache': 'residue',
  'dsh-cache': 'residue',
  'startup-logs': 'residue',
  'plugin-manager-logs': 'residue',
  'pnpm-store-prune': 'store',
  'projcache-all': 'cache',
  'market-catalog-served': 'thirdparty',
  'market-discovery-legacy': 'thirdparty',
  'market-logs': 'thirdparty',
  'tmp-repo-copies': 'tmp',
  'tmp-script-residue': 'tmp',
})
// 独立深度分析可选的额外清理项：不进入普通扫描，只能由固定 ID 显式探查和选择。
const EXTRA_ITEMS = Object.freeze({
  'ssh-history:30': Object.freeze({ kind: 'ssh', retentionDays: 30 }),
  'ssh-history:60': Object.freeze({ kind: 'ssh', retentionDays: 60 }),
  'ssh-history:90': Object.freeze({ kind: 'ssh', retentionDays: 90 }),
  'skin-backup': Object.freeze({ kind: 'skin' }),
})
const EXTRA_ITEM_IDS = Object.freeze(Object.keys(EXTRA_ITEMS))
const SSH_FILE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/
const SESSION_META_MAX_BYTES = 64 * 1024
// 多个 store 时按 storeDir 排序编号：第二个起用 `:2`、`:3`……（与 `:1` 不并存，避免两套写法）。
const PRUNE_ID_RE = /^pnpm-store-prune(?::([2-9]|\d{2,}))$/

// 本仓库脚本在 OS 临时目录的真实命名空间（证据：docs/research/tmp-residue-patterns.md §1/§3）。
// 每条：[形状正则, 期望类型, 年龄键]。`tmp.*`、`dsh-acp-*`、`dsh-workspace-changes-*`、`dsh-spill-*`、
// `dsh-subprocess-*` 等绝不在此列：前缀归属他项目或 DSH 运行期。
const TMP_DIR_PATTERNS = [
  [/^dshsvc-[a-z0-9-]+-(?:\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z|\d{13})$/, 'dir', 'tmpEntry'],
  [/^npm-cache-dshsvc$/, 'dir', 'sharedEntry'],
  [/^wb-chain-[A-Za-z0-9]{6}$/, 'dir', 'tmpEntry'],
  [/^wb-verify-[A-Za-z0-9]{6}$/, 'dir', 'tmpEntry'],
  [/^dsh-issue-2(?:-delete)?-[A-Za-z0-9]{8}$/, 'dir', 'tmpEntry'],
]
const TMP_FILE_PATTERNS = [
  [/^editor-interactions-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.(?:json|png)$/, 'tmpEntry'],
  [/^verify-session-tool-fold-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.json$/, 'tmpEntry'],
  [/^session-tool-fold-(?:collapsed|expanded|crafted)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.png$/, 'tmpEntry'],
]
// 五个脚本共享的输出目录：只删其中陈旧文件，目录本身保留（可能仍被下一次运行复用）。
const SHARED_VERIFY_DIR = 'dsh-service-verify'

const PROJCACHE_DIR = join('storages', 'session_projcache', 'sessions')
const MARKET_DISCOVERY_FILES = ['discovery-compatibility-v1.json', 'discovery-github-compatibility-v1.json']
// dshmarket 的 state/pending/telemetry/journal 不在白名单：用户偏好、修复意图、隐私开关、现行索引。
const MARKET_LOG_FILES = ['log.ndjson', 'drain.ndjson']

function isKnownItemId(id) {
  return typeof id === 'string' && (Object.hasOwn(ITEM_GROUP, id) || PRUNE_ID_RE.test(id))
}

function isExtraItemId(id) {
  return typeof id === 'string' && Object.hasOwn(EXTRA_ITEMS, id)
}

function safeSessionId(value) {
  return String(value).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 96)
}

async function canonical(path) {
  try { return await realpath(path) === resolve(path) } catch { return false }
}

/** 递归测量：只计常规文件；符号链接既不计也不跟随；不可读条目跳过。返回逐文件记录供删除阶段复核。 */
async function measureTree(root, strict = false) {
  const files = []
  let bytes = 0
  const queue = [root]
  while (queue.length) {
    await Promise.all(queue.splice(-WALK_CONCURRENCY).map(async (path) => {
      let info
      try { info = await lstat(path) } catch (error) { if (strict) throw error; return }
      if (info.isSymbolicLink()) {
        if (strict) throw new Error('item-changed')
        return
      }
      if (info.isDirectory()) {
        let entries
        try { entries = await readdir(path, { withFileTypes: true }) } catch (error) { if (strict) throw error; return }
        for (const entry of entries) queue.push(join(path, entry.name))
        return
      }
      if (!info.isFile()) { if (strict) throw new Error('item-changed'); return }
      bytes += info.size
      files.push({ path, size: info.size, mtimeMs: info.mtimeMs, nlink: info.nlink, ino: info.ino, ctimeMs: info.ctimeMs })
    }))
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return { bytes, count: files.length, files }
}

async function listDirectories(path) {
  try {
    const entries = await readdir(path, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink()).map((entry) => entry.name).sort()
  } catch (_) {
    return []
  }
}

async function readRegularFileInfo(path) {
  try {
    const info = await lstat(path)
    return info.isFile() && !info.isSymbolicLink() ? info : null
  } catch (_) {
    return null
  }
}

async function pathExists(path) {
  try { await lstat(path); return true } catch (error) { return error.code !== 'ENOENT' }
}

/** realpath 后断言 target 仍在 root 下（root 自身不算）；任何一个解析失败都按越界处理。 */
async function assertInside(target, root) {
  const [targetReal, rootReal] = await Promise.all([realpath(target), realpath(root)])
  if (targetReal !== resolve(target) || !targetReal.startsWith(rootReal + sep)) throw new Error('item-changed')
  return targetReal
}

function displayOf(path, { dshHome, dshHomeLabel, tmpDir }) {
  if (path === dshHome || path.startsWith(dshHome + sep)) return dshHomeLabel + path.slice(dshHome.length)
  if (path === tmpDir || path.startsWith(tmpDir + sep)) return '$TMPDIR' + path.slice(tmpDir.length)
  return path
}

/**
 * @param {object} options
 * @param {object} options.ctx 宿主 Context（只经 ctx.get('subprocess') 取子进程服务）。
 * @param {string} options.dshHome 已解析的 Harness home。
 * @param {string} options.loadedPluginDir 本插件的加载目录（/tmp 副本排除用）。
 * @param {() => Set<string>} options.activeRestoreStaging 本进程恢复暂存目录集合。
 * @param {(ctx: object) => { hasActive: boolean }} options.collectActiveWork 活动工作探测。
 * @param {(ctx: object, argv: string[]) => Promise<{ exitCode: number, signal: string|null, stdout: string, stderr: string }>} options.runCommandResult 白名单命令执行器。
 * @param {string} options.pluginPackage 本插件包名（/tmp 仓库副本按 package.json.name 内容验证）。
 */
function createSpaceCleanup({ ctx, dshHome, loadedPluginDir, activeRestoreStaging, collectActiveWork, runCommandResult, pluginPackage, now = Date.now, tmpDir = tmpdir(), homeDir = homedir() }) {
  const dshHomeLabel = resolve(dshHome) === join(homeDir, '.dsh') ? '~/.dsh' : '$DSH_HOME'
  const display = (path) => displayOf(path, { dshHome, dshHomeLabel, tmpDir })
  const extraDisplay = (path) => {
    if (path === dshHome || path.startsWith(dshHome + sep)) return display(path)
    if (path === homeDir || path.startsWith(homeDir + sep)) return '~' + path.slice(homeDir.length)
    return path
  }
  const plans = new Map()

  // ── 各条目扫描：返回内部条目 { id, group, kind, bytes, count, detail, targets|storeDir, allowedRoot, requiresIdle? } ──

  async function scanRestorePlanOrphans() {
    const backupsDir = join(dshHome, 'backups')
    if (!await canonical(backupsDir) || await pathExists(join(dshHome, 'dsh-service-restore-journal.json'))) return null
    const active = activeRestoreStaging()
    const targets = []
    let bytes = 0
    let count = 0
    let oldestMs = null
    let entries
    try { entries = await readdir(backupsDir, { withFileTypes: true }) } catch (_) { return null }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      const match = /^\.restore-(plan)-(.+)$/.exec(entry.name)
      if (match === null || !RESTORE_PLAN_ID_RE.test(match[2])) continue
      const dir = join(backupsDir, entry.name)
      if (active.has(dir)) continue
      if (await pathExists(join(backupsDir, `.restore-rollback-${match[2]}`))) continue
      if (await pathExists(join(dshHome, `${COMMITTED_RESTORE_PREFIX}${match[2]}`))) continue
      const dirInfo = await lstat(dir).catch(() => null)
      if (dirInfo === null || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) continue
      if (now() - dirInfo.mtimeMs < AGE.restorePlan) continue
      const measured = await measureTree(dir)
      bytes += measured.bytes
      count += measured.count
      oldestMs = oldestMs === null ? dirInfo.mtimeMs : Math.min(oldestMs, dirInfo.mtimeMs)
      for (const file of measured.files) targets.push({ path: file.path, kind: 'file', size: file.size })
    }
    if (targets.length === 0) return null
    return {
      id: 'restore-plan-orphans', group: 'residue', kind: 'files', bytes, count, targets, allowedRoot: dshHome,
      detail: { displayPath: display(backupsDir), directories: new Set(targets.map(t => t.path.slice(backupsDir.length + 1).split(sep)[0])).size, oldestAgeHours: Math.max(0, Math.floor((now() - oldestMs) / HOUR)) },
    }
  }

  async function scanProjcache() {
    const projcacheDir = join(dshHome, PROJCACHE_DIR)
    const sessionsDir = join(dshHome, 'sessions')
    if (!await canonical(projcacheDir) || !await canonical(sessionsDir)) return null
    let files
    try { files = await readdir(projcacheDir, { withFileTypes: true }) } catch (_) { return null }
    const live = new Set()
    try {
      for (const workspace of await readdir(sessionsDir, { withFileTypes: true })) {
        if (workspace.isSymbolicLink()) return null
        if (!workspace.isDirectory()) continue
        for (const name of await readdir(join(sessionsDir, workspace.name))) live.add(name)
      }
    } catch { return null }
    const all = []
    const orphans = []
    for (const entry of files) {
      if (!entry.isFile() || !/^[a-zA-Z0-9-]+\.json$/.test(entry.name)) continue
      const info = await readRegularFileInfo(join(projcacheDir, entry.name))
      if (info === null) continue
      const record = { path: join(projcacheDir, entry.name), kind: 'file', size: info.size }
      all.push(record)
      if (!live.has(entry.name.slice(0, -'.json'.length))) orphans.push(record)
    }
    const detail = { displayPath: display(projcacheDir), total: all.length, live: live.size }
    const orphanBytes = orphans.reduce((sum, item) => sum + item.size, 0)
    return {
      orphan: orphans.length === 0 ? null : {
        id: 'projcache-orphans', group: 'residue', kind: 'files', bytes: orphanBytes, count: orphans.length, targets: orphans, allowedRoot: dshHome,
        detail: { ...detail, orphans: orphans.length },
      },
      all: all.length === 0 ? null : {
        id: 'projcache-all', group: 'cache', kind: 'files', bytes: all.reduce((sum, item) => sum + item.size, 0), count: all.length, targets: all, allowedRoot: dshHome, requiresIdle: true,
        detail,
      },
    }
  }

  async function scanModelsdev() {
    const path = join(dshHome, 'dsh-service-modelsdev.json')
    const info = await readRegularFileInfo(path)
    if (info === null) return null
    return { id: 'modelsdev-cache', group: 'residue', kind: 'files', bytes: info.size, count: 1, targets: [{ path, kind: 'file', size: info.size }], allowedRoot: dshHome, detail: { displayPath: display(path) } }
  }

  async function scanDshCache() {
    const cacheDir = join(dshHome, 'cache', 'attachments', 'request-images')
    if (!await canonical(cacheDir)) return null
    const measured = await measureTree(cacheDir)
    const targets = measured.files.filter((file) => now() - file.mtimeMs >= AGE.cacheFile).map((file) => ({ path: file.path, kind: 'file', size: file.size }))
    if (targets.length === 0) return null
    const bytes = targets.reduce((sum, item) => sum + item.size, 0)
    return { id: 'dsh-cache', group: 'residue', kind: 'files', bytes, count: targets.length, targets, allowedRoot: dshHome, detail: { displayPath: display(cacheDir), skipped: measured.count - targets.length } }
  }

  async function scanStartupLogs() {
    const logsDir = join(dshHome, 'logs')
    if (!await canonical(logsDir)) return null
    let entries
    try { entries = await readdir(logsDir, { withFileTypes: true }) } catch (_) { return null }
    const targets = []
    for (const entry of entries) {
      if (!entry.isFile() || !/^startup-.*\.log$/.test(entry.name)) continue
      const info = await readRegularFileInfo(join(logsDir, entry.name))
      if (info === null || now() - info.mtimeMs < AGE.log) continue
      targets.push({ path: join(logsDir, entry.name), kind: 'file', size: info.size })
    }
    if (targets.length === 0) return null
    const bytes = targets.reduce((sum, item) => sum + item.size, 0)
    return { id: 'startup-logs', group: 'residue', kind: 'files', bytes, count: targets.length, targets, allowedRoot: dshHome, detail: { displayPath: display(logsDir), retentionDays: AGE.log / DAY } }
  }

  async function profileDirectories() {
    const root = join(dshHome, 'profiles')
    return await canonical(root) ? (await listDirectories(root)).filter(name => name !== 'node_modules') : []
  }

  async function scanPluginManagerLogs(warnings) {
    const targets = []
    let profileCount = 0
    for (const profile of await profileDirectories()) {
      const managerDir = join(dshHome, 'profiles', profile, '.plugin-manager')
      if (!await canonical(managerDir)) continue
      if (await pathExists(join(managerDir, 'run.json'))) {
        warnings.push({ code: 'profile-busy', profile })
        continue
      }
      const measured = await measureTree(join(managerDir, 'logs'))
      const stale = measured.files.filter((file) => now() - file.mtimeMs >= AGE.log).map((file) => ({ path: file.path, kind: 'file', size: file.size }))
      if (stale.length === 0) continue
      profileCount += 1
      targets.push(...stale)
    }
    if (targets.length === 0) return null
    const bytes = targets.reduce((sum, item) => sum + item.size, 0)
    return { id: 'plugin-manager-logs', group: 'residue', kind: 'files', bytes, count: targets.length, targets, allowedRoot: dshHome, detail: { displayPath: display(join(dshHome, 'profiles')), profiles: profileCount, retentionDays: AGE.log / DAY } }
  }

  /** store 事实源：各 profile 的 node_modules/.modules.yaml（pnpm 写入的 JSON）；解析失败只告警不猜。 */
  async function discoverStores(warnings) {
    const stores = new Map()
    for (const profile of await profileDirectories()) {
      const modulesFile = join(dshHome, 'profiles', profile, 'node_modules', '.modules.yaml')
      if (!await canonical(modulesFile) || !await readRegularFileInfo(modulesFile)) continue
      let raw
      try { raw = await readFile(modulesFile, 'utf8') } catch (_) { continue }
      let parsed
      try { parsed = JSON.parse(raw) } catch (_) {
        warnings.push({ code: 'store-unreadable', profile })
        continue
      }
      const storeDir = typeof parsed?.storeDir === 'string' && resolve(parsed.storeDir) === parsed.storeDir ? parsed.storeDir : null
      if (storeDir !== join(dshHome, '.pnpm-store', 'v11') || !await canonical(storeDir) || !await canonical(join(storeDir, 'files'))) {
        warnings.push({ code: 'store-unreadable', profile })
        continue
      }
      if (!stores.has(storeDir)) stores.set(storeDir, [])
      stores.get(storeDir).push(profile)
    }
    return [...stores.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([storeDir, profiles], index) => ({ storeDir, profiles, index }))
  }

  async function scanStores(warnings) {
    const items = []
    for (const store of await discoverStores(warnings)) {
      let reclaim
      try { reclaim = await measureStoreReclaim(store.storeDir) } catch {
        warnings.push({ code: 'store-unreadable', profile: store.profiles.join(', ') })
        continue
      }
      const { orphanBytes, tmpBytes, orphanFiles, referencedBytes } = reclaim
      const bytes = orphanBytes + tmpBytes
      if (bytes === 0) continue
      const id = store.index === 0 ? 'pnpm-store-prune' : `pnpm-store-prune:${store.index + 1}`
      items.push({
        id, group: 'store', kind: 'pnpm-prune', bytes, count: reclaim.count, storeDir: store.storeDir, allowedRoot: store.storeDir,
        profiles: store.profiles,
        signature: reclaim.signature,
        detail: {
          displayPath: display(store.storeDir),
          orphanBytes, orphanFiles,
          referencedBytes,
          tmpBytes,
          profiles: store.profiles.join(', '),
        },
      })
    }
    return items
  }

  /** pnpm 同一裁决规则：`files/` 下 nlink==1 的文件是孤儿（pnpm 的 prune() 原样 unlink）；`tmp/` 整目录计入。 */
  async function measureStoreReclaim(storeDir) {
    if (!await canonical(storeDir)) throw new Error('item-changed')
    for (const entry of await readdir(storeDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || entry.name === 'links') throw new Error('item-changed')
    }
    const files = await measureTree(join(storeDir, 'files'), true)
    const tmpPath = join(storeDir, 'tmp')
    const tmp = await pathExists(tmpPath) ? await measureTree(tmpPath, true) : { bytes: 0, count: 0, files: [] }
    const signature = createHash('sha256').update(JSON.stringify([files.files, tmp.files])).digest('hex')
    const orphanFiles = files.files.filter((file) => file.nlink === 1)
    const orphanBytes = orphanFiles.reduce((sum, file) => sum + file.size, 0)
    return { signature, orphanBytes, orphanFiles: orphanFiles.length, referencedBytes: files.bytes - orphanBytes, tmpBytes: tmp.bytes, count: orphanFiles.length + tmp.count }
  }

  async function scanMarket() {
    const items = []
    const servedDir = join(dshHome, 'dsh-market', 'catalog-served', 'v1')
    const servedInfo = await lstat(servedDir).catch(() => null)
    if (servedInfo?.isDirectory() && await canonical(servedDir)) {
      const targets = []
      for (const name of await readdir(servedDir)) {
        if (!/^[a-f0-9]{16}\.json$/.test(name)) continue
        const path = join(servedDir, name)
        const info = await readRegularFileInfo(path)
        if (info) targets.push({ path, kind: 'file', size: info.size })
      }
      if (targets.length) items.push({ id: 'market-catalog-served', group: 'thirdparty', kind: 'files', bytes: targets.reduce((n, t) => n + t.size, 0), count: targets.length, targets, allowedRoot: dshHome, detail: { displayPath: display(servedDir), plugin: 'dshmarket' } })
    }
    const legacy = []
    const logs = []
    for (const profile of await profileDirectories()) {
      const marketDir = join(dshHome, 'profiles', profile, '.dsh-market')
      if (!await canonical(marketDir)) continue
      for (const name of MARKET_DISCOVERY_FILES) {
        const info = await readRegularFileInfo(join(marketDir, name))
        if (info !== null) legacy.push({ path: join(marketDir, name), kind: 'file', size: info.size })
      }
      for (const name of MARKET_LOG_FILES) {
        const info = await readRegularFileInfo(join(marketDir, name))
        if (info !== null) logs.push({ path: join(marketDir, name), kind: 'file', size: info.size })
      }
    }
    const sum = (list) => list.reduce((total, item) => total + item.size, 0)
    if (legacy.length > 0) items.push({ id: 'market-discovery-legacy', group: 'thirdparty', kind: 'files', bytes: sum(legacy), count: legacy.length, targets: legacy, allowedRoot: dshHome, detail: { displayPath: display(join(dshHome, 'profiles')), files: legacy.length, plugin: 'dshmarket' } })
    if (logs.length > 0) items.push({ id: 'market-logs', group: 'thirdparty', kind: 'files', bytes: sum(logs), count: logs.length, targets: logs, allowedRoot: dshHome, detail: { displayPath: display(join(dshHome, 'profiles')), files: logs.length, plugin: 'dshmarket' } })
    return items
  }

  // SSH 插件把会话记录保存在系统用户目录下（默认 ~/.dsh/ssh-ops-logs）。
  // 只有成对的元数据与日志文件都完整、元数据证明会话已结束且超过保留期时才列为候选。
  async function scanSshHistory(retentionDays) {
    const logsDir = join(homeDir, '.dsh', 'ssh-ops-logs')
    if (!await canonical(logsDir)) return null
    const dirInfo = await lstat(logsDir).catch(() => null)
    if (dirInfo === null || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) return null
    let entries
    try { entries = await readdir(logsDir, { withFileTypes: true }) } catch (_) { return null }
    const names = new Set(entries.map((entry) => entry.name))
    const bases = []
    for (const name of names) {
      const match = /^(.+)\.json$/.exec(name)
      if (match === null || !SSH_FILE_ID_RE.test(match[1]) || !names.has(match[1] + '.log')) continue
      bases.push(match[1])
    }
    bases.sort()
    const targets = []
    const files = []
    let bytes = 0
    for (const base of bases) {
      const metaPath = join(logsDir, base + '.json')
      const logPath = join(logsDir, base + '.log')
      const metaInfo = await readRegularFileInfo(metaPath)
      const logInfo = await readRegularFileInfo(logPath)
      if (metaInfo === null || logInfo === null || metaInfo.size > SESSION_META_MAX_BYTES) continue
      if (metaInfo.nlink !== 1 || logInfo.nlink !== 1) continue
      if (!await canonical(metaPath) || !await canonical(logPath)) continue
      let meta
      try { meta = JSON.parse(await readFile(metaPath, 'utf8')) } catch (_) { continue }
      // 元数据的 sessionId 经插件同一规则映射后必须指向这个文件名；不把正文或原始值带回界面。
      if (typeof meta?.sessionId !== 'string' || meta.sessionId.length === 0 || meta.sessionId.length > 512) continue
      if (safeSessionId(meta.sessionId) !== base) continue
      // endedAt 为 null、缺失或不可解析都可能是进行中的会话或损坏记录，一律不删。
      if (typeof meta.endedAt !== 'string' || meta.endedAt === '') continue
      const endedAt = Date.parse(meta.endedAt)
      if (!Number.isFinite(endedAt) || now() - endedAt < retentionDays * DAY) continue
      targets.push({ path: metaPath, kind: 'file', size: metaInfo.size }, { path: logPath, kind: 'file', size: logInfo.size })
      files.push(base + '.json', base + '.log')
      bytes += metaInfo.size + logInfo.size
    }
    if (targets.length === 0) return null
    return {
      id: `ssh-history:${retentionDays}`, group: 'extra', kind: 'files', bytes, count: targets.length, targets,
      allowedRoot: logsDir,
      detail: { displayPath: extraDisplay(logsDir), files, retentionDays },
    }
  }

  // 旧皮肤备份只有在当前皮肤配置仍完整存在时才可删除；当前配置本身绝不进入目标列表。
  async function scanSkinBackup() {
    const currentPath = join(dshHome, 'dream-skin.json')
    const backupPath = join(dshHome, 'dream-skin.json.bak')
    const current = await readRegularFileInfo(currentPath)
    const backup = await readRegularFileInfo(backupPath)
    if (current === null || backup === null) return null
    if (backup.nlink !== 1 || current.size === 0 || current.size > 16 * 1024 * 1024) return null
    if (!await canonical(currentPath) || !await canonical(backupPath)) return null
    try {
      const settings = JSON.parse(await readFile(currentPath, 'utf8'))
      if (!settings || typeof settings !== 'object' || Array.isArray(settings) || !Object.keys(settings).length) return null
    } catch { return null }
    return {
      id: 'skin-backup', group: 'extra', kind: 'files', bytes: backup.size, count: 1,
      targets: [{ path: backupPath, kind: 'file', size: backup.size }],
      allowedRoot: dshHome,
      detail: { displayPath: display(backupPath), files: ['dream-skin.json.bak'] },
    }
  }

  async function extraInternal(ids) {
    const wanted = new Set(ids)
    const items = []
    for (const id of EXTRA_ITEM_IDS) {
      if (!wanted.has(id)) continue
      const spec = EXTRA_ITEMS[id]
      const item = spec.kind === 'ssh' ? await scanSshHistory(spec.retentionDays) : await scanSkinBackup()
      if (item !== null) items.push(item)
    }
    return items
  }

  /** 显式探查额外清理项；仅返回已核实的公开条目，不含目标路径或任何文件内容。 */
  async function extra(ids) {
    if (!Array.isArray(ids)) throw new Error('cleanup-nothing-selected')
    if (ids.length > MAX_PLAN_ITEMS) throw new Error('cleanup-too-many-items')
    const unique = [...new Set(ids)]
    for (const id of unique) if (!isExtraItemId(id)) throw new Error('cleanup-unknown-item')
    return (await extraInternal(unique)).map(publicItem)
  }

  async function scanTmp() {
    let entries
    try { entries = await readdir(tmpDir, { withFileTypes: true }) } catch (_) { return { copies: null, residue: null } }
    const excluded = new Set()
    for (const candidate of [loadedPluginDir, process.cwd()]) {
      try { excluded.add(await realpath(candidate)) } catch (_) {}
    }
    const copies = []
    const residue = []
    for (const entry of entries) {
      const path = join(tmpDir, entry.name)
      const isDir = entry.isDirectory() && !entry.isSymbolicLink()
      const isFile = entry.isFile() && !entry.isSymbolicLink()
      if (isDir) {
        // 仓库副本按内容验证：顶层 package.json.name 必须等于本插件包名；不按前缀猜。
        const name = await readPackageName(path)
        if (name === pluginPackage) {
          let real
          try { real = await realpath(path) } catch (_) { continue }
          if (excluded.has(real)) continue
          const info = await lstat(path).catch(() => null)
          if (info === null || now() - info.mtimeMs < AGE.repoCopy) continue
          copies.push(path)
          continue
        }
      }
      const dirRule = isDir ? TMP_DIR_PATTERNS.find(([pattern]) => pattern.test(entry.name)) : undefined
      if (dirRule !== undefined) {
        const info = await lstat(path).catch(() => null)
        if (info !== null && now() - info.mtimeMs >= AGE[dirRule[2]]) residue.push({ path, kind: 'dir' })
        continue
      }
      if (entry.name === SHARED_VERIFY_DIR && isDir) {
        const measured = await measureTree(path)
        for (const file of measured.files) {
          if (now() - file.mtimeMs >= AGE.sharedEntry) residue.push({ path: file.path, kind: 'file' })
        }
        continue
      }
      if (isFile && TMP_FILE_PATTERNS.some(([pattern]) => pattern.test(entry.name))) {
        const info = await lstat(path).catch(() => null)
        if (info !== null && now() - info.mtimeMs >= AGE.tmpEntry) residue.push({ path, kind: 'file' })
      }
    }
    return { copies: copies.length === 0 ? null : copies, residue: residue.length === 0 ? null : residue }
  }

  async function readPackageName(dir) {
    try {
      const file = join(dir, 'package.json')
      const info = await lstat(file)
      if (!info.isFile() || info.size > PACKAGE_JSON_MAX_BYTES) return null
      return JSON.parse(await readFile(file, 'utf8'))?.name ?? null
    } catch (_) {
      return null
    }
  }

  async function measureTargets(targets) {
    let bytes = 0
    let count = 0
    for (const target of targets) {
      if (target.kind === 'file') {
        const info = await lstat(target.path).catch(() => null)
        if (info === null || !info.isFile() || info.isSymbolicLink()) continue
        bytes += info.size
        count += 1
      } else {
        const measured = await measureTree(target.path)
        bytes += measured.bytes
        count += measured.count
      }
    }
    return { bytes, count }
  }

  async function scanInternal(includeTmp = true) {
    const warnings = []
    const items = []
    const push = (item) => { if (item !== null) items.push(item) }
    push(await scanRestorePlanOrphans())
    const projcache = await scanProjcache()
    if (projcache !== null) {
      push(projcache.orphan)
      push(projcache.all)
    }
    push(await scanModelsdev())
    push(await scanDshCache())
    push(await scanStartupLogs())
    push(await scanPluginManagerLogs(warnings))
    for (const item of await scanStores(warnings)) items.push(item)
    for (const item of await scanMarket()) items.push(item)
    const tmp = includeTmp ? await scanTmp() : { copies: null, residue: null }
    if (tmp.copies !== null) {
      const targets = tmp.copies.map((path) => ({ path, kind: 'dir' }))
      const measured = await measureTargets(targets)
      push({ id: 'tmp-repo-copies', group: 'tmp', kind: 'files', bytes: measured.bytes, count: measured.count, targets, allowedRoot: tmpDir, detail: { displayPath: display(tmpDir), directories: targets.length } })
    }
    if (tmp.residue !== null) {
      const measured = await measureTargets(tmp.residue)
      push({ id: 'tmp-script-residue', group: 'tmp', kind: 'files', bytes: measured.bytes, count: measured.count, targets: tmp.residue, allowedRoot: tmpDir, detail: { displayPath: display(tmpDir), entries: tmp.residue.length } })
    }
    items.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || Object.keys(ITEM_GROUP).indexOf(a.id.replace(/:\d+$/, '')) - Object.keys(ITEM_GROUP).indexOf(b.id.replace(/:\d+$/, '')))
    // 可用性在扫描期先给一次（例如正在安装插件），计划期再按同一规则重判。
    for (const item of items) {
      const reason = await unavailableReason(item, warnings)
      if (reason !== null) { item.available = false; item.unavailableReason = reason }
    }
    return { items, warnings }
  }

  async function unavailableReason(item, warnings) {
    if (item.group === 'tmp') return 'scan-only'
    if (item.requiresIdle === true && collectActiveWork(ctx).hasActive) return 'active-work'
    if (item.kind === 'pnpm-prune') {
      if (collectActiveWork(ctx).hasActive) return 'active-work'
      // 首次安装时可能还没有 .modules.yaml，保守检查所有 profile。
      for (const profile of await profileDirectories()) {
        if (await pathExists(join(dshHome, 'profiles', profile, '.plugin-manager', 'run.json'))) {
          warnings.push({ code: 'profile-busy', profile })
          return 'plugin-operation-running'
        }
      }
      if (await resolvePnpm() === null) return 'pnpm-missing'
    }
    return null
  }

  async function resolvePnpm() {
    const subprocess = ctx.get('subprocess')
    if (subprocess === undefined) return null
    try { return await subprocess.resolveExecutable('pnpm') } catch (_) { return null }
  }

  function publicItem(item) {
    const { id, group, kind, bytes, count, detail, available, unavailableReason } = item
    const path = item.storeDir ?? item.targets?.[0]?.path
    const inHome = typeof path === 'string' && path.startsWith(dshHome + sep) && group !== 'tmp'
    const folder = inHome ? path.slice(dshHome.length + 1).split(sep)[0] : null
    return { id, group, kind, bytes, count, detail, folder, available: available !== false, ...(unavailableReason !== undefined ? { unavailableReason } : {}) }
  }

  const lifecycle = new AbortController()
  let scanning
  async function collectScan() {
    const scannedAt = new Date(now()).toISOString()
    const [{ items, warnings }, system] = await Promise.all([scanInternal(), scanSystemSpace(dshHome, lifecycle.signal).catch(() => null)])
    const plugins = await pluginStorage(dshHome, await profileDirectories(), items, homeDir)
    return { scannedAt, items: items.map(publicItem), warnings, plugins, system }
  }
  function scan() {
    scanning ??= collectScan().finally(() => { scanning = null })
    return scanning
  }

  function validateIds(payload) {
    const ids = payload?.ids
    if (!Array.isArray(ids)) throw new Error('cleanup-nothing-selected')
    if (ids.length > MAX_PLAN_ITEMS) throw new Error('cleanup-too-many-items')
    const unique = [...new Set(ids)]
    if (unique.length === 0) throw new Error('cleanup-nothing-selected')
    for (const id of unique) if (!isKnownItemId(id) && !isExtraItemId(id)) throw new Error('cleanup-unknown-item')
    if (unique.some(id => ITEM_GROUP[id] === 'tmp')) throw new Error('cleanup-item-unavailable')
    if (unique.filter(id => isExtraItemId(id) && EXTRA_ITEMS[id].kind === 'ssh').length > 1) throw new Error('cleanup-extra-conflict')
    return unique
  }

  /** 计划 = 重新扫描 + 按 id 取当前条目；浏览器拿到的只有展示字段，目标路径只留在宿主内存。 */
  async function plan(payload) {
    const ids = validateIds(payload)
    const { items, warnings } = await scanInternal(false)
    const byId = new Map(items.map((item) => [item.id, item]))
    const extraIds = ids.filter(isExtraItemId)
    for (const item of await extraInternal(extraIds)) byId.set(item.id, item)
    const chosen = []
    for (const id of ids) {
      const item = byId.get(id)
      if (item === undefined) throw new Error('cleanup-item-unavailable')
      if (item.available === false) throw new Error(item.unavailableReason)
      if (item.targets) {
        for (const target of item.targets) target.identity = await identity(target, item.allowedRoot ?? dshHome)
      }
      chosen.push(item)
    }
    // 孤儿记录 ⊂ 全部记录：两者同选时把孤儿从「全部」里剔除，避免同一文件删两次。
    const orphanItem = chosen.find((item) => item.id === 'projcache-orphans')
    const allItem = chosen.find((item) => item.id === 'projcache-all')
    if (orphanItem !== undefined && allItem !== undefined) {
      const orphanPaths = new Set(orphanItem.targets.map((target) => target.path))
      allItem.targets = allItem.targets.filter((target) => !orphanPaths.has(target.path))
      Object.assign(allItem, await measureTargets(allItem.targets))
    }
    const planId = randomUUID()
    const expiresAt = now() + PLAN_TTL_MS
    plans.set(planId, { items: chosen, expiresAt })
    if (plans.size > 16) plans.delete(plans.keys().next().value)
    return {
      planId,
      expiresAt: new Date(expiresAt).toISOString(),
      items: chosen.map((item) => ({
        id: item.id, group: item.group, kind: item.kind, bytes: item.bytes, count: item.count,
        consequence: `cleanup.consequence.${item.id.replace(/:\d+$/, '')}`,
        ...(Array.isArray(item.detail?.files) ? { files: [...item.detail.files] } : {}),
        ...(typeof item.detail?.retentionDays === 'number' ? { retentionDays: item.detail.retentionDays } : {}),
      })),
      totalBytes: chosen.reduce((sum, item) => sum + item.bytes, 0),
      warnings,
    }
  }

  async function identity(target, allowedRoot = dshHome) {
    await assertInside(target.path, allowedRoot)
    const info = await lstat(target.path, { bigint: true })
    if (!info.isFile() || Number(info.size) !== target.size) throw new Error('item-changed')
    return [info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.nlink].join(':')
  }

  async function verify(item) {
    if (item.group === 'tmp') throw new Error('item-changed')
    if (item.kind === 'pnpm-prune') {
      const store = (await discoverStores([])).find(s => s.storeDir === item.storeDir)
      if (!store || JSON.stringify(store.profiles) !== JSON.stringify(item.profiles)) throw new Error('item-changed')
      return
    }
    let eligible
    if (item.id === 'restore-plan-orphans') eligible = await scanRestorePlanOrphans()
    else if (item.id === 'projcache-orphans') eligible = (await scanProjcache())?.orphan
    else if (item.id === 'plugin-manager-logs') eligible = await scanPluginManagerLogs([])
    else if (item.group === 'extra') {
      if (!isExtraItemId(item.id)) throw new Error('item-changed')
      eligible = (await extraInternal([item.id])).find((candidate) => candidate.id === item.id)
    }
    else eligible = item
    const paths = new Set(eligible?.targets.map(t => t.path))
    for (const target of item.targets) {
      if (!paths.has(target.path) || await identity(target, item.allowedRoot ?? dshHome) !== target.identity) throw new Error('item-changed')
    }
  }

  async function commitItem(item) {
    await verify(item)
    const reason = await unavailableReason(item, [])
    if (reason !== null) return { id: item.id, ok: false, freedBytes: 0, count: 0, error: reason }
    if (item.kind === 'pnpm-prune') {
      const before = await measureStoreReclaim(item.storeDir)
      if (before.signature !== item.signature) throw new Error('item-changed')
      const unavailable = await unavailableReason(item, [])
      if (unavailable) return { id: item.id, ok: false, freedBytes: 0, count: 0, error: unavailable }
      // pnpm 11 默认也清共享注册表缓存；将其限定在本次本就要清理的 store 临时区。
      const outcome = await runCommandResult(ctx, ['pnpm', 'store', 'prune', '--store-dir', item.storeDir, `--config.cache-dir=${join(item.storeDir, 'tmp')}`])
      if (outcome.exitCode !== 0 || outcome.signal !== null) {
        return { id: item.id, ok: false, freedBytes: 0, count: 0, error: 'pnpm-failed' }
      }
      const after = await measureStoreReclaim(item.storeDir)
      return { id: item.id, ok: true, freedBytes: Math.max(0, before.orphanBytes + before.tmpBytes - after.orphanBytes - after.tmpBytes), count: item.count }
    }
    const result = { id: item.id, ok: true, freedBytes: 0, count: 0 }
    const emptyDirs = new Set()
    for (const target of item.targets) {
      try {
        if (await identity(target, item.allowedRoot ?? dshHome) !== target.identity) throw new Error('item-changed')
        await unlink(target.path)
        result.count++
        if (target.identity.endsWith(':1')) result.freedBytes += target.size
        if (item.id === 'restore-plan-orphans') {
          for (let dir = dirname(target.path); dir.startsWith(join(dshHome, 'backups') + sep); dir = dirname(dir)) emptyDirs.add(dir)
        }
      } catch { return { ...result, ok: false, error: 'delete-failed' } }
    }
    for (const dir of [...emptyDirs].sort((a, b) => b.length - a.length)) {
      if (await canonical(dir)) await rmdir(dir).catch(() => {})
    }
    return result
  }

  async function commit(payload) {
    const planId = payload?.planId
    if (typeof planId !== 'string' || planId === '') throw new Error('cleanup-plan-unknown')
    const record = plans.get(planId)
    if (record === undefined) throw new Error('cleanup-plan-unknown')
    plans.delete(planId)
    if (now() > record.expiresAt) throw new Error('cleanup-plan-expired')
    if (record.items.some(item => item.group === 'extra' && !isExtraItemId(item.id))) throw new Error('cleanup-unknown-item')
    if (record.items.filter(item => isExtraItemId(item.id) && EXTRA_ITEMS[item.id].kind === 'ssh').length > 1) throw new Error('cleanup-extra-conflict')
    const results = []
    for (const item of record.items) {
      try {
        results.push(await commitItem(item))
      } catch (error) {
        results.push({ id: item.id, ok: false, freedBytes: 0, count: 0, error: 'item-changed' })
      }
    }
    return { results, totalFreedBytes: results.reduce((sum, result) => sum + result.freedBytes, 0) }
  }

  function dispose() {
    lifecycle.abort()
    plans.clear()
  }

  let committing = false
  async function serializedCommit(payload) {
    if (committing) throw new Error('cleanup-busy')
    committing = true
    try { return await commit(payload) } finally { committing = false }
  }
  return { scan, extra, plan, commit: serializedCommit, dispose }
}

export { AGE, EXTRA_ITEM_IDS, EXTRA_ITEMS, GROUP_ORDER, ITEM_GROUP, MAX_PLAN_ITEMS, PLAN_TTL_MS, PRUNE_ID_RE, TMP_DIR_PATTERNS, TMP_FILE_PATTERNS, createSpaceCleanup, isExtraItemId, isKnownItemId, measureTree }
