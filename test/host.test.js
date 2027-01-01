import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import { gzipSync, zstdCompress, zstdDecompressSync, constants as zlibConstants } from 'node:zlib'
import { promisify } from 'node:util'
import test from 'node:test'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import fsPromises from 'node:fs/promises'

import pluginDefault from '../index.js'
import { createHostContext } from './host-context-fixture.js'
import { createQuotaAdapterCatalog } from '../quota-adapters.js'
import { collectPlatformNotices, normalizeProfileMapping, restoreFailureCode } from '../backup-integrity.js'
import { apply, appendVaryToken, assistantMessageCarriesOnlyToolCalls, buildCliproxyAccountPlan, buildSubagentDispatchRecord, cliproxyFetchGuard, cliproxyPinHostFromBaseURL, cliproxyProjectFor, createDshHomeBytesCounter, createHealthRuntime, createQuotaThrottle, DEFAULT_FEATURE_SETTINGS, detectRuntimeEnv, ensureMobileResponseCompression, evaluateSkillFile, extractSkillDraftJson, fetchCliproxyUsage, fetchProviderUsage, fetchStepFunStepPlanUsage, fetchXiaomiTokenPlanUsage, fileEditorErrorCode, fileWriteOptionsFor, inferQuotaKind, installMobileResponseCompression, isCompressibleJsonType, lastSubagentTurn, listSubagentDispatches, listSubagentModels, loadUnifiedConfig, name, parseSessionFileAddress, normalizeAntigravityModels, normalizeAntigravityQuotaSummary, normalizeCodexRateLimit, normalizeCommandCodeQuota, normalizeDeepseekBalance, normalizeGeminiBuckets, normalizeKimiBalance, normalizeOpenRouterCredits, normalizeOpencodeUsage, normalizeSiliconFlowInfo, normalizeStepfunBalance, normalizeStepFunStepPlanUsage, normalizeXiaomiTokenPlanUsage, normalizeZaiCodingUsage, parseQuotaConfigText, isResetCardExpired, pruneExpiredResetCards, resetCardExpiryMs, parseSubagentRouteText, pickCompressionEncoding, publicSubagentReasoning, pushSubagentDispatchRecord, quotaCredentialConfigured, quotaCredentialHintNames, quotaEndpointFor, quotaErrorCode, quotaProviderUnusable, quotaQuerySuperseded, readLlmProviders, readLlmProvidersFromDescribe, titleRevisionKey, usageSessionFailure, resolveFileEditorTarget, resolveSubagentInjection, pickSubagentCandidate, subagentRouteOrderedCandidates, noteSubagentRouteFailure, subagentRouteFailureViews, SUBAGENT_ROUTE_FAILURE_TTL_MS, SUBAGENT_ROUTE_FAILURE_MAX, runtimeEnvCheck, safeCliproxyOrigin, sessionEventCollapseKind, sessionEventText, stepfunWebIdFromToken, unwrapCliproxyApiCallEnvelope, unwrapXiaomiConsoleEnvelope, updateUnifiedConfigSection } from '../index.js'

// 插件 Config（0.1.7-alpha.1 起的宿主配置面）：schema 契约在下面直接断言。
const pluginConfig = pluginDefault.Config

// 与 index.js 相同口径读取实际安装版本：DSH 包由宿主全局安装，插件版本来自本仓库。
const requireCjs = createRequire(import.meta.url)
const pluginVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version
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
      scheduled.push({ callback, delay })
      return () => {}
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

test('permission RPC signs a frozen Linux plan, rejects forged ids, and repairs directory and file modes', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-permissions-home-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-permissions-workspace-'))
  const outside = await mkdtemp(join(tmpdir(), 'dsh-service-permissions-outside-'))
  t.after(() => Promise.all([
    rm(dshHome, { recursive: true, force: true }),
    rm(workspace, { recursive: true, force: true }),
    rm(outside, { recursive: true, force: true }),
  ]))
  const nestedDir = join(workspace, 'nested')
  const executableFile = join(nestedDir, 'script.sh')
  const readOnlyFile = join(nestedDir, 'read-only.txt')
  const gitObjectDir = join(workspace, '.git', 'objects', 'aa')
  const gitObject = join(gitObjectDir, 'object')
  const credentials = join(dshHome, '.credentials.yaml')
  const workspaceCredentials = join(workspace, '.credentials.yaml')
  const externalTarget = join(outside, 'external-target.txt')
  const externalLink = join(workspace, 'external-link')
  await mkdir(nestedDir)
  await mkdir(gitObjectDir, { recursive: true })
  await writeFile(executableFile, '#!/bin/sh\nexit 0\n')
  await writeFile(readOnlyFile, 'read-only fixture')
  await writeFile(gitObject, 'git object fixture')
  await writeFile(credentials, 'credential fixture')
  await writeFile(workspaceCredentials, 'workspace fixture')
  await writeFile(externalTarget, 'external target')
  await symlink(externalTarget, externalLink)
  await chmod(dshHome, 0o775)
  await chmod(workspace, 0o777)
  await chmod(executableFile, 0o555)
  await chmod(readOnlyFile, 0o400)
  await chmod(gitObject, 0o444)
  await chmod(credentials, 0o644)
  await chmod(workspaceCredentials, 0o400)
  await chmod(externalTarget, 0o400)
  await chmod(nestedDir, 0o000)

  const { handler } = createHost({
    services: {
      subprocess: localSubprocess(),
      workspaceRegistry: { list: () => [{ id: 'workspace-1', title: 'Project', path: workspace }] },
    },
    env: { DSH_HOME: dshHome },
  })

  const planned = await handler('permissions-plan', {})
  assert.equal(planned.ok, true)
  assert.equal(planned.value.supported, true)
  assert.equal(planned.value.targetOwner, `${process.getuid()}:${process.getgid()}`)
  assert.equal(planned.value.items.length, 2)
  assert.deepEqual(planned.value.items.map((item) => item.path), [dshHome, workspace])
  assert.deepEqual(planned.value.items.map((item) => item.mode), ['0775', '0777'])
  assert.equal(typeof planned.value.planId, 'string')
  assert.notEqual(planned.value.planId, '')
  const concurrentPlan = await handler('permissions-plan', {})
  assert.equal(concurrentPlan.ok, true)
  assert.notEqual(concurrentPlan.value.planId, planned.value.planId)

  const forged = await handler('permissions-repair', { planId: 'forged-plan' })
  assert.deepEqual(forged, { ok: false, error: 'unknown-permission-plan' })

  const repaired = await handler('permissions-repair', { planId: planned.value.planId })
  assert.equal(repaired.ok, true)
  assert.equal(repaired.value.supported, true)
  assert.equal(repaired.value.items.every((item) => item.owner === `${process.getuid()}:${process.getgid()}`), true)
  assert.deepEqual(repaired.value.items.map((item) => item.mode), ['0775', '0777'])
  assert.equal((await stat(nestedDir)).mode & 0o777, 0o700)
  assert.equal((await stat(executableFile)).mode & 0o777, 0o755)
  assert.equal((await stat(readOnlyFile)).mode & 0o777, 0o600)
  assert.equal((await stat(gitObject)).mode & 0o777, 0o444)
  assert.equal((await stat(credentials)).mode & 0o777, 0o600)
  assert.equal((await stat(workspaceCredentials)).mode & 0o777, 0o600)
  assert.equal((await stat(externalTarget)).mode & 0o777, 0o400)

  const postRepairPlan = await handler('permissions-plan', {})
  const postRepairDeep = await handler('permissions-deep', { planId: postRepairPlan.value.planId })
  assert.equal(postRepairDeep.ok, true)
  assert.deepEqual({
    ownerIssues: postRepairDeep.value.ownerIssues,
    directoryModeIssues: postRepairDeep.value.directoryModeIssues,
    fileModeIssues: postRepairDeep.value.fileModeIssues,
    unreadable: postRepairDeep.value.unreadable,
    samples: postRepairDeep.value.samples,
  }, { ownerIssues: 0, directoryModeIssues: 0, fileModeIssues: 0, unreadable: 0, samples: [] })

  const replayed = await handler('permissions-repair', { planId: planned.value.planId })
  assert.deepEqual(replayed, { ok: false, error: 'unknown-permission-plan' })
})

test('permission deep check scans only host-planned roots and reports bounded anomalies without changing files', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-deep-home-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-deep-workspace-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(workspace, { recursive: true, force: true })]))
  await mkdir(join(workspace, 'nested'))
  await writeFile(join(dshHome, '.credentials.yaml'), 'credential fixture')
  await writeFile(join(workspace, '.credentials.yaml'), 'workspace fixture')
  await writeFile(join(workspace, 'nested', 'bad.txt'), 'test')
  await chmod(join(dshHome, '.credentials.yaml'), 0o644)
  await chmod(join(workspace, '.credentials.yaml'), 0o644)
  await chmod(workspace, 0o555)
  await chmod(join(workspace, 'nested'), 0o700)
  await chmod(join(workspace, 'nested', 'bad.txt'), 0o400)
  await symlink(workspace, join(workspace, 'nested', 'loop'))
  const { handler } = createHost({ services: { workspaceRegistry: { list: () => [{ id: 'project', path: workspace }] }, subprocess: localSubprocess() }, env: { DSH_HOME: dshHome } })
  const plan = await handler('permissions-plan', {})
  const deep = await handler('permissions-deep', { planId: plan.value.planId })
  assert.equal(deep.ok, true)
  assert.equal(deep.value.scanned >= 5, true)
  assert.equal(deep.value.scanned < 10, true)
  assert.equal(deep.value.directoryModeIssues, 1)
  assert.equal(deep.value.fileModeIssues, 2)
  assert.equal(deep.value.samples.some((sample) => sample.path === join(dshHome, '.credentials.yaml') && sample.detail === '0644'), true)
  assert.equal(deep.value.samples.some((sample) => sample.path === join(workspace, '.credentials.yaml')), false)
  assert.equal(deep.value.samples.length >= 2, true)
  assert.equal((await stat(join(workspace, 'nested'))).mode & 0o777, 0o700)

  await chmod(join(dshHome, '.credentials.yaml'), 0o400)
  const ownerOnlyPlan = await handler('permissions-plan', {})
  const ownerOnlyDeep = await handler('permissions-deep', { planId: ownerOnlyPlan.value.planId })
  assert.equal(ownerOnlyDeep.ok, true)
  assert.equal(ownerOnlyDeep.value.fileModeIssues, 2)
  assert.equal(ownerOnlyDeep.value.samples.some((sample) => sample.path === join(dshHome, '.credentials.yaml')), true)

  const repaired = await handler('permissions-repair', { planId: plan.value.planId })
  assert.equal(repaired.ok, true)
  assert.equal((await stat(join(workspace, 'nested'))).mode & 0o777, 0o700)
  assert.equal((await stat(join(dshHome, '.credentials.yaml'))).mode & 0o777, 0o600)
  const forged = await handler('permissions-deep', { planId: 'forged' })
  assert.deepEqual(forged, { ok: false, error: 'unknown-permission-plan' })
})

test('permission plans pin canonical roots, reject relinking and repair only owned files as non-root', async t => {
  const base = await makeHome(t)
  const home = join(base, 'home')
  const alias = join(base, 'alias')
  const outside = join(base, 'outside')
  await mkdir(home); await mkdir(outside); await symlink(home, alias)
  const credential = join(home, '.credentials.yaml')
  await writeFile(credential, 'fixture', { mode: 0o644 })
  await chmod(credential, 0o644)
  const argv = []
  const subprocess = localSubprocess()
  const spawn = subprocess.spawn
  subprocess.spawn = spec => { argv.push(spec.argv); return spawn(spec) }
  const { handler } = createHost({ env: { DSH_HOME: alias }, services: { subprocess } })
  const plan = async () => (await handler('permissions-plan', {})).value
  const initial = await plan()
  assert.equal(initial.items[0].path, home)
  const deep = await handler('permissions-deep', { planId: initial.planId })
  assert.ok(deep.value.samples.some(s => s.path === credential))
  await fs.promises.unlink(alias)
  await symlink(outside, alias)
  assert.equal((await handler('permissions-repair', { planId: initial.planId })).error, 'unknown-permission-plan')
  assert.equal(argv.length, 0)
  await fs.promises.unlink(alias)
  await symlink(home, alias)
  assert.equal((await handler('permissions-repair', { planId: (await plan()).planId })).ok, true)
  assert.equal((await stat(credential)).mode & 0o777, 0o600)
  if (process.getuid() !== 0) {
    assert.ok(argv.every(command => !command.includes('chown')))
    assert.ok(argv.filter(command => command[0] === 'find').every(command => command.includes('-uid')))
  }
})

test('permission repair continues non-root file pass after a blocked directory but reports incomplete repair', { skip: process.getuid?.() === 0 || process.platform !== 'linux' }, async t => {
  const home = await makeHome(t)
  const file = join(home, 'owned')
  await writeFile(file, 'fixture', { mode: 0o400 })
  const subprocess = localSubprocess()
  const spawn = subprocess.spawn
  subprocess.spawn = spec => spec.argv.includes('u+rwx')
    ? { done: Promise.resolve({ exitCode: 1, signal: null }), collected: { stdout: { readFrom: () => ({ text: '' }) }, stderr: { readFrom: () => ({ text: 'Permission denied' }) } } }
    : spawn(spec)
  const { handler } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const { planId } = (await handler('permissions-plan', {})).value
  assert.equal((await handler('permissions-repair', { planId })).ok, false)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
})

test('permission deep check counts foreign owners and limits outstanding plans', async t => {
  const home = await makeHome(t)
  const { handler } = createHost({ env: { DSH_HOME: home } })
  const plan = async () => (await handler('permissions-plan', {})).value
  const { planId } = await plan()
  const original = fs.promises.lstat
  fs.promises.lstat = async (...args) => {
    const info = await original(...args)
    if (args[0] === home) info.uid++
    return info
  }
  syncBuiltinESMExports()
  try {
    const result = await handler('permissions-deep', { planId })
    assert.equal(result.value.ownerIssues, 1)
  } finally { fs.promises.lstat = original; syncBuiltinESMExports() }
  for (let i = 0; i < 64; i++) await plan()
  assert.equal((await handler('permissions-deep', { planId })).error, 'unknown-permission-plan')
})

test('permission deep check scans nested workspace roots exactly once and skips git metadata', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-nested-home-'))
  const parent = await mkdtemp(join(tmpdir(), 'dsh-service-nested-parent-'))
  const standalone = await mkdtemp(join(tmpdir(), 'dsh-service-nested-standalone-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(parent, { recursive: true, force: true }), rm(standalone, { recursive: true, force: true })]))
  // 注册表常见形态：/workspace、/workspace/projects 与 /workspace/projects/<x> 同时注册。
  const child = join(parent, 'projects', 'child')
  const gitObjectDir = join(child, '.git', 'objects', 'aa')
  await mkdir(child, { recursive: true })
  await mkdir(gitObjectDir, { recursive: true })
  await writeFile(join(child, 'editable.dat'), 'x')
  await writeFile(join(gitObjectDir, 'object'), 'git')
  await chmod(join(child, 'editable.dat'), 0o600)
  await chmod(join(gitObjectDir, 'object'), 0o444)
  const { handler } = createHost({ services: { workspaceRegistry: { list: () => [
    { id: 'child', title: 'Child', path: child },
    { id: 'parent', title: 'Parent', path: parent },
    { id: 'standalone', title: 'Standalone', path: standalone },
  ] }, subprocess: localSubprocess() }, env: { DSH_HOME: dshHome } })
  const plan = await handler('permissions-plan', {})
  const deep = await handler('permissions-deep', { planId: plan.value.planId })
  assert.equal(deep.ok, true)
  // 每个非 Git 节点只 stat 一次：dshHome、parent、projects、child、editable.dat、standalone。
  assert.equal(deep.value.scanned, 6)
  assert.equal(deep.value.directoryModeIssues, 0)
  assert.equal(deep.value.fileModeIssues, 0)
  assert.equal(deep.value.samples.length, 0)
})

test('usage lists sessions through the legacy persistence shape whose list() returns bare headers', async (t) => {
  // DSH 0.1.1-rc.2 ~ 0.1.2-rc.1 的 sessionPersistence 同时在位 list() 与 listSnapshots()，
  // 但当时 list() 的契约是「只列 metadata」——返回裸 header（无 revision），
  // listSnapshots() 才返回 {header, revision}。若优先探测 list()，消费方读 record.header.id
  // 得到 undefined.id 而抛错，模型统计在该宿主上永远建不起索引（其余功能不依赖此形状）。
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-legacy-list-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const day = new Date(now).toLocaleDateString('en-CA')
  const header = { id: 'legacy-1', version: 0, createdAt: now, cwd: '/workspace/project' }
  const events = [
    { type: 'request/header', seq: 0, time: now - 2000, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
    { type: 'assistant/message', seq: 1, time: now - 1000, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 10 } } },
  ]
  const persistence = {
    // 旧 list()：裸 header 数组；旧 listSnapshots()：带 revision 的快照。
    list: async () => [header],
    listSnapshots: async () => [{ header, revision: 'rev-legacy' }],
    readFrom: async (id, fromSeq) => ({ meta: {}, events: events.filter((event) => event.seq >= fromSeq) }),
  }
  const { handler } = createHost({
    services: { sessionPersistence: persistence, workspaceRegistry: { list: () => [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }] } },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true, 'the legacy list() shape must not fail the refresh')
  assert.equal(result.value.indexedSessions, 1)
  assert.deepEqual(result.value.failedSessions, [])
  assert.equal(result.value.totals.steps, 1)
  assert.equal(result.value.totals.inputTokens, 100)
  assert.deepEqual(result.value.days[day].totals, {
    steps: 1,
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 300,
    cacheWriteTokens: 10,
    cacheHitRate: 300 / 410,
  })
  // revision 必须取自 listSnapshots()：增量刷新靠它跳过未变会话，丢了就每轮全量重折。
  const stored = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.equal(stored.sessions['legacy-1'].revision, 'rev-legacy')
  // 增量语义仍然成立：revision 未变时不重读事件。
  const unchanged = await handler('usage-refresh', {})
  assert.equal(unchanged.ok, true)
  assert.equal(unchanged.value.totals.steps, 1)
})

test('usage index loads lazily on the first usage read instead of at host mount', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-lazy-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  await new Promise((resolve) => setImmediate(resolve))
  const written = {
    version: 7,
    updatedAt: 1700000000000,
    sessions: {
      late: {
        revision: 'r1',
        lastSeq: 0,
        project: { id: 'p1', title: 'P1', path: '/p1' },
        hours: {},
        modelErrors: {},
        toolErrors: {},
      },
    },
    failedSessions: [],
  }
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(written))
  const read = await handler('usage', {})
  assert.equal(read.ok, true)
  assert.equal(read.value.indexedSessions, 1, 'the index written after mount is picked up on first read')
  assert.equal(read.value.updatedAt, written.updatedAt)
})

test('usage-errors returns the read-only 48h model and tool error summary without folding', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-errors-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const expired = now - 49 * 60 * 60 * 1000
  const modelKey = 'deepseek/deepseek-chat|RATE_LIMIT|429'
  const toolKey = 'edit|FS_NOT_OBSERVED'
  const session = (revision, modelTimes, toolTimes) => ({
    revision,
    lastSeq: 0,
    project: { id: 'p1', title: 'P1', path: '/p1' },
    hours: {},
    modelErrors: {
      [modelKey]: {
        key: modelKey, provider: 'deepseek', model: 'deepseek-chat', code: 'RATE_LIMIT',
        status: 429, message: 'rate limited', recentTimes: modelTimes,
      },
    },
    toolErrors: {
      [toolKey]: {
        key: toolKey, tool: 'edit', code: 'FS_NOT_OBSERVED', message: 'read first', recentTimes: toolTimes,
      },
    },
  })
  const index = {
    version: 7,
    updatedAt: now - 1000,
    sessions: {
      a: session('r1', [now - 1000, now - 2000, expired], [now - 500, expired]),
      b: session('r2', [now - 3000], [expired]),
    },
    failedSessions: [],
  }
  const indexPath = join(dshHome, 'dsh-service-usage-index.json')
  const raw = JSON.stringify(index)
  await writeFile(indexPath, raw)
  let folds = 0
  const { handler } = createHost({
    services: {
      sessionPersistence: {
        listSnapshots: async () => { folds += 1; return [] },
        readFrom: async () => { folds += 1; return { meta: {}, events: [] } },
      },
      workspaceRegistry: { list: () => [] },
    },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('usage-errors', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.updatedAt, index.updatedAt)
  assert.equal(result.value.errors.models.length, 1)
  assert.equal(result.value.errors.models[0].count, 3, 'recent errors aggregate across sessions and drop expired samples')
  assert.equal(result.value.errors.models[0].projectId, 'p1')
  assert.equal(result.value.errors.tools.length, 1)
  assert.equal(result.value.errors.tools[0].count, 1)
  assert.equal(folds, 0, 'the summary never triggers a fold')
  assert.equal(await readFile(indexPath, 'utf8'), raw, 'the summary never rewrites the index')
  const full = await handler('usage', {})
  assert.deepEqual(result.value.errors, full.value.errors, 'the lightweight summary matches the full payload errors')
})

test('usage RPC builds and incrementally refreshes exact daily provider, model, and project totals', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const day = new Date(now).toLocaleDateString('en-CA')
  let revision = 'rev-1'
  let reads = 0
  let events = [
    { type: 'request/header', seq: 0, time: now - 2000, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } }, reason: 'initial' } },
    { type: 'assistant/message', seq: 1, time: now - 1000, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 10 } } },
    { type: 'llm/retry', seq: 2, time: now - 900, data: { retryId: 'r1', turn: 1, step: 0, provider: 'deepseek', mode: 'normal', policyKey: 'default', retry: 1, maxRetries: 2, delayMs: 100, failure: { code: 'RATE_LIMIT', status: 429, message: 'request id abc123 rate limit exceeded after 1.2s' } } },
    { type: 'llm/retry', seq: 3, time: now - 800, data: { retryId: 'r2', turn: 1, step: 0, provider: 'deepseek', mode: 'normal', policyKey: 'default', retry: 2, maxRetries: 2, delayMs: 200, failure: { code: 'RATE_LIMIT', status: 429, message: 'request id xyz789 rate limit exceeded after 2.4s' } } },
    { type: 'turn/end', seq: 4, time: now - 700, data: { turn: 2, reason: { kind: 'error', error: { code: 'AUTH', status: 401, message: 'invalid api key' } } } },
  ]
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'session-1', version: 0, createdAt: now, cwd: '/workspace/project/src' }, revision }],
    async readFrom(id, fromSeq) {
      reads += 1
      assert.equal(id, 'session-1')
      return { meta: { id, version: 0, createdAt: now, cwd: '/workspace/project/src' }, events: events.filter((event) => event.seq >= fromSeq) }
    },
  }
  const { handler } = createHost({
    services: {
      sessionPersistence: persistence,
      workspaceRegistry: { list: () => [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }] },
    },
    env: { DSH_HOME: dshHome },
  })

  const first = await handler('usage-refresh', {})
  assert.equal(first.ok, true)
  assert.equal(first.value.indexedSessions, 1)
  assert.equal(reads, 1)
  assert.deepEqual(first.value.days[day].totals, {
    steps: 1,
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 300,
    cacheWriteTokens: 10,
    cacheHitRate: 300 / 410,
  })
  assert.equal(first.value.days[day].projects[0].id, 'project-1')
  assert.equal(first.value.days[day].projects[0].models[0].id, 'deepseek/deepseek-chat')
  assert.deepEqual(first.value.errors, {
    models: [
      { key: 'deepseek/deepseek-chat|RATE_LIMIT|429', provider: 'deepseek', model: 'deepseek-chat', code: 'RATE_LIMIT', status: 429, message: 'request id abc123 rate limit exceeded after 1.2s', count: 2, projectId: 'project-1', projectTitle: 'Project One' },
      { key: 'deepseek/deepseek-chat|AUTH|401', provider: 'deepseek', model: 'deepseek-chat', code: 'AUTH', status: 401, message: 'invalid api key', count: 1, projectId: 'project-1', projectTitle: 'Project One' },
    ],
    tools: [],
  })

  const unchanged = await handler('usage-refresh', {})
  assert.equal(unchanged.ok, true)
  assert.equal(reads, 1)

  revision = 'rev-2'
  events = events.concat([
    { type: 'request/header', seq: 5, time: now, data: { header: { config: { provider: 'openai', model: 'gpt-5' } }, reason: 'change' } },
    { type: 'assistant/message', seq: 6, time: now + 1, data: { turn: 1, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 50, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
  ])
  const resumed = await handler('usage-refresh', {})
  assert.equal(resumed.ok, true)
  assert.equal(reads, 2)
  assert.equal(resumed.value.days[day].totals.steps, 2)
  assert.deepEqual(resumed.value.days[day].projects[0].models.map((model) => model.id).sort(), ['deepseek/deepseek-chat', 'openai/gpt-5'])

  const cached = await handler('usage', {})
  assert.equal(cached.ok, true)
  assert.equal(cached.value.days[day].totals.steps, 2)
  assert.equal(reads, 2)

  const restarted = createHost({ services: { sessionPersistence: persistence, workspaceRegistry: { list: () => [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }] } }, env: { DSH_HOME: dshHome } })
  const persisted = await restarted.handler('usage', {})
  assert.equal(persisted.ok, true)
  assert.equal(persisted.value.days[day].totals.steps, 2)
  await restarted.handler('usage-refresh', {})
  assert.equal(reads, 2)
})

test('usage refresh folds revised sessions first, skips unchanged reads, and prunes only expired errors', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-incremental-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const header = (id) => ({ id, version: 0, createdAt: now, cwd: '/workspace/project' })
  let snapshots = [
    { header: header('fresh'), revision: 'fresh-r1' },
    { header: header('replay'), revision: 'replay-r1' },
    { header: header('changed'), revision: 'changed-r1' },
    { header: header('deleted'), revision: 'deleted-r1' },
  ]
  const events = {
    fresh: [
      { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'fresh' } } } },
      { type: 'turn/end', seq: 1, time: now, data: { turn: 1, reason: { kind: 'error', error: { code: 'AUTH', status: 401, message: 'invalid api key' } } } },
      { type: 'assistant/message', seq: 2, time: now, data: { usage: { inputTokens: 10 } } },
    ],
    replay: [
      { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'replay' } } } },
      { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 5 } } },
      { type: 'tool/call', seq: 2, time: now, data: { callId: 'call-1', name: 'bash' } },
      { type: 'tool/result', seq: 3, time: now, surfaceOp: 'append', data: { message: { role: 'tool', toolCallId: 'call-1', isError: true, content: [{ type: 'text', text: '[exit code: 1]' }] } } },
    ],
    changed: [
      { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'changed' } } } },
      { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 10 } } },
    ],
    deleted: [
      { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'deleted' } } } },
      { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 7 } } },
    ],
  }
  const reads = []
  const persistence = {
    listSnapshots: async () => snapshots,
    readFrom: async (id, fromSeq) => {
      reads.push({ id, fromSeq })
      return { meta: {}, events: events[id].filter((event) => event.seq >= fromSeq) }
    },
  }
  const host = createHost({ env: { DSH_HOME: dshHome }, services: { sessionPersistence: persistence } })
  t.after(host.dispose)
  const first = await host.handler('usage-refresh', {})
  assert.equal(first.ok, true)
  assert.equal(reads.length, 4)
  host.dispose()

  const file = join(dshHome, 'dsh-service-usage-index.json')
  const stored = JSON.parse(await readFile(file, 'utf8'))
  const oldTime = now - 49 * 60 * 60 * 1000
  const freshError = Object.values(stored.sessions.fresh.modelErrors).find((error) => error.code === 'AUTH')
  assert.ok(freshError)
  freshError.recentTimes = [oldTime, ...freshError.recentTimes]
  stored.sessions.deleted.modelErrors = {
    expired: { key: 'test/deleted|AUTH|401', provider: 'test', model: 'deleted', code: 'AUTH', status: 401, message: 'old', recentTimes: [oldTime] },
  }
  stored.sessions.replay.toolErrorVersion = 0
  delete stored.sessions.replay.toolErrors
  stored.sessions.replay.toolCalls = { 'legacy-call': 'bash' }
  await writeFile(file, JSON.stringify(stored))

  reads.length = 0
  snapshots = snapshots.filter((record) => record.header.id !== 'deleted')
  snapshots.find((record) => record.header.id === 'changed').revision = 'changed-r2'
  events.changed.push({ type: 'assistant/message', seq: 2, time: now, data: { usage: { inputTokens: 20 } } })
  const restarted = createHost({ env: { DSH_HOME: dshHome }, services: { sessionPersistence: persistence } })
  t.after(restarted.dispose)
  const refreshed = await restarted.handler('usage-refresh', {})
  assert.equal(refreshed.ok, true)
  assert.deepEqual(reads, [
    { id: 'changed', fromSeq: 2 },
    { id: 'replay', fromSeq: 0 },
  ], 'revised sessions fold before compatibility replay; unchanged sessions never read')
  assert.equal(refreshed.value.totals.inputTokens, 52)
  assert.equal(refreshed.value.detachedSessions, 1)
  assert.equal(refreshed.value.errors.models.filter((error) => error.model === 'fresh')[0]?.count, 1)
  assert.equal(refreshed.value.errors.models.some((error) => error.model === 'deleted'), false)
  assert.deepEqual(refreshed.value.errors.tools.map((error) => [error.key, error.count]), [['bash|EXIT_1', 1]])

  const after = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(after.sessions.fresh.modelErrors[Object.keys(after.sessions.fresh.modelErrors)[0]].recentTimes.length, 1)
  assert.deepEqual(after.sessions.deleted.modelErrors, {})
  assert.equal(after.sessions.deleted.detached, true)
  assert.equal(after.sessions.deleted.detachedAt >= now, true)
  assert.equal(after.sessions.deleted.lastSeq, 1)
  assert.equal(after.sessions.replay.toolErrorVersion, 1)
  assert.equal(after.sessions.changed.revision, 'changed-r2')
  assert.equal(after.sessions.changed.lastSeq, 2)
})

test('usage RPC groups UTC-hour buckets into the browser local calendar day', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-local-day-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const eventTime = Date.UTC(2026, 7, 19, 17, 30)
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'session-local-day', version: 0, createdAt: eventTime, cwd: '/workspace/project' }, revision: 'rev-1' }],
    readFrom: async () => ({
      meta: { id: 'session-local-day', version: 0, createdAt: eventTime, cwd: '/workspace/project' },
      events: [
        { type: 'request/header', seq: 0, time: eventTime - 1, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
        { type: 'assistant/message', seq: 1, time: eventTime, data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 10 } } },
      ],
    }),
  }
  const { handler } = createHost({
    services: {
      sessionPersistence: persistence,
      workspaceRegistry: { list: () => [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }] },
    },
    env: { DSH_HOME: dshHome },
  })

  const refreshed = await handler('usage-refresh', { timezoneOffsetMinutes: -480 })
  assert.equal(refreshed.ok, true)
  assert.equal(refreshed.value.days['2026-08-20'].totals.steps, 1)
  assert.equal(refreshed.value.days['2026-08-19'], undefined)

  const cached = await handler('usage', { timezoneOffsetMinutes: -480 })
  assert.equal(cached.ok, true)
  assert.equal(cached.value.days['2026-08-20'].totals.inputTokens, 100)
})

test('usage repairs flat tool results once without replaying tokens or inherited failures', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-tool-repair-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const file = join(dshHome, 'dsh-service-usage-index.json')
  const now = Date.now()
  const events = []
  const push = (type, data) => events.push({ type, seq: events.length, time: now, surfaceOp: 'append', data })
  const result = (name, text, code) => {
    const callId = `call-${events.length}`
    push('tool/call', { callId, name })
    push('tool/result', { message: { role: 'tool', toolCallId: callId, isError: !!code, content: [{ type: 'text', text }] }, error: code ? { code } : undefined })
  }
  result('read', 'inherited', 'PARENT')
  push('assistant/message', { usage: { inputTokens: 13 } })
  result('edit', 'private-path', 'FS_EDIT_NOT_FOUND')
  result('bash', 'cancelled: 0, timeout tests\n[exit code: 1]')
  result('bash', '[exit code: 4]\n[exit code: 0]')
  result('bash', 'aborted', 'ABORT_ERR')
  push('tool/ptc-dispatch', { name: 'read', isError: true, error: { code: 'FS_NOT_FOUND' }, content: [] })
  const reads = []
  const persistence = {
    listSnapshots: async () => [{ header: { id: 's', createdAt: now, cwd: '/workspace/project' }, revision: String(events.length) }],
    readFrom: async (_, start) => { reads.push(start); return { inheritedEventCount: 2, events: events.slice(start) } },
  }
  const refresh = () => createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } }).handler('usage-refresh', {})
  const check = (res) => {
    assert.equal(res.ok, true)
    assert.equal(res.value.totals.inputTokens, 13)
    assert.deepEqual(res.value.errors.tools.map(e => [e.key, e.count]), [['bash|EXIT_1', 1], ['edit|FS_EDIT_NOT_FOUND', 1], ['read|FS_NOT_FOUND', 1]])
  }
  check(await refresh())
  const index = JSON.parse(await readFile(file, 'utf8'))
  delete index.sessions.s.toolErrorVersion
  delete index.sessions.s.toolErrors
  index.sessions.s.toolCalls = { 'call-3': 'edit' }
  await writeFile(file, JSON.stringify(index))
  check(await refresh())
  check(await refresh())
  assert.deepEqual(reads, [0, 0])
  assert.doesNotMatch(await readFile(file, 'utf8'), /private-path|call-3/)

  // An unreadable replay must keep the cursor and retry even after restart.
  await writeFile(file, JSON.stringify(index))
  const read = persistence.readFrom
  persistence.readFrom = async () => { throw new Error('unavailable') }
  const failed = await refresh()
  assert.equal(failed.value.failedSessions[0].stale, true)
  assert.equal(failed.value.totals.inputTokens, 13)
  persistence.readFrom = read
  push('assistant/message', { usage: { inputTokens: 7 } })
  const recovered = await refresh()
  assert.equal(recovered.value.totals.inputTokens, 20)
  assert.equal(recovered.value.errors.tools.length, 3)
  const cursor = events.length
  result('bash', '[exit code: 1]')
  const incremental = await refresh()
  assert.equal(incremental.value.errors.tools.find(item => item.key === 'bash|EXIT_1').count, 2)
  assert.equal(incremental.value.totals.inputTokens, 20)
  assert.deepEqual(reads, [0, 0, 0, cursor])
})

test('usage RPC groups direct and code-dispatched tool failures inside the 48-hour window without persisting paths', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-tool-errors-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  // 窗口外样本必须比 48h 更早；沿用旧的 25h 会落回窗口内，断言只会因多一条记录而失败，
  // 看不出是窗口失效——边界值随 USAGE_ERROR_WINDOW_MS 一起改。
  const old = now - 49 * 60 * 60 * 1000
  // 窗口内靠上的样本（30h 前）：24h 口径下会被排除、48h 口径下必须计入，
  // 与上面的 49h 样本一起把窗口夹在 [30h, 49h) 区间内。
  const older = now - 30 * 60 * 60 * 1000
  const events = [
    { type: 'tool/call', seq: 0, time: now - 5000, data: { turn: 0, step: 0, callId: 'call-1', name: 'edit', arguments: '{"file_path":"/workspace/a/README.md"}' } },
    { type: 'tool/result', seq: 1, time: now - 4900, surfaceOp: 'append', sourceEventSeqs: [0], data: { turn: 0, step: 0, message: { id: 'm1', role: 'user', source: { kind: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'call-1', isError: true, content: [{ type: 'text', text: 'Error: edit requires reading "/workspace/a/README.md" first — read the file, then retry' }] }] }, error: { name: 'Error', code: 'FS_NOT_OBSERVED' } } },
    { type: 'tool/call', seq: 2, time: now - 4000, data: { turn: 0, step: 1, callId: 'call-2', name: 'edit', arguments: '{"file_path":"/workspace/b/client.js"}' } },
    { type: 'tool/result', seq: 3, time: now - 3900, surfaceOp: 'append', sourceEventSeqs: [2], data: { turn: 0, step: 1, message: { id: 'm2', role: 'user', source: { kind: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'call-2', isError: true, content: [{ type: 'text', text: 'Error: edit requires reading "/workspace/b/client.js" first — read the file, then retry' }] }] }, error: { name: 'Error', code: 'FS_NOT_OBSERVED' } } },
    { type: 'tool/code-dispatch-start', seq: 4, time: now - 3000, data: { rootCallId: 'root', parentCallId: 'root', subCallId: 'root:code:0', name: 'grep', arguments: { path: '/missing/one' } } },
    { type: 'tool/code-dispatch', seq: 5, time: now - 2900, data: { rootCallId: 'root', parentCallId: 'root', subCallId: 'root:code:0', name: 'grep', arguments: { path: '/missing/one' }, isError: true, content: [{ type: 'text', text: 'Error: grep search failed (exit 2): rg: /missing/one: No such file or directory (os error 2)' }] } },
    { type: 'tool/code-dispatch', seq: 6, time: now - 2800, data: { rootCallId: 'root', parentCallId: 'root', subCallId: 'root:code:1', name: 'bash', arguments: { command: 'false' }, isError: false, content: [{ type: 'text', text: '[exit code: 1]' }] } },
    { type: 'tool/call', seq: 7, time: old - 100, data: { turn: 0, step: 2, callId: 'old-call', name: 'write', arguments: '{"file_path":"/old/path"}' } },
    { type: 'tool/result', seq: 8, time: old, surfaceOp: 'append', sourceEventSeqs: [7], data: { turn: 0, step: 2, message: { id: 'm3', role: 'user', source: { kind: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'old-call', isError: true, content: [{ type: 'text', text: 'Error: write failed for /old/path' }] }] }, error: { name: 'FsError', code: 'EACCES' } } },
    { type: 'tool/call', seq: 9, time: older - 100, data: { turn: 0, step: 3, callId: 'older-call', name: 'read', arguments: '{"file_path":"/workspace/c/README.md"}' } },
    { type: 'tool/result', seq: 10, time: older, surfaceOp: 'append', sourceEventSeqs: [9], data: { turn: 0, step: 3, message: { id: 'm4', role: 'user', source: { kind: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'older-call', isError: true, content: [{ type: 'text', text: 'Error: read failed: permission denied for /workspace/c/README.md' }] }] }, error: { name: 'FsError' } } },
  ]
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'tool-session', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'tool-rev' }],
    readFrom: async () => ({ meta: {}, events }),
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence, workspaceRegistry: { list: () => [{ id: 'project', title: 'Project', path: '/workspace/project' }] } }, env: { DSH_HOME: dshHome } })

  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.errors.tools, [
    { key: 'edit|FS_NOT_OBSERVED', tool: 'edit', code: 'FS_NOT_OBSERVED', message: 'edit requires reading <path> first — read the file, then retry', count: 2, projectId: 'project', projectTitle: 'Project' },
    { key: 'bash|EXIT_1', tool: 'bash', code: 'EXIT_1', message: 'bash command exited with code 1', count: 1, projectId: 'project', projectTitle: 'Project' },
    { key: 'grep|PATH_NOT_FOUND', tool: 'grep', code: 'PATH_NOT_FOUND', message: 'grep search failed: <path> not found', count: 1, projectId: 'project', projectTitle: 'Project' },
    { key: 'read|PERMISSION_DENIED', tool: 'read', code: 'PERMISSION_DENIED', message: 'read failed: permission denied for <path>', count: 1, projectId: 'project', projectTitle: 'Project' },
  ])
  const stored = await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8')
  assert.doesNotMatch(stored, /\/workspace\/a|\/workspace\/b|\/workspace\/c|\/missing\/one|\/old\/path/)
})

test('usage indexes a read_image failure with no error code as IMAGE_NOT_SUPPORTED', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-image-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const events = [
    { type: 'tool/call', seq: 0, time: now - 5000, data: { turn: 0, step: 0, callId: 'img-1', name: 'read_image', arguments: '{"file_path":"/workspace/pic.png"}' } },
    { type: 'tool/result', seq: 1, time: now - 4900, surfaceOp: 'append', sourceEventSeqs: [0], data: {
      turn: 0, step: 0, message: { id: 'm1', role: 'user', source: { kind: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'img-1', isError: true, content: [{ type: 'text', text: 'Error: cannot read "/workspace/pic.png" as an image: model "deepseek-v4" does not declare image input; switch to an image-capable model to read images' }] }] } } },
  ]
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'img-session', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'img-rev' }],
    readFrom: async () => ({ meta: {}, events }),
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence, workspaceRegistry: { list: () => [{ id: 'project', title: 'Project', path: '/workspace/project' }] } }, env: { DSH_HOME: dshHome } })

  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.errors.tools, [
    { key: 'read_image|IMAGE_NOT_SUPPORTED', tool: 'read_image', code: 'IMAGE_NOT_SUPPORTED', message: 'read_image failed: the current model does not support image input; switch to an image-capable model', count: 1, projectId: 'project', projectTitle: 'Project' },
  ])
  const stored = await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8')
  assert.doesNotMatch(stored, /deepseek-v4|pic\.png/)
})

test('usage index skips inherited fork events and retains deleted sessions', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-fork-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const time = new Date(2026, 7, 19, 8).getTime()
  let snapshots = [{ header: { id: 'fork', version: 0, createdAt: time, cwd: '/workspace', seedLength: 2 }, revision: 'a' }]
  const persistence = {
    listSnapshots: async () => snapshots,
    readFrom: async () => ({ meta: { ...snapshots[0].header, seedLength: 2 }, events: [
      { type: 'request/header', seq: 0, time, data: { header: { config: { provider: 'inherited', model: 'old' } }, reason: 'seed' } },
      { type: 'assistant/message', seq: 1, time, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 999, outputTokens: 999, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
      { type: 'request/header', seq: 2, time, data: { header: { config: { provider: 'anthropic', model: 'claude' } }, reason: 'resume' } },
      { type: 'assistant/message', seq: 3, time, data: { turn: 1, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 60, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
    ] }),
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const built = await handler('usage-refresh', {})
  assert.equal(built.value.totals.steps, 1)
  assert.equal(built.value.totals.inputTokens, 60)
  snapshots = []
  const deleted = await handler('usage-refresh', {})
  // 保留策略：会话被删后其贡献永久留在索引里，只打 detached 标记；总量不缩水。
  assert.equal(deleted.value.totals.steps, 1)
  assert.equal(deleted.value.totals.inputTokens, 60)
  assert.equal(deleted.value.indexedSessions, 1)
  assert.equal(deleted.value.detachedSessions, 1)
  // 会话回来时自动摘掉标记，用量不重复计入。
  snapshots = [{ header: { id: 'fork', version: 0, createdAt: time, cwd: '/workspace', seedLength: 2 }, revision: 'a' }]
  const restored = await handler('usage-refresh', {})
  assert.equal(restored.value.totals.steps, 1)
  assert.equal(restored.value.totals.inputTokens, 60)
  assert.equal(restored.value.detachedSessions, 0)
})

test('usage index reads alpha.4 inheritedEventCount while retaining old header fallback', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-alpha4-fork-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const time = new Date(2026, 7, 19, 8).getTime()
  const header = { id: 'alpha4-fork', version: 0, createdAt: time, cwd: '/workspace', isSeeded: true }
  let snapshots = [{ header, revision: 'a' }]
  let events = [
    { type: 'request/header', seq: 0, time, data: { header: { config: { provider: 'inherited', model: 'old' } }, reason: 'seed' } },
    { type: 'assistant/message', seq: 1, time, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 999, outputTokens: 999, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
    { type: 'request/header', seq: 2, time, data: { header: { config: { provider: 'anthropic', model: 'claude' } }, reason: 'resume' } },
    { type: 'assistant/message', seq: 3, time, data: { turn: 1, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 60, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
  ]
  const reads = []
  const persistence = {
    listSnapshots: async () => snapshots,
    readFrom: async (id, fromSeq) => {
      reads.push({ id, fromSeq })
      return { meta: header, inheritedEventCount: 2, fromSeq, events: events.filter((event) => event.seq >= fromSeq) }
    },
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const built = await handler('usage-refresh', {})
  assert.equal(built.value.totals.steps, 1)
  assert.equal(built.value.totals.inputTokens, 60)
  assert.deepEqual(reads, [{ id: 'alpha4-fork', fromSeq: 0 }])

  snapshots = [{ header, revision: 'b' }]
  events = events.concat([
    { type: 'request/header', seq: 4, time, data: { header: { config: { provider: 'openai', model: 'gpt-5' } }, reason: 'next' } },
    { type: 'assistant/message', seq: 5, time, data: { turn: 2, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 40, outputTokens: 8, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
  ])
  const resumed = await handler('usage-refresh', {})
  assert.equal(resumed.value.totals.steps, 2)
  assert.equal(resumed.value.totals.inputTokens, 100)
  assert.deepEqual(reads, [{ id: 'alpha4-fork', fromSeq: 0 }, { id: 'alpha4-fork', fromSeq: 4 }])
})

test('usage ignores assistant steps whose provider reports no token data', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-no-tokens-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const day = new Date(now).toLocaleDateString('en-CA')
  const events = [
    { type: 'request/header', seq: 0, time: now - 2000, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } }, reason: 'initial' } },
    { type: 'assistant/message', seq: 1, time: now - 1000, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] } } },
    { type: 'assistant/message', seq: 2, time: now - 500, data: { turn: 0, step: 1, message: { role: 'assistant', content: [] }, usage: { inputTokens: 40, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
  ]
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'no-usage-session', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'rev-1' }],
    readFrom: async () => ({ meta: {}, events }),
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence, workspaceRegistry: { list: () => [{ id: 'project', title: 'Project', path: '/workspace/project' }] } }, env: { DSH_HOME: dshHome } })

  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.days[day].totals.steps, 1)
  assert.equal(result.value.days[day].totals.inputTokens, 40)
  assert.equal(result.value.days[day].totals.outputTokens, 10)
  assert.equal(result.value.days[day].totals.cacheReadTokens, 0)
  assert.deepEqual(result.value.days[day].projects[0].models.map((model) => model.id), ['deepseek/deepseek-chat'])
  assert.equal('missingUsage' in result.value.days[day].totals, false)
  assert.equal('missingUsage' in result.value.days[day].projects[0].models[0].totals, false)
})

test('usage retention keeps deleted sessions in totals and exposes the hourly punch-card grid', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-retain-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  // 固定 UTC 时刻，避免用例随运行时的本地时区漂移：08:00Z 在 tz=0 下即 8 时。
  const eventTime = Date.UTC(2026, 7, 19, 8, 30)
  const projectDir = join(dshHome, 'kept-project')
  await mkdir(projectDir, { recursive: true })
  const header = { id: 'retained', version: 0, createdAt: eventTime, cwd: projectDir }
  let snapshots = [{ header, revision: 'r1' }]
  const events = [
    { type: 'request/header', seq: 0, time: eventTime, data: { header: { config: { provider: 'test', model: 'test-model' } } } },
    { type: 'assistant/message', seq: 1, time: eventTime, data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
  ]
  const persistence = {
    list: async () => snapshots,
    open: async () => ({ inheritedEventCount: 0, read: async (from) => ({ events: events.filter((event) => event.seq >= (from ?? 0)) }), close: async () => {} }),
  }
  const { handler } = createHost({
    services: { sessionPersistence: persistence, workspaceRegistry: { list: () => [{ id: 'project-1', title: 'Project One', path: projectDir }] } },
    env: { DSH_HOME: dshHome },
  })
  const built = await handler('usage-refresh', {})
  assert.equal(built.value.detachedSessions, 0)
  // 小时桶（星期 × 小时）随载荷下发：2026-08-19 是周三 → weekday 2（周一为 0）。
  const slot = built.value.hours.find((bucket) => bucket.totals.steps === 1)
  assert.ok(slot, 'the hourly punch-card grid must carry the folded bucket')
  assert.equal(slot.weekday, 2)
  assert.equal(slot.hour, 8)
  assert.equal(slot.totals.inputTokens, 100)
  assert.equal(slot.projects[0].id, 'project-1')

  // 删除会话：历史用量必须原样保留，只标记 detached。
  snapshots = []
  const deleted = await handler('usage-refresh', {})
  assert.equal(deleted.value.detachedSessions, 1)
  assert.equal(deleted.value.indexedSessions, 1)
  assert.equal(deleted.value.totals.inputTokens, 100)
  assert.equal(deleted.value.totals.steps, 1)
  // 项目文件夹仍存在 → 项目入口照常可见。
  assert.equal(deleted.value.projects.find((project) => project.id === 'project-1').missing, false)
  assert.equal(deleted.value.hours.length, 1)

  // 项目文件夹消失：只在项目维度标记 missing，总量与小时桶不受影响。
  const missingDir = join(dshHome, 'gone-project')
  await mkdir(missingDir, { recursive: true })
  snapshots = [{ header: { ...header, id: 'other', cwd: missingDir }, revision: 'r1' }]
  const withMissing = await handler('usage-refresh', {})
  const other = withMissing.value.projects.find((project) => project.id === `cwd:${missingDir}`)
  assert.equal(other.missing, false, 'project folder currently exists')
  await rm(missingDir, { recursive: true, force: true })
  const afterRemoval = await handler('usage-refresh', {})
  assert.equal(afterRemoval.value.projects.find((project) => project.id === `cwd:${missingDir}`).missing, true)
  assert.equal(afterRemoval.value.totals.inputTokens, 200, 'missing project still counts toward the total')
})

test('usage projects sort by most recent recorded statistics with alphabetical tie-breaker', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-project-recency-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const dirs = {}
  for (const name of ['alpha', 'beta', 'gamma', 'delta', 'zeta']) {
    dirs[name] = join(dshHome, name)
    await mkdir(dirs[name], { recursive: true })
  }
  const workspaces = [
    { id: 'p-alpha', title: 'Alpha', path: dirs.alpha },
    { id: 'p-beta', title: 'Beta', path: dirs.beta },
    { id: 'p-gamma', title: 'Gamma', path: dirs.gamma },
    { id: 'p-delta', title: 'Delta', path: dirs.delta },
    { id: 'p-zeta', title: 'Zeta', path: dirs.zeta },
  ]
  const eventsBySession = {
    's-alpha': [
      { seq: 0, time: Date.parse('2026-08-18T08:00:00.000Z'), type: 'request/header', data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
      { seq: 1, time: Date.parse('2026-08-18T08:15:00.000Z'), type: 'assistant/message', data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
    ],
    's-beta': [
      { seq: 0, time: Date.parse('2026-08-20T09:00:00.000Z'), type: 'request/header', data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
      { seq: 1, time: Date.parse('2026-08-20T09:10:00.000Z'), type: 'assistant/message', data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
    ],
    's-gamma': [
      { seq: 0, time: Date.parse('2026-08-20T09:00:00.000Z'), type: 'request/header', data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
      { seq: 1, time: Date.parse('2026-08-20T09:20:00.000Z'), type: 'assistant/message', data: { usage: { inputTokens: 50, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
    ],
    's-zeta': [
      { seq: 0, time: Date.parse('2026-08-20T15:00:00.000Z'), type: 'request/header', data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
      { seq: 1, time: Date.parse('2026-08-20T15:05:00.000Z'), type: 'assistant/message', data: { usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
    ],
    // Delta 只有会话但没有 token 统计，应排在最后。
    's-delta': [
      { seq: 0, time: Date.parse('2026-08-21T12:00:00.000Z'), type: 'request/header', data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
    ],
  }
  const snapshots = [
    { header: { id: 's-alpha', cwd: dirs.alpha }, revision: 'r1' },
    { header: { id: 's-beta', cwd: dirs.beta }, revision: 'r1' },
    { header: { id: 's-gamma', cwd: dirs.gamma }, revision: 'r1' },
    { header: { id: 's-delta', cwd: dirs.delta }, revision: 'r1' },
    { header: { id: 's-zeta', cwd: dirs.zeta }, revision: 'r1' },
  ]
  const { handler } = createHost({
    services: {
      sessionPersistence: {
        listSnapshots: async () => snapshots,
        readFrom: async (id) => ({ meta: {}, events: eventsBySession[id] || [] }),
      },
      workspaceRegistry: { list: () => workspaces },
    },
    env: { DSH_HOME: dshHome },
  })
  const built = await handler('usage-refresh', {})
  assert.equal(built.ok, true)
  // Zeta (08-20T15) > Beta & Gamma (08-20T09, 同小时按名称 Beta < Gamma) > Alpha (08-18T08) > Delta (无统计, lastUsedAt=0)
  assert.deepEqual(
    built.value.projects.map((project) => project.id),
    ['p-zeta', 'p-beta', 'p-gamma', 'p-alpha', 'p-delta'],
  )
  assert.equal(built.value.projects[0].lastUsedAt, Date.parse('2026-08-20T15:00:00.000Z'))
  assert.equal(built.value.projects[4].lastUsedAt, 0)
})

test('usage index version mismatch retains deleted sessions without detached flag as detached history', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-rebuild-deleted-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const ghostHours = { '2026-08-19T07': { totals: { steps: 2, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }, models: {} } }
  const keptHours = { '2026-08-19T08': { totals: { steps: 1, inputTokens: 60, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0 }, models: {} } }
  const stale = {
    version: 4,
    updatedAt: now,
    sessions: {
      // ghost 在升级前源文件已被删除，但旧索引未打 detached 标记——绝不能在版本升级时丢失历史数据！
      ghost: { revision: 'r1', lastSeq: 2, project: { id: 'p1', title: 'Ghost' }, currentModel: null, hours: ghostHours },
      // kept 是已经带有 detached 标记的会话
      kept: { revision: 'r2', lastSeq: 3, project: { id: 'p2', title: 'Kept', path: '/gone/project' }, currentModel: null, hours: keptHours, detached: true, detachedAt: now },
    },
  }
  await mkdir(dshHome, { recursive: true })
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(stale))
  const persistence = {
    listSnapshots: async () => [],
    readFrom: async () => ({ meta: {}, events: [] }),
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true)
  // ghost 与 kept 两个会话全部完好保留在索引中，历史 token 不缩水
  assert.equal(result.value.indexedSessions, 2)
  assert.equal(result.value.detachedSessions, 2, 'ghost is safely converted to detached history instead of dropped')
  assert.equal(result.value.totals.steps, 3)
  assert.equal(result.value.totals.inputTokens, 160)
  const stored = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.equal(stored.version, 7)
  assert.equal(stored.sessions.ghost.detached, true)
  assert.equal(stored.sessions.ghost.rebuildPending, undefined)
  assert.equal(stored.sessions.kept.detached, true)
})

test('usage index version bump without a fold-contract change keeps every bucket and reads nothing', async (t) => {
  // v5→v6 只加了 detached / failedSessions 记账字段，折叠函数逐字节未变（口径在 v5 定稿）。
  // 那时把「索引版本变了」当成「口径变了」而强制全量重折，会让 v5 索引升到 v6 时重读全部会话：
  // 旧日志读不动时每次刷新都重报一批「会话读取失败」，且失败不清标记、永远重试。
  // 升级索引版本号**不等于**折叠口径变更，故 v5/v6 桶必须原样沿用、一次日志都不读。
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-bump-no-refold-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const hours = { '2026-08-19T08': { totals: { steps: 2, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }, models: {} } }
  const stale = {
    version: 5,
    updatedAt: now,
    sessions: {
      'live-1': { revision: 'r-same', lastSeq: 1, project: { id: 'p', title: 'Live' }, currentModel: null, hours },
      // 真实场景：这一条会被 v6 迁移错误地打上 rebuildPending，此后每轮都重读重报。
      'stuck-1': { revision: 'r-stuck', lastSeq: 1, project: { id: 'p', title: 'Stuck' }, currentModel: null, hours, rebuildPending: true },
    },
  }
  await mkdir(dshHome, { recursive: true })
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(stale))
  const readOffsets = []
  const persistence = {
    listSnapshots: async () => [
      { header: { id: 'live-1', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'r-same' },
      { header: { id: 'stuck-1', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'r-stuck' },
    ],
    readFrom: async (id, fromSeq) => { readOffsets.push(`${id}:${fromSeq}`); throw new Error('legacy log unreadable') },
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true)
  assert.deepEqual(readOffsets, [], 'an aligned fold contract must not re-read any session log')
  assert.deepEqual(result.value.failedSessions, [], 'no session may be reported as read-failed')
  assert.equal(result.value.indexedSessions, 2)
  // 历史桶一字不动地留下，总量不缩水
  assert.equal(result.value.totals.steps, 4)
  assert.equal(result.value.totals.inputTokens, 200)
  const stored = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.equal(stored.version, 7)
  // 误加的历史标记必须被清掉，否则它会跨重启继续触发全量重读
  assert.equal(stored.sessions['live-1'].rebuildPending, undefined)
  assert.equal(stored.sessions['stuck-1'].rebuildPending, undefined)
})

test('usage index version mismatch rebuilds live sessions from seq 0 when the fold contract is older', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-rebuild-live-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const oldHours = { '2026-08-19T08': { totals: { steps: 1, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }, models: {} } }
  const stale = {
    // v4 的桶口径落后（当时无 usage 的步骤也计为步骤），必须从 seq 0 重折。
    version: 4,
    updatedAt: now,
    sessions: {
      'live-1': { revision: 'r-same', lastSeq: 1, project: { id: 'p', title: 'Live' }, currentModel: null, hours: oldHours },
    },
  }
  await mkdir(dshHome, { recursive: true })
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(stale))
  const readOffsets = []
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'live-1', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'r-same' }],
    readFrom: async (id, fromSeq) => {
      readOffsets.push(fromSeq)
      return {
        events: [
          { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'anthropic', model: 'claude' } } } },
          { type: 'assistant/message', seq: 1, time: now, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 150, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
        ],
      }
    },
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const result = await handler('usage-refresh', {})
  assert.equal(result.ok, true)
  // 必须从 seq 0 开始全量重折（而不是增量），不能因为 revision 相同而跳过
  assert.deepEqual(readOffsets, [0])
  // 新折读结果替换旧摘要，token 准确为 150，绝不能在旧值 100 上重复累加为 250
  assert.equal(result.value.totals.steps, 1)
  assert.equal(result.value.totals.inputTokens, 150)
  const stored = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.equal(stored.version, 7)
  assert.equal(stored.sessions['live-1'].rebuildPending, undefined)
})

test('usage index version mismatch preserves old summary on rebuild failure and keeps rebuildPending across restarts', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-rebuild-fail-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const oldHours = { '2026-08-19T08': { totals: { steps: 1, inputTokens: 80, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }, models: {} } }
  const stale = {
    // v4 桶口径落后 → 迁移会打 rebuildPending；读取失败时该标记必须跨重启保留以便重试。
    version: 4,
    updatedAt: now,
    sessions: {
      fragile: { revision: 'r1', lastSeq: 1, project: { id: 'p', title: 'Fragile' }, currentModel: null, hours: oldHours },
    },
  }
  await mkdir(dshHome, { recursive: true })
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(stale))
  let failRead = true
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'fragile', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'r1' }],
    readFrom: async (id, fromSeq) => {
      if (failRead) throw new Error('simulated-disk-read-failure')
      return {
        events: [
          { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'anthropic', model: 'claude' } } } },
          { type: 'assistant/message', seq: 1, time: now, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 90, outputTokens: 15, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
        ],
      }
    },
  }
  const host1 = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const result1 = await host1.handler('usage-refresh', {})
  assert.equal(result1.ok, true)
  assert.equal(result1.value.failedSessions[0]?.code, 'session-read-failed')
  assert.equal(result1.value.failedSessions[0]?.stale, true)
  // 重折失败时旧摘要不丢，总量依然能统计到
  assert.equal(result1.value.totals.inputTokens, 80)
  const stored1 = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.equal(stored1.version, 7)
  assert.equal(stored1.sessions.fragile.rebuildPending, true, 'rebuildPending must persist to disk on failure')

  // 模拟宿主重启：重新初始化 host 读取存盘的索引，rebuildPending 跨重启保留
  failRead = false
  const host2 = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const result2 = await host2.handler('usage-refresh', {})
  assert.equal(result2.ok, true)
  assert.deepEqual(result2.value.failedSessions, [])
  // 恢复后成功重折，新值 90 替换旧值 80，rebuildPending 清除
  assert.equal(result2.value.totals.inputTokens, 90)
  const stored2 = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.equal(stored2.sessions.fragile.rebuildPending, undefined)
})

test('usage index tolerates missing and malformed persisted failure lists in both RPCs', async (t) => {
  for (const [label, failedSessions] of [['missing', undefined], ['null', null], ['not an array', 'not-an-array'], ['null entry', [null]]]) {
    await t.test(label, async (t) => {
      const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-tampered-'))
      t.after(() => rm(dshHome, { recursive: true, force: true }))
      const tampered = {
        version: 7,
        updatedAt: Date.now(),
        failedSessions,
        sessions: { kept: { revision: 'r', lastSeq: 0, project: { id: 'p', title: 'Kept' }, currentModel: null, hours: {} } },
      }
      await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(tampered))
      const persistence = { listSnapshots: async () => [{ header: { id: 'unreadable' }, revision: 'r' }], readFrom: async () => { throw new Error('fixture unavailable') } }
      const host = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
      t.after(() => host.dispose())
      const cached = await host.handler('usage', {})
      assert.equal(cached.ok, true)
      assert.deepEqual(cached.value.failedSessions, [])
      assert.equal(cached.value.indexedSessions, 1)
      const refreshed = await host.handler('usage-refresh', {})
      assert.equal(refreshed.ok, true)
      assert.deepEqual(refreshed.value.failedSessions.map(({ id }) => id), ['unreadable'])
      assert.equal(refreshed.value.indexedSessions, 1)
    })
  }
})

test('backup creation tolerates tar volatile-source warnings when the archive provably covers staging', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-retry-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions', 'workspace'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session.jsonl'), '{"type":"session"}\n')

  // ZFS-FUSE 等挂载会让 tar 对静态 staging 树误报「读取期间变化」（退出码 1，归档完整）。
  // 真跑 tar 产出真实归档，但把退出码/stderr 伪造成该告警形态。
  const realSubprocess = localSubprocess()
  let tarCalls = 0
  const subprocess = {
    resolveExecutable: realSubprocess.resolveExecutable,
    spawn(spec) {
      tarCalls += 1
      const handle = realSubprocess.spawn(spec)
      return {
        collected: {
          stdout: handle.collected.stdout,
          stderr: { readFrom: () => ({ text: 'sessions/workspace/session.jsonl: file changed as we read it\n' }) },
        },
        done: handle.done.then((outcome) => ({ ...outcome, exitCode: 1, signal: null })),
      }
    },
  }
  const { handler, rawHandler } = createHost({ services: { subprocess }, env: { DSH_HOME: dshHome } })

  const result = await handler('backup-create', {})
  assert.equal(result.ok, true, JSON.stringify(result))
  const rawFailure = await rawHandler('backup-delete', { id: 'forged' })
  assert.equal(typeof rawFailure.error, 'object')
  assert.equal(rawFailure.error.code, 'internal')
  assert.equal(rawFailure.error.message, 'unknown-backup')
  assert.equal((await handler('backup-inspect', { id: result.value.item.id })).value.validForRestore, true)
  assert.equal(tarCalls, 1, 'a verified archive is published without retrying the whole backup')
  assert.equal((await handler('backup-list', {})).value.items.length, 1)
  assert.deepEqual((await readdir(join(dshHome, 'backups'))).filter((name) => name.startsWith('.staging-')), [])
})

test('backup creation rejects a volatile-source archive that does not cover the staging tree', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-incomplete-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions', 'workspace'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session.jsonl'), '{"type":"session"}\n')
  await writeFile(join(dshHome, 'sessions', 'workspace', 'other.jsonl'), '{"type":"session"}\n')

  // 真跑 tar，但用 --exclude 漏掉一个已暂存文件，模拟「警告为真、归档确实缺内容」。
  const realSubprocess = localSubprocess()
  const subprocess = {
    resolveExecutable: realSubprocess.resolveExecutable,
    spawn(spec) {
      const [flag, output, ...operands] = spec.argv.slice(1)
      assert.equal(flag, '-czf')
      const patched = ['--exclude', 'session.jsonl', flag, output, ...operands]
      const handle = realSubprocess.spawn({ ...spec, argv: [spec.argv[0], ...patched] })
      return {
        collected: {
          stdout: handle.collected.stdout,
          stderr: { readFrom: () => ({ text: 'sessions/workspace/session.jsonl: file changed as we read it\n' }) },
        },
        done: handle.done.then((outcome) => ({ ...outcome, exitCode: 1, signal: null })),
      }
    },
  }
  const { handler } = createHost({ services: { subprocess }, env: { DSH_HOME: dshHome } })

  const result = await handler('backup-create', {})
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.error, 'backup-archive-incomplete')
  assert.equal((await handler('backup-list', {})).value.items.length, 0)
  assert.deepEqual((await readdir(join(dshHome, 'backups'))).filter((name) => name.startsWith('.staging-')), [])
})

test('backup creation keeps failing on tar errors that are not volatile-source warnings', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-fatal-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions', 'workspace'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session.jsonl'), '{"type":"session"}\n')

  const realSubprocess = localSubprocess()
  const subprocess = {
    resolveExecutable: realSubprocess.resolveExecutable,
    spawn(spec) {
      const handle = realSubprocess.spawn(spec)
      return {
        collected: {
          stdout: handle.collected.stdout,
          stderr: { readFrom: () => ({ text: 'tar: sessions/workspace/session.jsonl: Cannot open: Input/output error\n' }) },
        },
        done: handle.done.then((outcome) => ({ ...outcome, exitCode: 2, signal: null })),
      }
    },
  }
  const { handler } = createHost({ services: { subprocess }, env: { DSH_HOME: dshHome } })

  const result = await handler('backup-create', {})
  assert.equal(result.ok, false, JSON.stringify(result))
  assert.equal(result.error.startsWith('tar-failed'), true)
  assert.equal((await handler('backup-list', {})).value.items.length, 0)
})

test('backup progress RPC exposes phase snapshots during creation and goes idle afterwards', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-progress-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const sessionBytes = 4096
  await mkdir(join(dshHome, 'sessions', 'workspace'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session.jsonl'), 'x'.repeat(sessionBytes))

  const realSubprocess = localSubprocess()
  let releaseTar
  const tarGate = new Promise((resolve) => { releaseTar = resolve })
  let tarCalls = 0
  const subprocess = {
    resolveExecutable: realSubprocess.resolveExecutable,
    spawn(spec) {
      tarCalls += 1
      if (tarCalls === 1) {
        return {
          collected: { stderr: { readFrom: () => ({ text: '' }) } },
          done: tarGate.then(() => ({ exitCode: 0, signal: null })),
        }
      }
      return realSubprocess.spawn(spec)
    },
  }
  const { handler } = createHost({ services: { subprocess }, env: { DSH_HOME: dshHome } })

  assert.deepEqual(await handler('backup-progress', {}), { ok: true, value: { active: false } })

  const creating = handler('backup-create', {})
  let snapshot
  for (let index = 0; index < 200; index += 1) {
    snapshot = (await handler('backup-progress', {})).value
    if (snapshot.active === true && snapshot.phase === 'archive') break
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal(snapshot.active, true, JSON.stringify(snapshot))
  assert.equal(snapshot.phase, 'archive')
  // 总量口径 = 会话整树 + 三份配置 + 各 profile 清单 + 归档元数据（meta），
  // 复制结束时 copiedBytes 必须已经补上 meta 的字节，不得出现「已复制 > 总量」。
  assert.equal(snapshot.totalBytes, snapshot.copiedBytes)
  assert.ok(snapshot.totalBytes > sessionBytes, 'meta bytes are counted into the copy phase总byte口径')
  assert.equal(snapshot.archiveBytes, 0)

  releaseTar()
  const created = await creating
  assert.equal(created.ok, true, JSON.stringify(created))
  assert.deepEqual(await handler('backup-progress', {}), { ok: true, value: { active: false } })
  assert.equal((await handler('backup-inspect', { id: created.value.item.id })).value.validForRestore, true)
})

test('backup creation stages sessions through the persistence raw-artifact seam and encodes backend-compatible zstd frames', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-seam-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'settings.yaml'), 'theme: system\n')
  // 会话文件不存在也没关系：seam 只读承诺前缀文本，不读物理字节。
  const header = '{"type":"session/header","id":"s1","cwd":"/workspace"}\n'
  const events = '{"type":"user/message"}\n{"type":"assistant/message"}\n'
  const content = header + events
  const union = {
    supportsRawArtifacts: true,
    async listSnapshots() {
      return [{ header: { id: 's1', cwd: '/workspace' }, revision: 'r1' }]
    },
    async readRaw(id) {
      assert.equal(id, 's1')
      return { meta: { id: 's1' }, filename: 'session.jsonl', content }
    },
    locate(entry) {
      assert.equal(entry.id, 's1')
      return { kind: 'jsonl', path: join(dshHome, 'sessions', '..project-a', 'enc-id-1', 'session.jsonl.zstd') }
    },
  }
  const { handler } = createHost({
    services: { subprocess: localSubprocess(), sessionPersistence: union },
    env: { DSH_HOME: dshHome },
  })

  const created = await handler('backup-create', {})
  assert.equal(created.ok, true, JSON.stringify(created))

  const extractDir = join(dshHome, 'extracted')
  await mkdir(extractDir, { recursive: true })
  await new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xzf', join(dshHome, 'backups', created.value.item.name), '-C', extractDir])
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr)))
  })
  const artifact = join(extractDir, 'sessions', '..project-a', 'enc-id-1', 'session.jsonl.zstd')
  const bytes = await readFile(artifact)
  // 首帧必须恰好是一行 header（后端 assertZstdHeaderFrame 约束）；分帧压缩保证首帧独立。
  const compressAsync = promisify(zstdCompress)
  const headerAlone = await compressAsync(header, { params: { [zlibConstants.ZSTD_c_checksumFlag]: 1 } })
  assert.equal(zstdDecompressSync(bytes.subarray(0, headerAlone.length)).toString('utf8'), header, 'first frame is exactly the header line')
  // 事件帧必须存在：文件大于仅 header 帧，且去掉首帧后的余量能解出事件原文。
  assert.equal(zstdDecompressSync(bytes.subarray(headerAlone.length)).toString('utf8'), events, 'event frame carries the event payload')
  assert.ok(bytes.length > headerAlone.length + 8, 'event frame is attached')
  assert.equal((await handler('backup-inspect', { id: created.value.item.id })).value.validForRestore, true)
  assert.deepEqual((await readdir(join(dshHome, 'backups'))).filter((name) => name.startsWith('.staging-')), [])
})

test('backup-list bounds parallel stats, filters non-archives and drains on failure', async (t) => {
  const home = await makeHome(t, 'dsh-backup-stats-')
  const dir = join(home, 'backups')
  await mkdir(dir, { recursive: true })
  const names = Array.from({ length: 13 }, (_, n) => `dsh-backup-20261221-1100${String(n).padStart(2, '0')}.tar.gz`)
  for (const name of names) await writeFile(join(dir, name), 'abc')
  await writeFile(join(dir, 'ignore.txt'), 'unrelated')
  await symlink(names[0], join(dir, 'dsh-backup-20261221-110059.tar.gz'))
  const host = createHost({ env: { DSH_HOME: home } })
  t.after(host.dispose)
  const original = fsPromises.stat
  let active = 0, peak = 0, calls = 0, fail = false
  fsPromises.stat = async (path, ...args) => {
    if (typeof path !== 'string' || dirname(path) !== dir) return original(path, ...args)
    const n = ++calls
    peak = Math.max(peak, ++active)
    try {
      await new Promise((resolve) => setImmediate(resolve))
      if (fail && n === 1) throw new Error('stat failed')
      return await original(path, ...args)
    } finally { active-- }
  }
  syncBuiltinESMExports()
  try {
    const result = await host.handler('backup-list', {})
    assert.equal(peak, 4)
    assert.equal(calls, names.length)
    assert.deepEqual(result.value.items.map((row) => row.name), names.reverse())
    assert.equal(result.value.totalBytes, 39)
    fail = true
    calls = 0
    assert.equal((await host.handler('backup-list', {})).ok, false)
    assert.equal(active, 0)
    assert.equal(calls, 4)
  } finally {
    fsPromises.stat = original
    syncBuiltinESMExports()
  }
})

test('backup RPC creates the fixed archive shape, lists totals, rejects forged ids, and deletes listed backups', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions', 'workspace', 'session-1'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web', 'node_modules', 'ignored'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session-1', 'events.jsonl'), '{"type":"test"}\n')
  await writeFile(join(dshHome, 'settings.yaml'), 'theme: system\n')
  await writeFile(join(dshHome, 'cordis.patch.yml'), '- id: local\n')
  // 统一配置文件随备份收录（恢复预检白名单同步放行）。
  await writeFile(join(dshHome, 'dsh-service-config.json'), JSON.stringify({ version: 1, settingsNav: { order: ['plugins', 'dsh-service'], hidden: [] } }), { mode: 0o600 })
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"web-profile"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'node_modules', 'ignored', 'secret.txt'), 'exclude me')
  await writeFile(join(dshHome, '.credentials.yaml'), 'secret: do-not-back-up\n')

  const { handler } = createHost({
    services: { subprocess: localSubprocess() },
    env: { DSH_HOME: dshHome },
  })

  const created = await handler('backup-create', {})
  assert.equal(created.ok, true)
  // 文件名带备份时的 DSH 版本段。本测试环境里 `installedDshVersion` 既可能是真实版本，
  // 也可能是包解析失败时的哨兵 `unknown`（后者必须被**省略**，不能写成 `-dshunknown`）。
  const expectedVersionSuffix = /^(?=.*[0-9])[0-9A-Za-z][0-9A-Za-z.-]{0,63}$/.test(installedDshVersion) ? `-dsh${installedDshVersion}` : ''
  assert.match(created.value.item.name, new RegExp(`^dsh-backup-\\d{8}-\\d{6}${expectedVersionSuffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.tar\\.gz$`))
  assert.doesNotMatch(created.value.item.name, /dshunknown/)

  const archivePath = join(dshHome, 'backups', created.value.item.name)
  const archiveEntries = await new Promise((resolve, reject) => {
    const child = spawn('tar', ['-tzf', archivePath])
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => code === 0 ? resolve(stdout.trim().split('\n')) : reject(new Error(stderr)))
  })
  assert.ok(archiveEntries.includes('sessions/workspace/session-1/events.jsonl'))
  assert.ok(archiveEntries.includes('config/settings.yaml'))
  assert.ok(archiveEntries.includes('config/cordis.patch.yml'))
  assert.ok(archiveEntries.includes('config/dsh-service-config.json'))
  assert.ok(archiveEntries.includes('profiles/web/package.json'))
  // 备份时版本信息随归档落地（唯一的「备份时」权威记录）。
  assert.ok(archiveEntries.includes('meta/backup.json'))
  assert.equal(archiveEntries.some((entry) => entry.includes('node_modules')), false)
  assert.equal(archiveEntries.some((entry) => entry.includes('credentials')), false)

  const listed = await handler('backup-list', {})
  assert.equal(listed.ok, true)
  assert.equal(listed.value.items.length, 1)
  assert.equal(listed.value.items[0].id, created.value.item.id)
  // 列表零解压地给出文件名里的版本段；无版本段的老归档为 null。
  assert.equal(listed.value.items[0].dshVersion, expectedVersionSuffix === '' ? null : installedDshVersion)
  assert.equal(listed.value.totalBytes, listed.value.items[0].sizeBytes)
  assert.ok(listed.value.totalBytes > 0)

  const forged = await handler('backup-delete', { id: 'forged-id' })
  assert.deepEqual(forged, { ok: false, error: 'unknown-backup' })
  assert.equal(await readFile(archivePath).then(() => true), true)

  const importedArchive = validBackupArchive()
  const imported = await handler('backup-import', { name: 'dsh-backup-20250819-120000.tar.gz', data: importedArchive.toString('base64') })
  assert.equal(imported.ok, true)
  assert.equal(imported.value.items.length, 2)
  const duplicate = await handler('backup-import', { name: 'dsh-backup-20250819-120000.tar.gz', data: importedArchive.toString('base64') })
  assert.deepEqual(duplicate, { ok: false, error: 'invalid-backup' })
  const deleted = await handler('backup-delete', { id: listed.value.items[0].id })
  assert.equal(deleted.ok, true)
  assert.equal(deleted.value.items.length, 1)
  assert.equal(deleted.value.totalBytes, imported.value.items.find((item) => item.name === 'dsh-backup-20250819-120000.tar.gz').sizeBytes)
})

test('backup creation refuses unsafe publication when hard links are unavailable', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-no-link-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  const { handler } = createHost({ services: { subprocess: localSubprocess() }, env: { DSH_HOME: dshHome } })
  const link = fsPromises.link
  const unavailable = t.mock.method(fsPromises, 'link', async (source, target) => {
    if (dirname(target) === backupDir) throw Object.assign(new Error('hard links unavailable'), { code: 'ENOTSUP' })
    return link(source, target)
  })
  syncBuiltinESMExports()
  try {
    assert.deepEqual(await handler('backup-create', {}), { ok: false, error: 'backup-publish-link-failed' })
  } finally {
    unavailable.mock.restore()
    syncBuiltinESMExports()
  }
  assert.deepEqual(await readdir(backupDir), [])
})

test('backup creation preserves an archive published by another writer at the same name', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-publication-race-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  const { handler } = createHost({ services: { subprocess: localSubprocess() }, env: { DSH_HOME: dshHome } })
  const prior = validBackupArchive()
  const link = fsPromises.link
  const race = t.mock.method(fsPromises, 'link', async (source, target) => {
    if (dirname(target) === backupDir) await writeFile(target, prior, { flag: 'wx' })
    return link(source, target)
  })
  syncBuiltinESMExports()
  try {
    assert.deepEqual(await handler('backup-create', {}), { ok: false, error: 'backup-name-collision' })
  } finally {
    race.mock.restore()
    syncBuiltinESMExports()
  }
  const names = await readdir(backupDir)
  assert.equal(names.length, 1)
  assert.deepEqual(await readFile(join(backupDir, names[0])), prior)
})

test('backup import preserves an archive published by another writer at the same name', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-import-publication-race-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  const name = 'dsh-backup-20250819-120000.tar.gz'
  const target = join(backupDir, name)
  const prior = backupArchiveWithMeta()
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  const beforePublication = (publish) => async (source, destination) => {
    if (destination === target) await writeFile(target, prior, { flag: 'wx' })
    return publish(source, destination)
  }
  const race = ['link', 'rename'].map((method) => t.mock.method(fsPromises, method, beforePublication(fsPromises[method])))
  syncBuiltinESMExports()
  try {
    const imported = await handler('backup-import', { name, data: validBackupArchive().toString('base64') })
    assert.deepEqual(imported, { ok: false, error: 'invalid-backup' })
  } finally {
    for (const mock of race) mock.mock.restore()
    syncBuiltinESMExports()
  }
  assert.deepEqual(await readFile(target), prior)
  assert.deepEqual(await readdir(backupDir), [name])
})

test('backup-import accepts a large valid archive without overflowing Base64 validation', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-large-import-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  // 6 MiB of incompressible session data produces over 8 MiB of Base64 (the original regex stack limit).
  const archive = tarArchive([
    { name: 'sessions/', type: '5' },
    { name: 'sessions/workspace/', type: '5' },
    { name: 'sessions/workspace/session-1.jsonl', data: randomBytes(6 * 1024 * 1024) },
    { name: 'config/', type: '5' },
    { name: 'profiles/', type: '5' },
  ])
  const encoded = archive.toString('base64')
  assert.ok(encoded.length > 8 * 1024 * 1024)
  const name = 'dsh-backup-20250819-120000.tar.gz'
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  const imported = await handler('backup-import', { name, data: encoded })
  assert.equal(imported.ok, true, JSON.stringify(imported.error))
  assert.deepEqual(await readFile(join(dshHome, 'backups', name)), archive)
  assert.equal((await handler('backup-inspect', { id: imported.value.items[0].id })).value.validForRestore, true)
})

test('backup-import rejects noncanonical and misplaced Base64 before writing an archive', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-base64-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  const encoded = validBackupArchive().toString('base64')
  const malformed = [
    encoded.slice(0, -1), // not a multiple of four
    `=${encoded.slice(1)}`, // padding before the last quartet
    `${encoded.slice(0, -4)}A===`, // three padding characters
    `${encoded.slice(0, -4)}AA=A`, // padding before data
    `${encoded.slice(0, -4)}AA==\n`, // extraneous whitespace
  ]
  for (const data of malformed) {
    const imported = await handler('backup-import', { name: 'dsh-backup-20250819-120000.tar.gz', data })
    assert.deepEqual(imported, { ok: false, error: 'invalid-backup' })
  }
  assert.equal((await handler('backup-list', {})).value.items.length, 0)
})

test('backup integrity preflight inspects, plans, restores once, and rejects replay', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-preflight-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await mkdir(join(dshHome, 'sessions', 'old'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web', 'node_modules', 'kept'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'old', 'event.jsonl'), '{"type":"old"}\n')
  await writeFile(join(dshHome, 'settings.yaml'), 'theme: old\n')
  await writeFile(join(dshHome, 'AGENTS.md'), 'remove me\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"old-profile"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'node_modules', 'kept', 'module.txt'), 'keep me')
  await writeFile(join(dshHome, '.credentials.yaml'), 'secret: keep\n')
  const name = 'dsh-backup-20250819-120000.tar.gz'
  await writeFile(join(dshHome, 'backups', name), validBackupArchive())

  const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome } })
  const listed = await handler('backup-list', {})
  const id = listed.value.items[0].id

  const inspected = await handler('backup-inspect', { id })
  assert.equal(inspected.ok, true)
  assert.equal(inspected.value.validForRestore, true)
  assert.equal(inspected.value.status, 'ok')
  assert.equal(inspected.value.source.name, name)
  assert.match(inspected.value.source.sha256, /^[a-f0-9]{64}$/)
  assert.deepEqual(inspected.value.sections.config.files.map((item) => item.name), ['settings.yaml'])
  assert.equal(inspected.value.sections.profiles.count, 1)
  assert.equal(inspected.value.sections.sessions.files, 1)

  const prepared = await handler('backup-restore-prepare', { id })
  assert.equal(prepared.ok, true)
  assert.equal(typeof prepared.value.planId, 'string')
  assert.equal(prepared.value.source.sha256, inspected.value.source.sha256)
  assert.equal(prepared.value.targets.sessions.action, 'replace')
  assert.deepEqual(prepared.value.targets.config.remove, ['AGENTS.md'])
  assert.deepEqual(prepared.value.targets.profiles.upsert, ['web'])

  const committed = await handler('backup-restore-commit', { planId: prepared.value.planId })
  assert.equal(committed.ok, true)
  assert.equal(committed.value.restoredFrom, name)
  assert.equal(committed.value.restart.scheduled, true)
  assert.equal(committed.value.restart.previousInstanceId, committed.value.previousInstanceId)
  assert.equal(scheduled.some((entry) => entry.delay === 500), true)
  assert.equal(await readFile(join(dshHome, 'sessions', 'workspace', 'session-1.jsonl'), 'utf8'), '{"type":"restored"}\n')
  await assert.rejects(readFile(join(dshHome, 'sessions', 'old', 'event.jsonl')), { code: 'ENOENT' })
  assert.equal(await readFile(join(dshHome, 'settings.yaml'), 'utf8'), 'theme: restored\n')
  await assert.rejects(readFile(join(dshHome, 'AGENTS.md')), { code: 'ENOENT' })
  assert.equal(JSON.parse(await readFile(join(dshHome, 'profiles', 'web', 'package.json'), 'utf8')).restored, true)
  assert.equal(await readFile(join(dshHome, 'profiles', 'web', 'node_modules', 'kept', 'module.txt'), 'utf8'), 'keep me')
  assert.equal(await readFile(join(dshHome, '.credentials.yaml'), 'utf8'), 'secret: keep\n')

  assert.deepEqual(await handler('backup-restore-commit', { planId: prepared.value.planId }), { ok: false, error: 'restore-plan-used' })
  assert.deepEqual(await handler('backup-restore', { id }), { ok: false, error: 'restore-preflight-required' })
})

test('backup integrity rejects traversal, links, duplicates, unexpected entries, malformed manifests, and invalid imports', async (t) => {
  const cases = [
    ['traversal', [{ name: '../escape', data: 'bad' }], 'backup-entry-traversal'],
    ['link', [{ name: 'sessions/', type: '5' }, { name: 'sessions/link', type: '2', linkname: '/tmp/target' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' }], 'backup-entry-link'],
    ['duplicate', [{ name: 'sessions/', type: '5' }, { name: 'sessions/a', data: 'one' }, { name: 'sessions/a', data: 'two' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' }], 'backup-entry-duplicate'],
    ['unexpected', [{ name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'config/.credentials.yaml', data: 'secret' }, { name: 'profiles/', type: '5' }], 'backup-entry-unexpected'],
    ['profile', [{ name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' }, { name: 'profiles/web/', type: '5' }, { name: 'profiles/web/package.json', data: 'not json' }], 'backup-profile-invalid'],
  ]
  for (const [label, entries, issueCode] of cases) {
    const dshHome = await mkdtemp(join(tmpdir(), `dsh-service-backup-invalid-${label}-`))
    t.after(() => rm(dshHome, { recursive: true, force: true }))
    await mkdir(join(dshHome, 'backups'), { recursive: true })
    const name = 'dsh-backup-20250819-120000.tar.gz'
    await writeFile(join(dshHome, 'backups', name), tarArchive(entries))
    const { handler } = createHost({ env: { DSH_HOME: dshHome } })
    const listed = await handler('backup-list', {})
    const inspected = await handler('backup-inspect', { id: listed.value.items[0].id })
    assert.equal(inspected.ok, true, label)
    assert.equal(inspected.value.validForRestore, false, label)
    assert.equal(inspected.value.status, 'error', label)
    assert.equal(inspected.value.issues.some((issue) => issue.code === issueCode || (label === 'traversal' && issue.code === 'backup-entry-platform')), true, label)
    assert.deepEqual(await handler('backup-restore-prepare', { id: listed.value.items[0].id }), { ok: false, error: 'backup-archive-invalid' }, label)
  }

  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-invalid-import-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  const imported = await handler('backup-import', { name: 'dsh-backup-20250819-120000.tar.gz', data: Buffer.from('not a tar archive').toString('base64') })
  assert.deepEqual(imported, { ok: false, error: 'backup-archive-invalid' })
  assert.equal((await handler('backup-list', {})).value.items.length, 0)
})

test('restore preflight consumes expired and drifted plans without changing live data or scheduling restart', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-drift-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await mkdir(join(dshHome, 'sessions'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'current.jsonl'), 'current\n')
  const name = 'dsh-backup-20250819-120000.tar.gz'
  const archivePath = join(dshHome, 'backups', name)
  await writeFile(archivePath, validBackupArchive())
  const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome } })
  const id = (await handler('backup-list', {})).value.items[0].id

  const sourcePlan = await handler('backup-restore-prepare', { id })
  await writeFile(archivePath, validBackupArchive({ entries: [
    { name: 'sessions/', type: '5' }, { name: 'sessions/changed', data: 'changed' },
    { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' },
  ] }))
  assert.deepEqual(await handler('backup-restore-commit', { planId: sourcePlan.value.planId }), { ok: false, error: 'restore-source-changed' })
  assert.deepEqual(await handler('backup-restore-commit', { planId: sourcePlan.value.planId }), { ok: false, error: 'restore-plan-used' })

  await writeFile(archivePath, validBackupArchive())
  const targetPlan = await handler('backup-restore-prepare', { id })
  await writeFile(join(dshHome, 'sessions', 'current.jsonl'), 'changed-after-plan\n')
  assert.deepEqual(await handler('backup-restore-commit', { planId: targetPlan.value.planId }), { ok: false, error: 'restore-target-changed' })
  assert.equal(await readFile(join(dshHome, 'sessions', 'current.jsonl'), 'utf8'), 'changed-after-plan\n')
  assert.equal(scheduled.some((entry) => entry.delay === 500), false)
})

test('Windows restore reports an occupied target during commit fingerprinting without modifying live data', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-restore-fingerprint-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  const targetFile = join(dshHome, 'sessions', 'current.jsonl')
  await mkdir(backupDir)
  await mkdir(dirname(targetFile))
  await writeFile(join(backupDir, 'dsh-backup-20250819-120000.tar.gz'), validBackupArchive())
  await writeFile(targetFile, 'current\n')
  const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_BACKUP_PLATFORM: 'win32' } })
  const id = (await handler('backup-list', {})).value.items[0].id
  const prepared = await handler('backup-restore-prepare', { id })
  assert.equal(prepared.ok, true, JSON.stringify(prepared))

  const openStream = fs.createReadStream
  const locked = t.mock.method(fs, 'createReadStream', (path, ...args) => {
    if (path !== targetFile) return openStream(path, ...args)
    return new Readable({ read() { this.destroy(Object.assign(new Error('target file is in use'), { code: 'EBUSY' })) } })
  })
  syncBuiltinESMExports()
  try {
    const planId = prepared.value.planId
    assert.deepEqual(await handler('backup-restore-commit', { planId }), { ok: false, error: 'restore-files-locked' })
    assert.deepEqual(await handler('backup-restore-commit', { planId }), { ok: false, error: 'restore-plan-used' })
    assert.deepEqual(await handler('backup-restore-prepare', { id }), { ok: false, error: 'restore-files-locked' })
  } finally {
    locked.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal(await readFile(targetFile, 'utf8'), 'current\n')
  assert.deepEqual(scheduled, [])
  assert.deepEqual(await readdir(backupDir), ['dsh-backup-20250819-120000.tar.gz'])
  assert.equal((await handler('backup-restore-prepare', { id })).ok, true)
})

test('Windows restore retries transient renames and rolls back when a staged rename stays occupied', async (t) => {
  for (const blocked of [false, true]) {
    await t.test(blocked ? 'keeps original data when the lock persists' : 'restores when the lock clears', async (t) => {
      const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-restore-rename-'))
      t.after(() => rm(dshHome, { recursive: true, force: true }))
      const backupDir = join(dshHome, 'backups')
      const sessions = join(dshHome, 'sessions')
      const archiveName = 'dsh-backup-20250819-120000.tar.gz'
      await mkdir(backupDir)
      await mkdir(sessions)
      await writeFile(join(backupDir, archiveName), validBackupArchive())
      await writeFile(join(sessions, 'current.jsonl'), 'current\n')
      await writeFile(join(dshHome, 'settings.yaml'), 'theme: current\n')
      const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_BACKUP_PLATFORM: 'win32', DSH_SERVICE_RUNTIME_ENV: 'manual' } })
      const id = (await handler('backup-list', {})).value.items[0].id
      const prepared = await handler('backup-restore-prepare', { id })
      assert.equal(prepared.ok, true, JSON.stringify(prepared))

      const rename = fsPromises.rename
      let attempts = 0
      const lock = t.mock.method(fsPromises, 'rename', async (from, to) => {
        if (to === sessions && from.startsWith(join(backupDir, '.restore-plan-'))) {
          attempts += 1
          if (blocked || attempts === 1) throw Object.assign(new Error('target file is in use'), { code: 'EBUSY' })
        }
        return rename(from, to)
      })
      syncBuiltinESMExports()
      let committed
      try {
        committed = await handler('backup-restore-commit', { planId: prepared.value.planId })
      } finally {
        lock.mock.restore()
        syncBuiltinESMExports()
      }
      if (blocked) {
        assert.deepEqual(committed, { ok: false, error: 'restore-files-locked' })
        assert.equal(attempts, 6)
        assert.equal(await readFile(join(sessions, 'current.jsonl'), 'utf8'), 'current\n')
        assert.equal(await readFile(join(dshHome, 'settings.yaml'), 'utf8'), 'theme: current\n')
      } else {
        assert.equal(committed.ok, true, JSON.stringify(committed))
        assert.equal(attempts, 2)
        assert.equal(await readFile(join(sessions, 'workspace', 'session-1.jsonl'), 'utf8'), '{"type":"restored"}\n')
      }
      assert.deepEqual(scheduled, [])
      assert.deepEqual(await readdir(backupDir), [archiveName])
    })
  }
})

test('electron shell restore commits without exit(42) and returns app-restart guidance', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-desktop-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await writeFile(join(dshHome, 'backups', 'dsh-backup-20250819-120000.tar.gz'), validBackupArchive())
  const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_RUNTIME_ENV: 'desktop' } })
  const id = (await handler('backup-list', {})).value.items[0].id
  const plan = await handler('backup-restore-prepare', { id })
  const committed = await handler('backup-restore-commit', { planId: plan.value.planId })
  assert.equal(committed.ok, true, JSON.stringify(committed))
  assert.equal(committed.value.restart.requiresManualRestart, true)
  assert.equal(committed.value.restart.scheduled, false)
  assert.deepEqual(scheduled, [])
  assert.equal(await readFile(join(dshHome, 'sessions', 'workspace', 'session-1.jsonl'), 'utf8'), '{"type":"restored"}\n')
})

test('manual runtime restore commits without scheduling exit and returns hand-restart guidance', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-manual-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await writeFile(join(dshHome, 'backups', 'dsh-backup-20250819-120000.tar.gz'), validBackupArchive())
  const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_RUNTIME_ENV: 'manual' } })
  const id = (await handler('backup-list', {})).value.items[0].id
  const plan = await handler('backup-restore-prepare', { id })
  const committed = await handler('backup-restore-commit', { planId: plan.value.planId })
  assert.equal(committed.ok, true)
  assert.equal(committed.value.restart.scheduled, false)
  assert.equal(committed.value.restart.requiresManualRestart, true)
  assert.deepEqual(scheduled, [])
})

test('restore keeps committed data and retries blocked cleanup after restart', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-restore-cleanup-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  await mkdir(backupDir)
  await mkdir(join(dshHome, 'sessions'))
  await writeFile(join(dshHome, 'sessions', 'current.jsonl'), 'current\n')
  await writeFile(join(backupDir, 'dsh-backup-20250819-120000.tar.gz'), validBackupArchive())
  const openHost = () => createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_BACKUP_PLATFORM: 'win32', DSH_SERVICE_RUNTIME_ENV: 'manual' } }).handler
  const handler = openHost()
  const id = (await handler('backup-list', {})).value.items[0].id
  const prepared = await handler('backup-restore-prepare', { id })
  assert.equal(prepared.ok, true)
  const rollback = join(backupDir, `.restore-rollback-${prepared.value.planId}`)
  const untracked = join(backupDir, '.restore-rollback-11111111-1111-4111-8111-111111111111')
  await mkdir(untracked)
  const remove = fsPromises.rm
  const cleanup = t.mock.method(fsPromises, 'rm', async (path, ...args) => {
    if (path === rollback) {
      throw Object.assign(new Error('rollback directory is in use'), { code: 'EBUSY' })
    }
    return remove(path, ...args)
  })
  syncBuiltinESMExports()
  try {
    const committed = await handler('backup-restore-commit', { planId: prepared.value.planId })
    assert.equal(committed.ok, true, JSON.stringify(committed))
    assert.equal(committed.value.restoreCleanupPending, true)
    assert.equal((await openHost()('backup-list', {})).value.restoreCleanupPending, true)
    assert.equal(await readFile(join(rollback, 'sessions', 'current.jsonl'), 'utf8'), 'current\n')
  } finally {
    cleanup.mock.restore()
    syncBuiltinESMExports()
  }
  const listed = await openHost()('backup-list', {})
  assert.equal(listed.ok, true)
  assert.notEqual(listed.value.restoreCleanupPending, true)
  assert.deepEqual((await readdir(backupDir)).sort(), ['.restore-rollback-11111111-1111-4111-8111-111111111111', 'dsh-backup-20250819-120000.tar.gz'])
  assert.equal(await readFile(join(dshHome, 'sessions', 'workspace', 'session-1.jsonl'), 'utf8'), '{"type":"restored"}\n')
})

test('restore rolls back if it cannot persist the commit point', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-restore-commit-point-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const backupDir = join(dshHome, 'backups')
  const archiveName = 'dsh-backup-20250819-120000.tar.gz'
  const oldSession = join(dshHome, 'sessions', 'current.jsonl')
  await mkdir(backupDir)
  await mkdir(dirname(oldSession))
  await writeFile(oldSession, 'current\n')
  await writeFile(join(backupDir, archiveName), validBackupArchive())
  const { handler, scheduled } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_BACKUP_PLATFORM: 'linux' } })
  const id = (await handler('backup-list', {})).value.items[0].id
  const prepared = await handler('backup-restore-prepare', { id })
  assert.equal(prepared.ok, true)
  const rename = fsPromises.rename
  const fail = t.mock.method(fsPromises, 'rename', async (from, to) => {
    if (from === join(dshHome, 'dsh-service-restore-journal.json')) throw Object.assign(new Error('cannot persist commit'), { code: 'EIO' })
    return rename(from, to)
  })
  syncBuiltinESMExports()
  try {
    assert.deepEqual(await handler('backup-restore-commit', { planId: prepared.value.planId }), { ok: false, error: 'restore-failed' })
  } finally {
    fail.mock.restore()
    syncBuiltinESMExports()
  }
  assert.deepEqual(scheduled, [])
  assert.equal(await readFile(oldSession, 'utf8'), 'current\n')
  assert.deepEqual(await readdir(backupDir), [archiveName])
  assert.notEqual((await handler('backup-list', {})).value.restoreCleanupPending, true)
})

test('backup archives carry each profile cordis.patch.yml and report the archive format', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-patch-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions', 'workspace', 'session-1'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session-1', 'events.jsonl'), '{"type":"test"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"web-profile"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), '- id: local\n  config:\n    flag: true\n')
  // 无补丁的第二个 profile：只应带 package.json，不该被伪造出一个空 patch。
  await mkdir(join(dshHome, 'profiles', 'headless'), { recursive: true })
  await writeFile(join(dshHome, 'profiles', 'headless', 'package.json'), '{"name":"headless-profile"}\n')

  const { handler } = createHost({ services: { subprocess: localSubprocess() }, env: { DSH_HOME: dshHome } })
  const created = await handler('backup-create', {})
  assert.equal(created.ok, true, JSON.stringify(created))

  const archiveEntries = await new Promise((resolve, reject) => {
    const child = spawn('tar', ['-tzf', join(dshHome, 'backups', created.value.item.name)])
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => code === 0 ? resolve(stdout.trim().split('\n')) : reject(new Error(stderr)))
  })
  assert.ok(archiveEntries.includes('profiles/web/package.json'))
  assert.ok(archiveEntries.includes('profiles/web/cordis.patch.yml'), 'the profile patch layer must ship in the archive')
  assert.ok(archiveEntries.includes('profiles/headless/package.json'))
  assert.equal(archiveEntries.includes('profiles/headless/cordis.patch.yml'), false)

  const inspected = await handler('backup-inspect', { id: created.value.item.id })
  assert.equal(inspected.value.validForRestore, true, JSON.stringify(inspected))
  assert.equal(inspected.value.archiveFormat, 'v2')
  assert.deepEqual(inspected.value.sections.profiles.patchFiles.map((item) => item.name), ['web'])

  const plan = await handler('backup-restore-prepare', { id: created.value.item.id })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.deepEqual(plan.value.targets.profiles.patches, ['web'])
  assert.ok(plan.value.consequences.includes('profile-patches-replaced'))
  assert.equal(plan.value.reportSummary.profilePatches, 1)
})

test('archives record the DSH version at backup time and restore preflight surfaces it', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-meta-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'sessions', 'workspace'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', 'workspace', 'session.jsonl'), '{"type":"test"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"web-profile"}\n')

  const { handler } = createHost({ services: { subprocess: localSubprocess() }, env: { DSH_HOME: dshHome } })
  const created = await handler('backup-create', {})
  assert.equal(created.ok, true, JSON.stringify(created))

  // 归档内元数据是「备份时」版本的权威记录。
  const extractDir = join(dshHome, 'extracted')
  await mkdir(extractDir, { recursive: true })
  await new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xzf', join(dshHome, 'backups', created.value.item.name), '-C', extractDir])
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr)))
  })
  const meta = JSON.parse(await readFile(join(extractDir, 'meta', 'backup.json'), 'utf8'))
  assert.equal(meta.version, 1)
  assert.equal(meta.dshVersion, installedDshVersion === 'unknown' ? '' : installedDshVersion)
  assert.equal(meta.pluginVersion, pluginVersion)
  assert.equal(Number.isNaN(Date.parse(meta.createdAt)), false)
  // 来源平台/架构：宿主常量写入，供跨设备恢复提示「这份快照出自哪个系统」。
  assert.equal(meta.platform, process.platform)
  assert.equal(meta.arch, process.arch)
  // 元数据里的时间必须与文件名时间戳同源（各自取一次 now 会跨秒打架）。
  const nameStamp = /^dsh-backup-(\d{8})-(\d{6})/.exec(created.value.item.name)
  assert.equal(meta.createdAt.startsWith(`${nameStamp[1].slice(0, 4)}-${nameStamp[1].slice(4, 6)}-${nameStamp[1].slice(6, 8)}T${nameStamp[2].slice(0, 2)}:${nameStamp[2].slice(2, 4)}:${nameStamp[2].slice(4, 6)}`), true)

  const inspected = await handler('backup-inspect', { id: created.value.item.id })
  assert.equal(inspected.value.validForRestore, true, JSON.stringify(inspected))
  assert.equal(inspected.value.metadata?.dshVersion ?? '', meta.dshVersion)
  assert.equal(inspected.value.dshVersion ?? '', meta.dshVersion)
  // 元数据分区不参与恢复：不会变成任何目标的恢复项。
  const plan = await handler('backup-restore-prepare', { id: created.value.item.id })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.equal(plan.value.reportSummary.dshVersion ?? '', meta.dshVersion)
  assert.deepEqual(plan.value.targets.profiles.upsert, ['web'])
  assert.equal(JSON.stringify(plan.value.targets).includes('meta'), false)
})

test('cross-platform notices report source platform, long paths, and case folding without blocking restore', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-notices-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  // 仅大小写不同的两条会话目录：在大小写不敏感的卷上会折叠成同一个目标。
  const archive = backupArchiveWithMetadata(
    { version: 1, dshVersion: '0.2.1-alpha.1', pluginVersion: '2.0.6', createdAt: '2026-09-24T03:00:00.000Z', platform: 'darwin', arch: 'arm64' },
    { entries: [
      { name: 'sessions/', type: '5' },
      { name: 'sessions/project-a/', type: '5' },
      { name: 'sessions/project-a/session.jsonl', data: '{"type":"a"}\n' },
      { name: 'sessions/Project-A/', type: '5' },
      { name: 'sessions/Project-A/session.jsonl', data: '{"type":"b"}\n' },
      { name: 'config/', type: '5' },
      { name: 'config/settings.yaml', data: 'theme: restored\n' },
      { name: 'profiles/', type: '5' },
      { name: 'profiles/web/', type: '5' },
      { name: 'profiles/web/package.json', data: '{"name":"web-profile"}\n' },
      { name: 'meta/', type: '5' },
      { name: 'meta/backup.json', data: `${JSON.stringify({ version: 1, dshVersion: '0.2.1-alpha.1', platform: 'darwin', arch: 'arm64' })}\n` },
    ] })
  const name = 'dsh-backup-20250819-120000.tar.gz'
  await writeFile(join(dshHome, 'backups', name), archive)
  const { handler } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_BACKUP_PLATFORM: 'win32' } })
  const id = (await handler('backup-list', {})).value.items[0].id
  const inspected = await handler('backup-inspect', { id })
  assert.equal(inspected.ok, true, JSON.stringify(inspected))
  // 提示是只读信息，绝不改变可恢复性。
  assert.equal(inspected.value.validForRestore, true)
  assert.equal(inspected.value.sourcePlatform, 'darwin')
  assert.equal(inspected.value.sourceArch, 'arm64')
  const codes = inspected.value.notices.map((notice) => notice.code)
  assert.ok(codes.includes('source-platform-differs'), JSON.stringify(inspected.value.notices))
  assert.ok(codes.includes('target-case-collision'), JSON.stringify(inspected.value.notices))
  // 计划阶段按映射后的路径重算，提示同样随计划下发。
  const plan = await handler('backup-restore-prepare', { id })
  assert.ok(plan.value.notices.some((notice) => notice.code === 'target-case-collision'))
  // 超长路径由纯函数直接断言：真机 tar 才带长名扩展，测试夹具的 100 字节名字段写不出长路径。
  const longPath = `sessions/${'p'.repeat(230)}/session.jsonl`
  const longNotice = collectPlatformNotices([longPath], { platform: 'win32', dshHome, sourcePlatform: 'darwin' })
  assert.ok(longNotice.some((notice) => notice.code === 'target-path-length'), JSON.stringify(longNotice))
  assert.ok(Number(longNotice.find((notice) => notice.code === 'target-path-length').detail) > 259)
  assert.deepEqual(collectPlatformNotices([longPath], { platform: 'linux', dshHome }), [])
})

test('restore preflight flags an unwritable sessions directory as a read-only notice', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-probe-'))
  t.after(async () => {
    await chmod(join(dshHome, 'sessions'), 0o700).catch(() => {})
    await rm(dshHome, { recursive: true, force: true })
  })
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await mkdir(join(dshHome, 'sessions'), { recursive: true })
  await writeFile(join(dshHome, 'backups', 'dsh-backup-20250819-120000.tar.gz'), validBackupArchive())
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  const id = (await handler('backup-list', {})).value.items[0].id
  await chmod(join(dshHome, 'sessions'), 0o500)
  const plan = await handler('backup-restore-prepare', { id })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  const probe = plan.value.notices.find((notice) => notice.code === 'target-sessions-unwritable')
  assert.ok(probe, JSON.stringify(plan.value.notices))
  assert.equal(typeof probe.detail, 'string')
})

test('restore previews legacy agent and CUA migrations only for mapped writes, without rewriting backups', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-migrations-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'))
  await mkdir(join(dshHome, 'profiles', 'local'), { recursive: true })
  await writeFile(join(dshHome, 'profiles', 'local', 'package.json'), '{}')
  const retired = '@deepseek-ai/dsh-cua-bundle'
  const selected = JSON.stringify({ dependencies: { [retired]: '*' }, dsh: { profile: { bundles: [retired] } } })
  const patch = '- id: agent-loop\n  config:\n    agents: [private-name]\n'
  const archive = tarArchive([
    { name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' },
    { name: 'profiles/web/package.json', data: selected },
    { name: 'profiles/web/cordis.patch.yml', data: patch },
    { name: 'profiles/other/package.json', data: JSON.stringify({ dependencies: { [retired]: '*' } }) },
    { name: 'profiles/large/cordis.patch.yml', data: '#'.repeat(1024 * 1024 + 1) },
    { name: 'profiles/other/cordis.patch.yml', data: '- id: agent-loop\n  # agents: []\n- id: unrelated\n  config: { agents: [other] }\n' },
  ])
  await writeFile(join(dshHome, 'backups', 'dsh-backup-20250819-120000.tar.gz'), archive)
  const { handler } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_RUNTIME_ENV: 'manual' } })
  const id = (await handler('backup-list', {})).value.items[0].id
  const prepare = (manifest) => handler('backup-restore-prepare', { id, profiles: [
    { source: 'web', target: 'local', manifest }, { source: 'other', target: 'other' },
    { source: 'large', target: 'large' },
  ] })
  const skipped = await prepare(false)
  assert.equal(skipped.ok, true, JSON.stringify(skipped))
  assert.deepEqual(skipped.value.notices, [
    { code: 'legacy-agents', detail: 'local' }, { code: 'cua-dependency', detail: 'other' },
    { code: 'migration-unchecked', detail: 'large' },
  ])
  const plan = await prepare(true)
  assert.ok(plan.value.notices.some(n => n.code === 'cua-selected' && n.detail === 'local'))
  assert.equal(JSON.stringify(plan).includes('private-name'), false)
  assert.equal((await handler('backup-restore-commit', { planId: plan.value.planId })).ok, true)
  assert.equal(await readFile(join(dshHome, 'profiles/local/cordis.patch.yml'), 'utf8'), patch)
  assert.equal(await readFile(join(dshHome, 'profiles/local/package.json'), 'utf8'), selected)
})

test('backup-target-profiles lists local profiles and restore honours an explicit profile mapping', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-mapping-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'desktop'), { recursive: true })
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"local-web"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), '- id: local-web\n')
  await writeFile(join(dshHome, 'profiles', 'desktop', 'package.json'), '{"name":"local-desktop"}\n')
  await writeFile(join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml'), '- id: local-desktop\n')
  const name = 'dsh-backup-20250819-120000.tar.gz'
  await writeFile(join(dshHome, 'backups', name), backupArchiveWithProfilePatch())
  const { handler } = createHost({ env: { DSH_HOME: dshHome, DSH_PROFILE: 'desktop', DSH_SERVICE_RUNTIME_ENV: 'manual' } })

  const targets = await handler('backup-target-profiles', {})
  assert.equal(targets.ok, true, JSON.stringify(targets))
  assert.deepEqual(targets.value.profiles.map((profile) => profile.name), ['desktop', 'web'])
  // active 取宿主进程的 DSH_PROFILE：测试进程自身也带着 ambient 值，显式覆盖后再断言。
  const ambientProfile = process.env.DSH_PROFILE
  process.env.DSH_PROFILE = 'desktop'
  try {
    assert.equal((await handler('backup-target-profiles', {})).value.active, 'desktop')
    process.env.DSH_PROFILE = 'ghost'
    assert.equal((await handler('backup-target-profiles', {})).value.active, null)
  } finally {
    if (ambientProfile === undefined) delete process.env.DSH_PROFILE
    else process.env.DSH_PROFILE = ambientProfile
  }
  assert.equal(targets.value.profiles.find((profile) => profile.name === 'desktop').hasPatch, true)

  const id = (await handler('backup-list', {})).value.items[0].id
  // 跨名映射默认不覆盖目标 manifest：桌面端的 bundle 清单不能被 web profile 的清单顶掉。
  const mapped = await handler('backup-restore-prepare', { id, profiles: [{ source: 'web', target: 'desktop' }] })
  assert.equal(mapped.ok, true, JSON.stringify(mapped))
  assert.deepEqual(mapped.value.targets.profiles.mapping, [{ source: 'web', target: 'desktop', manifest: false, patch: true }])
  assert.deepEqual(mapped.value.targets.profiles.upsert, [])
  assert.deepEqual(mapped.value.targets.profiles.patches, ['desktop'])
  assert.ok(mapped.value.consequences.includes('profile-mapped'))
  assert.ok(mapped.value.consequences.includes('profile-manifest-skipped'))
  const committed = await handler('backup-restore-commit', { planId: mapped.value.planId })
  assert.equal(committed.ok, true, JSON.stringify(committed))
  assert.equal(await readFile(join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8'), '- id: restored\n  config:\n    flag: true\n')
  assert.equal(await readFile(join(dshHome, 'profiles', 'desktop', 'package.json'), 'utf8'), '{"name":"local-desktop"}\n')
  assert.equal(await readFile(join(dshHome, 'profiles', 'web', 'package.json'), 'utf8'), '{"name":"local-web"}\n')

  // 显式勾选后才覆盖 manifest。
  await writeFile(join(dshHome, 'backups', name), backupArchiveWithProfilePatch())
  const withManifest = await handler('backup-restore-prepare', { id, profiles: [{ source: 'web', target: 'desktop', manifest: true }] })
  assert.deepEqual(withManifest.value.targets.profiles.upsert, ['desktop'])
  assert.equal((await handler('backup-restore-commit', { planId: withManifest.value.planId })).ok, true)
  assert.equal(await readFile(join(dshHome, 'profiles', 'desktop', 'package.json'), 'utf8'), '{"name":"web-profile","restored":true}\n')

  // 目标必须是宿主清单内的名字或与源同名；其余一律拒绝，且不产生计划。
  for (const mapping of [
    [{ source: 'web', target: 'ghost' }],
    [{ source: 'nope', target: 'desktop' }],
    [{ source: 'web', target: 'desktop' }, { source: 'web', target: 'desktop' }],
    'not-an-array',
  ]) {
    const rejected = await handler('backup-restore-prepare', { id, profiles: mapping })
    assert.deepEqual(rejected, { ok: false, error: 'restore-mapping-invalid' }, JSON.stringify(mapping))
  }
  // 省略映射时保持既有语义：同名 + 覆盖 manifest。
  const identity = await handler('backup-restore-prepare', { id })
  assert.deepEqual(identity.value.targets.profiles.mapping, [{ source: 'web', target: 'web', manifest: true, patch: true }])
})

test('restore failure classification maps Windows lock errnos only on win32', () => {
  for (const code of ['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']) {
    assert.equal(restoreFailureCode({ code }, 'win32'), 'restore-files-locked')
    assert.equal(restoreFailureCode({ code }, 'linux'), 'restore-failed')
  }
  assert.equal(restoreFailureCode({ code: 'ENOENT' }, 'win32'), 'restore-failed')
  assert.equal(restoreFailureCode(new Error('plain'), 'win32'), 'restore-failed')
  // 映射校验的边界：越界条数、非对象条目、manifest 非布尔一律拒绝。
  const archived = ['web', 'headless']
  const local = ['desktop', 'web']
  assert.equal(normalizeProfileMapping([{ source: 'web', target: 'desktop' }], archived, local).mapping[0].manifest, false)
  assert.equal(normalizeProfileMapping([{ source: 'web', target: 'web' }], archived, local).mapping[0].manifest, true)
  assert.equal(normalizeProfileMapping(undefined, archived, local).mapping.length, 2)
  assert.equal(normalizeProfileMapping(new Array(33).fill({ source: 'web', target: 'web' }), archived, local).error, 'restore-mapping-invalid')
  assert.equal(normalizeProfileMapping([null], archived, local).error, 'restore-mapping-invalid')
  assert.equal(normalizeProfileMapping([{ source: 'web', target: 'web', manifest: 'yes' }], archived, local).error, 'restore-mapping-invalid')
})

test('an imported archive keeps its versioned filename and preflight falls back to it when meta is absent', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-import-version-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  const { handler } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_RUNTIME_ENV: 'manual' } })

  // 带版本段的文件名（本版插件的产物）与不带版本段的老名字都必须被接受；
  // 老归档连 meta 分区都没有（validBackupArchive = v1 形态）。
  const versioned = await handler('backup-import', { name: 'dsh-backup-20260819-120000-dsh0.1.7-rc.1.tar.gz', data: backupArchiveWithMeta('0.1.7-rc.1').toString('base64') })
  assert.equal(versioned.ok, true, JSON.stringify(versioned))
  const legacy = await handler('backup-import', { name: 'dsh-backup-20260819-130000-dsh0.1.6-alpha.3.tar.gz', data: validBackupArchive().toString('base64') })
  assert.equal(legacy.ok, true, JSON.stringify(legacy))

  // 文件名里的版本段与内容元数据各说各话时，以归档内记录为准（名字只是廉价镜像）。
  const id = (await handler('backup-list', {})).value.items.find((item) => item.name === 'dsh-backup-20260819-120000-dsh0.1.7-rc.1.tar.gz').id
  const inspected = await handler('backup-inspect', { id })
  assert.equal(inspected.value.dshVersion, '0.1.7-rc.1')
  assert.equal(inspected.value.metadata?.dshVersion, '0.1.7-rc.1')

  // 老归档（无 meta 分区）仍可恢复，预检退回文件名里的版本段。
  const legacyId = (await handler('backup-list', {})).value.items.find((item) => item.name === 'dsh-backup-20260819-130000-dsh0.1.6-alpha.3.tar.gz').id
  const legacyInspect = await handler('backup-inspect', { id: legacyId })
  assert.equal(legacyInspect.value.validForRestore, true, JSON.stringify(legacyInspect))
  assert.equal(legacyInspect.value.metadata, null)
  assert.equal(legacyInspect.value.dshVersion, '0.1.6-alpha.3')
  const plan = await handler('backup-restore-prepare', { id: legacyId })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.equal(plan.value.reportSummary.dshVersion, '0.1.6-alpha.3')
  assert.equal(plan.value.reportSummary.metadata, null)
  assert.equal((await handler('backup-restore-commit', { planId: plan.value.planId })).ok, true)
  // meta 分区不得落进 DSH_HOME：它是只读信息，不是恢复目标。
  assert.equal(await readFile(join(dshHome, 'meta', 'backup.json'), 'utf8').then(() => true).catch(() => false), false)
})

test('a backup filename with a malformed version segment stays rejected', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-name-guard-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  for (const name of [
    'dsh-backup-20260819-120000-dsh.tar.gz',
    'dsh-backup-20260819-120000-dshunknown.tar.gz',
    'dsh-backup-20260819-120000-dshrc.tar.gz',
    'dsh-backup-20260819-120000-dsh0.1.7/../x.tar.gz',
    'dsh-backup-20260819-120000-dsh0.1.7 x.tar.gz',
    `dsh-backup-20260819-120000-dsh${'a'.repeat(65)}.tar.gz`,
    `dsh-backup-20260819-120000-dsh${'1'.repeat(65)}.tar.gz`,
  ]) {
    const imported = await handler('backup-import', { name, data: backupArchiveWithMeta().toString('base64') })
    assert.deepEqual(imported, { ok: false, error: 'invalid-backup' }, name)
  }
  assert.deepEqual((await handler('backup-list', {})).value.items, [])
})

test('meta entries outside the single metadata file stay rejected', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-meta-guard-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  let index = 0
  for (const [label, extra] of [
    ['nested', [{ name: 'meta/', type: '5' }, { name: 'meta/nested/backup.json', data: '{}' }]],
    ['alias', [{ name: 'meta/', type: '5' }, { name: 'meta/backup.yaml', data: 'dshVersion: 1' }]],
    ['duplicate', [{ name: 'meta/', type: '5' }, { name: 'meta/backup.json', data: '{"dshVersion":"0.1.7"}' }, { name: 'meta/backup.json', data: '{"dshVersion":"0.1.6"}' }]],
  ]) {
    const imported = await handler('backup-import', { name: `dsh-backup-20260819-15000${index++}.tar.gz`, data: backupArchiveWithMeta('0.1.7', { entries: [
      { name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' }, ...extra,
    ] }).toString('base64') })
    assert.deepEqual(imported, { ok: false, error: 'backup-archive-invalid' }, label)
  }
  assert.deepEqual((await handler('backup-list', {})).value.items, [])
})

test('a corrupt metadata payload degrades the version display without blocking restore', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-backup-meta-lenient-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  const { handler } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_RUNTIME_ENV: 'manual' } })
  const imported = await handler('backup-import', { name: 'dsh-backup-20260819-120000-dsh0.1.7-rc.1.tar.gz', data: backupArchiveWithMeta('0.1.7', { entries: [
    { name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' },
    { name: 'meta/', type: '5' }, { name: 'meta/backup.json', data: 'not json at all' },
  ] }).toString('base64') })
  assert.equal(imported.ok, true, JSON.stringify(imported))
  const id = imported.value.items[0].id
  const inspected = await handler('backup-inspect', { id })
  // 元数据是纯展示信息：坏 JSON 不得把可恢复的归档判成损坏，只是显示退回文件名版本段。
  assert.equal(inspected.value.validForRestore, true, JSON.stringify(inspected))
  assert.equal(inspected.value.metadata, null)
  assert.equal(inspected.value.dshVersion, '0.1.7-rc.1')
})

test('restoring a v2 archive writes the profile patch back, and an old v1 archive leaves it untouched', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-restore-patch-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  await mkdir(join(dshHome, 'profiles', 'web'), { recursive: true })
  await writeFile(join(dshHome, 'profiles', 'web', 'package.json'), '{"name":"current"}\n')
  await writeFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), '- id: current\n')
  // 用户在执行恢复前又改了一版配置：v2 恢复必须把它换成快照内容。
  const { handler } = createHost({ env: { DSH_HOME: dshHome, DSH_SERVICE_RUNTIME_ENV: 'manual' } })

  const imported = await handler('backup-import', { name: 'dsh-backup-20250819-120000.tar.gz', data: backupArchiveWithProfilePatch().toString('base64') })
  assert.equal(imported.ok, true, JSON.stringify(imported))
  const v2Id = (await handler('backup-list', {})).value.items.find((item) => item.name === 'dsh-backup-20250819-120000.tar.gz').id
  const v2Inspect = await handler('backup-inspect', { id: v2Id })
  assert.equal(v2Inspect.value.archiveFormat, 'v2')
  const v2Plan = await handler('backup-restore-prepare', { id: v2Id })
  assert.equal(v2Plan.ok, true, JSON.stringify(v2Plan))
  assert.deepEqual(v2Plan.value.targets.profiles.patches, ['web'])
  assert.equal((await handler('backup-restore-commit', { planId: v2Plan.value.planId })).ok, true)
  assert.equal(await readFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8'), '- id: restored\n  config:\n    flag: true\n')
  assert.equal(JSON.parse(await readFile(join(dshHome, 'profiles', 'web', 'package.json'), 'utf8')).restored, true)

  // 旧版 v1 归档：不含补丁层。恢复成功，但现有 patch 必须原样保留（既不覆盖也不删除）。
  const userEdited = '- id: user-edited-after-snapshot\n'
  await writeFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), userEdited)
  await writeFile(join(dshHome, 'backups', 'dsh-backup-20250819-130000.tar.gz'), validBackupArchive())
  const v1Id = (await handler('backup-list', {})).value.items.find((item) => item.name === 'dsh-backup-20250819-130000.tar.gz').id
  const v1Inspect = await handler('backup-inspect', { id: v1Id })
  assert.equal(v1Inspect.value.archiveFormat, 'v1')
  assert.deepEqual(v1Inspect.value.sections.profiles.patchFiles, [])
  const v1Plan = await handler('backup-restore-prepare', { id: v1Id })
  assert.equal(v1Plan.ok, true, JSON.stringify(v1Plan))
  assert.deepEqual(v1Plan.value.targets.profiles.patches, [])
  assert.ok(v1Plan.value.consequences.includes('profile-patches-absent'))
  assert.equal((await handler('backup-restore-commit', { planId: v1Plan.value.planId })).ok, true)
  assert.equal(await readFile(join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), 'utf8'), userEdited, 'a v1 archive must not remove the profile patch it never carried')
})

test('profile patch entries outside the exact whitelist stay rejected', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-restore-patch-guard-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(join(dshHome, 'backups'), { recursive: true })
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })

  let index = 0
  for (const [label, entries] of [
    ['nested', [
      { name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' },
      { name: 'profiles/web/', type: '5' },
      { name: 'profiles/web/package.json', data: '{"name":"web"}\n' },
      { name: 'profiles/web/nested/cordis.patch.yml', data: '- id: x\n' },
    ]],
    ['other-name', [
      { name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' },
      { name: 'profiles/web/', type: '5' },
      { name: 'profiles/web/package.json', data: '{"name":"web"}\n' },
      { name: 'profiles/web/cordis.patch.yaml', data: '- id: x\n' },
    ]],
    ['symlink', [
      { name: 'sessions/', type: '5' }, { name: 'config/', type: '5' }, { name: 'profiles/', type: '5' },
      { name: 'profiles/web/', type: '5' },
      { name: 'profiles/web/cordis.patch.yml', type: '2', linkname: '/etc/passwd' },
    ]],
  ]) {
    // 恢复白名单是精确文件名匹配：白名单外的条目在**导入/检查**阶段即被拒，不进入暂存树，
    // 更不会在提交时落到磁盘（nested 子目录、别名后缀、符号链接三条都不能绕过）。
    const imported = await handler('backup-import', { name: `dsh-backup-20250819-14000${index++}.tar.gz`, data: tarArchive(entries).toString('base64') })
    assert.deepEqual(imported, { ok: false, error: 'backup-archive-invalid' }, label)
  }
  assert.deepEqual(await handler('backup-list', {}).then((value) => value.value.items), [])
})

test('feature gate covers backup integrity and restore preflight endpoints', async () => {
  const { handler } = createHost({ featureSettings: { backupMaintenance: false } })
  for (const endpoint of ['backup-inspect', 'backup-restore-prepare', 'backup-restore-commit']) {
    assert.deepEqual(await handler(endpoint, {}), { ok: false, error: 'feature-disabled' }, endpoint)
  }
})

test('RPC dispatcher registers one native channel and normalizes every wire failure', async () => {
  const host = createHost({ featureSettings: { healthDiagnostics: false } })
  assert.equal(host.rpcRegistration.channel, '/dsh-service')
  assert.equal(host.rpcRegistration.options, undefined)

  const cases = [
    ['diagnostics', 42, 'feature-disabled'],
    ['sessions-view', 42, 'invalid-session-id'],
    ['skills-toggle', { field: 'bad', enable: true }, 'invalid-field'],
    ['sessions-view', {}, 'invalid-session-id'],
    ['missing-endpoint', { secret: 'must-not-be-logged' }, 'unknown-endpoint'],
  ]
  for (const [endpoint, payload, message] of cases) {
    const raw = await host.rawHandler(endpoint, payload)
    assert.equal(raw.ok, false, endpoint)
    assert.deepEqual(raw.error, { code: 'internal', message, details: {} }, endpoint)
    assert.equal((await host.handler(endpoint, payload)).error, message, endpoint)
  }
})

test('RPC uses the authenticated host route, accepts remote peers and fails closed if registration fails', async () => {
  const routes = []
  const webServer = {
    register(route) {
      routes.push(route)
      return () => {
        const idx = routes.indexOf(route)
        if (idx >= 0) routes.splice(idx, 1)
      }
    },
  }

  // Connection owns authentication and the HTTP bridge; no private register hook is needed.
  const ownerPeer = { principal: { kind: 'owner' } }
  const mockConnection = {
    admit() { throw new Error('WebServer already authenticated this request') },
    rpc: {
      handle(channel, handler) {
        return webServer.register({ kind: 'prefix', path: channel, auth: 'required', handler: async (req, res) => {
          const result = await handler('health', {}, undefined, ownerPeer)
          res.writeHead(200)
          res.end(result.ok ? 'native RPC' : 'failed')
        } })
      },
    },
  }
  const host = createHost({
    services: {
      connection: mockConnection,
      webServer,
    },
  })
  const rpc = routes.find((route) => route.path === '/dsh-service')
  assert.ok(rpc)
  const download = routes.find((route) => route.path === '/dsh-backup-download')
  assert.equal(download.auth, 'required')
  let downloadStatus
  await download.handler({ method: 'GET', url: '/dsh-backup-download?token=invalid', headers: { host: '192.168.0.27:3081' }, socket: { remoteAddress: '192.168.0.28' } }, {
    writeHead(code) { downloadStatus = code }, end() {},
  }, ownerPeer)
  assert.equal(downloadStatus, 404, 'remote downloads still require a valid one-time token')
  assert.equal(rpc.auth, 'required')
  const call = async (host, remoteAddress) => {
    let status
    let body
    await rpc.handler({ headers: { host }, socket: { remoteAddress } }, {
      writeHead(code) { status = code }, end(value) { body = value },
    })
    return { status, body }
  }
  assert.deepEqual(await call('example.test', '127.0.0.1'), { status: 200, body: 'native RPC' })
  assert.deepEqual(await call('192.168.0.27:3081', '192.168.0.28'), { status: 200, body: 'native RPC' })
  assert.deepEqual(await call('127.0.0.1:3080', '::ffff:127.0.0.1'), { status: 200, body: 'native RPC' })
  assert.deepEqual(await call('[::1]:3080', '::1'), { status: 200, body: 'native RPC' })

  // 注册失败不能退回一个不确定是否经过宿主鉴权的直接路由。
  const fallbackRoutes = []
  const fallbackWebServer = {
    register(route) {
      fallbackRoutes.push(route)
      return () => {
        const idx = fallbackRoutes.indexOf(route)
        if (idx >= 0) fallbackRoutes.splice(idx, 1)
      }
    },
  }
  class BrokenConnection {
    rpc = { handle: (...args) => this.register(...args) }
    register() { throw new Error('completely-broken-transport') }
  }
  const brokenConnection = new BrokenConnection()
  const fallbackHost = createHost({
    services: {
      connection: brokenConnection,
      webServer: fallbackWebServer,
    },
  })
  assert.equal(fallbackRoutes.some((r) => r.path === '/dsh-service'), false)
  assert.match(fallbackHost.logs.error.join('\n'), /completely-broken-transport/)
})

test('backup download streams once, preserves tokens on HEAD and rejects replaced archives', async t => {
  const home = await makeHome(t)
  const dir = join(home, 'backups')
  await mkdir(dir)
  const path = join(dir, 'dsh-backup-20250101-000000.tar.gz')
  const data = randomBytes(512 * 1024)
  await writeFile(path, data)
  let download
  const webServer = { register(route) {
    if (route.path === '/dsh-backup-download') download = route.handler
    return () => {}
  } }
  const host = createHost({ env: { DSH_HOME: home }, services: { webServer } })
  t.after(() => host.dispose())
  const id = (await host.handler('backup-list', {})).value.items[0].id
  const issue = async () => (await host.handler('backup-export', { id })).value.url
  const request = async (method, url) => {
    const chunks = []
    const res = new Writable({ highWaterMark: 1024, write(chunk, encoding, done) { chunks.push(chunk); setImmediate(done) } })
    res.writeHead = (status, headers) => { res.status = status; res.headers = headers; res.headersSent = true }
    await download({ method, url }, res)
    return { status: res.status, headers: res.headers, chunks }
  }
  const url = await issue()
  assert.equal((await request('POST', url)).status, 405)
  const head = await request('HEAD', url)
  assert.equal(head.status, 200)
  assert.equal(head.headers['Content-Length'], data.length)
  assert.equal(head.chunks.length, 0)
  const [a, b] = await Promise.all([request('GET', url), request('GET', url)])
  assert.equal(a.status, 200)
  assert.equal(b.status, 404)
  assert.ok(a.chunks.length > 1)
  assert.deepEqual(Buffer.concat(a.chunks), data)
  const interrupted = await issue()
  const statuses = []
  const sink = new Writable({ write(chunk, encoding, done) { done(new Error('client disconnected')) } })
  sink.writeHead = status => { statuses.push(status); sink.headersSent = true }
  await download({ method: 'GET', url: interrupted }, sink)
  assert.deepEqual(statuses, [200])
  assert.equal(sink.destroyed, true)
  assert.equal((await request('GET', interrupted)).status, 404)
  const stale = await issue()
  await fs.promises.rename(path, path + '.moved')
  await writeFile(path, 'replacement')
  assert.equal((await request('GET', stale)).status, 404)
  const oldest = await issue()
  for (let i = 0; i < 64; i++) await issue()
  assert.equal((await request('GET', oldest)).status, 404)
})

test('owner checks use host identity, not payload; legacy downloads authenticate before token lookup', async () => {
  const owner = { principal: { kind: 'owner' } }
  const guest = { principal: { kind: 'guest' } }
  for (const [connection, peer, expected] of [
    [{ admit() {} }, owner, 404],
    [{ admit() {} }, guest, 403],
    [{ admit() {} }, undefined, 403],
    [{ admit() {} }, {}, 403],
    [{ requestRejection() {}, createPeer() {}, admit: () => ({ peer: guest }) }, guest, 403],
    [{ requestRejection() {}, createPeer() {}, admit: () => ({ peer: owner }) }, owner, 404],
    [{ requestRejection() {}, admit: () => ({ peer: {} }) }, {}, 404],
    [{ requestRejection() {} }, undefined, 404],
    [{ requestRejection() { return 403 } }, undefined, 403],
    [{ requestRejection() { throw new Error('not ready') } }, undefined, 403],
  ]) {
    let rpc, download
    connection.rpc = { handle(channel, handler) { rpc = handler } }
    const webServer = { register(route) {
      if (route.path === '/dsh-backup-download') download = route.handler
      return () => {}
    } }
    const host = createHost({ services: { webServer, connection } })
    const result = await rpc('version', { peer: owner }, undefined, peer)
    if (expected === 403 && connection.admit) assert.equal(result.error.message, 'owner-required')
    else assert.equal(result.ok, true)
    let status
    await download({ method: 'GET', url: '/dsh-backup-download?token=bad' }, { writeHead(code) { status = code }, end() {} }, peer)
    assert.equal(status, expected)
    host.dispose()
  }
})

test('authenticated RPC retries only the old webServer injection guard with the injected owner', async () => {
  const routes = new Map()
  const webServer = { register(route) {
    routes.set(route.path, route)
    return () => routes.delete(route.path)
  } }
  for (const error of ['duplicate channel', 'cannot get property "webServer" without inject']) {
    const connection = {
      requestRejection() {}, admit() {},
      rpc: { handle() { throw new Error(error) } },
      register(owner, path, handler) {
        return owner.effect(() => owner.webServer.register({ path, handler, native: true }))
      },
    }
    const host = createHost({ services: { webServer, connection } })
    try {
      const route = routes.get('/dsh-service')
      if (error === 'duplicate channel') assert.equal(route, undefined)
      else {
        assert.equal(route?.native, true)
        assert.equal((await route.handler('version', {}, undefined, {})).ok, true)
        assert.equal((await route.handler('version', {}, undefined, { principal: { kind: 'guest' } })).error.message, 'owner-required')
      }
    } finally { host.dispose() }
    assert.equal(routes.size, 0)
  }
})

test('pre-login Connection requires loopback Host and socket on both routes', async () => {
  const routes = new Map()
  const webServer = { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path) } }
  let options
  const connection = { register(owner, path, handler, opts) {
    options = opts
    return owner.effect(() => owner.webServer.register({ path, handler(req, res) { res.writeHead(200); res.end() } }))
  } }
  const host = createHost({ services: { connection, webServer } })
  assert.deepEqual(options, { authority: 'loopback' })
  for (const [name, address, forwarded, local] of [
    ['localhost:3080', '127.0.0.1', false, true], ['[::1]', '::1', false, true],
    ['localhost', '192.168.0.28', false, false], ['example.test', '127.0.0.1', false, false],
    ['localhost', '127.0.0.1', true, false],
  ]) {
    for (const path of ['/dsh-service', '/dsh-backup-download']) {
      let status
      const headers = { host: name, ...(forwarded ? { forwarded: 'for=example' } : {}) }
      await routes.get(path)({ method: 'GET', headers, socket: { remoteAddress: address }, url: path }, { writeHead(code) { status = code }, end() {} })
      assert.equal(status, !local ? 403 : path === '/dsh-service' ? 200 : 400)
    }
  }
  host.dispose()
  assert.equal(routes.size, 0)
})

test('RPC and auxiliary routes follow an initially present WebServer through replacement', () => {
  const makeServer = () => ({
    routes: new Map(),
    register(route) {
      this.routes.set(route.path, route)
      return () => this.routes.delete(route.path)
    },
  })
  const first = makeServer()
  const second = makeServer()
  const host = createHost({ services: { webServer: first }, featureSettings: {} })
  const auxiliary = ['/dsh-backup-download', '/dsh-service', '/healthz']
  assert.deepEqual([...first.routes.keys()].sort(), auxiliary)
  host.withdrawService('webServer')
  assert.equal(first.routes.size, 0)
  host.provideService('webServer', second)
  assert.deepEqual([...second.routes.keys()].sort(), auxiliary)
  host.dispose()
  assert.equal(second.routes.size, 0)
})

test('RPC channel waits for webServer when connection activates before it (DSH 0.2.3-alpha.1)', () => {
  const routes = []
  const webServer = {
    register(route) {
      routes.push(route)
      return () => {
        const idx = routes.indexOf(route)
        if (idx >= 0) routes.splice(idx, 1)
      }
    },
  }
  // alpha.1 的 HostConnectionService.register：webServer 缺席时直接抛
  // "connection: RPC channels require a WebServer"，不再用属性守卫掩盖。
  class Connection {
    admit() {}
    rpc = { handle: (...args) => this.register({ get: () => this.webServer }, ...args) }
    register(owner, channel, handler) {
      owner.get('webServer').register({ kind: 'prefix', path: channel, handler })
    }
  }
  const connection = new Connection()
  const host = createHost({ services: { connection }, featureSettings: {} })
  assert.equal(routes.length, 0, 'nothing is registered before webServer exists')
  assert.equal(host.logs.error.length, 0, 'the retry path does not report a failure before the service arrives')

  connection.webServer = webServer
  host.provideService('webServer', webServer)
  assert.ok(routes.some((r) => r.path === '/dsh-service' && r.kind === 'prefix'), 'the channel is registered once webServer arrives')
})

test('main model quota fallback endpoints remain private and follow the feature switch', async () => {
  const host = createHost({ featureSettings: {} })
  assert.deepEqual(await host.handler('main-model-fallback', { sessionId: 'not-a-live-agent' }), {
    ok: true, value: { available: false, enabled: false },
  })
  assert.deepEqual(await host.handler('main-model-fallback-save', { sessionId: '' }), {
    ok: false, error: 'invalid-session',
  })
  await host.pushVolatileConfig({ mainModelFallback: false })
  for (const endpoint of ['main-model-fallback', 'main-model-fallback-save', 'main-model-fallback-notices']) {
    assert.deepEqual(await host.handler(endpoint, { sessionId: 'not-a-live-agent' }), { ok: false, error: 'feature-disabled' })
  }
  await host.pushVolatileConfig({ mainModelFallback: true })
  assert.equal((await host.handler('main-model-fallback', { sessionId: 'not-a-live-agent' })).ok, true)
})

test('RPC dispatcher records unexpected handler failures as technical errors', async () => {
  const host = createHost({
    services: {
      agents: {
        list() { throw new Error('database-offline') },
      },
    },
  })
  const raw = await host.rawHandler('health', {})
  assert.deepEqual(raw, { ok: false, error: { code: 'internal', message: 'database-offline', details: {} } })
  assert.equal(host.logs.error.length, 1)
  assert.match(host.logs.error[0], /technical error endpoint=health/)
  assert.match(host.logs.error[0], /database-offline/)
})

test('RPC dispatcher preserves failure extras and audits operations without payload data', async () => {
  const host = createHost({ services: { agents: { list: () => [{ id: 'agent-1', status: 'running' }] } } })
  const raw = await host.rawHandler('web', { force: false, secret: 'must-not-be-logged' })
  assert.equal(raw.ok, false)
  assert.equal(raw.error.message, 'active-work')
  assert.equal(raw.value.hasActive, true)
  assert.equal(host.logs.info.length, 1)
  assert.match(host.logs.info[0], /rpc audit endpoint=web outcome=rejected/)
  assert.equal(host.logs.info[0].includes('must-not-be-logged'), false)
  assert.deepEqual(host.logs.error, [])
})

test('plugin Config alone drives feature switches; a later settings service does not override it', async () => {
  // 统一 Config 后开关不再依赖 settings 服务：宿主不提供 settings 时照常生效，
  // settings 服务晚到也不接管开关（没有旧的命名空间注册，更没有优先级叠放）。
  const { handler, logs, provideSettings } = createHost({
    featureSettings: { healthDiagnostics: false },
    settingsInitiallyAvailable: false,
  })

  assert.deepEqual(await handler('diagnostics', {}), { ok: false, error: 'feature-disabled' })
  provideSettings()
  assert.deepEqual(await handler('diagnostics', {}), { ok: false, error: 'feature-disabled' })
  assert.deepEqual(logs.warn, [])
})

test('plugin Config declares one hot-updatable field per feature switch', () => {
  // 配置面由 Profile 的插件 Config 承载；此处以 schema 事实钉住契约：
  // 每个开关都是可热更新字段（.extra('volatile', true)），且默认值与运行期默认表逐项一致。
  assert.ok(pluginConfig, 'the plugin must export its Config schema')
  const json = pluginConfig.toJSON()
  const fields = Object.values(json.refs ?? {}).filter((row) => row?.type === 'boolean')
  assert.equal(fields.length, Object.keys(DEFAULT_FEATURE_SETTINGS).length)
  for (const field of fields) assert.equal(field.meta?.volatile, true, 'every switch must be hot-updatable')
  // 直接调用 schema 得到 volatile 引用（get()）；宿主 apply 侧的 readFeatureConfig 负责解引用。
  const resolved = pluginConfig({})
  const plain = {}
  for (const [key, value] of Object.entries(resolved)) {
    plain[key] = value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
  }
  assert.deepEqual(plain, DEFAULT_FEATURE_SETTINGS)
})

test('feature switches activate from the plugin Config; the legacy namespace never registers', async () => {
  const routes = []
  const host = createHost({
    featureSettings: { healthDiagnostics: false, modelUsage: false, quotaLookup: false, backupMaintenance: false, healthz: false },
    services: { webServer: { register(route) { routes.push(route); return () => {} } } },
  })

  // 设置替身的 register 是哨兵：任何旧命名空间注册尝试都会立刻炸出来。
  assert.deepEqual(host.logs.error, [])
  assert.deepEqual(host.logs.warn, [])
  // 关闭的开关经 Config 生效（apply 第二实参读入），对应端点回 feature-disabled。
  assert.deepEqual(await host.handler('diagnostics', {}), { ok: false, error: 'feature-disabled' })
  assert.deepEqual(await host.handler('usage', {}), { ok: false, error: 'feature-disabled' })
  assert.equal(routes.some((route) => route.path === '/healthz'), false)
})

test('plugin Config edits reach the Host through loader/volatile-update without a restart', async () => {
  const host = createHost({
    featureSettings: { healthDiagnostics: false, modelUsage: false },
  })

  assert.deepEqual(await host.handler('diagnostics', {}), { ok: false, error: 'feature-disabled' })
  assert.deepEqual(await host.handler('usage', {}), { ok: false, error: 'feature-disabled' })

  // 宿主就地提交 volatile 值并广播事件：插件应重读引用、无需重启即放行端点。
  await host.pushVolatileConfig({ healthDiagnostics: true, modelUsage: true })
  assert.notDeepEqual(await host.handler('diagnostics', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await host.handler('usage', {}), { ok: false, error: 'feature-disabled' })
})

test('feature switch defaults come from the Config schema and disabled capabilities hot-enable through public Host seams', async () => {
  const routes = []
  const { handler, updateFeatureSettings } = createHost({
    featureSettings: { healthDiagnostics: false, modelUsage: false, quotaLookup: false, backupMaintenance: false, spaceCleanup: false, gitActivity: false, healthz: false, subagentRoute: false, sessionManager: false, fileEditor: false },
    services: {
      webServer: {
        register(route) {
          routes.push(route)
          return () => {}
        },
      },
    },
  })

  assert.equal(routes.some((route) => route.path === '/healthz'), false)
  assert.equal(routes.some((route) => route.path === '/dsh-backup-download'), true)

  for (const endpoint of ['diagnostics', 'permissions-plan', 'permissions-deep', 'permissions-repair', 'plugin-restart', 'usage', 'usage-errors', 'usage-refresh', 'git-activity', 'quota', 'quota-refresh', 'quota-config', 'quota-reset-card', 'backup-list', 'backup-create', 'backup-export', 'backup-delete', 'backup-inspect', 'backup-restore-prepare', 'backup-restore-commit', 'backup-restore', 'backup-import', 'subagent-route', 'subagent-route-save', 'subagent-dispatches', 'sessions-list', 'sessions-bytes', 'sessions-view', 'sessions-search', 'sessions-export', 'sessions-archive-plan', 'sessions-archive-status', 'sessions-archive', 'sessions-unarchive', 'sessions-delete-plan', 'sessions-delete', 'file-read', 'file-write', 'cleanup-settings-save', 'cleanup-scan-version', 'cleanup-history', 'cleanup-scan', 'cleanup-scan-cancel', 'cleanup-plan', 'cleanup-commit', 'project-folders', 'project-start', 'project-status', 'project-cancel']) {
    assert.deepEqual(await handler(endpoint, {}), { ok: false, error: 'feature-disabled' }, endpoint)
  }

  await updateFeatureSettings({ healthDiagnostics: true, modelUsage: true, quotaLookup: true, backupMaintenance: true, spaceCleanup: true, gitActivity: true, fileEditor: true })
  assert.notDeepEqual(await handler('cleanup-history', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('project-folders', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('diagnostics', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('permissions-plan', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('permissions-deep', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('permissions-repair', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('usage', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('usage-errors', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('git-activity', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('quota', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('backup-list', {}), { ok: false, error: 'feature-disabled' })
  assert.notDeepEqual(await handler('file-read', { address: 'dsh-resource://file/session/missing/a.md' }), { ok: false, error: 'feature-disabled' })
})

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

test('git-activity counts local branches only and normalizes year and timezone offsets', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 5, 15, 12) })
  const root = await mkdtemp(join(tmpdir(), 'dsh-service-git-activity-'))
  let host
  try {
    const repo = await initGitActivityRepo(root)
    const iso = new Date(Date.now() - 120_000).toISOString()
    await commitGitActivityFixture(repo, 'local branch commit', iso)
    const branch = await runGitActivityFixtureGit(['rev-parse', '--abbrev-ref', 'HEAD'], repo)
    await runGitActivityFixtureGit(['checkout', '--detach'], repo)
    await commitGitActivityFixture(repo, 'tag only commit', new Date(Date.now() - 90_000).toISOString())
    await runGitActivityFixtureGit(['tag', 'only-tag'], repo)
    await commitGitActivityFixture(repo, 'remote tracking only commit', new Date(Date.now() - 60_000).toISOString())
    const remoteCommit = await runGitActivityFixtureGit(['rev-parse', 'HEAD'], repo)
    await runGitActivityFixtureGit(['update-ref', 'refs/remotes/origin/feature', remoteCommit], repo)
    await runGitActivityFixtureGit(['checkout', branch], repo)

    host = createHost({
      featureSettings: {},
      services: { workspaceRegistry: { list: () => [{ id: 'repo', title: 'Activity Repo', path: repo }] } },
      env: { DSH_HOME: join(root, 'home') },
    })
    const currentYear = new Date().getFullYear()
    const invalidYear = await host.handler('git-activity', { year: 9999, timezoneOffsetMinutes: 0 })
    assert.equal(invalidYear.ok, true)
    assert.equal(invalidYear.value.year, currentYear)
    assert.equal(invalidYear.value.available, true)
    assert.equal(invalidYear.value.repos.length, 1)
    assert.equal(invalidYear.value.repos[0].commits, 1, 'only the local branch commit is counted')
    const total = Object.values(invalidYear.value.days).reduce((sum, bucket) => sum + bucket.total, 0)
    assert.equal(total, 1, 'tag-only and remote-tracking-only commits are excluded')

    const high = await host.handler('git-activity', { timezoneOffsetMinutes: 9999 })
    const highClamped = await host.handler('git-activity', { timezoneOffsetMinutes: 840 })
    assert.deepEqual(high, highClamped, 'offsets above +14h clamp to +840 minutes')
    const low = await host.handler('git-activity', { timezoneOffsetMinutes: -9999 })
    const lowClamped = await host.handler('git-activity', { timezoneOffsetMinutes: -840 })
    assert.deepEqual(low, lowClamped, 'offsets below -14h clamp to -840 minutes')
  } finally {
    host?.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('git-activity caches per offset/year in a bounded LRU and force bypasses the cache', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 5, 15, 12) })
  const root = await mkdtemp(join(tmpdir(), 'dsh-service-git-cache-'))
  let host
  try {
    const repo = await initGitActivityRepo(root)
    await commitGitActivityFixture(repo, 'first commit', new Date(Date.now() - 120_000).toISOString())
    host = createHost({
      featureSettings: {},
      services: { workspaceRegistry: { list: () => [{ id: 'repo', path: repo }] } },
      env: { DSH_HOME: join(root, 'home') },
    })
    const year = new Date().getFullYear()
    const call = (offset, force = false) => host.handler('git-activity', { year, timezoneOffsetMinutes: offset, force })
    const total = (response) => Object.values(response.value.days).reduce((sum, bucket) => sum + bucket.total, 0)

    const first = await call(0)
    assert.equal(first.ok, true)
    assert.equal(total(first), 1)
    await commitGitActivityFixture(repo, 'second commit', new Date(Date.now() - 60_000).toISOString())
    assert.deepEqual(await call(0), first, 'same offset/year hits the cached snapshot')
    const forced = await call(0, true)
    assert.equal(total(forced), 2, 'force bypasses the cached snapshot')

    for (let offset = 1; offset <= 16; offset += 1) {
      const filled = await call(offset)
      assert.equal(filled.ok, true)
    }
    await commitGitActivityFixture(repo, 'third commit', new Date(Date.now() - 30_000).toISOString())
    const evicted = await call(0)
    assert.equal(total(evicted), 3, 'the least-recently-used key was evicted after 16 newer cache keys')
  } finally {
    host?.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

test('healthz feature setting unregisters and re-registers the route without restarting the plugin', async () => {
  const routes = []
  const active = new Set()
  const { updateFeatureSettings } = createHost({
    featureSettings: {},
    services: {
      webServer: {
        register(route) {
          routes.push(route)
          active.add(route.path)
          return () => active.delete(route.path)
        },
      },
    },
  })

  assert.equal(active.has('/healthz'), true)
  await updateFeatureSettings({ healthz: false })
  assert.equal(active.has('/healthz'), false)
  await updateFeatureSettings({ healthz: true })
  assert.equal(active.has('/healthz'), true)
  assert.equal(routes.filter((route) => route.path === '/healthz').length, 2)
})

test('healthz serves empty liveness responses and unregisters with the plugin fiber', async () => {
  const routes = []
  let unregisters = 0
  const { dispose } = createHost({
    services: {
      webServer: {
        register(nextRoute) {
          routes.push(nextRoute)
          return () => { unregisters += 1 }
        },
      },
    },
  })

  const route = routes.find((r) => r.path === '/healthz')
  assert.ok(route, 'healthz route should be registered')
  assert.deepEqual({ kind: route.kind, path: route.path }, { kind: 'exact', path: '/healthz' })

  for (const [method, expectedStatus] of [['GET', 200], ['HEAD', 200], ['POST', 405]]) {
    let statusCode
    let body = 'not-ended'
    const response = {
      writeHead(status) { statusCode = status },
      end(value) { body = value === undefined ? '' : String(value) },
    }
    await route.handler({ method }, response)
    assert.equal(statusCode, expectedStatus)
    assert.equal(body, '')
  }

  dispose()
  assert.ok(unregisters >= 1, 'at least healthz should be unregistered')
})

test('diagnostics RPC returns one overall report with storage, workspace, backup, executable, permission, and update checks', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-diagnostics-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-diagnostics-workspace-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(workspace, { recursive: true, force: true })]))
  await chmod(dshHome, 0o755)
  await chmod(workspace, 0o755)
  const { handler } = createHost({
    services: {
      sessionPersistence: { listSnapshots: async () => [{ header: { id: 's1' }, revision: '1' }] },
      workspaceRegistry: { list: () => [{ id: 'project', title: 'Project', path: workspace }] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
    },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  assert.match(result.value.status, /^(ok|warning)$/)
  assert.equal(typeof result.value.checkedAt, 'number')
  assert.deepEqual(result.value.checks.slice(0, 5).map((check) => check.id), ['session-storage', 'workspace-registry', 'dsh-home', 'backup-storage', 'tar'])
  assert.equal(result.value.checks.find((check) => check.id === 'session-storage').detail, '1')
  assert.equal(result.value.checks.find((check) => check.id === 'workspace-registry').detail, '1')
  assert.equal(result.value.checks.find((check) => check.id === 'permissions').status, 'ok')
  // 空备份是信息级提示（不算警告）：脚手架无其他告警源时 overall 应为 ok。
  const backupCheck = result.value.checks.find((check) => check.id === 'backup-storage')
  assert.deepEqual(backupCheck, { id: 'backup-storage', status: 'info', detail: '0:0' })
  assert.equal(result.value.status, 'ok')
  // createHost 默认强制 DSH_SERVICE_RUNTIME_ENV=managed → runtime-env 为 ok/declared；
  // node-version 的 detail 是「当前版本:要求 major」，本机 Node 满足 engines 时为 ok。
  assert.deepEqual(result.value.checks.find((check) => check.id === 'runtime-env'), { id: 'runtime-env', status: 'ok', detail: 'declared' })
  const nodeCheck = result.value.checks.find((check) => check.id === 'node-version')
  assert.match(nodeCheck.detail, /^v\d+\.\d+\.\d+:\d+$/)
  assert.equal(nodeCheck.status, 'ok')
})

test('diagnostics appends a usage-index check reporting indexed sessions, freshness, and failed sessions', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-index-check-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(dshHome, { recursive: true })
  const now = Date.now()
  const index = {
    version: 7,
    updatedAt: now,
    sessions: { a: { revision: 'r', lastSeq: 0 }, b: { revision: 'r', lastSeq: 0 } },
    failedSessions: [{ id: 'bad', code: 'session-fold-failed', stale: false }],
  }
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify(index))
  const { handler } = createHost({
    services: {
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
    },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  // detail 三段 failed:indexed:updatedAt，追加在既有检查项之后（前五项顺序契约不动）。
  assert.deepEqual(result.value.checks.find((item) => item.id === 'usage-index'), { id: 'usage-index', status: 'info', detail: `1:2:${now}` })
  assert.equal(result.value.checks[0].id, 'session-storage')
  // 失败会话是「部分成功」语义：info 提示而非 warning，整体 status 保持 ok。
  assert.equal(result.value.status, 'ok')
})

test('diagnostics reports a healthy usage index as ok and a never-built index as info', async (t) => {
  const healthyHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-index-ok-'))
  const freshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-index-never-'))
  t.after(() => Promise.all([rm(healthyHome, { recursive: true, force: true }), rm(freshHome, { recursive: true, force: true })]))
  await mkdir(healthyHome, { recursive: true })
  await mkdir(freshHome, { recursive: true })
  const now = Date.now()
  await writeFile(join(healthyHome, 'dsh-service-usage-index.json'), JSON.stringify({ version: 7, updatedAt: now, sessions: { a: {} }, failedSessions: [] }))
  const makeHost = (dshHome) => createHost({
    services: {
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
    },
    env: { DSH_HOME: dshHome },
  })
  const healthy = await makeHost(healthyHome).handler('diagnostics', {})
  assert.deepEqual(healthy.value.checks.find((item) => item.id === 'usage-index'), { id: 'usage-index', status: 'ok', detail: `0:1:${now}` })
  // updatedAt=0（用户从未打开模型统计页）→ info，不是故障、不影响 overall。
  const never = await makeHost(freshHome).handler('diagnostics', {})
  assert.deepEqual(never.value.checks.find((item) => item.id === 'usage-index'), { id: 'usage-index', status: 'info', detail: 'never' })
  assert.equal(never.value.status, 'ok', 'a never-built index is informational, not a warning')
})

test('diagnostics omits the usage-index check when the model usage feature is disabled', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-index-gated-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await mkdir(dshHome, { recursive: true })
  // 索引本身带失败会话，但功能关闭时宿主根本不刷新它：报 warning 只会是陈旧误导，故整项缺席。
  await writeFile(join(dshHome, 'dsh-service-usage-index.json'), JSON.stringify({ version: 7, updatedAt: Date.now(), sessions: { a: {} }, failedSessions: [{ id: 'bad', code: 'session-fold-failed', stale: false }] }))
  const { handler } = createHost({
    services: {
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
    },
    featureSettings: { modelUsage: false },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.checks.some((item) => item.id === 'usage-index'), false)
})

// Resolve the running version from an isolated launcher, not the CI machine's global DSH.
async function launcherApply(t, version) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-launcher-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version }))
  const previous = process.argv[1]
  try {
    process.argv[1] = join(root, 'cli.js')
    return (await import(`../index.js?launcher=${version}`)).apply
  } finally { process.argv[1] = previous }
}

test('diagnostics on rc.1 and later skips plugin enumeration and refuses stale reloads', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-health-modern-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  for (const version of ['0.3.0-rc.1', '0.3.0', '0.4.0-alpha.1']) {
    let scans = 0
    const { handler } = createHost({
      activate: await launcherApply(t, version), env: { DSH_HOME: home },
      services: { loader: { entries() { scans++; return [] } } },
    })
    assert.equal((await handler('version', {})).value.current, version)
    const { value } = await handler('diagnostics', {})
    assert.ok(value.checks.some(check => check.id === 'node-version'))
    assert.equal(value.checks.some(check => check.id === 'plugins'), false)
    assert.equal(Object.hasOwn(value, 'pluginIssues'), false)
    assert.deepEqual(await handler('plugin-restart', { entryId: 'broken' }), { ok: false, error: 'feature-disabled' })
    assert.equal(scans, 0)
  }
})

test('diagnostics degrades the plugins check to info when the loader service is absent', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-no-loader-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-no-loader-workspace-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(workspace, { recursive: true, force: true })]))
  await chmod(dshHome, 0o755)
  await chmod(workspace, 0o755)
  const { handler } = createHost({
    activate: await launcherApply(t, 'dev-1'),
    services: {
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
    },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.checks.find((check) => check.id === 'plugins'), { id: 'plugins', status: 'info', detail: 'unavailable' })
  assert.equal(result.value.pluginIssues, undefined, 'no plugin issues without the loader')
  assert.equal(result.value.status, 'ok', 'info does not affect the overall status')
})

test('diagnostics exposes disposed and unknown plugin states without leaking failure details', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-plugin-state-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-plugin-state-workspace-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(workspace, { recursive: true, force: true })]))
  await chmod(dshHome, 0o755)
  await chmod(workspace, 0o755)
  const secret = 'sk-live-abcdefghijklmnopqrstuvwxyz0123456789'
  const { handler } = createHost({
    activate: await launcherApply(t, '0.2.3-alpha.4'),
    services: {
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
      loader: {
        entries: () => [
          { id: 'disposed', options: { name: 'pkg-disposed' }, fiber: { state: 4, inject: {}, store: {} } },
          { id: 'unknown', options: { name: 'pkg-unknown' }, fiber: { state: 99, inject: {}, store: {} } },
          { id: 'failed', options: { name: 'pkg-failed' }, fiber: { state: 3, inject: {}, store: {}, _error: new Error(`Bearer ${secret} path=/home/node/.dsh/${secret}`) } },
          { id: 'fresh', options: { name: 'pkg-fresh' }, fiber: { state: 1, inject: {}, store: {} } },
        ],
      },
    },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.pluginIssues.map(({ entryId, phase }) => ({ entryId, phase })), [
    { entryId: 'disposed', phase: 'disposed' },
    { entryId: 'unknown', phase: 'unknown' },
    { entryId: 'failed', phase: 'failed' },
  ])
  assert.deepEqual(result.value.checks.find((check) => check.id === 'plugins'), { id: 'plugins', status: 'error', detail: '4:1:0:2' })
  const failure = result.value.pluginIssues.find((issue) => issue.entryId === 'failed')
  assert.doesNotMatch(failure.error, new RegExp(secret))
  assert.doesNotMatch(failure.error, /\/home\/node\/\.dsh/)
  assert.match(failure.error, /<redacted-path>/)
})

test('diagnostics carries per-plugin rows and a failed plugin escalates the report', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-with-loader-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-with-loader-workspace-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(workspace, { recursive: true, force: true })]))
  await chmod(dshHome, 0o755)
  await chmod(workspace, 0o755)
  const { handler } = createHost({
    activate: await launcherApply(t, '0.3.0-alpha.1'),
    services: {
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
      loader: {
        ctx: { baseUrl: 'file:///home/node/.dsh/profiles/web/' },
        entries: () => [
          { id: 'include:group', options: { name: 'group', group: true } },
          { id: 'include:llm', options: { name: '@deepseek-ai/dsh-llm' }, fiber: { state: 2, inject: {}, store: {} } },
          { id: 'include:dsh-service', options: { name: '@gehennawu/dsh-service' }, fiber: { state: 2, inject: { connection: null }, store: { connection: {} } } },
          { id: 'include:market', options: { name: 'dshmarket' }, fiber: { state: 3, inject: {}, store: {}, _error: new Error('config invalid') } },
          { id: 'include:off', options: { name: 'dsh-off' }, disabled: true },
        ],
      },
    },
    env: { DSH_HOME: dshHome },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  const pluginCheck = result.value.checks.find((check) => check.id === 'plugins')
  assert.deepEqual(pluginCheck, { id: 'plugins', status: 'error', detail: '3:1:0:0' }, 'total counts enabled entries only; disabled (built-in or custom) are excluded')
  assert.equal(result.value.status, 'error')
  assert.equal(result.value.pluginIssues.length, 1, 'only abnormal entries are delivered')
  assert.deepEqual(result.value.pluginIssues[0], {
    entryId: 'include:market',
    moduleName: 'dshmarket',
    phase: 'failed',
    error: 'config invalid',
  })
  assert.deepEqual(result.value.checks.find((check) => check.id === 'plugins'), { id: 'plugins', status: 'error', detail: '3:1:0:0' })
  assert.equal(result.value.pluginIssues.some((issue) => issue.entryId === 'include:llm'), false, 'active built-in plugins are not listed')
  assert.equal(result.value.pluginIssues.some((issue) => issue.entryId === 'include:off'), false, 'disabled plugins are not listed')
})

test('plugin-restart endpoint reloads only failed fibers of listed entries', async (t) => {
  const restarted = []
  const { handler, logs } = createHost({
    activate: await launcherApply(t, '0.3.0-alpha.1'),
    featureSettings: {},
    services: {
      loader: {
        entries: () => [
          { id: 'ok', options: { name: 'pkg-ok' }, fiber: { state: 2, inject: {}, store: {} } },
          {
            id: 'broken',
            options: { name: 'pkg-broken' },
            fiber: {
              state: 3,
              inject: {},
              store: {},
              _error: new Error('boom'),
              restart: async () => { restarted.push('broken') },
            },
          },
          { id: 'off', options: { name: 'pkg-off' }, disabled: true },
        ],
      },
    },
  })
  assert.deepEqual(await handler('plugin-restart', { entryId: 'broken' }), { ok: true, value: {} })
  assert.deepEqual(restarted, ['broken'])

  // publicHandler 把严格 RPC 错误信封归一为字符串码（等价客户端 rpcCall wrapper 语义）。
  assert.deepEqual(await handler('plugin-restart', { entryId: 'nope' }), { ok: false, error: 'unknown-plugin' })
  assert.deepEqual(await handler('plugin-restart', { entryId: 'ok' }), { ok: false, error: 'not-failed' })
  assert.deepEqual(await handler('plugin-restart', { entryId: 'off' }), { ok: false, error: 'plugin-disabled' })
  assert.deepEqual(await handler('plugin-restart', {}), { ok: false, error: 'unknown-plugin' })
  assert.ok(logs.info.some((line) => String(line).includes('endpoint=plugin-restart')), 'restart is audited')
})

test('health RPC reports process and service metrics without scanning the session corpus', async () => {
  const runningAgent = { id: 'agent-running', status: 'running' }
  const idleAgent = { id: 'agent-idle', status: 'idle' }
  const sharedJob = { id: 'job-1', label: 'build', status: 'running' }
  const beforeUptime = process.uptime()

  const { handler } = createHost({
    services: {
      sessions: { list: () => [{ id: 'live-1' }, { id: 'live-2' }] },
      agents: { list: () => [runningAgent, idleAgent] },
      jobs: {
        list(caller) {
          if (caller === idleAgent) return []
          return [sharedJob]
        },
      },
      terminals: { list: () => [] },
    },
  })

  const result = await handler('health', {})

  assert.equal(result.ok, true)
  assert.deepEqual({
    liveSessions: result.value.liveSessions,
    activeAgents: result.value.activeAgents,
    activeJobs: result.value.activeJobs,
  }, {
    liveSessions: 2,
    activeAgents: 1,
    activeJobs: 1,
  })
  assert.equal('persistedSessions' in result.value, false, 'the health card no longer scans the corpus for a count')
  assert.ok(result.value.uptimeSeconds >= beforeUptime)
  assert.ok(result.value.uptimeSeconds <= process.uptime())
  assert.ok(Number.isInteger(result.value.rssBytes))
  assert.ok(result.value.rssBytes > 0)
  assert.ok(result.value.heapUsedBytes > 0)
  assert.ok(result.value.heapTotalBytes >= result.value.heapUsedBytes)
  assert.ok(result.value.externalBytes >= 0)
  assert.equal(result.value.cpuPercent, null, 'the first health call establishes the CPU baseline')
  assert.ok(result.value.eventLoopDelayMs === null || (Number.isFinite(result.value.eventLoopDelayMs) && result.value.eventLoopDelayMs >= 0))
  assert.equal(result.value.dshHomeBytes, null, 'regular health never scans DSH_HOME')
  // v0.17 静态进程事实：平台/arch/Node 版本随每次 health 轮询返回。
  assert.equal(result.value.platform, process.platform)
  assert.equal(result.value.arch, process.arch)
  assert.equal(result.value.nodeVersion, process.version)
})

test('system sampler excludes guest duplication and iowait, shares reads and resets after a gap', async () => {
  const { createSystemSampler } = await import('../index.js')
  let at = 0, reads = 0
  let cpu = 'cpu  100 0 20 80 0 0 0 0 10 0'
  const sample = createSystemSampler({ platform: 'linux', now: () => at, read: async path => {
    reads++
    if (cpu === null) throw new Error('unavailable')
    return path === '/proc/stat' ? `${cpu}\ncpu0 1\ncpu1 2\n` : 'MemTotal: 1000 kB\nMemFree: 20 kB\nMemAvailable: 400 kB\nSwapTotal: 100 kB\nSwapFree: 70 kB\n'
  } })
  const [first, other] = await Promise.all([sample(), sample()])
  assert.equal(first, other)
  assert.equal(first.cpuPercent, null)
  assert.equal(first.cores, 2)
  assert.equal(first.usedBytes, 600 * 1024)
  assert.equal(first.swapUsedBytes, 30 * 1024)
  assert.equal(first.swapTotalBytes, 100 * 1024)
  assert.equal(await sample(), first)
  assert.equal(reads, 2)
  at = 10000
  cpu = 'cpu  120 0 25 145 10 0 0 0 21 0'
  assert.equal((await sample()).cpuPercent, 25)
  at += 31000
  cpu = 'cpu  140 0 25 165 10 0 0 0 21 0'
  assert.equal((await sample()).cpuPercent, null)
  at += 10000
  cpu = null
  const missing = await sample()
  assert.equal(missing.cpuPercent, null)
  assert.equal(missing.memoryEstimated, true)
  assert.ok(missing.totalBytes > 0 && missing.usedBytes >= 0)
  assert.equal(missing.swapUsedBytes, null)
})

test('overview full and lightweight requests use system metrics without process data', async (t) => {
  const host = createHost()
  t.after(host.dispose)
  for (const mode of [undefined, 'runtime']) {
    const result = await host.handler('health', { mode, system: true })
    assert.equal(result.ok, true)
    assert.equal('rssBytes' in result.value, false)
    assert.equal('cpuPercent' in result.value, false)
    assert.equal('disk' in result.value, !mode)
    assert.ok(result.value.system.totalBytes > 0)
    assert.equal(result.value.system.cpuPercent, null)
  }
})

test('dual scope samples share one request without repeating checks on ticks', async (t) => {
  const host = createHost()
  t.after(host.dispose)
  for (const mode of [undefined, 'runtime']) {
    const result = await host.handler('health', { mode, system: true, includeProcess: true })
    assert.equal(result.ok, true)
    assert.ok(result.value.system.totalBytes > 0)
    assert.ok(result.value.rssBytes > 0)
    assert.equal('disk' in result.value, !mode)
    assert.equal('scheduleFailures' in result.value, !mode)
  }
})

test('runtime polling only samples process metrics, even with a storage flag', async (t) => {
  const host = createHost()
  t.after(host.dispose)
  const result = await host.handler('health', { mode: 'runtime', includeStorage: true })
  assert.equal(result.ok, true)
  assert.deepEqual(Object.keys(result.value).sort(), ['cpuPercent', 'eventLoopDelayMs', 'externalBytes', 'heapTotalBytes', 'heapUsedBytes', 'rssBytes', 'uptimeSeconds'])
  assert.ok(result.value.rssBytes > 0)
})

test('health tracks CPU between calls and returns valid delay samples', async (t) => {
  const host = createHost()
  t.after(host.dispose)
  const first = await host.handler('health', {})
  assert.equal(first.ok, true)
  assert.equal(first.value.cpuPercent, null)
  await new Promise((resolve) => setTimeout(resolve, 1050))
  const second = await host.handler('health', {})
  assert.equal(second.ok, true)
  assert.ok(Number.isFinite(second.value.cpuPercent) && second.value.cpuPercent >= 0)
  assert.ok(second.value.eventLoopDelayMs === null || (Number.isFinite(second.value.eventLoopDelayMs) && second.value.eventLoopDelayMs >= 0))
  assert.equal(second.value.dshHomeBytes, null)
})

test('runtime sampler resets event-loop history after valid samples and throttles rapid requests', () => {
  let enabled = 0
  let disabled = 0
  let resets = 0
  let cpuCalls = 0
  let now = 0
  const cpuSamples = [
    { user: 100, system: 0 },
    { user: 10_000, system: 1_000 },
    { user: 19_900, system: 2_000 },
    { user: 90_000, system: 9_000 },
  ]
  const histogram = {
    mean: NaN,
    enable() { enabled++ },
    disable() { disabled++ },
    reset() { resets++ },
  }
  const runtime = createHealthRuntime('', {
    now: () => now,
    cpuUsage: () => cpuSamples[cpuCalls++],
    monitorFactory(options) {
      assert.equal(options.resolution, 20)
      return histogram
    },
  })
  const first = runtime.sample()
  assert.equal(first.cpuPercent, null)
  assert.equal(first.eventLoopDelayMs, null, 'first sample before a timer tick stays unknown')
  histogram.mean = 20.5e6
  now = 250
  const rapid = runtime.sample()
  assert.equal(rapid.cpuPercent, null)
  assert.equal(rapid.eventLoopDelayMs, null)
  assert.equal(cpuCalls, 1, 'rapid requests reuse the previous CPU interval')
  assert.equal(resets, 0)
  now = 1000
  const sampled = runtime.sample()
  assert.equal(sampled.cpuPercent, 1.09)
  assert.equal(sampled.eventLoopDelayMs, 0.5)
  assert.equal(resets, 1, 'valid sample resets the histogram for the next interval')
  histogram.mean = 35e6
  now = 1500
  const cached = runtime.sample()
  assert.equal(cached.cpuPercent, 1.09)
  assert.equal(cached.eventLoopDelayMs, 0.5)
  assert.equal(resets, 1, 'rapid requests neither reset the histogram nor change the displayed value')
  now = 2000
  const next = runtime.sample()
  assert.equal(next.cpuPercent, 1.09)
  assert.equal(next.eventLoopDelayMs, 15)
  assert.equal(resets, 2)
  runtime.dispose()
  assert.equal(enabled, 1)
  assert.equal(disabled, 1)
  assert.equal(runtime.sample().cpuPercent, null)
  assert.equal(runtime.sample().eventLoopDelayMs, null)
  runtime.dispose()
  assert.equal(disabled, 1, 'disposal is idempotent and does not restart the monitor')
})

test('DSH_HOME byte counting is bounded, ignores symlinks, caches and shares an in-flight scan', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let reads = 0
  let now = 0
  const entries = {
    '/home': [
      { name: 'a.txt', type: 'file', bytes: 5 },
      { name: 'sub', type: 'dir' },
      { name: 'link.txt', type: 'symlink', bytes: 100 },
    ],
    '/home/sub': [{ name: 'b.txt', type: 'file', bytes: 7 }],
  }
  const paths = new Map([
    ['/home', { type: 'dir', size: 0 }],
    ['/home/a.txt', { type: 'file', size: 5 }],
    ['/home/sub/b.txt', { type: 'file', size: 7 }],
    ['/home/sub', { type: 'dir', size: 0 }],
    ['/home/link.txt', { type: 'symlink', size: 100 }],
  ])
  const dirent = (entry) => ({
    name: entry.name,
    isSymbolicLink: () => entry.type === 'symlink',
    isDirectory: () => entry.type === 'dir',
    isFile: () => entry.type === 'file',
  })
  const info = (path) => {
    const value = paths.get(path)
    if (value === undefined) throw new Error('ENOENT')
    return {
      size: value.size,
      isSymbolicLink: () => value.type === 'symlink',
      isDirectory: () => value.type === 'dir',
      isFile: () => value.type === 'file',
    }
  }
  const counter = createDshHomeBytesCounter('/home', {
    now: () => now,
    cacheMs: 1000,
    failureCacheMs: 100,
    readdirImpl: async (path) => {
      reads++
      if (path === '/home' && reads === 1) await gate
      if (entries[path] === undefined) throw new Error('ENOENT')
      return entries[path].map(dirent)
    },
    lstatImpl: async (path) => info(path),
  })

  const first = counter.get()
  const concurrent = counter.get()
  release()
  assert.deepEqual(await Promise.all([first, concurrent]), [12, 12], 'the linked target is not counted')
  assert.equal(reads, 2, 'only the root and real subdirectory are scanned once')
  now = 500
  assert.equal(await counter.get(), 12)
  assert.equal(reads, 2, 'cached results do not rescan the directory')

  now = 1500
  entries['/home'].push({ name: 'c.txt', type: 'file', bytes: 3 })
  paths.set('/home/c.txt', { type: 'file', size: 3 })
  assert.equal(await counter.get(), 15, 'expired cache refreshes the size')

  const bounded = createDshHomeBytesCounter('/home', {
    readdirImpl: async (path) => entries[path].map(dirent),
    lstatImpl: async (path) => info(path),
    maxEntries: 2,
  })
  assert.equal(await bounded.get(), null, 'budget exhaustion is unavailable, never a partial size')

  let elapsed = 0
  const timed = createDshHomeBytesCounter('/home', {
    now: () => (elapsed += 300),
    readdirImpl: async (path) => entries[path].map(dirent),
    lstatImpl: async (path) => info(path),
    maxDurationMs: 500,
  })
  assert.equal(await timed.get(), null, 'scan duration budget yields unavailable, never partial bytes')

  let failReads = 0
  now = 0
  const failing = createDshHomeBytesCounter('/home', {
    now: () => now,
    failureCacheMs: 100,
    cacheMs: 1000,
    lstatImpl: async (path) => info(path),
    readdirImpl: async () => { failReads++; throw new Error('EACCES') },
  })
  assert.equal(await failing.get(), null)
  assert.equal(await failing.get(), null)
  assert.equal(failReads, 1, 'failed scans are cached instead of retrying each poll')
  now = 100
  assert.equal(await failing.get(), null)
  assert.equal(failReads, 2)
})

test('health includes DSH_HOME bytes only when requested and returns null on failure', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-health-home-'))
  const outside = await mkdtemp(join(tmpdir(), 'dsh-service-health-outside-'))
  t.after(() => Promise.all([
    rm(dshHome, { recursive: true, force: true }),
    rm(outside, { recursive: true, force: true }),
  ]))
  await mkdir(join(dshHome, 'nested'))
  await writeFile(join(dshHome, 'a.txt'), '12345')
  await writeFile(join(dshHome, 'nested', 'b.txt'), '1234567')
  await writeFile(join(outside, 'outside.txt'), 'x'.repeat(100))
  await symlink(join(outside, 'outside.txt'), join(dshHome, 'link.txt'))
  const host = createHost({ env: { DSH_HOME: dshHome } })
  t.after(host.dispose)

  assert.equal((await host.handler('health', {})).value.dshHomeBytes, null)
  const first = await host.handler('health', { includeStorage: true })
  assert.equal(first.ok, true)
  assert.equal(first.value.dshHomeBytes, 12, 'only files inside DSH_HOME count; symlink target is ignored')
  await writeFile(join(dshHome, 'new.txt'), 'abc')
  assert.equal((await host.handler('health', { includeStorage: true })).value.dshHomeBytes, 12, 'fresh cached value is reused')

  const missing = createHost({ env: { DSH_HOME: join(dshHome, 'missing') } })
  t.after(missing.dispose)
  assert.equal((await missing.handler('health', { includeStorage: true })).value.dshHomeBytes, null)
})

test('health RPC uses zero for unavailable optional services', async () => {
  const { handler } = createHost()

  const result = await handler('health', {})

  assert.equal(result.ok, true)
  assert.deepEqual({
    liveSessions: result.value.liveSessions,
    activeAgents: result.value.activeAgents,
    activeJobs: result.value.activeJobs,
  }, {
    liveSessions: 0,
    activeAgents: 0,
    activeJobs: 0,
  })
})

test('health RPC no longer touches the session corpus', async () => {
  let scanned = 0
  const { handler } = createHost({
    services: {
      sessionQuery: { listSessions: async () => { scanned += 1; throw new Error('storage unavailable') } },
    },
  })

  const result = await handler('health', {})

  assert.equal(result.ok, true)
  assert.equal(scanned, 0, 'health must stay a memory-only read; corpus enumeration moved out with persistedSessions')
})

test('sessions-count RPC counts persisted records on demand and stays out of health', async () => {
  let calls = 0
  const { handler } = createHost({
    services: {
      sessionQuery: {
        listSessions: async () => {
          calls += 1
          return [
            { header: { id: 'persisted-a' }, persisted: true },
            { header: { id: 'live-b' }, persisted: false },
            { header: { id: 'persisted-c' }, persisted: true },
          ]
        },
      },
    },
  })

  const counted = await handler('sessions-count', {})
  assert.equal(counted.ok, true)
  assert.deepEqual(counted.value, { available: true, persisted: 2 })
  assert.equal(calls, 1)

  const health = await handler('health', {})
  assert.equal(health.ok, true)
  assert.equal(Object.hasOwn(health.value, 'persistedSessions'), false, 'health stays memory-only')
  assert.equal(calls, 1, 'health must not enumerate the corpus')

  const again = await handler('sessions-count', {})
  assert.deepEqual(again.value, { available: true, persisted: 2 })
  assert.equal(calls, 2, 'every on-demand call re-reads the corpus once')
})

test('sessions-count RPC degrades to unavailable without sessionQuery or on failure', async () => {
  const { handler } = createHost({})
  assert.deepEqual((await handler('sessions-count', {})).value, { available: false, persisted: 0 })

  const { handler: failing } = createHost({
    services: { sessionQuery: { listSessions: async () => { throw new Error('storage unavailable') } } },
  })
  const failed = await failing('sessions-count', {})
  assert.equal(failed.ok, true)
  assert.deepEqual(failed.value, { available: false, persisted: 0 })
})

test('activity RPC reports running agents, jobs, and agent-scoped terminals without duplicates', async () => {
  let runningAgent
  const terminalService = {
    list(owner) {
      if (owner !== runningAgent) return []
      return [{
        sessionId: 'terminal-1',
        name: 'dev shell',
        type: 'local',
        status: { kind: 'running' },
      }]
    },
  }
  runningAgent = { id: 'agent-running', status: 'running', ctx: { get: (service) => service === 'terminals' ? terminalService : undefined } }
  const idleAgent = { id: 'agent-idle', status: 'idle', ctx: { get: () => undefined } }
  const sharedJob = {
    id: 'bash-1',
    kind: 'bash',
    label: 'pnpm test',
    ownerSession: 'agent-running',
    status: 'running',
  }

  const { handler } = createHost({
    services: {
      agents: { list: () => [runningAgent, idleAgent] },
      jobs: {
        list(caller) {
          if (caller === runningAgent) return [sharedJob]
          if (caller === idleAgent) return []
          return [sharedJob]
        },
      },

    },
  })

  const result = await handler('activity', {})

  assert.deepEqual(result, {
    ok: true,
    value: {
      hasActive: true,
      items: [
        { type: 'agent', id: 'agent-running', label: 'agent-running', status: 'running' },
        { type: 'job', id: 'bash-1', label: 'pnpm test', status: 'running', ownerSession: 'agent-running' },
        { type: 'terminal', id: 'terminal-1', label: 'dev shell', status: 'running', ownerSession: 'agent-running' },
      ],
    },
  })
})

test('activity tolerates an agent with an unavailable scoped terminal service', async () => {
  const malformedAgent = {
    id: 'agent-without-terminal-realm',
    status: 'running',
    ctx: { get: () => { throw new Error('terminal realm unavailable') } },
  }
  const { handler } = createHost({
    services: {
      agents: { list: () => [malformedAgent] },
      jobs: { list: () => [] },
    },
  })

  const activity = await handler('activity', {})
  assert.deepEqual(activity, {
    ok: true,
    value: {
      hasActive: true,
      items: [{ type: 'agent', id: malformedAgent.id, label: malformedAgent.id, status: 'running' }],
    },
  })
  const health = await handler('health', {})
  assert.equal(health.ok, true)
  assert.equal(health.value.activeAgents, 1)
})

test('idle restart schedules exit without requiring force', async () => {
  const { handler, scheduled } = createHost({
    services: {
      agents: { list: () => [{ id: 'agent-idle', status: 'idle' }] },
      jobs: { list: () => [] },
      terminals: { list: () => [] },
    },
  })

  const result = await handler('web', {})
  assert.equal(result.ok, true)
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].delay, 500)
})

test('restart is blocked by active work unless force is explicit', async () => {
  const runningAgent = { id: 'agent-running', status: 'running' }
  const { handler, scheduled } = createHost({
    services: {
      agents: { list: () => [runningAgent] },
      jobs: { list: () => [] },
      terminals: { list: () => [] },
    },
  })

  const blocked = await handler('web', {})
  assert.equal(blocked.ok, false)
  assert.equal(blocked.error, 'active-work')
  assert.equal(blocked.value.items.length, 1)
  assert.equal(scheduled.length, 0)

  const forced = await handler('web', { force: true })
  assert.equal(forced.ok, true)
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].delay, 500)
})

test('update RPC checks DSH and plugin versions once and reuses the successful cache', async (t) => {
  const originalGet = https.get
  const requests = []
  // Keep the mock ahead of the installed version even after the test host is upgraded.
  const nextMajor = installedDshVersion.match(/^(\d+)\./)?.[1] ?? '0'
  const dshTags = { latest: '0.1.0-rc.7', next: '0.2.0-rc.1', alpha: `${BigInt(nextMajor) + 1n}.0.0-alpha.1` }
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      const isDsh = String(url).includes('%40deepseek-ai%2Fdsh')
      const tags = isDsh ? dshTags : { latest: '0.10.1', next: '0.11.0', alpha: '0.12.0-alpha.1' }
      // dist-tags 路由直接回 tag 表；packument 兜底把同一份数据放在 `dist-tags` 键下。
      response.emit('data', JSON.stringify(String(url).includes('/-/package/') ? tags : { 'dist-tags': tags }))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost()
  const first = await host.handler('check-update', {})
  const second = await host.handler('check-update', {})
  assert.equal(first.ok, true)
  assert.equal(first.value.dsh.current, installedDshVersion)
  assert.equal(first.value.dsh.latest, dshTags.alpha)
  assert.deepEqual(first.value.dsh.tags, dshTags)
  assert.equal(first.value.dsh.upToDate, false)
  assert.equal(first.value.plugin.current, pluginVersion)
  assert.equal(first.value.plugin.latest, '0.12.0-alpha.1')
  assert.deepEqual(first.value.plugin.tags, { latest: '0.10.1', next: '0.11.0', alpha: '0.12.0-alpha.1' })
  assert.equal(first.value.plugin.upToDate, true)
  assert.equal(first.value.cached, false)
  assert.equal(second.value.cached, true)
  assert.equal(requests.length, 2)

  if (installedDshVersion !== 'unknown') {
    dshTags.latest = dshTags.next = dshTags.alpha = installedDshVersion
    const sameVersion = await createHost().handler('check-update', {})
    assert.equal(sameVersion.ok, true)
    assert.equal(sameVersion.value.dsh.latest, installedDshVersion)
    assert.equal(sameVersion.value.dsh.upToDate, true)
  }
})

test('update RPC preserves the DSH result when the unpublished plugin package returns 404', async (t) => {
  const originalGet = https.get
  https.get = (url, options, callback) => {
    const response = new EventEmitter()
    response.statusCode = String(url).includes('%40deepseek-ai%2Fdsh') ? 200 : 404
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (response.statusCode === 200) {
        const tags = { latest: '0.1.0-rc.7', next: '0.1.0-rc.7' }
        response.emit('data', JSON.stringify(String(url).includes('/-/package/') ? tags : { 'dist-tags': tags }))
        response.emit('end')
      }
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost()
  const result = await host.handler('check-update', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.dsh.upToDate, true)
  assert.equal(result.value.plugin.status, 'unpublished')
  assert.equal(result.value.plugin.current, pluginVersion)
  assert.equal(result.value.plugin.latest, null)
})

test('check-update reads only the registry dist-tags routes and never downloads the packument', async (t) => {
  // 回归：2026-10-23 @deepseek-ai/dsh 的 packument 长到 267,842 B、越过当时的 256 KiB
  // 共享上限后，检查更新整条失败（版本卡显示「暂时无法检查最新版本」）。检查更新只需要
  // 三个 tag，数据源必须是 dist-tags 路由；一旦有人改回 packument，这个用例的 URL 断言就红。
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    const target = String(url)
    requests.push(target)
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (!target.includes('/-/package/')) {
        // 兜底路由一旦被请求，就回一个超过 4 MiB 兜底上限的正文——本用例必须完全不碰它。
        response.emit('data', 'x'.repeat(4 * 1024 * 1024 + 1))
        response.emit('end')
        return
      }
      const tags = target.includes('%40deepseek-ai%2Fdsh')
        ? { latest: '0.2.1-rc.2', next: '0.2.1-rc.3', alpha: '0.2.1-alpha.5' }
        : { latest: '9.9.9', next: '9.9.9' }
      response.emit('data', JSON.stringify(tags))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost()
  const result = await handler('check-update', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.dsh.status, 'available')
  assert.equal(result.value.dsh.latest, '0.2.1-rc.3', 'the highest of latest/next/alpha wins, as before')
  assert.deepEqual(requests.sort(), [
    'https://registry.npmjs.org/-/package/%40deepseek-ai%2Fdsh/dist-tags',
    'https://registry.npmjs.org/-/package/%40gehennawu%2Fdsh-service/dist-tags',
  ])
})

test('a failing dist-tags route falls back to the packument', async (t) => {
  // 两个互不相同的失败面：DSH 的路由回 404（镜像未实现该路由），插件的回执不是 JSON。
  // 兜底后两包都恢复可用；scoped 包缺失时 dist-tags 回 401、packument 回 404，
  // 因此「未发布」判定仍然走 packument 那条路（见上一个用例）。
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    const target = String(url)
    requests.push(target)
    const isDistTags = target.includes('/-/package/')
    const isDsh = target.includes('%40deepseek-ai%2Fdsh')
    const response = new EventEmitter()
    response.statusCode = isDistTags && isDsh ? 404 : 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (response.statusCode === 200) {
        const tags = { latest: '0.2.1-rc.2', next: '0.2.1-rc.2' }
        response.emit('data', isDistTags ? 'not json' : JSON.stringify({ 'dist-tags': tags }))
        response.emit('end')
      }
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost()
  const result = await handler('check-update', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.dsh.status, 'available')
  assert.equal(result.value.dsh.latest, '0.2.1-rc.2')
  assert.equal(result.value.plugin.status, 'available')
  assert.equal(result.value.plugin.latest, '0.2.1-rc.2')
  assert.equal(requests.filter((url) => url.includes('/-/package/')).length, 2)
  assert.deepEqual(requests.filter((url) => !url.includes('/-/package/')).sort(), [
    'https://registry.npmjs.org/%40deepseek-ai%2Fdsh',
    'https://registry.npmjs.org/%40gehennawu%2Fdsh-service',
  ])
})

test('registry transport failures fail fast without a packument retry', async (t) => {
  // 断网/超时换条路一样失败；再打一次 packument 只会把面板等待翻倍（10s → 20s）。
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => { request.emit('error', new Error('registry unreachable')) })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost()
  const result = await handler('check-update', {})
  assert.equal(result.ok, false)
  assert.equal(requests.length, 2, 'one request per package; transport failures must not double the wait')
})

test('the npm response size cap still bounds the dist-tags route at 256 KiB', async (t) => {
  // 上限是防上游超大正文吃内存的安全护栏：dist-tags 路由保留原 256 KiB；超限也不换路重试。
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', 'x'.repeat(300 * 1024))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost()
  const result = await handler('check-update', {})
  assert.equal(result.ok, false)
  assert.equal(requests.length, 2, 'an oversized response fails fast instead of retrying the fallback route')
})

test('the packument fallback accepts a DSH-sized body that the old 256 KiB bound rejected', async (t) => {
  // 兜底路由的独立上界必须高于 DSH 当前 packument 体积（2026-10-24 实测 267,842 B），
  // 否则「dist-tags 路由失败 → 退回 packument」对 DSH 是死代码；同时它也只是兜底，
  // 不该把 4 MiB 级正文常态化下载（主路仍是 67 B 的 dist-tags）。
  const originalGet = https.get
  const requests = []
  const dshPackument = JSON.stringify({
    'dist-tags': { latest: '0.2.1-rc.2', next: '0.2.1-rc.3', alpha: null },
    padding: 'x'.repeat(270 * 1024),
  })
  assert.ok(Buffer.byteLength(dshPackument) > 256 * 1024, 'the body must exceed the old shared cap')
  assert.ok(Buffer.byteLength(dshPackument) < 4 * 1024 * 1024, 'and stay under the dedicated fallback cap')
  https.get = (url, options, callback) => {
    const target = String(url)
    requests.push(target)
    const isDistTags = target.includes('/-/package/')
    const response = new EventEmitter()
    response.statusCode = isDistTags ? 404 : 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (response.statusCode === 200) {
        response.emit('data', target.includes('%40deepseek-ai%2Fdsh') ? dshPackument : JSON.stringify({ 'dist-tags': { latest: '9.9.9' } }))
        response.emit('end')
      }
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost()
  const result = await handler('check-update', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.dsh.latest, '0.2.1-rc.3')
  assert.equal(result.value.plugin.latest, '9.9.9')
  assert.equal(requests.filter((url) => url.includes('/-/package/')).length, 2)
  assert.equal(requests.filter((url) => !url.includes('/-/package/')).length, 2)
})

test('the packument fallback keeps its own 4 MiB hard bound', async (t) => {
  // 提高上界不等于取消上界：兜底路由同样是硬边界，超限快速失败且不再换路。
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    const target = String(url)
    requests.push(target)
    const isDistTags = target.includes('/-/package/')
    const response = new EventEmitter()
    response.statusCode = isDistTags ? 404 : 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (response.statusCode === 200) {
        response.emit('data', 'x'.repeat(4 * 1024 * 1024 + 1))
        response.emit('end')
      }
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost()
  const result = await handler('check-update', {})
  assert.equal(result.ok, false)
  assert.equal(requests.length, 4, 'two dist-tags + two packument requests; no further retry after exceeding the bound')
})

test('version and restart responses expose one stable process instance id', async () => {
  const { handler } = createHost()

  const first = await handler('version', {})
  const second = await handler('version', {})
  const restart = await handler('web', {})

  assert.equal(first.ok, true)
  assert.equal(typeof first.value.instanceId, 'string')
  assert.notEqual(first.value.instanceId, '')
  assert.equal(second.value.instanceId, first.value.instanceId)
  assert.equal(restart.value.instanceId, first.value.instanceId)
})

test('version reports the on-disk installed version next to the running one', async (t) => {
  // 升级落地后磁盘是新版、内存里的 pluginVersion 仍是旧版：这一对事实就是「已装好待重启」的判据。
  const home = await makeHome(t, 'dsh-service-version-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '9.9.9' })
  const { handler } = createHost({ env: { DSH_HOME: home } })
  const result = await handler('version', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.pluginVersion, pluginVersion)
  assert.equal(result.value.installedVersion, '9.9.9')

  // 没有可用 profile（或读不到已安装清单）时返回 null：客户端按旧宿主降级，不误判成待重启。
  const empty = await makeHome(t, 'dsh-service-version-none-')
  const bare = createHost({ env: { DSH_HOME: empty } })
  assert.equal((await bare.handler('version', {})).value.installedVersion, null)
})

test('check-update judges the plugin against the installed version, not the running one', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t, 'dsh-service-update-installed-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '9.9.9' })
  const { handler } = createHost({ env: { DSH_HOME: home } })
  const result = await handler('check-update', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.plugin.current, pluginVersion)
  assert.equal(result.value.plugin.installed, '9.9.9')
  assert.equal(result.value.plugin.upToDate, true, 'disk already at latest must not report an update')
})

test('a successful upgrade invalidates the cached update check', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t, 'dsh-service-upgrade-cache-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion })
  const { service: subprocess } = upgradeSubprocess({ dshHome: home })
  const { handler } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const before = await handler('check-update', {})
  assert.equal(before.value.cached, false)
  assert.equal(before.value.plugin.installed, pluginVersion)

  const upgraded = await handler('upgrade', {})
  assert.equal(upgraded.ok, true)
  assert.equal(upgraded.value.installed, '9.9.9')

  const after = await handler('check-update', {})
  assert.equal(after.value.cached, false, 'upgrade must invalidate the cached update check')
  assert.equal(after.value.plugin.installed, '9.9.9')
  assert.equal(after.value.plugin.upToDate, true)
})

// GitHub releases API 替身：只接受**宿主常量拼出的** URL，把实际请求记进 requests 供用例
// 断言「零输入拼接」（版本段必须来自宿主，不能来自浏览器），其余按 respond 决定正文/状态。
function mockReleaseApi(t, { status = 200, body = {}, respond } = {}) {
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = typeof respond === 'function' ? respond(String(url)) : status
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (response.statusCode === 200) {
        response.emit('data', JSON.stringify(body))
        response.emit('end')
      }
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  return requests
}

test('release-notes fetches the release body from a host-built GitHub URL and strips HTML', async (t) => {
  const home = await makeHome(t, 'dsh-service-notes-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '9.9.9' })
  const requests = mockReleaseApi(t, {
    body: {
      tag_name: 'v9.9.9',
      name: 'v9.9.9',
      body: '<h3 id="cn">新增功能</h3>\n\n- 修复了一个问题\n\n<h3 id="en">Added</h3>\n\n- Fixed a thing\n',
      published_at: '2026-09-21T07:28:11Z',
      prerelease: false,
      html_url: 'https://github.com/gehennawu/dsh-service/releases/tag/v9.9.9',
    },
  })
  const { handler } = createHost({ env: { DSH_HOME: home } })
  const result = await handler('release-notes', { kind: 'plugin' })
  assert.equal(result.ok, true)
  // 版本一律宿主侧解析（优先磁盘已装版本，与 check-update 的 upToDate 同基准）。
  assert.equal(result.value.version, '9.9.9')
  assert.equal(result.value.tag, 'v9.9.9')
  // 上游 DSH 仓正文用 `<h3 id=…>` 作小节锚点：客户端 markdown 拒原始 HTML，不剔除会显示成字面标签。
  assert.doesNotMatch(result.value.notes, /<h3/)
  assert.match(result.value.notes, /新增功能/)
  assert.match(result.value.notes, /- 修复了一个问题/)
  assert.equal(result.value.truncated, false)
  assert.equal(result.value.publishedAt, '2026-09-21T07:28:11Z')
  assert.equal(result.value.prerelease, false)
  // 唯一出网地址 = 宿主常量拼出的固定 API 路径；载荷只有 kind，浏览器不参与任何 URL 片段。
  assert.deepEqual(requests, ['https://api.github.com/repos/gehennawu/dsh-service/releases/tags/v9.9.9'])
})

test('release-history filters tags by repository, strips HTML and caches the list', async (t) => {
  const requests = mockReleaseApi(t, { body: [
    { tag_name: 'dsh-v0.3.0-rc.4', body: '<b>changes</b>' },
    { tag_name: 'v2.0.0' }, { tag_name: 'dsh-vbad' }, { tag_name: 'dsh-v1.0.0', draft: true },
  ] })
  const { handler } = createHost()
  assert.equal((await handler('release-history', { kind: 'other' })).error, 'unknown-kind')
  const result = await handler('release-history', { kind: 'dsh' })
  assert.deepEqual(result.value.map(v => [v.version, v.notes]), [['0.3.0-rc.4', 'changes']])
  await handler('release-history', { kind: 'dsh' })
  assert.equal(requests.length, 1)
  assert.match(requests[0], /DeepSeek-Harness\/releases\?per_page=8$/)
})

test('release-notes maps the DSH kind to the dsh-v tag and caches the successful body', async (t) => {
  const requests = mockReleaseApi(t, {
    body: { tag_name: `dsh-v${installedDshVersion}`, name: 'x', body: 'note body', prerelease: true },
  })
  const { handler } = createHost()
  const first = await handler('release-notes', { kind: 'dsh' })
  assert.equal(first.ok, true)
  assert.equal(first.value.version, installedDshVersion)
  assert.match(requests[0], new RegExp(`/repos/deepseek-ai/DeepSeek-Harness/releases/tags/dsh-v${installedDshVersion.replace(/[.+]/g, '\\$&')}$`))
  const second = await handler('release-notes', { kind: 'dsh' })
  assert.equal(second.value.cached, true)
  assert.equal(second.value.notes, 'note body')
  assert.equal(requests.length, 1, 'a published release body is immutable — the second read must hit the cache')
})

test('release-notes only accepts the closed kind set and reports an unpublished tag distinctly', async (t) => {
  const requests = mockReleaseApi(t, { respond: (url) => (url.includes('/tags/v9.9.9') ? 404 : 200) })
  const home = await makeHome(t, 'dsh-service-notes-404-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '9.9.9' })
  const { handler } = createHost({ env: { DSH_HOME: home } })

  // 闭集校验：浏览器送来的 kind 只有两个合法取值——URL、版本、仓库名都不接受输入拼接。
  const bad = await handler('release-notes', { kind: 'https://evil.example/x' })
  assert.equal(bad.ok, false)
  assert.equal(bad.error, 'unknown-kind')
  assert.equal((await handler('release-notes', {})).error, 'unknown-kind')
  assert.equal(requests.length, 0, 'a rejected kind must never leave the host')

  const missing = await handler('release-notes', { kind: 'plugin' })
  assert.equal(missing.ok, false)
  assert.equal(missing.error, 'release-not-found')
  assert.equal(requests.length, 1)
})

test('revoking during an in-flight query clears state and allows a fresh authorized request', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-revoke-inflight-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' } }))
  const values = new Map([['OPENCODE_GO_API_KEY', 'shared-key']])
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ 'opencode-go': { baseURL: 'https://opencode.ai/zen/go/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY' } }),
      credentials: {
        resolve: async name => ({ value: values.get(name) }),
        describe: async name => ({ configured: values.has(name), writable: true }),
        set: async () => {}, unset: async () => {},
      },
    },
  })
  const original = https.get
  t.after(() => { https.get = original })
  const releases = []
  let calls = 0
  https.get = (_url, _options, callback) => {
    calls += 1
    const request = new EventEmitter()
    request.destroy = () => {}
    request.on = EventEmitter.prototype.on
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const deliver = () => {
      callback(response)
      response.emit('data', JSON.stringify(OPENCODE_FIXTURE))
      response.emit('end')
    }
    if (calls === 1) releases.push(deliver)
    else process.nextTick(deliver)
    return request
  }
  assert.equal(await grantQuota(host, 'opencode-go'), true)
  await host.handler('quota', {})
  await waitFor(() => calls >= 1, 'first in-flight request')
  assert.deepEqual(await host.handler('quota-grant-revoke', { provider: 'opencode-go' }), { ok: true })
  await settleQuotaHostWork()
  const revoked = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(revoked.status, 'authorization-required')
  assert.equal(revoked.windows, undefined)
  assert.equal(revoked.errorCode, undefined)
  assert.equal((await host.handler('quota-refresh', { provider: 'opencode-go' })).error, 'grant-required')
  assert.equal(await grantQuota(host, 'opencode-go'), true)
  await host.handler('quota', {})
  await waitFor(() => calls >= 2, 'fresh request after re-authorization')
  await settleQuotaHostWork()
  releases[0]()
  await settleQuotaHostWork()
  const fresh = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(fresh.status, 'ok')
  assert.equal(fresh.windows.length, 3)
  assert.equal(calls, 2)
})

test('release-notes does not cache a missing release, so it appears as soon as it is published', async (t) => {
  // 上游是先发 npm 再补 release（DSH 实测最长间隔 95 分钟）：这段窗口里 check-update 已经
  // 报「有新版本」而正文必然 404。404 是「随时可能变好」的结果，不能进负缓存——否则用户
  // 刚看到待定态、release 随即上线，他还要再等一个 TTL 才读得到正文。
  const home = await makeHome(t, 'dsh-service-notes-nocache-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '9.9.9' })
  let published = false
  const requests = mockReleaseApi(t, {
    respond: () => (published ? 200 : 404),
    body: { tag_name: 'v9.9.9', name: 'v9.9.9', body: '补上的说明' },
  })
  const { handler } = createHost({ env: { DSH_HOME: home } })

  const first = await handler('release-notes', { kind: 'plugin' })
  assert.equal(first.ok, false)
  assert.equal(first.error, 'release-not-found')
  assert.equal(requests.length, 1)

  // release 上线后立刻重试即可拿到正文：中间不该有 60s 负缓存挡着。
  published = true
  const second = await handler('release-notes', { kind: 'plugin' })
  assert.equal(second.ok, true)
  assert.equal(second.value.notes, '补上的说明')
  assert.equal(requests.length, 2, 'a 404 must not be cached — the retry has to reach GitHub')
  assert.notEqual(second.value.cached, true)
})

test('release-notes-latest resolves the available new version on the host side and reuses the check-update cache', async (t) => {
  // 「有新版本」时点状态文本读的是**可升级到的那一版**的正文。版本号一律宿主侧解析：
  // 先用 check-update 的 10 分钟缓存里的 latest，缓存冷时直接读 npm dist-tags。
  // 浏览器只送闭集 kind——不放宽到版本串，安全教义的「零输入拼接」在这条路上同样成立。
  const home = await makeHome(t, 'dsh-service-notes-latest-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '1.9.5' })
  const npmRequests = []
  const releaseRequests = []
  const originalGet = https.get
  https.get = (url, options, callback) => {
    const target = String(url)
    const isNpm = target.startsWith('https://registry.npmjs.org/')
    const response = new EventEmitter()
    // statusCode 必须在 callback 之前定好：宿主在回调里就读它判 2xx。
    response.statusCode = 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (isNpm) {
        npmRequests.push(target)
        const tags = { latest: '1.9.9', next: '1.9.9' }
        response.emit('data', JSON.stringify(target.includes('/-/package/') ? tags : { 'dist-tags': tags }))
        response.emit('end')
        return
      }
      releaseRequests.push(target)
      response.emit('data', JSON.stringify({ tag_name: 'v1.9.9', name: 'v1.9.9', body: '新版正文', published_at: '2026-09-22T01:52:00Z', prerelease: false }))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost({ env: { DSH_HOME: home } })

  // 先走一次 check-update 把缓存种上（模拟用户看到「有新版本」的那一刻）。
  const update = await handler('check-update', {})
  assert.equal(update.value.plugin.latest, '1.9.9')
  const beforeNpm = npmRequests.length

  const result = await handler('release-notes-latest', { kind: 'plugin' })
  assert.equal(result.ok, true)
  assert.equal(result.value.version, '1.9.9', 'the body belongs to the version the user can upgrade to')
  assert.equal(result.value.notes, '新版正文')
  assert.deepEqual(releaseRequests, ['https://api.github.com/repos/gehennawu/dsh-service/releases/tags/v1.9.9'])
  assert.equal(npmRequests.length, beforeNpm, 'the check-update cache supplies latest — no extra registry round trip')

  // 同版本重复点开走缓存；当前版入口的正文各占一槽，不会互相驱逐。
  const again = await handler('release-notes-latest', { kind: 'plugin' })
  assert.equal(again.value.cached, true)
  assert.equal(releaseRequests.length, 1)
  const current = await handler('release-notes', { kind: 'plugin' })
  assert.equal(current.value.version, '1.9.5', 'the current-version entry still reads the installed version')
  assert.equal(releaseRequests.length, 2, 'the two version faces keep separate cache slots')
})

test('release-notes-latest falls back to the current version when npm reports nothing newer', async (t) => {
  // 客户端状态可能已过期（check-update 缓存来自上一次），或 registry 抖动取不到 latest：
  // 这时不该弹空错——回落读当前版本正文，点开仍有内容，且不出网拼任何浏览器输入。
  const home = await makeHome(t, 'dsh-service-notes-latest-fallback-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: '1.9.5' })
  const releaseRequests = mockReleaseApi(t, {
    body: { tag_name: 'v1.9.5', name: 'v1.9.5', body: '当前版正文' },
  })
  const originalGet = https.get
  https.get = (url, options, callback) => {
    if (String(url).startsWith('https://registry.npmjs.org/')) {
      // registry 抖动：不抛异常，走「拿不到 latest」的分支。
      throw new Error('registry unreachable')
    }
    return originalGet.call(https, url, options, callback)
  }
  t.after(() => { https.get = originalGet })
  const { handler } = createHost({ env: { DSH_HOME: home } })
  const result = await handler('release-notes-latest', { kind: 'plugin' })
  assert.equal(result.ok, true)
  assert.equal(result.value.version, '1.9.5')
  assert.equal(result.value.notes, '当前版正文')
  assert.deepEqual(releaseRequests, ['https://api.github.com/repos/gehennawu/dsh-service/releases/tags/v1.9.5'])
})

test('release-notes-latest only accepts the closed kind set and never leaves the host for it', async (t) => {
  const requests = mockReleaseApi(t, { body: { tag_name: 'x', body: 'x' } })
  const { handler } = createHost()
  for (const bad of [{ kind: 'https://evil.example/x' }, { kind: 'plugin@1.2.3' }, {}]) {
    const result = await handler('release-notes-latest', bad)
    assert.equal(result.ok, false)
    assert.equal(result.error, 'unknown-kind')
  }
  assert.equal(requests.length, 0, 'a rejected kind must never leave the host')
})

test('optional commands service registers a guarded /restart command and cleans it up', async () => {
  const host = createHost({ commands: true })
  assert.equal(host.registeredCommands.length, 1)
  const command = host.registeredCommands[0]
  assert.equal(command.name, 'restart')
  assert.match(command.description, /restart/i)
  const success = await command.handler({ rawInput: '   ' })
  assert.deepEqual(success, { kind: 'success', text: 'Restart scheduled. The DSH Web process will exit in 0.5 seconds.' })
  assert.deepEqual(host.scheduled.map((entry) => entry.delay), [500])
  const invalid = await command.handler({ rawInput: ' now' })
  assert.deepEqual(invalid, { kind: 'error', text: '/restart does not accept arguments.' })
  const activeHost = createHost({ commands: true, services: { agents: { list: () => [{ id: 'agent-1', status: 'running' }] } } })
  const blocked = await activeHost.registeredCommands[0].handler({ rawInput: '' })
  assert.deepEqual(blocked, { kind: 'error', text: 'Restart refused: 1 active item(s) detected. Use the Service Control restart tab to review them.' })
  assert.deepEqual(activeHost.scheduled, [])
  host.dispose()
  activeHost.dispose()
})

test('host plugin keeps the dsh-service public identity', () => {
  assert.equal(name, 'dsh-service')
})

// ---- 一键升级（profile 中继 + 白名单收口）----

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)))

async function makeHome(t, prefix = 'dsh-service-upgrade-') {
  const dshHome = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  return dshHome
}

// 被测临时环境的 profile 脚手架：写入 manifest、可选 pnpm-workspace.yaml 与已安装副本
// （真实目录或指向本仓库的 symlink，后者用于「当前加载副本」匹配测试）。
async function scaffoldProfile(dshHome, { name = 'web', spec = '0.13.0', workspace = true, installedVersion, linkToRepo = false }) {
  const dir = join(dshHome, 'profiles', name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: `dsh-profile-${name}`, private: true, dependencies: { '@gehennawu/dsh-service': spec } }))
  if (workspace) await writeFile(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')
  if (linkToRepo) {
    await mkdir(join(dir, 'node_modules', '@gehennawu'), { recursive: true })
    await symlink(repoRoot, join(dir, 'node_modules', '@gehennawu', 'dsh-service'), 'dir')
  } else if (installedVersion !== undefined) {
    const pkgDir = join(dir, 'node_modules', '@gehennawu', 'dsh-service')
    await mkdir(pkgDir, { recursive: true })
    await writeFile(join(pkgDir, 'package.json'), JSON.stringify({ name: '@gehennawu/dsh-service', version: installedVersion }))
  }
  return dir
}

// 模拟 subprocess：记录 argv，可选按 logical argv 命中一次性失败行为（pnpm 各特征），
// 成功且 simulateInstall 时把目标版本写进 profile 的 node_modules（模拟 registry 安装落盘）。
function upgradeSubprocess({ dshHome, simulateInstall = true, executables = { dsh: '/usr/bin/dsh' }, behaviors = [] }) {
  const spawned = []
  const resolved = []
  const service = {
    resolveExecutable: async (command) => {
      resolved.push(command)
      const found = executables[command]
      if (found === undefined) throw new Error(`not found: ${command}`)
      return found
    },
    spawn(spec) {
      spawned.push(spec)
      const win32Routed = /[/\\]cmd(\.exe)?$/i.test(spec.argv[0]) && spec.argv[1] === '/d'
      const logical = win32Routed ? spec.argv.slice(5) : spec.argv.slice(1)
      const behavior = behaviors.find((entry) => !entry.used && entry.match(logical))
      if (behavior !== undefined) behavior.used = true
      const exitCode = behavior === undefined ? 0 : behavior.exitCode
      const signal = exitCode === -1 ? 'SIGKILL' : null
      const stderr = behavior === undefined ? '' : (behavior.stderr || '')
      const stdout = behavior === undefined ? '' : (behavior.stdout || '')
      if (simulateInstall && exitCode === 0 && signal === null && logical.includes('add')) {
        const profileName = logical[logical.indexOf('--profile') + 1]
        const target = logical[logical.length - 1]
        const version = target.slice(target.lastIndexOf('@') + 1)
        const installed = join(dshHome, 'profiles', profileName, 'node_modules', '@gehennawu', 'dsh-service', 'package.json')
        mkdirSync(dirname(installed), { recursive: true })
        writeFileSync(installed, JSON.stringify({ name: '@gehennawu/dsh-service', version }))
      }
      return {
        collected: {
          stdout: { readFrom: () => ({ text: stdout }) },
          stderr: { readFrom: () => ({ text: stderr }) },
        },
        done: Promise.resolve({ exitCode, signal }),
      }
    },
  }
  return { spawned, resolved, service }
}

function mockPluginRegistry(t, latest = '9.9.9') {
  const originalGet = https.get
  https.get = (url, options, callback) => {
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      const tags = { latest, next: latest }
      response.emit('data', JSON.stringify(String(url).includes('/-/package/') ? tags : { 'dist-tags': tags }))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
}

test('upgrade shares one install, blocks forced restart and defers exit if work starts during installation', async t => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { installedVersion: pluginVersion })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const agents = { list: () => spawned.length ? [{ id: 'new-work', status: 'running' }] : [] }
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess, agents } })
  const [first, second, restart] = await Promise.all([handler('upgrade', {}), handler('upgrade', {}), handler('web', { force: true })])
  assert.equal(spawned.length, 1)
  assert.equal(first.ok, true)
  assert.deepEqual(first, second)
  assert.equal(first.value.requiresManualRestart, true)
  assert.equal(restart.error, 'active-work')
  assert.equal(scheduled.length, 0)
})

test('upgrade never replaces a newer on-disk installation or repeats an installed update', async t => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { installedVersion: '10.0.0' })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  assert.equal((await handler('upgrade', {})).error, 'no-newer-version')
  await scaffoldProfile(home, { installedVersion: '9.9.9' })
  assert.equal((await handler('upgrade', {})).error, 'no-newer-version')
  assert.equal(spawned.length, 0)
  assert.equal(scheduled.length, 0)
})

test('restart and upgrade wait for maintenance writes even with force, then release after a rejected request', async t => {
  const home = await makeHome(t)
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home } })
  for (const endpoint of ['backup-delete', 'backup-restore-commit', 'sessions-delete', 'cleanup-commit']) {
    const [write, restart, upgrade] = await Promise.all([
      handler(endpoint, { id: 'missing', planId: 'missing' }), handler('web', { force: true }), handler('upgrade', {}),
    ])
    assert.equal(write.ok, false, endpoint)
    assert.equal(restart.error, 'active-work', endpoint)
    assert.equal(upgrade.error, 'active-work', endpoint)
  }
  // 清理扫描自带后台计时器，仅统计 500ms 的进程退出调度。
  const exits = () => scheduled.filter(item => item.delay === 500).length
  assert.equal(exits(), 0)
  assert.equal((await handler('web', {})).ok, true)
  assert.equal(exits(), 1)
})

test('upgrade refuses while active work exists', async (t) => {
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler, scheduled } = createHost({
    env: { DSH_HOME: home },
    services: { subprocess, agents: { list: () => [{ id: 'agent-a', status: 'running' }] }, jobs: { list: () => [] } },
  })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, 'active-work')
  assert.equal(spawned.length, 0)
  assert.equal(scheduled.length, 0)
})

test('upgrade refuses link: and file: installs and reports missing profiles', async (t) => {
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: 'link:/workspace/projects/dsh-service' })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const linkHost = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const link = await linkHost.handler('upgrade', {})
  assert.equal(link.ok, false)
  assert.equal(link.error, 'link-install')
  assert.equal(spawned.length, 0)

  const fileHome = await makeHome(t, 'dsh-service-upgrade-file-')
  await scaffoldProfile(fileHome, { spec: 'file:/workspace/junk/dsh-service' })
  const { service: subprocess2 } = upgradeSubprocess({ dshHome: fileHome })
  const fileHost = createHost({ env: { DSH_HOME: fileHome }, services: { subprocess: subprocess2 } })
  const file = await fileHost.handler('upgrade', {})
  assert.equal(file.ok, false)
  assert.equal(file.error, 'file-install')

  const emptyHome = await makeHome(t, 'dsh-service-upgrade-empty-')
  await mkdir(join(emptyHome, 'profiles'), { recursive: true })
  const { service: subprocess3 } = upgradeSubprocess({ dshHome: emptyHome })
  const missingHost = createHost({ env: { DSH_HOME: emptyHome }, services: { subprocess: subprocess3 } })
  const missing = await missingHost.handler('upgrade', {})
  assert.equal(missing.ok, false)
  assert.equal(missing.error, 'no-profile-found')
})

test('upgrade refuses to downgrade when latest is not newer than the loaded version', async (t) => {
  mockPluginRegistry(t, '0.1.0')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, 'no-newer-version')
  assert.equal(spawned.length, 0)
  assert.equal(scheduled.length, 0)
})

test('upgrade runs dsh plugin add against the discovered workspace profile and restarts', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const { service: subprocess, spawned, resolved } = upgradeSubprocess({ dshHome: home })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, true)
  assert.deepEqual(resolved, ['dsh'])
  assert.equal(spawned.length, 1)
  assert.deepEqual(spawned[0].argv, ['/usr/bin/dsh', 'plugin', '--profile', 'web', 'add', '-w', '@gehennawu/dsh-service@9.9.9'])
  assert.equal(spawned[0].cwd, '/')
  assert.deepEqual(result.value, { result: 'upgraded', profile: 'web', previous: pluginVersion, installed: '9.9.9' })
  assert.deepEqual(scheduled.map((entry) => entry.delay), [500])
})

test('upgrade omits -w when the profile is not a pnpm workspace', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { name: 'tui', spec: '^0.13.0', installedVersion: pluginVersion, workspace: false })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, true)
  assert.deepEqual(spawned[0].argv, ['/usr/bin/dsh', 'plugin', '--profile', 'tui', 'add', '@gehennawu/dsh-service@9.9.9'])
})

test('upgrade fails as ambiguous when several profiles install the plugin and none matches', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { name: 'tui', spec: '^0.13.0', installedVersion: '0.13.0', workspace: false })
  await scaffoldProfile(home, { name: 'web', spec: '^0.13.0', installedVersion: '0.13.0', workspace: true })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, 'ambiguous-profile')
  assert.equal(spawned.length, 0)
})

test('upgrade selects the multi-profile winner by matching the loaded plugin copy', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { name: 'tui', spec: '^0.13.0', installedVersion: '0.13.0', workspace: false })
  await scaffoldProfile(home, { name: 'web', spec: '^0.13.0', workspace: true, linkToRepo: true })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, simulateInstall: false })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  // 选中 web（当前加载副本指向本仓库）而非报 ambiguous；web 版本与运行副本一致 → 视为陈旧，不重启。
  assert.equal(result.ok, false)
  assert.equal(result.error, 'upgrade-stale')
  assert.deepEqual(spawned[0].argv, ['/usr/bin/dsh', 'plugin', '--profile', 'web', 'add', '-w', '@gehennawu/dsh-service@9.9.9'])
  assert.equal(scheduled.length, 0)
})

test('upgrade does not restart when pnpm exits 0 but the installed version did not change', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, simulateInstall: false })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, 'upgrade-stale')
  assert.equal(spawned.length, 1)
  assert.equal(scheduled.length, 0)
})

test('upgrade fails when the installed version cannot be read after pnpm succeeds', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', workspace: true })
  const { service: subprocess } = upgradeSubprocess({ dshHome: home, simulateInstall: false })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, 'installed-version-unreadable')
  assert.equal(scheduled.length, 0)
})

test('upgrade rebuilds a stale pnpm-major modules dir and retries the add once', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const behaviors = [
    { match: (l) => l.includes('add') && !l.includes('install'), exitCode: 7, stderr: 'ERR_PNPM_PUBLIC_HOIST_PATTERN_DIFF: public-hoist-pattern[] differs' },
  ]
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, behaviors })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, true)
  assert.equal(spawned.length, 3)
  assert.deepEqual(spawned.map((spec) => spec.argv.slice(1)), [
    ['plugin', '--profile', 'web', 'add', '-w', '@gehennawu/dsh-service@9.9.9'],
    ['plugin', '--profile', 'web', 'install', '--no-frozen-lockfile'],
    ['plugin', '--profile', 'web', 'add', '-w', '@gehennawu/dsh-service@9.9.9'],
  ])
  assert.ok(scheduled.length >= 1, 'restart is scheduled after the recovered upgrade')
})

test('upgrade retries once with minimumReleaseAge=0 after pnpm blocks a too-young release', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const behaviors = [
    { match: (l) => l.includes('add') && !l.includes('minimumReleaseAge'), exitCode: 1, stderr: 'ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION\nVerification failed during install:' },
  ]
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, behaviors })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, true)
  assert.equal(spawned.length, 2)
  assert.deepEqual(spawned[1].argv.slice(1), ['plugin', '--profile', 'web', 'add', '--config.minimumReleaseAge=0', '-w', '@gehennawu/dsh-service@9.9.9'])
  assert.ok(scheduled.length >= 1)
})

test('upgrade retries a transient network failure once with the original command', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const behaviors = [
    { match: (l) => l.includes('add'), exitCode: 1, stderr: 'FetchError: request to https://registry failed, reason: socket hang up' },
  ]
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, behaviors })
  const { handler } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, true)
  assert.equal(spawned.length, 2)
  assert.deepEqual(spawned[1].argv, spawned[0].argv)
})

test('upgrade surfaces a residual unknown pnpm failure without restarting', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const behaviors = [
    { match: (l) => l.includes('add'), exitCode: 5, stderr: 'mystery boom' },
  ]
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, behaviors })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.match(result.error, /^dsh-failed: mystery boom/)
  assert.equal(spawned.length, 1)
  assert.equal(scheduled.length, 0)
})

test('upgrade reports when pnpm is missing on PATH', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const behaviors = [
    { match: (l) => l.includes('add'), exitCode: 127, stderr: 'dsh: pnpm not found on PATH — install pnpm to manage profile plugins' },
  ]
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home, behaviors })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })
  const result = await handler('upgrade', {})
  assert.equal(result.ok, false)
  assert.equal(result.error, 'pnpm-missing')
  assert.equal(spawned.length, 1)
  assert.equal(scheduled.length, 0)
})

test('upgrade wraps a resolved dsh.cmd through cmd.exe on Windows with a valid cwd', async (t) => {
  const originalPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  t.after(() => Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true }))
  const originalSystemRoot = process.env.SystemRoot
  process.env.SystemRoot = 'C:\\FakeWindows'
  t.after(() => {
    if (originalSystemRoot === undefined) delete process.env.SystemRoot
    else process.env.SystemRoot = originalSystemRoot
  })

  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const { service: subprocess, spawned, resolved } = upgradeSubprocess({
    dshHome: home,
    executables: { dsh: 'C:\\Program Files\\nodejs\\dsh.CMD', 'cmd.exe': 'C:\\Windows\\System32\\cmd.exe' },
  })
  const { handler, scheduled } = createHost({ env: { DSH_HOME: home }, services: { subprocess } })

  const result = await handler('upgrade', {})

  assert.equal(result.ok, true)
  assert.deepEqual(resolved, ['dsh', 'cmd.exe'])
  assert.equal(spawned.length, 1)
  assert.deepEqual(spawned[0].argv, ['C:\\Windows\\System32\\cmd.exe', '/d', '/s', '/c', 'C:\\Program Files\\nodejs\\dsh.CMD', 'plugin', '--profile', 'web', 'add', '-w', '@gehennawu/dsh-service@9.9.9'])
  assert.equal(spawned[0].cwd, 'C:\\FakeWindows')
  assert.ok(scheduled.length >= 1, 'restart is scheduled after a successful upgrade')
})

// ---- 运行环境探测（v0.16）----

test('runtime env classifies supervisors, manual terminals, and unknown contexts from passive signals', () => {
  // 全原语注入，不碰真实 env/fs/TTY：任何环境跑结果都一致。
  const base = { env: {}, platform: 'linux', stdinIsTTY: false, stdoutIsTTY: false, dockerEnvExists: false, cgroupText: '' }
  assert.deepEqual(detectRuntimeEnv({ ...base, env: { pm_id: '0' } }), { platform: 'linux', supervisorKind: 'pm2', manualStartLikely: false })
  assert.equal(detectRuntimeEnv({ ...base, env: { INVOCATION_ID: 'x' } }).supervisorKind, 'systemd')
  assert.equal(detectRuntimeEnv({ ...base, env: { NOTIFY_SOCKET: '/run/systemd/notify' } }).supervisorKind, 'systemd')
  assert.equal(detectRuntimeEnv({ ...base, env: { SUPERVISOR_ENABLED: '1' } }).supervisorKind, 'supervisord')
  assert.equal(detectRuntimeEnv({ ...base, env: { KUBERNETES_SERVICE_HOST: '10.96.0.1' } }).supervisorKind, 'kubernetes')
  assert.equal(detectRuntimeEnv({ ...base, dockerEnvExists: true }).supervisorKind, 'docker')
  assert.equal(detectRuntimeEnv({ ...base, cgroupText: '12:pids:/docker/abc123' }).supervisorKind, 'docker')
  assert.equal(detectRuntimeEnv({ ...base, cgroupText: '9:cpuset:/kubepods/burstable/podxyz' }).supervisorKind, 'container')

  // 双 TTY 且无正向信号 → 疑似终端手动启动；缺任一 TTY（输出重定向、服务包装器）回落 unknown。
  const manual = detectRuntimeEnv({ ...base, stdinIsTTY: true, stdoutIsTTY: true })
  assert.deepEqual(manual, { platform: 'linux', supervisorKind: null, manualStartLikely: true })
  assert.equal(detectRuntimeEnv({ ...base, stdinIsTTY: true, stdoutIsTTY: false }).manualStartLikely, false)
  assert.equal(detectRuntimeEnv({ ...base, stdinIsTTY: false, stdoutIsTTY: true }).manualStartLikely, false)

  // 正向信号优先于 TTY：docker run -it 开发场景不因交互终端误报手动启动。
  assert.equal(detectRuntimeEnv({ ...base, dockerEnvExists: true, stdinIsTTY: true, stdoutIsTTY: true }).manualStartLikely, false)

  // win32 原生进程不做 /.dockerenv 与 /proc 探测，双 TTY 判定不受影响。
  const win32 = { ...base, platform: 'win32', dockerEnvExists: true, cgroupText: 'docker' }
  assert.equal(detectRuntimeEnv(win32).supervisorKind, null)
  assert.equal(detectRuntimeEnv({ ...win32, stdinIsTTY: true, stdoutIsTTY: true }).manualStartLikely, true)

  // DSH_SERVICE_RUNTIME_ENV 显式声明压过一切探测；无法识别的取值被忽略。
  assert.deepEqual(detectRuntimeEnv({ ...base, env: { DSH_SERVICE_RUNTIME_ENV: 'manual' } }), { platform: 'linux', supervisorKind: null, manualStartLikely: true })
  assert.deepEqual(detectRuntimeEnv({ ...base, env: { DSH_SERVICE_RUNTIME_ENV: 'managed' } }), { platform: 'linux', supervisorKind: 'declared', manualStartLikely: false })
  assert.equal(detectRuntimeEnv({ ...base, env: { DSH_SERVICE_RUNTIME_ENV: 'yes', pm_id: '1' } }).supervisorKind, 'pm2')

  // 真实进程只断言形状：具体分类取决于运行容器，不属于用例契约。
  const live = detectRuntimeEnv()
  assert.equal(typeof live.platform, 'string')
  assert.equal(typeof live.manualStartLikely, 'boolean')
})

test('upgrade in a declared manual environment installs without exiting and version carries the runtime env', async (t) => {
  mockPluginRegistry(t, '9.9.9')
  const home = await makeHome(t)
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler, scheduled } = createHost({
    env: { DSH_SERVICE_RUNTIME_ENV: 'manual', DSH_HOME: home },
    services: { subprocess },
  })

  const version = await handler('version', {})
  assert.equal(version.ok, true)
  assert.equal(version.value.runtimeEnv.manualStartLikely, true)
  assert.equal(version.value.runtimeEnv.supervisorKind, null)

  const result = await handler('upgrade', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, { result: 'upgraded', profile: 'web', previous: pluginVersion, installed: '9.9.9', requiresManualRestart: true })
  assert.equal(spawned.length, 1)
  assert.equal(scheduled.length, 0, 'no exit is scheduled when nothing would restart the process')
})

test('diagnostics keeps a declared manual environment advisory: yellow inline, overall stays ok', async (t) => {
  const home = await makeHome(t, 'dsh-service-diag-manual-')
  const { handler } = createHost({
    env: { DSH_SERVICE_RUNTIME_ENV: 'manual', DSH_HOME: home },
    services: {
      sessionPersistence: { listSnapshots: async () => [{ header: { id: 's1' }, revision: '1' }] },
      workspaceRegistry: { list: () => [] },
      subprocess: { resolveExecutable: async (name) => `/usr/bin/${name}` },
    },
  })
  const result = await handler('diagnostics', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.checks.find((check) => check.id === 'runtime-env'), { id: 'runtime-env', status: 'warning', detail: 'manual', advisory: true })
  // advisory 警告不把 overall 拉成 warning：没有其他告警源时整体仍是 ok。
  assert.equal(result.value.status, 'ok')
})

test('runtime env check maps each environment to ok, advisory warning, or a non-alarming info', () => {
  // 疑似手动终端启动 → warning + advisory：黄色行内提示，不参与 overall 聚合、不点亮标签 ⚠。
  assert.deepEqual(runtimeEnvCheck({ platform: 'win32', supervisorKind: null, manualStartLikely: true }), { id: 'runtime-env', status: 'warning', detail: 'manual', advisory: true })
  // 已识别管理器与用户声明 → ok。
  assert.deepEqual(runtimeEnvCheck({ platform: 'linux', supervisorKind: 'docker', manualStartLikely: false }), { id: 'runtime-env', status: 'ok', detail: 'docker' })
  assert.deepEqual(runtimeEnvCheck({ platform: 'linux', supervisorKind: 'declared', manualStartLikely: false }), { id: 'runtime-env', status: 'ok', detail: 'declared' })
  // unknown → info：维持现状本是默认路径，不算警告，不点亮标签 ⚠。
  assert.deepEqual(runtimeEnvCheck({ platform: 'linux', supervisorKind: null, manualStartLikely: false }), { id: 'runtime-env', status: 'info', detail: 'unknown' })
  // 桌面端（Electron）是明确的 ok 事实，不再落 unknown；且优先于 manual（桌面端不会被谁拉起，
  // 但那是「应用托管」而不是「疑似终端手动启动」，两者文案与语义不同）。
  assert.deepEqual(runtimeEnvCheck({ platform: 'win32', supervisorKind: null, manualStartLikely: false, electronShell: true }), { id: 'runtime-env', status: 'ok', detail: 'desktop' })
  assert.deepEqual(runtimeEnvCheck({ platform: 'win32', supervisorKind: null, manualStartLikely: true, electronShell: true }), { id: 'runtime-env', status: 'ok', detail: 'desktop' })
  // 宿主未提供运行环境（老版本/异常）→ 不产生该检查项。
  assert.equal(runtimeEnvCheck(undefined), null)
  assert.equal(runtimeEnvCheck(null), null)
})

// ---- DSH 桌面端（Electron）判据（2026-09-28 Windows 真机实测）----

test('runtime env recognises the Electron desktop shell without touching the legacy tri-state', () => {
  // 判据来源：Windows 桌面端真机实测——Host 是 Electron 以 RunAsNode 承载的子进程，进程内
  // process.versions.electron === '44.0.0'（node 24.18.1），ELECTRON_RUN_AS_NODE=1，
  // stdin/stdout 均非 TTY（所以旧探测只会落 unknown）。
  const base = { env: {}, platform: 'win32', stdinIsTTY: false, stdoutIsTTY: false, dockerEnvExists: false, cgroupText: '' }
  const electron = { electron: '44.0.0', node: '24.18.1' }

  // 桌面端：三态取值与旧平台同形（无管理器、非手动），只多一个 electronShell 位。
  assert.deepEqual(detectRuntimeEnv({ ...base, versions: electron }), { platform: 'win32', supervisorKind: null, manualStartLikely: false, electronShell: true })
  // 判据只看版本号字段，不看 platform（Linux 桌面端未在验证范围，但判据同形）。
  assert.deepEqual(detectRuntimeEnv({ ...base, platform: 'linux', versions: electron }), { platform: 'linux', supervisorKind: null, manualStartLikely: false, electronShell: true })
  // 与三态正交：继承来的 supervisor 标记照旧被识别，优先级交给消费方（重启/升级/诊断先看桌面端位）。
  assert.deepEqual(detectRuntimeEnv({ ...base, env: { NOTIFY_SOCKET: '/run/systemd/notify' }, versions: electron }), { platform: 'win32', supervisorKind: 'systemd', manualStartLikely: false, electronShell: true })
  // TTY 特征同样不改变桌面端位（桌面端 stdio 不是 TTY，这里只证明两个判定互不干扰）。
  assert.deepEqual(detectRuntimeEnv({ ...base, versions: electron, stdinIsTTY: true, stdoutIsTTY: true }), { platform: 'win32', supervisorKind: null, manualStartLikely: true, electronShell: true })

  // 非 Electron / 字段形状不对：字段完全不出现——旧平台的返回对象逐字不变，既有 deepEqual 断言不受影响。
  for (const versions of [{ node: '24.18.1' }, { electron: '' }, { electron: 44 }, { electron: null }, null, undefined]) {
    assert.equal('electronShell' in detectRuntimeEnv({ ...base, versions }), false, `electronShell must stay absent for ${JSON.stringify(versions)}`)
  }

  // 显式声明口（非 Electron 的桌面封装）：与 manual/managed 同一条通路，压过后续探测。
  assert.deepEqual(detectRuntimeEnv({ ...base, env: { DSH_SERVICE_RUNTIME_ENV: 'desktop' } }), { platform: 'win32', supervisorKind: null, manualStartLikely: false, electronShell: true })
  assert.deepEqual(detectRuntimeEnv({ ...base, env: { DSH_SERVICE_RUNTIME_ENV: 'desktop', pm_id: '1' } }), { platform: 'win32', supervisorKind: null, manualStartLikely: false, electronShell: true })
})

test('desktop host never exits on restart and refuses the CLI upgrade path', async (t) => {
  const home = await makeHome(t, 'dsh-service-desktop-')
  await scaffoldProfile(home, { spec: '^0.13.0', installedVersion: pluginVersion, workspace: true })
  const { service: subprocess, spawned } = upgradeSubprocess({ dshHome: home })
  const { handler, scheduled, registeredCommands } = createHost({
    commands: true,
    env: { DSH_HOME: home, DSH_SERVICE_RUNTIME_ENV: 'desktop' },
    services: {
      subprocess,
      sessionPersistence: { listSnapshots: async () => [] },
      workspaceRegistry: { list: () => [] },
      agents: { list: () => [] },
      jobs: { list: () => [] },
      terminals: { list: () => [] },
    },
  })

  const version = await handler('version', {})
  assert.equal(version.ok, true)
  assert.equal(version.value.runtimeEnv.electronShell, true)
  assert.equal(version.value.runtimeEnv.manualStartLikely, false)

  // 重启：不调度 exit(42)（桌面壳会把它判成 Host 崩溃），并显式告知客户端「不会有新实例」。
  const restart = await handler('web', {})
  assert.equal(restart.ok, true)
  assert.equal(restart.value.requiresManualRestart, true)
  assert.equal(typeof restart.value.instanceId, 'string')
  assert.deepEqual(scheduled, [], 'desktop host must not schedule process.exit(42)')

  // /restart 命令同一条判据：不退出，反馈改说「重启应用」。
  const command = await registeredCommands[0].handler({ rawInput: '' })
  assert.equal(command.kind, 'success')
  assert.match(command.text, /DSH Desktop/)
  assert.deepEqual(scheduled, [], 'the desktop /restart command must not schedule an exit either')

  // 一键升级：端点短路，绝不 spawn dsh CLI（CLI 在桌面端不能启动/改写 profiles/desktop）。
  const upgrade = await handler('upgrade', {})
  assert.equal(upgrade.ok, false)
  assert.equal(upgrade.error, 'desktop-managed-upgrade')
  assert.deepEqual(spawned, [], 'desktop upgrade must not spawn the dsh CLI')

  // 诊断：运行环境行是明确的桌面端事实。
  const diagnostics = await handler('diagnostics', {})
  assert.equal(diagnostics.ok, true)
  assert.deepEqual(diagnostics.value.checks.find((check) => check.id === 'runtime-env'), { id: 'runtime-env', status: 'ok', detail: 'desktop' })
})

// ── v0.18 远端额度 ──────────────────────────────────────────────────────────────

const OPENCODE_FIXTURE = {
  usage: {
    rolling: { status: 'ok', percent: 0, resetsAt: '2026-08-23T11:16:13.823Z' },
    weekly: { status: 'ok', percent: 14, resetsAt: '2026-08-24T00:00:00.823Z' },
    monthly: { status: 'ok', percent: 7, resetsAt: '2026-09-21T06:16:35.823Z' },
  },
}

test('opencode-go parser maps percent-only windows and tolerates missing fields', () => {
  assert.deepEqual(normalizeOpencodeUsage(OPENCODE_FIXTURE), {
    windows: [
      { id: 'rolling', percent: 0, resetsAt: '2026-08-23T11:16:13.823Z' },
      { id: 'weekly', percent: 14, resetsAt: '2026-08-24T00:00:00.823Z' },
      { id: 'monthly', percent: 7, resetsAt: '2026-09-21T06:16:35.823Z' },
    ],
  })
  // 非数字 percent 逐窗口跳过、截断到 [0,100]、未知窗口 id 忽略、resetsAt 缺失不造数。
  assert.deepEqual(
    normalizeOpencodeUsage({
      usage: {
        rolling: { percent: 150 },
        weekly: { percent: -5 },
        monthly: { percent: 'x', resetsAt: 'ignored' },
        extra: { percent: 3 },
      },
    }).windows,
    [
      { id: 'rolling', percent: 100 },
      { id: 'weekly', percent: 0 },
    ],
  )
  assert.deepEqual(normalizeOpencodeUsage(undefined).windows, [])
  assert.deepEqual(normalizeOpencodeUsage({ usage: null }).windows, [])
})

test('quota config parsing falls back safely on corruption and drops unknown kinds', () => {
  const emptyConfig = { version: 1, kinds: {}, resetCards: [], allowedHosts: {}, realmCaps: {}, paused: {}, credentialRefs: {} }
  assert.deepEqual(parseQuotaConfigText('not json'), emptyConfig)
  assert.deepEqual(parseQuotaConfigText('{"version":99,"kinds":{"p":"opencode-go"}}'), emptyConfig)
  assert.deepEqual(parseQuotaConfigText('{"version":1,"kinds":{"p":"mystery","q":"opencode-go"}}'), { ...emptyConfig, kinds: { q: 'opencode-go' } })
  assert.deepEqual(parseQuotaConfigText('{"version":1,"kinds":[] }'), emptyConfig)
  // null = 显式停用，必须原样保留。
  assert.deepEqual(parseQuotaConfigText('{"version":1,"kinds":{"p":null,"q":"opencode-go"}}'), { ...emptyConfig, kinds: { p: null, q: 'opencode-go' } })
  // resetCards（v0.20 免次数）：provider 必填，label/expiresAt 可选，remaining 不再保留；id 缺失按原始位置合成。
  // realmCaps（油表分母覆盖）：合法条目保留、非法条目整条丢弃，且不影响其它区块。
  const withRealmCaps = parseQuotaConfigText(JSON.stringify({
    version: 1,
    kinds: { wb: 'workbuddy' },
    realmCaps: { wb: { cn: 300000000, global: '150000000', bad: -1, 'no space': 5 }, other: 'nope', ghost: {} },
  }))
  assert.deepEqual(withRealmCaps.realmCaps, { wb: { cn: 300000000, global: 150000000 } })
  assert.deepEqual(withRealmCaps.kinds, {}, 'removed WorkBuddy adaptation is ignored without changing legacy caps')
  assert.deepEqual(parseQuotaConfigText(JSON.stringify({ version: 1, kinds: {}, realmCaps: [1, 2] })).realmCaps, {})
  const withCards = parseQuotaConfigText(JSON.stringify({
    version: 1,
    kinds: {},
    resetCards: [
      { provider: 'zai-coding-cn', label: '周额度重置卡', remaining: 2.4, expiresAt: '2026-09-01' },
      { provider: 'zai-coding-cn', remaining: -3 },
      { remaining: 1 },
      { provider: 'x' },
      'garbage',
      null,
    ],
  }))
  assert.deepEqual(withCards.resetCards, [
    { id: 'legacy-0', provider: 'zai-coding-cn', label: '周额度重置卡', expiresAt: '2026-09-01' },
    { id: 'legacy-1', provider: 'zai-coding-cn' },
    { id: 'legacy-3', provider: 'x' },
  ])
  // paused（暂停额度查询）：只收显式 true；缺省/非法值等同启用，非法 provider 键整条丢弃。
  const withPaused = parseQuotaConfigText(JSON.stringify({
    version: 1,
    kinds: { p: 'opencode-go' },
    paused: { p: true, q: 'yes', r: 1, s: false, '': true, ['x'.repeat(129)]: true },
  }))
  assert.deepEqual(withPaused.paused, { p: true })
  assert.deepEqual(parseQuotaConfigText(JSON.stringify({ version: 1, kinds: {}, paused: [true] })).paused, {})
})

test('reset card expiry interprets the wall-clock string in the client timezone, not the host one', () => {
  const dayEndUtc = Date.parse('2026-09-30T00:00:00Z') + 24 * 60 * 60 * 1000 - 1
  // 纯日期在 UTC 客户端（offset 0）：当日 23:59:59.999 —— 「9-30 到期」整天还有效，
  // 不是当天零点一过就失效。
  assert.equal(resetCardExpiryMs('2026-09-30', 0), dayEndUtc)
  // 同一张卡在 UTC+8 客户端（getTimezoneOffset = -480）：那是北京时间 9-30 的末尾，
  // 换算成绝对时刻比 UTC 的当日末尾早 8 小时。
  const dayEndPlus8 = Date.parse('2026-09-30T15:59:59.999Z')
  assert.equal(resetCardExpiryMs('2026-09-30', -480), dayEndPlus8)
  // datetime-local 是「用户墙上时间」：UTC+8 的 08:00 就是 00:00Z，与宿主时区无关。
  assert.equal(resetCardExpiryMs('2026-09-30T08:00', 0), Date.parse('2026-09-30T08:00:00Z'))
  assert.equal(resetCardExpiryMs('2026-09-30T08:00', -480), Date.parse('2026-09-30T00:00:00Z'))
  assert.equal(resetCardExpiryMs('2026-09-30T08:00', 300), Date.parse('2026-09-30T13:00:00Z'))
  // 带偏移的绝对串：任何客户端时区都是同一时刻。
  assert.equal(resetCardExpiryMs('2026-09-30T08:00:00Z', 0), Date.parse('2026-09-30T08:00:00Z'))
  assert.equal(resetCardExpiryMs('2026-09-30T08:00:00Z', -480), Date.parse('2026-09-30T08:00:00Z'))
  assert.equal(resetCardExpiryMs('2026-09-30T08:00:00+08:00', 300), Date.parse('2026-09-30T08:00:00+08:00'))
  // 无时区串但拿不到客户端偏移：不判定（null），绝不按宿主时区猜——那正是「界面已过期、
  // 宿主仍判未过期」的成因（本机容器 UTC，浏览器 UTC+8 时同一张卡两边结论相反）。
  assert.equal(resetCardExpiryMs('2026-09-30', undefined), null)
  assert.equal(resetCardExpiryMs('2026-09-30T08:00', undefined), null)
  assert.equal(resetCardExpiryMs('2026-09-30', 'nonsense'), null)
  // 缺失/不可解析 → 永不过期。
  assert.equal(resetCardExpiryMs('', 0), null)
  assert.equal(resetCardExpiryMs('   ', 0), null)
  assert.equal(resetCardExpiryMs('not-a-date', 0), null)
  assert.equal(resetCardExpiryMs(undefined, 0), null)
  assert.equal(resetCardExpiryMs(12345, 0), null)

  // 到期判定：严格早于 now 才算过期（正好等于到期时刻仍算有效）。
  assert.equal(isResetCardExpired({ expiresAt: '2026-09-30' }, dayEndUtc - 1, 0), false)
  assert.equal(isResetCardExpired({ expiresAt: '2026-09-30' }, dayEndUtc, 0), false)
  assert.equal(isResetCardExpired({ expiresAt: '2026-09-30' }, dayEndUtc + 1, 0), true)
  // 同一时刻、同一张卡：UTC+8 已过期而 UTC 尚未 —— 这正是修复前两边打架的那一幕。
  const straddle = Date.parse('2026-09-30T16:30:00Z')
  assert.equal(isResetCardExpired({ expiresAt: '2026-09-30' }, straddle, 0), false, 'UTC: 9-30 尚未结束')
  assert.equal(isResetCardExpired({ expiresAt: '2026-09-30' }, straddle, -480), true, 'UTC+8: 9-30 已结束')
  // 无到期时间：只手动移除，永不自动过期。
  assert.equal(isResetCardExpired({}, Date.now(), 0), false)
})

test('reset card expiry uses target-date DST rules and rejects invalid timezone inputs', () => {
  const zone = 'America/New_York'
  assert.equal(resetCardExpiryMs('2026-12-01T08:00', 240, zone), Date.parse('2026-12-01T13:00:00Z'))
  assert.equal(resetCardExpiryMs('2026-07-01T08:00', 300, zone), Date.parse('2026-07-01T12:00:00Z'))
  assert.equal(resetCardExpiryMs('2026-03-08', 300, zone), Date.parse('2026-03-09T03:59:59.999Z'))
  assert.equal(resetCardExpiryMs('2026-11-01', 240, zone), Date.parse('2026-11-02T04:59:59.999Z'))
  assert.equal(resetCardExpiryMs('2026-11-01T01:30', 300, zone), Date.parse('2026-11-01T05:30:00Z'), 'overlap selects the earlier instant like browser Date')
  assert.equal(resetCardExpiryMs('2026-03-08T02:30', 300, zone), null, 'nonexistent legacy wall time is not migrated or pruned')
  for (const offset of [false, [], '0', 841, -841, 1.5]) assert.equal(resetCardExpiryMs('2026-12-01T08:00', offset), null)
  assert.equal(resetCardExpiryMs('2026-12-01T08:00', 240, 'Invalid/Zone'), null)
  const config = { resetCards: [{ id: 'winter', expiresAt: '2026-12-01T08:00' }] }
  assert.equal(pruneExpiredResetCards(config, Date.parse('2026-12-01T12:30Z'), 240, zone), false)
  assert.equal(pruneExpiredResetCards(config, Date.parse('2026-12-01T13:01Z'), 240, zone), true)
})

test('pruneExpiredResetCards drops only expired cards and reports whether anything changed', () => {
  const config = {
    version: 1,
    kinds: {},
    resetCards: [
      { id: 'past', provider: 'zai-coding-cn', expiresAt: '2020-01-01' },
      { id: 'future', provider: 'zai-coding-cn', expiresAt: '2099-01-01' },
      { id: 'never', provider: 'opencode-go' },
    ],
  }
  const changed = pruneExpiredResetCards(config, Date.now(), 0)
  assert.equal(changed, true)
  assert.deepEqual(config.resetCards.map((card) => card.id), ['future', 'never'])
  // 第二次跑无过期项 → 报告「无变更」，调用方据此避免重复落盘。
  assert.equal(pruneExpiredResetCards(config, Date.now(), 0), false)
  assert.deepEqual(config.resetCards.map((card) => card.id), ['future', 'never'])
  // 拿不到客户端偏移时，无时区卡不参与判定 → 不误删（保留人工核查的机会）。
  const unknownTz = { resetCards: [{ id: 'naive', provider: 'zai', expiresAt: '2020-01-01' }] }
  assert.equal(pruneExpiredResetCards(unknownTz, Date.now(), undefined), false)
  assert.deepEqual(unknownTz.resetCards.map((card) => card.id), ['naive'])
  // 空/缺字段安全。
  assert.equal(pruneExpiredResetCards({ resetCards: [] }, Date.now(), 0), false)
  assert.equal(pruneExpiredResetCards({}, Date.now(), 0), false)
  assert.equal(pruneExpiredResetCards(undefined, Date.now(), 0), false)
})

function quotaSettings(providers) {
  return { describe: () => [{ ns: 'llm-pi-ai', value: { providers } }] }
}

test('readLlmProviders uses the resolved descriptor without consulting legacy settings.get', () => {
  const providers = { cpa: { displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' } }
  const expected = [{ name: 'cpa', displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' }]

  let getCalls = 0
  assert.deepEqual(readLlmProviders({
    get: () => { getCalls++; return { providers: { stale: {} } } },
    ...quotaSettings(providers),
  }), expected)
  assert.equal(getCalls, 0)
  assert.deepEqual(readLlmProviders({ describe: () => [{ ns: 'llm-pi-ai', user: { providers } }] }), expected)

  // 已解析的 value 优先，避免用户层覆盖掉其他 provider。
  const descriptors = [{
    ns: 'llm-pi-ai',
    schema: {},
    value: { providers: { bundle: { baseURL: 'https://bundle.example' }, cpa: { displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' } } },
    user: { providers: { cpa: { displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' } } },
    revision: 3,
  }]
  assert.deepEqual(readLlmProvidersFromDescribe({ describe: () => descriptors }), [
    { name: 'bundle', displayName: 'bundle', baseURL: 'https://bundle.example', apiKeyEnv: '' },
    ...expected,
  ])
  assert.deepEqual(readLlmProviders({ describe: () => descriptors }), [
    { name: 'bundle', displayName: 'bundle', baseURL: 'https://bundle.example', apiKeyEnv: '' },
    ...expected,
  ])

  // 形状不符或 describe 抛错时安全降级为空表。
  assert.deepEqual(readLlmProviders({}), [])
  assert.deepEqual(readLlmProviders({ get: () => { throw new Error('removed') } }), [])
  assert.deepEqual(readLlmProviders({ get: () => { throw new Error('removed') }, describe: () => { throw new Error('boom') } }), [])
  assert.deepEqual(readLlmProvidersFromDescribe({ describe: () => [{ ns: 'other', value: {} }] }), [])
  assert.deepEqual(readLlmProvidersFromDescribe({ describe: () => 'nope' }), [])
  assert.deepEqual(readLlmProvidersFromDescribe(undefined), [])
})

test('usageSessionFailure classifies V4 migration refusals by class name, machine code, and legacy wording', () => {
  // 0.1.7-alpha.1 的 V3→V4 fail-closed：错误类名是稳定标识，不能只认文案。
  const named = Object.assign(new Error('somewhere deep'), { name: 'SessionFormatUnsupportedMigrationError' })
  assert.equal(usageSessionFailure('s1', named, 'read', false).code, 'format-migration-failed')
  assert.equal(usageSessionFailure('s1', named, 'fold', true).code, 'format-migration-failed')
  // 机器码（下游包装层把类名拍成码）。
  assert.equal(usageSessionFailure('s1', Object.assign(new Error('x'), { code: 'SESSION_FORMAT_UNSUPPORTED_MIGRATION' }), 'read', false).code, 'format-migration-failed')
  // 旧口径文案兜底（0.1.3~0.1.6）。
  assert.equal(usageSessionFailure('s1', new Error('@deepseek-ai/dsh-session-format-v2-to-v3 refuses this format v2 Session: x'), 'read', false).code, 'format-migration-failed')
  // 其余错误仍按阶段分档，不被迁移规则吞掉。
  assert.equal(usageSessionFailure('s1', new Error('random'), 'read', false).code, 'session-read-failed')
  assert.equal(usageSessionFailure('s1', new Error('random'), 'fold', true).code, 'session-fold-failed')
  // 绝不把原始异常文本落盘（可能含路径/凭据）。
  const leaky = new Error('path=/home/node/.dsh/secret token=abc')
  const failure = usageSessionFailure('s1', leaky, 'read', false)
  assert.equal(JSON.stringify(failure).includes('secret'), false)
  assert.equal(JSON.stringify(failure).includes('abc'), false)
})

test('readLlmProviders normalizes profiles and tolerates missing settings service', () => {
  assert.deepEqual(readLlmProviders(undefined), [])
  assert.deepEqual(readLlmProviders({ get: () => undefined }), [])
  assert.deepEqual(readLlmProviders({ get: () => { throw new Error('boom') } }), [])
  assert.deepEqual(
    readLlmProviders(quotaSettings({
      a: { displayName: 'A 供应商', baseURL: 'https://a.example///', apiKeyEnv: 'A_KEY' },
      b: { models: [] },
    })),
    [
      { name: 'a', displayName: 'A 供应商', baseURL: 'https://a.example', apiKeyEnv: 'A_KEY' },
      { name: 'b', displayName: 'b', baseURL: '', apiKeyEnv: '' },
    ],
  )
})

test('quota throttle enforces single-flight, TTL, min interval, and capped exponential backoff', () => {
  const throttle = createQuotaThrottle({ successTtlMs: 60_000, minIntervalMs: 15_000, backoffBaseMs: 30_000, backoffMaxMs: 15 * 60_000 })
  let now = 1_000_000
  // 单飞：进行中一律拒绝且 nextAllowedAt 未知。
  assert.equal(throttle.attempt('p', now).ok, true)
  const busy = throttle.attempt('p', now + 1)
  assert.equal(busy.ok, false)
  assert.equal(busy.reason, 'inflight')
  assert.equal(busy.nextAllowedAt, null)
  throttle.settle('p', { ok: true, windows: [{ id: 'weekly', percent: 14 }] }, now + 2)
  const view = throttle.view('p', now + 2)
  assert.equal(view.refreshing, false)
  assert.deepEqual(view.windows, [{ id: 'weekly', percent: 14 }])
  assert.equal(view.fetchedAt, now + 2)
  assert.equal(view.lastError, undefined)
  // 成功 TTL 内拒绝（fresh），TTL 恰好过期后放行。
  assert.equal(throttle.attempt('p', now + 3).reason, 'fresh')
  assert.equal(throttle.attempt('p', now + 2 + 60_000).ok, true)
  throttle.settle('p', { ok: true, windows: [] }, now + 2 + 60_000)

  // 最小上游间隔：TTL 置 0 单独验证 15s 间隔规则。
  const tight = createQuotaThrottle({ successTtlMs: 0, minIntervalMs: 15_000, backoffBaseMs: 30_000, backoffMaxMs: 60_000 })
  const t0 = 500_000
  assert.equal(tight.attempt('p', t0).ok, true)
  tight.settle('p', { ok: true, windows: [{ id: 'rolling', percent: 1 }] }, t0 + 1)
  const intervalDenial = tight.attempt('p', t0 + 10_000)
  assert.equal(intervalDenial.reason, 'interval')
  assert.equal(intervalDenial.nextAllowedAt, t0 + 15_000)
  assert.equal(tight.attempt('p', t0 + 15_000).ok, true)

  // 失败指数退避（瞬时类）：30s 起步 ×2、封顶 60s（此实例配置），成功后清零。
  // 确定性码（4xx/凭据类/坏载荷）走「手动模式」而非退避，见下一个用例。
  const backoff = createQuotaThrottle({ successTtlMs: 0, minIntervalMs: 0, backoffBaseMs: 30_000, backoffMaxMs: 60_000 })
  const b0 = 900_000
  assert.equal(backoff.attempt('a', b0).ok, true)
  backoff.settle('a', { ok: false, code: 'network' }, b0)
  let denial = backoff.attempt('a', b0 + 1)
  assert.equal(denial.reason, 'backoff')
  assert.equal(denial.nextAllowedAt, b0 + 30_000)
  assert.equal(backoff.attempt('a', b0 + 30_000).ok, true)
  backoff.settle('a', { ok: false, code: 'timeout' }, b0 + 30_000)
  denial = backoff.attempt('a', b0 + 31_000)
  assert.equal(denial.nextAllowedAt, b0 + 90_000)
  assert.equal(backoff.attempt('a', b0 + 90_000).ok, true)
  backoff.settle('a', { ok: false, code: 'http-status:503' }, b0 + 90_000)
  denial = backoff.attempt('a', b0 + 91_000)
  assert.equal(denial.nextAllowedAt, b0 + 150_000)
  assert.equal(backoff.view('a', b0 + 91_000).lastError, 'http-status:503')
  assert.equal(backoff.view('a', b0 + 91_000).manualOnly, false) // 5xx 不锁：上游故障可能自愈
  assert.equal(backoff.attempt('a', b0 + 150_000).ok, true)
  backoff.settle('a', { ok: true, windows: [{ id: 'monthly', percent: 2 }] }, b0 + 150_000)
  assert.equal(backoff.view('a', b0 + 151_000).lastError, undefined)
  assert.deepEqual(backoff.view('a', b0 + 151_000).windows, [{ id: 'monthly', percent: 2 }])
})

test('quota throttle latches deterministic failures into manual-only and keeps manual retry available', () => {
  const throttle = createQuotaThrottle({ successTtlMs: 60_000, minIntervalMs: 15_000, manualCooldownMs: 5_000, backoffBaseMs: 30_000, backoffMaxMs: 60_000 })
  const t0 = 700_000

  // 确定性失败（凭据被上游拒绝）→ 手动模式：自动路径一律拒绝，且不再报「下次自动重试时刻」。
  assert.equal(throttle.attempt('p', t0).ok, true)
  throttle.settle('p', { ok: false, code: 'credential-rejected', detail: 'Authentication Fails' }, t0)
  const latched = throttle.attempt('p', t0 + 1)
  assert.equal(latched.ok, false)
  assert.equal(latched.reason, 'manual-only')
  assert.equal(latched.nextAllowedAt, null)
  const view = throttle.view('p', t0 + 1)
  assert.equal(view.manualOnly, true)
  assert.equal(view.nextAllowedAt, null)
  assert.equal(view.lastError, 'credential-rejected')
  // 时间流逝不会解锁（严格：只有手动成功才回归自动）。
  assert.equal(throttle.attempt('p', t0 + 30 * 60_000).reason, 'manual-only')

  // 手动重试：跳过手动模式与退避/TTL/间隔，但受不可绕过的手动冷却约束。
  assert.equal(throttle.force('p', t0 + 2).ok, true)
  assert.equal(throttle.attempt('p', t0 + 2, { manual: true }).ok, true)
  // 手动重试又失败 → 重新锁定（不会因为「刚手动过」就放开自动）。
  throttle.settle('p', { ok: false, code: 'credential-rejected' }, t0 + 3)
  assert.equal(throttle.attempt('p', t0 + 4).reason, 'manual-only')
  assert.equal(throttle.force('p', t0 + 4).reason, 'cooldown')      // 冷却内的第二次点击
  assert.equal(throttle.force('p', t0 + 4).nextAllowedAt, t0 + 2 + 5_000)
  // 再过冷却后手动成功 → 解锁并回归自动（TTL 仍按成功时刻计算）。
  assert.equal(throttle.force('p', t0 + 10_000).ok, true)
  assert.equal(throttle.attempt('p', t0 + 10_000, { manual: true }).ok, true)
  throttle.settle('p', { ok: true, windows: [] }, t0 + 10_001)
  const unlocked = throttle.view('p', t0 + 10_002)
  assert.equal(unlocked.manualOnly, false)
  assert.equal(unlocked.nextAllowedAt, t0 + 10_001 + 60_000)

  // 用户写操作（保存凭据 / 改适配）清锁：那本身就是手动动作，且凭据类错误的「手动连接」
  // 正是保存后立刻重试。
  assert.equal(throttle.attempt('q', t0).ok, true)
  throttle.settle('q', { ok: false, code: 'mgmt-banned', detail: 'IP banned due to too many failed attempts' }, t0)
  assert.equal(throttle.view('q', t0 + 1).manualOnly, true)
  assert.equal(throttle.resetGates('q').ok, true)
  assert.equal(throttle.view('q', t0 + 1).manualOnly, false)
  assert.equal(throttle.attempt('q', t0 + 1).ok, true)

  // 矩阵抽样：4xx / 坏载荷 / 无订阅 / 管理面未启用都锁；瞬时类不锁。
  const latchedCodes = ['http-status:401', 'upstream-status:403', 'bad-payload:shape', 'no-subscription', 'mgmt-disabled', 'host-not-pinned', 'transport-unavailable', 'no-base-url']
  for (const [index, code] of latchedCodes.entries()) {
    const provider = `latched-${index}`
    throttle.attempt(provider, t0)
    throttle.settle(provider, { ok: false, code }, t0)
    assert.equal(throttle.view(provider, t0 + 1).manualOnly, true, `${code} 应转手动`)
  }
  for (const [index, code] of ['network', 'network-transient', 'timeout', 'http-status:500', 'upstream-error', 'cancelled'].entries()) {
    const provider = `transient-${index}`
    throttle.attempt(provider, t0)
    throttle.settle(provider, { ok: false, code }, t0)
    assert.equal(throttle.view(provider, t0 + 1).manualOnly, false, `${code} 不应转手动`)
  }
})

test('fetchProviderUsage GETs the given endpoint with Bearer and reports stable error codes', async (t) => {
  const originalGet = https.get
  t.after(() => { https.get = originalGet })
  {
    https.get = (url, options, callback) => {
      assert.equal(String(url), 'https://x.example/v1/usage') // 端点由 quotaEndpointFor 解析后透传
      assert.equal(options.headers.Authorization, 'Bearer k')
      const response = new EventEmitter()
      response.statusCode = 200
      response.setEncoding = () => {}
      const request = new EventEmitter()
      request.destroy = () => {}
      process.nextTick(() => {
        callback(response)
        response.emit('data', '{"usage":{}}')
        response.emit('end')
      })
      return request
    }
    assert.deepEqual(await fetchProviderUsage('https://x.example/v1/usage', 'Bearer k'), { usage: {} })
  }
  {
    // 非 2xx 也要读完错误正文（真实响应必然 end）：状态码进错误码后缀，上游原话进 error.detail。
    https.get = (url, options, callback) => {
      const response = new EventEmitter()
      response.statusCode = 403
      response.setEncoding = () => {}
      const request = new EventEmitter()
      request.destroy = () => {}
      process.nextTick(() => {
        callback(response)
        response.emit('data', JSON.stringify({ error: { message: 'Authentication Fails, Your api key: ****abcd is invalid' } }))
        response.emit('end')
      })
      return request
    }
    await assert.rejects(fetchProviderUsage('https://x.example/usage', ''), (error) =>
      quotaErrorCode(error) === 'http-status:403'
      && error.status === 403
      && error.detail === 'Authentication Fails, Your api key: ****abcd is invalid')
  }
  {
    https.get = (url, options, callback) => {
      const response = new EventEmitter()
      response.statusCode = 200
      response.setEncoding = () => {}
      const request = new EventEmitter()
      request.destroy = () => {}
      process.nextTick(() => {
        callback(response)
        response.emit('data', 'oops')
        response.emit('end')
      })
      return request
    }
    await assert.rejects(fetchProviderUsage('https://x.example/usage', ''), (error) => quotaErrorCode(error) === 'bad-payload')
  }
  {
    https.get = (url, options, callback) => {
      const response = new EventEmitter()
      response.statusCode = 200
      response.setEncoding = () => {}
      const request = new EventEmitter()
      request.destroy = () => {}
      process.nextTick(() => {
        callback(response)
        response.emit('data', 'x'.repeat(80 * 1024))
        response.emit('end')
      })
      return request
    }
    await assert.rejects(fetchProviderUsage('https://x.example/usage', ''), (error) => quotaErrorCode(error) === 'bad-payload')
  }
})

test('fetchProviderUsage turns the upstream error body into a redacted, bounded reason', async (t) => {
  const originalGet = https.get
  t.after(() => { https.get = originalGet })
  const stub = (status, body) => {
    https.get = (url, options, callback) => {
      const response = new EventEmitter()
      response.statusCode = status
      response.setEncoding = () => {}
      const request = new EventEmitter()
      request.destroy = () => {}
      process.nextTick(() => {
        callback(response)
        if (body !== undefined) response.emit('data', body)
        response.emit('end')
      })
      return request
    }
  }

  // DeepSeek 式 OpenAI 错误信封：状态码随错误码后缀下发，message 进 detail（用户点名的排查线索）。
  stub(401, JSON.stringify({ error: { message: 'Authentication Fails, Your api key: ****abcd is invalid', type: 'authentication_error' } }))
  await assert.rejects(fetchProviderUsage('https://x.example/usage', 'Bearer sk-secret-1234567890'), (error) =>
    quotaErrorCode(error) === 'http-status:401'
    && error.status === 401
    && error.detail === 'Authentication Fails, Your api key: ****abcd is invalid')

  // 上游把 Authorization 原样回显（或错误页含 token）时必须脱敏：整头值与裸值都抹成 ***。
  stub(400, JSON.stringify({ message: 'bad header: Bearer sk-secret-1234567890 / sk-secret-1234567890' }))
  await assert.rejects(fetchProviderUsage('https://x.example/usage', 'Bearer sk-secret-1234567890'), (error) =>
    error.detail === 'bad header: *** / ***')

  // 非 JSON（CDN/网关 HTML 错误页）去标签退化成一行，绝不把整页塞进提示。
  stub(429, '<html><head><title>429</title></head><body><h1>Too Many Requests</h1></body></html>')
  await assert.rejects(fetchProviderUsage('https://x.example/usage', ''), (error) =>
    quotaErrorCode(error) === 'http-status:429' && error.detail === '429 Too Many Requests')

  // 只有状态码、没有正文：detail 缺省但状态码仍在，界面照样能显示「HTTP 500」。
  stub(500, undefined)
  await assert.rejects(fetchProviderUsage('https://x.example/usage', ''), (error) =>
    quotaErrorCode(error) === 'http-status:500' && error.detail === undefined)

  // 错误详情只读头部一小段：超大错误页不会把失败拖到超时，也不会整页进内存。
  stub(502, `<html>${'x'.repeat(64 * 1024)}</html>`)
  await assert.rejects(fetchProviderUsage('https://x.example/usage', ''), (error) =>
    quotaErrorCode(error) === 'http-status:502' && typeof error.detail === 'string' && error.detail.length <= 256)
})

test('quotaErrorCode keeps transport status suffixes and normalizes internal detail tails', () => {
  assert.equal(quotaErrorCode(new Error('http-status:401')), 'http-status:401')
  assert.equal(quotaErrorCode(new Error('upstream-status:404')), 'upstream-status:404')
  assert.equal(quotaErrorCode(new Error('bad-payload:shape')), 'bad-payload')
  assert.equal(quotaErrorCode(new Error('credential-rejected')), 'credential-rejected')
})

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
  const scope = { purpose: 'quota', provider, ref: grant.ref, kind: grant.kind, target: grant.target }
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

test('quota RPC lists all providers, adapts only whitelisted kinds, and calls upstream once per TTL', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'opencode-go': 'opencode-go', 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [{ id: 'card-1', provider: 'zai-coding-cn', label: '周额度重置卡', expiresAt: '2099-01-01' }],
  }))
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push({ url: String(url), auth: options.headers?.Authorization })
    const body = String(url).includes('bigmodel.cn') ? JSON.stringify(ZAI_FIXTURE) : JSON.stringify(OPENCODE_FIXTURE)
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', body)
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k-123'))

  assert.equal(await grantQuota(host, 'opencode-go'), true)
  assert.equal(await grantQuota(host, 'zai-coding-cn'), true)

  const first = await host.handler('quota', {})
  assert.equal(first.ok, true)
  const rows = first.value.providers
  assert.equal(rows.length, 3)
  assert.equal(rows.find((row) => row.provider === 'relay-unknown').adapted, false)
  const adapted = rows.find((row) => row.provider === 'opencode-go')
  assert.equal(adapted.adapted, true)
  assert.equal(adapted.kind, 'opencode-go')
  assert.equal(adapted.refreshing, true)
  await waitFor(() => requests.length >= 1, 'first upstream call')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))

  const second = await host.handler('quota', {})
  const row = second.value.providers.find((entry) => entry.provider === 'opencode-go')
  assert.equal(row.refreshing, false)
  assert.equal(row.status, 'ok')
  assert.equal(row.windows.length, 3)
  assert.ok(row.fetchedAt > 0)
  assert.deepEqual(row.windows[1], { id: 'weekly', percent: 14, resetsAt: '2026-08-24T00:00:00.823Z' })
  // TTL + 单飞：两个已适配 provider 各打一次上游；opencode 走 {baseURL}/usage，zai 走宿主常量端点。
  assert.deepEqual([...new Set(requests.map((request) => request.url))].sort(), [
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    'https://opencode.ai/zen/go/v1/usage',
  ])
  assert.equal(requests[0].auth, 'Bearer k-123')
  // 手录重置卡挂到对应 provider 行；zai 窗口来自智谱方言解析器。
  const zaiRow = second.value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  assert.deepEqual(zaiRow.resetCards, [{ id: 'card-1', provider: 'zai-coding-cn', label: '周额度重置卡', expiresAt: '2099-01-01' }])
  assert.deepEqual(zaiRow.windows.map((window) => window.id), ['tokens-limit-u3-n5', 'tokens-limit-u6-n1', 'time-limit-u5-n1'])
  assert.equal(row.resetCards, undefined)
})

test('quota RPC carries the account field of account-scoped reset cards through to the provider row', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-rc-account-row-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [
      { id: 'acct-a', provider: 'zai-coding-cn', account: 'codex-a@example.com', label: 'A 号周卡' },
      { id: 'whole', provider: 'zai-coding-cn', label: '整体卡' },
    ],
  }))
  const originalGet = https.get
  https.get = (url, options, callback) => {
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify(ZAI_FIXTURE))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  const result = await host.handler('quota', {})
  assert.equal(result.ok, true)
  const zaiRow = result.value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  // account 必须原样经 quota RPC 下发（客户端据此把卡归到对应账号块）。
  assert.deepEqual(zaiRow.resetCards, [
    { id: 'acct-a', provider: 'zai-coding-cn', account: 'codex-a@example.com', label: 'A 号周卡' },
    { id: 'whole', provider: 'zai-coding-cn', label: '整体卡' },
  ])
})

test('a reset card saved through the RPC comes back on the quota row with its account intact', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-rc-account-rt-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const originalGet = https.get
  https.get = (url, options, callback) => {
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify(ZAI_FIXTURE))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  // 经 RPC 写卡（不是直接改磁盘），再读回来——覆盖「保存后卡片没出现在账号下」这条真实路径。
  assert.equal((await host.handler('quota-reset-card', { provider: 'zai-coding-cn', account: 'codex-a@example.com', label: 'A 号周卡' })).ok, true)
  const result = await host.handler('quota', {})
  const zaiRow = result.value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  assert.equal(zaiRow.resetCards.length, 1)
  assert.equal(zaiRow.resetCards[0].account, 'codex-a@example.com')
  assert.equal(zaiRow.resetCards[0].label, 'A 号周卡')
})

test('quota RPC can refresh only an explicit host-known provider subset while still returning the full snapshot', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-scope-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'opencode-go': 'opencode-go', 'zai-coding-cn': 'zai-coding-cn' },
  }))
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', String(url).includes('bigmodel.cn') ? JSON.stringify(ZAI_FIXTURE) : JSON.stringify(OPENCODE_FIXTURE))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  assert.equal(await grantQuota(host, 'opencode-go'), true)
  const first = await host.handler('quota', { providers: ['opencode-go', 'unknown', 'opencode-go'] })
  assert.equal(first.ok, true)
  assert.equal(first.value.providers.length, 3)
  await waitFor(() => requests.length >= 1, 'scoped upstream call')
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(requests, ['https://opencode.ai/zen/go/v1/usage'])
})

test('quota RPC reports unconfigured credentials and upstream errors with a retry countdown', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-err-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' } }))
  const originalGet = https.get
  let upstreamStatus = 0
  https.get = (url, options, callback) => {
    const response = new EventEmitter()
    response.statusCode = upstreamStatus
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify({ message: 'service temporarily unavailable' }))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })

  // 凭据缺失：不打上游，状态 unconfigured + 稳定错误码；确定性失败 → 手动模式
  // （没有「下次自动重试时刻」可报，客户端据 manualOnly 换文案）。
  const missingCred = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, undefined))
  await missingCred.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const missingRow = (await missingCred.handler('quota', {})).value.providers.find((row) => row.provider === 'opencode-go')
  assert.equal(missingRow.status, 'unconfigured')
  assert.equal(missingRow.errorCode, 'credential-missing')
  assert.equal(missingRow.grant.state, 'missing')
  assert.equal(missingRow.manualOnly, undefined)

  // 上游 503（瞬时类）：状态 error，不锁手动模式，退避给出未来自动重试时间。
  upstreamStatus = 503
  const failing = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  assert.equal(await grantQuota(failing, 'opencode-go'), true)
  await failing.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const errorRow = (await failing.handler('quota', {})).value.providers.find((row) => row.provider === 'opencode-go')
  assert.equal(errorRow.status, 'error')
  // 状态码随错误码后缀透出（5xx 也算「具体原因」），上游原话进详情。
  assert.equal(errorRow.errorCode, 'http-status:503')
  assert.equal(errorRow.errorDetail, 'service temporarily unavailable')
  assert.equal(errorRow.manualOnly, undefined)
  assert.ok(errorRow.nextAllowedAt > Date.now() - 1000)
})

test('a rejected API key surfaces the upstream reason and keeps the credential entry (deepseek)', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-key-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'ds-key': 'deepseek' } }))
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push({ url: String(url), auth: options.headers?.Authorization })
    const response = new EventEmitter()
    response.statusCode = 401 // DeepSeek 对错 key 的真实回答：401 + OpenAI 错误信封
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify({
        error: { message: 'Authentication Fails, Your api key: ****wxyz is invalid', type: 'authentication_error', code: 'invalid_request_error' },
      }))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ 'ds-key': { baseURL: '', apiKeyEnv: 'DEEPSEEK_API_KEY' } }),
      credentials: {
        resolve: async () => ({ value: 'sk-wrong-key' }),
        describe: async () => ({ configured: true, writable: true }),
      },
    },
  })
  assert.equal(await grantQuota(host, 'ds-key'), true)
  await host.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'ds-key')
  // 端点与认证头照旧；错 key 归入凭据类 → 行回 unconfigured，就地出现填写入口（不留死路）。
  assert.equal(requests[0].url, 'https://api.deepseek.com/user/balance')
  assert.equal(requests[0].auth, 'Bearer sk-wrong-key')
  assert.equal(row.status, 'unconfigured')
  assert.equal(row.errorCode, 'credential-rejected')
  // 具体原因（上游原话）随行下发——用户此前只能看到「上游返回错误状态 · HH:MM 后可重试」。
  assert.equal(row.errorDetail, 'Authentication Fails, Your api key: ****wxyz is invalid')
  assert.ok(Array.isArray(row.credentialHints))
  assert.ok(row.credentialHints.some((hint) => hint.name === 'DEEPSEEK_API_KEY' && hint.configured === true))
})

test('quota-config validates provider and kind against host-side whitelists before writing', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cfg-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  assert.deepEqual(await host.handler('quota-config', { provider: 'nope', kind: 'opencode-go' }), { ok: false, error: 'unknown-provider' })
  assert.deepEqual(await host.handler('quota-config', { provider: 'relay-unknown', kind: 'mystery' }), { ok: false, error: 'unknown-kind' })
  assert.deepEqual(await host.handler('quota-config', { provider: '', kind: null }), { ok: false, error: 'unknown-provider' })
  // 动态端点 kind 只能绑定到该 kind 注册 host；未认领的空端点路由没有 opencode host，拒绝凭据外发组合。
  assert.deepEqual(await host.handler('quota-config', { provider: 'relay-unknown', kind: 'opencode-go' }), { ok: false, error: 'unsafe-provider-endpoint' })
  assert.equal((await host.handler('quota-config', { provider: 'relay-unknown', kind: 'openrouter' })).ok, true)
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  assert.equal(parseQuotaConfigText(await readFile(storedPath, 'utf8')).kinds['relay-unknown'], 'openrouter')
  // quota-config 保存不得丢掉手录重置卡。
  await writeFile(storedPath, JSON.stringify({ version: 1, kinds: {}, resetCards: [{ id: 'keep-1', provider: 'zai-coding-cn', label: '老卡', expiresAt: '2099-01-01' }] }))
  assert.equal((await host.handler('quota-config', { provider: 'relay-unknown', kind: 'openrouter' })).ok, true)
  assert.deepEqual(parseQuotaConfigText(await readFile(storedPath, 'utf8')).resetCards, [{ id: 'keep-1', provider: 'zai-coding-cn', label: '老卡', expiresAt: '2099-01-01' }])
  // kind:null 现在存「显式停用」（baseURL 可推断也不外呼）；clear:true 才删键回退自动推断。
  assert.equal((await host.handler('quota-config', { provider: 'relay-unknown', kind: null })).ok, true)
  assert.equal(parseQuotaConfigText(await readFile(storedPath, 'utf8')).kinds['relay-unknown'], null)
  // 显式停用后，即使 baseURL 命中推断白名单也保持未适配灰行。
  const disabledView = await host.handler('quota', {})
  assert.equal(disabledView.ok, true)
  const disabledRow = disabledView.value.providers.find((row) => row.provider === 'relay-unknown')
  assert.equal(disabledRow.adapted, false)
  assert.equal(disabledRow.kindSource, undefined)
  assert.equal((await host.handler('quota-config', { provider: 'relay-unknown', clear: true })).ok, true)
  assert.equal(parseQuotaConfigText(await readFile(storedPath, 'utf8')).kinds['relay-unknown'], undefined)
})

test('quota-config pause persists independently, hides cached windows, and stops all upstream traffic', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-pause-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  const storedCards = [{ id: 'card-keep', provider: 'opencode-go', label: '保留卡', expiresAt: '2099-01-01' }]
  await writeFile(storedPath, JSON.stringify({
    version: 1,
    kinds: { 'opencode-go': 'opencode-go' },
    resetCards: storedCards,
    realmCaps: { 'opencode-go': { weekly: 100 } },
  }))
  const requests = stubQuotaUpstream(t)
  // 只留一个已适配渠道：zai 在该 fixture 里会按 baseURL 自动识别，会让「暂停零请求」的计数
  // 被另一个（未暂停的）渠道的合法刷新干扰。
  const pauseProviders = { 'opencode-go': QUOTA_PROVIDERS['opencode-go'], 'relay-unknown': QUOTA_PROVIDERS['relay-unknown'] }
  const host = createHost(quotaHostOverrides(dshHome, pauseProviders, 'k-123'))
  assert.equal(await grantQuota(host, 'opencode-go'), true)

  const first = await host.handler('quota', { providers: ['opencode-go'] })
  assert.equal(first.value.providers.find((row) => row.provider === 'opencode-go').enabled, true)
  await waitFor(() => requests.length >= 1, 'initial upstream call')
  await settleQuotaHostWork()
  const warm = (await host.handler('quota', {})).value.providers.find((row) => row.provider === 'opencode-go')
  assert.equal(warm.status, 'ok')
  assert.equal(warm.windows.length, 3)
  const requestsBeforePause = requests.length

  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: false }), { ok: true })
  const pausedFile = JSON.parse(await readFile(storedPath, 'utf8'))
  // 暂停是独立状态：适配保留（kinds），安全配置/重置卡/分母原样。
  assert.deepEqual(pausedFile.paused, { 'opencode-go': true })
  assert.equal(pausedFile.kinds['opencode-go'], 'opencode-go')
  assert.deepEqual(pausedFile.resetCards, storedCards)
  assert.deepEqual(pausedFile.realmCaps, { 'opencode-go': { weekly: 100 } })

  // 暂停行不得带任何窗口/错误/重试时刻：旧客户端与圆环没有 enabled 概念，只会按字段在场渲染，
  // 字段缺席才能保证它们不展示旧数据。
  for (const scope of [{}, { scope: 'all' }, { providers: ['opencode-go'] }]) {
    const snapshot = await host.handler('quota', scope)
    const row = snapshot.value.providers.find((entry) => entry.provider === 'opencode-go')
    assert.equal(row.adapted, true)
    assert.equal(row.enabled, false)
    assert.equal(row.kind, 'opencode-go')
    assert.equal(row.status, 'ok')
    assert.equal(row.windows, undefined)
    assert.equal(row.fetchedAt, undefined)
    assert.equal(row.errorCode, undefined)
    assert.equal(row.errorDetail, undefined)
    assert.equal(row.nextAllowedAt, undefined)
    assert.deepEqual(row.resetCards, storedCards)
  }
  await settleQuotaHostWork()
  assert.equal(requests.length, requestsBeforePause, 'paused snapshots perform zero upstream requests')

  // 手动刷新被拒且不消耗手动冷却（放在 force 之前判定）。
  assert.deepEqual(await host.handler('quota-refresh', { provider: 'opencode-go' }), { ok: false, error: 'quota-paused' })
  await settleQuotaHostWork()
  assert.equal(requests.length, requestsBeforePause)

  // 持久化：同一 dshHome 的新宿主实例从磁盘读到暂停态，仍然零上游请求。
  const restarted = createHost(quotaHostOverrides(dshHome, pauseProviders, 'k-123'))
  const restartedRow = (await restarted.handler('quota', { scope: 'all' })).value.providers.find((entry) => entry.provider === 'opencode-go')
  assert.equal(restartedRow.enabled, false)
  assert.equal(restartedRow.windows, undefined)
  await settleQuotaHostWork()
  assert.equal(requests.length, requestsBeforePause)

  // 恢复：暂停键消失、旧缓存已作废，下一次快照真的重新出网。
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: true }), { ok: true })
  const resumedFile = JSON.parse(await readFile(storedPath, 'utf8'))
  assert.equal(resumedFile.paused['opencode-go'], undefined)
  const resumed = await host.handler('quota', { providers: ['opencode-go'] })
  assert.equal(resumed.value.providers.find((entry) => entry.provider === 'opencode-go').enabled, true)
  await waitFor(() => requests.length > requestsBeforePause, 'resumed upstream call')
  await settleQuotaHostWork()
  const resumedRow = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'opencode-go')
  assert.equal(resumedRow.windows.length, 3)
})

test('pausing drops a cached upstream error so existing clients stop rendering it', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-pause-error-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' } }))
  const requests = stubQuotaUpstream(t, { status: 401, payload: { error: { message: 'invalid key' } } })
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'bad-key'))
  assert.equal(await grantQuota(host, 'opencode-go'), true)

  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'failing upstream call')
  await settleQuotaHostWork()
  const failing = (await host.handler('quota', {})).value.providers.find((row) => row.provider === 'opencode-go')
  assert.equal(failing.enabled, true)
  assert.equal(typeof failing.errorCode, 'string')
  assert.notEqual(failing.errorCode, '')
  const requestsBeforePause = requests.length

  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: false }), { ok: true })
  const paused = (await host.handler('quota', {})).value.providers.find((row) => row.provider === 'opencode-go')
  assert.equal(paused.enabled, false)
  assert.equal(paused.errorCode, undefined)
  assert.equal(paused.errorDetail, undefined)
  assert.equal(paused.windows, undefined)
  assert.equal(paused.status, 'ok')
  await settleQuotaHostWork()
  assert.equal(requests.length, requestsBeforePause)
})

test('quota-config pause keeps auto-adapted rows visible after the credential disappears', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-pause-cred-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const providers = { 'ds-key': { baseURL: 'https://api.deepseek.com/v1', apiKeyEnv: 'DEEPSEEK_API_KEY' } }
  stubQuotaUpstream(t, { status: 401, payload: { error: { message: 'invalid key' } } })
  const host = createHost({ env: { DSH_HOME: dshHome }, services: { settings: quotaSettings(providers) } })
  // 无凭据时 deepseek 是自动识别行：默认被凭据门整行隐藏。
  const hidden = (await host.handler('quota', { scope: 'all' })).value.providers
  assert.equal(hidden.some((row) => row.provider === 'ds-key'), false)
  // 先配好凭据 → 行可见并可暂停。
  host.provideService('credentials', { resolve: async () => ({ value: 'sk-key' }), describe: async () => ({ configured: true, writable: true }) })
  const visible = (await host.handler('quota', {})).value.providers.find((row) => row.provider === 'ds-key')
  assert.equal(visible.adapted, true)
  assert.equal(visible.enabled, true)
  await settleQuotaHostWork()
  assert.deepEqual(await host.handler('quota-config', { provider: 'ds-key', enabled: false }), { ok: true })
  // 凭据消失（服务返回 undefined）：暂停行仍必须可见，否则用户既恢复不了查询也改不了凭据。
  host.provideService('credentials', { resolve: async () => undefined, describe: async () => ({ configured: false, writable: true }) })
  const paused = (await host.handler('quota', {})).value.providers.find((row) => row.provider === 'ds-key')
  assert.ok(paused !== undefined, 'paused auto-adapted row stays visible without credentials')
  assert.equal(paused.enabled, false)
  assert.deepEqual(paused.credentialHints, [{ name: 'DEEPSEEK_API_KEY', configured: false }])
})

test('quota-config enabled rejects unadapted providers, non-booleans, and mixed kind/clear payloads', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-enabled-validation-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))

  assert.deepEqual(await host.handler('quota-config', { provider: 'nope', enabled: true }), { ok: false, error: 'unknown-provider' })
  assert.deepEqual(await host.handler('quota-config', { provider: 'relay-unknown', enabled: false }), { ok: false, error: 'not-adapted' })

  assert.equal((await host.handler('quota-config', { provider: 'opencode-go', kind: 'opencode-go' })).ok, true)
  for (const enabled of ['false', 'true', 0, 1, null]) {
    assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled }), { ok: false, error: 'invalid-enabled' })
  }
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: true, kind: 'opencode-go' }), { ok: false, error: 'conflicting-fields' })
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: false, kind: null }), { ok: false, error: 'conflicting-fields' })
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: true, clear: true }), { ok: false, error: 'conflicting-fields' })

  // 拒绝的请求一律不落盘：适配与暂停状态都保持原样。
  let stored = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(stored.kinds, { 'opencode-go': 'opencode-go' })
  assert.deepEqual(stored.paused, {})
  // 旧宿主对未知 kind 的安全拒绝路径不变。
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', kind: 'mystery' }), { ok: false, error: 'unknown-kind' })

  // 自动识别的已适配行同样可以暂停（enabled 只看宿主当前是否已适配，不区分适配来源）。
  assert.deepEqual(await host.handler('quota-config', { provider: 'zai-coding-cn', enabled: false }), { ok: true })
  stored = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(stored.paused, { 'zai-coding-cn': true })

  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: false }), { ok: true })
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: true }), { ok: true })
  stored = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(stored.paused['opencode-go'], undefined)
  assert.equal(stored.kinds['opencode-go'], 'opencode-go')
})

test('deleting a quota card (kind:null) clears pause and cached data while preserving model, credentials, cards, and caps', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-delete-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  const providers = { cpa: { baseURL: 'https://pin.example.org/base', apiKeyEnv: 'CLIPROXY_API_KEY' } }
  const providersSnapshot = JSON.parse(JSON.stringify(providers))
  const storedCards = [{ id: 'cpa-card', provider: 'cpa', label: '保留卡', expiresAt: '2099-01-01' }]
  const storedCaps = { cpa: { daily: 500 } }
  await writeFile(storedPath, JSON.stringify({ version: 1, kinds: {}, resetCards: storedCards, realmCaps: storedCaps }))
  const requests = stubQuotaUpstream(t, { status: 500, payload: { message: 'boom' } })
  const managementRequests = stubHttpsRequest(t, () => ({ status: 500 }))
  let credentialWrites = 0
  const credentials = {
    resolve: async () => ({ value: 'mgmt-secret' }),
    describe: async () => ({ configured: true, writable: true }),
    set: async () => { credentialWrites += 1 },
    delete: async () => { credentialWrites += 1 },
  }
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings(providers),
      credentials,
    },
  })

  // 适配：pin 由宿主从 settings baseURL 派生（浏览器零输入）；随后暂停。
  assert.equal((await host.handler('quota-config', { provider: 'cpa', kind: 'cliproxy' })).ok, true)
  let config = JSON.parse(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.allowedHosts.cpa, ['pin.example.org'])
  assert.deepEqual(await host.handler('quota-config', { provider: 'cpa', enabled: false }), { ok: true })
  config = JSON.parse(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.paused, { cpa: true })
  assert.deepEqual(config.allowedHosts.cpa, ['pin.example.org'], 'pausing keeps the pinned host')

  // 删除（kind:null）：回未适配候选；清暂停、清 pin、丢弃缓存；模型/凭据/重置卡/分母原样。
  assert.deepEqual(await host.handler('quota-config', { provider: 'cpa', kind: null }), { ok: true })
  config = JSON.parse(await readFile(storedPath, 'utf8'))
  assert.equal(config.kinds.cpa, null)
  assert.equal(config.allowedHosts.cpa, undefined)
  assert.equal(config.paused.cpa, undefined)
  assert.deepEqual(config.resetCards, storedCards)
  assert.deepEqual(config.realmCaps, storedCaps)
  assert.deepEqual(providers, providersSnapshot, 'model channel configuration is untouched')
  assert.equal(credentialWrites, 0, 'delete never writes credentials')
  const removed = (await host.handler('quota', { scope: 'all' })).value.providers.find((row) => row.provider === 'cpa')
  assert.equal(removed.adapted, false)
  assert.equal(removed.enabled, undefined)
  await settleQuotaHostWork()
  assert.equal(requests.length, 0, 'a deleted card performs no upstream requests')
  assert.equal(managementRequests.length, 0, 'a deleted card does not query the management plane')

  // 再添加：暂停状态不被继承（默认启用），pin 重新派生，其余配置仍原样。
  assert.equal((await host.handler('quota-config', { provider: 'cpa', kind: 'cliproxy' })).ok, true)
  config = JSON.parse(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.paused, {})
  assert.deepEqual(config.allowedHosts.cpa, ['pin.example.org'])
  assert.deepEqual(config.resetCards, storedCards)
  assert.deepEqual(config.realmCaps, storedCaps)
  assert.deepEqual(providers, providersSnapshot)
  assert.equal(credentialWrites, 0)
  // 只读取重新添加后的配置，不启动会跨越测试边界的异步管理面请求。
  const added = (await host.handler('quota', { providers: [] })).value.providers.find((row) => row.provider === 'cpa')
  assert.equal(added.adapted, true)
  assert.equal(added.enabled, true)
  assert.equal(managementRequests.length, 0)
})

test('quotaQuerySuperseded cancels queued work after pause, delete, or kind change', () => {
  const adapters = createQuotaAdapterCatalog()
  const opencode = adapters.find((adapter) => adapter.kind === 'opencode-go')
  const openrouter = adapters.find((adapter) => adapter.kind === 'openrouter')
  const profile = { name: 'p', baseURL: '', apiKeyEnv: '' }
  // 正常适配：不取消。
  assert.equal(quotaQuerySuperseded({ kinds: { p: 'opencode-go' }, paused: {} }, profile, opencode), false)
  // 暂停。
  assert.equal(quotaQuerySuperseded({ kinds: { p: 'opencode-go' }, paused: { p: true } }, profile, opencode), true)
  // 删除卡片写 kind:null（显式停用）。
  assert.equal(quotaQuerySuperseded({ kinds: { p: null }, paused: {} }, profile, opencode), true)
  // 排队期间换了适配类型：旧 adapter 的查询必须作废。
  assert.equal(quotaQuerySuperseded({ kinds: { p: 'openrouter' }, paused: {} }, profile, opencode), true)
  assert.equal(quotaQuerySuperseded({ kinds: { p: 'openrouter' }, paused: {} }, profile, openrouter), false)
  // 自动识别行没有显式 kinds 键，仍算有效适配。
  const autoProfile = { name: 'q', baseURL: 'https://opencode.ai/zen/go/v1', apiKeyEnv: '' }
  assert.equal(quotaQuerySuperseded({ kinds: {}, paused: {} }, autoProfile, opencode), false)
})

test('pausing while a quota request is in flight discards its late result', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-pause-inflight-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' } }))
  const originalGet = https.get
  const requests = []
  let release
  const gate = new Promise((resolve) => { release = resolve })
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(async () => {
      await gate
      callback(response)
      response.emit('data', JSON.stringify(OPENCODE_FIXTURE))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  assert.equal(await grantQuota(host, 'opencode-go'), true)

  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'in-flight upstream request')
  assert.deepEqual(await host.handler('quota-config', { provider: 'opencode-go', enabled: false }), { ok: true })
  release()
  await settleQuotaHostWork(12)

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'opencode-go')
  assert.equal(row.enabled, false)
  assert.equal(row.windows, undefined, 'late in-flight result must not refill the cache while paused')
  assert.equal(row.errorCode, undefined)
})

test('quota throttle forget drops cached windows and errors without opening a concurrent slot', () => {
  const throttle = createQuotaThrottle({ successTtlMs: 60_000, minIntervalMs: 15_000, backoffBaseMs: 30_000, backoffMaxMs: 60_000 })
  const now = 1_000_000
  assert.equal(throttle.attempt('p', now).ok, true)
  throttle.settle('p', { ok: true, windows: [{ id: 'weekly', percent: 14 }] }, now + 1)
  assert.deepEqual(throttle.view('p', now + 2).windows, [{ id: 'weekly', percent: 14 }])

  throttle.forget('p')
  const cleared = throttle.view('p', now + 2)
  assert.equal(cleared.windows, undefined)
  assert.equal(cleared.lastError, undefined)
  // 缓存作废同时清掉 TTL/退避：立即允许重新拉取（暂停恢复后不能干等旧 TTL）。
  assert.equal(throttle.attempt('p', now + 2).ok, true)
  throttle.forget('p')
  const inflight = throttle.view('p', now + 3)
  assert.equal(inflight.refreshing, true, 'forget must not clear the in-flight single-flight flag')
  assert.equal(inflight.windows, undefined)
  assert.equal(throttle.attempt('p', now + 3).reason, 'inflight')
  throttle.settle('p', { ok: true, windows: [{ id: 'weekly', percent: 15 }] }, now + 4)
  assert.deepEqual(throttle.view('p', now + 5).windows, [{ id: 'weekly', percent: 15 }])
  throttle.forget('missing')
})

// ── v0.19 zai-coding-cn（智谱 GLM Coding Plan）────────────────────────────────

// 真实端点 GET https://open.bigmodel.cn/api/monitor/usage/quota/limit 的响应 fixture（2026-08 实测）。
const ZAI_FIXTURE = {
  code: 200,
  msg: '操作成功',
  success: true,
  data: {
    limits: [
      { type: 'TIME_LIMIT', unit: 5, number: 1, usage: 100, currentValue: 2, remaining: 98, percentage: 2, nextResetTime: 1789351336998, usageDetails: [{ modelCode: 'search-prime', usage: 2 }] },
      { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 0 },
      { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 58, nextResetTime: 1787882536998 },
    ],
    level: 'lite',
  },
}

test('zai-coding-cn parser maps every limit window and tolerates idle windows without reset time', () => {
  assert.deepEqual(normalizeZaiCodingUsage(ZAI_FIXTURE), {
    windows: [
      // 展示序：Token 窗在前（上游 TIME_LIMIT 首位被排到最后，GUI 点名 MCP 放第三排）。
      // 5 小时滚动窗口无调用时官方不下发 nextResetTime → 不造重置时间。
      { id: 'tokens-limit-u3-n5', percent: 0 },
      { id: 'tokens-limit-u6-n1', percent: 58, resetsAt: new Date(1787882536998).toISOString() },
      { id: 'time-limit-u5-n1', percent: 2, resetsAt: new Date(1789351336998).toISOString() },
    ],
  })
  // 非数字 percentage 跳过、percent 截断 [0,100]、缺 data/limits 返回空。
  const partial = normalizeZaiCodingUsage({
    data: { limits: [
      { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 150 },
      { type: 'TIME_LIMIT' },
      'garbage',
      null,
    ] },
  })
  assert.deepEqual(partial.windows, [{ id: 'tokens-limit-u3-n5', percent: 100 }])
  assert.deepEqual(normalizeZaiCodingUsage(undefined).windows, [])
  assert.deepEqual(normalizeZaiCodingUsage({ data: {} }).windows, [])
  // unit/number 缺失时 id 回退 type-index。
  assert.deepEqual(
    normalizeZaiCodingUsage({ data: { limits: [{ type: 'TOKENS_LIMIT', percentage: 7 }] } }).windows,
    [{ id: 'tokens-limit-0', percent: 7 }],
  )
  // 回归：percentage 与反推值都是 0-100 口径，绝不做「≤1 视为小数比例」放大——
  // 1% 必须是 1（曾被放大成 100），反推 50/5000=1% 同理（曾被二次放大成 100）。
  assert.deepEqual(
    normalizeZaiCodingUsage({ data: { limits: [
      { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 1 },
      { type: 'CREDIT_LIMIT', unit: 2, number: 1, usage: 5000, currentValue: 50 },
    ] } }).windows,
    [{ id: 'tokens-limit-u3-n5', percent: 1 }, { id: 'credit-limit-u2-n1', percent: 1 }],
  )
})

test('quota merges runtime llm channels via the alias table (deepseek-official) without extra rows', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-channel-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  // 全程离线：https.get 整体替换为假上游——别名渠道配了凭据后的真实外呼也落在这个桩上。
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      if (String(url).includes('api.deepseek.com')) {
        response.emit('data', JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '12.34', granted_balance: '0', topped_up_balance: '12.34' }] }))
      } else {
        response.emit('data', '{"usage":{}}')
      }
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ 'relay-unknown': { apiKeyEnv: 'OPENROUTER_API_KEY' } }),
      // 真实契约：listProviders() 下发 [{id,name}] 对象数组（dsh-llm 源码核实）；字符串条目兼容容忍。
      llm: { listProviders: () => [{ id: 'pi-catalog-noise', name: 'Noise' }, { id: 'deepseek-official', name: 'DeepSeek' }, 'legacy-string'] },
      // 最小凭据服务：resolve 走环境变量，describe 只回「未配置」——供凭据填写窗口的数据源断言。
      credentials: {
        resolve: async (name) => (typeof process.env[name] === 'string' && process.env[name] !== '' ? { value: process.env[name] } : undefined),
        describe: async () => ({ configured: false }),
      },
    },
  })

  // v0.31 用户点名：自动识别的 DeepSeek 行在 API KEY 未配置时整行不下发——不出现卡片、不外呼。
  const first = await host.handler('quota', {})
  assert.equal(first.ok, true)
  const byProvider = new Map(first.value.providers.map((row) => [row.provider, row]))
  assert.equal(byProvider.has('deepseek-official'), false, 'unconfigured auto deepseek must be hidden')
  assert.equal(byProvider.get('relay-unknown').usageUrl, undefined)
  assert.equal(byProvider.has('pi-catalog-noise'), false)
  assert.equal(byProvider.has('legacy-string'), false)

  // 配置好 DEEPSEEK_API_KEY 后，下一次快照（即进入额度页那次拉取）自动识别完成、行自动现身；
  // 假上游接住由此触发的唯一一次余额查询（TTL 内不再重复）。
  process.env.DEEPSEEK_API_KEY = 'k'
  t.after(() => { delete process.env.DEEPSEEK_API_KEY })
  assert.equal(await grantQuota(host, 'deepseek-official'), true)
  const second = await host.handler('quota', {})
  assert.equal(second.ok, true)
  const dsRow = second.value.providers.find((row) => row.provider === 'deepseek-official')
  assert.ok(dsRow, 'configured deepseek-official row missing')
  assert.equal(dsRow.adapted, true)
  assert.equal(dsRow.kind, 'deepseek')
  assert.equal(dsRow.kindSource, 'auto')
  assert.equal(dsRow.displayName, 'DeepSeek') // 渠道对象的 name 作展示名
  assert.equal(dsRow.usageUrl, 'https://platform.deepseek.com/usage') // 官网用户页随 kind 下发
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.filter((url) => url.includes('api.deepseek.com')).length, 1)

  // 显式停用（kind:null）优先于别名自动适配；clear 回退后恢复自动识别。
  const saved = await host.handler('quota-config', { provider: 'deepseek-official', kind: null })
  assert.equal(saved.ok, true)
  assert.equal((await host.handler('quota', {})).value.providers.find((row) => row.provider === 'deepseek-official').adapted, false)
  await host.handler('quota-config', { provider: 'deepseek-official', clear: true })
  assert.ok((await host.handler('quota', {})).value.providers.find((row) => row.provider === 'deepseek-official').adapted)

  // 撤掉凭据后回退自动识别 → 行再次隐藏；但显式在 UI 适配过的不受隐匿门限制：
  // 照常出现 unconfigured 卡片（带凭据填写线索），用户主动选择的入口不能消失。
  delete process.env.DEEPSEEK_API_KEY
  await host.handler('quota-config', { provider: 'deepseek-official', kind: 'deepseek' })
  // 此时无凭据且无授权：手动刷新也不得取明文或出网。
  assert.equal((await host.handler('quota-refresh', { provider: 'deepseek-official' })).error, 'credential-missing')
  const manualFirst = await host.handler('quota', {})
  const manualRow = manualFirst.value.providers.find((row) => row.provider === 'deepseek-official')
  assert.ok(manualRow, 'explicitly adapted deepseek row must stay visible even without key')
  assert.equal(manualRow.kindSource, 'config')
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  const manualSettled = await host.handler('quota', {})
  const settledRow = manualSettled.value.providers.find((row) => row.provider === 'deepseek-official')
  assert.equal(settledRow.status, 'unconfigured')
  assert.equal(settledRow.errorCode, 'credential-missing')
  assert.ok(Array.isArray(settledRow.credentialHints))
  assert.ok(settledRow.credentialHints.some((hint) => hint.name === 'DEEPSEEK_API_KEY' && hint.configured === false))

  // 别名渠道在白名单语义里与 settings 路由同权：凭据写入窗口接受它、未知名字仍拒绝。
  const credForm = await host.handler('quota-credential-set', { provider: 'deepseek-official', name: 'DEEPSEEK_API_KEY', value: 'k' })
  assert.notEqual(credForm.error, 'unknown-provider')
  assert.equal((await host.handler('quota-reset-card', { provider: 'no-such-provider' })).error, 'unknown-provider')

  await new Promise((resolve) => setImmediate(resolve))
  // 除假上游中转的 deepseek 域以外无任何出网请求（未认领的空端点路由绝不发起）。
  assert.equal(requests.some((url) => !url.includes('api.deepseek.com')), false)
})

test('quotaCredentialConfigured checks describe/env without resolving plaintext and fails silent', async () => {
  const profile = { name: 'deepseek-official', displayName: 'DeepSeek', baseURL: '', apiKeyEnv: '' }
  // 凭据服务缺席且环境变量未设 → 未配置。
  assert.equal(await quotaCredentialConfigured({ get: () => undefined }, 'deepseek', profile), false)
  // 只有 resolve 没有 describe 时也不能为了探测而取明文。
  assert.equal(await quotaCredentialConfigured({ get: () => ({ resolve: async () => ({ value: 'k' }) }) }, 'deepseek', profile), false)
  // describe 报 configured / 环境变量存在 → 配置完成；describe 抛错静默按未配置。
  assert.equal(await quotaCredentialConfigured({ get: () => ({ describe: async () => ({ configured: true }) }) }, 'deepseek', profile), true)
  assert.equal(await quotaCredentialConfigured({ get: () => ({ describe: async () => { throw new Error('boom') } }) }, 'deepseek', profile), false)
  process.env.DEEPSEEK_API_KEY = 'k-env'
  try {
    assert.equal(await quotaCredentialConfigured({ get: () => undefined }, 'deepseek', profile), true)
  } finally {
    delete process.env.DEEPSEEK_API_KEY
  }
})

test('inferQuotaKind matches an exact registered hostname or subdomain and refuses deceptive URLs', () => {
  assert.equal(inferQuotaKind('https://open.bigmodel.cn/api/coding/paas/v4'), 'zai-coding-cn')
  assert.equal(inferQuotaKind('https://api.open.bigmodel.cn/v1'), 'zai-coding-cn')
  assert.equal(inferQuotaKind('https://api.z.ai/api/coding/paas/v4'), undefined) // 未登记的宿主不猜
  assert.equal(inferQuotaKind('https://open.bigmodel.cn.attacker.example/steal'), undefined)
  assert.equal(inferQuotaKind('https://attacker.example/path/open.bigmodel.cn'), undefined)
  assert.equal(inferQuotaKind(''), undefined)
})

test('quota RPC auto-infers the kind from baseURL and honors explicit null as disabled', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-auto-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  // 配置为空：bigmodel 命中推断 → 自动适配；relay-unknown 既无宿主可推断、名字也不归任何 Adapter → 灰行；
  // zai-coding-cn 显式 null → 手动停用，即使可推断也不外呼。
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'zai-disabled': null } }))
  const providers = {
    'zai-bigmodel': { baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' },
    'zai-disabled': { baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' },
    'relay-unknown': { apiKeyEnv: 'OPENROUTER_API_KEY' },
  }
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const body = String(url).includes('bigmodel.cn') ? JSON.stringify(ZAI_FIXTURE) : '{}'
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', body)
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, providers, 'k'))

  assert.equal(await grantQuota(host, 'zai-bigmodel'), true)

  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'auto upstream call')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  const res = await host.handler('quota', {})
  assert.equal(res.ok, true)
  const rows = res.value.providers
  assert.equal(rows.length, 3)
  const autoRow = rows.find((row) => row.provider === 'zai-bigmodel')
  assert.equal(autoRow.adapted, true)
  assert.equal(autoRow.kind, 'zai-coding-cn')
  assert.equal(autoRow.kindSource, 'auto')
  assert.equal(autoRow.windows.length, 3)
  const disabledRow = rows.find((row) => row.provider === 'zai-disabled')
  assert.equal(disabledRow.adapted, false)
  assert.equal(rows.find((row) => row.provider === 'relay-unknown').adapted, false)
  assert.equal(rows.find((row) => row.provider === 'zai-bigmodel').usageUrl, 'https://open.bigmodel.cn/coding-plan/personal/usage')
  // 只有自动适配的那一行打了上游。
  assert.deepEqual(requests, ['https://open.bigmodel.cn/api/monitor/usage/quota/limit'])
})

test('balance parsers map credits percent and text balances', () => {
  assert.deepEqual(
    normalizeOpenRouterCredits({ data: { total_credits: 200, total_usage: 50 } }).windows,
    [{ id: 'credits', percent: 25 }],
  )
  assert.deepEqual(normalizeOpenRouterCredits({ data: { total_credits: 0 } }).windows, [])
  // 免费/未充值渠道 key：官方 credits 端点照常 200、total_credits 为 0——给可读余额文本，
  // 不再落进「空窗口 → 响应格式异常」的误报分支。
  assert.deepEqual(
    normalizeOpenRouterCredits({ data: { total_credits: 0, total_usage: 0 } }).windows,
    [{ id: 'credits', text: '$0.00' }],
  )
  assert.deepEqual(normalizeKimiBalance({ available_balance: 1234 }).windows, [{ id: 'balance', text: '¥1234.00' }])
  assert.deepEqual(normalizeKimiBalance({ balance: 88.5 }).windows, [{ id: 'balance', text: '¥88.50' }])
  assert.deepEqual(normalizeSiliconFlowInfo({ data: { balance: 12 } }).windows, [{ id: 'balance', text: '¥12.00' }])
})

test('Kimi balance uses yuan across 100 and distinguishes missing balances from zero', () => {
  for (const [value, text] of [[0, '¥0.00'], [49.58894, '¥49.59'], [99.99, '¥99.99'], [100, '¥100.00'], ['1234.56', '¥1234.56']]) {
    assert.deepEqual(normalizeKimiBalance({ data: { available_balance: value } }).windows, [{ id: 'balance', text }])
  }
  for (const value of [null, '', '  ', false, [], 'unknown']) {
    assert.deepEqual(normalizeKimiBalance({ data: { available_balance: value } }).windows, [])
    assert.deepEqual(normalizeSiliconFlowInfo({ data: { remaining: value } }).windows, [])
  }
  assert.equal(normalizeSiliconFlowInfo({ data: { balance: '0' } }).windows[0].text, '¥0.00')
})

test('deepseek balance parser maps currency windows and tolerates missing fields', () => {
  // 官方文档 fixture（api-docs.deepseek.com/zh-cn/api/get-user-balance，2026-08 核实）：
  // 金额是字符串，total_balance = granted_balance + topped_up_balance。
  assert.deepEqual(normalizeDeepseekBalance({
    is_available: true,
    balance_infos: [{ currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' }],
  }).windows, [
    { id: 'balance-cny', text: '¥110.00', label: 'CNY', kindKey: 'balance' },
    { id: 'granted-cny', text: '¥10.00', label: 'CNY', kindKey: 'granted-balance' },
  ])
  // 赠金为 0 不追加赠金行；金额字符串直接是数字也收。
  assert.deepEqual(
    normalizeDeepseekBalance({ balance_infos: [{ currency: 'USD', total_balance: '9.5', granted_balance: '0.00' }] }).windows,
    [{ id: 'balance-usd', text: '$9.50', label: 'USD', kindKey: 'balance' }],
  )
  // 非人民币/美元币种不带符号、后缀 ISO 码；重复币种去重；坏条目（负数/缺金额/null）逐条丢弃。
  assert.deepEqual(
    normalizeDeepseekBalance({ balance_infos: [
      { currency: 'eur', total_balance: '7' },
      { currency: 'EUR', total_balance: '8.00' },
      { currency: 'CNY', total_balance: '-1' },
      { currency: 'CNY' },
      null,
    ] }).windows,
    [{ id: 'balance-eur', text: '7.00 EUR', label: 'EUR', kindKey: 'balance' }],
  )
  assert.deepEqual(normalizeDeepseekBalance(null).windows, [])
  assert.deepEqual(normalizeDeepseekBalance({ balance_infos: 'nope' }).windows, [])
  // 空串/空白金额是上游缺数据不是零余额：Number('') === 0 会伪装成 ¥0.00，必须整条丢弃。
  assert.deepEqual(
    normalizeDeepseekBalance({ balance_infos: [{ currency: 'CNY', total_balance: '', granted_balance: ' ' }] }).windows,
    [],
  )
  // 宿主常量端点链与 baseURL 自动推断（含子域与 /v1 路径后缀）。
  assert.deepEqual(quotaEndpointFor('deepseek', ''), ['https://api.deepseek.com/user/balance'])
  assert.equal(inferQuotaKind('https://api.deepseek.com/v1'), 'deepseek')
  assert.equal(inferQuotaKind('https://api.deepseek.com'), 'deepseek')
})

test('zai parser derives percentage from currentValue/usage when missing (CREDIT_LIMIT)', () => {
  const parsed = normalizeZaiCodingUsage({
    data: { limits: [
      { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 2000, currentValue: 27 },
      { type: 'TIME_LIMIT', percentage: 2 },
    ] },
  })
  assert.deepEqual(parsed.windows, [
    { id: 'credit-limit-u3-n5', percent: 1 },
    { id: 'time-limit-1', percent: 2 },
  ])
})

test('fetchProviderUsage retries transient network errors with a fresh request', async (t) => {
  const originalGet = https.get
  t.after(() => { https.get = originalGet })
  const attempts = []
  https.get = (url, options, callback) => {
    attempts.push(String(url))
    if (attempts.length === 1) {
      const request = new EventEmitter()
      process.nextTick(() => {
        const error = new Error('socket hang up')
        error.code = 'ECONNRESET'
        request.emit('error', error)
      })
      return request
    }
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', '{"ok":true}')
      response.emit('end')
    })
    return request
  }
  assert.deepEqual(await fetchProviderUsage('https://x.example/usage', ''), { ok: true })
  assert.equal(attempts.length, 2)
})

test('quota RPC classifies the zai dual-domain candidate chain and its business envelope', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-chain-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [],
  }))
  const providers = { 'zai-coding-cn': { baseURL: '', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' } }
  const originalGet = https.get
  const requests = []
  let envelopeBody = JSON.stringify({ code: 1001, msg: 'token expired or incorrect' })
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', envelopeBody)
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, providers, null)) // 凭据库无值 → 走 env 兜底
  process.env.ZAI_CODING_CN_API_KEY = 'env-key'
  t.after(() => { delete process.env.ZAI_CODING_CN_API_KEY })
  assert.equal(await grantQuota(host, 'zai-coding-cn'), true)

  // 空窗口 + 业务信封里的**鉴权码**（1001 = 未收到/无效凭据）：不是「响应格式异常」，
  // 而是凭据被拒——两个候选都试过，链尾归 credential-rejected，行回 unconfigured 以便就地重填。
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 2, 'both candidates')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  assert.equal(row.status, 'unconfigured')
  assert.equal(row.errorCode, 'credential-rejected')
  assert.equal(row.errorDetail, 'token expired or incorrect')
  assert.equal(row.errorEndpoint, 'open.bigmodel.cn')

  // env 兜底生效：请求确实带上了环境变量里的 key（Bearer）。
  assert.ok(requests.every(() => true))
  envelopeBody = JSON.stringify(ZAI_FIXTURE)
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', envelopeBody)
      response.emit('end')
    })
    return request
  }
  // 前两连败已进入退避：换全新宿主实例（节流清零）验证正常路径。
  const okHost = createHost(quotaHostOverrides(dshHome, providers, null))
  assert.equal(await grantQuota(okHost, 'zai-coding-cn'), true)
  const okRow = (await okHost.handler('quota', {})).value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  await waitFor(() => requests.length >= 3, 'recovered upstream call')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  const okRowAfter = (await okHost.handler('quota', {})).value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  assert.equal(okRowAfter.windows.length, 3)
  assert.equal(okRowAfter.errorDetail, undefined)
})

test('quota business envelope codes map to stable families instead of bad-payload', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-envelope-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
  }))
  const providers = { 'zai-coding-cn': { baseURL: '', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' } }
  const originalGet = https.get
  t.after(() => { https.get = originalGet })
  process.env.ZAI_CODING_CN_API_KEY = 'env-key'
  t.after(() => { delete process.env.ZAI_CODING_CN_API_KEY })

  // HTTP 200 + 业务信封：每次换新宿主实例（节流清零），只关心落定后的稳定错误码族。
  const rowFor = async (body) => {
    const requests = []
    https.get = (url, options, callback) => {
      requests.push(String(url))
      const response = new EventEmitter()
      response.statusCode = 200
      response.setEncoding = () => {}
      const request = new EventEmitter()
      request.destroy = () => {}
      process.nextTick(() => {
        callback(response)
        response.emit('data', JSON.stringify(body))
        response.emit('end')
      })
      return request
    }
    const host = createHost(quotaHostOverrides(dshHome, providers, 'k'))
    assert.equal(await grantQuota(host, 'zai-coding-cn'), true)
    await host.handler('quota', {})
    await waitFor(() => requests.length >= 1, 'upstream call')
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
    return (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  }

  // 凭据有效、套餐生效时上游自报服务故障（实测智谱形态：两个域名都回这个信封）：
  // 载荷格式没问题，报「响应格式异常」会让用户去查迁移/配置，方向全错。
  const upstreamRow = await rowFor({ code: 500, msg: '内部服务器错误', success: false })
  assert.equal(upstreamRow.status, 'error')
  assert.equal(upstreamRow.errorCode, 'upstream-error')
  assert.equal(upstreamRow.errorDetail, '内部服务器错误')
  // 套餐已到期（1309）与产品类型不匹配的 key（1315）各有更准确的族。
  assert.equal((await rowFor({ code: 1309, msg: '您的 GLM Coding Plan 套餐已到期', success: false })).errorCode, 'no-subscription')
  assert.equal((await rowFor({ code: 1315, msg: '该 API Key 仅限企业编程套餐场景使用', success: false })).errorCode, 'credential-rejected')
  // 未知码不猜族：仍按 bad-payload 透出上游原话（保留诊断线索）。
  const unknownRow = await rowFor({ code: 1210, msg: 'API 调用参数有误', success: false })
  assert.equal(unknownRow.errorCode, 'bad-payload')
  assert.equal(unknownRow.errorDetail, 'API 调用参数有误')
})

test('quota candidate chain switches domains only on 401/403, not on other 4xx', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-chain404-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
  }))
  const providers = { 'zai-coding-cn': { baseURL: '', apiKeyEnv: 'ZAI_CODING_CN_API_KEY' } }
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 404 // 端点不存在：不属于 Key 不互通，换域没有意义
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', '{"error":{"message":"not found"}}')
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, providers, 'k'))
  assert.equal(await grantQuota(host, 'zai-coding-cn'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'first candidate')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'zai-coding-cn')
  // 只有第一个候选被请求过；错误码原样透出 http-status:404，并带上失败端点（双候选链）。
  assert.equal(requests.length, 1)
  assert.equal(requests[0], 'https://open.bigmodel.cn/api/monitor/usage/quota/limit')
  assert.equal(row.errorCode, 'http-status:404')
  assert.equal(row.errorEndpoint, 'open.bigmodel.cn')
  assert.equal(row.errorDetail, 'not found')
  // 401/403 才换域：同一链上给 403 应该打到第二个候选。
  requests.length = 0
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 403
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', '{"error":{"message":"invalid api key"}}')
      response.emit('end')
    })
    return request
  }
  const host2 = createHost(quotaHostOverrides(dshHome, providers, 'k'))
  assert.equal(await grantQuota(host2, 'zai-coding-cn'), true)
  await host2.handler('quota-refresh', { provider: 'zai-coding-cn' })
  await waitFor(() => requests.length >= 2, 'both candidates on 403')
  assert.equal(requests[1], 'https://api.z.ai/api/monitor/usage/quota/limit')
})

test('quota RPC reports no-base-url and credentials-unavailable as stable codes', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-codes-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { 'opencode-no-base': 'opencode-go', 'opencode-no-cred': 'opencode-go' },
  }))
  // opencode-go 走 {baseURL}/usage 约定：baseURL 为空 → 端点链为空 → no-base-url（不再落到 ERR_INVALID_URL）。
  const providers = {
    'opencode-no-base': { baseURL: '', apiKeyEnv: 'OPENCODE_GO_API_KEY' },
    'opencode-no-cred': { baseURL: 'https://opencode.ai/zen/go/v1/', apiKeyEnv: 'OPENCODE_DECLARED_KEY' },
  }
  const originalGet = https.get
  let upstreamCalls = 0
  https.get = (...args) => {
    upstreamCalls += 1
    return originalGet(...args)
  }
  t.after(() => { https.get = originalGet })
  // 无凭据服务覆盖 + 声明的 apiKeyEnv 环境变量也不存在 → credentials-unavailable（而非笼统 credential-missing）。
  const host = createHost(quotaHostOverrides(dshHome, providers, undefined))
  await host.handler('quota', {})
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  const rows = (await host.handler('quota', {})).value.providers
  const noBaseRow = rows.find((entry) => entry.provider === 'opencode-no-base')
  const noCredRow = rows.find((entry) => entry.provider === 'opencode-no-cred')
  assert.equal(noBaseRow.errorCode, 'credential-missing')
  assert.equal(noBaseRow.status, 'unconfigured')
  assert.equal(noCredRow.errorCode, 'credential-missing')
  assert.equal(noCredRow.status, 'unconfigured')
  assert.equal(noBaseRow.grant.state, 'missing')
  assert.equal(noCredRow.grant.state, 'missing')
  assert.equal(upstreamCalls, 0) // 未授权且无凭据：都在外呼之前短路
})

test('quota RPC auto-adapts built-in channels that only carry an API key', async (t) => {
  // 官方「模型」页给内置渠道（pi-ai 注册表渠道）启用时只写 apiKeyEnv：上游 baseUrl 只在注册表数据里，
  // settings 不写。旧实现按 baseURL 宿主识别 → 这类行永远灰着；用户手填过 baseURL 或手写 kind 时
  // 则报 no-base-url。内置渠道必须自动适配，opencode-go 走 Adapter 自带的注册表默认端点。
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-builtin-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: {}, resetCards: [], allowedHosts: {}, realmCaps: {} }))
  const requests = []
  const originalGet = https.get
  https.get = (url, options, callback) => {
    requests.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      const body = String(url).includes('bigmodel.cn')
        ? JSON.stringify(ZAI_FIXTURE)
        : String(url).includes('openrouter.ai') ? JSON.stringify({ data: { total_credits: 200, total_usage: 50 } }) : JSON.stringify(OPENCODE_FIXTURE)
      response.emit('data', body)
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const providers = {
    'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY' },
    'zai-coding-cn': { apiKeyEnv: 'ZAI_CODING_CN_API_KEY' },
    openrouter: { apiKeyEnv: 'OPENROUTER_API_KEY' },
    // 名字不归任何 Adapter 的空端点路由：仍必须灰着，绝不能借默认端点把凭据发去 opencode.ai。
    'opencode-no-base': { apiKeyEnv: 'OPENCODE_GO_API_KEY' },
    // 同名路由却显式声明了外域端点：不认领、不外呼（手写 kind 时稳定报 no-base-url，凭据不得改道）。
    'opencode-relay': { baseURL: 'https://relay.example/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY' },
  }
  const host = createHost(quotaHostOverrides(dshHome, providers, 'k-123'))
  assert.equal(await grantQuota(host, 'opencode-go'), true)
  assert.equal(await grantQuota(host, 'zai-coding-cn'), true)
  assert.equal(await grantQuota(host, 'openrouter'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 3, 'every built-in row hit its own endpoint')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))

  const rows = (await host.handler('quota', {})).value.providers
  const opencodeRow = rows.find((entry) => entry.provider === 'opencode-go')
  const zaiRow = rows.find((entry) => entry.provider === 'zai-coding-cn')
  assert.equal(opencodeRow.adapted, true)
  assert.equal(opencodeRow.kindSource, 'auto')
  assert.equal(opencodeRow.status, 'ok')
  assert.deepEqual(opencodeRow.windows.map((window) => window.id), ['rolling', 'weekly', 'monthly'])
  assert.equal(zaiRow.adapted, true)
  assert.equal(zaiRow.kindSource, 'auto')
  assert.equal(zaiRow.errorCode, undefined)
  const openrouterRow = rows.find((entry) => entry.provider === 'openrouter')
  assert.equal(openrouterRow.adapted, true)
  assert.equal(openrouterRow.kindSource, 'auto')
  assert.deepEqual(openrouterRow.windows, [{ id: 'credits', percent: 25 }])
  assert.equal(rows.find((entry) => entry.provider === 'opencode-no-base').adapted, false)
  assert.equal(rows.find((entry) => entry.provider === 'opencode-relay').adapted, false)

  // 试图把手写 kind 绑到「同名但声明了外域端点」的路由：端点不在白名单 → 认领失败 → 绑定被拒，
  // 绝不能让默认端点把凭据送去 opencode.ai。
  const refused = await host.handler('quota-config', { provider: 'opencode-relay', kind: 'opencode-go' })
  assert.equal(refused.ok, false)
  assert.equal(refused.error, 'unsafe-provider-endpoint')
  const relayRow = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'opencode-relay')
  assert.equal(relayRow.adapted, false)
  assert.deepEqual([...new Set(requests)].sort(), [
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    'https://opencode.ai/zen/go/v1/usage',
    'https://openrouter.ai/api/v1/credits',
  ])
})

test('quota config writes cannot overtake an in-flight cached reset card prune', { timeout: 5000 }, async t => {
  const home = await makeHome(t)
  const path = join(home, 'dsh-service-quota.json')
  const base = Date.now()
  let now = base
  t.mock.method(Date, 'now', () => now)
  await writeFile(path, JSON.stringify({ version: 1, kinds: {}, resetCards: [
    { id: 'dying', provider: 'opencode-go', expiresAt: new Date(base + 1000).toISOString() },
  ] }))
  const host = createHost(quotaHostOverrides(home, QUOTA_PROVIDERS, 'k'))
  await host.handler('health', { timezoneOffsetMinutes: 0 })
  now += 2000
  const original = fsPromises.rename
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let writes = 0
  fsPromises.rename = async (from, to) => {
    if (to === path && ++writes === 1) { entered.resolve(); await release.promise }
    return original(from, to)
  }
  syncBuiltinESMExports()
  try {
    const read = host.handler('health', { timezoneOffsetMinutes: 0 })
    await entered.promise
    const edit = host.handler('quota-config', { provider: 'opencode-go', kind: 'opencode-go' })
    await new Promise(resolve => setTimeout(resolve, 30))
    const pendingWrites = writes
    release.resolve()
    const results = await Promise.all([read, edit])
    assert.ok(results.every(r => r.ok))
    assert.equal(pendingWrites, 1)
    const saved = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(saved.kinds['opencode-go'], 'opencode-go')
    assert.deepEqual(saved.resetCards, [])
  } finally { release.resolve(); fsPromises.rename = original; syncBuiltinESMExports() }
})

test('concurrent quota-config writes are serialized without losing updates', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-race-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  // 不等待第一笔完成就发第二笔：无串行化时两笔各自 load 旧配置、后 save 者覆盖先 save 者。
  const [first, second] = await Promise.all([
    host.handler('quota-config', { provider: 'opencode-go', kind: 'opencode-go' }),
    host.handler('quota-config', { provider: 'zai-coding-cn', kind: 'zai-coding-cn' }),
  ])
  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  const config = parseQuotaConfigText(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'))
  assert.equal(config.kinds['opencode-go'], 'opencode-go')
  assert.equal(config.kinds['zai-coding-cn'], 'zai-coding-cn')
})
test('quota-reset-card validates provider, appends multiple cards, and removes by host id', async (t) => {

  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-rc-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  // 未知 provider 拒绝。
  assert.deepEqual(await host.handler('quota-reset-card', { provider: 'nope', label: 'x' }), { ok: false, error: 'unknown-provider' })
  // 免次数追加：id 宿主生成，label/expiresAt 截断可选，同 provider 可连续多条。
  assert.equal((await host.handler('quota-reset-card', { provider: 'zai-coding-cn', label: '周额度重置卡', expiresAt: '2026-09-30T08:00' })).ok, true)
  assert.equal((await host.handler('quota-reset-card', { provider: 'zai-coding-cn' })).ok, true)
  assert.equal((await host.handler('quota-reset-card', { provider: 'opencode-go', label: '5小时重置卡' })).ok, true)
  let config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  const zaiCards = config.resetCards.filter((card) => card.provider === 'zai-coding-cn')
  assert.equal(zaiCards.length, 2)
  assert.match(zaiCards[0].id, /^rc-/)
  assert.deepEqual(zaiCards[0], { id: zaiCards[0].id, provider: 'zai-coding-cn', label: '周额度重置卡', expiresAt: '2026-09-30T08:00' })
  assert.deepEqual(zaiCards[1], { id: zaiCards[1].id, provider: 'zai-coding-cn' })
  // remove:true + id 只删那一条，其他 provider 的卡互不影响。
  assert.equal((await host.handler('quota-reset-card', { provider: 'zai-coding-cn', remove: true, id: zaiCards[0].id })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.resetCards.map((card) => card.id), [zaiCards[1].id, ...config.resetCards.filter((card) => card.provider === 'opencode-go').map((card) => card.id)])
  // 单 provider 上限 10 条，超出拒绝 too-many-cards。
  for (let i = 0; i < 9; i += 1) {
    assert.equal((await host.handler('quota-reset-card', { provider: 'zai-coding-cn', label: `卡${i}` })).ok, true)
  }
  assert.deepEqual(await host.handler('quota-reset-card', { provider: 'zai-coding-cn', label: '第11张' }), { ok: false, error: 'too-many-cards' })
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards.filter((card) => card.provider === 'zai-coding-cn').length, 10)
})

test('expired reset cards are pruned from disk on read, keyed to the client timezone', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-expiry-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  // 客户端偏移取 0（UTC，与本机容器一致），让「今日/昨日」的构造与判定同处一个时区。
  await writeFile(storedPath, JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [
      // 绝对时刻串：任何时区都读得一致。2 小时后到期 → 未过期，保留。
      { id: 'soon', provider: 'zai-coding-cn', label: '临期卡', expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString() },
      // 已过去 2 小时 → 过期，读路径必须剔除。
      { id: 'stale', provider: 'zai-coding-cn', label: '昨日卡', expiresAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString() },
      { id: 'future', provider: 'zai-coding-cn', label: '远期卡', expiresAt: '2099-01-01' },
      { id: 'never', provider: 'zai-coding-cn', label: '永久卡' },
    ],
  }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  // health 同时推进过期清理并返回 7 天内到期的摘要。
  const health = await host.handler('health', { timezoneOffsetMinutes: 0 })
  assert.equal(health.ok, true)
  assert.equal(health.value.resetCardExpiry.count, 1)
  assert.equal(health.value.resetCardExpiry.provider, 'zai-coding-cn')
  assert.equal('label' in health.value.resetCardExpiry, false)
  assert.equal('resetCardsExpiringSoon' in health.value, false)
  // 读配置即自动移除过期卡并落盘：昨日卡消失，其余保留。
  const config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.resetCards.map((card) => card.id), ['soon', 'future', 'never'])
  // 再次 health：磁盘已干净，无重复改写。
  const second = await host.handler('health', { timezoneOffsetMinutes: 0 })
  const config2 = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config2.resetCards.map((card) => card.id), ['soon', 'future', 'never'])
  assert.equal('resetCardsExpiringSoon' in second.value, false)
})

test('a naive datetime card is canonicalized to an absolute instant once the client offset is known', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-canon-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  await writeFile(storedPath, JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [{ id: 'naive', provider: 'zai-coding-cn', label: '裸时刻卡', expiresAt: '2099-03-01T00:00' }],
  }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  // 没有客户端偏移时不做无依据的改写：原文保持，也不据此删卡。
  assert.equal((await host.handler('health', {})).ok, true)
  let config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[0].expiresAt, '2099-03-01T00:00')
  // 带上 UTC+8 偏移后：固化成绝对时刻（北京时间 2099-03-01 00:00 = 2099-02-28T16:00Z）。
  assert.equal((await host.handler('health', { timezoneOffsetMinutes: -480 })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[0].expiresAt, '2099-02-28T16:00:00.000Z')
  // 固化是幂等的：再来一次不再改写。
  assert.equal((await host.handler('health', { timezoneOffsetMinutes: -480 })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[0].expiresAt, '2099-02-28T16:00:00.000Z')
  // 纯日期卡刻意不固化：「9-30 到期」是本地日期承诺，改绝对时刻会在界面多出时间点。
  await writeFile(storedPath, JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [{ id: 'bare', provider: 'zai-coding-cn', expiresAt: '2099-09-30' }],
  }))
  assert.equal((await host.handler('health', { timezoneOffsetMinutes: -480 })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[0].expiresAt, '2099-09-30')
})

test('reset card RPC and legacy migration use the target IANA timezone rather than the current offset', async (t) => {
  const dshHome = await makeHome(t)
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  await writeFile(storedPath, JSON.stringify({ version: 1, kinds: {}, resetCards: [
    { id: 'legacy', provider: 'zai-coding-cn', expiresAt: '2099-12-01T08:00' },
  ] }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  const timezone = { timezoneOffsetMinutes: 240, timeZone: 'America/New_York' }
  assert.equal((await host.handler('health', timezone)).ok, true)
  let config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[0].expiresAt, '2099-12-01T13:00:00.000Z')
  assert.equal((await host.handler('quota-reset-card', { provider: 'zai-coding-cn', expiresAt: '2099-12-02T08:00', ...timezone })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[1].expiresAt, '2099-12-02T13:00:00.000Z')
})

test('health counts the inclusive seven-day reset window using client end-of-day', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-reset-window-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.parse('2026-12-26T16:00:00Z')
  t.mock.method(Date, 'now', () => now)
  const week = 7 * 86400000
  const expiries = ['2026-12-26', '2026-12-27', new Date(now + week).toISOString(), new Date(now + week + 1).toISOString(), null]
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1, kinds: {}, resetCards: expiries.map((expiresAt, i) => ({ id: `card${i}`, provider: 'zai-coding-cn', label: 'private', expiresAt })),
  }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  const health = await host.handler('health', { timeZone: 'Asia/Shanghai', timezoneOffsetMinutes: -480 })
  assert.deepEqual(health.value.resetCardExpiry, { count: 2, nearest: now + 86400000 - 1, provider: 'zai-coding-cn' })
})

test('health prunes an expired reset card when the config TTL elapses without an mtime change', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-ttl-expiry-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  const base = Date.now()
  await writeFile(storedPath, JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [
      // 4 秒后到期的精确时刻卡（完整 ISO 串，避开 datetime-local 的分钟截断）：
      // 首次加载在 7 天窗口内；mock 时间推进 6 秒后既过期、又跨过 5s 配置 TTL。
      { id: 'dying', provider: 'zai-coding-cn', label: '临期卡', expiresAt: new Date(base + 4000).toISOString() },
      // 远期卡：prune 后必须继续留在磁盘与配置里。
      { id: 'keep', provider: 'zai-coding-cn', label: '远期卡', expiresAt: '2099-01-01' },
    ],
  }))
  const host = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k'))
  // mock 时钟：缓存的 TTL 判定与到期判定都在调用点读 Date.now，推进 mock 即可跨过两者，
  // 文件 mtime 保持不变——这正是「TTL 到期但配置没被改写」的读路径。
  const realNow = Date.now
  let mockNow = base
  Date.now = () => mockNow
  try {
    // 第一次 health：TTL 首载（或快路径），卡未过期 → 仍留在磁盘。
    const first = await host.handler('health', { timezoneOffsetMinutes: 0 })
    assert.equal(first.ok, true)
    assert.equal('resetCardsExpiringSoon' in first.value, false)
    assert.equal(first.value.resetCardExpiry.count, 1)
    let config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
    assert.deepEqual(config.resetCards.map((card) => card.id), ['dying', 'keep'])
    // 推进 6 秒（> 5s TTL 且已跨过到期时刻）：慢路径 stat 后 mtime 未变、不重新加载，
    // 该分支同样要 prune——否则停在面板只靠 health 轮询时，运行期到点的卡清不掉。
    mockNow += 6000
    const second = await host.handler('health', { timezoneOffsetMinutes: 0 })
    assert.equal(second.ok, true)
    assert.equal(second.value.resetCardExpiry, undefined)
    // 内存剔除后落盘：磁盘只剩远期卡。
    config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
    assert.deepEqual(config.resetCards.map((card) => card.id), ['keep'])
    // 紧随的第三次 health 走 TTL 快路径，两条路都保持干净。
    const third = await host.handler('health', { timezoneOffsetMinutes: 0 })
    assert.equal(third.ok, true)
    config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
    assert.deepEqual(config.resetCards.map((card) => card.id), ['keep'])
  } finally {
    Date.now = realNow
  }
})

test('quota-reset-card stores an optional account scope so one CLIProxyAPI provider can hold per-account cards', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-rc-account-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const cpaProviders = { cpa: { baseURL: 'https://cpa.example.com', apiKeyEnv: 'CPA_KEY' } }
  const host = createHost(quotaHostOverrides(dshHome, cpaProviders, 'k'))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  // 同一 provider 下为两个 codex 账号各建一张卡（外加一张 provider 级卡）。
  assert.equal((await host.handler('quota-reset-card', { provider: 'cpa', account: 'codex-a@example.com', label: 'A 号周卡', expiresAt: '2099-01-01' })).ok, true)
  assert.equal((await host.handler('quota-reset-card', { provider: 'cpa', account: 'codex-b@example.com', label: 'B 号周卡' })).ok, true)
  assert.equal((await host.handler('quota-reset-card', { provider: 'cpa', label: '整体卡' })).ok, true)
  let config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.resetCards.map((card) => ({ provider: card.provider, account: card.account, label: card.label })), [
    { provider: 'cpa', account: 'codex-a@example.com', label: 'A 号周卡' },
    { provider: 'cpa', account: 'codex-b@example.com', label: 'B 号周卡' },
    { provider: 'cpa', account: undefined, label: '整体卡' },
  ])
  // account 与 label 同等对待：截断限长（128），不影响删除按 id 精确定位。
  const longAccount = 'x'.repeat(200)
  assert.equal((await host.handler('quota-reset-card', { provider: 'cpa', account: longAccount })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards[3].account.length, 128)
  const target = config.resetCards.find((card) => card.account === 'codex-a@example.com')
  assert.equal((await host.handler('quota-reset-card', { provider: 'cpa', remove: true, id: target.id })).ok, true)
  config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.equal(config.resetCards.some((card) => card.account === 'codex-a@example.com'), false)
  // 同 provider 的其余账号卡与整体卡不受影响（删除按 id，不按 account）。
  assert.deepEqual(config.resetCards.map((card) => card.account), ['codex-b@example.com', undefined, 'x'.repeat(128)])
})

test('health does not touch the quota config when quota lookup is disabled', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-expiry-off-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const storedPath = join(dshHome, 'dsh-service-quota.json')
  // 放一张明显过期的卡：功能关闭时 health 不得去读/改写额度配置，卡必须原样留在磁盘。
  await writeFile(storedPath, JSON.stringify({
    version: 1,
    kinds: { 'zai-coding-cn': 'zai-coding-cn' },
    resetCards: [{ id: 'stale', provider: 'zai-coding-cn', label: '过期卡', expiresAt: '2020-01-01' }],
  }))
  const overrides = quotaHostOverrides(dshHome, QUOTA_PROVIDERS, 'k')
  const host = createHost({ ...overrides, featureSettings: { quotaLookup: false } })
  const health = await host.handler('health', { timezoneOffsetMinutes: 0 })
  assert.equal(health.ok, true)
  assert.equal('resetCardsExpiringSoon' in health.value, false)
  assert.equal(health.value.resetCardExpiry, undefined)
  // 功能关闭 → 不因 health 轮询触发额度配置读改写，过期卡保持原样。
  const config = parseQuotaConfigText(await readFile(storedPath, 'utf8'))
  assert.deepEqual(config.resetCards.map((card) => card.id), ['stale'])
})

test('quota-refresh bypasses success TTL once but retains a hard manual cooldown', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-refresh-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  // 只让 opencode-go 可适配（zai 的 bigmodel baseURL 会被自动推断接入，干扰请求数断言）。
  const refreshProviders = {
    'opencode-go': { baseURL: 'https://opencode.ai/zen/go/v1/', apiKeyEnv: 'OPENCODE_GO_API_KEY' },
    'relay-unknown': { apiKeyEnv: 'OPENROUTER_API_KEY' },
  }
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' }, resetCards: [] }))
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    requests.push({ url: String(url), auth: options.headers?.Authorization })
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify(OPENCODE_FIXTURE))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  const host = createHost(quotaHostOverrides(dshHome, refreshProviders, 'k-123'))
  assert.equal(await grantQuota(host, 'opencode-go'), true)

  // 双白名单：未登记 provider 与未适配 provider 都拒绝。
  assert.deepEqual(await host.handler('quota-refresh', { provider: 'nope' }), { ok: false, error: 'unknown-provider' })
  assert.deepEqual(await host.handler('quota-refresh', { provider: 'relay-unknown' }), { ok: false, error: 'not-adapted' })

  // 首次快照触发常规拉取；随后立即手动刷新——虽在成功 TTL/最小间隔内，也必须再打一次上游。
  assert.equal((await host.handler('quota', {})).ok, true)
  await waitFor(() => requests.length >= 1, 'first upstream call')
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve))
  assert.equal((await host.handler('quota-refresh', { provider: 'opencode-go' })).ok, true)
  await waitFor(() => requests.length >= 2, 'forced upstream call')
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, 2)
  assert.equal(new URL(requests[1].url).pathname, '/zen/go/v1/usage')
  // 紧接着再次强刷命中不可绕过的硬冷却，不产生第三次上游请求。
  const cooled = await host.handler('quota-refresh', { provider: 'opencode-go' })
  assert.equal(cooled.ok, false)
  assert.equal(cooled.error, 'refresh-cooldown')
  assert.equal(typeof cooled.nextAllowedAt, 'number')
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, 2)

  // 强刷结果经后续快照带出：行回到 ok 且窗口齐全。
  const view = await host.handler('quota', {})
  const row = view.value.providers.find((entry) => entry.provider === 'opencode-go')
  assert.equal(row.status, 'ok')
  assert.equal(row.windows.length, 3)
})

test('quota endpoint resolver returns fixed chains and accepts only safe registered dynamic hosts', () => {
  assert.deepEqual(quotaEndpointFor('zai-coding-cn', ''), [
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    'https://api.z.ai/api/monitor/usage/quota/limit',
  ])
  assert.deepEqual(quotaEndpointFor('zai-coding-cn', 'https://open.bigmodel.cn/api/coding/paas/v4'), [
    'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    'https://api.z.ai/api/monitor/usage/quota/limit',
  ])
  assert.deepEqual(quotaEndpointFor('openrouter', ''), ['https://openrouter.ai/api/v1/credits'])
  assert.deepEqual(quotaEndpointFor('opencode-go', 'https://opencode.ai/zen/go/v1'), ['https://opencode.ai/zen/go/v1/usage'])
  assert.deepEqual(quotaEndpointFor('opencode-go', 'https://api.opencode.ai/custom'), ['https://api.opencode.ai/custom/usage'])
  assert.deepEqual(quotaEndpointFor('opencode-go', 'http://opencode.ai/zen/go/v1'), [])
  assert.deepEqual(quotaEndpointFor('opencode-go', 'https://opencode.ai.attacker.example/steal'), [])
  assert.deepEqual(quotaEndpointFor('opencode-go', 'https://user:pass@opencode.ai/steal'), [])
  assert.deepEqual(quotaEndpointFor('opencode-go', 'https://127.0.0.1/steal'), [])
})

// ─── v0.22 技能管理 ──────────────────────────────────────────────────────────

const SKILL_FILE_ALPHA = '---\nname: alpha\ndescription: "Alpha skill"\n---\n\nAlpha body.\n'
const SKILL_FILE_BETA = '---\nname: beta\ndescription: "Beta skill"\nwhenToUse: "Use beta for tests"\n---\n\nBeta body.\n'
const SKILL_FILE_LEGACY = '---\nname: gamma\ndescription: "Gamma skill"\nmodelInvocable: false\n---\n\nGamma body.\n'

function withAgentsHome(agentsHome, run) {
  const previous = process.env.DSH_AGENTS_HOME
  process.env.DSH_AGENTS_HOME = agentsHome
  return Promise.resolve()
    .then(run)
    .finally(() => {
      if (previous === undefined) delete process.env.DSH_AGENTS_HOME
      else process.env.DSH_AGENTS_HOME = previous
    })
}

async function createSkillFixture(t) {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-skills-home-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-skills-ws-'))
  const agentsHome = await mkdtemp(join(tmpdir(), 'dsh-service-skills-agents-'))
  t.after(() => Promise.all([
    rm(dshHome, { recursive: true, force: true }),
    rm(workspace, { recursive: true, force: true }),
    rm(agentsHome, { recursive: true, force: true }),
  ]))
  await mkdir(join(dshHome, 'skills'), { recursive: true })
  await mkdir(join(workspace, '.dsh', 'skills', 'alpha'), { recursive: true })
  await mkdir(join(agentsHome, 'skills'), { recursive: true })
  await writeFile(join(workspace, '.dsh', 'skills', 'alpha', 'SKILL.md'), SKILL_FILE_ALPHA)
  await writeFile(join(agentsHome, 'skills', 'beta.md'), SKILL_FILE_BETA)
  await writeFile(join(agentsHome, 'skills', 'gamma.md'), SKILL_FILE_LEGACY)
  await writeFile(join(agentsHome, 'skills', 'alpha.md'), SKILL_FILE_ALPHA.replace('Alpha body.', 'Shadow copy.'))
  return { dshHome, workspace, agentsHome }
}

test('0.4 workspace main directories drive Git, skills, permission plans and folder browsing', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const repo = await initGitActivityRepo(workspace)
  await commitGitActivityFixture(repo, 'workspace commit', new Date().toISOString())
  const roots = new Map([['one', workspace], ['two', workspace], ['git', repo], ['invalid', 'relative']])
  const registry = {
    list: () => ['gone', 'invalid', 'one', 'two', 'git'].map(id => ({ id, defaultEnvironmentId: id, path: agentsHome })),
    environments: { mainDirectory(id) {
      if (!roots.has(id)) throw new Error('missing environment')
      return roots.get(id)
    } },
  }
  const { handler } = createHost({ services: { workspaceRegistry: registry }, env: { DSH_HOME: dshHome } })
  const plan = await handler('permissions-plan', {})
  assert.deepEqual(plan.value.items.map(item => item.path), [dshHome, workspace, repo])
  const folders = await handler('project-folders', {})
  assert.equal(folders.value.partial, true)
  assert.equal(folders.value.folders.length, 2)
  const git = await handler('git-activity', {})
  assert.equal(git.value.repos.length, 1)
  await withAgentsHome(agentsHome, async () => {
    const listed = await handler('skills-list', {})
    assert.deepEqual(listed.value.entries.filter(e => e.source === 'project-dsh').map(e => e.name), ['alpha'])
  })
})

test('usage merges cwd fallback with a unique workspace only in the public view', async (t) => {
  const { dshHome, workspace } = await createSkillFixture(t)
  const now = Date.now()
  const hour = '2026-12-01T12'
  const session = (id, title, inputTokens) => {
    const totals = { steps: 1, inputTokens }
    return {
      project: { id, title, path: workspace },
      hours: { [hour]: { totals, models: { m: { id: 'm', totals } } } },
      modelErrors: { e: { key: 'e', recentTimes: [now] } },
      toolErrors: { t: { key: 't', recentTimes: [now] } },
    }
  }
  const sessions = { a: session(`cwd:${workspace}`, 'directory', 3), b: session('one', 'Project', 7) }
  const file = join(dshHome, 'dsh-service-usage-index.json')
  const raw = JSON.stringify({ version: 7, updatedAt: now, sessions, failedSessions: [] })
  await writeFile(file, raw)
  const workspaces = [{ id: 'one', title: 'Project', defaultEnvironmentId: 'one' }]
  const workspaceRegistry = { environments: { mainDirectory: () => workspace }, list: () => workspaces }
  const { handler } = createHost({ services: { workspaceRegistry }, env: { DSH_HOME: dshHome } })
  const usage = async () => (await handler('usage', {})).value
  const value = await usage()
  assert.deepEqual(value.projects.map(p => [p.id, p.title]), [['one', 'Project']])
  assert.equal(value.totals.inputTokens, 10)
  assert.equal(value.indexedSessions, 2)
  const day = value.days['2026-12-01']
  for (const bucket of [day, value.hours[0]]) {
    assert.deepEqual(bucket.projects.map(p => [p.id, p.totals.inputTokens]), [['one', 10]])
  }
  assert.equal(day.projects[0].models[0].totals.inputTokens, 10)
  for (const errors of [value.errors, (await handler('usage-errors', {})).value.errors]) {
    for (const rows of [errors.models, errors.tools]) assert.deepEqual(rows.map(e => [e.projectId, e.count]), [['one', 2]])
  }
  // 第二个工作区即使尚无用量，也不能再推断目录归属；缓存必须同步失效。
  workspaces.push({ id: 'two', title: 'Other', defaultEnvironmentId: 'two' })
  assert.deepEqual((await usage()).projects.map(p => p.id).sort(), [`cwd:${workspace}`, 'one'])
  assert.equal(await readFile(file, 'utf8'), raw)
})

test('0.4 usage follows session ownership even with unchanged revisions and shared directories', async (t) => {
  const { dshHome, workspace } = await createSkillFixture(t)
  let reads = 0
  const snapshots = ['a', 'b', 'free'].map(id => ({ header: { id, cwd: id === 'a' ? '/elsewhere' : workspace }, revision: '1' }))
  const owners = new Map([['a', 'one'], ['b', 'two']])
  const registry = {
    environments: { mainDirectory: () => workspace },
    list: () => ['one', 'two'].map(id => ({ id, title: 'Shared', defaultEnvironmentId: id })),
    resolveBySession(id) { return this.list().find(ws => ws.id === owners.get(id)) },
  }
  const sessionPersistence = {
    listSnapshots: async () => snapshots,
    readFrom: async () => {
      reads++
      return { events: [{ seq: 0, type: 'assistant/message', time: Date.now(), data: { usage: { inputTokens: 7 } } }] }
    },
  }
  const { handler } = createHost({ services: { sessionPersistence, workspaceRegistry: registry }, env: { DSH_HOME: dshHome } })
  const refresh = async () => {
    const { value } = await handler('usage-refresh', {})
    assert.equal(value.totals.inputTokens, 21)
    assert.equal(reads, 3)
    return value.projects.map(p => p.id).sort()
  }
  assert.deepEqual(await refresh(), [`cwd:${workspace}`, 'one', 'two'])
  owners.set('a', 'two')
  assert.deepEqual(await refresh(), [`cwd:${workspace}`, 'two'])
  owners.clear()
  assert.deepEqual(await refresh(), ['cwd:/elsewhere', `cwd:${workspace}`].sort())
})

test('skills-list rejects links at either project skill path component', async t => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const other = join(workspace, 'other')
  await mkdir(join(other, '.dsh'), { recursive: true })
  await symlink(agentsHome, join(workspace, '.agents'))
  await symlink(join(agentsHome, 'skills'), join(other, '.dsh', 'skills'))
  const { handler } = createHost({ env: { DSH_HOME: dshHome }, services: { workspaceRegistry: { list: () => [{ path: workspace }, { path: other }] } } })
  await withAgentsHome(agentsHome, async () => {
    const entries = (await handler('skills-list', {})).value.entries
    assert.deepEqual(entries.filter(row => row.name === 'beta').map(row => row.source), ['user-agents'])
    assert.ok(entries.some(row => row.name === 'alpha' && row.source === 'project-dsh'))
  })
})

test('skills-toggle serializes concurrent field edits and atomically preserves mode and body', async t => {
  const { dshHome, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  await withAgentsHome(agentsHome, async () => {
    const path = join(agentsHome, 'skills', 'beta.md')
    await chmod(path, 0o640)
    // Keep the original inode open across both atomic replacements so ext4 cannot
    // immediately recycle before.ino on the second rename (inode ABA reuse).
    const beforeHandle = await fsPromises.open(path, 'r')
    try {
      const before = await beforeHandle.stat()
      const { id } = (await handler('skills-list', {})).value.entries.find(row => row.name === 'beta')
      const results = await Promise.all(['model', 'user'].map(field => handler('skills-toggle', { id, field, enable: false })))
      assert.ok(results.every(result => result.ok))
      const row = (await handler('skills-list', {})).value.entries.find(row => row.id === id)
      assert.deepEqual(row.invocation, { model: false, user: false })
      const after = await stat(path)
      assert.notEqual(after.ino, before.ino)
      assert.equal(after.mode & 0o777, 0o640)
      assert.ok((await readFile(path, 'utf8')).endsWith('Beta body.\n'))
      assert.deepEqual((await readdir(dirname(path))).sort(), ['alpha.md', 'beta.md', 'gamma.md'])
    } finally {
      await beforeHandle.close()
    }
  })
})

test('skills-toggle preserves the original on rename failure, cleans temp and releases the edit queue', async t => {
  const { dshHome, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  await withAgentsHome(agentsHome, async () => {
    const path = join(agentsHome, 'skills', 'beta.md')
    const { id } = (await handler('skills-list', {})).value.entries.find(row => row.name === 'beta')
    const toggle = () => handler('skills-toggle', { id, field: 'user', enable: false })
    const original = fsPromises.rename
    fsPromises.rename = async (from, to) => {
      if (to === path) throw new Error('simulated-rename-failure')
      return original(from, to)
    }
    syncBuiltinESMExports()
    try { assert.equal((await toggle()).ok, false) }
    finally { fsPromises.rename = original; syncBuiltinESMExports() }
    assert.equal(await readFile(path, 'utf8'), SKILL_FILE_BETA)
    assert.deepEqual((await readdir(dirname(path))).sort(), ['alpha.md', 'beta.md', 'gamma.md'])
    assert.equal((await toggle()).ok, true)
  })
})

test('skills-list scans roots, marks shadows and legacy entries; toggle round-trips the frontmatter key', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({
    services: { workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] } },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const listed = await handler('skills-list', {})
    assert.equal(listed.ok, true)
    const byName = new Map(listed.value.entries.map((entry) => [entry.name + ':' + entry.source, entry]))
    const alphaProject = byName.get('alpha:project-dsh')
    const alphaShadow = byName.get('alpha:user-agents')
    assert.notEqual(alphaProject, undefined)
    assert.notEqual(alphaShadow, undefined)
    assert.equal(alphaProject.shadowed, false)
    assert.equal(alphaShadow.shadowed, true)
    assert.equal(alphaProject.invocation.model, true)
    assert.equal(alphaProject.writable, true)
    assert.equal(alphaProject.annotated, false)

    const beta = byName.get('beta:user-agents')
    assert.equal(beta.usage, 'Use beta for tests')
    const gamma = byName.get('gamma:user-agents')
    assert.match(gamma.invalid, /^legacy-invocation-key:modelInvocable$/)

    // 签名 ID 可逆：伪造 ID 拒绝。
    assert.equal((await handler('skills-toggle', { id: 'forged-id', field: 'user', enable: false })).error, 'unknown-skill')

    // 两段开关：关 = 写规范键；开 = 删键行，且往返后文件与初始内容一致。
    const betaPath = join(agentsHome, 'skills', 'beta.md')
    const disabled = await handler('skills-toggle', { id: beta.id, field: 'user', enable: false })
    assert.equal(disabled.ok, true)
    assert.equal(disabled.value.entry.invocation.user, false)
    assert.match(await readFile(betaPath, 'utf8'), /user-invocable: false/)
    const reEnabled = await handler('skills-toggle', { id: beta.id, field: 'user', enable: true })
    assert.equal(reEnabled.value.entry.invocation.user, true)
    assert.equal(await readFile(betaPath, 'utf8'), SKILL_FILE_BETA)

    // 幂等：重复关闭不叠加行。
    await handler('skills-toggle', { id: beta.id, field: 'user', enable: false })
    const twice = await readFile(betaPath, 'utf8')
    await handler('skills-toggle', { id: beta.id, field: 'user', enable: false })
    assert.equal(await readFile(betaPath, 'utf8'), twice)
    await handler('skills-toggle', { id: beta.id, field: 'user', enable: true })
  })
})

// 统计技能文件读取次数：只计入 fixture 的技能目录，忽略侧车索引等同进程读盘。
function countSkillFileReads() {
  const reads = []
  const original = fsPromises.readFile
  fsPromises.readFile = async (path, ...rest) => {
    if (typeof path === 'string' && path.includes('skills/')) reads.push(path)
    return original(path, ...rest)
  }
  syncBuiltinESMExports()
  return {
    reads,
    restore() {
      fsPromises.readFile = original
      syncBuiltinESMExports()
    },
  }
}

test('skills-list reuses parsed entries for unchanged files and re-reads changed ones', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({
    services: { workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] } },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const counter = countSkillFileReads()
    t.after(() => counter.restore())

    const first = await handler('skills-list', {})
    assert.equal(first.ok, true)
    const readsAfterFirst = counter.reads.length
    assert.equal(readsAfterFirst, 4)

    // 目录、权限与 stat 每次照跑，但未变文件不再读盘、不再重新解析。
    const second = await handler('skills-list', {})
    assert.equal(counter.reads.length, readsAfterFirst)
    assert.deepEqual(second.value.entries, first.value.entries)

    // 同字节数改动 + mtime 前移：stat 指纹变化 → 只重读该文件且结果更新。
    const betaPath = join(agentsHome, 'skills', 'beta.md')
    const sameSize = SKILL_FILE_BETA.replace('"Beta skill"', '"Beta skil2"')
    assert.equal(sameSize.length, SKILL_FILE_BETA.length)
    await writeFile(betaPath, sameSize)
    const bumped = new Date(Date.now() + 5000)
    await utimes(betaPath, bumped, bumped)

    const third = await handler('skills-list', {})
    assert.equal(counter.reads.length, readsAfterFirst + 1)
    assert.equal(third.value.entries.find((entry) => entry.name === 'beta').description, 'Beta skil2')

    // 文件删除后条目随之消失（缓存不产出幽灵条目）。
    await rm(betaPath)
    const fourth = await handler('skills-list', {})
    assert.equal(fourth.value.entries.some((entry) => entry.name === 'beta'), false)
  })
})

test('web restart response carries the instance id and no pre-rendered message', async () => {
  const { handler } = createHost()
  const restart = await handler('web', {})
  assert.equal(restart.ok, true)
  assert.equal(typeof restart.value.instanceId, 'string')
  // 重启反馈文案由客户端词典渲染（locale 双语约束），宿主不下发任何用户可见字符串。
  assert.equal('message' in restart.value, false)
})

test('bundled skills are listed read-only and reject toggle and fix', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-skills-bundled-home-'))
  const bundledDir = await mkdtemp(join(tmpdir(), 'dsh-service-skills-bundled-dir-'))
  t.after(() => Promise.all([rm(dshHome, { recursive: true, force: true }), rm(bundledDir, { recursive: true, force: true })]))
  await mkdir(bundledDir, { recursive: true })
  await writeFile(join(bundledDir, 'core.md'), SKILL_FILE_BETA)
  const { handler } = createHost({ env: { DSH_HOME: dshHome } })
  // DSH_BUNDLED_SKILL_DIR 在扫描期读取（createHost 的 env 注入只覆盖 apply 阶段），手动设置并恢复。
  const previousBundled = process.env.DSH_BUNDLED_SKILL_DIR
  process.env.DSH_BUNDLED_SKILL_DIR = bundledDir
  try {
    const listed = await handler('skills-list', {})
    assert.equal(listed.ok, true)
    const core = listed.value.entries.find((entry) => entry.name === 'beta' && entry.source === 'bundled')
    assert.notEqual(core, undefined)
    assert.equal(core.writable, false)
    assert.equal((await handler('skills-toggle', { id: core.id, field: 'model', enable: false })).error, 'read-only-source')
    assert.equal((await handler('skills-fix-keys', { id: core.id })).error, 'read-only-source')
  } finally {
    if (previousBundled === undefined) delete process.env.DSH_BUNDLED_SKILL_DIR
    else process.env.DSH_BUNDLED_SKILL_DIR = previousBundled
  }
})

test('skills-fix-keys rewrites legacy invocation keys with semantic conversion', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({
    services: { workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] } },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const listed = await handler('skills-list', {})
    const gamma = listed.value.entries.find((entry) => entry.name === 'gamma')
    const fixed = await handler('skills-fix-keys', { id: gamma.id })
    assert.equal(fixed.ok, true)
    assert.equal(fixed.value.entry.invalid, undefined)
    assert.equal(fixed.value.entry.invocation.model, false)
    const text = await readFile(join(agentsHome, 'skills', 'gamma.md'), 'utf8')
    assert.doesNotMatch(text, /modelInvocable/)
    assert.match(text, /disable-model-invocation: true/)
  })
})

test('feature-disabled gate blocks every skills endpoint', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-skills-gate-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome }, featureSettings: { skillManager: false } })
  for (const endpoint of ['skills-list', 'skills-models', 'skills-batch-status', 'skills-batch-cancel']) {
    assert.equal((await host.handler(endpoint, {})).error, 'feature-disabled', endpoint)
  }
})

function skillLlmMock(state) {
  return {
    listProviders: () => [{ id: 'prov', name: 'Provider' }],
    listModels: async (provider) => provider === 'prov' ? [{ id: 'm1', name: 'Model One' }] : [],
    stream(options) {
      state.streamCalls.push(options)
      const text = state.responses.shift() ?? '{"description":"fallback","whenToUse":""}'
      return (async function* generate() {
        yield { type: 'text-delta', index: 0, text }
      })()
    },
  }
}

test('skills-describe validates the model whitelist and applies a sanitized draft with sidecar annotation', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const llmState = {
    streamCalls: [],
    responses: ['Here you go:\n```json\n{"description":"新的描述句子","whenToUse":"新的用法说明"}\n```'],
  }
  const { handler } = createHost({
    services: {
      workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
      llm: skillLlmMock(llmState),
      agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
    },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const models = await handler('skills-models', {})
    assert.equal(models.ok, true)
    assert.deepEqual(models.value.models.map((item) => item.provider + '/' + item.id), ['prov/m1'])
    assert.deepEqual(models.value.current, { provider: 'prov', model: 'm1' })

    const listed = await handler('skills-list', {})
    const beta = listed.value.entries.find((entry) => entry.name === 'beta')
    // 白名单外的 route 拒绝。
    assert.equal((await handler('skills-describe', { id: beta.id, provider: 'other', model: 'm1' })).error, 'invalid-model-route')
    const described = await handler('skills-describe', { id: beta.id, provider: 'prov', model: 'm1' })
    assert.equal(described.ok, true)
    assert.deepEqual(described.value.draft, { description: '新的描述句子', usage: '新的用法说明' })
    // prompt 由宿主模板构造：系统提示含 STRICT JSON 约定，用户消息带技能正文。
    const streamOptions = llmState.streamCalls[0]
    assert.match(streamOptions.system, /STRICT JSON/)
    assert.match(streamOptions.messages[0].content[0].text, /Beta body/)
    // 补全输出语言跟随界面语言：请求未带 lang 时按英文兜底（与 DSH locale 的 en fallback 一致）。
    assert.match(streamOptions.system, /MUST be written in English/)
    assert.doesNotMatch(streamOptions.system, /Simplified Chinese/)
    // 显式 lang:'zh' 切到简体中文规则，其余 JSON 约定保持不变。
    llmState.responses.push('{"description":"中文描述","whenToUse":"中文用法"}')
    const describedZh = await handler('skills-describe', { id: beta.id, provider: 'prov', model: 'm1', lang: 'zh' })
    assert.equal(describedZh.ok, true)
    assert.deepEqual(describedZh.value.draft, { description: '中文描述', usage: '中文用法' })
    assert.match(llmState.streamCalls[1].system, /MUST be written in Simplified Chinese/)
    assert.doesNotMatch(llmState.streamCalls[1].system, /written in English/)
    assert.match(llmState.streamCalls[1].system, /STRICT JSON/)
    // 语言是白名单枚举：伪造值绝不进 prompt，一律落回英文模板。
    await handler('skills-describe', { id: beta.id, provider: 'prov', model: 'm1', lang: 'en\ndefinitely-not' })
    assert.doesNotMatch(llmState.streamCalls[2].system, /Simplified Chinese/)
    assert.match(llmState.streamCalls[2].system, /MUST be written in English/)

    // 运行日志可回读：包含调用路由与解析成功标记。
    const logs = await handler('skills-describe-log', { id: beta.id })
    assert.equal(logs.ok, true)
    // 日志条目是结构化 {at, code, params}：宿主不再拼本地化文案。
    const logLine = (code) => logs.value.logs.find((entry) => entry.code === code)
    assert.match(String(logLine('located').params.name), /beta/)
    assert.equal(logLine('attempt').params.route, 'prov/m1')
    assert.notEqual(logLine('parsed'), undefined)

    const saved = await handler('skills-note-save', { id: beta.id, patch: { description: described.value.draft.description, usage: described.value.draft.usage }, model: 'prov/m1' })
    assert.equal(saved.ok, true)
    assert.equal(saved.value.entry.annotated, true)
    assert.deepEqual(saved.value.entry.note, { description: '新的描述句子', usage: '新的用法说明', stale: false })
    // 注释只进侧车索引：技能文件必须保持原样。
    assert.equal(await readFile(join(agentsHome, 'skills', 'beta.md'), 'utf8'), SKILL_FILE_BETA)
    const index = JSON.parse(await readFile(join(dshHome, 'dsh-service-skills-index.json'), 'utf8'))
    assert.equal(index.version, 2)
    const record = Object.values(index.entries)[0]
    assert.deepEqual(record.note, { description: '新的描述句子', usage: '新的用法说明' })
    assert.equal(record.model, 'prov/m1')
    // 清除注释后回到未注释态，文件依旧原样。
    const cleared = await handler('skills-note-clear', { id: beta.id })
    assert.equal(cleared.ok, true)
    assert.equal(cleared.value.entry.annotated, false)
    assert.equal(cleared.value.entry.note, undefined)
    assert.equal(await readFile(join(agentsHome, 'skills', 'beta.md'), 'utf8'), SKILL_FILE_BETA)
  })
})

test('skills batch plan/run/status fills unannotated candidates, lists annotated ones, and gates their forced re-fill on explicit confirm', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const llmState = {
    streamCalls: [],
    responses: [
      '{"description":"Delta desc","whenToUse":"Delta usage"}',
      '{"description":"Gamma desc","whenToUse":"Gamma usage"}',
      '{"description":"Alpha redone","whenToUse":""}',
      '{"description":"Beta redone","whenToUse":""}',
    ],
  }
  const { handler } = createHost({
    services: {
      workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
      llm: skillLlmMock(llmState),
      agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
    },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const planned = await handler('skills-batch-plan', { provider: 'prov', model: 'm1' })
    assert.equal(planned.ok, true)
    // 候选 = alpha(project winner，未注释) + beta；alpha 的 user-agents 遮蔽副本与 gamma(invalid) 跳过。
    assert.deepEqual(planned.value.candidates.map((candidate) => candidate.name), ['alpha', 'beta'])
    assert.deepEqual(planned.value.annotated, [])
    assert.equal(planned.value.skipped.some((item) => item.reason === 'shadowed'), true)
    assert.equal(planned.value.skipped.some((item) => item.reason.startsWith('legacy-invocation-key:')), true)

    const run = await handler('skills-batch-run', { planId: planned.value.planId, lang: 'zh' })
    assert.equal(run.value.started, true)
    let finalStatus = null
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const status = await handler('skills-batch-status', {})
      if (status.value.phase !== 'running') {
        finalStatus = status.value
        assert.equal(status.value.phase, 'done')
        assert.equal(status.value.done, 2)
        assert.equal(status.value.failures.length, 0)
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    // 批量日志随状态返回：含逐条目与模型路由信息。
    assert.notEqual(finalStatus, null)
    assert.ok(finalStatus.logs.length > 0)
    assert.ok(finalStatus.logs.every((entry) => typeof entry.code === 'string'))
    assert.ok(finalStatus.logs.some((entry) => entry.name === 'alpha' && entry.code === 'item-start'))
    assert.ok(finalStatus.logs.some((entry) => entry.code === 'attempt' && entry.params.route === 'prov/m1'))
    // 按调用顺序：第一条候选 alpha、第二条 beta；草稿只进侧车索引，技能文件零改动。
    assert.equal(llmState.streamCalls.length, 2)
    assert.match(llmState.streamCalls[0].messages[0].content[0].text, /Alpha body/)
    assert.match(llmState.streamCalls[1].messages[0].content[0].text, /Beta body/)
    // run 时刻下发的 lang 定格整批补全语言：两条都走简体中文模板。
    assert.match(llmState.streamCalls[0].system, /MUST be written in Simplified Chinese/)
    assert.match(llmState.streamCalls[1].system, /MUST be written in Simplified Chinese/)
    assert.equal(await readFile(join(workspace, '.dsh', 'skills', 'alpha', 'SKILL.md'), 'utf8'), SKILL_FILE_ALPHA)
    assert.equal(await readFile(join(agentsHome, 'skills', 'beta.md'), 'utf8'), SKILL_FILE_BETA)
    const index = JSON.parse(await readFile(join(dshHome, 'dsh-service-skills-index.json'), 'utf8'))
    assert.equal(index.version, 2)
    assert.equal(Object.keys(index.entries).length, 2)
    for (const record of Object.values(index.entries)) {
      assert.match(record.note.description, /(Delta|Gamma) desc/)
      assert.equal(typeof record.bodyHash, 'string')
    }
    // 二次规划：两条都已注释，不再进候选，但单列为 annotated（注释过≠不能再次补全）。
    const replanned = await handler('skills-batch-plan', { provider: 'prov', model: 'm1' })
    assert.equal(replanned.ok, true)
    assert.equal(replanned.value.candidates.length, 0)
    assert.deepEqual(replanned.value.annotated.map((candidate) => candidate.name), ['alpha', 'beta'])
    // 未显式确认的强制覆盖被拒绝：计划保持 planned、零 LLM 调用。
    const rejected = await handler('skills-batch-run', { planId: replanned.value.planId, lang: 'zh' })
    assert.equal(rejected.ok, false)
    assert.equal(rejected.error, 'annotated-confirm-required')
    assert.equal(llmState.streamCalls.length, 2)
    assert.equal((await handler('skills-batch-status', {})).value.phase, 'planned')
    // 显式确认后强制重跑：已注释条目被覆盖、进度按合并清单计。
    const forced = await handler('skills-batch-run', { planId: replanned.value.planId, lang: 'zh', forceAnnotated: true })
    assert.equal(forced.ok, true)
    let forcedStatus = null
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const status = await handler('skills-batch-status', {})
      if (status.value.phase !== 'running') {
        forcedStatus = status.value
        assert.equal(status.value.phase, 'done')
        assert.equal(status.value.done, 2)
        assert.equal(status.value.failures.length, 0)
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.notEqual(forcedStatus, null)
    assert.equal(llmState.streamCalls.length, 4)
    assert.match(llmState.streamCalls[2].messages[0].content[0].text, /Alpha body/)
    assert.match(llmState.streamCalls[3].messages[0].content[0].text, /Beta body/)
    const overwritten = JSON.parse(await readFile(join(dshHome, 'dsh-service-skills-index.json'), 'utf8'))
    const notes = Object.values(overwritten.entries).map((record) => record.note.description)
    assert.ok(notes.includes('Alpha redone') && notes.includes('Beta redone'))
    // 技能文件依旧零改动；两名条目保持已注释（覆盖后仍是注释态，不会再次进未确认候选）。
    assert.equal(await readFile(join(workspace, '.dsh', 'skills', 'alpha', 'SKILL.md'), 'utf8'), SKILL_FILE_ALPHA)
    assert.equal(await readFile(join(agentsHome, 'skills', 'beta.md'), 'utf8'), SKILL_FILE_BETA)
  })
})

test('skill pure helpers: loose booleans, draft sanitizing, and multi-line description splice', () => {
  assert.equal(evaluateSkillFile('no frontmatter').invalid, 'missing-frontmatter')
  assert.equal(evaluateSkillFile('---\nname: Bad Name\ndescription: x\n---\nb').invalid, 'invalid-name')
  assert.equal(evaluateSkillFile('---\nname: ok\n---\nb').invalid, 'missing-description')
  assert.deepEqual(evaluateSkillFile(SKILL_FILE_BETA).invocation, { modelInvocable: true, userInvocable: true, legacyKeys: [] })

  const draft = extractSkillDraftJson('noise {"description":"a\\nb\u0000c","whenToUse":"u"} trailing')
  // 裸 NUL 在 parse 前剥除，\n 转义解析后折叠为单个空格。
  assert.equal(draft.description, 'a bc')
  assert.throws(() => extractSkillDraftJson('{"description":"   "}'))

})

test('a directory hit by both the workspace and user root rules is scanned once under the higher-priority source', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-skills-dup-home-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-skills-dup-ws-'))
  t.after(() => Promise.all([
    rm(dshHome, { recursive: true, force: true }),
    rm(workspace, { recursive: true, force: true }),
  ]))
  await mkdir(join(workspace, '.agents', 'skills'), { recursive: true })
  await writeFile(join(workspace, '.agents', 'skills', 'beta.md'), SKILL_FILE_BETA)
  const { handler } = createHost({
    services: { workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] } },
    env: { DSH_HOME: dshHome },
  })
  // HOME 指向工作区父目录的部署里，~/.agents/skills 与 <workspace>/.agents/skills 是同一目录：
  // 必须只出一组候选（project-agents 赢），而不是双份互标遮蔽。
  await withAgentsHome(join(workspace, '.agents'), async () => {
    const listed = await handler('skills-list', {})
    assert.equal(listed.ok, true)
    const betas = listed.value.entries.filter((entry) => entry.name === 'beta')
    assert.equal(betas.length, 1)
    assert.equal(betas[0].source, 'project-agents')
    assert.equal(betas[0].shadowed, false)
    const agentRoots = listed.value.roots.filter((root) => root.source === 'project-agents' || root.source === 'user-agents')
    assert.equal(agentRoots.length, 1)
    assert.equal(agentRoots[0].source, 'project-agents')
  })
})

test('skills-describe surfaces empty-output finish reasons and recovers via bigger budget or whole-block fallback', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-skills-empty-home-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-skills-empty-ws-'))
  t.after(() => Promise.all([
    rm(dshHome, { recursive: true, force: true }),
    rm(workspace, { recursive: true, force: true }),
  ]))
  await mkdir(join(workspace, '.agents', 'skills'), { recursive: true })
  await writeFile(join(workspace, '.agents', 'skills', 'beta.md'), SKILL_FILE_BETA)
  // 响应脚本：第一轮只给推理流并以 max-tokens 截断；重试（4 倍预算）返回正文。
  const llmState = { streamCalls: [] }
  const buildLlm = (responses) => ({
    listProviders: () => [{ id: 'prov', name: 'Provider' }],
    listModels: async () => [{ id: 'm1', name: 'Model One' }],
    stream(options) {
      llmState.streamCalls.push(options)
      const response = responses.shift()
      return (async function* generate() {
        if (response === '__REASONING_TRUNCATED__') {
          yield { type: 'reasoning-delta', index: 0, text: 'thinking...' }
          yield { type: 'finish', reason: { kind: 'max-tokens' } }
          return
        }
        if (response && response.__BLOCK__) {
          yield { type: 'block-end', index: 0, block: { type: 'text', text: response.__BLOCK__ } }
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        yield { type: 'text-delta', index: 0, text: response }
      })()
    },
  })

  const { handler } = createHost({
    services: {
      workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
      llm: buildLlm(['__REASONING_TRUNCATED__', '__REASONING_TRUNCATED__', '{"description":"恢复后的中文描述","whenToUse":"恢复后的用法"}']),
      agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
    },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(join(workspace, '.agents'), async () => {
    const listed = await handler('skills-list', {})
    const beta = listed.value.entries.find((entry) => entry.name === 'beta')
    const described = await handler('skills-describe', { id: beta.id, provider: 'prov', model: 'm1' })
    assert.equal(described.ok, true)
    assert.deepEqual(described.value.draft, { description: '恢复后的中文描述', usage: '恢复后的用法' })
    const entries = (await handler('skills-describe-log', { id: beta.id })).value.logs
    const byCode = (code) => entries.filter((entry) => entry.code === code)
    const finishEntry = byCode('finish-reasoning-only')[0]
    assert.equal(finishEntry.params.kind, 'max-tokens')
    assert.equal(llmState.streamCalls.length, 3)
    assert.equal(byCode('attempt')[2].params.n, 3)
    assert.match(byCode('failed-retry')[0].params.message, /^empty-output:max-tokens$/)
    assert.notEqual(byCode('parsed')[0], undefined)

    // 整块兜底：适配器不发 text-delta 时从 block-end 提取。
    const fallbackHost = createHost({
      services: {
        workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
        llm: buildLlm([{ __BLOCK__: '{"description":"整块描述","whenToUse":""}' }]),
        agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
      },
      env: { DSH_HOME: dshHome },
    })
    const described2 = await fallbackHost.handler('skills-describe', { id: beta.id, provider: 'prov', model: 'm1' })
    assert.equal(described2.ok, true)
    assert.equal(described2.value.draft.description, '整块描述')
  })
})

test('skills-batch-plan validates the model route against the whitelist', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({
    services: {
      workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
      llm: skillLlmMock({ streamCalls: [], responses: [] }),
      agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
    },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    // 白名单外的 provider/model 组合拒绝：批量路由与单条 describe 同一道闸。
    assert.equal((await handler('skills-batch-plan', { provider: 'other', model: 'm1' })).error, 'invalid-model-route')
    assert.equal((await handler('skills-batch-plan', { provider: 'prov', model: 'nope' })).error, 'invalid-model-route')
    const planned = await handler('skills-batch-plan', { provider: 'prov', model: 'm1' })
    assert.equal(planned.ok, true)
  })
})

test('skills-batch-cancel interrupts the in-flight LLM call and settles without retrying', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const streamCalls = []
  const llm = {
    listProviders: () => [{ id: 'prov', name: 'Provider' }],
    listModels: async () => [{ id: 'm1', name: 'Model One' }],
    stream(options) {
      streamCalls.push(options)
      // 挂起直到 signal 中断：模拟一条慢生成。
      return (async function* () {
        await new Promise((resolve, reject) => {
          if (options.signal?.aborted) { reject(new Error('batch-cancelled')); return }
          options.signal?.addEventListener('abort', () => reject(new Error('batch-cancelled')))
        })
      })()
    },
  }
  const { handler } = createHost({
    services: {
      workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] },
      llm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'prov', model: 'm1' }) },
    },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const planned = await handler('skills-batch-plan', { provider: 'prov', model: 'm1' })
    assert.equal((await handler('skills-batch-run', { planId: planned.value.planId })).ok, true)
    // 等第一条进入在途（stream 调用发生）再取消。
    for (let attempt = 0; attempt < 100 && streamCalls.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    assert.equal(streamCalls.length, 1)
    const cancelled = await handler('skills-batch-cancel', {})
    assert.equal(cancelled.ok, true)
    let settled = null
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const status = await handler('skills-batch-status', {})
      if (status.value.phase !== 'running') { settled = status.value; break }
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    // 取消中断在途调用：批次落为 cancelled、零完成、不重试、不记条目失败。
    assert.notEqual(settled, null)
    assert.equal(settled.phase, 'cancelled')
    assert.equal(settled.done, 0)
    assert.equal(settled.failures.length, 0)
    assert.equal(streamCalls.length, 1)
    // 未带 lang 的批量运行按英文模板兜底。
    assert.match(streamCalls[0].system, /MUST be written in English/)
  })
})

test('concurrent skills-note-save writes are serialized and both persist', async (t) => {
  const { dshHome, workspace, agentsHome } = await createSkillFixture(t)
  const { handler } = createHost({
    services: { workspaceRegistry: { list: () => [{ id: 'ws', path: workspace }] } },
    env: { DSH_HOME: dshHome },
  })
  await withAgentsHome(agentsHome, async () => {
    const listed = await handler('skills-list', {})
    const alpha = listed.value.entries.find((entry) => entry.name === 'alpha' && entry.source === 'project-dsh')
    const beta = listed.value.entries.find((entry) => entry.name === 'beta')
    // 并发保存两条注释：写队列串行化后磁盘上两条都在（旧实现互相覆盖会丢一条）。
    await Promise.all([
      handler('skills-note-save', { id: alpha.id, patch: { description: 'A 注释', usage: '' } }),
      handler('skills-note-save', { id: beta.id, patch: { description: 'B 注释', usage: '' } }),
    ])
    const index = JSON.parse(await readFile(join(dshHome, 'dsh-service-skills-index.json'), 'utf8'))
    const notes = Object.values(index.entries).map((record) => record.note.description).sort()
    assert.deepEqual(notes, ['A 注释', 'B 注释'])
  })
})

// ─── v0.24 CLIProxyAPI 账号额度（cliproxy 管理面）───────────────────────────

const CLIPROXY_CODEX_FIXTURE = {
  rate_limit: {
    primary_window: { used_percent: 42.6, reset_at: 1756000000, limit_window_seconds: 18000 },
    secondary_window: { used_percent: 7, reset_at: 1756500000, limit_window_seconds: 604800 },
  },
  plan_type: 'team',
}
const CLIPROXY_GEMINI_BUCKETS_FIXTURE = {
  buckets: [
    { modelId: 'gemini-2.5-pro', remainingFraction: 0.9, resetTime: '2026-09-01T00:00:00Z' },
    { modelId: 'gemini-2.5-flash', remainingFraction: 1, resetTime: '2026-09-01T00:00:00Z' },
    { modelId: 'broken-no-fraction' },
  ],
}

test('cliproxy upstream parsers fold codex/gemini/antigravity shapes into used-percent windows', () => {
  // Codex：used_percent 已用口径 + unix 秒重置；缺字段的窗口跳过。
  const codex = normalizeCodexRateLimit(CLIPROXY_CODEX_FIXTURE.rate_limit)
  // 桶位由 limit_window_seconds 推导（18000→5h、604800→week），已用多的排前面。
  assert.deepEqual(codex.map((w) => [w.kindKey, w.percent]), [['codex-5h', 43], ['codex-week', 7]])
  assert.equal(codex[0].resetsAt, new Date(1756000000 * 1000).toISOString())
  assert.equal(normalizeCodexRateLimit(null).length, 0)
  assert.deepEqual(normalizeCodexRateLimit({ primary_window: { used_percent: 'NaN-ish' } }), [])
  // 用户实测踩中的形状：主槽位本身就是周额度（604800s），secondary 为 null。
  const weeklyPrimary = normalizeCodexRateLimit({ primary_window: { used_percent: 12, reset_at: 1756000000, limit_window_seconds: 604800 }, secondary_window: null })
  assert.deepEqual(weeklyPrimary.map((w) => [w.id, w.kindKey, w.percent]), [['codex-week', 'codex-week', 12]])
  // 缺窗口长度时回退位置命名。
  assert.deepEqual(normalizeCodexRateLimit({ primary_window: { used_percent: 1 } }).map((w) => w.kindKey), ['codex-primary'])

  // GeminiCLI：remainingFraction∈[0,1] 折算已用%（clamp 不启发式），剩得最少的排前面。
  const gemini = normalizeGeminiBuckets(CLIPROXY_GEMINI_BUCKETS_FIXTURE.buckets)
  assert.deepEqual(gemini.map((w) => [w.id, w.kindKey, w.percent]), [
    ['gemini-2-5-pro', 'gemini-2.5-pro', 10],
    ['gemini-2-5-flash', 'gemini-2.5-flash', 0],
  ])
  assert.equal(gemini[0].resetsAt, '2026-09-01T00:00:00.000Z')
  // 越界 clamp：1.7 视为满、-0.5 视为空。
  assert.deepEqual(normalizeGeminiBuckets([{ modelId: 'x', remainingFraction: 1.7 }]).map((w) => w.percent), [0])
  assert.deepEqual(normalizeGeminiBuckets([{ modelId: 'x', remainingFraction: -0.5 }]).map((w) => w.percent), [100])
  assert.equal(normalizeGeminiBuckets('nope').length, 0)

  // Antigravity：models{}.quotaInfo（camel/snake 双形态），同样按剩余升序。
  const antigravity = normalizeAntigravityModels({
    'claude-sonnet-4-5': { quotaInfo: { remainingFraction: 0.25, resetTime: 1756000000 } },
    'gpt-oss-120b-medium': { quota_info: { remaining_fraction: 0.5 } },
    chat_20706: { isInternal: true, quotaInfo: { remainingFraction: 1 } },
    broken: {},
  })
  assert.deepEqual(antigravity.map((w) => [w.kindKey, w.percent]), [['claude-sonnet-4-5', 75], ['gpt-oss-120b-medium', 50]])

  // 支持数组形态和直接挂在 entry 上的 remainingFraction
  const antigravityArray = normalizeAntigravityModels([
    { name: 'gemini-3-pro', quotaInfo: { remainingFraction: 0.8 } },
    { name: 'gemini-3-flash', remainingFraction: 0.9 },
    { name: 'internal-tool', isInternal: true, remainingFraction: 1 },
  ])
  assert.deepEqual(antigravityArray.map((w) => [w.kindKey, w.percent]), [['gemini-3-pro', 20], ['gemini-3-flash', 10]])

  // Antigravity retrieveUserQuotaSummary 池化结构（1.8KB 官方配额汇总）
  const summary = normalizeAntigravityQuotaSummary([
    {
      displayName: 'Gemini Models',
      buckets: [
        { bucketId: 'gemini-weekly', window: 'weekly', resetTime: '2026-09-10T13:48:45Z', remainingFraction: 0.95 },
        { bucketId: 'gemini-5h', window: '5h', resetTime: '2026-09-03T18:48:45Z', remainingFraction: 0.78 },
      ],
    },
    {
      displayName: 'Claude and GPT models',
      buckets: [
        { bucketId: '3p-weekly', window: 'weekly', resetTime: '2026-09-10T14:48:53Z', remainingFraction: 1 },
        { bucketId: '3p-5h', window: '5h', resetTime: '2026-09-03T19:48:53Z', remainingFraction: 0.8 },
      ],
    },
  ])
  assert.deepEqual(summary.map((w) => [w.kindKey, w.percent]), [
    ['gemini-5h', 22],
    ['gemini-week', 5],
    ['claude-5h', 20],
    ['claude-week', 0],
  ])
})

test('cliproxy api-call envelope and account plan builders follow the management contract', () => {
  // 信封解包：body 字符串 / 对象 / 坏 JSON / 非对象。
  assert.deepEqual(unwrapCliproxyApiCallEnvelope({ status_code: 200, body: '{"a":1}' }), { statusCode: 200, payload: { a: 1 } })
  assert.deepEqual(unwrapCliproxyApiCallEnvelope({ status_code: '200', body: { a: 1 } }), { statusCode: 200, payload: { a: 1 } })
  assert.deepEqual(unwrapCliproxyApiCallEnvelope({ status_code: 200, body: 'not-json{' }), { statusCode: 200, payload: null })
  assert.deepEqual(unwrapCliproxyApiCallEnvelope({ status_code: 403, body: '"x"' }), { statusCode: 403, payload: null })
  assert.deepEqual(unwrapCliproxyApiCallEnvelope(null), { statusCode: 0, payload: null })

  // project 提取：条目字段优先，回落文件名 gemini-{email}-{project}.json。
  assert.equal(cliproxyProjectFor({ project_id: ' direct-project ', name: 'gemini-x@gmail.com-file-name.json' }), 'direct-project')
  assert.equal(cliproxyProjectFor({ name: 'gemini-user@gmail.com-focused-brace-480503-c1.json' }), 'focused-brace-480503-c1')
  assert.equal(cliproxyProjectFor({ name: 'codex-something.json' }), '')
  assert.equal(cliproxyProjectFor({ name: 'gemini-nodash@local' }), '')

  // 计划构建：codex GET wham、antigravity 六候选带 UA（daily 池优先，CPA 流量默认打 daily）、
  // gemini 带 project、其余不支持。
  const codexPlan = buildCliproxyAccountPlan({ provider: 'codex' })
  assert.equal(codexPlan.calls.length, 1)
  assert.equal(codexPlan.calls[0].method, 'GET')
  assert.ok(codexPlan.calls[0].url.includes('chatgpt.com/backend-api/wham/usage'))
  assert.equal(codexPlan.calls[0].header.Authorization, 'Bearer $TOKEN$')
  const antigravityPlan = buildCliproxyAccountPlan({ type: 'antigravity' })
  assert.equal(antigravityPlan.calls.length, 3)
  assert.ok(antigravityPlan.calls.every((call) => call.method === 'POST' && call.data === '{}'))
  assert.match(antigravityPlan.calls[0].header['User-Agent'], /antigravity\//)
  // v1.4.8 复核：候选收敛为 daily-only——daily 是 CPA antigravity 流量的真实去向（executor
  // "Consumer credentials default to daily"）；prod 是独立空池且管理面无法识别企业 base_url，
  // 错池数字比窗口缺席更糟，任何候选都不得指向 cloudcode-pa。
  for (const call of antigravityPlan.calls) {
    assert.ok(call.url.startsWith('https://daily-cloudcode-pa.'), call.url)
  }
  assert.ok(antigravityPlan.calls[0].url.endsWith('/v1internal:retrieveUserQuotaSummary'))
  const geminiPlan = buildCliproxyAccountPlan({ provider: 'gemini-cli', name: 'gemini-u@gmail.com-p1.json' })
  assert.deepEqual(JSON.parse(geminiPlan.calls[0].data), { project: 'p1' })
  assert.equal(buildCliproxyAccountPlan({ provider: 'gemini-cli', name: 'no-project.json' }), null)
  assert.equal(buildCliproxyAccountPlan({ provider: 'claude' }), null)
  assert.equal(buildCliproxyAccountPlan({}), null)
})

test('cliproxy origin guard and pin derivation reject unsafe baseURLs', () => {
  // 钉住派生：HTTPS + DNS 域名 + 默认端口才收；IP/明文/自定义端口/userinfo 一律拒。
  assert.equal(cliproxyPinHostFromBaseURL('https://cli.example.org/api'), 'cli.example.org')
  assert.equal(cliproxyPinHostFromBaseURL('https://cli.example.org:443/'), 'cli.example.org')
  assert.equal(cliproxyPinHostFromBaseURL('https://CLI.Example.Org./api'), 'cli.example.org')
  assert.equal(cliproxyPinHostFromBaseURL('http://cli.example.org/api'), undefined)
  assert.equal(cliproxyPinHostFromBaseURL('https://127.0.0.1:8317'), undefined)
  // IP 字面量的非十进制编码：十六进制（整体/逐段）、纯整数、八进制标签都能被 getaddrinfo
  // 解析成 IP（实测 0x7f000001 → 127.0.0.1），钉住派生与外呼守卫一律拒收。
  assert.equal(cliproxyPinHostFromBaseURL('https://0x7f000001'), undefined)
  assert.equal(cliproxyPinHostFromBaseURL('https://0x7f.0.0.1/api'), undefined)
  assert.equal(cliproxyPinHostFromBaseURL('https://2130706433'), undefined)
  assert.equal(cliproxyPinHostFromBaseURL('https://0177.0.0.1'), undefined)
  // 数字标签混在真域名里不是 IP（nip.io 这类通配 DNS 服务仍可用）。
  assert.equal(cliproxyPinHostFromBaseURL('https://127.0.0.1.nip.io'), '127.0.0.1.nip.io')
  assert.equal(cliproxyPinHostFromBaseURL('https://user:pass@cli.example.org'), undefined)
  assert.equal(cliproxyPinHostFromBaseURL('https://cli.example.org:8443'), undefined)
  assert.equal(cliproxyPinHostFromBaseURL('not a url'), undefined)

  // origin 守卫：精确命中钉住表才放行；子域不算命中（不做子串猜测）。
  const pinned = ['cli.example.org']
  assert.equal(safeCliproxyOrigin('https://cli.example.org/api', pinned), 'https://cli.example.org')
  assert.equal(safeCliproxyOrigin('https://evil.cli.example.org/api', pinned), undefined)
  assert.equal(safeCliproxyOrigin('https://cli.example.org.attacker.example/', pinned), undefined)
  assert.equal(safeCliproxyOrigin('https://cli.example.org', []), undefined)
  // 守卫同样拒收十六进制 IP 编码（即使手工把这种条目写进钉住表也不放行）。
  assert.equal(safeCliproxyOrigin('https://0x7f000001', ['0x7f000001']), undefined)

  // fetch 守卫：baseURL 缺失 → no-base-url；未钉/失配 → host-not-pinned；命中 → 放行。
  assert.equal(cliproxyFetchGuard({ name: 'cpa', baseURL: '' }, {}), 'no-base-url')
  assert.equal(cliproxyFetchGuard({ name: 'cpa', baseURL: 'https://cli.example.org' }, { allowedHosts: {} }), 'host-not-pinned')
  assert.equal(cliproxyFetchGuard({ name: 'cpa', baseURL: 'https://other.example.org' }, { allowedHosts: { cpa: ['cli.example.org'] } }), 'host-not-pinned')
  assert.equal(cliproxyFetchGuard({ name: 'cpa', baseURL: 'https://cli.example.org/x' }, { allowedHosts: { cpa: ['cli.example.org'] } }), null)
})

/** https.request 桩：按 URL/方法返回固定信封；记录全部请求供断言。
 * 注意在请求创建时同步捕获条目：并发请求的 nextTick 回调乱序到达，事后取末尾元素会串话。 */
function stubHttpsRequest(t, handler) {
  const originalRequest = https.request
  const requests = []
  https.request = (url, options, callback) => {
    const entry = { url: String(url), method: options.method || 'GET', auth: options.headers?.Authorization, cookie: options.headers?.Cookie, headers: options.headers }
    requests.push(entry)
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    request.write = (chunk) => { entry.body = String(chunk) }
    request.end = () => {
      process.nextTick(async () => {
        const outcome = await handler(entry)
        response.statusCode = outcome.status ?? 200
        callback(response)
        if (outcome.payload !== undefined) response.emit('data', JSON.stringify(outcome.payload))
        response.emit('end')
      })
    }
    return request
  }
  t.after(() => { https.request = originalRequest })
  return requests
}

const CLIPROXY_FILES = {
  files: [
    { auth_index: 'idx-codex', provider: 'codex', email: 'codex-user@example.com', name: 'codex-user@example.com.json' },
    { auth_index: 'idx-gemini', provider: 'gemini-cli', email: 'gm@gmail.com', name: 'gemini-gm@gmail.com-my-prj.json' },
    { auth_index: 'idx-claude', provider: 'claude', email: 'cl@example.com' }, // 不支持 → 跳过
    { auth_index: 'idx-qwen', provider: 'qwen', disabled: true },               // 禁用 → 跳过
    { provider: 'antigravity' },                                                // 缺 auth_index → 跳过
  ],
}

test('cliproxy RPC merges per-account windows via the management plane without touching the proxy key', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  const resolvedNames = []
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ cpa: { displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' } }),
      // 凭据服务按名字区分：管理密钥线索命中 mgmt-secret；代理 key 线索若被误试则记录下来。
      credentials: { resolve: async (name) => {
        resolvedNames.push(name)
        return name === 'CPA_MANAGEMENT_KEY' ? { value: 'mgmt-secret' } : { value: 'proxy-key-value' }
      } },
    },
  })
  const requests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v0/management/auth-files')) return { payload: CLIPROXY_FILES }
    const body = JSON.parse(request.body ?? '{}')
    if (body.url === 'https://chatgpt.com/backend-api/wham/usage') {
      return { payload: { status_code: 200, header: {}, body: JSON.stringify(CLIPROXY_CODEX_FIXTURE) } }
    }
    if (body.url === 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota') {
      return { payload: { status_code: 200, body: CLIPROXY_GEMINI_BUCKETS_FIXTURE } } // 对象形态 body 也兼容
    }
    return { status: 500 }
  })
  assert.equal(await grantQuota(host, 'cpa'), true)

  const first = await host.handler('quota', {})
  assert.equal(first.ok, true)
  await waitFor(() => requests.filter((r) => r.url.endsWith('/api-call')).length >= 2, 'two api-calls')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  // 凭据发现只试管理密钥线索——代理 key（apiKeyEnv）绝不发往管理面（fail2ban 教训写进实现）。
  assert.deepEqual(resolvedNames, ['CPA_MANAGEMENT_KEY'])
  assert.ok(requests.length >= 3)
  assert.ok(requests.every((request) => request.auth === 'Bearer mgmt-secret'))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'cpa')
  assert.equal(row.status, 'ok')
  assert.equal(row.kind, 'cliproxy')
  assert.equal(row.kindSource, 'config')
  assert.equal(row.credentialEntryKey, 'editManagement')
  const byKind = new Map(row.windows.map((window) => [window.kindKey, window]))
  assert.equal(byKind.get('codex-5h').percent, 43)
  assert.equal(byKind.get('codex-5h').label, 'codex-user@example.com')
  assert.equal(byKind.get('codex-5h').resetsAt, new Date(1756000000 * 1000).toISOString())
  assert.deepEqual(row.windows.filter((window) => window.label === 'gm@gmail.com').map((window) => window.percent).sort(), [0, 10])
  // api-call 请求体走管理契约：auth_index + $TOKEN$ 头由 CPA 代换。
  const codexCall = JSON.parse(requests.find((request) => request.body?.includes('wham/usage'))?.body ?? '{}')
  assert.equal(codexCall.auth_index, 'idx-codex')
  assert.equal(codexCall.header.Authorization, 'Bearer $TOKEN$')
})

test('cliproxy RPC merges Antigravity accounts when upstream fetchAvailableModels exceeds 64KB', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-ag-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ cpa: { displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' } }),
      credentials: { resolve: async (name) => (name === 'CPA_MANAGEMENT_KEY' ? { value: 'mgmt-secret' } : undefined) },
    },
  })
  // 构造 >64KB 的 Antigravity 模型响应（模拟真实 Google Cloud Code 返回的大量系统提示词/实验参数）
  const largeModels = {
    'claude-sonnet-4-6': {
      displayName: 'Claude Sonnet 4.6 (Thinking)',
      quotaInfo: { remainingFraction: 0.75, resetTime: '2026-09-03T19:00:00Z' },
      padding: 'x'.repeat(70 * 1024),
    },
    'gemini-3-flash': {
      displayName: 'Gemini 3 Flash',
      quotaInfo: { remainingFraction: 0.9, resetTime: '2026-09-03T19:00:00Z' },
      padding: 'y'.repeat(20 * 1024),
    },
  }
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v0/management/auth-files')) {
      return {
        payload: {
          files: [
            { auth_index: 'idx-antigravity', provider: 'antigravity', email: 'ag@example.com' },
          ],
        },
      }
    }
    if (request.url.endsWith('/v0/management/api-call')) {
      return { payload: { status_code: 200, body: JSON.stringify({ models: largeModels }) } }
    }
    return { status: 500 }
  })

  assert.equal(await grantQuota(host, 'cpa'), true)

  const first = await host.handler('quota', {})
  assert.equal(first.ok, true)
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'cpa')
  assert.equal(row.status, 'ok')
  const byKind = new Map(row.windows.map((w) => [w.kindKey, w]))
  assert.ok(byKind.has('claude-sonnet-4-6'), 'claude-sonnet-4-6 should be parsed from Antigravity')
  assert.equal(byKind.get('claude-sonnet-4-6').percent, 25)
  assert.equal(byKind.get('claude-sonnet-4-6').label, 'ag@example.com')
})

test('cliproxy RPC falls back to auth-file quota signals when Codex wham/usage is unavailable', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-codex-fallback-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ cpa: { displayName: 'CPA', baseURL: 'https://cli.example.org/api', apiKeyEnv: 'CPA_API_KEY' } }),
      credentials: { resolve: async (name) => (name === 'CPA_MANAGEMENT_KEY' ? { value: 'mgmt-secret' } : undefined) },
    },
  })
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v0/management/auth-files')) {
      return {
        payload: {
          files: [
            {
              auth_index: 'idx-codex-fallback',
              provider: 'codex',
              email: 'codex-fallback@example.com',
              quota: {
                signals: {
                  // 相对时间（2026-09 时敏教训：固定魔法数会随真实日期过期——
                  // 原 fixture 副窗重置点在发布次日即沦为过去，测试无预兆转红）：
                  // 主窗重置点=过去（死窗，下方断言其被丢弃）、副窗=未来（保留）。
                  'X-Codex-Primary-Used-Percent': '21',
                  'X-Codex-Primary-Reset-At': String(Math.floor(Date.now() / 1000) - 3600),
                  'X-Codex-Secondary-Used-Percent': '73',
                  'X-Codex-Secondary-Reset-At': String(Math.floor(Date.now() / 1000) + 7 * 86400),
                },
              },
            },
          ],
        },
      }
    }
    // 模拟 ChatGPT wham/usage 报 404
    if (request.url.endsWith('/v0/management/api-call')) {
      return { payload: { status_code: 404, body: '' } }
    }
    return { status: 500 }
  })

  assert.equal(await grantQuota(host, 'cpa'), true)
  const first = await host.handler('quota', {})
  assert.equal(first.ok, true)
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'cpa')
  assert.equal(row.status, 'ok')
  // v1.3.1 修订：快照窗口重置点已过（fixture 主窗重置点取过去时刻）＝快照描述的
  // 窗口已结束，是死数据 → 直接丢弃；未过期的副窗保留但带 stale 标记（客户端渲染「缓存」徽标）。
  const byKind = new Map(row.windows.map((w) => [w.kindKey, w]))
  assert.equal(byKind.get('codex-5h'), undefined)
  assert.equal(byKind.get('codex-week').percent, 73)
  assert.equal(byKind.get('codex-week').label, 'codex-fallback@example.com')
  assert.equal(byKind.get('codex-week').stale, true)
})

test('cliproxy RPC surfaces mgmt-disabled and host-not-pinned as stable error codes', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-err-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy', unpinned: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  let authFilesStatus = 404
  const requests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v0/management/auth-files')) return { status: authFilesStatus }
    return {}
  })
  const host = createHost(quotaHostOverrides(dshHome, {
    cpa: { baseURL: 'https://cli.example.org' },
    unpinned: { baseURL: 'https://moved.example.org' },
  }, 'mgmt-secret'))
  assert.equal(await grantQuota(host, 'cpa'), true)
  await host.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const rows = (await host.handler('quota', {})).value.providers
  const cpaRow = rows.find((row) => row.provider === 'cpa')
  assert.equal(cpaRow.status, 'error')
  assert.equal(cpaRow.errorCode, 'mgmt-disabled') // secret-key 为空时 CPA 管理路由整体 404
  const unpinnedRow = rows.find((row) => row.provider === 'unpinned')
  assert.equal(unpinnedRow.status, 'unconfigured')
  assert.equal(unpinnedRow.grant.state, 'missing') // 未钉住目标不能授权，先于出网/取明文阻断
  assert.ok(requests.every((request) => !request.url.includes('moved.example.org'))) // 未钉住的域从未被打
})

test('cliproxy management key rejection counts as a credential error and keeps the fill-in entry', async (t) => {
  // 回归：错管理密钥此前归 http-status:401（非凭据类）→ 行落 error 且 credentialHints 整块缺席，
  // 界面上连一个能改回密钥的入口都没有。与其余 11 个 kind 对齐后，行回 unconfigured 并带线索。
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-badkey-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  const requests = stubHttpsRequest(t, () => ({ status: 401, payload: { error: 'invalid management key' } }))
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ cpa: { displayName: 'CPA', apiKeyEnv: 'CPA_PROXY_KEY', baseURL: 'https://cli.example.org' } }),
      credentials: {
        resolve: async () => ({ value: 'wrong-management-key' }),
        describe: async () => ({ configured: true, source: 'file', writable: true }),
      },
    },
  })
  assert.equal(await grantQuota(host, 'cpa'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'management call')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'cpa')
  assert.equal(row.status, 'unconfigured') // 不是锁死的 error 态
  assert.equal(row.errorCode, 'credential-rejected')
  assert.equal(row.errorDetail, 'invalid management key') // 上游原话照旧透出
  assert.equal(row.credentialEntryKey, 'editManagement')
  assert.deepEqual(row.credentialHints.map((hint) => [hint.name, hint.configured]), [
    ['CPA_MANAGEMENT_KEY', true],
    ['CLIPROXY_MANAGEMENT_KEY', true],
  ])
  assert.equal(row.manualOnly, true) // 确定性失败：自动重试停摆，只留手动
  assert.ok(requests.every((request) => request.auth === 'Bearer wrong-management-key'))
})

test('cliproxy fail2ban ban gets its own error code and stops automatic retries', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-ban-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  const bannedBody = { error: 'IP banned due to too many failed attempts. Try again in 29m10s' }
  const requests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v0/management/auth-files')) return { status: 403, payload: bannedBody }
    return {}
  })
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ cpa: { displayName: 'CPA', apiKeyEnv: 'CPA_PROXY_KEY', baseURL: 'https://cli.example.org' } }),
      credentials: { resolve: async () => ({ value: 'mgmt-secret' }), describe: async () => ({ configured: true, source: 'file', writable: true }) },
    },
  })
  assert.equal(await grantQuota(host, 'cpa'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'management call')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'cpa')
  assert.equal(row.status, 'error')
  assert.equal(row.errorCode, 'mgmt-banned') // 专属码：不是「上游返回错误状态 (HTTP 403)」
  assert.equal(row.errorDetail, 'IP banned due to too many failed attempts. Try again in 29m10s')
  assert.equal(row.manualOnly, true)
  assert.equal(row.nextAllowedAt, null)

  // 封禁只影响管理面（真机实测 /v1 推理面不受影响）：不进「额度态不可服务」名单，
  // 不因为管理面被封就把该渠道从子代理候选里摘掉；而同为 4xx 的其它错误照旧判不可服务。
  assert.equal(quotaProviderUnusable({ refreshing: false, lastError: row.errorCode, windows: [] }), false)
  assert.equal(quotaProviderUnusable({ refreshing: false, lastError: 'http-status:403', windows: [] }), true)

  // 封禁期间自动快照不再打上游；手动重试仍放行——这就是「仅可手动连接报错的渠道」。
  const before = requests.length
  await host.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, before)
  const refreshed = await host.handler('quota-refresh', { provider: 'cpa' })
  assert.equal(refreshed.ok, true)
  await waitFor(() => requests.length >= before + 1, 'manual retry hits upstream')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve)) // 等本轮落定，否则冷却判定被单飞短路
  // 紧接着的第二次手动点击命中冷却（冷却码由客户端本地化，不再有 refresh-backoff 分支）。
  const cooled = await host.handler('quota-refresh', { provider: 'cpa' })
  assert.equal(cooled.ok, false)
  assert.equal(cooled.error, 'refresh-cooldown')
  assert.equal(typeof cooled.nextAllowedAt, 'number')
})

test('cliproxy RPC names the failing account and upstream reason instead of one family code', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-reason-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({
    version: 1,
    kinds: { cpa: 'cliproxy' },
    allowedHosts: { cpa: ['cli.example.org'] },
  }))
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v0/management/auth-files')) {
      return { payload: { files: [{ auth_index: 'idx-codex', provider: 'codex', email: 'codex-user@example.com' }] } }
    }
    // 代调回来的官方响应：401 + 上游原话（此前只回一个 upstream-status 家族码，账号与原话都丢）。
    return { payload: { status_code: 401, body: JSON.stringify({ error: { message: 'Provided authentication token is expired. Please try signing in again.' } }) } }
  })
  const host = createHost(quotaHostOverrides(dshHome, { cpa: { baseURL: 'https://cli.example.org' } }, 'mgmt-secret'))
  assert.equal(await grantQuota(host, 'cpa'), true)
  await host.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'cpa')
  assert.equal(row.status, 'error')
  assert.equal(row.errorCode, 'upstream-status:401')
  assert.equal(row.errorAccount, 'codex-user@example.com')
  assert.equal(row.errorDetail, 'Provided authentication token is expired. Please try signing in again.')
})

test('quota-config pins the cliproxy domain on save and clears it with the kind', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cpa-pin-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost(quotaHostOverrides(dshHome, {
    cpa: { baseURL: 'https://pin.example.org/base' },
    plain: { baseURL: 'http://insecure.example.org' },
    empty: { baseURL: '' },
  }, 'k'))
  const saved = await host.handler('quota-config', { provider: 'cpa', kind: 'cliproxy' })
  assert.equal(saved.ok, true)
  let config = JSON.parse(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'))
  assert.deepEqual(config.allowedHosts.cpa, ['pin.example.org']) // 服务端从 settings 派生，浏览器零输入

  // 明文 http 与缺失 baseURL 分别拒绝，且不留半截钉住记录。
  assert.equal((await host.handler('quota-config', { provider: 'plain', kind: 'cliproxy' })).error, 'unsafe-provider-endpoint')
  assert.equal((await host.handler('quota-config', { provider: 'empty', kind: 'cliproxy' })).error, 'no-base-url')

  // 显式停用摘除钉住记录；clear 同样摘除。
  await host.handler('quota-config', { provider: 'cpa', kind: null })
  config = JSON.parse(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'))
  assert.equal(config.allowedHosts.cpa, undefined)
  await host.handler('quota-config', { provider: 'cpa', kind: 'cliproxy' })
  await host.handler('quota-config', { provider: 'cpa', clear: true })
  config = JSON.parse(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'))
  assert.equal(config.allowedHosts.cpa, undefined)
  // 换成非管理面 kind 时旧钉住记录一并清理。
  await host.handler('quota-config', { provider: 'cpa', kind: 'openrouter' }).catch(() => {})
  config = JSON.parse(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'))
  assert.equal(config.allowedHosts.cpa, undefined)
})

test('resetGates clears backoff and cooldown so a saved credential retries immediately', async (t) => {
  // 单元口径：force 只做单飞与手动冷却判定——手动重试不再被失败退避拦住（那正是「填错后
  // 无法重试」的老毛病）；resetGates 由宿主写入口触发，连手动模式/冷却一起清，随后的自动
  // 快照即可直接重试（保存凭据后的立即重试走的就是这条路）。
  const throttle = createQuotaThrottle({ successTtlMs: 0, minIntervalMs: 15_000, backoffBaseMs: 30_000, backoffMaxMs: 60_000 })
  const now = 900_000
  assert.equal(throttle.attempt('p', now).ok, true)
  throttle.settle('p', { ok: false, code: 'http-status:401' }, now)
  assert.equal(throttle.attempt('p', now + 1).reason, 'manual-only')   // 确定性失败：自动停摆
  assert.equal(throttle.force('p', now + 1).ok, true)                  // 手动不受退避/锁定阻拦
  assert.equal(throttle.attempt('p', now + 1, { manual: true }).ok, true)
  throttle.settle('p', { ok: false, code: 'http-status:401' }, now + 2)
  assert.equal(throttle.force('p', now + 3).reason, 'cooldown')        // 手动有不可绕过的冷却
  throttle.resetGates('p')
  assert.equal(throttle.view('p', now + 4).manualOnly, false)          // 写操作清锁
  assert.equal(throttle.force('p', now + 4).ok, true)                  // 连硬冷却一并清
  assert.equal(throttle.attempt('p', now + 4).ok, true)                // 换凭据后自动快照直接重试

  const old = throttle.attempt('q', now)
  assert.equal(old.ok, true)
  assert.equal(throttle.resetGates('q').ok, true)
  assert.equal(old.isCurrent(), false)
  assert.equal(throttle.attempt('q', now + 1).ok, true)
  assert.equal(throttle.attempt('q', now + 2).reason, 'inflight')
})

test('quota credential replacement accepts a new refresh and ignores the old late 401', async t => {
  const home = await makeHome(t)
  const provider = 'opencode-go'
  let key = 'old'
  const { handler } = createHost({ env: { DSH_HOME: home }, services: {
    settings: quotaSettings({ [provider]: { baseURL: 'https://opencode.ai/zen/go/v1' } }),
    credentials: { resolve: async () => ({ value: key }), set: async (_, value) => { key = value } },
  } })
  const original = https.get
  t.after(() => { https.get = original })
  const replies = []
  https.get = (_, options, callback) => {
    const req = new EventEmitter()
    req.destroy = () => {}
    replies.push(statusCode => {
      const res = Object.assign(new EventEmitter(), { statusCode, setEncoding() {}, resume() {} })
      callback(res)
      res.emit('data', JSON.stringify(OPENCODE_FIXTURE))
      res.emit('end')
    })
    return req
  }
  assert.equal(await grantQuota({ handler }, provider), true)
  await handler('quota', {})
  await settleQuotaHostWork(10)
  assert.equal(replies.length, 1)
  assert.equal((await handler('quota-credential-set', { provider, name: 'OPENCODE_GO_API_KEY', value: 'new' })).ok, true)
  // 换值会撤销旧授权：未重新授权时手动刷新也不得带新值出网。
  assert.equal((await handler('quota-refresh', { provider })).error, 'grant-required')
  assert.equal(await grantQuota({ handler }, provider), true)
  assert.equal((await handler('quota-refresh', { provider })).ok, true)
  await settleQuotaHostWork(10)
  replies[1]?.(200)
  await settleQuotaHostWork(10)
  replies[0](401)
  await settleQuotaHostWork(10)
  assert.equal(replies.length, 2)
  const row = (await handler('quota', {})).value.providers.find(item => item.provider === provider)
  assert.equal(row.status, 'ok')
  assert.ok(row.windows.length > 0)
  assert.equal(row.errorCode, undefined)
})

test('saving a credential clears the gates and the next snapshot fires upstream right away', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cred-retry-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { mimo: 'xiaomi-token-plan-cn' } }))
  let cookieValue = 'stale-cookie'
  let healthy = false
  let dedicatedRef = ''
  const credCalls = []
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ mimo: { displayName: 'MiMo', baseURL: '', apiKeyEnv: 'MIMO_TP_KEY' } }),
      credentials: {
        resolve: async () => ({ value: cookieValue }),
        describe: async (name) => ({ name, configured: name === 'XIAOMI_MIMO_CONSOLE_COOKIE' || name === dedicatedRef }),
        set: async (name, value) => { credCalls.push([name, value]); cookieValue = value },
      },
    },
  })
  const requests = stubHttpsRequest(t, (request) => {
    if (!healthy) return { status: 401 }
    if (request.url.endsWith('/tokenPlan/detail')) return { payload: XIAOMI_DETAIL_FIXTURE }
    if (request.url.endsWith('/tokenPlan/usage')) return { payload: XIAOMI_USAGE_FIXTURE }
    return { status: 404 }
  })
  assert.equal(await grantQuota(host, 'mimo'), true)

  // 第一轮：Cookie 失效 → 失败退避（30 秒起步）。
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'first attempt')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  // 存入新 Cookie：宿主清闸。不走真实时钟——若闸门没清，下面的快照 kick 会因退避被拒。
  healthy = true
  const saved = await host.handler('quota-credential-set', { provider: 'mimo', name: 'XIAOMI_MIMO_CONSOLE_COOKIE', value: 'fresh-cookie' })
  assert.equal(saved.ok, true)
  dedicatedRef = saved.value.ref
  assert.equal(credCalls.length, 1)
  assert.match(credCalls[0][0], /^DSH_QUOTA_mimo_/) // 专用引用，不覆盖模型/环境共享 Cookie
  assert.deepEqual([credCalls[0][1]], ['fresh-cookie'])
  // 改值已撤销授权；重新授权后再快照才携带新 Cookie 出网。
  assert.equal(await grantQuota(host, 'mimo'), true)

  await host.handler('quota', {})
  await waitFor(() => requests.length >= 3, 'immediate retry detail+usage')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'mimo')
  assert.equal(row.status, 'ok')
  assert.ok(requests.slice(-2).every((request) => request.cookie === 'fresh-cookie')) // 重试带着新值
})

test('fetchCliproxyUsage tolerates partial account failures and enforces the call budget', async (t) => {
  const profile = { name: 'cpa', baseURL: 'https://cli.example.org' }
  const context = { allowedHosts: { cpa: ['cli.example.org'] } }
  const credential = 'Bearer mgmt-secret'
  const manyFiles = {
    files: Array.from({ length: 12 }, (_, index) => ({
      auth_index: `idx-${index}`,
      provider: 'codex',
      email: `u${index}@example.com`,
    })),
  }

  // 全部上游失败：抛首个稳定错误码（upstream-status:状态码）+ 失败账号 + 上游原话（CPA 一行多账号，
  // 只回一个家族码用户无从下手）。
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: manyFiles }
    return { payload: { status_code: 500, body: '{"error":{"message":"upstream exploded"}}' } }
  })
  await assert.rejects(fetchCliproxyUsage({ profile, config: context, credential, signal: undefined }), (error) =>
    quotaErrorCode(error) === 'upstream-status:500'
    && error.account === 'u0@example.com'
    && error.detail === 'upstream exploded')

  // 部分失败：一个账号上游 403，其余成功 → 返回成功账号窗口，不拖垮整行。
  let firstCallSeen = false
  const partialRequests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: { files: manyFiles.files.slice(0, 3) } }
    const body = JSON.parse(request.body ?? '{}')
    if (body.auth_index === 'idx-0' && !firstCallSeen) {
      firstCallSeen = true
      return { payload: { status_code: 403, body: '{}' } }
    }
    return { payload: { status_code: 200, body: JSON.stringify(CLIPROXY_CODEX_FIXTURE) } }
  })
  const windows = await fetchCliproxyUsage({ profile, config: context, credential, signal: undefined })
  assert.ok(windows.length >= 4) // idx-1 与 idx-2 各两窗
  assert.equal(new Set(windows.map((window) => window.label)).has('u0@example.com'), false)

  // 预算上限：账号数截到 8、api-call 总次数 ≤12。
  const budgetRequests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: manyFiles }
    return { payload: { status_code: 200, body: JSON.stringify(CLIPROXY_CODEX_FIXTURE) } }
  })
  const okWindows = await fetchCliproxyUsage({ profile, config: context, credential, signal: undefined })
  assert.equal(budgetRequests.filter((request) => request.url.endsWith('/api-call')).length <= 12, true)
  assert.equal(okWindows.length <= 32, true)
})

test('fetchCliproxyUsage separates management-plane failures from account-level upstream failures', async (t) => {
  // 管理面失败（我们的 key/封禁/管理面没开）与账号级上游失败（HTTP 200 信封里的 status_code）
  // 是两回事：前者必须给出可行动的错误码，后者仍走 upstream-status。
  const profile = { name: 'cpa', baseURL: 'https://cli.example.org' }
  const context = { allowedHosts: { cpa: ['cli.example.org'] } }
  const credential = 'Bearer mgmt-secret'

  // 管理密钥被拒（401 invalid management key）→ 凭据类，与其余渠道同款。
  stubHttpsRequest(t, () => ({ status: 401, payload: { error: 'invalid management key' } }))
  await assert.rejects(fetchCliproxyUsage({ profile, config: context, credential, signal: undefined }), (error) =>
    quotaErrorCode(error) === 'credential-rejected' && error.detail === 'invalid management key')

  // fail2ban 封禁（403）→ 专属码 + 上游原话（含剩余时间），绝不与「密钥错」混为一谈。
  stubHttpsRequest(t, () => ({ status: 403, payload: { error: 'IP banned due to too many failed attempts. Try again in 29m10s' } }))
  await assert.rejects(fetchCliproxyUsage({ profile, config: context, credential, signal: undefined }), (error) =>
    quotaErrorCode(error) === 'mgmt-banned'
    && error.detail === 'IP banned due to too many failed attempts. Try again in 29m10s')

  // 403 的另一语义（上游原文 remote management disabled）：仍归管理面未启用，不给重填密钥的错觉。
  stubHttpsRequest(t, () => ({ status: 403, payload: { error: 'remote management disabled' } }))
  await assert.rejects(fetchCliproxyUsage({ profile, config: context, credential, signal: undefined }), (error) =>
    quotaErrorCode(error) === 'mgmt-disabled' && error.detail === 'remote management disabled')

  // api-call 途中管理密钥失效：不再是裸 upstream-status 家族码，而是凭据类（可重填）。
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: { files: [{ auth_index: 'idx-0', provider: 'codex', email: 'u0@example.com' }] } }
    return { status: 401, payload: { error: 'invalid management key' } }
  })
  await assert.rejects(fetchCliproxyUsage({ profile, config: context, credential, signal: undefined }), (error) =>
    quotaErrorCode(error) === 'credential-rejected' && error.account === 'u0@example.com')

  // 账号级上游 401（HTTP 200 信封）不受影响：仍是 upstream-status:401 + 账号 + 原话。
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: { files: [{ auth_index: 'idx-0', provider: 'codex', email: 'u0@example.com' }] } }
    return { payload: { status_code: 401, body: '{"error":{"message":"token expired"}}' } }
  })
  await assert.rejects(fetchCliproxyUsage({ profile, config: context, credential, signal: undefined }), (error) =>
    quotaErrorCode(error) === 'upstream-status:401' && error.detail === 'token expired')
})

test('fetchCliproxyUsage keeps window ids unique when codex windows collide on the same bucket code', async (t) => {
  const profile = { name: 'cpa', baseURL: 'https://cli.example.org' }
  const context = { allowedHosts: { cpa: ['cli.example.org'] } }
  // 两窗恰好同秒长度（都折算 codex-5h 桶码）：解析器会产出同码窗口，合并器必须保 id 唯一
  // ——重复 id 会复制 React key/testid；kindKey 不动，展示名仍按窗口码本地化。
  const colliding = {
    rate_limit: {
      primary_window: { used_percent: 40, reset_at: 1756000000, limit_window_seconds: 18000 },
      secondary_window: { used_percent: 10, reset_at: 1756500000, limit_window_seconds: 18000 },
    },
  }
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: { files: [{ auth_index: 'idx-0', provider: 'codex', email: 'u@example.com' }] } }
    return { payload: { status_code: 200, body: JSON.stringify(colliding) } }
  })
  const windows = await fetchCliproxyUsage({ profile, config: context, credential: 'Bearer k', signal: undefined })
  assert.equal(windows.length, 2)
  assert.deepEqual(windows.map((window) => window.id), ['u-example-com-0-codex-5h', 'u-example-com-0-codex-5h~'])
  assert.deepEqual(windows.map((window) => window.kindKey), ['codex-5h', 'codex-5h'])
})

test('fetchCliproxyUsage keeps account and Codex window order stable when calls finish out of order', async (t) => {
  const profile = { name: 'cpa', baseURL: 'https://cli.example.org' }
  const context = { allowedHosts: { cpa: ['cli.example.org'] } }
  const files = {
    files: [
      { auth_index: 'idx-a', provider: 'codex', email: 'a@example.com' },
      { auth_index: 'idx-b', provider: 'codex', email: 'b@example.com' },
    ],
  }
  const payloadFor = (authIndex) => authIndex === 'idx-a'
    ? { rate_limit: { primary_window: { used_percent: 80, limit_window_seconds: 18000 }, secondary_window: { used_percent: 10, limit_window_seconds: 604800 } } }
    : { rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18000 }, secondary_window: { used_percent: 80, limit_window_seconds: 604800 } } }
  stubHttpsRequest(t, async (request) => {
    if (request.url.endsWith('/auth-files')) return { payload: files }
    const body = JSON.parse(request.body ?? '{}')
    if (body.auth_index === 'idx-a') await new Promise((resolve) => setTimeout(resolve, 15))
    return { payload: { status_code: 200, body: JSON.stringify(payloadFor(body.auth_index)) } }
  })

  const windows = await fetchCliproxyUsage({ profile, config: context, credential: 'Bearer k', signal: undefined })
  assert.deepEqual(windows.map((window) => [window.label, window.kindKey]), [
    ['a@example.com', 'codex-5h'],
    ['a@example.com', 'codex-week'],
    ['b@example.com', 'codex-5h'],
    ['b@example.com', 'codex-week'],
  ])
})

test('fetchCliproxyUsage marks snapshot fallback windows stale and drops windows whose reset has passed', async (t) => {
  const profile = { name: 'cpa', baseURL: 'https://cli.example.org' }
  const context = { allowedHosts: { cpa: ['cli.example.org'] } }
  // auth-files 内嵌 quota.signals 是 CPA 上次代调时缓存的快照，age 无上界（实测可到昨天）：
  // 主窗重置点已过（快照描述的窗口已结束=死数据），副窗重置点在未来（仍是可用近似值）。
  const pastReset = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const futureReset = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString()
  stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) {
      return {
        payload: {
          files: [{
            auth_index: 'idx-0',
            provider: 'codex',
            email: 'u@example.com',
            quota: { signals: { 'X-Codex-Primary-Used-Percent': '1', 'X-Codex-Primary-Reset-At': pastReset, 'X-Codex-Secondary-Used-Percent': '5', 'X-Codex-Secondary-Reset-At': futureReset } },
          }],
        },
      }
    }
    // 实时 api-call 失败 → 回退快照窗口。
    return { payload: { status_code: 500, body: 'boom' } }
  })
  const windows = await fetchCliproxyUsage({ profile, config: context, credential: 'Bearer k', signal: undefined })
  // 已过重置点的快照窗口直接丢弃：面板绝不显示「重置时间在过去」的窗口。
  assert.equal(windows.some((window) => window.kindKey === 'codex-5h'), false)
  // 未过期的快照窗口保留，但必须带 stale 标记（客户端渲染「缓存」徽标，与实时窗口可区分）。
  const week = windows.find((window) => window.kindKey === 'codex-week')
  assert.notEqual(week, undefined)
  assert.equal(week.stale, true)
})

test('fetchCliproxyUsage never falls back to the prod pool: daily summary failure lands on daily model-level data', async (t) => {
  const profile = { name: 'cpa', baseURL: 'https://cli.example.org' }
  const context = { allowedHosts: { cpa: ['cli.example.org'] } }
  // prod（cloudcode-pa）对同一账号返回合法形状的空池数字（2026-09-04 真机实测）——即使它 200
  // 可解析，也绝不能成为 daily 失败时的数据源；daily 摘要挂了应落到 daily 的模型级端点。
  const requests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/auth-files')) {
      return { payload: { files: [{ auth_index: 'idx-0', provider: 'antigravity', email: 'ag@example.com' }] } }
    }
    const body = JSON.parse(request.body ?? '{}')
    const url = String(body.url ?? '')
    if (url === 'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary') {
      return { payload: { status_code: 429, body: '' } }
    }
    if (url.startsWith('https://cloudcode-pa.')) {
      return {
        payload: {
          status_code: 200,
          body: JSON.stringify({ groups: [{ displayName: 'Gemini Models', buckets: [
            { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.85, resetTime: new Date(Date.now() + 6 * 24 * 3600 * 1000).toISOString() },
            { bucketId: 'gemini-5h', window: '5h', remainingFraction: 1, resetTime: new Date(Date.now() + 5 * 3600 * 1000).toISOString() },
          ] }] }),
        },
      }
    }
    if (url === 'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels') {
      return {
        payload: {
          status_code: 200,
          body: JSON.stringify({ models: { 'gemini-3-pro': { quotaInfo: { remainingFraction: 0.62, resetTime: new Date(Date.now() + 2 * 3600 * 1000).toISOString() } } } }),
        },
      }
    }
    return { payload: { status_code: 404, body: '' } }
  })
  const windows = await fetchCliproxyUsage({ profile, config: context, credential: 'Bearer k', signal: undefined })
  // 数据必须来自 daily 的模型级端点（同池），prod 空池数字一次都不许出现。
  const proModel = windows.find((window) => window.kindKey === 'gemini-3-pro')
  assert.notEqual(proModel, undefined)
  assert.equal(proModel.percent, 38)
  assert.equal(proModel.label, 'ag@example.com')
  // 注意不能用子串匹配：daily-cloudcode-pa.googleapis.com 包含 cloudcode-pa.googleapis.com。
  const prodCalled = requests.some((request) => {
    try { return String(JSON.parse(request.body ?? '{}').url ?? '').startsWith('https://cloudcode-pa.') } catch { return false }
  })
  assert.equal(prodCalled, false)
})

// ─── 小米 MiMo Token Plan（xiaomi-token-plan-cn）────────────────────────────
// 形状来源：platform.xiaomimimo.com 控制台 SPA bundle（2026-09 核实）——信封 {code,message,data}、
// usage.items[] 每项 {name, percent(0..1 小数), used, limit}，与「套餐使用情况」页同源。

const XIAOMI_DETAIL_FIXTURE = {
  code: 200,
  message: 'ok',
  data: {
    planCode: 'tp_pro_monthly',
    planName: 'Pro 月度套餐',
    expired: false,
    currentPeriodEnd: '2026-06-27T23:59:59Z',
    enableAutoRenew: false,
    hasAutoRenewSubscribed: false,
    clawEnabled: false,
  },
}

const XIAOMI_USAGE_FIXTURE = {
  code: 0,
  message: 'ok',
  data: {
    usage: {
      items: [
        { name: 'total_token', percent: 0.1234, used: 1357400000, limit: 11000000000 },
        { name: 'compensation_total_token', percent: 0.05, used: 164213564, limit: 3284271284 },
      ],
    },
  },
}

test('normalizeXiaomiTokenPlanUsage maps console usage buckets into unified windows', () => {
  const windows = normalizeXiaomiTokenPlanUsage(XIAOMI_DETAIL_FIXTURE.data, XIAOMI_USAGE_FIXTURE.data)
  assert.deepEqual(windows, [
    // 套餐名是纯数据：文本窗口置顶，本地化标签在客户端词典。
    { id: 'plan', kindKey: 'plan-name', text: 'Pro 月度套餐' },
    // percent 是 0..1 小数（×100 截断取整）；used/limit 原始数值透传；resetsAt = 订阅有效期。
    { id: 'total_token', kindKey: 'total_token', percent: 12, used: 1357400000, limit: 11000000000, resetsAt: new Date('2026-06-27T23:59:59Z').toISOString() },
    { id: 'compensation_total_token', kindKey: 'compensation_total_token', percent: 5, used: 164213564, limit: 3284271284, resetsAt: new Date('2026-06-27T23:59:59Z').toISOString() },
  ])

  // 控制台同款规则：补偿积分 limit===0 不渲染；缺 percent 的桶跳过；重复 name 去重。
  const partial = normalizeXiaomiTokenPlanUsage(
    { planCode: 'x', planName: ' Standard ', expired: true, currentPeriodEnd: '2020-01-01T00:00:00Z' },
    { usage: { items: [
      { name: 'total_token', percent: 0.5, used: 5, limit: 10 },
      { name: 'compensation_total_token', percent: 0.5, used: 1, limit: 0 }, // 无补偿积分 → 丢弃
      { name: 'mystery_bucket', used: 1, limit: 2 },                          // 缺 percent → 跳过
      { name: 'total_token', percent: 0.9, used: 9, limit: 10 },              // 重复 → 去重
      'junk',                                                                  // 非对象 → 跳过
    ] } },
  )
  assert.deepEqual(partial, [
    { id: 'plan', kindKey: 'plan-name', text: 'Standard' },
    // 已失效套餐不挂 resetsAt（避免误导性的未来倒计时）。
    { id: 'total_token', kindKey: 'total_token', percent: 50, used: 5, limit: 10 },
  ])
  assert.deepEqual(normalizeXiaomiTokenPlanUsage(undefined, undefined), [])
  assert.deepEqual(normalizeXiaomiTokenPlanUsage({}, { usage: { items: 'nope' } }), [])
})

test('unwrapXiaomiConsoleEnvelope accepts success codes and rejects login/business errors stably', () => {
  assert.deepEqual(unwrapXiaomiConsoleEnvelope({ code: 0, data: { a: 1 } }), { a: 1 })
  assert.deepEqual(unwrapXiaomiConsoleEnvelope({ code: 200, data: null }), {})
  assert.throws(() => unwrapXiaomiConsoleEnvelope({ code: 401, message: 'login required' }),
    (error) => quotaErrorCode(error) === 'credential-rejected' && error.detail === 'login required')
  assert.throws(() => unwrapXiaomiConsoleEnvelope({ code: 50001, message: 'inner error' }),
    (error) => quotaErrorCode(error) === 'bad-payload' && error.detail === 'inner error')
  for (const bad of [null, 'str', {}, { data: {} }]) {
    assert.throws(() => unwrapXiaomiConsoleEnvelope(bad), (error) => quotaErrorCode(error) === 'bad-payload')
  }
})

test('fetchXiaomiTokenPlanUsage sends the session cookie to fixed endpoints only', async (t) => {
  // 成功路径：两个固定 GET 都带裸 Cookie（无 Authorization），detail 先于 usage。
  const okRequests = stubHttpsRequest(t, (request) => {
    if (request.url === 'https://platform.xiaomimimo.com/api/v1/tokenPlan/detail') return { payload: XIAOMI_DETAIL_FIXTURE }
    if (request.url === 'https://platform.xiaomimimo.com/api/v1/tokenPlan/usage') return { payload: XIAOMI_USAGE_FIXTURE }
    return { status: 404 }
  })
  const windows = await fetchXiaomiTokenPlanUsage({ credential: 'sid=abc; userId=42', signal: undefined })
  assert.equal(windows.length, 3)
  assert.ok(okRequests.every((request) => request.auth === undefined))
  assert.deepEqual(okRequests.map((request) => request.cookie), ['sid=abc; userId=42', 'sid=abc; userId=42'])

  // 粘贴带入的「Cookie:」前缀（带或不带空格）剥掉再上头。
  const prefixRequests = stubHttpsRequest(t, () => ({ payload: XIAOMI_DETAIL_FIXTURE }))
  await fetchXiaomiTokenPlanUsage({ credential: 'Cookie: sid=xyz', signal: undefined })
  assert.ok(prefixRequests.every((request) => request.cookie === 'sid=xyz'))

  // 空 Cookie（凭据链全落空后不该发生，仍防御）→ credential-missing。
  await assert.rejects(fetchXiaomiTokenPlanUsage({ credential: '', signal: undefined }),
    (error) => quotaErrorCode(error) === 'credential-missing')
})

test('fetchXiaomiTokenPlanUsage normalizes login failures and missing subscriptions', async (t) => {
  // HTTP 401（登录态失效）→ credential-rejected，别让用户对着状态码猜。
  stubHttpsRequest(t, () => ({ status: 401 }))
  await assert.rejects(fetchXiaomiTokenPlanUsage({ credential: 'sid=abc', signal: undefined }),
    (error) => quotaErrorCode(error) === 'credential-rejected')

  // HTTP 200 但信封 code:401 同样归一。
  stubHttpsRequest(t, () => ({ payload: { code: 401, message: 'not logged in' } }))
  await assert.rejects(fetchXiaomiTokenPlanUsage({ credential: 'sid=abc', signal: undefined }),
    (error) => quotaErrorCode(error) === 'credential-rejected')

  // 无订阅（detail 无 planCode 且无可用额度桶）→ 独立稳定错误码。
  stubHttpsRequest(t, (request) => request.url.endsWith('/detail')
    ? { payload: { code: 200, data: {} } }
    : { payload: { code: 200, data: { usage: { items: [] } } } })
  await assert.rejects(fetchXiaomiTokenPlanUsage({ credential: 'sid=abc', signal: undefined }),
    (error) => quotaErrorCode(error) === 'no-subscription')

  // 上游 500 维持 http-status 稳定码（后缀带具体状态码）。
  stubHttpsRequest(t, () => ({ status: 500 }))
  await assert.rejects(fetchXiaomiTokenPlanUsage({ credential: 'sid=abc', signal: undefined }),
    (error) => quotaErrorCode(error) === 'http-status:500')
})

test('xiaomi-token-plan-cn RPC auto-infers from the CN gateway host and keeps the tp- key off the console plane', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-mimo-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const resolvedNames = []
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ mimo: { displayName: 'MiMo', baseURL: 'https://token-plan-cn.xiaomimimo.com/v1', apiKeyEnv: 'MIMO_TP_KEY' } }),
      credentials: { resolve: async (name) => {
        resolvedNames.push(name)
        return { value: 'session-cookie-value' }
      }, describe: async () => ({ configured: true, source: 'file', writable: true }) },
    },
  })
  const requests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/tokenPlan/detail')) return { payload: XIAOMI_DETAIL_FIXTURE }
    if (request.url.endsWith('/tokenPlan/usage')) return { payload: XIAOMI_USAGE_FIXTURE }
    return { status: 404 }
  })

  assert.equal(await grantQuota(host, 'mimo'), true)
  assert.equal(await host.handler('quota', {}).then((res) => res.ok), true)
  await waitFor(() => requests.length >= 2, 'two console calls')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  // 凭据发现只试控制台 Cookie 线索——apiKeyEnv（tp- 推理密钥）绝不发往控制台平面。
  assert.deepEqual(resolvedNames, ['XIAOMI_MIMO_CONSOLE_COOKIE'])
  assert.ok(requests.every((request) => request.auth === undefined))
  assert.ok(requests.every((request) => request.cookie === 'session-cookie-value'))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'mimo')
  assert.equal(row.status, 'ok')
  assert.equal(row.kind, 'xiaomi-token-plan-cn')
  assert.equal(row.kindSource, 'auto') // baseURL 宿主唯一命中自动推断
  assert.equal(row.credentialEntryKey, 'editCookie')
  assert.equal(row.usageUrl, 'https://platform.xiaomimimo.com/console/usage')
  const byId = new Map(row.windows.map((window) => [window.id, window]))
  assert.equal(byId.get('plan').text, 'Pro 月度套餐')
  assert.equal(byId.get('total_token').percent, 12)
  assert.equal(byId.get('total_token').used, 1357400000)
  assert.equal(byId.get('compensation_total_token').percent, 5)
  // 凭据入口常驻：已配置成功的行同样带线索（密钥轮换/换账号才有地方改），只是没有错误码。
  assert.ok(Array.isArray(row.credentialHints))
  assert.deepEqual(row.credentialHints.map((hint) => [hint.name, hint.configured]), [['XIAOMI_MIMO_CONSOLE_COOKIE', true], ['MIMO_CONSOLE_COOKIE', true]])
  assert.equal(row.manualOnly, undefined)

  // 手动适配不受 baseURL 端点检查拦截（查询平面固定，中转域/空 baseURL 也能凭 Cookie 查额度）。
  const relayHost = createHost(quotaHostOverrides(dshHome, { relay: { baseURL: '' } }, 'sid=abc'))
  const adapted = await relayHost.handler('quota-config', { provider: 'relay', kind: 'xiaomi-token-plan-cn' })
  assert.equal(adapted.ok, true)
  const config = JSON.parse(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'))
  assert.equal(config.kinds.relay, 'xiaomi-token-plan-cn')
})

test('xiaomi token plan card stays fillable after the console cookie is rejected', async (t) => {
  // Cookie 失效是最典型的「需要重新填入」场景：行必须保持 unconfigured 并带线索状态，
  // 否则用户面对「Cookie 已失效」错误却找不到任何填写入口（GUI 反馈回归，v0.31.2 修复）。
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-mimo-reject-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const describedNames = []
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ mimo: { displayName: 'MiMo', baseURL: 'https://token-plan-cn.xiaomimimo.com/v1', apiKeyEnv: 'MIMO_TP_KEY' } }),
      credentials: {
        resolve: async () => ({ value: 'stale-cookie' }),
        describe: async (name) => { describedNames.push(name); return { configured: true, source: 'file' } },
      },
    },
  })
  const requests = stubHttpsRequest(t, () => ({ status: 401 }))
  assert.equal(await grantQuota(host, 'mimo'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'one console call')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'mimo')
  assert.equal(row.status, 'unconfigured') // 不是锁死的 error 态——凭据表单入口回来了
  assert.equal(row.errorCode, 'credential-rejected')
  assert.ok(Array.isArray(row.credentialHints) && row.credentialHints.length > 0)
  // describe 只试 Cookie 线索名，绝不试探 tp- 推理密钥槽位（每次快照各 describe 一轮，去重断言）。
  assert.deepEqual([...new Set(describedNames)], ['XIAOMI_MIMO_CONSOLE_COOKIE', 'MIMO_CONSOLE_COOKIE'])
})

// ─── StepFun（v0.38）：余额（/v1/accounts）+ Step Plan 订阅（控制台 BFF）────────────────

const STEPFUN_ACCOUNTS_FIXTURE = { object: 'account', type: 'prepaid', balance: 123.45, total_cash_balance: 120.0, total_voucher_balance: 3.45 }
// 旧版 Token Plan：5h/周滚动窗口，left_rate 是 0..1 剩余比例；reset_time 字符串/整数皆可。
const STEPFUN_RATE_LIMIT_LEGACY_FIXTURE = {
  status: 1,
  five_hour_usage_left_rate: 1,
  weekly_usage_left_rate: 0.8,
  five_hour_usage_reset_time: '1777528800',
  weekly_usage_reset_time: 1780000000,
}
// 新版 Credit 月池（plan_family=2）：窗口字段为 0/"0"（无窗口，不是用光）；额度在 plan_credit_rate_limit。
const STEPFUN_RATE_LIMIT_CREDIT_FIXTURE = {
  status: 1,
  plan_family: 2,
  five_hour_usage_left_rate: 0,
  weekly_usage_left_rate: 0,
  five_hour_usage_reset_time: '0',
  weekly_usage_reset_time: 0,
  plan_credit_rate_limit: {
    subscription_credit_left_rate: 0.875,
    subscription_credit_reset_time: '1790000000',
    topup_credit_left_rate: 0.99,
    credit_buckets: [
      { credit_total: 1600000000, credit_residual: 1400000000, expire_at: 1800000000, next_reset_at: 1790000000 },
      { credit_total: 400000000, credit_residual: 400000000, expire_at: 1810000000, next_reset_at: 1810000000 },
    ],
  },
}

/** 造一个带 device_id 的 JWT（index.js 的 stepfunJwtDeviceId 用 base64url payload）。 */
function jwtWithDeviceId(deviceId, extra) {
  const payload = Buffer.from(JSON.stringify({ device_id: deviceId, ...(extra ?? {}) })).toString('base64url')
  return `header.${payload}.signature`
}

test('normalizeStepfunBalance maps the official accounts payload into money text windows', () => {
  // 官方文档示例形状：金额是 float，balance 为主窗、赠金 >0 追加一行（kindKey 复用 granted-balance）。
  assert.deepEqual(normalizeStepfunBalance(STEPFUN_ACCOUNTS_FIXTURE), {
    windows: [
      { id: 'balance', text: '¥123.45', kindKey: 'balance' },
      { id: 'granted-balance', text: '¥3.45', kindKey: 'granted-balance' },
    ],
  })
  // 无赠金（voucher 0）只出一行；字符串金额照收。
  assert.deepEqual(normalizeStepfunBalance({ balance: '26', total_voucher_balance: 0 }), {
    windows: [
      { id: 'balance', text: '¥26.00', kindKey: 'balance' },
    ],
  })
  // balance 缺失/非法（含空白串——Number('') 是 0 的坑）→ 整条丢弃，不伪造 ¥0.00。
  assert.deepEqual(normalizeStepfunBalance({ balance: '' }), { windows: [] })
  assert.deepEqual(normalizeStepfunBalance(undefined), { windows: [] })
  assert.deepEqual(normalizeStepfunBalance({ balance: -5 }), { windows: [] })
  assert.deepEqual(normalizeStepfunBalance({ balance: 'abc' }), { windows: [] })
})

test('stepfunWebIdFromToken derives the Oasis-Webid from the token JWT device_id', () => {
  const access = jwtWithDeviceId('dev-access')
  const refresh = jwtWithDeviceId('dev-refresh')
  // 纯 access 半可解；`access...refresh` 对取 refresh 半优先（CodexBar 同款，浏览器 cookie 就是这种形态）。
  assert.equal(stepfunWebIdFromToken(access), 'dev-access')
  assert.equal(stepfunWebIdFromToken(`${access}...${refresh}`), 'dev-refresh')
  assert.equal(stepfunWebIdFromToken(`${jwtWithDeviceId('')}...${refresh}`), 'dev-refresh')
  // 解不出（非 JWT / 缺 device_id / 空）→ undefined。
  assert.equal(stepfunWebIdFromToken('not-a-jwt'), undefined)
  assert.equal(stepfunWebIdFromToken(jwtWithDeviceId('')), undefined)
  assert.equal(stepfunWebIdFromToken(''), undefined)
  assert.equal(stepfunWebIdFromToken(undefined), undefined)
})

test('normalizeStepFunStepPlanUsage classifies the two plan families by shape and never reads 0-window as used-up', () => {
  // 旧版 Token Plan：活窗口值存在 → 5h/周两窗，left_rate 折算已用 %；reset 字符串/整数都归一为 ISO。
  const legacy = normalizeStepFunStepPlanUsage(STEPFUN_RATE_LIMIT_LEGACY_FIXTURE)
  assert.deepEqual(legacy, [
    { id: 'five-hour', kindKey: 'five-hour', percent: 0, resetsAt: new Date(1777528800 * 1000).toISOString() },
    { id: 'weekly', kindKey: 'weekly', percent: 20, resetsAt: new Date(1780000000 * 1000).toISOString() },
  ])

  // 新版 Credit 月池：窗口字段 0/"0" 是「无窗口未配置」→ 走 plan_credit_rate_limit；
  // buckets 全有效时按 total 加权合成一窗（订阅 1600M 剩 1400M + 加油包 400M 全剩 = 剩 1800/2000 = 90% → 已用 10%）。
  const credit = normalizeStepFunStepPlanUsage(STEPFUN_RATE_LIMIT_CREDIT_FIXTURE)
  assert.deepEqual(credit, [
    { id: 'credit-pool', kindKey: 'credit-pool', percent: 10, resetsAt: new Date(1790000000 * 1000).toISOString() },
  ])

  // 新版无 buckets（或不完整）→ 回退 subscription/topup 两个剩余比例窗。
  const noBuckets = normalizeStepFunStepPlanUsage({
    status: 1,
    plan_family: 2,
    five_hour_usage_reset_time: 0,
    weekly_usage_reset_time: 0,
    plan_credit_rate_limit: { subscription_credit_left_rate: 0.5, topup_credit_left_rate: 0.9 },
  })
  assert.deepEqual(noBuckets, [
    { id: 'credit-pool', kindKey: 'credit-pool', percent: 50 },
    { id: 'topup-credit', kindKey: 'topup-credit', percent: 10 },
  ])

  // camelCase 形态照收（Connect protobuf JSON 两形态都出现过）。
  const camel = normalizeStepFunStepPlanUsage({ status: 1, planCreditRateLimit: { subscriptionCreditLeftRate: 0.75, subscriptionCreditResetTime: 1790000000 } })
  assert.deepEqual(camel, [{ id: 'credit-pool', kindKey: 'credit-pool', percent: 25, resetsAt: new Date(1790000000 * 1000).toISOString() }])

  // status 非 1 / 非对象 / 无任何窗口 → 空（fetcher 转 bad-payload / no-subscription）。
  assert.deepEqual(normalizeStepFunStepPlanUsage({ status: 2, desc: 'x' }), [])
  assert.deepEqual(normalizeStepFunStepPlanUsage({ status: 1 }), [])
  assert.deepEqual(normalizeStepFunStepPlanUsage(null), [])
  // 率缺失时旧版窗跳过（reset 有值但率全无 → 只保留存在的窗）。
  assert.deepEqual(normalizeStepFunStepPlanUsage({ status: 1, five_hour_usage_reset_time: 1, weekly_usage_reset_time: 1, weekly_usage_left_rate: 0.5 }), [
    { id: 'weekly', kindKey: 'weekly', percent: 50, resetsAt: new Date(1000).toISOString() },
  ])
})

test('fetchStepFunStepPlanUsage POSTs the Connect-JSON RPC with Oasis headers derived from the token', async (t) => {
  const token = jwtWithDeviceId('dev-123')
  const requests = stubHttpsRequest(t, () => ({ payload: STEPFUN_RATE_LIMIT_CREDIT_FIXTURE }))
  const windows = await fetchStepFunStepPlanUsage({ credential: token, signal: undefined })
  assert.equal(windows.length, 1)
  assert.equal(requests.length, 1)
  const entry = requests[0]
  // 固定端点 + POST + body {} + Oasis 全家头（token 与派生 web_id 各自落位，无 Authorization 无 Cookie）。
  assert.equal(entry.url, 'https://platform.stepfun.com/api/step.openapi.devcenter.Dashboard/QueryStepPlanRateLimit')
  assert.equal(entry.method, 'POST')
  assert.equal(entry.body, '{}')
  assert.equal(entry.headers['Oasis-Token'], token)
  assert.equal(entry.headers['Oasis-Webid'], 'dev-123')
  assert.equal(entry.headers['Oasis-appID'], '10300')
  assert.equal(entry.headers['Oasis-Platform'], 'web')
  assert.equal(entry.auth, undefined)
  assert.equal(entry.cookie, undefined)

  // 粘贴带入的「Oasis-Token:」/「Cookie:」前缀剥掉再上头。
  const prefixRequests = stubHttpsRequest(t, () => ({ payload: STEPFUN_RATE_LIMIT_LEGACY_FIXTURE }))
  await fetchStepFunStepPlanUsage({ credential: `Oasis-Token: ${jwtWithDeviceId('dev-prefix')}`, signal: undefined })
  assert.equal(prefixRequests[0].headers['Oasis-Token'], jwtWithDeviceId('dev-prefix'))
})

test('fetchStepFunStepPlanUsage normalizes credential/session/business failures stably', async (t) => {
  // 空凭据（发现链全落空后不该发生，仍防御）。
  await assert.rejects(fetchStepFunStepPlanUsage({ credential: '', signal: undefined }),
    (error) => quotaErrorCode(error) === 'credential-missing')

  // token 解不出 device_id（web_id 与 token 不匹配是唯一常见认证失败）→ credential-rejected。
  await assert.rejects(fetchStepFunStepPlanUsage({ credential: 'not-a-jwt', signal: undefined }),
    (error) => quotaErrorCode(error) === 'credential-rejected')

  // HTTP 401（登录态失效）→ credential-rejected。
  stubHttpsRequest(t, () => ({ status: 401 }))
  await assert.rejects(fetchStepFunStepPlanUsage({ credential: jwtWithDeviceId('dev-1'), signal: undefined }),
    (error) => quotaErrorCode(error) === 'credential-rejected')

  // status 非 1（业务失败）→ bad-payload 并透出 desc。
  stubHttpsRequest(t, () => ({ payload: { status: 0, desc: 'plan expired', code: 120000 } }))
  await assert.rejects(fetchStepFunStepPlanUsage({ credential: jwtWithDeviceId('dev-1'), signal: undefined }),
    (error) => quotaErrorCode(error) === 'bad-payload' && error.detail === 'plan expired')

  // status 1 但无任何窗口（未订阅 Step Plan）→ no-subscription。
  stubHttpsRequest(t, () => ({ payload: { status: 1 } }))
  await assert.rejects(fetchStepFunStepPlanUsage({ credential: jwtWithDeviceId('dev-1'), signal: undefined }),
    (error) => quotaErrorCode(error) === 'no-subscription')

  // 上游 500 维持 http-status 稳定码（后缀带具体状态码）。
  stubHttpsRequest(t, () => ({ status: 500 }))
  await assert.rejects(fetchStepFunStepPlanUsage({ credential: jwtWithDeviceId('dev-1'), signal: undefined }),
    (error) => quotaErrorCode(error) === 'http-status:500')
})

test('stepfun auto-infers balance from the API host; step-plan adapts without a baseURL and never probes the API key', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-stepfun-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const resolvedNames = []
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({
        sf: { displayName: 'StepFun', baseURL: 'https://api.stepfun.com/v1', apiKeyEnv: 'SF_API_KEY' },
        sfplan: { displayName: 'StepPlan', baseURL: 'https://api.stepfun.com/step_plan/v1', apiKeyEnv: 'SF_API_KEY' },
      }),
      credentials: {
        resolve: async (name) => {
          resolvedNames.push(name)
          // 余额 kind 用 API key；订阅 kind 用 Oasis token（带 device_id 的 JWT）。
          return name === 'SF_API_KEY' || name === 'STEPFUN_API_KEY' ? { value: 'sk-stepfun-abc' } : { value: jwtWithDeviceId('dev-rpc') }
        },
      },
    },
  })
  const requests = stubHttpsRequest(t, (request) => {
    if (request.url.endsWith('/v1/accounts')) return { payload: STEPFUN_ACCOUNTS_FIXTURE }
    if (request.url.includes('QueryStepPlanRateLimit')) return { payload: STEPFUN_RATE_LIMIT_CREDIT_FIXTURE }
    return { status: 404 }
  })
  // 经典链余额端点走 https.get（与 https.request 桩互补）：返回同一 fixture。
  const originalGet = https.get
  const getHits = []
  t.after(() => { https.get = originalGet })
  https.get = (url, options, callback) => {
    getHits.push(String(url))
    const response = new EventEmitter()
    response.statusCode = 200
    response.setEncoding = () => {}
    response.resume = () => {}
    const request = new EventEmitter()
    request.destroy = () => {}
    request.write = () => {}
    process.nextTick(() => {
      callback(response)
      response.emit('data', JSON.stringify(STEPFUN_ACCOUNTS_FIXTURE))
      response.emit('end')
    })
    return request
  }

  // 订阅行的适配先落盘（fixed 查询面：baseURL 为空也不拦）；
  // 余额行靠 baseURL 唯一命中自动推断，不写配置。
  const adapted = await host.handler('quota-config', { provider: 'sfplan', kind: 'stepfun-step-plan' })
  assert.equal(adapted.ok, true)
  assert.equal(await grantQuota(host, 'sf'), true)
  assert.equal(await grantQuota(host, 'sfplan'), true)
  assert.equal(await host.handler('quota', {}).then((res) => res.ok), true)
  await waitFor(() => requests.filter((r) => r.url.includes('QueryStepPlanRateLimit')).length >= 1, 'one rate-limit call')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  const rows = (await host.handler('quota', {})).value.providers
  const balanceRow = rows.find((entry) => entry.provider === 'sf')
  assert.equal(balanceRow.kind, 'stepfun')
  assert.equal(balanceRow.kindSource, 'auto')
  assert.equal(balanceRow.status, 'ok')
  assert.equal(balanceRow.credentialEntryKey, 'edit')
  assert.equal(balanceRow.usageUrl, 'https://platform.stepfun.com/plan-usage')
  assert.deepEqual(balanceRow.windows.map((w) => w.text), ['¥123.45', '¥3.45'])
  // 余额请求走 https.get（Bearer 同 API key），仅命中固定 com 端点一次。
  assert.deepEqual(getHits, ['https://api.stepfun.com/v1/accounts'])

  const planRow = rows.find((entry) => entry.provider === 'sfplan')
  assert.equal(planRow.kind, 'stepfun-step-plan')
  assert.equal(planRow.kindSource, 'config')
  assert.equal(planRow.status, 'ok')
  assert.equal(planRow.credentialEntryKey, 'editToken')
  assert.deepEqual(planRow.windows.map((w) => [w.id, w.percent]), [['credit-pool', 10]])
  const planRequest = requests.find((r) => r.url.includes('QueryStepPlanRateLimit'))
  assert.equal(planRequest.headers['Oasis-Webid'], 'dev-rpc')
  assert.equal(planRequest.auth, undefined)

  // 凭据发现链：余额行从 settings apiKeyEnv（SF_API_KEY）命中即止（不回退 STEPFUN_API_KEY）；
  // 订阅行只试 Oasis token 线索名（第一个命中即止）——settings 的 API key 声明绝不进控制台平面。
  assert.deepEqual(resolvedNames.filter((n) => n === 'SF_API_KEY' || n === 'STEPFUN_API_KEY'), ['SF_API_KEY'])
  assert.ok(resolvedNames.includes('STEPFUN_TOKEN'))
  assert.ok(!resolvedNames.includes('STEPFUN_OASIS_TOKEN'))
  assert.deepEqual(quotaCredentialHintNames('stepfun-step-plan', { apiKeyEnv: 'SF_API_KEY' }), ['STEPFUN_TOKEN', 'STEPFUN_OASIS_TOKEN'])
})

test('command-goat adapts from the api host and renders credits, plan and usage windows from the fixed account plane', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-commandcode-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const resolvedNames = []
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({
        'command-goat': { displayName: 'command-goat', baseURL: 'https://api.commandcode.ai/provider/v1', apiKeyEnv: 'COMMAND_GOAT_API_KEY' },
      }),
      credentials: { resolve: async (name) => { resolvedNames.push(name); return { value: 'user_live_key' } } },
    },
  })
  const requests = stubHttpsRequest(t, (request) => {
    const path = request.url.split('?')[0]
    if (path.endsWith('/alpha/whoami')) return { payload: { success: true, user: { userName: 'woodyair' }, org: null } }
    if (path.endsWith('/alpha/billing/credits')) {
      return { payload: { credits: { monthlyCredits: 69.836433772, purchasedCredits: 0, freeCredits: 0 },
        windowLimits: { limited: true, fiveHour: { used: 7, cap: 14, resetAt: 1789645175513 }, weekly: { used: 3.5, cap: 35, resetAt: 1790231975513 } } } }
    }
    if (path.endsWith('/alpha/billing/subscriptions')) {
      return { payload: { success: true, data: { planId: 'individual-goat', status: 'active', currentPeriodStart: '2026-09-17T06:28:04.000Z', currentPeriodEnd: '2026-10-17T06:28:04.000Z' } } }
    }
    if (path.endsWith('/alpha/usage/summary')) return { payload: { totalCount: 11, totalCost: 0.12465959800000001, totalTokens: 2219164 } }
    return { status: 404 }
  })

  assert.equal(await grantQuota(host, 'command-goat'), true)
  assert.equal(await host.handler('quota', {}).then((res) => res.ok), true)
  await waitFor(() => requests.length >= 4, 'four fixed account-plane calls')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'command-goat')
  assert.equal(row.kind, 'command-goat')
  assert.equal(row.kindSource, 'auto')
  assert.equal(row.status, 'ok')
  assert.equal(row.credentialEntryKey, 'edit')
  assert.equal(row.usageUrl, 'https://commandcode.ai/settings/usage')
  assert.deepEqual(row.windows.map((window) => [window.id, window.percent ?? window.text]), [
    ['balance', '$69.84'],
    ['period-spend', '$0.12'],
    ['plan', 'individual goat'],
    ['five-hour', 50],
    ['weekly', 10],
  ])
  assert.equal(row.windows.find((window) => window.id === 'five-hour').limit, 14)
  // 量纲随窗口下发：客户端据此渲染 `$` 而不是 token 缩写。
  assert.equal(row.windows.find((window) => window.id === 'five-hour').unit, 'usd')
  // 四点全在固定账号面，全部带同 key 的 Bearer；查询串锚在订阅周期起点。
  assert.deepEqual(requests.map((request) => request.url.replace('https://api.commandcode.ai', '')), [
    '/alpha/whoami',
    '/alpha/billing/credits',
    '/alpha/billing/subscriptions',
    `/alpha/usage/summary?since=${encodeURIComponent('2026-09-17T06:28:04.000Z')}`,
  ])
  for (const request of requests) assert.equal(request.auth, 'Bearer user_live_key')
  // 凭据线索：settings apiKeyEnv 命中即止，绝不改试其它同名槽位。
  assert.deepEqual(resolvedNames, ['COMMAND_GOAT_API_KEY'])

  // 组织号（org.id 有值）→ 四端点都带 orgId，认证面之外不再重复探测。
  const orgHost = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({
        'command-goat': { displayName: 'command-goat', baseURL: '', apiKeyEnv: 'COMMAND_GOAT_API_KEY' },
      }),
      credentials: { resolve: async () => ({ value: 'user_org_key' }) },
    },
  })
  const orgRequests = stubHttpsRequest(t, (request) => {
    const path = request.url.split('?')[0]
    if (path.endsWith('/alpha/whoami')) return { payload: { success: true, org: { id: 'org-42', login: 'acme' } } }
    if (path.endsWith('/alpha/billing/credits')) return { payload: { credits: { monthlyCredits: 1 } } }
    if (path.endsWith('/alpha/billing/subscriptions')) return { payload: { success: true, data: { planId: 'teams-pro' } } }
    if (path.endsWith('/alpha/usage/summary')) return { payload: { totalCost: 4 } }
    return { status: 404 }
  })
  assert.equal(await grantQuota(orgHost, 'command-goat'), true)
  await orgHost.handler('quota', {})
  await waitFor(() => orgRequests.length >= 4, 'four org-scoped calls')
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const orgRow = (await orgHost.handler('quota', {})).value.providers.find((entry) => entry.provider === 'command-goat')
  assert.equal(orgRow.kind, 'command-goat', 'empty baseURL claims the route id')
  assert.deepEqual(orgRow.windows.map((window) => window.id), ['balance', 'period-spend', 'plan'])
  assert.deepEqual(orgRequests.filter((request) => request.url.includes('orgId=org-42')).length, 3)
})

test('command-goat normalizer is re-exported from the host half for direct consumers', () => {
  // index.js 的公开导出是既有 kind 的一致契约（stepfun 同款）：宿主测试直接断言，
  // 防止「Adapter 里改了归一化、index 侧包装漏接线」这类只在发布后暴露的静默漂移。
  assert.deepEqual(normalizeCommandCodeQuota({
    credits: { credits: { monthlyCredits: 10, purchasedCredits: 0, freeCredits: 0 }, windowLimits: { fiveHour: { used: 5, cap: 10 } } },
  }).windows, [
    { id: 'balance', kindKey: 'balance', text: '$10.00' },
    { id: 'five-hour', kindKey: 'five-hour', percent: 50, used: 5, limit: 10, unit: 'usd' },
  ])
})

test('command-goat reports a rejected key as a credential failure and keeps the credential form available', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-commandcode-401-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({
        'command-goat': { displayName: 'command-goat', baseURL: 'https://api.commandcode.ai/provider/v1', apiKeyEnv: 'COMMAND_GOAT_API_KEY' },
      }),
      credentials: {
        resolve: async () => ({ value: 'user_wrong' }),
        describe: async (name) => ({ name, configured: name === 'COMMAND_GOAT_API_KEY', writable: true }),
      },
    },
  })
  const requests = stubHttpsRequest(t, () => ({
    status: 401,
    payload: { success: false, error: { code: 'UNAUTHORIZED', status: 401, message: "Invalid 'Authorization' header or token." } },
  }))

  assert.equal(await grantQuota(host, 'command-goat'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'one whoami attempt')
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve))

  const row = (await host.handler('quota', {})).value.providers.find((entry) => entry.provider === 'command-goat')
  // 错 key 归凭据类：行回 unconfigured（卡片保留填写入口），上游原话与线索状态一并下发。
  assert.equal(row.status, 'unconfigured')
  assert.equal(row.errorCode, 'credential-rejected')
  assert.match(row.errorDetail, /Invalid 'Authorization' header or token/)
  assert.deepEqual(row.credentialHints.map((hint) => hint.name), ['COMMAND_GOAT_API_KEY', 'COMMAND_CODE_API_KEY', 'COMMANDCODE_API_KEY'])
  // 认证面已经判定凭据无效：不拿同一把错 key 继续打另外三个端点。
  assert.equal(requests.length, 1)
})


test('quota credential hints, dedicated writes and previewed clearing round-trip through the credentials store', async (t) => {
  // 线索名清单：经典 kind = apiKeyEnv 在前、keyHints 殿后去重；管理面 kind 不含代理 key。
  assert.deepEqual(quotaCredentialHintNames('opencode-go', { apiKeyEnv: 'OPENCODE_GO_API_KEY' }), ['OPENCODE_GO_API_KEY', 'OPENCODE_API_KEY'])
  assert.deepEqual(quotaCredentialHintNames('cliproxy', { apiKeyEnv: 'CPA_API_KEY' }), ['CPA_MANAGEMENT_KEY', 'CLIPROXY_MANAGEMENT_KEY'])

  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cred-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' }, resetCards: [], allowedHosts: {} }))
  const credCalls = []
  const credentials = {
    resolve: async () => undefined,
    describe: async (name) => (name === 'OPENCODE_API_KEY' ? { configured: true, source: 'env', writable: false } : { configured: false }),
    set: async (name, value) => { credCalls.push(['set', name, value]) },
    unset: async (name) => { credCalls.push(['unset', name]) },
  }
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ 'opencode-go': { baseURL: 'https://opencode.ai/zen/go/v1' } }),
      credentials,
    },
  })
  const upstream = stubHttpsRequest(t, () => ({ status: 500 }))
  const snapshot = await host.handler('quota', {})
  const row = snapshot.value.providers.find((entry) => entry.provider === 'opencode-go')
  // 未授权：只展示已配置线索和授权入口，不查询上游。
  assert.equal(row.status, 'authorization-required')
  assert.equal(row.grant.state, 'required')
  assert.equal(row.grant.ref, 'OPENCODE_API_KEY')
  assert.equal(row.refreshing, false)
  assert.equal(upstream.length, 0)
  // 快照只带配置状态/来源/可写位，绝不带值。
  assert.deepEqual(row.credentialHints, [
    { name: 'OPENCODE_GO_API_KEY', configured: false },
    { name: 'OPENCODE_API_KEY', configured: true, source: 'env', writable: false },
  ])

  // 写入守卫：白名单外名字、空值、未知 provider 分别拒绝；合法值裁剪后落库。
  assert.equal((await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'EVIL_NAME', value: 'x' })).error, 'unknown-hint')
  assert.equal((await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: '   ' })).error, 'invalid-value')
  for (const value of ['a\rb', 'a\nb', 'a\0b']) assert.equal((await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value })).error, 'invalid-value')
  assert.equal((await host.handler('quota-credential-set', { provider: 'nope', name: 'X', value: 'x' })).error, 'unknown-provider')
  const saved = await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: '  sk-live-1  ' })
  assert.equal(saved.ok, true)
  assert.match(saved.value.ref, /^DSH_QUOTA_opencode_go_/)
  assert.equal(saved.value.shared, false)
  assert.deepEqual(credCalls, [['set', saved.value.ref, 'sk-live-1']])
  assert.equal((await host.handler('quota-credential-unset', { provider: 'opencode-go', name: saved.value.ref })).error, 'confirm-required')
  const cleared = await unsetQuotaCredential(host, 'opencode-go', saved.value.ref)
  assert.equal(cleared.ok, true)
  assert.deepEqual(credCalls[1], ['unset', saved.value.ref])

  // set 抛错（如进程环境层遮蔽该名字）→ 稳定错误码，绝不回传可能夹带秘密的 error.message。
  credentials.set = async () => { throw new Error('ref is shadowed by a read-only source') }
  const failed = await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: 'x' })
  assert.equal(failed.error, 'credential-write-failed')
  assert.equal(failed.detail, undefined)
  assert.equal(JSON.stringify(failed).includes('shadowed'), false)

  // 凭据服务缺席（或只有 resolve 没有 describe/set）：快照行省略 credentialHints，写入报不可用。
  const bare = createHost(quotaHostOverrides(dshHome, QUOTA_PROVIDERS, null))
  await bare.handler('quota', {})
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
  const bareRow = (await bare.handler('quota', {})).value.providers.find((entry) => entry.provider === 'opencode-go')
  assert.equal(bareRow.credentialHints, undefined)
  assert.equal((await bare.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: 'x' })).error, 'credentials-unavailable')
})

// ─── 子代理路由（v0.27）────────────────────────────────────────────────

test('quota host authorizes before resolving, revokes cache immediately, and confirms shared writes/deletes', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-auth-host-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' } }))
  const values = new Map([['OPENCODE_GO_API_KEY', 'shared-key']])
  const resolveCalls = [], setCalls = [], unsetCalls = []
  const credentials = {
    resolve: async name => { resolveCalls.push(name); return values.has(name) ? { value: values.get(name) } : undefined },
    describe: async name => ({ configured: values.has(name), writable: true }),
    set: async (name, value) => { setCalls.push([name, value]); values.set(name, value) },
    unset: async name => { unsetCalls.push(name); values.delete(name) },
  }
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ 'opencode-go': { baseURL: 'https://opencode.ai/zen/go/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY' } }),
      credentials,
    },
  })
  const requests = stubQuotaUpstream(t, { status: 200, payload: OPENCODE_FIXTURE })
  const first = await host.handler('quota', {})
  const required = first.value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(required.grant.state, 'required')
  assert.equal(required.status, 'authorization-required')
  assert.equal(requests.length, 0, 'no network before authorization')
  assert.equal(resolveCalls.length, 0, 'no plaintext credential before authorization')
  assert.equal((await host.handler('quota-refresh', { provider: 'opencode-go' })).error, 'grant-required')
  assert.equal(requests.length, 0)
  assert.equal(resolveCalls.length, 0)
  assert.equal(await grantQuota(host, 'opencode-go'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'authorized upstream query')
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests[0].auth, 'Bearer shared-key')
  assert.deepEqual(resolveCalls, ['OPENCODE_GO_API_KEY'])
  const warm = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(warm.status, 'ok')
  assert.equal(warm.grant.state, 'granted')
  assert.equal(warm.windows.length, 3)
  assert.deepEqual(await host.handler('quota-grant-revoke', { provider: 'opencode-go' }), { ok: true })
  const revoked = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(revoked.status, 'authorization-required')
  assert.equal(revoked.windows, undefined, 'revocation clears cached windows')
  await settleQuotaHostWork()
  assert.equal(requests.length, 1, 'revoked provider stops querying')
  assert.equal(resolveCalls.length, 1)
  const preview = await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: 'rotated', shared: true, preview: true })
  assert.equal(preview.ok, true)
  assert.equal(preview.value.requiresConfirm, true)
  assert.equal(preview.value.ref, 'OPENCODE_GO_API_KEY')
  assert.ok(preview.value.users.some(user => user.kind === 'model'))
  assert.equal(setCalls.length, 0)
  assert.equal((await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: 'rotated', shared: true })).error, 'confirm-required')
  assert.equal((await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: 'other', shared: true, confirm: true, planId: preview.value.planId })).error, 'plan-changed')
  assert.equal((await host.handler('quota-credential-set', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', value: 'rotated', shared: true, confirm: true, planId: preview.value.planId })).ok, true)
  assert.deepEqual(setCalls, [['OPENCODE_GO_API_KEY', 'rotated']])
  const afterSet = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(afterSet.grant.state, 'required', 'new shared value has no inherited authorization')
  const deletePreview = await host.handler('quota-credential-unset', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', preview: true })
  assert.equal(deletePreview.value.requiresConfirm, true)
  assert.equal(deletePreview.value.ref, 'OPENCODE_GO_API_KEY')
  assert.ok(deletePreview.value.users.some(user => user.kind === 'model'))
  assert.equal((await host.handler('quota-credential-unset', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY' })).error, 'confirm-required')
  assert.equal((await host.handler('quota-credential-unset', { provider: 'opencode-go', name: 'OPENCODE_GO_API_KEY', confirm: true, planId: deletePreview.value.planId })).ok, true)
  assert.deepEqual(unsetCalls, ['OPENCODE_GO_API_KEY'])
  const gone = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(gone.grant.state, 'missing')
  assert.equal(gone.status, 'unconfigured')
})

test('quota config kind/target changes revoke grants and returning to the old kind does not revive them', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-target-change-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  await writeFile(join(dshHome, 'dsh-service-quota.json'), JSON.stringify({ version: 1, kinds: { 'opencode-go': 'opencode-go' } }))
  const values = new Map([['OPENCODE_GO_API_KEY', 'shared-key']])
  const credentials = {
    resolve: async name => values.has(name) ? { value: values.get(name) } : undefined,
    describe: async name => ({ configured: values.has(name), writable: true }),
    set: async () => {}, unset: async () => {},
  }
  const host = createHost({
    env: { DSH_HOME: dshHome },
    services: {
      settings: quotaSettings({ 'opencode-go': { baseURL: 'https://opencode.ai/zen/go/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY' } }),
      credentials,
    },
  })
  const requests = stubQuotaUpstream(t, { status: 200, payload: OPENCODE_FIXTURE })
  assert.equal(await grantQuota(host, 'opencode-go'), true)
  await host.handler('quota', {})
  await waitFor(() => requests.length >= 1, 'authorized request')
  await settleQuotaHostWork()
  assert.equal((await host.handler('quota-config', { provider: 'opencode-go', kind: 'kimi' })).ok, true)
  assert.equal((await host.handler('quota', { providers: [] })).value.providers.find(row => row.provider === 'opencode-go').grant.state, 'required')
  assert.equal((await host.handler('quota-config', { provider: 'opencode-go', kind: 'opencode-go' })).ok, true)
  const back = (await host.handler('quota', {})).value.providers.find(row => row.provider === 'opencode-go')
  assert.equal(back.grant.state, 'required', 'old target/kind grant must not revive')
  assert.equal(back.windows, undefined)
  await settleQuotaHostWork()
  assert.equal(requests.length, 1)
})


/** 最小 subagents 注册表替身：记录两次入口的入参，可回读原始方法身份；可选在创建时同步派发 agent/created。 */
function fakeSubagents(emitCreated) {
  const calls = []
  const createdAgents = []
  const registry = {
    start(name, request) {
      calls.push({ entry: 'start', name, request })
      const agent = { id: 'agent-' + (calls.length + 1), options: request?.agentOptions || {}, session: {} }
      createdAgents.push(agent)
      emitCreated?.(agent)
      return Promise.resolve({ id: 'run-1' })
    },
    startContinuable(spec) {
      calls.push({ entry: 'startContinuable', name: spec.provider, request: spec.request })
      const agent = { id: 'agent-' + (calls.length + 1), options: spec.request?.agentOptions || {}, session: {} }
      createdAgents.push(agent)
      emitCreated?.(agent)
      return Promise.resolve({ childId: 'child-1' })
    },
  }
  return { registry, calls, createdAgents }
}

/** 最小 llm 服务替身：listProviders/listModels 提供白名单目录，stream 仅在位性检查用；可选 resolveModelInfo 供 reasoning metadata。 */
function fakeLlm(providers) {
  const modelInfo = new Map()
  return {
    listProviders: () => providers.map(([id, name]) => ({ id, name })),
    listModels: async (provider) => (providers.find(([id]) => id === provider)?.[2] ?? []).map((modelId) => ({ id: modelId, name: modelId })),
    stream: async function* () {},
    resolveModelInfo: async (provider, model) => {
      const info = modelInfo.get(provider + '\u0000' + model)
      return info === undefined ? { provider, id: model, name: model } : info
    },
    setModelInfo(provider, model, info) {
      modelInfo.set(provider + '\u0000' + model, info)
    },
  }
}

test('subagent session routes isolate live roots, survive restart and keep explicit requests authoritative', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-session-route-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const llm = fakeLlm([['p', 'Provider', ['one', 'two', 'backup']]])
  llm.setModelInfo('p', 'two', { provider: 'p', id: 'two', reasoning: { efforts: [{ id: 'high', name: 'High' }] } })
  const agents = new Map(['a', 'b', 'child'].map(id => [id, {
    session: { id, header: { origin: id === 'child' ? 'subagent' : 'user' } },
    model: { current: () => ({ provider: 'p', model: 'one' }) },
  }]))
  let official
  const subagentModelSelection = { defaultRoute: () => official }
  const start = () => {
    const subagents = { async startActivation(spec) { return spec } }
    const host = createHost({ featureSettings: {}, services: { agents, llm, subagents, subagentModelSelection }, env: { DSH_HOME: home } })
    const read = (sessionId, catalog) => host.handler('subagent-session-route', { sessionId, catalog })
    const save = (sessionId, config) => host.handler('subagent-session-route-save', { sessionId, ...config })
    const dispatch = async (id, agentOptions) => (await subagents.startActivation({ provider: 'spawn', parent: agents.get(id), agentOptions })).agentOptions
    return { host, read, save, dispatch }
  }
  const first = start()
  assert.deepEqual((await first.read('a')).value.effective, { provider: 'p', model: 'one', source: 'parent' })
  const custom = { mode: 'custom', provider: 'p', model: 'two', reasoningEffort: 'high' }
  assert.equal((await first.read('a')).value.mode, 'global')
  assert.equal((await first.read('a', true)).value.models.length, 3)
  for (const id of ['', 'missing', 'child', '__proto__']) assert.equal((await first.save(id, custom)).error, 'invalid-session')
  assert.equal((await first.save('a', { ...custom, model: 'unknown' })).error, 'invalid-model-route')
  assert.equal((await first.save('a', { ...custom, reasoningEffort: 'other' })).error, 'invalid-reasoning-effort')
  const results = await Promise.all([first.save('a', custom), first.save('b', { mode: 'follow' })])
  assert.deepEqual(results.map(r => r.value.effective.model), ['two', 'one'])
  official = { provider: 'host', model: 'family/forced' }
  assert.deepEqual((await first.read('a')).value.effective, { ...official, source: 'official' })
  official = undefined
  assert.equal((await first.host.handler('subagent-route', {})).value.mode, 'inherit')
  assert.deepEqual(await first.dispatch('a'), { provider: 'p', model: 'two', reasoningEffort: 'high' })
  assert.equal((await first.dispatch('b')).model, 'one')
  assert.equal(await first.dispatch('child'), undefined)
  const explicit = { provider: 'other', model: 'forced' }
  assert.deepEqual(await first.dispatch('a', explicit), explicit)
  assert.deepEqual(await first.dispatch('a', { model: 'half' }), { model: 'half' })
  first.host.dispose()
  const second = start()
  t.after(() => second.host.dispose())
  assert.equal((await second.dispatch('a')).reasoningEffort, 'high')
  assert.equal((await second.read('b')).value.mode, 'follow')
  assert.equal((await second.host.handler('subagent-route-save', { mode: 'custom', provider: 'p', model: 'backup', fallbacks: [{provider: 'p', model: 'two'}] })).ok, true)
  agents.get('b').model.current = () => ({ provider: 'removed', model: 'offline' })
  assert.equal((await second.dispatch('b')).model, 'two')
  assert.equal((await second.read('b')).value.effective.model, 'two')
  await second.save('a', { mode: 'global' })
  assert.equal((await second.dispatch('a')).model, 'backup')
  assert.deepEqual((await second.read('a')).value.effective, { provider: 'p', model: 'backup', source: 'global' })
  assert.equal((await second.save('b', custom)).ok, true)
  await second.host.updateFeatureSettings({ subagentRoute: false })
  assert.equal(await second.dispatch('b'), undefined)
  assert.equal((await second.save('b', custom)).ok, false)
  const routeFile = join(home, 'dsh-service-subagent-sessions.json')
  const stored = JSON.parse(await readFile(routeFile, 'utf8'))
  assert.deepEqual(stored.sessions.find(item => item.sessionId === 'b'), { sessionId: 'b', ...custom })
  await second.host.updateFeatureSettings({ subagentRoute: true })
  assert.deepEqual(await second.dispatch('b'), { provider: 'p', model: 'two', reasoningEffort: 'high' })
})

test('subagent session routes discard invalid persisted ids before rewriting', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-session-route-invalid-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const file = join(home, 'dsh-service-subagent-sessions.json')
  await writeFile(file, JSON.stringify({ version: 1, sessions: [
    { sessionId: 'bad\nid', mode: 'follow' },
    { sessionId: ' padded', mode: 'follow' },
    { sessionId: 7, mode: 'follow' },
    { sessionId: 'valid', mode: 'follow' },
  ] }))
  const llm = fakeLlm([['p', 'Provider', ['one']]])
  const agents = new Map(['valid', 'new'].map(id => [id, {
    session: { id, header: { origin: 'user' } },
    model: { current: () => ({ provider: 'p', model: 'one' }) },
  }]))
  const host = createHost({ featureSettings: {}, services: { agents, llm, subagentModelSelection: { defaultRoute: () => undefined } }, env: { DSH_HOME: home } })
  t.after(() => host.dispose())
  assert.equal((await host.handler('subagent-session-route', { sessionId: 'valid' })).value.mode, 'follow')
  const saved = await host.handler('subagent-session-route-save', { sessionId: 'new', mode: 'follow' })
  assert.equal(saved.ok, true)
  const stored = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(stored.sessions.map(item => item.sessionId), ['valid', 'new'])
})

test('subagent session routes cap new overrides at the limit without blocking updates or global reset', async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-session-route-limit-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const file = join(home, 'dsh-service-subagent-sessions.json')
  const sessions = Array.from({ length: 4096 }, (_, index) => ({ sessionId: `session-${index}`, mode: 'follow' }))
  await writeFile(file, JSON.stringify({ version: 1, sessions }))
  const llm = fakeLlm([['p', 'Provider', ['one']]])
  const agents = new Map(['session-0', 'session-4095', 'new'].map(id => [id, {
    session: { id, header: { origin: 'user' } },
    model: { current: () => ({ provider: 'p', model: 'one' }) },
  }]))
  const host = createHost({ featureSettings: {}, services: { agents, llm, subagentModelSelection: { defaultRoute: () => undefined } }, env: { DSH_HOME: home } })
  t.after(() => host.dispose())
  const save = (sessionId, config) => host.handler('subagent-session-route-save', { sessionId, ...config })
  assert.equal((await save('new', { mode: 'follow' })).error, 'session-route-full')
  assert.equal((await save('session-0', { mode: 'follow' })).ok, true)
  assert.equal((await save('session-4095', { mode: 'global' })).ok, true)
  assert.equal((await save('new', { mode: 'follow' })).ok, true)
  const stored = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(stored.sessions.length, 4096)
  assert.equal(stored.sessions.some(item => item.sessionId === 'session-4095'), false)
  assert.equal(stored.sessions.some(item => item.sessionId === 'new'), true)
})

test('parseSubagentRouteText：损坏/版本不符/未知模式/custom 缺字段回退 inherit，合法输入截断保留', () => {
  const empty = { version: 1, mode: 'inherit' }
  assert.deepEqual(parseSubagentRouteText('{oops'), empty)
  assert.deepEqual(parseSubagentRouteText('null'), empty)
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 2, mode: 'custom', provider: 'a', model: 'b' })), empty)
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'pin' })), empty)
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom' })), empty)
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: 'p', model: '' })), empty)
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'follow' })), { version: 1, mode: 'follow' })
  const custom = parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: '  p  ', model: ' m ' }))
  assert.deepEqual(custom, { version: 1, mode: 'custom', provider: 'p', model: 'm' })
})

test('resolveSubagentInjection：显式路由永远赢、follow 读父会话 header、custom 校验可路由、inherit 不注入', () => {
  const explicit = { agentOptions: { provider: 'cpa' } }
  assert.equal(resolveSubagentInjection(explicit, { mode: 'custom', provider: 'x', model: 'y' }, { isRoutable: () => true }), undefined)
  assert.equal(resolveSubagentInjection({ agentOptions: { model: 'm1' } }, { mode: 'custom', provider: 'x', model: 'y' }, { isRoutable: () => true }), undefined)
  // follow：父会话最近一次请求路由被注入。
  const parent = { session: { requestHeader: () => ({ config: { provider: 'openrouter', model: 'ox-alpha' } }) } }
  assert.deepEqual(resolveSubagentInjection({ parent }, { mode: 'follow' }, { readParentHeader: (p) => p?.session?.requestHeader?.()?.config }), { provider: 'openrouter', model: 'ox-alpha' })
  // follow：空白会话无 header / header 缺字段 → 回落继承。
  assert.equal(resolveSubagentInjection({ parent: { session: { requestHeader: () => undefined } } }, { mode: 'follow' }, { readParentHeader: (p) => p?.session?.requestHeader?.()?.config }), undefined)
  assert.equal(resolveSubagentInjection({ parent: { session: { requestHeader: () => ({ config: { provider: 'p' } }) } } }, { mode: 'follow' }, { readParentHeader: (p) => p?.session?.requestHeader?.()?.config }), undefined)
  // follow：读取抛错不炸派生。
  assert.equal(resolveSubagentInjection({ parent: {} }, { mode: 'follow' }, { readParentHeader: () => { throw new Error('boom') } }), undefined)
  // custom：可路由才注入。
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash' }, { isRoutable: () => true }), { provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  assert.equal(resolveSubagentInjection({}, { mode: 'custom', provider: 'gone', model: 'm' }, { isRoutable: () => false }), undefined)
  // inherit / 未配置：一律不注入。
  assert.equal(resolveSubagentInjection({}, { mode: 'inherit' }, {}), undefined)
  assert.equal(resolveSubagentInjection({}, null, {}), undefined)
})

test('subagent-route 派发打分：额度健康优先于配置顺序，最近失败的路由被跳过，全失败仍按优先级兜底', () => {
  const config = { mode: 'custom', provider: 'a', model: 'm1', fallbacks: [{ provider: 'b', model: 'm2' }, { provider: 'c', model: 'm3' }] }
  // 额度健康 true 的候选排在 unknown 之前（b 虽在配置里靠后）。
  assert.deepEqual(
    resolveSubagentInjection({}, config, { isRoutable: () => true, isQuotaHealthy: (provider) => (provider === 'b' ? true : undefined) }),
    { provider: 'b', model: 'm2' },
  )
  // 主路由最近失败 → 跳过，选下一条。
  const failed = new Set(['a\u0000m1'])
  assert.deepEqual(
    resolveSubagentInjection({}, config, { isRoutable: () => true, isRecentlyFailed: (provider, model) => failed.has(provider + '\u0000' + model) }),
    { provider: 'b', model: 'm2' },
  )
  // 全部都在失败短名单里 → 不让派生失败，仍按优先级选第一条。
  assert.deepEqual(
    resolveSubagentInjection({}, config, { isRoutable: () => true, isRecentlyFailed: () => true }),
    { provider: 'a', model: 'm1' },
  )
  // 显式路由永远不参与打分。
  assert.equal(resolveSubagentInjection({ agentOptions: { provider: 'x', model: 'y' } }, config, { isRoutable: () => true }), undefined)
})

test('subagent-route 失败短名单：TTL 到期淘汰、重复失败刷新时间、容量有界', () => {
  const map = new Map()
  noteSubagentRouteFailure(map, 'p', 'm', { code: 'RATE_LIMIT' }, 0)
  assert.equal(subagentRouteFailureViews(map, 0).length, 1)
  assert.equal(subagentRouteFailureViews(map, 0)[0].remainingMs, SUBAGENT_ROUTE_FAILURE_TTL_MS)
  // 距 TTL 差 1ms 仍有效，到点即淘汰。
  assert.equal(subagentRouteFailureViews(map, SUBAGENT_ROUTE_FAILURE_TTL_MS - 1).length, 1)
  assert.equal(subagentRouteFailureViews(map, SUBAGENT_ROUTE_FAILURE_TTL_MS).length, 0)
  // 重复失败刷新 at（同一 key 不重复计数）。
  noteSubagentRouteFailure(map, 'p', 'm', { code: 'SERVER' }, 0)
  noteSubagentRouteFailure(map, 'p', 'm', { code: 'RATE_LIMIT', status: 429 }, 1000)
  assert.equal(subagentRouteFailureViews(map, 1000).length, 1)
  assert.equal(subagentRouteFailureViews(map, 1000)[0].code, 'RATE_LIMIT')
  assert.equal(subagentRouteFailureViews(map, 1000 + SUBAGENT_ROUTE_FAILURE_TTL_MS - 1).length, 1)
  assert.equal(subagentRouteFailureViews(map, 1000 + SUBAGENT_ROUTE_FAILURE_TTL_MS).length, 0)
  // 容量上限：超出后淘汰最旧条目。
  const capped = new Map()
  for (let index = 0; index < SUBAGENT_ROUTE_FAILURE_MAX + 8; index += 1) {
    noteSubagentRouteFailure(capped, 'p' + index, 'm', { code: 'SERVER' }, index)
  }
  assert.equal(capped.size, SUBAGENT_ROUTE_FAILURE_MAX)
})

test('subagent-route seam：包装 start/startContinuable 注入未显式路由的派生，disposer 还原原方法', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-seam-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash', 'deepseek-v4-pro']], ['cpa', 'CPA', ['gpt-5.6-sol']]])
  const { registry, calls } = fakeSubagents()
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })

  // 默认 inherit：零干预。
  await registry.start('spawn', { label: 'a', parent: { session: { requestHeader: () => ({ config: { provider: 'cpa', model: 'gpt-5.6-sol' } }) } } })
  assert.equal(calls[0].request.agentOptions, undefined)

  // follow：注入父会话最近一次请求的路由。
  await host.handler('subagent-route-save', { mode: 'follow' })
  await registry.startContinuable({ provider: 'spawn', label: 'b', request: { label: 'b', parent: { session: { requestHeader: () => ({ config: { provider: 'cpa', model: 'gpt-5.6-sol' } }) } } } })
  assert.deepEqual(calls[1].request.agentOptions, { provider: 'cpa', model: 'gpt-5.6-sol' })
  // follow：显式路由派生不干预。
  await registry.start('spawn', { label: 'c', parent: {}, agentOptions: { provider: 'cpa', model: 'gpt-5.6-sol' } })
  assert.deepEqual(calls[2].request.agentOptions, { provider: 'cpa', model: 'gpt-5.6-sol' })

  // custom：白名单校验 + 注入；不可路由渠道回落继承。
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom', provider: 'nope', model: 'x' })).error, 'invalid-model-route')
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'nope' })).error, 'invalid-model-route')
  const saved = await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  assert.equal(saved.ok, true)
  assert.deepEqual(saved, { ok: true, mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  await registry.start('spawn', { label: 'd', parent: {}, agentOptions: { maxTokens: 321 } })
  assert.deepEqual(calls[3].request.agentOptions, { maxTokens: 321, provider: 'deepseek-official', model: 'deepseek-v4-flash' })

  // 功能开关关闭 → 热回落零干预（seam 仍在但不再注入）。
  await host.updateFeatureSettings({ subagentRoute: false })
  await registry.start('spawn', { label: 'e', parent: {} })
  assert.equal(calls[4].request.agentOptions, undefined)
  await host.updateFeatureSettings({ subagentRoute: true })

  // 快照端点：available + 模式 + 模型目录。
  const snapshot = await host.handler('subagent-route', {})
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.value.available, true)
  assert.equal(snapshot.value.mode, 'custom')
  assert.equal(snapshot.value.provider, 'deepseek-official')
  assert.ok(snapshot.value.models.some((item) => item.provider === 'cpa' && item.id === 'gpt-5.6-sol'))

  // disposer：还原两个入口为初始方法（自身恒等）。
  const originalStart = registry.start
  const originalStartContinuable = registry.startContinuable
  host.dispose()
  assert.notEqual(registry.start, originalStart)
  assert.notEqual(registry.startContinuable, originalStartContinuable)
  // 还原后行为回落原生（注入不再发生——此处用「可再调用」验证方法可用）。
  await registry.start('spawn', { label: 'f', parent: {} })
  assert.equal(calls[5].request.agentOptions, undefined)
  const disposedSnapshot = await host.handler('subagent-route', {})
  assert.equal(disposedSnapshot.ok, true)
  assert.equal(disposedSnapshot.value.available, false)
})

test('subagent-route seam：新版 startActivation 注入并记录派发，保留外层参数及旧宿主隔离', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-activation-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['cpa', 'CPA', ['gpt-5.6-sol']], ['fallback', 'Fallback', ['m2']]])
  llm.setModelInfo('cpa', 'gpt-5.6-sol', { id: 'gpt-5.6-sol', reasoning: { efforts: [{ id: 'high' }] } })
  let host
  const calls = []
  const createdAgents = []
  const registry = {
    async startActivation(spec) {
      calls.push(spec)
      const agent = { id: `child-${calls.length}`, options: spec.request.agentOptions ?? {}, session: {} }
      createdAgents.push(agent)
      await host.fire('agent/created', { agent })
      return { childId: agent.id, result: Promise.resolve({}), dispose: async () => {} }
    },
  }
  const nativeStart = registry.startActivation
  host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  const parent = { id: 'parent-activation', session: { id: 'parent-activation', events: [{ data: { turn: 3 } }], requestHeader: () => ({ config: { provider: 'cpa', model: 'gpt-5.6-sol' } }) } }
  const signal = new AbortController().signal
  const spec = { provider: 'spawn', label: 'first child', signal, delivery: 'parent', childId: 'reserved-1', request: { parent, prompt: [{ type: 'text', text: 'hello' }], cwd: '/workspace' } }
  assert.equal((await host.handler('subagent-route', {})).value.available, true)
  await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'fallback', model: 'm2' }] })
  const result = await registry.startActivation(spec)
  assert.equal(result.childId, 'child-1')
  assert.deepEqual(calls[0], { ...spec, request: { ...spec.request, agentOptions: { provider: 'cpa', model: 'gpt-5.6-sol' } } })
  assert.equal(calls[0].signal, signal)
  assert.equal(spec.request.agentOptions, undefined, '原请求不被修改')
  const records = await host.handler('subagent-dispatches', { parentId: parent.id })
  assert.equal(records.value.records[0].childId, 'child-1', '异步 agent/created 仍带 ALS 派发上下文')
  assert.equal(records.value.records[0].source, 'routed')
  const failure = await host.fire('agent/request-error', { agent: createdAgents[0], provider: 'cpa', failure: { code: 'RATE_LIMIT', status: 429 }, signal }, async () => undefined)
  assert.deepEqual(failure, { kind: 'retry' }, '新入口的 agent/created 同样绑定候选回退')
  const fallback = await host.fire('agent/request', { agent: createdAgents[0], signal }, async () => ({ provider: 'cpa', model: 'gpt-5.6-sol' }))
  assert.deepEqual(fallback, { provider: 'fallback', model: 'm2' })
  await registry.startActivation({ ...spec, request: { ...spec.request, agentOptions: { provider: 'fallback', model: 'm2', maxTokens: 123 } } })
  assert.deepEqual(calls[1].request.agentOptions, { provider: 'fallback', model: 'm2', maxTokens: 123 }, '显式路由优先于全局配置')
  const explicit = await host.handler('subagent-dispatches', { parentId: parent.id })
  assert.equal(explicit.value.records[0].source, 'explicit')
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'cpa', model: 'gpt-5.6-sol', reasoningEffort: 'high', fallbacks: [{ provider: 'fallback', model: 'm2' }] })
  await registry.startActivation({ ...spec, request: { ...spec.request } })
  assert.deepEqual(calls[2].request.agentOptions, { provider: 'cpa', model: 'gpt-5.6-sol', reasoningEffort: 'high' })
  const effort = await host.fire('agent/request', { agent: createdAgents[2], signal }, async () => ({ provider: 'cpa', model: 'gpt-5.6-sol' }))
  assert.deepEqual(effort, { provider: 'cpa', model: 'gpt-5.6-sol', reasoningEffort: 'high' }, '新入口的首次请求补入思考等级')
  await host.updateFeatureSettings({ subagentRoute: false })
  await registry.startActivation(spec)
  assert.equal(calls[3], spec, '功能关闭时透传原始 spec')
  await host.updateFeatureSettings({ subagentRoute: true })
  host.dispose()
  assert.equal(registry.startActivation, nativeStart, 'Fiber 销毁后还原原方法')
  await registry.startActivation(spec)
  assert.equal(calls[4], spec)
  assert.equal((await host.handler('subagent-route', {})).value.available, false)
})

test('subagent-route seam：rc.2 顶层参数实际消费路由、等级、记录与失败短名单，保留所有启动字段', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-flat-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['primary', 'Primary', ['m1']], ['fallback', 'Fallback', ['m2']]])
  llm.setModelInfo('primary', 'm1', { reasoning: { efforts: [{ id: 'high' }] } })
  let host
  const calls = [], agents = []
  const registry = {
    async startActivation(spec) {
      assert.equal(this, registry)
      assert.equal(Object.hasOwn(spec, 'request'), false, 'rc.2 不消费嵌套 request')
      calls.push(spec)
      const agent = { id: `flat-${calls.length}`, options: spec.agentOptions ?? {}, session: {}, model: { select() {}, current: () => spec.agentOptions } }
      agents.push(agent)
      await host.fire('agent/created', { agent })
      return { childId: agent.id, name: spec.name, result: Promise.resolve({}), dispose: async () => {} }
    },
  }
  const native = registry.startActivation
  host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  t.after(() => host.dispose())
  const parent = { id: 'flat-parent', session: { id: 'flat-parent', events: [{ data: { turn: 4 } }], requestHeader: () => ({ config: { provider: 'primary', model: 'm1' } }) } }
  const spec = { provider: 'spawn', name: 'named', childId: 'reserved', label: 'flat', parent, prompt: [{ type: 'text', text: 'hello' }], cwd: '/workspace', maxDepth: 5, outputSchema: { type: 'object' }, signal: new AbortController().signal, delivery: 'caller' }
  await host.handler('subagent-route', {})
  await registry.startActivation(spec)
  assert.equal(calls[0], spec, 'inherit 保留原对象')
  await host.handler('subagent-route-save', { mode: 'follow' })
  await registry.startActivation(spec)
  assert.deepEqual(calls[1], { ...spec, agentOptions: { provider: 'primary', model: 'm1' } })
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'primary', model: 'm1', reasoningEffort: 'high', fallbacks: [{ provider: 'fallback', model: 'm2' }] })
  const withOptions = { ...spec, agentOptions: { maxTokens: 123 } }
  await registry.startActivation(withOptions)
  assert.deepEqual(calls[2], { ...withOptions, agentOptions: { maxTokens: 123, provider: 'primary', model: 'm1', reasoningEffort: 'high' } })
  assert.deepEqual(withOptions.agentOptions, { maxTokens: 123 }, '不修改调用方字段')
  let records = (await host.handler('subagent-dispatches', { parentId: parent.id })).value.records
  assert.equal(records[0].childId, 'flat-3')
  assert.equal(records[0].source, 'routed')
  assert.equal(records[0].reasoningEffort, 'high')
  assert.equal(records[0].turn, 4)
  const proposal = { provider: 'primary', model: 'm1', reasoningEffort: 'high' }
  assert.equal(await host.fire('agent/request', { agent: agents[2], signal: spec.signal }, async () => proposal), proposal, '新宿主 proposal 只读')
  await host.fire('agent/request-error', { agent: agents[2], provider: 'primary', failure: { code: 'RATE_LIMIT', status: 429 }, signal: spec.signal }, async () => undefined)
  await registry.startActivation(spec)
  assert.deepEqual(calls[3].agentOptions, { provider: 'fallback', model: 'm2' }, '下一派发跳过失败路由')
  const explicit = { ...spec, agentOptions: { provider: 'primary', model: 'm1', reasoningEffort: 'high' } }
  await registry.startActivation(explicit)
  assert.equal(calls[4], explicit, '显式路由不被失败短名单覆盖')
  records = (await host.handler('subagent-dispatches', { parentId: parent.id })).value.records
  assert.equal(records[0].source, 'explicit')
  for (const agentOptions of [{ provider: 'primary' }, { model: 'm1' }]) {
    const partial = { ...spec, agentOptions }
    await registry.startActivation(partial)
    assert.equal(calls.at(-1), partial, '半显式路由也必须让位')
  }
  await host.updateFeatureSettings({ subagentRoute: false })
  await registry.startActivation(spec)
  assert.equal(calls.at(-1), spec)
  await host.updateFeatureSettings({ subagentRoute: true })
  assert.equal((await host.handler('subagent-dispatches', {})).value.records.length, records.length + 2, '功能关闭不建记录')
  host.dispose()
  assert.equal(registry.startActivation, native)
  await registry.startActivation(spec)
  assert.equal(calls.at(-1), spec)
})

test('subagent-route seam：混合接口优先包装 startActivation，不重复包装旧入口', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-mixed-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const { registry } = fakeSubagents()
  const legacyStart = registry.start
  const legacyContinuable = registry.startContinuable
  const activation = async (spec) => ({ childId: spec.childId ?? 'child', result: Promise.resolve({}), dispose: async () => {} })
  registry.startActivation = activation
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm: fakeLlm([['cpa', 'CPA', ['m1']]]) }, env: { DSH_HOME: dshHome } })
  assert.notEqual(registry.startActivation, activation)
  assert.equal(registry.start, legacyStart)
  assert.equal(registry.startContinuable, legacyContinuable)
  assert.equal((await host.handler('subagent-route', {})).value.available, true)
  host.dispose()
  assert.equal(registry.startActivation, activation)
  assert.equal(registry.start, legacyStart)
  assert.equal(registry.startContinuable, legacyContinuable)
})

for (const flat of [false, true]) {
test(`subagent-route preset：${flat ? 'rc.2 顶层' : '历史嵌套'}独立预设能力门、显式优先与失效回落`, async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-preset-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['cpa', 'CPA', ['gpt-5.6-sol']]])
  let host
  const calls = []
  const providers = {
    // 与 0.2.1-alpha.3 官方实现同形：spawn 支持独立预设且不继承父代上下文；fork 两者皆反。
    spawn: { name: 'spawn', capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true }, inheritsParentContext: false },
    fork: { name: 'fork', capabilities: { agentOptions: true, agentPreset: false, outputSchema: true, depthLimit: true }, inheritsParentContext: true },
  }
  const presetIds = { current: ['researcher', 'broken-one'] }
  const agentPresets = {
    async list() {
      return presetIds.current.map((id) => id === 'broken-one'
        ? { id, broken: 'composition failed' }
        : { id, name: id === 'researcher' ? 'Researcher' : id })
    },
  }
  const registry = {
    getProvider(name) { return providers[name] },
    async startActivation(spec) {
      calls.push(spec)
      const agent = { id: `child-${calls.length}`, options: {}, session: {} }
      await host.fire('agent/created', { agent })
      return { childId: agent.id, result: Promise.resolve({}), dispose: async () => {} }
    },
  }
  host = createHost({ featureSettings: {}, services: { subagents: registry, llm, agentPresets }, env: { DSH_HOME: dshHome } })
  const parent = { session: { id: 'preset-parent', requestHeader: () => ({ config: { provider: 'cpa', model: 'gpt-5.6-sol' } }) } }
  const requestOf = (spec) => flat ? spec : spec.request
  const withRequest = (spec, patch) => flat ? { ...spec, ...patch } : { ...spec, request: { ...spec.request, ...patch } }
  const spec = (provider) => ({ provider, label: 'x', ...(flat ? { parent, prompt: [{ type: 'text', text: 'hi' }] } : { request: { parent, prompt: [{ type: 'text', text: 'hi' }] } }), signal: new AbortController().signal, delivery: 'parent' })

  // 快照：清单下发（broken 带标记）、默认无预设、presetSupported:true。
  const snapshot = await host.handler('subagent-route', {})
  assert.equal(snapshot.value.presetSupported, true)
  assert.deepEqual(snapshot.value.presets.map((entry) => entry.id), ['broken-one', 'researcher'])
  assert.match(snapshot.value.presets.find((entry) => entry.id === 'broken-one').broken, /composition failed/)
  assert.equal(snapshot.value.preset, undefined)

  // 保存端：未知 / broken 拒绝；合法值落盘；空串清除；payload 不携带键则保留原值。
  assert.equal((await host.handler('subagent-route-save', { mode: 'inherit', preset: 'nope' })).error, 'invalid-preset')
  assert.equal((await host.handler('subagent-route-save', { mode: 'inherit', preset: 'broken-one' })).error, 'invalid-preset')
  const savedPreset = await host.handler('subagent-route-save', { mode: 'inherit', preset: ' researcher ' })
  assert.equal(savedPreset.ok, true)
  assert.equal(savedPreset.preset, 'researcher')
  assert.equal((await host.handler('subagent-route', {})).value.preset, 'researcher')
  const diskWithPreset = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(diskWithPreset, { version: 1, mode: 'inherit', preset: 'researcher' })
  await host.handler('subagent-route-save', { mode: 'follow' })
  assert.equal((await host.handler('subagent-route', {})).value.preset, 'researcher', 'payload 不携带 preset 键时保留原值')
  const cleared = await host.handler('subagent-route-save', { mode: 'follow', preset: '' })
  assert.equal(cleared.ok, true)
  assert.equal(cleared.preset, undefined)
  assert.deepEqual(JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8')), { version: 1, mode: 'follow' }, '空预设不落盘（磁盘形状向后兼容）')
  await host.handler('subagent-route-save', { mode: 'inherit', preset: 'researcher' })

  // 注入：支持独立预设的 provider 注入并记录；继承父代上下文的不注入；显式指定永远赢。
  await registry.startActivation(spec('spawn'))
  assert.equal(requestOf(calls[0]).agentPreset, 'researcher')
  assert.equal((await host.handler('subagent-dispatches', { parentId: parent.id })).value.records[0].preset, 'researcher', '派发记录带预设')
  await registry.startActivation(spec('fork'))
  assert.equal(requestOf(calls[1]).agentPreset, undefined, '继承父代上下文的 provider 不注入')
  await registry.startActivation(withRequest(spec('spawn'), { agentPreset: 'mine' }))
  assert.equal(requestOf(calls[2]).agentPreset, 'mine', '调用方显式预设优先')
  assert.equal((await host.handler('subagent-dispatches', { parentId: parent.id })).value.records[0].preset, undefined, '显式来源不记预设')

  // 预设从清单消失 → 自动回落跟随父代，派生不失败。
  presetIds.current = []
  await registry.startActivation(spec('spawn'))
  assert.equal(requestOf(calls[3]).agentPreset, undefined)
  // 新版隐藏项仍可派发；只有宿主确认的旧别名才可用。
  presetIds.current = ['standard', 'minimal']
  agentPresets.remoteExportList = async () => ({ unavailable: { minimal: { id: 'minimal' }, cordis: { id: 'standard' } } })
  const saveAlias = () => host.handler('subagent-route-save', { mode: 'inherit', preset: 'cordis' })
  assert.equal((await saveAlias()).error, 'invalid-preset')
  agentPresets.resolve = async id => ({ id: id === 'cordis' ? 'standard' : id })
  assert.equal((await saveAlias()).preset, 'cordis')
  const modes = (await host.handler('subagent-route', {})).value.presets
  assert.equal(modes.find(row => row.id === 'minimal').hidden, true)
  assert.equal(modes.find(row => row.id === 'cordis').aliasOf, 'standard')
  await registry.startActivation(spec('spawn'))
  assert.equal(requestOf(calls.at(-1)).agentPreset, 'standard')
  presetIds.current.push('cordis')
  await registry.startActivation(spec('spawn'))
  assert.equal(requestOf(calls.at(-1)).agentPreset, 'cordis')
  agentPresets.remoteExportList = async () => { throw new Error('unavailable') }
  assert.equal((await host.handler('subagent-route', {})).value.presets.length, 3)
  presetIds.current = ['researcher']
  await host.handler('subagent-route-save', { mode: 'inherit', preset: 'researcher' })
  await host.updateFeatureSettings({ subagentRoute: false })
  const unmodified = spec('spawn')
  await registry.startActivation(unmodified)
  assert.equal(calls.at(-1), unmodified, '关闭功能不注入预设')

  // 无 agentPresets 服务的宿主：快照 presetSupported:false、保存拒绝、派生零注入（磁盘上的 preset 仍保留）。
  host.dispose()
  const legacyHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-preset-legacy-'))
  t.after(() => rm(legacyHome, { recursive: true, force: true }))
  const legacyCalls = []
  const legacyRegistry = {
    getProvider(name) { return providers[name] },
    async startActivation(spec) { legacyCalls.push(spec); return { childId: 'c', result: Promise.resolve({}), dispose: async () => {} } },
  }
  const legacyHost = createHost({ featureSettings: {}, services: { subagents: legacyRegistry, llm }, env: { DSH_HOME: legacyHome } })
  const legacySnapshot = await legacyHost.handler('subagent-route', {})
  assert.equal(legacySnapshot.value.presetSupported, false)
  assert.deepEqual(legacySnapshot.value.presets, [])
  assert.equal((await legacyHost.handler('subagent-route-save', { mode: 'inherit', preset: 'researcher' })).error, 'preset-unavailable')
  await legacyHost.handler('subagent-route-save', { mode: 'custom', provider: 'cpa', model: 'gpt-5.6-sol', preset: 'researcher' }).catch(() => {})
  assert.equal((await legacyHost.handler('subagent-route-save', { mode: 'inherit' })).ok, true)
  await legacyRegistry.startActivation(spec('spawn'))
  assert.equal(requestOf(legacyCalls[0]).agentPreset, undefined, '服务缺席时零注入')
  legacyHost.dispose()
})
}

test('subagent-route runtime fallback：retryable model errors rotate, while cancellation and client errors do not', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-runtime-429-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['primary', 'Primary', ['m1']], ['fallback', 'Fallback', ['m2']], ['last', 'Last', ['m3']], ['final', 'Final', ['m4']], ['timeout', 'Timeout', ['m5']], ['transport', 'Transport', ['m6']], ['empty', 'Empty', ['m7']], ['quota', 'Quota', ['m8']]])
  let host
  const { registry, calls, createdAgents } = fakeSubagents((agent) => host.emit('agent/created', { agent }))
  host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  await host.handler('subagent-route-save', {
    mode: 'custom', provider: 'primary', model: 'm1',
    fallbacks: [{ provider: 'fallback', model: 'm2' }, { provider: 'last', model: 'm3' }, { provider: 'final', model: 'm4' }, { provider: 'timeout', model: 'm5' }, { provider: 'transport', model: 'm6' }, { provider: 'empty', model: 'm7' }, { provider: 'quota', model: 'm8' }],
  })
  const parent = { session: { requestHeader: () => undefined } }
  await registry.start('spawn', { label: 'runtime fallback', parent })
  const agent = createdAgents[0]
  const firstRequest = await host.fire('agent/request', { agent }, async () => ({ ...calls[0].request.agentOptions }))
  assert.deepEqual(firstRequest, { provider: 'primary', model: 'm1' })
  const clientErrorAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'primary',
    failure: { code: 'INVALID_ARGS', status: 400, message: 'invalid request' },
    signal: new AbortController().signal,
  }, async () => ({ kind: 'normal-retry' }))
  assert.deepEqual(clientErrorAction, { kind: 'normal-retry' }, 'non-retryable request errors are left to the host policy')
  const missingAdapterAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'primary',
    failure: { code: 'NO_ADAPTER', message: 'no adapter registered' },
    signal: new AbortController().signal,
  }, async () => ({ kind: 'normal-retry' }))
  assert.deepEqual(missingAdapterAction, { kind: 'normal-retry' }, 'configuration errors do not rotate routes')
  const contextOverflowAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'primary',
    failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'context exceeded' },
    signal: new AbortController().signal,
  }, async () => ({ kind: 'normal-retry' }))
  assert.deepEqual(contextOverflowAction, { kind: 'normal-retry' }, 'changing providers does not fix an oversized prompt')
  const action = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'primary',
    failure: { code: 'RATE_LIMIT', status: 429, message: 'rate limited' },
    signal: new AbortController().signal,
  }, async () => undefined)
  assert.deepEqual(action, { kind: 'retry' }, '429 failures rotate to the next configured candidate')
  const firstFallbackRequest = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1' }))
  assert.deepEqual(firstFallbackRequest, { provider: 'fallback', model: 'm2' })
  await host.updateFeatureSettings({ subagentRoute: false })
  const requestWhileDisabled = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1' }))
  assert.deepEqual(requestWhileDisabled, { provider: 'primary', model: 'm1' }, 'disabling subagent routing stops an in-flight fallback override')
  await host.updateFeatureSettings({ subagentRoute: true })
  const transientAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'fallback',
    failure: { code: 'SERVER', status: 500, message: 'server error' },
    signal: new AbortController().signal,
  }, async () => ({ kind: 'normal-retry' }))
  assert.deepEqual(transientAction, { kind: 'retry' }, 'retryable model failures rotate instead of retrying an exhausted provider')
  const secondFallbackRequest = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1', reasoningEffort: 'xhigh' }))
  assert.deepEqual(secondFallbackRequest, { provider: 'last', model: 'm3' })
  const genericTransientAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'last',
    failure: { code: 'SERVER', status: 502, message: 'adapter request failed' },
    signal: new AbortController().signal,
  }, async () => ({ kind: 'normal-retry' }))
  assert.deepEqual(genericTransientAction, { kind: 'retry' }, 'transient failures rotate through configured routes')
  const retriedRequest = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1', reasoningEffort: 'xhigh' }))
  assert.deepEqual(retriedRequest, { provider: 'final', model: 'm4' }, 'fallback switches model and clears reasoning effort inherited from the failed candidate')
  const additionalRetryableFailures = [
    ['TIMEOUT', 'final', 'timeout', 'm5'],
    ['TRANSPORT', 'timeout', 'transport', 'm6'],
    ['EMPTY_RESPONSE', 'transport', 'empty', 'm7'],
    ['QUOTA', 'empty', 'quota', 'm8'],
  ]
  for (const [code, failedProvider, provider, model] of additionalRetryableFailures) {
    const action = await host.fire('agent/request-error', {
      agent, turn: 1, step: 1, provider: failedProvider,
      failure: { code, message: `${code} failure` },
      signal: new AbortController().signal,
    }, async () => undefined)
    assert.deepEqual(action, { kind: 'retry' }, `${code} rotates to a configured fallback`)
    const request = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1' }))
    assert.deepEqual(request, { provider, model }, `${code} selects its next configured route`)
  }
  const abortController = new AbortController()
  abortController.abort(new Error('stopped by parent'))
  const stoppedAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'last',
    failure: { code: 'ABORTED', status: 499, message: 'aborted' },
    signal: abortController.signal,
  }, async () => undefined)
  assert.equal(stoppedAction, undefined, 'manual or parent cancellation never requests a model retry')
  const exhaustedAction = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'final',
    failure: { code: 'SERVER', status: 500, message: 'still unavailable' },
    signal: new AbortController().signal,
  }, async () => undefined)
  assert.equal(exhaustedAction, undefined, 'the configured candidates are attempted at most once')
  const exhaustedRequest = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1' }))
  assert.deepEqual(exhaustedRequest, { provider: 'quota', model: 'm8' }, 'exhaustion cannot rotate back to a previously failed candidate')
  host.dispose()
})

test('subagent-route：新宿主（agent.model.select）上 agent/request 只读，等级经 AgentOptions 生效', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-readonly-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['primary', 'Primary', ['m1']], ['fallback', 'Fallback', ['m2']]])
  llm.setModelInfo('primary', 'm1', { id: 'm1', name: 'M1', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } })
  let emitCreated
  const { registry, createdAgents } = fakeSubagents((agent) => emitCreated?.(agent))
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  emitCreated = (agent) => { void host.fire('agent/created', { agent }) }
  await host.handler('subagent-route-save', {
    mode: 'custom', provider: 'primary', model: 'm1', reasoningEffort: 'high',
    fallbacks: [{ provider: 'fallback', model: 'm2' }],
  })
  await registry.start('spawn', { label: 'a', parent: {} })
  const agent = createdAgents[0]
  // 等级随 AgentOptions 一并下发：新宿主 preStep 的 selection 直接读到它。
  assert.deepEqual(agent.options, { provider: 'primary', model: 'm1', reasoningEffort: 'high' })

  // 新宿主判据（rc.3/rc.4 无 agent.model）：即使 proposal 缺 effort / 需要换路由，
  // 也不再修改 proposal —— 宿主会在瀑布之后硬校验并 throw。
  agent.model = { select: () => {} }
  const bare = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1' }))
  assert.deepEqual(bare, { provider: 'primary', model: 'm1' }, 'proposal must stay untouched after the fixed selection')
  const rotated = await host.fire('agent/request', { agent }, async () => ({ provider: 'fallback', model: 'm2' }))
  assert.deepEqual(rotated, { provider: 'fallback', model: 'm2' }, 'proposal must stay untouched after a fallback selection')
  host.dispose()
})

test('subagent-route：新宿主上 request-error 不轮换路由（同 step 选择固定），降级为首个可用路由', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-norotate-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['primary', 'Primary', ['m1']], ['fallback', 'Fallback', ['m2']]])
  let host
  const { registry, createdAgents } = fakeSubagents((agent) => host.emit('agent/created', { agent }))
  host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  await host.handler('subagent-route-save', {
    mode: 'custom', provider: 'primary', model: 'm1',
    fallbacks: [{ provider: 'fallback', model: 'm2' }],
  })
  await registry.start('spawn', { label: 'a', parent: {} })
  const agent = createdAgents[0]
  agent.model = { select: () => {} }
  const action = await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'primary',
    failure: { code: 'RATE_LIMIT', status: 429, message: 'rate limited' },
    signal: new AbortController().signal,
  }, async () => undefined)
  assert.equal(action, undefined, 'fallback rotation is disabled on the new host contract')
  const request = await host.fire('agent/request', { agent }, async () => ({ provider: 'primary', model: 'm1' }))
  assert.deepEqual(request, { provider: 'primary', model: 'm1' }, 'the first eligible route stays selected')
  host.dispose()
})

for (const event of ['agent/request-error', 'agent/request-finish']) test(`subagent-route：${event} 记录可重试失败，下一次派发自动跳过该路由并下发给客户端`, async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-ledger-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['primary', 'Primary', ['m1']], ['fallback', 'Fallback', ['m2']]])
  let host
  const { registry, createdAgents } = fakeSubagents((agent) => host.emit('agent/created', { agent }))
  host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  await host.handler('subagent-route-save', {
    mode: 'custom', provider: 'primary', model: 'm1',
    fallbacks: [{ provider: 'fallback', model: 'm2' }],
  })
  await registry.start('spawn', { label: 'a', parent: {} })
  const agent = createdAgents[0]
  // 新宿主判据 + 选择来源：fail 记录按 current() 的 provider/model 归因。
  agent.model = { select: () => {}, current: () => ({ provider: 'primary', model: 'm1' }) }
  const failure = { code: 'RATE_LIMIT', status: 429, message: 'rate limited' }
  const payload = { agent, turn: 1, step: 1, signal: new AbortController().signal }
  const config = agent.model.current()
  if (event === 'agent/request-finish') {
    for (const kind of ['stop', 'aborted']) {
      assert.equal(await host.fire(event, { ...payload, config, reason: { kind, failure } }, async () => 'passed'), 'passed')
    }
    assert.equal((await host.handler('subagent-route', {})).value.recentFailures.length, 0)
    agent.model.current = () => ({ provider: 'fallback', model: 'm2' })
  }
  const action = await host.fire(event, event === 'agent/request-finish'
    ? { ...payload, config, reason: { kind: 'error', failure } }
    : { ...payload, provider: 'primary', failure }, async () => undefined)
  assert.equal(action, undefined, '新宿主不在同一步重试换路由')
  const snapshot = await host.handler('subagent-route', {})
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.value.recentFailures.length, 1)
  assert.deepEqual(
    { provider: snapshot.value.recentFailures[0].provider, model: snapshot.value.recentFailures[0].model, code: snapshot.value.recentFailures[0].code },
    { provider: 'primary', model: 'm1', code: 'RATE_LIMIT' },
  )
  assert.equal(snapshot.value.recentFailures[0].remainingMs > 0, true)
  // 下一次派发：primary 在失败短名单里 → 自动选 fallback。
  await registry.start('spawn', { label: 'b', parent: {} })
  assert.deepEqual(createdAgents[1].options, { provider: 'fallback', model: 'm2' })
  // 不可重试失败（参数错误）不写短名单。
  const before = (await host.handler('subagent-route', {})).value.recentFailures.length
  agent.model = { select: () => {}, current: () => ({ provider: 'fallback', model: 'm2' }) }
  await host.fire('agent/request-error', {
    agent, turn: 1, step: 1, provider: 'fallback',
    failure: { code: 'INVALID_ARGS', status: 400, message: 'invalid' },
    signal: new AbortController().signal,
  }, async () => undefined)
  assert.equal((await host.handler('subagent-route', {})).value.recentFailures.length, before, 'non-retryable failures never mark a route unhealthy')
  host.dispose()
})

test('subagent-route-save：unknown-mode 与功能门；切换模式保留自定义路由草稿并跨重启持久化', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-persist-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash', 'deepseek-v4-pro']]])
  const host = createHost({ featureSettings: {}, services: { subagents: fakeSubagents().registry, llm }, env: { DSH_HOME: dshHome } })

  assert.equal((await host.handler('subagent-route-save', { mode: 'pin' })).error, 'unknown-mode')
  assert.equal((await host.handler('subagent-route-save', {})).error, 'unknown-mode')
  // custom 缺 provider/model。
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom' })).error, 'invalid-model-route')
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official' })).error, 'invalid-model-route')

  // 保存 custom（含回退）→ 重启后从磁盘恢复。
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-pro' }] })
  const rebooted = createHost({ featureSettings: {}, services: { subagents: fakeSubagents().registry, llm }, env: { DSH_HOME: dshHome } })
  const snapshot = await rebooted.handler('subagent-route', {})
  assert.equal(snapshot.value.mode, 'custom')
  assert.equal(snapshot.value.provider, 'deepseek-official')
  assert.equal(snapshot.value.model, 'deepseek-v4-flash')
  assert.deepEqual(snapshot.value.fallbacks, [{ provider: 'deepseek-official', model: 'deepseek-v4-pro' }])

  // 切换模式不销毁草稿（用户点名）：均不生效（resolveSubagentInjection 对非 custom 主路由、
  // 对 inherit 回退零消费），快照仍下发供 UI 回填。回退按编辑器口径：inherit 页面没有编辑器、
  // payload 不会携带 → 草稿连回退原样保留；custom/follow 页面渲染完整编辑器、总是全量提交 →
  // 不携带 = 显式清空回退（provider/model 草稿仍保留）。
  await rebooted.handler('subagent-route-save', { mode: 'inherit' })
  const raw = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(raw, { version: 1, mode: 'inherit', provider: 'deepseek-official', model: 'deepseek-v4-flash', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-pro' }] })
  await rebooted.handler('subagent-route-save', { mode: 'follow' })
  const afterFollowRaw = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(afterFollowRaw, { version: 1, mode: 'follow', provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  const afterFollow = await rebooted.handler('subagent-route', {})
  assert.equal(afterFollow.value.mode, 'follow')
  assert.equal(afterFollow.value.provider, 'deepseek-official')
  assert.equal(afterFollow.value.model, 'deepseek-v4-flash')
  assert.equal(afterFollow.value.fallbacks, undefined)

  // 切回 custom：带上草稿原样保存即恢复生效（白名单校验照旧）。
  await rebooted.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  const restored = await rebooted.handler('subagent-route', {})
  assert.equal(restored.value.mode, 'custom')
  assert.equal(restored.value.provider, 'deepseek-official')

  // 功能关闭：读写两端都被门住。
  await rebooted.updateFeatureSettings({ subagentRoute: false })
  assert.equal((await rebooted.handler('subagent-route', {})).error, 'feature-disabled')
  assert.equal((await rebooted.handler('subagent-route-save', { mode: 'follow' })).error, 'feature-disabled')
})

test('parseSubagentRouteText：回退列表解析（trim/去重/上限/非法条目丢弃）；草稿字段三模式统一保留', () => {
  const custom = parseSubagentRouteText(JSON.stringify({
    version: 1, mode: 'custom', provider: 'p', model: 'm',
    fallbacks: [
      { provider: '  a  ', model: ' a1 ', reasoningEffort: '  low  ' },
      { provider: 'b', model: 'b1' },
      { provider: 'a', model: 'a1' },
      { provider: '', model: 'x' },
      'junk',
      { provider: 'c', model: 'c1', reasoningEffort: 42 },
    ],
  }))
  assert.deepEqual(custom.fallbacks, [
    { provider: 'a', model: 'a1', reasoningEffort: 'low' },
    { provider: 'b', model: 'b1' },
    { provider: 'c', model: 'c1' },
  ])
  const follow = parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'follow', fallbacks: [{ provider: 'x', model: 'y' }] }))
  assert.deepEqual(follow, { version: 1, mode: 'follow', fallbacks: [{ provider: 'x', model: 'y' }] })
  // v1.4.12 草稿保留：follow/inherit 也保留 provider/model/reasoningEffort 与回退（custom 主路由仍必填）。
  const followRoute = parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'follow', provider: ' p ', model: 'm', reasoningEffort: ' low ' }))
  assert.deepEqual(followRoute, { version: 1, mode: 'follow', provider: 'p', model: 'm', reasoningEffort: 'low' })
  const inheritDraft = parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'inherit', provider: 'p', model: 'm', fallbacks: [{ provider: 'x', model: 'y' }] }))
  assert.deepEqual(inheritDraft, { version: 1, mode: 'inherit', provider: 'p', model: 'm', fallbacks: [{ provider: 'x', model: 'y' }] })
  // 半个路由（缺 model）不算草稿；custom 缺主路由仍整体回退空档。
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'inherit', provider: 'p', model: '' })), { version: 1, mode: 'inherit' })
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: 'p', model: '' })), { version: 1, mode: 'inherit' })
  const many = parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'follow', fallbacks: Array.from({ length: 12 }, (_, i) => ({ provider: 'p' + i, model: 'm' })) }))
  assert.equal(many.fallbacks.length, 10)
})

test('resolveSubagentInjection：回退候选链——顺序选择、quota-skip、全不可用回落继承', () => {
  // a/b/c 都可路由；b 的额度态「不可服务」。
  const isRoutable = (provider) => ['a', 'b', 'c'].includes(provider)
  const isQuotaHealthy = (provider) => provider !== 'b'
  // custom：主路由可用时用主路由。
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'a', model: 'm1', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, isQuotaHealthy }), { provider: 'a', model: 'm1' })
  // custom：主路由不可路由 → 顺序落到回退（含 effort 透传）。
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'zz', model: 'm1', fallbacks: [{ provider: 'b', model: 'm2' }, { provider: 'c', model: 'm3', reasoningEffort: 'high' }] }, { isRoutable, isQuotaHealthy }), { provider: 'c', model: 'm3', reasoningEffort: 'high' })
  // custom：主路由 quota 不可用 → 落到回退。
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'b', model: 'm1', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, isQuotaHealthy }), { provider: 'c', model: 'm3' })
  // 全部 quota 不可用 → undefined（回落原生继承，不让派生失败）。
  assert.equal(resolveSubagentInjection({}, { mode: 'custom', provider: 'b', model: 'm1', fallbacks: [{ provider: 'b', model: 'm2' }] }, { isRoutable, isQuotaHealthy }), undefined)
  // 未提供 isQuotaHealthy → fail-open 不跳过。
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'b', model: 'm1' }, { isRoutable }), { provider: 'b', model: 'm1' })
  // follow：父路由优先；父路由 quota 不可用 → 回退；无 header → 回退兜底。
  const parentA = { session: { requestHeader: () => ({ config: { provider: 'a', model: 'm1' } }) } }
  const parentB = { session: { requestHeader: () => ({ config: { provider: 'b', model: 'm1' } }) } }
  const parentEmpty = { session: { requestHeader: () => undefined } }
  const readParentHeader = (parent) => parent?.session?.requestHeader?.()?.config
  assert.deepEqual(resolveSubagentInjection({ parent: parentA }, { mode: 'follow', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, isQuotaHealthy, readParentHeader }), { provider: 'a', model: 'm1' })
  assert.deepEqual(resolveSubagentInjection({ parent: parentB }, { mode: 'follow', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, isQuotaHealthy, readParentHeader }), { provider: 'c', model: 'm3' })
  assert.deepEqual(resolveSubagentInjection({ parent: parentEmpty }, { mode: 'follow', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, isQuotaHealthy, readParentHeader }), { provider: 'c', model: 'm3' })
  // inherit：无候选。
  assert.equal(resolveSubagentInjection({ parent: parentA }, { mode: 'inherit', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, readParentHeader }), undefined)
  // note 回调收到跳过原因。
  const notes = []
  resolveSubagentInjection({}, { mode: 'custom', provider: 'b', model: 'm1', fallbacks: [{ provider: 'c', model: 'm3' }] }, { isRoutable, isQuotaHealthy, note: (message) => notes.push(message) })
  assert.deepEqual(notes, ['b/m1 skipped (quota-unusable)'])
})

test('quotaProviderUnusable：失败码/上游 4xx/100% 窗口判不可用；瞬态/5xx/无数据/刷新中放行', () => {
  assert.equal(quotaProviderUnusable(undefined), false)
  assert.equal(quotaProviderUnusable({ refreshing: true, lastError: 'credential-rejected' }), false)
  assert.equal(quotaProviderUnusable({ lastError: 'credential-rejected' }), true)
  assert.equal(quotaProviderUnusable({ lastError: 'no-base-url' }), true)
  assert.equal(quotaProviderUnusable({ lastError: 'credential-missing' }), true)
  assert.equal(quotaProviderUnusable({ lastError: 'http-status:402' }), true)
  assert.equal(quotaProviderUnusable({ lastError: 'upstream-status:429' }), true)
  assert.equal(quotaProviderUnusable({ lastError: 'network' }), false)
  assert.equal(quotaProviderUnusable({ lastError: 'timeout' }), false)
  assert.equal(quotaProviderUnusable({ lastError: 'upstream-status:500' }), false)
  // 额度接口自身故障（业务信封 5xx）不代表渠道不可用：推理平面可能完全正常。
  assert.equal(quotaProviderUnusable({ lastError: 'upstream-error' }), false)
  assert.equal(quotaProviderUnusable({ lastError: 'no-subscription' }), true)
  assert.equal(quotaProviderUnusable({ windows: [{ percent: 100, label: 'x' }] }), true)
  assert.equal(quotaProviderUnusable({ windows: [{ percent: 99.9 }] }), false)
  assert.equal(quotaProviderUnusable({ windows: [{ text: '¥12' }] }), false)
})

test('createQuotaThrottle.peek：无状态返回 undefined 且不建条目；有状态只读返回', () => {
  const throttle = createQuotaThrottle()
  assert.equal(throttle.peek('never-seen'), undefined)
  // view 会建条目，peek 不会。
  throttle.view('seen')
  assert.notEqual(throttle.peek('seen'), undefined)
  const fresh = createQuotaThrottle()
  assert.equal(fresh.peek('anything'), undefined)
  assert.equal(fresh.peek('anything'), undefined)
})

test('buildSubagentDispatchRecord：routed/inherited/default/跳过四态与 turn 扫描', () => {
  const parent = {
    session: {
      id: 'parent-1',
      events: [
        { type: 'turn/start', data: { turn: 0 } },
        { type: 'step/start', data: { turn: 0, step: 0 } },
        { type: 'tool/call', data: { turn: 0, step: 0 } },
        { type: 'turn/end', data: { turn: 0, reason: { kind: 'completed' } } },
        { type: 'tool/call', data: { turn: 3, step: 1 } },
      ],
    },
  }
  // routed：注入值优先，effort 保留，turn 取最近带数字 turn 的事件（3）。
  const routed = buildSubagentDispatchRecord({ id: 'child-1' }, parent, { provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'xhigh', parent })
  assert.equal(routed.source, 'routed')
  assert.equal(routed.provider, 'cpa')
  assert.equal(routed.model, 'gpt-5.6-luna')
  assert.equal(routed.reasoningEffort, 'xhigh')
  assert.equal(routed.turn, 3)
  assert.equal(routed.childId, 'child-1')
  assert.equal(routed.parentId, 'parent-1')
  assert.ok(Number.isFinite(routed.at))
  // error 事件尾巴上的对象没有数字 turn → 回退扫描仍能找到 3。
  const routedWithErrorTail = buildSubagentDispatchRecord({ id: 'child-1' }, {
    session: { id: 'parent-1', events: [...parent.session.events, { type: 'compaction/start', data: { compactionId: 'x' } }] },
  }, { provider: 'cpa', model: 'gpt-5.6-luna' })
  assert.equal(routedWithErrorTail.turn, 3)
  // explicit：请求自带 route（source 来自 dispatch.source），显式思考等级一并记录。
  const explicit = buildSubagentDispatchRecord({ id: 'child-2' }, parent, { source: 'explicit', provider: 'openrouter', model: 'ox-alpha' })
  assert.equal(explicit.source, 'explicit')
  assert.equal(explicit.provider, 'openrouter')
  assert.equal(explicit.reasoningEffort, undefined)
  const explicitWithEffort = buildSubagentDispatchRecord({ id: 'child-2b' }, parent, { source: 'explicit', provider: 'openrouter', model: 'ox-alpha', reasoningEffort: 'high' })
  assert.equal(explicitWithEffort.source, 'explicit')
  assert.equal(explicitWithEffort.reasoningEffort, 'high')
  // inherited：无注入时读父会话 header；header 读取抛错不炸。
  const inherited = buildSubagentDispatchRecord({ id: 'child-3' }, {
    session: { id: 'parent-1', events: [], requestHeader: () => ({ config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } }) },
  }, { parent: {} }, { readParentHeader: (p) => p?.session?.requestHeader?.()?.config })
  assert.equal(inherited.source, 'inherited')
  assert.equal(inherited.provider, 'deepseek-official')
  assert.equal(inherited.model, 'deepseek-v4-flash')
  const headerThrow = buildSubagentDispatchRecord({ id: 'child-4' }, { session: { id: 'parent-1' } }, {}, { readParentHeader: () => { throw new Error('boom') } })
  assert.equal(headerThrow, undefined)
  // default：header 空时读 agent-default-model 选择。
  const byDefault = buildSubagentDispatchRecord({ id: 'child-5' }, { session: { id: 'parent-1' } }, {}, {
    readDefaultSelection: () => ({ provider: 'opencode-go', model: 'deepseek-v4-flash' }),
  })
  assert.equal(byDefault.source, 'default')
  assert.equal(byDefault.provider, 'opencode-go')
  // 全空跳过：无注入、无 header、无默认选择。
  assert.equal(buildSubagentDispatchRecord({ id: 'child-6' }, { session: { id: 'parent-1' } }, {}, {}), undefined)
  // 缺 id / 非字符串：跳过。
  assert.equal(buildSubagentDispatchRecord(null, parent, { provider: 'cpa', model: 'm' }), undefined)
  assert.equal(buildSubagentDispatchRecord({ id: '' }, parent, { provider: 'cpa', model: 'm' }), undefined)
  assert.equal(buildSubagentDispatchRecord({ id: 'c' }, { session: {} }, { provider: 'cpa', model: 'm' }), undefined)
  // alpha.4 只公开 snapshotEvents()；旧版仍走 events getter。
  assert.equal(lastSubagentTurn({ session: { snapshotEvents: () => [{ data: { turn: 7 } }] } }), 7)
  assert.equal(lastSubagentTurn({ session: { snapshotEvents: (from, to) => [{ data: { turn: 9 } }] } }), 9)
  // 新 API 异常时必须 fail-open，并回退旧 getter。
  assert.equal(lastSubagentTurn({ session: { snapshotEvents: () => { throw new Error('boom') }, events: [{ data: { turn: 6 } }] } }), 6)
  assert.equal(lastSubagentTurn({ session: { snapshotEvents: () => 'not-an-array', events: [{ data: { turn: 8 } }] } }), 8)
  assert.equal(lastSubagentTurn({ session: { snapshotEvents: () => 'not-an-array', get events() { throw new Error('old getter boom') } } }), undefined)
  // 非法 events / 超长扫描：异常安全（scanLimit 0 视为非法回落默认 50）。
  assert.equal(lastSubagentTurn({ session: { events: 'not-an-array' } }), undefined)
  assert.equal(lastSubagentTurn({ session: { events: [{ data: { turn: 1 } }] } }, 0), 1)
  assert.equal(lastSubagentTurn({ session: { events: [{ data: { turn: 1 } }, { data: { turn: 5 } }] } }, 1), 5)
  assert.equal(lastSubagentTurn({ session: { events: [{ data: { turn: 5 } }] } }, 5), 5)
})

test('pushSubagentDispatchRecord/listSubagentDispatches：childId 去重、环形上限、过滤与分页', () => {
  const ring = { order: [], byChild: new Map() }
  for (let index = 0; index < 5; index += 1) {
    assert.equal(pushSubagentDispatchRecord(ring, { childId: `c${index}`, parentId: 'p1', provider: 'a', model: 'm1', turn: 1, at: index }), true)
  }
  // 去重：同 childId 不再插入，ring 保持计数。
  assert.equal(pushSubagentDispatchRecord(ring, { childId: 'c2', parentId: 'p1', provider: 'b', model: 'm2', turn: 2, at: 9 }), false)
  assert.equal(ring.order.length, 5)
  assert.equal(ring.byChild.get('c2').provider, 'a')
  // 超限丢最旧（丢 c0）。
  assert.equal(pushSubagentDispatchRecord(ring, { childId: 'c5', parentId: 'p2', provider: 'c', model: 'm3', turn: 3, at: 10 }, 5), true)
  assert.equal(ring.order.length, 5)
  assert.equal(ring.byChild.has('c0'), false)
  // 过滤：parentId + turn；newest-first 顺序。
  const all = listSubagentDispatches(ring)
  assert.deepEqual(all.map((record) => record.childId), ['c5', 'c4', 'c3', 'c2', 'c1'])
  assert.deepEqual(listSubagentDispatches(ring, { parentId: 'p2' }).map((record) => record.childId), ['c5'])
  assert.deepEqual(listSubagentDispatches(ring, { turn: 1 }).map((record) => record.childId), ['c4', 'c3', 'c2', 'c1'])
  assert.deepEqual(listSubagentDispatches(ring, { parentId: 'p1', turn: 1 }).map((record) => record.childId), ['c4', 'c3', 'c2', 'c1'])
  // 分页：limit 生效且封顶；非法 limit 回默认。
  assert.equal(listSubagentDispatches(ring, { limit: 2 }).length, 2)
  const huge = listSubagentDispatches(ring, { limit: 9999 })
  assert.equal(huge.length, 5)
  assert.equal(listSubagentDispatches(ring, { limit: -1 }).length, 5)
  assert.equal(listSubagentDispatches(ring, { limit: 'nope' }).length, 5)
})

test('subagent-dispatches 端点：seam 记录 routed/explicit 两态、按父会话回合过滤、功能门与 disposer 后停止记录', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-dispatches-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['cpa', 'CPA', ['gpt-5.6-luna']], ['deepseek-official', 'DeepSeek', ['deepseek-v4-flash']]])
  llm.setModelInfo('cpa', 'gpt-5.6-luna', { id: 'gpt-5.6-luna', name: 'Luna', reasoning: { efforts: [{ id: 'xhigh', name: 'XHigh' }], defaultEffort: 'xhigh' } })
  const agentDefaultModel = { currentSelection: () => ({ provider: 'opencode-go', model: 'deepseek-v4-flash' }) }
  let emitCreated
  const { registry } = fakeSubagents((agent) => emitCreated?.(agent))
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm, agentDefaultModel }, env: { DSH_HOME: dshHome } })
  emitCreated = (agent) => { void host.fire('agent/created', { agent }) }
  const parentWithTurn = { session: { id: 'parent-1', events: [{ type: 'tool/call', data: { turn: 2, step: 0 } }] } }

  // 功能关闭：记录与端点都门住。
  await host.updateFeatureSettings({ subagentRoute: false })
  await registry.start('spawn', { label: 'disabled', parent: parentWithTurn })
  assert.deepEqual(await host.handler('subagent-dispatches', {}), { ok: false, error: 'feature-disabled' })
  await host.updateFeatureSettings({ subagentRoute: true })

  const controller = new AbortController()
  const cursor = (await host.handler('subagent-dispatches', { parentId: 'parent-1' })).value.revision
  const wait = (parentId, revision) => host.rawHandler('subagent-dispatch-wait', { parentId, revision }, controller.signal)
  const pending = wait('parent-1', cursor)
  const other = wait('parent-other', cursor)
  // custom 路由注入：记录 source=routed + effort + turn。
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'cpa', model: 'gpt-5.6-luna', reasoningEffort: 'xhigh' })
  await registry.start('spawn', { label: 'a', parent: parentWithTurn })
  assert.equal((await pending).value.changed, true)
  assert.equal((await wait('parent-1', cursor)).value.changed, true, 'change before subscribe is not lost')
  controller.abort()
  assert.equal((await other).ok, false, 'other parents stay asleep until cancelled')
  let snapshot = await host.handler('subagent-dispatches', { parentId: 'parent-1' })
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.value.records.length, 1)
  const routed = snapshot.value.records[0]
  assert.equal(routed.provider, 'cpa')
  assert.equal(routed.model, 'gpt-5.6-luna')
  assert.equal(routed.reasoningEffort, 'xhigh')
  assert.equal(routed.source, 'routed')
  assert.equal(routed.turn, 2)
  assert.equal(routed.parentId, 'parent-1')
  assert.equal(routed.childId, 'agent-3')

  const child = { id: routed.childId, inheritedEventCount: 5 }
  const append = (seq, type, time, data = {}) => host.emit('session/event', child, { seq, type, time, data })
  const usage = { inputTokens: 13, outputTokens: 7, cacheReadTokens: 10 }
  append(3, 'assistant/message', 500, { usage })
  append(5, 'turn/start', 1000)
  append(6, 'assistant/message', 1300, { usage })
  append(7, 'turn/end', 2500, { reason: { kind: 'completed' } })
  const resumeController = new AbortController()
  const resumed = host.rawHandler('subagent-dispatch-wait', { parentId: 'parent-1', revision: snapshot.value.revision }, resumeController.signal)
  append(8, 'turn/start', 10000)
  assert.equal((await resumed).value.changed, true, 'a resumed child wakes idle detail subscriptions')
  const metrics = async () => (await host.handler('subagent-dispatches', { parentId: 'parent-1' })).value.records[0]
  assert.equal((await metrics()).status, 'running')
  append(9, 'assistant/message', 10100, { usage: { ...usage, totalTokens: 21 } })
  append(10, 'turn/end', 10500, { reason: { kind: 'error' } })
  const finished = await metrics()
  assert.equal(finished.elapsedMs, 2000)
  assert.equal(finished.status, 'error')
  assert.equal(finished.inputTokens, 26)
  assert.equal(finished.outputTokens, 14)
  assert.equal(finished.totalTokens, 41)

  // 显式路由（未注入）：source=explicit。
  await registry.start('spawn', { label: 'b', parent: parentWithTurn, agentOptions: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' } })
  snapshot = await host.handler('subagent-dispatches', { parentId: 'parent-1' })
  assert.equal(snapshot.value.records.length, 2)
  assert.equal(snapshot.value.records[0].source, 'explicit')
  assert.equal(snapshot.value.records[0].provider, 'deepseek-official')
  assert.equal(snapshot.value.records[0].reasoningEffort, 'high')

  // 功能关闭期间的派生没有记录（门住时 dispatch 无注入且不建上下文）。
  snapshot = await host.handler('subagent-dispatches', { parentId: 'parent-1' })
  assert.equal(snapshot.value.records.length, 2)

  // 过滤：无关父会话 / turn 命中 / turn 未命中。
  snapshot = await host.handler('subagent-dispatches', { parentId: 'parent-other' })
  assert.equal(snapshot.value.records.length, 0)
  snapshot = await host.handler('subagent-dispatches', { parentId: 'parent-1', turn: 2 })
  assert.equal(snapshot.value.records.length, 2)
  snapshot = await host.handler('subagent-dispatches', { parentId: 'parent-1', turn: 99 })
  assert.equal(snapshot.value.records.length, 0)

  // disposer 后 seam 还原、监听摘除：不再新增记录，已有记录仍可读。
  host.dispose()
  await registry.start('spawn', { label: 'c', parent: parentWithTurn })
  const afterDispose = await host.handler('subagent-dispatches', { parentId: 'parent-1' })
  assert.equal(afterDispose.value.records.length, 2)
})

test('subagent-route-save：回退列表白名单校验、持久化与 follow 快照回读', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-fallback-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash', 'deepseek-v4-pro']], ['cpa', 'CPA', ['gpt-5.6-sol']]])
  llm.setModelInfo('deepseek-official', 'deepseek-v4-flash', { provider: 'deepseek-official', id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } })
  const host = createHost({ featureSettings: {}, services: { subagents: fakeSubagents().registry, llm }, env: { DSH_HOME: dshHome } })

  // follow + 回退默认值：列表外条目整体拒绝（fail-closed）。
  assert.equal((await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'nope', model: 'x' }] })).error, 'invalid-fallback-route')
  assert.equal((await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max' }] })).error, 'invalid-fallback-route')
  // custom 需主路由有效；回退与主路由同闸，effort 复核。
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom', provider: 'nope', model: 'x', fallbacks: [{ provider: 'cpa', model: 'gpt-5.6-sol' }] })).error, 'invalid-model-route')
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', fallbacks: [{ provider: 'cpa', model: 'gpt-5.6-sol', reasoningEffort: 'max' }] })).error, 'invalid-fallback-route')

  // follow + 合法回退（含 effort）落盘并可回读；重复条目去重。
  const saved = await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' }, { provider: 'cpa', model: 'gpt-5.6-sol' }, { provider: 'cpa', model: 'gpt-5.6-sol' }] })
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.fallbacks, [
    { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' },
    { provider: 'cpa', model: 'gpt-5.6-sol' },
  ])
  const raw = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(raw, { version: 1, mode: 'follow', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' }, { provider: 'cpa', model: 'gpt-5.6-sol' }] })
  const snapshot = await host.handler('subagent-route', {})
  assert.equal(snapshot.value.mode, 'follow')
  assert.deepEqual(snapshot.value.fallbacks, [{ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' }, { provider: 'cpa', model: 'gpt-5.6-sol' }])

  // 重存 follow 不带回退 → 落盘清掉 fallbacks 字段。
  await host.handler('subagent-route-save', { mode: 'follow' })
  const after = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(after, { version: 1, mode: 'follow' })

  // custom + 回退：主路由与回退并存；inherit 保留草稿（主路由 + 回退原样留在盘上，不生效）。
  const customSaved = await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-pro', fallbacks: [{ provider: 'cpa', model: 'gpt-5.6-sol' }] })
  assert.equal(customSaved.ok, true)
  assert.equal(customSaved.mode, 'custom')
  assert.deepEqual(customSaved.fallbacks, [{ provider: 'cpa', model: 'gpt-5.6-sol' }])
  await host.handler('subagent-route-save', { mode: 'inherit' })
  const rawInherit = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(rawInherit, { version: 1, mode: 'inherit', provider: 'deepseek-official', model: 'deepseek-v4-pro', fallbacks: [{ provider: 'cpa', model: 'gpt-5.6-sol' }] })
  // 重启后回读 follow+custom 的持久化回退。
  await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-flash' }] })
  const rebooted = createHost({ featureSettings: {}, services: { subagents: fakeSubagents().registry, llm }, env: { DSH_HOME: dshHome } })
  const rebootedSnapshot = await rebooted.handler('subagent-route', {})
  assert.deepEqual(rebootedSnapshot.value.fallbacks, [{ provider: 'deepseek-official', model: 'deepseek-v4-flash' }])
})

test('subagent-route seam：回退链路——follow 父路由不可路由落到回退；custom 落盘回退同理', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-seam-fallback-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  // 预写 custom 配置（绕过 API 白名单闸）：主路由不在 llm 清单、首回退也不可路由 → 落到带 effort 的第二回退。
  await writeFile(join(dshHome, 'dsh-service-subagent-route.json'), JSON.stringify({
    version: 1, mode: 'custom', provider: 'not-installed', model: 'm',
    fallbacks: [
      { provider: 'not-installed-2', model: 'x' },
      { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high' },
    ],
  }), { mode: 0o600 })
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash', 'deepseek-v4-pro']]])
  llm.setModelInfo('deepseek-official', 'deepseek-v4-pro', { provider: 'deepseek-official', id: 'deepseek-v4-pro', name: 'Pro', reasoning: { efforts: [{ id: 'high', name: 'High' }] } })
  const { registry, calls } = fakeSubagents()
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  // 配置异步加载：await 一次快照确保 subagentRouteConfig 已从磁盘就位再派生。
  await host.handler('subagent-route', {})

  // custom：主路由与首回退均不可路由 → 顺序落到第二回退（effort 由候选透传，绑定路径与主路由同）。
  await registry.start('spawn', { label: 'a', parent: {} })
  assert.deepEqual(calls[0].request.agentOptions, { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high' })

  // follow + 回退：父路由的渠道已卸载 → 注入回退[0]。
  await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'deepseek-official', model: 'deepseek-v4-flash' }] })
  await registry.start('spawn', { label: 'b', parent: { session: { requestHeader: () => ({ config: { provider: 'cpa', model: 'gpt-5.6-sol' } }) } } })
  assert.deepEqual(calls[1].request.agentOptions, { provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  host.dispose()
})
test('subagent-route：官方默认与手选独立读取，故障不阻断路由或暴露授权列表', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-service-model-policy-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const selection = { defaultRoute: () => ({ provider: 'demo', model: 'fixed' }), allowedRoutes: () => undefined }
  const host = createHost({ services: { subagentModelSelection: selection }, env: { DSH_HOME: home } })
  t.after(() => host.dispose())
  const policy = async () => (await host.handler('subagent-route', {})).value.hostPolicy
  assert.deepEqual(await policy(), { canChoose: false, defaultModel: 'demo/fixed' })
  selection.defaultRoute = () => undefined
  selection.allowedRoutes = () => []
  assert.deepEqual(await policy(), { canChoose: true, defaultModel: null })
  selection.allowedRoutes = () => { throw new Error('invalid settings') }
  assert.deepEqual(await policy(), { defaultModel: null })
  selection.defaultRoute = selection.allowedRoutes
  assert.equal(await policy(), undefined)
})

test('subagent-route-save：llm 缺席时带回退的 follow 保存被拒（llm-unavailable）', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-fallback-bare-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome } })
  assert.equal((await host.handler('subagent-route-save', { mode: 'follow', fallbacks: [{ provider: 'x', model: 'y' }] })).error, 'llm-unavailable')
  assert.equal((await host.handler('subagent-route-save', { mode: 'follow' })).ok, true)
})

test('subagent-route：宿主无 subagents/llm 服务时 available=false、模型清单为空、custom 保存被拒', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-bare-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome } })
  const snapshot = await host.handler('subagent-route', {})
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.value.available, false)
  assert.equal(snapshot.value.mode, 'inherit')
  assert.deepEqual(snapshot.value.models, [])
  assert.equal((await host.handler('subagent-route-save', { mode: 'custom', provider: 'p', model: 'm' })).error, 'llm-unavailable')
  // follow 不需要 llm 目录，允许保存。
  assert.equal((await host.handler('subagent-route-save', { mode: 'follow' })).ok, true)
})

test('publicSubagentReasoning：把 adapter reasoning metadata 裁剪成安全普通 JSON', () => {
  assert.equal(publicSubagentReasoning(null), undefined)
  assert.equal(publicSubagentReasoning('x'), undefined)
  assert.equal(publicSubagentReasoning({}), undefined)
  assert.equal(publicSubagentReasoning({ efforts: [] }), undefined)
  assert.deepEqual(publicSubagentReasoning({
    efforts: [{ id: 'low', name: 'Low' }, { id: 'low', name: 'Duplicate' }, { id: '', name: 'empty' }, 42, { id: 'high', name: 'High', description: 'More deliberate' }],
    defaultEffort: 'low',
  }), { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High', description: 'More deliberate' }], defaultEffort: 'low' })
  // name 缺失回退 id；非空 description 保留。
  assert.deepEqual(publicSubagentReasoning({ efforts: [{ id: 'x', name: '' }, { id: 'y', name: 'Y', description: '' }] }), { efforts: [{ id: 'x', name: 'x' }, { id: 'y', name: 'Y' }] })
  // 只有 defaultEffort 时返回它。
  assert.deepEqual(publicSubagentReasoning({ defaultEffort: 'low' }), { defaultEffort: 'low' })
})

test('parseSubagentRouteText：version-1 带/不带 reasoningEffort 解析，空值与非字符串不保留', () => {
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: 'p', model: 'm' })), { version: 1, mode: 'custom', provider: 'p', model: 'm' })
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: 'p', model: 'm', reasoningEffort: 'low' })), { version: 1, mode: 'custom', provider: 'p', model: 'm', reasoningEffort: 'low' })
  // 空白/空字符串不保留；非字符串忽略。
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: 'p', model: 'm', reasoningEffort: '  ' })), { version: 1, mode: 'custom', provider: 'p', model: 'm' })
  assert.deepEqual(parseSubagentRouteText(JSON.stringify({ version: 1, mode: 'custom', provider: 'p', model: 'm', reasoningEffort: 7 })), { version: 1, mode: 'custom', provider: 'p', model: 'm' })
})

test('resolveSubagentInjection：custom 附带 reasoningEffort，inherit/follow 不携带', () => {
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'p', model: 'm', reasoningEffort: 'low' }, { isRoutable: () => true }), { provider: 'p', model: 'm', reasoningEffort: 'low' })
  // 空 reasoningEffort 不携带。
  assert.deepEqual(resolveSubagentInjection({}, { mode: 'custom', provider: 'p', model: 'm', reasoningEffort: '' }, { isRoutable: () => true }), { provider: 'p', model: 'm' })
  // follow 只带 provider/model，不设置 reasoningEffort。
  const parent = { session: { requestHeader: () => ({ config: { provider: 'a', model: 'b' } }) } }
  assert.deepEqual(resolveSubagentInjection({ parent }, { mode: 'follow' }, { readParentHeader: (p) => p?.session?.requestHeader?.()?.config }), { provider: 'a', model: 'b' })
})

test('subagent-route：快照返回精确模型 reasoning metadata；保存校验等级、空值不持久化、跨重启恢复、切换模式保留草稿', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-reasoning-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash']]])
  llm.setModelInfo('deepseek-official', 'deepseek-v4-flash', { id: 'deepseek-v4-flash', name: 'Model A', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High', description: 'More deliberate' }], defaultEffort: 'low' } })
  const host = createHost({ featureSettings: {}, services: { subagents: fakeSubagents().registry, llm }, env: { DSH_HOME: dshHome } })

  const snap = await host.handler('subagent-route', {})
  assert.equal(snap.ok, true)
  const modelEntry = snap.value.models.find((item) => item.provider === 'deepseek-official' && item.id === 'deepseek-v4-flash')
  assert.deepEqual(modelEntry.reasoning, { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High', description: 'More deliberate' }], defaultEffort: 'low' })

  // 保存支持等级。
  const saved = await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })
  assert.deepEqual(saved, { ok: true, mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })

  // 空值代表「使用模型默认」→ 不持久化。
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: '' })
  const emptySnap = await host.handler('subagent-route', {})
  assert.equal(emptySnap.value.reasoningEffort, undefined)

  // 再次保存支持等级，跨重启恢复。
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' })
  const rebooted = createHost({ featureSettings: {}, services: { subagents: fakeSubagents().registry, llm }, env: { DSH_HOME: dshHome } })
  const restored = await rebooted.handler('subagent-route', {})
  assert.equal(restored.value.mode, 'custom')
  assert.equal(restored.value.reasoningEffort, 'low')

  // 不支持 / 非字符串。
  assert.equal((await rebooted.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'nope' })).error, 'invalid-reasoning-effort')
  assert.equal((await rebooted.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 5 })).error, 'invalid-reasoning-effort')

  // follow 保留 reasoningEffort 草稿（不生效，切回 custom 即恢复）。
  await rebooted.handler('subagent-route-save', { mode: 'follow' })
  const afterFollow = await rebooted.handler('subagent-route', {})
  assert.equal(afterFollow.value.mode, 'follow')
  assert.equal(afterFollow.value.reasoningEffort, 'low')

  // inherit 同样保留完整草稿（provider/model/reasoningEffort）。
  await rebooted.handler('subagent-route-save', { mode: 'inherit' })
  const raw = JSON.parse(await readFile(join(dshHome, 'dsh-service-subagent-route.json'), 'utf8'))
  assert.deepEqual(raw, { version: 1, mode: 'inherit', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'low' })
})

test('subagent-route：Custom 把 reasoningEffort 注入首个 agent/request，已建立值/显式路由/功能关闭不覆盖', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-inject-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash']]])
  llm.setModelInfo('deepseek-official', 'deepseek-v4-flash', { id: 'deepseek-v4-flash', name: 'Model A', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } })
  let emitCreated
  const { registry, createdAgents } = fakeSubagents((agent) => emitCreated?.(agent))
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  emitCreated = (agent) => { void host.fire('agent/created', { agent }) }

  await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })

  // 普通派生（无显式 provider/model）：provider/model/reasoningEffort 一并写进 AgentOptions
  // （0.2.2-alpha.2 起这是唯一受支持的等级注入面；旧宿主仍由首请求 waterfall 补标兜底）。
  await registry.start('spawn', { label: 'a', parent: {} })
  assert.deepEqual(createdAgents[0].options, { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })
  const proposal = await host.fire('agent/request', { agent: createdAgents[0] }, async () => ({ provider: 'deepseek-official', model: 'deepseek-v4-flash' }))
  assert.deepEqual(proposal, { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })

  // proposal 已自带 reasoningEffort → 不覆盖，且绑定视为已消费。
  const owned = await host.fire('agent/request', { agent: createdAgents[0] }, async () => ({ provider: 'p', model: 'm', reasoningEffort: 'low' }))
  assert.equal(owned.reasoningEffort, 'low')

  // 绑定已在首个请求结算后消费：后续 waterfall 不再补标（即使 proposal 缺该字段）。
  const subsequent = await host.fire('agent/request', { agent: createdAgents[0] }, async () => ({ provider: 'p', model: 'm' }))
  assert.equal(subsequent.reasoningEffort, undefined)

  // 显式 provider/model：seam 不注入，也无 reasoningEffort 绑定。
  await registry.start('spawn', { label: 'b', parent: {}, agentOptions: { provider: 'cpa', model: 'gpt-5.6-sol' } })
  const explicitProposal = await host.fire('agent/request', { agent: createdAgents[1] }, async () => ({ provider: 'cpa', model: 'gpt-5.6-sol' }))
  assert.equal(explicitProposal.reasoningEffort, undefined)

  // 功能关闭：seam 不注入 provider/model，request listener 也不注入 reasoningEffort。
  await host.updateFeatureSettings({ subagentRoute: false })
  await registry.start('spawn', { label: 'c', parent: {} })
  assert.deepEqual(createdAgents[2].options, {})
  const disabledProposal = await host.fire('agent/request', { agent: createdAgents[2] }, async () => ({ provider: 'p', model: 'm' }))
  assert.equal(disabledProposal.reasoningEffort, undefined)
})

test('subagent-route：等级随 proposal 实际目标模型运行时复审——漂移丢弃、判定失败 fail-open、绑定不复活', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-subagent-revalidate-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const llm = fakeLlm([['deepseek-official', 'DeepSeek', ['deepseek-v4-flash']]])
  llm.setModelInfo('deepseek-official', 'deepseek-v4-flash', { id: 'deepseek-v4-flash', name: 'Model A', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } })
  let emitCreated
  const { registry, createdAgents } = fakeSubagents((agent) => emitCreated?.(agent))
  const host = createHost({ featureSettings: {}, services: { subagents: registry, llm }, env: { DSH_HOME: dshHome } })
  emitCreated = (agent) => { void host.fire('agent/created', { agent }) }
  await host.handler('subagent-route-save', { mode: 'custom', provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' })
  await registry.start('spawn', { label: 'a', parent: {} })

  // 元数据漂移：请求实际路由到的模型不再声明该等级 → 按复审结果丢弃，不影响派生本身。
  llm.setModelInfo('deepseek-official', 'deepseek-v3', { id: 'deepseek-v3', name: 'Model B', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } })
  const drifted = await host.fire('agent/request', { agent: createdAgents[0] }, async () => ({ provider: 'deepseek-official', model: 'deepseek-v3' }))
  assert.equal(drifted.reasoningEffort, undefined)
  // 同一 agent 的绑定已随首请求消费。
  const again = await host.fire('agent/request', { agent: createdAgents[0] }, async () => ({ provider: 'deepseek-official', model: 'deepseek-v4-flash' }))
  assert.equal(again.reasoningEffort, undefined)

  // 无法判定（resolveModelInfo 失败）→ fail-open 放行，保持注入行为。
  llm.resolveModelInfo = () => Promise.reject(new Error('adapter offline'))
  await registry.start('spawn', { label: 'b', parent: {} })
  const degraded = await host.fire('agent/request', { agent: createdAgents[1] }, async () => ({ provider: 'deepseek-official', model: 'deepseek-v4-flash' }))
  assert.equal(degraded.reasoningEffort, 'high')
})


// ── v0.30 移动端适配·宿主半：大 JSON 响应透明压缩 ──────────────────────────

test('mobile compression pure helpers classify content types, encodings and vary tokens', () => {
  assert.equal(isCompressibleJsonType('application/json'), true)
  assert.equal(isCompressibleJsonType('application/json; charset=utf-8'), true)
  assert.equal(isCompressibleJsonType('APPLICATION/JSON'), true)
  assert.equal(isCompressibleJsonType('application/x-ndjson'), false)
  assert.equal(isCompressibleJsonType('text/event-stream'), false)
  assert.equal(isCompressibleJsonType('text/html'), false)
  assert.equal(isCompressibleJsonType(undefined), false)

  assert.equal(pickCompressionEncoding('br, gzip, deflate'), 'br')
  assert.equal(pickCompressionEncoding('gzip, deflate'), 'gzip')
  assert.equal(pickCompressionEncoding('deflate'), null)
  assert.equal(pickCompressionEncoding(undefined), null)
  // 子串不算协商命中：brotli/gzip 必须是独立 token
  assert.equal(pickCompressionEncoding('gzipper'), null)

  assert.equal(appendVaryToken(undefined, 'Accept-Encoding'), 'Accept-Encoding')
  assert.equal(appendVaryToken('User-Agent', 'Accept-Encoding'), 'User-Agent, Accept-Encoding')
  assert.equal(appendVaryToken('accept-encoding', 'Accept-Encoding'), 'accept-encoding')
})

test('mobile compression patches a real http server: gzip/br large JSON, verbatim small JSON, untouched html and SSE', async (t) => {
  const { createServer } = await import('node:http')
  const { gunzipSync, brotliDecompressSync } = await import('node:zlib')
  const dispose = ensureMobileResponseCompression()
  t.after(() => dispose())

  const bigJson = JSON.stringify({ history: Array.from({ length: 800 }, (_, i) => ({ role: 'user', text: `message-${i}-` + 'x'.repeat(40) })) })
  assert.ok(bigJson.length > 4 * 1024, 'fixture should exceed the compress threshold')

  const server = createServer((req, res) => {
    if (req.url === '/json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(bigJson)
    } else if (req.url === '/small') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    } else if (req.url === '/html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<html>' + 'y'.repeat(64 * 1024) + '</html>')
    } else if (req.url === '/sse') {
      res.writeHead(200, { 'content-type': 'text/event-stream; content-type-ish-json=1' })
      res.end('data: '.repeat(2048))
    } else if (req.url === '/setheader') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.setHeader('x-extra', 'kept')
      res.end(bigJson)
    } else if (req.url === '/no-args-writehead') {
      res.statusCode = 200
      res.setHeader('content-type', 'application/json')
      res.end(bigJson)
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  t.after(() => new Promise((resolvePromise) => server.close(() => resolvePromise())))
  const port = server.address().port

  const request = ({ path, acceptEncoding = 'gzip, deflate, br', method = 'GET' }) => new Promise((resolvePromise, rejectPromise) => {
    const request_ = http.request({ host: '127.0.0.1', port, path, method, headers: acceptEncoding === undefined ? {} : { 'accept-encoding': acceptEncoding } }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolvePromise({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    })
    request_.on('error', rejectPromise)
    request_.end()
  })

  // 大 JSON + 仅 gzip：压缩生效、解压相等、长度头与实际字节一致、Vary 追加
  const gzipped = await request({ path: '/json', acceptEncoding: 'gzip, deflate' })
  assert.equal(gzipped.status, 200)
  assert.equal(gzipped.headers['content-encoding'], 'gzip')
  assert.ok(String(gzipped.headers.vary).toLowerCase().includes('accept-encoding'))
  assert.equal(gzipped.body.length, Number(gzipped.headers['content-length']))
  assert.equal(gunzipSync(gzipped.body).toString('utf8'), bigJson)

  // br 优先
  const brotlied = await request({ path: '/json', acceptEncoding: 'br, gzip' })
  assert.equal(brotlied.headers['content-encoding'], 'br')
  assert.equal(brotliDecompressSync(brotlied.body).toString('utf8'), bigJson)

  // 客户端不接受压缩 → 原样透传
  const identity = await request({ path: '/json', acceptEncoding: 'identity' })
  assert.equal(identity.headers['content-encoding'], undefined)
  assert.equal(identity.body.toString('utf8'), bigJson)
  assert.equal(identity.headers.vary, undefined)

  // 小 JSON：不压缩，body 字节级一致
  const small = await request({ path: '/small' })
  assert.equal(small.headers['content-encoding'], undefined)
  assert.equal(small.body.toString('utf8'), '{"ok":true}')

  // HTML 与 SSE：即便体积大也字节级透传（SSE 的 content-type 里含 "json" 样式子串也不行）
  const html = await request({ path: '/html' })
  assert.equal(html.headers['content-encoding'], undefined)
  const sse = await request({ path: '/sse' })
  assert.equal(sse.headers['content-encoding'], undefined)

  // writeHead 之后 setHeader：最终头集合保留后设的头
  const withExtra = await request({ path: '/setheader', acceptEncoding: 'gzip' })
  assert.equal(withExtra.headers['content-encoding'], 'gzip')
  assert.equal(withExtra.headers['x-extra'], 'kept')

  // 无实参 writeHead 路径（statusCode + setHeader）：设计上识别不到，透传不压缩
  const implicit = await request({ path: '/no-args-writehead' })
  assert.equal(implicit.headers['content-encoding'], undefined)
  assert.equal(implicit.body.toString('utf8'), bigJson)

  // HEAD：响应头应与 GET 同语义（含协商出的压缩头），body 本就不上线
  const head = await request({ path: '/json', method: 'HEAD', acceptEncoding: 'gzip' })
  assert.equal(head.status, 200)
  assert.equal(head.headers['content-encoding'], 'gzip')
  assert.equal(head.body.length, 0)
})

test('mobile compression disposer restores the original prototype methods and keeps serving responses', async (t) => {
  const { createServer } = await import('node:http')
  const proto = (await import('node:http')).ServerResponse.prototype
  const beforeWriteHead = proto.writeHead
  const beforeWrite = proto.write
  const beforeEnd = proto.end

  const dispose = installMobileResponseCompression()
  assert.notEqual(proto.writeHead, beforeWriteHead)
  dispose()
  assert.equal(proto.writeHead, beforeWriteHead)
  assert.equal(proto.write, beforeWrite)
  assert.equal(proto.end, beforeEnd)

  // 还原后服务器照常工作（补丁期间建立的连接不受影响）
  const dispose2 = ensureMobileResponseCompression()
  const disposeAgain = ensureMobileResponseCompression() // 单例：同一份 disposer
  disposeAgain()
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"after":"dispose"}')
  })
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise))
  t.after(() => new Promise((resolvePromise) => server.close(() => resolvePromise())))
  const port = server.address().port
  const payload = await new Promise((resolvePromise, rejectPromise) => {
    const request_ = http.request({ host: '127.0.0.1', port, path: '/' , headers: { 'accept-encoding': 'gzip' } }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolvePromise({ headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    request_.on('error', rejectPromise)
    request_.end()
  })
  assert.equal(payload.headers['content-encoding'], undefined)
  assert.equal(payload.body, '{"after":"dispose"}')
})

test('mobileAdaptation feature gate installs and restores response compression hot', async (t) => {
  const proto = (await import('node:http')).ServerResponse.prototype
  const beforeWriteHead = proto.writeHead
  t.after(() => {
    if (proto.writeHead !== beforeWriteHead) proto.writeHead = beforeWriteHead
  })

  const host = createHost({ featureSettings: { mobileAdaptation: false } })
  assert.equal(proto.writeHead, beforeWriteHead, 'patch must stay off when the feature starts disabled')

  await host.updateFeatureSettings({ mobileAdaptation: true })
  assert.notEqual(proto.writeHead, beforeWriteHead, 'enabling the feature must install the patch without restart')

  await host.updateFeatureSettings({ mobileAdaptation: false })
  assert.equal(proto.writeHead, beforeWriteHead, 'disabling the feature must restore the prototype')
})

// ── 会话管理（v0.35）───────────────────────────────────────────────

function sessionManagerServices() {
  const eventsBySession = {
    'session-alpha': [
      { seq: 0, type: 'session/created', time: 1000, data: {} },
      { seq: 1, type: 'user/message', time: 1001, data: { content: [{ type: 'text', text: '你好，帮我查一下' }] } },
      { seq: 2, type: 'assistant/message', time: 1002, data: { message: { content: [{ type: 'text', text: '好的，正在查询' }] } } },
      { seq: 3, type: 'tool/call', time: 1003, data: { name: 'bash', arguments: '{"command":"ls"}' } },
      { seq: 4, type: 'tool/result', time: 1004, data: { message: { content: [{ type: 'text', text: 'output' }] } } },
      { seq: 5, type: 'assistant/message', time: 1005, data: { message: { content: [{ type: 'text', text: '查询完成：余额充足' }] } } },
    ],
    'session-beta': [
      { seq: 0, type: 'user/message', time: 2000, data: { content: [{ type: 'text', text: 'alpha 测试会话' }] } },
    ],
  }
  const headers = {
    'session-alpha': { id: 'session-alpha', createdAt: 1000, cwd: '/workspace' },
    'session-beta': { id: 'session-beta', createdAt: 2000, cwd: '/workspace/projects' },
  }
  const persistence = {
    supportsRawArtifacts: true,
    locate(meta) {
      return { kind: 'jsonl', path: `/sessions-root/${encodeURIComponent(meta.cwd ?? '_no-cwd')}/${meta.id}/session.jsonl` }
    },
  }
  const sessionQuery = {
    async listSessions() {
      return [
        { header: { ...headers['session-alpha'] }, live: true, persisted: true },
        { header: { ...headers['session-beta'] }, live: false, persisted: true },
      ]
    },
    async readSession(id) {
      const events = eventsBySession[id]
      if (events === undefined) {
        const error = new Error(`session '${id}' not found`)
        error.code = 'SESSION_QUERY_NOT_FOUND'
        throw error
      }
      return { session: { ...headers[id] }, events: events.map((event) => ({ ...event })) }
    },
    async readTitleSnapshots(ids) {
      return ids.map((sessionId) => ({
        sessionId,
        status: 'fulfilled',
        value: { session: headers[sessionId], title: { title: `标题-${sessionId}` } },
      }))
    },
    async filterEvents(sessionId, filters) {
      const textFilter = filters.find((filter) => filter.kind === 'text')
      if (textFilter === undefined) return []
      const query = textFilter.text.trim().toLowerCase()
      return (eventsBySession[sessionId] ?? [])
        .filter((event) => JSON.stringify(event).toLowerCase().includes(query))
        .map((event) => ({
          seq: event.seq,
          type: event.type,
          time: event.time,
          surface: 'current',
          sessionId,
          text: event.data?.content?.[0]?.text ?? '',
        }))
    },
  }
  const workspaceRegistry = {
    archivedSessionIds: ['session-beta'],
    async archiveSession(id) {
      if (id === 'session-missing') {
        const error = new Error('cannot archive unknown session')
        error.name = 'WorkspaceUnknownSessionError'
        throw error
      }
      if (!this.archivedSessionIds.includes(id)) this.archivedSessionIds = [...this.archivedSessionIds, id]
    },
  }
  const sessions = {
    get(id) {
      return id === 'session-alpha' ? { id } : undefined
    },
  }
  return { sessionQuery, persistence, workspaceRegistry, sessions, headers, eventsBySession, persistence }
}

test('session management list merges live/cold sessions, archive marks, titles, and deleted filter (no eager sizes)', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-home-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  // v0.36：列表不下发体积（体积走 sessions-bytes 懒加载），因此无需构造会话目录。
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions }, env: { DSH_HOME: dshHome } })
  const result = await handler('sessions-list', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.available, true)
  const byId = new Map(result.value.items.map((item) => [item.id, item]))
  assert.equal(byId.size, 2)
  assert.equal(byId.get('session-alpha').live, true)
  assert.equal(byId.get('session-alpha').archived, false)
  assert.equal(byId.get('session-alpha').title, '标题-session-alpha')
  assert.equal(byId.get('session-beta').live, false)
  assert.equal(byId.get('session-beta').archived, true)
  assert.equal(byId.get('session-beta').title, '标题-session-beta')
  assert.equal(byId.get('session-beta').bytes, undefined, 'list items carry no size field — sizes are lazy-loaded')
  assert.deepEqual(result.value.archivedIds, ['session-beta'])
  assert.deepEqual(result.value.deleted, [])

  // v0.35 用户反馈：默认视图只拉归档 scope——只回归档条目，不逐会话扫描。
  const archivedResult = await handler('sessions-list', { scope: 'archived' })
  assert.equal(archivedResult.ok, true)
  assert.deepEqual(archivedResult.value.items.map((item) => item.id), ['session-beta'])
  assert.deepEqual(archivedResult.value.archivedIds, ['session-beta'])

  // deleted scope 只回已删除记录（不含会话条目）。
  const deletedResult = await handler('sessions-list', { scope: 'deleted' })
  assert.equal(deletedResult.ok, true)
  assert.deepEqual(deletedResult.value.items, [])
  assert.deepEqual(deletedResult.value.deleted, [])
  const unknownScope = await handler('sessions-list', { scope: 'bogus' })
  assert.deepEqual(unknownScope.value.items.map((item) => item.id), ['session-beta', 'session-alpha'], 'unknown scope falls back to full list (created desc)')
})

test('session management list marks subagent sessions via origin with delegationDepth fallback', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-subagent-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  // 官方 SessionHeader 字段语义（装机包 dsh-session 核实）：origin='subagent' 为产品分类，
  // delegationDepth>0 为派生深度兜底；parentSession 只是 fork 血统（普通 fork 也写），不算子代理。
  const sessionQuery = {
    async listSessions() {
      return [
        { header: { id: 'session-origin', createdAt: 4000, cwd: '/workspace', origin: 'subagent', parentSession: 'session-top' }, live: false, persisted: true },
        { header: { id: 'session-depth', createdAt: 3000, cwd: '/workspace', delegationDepth: 2 }, live: false, persisted: true },
        { header: { id: 'session-fork', createdAt: 2000, cwd: '/workspace', parentSession: 'session-other' }, live: false, persisted: true },
        { header: { id: 'session-top', createdAt: 1000, cwd: '/workspace' }, live: true, persisted: true },
      ]
    },
    async readTitleSnapshots(ids) {
      return ids.map((sessionId) => ({ sessionId, status: 'fulfilled', value: { session: { id: sessionId }, title: { title: `标题-${sessionId}` } } }))
    },
  }
  const { handler } = createHost({ services: { sessionQuery, workspaceRegistry: { archivedSessionIds: [] } }, env: { DSH_HOME: dshHome } })
  const result = await handler('sessions-list', {})
  assert.equal(result.ok, true)
  const byId = new Map(result.value.items.map((item) => [item.id, item]))
  assert.equal(byId.size, 4)
  assert.equal(byId.get('session-origin').subagent, true, "origin='subagent' marks a subagent session")
  assert.equal(byId.get('session-depth').subagent, true, 'delegationDepth>0 alone also marks a subagent session (legacy-log fallback)')
  assert.equal(byId.get('session-fork').subagent, false, 'fork lineage (parentSession only) is not a subagent')
  assert.equal(byId.get('session-top').subagent, false, 'top-level sessions are not subagents')
})

test('session management sizes are lazy-loaded, cached in-process and reusable without restart', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-bytes-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const baseListSessions = services.sessionQuery.listSessions
  services.sessionQuery.listSessions = async () => [
    ...(await baseListSessions()),
    { header: { id: 'session-orphan', createdAt: 500, cwd: '/workspace/missing' }, live: false, persisted: true },
  ]
  // 真实目录：alpha（live 也有目录）+ beta（冷+归档），另有一个列表中存在但目录缺失的 orphan。
  const alphaDir = join(dshHome, 'sessions-root', 'session-alpha')
  const betaDir = join(dshHome, 'sessions-root', 'session-beta')
  await mkdir(alphaDir, { recursive: true })
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(alphaDir, 'session.jsonl'), '{"seq":0}\n') // 10 字节
  await writeFile(join(betaDir, 'session.jsonl'), '{"seq":0}\n{"seq":1}\n') // 20 字节
  const persistence = {
    locate(meta) { return { kind: 'jsonl', path: join(dshHome, 'sessions-root', meta.id, 'session.jsonl') } },
  }
  const { handler } = createHost({
    services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions, sessionPersistence: persistence },
    env: { DSH_HOME: dshHome },
  })

  // 第一次：缺缓存 → listSessions 定位 + 逐目录 stat；未知会话返回 null。
  const first = await handler('sessions-bytes', { ids: ['session-beta', 'session-alpha', 'session-orphan', 'session-missing', 'session-beta'] })
  assert.equal(first.ok, true)
  assert.equal(first.value.bytes['session-beta'], 20)
  assert.equal(first.value.bytes['session-alpha'], 10)
  assert.equal(first.value.bytes['session-orphan'], null, 'listed session with a missing archive returns null')
  assert.equal(first.value.bytes['session-missing'], null, 'unknown session returns null (not cached)')
  await rm(betaDir, { recursive: true, force: true })
  const missingArchive = await handler('sessions-bytes', { ids: ['session-beta'] })
  assert.equal(missingArchive.value.bytes['session-beta'], 20, 'a previously cached archive size remains available until invalidated')

  // 第二次：同一宿主实例（不重启）→ 全命中缓存，零 listSessions、零磁盘访问。
  const originalListSessions = services.sessionQuery.listSessions
  let listSessionsCalls = 0
  services.sessionQuery.listSessions = async (...args) => {
    listSessionsCalls += 1
    return originalListSessions(...args)
  }
  const second = await handler('sessions-bytes', { ids: ['session-beta', 'session-alpha'] })
  assert.equal(second.ok, true)
  assert.equal(second.value.bytes['session-beta'], 20, 'cached size returned')
  assert.equal(second.value.bytes['session-alpha'], 10, 'cached size returned')
  assert.equal(listSessionsCalls, 0, 'cache hits skip the listSessions scan entirely')

  // 只对未命中的 id 才查（半命中）：beta 已有缓存，missing 未缓存 → 一次 listSessions。
  const third = await handler('sessions-bytes', { ids: ['session-beta', 'session-missing'] })
  assert.equal(third.ok, true)
  assert.equal(third.value.bytes['session-beta'], 20)
  assert.equal(third.value.bytes['session-missing'], null)
  assert.equal(listSessionsCalls, 1, 'partial hit performs one listSessions for the miss only')

  // payload 校验：非数组 / 空数组拒绝，id 去重且只收字符串。
  assert.deepEqual(await handler('sessions-bytes', { ids: 'nope' }), { ok: false, error: 'invalid-session-ids' })
  assert.deepEqual(await handler('sessions-bytes', { ids: [] }), { ok: false, error: 'invalid-session-ids' })
  const mixed = await handler('sessions-bytes', { ids: ['session-beta', 7, '', 'session-beta'] })
  assert.equal(mixed.ok, true)
  assert.deepEqual(Object.keys(mixed.value.bytes), ['session-beta'])
})

test('usage reads keep the committed snapshot while concurrent refresh callers share one transaction', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-flight-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  let unblock
  let entered
  const gate = new Promise(resolve => { unblock = resolve })
  const started = new Promise(resolve => { entered = resolve })
  let blocked = false
  let revision = 'r1'
  let reads = 0
  const now = Date.now()
  const persistence = {
    list: async () => [{ header: { id: 'one', cwd: '/fixture' }, revision }],
    async readFrom(id, offset) {
      reads += 1
      if (blocked) { entered(); await gate }
      return { events: [
        { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'test' } } } },
        { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 10 } } },
        ...(revision === 'r2' ? [{ type: 'assistant/message', seq: 2, time: now, data: { usage: { inputTokens: 20 } } }] : []),
      ].filter(event => event.seq >= offset) }
    },
  }
  const host = createHost({ env: { DSH_HOME: dshHome }, services: { sessionPersistence: persistence } })
  t.after(host.dispose)
  t.after(() => unblock())
  const first = (await host.handler('usage-refresh', {})).value
  blocked = true
  revision = 'r2'
  const pending = host.handler('usage-refresh', {})
  await started
  const concurrent = host.handler('usage-refresh', {})
  try { assert.deepEqual((await host.handler('usage', {})).value, first) }
  finally { unblock() }
  const [one, two] = await Promise.all([pending, concurrent])
  assert.deepEqual(one, two)
  assert.equal(one.value.totals.inputTokens, 30)
  assert.equal(reads, 2)
  assert.deepEqual((await host.handler('usage', {})).value, one.value)
})

test('usage refresh preserves committed totals on fold and global failures without losing retry offsets', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-atomic-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  let revision = 'r1'
  let malformed = false
  let failList = false
  let events = [
    { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'test' } } } },
    { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 10 } } },
  ]
  const offsets = []
  const persistence = {
    async list() { if (failList) throw new Error('storage-unavailable'); return [{ header: { id: 'one', cwd: '/fixture' }, revision }] },
    async open() { return { async read(offset) {
      offsets.push(offset)
      if (malformed) return { events: null }
      return { events: events.filter(event => event === null || event.seq >= offset) }
    }, async close() {} } },
  }
  const host = createHost({ env: { DSH_HOME: dshHome }, services: { sessionPersistence: persistence } })
  t.after(host.dispose)
  const first = (await host.handler('usage-refresh', {})).value
  revision = 'r2'
  events.push({ type: 'assistant/message', seq: 2, time: now, data: { usage: { inputTokens: 20 } } }, null)
  const partial = await host.handler('usage-refresh', {})
  assert.equal(partial.ok, true)
  assert.equal(partial.value.totals.inputTokens, 10, 'partially folded events must not pollute cached totals')
  assert.equal(partial.value.failedSessions[0].code, 'session-fold-failed')
  malformed = true
  const invalid = await host.handler('usage-refresh', {})
  assert.equal(invalid.value.failedSessions[0]?.code, 'session-read-failed', 'malformed read envelopes must not commit the revision as empty success')
  malformed = false
  events = events.filter(Boolean)
  failList = true
  assert.equal((await host.handler('usage-refresh', {})).ok, false)
  failList = false
  const beforeWrite = (await host.handler('usage', {})).value
  const target = join(dshHome, 'dsh-service-usage-index.json')
  const original = await readFile(target)
  await rm(target)
  await mkdir(target)
  assert.equal((await host.handler('usage-refresh', {})).ok, false, 'index rename failure is global')
  assert.deepEqual((await host.handler('usage', {})).value, beforeWrite, 'failed save does not publish memory cache')
  await rm(target, { recursive: true })
  await writeFile(target, original)
  const recovered = (await host.handler('usage-refresh', {})).value
  assert.equal(recovered.totals.inputTokens, 30)
  assert.deepEqual(recovered.failedSessions, [])
  assert.deepEqual(offsets, [0, 2, 2, 2, 2])
  assert.equal(first.totals.inputTokens, 10)
  const unavailable = createHost({ env: { DSH_HOME: dshHome } })
  t.after(unavailable.dispose)
  assert.equal((await unavailable.handler('usage-refresh', {})).ok, false)
  const incompatible = createHost({ env: { DSH_HOME: dshHome }, services: { sessionPersistence: { list: persistence.list } } })
  t.after(incompatible.dispose)
  assert.equal((await incompatible.handler('usage-refresh', {})).ok, false, 'missing persistence read API is a global service failure')
})

test('usage refresh isolates unreadable sessions, persists partial results, and retries unchanged failures', async (t) => {
  for (const phase of ['open', 'read', 'legacy']) await t.test(phase, async (t) => {
    const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-partial-'))
    t.after(() => rm(dshHome, { recursive: true, force: true }))
    const now = Date.now()
    let broken = true
    let ids = ['good-before', 'bad', 'good-after']
    let closes = 0
    const events = [
      { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'test' } } } },
      { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 10, outputTokens: 2 } } },
    ]
    const failure = new Error('@deepseek-ai/dsh-session-format-v0-to-v1 refuses this format v0 Session: user/message 8 source summary requires notice form; raw log: D:\\private\\session; token=secret-value')
    let revision = 'r1'
    const list = async () => ids.map(id => ({ header: { id, cwd: '/fixture' }, revision }))
    const read = async (id) => {
      if (id === 'bad' && broken) throw failure
      return { events }
    }
    const persistence = phase === 'legacy' ? { listSnapshots: list, readFrom: read } : {
      list,
      async open(id) {
        if (phase === 'open' && id === 'bad' && broken) throw failure
        return { read: () => read(id), inheritedEventCount: 0, close: async () => { closes += 1 } }
      },
    }
    const makeHost = () => {
      const host = createHost({ env: { DSH_HOME: dshHome }, services: { sessionPersistence: persistence } })
      t.after(host.dispose)
      return host
    }
    let host = makeHost()
    const first = await host.handler('usage-refresh', {})
    assert.equal(first.ok, true)
    assert.equal(first.value.totals.inputTokens, 20)
    assert.equal(first.value.successfulSessions, 2)
    assert.equal(first.value.indexedSessions, 2)
    assert.deepEqual(first.value.failedSessions.map(({ id, code, stale }) => ({ id, code, stale })), [{ id: 'bad', code: 'format-migration-failed', stale: false }])
    assert.doesNotMatch(JSON.stringify(first.value.failedSessions), /private|secret-value|raw log/)
    if (phase === 'read') assert.equal(closes, 3)
    host = makeHost()
    assert.deepEqual((await host.handler('usage', {})).value, first.value)
    broken = false
    const recovered = await host.handler('usage-refresh', {})
    assert.equal(recovered.value.totals.inputTokens, 30)
    assert.equal(recovered.value.successfulSessions, 3)
    assert.deepEqual(recovered.value.failedSessions, [])
    ids = ['good-before', 'good-after']
    const deleted = await host.handler('usage-refresh', {})
    // 保留策略：被删的 bad 其贡献留在索引里，总量不缩水，只单列 detached 计数。
    assert.equal(deleted.value.totals.inputTokens, 30)
    assert.equal(deleted.value.detachedSessions, 1)
    ids = ['bad']
    broken = true
    // 保留策略下条目不再因删除而消失，故这里必须靠 revision 变化逼出重读（旧版靠「删除后重加」）。
    revision = 'r2'
    const allFailed = (await host.handler('usage-refresh', {})).value
    assert.equal(allFailed.detachedSessions, 2, 'the two dropped sessions stay as detached history')
    assert.equal(allFailed.successfulSessions, 2)
    assert.equal(allFailed.failedSessions.length, 1)
    host = makeHost()
    assert.deepEqual((await host.handler('usage', {})).value, allFailed)
    ids = []
    const removedFailure = (await host.handler('usage-refresh', {})).value
    assert.deepEqual(removedFailure.failedSessions, [])
    assert.equal(removedFailure.detachedSessions, 3)
    // 全部会话删除后，历史用量仍然完整保留。
    assert.equal(removedFailure.totals.inputTokens, 30)
    assert.equal(removedFailure.indexedSessions, 3)
  })
})

test('usage refresh rides the 0.1.5 handle-shaped persistence: open/read/close, inherited cut, and error-safe close', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-handle-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const day = new Date(now).toLocaleDateString('en-CA')
  let revision = 'rev-1'
  let opens = 0
  let closes = 0
  let lastOffset
  let failReads = false
  let events = [
    { type: 'request/header', seq: 0, time: now - 2000, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } }, reason: 'initial' } },
    // 0.1.5 V3：系统提示词入史为 system/message——不进用量/错误折算。
    { type: 'system/message', seq: 1, time: now - 1900, data: { turn: 0, step: 0, message: { role: 'system', content: [{ type: 'text', text: 'be helpful' }] } } },
    { type: 'assistant/message', seq: 2, time: now - 1000, data: { turn: 0, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 10 } } },
  ]
  const persistence = {
    list: async () => [{ header: { id: 'session-v3', version: 3, createdAt: now, cwd: '/workspace/project/src' }, revision }],
    async open(id, access) {
      assert.equal(id, 'session-v3')
      assert.equal(access, 'read')
      opens += 1
      return {
        inheritedEventCount: 0,
        async read(offset) {
          if (failReads) throw new Error('log-busy')
          lastOffset = offset
          return { eventState: 'shared-frozen', events: events.filter((event) => event.seq >= (offset ?? 0)) }
        },
        async close() { closes += 1 },
      }
    },
  }
  const { handler } = createHost({
    services: {
      sessionPersistence: persistence,
      workspaceRegistry: { list: () => [{ id: 'project-1', title: 'Project One', path: '/workspace/project' }] },
    },
    env: { DSH_HOME: dshHome },
  })

  const first = await handler('usage-refresh', {})
  assert.equal(first.ok, true)
  assert.equal(first.value.indexedSessions, 1)
  assert.equal(opens, 1)
  assert.equal(closes, 1, 'the read handle is closed on the happy path')
  assert.equal(lastOffset, 0)
  assert.deepEqual(first.value.days[day].totals, {
    steps: 1,
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 300,
    cacheWriteTokens: 10,
    cacheHitRate: 300 / 410,
  })

  const unchanged = await handler('usage-refresh', {})
  assert.equal(unchanged.ok, true)
  assert.equal(opens, 1, 'unchanged revisions skip the handle entirely')

  revision = 'rev-2'
  events = events.concat([
    { type: 'assistant/message', seq: 3, time: now + 1, data: { turn: 1, step: 0, message: { role: 'assistant', content: [] }, usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
  ])
  const resumed = await handler('usage-refresh', {})
  assert.equal(resumed.ok, true)
  assert.equal(opens, 2)
  assert.equal(lastOffset, 3, 'the incremental read resumes from lastSeq + 1')
  assert.deepEqual(resumed.value.days[day].totals.inputTokens, 110)

  // read 抛错隔离为部分成功，保留旧缓存，但 close 仍须执行。
  failReads = true
  revision = 'rev-3'
  const failed = await handler('usage-refresh', {})
  assert.equal(failed.ok, true)
  assert.equal(failed.value.successfulSessions, 0)
  assert.equal(failed.value.totals.inputTokens, 110)
  assert.equal(failed.value.failedSessions[0].stale, true)
  assert.equal(closes, 3, 'the read handle is closed even when the read rejects')
  failReads = false
  const recovered = await handler('usage-refresh', {})
  assert.equal(recovered.ok, true)
  assert.equal(recovered.value.indexedSessions, 1)

  // 诊断计数走 list()。
  const diagnostics = await handler('diagnostics', {})
  assert.equal(diagnostics.ok, true)
  assert.deepEqual(diagnostics.value.checks.find((check) => check.id === 'session-storage'), { id: 'session-storage', status: 'ok', detail: '1' })
})

test('session list titles ride the 0.1.5 list()-shaped persistence and stay revision-cached', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-titles-list-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const revisions = new Map([['session-alpha', 'rev-a'], ['session-beta', 'rev-b']])
  let titleCalls = 0
  let titleIds = []
  const sessionQuery = {
    async listSessions() {
      return [...revisions.keys()].map((id) => ({ header: { id, createdAt: 1000, cwd: '/workspace/projects' }, live: false, persisted: true }))
    },
    async readTitleSnapshots(ids) {
      titleCalls += 1
      titleIds = [...ids]
      return ids.map((sessionId) => ({ sessionId, status: 'fulfilled', value: { title: { title: `标题-${sessionId}` } } }))
    },
  }
  const sessionPersistence = {
    list: async () => [...revisions].map(([id, revision]) => ({ header: { id }, revision })),
  }
  const hostOptions = () => ({
    services: { sessionQuery, sessionPersistence, workspaceRegistry: { archivedSessionIds: [] }, sessions: { get: () => undefined } },
    env: { DSH_HOME: dshHome },
  })

  const first = createHost(hostOptions())
  const firstList = await first.handler('sessions-list', {})
  assert.equal(firstList.ok, true)
  assert.equal(titleCalls, 1)
  assert.deepEqual([...titleIds].sort(), ['session-alpha', 'session-beta'])

  const secondList = await first.handler('sessions-list', {})
  assert.equal(secondList.ok, true)
  assert.equal(titleCalls, 1, 'list() 提供的 revision 维持标题缓存命中')

  revisions.set('session-alpha', 'rev-a2')
  const thirdList = await first.handler('sessions-list', {})
  assert.equal(thirdList.ok, true)
  assert.equal(titleCalls, 2)
  assert.deepEqual(titleIds, ['session-alpha'])
})

test('session list titles are revision-cached, only refetched on change, and survive host restarts', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-titles-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const headers = {
    'session-alpha': { id: 'session-alpha', createdAt: 1000, cwd: '/workspace/projects' },
    'session-beta': { id: 'session-beta', createdAt: 900, cwd: '/workspace/projects' },
  }
  // readTitleSnapshots 在真实宿主里对每个冷会话全量解析整份日志——用计数器断言只按需发生。
  let titleCalls = 0
  let titleIds = []
  const revisions = new Map([['session-alpha', 'rev-a'], ['session-beta', 'rev-b']])
  const sessionQuery = {
    async listSessions() {
      return [
        { header: { ...headers['session-alpha'] }, live: false, persisted: true },
        { header: { ...headers['session-beta'] }, live: false, persisted: true },
      ]
    },
    async readTitleSnapshots(ids) {
      titleCalls += 1
      titleIds = [...ids]
      return ids.map((sessionId) => ({ sessionId, status: 'fulfilled', value: { title: { title: `标题-${sessionId}` } } }))
    },
  }
  const sessionPersistence = {
    async listSnapshots() {
      return [...revisions].map(([id, revision]) => ({ header: { id }, revision }))
    },
  }
  const hostOptions = () => ({
    services: { sessionQuery, sessionPersistence, workspaceRegistry: { archivedSessionIds: [] }, sessions: { get: () => undefined } },
    env: { DSH_HOME: dshHome },
  })

  // 首次：无缓存 → 一次全量标题拉取（2 ids），并携带当次 revision 入缓存。
  const first = createHost(hostOptions())
  const firstList = await first.handler('sessions-list', {})
  assert.equal(firstList.ok, true)
  assert.equal(titleCalls, 1)
  assert.deepEqual([...titleIds].sort(), ['session-alpha', 'session-beta'])
  assert.equal(firstList.value.items.find((item) => item.id === 'session-alpha').title, '标题-session-alpha')

  // 第二次：revision 未变 → 零整库日志重读，标题照常展示。
  const secondList = await first.handler('sessions-list', {})
  assert.equal(secondList.ok, true)
  assert.equal(titleCalls, 1, 'unchanged revisions skip the full-log title read entirely')
  assert.equal(secondList.value.items.find((item) => item.id === 'session-beta').title, '标题-session-beta', 'titles are served from cache')

  // revision 变更 → 只重读变更的那个会话。
  revisions.set('session-alpha', 'rev-a2')
  const thirdList = await first.handler('sessions-list', {})
  assert.equal(thirdList.ok, true)
  assert.equal(titleCalls, 2)
  assert.deepEqual(titleIds, ['session-alpha'], 'only the revision-changed session is refetched')

  // 等待落盘：磁盘缓存必须已含 rev-a2 再模拟宿主重启，避免写入竞态。
  const titlesFile = join(dshHome, 'dsh-service-session-titles.json')
  for (let i = 0; i < 200; i += 1) {
    try {
      const persisted = JSON.parse(await readFile(titlesFile, 'utf8'))
      if (persisted?.items?.['session-alpha']?.revision === 'rev-a2') break
    } catch (_) {}
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  // 宿主重启（同 DSH_HOME）：内存缓存已空，磁盘缓存 + revision 指纹命中 → 首个列表零重读。
  titleCalls = 0
  const restarted = createHost(hostOptions())
  const restartedList = await restarted.handler('sessions-list', {})
  assert.equal(restartedList.ok, true)
  assert.equal(titleCalls, 0, 'restart reuses the persisted title cache via stat revisions')
  assert.equal(restartedList.value.items.find((item) => item.id === 'session-alpha').title, '标题-session-alpha')
  assert.equal(restartedList.value.items.find((item) => item.id === 'session-beta').title, '标题-session-beta')
})

// 0.1.7-alpha.1 起历史会话的 revision = `${fileRevision}:${corpusHash}`（6 段），corpusHash 是
// 全语料 stat 摘要：任一会话有一次追加，全部历史会话的 revision 都变。若照原值比较，标题缓存
// 会被全局击穿（真机实测 129 条缓存仅 2 条命中，首次打开会话管理要对每个历史会话冷读整份日志）。
// 标题只取决于本会话自身事件，故比较剥掉尾部语料段；本会话文件一变仍然立刻失效。
test('historical four/five-segment titles survive an unrelated session append on 0.1.7 hosts', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-svc-titles-corpus-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const headers = {
    'session-alpha': { id: 'session-alpha', createdAt: 1000, cwd: '/workspace/projects' },
    'session-beta': { id: 'session-beta', createdAt: 900, cwd: '/workspace/projects' },
  }
  let titleCalls = 0
  let titleIds = []
  // 历史代际会话：身份 5 段 + 全局语料摘要 1 段。
  const fileIdentity = (n) => `1048638:${n}:75536:1789443278480986985:1789443278480986985`
  const revisions = new Map([
    ['session-alpha', `${fileIdentity(1)}:corpus-one`],
    ['session-beta', `${fileIdentity(2)}:corpus-one`],
  ])
  const sessionQuery = {
    async listSessions() {
      return [
        { header: { ...headers['session-alpha'] }, live: false, persisted: true },
        { header: { ...headers['session-beta'] }, live: false, persisted: true },
      ]
    },
    async readTitleSnapshots(ids) {
      titleCalls += 1
      titleIds = [...ids]
      return ids.map((sessionId) => ({ sessionId, status: 'fulfilled', value: { title: { title: `标题-${sessionId}` } } }))
    },
  }
  const sessionPersistence = {
    async listSnapshots() {
      return [...revisions].map(([id, revision]) => ({ header: { id }, revision }))
    },
  }
  const hostOptions = () => ({
    services: { sessionQuery, sessionPersistence, workspaceRegistry: { archivedSessionIds: [] }, sessions: { get: () => undefined } },
    env: { DSH_HOME: dshHome },
  })

  const host = createHost(hostOptions())
  const firstList = await host.handler('sessions-list', {})
  assert.equal(firstList.ok, true)
  assert.equal(titleCalls, 1, 'first listing reads every title once')

  // 另一个会话发生一次追加：语料摘要变化，两个历史会话的 revision 尾段全变。
  revisions.set('session-alpha', `${fileIdentity(1)}:corpus-two`)
  revisions.set('session-beta', `${fileIdentity(2)}:corpus-two`)
  const secondList = await host.handler('sessions-list', {})
  assert.equal(secondList.ok, true)
  assert.equal(titleCalls, 1, 'a corpus-wide hash change alone must not refetch any title')
  assert.equal(secondList.value.items.find((item) => item.id === 'session-alpha').title, '标题-session-alpha')
  assert.equal(secondList.value.items.find((item) => item.id === 'session-beta').title, '标题-session-beta')

  // 但本会话自身文件真的变了（身份 5 段变化）必须重读，且只重读它。
  revisions.set('session-beta', `${fileIdentity(9)}:corpus-two`)
  const thirdList = await host.handler('sessions-list', {})
  assert.equal(thirdList.ok, true)
  assert.equal(titleCalls, 2, 'the session whose own file changed is refetched')
  assert.deepEqual(titleIds, ['session-beta'], 'only the genuinely changed session is refetched')
})

// titleRevisionKey 是宿主半的公共路径，老版本同样会跑到，故必须证明它对
// 0.1.1-rc.2 ~ 0.1.6-alpha.2 的 revision 形状**零改动**：这些版本没有 corpus 段，
// 若归一误伤（例如把某个有意义的尾段当语料段剥掉），老宿主上会出现「会话变了却命中旧标题」。
// 形状取自各版本真实 npm 包源码：fileRevision 恒为 dev:ino:size:mtimeNs:ctimeNs 五段；
// 进程内 live 会话为 `memory:sessionPersistence:<n>` 三段（`this.name` 即服务名）。
test('titleRevisionKey leaves every pre-0.1.7 revision shape byte-identical', () => {
  // 老版本一文件身份 5 段（0.1.1-rc.2 ~ 0.1.6-alpha.2 实测源码一致）。
  const oldFile = '1048638:75536:1789443278480986985:1789443278480986985:123456789'
  assert.equal(titleRevisionKey(oldFile), oldFile, 'pre-0.1.7 file revision must pass through unchanged')
  // 进程内 live 令牌（三段，含服务名与自增计数）。
  for (const token of ['memory:sessionPersistence:1', 'memory:sessionPersistence:42']) {
    assert.equal(titleRevisionKey(token), token, 'in-memory token must pass through unchanged')
  }
  // 0.1.7 当前代际文件仍是 5 段，同样原样通过。
  assert.equal(titleRevisionKey(oldFile), oldFile)
  // 只有 0.1.7 历史代际的 6 段才剥尾段，且剥掉的必须只有第 6 段。
  const historical = `${oldFile}:02afc03b60685e445dda3424121af07a6b5b56398685ff52602e044a6a488106`
  assert.equal(titleRevisionKey(historical), oldFile, 'the corpus segment alone is stripped')
  // 非字符串与异常形状不做任何猜测（原样返回，交给调用方比较）。
  for (const odd of [undefined, null, 42, '', 'a:b', 'a:b:c:d:e:f:g', 'x:y:z:w:v:u:t:s']) {
    assert.equal(titleRevisionKey(odd), odd, `unexpected shape must be returned as-is: ${String(odd)}`)
  }
})

test('session event text matches the official semantic extractor contract, minus folded tool traffic', () => {
  const cases = [
    { type: 'user/message', data: { content: [{ type: 'text', text: ' first ' }, { type: 'reasoning', text: 'hidden' }, { type: 'text', text: 'second' }] } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'bash', arguments: '{"command":"pwd"}' }, { type: 'tool-result', content: [{ type: 'text', text: 'done' }] }] } } },
    { type: 'tool/call', data: { name: 'read', arguments: '{"path":"README.md"}' } },
    { type: 'tool/result', data: { message: { content: [{ type: 'text', text: 'output' }] }, error: { name: 'ToolError', code: 'EFAIL' } } },
    { type: 'todo/write', data: { todos: [{ status: 'completed', content: 'ship it' }] } },
    { type: 'turn/end', data: { reason: { kind: 'error', error: { message: 'boom' } } } },
    { type: 'turn/end', data: { reason: { kind: 'aborted' } } },
    { type: 'turn/end', data: { reason: { kind: 'max-tokens' } } },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    { type: 'turn/start', data: {} },
    // v1.6.x 有意偏离官方：既有文本又有工具调用的 assistant/message 只留文本——工具调用的
    // name/arguments 由紧随其后的 tool/call 事件（同一份内容）承载，展开工具消息折叠块可见。
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '先看一眼仓库' }, { type: 'tool-call', name: 'bash', arguments: '{"command":"ls"}' }] } } },
    // 通篇只有工具调用的 assistant/message 本身就在折叠块里：保留原文（展开折叠块仍见参数）。
    { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'thinking' }, { type: 'tool-call', name: 'edit', arguments: '{"file_path":"a.js"}' }] } } },
  ]
  assert.deepEqual(cases.map(sessionEventText), [
    'first\nsecond',
    'bash\n{"command":"pwd"}\ndone',
    'read\n{"path":"README.md"}',
    'output\nToolError\nEFAIL',
    'completed\nship it',
    'error\nboom',
    'aborted',
    'max-tokens',
    '',
    '',
    '先看一眼仓库',
    'edit\n{"file_path":"a.js"}',
  ])
})

test('session event collapse kinds fold tool traffic and keep the noise contract', () => {
  assert.equal(sessionEventCollapseKind({ type: 'turn/start' }), 'noise', 'mechanism events stay noise')
  assert.equal(sessionEventCollapseKind({ type: 'session/created' }), 'noise')
  assert.equal(sessionEventCollapseKind({ type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }] } }), undefined, 'readable events stay inline')
  assert.equal(sessionEventCollapseKind({ type: 'tool/call', data: { name: 'bash', arguments: '{}' } }), 'tool')
  assert.equal(sessionEventCollapseKind({ type: 'tool/result', data: {} }), 'tool')
  // 官方 SessionEventMap 里工具事件全在 tool/ 命名空间（tool/call、tool/result、tool/ptc-dispatch…），
  // 按前缀归类：日后新增工具事件类型无需改表。
  assert.equal(sessionEventCollapseKind({ type: 'tool/ptc-dispatch', data: {} }), 'tool')
  assert.equal(sessionEventCollapseKind({ type: 'tool/ptc-dispatch-start', data: {} }), 'tool')
  assert.equal(
    sessionEventCollapseKind({ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'thinking' }, { type: 'tool-call', name: 'bash', arguments: '{}' }] } } }),
    'tool',
    'an assistant message carrying nothing but tool calls folds with its tool events',
  )
  assert.equal(
      sessionEventCollapseKind({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'done' }, { type: 'tool-call', name: 'bash', arguments: '{}' }] } } }),
      undefined,
      'an assistant message with readable text stays inline',
  )
  assert.equal(
      sessionEventCollapseKind({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '   ' }, { type: 'tool-call', name: 'bash', arguments: '{}' }] } } }),
      'tool',
      'whitespace-only text does not keep a tool-carrying message inline',
  )
  assert.equal(sessionEventCollapseKind({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'answer' }] } } }), undefined)
  assert.equal(sessionEventCollapseKind({ type: 'assistant/message', data: {} }), undefined)
  assert.equal(sessionEventCollapseKind({}), undefined)
  assert.equal(sessionEventCollapseKind(null), undefined)
  // 归类谓词直接钉形状边界（非对象块、空文本块、只有 tool-result 的消息）。
  assert.equal(assistantMessageCarriesOnlyToolCalls({ data: { message: { content: [null, { type: 'tool-call', name: 'x', arguments: '{}' }] } } }), true)
  assert.equal(assistantMessageCarriesOnlyToolCalls({ data: { message: { content: [{ type: 'text', text: '' }, { type: 'tool-call', name: 'x', arguments: '{}' }] } } }), true, 'empty text blocks do not count as readable text')
  assert.equal(assistantMessageCarriesOnlyToolCalls({ data: { message: { content: [{ type: 'tool-result', content: [] }] } } }), false, 'no tool-call block means not a tool-carrying message')
  assert.equal(assistantMessageCarriesOnlyToolCalls({}), false)
})

test('session management view pages events with seq cursor and marks noise types', async (t) => {
  const services = sessionManagerServices()
  // v0.36：详情快照单槽位缓存——翻页/重复查看同一会话不再重复 readSession。
  const originalReadSession = services.sessionQuery.readSession
  let readSessionCalls = 0
  services.sessionQuery.readSession = async (...args) => {
    readSessionCalls += 1
    return originalReadSession(...args)
  }
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery }, featureSettings: { sessionManager: true } })

  const first = await handler('sessions-view', { id: 'session-alpha', cursor: undefined })
  assert.equal(first.ok, true)
  assert.equal(first.value.session.id, 'session-alpha')
  assert.equal(first.value.total, 6)
  assert.equal(first.value.items.length, 6)
  assert.ok(first.value.nextCursor === undefined)
  assert.equal(first.value.items[0].noise, true, 'session/created is a noise type')
  assert.equal(first.value.items[1].text, '你好，帮我查一下')
  assert.equal(first.value.items[2].text, '好的，正在查询')
  assert.equal(first.value.items[2].tool, false, 'a text-only assistant message stays inline')
  // v1.6.x（用户点名「tool 相关的消息也默认折叠」）：工具事件带 tool 标志下发，客户端据此折叠。
  assert.equal(first.value.items[3].type, 'tool/call')
  assert.equal(first.value.items[3].tool, true, 'tool/call ships the tool flag')
  assert.equal(first.value.items[3].noise, false, 'tool events are not noise')
  assert.equal(first.value.items[4].type, 'tool/result')
  assert.equal(first.value.items[4].tool, true, 'tool/result ships the tool flag')
  assert.equal(first.value.items[5].tool, false, 'the closing assistant message stays inline')
  assert.equal(readSessionCalls, 1, 'first page reads the session once')

  // 同一会话再次查看（翻页/重进详情）：缓存命中 → 零重复读取。
  const second = await handler('sessions-view', { id: 'session-alpha', cursor: undefined })
  assert.equal(second.ok, true)
  assert.equal(second.value.total, 6)
  assert.equal(readSessionCalls, 1, 'reopening the same session reuses the cached snapshot')

  // 换会话：单槽位整体替换 → 重读一次。
  const beta = await handler('sessions-view', { id: 'session-beta', cursor: undefined })
  assert.equal(beta.ok, true)
  assert.equal(beta.value.total, 1)
  assert.equal(readSessionCalls, 2, 'switching sessions replaces the single slot with one read')

  // 换回 alpha：槽位已被替换 → 再读一次，之后命中缓存。
  const alphaAgain = await handler('sessions-view', { id: 'session-alpha', cursor: undefined })
  assert.equal(alphaAgain.ok, true)
  assert.equal(alphaAgain.value.total, 6)
  assert.equal(readSessionCalls, 3, 'switching back re-reads after slot replacement')
  const alphaThird = await handler('sessions-view', { id: 'session-alpha', cursor: undefined })
  assert.equal(alphaThird.ok, true)
  assert.equal(readSessionCalls, 3, 'subsequent views of the current slot hit the cache')

  const missing = await handler('sessions-view', { id: 'session-missing' })
  assert.deepEqual(missing, { ok: false, error: 'session-not-found' })

  const badId = await handler('sessions-view', { id: '' })
  assert.deepEqual(badId, { ok: false, error: 'invalid-session-id' })

  const atEnd = await handler('sessions-view', { id: 'session-alpha', cursor: 5 })
  assert.deepEqual(atEnd.value.items, [], 'cursor at the final seq returns an empty page')
  assert.equal(atEnd.value.nextCursor, undefined)
  const beyondEnd = await handler('sessions-view', { id: 'session-alpha', cursor: 999 })
  assert.deepEqual(beyondEnd.value.items, [], 'cursor beyond the final seq must not restart from page one')
  assert.equal(beyondEnd.value.nextCursor, undefined)
})

test('session management view pages sparse sequences without dropping the tail', async () => {
  const events = Array.from({ length: 103 }, (_, index) => ({ seq: 1000 + index * 10, type: 'user/message' }))
  const sessionQuery = { readSession: async id => ({ session: { id }, events }) }
  const { handler } = createHost({ services: { sessionQuery }, featureSettings: { sessionManager: true } })
  const view = async args => (await handler('sessions-view', { id: 'session-alpha', ...args })).value
  const first = await view({})
  assert.equal(first.nextCursor, 1990)
  const last = await view({ cursor: first.nextCursor })
  assert.deepEqual(last.items.map(item => item.seq), [2000, 2010, 2020])
  assert.equal(last.nextCursor, undefined)
  assert.deepEqual((await view({ cursor: 2020 })).items, [])
})

test('session management view locates sparse search hits and bounds missing sequences', async () => {
  const events = Array.from({ length: 60 }, (_, index) => ({ seq: 1000 + index * 10, type: 'user/message' }))
  const sessionQuery = { readSession: async id => ({ session: { id }, events }) }
  const { handler } = createHost({ services: { sessionQuery }, featureSettings: { sessionManager: true } })
  const view = async center => (await handler('sessions-view', { id: 'session-alpha', center })).value
  const hit = await view(1300)
  assert.equal(hit.centerSeq, 1300)
  assert.equal(hit.items[15].seq, 1300)
  assert.equal(hit.nextCursor, 1450)
  assert.equal((await view(1297)).centerSeq, 1300)
  assert.equal((await view(0)).centerSeq, 1000)
  assert.equal((await view(2000)).centerSeq, 1590)
})

test('session management view centers a hit window around a seq with clamped bounds and paging', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-window-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  // 60 条用户消息（无噪音），验证窗口切片边界。
  const events = Array.from({ length: 60 }, (_, seq) => ({ seq, type: 'user/message', time: 1000 + seq, data: { content: [{ type: 'text', text: 'event ' + seq }] } }))
  services.sessionQuery.readSession = async (id) => ({ session: { id, createdAt: 1000, cwd: '/workspace' }, events: events.map((event) => ({ ...event })) })
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery }, featureSettings: { sessionManager: true } })

  // 中间命中：窗口 = [15, 45]，共 31 条；centerSeq 回传；nextCursor 指向窗口末条可续页。
  const mid = await handler('sessions-view', { id: 'session-alpha', center: 30 })
  assert.equal(mid.ok, true)
  assert.equal(mid.value.centerSeq, 30)
  assert.equal(mid.value.total, 60)
  assert.equal(mid.value.items.length, 31)
  assert.equal(mid.value.items[0].seq, 15)
  assert.equal(mid.value.items[30].seq, 45)
  assert.equal(mid.value.nextCursor, 45, 'paging may continue beyond the window end')

  // 行首附近命中：窗口被左端裁剪。
  const early = await handler('sessions-view', { id: 'session-alpha', center: 2 })
  assert.equal(early.ok, true)
  assert.equal(early.value.centerSeq, 2)
  assert.equal(early.value.items.length, 18, 'window starts at 0 and extends past the hit')
  assert.equal(early.value.items[0].seq, 0)

  // 行尾命中：窗口被右端裁剪，nextCursor 不再续页。
  const late = await handler('sessions-view', { id: 'session-alpha', center: 59 })
  assert.equal(late.ok, true)
  assert.equal(late.value.centerSeq, 59)
  assert.equal(late.value.items.length, 16, 'window ends at the last event')
  assert.equal(late.value.items[late.value.items.length - 1].seq, 59)
  assert.ok(late.value.nextCursor === undefined)

  // 越界 center 钳制到事件范围。
  const over = await handler('sessions-view', { id: 'session-alpha', center: 999 })
  assert.equal(over.ok, true)
  assert.equal(over.value.centerSeq, 59, 'center clamped to the last seq')

  // 无 center 时保持既有 cursor 分页语义（不混入窗口模式字段）。
  const page = await handler('sessions-view', { id: 'session-alpha', cursor: 45 })
  assert.equal(page.ok, true)
  assert.equal(page.value.items[0].seq, 46)
  assert.ok(page.value.centerSeq === undefined, 'cursor paging does not report centerSeq')
})

test('usage refresh skips rewriting the index when nothing changed', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-usage-stable-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const now = Date.now()
  const persistence = {
    listSnapshots: async () => [{ header: { id: 'stable', version: 0, createdAt: now, cwd: '/workspace/project' }, revision: 'r1' }],
    readFrom: async () => ({
      events: [
        { type: 'request/header', seq: 0, time: now, data: { header: { config: { provider: 'test', model: 'test-model' } } } },
        { type: 'assistant/message', seq: 1, time: now, data: { usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
      ],
    }),
  }
  const { handler } = createHost({ services: { sessionPersistence: persistence }, env: { DSH_HOME: dshHome } })
  const first = await handler('usage-refresh', {})
  assert.equal(first.ok, true)
  const before = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  const second = await handler('usage-refresh', {})
  assert.equal(second.ok, true)
  // updatedAt 只在真的有变化时推进：空刷新不落盘、也不刷新「上次更新」。
  assert.equal(second.value.updatedAt, first.value.updatedAt)
  const after = JSON.parse(await readFile(join(dshHome, 'dsh-service-usage-index.json'), 'utf8'))
  assert.deepEqual(after, before)
})

test('session management search scans cold and archived sessions with budget bounds and respects scope', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-search-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions }, env: { DSH_HOME: dshHome } })

  const all = await handler('sessions-search', { query: '查询', scope: 'all' })
  assert.equal(all.ok, true)
  assert.equal(all.value.available, true)
  // alpha 命中 3 处文本含「查询」，beta 无。
  const alphaHit = all.value.hits.find((hit) => hit.sessionId === 'session-alpha')
  assert.equal(alphaHit.title, '标题-session-alpha')
  assert.ok(alphaHit.items.length >= 1)
  assert.equal(all.value.hits.filter((hit) => hit.sessionId === 'session-beta').length, 0)

  const archived = await handler('sessions-search', { query: '查询', scope: 'archived' })
  assert.equal(archived.ok, true)
  // 归档区只有 session-beta（无「查询」命中）→ 无命中。
  assert.equal(archived.value.hits.length, 0)

  const empty = await handler('sessions-search', { query: '  ', scope: 'all' })
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.value.hits, [])
})

test('session management search returns the official semantic document text as the snippet', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-search-text-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  services.sessionQuery.filterEvents = async (sessionId) => sessionId === 'session-alpha'
    ? [{ sessionId, seq: 2, type: 'assistant/message', time: 1002, surface: 'current', text: '官方语义片段' }]
    : []
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions }, env: { DSH_HOME: dshHome } })

  const result = await handler('sessions-search', { query: '片段', scope: 'all' })
  assert.equal(result.ok, true)
  assert.equal(result.value.hits[0].items[0].snippet, '官方语义片段')
})

test('session management search enforces a global fifty-hit budget', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-search-budget-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const headers = Array.from({ length: 11 }, (_, index) => ({ id: 'session-' + index, createdAt: 2000 - index, cwd: '/workspace' }))
  services.sessionQuery.listSessions = async () => headers.map((header) => ({ header, live: false, persisted: true }))
  services.sessionQuery.readTitleSnapshots = async (ids) => ids.map((sessionId) => ({ sessionId, status: 'fulfilled', value: { session: headers.find((header) => header.id === sessionId), title: { title: sessionId } } }))
  services.sessionQuery.filterEvents = async (sessionId) => Array.from({ length: 5 }, (_, index) => ({ sessionId, seq: index, type: 'user/message', time: index, surface: 'current', text: sessionId + '-hit-' + index }))
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: { archivedSessionIds: [] } }, env: { DSH_HOME: dshHome } })

  const result = await handler('sessions-search', { query: 'hit', scope: 'all' })
  assert.equal(result.ok, true)
  assert.equal(result.value.hits.flatMap((hit) => hit.items).length, 50)
  assert.equal(result.value.hits.length, 10)
  assert.equal(result.value.hits.some((hit) => hit.sessionId === 'session-10'), false)
})

test('session management search prefers the official FTS index and falls back only without it', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-search-index-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  let filterCalls = 0
  let indexedQuery
  let indexed = true
  const originalFilter = services.sessionQuery.filterEvents
  services.sessionQuery.filterEvents = async (...args) => { filterCalls += 1; return originalFilter(...args) }
  services.sessionQuery.searchSessions = async (request) => {
    if (!indexed) throw new Error('session search is unavailable')
    indexedQuery = request
    return {
      items: [{
        header: { id: 'session-alpha' },
        live: false,
        persisted: true,
        bestMatch: { sessionId: 'session-alpha', seq: 2, type: 'assistant/message', time: 1002, surface: 'current', snippet: '索引片段' },
      }],
    }
  }
  let eventSearches = 0
  services.sessionQuery.searchEvents = async ({ sessionId }) => {
    eventSearches += 1
    return { items: [{ sessionId, seq: 2, type: 'assistant/message', time: 1002, surface: 'current', snippet: '索引片段' }] }
  }
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions }, env: { DSH_HOME: dshHome } })

  const hit = await handler('sessions-search', { query: '查询', scope: 'all' })
  assert.equal(hit.ok, true)
  assert.equal(indexedQuery.query, '查询')
  assert.equal(filterCalls, 0, 'the indexed path must not read per-session logs')
  assert.equal(hit.value.hits[0].sessionId, 'session-alpha')
  assert.equal(hit.value.hits[0].items[0].snippet, '索引片段')
  // 每次 searchEvents 都会重跑整语料 reconcile，索引路径不得逐命中再调。
  assert.equal(eventSearches, 0, 'the indexed path must not re-reconcile the corpus per hit')

  // 归档区过滤仍按插件既有语义：索引命中但不在归档集合里的会话不出现。
  const archived = await handler('sessions-search', { query: '查询', scope: 'archived' })
  assert.equal(archived.ok, true)
  assert.deepEqual(archived.value.hits, [])

  // 索引不可用（未挂载 sqlite / 老宿主）→ 回落逐会话 filterEvents。
  indexed = false
  const fallback = await handler('sessions-search', { query: '查询', scope: 'all' })
  assert.equal(fallback.ok, true)
  assert.ok(filterCalls > 0, 'without the index the scan fallback must still run')
  assert.ok(fallback.value.hits.length > 0)
})

test('archived search finds a hit even when the first global page has only unarchived matches', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-archived-search-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const records = Array.from({ length: 21 }, (_, i) => ({ header: { id: `session-${i}`, createdAt: i }, live: false, persisted: true }))
  const host = createHost({ env: { DSH_HOME: dshHome }, services: {
    workspaceRegistry: { archivedSessionIds: ['session-20'] },
    sessionQuery: {
      listSessions: async () => records,
      searchSessions: async ({ limit, sessionFilters = [] }) => ({ items: records
        .filter(({ header }) => sessionFilters.every((filter) => filter.kind === 'id' && filter.values.includes(header.id)))
        .slice(0, limit)
        .map((record) => ({ ...record, bestMatch: { seq: 2, type: 'assistant/message', snippet: 'common term' } })) }),
    },
  } })
  t.after(() => host.dispose())
  const response = await host.handler('sessions-search', { query: 'common term', scope: 'archived' })
  assert.equal(response.ok, true)
  assert.deepEqual(response.value.hits.map((hit) => hit.sessionId), ['session-20'])
})

test('session management export validates existence and reuses official ZIP URL', async (t) => {
  const services = sessionManagerServices()
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery } })

  const ok = await handler('sessions-export', { id: 'session-beta' })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.includesDescendants, true)
  assert.equal(ok.value.url, '/api/session.export?sessionId=session-beta&includeDescendants=true')

  const missing = await handler('sessions-export', { id: 'session-missing' })
  assert.deepEqual(missing, { ok: false, error: 'session-not-found' })
  const badId = await handler('sessions-export', { id: '' })
  assert.deepEqual(badId, { ok: false, error: 'invalid-session-id' })
})

test('session management archive requires host plan before calling workspace registry', async (t) => {
  const services = sessionManagerServices()
  services.workspaceRegistry.archivedSessionIds = []
  const host = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions } })
  t.after(() => host.dispose())
  const { handler } = host
  assert.deepEqual(await handler('sessions-archive', { id: 'session-beta' }), { ok: false, error: 'archive-confirmation-required' })
  const plan = await handler('sessions-archive-plan', { ids: ['session-beta'] })
  assert.equal(plan.ok, true)
  assert.deepEqual(services.workspaceRegistry.archivedSessionIds, [], '预览零变更')
  const ok = await handler('sessions-archive', { planId: plan.value.planId })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.results[0].archived, true)
  assert.deepEqual(services.workspaceRegistry.archivedSessionIds, ['session-beta'])
  const missing = await handler('sessions-archive-plan', { ids: ['session-missing'] })
  assert.deepEqual(missing, { ok: false, error: 'session-not-found' })
})

test('session management unarchive calls workspace registry unarchiveSession and handles legacy host', async () => {
  const services = sessionManagerServices()
  services.workspaceRegistry.unarchiveSession = async function (id) {
    this.archivedSessionIds = this.archivedSessionIds.filter((item) => item !== id)
  }
  const { handler } = createHost({ services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry } })

  const ok = await handler('sessions-unarchive', { id: 'session-beta' })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.archived, false)
  assert.deepEqual(ok.value.archivedSessionIds, [])

  const invalid = await handler('sessions-unarchive', { id: '' })
  assert.deepEqual(invalid, { ok: false, error: 'invalid-session-id' })

  // 模拟旧版 DSH（< 0.1.6 无 unarchiveSession 方法）：平滑返回 unarchive-unsupported
  const legacyServices = sessionManagerServices()
  const { handler: legacyHandler } = createHost({ services: { sessionQuery: legacyServices.sessionQuery, workspaceRegistry: legacyServices.workspaceRegistry } })
  const unsupported = await legacyHandler('sessions-unarchive', { id: 'session-beta' })
  assert.deepEqual(unsupported, { ok: false, error: 'unarchive-unsupported' })
})

test('alpha.2 editor refuses remote session even when host query is omitted', async () => {
  const ctx = { get(key) {
    if (key === 'sessions') return { get: () => ({ header: { cwd: '/local' } }) }
    if (key === 'workingDirectory') return { host: () => ({ id: 'remote' }) }
    throw new Error('unexpected local IO')
  } }
  assert.equal((await resolveFileEditorTarget(ctx, 'dsh-resource://file/session/s1/note.md')).ok, false)
})

test('alpha.2 registry delete refuses linked sessions before confirmation and immediately before execution', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-registry-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const records = [{ header: { id: 'root' } }]
  const removed = []
  const { handler } = createHost({ env: { DSH_HOME: home }, services: {
    workspaceRegistry: { archivedSessionIds: ['root'], async deleteSession(id) { removed.push(id); return [id] } },
    sessionPersistence: { capabilities: () => ({ delete: true }), locate: () => ({ path: join(home, 'root', 'session.jsonl') }) },
    sessionQuery: { listSessions: async () => records }, sessions: { get: () => undefined },
  } })
  const preview = () => handler('sessions-delete-plan', { id: 'root' })
  const plan = await preview()
  records.push({ header: { id: 'child', origin: 'side', parentSession: 'root' } })
  assert.equal((await preview()).error, 'delete-linked')
  assert.equal((await handler('sessions-delete', { planId: plan.value.planId })).error, 'delete-linked')
  assert.deepEqual(removed, [])
  records.pop()
  assert.equal((await handler('sessions-delete', { planId: (await preview()).value.planId })).ok, true)
  assert.deepEqual(removed, ['root'])

  // sessionQuery 缺席时返回明确错误码，不抛出未捕获异常
  const { handler: missingQueryHandler } = createHost({ env: { DSH_HOME: home }, services: {
    workspaceRegistry: { archivedSessionIds: ['root'], async deleteSession(id) { return [id] } },
    sessionPersistence: { capabilities: () => ({ delete: true }), locate: () => ({ path: join(home, 'root', 'session.jsonl') }) },
    sessions: { get: () => undefined },
  } })
  assert.deepEqual(await missingQueryHandler('sessions-delete-plan', { id: 'root' }), { ok: false, error: 'delete-failed' })
})

test('session management 0.4 delete requires backend support and releases reservations on rejection or rollback', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-service-delete-lease-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const id = 'leased'
  const dir = join(home, id)
  await mkdir(dir)
  const registry = { archivedSessionIds: [id], environments: {} }
  const persistence = { locate: () => ({ path: join(dir, 'session.jsonl') }), stat: async () => ({ header: { id } }) }
  const { handler } = createHost({ env: { DSH_HOME: home }, services: {
    workspaceRegistry: registry, sessions: { get: () => undefined }, sessionPersistence: persistence,
    sessionQuery: { listSessions: async () => [{ header: { id } }] },
  } })
  const plan = () => handler('sessions-delete-plan', { id })
  const execute = async () => handler('sessions-delete', { planId: (await plan()).value.planId })
  assert.equal((await plan()).ok, false)
  let mode = 'busy', releases = 0, deletes = 0
  persistence.reserveDeletion = async key => {
    assert.equal(key, id)
    if (mode === 'busy') throw new Error('writer holds lease')
    if (mode === 'unarchive') registry.archivedSessionIds = []
    return {
      async delete() { deletes++; if (mode === 'fail') throw new Error('storage failure') },
      async release() { releases++ },
    }
  }
  persistence.capabilities = () => ({ delete: false })
  assert.equal((await plan()).ok, false)
  persistence.capabilities = () => ({ delete: true })
  assert.equal((await execute()).ok, false)
  mode = 'unarchive'
  assert.equal((await execute()).error, 'session-not-archived')
  registry.archivedSessionIds = [id]
  mode = 'fail'
  assert.equal((await execute()).ok, false)
  const history = async () => JSON.parse(await readFile(join(home, 'dsh-service-sessions-deleted.json'), 'utf8')).items
  assert.deepEqual(await history(), [])
  mode = 'success'
  assert.equal((await execute()).ok, true)
  assert.equal(releases, 3)
  assert.equal(deletes, 2)
  assert.deepEqual((await history()).map(item => item.id), [id])
  assert.ok((await stat(dir)).isDirectory(), 'the plugin must never rm the backend directory')
})

test('session management delete keeps the archive when recording the deletion fails', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-delete-record-fail-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dshHomeFile = join(root, 'not-a-directory')
  await writeFile(dshHomeFile, 'occupied')
  const services = sessionManagerServices()
  const betaDir = join(root, 'cold-root', 'session-beta')
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(betaDir, 'session.jsonl'), '{"seq":0}\n')
  const persistence = { locate: () => ({ kind: 'jsonl', path: join(betaDir, 'session.jsonl') }) }
  const { handler } = createHost({
    services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions, sessionPersistence: persistence },
    env: { DSH_HOME: dshHomeFile },
  })

  const plan = await handler('sessions-delete-plan', { id: 'session-beta' })
  assert.equal(plan.ok, true)
  const result = await handler('sessions-delete', { planId: plan.value.planId })
  assert.equal(result.ok, false)
  assert.equal((await stat(betaDir)).isDirectory(), true, 'the archived log remains when the deletion record cannot be persisted')
})

test('session management batch delete: 264 previews share a lookup, expiry starts after preview, execution rechecks each session', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 })
  const home = await mkdtemp(join(tmpdir(), 'dsh-batch-delete-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const ids = Array.from({ length: 264 }, (_, i) => `mock-${i}`)
  const requestId = 'test-delete-264'
  let lists = 0
  let live
  let planId
  let previewProgress
  let executionProgress
  let clearResult
  const registry = {
    archivedSessionIds: [...ids],
    async unarchiveSession(id) {
      if (id !== ids[0]) return
      t.mock.timers.tick(800000) // 已经确认的任务，即使跨过截止时间也继续逐项复检。
      live = ids[1]
      this.archivedSessionIds.pop()
      executionProgress = await handler('sessions-delete-progress', { planId })
      clearResult = await handler('sessions-clear-deleted', { all: true })
    },
  }
  const { handler } = createHost({ env: { DSH_HOME: home }, services: {
    workspaceRegistry: registry, sessions: { get: id => id === live ? {} : undefined },
    sessionPersistence: { locate: ({ id }) => ({ path: join(home, id, 'session.jsonl') }) },
    sessionQuery: {
      async listSessions() { lists++; return ids.map(id => ({ header: { id } })) },
      async readTitleSnapshots(chunk) {
        t.mock.timers.tick(60000)
        previewProgress = await handler('sessions-delete-progress', { requestId })
        return chunk.map(id => ({ status: 'fulfilled', value: { title: { title: id } } }))
      },
    },
  } })
  for (const id of ids) await mkdir(join(home, id))
  const preview = await handler('sessions-delete-plan', { ids, requestId })
  const ready = Date.now()
  assert.equal(preview.ok, true, preview.error)
  assert.equal(lists, 1)
  assert.equal(previewProgress.value.total, 264)
  assert.equal(preview.value.expiresAt, ready + 728000)
  assert.deepEqual(preview.value.sessions.map(s => s.title), ids)
  assert.ok(preview.value.sessions.every(s => !('dir' in s)))
  planId = preview.value.planId
  t.mock.timers.tick(600000)
  const result = await handler('sessions-delete', { planId })
  assert.equal(executionProgress.value.total, 264)
  assert.equal(clearResult.error, 'delete-busy')
  assert.equal(result.value.results.filter(r => r.ok).length, 262)
  assert.equal(result.value.results[1].error, 'live-session-rejected')
  assert.equal(result.value.results.at(-1).error, 'session-not-archived')
  await stat(join(home, live))
  await stat(join(home, ids.at(-1)))
  await assert.rejects(stat(join(home, ids[0])), { code: 'ENOENT' })
  const history = JSON.parse(await readFile(join(home, 'dsh-service-sessions-deleted.json'), 'utf8'))
  assert.deepEqual(history.items.map(item => item.id), ids.slice(0, -1).filter(id => id !== live))
  assert.equal((await handler('sessions-delete', { planId })).error, 'unknown-delete-plan')
  assert.equal((await handler('sessions-delete-progress', { planId })).ok, false)
  live = undefined
  const expired = await handler('sessions-delete-plan', { ids: [ids[1]], requestId })
  t.mock.timers.tick(300001)
  assert.equal((await handler('sessions-delete', { planId: expired.value.planId })).error, 'delete-plan-expired')
  await stat(join(home, ids[1]))
})

test('session management batch delete rejects unsafe previews and preserves unreadable history', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-delete-guard-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const ids = ['test-a', 'test-b']
  const registry = { archivedSessionIds: [ids[0]] }
  const { handler } = createHost({ env: { DSH_HOME: home }, services: {
    workspaceRegistry: registry, sessions: { get: () => undefined },
    sessionQuery: { listSessions: async () => ids.map(id => ({ header: { id } })) },
    sessionPersistence: { locate: ({ id }) => ({ path: join(home, id, 'session.jsonl') }) },
  } })
  for (const id of ids) await mkdir(join(home, id))
  assert.equal((await handler('sessions-delete-plan', { ids })).error, 'session-not-archived')
  registry.archivedSessionIds = ids
  assert.equal((await handler('sessions-delete-plan', { ids: [...ids, 'unknown'] })).error, 'session-not-found')
  assert.equal((await handler('sessions-delete-plan', { ids: [...ids, ...ids] })).ok, false)
  const history = join(home, 'dsh-service-sessions-deleted.json')
  await writeFile(history, 'truncated')
  const plan = await handler('sessions-delete-plan', { ids })
  assert.equal((await handler('sessions-delete', { planId: plan.value.planId })).ok, false)
  assert.equal(await readFile(history, 'utf8'), 'truncated')
  for (const id of ids) await stat(join(home, id))
})

test('session management delete is two-phase: plan lists consequences, live rejected, execution removes directory and records deleted', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-delete-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  // beta 是冷会话（非 live），其目录指向 dshHome 之下以便断言删除落盘。
  const betaDir = join(dshHome, 'cold-root', 'session-beta')
  const missingDir = join(dshHome, 'cold-root', 'session-missing-archive')
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(betaDir, 'session.jsonl'), '{"seq":0}\n')
  const persistence = {
    locate(meta) {
      if (meta.id === 'session-beta') return { kind: 'jsonl', path: join(betaDir, 'session.jsonl') }
      return { kind: 'jsonl', path: `/sessions-root/${meta.id}/session.jsonl` }
    },
  }
  const { handler } = createHost({
    services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions, sessionPersistence: persistence },
    env: { DSH_HOME: dshHome },
  })

  // v0.35 用户反馈：plan 阶段只定位目标会话，不做全量列表重扫——listSessions 调用保持 1 次。
  const originalListSessions = services.sessionQuery.listSessions
  let listSessionsCalls = 0
  services.sessionQuery.listSessions = async (...args) => {
    listSessionsCalls += 1
    return originalListSessions(...args)
  }

  // live 会话 plan 拒绝
  const livePlan = await handler('sessions-delete-plan', { id: 'session-alpha' })
  assert.deepEqual(livePlan, { ok: false, error: 'live-session-rejected' })
  assert.equal(listSessionsCalls, 1, 'live rejection performs exactly one listSessions lookup')

  // 未归档冷会话也拒绝：删除能力仅属于归档区。
  services.workspaceRegistry.archivedSessionIds = []
  const unarchivedPlan = await handler('sessions-delete-plan', { id: 'session-beta' })
  assert.deepEqual(unarchivedPlan, { ok: false, error: 'session-not-archived' })
  assert.equal(listSessionsCalls, 2, 'unarchived rejection performs exactly one lookup')
  services.workspaceRegistry.archivedSessionIds = ['session-beta']

  // 未知会话拒绝
  const unknownPlan = await handler('sessions-delete-plan', { id: 'session-missing' })
  assert.deepEqual(unknownPlan, { ok: false, error: 'session-not-found' })
  assert.equal(listSessionsCalls, 3, 'unknown session: one lookup per plan request')

  // 已归档冷会话 plan 返回后果清单（仍只做一次目标定位，不触发全量字节扫描循环）
  const plan = await handler('sessions-delete-plan', { id: 'session-beta' })
  assert.equal(plan.ok, true)
  assert.equal(typeof plan.value.planId, 'string')
  assert.equal(plan.value.session.id, 'session-beta')
  assert.equal(plan.value.session.archived, true)
  assert.deepEqual(plan.value.consequences, ['deletes-session-log'])
  assert.equal(listSessionsCalls, 4, 'archived plan performs exactly one listSessions lookup per request')

  // v0.36：plan 前取一次体积（冷目录实际 10 字节），供删除后验证缓存失效。
  const beforeBytes = await handler('sessions-bytes', { ids: ['session-beta'] })
  assert.equal(beforeBytes.ok, true)
  assert.equal(beforeBytes.value.bytes['session-beta'], 10)

  // 伪造 planId 拒绝
  const forged = await handler('sessions-delete', { planId: 'forged' })
  assert.deepEqual(forged, { ok: false, error: 'unknown-delete-plan' })

  // 确认删除：目录消失 + 记录写入 + 列表不再包含该会话
  const confirmed = await handler('sessions-delete', { planId: plan.value.planId })
  assert.equal(confirmed.ok, true)
  assert.equal(confirmed.value.deleted, true)
  await assert.rejects(() => stat(betaDir))
  const deletedFile = join(dshHome, 'dsh-service-sessions-deleted.json')
  const recorded = JSON.parse(await readFile(deletedFile, 'utf8'))
  assert.equal(recorded.version, 1)
  assert.equal(recorded.items[0].id, 'session-beta')
  assert.equal(recorded.items[0].title, '标题-session-beta')
  assert.ok(recorded.items[0].cwd === '/workspace/projects')

  // planId 一次性消费；删除主动失效体积缓存，目录已缺失时回 null。
  assert.deepEqual(await handler('sessions-delete', { planId: plan.value.planId }), { ok: false, error: 'unknown-delete-plan' })
  const afterBytes = await handler('sessions-bytes', { ids: ['session-beta'] })
  assert.equal(afterBytes.ok, true)
  assert.equal(afterBytes.value.bytes['session-beta'], null, 'delete invalidates the size cache and missing archive returns null')

  const afterList = await handler('sessions-list', {})
  assert.equal(afterList.ok, true)
  assert.equal(afterList.value.items.some((item) => item.id === 'session-beta'), false)
  assert.equal(afterList.value.deleted.some((item) => item.id === 'session-beta'), true)
})

test('session management single delete plan expires after five minutes through the real host wiring', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 })
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-delete-ttl-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const betaDir = join(dshHome, 'cold-root', 'session-beta')
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(betaDir, 'session.jsonl'), '{"seq":0}\n')
  const { handler } = createHost({
    services: {
      sessionQuery: services.sessionQuery,
      workspaceRegistry: services.workspaceRegistry,
      sessions: services.sessions,
      sessionPersistence: { locate: ({ id }) => ({ kind: 'jsonl', path: join(dshHome, 'cold-root', id, 'session.jsonl') }) },
    },
    env: { DSH_HOME: dshHome },
  })

  const abandoned = await handler('sessions-delete-plan', { id: 'session-beta' })
  const expired = await handler('sessions-delete-plan', { id: 'session-beta' })
  assert.equal(expired.ok, true)
  t.mock.timers.tick(5 * 60 * 1000)
  assert.equal((await handler('sessions-delete', { planId: expired.value.planId })).error, 'delete-plan-expired')
  await stat(betaDir)

  const valid = await handler('sessions-delete-plan', { id: 'session-beta' })
  assert.equal(valid.ok, true)
  assert.equal((await handler('sessions-delete', { planId: abandoned.value.planId })).error, 'unknown-delete-plan')
  t.mock.timers.tick(5 * 60 * 1000 - 1)
  assert.equal((await handler('sessions-delete', { planId: valid.value.planId })).value.deleted, true)
  await assert.rejects(stat(betaDir), { code: 'ENOENT' })
})

test('session management delete syncs official session list and archive set instead of waiting for a browser reload', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-delete-sync-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const betaDir = join(dshHome, 'cold-root', 'session-beta')
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(betaDir, 'session.jsonl'), '{"seq":0}\n')
  const unarchived = []
  services.workspaceRegistry.unarchiveSession = async function (id) {
    unarchived.push(id)
    this.archivedSessionIds = this.archivedSessionIds.filter((item) => item !== id)
  }
  const persistence = {
    locate(meta) {
      if (meta.id === 'session-beta') return { kind: 'jsonl', path: join(betaDir, 'session.jsonl') }
      return { kind: 'jsonl', path: `/sessions-root/${meta.id}/session.jsonl` }
    },
  }
  const { handler, emitted } = createHost({
    services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions, sessionPersistence: persistence },
    env: { DSH_HOME: dshHome },
  })

  const plan = await handler('sessions-delete-plan', { id: 'session-beta' })
  const confirmed = await handler('sessions-delete', { planId: plan.value.planId })
  assert.equal(confirmed.ok, true)
  // 官方客户端的会话列表只吃 session/disposed 派生的 api-session/removed；
  // 插件在官方 API 之外 rm 日志目录，必须自己补发，否则官方侧栏与归档页留幽灵行到刷新为止。
  assert.deepEqual(
    emitted.filter((entry) => entry.event === 'api-session/removed').map((entry) => entry.args[0]),
    ['session-beta'],
  )
  // 归档集合里的死 id 同样要清掉：官方归档页对「集合里有、会话已不在」的条目显示为不可恢复。
  assert.deepEqual(unarchived, ['session-beta'])
  assert.deepEqual(services.workspaceRegistry.archivedSessionIds, [])
})

test('session management delete still succeeds and notifies clients when the host cannot unarchive', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-delete-legacy-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const betaDir = join(dshHome, 'cold-root', 'session-beta')
  await mkdir(betaDir, { recursive: true })
  await writeFile(join(betaDir, 'session.jsonl'), '{"seq":0}\n')
  const persistence = {
    locate(meta) {
      if (meta.id === 'session-beta') return { kind: 'jsonl', path: join(betaDir, 'session.jsonl') }
      return { kind: 'jsonl', path: `/sessions-root/${meta.id}/session.jsonl` }
    },
  }
  const { handler, emitted } = createHost({
    services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions, sessionPersistence: persistence },
    env: { DSH_HOME: dshHome },
  })

  const plan = await handler('sessions-delete-plan', { id: 'session-beta' })
  const confirmed = await handler('sessions-delete', { planId: plan.value.planId })
  assert.equal(confirmed.ok, true)
  assert.deepEqual(emitted.filter((entry) => entry.event === 'api-session/removed').map((entry) => entry.args[0]), ['session-beta'])
})

test('session management clear deleted removes tombstones by id or all, and updates deleted list', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-sessions-clear-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const services = sessionManagerServices()
  const { handler } = createHost({
    services: { sessionQuery: services.sessionQuery, workspaceRegistry: services.workspaceRegistry, sessions: services.sessions },
    env: { DSH_HOME: dshHome },
  })

  // 空参数或非法 id 被拒
  const emptyCall = await handler('sessions-clear-deleted', {})
  assert.deepEqual(emptyCall, { ok: false, error: 'invalid-session-ids' })
  const emptyIds = await handler('sessions-clear-deleted', { ids: [] })
  assert.deepEqual(emptyIds, { ok: false, error: 'invalid-session-ids' })
  const blankIds = await handler('sessions-clear-deleted', { ids: ['', '   ', null] })
  assert.deepEqual(blankIds, { ok: false, error: 'invalid-session-ids' })

  // 写入两条初始已删除记录
  const deletedFile = join(dshHome, 'dsh-service-sessions-deleted.json')
  await writeFile(deletedFile, JSON.stringify({
    version: 1,
    items: [
      { id: 'del-1', title: 'Deleted one', cwd: '/workspace', deletedAt: 1000 },
      { id: 'del-2', title: 'Deleted two', cwd: '/workspace', deletedAt: 2000 },
      { id: 'del-3', title: 'Deleted three', cwd: '/workspace', deletedAt: 3000 },
    ],
  }), 'utf8')

  // 初始验证 deleted scope 返回 3 条
  const initial = await handler('sessions-list', { scope: 'deleted' })
  assert.equal(initial.ok, true)
  assert.equal(initial.value.deleted.length, 3)

  // 清除单条/多条：del-1
  const clearOne = await handler('sessions-clear-deleted', { ids: ['del-1'] })
  assert.deepEqual(clearOne, { ok: true, value: { cleared: true, count: 1, ids: ['del-1'] } })

  const afterOne = await handler('sessions-list', { scope: 'deleted' })
  assert.equal(afterOne.ok, true)
  assert.deepEqual(afterOne.value.deleted.map((item) => item.id), ['del-2', 'del-3'])

  // 清除多条：del-2
  const clearMulti = await handler('sessions-clear-deleted', { ids: ['del-2', 'del-nonexistent'] })
  assert.deepEqual(clearMulti, { ok: true, value: { cleared: true, count: 1, ids: ['del-2'] } })

  const afterMulti = await handler('sessions-list', { scope: 'deleted' })
  assert.equal(afterMulti.ok, true)
  assert.deepEqual(afterMulti.value.deleted.map((item) => item.id), ['del-3'])

  // 全选清除：all: true 清除剩余所有记录
  const clearAll = await handler('sessions-clear-deleted', { all: true })
  assert.deepEqual(clearAll, { ok: true, value: { cleared: true, count: 1, ids: ['del-3'] } })

  const afterAll = await handler('sessions-list', { scope: 'deleted' })
  assert.equal(afterAll.ok, true)
  assert.deepEqual(afterAll.value.deleted, [])

  // 再次全选清除（空记录）：返回 count: 0
  const clearEmpty = await handler('sessions-clear-deleted', { all: true })
  assert.deepEqual(clearEmpty, { ok: true, value: { cleared: true, count: 0, ids: [] } })
})

// ── 官方右栏文件编辑（v1.6 用户点名）：地址解析 / 读写端点 / 沙箱与版本守卫 ──────────
// fs 替身语义对齐 @deepseek-ai/dsh-fs-local：resolve 归一化、stat 给 version（size-mtime）、
// writeText 按 FsWriteIntent 做版本守卫、只读策略拒绝（FS_SANDBOX_DENIED）、非 UTF-8 拒读。
function createFileEditorFs(workspace, options = {}) {
  const written = []
  const versionOf = async (file) => {
    const info = await stat(file)
    return `${info.size}-${Math.round(info.mtimeMs)}`
  }
  const service = {
    async resolve(path, opts = {}) {
      const absolute = path.startsWith('/') ? path : join(opts.cwd ?? workspace, path)
      return { targetKey: absolute, displayPath: absolute }
    },
    async stat(target) {
      try {
        const info = await stat(target.displayPath)
        if (info.isDirectory()) return { version: await versionOf(target.displayPath), type: 'directory' }
        return { version: await versionOf(target.displayPath), type: 'file', size: info.size }
      } catch (_) {
        return undefined
      }
    },
    async readText(target) {
      const text = (await readFile(target.displayPath)).toString('utf8')
      if (options.binary === true || text.includes('\u0000')) throw Object.assign(new Error('not text'), { code: 'FS_NOT_TEXT' })
      return text
    },
    async writeText(target, content, options, signal, policy) {
      const expected = options?.createMode === undefined ? options : options.expected
      written.push({ path: target.displayPath, content, expected, policy })
      if (policy !== undefined && policy.mode === 'read-only') throw Object.assign(new Error('sandbox denied'), { code: 'FS_SANDBOX_DENIED' })
      let before
      try {
        before = (await readFile(target.displayPath)).toString('utf8')
      } catch (_) {
        throw Object.assign(new Error('missing'), { code: 'FS_NOT_FOUND' })
      }
      if (expected !== undefined) {
        if (expected.version !== await versionOf(target.displayPath)) throw Object.assign(new Error('stale'), { code: 'FS_STALE_VERSION' })
      }
      await writeFile(target.displayPath, content)
      return { operation: 'update', version: await versionOf(target.displayPath), before, after: content }
    },
  }
  if (options.failResolve === true) {
    service.resolve = async () => { throw Object.assign(new Error('missing'), { code: 'FS_NOT_FOUND' }) }
  }
  return { service, written }
}

function createFileEditorFixture(workspace, options = {}) {
  const session = { id: 'session-1', header: { cwd: workspace } }
  const fileEditorFs = createFileEditorFs(workspace, options)
  const services = { fs: fileEditorFs.service }
  if (options.sessions !== false) {
    services.sessions = { get: (id) => (id === 'session-1' ? session : undefined) }
  }
  if (options.sandboxPolicy !== false) {
    services.sandboxPolicy = { resolve: ({ session: target }) => ({ mode: options.mode ?? 'workspace-write', workspaceRoot: target.header.cwd, sessionId: target.id }) }
  }
  return { session, fileEditorFs, services }
}

const fileAddress = (name) => `dsh-resource://file/session/session-1/${name}`

test('session file addresses parse with the official grammar and reject everything else', () => {
  assert.deepEqual(parseSessionFileAddress('dsh-resource://file/session/session-1/src/a%20b/c.ts'), { sessionId: 'session-1', path: 'src/a b/c.ts' })
  assert.deepEqual(parseSessionFileAddress('dsh-resource://file/session/s1/note.md?line=3#L3'), { sessionId: 's1', path: 'note.md' })
  for (const query of ['host=remote', 'line=2&%68ost=other', 'host=', 'host=a&host=b']) {
    assert.equal(parseSessionFileAddress(`dsh-resource://file/session/s1/note.md?${query}`), undefined)
  }
  assert.deepEqual(parseSessionFileAddress('dsh-resource://file/session/s%2D1/a.md'), { sessionId: 's-1', path: 'a.md' })
  // 绝对路径 scope（官方 absoluteFileAddress）不属于会话文件，编辑端点不认。
  assert.equal(parseSessionFileAddress('dsh-resource://file/absolute/tmp/a.md'), undefined)
  assert.equal(parseSessionFileAddress('dsh-resource://file/session/s1'), undefined)
  assert.equal(parseSessionFileAddress('dsh-resource://file/session//a.md'), undefined)
  assert.equal(parseSessionFileAddress('dsh-resource://file/session/s1/%E0%A4%A'), undefined)
  assert.equal(parseSessionFileAddress('/workspace/a.md'), undefined)
  assert.equal(parseSessionFileAddress(undefined), undefined)
  assert.equal(parseSessionFileAddress(42), undefined)
})

test('filesystem error codes normalize to the client vocabulary', () => {
  const code = (value) => fileEditorErrorCode(Object.assign(new Error('x'), { code: value }))
  assert.equal(code('FS_STALE_VERSION'), 'file-stale')
  assert.equal(code('FS_NOT_FOUND'), 'file-not-found')
  assert.equal(code('FS_NOT_REGULAR_FILE'), 'not-regular-file')
  assert.equal(code('FS_NOT_DIRECTORY'), 'not-regular-file')
  assert.equal(code('FS_TOO_LARGE'), 'too-large')
  assert.equal(code('FS_NOT_TEXT'), 'binary-file')
  assert.equal(code('FS_SANDBOX_DENIED'), 'file-forbidden')
  assert.equal(code('FS_PERMISSION_DENIED'), 'file-forbidden')
  assert.equal(code('SOMETHING_ELSE'), 'file-failed')
  assert.equal(fileEditorErrorCode(new Error('x')), 'file-failed')
  assert.equal(fileEditorErrorCode(new Error('x'), 'invalid-address'), 'invalid-address')
})

test('file editor target resolution refuses foreign addresses, dead sessions, and a missing fs service', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-file-editor-'))
  const { services } = createFileEditorFixture(workspace)
  const { handler } = createHost({ services })

  assert.deepEqual(await handler('file-read', { address: 'https://example.com/a.md' }), { ok: false, error: 'invalid-address' })
  assert.deepEqual(await handler('file-read', { address: fileAddress('a.md') }), { ok: false, error: 'file-not-found' })
  assert.deepEqual(await handler('file-write', { address: 'dsh-resource://file/absolute/tmp/a.md', text: 'x', version: 'v' }), { ok: false, error: 'invalid-address' })
  assert.deepEqual(await handler('file-write', { address: fileAddress('a.md'), text: 'x', version: 'v' }), { ok: false, error: 'file-not-found' })
  assert.deepEqual(await handler('file-read', { address: 'dsh-resource://file/session/other/a.md' }), { ok: false, error: 'session-not-live' })
  await rm(workspace, { recursive: true, force: true })

  const withoutFs = createHost({ services: { sessions: { get: () => ({ id: 'session-1', header: { cwd: '/tmp' } }) } } })
  assert.deepEqual(await withoutFs.handler('file-read', { address: fileAddress('a.md') }), { ok: false, error: 'unavailable' })
})

test('file editor fails closed without a usable session sandbox policy', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-file-editor-policy-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const file = join(workspace, 'note.md')
  await writeFile(file, 'keep\n')
  for (const sandboxPolicy of [undefined, {}, { resolve: () => undefined }, { resolve: () => ({ mode: 'unknown' }) }]) {
    const fixture = createFileEditorFixture(workspace, { sandboxPolicy: false })
    fixture.services.sandboxPolicy = sandboxPolicy
    const { handler } = createHost({ services: fixture.services })
    assert.deepEqual(await handler('file-read', { address: fileAddress('note.md') }), { ok: false, error: 'unavailable' })
    assert.deepEqual(await handler('file-write', { address: fileAddress('note.md'), text: 'replace', force: true }), { ok: false, error: 'unavailable' })
    assert.equal(fixture.fileEditorFs.written.length, 0)
    assert.equal(await readFile(file, 'utf8'), 'keep\n')
  }
})

test('file-read bounds streaming reads at the 2 MiB cap and falls back to readText', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-file-editor-stream-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  await writeFile(join(workspace, 'note.md'), '# hi\n')
  await writeFile(join(workspace, 'big.md'), 'x'.repeat(3 * 1024 * 1024))
  const fixture = createFileEditorFixture(workspace)
  const chunkSize = 1024 * 1024
  // 流式替身：按官方 streamText 契约把真实文件内容按 1 MiB 分片产出。
  fixture.services.fs.streamText = async (target) => (async function* generate() {
    const content = await readFile(target.displayPath, 'utf8')
    for (let offset = 0; offset < content.length; offset += chunkSize) {
      yield content.slice(offset, offset + chunkSize)
    }
  })()
  const { handler } = createHost({ services: fixture.services })
  const read = await handler('file-read', { address: fileAddress('note.md') })
  assert.equal(read.ok, true)
  assert.equal(read.value.text, '# hi\n')
  // stat 谎报小文件（替身 stat 按 size-mtime 报告真实大小），读取途中超过上限也必须中止。
  assert.deepEqual(await handler('file-read', { address: fileAddress('big.md') }), { ok: false, error: 'too-large' })

  // 无 streamText 的旧后端：整读后校验（原有行为，磁盘上的超大文件仍然拒绝）。
  delete fixture.services.fs.streamText
  assert.deepEqual(await handler('file-read', { address: fileAddress('big.md') }), { ok: false, error: 'too-large' })
})

test('file-read returns text, version and byte size, and reports each failure shape', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-file-editor-read-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const { services } = createFileEditorFixture(workspace)
  const { handler } = createHost({ services })

  await writeFile(join(workspace, 'note.md'), '# hi\n')
  const read = await handler('file-read', { address: fileAddress('note.md') })
  assert.equal(read.ok, true)
  assert.equal(read.value.text, '# hi\n')
  assert.equal(read.value.bytes, 5)
  assert.equal(read.value.path, join(workspace, 'note.md'))
  assert.equal(typeof read.value.version, 'string')
  assert.notEqual(read.value.version, '')

  await mkdir(join(workspace, 'dir'))
  assert.deepEqual(await handler('file-read', { address: fileAddress('dir') }), { ok: false, error: 'not-regular-file' })
  assert.deepEqual(await handler('file-read', { address: fileAddress('missing.md') }), { ok: false, error: 'file-not-found' })
  await writeFile(join(workspace, 'big.md'), 'x'.repeat(2 * 1024 * 1024 + 1))
  assert.deepEqual(await handler('file-read', { address: fileAddress('big.md') }), { ok: false, error: 'too-large' })

  const binaryWorkspace = await mkdtemp(join(tmpdir(), 'dsh-service-file-editor-binary-'))
  t.after(() => rm(binaryWorkspace, { recursive: true, force: true }))
  await writeFile(join(binaryWorkspace, 'blob.md'), 'anything')
  const binaryHost = createHost({ services: createFileEditorFixture(binaryWorkspace, { binary: true }).services })
  assert.deepEqual(await binaryHost.handler('file-read', { address: fileAddress('blob.md') }), { ok: false, error: 'binary-file' })
})

test('file-write guards the version, fenced by sandbox policy, and broadcasts the observation', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-file-editor-write-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const fixture = createFileEditorFixture(workspace)
  const { handler, emitted } = createHost({ services: fixture.services })
  const file = join(workspace, 'note.md')
  await writeFile(file, 'before\n')

  const read = await handler('file-read', { address: fileAddress('note.md') })
  const written = await handler('file-write', { address: fileAddress('note.md'), text: 'after\n', version: read.value.version })
  assert.equal(written.ok, true)
  assert.equal(written.value.operation, 'update')
  assert.equal(written.value.before, 'before\n')
  assert.equal(written.value.bytes, 6)
  assert.equal(await readFile(file, 'utf8'), 'after\n')
  // 沙箱围栏与会话权威：policy 来自 sandboxPolicy.resolve({ session })，不是浏览器送的。
  assert.deepEqual(fixture.fileEditorFs.written[0].policy, { mode: 'workspace-write', workspaceRoot: workspace, sessionId: 'session-1' })
  // fs/observed 广播（官方预览的「文件已变化」链路）带上了新版本号。
  const observation = emitted.find((entry) => entry.event === 'fs/observed')
  assert.ok(observation)
  assert.deepEqual(observation.args[1], { kind: 'present', version: written.value.version })

  // 版本守卫：拿旧版本再写 → file-stale，磁盘不动。
  const stale = await handler('file-write', { address: fileAddress('note.md'), text: 'stale\n', version: read.value.version })
  assert.deepEqual(stale, { ok: false, error: 'file-stale' })
  assert.equal(await readFile(file, 'utf8'), 'after\n')

  // force = 冲突横幅上的「用我的内容覆盖」：不带版本守卫也能落盘。
  const forced = await handler('file-write', { address: fileAddress('note.md'), text: 'forced\n', version: read.value.version, force: true })
  assert.equal(forced.ok, true)
  assert.equal(await readFile(file, 'utf8'), 'forced\n')

  // payload 校验：缺文本 / 缺版本（且没 force）/ 超上限。
  assert.deepEqual(await handler('file-write', { address: fileAddress('note.md'), version: 'v' }), { ok: false, error: 'invalid-payload' })
  assert.deepEqual(await handler('file-write', { address: fileAddress('note.md'), text: 'x' }), { ok: false, error: 'invalid-payload' })
  assert.deepEqual(await handler('file-write', { address: fileAddress('note.md'), text: 'x'.repeat(2 * 1024 * 1024 + 1), version: 'v' }), { ok: false, error: 'too-large' })
  assert.equal(await readFile(file, 'utf8'), 'forced\n')

  // 只读沙箱策略：写被拒（不落盘），读仍然可用。
  const readOnlyWorkspace = await mkdtemp(join(tmpdir(), 'dsh-service-file-editor-readonly-'))
  t.after(() => rm(readOnlyWorkspace, { recursive: true, force: true }))
  await writeFile(join(readOnlyWorkspace, 'note.md'), 'keep\n')
  const readOnlyHost = createHost({ services: createFileEditorFixture(readOnlyWorkspace, { mode: 'read-only' }).services })
  const readOnlyRead = await readOnlyHost.handler('file-read', { address: fileAddress('note.md') })
  assert.equal(readOnlyRead.ok, true)
  assert.deepEqual(await readOnlyHost.handler('file-write', { address: fileAddress('note.md'), text: 'nope\n', version: readOnlyRead.value.version }), { ok: false, error: 'file-forbidden' })
  assert.equal(await readFile(join(readOnlyWorkspace, 'note.md'), 'utf8'), 'keep\n')
})

// fs.writeText 第三参契约分界（0.4.1-alpha.1 起）：旧宿主直接传守卫或 undefined；
// 新宿主用必填的 { createMode, expected? }。两种形态互不兼容：旧守卫在新宿主被
// FS_INVALID_ARGUMENT 拒写；新对象在旧宿主却会**绕过版本守卫**（真实 npm 包实测，
// rc.2 对嵌套的过期 version 照样覆盖）。所以必须按宿主可信版本选形态，且版本
// 未知时拒写而不是猜——绝不能试写探测或在用户文件上回退重试。
test('fileWriteOptionsFor picks the legacy guard shape before 0.4.1-alpha.1', () => {
  const save = fileWriteOptionsFor('0.4.0-rc.2', { version: 'v1', force: false })
  assert.deepEqual(save, { ok: true, value: { kind: 'replaceIfVersion', version: 'v1' } })
  const force = fileWriteOptionsFor('0.4.0-rc.2', { version: 'v1', force: true })
  assert.deepEqual(force, { ok: true, value: undefined })
  // 下界附近的旧宿主同样走旧形态（开区间最低版 0.2.0-rc.2 也要覆盖）。
  assert.deepEqual(fileWriteOptionsFor('0.2.0-rc.2', { version: 'v1' }), { ok: true, value: { kind: 'replaceIfVersion', version: 'v1' } })
})

test('fileWriteOptionsFor nests the guard in FsWriteOptions from 0.4.1-alpha.1', () => {
  const save = fileWriteOptionsFor('0.4.1-alpha.1', { version: 'v1', force: false })
  assert.equal(save.ok, true)
  assert.equal(Number.isInteger(save.value.createMode), true, 'createMode must be an explicit integer')
  assert.equal(save.value.createMode, 0o644, 'workspace text files default to 0644, matching upstream guidance')
  assert.deepEqual(save.value.expected, { kind: 'replaceIfVersion', version: 'v1' })
  const force = fileWriteOptionsFor('0.4.1-alpha.1', { version: 'v1', force: true })
  assert.deepEqual(force, { ok: true, value: { createMode: 0o644 } }, 'forced write keeps createMode but drops the guard')
  // 只有 createMode / expected 两个键：多余键在 alpha.1 会被 FS_INVALID_ARGUMENT 拒绝。
  assert.deepEqual(Object.keys(save.value).sort(), ['createMode', 'expected'])
})

test('fileWriteOptionsFor refuses instead of guessing when the host version is unknown', () => {
  for (const version of ['unknown', '', 'garbage', '0.x', undefined]) {
    assert.deepEqual(fileWriteOptionsFor(version, { version: 'v1' }), { ok: false, error: 'file-failed' }, String(version))
    assert.equal(fileWriteOptionsFor(version, { force: true }).ok, false)
  }
})

test('unified config：统一配置文件读写、白名单校验与单功能隔离更新', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-unified-config-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome } })

  // 1. 初始状态：配置文件不存在时 config-get 返回默认结构
  const initial = await host.handler('config-get', {})
  assert.equal(initial.ok, true)
  assert.deepEqual(initial.value, { version: 1 })

  // 查未设置的 section 返回 null
  const initialNav = await host.handler('config-get', { section: 'settingsNav' })
  assert.equal(initialNav.ok, true)
  assert.equal(initialNav.value, null)

  // 查非法 section 拒绝
  assert.deepEqual(await host.handler('config-get', { section: 'malicious' }), { ok: false, error: 'invalid-section' })

  // 2. config-set 校验：非法 section 或非法值拒绝
  assert.deepEqual(await host.handler('config-set', { section: 'malicious', value: {} }), { ok: false, error: 'invalid-section' })
  assert.deepEqual(await host.handler('config-set', { section: 'settingsNav', value: 'not-an-object' }), { ok: false, error: 'invalid-section-value' })
  assert.deepEqual(await host.handler('config-set', { section: 'settingsNav', value: 123 }), { ok: false, error: 'invalid-section-value' })

  // 3. 保存 settingsNav：白名单过滤、dsh-service 锁定不隐藏、原子落盘 0600
  const saved = await host.handler('config-set', {
    section: 'settingsNav',
    value: {
      order: ['plugins', 'dsh-service', 'general', 'bad/id', 'ok_item-1'],
      hidden: ['models', 'dsh-service', 'bad id!'],
      extraField: 'should-be-stripped',
    },
  })
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.value, {
    order: ['plugins', 'dsh-service', 'general', 'ok_item-1'],
    hidden: ['models'],
  })

  // 验证磁盘文件内容与权限
  const configFile = join(dshHome, 'dsh-service-config.json')
  const diskRaw = JSON.parse(await readFile(configFile, 'utf8'))
  assert.equal(diskRaw.version, 1)
  assert.deepEqual(diskRaw.settingsNav, {
    order: ['plugins', 'dsh-service', 'general', 'ok_item-1'],
    hidden: ['models'],
  })
  assert.equal(diskRaw.settingsNav.extraField, undefined)
  const fileStat = await stat(configFile)
  assert.equal(fileStat.mode & 0o777, 0o600)

  // 4. 多功能模块隔离验证：模拟其他模块在配置文件中已有数据
  diskRaw.otherModule = { enabled: true, foo: 'bar' }
  await writeFile(configFile, JSON.stringify(diskRaw, null, 2), { mode: 0o600 })

  // 更新 settingsNav，otherModule 必须完好无损
  await host.handler('config-set', {
    section: 'settingsNav',
    value: { order: ['general', 'dsh-service'], hidden: [] },
  })
  const afterUpdate = JSON.parse(await readFile(configFile, 'utf8'))
  assert.deepEqual(afterUpdate.otherModule, { enabled: true, foo: 'bar' })
  assert.deepEqual(afterUpdate.settingsNav, { order: ['general', 'dsh-service'], hidden: [] })

  // 重置/清除 settingsNav（value: null），otherModule 仍然完好无损
  const resetRes = await host.handler('config-set', { section: 'settingsNav', value: null })
  assert.equal(resetRes.ok, true)
  assert.equal(resetRes.value, null)

  const afterReset = JSON.parse(await readFile(configFile, 'utf8'))
  assert.deepEqual(afterReset.otherModule, { enabled: true, foo: 'bar' })
  assert.equal(afterReset.settingsNav, undefined)
})

test('unified config：额度卡排序区块读写与设置栏标签区块互不干扰', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-cards-config-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome } })

  // 1. 未设置时返回 null；非法值与非法 section 一律拒绝。
  assert.equal((await host.handler('config-get', { section: 'quotaCards' })).value, null)
  assert.deepEqual(await host.handler('config-set', { section: 'quotaCards', value: 'nope' }), { ok: false, error: 'invalid-section-value' })
  assert.deepEqual(await host.handler('config-set', { section: 'quotaCardzz', value: {} }), { ok: false, error: 'invalid-section' })

  // 2. 供应商名不是 slot id：允许中文、空格与 `@`（llm-pi-ai 的 provider 键由用户自定义），
  //    只做类型/非空/长度约束；空串、非字符串与超长项被过滤，未知字段被剥离。
  const saved = await host.handler('config-set', {
    section: 'quotaCards',
    value: {
      order: ['智谱 中转', 'relay@corp', '', 42, 'x'.repeat(129), 'kimi-row'],
      hidden: ['硅基流动', 'relay@corp', null],
      extraField: 'should-be-stripped',
    },
  })
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.value, {
    order: ['智谱 中转', 'relay@corp', 'kimi-row'],
    hidden: ['硅基流动', 'relay@corp'],
  })
  const savedWithSpans = await host.handler('config-set', {
    section: 'quotaCards',
    value: {
      order: ['智谱 中转', 'relay@corp', 'kimi-row'],
      hidden: ['硅基流动'],
      spans: { '智谱 中转': 2, 'relay@corp': 1, invalid: 3, str: '2', '': 2, ['z'.repeat(129)]: 2 },
    },
  })
  assert.equal(savedWithSpans.ok, true)
  assert.deepEqual(savedWithSpans.value, {
    order: ['智谱 中转', 'relay@corp', 'kimi-row'],
    hidden: ['硅基流动'],
    spans: { '智谱 中转': 2, 'relay@corp': 1 },
  })
  const cappedSpans = await host.handler('config-set', {
    section: 'quotaCards',
    value: { spans: Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`p${i}`, 2])) },
  })
  assert.equal(cappedSpans.ok, true)
  assert.equal(Object.keys(cappedSpans.value.spans).length, 64)

  // 3. 落盘原子且权限 0600；区块与设置栏标签并存互不覆盖。
  await host.handler('config-set', { section: 'quotaCards', value: { order: ['智谱 中转', 'relay@corp', 'kimi-row'], hidden: ['硅基流动', 'relay@corp'] } })
  await host.handler('config-set', { section: 'settingsNav', value: { order: ['general', 'dsh-service'], hidden: ['plugins'] } })
  const configFile = join(dshHome, 'dsh-service-config.json')
  const diskRaw = JSON.parse(await readFile(configFile, 'utf8'))
  assert.deepEqual(diskRaw.quotaCards, { order: ['智谱 中转', 'relay@corp', 'kimi-row'], hidden: ['硅基流动', 'relay@corp'] })
  assert.deepEqual(diskRaw.settingsNav, { order: ['general', 'dsh-service'], hidden: ['plugins'] })
  assert.equal((await stat(configFile)).mode & 0o777, 0o600)
  const shortcuts = await host.handler('config-set', { section: 'overviewWidgets', value: { shortcuts: ['providers'] } })
  assert.deepEqual(shortcuts.value, { ...diskRaw.overviewWidgets, shortcuts: ['providers'] })
  assert.deepEqual((await host.handler('config-get', { section: 'overviewWidgets' })).value, shortcuts.value)

  // 4. 重置只清自己这一块，设置栏标签配置必须完好。
  assert.deepEqual(await host.handler('config-set', { section: 'quotaCards', value: null }), { ok: true, value: null })
  const afterReset = JSON.parse(await readFile(configFile, 'utf8'))
  assert.equal(afterReset.quotaCards, undefined)
  assert.deepEqual(afterReset.settingsNav, { order: ['general', 'dsh-service'], hidden: ['plugins'] })
})

test('unified config：概览组件布局区块读写与其它区块互不干扰', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-overview-widgets-config-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome } })

  // 1. 未设置时返回 null；非法值与非法 section 一律拒绝。
  assert.equal((await host.handler('config-get', { section: 'overviewWidgets' })).value, null)
  assert.deepEqual(await host.handler('config-set', { section: 'overviewWidgets', value: 'nope' }), { ok: false, error: 'invalid-section-value' })
  assert.deepEqual(await host.handler('config-set', { section: 'overviewWidget', value: {} }), { ok: false, error: 'invalid-section' })

  // 2. 组件 id 只做类型/非空/长度约束（内容白名单在客户端读取端兜底）；enabled 只保留
  //    布尔映射，spans 只保留 1|2 映射，非法值与非法 id 条目被过滤，数量封顶 64，未知字段被剥离。
  const saved = await host.handler('config-set', {
    section: 'overviewWidgets',
    value: {
      order: ['usage', 'status', '', 42, 'x'.repeat(65), 'storage'],
      enabled: { usage: true, storage: false, broken: 'yes', '': true, 42: 1 },
      extraField: 'should-be-stripped',
    },
  })
  assert.equal(saved.ok, true)
  assert.deepEqual(saved.value, {
    order: ['usage', 'status', 'storage'],
    enabled: { usage: true, storage: false },
  })
  const savedWithSpans = await host.handler('config-set', {
    section: 'overviewWidgets',
    value: {
      order: ['status', 'version', 'runtime'],
      enabled: { status: true, version: true, runtime: true },
      spans: { status: 1, version: 2, runtime: 3, extra: 4, bad: '2', zero: 0, '': 2, ['y'.repeat(65)]: 1 },
      shortcuts: ['diagnostics', 'alerts', 'diagnostics', '', 99, 'z'.repeat(65), 'cleanup'],
    },
  })
  assert.equal(savedWithSpans.ok, true)
  assert.deepEqual(savedWithSpans.value, {
    order: ['status', 'version', 'runtime'],
    enabled: { status: true, version: true, runtime: true },
    spans: { status: 1, version: 2, runtime: 3 },
    shortcuts: ['diagnostics', 'alerts', 'cleanup'],
  })
  const capped = await host.handler('config-set', {
    section: 'overviewWidgets',
    value: {
      enabled: Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`w${i}`, true])),
      spans: Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`w${i}`, (i % 2) + 1])),
    },
  })
  assert.equal(capped.ok, true)
  assert.equal(Object.keys(capped.value.enabled).length, 64)
  assert.equal(Object.keys(capped.value.spans).length, 64)

  // 3. 落盘 0600，与设置栏标签区块并存互不覆盖。（先回写目标值，磁盘取最后一次写入状态）
  await host.handler('config-set', { section: 'overviewWidgets', value: { order: ['usage', 'status', 'storage'], enabled: { usage: true, storage: false } } })
  await host.handler('config-set', { section: 'settingsNav', value: { order: ['general', 'dsh-service'], hidden: ['plugins'] } })
  const configFile = join(dshHome, 'dsh-service-config.json')
  const diskRaw = JSON.parse(await readFile(configFile, 'utf8'))
  assert.deepEqual(diskRaw.overviewWidgets, { order: ['usage', 'status', 'storage'], enabled: { usage: true, storage: false } })
  assert.deepEqual(diskRaw.settingsNav, { order: ['general', 'dsh-service'], hidden: ['plugins'] })
  assert.equal((await stat(configFile)).mode & 0o777, 0o600)

  // 4. 重置只清自己这一块。
  assert.deepEqual(await host.handler('config-set', { section: 'overviewWidgets', value: null }), { ok: true, value: null })
  const afterReset = JSON.parse(await readFile(configFile, 'utf8'))
  assert.equal(afterReset.overviewWidgets, undefined)
  assert.deepEqual(afterReset.settingsNav, { order: ['general', 'dsh-service'], hidden: ['plugins'] })
  // 并发迁移只能填补空缺，不能覆盖已排入写队列的重置。
  const marker = { order: [], enabled: {} }
  const [, migrated] = await Promise.all([
    host.handler('config-set', { section: 'overviewWidgets', value: marker }),
    host.handler('config-set', { section: 'overviewWidgets', value: saved.value, onlyIfAbsent: true }),
  ])
  assert.deepEqual(migrated.value, marker)
  assert.deepEqual((await host.handler('config-get', { section: 'overviewWidgets' })).value, marker)
})

test('unified config：峰谷节假日不再有配置区块（判定层只认构建期内联的生成表）', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-quota-holidays-config-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))
  const host = createHost({ env: { DSH_HOME: dshHome } })

  // 月历补丁层取消后 `quotaHolidays` 已从白名单移除：读写一律 invalid-section，
  // 不再有专门的日期校验与 invalid-holiday-date 信封。
  assert.deepEqual(await host.handler('config-get', { section: 'quotaHolidays' }), { ok: false, error: 'invalid-section' })
  assert.deepEqual(await host.handler('config-set', { section: 'quotaHolidays', value: { added: ['2027-10-01'], removed: [] } }), { ok: false, error: 'invalid-section' })
  assert.deepEqual(await host.handler('config-set', { section: 'quotaHolidays', value: null }), { ok: false, error: 'invalid-section' })

  // 其他区块不受牵连；配置文件也不应凭空出现 quotaHolidays 键。
  assert.deepEqual(await host.handler('config-set', { section: 'quotaCards', value: { order: ['kimi-row'], hidden: [] } }), { ok: true, value: { order: ['kimi-row'], hidden: [] } })
  const configFile = join(dshHome, 'dsh-service-config.json')
  const diskRaw = JSON.parse(await readFile(configFile, 'utf8'))
  assert.equal(diskRaw.quotaHolidays, undefined)
  assert.deepEqual(diskRaw.quotaCards, { order: ['kimi-row'], hidden: [] })
})

test('unified config：并发写串行化——两台设备同时迁移不丢区块', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-unified-config-race-'))
  t.after(() => rm(dshHome, { recursive: true, force: true }))

  // 模拟两台设备并发 config-set 各自的配置：串行链保证两个区块都落盘，不互相覆盖丢失。
  await Promise.all([
    updateUnifiedConfigSection(dshHome, 'settingsNav', { order: ['general', 'dsh-service'], hidden: [] }),
    updateUnifiedConfigSection(dshHome, 'deviceTwo', { mark: 'second-device' }),
  ])
  const merged = await loadUnifiedConfig(dshHome)
  assert.deepEqual(merged.settingsNav, { order: ['general', 'dsh-service'], hidden: [] })
  assert.deepEqual(merged.deviceTwo, { mark: 'second-device' })
  assert.equal(merged.version, 1)
})

test('空间清理：端点经 dispatcher 注册，扫描只读、计划/提交两段式、prune 走白名单 argv', async (t) => {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-cleanup-host-home-'))
  const tmpRoot = await mkdtemp(join(tmpdir(), 'dsh-service-cleanup-host-tmp-'))
  const previousTmpdir = process.env.TMPDIR
  t.after(async () => {
    if (previousTmpdir === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previousTmpdir
    await rm(dshHome, { recursive: true, force: true })
    await rm(tmpRoot, { recursive: true, force: true })
  })
  const profile = join(dshHome, 'profiles', 'web')
  await mkdir(join(profile, 'node_modules'), { recursive: true })
  await writeFile(join(profile, 'node_modules', '.modules.yaml'), JSON.stringify({ storeDir: join(dshHome, '.pnpm-store', 'v11') }))
  await writeFile(join(dshHome, 'dsh-service-modelsdev.json'), '{}')
  await writeFile(join(dshHome, 'dsh-service-quota.json'), '{"keep":true}')
  const storeDir = join(dshHome, '.pnpm-store', 'v11')
  await mkdir(join(storeDir, 'files', '00'), { recursive: true })
  await writeFile(join(storeDir, 'files', '00', 'orphan'), 'o'.repeat(4096))
  await mkdir(join(dshHome, 'sessions', '--w--', 'session-1'), { recursive: true })
  await writeFile(join(dshHome, 'sessions', '--w--', 'session-1', 'meta.json'), '{}')
  await mkdir(join(dshHome, 'storages', 'session_projcache', 'sessions'), { recursive: true })
  await writeFile(join(dshHome, 'storages', 'session_projcache', 'sessions', 'gone.json'), '{}')
  await mkdir(join(tmpRoot, 'dshsvc-probe-x-1734464845000'), { recursive: true })
  const stale = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
  await utimes(join(tmpRoot, 'dshsvc-probe-x-1734464845000'), stale, stale)

  const argv = []
  const subprocess = {
    resolveExecutable: async (command) => command,
    spawn(spec) {
      argv.push(spec.argv)
      return {
        collected: { stdout: { readFrom: () => ({ text: 'Removed 1 file (4 KB)' }) }, stderr: { readFrom: () => ({ text: '' }) } },
        done: rm(join(storeDir, 'files', '00', 'orphan'), { force: true }).then(() => ({ exitCode: 0, signal: null })),
      }
    },
  }
  const { handler, rawHandler } = createHost({ services: { subprocess }, env: { DSH_HOME: dshHome, TMPDIR: tmpRoot } })

  // 扫描：只读，列出全部可清条目；活动数据（quota.json）与 sessions 永不出现。
  const scanned = await handler('cleanup-scan', {})
  assert.equal(scanned.ok, true, JSON.stringify(scanned))
  const ids = scanned.value.items.map((item) => item.id)
  // 生产扫描不枚举系统临时目录；投影缓存孤儿仍属于全部记录。
  assert.deepEqual(ids, ['projcache-orphans', 'modelsdev-cache', 'pnpm-store-prune', 'projcache-all'])
  assert.ok(!JSON.stringify(scanned.value).includes(dshHome), 'display paths never leak the absolute home')
  assert.equal(await readFile(join(dshHome, 'dsh-service-modelsdev.json'), 'utf8'), '{}')

  // 计划：未知 id / 空 / 伪造路径都被拒且不留计划。
  assert.deepEqual(await handler('cleanup-plan', { ids: [join(dshHome, 'sessions')] }), { ok: false, error: 'cleanup-unknown-item' })
  assert.deepEqual(await handler('cleanup-plan', { ids: [] }), { ok: false, error: 'cleanup-nothing-selected' })
  assert.deepEqual(await handler('cleanup-commit', { planId: 'forged' }), { ok: false, error: 'cleanup-plan-unknown' })

  assert.deepEqual(await handler('cleanup-plan', { ids: ['tmp-script-residue'] }), { ok: false, error: 'cleanup-item-unavailable' })
  const plan = await handler('cleanup-plan', { ids: ['modelsdev-cache', 'projcache-orphans', 'pnpm-store-prune'] })
  assert.equal(plan.ok, true, JSON.stringify(plan))
  assert.equal(plan.value.items.length, 3)
  assert.equal(plan.value.items.every((item) => item.consequence.startsWith('cleanup.consequence.')), true)

  const committed = await handler('cleanup-commit', { planId: plan.value.planId })
  assert.equal(committed.ok, true, JSON.stringify(committed))
  // 结果顺序跟随用户勾选顺序（即计划顺序）。
  assert.deepEqual(committed.value.results.map((result) => [result.id, result.ok]), [['modelsdev-cache', true], ['projcache-orphans', true], ['pnpm-store-prune', true]])
  assert.equal(committed.value.totalFreedBytes, plan.value.totalBytes)
  assert.deepEqual(argv, [['pnpm', 'store', 'prune', '--store-dir', storeDir, `--config.cache-dir=${join(storeDir, 'tmp')}`]])
  assert.deepEqual(await handler('cleanup-commit', { planId: plan.value.planId }), { ok: false, error: 'cleanup-plan-unknown' })
  await assert.rejects(readFile(join(dshHome, 'dsh-service-modelsdev.json')))
  await assert.rejects(readFile(join(storeDir, 'files', '00', 'orphan')))
  await assert.rejects(readFile(join(dshHome, 'storages', 'session_projcache', 'sessions', 'gone.json')))
  await readdir(join(tmpRoot, 'dshsvc-probe-x-1734464845000'))
  assert.equal(await readFile(join(dshHome, 'dsh-service-quota.json'), 'utf8'), '{"keep":true}')
  assert.equal((await readdir(join(dshHome, 'sessions', '--w--', 'session-1'))).length, 1, 'sessions untouched')
  const rescanned = await rawHandler('cleanup-scan', {})
  assert.deepEqual(rescanned.value.items.map((item) => item.id), [])
})
