import assert from 'node:assert/strict'
import { link, lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createProjectRoutes } from '../project-space.js'
import { scanSystemSpace } from '../project-space.js'
import { createStrictContext } from './strict-context.js'

async function tempRoot(t, prefix = 'dsh-project-space-') {
  const root = await mkdtemp(join(tmpdir(), prefix))
  t.after(async () => {
    assert.equal(await realpath(root), root)
    assert.ok(root.startsWith(join(tmpdir(), prefix)))
    await rm(root, { recursive: true, force: true })
  })
  return root
}

function makeRoutes(t, workspaces, onReport, extra = {}) {
  let dispose
  const ctx = createStrictContext({
    services: {
      workspaceRegistry: { list: () => workspaces },
    },
    properties: {
      effect(factory) {
        const returned = factory()
        if (typeof returned === 'function') dispose = returned
      },
    },
  })
  const routes = createProjectRoutes({
    ctx,
    rpcFailure: (error) => ({ ok: false, error: { code: 'internal', message: error.message } }),
    onReport,
    ...extra,
  })
  t.after(() => { if (typeof dispose === 'function') dispose() })
  return routes
}

async function waitDone(routes, jobId) {
  for (let i = 0; i < 400; i += 1) {
    const result = await routes['project-status'].handle({ jobId })
    if (result.value.state !== 'running') return result.value
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('project scan did not finish')
}

test('project folders list only registered roots, browse hidden directories, and never accept paths', async (t) => {
  const root = await tempRoot(t)
  const outside = await tempRoot(t, 'dsh-project-outside-')
  await mkdir(join(root, 'src/ui'), { recursive: true })
  await mkdir(join(root, '.hidden'), { recursive: true })
  await mkdir(join(outside, 'secret'), { recursive: true })
  await writeFile(join(root, 'file.txt'), 'visible file')
  await symlink(outside, join(root, 'escape'))
  const routes = makeRoutes(t, [{ id: 'ws-1', path: root, title: 'Demo project' }])

  const roots = await routes['project-folders'].handle({})
  assert.equal(roots.ok, true)
  assert.deepEqual(roots.value.folders.map((folder) => folder.name), ['Demo project'])
  assert.equal(roots.value.current, null)
  assert.deepEqual(roots.value.parents, [])
  assert.equal(roots.value.partial, false)
  const rootToken = roots.value.folders[0].id
  assert.doesNotMatch(JSON.stringify(roots.value), new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))

  const top = await routes['project-folders'].handle({ id: rootToken })
  assert.deepEqual(top.value.folders.map((folder) => folder.name), ['.hidden', 'src'])
  assert.equal(top.value.current.name, 'Demo project')
  assert.equal(top.value.current.id, rootToken)
  assert.deepEqual(top.value.parents, [])
  assert.equal(top.value.partial, false)

  const srcToken = top.value.folders.find((folder) => folder.name === 'src').id
  const src = await routes['project-folders'].handle({ id: srcToken })
  assert.deepEqual(src.value.folders.map((folder) => folder.name), ['ui'])
  assert.equal(src.value.current.name, 'src')
  assert.equal(src.value.parents.length, 1)
  assert.equal(src.value.parents[0].name, 'Demo project')
  const parentRoot = await routes['project-folders'].handle({ id: src.value.parents[0].id })
  assert.equal(parentRoot.value.current.name, 'Demo project')

  const uiToken = src.value.folders[0].id
  const ui = await routes['project-folders'].handle({ id: uiToken })
  assert.equal(ui.value.current.name, 'ui')
  assert.deepEqual(ui.value.parents.map((folder) => folder.name), ['Demo project', 'src'])
  const parentSrc = await routes['project-folders'].handle({ id: ui.value.parents[1].id })
  assert.equal(parentSrc.value.current.name, 'src')

  assert.equal((await routes['project-folders'].handle({ id: root })).error.message, 'project-folder-unknown')
  assert.equal((await routes['project-folders'].handle({ id: rootToken + 'x' })).error.message, 'project-folder-unknown')
  assert.equal((await routes['project-start'].handle({ id: join(root, 'src') })).error.message, 'project-folder-unknown')
})

test('project scan reports totals, categories, relative largest files, hardlink dedup and skipped links', async (t) => {
  const root = await tempRoot(t)
  const outside = await tempRoot(t, 'dsh-project-outside-')
  const files = [
    ['node_modules/pkg/index.js', 'module.exports = 1'],
    ['src/main.js', 'console.log(1)'],
    ['.git/config', '[core]'],
    ['dist/app.js', 'built'],
    ['.cache/data', 'cached'],
    ['backup/old.bak', 'old settings'],
    ['tmp/scratch.tmp', 'scratch'],
    ['data/app.sqlite', 'database'],
    ['misc.bin', 'binary'],
    ['readme.md', 'readme'],
    ['a.bin', '1234567890'],
  ]
  for (const [path, content] of files) {
    const full = join(root, path)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, content)
  }
  await link(join(root, 'a.bin'), join(root, 'b.bin'))
  await writeFile(join(outside, 'outside.txt'), 'outside-secret')
  await symlink(join(outside, 'outside.txt'), join(root, 'link-out'))
  await symlink(outside, join(root, 'linked-dir'))
  const reports = []
  const routes = makeRoutes(t, [{ id: 'ws-1', path: root, title: 'Demo' }], (report) => { reports.push(report) })
  const rootToken = (await routes['project-folders'].handle({})).value.folders[0].id
  const started = await routes['project-start'].handle({ id: rootToken })
  assert.equal(started.ok, true)
  const status = await waitDone(routes, started.value.jobId)
  assert.equal(status.state, 'done')
  assert.equal(status.files, 11)
  assert.equal(status.dirs, 10)
  assert.equal(status.bytes, files.reduce((sum, [, content]) => sum + Buffer.byteLength(content), 0))
  assert.equal(status.skipped, 2)
  assert.equal(status.seconds >= 0, true)

  const report = status.report
  assert.equal(report.jobId, started.value.jobId)
  assert.equal(report.name, 'Demo')
  assert.equal(report.bytes, status.bytes)
  assert.equal(report.files, status.files)
  assert.equal(report.dirs, status.dirs)
  assert.equal(report.skipped, 2)
  assert.equal(report.duplicates, 1)
  assert.equal(report.partial, true)
  assert.equal(report.incomplete, false)
  assert.equal(report.treeTrimmed, false)
  assert.deepEqual(report.skippedReasons, { link: 2, permission: 0, device: 0, limit: 0, other: 0 })
  assert.equal(report.allocated >= 0, true)
  assert.equal(report.tree.name, 'Demo')
  assert.equal(report.tree.bytes, report.bytes)
  assert.equal(report.tree.files, report.files)
  assert.ok(report.tree.children.some((child) => child.name === 'src'))
  assert.equal(report.largest.length, 11)
  assert.ok(report.largest.every((entry) => !entry.path.startsWith('/') && !entry.path.startsWith('..')))
  // opendir 不保证遍历顺序；同一 inode 必须恰好保留一个名字。
  const aliases = report.largest.filter((entry) => entry.path === 'a.bin' || entry.path === 'b.bin')
  assert.equal(aliases.length, 1)
  assert.equal(aliases[0].size, 10)
  assert.equal(report.largest.some((entry) => entry.path.includes('outside')), false)
  assert.ok(report.largest.every((entry) => typeof entry.mtime === 'number'))
  assert.equal(report.largest.reduce((sum, entry) => sum + entry.size, 0), report.bytes)

  assert.deepEqual(report.categories.map((entry) => entry.name), ['deps', 'source', 'git', 'build', 'cache', 'backup', 'temp', 'data', 'other'])
  assert.equal(report.categories.reduce((sum, entry) => sum + entry.bytes, 0), report.bytes)
  assert.equal(report.categories.reduce((sum, entry) => sum + entry.files, 0), report.files)
  const byCategory = Object.fromEntries(report.categories.map((entry) => [entry.name, entry]))
  assert.equal(byCategory.deps.bytes, Buffer.byteLength('module.exports = 1'))
  assert.equal(byCategory.source.files, 2)
  assert.equal(byCategory.git.files, 1)
  assert.equal(byCategory.build.files, 1)
  assert.equal(byCategory.cache.files, 1)
  assert.equal(byCategory.backup.files, 1)
  assert.equal(byCategory.temp.files, 1)
  assert.equal(byCategory.data.files, 1)
  assert.equal(byCategory.other.files, 2)
  for (const category of report.categories) {
    assert.ok(Array.isArray(category.folders))
    assert.ok(category.folders.length <= 10)
    assert.equal(category.folders.reduce((sum, folder) => sum + folder.bytes, 0), category.bytes)
  }
  assert.deepEqual(byCategory.source.folders, [
    { name: 'src', bytes: Buffer.byteLength('console.log(1)') },
    { name: '', bytes: Buffer.byteLength('readme') },
  ])

  assert.equal(report.types.reduce((sum, entry) => sum + entry.bytes, 0), report.bytes)
  assert.equal(report.types.reduce((sum, entry) => sum + entry.files, 0), report.files)
  assert.equal(reports.length, 1)
  assert.deepEqual(reports[0], report)
})

test('project cancellation stops a running scan and never emits a report', async (t) => {
  const root = await tempRoot(t)
  await mkdir(join(root, 'many'))
  for (let i = 0; i < 300; i += 1) await writeFile(join(root, 'many', `file-${i}.txt`), 'x')
  let reports = 0
  const routes = makeRoutes(t, [{ id: 'ws-1', path: root, title: 'Many' }], () => { reports += 1 })
  const rootToken = (await routes['project-folders'].handle({})).value.folders[0].id
  const started = await routes['project-start'].handle({ id: rootToken })
  const cancelled = await routes['project-cancel'].handle({ jobId: started.value.jobId })
  assert.equal(cancelled.ok, true)
  const status = await waitDone(routes, started.value.jobId)
  assert.equal(status.state, 'cancelled')
  assert.equal(status.report, undefined)
  assert.equal(reports, 0)
  assert.equal((await routes['project-cancel'].handle({ jobId: 'missing' })).error.message, 'project-job-unknown')
})

test('project tree is pruned at the child budget while totals stay complete', async (t) => {
  const root = await tempRoot(t)
  for (let i = 0; i < 204; i += 1) {
    const dir = join(root, `dir-${String(i).padStart(3, '0')}`)
    await mkdir(dir)
    await writeFile(join(dir, 'file.txt'), 'x')
  }
  const large = join(root, 'zzz-large')
  await mkdir(large)
  await writeFile(join(large, 'file.bin'), 'x'.repeat(10000))
  const routes = makeRoutes(t, [{ id: 'ws-1', path: root, title: 'Wide' }])
  const rootToken = (await routes['project-folders'].handle({})).value.folders[0].id
  const started = await routes['project-start'].handle({ id: rootToken })
  const status = await waitDone(routes, started.value.jobId)
  assert.equal(status.state, 'done')
  assert.equal(status.files, 205)
  assert.equal(status.dirs, 206)
  assert.equal(status.bytes, 204 + 10000)
  assert.equal(status.report.partial, true)
  assert.equal(status.report.treeTrimmed, true)
  assert.equal(status.report.incomplete, false)
  assert.equal(status.report.skipped, 0)
  assert.equal(status.report.tree.children.length, 200)
  assert.equal(status.report.tree.children.some((child) => child.name === 'zzz-large'), true)
  assert.equal(status.report.tree.children.find((child) => child.name === 'zzz-large').bytes, 10000)
})

test('tree depth budget is applied while aggregate bytes stay in the parent', async (t) => {
  const root = await tempRoot(t)
  let current = root
  for (let i = 0; i < 19; i += 1) {
    current = join(current, `d${i}`)
    await mkdir(current)
  }
  await writeFile(join(current, 'big.bin'), 'x'.repeat(4096))
  const routes = makeRoutes(t, [{ id: 'ws-1', path: root, title: 'Deep' }])
  const rootToken = (await routes['project-folders'].handle({})).value.folders[0].id
  const started = await routes['project-start'].handle({ id: rootToken })
  const status = await waitDone(routes, started.value.jobId)
  assert.equal(status.state, 'done')
  assert.equal(status.report.files, 1)
  assert.equal(status.report.bytes, 4096)
  assert.equal(status.report.dirs, 20)
  assert.equal(status.report.partial, true)
  assert.equal(status.report.treeTrimmed, true)
  assert.equal(status.report.incomplete, false)
  let node = status.report.tree
  let depth = 0
  while (node.children.length > 0) {
    node = node.children[0]
    depth += 1
  }
  assert.equal(depth, 16)
  assert.equal(node.bytes, 4096)
})

test('project scan stops at the total entry budget and reports partial', async (t) => {
  const root = await tempRoot(t)
  for (let i = 0; i < 20; i += 1) await writeFile(join(root, `file-${i}.txt`), 'x')
  const routes = makeRoutes(t, [{ id: 'ws-1', path: root, title: 'Budget' }], undefined, { scanEntryBudget: 5 })
  const rootToken = (await routes['project-folders'].handle({})).value.folders[0].id
  const started = await routes['project-start'].handle({ id: rootToken })
  const status = await waitDone(routes, started.value.jobId)
  assert.equal(status.state, 'done')
  assert.equal(status.files, 5)
  assert.equal(status.bytes, 5)
  assert.equal(status.report.partial, true)
  assert.equal(status.report.incomplete, true)
  assert.equal(status.report.treeTrimmed, false)
  assert.equal(status.report.skippedReasons.limit, 1)
  assert.equal(status.report.tree.bytes, 5)
})

test('system scan classifies real DSH paths, counts pnpm store hardlinks first and reports folders and disk', async (t) => {
  const home = await tempRoot(t, 'dsh-system-space-')
  const outside = await tempRoot(t, 'dsh-system-outside-')
  const shared = 'store-shared-payload-0123456789'
  const files = [
    ['.pnpm-store/v11/files/blob-a', shared],
    ['profiles/web/node_modules/pkg/own.js', 'module.exports = 1'],
    ['profiles/web/created-plugins/local/index.js', 'created'],
    ['profiles/web/.plugin-manager/logs/op/pnpm.log', 'PLOG'],
    ['profiles/web/.plugin-manager/run.json', 'RUN'],
    ['profiles/web/.dsh-market/state.json', 'STATE'],
    ['profiles/web/data/cards.json', 'CARDS'],
    ['profiles/web/dsh-service-config.json', 'CONFIG'],
    ['sessions/ws/session-1/events.jsonl', 'SESSIONS'],
    ['storages/session_projcache/sessions/a', 'PROJCACHE'],
    ['storages/session_projcache.json', 'PROJCACHEMETA'],
    ['storages/ssh_ops_profiles.json', 'SSH'],
    ['backups/backup-1/manifest.json', 'BACKUP'],
    ['backups/.restore-plan-1/sessions/a', 'RESTORE'],
    ['attachments/v1/objects/blob', 'ATTACH'],
    ['attachments/v1/tmp/part', 'ATTACHTMP'],
    ['cache/attachments/request-images/a.png', 'CACHEIMG'],
    ['logs/startup.log', 'STARTUPLOG'],
    ['dsh-market/catalog-served/v1/x.json', 'MARKET'],
    ['dsh-service-modelsdev.json', 'ROOTPLUGIN'],
    ['dream-skin.json.bak', 'SKIN'],
    ['settings.yaml.imported', 'OTHER'],
    ['root.log', 'ROOTLOG'],
  ]
  for (const [path, content] of files) {
    const full = join(home, path)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, content)
  }
  // pnpm store 与 profile 的 node_modules 共享一个 inode；容量只能计一次且必须优先归属 store。
  await link(join(home, '.pnpm-store/v11/files/blob-a'), join(home, 'profiles/web/node_modules/pkg/blob-a'))
  await writeFile(join(outside, 'outside.txt'), 'outside-secret')
  await symlink(join(outside, 'outside.txt'), join(home, 'linked-file'))
  await symlink(outside, join(home, 'linked-dir'))
  const report = await scanSystemSpace(home)
  const expectedBytes = files.reduce((sum, [, content]) => sum + Buffer.byteLength(content), 0)
  assert.equal(report.bytes, expectedBytes)
  assert.equal(report.files, files.length)
  assert.equal(report.duplicates, 1)
  assert.equal(report.skipped, 2)
  assert.deepEqual(report.skippedReasons, { link: 2, permission: 0, device: 0, limit: 0, other: 0 })
  assert.equal(report.partial, true)
  assert.equal(report.incomplete, false)
  assert.equal(report.treeTrimmed, false)
  assert.equal(report.name, home.split('/').pop())
  assert.ok(report.allocated >= 0)
  assert.ok(Array.isArray(report.tree.children))
  assert.ok(report.largest.every((entry) => !entry.path.startsWith('/') && !entry.path.includes('outside')))
  assert.equal(report.largest.some((entry) => entry.path === 'profiles/web/node_modules/pkg/blob-a'), false)
  assert.equal(report.largest.find((entry) => entry.path === '.pnpm-store/v11/files/blob-a').size, Buffer.byteLength(shared))
  assert.equal(JSON.stringify(report).includes(home), false)

  assert.deepEqual(report.categories.map((entry) => entry.name), ['plugins', 'store', 'sessions', 'backups', 'attachments', 'temp', 'pluginData', 'logs', 'other'])
  assert.equal(report.categories.reduce((sum, entry) => sum + entry.bytes, 0), report.bytes)
  assert.equal(report.categories.reduce((sum, entry) => sum + entry.files, 0), report.files)
  const category = Object.fromEntries(report.categories.map((entry) => [entry.name, entry]))
  assert.equal(category.store.bytes, Buffer.byteLength(shared))
  assert.equal(category.plugins.files, 3)
  assert.equal(category.sessions.files, 3)
  assert.equal(category.backups.files, 1)
  assert.equal(category.attachments.files, 1)
  assert.equal(category.temp.files, 3)
  assert.equal(category.logs.files, 3)
  assert.equal(category.other.files, 1)
  assert.equal(category.pluginData.files, 7)
  assert.deepEqual(category.pluginData.folders.find((folder) => folder.name === 'storages'), {
    name: 'storages',
    bytes: Buffer.byteLength('SSH'),
  })
  assert.deepEqual(category.pluginData.folders.find((folder) => folder.name === ''), {
    name: '',
    bytes: Buffer.byteLength('ROOTPLUGIN') + Buffer.byteLength('SKIN'),
  })
  for (const entry of report.categories) {
    assert.ok(entry.folders.length <= 10)
    assert.equal(entry.folders.reduce((sum, folder) => sum + folder.bytes, 0), entry.bytes)
  }
  assert.ok(report.disk === null || (Number.isFinite(report.disk.total) && report.disk.total >= report.disk.free && report.disk.free >= report.disk.available && report.disk.available >= 0))
})

test('system tree trimming is distinct from incomplete scans and budgets still report partial', async (t) => {
  const home = await tempRoot(t, 'dsh-system-wide-')
  for (let i = 0; i < 204; i += 1) {
    const dir = join(home, `dir-${String(i).padStart(3, '0')}`)
    await mkdir(dir)
    await writeFile(join(dir, 'file.txt'), 'x')
  }
  const report = await scanSystemSpace(home)
  assert.equal(report.files, 204)
  assert.equal(report.bytes, 204)
  assert.equal(report.tree.children.length, 200)
  assert.equal(report.treeTrimmed, true)
  assert.equal(report.incomplete, false)
  assert.equal(report.partial, true)
  assert.equal(report.skipped, 0)

  const budgetHome = await tempRoot(t, 'dsh-system-budget-')
  for (let i = 0; i < 20; i += 1) await writeFile(join(budgetHome, `file-${i}.txt`), 'x')
  const limited = await scanSystemSpace(budgetHome, undefined, { entryBudget: 5 })
  assert.equal(limited.files, 5)
  assert.equal(limited.bytes, 5)
  assert.equal(limited.incomplete, true)
  assert.equal(limited.treeTrimmed, false)
  assert.equal(limited.skippedReasons.limit, 1)
  assert.equal(limited.partial, true)
})

test('system scan rejects symlinked or missing roots', async (t) => {
  const root = await tempRoot(t, 'dsh-system-root-')
  const linked = join(root, 'linked')
  await symlink(join(root, 'missing-target'), linked)
  await assert.rejects(() => scanSystemSpace(linked), /system-scan-failed/)
  await assert.rejects(() => scanSystemSpace(join(root, 'does-not-exist')), /system-scan-failed/)
})

test('unavailable workspace registry and symlinked registered roots fail closed', async (t) => {
  const root = await tempRoot(t)
  const linkRoot = join(root, 'linked-root')
  await mkdir(join(root, 'real-root'))
  await symlink(join(root, 'real-root'), linkRoot)
  const routes = makeRoutes(t, [{ id: 'ws-link', path: linkRoot, title: 'Link' }])
  const listed = await routes['project-folders'].handle({})
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.value.folders, [])
  assert.equal(listed.value.partial, true)
  assert.equal((await routes['project-start'].handle({ id: 'anything' })).ok, false)

  const noRegistry = createProjectRoutes({
    ctx: createStrictContext({ services: { workspaceRegistry: undefined }, properties: { effect: () => () => {} } }),
    rpcFailure: (error) => ({ ok: false, error: { code: 'internal', message: error.message } }),
  })
  const none = await noRegistry['project-folders'].handle({})
  assert.deepEqual(none.value.folders, [])
  assert.equal(none.value.partial, true)
})

test('project scans acquire one coordinator budget, use its step/stat hooks and release once', async (t) => {
  const root = await tempRoot(t)
  await writeFile(join(root, 'a.txt'), 'a')
  await writeFile(join(root, 'b.txt'), 'b')
  let current = null
  const acquires = []
  let steps = 0
  let stats = 0
  let releases = 0
  const coordinator = {
    acquire(kind) {
      acquires.push(kind)
      if (current) return null
      const controller = new AbortController()
      const budget = {
        signal: controller.signal,
        async step() { steps += 1 },
        async stat(path) { stats += 1; return lstat(path) },
        cancel() { controller.abort(new Error('scan-cancelled')) },
        release() { releases += 1; if (current === budget) current = null },
      }
      current = budget
      return budget
    },
  }
  const routes = makeRoutes(t, [{ id: 'ws-1', path: root, title: 'Hooks' }], undefined, { coordinator })
  const token = (await routes['project-folders'].handle({})).value.folders[0].id
  const invalid = await routes['project-start'].handle({ id: 'not-a-token' })
  assert.equal(invalid.error.message, 'project-folder-unknown')
  assert.deepEqual(acquires, [])

  const started = await routes['project-start'].handle({ id: token })
  assert.equal(started.ok, true)
  assert.deepEqual(acquires, ['project'])
  const status = await waitDone(routes, started.value.jobId)
  assert.equal(status.state, 'done')
  assert.equal(steps, 2)
  assert.ok(stats >= 2)
  assert.equal(releases, 1)
})

test('project scan reports project-busy while a budget is active and cancels without early release', async (t) => {
  const root = await tempRoot(t)
  await writeFile(join(root, 'a.txt'), 'a')
  let current = null
  let releases = 0
  let releaseDone
  const released = new Promise((resolve) => { releaseDone = resolve })
  let startedStep
  const stepStarted = new Promise((resolve) => { startedStep = resolve })
  let openGate
  const gate = new Promise((resolve) => { openGate = resolve })
  const coordinator = {
    acquire() {
      if (current) return null
      const controller = new AbortController()
      const budget = {
        signal: controller.signal,
        async step() {
          startedStep()
          await gate
          controller.signal.throwIfAborted()
        },
        async stat(path) { return lstat(path) },
        cancel() { controller.abort(new Error('scan-cancelled')) },
        release() { releases += 1; if (current === budget) current = null; releaseDone() },
      }
      current = budget
      return budget
    },
  }
  const routes = makeRoutes(t, [{ id: 'ws-1', path: root, title: 'Cancel' }], undefined, { coordinator })
  const token = (await routes['project-folders'].handle({})).value.folders[0].id
  const first = await routes['project-start'].handle({ id: token })
  assert.equal(first.ok, true)
  await stepStarted
  const busy = await routes['project-start'].handle({ id: token })
  assert.equal(busy.ok, false)
  assert.equal(busy.error.message, 'project-busy')
  const cancelled = await routes['project-cancel'].handle({ jobId: first.value.jobId })
  assert.equal(cancelled.ok, true)
  assert.equal(releases, 0, 'cancelling must not release the slot before the walker exits')
  openGate()
  await released
  const status = await waitDone(routes, first.value.jobId)
  assert.equal(status.state, 'cancelled')
  assert.equal(releases, 1)
})

test('project scan marks coordinator timeout and entry-limit failures with their error codes', async (t) => {
  for (const reason of ['scan-timeout', 'scan-limit']) {
    const root = await tempRoot(t, `dsh-project-${reason}-`)
    await writeFile(join(root, 'a.txt'), 'a')
    let releases = 0
    const coordinator = {
      acquire() {
        const controller = new AbortController()
        return {
          signal: controller.signal,
          async step() { controller.abort(new Error(reason)); controller.signal.throwIfAborted() },
          async stat(path) { return lstat(path) },
          cancel() { controller.abort(new Error('scan-cancelled')) },
          release() { releases += 1 },
        }
      },
    }
    const routes = makeRoutes(t, [{ id: 'ws-1', path: root, title: 'Timeout' }], undefined, { coordinator })
    const token = (await routes['project-folders'].handle({})).value.folders[0].id
    const started = await routes['project-start'].handle({ id: token })
    const status = await waitDone(routes, started.value.jobId)
    assert.equal(status.state, 'failed')
    assert.equal(status.error, reason)
    assert.equal(status.report, undefined)
    assert.equal(releases, 1)
  }
})

test('project routes retain only the latest two completed reports', async (t) => {
  const root = await tempRoot(t)
  await writeFile(join(root, 'a.txt'), 'a')
  const routes = makeRoutes(t, [{ id: 'ws-1', path: root, title: 'Reports' }])
  const token = (await routes['project-folders'].handle({})).value.folders[0].id
  const ids = []
  for (let i = 0; i < 3; i += 1) {
    const started = await routes['project-start'].handle({ id: token })
    assert.equal(started.ok, true)
    const status = await waitDone(routes, started.value.jobId)
    assert.equal(status.state, 'done')
    ids.push(started.value.jobId)
  }
  assert.equal((await routes['project-status'].handle({ jobId: ids[0] })).error.message, 'project-job-unknown')
  assert.equal((await routes['project-status'].handle({ jobId: ids[1] })).value.state, 'done')
  assert.equal((await routes['project-status'].handle({ jobId: ids[2] })).value.state, 'done')
})

test('system scan accepts a supplied budget and uses its step/stat hooks', async (t) => {
  const home = await tempRoot(t, 'dsh-system-budget-hooks-')
  await writeFile(join(home, 'file.txt'), 'x')
  let steps = 0
  let stats = 0
  const controller = new AbortController()
  const budget = {
    signal: controller.signal,
    async step() { steps += 1 },
    async stat(path) { stats += 1; return lstat(path) },
    cancel() { controller.abort(new Error('scan-cancelled')) },
    release() {},
  }
  const report = await scanSystemSpace(home, undefined, { budget })
  assert.equal(report.files, 1)
  assert.equal(report.bytes, 1)
  assert.equal(steps, 1)
  assert.ok(stats >= 2)
})

test('system scan propagates coordinator timeout and cancellation', async (t) => {
  const home = await tempRoot(t, 'dsh-system-budget-abort-')
  await writeFile(join(home, 'file.txt'), 'x')
  for (const reason of ['scan-timeout', 'scan-cancelled', 'scan-limit']) {
    const controller = new AbortController()
    const budget = {
      signal: controller.signal,
      async step() { controller.abort(new Error(reason)); controller.signal.throwIfAborted() },
      async stat(path) { return lstat(path) },
      cancel() { controller.abort(new Error('scan-cancelled')) },
      release() {},
    }
    await assert.rejects(() => scanSystemSpace(home, undefined, { budget }), (error) => error.message === reason)
  }
})

test('transient ENOENT during system scan does not mark scan incomplete and project-folders sorts before truncating', async (t) => {
  const home = await tempRoot(t, 'dsh-enoent-')
  await writeFile(join(home, 'keep.txt'), 'hello')
  await writeFile(join(home, 'vanish.tmp'), 'bye')
  const budget = {
    signal: new AbortController().signal,
    async step() {},
    async stat(path) {
      if (path.endsWith('vanish.tmp')) {
        const err = new Error('ENOENT')
        err.code = 'ENOENT'
        throw err
      }
      return lstat(path)
    },
  }
  const report = await scanSystemSpace(home, undefined, { budget })
  assert.equal(report.incomplete, false)
  assert.equal(report.files, 1)
  assert.equal(report.bytes, 5)

  const wide = await tempRoot(t, 'dsh-wide-folders-')
  for (let i = 205; i >= 0; i -= 1) await mkdir(join(wide, `dir-${String(i).padStart(3, '0')}`))
  const routes = makeRoutes(t, [{ id: 'ws-wide', path: wide, title: 'Wide' }])
  const rootToken = (await routes['project-folders'].handle({})).value.folders[0].id
  const listed = (await routes['project-folders'].handle({ id: rootToken })).value
  assert.equal(listed.partial, true)
  assert.equal(listed.folders.length, 200)
  assert.equal(listed.folders[0].name, 'dir-000')
  assert.equal(listed.folders.at(-1).name, 'dir-199')
})
