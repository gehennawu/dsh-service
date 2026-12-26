// Read-only overview summary for plugins rejected by DSH's version compatibility gate.
//
// DSH 0.3.0-rc.5's PluginManager.listBundles() reads local profile/package state and marks a
// selected bundle that fails compatibility evaluation with error.code 'incompatible-version'.
// A preflight-denied Loader row only carries disabled:true (no reason), so it cannot be
// distinguished from an intentionally disabled plugin; only the explicit bundle error is used.
// This module never enumerates registries, installs plugins, edits exemptions, or scans files.

export const INCOMPATIBLE_PLUGIN_REFRESH_MS = 60 * 1000
const MAX_NAMES = 3
const MAX_NAME_LENGTH = 214

function packageName(value) {
  if (typeof value !== 'string') return null
  const name = value.trim()
  if (name === '' || name.length > MAX_NAME_LENGTH) return null
  if (/[\u0000-\u001f\u007f]/.test(name)) return null
  return name
}

function incompatibleNamesOf(bundle) {
  if (bundle === null || typeof bundle !== 'object' || bundle.enabled !== true) return []
  const error = bundle.error
  if (error === null || typeof error !== 'object' || error.code !== 'incompatible-version') return []
  const names = []
  const incompatible = Array.isArray(error.incompatible) ? error.incompatible : []
  for (const issue of incompatible) {
    if (issue === null || typeof issue !== 'object') continue
    const name = packageName(issue.name)
    if (name !== null) names.push(name)
  }
  if (names.length === 0) {
    const fallback = packageName(bundle.name)
    if (fallback !== null) names.push(fallback)
  }
  return names
}

/**
 * Summarize enabled bundles that DSH explicitly rejected as version-incompatible.
 * Disabled bundles, other error codes, and malformed entries without a package name are ignored.
 * The caller supplies the bundle list read from PluginManager.listBundles().
 *
 * @param {readonly unknown[]} bundles
 * @returns {{failed: number, names: readonly string[]} | null} null when the input is not a list
 */
export function summarizeIncompatiblePlugins(bundles) {
  if (!Array.isArray(bundles)) return null
  const seen = new Set()
  const names = []
  let failed = 0
  for (const bundle of bundles) {
    for (const name of incompatibleNamesOf(bundle)) {
      if (seen.has(name)) continue
      seen.add(name)
      failed += 1
      if (names.length < MAX_NAMES) names.push(name)
    }
  }
  return Object.freeze({ failed, names: Object.freeze(names) })
}

/**
 * Lazily read and cache DSH's explicit incompatible-bundle summary for the overview.
 * No timer or background task is created: health polling calls inspect(). Concurrent calls
 * share one listBundles() request, and both successes and failures are cached for refreshMs.
 * A missing PluginManager/listBundles (old host or non-profile context), an unexpected thrown
 * error, or a malformed result degrades to null rather than throwing into the health endpoint.
 *
 * @param {object} [options]
 * @param {object} [options.ctx] Cordis context; only ctx.get('pluginManager') is used.
 * @param {number} [options.refreshMs] Cache lifetime in milliseconds.
 * @param {() => number} [options.now]
 * @returns {{inspect: () => Promise<{failed: number, names: readonly string[]} | null>, invalidate: () => void, dispose: () => void}}
 */
export function createIncompatiblePluginMonitor({
  ctx,
  refreshMs = INCOMPATIBLE_PLUGIN_REFRESH_MS,
  now = Date.now,
} = {}) {
  const interval = Number.isFinite(refreshMs) && refreshMs >= 0
    ? refreshMs
    : INCOMPATIBLE_PLUGIN_REFRESH_MS
  let lastAttemptAt = null
  let cached = null
  let inFlight = null
  let disposed = false
  let revision = 0

  const currentTime = () => {
    const value = now()
    return Number.isFinite(value) ? value : Date.now()
  }

  const readBundles = () => {
    if (typeof ctx?.get !== 'function') return null
    let manager
    try {
      manager = ctx.get('pluginManager')
    } catch (_) {
      return null
    }
    if (manager === null || manager === undefined || typeof manager.listBundles !== 'function') return null
    // listBundles() is the only manager method read here; it is a local read-only listing.
    return manager.listBundles()
  }

  const inspect = () => {
    if (disposed) return Promise.resolve(null)
    if (inFlight !== null) return inFlight
    const at = currentTime()
    if (lastAttemptAt !== null && at >= lastAttemptAt && at - lastAttemptAt < interval) {
      return Promise.resolve(cached)
    }
    lastAttemptAt = at
    const myRevision = revision
    const task = Promise.resolve()
      .then(readBundles)
      .then((bundles) => {
        if (disposed || myRevision !== revision) return null
        cached = summarizeIncompatiblePlugins(bundles)
        return cached
      }, () => {
        if (disposed || myRevision !== revision) return null
        cached = null
        return null
      })
      .finally(() => {
        if (inFlight === task) inFlight = null
      })
    inFlight = task
    return task
  }

  // Force the next inspect() to read again (for example after enabling, updating, or exempting a plugin).
  // An older in-flight read can no longer publish its result.
  const invalidate = () => {
    if (disposed) return
    revision += 1
    lastAttemptAt = null
    cached = null
    inFlight = null
  }

  const dispose = () => {
    disposed = true
    revision += 1
    cached = null
    inFlight = null
  }

  return { inspect, invalidate, dispose }
}
