import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { createStrictContext } from './strict-context.js'

const source = await readFile(new URL('../src/client/project-space.js', import.meta.url), 'utf8')

function loadShard(React, globals = {}) {
  const context = vm.createContext({ React, svcSurfaceStyle: () => ({}), svcButtonClass: () => 'button', ...globals })
  vm.runInContext(source + '\nthis.exports = { PROJECT_SPACE_I18N, createProjectSpace }', context)
  return context.exports
}

function reportFixture() {
  const largest = Array.from({ length: 25 }, (_, index) => ({ path: 'src/file-' + (index + 1) + '.js', size: (index + 1) * 1024 * 1024, mtime: 1700000000000 + index }))
  const types = Array.from({ length: 10 }, (_, index) => ({ name: '.type' + index, bytes: (index + 1) * 100, files: index + 1 }))
  return {
    jobId: 'job-1', name: 'dsh-service', bytes: 1000, allocated: 1200, files: 5, dirs: 3, skipped: 1, duplicates: 2, partial: true,
    tree: { name: 'dsh-service', bytes: 1000, files: 5, children: [
      { name: 'src', bytes: 600, files: 2, children: [{ name: 'a.js', bytes: 400, files: 1, children: [] }, { name: 'b.js', bytes: 200, files: 1, children: [] }] },
      { name: 'node_modules', bytes: 300, files: 1, children: [{ name: 'dep.js', bytes: 300, files: 1, children: [] }] },
      { name: 'README.md', bytes: 100, files: 1, children: [] },
    ] },
    largest, types, categories: [
      { name: 'source', bytes: 600, files: 3 }, { name: 'deps', bytes: 300, files: 1 }, { name: 'other', bytes: 100, files: 1 },
    ],
  }
}

function createHarness({ rpcCall, props = {}, translate, componentName = 'ProjectSpace' }) {
  let hookIndex = 0
  const slots = []
  let tree
  let rendering = false
  let dirty = false
  let mounted = true
  let component
  const React = {
    createElement(type, elementProps, ...children) {
      const next = { ...(elementProps || {}) }
      if (children.length) next.children = children.flat(Infinity)
      return { type, props: next }
    },
    useState(initial) {
      const index = hookIndex++
      if (!slots[index]) slots[index] = { kind: 'state', value: typeof initial === 'function' ? initial() : initial }
      const slot = slots[index]
      const set = (value) => {
        const next = typeof value === 'function' ? value(slot.value) : value
        if (!Object.is(next, slot.value)) {
          slot.value = next
          if (mounted) { dirty = true; schedule() }
        }
      }
      return [slot.value, set]
    },
    useRef(initial) {
      const index = hookIndex++
      if (!slots[index]) slots[index] = { kind: 'ref', current: initial }
      return slots[index]
    },
    useEffect(fn, deps) {
      const index = hookIndex++
      const previous = slots[index]
      if (previous && previous.deps && deps && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) return
      const slot = previous || { kind: 'effect' }
      slots[index] = slot
      slot.deps = deps
      pendingEffects.push([slot, fn])
    },
  }
  let pendingEffects = []
  let scheduled = false
  function schedule() {
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => { scheduled = false; renderNow() })
  }
  function renderNow() {
    if (!mounted) return
    if (rendering) { dirty = true; return }
    rendering = true
    try {
      do {
        dirty = false
        pendingEffects = []
        hookIndex = 0
        tree = component(props)
        const effects = pendingEffects
        pendingEffects = []
        for (const [slot, fn] of effects) {
          if (slot.cleanup) slot.cleanup()
          const cleanup = fn()
          slot.cleanup = typeof cleanup === 'function' ? cleanup : null
        }
      } while (dirty)
    } finally { rendering = false }
  }
  const shard = loadShard(React)
  const dictionary = shard.PROJECT_SPACE_I18N.zh
  const timerCalls = []
  const ctx = createStrictContext({
    services: { 'std:timer': {
      timeout(callback, delay) {
        timerCalls.push(delay)
        const id = setTimeout(callback, delay)
        return () => clearTimeout(id)
      },
    } },
  })
  const { ProjectSpace, StorageReport } = shard.createProjectSpace({ serviceTimer: ctx.get('std:timer'), rpcCall, ctx, useTranslation: () => translate || ((key, params = {}) => String(dictionary[key] || key).replace(/\{(\w+)\}/g, (m, k) => params[k] ?? m)) })
  component = componentName === 'StorageReport' ? StorageReport : ProjectSpace
  renderNow()
  const walk = (node, visit) => {
    if (Array.isArray(node)) { node.forEach((child) => walk(child, visit)); return }
    if (!node || typeof node !== 'object') return
    visit(node)
    walk(node.props?.children, visit)
  }
  const findByTestId = (id) => {
    let found
    walk(tree, (node) => { if (!found && node.props?.['data-testid'] === id) found = node })
    return found
  }
  const findAllByTestId = (id) => {
    const found = []
    walk(tree, (node) => { if (node.props?.['data-testid'] === id) found.push(node) })
    return found
  }
  const textOf = (node) => {
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node !== 'object') return String(node)
    return (node.props?.children || []).map(textOf).join('')
  }
  return {
    get tree() { return tree },
    get text() { return textOf(tree) },
    timerCalls,
    findByTestId, findAllByTestId,
    async flush() {
      for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve))
    },
    setProps(next) {
      props = next
      renderNow()
    },
    unmount() {
      mounted = false
      for (const slot of slots) if (slot?.kind === 'effect' && slot.cleanup) slot.cleanup()
    },
  }
}

function withFakeTimers(t) {
  const originalSet = globalThis.setTimeout
  const originalClear = globalThis.clearTimeout
  let now = 0, sequence = 0
  const timers = new Map()
  globalThis.setTimeout = (fn, delay = 0, ...args) => {
    const id = ++sequence
    timers.set(id, { fn, at: now + Math.max(0, Number(delay) || 0), args })
    return id
  }
  globalThis.clearTimeout = (id) => { timers.delete(id) }
  t.after(() => { globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear })
  return {
    advance(ms) {
      now += ms
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at <= now) { timers.delete(id); timer.fn(...timer.args) }
      }
    },
  }
}

test('project space dictionary has matching zh/en keys, placeholders and category labels', () => {
  const { PROJECT_SPACE_I18N } = loadShard({})
  const { zh, en } = PROJECT_SPACE_I18N
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  const placeholders = (text) => [...String(text).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
  for (const key of Object.keys(zh)) assert.deepEqual(placeholders(en[key]), placeholders(zh[key]), key)
  for (const name of ['deps', 'source', 'git', 'build', 'cache', 'backup', 'temp', 'data', 'other']) {
    assert.equal(typeof zh['project.category.' + name], 'string')
    assert.equal(typeof en['project.category.' + name], 'string')
  }
  for (const name of ['plugins', 'store', 'sessions', 'backups', 'attachments', 'pluginData', 'logs']) {
    assert.equal(typeof zh['project.category.' + name], 'string')
    assert.equal(typeof en['project.category.' + name], 'string')
  }
})

test('folder picker is lazy, starts manually, polls once and renders report', async (t) => {
  const fake = withFakeTimers(t)
  const calls = []
  const reports = []
  const report = reportFixture()
  let statusCalls = 0
  const harness = createHarness({
    props: { onReport: (value) => reports.push(value) },
    rpcCall: async (endpoint, payload) => {
      calls.push([endpoint, payload === undefined ? payload : JSON.parse(JSON.stringify(payload))])
      if (endpoint === 'project-folders') {
        if (!payload.id) return { ok: true, value: { folders: [{ id: 'p1', name: 'projects' }], current: null, parents: [], partial: false } }
        if (payload.id === 'p1') return { ok: true, value: { folders: [{ id: 'd1', name: 'dsh-service' }], current: { id: 'p1', name: 'projects' }, parents: [], partial: false } }
        return { ok: true, value: { folders: [], current: { id: 'd1', name: 'dsh-service' }, parents: [{ id: 'p1', name: 'projects' }], partial: true } }
      }
      if (endpoint === 'project-start') return { ok: true, value: { jobId: 'job-1' } }
      if (endpoint === 'project-status') {
        statusCalls++
        return statusCalls === 1
          ? { ok: true, value: { state: 'running', files: 2, dirs: 1, bytes: 512, skipped: 0, seconds: 1 } }
          : { ok: true, value: { state: 'done', files: 5, dirs: 3, bytes: 1000, skipped: 1, seconds: 2, report } }
      }
      throw new Error('unexpected endpoint ' + endpoint)
    },
  })
  t.after(() => harness.unmount())
  assert.equal(calls.length, 0, 'mount must not call RPC')
  assert.match(harness.text, /尚未分析/)
  await harness.findByTestId('project-choose').props.onClick()
  await harness.flush()
  assert.deepEqual(calls[0], ['project-folders', {}])
  assert.equal(harness.findByTestId('project-select-here').props.disabled, true)
  await harness.findAllByTestId('project-folder-choice')[0].props.onClick()
  await harness.flush()
  assert.deepEqual(calls[1], ['project-folders', { id: 'p1' }])
  await harness.findAllByTestId('project-folder-choice')[0].props.onClick()
  await harness.flush()
  assert.deepEqual(calls[2], ['project-folders', { id: 'd1' }])
  assert.match(harness.findByTestId('project-picker').props.children.map((child) => typeof child === 'object' ? child : child).toString() + harness.text, /部分目录无法读取/)
  await harness.findByTestId('project-select-here').props.onClick()
  await harness.flush()
  assert.deepEqual(calls[3], ['project-start', { id: 'd1' }])
  assert.equal(reports.at(-1), null, 'new scan clears the report for the AI section')
  assert.ok(harness.findByTestId('project-progress'))
  assert.ok(harness.timerCalls.includes(450), 'progress polling uses ctx.timer.timeout')
  assert.equal(calls.filter(([endpoint]) => endpoint === 'project-status').length, 1)
  fake.advance(450)
  await harness.flush()
  assert.equal(calls.filter(([endpoint]) => endpoint === 'project-status').length, 2)
  assert.equal(reports.at(-1), report)
  assert.match(harness.text, /空间分布.*项目源码.*项目依赖.*空间占用方块图.*文件夹排行/)
  assert.equal(harness.findByTestId('project-types-section'), undefined)
  assert.equal(harness.findByTestId('project-largest-section'), undefined)
  assert.match(harness.text, /实际分配.*1\.2 KB/)
  assert.doesNotMatch(harness.text, /硬链接重复计量/)
  assert.match(harness.text, /部分目录未统计/)
  assert.match(harness.text, /项目依赖/)
  assert.ok(harness.findByTestId('project-treemap-item-src'))
  await harness.findByTestId('project-treemap-item-src').props.onClick()
  await harness.flush()
  assert.ok(harness.findByTestId('project-treemap-item-a.js'))
  assert.match(harness.text, /src/)
  await harness.findByTestId('project-crumb-root').props.onClick()
  await harness.flush()
  assert.ok(harness.findByTestId('project-rank-node_modules'))
  await harness.findByTestId('project-rank-node_modules').props.onClick()
  await harness.flush()
  assert.ok(harness.findByTestId('project-treemap-item-dep.js'))
  assert.equal(harness.findByTestId('project-open-ai'), undefined)
  const before = calls.length
  const reportCount = reports.length
  await harness.findByTestId('project-again').props.onClick()
  await harness.flush()
  assert.equal(calls[before][0], 'project-start')
  assert.equal(reports[reportCount], null)
  assert.equal(reports.at(-1), report)
})

test('running scan can be cancelled and failed progress can be retried', async (t) => {
  const fake = withFakeTimers(t)
  const calls = []
  let statusMode = 'running'
  const harness = createHarness({
    rpcCall: async (endpoint, payload) => {
      calls.push([endpoint, payload === undefined ? payload : JSON.parse(JSON.stringify(payload))])
      if (endpoint === 'project-folders') return { ok: true, value: { folders: [], current: { id: 'd1', name: 'demo' }, parents: [], partial: false } }
      if (endpoint === 'project-start') return { ok: true, value: { jobId: 'job-2' } }
      if (endpoint === 'project-cancel') return { ok: true, value: {} }
      if (endpoint === 'project-status') {
        if (statusMode === 'failed') throw new Error('offline')
        if (statusMode === 'cancelled') return { ok: true, value: { state: 'cancelled', files: 0, dirs: 0, bytes: 0, skipped: 0, seconds: 1 } }
        return { ok: true, value: { state: 'running', files: 1, dirs: 0, bytes: 10, skipped: 0, seconds: 1 } }
      }
      throw new Error('unexpected endpoint ' + endpoint)
    },
  })
  t.after(() => harness.unmount())
  await harness.findByTestId('project-choose').props.onClick()
  await harness.flush()
  await harness.findByTestId('project-select-here').props.onClick()
  await harness.flush()
  assert.ok(harness.findByTestId('project-progress'))
  statusMode = 'failed'
  fake.advance(450)
  await harness.flush()
  assert.match(harness.text, /暂时无法获取分析进度/)
  statusMode = 'running'
  await harness.findByTestId('project-retry-progress').props.onClick()
  await harness.flush()
  assert.equal(calls.filter(([endpoint]) => endpoint === 'project-status').length, 3)
  await harness.findByTestId('project-cancel').props.onClick()
  await harness.flush()
  assert.ok(calls.some(([endpoint]) => endpoint === 'project-cancel'))
  statusMode = 'cancelled'
  fake.advance(450)
  await harness.flush()
  assert.match(harness.text, /已取消分析/)
})

test('project busy and failed scan timeout or limit show concise reasons', async (t) => {
  const busy = createHarness({
    rpcCall: async (endpoint) => {
      if (endpoint === 'project-folders') return { ok: true, value: { folders: [], current: { id: 'd1', name: 'demo' }, parents: [], partial: false } }
      if (endpoint === 'project-start') return { ok: false, error: 'project-busy' }
      throw new Error('unexpected ' + endpoint)
    },
  })
  t.after(() => busy.unmount())
  await busy.findByTestId('project-choose').props.onClick()
  await busy.flush()
  await busy.findByTestId('project-select-here').props.onClick()
  await busy.flush()
  assert.ok(busy.findByTestId('project-failed'))
  assert.match(busy.text, /已有项目扫描正在运行/)

  let failure = 'scan-timeout', jobs = 0
  const timedOut = createHarness({
    rpcCall: async (endpoint) => {
      if (endpoint === 'project-folders') return { ok: true, value: { folders: [], current: { id: 'd1', name: 'demo' }, parents: [], partial: false } }
      if (endpoint === 'project-start') return { ok: true, value: { jobId: 'job-' + (++jobs) } }
      if (endpoint === 'project-status') return { ok: true, value: { state: 'failed', error: failure, seconds: 2 } }
      throw new Error('unexpected ' + endpoint)
    },
  })
  t.after(() => timedOut.unmount())
  await timedOut.findByTestId('project-choose').props.onClick()
  await timedOut.flush()
  await timedOut.findByTestId('project-select-here').props.onClick()
  await timedOut.flush()
  assert.match(timedOut.text, /扫描超时，未生成报告/)
  assert.equal(timedOut.findByTestId('project-failed').props.role, 'alert')
  assert.equal(timedOut.findAllByTestId('project-retry-progress').length, 0, 'a terminal failure is not mistaken for a progress read failure')
  failure = 'scan-limit'
  await timedOut.findByTestId('project-again').props.onClick()
  await timedOut.flush()
  assert.match(timedOut.text, /已达到扫描资源限制/)
  assert.equal(jobs, 2)
})

function systemReportFixture(overrides = {}) {
  return {
    name: 'DSH storage', bytes: 100000, allocated: 120000, eligible: 23456, files: 158295, dirs: 42,
    skipped: 5, skippedReasons: { link: 2, permission: 1, device: 1, limit: 0, other: 1 },
    duplicates: 2, partial: true, incomplete: false, treeTrimmed: true,
    disk: { available: 50 * 1024 * 1024 },
    tree: { name: 'DSH storage', bytes: 100000, files: 5, children: [
      { name: '.pnpm-store', bytes: 60000, files: 3, children: [{ name: 'files', bytes: 60000, files: 3, children: [] }] },
      { name: 'profiles', bytes: 40000, files: 2, children: [] },
    ] },
    categories: [
      { name: 'store', bytes: 50000, files: 10, folders: [{ name: '.pnpm-store', bytes: 50000 }] },
      { name: 'sessions', bytes: 30000, files: 20, folders: [{ name: 'sessions', bytes: 30000 }] },
      { name: 'plugins', bytes: 19900, files: 5, folders: [{ name: 'profiles', bytes: 19900 }] },
      { name: 'backups', bytes: 100, files: 1, folders: [{ name: 'backups', bytes: 80 }, { name: '', bytes: 20 }] },
    ],
    types: [
      { name: '.hidden-type', bytes: 90000, files: 2 },
      { name: '.json', bytes: 10000, files: 1 },
    ],
    largest: [
      { path: 'profiles/big.dat', size: 1024 * 1024, mtime: 1700000000000 },
    ],
    ...overrides,
  }
}

test('shared StorageReport shows system cards, right panel, lazy sections and category details', async (t) => {
  const rightPanel = { type: 'section', props: { 'data-testid': 'right-cleanup-panel', children: ['cleanup-distribution'] } }
  const report = systemReportFixture()
  const harness = createHarness({
    componentName: 'StorageReport',
    props: { report, system: true, rightPanel },
    rpcCall: async () => { throw new Error('StorageReport must not call RPC') },
  })
  t.after(() => harness.unmount())
  await harness.flush()
  assert.match(harness.findByTestId('project-overview').props.children.map((node) => node.props?.children?.[1]?.props?.children || '').join(' '), /97\.7 KB/)
  const text = harness.text
  assert.match(text, /总占用.*97\.7 KB.*实际分配.*117 KB.*可清理.*22\.9 KB.*文件.*158,295.*磁盘剩余.*50\.0 MB/)
  assert.ok(harness.findByTestId('right-cleanup-panel'))
  const storeColor = harness.findByTestId('project-donut-segment-store').props.stroke
  assert.equal(harness.findByTestId('project-treemap-item-.pnpm-store').props.style.background, storeColor + '6b')
  assert.ok(JSON.stringify(harness.findByTestId('project-rank-.pnpm-store')).includes(storeColor))
  assert.ok(harness.findByTestId('project-ranking-grid'))
  assert.ok(harness.findByTestId('project-donut-svg'))
  assert.equal(harness.findByTestId('project-donut-svg').props.width, 184)
  assert.equal(harness.findByTestId('project-types-section'), undefined)
  assert.equal(harness.findByTestId('project-largest-section'), undefined)
  assert.doesNotMatch(text, /\.hidden-type/)
  assert.doesNotMatch(text, /跳过原因|符号链接|硬链接重复计量/)
  // 容量统计完整时不再显示「目录树仅展示主要文件夹」提示；只有未完整统计才提示。
  assert.doesNotMatch(text, /目录树仅展示主要文件夹/)
  assert.doesNotMatch(text, /部分目录未统计/)
  await harness.findByTestId('project-category-backups').props.onClick()
  await harness.flush()
  const detail = harness.findByTestId('project-category-detail')
  assert.ok(detail)
  assert.match(harness.text, /根目录文件|主要一级目录|&lt;1%|<1%/)
  assert.match(harness.text, /<1%/)
  assert.ok(harness.findByTestId('project-category-folder-backups'))
  assert.ok(harness.findByTestId('project-category-folder-root'))
  await harness.findByTestId('project-rank-.pnpm-store').props.onClick()
  await harness.flush()
  assert.ok(harness.findByTestId('project-treemap-item-files'))
  assert.equal(harness.findByTestId('project-treemap-item-files').props.style.background, storeColor + '6b')
  const selectedBefore = harness.findByTestId('project-category-detail')
  assert.ok(selectedBefore)
  harness.setProps({ report: { ...report, eligible: 999 }, system: true, rightPanel })
  await harness.flush()
  assert.ok(harness.findByTestId('project-category-detail'), 'same tree should not reset chart state')
})

test('shared StorageReport warns when tree is trimmed and files were also skipped', async (t) => {
  const report = systemReportFixture({ incomplete: true, partial: true, treeTrimmed: true })
  const harness = createHarness({ componentName: 'StorageReport', props: { report, system: true }, rpcCall: async () => { throw new Error('no RPC') } })
  t.after(() => harness.unmount())
  await harness.flush()
  assert.match(harness.text, /目录树仅展示主要文件夹；部分目录未统计，结果可能不完整/)
  assert.match(harness.text, /部分目录未统计，总占用可能偏低/)
  assert.doesNotMatch(harness.text, /容量统计完整/)
})

test('project StorageReport shows categories and treemap without skip breakdown or file lists', async (t) => {
  const report = reportFixture()
  report.skippedReasons = { link: 1 }
  report.categories[0].folders = [{ name: 'src', bytes: 600 }]
  const harness = createHarness({ componentName: 'StorageReport', props: { report, system: false }, rpcCall: async () => { throw new Error('no RPC') } })
  t.after(() => harness.unmount())
  await harness.flush()
  assert.match(harness.text, /空间分布.*项目源码.*空间占用方块图/)
  assert.equal(harness.findByTestId('project-types-section'), undefined)
  assert.equal(harness.findByTestId('project-largest-section'), undefined)
  assert.doesNotMatch(harness.text, /跳过原因|符号链接|硬链接重复计量/)
  await harness.findByTestId('project-category-source').props.onClick()
  await harness.flush()
  assert.ok(harness.findByTestId('project-category-folder-src'))
  assert.match(harness.text, /60%/)
})

test('treemap tiles use border-box with zero border and conditional padding so tiles never overlap', async (t) => {
  const report = reportFixture()
  report.tree = {
    name: 'wardrobe', bytes: 1050, files: 10, children: [
      { name: 'portrait', bytes: 289, files: 2, children: [] },
      { name: 'costume', bytes: 114, files: 2, children: [] },
      { name: 'tiny-a', bytes: 8, files: 1, children: [] },
      { name: 'tiny-b', bytes: 1, files: 1, children: [] },
    ],
  }
  const harness = createHarness({ componentName: 'StorageReport', props: { report, system: false }, rpcCall: async () => { throw new Error('no RPC') } })
  t.after(() => harness.unmount())
  await harness.flush()
  const treemap = harness.findByTestId('project-treemap')
  assert.equal(treemap.props.style.boxSizing, 'border-box')
  const items = treemap.props.children
  assert.ok(items.length >= 4)
  const boxes = items.map((item) => {
    const s = item.props.style
    assert.equal(s.boxSizing, 'border-box')
    assert.equal(s.border, 0)
    const left = parseFloat(s.left)
    const top = parseFloat(s.top)
    const width = parseFloat(s.width)
    const height = parseFloat(s.height)
    if (!item.props.children) assert.equal(s.padding, 0, 'small tiles without label must not inflate via padding')
    return { left, top, right: left + width, bottom: top + height }
  })
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j]
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      assert.ok(overlapX <= 1e-6 || overlapY <= 1e-6, `tiles ${i} and ${j} overlap`)
    }
  }
})

test('re-scan failure restores previous project report instead of wiping it', async (t) => {
  const report = reportFixture()
  let startCount = 0
  const harness = createHarness({
    rpcCall: async (endpoint) => {
      if (endpoint === 'project-folders') return { ok: true, value: { folders: [], current: { id: 'd1', name: 'dsh-service' }, parents: [], partial: false } }
      if (endpoint === 'project-start') {
        startCount += 1
        return startCount === 1 ? { ok: true, value: { jobId: 'job-ok' } } : { ok: false, error: 'project-busy' }
      }
      if (endpoint === 'project-status') return { ok: true, value: { state: 'done', files: 5, dirs: 3, bytes: 1000, skipped: 0, seconds: 1, report } }
      throw new Error('unexpected ' + endpoint)
    },
  })
  t.after(() => harness.unmount())
  await harness.findByTestId('project-choose').props.onClick()
  await harness.flush()
  await harness.findByTestId('project-select-here').props.onClick()
  await harness.flush()
  assert.ok(harness.findByTestId('project-donut-svg'))
  await harness.findByTestId('project-again').props.onClick()
  await harness.flush()
  assert.ok(harness.findByTestId('project-failed'))
  assert.ok(harness.findByTestId('project-donut-svg'), 'previous report is restored when re-scan fails')
})
