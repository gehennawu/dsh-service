import assert from 'node:assert/strict'
import test from 'node:test'

import { createSingleFlightCache } from '../overview-cache.js'

test('shared overview cache coalesces reads, caches values and failures, and honors its interval', async () => {
  let clock = 1000
  let reads = 0
  let fail = false
  const picks = []
  let gate
  const cache = createSingleFlightCache({
    read: async () => {
      reads += 1
      if (gate !== undefined) await gate.promise
      if (fail) throw new Error('read failed')
      return { value: reads }
    },
    summarize: (value) => Object.freeze({ n: value.value }),
    refreshMs: 100,
    now: () => clock,
  })

  gate = Promise.withResolvers()
  const first = cache.read()
  assert.strictEqual(cache.read(), first)
  gate.resolve()
  const value = await first
  assert.deepEqual(value, { n: 1 })
  picks.push(value)
  assert.equal(await cache.read(), value)
  assert.equal(reads, 1)

  clock += 99
  assert.equal(await cache.read(), value)
  assert.equal(reads, 1)

  fail = true
  clock += 1
  assert.equal(await cache.read(), null)
  assert.equal(reads, 2)
  assert.equal(await cache.read(), null, 'a failed read stays cached for the interval')
  assert.equal(reads, 2)

  fail = false
  clock += 100
  gate = undefined
  assert.deepEqual(await cache.read(), { n: 3 })
  assert.equal(reads, 3)

  clock -= 100
  assert.deepEqual(await cache.read(), { n: 4 }, 'clock rollback makes the cache due')
  assert.equal(reads, 4)
})

test('shared overview cache detaches stale reads on invalidation and ignores late reads after disposal', async () => {
  const gates = [Promise.withResolvers(), Promise.withResolvers(), Promise.withResolvers()]
  let reads = 0
  const cache = createSingleFlightCache({
    read: async () => {
      const gate = gates[reads]
      reads += 1
      return gate ? gate.promise : 'fresh'
    },
    summarize: (value) => `summary:${value}`,
    refreshMs: 60_000,
    now: () => 0,
  })

  const stale = cache.read()
  await Promise.resolve()
  assert.equal(reads, 1)
  cache.invalidate()
  const fresh = cache.read()
  assert.notStrictEqual(fresh, stale)
  await Promise.resolve()
  assert.equal(reads, 2)
  gates[1].resolve('fresh')
  assert.equal(await fresh, 'summary:fresh')
  gates[0].resolve('stale')
  assert.equal(await stale, null)
  assert.equal(await cache.read(), 'summary:fresh')

  cache.invalidate()
  const late = cache.read()
  await Promise.resolve()
  assert.equal(reads, 3)
  cache.dispose()
  gates[2].resolve('late')
  assert.equal(await late, null)
  assert.equal(await cache.read(), null)
  assert.equal(reads, 3, 'disposed cache does not start another read')
  cache.invalidate()
  assert.equal(await cache.read(), null)
  assert.equal(reads, 3)
})

test('shared overview cache propagates summary errors and accepts zero-length refresh intervals', async () => {
  let reads = 0
  const cache = createSingleFlightCache({
    read: () => ++reads,
    summarize: (value) => {
      if (value === 2) throw new Error('bad summary')
      return value
    },
    refreshMs: 0,
  })
  assert.equal(await cache.read(), 1)
  await assert.rejects(cache.read(), /bad summary/)
  assert.equal(await cache.read(), 3)
  assert.throws(() => createSingleFlightCache({
    read: () => 1, summarize: (value) => value, refreshMs: Number.NaN,
  }), TypeError)
  assert.throws(() => createSingleFlightCache({ summarize: (value) => value, refreshMs: 0 }), TypeError)
  assert.throws(() => createSingleFlightCache({ read: () => 1, refreshMs: 0 }), TypeError)
})
