// Read-only sub-agent route check for the overview. It inspects in-memory
// provider registration and, when available, a complete local model snapshot.
// It never discovers providers or fetches model listings itself.

const field = (value) => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

const catalogId = (value) => typeof value === 'string' && value !== '' ? value : null
const keyOf = (provider, model) => `${provider}\u0000${model}`
export const SUBAGENT_ROUTE_SNAPSHOT_TTL_MS = 5 * 60 * 1000

function routeCandidates(config) {
  const primary = { provider: field(config?.provider), model: field(config?.model) }
  if (primary.provider === null || primary.model === null) return null
  const candidates = [primary]
  const seen = new Set([keyOf(primary.provider, primary.model)])
  for (const entry of Array.isArray(config?.fallbacks) ? config.fallbacks : []) {
    if (entry === null || typeof entry !== 'object') continue
    const provider = field(entry.provider)
    const model = field(entry.model)
    if (provider === null || model === null) continue
    const key = keyOf(provider, model)
    if (seen.has(key)) continue
    seen.add(key)
    candidates.push({ provider, model })
  }
  return candidates
}

function normalizeModels(value) {
  const input = Array.isArray(value) ? value : value?.models
  if (!Array.isArray(input)) return null
  const models = []
  for (const entry of input) {
    if (entry === null || typeof entry !== 'object') return null
    const provider = catalogId(entry.provider)
    const id = catalogId(entry.id)
    if (provider === null || id === null) return null
    models.push(Object.freeze({ provider, id }))
  }
  return Object.freeze(models)
}

function issueFor(candidates) {
  return {
    code: 'subagent-route-unavailable',
    provider: candidates[0].provider,
    model: candidates[0].model,
    fallbackCount: candidates.length - 1,
  }
}

/**
 * State for the overview route check. `observe` accepts a successful model-list
 * result only with `complete: true` (all provider listings succeeded). Without
 * that proof, `inspect` can report only when every candidate's provider is gone.
 *
 * `inspect(input)` returns:
 * - `undefined` when the route state is unknown (missing/partial provider or
 *   model evidence, enumeration failure, or an expired snapshot);
 * - `null` when the check is disabled or non-custom, or the route is confirmed
 *   healthy;
 * - the route-issue object when the configured primary and fallbacks are
 *   confirmed unavailable.
 *
 * `check(input)` remains the lossy compatibility wrapper: it returns the issue
 * object or `null`, collapsing unknown into `null`.
 */
export function createSubagentRouteInspector({ ttlMs = SUBAGENT_ROUTE_SNAPSHOT_TTL_MS, now = Date.now } = {}) {
  let snapshot = null
  let generation = 0
  const maxAge = Number.isFinite(ttlMs) && ttlMs >= 0 ? ttlMs : SUBAGENT_ROUTE_SNAPSHOT_TTL_MS

  // 代次用于丢弃过期枚举：调用方在开始枚举前取 begin()，完成时随 observe 传回；
  // 期间发生 invalidate（模型/适配器更新）则旧结果不得覆盖新快照，也不得清掉新快照。
  const begin = () => generation
  const invalidate = () => { snapshot = null; generation += 1 }

  const observe = (value, options = {}) => {
    if (options.generation !== undefined && options.generation !== generation) return false
    if (options.complete !== true) {
      invalidate()
      return false
    }
    const models = normalizeModels(value)
    if (models === null) {
      invalidate()
      return false
    }
    const capturedAt = now()
    if (!Number.isFinite(capturedAt)) {
      invalidate()
      return false
    }
    snapshot = { models, capturedAt }
    return true
  }

  const inspect = ({ llm, config, enabled = true } = {}) => {
    if (enabled !== true || config?.mode !== 'custom') return null
    const candidates = routeCandidates(config)
    if (candidates === null) return undefined
    if (llm === null || typeof llm !== 'object' || typeof llm.listProviders !== 'function') return undefined
    let providers
    try {
      // llm.listProviders() reads the adapter registration Map synchronously.
      // Never call listModels/isModelInCatalog here: provider adapters may fetch.
      providers = llm.listProviders()
    } catch (_) {
      return undefined
    }
    if (!Array.isArray(providers)) return undefined
    const providerIds = []
    for (const entry of providers) {
      const id = catalogId(entry?.id)
      if (id === null) return undefined
      providerIds.push(id)
    }
    const liveProviders = new Set(providerIds)
    const anyProviderMissing = candidates.some(({ provider }) => !liveProviders.has(provider))
    if (anyProviderMissing) {
      // A live provider may still lack the model; only a complete snapshot can
      // decide the remaining candidates. All providers missing is conclusive.
      if (!candidates.some(({ provider }) => liveProviders.has(provider))) return issueFor(candidates)
    }
    if (snapshot === null) return undefined
    const elapsed = now() - snapshot.capturedAt
    if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= maxAge) return undefined
    const available = new Set(snapshot.models.map(({ provider, id }) => keyOf(provider, id)))
    if (candidates.some(({ provider, model }) => liveProviders.has(provider) && available.has(keyOf(provider, model)))) return null
    return issueFor(candidates)
  }

  const check = (input) => {
    const result = inspect(input)
    return result === undefined ? null : result
  }

  return { begin, observe, invalidate, inspect, check }
}
