import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import https from 'node:https'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import pluginDefault, { apply, DEFAULT_FEATURE_SETTINGS, name } from '../../index.js'
import { createHostContext } from '../host-context-fixture.js'

// 插件 Config（0.1.7-alpha.1 起的宿主配置面）：schema 契约在下面直接断言。
const pluginConfig = pluginDefault.Config

// 与 index.js 相同口径读取实际安装版本：DSH 包由宿主全局安装，插件版本来自本仓库。
const requireCjs = createRequire(import.meta.url)

const pluginVersion = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url))).version

let installedDshVersion = 'unknown'

try { installedDshVersion = requireCjs('@deepseek-ai/dsh/package.json').version } catch (_) {}

try {
  if (installedDshVersion === 'unknown') {
    installedDshVersion = JSON.parse(readFileSync('/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json')).version
  }
} catch (_) {}

function tarOctal(value, length) {
  const digits = Math.max(1, length - 1)
  return value.toString(8).padStart(digits - 1, '0') + '\0'
}

function tarString(value, length) {
  const bytes = Buffer.alloc(length)
  Buffer.from(value).copy(bytes, 0, 0, length)
  return bytes
}

function tarArchive(entries) {
  const blocks = []
  for (const entry of entries) {
    const type = entry.type ?? '0'
    const data = type === '0' || type === '\0' ? Buffer.from(entry.data ?? '') : Buffer.alloc(0)
    const header = Buffer.alloc(512)
    tarString(entry.name, 100).copy(header, 0)
    tarString(tarOctal(type === '5' ? 0o755 : 0o644, 8), 8).copy(header, 100)
    tarString(tarOctal(0, 8), 8).copy(header, 108)
    tarString(tarOctal(0, 8), 8).copy(header, 116)
    tarString(tarOctal(data.length, 12), 12).copy(header, 124)
    tarString(tarOctal(0, 12), 12).copy(header, 136)
    Buffer.from('        ').copy(header, 148)
    header[156] = type.charCodeAt(0)
    tarString(entry.linkname ?? '', 100).copy(header, 157)
    tarString('ustar\0', 6).copy(header, 257)
    tarString('00', 2).copy(header, 263)
    let checksum = 0
    for (const byte of header) checksum += byte
    tarString(checksum.toString(8).padStart(6, '0') + '\0 ', 8).copy(header, 148)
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

function validBackupArchive(overrides = {}) {
  const entries = [
    { name: 'sessions/', type: '5' },
    { name: 'sessions/workspace/', type: '5' },
    { name: 'sessions/workspace/session-1.jsonl', data: '{"type":"restored"}\n' },
    { name: 'config/', type: '5' },
    { name: 'config/settings.yaml', data: 'theme: restored\n' },
    { name: 'profiles/', type: '5' },
    { name: 'profiles/web/', type: '5' },
    { name: 'profiles/web/package.json', data: '{"name":"web-profile","restored":true}\n' },
  ]
  return tarArchive(overrides.entries ?? entries)
}

// v2 归档（0.1.7-alpha.1 起）：额外携带 Profile 配置层 profiles/<name>/cordis.patch.yml。
function backupArchiveWithProfilePatch(overrides = {}) {
  const entries = [
    { name: 'sessions/', type: '5' },
    { name: 'sessions/workspace/', type: '5' },
    { name: 'sessions/workspace/session-1.jsonl', data: '{"type":"restored"}\n' },
    { name: 'config/', type: '5' },
    { name: 'config/settings.yaml', data: 'theme: restored\n' },
    { name: 'profiles/', type: '5' },
    { name: 'profiles/web/', type: '5' },
    { name: 'profiles/web/package.json', data: '{"name":"web-profile","restored":true}\n' },
    { name: 'profiles/web/cordis.patch.yml', data: '- id: restored\n  config:\n    flag: true\n' },
  ]
  return tarArchive(overrides.entries ?? entries)
}

// v3 归档（本版起）：在 v2 之上携带 `meta/backup.json`（备份时的 DSH/插件版本）。
// 它不是恢复目标，只供恢复预检展示「这份快照出自哪个版本」。
function backupArchiveWithMeta(version = '0.1.7-rc.1', overrides = {}) {
  return backupArchiveWithMetadata({ version: 1, dshVersion: version, pluginVersion: '1.9.8', createdAt: '2026-09-24T03:00:00.000Z' }, overrides)
}

// 任意元数据载荷的归档（跨平台提示用例要造「来源平台」）。
function backupArchiveWithMetadata(metadata, overrides = {}) {
  const entries = [
    { name: 'sessions/', type: '5' },
    { name: 'sessions/workspace/', type: '5' },
    { name: 'sessions/workspace/session-1.jsonl', data: '{"type":"restored"}\n' },
    { name: 'config/', type: '5' },
    { name: 'config/settings.yaml', data: 'theme: restored\n' },
    { name: 'profiles/', type: '5' },
    { name: 'profiles/web/', type: '5' },
    { name: 'profiles/web/package.json', data: '{"name":"web-profile","restored":true}\n' },
    { name: 'meta/', type: '5' },
    { name: 'meta/backup.json', data: `${JSON.stringify(metadata)}\n` },
  ]
  return tarArchive(overrides.entries ?? entries)
}

function localSubprocess() {
  return {
    resolveExecutable: async (command) => command,
    spawn(spec) {
      const child = spawn(spec.argv[0], spec.argv.slice(1), { cwd: spec.cwd, env: { ...process.env, ...spec.env } })
      let stdout = ''
      let stderr = ''
      child.stdout?.on('data', (chunk) => { stdout += chunk })
      child.stderr?.on('data', (chunk) => { stderr += chunk })
      return {
        collected: {
          stdout: { readFrom: () => ({ text: stdout, nextOffset: Buffer.byteLength(stdout), lossy: false }) },
          stderr: { readFrom: () => ({ text: stderr, nextOffset: Buffer.byteLength(stderr), lossy: false }) },
        },
        done: new Promise((resolve, reject) => {
          child.on('error', reject)
          child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))
        }),
      }
    },
  }
}

function createHost(overrides = {}) {
  const handlers = []
  const emitted = []
  const scheduled = []
  const disposers = []
  const registeredCommands = []
  const eventHandlers = new Map()
  const logs = { info: [], warn: [], error: [] }
  let updateFeatureSettings = async () => {}
  const services = new Map(Object.entries(overrides.services || {}))
  // 授权存储按 profile 目录隔离；测试宿主缺省落到独立临时目录，绝不读写真实 profile。
  if (!services.has('profileContext')) {
    const dir = overrides.env?.DSH_HOME ?? join(tmpdir(), `dsh-service-test-profile-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    services.set('profileContext', { dir })
  }
  const injectors = []
  if (!Object.hasOwn(overrides.services ?? {}, 'webServer') && !services.has('connection')) {
    services.set('webServer', { register: () => () => {} })
  }
  class FixtureConnection {
    requestRejection() { return undefined }
    get rpc() {
      return { handle: (...args) => this.register(this.owner, ...args) }
    }
    register(owner, channel, handler, options) {
      handlers.push({ channel, handler, options })
      owner.effect(() => owner.get('webServer').register({ kind: 'prefix', path: channel, handler }))
    }
  }
  const fixtureConnection = new FixtureConnection()
  let settingsService
  // 插件 Config 实参：键为开关名，值为返回 { get() } 的引用对象（与真机 volatile 字段同形）；
  // setters 用于模拟宿主就地提交新值。
  let formsConfig
  const formsConfigSetters = {}
  const formsWatchers = new Set()
  // 设置服务替身只有新版 SettingsForms 一种形态（无 register/get，只留 describe/mutate 表单面）。
  if (overrides.featureSettings !== undefined) {
    let current = {
      healthDiagnostics: true,
      modelUsage: true,
      quotaLookup: true,
      backupMaintenance: true,
      taskNotifications: true,
      healthz: true,
      skillManager: true,
      subagentRoute: true,
      mainModelFallback: true,
      ...overrides.featureSettings,
    }
    // register 是哨兵：统一 Config 后任何旧协议调用都必须炸出来，而不是静默失效。
    // describe 返回宿主配置面分节；替身不承载分节数据，额度渠道读取走各自的服务替身。
    const formsService = {
      writable: true,
      register() { throw new Error('legacy settings.register must not be used; feature switches come from plugin Config') },
      describe() {
        return []
      },
      async mutate(namespace, ops) {
        const patch = {}
        for (const op of ops ?? []) if (op.op === 'set' && op.path.length === 1) patch[op.path[0]] = op.value
        const previous = current
        current = { ...current, ...patch }
        for (const watcher of formsWatchers) await watcher(current, previous)
        return { ok: true, value: { ns: namespace, revision: (updateFeatureSettings.revision = (updateFeatureSettings.revision ?? 0) + 1) } }
      },
    }
    settingsService = formsService
    // apply 的第二实参：与真机同形的 { get() } 引用，验证宿主按引用读值 + 事件热更新。
    formsConfig = {}
    for (const key of Object.keys(current)) {
      let value = current[key]
      Object.defineProperty(formsConfig, key, { enumerable: true, get: () => ({ get: () => value }) })
      formsConfigSetters[key] = (next) => { value = next }
    }
    // 开关热更新与真机同走 volatile 通道（pushVolatileConfig 定义见 createHost 尾部）。
    updateFeatureSettings = async (patch) => {
      updateFeatureSettings.revision = (updateFeatureSettings.revision ?? 0) + 1
      await pushVolatileConfig(patch)
    }
    if (overrides.settingsInitiallyAvailable !== false) services.set('settings', settingsService)
  }
  const previousEnv = {}
  // 运行环境探测默认强制 managed：真实探测分支由 detectRuntimeEnv 纯函数单测覆盖，
  // 升级/重启既有用例在裸机终端（双 TTY）里跑也不会误入「手动启动不退出」分支。
  for (const [key, value] of Object.entries({ DSH_SERVICE_RUNTIME_ENV: 'managed', ...(overrides.env || {}) })) {
    previousEnv[key] = process.env[key]
    process.env[key] = value
  }
  if (overrides.commands) {
    services.set('commands', {
      register(definition) {
        registeredCommands.push(definition)
        return () => {}
      },
    })
  }
  services.set('timer', {
    timeout(callback, delay) {
      const entry = { callback, delay }
      scheduled.push(entry)
      return () => {
        const index = scheduled.indexOf(entry)
        if (index !== -1) scheduled.splice(index, 1)
      }
    },
  })

  const logger = overrides.logger ?? {
    info(message) { logs.info.push(String(message)) },
    warn(message) { logs.warn.push(String(message)) },
    error(message) { logs.error.push(String(message)) },
  }
  const ctx = createHostContext({
    target: {
      logger,
      get(service) {
        return services.get(service)
      },
      effect(callback) {
        const dispose = callback()
        if (typeof dispose === 'function') disposers.push(dispose)
        return typeof dispose === 'function' ? dispose : () => {}
      },
      emit(event, ...args) {
        emitted.push({ event, args })
        for (const listener of eventHandlers.get(event) || []) listener(...args)
      },
      on(event, handler) {
        if (!eventHandlers.has(event)) eventHandlers.set(event, [])
        eventHandlers.get(event).push(handler)
        return () => {
          const list = eventHandlers.get(event)
          if (list === undefined) return
          const index = list.indexOf(handler)
          if (index >= 0) list.splice(index, 1)
        }
      },
    },
    inject: Array.isArray(pluginDefault.inject) ? pluginDefault.inject : [],
    injectors,
    disposers,
    // 夹具默认提供 connection 替身，但只有插件 inject 声明后才允许直接读 ctx.connection。
    hasService(name) {
      return name === 'connection' || services.has(name)
    },
    readService(name, receiver) {
      if (name === 'connection') {
        fixtureConnection.owner = receiver
        return services.get(name) ?? fixtureConnection
      }
      return services.get(name)
    },
  })

  // 宿主把插件 Config 作为 apply 的第二实参传入（cordis 4 的 runtime.callback(ctx, config)）。
  const activate = overrides.activate ?? apply
  activate(ctx, formsConfig)
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  if (!services.has('connection')) {
    assert.equal(handlers.length, 1)
  }
  const provideService = (name, value) => {
    services.set(name, value)
    for (const injector of [...injectors].reverse()) injector.run()
  }
  const withdrawService = (name) => {
    services.delete(name)
    for (const injector of [...injectors].reverse()) {
      if (injector.names.includes(name)) injector.stop()
    }
  }
  const provideSettings = () => {
    if (settingsService === undefined) throw new Error('featureSettings fixture is required')
    provideService('settings', settingsService)
  }
  // 事件派发替身：emit 事件逐个调用监听器；waterfall 事件提供 next 链（最外层 listener 先执行）。
  const fire = async (event, payload, baseNext) => {
    const listeners = eventHandlers.get(event) || []
    if (baseNext === undefined) {
      for (const listener of [...listeners]) await listener(payload)
      return undefined
    }
    let next = baseNext
    for (let index = listeners.length - 1; index >= 0; index -= 1) {
      const listener = listeners[index]
      const preceding = next
      next = () => listener(payload, preceding)
    }
    return next()
  }
  const activeHandler = handlers[0] ?? { handler: async () => ({ ok: true }) }
  const publicHandler = async (...args) => {
    const result = await activeHandler.handler(...args)
    if (result?.ok === false && typeof result.error === 'object') {
      const detail = typeof result.error.details?.detail === 'string' ? result.error.details.detail : result.detail
      return { ...result, error: result.error.message, ...(detail !== undefined ? { detail } : {}) }
    }
    return result
  }
  // 热更新替身：就地改 Config 引用值再发 loader/volatile-update，
  // 与真机 Entry._commitVolatile 的事件形态一致（监听器只关心「变了」，值从引用读）。
  const pushVolatileConfig = async (patch) => {
    for (const [key, value] of Object.entries(patch)) {
      if (formsConfigSetters[key] !== undefined) formsConfigSetters[key](value)
    }
    await fire('loader/volatile-update', [Object.keys(patch).map((key) => [key])])
  }
  return { handler: publicHandler, rawHandler: activeHandler.handler, rpcRegistration: activeHandler, logs, scheduled, emitted, registeredCommands, updateFeatureSettings: (...args) => updateFeatureSettings(...args), provideSettings, provideService, withdrawService, fire, emit: (event, ...args) => ctx.emit(event, ...args), dispose: () => disposers.splice(0).reverse().forEach((fn) => fn()), pushVolatileConfig }
}

function runGitActivityFixtureGit(args, cwd, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, env: { ...process.env, ...extraEnv } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve(stdout.trim())
      else reject(new Error(`git ${args.join(' ')} failed (${code}): ${stderr.trim()}`))
    })
  })
}

async function initGitActivityRepo(root) {
  const repo = join(root, 'repo')
  await mkdir(repo)
  await runGitActivityFixtureGit(['init'], repo)
  await runGitActivityFixtureGit(['config', 'user.name', 'Activity Test'], repo)
  await runGitActivityFixtureGit(['config', 'user.email', 'activity@example.invalid'], repo)
  return repo
}

async function commitGitActivityFixture(repo, message, iso) {
  await runGitActivityFixtureGit(
    ['commit', '--allow-empty', '-m', message],
    repo,
    { GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso },
  )
}

async function makeHome(t, prefix = 'dsh-service-upgrade-') {
  const dshHome = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  return dshHome
}

// ── v0.18 远端额度 ──────────────────────────────────────────────────────────────

const OPENCODE_FIXTURE = {
  usage: {
    rolling: { status: 'ok', percent: 0, resetsAt: '2026-08-23T11:16:13.823Z' },
    weekly: { status: 'ok', percent: 14, resetsAt: '2026-08-24T00:00:00.823Z' },
    monthly: { status: 'ok', percent: 7, resetsAt: '2026-09-21T06:16:35.823Z' },
  },
}

function quotaSettings(providers) {
  return { describe: () => [{ ns: 'llm-pi-ai', value: { providers } }] }
}

function quotaHostOverrides(dshHome, providers, credentialValue) {
  return {
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings(providers),
      ...(credentialValue === undefined ? {} : { credentials: { resolve: async () => (credentialValue === null ? undefined : { value: credentialValue }) } }),
    },
  }
}

// 额度上游 https.get 桩：记录请求并按指定状态码/JSON 载荷应答；测试结束自动还原。
function stubQuotaUpstream(t, { status = 200, payload = OPENCODE_FIXTURE } = {}) {
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push({ url: String(url), auth: options.headers?.Authorization })
    const response = new EventEmitter()
    response.statusCode = status
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify(payload))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  return requests
}

async function settleQuotaHostWork(count = 8) {
  for (let index = 0; index < count; index += 1) await new Promise((resolve) => setImmediate(resolve))
}

const QUOTA_PROVIDERS = {
  'opencode-go': { baseURL: 'https://opencode.ai/zen/go/v1/', apiKeyEnv: 'OPENCODE_GO_API_KEY' },
  'zai-coding-cn': { baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' },
  // 名字不归任何 Adapter 且没写 baseURL → 永远灰行（既无宿主可推断的端点，也无路由 id 可认领）。
  'relay-unknown': { apiKeyEnv: 'OPENROUTER_API_KEY' },
}

async function waitFor(predicate, label = 'condition') {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > 2000) throw new Error(`timeout waiting for ${label}`)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

// 额度查询必须先获得宿主授权。夹具调用的是真实 quota-grant RPC，预览 scope 原样提交，
// 不绕过授权检查；缺少凭据时返回 false，由测试断言 missing/unconfigured。
async function grantQuota(host, provider) {
  const snapshot = await host.handler('quota', { providers: [] })
  const row = snapshot?.value?.providers?.find(item => item.provider === provider)
  const grant = row?.grant
  if (grant === undefined) return false
  if (grant.state === 'granted') return true
  if (grant.state === 'missing') return false
  const scope = { purpose: 'quota', provider, ref: grant.ref, kind: grant.kind, target: grant.target, ...(typeof grant.generation === 'number' ? { generation: grant.generation } : {}) }
  const result = await host.handler('quota-grant', { provider, scope })
  assert.equal(result.ok, true, `quota-grant ${provider}: ${JSON.stringify(result)}`)
  return true
}

async function unsetQuotaCredential(host, provider, name) {
  const preview = await host.handler('quota-credential-unset', { provider, name, preview: true })
  assert.equal(preview.ok, true, JSON.stringify(preview))
  assert.equal(preview.value.requiresConfirm, true)
  return host.handler('quota-credential-unset', { provider, name, planId: preview.value.planId, confirm: true })
}

export {
  pluginConfig,
  requireCjs,
  pluginVersion,
  installedDshVersion,
  tarOctal,
  tarString,
  tarArchive,
  validBackupArchive,
  backupArchiveWithProfilePatch,
  backupArchiveWithMeta,
  backupArchiveWithMetadata,
  localSubprocess,
  createHost,
  runGitActivityFixtureGit,
  initGitActivityRepo,
  commitGitActivityFixture,
  makeHome,
  OPENCODE_FIXTURE,
  quotaSettings,
  quotaHostOverrides,
  stubQuotaUpstream,
  settleQuotaHostWork,
  QUOTA_PROVIDERS,
  waitFor,
  grantQuota,
  unsetQuotaCredential,
}
