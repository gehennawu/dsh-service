import { createHash, randomBytes } from 'node:crypto'
import { credentialValueValid } from './credential-grants.js'

export const QUOTA_CREDENTIAL_REF_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const QUOTA_CREDENTIAL_PLAN_TTL_MS = 5 * 60 * 1000
const QUOTA_CREDENTIAL_PLAN_MAX = 64
const MAX_IMPACT_USERS = 64

/** 稳定、不可从浏览器指定的专用凭据引用；provider 名只用于展示，哈希避免碰撞与长度问题。 */
export function deriveQuotaCredentialRef(provider) {
  const slug = String(provider ?? '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'provider'
  const digest = createHash('sha256').update(String(provider ?? '')).digest('hex').slice(0, 10)
  return `DSH_QUOTA_${slug}_${digest}`.slice(0, 128)
}

export function quotaGrantScope({ provider, ref, kind, target }) {
  if (typeof provider !== 'string' || provider === '' || !QUOTA_CREDENTIAL_REF_RE.test(String(ref ?? ''))
    || typeof kind !== 'string' || kind === '' || typeof target !== 'string' || target === '') return undefined
  return { purpose: 'quota', provider, ref, target, kind }
}

function sameScope(a, b) {
  return a !== undefined && b !== undefined && a.purpose === b.purpose && a.provider === b.provider
    && a.ref === b.ref && a.target === b.target && a.kind === b.kind
}

function digestOf(value) {
  return createHash('sha256').update(value).digest('hex')
}

/** 额度的授权检查、影响预览和两段式确认（计划只在内存，磁盘不落秘密或摘要）。 */
export function createQuotaCredentials({
  credentialGrants,
  profiles,
  refreshConfig,
  serializeConfigWrite,
  resolveKind,
  credentialPolicy,
  grantTarget,
  throttle,
  credentials,
  env = process.env,
}) {
  if (credentialGrants === undefined) {
    const unavailable = () => ({ ok: false, error: 'grant-store-unavailable' })
    return { inspect: unavailable, authorize: () => undefined, grant: unavailable, grantRevoke: unavailable, setCredential: unavailable, unsetCredential: unavailable, reconcile: () => false, resolve: async () => { throw new Error('grant-store-unavailable') } }
  }
  const plans = new Map()
  // 撤销落盘失败过的授权 row id 永久不再信任，即使下一步目标又回到旧值。
  const invalidated = new Set()
  const refLock = (ref, work) => typeof credentialGrants.withRefLock === 'function'
    ? credentialGrants.withRefLock(ref, work)
    : Promise.resolve().then(() => work({ generation: 0, changing: false, change: fn => Promise.resolve().then(fn) }))
  const generationOf = (ref) => typeof credentialGrants.refGeneration === 'function' ? credentialGrants.refGeneration(ref) : 0
  const changingOf = (ref) => typeof credentialGrants.refChanging === 'function' ? credentialGrants.refChanging(ref) : false

  const forgetPlans = () => {
    const now = Date.now()
    for (const [id, plan] of plans) if (plan.expires <= now) plans.delete(id)
    while (plans.size >= QUOTA_CREDENTIAL_PLAN_MAX) plans.delete(plans.keys().next().value)
  }
  const profileOf = (provider) => profiles().find(profile => profile.name === provider)
  const hintsOf = (kind, profile) => [...credentialPolicy(kind, profile).hints]
  const grantRows = () => credentialGrants.list().filter(row => row.purpose === 'quota')
  const providerGrant = (provider) => {
    try { return grantRows().find(row => row.provider === provider) } catch (_) { return undefined }
  }

  const contextFor = async (provider) => {
    const profile = profileOf(provider)
    if (profile === undefined) return { error: 'unknown-provider' }
    const config = await refreshConfig()
    const resolved = resolveKind(config, profile)
    const adapter = resolved.adapter
    const kind = resolved.kind
    if (adapter === undefined || kind === undefined) return { error: 'not-adapted', profile, config }
    const target = grantTarget(adapter, profile, config)
    return { profile, config, adapter, kind, target }
  }

  const revokeRows = (rows) => {
    for (const row of rows) if (credentialGrants.revoke(row) !== true) throw new Error('revoke-failed')
  }

  // 共享引用替换/删除前先跨用途失效所有授权（含模型配置与额度）。撤销抛错必须拒绝变更。
  const revokeRef = (ref) => {
    if (typeof credentialGrants.revokeRef === 'function') {
      credentialGrants.revokeRef(ref)
      return
    }
    for (const row of credentialGrants.list()) {
      if (row.ref === ref && credentialGrants.revoke(row) !== true) throw new Error('revoke-failed')
    }
  }

  /** 当前环境里某引用是否有值；只读 describe/环境存在性，绝不 resolve 明文。undefined=无法判断。 */
  const refAvailability = async (ref) => {
    if (!QUOTA_CREDENTIAL_REF_RE.test(ref)) return false
    let known = false
    const service = credentials()
    if (service !== undefined && typeof service.describe === 'function') {
      known = true
      try { if ((await Promise.resolve(service.describe(ref)))?.configured === true) return true } catch (_) {}
    }
    if (typeof env[ref] === 'string' && env[ref].trim() !== '') return true
    if (known) return false
    return service !== undefined && typeof service.resolve === 'function' ? undefined : false
  }

  const candidateRef = async (provider, kind, profile, config) => {
    const selected = config?.credentialRefs?.[provider]
    const hints = hintsOf(kind, profile)
    const dedicated = deriveQuotaCredentialRef(provider)
    if (QUOTA_CREDENTIAL_REF_RE.test(String(selected ?? '')) && (selected === dedicated || hints.includes(selected))) {
      const available = await refAvailability(selected)
      return { ref: selected, independent: selected === dedicated, available }
    }
    let unknown
    for (const hint of hints) {
      const available = await refAvailability(hint)
      if (available === true) return { ref: hint, independent: false, available: true }
      if (available === undefined && unknown === undefined) unknown = hint
    }
    if (unknown !== undefined) return { ref: unknown, independent: false, available: undefined }
    return { ref: hints[0] ?? '', independent: false, available: false }
  }

  /** 只有当前目标/类型/选择都匹配且授权存储仍存在才返回授权；发现陈旧时先撤销，失败也绝不放行。 */
  const authorize = (provider, config) => {
    const row = providerGrant(provider)
    if (row === undefined) return undefined
    const stale = () => {
      try { if (credentialGrants.revoke(row) === true) invalidated.delete(row.id) } catch (_) {}
      return undefined
    }
    if (invalidated.has(row.id)) return stale()
    const profile = profileOf(provider)
    if (profile === undefined) return stale()
    const resolved = resolveKind(config, profile)
    if (resolved.adapter === undefined || resolved.kind === undefined) return stale()
    const target = grantTarget(resolved.adapter, profile, config)
    const selected = config?.credentialRefs?.[provider]
    const hints = hintsOf(resolved.kind, profile)
    const dedicated = deriveQuotaCredentialRef(provider)
    const hasSelection = typeof selected === 'string' && selected !== ''
    const selectedValid = hasSelection && QUOTA_CREDENTIAL_REF_RE.test(selected)
      && (selected === dedicated || hints.includes(selected))
    const allowedRef = selectedValid ? row.ref === selected : hints.includes(row.ref)
    if (target === undefined || row.kind !== resolved.kind || row.target !== target || !allowedRef) {
      invalidated.add(row.id)
      return stale()
    }
    const scope = quotaGrantScope({ provider, ref: row.ref, kind: resolved.kind, target })
    if (scope === undefined || !credentialGrants.has(scope)) {
      invalidated.add(row.id)
      return stale()
    }
    return row
  }

  /** 每次观察都主动撤销陈旧授权，防止目标/引用改变或换回旧地址后旧授权复活。 */
  const reconcile = (provider, config) => {
    const before = providerGrant(provider)
    if (before === undefined) return false
    authorize(provider, config)
    return providerGrant(provider) === undefined
  }

  const resolve = async (provider, kind, profile, config, ref) => {
    const target = grantTarget(resolveKind(config, profile).adapter, profile, config)
    const scope = quotaGrantScope({ provider, ref, kind, target })
    if (scope === undefined || !credentialGrants.has(scope)) throw new Error('grant-required')
    let raw
    const service = credentials()
    if (service !== undefined && typeof service.resolve === 'function') {
      try { raw = (await Promise.resolve(service.resolve(ref)))?.value } catch (_) { raw = undefined }
    }
    if ((typeof raw !== 'string' || raw === '') && typeof env[ref] === 'string' && env[ref].trim() !== '') raw = env[ref].trim()
    if (typeof raw !== 'string' || raw === '') throw new Error('credential-missing')
    return credentialPolicy(kind, profile).format(raw)
  }

  const inspect = async (provider) => {
    const current = await contextFor(provider)
    if (current.error !== undefined) return { ok: false, error: current.error }
    const { profile, config, kind, target } = current
    const row = authorize(provider, config)
    const candidate = await candidateRef(provider, kind, profile, config)
    if (row !== undefined && row.kind === kind && row.target === target) {
      return { ok: true, value: { state: 'granted', ref: row.ref, target, kind, independent: row.ref === deriveQuotaCredentialRef(provider), configured: true, generation: generationOf(row.ref) } }
    }
    if (target === undefined || target === '') {
      return { ok: true, value: { state: 'missing', ref: candidate.ref, target: target ?? '', kind, independent: candidate.independent, configured: false, generation: generationOf(candidate.ref) } }
    }
    return { ok: true, value: { state: candidate.available === false ? 'missing' : 'required', ref: candidate.ref, target, kind, independent: candidate.independent, configured: candidate.available === true, generation: generationOf(candidate.ref) } }
  }

  // 用稳定的渠道标识去重，不能把同名渠道合并。计划摘要覆盖全部使用者，不只覆盖显示的前 64 项。
  // 已选引用或可自动选中的候选都应纳入影响清单，即便尚未授权。
  const usesReference = (profile, config, ref) => {
    const selected = config?.credentialRefs?.[profile.name]
    if (selected) return selected === ref
    const { adapter, kind } = resolveKind(config, profile)
    return !!adapter && !!kind && hintsOf(kind, profile).includes(ref)
  }
  const quotaUsers = async ref => {
    const config = await refreshConfig()
    return profiles().filter(profile => usesReference(profile, config, ref)).map(profile => profile.name).sort()
  }

  const impactOf = async (ref, providerName) => {
    const config = await refreshConfig()
    const users = new Map()
    const push = (kind, provider, displayName) => {
      const label = displayName && displayName !== provider ? `${displayName} (${provider})` : provider
      users.set(`${kind}:${provider}`, { kind, label })
    }
    for (const profile of profiles()) {
      if (profile.apiKeyEnv === ref) push('model', profile.name, profile.displayName)
      if (profile.name === providerName || usesReference(profile, config, ref)) push('quota', profile.name, profile.displayName)
    }
    for (const row of credentialGrants.list()) {
      if (row.ref !== ref) continue
      const kind = row.purpose === 'models' ? 'discovery' : 'quota'
      if (!users.has(`${kind}:${row.provider}`)) push(kind, row.provider)
    }
    const all = [...users.entries()].sort(([a], [b]) => a.localeCompare(b))
    return { users: all.slice(0, MAX_IMPACT_USERS).map(([, item]) => item), truncated: all.length > MAX_IMPACT_USERS,
      otherUsers: all.filter(([id]) => id !== `quota:${providerName}`).length, digest: digestOf(JSON.stringify(all)) }
  }

  const rememberPlan = (entry) => {
    forgetPlans()
    const planId = randomBytes(18).toString('base64url')
    const expires = Date.now() + QUOTA_CREDENTIAL_PLAN_TTL_MS
    plans.set(planId, { ...entry, expires })
    return { planId, expires }
  }

  const takePlan = (payload, entry) => {
    if (payload?.confirm !== true || typeof payload?.planId !== 'string' || payload.planId === '') return { ok: false, error: 'confirm-required' }
    const plan = plans.get(payload.planId)
    if (plan === undefined || plan.expires <= Date.now()) { plans.delete(payload.planId); return { ok: false, error: 'plan-expired' } }
    if (plan.action !== entry.action || plan.provider !== entry.provider || plan.ref !== entry.ref
      || plan.kind !== entry.kind || plan.target !== entry.target || plan.name !== entry.name
      || plan.shared !== entry.shared || plan.digest !== entry.digest || plan.impact !== entry.impact
      || plan.selectedBefore !== entry.selectedBefore || plan.candidateBefore !== entry.candidateBefore
      || plan.generation !== entry.generation) return { ok: false, error: 'plan-changed' }
    plans.delete(payload.planId)
    return { ok: true, plan }
  }

  const writeSelection = async (provider, ref) => {
    if (typeof serializeConfigWrite !== 'function') return
    await serializeConfigWrite(async draft => {
      draft.credentialRefs ??= {}
      draft.credentialRefs[provider] = ref
      return { value: { ok: true } }
    })
  }

  const setCredential = async (payload) => {
    try {
      const provider = typeof payload?.provider === 'string' ? payload.provider : ''
      const current = await contextFor(provider)
      if (current.error !== undefined) return { ok: false, error: current.error }
      const { profile, config, kind, target } = current
      const service = credentials()
      if (service === undefined) return { ok: false, error: 'credentials-unavailable' }
      const name = typeof payload?.name === 'string' ? payload.name : ''
      const hints = hintsOf(kind, profile)
      const dedicated = deriveQuotaCredentialRef(provider)
      const shared = payload?.shared === true
      const ref = shared ? name : dedicated
      if (shared ? !hints.includes(name) : !(hints.includes(name) || name === dedicated)) return { ok: false, error: 'unknown-hint' }
      if (typeof service.set !== 'function') return { ok: false, error: 'credentials-unavailable' }
      const value = typeof payload?.value === 'string' ? payload.value.trim() : ''
      if (!credentialValueValid(value)) return { ok: false, error: 'invalid-value' }
      const preview = payload?.preview === true
      const commit = payload?.confirm === true || typeof payload?.planId === 'string'
      const candidateBefore = await candidateRef(provider, kind, profile, config)
      const selectedBefore = config?.credentialRefs?.[provider] ?? ''
      const impactBefore = await impactOf(ref, provider)
      const needsConfirm = shared || impactBefore.otherUsers > 0
      const planEntry = { action: 'set', provider, ref, kind, target: target ?? '', name, shared, digest: digestOf(value), impact: impactBefore.digest, selectedBefore, candidateBefore: candidateBefore.ref, generation: generationOf(ref) }
      if (needsConfirm && preview && !commit) {
        const { planId, expires } = rememberPlan(planEntry)
        return { ok: true, value: { requiresConfirm: true, planId, expires, provider, action: 'set', ref, target: target ?? '', kind, shared, name,
          users: impactBefore.users, truncated: impactBefore.truncated, externalConsumersUnknown: true } }
      }
      if (needsConfirm || commit) {
        const checked = takePlan(payload, planEntry)
        if (checked.ok !== true) return checked
      }
      return await refLock(ref, async (state) => {
        if (planEntry.generation !== state.generation || state.changing) return { ok: false, error: 'plan-changed' }
        const latest = await contextFor(provider)
        if (latest.error !== undefined || latest.kind !== kind || (latest.target ?? '') !== (target ?? '')) return { ok: false, error: 'plan-changed' }
        const candidateNow = await candidateRef(provider, latest.kind, latest.profile, latest.config)
        if (candidateNow.ref !== candidateBefore.ref || (latest.config?.credentialRefs?.[provider] ?? '') !== selectedBefore) return { ok: false, error: 'plan-changed' }
        const impactNow = await impactOf(ref, provider)
        if (impactNow.digest !== impactBefore.digest) return { ok: false, error: 'plan-changed' }
        if (!credentialValueValid(value)) return { ok: false, error: 'invalid-value' }
        return await state.change(async () => {
          // 任何写入都会替换该引用的值：先撤销所有引用它的授权（含专用引用与模型共用），
          // 使旧 scope 作废，必须重新授权才能用新值查询。
          try { revokeRef(ref) } catch (_) { return { ok: false, error: 'grant-store-unavailable' } }
          try { await service.set(ref, value) } catch (_) { return { ok: false, error: 'credential-write-failed' } }
          try { await writeSelection(provider, ref) } catch (_) { return { ok: false, error: 'config-write-failed' } }
          const after = await refreshConfig()
          reconcile(provider, after)
          throttle.resetGates(provider)
          return { ok: true, value: { ref, shared } }
        })
      })
    } catch (_) {
      return { ok: false, error: 'credential-write-failed' }
    }
  }

  const unsetCredential = async (payload) => {
    try {
      const provider = typeof payload?.provider === 'string' ? payload.provider : ''
      const current = await contextFor(provider)
      if (current.error !== undefined) return { ok: false, error: current.error }
      const { profile, config, kind, target } = current
      const service = credentials()
      if (service === undefined || typeof service.unset !== 'function') return { ok: false, error: 'credentials-unavailable' }
      const hints = hintsOf(kind, profile)
      const dedicated = deriveQuotaCredentialRef(provider)
      const name = typeof payload?.name === 'string' ? payload.name : ''
      if (name !== '' && !(hints.includes(name) || name === dedicated)) return { ok: false, error: 'unknown-hint' }
      const selected = config?.credentialRefs?.[provider]
      // 只清除调用方明确点名的合法引用；不能用配置里当前选中的别的引用偷换删除目标。
      if (!(hints.includes(name) || name === dedicated)) return { ok: false, error: 'unknown-hint' }
      const ref = name
      const shared = ref !== dedicated
      const impactBefore = await impactOf(ref, provider)
      const candidateBefore = await candidateRef(provider, kind, profile, config)
      const entry = { action: 'unset', provider, ref, kind, target: target ?? '', name, shared, digest: '', impact: impactBefore.digest, selectedBefore: selected ?? '', candidateBefore: candidateBefore.ref, generation: generationOf(ref) }
      if (payload?.preview === true && payload?.confirm !== true) {
        const { planId, expires } = rememberPlan(entry)
        return { ok: true, value: { requiresConfirm: true, planId, expires, provider, action: 'unset', ref, target: target ?? '', kind, shared, name, users: impactBefore.users, truncated: impactBefore.truncated, externalConsumersUnknown: shared || impactBefore.otherUsers > 0 } }
      }
      const checked = takePlan(payload, entry)
      if (checked.ok !== true) return checked
      return await refLock(ref, async (state) => {
        if (entry.generation !== state.generation || state.changing) return { ok: false, error: 'plan-changed' }
        const latest = await contextFor(provider)
        if (latest.error !== undefined || latest.kind !== kind || (latest.target ?? '') !== (target ?? '')) return { ok: false, error: 'plan-changed' }
        const selectedNow = latest.config?.credentialRefs?.[provider]
        const candidateNow = await candidateRef(provider, latest.kind, latest.profile, latest.config)
        if (candidateNow.ref !== candidateBefore.ref) return { ok: false, error: 'plan-changed' }
        const impactNow = await impactOf(ref, provider)
        if (impactNow.digest !== impactBefore.digest) return { ok: false, error: 'plan-changed' }
        return await state.change(async () => {
          try { revokeRef(ref) } catch (_) { return { ok: false, error: 'grant-store-unavailable' } }
          try { await service.unset(ref) } catch (_) { return { ok: false, error: 'credential-write-failed' } }
          if (selectedNow === ref && typeof serializeConfigWrite === 'function') {
            try {
              await serializeConfigWrite(async draft => {
                if (draft.credentialRefs?.[provider] === ref) delete draft.credentialRefs[provider]
                return { value: { ok: true } }
              })
            } catch (_) { return { ok: false, error: 'config-write-failed' } }
          }
          try { revokeRows(grantRows().filter(item => item.provider === provider && item.ref === ref)) } catch (_) { return { ok: false, error: 'grant-store-unavailable' } }
          throttle.forget(provider)
          return { ok: true, value: { ref, shared } }
        })
      })
    } catch (_) {
      return { ok: false, error: 'credential-write-failed' }
    }
  }

  const grant = async (payload) => {
    try {
      const provider = typeof payload?.provider === 'string' ? payload.provider : ''
      const check = async () => {
        const current = await contextFor(provider)
        if (current.error !== undefined) return { error: current.error }
        const { profile, config, kind, target } = current
        if (target === undefined || target === '') return { error: 'unsafe-provider-endpoint' }
        const candidate = await candidateRef(provider, kind, profile, config)
        if (candidate.ref === '' || candidate.available === false) return { error: 'credential-missing' }
        const scope = quotaGrantScope({ provider, ref: candidate.ref, kind, target })
        const presented = payload?.scope
        if (scope === undefined || presented === null || typeof presented !== 'object'
          || !sameScope(presented, scope)) return { error: 'grant-changed' }
        // Confirmation is bound to the credential generation the client previewed.
        // Legacy callers without a generation stay compatible only before any write.
        const expected = presented.generation
        const currentGeneration = generationOf(scope.ref)
        if (expected === undefined) {
          if (currentGeneration !== 0) return { error: 'grant-changed' }
        } else if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0
          || expected !== currentGeneration) {
          return { error: 'grant-changed' }
        }
        if (changingOf(scope.ref)) return { error: 'grant-changed' }
        return { scope, config }
      }
      const initial = await check()
      if (initial.error !== undefined) return { ok: false, error: initial.error }
      return await refLock(initial.scope.ref, async () => {
        const current = await check()
        if (current.error !== undefined) return { ok: false, error: current.error }
        authorize(provider, current.config)
        credentialGrants.grant(current.scope)
        if (!authorize(provider, current.config)) return { ok: false, error: 'grant-changed' }
        return { ok: true }
      })
    } catch (_) {
      return { ok: false, error: 'grant-store-unavailable' }
    }
  }

  const grantRevoke = async (payload) => {
    const provider = typeof payload?.provider === 'string' ? payload.provider : ''
    if (provider === '') return { ok: false, error: 'unknown-provider' }
    try {
      revokeRows(grantRows().filter(row => row.provider === provider))
      if (typeof throttle.resetGates === 'function') throttle.resetGates(provider)
      else throttle.forget(provider)
      return { ok: true }
    } catch (_) {
      return { ok: false, error: 'grant-store-unavailable' }
    }
  }

  return { quotaUsers, inspect, authorize, grant, grantRevoke, setCredential, unsetCredential, reconcile, resolve }
}
