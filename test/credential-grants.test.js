import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCredentialGrants, credentialGrantRoutes } from '../credential-grants.js'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-grants-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, file: join(dir, 'dsh-service-credential-grants.json'), store: createCredentialGrants(dir) }
}
const scope = { purpose: 'quota', provider: 'provider', kind: 'deepseek', ref: 'KEY', target: 'https://api.deepseek.com' }

test('grants: persist only scoped metadata and never follow a changed target or reference', t => {
  const { store, dir, file } = fixture(t)
  assert.equal(store.has(scope), false)
  store.grant({ ...scope, value: 'hidden-secret', extra: { key: 'hidden-secret' } })
  assert.doesNotMatch(readFileSync(file, 'utf8'), /hidden-secret/)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const loaded = createCredentialGrants(dir)
  assert.equal(loaded.has(scope), true)
  for (const key of Object.keys(scope)) assert.equal(loaded.has({ ...scope, [key]: 'different' }), false)
  loaded.list()[0].ref = 'mutated'
  assert.equal(loaded.has(scope), true)
  const removed = []
  loaded.onRevoke(row => removed.push(row))
  loaded.grant({ ...scope, purpose: 'models', target: 'https://example.com/#credential-target=' + 'a'.repeat(64) })
  loaded.grant({ ...scope, target: 'https://a.example,https://b.example' })
  assert.equal(removed.length, 1)
  assert.equal(loaded.has(scope), false)
  assert.equal(loaded.list().length, 2)
  assert.equal(loaded.revokeRef(scope.ref), true)
  assert.equal(removed.length, 3)
  assert.deepEqual(createCredentialGrants(dir).list(), [])
})

test('grants: stale confirmation cannot revoke a replacement and revocation survives restart', async t => {
  const { store, dir } = fixture(t)
  const routes = credentialGrantRoutes(store)
  const list = () => routes['credential-grants'].handle({})
  const revoke = id => routes['credential-grant-revoke'].handle({ id })
  store.grant(scope)
  const [{ id }] = (await list()).value
  assert.equal((await revoke('unknown')).ok, false)
  assert.deepEqual((await revoke(id)).value, [])
  assert.equal(createCredentialGrants(dir).has(scope), false)
  store.grant(scope)
  assert.equal((await revoke(id)).error, 'grant-changed')
  assert.equal(store.has(scope), true)
})

test('grants: fail closed for unsafe destinations, corrupt stores and failed persistence', async t => {
  const { store, file, dir } = fixture(t)
  for (const target of ['http://example.org', 'https://a:b@example.org', 'https://example.org?token=x', 'https://example.org/private']) {
    assert.throws(() => store.grant({ ...scope, target }))
  }
  assert.deepEqual(store.list(), [])
  writeFileSync(file, '{', { mode: 0o600 })
  const corrupt = createCredentialGrants(dir)
  assert.equal(corrupt.has(scope), false)
  assert.throws(() => corrupt.grant(scope))
  assert.equal((await credentialGrantRoutes(corrupt)['credential-grants'].handle()).ok, false)
  const missing = createCredentialGrants(join(dir, 'missing'))
  assert.throws(() => missing.grant(scope))
  assert.equal(missing.has(scope), false)
})
