import { createRenderer } from './client-renderer.js'
import assert from 'node:assert/strict'
import test from 'node:test'

const MB = 1024 * 1024
const GB = 1024 * MB
const rpcError = (message) => ({ ok: false, error: { code: 'internal', message, details: {} } })
const nodeText = (node) => {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join('')
  if (typeof node === 'object') return nodeText(node.children ?? node.props?.children)
  return ''
}
const collectNodes = (root, predicate) => {
  const found = []
  const visit = (node) => {
    if (Array.isArray(node)) { node.forEach(visit); return }
    if (node === null || typeof node !== 'object') return
    if (predicate(node)) found.push(node)
    for (const child of node.children || []) visit(child)
  }
  if (typeof root?.roots === 'function') {
    for (const tree of root.roots()) visit(tree)
  } else {
    visit(root)
  }
  return found
}
const testIdOrder = (root) => {
  const ids = []
  const visit = (node) => {
    if (Array.isArray(node)) { node.forEach(visit); return }
    if (node === null || typeof node !== 'object') return
    if (typeof node.props?.['data-testid'] === 'string') ids.push(node.props['data-testid'])
    for (const child of node.children || []) visit(child)
  }
  visit(root)
  return ids
}
const patchDateNow = (start) => {
  const real = Date.now
  let value = start
  Date.now = () => value
  return {
    set: (next) => { value = next },
    restore: () => { Date.now = real },
  }
}

const overviewRpc = ({ health, healthSeries = null, storage = null, version = null, update = null } = {}) => {
  let poll = 0
  return async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: version || { current: '0.3.0-rc.4', pluginVersion: '2.3.0', installedVersion: '2.3.0', instanceId: 'inst-d' } }
    if (endpoint === 'check-update') return { ok: true, value: update || { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', installed: '2.3.0', latest: '2.3.0', upToDate: true, status: 'available' } } }
    if (endpoint === 'health') {
      const base = { uptimeSeconds: 3 * 86400 + 3660, rssBytes: 100 * MB, platform: 'linux', arch: 'x64', nodeVersion: 'v24.22.3', liveSessions: 0, activeAgents: 0, activeJobs: 0, ...(health || {}) }
      if (healthSeries) base.rssBytes = healthSeries[Math.min(poll, healthSeries.length - 1)]
      poll += 1
      base.system = { usedBytes: base.rssBytes, uptimeSeconds: base.uptimeSeconds }
      return { ok: true, value: base }
    }
    if (endpoint === 'sessions-count') return { ok: true, value: { available: true, persisted: 0 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } }
    if (endpoint === 'diagnostics') return { ok: true, value: { status: 'ok', checkedAt: Date.now(), checks: [] } }
    if (endpoint === 'cleanup-history') return { ok: true, value: storage || { latest: null, history: [] } }
    return rpcError('unknown-endpoint')
  }
}
const overviewOptions = (storageWidget = false) => storageWidget
  ? { initialStorage: { 'dsh-service-overview-widgets': JSON.stringify({ enabled: { storage: true } }) } }
  : {}

test('uptime splits days/hours/minutes, drops the day badge and bar, and keeps the start time stable across re-renders', async () => {
  const clock = patchDateNow(Date.parse('2026-12-25T12:00:00Z'))
  let renderer
  try {
    const now = Date.now()
    const uptime = 3 * 86400 + 3660
    renderer = createRenderer(overviewRpc({ health: { uptimeSeconds: uptime } }))
    await renderer.load()
    const card = renderer.findByTestId('overview-card-uptime')
    assert.match(nodeText(card), /运行时间3天1小时1分钟/)
    assert.equal(renderer.hasTest('overview-uptime-bar'), false, 'the always-full day bar is removed')
    assert.doesNotMatch(nodeText(card), /已稳定/, 'the duplicate days badge is removed')
    const uptimeText = nodeText(card)
    const value = renderer.findByTestId('overview-uptime-value')
    assert.match(value.props.title, /累计运行 73 小时 1 分钟/)
    assert.match(value.props.title, /启动于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)
    const started = now - uptime * 1000
    const pad = (n) => String(n).padStart(2, '0')
    const d = new Date(started)
    const expectedStart = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    assert.ok(value.props.title.includes(expectedStart), `start time should derive from the sample instant: ${value.props.title}`)
    // 时间前进一小时但 health 未再采样：重渲染不得让启动时间漂移（不能读 Date.now）。
    clock.set(now + 3600 * 1000)
    await renderer.findByTestId('overview-customize-toggle').props.onClick()
    await renderer.flush()
    const valueAfter = renderer.findByTestId('overview-uptime-value')
    assert.equal(valueAfter.props.title, value.props.title)
    assert.equal(nodeText(renderer.findByTestId('overview-card-uptime')), uptimeText)
  } finally {
    clock.restore()
    renderer?.disposeFactory()
  }
})

test('uptime omits days under 24h and shows minutes/seconds under an hour', async () => {
  const render = async (uptimeSeconds) => {
    const renderer = createRenderer(overviewRpc({ health: { uptimeSeconds } }))
    await renderer.load()
    const text = nodeText(renderer.findByTestId('overview-card-uptime'))
    renderer.disposeFactory()
    return text
  }
  assert.match(await render(3665), /运行时间1小时1分钟/, 'sub-day uptime must omit days')
  assert.match(await render(125), /运行时间2分钟5秒/, 'sub-hour uptime shows minutes and seconds')
  assert.match(await render(86400), /运行时间1天0小时0分钟/)
})

test('memory sparkline shows nearest-sample tooltip, first-point delta guard, window badge and GB display', async () => {
  const docListeners = new Map()
  const add = (map) => (type, handler) => { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(handler) }
  const remove = (map) => (type, handler) => { map.get(type)?.delete(handler) }
  const previousDocument = globalThis.document
  globalThis.document = {
    addEventListener: add(docListeners),
    removeEventListener: remove(docListeners),
    head: null,
  }
  const renderer = createRenderer(overviewRpc({ healthSeries: [100 * MB, 112 * MB, 108 * MB] }))
  try {
    await renderer.load()
    assert.equal(renderer.hasTest('overview-rss-tooltip'), false)
    await renderer.advanceTimer(10000)
    await renderer.advanceTimer(10000)
    const cardText = nodeText(renderer.findByTestId('overview-card-memory'))
    assert.match(cardText, /108 MB/)
    assert.match(cardText, /\+8 MB/)
    assert.match(cardText, /100 MB – 112 MB/)
    assert.match(cardText, /3 次采样/)
    const badge = renderer.findByTestId('overview-rss-badge')
    assert.equal(badge.props.className, 'dshsvc-number-hint')
    assert.match(badge.props.title, /本窗口：.*\d{2}:\d{2}:\d{2} → .*\d{2}:\d{2}:\d{2}/)
    assert.match(badge.props.title, /净变化：\+8 MB/)

    // 鼠标定位第二个采样点：时间、RSS 与相邻差值（+12 MB）。
    await renderer.findByTestId('overview-rss-hit-1').props.onMouseEnter({ clientX: 120, clientY: 12 })
    await renderer.flush()
    await renderer.flush()
    let tipText = nodeText(renderer.findByTestId('overview-rss-tooltip'))
    assert.match(tipText, /已用内存.*112 MB/)
    assert.match(tipText, /较上次.*\+12 MB/)
    assert.match(tipText, /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)
    renderer.findByTestId('overview-rss-hit-1').props.onMouseLeave({ pointerType: 'mouse' })
    await renderer.flush()
    assert.equal(renderer.hasTest('overview-rss-tooltip'), false, 'mouse leave hides the tooltip')

    // 触屏轻点第一样本（pointerdown/up 同一位置）；首点无虚假差值。
    const hit0 = renderer.findByTestId('overview-rss-hit-0')
    hit0.props.onPointerDown({ pointerType: 'touch', clientX: 10, clientY: 10 })
    hit0.props.onPointerUp({ pointerType: 'touch', clientX: 10, clientY: 10 })
    await renderer.flush()
    await renderer.flush()
    assert.equal(renderer.hasTest('overview-rss-tooltip'), true)
    tipText = nodeText(renderer.findByTestId('overview-rss-tooltip'))
    assert.match(tipText, /已用内存.*100 MB/)
    assert.match(tipText, /首次采样/)
    assert.doesNotMatch(tipText, /较上次/, 'the first sample has no previous sample to compare with')

    // 触屏之后的合成鼠标事件必须被忽略：提示仍停在第一样本，且不会被合成移出收起。
    renderer.findByTestId('overview-rss-hit-1').props.onMouseEnter({ clientX: 120, clientY: 12 })
    await renderer.flush()
    assert.match(nodeText(renderer.findByTestId('overview-rss-tooltip')), /已用内存.*100 MB/, 'synthetic mouse hover after touch is ignored')
    renderer.findByTestId('overview-rss-hit-1').props.onMouseLeave({ pointerType: 'mouse' })
    await renderer.flush()
    assert.equal(renderer.hasTest('overview-rss-tooltip'), true, 'synthetic mouse leave after touch is ignored')

    // 先用外点收起，再独立验证拖动（位移 > 8px）不打开：两次手势互不依赖。
    for (const handler of docListeners.get('pointerdown') || []) handler({ target: {} })
    await renderer.flush()
    assert.equal(renderer.hasTest('overview-rss-tooltip'), false, 'an outside pointerdown closes the tooltip')
    const hit1 = renderer.findByTestId('overview-rss-hit-1')
    hit1.props.onPointerDown({ pointerType: 'touch', clientX: 100, clientY: 10 })
    hit1.props.onPointerMove({ pointerType: 'touch', clientX: 140, clientY: 10 })
    hit1.props.onPointerUp({ pointerType: 'touch', clientX: 140, clientY: 10 })
    await renderer.flush()
    assert.equal(renderer.hasTest('overview-rss-tooltip'), false, 'a touch drag must not open the tooltip')
  } finally {
    renderer.disposeFactory()
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
})

test('memory card handles empty, single, flat and GB samples without inventing deltas', async () => {
  // 空：没有采样也显示占位说明。
  const empty = createRenderer(overviewRpc({ health: { rssBytes: undefined } }))
  try {
    await empty.load()
    assert.match(nodeText(empty.findByTestId('overview-card-memory')), /每 10 秒采样走势/)
    assert.equal(empty.hasTest('overview-rss-chart'), false)
    assert.equal(empty.hasTest('overview-rss-badge'), false)
  } finally { empty.disposeFactory() }

  // 单点：只有基线、无趋势徽标；点它只报首次采样。
  const single = createRenderer(overviewRpc({ health: { rssBytes: 100 * MB } }))
  try {
    await single.load()
    assert.equal(single.hasTest('overview-rss-badge'), false)
    assert.equal(single.hasTest('overview-rss-sparkline'), true)
    const hit = single.findByTestId('overview-rss-hit-0')
    hit.props.onMouseEnter({ clientX: 100, clientY: 10 })
    await single.flush()
    await single.flush()
    const text = nodeText(single.findByTestId('overview-rss-tooltip'))
    assert.match(text, /已用内存.*100 MB/)
    assert.match(text, /首次采样/)
  } finally { single.disposeFactory() }

  // 平线：徽标显示平稳，后续点差值为 0。
  const flat = createRenderer(overviewRpc({ healthSeries: [100 * MB, 100 * MB, 100 * MB] }))
  try {
    await flat.load()
    await flat.advanceTimer(10000)
    await flat.advanceTimer(10000)
    assert.match(nodeText(flat.findByTestId('overview-rss-badge')), /平稳/)
    await flat.findByTestId('overview-rss-hit-1').props.onMouseEnter({ clientX: 100, clientY: 10 })
    await flat.flush()
    await flat.flush()
    assert.match(nodeText(flat.findByTestId('overview-rss-tooltip')), /较上次.*0 MB/)
  } finally { flat.disposeFactory() }

  // ≥1024 MB 用 GB：值、范围与差值都换单位。
  const big = createRenderer(overviewRpc({ healthSeries: [1536 * MB, 1600 * MB] }))
  try {
    await big.load()
    await big.advanceTimer(10000)
    const text = nodeText(big.findByTestId('overview-card-memory'))
    assert.match(text, /1\.6 GB/)
    assert.match(text, /1\.5 GB – 1\.6 GB/)
    assert.match(text, /\+64 MB|64 MB/)
  } finally { big.disposeFactory() }
})

const storageFixture = (now = Date.now()) => ({
  latest: {
    scannedAt: new Date(now).toISOString(),
    eligibleBytes: 128 * MB,
    system: { bytes: 1 * GB, disk: { total: 100 * GB, free: 40 * GB, available: 38 * GB } },
  },
  history: [
    { scannedAt: new Date(now - 2 * 86400000).toISOString(), bytes: 960 * MB },
    { scannedAt: new Date(now - 5 * 86400000).toISOString(), bytes: 900 * MB },
  ],
})

test('storage KPIs expose exact bytes/shares, disk bar explains reserved, and trend drops guides/hollows latest', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 15, 12).getTime() })
  const now = Date.now()
  const renderer = createRenderer(overviewRpc({ storage: storageFixture(now) }), overviewOptions(true))
  try {
    await renderer.load()
    await renderer.advanceTimer(2200)
    const card = renderer.findByTestId('overview-storage-card')

    // 三个 KPI 的精确提示：总占用精确字节、可清理占比、剩余百分比。
    assert.match(renderer.findByTestId('overview-storage-total').props.title, /1,073,741,824 字节/)
    assert.match(renderer.findByTestId('overview-storage-eligible').props.title, /134,217,728 字节/)
    assert.match(renderer.findByTestId('overview-storage-eligible').props.title, /12\.5%/)
    assert.match(renderer.findByTestId('overview-storage-disk-free').props.title, /40,802,189,312 字节/)
    assert.match(renderer.findByTestId('overview-storage-disk-free').props.title, /38%/)
    assert.equal(renderer.findByTestId('overview-storage-total').props.className.includes('dshsvc-number-hint'), true)

    // 整条水位条（不要求点中细条）：总量/已用/预留/用户可用，紫色段解释，预留不算入用户可用。
    const bar = renderer.findByTestId('overview-storage-disk-bar')
    bar.props.onMouseEnter({ clientX: 100, clientY: 20 })
    await renderer.flush()
    await renderer.flush()
    const diskTip = renderer.findByTestId('overview-storage-disk-tooltip')
    const diskTipText = nodeText(diskTip)
    assert.match(diskTipText, /磁盘水位.*总量.*100 GB.*已用.*60 GB.*60%.*预留.*2 GB.*用户可用.*38 GB.*38%/)
    assert.match(diskTipText, /紫色段为文件系统预留，不计入用户可用/)
    assert.doesNotMatch(diskTipText, /用户可用.*40 GB/, 'reserved capacity must not be reported as available to users')
    assert.ok(collectNodes(diskTip, (node) => node.props?.style?.background === '#9b7bf5').length > 0, 'the reserved row carries the purple legend dot')

    // 趋势：去掉顶部线与中部虚线，保留底轴、绿色面积；最新点空心。
    const trend = renderer.findByTestId('overview-storage-trend')
    assert.equal(collectNodes(trend, (node) => typeof node.props?.style?.borderTop === 'string' && /--dsw-alias-border-l1/.test(node.props.style.borderTop)).length, 0)
    assert.equal(collectNodes(trend, (node) => node.props?.style?.borderBottom === '1px solid var(--dsw-alias-border-l2)').length >= 1, true)
    const trendPaths = collectNodes(trend, (node) => node.type === 'path')
    assert.ok(trendPaths.some((path) => typeof path.props?.fill === 'string' && path.props.fill.includes('dshsvc-storage-trend-grad')))
    assert.ok(trendPaths.some((path) => path.props?.stroke === '#22c55e'))
    const lastPoint = renderer.findByTestId('overview-storage-trend-point-2')
    const lastDot = lastPoint.children[0]
    assert.equal(lastDot.props.style.background, 'var(--dsh-svc-raised-bg)')
    assert.equal(lastDot.props.style.border, '2px solid #22c55e')
    const firstPoint = renderer.findByTestId('overview-storage-trend-point-0')
    assert.equal(firstPoint.children[0].props.style.background, '#22c55e')

    // 真实时间间距：-5d / -2d / now → 0% / 60% / 100%。
    assert.equal(renderer.findByTestId('overview-storage-trend-point-0').props.style.left, '0.00%')
    assert.equal(renderer.findByTestId('overview-storage-trend-point-1').props.style.left, '60.00%')
    assert.equal(renderer.findByTestId('overview-storage-trend-point-2').props.style.left, '100.00%')

    // 同行日期（同年）用 MM-DD；点提示含完整日期、体积与相邻差值。
    const pad = (n) => String(n).padStart(2, '0')
    const localDay = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
    const monthDay = (ts) => localDay(ts).slice(5)
    assert.equal(nodeText(renderer.findByTestId('overview-storage-trend-start')), monthDay(now - 5 * 86400000))
    assert.equal(nodeText(renderer.findByTestId('overview-storage-trend-end')), monthDay(now))
    await renderer.findByTestId('overview-storage-trend-point-1').props.onMouseEnter({ clientX: 90, clientY: 30 })
    await renderer.flush()
    await renderer.flush()
    const trendTipText = nodeText(renderer.findByTestId('overview-storage-trend-tooltip'))
    assert.match(trendTipText, new RegExp(`${localDay(now - 2 * 86400000)} \\d{2}:\\d{2}`))
    assert.match(trendTipText, /DSH 数据占用.*960 MB/)
    assert.match(trendTipText, /较上次.*\+60 MB/)
    await renderer.findByTestId('overview-storage-trend-point-0').props.onMouseEnter({ clientX: 10, clientY: 30 })
    await renderer.flush()
    await renderer.flush()
    assert.match(nodeText(renderer.findByTestId('overview-storage-trend-tooltip')), /首次扫描/)
  } finally { renderer.disposeFactory() }
})

test('overview storage preserves exact bytes, rounds units and distinguishes zero from unknown', async () => {
  const latest = { scannedAt: new Date().toISOString(), eligibleBytes: 0, system: { bytes: GB + 128 * MB, disk: {} } }
  const renderer = createRenderer(overviewRpc({ storage: { latest, history: [] } }), overviewOptions(true))
  try {
    await renderer.load()
    await renderer.advanceTimer(2200)
    const total = renderer.findByTestId('overview-storage-total')
    assert.equal(nodeText(total), '1.13 GB')
    assert.match(total.props.title, /1,207,959,552/)
    assert.equal(nodeText(renderer.findByTestId('overview-storage-eligible')), '0 B')
    assert.equal(nodeText(renderer.findByTestId('overview-storage-disk-free')), '—')
  } finally { renderer.disposeFactory() }
})

test('storage shares are omitted when scope is incomplete or incomparable', async () => {
  const rpc = (latest) => overviewRpc({ storage: { latest, history: [] } })
  const baseSystem = { bytes: GB - 1, disk: { total: 100 * GB, free: 40 * GB, available: 38 * GB } }
  // 可清理大于统计范围：不可比，不计算占比。
  const over = createRenderer(rpc({ scannedAt: new Date().toISOString(), eligibleBytes: 2 * GB, system: baseSystem }), overviewOptions(true))
  try {
    await over.load()
    await over.advanceTimer(2200)
    assert.equal(nodeText(over.findByTestId('overview-storage-total')), '1 GB', 'rounding promotes 1024 MB to GB')
    const title = over.findByTestId('overview-storage-eligible').props.title
    assert.match(title, /数据范围不足，不计算占比/)
    assert.doesNotMatch(title, /占当前统计范围/)
  } finally { over.disposeFactory() }
  // 总量为 0：分母无效，不计算占比。
  const zero = createRenderer(rpc({ scannedAt: new Date().toISOString(), eligibleBytes: 10 * MB, system: { bytes: 0, disk: { total: 100 * GB, free: 40 * GB, available: 38 * GB } } }), overviewOptions(true))
  try {
    await zero.load()
    await zero.advanceTimer(2200)
    const title = zero.findByTestId('overview-storage-eligible').props.title
    assert.match(title, /数据范围不足，不计算占比/)
    assert.match(title, /10,485,760 字节/)
  } finally { zero.disposeFactory() }
})

test('storage trend handles single scan, flat line, same-day and cross-year labels', async () => {
  // 单点：没有趋势线，只有最新空心点与说明。
  const now = Date.now()
  const single = createRenderer(overviewRpc({ storage: { latest: { scannedAt: new Date(now).toISOString(), eligibleBytes: 0, system: { bytes: 1 * GB, disk: { total: 100 * GB, free: 40 * GB, available: 38 * GB } } }, history: [] } }), overviewOptions(true))
  try {
    await single.load()
    await single.advanceTimer(2200)
    assert.equal(single.hasTest('overview-storage-trend-line'), false)
    assert.equal(single.hasTest('overview-storage-trend-point-0'), true)
    assert.match(nodeText(single.findByTestId('overview-storage-trend')), /近 7 天记录不足 2 次/)
    await single.findByTestId('overview-storage-trend-point-0').props.onMouseEnter({ clientX: 20, clientY: 10 })
    await single.flush()
    await single.flush()
    assert.match(nodeText(single.findByTestId('overview-storage-trend-tooltip')), /首次扫描/)
  } finally { single.disposeFactory() }

  // 平线：徽标“基本持平”，相邻差值为 0。
  const flatNow = Date.now()
  const flat = createRenderer(overviewRpc({ storage: { latest: { scannedAt: new Date(flatNow).toISOString(), eligibleBytes: 0, system: { bytes: 1 * GB, disk: { total: 100 * GB, free: 40 * GB, available: 38 * GB } } }, history: [
    { scannedAt: new Date(flatNow - 2 * 86400000).toISOString(), bytes: 1 * GB },
    { scannedAt: new Date(flatNow - 4 * 86400000).toISOString(), bytes: 1 * GB },
  ] } }), overviewOptions(true))
  try {
    await flat.load()
    await flat.advanceTimer(2200)
    assert.match(nodeText(flat.findByTestId('overview-storage-trend-badge')), /基本持平/)
    await flat.findByTestId('overview-storage-trend-point-1').props.onMouseEnter({ clientX: 20, clientY: 10 })
    await flat.flush()
    await flat.flush()
    assert.match(nodeText(flat.findByTestId('overview-storage-trend-tooltip')), /较上次.*基本持平/)
  } finally { flat.disposeFactory() }

  // 同日密集采样：同行时间用 HH:MM，真实时间间距；点位间隔按 30/60/90 分钟。
  const clock = patchDateNow(Date.parse('2026-01-03T12:00:00Z'))
  let sameDay
  let crossYear
  try {
    const base = Date.parse('2026-01-03T12:00:00Z')
    sameDay = createRenderer(overviewRpc({ storage: { latest: { scannedAt: new Date(base).toISOString(), eligibleBytes: 0, system: { bytes: 1 * GB, disk: { total: 100 * GB, free: 40 * GB, available: 38 * GB } } }, history: [
      { scannedAt: new Date(base - 3600000).toISOString(), bytes: 960 * MB },
      { scannedAt: new Date(base - 7200000).toISOString(), bytes: 900 * MB },
    ] } }), overviewOptions(true))
    await sameDay.load()
    await sameDay.advanceTimer(2200)
    const clockLabel = (ts) => { const d = new Date(ts); const p = (v) => String(v).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}` }
    assert.equal(nodeText(sameDay.findByTestId('overview-storage-trend-start')), clockLabel(base - 7200000))
    assert.equal(nodeText(sameDay.findByTestId('overview-storage-trend-end')), clockLabel(base))
    assert.equal(sameDay.findByTestId('overview-storage-trend-point-1').props.style.left, '50.00%')
    sameDay.disposeFactory()
    sameDay = null

    // 跨年：起止标签带年份。
    clock.set(Date.parse('2026-01-03T12:00:00Z'))
    crossYear = createRenderer(overviewRpc({ storage: { latest: { scannedAt: '2026-01-02T10:00:00Z', eligibleBytes: 0, system: { bytes: 1 * GB, disk: { total: 100 * GB, free: 40 * GB, available: 38 * GB } } }, history: [
      { scannedAt: '2026-01-01T09:00:00Z', bytes: 960 * MB },
      { scannedAt: '2025-12-30T08:00:00Z', bytes: 900 * MB },
    ] } }), overviewOptions(true))
    await crossYear.load()
    await crossYear.advanceTimer(2200)
    const start = nodeText(crossYear.findByTestId('overview-storage-trend-start'))
    const end = nodeText(crossYear.findByTestId('overview-storage-trend-end'))
    assert.match(start, /^\d{4}-\d{2}-\d{2}$/)
    assert.match(end, /^\d{4}-\d{2}-\d{2}$/)
    assert.ok(start < end)
  } finally {
    clock.restore()
    sameDay?.disposeFactory()
    crossYear?.disposeFactory()
  }
})

// ── D 07：更新日志标签身份、发布日期位置、最多 8 项、旧接口/失败重试/快速切换 ──
const versionRpc = ({ installedVersion = '2.3.0', pluginVersion = '2.3.0', history, currentNotes, latestNotes, historyMode = 'list', update } = {}) => {
  let historyCalls = 0
  const rpc = async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0-rc.4', pluginVersion, installedVersion, instanceId: 'inst-version' } }
    if (endpoint === 'check-update') return { ok: true, value: update || { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: pluginVersion, installed: installedVersion, latest: '2.4.0', upToDate: false, status: 'available', url: 'https://github.com/gehennawu/dsh-service/releases' } } }
    if (endpoint === 'health') return { ok: false, error: 'not relevant' }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: false } }
    if (endpoint === 'release-history') {
      historyCalls += 1
      if (historyMode === 'unsupported') return rpcError('unknown-endpoint')
      if (historyMode === 'fail-first' && historyCalls === 1) return rpcError('release-unavailable')
      return { ok: true, value: history || [] }
    }
    if (endpoint === 'release-notes') {
      assert.deepEqual(payload, { kind: 'plugin' })
      return currentNotes ? { ok: true, value: currentNotes } : { ok: true, value: { version: installedVersion, notes: `notes ${installedVersion}`, publishedAt: '2026-12-18T07:00:00Z', truncated: false } }
    }
    if (endpoint === 'release-notes-latest') {
      assert.deepEqual(payload, { kind: 'plugin' })
      return latestNotes ? { ok: true, value: latestNotes } : { ok: true, value: { version: '2.4.0', notes: 'notes 2.4.0', publishedAt: '2026-12-20T10:00:00Z', truncated: false } }
    }
    return rpcError('unknown-endpoint')
  }
  rpc.historyCalls = () => historyCalls
  return rpc
}
const releaseHistory = () => [
  { version: '2.4.0', publishedAt: '2026-12-20T10:00:00Z', notes: 'release notes 2.4.0' },
  { version: '2.3.9', publishedAt: '2026-12-12T10:00:00Z', notes: 'release notes 2.3.9' },
  { version: '2.3.8', publishedAt: '2026-12-08T10:00:00Z', notes: 'release notes 2.3.8' },
  { version: '2.3.7', publishedAt: '2026-12-04T10:00:00Z', notes: 'release notes 2.3.7' },
  { version: '2.3.6', notes: 'release notes 2.3.6' },
  { version: '2.3.5', publishedAt: '2026-11-25T10:00:00Z', notes: 'release notes 2.3.5' },
  { version: '2.3.4', publishedAt: '2026-11-20T10:00:00Z', notes: 'release notes 2.3.4' },
  { version: '2.3.3', publishedAt: '2026-11-15T10:00:00Z', notes: 'release notes 2.3.3' },
]
const releaseButtons = (renderer, kind) => collectNodes(renderer, (node) => node.type === 'button' && node.props?.className === 'dshsvc-release-chip' && String(node.props?.['data-testid'] || '').startsWith(`version-${kind}-release-`))

test('changelog marks the installed version independently of the viewed chip, caps at 8, and places publish metadata before the body', async () => {
  const renderer = createRenderer(versionRpc({
    currentNotes: { version: '2.3.0', notes: 'installed notes', publishedAt: '2026-12-18T07:00:00Z', prerelease: true, truncated: true, notesLimit: 20000 },
    latestNotes: { version: '2.4.0', notes: 'latest notes', publishedAt: '2026-12-20T10:00:00Z', truncated: false },
    history: releaseHistory(),
  }))
  try {
    await renderer.load()
    await renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
    await renderer.flush()
    const buttons = releaseButtons(renderer, 'plugin')
    assert.equal(buttons.length, 8, 'chips stay capped at 8 even with the installed version added')
    assert.equal(renderer.hasTest('version-plugin-release-2.3.0'), true, 'installed version outside the recent list is added')
    assert.equal(renderer.hasTest('version-plugin-release-2.3.3'), false, 'the oldest history entry makes room for the installed version')
    assert.equal(renderer.hasTest('version-plugin-release-2.3.0-current'), true)
    assert.equal(renderer.hasTest('version-plugin-release-2.4.0-current'), false)
    assert.equal(renderer.findByTestId('version-plugin-release-2.3.0').props['data-current'], 'true')
    assert.equal(renderer.findByTestId('version-plugin-release-2.3.0').props.title.includes('当前已安装版本'), true)
    assert.equal(renderer.findByTestId('version-plugin-release-2.3.0').props.title.includes('发布于 2026-12-18'), true)
    assert.equal(renderer.findByTestId('version-plugin-release-2.4.0').props.title.includes('可升级版本'), true)
    assert.equal(renderer.findByTestId('version-plugin-release-2.4.0').props.title.includes('发布于 2026-12-20'), true)
    assert.equal(renderer.findByTestId('version-plugin-release-2.3.6').props.title.includes('历史版本'), true)
    assert.equal(renderer.findByTestId('version-plugin-release-2.3.6').props.title.includes('发布于'), false, 'a missing publish date is not guessed')

    const panel = renderer.findByTestId('version-plugin-notes')
    const order = testIdOrder(panel)
    const metaAt = order.indexOf('version-plugin-notes-current-meta')
    const bodyAt = order.indexOf('version-plugin-notes-current-body')
    const truncatedAt = order.indexOf('version-plugin-notes-current-truncated')
    assert.ok(metaAt >= 0 && bodyAt > metaAt, `meta must sit under the chips and before the body: ${order.join(',')}`)
    assert.ok(truncatedAt > bodyAt, 'truncation note stays after the body')
    const metaText = nodeText(renderer.findByTestId('version-plugin-notes-current-meta'))
    assert.match(metaText, /发布于 2026-12-18/)
    assert.match(metaText, /预发布/)

    // 切到历史里的新版：描边落在 2.4.0，当前版 2.3.0 的小点仍在（二者独立）。
    await renderer.findByTestId('version-plugin-release-2.4.0').props.onClick()
    await renderer.flush()
    assert.equal(renderer.findByTestId('version-plugin-release-2.4.0').props['aria-pressed'], true)
    assert.equal(renderer.findByTestId('version-plugin-release-2.3.0').props['aria-pressed'], false)
    assert.equal(renderer.hasTest('version-plugin-release-2.3.0-current'), true)
    assert.equal(renderer.hasTest('version-plugin-release-2.4.0-current'), false)
    assert.match(nodeText(renderer.findByTestId('version-plugin-notes-current-body')), /release notes 2.4.0/)

    // 收起后从「有新版本」打开新版面：当前版不在最近列表时也要出现并可识别。
    await renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
    await renderer.flush()
    await renderer.findButton('有新版本：2.4.0').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('version-plugin-notes-latest-body'), true)
    assert.equal(releaseButtons(renderer, 'plugin').length, 8)
    assert.equal(renderer.hasTest('version-plugin-release-2.3.0-current'), true)
    assert.equal(renderer.findByTestId('version-plugin-release-2.4.0').props['aria-pressed'], true)
    assert.match(nodeText(renderer.findByTestId('version-plugin-notes-latest-body')), /latest notes/)
    // 点当前版标签：切回当前版正文面，而不是拿历史条目冒充。
    await renderer.findByTestId('version-plugin-release-2.3.0').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('version-plugin-notes-current-body'), true)
    assert.match(nodeText(renderer.findByTestId('version-plugin-notes-current-body')), /installed notes/)
  } finally { renderer.disposeFactory() }
})

test('installed-ahead pending restart marks the installed version, not the running one', async () => {
  const renderer = createRenderer(versionRpc({
    installedVersion: '2.3.1', pluginVersion: '2.3.0',
    currentNotes: { version: '2.3.1', notes: 'installed 2.3.1 notes', publishedAt: '2026-12-19T07:00:00Z', truncated: false },
    history: [
      { version: '2.3.1', publishedAt: '2026-12-19T07:00:00Z', notes: 'notes 2.3.1' },
      { version: '2.3.0', publishedAt: '2026-12-01T07:00:00Z', notes: 'notes 2.3.0' },
    ],
    update: {
      dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true },
      plugin: { current: '2.3.0', installed: '2.3.1', latest: '2.3.1', upToDate: true, status: 'available' },
    },
  }))
  try {
    await renderer.load()
    assert.match(renderer.text('settings.section'), /已安装 2\.3\.1，重启后生效/)
    await renderer.findByTestId('version-plugin-notes-toggle').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('version-plugin-release-2.3.1-current'), true)
    assert.equal(renderer.hasTest('version-plugin-release-2.3.0-current'), false)
    assert.equal(renderer.findByTestId('version-plugin-release-2.3.1').props.title.includes('当前已安装版本'), true)
    assert.match(nodeText(renderer.findByTestId('version-plugin-notes-current-body')), /installed 2\.3\.1 notes/)
  } finally { renderer.disposeFactory() }
})

test('changelog keeps old-host degradation, retries history failure, and survives rapid chip switching', async () => {
  // 旧接口：release-history 未知端点，入口仍能读当前版，无历史标签也无重试噪音。
  const unsupported = createRenderer(versionRpc({ historyMode: 'unsupported', currentNotes: { version: '2.3.0', notes: 'no-date notes', truncated: false } }))
  try {
    await unsupported.load()
    await unsupported.findByTestId('version-plugin-notes-toggle').props.onClick()
    await unsupported.flush()
    assert.match(unsupported.text(), /当前服务不支持历史版本/)
    assert.equal(unsupported.hasTest('version-plugin-release-2.3.0'), true)
    assert.equal(unsupported.findByTestId('version-plugin-release-2.3.0').props.title.includes('发布于'), false)
    assert.match(nodeText(unsupported.findByTestId('version-plugin-notes-current-body')), /no-date notes/)
  } finally { unsupported.disposeFactory() }

  // 历史列表失败：显示重试，重试成功后再出现完整标签。
  const failed = createRenderer(versionRpc({ history: releaseHistory(), historyMode: 'fail-first' }))
  try {
    await failed.load()
    await failed.findByTestId('version-plugin-notes-toggle').props.onClick()
    await failed.flush()
    assert.match(failed.text(), /暂时无法读取其他版本/)
    await failed.findButton('重试').props.onClick()
    await failed.flush()
    assert.match(failed.text(), /2\.4\.0/)
    assert.equal(failed.hasTest('version-plugin-release-2.4.0'), true)
    assert.equal(failed.hasTest('version-plugin-release-2.3.0-current'), true)
  } finally { failed.disposeFactory() }

  // 快速连续切换：最后一次选择生效，正文不串版本。
  const rapid = createRenderer(versionRpc({ history: releaseHistory() }))
  try {
    await rapid.load()
    await rapid.findByTestId('version-plugin-notes-toggle').props.onClick()
    await rapid.flush()
    await rapid.findByTestId('version-plugin-release-2.3.8').props.onClick()
    await rapid.findByTestId('version-plugin-release-2.3.5').props.onClick()
    await rapid.flush()
    assert.equal(rapid.findByTestId('version-plugin-release-2.3.5').props['aria-pressed'], true)
    assert.equal(rapid.findByTestId('version-plugin-release-2.3.8').props['aria-pressed'], false)
    assert.match(nodeText(rapid.findByTestId('version-plugin-notes-current-body')), /release notes 2\.3\.5/)
  } finally { rapid.disposeFactory() }
})
