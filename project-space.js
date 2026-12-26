// 项目空间分析：只读目录遍历，路径能力由宿主签名 ID 限定。
// 不接收浏览器路径；只允许已登记工作区根及其无链接子目录。只读目录元数据，不读取文件正文。
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { lstat, opendir, readdir, realpath, statfs } from 'node:fs/promises'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { createScanCoordinator } from './scan-coordinator.js'
import { workspaceDirectory } from './workspace-directory.js'

const TOKEN_KEY = randomBytes(32)
const MAX_FOLDERS = 200
const MAX_COMPLETED_REPORTS = 2
const MAX_SCAN_ENTRIES = 1000000
const MAX_TREE_RECORDS = 60000
const MAX_TREE_NODES = 12000
const MAX_TREE_DEPTH = 16
const MAX_TREE_CHILDREN = 200
const MAX_SCAN_DEPTH = 64
const MAX_LARGEST = 100
const MAX_TYPES = 128
const MAX_HARDLINK_KEYS = 500000
const MAX_FOLDER_BUCKETS = 1024
const CATEGORY_NAMES = ['deps', 'source', 'git', 'build', 'cache', 'backup', 'temp', 'data', 'other']
export const SYSTEM_CATEGORY_NAMES = Object.freeze(['plugins', 'store', 'sessions', 'backups', 'attachments', 'temp', 'pluginData', 'logs', 'other'])
const SKIP_REASONS = ['link', 'permission', 'device', 'limit', 'other']
const SYSTEM_PLUGIN_ROOT_FILE = /^(?:dsh-service-.*\.json|dream-skin\.json(?:\.bak)?|cline-1017-routing\.json)$/i

const DEPS_DIRS = new Set(['node_modules', '.venv', 'venv', 'vendor', 'bower_components', '.pnpm-store'])
const GIT_DIRS = new Set(['.git', '.svn', '.hg'])
const BUILD_DIRS = new Set(['dist', 'build', 'out', 'target', 'coverage', '.next', '.nuxt', '.output'])
const CACHE_DIRS = new Set(['.cache', '.vite', '.turbo', '.parcel-cache', '.pytest_cache', '__pycache__', '.mypy_cache', '.gradle', '.npm', '.yarn'])
const BACKUP_DIRS = new Set(['backup', 'backups', '.backup'])
const TEMP_DIRS = new Set(['tmp', 'temp', '.tmp', '.temp'])
const DATA_DIRS = new Set(['data', 'storage', 'storages', 'uploads', 'media', 'logs', 'log'])
const SOURCE_DIRS = new Set(['src', 'source', 'lib', 'app', 'apps', 'packages', 'scripts', 'test', 'tests', 'docs', 'doc'])
const SOURCE_EXTENSIONS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.kt', '.swift', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.rb', '.php', '.sh', '.bash', '.zsh', '.css', '.scss', '.less', '.html', '.vue', '.svelte', '.md', '.mdx', '.json', '.yaml', '.yml', '.toml', '.xml', '.sql', '.graphql'])
const DATA_EXTENSIONS = new Set(['.db', '.sqlite', '.sqlite3', '.jsonl', '.csv', '.parquet', '.log'])
const BACKUP_EXTENSIONS = /\.(?:bak|old|orig|backup)$/i
const TEMP_EXTENSIONS = /\.(?:tmp|temp)$/i
const BACKUP_SUFFIX = /~$/

const isAbort = (signal) => signal.aborted
const combineSignals = (budget, signal) => {
  const budgetSignal = budget?.signal
  if (!budgetSignal) return signal ?? { aborted: false }
  if (!signal || budgetSignal === signal) return budgetSignal
  return typeof AbortSignal.any === 'function' && budgetSignal instanceof AbortSignal && signal instanceof AbortSignal
    ? AbortSignal.any([budgetSignal, signal])
    : budgetSignal
}
const abortError = (signal) => {
  if (signal?.reason instanceof Error) return signal.reason
  const error = new Error('project-scan-cancelled')
  error.name = 'AbortError'
  return error
}
const displayName = (value, fallback) => {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : ''
  if (text && !text.includes('/') && !text.includes('\\')) return text.slice(0, 200)
  return fallback.slice(0, 200)
}
const makeToken = (rootId, segments) => {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', TOKEN_KEY, iv)
  const data = Buffer.concat([cipher.update(JSON.stringify({ r: rootId, s: segments }), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')
}
const validSegments = (segments) => Array.isArray(segments)
  && segments.length <= 64
  && segments.every((segment) => typeof segment === 'string' && segment.length > 0 && segment.length <= 255
    && segment !== '.' && segment !== '..' && !segment.includes('/') && !segment.includes('\\') && !segment.includes('\0'))
const parseToken = (token) => {
  if (typeof token !== 'string' || token.length === 0 || token.length > 8192) throw new Error('project-folder-unknown')
  let parsed
  try {
    const packed = Buffer.from(token, 'base64url')
    if (packed.length < 29) throw new Error('short-token')
    const decipher = createDecipheriv('aes-256-gcm', TOKEN_KEY, packed.subarray(0, 12))
    decipher.setAuthTag(packed.subarray(12, 28))
    const data = Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString('utf8')
    parsed = JSON.parse(data)
  } catch { throw new Error('project-folder-unknown') }
  if (parsed === null || typeof parsed !== 'object' || typeof parsed.r !== 'string' || parsed.r.length === 0 || parsed.r.length > 200 || !validSegments(parsed.s)) {
    throw new Error('project-folder-unknown')
  }
  return { rootId: parsed.r, segments: parsed.s }
}

const categoryFor = (relativePath) => {
  const parts = relativePath.split('/')
  const name = parts[parts.length - 1].toLowerCase()
  const dirs = parts.slice(0, -1).map((part) => part.toLowerCase())
  if (dirs.some((dir) => DEPS_DIRS.has(dir) || dir.endsWith('.egg-info'))) return 'deps'
  if (dirs.some((dir) => GIT_DIRS.has(dir))) return 'git'
  if (dirs.some((dir) => BUILD_DIRS.has(dir))) return 'build'
  if (dirs.some((dir) => CACHE_DIRS.has(dir) || dir.endsWith('-cache') || dir.startsWith('.cache'))) return 'cache'
  if (dirs.some((dir) => BACKUP_DIRS.has(dir)) || BACKUP_EXTENSIONS.test(name) || BACKUP_SUFFIX.test(name)) return 'backup'
  if (dirs.some((dir) => TEMP_DIRS.has(dir) || dir.startsWith('tmp-') || dir.startsWith('temp-') || dir.startsWith('.tmp-')) || TEMP_EXTENSIONS.test(name)) return 'temp'
  if (dirs.some((dir) => DATA_DIRS.has(dir)) || DATA_EXTENSIONS.has(extname(name).toLowerCase())) return 'data'
  if (dirs.some((dir) => SOURCE_DIRS.has(dir)) || SOURCE_EXTENSIONS.has(extname(name).toLowerCase())) return 'source'
  return 'other'
}
const typeName = (name) => extname(name).toLowerCase() || '(none)'

const addLargest = (largest, entry) => {
  if (largest.length < MAX_LARGEST) {
    largest.push(entry)
    return
  }
  let smallest = 0
  for (let i = 1; i < largest.length; i += 1) {
    if (largest[i].size < largest[smallest].size) smallest = i
  }
  if (entry.size > largest[smallest].size) largest[smallest] = entry
}
const addType = (types, name, bytes) => {
  const key = types.has(name) || types.size < MAX_TYPES ? name : '(other)'
  const entry = types.get(key) ?? { name: key, bytes: 0, files: 0 }
  entry.bytes += bytes
  entry.files += 1
  types.set(key, entry)
}
const sortTree = (node) => {
  node.children.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
  for (const child of node.children) sortTree(child)
}
const emptySkipReasons = () => Object.fromEntries(SKIP_REASONS.map((reason) => [reason, 0]))
const fsFailureReason = (error) => (error?.code === 'EACCES' || error?.code === 'EPERM' ? 'permission' : 'other')
const folderOf = (relativePath) => {
  const slash = relativePath.indexOf('/')
  return slash < 0 ? '' : relativePath.slice(0, slash)
}
const createCategoryLedger = (names) => {
  const map = new Map(names.map((name) => [name, { name, bytes: 0, files: 0, folders: new Map() }]))
  return {
    add(category, folder, bytes) {
      const entry = map.get(category)
      if (entry === undefined) return
      entry.bytes += bytes
      entry.files += 1
      const key = entry.folders.has(folder) || entry.folders.size < MAX_FOLDER_BUCKETS || folder === ''
        ? folder
        : '(other)'
      const bucket = entry.folders.get(key) ?? { name: key, bytes: 0 }
      bucket.bytes += bytes
      entry.folders.set(key, bucket)
    },
    finish() {
      return names.map((name) => {
        const entry = map.get(name)
        return {
          name: entry.name,
          bytes: entry.bytes,
          files: entry.files,
          folders: [...entry.folders.values()]
            .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
            .slice(0, 10)
            .map((folder) => ({ name: folder.name, bytes: folder.bytes })),
        }
      })
    },
  }
}
// 先保留按容量排序的大目录，再在超预算时反复移除最小叶子；父节点字节仍包含被剪掉的子树。
const pruneTree = (root, stats) => {
  const order = (a, b) => b.bytes - a.bytes || b.files - a.files || a.name.localeCompare(b.name)
  const enforce = (node, depth) => {
    if (depth >= MAX_TREE_DEPTH) {
      if (node.children.length > 0) {
        node.children = []
        stats.treeTrimmed = true
      }
      return
    }
    node.children.sort(order)
    if (node.children.length > MAX_TREE_CHILDREN) {
      node.children = node.children.slice(0, MAX_TREE_CHILDREN)
      stats.treeTrimmed = true
    }
    for (const child of node.children) enforce(child, depth + 1)
  }
  enforce(root, 0)
  const parentOf = new Map()
  const heap = []
  const less = (a, b) => (a.bytes - b.bytes || a.files - b.files || a.name.localeCompare(b.name)) < 0
  const push = (node) => {
    heap.push(node)
    let index = heap.length - 1
    while (index > 0) {
      const parent = (index - 1) >> 1
      if (!less(heap[index], heap[parent])) break
      ;[heap[index], heap[parent]] = [heap[parent], heap[index]]
      index = parent
    }
  }
  const pop = () => {
    const top = heap[0]
    const last = heap.pop()
    if (heap.length > 0) {
      heap[0] = last
      let index = 0
      for (;;) {
        const left = index * 2 + 1
        const right = left + 1
        let smallest = index
        if (left < heap.length && less(heap[left], heap[smallest])) smallest = left
        if (right < heap.length && less(heap[right], heap[smallest])) smallest = right
        if (smallest === index) break
        ;[heap[index], heap[smallest]] = [heap[smallest], heap[index]]
        index = smallest
      }
    }
    return top
  }
  let count = 0
  const pending = [[root, null]]
  while (pending.length > 0) {
    const [node, parent] = pending.pop()
    count += 1
    if (parent !== null) parentOf.set(node, parent)
    if (node !== root && node.children.length === 0) push(node)
    for (const child of node.children) pending.push([child, node])
  }
  while (count > MAX_TREE_NODES && heap.length > 0) {
    const node = pop()
    const parent = parentOf.get(node)
    if (parent === undefined) continue
    const index = parent.children.indexOf(node)
    if (index < 0) continue
    parent.children.splice(index, 1)
    count -= 1
    stats.treeTrimmed = true
    if (parent.children.length === 0 && parent !== root) push(parent)
  }
}
const publicStatus = (job) => {
  const end = job.endedAt ?? Date.now()
  return {
    state: job.state,
    files: job.files,
    dirs: job.dirs,
    bytes: job.bytes,
    skipped: job.skipped,
    seconds: Math.round(Math.max(0, end - job.startedAt) / 100) / 10,
    ...(job.state === 'failed' && job.error !== undefined ? { error: job.error } : {}),
    ...(job.report === undefined ? {} : { report: job.report }),
  }
}

async function scanTree({ rootPath, rootName, categoryFor, priorityChild = null, signal, job = null, entryBudget = MAX_SCAN_ENTRIES, expectedDevice, failureCode, budget = null }) {
  const activeSignal = combineSignals(budget, signal)
  const readStat = typeof budget?.stat === 'function' ? (path) => budget.stat(path) : lstat
  const step = typeof budget?.step === 'function' ? () => budget.step() : null
  if (isAbort(activeSignal)) throw abortError(activeSignal)
  let rootInfo
  try {
    rootInfo = await readStat(rootPath)
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error(failureCode)
    if (expectedDevice !== undefined && rootInfo.dev !== expectedDevice) throw new Error(failureCode)
    if (await realpath(rootPath) !== rootPath) throw new Error(failureCode)
  } catch (error) {
    if (isAbort(activeSignal)) throw abortError(activeSignal)
    if (error?.message === failureCode) throw error
    throw new Error(failureCode)
  }
  const device = rootInfo.dev
  const rootNode = { name: rootName, bytes: 0, files: 0, children: [] }
  const treeBudget = { remaining: MAX_TREE_RECORDS - 1 }
  const seenLinks = new Set()
  const largest = []
  const types = new Map()
  const categories = createCategoryLedger(categoryFor.names)
  const stats = {
    bytes: 0,
    allocated: 0,
    files: 0,
    dirs: 1,
    skipped: 0,
    duplicates: 0,
    incomplete: false,
    treeTrimmed: false,
    skippedReasons: emptySkipReasons(),
  }
  const sync = () => {
    if (job === null || job.state !== 'running') return
    job.files = stats.files
    job.dirs = stats.dirs
    job.bytes = stats.bytes
    job.skipped = stats.skipped
  }
  const skip = (reason, missing = true) => {
    stats.skipped += 1
    stats.skippedReasons[reason] += 1
    if (missing) stats.incomplete = true
    sync()
  }
  sync()
  let entriesSeen = 0
  let budgetExhausted = false
  let priorityHandled = false
  const visit = async (dirPath, relativeDir, depth, node) => {
    if (isAbort(activeSignal)) throw abortError(activeSignal)
    if (budgetExhausted) return { bytes: 0, files: 0 }
    let real
    try {
      real = await realpath(dirPath)
    } catch (error) {
      if (isAbort(activeSignal)) throw abortError(activeSignal)
      if (depth === 0) throw new Error(failureCode)
      if (error?.code === 'ENOENT') return { bytes: 0, files: 0 }
      skip(fsFailureReason(error))
      return { bytes: 0, files: 0 }
    }
    if (isAbort(activeSignal)) throw abortError(activeSignal)
    if (real !== resolve(dirPath)) {
      if (depth === 0) throw new Error(failureCode)
      skip('link', false)
      return { bytes: 0, files: 0 }
    }
    let dir
    try {
      dir = await opendir(dirPath)
    } catch (error) {
      if (isAbort(activeSignal)) throw abortError(activeSignal)
      if (depth === 0) throw new Error(failureCode)
      if (error?.code === 'ENOENT') return { bytes: 0, files: 0 }
      skip(fsFailureReason(error))
      return { bytes: 0, files: 0 }
    }
    if (isAbort(activeSignal)) {
      await dir.close().catch(() => {})
      throw abortError(activeSignal)
    }
    const local = { bytes: 0, files: 0 }
    try {
      // 先读 pnpm store，让共享 inode 的容量先归属 store，而不是各 profile 的硬链接。
      if (depth === 0 && priorityChild !== null && relativeDir === '') {
        const childPath = join(dirPath, priorityChild)
        let priorityInfo = null
        try { priorityInfo = await readStat(childPath) } catch {
          if (isAbort(activeSignal)) throw abortError(activeSignal)
        }
        if (priorityInfo !== null && !priorityInfo.isSymbolicLink() && priorityInfo.isDirectory() && priorityInfo.dev === device) {
          if (entriesSeen >= entryBudget) {
            budgetExhausted = true
            skip('limit')
          } else {
            if (step) await step()
            entriesSeen += 1
            priorityHandled = true
            stats.dirs += 1
            let childNode = null
            if (node !== null && treeBudget.remaining > 0) {
              childNode = { name: priorityChild, bytes: 0, files: 0, children: [] }
              node.children.push(childNode)
              treeBudget.remaining -= 1
            } else {
              stats.treeTrimmed = true
            }
            const sub = await visit(childPath, priorityChild, depth + 1, childNode)
            local.bytes += sub.bytes
            local.files += sub.files
            if (childNode !== null) {
              childNode.bytes = sub.bytes
              childNode.files = sub.files
            }
            sync()
          }
        }
      }
      for await (const entry of dir) {
        if (isAbort(activeSignal)) throw abortError(activeSignal)
        if (budgetExhausted) break
        if (depth === 0 && priorityHandled && entry.name === priorityChild) continue
        if (entriesSeen >= entryBudget) {
          budgetExhausted = true
          skip('limit')
          break
        }
        if (step) await step()
        entriesSeen += 1
        if (!step && (entriesSeen & 63) === 0) {
          await new Promise((resolveTick) => setImmediate(resolveTick))
          if (isAbort(activeSignal)) throw abortError(activeSignal)
        }
        const childPath = join(dirPath, entry.name)
        const childRelative = relativeDir === '' ? entry.name : relativeDir + '/' + entry.name
        let info
        try {
          info = await readStat(childPath)
        } catch (error) {
          if (isAbort(activeSignal)) throw abortError(activeSignal)
          if (error?.code === 'ENOENT') continue
          skip(fsFailureReason(error))
          continue
        }
        if (info.isSymbolicLink()) {
          skip('link', false)
          continue
        }
        if (info.dev !== device) {
          skip('device')
          continue
        }
        if (info.isDirectory()) {
          if (depth >= MAX_SCAN_DEPTH) {
            skip('limit')
            continue
          }
          stats.dirs += 1
          let childNode = null
          if (node !== null && treeBudget.remaining > 0) {
            childNode = { name: entry.name, bytes: 0, files: 0, children: [] }
            node.children.push(childNode)
            treeBudget.remaining -= 1
          } else {
            stats.treeTrimmed = true
          }
          const sub = await visit(childPath, childRelative, depth + 1, childNode)
          local.bytes += sub.bytes
          local.files += sub.files
          if (childNode !== null) {
            childNode.bytes = sub.bytes
            childNode.files = sub.files
          }
          sync()
          if (budgetExhausted) break
          continue
        }
        if (!info.isFile()) {
          skip('other')
          continue
        }
        if (info.nlink > 1) {
          const key = info.dev + ':' + info.ino
          if (seenLinks.has(key)) {
            stats.duplicates += 1
            sync()
            continue
          }
          if (seenLinks.size >= MAX_HARDLINK_KEYS) {
            skip('limit')
            continue
          }
          seenLinks.add(key)
        }
        const bytes = Number(info.size) || 0
        stats.bytes += bytes
        stats.files += 1
        stats.allocated += (Number(info.blocks) || 0) * 512
        local.bytes += bytes
        local.files += 1
        addLargest(largest, { path: childRelative, size: bytes, mtime: Number.isFinite(info.mtimeMs) ? info.mtimeMs : 0 })
        addType(types, typeName(entry.name), bytes)
        categories.add(categoryFor.classify(childRelative), folderOf(childRelative), bytes)
        sync()
      }
    } finally {
      await dir.close().catch(() => {})
    }
    if (isAbort(activeSignal)) throw abortError(activeSignal)
    return local
  }
  const root = await visit(rootPath, '', 0, rootNode)
  rootNode.bytes = root.bytes
  rootNode.files = root.files
  pruneTree(rootNode, stats)
  sortTree(rootNode)
  return {
    name: rootName,
    bytes: stats.bytes,
    allocated: stats.allocated,
    files: stats.files,
    dirs: stats.dirs,
    skipped: stats.skipped,
    duplicates: stats.duplicates,
    partial: stats.incomplete || stats.treeTrimmed || stats.skipped > 0,
    incomplete: stats.incomplete,
    treeTrimmed: stats.treeTrimmed,
    skippedReasons: { ...stats.skippedReasons },
    tree: rootNode,
    largest: largest.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path)).slice(0, MAX_LARGEST),
    types: [...types.values()].sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name)),
    categories: categories.finish(),
  }
}

const PROJECT_CATEGORY_FOR = { names: CATEGORY_NAMES, classify: categoryFor }

async function scanFolder(folder, budget, job, entryBudget = MAX_SCAN_ENTRIES) {
  return scanTree({
    rootPath: folder.target,
    rootName: folder.name,
    categoryFor: PROJECT_CATEGORY_FOR,
    signal: budget?.signal,
    budget,
    job,
    entryBudget,
    expectedDevice: folder.device,
    failureCode: 'project-scan-failed',
  })
}

function classifySystemPath(relativePath) {
  const parts = relativePath.split('/').map((part) => part.toLowerCase())
  const first = parts[0]
  const last = parts[parts.length - 1]
  if (first === '.pnpm-store') return 'store'
  if (first === 'sessions') return 'sessions'
  if (first === 'backups') return parts[1] !== undefined && (parts[1].startsWith('.restore-plan-') || parts[1].startsWith('.restore-rollback-')) ? 'temp' : 'backups'
  if (first === 'attachments') return parts[1] === 'v1' && parts[2] === 'tmp' ? 'temp' : 'attachments'
  if (first === 'cache') return 'temp'
  if (first === 'logs') return 'logs'
  if (first === 'profiles') {
    const area = parts[2]
    if (area === undefined) return 'plugins'
    if (area === '.plugin-manager' && parts[3] === 'logs') return 'logs'
    if (area === '.dsh-market' || area === 'data') return 'pluginData'
    if (area.startsWith('dsh-service-') && area.endsWith('.json')) return 'pluginData'
    if (area === 'logs' || last.endsWith('.log')) return 'logs'
    return 'plugins'
  }
  if (first === 'node_modules') return 'plugins'
  if (first === 'storages') return parts[1] !== undefined && parts[1].startsWith('session_projcache') ? 'sessions' : 'pluginData'
  if (first === 'dsh-market' || first === '.dsh-market') {
    return last === 'log.ndjson' || last === 'drain.ndjson' || parts.includes('logs') ? 'logs' : 'pluginData'
  }
  if (parts.length === 1 && SYSTEM_PLUGIN_ROOT_FILE.test(first)) return 'pluginData'
  if (last.endsWith('.log')) return 'logs'
  return 'other'
}

const SYSTEM_CATEGORY_FOR = { names: SYSTEM_CATEGORY_NAMES, classify: classifySystemPath }

async function diskStats(rootPath) {
  try {
    const info = await statfs(rootPath, { bigint: true })
    return {
      total: Number(info.blocks * info.bsize),
      available: Number(info.bavail * info.bsize),
      free: Number(info.bfree * info.bsize),
    }
  } catch {
    return null
  }
}

export async function scanSystemSpace(home, signal, options = {}) {
  if (typeof home !== 'string' || home === '') throw new Error('system-scan-failed')
  const rootPath = resolve(home)
  const budget = options.budget ?? null
  const activeSignal = combineSignals(budget, signal)
  const readStat = typeof budget?.stat === 'function' ? (path) => budget.stat(path) : lstat
  if (isAbort(activeSignal)) throw abortError(activeSignal)
  try {
    const info = await readStat(rootPath)
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(rootPath) !== rootPath) throw new Error('system-scan-failed')
  } catch (error) {
    if (isAbort(activeSignal)) throw abortError(activeSignal)
    if (error?.message === 'system-scan-failed') throw error
    throw new Error('system-scan-failed')
  }
  const report = await scanTree({
    rootPath,
    rootName: basename(rootPath) || 'DSH',
    categoryFor: SYSTEM_CATEGORY_FOR,
    priorityChild: '.pnpm-store',
    signal,
    job: options.job ?? null,
    entryBudget: options.entryBudget ?? MAX_SCAN_ENTRIES,
    failureCode: 'system-scan-failed',
    budget,
  })
  if (isAbort(activeSignal)) throw abortError(activeSignal)
  const disk = await diskStats(rootPath)
  if (isAbort(activeSignal)) throw abortError(activeSignal)
  return { ...report, disk }
}

export function createProjectRoutes({ ctx, rpcFailure, onReport, scanEntryBudget = MAX_SCAN_ENTRIES, coordinator = createScanCoordinator() }) {
  const jobs = new Map()
  const failure = (code) => rpcFailure(new Error(code))
  const pruneCompleted = () => {
    const completed = [...jobs].filter(([, job]) => job.state !== 'running')
    for (const [id] of completed.slice(0, Math.max(0, completed.length - MAX_COMPLETED_REPORTS))) jobs.delete(id)
  }

  async function listRoots() {
    const registry = ctx?.get?.('workspaceRegistry')
    if (registry === undefined || typeof registry.list !== 'function') return { roots: [], partial: true }
    let listed
    try {
      listed = registry.list()
      listed = Array.isArray(listed) ? listed : [...listed]
    } catch {
      return { roots: [], partial: true }
    }
    const roots = []
    const seen = new Set()
    let partial = false
    for (const workspace of listed) {
      try {
        const rootId = typeof workspace?.id === 'string' || typeof workspace?.id === 'number' ? String(workspace.id) : ''
        const resolved = workspaceDirectory(registry, workspace)
        if (rootId === '' || resolved === undefined) {
          partial = true
          continue
        }
        if (await realpath(resolved) !== resolved) {
          partial = true
          continue
        }
        const info = await lstat(resolved)
        if (!info.isDirectory() || info.isSymbolicLink()) {
          partial = true
          continue
        }
        if (seen.has(resolved)) continue
        seen.add(resolved)
        roots.push({ rootId, path: resolved, name: displayName(workspace.title, basename(resolved) || 'root') })
      } catch {
        partial = true
      }
    }
    return { roots, partial }
  }

  async function resolveFolder(token) {
    const { rootId, segments } = parseToken(token)
    const { roots, partial } = await listRoots()
    const root = roots.find((candidate) => candidate.rootId === rootId)
    if (root === undefined) throw new Error('project-folder-unknown')
    const rootInfo = await lstat(root.path)
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('project-folder-unavailable')
    let target = root.path
    for (const segment of segments) target = join(target, segment)
    const rel = relative(root.path, resolve(target))
    if (rel === '..' || rel.startsWith('..' + sep)) throw new Error('project-folder-unknown')
    if (await realpath(target) !== resolve(target)) throw new Error('project-folder-unknown')
    const info = await lstat(target)
    if (!info.isDirectory() || info.isSymbolicLink() || info.dev !== rootInfo.dev) throw new Error('project-folder-unavailable')
    return {
      rootId,
      segments,
      target,
      device: info.dev,
      name: segments.length === 0 ? root.name : basename(target),
      rootName: root.name,
      partial: partial,
    }
  }

  const projectFolders = async (payload) => {
    try {
      if (payload?.id === undefined || payload?.id === null) {
        const { roots, partial } = await listRoots()
        return {
          ok: true,
          value: {
            folders: roots.map((root) => ({ id: makeToken(root.rootId, []), name: root.name })),
            current: null,
            parents: [],
            partial,
          },
        }
      }
      if (typeof payload.id !== 'string') return failure('project-folder-unknown')
      const folder = await resolveFolder(payload.id)
      let entries = []
      let partial = folder.partial
      try {
        entries = await readdir(folder.target, { withFileTypes: true })
      } catch {
        partial = true
      }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      const folders = []
      for (const entry of entries) {
        if (folders.length >= MAX_FOLDERS) {
          partial = true
          break
        }
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue
        try {
          const info = await lstat(join(folder.target, entry.name))
          if (info.isSymbolicLink() || !info.isDirectory() || info.dev !== folder.device) {
            if (info.isSymbolicLink() || info.dev !== folder.device) partial = true
            continue
          }
          folders.push({
            id: makeToken(folder.rootId, [...folder.segments, entry.name]),
            name: entry.name,
          })
        } catch {
          partial = true
        }
      }
      folders.sort((a, b) => a.name.localeCompare(b.name))
      const parents = []
      for (let i = 0; i < folder.segments.length; i += 1) {
        parents.push({
          id: makeToken(folder.rootId, folder.segments.slice(0, i)),
          name: i === 0 ? folder.rootName : folder.segments[i - 1],
        })
      }
      return {
        ok: true,
        value: {
          folders,
          current: { id: payload.id, name: folder.name },
          parents,
          partial,
        },
      }
    } catch (error) {
      const code = error?.message === 'project-folder-unknown' ? 'project-folder-unknown' : 'project-folder-unavailable'
      return failure(code)
    }
  }

  const projectStart = async (payload) => {
    try {
      if (typeof payload?.id !== 'string') return failure('project-folder-unknown')
      const folder = await resolveFolder(payload.id)
      const budget = coordinator.acquire('project')
      if (!budget) return failure('project-busy')
      pruneCompleted()
      const jobId = randomUUID()
      const job = {
        id: jobId,
        state: 'running',
        startedAt: Date.now(),
        endedAt: null,
        files: 0,
        dirs: 0,
        bytes: 0,
        skipped: 0,
        budget,
        error: undefined,
        report: undefined,
      }
      jobs.set(jobId, job)
      void (async () => {
        try {
          const report = await scanFolder(folder, budget, job, scanEntryBudget)
          if (job.state !== 'running') return
          if (budget.signal?.aborted) throw budget.signal.reason ?? new Error('scan-cancelled')
          job.state = 'done'
          job.endedAt = Date.now()
          job.report = { ...report, jobId }
          if (typeof onReport === 'function') {
            try {
              const pending = onReport(job.report)
              if (pending !== null && typeof pending?.catch === 'function') pending.catch(() => {})
            } catch { /* 摘要回调不得影响扫描结果 */ }
          }
        } catch (error) {
          if (job.state === 'running') {
            const reason = budget.signal?.reason
            job.state = reason?.message === 'scan-cancelled' || (reason === undefined && error?.name === 'AbortError') ? 'cancelled' : 'failed'
            if (job.state === 'failed' && (reason?.message === 'scan-timeout' || reason?.message === 'scan-limit')) job.error = reason.message
            job.endedAt = Date.now()
          }
        } finally {
          budget.release?.()
          pruneCompleted()
        }
      })()
      return { ok: true, value: { jobId } }
    } catch (error) {
      const code = error?.message === 'project-folder-unknown' ? 'project-folder-unknown' : 'project-folder-unavailable'
      return failure(code)
    }
  }

  const projectStatus = async (payload) => {
    const job = typeof payload?.jobId === 'string' ? jobs.get(payload.jobId) : undefined
    if (job === undefined) return failure('project-job-unknown')
    return { ok: true, value: publicStatus(job) }
  }

  const projectCancel = async (payload) => {
    const job = typeof payload?.jobId === 'string' ? jobs.get(payload.jobId) : undefined
    if (job === undefined) return failure('project-job-unknown')
    if (job.state === 'running') {
      job.state = 'cancelled'
      job.endedAt = Date.now()
      job.budget?.cancel?.()
    }
    return { ok: true, value: {} }
  }

  function dispose() {
    for (const job of jobs.values()) {
      if (job.state === 'running') {
        job.state = 'cancelled'
        job.endedAt = Date.now()
        job.budget?.cancel?.()
      }
    }
    jobs.clear()
  }
  if (ctx !== undefined && typeof ctx.effect === 'function') {
    ctx.effect(() => () => dispose(), 'dsh-service project space')
  }

  return {
    'project-folders': { feature: 'spaceCleanup', handle: projectFolders },
    'project-start': { feature: 'spaceCleanup', handle: projectStart },
    'project-status': { feature: 'spaceCleanup', handle: projectStatus },
    'project-cancel': { feature: 'spaceCleanup', handle: projectCancel },
  }
}
