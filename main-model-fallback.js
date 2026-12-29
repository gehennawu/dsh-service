import { randomUUID } from 'node:crypto'
import { open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { listenRequestFailure } from './request-failure.js'

const QUOTA_CODES = new Set(['ACCOUNT_QUOTA', 'QUOTA'])
const CONTEXT_FAILURES = new Set(['MODEL_SWITCH_COMPACTION_FAILED', 'CONTEXT_WINDOW_EXCEEDED'])
const OFF = Object.freeze({ enabled: false })
const MAX_ENTRIES = 4096
const MAX_TURN_EVENTS = 8192
const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 512 && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value)
const isRoute = (value) => isId(value?.provider) && isId(value?.model)
const sameRoute = (left, right) => left?.provider === right?.provider && left?.model === right?.model
const sameSelection = (left, right) => sameRoute(left, right) && left?.reasoningEffort === right?.reasoningEffort
const effortSupported = (model, effort) => effort === undefined || (Array.isArray(model.reasoning?.efforts) && model.reasoning.efforts.some((level) => level.id === effort))
const selectRoute = ({ provider, model, reasoningEffort }) => ({ provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) })

const ZHIPU_QUOTA_HINT = /(?:已达到|超过).{0,32}(?:使用上限|用量上限)|(?:额度|限额|配额)(?:已)?(?:耗尽|用完|用尽)/
const SUBSCRIPTION_QUOTA_HINT = /(?:订阅|套餐).{0,12}(?:额度|限额|配额|使用上限|用量上限)已?(?:耗尽|用完|用尽)|(?:达到|超过|用完).{0,12}(?:订阅|套餐).{0,12}(?:额度|限额|配额|使用上限|用量上限)/
const PLAN_LIMIT = /\b(?:hit|reached|exceeded|exhausted|used up) (?:your |the )?(?:subscription|plan) (?:usage limit|quota|usage allowance)\b/i
const PLAN_STATUS = /\b(?:subscription|plan) (?:usage limit|quota|usage allowance) (?:has been |is )?(?:reached|exhausted|used up|exceeded)\b|\b(?:subscription|plan)(?: quota)? has reached its (?:usage )?limit\b/i

// Text-only rate limits must assert exhaustion, not deny it or report a usage milestone.
const CONDITIONAL = /如果|假如|假设|若|一旦|是否|当(?=您|你|已|套餐|订阅)|(?:耗尽|用完|用尽|上限|额度|配额|限额|%)\s*(?:时|后|将|则)|\b(?:if|unless|whether|when|once)\b/i
const UNCONFIRMED_ZH = /(?:并非|不是|可能|或许|预计)\s*(?:您的?|你的?)?(?:套餐|订阅|额度|限额|配额)|(?:未|没有|并非|不是|不曾|不会|不|无需|将要?|快要?|可能|或许|预计|接近|差点|尚差)\s*(?:能|得|已经?|会|真正|实际|完全){0,2}\s*(?:达到|超过|耗尽|用完|用尽|使用|用|消耗|剩余)/
const UNCONFIRMED_EN = /\bnot possible that\b|(?:\b(?:not|never|no|cannot|almost|nearly|soon|possibly|may|might|could|would|will|about to)\b|n['’]t\b)(?:\s+(?:yet|even|already|quite|been|have|be|fully|actually|really|soon))*\s+(?:hit|reached|exceeded|exhausted|used(?: up)?)\b/i
// Only the two endpoints can confirm exhaustion. Keep intermediate or ambiguous values conservative.
const PERCENTAGE = /百分之\s*([零〇一二两三四五六七八九十百千万点\d]+(?:[.,]\d+)?)|(?<!\d)(\d+(?:[.,]\d+)?)\s*(?:%|percent\b)/gi
function normalizePercentage(_, chinese, numeric) {
  const value = chinese ?? numeric
  if (/^(?:一?百|100)(?:[点.,][零〇0]+)?$/.test(value)) return '100%'
  if (/^[零〇0]+(?:[点.,][零〇0]+)?$/.test(value)) return '0%'
  return 'partial%'
}

function contradictsExhaustion(clause) {
  for (const match of clause.matchAll(/partial%|100%|0%/g)) {
    const before = clause.slice(0, match.index)
    const after = clause.slice(match.index + match[0].length)
    const remaining = /(?:剩余|还剩|仅剩|剩下|remaining|left)\s*[:为]?\s*$/i.test(before)
      || /^\s*(?:remaining|left)\b/i.test(after)
    if (match[0] !== (remaining ? '0%' : '100%')) return true
  }
  return false
}

const FULL_SUBSCRIPTION = /(?:套餐|订阅)(?:额度|限额|配额|使用上限|用量上限)\s*:?\s*(?:已?(?:使用|用|消耗|达到)\s*100%|(?:剩余|还剩|仅剩)\s*0%)|已(?:使用|用|消耗)\s*100%\s*的?(?:套餐|订阅)(?:额度|限额|配额)/
const FULL_PLAN = /\b(?:(?:you have|you['’]ve) (?:used|reached) 100% of|0% remaining on) (?:your |the )?(?:plan|subscription) (?:quota|usage limit)\b/i
const PLAN_PERCENT = /\b(?:plan|subscription) (?:quota|usage limit):? (?:has )?(?:0% (?:remaining|left)|100% used)\b/i

function assertsQuotaLimit(clause, zhipu) {
  if (FULL_SUBSCRIPTION.test(clause)) return true
  if (zhipu) return ZHIPU_QUOTA_HINT.test(clause)
  return SUBSCRIPTION_QUOTA_HINT.test(clause) || PLAN_LIMIT.test(clause) || PLAN_STATUS.test(clause)
    || FULL_PLAN.test(clause) || PLAN_PERCENT.test(clause)
}

function isQuotaFailure(provider, failure) {
  if (QUOTA_CODES.has(failure?.code)) return true
  if (failure?.code !== 'RATE_LIMIT' || typeof failure.message !== 'string' || failure.message.length > 4096) return false
  let message = failure.message.trim().replace(/^429(?:\s+|:\s*)/, '')
  let vendorCode
  if (message.startsWith('{')) {
    let response
    try { response = JSON.parse(message) } catch { return false }
    const error = response?.error ?? response
    vendorCode = error?.code
    message = error?.message
  }
  if (typeof message !== 'string') return false
  const zhipu = provider === 'zai-coding-cn'
  if (zhipu && vendorCode !== '1308' && vendorCode !== 1308) return false
  let confirmed = false
  const text = message.normalize('NFKC').replaceAll('已经', '已').replaceAll('百分百', '100%')
    .replace(PERCENTAGE, normalizePercentage)
  for (const sentence of text.split(/[。!;\n]|\.(?!\d)|(?<=\?)/)) {
    if (sentence.endsWith('?')) continue
    for (const clause of sentence.split(',')) {
      const explicit = assertsQuotaLimit(clause, zhipu)
      const usage = /^\s*(?:partial|100|0)%\s*$|剩余|还剩|仅剩|剩下|已用|使用|消耗|\b(?:used|remaining|left)\b/i.test(clause)
      if ((explicit || usage) && contradictsExhaustion(clause)) return false
      if (explicit && !CONDITIONAL.test(clause) && !UNCONFIRMED_ZH.test(clause) && !UNCONFIRMED_EN.test(clause)) confirmed = true
    }
  }
  return confirmed
}

function decodeConfig(text) {
  const raw = JSON.parse(text)
  if (raw?.version !== 1 || !Array.isArray(raw.sessions) || raw.sessions.length > MAX_ENTRIES) throw new Error('invalid fallback configuration')
  const config = new Map()
  for (const entry of raw.sessions) {
    if (!Array.isArray(entry) || !isId(entry[0]) || typeof entry[1]?.enabled !== 'boolean' || config.has(entry[0])) {
      throw new Error('invalid fallback configuration entry')
    }
    const [id, selection] = entry
    if (selection.reasoningEffort !== undefined && !isId(selection.reasoningEffort)) throw new Error('invalid fallback reasoning effort')
    const hasRoute = isRoute(selection)
    if (!hasRoute && (selection.provider !== undefined
      || selection.model !== undefined || selection.reasoningEffort !== undefined)) throw new Error('invalid fallback configuration route')
    if (selection.paused !== undefined && typeof selection.paused !== 'boolean') throw new Error('invalid fallback pause')
    config.set(id, { enabled: selection.enabled, ...(hasRoute ? selectRoute(selection) : {}), ...(selection.paused ? { paused: true } : {}) })
  }
  const global = raw.global ?? OFF
  if (typeof global.enabled !== 'boolean' || (global.enabled || global.provider !== undefined || global.model !== undefined) && !isRoute(global)
    || (global.reasoningEffort !== undefined && (!isRoute(global) || !isId(global.reasoningEffort)))) throw new Error('invalid global fallback')
  return { sessions: config, global: { enabled: global.enabled, ...selectRoute(global) } }
}

async function persist(file, config) {
  const temporary = `${file}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try {
    try { await handle.writeFile(JSON.stringify({ version: 1, sessions: [...config.sessions], global: config.global }) + '\n') }
    finally { await handle.close() }
    await rename(temporary, file)
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

function agentSupported(agent) {
  const header = agent?.session?.header
  return header != null && header.origin !== 'subagent' && !(header.delegationDepth > 0)
    && typeof agent.model?.current === 'function' && typeof agent.model.select === 'function'
    && typeof agent.whenIdle === 'function' && typeof agent.runMaintenance === 'function' && typeof agent.followup === 'function'
    && typeof agent.session.snapshotEvents === 'function' && typeof agent.session.deriveMessages === 'function'
    && typeof agent.inbox?.hasPending === 'boolean'
}

// Only resume an actual ordinary user turn whose tool calls all reached a
// definite result. Never replay the original message or its tool calls.
function resumableTurn(session, turn) {
  const start = Math.max(0, session.seq - MAX_TURN_EVENTS)
  const events = session.snapshotEvents(start)
  const calls = new Set()
  let ordinaryUser = false
  for (let index = events.length - 1; index >= 0; index--) {
    const { type, data } = events[index]
    if (type === 'turn/start') return data.turn === turn && ordinaryUser && calls.size === 0
    if (type === 'user/message' && (data.source?.kind === 'user' || data.source?.kind === 'retry')) ordinaryUser = true
    if (type === 'tool/result' && data.turn === turn) {
      if (data.error || data.message?.isError || !isId(data.message?.toolCallId)) return false
      calls.add(data.message.toolCallId)
    }
    if (type === 'tool/call' && data.turn === turn && !calls.delete(data.callId)) return false
  }
  return false
}

export function createMainModelFallback({ ctx, dir, providerAvailability, rpcTechnicalFailure, listModels, featureGeneration = () => 0, notifySwap, waitForSwap }) {
  const file = join(dir, 'dsh-service-main-model-fallback.json')
  const candidates = new WeakMap()
  const scheduled = new WeakSet()
  const continuations = new WeakMap()
  const contextFailures = new WeakMap()
  const noticeEpoch = randomUUID()
  const swapNotices = []
  let noticeSequence = 0
  const pendingWrites = new Map()
  const lifetime = new AbortController()
  let writeTail = Promise.resolve()
  let config
  let load
  let disposed = false
  const read = () => load ??= readFile(file, 'utf8').then(decodeConfig, (error) => {
    if (error?.code === 'ENOENT') return { sessions: new Map(), global: OFF }
    throw error
  }).then((loaded) => config = loaded)
  // A local model wins independently of the local opt-in. Global opt-in
  // applies to all main conversations but does not rewrite their saved flag.
  const effective = (state, id) => {
    const local = state?.sessions.get(id)
    const global = state?.global
    return {
      selected: isRoute(local) ? local : isRoute(global) ? global : undefined,
      enabled: local?.paused !== true && (local?.enabled === true || global?.enabled === true),
    }
  }
  const isBlockedByGoal = (agent) => ctx.get('goals')?.get?.(agent)?.phase === 'active'
  const agents = () => ctx.get('agents')
  const getAgent = (id) => agents()?.get?.(id)
  const canList = () => typeof ctx.get('llm')?.listModels === 'function' && typeof ctx.get('llm')?.resolveModelInfo === 'function'
  const available = (agent) => featureGeneration() !== null && !disposed && agentSupported(agent) && canList()

  const routeEnabled = (provider, model) => providerAvailability?.enabled?.(provider) !== false && providerAvailability?.modelEnabled(provider, model) !== false

  async function catalogModel(route, signal) {
    await providerAvailability?.loading
    if (disposed || signal?.aborted || !routeEnabled(route.provider, route.model)) return null
    const llm = ctx.get('llm')
    if (!llm?.listProviders().some((entry) => entry.id === route.provider)) return null
    const models = await llm.listModels(route.provider)
    if (disposed || signal?.aborted || !models.some((entry) => entry.id === route.model)) return null
    return llm.resolveModelInfo(route.provider, route.model, signal)
  }

  async function resume(agent, event, candidate, selected, revision) {
    const { session } = agent
    const stillValid = (expected = candidate.selection, expectedSeq = revision) => available(agent) && featureGeneration() === candidate.generation && !candidate.signal.aborted && agent.status === 'idle'
      && getAgent(session.id) === agent && session.seq === expectedSeq && !agent.inbox.hasPending
      && effective(config, session.id).selected === selected && effective(config, session.id).enabled
      && config.global === candidate.global && !pendingWrites.has(session.id) && !pendingWrites.has(null) && !isBlockedByGoal(agent)
      && sameSelection(agent.model.current(), expected)
      && routeEnabled(selected.provider, selected.model)
    await agent.whenIdle()
    if (!stillValid() || !resumableTurn(session, event.data.turn)) return
    await agent.runMaintenance(async (signal) => {
      const validationSignal = AbortSignal.any([signal, lifetime.signal, AbortSignal.timeout(8_000)])
      let cancel
      const aborted = new Promise((resolve) => { cancel = () => resolve(null) })
      validationSignal.addEventListener('abort', cancel, { once: true })
      let model
      try {
        if (validationSignal.aborted) return
        model = await Promise.race([catalogModel(selected, validationSignal), aborted])
      } finally {
        validationSignal.removeEventListener('abort', cancel)
      }
      if (!model || !effortSupported(model, selected.reasoningEffort) || validationSignal.aborted || !stillValid()) return
      const modalities = model.inputModalities
      if (session.deriveMessages().some((message) => message.content.some((block) => block.type === 'image' && block.offloaded !== true))
        && !modalities?.includes('image')) return
      if (!stillValid()) return
      const message = {
        id: randomUUID(), role: 'user', source: { kind: 'user' },
        content: [{ type: 'text', text: `主模型额度耗尽，已切换到 ${selected.provider}/${selected.model}。请接着完成上一轮任务，保留已有进展，不要重复执行已经成功的操作。\nThe main model ran out of quota. Continue the unfinished task using existing progress; do not repeat successful operations.` }],
      }
      agent.model.select(selectRoute(selected))
      // Selection can synchronously notify observers. Only our own selection may advance the session.
      const afterSelect = session.seq
      if (afterSelect !== revision) {
        if (afterSelect !== revision + 1) return
        const [change] = session.snapshotEvents(revision)
        if (change?.type !== 'model/selection' || !sameSelection(change.data, selected)) return
      }
      if (!signal.aborted && stillValid(selected, afterSelect)) {
        contextFailures.delete(agent)
        continuations.set(agent, { candidate, messageId: message.id, originalText: message.content[0].text, turn: event.data.turn + 1, admitted: false,
          local: config.sessions.get(session.id) })
        try { agent.followup(message) } catch (error) {
          // The inbox can commit before a synchronous observer throws. Never send twice or force a wake.
          const queue = agent.inbox.nextTurn
          if (Array.isArray(queue) && queue.some(item => item?.id === message.id)) {
            ctx.logger?.warn?.('dsh-service: fallback message queued but wakeup unconfirmed')
            return
          }
          continuations.delete(agent)
          throw error
        }
      }
    })
  }

  function onRequestError({ agent, turn, step, provider, failure, signal }, next, attemptedConfig) {
    if (!available(agent)) return next()
    candidates.delete(agent)
    if (continuations.get(agent)?.turn === turn) return next()
    const { selected, enabled } = effective(config, agent.session.id)
    try {
      const selection = agent.model.current()
      const attempted = agent.session.requestHeader()?.config
      if (selected && enabled && isQuotaFailure(provider, failure) && signal?.aborted === false
        && isRoute(selection) && provider === selection.provider && sameRoute(selection, attempted) && !sameRoute(selected, selection)
        && (!attemptedConfig || sameRoute(selection, attemptedConfig))
        && !agent.inbox.hasPending && !isBlockedByGoal(agent)) {
        candidates.set(agent, { turn, step, code: failure.code, signal, global: config.global, generation: featureGeneration(), selection: { ...selection }, selected })
        // End the failed turn instead of letting the retry plugin consume this
        // confirmed window exhaustion. The normal turn/end safety checks still apply.
        if (provider === 'zai-coding-cn' && failure.code === 'RATE_LIMIT') return Promise.resolve(undefined)
      }
    } catch (_) { /* Keep the original host failure on unavailable session state. */ }
    return next()
  }

  function finishContinuation(agent, event, continuation) {
    const { session } = agent
    const { candidate, local } = continuation
    const valid = () => available(agent) && getAgent(session.id) === agent && !isBlockedByGoal(agent)
      && featureGeneration() === candidate.generation && config.global === candidate.global && config.sessions.get(session.id) === local
      && sameSelection(agent.model.current(), candidate.selected) && sameRoute(session.requestHeader()?.config, candidate.selected)
    if (!continuation.admitted || event.data.reason?.kind !== 'completed' || !valid()) return
    const pending = writeTail.then(async () => {
      if (!valid() || (!local && config.sessions.size >= MAX_ENTRIES)) return
      const value = { enabled: local?.enabled === true, ...selectRoute(candidate.selection) }
      const next = { ...config, sessions: new Map(config.sessions).set(session.id, value) }
      await persist(file, next)
      config = next
      if (!disposed && featureGeneration() === candidate.generation) {
        swapNotices.push({ sequence: ++noticeSequence, primary: candidate.selected.model, backup: candidate.selection.model })
        if (swapNotices.length > 64) swapNotices.shift()
        notifySwap?.()
      }
    })
    pendingWrites.set(session.id, pending)
    writeTail = pending.catch(() => {})
    void pending.catch(() => ctx.logger?.warn?.('dsh-service: could not save the previous model as the session backup'))
      .finally(() => { if (pendingWrites.get(session.id) === pending) pendingWrites.delete(session.id) })
  }

  // The host returns unadmitted claims to nextTurn before turn/end. Never clear or replay user input.
  function withdrawPendingContinuation(agent, session, { messageId, originalText }) {
    try {
      if (disposed || agent.session !== session || getAgent(session.id) !== agent) return
      const inbox = agent.inbox
      const queue = inbox.nextTurn
      const pending = Array.isArray(queue) && queue.find(message => message?.id === messageId)
      // Queue edits retain the ID. A changed message belongs to the user, even if its ID matches.
      if (!pending || pending.content?.length !== 1 || pending.content[0]?.type !== 'text'
        || pending.content[0].text !== originalText) return
      if (typeof inbox.remove === 'function' && inbox.remove(messageId)) return
    } catch (_) { /* Keep the host queue intact if targeted removal is unavailable. */ }
    ctx.logger?.warn?.('dsh-service: could not withdraw pending fallback message')
  }

  function onEvent(session, event) {
    if (disposed || !config || !['turn/start', 'user/message', 'turn/end'].includes(event.type)) return
    const agent = getAgent(session.id)
    if (!agent || agent.session !== session) return
    const continuation = continuations.get(agent)
    if (continuation) {
      if (event.type === 'turn/start' && event.data.turn === continuation.turn) continuation.started = true
      if (event.type === 'user/message' && continuation.started && event.data.id === continuation.messageId) continuation.admitted = true
      if (event.type === 'turn/end' && event.data.turn >= continuation.turn) {
        continuations.delete(agent)
        if (event.data.turn === continuation.turn) {
          const code = event.data.reason?.error?.code
          if (continuation.started && event.data.reason?.kind === 'error' && CONTEXT_FAILURES.has(code)
            && sameSelection(agent.model.current(), continuation.candidate.selected)) {
            contextFailures.set(agent, { code, route: continuation.candidate.selected, generation: continuation.candidate.generation })
          }
          candidates.delete(agent)
          if (continuation.started && !continuation.admitted) {
            // inbox.remove appends a session event; the host rejects reentrant appends during turn/end.
            queueMicrotask(() => withdrawPendingContinuation(agent, session, continuation))
          }
          finishContinuation(agent, event, continuation)
          return
        }
      }
    }
    if (event.type !== 'turn/end') return
    if (event.data.reason?.kind === 'completed') contextFailures.delete(agent)
    const candidate = candidates.get(agent)
    candidates.delete(agent)
    if (candidate === undefined || featureGeneration() !== candidate.generation || scheduled.has(agent) || event.data.turn !== candidate.turn
      || event.data.reason?.kind !== 'error' || event.data.reason.error?.code !== candidate.code
      || !isQuotaFailure(candidate.selection.provider, event.data.reason.error)
      || config.global !== candidate.global || !effective(config, session.id).enabled || effective(config, session.id).selected !== candidate.selected || session.seq !== event.seq + 1) return
    scheduled.add(agent)
    void resume(agent, event, candidate, candidate.selected, session.seq)
      .catch(() => ctx.logger?.warn?.('dsh-service: quota fallback could not continue the session'))
      .finally(() => scheduled.delete(agent))
  }

  // Load with the Host services so resumed sessions do not depend on opening a menu first.
  function install(scope) {
    void read().catch(() => ctx.logger?.warn?.('dsh-service: session quota fallback settings could not be loaded'))
    return scope.effect(() => {
      const stopRequest = listenRequestFailure(scope, onRequestError, agent => candidates.delete(agent))
      const stopEvents = scope.on('session/event', onEvent)
      return () => { stopEvents(); stopRequest() }
    }, 'dsh-service main model quota fallback')
  }

  async function contextDetails(agent, selected) {
    const main = agent.model.current()
    const last = contextFailures.get(agent)
    const failure = last?.generation === featureGeneration() && sameRoute(main, last.route) ? { contextFailure: last.code } : {}
    if (!isRoute(main) || !isRoute(selected) || sameRoute(main, selected)) return failure
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(1_500)])
    if (signal.aborted) return failure
    let abort
    const timeout = new Promise((resolve) => { abort = () => resolve(null) })
    signal.addEventListener('abort', abort, { once: true })
    try {
      const llm = ctx.get('llm')
      const models = await Promise.race([timeout, Promise.all([main, selected].map(({ provider, model }) => llm.resolveModelInfo(provider, model, signal)))])
      const [primary, backup] = models?.map((model) => model?.context?.contextWindow) ?? []
      return Number.isSafeInteger(primary) && Number.isSafeInteger(backup) && backup > 0 && backup < primary
        ? { ...failure, smallerContext: { primary, backup } } : failure
    } catch { return failure }
    finally { signal.removeEventListener('abort', abort) }
  }

  const route = (save, global = false) => ({ feature: 'mainModelFallback', ...(save ? { audit: true } : {}), handle: async (payload) => {
    const generation = featureGeneration()
    const id = global ? null : payload?.sessionId
    if (!global && !isId(id)) return { ok: false, error: 'invalid-session' }
    const agent = global ? null : getAgent(id)
    const valid = () => !disposed && featureGeneration() !== null && featureGeneration() === generation && (global ? canList() : available(agent) && getAgent(id) === agent)
    const view = (state) => {
      if (global) return { available: true, ...state.global }
      const local = state.sessions.get(id)
      const { selected, enabled } = effective(state, id)
      return { available: true, ...(selected ? selectRoute(selected) : OFF), enabled, ...(local?.paused ? { paused: true } : {}), ...(state.global.enabled ? { globalEnabled: true } : {}), ...(isRoute(state.global) ? { inherited: !isRoute(local) } : {}), ...(local?.paused || state.global.enabled ? { localEnabled: local?.enabled === true } : {}) }
    }
    if (!valid()) return { ok: true, value: { available: false, ...OFF } }
    const reply = async (value) => {
      if (global || !value.available) return { ok: true, value }
      const details = await contextDetails(agent, value)
      return { ok: true, value: valid() ? { ...value, ...details } : { available: false, ...OFF } }
    }
    if (!save) {
      try {
        // The initial load promise keeps the original map; writes publish a new one.
        // Reopening during a save should also see its committed value (or the last
        // good value if the write failed).
        await Promise.all([pendingWrites.get(id)?.catch(() => {}), !global && pendingWrites.get(null)?.catch(() => {})])
        const current = config ?? await read()
        if (!valid()) return { ok: true, value: { available: false, ...OFF } }
        return await reply(view(current))
      } catch (error) { return rpcTechnicalFailure(error) }
    }
    const reset = !global && payload?.inherit === true
    const changePause = !global && typeof payload?.paused === 'boolean'
    if (payload?.paused !== undefined && (!changePause || reset || payload.enabled !== undefined || payload.provider !== undefined || payload.model !== undefined || payload.reasoningEffort !== undefined)) return { ok: false, error: 'invalid-fallback-state' }
    if (!reset && !changePause && typeof payload?.enabled !== 'boolean') return { ok: false, error: 'invalid-fallback-state' }
    if ((payload.provider !== undefined || payload.model !== undefined) && !isRoute(payload)) return { ok: false, error: 'invalid-model-route' }
    if (payload.reasoningEffort !== undefined && (!isId(payload.reasoningEffort) || !isRoute(payload))) return { ok: false, error: 'invalid-reasoning-effort' }
    const write = async () => {
      const current = config ?? await read()
      if (!valid()) return { ok: true, value: { available: false, ...OFF } }
      const old = global ? current.global : current.sessions.get(id)
      if (reset || changePause) {
        const paused = changePause ? payload.paused : old?.paused === true
        if (!old && !paused) return { ok: true, value: view(current) }
        if (!old && current.sessions.size >= MAX_ENTRIES) return { ok: false, error: 'fallback-config-full' }
        const next = { ...current, sessions: new Map(current.sessions) }
        if (!reset && isRoute(old)) next.sessions.set(id, { enabled: old.enabled, ...selectRoute(old), ...(paused ? { paused: true } : {}) })
        else if (paused || (!reset && old?.enabled)) next.sessions.set(id, { enabled: !reset && old?.enabled === true, ...(paused ? { paused: true } : {}) })
        else next.sessions.delete(id)
        await persist(file, next)
        config = next
        return { ok: true, value: view(next) }
      }
      const selected = isRoute(payload) ? selectRoute(payload) : isRoute(old) ? old : !global && isRoute(current.global) ? current.global : null
      if (payload.enabled && !selected) return { ok: false, error: 'invalid-model-route' }
      const changedRoute = selected && !sameRoute(old, selected)
      const changedSelection = selected && !sameSelection(old, selected)
      if (selected && (changedSelection || payload.enabled)) {
        if ((changedRoute || payload.enabled) && !global && sameRoute(agent.model.current(), selected)) return { ok: false, error: 'same-model-route' }
        const model = await catalogModel(selected)
        if (!model) return { ok: false, error: 'invalid-model-route' }
        if (!effortSupported(model, selected.reasoningEffort)) return { ok: false, error: 'invalid-reasoning-effort' }
      }
      if (!valid()) return { ok: true, value: { available: false, ...OFF } }
      if (selected && (changedRoute || payload.enabled) && !global && sameRoute(agent.model.current(), selected)) return { ok: false, error: 'same-model-route' }
      if (!selected) return { ok: true, value: view(current) }
      if (!global && !old && current.sessions.size >= MAX_ENTRIES) return { ok: false, error: 'fallback-config-full' }
      const keepsOverride = global || isRoute(old) || (isRoute(payload) && !sameSelection(payload, current.global))
      const value = { enabled: payload.enabled, ...(keepsOverride ? selectRoute(selected) : {}), ...(!global && old?.paused ? { paused: true } : {}) }
      if (old?.enabled === value.enabled && !changedSelection) return { ok: true, value: view(current) }
      // Every committed global change establishes a new default route. Leave
      // independent session opt-ins and pauses intact; later local picks override it.
      const sessions = global ? new Map([...current.sessions].flatMap(([key, local]) =>
        local.enabled || local.paused ? [[key, { enabled: local.enabled, ...(local.paused ? { paused: true } : {}) }]] : []))
        : new Map(current.sessions).set(id, value)
      const next = { sessions, global: global ? value : current.global }
      await persist(file, next)
      config = next
      return { ok: true, value: view(next) }
    }
    const pending = writeTail.then(write)
    pendingWrites.set(id, pending)
    writeTail = pending.catch(() => {})
    let result
    try { result = await pending }
    catch (error) { return rpcTechnicalFailure(error) }
    finally { if (pendingWrites.get(id) === pending) pendingWrites.delete(id) }
    return result.ok ? await reply(result.value) : result
  } })

  return {
    install,
    dispose: () => { disposed = true; lifetime.abort() },
    routes: { 'main-model-fallback': route(false),  'main-model-fallback-save': route(true),
      'main-model-fallback-defaults': route(false, true), 'main-model-fallback-defaults-save': route(true, true),
      'main-model-fallback-notices': { feature: 'mainModelFallback', handle: (payload, _, signal) => {
        const { epoch, after } = payload ?? {}
        const snapshot = (push) => {
          const current = !disposed && featureGeneration() !== null
          const events = current && epoch === noticeEpoch && Number.isSafeInteger(after) && after >= 0
            ? swapNotices.filter((notice) => notice.sequence > after) : []
          return { ok: true, value: { epoch: noticeEpoch, sequence: noticeSequence, events, push } }
        }
        if (waitForSwap && payload?.wait === true && epoch === noticeEpoch && after === noticeSequence) {
          return waitForSwap(signal).then(snapshot)
        }
        return snapshot(Boolean(waitForSwap))
      } },
      'main-model-fallback-catalog': { feature: 'mainModelFallback', handle: async () => {
        const generation = featureGeneration()
        if (generation === null || disposed || !canList() || !listModels) return { ok: false, error: 'unsupported' }
        try {
          await providerAvailability?.loading
          const { models } = await listModels(ctx.get('llm'))
          if (generation !== featureGeneration() || disposed) return { ok: false, error: 'feature-disabled' }
          const groups = new Map()
          for (const { provider, providerName, id, name, reasoning } of models) {
            if (!routeEnabled(provider, id)) continue
            if (!groups.has(provider)) groups.set(provider, { id: provider, name: providerName, models: [] })
            groups.get(provider).models.push({ id, name, ...(reasoning ? { reasoning } : {}) })
          }
          return { ok: true, value: { groups: [...groups.values()] } }
        } catch (error) { return rpcTechnicalFailure(error) }
      } },
    },
  }
}
