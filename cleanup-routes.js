// 空间清理（cleanup）的 RPC 端点：只读扫描 + 最近扫描记录与历史对比 + AI 空间解读 + 两段式计划/提交。
// 依赖显式注入（工厂解构名单即本模块完整依赖面）；变更类端点带 audit，只挂 loopback channel。

import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { SYSTEM_CATEGORY_NAMES } from './project-space.js'
import { createScanCoordinator } from './scan-coordinator.js'
import { isKnownItemId, ITEM_GROUP } from './space-cleanup.js'

const SYSTEM_CATEGORIES = new Set(SYSTEM_CATEGORY_NAMES)
const LOW_RISK_IDS = new Set(['modelsdev-cache', 'market-catalog-served', 'market-discovery-legacy', 'projcache-orphans'])
const SUGGESTION_LEVELS = new Set(['low', 'review', 'keep'])
const SAFE_EXT_RE = /^\.[a-z0-9_-]{1,16}$/i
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
  const samples = store.history.length ? store.history : [summarizeScan(store.latest, true)].filter(Boolean)
  if (!samples.length) return null
  const baseBytes = Buffer.byteLength(JSON.stringify({ version: 1, ...store, history: [] }))
  const entryBytes = (Buffer.byteLength(JSON.stringify(samples)) - 1) / samples.length
  return { baseBytes, entryBytes, maxBytes: HISTORY_MAX_FILE_BYTES }
}

const baseId = (id) => String(id).replace(/:\d+$/, '')
const cleanText = (value, maxLen) => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, maxLen) : ''

function safeCategories(list, allowSet) {
  if (!Array.isArray(list)) return []
  return list
    .filter(c => c && allowSet.has(c.name) && Number.isSafeInteger(c.bytes) && c.bytes > 0 && Number.isSafeInteger(c.files) && c.files >= 0)
    .map(({ name, bytes, files }) => ({ name, bytes, files }))
}

function safeTypes(list) {
  if (!Array.isArray(list)) return []
  return list
    .filter(t => t && (t.name === '(none)' || t.name === '(other)' || (typeof t.name === 'string' && SAFE_EXT_RE.test(t.name)))
      && Number.isSafeInteger(t.bytes) && t.bytes > 0 && Number.isSafeInteger(t.files) && t.files >= 0)
    .slice(0, 10)
    .map(({ name, bytes, files }) => ({ name, bytes, files }))
}

function validItem(item) {
  return isKnownItemId(item?.id) && item.group === ITEM_GROUP[baseId(item.id)]
    && Number.isSafeInteger(item.bytes) && item.bytes >= 0
}

function safeCleanableItems(list) {
  if (!Array.isArray(list)) return []
  return list
    .filter(item => validItem(item) && item.available === true && item.group !== 'tmp')
    .map(item => ({
      id: item.id,
      group: item.group,
      bytes: item.bytes,
      count: Number.isSafeInteger(item.count) ? item.count : 0,
      risk: LOW_RISK_IDS.has(baseId(item.id)) ? 'low' : 'review',
    }))
}

function calcEligibleBytes(items) {
  if (!Array.isArray(items)) return 0
  const inside = items.filter(item => item && item.available !== false && item.group !== 'tmp' && !!item.folder && Number.isFinite(Number(item.bytes)))
  const orphans = inside.find(item => item.id === 'projcache-orphans')?.bytes ?? 0
  return inside.reduce((sum, item) => sum + (item.id === 'projcache-all' ? Math.max(0, Number(item.bytes) - orphans) : Number(item.bytes)), 0)
}

function summarizeScan(record, includeAnalysis = false) {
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
    ...(includeAnalysis ? { analysis: packAnalysis(buildSnapshot(record)) } : {}),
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
    ...(raw.analysis ? { analysis: packAnalysis(restoreAnalysis(raw)) } : {}),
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

function buildSnapshot(value) {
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
    types: safeTypes(system?.types),
    cleanable: safeCleanableItems(value?.items),
  }
  // 同一份扫描在宿主重启后仍有相同标识；仅用于关联只读解读，不是删除授权。
  return { ...data, id: createHash('sha256').update(JSON.stringify(data)).digest('hex') }
}

// 只补充历史摘要缺少的聚合字段，不保存 AI 输出、进度、路径或清理计划。
function packAnalysis(data) {
  return {
    total: data.disk?.total,
    files: data.categories.map(c => [c.name, c.files]),
    types: data.types.map(t => [t.name, t.bytes, t.files]),
    items: data.cleanable.map(i => [i.id, i.group, i.bytes, i.count]),
  }
}

function restoreAnalysis(entry) {
  const rows = list => Array.isArray(list) ? list.filter(Array.isArray) : []
  const { total, files, types, items } = entry.analysis
  return buildSnapshot({
    scannedAt: entry.scannedAt,
    system: {
      bytes: entry.bytes, allocated: entry.allocated, incomplete: entry.incomplete,
      disk: { total, available: entry.diskAvailable },
      categories: rows(files).map(([name, count]) => ({ name, files: count, bytes: entry.categories?.[name] })),
      types: rows(types).map(([name, bytes, files]) => ({ name, bytes, files })),
    },
    items: rows(items).map(([id, group, bytes, count]) => ({ id, group, bytes, count, available: true })),
  })
}

function failureKind(error) {
  const status = error?.status ?? error?.statusCode
  const code = String(error?.code ?? '')
  if (status === 402 || /QUOTA|INSUFFICIENT_BALANCE/.test(code)) return 'quota'
  if (status === 429 || /RATE_LIMIT/.test(code)) return 'limit'
  if ([401, 403].includes(status) || /AUTH|API_KEY/.test(code)) return 'auth'
  if (status === 404 || /MODEL_NOT_FOUND/.test(code)) return 'model'
  if ([408, 504].includes(status) || /TIMEOUT|TIMEDOUT/.test(code) || error?.message === 'describe-timeout') return 'timeout'
  return 'provider'
}

export function createCleanupRoutes({ spaceCleanup, rpcFailure, ctx, dshHome, listSkillModels, collectLlmText,
  coordinator = createScanCoordinator(), hostBusy = () => false }) {
  let snapshot, active
  const snapshots = new Map()
  const remember = value => {
    const data = buildSnapshot(value)
    snapshots.set(data.id, data)
    return data
  }
  const pruneSnapshots = () => {
    const retained = new Set(retain(store.history, store.settings).map(entry => entry.scannedAt))
    for (const [id, data] of snapshots) {
      if (data !== snapshot && !retained.has(data.scannedAt)) snapshots.delete(id)
    }
  }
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
      if (latest && !disposed) {
        for (const entry of store.history) {
          if (!entry.analysis) continue
          const data = restoreAnalysis(entry)
          snapshots.set(data.id, data)
        }
        snapshot = remember(latest)
      }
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
    const entry = summarizeScan(record, true)
    if (!entry) return false
    const filtered = store.history.filter(existing => existing.scannedAt !== entry.scannedAt)
    store.history = retain([entry, ...filtered], store.settings)
    return true
  }

  const invalidate = () => { snapshot = undefined; snapshots.clear(); active?.abort() }
  function armTimer() {
    const own = ++generation
    cancelTimer?.()
    cancelTimer = undefined
    nextAt = null
    if (disposed || !store.settings.enabled) return
    const now = Date.now()
    nextAt = nextScanTime(store.settings, now)
    let due = nextAt
    const following = due + Math.round(store.settings.intervalHours * HOUR)
    const tick = async () => {
      if (disposed || own !== generation) return
      if (Date.now() < due) return schedule()
      let retry = true
      try {
        const busy = active || committing || pendingScan || coordinator.busy || hostBusy() || await spaceCleanup.isBusy?.()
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
      const timer = ctx?.get('timer')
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
    return () => { disposed = true; cancelTimer?.(); running?.cancel(); invalidate() }
  }, 'dsh-service cleanup analysis and scan schedule')
  const failure = (kind = 'model') => rpcFailure(new Error(kind))
  const status = log => ({ ...log, seconds: Math.floor(((log.ended ?? Date.now()) - log.started) / 1000) })

  const visibleHistory = () => retain(store.history, store.settings).filter(entry => entry.scannedAt !== store.latest?.scannedAt)
  const publicHistory = (list = visibleHistory()) => list.map(({ analysis, ...summary }) => summary)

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
        if (disposed || (budget.background && (scheduledGeneration !== generation || active || hostBusy()))) return failure('scan-busy')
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
            return { ok: true, value: { ...value, eligibleBytes: calcEligibleBytes(record.items), scanId: partialSnap.id, history: publicHistory(), estimate: historyEstimate(store) } }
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
          pruneSnapshots()
          await saveStore()
          return { ok: true, value: { ...value, eligibleBytes: calcEligibleBytes(store.latest.items), scanId: snapshot.id, history: publicHistory(store.history), estimate: historyEstimate(store) } }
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
    'cleanup-settings-save': { audit: true, handle: payload => serialize(async () => {
      const settings = parseSettings(payload)
      if (!settings) return failure('bad-payload')
      if (settings.enabled && settings.startAt === undefined) {
        settings.startAt = payload.startAt !== null && store.settings.enabled && store.settings.intervalHours === settings.intervalHours && store.settings.startAt
          ? store.settings.startAt : nextScanTime(settings, Date.now())
      }
      const next = { ...store, settings, history: retain(visibleHistory(), settings) }
      if (!await saveStore(next)) return failure('cleanup-settings-write')
      store = next
      pruneSnapshots()
      armTimer()
      return { ok: true, value: { settings, history: publicHistory(store.history), nextAt, estimate: historyEstimate(store) } }
    }) },
    'cleanup-scan-version': { handle: async () => {
      await ensureStoreLoaded()
      return { ok: true, value: { scanId: snapshot?.id ?? null, running: runningInfo(), nextAt } }
    } },
    'cleanup-history': { handle: async () => {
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
        return { ok: true, value: { latest, history: publicHistory(), settings: store.settings, nextAt, running: runningInfo(), estimate: historyEstimate(store) } }
      } catch (error) {
        return rpcFailure(error)
      }
    } },
    'cleanup-analysis-status': { handle: async payload => {
      const current = snapshots.get(payload?.scanId)
      return current?.log ? { ok: true, value: status(current.log) } : failure('stale')
    } },
    'cleanup-models': { handle: async () => {
      try { return { ok: true, value: await listSkillModels(ctx.get('llm')) } }
      catch { return failure() }
    } },
    'cleanup-analyze': { audit: true, handle: async payload => {
      await ensureStoreLoaded()
      pruneSnapshots()
      const current = snapshots.get(payload?.scanId)
      if (active) return failure('busy')
      if (!current || !current.id || current.id !== payload?.scanId) return failure('stale')
      const controller = active = new AbortController()
      const log = current.log = { started: Date.now(), phase: 'collect', reasoning: 0, chars: 0, finish: '', budget: 0 }
      const fail = kind => {
        log.error = kind
        return failure(kind)
      }
      let terminalError
      try {
        const llm = ctx.get('llm')
        const { models } = await listSkillModels(llm)
        const route = models.find(m => m.provider === payload.provider && m.id === payload.model)
        if (controller.signal.aborted) return fail('stale')
        if (!route) return fail('model')
        const effort = payload.reasoningEffort
        if (effort !== undefined && (typeof effort !== 'string' || !route.reasoning?.efforts?.some(e => e.id === effort))) return fail('effort')
        if (controller.signal.aborted) return fail('stale')

        const lang = payload.en === true ? 'English' : 'Simplified Chinese'
        const { categories, types: topTypes, cleanable: cleanableItems } = current
        if (!categories.length && !cleanableItems.length) return fail('no-data')
        const promptPayload = {
          totalBytes: current.bytes,
          allocatedBytes: current.allocated,
          ...(current.disk ? { diskTotalBytes: current.disk.total, diskAvailableBytes: current.disk.available } : {}),
          ...(current.partial ? { partial: true } : {}),
          categories,
          ...(topTypes.length ? { topTypes } : {}),
          cleanableItems,
        }
        const systemPrompt = `Analyze ${current.partial ? 'partial' : 'observed'} DSH system storage aggregates and whitelisted cleanable items. Return only JSON {"summary":"...","suggestions":[{"title":"...","level":"low|review|keep","note":"..."}],"recommendedIds":["..."]}. In ${lang}: give one clear summary sentence highlighting the main space drivers, and 2 to 4 concise, actionable suggestions. Use level "low" for safe cache cleanup, "review" for items needing caution (e.g. store prune or full projection cache), and "keep" for protected data (sessions, attachments, backups—suggest managing them in their dedicated pages if large). recommendedIds must only contain IDs copied verbatim from cleanableItems that you recommend selecting first (empty array if none). Never invent IDs, paths, or shell commands.`

        log.phase = 'waiting'
        log.budget = route.reasoning ? 16384 : 8192
        const text = await collectLlmText(llm, {
          provider: route.provider, model: route.id, signal: controller.signal, maxTokens: log.budget, reasoningEffort: effort, timeoutMs: 180000,
          onChunk(chunk) {
            if (chunk?.type === 'reasoning-delta') { log.phase = 'thinking'; log.reasoning += chunk.text?.length ?? 0 }
            if (chunk?.type === 'text-delta') { log.phase = 'writing'; log.chars += chunk.text?.length ?? 0 }
            if (chunk?.type !== 'finish') return
            const kind = chunk.reason?.kind ?? chunk.reason
            log.finish = ['stop', 'error', 'aborted', 'max-tokens', 'length', 'tool-calls'].includes(kind) ? kind : 'other'
            if (kind === 'error' || kind === 'aborted') terminalError = failureKind(chunk.reason?.failure)
            if (kind === 'max-tokens' || kind === 'length') terminalError = 'budget'
          },
          system: systemPrompt,
          prompt: JSON.stringify(promptPayload),
        })
        if (controller.signal.aborted) return fail('stale')
        if (terminalError) return fail(terminalError)
        log.phase = 'parsing'
        log.chars = text.length
        if (text.length > 64000) return fail('format')
        const parsed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fail('format')

        const summary = cleanText(parsed.summary, 240)
        const rawSuggestions = Array.isArray(parsed.suggestions) ? parsed.suggestions : []
        const suggestions = []
        for (const entry of rawSuggestions) {
          if (!entry || typeof entry !== 'object') continue
          const title = cleanText(entry.title, 60)
          const note = cleanText(entry.note, 320)
          const level = SUGGESTION_LEVELS.has(entry.level) ? entry.level : 'review'
          if (title && note) suggestions.push({ title, level, note })
          if (suggestions.length >= 4) break
        }
        const allowedIds = new Set(cleanableItems.map(item => item.id))
        const recommendedIds = Array.isArray(parsed.recommendedIds)
          ? [...new Set(parsed.recommendedIds.filter(id => typeof id === 'string' && allowedIds.has(id)))]
          : []
        if (!summary || suggestions.length < 2) return fail('format')
        log.phase = 'complete'
        return { ok: true, value: { summary, suggestions, recommendedIds } }
      } catch (error) {
        if (controller.signal.aborted) return fail('stale')
        if (terminalError) return fail(terminalError)
        if (log.phase === 'parsing') return fail('format')
        if (String(error?.message).startsWith('empty-output')) return fail(log.reasoning ? 'reasoning' : 'empty')
        return fail(failureKind(error))
      } finally { log.ended = Date.now(); active = undefined }
    } },
    'cleanup-scan': { handle: () => scan() },
    'cleanup-scan-cancel': { audit: true, handle: async payload => {
      if (!running || running.id !== payload?.scanId) return failure('stale')
      running.cancel()
      return { ok: true, value: {} }
    } },
    'cleanup-plan': { audit: true, handle: async (payload) => {
      const slot = coordinator.acquire('plan')
      if (!slot) return failure('scan-busy')
      try {
        return { ok: true, value: await spaceCleanup.plan(payload) }
      } catch (error) {
        return rpcFailure(error)
      } finally { slot.release() }
    } },
    'cleanup-commit': { audit: true, handle: (payload) => {
      if (committing) return failure('cleanup-busy')
      if (running?.background) return failure('scan-busy')
      committing = true
      const waitScan = pendingScan
      pendingScan = undefined
      return (waitScan ? waitScan.catch(() => {}) : Promise.resolve()).then(() => serialize(async () => {
        const slot = coordinator.acquire('commit')
        if (!slot) return failure('scan-busy')
        let value
        try { value = await spaceCleanup.commit(payload) } finally { slot.release() }
        const allFailed = Array.isArray(value?.results) && value.results.length > 0 && value.results.every(r => r && r.ok === false)
        if (!allFailed) {
          commitSeq++
          invalidate()
          // 清理完成后将清理前的最近记录归档到历史，同时清空待选缓存以免下次重进误展示刚删掉的旧项
          if (store.latest) {
            pushHistory(store.latest)
            store.history = store.history.map(({ analysis, ...summary }) => summary)
            store.latest = null
            await saveStore()
          }
        }
        return { ok: true, value: { ...value, estimate: historyEstimate(store) } }
      })).finally(() => { committing = false })
    } },
  }
}
