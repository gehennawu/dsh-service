import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MODEL_AUTH_CONSECUTIVE_FAILURES,
  MODEL_AUTH_WINDOW_MS,
  createOverviewAuthTracker,
  isExplicitModelAuthFailure,
} from '../overview-auth.js'

test('only explicit authentication failures count; ordinary 403/429 and message text do not', () => {
  const failure = (code, status, message = '') => ({ code, status, message })
  for (const code of ['AUTH', 'INVALID_CREDENTIAL', 'ACCOUNT_TOKEN_INVALID', 'ACCOUNT_SIGN_IN_REQUIRED', 'MISSING_CREDENTIAL', 'HTTP_401']) {
    assert.equal(isExplicitModelAuthFailure(failure(code, 401)), true, code)
  }
  assert.equal(isExplicitModelAuthFailure(failure('', 401)), true)
  assert.equal(isExplicitModelAuthFailure(failure('UNKNOWN', 401)), true)
  assert.equal(isExplicitModelAuthFailure(failure('AUTH', 403)), true, 'an explicit code remains authoritative')
  assert.equal(isExplicitModelAuthFailure(failure('UNKNOWN', 403)), false)
  assert.equal(isExplicitModelAuthFailure(failure('HTTP_403', 403)), false)
  assert.equal(isExplicitModelAuthFailure(failure('HTTP_429', 429)), false)
  assert.equal(isExplicitModelAuthFailure(failure('RATE_LIMIT', 429)), false)
  assert.equal(isExplicitModelAuthFailure(failure('AUTH', 429)), false, 'rate limiting never becomes an auth failure')
  assert.equal(isExplicitModelAuthFailure(failure('QUOTA', 402)), false)
  assert.equal(isExplicitModelAuthFailure(failure('ABORTED', 401)), false)
  assert.equal(isExplicitModelAuthFailure(failure('TOOL_ACTIVATION_FAILED', 401)), false)
  assert.equal(isExplicitModelAuthFailure(failure('UNKNOWN', 500, '401 Unauthorized invalid api key sk-secret')), false)
  assert.equal(isExplicitModelAuthFailure(null), false)
  assert.equal(isExplicitModelAuthFailure('AUTH'), false)
})

function harness(options = {}) {
  let clock = options.start ?? Date.UTC(2026, 11, 26, 1, 0, 0)
  let seq = 0
  const tracker = createOverviewAuthTracker({ ...options, now: () => clock })
  const event = (session, type, data, options = {}) => {
    const item = {
      seq: options.seq ?? ++seq,
      type,
      time: clock,
      data,
    }
    return tracker.recordSessionEvent(session, item)
  }
  return {
    tracker,
    event,
    advance: (ms) => { clock += ms },
    authFailure: (session, provider = 'alpha', failure = { code: 'AUTH', status: 401 }) => {
      event(session, 'request/context', { provider, model: 'm' })
      return event(session, 'turn/end', { turn: seq, reason: { kind: 'error', error: failure } })
    },
  }
}

test('three consecutive auth failures alert, while success clears the provider and interrupted output does not', () => {
  const { tracker, event, authFailure } = harness()
  authFailure('s1')
  authFailure('s1')
  assert.deepEqual(tracker.snapshot(), [], 'two failures are not enough')

  authFailure('s1')
  const alerts = tracker.snapshot()
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].provider, 'alpha')
  assert.equal(alerts[0].failed, MODEL_AUTH_CONSECUTIVE_FAILURES)
  assert.equal('message' in alerts[0], false)
  assert.equal('account' in alerts[0], false)

  event('s1', 'assistant/message', { interrupted: true, message: {} })
  assert.equal(tracker.snapshot().length, 1, 'an interrupted partial response is not a successful authentication')
  event('s1', 'assistant/message', { message: { role: 'assistant', source: { provider: 'other' } } })
  assert.equal(tracker.snapshot().length, 1, 'success on another provider does not clear alpha')
  event('s1', 'assistant/message', { message: { role: 'assistant', source: { provider: 'alpha' } } })
  assert.deepEqual(tracker.snapshot(), [])
})

test('providers are counted independently and provider switches attribute later failures correctly', () => {
  const { tracker, event, authFailure } = harness()
  authFailure('s1', 'alpha')
  authFailure('s1', 'alpha')
  authFailure('s2', 'beta')
  authFailure('s2', 'beta')
  assert.deepEqual(tracker.snapshot(), [])

  event('s1', 'model/selection', { provider: 'beta', model: 'm' })
  authFailure('s1', 'beta')
  // request/context above leaves s1 on beta; beta now has three failures, alpha has two.
  assert.deepEqual(tracker.snapshot().map(({ provider, failed }) => ({ provider, failed })), [{ provider: 'beta', failed: 3 }])
})

test('retry events use their own provider and tool or generic errors never count', () => {
  const { tracker, event, authFailure } = harness({ threshold: 2 })
  event('s1', 'request/context', { provider: 'alpha', model: 'm' })
  event('s1', 'llm/retry', { provider: 'gamma', failure: { code: 'ACCOUNT_TOKEN_INVALID' } })
  event('s1', 'llm/retry', { provider: 'gamma', failure: { code: 'INVALID_CREDENTIAL' } })
  assert.deepEqual(tracker.snapshot().map(({ provider, failed }) => ({ provider, failed })), [{ provider: 'gamma', failed: 2 }])

  event('s1', 'turn/end', { reason: { kind: 'error', error: { code: 'UNKNOWN', status: 500, message: '401 authentication failed' } } })
  event('s1', 'turn/end', { reason: { kind: 'error', error: { code: 'HTTP_403', status: 403 } } })
  event('s1', 'turn/end', { reason: { kind: 'error', error: { code: 'RATE_LIMIT', status: 429 } } })
  event('s1', 'turn/end', { reason: { kind: 'error', error: { code: 'TOOL_ACTIVATION_FAILED' } } })
  assert.deepEqual(tracker.snapshot().map(({ provider }) => provider), ['gamma'], 'unrelated failures do not create alpha alerts')
  authFailure('s1', 'alpha')
  authFailure('s1', 'alpha')
  assert.deepEqual(tracker.snapshot().map(({ provider }) => provider), ['alpha', 'gamma'])
})

test('duplicate sequence numbers do not inflate the failure count', () => {
  const { tracker, event } = harness({ threshold: 3 })
  let seq = 100
  const send = (type, data, sequence = ++seq) => event('s1', type, data, { seq: sequence })
  send('request/context', { provider: 'alpha' })
  const auth = { reason: { kind: 'error', error: { code: 'AUTH' } } }
  const firstFailureSeq = ++seq
  send('turn/end', auth, firstFailureSeq)
  // The same durable event delivered twice must not advance the streak.
  send('turn/end', auth, firstFailureSeq)
  assert.deepEqual(tracker.snapshot(), [])
  send('turn/end', auth)
  assert.deepEqual(tracker.snapshot(), [], 'the duplicate did not count as the second failure')
  send('turn/end', auth)
  assert.equal(tracker.snapshot()[0]?.failed, 3)
})

test('failures outside the 15-minute window reset, while reached alerts persist without a time-based expiry until explicit success', () => {
  const { tracker, event, authFailure, advance } = harness()
  authFailure('s1')
  authFailure('s1')
  advance(MODEL_AUTH_WINDOW_MS + 1)
  authFailure('s1')
  assert.deepEqual(tracker.snapshot(), [], 'the first two failures are stale')
  assert.equal(tracker.snapshot(1)[0].failed, 1)
  assert.equal(tracker.snapshot(1)[0].firstAt, tracker.snapshot(1)[0].lastAt)
  authFailure('s1')
  authFailure('s1')
  assert.equal(tracker.snapshot()[0].provider, 'alpha')

  advance(30 * 24 * 60 * 60 * 1000)
  assert.equal(tracker.snapshot().length, 1, 'an old alert remains until an explicit success or clear')
  event('s1', 'assistant/message', { message: { role: 'assistant', source: { provider: 'alpha' } } })
  assert.deepEqual(tracker.snapshot(), [], 'a successful message clears the alert')

  authFailure('s1', 'alpha')
  assert.deepEqual(tracker.snapshot(), [], 'success starts a fresh consecutive-failure streak')
  authFailure('s1', 'alpha')
  authFailure('s1', 'alpha')
  assert.equal(tracker.snapshot()[0].provider, 'alpha')

  event('s1', 'request/context', { provider: 'beta' })
  authFailure('s1', 'beta')
  authFailure('s1', 'beta')
  advance(1000)
  authFailure('s1', 'beta')
  assert.equal(tracker.snapshot()[0].provider, 'beta')
})

test('recoveredProviders lists only observed failures confirmed by a successful message and withdraws on the next failure', () => {
  const { tracker, event, authFailure } = harness()
  event('other', 'assistant/message', { message: { role: 'assistant', source: { provider: 'unrelated' } } })
  assert.deepEqual(tracker.recoveredProviders(), [], 'success on a never-failing provider is not reported')

  authFailure('s1')
  authFailure('s1')
  authFailure('s1')
  assert.equal(tracker.snapshot().length, 1)
  assert.deepEqual(tracker.recoveredProviders(), [], 'a failing provider is not recovered')

  event('s1', 'assistant/message', { interrupted: true, message: { role: 'assistant', source: { provider: 'alpha' } } })
  assert.equal(tracker.snapshot().length, 1, 'an interrupted message does not clear the alert')
  assert.deepEqual(tracker.recoveredProviders(), [], 'an interrupted message is not successful recovery')

  event('s1', 'assistant/message', { message: { role: 'assistant', source: { provider: 'alpha' } } })
  assert.deepEqual(tracker.snapshot(), [])
  assert.deepEqual(tracker.recoveredProviders(), ['alpha'])

  authFailure('s1')
  assert.deepEqual(tracker.recoveredProviders(), [], 'a new failure withdraws the previous recovery')
  assert.deepEqual(tracker.snapshot(), [], 'the failure count restarted after success')
  authFailure('s1')
  authFailure('s1')
  assert.equal(tracker.snapshot()[0]?.provider, 'alpha')
})

test('recoveredProviders is bounded by maxProviders and cleared by clear and dispose', () => {
  const { tracker, event, authFailure } = harness({ threshold: 1, maxProviders: 2 })
  for (const provider of ['alpha', 'beta', 'gamma']) {
    authFailure(`s-${provider}`, provider)
    event(`s-${provider}`, 'assistant/message', { message: { role: 'assistant', source: { provider } } })
  }
  assert.deepEqual(tracker.recoveredProviders(), ['beta', 'gamma'], 'oldest recovery is evicted')

  authFailure('s-beta', 'beta')
  assert.deepEqual(tracker.recoveredProviders(), ['gamma'])
  tracker.clear('gamma')
  assert.deepEqual(tracker.recoveredProviders(), [])

  authFailure('s-alpha', 'alpha')
  event('s-alpha', 'assistant/message', { message: { role: 'assistant', source: { provider: 'alpha' } } })
  assert.deepEqual(tracker.recoveredProviders(), ['alpha'])
  tracker.clear()
  assert.deepEqual(tracker.recoveredProviders(), [])

  authFailure('s-alpha', 'alpha')
  event('s-alpha', 'assistant/message', { message: { role: 'assistant', source: { provider: 'alpha' } } })
  assert.deepEqual(tracker.recoveredProviders(), ['alpha'])
  tracker.dispose()
  assert.deepEqual(tracker.recoveredProviders(), [])
})

test('bounded provider memory and disposal clear alerts without retaining message data', () => {
  const { tracker, event, authFailure } = harness({ threshold: 1, maxProviders: 2, maxSessions: 1 })
  for (const provider of ['alpha', 'beta', 'gamma']) authFailure(`s-${provider}`, provider)
  const alerts = tracker.snapshot()
  assert.equal(alerts.length, 2, 'provider state is bounded')
  assert.equal(JSON.stringify(alerts).includes('secret'), false)
  tracker.dispose()
  assert.deepEqual(tracker.snapshot(), [])
  authFailure('after', 'delta')
  assert.deepEqual(tracker.snapshot(), [])
})
