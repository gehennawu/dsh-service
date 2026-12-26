import assert from 'node:assert/strict'
import test from 'node:test'

import {
  INCOMPATIBLE_PLUGIN_REFRESH_MS,
  createIncompatiblePluginMonitor,
  summarizeIncompatiblePlugins,
} from '../overview-incompatible.js'
import { createStrictContext } from './strict-context.js'

const incompatible = (...names) => ({
  code: 'incompatible-version',
  incompatible: names.map((name) => ({ name, version: '1.0.0', runtimeVersion: '0.3.0-rc.5', requirements: { 'engines.dsh': '>=9.0.0' } })),
})
const pluginManagerContext = pluginManager => createStrictContext({ services: { pluginManager } })

function deferred() {
  const gate = Promise.withResolvers()
  return { promise: gate.promise, resolve: gate.resolve, reject: gate.reject }
}

test('summarize counts only enabled bundles with explicit incompatible-version errors', () => {
  const bundles = [
    { name: 'ok', enabled: true },
    { name: 'platform', enabled: true, error: { code: 'unsupported-platform' } },
    { name: 'missing', enabled: true, error: { code: 'not-bundle' } },
    { name: 'disabled-incompatible', enabled: false, error: incompatible('disabled-pkg') },
    { name: 'disabled-flag-missing', error: incompatible('unknown-state') },
    { name: 'enabled-incompatible', enabled: true, error: incompatible('pkg-a') },
    { name: 'enabled-incompatible-fallback', enabled: true, error: { code: 'incompatible-version' } },
    { name: 'enabled-incompatible-malformed-entries', enabled: true, error: { code: 'incompatible-version', incompatible: [null, {}, { name: '  ' }] } },
    { name: 'enabled-incompatible-duplicate', enabled: true, error: incompatible('pkg-a', 'pkg-b') },
    null,
    'bad',
    {},
  ]
  const summary = summarizeIncompatiblePlugins(bundles)
  assert.deepEqual(summary, {
    failed: 4,
    names: ['pkg-a', 'enabled-incompatible-fallback', 'enabled-incompatible-malformed-entries'],
  })
  assert.equal(Object.isFrozen(summary), true)
  assert.equal(Object.isFrozen(summary.names), true)
})

test('summarize caps displayed names, dedupes packages, and rejects non-list input', () => {
  const bundles = ['one', 'two', 'three', 'four', 'one'].map((name) => ({
    name: `bundle-${name}`, enabled: true, error: incompatible(name),
  }))
  assert.deepEqual(summarizeIncompatiblePlugins(bundles), { failed: 4, names: ['one', 'two', 'three'] })
  assert.deepEqual(summarizeIncompatiblePlugins([]), { failed: 0, names: [] })
  for (const input of [null, undefined, {}, 'bundles', 1]) {
    assert.equal(summarizeIncompatiblePlugins(input), null)
  }
  // Explicit error code without any usable package name is not reported.
  assert.deepEqual(summarizeIncompatiblePlugins([
    { enabled: true, error: { code: 'incompatible-version', incompatible: [{ name: 1 }] } },
    { enabled: true, name: 'x'.repeat(215), error: { code: 'incompatible-version', incompatible: [{ name: 'x'.repeat(215) }] } },
    { enabled: true, name: 'bad\u0000name', error: incompatible('bad\u0000name') },
    { enabled: true, error: incompatible('ok') },
  ]), { failed: 1, names: ['ok'] })
})

test('monitor caches listBundles reads, calls it without arguments, and refreshes after the TTL', async () => {
  let clock = 1000
  let calls = 0
  let receivedArgs
  let current = [{ name: 'old', enabled: true, error: incompatible('pkg-old') }]
  const manager = {
    get listBundles() {
      return async (...args) => {
        calls += 1
        receivedArgs = args
        return current
      }
    },
  }
  for (const forbidden of ['inspect', 'install', 'updateBundle', 'listVersions', 'listPlugins']) {
    Object.defineProperty(manager, forbidden, {
      get() { throw new Error(`forbidden manager read: ${forbidden}`) },
    })
  }
  const ctx = pluginManagerContext(manager)
  const monitor = createIncompatiblePluginMonitor({ ctx, refreshMs: 1000, now: () => clock })

  const first = await monitor.inspect()
  assert.deepEqual(first, { failed: 1, names: ['pkg-old'] })
  assert.deepEqual(receivedArgs, [])
  assert.equal(calls, 1)

  current = [{ name: 'new', enabled: true, error: incompatible('pkg-new') }]
  assert.strictEqual(await monitor.inspect(), first, 'cache returns the same frozen summary')
  assert.equal(calls, 1)

  clock += 999
  assert.strictEqual(await monitor.inspect(), first)
  assert.equal(calls, 1)

  clock += 1
  assert.deepEqual(await monitor.inspect(), { failed: 1, names: ['pkg-new'] })
  assert.equal(calls, 2)
  monitor.dispose()
})

test('monitor coalesces concurrent reads and invalidate prevents a stale read from publishing', async () => {
  let calls = 0
  let clock = 1000
  const gates = []
  const manager = {
    listBundles: () => {
      calls += 1
      const gate = deferred()
      gates.push(gate)
      return gate.promise
    },
  }
  const monitor = createIncompatiblePluginMonitor({
    ctx: pluginManagerContext(manager), refreshMs: 60_000, now: () => clock,
  })
  const first = monitor.inspect()
  assert.strictEqual(monitor.inspect(), first, 'concurrent inspect shares the same in-flight promise')
  await Promise.resolve()
  assert.equal(calls, 1)

  monitor.invalidate()
  const second = monitor.inspect()
  assert.notStrictEqual(second, first)
  await Promise.resolve()
  assert.equal(calls, 2)

  gates[0].resolve([{ name: 'old', enabled: true, error: incompatible('stale') }])
  assert.equal(await first, null, 'a result started before invalidation is ignored')
  gates[1].resolve([{ name: 'new', enabled: true, error: incompatible('fresh') }])
  assert.deepEqual(await second, { failed: 1, names: ['fresh'] })
  assert.deepEqual(await monitor.inspect(), { failed: 1, names: ['fresh'] })
  assert.equal(calls, 2)

  clock += 1
  monitor.invalidate()
  assert.equal(calls, 2, 'invalidate alone does not read')
  const third = monitor.inspect()
  await Promise.resolve()
  assert.equal(calls, 3)
  gates[2].resolve([])
  assert.deepEqual(await third, { failed: 0, names: [] })
  assert.deepEqual(await monitor.inspect(), { failed: 0, names: [] })
})

test('monitor degrades to null when service, method, or read is unavailable and caches the failure', async () => {
  const noService = createIncompatiblePluginMonitor({
    ctx: pluginManagerContext(undefined), refreshMs: 1000, now: () => 1000,
  })
  assert.equal(await noService.inspect(), null)

  const throwingGet = createIncompatiblePluginMonitor({
    ctx: createStrictContext({ services: { get pluginManager() { throw new Error('unavailable') } } }), refreshMs: 1000, now: () => 1000,
  })
  assert.equal(await throwingGet.inspect(), null)
  assert.equal(await createIncompatiblePluginMonitor({}).inspect(), null)

  const noMethod = createIncompatiblePluginMonitor({
    ctx: pluginManagerContext({}), refreshMs: 1000, now: () => 1000,
  })
  assert.equal(await noMethod.inspect(), null)

  let clock = 2000
  let calls = 0
  let mode = 'throw'
  const manager = {
    listBundles: async () => {
      calls += 1
      if (mode === 'throw') throw new Error('profile read failed')
      if (mode === 'malformed') return { not: 'an array' }
      return [{ name: 'good', enabled: true, error: incompatible('pkg-good') }]
    },
  }
  const monitor = createIncompatiblePluginMonitor({
    ctx: pluginManagerContext(manager), refreshMs: 1000, now: () => clock,
  })

  assert.equal(await monitor.inspect(), null)
  assert.equal(await monitor.inspect(), null, 'failure is cached for the refresh interval')
  assert.equal(calls, 1)

  mode = 'malformed'
  clock += 1000
  assert.equal(await monitor.inspect(), null)
  assert.equal(calls, 2)

  mode = 'ok'
  clock += 1000
  assert.deepEqual(await monitor.inspect(), { failed: 1, names: ['pkg-good'] })
  assert.equal(calls, 3)

  mode = 'throw'
  clock += 1000
  assert.equal(await monitor.inspect(), null, 'a later failure clears the previous success')
  assert.equal(calls, 4)

  // A synchronous throw from listBundles is also contained.
  const syncThrow = createIncompatiblePluginMonitor({
    ctx: pluginManagerContext({ listBundles: () => { throw new Error('sync') } }),
    refreshMs: 1000, now: () => 1000,
  })
  assert.equal(await syncThrow.inspect(), null)
})

test('dispose ignores late reads, stops further listing, and invalidate after dispose is harmless', async () => {
  let calls = 0
  const gate = deferred()
  const manager = {
    listBundles: () => {
      calls += 1
      return gate.promise
    },
  }
  const monitor = createIncompatiblePluginMonitor({
    ctx: pluginManagerContext(manager), refreshMs: 60_000, now: () => 1000,
  })
  const pending = monitor.inspect()
  await Promise.resolve()
  monitor.dispose()
  gate.resolve([{ name: 'late', enabled: true, error: incompatible('late-pkg') }])
  assert.equal(await pending, null)
  assert.equal(await monitor.inspect(), null)
  monitor.invalidate()
  assert.equal(await monitor.inspect(), null)
  assert.equal(calls, 1)

  // A supplied refresh interval invalid or negative falls back to the default.
  assert.ok(INCOMPATIBLE_PLUGIN_REFRESH_MS > 0)
  const fallback = createIncompatiblePluginMonitor({
    ctx: pluginManagerContext({ listBundles: async () => [] }), refreshMs: -1, now: () => 0,
  })
  assert.deepEqual(await fallback.inspect(), { failed: 0, names: [] })
  fallback.dispose()
})
