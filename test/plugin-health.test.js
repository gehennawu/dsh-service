import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  PLUGIN_FIBER_STATE,
  collectPluginHealth,
  issueLevelOf,
  pluginCheckItem,
  restartPluginEntry,
} from '../plugin-health.js'

// 真机验证用：本机全局安装的 DSH 里带着官方 @deepseek-ai/cordis。解析不到就 skip，
// 绝不拿自造替身冒充真实 Cordis（替身无法证明 pending fiber 的真实字段形状）。
async function loadInstalledCordis() {
  const anchors = []
  if (process.env.DSH_INSTALL_PATH) anchors.push(join(process.env.DSH_INSTALL_PATH, 'package.json'))
  const globalNodeModules = join(dirname(dirname(process.execPath)), 'lib', 'node_modules')
  anchors.push(join(globalNodeModules, '@deepseek-ai', 'dsh', 'package.json'))
  for (const anchor of anchors) {
    try {
      const entry = createRequire(anchor).resolve('@deepseek-ai/cordis')
      return await import(pathToFileURL(entry).href)
    } catch (_) {
      // try the next anchor
    }
  }
  return undefined
}

const INSTALLED_CORDIS = await loadInstalledCordis()

function createFakeCtx(loader) {
  return {
    get(service) {
      return service === 'loader' ? loader : undefined
    },
  }
}

function createFakeEntry({ id, name, group = false, disabled = false, state = null, inject = {}, store = null, error = null, restart = async () => {}, fiber: fiberProps = {} }) {
  return {
    id,
    disabled,
    options: { name, group },
    fiber: state === null ? undefined : {
      state,
      inject,
      store,
      _error: error,
      async restart() { return restart() },
      ...fiberProps,
    },
  }
}

test('issueLevelOf maps explicit plugin phases, including disposed and unknown', () => {
  assert.equal(issueLevelOf('failed'), 'error')
  assert.equal(issueLevelOf('pending'), 'warning')
  assert.equal(issueLevelOf('loading'), 'warning')
  assert.equal(issueLevelOf('unloading'), 'warning')
  assert.equal(issueLevelOf('disposed'), 'info')
  assert.equal(issueLevelOf('unknown'), 'info')
  assert.equal(issueLevelOf('active'), null)
  assert.equal(issueLevelOf('disabled'), null)
  assert.equal(issueLevelOf(undefined), null)
})

test('collectPluginHealth applies a startup grace period to pending and loading entries', async () => {
  const loader = {
    entries: () => [
      { id: 'fresh-pending', options: { name: 'pkg-fresh-pending' }, fiber: { state: PLUGIN_FIBER_STATE.PENDING, inject: {}, store: {} } },
      { id: 'old-loading', options: { name: 'pkg-old-loading' }, fiber: { state: PLUGIN_FIBER_STATE.LOADING, inject: {}, store: {} } },
      { id: 'old-pending', options: { name: 'pkg-old-pending' }, fiber: { state: PLUGIN_FIBER_STATE.PENDING, inject: {}, store: {} } },
    ],
  }
  const fresh = await collectPluginHealth(createFakeCtx(loader), { now: 1000, startupGraceMs: 5000, ageOf: (entry) => entry.id === 'fresh-pending' ? 1000 : 10000 })
  assert.equal(fresh.total, 3)
  assert.deepEqual(fresh.issues.map((issue) => issue.entryId), ['old-loading', 'old-pending'])
  const noGrace = await collectPluginHealth(createFakeCtx(loader), { now: 1000, startupGraceMs: 0, ageOf: () => 1000 })
  assert.deepEqual(noGrace.issues.map((issue) => issue.entryId), ['fresh-pending', 'old-loading', 'old-pending'])
})

test('collectPluginHealth exposes disposed and unknown states and sanitizes failure details', async () => {
  const secret = 'sk-live-abcdefghijklmnopqrstuvwxyz0123456789'
  const loader = {
    entries: () => [
      createFakeEntry({ id: 'disposed', name: 'pkg-disposed', state: PLUGIN_FIBER_STATE.DISPOSED }),
      createFakeEntry({ id: 'unknown', name: 'pkg-unknown', state: 99 }),
      createFakeEntry({ id: 'failed', name: 'pkg-failed', state: PLUGIN_FIBER_STATE.FAILED, error: new Error(`request failed url=https://user:${secret}@example.test/token path=/home/node/.dsh/${secret}`) }),
    ],
  }
  const report = await collectPluginHealth(createFakeCtx(loader), { now: Date.now(), startupGraceMs: 0 })
  assert.deepEqual(report.issues.map(({ entryId, phase }) => ({ entryId, phase })), [
    { entryId: 'disposed', phase: 'disposed' },
    { entryId: 'unknown', phase: 'unknown' },
    { entryId: 'failed', phase: 'failed' },
  ])
  const failure = report.issues.find((issue) => issue.entryId === 'failed')
  assert.ok(failure.error.length <= 4096)
  assert.doesNotMatch(failure.error, new RegExp(secret))
  assert.doesNotMatch(failure.error, /\/home\/node\/\.dsh/)
  assert.match(failure.error, /<redacted-path>/)
})

test('collectPluginHealth reports only abnormal enabled plugins and total counts', async () => {
  const loader = {
    ctx: { baseUrl: 'file:///home/node/.dsh/profiles/web/' },
    entries() {
      return [
        createFakeEntry({ id: 'group-root', name: 'group', group: true }),
        createFakeEntry({ id: 'ok-official', name: '@deepseek-ai/dsh-llm', state: PLUGIN_FIBER_STATE.ACTIVE }),
        createFakeEntry({ id: 'ok-custom', name: 'dsh-dream-skin', state: PLUGIN_FIBER_STATE.ACTIVE, inject: { tools: null }, store: { tools: {} } }),
        createFakeEntry({ id: 'failed', name: 'dshmarket', state: PLUGIN_FIBER_STATE.FAILED, inject: {}, store: null, error: new Error('boom: bad config') }),
        createFakeEntry({ id: 'pending', name: '@scope/pending', state: PLUGIN_FIBER_STATE.PENDING, inject: { settings: null, credentials: null }, store: { credentials: {} } }),
        createFakeEntry({ id: 'loading', name: 'pkg-loading', state: PLUGIN_FIBER_STATE.LOADING, inject: {}, store: {} }),
        createFakeEntry({ id: 'unloading', name: 'pkg-unload', state: PLUGIN_FIBER_STATE.UNLOADING, inject: {}, store: {} }),
        createFakeEntry({ id: 'disposed', name: 'pkg-disposed', state: PLUGIN_FIBER_STATE.DISPOSED }),
        createFakeEntry({ id: 'unknown', name: 'pkg-unknown', state: 99 }),
        createFakeEntry({ id: 'off-official', name: '@deepseek-ai/dsh-tool-fs', disabled: true }),
        createFakeEntry({ id: 'off-custom', name: 'dsh-off', disabled: true, state: PLUGIN_FIBER_STATE.FAILED, error: new Error('should not surface') }),
        createFakeEntry({ id: 'nofiber', name: 'pkg-nofiber' }),
      ]
    },
  }
  const report = await collectPluginHealth(createFakeCtx(loader), { startupGraceMs: 0 })
  assert.equal(report.available, true)
  // 停用条目（无论内置/自定义）不进总统计；group 跳过；active 不出现在 issues。
  assert.equal(report.total, 9)
  const byId = new Map(report.issues.map((issue) => [issue.entryId, issue]))
  assert.equal(report.issues.length, 7)
  assert.deepEqual(byId.get('failed'), { entryId: 'failed', moduleName: 'dshmarket', phase: 'failed', error: 'boom: bad config' })
  assert.deepEqual(byId.get('pending'), { entryId: 'pending', moduleName: '@scope/pending', phase: 'pending', missingDeps: ['settings'] })
  assert.equal(byId.get('loading').phase, 'loading')
  assert.equal(byId.get('unloading').phase, 'unloading')
  assert.equal(byId.get('disposed').phase, 'disposed')
  assert.equal(byId.get('unknown').phase, 'unknown')
  assert.deepEqual(byId.get('nofiber'), { entryId: 'nofiber', moduleName: 'pkg-nofiber', phase: 'loading' }, 'enabled entry without a fiber counts as loading')
  assert.equal(byId.has('ok-official'), false)
  assert.equal(byId.has('ok-custom'), false)
  assert.equal(byId.has('off-custom'), false, 'a failed fiber on a disabled entry is not an issue')
})

// 快照存在时保留 committed / 旧 store 兼容路径；真正 pending 尚未产生 committed，
// 无快照路径由下面的 fiber.ctx.get 与真实 Cordis 回归另行覆盖。
test('collectPluginHealth reads committed implementations on hosts that split Fiber.store', async () => {
  const loader = {
    entries: () => [
      { id: 'new-host-pending', options: { name: 'pkg-new' }, fiber: { state: PLUGIN_FIBER_STATE.PENDING, inject: { settings: null, credentials: null }, committed: { credentials: {} } } },
      { id: 'old-host-pending', options: { name: 'pkg-old' }, fiber: { state: PLUGIN_FIBER_STATE.PENDING, inject: { settings: null, credentials: null }, store: { credentials: {} } } },
    ],
  }
  const report = await collectPluginHealth(createFakeCtx(loader), { startupGraceMs: 0 })
  const byId = new Map(report.issues.map((issue) => [issue.entryId, issue]))
  assert.deepEqual(byId.get('new-host-pending').missingDeps, ['settings'], 'committed supplies credentials; settings stays missing')
  assert.deepEqual(byId.get('old-host-pending').missingDeps, ['settings'], 'the legacy store field still answers on old hosts')
})

// 0.2.2-alpha.3 真机复现（Cordis 4.0.6-alpha.2）：真正等待依赖的 pending fiber 上
// `committed` 仍是 undefined——它只在依赖齐全后进入 `_reload` 时才被赋值——旧 `store`
// 字段也已删除，已满足的依赖只留在私有 `_store`。盲读公开快照会把全部 inject 键误报成
// 缺失；公开判据是 fiber 自己上下文的 `ctx.get(name)`（Cordis 文档语义：按该 context 的
// isolate 解析服务实现，不需要 inject 声明，默认只认 provider 已 ACTIVE 的实现）。
test('collectPluginHealth resolves pending dependencies through the public fiber context when no snapshot exists', async () => {
  const loader = {
    entries: () => [{
      id: 'real-pending',
      options: { name: 'pkg-real' },
      fiber: {
        state: PLUGIN_FIBER_STATE.PENDING,
        inject: { settings: null, credentials: null },
        committed: undefined,
        store: undefined,
        ctx: { get: (name) => (name === 'credentials' ? { impl: true } : undefined) },
      },
    }],
  }
  const pluginCtx = { get(name) {
    if (name === 'loader') return loader
    throw new Error('dependency lookup must use the target fiber context, not the diagnostics context')
  } }
  const report = await collectPluginHealth(pluginCtx, { startupGraceMs: 0 })
  assert.deepEqual(report.issues, [
    { entryId: 'real-pending', moduleName: 'pkg-real', phase: 'pending', missingDeps: ['settings'] },
  ], 'credentials is satisfied; only settings may be named missing')
})

// `false`/`0` 等服务值同样是「已提供」：缺失判定只认「解析结果为 undefined」，
// 不能按真假值判断，否则会把提供了 0/false 的服务误报成缺失。
test('collectPluginHealth counts falsy service values as present', async () => {
  const loader = {
    entries: () => [{
      id: 'falsy-pending',
      options: { name: 'pkg-falsy' },
      fiber: {
        state: PLUGIN_FIBER_STATE.PENDING,
        inject: { zero: null, disabledFlag: null, absent: null },
        ctx: { get: (name) => ({ zero: 0, disabledFlag: false })[name] },
      },
    }],
  }
  const report = await collectPluginHealth(createFakeCtx(loader), { startupGraceMs: 0 })
  assert.deepEqual(report.issues, [
    { entryId: 'falsy-pending', moduleName: 'pkg-falsy', phase: 'pending', missingDeps: ['absent'] },
  ])
})

// 读不到可靠证据时宁可不点名缺失依赖，也不伪报：
//   - 没有 fiber 上下文（老/异形宿主）⇒ 无从判断；
//   - 公开 get 抛错 ⇒ 判断不可信；
//   - 服务都提供了、fiber 却仍 pending ⇒ provider 的可用性谓词（ctx.provide 第三个参数
//     check）不满足，公开 get 看不到该谓词，无法确定谁在拖住 fiber。
test('collectPluginHealth never fabricates missing dependency names when availability is unreadable or gated', async () => {
  const loader = {
    entries: () => [
      { id: 'no-context', options: { name: 'pkg-noctx' }, fiber: { state: PLUGIN_FIBER_STATE.PENDING, inject: { settings: null } } },
      {
        id: 'throwing-context',
        options: { name: 'pkg-throwing' },
        fiber: { state: PLUGIN_FIBER_STATE.PENDING, inject: { settings: null }, ctx: { get() { throw new Error('reflect unavailable') } } },
      },
      {
        id: 'gated-services',
        options: { name: 'pkg-gated' },
        fiber: { state: PLUGIN_FIBER_STATE.PENDING, inject: { settings: null, credentials: null }, ctx: { get: () => ({ provided: true }) } },
      },
    ],
  }
  const report = await collectPluginHealth(createFakeCtx(loader), { startupGraceMs: 0 })
  assert.deepEqual(report.issues, [
    { entryId: 'no-context', moduleName: 'pkg-noctx', phase: 'pending' },
    { entryId: 'throwing-context', moduleName: 'pkg-throwing', phase: 'pending' },
    { entryId: 'gated-services', moduleName: 'pkg-gated', phase: 'pending' },
  ])
  for (const issue of report.issues) assert.equal('missingDeps' in issue, false, `${issue.entryId} must not carry invented names`)
})

// 公开快照存在时它是权威证据（pending 阶段只有老宿主的 store 会存在），不再去问
// fiber 上下文——避免两条证据打架时给出不一致的结论。
test('collectPluginHealth keeps a present committed/store snapshot authoritative', async () => {
  const loader = {
    entries: () => [{
      id: 'snapshot-pending',
      options: { name: 'pkg-snapshot' },
      fiber: {
        state: PLUGIN_FIBER_STATE.PENDING,
        inject: { settings: null, credentials: null },
        store: { credentials: {} },
        ctx: { get() { throw new Error('the snapshot must answer first') } },
      },
    }],
  }
  const report = await collectPluginHealth(createFakeCtx(loader), { startupGraceMs: 0 })
  assert.deepEqual(report.issues, [
    { entryId: 'snapshot-pending', moduleName: 'pkg-snapshot', phase: 'pending', missingDeps: ['settings'] },
  ])
})

// 真机验证：用本机安装的官方 Cordis 起一个真的等待依赖的 fiber，确认线上形状就是
// 「committed / store 都没有、已满足依赖只在 _store」，且体检给出正确的单条缺失名。
// 其中 `zero` 以 0 提供服务，用来证明真机路径上 falsy 服务值也算已满足。
test('collectPluginHealth matches a real pending fiber built by the installed Cordis', { skip: INSTALLED_CORDIS ? false : 'no installed @deepseek-ai/cordis found' }, async () => {
  const { Context } = INSTALLED_CORDIS
  const ctx = new Context()
  const provider = ctx.plugin({
    name: 'health-fixture-provider',
    apply(c) {
      c.provide('alpha', { ok: true })
      c.provide('zero', 0)
    },
  })
  const pending = ctx.plugin({ name: 'health-fixture-pending', inject: { alpha: null, zero: null, beta: null }, apply() {} })
  try {
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(pending.state, PLUGIN_FIBER_STATE.PENDING, 'the fixture fiber must really be waiting for beta')
    if ('committed' in pending) {
      // 新版宿主（store 已拆成 committed/provisions）上复现缺陷成因；
      // 更高版 Cordis 已进一步移除私有 `_store`，仅在该私有字段仍存在时做形状校验。
      assert.equal(pending.committed, undefined, 'committed is only assigned once all deps are satisfied')
      assert.equal(pending.store, undefined, 'the legacy store field is gone on this host')
      if (pending._store && typeof pending._store === 'object') {
        assert.deepEqual(Object.keys(pending._store), ['alpha', 'zero'], 'satisfied dependencies only live in the private _store')
      }
    }
    const loader = {
      entries: () => [{ id: 'real-pending', options: { name: '@fixture/real-pending' }, disabled: false, fiber: pending }],
    }
    const report = await collectPluginHealth(createFakeCtx(loader), { startupGraceMs: 0 })
    assert.deepEqual(report.issues, [
      { entryId: 'real-pending', moduleName: '@fixture/real-pending', phase: 'pending', missingDeps: ['beta'] },
    ])
  } finally {
    await pending.dispose()
    await provider.dispose()
  }
})

// 源码复核（Cordis 4.0.6-alpha.2）：inject Dict 的键值只是传给 provider 服务的 intercept
// 配置（`Inject.resolve` 原样保留），`Fiber._refresh` 对全部键判缺 ⇒ 插件自写的
// `required: false` 不是可选依赖契约，真机上照样把 fiber 卡在 pending。故体检不做该过滤，
// 缺失名照常上报。
test('the installed Cordis has no optional-inject contract, so required:false still blocks and is reported', { skip: INSTALLED_CORDIS ? false : 'no installed @deepseek-ai/cordis found' }, async () => {
  const { Context, Inject } = INSTALLED_CORDIS
  const resolved = Inject.resolve({ alpha: { required: false } })
  assert.deepEqual({ ...resolved }, { alpha: { required: false } }, 'the value survives normalize as intercept config')
  const ctx = new Context()
  const fiber = ctx.plugin({ name: 'health-fixture-required-flag', inject: { alpha: { required: false } }, apply() {} })
  try {
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(fiber.state, PLUGIN_FIBER_STATE.PENDING, 'a missing service still blocks despite required:false')
    const loader = {
      entries: () => [{ id: 'required-flag', options: { name: '@fixture/required-flag' }, disabled: false, fiber }],
    }
    const report = await collectPluginHealth(createFakeCtx(loader), { startupGraceMs: 0 })
    assert.deepEqual(report.issues, [
      { entryId: 'required-flag', moduleName: '@fixture/required-flag', phase: 'pending', missingDeps: ['alpha'] },
    ])
  } finally {
    await fiber.dispose()
  }
})

test('collectPluginHealth degrades when the loader service is absent', async () => {
  const report = await collectPluginHealth(createFakeCtx(undefined))
  assert.deepEqual(report, { available: false, total: 0, issues: [] })
})

test('pluginCheckItem aggregates failed, startup, and informational state counts', () => {
  const report = {
    available: true,
    total: 6,
    issues: [
      { entryId: 'a', phase: 'failed' },
      { entryId: 'b', phase: 'pending' },
      { entryId: 'c', phase: 'loading' },
      { entryId: 'd', phase: 'disposed' },
      { entryId: 'e', phase: 'unknown' },
    ],
  }
  assert.deepEqual(pluginCheckItem(report), { id: 'plugins', status: 'error', detail: '6:1:2:2' })
  assert.deepEqual(pluginCheckItem({ total: 3, issues: [{ entryId: 'b', phase: 'pending' }] }), { id: 'plugins', status: 'warning', detail: '3:0:1:0' })
  assert.deepEqual(pluginCheckItem({ total: 2, issues: [{ entryId: 'b', phase: 'disposed' }] }), { id: 'plugins', status: 'info', detail: '2:0:0:1' })
  assert.deepEqual(pluginCheckItem({ total: 5, issues: [] }), { id: 'plugins', status: 'ok', detail: '5:0:0:0' }, 'disabled entries are not part of the counts')
})

test('restartPluginEntry only restarts failed fibers of listed entries', async () => {
  const restarted = []
  const loader = {
    entries() {
      return [
        createFakeEntry({ id: 'g', name: 'group', group: true, state: PLUGIN_FIBER_STATE.FAILED }),
        createFakeEntry({ id: 'ok', name: 'pkg-ok', state: PLUGIN_FIBER_STATE.ACTIVE }),
        createFakeEntry({ id: 'broken', name: 'pkg-broken', state: PLUGIN_FIBER_STATE.FAILED, error: new Error('x'), restart: async () => { restarted.push('broken') } }),
        createFakeEntry({ id: 'disabled', name: 'pkg-off', disabled: true, state: PLUGIN_FIBER_STATE.FAILED }),
        createFakeEntry({ id: 'empty', name: 'pkg-empty' }),
      ]
    },
  }
  assert.deepEqual(await restartPluginEntry(createFakeCtx(undefined), 'broken'), { ok: false, code: 'loader-unavailable' })
  assert.deepEqual(await restartPluginEntry(createFakeCtx(loader), 'nope'), { ok: false, code: 'unknown-plugin' })
  assert.deepEqual(await restartPluginEntry(createFakeCtx(loader), 42), { ok: false, code: 'unknown-plugin' })
  assert.deepEqual(await restartPluginEntry(createFakeCtx(loader), 'g'), { ok: false, code: 'unknown-plugin' }, 'group entries are not restart targets')
  assert.deepEqual(await restartPluginEntry(createFakeCtx(loader), 'disabled'), { ok: false, code: 'plugin-disabled' })
  assert.deepEqual(await restartPluginEntry(createFakeCtx(loader), 'ok'), { ok: false, code: 'not-failed' })
  assert.deepEqual(await restartPluginEntry(createFakeCtx(loader), 'empty'), { ok: false, code: 'not-failed' })
  assert.deepEqual(await restartPluginEntry(createFakeCtx(loader), 'broken'), { ok: true })
  assert.deepEqual(restarted, ['broken'])
})

test('restartPluginEntry surfaces a still-failing reload as restart-failed', async () => {
  const loader = {
    entries() {
      return [createFakeEntry({ id: 'broken', name: 'pkg-broken', state: PLUGIN_FIBER_STATE.FAILED, error: new Error('old'), restart: async () => { throw new Error('still broken') } })]
    },
  }
  const result = await restartPluginEntry(createFakeCtx(loader), 'broken')
  assert.deepEqual(result, { ok: false, code: 'restart-failed', error: 'still broken' })
})

// DSH 0.2.2-alpha.3（Cordis 4.0.6-alpha.2）起 `Fiber._setEpoch` 对带 `_error` 的 fiber
// 直接 return，`restart()` 对 failed fiber 成为静默 no-op——旧调用会假报成功。新 Loader
// 根树带 `commit()`，恢复必须走 `fiber.update(raw config)`（noSave 抑制持久化通知）。
test('restartPluginEntry recovers failed fibers through fiber.update on hosts with a committing loader', async () => {
  const updates = []
  const restarted = []
  const loader = {
    commit() {},
    entries() {
      return [
        createFakeEntry({
          id: 'broken',
          name: 'pkg-broken',
          state: PLUGIN_FIBER_STATE.FAILED,
          error: new Error('stale'),
          restart: async () => { restarted.push('broken') },
          fiber: { config: { keep: 1 }, ctx: { fiber: { async update(config, noSave) { updates.push([config, noSave]) } } } },
        }),
      ]
    },
  }
  assert.deepEqual(await restartPluginEntry(createFakeCtx(loader), 'broken'), { ok: true })
  assert.deepEqual(updates, [[{ keep: 1 }, true]], 'must update with the raw config and noSave=true')
  assert.deepEqual(restarted, [], 'restart() is a silent no-op on failed fibers here and must not be used')
})

test('restartPluginEntry surfaces a failing update on the new host as restart-failed', async () => {
  const loader = {
    commit() {},
    entries() {
      return [createFakeEntry({
        id: 'broken',
        name: 'pkg-broken',
        state: PLUGIN_FIBER_STATE.FAILED,
        error: new Error('old'),
        fiber: { config: undefined, ctx: { fiber: { async update() { throw new Error('still broken') } } } },
      })]
    },
  }
  const result = await restartPluginEntry(createFakeCtx(loader), 'broken')
  assert.deepEqual(result, { ok: false, code: 'restart-failed', error: 'still broken' })
})

test('restartPluginEntry refuses to fake success when the new host lacks a usable fiber', async () => {
  const loader = {
    commit() {},
    entries() {
      return [createFakeEntry({ id: 'broken', name: 'pkg-broken', state: PLUGIN_FIBER_STATE.FAILED, error: new Error('x') })]
    },
  }
  const result = await restartPluginEntry(createFakeCtx(loader), 'broken')
  assert.equal(result.ok, false)
  assert.equal(result.code, 'restart-failed')
  assert.match(result.error, /fiber\.update unavailable/)
})