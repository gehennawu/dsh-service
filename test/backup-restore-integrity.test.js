import test from 'node:test'
import assert from 'node:assert/strict'
import fsPromises from 'node:fs/promises'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createHost, validBackupArchive } from './helpers/host-test-helpers.js'

const ARCHIVE_NAME = 'dsh-backup-20250819-120000.tar.gz'

function restoreHost(dshHome) {
  return createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_BACKUP_PLATFORM: 'linux', DSH_SERVICE_RUNTIME_ENV: 'manual' } })
}

async function seedRestoreHome(t, prefix) {
  const dshHome = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  await mkdir(backupDir, { recursive: true })
  await mkdir(join(dshHome, 'sessions', 'old'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'old', 'current.jsonl'), 'current\n')
  await writeFile(join(dshHome, 'settings.yaml'), 'theme: current\n')
  await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"old"}\n')
  await writeFile(join(backupDir, ARCHIVE_NAME), validBackupArchive())
  return { dshHome, backupDir }
}

test('restore commit rebuilds staging from the re-verified archive after staged files were moved', async (t) => {
  const { dshHome, backupDir } = await seedRestoreHome(t, 'dsh-service-restore-restage-')
  const host = restoreHost(dshHome)
  t.after(() => host.dispose())
  const id = (await host.handler('backup-list', {})).value.items[0].id
  const prepared = await host.handler('backup-restore-prepare', { id })
  assert.equal(prepared.ok, true, JSON.stringify(prepared))

  const staging = join(backupDir, `.restore-plan-${prepared.value.planId}`)
  await rm(join(staging, 'sessions'), { recursive: true, force: true })
  await rm(join(staging, 'profiles', 'web', 'package.json'), { force: true })
  await writeFile(join(staging, 'config', 'settings.yaml'), 'theme: tampered\n')

  const committed = await host.handler('backup-restore-commit', { planId: prepared.value.planId })
  assert.equal(committed.ok, true, JSON.stringify(committed))
  assert.equal(await readFile(join(dshHome, 'sessions', 'workspace', 'session-1.jsonl'), 'utf8'), '{"type":"restored"}\n')
  await assert.rejects(readFile(join(dshHome, 'sessions', 'old', 'current.jsonl')), { code: 'ENOENT' })
  assert.equal(await readFile(join(dshHome, 'settings.yaml'), 'utf8'), 'theme: restored\n')
  assert.equal((await readFile(join(dshHome, 'profiles', 'web', 'package.json'), 'utf8')).includes('"restored":true'), true)
  assert.deepEqual((await readdir(backupDir)).filter((name) => name.startsWith('.')), [])
})

for (const missing of ['config/settings.yaml', 'sessions/workspace/session-1.jsonl']) {
  test(`restore rolls back if ${missing} disappears mid-transaction`, async (t) => {
    const { dshHome, backupDir } = await seedRestoreHome(t, 'dsh-service-restore-missing-staged-')
    const host = restoreHost(dshHome)
    t.after(() => host.dispose())
    const id = (await host.handler('backup-list', {})).value.items[0].id
    const prepared = await host.handler('backup-restore-prepare', { id })
    assert.equal(prepared.ok, true, JSON.stringify(prepared))

    const staging = join(backupDir, `.restore-plan-${prepared.value.planId}`)
    const journalPath = join(dshHome, 'dsh-service-restore-journal.json')
    const rename = fsPromises.rename
    let journalWrites = 0
    const lock = t.mock.method(fsPromises, 'rename', async (from, to) => {
      if (to === journalPath) {
        journalWrites += 1
        // 第二次写日志紧贴 sessions 的移动，既覆盖整项缺失，也覆盖目录内缺件。
        if (journalWrites === 2) await rm(join(staging, missing), { force: true })
      }
      return rename(from, to)
    })
    syncBuiltinESMExports()
    let committed
    try {
      committed = await host.handler('backup-restore-commit', { planId: prepared.value.planId })
    } finally {
      lock.mock.restore()
      syncBuiltinESMExports()
    }

    assert.deepEqual(committed, { ok: false, error: 'restore-failed' })
    assert.equal(await readFile(join(dshHome, 'sessions', 'old', 'current.jsonl'), 'utf8'), 'current\n')
    await assert.rejects(readFile(join(dshHome, 'sessions', 'workspace', 'session-1.jsonl')), { code: 'ENOENT' })
    assert.equal(await readFile(join(dshHome, 'settings.yaml'), 'utf8'), 'theme: current\n')
    await assert.rejects(readFile(journalPath, 'utf8'), { code: 'ENOENT' })
    assert.deepEqual((await readdir(backupDir)).filter((name) => name.startsWith('.')), [])
    assert.deepEqual(host.scheduled, [])
  })
}

test('restore rollback failure latches recovery error and blocks later backup and restore work', async (t) => {
  const { dshHome, backupDir } = await seedRestoreHome(t, 'dsh-service-restore-latch-')
  const host = restoreHost(dshHome)
  t.after(() => host.dispose())
  const id = (await host.handler('backup-list', {})).value.items[0].id
  const prepared = await host.handler('backup-restore-prepare', { id })
  assert.equal(prepared.ok, true, JSON.stringify(prepared))

  const planId = prepared.value.planId
  const stagingSessions = join(backupDir, `.restore-plan-${planId}`, 'sessions')
  const rollbackSessions = join(backupDir, `.restore-rollback-${planId}`, 'sessions')
  const targetSessions = join(dshHome, 'sessions')
  const journalPath = join(dshHome, 'dsh-service-restore-journal.json')
  const rename = fsPromises.rename
  const lock = t.mock.method(fsPromises, 'rename', async (from, to) => {
    if (to === targetSessions && (from === stagingSessions || from === rollbackSessions)) {
      throw Object.assign(new Error('sessions rename blocked'), { code: 'EIO' })
    }
    return rename(from, to)
  })
  syncBuiltinESMExports()
  let committed
  try {
    committed = await host.handler('backup-restore-commit', { planId })
  } finally {
    lock.mock.restore()
    syncBuiltinESMExports()
  }

  assert.deepEqual(committed, { ok: false, error: 'recovery-required' })
  const journalBefore = await readFile(journalPath, 'utf8')
  assert.equal(await readFile(join(rollbackSessions, 'old', 'current.jsonl'), 'utf8'), 'current\n')
  assert.equal(await readFile(join(dshHome, 'settings.yaml'), 'utf8'), 'theme: current\n')

  assert.deepEqual(await host.handler('backup-restore-prepare', { id }), { ok: false, error: 'recovery-required' })
  assert.deepEqual(await host.handler('backup-create', {}), { ok: false, error: 'recovery-required' })
  assert.deepEqual(await host.handler('backup-import', {}), { ok: false, error: 'recovery-required' })
  assert.deepEqual(await host.handler('backup-inspect', { id }), { ok: false, error: 'recovery-required' })
  assert.equal(await readFile(journalPath, 'utf8'), journalBefore)
  assert.deepEqual(host.scheduled, [])
})
