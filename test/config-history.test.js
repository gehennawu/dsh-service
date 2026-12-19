import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createConfigHistory } from '../config-history.js'

test('history keeps the newest 100 actions without request data or provider details', async () => {
  const store = createConfigHistory(null, { skillManager: true })
  await Promise.all(Array.from({ length: 110 }, (_, i) => store.success('models3-enabled-commit', { enabled: !!(i % 2), route: 'secret' })))
  await store.success('models3-test-commit', { content: 'secret' })
  await store.success('models3-credential-commit', { configurationFailed: true, ref: 'secret' })
  await store.feature('secret', true)
  const result = await store.list()
  assert.equal(result.items.length, 100)
  assert.equal(result.items[0].kind, 'partialCredential')
  assert.equal(result.items[1].enabled, true)
  assert.equal(result.items[2].enabled, false)
  assert.equal(result.persistent, false)
  assert.doesNotMatch(JSON.stringify(result), /secret|test-commit/)
  await store.success('models3-save-route', {}, { patch: { baseURL: 'secret', headers: { Authorization: 'secret' }, secret: 'secret' }, unset: ['transport'] })
  const latest = (await store.list()).items[0]
  assert.deepEqual(latest.edited, ['baseURL', 'headers', 'transport'])
  assert.doesNotMatch(JSON.stringify(latest), /secret|Authorization/)
})

test('history rejects unknown fields on reload and leaves unreadable history intact', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-history-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'dsh-service-config-history.json')
  await writeFile(path, JSON.stringify({ version: 1, items: [
    { kind: 'secret', at: 12 }, { kind: 'subagent', at: 11, key: 'secret', changes: [{ field: 'provider', before: 'secret', after: 'secret' }] },
  ] }))
  const store = createConfigHistory(dir, {})
  assert.deepEqual((await store.list()).items, [{ at: 11, kind: 'subagent', changes: [{ field: 'provider' }] }])
  await writeFile(path, 'invalid')
  const fallback = createConfigHistory(dir, {})
  await fallback.success('models3-save-model', {})
  const result = await fallback.list()
  assert.equal(result.persistent, false)
  assert.equal(result.items[0].kind, 'model')
  assert.equal(await readFile(path, 'utf8'), 'invalid')
})
