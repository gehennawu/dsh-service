import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import plugin from '../index.js'

const SKILL_FILES = {
  alpha: '---\nname: alpha\ndescription: "Alpha skill"\n---\n\nAlpha body.\n',
  beta: '---\nname: beta\ndescription: "Beta skill"\n---\n\nBeta body.\n',
}

function createHost({ workspace, llm }) {
  const handlers = []
  const disposers = []
  const services = new Map([
    ['workspaceRegistry', { list: () => [{ id: 'ws', path: workspace }] }],
    ['agentDefaultModel', { currentSelection: () => ({ provider: 'prov', model: 'm1' }) }],
    ['llm', llm],
    ['webServer', { register: () => () => {} }],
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
    get settings() {
      return services.get('settings')
    },
    get subagents() {
      return services.get('subagents')
    },
    get connection() {
      fixtureConnection.owner = ctx
      return services.get('connection') ?? fixtureConnection
    },
    get(service) {
      return services.get(service)
    },
    inject(required, callback) {
      const names = Array.isArray(required) ? required : [required]
      if (!names.every((service) => services.has(service))) return () => {}
      const scope = Object.create(ctx)
      const effects = []
      scope.effect = (setup) => {
        const dispose = setup()
        if (typeof dispose === 'function') effects.push(dispose)
        return dispose
      }
      const dispose = callback(scope)
      if (typeof dispose === 'function') effects.push(dispose)
      const stop = () => {
        for (const effect of effects.splice(0).reverse()) effect()
      }
      disposers.push(stop)
      return stop
    },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') {
        disposers.push(dispose)
        return dispose
      }
      return () => {}
    },
    on() {
      return () => {}
    },
    emit() {},
  }
  ctx.connection
  plugin.apply(ctx)
  assert.equal(handlers.length, 1)
  return {
    handler: (...args) => handlers[0].handler(...args),
    dispose: () => {
      for (const dispose of disposers.splice(0).reverse()) dispose()
    },
  }
}

function hangingLlm() {
  const calls = []
  return {
    calls,
    llm: {
      listProviders: () => [{ id: 'prov', name: 'Provider' }],
      listModels: async () => [{ id: 'm1', name: 'Model One' }],
      stream(options) {
        let release
        const gate = new Promise((resolve) => { release = resolve })
        calls.push({ options, release })
        return (async function* generate() {
          await Promise.race([
            gate,
            new Promise((_, reject) => {
              if (options.signal?.aborted) reject(new Error('cancelled'))
              else options.signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
            }),
          ])
          if (options.signal?.aborted) throw new Error('cancelled')
          yield { type: 'text-delta', index: 0, text: '{"description":"新描述","whenToUse":""}' }
        })()
      },
    },
  }
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('timed out waiting for condition')
}

async function setup(t) {
  const dshHome = await mkdtemp(join(tmpdir(), 'dsh-service-skill-cancel-home-'))
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-service-skill-cancel-ws-'))
  const agentsHome = await mkdtemp(join(tmpdir(), 'dsh-service-skill-cancel-agents-'))
  t.after(() => Promise.all([
    rm(dshHome, { recursive: true, force: true }),
    rm(workspace, { recursive: true, force: true }),
    rm(agentsHome, { recursive: true, force: true }),
  ]))
  await mkdir(join(workspace, '.dsh', 'skills', 'alpha'), { recursive: true })
  await mkdir(join(agentsHome, 'skills'), { recursive: true })
  await writeFile(join(workspace, '.dsh', 'skills', 'alpha', 'SKILL.md'), SKILL_FILES.alpha)
  await writeFile(join(agentsHome, 'skills', 'beta.md'), SKILL_FILES.beta)
  const previous = { home: process.env.DSH_HOME, agents: process.env.DSH_AGENTS_HOME }
  process.env.DSH_HOME = dshHome
  process.env.DSH_AGENTS_HOME = agentsHome
  t.after(() => {
    if (previous.home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous.home
    if (previous.agents === undefined) delete process.env.DSH_AGENTS_HOME
    else process.env.DSH_AGENTS_HOME = previous.agents
  })
  const hanging = hangingLlm()
  const host = createHost({ workspace, llm: hanging.llm })
  t.after(() => host.dispose())
  return { host, calls: hanging.calls, llm: hanging.llm }
}

async function startConcurrentCalls(host, calls) {
  const listed = await host.handler('skills-list', {})
  assert.equal(listed.ok, true)
  const alpha = listed.value.entries.find((entry) => entry.name === 'alpha')
  assert.notEqual(alpha, undefined)
  const singlePromise = host.handler('skills-describe', { id: alpha.id, provider: 'prov', model: 'm1' })
  await waitFor(() => calls.length === 1)
  const planned = await host.handler('skills-batch-plan', { provider: 'prov', model: 'm1' })
  assert.equal(planned.ok, true)
  const started = await host.handler('skills-batch-run', { planId: planned.value.planId })
  assert.equal(started.ok, true)
  await waitFor(() => calls.length === 2)
  return { singlePromise, singleCall: calls[0], batchCall: calls[1] }
}

async function waitForBatchSettled(host) {
  let status = null
  for (let attempt = 0; attempt < 200; attempt += 1) {
    status = await host.handler('skills-batch-status', {})
    if (status.value.phase !== 'running') break
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.notEqual(status, null)
  assert.notEqual(status.value.phase, 'running')
  return status.value
}

test('skills-batch-cancel aborts only the batch call while a concurrent single describe completes', async (t) => {
  const { host, calls } = await setup(t)
  const { singlePromise, singleCall, batchCall } = await startConcurrentCalls(host, calls)
  const cancelled = await host.handler('skills-batch-cancel', {})
  assert.equal(cancelled.ok, true)
  assert.equal(singleCall.options.signal.aborted, false)
  assert.equal(batchCall.options.signal.aborted, true)
  singleCall.release()
  const described = await singlePromise
  assert.equal(described.ok, true)
  assert.equal(described.value.draft.description, '新描述')
  const status = await waitForBatchSettled(host)
  assert.equal(status.phase, 'cancelled')
  assert.equal(status.done, 0)
  assert.equal(status.failures.length, 0)
  assert.equal(calls.length, 2)
  host.dispose()
})

test('a late plan must not replace a batch started while its model list was loading', async (t) => {
  const { host, llm, calls } = await setup(t)
  const route = { provider: 'prov', model: 'm1' }
  const planned = await host.handler('skills-batch-plan', route)
  const list = llm.listModels
  const gate = Promise.withResolvers()
  llm.listModels = () => gate.promise
  const late = host.handler('skills-batch-plan', route)
  const started = await host.handler('skills-batch-run', { planId: planned.value.planId })
  assert.equal(started.ok, true)
  await waitFor(() => calls.length === 1)
  gate.resolve(await list())
  assert.equal((await late).error.message, 'batch-already-running')
  await host.handler('skills-batch-cancel', {})
  assert.equal((await waitForBatchSettled(host)).phase, 'cancelled')
})

test('plugin teardown still aborts every in-flight skill call', async (t) => {
  const { host, calls } = await setup(t)
  const { singlePromise, singleCall, batchCall } = await startConcurrentCalls(host, calls)
  host.dispose()
  assert.equal(singleCall.options.signal.aborted, true)
  assert.equal(batchCall.options.signal.aborted, true)
  const described = await singlePromise
  assert.equal(described.ok, false)
  const status = await waitForBatchSettled(host)
  assert.equal(status.phase, 'cancelled')
  assert.equal(status.done, 0)
  assert.equal(status.failures.length, 0)
})
