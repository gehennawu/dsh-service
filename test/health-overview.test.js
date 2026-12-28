import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply, diskHealthFromSpace } from '../index.js'
import { summarizePluginFailures } from '../plugin-health.js'
import { createStrictContext } from './strict-context.js'

const GIB = 1024 * 1024 * 1024

function failedEntry(id, name, disabled = false) {
  return {
    id,
    options: { name },
    disabled,
    fiber: { state: 3 },
  }
}

function createHealthHost({ services = {}, dshHome } = {}) {
  const handlers = []
  const disposers = []
  const serviceMap = new Map(Object.entries(services))
  if (!serviceMap.has('webServer')) {
    serviceMap.set('webServer', { register: () => () => {} })
  }
  if (!serviceMap.has('timer')) {
    serviceMap.set('timer', { timeout: () => () => {}, interval: () => () => {} })
  }
  for (const name of [
    'agentDefaultModel', 'agentPresets', 'agents', 'commands', 'connection', 'credentials', 'fs',
    'jobs', 'llm', 'loader', 'pluginManager', 'profileContext', 'sandboxPolicy', 'schedule',
    'sessionPersistence', 'sessionQuery', 'sessions', 'settings', 'subagents', 'subprocess',
    'terminals', 'workspaceRegistry', 'std:timer',
  ]) {
    if (!serviceMap.has(name)) serviceMap.set(name, undefined)
  }
  class FixtureConnection {
    requestRejection() { return undefined }
    get rpc() {
      return { handle: (...args) => this.register(this.owner, ...args) }
    }
    register(owner, channel, handler, options) {
      handlers.push({ channel, handler, options })
      owner.effect(() => owner.get('webServer').register({ kind: 'prefix', path: channel, handler }))
    }
  }
  const connection = new FixtureConnection()
  const previousHome = process.env.DSH_HOME
  if (dshHome !== undefined) process.env.DSH_HOME = dshHome
  const ctx = createStrictContext({ services: serviceMap, properties: {
    logger: { info() {}, warn() {}, error() {} },
    get settings() { return serviceMap.get('settings') },
    get subagents() { return serviceMap.get('subagents') },
    get connection() {
      connection.owner = this
      return serviceMap.get('connection') ?? connection
    },
    inject(required, callback) {
      const names = Array.isArray(required) ? required : [required]
      const scope = Object.create(ctx)
      scope.effect = (setup) => {
        const dispose = setup()
        if (typeof dispose === 'function') disposers.push(dispose)
        return dispose
      }
      if (names.every((service) => serviceMap.get(service) !== undefined)) {
        const dispose = callback(scope)
        if (typeof dispose === 'function') disposers.push(dispose)
      }
      return () => {}
    },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return typeof dispose === 'function' ? dispose : () => {}
    },
    emit() {},
    on() { return () => {} },
  } })
  try {
    apply(ctx, undefined)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
  assert.equal(handlers.length, 1, 'health RPC mounted exactly once')
  return {
    handler: (endpoint, payload) => handlers[0].handler(endpoint, payload),
    dispose: () => disposers.splice(0).reverse().forEach((fn) => fn()),
  }
}

test('diskHealthFromSpace flags low space only when below 10% and under 5 GiB', () => {
  assert.deepEqual(diskHealthFromSpace(100 * GIB, 4 * GIB), {
    availableBytes: 4 * GIB,
    totalBytes: 100 * GIB,
    low: true,
  })
  assert.equal(diskHealthFromSpace(100 * GIB, 10 * GIB).low, false, '10% exactly is not below 10%')
  assert.equal(diskHealthFromSpace(100 * GIB, 5 * GIB).low, false, '5 GiB exactly is not under 5 GiB')
  assert.equal(diskHealthFromSpace(200 * GIB, 6 * GIB).low, false, 'above 5 GiB stays quiet even under 10%')
  assert.equal(diskHealthFromSpace(40 * GIB, 5 * GIB).low, false, '5 GiB boundary')
  assert.equal(diskHealthFromSpace(40 * GIB, 4 * GIB).low, false, '10% boundary')
  assert.equal(diskHealthFromSpace(30 * GIB, 2 * GIB).low, true)
  assert.equal(diskHealthFromSpace(30 * GIB, 3 * GIB).low, false, '3 GiB is exactly 10% of 30 GiB')
  assert.equal(diskHealthFromSpace(0, 0), null)
  assert.equal(diskHealthFromSpace(100, -1), null)
  assert.equal(diskHealthFromSpace(100, 101), null)
  assert.equal(diskHealthFromSpace(Number.NaN, 1), null)
  assert.equal(diskHealthFromSpace(Infinity, 1), null)
})

test('summarizePluginFailures skips disabled, groups, and healthy phases; dedupes and caps names', () => {
  const entries = [
    { id: 'group', options: { name: 'group', group: true }, fiber: { state: 3 } },
    failedEntry('off:builtin', '@scope/off', true),
    { id: 'off:grouped', options: { name: '@scope/off-child' }, disabled: true, fiber: { state: 3 } },
    { id: 'active', options: { name: '@scope/ok' }, fiber: { state: 2 } },
    { id: 'pending', options: { name: '@scope/pending' }, fiber: { state: 0 } },
    failedEntry('broken-a', '@scope/broken-a'),
    failedEntry('broken-a-duplicate', '@scope/broken-a'),
    failedEntry('broken-b', '@scope/broken-b'),
    failedEntry('broken-c', '@scope/broken-c'),
    failedEntry('broken-d', '@scope/broken-d'),
    failedEntry('broken-no-name', ''),
  ]
  const ctx = createStrictContext({ services: { loader: { entries: () => entries } } })
  assert.deepEqual(summarizePluginFailures(ctx), {
    failed: 5,
    names: ['@scope/broken-a', '@scope/broken-b', '@scope/broken-c'],
  })
  const fallback = createStrictContext({ services: { loader: { entries: () => [{ id: 'entry-id', options: {}, fiber: { state: 3 } }] } } })
  assert.deepEqual(summarizePluginFailures(fallback), { failed: 1, names: ['entry-id'] })
  assert.equal(summarizePluginFailures(createStrictContext({ services: { loader: undefined } })), null)
  assert.equal(summarizePluginFailures(createStrictContext({ services: { loader: { entries: () => { throw new Error('boom') } } } })), null)
  assert.equal(summarizePluginFailures(createStrictContext({ services: { loader: { entries: () => null } } })), null)
  assert.equal(summarizePluginFailures(createStrictContext({ services: { get loader() { throw new Error('unavailable') } } })), null)
})

test('overview backup directory check is read-only and recovers when a blocking file is replaced', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-backup-directory-'))
  const host = createHealthHost({ dshHome: home })
  t.after(async () => { host.dispose(); await rm(home, { recursive: true, force: true }) })
  const directory = join(home, 'backups')
  const issue = async () => (await host.handler('health', {})).value.backupDirectoryIssue
  assert.equal(await issue(), null)
  assert.equal((await readdir(home)).includes('backups'), false)
  await writeFile(directory, 'not a directory')
  assert.equal(await issue(), 'invalid')
  await rename(directory, join(home, 'old-file'))
  await mkdir(directory)
  assert.equal(await issue(), null)
  assert.deepEqual(await readdir(directory), [])
})

test('health RPC carries lightweight disk and failed-plugin summaries', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-service-health-summary-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const host = createHealthHost({
    dshHome: home,
    services: {
      loader: {
        entries: () => [
          { id: 'ok', options: { name: 'healthy' }, fiber: { state: 2 } },
          failedEntry('a', 'broken-a'),
          failedEntry('a-dup', 'broken-a'),
          failedEntry('off', 'disabled-plugin', true),
        ],
      },
    },
  })
  t.after(() => host.dispose())
  const result = await host.handler('health', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.pluginFailures, { failed: 1, names: ['broken-a'] })
  assert.equal(typeof result.value.disk.totalBytes, 'number')
  assert.equal(typeof result.value.disk.availableBytes, 'number')
  assert.ok(result.value.disk.totalBytes > 0)
  assert.ok(result.value.disk.availableBytes >= 0)
  assert.ok(result.value.disk.availableBytes <= result.value.disk.totalBytes)
  assert.equal(typeof result.value.disk.low, 'boolean')
  assert.equal(Object.hasOwn(result.value, 'pluginIssues'), false, 'health stays a summary, not the full diagnostics payload')
})

test('health RPC degrades disk and plugin summaries to null without failing', async () => {
  const host = createHealthHost({ dshHome: join(tmpdir(), 'dsh-service-missing-health-home-does-not-exist') })
  try {
    const result = await host.handler('health', {})
    assert.equal(result.ok, true)
    assert.deepEqual(result.value.pluginFailures, null)
    assert.equal(result.value.disk, null)
  } finally {
    host.dispose()
  }
})
