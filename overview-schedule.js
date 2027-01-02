// Overview helper for consecutive scheduled-task execution failures.
//
// DSH 0.3.0-rc.5 Schedule storage persists inbox delivery acknowledgements,
// not model execution results. This monitor therefore listens to the Host's
// post-commit `session/event` feed and remembers only terminal outcomes of
// turns that contain a schedule-delivered user message. Matching receipts from
// Schedule's small in-memory history then reveals three consecutive error turns.
// It never reads Session logs, never treats an acknowledged delivery as a
// successful run, and never creates, retries, or mutates tasks.

export const SCHEDULE_FAILURE_THRESHOLD = 3
export const SCHEDULE_HISTORY_LIMIT = 12
export const SCHEDULE_FAILURE_NAMES_LIMIT = 3
export const SCHEDULE_OUTCOME_CACHE_LIMIT = 1000

/**
 * Classify a closed turn's failure state without retaining its error text.
 * `completed` is a successful run and resets a failure streak. Explicit
 * cancellation (`aborted`) and other non-error closers are neutral. Only an
 * `error` turn increments the streak.
 *
 * @param {{ kind?: unknown } | null | undefined} reason - Turn end reason.
 * @returns {'failed' | 'succeeded' | 'neutral'}
 */
export function scheduleTurnOutcome(reason) {
  if (reason === null || typeof reason !== 'object') return 'neutral'
  if (reason.kind === 'error') return 'failed'
  if (reason.kind === 'completed') return 'succeeded'
  return 'neutral'
}

/**
 * Create the ctx-bound, read-only monitor used by the Host health endpoint.
 *
 * The monitor registers root `session/event` and `session/disposed` listeners
 * when `ctx.on` is available. It keeps a bounded in-memory map of outcomes for
 * schedule-delivered messages observed during this Host runtime. `inspect()`
 * reads `schedule.catalog()` and recent `schedule.history({ id, limit })`
 * receipts, never Session history or Session logs. A task is reported only
 * when it is currently `active` and its newest non-neutral completed receipts
 * contain three failed turns before a completed turn. Paused/ended/deleted
 * tasks are excluded, cancelled turns are neutral, and a later completed turn
 * clears the alert naturally on the next inspection.
 *
 * Results expose only `{ failed, names }` (names are at most three task
 * titles). They never include prompts, task ids, targets, Session ids,
 * message ids, or error details.
 *
 * @param {object} options
 * @param {object} options.ctx - Cordis Host context.
 * @param {number} [options.historyLimit] - Recent receipts per task (3–50).
 * @returns {{
 *   inspect: () => Promise<{ failed: number, names: string[] } | null>,
 *   dispose: () => void,
 * }}
 */
export function createScheduleFailureMonitor({ ctx, historyLimit } = {}) {
  const limit = Number.isSafeInteger(historyLimit) && historyLimit >= SCHEDULE_FAILURE_THRESHOLD
    ? Math.min(historyLimit, 50)
    : SCHEDULE_HISTORY_LIMIT
  const outcomes = new Map()
  const activeTurns = new Map()
  const disposers = []
  let disposed = false
  let listening = false

  const rememberOutcome = (key, outcome) => {
    if (disposed) return
    if (outcomes.has(key)) outcomes.delete(key)
    outcomes.set(key, outcome)
    if (outcomes.size > SCHEDULE_OUTCOME_CACHE_LIMIT) {
      const oldest = outcomes.keys().next().value
      if (oldest !== undefined) outcomes.delete(oldest)
    }
  }

  const onSessionEvent = (session, event) => {
    if (disposed || session === null || typeof session !== 'object' || typeof session.id !== 'string') return
    if (event === null || typeof event !== 'object') return
    const sessionId = session.id
    if (sessionId === '') return
    const data = event.data
    if (event.type === 'turn/start') {
      const turn = data?.turn
      if (!Number.isSafeInteger(turn)) return
      // A Session has one active turn. Starting another replaces any stale
      // partial observation (for example, after an unseen repair closer).
      activeTurns.set(sessionId, { turn, messageIds: new Set() })
      return
    }
    if (event.type === 'user/message') {
      if (data?.source?.kind !== 'schedule') return
      const messageId = typeof data?.id === 'string' ? data.id : ''
      if (messageId === '') return
      const turn = activeTurns.get(sessionId)
      // Messages are claimed after turn/start in a normally closed turn. If
      // this listener joined mid-turn, there is no trustworthy turn boundary,
      // so leave the message unmatched instead of guessing.
      if (turn !== undefined) turn.messageIds.add(messageId)
      return
    }
    if (event.type !== 'turn/end') return
    const active = activeTurns.get(sessionId)
    if (active === undefined) return
    const turn = data?.turn
    if (!Number.isSafeInteger(turn) || turn !== active.turn) return
    const outcome = scheduleTurnOutcome(data?.reason)
    for (const messageId of active.messageIds) {
      rememberOutcome(`${sessionId}\u0000${messageId}`, outcome)
    }
    activeTurns.delete(sessionId)
  }

  const onSessionDisposed = (session) => {
    if (disposed || session === null || typeof session !== 'object' || typeof session.id !== 'string') return
    activeTurns.delete(session.id)
  }

  const safeListener = (fn) => (...args) => {
    try {
      fn(...args)
    } catch (_) {
      // This is an advisory overview feed. A malformed event must never fail
      // the host's Session append or another listener.
    }
  }

  if (typeof ctx?.on === 'function') {
    try {
      const disposeEvent = ctx.on('session/event', safeListener(onSessionEvent))
      if (typeof disposeEvent === 'function') disposers.push(disposeEvent)
      const disposeDisposed = ctx.on('session/disposed', safeListener(onSessionDisposed))
      if (typeof disposeDisposed === 'function') disposers.push(disposeDisposed)
      listening = true
    } catch (_) {
      disposeMonitor()
      listening = false
    }
  }

  function disposeMonitor() {
    disposed = true
    for (const dispose of disposers.splice(0).reverse()) {
      try {
        dispose()
      } catch (_) {}
    }
    outcomes.clear()
    activeTurns.clear()
  }

  const outcomeFor = (receipt) => {
    const messageId = typeof receipt?.messageId === 'string' ? receipt.messageId : ''
    const sessionId = typeof receipt?.targetSessionId === 'string' ? receipt.targetSessionId : ''
    if (messageId === '' || sessionId === '') return undefined
    return outcomes.get(`${sessionId}\u0000${messageId}`)
  }

  const inspectTask = async (schedule, task, minimum) => {
    const page = await schedule.history({ id: task.id, limit })
    const records = Array.isArray(page) ? page : page?.records
    if (!Array.isArray(records)) return null
    const receipts = records
      .filter((record) => record !== null && typeof record === 'object' &&
        typeof record.messageId === 'string' && record.messageId !== '' &&
        typeof record.targetSessionId === 'string' && record.targetSessionId !== '')
      .slice()
      .sort((left, right) => {
        const lt = Date.parse(left.deliveredAt ?? left.scheduledAt ?? '')
        const rt = Date.parse(right.deliveredAt ?? right.scheduledAt ?? '')
        return (Number.isFinite(rt) ? rt : 0) - (Number.isFinite(lt) ? lt : 0)
      })
      .slice(0, limit)
    let failures = 0
    for (const receipt of receipts) {
      const outcome = outcomeFor(receipt)
      if (outcome === undefined || outcome === 'neutral') continue
      if (outcome === 'failed') {
        failures += 1
        if (failures >= minimum) return true
        continue
      }
      if (outcome === 'succeeded') return false
    }
    return false
  }

  return {
    async inspect(minimum = SCHEDULE_FAILURE_THRESHOLD) {
      if (disposed || !listening || typeof ctx?.get !== 'function') return null
      let schedule
      try {
        schedule = ctx.get('schedule')
      } catch (_) {
        return null
      }
      if (schedule === undefined || schedule === null ||
        typeof schedule.catalog !== 'function' || typeof schedule.history !== 'function') return null
      let catalog
      try {
        catalog = await schedule.catalog()
      } catch (_) {
        return null
      }
      if (!Array.isArray(catalog) || disposed) return null
      const active = catalog.filter((task) => task !== null && typeof task === 'object' &&
        task.status === 'active' && typeof task.id === 'string' && task.id !== '')
      const failedTasks = []
      let incomplete = false
      for (const task of active) {
        if (disposed) return null
        let failed = false
        try {
          failed = await inspectTask(schedule, task, minimum)
        } catch (_) {
          failed = null
        }
        if (disposed) return null
        if (failed === null) incomplete = true
        if (failed) failedTasks.push(task)
      }
      // 已确认的故障仍可提示；只有完整观测才允许报告零故障并解除静音。
      if (incomplete && failedTasks.length === 0) return null
      const names = []
      for (const task of failedTasks) {
        if (names.length >= SCHEDULE_FAILURE_NAMES_LIMIT) break
        const title = typeof task.title === 'string' ? task.title.trim() : ''
        if (title !== '' && !names.includes(title)) names.push(title)
      }
      return { failed: failedTasks.length, names }
    },
    dispose: disposeMonitor,
  }
}
