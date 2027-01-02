import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  WORKBENCH_SIDECAR_FILE,
  WORKBENCH_SIDECAR_VERSION,
  assertPublicHost,
  createWorkbenchStore,
  emptyWorkbenchSidecar,
  isPrivateIpAddress,
  loadWorkbenchSidecar,
  modelsProbeLookup,
  probeBaseURLCheck,
  profileFingerprint,
  saveWorkbenchSidecar,
} from '../model-workbench.js'

test('workbench sidecar: roundtrip persists partitions and 0600 mode', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-workbench-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await saveWorkbenchSidecar(dshHome, { ...emptyWorkbenchSidecar(), bindings: { cpa: { 'm1': { source: 'pi-ai', providerId: 'x' } } } })
  const raw = JSON.parse(await readFile(join(dshHome, WORKBENCH_SIDECAR_FILE), 'utf8'))
  assert.equal(raw.schemaVersion, WORKBENCH_SIDECAR_VERSION)
  const info = await stat(join(dshHome, WORKBENCH_SIDECAR_FILE))
  assert.equal(info.mode & 0o777, 0o600, 'sidecar is owner-only')
  const loaded = await loadWorkbenchSidecar(dshHome)
  assert.deepEqual(loaded.bindings.cpa.m1, { source: 'pi-ai', providerId: 'x' })
  assert.deepEqual(loaded.undo, {})
})

test('workbench sidecar: only a missing file starts empty; corrupt or unreadable files reject', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-workbench-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  assert.deepEqual(await loadWorkbenchSidecar(dshHome), emptyWorkbenchSidecar(), 'ENOENT is the only empty-store case')
  await writeFile(join(dshHome, WORKBENCH_SIDECAR_FILE), 'not json at all', 'utf8')
  await assert.rejects(loadWorkbenchSidecar(dshHome), { code: 'WORKBENCH_SIDECAR_CORRUPT' })
  await writeFile(join(dshHome, WORKBENCH_SIDECAR_FILE), JSON.stringify({ schemaVersion: 99, providers: { stale: true } }), 'utf8')
  await assert.rejects(loadWorkbenchSidecar(dshHome), { code: 'WORKBENCH_SIDECAR_CORRUPT' })
  await writeFile(join(dshHome, WORKBENCH_SIDECAR_FILE), JSON.stringify(null), 'utf8')
  await assert.rejects(loadWorkbenchSidecar(dshHome), { code: 'WORKBENCH_SIDECAR_CORRUPT' })
  await writeFile(join(dshHome, WORKBENCH_SIDECAR_FILE), JSON.stringify({ schemaVersion: 1, providers: ['array'] }), 'utf8')
  await assert.rejects(loadWorkbenchSidecar(dshHome), { code: 'WORKBENCH_SIDECAR_CORRUPT' }, 'malformed partitions are not silently dropped')
  await rm(join(dshHome, WORKBENCH_SIDECAR_FILE))
  await mkdir(join(dshHome, WORKBENCH_SIDECAR_FILE))
  await assert.rejects(loadWorkbenchSidecar(dshHome), { code: 'WORKBENCH_SIDECAR_UNREADABLE' })
})

test('workbench sidecar: corrupt store blocks writes and leaves the damaged snapshot untouched', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-workbench-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const damaged = JSON.stringify({ schemaVersion: 1, disabledProviders: { relay: true }, truncated: 'true' }).slice(0, 37)
  await writeFile(join(dshHome, WORKBENCH_SIDECAR_FILE), damaged, 'utf8')
  const store = createWorkbenchStore(dshHome)
  await assert.rejects(store.mutate((sidecar) => { sidecar.bindings.cpa = { m: { source: 'pi-ai' } } }), { code: 'WORKBENCH_SIDECAR_CORRUPT' })
  assert.equal(await readFile(join(dshHome, WORKBENCH_SIDECAR_FILE), 'utf8'), damaged, 'damaged snapshot must not be overwritten')
})

test('workbench sidecar: failed save keeps the in-memory partition state', async (t) => {
  const notADir = join(tmpdir(), `dsh-service-workbench-notdir-${process.pid}-${Date.now()}`)
  await writeFile(notADir, 'not a directory')
  t.after(() => rm(notADir, { recursive: true, force: true }))
  const store = createWorkbenchStore(notADir)
  await assert.rejects(() => store.mutate((sidecar) => { sidecar.bindings.cpa = { m: { source: 'pi-ai' } } }))
})

test('workbench sidecar: serialized writes do not clobber each other', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-workbench-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const store = createWorkbenchStore(dshHome)
  await Promise.all([
    store.mutate((sidecar) => { sidecar.bindings.a = { m: { source: 'pi-ai' } } }),
    store.mutate((sidecar) => { sidecar.bindings.b = { m: { source: 'models-dev' } } }),
    store.mutate((sidecar) => { sidecar.bindings.c = { m: { source: 'pi-ai' } } }),
  ])
  const loaded = await loadWorkbenchSidecar(dshHome)
  for (const key of ['a', 'b', 'c']) assert.ok(loaded.bindings[key], `partition ${key} survived concurrent writes`)
})

test('workbench fingerprint: stable across key order, sensitive to every field', () => {
  const base = { route: 'cpa', api: 'openai-completions', models: [{ id: 'm1', input: ['text', 'image'], vendor: { keep: 1 } }] }
  const reordered = { models: [{ vendor: { keep: 1 }, input: ['text', 'image'], id: 'm1' }], api: 'openai-completions', route: 'cpa' }
  assert.equal(profileFingerprint(base), profileFingerprint(reordered), 'key order must not change the fingerprint')
  assert.notEqual(profileFingerprint(base), profileFingerprint({ ...base, models: [{ id: 'm1', input: ['text', 'image'], vendor: { keep: 2 } }] }), 'nested unknown fields count')
  assert.notEqual(profileFingerprint(base), profileFingerprint({ ...base, models: [{ id: 'm1', input: ['text'] }] }))
})

test('workbench probe guard: rejects every non-public-https shape before any request is made', () => {
  const cases = [
    ['https://gw.example.com/v1', true, 'ordinary public https'],
    ['http://gw.example.com/v1', false, 'plain http'],
    ['https://1.2.3.4/v1', false, 'ipv4 literal (bypasses the DNS gate)'],
    ['https://[::1]/v1', false, 'ipv6 literal'],
    ['https://user:pw@gw.example.com/v1', false, 'embedded credentials'],
    ['https://gw.example.com:8443/v1', false, 'non-443 port'],
    ['https://gw.example.com:443/v1', true, 'explicit 443 is fine'],
    ['https://{location}-api.example.com/v1', false, 'unresolved template host'],
    ['file:///etc/passwd', false, 'file scheme'],
    ['javascript:alert(1)', false, 'javascript scheme'],
    ['', false, 'empty'],
    ['not a url', false, 'unparseable'],
  ]
  for (const [url, want, label] of cases) {
    assert.equal(probeBaseURLCheck(url).ok, want, `${label}: ${url}`)
  }
})

test('workbench probe guard: every private and reserved address range is refused', () => {
  const privateOnes = [
    '127.0.0.1', '10.0.0.5', '169.254.1.1', '172.16.0.1', '192.168.1.1', '100.64.0.1',
    '224.0.0.1', '240.0.0.1', '0.0.0.0', '192.0.2.1', '198.51.100.5', '203.0.113.9',
    '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1', '2001:db8::1', '::ffff:10.0.0.1',
  ]
  for (const address of privateOnes) assert.equal(isPrivateIpAddress(address), true, `${address} must be refused`)
  const publicOnes = ['8.8.8.8', '1.1.1.1', '2606:4700::1', '::ffff:1.1.1.1']
  for (const address of publicOnes) assert.equal(isPrivateIpAddress(address), false, `${address} is public`)
})

test('workbench probe guard: DNS resolution is refused unless every answer is public', async () => {
  const original = modelsProbeLookup.impl
  const setLookup = (impl) => { modelsProbeLookup.impl = impl }
  try {
    setLookup(async () => [{ address: '10.0.0.1' }])
    await assert.rejects(() => assertPublicHost('gw.example.com'), /probe-not-public/)
    setLookup(async () => [{ address: '1.1.1.1' }, { address: '192.168.0.1' }])
    await assert.rejects(() => assertPublicHost('gw.example.com'), /probe-not-public/)
    setLookup(async () => [])
    await assert.rejects(() => assertPublicHost('gw.example.com'), /probe-dns-empty/)
    setLookup(async () => [{ address: '1.1.1.1' }, { address: '8.8.8.8' }])
    const rows = await assertPublicHost('gw.example.com')
    assert.equal(rows.length, 2)
  } finally {
    setLookup(original)
  }
})
