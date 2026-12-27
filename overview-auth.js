// In-memory model authentication failures for the overview. Only live session
// events are consumed; neither messages nor credentials are retained.

export const MODEL_AUTH_CONSECUTIVE_FAILURES = 3
export const MODEL_AUTH_WINDOW_MS = 15 * 60 * 1000

const MAX_SESSIONS = 256
const MAX_PROVIDERS = 128
const MAX_PROVIDER_LENGTH = 128

const AUTH_CODES = new Set([
  'AUTH',
  'ACCOUNT_TOKEN_INVALID',
  'ACCOUNT_SIGN_IN_REQUIRED',
  'INVALID_CREDENTIAL',
  'MISSING_CREDENTIAL',
  'HTTP_401',
])

const NON_AUTH_CODES = new Set([
  'ABORTED',
  'CANCELLED',
  'CANCELED',
  'ACCOUNT_QUOTA',
  'QUOTA',
  'RATE_LIMIT',
  'HTTP_403',
  'HTTP_429',
])

/** Explicit provider-neutral authentication failure; ordinary 403/429 and unknown errors are excluded. */
export function isExplicitModelAuthFailure(failure) {
  if (failure === null || typeof failure !== 'object') return false
  const code = typeof failure.code === 'string' ? failure.code.trim().toUpperCase() : ''
  const status = Number.isSafeInteger(failure.status) ? failure.status : null
  if (status === 429) return false
  if (NON_AUTH_CODES.has(code)) return false
  if (AUTH_CODES.has(code)) return true
  if (status === 403 || status === 429) return false
  // A bare 401 is still an explicit authentication rejection. Do not inspect
  // message text: it can contain provider wording, account details or secrets.
  return status === 401 && (code === '' || code === 'UNKNOWN')
}

function normalizeProvider(value) {
  if (typeof value !== 'string') return null
  const provider = value.trim()
  if (provider === '' || provider.length > MAX_PROVIDER_LENGTH) return null
  if (/[\u0000-\u001f\u007f]/.test(provider)) return null
  return provider
}

function normalizeSessionId(value) {
  if (typeof value !== 'string' || value === '' || value.length > 256) return null
  if (/[\u0000-\u001f\u007f]/.test(value)) return null
  return value
}

function positiveInteger(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

/**
 * Bounded in-memory authentication-failure tracker for the overview.
 *
 * - `recordSessionEvent(session, event)` consumes only explicit failure events
 *   and non-interrupted assistant messages. Failures count within the
 *   15-minute window; an explicit successful message resets the provider.
 * - `snapshot(minimum)` lists providers whose observed failure streak reached
 *   `minimum`. Reached alerts have no time-based expiry and remain until an
 *   explicit success, `clear()`, eviction, or `dispose()`.
 * - `recoveredProviders()` returns a bounded copy of provider names observed
 *   failing and later confirmed successful. It never includes providers with
 *   only successful traffic, and a new failure withdraws that provider.
 */
export function createOverviewAuthTracker(options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now
  const threshold = positiveInteger(options.threshold, MODEL_AUTH_CONSECUTIVE_FAILURES)
  const windowMs = positiveInteger(options.windowMs, MODEL_AUTH_WINDOW_MS)
  const maxSessions = positiveInteger(options.maxSessions, MAX_SESSIONS)
  const maxProviders = positiveInteger(options.maxProviders, MAX_PROVIDERS)
  const sessions = new Map()
  let streaks = new Map()
  const recovered = new Set()
  let disposed = false

  const currentTime = () => {
    const value = now()
    return Number.isFinite(value) ? value : Date.now()
  }

  const sessionEntry = (id, create) => {
    if (id === null) return undefined
    let entry = sessions.get(id)
    if (entry !== undefined) {
      sessions.delete(id)
      sessions.set(id, entry)
      return entry
    }
    if (!create) return undefined
    entry = { provider: null, lastSeq: null, lastAt: 0 }
    sessions.set(id, entry)
    if (sessions.size > maxSessions) sessions.delete(sessions.keys().next().value)
    return entry
  }

  const setSessionProvider = (id, provider, at) => {
    if (id === null || provider === null) return
    const entry = sessionEntry(id, true)
    entry.provider = provider
    entry.lastAt = at
  }

  const sessionProvider = (id) => {
    const entry = sessionEntry(id, false)
    return entry?.provider ?? null
  }

  const dropProvider = (provider) => {
    streaks.delete(provider)
    recovered.delete(provider)
  }

  const trimProviders = () => {
    while (streaks.size > maxProviders) {
      let victim = null
      for (const [provider, entry] of streaks) {
        if (!entry.alerted) { victim = provider; break }
      }
      if (victim === null) victim = streaks.keys().next().value
      streaks.delete(victim)
    }
  }

  const noteFailure = (provider, at) => {
    recovered.delete(provider)
    let entry = streaks.get(provider)
    if (entry !== undefined) {
      streaks.delete(provider)
    }
    if (entry === undefined) {
      entry = { provider, failed: 0, firstAt: at, lastAt: at, alerted: false, recent: [], peak: 0 }
    }
    entry.recent = entry.recent.filter(time => at - time <= windowMs).slice(-9)
    // 未触发的旧计数不能跨窗口累积；已触发的告警仍等成功或显式清理。
    if (!entry.alerted && entry.recent.length === 0) {
      entry.firstAt = at
      entry.peak = 0
    }
    entry.recent.push(at)
    entry.peak = Math.max(entry.peak, entry.recent.length)
    entry.failed = entry.peak
    entry.lastAt = at
    if (!entry.alerted && entry.failed >= threshold) entry.alerted = true
    streaks.set(provider, entry)
    trimProviders()
  }

  const noteSuccess = (provider) => {
    if (!streaks.delete(provider)) return
    recovered.add(provider)
    while (recovered.size > maxProviders) recovered.delete(recovered.values().next().value)
  }

  const recordSessionEvent = (session, event) => {
    if (disposed || event === null || typeof event !== 'object') return false
    const at = currentTime()
    const sessionId = normalizeSessionId(typeof session === 'string' ? session : session?.id)
    const seq = Number.isSafeInteger(event.seq) ? event.seq : null
    let entry
    if (sessionId !== null) {
      entry = sessionEntry(sessionId, false)
      if (seq !== null && entry?.lastSeq !== null && entry?.lastSeq !== undefined && seq <= entry.lastSeq) return false
      entry = sessionEntry(sessionId, true)
      entry.lastAt = at
      if (seq !== null) entry.lastSeq = seq
    }
    const type = typeof event.type === 'string' ? event.type : ''
    const data = event.data !== null && typeof event.data === 'object' ? event.data : null
    if (type === 'request/context' || type === 'model/selection') {
      setSessionProvider(sessionId, normalizeProvider(data?.provider), at)
      return false
    }
    if (type === 'llm/retry') {
      const provider = normalizeProvider(data?.provider) ?? sessionProvider(sessionId)
      if (provider !== null) setSessionProvider(sessionId, provider, at)
      if (provider !== null && isExplicitModelAuthFailure(data?.failure)) noteFailure(provider, at)
      else if (streaks.has(provider)) streaks.get(provider).recent = []
      return true
    }
    if (type === 'turn/end') {
      if (data?.reason?.kind !== 'error') return false
      const provider = sessionProvider(sessionId) ?? normalizeProvider(session?.requestContext?.()?.provider)
      if (provider === null) return false
      if (!isExplicitModelAuthFailure(data.reason.error)) {
        if (streaks.has(provider)) streaks.get(provider).recent = []
        return false
      }
      noteFailure(provider, at)
      return true
    }
    if (type === 'assistant/message') {
      if (data?.interrupted === true) return false
      const provider = normalizeProvider(data?.message?.source?.provider) ?? normalizeProvider(data?.provider) ?? sessionProvider(sessionId)
      if (provider !== null) noteSuccess(provider)
      return false
    }
    return false
  }

  const snapshot = (minimum = threshold) => {
    if (disposed) return []
    const alerts = []
    for (const [provider, entry] of streaks) {
      if (entry.failed < minimum) continue
      alerts.push({
        provider,
        failed: entry.failed,
        firstAt: entry.firstAt,
        lastAt: entry.lastAt,
      })
    }
    alerts.sort((a, b) => b.lastAt - a.lastAt || (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0))
    return alerts
  }

  const clear = (provider) => {
    if (provider === undefined) {
      streaks = new Map()
      recovered.clear()
      sessions.clear()
      return
    }
    const normalized = normalizeProvider(provider)
    if (normalized !== null) dropProvider(normalized)
  }

  return {
    recordSessionEvent,
    snapshot,
    /**
     * Names of providers for which this tracker observed authentication
     * failures and then confirmed success with a non-interrupted assistant
     * message. Only failing providers can enter the list, so unrelated
     * successful traffic is never disclosed. Entries are bounded by
     * `maxProviders`, are withdrawn on the provider's next failure, and are
     * cleared by `clear()` and `dispose()`. Unlike failure alerts, entries do
     * not expire silently over time.
     */
    recoveredProviders: () => disposed ? [] : [...recovered],
    clear,
    dispose: () => {
      disposed = true
      streaks.clear()
      recovered.clear()
      sessions.clear()
    },
  }
}
