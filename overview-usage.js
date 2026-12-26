// In-memory tracking for model-usage sync failures that leave new sessions
// unindexed. It consumes the session snapshots already listed by a real
// usage-refresh attempt; it never reads history, persistence, or timers itself.

import { ALERT_RULES } from './overview-policy.js'
const [, defaultLimit, maxLimit] = ALERT_RULES.usage.limits[0]
export const USAGE_SYNC_FAILURE_THRESHOLD_DEFAULT = defaultLimit
export const USAGE_SYNC_FAILURE_THRESHOLD_MIN = 1
export const USAGE_SYNC_FAILURE_THRESHOLD_MAX = maxLimit

const MAX_COUNT = 1_000_000

/**
 * Accept only a numeric integer threshold and clamp it to the supported range.
 * Missing or malformed UI/config values fall back to the default threshold.
 */
export function normalizeUsageSyncThreshold(value, fallback = USAGE_SYNC_FAILURE_THRESHOLD_DEFAULT) {
  const safeFallback = Number.isSafeInteger(fallback)
    ? Math.min(Math.max(fallback, USAGE_SYNC_FAILURE_THRESHOLD_MIN), USAGE_SYNC_FAILURE_THRESHOLD_MAX)
    : USAGE_SYNC_FAILURE_THRESHOLD_DEFAULT
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return safeFallback
  return Math.min(Math.max(value, USAGE_SYNC_FAILURE_THRESHOLD_MIN), USAGE_SYNC_FAILURE_THRESHOLD_MAX)
}

function sessionIdsFromIndex(index) {
  const sessions = index?.sessions
  if (sessions === null || typeof sessions !== 'object' || Array.isArray(sessions)) return null
  // Own keys only; external JSON index data must not bring prototype names in.
  return new Set(Object.keys(sessions))
}

function sessionIdsFromSnapshots(snapshots) {
  if (!Array.isArray(snapshots)) return null
  const ids = new Set()
  for (const record of snapshots) {
    const id = record?.header?.id
    if (typeof id === 'string' && id !== '') ids.add(id)
  }
  return ids
}

function countMissing(ids, present) {
  let count = 0
  for (const id of ids) {
    if (!present.has(id)) count += 1
  }
  return count
}

function noopAttempt() {
  return {
    observeSnapshots() {},
    finish() {},
    fail() {},
  }
}

/**
 * Create a tracker for consecutive failed usage-sync attempts.
 *
 * Integration shape (one attempt per actual `usage-refresh` run):
 *   const attempt = tracker.begin(currentIndex)
 *   // after persistenceListSnapshots() returns, inside refreshUsageIndex:
 *   attempt.observeSnapshots(snapshots)
 *   // if refreshUsageIndex resolves:
 *   attempt.finish(nextIndex)
 *   // if it throws / rejects:
 *   attempt.fail()
 *
 * "Pending" means a session ID in the snapshots that is still absent from the
 * indexed sessions. A failed attempt counts only while at least one such new
 * session is known. A success whose returned index still omits an observed new
 * session (for example a session-level read/fold failure) counts as a failure;
 * a success that leaves no observed new session clears the streak. If listing
 * snapshots fails before the new-session check, prior pending evidence is kept
 * and an unproven first failure does not count.
 */
export function createUsageSyncFailureMonitor() {
  let pendingNewSessions = 0
  let consecutiveFailures = 0
  let revision = 0
  let disposed = false

  const resetState = () => {
    pendingNewSessions = 0
    consecutiveFailures = 0
  }

  const nextFailures = () => Math.min(consecutiveFailures + 1, MAX_COUNT)

  return {
    begin(index) {
      if (disposed) return noopAttempt()
      const before = sessionIdsFromIndex(index)
      if (before === null) return noopAttempt()
      const attemptRevision = ++revision
      let newSessionIds = null
      let settled = false
      const active = () => !disposed && !settled && attemptRevision === revision

      const recordFailure = (observedIds) => {
        if (observedIds !== null) pendingNewSessions = observedIds.size
        // Without a snapshot listing, only evidence carried over from an earlier
        // observed pending session can justify counting this attempt.
        if (pendingNewSessions > 0) consecutiveFailures = nextFailures()
        else resetState()
      }

      return {
        observeSnapshots(snapshots) {
          if (!active() || newSessionIds !== null) return
          const ids = sessionIdsFromSnapshots(snapshots)
          if (ids === null) return
          // Only sessions that were absent from the pre-attempt index are
          // pending additions; pre-existing sessions stay outside this alert.
          newSessionIds = new Set()
          for (const id of ids) {
            if (!before.has(id)) newSessionIds.add(id)
          }
        },
        finish(nextIndex) {
          if (!active()) return
          settled = true
          const after = sessionIdsFromIndex(nextIndex)
          if (after === null) {
            recordFailure(newSessionIds)
            return
          }
          if (newSessionIds === null) {
            // A successful refresh without new-session metadata clears any
            // previously carried alert instead of guessing at stale state.
            resetState()
            return
          }
          const remaining = countMissing(newSessionIds, after)
          if (remaining > 0) {
            pendingNewSessions = remaining
            consecutiveFailures = nextFailures()
          } else {
            resetState()
          }
        },
        fail() {
          if (!active()) return
          settled = true
          recordFailure(newSessionIds)
        },
      }
    },

    /**
     * Return an alert only while pending new sessions remain and the current
     * threshold is met. Only counts are exposed; session IDs and errors stay
     * inside the tracker.
     */
    inspect(threshold) {
      if (disposed) return null
      const normalized = normalizeUsageSyncThreshold(threshold)
      if (pendingNewSessions <= 0 || consecutiveFailures < normalized) return null
      return Object.freeze({
        consecutiveFailures,
        pendingNewSessions,
        threshold: normalized,
      })
    },

    dispose() {
      disposed = true
      revision += 1
      resetState()
    },
  }
}
