// 客户端产物的可重复基准：模块启动、真实设置面板交互与长期内存循环。
// 只读取产物，不构建、不联网、不接触运行中的 DSH 宿主。无浏览器 DOM/CSS 排版；
// 使用轻量 React hooks 测试替身执行实际压缩产物与插件 apply。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { availableParallelism, cpus, release, tmpdir, totalmem } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { createRenderer } from '../test/client-renderer.js'
import { gzipSync, brotliCompressSync } from 'node:zlib'

const SCRIPT = fileURLToPath(import.meta.url)
const args = parseArgs(process.argv.slice(2))
if (args.help) {
  console.log(`用法: node scripts/bench-client.mjs [产物路径] [选项]
  --artifact <文件>            被测客户端产物，默认 ./client.js
  --mode quick|long            预设：quick 短跑，long 更多启动/交互/内存样本
  --quick / --long             等价于 --mode quick / --mode long
  --samples <N>                启动采样数；默认 quick=7、long=25
  --warmups <N>                启动预热数；默认 quick=2、long=3
  --interaction-iterations <N> 交互轮数；默认 quick=3、long=15
  --memory-cycles <N>          每次清理后重建面板的轮数；默认 quick=30、long=300
  --memory-interval <N>        每 N 轮强制 GC 并记录一次内存；默认 quick=10、long=25
  --compare <文件>             同时测量旧产物并用相同数据生成对比
  --no-memory                  跳过内存循环（交互仍执行）
  --output <文件>              把 JSON 写到文件；标准输出始终打印 JSON
  --gc                         仅内部使用：已由 --expose-gc 子进程运行`)
  process.exit(0)
}

const mode = args.mode
const samples = args.samples ?? (mode === 'long' ? 25 : 7)
const warmups = args.warmups ?? (mode === 'long' ? 3 : 2)
const interactionIterations = args.interactionIterations ?? (mode === 'long' ? 15 : 3)
const memoryCycles = args.memoryCycles ?? (mode === 'long' ? 300 : 30)
const memoryInterval = args.memoryInterval ?? (mode === 'long' ? 25 : 10)
const artifacts = [resolve(args.artifact ?? 'client.js')]
if (args.compare !== undefined) artifacts.push(resolve(args.compare))
const savedConsole = { info: console.info, warn: console.warn }
if (!process.env.BENCH_DEBUG) {
  // 客户端挂载时会打印就绪日志；基准的 stdout 必须是可解析的纯 JSON。
  console.info = () => {}
  console.warn = () => {}
}

if (!args.gc && typeof globalThis.gc !== 'function' && !args.noMemory) {
  const result = spawnSync(process.execPath, ['--expose-gc', SCRIPT, ...process.argv.slice(2), '--gc'], { stdio: 'inherit' })
  process.exit(result.status ?? 1)
}


const startedAt = new Date().toISOString()
const fixture = createFixture()
const results = []
for (const path of artifacts) results.push(await measureArtifact(path))
const report = {
  schema: 1,
  startedAt,
  environment: {
    node: process.version,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
    cpuModel: cpus()[0]?.model ?? 'unknown',
    cpus: availableParallelism(),
    totalMemoryBytes: totalmem(),
    tmpdir: tmpdir(),
    gcExposed: typeof globalThis.gc === 'function',
    caveat: '轻量 React hooks 替身；无浏览器布局、绘制、真实网络与宿主进程；绝对耗时受本机状态影响，优先比较同次运行。',
  },
  options: {
    mode, samples, warmups, interactionIterations, memoryCycles, memoryInterval,
    memory: !args.noMemory, fixture: { sessions: fixture.sessions.length, skills: fixture.skills.length, usageDays: fixture.usage.days ? Object.keys(fixture.usage.days).length : 0 },
  },
  artifacts: results,
}
if (results.length === 2) report.compare = compareResults(results[1], results[0])
const json = JSON.stringify(report, null, 2)
if (args.output !== undefined) await writeFile(resolve(args.output), json + '\n')
Object.assign(console, savedConsole)
console.log(json)

function parseArgs(argv) {
  const out = { mode: 'quick', noMemory: false, gc: false }
  const next = (i, flag) => { if (argv[i + 1] === undefined) throw new Error(`${flag} 缺少参数`); return argv[i + 1] }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') out.help = true
    else if (arg === '--quick') out.mode = 'quick'
    else if (arg === '--long') out.mode = 'long'
    else if (arg === '--no-memory') out.noMemory = true
    else if (arg === '--gc') out.gc = true
    else if (arg === '--mode') out.mode = next(i++, arg)
    else if (arg === '--artifact') out.artifact = next(i++, arg)
    else if (arg === '--compare') out.compare = next(i++, arg)
    else if (arg === '--output') out.output = next(i++, arg)
    else if (arg === '--samples') out.samples = Number(next(i++, arg))
    else if (arg === '--warmups') out.warmups = Number(next(i++, arg))
    else if (arg === '--interaction-iterations') out.interactionIterations = Number(next(i++, arg))
    else if (arg === '--memory-cycles') out.memoryCycles = Number(next(i++, arg))
    else if (arg === '--memory-interval') out.memoryInterval = Number(next(i++, arg))
    else if (arg.startsWith('-')) throw new Error(`未知选项: ${arg}`)
    else if (out.artifact === undefined) out.artifact = arg
    else throw new Error(`多余参数: ${arg}`)
  }
  if (!['quick', 'long'].includes(out.mode)) throw new Error('模式必须是 quick 或 long')
  for (const key of ['samples', 'warmups', 'interactionIterations', 'memoryCycles', 'memoryInterval']) {
    if (out[key] !== undefined && (!Number.isInteger(out[key]) || out[key] < (key === 'warmups' ? 0 : 1))) throw new Error(`${key} 必须是${key === 'warmups' ? '非负' : '正'}整数`)
  }
  return out
}

async function measureArtifact(path) {
  const source = await readFile(path, 'utf8')
  const identity = {
    path,
    bytes: Buffer.byteLength(source),
    gzip9Bytes: gzipSync(source, { level: 9 }).length,
    brotli11Bytes: brotliCompressSync(source).length,
    sha256: createHash('sha256').update(source).digest('hex'),
  }
  // 文件名和尾注释逐样本变化，避免命中 V8 的同源编译缓存。
  const compile = tag => new vm.Script(`${source}\n// variant ${tag}`, { filename: `${path}#${tag}` })
  const timings = { compileMs: [], activateMs: [], firstRenderMs: [], bootMs: [] }
  for (let i = -warmups; i < samples; i++) {
    const start = performance.now()
    const script = compile(i)
    const compiled = performance.now()
    const renderer = await activate(script)
    const activated = performance.now()
    await mount(renderer)
    const ready = performance.now()
    if (i >= 0) {
      timings.compileMs.push(compiled - start)
      timings.activateMs.push(activated - compiled)
      timings.firstRenderMs.push(ready - activated)
      timings.bootMs.push(ready - start)
    }
    dispose(renderer)
  }
  const script = compile('shared')
  const interactions = new Map()
  await runCycle(script, interactionIterations, interactions)
  let memory
  if (!args.noMemory) {
    memory = { available: typeof globalThis.gc === 'function', interval: memoryInterval, cycles: memoryCycles, samples: [] }
    if (memory.available) {
      let gcCalls = 0
      const collect = async () => {
        // V8 增量标记可能需多轮完整 GC 与排空微任务后才能稳定堆数字。
        for (let round = 0; round < 3; round += 1) {
          globalThis.gc()
          gcCalls++
          await new Promise((resolve) => setImmediate(resolve))
        }
      }
      // 内存循环复用同一个已编译 Script，只重复模块求值、activate、交互和清理；
      // 避免把每次重编译不同源码的 V8 代码缓存误算成插件泄漏。
      await runCycle(script)
      await collect()
      const base = memorySnapshot(0, gcCalls)
      memory.samples.push(base)
      for (let cycle = 1; cycle <= memoryCycles; cycle += 1) {
        await runCycle(script)
        if (cycle % memoryInterval === 0 || cycle === memoryCycles) {
          await collect()
          memory.samples.push(memorySnapshot(cycle, gcCalls))
        }
      }
      const first = memory.samples[0]
      const last = memory.samples.at(-1)
      memory.retained = {
        heapUsedBytes: last.heapUsedBytes - first.heapUsedBytes,
        externalBytes: last.externalBytes - first.externalBytes,
        arrayBuffersBytes: last.arrayBuffersBytes - first.arrayBuffersBytes,
        rssBytes: last.rssBytes - first.rssBytes,
      }
      memory.note = '每样本点在强制 GC 后采集；瞬时分配和外部内存抖动不等同泄漏，需多次运行判断趋势。'
    }
  }
  return {
    ...identity,
    startup: Object.fromEntries(Object.entries(timings).map(([name, values]) => [name, summarize(values)])),
    interaction: {
      iterations: interactionIterations,
      actions: Object.fromEntries([...interactions].map(([name, values]) => [name, summarize(values)])),
    },
    memory,
  }

  function memorySnapshot(cycle, gcCount) {
    const usage = process.memoryUsage()
    return {
      cycle,
      heapUsedBytes: usage.heapUsed,
      heapTotalBytes: usage.heapTotal,
      externalBytes: usage.external,
      arrayBuffersBytes: usage.arrayBuffers,
      rssBytes: usage.rss,
      gcCount,
    }
  }
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * q) - 1)]
  return {
    n: values.length,
    min: round(sorted[0]), p50: round(pick(0.5)), p95: round(pick(0.95)), max: round(sorted.at(-1)),
    mean: round(values.reduce((sum, value) => sum + value, 0) / values.length),
    samples: values.map(round),
  }
}
function round(value) { return Number(value.toFixed(3)) }

function compareResults(before, after) {
  if (before.sha256 === after.sha256) {
    return { identicalArtifact: true, note: '两个文件逐字节相同，差异仅为同机重复测量噪声。' }
  }
  const pct = (from, to) => from === 0 ? null : round((to - from) / from * 100)
  const actions = {}
  for (const [name, value] of Object.entries(after.interaction.actions)) {
    if (before.interaction.actions[name] !== undefined) {
      actions[name] = { p50Percent: pct(before.interaction.actions[name].p50, value.p50), p95Percent: pct(before.interaction.actions[name].p95, value.p95) }
    }
  }
  return {
    identicalArtifact: false,
    bytesPercent: pct(before.bytes, after.bytes),
    metrics: {
      compileP50Percent: pct(before.startup.compileMs.p50, after.startup.compileMs.p50),
      bootP50Percent: pct(before.startup.bootMs.p50, after.startup.bootMs.p50),
      bootP95Percent: pct(before.startup.bootMs.p95, after.startup.bootMs.p95),
      firstRenderP50Percent: pct(before.startup.firstRenderMs.p50, after.startup.firstRenderMs.p50),
    },
    actions,
  }
}

async function activate(script) {
  const renderer = createRenderer(async (_, endpoint, payload) => fixture.rpcResponse(endpoint, payload ?? {}), {
    mountOnly: [], featureSettings: { ...fixture.features }, evaluateClient: () => script.runInThisContext(),
  })
  await renderer.load()
  return renderer
}

async function mount(renderer) {
  renderer.mount('settings.section')
  await renderer.flush()
  renderer.findByTestId('health-display')
}

function dispose(renderer) {
  renderer.unmount('settings.section')
  renderer.disposeFactory()
  delete globalThis.window
  delete globalThis.localStorage
}

async function runCycle(script, iterations = 1, actions = new Map()) {
  const renderer = await activate(script)
  async function click(id, target, attr, expected) {
    const node = renderer.findByTestId(id)
    const start = performance.now()
    await node.props.onClick()
    await renderer.flush()
    const elapsed = performance.now() - start
    if (target.endsWith('-')) assert.ok(renderer.findAllByTestIdPrefix(target).length > 0, target)
    else {
      const result = renderer.findByTestId(target)
      if (attr) assert.equal(result.props[attr], expected, id)
    }
    if (!actions.has(id)) actions.set(id, [])
    actions.get(id).push(elapsed)
  }
  try {
    await mount(renderer)
    for (let i = 0; i < iterations; i++) {
      await click('service-tab-usage', 'usage-statistics-region')
      for (const id of ['usage-range-all', 'usage-range-30']) await click(id, id, 'aria-pressed', true)
      await click('usage-heatmap-scope-hour', 'usage-punch-grid')
      await click('usage-heatmap-scope-day', 'usage-heatmap-grid')
      await click('service-tab-maintenance', 'maintenance-tab-diagnostics')
      await click('maintenance-tab-diagnostics', 'health-card')
      await click('maintenance-tab-sessions', 'sessions-row-')
      await click('maintenance-tab-skills', 'skill-entry-')
      await click('maintenance-tab-backup', 'maintenance-card')
      await click('service-tab-configuration', 'config-tab-notifications')
      await click('config-tab-notifications', 'config-notifications-page')
      await click('config-tab-features', 'config-tab-features', 'aria-selected', 'true')
      await click('service-tab-overview', 'health-display')
    }
  } finally { dispose(renderer) }
}

function createFixture() {
  const now = Date.now()
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const dateKey = (offset) => {
    const date = new Date(today)
    date.setDate(date.getDate() + offset)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  }
  const totals = (n) => ({
    steps: 4, inputTokens: n, outputTokens: Math.round(n * 0.2),
    cacheReadTokens: Math.round(n * 0.8), cacheWriteTokens: Math.round(n * 0.1), cacheHitRate: 0.44,
  })
  const projectIds = ['alpha', 'beta', 'gamma']
  const models = ['model-fast', 'model-balanced', 'model-reasoning', 'model-mini']
  const makeProjectModels = (n) => projectIds.map((id, p) => ({
    id, title: `Project ${id}`, path: `/workspace/${id}`, totals: totals(n + p * 100),
    models: models.map((model, m) => ({ id: `p${p}/${model}`, provider: `p${p}`, model, totals: totals(n + p * 100 + m * 20) })),
  }))
  const days = {}
  const hours = []
  for (let offset = -139; offset <= 0; offset++) {
    const key = dateKey(offset)
    days[key] = { totals: totals(600 + Math.abs(offset % 17) * 50), projects: makeProjectModels(300 + Math.abs(offset % 11) * 30) }
  }
  for (let weekday = 0; weekday < 7; weekday++) {
    for (let hour = 0; hour < 24; hour++) {
      const t = totals(20 + weekday * 7 + hour * 3)
      hours.push({ weekday, hour, totals: t, projects: projectIds.map((id, i) => ({ id, title: `Project ${id}`, totals: totals(5 + i * 2 + hour) })) })
    }
  }
  const usage = {
    updatedAt: now, indexedSessions: 360, detachedSessions: 0, successfulSessions: 360,
    projects: projectIds.map((id) => ({ id, title: `Project ${id}`, path: `/workspace/${id}`, missing: false })),
    totals: { ...totals(60000), cacheHitRate: 0.44 }, days, hours,
    errors: { models: [{ key: 'x', provider: 'p0', model: 'model-fast', code: 'RATE_LIMIT', status: 429, message: 'rate', count: 2, projectId: 'alpha', projectTitle: 'Project alpha' }], tools: [] },
    failedSessions: [],
  }
  const sessions = Array.from({ length: 600 }, (_, i) => ({
    id: `session-${String(i).padStart(4, '0')}`, title: `Benchmark session ${i}`,
    cwd: `/workspace/${projectIds[i % projectIds.length]}`, createdAt: now - i * 60000,
    live: false, persisted: true, archived: false, bytes: 1200 + i, events: 12, subagent: i % 9 === 0,
  }))
  const sessionHits = Array.from({ length: 180 }, (_, i) => ({ sessionId: `session-${String(i).padStart(4, '0')}`, title: `Benchmark session ${i}`, items: [{ seq: i + 1, snippet: 'benchmark match' }] }))
  const skills = Array.from({ length: 150 }, (_, i) => ({
    id: `skill-${String(i).padStart(3, '0')}`, name: `bench-skill-${i}`, description: `Benchmark skill ${i}`,
    usage: i % 4 === 0 ? 'Use for benchmark coverage' : '', invocation: { model: i % 3 === 0, user: i % 3 !== 2 },
    source: i % 2 === 0 ? 'user-agents' : 'project-dsh', writable: true, shadowed: false, annotated: false,
  }))
  const features = { healthDiagnostics: true, modelUsage: true, quotaLookup: true, backupMaintenance: true, taskNotifications: true, healthz: true, skillManager: true, subagentRoute: true, mainModelFallback: true, subagentModelsDock: true, mobileAdaptation: false, sessionManager: true, fileEditor: true, modelProviderIcons: true, modelCatalog: true, sidebarSettingsEntry: true, sidebarPanel: false }
  return { now, usage, sessions, sessionHits, skills, features, rpcResponse }

  function rpcResponse(endpoint, payload) {
    if (endpoint === 'version') return { ok: true, value: { current: '0.3.0', latest: '0.3.0', upToDate: true, instanceId: 'bench-instance' } }
    if (endpoint === 'check-update') return { ok: true, value: { current: '0.3.0', latest: '0.3.0', upToDate: true } }
    if (endpoint === 'health') return { ok: true, value: { platform: process.platform, arch: process.arch, nodeVersion: process.version, uptimeSeconds: 600, rssBytes: 80 * 1024 * 1024, liveSessions: 2, persistedSessions: 600, activeAgents: 0, activeJobs: 1 } }
    if (endpoint === 'backup-list') return { ok: true, value: { items: [], totalBytes: 0 } }
    if (endpoint === 'permissions-plan') return { ok: true, value: { supported: true, items: [], directoryModeIssues: 0, fileModeIssues: 0, unreadable: 0 } }
    if (endpoint === 'diagnostics') return { ok: true, value: { checks: [], status: 'ok' } }
    if (endpoint === 'activity') return { ok: true, value: { hasActive: false, items: [] } }
    if (endpoint === 'quota') return { ok: true, value: { providers: [], serverTime: now, updatedAt: now } }
    if (endpoint === 'usage' || endpoint === 'usage-refresh') return { ok: true, value: usage }
    if (endpoint === 'usage-errors') return { ok: true, value: { updatedAt: usage.updatedAt, errors: usage.errors } }
    if (endpoint === 'sessions-list') return { ok: true, value: { available: true, items: sessions, archivedIds: [], deleted: [] } }
    if (endpoint === 'sessions-bytes') return { ok: true, value: { bytes: Object.fromEntries((payload.ids ?? []).map((id) => [id, 1024])) } }
    if (endpoint === 'sessions-search') return { ok: true, value: { available: true, query: payload.query ?? '', scope: payload.scope ?? 'all', hits: sessionHits } }
    if (endpoint === 'skills-list') return { ok: true, value: { roots: [], entries: skills, llmAvailable: true } }
    if (endpoint === 'skills-batch-status') return { ok: true, value: { phase: 'idle', total: 0, done: 0, failures: [], current: null, estBytes: 0, logs: [] } }
    if (endpoint === 'skills-models') return { ok: true, value: { models: [], current: null } }
    if (endpoint === 'backup-progress') return { ok: true, value: { active: false } }
    return { ok: true, value: {} }
  }
}
