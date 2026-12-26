import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SKILL_FAILURE_REFRESH_MS,
  createSkillFailureMonitor,
  summarizeSkillFailures,
} from '../overview-skills.js'

const invocation = (modelInvocable, userInvocable) => ({ modelInvocable, userInvocable })

test('skill failure summary ignores valid, disabled, shadowed and duplicate entries', () => {
  const entries = [
    { id: 'valid', name: 'healthy', invocation: invocation(false, false) },
    { id: 'shadowed', name: 'healthy', invalid: 'legacy-invocation-key:modelInvocable' },
    { id: 'broken-frontmatter', path: '/private/secret/SKILL.md', invalid: 'missing-frontmatter' },
    { id: 'disabled-model', name: 'model-off', invalid: 'missing-description', invocation: invocation(false, true) },
    { id: 'disabled-user', name: 'user-off', invalid: 'invalid-name', invocation: invocation(true, false) },
    { id: 'disabled-both', name: 'both-off', invalid: 'missing-description', invocation: invocation(false, false) },
    { id: 'dup', name: 'broken-one', invalid: 'missing-description' },
    { id: 'dup', name: 'broken-one', invalid: 'missing-description' },
    { id: 'legacy', name: 'legacy-broken', invalid: 'legacy-invocation-key:modelInvocable' },
  ]

  assert.deepEqual(summarizeSkillFailures(entries), {
    failed: 5,
    names: ['model-off', 'user-off', 'broken-one'],
  })
})

test('skill failure summary bounds names and never exposes invalid names or paths', () => {
  const entries = [
    { id: 'one', name: 'first', invalid: 'missing-description' },
    { id: 'two', name: 'second', invalid: 'too-large' },
    { id: 'three', name: 'third', invalid: 'read-error:EACCES' },
    { id: 'four', name: 'fourth', invalid: 'missing-description' },
    { id: 'bad-name', name: '/secret/path', path: '/secret/path/SKILL.md', invalid: 'missing-name' },
    { id: 'no-name', invalid: 'missing-frontmatter' },
    { id: 'empty-directory', path: '/skills/empty', invalid: 'missing-frontmatter' },
    { id: 'vanished', path: '/skills/vanished/SKILL.md', invalid: 'read-error:ENOENT' },
    { id: 'vanished-after-open', path: '/skills/race/SKILL.md', invalid: 'read-error:ENOENT: no such file' },
  ]

  const result = summarizeSkillFailures(entries)
  assert.equal(result.failed, 6)
  assert.deepEqual(result.names, ['first', 'second', 'third'])
  assert.equal(JSON.stringify(result).includes('secret'), false)
  assert.equal(Object.isFrozen(result), true)
  assert.equal(Object.isFrozen(result.names), true)
})

test('skill failure summary treats non-entries as unavailable and only counts explicit invalidity', () => {
  assert.equal(summarizeSkillFailures(null), null)
  assert.equal(summarizeSkillFailures([null, 42, {}, { id: 'ok', name: 'ready' }, { id: 'empty', invalid: '' }]).failed, 0)
  assert.deepEqual(summarizeSkillFailures([]), { failed: 0, names: [] })
})

test('skill failure monitor coalesces scans and refreshes only after its interval', async () => {
  let now = 1000
  let scans = 0
  let gate = Promise.withResolvers()
  const monitor = createSkillFailureMonitor({
    now: () => now,
    scan: async () => {
      scans += 1
      await gate.promise
      return { entries: [{ id: 'bad', invalid: 'missing-frontmatter' }] }
    },
  })

  const first = monitor.refresh()
  const concurrent = monitor.refresh()
  assert.equal(first, concurrent)
  gate.resolve()
  const result = await first
  assert.equal(scans, 1)
  assert.deepEqual(result, { failed: 1, names: [] })
  assert.equal(await monitor.refresh(), result)
  assert.equal(scans, 1)

  now += SKILL_FAILURE_REFRESH_MS - 1
  assert.equal(await monitor.refresh(), result)
  assert.equal(scans, 1)
  now += 1
  gate = Promise.withResolvers()
  gate.resolve()
  const refreshed = await monitor.refresh()
  assert.notEqual(refreshed, result)
  assert.equal(scans, 2)
  monitor.dispose()
  assert.equal(await monitor.refresh(), null)
  assert.equal(scans, 2)
})

test('skill failure monitor hides failed scans, throttles retries and ignores late results', async () => {
  let now = 0
  let scans = 0
  let mode = 'ok'
  let gate = Promise.withResolvers()
  const monitor = createSkillFailureMonitor({
    now: () => now,
    maxAgeMs: 1000,
    scan: async () => {
      scans += 1
      if (mode === 'throw') throw new Error('scanner unavailable')
      if (mode === 'null') return null
      await gate.promise
      return { entries: [{ id: 'bad', invalid: 'missing-frontmatter' }] }
    },
  })

  const first = monitor.refresh()
  gate.resolve()
  assert.equal((await first).failed, 1)
  now = 1000
  mode = 'throw'
  assert.equal(await monitor.refresh(), null)
  assert.equal(scans, 2)
  // A failed attempt has the same cooldown: health polling cannot hammer the scanner.
  assert.equal(await monitor.refresh(), null)
  assert.equal(scans, 2)
  now = 2000
  mode = 'null'
  assert.equal(await monitor.refresh(), null)
  assert.equal(scans, 3)
  now = 3000
  mode = 'ok'
  gate = Promise.withResolvers()
  const late = monitor.refresh()
  await Promise.resolve()
  assert.equal(scans, 4)
  monitor.dispose()
  gate.resolve()
  assert.equal(await late, null)
})

test('skill failure monitor treats clock rollback as due and validates scan', async () => {
  let now = 5000
  let scans = 0
  const monitor = createSkillFailureMonitor({
    now: () => now,
    maxAgeMs: 0,
    scan: async () => {
      scans += 1
      return { entries: [] }
    },
  })
  await monitor.refresh()
  await monitor.refresh()
  assert.equal(scans, 2)
  now = 4000
  await monitor.refresh()
  assert.equal(scans, 3)
  assert.throws(() => createSkillFailureMonitor(), TypeError)
})

test('skill failure monitor invalidation forces a fresh scan and rejects an older in-flight result', async () => {
  let scans = 0
  const gates = [Promise.withResolvers(), Promise.withResolvers()]
  const monitor = createSkillFailureMonitor({
    now: () => 0,
    maxAgeMs: 60_000,
    scan: async () => {
      const gate = gates[scans]
      scans += 1
      if (gate !== undefined) await gate.promise
      return { entries: [{ id: `bad-${scans}`, invalid: 'missing-frontmatter' }] }
    },
  })

  const oldScan = monitor.refresh()
  monitor.invalidate()
  const freshScan = monitor.refresh()
  assert.notEqual(oldScan, freshScan)
  await Promise.resolve()
  assert.equal(scans, 2)
  gates[1].resolve()
  assert.deepEqual(await freshScan, { failed: 1, names: [] })
  gates[0].resolve()
  assert.equal(await oldScan, null)
  assert.equal(await monitor.refresh(), await freshScan)
  monitor.invalidate()
  const refreshed = monitor.refresh()
  await Promise.resolve()
  assert.equal(scans, 3)
  assert.deepEqual(await refreshed, { failed: 1, names: [] })
})
