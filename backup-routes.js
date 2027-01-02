// 备份与恢复（backup）深模块：收口归档估容、防穿越/防软链校验、安全暂存、tar 打包、
// 导入/导出/删除、进度状态机与 RPC 路由；对外暴露内核函数与精简路由工厂（兼容测试覆写）。

import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { access, chmod, cp, link, lstat, mkdir, readFile, readdir, rm, stat, statfs, unlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { constants as zlibConstants, zstdCompress } from 'node:zlib'
import { hasAgentAccess } from './host-fs.js'

const require = createRequire(import.meta.url)
let pluginVersion = 'unknown'
try { pluginVersion = require('./package.json').version } catch (_) {}
const name = 'dsh-service'

const MAX_BACKUP_TRANSFER_BYTES = 256 * 1024 * 1024
const MAX_BACKUP_COMPRESSED_BYTES = 512 * 1024 * 1024
const MAX_BACKUP_ESTIMATE_ENTRIES = 200000
const BACKUP_ESTIMATE_TAR_ENTRY_OVERHEAD_BYTES = 2048
const BACKUP_CONFIG_FILES = Object.freeze(['settings.yaml', 'cordis.patch.yml', 'AGENTS.md', 'dsh-service-config.json'])
const BACKUP_PROFILE_FILES = Object.freeze(['package.json', 'cordis.patch.yml'])
const BACKUP_STORAGE_FILES = Object.freeze(['workspace.json', 'schedule.json'])
const MAX_STORAGE_META_READ_BYTES = 8 * 1024 * 1024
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
    const metaPayload = backupMetadataPayload(options?.dshVersion ?? '', backupCreatedAtFromName(name), {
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

export {
  BACKUP_CONFIG_FILES,
  BACKUP_STORAGE_FILES,
  BACKUP_VERSION_RE,
  MAX_BACKUP_TRANSFER_BYTES,
  MAX_BACKUP_COMPRESSED_BYTES,
  formatBackupTimestamp,
  backupNameVersionSuffix,
  backupMetadataPayload,
  inspectStoragesMeta,
  readBackupPlatform,
  listLocalProfiles,
  backupItemForId,
  backupDirectoryIssue,
  listBackups,
  markBackupError,
  estimateBackup,
  createBackup,
  deleteBackup,
  exportBackup,
  importBackup,
}

const DEFAULT_BACKUP_ROUTE_DEPS = {
  name: 'dsh-service',
  backupNameVersionSuffix,
  createBackup,
  deleteBackup,
  estimateBackup,
  exportBackup,
  formatBackupTimestamp,
  importBackup,
  inspectStoragesMeta,
  listBackups,
  listLocalProfiles,
}

export function createBackupRoutes(options = {}) {
  const defined = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined))
  const {
    ctx,
    backupIntegrity,
    downloadTokens,
    dshHome,
    dshVersion,
    withBackupLock,
    backupNameVersionSuffix,
    createBackup,
    deleteBackup,
    estimateBackup,
    exportBackup,
    formatBackupTimestamp,
    importBackup,
    inspectStoragesMeta,
    listBackups,
    listLocalProfiles,
    name,
    rpcFailure,
  } = { ...DEFAULT_BACKUP_ROUTE_DEPS, ...defined }

  // 备份创建进度快照（v0.45）：单飞（withBackupLock 串行）所以单对象足够；一律整体替换字段。
  const backupProgress = options.backupProgress ?? { active: false }
  const setBackupProgress = options.setBackupProgress ?? ((value) => {
    for (const key of Object.keys(backupProgress)) delete backupProgress[key]
    Object.assign(backupProgress, { active: true, ...value })
  })
  const clearBackupProgress = options.clearBackupProgress ?? (() => {
    for (const key of Object.keys(backupProgress)) delete backupProgress[key]
    backupProgress.active = false
  })

  return {
    'backup-list': { feature: 'backupMaintenance', handle: async (payload, rpcEndpoint) => {
      try {
        const value = await listBackups(dshHome)
        const restoreCleanupPending = await backupIntegrity.retryRestoreCleanup()
        const storageMeta = typeof inspectStoragesMeta === 'function' ? await inspectStoragesMeta(dshHome).catch(() => null) : null
        return {
          ok: true,
          value: {
            ...value,
            ...(restoreCleanupPending ? { restoreCleanupPending } : {}),
            ...(storageMeta !== null ? { storageMeta } : {}),
          },
        }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-progress': { feature: 'backupMaintenance', handle: async (payload, rpcEndpoint) => {
      return { ok: true, value: { ...backupProgress } }

    } },
    'backup-estimate': { feature: 'backupMaintenance', handle: async (payload, rpcEndpoint) => {
      try {
        return { ok: true, value: await estimateBackup(ctx, dshHome, dshVersion, { includeStorages: payload?.includeStorages }) }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-create': { feature: 'backupMaintenance', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        return { ok: true, value: await withBackupLock(() => {
          // 文件名带备份时的 DSH 版本（`-dsh<version>`）：版本号来自宿主进程而非浏览器，
          // 并且只接受通过字符集校验的值——读不出运行版本时省略该段，回落到老命名式。
          const name = `dsh-backup-${formatBackupTimestamp(new Date())}${backupNameVersionSuffix(dshVersion)}.tar.gz`
          return createBackup(ctx, dshHome, join(dshHome, 'backups'), name, backupIntegrity.inspectSource,
            setBackupProgress, backupIntegrity.verifyArchivedTree, { includeStorages: payload?.includeStorages, dshVersion }).finally(clearBackupProgress)
        }) }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-export': { feature: 'backupMaintenance', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        const value = await exportBackup(dshHome, downloadTokens, payload?.id)
        if (value === undefined) return rpcFailure(new Error('unknown-backup'))
        return { ok: true, value }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-delete': { feature: 'backupMaintenance', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        const value = await withBackupLock(() => deleteBackup(dshHome, payload?.id))
        if (value === undefined) return rpcFailure(new Error('unknown-backup'))
        return { ok: true, value }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-inspect': { feature: 'backupMaintenance', handle: async (payload, rpcEndpoint) => {
      try {
        const value = await backupIntegrity.inspectBackup(payload?.id)
        if (value === undefined) return rpcFailure(new Error('unknown-backup'))
        return { ok: true, value }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-restore-prepare': { feature: 'backupMaintenance', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        // 可选的 profile 映射：省略即「逐条同名 + 覆盖 manifest」（与既有行为一致）。
        // 目标名只能是宿主清单里的名字或与源同名，判定都在宿主侧。
        return { ok: true, value: await withBackupLock(() => backupIntegrity.prepareRestore(payload?.id, payload?.profiles)) }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    // 目标 profile 清单（P1）：恢复要落到本机哪个 profile 由用户在**宿主给出的清单内**选，
    // 浏览器只回传名字、不传路径。本机没有 profiles 目录时返回空清单（仍可同名新建）。
    'backup-target-profiles': { feature: 'backupMaintenance', handle: async (payload, rpcEndpoint) => {
      try {
        const profiles = await listLocalProfiles(dshHome)
        const declared = process.env.DSH_PROFILE
        const active = typeof declared === 'string' && profiles.some((item) => item.name === declared) ? declared : null
        return { ok: true, value: { profiles, active } }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-restore-commit': { feature: 'backupMaintenance', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        return { ok: true, value: await withBackupLock(() => backupIntegrity.commitRestore(payload?.planId)) }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-restore': { feature: 'backupMaintenance', handle: async (payload, rpcEndpoint) => {
      return rpcFailure(new Error('restore-preflight-required'))

    } },
    'backup-import': { feature: 'backupMaintenance', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        const value = await withBackupLock(() => importBackup(dshHome, payload?.name, payload?.data, backupIntegrity.inspectSource))
        if (value === undefined) return rpcFailure(new Error('invalid-backup'))
        return { ok: true, value }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
  }
}
