import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../index.js'
import { createStrictContext } from './strict-context.js'
import {
  UPDATE_NETWORK_RETRY_COOLDOWN_MS,
  classifyUpdateNetworkError,
  createUpdateNetworkTracker,
} from '../update-network.js'

test('update network classifier accepts only transport failures', () => {
  const coded = (code) => Object.assign(new Error('transport failed'), { code })
  assert.equal(classifyUpdateNetworkError(coded('ETIMEDOUT')), 'timeout')
  assert.equal(classifyUpdateNetworkError(coded('ERR_TLS_HANDSHAKE_TIMEOUT')), 'timeout')
  assert.equal(classifyUpdateNetworkError(coded('ENOTFOUND')), 'dns')
  assert.equal(classifyUpdateNetworkError(coded('EAI_AGAIN')), 'dns')
  assert.equal(classifyUpdateNetworkError(coded('ECONNREFUSED')), 'connect')
  assert.equal(classifyUpdateNetworkError(coded('ECONNRESET')), 'connect')
  assert.equal(classifyUpdateNetworkError(coded('CERT_HAS_EXPIRED')), 'tls')
  assert.equal(classifyUpdateNetworkError(coded('ERR_TLS_CERT_ALTNAME_INVALID')), 'tls')
  assert.equal(classifyUpdateNetworkError(new Error('socket hang up')), 'connect')
  assert.equal(classifyUpdateNetworkError(new Error("Hostname/IP does not match certificate's altnames: ERR_TLS_CERT_ALTNAME_INVALID")), 'tls')
  assert.equal(classifyUpdateNetworkError(new Error('请求 npm registry 超时')), 'timeout')
  assert.equal(classifyUpdateNetworkError(Object.assign(new Error('npm registry 返回 HTTP 503'), { registryHttpStatus: 503 })), null)
  assert.equal(classifyUpdateNetworkError(Object.assign(new Error('request timed out during HTTP 504'), { registryHttpStatus: 504 })), null)
  assert.equal(classifyUpdateNetworkError(Object.assign(new Error('解析 npm 响应失败'), { registryResponseInvalid: true })), null)
  assert.equal(classifyUpdateNetworkError(new Error('npm registry 返回 HTTP 503')), null)
  assert.equal(classifyUpdateNetworkError(new Error('解析 npm 响应失败')), null)
  assert.equal(classifyUpdateNetworkError(new Error('registry unreachable')), null)
})

test('update network tracker needs two rounds, counts one round once, and resets on success', () => {
  const tracker = createUpdateNetworkTracker()
  tracker.recordRound([{ kind: 'dsh', code: 'timeout' }, { kind: 'plugin', code: 'timeout' }])
  assert.deepEqual(tracker.view(0), { kind: null, code: null, failed: 1, retryAfterMs: 0 })
  tracker.recordRound([{ kind: 'plugin', code: 'connect' }])
  assert.deepEqual(tracker.view(0), { kind: 'plugin', code: 'connect', failed: 2, retryAfterMs: 0 })
  tracker.recordRound([{ kind: 'dsh', code: 'dns' }, { kind: 'plugin', code: 'timeout' }])
  assert.deepEqual(tracker.view(0), { kind: 'both', code: 'dns', failed: 2, retryAfterMs: 0 })
  tracker.recordRound([])
  assert.deepEqual(tracker.view(0), { kind: null, code: null, failed: 0, retryAfterMs: 0 })
})

test('update network tracker bounds manual retries with a cooldown', () => {
  const tracker = createUpdateNetworkTracker()
  tracker.recordRound([{ kind: 'dsh', code: 'connect' }])
  tracker.recordRound([{ kind: 'dsh', code: 'connect' }])
  assert.equal(tracker.canRetry(1000), true)
  tracker.markRetry(1000)
  assert.equal(tracker.canRetry(1000 + UPDATE_NETWORK_RETRY_COOLDOWN_MS - 1), false)
  assert.equal(tracker.view(1000 + UPDATE_NETWORK_RETRY_COOLDOWN_MS - 1).retryAfterMs, 1)
  assert.equal(tracker.canRetry(1000 + UPDATE_NETWORK_RETRY_COOLDOWN_MS), true)
  tracker.recordRound([])
  assert.equal(tracker.canRetry(1000), true)
})

function createUpdateHost(t, home) {
  const handlers = []
  const routes = []
  const disposers = []
  class Connection {
    requestRejection() { return undefined }
    constructor() {
      this.owner = null
    }
    get rpc() {
      return { handle: (channel, handler, options) => this.register(this.owner, channel, handler, options) }
    }
    register(owner, channel, handler, options) {
      if (channel === '/dsh-service') handlers.push(handler)
      return owner.effect(() => owner.get('webServer').register({ kind: 'prefix', path: channel, handler }))
    }
  }
  const connection = new Connection()
  const webServer = {
    register(route) {
      routes.push(route)
      return () => {}
    },
  }
  const services = new Map([['webServer', webServer], ['connection', connection]])
  for (const name of [
    'agentDefaultModel', 'agentPresets', 'agents', 'commands', 'credentials', 'fs', 'jobs', 'llm',
    'loader', 'pluginManager', 'profileContext', 'sandboxPolicy', 'schedule', 'sessionPersistence',
    'sessionQuery', 'sessions', 'settings', 'subagents', 'subprocess', 'terminals', 'timer',
    'workspaceRegistry', 'std:timer',
  ]) {
    if (!services.has(name)) services.set(name, undefined)
  }
  const ctx = createStrictContext({ services, properties: {
    logger: { info() {}, warn() {}, error() {} },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return typeof dispose === 'function' ? dispose : () => {}
    },
    inject(names, callback) {
      const required = Array.isArray(names) ? names : [names]
      if (!required.every((name) => services.get(name) !== undefined)) return () => {}
      const scope = Object.create(ctx)
      scope.effect = ctx.effect
      return callback(scope)
    },
    on() { return () => {} },
    emit() {},
  } })
  connection.owner = ctx
  const previousHome = process.env.DSH_HOME
  const previousRuntime = process.env.DSH_SERVICE_RUNTIME_ENV
  process.env.DSH_HOME = home
  process.env.DSH_SERVICE_RUNTIME_ENV = 'managed'
  try {
    apply(ctx)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    if (previousRuntime === undefined) delete process.env.DSH_SERVICE_RUNTIME_ENV
    else process.env.DSH_SERVICE_RUNTIME_ENV = previousRuntime
  }
  assert.equal(handlers.length, 1)
  t.after(() => { for (const dispose of disposers.splice(0).reverse()) dispose() })
  const handler = handlers[0]
  return async (endpoint, payload) => {
    const result = await handler(endpoint, payload)
    if (result?.ok === false && result.error && typeof result.error === 'object') {
      return { ...result, error: result.error.message }
    }
    return result
  }
}

async function makeUpdateHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-service-update-network-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return home
}

function installRegistryMock(t, getMode) {
  const originalGet = https.get
  const requests = []
  https.get = (url, options, callback) => {
    const target = String(url)
    requests.push(target)
    const request = new EventEmitter()
    request.destroy = () => {}
    const mode = getMode(target)
    process.nextTick(() => {
      if (mode.kind === 'error') {
        request.emit('error', Object.assign(new Error('transport failed'), { code: mode.code }))
        return
      }
      const response = new EventEmitter()
      response.statusCode = mode.kind === 'http' ? mode.status : 200
      response.setEncoding = () => {}
      response.resume = () => {}
      callback(response)
      if (response.statusCode !== 200) return
      const tags = target.includes('%40deepseek-ai%2Fdsh')
        ? { latest: '0.1.0-rc.7', next: '0.1.0-rc.7' }
        : { latest: '1.0.0', next: '1.0.0' }
      response.emit('data', JSON.stringify(target.includes('/-/package/') ? tags : { 'dist-tags': tags }))
      response.emit('end')
    })
    return request
  }
  t.after(() => { https.get = originalGet })
  return requests
}

function installClock(t) {
  const originalNow = Date.now
  let now = 1_800_000_000_000
  Date.now = () => now
  t.after(() => { Date.now = originalNow })
  return {
    advance(ms) { now += ms },
    get() { return now },
  }
}

test('cached update responses do not recount failures; a real success clears the alert', async (t) => {
  const home = await makeUpdateHome(t)
  const clock = installClock(t)
  let mode = { kind: 'error', code: 'ETIMEDOUT' }
  const requests = installRegistryMock(t, () => mode)
  const rpc = createUpdateHost(t, home)

  const first = await rpc('check-update', {})
  assert.equal(first.ok, false)
  assert.deepEqual(first.updateNetwork, { kind: null, code: null, failed: 1, retryAfterMs: 0 })
  const firstCached = await rpc('check-update', {})
  assert.equal(firstCached.value, undefined)
  assert.equal(firstCached.cached, true)
  assert.deepEqual(firstCached.updateNetwork, { kind: null, code: null, failed: 1, retryAfterMs: 0 })
  assert.equal(requests.length, 2, 'cache hit must not make another registry request')

  clock.advance(60_000)
  const second = await rpc('check-update', {})
  assert.equal(second.ok, false)
  assert.deepEqual(second.updateNetwork, { kind: 'both', code: 'timeout', failed: 2, retryAfterMs: 0 })
  assert.equal(requests.length, 4)
  const alertCached = await rpc('check-update', {})
  assert.deepEqual(alertCached.updateNetwork, { kind: 'both', code: 'timeout', failed: 2, retryAfterMs: 0 })
  assert.equal(requests.length, 4, 'cached alert is returned without another request or another failure')

  mode = { kind: 'success' }
  clock.advance(60_000)
  const recovered = await rpc('check-update', {})
  assert.equal(recovered.ok, true)
  assert.deepEqual(recovered.value.updateNetwork, { kind: null, code: null, failed: 0, retryAfterMs: 0 })
  assert.equal(requests.length, 6)
  const recoveredCached = await rpc('check-update', {})
  assert.equal(recoveredCached.value.cached, true)
  assert.deepEqual(recoveredCached.value.updateNetwork, { kind: null, code: null, failed: 0, retryAfterMs: 0 })
  const retryOnSuccess = await rpc('check-update', { retry: true })
  assert.equal(retryOnSuccess.value.cached, true, 'a clean success cache is not bypassed by retry')
  assert.equal(requests.length, 6)
})

test('HTTP failures never become network warnings or advance the network streak', async (t) => {
  const home = await makeUpdateHome(t)
  const clock = installClock(t)
  let mode = { kind: 'http', status: 503 }
  installRegistryMock(t, () => mode)
  const rpc = createUpdateHost(t, home)

  const httpFirst = await rpc('check-update', {})
  assert.equal(httpFirst.ok, false)
  assert.match(httpFirst.error, /HTTP 503/)
  assert.deepEqual(httpFirst.updateNetwork, { kind: null, code: null, failed: 0, retryAfterMs: 0 })
  clock.advance(60_000)
  const httpSecond = await rpc('check-update', {})
  assert.deepEqual(httpSecond.updateNetwork, { kind: null, code: null, failed: 0, retryAfterMs: 0 })

  mode = { kind: 'error', code: 'ENOTFOUND' }
  clock.advance(60_000)
  const networkFirst = await rpc('check-update', {})
  assert.deepEqual(networkFirst.updateNetwork, { kind: null, code: null, failed: 1, retryAfterMs: 0 })
  clock.advance(60_000)
  const networkSecond = await rpc('check-update', {})
  assert.deepEqual(networkSecond.updateNetwork, { kind: 'both', code: 'dns', failed: 2, retryAfterMs: 0 })
})

test('a plugin-only transport failure warns after two rounds without hiding the DSH result', async (t) => {
  const home = await makeUpdateHome(t)
  const clock = installClock(t)
  installRegistryMock(t, (target) => target.includes('%40gehennawu%2Fdsh-service')
    ? { kind: 'error', code: 'ECONNREFUSED' }
    : { kind: 'success' })
  const rpc = createUpdateHost(t, home)

  const first = await rpc('check-update', {})
  assert.equal(first.ok, true)
  assert.equal(first.value.dsh.status, 'available')
  assert.equal(first.value.plugin.status, 'unavailable')
  assert.deepEqual(first.value.updateNetwork, { kind: null, code: null, failed: 1, retryAfterMs: 0 })
  // The DSH lookup succeeded, so this partial result keeps the ordinary 10-minute cache.
  clock.advance(10 * 60_000)
  const second = await rpc('check-update', {})
  assert.equal(second.ok, true)
  assert.equal(second.value.dsh.status, 'available')
  assert.deepEqual(second.value.updateNetwork, { kind: 'plugin', code: 'connect', failed: 2, retryAfterMs: 0 })
})

test('the first manual retry never waits and subsequent bypass attempts obey the cooldown', async (t) => {
  const home = await makeUpdateHome(t)
  const clock = installClock(t)
  let mode = { kind: 'error', code: 'ECONNRESET' }
  const requests = installRegistryMock(t, () => mode)
  const rpc = createUpdateHost(t, home)

  await rpc('check-update', {})
  clock.advance(60_000)
  const alert = await rpc('check-update', {})
  assert.equal(alert.updateNetwork.failed, 2)
  const beforeRetry = requests.length

  mode = { kind: 'success' }
  const recovered = await rpc('check-update', { retry: true })
  assert.equal(recovered.ok, true)
  assert.equal(recovered.value.cached, false)
  assert.deepEqual(recovered.value.updateNetwork, { kind: null, code: null, failed: 0, retryAfterMs: 0 })
  assert.equal(requests.length, beforeRetry + 2, 'manual retry really checks both packages')

  // A first-round failure can be retried immediately. That retry is the second independent
  // failure; only the retries after it wait for the cooldown.
  const home2 = await makeUpdateHome(t)
  mode = { kind: 'error', code: 'ECONNRESET' }
  const requests2 = installRegistryMock(t, () => mode)
  const rpc2 = createUpdateHost(t, home2)
  const firstFailure = await rpc2('check-update', {})
  assert.equal(firstFailure.updateNetwork.failed, 1)
  const beforeForced = requests2.length
  const immediateRetryFailure = await rpc2('check-update', { retry: true })
  assert.equal(requests2.length, beforeForced + 2, 'the first retry never waits')
  assert.equal(immediateRetryFailure.ok, false)
  assert.deepEqual(immediateRetryFailure.updateNetwork, { kind: 'both', code: 'connect', failed: 2, retryAfterMs: UPDATE_NETWORK_RETRY_COOLDOWN_MS })

  const blocked = await rpc2('check-update', { retry: true })
  assert.equal(blocked.cached, true)
  assert.equal(requests2.length, beforeForced + 2)
  assert.equal(blocked.updateNetwork.retryAfterMs, UPDATE_NETWORK_RETRY_COOLDOWN_MS)

  clock.advance(UPDATE_NETWORK_RETRY_COOLDOWN_MS - 1)
  const stillBlocked = await rpc2('check-update', { retry: true })
  assert.equal(stillBlocked.cached, true)
  assert.equal(stillBlocked.updateNetwork.retryAfterMs, 1)
  assert.equal(requests2.length, beforeForced + 2)

  clock.advance(1)
  const forcedAgain = await rpc2('check-update', { retry: true })
  assert.equal(forcedAgain.cached, false)
  assert.equal(requests2.length, beforeForced + 4)
  assert.equal(forcedAgain.updateNetwork.retryAfterMs, UPDATE_NETWORK_RETRY_COOLDOWN_MS)

  mode = { kind: 'success' }
  clock.advance(UPDATE_NETWORK_RETRY_COOLDOWN_MS)
  const final = await rpc2('check-update', { retry: true })
  assert.equal(final.ok, true)
  assert.deepEqual(final.value.updateNetwork, { kind: null, code: null, failed: 0, retryAfterMs: 0 })
})
