import assert from 'node:assert/strict'
import test from 'node:test'

import { createQuotaThrottle } from '../index.js'
import { createQuotaRoutes } from '../quota-routes.js'
import {
  createQuotaQueryFailureTracker,
  observeQuotaThrottle,
} from '../overview-quota.js'
import { normalizeAlertLimits } from '../overview-policy.js'
import { createStrictContext } from './strict-context.js'

test('quota failure threshold accepts only integers from 1 through 10 and falls back safely', () => {
  for (let quota = 1; quota <= 10; quota += 1) assert.equal(normalizeAlertLimits({ quota }).quota, quota)
  for (const value of [0, 11, -1, 1.5, '3', null, undefined, NaN, Infinity]) {
    assert.equal(normalizeAlertLimits({ quota: value }).quota, 3)
  }
})

test('tracker counts consecutive manual failures per provider and resets on success', () => {
  const tracker = createQuotaQueryFailureTracker()
  for (let i = 1; i <= 3; i += 1) {
    assert.equal(tracker.begin('alpha'), true)
    assert.equal(tracker.settle('alpha', { ok: false, code: 'upstream-error', detail: 'secret' }), true)
    assert.deepEqual(tracker.snapshot(), [{ provider: 'alpha', failed: i }])
  }
  // 自动查询失败没有 begin，不增加计数；真实成功的自动查询也能证明恢复。
  assert.equal(tracker.settle('alpha', { ok: false, code: 'cancelled' }), false)
  assert.deepEqual(tracker.snapshot(), [{ provider: 'alpha', failed: 3 }])
  assert.equal(tracker.settle('alpha', { ok: true }), true)
  assert.deepEqual(tracker.snapshot(), [])
  assert.equal(tracker.settle('unknown', { ok: false }), false)
  assert.deepEqual(tracker.snapshot(), [])
})

test('tracker isolates providers, cancels pending work, clears config changes, drops removed providers', () => {
  const tracker = createQuotaQueryFailureTracker()
  tracker.begin('beta')
  tracker.settle('beta', { ok: false })
  tracker.begin('alpha')
  tracker.settle('alpha', { ok: false })
  assert.deepEqual(tracker.snapshot(), [{ provider: 'alpha', failed: 1 }, { provider: 'beta', failed: 1 }])

  tracker.begin('alpha')
  tracker.cancelPending('alpha')
  tracker.settle('alpha', { ok: false })
  assert.deepEqual(tracker.snapshot(), [{ provider: 'alpha', failed: 1 }, { provider: 'beta', failed: 1 }],
    'cancelled/rejected query does not increment')

  tracker.forget('alpha')
  assert.deepEqual(tracker.snapshot(), [{ provider: 'beta', failed: 1 }])
  tracker.prune(new Set())
  assert.deepEqual(tracker.snapshot(), [])
  for (const provider of ['', 'line\nbreak', 'x'.repeat(257), null]) {
    assert.equal(tracker.begin(provider), false)
  }
  assert.deepEqual(tracker.snapshot(), [])
  tracker.dispose()
  assert.deepEqual(tracker.snapshot(), [])
})

test('observing the real throttle counts only manual outcomes and clears on forget/reset/prune', () => {
  const tracker = createQuotaQueryFailureTracker()
  const throttle = createQuotaThrottle()
  const methods = {
    settle: throttle.settle,
    forget: throttle.forget,
    resetGates: throttle.resetGates,
    prune: throttle.prune,
  }
  const detach = observeQuotaThrottle(throttle, tracker)
  for (const [name, method] of Object.entries(methods)) assert.equal(throttle[name], method)

  tracker.begin('alpha')
  throttle.settle('alpha', { ok: false, code: 'cancelled' })
  assert.deepEqual(tracker.snapshot(), [{ provider: 'alpha', failed: 1 }], 'a timed-out/cancelled manual request is a real failure')
  throttle.settle('alpha', { ok: false, code: 'upstream-error' })
  assert.deepEqual(tracker.snapshot(), [{ provider: 'alpha', failed: 1 }], 'background failures do not accumulate')
  throttle.settle('alpha', { ok: true })
  assert.deepEqual(tracker.snapshot(), [], 'a real upstream success recovers the provider')

  tracker.begin('alpha')
  throttle.settle('alpha', { ok: false })
  tracker.begin('alpha')
  throttle.forget('alpha')
  throttle.settle('alpha', { ok: false })
  assert.deepEqual(tracker.snapshot(), [], 'forget clears pending and previous failures; stale settlement is ignored')

  tracker.begin('alpha')
  throttle.settle('alpha', { ok: false })
  throttle.resetGates('alpha')
  assert.deepEqual(tracker.snapshot(), [], 'configuration/credential changes reset legacy failures')
  tracker.begin('alpha')
  throttle.settle('alpha', { ok: false })
  throttle.prune(new Set())
  assert.deepEqual(tracker.snapshot(), [], 'removed channels cannot keep stale alerts')

  tracker.begin('beta')
  throttle.settle('beta', { ok: false })
  detach()
  detach()
  for (const [name, method] of Object.entries(methods)) assert.equal(throttle[name], method)
  throttle.settle('beta', { ok: true })
  assert.deepEqual(tracker.snapshot(), [{ provider: 'beta', failed: 1 }], 'detaching stops all observer notifications')
})

test('throttle observers can be removed independently and cannot disrupt throttle state', () => {
  const throttle = createQuotaThrottle()
  const events = []
  const detachFirst = throttle.observe((event) => events.push(['first', event.type, event.provider]))
  const detachFailing = throttle.observe(() => { throw new Error('observer failed') })
  const detachSecond = throttle.observe((event) => events.push(['second', event.type, event.provider]))

  assert.doesNotThrow(() => throttle.settle('alpha', { ok: true }))
  assert.equal(throttle.view('alpha').lastError, undefined)
  detachFirst()
  detachFirst()
  detachSecond()
  throttle.settle('alpha', { ok: false, code: 'cancelled' })
  detachFailing()
  assert.deepEqual(events, [['first', 'settle', 'alpha'], ['second', 'settle', 'alpha']])
  assert.equal(throttle.view('alpha').lastError, 'cancelled')
  assert.throws(() => throttle.observe(null), TypeError)
})

test('quota failure observer clears pending counts when resetGates supersedes inflight work', () => {
  const tracker = createQuotaQueryFailureTracker()
  const throttle = createQuotaThrottle()
  const detach = observeQuotaThrottle(throttle, tracker)
  const old = throttle.attempt('alpha', 100_000)
  assert.equal(old.ok, true)
  tracker.begin('alpha')
  assert.equal(throttle.resetGates('alpha').ok, true)
  assert.equal(old.isCurrent(), false)
  assert.equal(throttle.attempt('alpha', 100_001).ok, true)
  assert.equal(throttle.settle('alpha', { ok: false }), undefined)
  assert.deepEqual(tracker.snapshot(), [], 'observed reset preserves the previous clear-on-command contract')
  detach()
})

test('quota-refresh begins counting only after an accepted forced manual refresh', async () => {
  const tracker = createQuotaQueryFailureTracker()
  let forceResult = { ok: true }
  let paused = false
  let profileAvailable = true
  let kicked = 0
  let refreshResult = { ok: true }
  const throttle = { force: () => forceResult }
  const routes = createQuotaRoutes({
    ctx: createStrictContext({ services: { settings: undefined, llm: undefined, credentials: undefined } }),
    kickQuotaRefresh: () => { kicked += 1 },
    quotaThrottle: throttle,
    refreshQuotaConfigCache: async () => ({}),
    serializeQuotaConfigWrite: async () => ({ ok: true }),
    MAX_QUOTA_PROVIDER_NAME: 128, MAX_QUOTA_RESET_CARDS: 500, MAX_QUOTA_RESET_CARDS_PER_PROVIDER: 10, MAX_QUOTA_RESET_CARD_ACCOUNT: 128,
    canonicalResetCardExpiresAt: value => value,
    QUOTA_ADAPTER_BY_KIND: new Map(), name: 'dsh-service', quotaCredentialConfigured: async () => true,
    quotaCredentialHintNames: () => [], quotaProviderPaused: () => paused,
    quotaCredentials: { inspect: async () => ({ ok: true, value: { state: 'granted', ref: 'DEMO_KEY', target: 'https://demo.example', kind: 'demo', independent: false } }) },
    readQuotaProfiles: () => profileAvailable ? [{ name: 'alpha', displayName: 'Alpha' }] : [],
    resolveQuotaKind: () => ({ adapter: {}, kind: 'demo' }),
    rpcTechnicalFailure: error => ({ ok: false, error: String(error) }),
    quotaQueryFailures: tracker,
  })
  const refresh = routes['quota-refresh'].handle

  assert.deepEqual(await refresh({ provider: 'alpha' }, '/dsh-service'), refreshResult)
  assert.equal(kicked, 1)
  tracker.settle('alpha', { ok: false })
  assert.deepEqual(tracker.snapshot(), [{ provider: 'alpha', failed: 1 }])

  forceResult = { ok: false, reason: 'cooldown', nextAllowedAt: 1 }
  assert.equal((await refresh({ provider: 'alpha' }, '/dsh-service')).error, 'refresh-cooldown')
  tracker.settle('alpha', { ok: false })
  assert.deepEqual(tracker.snapshot(), [{ provider: 'alpha', failed: 1 }], 'cooldown rejection does not count')
  assert.equal(kicked, 1)

  forceResult = { ok: false, reason: 'inflight', nextAllowedAt: null }
  assert.deepEqual(await refresh({ provider: 'alpha' }, '/dsh-service'), { ok: true })
  tracker.settle('alpha', { ok: false })
  assert.deepEqual(tracker.snapshot(), [{ provider: 'alpha', failed: 1 }], 'an already-inflight refresh is a no-op')
  assert.equal(kicked, 1)

  forceResult = { ok: true }
  paused = true
  assert.equal((await refresh({ provider: 'alpha' }, '/dsh-service')).error, 'quota-paused')
  tracker.settle('alpha', { ok: false })
  assert.deepEqual(tracker.snapshot(), [{ provider: 'alpha', failed: 1 }], 'a paused channel cannot initiate counting')
  assert.equal(kicked, 1)

  paused = false
  profileAvailable = false
  assert.equal((await refresh({ provider: 'alpha' }, '/dsh-service')).error, 'unknown-provider')
  tracker.settle('alpha', { ok: false })
  assert.deepEqual(tracker.snapshot(), [{ provider: 'alpha', failed: 1 }])
  assert.equal(kicked, 1)

  profileAvailable = true
  assert.deepEqual(await refresh({ provider: 'alpha' }, '/dsh-service'), refreshResult)
  assert.equal(kicked, 2)
  tracker.settle('alpha', { ok: true })
  assert.deepEqual(tracker.snapshot(), [])
})
