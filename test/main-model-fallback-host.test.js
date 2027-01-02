import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { createMainModelFallback } from '../main-model-fallback.js'

const primary = { provider: 'primary', model: 'one' }
const backup = { provider: 'backup', model: 'two' }

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-main-model-fallback-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const listeners = new Map()
  const agents = new Map()
  const state = { goal: undefined, validation: undefined, efforts: ['low', 'high'], generation: 0 }
  const services = { agents, goals: { get: () => state.goal }, llm: {
    listProviders: () => [{ id: 'primary' }, { id: 'backup' }],
    listModels: async (provider) => (provider === 'backup' ? ['two', 'three'] : ['one']).map((id) => ({ id })),
    resolveModelInfo: async (provider) => state.contextWindows ? { inputModalities: ['text'], context: { contextWindow: state.contextWindows[provider] } }
      : state.validation ?? { inputModalities: ['text'], reasoning: { efforts: state.efforts.map((id) => ({ id })) } },
  } }
  const ctx = { get: (key) => services[key], on: (event, callback) => { listeners.set(event, callback); return () => listeners.delete(event) }, effect: (fn) => fn() }
  const create = () => createMainModelFallback({ ctx, dir, featureGeneration: () => state.generation, rpcTechnicalFailure: () => ({ ok: false, error: 'technical' }),
    providerAvailability: { enabled: provider => provider !== state.disabledProvider, modelEnabled: () => true },
    waitForSwap: () => new Promise((resolve) => { state.wake = resolve }), notifySwap: () => state.wake?.(true) })
  const fallback = create()
  t.after(fallback.install(ctx))
  function add(id, header = {}) {
    const events = []; const messages = []; const history = []
    let current = primary
    const controller = new AbortController()
    const session = { id, header, get seq() { return events.length }, snapshotEvents: (start) => events.slice(start),
      deriveMessages: () => history, requestHeader: () => ({ config: current }) }
    const agent = { session, events, messages, history, controller, status: 'idle', inbox: { hasPending: false },
      whenIdle: async () => {}, runMaintenance: (job) => job(controller.signal), followup: (message) => messages.push(message),
      model: { current: () => current, select: (selection) => { current = selection } } }
    agents.set(id, agent)
    return agent
  }
  async function fail(agent, { code = 'ACCOUNT_QUOTA', tool, beforeEnd, message, endMessage = message, provider = agent.model.current().provider, turn = 1, finish } = {}) {
    const { events, session } = agent
    events.push({ type: 'turn/start', data: { turn } }, { type: 'user/message', data: { source: { kind: 'user' } } })
    if (tool) events.push({ type: 'tool/call', data: { turn, callId: 'tool' } })
    if (tool === 'done') events.push({ type: 'tool/result', data: { turn, message: { toolCallId: 'tool' } } })
    let forwarded = false
    const next = () => { forwarded = true }
    const payload = { agent, turn, step: 2, signal: new AbortController().signal }
    if (finish) {
      await listeners.get('agent/request-finish')({ ...payload, config: agent.model.current(), reason: { kind: 'error', failure: { code, message } }, ...finish }, next)
    } else {
      await listeners.get('agent/request-error')({ ...payload, provider, failure: { code, message } }, next)
    }
    beforeEnd?.()
    const event = { seq: events.length, type: 'turn/end', data: { turn, reason: { kind: 'error', error: { code, message: endMessage } } } }
    events.push(event)
    listeners.get('session/event')(session, event)
    listeners.get('session/event')(session, event)
    await setImmediate()
    return forwarded
  }
  function completeContinuation(agent, { code, admitted = true, turn = 2, reason } = {}) {
    const emit = (type, data) => {
      const event = { seq: agent.events.length, type, data }
      agent.events.push(event)
      listeners.get('session/event')(agent.session, event)
    }
    emit('turn/start', { turn })
    if (admitted) emit('user/message', agent.messages.at(-1))
    if (code) listeners.get('agent/request-error')({ agent, turn, step: 1, provider: agent.model.current().provider,
      failure: { code }, signal: new AbortController().signal }, () => {})
    emit('turn/end', { turn, reason: reason ?? (code ? { kind: 'error', error: { code } } : { kind: 'completed' }) })
  }
  const get = (id, instance = fallback) => instance.routes['main-model-fallback'].handle({ sessionId: id })
  const save = (id, args = { enabled: true, ...backup }) => fallback.routes['main-model-fallback-save'].handle({ sessionId: id, ...args })
  const getGlobal = (instance = fallback) => instance.routes['main-model-fallback-defaults'].handle({})
  const saveGlobal = (payload) => fallback.routes['main-model-fallback-defaults-save'].handle(payload)
  const notices = (payload) => {
    const result = fallback.routes['main-model-fallback-notices'].handle(payload)
    return payload?.wait ? Promise.resolve(result).then((res) => res.value) : result.value
  }
  return { add, create, fail, completeContinuation, get, save, loadConfig: () => fallback.loadConfig(), state, getGlobal, saveGlobal, notices, listeners, dispose: fallback.dispose }
}

test('loadConfig waits for pending writes and returns the committed runtime configuration', async t => {
  const h = await fixture(t)
  const empty = await h.loadConfig()
  assert.equal(empty.sessions.size, 0)
  assert.deepEqual(empty.global, { enabled: false })
  h.add('main')
  const gate = Promise.withResolvers()
  h.state.validation = gate.promise
  const pending = h.save('main', { enabled: true, ...backup })
  const loaded = h.loadConfig()
  gate.resolve({ reasoning: { efforts: [{ id: 'high' }] } })
  assert.equal((await pending).ok, true)
  const config = await loaded
  assert.equal(config.sessions.get('main').provider, 'backup')
  assert.equal(config.sessions.get('main').model, 'two')
  assert.equal(config.global.enabled, false)
})

test('fallback rechecks the entire provider after asynchronous model validation', async t => {
  const h = await fixture(t)
  const agent = h.add('main')
  await h.save('main')
  const gate = Promise.withResolvers()
  h.state.validation = gate.promise
  await h.fail(agent)
  h.state.disabledProvider = 'backup'
  gate.resolve({ inputModalities: ['text'] })
  await setImmediate()
  assert.deepEqual(agent.model.current(), primary)
  assert.equal(agent.messages.length, 0)
})

test('failed preflight withdraws only the returned fallback, preserving queued user input in order', async t => {
  const h = await fixture(t)
  const agent = h.add('returned')
  await h.save('returned')
  await h.fail(agent)
  const [own] = agent.messages
  const first = { ...own, id: 'user-1' }
  const next = { ...own, id: 'user-2' }
  const queue = [first, own, next]
  agent.inbox.nextTurn = queue
  agent.inbox.hasPending = true
  const removed = []
  let publishing = true
  agent.inbox.remove = id => {
    if (publishing) throw new Error('session append cannot reenter publication')
    removed.push(id)
    const index = queue.findIndex(message => message.id === id)
    if (index < 0) return false
    queue.splice(index, 1)
    return true
  }
  h.completeContinuation(agent, { admitted: false, code: 'MODEL_SWITCH_COMPACTION_FAILED' })
  publishing = false
  await Promise.resolve()
  assert.deepEqual(queue.map(message => message.id), ['user-1', 'user-2'])
  assert.deepEqual(removed, [own.id])
  assert.equal((await h.get('returned')).value.contextFailure, 'MODEL_SWITCH_COMPACTION_FAILED')
  assert.equal(h.notices().sequence, 0)
})

test('deferred withdrawal respects user edits, agent replacement and plugin disposal', async t => {
  for (const change of ['edit', 'replace', 'dispose']) {
    const h = await fixture(t)
    const agent = h.add(change)
    await h.save(change)
    await h.fail(agent)
    const [own] = agent.messages
    agent.inbox.nextTurn = [own]
    const removed = []
    agent.inbox.remove = id => removed.push(id)
    h.completeContinuation(agent, { admitted: false, code: 'MODEL_SWITCH_COMPACTION_FAILED' })
    if (change === 'edit') agent.inbox.nextTurn[0] = { ...own, content: [{ type: 'text', text: 'different user task' }] }
    if (change === 'replace') h.add(change)
    if (change === 'dispose') h.dispose()
    await Promise.resolve()
    assert.deepEqual(removed, [], change)
  }
})

test('aborted continuations never clear the inbox or withdraw admitted, absent or foreign messages', async t => {
  for (const mode of ['returned', 'admitted', 'absent', 'legacy', 'throws']) {
    const h = await fixture(t)
    const agent = h.add(mode)
    await h.save(mode)
    await h.fail(agent)
    const [own] = agent.messages
    const other = { ...own, id: 'different-id' }
    const calls = []
    agent.inbox.nextTurn = mode === 'absent' ? [other] : [other, structuredClone(own)]
    agent.inbox.clear = () => calls.push('clear')
    if (mode !== 'legacy') agent.inbox.remove = id => {
      calls.push(id)
      if (mode === 'throws') throw new Error('test inbox unavailable')
      return true
    }
    h.completeContinuation(agent, { admitted: mode === 'admitted', reason: { kind: 'aborted' } })
    await Promise.resolve()
    assert.deepEqual(calls, ['returned', 'throws'].includes(mode) ? [own.id] : [], mode)
    assert.equal(h.notices().sequence, 0)
  }
})

test('selection observers cannot enqueue a stale fallback after a competing change', async t => {
  for (const change of ['none', 'goal', 'disabled', 'input', 'cancel', 'manual', 'new-event']) {
    const h = await fixture(t)
    const agent = h.add(change)
    await h.save(change)
    const select = agent.model.select
    const manual = { ...backup, model: 'three' }
    agent.model.select = route => {
      select(route)
      agent.events.push({ type: 'model/selection', data: route })
      if (change === 'goal') h.state.goal = { phase: 'active' }
      if (change === 'disabled') h.state.generation = null
      if (change === 'input') agent.inbox.hasPending = true
      if (change === 'cancel') agent.controller.abort()
      if (change === 'manual') select(manual)
      if (change === 'new-event') agent.events.push({ type: 'user/message', data: { source: { kind: 'user' } } })
    }
    await h.fail(agent)
    assert.equal(agent.messages.length, change === 'none' ? 1 : 0, change)
    assert.deepEqual(agent.model.current(), change === 'manual' ? manual : backup, change)
  }
})

test('a throwing followup never retries and only tracks its own queued continuation until completion', async t => {
  for (const phase of ['before', 'other', 'queued']) {
    const h = await fixture(t)
    const agent = h.add(phase)
    await h.save(phase)
    agent.inbox.nextTurn = []
    let attempts = 0
    agent.followup = message => {
      attempts++
      agent.messages.push(message)
      if (phase !== 'before') agent.inbox.nextTurn.push(phase === 'queued' ? message : { id: 'other' })
      throw new Error('simulated enqueue failure')
    }
    await h.fail(agent)
    assert.equal(attempts, 1)
    assert.deepEqual(agent.model.current(), backup)
    assert.equal(h.notices().sequence, 0)
    agent.inbox.nextTurn = []
    h.completeContinuation(agent)
    assert.equal((await h.get(phase)).value.model, phase === 'queued' ? primary.model : backup.model, phase)
    assert.equal(h.notices().sequence, phase === 'queued' ? 1 : 0)
  }
})

test('0.4 request-finish only continues a confirmed terminal quota failure once', async (t) => {
  const h = await fixture(t)
  for (const [id, finish] of Object.entries({
    quota: {}, success: { reason: { kind: 'stop' } }, cancelled: { reason: { kind: 'aborted', failure: { code: 'ACCOUNT_QUOTA' } } },
    interrupted: { signal: AbortSignal.abort() }, switched: { config: { ...primary, model: 'other' } }, malformed: { config: null },
  })) {
    const agent = h.add(id)
    await h.save(id)
    assert.equal(await h.fail(agent, { finish }), true)
    assert.equal(agent.messages.length, id === 'quota' ? 1 : 0, id)
    assert.deepEqual(agent.model.current(), id === 'quota' ? backup : primary)
  }
  const agent = h.add('retry-success')
  await h.save('retry-success')
  await h.fail(agent, { finish: {}, beforeEnd() {
    const result = h.listeners.get('agent/request-finish')({ agent, reason: { kind: 'stop' } }, () => 'forwarded')
    assert.equal(result, 'forwarded')
  } })
  assert.equal(agent.messages.length, 0, 'a subsequent success invalidates the stale failure')
})

test('duplicate request failures preserve one continuation, but cancellation still invalidates it', async t => {
  const h = await fixture(t)
  for (const order of ['finish-finish', 'legacy-finish', 'finish-legacy', 'finish-abort']) {
    const agent = h.add(order)
    await h.save(order)
    const failure = { code: 'ACCOUNT_QUOTA' }
    const payload = { agent, turn: 1, step: 2, signal: agent.controller.signal }
    const finish = { ...payload, config: primary, reason: { kind: 'error', failure } }
    const dispatch = kind => kind === 'legacy'
      ? h.listeners.get('agent/request-error')({ ...payload, provider: primary.provider, failure }, () => true)
      : h.listeners.get('agent/request-finish')(kind === 'abort' ? { ...finish, signal: AbortSignal.abort() } : finish, () => true)
    const [first, second] = order.split('-')
    if (first === 'legacy') await dispatch(first)
    await h.fail(agent, { finish, beforeEnd() {
      if (first !== 'legacy') assert.equal(dispatch(second), true)
    } })
    assert.equal(agent.messages.length, second === 'abort' ? 0 : 1, order)
    assert.deepEqual(agent.model.current(), second === 'abort' ? primary : backup, order)
  }
})

test('only confirmed Zhipu Coding 1308 window exhaustion falls back after the turn ends', async (t) => {
  const h = await fixture(t)
  const text = '已达到 5 小时的使用上限。您的限额将在 2026-11-27 00:57:36 重置。'
  const message = (code, message) => `429 ${JSON.stringify({ error: { code, message } })}`
  const quota = message('1308', text)
  for (const [name, provider, error, final = error] of [
    ['flat', 'zai-coding-cn', `429 ${JSON.stringify({ code: '1308', message: text })}`],
    ['nested', 'zai-coding-cn', quota],
    ['full', 'zai-coding-cn', message(1308, '套餐额度已使用100%')],
    ['empty', 'zai-coding-cn', message(1308, '套餐额度剩余0%')],
    ['already', 'zai-coding-cn', message(1308, '套餐额度已经耗尽')],
    ['wrong-code', 'zai-coding-cn', message(1302, '套餐额度已使用100%')],
    ['raw-json', 'zai-coding-cn', JSON.stringify({ code: 1308, message: '套餐额度已用完' })],
    ['colon', 'zai-coding-cn', `429: ${JSON.stringify({ code: '1308', message: text })}`],
    ['colon-rate-limit', 'zai-coding-cn', '429: Too Many Requests'],
    ['other-provider', 'primary', quota],
    ['ordinary-rate', 'zai-coding-cn', message('1302', text)],
    ['ordinary-text', 'zai-coding-cn', message('1308', '请求过于频繁。您的限额将在 2026-11-27 00:57:36 重置。')],
    ['no-reset', 'zai-coding-cn', message('1308', '已达到 5 小时的使用上限。请稍后再试。')],
    ['invalid-reset', 'zai-coding-cn', message('1308', text.replace('11-27', '02-31'))],
    ['changed-final-error', 'zai-coding-cn', quota, '429 Too Many Requests'],
  ]) {
    const agent = h.add(name)
    const route = { ...primary, provider }
    agent.model.select(route)
    await h.save(name)
    const forwarded = await h.fail(agent, { code: 'RATE_LIMIT', message: error, endMessage: final })
    const expected = ['flat', 'nested', 'full', 'empty', 'already', 'colon', 'raw-json', 'no-reset', 'invalid-reset'].includes(name)
    assert.equal(forwarded, !expected && name !== 'changed-final-error', name)
    assert.deepEqual(agent.model.current(), expected ? backup : route, name)
    assert.equal(agent.messages.length, expected ? 1 : 0, name)
  }
})

test('negated limits and usage warnings leave retries and the current model alone', async (t) => {
  const h = await fixture(t)
  for (const [name, message, provider = primary.provider] of [
    ['negative-en', 'You have not reached your plan quota. Too many requests per minute.'],
    ['negative-zh', '尚未达到套餐使用上限，请降低请求频率'],
    ['not-empty', '套餐额度尚未耗尽'],
    ['soon', '即将达到套餐使用上限'],
    ['near', '订阅额度即将耗尽'],
    ['almost', 'You have almost reached your plan quota.'],
    ['question', 'Have you reached your plan quota?'],
    ['question-zh', '套餐额度已耗尽？'],
    ['question-full', '套餐额度已使用 100%？'],
    ['about', 'You are about to hit your plan quota.'],
    ['not-actually', 'You have not actually reached your plan quota.'],
    ['denied', '并非套餐额度已耗尽'],
    ['not-really', '您还没有真正达到套餐使用上限'],
    ['unable', '未能达到套餐使用上限'],
    ['prohibited', '不得超过套餐使用上限'],
    ['forecast', '预计达到套餐使用上限'],
    ['hypothetical', '当套餐额度耗尽，请稍后再试'],
    ['on-exhaustion', '套餐额度耗尽时请稍后再试'],
    ['after-exhaustion', '套餐额度耗尽后将自动切换'],
    ['future-switch', '达到套餐使用上限将自动切换'],
    ['not-even', 'You have not even reached your plan quota.'],
    ['cannot', 'You cannot have reached your plan quota.'],
    ['impossible', 'It is not possible that you reached your plan quota.'],
    ['not-exhausted', 'You have not yet exhausted your plan quota.'],
    ['contradiction', '已达到套餐使用上限。剩余 20%。'],
    ['conditional', 'If you have reached your plan quota, check settings.'],
    ['conditional-zh', '如果套餐额度已耗尽，请升级套餐'],
    ['vendor-warning', JSON.stringify({ error: { code: 1308, message: '若已达到 5 小时的使用上限，请等待' } }), 'zai-coding-cn'],
    ['warning', '已达到套餐额度的 80%，请降低并发'],
    ['warning-en', 'You have reached 80% of your plan quota.'],
    ['vendor', JSON.stringify({ code: 1308, message: '未超过使用上限，请稍后重试' }), 'zai-coding-cn'],
  ]) {
    for (const finish of [undefined, {}]) {
      const id = `${name}-${finish ? 'finish' : 'legacy'}`
      const agent = h.add(id)
      const route = { ...primary, provider }
      agent.model.select(route)
      await h.save(id)
      assert.equal(await h.fail(agent, { code: 'RATE_LIMIT', message, finish }), true, id)
      assert.deepEqual(agent.model.current(), route, id)
      assert.equal(agent.messages.length, 0, id)
    }
  }
})

test('rate limits distinguish full usage from remaining quota in both request and terminal errors', async t => {
  const h = await fixture(t)
  for (const [message, exhausted] of [
    ['已达到套餐使用上限，剩余 0%', true],
    ['套餐额度已耗尽，剩余 0%', true],
    ['套餐额度已耗尽，已使用百分之百', true],
    ['已达到百分之百的套餐使用上限', true],
    ['套餐额度已使用 １００％', true],
    ['套餐额度使用100%', true],
    ['套餐使用上限已达到100%', true],
    ['套餐额度：已使用100%', true],
    ['套餐额度：剩余0%', true],
    ['套餐额度已使用百分百', true],
    ['Your plan quota: 100% used.', true],
    ['Your subscription quota: 0% remaining.', true],
    ['0% remaining on your plan quota.', true],
    ["You've reached 100% of your plan quota.", true],
    ['套餐额度剩余百分之零', true],
    ['套餐额度已使用百分之百，请充值', true],
    ['套餐额度已耗尽，升级套餐享 20% 折扣', true],
    ['Your plan quota has 0% remaining.', true],
    ['尚未使用百分之百的套餐额度', false],
    ['并非已使用百分之百的套餐额度', false],
    ['套餐额度已耗尽，剩余 0.1%', false],
    ['已达到套餐额度的 1,000%', false],
    ['已使用百分之一百的套餐额度', true],
    ['You have used 100% of your plan quota.', true],
    ['Your subscription quota is exhausted, 0 percent remaining.', true],
    ['已达到套餐使用上限，剩余 100%', false],
    ['已达到套餐使用上限，80%', false],
    ['已达到套餐使用上限，已使用 100%，剩余 0%', true],
    ['已达到套餐使用上限，剩余 10%，已使用 90%', false],
    ['套餐额度已耗尽，已使用百分之八十', false],
    ['套餐额度已耗尽，剩余百分之一', false],
    ['已达到套餐额度的百分之八十', false],
    ['已达到套餐额度的百分之九十九点九', false],
    ['已达到套餐使用上限，已使用 0%', false],
    ['Your plan quota is exhausted, 10% left.', false],
    ['已达到套餐使用上限（99,9%）', false],
    ['若套餐额度剩余 0%，请充值', false],
    ['订阅额度即将使用 100%', false],
    ['429 100% used', false],
  ]) {
    const agent = h.add(message)
    await h.save(message)
    assert.equal(await h.fail(agent, { code: 'RATE_LIMIT', message, finish: {} }), true, message)
    assert.deepEqual(agent.model.current(), exhausted ? backup : primary, message)
    assert.equal(agent.messages.length, exhausted ? 1 : 0, message)
  }
})

test('structured quota codes take priority over ambiguous warning text', async t => {
  const h = await fixture(t)
  for (const code of ['ACCOUNT_QUOTA', 'QUOTA']) {
    const agent = h.add(code)
    await h.save(code)
    await h.fail(agent, { code, message: '若即将达到套餐额度的百分之八十', finish: {} })
    assert.deepEqual(agent.model.current(), backup)
    assert.equal(agent.messages.length, 1)
  }
})

test('subscription keywords require explicit exhaustion in the terminal rate limit error', async (t) => {
  const h = await fixture(t)
  const en = "429 You’ve reached your subscription usage limit. Resets at 2026-11-27T00:57:36Z."
  const zh = '订阅额度已耗尽。您的额度将在 2026-11-27 00:57:36 重置。'
  const structured = (message) => `429 ${JSON.stringify({ error: { message } })}`
  for (const [id, message, expected, endMessage = message] of [
    ['en', en, true],
    ['zh', structured(zh), true],
    ['temporary', '429 Too Many Requests. Resets at 2026-11-27T00:57:36Z.', false],
    ['generic-quota', '429 Quota exhausted. Resets at 2026-11-27T00:57:36Z.', false],
    ['relative-delay', en.replace('at 2026-11-27T00:57:36Z', 'in 5 seconds'), true],
    ['no-reset', '已达到套餐使用上限', true],
    ['already-empty', '套餐额度已经耗尽', true],
    ['already-used', '套餐额度已经用完', true],
    ['its-limit', 'Your subscription has reached its usage limit.', true],
    ['its-quota', 'Your plan quota has reached its limit.', true],
    ['exhausted', 'You have exhausted your plan quota.', true],
    ['used-up', 'You have used up your plan quota.', true],
    ['unrelated-not', 'Your request was not completed because you have reached your plan usage limit', true],
    ['unrelated-zh', '当前账号不支持此模型已达到套餐使用上限', true],
    ['later-condition', 'Your plan quota is exhausted. If needed, check settings.', true],
    ['terminal-condition', zh, false, '若已达到套餐使用上限，请稍后再试'],
    ['full-usage', '已达到套餐使用上限（100%）', true],
    ['terminal-warning', zh, false, '已达到套餐额度的 ８０％'],
    ['mentioned-plan', '429 Too Many Requests. Check your subscription quota.', false],
    ['invalid-time', structured(zh.replace('11-27', '02-31')), true],
    ['changed-final', en, false, '429 Too Many Requests'],
  ]) {
    const agent = h.add(id)
    await h.save(id)
    await h.fail(agent, { code: 'RATE_LIMIT', message, endMessage })
    assert.deepEqual(agent.model.current(), expected ? backup : primary, id)
    assert.equal(agent.messages.length, expected ? 1 : 0, id)
  }
})

test('fallback preferences persist only for the configured conversation; disabling keeps the backup', async (t) => {
  const h = await fixture(t)
  h.add('main'); h.add('fork', { parentSession: 'main' }); h.add('child', { origin: 'subagent' })
  assert.equal((await h.get('main')).value.enabled, false)
  assert.equal((await h.save('main', { enabled: true, ...primary })).error, 'same-model-route')
  assert.equal((await h.save('main', { enabled: true, ...backup, model: 'unknown' })).error, 'invalid-model-route')
  assert.deepEqual((await h.save('main')).value, { available: true, enabled: true, ...backup })
  await h.save('main', { enabled: false })
  assert.deepEqual((await h.get('main', h.create())).value, { available: true, enabled: false, ...backup })
  assert.equal((await h.get('fork')).value.enabled, false)
  assert.equal((await h.get('child')).value.available, false)
})

test('global fallback covers all main conversations but explicit local models and efforts win', async (t) => {
  const h = await fixture(t)
  assert.deepEqual((await h.getGlobal()).value, { available: true, enabled: false })
  assert.equal((await h.saveGlobal({ enabled: true })).error, 'invalid-model-route')
  const global = { ...backup, reasoningEffort: 'high' }
  const local = { ...backup, model: 'three', reasoningEffort: 'low' }
  await h.saveGlobal({ enabled: true, ...global })
  const inherited = h.add('inherited')
  const override = h.add('override')
  await h.save('override', { enabled: false, ...local })
  assert.deepEqual((await h.getGlobal(h.create())).value, { available: true, enabled: true, ...global })
  assert.equal((await h.get('inherited')).value.inherited, true)
  assert.equal((await h.get('override')).value.localEnabled, false)
  await h.fail(inherited)
  await h.fail(override)
  assert.deepEqual(inherited.model.current(), global)
  assert.deepEqual(override.model.current(), local)
  assert.equal(override.messages.length, 1)
  await h.saveGlobal({ enabled: false })
  assert.equal((await h.get('override')).value.enabled, false)
  assert.equal((await h.get('override', h.create())).value.model, 'two')
  assert.equal((await h.get('inherited')).value.enabled, false)
  assert.equal((await h.getGlobal()).value.model, 'two')
  await h.saveGlobal({ enabled: true })
  assert.equal((await h.get('override')).value.inherited, true)
  assert.equal((await h.getGlobal()).value.model, 'two')
})

test('changing global settings replaces old conversation routes but preserves independent session switches', async (t) => {
  const h = await fixture(t)
  h.add('local'); h.add('paused'); h.add('new')
  await h.saveGlobal({ enabled: true, ...backup })
  await h.save('local', { enabled: true, ...backup, model: 'three' })
  await h.save('paused', { paused: true })
  const next = { ...backup, reasoningEffort: 'high' }
  await h.saveGlobal({ enabled: true, ...next })
  const reopened = h.create()
  for (const id of ['local', 'paused', 'new']) {
    const { model, reasoningEffort, inherited } = (await h.get(id, reopened)).value
    assert.deepEqual({ model, reasoningEffort, inherited }, { model: 'two', reasoningEffort: 'high', inherited: true })
  }
  assert.equal((await h.get('paused', reopened)).value.enabled, false)
  assert.equal((await h.get('local', reopened)).value.localEnabled, true)
  await h.save('local', { enabled: true, ...backup, model: 'three' })
  assert.equal((await h.get('local')).value.model, 'three')
  assert.equal((await h.getGlobal()).value.model, 'two')
})

test('a conversation can opt out globally, keep its draft, and resume without changing other conversations', async (t) => {
  const h = await fixture(t)
  const shared = { ...backup, reasoningEffort: 'high' }
  await h.saveGlobal({ enabled: true, ...shared })
  const paused = h.add('paused')
  const sibling = h.add('sibling')
  await h.save('paused', { paused: true })
  const reopened = h.create()
  assert.equal((await h.get('paused', reopened)).value.paused, true)
  assert.equal((await h.get('paused', reopened)).value.enabled, false)
  await h.fail(paused)
  await h.fail(sibling)
  assert.deepEqual(paused.model.current(), primary)
  assert.equal(paused.messages.length, 0)
  assert.deepEqual(sibling.model.current(), shared)
  assert.equal(sibling.messages.length, 1)
  const local = { ...backup, model: 'three', reasoningEffort: 'low' }
  assert.equal((await h.save('paused', { enabled: true, ...local })).value.enabled, false)
  assert.deepEqual((await h.getGlobal()).value, { available: true, enabled: true, ...shared })
  assert.equal((await h.save('paused', { paused: false })).value.enabled, true)
  await h.fail(paused)
  assert.deepEqual(paused.model.current(), local)
  assert.equal(paused.messages.length, 1)
})

test('a completed quota continuation saves the previous main model and effort for this conversation only', async (t) => {
  const h = await fixture(t)
  const agent = h.add('swap')
  h.add('sibling')
  const original = { ...primary, reasoningEffort: 'low' }
  const target = { ...backup, reasoningEffort: 'high' }
  agent.model.select(original)
  await h.saveGlobal({ enabled: true, ...target })
  await h.fail(agent)
  assert.deepEqual(agent.model.current(), target)
  assert.equal((await h.get('swap')).value.model, target.model)
  h.completeContinuation(agent)
  const saved = (await h.get('swap')).value
  assert.deepEqual(saved, { available: true, enabled: true, ...original, globalEnabled: true, inherited: false, localEnabled: false })
  assert.deepEqual((await h.get('swap', h.create())).value, saved)
  assert.equal((await h.get('sibling')).value.model, target.model)
  assert.equal((await h.getGlobal()).value.model, target.model)
})

test('fallback notifications only report committed successful swaps and do not replay a fresh baseline', async (t) => {
  const h = await fixture(t)
  const success = h.add('notify-success')
  const failure = h.add('notify-failure')
  const { epoch, sequence } = h.notices()
  const cursor = { epoch, after: sequence }
  const pending = h.notices({ ...cursor, wait: true })
  await h.save('notify-success')
  await h.fail(success)
  assert.deepEqual(h.notices(cursor).events, [])
  h.completeContinuation(success)
  await h.get('notify-success')
  assert.deepEqual(h.notices(cursor).events, [{ sequence: sequence + 1, primary: backup.model, backup: primary.model }])
  assert.deepEqual((await pending).events, h.notices(cursor).events)
  assert.deepEqual((await h.notices({ ...cursor, wait: true })).events, h.notices(cursor).events)
  assert.deepEqual(h.notices().events, [])
  await h.save('notify-failure')
  await h.fail(failure)
  h.completeContinuation(failure, { code: 'QUOTA' })
  assert.deepEqual(h.notices({ epoch, after: sequence + 1 }).events, [])
})

test('a new turn may return to the former primary, but its automatic continuation never bounces back', async (t) => {
  const h = await fixture(t)
  for (const recovered of [true, false]) {
    const id = recovered ? 'recovered' : 'still-exhausted'
    const agent = h.add(id)
    await h.save(id)
    await h.fail(agent)
    h.completeContinuation(agent)
    assert.equal((await h.get(id)).value.model, primary.model)
    await h.fail(agent, { turn: 3, code: 'QUOTA' })
    assert.deepEqual(agent.model.current(), primary)
    assert.equal(agent.messages.length, 2)
    h.completeContinuation(agent, { turn: 4, code: recovered ? undefined : 'ACCOUNT_QUOTA' })
    assert.equal((await h.get(id)).value.model, recovered ? backup.model : primary.model)
    await setImmediate()
    assert.equal(agent.messages.length, 2)
    assert.deepEqual(agent.model.current(), primary)
  }
})

test('a failed or unrelated continuation never swaps backups or retries again', async (t) => {
  const h = await fixture(t)
  for (const [id, options] of [['failed', { code: 'QUOTA' }], ['unrelated', { admitted: false }]]) {
    const agent = h.add(id)
    await h.save(id)
    await h.fail(agent)
    h.completeContinuation(agent, options)
    await setImmediate()
    assert.equal((await h.get(id)).value.model, backup.model)
    assert.deepEqual(agent.model.current(), backup)
    assert.equal(agent.messages.length, 1)
  }
  const agent = h.add('edited')
  await h.save('edited')
  await h.fail(agent)
  await h.save('edited', { enabled: true, ...backup, model: 'three' })
  h.completeContinuation(agent)
  assert.equal((await h.get('edited')).value.model, 'three')
})

test('smaller windows are advisory and failed fallback compaction is reported without changing the backup', async (t) => {
  const h = await fixture(t)
  const agent = h.add('context')
  await h.save('context')
  h.state.contextWindows = { primary: 200000, backup: 36000 }
  assert.deepEqual((await h.get('context')).value.smallerContext, { primary: 200000, backup: 36000 })
  await h.fail(agent)
  assert.equal(agent.messages.length, 1)
  h.completeContinuation(agent, { code: 'MODEL_SWITCH_COMPACTION_FAILED', admitted: false })
  const { model, contextFailure, smallerContext } = (await h.get('context')).value
  assert.equal(model, backup.model)
  assert.equal(contextFailure, 'MODEL_SWITCH_COMPACTION_FAILED')
  assert.equal(smallerContext, undefined)
  assert.equal(agent.messages.length, 1)
})

test('feature switch suspends fallback without clearing saved settings or resuming stale attempts', async (t) => {
  const h = await fixture(t)
  const agent = h.add('main')
  const selection = { ...backup, reasoningEffort: 'high' }
  await h.save('main', { enabled: true, ...selection })
  h.state.generation = null
  assert.equal((await h.get('main')).value.available, false)
  await h.fail(agent)
  assert.deepEqual(agent.model.current(), primary)
  assert.equal(agent.messages.length, 0)
  h.state.generation = 2
  assert.deepEqual((await h.get('main')).value, { available: true, enabled: true, ...selection })
  await h.fail(agent, { beforeEnd() { h.state.generation = null; h.state.generation = 4 } })
  assert.deepEqual(agent.model.current(), primary)
  await h.fail(agent)
  assert.deepEqual(agent.model.current(), selection)
  assert.equal(agent.messages.length, 1)
})

test('hard quota selects the backup and continues the same conversation just once', async (t) => {
  const h = await fixture(t)
  const agent = h.add('main')
  await h.save('main')
  assert.deepEqual(agent.model.current(), primary)
  await h.fail(agent, { tool: 'done' })
  assert.deepEqual(agent.model.current(), backup)
  assert.equal(agent.messages.length, 1)
  assert.match(agent.messages[0].content[0].text, /请接着完成上一轮任务/)
  assert.equal(agent.events.filter((event) => event.type === 'tool/call').length, 1)
})

test('backup effort is validated, persisted, resettable and applied only on actual fallback', async (t) => {
  const h = await fixture(t)
  const agent = h.add('main')
  const selection = { ...backup, reasoningEffort: 'high' }
  assert.equal((await h.save('main', { enabled: false, ...backup, reasoningEffort: 'foreign' })).error, 'invalid-reasoning-effort')
  await h.save('main', { enabled: true, ...selection })
  assert.deepEqual((await h.get('main')).value, { available: true, enabled: true, ...selection })
  await h.save('main', { enabled: false })
  assert.deepEqual((await h.get('main', h.create())).value, { available: true, enabled: false, ...selection })
  assert.deepEqual((await h.save('main', { enabled: false, ...backup })).value, { available: true, enabled: false, ...backup })
  await h.save('main', { enabled: true, ...selection })
  assert.deepEqual(agent.model.current(), primary)
  await h.fail(agent)
  assert.deepEqual(agent.model.current(), selection)
  assert.equal(agent.messages.length, 1)
})

test('reopening the fallback pane during an effort save reads the committed level', async (t) => {
  const h = await fixture(t)
  h.add('main')
  await h.save('main')
  const gate = Promise.withResolvers()
  h.state.validation = gate.promise
  const pending = h.save('main', { enabled: true, ...backup, reasoningEffort: 'high' })
  const reopened = h.get('main')
  await setImmediate()
  gate.resolve({ reasoning: { efforts: [{ id: 'high' }] } })
  assert.equal((await pending).value.reasoningEffort, 'high')
  assert.equal((await reopened).value.reasoningEffort, 'high')
})

test('an effort removed from the backup model is not used for fallback', async (t) => {
  const h = await fixture(t)
  const agent = h.add('main')
  await h.save('main', { enabled: true, ...backup, reasoningEffort: 'high' })
  h.state.efforts = ['low']
  await h.fail(agent)
  assert.deepEqual(agent.model.current(), primary)
  assert.equal(agent.messages.length, 0)
})

test('rate limits and competing or unsafe activity do not cause a fallback', async (t) => {
  const h = await fixture(t)
  for (const name of ['rate', 'tool', 'input', 'manual', 'goal', 'image', 'cancel', 'disable']) {
    const agent = h.add(name)
    await h.save(name)
    if (name === 'goal') h.state.goal = { phase: 'active', activation: 'armed' }
    if (name === 'image') agent.history.push({ content: [{ type: 'image' }] })
    const deferred = Promise.withResolvers()
    if (name === 'cancel' || name === 'disable') h.state.validation = deferred.promise
    const manual = { provider: 'other', model: 'manual' }
    await h.fail(agent, { code: name === 'rate' ? 'RATE_LIMIT' : 'QUOTA', tool: name === 'tool' ? 'pending' : undefined, beforeEnd() {
      if (name === 'input') agent.inbox.hasPending = true
      if (name === 'manual') agent.model.select(manual)
      if (name === 'goal') h.state.goal.activation = 'disarmed'
    } })
    if (name === 'cancel') agent.controller.abort()
    if (name === 'disable') await h.save(name, { enabled: false })
    deferred.resolve({ inputModalities: ['text'] })
    await setImmediate()
    assert.deepEqual(agent.model.current(), name === 'manual' ? manual : primary, name)
    assert.equal(agent.messages.length, 0, name)
    h.state.goal = undefined
    h.state.validation = undefined
  }
})
