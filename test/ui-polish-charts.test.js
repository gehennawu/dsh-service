import { createRenderer } from './client-renderer.js'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

// 共享图表浮层、日历今天/悬停描边、窄屏仓库日历与连续活跃的定向验收。
const BASE_RPC = {
  version: { ok: true, value: { current: '0.3.0-rc.4', pluginVersion: '2.3.0', instanceId: 'charts' } },
  'check-update': { ok: true, value: { dsh: { current: '0.3.0-rc.4', latest: '0.3.0-rc.4', upToDate: true }, plugin: { current: '2.3.0', latest: '2.3.0', upToDate: true } } },
  health: { ok: true, value: { uptimeSeconds: 60, rssBytes: 1024, liveSessions: 0, persistedSessions: 0, activeAgents: 0, activeJobs: 0 } },
  'permissions-plan': { ok: true, value: { supported: false } },
  'backup-list': { ok: true, value: { items: [], totalBytes: 0 } },
  'usage-errors': { ok: true, value: { updatedAt: 0, errors: { models: [], tools: [] } } },
}

const pad2 = (value) => String(value).padStart(2, '0')
const dayKeyOf = (date) => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
const localToday = () => { const date = new Date(); date.setHours(0, 0, 0, 0); return date }
const shiftDay = (date, offset) => { const next = new Date(date); next.setDate(next.getDate() + offset); return next }

const textOf = (node) => {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).filter((text) => text !== '').join('\n')
  if (typeof node === 'object') {
    const children = node.children !== undefined ? node.children : node.props?.children
    return Array.isArray(children) ? children.map(textOf).filter((text) => text !== '').join(' ') : textOf(children)
  }
  return ''
}

const findClassNodes = (renderer, className) => {
  const found = []
  const visit = (node) => {
    if (Array.isArray(node)) { for (const child of node) visit(child); return }
    if (!node || typeof node !== 'object') return
    if (node.props?.className === className) found.push(node)
    for (const child of node.children || []) visit(child)
  }
  for (const root of renderer.roots()) visit(root)
  return found
}

const findAriaNodes = (node, aria, found = []) => {
  if (Array.isArray(node)) { for (const child of node) findAriaNodes(child, aria, found); return found }
  if (!node || typeof node !== 'object') return found
  if (node.props?.['aria-label'] === aria) found.push(node)
  for (const child of node.children || []) findAriaNodes(child, aria, found)
  return found
}

async function mountPanel(handler, options = {}) {
  const renderer = createRenderer(async (channel, endpoint, payload) => {
    assert.equal(channel, '/dsh-service')
    const custom = await handler(endpoint, payload)
    if (custom !== undefined) return custom
    if (BASE_RPC[endpoint] !== undefined) return BASE_RPC[endpoint]
    return { ok: false, error: 'offline' }
  }, options)
  await renderer.load()
  await renderer.flush()
  return renderer
}

const totals = (overrides = {}) => ({
  steps: 1,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  cacheHitRate: 0,
  ...overrides,
})

const makeUsage = (days, hours = []) => ({
  updatedAt: Date.now(),
  indexedSessions: 1,
  totals: {},
  projects: [],
  errors: { models: [], tools: [] },
  days,
  hours,
})

async function mountUsage(usage, options = {}) {
  const renderer = await mountPanel(async (endpoint) => {
    if (endpoint === 'usage' || endpoint === 'usage-refresh') return { ok: true, value: usage }
    if (endpoint === 'version') return BASE_RPC.version
    return undefined
  }, options)
  await renderer.findButton('模型统计').props.onClick()
  await renderer.flush()
  return renderer
}

const baseGitDays = () => {
  const currentYear = new Date().getFullYear()
  const previousYear = currentYear - 1
  const today = localToday()
  const yesterday = shiftDay(today, -1)
  const dayBefore = shiftDay(today, -2)
  const currentDays = {}
  const previousDays = {
    [`${previousYear}-12-28`]: { total: 1, repos: { r1: 1 } },
    [`${previousYear}-12-30`]: { total: 2, repos: { r1: 1, r2: 1 } },
    [`${previousYear}-12-31`]: { total: 3, repos: { r1: 3 } },
  }
  if (yesterday.getFullYear() === currentYear) currentDays[dayKeyOf(yesterday)] = { total: 2, repos: { r1: 2 } }
  if (dayBefore.getFullYear() === currentYear) currentDays[dayKeyOf(dayBefore)] = { total: 1, repos: { r1: 1 } }
  return { currentYear, previousYear, today, yesterday, dayBefore, currentDays, previousDays }
}

async function mountGit(options = {}) {
  const data = baseGitDays()
  const rpcCalls = []
  const renderer = await mountPanel(async (endpoint, payload) => {
    if (endpoint === 'git-activity') {
      rpcCalls.push({ ...payload })
      const requested = Number(payload?.year)
      const year = Number.isInteger(requested) ? requested : data.currentYear
      return {
        ok: true,
        value: {
          generatedAt: Date.now(),
          available: true,
          year,
          years: [data.currentYear, data.previousYear],
          repos: [
            { id: 'r1', name: 'repo-one', commits: 5 },
            { id: 'r2', name: 'repo-two', commits: 1 },
          ],
          days: year === data.currentYear ? data.currentDays : data.previousDays,
        },
      }
    }
    return undefined
  }, {
    ...options,
    initialStorage: {
      'dsh-service-overview-widgets': JSON.stringify({ order: ['gitActivity'], enabled: { gitActivity: true } }),
      ...(options.initialStorage || {}),
    },
  })
  await renderer.advanceTimer(2500)
  return { renderer, data, rpcCalls }
}

test('chart tooltip positioning flips at edges and clamps in narrow viewports', async () => {
  const renderer = await mountPanel(async () => undefined, { mountOnly: [] })
  const { chartTooltipPosition } = renderer.moduleExports().chartTools
  const center = chartTooltipPosition({ x: 220, y: 140 }, { width: 200, height: 100 }, { width: 1024, height: 768 })
  assert.deepEqual(center, { left: 232, top: 152, horizontal: 'right', vertical: 'bottom' })
  const corner = chartTooltipPosition({ x: 1000, y: 750 }, { width: 200, height: 100 }, { width: 1024, height: 768 })
  assert.deepEqual(corner, { left: 788, top: 638, horizontal: 'left', vertical: 'top' })
  const topLeft = chartTooltipPosition({ x: 4, y: 6 }, { width: 200, height: 100 }, { width: 1024, height: 768 })
  assert.equal(topLeft.left, 16)
  assert.equal(topLeft.top, 18)
  const narrow = chartTooltipPosition({ x: 310, y: 470 }, { width: 200, height: 100 }, { width: 320, height: 480 })
  assert.equal(narrow.horizontal, 'left')
  assert.equal(narrow.vertical, 'top')
  assert.equal(narrow.left, 98)
  assert.equal(narrow.top, 358)
  const tooWide = chartTooltipPosition({ x: 300, y: 20 }, { width: 320, height: 100 }, { width: 240, height: 480 })
  assert.equal(tooWide.left, 8)
  assert.equal(tooWide.horizontal, 'left')
  assert.ok(tooWide.left >= 8 && tooWide.top >= 8)
  renderer.disposeFactory()
})

test('shared usage tooltip follows the pointer, flips at edges, expands cache rows, and cleans up', async () => {
  const today = localToday()
  const todayKey = dayKeyOf(today)
  const yesterdayKey = dayKeyOf(shiftDay(today, -1))
  const usage = makeUsage({
    [todayKey]: { totals: totals({ steps: 8, inputTokens: 1000, outputTokens: 200, cacheReadTokens: 3000, cacheWriteTokens: 100, cacheHitRate: 3000 / 4100 }), projects: [] },
    [yesterdayKey]: { totals: totals({ steps: 1, inputTokens: 100, outputTokens: 10, cacheReadTokens: 500, cacheWriteTokens: 0, cacheHitRate: 500 / 600 }), projects: [] },
  })
  const docListeners = new Map()
  const winListeners = new Map()
  const add = (map) => (type, handler) => { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(handler) }
  const remove = (map) => (type, handler) => { map.get(type)?.delete(handler) }
  const previousDoc = globalThis.document
  globalThis.document = {
    addEventListener: add(docListeners),
    removeEventListener: remove(docListeners),
    head: null,
  }
  const renderer = await mountUsage(usage)
  const previousWindowListeners = {
    add: globalThis.window.addEventListener,
    remove: globalThis.window.removeEventListener,
  }
  globalThis.window.addEventListener = add(winListeners)
  globalThis.window.removeEventListener = remove(winListeners)
  try {
    const segment = () => renderer.findByTestId(`usage-segment-${todayKey}-inputTokens`)
    const trigger = { contains: (target) => target === triggerChild }
    const triggerChild = {}
    segment().props.onMouseEnter({ clientX: 220, clientY: 140, currentTarget: trigger })
    await renderer.flush()
    let tooltip = renderer.findByTestId('usage-tooltip')
    assert.equal(tooltip.props.role, 'tooltip')
    assert.equal(tooltip.props.style.position, 'fixed')
    assert.equal(tooltip.props.style.left, '232px')
    assert.equal(tooltip.props.style.top, '152px')
    assert.equal(tooltip.props['data-horizontal'], 'right')
    assert.equal(tooltip.props['data-vertical'], 'bottom')
    const text = textOf(tooltip)
    assert.match(text, new RegExp(`日期：${todayKey}`))
    assert.match(text, /输入 1,000 token/)
    assert.match(text, /输出 200 token/)
    assert.match(text, /缓存 Token 3,100 token/)
    assert.match(text, /读取 3,000 token/)
    assert.match(text, /写入 100 token/)
    assert.match(text, /总量 4,300 token/)
    assert.match(text, /成功模型步骤 8 次/)
    assert.match(text, /缓存命中率 73\.2%/)
    assert.equal(findAriaNodes(tooltip, '缓存 Token 3,100').length, 1)
    assert.equal(findAriaNodes(tooltip, '读取 3,000').length, 1)
    assert.equal(findAriaNodes(tooltip, '写入 100').length, 1)

    segment().props.onMouseMove({ clientX: 1000, clientY: 750 })
    await renderer.flush()
    tooltip = renderer.findByTestId('usage-tooltip')
    assert.equal(tooltip.props.style.left, '758px')
    assert.equal(tooltip.props.style.top, '508px')
    assert.equal(tooltip.props['data-horizontal'], 'left')
    assert.equal(tooltip.props['data-vertical'], 'top')
    segment().props.onMouseMove({ clientX: 0, clientY: 0 })
    await renderer.flush()
    tooltip = renderer.findByTestId('usage-tooltip')
    assert.equal(tooltip.props.style.left, '12px')
    assert.equal(tooltip.props.style.top, '12px')

    // 无缓存写入的那天花不开读取/写入两行，但汇总行与命中率仍在。
    renderer.findByTestId(`usage-segment-${yesterdayKey}-inputTokens`).props.onMouseEnter({ clientX: 120, clientY: 120, currentTarget: trigger })
    await renderer.flush()
    const noWriteText = textOf(renderer.findByTestId('usage-tooltip'))
    assert.match(noWriteText, /缓存 Token 500 token/)
    assert.match(noWriteText, /缓存命中率 83\.3%/)
    assert.doesNotMatch(noWriteText, /读取|写入/)

    // 外点（trigger 子树之外）关闭；trigger 内部 pointerdown 不算外点。
    const pointerDown = (target) => { for (const handler of docListeners.get('pointerdown') || []) handler({ target }) }
    pointerDown(triggerChild)
    await renderer.flush()
    assert.equal(renderer.hasTest('usage-tooltip'), true)
    pointerDown({})
    await renderer.flush()
    assert.equal(renderer.hasTest('usage-tooltip'), false)

    // Esc 与任意滚动清理。
    segment().props.onMouseEnter({ clientX: 220, clientY: 140, currentTarget: trigger })
    await renderer.flush()
    for (const handler of docListeners.get('keydown') || []) handler({ key: 'Escape', preventDefault() {} })
    await renderer.flush()
    assert.equal(renderer.hasTest('usage-tooltip'), false)
    segment().props.onMouseEnter({ clientX: 220, clientY: 140, currentTarget: trigger })
    await renderer.flush()
    for (const handler of winListeners.get('scroll') || []) handler({})
    await renderer.flush()
    assert.equal(renderer.hasTest('usage-tooltip'), false)

    // 切热力图维度（筛选/视图键变化）关闭旧范围提示。
    segment().props.onMouseEnter({ clientX: 220, clientY: 140, currentTarget: trigger })
    await renderer.flush()
    renderer.findByTestId('usage-heatmap-scope-hour').props.onClick()
    await renderer.flush()
    assert.equal(renderer.hasTest('usage-tooltip'), false)
    renderer.findByTestId('usage-heatmap-scope-day').props.onClick()
    await renderer.flush()

    // 触屏轻点显示；已超过阈值的拖动与漏报 move 的最终位移都不触发。
    segment().props.onPointerDown({ pointerType: 'touch', clientX: 100, clientY: 100, currentTarget: trigger })
    segment().props.onPointerMove({ pointerType: 'touch', clientX: 140, clientY: 100, currentTarget: trigger })
    segment().props.onPointerUp({ pointerType: 'touch', clientX: 140, clientY: 100, currentTarget: trigger })
    segment().props.onClick({ pointerType: 'touch', clientX: 140, clientY: 100, currentTarget: trigger })
    await renderer.flush()
    assert.equal(renderer.hasTest('usage-tooltip'), false)
    segment().props.onPointerDown({ pointerType: 'touch', clientX: 100, clientY: 100, currentTarget: trigger })
    segment().props.onPointerUp({ pointerType: 'touch', clientX: 140, clientY: 100, currentTarget: trigger })
    await renderer.flush()
    assert.equal(renderer.hasTest('usage-tooltip'), false)
    segment().props.onPointerDown({ pointerType: 'touch', clientX: 100, clientY: 100, currentTarget: trigger })
    segment().props.onPointerUp({ pointerType: 'touch', clientX: 101, clientY: 101, currentTarget: trigger })
    await renderer.flush()
    tooltip = renderer.findByTestId('usage-tooltip')
    assert.equal(tooltip.props.style.left, '113px')
    assert.equal(tooltip.props.style.top, '113px')
    // 触屏后的合成鼠标事件短时忽略，不关闭/重开浮层。
    segment().props.onMouseLeave({})
    segment().props.onMouseMove({ clientX: 50, clientY: 50 })
    await renderer.flush()
    assert.equal(renderer.hasTest('usage-tooltip'), true)
    // 触屏外点关闭后，紧随的合成 mouseenter/click 也不重新打开。
    pointerDown({})
    await renderer.flush()
    assert.equal(renderer.hasTest('usage-tooltip'), false)
    segment().props.onMouseEnter({ clientX: 50, clientY: 50 })
    segment().props.onClick({ pointerType: 'touch', clientX: 50, clientY: 50, currentTarget: trigger })
    await renderer.flush()
    assert.equal(renderer.hasTest('usage-tooltip'), false)
  } finally {
    renderer.disposeFactory()
    if (previousDoc === undefined) delete globalThis.document
    else globalThis.document = previousDoc
    if (previousWindowListeners.add === undefined) delete globalThis.window.addEventListener
    else globalThis.window.addEventListener = previousWindowListeners.add
    if (previousWindowListeners.remove === undefined) delete globalThis.window.removeEventListener
    else globalThis.window.removeEventListener = previousWindowListeners.remove
  }
})

test('usage heatmap keeps today unringed and outlines cells only on hover', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 15, 12).getTime() })
  const today = localToday()
  const todayKey = dayKeyOf(today)
  const olderKey = dayKeyOf(shiftDay(today, -2))
  const usage = makeUsage({
    [olderKey]: { totals: totals({ steps: 2, inputTokens: 50, outputTokens: 10 }), projects: [] },
  })
  const renderer = await mountUsage(usage)
  try {
    const cell = () => renderer.findByTestId(`usage-heatmap-cell-${todayKey}`)
    assert.equal(cell().props['data-value'], 0)
    const emptyStyle = renderer.findByTestId('usage-heatmap-legend-0').props.style
    assert.equal(emptyStyle.background, 'var(--dsh-svc-git-0, #eff2f5)')
    assert.equal(cell().props.style.background, emptyStyle.background)
    assert.equal(cell().props.style.boxShadow, emptyStyle.boxShadow, 'today uses the ordinary cell border')
    assert.equal(cell().props.style.opacity, undefined, 'cell opacity must not be altered for a today ring')
    assert.equal(cell().props.style.outline, undefined, 'today has no persistent outline')
    assert.equal(cell().props.style.outlineOffset, undefined)
    const older = renderer.findByTestId(`usage-heatmap-cell-${olderKey}`)
    assert.equal(older.props.style.outline, undefined)

    cell().props.onMouseEnter({ clientX: 200, clientY: 200 })
    await renderer.flush()
    assert.equal(cell().props.style.outline, '1px solid var(--dsw-alias-label-primary)')
    assert.equal(cell().props.style.outlineOffset, '1px')
    const tip = textOf(renderer.findByTestId('usage-heatmap-tooltip'))
    assert.match(tip, new RegExp(`^${todayKey}`))
    assert.match(tip, /Token 用量 0 token/)
    assert.match(tip, /模型步骤 0 次/)
    cell().props.onMouseLeave()
    await renderer.flush()
    assert.equal(renderer.hasTest('usage-heatmap-tooltip'), false)
    assert.equal(cell().props.style.outline, undefined, 'the hover outline clears when the pointer leaves')

    older.props.onMouseEnter({ clientX: 200, clientY: 200 })
    await renderer.flush()
    assert.equal(renderer.findByTestId(`usage-heatmap-cell-${olderKey}`).props.style.outline, '1px solid var(--dsw-alias-label-primary)')
    renderer.findByTestId(`usage-heatmap-cell-${olderKey}`).props.onMouseLeave()
    await renderer.flush()
    assert.equal(renderer.findByTestId(`usage-heatmap-cell-${olderKey}`).props.style.outline, undefined)

    // 非日期的小时打卡图不标今天；悬停仍临时描边，移出复原。
    renderer.findByTestId('usage-heatmap-scope-hour').props.onClick()
    await renderer.flush()
    const punch = renderer.findByTestId('usage-punch-cell-0-0')
    assert.equal(punch.props.style.background, emptyStyle.background)
    assert.equal(punch.props.style.boxShadow, emptyStyle.boxShadow)
    assert.equal(punch.props.style.outline, undefined)
    punch.props.onMouseEnter({ clientX: 210, clientY: 210 })
    await renderer.flush()
    const hoveredPunch = renderer.findByTestId('usage-punch-cell-0-0')
    assert.equal(hoveredPunch.props.style.outline, '1px solid var(--dsw-alias-label-primary)')
    const punchTip = textOf(renderer.findByTestId('usage-heatmap-tooltip'))
    assert.match(punchTip, /^周一 00 时/)
    assert.match(punchTip, /Token 用量 0 token/)
    hoveredPunch.props.onMouseLeave()
    await renderer.flush()
    assert.equal(renderer.findByTestId('usage-punch-cell-0-0').props.style.outline, undefined)
  } finally {
    renderer.disposeFactory()
  }
})

test('git calendar keeps today unringed, scopes streaks to the current year, and outlines only on hover', async () => {
  const { renderer, data, rpcCalls } = await mountGit()
  try {
    const { currentYear, previousYear, today, yesterday, dayBefore } = data
    const todayKey = dayKeyOf(today)
    const todayCell = renderer.findByTestId(`overview-git-cell-${todayKey}`)
    assert.equal(todayCell.props['data-value'], 0)
    assert.equal(todayCell.props.style.outline, undefined, 'today has no persistent outline')
    assert.equal(todayCell.props.style.outlineOffset, undefined)
    assert.equal(todayCell.props.style.opacity, undefined)
    // 悬停今天格仍给临时描边，移出复原。
    todayCell.props.onMouseEnter({ clientX: 240, clientY: 240 })
    await renderer.flush()
    const hoveredToday = renderer.findByTestId(`overview-git-cell-${todayKey}`)
    assert.equal(hoveredToday.props.style.outline, '1px solid var(--dsw-alias-label-primary)')
    assert.equal(hoveredToday.props.style.outlineOffset, '1px')
    hoveredToday.props.onMouseLeave()
    await renderer.flush()
    assert.equal(renderer.findByTestId(`overview-git-cell-${todayKey}`).props.style.outline, undefined)
    assert.equal(renderer.hasTest('overview-git-tooltip'), false)
    const olderKey = dayKeyOf(dayBefore)
    if (dayBefore.getFullYear() === currentYear) {
      assert.equal(renderer.findByTestId(`overview-git-cell-${olderKey}`).props.style.outline, undefined)
    }

    const yesterdayInYear = yesterday.getFullYear() === currentYear
    const dayBeforeInYear = dayBefore.getFullYear() === currentYear
    const expectedCurrentStreak = yesterdayInYear ? (dayBeforeInYear ? 2 : 1) : 0
    const currentStreak = renderer.findByTestId('overview-git-streak')
    assert.equal(textOf(currentStreak), `连续 ${expectedCurrentStreak} 天`)
    assert.match(currentStreak.props.title, new RegExp(`当前连续 ${expectedCurrentStreak} 天`))
    assert.match(currentStreak.props.title, new RegExp(`年度最长 ${expectedCurrentStreak} 天`))
    assert.match(currentStreak.props.title, new RegExp(`活跃 ${expectedCurrentStreak} 天`))
    assert.match(currentStreak.props.title, /单日最高/)

    // 历史年：不标今天，摘要为年末连续值；悬停写明年度最长/活跃天数/单日最高。
    const callsBeforeYear = rpcCalls.length
    renderer.findByTestId(`overview-git-year-${previousYear}`).props.onClick()
    await renderer.flush()
    assert.equal(rpcCalls.length, callsBeforeYear + 1)
    assert.equal(renderer.findByTestId(`overview-git-cell-${previousYear}-12-31`).props.style.outline, undefined)
    assert.equal(renderer.hasTest(`overview-git-cell-${todayKey}`), false)
    const yearEnd = renderer.findByTestId('overview-git-streak')
    assert.equal(textOf(yearEnd), '年末连续 2 天')
    assert.match(yearEnd.props.title, /年度最长 2 天/)
    assert.match(yearEnd.props.title, /活跃 3 天/)
    assert.match(yearEnd.props.title, /单日最高 3 次提交/)

    // 悬停格临时描边、浮层显示日期与右对齐仓库计数；移出复原。
    const hoveredCell = renderer.findByTestId(`overview-git-cell-${previousYear}-12-30`)
    hoveredCell.props.onMouseEnter({ clientX: 240, clientY: 240 })
    await renderer.flush()
    assert.equal(renderer.findByTestId(`overview-git-cell-${previousYear}-12-30`).props.style.outline, '1px solid var(--dsw-alias-label-primary)')
    const gitTip = textOf(renderer.findByTestId('overview-git-tooltip'))
    assert.equal(gitTip, `${previousYear}-12-30\n提交 2\nrepo-one 1\nrepo-two 1`)
    renderer.findByTestId(`overview-git-cell-${previousYear}-12-30`).props.onMouseLeave()
    await renderer.flush()
    assert.equal(renderer.hasTest('overview-git-tooltip'), false)
    assert.equal(renderer.findByTestId(`overview-git-cell-${previousYear}-12-30`).props.style.outline, undefined)

    // 仓库筛选只重算已有日桶，不再发 Git 请求。
    const callsBeforeFilter = rpcCalls.length
    renderer.findByTestId('overview-git-repo-repo-two').props.onClick()
    await renderer.flush()
    assert.equal(rpcCalls.length, callsBeforeFilter)
    const filtered = renderer.findByTestId('overview-git-streak')
    assert.equal(textOf(filtered), '年末连续 0 天')
    assert.match(filtered.props.title, /年度最长 1 天/)
    assert.match(filtered.props.title, /活跃 1 天/)
    assert.match(filtered.props.title, /单日最高 1 次提交/)
  } finally {
    renderer.disposeFactory()
  }
})

test('git streak helper handles today fallback, year-end, leap day, year start and empty years', async () => {
  const renderer = await mountPanel(async () => undefined, { mountOnly: [] })
  const { computeGitStreak } = renderer.moduleExports().chartTools
  const entries = (...counts) => counts.map((count, index) => ({ key: `2024-01-${pad2(index + 1)}`, count }))
  // 当前年：今天无提交时从昨天回溯，遇空日停止。
  assert.deepEqual(computeGitStreak(entries(1, 1, 0), { currentYear: true }), { streak: 2, longest: 2, activeDays: 2, maxDay: 1 })
  assert.deepEqual(computeGitStreak(entries(1, 0, 0), { currentYear: true }), { streak: 0, longest: 1, activeDays: 1, maxDay: 1 })
  assert.deepEqual(computeGitStreak(entries(1, 0, 2), { currentYear: true }), { streak: 1, longest: 1, activeDays: 2, maxDay: 2 })
  assert.deepEqual(computeGitStreak(entries(1, 1, 2), { currentYear: true }), { streak: 3, longest: 3, activeDays: 3, maxDay: 2 })
  // 历史年：从年末回溯，不借用下一年。
  assert.deepEqual(computeGitStreak(entries(2, 0, 1, 3), { currentYear: false }), { streak: 2, longest: 2, activeDays: 3, maxDay: 3 })
  // 闰日连续按日期序列计；年初截断。
  assert.deepEqual(computeGitStreak(entries(1, 2, 3), { currentYear: false }), { streak: 3, longest: 3, activeDays: 3, maxDay: 3 })
  assert.deepEqual(computeGitStreak([{ key: '2024-01-01', count: 1 }], { currentYear: true }), { streak: 1, longest: 1, activeDays: 1, maxDay: 1 })
  // 空年不虚报。
  assert.deepEqual(computeGitStreak(entries(0, 0, 0), { currentYear: true }), { streak: 0, longest: 0, activeDays: 0, maxDay: 0 })
  assert.deepEqual(computeGitStreak([], { currentYear: false }), { streak: 0, longest: 0, activeDays: 0, maxDay: 0 })
  renderer.disposeFactory()
})

test('narrow git calendar scrolls to today, starts history at the beginning, and only fades real overflow', async () => {
  const makeScroller = (todayRight) => {
    const scroller = {
      scrollLeft: 0,
      scrollWidth: 1040,
      clientWidth: 520,
      getBoundingClientRect: () => ({ left: 0, right: 520, top: 0, bottom: 100 }),
      querySelector(selector) {
        if (selector.includes('overview-git-cell-')) {
          return { getBoundingClientRect: () => ({ left: todayRight - 20 - scroller.scrollLeft, right: todayRight - scroller.scrollLeft, top: 0, bottom: 20 }) }
        }
        return null
      },
      querySelectorAll() {
        return [
          { getBoundingClientRect: () => ({ left: 0 - scroller.scrollLeft, right: 20 - scroller.scrollLeft, top: 0, bottom: 20 }) },
          { getBoundingClientRect: () => ({ left: todayRight - 20 - scroller.scrollLeft, right: todayRight - scroller.scrollLeft, top: 0, bottom: 20 }) },
        ]
      },
    }
    return scroller
  }
  const scroller = makeScroller(900)
  const { renderer, data } = await mountGit({
    wireRefs: true,
    refElement: (output) => (output.props?.className === 'dshsvc-git-scroll' ? scroller : {}),
  })
  try {
    // 当前年首次打开定位到最近日期（今天格右缘贴靠视口右缘，留 4px 边距）。
    assert.equal(scroller.scrollLeft, 900 - 516)
    assert.equal(renderer.hasTest('overview-git-fade-left'), true)
    assert.equal(renderer.hasTest('overview-git-fade-right'), false)
    const stylesheet = await readFile(new URL('../client.js', import.meta.url), 'utf8')
    assert.match(stylesheet, /\.dshsvc-git-fade\{[^}]*pointer-events:none/)
    assert.match(stylesheet, /\.dshsvc-git-fade-left\{[^}]*linear-gradient\(to right/)
    assert.match(stylesheet, /\.dshsvc-git-fade-right\{[^}]*linear-gradient\(to left/)

    // 手动滚动后数据刷新不抢位置；两个方向都有更多真实内容时同时渐隐。
    scroller.scrollLeft = 50
    findClassNodes(renderer, 'dshsvc-git-scroll')[0].props.onScroll({ currentTarget: scroller })
    await renderer.flush()
    assert.equal(renderer.hasTest('overview-git-fade-left'), true)
    assert.equal(renderer.hasTest('overview-git-fade-right'), true)
    renderer.findByTestId('overview-refresh-git').props.onClick()
    await renderer.flush()
    assert.equal(scroller.scrollLeft, 50)

    // 切回历史年从起点看，仅右侧有更多内容。
    renderer.findByTestId(`overview-git-year-${data.previousYear}`).props.onClick()
    await renderer.flush()
    assert.equal(scroller.scrollLeft, 0)
    assert.equal(renderer.hasTest('overview-git-fade-left'), false)
    assert.equal(renderer.hasTest('overview-git-fade-right'), true)
  } finally {
    renderer.disposeFactory()
  }

  // 桌面无溢出：不自动滚动也不加渐隐装饰。
  const wideScroller = makeScroller(500)
  const wide = await mountGit({
    wireRefs: true,
    refElement: (output) => (output.props?.className === 'dshsvc-git-scroll' ? wideScroller : {}),
  })
  try {
    assert.equal(wideScroller.scrollLeft, 0)
    assert.equal(wide.renderer.hasTest('overview-git-fade-left'), false)
    assert.equal(wide.renderer.hasTest('overview-git-fade-right'), false)
  } finally {
    wide.renderer.disposeFactory()
  }
})
