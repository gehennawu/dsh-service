import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import plugin from '../index.js'

function createHost({ dshHome, featureConfig, services = new Map() }) {
  const handlers = []
  const disposers = []
  const registered = new Map([
    ['workspaceRegistry', { list: () => [] }],
    ['agentDefaultModel', { currentSelection: () => ({ provider: 'prov', model: 'm1' }) }],
    ['llm', { listProviders: () => [{ id: 'prov', name: 'Provider' }], listModels: async () => [{ id: 'm1', name: 'Model One' }], stream() { throw new Error('not used') } }],
    ['webServer', { register: (route) => { handlers.push({ web: route }); return () => {} } }],
    ...services,
  ])
  class FixtureConnection {
    requestRejection() { return undefined }
    get rpc() {
      return { handle: (...args) => this.register(this.owner, ...args) }
    }
    register(owner, channel, handler, options) {
      handlers.push({ channel, handler, options })
      owner.effect(() => owner.get('webServer').register({ kind: 'prefix', path: channel, handler }))
      return () => {}
    }
  }
  const fixtureConnection = new FixtureConnection()
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get settings() { return undefined },
    get subagents() { return undefined },
    get connection() {
      fixtureConnection.owner = ctx
      return fixtureConnection
    },
    get(service) { return registered.get(service) },
    inject(required, callback) {
      const names = Array.isArray(required) ? required : [required]
      if (!names.every((service) => registered.has(service))) return () => {}
      const scope = Object.create(ctx)
      const effects = []
      scope.effect = (setup) => {
        const dispose = setup()
        if (typeof dispose === 'function') effects.push(dispose)
        return dispose
      }
      const dispose = callback(scope)
      if (typeof dispose === 'function') effects.push(dispose)
      const stop = () => { for (const effect of effects.splice(0).reverse()) effect() }
      disposers.push(stop)
      return stop
    },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return typeof dispose === 'function' ? dispose : () => {}
    },
    on() { return () => {} },
    emit() {},
  }
  ctx.connection
  plugin.apply(ctx, featureConfig)
  const rpc = handlers.find((entry) => entry.channel === '/dsh-service')
  assert.notEqual(rpc, undefined)
  return {
    options: rpc.options,
    handler: (endpoint, payload) => rpc.handler(endpoint, payload),
    dispose: () => { for (const dispose of disposers.splice(0).reverse()) dispose() },
  }
}

async function setup(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-service-backup-estimate-'))
  const dshHome = join(root, 'home')
  await mkdir(dshHome, { recursive: true })
  t.after(() => rm(root, { recursive: true, force: true }))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dshHome
  t.after(() => { if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous })
  if (options.prepare) await options.prepare({ root, dshHome })
  const services = await options.services?.({ root, dshHome })
  const host = createHost({ dshHome, featureConfig: options.featureConfig, services })
  t.after(() => host.dispose())
  return { root, dshHome, host }
}

async function treeSnapshot(path) {
  const entries = []
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const child = join(dir, entry.name)
      const info = await lstat(child)
      entries.push([child, info.size, info.mtimeMs, info.mode])
      if (info.isDirectory()) await walk(child)
    }
  }
  await walk(path)
  return entries
}

test('backup-estimate uses native RPC defaults and obeys the backupMaintenance feature gate', async (t) => {
  const { host } = await setup(t)
  assert.equal(host.options, undefined)
  const value = await host.handler('backup-estimate', {})
  assert.equal(value.ok, true)
  assert.equal(value.value.sections.sessions.files, 0)
  host.dispose()

  const disabled = await setup(t, { featureConfig: { backupMaintenance: false } })
  const denied = await disabled.host.handler('backup-estimate', {})
  assert.equal(denied.ok, false)
  assert.equal(denied.error.message, 'feature-disabled')
  assert.equal(disabled.dshHome.endsWith('/home'), true)
})

test('backup-estimate matches backup scope without writing or leaking paths', async (t) => {
  const { dshHome, host } = await setup(t, {
    prepare: async ({ dshHome }) => {
      await mkdir(join(dshHome, 'sessions', 'workspace'), { recursive: true })
      await writeFile(join(dshHome, 'sessions', 'workspace', 'session-a.jsonl'), '1234567890')
      await writeFile(join(dshHome, 'sessions', 'workspace', 'session-b.jsonl.zstd'), 'x'.repeat(20))
      await writeFile(join(dshHome, 'sessions', 'workspace', 'attachment.bin'), 'abcde')
      await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
      await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":1}\n')
      await writeFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), 'a: 1\n')
      await mkdir(join(dshHome, 'profiles', 'empty'), { recursive: true })
      await mkdir(join(dshHome, 'profiles', 'patch-only'), { recursive: true })
      await writeFile(join(dshHome, 'profiles', 'patch-only', 'cordis.patch.yml'), 'ignored: true\n')
      await mkdir(join(dshHome, 'profiles', 'bad name'), { recursive: true })
      await writeFile(join(dshHome, 'profiles', 'bad name', 'package.json'), '{"ignored":true}\n')
      await writeFile(join(dshHome, 'settings.yaml'), 'theme: 1\n')
      await writeFile(join(dshHome, 'AGENTS.md'), 'abc')
    },
  })
  const before = await treeSnapshot(dshHome)
  const result = await host.handler('backup-estimate', {})
  const after = await treeSnapshot(dshHome)
  assert.equal(result.ok, true)
  const value = result.value
  assert.equal(value.available, true)
  assert.equal(value.complete, true)
  assert.deepEqual(value.issues, [])
  assert.deepEqual(value.sections.sessions, { count: 2, files: 3, directories: 1, bytes: 35, complete: true, mode: 'filesystem' })
  assert.deepEqual(value.sections.config, { files: 2, missing: 2, bytes: 12, complete: true })
  const badNameBytes = Buffer.byteLength('{"ignored":true}\n')
  assert.deepEqual(value.sections.profiles, { profiles: 2, files: 3, bytes: 16 + badNameBytes, complete: true })
  assert.ok(value.sections.meta.bytes > 0)
  assert.equal(value.totalBytes, 35 + 12 + 16 + badNameBytes + value.sections.meta.bytes)
  assert.equal(value.temporary.stagingBytes, value.totalBytes)
  assert.ok(value.temporary.archiveBytes > value.totalBytes)
  assert.equal(value.temporary.requiredBytes, value.temporary.stagingBytes + value.temporary.archiveBytes)
  assert.equal(value.temporary.archiveBytes, value.totalBytes + 64 * 1024 + 9 * 2048, 'tiny-file tar headers and block padding are reserved')
  assert.equal(typeof value.temporary.availableBytes, 'number')
  assert.ok(value.temporary.availableBytes > 0)
  assert.equal(value.temporary.sufficient, value.temporary.availableBytes >= value.temporary.requiredBytes)
  assert.equal(value.temporary.approximate, true)
  assert.equal(value.limits.maxArchiveBytes, 512 * 1024 * 1024)
  assert.equal(typeof value.checkedAt, 'number')
  assert.equal(JSON.stringify(value).includes(dshHome), false, 'response must not contain filesystem paths')
  assert.equal(existsSync(join(dshHome, 'backups')), false, 'estimate must not create the backup directory')
  assert.deepEqual(after, before, 'estimate must not modify source files')
})

test('backup-estimate skips symlinks and reports an incomplete estimate without following targets', async (t) => {
  const { root, dshHome, host } = await setup(t, {
    prepare: async ({ root, dshHome }) => {
      const secret = join(root, 'secret')
      await mkdir(secret, { recursive: true })
      await writeFile(join(secret, 'secret.bin'), 's'.repeat(99))
      await mkdir(join(dshHome, 'sessions', 'workspace'), { recursive: true })
      await writeFile(join(dshHome, 'sessions', 'workspace', 'session-a.jsonl'), '12345')
      await symlink(secret, join(dshHome, 'sessions', 'workspace', 'linked-dir'))
      await symlink(join(secret, 'secret.bin'), join(dshHome, 'sessions', 'workspace', 'linked-file'))
      await mkdir(join(dshHome, 'profiles', 'bad'), { recursive: true })
      await symlink(join(secret, 'secret.bin'), join(dshHome, 'profiles', 'bad', 'package.json'))
      await symlink(join(secret, 'secret.bin'), join(dshHome, 'settings.yaml'))
    },
  })
  const result = await host.handler('backup-estimate', {})
  assert.equal(result.ok, true)
  const value = result.value
  assert.equal(value.available, true)
  assert.equal(value.complete, false)
  assert.equal(value.sections.sessions.complete, false)
  assert.equal(value.sections.sessions.bytes, 5, 'symlink targets must not be counted')
  assert.equal(value.sections.sessions.files, 1)
  assert.equal(value.sections.profiles.complete, false)
  assert.equal(value.sections.profiles.profiles, 0)
  assert.equal(value.sections.config.complete, false)
  assert.equal(value.sections.config.files, 0)
  assert.deepEqual(value.issues.find((issue) => issue.scope === 'sessions'), { code: 'backup-source-unsafe', scope: 'sessions', count: 2 })
  assert.deepEqual(value.issues.find((issue) => issue.scope === 'profiles'), { code: 'backup-source-unsafe', scope: 'profiles', count: 1 })
  assert.deepEqual(value.issues.find((issue) => issue.scope === 'config'), { code: 'backup-source-unsafe', scope: 'config', count: 1 })
  assert.equal(JSON.stringify(value).includes(root), false)
  assert.notEqual(value.temporary.sufficient, true, 'incomplete estimates cannot claim enough space')
})

test('backup-estimate marks unavailable filesystem and counts persistence seam entries only', async (t) => {
  const { root, host } = await setup(t, {
    prepare: async ({ root, dshHome }) => {
      await mkdir(join(dshHome, 'sessions', 'real'), { recursive: true })
      await writeFile(join(dshHome, 'sessions', 'real', 'listed.jsonl'), '123456789012')
      await writeFile(join(dshHome, 'sessions', 'real', 'unlisted.bin'), 'u'.repeat(80))
      const outside = join(root, 'outside')
      await mkdir(outside)
      await writeFile(join(outside, 'inside.jsonl'), 'x'.repeat(50))
      await symlink(outside, join(dshHome, 'sessions', 'linked'))
    },
    services: async ({ dshHome }) => new Map([
      ['sessionPersistence', {
        supportsRawArtifacts: true,
        async listSnapshots() {
          return [
            { header: { id: 'a' }, revision: 'r1' },
            { header: { id: 'b' }, revision: 'r2' },
            { header: { id: 'outside' }, revision: 'r3' },
          ]
        },
        locate(header) {
          if (header.id === 'a') return { kind: 'jsonl', path: join(dshHome, 'sessions', 'real', 'listed.jsonl') }
          if (header.id === 'b') return { kind: 'jsonl', path: join(dshHome, 'sessions', 'linked', 'inside.jsonl') }
          return { kind: 'jsonl', path: join(dshHome, '..', 'outside', 'inside.jsonl') }
        },
        readRaw() { throw new Error('estimate must not read session content') },
      }],
    ]),
  })
  const result = await host.handler('backup-estimate', {})
  assert.equal(result.ok, true)
  const value = result.value
  assert.equal(value.available, true)
  assert.equal(value.sections.sessions.mode, 'persistence')
  assert.equal(value.sections.sessions.count, 1)
  assert.equal(value.sections.sessions.files, 1)
  assert.equal(value.sections.sessions.bytes, 12)
  assert.equal(value.sections.sessions.complete, false)
  assert.deepEqual(value.issues.find((issue) => issue.scope === 'sessions'), { code: 'backup-source-unsafe', scope: 'sessions', count: 1 })
  assert.equal(JSON.stringify(value).includes(root), false)
})

test('backup-estimate marks a symlinked backup directory unavailable', async (t) => {
  const { host } = await setup(t, {
    prepare: async ({ dshHome }) => {
      await mkdir(dshHome, { recursive: true })
      await mkdir(join(dshHome, 'real-backups'))
      await symlink(join(dshHome, 'real-backups'), join(dshHome, 'backups'))
    },
  })
  const unavailable = await host.handler('backup-estimate', {})
  assert.equal(unavailable.ok, true)
  assert.equal(unavailable.value.available, false)
  assert.equal(unavailable.value.complete, false)
  assert.equal(unavailable.value.temporary.availableBytes, null)
  assert.equal(unavailable.value.temporary.sufficient, null)
  assert.deepEqual(unavailable.value.issues, [{ code: 'backup-directory-unavailable', scope: 'backup-filesystem', count: 1 }])
})

test('backup-estimate does not traverse a symlinked sessions root', async (t) => {
  const { root, host } = await setup(t, {
    prepare: async ({ root, dshHome }) => {
      const outside = join(root, 'outside-sessions')
      await mkdir(outside, { recursive: true })
      await writeFile(join(outside, 'session.jsonl'), 'x'.repeat(64))
      await symlink(outside, join(dshHome, 'sessions'))
    },
  })
  const result = await host.handler('backup-estimate', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.complete, false)
  assert.equal(result.value.sections.sessions.complete, false)
  assert.equal(result.value.sections.sessions.files, 0)
  assert.equal(result.value.sections.sessions.bytes, 0)
  assert.deepEqual(result.value.issues.find((issue) => issue.scope === 'sessions'), { code: 'backup-source-unsafe', scope: 'sessions', count: 1 })
})

test('backup-estimate handles a fresh home and permission errors', async (t) => {
  const { dshHome, host } = await setup(t)
  const fresh = await host.handler('backup-estimate', {})
  assert.equal(fresh.ok, true)
  assert.equal(fresh.value.available, true)
  assert.equal(fresh.value.complete, true)
  assert.equal(fresh.value.sections.sessions.count, 0)
  assert.equal(fresh.value.sections.config.missing, 4)
  assert.equal(fresh.value.sections.profiles.profiles, 0)
  assert.equal(fresh.value.totalBytes, fresh.value.sections.meta.bytes)

  const unreadable = await setup(t, {
    prepare: async ({ dshHome }) => {
      await mkdir(join(dshHome, 'sessions'), { recursive: true })
      await writeFile(join(dshHome, 'sessions', 'session.jsonl'), '123')
      await chmod(join(dshHome, 'sessions'), 0o000)
    },
  })
  let result
  try {
    result = await unreadable.host.handler('backup-estimate', {})
  } finally {
    await chmod(join(unreadable.dshHome, 'sessions'), 0o700).catch(() => {})
  }
  assert.equal(result.ok, true)
  if (process.getuid?.() !== 0) {
    assert.equal(result.value.complete, false)
    assert.ok(result.value.issues.some((issue) => issue.scope === 'sessions' && issue.code === 'permission-denied'))
  }
})

test('backup-estimate counts nested session payload files and bytes', async (t) => {
  const { dshHome, host } = await setup(t, {
    prepare: async ({ dshHome }) => {
      await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
      await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{}')
      await mkdir(join(dshHome, 'sessions'), { recursive: true })
      await mkdir(join(dshHome, 'sessions', 'nested'))
      await writeFile(join(dshHome, 'sessions', 'session.jsonl'), '123')
      await writeFile(join(dshHome, 'sessions', 'nested', 'session-2.jsonl'), '12345')
    },
  })
  const result = await host.handler('backup-estimate', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.sections.sessions.count, 2)
  assert.equal(result.value.sections.sessions.directories, 1)
  assert.equal(result.value.sections.sessions.bytes, 8)
  assert.equal(result.value.sections.sessions.complete, true)
  const before = await readFile(join(dshHome, 'sessions', 'session.jsonl'), 'utf8')
  assert.equal(before, '123')
})
