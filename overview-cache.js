/**
 * Create a lazily refreshed, single-flight read shared by overview monitors.
 * No timer is created: callers drive reads. Concurrent calls share one load,
 * and both outcomes stay cached for refreshMs. Invalidation detaches an older
 * load so it cannot publish; disposal permanently ignores further calls and
 * late results.
 *
 * @param {object} options
 * @param {() => unknown} options.read
 * @param {(value: unknown) => unknown} options.summarize
 * @param {number} options.refreshMs finite, non-negative cache lifetime
 * @param {() => number} [options.now]
 * @returns {{read: () => Promise<unknown>, invalidate: () => void, dispose: () => void}}
 */
export function createSingleFlightCache({ read, summarize, refreshMs, now = Date.now } = {}) {
  if (typeof read !== 'function') throw new TypeError('overview cache requires a read function')
  if (typeof summarize !== 'function') throw new TypeError('overview cache requires a summarize function')
  if (!Number.isFinite(refreshMs) || refreshMs < 0) throw new TypeError('overview cache requires a non-negative refresh interval')

  let lastAttemptAt = null
  let cached = null
  let inFlight = null
  let disposed = false
  let revision = 0

  const readCache = () => {
    if (disposed) return Promise.resolve(null)
    if (inFlight !== null) return inFlight
    const at = now()
    if (lastAttemptAt !== null && at >= lastAttemptAt && at - lastAttemptAt < refreshMs) {
      return Promise.resolve(cached)
    }
    lastAttemptAt = at
    const myRevision = revision
    const task = Promise.resolve()
      .then(read)
      .then((value) => {
        if (disposed || myRevision !== revision) return null
        cached = summarize(value)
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

  // An older in-flight read can no longer publish.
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

  return { read: readCache, invalidate, dispose }
}
