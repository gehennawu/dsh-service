import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SCHEDULE_FAILURE_THRESHOLD,
  createScheduleFailureMonitor,
  scheduleTurnOutcome,
} from '../overview-schedule.js'
import { createStrictContext } from './strict-context.js'

function receipt(id, messageId, sessionId = 'session-1', minutes = 0) {
  return {
    id,
    deliveredAt: new Date(Date.UTC(2026, 0, 1, 0, minutes)).toISOString(),
    scheduledAt: new Date(Date.UTC(2026, 0, 1, 0, minutes)).toISOString(),
    messageId,
    targetSessionId: sessionId,
  }
}

function fixture(options = {}) {
  const listeners = new Map()
  const calls = { catalog: 0, history: 0, sessionQuery: 0 }
  let tasks = options.tasks ?? []
  const histories = options.histories ?? {}
  let catalogError = null
  let historyErrorFor = null
  const schedule = {
    async catalog() {
      calls.catalog += 1
      if (catalogError !== null) throw catalogError
      return tasks
    },
    async history({ id, limit }) {
      calls.history += 1
      if (historyErrorFor === id) throw new Error('secret-history-error')
      return { id, records: (histories[id] ?? []).slice(0, limit) }
    },
  }
  const services = {
    schedule: options.noSchedule ? undefined : schedule,
    get sessionQuery() {
      calls.sessionQuery += 1
      throw new Error('must not read Session logs')
    },
  }
  const properties = options.noOn === true ? { on: undefined } : {
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(listener)
      return () => listeners.get(name).delete(listener)
    },
  }
  const ctx = createStrictContext({ services, properties })
  const monitor = createScheduleFailureMonitor({ ctx, historyLimit: options.historyLimit })
  const emit = (name, ...args) => {
    for (const listener of [...(listeners.get(name) ?? [])]) listener(...args)
  }
  const emitEvent = (sessionId, event) => emit('session/event', { id: sessionId }, event)
  const turn = (sessionId, turnNumber, messageId, outcome, sourceKind = 'schedule') => {
    emitEvent(sessionId, { type: 'turn/start', data: { turn: turnNumber } })
    if (messageId !== undefined) {
      emitEvent(sessionId, {
        type: 'user/message',
        data: { id: messageId, role: 'user', content: [{ type: 'text', text: 'secret-prompt' }], source: { kind: sourceKind } },
      })
    }
    const reason = outcome === 'error'
      ? { kind: 'error', error: { code: 'MODEL_ERROR', message: 'secret-error' } }
      : outcome === 'completed'
        ? { kind: 'completed' }
        : outcome === 'aborted'
          ? { kind: 'aborted', reason: { kind: 'user' } }
          : { kind: outcome }
    emitEvent(sessionId, { type: 'turn/end', data: { turn: turnNumber, reason } })
  }
  return {
    monitor,
    ctx,
    calls,
    listeners,
    emit,
    emitEvent,
    turn,
    setTasks(next) { tasks = next },
    failCatalog(error) { catalogError = error },
    failHistory(id) { historyErrorFor = id },
  }
}

test('schedule turn outcomes count only explicit errors and completed successes', () => {
  assert.equal(scheduleTurnOutcome({ kind: 'error' }), 'failed')
  assert.equal(scheduleTurnOutcome({ kind: 'completed' }), 'succeeded')
  assert.equal(scheduleTurnOutcome({ kind: 'aborted', reason: { kind: 'user' } }), 'neutral')
  assert.equal(scheduleTurnOutcome({ kind: 'blocked' }), 'neutral')
  assert.equal(scheduleTurnOutcome({ kind: 'max-tokens' }), 'neutral')
  assert.equal(scheduleTurnOutcome({ kind: 'interrupted' }), 'neutral')
  assert.equal(scheduleTurnOutcome({ kind: 'forked' }), 'neutral')
  assert.equal(scheduleTurnOutcome(null), 'neutral')
})

test('three consecutive failed turns of a delivered task surface count and titles only', async () => {
  const fx = fixture({
    tasks: [{ id: 'task-secret-id', title: 'Daily report', prompt: 'secret-prompt', status: 'active', target: { kind: 'session', sessionId: 'session-1' } }],
    histories: {
      'task-secret-id': [
        receipt('task-secret-id', 'm3', 'session-1', 3),
        receipt('task-secret-id', 'm2', 'session-1', 2),
        receipt('task-secret-id', 'm1', 'session-1', 1),
      ],
    },
  })
  fx.turn('session-1', 1, 'm1', 'error')
  fx.turn('session-1', 2, 'm2', 'error')
  assert.deepEqual(await fx.monitor.inspect(), { failed: 0, names: [] })
  fx.turn('session-1', 3, 'm3', 'error')
  const result = await fx.monitor.inspect()
  assert.deepEqual(result, { failed: 1, names: ['Daily report'] })
  const serialized = JSON.stringify(result)
  for (const secret of ['secret', 'session-1', 'm1', 'MODEL_ERROR']) {
    assert.equal(serialized.includes(secret), false)
  }
  assert.equal(fx.calls.sessionQuery, 0, 'the monitor must never read Session history or logs')
})

test('a completed turn resets the failure streak and is required again after later errors', async () => {
  const histories = { t1: [1, 2, 3, 4, 5, 6].map((n) => receipt('t1', `m${n}`, 's1', n)).reverse() }
  const fx = fixture({
    tasks: [{ id: 't1', title: 'Job', status: 'active' }],
    histories,
  })
  fx.turn('s1', 1, 'm1', 'error')
  fx.turn('s1', 2, 'm2', 'error')
  assert.equal((await fx.monitor.inspect()).failed, 0)
  fx.turn('s1', 3, 'm3', 'completed')
  assert.equal((await fx.monitor.inspect()).failed, 0)
  fx.turn('s1', 4, 'm4', 'error')
  fx.turn('s1', 5, 'm5', 'error')
  assert.equal((await fx.monitor.inspect()).failed, 0)
  fx.turn('s1', 6, 'm6', 'error')
  assert.equal((await fx.monitor.inspect()).failed, 1)
})

test('cancelled turns are excluded without counting as failures or successes', async () => {
  const fx = fixture({
    tasks: [{ id: 't1', title: 'Job', status: 'active' }],
    histories: {
      t1: [
        receipt('t1', 'm4', 's1', 4),
        receipt('t1', 'm3', 's1', 3),
        receipt('t1', 'm2', 's1', 2),
        receipt('t1', 'm1', 's1', 1),
      ],
    },
  })
  fx.turn('s1', 1, 'm1', 'error')
  fx.turn('s1', 2, 'm2', 'error')
  fx.turn('s1', 3, 'm3', 'aborted')
  assert.equal((await fx.monitor.inspect()).failed, 0)
  fx.turn('s1', 4, 'm4', 'error')
  assert.equal((await fx.monitor.inspect()).failed, 1)
})

test('paused, ended, and deleted tasks are excluded from failure evaluation', async () => {
  const histories = {
    active: [1, 2, 3].map((n) => receipt('active', `m${n}`, 's1', n)),
    paused: [4, 5, 6].map((n) => receipt('paused', `p${n}`, 's1', n)),
    ended: [7, 8, 9].map((n) => receipt('ended', `e${n}`, 's1', n)),
  }
  const fx = fixture({
    tasks: [
      { id: 'paused', title: 'Paused task', status: 'paused' },
      { id: 'ended', title: 'Ended task', status: 'ended' },
    ],
    histories,
  })
  for (let n = 4; n <= 6; n += 1) fx.turn('s1', n, `p${n}`, 'error')
  for (let n = 7; n <= 9; n += 1) fx.turn('s1', n, `e${n}`, 'error')
  assert.deepEqual(await fx.monitor.inspect(), { failed: 0, names: [] })
  assert.equal(fx.calls.history, 0, 'inactive tasks are not inspected')
  for (let n = 1; n <= 3; n += 1) fx.turn('s1', n, `m${n}`, 'error')
  fx.setTasks([
    { id: 'active', title: 'Active task', status: 'active' },
    { id: 'paused', title: 'Paused task', status: 'paused' },
    { id: 'ended', title: 'Ended task', status: 'ended' },
  ])
  assert.deepEqual(await fx.monitor.inspect(), { failed: 1, names: ['Active task'] })
  assert.equal(fx.calls.history, 1)
  fx.setTasks([{ id: 'deleted-task', title: 'Missing', status: 'active' }])
  assert.deepEqual(await fx.monitor.inspect(), { failed: 0, names: [] })
})

test('non-schedule user messages inside a failed turn are not recorded', async () => {
  const fx = fixture({
    tasks: [{ id: 't1', title: 'Job', status: 'active' }],
    histories: { t1: [1, 2, 3].map((n) => receipt('t1', `m${n}`, 's1', n)) },
  })
  for (let n = 1; n <= 3; n += 1) fx.turn('s1', n, `m${n}`, 'error', 'user')
  assert.deepEqual(await fx.monitor.inspect(), { failed: 0, names: [] })
})

test('delivery without an observed terminal turn is never treated as success', async () => {
  const fx = fixture({
    tasks: [{ id: 't1', title: 'Job', status: 'active' }],
    histories: { t1: [receipt('t1', 'm3', 's1'), receipt('t1', 'm2', 's1'), receipt('t1', 'm1', 's1')] },
  })
  fx.turn('s1', 1, 'm1', 'error')
  fx.turn('s1', 2, 'm2', 'error')
  // m3's receipt is acknowledged, but its turn is still open.
  fx.emitEvent('s1', { type: 'turn/start', data: { turn: 3 } })
  fx.emitEvent('s1', { type: 'user/message', data: { id: 'm3', source: { kind: 'schedule' } } })
  assert.equal((await fx.monitor.inspect()).failed, 0)
  fx.emitEvent('s1', { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  assert.equal((await fx.monitor.inspect()).failed, 0)
})

test('one batched reminder error applies to every task sharing its message id', async () => {
  const tasks = [
    { id: 't1', title: 'First', status: 'active' },
    { id: 't2', title: 'Second', status: 'active' },
  ]
  const records = [1, 2, 3].map((n) => receipt('shared', `batch-${n}`, 's1', n))
  const fx = fixture({ tasks, histories: { t1: records, t2: records } })
  for (let n = 1; n <= 3; n += 1) fx.turn('s1', n, `batch-${n}`, 'error')
  assert.deepEqual(await fx.monitor.inspect(), { failed: 2, names: ['First', 'Second'] })
})

test('friendly titles are capped at three while the failed task count stays complete', async () => {
  const tasks = [1, 2, 3, 4].map((n) => ({ id: `t${n}`, title: `Task ${n}`, prompt: 'secret-prompt', status: 'active' }))
  const histories = Object.fromEntries(tasks.map((task) => [
    task.id,
    [1, 2, 3].map((n) => receipt(task.id, `${task.id}-m${n}`, `s${task.id}`, n)),
  ]))
  const fx = fixture({ tasks, histories })
  for (const task of tasks) {
    for (let n = 1; n <= 3; n += 1) fx.turn(`s${task.id}`, n, `${task.id}-m${n}`, 'error')
  }
  assert.deepEqual(await fx.monitor.inspect(), { failed: 4, names: ['Task 1', 'Task 2', 'Task 3'] })
})

test('unavailable history cannot signal a clean observation', async () => {
  const fx = fixture({ tasks: [{ id: 'broken', status: 'active' }] })
  fx.failHistory('broken')
  assert.equal(await fx.monitor.inspect(), null)
})

test('malformed events, history failures, and missing services degrade without throwing', async () => {
  const fx = fixture({
    tasks: [
      { id: 'broken', title: 'Broken', status: 'active' },
      { id: 'working', title: 'Working', status: 'active' },
    ],
    histories: { working: [1, 2, 3].map((n) => receipt('working', `m${n}`, 's1', n)) },
  })
  fx.failHistory('broken')
  fx.emitEvent('s1', null)
  fx.emitEvent('s1', { type: 'user/message', data: { id: 'm1', source: { kind: 'schedule' } } })
  fx.emitEvent('s1', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  fx.emit('session/event', { id: 's1' }, { type: 'turn/start', data: { turn: 1 } })
  fx.emit('session/event', { id: 's1' }, { type: 'user/message', data: { id: 'm1', source: { kind: 'schedule' } } })
  fx.emit('session/event', { id: 's1' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error' } } })
  for (let n = 1; n <= 3; n += 1) fx.turn('s1', n + 1, `m${n}`, 'error')
  assert.deepEqual(await fx.monitor.inspect(), { failed: 1, names: ['Working'] })

  const noSchedule = fixture({ noSchedule: true })
  assert.equal(await noSchedule.monitor.inspect(), null)
  const noListener = fixture({ noOn: true, tasks: [{ id: 't1', title: 'Job', status: 'active' }] })
  assert.equal(await noListener.monitor.inspect(), null)
  const catalogFailure = fixture({ tasks: [] })
  catalogFailure.failCatalog(new Error('offline'))
  assert.equal(await catalogFailure.monitor.inspect(), null)
})

test('dispose unregisters listeners, clears observed outcomes, and disables inspection', async () => {
  const fx = fixture({
    tasks: [{ id: 't1', title: 'Job', status: 'active' }],
    histories: { t1: [1, 2, 3].map((n) => receipt('t1', `m${n}`, 's1', n)) },
  })
  for (let n = 1; n <= 3; n += 1) fx.turn('s1', n, `m${n}`, 'error')
  assert.equal((await fx.monitor.inspect()).failed, 1)
  fx.monitor.dispose()
  assert.equal(fx.listeners.get('session/event').size, 0)
  assert.equal(fx.listeners.get('session/disposed').size, 0)
  fx.turn('s1', 4, 'm4', 'error')
  assert.equal(await fx.monitor.inspect(), null)
  // Disposal is idempotent and sessions disposed mid-turn drop partial state.
  fx.monitor.dispose()
  const second = fixture({ tasks: [{ id: 't1', title: 'Job', status: 'active' }] })
  second.turn('s1', 1, 'm1', 'error')
  second.emit('session/disposed', { id: 's1' })
  second.turn('s1', 1, 'm2', 'error')
  assert.equal((await second.monitor.inspect()).failed, 0)
})
