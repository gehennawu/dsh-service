// Host-side update-check connectivity tracking. Only real transport failures count:
// HTTP responses, oversized bodies, and malformed registry payloads are not network faults.
export const UPDATE_NETWORK_RETRY_COOLDOWN_MS = 20 * 1000

const NETWORK_CODES = new Set(['timeout', 'dns', 'connect', 'tls'])
const DNS_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NONAME', 'EAI_NODATA', 'EAI_ADDRFAMILY', 'EAI_FAMILY', 'ENODATA'])
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ERR_SOCKET_CONNECTION_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ERR_TLS_HANDSHAKE_TIMEOUT'])
const CONNECT_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'EHOSTDOWN', 'ENETRESET', 'EPIPE', 'EPROTO', 'ERR_SOCKET_CLOSED', 'UND_ERR_SOCKET', 'UND_ERR_CLOSED'])
const TLS_PREFIXES = ['ERR_TLS_', 'ERR_SSL_', 'ERR_OSSL_', 'CERT_', 'DEPTH_ZERO_', 'SELF_SIGNED_', 'UNABLE_TO_VERIFY_', 'UNABLE_TO_GET_ISSUER_', 'ERR_INVALID_PURPOSE']

// Classify only transport errors. In particular, an HTTP status or registry payload error must
// stay outside the network streak so a reachable registry is never presented as a network fault.
export function classifyUpdateNetworkError(error) {
  if (error === null || typeof error !== 'object') return null
  if (error.registryHttpStatus !== undefined || error.registryResponseInvalid === true) return null
  if (NETWORK_CODES.has(error.updateNetworkCode)) return error.updateNetworkCode
  const code = typeof error.code === 'string' ? error.code.toUpperCase() : ''
  if (code !== '') {
    if (TIMEOUT_CODES.has(code)) return 'timeout'
    if (DNS_CODES.has(code)) return 'dns'
    if (CONNECT_CODES.has(code)) return 'connect'
    if (TLS_PREFIXES.some((prefix) => code.startsWith(prefix))) return 'tls'
    return null
  }
  const message = typeof error.message === 'string' ? error.message : ''
  if (message === '') return null
  if (message.includes('请求 npm registry 超时') || /\b(?:timeout|timed out|ESOCKETTIMEDOUT|ETIMEDOUT)\b/i.test(message)) return 'timeout'
  if (/\b(?:ENOTFOUND|EAI_AGAIN|getaddrinfo)\b/i.test(message)) return 'dns'
  if (/(?:ERR_TLS_|ERR_SSL_|ERR_OSSL_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_VERIFY_|UNABLE_TO_GET_ISSUER_)/i.test(message) || /certificate|self[- ]signed/i.test(message)) return 'tls'
  if (/\b(?:ECONNREFUSED|ECONNRESET|ECONNABORTED|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EHOSTDOWN|EPIPE)\b/i.test(message) || /socket hang up/i.test(message)) return 'connect'
  return null
}

// A failed check is one round even when both package lookups fail. A round with no real
// transport failure (success, HTTP error, or malformed body) clears the streak. A successful
// response clears the manual-retry cooldown as well; an observed alert remains visible until a
// later check completes without a transport failure.
export function createUpdateNetworkTracker(options = {}) {
  const retryCooldownMs = Number.isFinite(options.retryCooldownMs) && options.retryCooldownMs >= 0
    ? options.retryCooldownMs
    : UPDATE_NETWORK_RETRY_COOLDOWN_MS
  let failures = 0
  let lastFailure = null
  let lastManualRetryAt = null
  const retryRemaining = (now) => {
    if (lastManualRetryAt === null) return 0
    const elapsed = Math.max(0, now - lastManualRetryAt)
    return Math.max(0, retryCooldownMs - elapsed)
  }
  const reset = () => {
    failures = 0
    lastFailure = null
    lastManualRetryAt = null
  }
  return {
    recordRound(roundFailures = []) {
      const valid = roundFailures.filter((entry) => entry !== null && typeof entry === 'object' &&
        (entry.kind === 'dsh' || entry.kind === 'plugin') && NETWORK_CODES.has(entry.code))
      if (valid.length === 0) {
        reset()
        return
      }
      failures = Math.min(10, failures + 1)
      const kinds = new Set(valid.map((entry) => entry.kind))
      lastFailure = {
        kind: kinds.size === 2 ? 'both' : (kinds.has('dsh') ? 'dsh' : 'plugin'),
        code: valid[0].code,
      }
    },
    view(now = Date.now(), minimum = 2) {
      const alert = failures >= minimum
      return {
        kind: alert ? lastFailure.kind : null,
        code: alert ? lastFailure.code : null,
        failed: Math.min(failures, minimum),
        retryAfterMs: retryRemaining(now),
      }
    },
    canRetry(now = Date.now()) {
      return retryRemaining(now) === 0
    },
    markRetry(now = Date.now()) {
      lastManualRetryAt = now
    },
  }
}
