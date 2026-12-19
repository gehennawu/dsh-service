import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'

import { createBackupIntegrity } from '../backup-integrity.js'

function tarArchive(entries) {
  const blocks = []
  const string = (value, length) => { const bytes = Buffer.alloc(length); Buffer.from(value).copy(bytes, 0, 0, length); return bytes }
  const octal = (value, length) => value.toString(8).padStart(length - 1, '0') + '\0'
  for (const entry of entries) {
    const type = entry.type ?? '0'
    const data = type === '5' ? Buffer.alloc(0) : Buffer.from(entry.data ?? '')
    const header = Buffer.alloc(512)
    string(entry.name, 100).copy(header, 0)
    string(octal(type === '5' ? 0o755 : 0o644, 8), 8).copy(header, 100)
    string(octal(0, 8), 8).copy(header, 108)
    string(octal(0, 8), 8).copy(header, 116)
    string(octal(data.length, 12), 12).copy(header, 124)
    string(octal(0, 12), 12).copy(header, 136)
    Buffer.from('        ').copy(header, 148)
    header[156] = type.charCodeAt(0)
    string('ustar\0', 6).copy(header, 257)
    string('00', 2).copy(header, 263)
    let sum = 0
    for (const byte of header) sum += byte
    string(sum.toString(8).padStart(6, '0') + '\0 ', 8).copy(header, 148)
    blocks.push(header)
    if (data.length > 0) {
      blocks.push(data)
      const padding = (512 - (data.length % 512)) % 512
      if (padding > 0) blocks.push(Buffer.alloc(padding))
    }
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

async function writeTree(root, files) {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, ...path.split('/'))
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}

async function fixture(t, entries, localFiles = {}, profiles = []) {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-diff-'))
  const archive = join(dshHome, 'backups', 'backup.tar.gz')
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(dirname(archive), { recursive: true })
  await writeFile(archive, tarArchive(entries))
  await writeTree(dshHome, localFiles)
  const integrity = createBackupIntegrity({
    dshHome,
    resolveBackup: async (id) => id === 'backup' ? { id, name: 'backup.tar.gz', path: archive, sizeBytes: 0, mtimeMs: 0, nameVersion: null } : undefined,
    getActiveWork: () => ({ hasActive: false, items: [] }),
    isEnabled: () => true,
    runtimeEnv: { manualStartLikely: false, supervisorKind: 'none' },
    platform: 'linux',
    listProfiles: async () => profiles,
  })
  t.after(() => integrity.dispose())
  return { integrity, dshHome }
}

const baseEntries = [
  { name: 'sessions/', type: '5' },
  { name: 'sessions/new/', type: '5' },
  { name: 'sessions/new/a.jsonl', data: 'ARCHIVE_SECRET_NEW' },
  { name: 'sessions/shared/', type: '5' },
  { name: 'sessions/shared/b.jsonl', data: 'ARCHIVE_SECRET_SHARED' },
  { name: 'config/', type: '5' },
  { name: 'config/settings.yaml', data: 'ARCHIVE_SECRET_SETTING' },
  { name: 'config/dsh-service-config.json', data: '{"secret":"ARCHIVE_SECRET_CONFIG"}' },
  { name: 'profiles/', type: '5' },
  { name: 'profiles/alpha/', type: '5' },
  { name: 'profiles/alpha/package.json', data: '{"secret":"ARCHIVE_SECRET_ALPHA"}' },
  { name: 'profiles/alpha/cordis.patch.yml', data: 'ARCHIVE_SECRET_PATCH' },
  { name: 'profiles/new/', type: '5' },
  { name: 'profiles/new/package.json', data: '{"secret":"ARCHIVE_SECRET_NEW_PROFILE"}' },
  { name: 'profiles/skip/', type: '5' },
  { name: 'profiles/skip/package.json', data: '{"secret":"ARCHIVE_SECRET_SKIP"}' },
]

test('restore preflight reports counts and bounded labels after profile mapping without exposing contents', async (t) => {
  const { integrity } = await fixture(t, baseEntries, {
    'sessions/shared/local.jsonl': 'LOCAL_SECRET_SHARED',
    'sessions/localonly/c.jsonl': 'LOCAL_SECRET_ONLY',
    'settings.yaml': 'LOCAL_SECRET_SETTING',
    'AGENTS.md': 'LOCAL_SECRET_AGENTS',
    'cordis.patch.yml': 'LOCAL_SECRET_CORDIS',
    'profiles/alpha/package.json': 'LOCAL_SECRET_ALPHA',
    'profiles/alpha/cordis.patch.yml': 'LOCAL_SECRET_PATCH_ALPHA',
    'profiles/existing/package.json': 'LOCAL_SECRET_EXISTING',
    'profiles/existing/cordis.patch.yml': 'LOCAL_SECRET_EXISTING_PATCH',
    'profiles/keep/package.json': 'LOCAL_SECRET_KEEP',
    'profiles/keep/cordis.patch.yml': 'LOCAL_SECRET_KEEP_PATCH',
    'profiles/other/package.json': 'LOCAL_SECRET_OTHER',
  }, ['alpha', 'existing', 'keep', 'other'])
  const plan = await integrity.prepareRestore('backup', [
    { source: 'alpha', target: 'existing', manifest: true },
    { source: 'new', target: 'new', manifest: true },
    { source: 'skip', target: 'keep', manifest: false },
  ])
  const serialized = JSON.stringify(plan.diff)
  assert.doesNotMatch(serialized, /ARCHIVE_SECRET|LOCAL_SECRET/)
  for (const name of ['sessions', 'config', 'profiles']) {
    assert.deepEqual(Object.keys(plan.diff[name].counts), ['added', 'replaced', 'removed', 'kept'])
    for (const action of Object.keys(plan.diff[name].counts)) assert.ok(Array.isArray(plan.diff[name].items[action]))
  }
  assert.deepEqual(plan.diff.sessions.counts, { added: 1, replaced: 1, removed: 1, kept: 0 })
  assert.deepEqual(plan.diff.sessions.items.added, ['new'])
  assert.deepEqual(plan.diff.sessions.items.replaced, ['shared'])
  assert.deepEqual(plan.diff.sessions.items.removed, ['localonly'])
  assert.deepEqual(plan.diff.config.counts, { added: 1, replaced: 1, removed: 2, kept: 0 })
  assert.deepEqual(plan.diff.config.items.added, ['dsh-service-config.json'])
  assert.deepEqual(plan.diff.config.items.replaced, ['settings.yaml'])
  assert.deepEqual(plan.diff.config.items.removed, ['AGENTS.md', 'cordis.patch.yml'])
  assert.deepEqual(plan.diff.profiles.counts, { added: 1, replaced: 2, removed: 0, kept: 2 })
  assert.deepEqual(plan.diff.profiles.items.added, ['new/package.json'])
  assert.deepEqual(plan.diff.profiles.items.replaced, ['existing/package.json', 'existing/cordis.patch.yml'])
  assert.deepEqual(plan.diff.profiles.items.kept, ['keep/package.json', 'keep/cordis.patch.yml'])
  assert.deepEqual(plan.diff.profiles.preservedProfiles, ['alpha', 'other'])
  assert.equal(plan.diff.profiles.preservedProfilesKnown, true)
  assert.deepEqual(plan.targets.profiles.patches, ['existing'])
  assert.deepEqual(plan.targets.profiles.upsert, ['existing', 'new'])
  for (const entry of plan.targets.profiles.mapping) assert.equal('source' in entry, true)
})

test('restore differs are rebuilt for a different target and large lists stay capped', async (t) => {
  const entries = [
    { name: 'sessions/', type: '5' },
    { name: 'config/', type: '5' },
    { name: 'profiles/', type: '5' },
    { name: 'profiles/p/', type: '5' },
    { name: 'profiles/p/package.json', data: '{}' },
  ]
  const files = {}
  for (let index = 0; index < 23; index += 1) {
    const name = `incoming-${String(index).padStart(2, '0')}`
    entries.push({ name: `sessions/${name}/`, type: '5' }, { name: `sessions/${name}/a.jsonl`, data: name })
    files[`sessions/local-${String(index).padStart(2, '0')}/a.jsonl`] = 'local'
  }
  const { integrity } = await fixture(t, entries, files, ['p', 'existing'])
  const plan = await integrity.prepareRestore('backup', [{ source: 'p', target: 'existing', manifest: true }])
  assert.equal(plan.diff.sessions.counts.added, 23)
  assert.equal(plan.diff.sessions.counts.removed, 23)
  assert.equal(plan.diff.sessions.items.added.length, plan.diff.limit)
  assert.equal(plan.diff.sessions.items.removed.length, plan.diff.limit)
  assert.equal(plan.diff.sessions.truncated.added, true)
  assert.equal(plan.diff.sessions.truncated.removed, true)
  assert.deepEqual(plan.diff.profiles.items.added, ['existing/package.json'])
  assert.deepEqual(plan.diff.profiles.preservedProfiles, ['p'])
})

test('preview does not weaken target fingerprint checks at commit', async (t) => {
  const { integrity, dshHome } = await fixture(t, [
    { name: 'sessions/', type: '5' },
    { name: 'config/', type: '5' },
    { name: 'profiles/', type: '5' },
    { name: 'profiles/p/', type: '5' },
    { name: 'profiles/p/package.json', data: '{"name":"archive"}' },
  ], { 'profiles/p/package.json': '{"name":"local"}' }, ['p'])
  const plan = await integrity.prepareRestore('backup')
  assert.deepEqual(plan.diff.profiles.items.replaced, ['p/package.json'])
  const target = join(dshHome, 'profiles', 'p', 'package.json')
  await writeFile(target, '{"name":"changed-after-preview"}')
  await assert.rejects(integrity.commitRestore(plan.planId), (error) => error.code === 'restore-target-changed')
  assert.equal(await readFile(target, 'utf8'), '{"name":"changed-after-preview"}')
})
