// ── Provider availability history ────────────────────────────────────────────
//
// Bounded, privacy-preserving summaries of results that the existing validation,
// probe and test endpoints already produce. Nothing here initiates a request,
// stores provider messages, URLs, credentials or model identifiers.

export const PROVIDER_HISTORY_LIMIT = 20
export const PROVIDER_HISTORY_MAX_ROUTES = 64
export const PROVIDER_HISTORY_RECENT_LIMIT = 10
export const PROVIDER_HISTORY_MAX_DURATION_MS = 10 * 60 * 1000
export const PROVIDER_HISTORY_KINDS = Object.freeze(['validate', 'probe', 'call'])
export const PROVIDER_FAILURE_CATEGORIES = Object.freeze([
  'auth', 'rate-limit', 'timeout', 'model-missing', 'network',
  'protocol', 'quota', 'config', 'server', 'unknown',
])

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isHistoryRoute = (value) => typeof value === 'string' && value.length > 0 && value.length <= 128
  && !/[\p{Cc}]/u.test(value) && value !== '__proto__' && value !== 'constructor' && value !== 'prototype'
const ownHistory = (map, route) => isPlainObject(map) && Object.prototype.hasOwnProperty.call(map, route) ? map[route] : undefined
const setOwnHistory = (map, route, value) => Object.defineProperty(map, route, { value, enumerable: true, configurable: true, writable: true })

/** Own-property lookup: route names such as `toString` must never read Object.prototype. */
export function providerHistoryFor(map, route) {
  return isHistoryRoute(route) ? ownHistory(map, route) : undefined
}

/** Map the many upstream/local error spellings to one stable, displayable category. */
export function classifyProviderFailure(input) {
  let code = ''
  let message = ''
  let status
  if (typeof input === 'string') code = input
  else if (isPlainObject(input)) {
    if (typeof input.code === 'string') code = input.code
    if (typeof input.message === 'string') message = input.message
    if (Number.isInteger(input.status) && input.status >= 100 && input.status <= 599) status = input.status
  }
  const text = `${code} ${message}`.toLowerCase()
  if (status === undefined) {
    const match = /(?:probe[-_]?status|http[-_]?status|status)[\s:=-]*(\d{3})\b/.exec(text)
    if (match !== null) status = Number(match[1])
  }
  if (/insufficient[_\s-]*(?:quota|balance)|quota|billing|balance|credit/.test(text)) return 'quota'
  if (/timeout|timed[\s_-]?out|etimedout|deadline exceeded/.test(text)) return 'timeout'
  if (/rate[\s_-]?limit|too many requests|throttl/.test(text)) return 'rate-limit'
  if (status === 429) return 'rate-limit'
  if (text.includes('probe-credentials')) return 'protocol'
  if (/unauthor|authentication|authenticate|forbidden|permission denied|invalid[\s_-]*(?:api[\s_-]?key|token|credential)|api[\s_-]?key[\s_-]*(?:invalid|missing|reject)|credential|missing key/.test(text)) return 'auth'
  if (status === 401 || status === 403) return 'auth'
  // Local runtime/configuration errors come before broad "missing" matches.
  if (/resolve-model-missing|provider-missing|route-gone|feature-disabled|llm-service-missing|no-models|model-config-|bad-route|bad-api|bad-base-url|bad-display-name|schema-invalid|conflict|unknown-plan|plan-expired/.test(text)) return 'config'
  if (/unknown model|model[\s_-]*(?:not found|not exist|unknown|missing|unavailable|does not exist)|model[\s_-]?not[\s_-]?found|no such model/.test(text)) return 'model-missing'
  if (status === 404) return 'model-missing'
  if (/network|econn|enotfound|eai_again|socket|dns|tls|ssl|certificate|fetch failed|offline|connection (?:refused|reset|closed)/.test(text)) return 'network'
  if (status === 408 || status === 504) return 'timeout'
  if (status !== undefined && status >= 500) return 'server'
  if (/server|upstream|overload|service unavailable|internal error|bad gateway|gateway timeout/.test(text)) return 'server'
  if (status !== undefined && status >= 400) return 'protocol'
  if (/protocol|unsupported|not implemented|bad[\s_-]?(?:request|json|payload|listing|host|port)|invalid[\s_-]*(?:response|request|protocol)|malformed|encoding|redirect|too[\s_-]?large|incomplete|empty[\s_-]?output|missing[\s_-]?finish|stream[\s_-]?(?:failed|aborted)|parse|schema/.test(text)) return 'protocol'
  if (/probe-|credentials|insecure|ip[\s_-]?literal|private[\s_-]?address/.test(text)) return 'protocol'
  if (/config|settings|missing|invalid|unresolvable|not found/.test(text)) return 'config'
  return 'unknown'
}

function normalizeHistoryRecord(raw) {
  if (!isPlainObject(raw)) return null
  if (typeof raw.at !== 'number' || !Number.isFinite(raw.at) || raw.at <= 0) return null
  if (raw.ok !== true && raw.ok !== false) return null
  const kind = PROVIDER_HISTORY_KINDS.includes(raw.kind) ? raw.kind : 'validate'
  let durationMs
  if (typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) && raw.durationMs >= 0 && raw.durationMs <= PROVIDER_HISTORY_MAX_DURATION_MS) {
    durationMs = Math.round(raw.durationMs)
  }
  const category = raw.ok === true ? undefined : PROVIDER_FAILURE_CATEGORIES.includes(raw.category) ? raw.category : 'unknown'
  return {
    at: Math.floor(raw.at),
    ok: raw.ok,
    kind,
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(category !== undefined ? { category } : {}),
  }
}

/** Keep only the newest bounded set of sanitized records. */
export function normalizeProviderHistory(raw) {
  if (!Array.isArray(raw)) return []
  return raw.map(normalizeHistoryRecord).filter((record) => record !== null)
    .sort((left, right) => left.at - right.at)
    .slice(-PROVIDER_HISTORY_LIMIT)
}

/** Normalize an entire old or damaged history partition without trusting its shape. */
export function normalizeProviderHistoryMap(raw) {
  if (!isPlainObject(raw)) return {}
  const entries = []
  for (const [route, records] of Object.entries(raw)) {
    if (!isHistoryRoute(route)) continue
    const normalized = normalizeProviderHistory(records)
    if (normalized.length > 0) entries.push({ route, records: normalized, latest: normalized.at(-1).at })
  }
  entries.sort((left, right) => right.latest - left.latest || left.route.localeCompare(right.route))
  const next = {}
  for (const entry of entries.slice(0, PROVIDER_HISTORY_MAX_ROUTES)) setOwnHistory(next, entry.route, entry.records)
  return next
}

/** Append one result to the sidecar and return its fresh summary. Never touches provider config. */
export function recordProviderAvailability(sidecar, route, input = {}) {
  if (!isHistoryRoute(route) || !isPlainObject(sidecar)) return summarizeProviderHistory([])
  const at = typeof input.at === 'number' && Number.isFinite(input.at) && input.at > 0 ? Math.floor(input.at) : Date.now()
  const record = normalizeHistoryRecord({
    at,
    ok: input.ok === true,
    kind: input.kind,
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
    ...(input.ok === true ? {} : { category: PROVIDER_FAILURE_CATEGORIES.includes(input.category) ? input.category : 'unknown' }),
  })
  if (record === null) return summarizeProviderHistory([])
  const history = normalizeProviderHistoryMap(sidecar.availabilityHistory)
  const previous = ownHistory(history, route)
  setOwnHistory(history, route, normalizeProviderHistory([...(Array.isArray(previous) ? previous : []), record]))
  if (Object.keys(history).length > PROVIDER_HISTORY_MAX_ROUTES) {
    const candidates = Object.entries(history)
      .filter(([key]) => key !== route)
      .sort((left, right) => (left[1].at(-1)?.at ?? 0) - (right[1].at(-1)?.at ?? 0))
    if (candidates.length > 0) delete history[candidates[0][0]]
  }
  sidecar.availabilityHistory = history
  return summarizeProviderHistory(providerHistoryFor(history, route))
}

/** Bounded read model consumed by the workbench UIs. */
export function summarizeProviderHistory(raw) {
  const records = normalizeProviderHistory(raw)
  if (records.length === 0) {
    return {
      total: 0, successes: 0, failures: 0, successRate: null,
      live: { total: 0, successes: 0, failures: 0, successRate: null },
      lastCheckAt: null, lastOk: null, lastSuccessAt: null, lastFailureAt: null, lastFailureCategory: null,
      recoveredAt: null, categories: {}, averageDurationMs: null, lastDurationMs: null, recent: [],
    }
  }
  const total = records.length
  const successes = records.filter((record) => record.ok === true).length
  const failures = total - successes
  const successRate = Math.round((successes / total) * 100)
  const live = records.filter((record) => record.kind === 'probe' || record.kind === 'call')
  const liveSuccesses = live.filter((record) => record.ok === true).length
  const categories = {}
  let lastSuccessAt = null
  let lastFailureAt = null
  let lastFailureCategory = null
  let recoveredAt = null
  let lastFailureIndex = -1
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    if (record.ok === true) lastSuccessAt = record.at
    else {
      lastFailureAt = record.at
      lastFailureCategory = record.category
      categories[record.category] = (categories[record.category] ?? 0) + 1
      lastFailureIndex = index
    }
  }
  if (lastFailureIndex >= 0) {
    for (let index = lastFailureIndex + 1; index < records.length; index += 1) {
      if (records[index].ok === true) { recoveredAt = records[index].at; break }
    }
  }
  const durations = records.filter((record) => typeof record.durationMs === 'number')
  const lastDurationMs = durations.length > 0 ? durations.at(-1).durationMs : null
  const averageDurationMs = durations.length > 0 ? Math.round(durations.reduce((sum, record) => sum + record.durationMs, 0) / durations.length) : null
  return {
    total,
    successes,
    failures,
    successRate,
    live: {
      total: live.length,
      successes: liveSuccesses,
      failures: live.length - liveSuccesses,
      successRate: live.length > 0 ? Math.round((liveSuccesses / live.length) * 100) : null,
    },
    lastCheckAt: records.at(-1).at,
    lastOk: records.at(-1).ok === true,
    lastSuccessAt,
    lastFailureAt,
    lastFailureCategory,
    recoveredAt,
    categories,
    averageDurationMs,
    lastDurationMs,
    recent: records.slice(-PROVIDER_HISTORY_RECENT_LIMIT).reverse(),
  }
}

// Profile-owned policy: configuration and credentials never move or disappear.
export function createProviderAvailability(store) {
  let disabled = new Set()
  let disabledModels = new Set()
  const modelKey = (provider, model) => JSON.stringify([provider, model])
  let ready = false
  const loading = store.load().then((state) => {
    disabled = new Set(Object.entries(state.disabledProviders ?? {}).filter(([, value]) => value === true).map(([id]) => id))
    disabledModels = new Set(Object.entries(state.disabledModels ?? {}).filter(([, value]) => value === true).map(([key]) => key))
    ready = true
  })
  const enabled = (provider) => !disabled.has(provider)
  const modelEnabled = (provider, model) => !disabledModels.has(modelKey(provider, model))
  const assertEnabled = (provider, model) => {
    if (!ready || !enabled(provider) || model !== undefined && !modelEnabled(provider, model)) {
      const code = !ready ? 'provider-availability-loading' : !enabled(provider) ? 'provider-disabled' : 'model-disabled'
      const error = new Error(code)
      error.code = code.toUpperCase().replaceAll('-', '_')
      throw error
    }
  }
  let changes = Promise.resolve()
  const set = (provider, value, expected) => {
    const result = changes.then(async () => {
      await loading
      if (enabled(provider) !== expected) throw new Error('conflict')
      await store.mutate((state) => {
        state.disabledProviders ??= {}
        if (value) delete state.disabledProviders[provider]
        else Object.defineProperty(state.disabledProviders, provider, { value: true, enumerable: true, configurable: true, writable: true })
      })
      if (value) disabled.delete(provider); else disabled.add(provider)
      return { route: provider, enabled: value }
    })
    changes = result.catch(() => {})
    return result
  }
  const setModel = (provider, model, value, expected) => {
    const result = changes.then(async () => {
      await loading
      if (modelEnabled(provider, model) !== expected) throw new Error('conflict')
      const key = modelKey(provider, model)
      await store.mutate((state) => {
        state.disabledModels ??= {}
        if (value) delete state.disabledModels[key]
        else Object.defineProperty(state.disabledModels, key, { value: true, enumerable: true, configurable: true, writable: true })
      })
      if (value) disabledModels.delete(key); else disabledModels.add(key)
      return { route: provider, modelId: model, enabled: value }
    })
    changes = result.catch(() => {})
    return result
  }
  return { loading, enabled, modelEnabled, assertEnabled, set, setModel }
}

// Filter the shared catalog and guard exact routing, including inherited routes.
// Keep every original method and restore it when the owning Fiber is disposed.
export function installProviderAvailability(llm, policy, notify = () => {}) {
  const originals = new Map()
  const wrappers = new Map()
  const wrap = (key, factory) => {
    if (typeof llm[key] !== 'function') return
    const original = llm[key]
    const wrapper = factory(original.bind(llm))
    originals.set(key, original); wrappers.set(key, wrapper); llm[key] = wrapper
  }
  wrap('listProviders', (original) => () => original().filter((row) => policy.enabled(row.id)))
  wrap('listModels', (original) => async (provider, ...args) => { await policy.loading; return policy.enabled(provider) ? (await original(provider, ...args)).filter((row) => policy.modelEnabled(provider, row.id)) : [] })
  wrap('resolveModelInfo', (original) => async (provider, ...args) => { await policy.loading; policy.assertEnabled(provider, args[0]); return original(provider, ...args) })
  wrap('resolveCallConfig', (original) => async (config, ...args) => { await policy.loading; policy.assertEnabled(config.provider, config.model); return original(config, ...args) })
  wrap('prepareCall', (original) => async (config, ...args) => {
    await policy.loading; policy.assertEnabled(config.provider, config.model)
    const prepared = await original(config, ...args)
    return { ...prepared, stream: async function* (options) {
      policy.assertEnabled(config.provider, config.model)
      yield* prepared.stream(options)
    } }
  })
  wrap('stream', (original) => async function* (options) { await policy.loading; policy.assertEnabled(options.provider, options.model); yield* original(options) })
  let disposed = false
  policy.loading.then(() => { if (!disposed) notify() }, () => {})
  return () => { disposed = true; for (const [key, original] of originals) if (llm[key] === wrappers.get(key)) llm[key] = original; notify() }
}
