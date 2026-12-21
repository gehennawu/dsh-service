// 空间清理（cleanup）的 RPC 端点：只读扫描 + 最近扫描记录与历史对比 + AI 空间解读 + 两段式计划/提交。
// 依赖显式注入（工厂解构名单即本模块完整依赖面）；变更类端点带 audit，只挂 loopback channel。

import { randomUUID } from 'node:crypto'
import { lstat, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const SYSTEM_CATEGORIES = new Set(['plugins', 'store', 'sessions', 'backups', 'attachments', 'pluginData', 'logs', 'other'])
const PROJECT_CATEGORIES = new Set(['deps', 'source', 'git', 'build', 'cache', 'backup', 'temp', 'data', 'other'])
const LOW_RISK_IDS = new Set(['modelsdev-cache', 'market-catalog-served', 'market-discovery-legacy', 'projcache-orphans'])
const SUGGESTION_LEVELS = new Set(['low', 'review', 'keep'])
const SAFE_EXT_RE = /^\.[a-z0-9_-]{1,16}$/i
const HISTORY_FILE_NAME = 'dsh-service-space-history.json'
const HISTORY_MAX_ENTRIES = 30
const HISTORY_MAX_FILE_BYTES = 4 * 1024 * 1024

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

function safeCleanableItems(list) {
  if (!Array.isArray(list)) return []
  return list
    .filter(item => item && typeof item.id === 'string' && item.available !== false && item.group !== 'tmp' && Number.isSafeInteger(item.bytes) && item.bytes >= 0)
    .map(item => ({
      id: item.id,
      group: typeof item.group === 'string' ? item.group : 'residue',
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

function summarizeScan(record) {
  if (!record || typeof record.scannedAt !== 'string' || !record.scannedAt) return null
  const system = record.system
  if (!system || !Number.isFinite(Number(system.bytes))) return null
  const categories = {}
  for (const entry of safeCategories(system.categories, SYSTEM_CATEGORIES)) categories[entry.name] = entry.bytes
  const folders = {}
  const children = Array.isArray(system.tree?.children) ? system.tree.children : []
  const topFolders = [...children]
    .filter(child => child && typeof child.name === 'string' && child.name !== '' && Number.isFinite(Number(child.bytes)) && Number(child.bytes) > 0)
    .sort((a, b) => Number(b.bytes) - Number(a.bytes))
    .slice(0, 15)
  for (const child of topFolders) folders[child.name] = Number(child.bytes)
  return {
    scannedAt: record.scannedAt,
    bytes: Math.max(0, Math.trunc(Number(system.bytes) || 0)),
    allocated: Math.max(0, Math.trunc(Number(system.allocated) || 0)),
    eligibleBytes: Math.max(0, Math.trunc(calcEligibleBytes(record.items))),
    files: Math.max(0, Math.trunc(Number(system.files) || 0)),
    dirs: Math.max(0, Math.trunc(Number(system.dirs) || 0)),
    diskAvailable: Number.isFinite(Number(system.disk?.available)) ? Math.max(0, Math.trunc(Number(system.disk.available))) : null,
    incomplete: Boolean(system.incomplete ?? system.partial),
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
  const folders = {}
  if (raw.folders && typeof raw.folders === 'object') {
    let count = 0
    for (const [k, v] of Object.entries(raw.folders)) {
      if (count >= 15) break
      if (typeof k === 'string' && k !== '' && k.length <= 128 && Number.isFinite(Number(v)) && Number(v) >= 0) {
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
    categories,
    folders,
  }
}

function buildSnapshot(value, id = randomUUID()) {
  const system = value?.system
  return {
    id,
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

export function createCleanupRoutes({ spaceCleanup, rpcFailure, ctx, dshHome, listSkillModels, collectLlmText, getProject = () => undefined }) {
  let snapshot, active
  let storeLoaded = false
  let store = { latest: null, history: [] }
  const historyFile = typeof dshHome === 'string' && dshHome !== '' ? join(dshHome, HISTORY_FILE_NAME) : null

  async function ensureStoreLoaded() {
    if (storeLoaded) return store
    storeLoaded = true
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
            items: Array.isArray(parsed.latest.items) ? parsed.latest.items : [],
            warnings: Array.isArray(parsed.latest.warnings) ? parsed.latest.warnings : [],
            plugins: parsed.latest.plugins ?? null,
            system: parsed.latest.system ?? null,
          }
        : null
      store = { latest, history }
    } catch { /* 缺失或损坏时视为空历史 */ }
    return store
  }

  async function saveStore() {
    if (!historyFile || !dshHome) return
    try {
      const resolvedHome = resolve(dshHome)
      if (await realpath(resolvedHome) !== resolvedHome) return
      const payload = JSON.stringify({ version: 1, latest: store.latest, history: store.history })
      if (Buffer.byteLength(payload, 'utf8') > HISTORY_MAX_FILE_BYTES) return
      const tmp = historyFile + '.' + randomUUID()
      try {
        await writeFile(tmp, payload, { flag: 'wx', mode: 0o600 })
        await rename(tmp, historyFile)
      } catch {
        await unlink(tmp).catch(() => {})
      }
    } catch { /* 历史持久化失败不得阻断扫描或清理主流程 */ }
  }

  function pushHistory(record) {
    const entry = summarizeScan(record)
    if (!entry) return false
    const filtered = store.history.filter(existing => existing.scannedAt !== entry.scannedAt)
    store.history = [entry, ...filtered].slice(0, HISTORY_MAX_ENTRIES)
    return true
  }

  const forRequest = payload => payload?.project === true ? getProject(payload.scanId) : snapshot
  const invalidate = () => { snapshot = undefined; if (!active?.project) active?.abort() }
  ctx?.effect(() => () => { invalidate(); active?.abort() }, 'dsh-service cleanup analysis')
  const failure = (kind = 'model') => rpcFailure(new Error(kind))
  const status = log => ({ ...log, seconds: Math.floor(((log.ended ?? Date.now()) - log.started) / 1000) })

  return {
    'cleanup-history': { handle: async () => {
      try {
        await ensureStoreLoaded()
        let latest = null
        if (store.latest) {
          if (!snapshot || snapshot.scannedAt !== store.latest.scannedAt) {
            snapshot = buildSnapshot(store.latest)
          }
          latest = { ...store.latest, scanId: snapshot.id }
        }
        const history = store.history.filter(entry => !latest || entry.scannedAt !== latest.scannedAt)
        return { ok: true, value: { latest, history } }
      } catch (error) {
        return rpcFailure(error)
      }
    } },
    'cleanup-analysis-status': { handle: async payload => {
      const current = forRequest(payload)
      return current?.log && current.id === payload?.scanId ? { ok: true, value: status(current.log) } : failure('stale')
    } },
    'cleanup-models': { handle: async () => {
      try { return { ok: true, value: await listSkillModels(ctx.get('llm')) } }
      catch { return failure() }
    } },
    'cleanup-analyze': { audit: true, handle: async payload => {
      const project = payload?.project === true
      const current = forRequest(payload)
      if (active) return failure('busy')
      if (!current || !current.id || current.id !== payload?.scanId) return failure('stale')
      const controller = active = new AbortController()
      controller.project = project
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
        if (controller.signal.aborted || current !== forRequest(payload)) return fail('stale')

        const lang = payload.en === true ? 'English' : 'Simplified Chinese'
        let systemPrompt, promptPayload, projectFacts
        if (project) {
          projectFacts = safeCategories(current.categories, PROJECT_CATEGORIES)
          const topTypes = safeTypes(current.types)
          if (!projectFacts.length) {
            log.phase = 'complete'
            return { ok: true, value: { summary: '', suggestions: [] } }
          }
          promptPayload = topTypes.length ? { categories: projectFacts, topTypes } : { categories: projectFacts }
          systemPrompt = `Review ${current.partial ? 'partial' : 'observed'} project disk usage aggregates. Return only JSON {"summary":"...","findings":[{"index":0,"note":"..."}]}. In ${lang}: write one concise overview sentence in summary, and up to four read-only inspection suggestions referencing zero-based category indices in findings. Mention notable file types if relevant, state risks and what to verify first. Never suggest commands, deletion, paths or estimated savings. Preserve source code, Git history, data, backups and test fixtures.`
        } else {
          const categories = safeCategories(current.categories, SYSTEM_CATEGORIES)
          const topTypes = safeTypes(current.types)
          const cleanableItems = safeCleanableItems(current.cleanable)
          if (!categories.length && !cleanableItems.length) {
            log.phase = 'complete'
            return { ok: true, value: { summary: '', suggestions: [], recommendedIds: [] } }
          }
          promptPayload = {
            totalBytes: current.bytes,
            allocatedBytes: current.allocated,
            ...(current.disk ? { diskTotalBytes: current.disk.total, diskAvailableBytes: current.disk.available } : {}),
            ...(current.partial ? { partial: true } : {}),
            categories,
            ...(topTypes.length ? { topTypes } : {}),
            cleanableItems,
          }
          systemPrompt = `Analyze ${current.partial ? 'partial' : 'observed'} DSH system storage aggregates and whitelisted cleanable items. Return only JSON {"summary":"...","suggestions":[{"title":"...","level":"low|review|keep","note":"..."}],"recommendedIds":["..."]}. In ${lang}: give one clear summary sentence highlighting the main space drivers, and 2 to 4 concise, actionable suggestions. Use level "low" for safe cache cleanup, "review" for items needing caution (e.g. store prune or full projection cache), and "keep" for protected data (sessions, attachments, backups—suggest managing them in their dedicated pages if large). recommendedIds must only contain IDs copied verbatim from cleanableItems that you recommend selecting first (empty array if none). Never invent IDs, paths, or shell commands.`
        }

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
        if (controller.signal.aborted || current !== forRequest(payload)) return fail('stale')
        if (terminalError) return fail(terminalError)
        log.phase = 'parsing'
        log.chars = text.length
        if (text.length > 64000) return fail('format')
        const parsed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fail('format')

        if (project) {
          const findings = Array.isArray(parsed.findings) ? parsed.findings : null
          if (!findings) return fail('format')
          const summary = cleanText(parsed.summary, 240)
          const suggestions = new Map()
          for (const entry of findings) {
            if (!Number.isInteger(entry?.index) || !projectFacts[entry.index]) continue
            const note = cleanText(entry.note, 320)
            if (note) suggestions.set(entry.index, { ...projectFacts[entry.index], note })
          }
          if (findings.length && !suggestions.size) return fail('format')
          log.phase = 'complete'
          return { ok: true, value: { ...(summary ? { summary } : {}), suggestions: [...suggestions.values()].slice(0, 4) } }
        }

        const summary = cleanText(parsed.summary, 240)
        const rawSuggestions = Array.isArray(parsed.suggestions) ? parsed.suggestions : []
        const suggestions = []
        for (const entry of rawSuggestions) {
          if (!entry || typeof entry !== 'object') continue
          const title = cleanText(entry.title, 60)
          const note = cleanText(entry.note, 320)
          const level = SUGGESTION_LEVELS.has(entry.level) ? entry.level : 'review'
          if (title && note) suggestions.push({ title, level, note })
          if (suggestions.length >= 5) break
        }
        const allowedIds = new Set(safeCleanableItems(current.cleanable).map(item => item.id))
        const recommendedIds = Array.isArray(parsed.recommendedIds)
          ? [...new Set(parsed.recommendedIds.filter(id => typeof id === 'string' && allowedIds.has(id)))]
          : []
        if (!summary && !suggestions.length) return fail('format')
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
    'cleanup-scan': { handle: async () => {
      try {
        await ensureStoreLoaded()
        // 手动扫描前先自动归档上一次扫描记录到历史列表
        if (store.latest) {
          pushHistory(store.latest)
          await saveStore()
        }
        const value = await spaceCleanup.scan()
        invalidate()
        snapshot = buildSnapshot(value)
        store.latest = {
          scannedAt: value.scannedAt || new Date().toISOString(),
          items: Array.isArray(value.items) ? value.items : [],
          warnings: Array.isArray(value.warnings) ? value.warnings : [],
          plugins: value.plugins ?? null,
          system: value.system ?? null,
        }
        await saveStore()
        const history = store.history.filter(entry => entry.scannedAt !== store.latest.scannedAt)
        return { ok: true, value: { ...value, scanId: snapshot.id, history } }
      } catch (error) {
        return rpcFailure(error)
      }
    } },
    'cleanup-plan': { audit: true, handle: async (payload) => {
      try {
        return { ok: true, value: await spaceCleanup.plan(payload) }
      } catch (error) {
        return rpcFailure(error)
      }
    } },
    'cleanup-commit': { audit: true, handle: async (payload) => {
      try {
        await ensureStoreLoaded()
        const value = await spaceCleanup.commit(payload)
        invalidate()
        // 清理完成后将清理前的最近记录归档到历史，同时清空待选缓存以免下次重进误展示刚删掉的旧项
        if (store.latest) {
          pushHistory(store.latest)
          store.latest = null
          await saveStore()
        }
        return { ok: true, value }
      } catch (error) {
        return rpcFailure(error)
      }
    } },
  }
}
