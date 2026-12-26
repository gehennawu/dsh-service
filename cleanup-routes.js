// 空间清理（cleanup）的 RPC 端点：只读扫描 + 最近扫描记录与历史对比 + 两段式计划/提交。
// 依赖显式注入（工厂解构名单即本模块完整依赖面）；变更类端点带 audit，只挂 loopback channel。

import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { SYSTEM_CATEGORY_NAMES } from './project-space.js'
import { createScanCoordinator } from './scan-coordinator.js'
import { isKnownItemId, ITEM_GROUP } from './space-cleanup.js'

const SYSTEM_CATEGORIES = new Set(SYSTEM_CATEGORY_NAMES)
const HISTORY_FILE_NAME = 'dsh-service-space-history.json'
const HISTORY_MAX_ENTRIES = 1000
const DEFAULT_SETTINGS = Object.freeze({ enabled: false, intervalHours: 24, retentionMode: 'count', retentionValue: 100 })
const HOUR = 3600000

function parseSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const { enabled, intervalHours, retentionMode, retentionValue, startAt } = input
  const minutes = input.intervalMinutes ?? (typeof intervalHours === 'number' ? intervalHours * 60 : NaN)
  if (typeof enabled !== 'boolean' || !Number.isInteger(minutes) || minutes < 15 || minutes > 43200) return null
  if (startAt != null && (!Number.isSafeInteger(startAt) || startAt <= 0 || startAt > 8640000000000000)) return null
  if (!['count', 'days'].includes(retentionMode) || !Number.isInteger(retentionValue)
    || retentionValue < 1 || retentionValue > (retentionMode === 'count' ? HISTORY_MAX_ENTRIES : 365)) return null
  return { enabled, intervalHours: minutes / 60, retentionMode, retentionValue, ...(startAt != null ? { startAt } : {}) }
}

// 以首次计划时间为锚点；跳过已经错过的周期，不把扫描耗时累加到下一次。
export function nextScanTime(settings, now) {
  const period = Math.round(settings.intervalHours * HOUR)
  const start = settings.startAt ?? now + period
  return start > now ? start : start + (Math.floor((now - start) / period) + 1) * period
}

function retain(entries, settings) {
  if (settings.retentionMode === 'count') return entries.slice(0, settings.retentionValue)
  const cutoff = Date.now() - settings.retentionValue * 24 * HOUR
  return entries.filter(entry => Date.parse(entry.scannedAt) >= cutoff).slice(0, HISTORY_MAX_ENTRIES)
}
const HISTORY_MAX_FOLDERS = 200
const HISTORY_MAX_FILE_BYTES = 4 * 1024 * 1024

function historyEstimate(store) {
  const samples = store.history.length ? store.history : [summarizeScan(store.latest)].filter(Boolean)
  if (!samples.length) return null
  const baseBytes = Buffer.byteLength(JSON.stringify({ version: 1, ...store, history: [] }))
  const entryBytes = (Buffer.byteLength(JSON.stringify(samples)) - 1) / samples.length
  return { baseBytes, entryBytes, maxBytes: HISTORY_MAX_FILE_BYTES }
}

const baseId = (id) => String(id).replace(/:\d+$/, '')

function safeCategories(list, allowSet) {
  if (!Array.isArray(list)) return []
  return list
    .filter(c => c && allowSet.has(c.name) && Number.isSafeInteger(c.bytes) && c.bytes > 0 && Number.isSafeInteger(c.files) && c.files >= 0)
    .map(({ name, bytes, files }) => ({ name, bytes, files }))
}

function validItem(item) {
  return isKnownItemId(item?.id) && item.group === ITEM_GROUP[baseId(item.id)]
    && Number.isSafeInteger(item.bytes) && item.bytes >= 0
}

function calcEligibleBytes(items) {
  if (!Array.isArray(items)) return 0
  const inside = items.filter(item => item && item.available !== false && item.group !== 'tmp' && !!item.folder && Number.isFinite(Number(item.bytes)))
  const orphans = inside.find(item => item.id === 'projcache-orphans')?.bytes ?? 0
  return inside.reduce((sum, item) => sum + (item.id === 'projcache-all' ? Math.max(0, Number(item.bytes) - orphans) : Number(item.bytes)), 0)
}

function summarizeScan(record) {
  if (!record || typeof record.scannedAt !== 'string' || !record.scannedAt) return null
  const system = record.system
  if (!system || !Number.isFinite(Number(system.bytes))) return null
  const categories = {}
  for (const entry of safeCategories(system.categories, SYSTEM_CATEGORIES)) categories[entry.name] = entry.bytes
  const children = system.tree?.children
  const folders = Object.fromEntries(Array.isArray(children) ? children.slice(0, HISTORY_MAX_FOLDERS)
    .filter(child => child && typeof child.name === 'string' && Number.isSafeInteger(child.bytes) && child.bytes >= 0)
    .map(child => [child.name, child.bytes]) : [])
  const incomplete = Boolean(system.incomplete ?? system.partial)
  return {
    scannedAt: record.scannedAt,
    bytes: Math.max(0, Math.trunc(Number(system.bytes) || 0)),
    allocated: Math.max(0, Math.trunc(Number(system.allocated) || 0)),
    eligibleBytes: Math.max(0, Math.trunc(calcEligibleBytes(record.items))),
    files: Math.max(0, Math.trunc(Number(system.files) || 0)),
    dirs: Math.max(0, Math.trunc(Number(system.dirs) || 0)),
    diskAvailable: Number.isFinite(Number(system.disk?.available)) ? Math.max(0, Math.trunc(Number(system.disk.available))) : null,
    incomplete,
    categoriesComplete: !incomplete && Array.isArray(system.categories),
    foldersComplete: !incomplete && !system.treeTrimmed && Array.isArray(children) && Object.keys(folders).length === children.length,
    categories,
    folders,
  }
}

function sanitizeHistoryEntry(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.scannedAt !== 'string' || !raw.scannedAt) return null
  if (!Number.isFinite(Number(raw.bytes)) || Number(raw.bytes) < 0) return null
  const categories = {}
  if (raw.categories && typeof raw.categories === 'object') {
    for (const [k, v] of Object.entries(raw.categories)) {
      if (SYSTEM_CATEGORIES.has(k) && Number.isFinite(Number(v)) && Number(v) >= 0) categories[k] = Math.trunc(Number(v))
    }
  }
  const folders = Object.create(null)
  if (raw.folders && typeof raw.folders === 'object') {
    let count = 0
    for (const [k, v] of Object.entries(raw.folders)) {
      if (count >= HISTORY_MAX_FOLDERS) break
      if (k !== '' && k.length <= 255 && Number.isSafeInteger(v) && v >= 0) {
        folders[k] = Math.trunc(Number(v))
        count++
      }
    }
  }
  return {
    scannedAt: raw.scannedAt,
    bytes: Math.trunc(Number(raw.bytes)),
    allocated: Number.isFinite(Number(raw.allocated)) ? Math.max(0, Math.trunc(Number(raw.allocated))) : 0,
    eligibleBytes: Number.isFinite(Number(raw.eligibleBytes)) ? Math.max(0, Math.trunc(Number(raw.eligibleBytes))) : 0,
    files: Number.isFinite(Number(raw.files)) ? Math.max(0, Math.trunc(Number(raw.files))) : 0,
    dirs: Number.isFinite(Number(raw.dirs)) ? Math.max(0, Math.trunc(Number(raw.dirs))) : 0,
    diskAvailable: raw.diskAvailable !== null && raw.diskAvailable !== undefined && Number.isFinite(Number(raw.diskAvailable)) ? Math.max(0, Math.trunc(Number(raw.diskAvailable))) : null,
    incomplete: raw.incomplete === true,
    categoriesComplete: raw.categoriesComplete === true && !raw.incomplete,
    foldersComplete: raw.foldersComplete === true && !raw.incomplete && Object.keys(folders).length === Object.keys(raw.folders ?? {}).length,
    categories,
    folders,
  }
}

function buildSnapshotId(value) {
  const system = value?.system
  const data = {
    scannedAt: value?.scannedAt,
    bytes: Number.isSafeInteger(system?.bytes) ? system.bytes : 0,
    allocated: Number.isSafeInteger(system?.allocated) ? system.allocated : 0,
    disk: system?.disk && Number.isSafeInteger(system.disk.total) && Number.isSafeInteger(system.disk.available)
      ? { total: system.disk.total, available: system.disk.available }
      : null,
    partial: Boolean(system?.incomplete ?? system?.partial),
    categories: safeCategories(system?.categories, SYSTEM_CATEGORIES),
  }
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}

export function createCleanupRoutes({ spaceCleanup, rpcFailure, ctx, dshHome,
  coordinator = createScanCoordinator(), hostBusy = () => false,
  isEnabled = () => true, subscribeEnabled = null }) {
  let snapshot
  const remember = value => ({ scannedAt: value?.scannedAt, id: buildSnapshotId(value) })
  let loading
  let writes = Promise.resolve()
  let pendingScan
  let running
  let commitSeq = 0
  const runningInfo = () => running ? { id: running.id, background: running.background } : null
  let committing = false
  let store = { latest: null, history: [], settings: DEFAULT_SETTINGS }
  let disposed = false, generation = 0, cancelTimer, nextAt = null
  const historyFile = typeof dshHome === 'string' && dshHome !== '' ? join(dshHome, HISTORY_FILE_NAME) : null

  const ensureStoreLoaded = () => loading ??= loadStore()

  // 扫描和提交共用写队列，保证清理后的空快照不会被较早开始的扫描覆盖。
  function serialize(operation) {
    const result = writes.then(ensureStoreLoaded).then(operation).catch(rpcFailure)
    writes = result.catch(() => {})
    return result
  }

  async function loadStore() {
    if (!historyFile) return store
    try {
      const resolvedFile = resolve(historyFile)
      if (await realpath(resolvedFile) !== resolvedFile) return store
      const info = await lstat(resolvedFile)
      if (!info.isFile() || info.isSymbolicLink() || info.size > HISTORY_MAX_FILE_BYTES) return store
      const parsed = JSON.parse(await readFile(resolvedFile, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) return store
      const history = Array.isArray(parsed.history) ? parsed.history.map(sanitizeHistoryEntry).filter(Boolean).slice(0, HISTORY_MAX_ENTRIES) : []
      const latest = parsed.latest && typeof parsed.latest === 'object' && typeof parsed.latest.scannedAt === 'string'
        ? {
            scannedAt: parsed.latest.scannedAt,
            items: Array.isArray(parsed.latest.items) ? parsed.latest.items.filter(item => validItem(item) && typeof item.available === 'boolean') : [],
            warnings: Array.isArray(parsed.latest.warnings) ? parsed.latest.warnings : [],
            plugins: parsed.latest.plugins ?? null,
            system: parsed.latest.system ?? null,
          }
        : null
      const settings = parseSettings(parsed.settings) ?? DEFAULT_SETTINGS
      store = { latest, history: retain(history, settings), settings }
      if (latest && !disposed) snapshot = remember(latest)
    } catch { /* 缺失或损坏时视为空历史 */ }
    return store
  }

  async function saveStore(next = store) {
    if (!historyFile || !dshHome || disposed) return false
    try {
      const resolvedHome = resolve(dshHome)
      if (await realpath(resolvedHome) !== resolvedHome) return false
      const persisted = { version: 1, ...next }
      let payload = JSON.stringify(persisted)
      // 超大目录树优先让出空间，不丢设置，也不把裁剪后的目录当作完整基线。
      if (Buffer.byteLength(payload) > HISTORY_MAX_FILE_BYTES && next.latest?.system) {
        const system = next.latest.system
        persisted.latest = { ...next.latest, system: { ...system, largest: [], treeTrimmed: true,
          tree: { ...system.tree, children: (system.tree?.children ?? []).map(child => ({ ...child, children: [] })) } } }
        payload = JSON.stringify(persisted)
      }
      // 极多一级目录时优先省略最老摘要的目录明细，保留时间、总量与分类。
      let excess = Buffer.byteLength(payload) - HISTORY_MAX_FILE_BYTES
      if (excess > 0) {
        persisted.history = [...next.history]
        for (let i = persisted.history.length - 1; i >= 0 && excess > 0; i--) {
          const entry = persisted.history[i]
          const compact = { ...entry, folders: {}, foldersComplete: false }
          excess -= Buffer.byteLength(JSON.stringify(entry)) - Buffer.byteLength(JSON.stringify(compact))
          persisted.history[i] = compact
        }
        payload = JSON.stringify(persisted)
        if (Buffer.byteLength(payload) > HISTORY_MAX_FILE_BYTES) return false
      }
      const tmp = historyFile + '.' + randomUUID()
      try {
        await writeFile(tmp, payload, { flag: 'wx', mode: 0o600 })
        if (disposed) throw new Error('disposed')
        await rename(tmp, historyFile)
        next.history = persisted.history
        return true
      } catch {
        await unlink(tmp).catch(() => {})
        return false
      }
    } catch { return false }
  }

  function pushHistory(record) {
    const entry = summarizeScan(record)
    if (!entry) return false
    const filtered = store.history.filter(existing => existing.scannedAt !== entry.scannedAt)
    store.history = retain([entry, ...filtered], store.settings)
    return true
  }

  const invalidate = () => { snapshot = undefined }
  function armTimer() {
    const own = ++generation
    cancelTimer?.()
    cancelTimer = undefined
    nextAt = null
    if (disposed || !store.settings.enabled || !isEnabled()) return
    const now = Date.now()
    nextAt = nextScanTime(store.settings, now)
    let due = nextAt
    const following = due + Math.round(store.settings.intervalHours * HOUR)
    const tick = async () => {
      if (disposed || own !== generation) return
      if (Date.now() < due) return schedule()
      if (!isEnabled()) return armTimer()
      let retry = true
      try {
        const busy = committing || pendingScan || coordinator.busy || hostBusy() || await spaceCleanup.isBusy?.()
        if (!busy && !disposed && own === generation && !pendingScan && !committing && !coordinator.busy) {
          const result = await scan(own)
          retry = (result?.error?.message ?? result?.error) === 'scan-busy'
        }
      } catch { /* 无法判断繁忙状态时推迟，不能影响正常工作 */ }
      if (disposed || own !== generation) return
      if (retry && Date.now() + 60000 < following) {
        nextAt = due = Date.now() + 60000
        schedule()
      } else armTimer()
    }
    function schedule() {
      // 分段等待，避免 Node 定时器超过 32 位上限时立即触发。
      cancelTimer?.()
      const delay = Math.min(24 * HOUR, Math.max(1, due - Date.now()))
      const timer = ctx?.get('std:timer') ?? ctx?.get('timer')
      if (timer?.timeout) cancelTimer = timer.timeout(tick, delay)
      else {
        const handle = setTimeout(tick, delay)
        handle.unref()
        cancelTimer = () => clearTimeout(handle)
      }
    }
    schedule()
  }
  ctx?.effect(() => {
    void ensureStoreLoaded().then(armTimer)
    let unsubscribe
    if (typeof subscribeEnabled === 'function') {
      try { unsubscribe = subscribeEnabled(() => { armTimer() }) } catch { unsubscribe = undefined }
    }
    return () => {
      disposed = true
      cancelTimer?.()
      running?.cancel()
      invalidate()
      if (typeof unsubscribe === 'function') unsubscribe()
    }
  }, 'dsh-service cleanup scan schedule')
  const failure = (kind = 'internal-error') => rpcFailure(new Error(kind))

  const visibleHistory = () => retain(store.history, store.settings).filter(entry => entry.scannedAt !== store.latest?.scannedAt)

  function scan(scheduledGeneration) {
    if (pendingScan) return pendingScan
    if (disposed || committing) return failure('scan-busy')
    const budget = coordinator.acquire(scheduledGeneration === undefined ? 'system' : 'scheduled')
    if (!budget) return failure('scan-busy')
    running = budget
    const request = (async () => {
      try {
        await ensureStoreLoaded()
        budget.signal.throwIfAborted()
        if (disposed || (budget.background && (scheduledGeneration !== generation || hostBusy()))) return failure('scan-busy')
        const seq = commitSeq
        let value
        try { value = await spaceCleanup.scan(budget) }
        catch (error) { throw budget.signal.reason ?? error }
        budget.signal.throwIfAborted()
        if (disposed) return failure('scan-cancelled')
        // 仅发布快照与原子落盘进写队列，不阻塞扫描期间的设置保存。
        return await serialize(async () => {
          budget.signal.throwIfAborted()
          if (disposed || commitSeq !== seq) return failure('scan-cancelled')
          const incomplete = !value.system || value.system.incomplete
          if (incomplete) {
            if (store.latest || budget.background) return failure('scan-incomplete')
            // 首次扫描无已有完整快照时允许返回只读结果供查看与清理，但不覆盖持久化的完整基线。
            running = undefined
            const record = {
              scannedAt: value.scannedAt || new Date().toISOString(),
              items: Array.isArray(value.items) ? value.items : [],
              warnings: Array.isArray(value.warnings) ? value.warnings : [],
              plugins: value.plugins ?? null,
              system: value.system ?? null,
            }
            const partialSnap = remember(record)
            return { ok: true, value: { ...value, eligibleBytes: calcEligibleBytes(record.items), scanId: partialSnap.id, history: visibleHistory(), estimate: historyEstimate(store) } }
          }
          // 发布快照前关闭取消窗口；此后只剩原子落盘。
          running = undefined
          if (store.latest) pushHistory(store.latest)
          store.latest = {
            scannedAt: value.scannedAt || new Date().toISOString(),
            items: Array.isArray(value.items) ? value.items : [],
            warnings: Array.isArray(value.warnings) ? value.warnings : [],
            plugins: value.plugins ?? null,
            system: value.system ?? null,
          }
          snapshot = remember(store.latest)
          store.history = visibleHistory()
          await saveStore()
          return { ok: true, value: { ...value, eligibleBytes: calcEligibleBytes(store.latest.items), scanId: snapshot.id, history: store.history, estimate: historyEstimate(store) } }
        })
      } catch (error) {
        return rpcFailure(error)
      }
    })().finally(() => {
      if (running === budget) running = undefined
      budget.release()
      if (pendingScan === request) pendingScan = undefined
    })
    pendingScan = request
    return request
  }

  return {
    'cleanup-settings-save': { feature: 'spaceCleanup', audit: true, handle: payload => serialize(async () => {
      const settings = parseSettings(payload)
      if (!settings) return failure('bad-payload')
      if (settings.enabled && settings.startAt === undefined) {
        settings.startAt = payload.startAt !== null && store.settings.enabled && store.settings.intervalHours === settings.intervalHours && store.settings.startAt
          ? store.settings.startAt : nextScanTime(settings, Date.now())
      }
      const next = { ...store, settings, history: retain(visibleHistory(), settings) }
      if (!await saveStore(next)) return failure('cleanup-settings-write')
      store = next
      armTimer()
      return { ok: true, value: { settings, history: store.history, nextAt, estimate: historyEstimate(store) } }
    }) },
    'cleanup-scan-version': { feature: 'spaceCleanup', handle: async () => {
      await ensureStoreLoaded()
      return { ok: true, value: { scanId: snapshot?.id ?? null, running: runningInfo(), nextAt } }
    } },
    'cleanup-history': { feature: 'spaceCleanup', handle: async () => {
      try {
        await writes
        await ensureStoreLoaded()
        let latest = null
        if (store.latest) {
          if (!snapshot || snapshot.scannedAt !== store.latest.scannedAt) {
            snapshot = remember(store.latest)
          }
          latest = { ...store.latest, eligibleBytes: calcEligibleBytes(store.latest.items), scanId: snapshot.id }
        }
        return { ok: true, value: { latest, history: visibleHistory(), settings: store.settings, nextAt, running: runningInfo(), estimate: historyEstimate(store) } }
      } catch (error) {
        return rpcFailure(error)
      }
    } },
    'cleanup-scan': { feature: 'spaceCleanup', handle: () => scan() },
    'cleanup-scan-cancel': { feature: 'spaceCleanup', audit: true, handle: async payload => {
      if (!running || running.id !== payload?.scanId) return failure('stale')
      running.cancel()
      return { ok: true, value: {} }
    } },
    'cleanup-plan': { feature: 'spaceCleanup', audit: true, handle: async (payload) => {
      const slot = coordinator.acquire('plan')
      if (!slot) return failure('scan-busy')
      try {
        return { ok: true, value: await spaceCleanup.plan(payload, slot) }
      } catch (error) {
        return rpcFailure(error)
      } finally { slot.release() }
    } },
    'cleanup-commit': { feature: 'spaceCleanup', audit: true, handle: (payload) => {
      if (committing) return failure('cleanup-busy')
      if (running?.background) return failure('scan-busy')
      committing = true
      const waitScan = pendingScan
      pendingScan = undefined
      return (waitScan ? waitScan.catch(() => {}) : Promise.resolve()).then(() => serialize(async () => {
        const slot = coordinator.acquire('commit')
        if (!slot) return failure('scan-busy')
        let value
        try { value = await spaceCleanup.commit(payload, slot) } finally { slot.release() }
        const allFailed = Array.isArray(value?.results) && value.results.length > 0 && value.results.every(r => r && r.ok === false)
        if (!allFailed) {
          commitSeq++
          invalidate()
          // 清理完成后将清理前的最近记录归档到历史，同时清空待选缓存以免下次重进误展示刚删掉的旧项
          if (store.latest) {
            pushHistory(store.latest)
            store.latest = null
            await saveStore()
          }
        }
        return { ok: true, value: { ...value, estimate: historyEstimate(store) } }
      })).finally(() => { committing = false })
    } },
  }
}
