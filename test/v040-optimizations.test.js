import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { collectUpgradeSafetyNotices, STORAGE_FILES } from '../backup-integrity.js'
import { collectCompatSelfCheck, detectInstallSource, detectTimerService, readBuildMeta, VERIFIED_DSH_BASELINE } from '../compat-self-check.js'
import plugin from '../index.js'
import { detectPreferredRequestEventMode, listenRequestFailure } from '../request-failure.js'
import { evaluateHostCompat, extractPluginContract, runHostCompatCheck } from '../scripts/check-host-compat.mjs'
import { readClientSource } from '../scripts/client-source.mjs'

const execFileAsync = promisify(execFile)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function createHost(t, { dshHome, featureConfig, services = new Map() }) {
  const previous = process.env.DSH_HOME
  const previousRuntimeEnv = process.env.DSH_SERVICE_RUNTIME_ENV
  process.env.DSH_HOME = dshHome
  process.env.DSH_SERVICE_RUNTIME_ENV = 'manual'
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    if (previousRuntimeEnv === undefined) delete process.env.DSH_SERVICE_RUNTIME_ENV
    else process.env.DSH_SERVICE_RUNTIME_ENV = previousRuntimeEnv
  })
  const handlers = []
  const disposers = []
  const timers = new Set()
  const subprocess = {
    resolveExecutable: async (cmd) => (cmd === 'tar' ? '/usr/bin/tar' : cmd),
    spawn: ({ argv, cwd }) => {
      let stderrText = ''
      const done = execFileAsync(argv[0], argv.slice(1), { cwd, encoding: 'utf8' })
        .then(({ stderr }) => { stderrText = stderr || ''; return { exitCode: 0, signal: null } })
        .catch((err) => { stderrText = err.stderr || err.message || ''; return { exitCode: typeof err.code === 'number' ? err.code : 1, signal: null } })
      return {
        done,
        collected: { stderr: { readFrom: () => ({ text: stderrText }) } },
      }
    },
  }
  const registered = new Map([
    ['workspaceRegistry', { list: () => [] }],
    ['std:timer', {
      timeout: (fn, ms) => { const h = setTimeout(() => { timers.delete(h); fn() }, ms); timers.add(h); return () => { clearTimeout(h); timers.delete(h) } },
      interval: (fn, ms) => { const h = setInterval(fn, ms); timers.add(h); return () => { clearInterval(h); timers.delete(h) } },
    }],
    ['subprocess', subprocess],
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
    handler: (endpoint, payload) => rpc.handler(endpoint, payload),
    dispose: () => {
      for (const h of timers) clearTimeout(h)
      timers.clear()
      for (const dispose of disposers.splice(0).reverse()) dispose()
    },
  }
}

// ── P1-1: 备份范围与升级回滚保障 ─────────────────────────────────────────────

test('P1-1: backup-estimate and backup-create support allowlisted optional storages and atomic restore', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-p1-backup-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
  await mkdir(join(dshHome, 'storages'), { recursive: true })
  await writeFile(join(dshHome, 'settings.yaml'), 'theme: dark\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), JSON.stringify({ name: 'web-profile', dependencies: {} }))
  await writeFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), 'plugins: []\n')
  await writeFile(join(dshHome, 'storages', 'workspace.json'), JSON.stringify({ unit: { name: 'workspace', version: 3 }, tables: { ws: [{ id: 'w1' }] } }))
  await writeFile(join(dshHome, 'storages', 'schedule.json'), JSON.stringify({ unit: { name: 'schedule', version: 3 }, tables: { jobs: [{ id: 'j1' }] } }))
  await writeFile(join(dshHome, 'storages', 'session_projcache.json'), JSON.stringify({ cache: true }))

  const host = createHost(t, { dshHome })
  t.after(() => host.dispose())

  // 默认 list 返回 storageMeta，显示 v3 与排除项数量
  const listed = await host.handler('backup-list', {})
  assert.equal(listed.ok, true)
  assert.equal(listed.value.storageMeta.optional.workspace.version, 3)
  assert.equal(listed.value.storageMeta.optional.schedule.version, 3)
  assert.equal(listed.value.storageMeta.excludedCount, 1)

  // estimate 选中可选 storages
  const est = await host.handler('backup-estimate', { includeStorages: { workspace: true, schedule: true } })
  assert.equal(est.ok, true)
  assert.equal(est.value.sections.storages.files, 2)
  assert.ok(est.value.sections.storages.bytes > 0)
  assert.ok(est.value.coverage.included.includes('storages/workspace.json'))
  assert.ok(est.value.coverage.included.includes('storages/schedule.json'))

  // 创建 v3 备份（含 workspace.json 与 schedule.json，排除缓存）
  const created = await host.handler('backup-create', { includeStorages: { workspace: true, schedule: true } })
  assert.equal(created.ok, true, JSON.stringify(created.error))
  const item = created.value.item
  assert.ok(item?.id)

  const inspected = await host.handler('backup-inspect', { id: item.id })
  assert.equal(inspected.ok, true)
  assert.equal(inspected.value.validForRestore, true)
  assert.equal(inspected.value.archiveFormat, 'v3')
  assert.deepEqual(inspected.value.sections.storages.files.map((f) => f.name), ['schedule.json', 'workspace.json'])
  assert.equal(inspected.value.metadata.storageVersions.workspace, 3)
  assert.deepEqual(inspected.value.metadata.includedStorages, ['workspace.json', 'schedule.json'])

  // 篡改本地 storages/workspace.json，然后做两段式恢复
  await writeFile(join(dshHome, 'storages', 'workspace.json'), JSON.stringify({ unit: { name: 'workspace', version: 3 }, tables: { ws: [] } }))
  const prepared = await host.handler('backup-restore-prepare', { id: item.id })
  assert.equal(prepared.ok, true, JSON.stringify(prepared.error))
  assert.deepEqual(prepared.value.targets.storages.replace, ['schedule.json', 'workspace.json'])
  assert.ok(prepared.value.consequences.includes('storages-replaced'))
  assert.equal(prepared.value.diff.storages.counts.replaced, 2)

  const committed = await host.handler('backup-restore-commit', { planId: prepared.value.planId })
  assert.equal(committed.ok, true, JSON.stringify(committed.error))
  const restoredWs = JSON.parse(await readFile(join(dshHome, 'storages', 'workspace.json'), 'utf8'))
  assert.deepEqual(restoredWs.tables.ws, [{ id: 'w1' }])
  // 排除的缓存文件不被触碰或删除
  const untouchedCache = JSON.parse(await readFile(join(dshHome, 'storages', 'session_projcache.json'), 'utf8'))
  assert.equal(untouchedCache.cache, true)
})

test('P1-1: upgrade safety notices flag missing storages, version downgrade and storage schema mismatch', () => {
  const notices = collectUpgradeSafetyNotices({
    dshVersion: '0.3.0-rc.5',
    sourceVersion: '0.4.0-rc.1',
    archiveStorages: [],
    metadataStorageVersions: { workspace: 3 },
    currentStorages: {
      present: true,
      excludedCount: 2,
      optional: {
        workspace: { present: true, bytes: 100, version: 2 },
        schedule: { present: true, bytes: 80, version: 2 },
      },
    },
  })
  const codes = notices.map((n) => n.code)
  assert.ok(codes.includes('storage-not-included'))
  assert.ok(codes.includes('version-downgrade-risk'))
  assert.ok(codes.includes('storage-version-mismatch'))
  assert.deepEqual(STORAGE_FILES, ['workspace.json', 'schedule.json'])
})

// ── P1-2: 移动端 CSS 零全局 body:has() ───────────────────────────────────────

test('P1-2: mobile and main-panel CSS eliminate global body:has(...) and dock :has(...)', async () => {
  const mobile = await readFile(resolve(root, 'src/client/mobile.js'), 'utf8')
  const mainPanel = await readFile(resolve(root, 'src/client/main-panel.js'), 'utf8')
  const apply = await readFile(resolve(root, 'src/client/apply.js'), 'utf8')
  assert.doesNotMatch(mobile, /body:has\(/, 'mobile.js must not contain global body:has(...)')
  assert.doesNotMatch(mainPanel, /body:has\(/, 'main-panel.js must not contain global body:has(...)')
  assert.doesNotMatch(apply, /uV2eYG_dock"\]:has\(/, 'apply.js must use data-dshsvc-subagent-dock instead of :has(...)')
})

// ── P1-3: 插件兼容性自诊断 ───────────────────────────────────────────────────

test('checkout HEAD supersedes stale package metadata only in a checkout', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'build-id-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'build-meta.json'), JSON.stringify({ buildId: '1234567890' }))
  assert.equal(readBuildMeta(dir).buildId, '1234567890')
  await mkdir(join(dir, '.git'))
  await writeFile(join(dir, '.git', 'HEAD'), 'abcd'.repeat(10))
  assert.equal(readBuildMeta(dir).buildId, 'abcdabcdab')
})

test('P1-3: compat self-check detects build metadata, install source, timer service and exposes via RPC', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-p1-compat-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), JSON.stringify({
    dependencies: { '@gehennawu/dsh-service': 'link:/workspace/projects/dsh-service' },
  }))

  assert.equal(detectInstallSource({ dshHome, pluginRoot: root, activeProfile: 'web' }), 'link')
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), JSON.stringify({
    dependencies: { '@gehennawu/dsh-service': '^2.3.3' },
  }))
  assert.equal(detectInstallSource({ dshHome, pluginRoot: root, activeProfile: 'web' }), 'npm')

  assert.equal(detectTimerService({ get: (k) => (k === 'std:timer' ? {} : undefined) }), 'std:timer')
  assert.equal(detectTimerService({ get: (k) => (k === 'timer' ? {} : undefined) }), 'timer')
  assert.equal(detectTimerService({ get: () => undefined }), 'fallback')

  const meta = readBuildMeta(root)
  assert.equal(meta.verifiedBaseline, VERIFIED_DSH_BASELINE)

  const self = collectCompatSelfCheck({
    ctx: { get: (k) => (k === 'std:timer' ? {} : undefined) },
    dshHome,
    dshVersion: '0.4.0-rc.1',
    pluginVersion: '2.3.3',
    pluginRoot: root,
    requestEventMode: 'request-finish',
    storageMeta: { present: true, excludedCount: 1, optional: { workspace: { present: true, version: 3 }, schedule: { present: true, version: 3 } } },
  })
  assert.equal(self.timerService, 'std:timer')
  assert.equal(self.requestEventMode, 'request-finish')
  assert.equal(self.storageVersions.workspace, 3)
  assert.equal(self.backupCoverage, 'partial')
  assert.equal(self.status, 'ok')

  const host = createHost(t, { dshHome })
  t.after(() => host.dispose())
  const ver = await host.handler('version', {})
  assert.equal(ver.ok, true)
  assert.equal(ver.value.compat.verifiedBaseline, VERIFIED_DSH_BASELINE)
  const diag = await host.handler('diagnostics', {})
  assert.equal(diag.ok, true)
  assert.equal(diag.value.compat.verifiedBaseline, VERIFIED_DSH_BASELINE)
})

// ── P2-1: 官方供应商卡片额度摘要 ─────────────────────────────────────────────

test('P2-1: provider-card-quota fragment is ordered before apply.js and targets official model slots', async () => {
  const { files, source } = await readClientSource()
  const idx = files.indexOf('src/client/provider-card-quota.js')
  const applyIdx = files.indexOf('src/client/apply.js')
  assert.notEqual(idx, -1)
  assert.ok(idx < applyIdx)
  const contract = extractPluginContract(source)
  assert.ok(contract.slots.includes('settings.models.provider-card'))
  assert.ok(contract.slots.includes('settings.models.footer'))
  const frag = await readFile(resolve(root, 'src/client/provider-card-quota.js'), 'utf8')
  // 确保不主动触发上游 RPC，只读 quotaStore 缓存
  assert.doesNotMatch(frag, /rpcCall\s*\(/, 'provider-card-quota must only read cached quotaStore without issuing extra RPCs')
})

// ── P2-2 + P2-3: 宿主升级自动化兼容检查 ──────────────────────────────────────

test('P2-2/P2-3: host compat checker flags CSS stem drift, missing slots, and upper-bound engines.dsh', async () => {
  const { source } = await readClientSource()
  const contract = extractPluginContract(source)
  assert.ok(contract.stems.length >= 30)
  for (const stem of ['nArs4W_panelHidden', '_toBottomSlot', '_rail', '_older', '_close', '_mask', 'navList', 'navIcon', '_panelRow', '_newSession']) {
    assert.ok(contract.stems.includes(stem), stem)
  }
  assert.ok(!contract.stems.includes('Slot'))
  assert.ok(contract.slots.includes('settings.section'))

  const fakeArtifacts = {
    dshVersion: '0.4.0-rc.1',
    cssCorpus: contract.stems.join(' '),
    slotCatalogText: contract.slots.map((s) => `'${s}'`).join(' '),
    hostApiCatalogText: "'std:timer' 'sessionPersistence' 'workspaceRegistry' 'subagents' 'agent/request-finish'",
  }
  const okReport = evaluateHostCompat({ contract, artifacts: fakeArtifacts, pluginManifest: { engines: { dsh: '>=0.1.1-rc.2' } } })
  assert.equal(okReport.ok, true)

  // 模拟一个活跃词干漂移
  const drifted = evaluateHostCompat({
    contract,
    artifacts: { ...fakeArtifacts, cssCorpus: fakeArtifacts.cssCorpus.replaceAll('uV2eYG_row', '') },
    pluginManifest: { engines: { dsh: '>=0.1.1-rc.2' } },
  })
  assert.equal(drifted.ok, false)
  assert.deepEqual(drifted.stems.activeMissing, ['uV2eYG_row'])

  // 模拟一个活跃槽位消失
  const missingSlot = evaluateHostCompat({
    contract,
    artifacts: { ...fakeArtifacts, slotCatalogText: fakeArtifacts.slotCatalogText.replaceAll("'settings.models.provider-card'", '') },
    pluginManifest: { engines: { dsh: '>=0.1.1-rc.2' } },
  })
  assert.equal(missingSlot.ok, false)
  assert.deepEqual(missingSlot.slots.activeMissing, ['settings.models.provider-card'])

  // 模拟 engines.dsh 误加上界
  const capped = evaluateHostCompat({ contract, artifacts: fakeArtifacts, pluginManifest: { engines: { dsh: '>=0.1.1-rc.2 <0.5.0' } } })
  assert.equal(capped.ok, false)
  assert.equal(capped.openCeiling, false)

  // 若本机已安装 DSH，实测应全部通过
  const live = await runHostCompatCheck()
  if (!live.skipped) assert.equal(live.ok, true)
})

// ── P3: 新旧请求失败事件监听精简与去重 ───────────────────────────────────────

test('P3: listenRequestFailure deduplicates dual emissions, passes through normal finishes, and detaches both listeners', () => {
  assert.equal(detectPreferredRequestEventMode({ dshVersion: '0.4.0-rc.1' }), 'request-finish')
  assert.equal(detectPreferredRequestEventMode({ dshVersion: '0.3.0-rc.5' }), 'request-error')
  assert.equal(detectPreferredRequestEventMode({ ctx: { get: (k) => (k === 'std:timer' ? {} : undefined) } }), 'request-finish')
  assert.equal(detectPreferredRequestEventMode({}), 'dual')

  const makeScope = () => {
    const map = new Map()
    return {
      map,
      on(event, fn) {
        if (!map.has(event)) map.set(event, new Set())
        map.get(event).add(fn)
        return () => map.get(event)?.delete(fn)
      },
      fire(event, payload) {
        for (const fn of [...(map.get(event) ?? [])]) fn(payload, () => 'next')
      },
    }
  }

  // 1. 同一 (agent, failure) 对象双触发仅回调一次
  const s2 = makeScope()
  let hits = 0
  const stop2 = listenRequestFailure(s2, () => { hits += 1 })
  const agent = { id: 'a1' }
  const failure = { code: 'QUOTA', message: 'out' }
  s2.fire('agent/request-finish', { agent, config: { provider: 'p', model: 'm' }, reason: { kind: 'error', failure } })
  s2.fire('agent/request-error', { agent, provider: 'p', failure })
  assert.equal(hits, 1)
  stop2()

  // 2. 正常完成继续原链，清理候选但仍保留两个监听，直到显式销毁
  const s1 = makeScope()
  const cleared = []
  const stop1 = listenRequestFailure(s1, () => { assert.fail('正常完成不应触发失败处理') }, agent => cleared.push(agent))
  const agent2 = { id: 'a2' }
  let forwarded = 0
  s1.map.get('agent/request-finish')?.forEach(fn => fn(
    { agent: agent2, config: { provider: 'p', model: 'm' }, reason: { kind: 'stop' } },
    () => { forwarded += 1 },
  ))
  assert.deepEqual(cleared, [agent2])
  assert.equal(forwarded, 1)
  assert.equal(s1.map.get('agent/request-error')?.size, 1)
  stop1()
  assert.equal(s1.map.get('agent/request-error')?.size, 0)
  assert.equal(s1.map.get('agent/request-finish')?.size, 0)
  assert.doesNotThrow(() => stop1())
})
