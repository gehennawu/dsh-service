/**
 * Overview summary for enabled skills rejected by the host's skill loader.
 *
 * The DSH skill registry does not expose per-skill parse errors, so callers pass
 * the existing skill-manager scanner. This module only classifies its entries
 * and throttles rescans; it does not discover or read skill files itself.
 */

export const SKILL_FAILURE_REFRESH_MS = 5 * 60 * 1000

const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MAX_NAMES = 3

/**
 * Summarize invalid skill entries without exposing paths or parser messages.
 * Explicitly disabled skills and broken candidates shadowed by a valid skill
 * are not load failures. A skill disabled on only one invocation surface is
 * still enabled on the other and remains eligible for failure reporting.
 *
 * @param {readonly unknown[]} entries entries from scanSkillEntries()
 * @returns {{failed: number, names: readonly string[]} | null}
 */
export function summarizeSkillFailures(entries) {
  if (!Array.isArray(entries)) return null
  const loadable = new Set()
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue
    if (entry.invalid !== undefined && entry.invalid !== null && entry.invalid !== '') continue
    if (typeof entry.name === 'string' && SKILL_NAME_RE.test(entry.name)) loadable.add(entry.name)
  }

  const seen = new Set()
  const names = []
  let failed = 0
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]
    if (entry === null || typeof entry !== 'object') continue
    if (entry.invalid === undefined || entry.invalid === null || entry.invalid === '') continue
    // scanSkillEntries() only yields SKILL.md / flat .md candidates. Guard
    // synthetic entries as well: a directory or another file is not a skill.
    if (typeof entry.path === 'string' && entry.path !== '' && !entry.path.endsWith('.md')) continue
    // A file may vanish between directory discovery and its read. That race is
    // not an enabled skill that failed to parse.
    if (typeof entry.invalid === 'string' && (entry.invalid === 'read-error:ENOENT' || entry.invalid.startsWith('read-error:ENOENT:'))) continue
    const invocation = entry.invocation
    if (invocation?.modelInvocable === false && invocation?.userInvocable === false) continue
    const name = typeof entry.name === 'string' && SKILL_NAME_RE.test(entry.name) ? entry.name : null
    if (name !== null && loadable.has(name)) continue
    const key = typeof entry.id === 'string' && entry.id !== ''
      ? `id:${entry.id}`
      : typeof entry.path === 'string' && entry.path !== '' ? `path:${entry.path}` : `index:${index}`
    if (seen.has(key)) continue
    seen.add(key)
    failed += 1
    if (name !== null && names.length < MAX_NAMES && !names.includes(name)) names.push(name)
  }
  return Object.freeze({ failed, names: Object.freeze(names) })
}

/**
 * Lazily refresh a skill-failure summary from an existing scanner.
 * No timers are created: health polling drives refresh(), which coalesces
 * concurrent calls and performs at most one scan per interval, including
 * after errors. A failed scan clears the exposed summary instead of retaining
 * a possibly fixed failure. Disposal ignores a late scan result.
 *
 * @param {object} options
 * @param {() => Promise<{entries: readonly unknown[]}>} options.scan
 * @param {() => number} [options.now]
 * @param {number} [options.maxAgeMs]
 */
export function createSkillFailureMonitor({ scan, now = Date.now, maxAgeMs = SKILL_FAILURE_REFRESH_MS } = {}) {
  if (typeof scan !== 'function') throw new TypeError('skill failure monitor requires a scan function')
  const interval = Number.isFinite(maxAgeMs) && maxAgeMs >= 0 ? maxAgeMs : SKILL_FAILURE_REFRESH_MS
  let lastAttemptAt = null
  let summary = null
  let inFlight = null
  let disposed = false
  let revision = 0

  const refresh = () => {
    if (disposed) return Promise.resolve(null)
    if (inFlight !== null) return inFlight
    const at = now()
    if (lastAttemptAt !== null && at >= lastAttemptAt && at - lastAttemptAt < interval) {
      return Promise.resolve(summary)
    }
    lastAttemptAt = at
    const myRevision = revision
    const task = Promise.resolve()
      .then(() => scan())
      .then((result) => {
        if (disposed || myRevision !== revision) return null
        summary = summarizeSkillFailures(result?.entries)
        return summary
      }, () => {
        if (disposed || myRevision !== revision) return null
        summary = null
        return null
      })
      .finally(() => {
        if (inFlight === task) inFlight = null
      })
    inFlight = task
    return task
  }

  const dispose = () => {
    disposed = true
    revision += 1
    summary = null
  }

  // Force the next refresh to scan again (for example after the skill manager
  // changes a skill file). An older in-flight scan can no longer publish.
  const invalidate = () => {
    if (disposed) return
    revision += 1
    lastAttemptAt = null
    summary = null
    // Detach an older scan so the caller gets a fresh result rather than its
    // pre-invalidation promise. The detached task is ignored on completion.
    inFlight = null
  }

  return { refresh, invalidate, dispose }
}
