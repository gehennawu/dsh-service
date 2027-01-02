import { createRenderer } from './client-renderer.js'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { MODEL_WRITE_SCOPES } from '../model-workbench-settings.js'
import {
  LEGACY_OVERVIEW_LAYOUT,
  legacyOverviewStorage,
  rpcError,
  chartTooltipText,
  openHealthPage,
  facadeReact,
  featureSettingsFactory,
  openSettingsShortcuts,
  stubPanelRpc,
  openQuotaCardConfig,
  createSkillsRpcFixture,
  baseSkillRenderer,
  sessionManagerRenderer,
  SESSION_LIST_VALUE,
  createSessionRpcMock,
  clickSessionRowAction,
  testSettingsNavRpc,
  MODELS3_SCHEMA,
  MODELS3_SNAPSHOT,
  MODELS3_OPEN_CPA,
  MODELS3_OPEN_BUILTIN,
  MODELS3_OPEN_RELAY2,
  models3Fixture,
  models3Calls,
  settle,
  openModelsPage,
  openModelsRoute,
  openModelsModel,
  nodeText,
  byAria,
  openMaxTokensHelp,
  labelCheckbox,
  latestRowButton,
  subtreeHas,
  deepFind,
  deepFindId,
  deepFindAria,
  deepText,
  deepLabelCheckbox,
  deepButton,
  idNode,
  openSessionManagerList,
  mainPanelLayout,
  MAIN_PANEL_SLOT_SPEC,
  mainPanelRpc,
  assertPlainModelName,
} from './helpers/client-test-helpers.js'

test('risky worktree archive previews consequences, cancels safely, and never shows cleanup status', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-archive-plan': payload => ({ ok: true, value: { planId: 'archive:' + payload.ids.join(','), expiresAt: Date.now() + 300000, requiresConfirmation: true, sessions: payload.ids.map(id => ({ id, cwd: '/workspace', worktree: 'candidate', worktreeCandidate: { path: '/candidate-checkout', branch: 'topic' } })) } }),
  }))
  await openSessionManagerList(renderer)
  await clickSessionRowAction(renderer, 'session-cold', 'archive')
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-archive-modal'), true)
  assert.match(renderer.text('settings.section'), /不是已确认的清理目录/)
  assert.match(renderer.text('settings.section'), /candidate-checkout.*topic/)
  assert.equal(renderer.findByTestId('sessions-archive-modal').props['aria-labelledby'], 'dshsvc-archive-title')
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive').length, 0)
  await renderer.findByTestId('sessions-archive-cancel').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-archive-modal'), false)
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive').length, 0)
  await clickSessionRowAction(renderer, 'session-cold', 'archive')
  await renderer.flush()
  await renderer.findByTestId('sessions-archive-confirm').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-tag-archived-session-cold'), true)
  assert.equal(renderer.hasTest('sessions-archive-results'), false, 'success only syncs the list')
  assert.equal(renderer.hasTest('sessions-archive-status-refresh'), false)
  assert.doesNotMatch(renderer.text('settings.section'), /清理状态|目录已移除|清理已安排|归档成功/)
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive').length, 1)
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive-status').length, 0)
})

test('verified hiding-only archive executes in one click and only syncs the list', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-archive-plan': payload => ({ ok: true, value: { planId: 'archive:' + payload.ids.join(','), expiresAt: Date.now() + 300000, requiresConfirmation: false, sessions: payload.ids.map(id => ({ id, title: 'Cold session', cwd: '/workspace/projects', worktree: 'none-recorded' })) } }),
  }))
  await openSessionManagerList(renderer)
  await clickSessionRowAction(renderer, 'session-cold', 'archive')
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-archive-modal'), false, 'hiding-only archive must not ask for a second confirmation')
  assert.deepEqual(calls.filter(call => call.endpoint === 'sessions-archive').map(call => call.payload), [{ planId: 'archive:session-cold', withoutConfirmation: true }])
  assert.equal(renderer.hasTest('sessions-tag-archived-session-cold'), true)
  assert.equal(renderer.hasTest('sessions-archive-results'), false)
  assert.equal(renderer.findByTestId('sessions-archive-announcement').props['aria-live'], 'polite')
  assert.match(renderer.findByTestId('sessions-archive-announcement').children.join(''), /1\/1/)
  assert.equal(renderer.hasTest('sessions-archive-status-refresh'), false)
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive-status').length, 0)
})

test('legacy archive plans without requiresConfirmation keep the confirmation modal', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-archive-plan': payload => ({ ok: true, value: { planId: 'archive:' + payload.ids.join(','), expiresAt: Date.now() + 300000, sessions: payload.ids.map(id => ({ id, cwd: '/workspace', worktree: 'unknown' })) } }),
  }))
  await openSessionManagerList(renderer)
  await clickSessionRowAction(renderer, 'session-cold', 'archive')
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-archive-modal'), true)
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive').length, 0)
})

test('one-click archive surfaces a Host rejection and never retries the write', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-archive-plan': payload => ({ ok: true, value: { planId: 'archive:' + payload.ids.join(','), expiresAt: Date.now() + 300000, requiresConfirmation: false, sessions: payload.ids.map(id => ({ id, title: 'Cold session', cwd: '/workspace/projects', worktree: 'none-recorded' })) } }),
    'sessions-archive': () => ({ ok: false, error: 'archive-confirmation-required' }),
  }))
  await openSessionManagerList(renderer)
  await clickSessionRowAction(renderer, 'session-cold', 'archive')
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-archive-modal'), false)
  assert.deepEqual(calls.filter(call => call.endpoint === 'sessions-archive').map(call => call.payload), [{ planId: 'archive:session-cold', withoutConfirmation: true }])
  assert.equal(renderer.hasTest('sessions-tag-archived-session-cold'), false)
  assert.match(renderer.text('settings.section'), /重新选择并确认/)
  assert.match(renderer.text('settings.section'), /不会自动重试/)
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive-status').length, 0)
  await renderer.flush()
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive').length, 1, 'a rejected auto attempt is never retried')
})

test('session archive never falls back to direct execution when preview is unsupported', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: endpoint => calls.push(endpoint),
    'sessions-archive-plan': () => ({ ok: false, error: 'unknown-endpoint' }),
  }))
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  await clickSessionRowAction(renderer, 'session-cold', 'archive')
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-archive-modal'), false)
  assert.match(renderer.text('settings.section'), /不回退直接归档/)
  assert.equal(calls.includes('sessions-archive'), false)
})

test('ambiguous one-click outcome is reconciled once by status and only syncs the list', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-archive-plan': payload => ({ ok: true, value: { planId: 'archive:' + payload.ids.join(','), expiresAt: Date.now() + 300000, requiresConfirmation: false, sessions: payload.ids.map(id => ({ id, title: 'Cold session', cwd: '/workspace/projects', worktree: 'none-recorded' })) } }),
    'sessions-archive': () => { throw new Error('connection lost') },
    'sessions-archive-status': payload => ({ ok: true, value: { items: payload.ids.map(id => ({ id, archived: true })) } }),
  }))
  await openSessionManagerList(renderer)
  await clickSessionRowAction(renderer, 'session-cold', 'archive')
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-tag-archived-session-cold'), true, 'read-only status confirms the archived state')
  assert.equal(renderer.hasTest('sessions-archive-results'), false, 'success only syncs the list')
  assert.equal(renderer.hasTest('sessions-archive-status-refresh'), false)
  assert.doesNotMatch(renderer.text('settings.section'), /结果待核实/)
  assert.deepEqual(calls.filter(call => call.endpoint === 'sessions-archive-status').map(call => call.payload.ids), [['session-cold']])
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive').length, 1, 'an unknown result is never re-submitted')
})

test('ambiguous one-click outcome stays actionable when status reconciliation fails', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-archive-plan': payload => ({ ok: true, value: { planId: 'archive:' + payload.ids.join(','), expiresAt: Date.now() + 300000, requiresConfirmation: false, sessions: payload.ids.map(id => ({ id, title: 'Cold session', cwd: '/workspace/projects', worktree: 'none-recorded' })) } }),
    'sessions-archive': () => { throw new Error('connection lost') },
    'sessions-archive-status': () => ({ ok: false, error: 'offline' }),
  }))
  await openSessionManagerList(renderer)
  await clickSessionRowAction(renderer, 'session-cold', 'archive')
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-tag-archived-session-cold'), false)
  assert.equal(renderer.hasTest('sessions-archive-results'), false)
  assert.equal(renderer.hasTest('sessions-archive-status-refresh'), false)
  assert.match(renderer.text('settings.section'), /归档结果待核实/)
  assert.match(renderer.text('settings.section'), /不要重复归档/)
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive').length, 1)
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive-status').length, 1)
})

test('malformed archive submission is reconciled by status like a transport failure', async () => {
  const calls = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-archive-plan': payload => ({ ok: true, value: { planId: 'archive:' + payload.ids.join(','), expiresAt: Date.now() + 300000, requiresConfirmation: false, sessions: payload.ids.map(id => ({ id, title: 'Cold session', cwd: '/workspace/projects', worktree: 'none-recorded' })) } }),
    'sessions-archive': () => ({ ok: true, value: {} }),
    'sessions-archive-status': payload => ({ ok: true, value: { items: payload.ids.map(id => ({ id, archived: true })) } }),
  }))
  await openSessionManagerList(renderer)
  await clickSessionRowAction(renderer, 'session-cold', 'archive')
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-tag-archived-session-cold'), true)
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive').length, 1)
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive-status').length, 1)
})

test('one-click batch stops at a later risky target and asks for one fresh confirmation without retry', async () => {
  const calls = []
  const items = [
    { id: 'session-one', title: 'First cold', cwd: '/workspace', createdAt: 2000, live: false, persisted: true, archived: false, bytes: 1024 },
    { id: 'session-two', title: 'Second cold', cwd: '/workspace', createdAt: 1000, live: false, persisted: true, archived: false, bytes: 2048 },
  ]
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    onCall: (endpoint, payload) => calls.push({ endpoint, payload }),
    'sessions-list': payload => payload?.scope === 'deleted'
      ? { ok: true, value: { available: true, items: [], archivedIds: [], deleted: [] } }
      : { ok: true, value: { available: true, items, archivedIds: [], deleted: [] } },
    'sessions-bytes': payload => ({ ok: true, value: { bytes: Object.fromEntries((payload?.ids || []).map(id => [id, 1024])) } }),
    'sessions-archive-plan': payload => ({ ok: true, value: { planId: 'archive:' + payload.ids.join(','), expiresAt: Date.now() + 300000, requiresConfirmation: false, sessions: payload.ids.map(id => ({ id, title: id === 'session-one' ? 'First cold' : 'Second cold', cwd: '/workspace', worktree: 'none-recorded' })) } }),
    'sessions-archive': () => ({ ok: true, value: { results: [{ id: 'session-one', archived: true }, { id: 'session-two', archived: false, error: 'archive-confirmation-required' }] } }),
  }))
  await openSessionManagerList(renderer)
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-select-session-one').props.onChange({ target: { checked: true } })
  await renderer.findByTestId('sessions-select-session-two').props.onChange({ target: { checked: true } })
  await renderer.flush()
  await renderer.findByTestId('sessions-batch-archive').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-archive-modal'), false)
  assert.deepEqual(calls.filter(call => call.endpoint === 'sessions-archive').map(call => call.payload), [{ planId: 'archive:session-one,session-two', withoutConfirmation: true }])
  assert.equal(renderer.hasTest('sessions-tag-archived-session-one'), true, 'the completed item syncs locally')
  assert.equal(renderer.hasTest('sessions-tag-archived-session-two'), false)
  assert.equal(renderer.hasTest('sessions-archive-results'), true)
  const text = renderer.text('settings.section')
  assert.match(text, /归档结果：1\/2 个会话/)
  assert.match(text, /Second cold：.*重新选择并确认/)
  assert.equal((text.match(/重新选择并确认/g) || []).length, 1, 'confirmation-required must be reported once')
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive').length, 1, 'a partially rejected batch is never retried')
  assert.equal(calls.filter(call => call.endpoint === 'sessions-archive-status').length, 0)
})

test('changing scope invalidates an in-flight archive preview', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-archive-plan': async () => { await gate; return { ok: true, value: { planId: 'late', expiresAt: Date.now() + 300000, sessions: [{ id: 'session-cold' }] } } },
  }))
  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  // 归档图标已直出在行内：直接点它（不再经「更多」菜单）。
  const pending = renderer.findByTestId('sessions-row-archive-session-cold').props.onClick()
  await renderer.findByTestId('sessions-filter-archived').props.onClick()
  release()
  await pending
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-archive-modal'), false)
})

test('runtime distinguishes Windows page files and estimated system memory', async () => {
  for (const pageFile of [true, false]) {
    const system = { pageFile, memoryEstimated: !pageFile, usedBytes: 1024, availableBytes: 1024, totalBytes: 2048, swapTotalBytes: pageFile ? 0 : null }
    const renderer = createRenderer(async (_, endpoint) => endpoint === 'health' ? { ok: true, value: { system } } : { ok: false, error: 'offline' })
    await renderer.load()
    await settle(renderer)
    assert.match(nodeText(renderer.findByTestId('overview-card-swap')), pageFile ? /分页文件未启用/ : /交换空间—/)
    assert.match(nodeText(renderer.findByTestId('overview-card-load')), /—/)
    if (!pageFile) assert.match(nodeText(renderer.findByTestId('overview-card-memory')), /估算已用内存.*估算可用内存/)
  }
})

test('runtime charts share samples and show cached disk usage without a directory scan', async () => {
  const samples = []
  const MB = 1024 ** 2
  const renderer = createRenderer(async (_, endpoint, payload) => {
    if (endpoint === 'health') {
      samples.push(payload.includeStorage === true)
      return { ok: true, value: {
        system: { usedBytes: 100 * MB, availableBytes: 300 * MB, totalBytes: 400 * MB, cores: 4, cpuPercent: samples.length === 1 ? 0 : 21.5 },
        rssBytes: 7 * MB,
        cpuPercent: samples.length === 1 ? 0 : 121.5, eventLoopDelayMs: 2.6,
        disk: { totalBytes: 512 * MB, availableBytes: 128 * MB }, dshHomeBytes: payload.includeStorage ? 42 * MB : null,
      } }
    }
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', instanceId: 'monitor' } }
    return { ok: false, error: 'offline' }
  })
  await renderer.load()
  await settle(renderer)
  assert.match(nodeText(renderer.findByTestId('overview-card-memory')), /已用内存100 MB25%/)
  assert.match(nodeText(renderer.findByTestId('overview-card-memory-total')), /400 MB/)
  assert.match(nodeText(renderer.findByTestId('overview-card-memory-available')), /300 MB/)
  await renderer.advanceTimer(10000)
  assert.deepEqual(samples, [false, false])
  assert.match(nodeText(renderer.findByTestId('overview-card-performance')), /21.5%.*2 次采样.*0% – 21.5%/)
  assert.match(nodeText(renderer.findByTestId('overview-card-cores')), /逻辑核心4/)
  const scope = async id => {
    renderer.findByTestId('runtime-scope-' + id).props.onClick()
    await renderer.flush()
    assert.equal(localStorage.getItem('dsh-service-runtime-scope'), id)
    assert.equal(renderer.findByTestId('runtime-scope-' + id).props['aria-pressed'], true)
  }
  await scope('process')
  assert.match(nodeText(renderer.findByTestId('overview-card-performance')), /进程 CPU 占用121\.5%.*2 次采样.*0% – 121\.5%/)
  assert.match(nodeText(renderer.findByTestId('overview-card-delay')), /2\.6 ms/)
  assert.match(nodeText(renderer.findByTestId('overview-card-memory')), /进程内存 RSS7 MB/)
  assert.doesNotMatch(nodeText(renderer.findByTestId('overview-card-memory')), /25%|100 MB/)
  await scope('system')
  assert.match(nodeText(renderer.findByTestId('overview-card-performance')), /21\.5%.*2 次采样.*0% – 21\.5%/)
  assert.equal(renderer.pendingTimerDelays().filter(ms => ms === 10000).length, 1)
  assert.deepEqual(samples, [false, false])
  assert.equal(renderer.hasTest('runtime-view-storage'), false)
  assert.ok(renderer.hasTest('overview-cpu-sparkline'))
  assert.ok(renderer.hasTest('overview-rss-sparkline'))
  assert.match(nodeText(renderer.findByTestId('overview-card-storage')), /75%.*384 MB \/ 512 MB/)
  await renderer.advanceTimer(10000)
  assert.equal(samples.at(-1), false)
  assert.ok(renderer.hasTest('overview-rss-sparkline'))
  renderer.disposeFactory()
})

test('overview restores the persisted-session count from the on-demand sessions-count RPC', async () => {
  let counts = 0
  const usage = { updatedAt: Date.now(), indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'sessions-count') { counts += 1; return { ok: true, value: { available: true, persisted: 12345 } } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.flush()
  await renderer.advanceTimer(600)
  assert.match(renderer.text('settings.section'), /存活会话.*?持久化会话.*?12345/)
  assert.equal(counts, 1, 'overview loads the persisted count exactly once')

  // 在缓存期内切回不重扫会话目录。
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  assert.equal(counts, 1)
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  await renderer.advanceTimer(600)
  assert.equal(counts, 1)
})

test('overview renders a placeholder when the persisted-session count is unavailable', async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'sessions-count') return { ok: true, value: { available: false, persisted: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /持久化会话.*?—/)
  assert.match(nodeText(renderer.findByTestId('overview-card-performance')), /CPU 占用—/)
  assert.match(nodeText(renderer.findByTestId('overview-card-storage')), /磁盘使用率—/)
})

test('overview shares an in-flight session count and refreshes expired data without clearing the card', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const pending = []
  const usage = { updatedAt: 0, indexedSessions: 0, totals: {}, projects: [], days: {}, errors: { models: [], tools: [] } }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'old-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.1.0-rc.7', latest: '0.1.0-rc.7', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'sessions-count') return await new Promise((resolve) => { pending.push(resolve) })
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.flush()
  await renderer.advanceTimer(600)
  assert.equal(pending.length, 1, 'entering the overview requests the count once')
  assert.match(renderer.text('settings.section'), /持久化会话.*?—/, 'first visit starts at the placeholder')

  const revisit = async () => {
    renderer.findButton('模型统计').props.onClick()
    await renderer.flush()
    renderer.findButton('概览').props.onClick()
    await renderer.flush()
    await renderer.advanceTimer(600)
  }
  await revisit()
  assert.equal(pending.length, 1, 'previous enumeration still in flight')
  pending.shift()({ ok: true, value: { available: true, persisted: 111 } })
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /持久化会话.*?111/)
  now += 59999
  await revisit()
  assert.equal(pending.length, 0)
  now += 1
  await revisit()
  assert.equal(pending.length, 1)
  assert.match(renderer.text('settings.section'), /持久化会话.*?111/)
  pending.shift()({ ok: true, value: { available: true, persisted: 333 } })
  await renderer.flush()
  assert.match(renderer.text('settings.section'), /持久化会话.*?333/)
})

test('sidebar main panel: when explicitly disabled, neither main nor sidebar.panellist is registered', async () => {
  const gate = mainPanelLayout()
  const renderer = createRenderer(mainPanelRpc, {
    featureSettings: { sidebarPanel: false },
    realisticInjection: true,
    mountOnly: [],
    services: { layout: gate.layout },
    slotSpecs: { 'sidebar.panellist': MAIN_PANEL_SLOT_SPEC },
  })
  await renderer.load()
  await renderer.flush()

  assert.deepEqual(renderer.registrations().main, undefined, 'main must stay unregistered while the switch is off')
  assert.deepEqual(renderer.registrations()['sidebar.panellist'], undefined, 'no sidebar row while the switch is off')
  assert.deepEqual(gate.calls, [], 'nothing selects a panel implicitly')
})

test('sidebar main panel: defaults to paired main and sidebar.panellist with the documented options', async () => {
  const gate = mainPanelLayout()
  const renderer = createRenderer(mainPanelRpc, {
    realisticInjection: true,
    mountOnly: ['main', 'sidebar.panellist'],
    services: { layout: gate.layout },
    slotSpecs: { 'sidebar.panellist': MAIN_PANEL_SLOT_SPEC },
    slotProps: { 'sidebar.panellist': { size: 16, active: true } },
  })
  await renderer.load()
  assert.deepEqual(gate.calls, [], 'showing the entry must not select the panel')

  const regs = renderer.registrations()
  assert.deepEqual(regs.main.map((entry) => ({ name: entry.name, key: entry.key })), [{ name: 'main', key: 'dsh-service' }])
  const row = regs['sidebar.panellist'][0]
  assert.equal(row.name, 'sidebar.panellist')
  assert.equal(row.id, 'dsh-service', 'the sidebar row id addresses the main panel key')
  assert.equal(row.order, 1)
  assert.equal(row.label(), '服务控制', 'the row title reuses the settings section label')
  renderer.setLocale('en')
  await renderer.flush()
  assert.equal(regs['sidebar.panellist'][0].label(), 'Service Control')

  // 主面板内容 = 页面壳 + 现有 ServicePanel。
  const host = renderer.findNode((node) => node.props?.['data-dshsvc-main-panel'] === '')
  assert.ok(host !== undefined, 'the page shell carries the stable data hook')
  assert.equal(host.node.props['data-testid'], 'dsh-service-main-panel')
  assert.equal(renderer.hasTest('service-panel-root'), true, 'the existing ServicePanel renders inside the shell')

  // 侧栏行只给图标：owner.size 决定尺寸、owner.active 决定选中态，无障碍名称归侧栏。
  const icon = renderer.findNode((node) => node.props?.['data-dshsvc-panel-icon'] === '')
  assert.ok(icon !== undefined, 'the sidebar row renders the inline SVG icon')
  assert.equal(icon.node.props.width, 16)
  assert.equal(icon.node.props.height, 16)
  assert.equal(icon.node.props['aria-hidden'], 'true')
  assert.equal(icon.node.props.fill, 'none')
  assert.equal(icon.node.props.stroke, 'currentColor')
  assert.equal(icon.node.props.style.opacity, 1)
  assert.equal(icon.node.props.viewBox, '0 0 36 36')
  assert.equal(icon.node.props.strokeWidth, 2.25)
  assert.deepEqual(icon.node.children.flat().map((node) => node.type), ['path', 'path'])
  assert.equal(icon.node.children.flat()[1].props.transform, 'rotate(180 18 18)')
})

test('sidebar main panel: without the layout service it waits, then registers once layout arrives', async () => {
  const gate = mainPanelLayout()
  const renderer = createRenderer(mainPanelRpc, {
    realisticInjection: true,
    mountOnly: [],
    slotSpecs: { 'sidebar.panellist': MAIN_PANEL_SLOT_SPEC },
  })
  await renderer.load()
  await renderer.setFeature('sidebarPanel', true)
  assert.equal(renderer.hasSlot('main'), false, 'a missing layout service blocks registration')

  renderer.provideService('layout', gate.layout)
  await renderer.flush()
  assert.equal((renderer.registrations().main ?? []).length, 1, 'layout coming online registers the panel')
  assert.equal((renderer.registrations()['sidebar.panellist'] ?? []).length, 1)
})

test('sidebar main panel: an undeclared sidebar.panellist slot keeps it silent, and a late declaration registers', async () => {
  const gate = mainPanelLayout()
  const renderer = createRenderer(mainPanelRpc, {
    realisticInjection: true,
    mountOnly: [],
    services: { layout: gate.layout },
    // 老宿主：侧栏根不声明 panellist 槽。
    slotSpecs: { 'settings.section': { kind: 'single', scope: 'root' } },
  })
  await renderer.load()
  await renderer.setFeature('sidebarPanel', true)

  assert.equal(renderer.hasSlot('main'), false, 'no main panel without the sidebar seat')
  assert.equal((renderer.registrations()['sidebar.panellist'] ?? []).length, 0)
  // 设置节照常可用（P1 验收第 4 条）：开关打开不报错、既有入口仍在。
  assert.equal((renderer.registrations()['settings.section'] ?? []).length, 1)

  // 侧栏根稍后上线（面板槽声明出现）：能力探针补跑并注册。
  renderer.declareSlot('sidebar.panellist', MAIN_PANEL_SLOT_SPEC)
  await renderer.flush()
  assert.equal((renderer.registrations().main ?? []).length, 1)
  assert.equal((renderer.registrations()['sidebar.panellist'] ?? []).length, 1)
})

test('sidebar main panel: turning the switch off clears the selected panel before unregistering', async () => {
  const gate = mainPanelLayout()
  const renderer = createRenderer(mainPanelRpc, {
    realisticInjection: true,
    mountOnly: [],
    services: { layout: gate.layout },
    slotSpecs: { 'sidebar.panellist': MAIN_PANEL_SLOT_SPEC },
  })
  await renderer.load()
  await renderer.setFeature('sidebarPanel', true)
  assert.equal((renderer.registrations().main ?? []).length, 1)

  // 模拟用户点开侧栏行：官方把 activePanelId 切到本面板。
  gate.state.activePanelId = 'dsh-service'
  await renderer.setFeature('sidebarPanel', false)

  assert.deepEqual(gate.calls, [null], 'selectPanel(null) hands the centre column back before teardown')
  assert.equal((renderer.registrations().main ?? []).length, 0, 'the main panel is unregistered')
  assert.equal((renderer.registrations()['sidebar.panellist'] ?? []).length, 0, 'the sidebar row is gone')
})

test('sidebar main panel: turning it off while unselected never calls selectPanel', async () => {
  const gate = mainPanelLayout()
  const renderer = createRenderer(mainPanelRpc, {
    realisticInjection: true,
    mountOnly: [],
    services: { layout: gate.layout },
    slotSpecs: { 'sidebar.panellist': MAIN_PANEL_SLOT_SPEC },
  })
  await renderer.load()
  await renderer.setFeature('sidebarPanel', true)
  await renderer.setFeature('sidebarPanel', false)
  assert.deepEqual(gate.calls, [], 'an inactive panel must not touch the selection')
})

test('sidebar main panel: the switch shows in the plugin config card, defaults on and is bilingual', async () => {
  const gate = mainPanelLayout()
  const renderer = createRenderer(mainPanelRpc, {
    services: { layout: gate.layout },
    slotSpecs: { 'sidebar.panellist': MAIN_PANEL_SLOT_SPEC },
    mountOnly: ['plugins.bundle.config'],
    slotProps: { 'plugins.bundle.config': { view: 'page' } },
  })
  await renderer.load()

  // 客户端默认表与宿主默认表一致：默认开启。
  assert.equal(renderer.featureSettings().sidebarPanel, true)
  const dictionaries = renderer.dictionaries('dsh-service')
  assert.equal(dictionaries.zh['features.sidebarPanel'], '侧栏运维面板')
  assert.equal(dictionaries.en['features.sidebarPanel'], 'Sidebar ops panel')

  renderer.mount('plugins.bundle.config')
  renderer.findByTestId('feature-card-toggle').props.onClick()
  await renderer.flush()
  const row = renderer.findByTestId('feature-switch-sidebarPanel')
  assert.equal(row.props['aria-checked'], 'true', 'the switch defaults on')
  assert.match(renderer.text('plugins.bundle.config'), /侧栏运维面板/)
  renderer.setLocale('en')
  assert.match(renderer.text('plugins.bundle.config'), /Sidebar ops panel/)

  row.props.onClick()
  await renderer.flush()
  assert.equal((renderer.registrations().main ?? []).length, 0)
  assert.equal((renderer.registrations()['sidebar.panellist'] ?? []).length, 0)

  // 从配置卡重新打开：三道门都在位时立即成对注册。
  renderer.findByTestId('feature-switch-sidebarPanel').props.onClick()
  await renderer.flush()
  assert.equal((renderer.registrations().main ?? []).length, 1, 'flipping the switch registers the main panel')
  assert.equal((renderer.registrations()['sidebar.panellist'] ?? []).length, 1)
})

// ── 主模型限额回退（官方模型菜单根条目 + 二级面板）─────────────────────────────

/** 官方模型目录的测试替身：与 ModelDirectory 同形的 store/load/directoryFor。 */
function fallbackModelDirectories({ groups = [], current = null } = {}) {
  const listeners = new Set()
  const store = {
    snapshot: { groups, current, failures: [], status: 'ready' },
    getSnapshot() { return this.snapshot },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    set(next) {
      this.snapshot = next
      for (const fn of [...listeners]) fn()
    },
  }
  return {
    store,
    directoryFor() { return { store, load: () => Promise.resolve(store.snapshot) } },
  }
}

function fallbackPaneProps(extra = {}) {
  return Object.assign({ sessionId: 'session-1', locked: false, dismiss() {}, reportFailure() {} }, extra)
}

function fallbackOptionProps(extra = {}) {
  return Object.assign({ sessionId: 'session-1', locked: false, openPane() {} }, extra)
}

test('main model fallback settings edit global policy without reading or writing conversation settings', async () => {
  let defaults = { available: true, enabled: false }
  let local
  let paused = false
  const models = [{ id: 'alt', name: 'Alt', reasoning: { efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }], defaultEffort: 'low' } }, { id: 'other', name: 'Other' }]
  const groups = [{ id: 'provA', models }]
  const view = () => ({ ...defaults, ...local, enabled: !paused && (defaults.enabled || local?.enabled === true),
    paused, globalEnabled: defaults.enabled, inherited: !local, localEnabled: local?.enabled === true,
    smallerContext: { primary: 200000, backup: 36000 }, contextFailure: 'MODEL_SWITCH_COMPACTION_FAILED' })
  const { calls, rpc } = models3Fixture({
    'main-model-fallback-defaults': () => ({ ok: true, value: defaults }),
    'main-model-fallback-defaults-save': (payload) => { defaults = { ...defaults, ...payload }; return { ok: true, value: defaults } },
    'main-model-fallback-catalog': () => ({ ok: true, value: { groups } }),
    'main-model-fallback': () => ({ ok: true, value: view() }),
    'main-model-fallback-save': ({ sessionId, ...payload }) => {
      assert.equal(sessionId, 'session-1')
      if (typeof payload.paused === 'boolean') paused = payload.paused
      else local = payload.inherit ? undefined : payload
      return { ok: true, value: view() }
    },
  })
  const renderer = createRenderer(rpc, {
    slotProps: { 'conversation.input.model.options': fallbackOptionProps(), 'conversation.input.model.pane': fallbackPaneProps() },
    modelDirectories: fallbackModelDirectories({ groups }),
  })
  await renderer.load()
  renderer.unmount('conversation.input.model.options')
  renderer.unmount('conversation.input.model.pane')
  const reads = calls.filter(({ endpoint }) => endpoint === 'main-model-fallback').length
  await openModelsPage(renderer)
  renderer.findByTestId('models-tab-fallback').props.onClick()
  await settle(renderer)
  assert.match(renderer.text('settings.section'), /为所有对话启用回退/)
  assert.match(renderer.text('settings.section'), /关闭全局回退后，仍可在单个对话中设置后备模型并启用回退/)
  assert.match(renderer.text('settings.section'), /保存全局变更后，各对话重新使用全局后备模型；对话的启用和暂停状态不变。/)
  const fallbackSettings = renderer.findByTestId('main-model-fallback-settings')
  assert.equal(fallbackSettings.props.style.background, undefined)
  assert.equal(fallbackSettings.props.style.border, undefined)
  assert.equal(fallbackSettings.props['aria-label'], '主模型限额回退')
  const enableGroup = fallbackSettings.children.flat(Infinity).find((node) => node?.props?.['data-dshsvc-main-model-fallback-pane'] !== undefined)
    ?.children.flat(Infinity).find((node) => node?.children?.some((child) => child?.props?.id === 'dshsvc-main-model-fallback-enable-desc-global'))
  assert.ok(enableGroup, 'the global switch description belongs to the enable group')
  assert.equal(enableGroup.props.style.background, 'var(--dsh-svc-card-bg)')
  const selectionGroup = renderer.findByTestId('global-backup-selection')
  assert.equal(selectionGroup.props.style.background, undefined)
  assert.equal(selectionGroup.props.style.border, undefined)
  const summaryCard = renderer.findByTestId('main-model-fallback-model-summary')
  assert.equal(summaryCard.props.style.background, 'var(--dsw-alias-bg-layer-2)')
  assert.equal(summaryCard.props.style.border, enableGroup.props.style.border)
  const fallbackProvider = (() => {
    const find = (node) => {
      if (node === null || node === undefined || typeof node !== 'object') return undefined
      if (Array.isArray(node)) return node.map(find).find(Boolean)
      if (node.props?.className === 'dshsvc-fallback-provider') return node
      return (node.children ?? []).map(find).find(Boolean)
    }
    return find(summaryCard)
  })()
  const fallbackProviderStack = fallbackProvider?.children
    ?.find((node) => node?.props?.style?.flexDirection === 'column')
  assert.ok(fallbackProviderStack, 'selected model and channel name share the post-icon text column')
  assert.equal(renderer.hasTest('main-model-fallback-master-switch'), false)
  renderer.findByTestId('main-model-fallback-model-summary').props.onClick()
  await settle(renderer)
  renderer.findAllByTestIdPrefix('main-model-fallback-model-option')[0].props.onClick()
  await settle(renderer)
  const effortSection = renderer.findByTestId('main-model-fallback-effort-section')
  assert.equal(effortSection.props.style.background, 'var(--dsw-alias-bg-layer-2)')
  assert.equal(effortSection.props.style.border, '1px solid var(--dsh-svc-border)')
  assert.equal(renderer.findByTestId('main-model-fallback-effort-toggle').props.style.background, 'transparent')
  renderer.findByTestId('main-model-fallback-switch').props.onClick()
  await settle(renderer)
  assert.equal(defaults.enabled, true)
  assert.equal(defaults.model, 'alt')
  assert.equal(calls.filter(({ endpoint }) => endpoint === 'main-model-fallback').length, reads)
  renderer.findByTestId('models-tab-providers').props.onClick()
  renderer.mount('conversation.input.model.pane')
  renderer.mount('conversation.input.model.options')
  await settle(renderer)
  assert.equal(renderer.findByTestId('main-model-fallback-model-summary').props.title, 'Alt · provA')
  assert.match(renderer.text('conversation.input.model.pane'), /后备模型的上下文窗口较小/)
  assert.match(renderer.text('conversation.input.model.pane'), /对话上下文压缩失败/)
  const pause = () => renderer.findByTestId('main-model-fallback-session-pause')
  assert.equal(pause().props['aria-checked'], 'false')
  pause().props.onClick()
  await settle(renderer)
  assert.equal(pause().props['aria-checked'], 'true')
  assert.match(renderer.text('conversation.input.model.options'), /关闭/)
  assert.equal(defaults.enabled, true)
  assert.deepEqual(calls.filter(({ endpoint }) => endpoint === 'main-model-fallback-save').at(-1).payload, { sessionId: 'session-1', paused: true })
  pause().props.onClick()
  await settle(renderer)
  assert.match(renderer.text('conversation.input.model.options'), /Alt/)
  renderer.findByTestId('main-model-fallback-model-summary').props.onClick()
  await settle(renderer)
  renderer.findAllByTestIdPrefix('main-model-fallback-model-option').find((row) => row.props['data-model-id'] === 'other').props.onClick()
  await settle(renderer)
  assert.match(renderer.text('conversation.input.model.options'), /Other/)
  assert.equal(local.enabled, false)
  assert.equal(defaults.model, 'alt')
  assert.equal(renderer.hasTest('main-model-fallback-use-global'), false)
  assert.doesNotMatch(renderer.text('conversation.input.model.pane'), /优先使用本对话的后备模型/)
  renderer.disposeFactory()
})

test('subagent session model option shows effective route without requesting the full catalog', async () => {
  let model = 'first'
  const renderer = createRenderer(async (_channel, endpoint, payload) => {
    if (endpoint !== 'subagent-session-route') return { ok: false, error: 'unsupported' }
    assert.equal(payload.catalog, undefined)
    return { ok: true, value: { mode: 'global', effective: { provider: 'demo', model, source: 'global' } } }
  }, { featureSettings: { mainModelFallback: false }, slotProps: { 'conversation.input.model.options': fallbackOptionProps() } })
  await renderer.load()
  await settle(renderer)
  const option = () => renderer.findByTestId('subagent-session-model-option')
  assert.match(nodeText(option()), /first/)
  model = 'second'
  renderer.unmount('conversation.input.model.options')
  renderer.mount('conversation.input.model.options')
  await settle(renderer)
  assert.match(nodeText(option()), /second/)
  assert.equal(option().children.flat(Infinity).some(row => row?.props?.title?.includes('demo/second')), true)
})

test('subagent session model menu searches, saves an independent effort and resets to global', async () => {
  const calls = []
  const opened = []
  const models = [
    { provider: 'a', id: 'first', name: 'First' },
    { provider: 'b', id: 'second', name: 'Second', reasoning: { efforts: [{ id: 'high', name: 'High' }] } },
  ]
  const renderer = createRenderer(async (_channel, endpoint, payload) => {
    if (endpoint === 'subagent-session-route') {
      return { ok: true, value: { mode: 'global', hostPolicy: { defaultModel: 'a/first' }, ...(payload.catalog ? { models } : {}) } }
    }
    if (endpoint === 'subagent-session-route-save') {
      calls.push(payload)
      const { sessionId, ...value } = payload
      return { ok: true, value }
    }
    return { ok: false, error: 'unsupported' }
  }, { featureSettings: { mainModelFallback: false }, slotProps: {
    'conversation.input.model.options': fallbackOptionProps({ openPane: args => opened.push(args) }),
    'conversation.input.model.pane': fallbackPaneProps(),
  } })
  const prefix = 'subagent-session-model-'
  const get = id => renderer.findByTestId(prefix + id)
  const click = async id => { get(id).props.onClick(); await settle(renderer) }
  await renderer.load()
  await settle(renderer)
  await click('option')
  assert.equal(opened[0].key, 'subagent-session-model')
  assert.equal(renderer.hasTest(prefix + 'host-conflict'), false)
  assert.match(nodeText(get('mode-global')), /全局设置.*当前/)
  assert.match(nodeText(get('mode-follow')), /主对话换模型/)
  assert.equal(renderer.hasTest(prefix + 'save'), false)
  await click('mode-custom')
  assert.equal(renderer.hasTest(prefix + 'search'), true)
  await click('picker-back')
  assert.equal(get('mode-global').props['aria-checked'], 'true')
  assert.equal(renderer.hasTest(prefix + 'save'), false)
  await click('mode-custom')
  get('search').props.onChange({ target: { value: 'second' } })
  await settle(renderer)
  const rows = renderer.findAllByTestIdPrefix(prefix + 'model-option')
  assert.deepEqual(rows.map(row => row.props['data-model-id']), ['second'])
  rows[0].props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest(prefix + 'host-conflict'), true)
  assert.match(nodeText(get('pane')), /未保存.*保存到本会话/)
  assert.equal(renderer.hasTest(prefix + 'modes'), false)
  await click('effort-toggle')
  assert.equal(renderer.hasTest(prefix + 'save'), false)
  renderer.findAllByTestIdPrefix(prefix + 'effort-option').find(row => row.props['data-effort-id'] === 'high').props.onClick()
  await settle(renderer)
  assert.equal(calls.length, 0)
  await click('save')
  assert.deepEqual(calls[0], { sessionId: 'session-1', mode: 'custom', provider: 'b', model: 'second', reasoningEffort: 'high' })
  assert.equal(renderer.hasTest(prefix + 'modes'), false)
  assert.match(nodeText(get('effort-toggle')), /High/)
  await click('summary')
  renderer.findAllByTestIdPrefix(prefix + 'model-option').find(row => row.props['data-model-id'] === 'first').props.onClick()
  await settle(renderer)
  assert.equal(renderer.hasTest(prefix + 'effort-toggle'), false)
  assert.equal(renderer.hasTest(prefix + 'effort-unsupported'), true)
  await click('change-mode')
  await click('mode-follow')
  await click('save')
  await click('mode-global')
  await click('save')
  assert.deepEqual(calls.slice(1), [{ sessionId: 'session-1', mode: 'follow' }, { sessionId: 'session-1', mode: 'global' }])
})

test('subagent session model menu stays hidden in a child or when routing is disabled', async () => {
  for (const child of [true, false]) {
    const session = { useSession: select => select(child ? { subagent: {} } : {}) }
    const calls = []
    const renderer = createRenderer(async (_channel, endpoint) => {
      if (endpoint.startsWith('subagent-session-route')) calls.push(endpoint)
      return { ok: false, error: 'unsupported' }
    }, { featureSettings: { subagentRoute: child, mainModelFallback: false }, slotProps: {
      'conversation.input.model.options': fallbackOptionProps(session),
      'conversation.input.model.pane': fallbackPaneProps(session),
    } })
    await renderer.load()
    await settle(renderer)
    assert.equal(renderer.hasTest('subagent-session-model-option'), false)
    assert.equal(renderer.hasTest('subagent-session-model-pane'), false)
    assert.deepEqual(calls, [])
  }
})

test('subagent session model stays hidden when an older host lacks the session route endpoints', async () => {
  const calls = []
  const renderer = createRenderer(async (_channel, endpoint) => {
    calls.push(endpoint)
    return rpcError('unknown-endpoint')
  }, { featureSettings: { mainModelFallback: false }, slotProps: {
    'conversation.input.model.options': fallbackOptionProps(),
    'conversation.input.model.pane': fallbackPaneProps(),
  } })
  await renderer.load()
  await settle(renderer)
  assert.equal(calls.filter(endpoint => endpoint === 'subagent-session-route').length, 2, 'both the base state and catalog load are attempted once')
  assert.equal(calls.includes('subagent-session-route-save'), false)
  assert.equal(renderer.hasTest('subagent-session-model-option'), false)
  assert.equal(renderer.hasTest('subagent-session-model-pane'), false)
  assert.equal(renderer.hasTest('subagent-session-model-retry'), false)
  renderer.disposeFactory()
})

test('subagent session model hides when the host lacks the save endpoint', async () => {
  const calls = []
  const renderer = createRenderer(async (_channel, endpoint, payload) => {
    calls.push(endpoint)
    if (endpoint === 'subagent-session-route') {
      return { ok: true, value: { mode: 'global', ...(payload.catalog ? { models: [{ provider: 'a', id: 'first', name: 'First' }] } : {}) } }
    }
    if (endpoint === 'subagent-session-route-save') return rpcError('unknown-endpoint')
    return { ok: false, error: 'unsupported' }
  }, { featureSettings: { mainModelFallback: false }, slotProps: {
    'conversation.input.model.options': fallbackOptionProps(),
    'conversation.input.model.pane': fallbackPaneProps(),
  } })
  const prefix = 'subagent-session-model-'
  const get = id => renderer.findByTestId(prefix + id)
  await renderer.load()
  await settle(renderer)
  get('mode-follow').props.onClick()
  await settle(renderer)
  get('save').props.onClick()
  await settle(renderer)
  assert.equal(calls.filter(endpoint => endpoint === 'subagent-session-route-save').length, 1)
  assert.equal(renderer.hasTest(prefix + 'option'), false)
  assert.equal(renderer.hasTest(prefix + 'pane'), false)
  assert.equal(renderer.hasTest(prefix + 'error'), false)
  renderer.disposeFactory()
})

test('subagent session model localizes a save failure without a host error message', async () => {
  const renderer = createRenderer(async (_channel, endpoint, payload) => {
    if (endpoint === 'subagent-session-route') {
      return { ok: true, value: { mode: 'global', ...(payload.catalog ? { models: [{ provider: 'a', id: 'first', name: 'First' }] } : {}) } }
    }
    if (endpoint === 'subagent-session-route-save') return { ok: false }
    return { ok: false, error: 'unsupported' }
  }, { featureSettings: { mainModelFallback: false }, slotProps: {
    'conversation.input.model.options': fallbackOptionProps(),
    'conversation.input.model.pane': fallbackPaneProps(),
  } })
  const prefix = 'subagent-session-model-'
  const get = id => renderer.findByTestId(prefix + id)
  await renderer.load()
  await settle(renderer)
  get('mode-follow').props.onClick()
  await settle(renderer)
  get('save').props.onClick()
  await settle(renderer)
  assert.match(nodeText(get('pane')), /无法保存子代理模型，请稍后重试/)
  assert.doesNotMatch(nodeText(get('pane')), /无法保存子代理模型：|: error/i)
  renderer.setLocale('en')
  await settle(renderer)
  assert.match(nodeText(get('pane')), /Could not save the subagent model\. Please try again\./)
  assert.doesNotMatch(nodeText(get('pane')), /: error/i)
  renderer.disposeFactory()
})

test('main model fallback row sits after agent-team, shows the saved state, and rechecks on every menu open', async () => {
  const calls = []
  const opened = []
  const slotProps = {
    'conversation.input.model.options': fallbackOptionProps({ openPane: (pane) => opened.push(pane) }),
  }
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    calls.push({ endpoint, payload })
    if (endpoint === 'main-model-fallback') return { ok: true, value: { available: true, enabled: false, provider: 'provA', model: 'alt' } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { slotProps, modelDirectories: fallbackModelDirectories() })
  await renderer.load()
  await renderer.flush()

  const row = renderer.findByTestId('main-model-fallback-option')
  assert.match(renderer.text('conversation.input.model.options'), /主模型限额回退关闭/)
  assert.equal(row.props['data-model-menu-pane'], 'main-model-fallback')
  assert.equal(row.props.disabled, false)
  const registration = renderer.registrations()['conversation.input.model.options']
    .find((entry) => entry.id === 'main-model-fallback')
  assert.ok(registration, 'the fallback entry must register on the official options slot')
  assert.equal(registration.order, 50, 'order:50 keeps it below agent-team (default order 0)')

  row.props.onClick()
  assert.deepEqual(opened, [{ key: 'main-model-fallback', title: '主模型限额回退' }])
  assert.deepEqual(calls.filter((call) => call.endpoint === 'main-model-fallback'), [{ endpoint: 'main-model-fallback', payload: { sessionId: 'session-1' } }])

  // 关闭再打开菜单 = 组件重新挂载：历史会话可能刚热身，必须复查一次。
  renderer.unmount('conversation.input.model.options')
  renderer.mount('conversation.input.model.options')
  await renderer.flush()
  assert.equal(calls.filter((call) => call.endpoint === 'main-model-fallback').length, 2)
  assert.match(renderer.text('conversation.input.model.options'), /关闭/)
  renderer.disposeFactory()
})

test('main model fallback preserves the completed enable when the menu is reopened during save', async () => {
  const pendingSave = Promise.withResolvers()
  const staleRead = Promise.withResolvers()
  let reads = 0
  const saved = { available: true, enabled: false, provider: 'provA', model: 'alt' }
  const slotProps = {
    'conversation.input.model.options': fallbackOptionProps(),
    'conversation.input.model.pane': fallbackPaneProps(),
  }
  const renderer = createRenderer(async (_, endpoint) => {
    if (endpoint === 'main-model-fallback') return ++reads === 1 ? { ok: true, value: saved } : staleRead.promise
    if (endpoint === 'main-model-fallback-save') return pendingSave.promise
    throw new Error('unexpected endpoint')
  }, { slotProps, modelDirectories: fallbackModelDirectories({ groups: [{ id: 'provA', name: 'A', models: [{ id: 'alt', name: 'Alt' }] }] }) })
  await renderer.load()
  await renderer.flush()
  renderer.findByTestId('main-model-fallback-switch').props.onClick()
  renderer.unmount('conversation.input.model.pane')
  renderer.unmount('conversation.input.model.options')
  renderer.mount('conversation.input.model.options')
  await renderer.flush()
  pendingSave.resolve({ ok: true, value: { ...saved, enabled: true } })
  await renderer.flush()
  staleRead.resolve({ ok: true, value: saved })
  await renderer.flush()
  assert.match(renderer.text('conversation.input.model.options'), /主模型限额回退Alt/)
  renderer.disposeFactory()
})

test('main model fallback keeps a standalone switch, lists searchable provider groups, and saves drafts without the current model', async () => {
  const saveCalls = []
  let stored = { available: true, enabled: false, provider: null, model: null, reasoningEffort: null }
  let failNextSave = null
  const groups = [
    { id: 'deepseek-official', name: 'DeepSeek 官方', models: [{ id: 'cur', name: 'Current' }, { id: 'alt', name: 'Alt' }, { id: 'alpha', name: 'Alpha' }] },
    { id: 'provB', name: 'Provider B', models: [{ id: 'other', name: 'Other' }, { id: 'beta', name: 'Beta' }, { id: 'gamma', name: 'Gamma' }] },
  ]
  const directories = fallbackModelDirectories({ groups, current: { provider: 'deepseek-official', model: 'cur' } })
  const slotProps = {
    'conversation.input.model.options': fallbackOptionProps(),
    'conversation.input.model.pane': fallbackPaneProps(),
  }
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'main-model-fallback') return { ok: true, value: stored }
    if (endpoint === 'main-model-fallback-save') {
      saveCalls.push(payload)
      if (failNextSave !== null) {
        const failure = failNextSave
        failNextSave = null
        return { ok: false, error: failure }
      }
      const hasRoute = payload.provider !== undefined
      stored = {
        available: true,
        enabled: payload.enabled === true,
        provider: hasRoute ? payload.provider : stored.provider,
        model: hasRoute ? payload.model : stored.model,
        // 明确提交模型路由时省略 reasoningEffort = 宿主恢复模型默认思考档。
        reasoningEffort: hasRoute ? (payload.reasoningEffort ?? null) : stored.reasoningEffort,
      }
      return { ok: true, value: stored }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { slotProps, modelDirectories: directories })
  await renderer.load()
  await renderer.flush()

  const switchNode = () => renderer.findByTestId('main-model-fallback-switch')
  const pane = renderer.findByTestId('main-model-fallback-pane')
  assert.equal(pane.props.onKeyDown, undefined, 'keyboard events stay with the official menu')
  assert.equal(switchNode().props.disabled, true, 'the switch cannot enable before a backup is selected')
  assert.equal(switchNode().props['aria-checked'], 'false')
  assert.match(renderer.text('conversation.input.model.pane'), /请先选择后备模型/)
  assert.match(renderer.text('conversation.input.model.pane'), /关闭/)

  const summary = () => renderer.findByTestId('main-model-fallback-model-summary')
  assert.equal(renderer.hasTest('main-model-fallback-search'), false)
  assert.equal(summary().props.style.background, 'var(--dsw-alias-bg-layer-2)', 'the summary renders as a card')
  summary().props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('main-model-fallback-pane').children[0].props.className, 'dshsvc-fallback-search')
  assert.match(renderer.findByTestId('main-model-fallback-model-results').props.className, /scrollable/)
  // 当前主模型不出现在可选行里。
  const search = renderer.findByTestId('main-model-fallback-search')
  const groupLabels = renderer.findAllByTestIdPrefix('main-model-fallback-group')
  assert.equal(groupLabels.length, 2)
  assert.equal(groupLabels[0].children.flat(Infinity).find((node) => node?.props?.['data-dshsvc-model-icon'])?.props['data-dshsvc-model-icon'], 'deepseek')
  const modelRows = () => renderer.findAllByTestIdPrefix('main-model-fallback-model-option')
  assert.equal(modelRows().length, 5)
  assert.equal(modelRows().some((row) => row.props['data-provider-id'] === 'deepseek-official' && row.props['data-model-id'] === 'cur'), false, 'the current route is not selectable')
  assert.equal(modelRows().some((row) => row.props['data-provider-id'] === 'deepseek-official' && row.props['data-model-id'] === 'alt'), true)
  assert.equal(modelRows().some((row) => row.props['data-provider-id'] === 'provB' && row.props['data-model-id'] === 'other'), true)

  search.props.onChange({ target: { value: 'gma' } })
  await renderer.flush()
  assert.deepEqual(modelRows().map((row) => row.props['data-model-id']), ['gamma'], 'search filters across provider groups')
  renderer.findByTestId('main-model-fallback-search-clear').props.onClick()
  await renderer.flush()
  assert.equal(modelRows().length, 5)

  modelRows().find((row) => row.props['data-model-id'] === 'alt').props.onClick()
  await renderer.flush()
  assert.deepEqual(saveCalls[0], { sessionId: 'session-1', enabled: false, provider: 'deepseek-official', model: 'alt' }, 'selecting a model sends no reasoning effort so the model default applies')
  assert.equal(renderer.hasTest('main-model-fallback-search'), false)
  assert.match(summary().props.title, /Alt · DeepSeek 官方/)
  summary().props.onClick()
  await renderer.flush()
  assert.equal(modelRows().find((row) => row.props['data-model-id'] === 'alt').props['aria-checked'], 'true')
  renderer.findByTestId('main-model-fallback-picker-back').props.onClick()
  await renderer.flush()
  assert.equal(switchNode().props.disabled, false, 'selecting a fallback unlocks the switch')
  assert.equal(switchNode().props['aria-checked'], 'false')

  switchNode().props.onClick()
  await renderer.flush()
  assert.deepEqual(saveCalls[1], { sessionId: 'session-1', enabled: true, provider: 'deepseek-official', model: 'alt' }, 'enabling resubmits the saved draft without an explicit effort so the model default applies')
  assert.equal(switchNode().props['aria-checked'], 'true')
  assert.match(switchNode().props.style.background, /--dsw-alias-state-success-primary/)
  assert.equal(switchNode().props.style.borderRadius, '999px')
  assert.equal(switchNode().props.style.cornerShape, 'round')
  assert.equal(switchNode().children[0].props.style.cornerShape, 'round')

  switchNode().props.onClick()
  await renderer.flush()
  assert.deepEqual(saveCalls[2], { sessionId: 'session-1', enabled: false }, 'turning the switch off keeps the selected fallback')
  assert.equal(switchNode().props['aria-checked'], 'false')

  // 宿主结构化错误：本地化文案上屏，状态不被乐观翻成开启。
  failNextSave = 'fallback-config-full'
  switchNode().props.onClick()
  await renderer.flush()
  assert.equal(switchNode().props['aria-checked'], 'false')
  assert.match(renderer.text('conversation.input.model.pane'), /回退配置已达保存上限/)

  // 已保存值恰好是当前主模型：开关禁用并给出换一个的提示，不把失败留给宿主。
  stored = { available: true, enabled: false, provider: 'deepseek-official', model: 'cur', reasoningEffort: null }
  renderer.emitConnectionReset()
  renderer.unmount('conversation.input.model.pane')
  renderer.mount('conversation.input.model.pane')
  await renderer.flush()
  assert.equal(switchNode().props.disabled, true)
  assert.match(renderer.text('conversation.input.model.pane'), /当前主模型不能作为后备模型/)
  renderer.disposeFactory()
})

test('main model fallback effort follows the target model metadata, defaults on omit, and clears on model change', async () => {
  const saveCalls = []
  let stored = { available: true, enabled: true, provider: 'provA', model: 'alt', reasoningEffort: null }
  let failNextSave = null
  const groups = [
    {
      id: 'provA',
      name: 'Provider A',
      models: [
        { id: 'cur', name: 'Current' },
        { id: 'alt', name: 'Alt', reasoning: { efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }], defaultEffort: 'low' } },
        { id: 'plain', name: 'Plain', reasoning: { efforts: [{ id: 'x', name: 'X' }] } },
        { id: 'beta', name: 'Beta' },
      ],
    },
  ]
  const slotProps = {
    'conversation.input.model.options': fallbackOptionProps(),
    'conversation.input.model.pane': fallbackPaneProps(),
  }
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'main-model-fallback') return { ok: true, value: stored }
    if (endpoint === 'main-model-fallback-save') {
      saveCalls.push(payload)
      if (failNextSave !== null) {
        const failure = failNextSave
        failNextSave = null
        return { ok: false, error: failure }
      }
      const hasRoute = payload.provider !== undefined
      stored = {
        available: true,
        enabled: payload.enabled === true,
        provider: hasRoute ? payload.provider : stored.provider,
        model: hasRoute ? payload.model : stored.model,
        reasoningEffort: hasRoute ? (payload.reasoningEffort ?? null) : stored.reasoningEffort,
      }
      return { ok: true, value: stored }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { slotProps, modelDirectories: fallbackModelDirectories({ groups, current: { provider: 'provA', model: 'cur' } }) })
  await renderer.load()
  await renderer.flush()

  const effortRows = () => renderer.findAllByTestIdPrefix('main-model-fallback-effort-option')
  assert.equal(renderer.findByTestId('main-model-fallback-effort-toggle').props.style.background, 'var(--dsw-alias-bg-layer-2)', 'the effort row renders as a card')
  const rowFor = (id) => effortRows().find((row) => row.props['data-effort-id'] === id)
  const expand = async () => {
    renderer.findByTestId('main-model-fallback-effort-toggle').props.onClick()
    await renderer.flush()
  }
  const openPicker = async () => {
    renderer.findByTestId('main-model-fallback-model-summary').props.onClick()
    await renderer.flush()
    assert.ok(renderer.hasTest('main-model-fallback-search'), 'search is also shown for small catalogs')
    assert.equal(effortRows().length, 0, 'reasoning options never change the height of the model list')
  }
  assert.equal(effortRows().length, 0)
  assert.match(renderer.text('conversation.input.model.pane'), /模型默认（低）/)
  await expand()
  // defaultEffort = low：low 档就是模型默认，列表不再重复一行「模型默认」。
  assert.deepEqual(effortRows().map((row) => row.props['data-effort-id']), ['low', 'high'])
  assert.equal(rowFor('low').props['aria-checked'], 'true', 'no explicit effort follows the model default')
  assert.equal(rowFor('high').props['aria-checked'], 'false')

  rowFor('high').props.onClick()
  await renderer.flush()
  assert.deepEqual(saveCalls[0], { sessionId: 'session-1', enabled: true, provider: 'provA', model: 'alt', reasoningEffort: 'high' })
  assert.equal(effortRows().length, 0, 'a successful save collapses the level list')
  renderer.unmount('conversation.input.model.pane')
  renderer.unmount('conversation.input.model.options')
  renderer.mount('conversation.input.model.options')
  renderer.mount('conversation.input.model.pane')
  await renderer.flush()
  assert.match(renderer.text('conversation.input.model.pane'), /推理等级高/)
  await expand()
  assert.equal(rowFor('high').props['aria-checked'], 'true')
  assert.equal(rowFor('low').props['aria-checked'], 'false')

  // 关掉再开：关闭是纯开关请求（宿主保留草案），开启时把显式思考档随路由重新提交。
  const switchNode = () => renderer.findByTestId('main-model-fallback-switch')
  switchNode().props.onClick()
  await renderer.flush()
  assert.deepEqual(saveCalls[1], { sessionId: 'session-1', enabled: false })
  switchNode().props.onClick()
  await renderer.flush()
  assert.deepEqual(saveCalls[2], { sessionId: 'session-1', enabled: true, provider: 'provA', model: 'alt', reasoningEffort: 'high' })
  assert.equal(rowFor('high').props['aria-checked'], 'true')

  // 点回模型默认档 = 省略 reasoningEffort，让宿主恢复模型默认而不是固化显式值。
  rowFor('low').props.onClick()
  await renderer.flush()
  assert.deepEqual(saveCalls[3], { sessionId: 'session-1', enabled: true, provider: 'provA', model: 'alt' })
  assert.equal(effortRows().length, 0)
  await expand()
  assert.equal(rowFor('low').props['aria-checked'], 'true')

  // 换模型：明确提交路由且省略 effort，旧 effort 随之清除。
  rowFor('high').props.onClick()
  await renderer.flush()
  const modelRows = () => renderer.findAllByTestIdPrefix('main-model-fallback-model-option')
  await openPicker()
  modelRows().find((row) => row.props['data-model-id'] === 'beta').props.onClick()
  await renderer.flush()
  assert.deepEqual(saveCalls[5], { sessionId: 'session-1', enabled: true, provider: 'provA', model: 'beta' })
  assert.equal(effortRows().length, 0, 'a model without reasoning metadata shows no effort levels')
  assert.match(renderer.text('conversation.input.model.pane'), /该模型不支持推理等级/)
  assert.equal(renderer.hasTest('main-model-fallback-effort-section'), false)

  // 没有 defaultEffort 的模型提供一行「模型默认」（省略字段）+ 各显式档。
  await openPicker()
  modelRows().find((row) => row.props['data-model-id'] === 'plain').props.onClick()
  await renderer.flush()
  assert.equal(effortRows().length, 0, 'switching models collapses reasoning')
  assert.equal(renderer.findByTestId('main-model-fallback-effort-section').props['data-model-id'], 'plain')
  assert.doesNotMatch(renderer.text('conversation.input.model.pane'), /发给该供应商|思考程度/)
  await expand()
  assert.deepEqual(effortRows().map((row) => row.props['data-effort-id']), ['', 'x'])
  assert.equal(rowFor('').props['aria-checked'], 'true')
  rowFor('x').props.onClick()
  await renderer.flush()
  assert.deepEqual(saveCalls[7], { sessionId: 'session-1', enabled: true, provider: 'provA', model: 'plain', reasoningEffort: 'x' })
  assert.equal(effortRows().length, 0)
  await expand()
  rowFor('').props.onClick()
  await renderer.flush()
  assert.deepEqual(saveCalls[8], { sessionId: 'session-1', enabled: true, provider: 'provA', model: 'plain' })
  assert.equal(effortRows().length, 0)
  await expand()
  assert.equal(rowFor('').props['aria-checked'], 'true')

  // 宿主结构化 invalid-reasoning-effort：本地化上屏，选中状态不乐观翻转。
  failNextSave = 'invalid-reasoning-effort'
  rowFor('x').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('conversation.input.model.pane'), /该推理等级不可用/)
  assert.equal(rowFor('').props['aria-checked'], 'true')
  renderer.disposeFactory()
})

test('main model fallback keeps a retryable entry on transient load failures and hides only on old hosts', async () => {
  const callCount = new Map()
  const slotProps = {
    'conversation.input.model.options': fallbackOptionProps(),
    'conversation.input.model.pane': fallbackPaneProps(),
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    callCount.set(endpoint, (callCount.get(endpoint) || 0) + 1)
    if (endpoint !== 'main-model-fallback') throw new Error(`unexpected endpoint ${endpoint}`)
    const attempt = callCount.get(endpoint)
    if (attempt === 1) return rpcError('temporary')
    return { ok: true, value: { available: true, enabled: false, provider: 'provA', model: 'alt' } }
  }, { slotProps, modelDirectories: fallbackModelDirectories({ groups: [{ id: 'provA', name: 'A', models: [{ id: 'alt', name: 'Alt' }] }] }) })
  await renderer.load()
  await renderer.flush()
  // 暂时失败：入口仍在（“暂不可用”），点开面板有重试按钮。
  assert.match(renderer.text('conversation.input.model.options'), /暂不可用/)
  assert.ok(renderer.hasTest('main-model-fallback-option'))
  assert.ok(renderer.hasTest('main-model-fallback-retry'))
  renderer.findByTestId('main-model-fallback-retry').props.onClick()
  await renderer.flush()
  assert.match(renderer.text('conversation.input.model.pane'), /本对话启用限额回退/)
  assert.equal(renderer.hasTest('main-model-fallback-retry'), false)
  renderer.disposeFactory()

  // 老宿主（未知端点）：整条收起，不留死入口。
  const legacy = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'main-model-fallback') return rpcError('unknown-endpoint')
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { slotProps, modelDirectories: fallbackModelDirectories() })
  await legacy.load()
  await legacy.flush()
  assert.equal(legacy.hasTest('main-model-fallback-option'), false)
  legacy.disposeFactory()

  // 宿主 available:false（冷会话未热身）：入口保留可重试，不做永久缓存。
  let available = false
  const cold = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'main-model-fallback') {
      return available ? { ok: true, value: { available: true, enabled: false, provider: 'provA', model: 'alt' } } : { ok: true, value: { available: false } }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { slotProps, modelDirectories: fallbackModelDirectories() })
  await cold.load()
  await cold.flush()
  assert.match(cold.text('conversation.input.model.options'), /暂不可用/)
  available = true
  cold.unmount('conversation.input.model.options')
  cold.mount('conversation.input.model.options')
  await cold.flush()
  assert.match(cold.text('conversation.input.model.options'), /关闭/, 'reopening the menu rechecks a cold session')
  cold.disposeFactory()
})

test('main model fallback is isolated per session and localized in English', async () => {
  const calls = []
  const slotProps = {
    'conversation.input.model.options': fallbackOptionProps({ sessionId: 'session-1' }),
    'conversation.input.model.pane': fallbackPaneProps({ sessionId: 'session-1' }),
  }
  const enabledBySession = { 'session-1': true, 'session-2': false }
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    calls.push({ endpoint, payload })
    if (endpoint === 'main-model-fallback') {
      return {
        ok: true,
        value: { available: true, enabled: enabledBySession[payload.sessionId] === true, provider: 'provA', model: 'alt' },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { slotProps, modelDirectories: fallbackModelDirectories({ groups: [{ id: 'provA', name: 'A', models: [{ id: 'alt', name: 'Alt' }] }] }) })
  await renderer.load()
  await renderer.flush()
  assert.match(renderer.text('conversation.input.model.options'), /主模型限额回退Alt/)

  renderer.setLocale('en')
  assert.match(renderer.text('conversation.input.model.options'), /Main model quota fallback/)
  assert.match(renderer.text('conversation.input.model.options'), /Main model quota fallbackAlt/)
  assert.equal(renderer.dictionaries('dsh-service').en['mainModelFallback.label'], 'Main model quota fallback')

  // 同一实例切到另一个会话：状态按 sessionId 隔离，并各自保留自己的检查结果。
  slotProps['conversation.input.model.options'].sessionId = 'session-2'
  slotProps['conversation.input.model.pane'].sessionId = 'session-2'
  renderer.mount('conversation.input.model.options')
  await renderer.flush()
  assert.match(renderer.text('conversation.input.model.options'), /Off/)
  assert.ok(calls.some((call) => call.payload?.sessionId === 'session-2'))

  const before = calls.filter((call) => call.payload?.sessionId === 'session-1').length
  slotProps['conversation.input.model.options'].sessionId = 'session-1'
  slotProps['conversation.input.model.pane'].sessionId = 'session-1'
  renderer.mount('conversation.input.model.options')
  await renderer.flush()
  assert.match(renderer.text('conversation.input.model.options'), /Main model quota fallbackAlt/)
  assert.equal(calls.filter((call) => call.payload?.sessionId === 'session-1').length, before, 'session-1 keeps its cached state')
  renderer.disposeFactory()
})

test('main model fallback hides for addressed and listed subagent sessions', async () => {
  const calls = []
  const addressedProps = {
    'conversation.input.model.options': fallbackOptionProps({ useSession: (selector) => selector({ subagent: {} }) }),
  }
  const addressed = createRenderer(async (channel, endpoint) => {
    calls.push(endpoint)
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { slotProps: addressedProps, modelDirectories: fallbackModelDirectories() })
  await addressed.load()
  await addressed.flush()
  assert.equal(addressed.hasTest('main-model-fallback-option'), false)
  assert.equal(calls.includes('main-model-fallback'), false, 'subagent sessions must not issue the host request')
  addressed.disposeFactory()

  const listedProps = {
    'conversation.input.model.options': fallbackOptionProps({
      useSessions: (selector) => selector({ byId: { 'session-1': { origin: 'subagent' } } }),
    }),
  }
  const listed = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'main-model-fallback') return { ok: true, value: { available: true, enabled: false } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { slotProps: listedProps, modelDirectories: fallbackModelDirectories() })
  await listed.load()
  await listed.flush()
  assert.equal(listed.hasTest('main-model-fallback-option'), false)
  listed.disposeFactory()
})

test('quota ring follows directory updates across adapted providers and hides on an unadapted provider', async () => {
  // 主模型限额回退由宿主写 durable selection；圆环只订阅同一份目录快照。
  // 这里不改圆环代码，只验证「目录更新 -> 切 provider / 无适配隐藏」这条既有行为。
  const listeners = new Set()
  const store = {
    snapshot: { current: { provider: 'provA', model: 'a-1' } },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    getSnapshot() { return this.snapshot },
  }
  const modelDirectories = { directoryFor: () => ({ store, load: () => Promise.resolve(store.snapshot) }) }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'x' } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          providers: [
            { provider: 'provA', displayName: 'Provider A', adapted: true, kind: 'deepseek', windows: [{ id: 'w', percent: 11 }] },
            { provider: 'provB', displayName: 'Provider B', adapted: true, kind: 'deepseek', windows: [{ id: 'w', percent: 42 }] },
            { provider: 'provC', displayName: 'Provider C', adapted: false },
          ],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { modelDirectories })
  await renderer.load()
  await renderer.flush()
  assert.match(renderer.findByTestId('quota-ring-trigger').props.title, /Provider A.*11%/)

  store.snapshot = { current: { provider: 'provB', model: 'b-1' } }
  for (const fn of [...listeners]) fn()
  await renderer.flush()
  assert.match(renderer.findByTestId('quota-ring-trigger').props.title, /Provider B.*42%/)

  store.snapshot = { current: { provider: 'provC', model: 'c-1' } }
  for (const fn of [...listeners]) fn()
  await renderer.flush()
  assert.equal(renderer.hasTest('quota-ring-trigger'), false)
  renderer.disposeFactory()
})

test('P0 hierarchy: diagnostics recheck stays inside health-card and models subtabs lift to ServicePanel', async () => {
  const { rpc } = models3Fixture()
  const renderer = createRenderer(rpc)
  await renderer.load()

  // 维护 → 健康诊断：「重新诊断」在 health-card 内，不在 svc-page-header 内。
  await openHealthPage(renderer)
  assert.equal(subtreeHas(renderer.findByTestId('health-card'), 'diagnostics-recheck'), true)
  assert.equal(subtreeHas(renderer.findByTestId('health-diagnostics-region'), 'diagnostics-recheck'), true)
  assert.equal(subtreeHas(renderer.findByTestId('svc-page-header'), 'diagnostics-recheck'), false)

  // 模型配置：快捷开关仅在配置页，models-tab-list 挂在 service-panel-root 下、不进 tab-panel；
  // 嵌入式 models-page 不再嵌套第二层 data-dshsvc-root。
  await openModelsPage(renderer)
  assert.equal(renderer.hasTest('models-nav-switch'), false)
  const panelRoot = renderer.findByTestId('service-panel-root')
  const navigation = panelRoot.children.find(child => child?.type === 'nav')
  assert.ok(navigation, 'navigation must sit directly under service-panel-root')
  assert.ok(navigation.children.some(child => child?.props?.['data-testid'] === 'models-tab-list'), 'models-tab-list belongs to the shared navigation')
  assert.equal(subtreeHas(renderer.findByTestId('tab-panel'), 'models-tab-list'), false)
  assert.equal(renderer.findByTestId('models-page').props['data-dshsvc-root'], undefined)
})

test('P0 hierarchy: all 4 standalone left-nav shortcut entries render data-dshsvc-root and svc-page-header', async () => {
  const { rpc } = models3Fixture()
  const renderer = createRenderer(rpc, {
    mountOnly: ['settings.section'],
    initialStorage: {
      'dsh-service-shortcut-restart': 'true',
      'dsh-service-shortcut-quota': 'true',
      'dsh-service-shortcut-models': 'true',
      'dsh-service-shortcut-sessions': 'true',
    },
  })
  await renderer.load()
  await settle(renderer)

  assert.deepEqual(
    renderer.registrations()['settings.section'].map((entry) => entry.id),
    ['dsh-service', 'dsh-service-restart', 'dsh-service-quota', 'dsh-service-models', 'dsh-service-sessions'],
  )
  const sectionTrees = renderer.roots()[0]
  assert.equal(sectionTrees.length, 5)
  for (const standaloneTree of sectionTrees.slice(1)) {
    assert.equal(standaloneTree.props['data-dshsvc-root'], '', 'each standalone shortcut root carries data-dshsvc-root')
    assert.equal(subtreeHas(standaloneTree, 'svc-page-header'), true, 'each standalone shortcut renders SvcPageHeader')
  }
})

test('P0 model config: provider page uses a description instead of duplicate headings', async () => {
  const { rpc } = models3Fixture()
  const renderer = createRenderer(rpc)
  await renderer.load()
  await openModelsRoute(renderer, 'cpa')

  const providersRoot = renderer.findByTestId('model-providers')
  let firstH3
  const findFirstH3 = (node) => {
    if (firstH3 !== undefined || node === null || node === undefined || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const child of node) findFirstH3(child); return }
    if (node.type === 'h3') { firstH3 = node; return }
    for (const child of node.children || []) findFirstH3(child)
  }
  findFirstH3(providersRoot)
  assert.equal(firstH3, undefined)
  assert.match(nodeText(providersRoot), /管理模型供应商/)

  const routeDetail = renderer.findByTestId('model-route-detail')
  let oversizedH3 = false
  let foundRouteCode = false
  const inspectDetail = (node) => {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const child of node) inspectDetail(child); return }
    if (node.type === 'h3' && node.props?.style?.fontSize === '20px') oversizedH3 = true
    if (node.type === 'code' && nodeText(node) === 'cpa') foundRouteCode = true
    for (const child of node.children || []) inspectDetail(child)
  }
  inspectDetail(routeDetail)
  assert.equal(oversizedH3, false, 'RouteDetail does not repeat a 20px provider h3')
  assert.equal(foundRouteCode, false, 'RouteDetail header omits inline route ID code')
  assert.equal(renderer.findByTestId('model-route-title').props.title, 'cpa', 'different displayName exposes route ID on hover')

  // 仅大小写不同时（CPA vs cpa），悬停名称不重复提示路由 ID。
  const sameCase = models3Fixture({
    'models3-open': { ok: true, value: { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, displayName: 'CPA' } } },
  })
  const sameCaseRenderer = createRenderer(sameCase.rpc)
  await sameCaseRenderer.load()
  await openModelsRoute(sameCaseRenderer, 'cpa')
  assert.equal(sameCaseRenderer.findByTestId('model-route-title').props.title, undefined)
  sameCaseRenderer.disposeFactory()
  renderer.disposeFactory()
})

test('P0 fixes: skill card uses --dsw-alias-border-l2 and backup count localizes in en', async () => {
  const { default: fs } = await import('node:fs')
  const { default: path } = await import('node:path')
  const applySource = fs.readFileSync(path.join(process.cwd(), 'src/client/apply.js'), 'utf8')
  assert.equal(applySource.includes('--dsh-alias-'), false)
  assert.equal(applySource.includes('var(--dsw-alias-border-l2)'), true)

  const fixture = createSkillsRpcFixture()
  const skillsRenderer = baseSkillRenderer(fixture)
  await skillsRenderer.load()
  skillsRenderer.mount('settings.section')
  skillsRenderer.findButton('维护').props.onClick()
  await skillsRenderer.flush()
  skillsRenderer.findButton('技能').props.onClick()
  await settle(skillsRenderer, 3)
  assert.equal(skillsRenderer.findByTestId('skill-entry-alpha').props.style.border, '1px solid var(--dsw-alias-border-l2)')

  let backupItems = [
    { id: 'b1', name: 'dsh-backup-1.tar.gz', createdAt: 1700000000000, sizeBytes: 1024, dshVersion: '0.2.3-alpha.3' },
  ]
  const backupRenderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.2.3-alpha.3', instanceId: 'i' } }
    if (endpoint === 'check-update') return { ok: false, error: 'offline' }
    if (endpoint === 'health') return { ok: true, value: { uptime: 0, rss: 0, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: backupItems, totalBytes: backupItems.reduce((sum, item) => sum + item.sizeBytes, 0) } }
    return { ok: true, value: {} }
  })
  await backupRenderer.load()
  await backupRenderer.findButton('维护').props.onClick()
  await backupRenderer.flush()
  await backupRenderer.findButton('备份维护').props.onClick()
  await settle(backupRenderer, 3)
  backupRenderer.setLocale('en')
  await settle(backupRenderer)
  assert.match(backupRenderer.text('settings.section'), /1 backup/)
  assert.doesNotMatch(backupRenderer.text('settings.section'), /份/)

  backupItems = [
    { id: 'b1', name: 'dsh-backup-1.tar.gz', createdAt: 1700000000000, sizeBytes: 1024, dshVersion: '0.2.3-alpha.3' },
    { id: 'b2', name: 'dsh-backup-2.tar.gz', createdAt: 1700001000000, sizeBytes: 2048, dshVersion: '0.2.3-alpha.3' },
  ]
  await backupRenderer.setLocale('zh')
  await settle(backupRenderer)
  // Trigger backup-list refresh by toggling locale or remounting maintenance tab cleanly via fresh reload
  backupRenderer.disposeFactory()

  const twoRenderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.2.3-alpha.3', instanceId: 'i' } }
    if (endpoint === 'check-update') return { ok: false, error: 'offline' }
    if (endpoint === 'health') return { ok: true, value: { uptime: 0, rss: 0, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: backupItems, totalBytes: 3072 } }
    return { ok: true, value: {} }
  })
  await twoRenderer.load()
  await twoRenderer.findButton('维护').props.onClick()
  await twoRenderer.flush()
  await twoRenderer.findButton('备份维护').props.onClick()
  await settle(twoRenderer, 3)
  twoRenderer.setLocale('en')
  await settle(twoRenderer)
  assert.match(twoRenderer.text('settings.section'), /2 backups/)
  assert.doesNotMatch(twoRenderer.text('settings.section'), /份/)
  twoRenderer.disposeFactory()
})

test('P1 switches: FeatureGroups, model-config, and main-model-fallback share unified 34x20 SvcSwitch', async () => {
  const { rpc } = models3Fixture({
    'main-model-fallback-get': () => ({ ok: true, value: { enabled: false, provider: 'deepseek-official', model: 'alt' } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load()

  const assertUnifiedSwitch = (node, label) => {
    assert.equal(node.props.role, 'switch', `${label}: role=switch`)
    assert.equal(node.props.className, 'dshsvc-switch', `${label}: shared dshsvc-switch class`)
    assert.equal(node.props.style.width, '34px', `${label}: unified width`)
    assert.equal(node.props.style.height, '20px', `${label}: unified height`)
    assert.equal(node.props.style.minWidth, 0, `${label}: guard minWidth against coarse-pointer rules`)
    assert.equal(node.props.style.minHeight, 0, `${label}: guard minHeight against coarse-pointer rules`)
    assert.equal(node.props.style.minInlineSize, 0, `${label}: guard minInlineSize against coarse-pointer rules`)
    assert.equal(node.props.style.minBlockSize, 0, `${label}: guard minBlockSize against coarse-pointer rules`)
    assert.equal(node.props.style.boxSizing, 'border-box', `${label}: border-box keeps thumb centered`)
    assert.equal(node.props.style.borderRadius, '999px', `${label}: full pill radius`)
    assert.equal(node.props.style.cornerShape, 'round', `${label}: round corner-shape`)
    assert.equal(node.children[0].props.style.cornerShape, 'round', `${label}: thumb round corner-shape`)
  }

  // 配置 → 功能开关
  await renderer.findButton('配置').props.onClick()
  await settle(renderer)
  assertUnifiedSwitch(renderer.findByTestId('feature-switch-modelUsage'), 'feature-switch-modelUsage')

  // 配置 → 设置栏排序：显隐开关也复用统一 34×20 胶囊开关
  await renderer.findByTestId('config-tab-navOrder').props.onClick()
  await settle(renderer)
  assertUnifiedSwitch(renderer.findByTestId('nav-order-toggle-dsh-service'), 'nav-order-toggle-dsh-service')

  for (const name of ['quota', 'models', 'sessions', 'restart']) {
    const id = name + '-nav-switch'
    assertUnifiedSwitch(renderer.findByTestId(id), id)
    assert.equal(subtreeHas(renderer.findByTestId('settings-shortcuts'), id), true)
  }
  // 模型配置：渠道启用开关、模型启用开关、智能补全开关
  await openModelsRoute(renderer, 'cpa')
  assertUnifiedSwitch(renderer.findByTestId('model-route-enabled'), 'model-route-enabled')
  assertUnifiedSwitch(renderer.findByTestId('model-enabled-m1'), 'model-enabled-m1')
  await openModelsModel(renderer, 'm1')
  assertUnifiedSwitch(renderer.findByTestId('model-smart-toggle'), 'model-smart-toggle')

  // 主模型限额回退开关
  await renderer.findByTestId('models-tab-fallback').props.onClick()
  await settle(renderer)
  assertUnifiedSwitch(renderer.findByTestId('main-model-fallback-switch'), 'main-model-fallback-switch')
  renderer.disposeFactory()
})

test('P1 buttons & surfaces: class-driven hover CSS, rectangular quota/permissions buttons, single-layer health list, crisp quota cards', async () => {
  const injectedStyles = []
  const prevDocument = globalThis.document
  const prevObserver = globalThis.MutationObserver
  globalThis.MutationObserver = class { observe() {} disconnect() {} }
  globalThis.document = {
    body: {},
    head: { appendChild(el) { injectedStyles.push(el.textContent) } },
    createElement() { return { dataset: {}, remove() {} } },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  }
  try {
    const renderer = createRenderer(async (channel, endpoint) => {
      assert.equal(channel, '/dsh-service')
      if (endpoint === 'version') return { ok: true, value: { current: '0.2.3-alpha.3', instanceId: 'i' } }
      if (endpoint === 'check-update') return { ok: false, error: 'offline' }
      if (endpoint === 'health') return { ok: true, value: { uptime: 0, rss: 0, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
      if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checks: [{ id: 'disk', status: 'ok' }] } }
      if (endpoint === 'permissions-plan') return { ok: true, value: { supported: true, planId: 'p1', targetOwner: '1000:1000', items: [{ label: 'DSH_HOME', path: '/home/node/.dsh', owner: '1000:1000', mode: '0755', writable: true }] } }
      if (endpoint === 'quota') {
        return {
          ok: true,
          value: {
            serverTime: Date.now(),
            providers: [
              { provider: 'prov-a', displayName: 'Provider A', adapted: true, kind: 'deepseek', windows: [{ id: 'w1', percent: 25 }] },
              { provider: 'prov-b', displayName: 'Provider B', adapted: true, kind: 'deepseek', windows: [{ id: 'w2', percent: 60 }] },
            ],
          },
        }
      }
      if (endpoint === 'backup-list') {
        return { ok: true, value: { items: [{ id: 'b1', name: 'dsh-backup.tar.gz', createdAt: 1700000000000, sizeBytes: 1024 }], totalBytes: 1024 } }
      }
      return { ok: true, value: {} }
    })
    await renderer.load()

    const css = injectedStyles.join('')
    // P1: 类驱动按钮交互态已注入
    assert.match(css, /\.dshsvc-btn--ghost:hover:not\(:disabled\)/)
    assert.match(css, /\.dshsvc-btn--dangerGhost:hover:not\(:disabled\)/)
    assert.match(css, /\.dshsvc-btn--segment\[aria-pressed="true"\]/)
    // 移动端触控最小尺寸规则必须排除 role=switch，避免把 nav-order-toggle-* 等胶囊开关撑成 44x44 圆形
    assert.match(css, /@media\(pointer:coarse\)\{[^}]*:is\([^)]*button\[data-testid\^=nav-order-\][^)]*\):not\(\[role=switch\]\)\{min-block-size:44px;min-inline-size:44px\}\}/)
    // P2: 顶层 6 标签单行横排不折行
    assert.match(css, /\[data-dshsvc-root\] \.dshsvc-tabs\{[^}]*flex-wrap:nowrap/)
    assert.match(css, /\[data-dshsvc-root\] \.dshsvc-tab\{[^}]*white-space:nowrap/)

    // 额度页：批量刷新复用旋转图标按钮，自定义卡片复用概览页样式；外层包 displaySurface，供应商卡走 raised-bg 与用量统计同构
    await renderer.findButton('额度查询').props.onClick()
    await settle(renderer, 3)
    const batchRefreshBtn = renderer.findByTestId('quota-refresh-visible')
    assert.match(batchRefreshBtn.props.className, /dshsvc-refresh-btn/)
    assert.equal(batchRefreshBtn.props['aria-label'], '刷新全部')
    assert.equal(batchRefreshBtn.props['data-refresh-phase'], 'idle')
    assert.equal(batchRefreshBtn.children[0].type, 'svg')
    const reorderBtn = renderer.findByTestId('quota-reorder-toggle')
    assert.match(reorderBtn.props.className, /dshsvc-overview-customize-btn/)
    assert.equal(reorderBtn.children[0].type, 'svg')
    assert.deepEqual(reorderBtn.children[0].children.map(node => node.type), ['rect', 'rect', 'rect', 'rect'])
    assert.equal(reorderBtn.props.style?.borderRadius, undefined)
    const advBtn = renderer.findByTestId('quota-actions-prov-a')
    assert.match(advBtn.props.className, /dshsvc-btn--ghost/)
    assert.equal(advBtn.props.style?.borderRadius, undefined)
    const quotaSurface = renderer.findByTestId('quota-surface-region')
    assert.equal(quotaSurface.props.style.background, 'transparent')
    assert.equal(renderer.findByTestId('quota-provider-card-prov-a').props.style.background, 'var(--dsh-svc-raised-bg)')

    // 诊断页：health-check-list 不再双层套 border/surface，permissions-toggle 不再 999px 胶囊
    await openHealthPage(renderer)
    await settle(renderer, 2)
    const checkList = renderer.findByTestId('health-check-list')
    assert.equal(checkList.props.style.border, undefined, 'health-check-list drops redundant nested surface border')
    assert.equal(checkList.props.style.background, undefined, 'health-check-list drops redundant nested surface background')
    const permBtn = renderer.findByTestId('permissions-toggle')
    assert.match(permBtn.props.className, /dshsvc-btn--ghost/)
    assert.equal(permBtn.props.style?.borderRadius, undefined)

    // 备份行尾：导出/恢复/删除统一走紧凑矩形类（dshsvc-btn--row / dshsvc-btn--dangerGhost dshsvc-btn--sm）
    await renderer.findButton('备份维护').props.onClick()
    await settle(renderer, 2)
    const backupRow = renderer.findByTestId('backup-row-b1')
    const buttons = []
    const collectButtons = (node) => {
      if (Array.isArray(node)) { for (const c of node) collectButtons(c); return }
      if (!node || typeof node !== 'object') return
      if (node.type === 'button') buttons.push(node)
      for (const c of node.children || []) collectButtons(c)
    }
    collectButtons(backupRow)
    assert.equal(buttons.length, 3)
    assert.match(buttons[0].props.className, /dshsvc-btn--row/)
    assert.match(buttons[1].props.className, /dshsvc-btn--row/)
    assert.match(buttons[2].props.className, /dshsvc-btn--dangerGhost.*dshsvc-btn--sm/)
    renderer.disposeFactory()
  } finally {
    if (prevDocument === undefined) delete globalThis.document; else globalThis.document = prevDocument
    if (prevObserver === undefined) delete globalThis.MutationObserver; else globalThis.MutationObserver = prevObserver
  }
})

test('P2 modals: sessions clear, archive, and delete confirmation dialogs share SvcConfirmModal contract', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': (payload) => {
      const scope = payload && payload.scope ? payload.scope : 'all'
      if (scope === 'archived') return { ok: true, value: { available: true, items: SESSION_LIST_VALUE.items.filter((item) => item.archived), archivedIds: SESSION_LIST_VALUE.archivedIds, deleted: [] } }
      if (scope === 'deleted') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: [...SESSION_LIST_VALUE.deleted, { id: 'session-deleted-1', title: 'Deleted one', cwd: '/workspace', deletedAt: 3000 }] } }
      return { ok: true, value: SESSION_LIST_VALUE }
    },
    'sessions-archive-plan': (payload) => ({
      ok: true,
      value: {
        planId: 'archive:' + payload.ids.join(','),
        expiresAt: Date.now() + 300000,
        requiresConfirmation: true,
        sessions: payload.ids.map((id) => ({ id, cwd: '/workspace', worktree: 'candidate', worktreeCandidate: { path: '/wt', branch: 'feat' } })),
      },
    }),
    'sessions-delete-plan': () => ({
      ok: true,
      value: {
        planId: 'plan-del-1',
        session: { id: 'session-archived', title: 'Archived one', cwd: '/workspace', bytes: 1024, archived: true },
        consequences: ['deletes-session-log'],
      },
    }),
  }))
  await openSessionManagerList(renderer)

  const assertConfirmDialog = (modalId, cancelId, confirmId) => {
    const modal = renderer.findByTestId(modalId)
    assert.equal(modal.props.role, 'dialog', `${modalId}: role=dialog`)
    assert.equal(modal.props['aria-modal'], true, `${modalId}: aria-modal=true`)
    assert.equal(typeof modal.props['aria-labelledby'], 'string', `${modalId}: aria-labelledby`)
    assert.match(renderer.findByTestId(cancelId).props.className, /dshsvc-btn--ghost/)
    assert.match(renderer.findByTestId(confirmId).props.className, /dshsvc-btn--danger/)
  }

  // 1. Archive modal
  await clickSessionRowAction(renderer, 'session-cold', 'archive')
  await renderer.flush()
  assertConfirmDialog('sessions-archive-modal', 'sessions-archive-cancel', 'sessions-archive-confirm')
  await renderer.findByTestId('sessions-archive-cancel').props.onClick()
  await renderer.flush()

  // 2. Delete modal (on archived session)
  await renderer.findByTestId('sessions-row-delete-session-archived').props.onClick()
  await settle(renderer, 2)
  assertConfirmDialog('sessions-delete-modal', 'sessions-delete-cancel', 'sessions-delete-confirm')
  await renderer.findByTestId('sessions-delete-cancel').props.onClick()
  await renderer.flush()

  // 3. Clear modal (on deleted session)
  await renderer.findByTestId('sessions-filter-deleted').props.onClick()
  await settle(renderer, 2)
  const clearTrigger = renderer.findAllByTestIdPrefix('sessions-row-clear-')[0]
  assert.ok(clearTrigger, 'deleted list exposes a clear button')
  await clearTrigger.props.onClick()
  await settle(renderer, 2)
  assertConfirmDialog('sessions-clear-modal', 'sessions-clear-cancel', 'sessions-clear-confirm')
  await renderer.findByTestId('sessions-clear-cancel').props.onClick()
  await renderer.flush()
  renderer.disposeFactory()
})

test('overview graphical dashboard renders runtime sparkline, backup snapshots, error bars, and navigation links', async () => {
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  const now = Date.now()
  let healthPollCount = 0
  const rssSeries = [100 * 1024 * 1024, 112 * 1024 * 1024, 108 * 1024 * 1024]
  const backupItems = Array.from({ length: 14 }, (_, index) => ({
    id: `bak-${index + 1}`,
    name: `dsh-backup-${index + 1}.tar.gz`,
    sizeBytes: (index + 1) * 1024 * 1024,
    createdAt: new Date(now - (14 - index) * 86400000).toISOString(),
  }))
  // 最新一份在 1 天前 → 7 天新鲜度健康态
  backupItems[backupItems.length - 1].createdAt = new Date(now - 86400000).toISOString()
  const usageErrors = {
    updatedAt: now,
    errors: {
      models: [
        { projectId: '/p1', key: 'm1', provider: 'openai', model: 'gpt-5', code: 'RATE_LIMIT', status: 429, count: 6, message: 'rate limited' },
        { projectId: '/p1', key: 'm2', provider: 'openai', model: 'gpt-5', code: 'TIMEOUT', status: 504, count: 2, message: 'timeout' },
      ],
      tools: [
        { projectId: '/p1', key: 't1', tool: 'bash', code: 'EXIT_1', count: 2, message: 'command failed' },
      ],
    },
  }
  const calls = []
  const renderer = createRenderer(async (channel, endpoint) => {
    calls.push(endpoint)
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'inst-1' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') {
      const rssBytes = rssSeries[Math.min(healthPollCount, rssSeries.length - 1)]
      healthPollCount += 1
      return {
        ok: true,
        value: {
          system: { uptimeSeconds: 3 * 86400 + 3660, usedBytes: rssBytes, load: [1, 2, 3] },
          platform: 'linux',
          arch: 'x64',
          nodeVersion: 'v24.22.3',
          liveSessions: 3,
          activeAgents: 2,
          activeJobs: 1,
        },
      }
    }
    if (endpoint === 'sessions-count') return { ok: true, value: { available: true, persisted: 12 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: backupItems, totalBytes: backupItems.reduce((s, b) => s + b.sizeBytes, 0) } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: usageErrors }
    if (endpoint === 'sessions-list') return { ok: true, value: { items: [] } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { initialStorage: legacyOverviewStorage() })

  await renderer.load()
  await renderer.flush()
  await renderer.advanceTimer(1000)

  // 健康态仅保留状态摘要。
  assert.equal(renderer.hasTest('overview-actionables'), false)
  assert.equal(nodeText(renderer.findByTestId('overview-status')), '所有系统运行正常')
  assert.equal(renderer.hasTest('overview-status-meter'), false)

  assert.match(nodeText(renderer.findByTestId('health-display')), /资源监控.*系统 CPU 占用.*已用内存.*可用内存.*运行时间.*总内存.*平台.*Node 版本/)
  assert.doesNotMatch(nodeText(renderer.findByTestId('health-display')), /运行中|空闲/)
  assert.match(nodeText(renderer.findByTestId('overview-env-platform')), /Linux · x64/)
  assert.match(nodeText(renderer.findByTestId('overview-env-node')), /v24\.22\.3/)
  for (const [field, icon] of [['platform', 'linux'], ['node', 'node']]) {
    const mark = renderer.findByTestId('overview-env-' + field).children[0]
    assert.equal(mark.type, 'svg')
    assert.equal(mark.props['data-runtime-icon'], icon)
    assert.equal(mark.props['aria-hidden'], true)
    assert.ok(mark.children[0].props.d.length > 0)
  }
  assert.match(nodeText(renderer.findByTestId('overview-card-memory')), /100 MB.*每 10 秒采样走势/)
  await renderer.advanceTimer(600)
  assert.match(nodeText(renderer.findByTestId('overview-card-sessions')), /存活会话.*3.*持久化会话.*12.*活跃占持久化 25%/)
  assert.match(nodeText(renderer.findByTestId('overview-card-load')), /平均负载.*1.00/)
  assert.match(nodeText(renderer.findByTestId('overview-card-load-long')), /2.00 \/ 3.00/)
  assert.equal(renderer.hasTest('overview-load-bar'), false)
  assert.match(nodeText(renderer.findByTestId('overview-card-uptime')), /运行时间3天1小时1分钟/)
  assert.match(renderer.findByTestId('overview-uptime-value').props.title, /累计运行 73 小时 1 分钟 · 启动于 \d{4}-\d{2}-\d{2}/)

  // 推进两次 10 秒健康轮询 → RSS 采样折线生长出趋势路径、范围与变化徽标。
  await renderer.advanceTimer(10000)
  await renderer.advanceTimer(10000)
  const memoryCardText = nodeText(renderer.findByTestId('overview-card-memory'))
  assert.match(memoryCardText, /108 MB/)
  assert.match(memoryCardText, /\+8 MB/)
  assert.match(memoryCardText, /100 MB – 112 MB/)
  assert.match(memoryCardText, /3 次采样/)

  // 版本卡美化：双图标徽标，且「更新日志」与状态指示均为无边框轻量样式；
  // 已是最新版本用成功色对勾，不再用柔光圆点或橙色实底。
  assert.equal(renderer.hasTest('version-plugin-icon'), true)
  assert.equal(renderer.hasTest('version-dsh-icon'), true)
  assert.equal(renderer.findByTestId('version-plugin-notes-toggle').props.className, 'dshsvc-version-changelog-btn')
  const statusPills = []
  const collectPills = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(collectPills); return }
    if (node.props?.className === 'dshsvc-version-status-pill') statusPills.push(node)
    if (node.children) collectPills(node.children)
  }
  collectPills(renderer.findByTestId('version-card'))
  assert.equal(statusPills.length, 2)
  for (const pill of statusPills) {
    assert.equal(pill.type, 'div', 'up-to-date status stays non-interactive')
    assert.equal(pill.props.style.border, 0, 'version status indicator must not use bordered pill UI')
    assert.equal(pill.props.style.background, 'transparent', 'up-to-date status keeps a transparent background')
    assert.equal(pill.props.style.color, 'var(--dsw-alias-label-secondary)')
    const check = pill.children.find((child) => child?.props?.['aria-hidden'] === true)
    assert.ok(check, 'up-to-date status renders a check mark')
    assert.equal(check.props.style.color, 'var(--dsh-svc-success)')
    assert.ok(check.children.some((child) => child?.type === 'svg' && child.children?.[0]?.props?.d === 'M20 6 9 17l-5-5'), 'the status mark is a check glyph')
  }

  // 自定义面板已移除备份快照摘要卡。
  assert.equal(renderer.hasTest('overview-backup-card'), false, 'backup snapshot card has been removed')
  await renderer.findByTestId('overview-customize-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-customize-panel'), true)
  assert.equal(renderer.hasTest('overview-widget-item-backup'), false, 'backup widget is removed from customizer')

  // 48 小时报错对比条（模型 8 次 80% / 工具 2 次 20%）+ 展开后的横向占比条。
  const errorsBar = renderer.findByTestId('overview-errors-bar')
  assert.match(nodeText(errorsBar), /模型 8 次 \(80%\).*工具 2 次 \(20%\)/)
  await renderer.findButton('模型报错（2 类）').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-error-bar-model-0'), true)
  assert.equal(renderer.hasTest('overview-error-bar-model-1'), true)

  assert.equal(renderer.hasTest('overview-goto-sessions'), false, 'live sessions stat card no longer renders a jump link')
  assert.equal(calls.includes('backup-create'), false, 'overview must never create a backup')
  assert.equal(calls.includes('cleanup-history'), false, 'overview must not fire unrequested space-cleanup RPCs')
  assert.equal(calls.includes('usage'), false, 'overview must stay on lightweight usage-errors when usage widget is off')
  assert.equal(calls.filter(ep => ep === 'quota').length, 1, 'overview reads quota once')

  // 恢复默认清理持久化，避免影响同进程其它用例（面板仍处于展开态，直接点恢复默认）。
  await renderer.findByTestId('overview-customize-reset').props.onClick()
  await renderer.flush()

  renderer.disposeFactory()
})

test('overview modular widgets support today-focused usage chart, opt-in cards, reordering, required cards, and reset', async () => {
  const calls = []
  const today = new Date()
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const yesterdayKey = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  const rpc = async (channel, endpoint, payload = {}) => {
    calls.push(endpoint)
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'inst-w' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.5', upToDate: false }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 120, rssBytes: 64 * 1024 * 1024, platform: 'linux', arch: 'x64', nodeVersion: 'v24.22.3', liveSessions: 1, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'sessions-count') return { ok: true, value: { available: true, persisted: 5 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'usage' || endpoint === 'usage-refresh') {
      return {
        ok: true,
        value: {
          updatedAt: Date.now(),
          indexedSessions: 2,
          projects: [{ id: '/p1', title: 'Project One' }],
          days: {
            [yesterdayKey]: { totals: { steps: 20, inputTokens: 4000, outputTokens: 2000, cacheReadTokens: 4000, cacheWriteTokens: 0 }, projects: [] },
            [todayKey]: {
              totals: { steps: 12, inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 3000, cacheWriteTokens: 0 },
              projects: [
                {
                  id: '/p1',
                  models: [
                    { id: 'deepseek/deepseek-chat', totals: { steps: 8, inputTokens: 600, outputTokens: 600, cacheReadTokens: 2400, cacheWriteTokens: 0 } },
                    { id: 'anthropic/claude-sonnet', totals: { steps: 4, inputTokens: 400, outputTokens: 400, cacheReadTokens: 600, cacheWriteTokens: 0 } },
                  ],
                },
              ],
            },
          },
        },
      }
    }
    if (endpoint === 'cleanup-history') {
      return {
        ok: true,
        value: {
          latest: {
            scannedAt: new Date().toISOString(),
            eligibleBytes: 128 * 1024 * 1024,
            system: { bytes: 1024 * 1024 * 1024, disk: { total: 100 * 1024 * 1024 * 1024, free: 40 * 1024 * 1024 * 1024, available: 38 * 1024 * 1024 * 1024 } },
          },
          history: [
            { scannedAt: new Date(Date.now() - 2 * 86400000).toISOString(), bytes: 960 * 1024 * 1024 },
            { scannedAt: new Date(Date.now() - 5 * 86400000).toISOString(), bytes: 900 * 1024 * 1024 },
          ],
        },
      }
    }
    if (endpoint === 'git-activity') {
      const currentYear = new Date().getFullYear()
      const requestedYear = Number(payload?.year)
      const year = Number.isInteger(requestedYear) ? requestedYear : currentYear
      const todayKey = year === currentYear ? new Date().toLocaleDateString('en-CA') : `${year}-06-15`
      return {
        ok: true,
        value: {
          generatedAt: Date.now(),
          available: true,
          year,
          years: [currentYear, currentYear - 1],
          repos: [
            { id: 'r1', name: 'dsh-service', commits: year === currentYear ? 12 : 57 },
            ...(year === currentYear ? [{ id: 'r2', name: 'workstation', commits: 5 }] : []),
          ],
          days: year === currentYear
            ? { [todayKey]: { total: 17, repos: { r1: 12, r2: 5 } } }
            : Object.fromEntries([2, 3, 5, 6, 10, 11, 20].map((total, i) => [
                `${year}-06-${10 + i}`, { total, repos: { r1: total } },
              ])),
        },
      }
    }
    if (endpoint === 'diagnostics') {
      return {
        ok: true,
        value: {
          status: 'ok',
          checkedAt: Date.now(),
          checks: [
            { id: 'node-version', status: 'ok', detail: 'v24.22.3:24' },
            { id: 'plugins', status: 'warning', detail: '10:0:1:0' },
          ],
        },
      }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }

  const renderer = createRenderer(rpc)
  await renderer.load()
  await renderer.flush()

  // 默认态包含近 7 天走势。
  assert.equal(renderer.hasTest('overview-usage-trend-card'), true)
  for (const testId of ['overview-backup-card', 'overview-subagent-card', 'overview-diagnostics-card']) {
    assert.equal(renderer.hasTest(testId), false, `${testId} should be hidden by default`)
  }
  for (const testId of ['overview-usage-card', 'overview-storage-card', 'overview-git-card']) {
    assert.equal(renderer.hasTest(testId), true, `${testId} should be visible by default`)
  }
  for (const ep of ['skills-list', 'subagent-route', 'diagnostics']) {
    assert.equal(calls.includes(ep), false, `default overview must not call ${ep}`)
  }
  assert.equal(calls.includes('usage-refresh'), false)
  for (const ms of [600, 1500, 2200, 2500]) await renderer.advanceTimer(ms)
  for (const ep of ['usage', 'usage-refresh', 'cleanup-history', 'git-activity']) {
    assert.equal(calls.includes(ep), true, `default overview must call ${ep}`)
  }
  const clickableUpdatePill = renderer.findButton('有新版本：0.3.0-rc.5')
  assert.equal(clickableUpdatePill.props.style.border, 0, 'clickable update status stays borderless')
  assert.match(nodeText(renderer.findByTestId('overview-status')), /^有 \d+ 条提示/)
  assert.equal(renderer.hasTest('overview-status-meter'), false)
  assert.match(nodeText(renderer.findByTestId('overview-actionables')), /检测到新版本可用/)

  // 打开自定义面板，直接拖网格里的卡片，把「版本信息」与「资源监控」互换。
  await renderer.findByTestId('overview-customize-toggle').props.onClick()
  await renderer.flush()
  const savedOrder = () => JSON.parse(localStorage.getItem('dsh-service-overview-widgets'))?.order.slice(0, 3)
  // 尚未持久化时按默认顺序；网格里的三张卡片据此纵向排布，拖动目标按卡片实际矩形命中，间隙归到最近的一张。
  const currentOrder = () => (savedOrder() || ['status', 'version', 'runtime']).filter((id) => ['status', 'version', 'runtime'].includes(id))
  const GRID = '.dshsvc-overview-grid'
  const gridOf = () => {
    const ids = currentOrder()
    const cells = ids.map((id, i) => ({ dataset: { widget: id }, getBoundingClientRect: () => ({ top: i * 60, bottom: i * 60 + 54, left: 0, right: 300 }) }))
    return { children: cells, getBoundingClientRect: () => ({ top: 0, bottom: 180, left: 0, right: 300 }) }
  }
  const dragCard = async (id, y, { cancel = false, afterMove } = {}) => {
    let captured
    const grip = () => renderer.findByTestId(`overview-card-grip-${id}`).props
    const grid = gridOf()
    grid.setPointerCapture = pid => { captured = pid }
    const gridProps = () => renderer.findNode(n => n.props?.className === 'dshsvc-overview-grid').node.props
    const event = { pointerType: 'touch', pointerId: 7, button: 0, clientX: 23, clientY: currentOrder().indexOf(id) * 60 + 25,
      currentTarget: { closest: selector => (selector === GRID ? grid : null) },
      preventDefault() {}, stopPropagation() {} }
    grip().onPointerDown(event)
    assert.equal(captured, 7, 'the grid captures the pointer on grip press')
    event.currentTarget = grid
    assert.equal(renderer.findByTestId(`overview-card-bar-${id}`).props.className, 'dshsvc-overview-card-bar')
    event.clientY = y
    gridProps().onPointerMove(event)
    await renderer.flush()
    if (afterMove) afterMove()
    if (cancel) gridProps().onPointerCancel(event)
    else gridProps().onPointerUp(event)
    await renderer.flush()
  }
  await dragCard('version', 150, { cancel: true })
  assert.equal(savedOrder(), undefined, 'a cancelled drag persists nothing')
  await dragCard('version', 118, { afterMove: () => {
    // 拖动中：被拖的卡片置灰，目标卡片高亮；两者都在卡片节点上，由属性选择器承接样式。
    assert.equal(renderer.findNode((node) => node.props?.['data-widget'] === 'version').node.props['data-dragging'], 'true')
    assert.equal(renderer.findNode((node) => node.props?.['data-widget'] === 'runtime').node.props['data-drop-target'], 'true')
  } }) // 两张卡片之间的间隙
  assert.deepEqual(savedOrder(), ['status', 'runtime', 'version'])
  assert.equal(renderer.findNode((node) => node.props?.['data-widget'] === 'version').node.props['data-dragging'], undefined, 'drag state clears after drop')
  const draggedGridText = nodeText(renderer.findNode((node) => node.props?.className === 'dshsvc-overview-grid').node)
  assert.ok(draggedGridText.indexOf('版本信息') > draggedGridText.indexOf('资源监控'), 'dragging down one card must swap the adjacent cards')
  await dragCard('version', 88)
  assert.deepEqual(savedOrder(), ['status', 'version', 'runtime'])
  assert.equal(renderer.hasTest('overview-widget-item-skills'), false, 'skills overview widget has been removed')
  assert.equal(renderer.hasTest('overview-widget-item-diagnostics'), false, 'diagnostics overview widget has been removed')
  assert.equal(renderer.hasTest('overview-widget-item-backup'), false, 'backup overview widget has been removed')
  assert.equal(renderer.hasTest('overview-widget-item-subagent'), false, 'subagent overview widget has been removed')
  assert.equal(renderer.findByTestId('overview-widget-toggle-usageTrend').props['aria-checked'], true)
  // 键盘等价：聚焦手柄后 ↑ 按顺序移动一位；手柄只在自定义模式下存在，完成后面板与手柄一并消失。
  renderer.findByTestId('overview-card-grip-runtime').props.onKeyDown({ key: 'ArrowUp', preventDefault() {} })
  await renderer.flush()
  assert.deepEqual(savedOrder(), ['status', 'runtime', 'version'])
  await renderer.findByTestId('overview-customize-done').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-card-grip-runtime'), false)
  assert.equal(renderer.findByTestId('overview-widgets-container').props['data-arrange'], undefined)

  assert.equal(calls.includes('usage'), true, 'opt-in usage widgets paint cached usage immediately')
  assert.equal(calls.includes('usage-refresh'), true, 'opt-in usage widgets automatically sync fresh usage on overview')
  assert.equal(calls.includes('cleanup-scan'), false, 'opt-in storage widget never triggers disk scan')

  // 今日模型用量卡聚焦今日：Token 构成条 + 缓存命中率 + 今日模型占比排行（不含 7 天柱图）。
  const todayUsageText = nodeText(renderer.findByTestId('overview-usage-card'))
  assert.match(todayUsageText, /今日模型用量.*5千.*12.*75\.0%/)
  const todayNumber = renderer.findByTestId('overview-token-today')
  assert.equal(todayNumber.props.title, '5,000 token')
  assert.equal(todayNumber.children[0].children[1].props.className, 'dshsvc-kpi-unit')
  assert.equal(nodeText(todayNumber.children[0].children[1]), '千')
  assert.equal(todayNumber.type, 'span')
  assert.equal(todayNumber.props.onClick, undefined)
  assert.match(renderer.findByTestId('overview-refresh-usage').props.title, /上次更新：/)
  assert.match(renderer.findByTestId('overview-refresh-storage').props.title, /扫描于/)
  assert.equal(renderer.hasTest('overview-usage-composition'), true)
  assert.equal(renderer.hasTest('overview-usage-models'), true)
  assert.equal(renderer.hasTest('overview-usage-model-deepseek/deepseek-chat'), true)
  assert.equal(renderer.findByTestId('overview-usage-share-deepseek/deepseek-chat').props.style.width, '72%')
  assert.equal(parseFloat(renderer.findByTestId('overview-usage-share-anthropic/claude-sonnet').props.style.width).toFixed(1), '28.0')
  assert.equal(renderer.hasTest('overview-usage-bars'), false)

  // 近 7 天用量走势独立成卡：展示 7 天总计、日均、峰值与 7 日堆叠柱 + 折线组合图。
  assert.match(nodeText(renderer.findByTestId('overview-usage-trend-card')), /近 7 天用量走势.*1\.5万/)
  assert.equal(renderer.hasTest('overview-usage-trend-bars'), true)
  assert.equal(renderer.hasTest('overview-usage-trend-line'), true)
  assert.equal(renderer.hasTest('overview-usage-trend-avg-line'), true)
  assert.equal(nodeText(renderer.findByTestId('overview-usage-trend-avg-label')), '日均2.14千')
  const trendPlot = renderer.findNode(node => node.props?.className === 'dshsvc-overview-trend-plot').node
  assert.deepEqual(trendPlot.children.filter(child => child?.props?.style?.borderTop).map(child => child.props['data-testid']), ['overview-usage-trend-avg-line'])
  assert.equal(renderer.findNode(node => node.props?.['data-peak'] === true).node.props.style.background, 'var(--dsh-svc-brand)')
  assert.match(renderer.findNode(node => node.props?.['data-today'] === true && node.props.className === 'dshsvc-overview-trend-dot').node.props.style.border, /solid/)
  assert.match(String(renderer.findByTestId('overview-usage-trend-line').props.d), /^M .* L /)
  assert.equal(renderer.findByTestId('overview-usage-trend-line').props.stroke, 'color-mix(in srgb, #8085ec 65%, var(--dsw-alias-label-primary))')

  // 空间占用与仓库提交活跃度渲染正确：
  assert.match(nodeText(renderer.findByTestId('overview-storage-card')), /空间占用概览.*1 GB.*128 MB.*38 GB/)
  assert.equal(renderer.hasTest('overview-storage-disk-bar'), true)
  assert.equal(renderer.hasTest('overview-storage-trend'), true)
  assert.equal(renderer.findByTestId('overview-storage-trend-line').props.stroke, '#22c55e')
  assert.match(nodeText(renderer.findByTestId('overview-storage-trend')), /近 7 天占用变化.*3 次扫描.*\+124 MB \(\+13\.8%\)/)
  // 磁盘水位条按比例段着色：夹具 100GB 已用 60% → 绿(0–50) + 黄(50–60) 两段，预留段(紫 2%)随后。
  const diskBarDiv = renderer.findByTestId('overview-storage-disk-bar').children.find((child) => child?.props?.['aria-hidden'] === 'true')
  assert.deepEqual(diskBarDiv.children.map((seg) => [seg.props.style.background, seg.props.style.width]), [
    ['var(--dsh-svc-success)', '50%'],
    ['#eab308', '10%'],
    ['#9b7bf5', '2%'],
  ])
  // 增幅徽章四档着色：+124MB 落 100~200MB 档 → 黄色底（防回退到单色 warning）。
  assert.equal(renderer.findByTestId('overview-storage-trend-badge').props.style.background, 'rgba(234,179,8,0.18)')
  assert.match(renderer.findByTestId('overview-storage-trend-badge').props.title, /首次扫描：.*900 MB\n最近扫描：.*1 GB\n净变化：\+124 MB \(\+13\.8%\)/)
  assert.equal(renderer.hasTest('overview-skills-card'), false)
  assert.equal(renderer.hasTest('overview-diagnostics-card'), false)
  assert.equal(renderer.hasTest('overview-backup-card'), false)
  assert.equal(renderer.hasTest('overview-subagent-card'), false)
  const curYear = new Date().getFullYear()
  const gitCardText = nodeText(renderer.findByTestId('overview-git-card'))
  assert.match(gitCardText, new RegExp(`仓库提交活跃度.*${curYear} 年共 17 次提交 · 2 个仓库`))
  assert.equal(renderer.hasTest('overview-git-heatmap'), true)
  // 星期标签列隔行写字：周一/周三/周五/周日（周日为本次补充），周二/周四/周六留空。
  const findByClassInGitCard = (className) => {
    const stack = [renderer.findByTestId('overview-git-card')]
    while (stack.length > 0) {
      const node = stack.pop()
      if (!node || typeof node !== 'object') continue
      if (node.props?.className === className) return node
      if (Array.isArray(node.children)) stack.push(...node.children.slice().reverse())
      else if (node.children && typeof node.children === 'object') stack.push(node.children)
    }
    return null
  }
  assert.deepEqual(
    findByClassInGitCard('dshsvc-git-weekdays').children.flat(Infinity).map((span) => Array.isArray(span.children) ? span.children.join('') : (span.children ?? '')),
    ['周一', '', '周三', '', '周五', '', '周日'],
  )
  // 口径描述随图例同行靠右：容器 flex-end，描述在前、图例（少…）锚最右。
  const findHintRowInGitCard = (node) => {
    const kids = Array.isArray(node.children) ? node.children.flat(Infinity) : []
    for (const child of kids) {
      const text = Array.isArray(child?.children) ? child.children.join('') : String(child?.children ?? '')
      if (child?.props && text === '全部作者 · 本地全部分支（按提交去重）') return node
    }
    for (const child of kids) {
      if (child && typeof child === 'object') {
        const hit = findHintRowInGitCard(child)
        if (hit) return hit
      }
    }
    return null
  }
  const gitHintRow = findHintRowInGitCard(renderer.findByTestId('overview-git-card'))
  assert.ok(gitHintRow, 'scope hint row must exist inside the git card')
  assert.equal(gitHintRow.props.style.justifyContent, 'flex-end')
  assert.match(nodeText(gitHintRow.children[1]), /少/)
  assert.equal(renderer.hasTest('overview-git-repo-dsh-service'), true)
  await renderer.findByTestId('overview-git-repo-dsh-service').props.onClick()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('overview-git-card')), new RegExp(`dsh-service · ${curYear} 年共 12 次提交`))
  await renderer.findByTestId('overview-git-clear-filter').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-git-ranges'), false)
  assert.match(nodeText(renderer.findByTestId('overview-git-card')), new RegExp(`${curYear} 年共 17 次提交 · 2 个仓库`))
  assert.deepEqual(
    renderer.findByTestId('overview-git-years').children.flat(Infinity).map((btn) => btn.props?.['data-testid']),
    [`overview-git-year-${curYear - 1}`, `overview-git-year-${curYear}`],
    'year switcher renders chronologically left-to-right even when host returns years descending',
  )
  const builtClientText = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(
    builtClientText,
    /\.dshsvc-git-year-btn\[aria-pressed="true"\]\{background:var\(--dsh-svc-brand,#2563eb\);color:var\(--dsh-svc-brand-text,#fff\)\}/,
    'active year button uses theme-aware --dsh-svc-brand-text instead of hardcoded white',
  )
  await renderer.findByTestId(`overview-git-year-${curYear - 1}`).props.onClick()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('overview-git-card')), new RegExp(`${curYear - 1} 年共 57 次提交 · 1 个仓库`))
  const gitLevel = (day) => renderer.findByTestId(`overview-git-cell-${curYear - 1}-06-${day}`).props['data-level']
  assert.deepEqual([10, 11, 12, 13, 14, 15, 16, 17].map(gitLevel), [1, 2, 2, 3, 3, 4, 4, 0])
  const colors = ['#eff2f5', '#cdf4d6', '#aceebb', '#4ac26b', '#2da44e']
  for (const [level, day] of [17, 10, 11, 13, 15].entries()) {
    const cell = renderer.findByTestId(`overview-git-cell-${curYear - 1}-06-${day}`).props.style
    const legend = renderer.findByTestId(`overview-git-legend-${level}`).props.style
    assert.equal(cell.background, `var(--dsh-svc-git-${level}, ${colors[level]})`)
    assert.equal(legend.background, cell.background)
    assert.equal(legend.opacity, undefined)
  }

  // 卡片内「查看」可直接跳至对应主/子页。
  await renderer.findByTestId('overview-goto-usage-trend').props.onClick()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('usage-region-header')), /M\/B/)
  await renderer.findByTestId('usage-token-format').props.onClick()
  await renderer.flush()
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('overview-usage-card')), /今日模型用量.*5K.*12.*75\.0%/)
  assert.match(nodeText(renderer.findByTestId('overview-usage-trend-card')), /近 7 天用量走势.*15K/)
  await renderer.findByTestId('overview-goto-storage').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('maintenance-tab-cleanup').props['aria-selected'], 'true')
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('overview-customize-toggle').props.onClick()
  await renderer.flush()

  // 顺序生效：资源监控在版本信息之前（检查网格卡片区，不受顶部固定顺序开关芯片干扰）。
  const reorderedGridText = nodeText(renderer.findNode((node) => node.props?.className === 'dshsvc-overview-grid').node)
  assert.ok(reorderedGridText.indexOf('版本信息') > reorderedGridText.indexOf('资源监控'), 'reordered runtime card precedes version card')

  // 关闭全部可选卡后仍保留状态和版本；恢复默认重新打开其余默认卡。
  for (const id of ['runtime', 'usage', 'usageTrend', 'storage', 'gitActivity', 'actions']) {
    await renderer.findByTestId(`overview-widget-toggle-${id}`).props.onClick({ stopPropagation() {} })
  }
  await renderer.flush()
  const remaining = renderer.findNode(node => node.props?.className === 'dshsvc-overview-grid').node.children.flat(Infinity)
  assert.deepEqual(remaining.map(node => node.props['data-widget']).sort(), ['status', 'version'])

  await renderer.findByTestId('overview-customize-reset').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-widgets-empty'), false)
  assert.equal(renderer.hasTest('version-card'), true)
  assert.equal(renderer.hasTest('overview-usage-card'), true)
  assert.equal(renderer.hasTest('overview-usage-trend-card'), true)
  assert.equal(renderer.hasTest('overview-storage-card'), true)
  assert.equal(renderer.hasTest('overview-git-card'), true)
  assert.equal(renderer.hasTest('overview-subagent-card'), false)
  assert.equal(renderer.hasTest('overview-diagnostics-card'), false)
  assert.equal(renderer.hasTest('overview-backup-card'), false)

  renderer.disposeFactory()
})

test('overview git activity widget respects the independent gitActivity feature toggle', async () => {
  const calls = []
  const currentYear = new Date().getFullYear()
  const todayKey = new Date().toLocaleDateString('en-CA')
  const gitValue = {
    generatedAt: Date.now(),
    available: true,
    year: currentYear,
    years: [currentYear, currentYear - 1],
    repos: [{ id: 'r1', name: 'repo', commits: 4 }],
    days: { [todayKey]: { total: 4, repos: { r1: 4 } } },
  }
  const rpc = async (channel, endpoint, payload) => {
    calls.push(endpoint)
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'git-gate' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1024, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'git-activity') return { ok: true, value: gitValue }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }
  const renderer = createRenderer(rpc, {
    featureSettings: { gitActivity: false },
    initialStorage: {
      'dsh-service-overview-widgets': JSON.stringify({ order: ['gitActivity'], enabled: { gitActivity: true } }),
    },
  })
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  await renderer.load()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-git-card'), false, 'disabled gitActivity hides an enabled persisted widget')
  assert.equal(calls.includes('git-activity'), false, 'disabled gitActivity issues no RPC')
  await renderer.findByTestId('overview-customize-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-widget-item-gitActivity'), false, 'disabled gitActivity hides the widget from customizer')

  const dictionaries = renderer.dictionaries('dsh-service')
  assert.equal(dictionaries.zh['features.gitActivity'], '仓库提交活跃度')
  assert.equal(dictionaries.en['features.gitActivity'], 'Git commit activity')
  assert.equal(dictionaries.zh['features.desc.gitActivity'], '在概览统计工作区本地 Git 分支的每日提交活跃度')
  assert.equal(dictionaries.en['features.desc.gitActivity'], 'Track daily local Git branch commit activity in the overview')

  await renderer.setFeature('gitActivity', true)
  await renderer.flush()
  await renderer.advanceTimer(2500)
  assert.equal(calls.includes('git-activity'), true, 'enabling gitActivity loads the persisted widget')
  assert.match(nodeText(renderer.findByTestId('overview-git-card')), /仓库提交活跃度.*4 次提交/)
  renderer.disposeFactory()
})

test('overview git activity uses the host cache when the page returns to foreground', async () => {
  const previousDocument = globalThis.document
  const visListeners = new Set()
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener(type, handler) { if (type === 'visibilitychange') visListeners.add(handler) },
    removeEventListener(type, handler) { if (type === 'visibilitychange') visListeners.delete(handler) },
  }
  const fireVisibility = (state) => {
    globalThis.document.visibilityState = state
    for (const handler of [...visListeners]) handler()
  }
  const calls = []
  const currentYear = new Date().getFullYear()
  const todayKey = new Date().toLocaleDateString('en-CA')
  const valueFor = (count) => ({
    generatedAt: Date.now(),
    available: true,
    year: currentYear,
    years: [currentYear],
    repos: [{ id: 'r1', name: 'repo', commits: count }],
    days: { [todayKey]: { total: count, repos: { r1: count } } },
  })
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  let renderer
  try {
    renderer = createRenderer(async (channel, endpoint, payload) => {
      if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'git-visible' } }
      if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
      if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1024, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
      if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
      if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
      if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
      if (endpoint === 'git-activity') {
        calls.push({ ...payload })
        return { ok: true, value: valueFor(payload.force === true ? 5 : 3) }
      }
      throw new Error(`unexpected endpoint ${endpoint}`)
    }, {
      initialStorage: {
        'dsh-service-overview-widgets': JSON.stringify({ order: ['gitActivity'], enabled: { gitActivity: true } }),
      },
    })
    await renderer.load()
    await renderer.flush()
    await renderer.advanceTimer(2500)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].force, false)
    assert.ok(visListeners.size >= 1, 'enabled git activity widget subscribes to visibilitychange')
    assert.match(nodeText(renderer.findByTestId('overview-git-card')), /3 次提交/)

    fireVisibility('hidden')
    await renderer.flush()
    assert.equal(calls.length, 1, 'hiding the page does not issue a refresh')

    fireVisibility('visible')
    await renderer.flush()
    await renderer.advanceTimer(2500)
    assert.equal(calls.length, 2, 'returning to foreground refreshes the active widget')
    assert.equal(calls[1].force, false, 'foreground refresh respects the host cache')
    assert.match(nodeText(renderer.findByTestId('overview-git-card')), /3 次提交/)
  } finally {
    renderer?.disposeFactory()
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
})

test('overview git activity keeps the newest year response and ignores stale or mismatched years', async () => {
  const currentYear = new Date().getFullYear()
  const previousYear = currentYear - 1
  const currentDay = new Date().toLocaleDateString('en-CA')
  const valueFor = (year, count) => ({
    generatedAt: Date.now(),
    available: true,
    year,
    years: [currentYear, previousYear],
    repos: [{ id: 'r1', name: 'repo', commits: count }],
    days: { [year === currentYear ? currentDay : `${year}-06-15`]: { total: count, repos: { r1: count } } },
  })
  const pending = []
  let gitRequests = 0
  let returnMismatchedYear = false
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'git-race' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1024, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'git-activity') {
      gitRequests += 1
      if (returnMismatchedYear) return { ok: true, value: valueFor(previousYear, 99) }
      if (gitRequests === 1) return { ok: true, value: valueFor(currentYear, 1) }
      return new Promise((resolve) => {
        pending.push({ year: payload.year, resolve })
      })
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, {
    initialStorage: {
      'dsh-service-overview-widgets': JSON.stringify({ order: ['gitActivity'], enabled: { gitActivity: true } }),
    },
  })
  await renderer.load()
  await renderer.flush()
  await renderer.advanceTimer(2500)
  assert.match(nodeText(renderer.findByTestId('overview-git-card')), new RegExp(`${currentYear} 年共 1 次提交`))
  assert.equal(renderer.findByTestId(`overview-git-cell-${currentDay}`).props['data-level'], 1)

  await renderer.findByTestId(`overview-git-year-${previousYear}`).props.onClick()
  await renderer.flush()
  assert.equal(pending.length, 1)
  assert.equal(pending[0].year, previousYear)
  assert.equal(renderer.hasTest(`overview-git-year-${currentYear}`), true, 'year switcher stays available while the new year loads')
  assert.match(nodeText(renderer.findByTestId('overview-git-card')), /加载中/)
  assert.equal(renderer.findByTestId('overview-loading-git').props.role, 'status')
  assert.doesNotMatch(nodeText(renderer.findByTestId('overview-git-card')), new RegExp(`${currentYear} 年共 1 次提交`), 'old-range numbers must not masquerade as the newly selected year')

  await renderer.findByTestId(`overview-git-year-${currentYear}`).props.onClick()
  await renderer.flush()
  assert.equal(pending.length, 2)
  assert.equal(pending[1].year, currentYear)

  pending[1].resolve({ ok: true, value: valueFor(currentYear, 7) })
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-loading-git'), false)
  assert.match(nodeText(renderer.findByTestId('overview-git-card')), new RegExp(`${currentYear} 年共 7 次提交`))

  pending[0].resolve({ ok: true, value: valueFor(previousYear, 9) })
  await renderer.flush()
  const afterStale = nodeText(renderer.findByTestId('overview-git-card'))
  assert.match(afterStale, new RegExp(`${currentYear} 年共 7 次提交`), 'late older-year response must not replace newer data')
  assert.doesNotMatch(afterStale, /9 次提交/)

  returnMismatchedYear = true
  await renderer.findByTestId('overview-refresh-git').props.onClick()
  await renderer.flush()
  const afterMismatch = nodeText(renderer.findByTestId('overview-git-card'))
  assert.match(afterMismatch, new RegExp(`${currentYear} 年共 7 次提交`), 'a response for another year is rejected')
  assert.doesNotMatch(afterMismatch, /99 次提交/)
  assert.equal(renderer.hasTest('overview-git-stale'), true, 'failed refresh keeps same-year data marked stale')
  renderer.disposeFactory()
})

test('overview hides backup snapshot card when backupMaintenance is disabled and summarizes mixed alerts by highest severity', async () => {
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: true, value: null }
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'inst-2' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.5', upToDate: false }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: false, error: 'health-down' }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: true, planId: 'p1', targetOwner: '1000:1000', items: [{ label: 'DSH_HOME', path: '/tmp', owner: '0:0', mode: '0555', writable: false }] } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { featureSettings: { backupMaintenance: false, sessionManager: false }, initialStorage: legacyOverviewStorage() })

  await renderer.load()
  await renderer.flush()

  assert.equal(renderer.hasTest('overview-backup-card'), false, 'backup snapshot card respects backupMaintenance feature gate')
  assert.equal(renderer.hasTest('overview-goto-sessions'), false, 'live sessions stat card does not render a jump link')
  await renderer.findByTestId('overview-customize-toggle').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-widget-item-backup'), false, 'disabled backupMaintenance hides backup widget from customizer')
  assert.equal(nodeText(renderer.findByTestId('overview-status')), '有 3 项需要处理')
  assert.equal(renderer.hasTest('overview-status-meter'), false)
  renderer.disposeFactory()
})

test('backup page renders KPI overview, separated record rows, and graphical estimate breakdown on demand', async () => {
  const now = Date.now()
  // 「最新备份」夹具取本地今日零点：用「一小时前」会在零点后的一小时内落到昨天，令「今天」断言间歇失败。
  const startOfToday = new Date(now)
  startOfToday.setHours(0, 0, 0, 0)
  const items = [
    { id: 'bk-new', name: 'dsh-backup-new.tar.gz', sizeBytes: 4 * 1024 * 1024, createdAt: startOfToday.toISOString(), dshVersion: '0.3.0-rc.4' },
    { id: 'bk-mid', name: 'dsh-backup-mid.tar.gz', sizeBytes: 2 * 1024 * 1024, createdAt: new Date(now - 2 * 86400_000).toISOString(), dshVersion: '0.3.0-rc.4' },
    { id: 'bk-old', name: 'dsh-backup-old.tar.gz', sizeBytes: 1 * 1024 * 1024, createdAt: new Date(now - 5 * 86400_000).toISOString(), dshVersion: '0.2.3-alpha.3' },
  ]
  const calls = []
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    calls.push(endpoint)
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'inst-bk' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 120, rssBytes: 64 * 1024 * 1024, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'backup-list') return { ok: true, value: { items, totalBytes: 7 * 1024 * 1024 } }
    if (endpoint === 'backup-estimate') {
      return {
        ok: true,
        value: {
          complete: true,
          available: true,
          totalBytes: 10 * 1024 * 1024,
          checkedAt: now,
          sections: {
            sessions: { files: 12, bytes: 7 * 1024 * 1024 },
            config: { files: 3, bytes: 1 * 1024 * 1024 },
            profiles: { files: 2, bytes: 2 * 1024 * 1024 },
            meta: { files: 1, bytes: 2048 },
          },
          temporary: { requiredBytes: 20 * 1024 * 1024, availableBytes: 200 * 1024 * 1024, sufficient: true },
        },
      }
    }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()

  assert.equal(renderer.hasTest('backup-overview-panel'), true)
  assert.equal(renderer.findByTestId('backup-toolbar-actions').props.className, 'dshsvc-backup-toolbar-actions')
  assert.equal(renderer.findButton('创建备份').props['data-variant'], undefined)
  assert.match(renderer.findButton('创建备份').props.className, /dshsvc-btn--primary/)
  assert.match(nodeText(renderer.findByTestId('backup-kpi-storage')), /7 MB/)
  assert.match(nodeText(renderer.findByTestId('backup-kpi-storage')), /3 份/)
  assert.match(nodeText(renderer.findByTestId('backup-kpi-storage')), /2 个版本/)
  assert.match(renderer.findByTestId('backup-kpi-storage').props.title, /0\.3\.0-rc\.4 × 2/)
  assert.match(nodeText(renderer.findByTestId('backup-kpi-freshness')), /今天/)
  assert.equal(renderer.hasTest('backup-kpi-grid'), false)
  assert.equal(renderer.hasTest('backup-kpi-versions'), false)
  assert.match(renderer.findByTestId('backup-kpi-freshness').props.title, /7 天内已备份/)
  assert.equal(renderer.hasTest('backup-size-chart'), false)
  assert.equal(renderer.hasTest('backup-row-latest-bk-new'), true)
  assert.equal(renderer.hasTest('backup-row-latest-bk-old'), false)
  assert.equal(renderer.hasTest('backup-row-size-bar-bk-new'), false, 'record rows no longer draw a size bar')
  assert.equal(renderer.findByTestId('backup-row-bk-new').props.style.borderTop, 0, 'the first record has no separator')
  assert.match(renderer.findByTestId('backup-row-bk-mid').props.style.borderTop, /solid/, 'records share one container and are separated by dividers')
  assert.equal(renderer.findByTestId('backup-row-bk-new').children[0].props.className, 'dshsvc-backup-row-main')
  assert.equal(calls.includes('backup-estimate'), false, 'estimate must stay strictly on demand')

  await renderer.findByTestId('backup-estimate').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('backup-estimate-breakdown-bar'), true)
  assert.equal(renderer.hasTest('backup-estimate-space-meter'), true)
  assert.match(nodeText(renderer.findByTestId('backup-estimate-result')), /空间充足/)
  assert.match(nodeText(renderer.findByTestId('backup-estimate-result')), /10%/)
  renderer.disposeFactory()
})

test('backup restore preflight renders metric cards, diff summary bar, and creation shows 4-step tracker', async () => {
  const now = Date.now()
  const item = { id: 'bk-1', name: 'dsh-backup-1.tar.gz', sizeBytes: 2048, createdAt: new Date(now - 60_000).toISOString(), dshVersion: '0.3.0-rc.4' }
  const createGate = Promise.withResolvers()
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'inst-bk2' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 32 * 1024 * 1024, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [item], totalBytes: 2048 } }
    if (endpoint === 'backup-target-profiles') return { ok: true, value: { profiles: [{ name: 'web' }] } }
    if (endpoint === 'backup-inspect') {
      return {
        ok: true,
        value: {
          validForRestore: true,
          archiveFormat: 'v2',
          dshVersion: '0.3.0-rc.4',
          archive: { entryCount: 15, logicalBytes: 4096 },
          sections: { sessions: { files: 10 }, config: { files: ['settings.yaml', 'c.json'] }, profiles: { count: 1 } },
        },
      }
    }
    if (endpoint === 'backup-restore-prepare') {
      return {
        ok: true,
        value: {
          planId: 'plan-1',
          expiresAt: now + 300_000,
          targets: { config: { replace: ['settings.yaml'], remove: [] }, profiles: { upsert: ['web'], patches: ['web'], mapping: [] } },
          diff: {
            version: 1,
            sessions: { counts: { removed: 1, replaced: 2, added: 3, kept: 4 }, items: { removed: ['s0'], replaced: ['s1', 's2'], added: ['s3', 's4', 's5'], kept: ['s6', 's7', 's8', 's9'] } },
            config: { counts: { removed: 0, replaced: 1, added: 0, kept: 0 }, items: { removed: [], replaced: ['settings.yaml'], added: [], kept: [] } },
            profiles: { counts: { removed: 0, replaced: 1, added: 0, kept: 0 }, items: { removed: [], replaced: ['web/package.json'], added: [], kept: [] }, preservedProfilesCount: 0, preservedProfiles: [] },
          },
        },
      }
    }
    if (endpoint === 'backup-progress') return { ok: true, value: { active: true, phase: 'archive', copiedBytes: 2048, totalBytes: 2048, archiveBytes: 1024 } }
    if (endpoint === 'backup-create') {
      await createGate.promise
      return { ok: true, value: { item, items: [item], totalBytes: 2048 } }
    }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('备份维护').props.onClick()
  await renderer.flush()

  await renderer.findButton('恢复').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('backup-preflight-metrics'), true)
  assert.match(nodeText(renderer.findByTestId('backup-preflight-metrics')), /15/)
  assert.match(nodeText(renderer.findByTestId('backup-preflight-metrics')), /4 KB/)
  assert.equal(renderer.hasTest('backup-diff-summary-bar'), true)
  assert.match(nodeText(renderer.findByTestId('backup-diff-summary-bar')), /移除 1/)
  assert.match(nodeText(renderer.findByTestId('backup-diff-summary-bar')), /覆盖 4/)
  assert.match(nodeText(renderer.findByTestId('backup-diff-summary-bar')), /新增 3/)
  assert.match(nodeText(renderer.findByTestId('backup-diff-summary-bar')), /保留 4/)

  await renderer.findButton('取消').props.onClick()
  await renderer.flush()
  const creating = renderer.findButton('创建备份').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('backup-progress-steps'), true)
  assert.match(nodeText(renderer.findByTestId('backup-progress-steps')), /复制.*打包.*校验.*发布/)
  createGate.resolve()
  await creating
  await renderer.flush()
  renderer.disposeFactory()
})

test('skills page renders interactive overview charts, click-to-filter facets, and batch plan breakdown bar', async () => {
  const fixture = createSkillsRpcFixture()
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  // 给 alpha 挂一条已注释且过期标记，覆盖注释覆盖率与待更新筛选
  fixture.state.entries[0].annotated = true
  fixture.state.entries[0].note = { description: '旧注释', usage: '用法', stale: true }
  const renderer = baseSkillRenderer(fixture)
  await renderer.load()
  renderer.mount('settings.section')
  renderer.findButton('维护').props.onClick()
  await renderer.flush()
  renderer.findButton('技能').props.onClick()
  await renderer.flush()
  await renderer.flush()

  assert.equal(renderer.hasTest('skills-overview-panel'), true)
  assert.equal(renderer.hasTest('skills-status-bar'), true)
  assert.equal(renderer.hasTest('skills-notes-bar'), true)
  assert.match(nodeText(renderer.findByTestId('skills-kpi-status')), /4 个/)
  assert.match(nodeText(renderer.findByTestId('skills-kpi-notes')), /67%/)
  assert.match(nodeText(renderer.findByTestId('skills-kpi-notes')), /已注释2/)
  assert.match(nodeText(renderer.findByTestId('skills-kpi-notes')), /待补全1/)
  assert.match(nodeText(renderer.findByTestId('skills-kpi-notes')), /待更新1/)
  assert.equal(renderer.hasTest('skills-filter-note-stale'), true)

  // 点击「仅手动调用」筛选：仅保留 beta，显示活跃筛选条
  renderer.findByTestId('skills-filter-status-manual').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('skills-filter-status-manual').props['aria-pressed'], 'true')
  assert.equal(renderer.hasTest('skills-active-filters'), true)
  assert.equal(renderer.hasTest('skill-entry-beta'), true)
  assert.equal(renderer.hasTest('skill-entry-alpha'), false)

  // 叠加「待更新」筛选：无交集时展示空筛选提示，可一键清除
  renderer.findByTestId('skills-filter-note-stale').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-filtered-empty'), true)
  renderer.findByTestId('skills-clear-filters').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-active-filters'), false)
  assert.equal(renderer.findAllByTestIdPrefix('skill-entry-').length, 4)

  // 点击来源横向柱条筛选：仅保留对应来源条目
  const firstSource = fixture.state.entries[0].source
  renderer.findByTestId('skills-source-bar-' + firstSource).props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('skills-source-bar-' + firstSource).props['aria-pressed'], 'true')
  assert.equal(renderer.hasTest('skill-entry-alpha'), true)
  renderer.findByTestId('skills-source-bar-' + firstSource).props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-active-filters'), false)

  // 打开批量注释并生成计划：渲染 3 色计划构成条
  renderer.findByTestId('skills-batch-toggle').props.onClick()
  await renderer.flush()
  renderer.findByTestId('skills-batch-plan').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('skills-batch-plan-bar'), true)
  renderer.disposeFactory()
})

test('configuration feature switches render summary bar and grouped responsive cards with descriptions', async () => {
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'inst-feat' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1024, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, { featureSettings: { mobileAdaptation: false, healthz: false } })

  await renderer.load()
  await renderer.findButton('配置').props.onClick()
  await renderer.flush()

  assert.equal(renderer.hasTest('features-groups-root'), true)
  assert.equal(renderer.hasTest('features-groups-grid'), true)
  assert.ok(renderer.findByTestId('feature-switch-modelUsage').props['aria-label'])
  assert.match(nodeText(renderer.findByTestId('features-write-mode')), /即时生效/)
  assert.match(nodeText(renderer.findByTestId('features-summary-bar')), /已启用 14 \/ 16 项功能/)
  assert.match(nodeText(renderer.findByTestId('features-group-runtime')), /运行与观测.*3\/3/)
  assert.match(nodeText(renderer.findByTestId('features-group-external')), /外部能力.*0\/1/)
  assert.match(nodeText(renderer.findByTestId('feature-card-gitActivity')), /仓库提交活跃度.*在概览统计工作区本地 Git 分支的每日提交活跃度/)
  assert.equal(renderer.findByTestId('feature-switch-gitActivity').props['aria-checked'], 'true')
  const cardNode = renderer.findByTestId('feature-card-modelUsage')
  assert.match(nodeText(cardNode), /模型统计.*按项目与日期统计 Token、费用与报错/)
  assert.equal(cardNode.props.style.borderLeft, undefined, 'compact grouped list rows have no left accent stripe')
  assert.equal(cardNode.props.style.padding, '10px 16px', 'feature rows share the group header inset')
  assert.equal(renderer.findByTestId('features-summary-bar').props.style.padding, '10px 16px')
  assert.equal(renderer.findByTestId('feature-switch-modelUsage').props['aria-checked'], 'true')
  assert.equal(renderer.findByTestId('feature-switch-healthz').props['aria-checked'], 'false')

  await renderer.findByTestId('feature-switch-healthz').props.onClick()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('features-summary-bar')), /已启用 15 \/ 16 项功能/)
  assert.match(nodeText(renderer.findByTestId('features-group-external')), /外部能力.*1\/1/)
  renderer.disposeFactory()
})

test('quota countdown is natural, imminent state is explicit, and update time moves into the refresh tooltip', async () => {
  const now = Date.now()
  const fetchedAt = new Date(2026, 0, 2, 3, 4, 5).getTime()
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.1.0-rc.7', instanceId: 'quota-copy' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.10.0', latest: '0.10.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'quota') {
      return {
        ok: true,
        value: {
          serverTime: now,
          providers: [
            {
              provider: 'demo', displayName: 'Demo', adapted: true, kind: 'opencode-go', refreshing: false, status: 'ok',
              fetchedAt,
              windows: [
                { id: 'soon', kindKey: 'five-hour', percent: 10, resetsAt: new Date(now + 30_000).toISOString() },
                { id: 'three', kindKey: 'weekly', percent: 20, resetsAt: new Date(now + 3 * 3600_000 + 26 * 60_000 + 30_000).toISOString() },
                { id: 'gone', kindKey: 'monthly', percent: 30, resetsAt: new Date(now - 60_000).toISOString() },
                { id: 'bad', kindKey: 'rolling', percent: 40, resetsAt: 'not-a-date' },
              ],
            },
            {
              provider: 'bad', displayName: 'Bad', adapted: true, kind: 'opencode-go', refreshing: false, status: 'error',
              errorCode: 'network', errorDetail: 'boom', fetchedAt,
              windows: [{ id: 'week', kindKey: 'weekly', percent: 50, stale: true, resetsAt: new Date(now + 3600_000).toISOString() }],
            },
          ],
        },
      }
    }
    if (endpoint === 'quota-refresh') return { ok: false, error: 'not-adapted' }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })

  await renderer.load()
  await renderer.findButton('额度查询').props.onClick()
  await renderer.flush()

  assert.equal(String(renderer.findByTestId('quota-card-reset-demo-soon').children[0]), '即将重置')
  assert.equal(String(renderer.findByTestId('quota-card-reset-demo-three').children[0]), '3 小时 26 分钟后重置')
  assert.match(renderer.findByTestId('quota-card-reset-demo-soon').props.title, /\d{4}-\d{2}-\d{2} 星期[一二三四五六日天] \d{2}:\d{2}:\d{2}/)
  assert.equal(renderer.hasTest('quota-card-reset-demo-gone'), false, 'expired reset times disappear instead of showing a negative countdown')
  assert.equal(renderer.hasTest('quota-card-reset-demo-bad'), false, 'invalid reset times disappear')

  const refresh = renderer.findByTestId('quota-refresh-demo')
  assert.equal(refresh.props['aria-label'], '刷新')
  assert.match(refresh.props.title, /^刷新 · 更新于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  const updated = renderer.findByTestId('quota-updated-demo')
  assert.equal(updated.props.className, 'dshsvc-quota-updated')
  assert.equal(updated.props['data-persistent'], 'false')
  assert.match(nodeText(updated), /^更新于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)

  assert.equal(renderer.hasTest('quota-card-error-inline-bad'), true, 'failed refreshes keep a readable reason alongside cached windows')
  assert.equal(renderer.findByTestId('quota-updated-bad').props['data-persistent'], 'true')
  assert.match(nodeText(renderer.findByTestId('quota-card-error-inline-bad')), /网络/)
  renderer.disposeFactory()
})

test('overview refresh feedback is single-flight, shows one check, and keeps stale storage on failure without scanning', async () => {
  const calls = []
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  const scannedAt = new Date(Date.now() - 60_000).toISOString()
  const historyValue = {
    latest: {
      scannedAt,
      eligibleBytes: 128 * 1024 * 1024,
      system: { bytes: 1024 * 1024 * 1024, disk: { total: 100 * 1024 * 1024 * 1024, free: 40 * 1024 * 1024 * 1024, available: 38 * 1024 * 1024 * 1024 } },
    },
    history: [],
  }
  let historyMode = 'ok'
  let historyResolve = null
  const renderer = createRenderer(async (channel, endpoint) => {
    calls.push(endpoint)
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'b-storage' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1024, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'sessions-count') return { ok: true, value: { available: true, persisted: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'cleanup-history') {
      if (historyMode === 'defer') return new Promise((resolve) => { historyResolve = resolve })
      if (historyMode === 'fail') return { ok: false, error: 'boom' }
      return { ok: true, value: historyValue }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, {
    initialStorage: {
      'dsh-service-overview-widgets': JSON.stringify({
        order: ['status', 'runtime', 'version', 'errors', 'usage', 'usageTrend', 'storage', 'gitActivity'],
        enabled: { status: true, runtime: true, version: true, errors: true, usage: false, usageTrend: false, storage: true, gitActivity: false },
      }),
    },
  })

  await renderer.load()
  await renderer.flush()
  await renderer.flush()
  await renderer.advanceTimer(2200)
  assert.match(nodeText(renderer.findByTestId('overview-storage-card')), /1 GB/)
  assert.equal(renderer.findByTestId('overview-refresh-storage').props['data-refresh-phase'], 'idle', 'automatic reads must not flash a success check')
  assert.equal(calls.includes('cleanup-scan'), false)

  historyMode = 'defer'
  renderer.findByTestId('overview-refresh-storage').props.onClick()
  await renderer.flush()
  const spinning = renderer.findByTestId('overview-refresh-storage')
  assert.equal(spinning.props['data-refresh-phase'], 'spinning')
  assert.equal(spinning.props.disabled, false, 'in-flight refresh keeps keyboard focus')
  assert.equal(spinning.props['aria-disabled'], 'true')
  assert.equal(renderer.findByTestId('overview-refresh-storage').props['data-refresh-busy'], 'true')
  const spinningStatus = renderer.findByTestId('overview-refresh-storage-status')
  assert.equal(spinningStatus.props.role, 'status')
  assert.equal(spinningStatus.props['aria-live'], 'polite')
  assert.equal(String(spinningStatus.children[0]), '刷新中')
  renderer.setLocale('en')
  await renderer.flush()
  assert.equal(String(renderer.findByTestId('overview-refresh-storage-status').children[0]), 'Refreshing', 'live feedback is bilingual')
  renderer.setLocale('zh')
  await renderer.flush()
  assert.ok(renderer.pendingTimerDelays().includes(1000) === false, 'the success timer has not been scheduled before the request settles')
  historyResolve({ ok: true, value: historyValue })
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('overview-refresh-storage').props['data-refresh-phase'], 'success')
  assert.equal(String(renderer.findByTestId('overview-refresh-storage-status').children[0]), '刷新成功')
  assert.ok(renderer.pendingTimerDelays().includes(1000), 'the success check is timed to restore after one second')
  await renderer.advanceTimer(1000)
  assert.equal(renderer.findByTestId('overview-refresh-storage').props['data-refresh-phase'], 'idle')

  historyMode = 'fail'
  renderer.findByTestId('overview-refresh-storage').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('overview-refresh-storage').props['data-refresh-phase'], 'error')
  assert.match(renderer.findByTestId('overview-refresh-storage').props.title, /数据暂时无法读取/)
  assert.match(String(renderer.findByTestId('overview-refresh-storage-status').children[0]), /^刷新失败：数据暂时无法读取/)
  assert.equal(renderer.hasTest('overview-storage-card'), true)
  assert.match(nodeText(renderer.findByTestId('overview-storage-card')), /1 GB/, 'refresh failure keeps the same-range old data')
  assert.match(nodeText(renderer.findByTestId('overview-storage-stale')), /刷新失败.*更新于 \d{4}-\d{2}-\d{2}/)
  assert.equal(calls.includes('cleanup-scan'), false, 'storage refresh only rereads scan history')

  historyMode = 'ok'
  renderer.findByTestId('overview-refresh-storage').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('overview-refresh-storage').props['data-refresh-phase'], 'success')
  assert.ok(renderer.pendingTimerDelays().includes(1000))
  renderer.unmount('settings.section')
  assert.equal(renderer.pendingTimerDelays().includes(1000), false, 'unmounting clears the one-second success timer')
  renderer.disposeFactory()
})

test('overview storage card renders data when an in-flight cleanup-history settles after switching tabs, and preserves stale error across tab switches', async () => {
  const calls = []
  const nodeText = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(nodeText).join('')
    if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
    return ''
  }
  const scannedAt = new Date(Date.now() - 60_000).toISOString()
  const historyValue = {
    latest: {
      scannedAt,
      eligibleBytes: 128 * 1024 * 1024,
      system: { bytes: 1024 * 1024 * 1024, disk: { total: 100 * 1024 * 1024 * 1024, free: 40 * 1024 * 1024 * 1024, available: 38 * 1024 * 1024 * 1024 } },
    },
    history: [],
  }
  let historyMode = 'defer'
  let historyResolve = null
  const renderer = createRenderer(async (_channel, endpoint) => {
    calls.push(endpoint)
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'b-storage-tab' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1024, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'sessions-count') return { ok: true, value: { available: true, persisted: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'cleanup-history') {
      if (historyMode === 'defer') return new Promise((resolve) => { historyResolve = resolve })
      if (historyMode === 'fail') return { ok: false, error: 'boom' }
      return { ok: true, value: historyValue }
    }
    return { ok: false, error: 'not relevant' }
  }, {
    initialStorage: {
      'dsh-service-overview-widgets': JSON.stringify({
        order: ['status', 'runtime', 'version', 'errors', 'usage', 'usageTrend', 'storage', 'gitActivity'],
        enabled: { status: true, runtime: true, version: true, errors: true, usage: false, usageTrend: false, storage: true, gitActivity: false },
      }),
    },
  })

  await renderer.load()
  await renderer.flush()
  await renderer.advanceTimer(2200)
  assert.equal(calls.filter((ep) => ep === 'cleanup-history').length, 1)

  // 请求在途时切去维护页再切回概览，随后原请求返回：必须立刻渲染出数据，而不是卡在加载中。
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  historyResolve({ ok: true, value: historyValue })
  await renderer.flush()
  await renderer.flush()
  assert.match(nodeText(renderer.findByTestId('overview-storage-card')), /1 GB/)
  assert.equal(calls.filter((ep) => ep === 'cleanup-history').length, 1)

  // 刷新失败保留旧数据并标记过期，切页返回后过期警告仍必须保留。
  historyMode = 'fail'
  renderer.findByTestId('overview-refresh-storage').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-storage-stale'), true)

  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-storage-stale'), true)
  assert.match(nodeText(renderer.findByTestId('overview-storage-card')), /1 GB/)
  renderer.disposeFactory()
})

test('overview update check cooldown does not restart after expiring when switching tabs and returning', async () => {
  const renderer = createRenderer(async (_channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.5', pluginVersion: '2.1.0', instanceId: 'test-cool' } }
    if (endpoint === 'check-update') return { ok: false, error: 'offline', updateNetwork: { code: 'dns', kind: 'both', retryAfterMs: 5000 } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1024 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    return { ok: true, value: { providers: [], errors: { models: [], tools: [] } } }
  })

  await renderer.load()
  await renderer.flush()
  assert.equal(renderer.findByTestId('overview-retry-update').props.disabled, true, 'button is disabled during initial cooldown')
  const cooldownDelay = renderer.pendingTimerDelays().find((delay) => delay > 4000 && delay <= 5000)
  assert.ok(cooldownDelay !== undefined, `expected cooldown timer in (4000, 5000], got ${JSON.stringify(renderer.pendingTimerDelays())}`)
  await renderer.advanceTimer(cooldownDelay)
  assert.equal(renderer.findByTestId('overview-retry-update').props.disabled, false, 'button becomes enabled after cooldown expires')

  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findButton('概览').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('overview-retry-update').props.disabled, false, 'cooldown must not restart after tab switch')
  assert.equal(renderer.pendingTimerDelays().some((delay) => delay > 4000 && delay <= 5000), false)
  renderer.disposeFactory()
})

test('the two overview usage cards share one manual fetch, keep data on failure, and mark it stale', async () => {
  const today = new Date()
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const usageValue = {
    updatedAt: new Date(2026, 0, 2, 3, 4, 5).getTime(),
    indexedSessions: 1,
    totals: { steps: 1, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
    projects: [],
    days: { [todayKey]: { totals: { steps: 1, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }, projects: [] } },
    errors: { models: [], tools: [] },
  }
  let usageRefreshCalls = 0
  let usageResolve = null
  let usageMode = 'ok'
  const renderer = createRenderer(async (channel, endpoint) => {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'b-usage' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1024, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'sessions-count') return { ok: true, value: { available: true, persisted: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'usage') return { ok: true, value: usageValue }
    if (endpoint === 'usage-refresh') {
      usageRefreshCalls += 1
      if (usageMode === 'defer') return new Promise((resolve) => { usageResolve = resolve })
      if (usageMode === 'fail') return { ok: false, error: 'fold-failed' }
      return { ok: true, value: usageValue }
    }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }, {
    initialStorage: {
      'dsh-service-overview-widgets': JSON.stringify({
        order: ['status', 'runtime', 'version', 'errors', 'usage', 'usageTrend', 'storage', 'gitActivity'],
        enabled: { status: false, runtime: false, version: false, errors: false, usage: true, usageTrend: true, storage: false, gitActivity: false },
      }),
    },
  })

  await renderer.load()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('overview-usage-card'), true)
  assert.equal(renderer.hasTest('overview-usage-trend-card'), true)

  usageMode = 'defer'
  const before = usageRefreshCalls
  renderer.findByTestId('overview-refresh-usage').props.onClick()
  renderer.findByTestId('overview-refresh-usage-trend').props.onClick()
  await renderer.flush()
  assert.equal(usageRefreshCalls, before + 1, 'two cards sharing one data source issue one overlay fetch')
  assert.equal(renderer.findByTestId('overview-loading-usage').props.role, 'status')
  assert.equal(renderer.findByTestId('overview-loading-trend').props.role, 'status')
  assert.equal(renderer.findByTestId('overview-refresh-usage').props['data-refresh-phase'], 'spinning')
  assert.equal(renderer.findByTestId('overview-refresh-usage-trend').props['data-refresh-phase'], 'spinning')
  usageResolve({ ok: true, value: usageValue })
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('overview-refresh-usage').props['data-refresh-phase'], 'success')
  assert.equal(renderer.findByTestId('overview-refresh-usage-trend').props['data-refresh-phase'], 'success')
  await renderer.advanceTimer(1000)
  assert.equal(renderer.findByTestId('overview-refresh-usage').props['data-refresh-phase'], 'idle')

  renderer.findByTestId('overview-refresh-usage').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('overview-refresh-usage').props['data-refresh-phase'], 'spinning')
  assert.equal(renderer.hasTest('overview-loading-usage'), false)
  assert.equal(renderer.hasTest('overview-loading-trend'), false)
  assert.equal(renderer.hasTest('overview-token-today'), true)
  usageResolve({ ok: true, value: usageValue })
  await renderer.flush()
  await renderer.advanceTimer(1000)

  usageMode = 'fail'
  renderer.findByTestId('overview-refresh-usage').props.onClick()
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.findByTestId('overview-refresh-usage').props['data-refresh-phase'], 'error')
  assert.match(renderer.findByTestId('overview-refresh-usage').props.title, /无法读取模型使用统计/)
  assert.equal(renderer.hasTest('overview-usage-stale'), true)
  assert.equal(renderer.hasTest('overview-usage-trend-stale'), true)
  assert.match(renderer.findByTestId('overview-token-today').props.title, /120 token/)
  renderer.disposeFactory()
})

test('refreshing the session list keeps rows visible while in flight and marks the old list stale on failure', async () => {
  let listCalls = 0
  let forceResolve = null
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': () => {
      listCalls += 1
      if (listCalls === 1) {
        return {
          ok: true,
          value: { available: true, items: SESSION_LIST_VALUE.items.filter((item) => item.archived), archivedIds: SESSION_LIST_VALUE.archivedIds, deleted: [] },
        }
      }
      return new Promise((resolve) => { forceResolve = resolve })
    },
  }))

  await renderer.load()
  renderer.mount('settings.section')
  await renderer.flush()
  await renderer.findButton('维护').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('maintenance-tab-sessions').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-row-session-archived'), true)

  renderer.findByTestId('sessions-refresh').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-row-session-archived'), true, 'a manual refresh must not clear or hide the loaded list')
  assert.equal(renderer.hasTest('sessions-refresh-stale'), false)
  forceResolve({ ok: false, error: 'network' })
  await renderer.flush()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-row-session-archived'), true, 'a failed refresh keeps the previous same-scope rows')
  assert.equal(renderer.hasTest('sessions-refresh-stale'), true)
  assert.match(renderer.text('settings.section'), /刷新失败.*更新于 \d{4}-\d{2}-\d{2}/)
  renderer.disposeFactory()
})

test('overview model shares keep zero, sub-0.1, one-decimal rounding and a missing denominator honest', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const todayKey = dayKey(new Date())
  const makeRpc = (usage) => async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'inst-shares' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 120, rssBytes: 64 * 1024 * 1024, liveSessions: 1, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'sessions-count') return { ok: true, value: { available: true, persisted: 1 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'usage' || endpoint === 'usage-refresh') return { ok: true, value: usage }
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: false, error: 'unsupported' }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }
  const tokenTotals = (steps, input, output, cacheRead) => ({ steps, inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: 0, cacheHitRate: 0 })
  const model = (id, steps, input, output, cacheRead) => ({ id, totals: tokenTotals(steps, input, output, cacheRead) })
  const usage = {
    updatedAt: Date.now(), indexedSessions: 1, totals: {}, projects: [{ id: 'p1', title: 'Project One' }], errors: { models: [], tools: [] },
    days: {
      [todayKey]: {
        // 2000 = 500 + 1 + 1499：25% 去尾零、0.05% 落到 <0.1、74.95% 只留一位。
        totals: tokenTotals(4, 500, 1, 1499),
        projects: [{
          id: 'p1', title: 'Project One', totals: tokenTotals(4, 500, 1, 1499),
          models: [
            model('provider/big', 1, 1000, 0, 998),
            model('provider/tiny', 1, 1, 0, 0),
            model('provider/zero', 1, 0, 0, 0),
          ],
        }],
      },
    },
  }
  const renderer = createRenderer(makeRpc(usage), { initialStorage: { 'dsh-service-overview-widgets': JSON.stringify({ enabled: { usage: true } }) } })
  await renderer.load()
  await renderer.flush()
  await renderer.advanceTimer(1500)
  const cardText = nodeText(renderer.findByTestId('overview-usage-card'))
  assert.match(cardText, /输入 token 500 \(25%\).*输出 token 1 \(<0\.1%\).*缓存 token 1\.5千 \(75%\)/)
  const modelColumns = (view, id) => {
    const head = view.findByTestId('overview-usage-model-provider/' + id).children[0]
    assert.equal(head.props.className, 'dshsvc-overview-model-head')
    return Array.from(head.children, child => nodeText(child))
  }
  assert.deepEqual(modelColumns(renderer, 'big'), ['provider/big', '2千', '99.9%', '1 次'])
  assert.deepEqual(modelColumns(renderer, 'tiny'), ['provider/tiny', '1', '<0.1%', '1 次'])
  assert.deepEqual(modelColumns(renderer, 'zero'), ['provider/zero', '0', '0%', '1 次'])
  // 比例条长度直接取份额（不是第一名铺满）：99.9 / 0.05 / 0。
  assert.equal(parseFloat(renderer.findByTestId('overview-usage-share-provider/big').props.style.width).toFixed(1), '99.9')
  assert.equal(parseFloat(renderer.findByTestId('overview-usage-share-provider/tiny').props.style.width).toFixed(2), '0.05')
  assert.equal(renderer.findByTestId('overview-usage-share-provider/zero').props.style.width, '0%')
  renderer.disposeFactory()

  // 无分母：份额显示 —、比例条 0%，既不捏造 0% 也不把唯一一项铺满。
  const zeroUsage = {
    ...usage,
    days: {
      [todayKey]: {
        totals: tokenTotals(2, 0, 0, 0),
        projects: [{ id: 'p1', title: 'Project One', totals: tokenTotals(2, 0, 0, 0), models: [model('provider/zero', 2, 0, 0, 0)] }],
      },
    },
  }
  const emptyRenderer = createRenderer(makeRpc(zeroUsage), { initialStorage: { 'dsh-service-overview-widgets': JSON.stringify({ enabled: { usage: true } }) } })
  await emptyRenderer.load()
  await emptyRenderer.flush()
  await emptyRenderer.advanceTimer(1500)
  assert.equal(emptyRenderer.hasTest('overview-usage-composition'), false, 'no composition bar without a denominator')
  assert.deepEqual(modelColumns(emptyRenderer, 'zero'), ['provider/zero', '0', '—', '2 次'])
  assert.equal(emptyRenderer.findByTestId('overview-usage-share-provider/zero').props.style.width, '0%')
  emptyRenderer.disposeFactory()
})

test('backup share text keeps zero, sub-0.1, one-decimal rounding and a missing total honest', async () => {
  const now = Date.now()
  const makeRpc = (items, totalBytes, estimate) => async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'inst-bk-share' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 120, rssBytes: 64 * 1024 * 1024, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items, totalBytes } }
    if (endpoint === 'backup-estimate') return { ok: true, value: estimate }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'config-get' || endpoint === 'config-set') return { ok: false, error: 'unsupported' }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }
  const openBackup = async (renderer) => {
    await renderer.load()
    await renderer.findButton('维护').props.onClick()
    await renderer.flush()
    await renderer.findButton('备份维护').props.onClick()
    await renderer.flush()
  }
  const estimate = (sessions, config, profiles, meta) => ({
    complete: true, available: true, totalBytes: sessions + config + profiles + meta, checkedAt: now,
    sections: {
      sessions: { files: 1, bytes: sessions },
      config: { files: 1, bytes: config },
      profiles: { files: 1, bytes: profiles },
      meta: { files: 0, bytes: meta },
    },
    temporary: { requiredBytes: 100, availableBytes: 1000, sufficient: true },
  })
  const items = [
    { id: 'big', name: 'big.tar.gz', sizeBytes: 1998, createdAt: new Date(now - 3600_000).toISOString() },
    { id: 'tiny', name: 'tiny.tar.gz', sizeBytes: 1, createdAt: new Date(now - 7200_000).toISOString() },
    { id: 'zero', name: 'zero.tar.gz', sizeBytes: 0, createdAt: new Date(now - 10_800_000).toISOString() },
  ]
  const renderer = createRenderer(makeRpc(items, 2000, estimate(1998, 1, 0, 0)))
  await openBackup(renderer)
  assert.match(nodeText(renderer.findByTestId('backup-row-big')), /占 99\.9%/)
  assert.match(nodeText(renderer.findByTestId('backup-row-tiny')), /占 <0\.1%/)
  assert.match(nodeText(renderer.findByTestId('backup-row-zero')), /占 0%/)
  await renderer.findByTestId('backup-estimate').props.onClick()
  await renderer.flush()
  const estimatePcts = [...nodeText(renderer.findByTestId('backup-estimate-result')).matchAll(/\(([^)]+)%\)/g)].map((match) => `${match[1]}%`)
  assert.deepEqual(estimatePcts, ['99.9%', '<0.1%', '0%', '0%'], 'estimate breakdown uses the same share rule and keeps zero sections')
  renderer.disposeFactory()

  // 无分母：不显示份额，估算不出现百分比与分段条。
  const noTotal = createRenderer(makeRpc([
    { id: 'only', name: 'only.tar.gz', sizeBytes: 100, createdAt: new Date(now).toISOString() },
    { id: 'blank', name: 'blank.tar.gz', sizeBytes: 0, createdAt: new Date(now - 1000).toISOString() },
  ], 0, estimate(0, 0, 0, 0)))
  await openBackup(noTotal)
  assert.doesNotMatch(nodeText(noTotal.findByTestId('backup-row-only')), /占 /)
  assert.doesNotMatch(nodeText(noTotal.findByTestId('backup-row-blank')), /占 /)
  await noTotal.findByTestId('backup-estimate').props.onClick()
  await noTotal.flush()
  assert.equal(noTotal.hasTest('backup-estimate-breakdown-bar'), false)
  assert.doesNotMatch(nodeText(noTotal.findByTestId('backup-estimate-result')), /\([^)]*%\)/)
  noTotal.disposeFactory()
})

test('model ranking keeps names plain across scopes and expansion with yesterday data', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const dayAt = (offset) => { const date = new Date(); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() - offset); return date }
  const dayKey = (offset) => { const date = dayAt(offset); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` }
  const tokenTotals = (tokens) => ({ steps: 1, inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 })
  const model = (id, tokens) => ({ id, provider: id.split('/')[0], model: id.split('/')[1], totals: tokenTotals(tokens) })
  const projects = (models) => [{ id: 'p1', title: 'Project One', path: '/p1', totals: tokenTotals(0), models }]
  const usage = {
    updatedAt: Date.now(), indexedSessions: 2, totals: {}, projects: [{ id: 'p1', title: 'Project One' }], errors: { models: [], tools: [] },
    days: {
      [dayKey(1)]: { totals: tokenTotals(9000), projects: projects([model('a/up', 3000), model('b/down', 5000), model('c/same', 1000)]) },
      [dayKey(0)]: { totals: tokenTotals(9500), projects: projects([model('a/up', 5000), model('b/down', 3000), model('c/same', 1000), model('d/new', 500)]) },
    },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', instanceId: 'inst-rank' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 2, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    if (endpoint === 'usage-refresh') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findByTestId('service-tab-usage').props.onClick()
  await renderer.flush()
  for (const id of ['a/up', 'b/down', 'c/same']) assertPlainModelName(renderer, id)
  const expandButton = renderer.findButton('展开其余 1 个模型')
  assert.equal(expandButton.props['aria-expanded'], 'false')
  assert.ok(expandButton.children.some((child) => child?.type === 'svg'), 'the disclosure glyph is rendered as an SVG')
  await expandButton.props.onClick()
  await renderer.flush()
  const collapseButton = renderer.findButton('收起模型列表')
  assert.equal(collapseButton.props['aria-expanded'], 'true')
  assert.ok(collapseButton.children.some((child) => child?.type === 'svg'), 'the expanded toggle keeps its SVG glyph')
  assertPlainModelName(renderer, 'd/new')
  window.matchMedia = () => ({ matches: false })
  await collapseButton.props.onClick()
  await renderer.flush()
  assertPlainModelName(renderer, 'a/up')
  assert.doesNotMatch(nodeText(renderer.findByTestId('usage-model-row-a/up')), /今日暂列|昨日第/)
  delete window.matchMedia
  // 近 7 天/累计榜不附日变化。
  await renderer.findByTestId('usage-model-scope-week').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findNode((node) => typeof node.props?.title === 'string' && node.props.title.includes('今日暂列')), undefined)
  await renderer.findByTestId('usage-model-scope-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findNode((node) => typeof node.props?.title === 'string' && node.props.title.includes('今日暂列')), undefined)
  renderer.disposeFactory()
})

test('today ranking keeps names plain without yesterday data', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const date = new Date()
  const todayKey = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const tokenTotals = (tokens) => ({ steps: 1, inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 })
  const usage = {
    updatedAt: Date.now(), indexedSessions: 1, totals: {}, projects: [{ id: 'p1', title: 'Project One' }], errors: { models: [], tools: [] },
    days: {
      [todayKey]: {
        totals: tokenTotals(1500),
        projects: [{
          id: 'p1', title: 'Project One', path: '/p1', totals: tokenTotals(1500),
          models: [
            { id: 'a/one', provider: 'a', model: 'one', totals: tokenTotals(1000) },
            { id: 'b/two', provider: 'b', model: 'two', totals: tokenTotals(500) },
          ],
        }],
      },
    },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'usage') return { ok: true, value: usage }
    if (endpoint === 'usage-refresh') return { ok: true, value: usage }
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', instanceId: 'inst-rank-missing' } }
    return { ok: false, error: 'offline' }
  })
  await renderer.load()
  await renderer.findByTestId('service-tab-usage').props.onClick()
  await renderer.flush()
  assertPlainModelName(renderer, 'a/one')
  assertPlainModelName(renderer, 'b/two')
  renderer.disposeFactory()
})

test('cumulative usage chart follows the selected project earliest record and never invents a first day', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const dayAt = (offset) => { const date = new Date(); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() - offset); return date }
  const dayKey = (offset) => { const date = dayAt(offset); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` }
  const tokenTotals = (tokens) => ({ steps: 1, inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 })
  const model = (id, tokens) => ({ id, provider: id.split('/')[0], model: id.split('/')[1], totals: tokenTotals(tokens) })
  const bucket = (totalTokens, entries) => ({
    totals: tokenTotals(totalTokens),
    projects: entries.map(([id, models]) => ({
      id, title: id, path: '/' + id, totals: tokenTotals(0),
      models: models.map(([modelId, tokens]) => model(modelId, tokens)),
    })),
  })
  const usage = {
    updatedAt: Date.now(), indexedSessions: 3, totals: tokenTotals(0),
    projects: [
      { id: 'p-old', title: 'Old Project', path: '/old' },
      { id: 'p-new', title: 'New Project', path: '/new' },
      { id: 'p-empty', title: 'Empty Project', path: '/empty' },
    ],
    errors: { models: [], tools: [] },
    days: {
      [dayKey(10)]: bucket(400, [['p-old', [['provider/old', 400]]]]),
      [dayKey(3)]: bucket(300, [['p-old', [['provider/old', 100]]], ['p-new', [['provider/new', 200]]]]),
      [dayKey(0)]: bucket(200, [['p-old', [['provider/old', 100]]], ['p-new', [['provider/new', 100]]]]),
    },
  }
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', instanceId: 'inst-cumulative' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1048576, liveSessions: 1, persistedSessions: 3, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage') return { ok: true, value: usage }
    if (endpoint === 'usage-refresh') return { ok: true, value: usage }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.findByTestId('service-tab-usage').props.onClick()
  await renderer.flush()
  const bars = () => renderer.findAllByTestIdPrefix('usage-bar-')
  const rangeHint = (id) => renderer.findByTestId('usage-range-' + id).props.title
  await renderer.findByTestId('usage-range-all').props.onClick()
  await renderer.flush()

  // 全部项目：索引最早一天起铺到今天；范围提示与绘图窗口一致。
  assert.equal(bars().length, 11)
  assert.equal(bars()[0].props['data-testid'], `usage-bar-${dayKey(10)}`)
  assert.equal(rangeHint('all'), `${dayKey(10)} 至 ${dayKey(0)} · 共 11 天，含今天`)
  assert.equal(renderer.findByTestId('usage-period-range').props.title, `${dayKey(10)} 至 ${dayKey(0)} · 共 11 天，含今天`)

  // 选中项目：累计范围从该项目自己的最早记录开始，不被其他项目的更早日期拉长。
  await renderer.findByTestId('usage-project-tab-p-new').props.onClick()
  await renderer.flush()
  assert.equal(bars().length, 4)
  assert.equal(bars()[0].props['data-testid'], `usage-bar-${dayKey(3)}`)
  assert.equal(rangeHint('all'), `${dayKey(3)} 至 ${dayKey(0)} · 共 4 天，含今天`)
  assert.equal(renderer.findByTestId('usage-period-range').props.title, `${dayKey(3)} 至 ${dayKey(0)} · 共 4 天，含今天`)
  // 同一筛选下的累计模型榜也只累计该项目。
  await renderer.findByTestId('usage-model-scope-all').props.onClick()
  await renderer.flush()
  assert.equal(renderer.findByTestId('usage-model-bar-provider/new').props['data-value'], 300)
  assert.equal(renderer.hasTest('usage-model-bar-provider/old'), false)

  await renderer.findByTestId('usage-project-tab-p-old').props.onClick()
  await renderer.flush()
  assert.equal(bars().length, 11)
  assert.equal(renderer.findByTestId('usage-model-bar-provider/old').props['data-value'], 600)
  assert.equal(renderer.hasTest('usage-model-bar-provider/new'), false)

  // 没有任何记录的项目：只留今天的空占位，不捏造首日。
  await renderer.findByTestId('usage-project-tab-p-empty').props.onClick()
  await renderer.flush()
  assert.equal(bars().length, 1)
  assert.equal(bars()[0].props['data-testid'], `usage-bar-${dayKey(0)}`)
  assert.equal(rangeHint('all'), '没有统计日期')
  assert.equal(renderer.findByTestId('usage-period-range').props.title, '没有统计日期')

  await renderer.findByTestId('usage-project-tab-all').props.onClick()
  await renderer.flush()
  assert.equal(bars().length, 11, 'all-projects view keeps the earliest record across visible projects')
  renderer.disposeFactory()
})

test('English token units show M/B and retain exact-value hints in summary and forecast', async () => {
  const pad = (value) => String(value).padStart(2, '0')
  const dayAt = (offset) => { const date = new Date(); date.setHours(0, 0, 0, 0); date.setDate(date.getDate() - offset); return date }
  const dayKey = (offset) => { const date = dayAt(offset); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` }
  const tokenTotals = (input, output = 0) => ({ steps: 1, inputTokens: input, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 })
  const days = {}
  for (let offset = 1; offset <= 7; offset++) days[dayKey(offset)] = { totals: tokenTotals(1000), projects: [] }
  days[dayKey(0)] = { totals: tokenTotals(2406000000, 42120000), projects: [] }
  const usage = { updatedAt: Date.now(), indexedSessions: 8, totals: {}, projects: [], errors: { models: [], tools: [] }, days }
  const calls = []
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    calls.push(endpoint)
    if (endpoint === 'usage') return { ok: true, value: usage }
    if (endpoint === 'usage-refresh') return { ok: true, value: usage }
    return { ok: false, error: 'offline' }
  })
  await renderer.load()
  await renderer.findByTestId('service-tab-usage').props.onClick()
  await renderer.flush()
  const average = () => renderer.findByTestId('usage-trend-average')
  // 紧凑模式：数字有分组原值提示与点线下划线类。
  assert.equal(average().children[1].children[0], '1千')
  assert.equal(average().children[1].props.title, '1,000')
  assert.equal(average().children[1].props.className, 'dshsvc-number-hint')
  assert.equal(average().children[2].children[0], '合计 7千')
  assert.equal(average().children[2].props.title, '7,000')
  assert.equal(average().children[2].props.className, 'dshsvc-number-hint')

  const callsBeforeToggle = calls.length
  await renderer.findByTestId('usage-token-format').props.onClick()
  await renderer.flush()
  assert.equal(calls.length, callsBeforeToggle, 'switching display format never refetches usage')
  assert.equal(average().children[1].children[0], '1K')
  assert.equal(average().children[1].props.title, '1,000')
  assert.equal(average().children[2].children[0], '合计 7K')
  assert.equal(average().children[2].props.title, '7,000')
  const summaryToken = renderer.findByTestId('usage-summary-today-0').children[1].children[0]
  assert.equal(summaryToken.children[0], '2.4B')
  assert.match(summaryToken.props.title, /2,448,120,000/)
  assert.match(nodeText(renderer.findByTestId('usage-summary-today-2')), /42\.1M/)
  // 非 token 的额外信息（成功步骤数）保留。
  assert.match(nodeText(renderer.findByTestId('usage-summary-today-4')), /成功模型步骤.*1/)

  // 切回中文单位。
  await renderer.findByTestId('usage-token-format').props.onClick()
  await renderer.flush()
  assert.equal(average().children[1].children[0], '1千')
  assert.equal(average().children[1].props.title, '1,000')
  assert.equal(average().children[1].props.className, 'dshsvc-number-hint')
  assert.equal(calls.length, callsBeforeToggle, 'round trips never refetch usage')
  renderer.disposeFactory()
})

test('session rows keep status beside the title and show distinguishable directory names', async () => {
  const now = Date.now()
  const items = [
    { id: 'f20-a', title: 'A', cwd: '/work/a/app', createdAt: now, live: false, archived: false, bytes: 1024 },
    { id: 'f20-b', title: 'B', cwd: '/work/b/app', createdAt: now, live: true, archived: true, bytes: 2048 },
    { id: 'f20-root', title: 'Root', cwd: '/', createdAt: now, live: false, archived: false },
    { id: 'f20-none', title: 'None', cwd: '', createdAt: now, live: false, archived: false },
  ]
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': (payload) => {
      const scope = payload?.scope || 'all'
      if (scope === 'deleted') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: [{ id: 'f20-gone', title: 'Gone', cwd: '/work/a/app', deletedAt: now }] } }
      if (scope === 'archived') return { ok: true, value: { available: true, items: items.filter((item) => item.archived), archivedIds: [], deleted: [] } }
      return { ok: true, value: { available: true, items, archivedIds: [], deleted: [] } }
    },
  }))
  await openSessionManagerList(renderer)
  const metaText = (id) => {
    const meta = renderer.findByTestId('sessions-meta-' + id)
    return nodeText(meta)
  }
  const metaTitle = (id) => renderer.findByTestId('sessions-meta-' + id).props.title || ''
  // 末级同名时逐级补父级，直到可区分；完整路径仍可悬停查看。
  assert.match(metaText('f20-a'), /a\/app/)
  assert.equal(metaText('f20-a').includes('/work/a/app'), false, 'row metadata only shows the disambiguated tail')
  assert.match(metaText('f20-b'), /b\/app/)
  assert.equal(metaTitle('f20-a').includes('/work/a/app'), true, 'full path stays available on hover')
  assert.equal(metaTitle('f20-b').includes('/work/b/app'), true)
  // 状态只在标题旁出现一次，不混进 meta。
  for (const id of ['f20-a', 'f20-b']) {
    for (const status of ['运行中', '已归档', '已删除']) {
      assert.equal(metaText(id).includes(status), false, `${id} metadata must not repeat status ${status}`)
    }
  }
  assert.equal(renderer.hasTest('sessions-tag-live-f20-b'), true)
  assert.equal(renderer.hasTest('sessions-tag-archived-f20-b'), true)
  // 根目录保持 "/"，无目录不渲染误导性的路径。
  assert.ok(metaText('f20-root').startsWith('/'), 'root directory renders as /')
  assert.equal(metaText('f20-none').includes('/'), false)
  assert.equal(metaTitle('f20-none').includes('/'), false)
  // 已删除记录只显示「已删除」，不再叠「已归档」。
  await renderer.findByTestId('sessions-filter-deleted').props.onClick()
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-tag-deleted-f20-gone'), true)
  assert.equal(renderer.hasTest('sessions-tag-archived-f20-gone'), false)
  assert.equal(metaText('f20-gone').includes('已删除'), false)
  assert.equal(metaText('f20-gone').includes('已归档'), false)
})

test('session list renders a column header that tracks the rows and adapts per view', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock())
  await openSessionManagerList(renderer)
  // 列头与行共用同一套栅格类；全部视图四列依次是 会话 / 体积 / 时间 / 操作。
  const head = renderer.findByTestId('sessions-list-head')
  assert.equal(head.props.className, 'dshsvc-session-thead')
  assert.equal(head.props['data-cols'], undefined)
  assert.deepEqual(head.children.map((child) => nodeText(child)), ['会话', '体积', '时间', '操作'])
  // 行：体积与时间各自独立成格（数字列右对齐），meta 只剩路径，不再混入体积 / 时间 / 状态。
  assert.equal(nodeText(renderer.findByTestId('sessions-size-session-cold')), '4.0 KB')
  assert.equal(nodeText(renderer.findByTestId('sessions-size-session-archived')), '1.0 KB')
  assert.equal(nodeText(renderer.findByTestId('sessions-meta-session-cold')).includes('KB'), false, 'size lives in its own column, not in the path line')
  assert.equal(renderer.hasTest('sessions-time-session-cold'), true)
  // 行操作：查看 / 下载 / 归档三枚纯图标按钮（查看为品牌色，每行主动作），冷会话没有「更多」菜单。
  const viewBtn = renderer.findByTestId('sessions-row-view-session-cold')
  const exportBtn = renderer.findByTestId('sessions-row-export-session-cold')
  const archiveBtn = renderer.findByTestId('sessions-row-archive-session-cold')
  assert.equal(viewBtn.props.className, 'dshsvc-btn dshsvc-btn--link dshsvc-btn--sm dshsvc-btn--accent')
  assert.equal(exportBtn.props.className, 'dshsvc-btn dshsvc-btn--link dshsvc-btn--sm')
  assert.equal(archiveBtn.props.className, 'dshsvc-btn dshsvc-btn--link dshsvc-btn--sm')
  for (const [button, label] of [[viewBtn, '查看'], [exportBtn, '导出'], [archiveBtn, '归档']]) {
    assert.equal(button.children.length, 1, label + ' renders an icon only (no text label)')
    assert.equal(button.children[0].type, 'svg')
    assert.equal(button.children[0].props['aria-hidden'], true)
    assert.equal(button.props['aria-label'], label)
    assert.equal(button.props.title, label)
  }
  assert.equal(renderer.hasTest('sessions-row-more-session-cold'), false)
  // 运行中：归档图标灰色禁用占位；已归档：第三枚变恢复图标，删除仍在「更多」。
  const liveArchive = renderer.findByTestId('sessions-row-archive-session-live')
  assert.equal(liveArchive.props.disabled, true)
  assert.match(liveArchive.props.className, /dshsvc-btn--quiet/)
  assert.equal(liveArchive.props.title, '运行中的会话无法归档')
  const archivedRowActions = renderer.findByTestId('sessions-row-session-archived').children.flat(Infinity)
    .find((node) => node?.props?.['data-dshsvc-session-actions'] === 'true')
  assert.deepEqual(archivedRowActions.children.map((node) => node.props['data-testid'].replace(/^sessions-row-|-session-archived$/g, '')), ['view', 'export', 'unarchive', 'delete'])
  // 已删除视图：没有体积列——列头三格、行 data-cols="time"、不渲染体积格。
  await renderer.findByTestId('sessions-filter-deleted').props.onClick()
  await renderer.flush()
  const deletedHead = renderer.findByTestId('sessions-list-head')
  assert.equal(deletedHead.props['data-cols'], 'time')
  assert.deepEqual(deletedHead.children.map((child) => nodeText(child)), ['会话', '时间', '操作'])
  assert.equal(renderer.findByTestId('sessions-row-session-gone').props['data-cols'], 'time')
  assert.equal(renderer.hasTest('sessions-size-session-gone'), false)
  // 批量态：行内没有操作区，列头末列留空、其余标签不动。
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  assert.deepEqual(renderer.findByTestId('sessions-list-head').children.map((child) => nodeText(child)), ['会话', '时间', ''])
  // 按项目分区视图：列头仍在最前，分区头排在其后。
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  renderer.findByTestId('sessions-sort').props.onChange({ target: { value: 'project' } })
  await renderer.flush()
  const sectionChildren = renderer.findByTestId('sessions-section').children.flat(Infinity)
  const headIndex = sectionChildren.findIndex((node) => node?.props?.['data-testid'] === 'sessions-list-head')
  const groupIndex = sectionChildren.findIndex((node) => node?.props?.['data-testid'] === 'sessions-project-group-0')
  assert.ok(headIndex >= 0 && groupIndex > headIndex, 'column header precedes project groups')
})

test('session scope switch is a radio segmented control with roving focus and arrow keys; batch toggle is brand ghost → primary', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock())
  await openSessionManagerList(renderer)
  const seg = renderer.findByTestId('sessions-scope-seg')
  assert.equal(seg.props.role, 'radiogroup')
  assert.equal(seg.props['aria-label'], '会话范围')
  assert.equal(seg.props.className, 'dshsvc-seg')
  const keys = ['all', 'archived', 'deleted']
  // 分段项由 map 产出，渲染器里是一个嵌套数组子节点，需要展平再逐项断言。
  const segItems = seg.children.flat(Infinity)
  assert.deepEqual(segItems.map((child) => child.props['data-testid']), keys.map((key) => 'sessions-filter-' + key))
  for (const key of keys) {
    const item = renderer.findByTestId('sessions-filter-' + key)
    assert.equal(item.props.role, 'radio')
    assert.equal(item.props['aria-checked'], String(key === 'all'))
    assert.equal(item.props.tabIndex, key === 'all' ? 0 : -1, 'only the checked segment is in the tab order')
  }
  // →：焦点漫游到下一段并同时选中（单选分段控件语义，不必先 Tab 再 Enter）。
  const focused = []
  const fakeItems = keys.map((key) => ({ focus: () => focused.push(key) }))
  const fireKey = (key, from) => renderer.findByTestId('sessions-scope-seg').props.onKeyDown({ key, target: fakeItems[from], currentTarget: { querySelectorAll: () => fakeItems }, preventDefault() {} })
  fireKey('ArrowRight', 0)
  await renderer.flush()
  assert.deepEqual(focused, ['archived'])
  assert.equal(renderer.findByTestId('sessions-filter-archived').props['aria-checked'], 'true')
  assert.equal(renderer.findByTestId('sessions-filter-archived').props.tabIndex, 0)
  assert.equal(renderer.findByTestId('sessions-filter-all').props.tabIndex, -1)
  // End 直达末段；← 逐段回退；← 从首段环绕到末段（radiogroup 默认首尾环绕）。
  fireKey('End', 1)
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-filter-deleted').props['aria-checked'], 'true')
  fireKey('ArrowLeft', 2)
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-filter-archived').props['aria-checked'], 'true')
  fireKey('ArrowLeft', 0)
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-filter-deleted').props['aria-checked'], 'true')
  assert.deepEqual(focused, ['archived', 'deleted', 'archived', 'deleted'])
  // 非方向键不拦截、不切换。
  fireKey('a', 2)
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-filter-deleted').props['aria-checked'], 'true')
  // 批量选择：关 = 低饱和品牌描边（非破坏主操作），开 = 品牌实底；aria-pressed 同步、文案仍是首子节点。
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  const toggle = renderer.findByTestId('sessions-batch-toggle')
  assert.equal(toggle.props.className, 'dshsvc-btn dshsvc-btn--brandGhost')
  assert.equal(toggle.props['aria-pressed'], 'false')
  assert.equal(toggle.children[0], '批量选择')
  toggle.props.onClick()
  await renderer.flush()
  const on = renderer.findByTestId('sessions-batch-toggle')
  assert.equal(on.props.className, 'dshsvc-btn dshsvc-btn--primary')
  assert.equal(on.props['aria-pressed'], 'true')
  assert.equal(on.children[0], '退出批量')
})

test('session refresh shows an in-flight state, ignores re-entry, and keeps the loaded rows visible', async () => {
  const base = createSessionRpcMock()
  let resolveList
  const gate = new Promise((resolve) => { resolveList = resolve })
  let listCalls = 0
  const renderer = sessionManagerRenderer(async (channel, endpoint, payload) => {
    if (endpoint !== 'sessions-list') return base(channel, endpoint, payload)
    listCalls += 1
    if (listCalls > 2) await gate
    return base(channel, endpoint, payload)
  })
  await openSessionManagerList(renderer)
  assert.equal(listCalls, 2, 'initial silent load + switching to the full scope')
  const idle = renderer.findByTestId('sessions-refresh')
  assert.equal(idle.props['data-refresh-busy'], 'false')
  assert.equal(idle.props['aria-busy'], 'false')
  assert.equal(idle.props['aria-disabled'], 'false')
  idle.props.onClick()
  await renderer.flush()
  const busy = renderer.findByTestId('sessions-refresh')
  assert.equal(busy.props['data-refresh-busy'], 'true', 'icon spins while the refresh is in flight')
  assert.equal(busy.props['aria-busy'], 'true')
  assert.equal(busy.props['aria-disabled'], 'true')
  assert.equal(busy.props.disabled, false, 'busy state keeps native disabled off so focus is not dropped')
  assert.equal(renderer.hasTest('sessions-row-session-cold'), true, 'refresh keeps the loaded rows on screen')
  busy.props.onClick()
  await renderer.flush()
  assert.equal(listCalls, 3, 'clicking again while refreshing does not issue another request')
  resolveList()
  await renderer.flush()
  await renderer.flush()
  const settled = renderer.findByTestId('sessions-refresh')
  assert.equal(settled.props['data-refresh-busy'], 'false')
  assert.equal(settled.props['aria-disabled'], 'false')
  assert.equal(listCalls, 3)
  assert.equal(renderer.hasTest('sessions-row-session-cold'), true)
})

test('session toolbar sits below the untouched overview; press, segment and link primitives ship in the stylesheet', async () => {
  const styleTexts = []
  const savedDocument = globalThis.document
  globalThis.document = {
    head: { appendChild() {} },
    body: undefined,
    createElement(tag) { const el = { tag, dataset: {}, textContent: '' }; styleTexts.push(el); return el },
    addEventListener() {},
    removeEventListener() {},
  }
  try {
    const renderer = sessionManagerRenderer(createSessionRpcMock())
    await openSessionManagerList(renderer)
    const order = renderer.findByTestId('sessions-section').children.map((child) => child?.props?.['data-testid']).filter(Boolean)
    const overviewAt = order.indexOf('sessions-overview')
    const toolbarAt = order.indexOf('sessions-toolbar')
    assert.ok(overviewAt >= 0, 'overview renders in the full view')
    assert.ok(toolbarAt > overviewAt, 'toolbar follows the overview')
    assert.ok(order.indexOf('sessions-search-row') > toolbarAt, 'search row stays under the toolbar')
    // 总览本身不动：折叠钮 / 指标 / 圆环 / 月份齐全。
    for (const testId of ['sessions-overview-toggle', 'sessions-metrics', 'sessions-overview-donut', 'sessions-overview-months']) {
      assert.equal(renderer.hasTest(testId), true, testId + ' still renders')
    }
    // 触感按压、分段控件、文字链与四列栅格进入样式表。
    const css = styleTexts.map((el) => el.textContent).join('\n')
    assert.match(css, /\.dshsvc-btn:active:not\(:disabled\)\{transform:translateY\(1px\)\}/)
    assert.match(css, /\.dshsvc-seg>\.dshsvc-btn\[aria-checked="true"\]\{[^}]*var\(--dsh-svc-brand\)/)
    assert.match(css, /\.dshsvc-btn--link:hover:not\(:disabled\)\{[^}]*var\(--dsh-svc-brand\)/)
    assert.match(css, /\[data-dshsvc-root\] \.dshsvc-session-thead,\[data-dshsvc-root\] \.dshsvc-session-row\{display:grid;grid-template-columns:minmax\(0,1fr\) 84px 104px 136px/)
    // 操作列定宽：列头只有两个字、行有三枚按钮，auto 会让列头与行的体积/时间列错位。
    assert.match(css, /\[data-dshsvc-root\] \.dshsvc-session-thead\[data-cols="time"\],\[data-dshsvc-root\] \.dshsvc-session-row\[data-cols="time"\]\{grid-template-columns:minmax\(0,1fr\) 104px 136px\}/)
  } finally {
    if (savedDocument === undefined) delete globalThis.document
    else globalThis.document = savedDocument
  }
})

test('session titles expose full text and keyboard entry only when opening details is available', async () => {
  const longTitle = 'A very long session title ' + '中'.repeat(40) + ' ' + 'x'.repeat(60)
  const viewed = []
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-list': (payload) => {
      const scope = payload?.scope || 'all'
      if (scope === 'deleted') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: [{ id: 'title-gone', title: longTitle, cwd: '/workspace', deletedAt: 3000 }] } }
      if (scope === 'archived') return { ok: true, value: { available: true, items: [], archivedIds: [], deleted: [] } }
      return { ok: true, value: { available: true, items: [{ id: 'title-long', title: longTitle, cwd: '/workspace/projects', createdAt: 2000, live: false, archived: false, bytes: 1024 }], archivedIds: [], deleted: [] } }
    },
    'sessions-view': (payload) => {
      viewed.push(payload.id)
      return { ok: true, value: { session: { id: payload.id, title: longTitle }, items: [{ seq: 0, type: 'user/message', time: 1, text: 'hello', noise: false }], nextCursor: undefined, total: 1 } }
    },
    'sessions-search': () => ({ ok: true, value: { available: true, query: 'long', scope: 'all', hits: [{ sessionId: 'title-long', title: longTitle, items: [{ seq: 1, type: 'user/message', snippet: 'long hit' }] }] } }),
  }))
  await openSessionManagerList(renderer)
  const first = renderer.findByTestId('sessions-title-title-long')
  assert.equal(first.props.title, longTitle, 'truncated title keeps the full text on hover')
  assert.equal(first.props.role, 'button')
  assert.equal(first.props.tabIndex, 0)
  assert.equal(first.props['data-clickable'], 'true')
  await first.props.onKeyDown({ key: 'Enter', preventDefault() {}, stopPropagation() {} })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-detail'), true)
  assert.deepEqual(viewed, ['title-long'])
  await renderer.findByTestId('sessions-detail-back').props.onClick()
  await renderer.flush()
  const second = renderer.findByTestId('sessions-title-title-long')
  await second.props.onKeyDown({ key: ' ', preventDefault() {}, stopPropagation() {} })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-detail'), true, 'Space also opens the detail')
  assert.deepEqual(viewed, ['title-long', 'title-long'])
  await renderer.findByTestId('sessions-detail-back').props.onClick()
  await renderer.flush()
  // 命中结果的标题同样保留完整悬停文本。
  renderer.findByTestId('sessions-search-input').props.onChange({ target: { value: 'long' } })
  await renderer.flush()
  await renderer.advanceTimer(300)
  await renderer.flush()
  assert.equal(renderer.findByTestId('sessions-hit-open-title-long').props.title, longTitle)
  renderer.findByTestId('sessions-search-clear').props.onClick()
  await renderer.flush()
  // 已删除记录不可跳详情：标题不带 clickable/键盘/角色承诺。
  await renderer.findByTestId('sessions-filter-deleted').props.onClick()
  await renderer.flush()
  const gone = renderer.findByTestId('sessions-title-title-gone')
  assert.equal(gone.props.role, undefined)
  assert.equal(gone.props.tabIndex, undefined)
  assert.equal(gone.props.onClick, undefined)
  assert.equal(gone.props['data-clickable'], undefined)
  // 批量选择态不可跳详情。
  await renderer.findByTestId('sessions-filter-all').props.onClick()
  await renderer.flush()
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  const batchTitle = renderer.findByTestId('sessions-title-title-long')
  assert.equal(batchTitle.props.role, undefined)
  assert.equal(batchTitle.props.tabIndex, undefined)
  assert.equal(batchTitle.props.onClick, undefined)
  assert.equal(batchTitle.props['data-clickable'], undefined)
  await renderer.findByTestId('sessions-batch-toggle').props.onClick()
  await renderer.flush()
  // 普通模式下整行没有点击事件；操作按钮不会冒泡触发行动作。
  assert.equal(renderer.findByTestId('sessions-row-title-long').props.onClick, undefined)
  assert.equal(renderer.findByTestId('sessions-row-title-long').props['data-dshsvc-session-actions'], undefined)
})

test('session rows expose view / download / archive / unarchive / delete / clear as monochrome icons with even spacing', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock())
  await openSessionManagerList(renderer)
  const rowActions = (id) => renderer.findByTestId('sessions-row-' + id).children.flat(Infinity)
    .find((node) => node?.props?.['data-dshsvc-session-actions'] === 'true')
  const actionIds = (id) => rowActions(id).children.flat(Infinity)
    .filter((node) => node?.props?.['data-testid'])
    .map((node) => node.props['data-testid'].replace(/^sessions-row-/, '').replace(new RegExp('-' + id + '$'), ''))
  // 全部视图：冷会话 = 查看/下载/归档；运行中 = 查看/下载 + 灰色归档占位（均无「更多」按钮）。
  assert.deepEqual(actionIds('session-cold'), ['view', 'export', 'archive'])
  assert.deepEqual(actionIds('session-live'), ['view', 'export', 'archive'])
  // 三枚常驻图标都是单色线稿、跟随 currentColor、无文字子节点。
  for (const [action, label] of [['view', '查看'], ['export', '导出'], ['archive', '归档']]) {
    const button = renderer.findByTestId('sessions-row-' + action + '-session-cold')
    assert.equal(button.props['aria-label'], label)
    assert.equal(button.props.title, label)
    assert.equal(button.children.length, 1, action + ' is icon-only')
    const icon = button.children[0]
    assert.equal(icon.type, 'svg')
    assert.equal(icon.props.fill, 'none')
    assert.equal(icon.props.stroke, 'currentColor')
    assert.equal(icon.props['aria-hidden'], true)
  }
  // 归档图标 = 盒盖 + 盒身 + 盒身横线（rect + path + path）。
  const archiveIcon = renderer.findByTestId('sessions-row-archive-session-cold').children[0]
  assert.equal(archiveIcon.children[0].type, 'rect')
  assert.equal(archiveIcon.children.length, 3)
  // 运行中：归档图标灰色禁用占位。
  const liveArchive = renderer.findByTestId('sessions-row-archive-session-live')
  assert.equal(liveArchive.props.disabled, true)
  assert.equal(liveArchive.props.title, '运行中的会话无法归档')
  assert.match(liveArchive.props.className, /dshsvc-btn--quiet/)
  // 冷会话不展示删除/恢复。
  assert.equal(renderer.hasTest('sessions-row-delete-session-cold'), false)
  assert.equal(renderer.hasTest('sessions-row-unarchive-session-cold'), false)
  // 任何行都不再有「更多」按钮。
  for (const id of ['session-cold', 'session-live', 'session-archived']) {
    assert.equal(renderer.hasTest('sessions-row-more-' + id), false, id + ' has no more button')
  }
  // 行的动作组：等距排布（不再用 2px 紧贴），最多 4 枚图标也落在固定操作列内。
  assert.equal(rowActions('session-live').props.style.gap, '6px')
  // 已删除视图：已删除记录只保留清除图标（同款垃圾桶、红色危险样式），不再藏在菜单里。
  await renderer.findByTestId('sessions-filter-deleted').props.onClick()
  await renderer.flush()
  for (const action of ['view', 'export', 'archive', 'unarchive']) {
    assert.equal(renderer.hasTest('sessions-row-' + action + '-session-gone'), false, 'deleted rows have no ' + action + ' action')
  }
  const clearButton = renderer.findByTestId('sessions-row-clear-session-gone')
  assert.equal(clearButton.props['aria-label'], '清除')
  assert.equal(clearButton.children[0].type, 'svg')
  assert.match(clearButton.props.className, /dshsvc-btn--dangerLink/)
})

test('archived rows expose unarchive and delete as direct icons beside view and download', async () => {
  const renderer = sessionManagerRenderer(createSessionRpcMock({
    'sessions-delete-plan': () => ({ ok: true, value: { planId: 'plan-1', session: { id: 'session-archived', title: 'Archived one', cwd: '/workspace', bytes: 1024, archived: true }, consequences: ['deletes-session-log'] } }),
  }))
  await openSessionManagerList(renderer)
  // 默认仅归档视图：查看 / 下载 / 恢复 / 删除 四枚，全部直出。
  const rowActions = renderer.findByTestId('sessions-row-session-archived').children.flat(Infinity)
    .find((node) => node?.props?.['data-dshsvc-session-actions'] === 'true')
  const buttons = rowActions.children.flat(Infinity).filter((node) => node?.props?.['data-testid'])
  assert.deepEqual(buttons.map((node) => node.props['data-testid'].replace(/^sessions-row-/, '').replace(/-session-archived$/, '')), ['view', 'export', 'unarchive', 'delete'])
  assert.equal(rowActions.props.style.gap, '6px')
  const unarchive = renderer.findByTestId('sessions-row-unarchive-session-archived')
  assert.equal(unarchive.props['aria-label'], '恢复')
  assert.equal(unarchive.props.title, '恢复')
  assert.equal(unarchive.children[0].type, 'svg')
  const remove = renderer.findByTestId('sessions-row-delete-session-archived')
  assert.equal(remove.props['aria-label'], '删除')
  assert.equal(remove.props.title, '删除')
  assert.match(remove.props.className, /dshsvc-btn--dangerLink/)
  assert.equal(remove.props.disabled, undefined)
  assert.equal(remove.children[0].type, 'svg')
  // 垃圾桶图标（删除 / 清除共用）：盖线 + 桶身 + 两条竖线。
  assert.equal(remove.children[0].children.length, 5)
  assert.equal(renderer.hasTest('sessions-row-more-session-archived'), false)
  // 点击删除图标直接走既有两段式确认（与旧菜单项同一入口）。
  await remove.props.onClick({ stopPropagation() {} })
  await renderer.flush()
  assert.equal(renderer.hasTest('sessions-delete-modal'), true)
})

test('batch model switches limit requests, respect search, and reconcile stale and protected rows', async () => {
  const models = Array.from({ length: 501 }, (_, i) => ({ id: `m${i}`, name: i < 3 ? 'selected' : 'other' }))
  const opened = { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, models } }
  const endpoint = 'models3-models-enabled-batch'
  const { rpc, calls } = models3Fixture({
    'models3-open': { ok: true, value: opened },
    [endpoint]: ({ enabled }) => ({ ok: true, value: enabled
      ? { updated: ['m0', 'm1'], skipped: [], disabled: [] }
      : { updated: ['m0'], skipped: ['m2'], disabled: ['m0', 'm1'] } }),
  })
  const renderer = createRenderer(rpc)
  await renderer.load(); await openModelsRoute(renderer, 'cpa')
  const props = id => renderer.findByTestId(id).props
  assert.equal(renderer.hasTest('model-list-header'), false)
  const batchText = () => nodeText(renderer.findByTestId('model-batch-actions'))
  assert.equal(renderer.hasTest('model-batch-actions'), false)
  props('model-batch-enter').onClick(); await settle(renderer)
  assert.equal(renderer.hasTest('model-enabled-m0'), false)
  assert.equal(renderer.hasTest('model-add'), false)
  assert.equal(props('model-disable-all').disabled, true)
  const pickAll = async () => { props('model-batch-all').onChange({ target: { checked: true } }); await settle(renderer) }
  await pickAll()
  assert.ok(renderer.hasTest('model-batch-limit'))
  assert.equal(props('model-disable-all').disabled, true)
  assert.equal(props('model-batch-delete').disabled, true)
  assert.equal(models3Calls(calls, endpoint).length, 0)
  props('model-added-search').onChange({ target: { value: 'selected' } }); await settle(renderer)
  assert.match(batchText(), /498 项不在当前列表/)
  props('model-batch-clear').onClick(); await settle(renderer)
  assert.match(batchText(), /全选匹配项/)
  await pickAll()
  assert.equal(renderer.hasTest('model-batch-limit'), false)
  assert.equal(props('model-enable-all').disabled, true)
  props('model-disable-all').onClick(); await settle(renderer)
  assert.deepEqual(models3Calls(calls, endpoint)[0].payload.modelIds, ['m0', 'm1', 'm2'])
  assert.equal(props('model-pick-m0').checked, false)
  assert.equal(props('model-pick-m2').checked, true)
  assert.match(batchText(), /跳过 1 个/)
  await pickAll()
  props('model-enable-all').onClick(); await settle(renderer)
  assert.deepEqual(models3Calls(calls, endpoint)[1].payload.modelIds, ['m0', 'm1'])
  assert.match(batchText(), /已选择 0 项/)
  props('model-batch-exit').onClick(); await settle(renderer)
  assert.equal(props('model-enabled-m0')['aria-checked'], true)
  assert.equal(renderer.hasTest('model-batch-actions'), false)
})

test('normal and batch model rows trim names and never repeat the ID as a name', async () => {
  const models = [{ id: 'unique-id', name: '  unique-id  ' }, { id: 'other-id', name: '  Alias  ' }]
  const opened = { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, models } }
  const { rpc } = models3Fixture({ 'models3-open': { ok: true, value: opened } })
  const renderer = createRenderer(rpc)
  await renderer.load(); await openModelsRoute(renderer, 'cpa')
  const check = expectedAlias => {
    for (const { id } of models) {
      const copy = deepFind(renderer, node => node.props?.className === 'dsh-model-row-copy' && node.children?.[0]?.props?.title === id)
      const text = copy.children.filter(Boolean).slice(0, 2).map(child => child.children?.[0]).filter(value => typeof value === 'string')
      assert.deepEqual(text, id === 'unique-id' ? [id] : [id, expectedAlias])
    }
  }
  check('Alias')
  deepFindId(renderer, 'model-batch-enter').props.onClick(); await settle(renderer)
  check(' Alias') // Inline batch labels supply the separator instead of a flex gap.
})

test('clear draft keeps the live list until saving a newly discovered selection', async () => {
  const { rpc, calls } = models3Fixture({
    'models3-remove-preview': ({ modelIds, allowReplacement }) => ({ ok: true, value: { planId: 'replace', replacement: allowReplacement, removableModelIds: modelIds, skippedModels: [] } }),
    'models3-discover': { ok: true, value: { candidates: [{ id: 'm1', name: 'First' }] } },
    'models3-add-models': { ok: true, value: { saved: true, restoreToken: 'previous' } },
  })
  const renderer = createRenderer(rpc)
  await renderer.load(); await openModelsRoute(renderer, 'cpa')
  const click = async id => { deepFindId(renderer, id).props.onClick(); await settle(renderer) }
  const clear = async () => {
    await click('model-batch-enter')
    renderer.findByTestId('model-batch-all').props.onChange({ target: { checked: true } }); await settle(renderer)
    await click('model-batch-delete'); await click('model-plan-confirm')
    assert.ok(renderer.hasTest('model-replace-draft'))
    assert.equal(renderer.hasTest('model-open-m1'), false)
    assert.equal(models3Calls(calls, 'models3-remove-commit').length, 0)
  }
  await clear(); await click('model-replace-cancel')
  assert.ok(renderer.hasTest('model-open-m1'))
  await clear(); await click('model-discover')
  const box = deepLabelCheckbox(renderer, 'm1')
  assert.equal(box.props.disabled, false)
  box.props.onChange({ target: { checked: true } }); await settle(renderer)
  await click('model-add-batch')
  assert.deepEqual(models3Calls(calls, 'models3-add-models')[0].payload, { sessionId: 's-cpa', modelIds: ['m1'], replacePlanId: 'replace' })
  assert.equal(renderer.hasTest('model-replace-draft'), false)
  assert.ok(renderer.hasTest('model-batch-undo'))
})

test('batch model removal unions searches, previews protected rows and commits only after confirmation', async () => {
  const models = Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, name: i < 2 ? 'free' : 'flash' }))
  const opened = { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, models } }
  const { rpc, calls } = models3Fixture({
    'models3-open': { ok: true, value: opened },
    'models3-remove-preview': { ok: true, value: { planId: 'batch', removableModelIds: ['m0', 'm3'], skippedModels: [{ id: 'm1' }], remainingCount: 6 } },
    'models3-remove-commit': { ok: true, value: { saved: true, restoreToken: 'before-batch' } },
    'models3-restore-preview': { ok: true, value: { planId: 'undo-batch', removesRoute: false } },
    'models3-restore-commit': { ok: true, value: { saved: true } },
  })
  const renderer = createRenderer(rpc)
  await renderer.load(); await openModelsRoute(renderer, 'cpa')
  const click = async id => { deepFindId(renderer, id).props.onClick(); await settle(renderer) }
  const change = async (id, target) => { renderer.findByTestId(id).props.onChange({ target }); await settle(renderer) }
  await click('model-batch-enter')
  await change('model-added-search', { value: 'free' })
  await change('model-batch-all', { checked: true })
  await change('model-added-search', { value: 'flash' })
  await change('model-pick-m3', { checked: true })
  assert.match(nodeText(renderer.findByTestId('model-batch-actions')), /已选择 3 项.*2 项不在当前列表/)
  await click('model-batch-delete')
  assert.deepEqual(models3Calls(calls, 'models3-remove-preview')[0].payload, { sessionId: 's-cpa', modelIds: ['m0', 'm1', 'm3'], skipReferenced: true, allowReplacement: true })
  assert.match(nodeText(deepFindId(renderer, 'model-batch-preview')), /m0.*m3.*跳过.*m1/)
  await click('model-batch-cancel')
  assert.equal(models3Calls(calls, 'models3-remove-commit').length, 0)
  await click('model-batch-delete'); await click('model-plan-confirm')
  assert.deepEqual(models3Calls(calls, 'models3-remove-commit')[0].payload, { planId: 'batch' })
  await change('model-added-search', { value: '' })
  assert.equal(renderer.findByTestId('model-pick-m1').props.checked, true)
  assert.equal(renderer.findByTestId('model-pick-m3').props.checked, false)
  await click('model-batch-undo')
  assert.deepEqual(models3Calls(calls, 'models3-restore-preview')[0].payload, { route: 'cpa', restoreToken: 'before-batch' })
  assert.equal(models3Calls(calls, 'models3-restore-commit').length, 0)
  await click('model-batch-restore')
  assert.deepEqual(models3Calls(calls, 'models3-restore-commit')[0].payload, { planId: 'undo-batch' })
  assert.equal(renderer.hasTest('model-batch-undo'), false)
})

test('added models expose declared capabilities and locally clear filters before Escape leaves', async () => {
  const models = Array.from({ length: 6 }, (_, i) => ({ id: 'test-' + i, name: 'duplicate' }))
  Object.assign(models[0], { input: ['image'], contextWindow: 123456, maxTokens: 7890, reasoningEfforts: { low: 'low', high: 'high' } })
  const opened = { ...MODELS3_OPEN_CPA, profile: { ...MODELS3_OPEN_CPA.profile, models } }
  const { rpc, calls } = models3Fixture({ 'models3-open': { ok: true, value: opened } })
  const renderer = createRenderer(rpc)
  await renderer.load(); await openModelsRoute(renderer, 'cpa')
  // 能力说明是原生 details/summary：summary 由浏览器原生展开，详情给出完整推理等级与精确数值。
  const capabilities = renderer.findByTestId('model-capabilities-test-0')
  assert.equal(capabilities.type, 'details')
  assert.equal(capabilities.props.open, undefined)
  const capabilitySummary = capabilities.children.find(child => child?.type === 'summary')
  assert.ok(capabilitySummary, 'native details exposes a summary child')
  assert.equal(capabilitySummary.props.onClick, undefined, 'summary relies on native disclosure instead of a click handler')
  const capabilityBody = capabilities.children.find(child => child?.type === 'div')
  assert.ok(capabilityBody, 'details body carries the expanded capability copy')
  assert.match(nodeText(capabilityBody), /low, high/)
  assert.match(nodeText(capabilityBody), /123,456/)
  assert.match(nodeText(capabilityBody), /7,890/)
  assert.ok(renderer.findNode(n => n.props?.title?.includes?.('123,456') && n.props.title.includes('7,890')))
  assert.ok(renderer.findNode(n => n.props?.title?.includes?.('low, high')))
  const input = () => renderer.findByTestId('model-added-search')
  input().props.onChange({ target: { value: 'absent' } }); await settle(renderer)
  assert.ok(renderer.hasTest('model-added-no-match'))
  assert.equal(renderer.hasTest('model-batch-actions'), false)
  const event = { key: 'Escape', stopPropagation() {}, preventDefault() {} }
  input().props.onKeyDown({ ...event, nativeEvent: { isComposing: true } }); await settle(renderer)
  assert.equal(input().props.value, 'absent')
  input().props.onKeyDown(event); await settle(renderer)
  assert.equal(input().props.value, '')
  input().props.onKeyDown({ key: 'Escape' })
  assert.ok(renderer.hasTest('model-test-test-5'))
  assert.equal(calls.some(c => c.endpoint.startsWith('models3-test')), false)
})

for (const [live, persisted, expected] of [[1, 5000, '<0.1%'], [1, 1000, '0.1%'], [1, 500, '0.2%'], [0, 500, '0%'], [1, 0, null]]) {
test(`overview session share: ${live}/${persisted} uses the raw ratio before rounding`, async () => {
  const renderer = createRenderer(async (channel, endpoint) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'inst-tiny-share' } }
    if (endpoint === 'check-update') return { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } }
    if (endpoint === 'health') return { ok: true, value: { uptimeSeconds: 60, rssBytes: 1024, liveSessions: live, persistedSessions: persisted, activeAgents: 0, activeJobs: 0 } }
    if (endpoint === 'sessions-count') return { ok: true, value: { available: true, persisted } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  await renderer.load()
  await renderer.flush()
  await renderer.advanceTimer(600)
  const text = nodeText(renderer.findByTestId('overview-card-sessions'))
  if (expected === null) assert.doesNotMatch(text, /活跃占持久化/)
  else assert.ok(text.includes('活跃占持久化 ' + expected), text)
  assert.equal(renderer.hasTest('overview-sessions-bar'), false)
  renderer.disposeFactory()
})
}
