import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, readFile, link, mkdir, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { inspectCredential, repairCredential, accessDenied, windowsPermissionRisks } from '../windows-acl.js'

test('Windows ACL: policy differences and failed queries are not access denials', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-risk-'))
  const path = join(home, '.credentials.yaml')
  await writeFile(path, 'fixture')
  assert.deepEqual(await windowsPermissionRisks(home, undefined), [])
  const { lstat } = await import('node:fs/promises')
  const stat = await lstat(path, { bigint: true })
  const id = `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
  assert.deepEqual(await windowsPermissionRisks(home, { id, path, safe: false, repairable: true }), [])
  assert.deepEqual(await windowsPermissionRisks(home, { id, path, exposed: true }), ['credentialExposed'])
  assert.equal(await readFile(path, 'utf8'), 'fixture')
  for (const code of ['EACCES', 'EBUSY', 'ENOENT']) {
    assert.equal(await accessDenied(async () => { throw Object.assign(new Error(), { code }) }), code === 'EACCES')
  }
})

const windows = { skip: process.platform !== 'win32' }
test('workspace scan keeps distinct drives and shares, deduplicates nested Windows paths', async () => {
  const { isAtOrUnderPath } = await import('../index.js')
  assert.equal(isAtOrUnderPath('C:/projects', 'D:/projects', win32), false)
  assert.equal(isAtOrUnderPath('//server/a', '//server/b/repo', win32), false)
  assert.equal(isAtOrUnderPath('C:/projects', 'c:/PROJECTS/repo', win32), true)
})
test('Windows credential ACL: extra SID, stale plan, explicit deny, hardlink and failed read', windows, async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acl-guard-'))
  const path = join(home, '.credentials.yaml')
  const acl = (...args) => execFileSync('icacls.exe', [path, ...args])
  assert.equal(await inspectCredential(home), undefined)
  await writeFile(path, 'fixture')
  acl('/grant', '*S-1-1-0:R')
  const plan = await inspectCredential(home)
  assert.equal(plan.safe, false)
  assert.equal(plan.exposed, true)
  assert.ok(plan.extra.includes('S-1-1-0'))
  // Built-in Administrator (LA, RID 500) is distinct from the Administrators group.
  const admin = plan.user.replace(/-\d+$/, '-500')
  acl('/grant', `*${admin}:R`)
  const withAdmin = await inspectCredential(home)
  assert.equal(withAdmin.extra.includes(admin), admin !== plan.user)
  acl('/grant', '*S-1-5-32-545:R')
  await assert.rejects(repairCredential(home, plan))
  const fresh = await inspectCredential(home)
  assert.ok(fresh.extra.includes('S-1-5-32-545'))
  await repairCredential(home, fresh)
  assert.equal((await inspectCredential(home)).safe, true)
  assert.equal(await readFile(path, 'utf8'), 'fixture')
  acl('/deny', '*S-1-5-32-546:W')
  const deny = await inspectCredential(home)
  assert.equal(deny.repairable, false)
  assert.equal(deny.safe, false)
  assert.equal(deny.exposed, false)
  await link(path, join(home, 'alias'))
  await assert.rejects(inspectCredential(home), /unsafe-credentials-path/)
  await rename(path, join(home, 'old'))
  await mkdir(path)
  await assert.rejects(inspectCredential(home), /unsafe-credentials-path/)
})

test('Windows permissions RPC: preview, scan read-only attachment, repair once, verify', windows, async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-acl-rpc-'))
  const old = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => { if (old === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = old })
  const { apply } = await import('../index.js')
  const path = join(home, '.credentials.yaml')
  const attachment = join(home, 'readonly.txt')
  await writeFile(path, 'fixture')
  await writeFile(attachment, 'readonly')
  execFileSync('attrib.exe', ['+R', attachment])
  execFileSync('icacls.exe', [path, '/grant', '*S-1-1-0:R'])
  let rpc
  const services = new Map([
    ['connection', { admit() {}, rpc: { handle(channel, handler) { rpc = (method, payload) => handler(method, payload, undefined, { principal: { kind: 'owner' } }) } } }],
    ['webServer', { register: () => () => {} }],
  ])
  const ctx = {
    get: name => services.get(name), on: () => () => {}, emit() {}, logger: console,
    inject(names, callback) { if (names.every(name => services.has(name))) callback(ctx); return () => {} },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') t.after(dispose); return dispose },
  }
  apply(ctx)
  const { value: plan } = await rpc('permissions-plan', {})
  assert.equal(plan.repairable, true)
  assert.ok(plan.previousAcl)
  assert.deepEqual(plan.risks, ['credentialExposed'])
  assert.equal(plan.items[0].writable, true)
  const payload = { planId: plan.planId }
  const deep = await rpc('permissions-deep', payload)
  assert.equal(deep.value.fileModeIssues, 1)
  assert.equal(deep.value.samples[0].issue, 'credential-acl')
  const repaired = await rpc('permissions-repair', payload)
  assert.equal(repaired.value.repairable, false)
  assert.deepEqual(repaired.value.risks, [])
  assert.equal(repaired.value.items.every(item => item.writable), true)
  assert.equal((await rpc('permissions-repair', payload)).ok, false)
  assert.equal((await inspectCredential(home)).safe, true)
})
