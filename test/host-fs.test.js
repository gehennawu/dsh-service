import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { isAtOrUnderPath, writeFileAtomic, writeFileAtomicSync, writeJsonAtomic } from '../host-fs.js'

test('writeJsonAtomic writes 0600 JSON atomically and creates missing parent directories', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-host-fs-'))
  try {
    const target = join(dir, 'nested', 'config.json')
    await writeJsonAtomic(target, { ok: true, count: 2 }, { space: 2, trailingNewline: true })
    const raw = await readFile(target, 'utf8')
    assert.equal(raw, '{\n  "ok": true,\n  "count": 2\n}\n')
    const info = await stat(target)
    assert.equal(info.mode & 0o777, 0o600)
    const files = await readdir(join(dir, 'nested'))
    assert.deepEqual(files, ['config.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('writeFileAtomic cleans up temporary file when beforeRename aborts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-host-fs-'))
  try {
    const target = join(dir, 'state.json')
    await writeFileAtomic(target, 'old')
    await assert.rejects(
      writeFileAtomic(target, 'new', {
        beforeRename: () => { throw new Error('disposed') },
      }),
      /disposed/,
    )
    assert.equal(await readFile(target, 'utf8'), 'old')
    assert.deepEqual(await readdir(dir), ['state.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('writeFileAtomicSync writes 0600 file and leaves no temp file behind', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-host-fs-'))
  try {
    const target = join(dir, 'grants.json')
    writeFileAtomicSync(target, '{"version":1}')
    assert.equal(await readFile(target, 'utf8'), '{"version":1}')
    assert.equal((await stat(target)).mode & 0o777, 0o600)
    assert.deepEqual(await readdir(dir), ['grants.json'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('isAtOrUnderPath accepts self and descendants while rejecting traversal and siblings', () => {
  assert.equal(isAtOrUnderPath('/a/b', '/a/b'), true)
  assert.equal(isAtOrUnderPath('/a/b', '/a/b/c/d'), true)
  assert.equal(isAtOrUnderPath('/a/b', '/a/bc'), false)
  assert.equal(isAtOrUnderPath('/a/b', '/a'), false)
  assert.equal(isAtOrUnderPath('/a/b', '/a/b/../c'), false)
})
