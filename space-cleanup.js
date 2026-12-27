// 空间清理：只读扫描 → 两段式计划/提交；pnpm store prune 走白名单子进程通道。
// 依赖显式注入（工厂解构名单即本模块完整依赖面）。路径白名单写死在本文件，浏览器只回传条目 id：
// 每个目标在计划与提交时都按同一规则重新解析，realpath 后必须仍在允许根下，符号链接一律不跟随。
// 规格与验收：docs/planning/space-cleanup.md。

import { createHash, randomUUID } from 'node:crypto'
import { lstat, opendir, readdir, readFile, realpath, unlink, rmdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep, dirname, win32 } from 'node:path'
import { COMMITTED_RESTORE_PREFIX, RESTORE_PLAN_ID_RE } from './backup-integrity.js'
import { pluginStorage } from './plugin-storage.js'
import { scanSystemSpace } from './project-space.js'
import { createScanControl } from './scan-coordinator.js'

const PLAN_TTL_MS = 5 * 60 * 1000
const MAX_PLAN_ITEMS = 32
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const AGE = Object.freeze({ restorePlan: HOUR, cacheFile: DAY, log: 30 * DAY, tmpEntry: DAY, sharedEntry: 7 * DAY, repoCopy: HOUR })
const PACKAGE_JSON_MAX_BYTES = 64 * 1024

const PASSIVE_CONTROL = createScanControl()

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

async function canonical(path, control = PASSIVE_CONTROL) {
  control.check()
  let result = false
  try { result = await realpath(path) === resolve(path) } catch (_) {}
  control.check()
  return result
}

// 流式遍历：只计常规文件；符号链接既不计也不跟随；逐批等待在途 stat 结束再抛出首个错误。
async function walkTree(root, strict, control, onFile) {
  let bytes = 0
  let count = 0
  const record = (path, info) => {
    bytes += info.size
    count += 1
    onFile?.(path, info)
  }
  const visit = async (directory) => {
    control.check()
    let handle
    try { handle = await opendir(directory) } catch (error) {
      control.check()
      if (error?.name === 'AbortError') throw error
      if (strict) throw error
      return
    }
    try {
      let batch = []
      const flush = async () => {
        if (batch.length === 0) return
        const entries = batch
        batch = []
        for (const entry of entries) await control.step()
        const settled = await Promise.allSettled(entries.map(async entry => {
          const path = join(directory, entry.name)
          return { path, info: await control.stat(path) }
        }))
        control.check()
        const checked = []
        let failure
        for (const result of settled) {
          if (result.status === 'fulfilled') checked.push(result.value)
          else {
            const error = result.reason
            if (error?.name === 'AbortError') failure ??= error
            else if (strict) failure ??= error
          }
        }
        if (failure !== undefined) throw failure
        for (const item of checked) {
          const { path, info } = item
          if (info.isSymbolicLink()) { if (strict) throw new Error('item-changed'); continue }
          if (info.isDirectory()) { await visit(path); continue }
          if (!info.isFile()) { if (strict) throw new Error('item-changed'); continue }
          record(path, info)
        }
      }
      for (;;) {
        control.check()
        const entry = await handle.read()
        if (entry === null) break
        batch.push(entry)
        if (batch.length >= control.concurrency) await flush()
      }
      await flush()
    } finally {
      await handle.close().catch(() => {})
    }
  }
  await control.step()
  let rootInfo
  try { rootInfo = await control.stat(root) } catch (error) {
    control.check()
    if (error?.name === 'AbortError') throw error
    if (strict) throw error
    return { bytes: 0, count: 0 }
  }
  if (!rootInfo.isSymbolicLink()) {
    if (rootInfo.isDirectory()) await visit(root)
    else if (rootInfo.isFile()) record(root, rootInfo)
    else if (strict) throw new Error('item-changed')
  } else if (strict) throw new Error('item-changed')
  return { bytes, count }
}

/** 只读测量：只计常规文件；符号链接既不计也不跟随；不可读条目跳过。返回逐文件记录供计划/删除阶段复核。 */
async function measureTree(root, strict = false, budget = null) {
  const control = budget?.pluginConcurrency ? budget : createScanControl(budget)
  const files = []
  const { bytes, count } = await walkTree(root, strict, control, (path, info) => {
    files.push({ path, size: info.size, mtimeMs: info.mtimeMs, nlink: info.nlink, ino: info.ino, ctimeMs: info.ctimeMs })
  })
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return { bytes, count, files }
}

async function listDirectories(path, control = PASSIVE_CONTROL) {
  control.check()
  try {
    const entries = await readdir(path, { withFileTypes: true })
    const names = []
    for (const entry of entries) {
      await control.step()
      if (entry.isDirectory() && !entry.isSymbolicLink()) names.push(entry.name)
    }
    return names.sort()
  } catch (error) {
    control.check()
    if (error?.name === 'AbortError') throw error
    return []
  }
}

async function readRegularFileInfoRaw(path, control) {
  try {
    const info = await control.stat(path)
    return info.isFile() && !info.isSymbolicLink() ? info : null
  } catch (error) {
    control.check()
    if (error?.name === 'AbortError') throw error
    return null
  }
}

async function readRegularFileInfo(path, control = PASSIVE_CONTROL) {
  await control.step()
  return readRegularFileInfoRaw(path, control)
}

async function pathExistsRaw(path, control) {
  try { await control.stat(path); return true } catch (error) {
    control.check()
    if (error?.name === 'AbortError') throw error
    return error.code !== 'ENOENT'
  }
}

async function pathExists(path, control = PASSIVE_CONTROL) {
  await control.step()
  return pathExistsRaw(path, control)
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
function createSpaceCleanup({ ctx, dshHome: rawDshHome, loadedPluginDir, activeRestoreStaging, collectActiveWork, runCommandResult, pluginPackage, now = Date.now, tmpDir = tmpdir(), homeDir = homedir(), includeTmp = false }) {
  const dshHome = resolve(rawDshHome)
  const dshHomeLabel = dshHome === join(homeDir, '.dsh') ? '~/.dsh' : '$DSH_HOME'
  const display = (path) => displayOf(path, { dshHome, dshHomeLabel, tmpDir })
  const plans = new Map()

  // ── 各条目扫描：返回内部条目 { id, group, kind, bytes, count, detail, targets|storeDir, allowedRoot, requiresIdle? } ──

  async function scanRestorePlanOrphans(control = PASSIVE_CONTROL, summaryOnly = false) {
    const backupsDir = join(dshHome, 'backups')
    if (!await canonical(backupsDir, control) || await pathExists(join(dshHome, 'dsh-service-restore-journal.json'), control)) return null
    const active = activeRestoreStaging()
    const targets = []
    const directories = new Set()
    let bytes = 0
    let count = 0
    let oldestMs = null
    let entries
    try { entries = await readdir(backupsDir, { withFileTypes: true }) } catch (error) { control.check(); if (error?.name === 'AbortError') throw error; return null }
    for (const entry of entries) {
      await control.step()
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      const match = /^\.restore-(plan)-(.+)$/.exec(entry.name)
      if (match === null || !RESTORE_PLAN_ID_RE.test(match[2])) continue
      const dir = join(backupsDir, entry.name)
      if (active.has(dir)) continue
      if (await pathExists(join(backupsDir, `.restore-rollback-${match[2]}`), control)) continue
      if (await pathExists(join(dshHome, `${COMMITTED_RESTORE_PREFIX}${match[2]}`), control)) continue
      let dirInfo = null
      try { dirInfo = await control.stat(dir) } catch (error) { control.check(); if (error?.name === 'AbortError') throw error }
      if (dirInfo === null || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) continue
      if (now() - dirInfo.mtimeMs < AGE.restorePlan) continue
      let measured
      if (summaryOnly) {
        measured = await walkTree(dir, false, control, (filePath) => {
          directories.add(filePath.slice(backupsDir.length + 1).split(sep)[0])
        })
      } else {
        measured = await measureTree(dir, false, control)
      }
      bytes += measured.bytes
      count += measured.count
      oldestMs = oldestMs === null ? dirInfo.mtimeMs : Math.min(oldestMs, dirInfo.mtimeMs)
      if (!summaryOnly) for (const file of measured.files) targets.push({ path: file.path, kind: 'file', size: file.size })
    }
    if (count === 0) return null
    return {
      id: 'restore-plan-orphans', group: 'residue', kind: 'files', bytes, count, targets, allowedRoot: dshHome, pathHint: backupsDir,
      detail: { displayPath: display(backupsDir), directories: summaryOnly ? directories.size : new Set(targets.map(t => t.path.slice(backupsDir.length + 1).split(sep)[0])).size, oldestAgeHours: Math.max(0, Math.floor((now() - oldestMs) / HOUR)) },
    }
  }

  async function scanProjcache(control = PASSIVE_CONTROL) {
    const projcacheDir = join(dshHome, PROJCACHE_DIR)
    const sessionsDir = join(dshHome, 'sessions')
    if (!await canonical(projcacheDir, control) || !await canonical(sessionsDir, control)) return null
    let files
    try { files = await readdir(projcacheDir, { withFileTypes: true }) } catch (error) { control.check(); if (error?.name === 'AbortError') throw error; return null }
    const live = new Set()
    try {
      for (const workspace of await readdir(sessionsDir, { withFileTypes: true })) {
        await control.step()
        if (workspace.isSymbolicLink()) return null
        if (!workspace.isDirectory()) continue
        for (const name of await readdir(join(sessionsDir, workspace.name))) {
          await control.step()
          live.add(name)
        }
      }
    } catch (error) { control.check(); if (error?.name === 'AbortError') throw error; return null }
    const all = []
    const orphans = []
    for (const entry of files) {
      await control.step()
      if (!entry.isFile() || !/^[a-zA-Z0-9-]+\.json$/.test(entry.name)) continue
      const info = await readRegularFileInfoRaw(join(projcacheDir, entry.name), control)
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

  async function scanModelsdev(control = PASSIVE_CONTROL) {
    const path = join(dshHome, 'dsh-service-modelsdev.json')
    const info = await readRegularFileInfo(path, control)
    if (info === null) return null
    return { id: 'modelsdev-cache', group: 'residue', kind: 'files', bytes: info.size, count: 1, targets: [{ path, kind: 'file', size: info.size }], allowedRoot: dshHome, detail: { displayPath: display(path) } }
  }

  async function scanDshCache(control = PASSIVE_CONTROL) {
    const cacheDir = join(dshHome, 'cache', 'attachments', 'request-images')
    if (!await canonical(cacheDir, control)) return null
    const targets = []
    const measured = await walkTree(cacheDir, false, control, (path, file) => {
      if (now() - file.mtimeMs >= AGE.cacheFile) targets.push({ path, kind: 'file', size: file.size })
    })
    if (targets.length === 0) return null
    const bytes = targets.reduce((sum, item) => sum + item.size, 0)
    return { id: 'dsh-cache', group: 'residue', kind: 'files', bytes, count: targets.length, targets, allowedRoot: dshHome, detail: { displayPath: display(cacheDir), skipped: measured.count - targets.length } }
  }

  async function scanStartupLogs(control = PASSIVE_CONTROL) {
    const logsDir = join(dshHome, 'logs')
    if (!await canonical(logsDir, control)) return null
    let entries
    try { entries = await readdir(logsDir, { withFileTypes: true }) } catch (error) { control.check(); if (error?.name === 'AbortError') throw error; return null }
    const targets = []
    for (const entry of entries) {
      await control.step()
      if (!entry.isFile() || !/^startup-.*\.log$/.test(entry.name)) continue
      const info = await readRegularFileInfoRaw(join(logsDir, entry.name), control)
      if (info === null || now() - info.mtimeMs < AGE.log) continue
      targets.push({ path: join(logsDir, entry.name), kind: 'file', size: info.size })
    }
    if (targets.length === 0) return null
    const bytes = targets.reduce((sum, item) => sum + item.size, 0)
    return { id: 'startup-logs', group: 'residue', kind: 'files', bytes, count: targets.length, targets, allowedRoot: dshHome, detail: { displayPath: display(logsDir), retentionDays: AGE.log / DAY } }
  }

  async function profileDirectories(control = PASSIVE_CONTROL) {
    const root = join(dshHome, 'profiles')
    return await canonical(root, control) ? (await listDirectories(root, control)).filter(name => name !== 'node_modules') : []
  }

  async function scanPluginManagerLogs(warnings, control = PASSIVE_CONTROL) {
    const targets = []
    let profileCount = 0
    for (const profile of await profileDirectories(control)) {
      const managerDir = join(dshHome, 'profiles', profile, '.plugin-manager')
      if (!await canonical(managerDir, control)) continue
      if (await pathExists(join(managerDir, 'run.json'), control)) {
        warnings.push({ code: 'profile-busy', profile })
        continue
      }
      const stale = []
      await walkTree(join(managerDir, 'logs'), false, control, (path, file) => {
        if (now() - file.mtimeMs >= AGE.log) stale.push({ path, kind: 'file', size: file.size })
      })
      if (stale.length === 0) continue
      profileCount += 1
      targets.push(...stale)
    }
    if (targets.length === 0) return null
    const bytes = targets.reduce((sum, item) => sum + item.size, 0)
    return { id: 'plugin-manager-logs', group: 'residue', kind: 'files', bytes, count: targets.length, targets, allowedRoot: dshHome, detail: { displayPath: display(join(dshHome, 'profiles')), profiles: profileCount, retentionDays: AGE.log / DAY } }
  }

  /** store 事实源：各 profile 的 node_modules/.modules.yaml（pnpm 写入的 JSON）；解析失败只告警不猜。 */
  async function discoverStores(warnings, control = PASSIVE_CONTROL) {
    const stores = new Map()
    const sharedProfiles = []
    // 只匹配用户默认路径用于提示，不访问外部目录，也不加入可清理的 stores。
    const windowsHome = /^[A-Za-z]:[\\/]/.test(homeDir)
    const sharedStores = windowsHome
      ? [win32.join(homeDir, 'AppData', 'Local', 'pnpm', 'store', 'v11').toLowerCase()]
      : [
          join(homeDir, '.local', 'share', 'pnpm', 'store', 'v11'),
          join(homeDir, 'Library', 'pnpm', 'store', 'v11'),
        ]
    for (const profile of await profileDirectories(control)) {
      const modulesFile = join(dshHome, 'profiles', profile, 'node_modules', '.modules.yaml')
      if (!await canonical(modulesFile, control) || !await readRegularFileInfo(modulesFile, control)) continue
      let raw
      try { raw = await readFile(modulesFile, 'utf8'); control.check() } catch (error) { control.check(); if (error?.name === 'AbortError') throw error; continue }
      let parsed
      try { parsed = JSON.parse(raw) } catch (_) {
        warnings.push({ code: 'store-unreadable', profile })
        continue
      }
      const configured = parsed?.storeDir
      if (typeof configured === 'string' && sharedStores.includes(windowsHome ? configured.replaceAll('/', '\\').toLowerCase() : configured)) {
        sharedProfiles.push(profile)
        continue
      }
      const storeDir = typeof configured === 'string' && resolve(configured) === configured ? configured : null
      if (storeDir !== join(dshHome, '.pnpm-store', 'v11') || !await canonical(storeDir, control) || !await canonical(join(storeDir, 'files'), control)) {
        warnings.push({ code: 'store-unreadable', profile })
        continue
      }
      if (!stores.has(storeDir)) stores.set(storeDir, [])
      stores.get(storeDir).push(profile)
    }
    if (sharedProfiles.length) warnings.push({ code: 'store-shared', profile: sharedProfiles.sort().join(', ') })
    return [...stores.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([storeDir, profiles], index) => ({ storeDir, profiles, index }))
  }

  async function scanStores(warnings, control = PASSIVE_CONTROL, summaryOnly = false) {
    const items = []
    for (const store of await discoverStores(warnings, control)) {
      let reclaim
      try { reclaim = await measureStoreReclaim(store.storeDir, control, summaryOnly) } catch (error) {
        control.check()
        if (error?.name === 'AbortError') throw error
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
  async function measureStoreReclaim(storeDir, control = PASSIVE_CONTROL, summaryOnly = false) {
    if (!await canonical(storeDir, control)) throw new Error('item-changed')
    let entries
    try { entries = await readdir(storeDir, { withFileTypes: true }) } catch (error) { control.check(); throw error }
    for (const entry of entries) {
      await control.step()
      if (entry.isSymbolicLink() || entry.name === 'links') throw new Error('item-changed')
    }
    const filesDir = join(storeDir, 'files')
    const tmpPath = join(storeDir, 'tmp')
    let orphanBytes = 0
    let orphanFiles = 0
    if (summaryOnly) {
      const files = await walkTree(filesDir, true, control, (_path, file) => {
        if (file.nlink === 1) { orphanBytes += file.size; orphanFiles += 1 }
      })
      const tmp = await pathExists(tmpPath, control) ? await walkTree(tmpPath, true, control) : { bytes: 0, count: 0 }
      return { orphanBytes, orphanFiles, referencedBytes: files.bytes - orphanBytes, tmpBytes: tmp.bytes, count: orphanFiles + tmp.count }
    }
    const fileRecords = []
    const files = await walkTree(filesDir, true, control, (path, file) => {
      fileRecords.push({ path, size: file.size, mtimeMs: file.mtimeMs, nlink: file.nlink, ino: file.ino, ctimeMs: file.ctimeMs })
      if (file.nlink === 1) { orphanBytes += file.size; orphanFiles += 1 }
    })
    const tmpRecords = []
    const tmp = await pathExists(tmpPath, control)
      ? await walkTree(tmpPath, true, control, (path, file) => tmpRecords.push({ path, size: file.size, mtimeMs: file.mtimeMs, nlink: file.nlink, ino: file.ino, ctimeMs: file.ctimeMs }))
      : { bytes: 0, count: 0 }
    const byPath = (a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0
    fileRecords.sort(byPath)
    tmpRecords.sort(byPath)
    const signature = createHash('sha256').update(JSON.stringify([fileRecords, tmpRecords])).digest('hex')
    return { signature, orphanBytes, orphanFiles, referencedBytes: files.bytes - orphanBytes, tmpBytes: tmp.bytes, count: orphanFiles + tmp.count }
  }

  async function scanMarket(control = PASSIVE_CONTROL) {
    const items = []
    const servedDir = join(dshHome, 'dsh-market', 'catalog-served', 'v1')
    await control.step()
    const servedInfo = await control.stat(servedDir).catch(error => { control.check(); if (error?.name === 'AbortError') throw error; return null })
    if (servedInfo?.isDirectory() && await canonical(servedDir, control)) {
      const targets = []
      let names
      try { names = await readdir(servedDir) } catch (error) { control.check(); throw error }
      for (const name of names) {
        await control.step()
        if (!/^[a-f0-9]{16}\.json$/.test(name)) continue
        const path = join(servedDir, name)
        const info = await readRegularFileInfoRaw(path, control)
        if (info) targets.push({ path, kind: 'file', size: info.size })
      }
      if (targets.length) items.push({ id: 'market-catalog-served', group: 'thirdparty', kind: 'files', bytes: targets.reduce((n, t) => n + t.size, 0), count: targets.length, targets, allowedRoot: dshHome, detail: { displayPath: display(servedDir), plugin: 'dshmarket' } })
    }
    const legacy = []
    const logs = []
    for (const profile of await profileDirectories(control)) {
      const marketDir = join(dshHome, 'profiles', profile, '.dsh-market')
      if (!await canonical(marketDir, control)) continue
      for (const name of MARKET_DISCOVERY_FILES) {
        await control.step()
        const info = await readRegularFileInfoRaw(join(marketDir, name), control)
        if (info !== null) legacy.push({ path: join(marketDir, name), kind: 'file', size: info.size })
      }
      for (const name of MARKET_LOG_FILES) {
        await control.step()
        const info = await readRegularFileInfoRaw(join(marketDir, name), control)
        if (info !== null) logs.push({ path: join(marketDir, name), kind: 'file', size: info.size })
      }
    }
    const sum = (list) => list.reduce((total, item) => total + item.size, 0)
    if (legacy.length > 0) items.push({ id: 'market-discovery-legacy', group: 'thirdparty', kind: 'files', bytes: sum(legacy), count: legacy.length, targets: legacy, allowedRoot: dshHome, detail: { displayPath: display(join(dshHome, 'profiles')), files: legacy.length, plugin: 'dshmarket' } })
    if (logs.length > 0) items.push({ id: 'market-logs', group: 'thirdparty', kind: 'files', bytes: sum(logs), count: logs.length, targets: logs, allowedRoot: dshHome, detail: { displayPath: display(join(dshHome, 'profiles')), files: logs.length, plugin: 'dshmarket' } })
    return items
  }

  async function scanTmp(control = PASSIVE_CONTROL) {
    let entries
    try { entries = await readdir(tmpDir, { withFileTypes: true }) } catch (error) { control.check(); if (error?.name === 'AbortError') throw error; return { copies: null, residue: null } }
    const excluded = new Set()
    for (const candidate of [loadedPluginDir, process.cwd()]) {
      try {
        const real = await realpath(candidate)
        control.check()
        excluded.add(real)
      } catch (error) { control.check(); if (error?.name === 'AbortError') throw error }
    }
    const copies = []
    const residue = []
    for (const entry of entries) {
      await control.step()
      const path = join(tmpDir, entry.name)
      const isDir = entry.isDirectory() && !entry.isSymbolicLink()
      const isFile = entry.isFile() && !entry.isSymbolicLink()
      if (isDir) {
        // 仓库副本按内容验证：顶层 package.json.name 必须等于本插件包名；不按前缀猜。
        const name = await readPackageName(path, control)
        if (name === pluginPackage) {
          let real
          try {
            real = await realpath(path)
            control.check()
          } catch (error) { control.check(); if (error?.name === 'AbortError') throw error; continue }
          if (excluded.has(real)) continue
          const info = await control.stat(path).catch(error => { control.check(); if (error?.name === 'AbortError') throw error; return null })
          if (info === null || now() - info.mtimeMs < AGE.repoCopy) continue
          copies.push(path)
          continue
        }
      }
      const dirRule = isDir ? TMP_DIR_PATTERNS.find(([pattern]) => pattern.test(entry.name)) : undefined
      if (dirRule !== undefined) {
        const info = await control.stat(path).catch(error => { control.check(); if (error?.name === 'AbortError') throw error; return null })
        if (info !== null && now() - info.mtimeMs >= AGE[dirRule[2]]) residue.push({ path, kind: 'dir' })
        continue
      }
      if (entry.name === SHARED_VERIFY_DIR && isDir) {
        await walkTree(path, false, control, (filePath, file) => {
          if (now() - file.mtimeMs >= AGE.sharedEntry) residue.push({ path: filePath, kind: 'file' })
        })
        continue
      }
      if (isFile && TMP_FILE_PATTERNS.some(([pattern]) => pattern.test(entry.name))) {
        const info = await control.stat(path).catch(error => { control.check(); if (error?.name === 'AbortError') throw error; return null })
        if (info !== null && now() - info.mtimeMs >= AGE.tmpEntry) residue.push({ path, kind: 'file' })
      }
    }
    return { copies: copies.length === 0 ? null : copies, residue: residue.length === 0 ? null : residue }
  }

  async function readPackageName(dir, control = PASSIVE_CONTROL) {
    try {
      const file = join(dir, 'package.json')
      await control.step()
      const info = await control.stat(file)
      if (!info.isFile() || info.size > PACKAGE_JSON_MAX_BYTES) return null
      const name = JSON.parse(await readFile(file, 'utf8'))?.name ?? null
      control.check()
      return name
    } catch (error) {
      control.check()
      if (error?.name === 'AbortError') throw error
      return null
    }
  }

  async function measureTargets(targets, control = PASSIVE_CONTROL) {
    let bytes = 0
    let count = 0
    for (const target of targets) {
      if (target.kind === 'file') {
        await control.step()
        const info = await control.stat(target.path).catch(error => { control.check(); if (error?.name === 'AbortError') throw error; return null })
        if (info === null || !info.isFile() || info.isSymbolicLink()) continue
        bytes += info.size
        count += 1
      } else {
        const measured = await walkTree(target.path, false, control)
        bytes += measured.bytes
        count += measured.count
      }
    }
    return { bytes, count }
  }

  async function scanInternal(includeTmp = true, control = PASSIVE_CONTROL, summaryOnly = false) {
    control.check()
    const warnings = []
    const items = []
    const push = (item) => { if (item !== null) items.push(item) }
    push(await scanRestorePlanOrphans(control, summaryOnly))
    const projcache = await scanProjcache(control)
    if (projcache !== null) {
      push(projcache.orphan)
      push(projcache.all)
    }
    push(await scanModelsdev(control))
    push(await scanDshCache(control))
    push(await scanStartupLogs(control))
    push(await scanPluginManagerLogs(warnings, control))
    for (const item of await scanStores(warnings, control, summaryOnly)) items.push(item)
    for (const item of await scanMarket(control)) items.push(item)
    const tmp = includeTmp ? await scanTmp(control) : { copies: null, residue: null }
    if (tmp.copies !== null) {
      const targets = tmp.copies.map((path) => ({ path, kind: 'dir' }))
      const measured = await measureTargets(targets, control)
      push({ id: 'tmp-repo-copies', group: 'tmp', kind: 'files', bytes: measured.bytes, count: measured.count, targets, allowedRoot: tmpDir, detail: { displayPath: display(tmpDir), directories: targets.length } })
    }
    if (tmp.residue !== null) {
      const measured = await measureTargets(tmp.residue, control)
      push({ id: 'tmp-script-residue', group: 'tmp', kind: 'files', bytes: measured.bytes, count: measured.count, targets: tmp.residue, allowedRoot: tmpDir, detail: { displayPath: display(tmpDir), entries: tmp.residue.length } })
    }
    items.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || Object.keys(ITEM_GROUP).indexOf(a.id.replace(/:\d+$/, '')) - Object.keys(ITEM_GROUP).indexOf(b.id.replace(/:\d+$/, '')))
    // 可用性在扫描期先给一次（例如正在安装插件），计划期再按同一规则重判。
    for (const item of items) {
      const reason = await unavailableReason(item, warnings, control)
      if (reason !== null) { item.available = false; item.unavailableReason = reason }
    }
    return { items, warnings }
  }

  async function unavailableReason(item, warnings, control = PASSIVE_CONTROL) {
    control.check()
    if (item.group === 'tmp') return 'scan-only'
    if (item.requiresIdle === true && collectActiveWork(ctx).hasActive) return 'active-work'
    if (item.kind === 'pnpm-prune') {
      if (collectActiveWork(ctx).hasActive) return 'active-work'
      // 首次安装时可能还没有 .modules.yaml，保守检查所有 profile。
      for (const profile of await profileDirectories(control)) {
        if (await pathExists(join(dshHome, 'profiles', profile, '.plugin-manager', 'run.json'), control)) {
          warnings.push({ code: 'profile-busy', profile })
          return 'plugin-operation-running'
        }
      }
      if (await resolvePnpm() === null) { control.check(); return 'pnpm-missing' }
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
    const path = item.storeDir ?? item.targets?.[0]?.path ?? item.pathHint
    const inHome = typeof path === 'string' && path.startsWith(dshHome + sep) && group !== 'tmp'
    const folder = inHome ? path.slice(dshHome.length + 1).split(sep)[0] : null
    return { id, group, kind, bytes, count, detail, folder, available: available !== false, ...(unavailableReason !== undefined ? { unavailableReason } : {}) }
  }

  const lifecycle = new AbortController()
  let scanning
  async function collectScan(budget) {
    const control = createScanControl(budget, lifecycle.signal)
    const scannedAt = new Date(now()).toISOString()
    let system = null
    try { system = await scanSystemSpace(dshHome, control.signal, { budget: control }) } catch (error) {
      control.check()
      if (error?.name === 'AbortError') throw error
    }
    const { items, warnings } = await scanInternal(includeTmp, control, true)
    const plugins = await pluginStorage(dshHome, await profileDirectories(control), items, homeDir, control)
    return { scannedAt, items: items.map(publicItem), warnings, plugins, system }
  }
  function scan(budget) {
    scanning ??= collectScan(budget).finally(() => { scanning = null })
    return scanning
  }

  async function isBusy() {
    if (activeRestoreStaging().size > 0) return true
    if (await pathExists(join(dshHome, 'dsh-service-restore-journal.json'))) return true
    for (const profile of await profileDirectories()) {
      if (await pathExists(join(dshHome, 'profiles', profile, '.plugin-manager', 'run.json'))) return true
    }
    return false
  }

  function validateIds(payload) {
    const ids = payload?.ids
    if (!Array.isArray(ids)) throw new Error('cleanup-nothing-selected')
    if (ids.length > MAX_PLAN_ITEMS) throw new Error('cleanup-too-many-items')
    const unique = [...new Set(ids)]
    if (unique.length === 0) throw new Error('cleanup-nothing-selected')
    for (const id of unique) if (!isKnownItemId(id)) throw new Error('cleanup-unknown-item')
    if (unique.some(id => ITEM_GROUP[id] === 'tmp')) throw new Error('cleanup-item-unavailable')
    return unique
  }

  // 清理预检/提交复用协调器槽位的预算（条目上限、让出、超时与取消），但不使用扫描缓存——
  // 身份复核必须实时 lstat。未提供预算时退回被动控制（单测与无协调器路径）。
  function preflightControl(budget) {
    return budget ? createScanControl(budget, lifecycle.signal, { cache: false }) : PASSIVE_CONTROL
  }

  /** 计划 = 重新扫描 + 按 id 取当前条目；浏览器拿到的只有展示字段，目标路径只留在宿主内存。 */
  async function plan(payload, budget) {
    const control = preflightControl(budget)
    control.check()
    const ids = validateIds(payload)
    const { items, warnings } = await scanInternal(false, control)
    const byId = new Map(items.map((item) => [item.id, item]))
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
      Object.assign(allItem, await measureTargets(allItem.targets, control))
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

  async function verify(item, control = PASSIVE_CONTROL) {
    if (item.group === 'tmp') throw new Error('item-changed')
    if (item.kind === 'pnpm-prune') {
      const store = (await discoverStores([], control)).find(s => s.storeDir === item.storeDir)
      if (!store || JSON.stringify(store.profiles) !== JSON.stringify(item.profiles)) throw new Error('item-changed')
      return
    }
    let eligible
    if (item.id === 'restore-plan-orphans') eligible = await scanRestorePlanOrphans(control)
    else if (item.id === 'projcache-orphans') eligible = (await scanProjcache(control))?.orphan
    else if (item.id === 'plugin-manager-logs') eligible = await scanPluginManagerLogs([], control)
    else eligible = item
    const paths = new Set(eligible?.targets.map(t => t.path))
    for (const target of item.targets) {
      control.check()
      if (!paths.has(target.path) || await identity(target, item.allowedRoot ?? dshHome) !== target.identity) throw new Error('item-changed')
    }
  }

  async function commitItem(item, control = PASSIVE_CONTROL) {
    control.check()
    await verify(item, control)
    const reason = await unavailableReason(item, [], control)
    if (reason !== null) return { id: item.id, ok: false, freedBytes: 0, count: 0, error: reason }
    if (item.kind === 'pnpm-prune') {
      const before = await measureStoreReclaim(item.storeDir, control)
      if (before.signature !== item.signature) throw new Error('item-changed')
      const unavailable = await unavailableReason(item, [], control)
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

  async function commit(payload, budget) {
    const planId = payload?.planId
    if (typeof planId !== 'string' || planId === '') throw new Error('cleanup-plan-unknown')
    const record = plans.get(planId)
    if (record === undefined) throw new Error('cleanup-plan-unknown')
    plans.delete(planId)
    if (now() > record.expiresAt) throw new Error('cleanup-plan-expired')
    const control = preflightControl(budget)
    const results = []
    for (const item of record.items) {
      try {
        results.push(await commitItem(item, control))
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
  async function serializedCommit(payload, budget) {
    if (committing) throw new Error('cleanup-busy')
    committing = true
    try { return await commit(payload, budget) } finally { committing = false }
  }
  return { scan, plan, commit: serializedCommit, dispose, isBusy }
}

export { AGE, GROUP_ORDER, ITEM_GROUP, MAX_PLAN_ITEMS, PLAN_TTL_MS, PRUNE_ID_RE, TMP_DIR_PATTERNS, TMP_FILE_PATTERNS, createSpaceCleanup, isKnownItemId, measureTree }
