import { createHash, randomUUID } from 'node:crypto'
import { createMetadataCache, createSourceFetcher, loadPiEvidenceFromDir, querySmartFill } from './model-smart-fill.js'
import { WRITE_SCOPE_CHANGED, isWriteScopeError, modelSettingsFor, redactSensitive, sameWriteScope } from './model-workbench-settings.js'
import { createPiCatalogCache, loadPiAiCatalog, locatePiAiDataDir, profileFingerprint, selfCheckModelsPatch, fetchModelsProbe, probeBaseURLCheck, deriveKeyRefFor, MAX_MODELS_PROFILE_ROWS, MODEL_ID_RE, MODELS_ROUTE_RE, MODELS_KEY_REF_RE, WORKBENCH_PLAN_TTL_MS } from './model-workbench.js'
import { MODEL_FIELDS, ROUTE_FIELDS, PROTOCOLS, additionalCompatFor, object, displayProfile, containsSensitive, sensitiveHeader, patchFields, schemaVocabulary, validateField, validateImageCountPair } from './model-config-schema.js'
import { credentialValueValid } from './credential-grants.js'

const clone = (value) => structuredClone(value)
const has = (value, key) => object(value) && Object.hasOwn(value, key)
const error = (code) => { throw new Error(code) }
const conflict = (failure) => failure?.code === 'SETTINGS_CONFLICT' || failure?.name === 'SettingsConflictError'
const builtin = (catalog, route) => catalog.channelIds.has(route)
const fingerprint = (access) => profileFingerprint({ baseline: access.fingerprint?.() ?? access.get('llm-pi-ai'), namespace: access.namespace, revision: access.revision })
const validRoute = (route) => typeof route === 'string' && route.length > 0 && route.length <= 128 && !/[\p{Cc}]/u.test(route) && !['__proto__', 'constructor', 'prototype'].includes(route)
const own = (value, key) => value !== null && typeof value === 'object' && Object.hasOwn(value, key) ? value[key] : undefined
const setOwn = (value, key, child) => { Object.defineProperty(value, key, { value: child, writable: true, enumerable: true, configurable: true }); return child }
const routeRaw = (access, route) => validRoute(route) ? own(access.get('llm-pi-ai')?.providers, route) : undefined
const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 512 && MODEL_ID_RE.test(id)

// Grants bind a credential reference to an exact request base without retaining
// URL paths or query values (either may contain provider secrets). The origin is
// safe to display; the fingerprint changes on any effective path/query change.
export function credentialTargetId(baseURL) {
  if (typeof baseURL !== 'string' || baseURL.length > 2048) return ''
  let parsed
  try { parsed = new URL(baseURL.trim()) } catch (_) { return '' }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) return ''
  const path = parsed.pathname.replace(/\/+$/, '') || '/'
  const digest = createHash('sha256').update(path + parsed.search).digest('hex')
  return `${parsed.origin}/#credential-target=${digest}`
}

const GRANT_FIELDS = ['purpose', 'provider', 'ref', 'target', 'kind']
const plainGrant = (scope) => Object.fromEntries(GRANT_FIELDS.map((field) => [field, scope[field]]))
const sameGrant = (left, right) => GRANT_FIELDS.every((field) => left?.[field] === right?.[field])

// Only a bounded diagnostic summary crosses the RPC/persistence boundary.
export function modelTestFailure(failure, fallback = 'stream-failed') {
  const code = typeof failure?.code === 'string' && /^[a-z0-9_-]{1,80}$/i.test(failure.code) ? failure.code : fallback
  const message = typeof failure?.message === 'string' ? failure.message
    .replace(/\b(?:Bearer\s+\S+|sk-[a-z0-9_-]+)\b/gi, '<REDACTED>')
    .replace(/((?:api[-_]?key|authorization|cookie|token|secret|password)\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, '$1<REDACTED>')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '<URL>')
    .replace(/[\r\n\p{Cc}]+/gu, ' ').slice(0, 600) : undefined
  return { code, ...(message ? { message } : {}), ...(Number.isInteger(failure?.status) && failure.status >= 100 && failure.status <= 599 ? { status: failure.status } : {}) }
}

/** No product write path uses normalized catalog/display values as a baseline. */
export function createModelConfigRoutes({ ctx, workbenchStore, credentialGrants, quotaUsers = async () => [], loadPiCatalog = loadPiAiCatalog, loadSubagentRoute, loadAgentDefaultModelSelection, loadMainModelFallbackConfig, smartFill, providerAvailability, notifyProviderAvailability = () => {}, clearProviderAuth = () => {}, uuid = randomUUID }) {
  // 目录（1 MB 上下、单次解析约 30 ms）按进程缓存一次：models3 各端点每次点开都要它的
  // 能力字段，直连 loadPiCatalog 会让一次操作重复付 7 次解析钱。
  const ensurePiCatalog = createPiCatalogCache(loadPiCatalog)
  const sessions = new Map()
  const plans = new Map()
  const queries = new Map()
  const metadataCache = createMetadataCache({ fetcher: createSourceFetcher() })
  let piEvidence = null
  const ensureEvidence = () => {
    if (piEvidence === null) piEvidence = (async () => {
      const dir = locatePiAiDataDir()
      return dir === null ? null : loadPiEvidenceFromDir(dir)
    })().catch(() => { piEvidence = null; return null })
    return piEvidence
  }
  let writes = Promise.resolve()
  const serialize = (work) => {
    const result = writes.then(work)
    writes = result.then(() => undefined, () => undefined)
    return result
  }
  const remember = (table, value) => {
    const id = uuid()
    table.set(id, { ...value, expires: Date.now() + WORKBENCH_PLAN_TTL_MS })
    for (const [key, entry] of table) if (entry.expires < Date.now()) table.delete(key)
    while (table.size > 128) table.delete(table.keys().next().value)
    return id
  }
  const get = (table, id) => {
    const value = table.get(id)
    if (!value) error('unknown-plan')
    if (Date.now() > value.expires) { table.delete(id); error('plan-expired') }
    return value
  }
  const references = async (route, ids) => {
    const rows = []
    const current = loadAgentDefaultModelSelection?.()
    const subagent = await loadSubagentRoute?.()
    if (current?.provider === route && (!ids || ids.includes(current.model))) rows.push({ kind: 'agent-default-model', provider: route, model: current.model })
    if (subagent?.mode === 'custom' && subagent.provider === route && (!ids || ids.includes(subagent.model))) rows.push({ kind: 'subagent-route', provider: route, model: subagent.model })
    for (const fallback of subagent?.fallbacks ?? []) if (fallback.provider === route && (!ids || ids.includes(fallback.model))) rows.push({ kind: 'subagent-fallback', provider: route, model: fallback.model })
    // 主模型限额回退的全局和单会话备用模型同样是删除/停用引用面。配置由
    // 宿主注入加载器读取，读取失败会中止操作而不是漏检引用。
    const mainFallback = typeof loadMainModelFallbackConfig === 'function' ? await loadMainModelFallbackConfig() : undefined
    if (mainFallback) {
      const matches = (selection) => selection?.provider === route && typeof selection.model === 'string' && (!ids || ids.includes(selection.model))
      if (matches(mainFallback.global)) rows.push({ kind: 'main-model-fallback-global', provider: route, model: mainFallback.global.model })
      const seen = new Set()
      for (const selection of mainFallback.sessions?.values?.() ?? []) {
        if (!matches(selection) || seen.has(selection.model)) continue
        seen.add(selection.model)
        rows.push({ kind: 'main-model-fallback-session', provider: route, model: selection.model })
      }
    }
    return rows
  }
  function planModelRemoval(raw, ids, refs, skipReferenced, allowReplacement) {
    const skippedModels = []
    const removableIds = ids.filter(id => {
      if (!skipReferenced) return true
      const matches = refs.filter(ref => ref.model === id)
      if (!matches.length) return true
      skippedModels.push({ id, references: matches })
      return false
    })
    const deleted = new Set(removableIds)
    const models = raw.models.filter(model => !deleted.has(model.id))
    if (!models.length && (allowReplacement !== true || !skipReferenced || refs.length)) error('last-model-undeletable')
    return { removableIds, skippedModels, models }
  }
  const storeLoad = async () => workbenchStore ? await workbenchStore.load() : {}
  const latest = (session, access = modelSettingsFor(ctx)) => {
    if (fingerprint(access) !== session.baseline) error('conflict')
    return access
  }
  // The written layer is not part of the content fingerprint. Every session and plan pins
  // the layer it was opened on, so an identical config moved underneath it refuses as
  // `changed` (the client re-reads the opened state) instead of the new layer's stable code.
  // Reading, testing and diagnostics stay on `latest`: a moved layer only blocks writes.
  const latestPinned = (session) => {
    const access = modelSettingsFor(ctx)
    if (!sameWriteScope(session.writeScope, access)) error(WRITE_SCOPE_CHANGED)
    return latest(session, access)
  }
  const latestWritable = (session) => {
    const access = latestPinned(session)
    access.assertWritable()
    return access
  }
  const protocolsFor = (access) => PROTOCOLS.filter((api) => api !== 'google-generative-ai' || access.protocols?.includes(api))
  const requireProtocol = (access, api) => { if (api === 'google-generative-ai' && !access.protocols?.includes(api)) error('protocol-unsupported') }
  const grantServiceReady = () => credentialGrants !== undefined && credentialGrants !== null &&
    ['has', 'grant', 'list', 'revoke'].every((method) => typeof credentialGrants[method] === 'function')
  // Per-reference credential write mutex shared with the quota panel. Previewed
  // plans capture the generation so a concurrent value replacement rejects them.
  const refGeneration = (ref) => typeof credentialGrants?.refGeneration === 'function' ? credentialGrants.refGeneration(ref) : 0
  const refChanging = (ref) => typeof credentialGrants?.refChanging === 'function' ? credentialGrants.refChanging(ref) : false
  const refLock = (ref, work) => typeof credentialGrants?.withRefLock === 'function'
    ? credentialGrants.withRefLock(ref, work)
    : Promise.resolve().then(() => work({ generation: 0, changing: false, change: fn => Promise.resolve().then(fn) }))
  const routeTargetInfo = (route, raw, catalog) => {
    const catalogModel = [...(catalog?.byModelId?.values?.() ?? [])].flat().find((entry) => entry?.channel === route && entry.api)
    const catalogChannel = catalog?.channels?.find?.((entry) => entry.id === route)
    const baseURL = raw?.baseURL ?? catalogChannel?.baseUrl ?? catalogModel?.baseUrl
    const api = raw?.api ?? catalogChannel?.api ?? catalogModel?.api
    const ref = typeof raw?.apiKeyEnv === 'string' ? raw.apiKeyEnv : ''
    return { baseURL, api, ref, target: credentialTargetId(baseURL) }
  }
  const routeCredentialScope = (route, raw, catalog) => {
    const info = routeTargetInfo(route, raw, catalog)
    return info.ref && typeof info.api === 'string' && info.api && info.target
      ? plainGrant({ purpose: 'models', provider: route, ref: info.ref, target: info.target, kind: info.api })
      : null
  }
  const hasCredentialGrant = (scope) => {
    if (!scope || !grantServiceReady()) return false
    try { return credentialGrants.has(plainGrant(scope)) === true } catch (_) { return false }
  }
  const requireGrantService = () => { if (!grantServiceReady()) error('credential-authorization-unavailable') }
  const grantCredential = (scope) => {
    if (!scope || !grantServiceReady()) return false
    try { return credentialGrants.grant(plainGrant(scope)) === true } catch (_) { return false }
  }
  const revokeGrants = (predicate) => {
    if (!grantServiceReady()) return
    for (const entry of credentialGrants.list()) {
      if (!predicate(entry)) continue
      if (!credentialGrants.revoke(entry)) throw new Error('revoke-failed')
    }
  }
  const revokeProviderGrants = (provider, includeQuota = false) => revokeGrants((scope) =>
    scope.provider === provider && (includeQuota || scope.purpose === 'models'))
  const revokeRefGrants = (ref) => revokeGrants((scope) => scope.ref === ref)
  const revokeGrantReference = (ref) => {
    if (!grantServiceReady()) return
    if (typeof credentialGrants.revokeRef === 'function') { credentialGrants.revokeRef(ref); return }
    revokeRefGrants(ref)
  }
  const sharedProviderUsers = (access, ref) => Object.entries(access.get('llm-pi-ai').providers ?? {})
    .filter(([, profile]) => profile?.apiKeyEnv === ref).map(([id]) => id)
  const knownGrantScopes = (ref) => {
    if (!grantServiceReady()) return null
    try {
      return credentialGrants.list().filter((entry) => entry?.ref === ref).map(plainGrant)
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
    } catch (_) { return null }
  }
  const compatKeys = (api, capabilities) => [...(own(schemaVocabulary().compatGates, api) ?? []), ...additionalCompatFor(api, capabilities)]
  const preserveUnknownCompat = (previous, next, payload, api, capabilities) => {
    const known = compatKeys(api, capabilities)
    const unknown = Object.fromEntries(Object.entries(previous.compat ?? {}).filter(([key]) => !known.includes(key)))
    if ((payload.unset ?? []).includes('compat') && Object.keys(unknown).length) error('compat-not-offered')
    if (has(payload.patch, 'compat')) next.compat = { ...unknown, ...next.compat }
  }
  const withCompatEdits = (payload, baseline, api, capabilities, inherited) => {
    if (!Object.hasOwn(payload, 'compatEdits')) return payload
    if (!object(payload.compatEdits) || has(payload.patch, 'compat') || (payload.unset ?? []).includes('compat')) error('schema-invalid')
    const allowed = additionalCompatFor(api, capabilities)
    const compat = { ...baseline }
    for (const [key, value] of Object.entries(payload.compatEdits)) {
      if (!allowed.includes(key)) error('compat-not-offered')
      if (value === null) {
        if (has(inherited, key)) compat[key] = clone(inherited[key])
        else delete compat[key]
      }
      else compat[key] = value
    }
    return { ...payload, patch: { ...payload.patch, compat } }
  }
  const uniqueCatalogApi = (catalog, route) => {
    const apis = new Set([...catalog.byModelId.values()].flat().filter((entry) => entry.channel === route && entry.api).map((entry) => entry.api))
    return apis.size === 1 ? [...apis][0] : undefined
  }
  const sessionDTO = (access, route, raw, compatApi) => ({
    route, profile: displayProfile(raw),
    inherited: displayProfile(access.inherited?.()?.providers?.[route] ?? {}),
    explicit: displayProfile(access.explicit?.()?.providers?.[route] ?? {}),
    effective: displayProfile(access.effective?.()?.providers?.[route] ?? {}),
    schema: { ...schemaVocabulary(), protocols: protocolsFor(access), routeEnums: { ...schemaVocabulary().routeEnums, api: protocolsFor(access) },
      modelCompatKeys: additionalCompatFor(compatApi, access.compat.model), routeCompatKeys: additionalCompatFor(compatApi, access.compat.route),
      modelCompatCacheModes: access.compat.model.cacheModes, routeCompatCacheModes: access.compat.route.cacheModes },
  })
  // A complete non-sensitive snapshot is a precondition, not a post-write promise.
  const snapshotValue = (raw) => {
    if (raw === undefined) return null
    const next = clone(raw)
    if (object(next.headers)) next.headers = Object.fromEntries(Object.entries(next.headers).filter(([name]) => !sensitiveHeader(name)))
    if (containsSensitive(next)) error('sensitive-snapshot')
    return next
  }
  const persistBefore = async (route, before, after, baseline) => {
    if (!workbenchStore) error('snapshot-unavailable')
    if (after === undefined && containsSensitive(before)) error('sensitive-snapshot')
    const safeBefore = snapshotValue(before)
    const safeAfter = snapshotValue(after)
    const token = uuid()
    const previous = clone((await storeLoad()).providers?.[route])
    const previousRemoved = clone((await storeLoad()).removed?.[route])
    await workbenchStore.mutate((state) => {
      state.providers ??= {}; state.removed ??= {}
      const snapshot = { kind: after === undefined ? 'removed' : 'transaction', token, before: safeBefore, after: safeAfter, expectedAfter: profileFingerprint(after ?? null), protectedHeaders: !!Object.keys(before?.headers ?? {}).some(sensitiveHeader), baseline, at: Date.now(), status: 'pending' }
      if (after === undefined) { state.removed[route] = snapshot; delete state.providers[route] }
      else { state.providers[route] = snapshot; delete state.removed[route] }
    })
    return { token, previous, previousRemoved }
  }
  const rollbackSnapshot = async (route, backup) => {
    await workbenchStore.mutate((state) => {
      if (state.providers?.[route]?.token !== backup.token && state.removed?.[route]?.token !== backup.token) return
      state.providers ??= {}; state.removed ??= {}
      if (backup.previous === undefined) delete state.providers[route]; else state.providers[route] = backup.previous
      if (backup.previousRemoved === undefined) delete state.removed[route]; else state.removed[route] = backup.previousRemoved
    })
  }
  const apply = (...args) => serialize(() => applyLocked(...args))
  // Empty custom catalogs are invalid; empty builtin lists re-enable catalog defaults.
  // Bind the replacement to the exact preview and write only the final nonempty array.
  const replaceModels = async (sessionId, planId, raw, models) => {
    const plan = get(plans, planId)
    if (plan.kind !== 'replaceModels' || plan.sessionId !== sessionId) error('unknown-plan')
    if (!models.length || !selfCheckModelsPatch(models).ok) error('schema-invalid')
    const result = await apply(plan, { ...raw, models }, {
      deletedIds: plan.deletedIds,
      ops: [{ op: 'set', path: ['providers', plan.route, 'models'], value: models }],
    })
    plans.delete(planId); sessions.delete(sessionId)
    return result
  }
  const applyLocked = async (session, next, { ops, deletedIds, renamedModelId, remove = false, createPlanId } = {}) => {
    let access = latestWritable(session)
    if (access.revisionTracked !== true) error('model-config-revision-unavailable')
    const before = routeRaw(access, session.route)
    if (next?.api !== before?.api) requireProtocol(access, next?.api)
    if (remove && access.inheritedRoute(session.route)) error('model-config-inherited-route')
    if (remove || deletedIds?.length) if ((await references(session.route, remove ? undefined : deletedIds)).length) error('removal-blocked')
    if ((await storeLoad()).recovery?.[session.route]) error('recovery-pending')
    if (renamedModelId && providerAvailability) {
      await providerAvailability.loading
      if (!providerAvailability.modelEnabled(session.route, renamedModelId)) error('disabled-model-rename')
    }
    const credential = createPlanId && session.key ? ctx.get('credentials') : null
    if (createPlanId && session.key) {
      if (!credentialValueValid(session.key)) error('bad-key')
      if (!credential?.set) error('credential-rejected')
      const info = await credential.describe?.(session.credentialRef)
      if (info?.configured) error('credential-taken')
      if (info?.writable === false) error('credential-rejected')
    }
    const applyBody = async () => {
      const backup = await persistBefore(session.route, before, next, session.baseline)
      // 授权撤销必须先于目标变更。存储不可写时保留原配置，避免改回原地址后恢复旧授权。
      if (!before || !next || before.baseURL !== next.baseURL || before.api !== next.api || before.apiKeyEnv !== next.apiKeyEnv) {
        try { revokeProviderGrants(session.route, true) } catch {
          try { await rollbackSnapshot(session.route, backup) } catch {}
          error('credential-authorization-revoke-failed')
        }
      }
      if (credential) {
        try {
          access = latestWritable(session)
          access.assertOwner?.()
          try { await credential.set(session.credentialRef, session.key) } catch (_) { error('credential-rejected') }
        } catch (failure) {
          try { await rollbackSnapshot(session.route, backup) } catch (_) {}
          throw failure
        }
        plans.delete(createPlanId)
      }
      try {
        if (credential) access = latestWritable(session)
        await access.mutate('llm-pi-ai', ops ?? [{ op: next === undefined ? 'unset' : 'set', path: ['providers', session.route], ...(next === undefined ? {} : { value: next }) }], access.revision)
      } catch (failure) {
        try { await rollbackSnapshot(session.route, backup) } catch (_) {}
        // 与换密钥一致：引用可能已经被其他使用方采用，不能自动删除。
        if (credential) return { route: session.route, saved: false, configurationFailed: true, ref: session.credentialRef, undoable: false }
        if (conflict(failure)) error('conflict')
        if (isWriteScopeError(failure)) throw failure
        // Host errors may embed configuration; return only a stable non-sensitive code.
        error('configuration-rejected')
      }
      let recoveryRecorded = true
      try { await workbenchStore.mutate((state) => { const row = (next === undefined ? state.removed : state.providers)?.[session.route]; if (row?.token === backup.token) row.status = 'applied' }) } catch (_) { recoveryRecorded = false }
      if (credential && session.key && next) {
        const afterScope = routeCredentialScope(session.route, next, await ensurePiCatalog())
        if (afterScope) grantCredential(afterScope)
      }
      if (!next || before?.apiKeyEnv !== next.apiKeyEnv || before?.baseURL !== next.baseURL) clearProviderAuth(session.route)
      return { route: session.route, saved: true, undoable: true, recoveryRecorded, credentialValueRestored: false,
        ...(['remove', 'replaceModels'].includes(session.kind) && !remove ? { restoreToken: backup.token } : {}) }
    }
    if (!credential) return await applyBody()
    return await refLock(session.credentialRef, async (lockState) => {
      if (typeof session.generation === 'number' && (session.generation !== lockState.generation || lockState.changing)) error('conflict')
      // Revocation, credential write, configuration landing and post-write grant
      // share one reference critical section: another write cannot slip between.
      return await lockState.change(applyBody)
    })
  }
  // A forgettable record is exactly the sidecar's route-scoped removal snapshot:
  // no channel snapshot, no transaction (undo) snapshot, no credential data.
  const forgettable = (state, target) => {
    const row = own(state.removed, target)
    if (!object(row) || row.kind !== 'removed' || typeof row.token !== 'string' || row.token.length === 0) return undefined
    if (!object(row.before)) return undefined
    return row
  }
  const route = (handle) => ({ feature: 'modelCatalog', handle: async (payload = {}) => {
    try {
      if (Object.hasOwn(payload, 'route') && !validRoute(payload.route)) error('bad-route')
      return { ok: true, value: await handle(payload) }
    } catch (failure) {
      const code = conflict(failure) ? 'conflict' : /^[a-z][a-z0-9-]+$/.test(failure?.message ?? '') ? failure.message : 'operation-failed'
      return { ok: false, error: code }
    }
  } })
  const endpoints = {
    'models3-model-enabled': route(async ({ sessionId, modelId, enabled, expected }) => serialize(async () => {
      if (!providerAvailability || !validId(modelId) || typeof enabled !== 'boolean' || typeof expected !== 'boolean') error('bad-payload')
      const session = get(sessions, sessionId)
      const access = latestWritable(session)
      if (!routeRaw(access, session.route)?.models?.some((model) => model.id === modelId)) error('bad-model-id')
      if (!enabled && (await references(session.route, [modelId])).length) error('model-availability-preview-required')
      const result = await providerAvailability.setModel(session.route, modelId, enabled, expected)
      notifyProviderAvailability()
      return result
    })),
    // 批量开关基于 junyao (@Novarave) 的 PR #9，4142e480f4。
    'models3-models-enabled-batch': route(async ({ sessionId, modelIds, enabled }) => serialize(async () => {
      if (!providerAvailability || typeof enabled !== 'boolean' || !Array.isArray(modelIds) || modelIds.length === 0 || modelIds.length > 500) error('bad-payload')
      const uniqueIds = [...new Set(modelIds)]
      if (uniqueIds.some((id) => !validId(id))) error('bad-model-id')
      const session = get(sessions, sessionId)
      const access = latestWritable(session)
      const existingIds = new Set((routeRaw(access, session.route)?.models ?? []).map((model) => model.id))
      if (uniqueIds.some((id) => !existingIds.has(id))) error('bad-model-id')
      let skipped = []
      let applicableIds = uniqueIds
      if (enabled === false) {
        const refs = await references(session.route, uniqueIds)
        const skippedSet = new Set(refs.filter((ref) => ref?.provider === session.route).map((ref) => ref.model))
        skipped = uniqueIds.filter((id) => skippedSet.has(id))
        applicableIds = uniqueIds.filter((id) => !skippedSet.has(id))
      }
      const result = await providerAvailability.setModels(session.route, applicableIds, enabled)
      if (result.modelIds.length > 0) notifyProviderAvailability()
      // 也返回无须写入和被保护模型的真实状态，避免多端操作后详情保留旧值。
      const disabled = uniqueIds.filter(id => !providerAvailability.modelEnabled(session.route, id))
      return { route: session.route, enabled, updated: result.modelIds, skipped, disabled }
    })),
    'models3-enabled-preview': route(async ({ sessionId, enabled, modelId }) => {
      if (!providerAvailability || typeof enabled !== 'boolean') error('bad-payload')
      await providerAvailability.loading
      const session = get(sessions, sessionId)
      const access = latestPinned(session)
      const model = modelId !== undefined
      if (model && (!validId(modelId) || !routeRaw(access, session.route)?.models?.some((item) => item.id === modelId))) error('bad-model-id')
      const previous = model ? providerAvailability.modelEnabled(session.route, modelId) : providerAvailability.enabled(session.route)
      const uses = await references(session.route, model ? [modelId] : undefined)
      const target = model ? { modelId } : {}
      const planId = remember(plans, { kind: 'availability', session, enabled, previous, references: uses, ...target })
      return { planId, route: session.route, previous, enabled, references: uses, configurationRetained: true, credentialRetained: true, ...target }
    }),
    'models3-enabled-commit': route(async ({ planId }) => {
      const plan = get(plans, planId)
      if (plan.kind !== 'availability') error('unknown-plan')
      return serialize(async () => {
        latestWritable(plan.session)
        if (!plan.enabled) {
          const current = await references(plan.session.route, plan.modelId === undefined ? undefined : [plan.modelId])
          if (current.some((use) => !plan.references.some((shown) => shown.kind === use.kind && shown.provider === use.provider && shown.model === use.model))) error('availability-references-changed')
        }
        const result = plan.modelId === undefined
          ? await providerAvailability.set(plan.session.route, plan.enabled, plan.previous)
          : await providerAvailability.setModel(plan.session.route, plan.modelId, plan.enabled, plan.previous)
        plans.delete(planId)
        if (!plan.enabled && plan.modelId === undefined) clearProviderAuth(plan.session.route)
        notifyProviderAvailability()
        return result
      })
    }),
    'models3-fill': route(async (payload) => {
      if (!validId(payload.modelId)) error('bad-model-id')
      if (payload.referenceModelId !== undefined && !validId(payload.referenceModelId)) error('bad-model-id')
      if (payload.enabled === false) return { groups: [], sources: [], readonly: [], mode: 'off' }
      const access = modelSettingsFor(ctx)
      const raw = routeRaw(access, payload.route)
      const catalog = await ensurePiCatalog()
      const records = [...catalog.byModelId.values()].flat().filter((entry) => entry.channel === payload.route)
      const catalogApis = [...new Set(records.map((entry) => entry.api).filter(Boolean))]
      const exactApi = (catalog.byModelId.get(payload.modelId) ?? []).find((entry) => entry.channel === payload.route)?.api
      const api = raw?.api ?? payload.api ?? exactApi ?? (catalogApis.length === 1 ? catalogApis[0] : undefined)
      const referenceModelId = payload.referenceModelId ?? payload.modelId
      const target = { channel: '', api: '', modelId: referenceModelId, modelOnly: true, current: raw?.models?.find((x) => x.id === payload.modelId) ?? {} }
      const result = smartFill ? await smartFill(target) : await querySmartFill({ mode: 'on', target, piIndex: await ensureEvidence(), cache: metadataCache, forceRefresh: true })
      const groups = []; const readonly = []
      for (const group of result.groups ?? []) {
        const options = group.options ?? group.candidates ?? []
        for (const option of options.filter((x) => x.readOnly === true || x.adoptable === false)) readonly.push({ field: group.field, value: option.value, source: option.sourceRef ?? option.source, kind: option.kind, evidence: option.evidence })
        for (const row of group.inexpressible ?? []) readonly.push({ field: group.field, ...row })
        // 跨协议参考候选可能带有其它协议自动补的 off:null，只在候选副本上剔除。
        const adopted = options.map(x => {
          if (api !== 'google-generative-ai' || group.field !== 'reasoningEfforts' || x.value?.off !== null) return x
          const value = { ...x.value }
          delete value.off
          return { ...x, value }
        }).filter((x) => {
          if (x.adoptable !== true || x.readOnly === true) return false
          if (api === 'google-generative-ai' && group.field === 'reasoningEfforts') {
            try { validateField('reasoningEfforts', x.value, { api }) } catch (_) {
              readonly.push({ field: group.field, value: x.value, source: x.sourceRef ?? x.source, kind: 'protocol-inexpressible', reason: 'gemini-reasoning-invalid' })
              return false
            }
          }
          return true
        })
        const keys = [...new Set(adopted.map((x) => x.key ?? null))]
        for (const key of keys) {
          const candidates = adopted.filter((x) => (x.key ?? null) === key).map((x) => ({ id: x.candidateId ?? x.id, value: x.value, source: redactSensitive(x.sourceRef ?? x.source), reference: x.evidence !== 'exact-channel-protocol', evidence: x.evidence }))
          if (candidates.length) groups.push({ key: key === null ? group.field : 'compat.' + key, field: group.field, path: key === null ? [group.field] : ['compat', key], candidates })
        }
      }
      const sourceCandidates = []
      for (const group of groups) for (const candidate of group.candidates) {
        const identity = profileFingerprint(candidate.source)
        if (!sourceCandidates.some((x) => x.id === identity)) sourceCandidates.push({ id: identity, name: [candidate.source?.source, candidate.source?.channel, candidate.source?.api, candidate.source?.modelId].filter(Boolean).join(' / '), source: candidate.source })
      }
      const selectedSource = undefined
      const sourceIdentity = profileFingerprint({ route: payload.route, api, modelId: payload.modelId, baseURL: raw?.baseURL ?? null })
      const bindingNeedsReview = false
      if (selectedSource && !sourceCandidates.some((x) => x.id === selectedSource)) error('unknown-source')
      const queryId = remember(queries, { kind: 'source', route: payload.route, api, modelId: payload.modelId, referenceModelId, identity: sourceIdentity, sourceCandidates })
      if (selectedSource) for (const group of groups) group.candidates = group.candidates.filter((x) => profileFingerprint(x.source) === selectedSource)
      for (const group of groups) group.candidates = group.candidates.filter((x) => !containsSensitive(x.value))
      // 身份留证（只回传有界字符串）：别名归一是否发生、命中哪个候选、哪些来源认出它。
      // 只影响提示文案；采纳仍走候选 ID，原始模型 ID 与写入面都不变。
      const rawIdentity = result.identity
      const identity = rawIdentity === null || typeof rawIdentity !== 'object'
        ? undefined
        : {
            requestedModelId: String(rawIdentity.requestedModelId ?? referenceModelId).slice(0, 512),
            modelId: String(rawIdentity.modelId ?? referenceModelId).slice(0, 512),
            via: rawIdentity.via === 'alias' ? 'alias' : 'exact',
            kind: typeof rawIdentity.kind === 'string' ? rawIdentity.kind.slice(0, 64) : '',
            recognizedBy: Array.isArray(rawIdentity.recognizedBy)
              ? rawIdentity.recognizedBy.filter((item) => typeof item === 'string' && ['pi-ai', 'modelparams', 'openrouter'].includes(item)).slice(0, 4)
              : [],
          }
      return { reasoningSupported: result.groups?.find((group) => group.field === 'reasoningEfforts')?.supported === true, groups: groups.filter((x) => x.candidates.length), readonly: redactSensitive(readonly), candidates: sourceCandidates, queryId, selectedSource: selectedSource ?? '', bindingNeedsReview, sources: (result.sources ?? []).map((x) => ({ ...x, id: x.sourceId ?? x.id })), mode: 'on', ...(identity !== undefined ? { identity } : {}) }
    }),
    'models3-bind-source': route(async ({ queryId, sourceId }) => serialize(async () => {
      const query = get(queries, queryId)
      if (!workbenchStore) error('snapshot-unavailable')
      if (sourceId !== '' && !query.sourceCandidates.some((x) => x.id === sourceId)) error('unknown-source')
      const access = modelSettingsFor(ctx)
      access.assertWritable()
      const raw = routeRaw(access, query.route)
      if (profileFingerprint({ route: query.route, api: raw?.api ?? query.api, modelId: query.modelId, baseURL: raw?.baseURL ?? null }) !== query.identity) error('conflict')
      await workbenchStore.mutate((state) => {
        state.bindings ??= {}
        const byRoute = own(state.bindings, query.route) ?? setOwn(state.bindings, query.route, {})
        const byApi = own(byRoute, query.api) ?? setOwn(byRoute, query.api, {})
        if (!sourceId) delete byApi[query.modelId]
        else setOwn(byApi, query.modelId, { identity: query.identity, sourceId, referenceModelId: query.referenceModelId })
      })
      return { bound: !!sourceId, sourceId }
    })),
    'models3-snapshot': route(async () => {
      const access = modelSettingsFor(ctx)
      const providers = access.get('llm-pi-ai')?.providers ?? {}
      const catalog = await ensurePiCatalog()
      const state = await storeLoad()
      if (providerAvailability) await providerAvailability.loading
      const llm = ctx.get('llm')
      let loaded = []; try { loaded = await llm?.listProviders?.() ?? [] } catch (_) {}
      const configuredIds = new Set()
      for (const id of Object.keys(providers)) {
        if (validRoute(id)) configuredIds.add(id)
      }
      for (const id of catalog.channelIds) {
        if (has(providers, id) || access.inheritedRoute?.(id)) configuredIds.add(id)
      }
      const routes = [...configuredIds].map((id) => ({
        route: id,
        displayName: providers[id]?.displayName ?? id,
        source: builtin(catalog, id) ? 'builtin' : 'custom',
        configured: has(providers, id) || access.inheritedRoute?.(id) === true,
        // 仅索引可编辑的显式条目，目录默认模型不冒充已写入的配置。
        modelIndex: Array.isArray(providers[id]?.models) ? providers[id].models
          .filter((item) => typeof item?.id === 'string')
          .map(({ id, name, api }) => ({ id, name: typeof name === 'string' ? name : '', api: typeof api === 'string' ? api : '' })) : [],
        modelCount: Array.isArray(providers[id]?.models) && providers[id].models.length ? providers[id].models.length : [...catalog.byModelId.values()].flat().filter((x) => x.channel === id).length,
        enabled: providerAvailability ? providerAvailability.enabled(id) : state.disabledProviders?.[id] !== true,
        runtimeLoaded: loaded.some((x) => x.id === id || x.provider === id),
        undoable: !!state.providers?.[id] && state.providers[id].kind === 'transaction',
      }))
      const templates = [...catalog.channelIds].filter((id) => !configuredIds.has(id)).map((id) => {
        const records = [...catalog.byModelId.entries()]
          .flatMap(([modelId, recs]) => recs.filter((x) => x.channel === id).map((x) => ({
            id: modelId,
            name: x.name ?? modelId,
            api: x.api ?? 'openai-completions',
            contextWindow: x.contextWindow,
            maxTokens: x.maxTokens,
          })))
        const defaultEntry = catalog.channels?.find((c) => c.id === id) || [...catalog.byModelId.values()].flat().find((x) => x.channel === id)
        return {
          id,
          name: defaultEntry?.name ?? id,
          api: defaultEntry?.api ?? 'openai-completions',
          baseURL: defaultEntry?.baseUrl ?? '',
          // 混合协议目录（v2.0.9）：pi-ai 1.1.0 起 azure 等渠道单目录含多种 api。路由级 `api`
          // 会覆盖该路由全部模型（官方语义），客户端据此提示「钉协议前先确认全部模型同协议」。
          apis: [...new Set(records.map((x) => x.api).filter(Boolean))],
          models: records,
        }
      })
      return {
        routes,
        writeScope: access.writeScope,
        protocols: protocolsFor(access),
        templates,
        removedRoutes: Object.entries(state.removed ?? {}).filter(([, v]) => v.kind === 'removed' && v.before).map(([id, v]) => ({ route: id, displayName: v.before.displayName ?? id, at: v.at, taken: has(providers, id) })),
      }
    }),
    'models3-open': route(async ({ route: id }) => {
      const access = modelSettingsFor(ctx)
      const catalog = await ensurePiCatalog()
      const raw = routeRaw(access, id)
      if (!raw && !builtin(catalog, id)) error('route-gone')
      const defaultEntry = catalog.channels?.find((c) => c.id === id) || [...catalog.byModelId.values()].flat().find((x) => x.channel === id)
      const effectiveRaw = raw ?? {
        displayName: defaultEntry?.name ?? id,
        api: defaultEntry?.api ?? uniqueCatalogApi(catalog, id) ?? 'openai-completions',
        baseURL: defaultEntry?.baseUrl ?? '',
        models: [],
      }
      const sessionId = remember(sessions, { route: id, baseline: fingerprint(access), writeScope: access.writeScope, ownerEntry: access.namespace })
      const dto = sessionDTO(access, id, effectiveRaw, raw?.api ?? uniqueCatalogApi(catalog, id))
      dto.builtin = builtin(catalog, id)
      dto.resolvedApi = effectiveRaw.api ?? defaultEntry?.api ?? [...catalog.byModelId.values()].flat().find((entry) => entry.channel === id && entry.api)?.api ?? ''
      dto.credentialState = 'unknown'
      const credentialService = ctx.get('credentials')
      try {
        if (effectiveRaw.apiKeyEnv && typeof credentialService?.resolve === 'function') {
          const hit = await credentialService.resolve(effectiveRaw.apiKeyEnv)
          dto.credentialState = hit?.value ? 'configured' : 'missing'
        } else if (typeof credentialService?.readRecord === 'function') {
          const record = await credentialService.readRecord(`llm-pi-ai/${id}`)
          if (record?.kind === 'api-key' && record.key) dto.credentialState = 'configured'
          else if (record?.kind === 'grant') dto.credentialState = 'authorized'
        }
      } catch (_) { /* Missing status must not prevent configuration editing. */ }
      if (effectiveRaw.apiKeyEnv) {
        const scope = routeCredentialScope(id, effectiveRaw, catalog)
        if (scope) dto.credentialAuthorization = { granted: hasCredentialGrant(scope), target: scope.target, kind: scope.kind, ref: scope.ref, purpose: 'models' }
      }
      if (builtin(catalog, id)) dto.catalogModels = [...catalog.byModelId.entries()].flatMap(([modelId, records]) => records.filter((x) => x.channel === id).map((x) => ({ id: modelId, api: x.api, ...displayProfile({ models: [{ id: modelId, ...x }] }).models[0] })))
      // 混合协议目录（v2.0.9）：≥2 种 api 才下发，客户端据它在路由编辑器里提示路由级 api 的覆盖语义。
      if (Array.isArray(dto.catalogModels)) {
        const apis = [...new Set(dto.catalogModels.map((entry) => entry.api).filter(Boolean))]
        if (apis.length > 1) dto.catalogApis = apis
      }
      dto.resolved = {
        displayName: effectiveRaw.displayName ?? dto.effective.displayName ?? defaultEntry?.name ?? id,
        api: dto.resolvedApi,
        baseURL: effectiveRaw.baseURL ?? dto.effective.baseURL ?? defaultEntry?.baseUrl ?? '',
        models: (effectiveRaw.models ?? []).map((model) => ({
          ...(dto.catalogModels ?? []).find((entry) => entry.id === model.id && (!model.api || entry.api === model.api)),
          ...(dto.effective.models ?? []).find((entry) => entry.id === model.id),
          ...displayProfile({ models: [model] }).models[0],
        })),
      }
      if (providerAvailability) await providerAvailability.loading
      const modelAvailability = (effectiveRaw.models ?? []).map((model) => ({ id: model.id, enabled: providerAvailability ? providerAvailability.modelEnabled(id, model.id) : true }))
      return { ...dto, modelAvailability, sessionId, readOnly: access.readOnly, writeScope: access.writeScope, inheritedRoute: access.inheritedRoute(id), fingerprint: fingerprint(access) }
    }),
    'models3-save-model': route(async (payload) => {
      const session = get(sessions, payload.sessionId)
      const access = latestWritable(session)
      const catalog = await ensurePiCatalog()
      const raw = routeRaw(access, session.route) ?? {}
      const api = raw.api ?? uniqueCatalogApi(catalog, session.route) ?? catalog.channels?.find(c => c.id === session.route)?.api
      if (payload.replacePlanId !== undefined && payload.add !== true) error('bad-payload')
      const models = payload.replacePlanId !== undefined ? [] : clone(raw.models ?? [])
      const originalModelId = payload.add === true ? payload.modelId : payload.originalModelId ?? payload.modelId
      if (!validId(originalModelId) || !validId(payload.modelId)) error('bad-model-id')
      const position = models.findIndex((x) => x.id === originalModelId)
      const renamed = payload.add !== true && originalModelId !== payload.modelId
      if (renamed && models.some((model) => model.id === payload.modelId)) error('duplicate-model')
      if (payload.add === true ? position !== -1 : position === -1) error(payload.add === true ? 'duplicate-model' : 'unknown-model')
      const previous = position === -1 ? { id: payload.modelId } : models[position]
      const inheritedModel = access.inherited?.()?.providers?.[session.route]?.models?.find((row) => row.id === originalModelId)
      const compat = api ? access.compat.model : undefined
      payload = withCompatEdits(payload, previous.compat, api, compat, inheritedModel?.compat)
      const next = patchFields(previous, payload.patch ?? {}, payload.unset ?? [], MODEL_FIELDS, api, {}, compat)
      next.id = payload.modelId
      // Models are a replaced array in Profile composition, so deleting a field
      // from that array does not magically re-expose an inherited model row.
      for (const field of payload.unset ?? []) if (has(inheritedModel, field)) next[field] = clone(inheritedModel[field])
      preserveUnknownCompat(previous, next, payload, api, compat)
      if (position === -1) models.push(next); else models[position] = next
      if (payload.replacePlanId !== undefined) return replaceModels(payload.sessionId, payload.replacePlanId, raw, models)
      if (!selfCheckModelsPatch(models).ok) error('schema-invalid')
      const result = await apply(session, { ...(routeRaw(access, session.route) ?? {}), models }, { ops: [{ op: 'set', path: ['providers', session.route, 'models'], value: models }], ...(renamed ? { deletedIds: [originalModelId], renamedModelId: originalModelId } : {}) })
      sessions.delete(payload.sessionId)
      return result
    }),
    'models3-add-models': route(async ({ sessionId, modelIds, replacePlanId }) => {
      const session = get(sessions, sessionId)
      const access = latestWritable(session)
      const catalog = await ensurePiCatalog()
      const defaultEntry = catalog.channels?.find((c) => c.id === session.route) || [...catalog.byModelId.values()].flat().find((x) => x.channel === session.route)
      const raw = routeRaw(access, session.route) ?? {
        displayName: defaultEntry?.name ?? session.route,
        api: defaultEntry?.api ?? 'openai-completions',
        baseURL: defaultEntry?.baseUrl ?? '',
        models: [],
      }
      if (!Array.isArray(modelIds) || !modelIds.length) error('bad-model-id')
      if ((replacePlanId === undefined ? raw.models?.length ?? 0 : 0) + modelIds.length > MAX_MODELS_PROFILE_ROWS) error('too-many-models')
      if (modelIds.some((id) => !validId(id)) || new Set(modelIds).size !== modelIds.length) error('bad-model-id')
      if (replacePlanId !== undefined) return replaceModels(sessionId, replacePlanId, raw, modelIds.map(id => ({ id })))
      const models = clone(raw.models ?? [])
      if (modelIds.some((id) => models.some((x) => x.id === id))) error('duplicate-model')
      for (const id of modelIds) models.push({ id })
      if (!selfCheckModelsPatch(models).ok) error('schema-invalid')
      const result = await apply(session, { ...(routeRaw(access, session.route) ?? {}), models }, { ops: [{ op: 'set', path: ['providers', session.route, 'models'], value: models }] })
      sessions.delete(sessionId)
      return result
    }),
    'models3-save-route': route(async (payload) => {
      const session = get(sessions, payload.sessionId)
      const access = latestWritable(session)
      const catalog = await ensurePiCatalog()
      // 目录只提供协议校验上下文，不把未写入的展示默认值混入撤销指纹。
      const raw = routeRaw(access, session.route) ?? {}
      const currentApi = raw.api ?? uniqueCatalogApi(catalog, session.route) ?? catalog.channels?.find(c => c.id === session.route)?.api
      const inherited = access.inherited?.()?.providers?.[session.route] ?? {}
      if (has(payload.patch, 'api')) requireProtocol(access, payload.patch.api)
      const targetApi = payload.patch?.api ?? ((payload.unset ?? []).includes('api') ? inherited.api : currentApi)
      const compat = (has(payload.patch, 'api') ? targetApi : (payload.unset ?? []).includes('api') ? inherited.api : routeRaw(access, session.route)?.api ?? uniqueCatalogApi(catalog, session.route)) === targetApi ? access.compat.route : undefined
      payload = withCompatEdits(payload, raw.compat, targetApi, compat, inherited.compat)
      const next = patchFields(raw, payload.patch ?? {}, payload.unset ?? [], ROUTE_FIELDS.filter((x) => x !== 'apiKeyEnv'), targetApi, inherited, compat)
      if (raw.api !== next.api) requireProtocol(access, next.api)
      if (next.api === 'google-generative-ai' && raw.api !== next.api) {
        if (!next.apiKeyEnv) error('gemini-key-required')
        let resolved
        try { resolved = await ctx.get('credentials')?.resolve?.(next.apiKeyEnv) } catch (_) {}
        if (typeof resolved?.value !== 'string' || !resolved.value.trim()) error('gemini-key-required')
        for (const row of next.models ?? []) if (row.reasoningEfforts !== undefined) validateField('reasoningEfforts', row.reasoningEfforts, { api: next.api })
      }
      const previousScope = routeCredentialScope(session.route, raw, catalog)
      const nextScope = routeCredentialScope(session.route, next, catalog)
      if (previousScope && (previousScope.target !== nextScope?.target || previousScope.kind !== nextScope?.kind) && payload.confirmTargetChange !== true) {
        error('target-change-confirmation-required')
      }
      if (has(payload.patch, 'headers')) next.headers = { ...Object.fromEntries(Object.entries(raw.headers ?? {}).filter(([key]) => sensitiveHeader(key))), ...next.headers }
      if ((payload.unset ?? []).includes('headers') && Object.keys(raw.headers ?? {}).some(sensitiveHeader)) error('sensitive-header')
      // Preserve unknown nested keys; the client never owns their write baseline.
      preserveUnknownCompat(raw, next, payload, next.api, compat)
      for (const key of ['thinkingBudgets', 'retryPolicy']) if (has(payload.patch, key)) {
        const known = key === 'thinkingBudgets' ? ['minimal', 'low', 'medium', 'high'] : ['mode', 'maxRetries', 'retryableCodes', 'backoff']
        next[key] = { ...Object.fromEntries(Object.entries(raw[key] ?? {}).filter(([name]) => !known.includes(name))), ...next[key] }
      }
      const ops = []
      for (const key of payload.unset ?? []) ops.push({ op: 'unset', path: ['providers', session.route, key] })
      for (const key of Object.keys(payload.patch ?? {})) {
        if (key === 'compat' && payload.compatEdits !== undefined) {
          for (const [field, value] of Object.entries(payload.compatEdits)) {
            const path = ['providers', session.route, 'compat', field]
            ops.push(value === null ? { op: 'unset', path } : { op: 'set', path, value })
          }
        } else ops.push({ op: 'set', path: ['providers', session.route, key], value: next[key] })
      }
      const result = await apply(session, next, { ops })
      sessions.delete(payload.sessionId)
      return result
    }),
    'models3-remove-preview': route(async (payload) => {
      const session = get(sessions, payload.sessionId)
      const access = latestPinned(session)
      const raw = routeRaw(access, session.route) ?? {
        api: 'openai-completions',
        baseURL: '',
        models: [],
      }
      if (containsSensitive(raw)) error('sensitive-snapshot')
      const skipReferenced = payload.skipReferenced === true
      if (payload.skipReferenced !== undefined && typeof payload.skipReferenced !== 'boolean') error('bad-payload')
      if (skipReferenced && (!Array.isArray(payload.modelIds) || payload.modelIds.length === 0 || payload.modelIds.length > 500 || payload.modelIds.some((id) => !validId(id)))) error('bad-payload')
      const ids = skipReferenced ? [...new Set(payload.modelIds)] : payload.modelIds
      if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.some((id) => !raw.models?.some((m) => m.id === id)))) error('unknown-model')
      const refs = await references(session.route, ids)
      const { removableIds, skippedModels, models } = ids === undefined
        ? { skippedModels: [] }
        : planModelRemoval(raw, ids, refs, skipReferenced, payload.allowReplacement)
      if (models?.length === 0) {
        const planId = remember(plans, { ...session, kind: 'replaceModels', sessionId: payload.sessionId, deletedIds: removableIds })
        return { planId, route: session.route, replacement: true, removableModelIds: removableIds, skippedModels, remainingCount: 0, credentialRetained: true }
      }
      const next = models ? { ...raw, models } : undefined
      const blocked = skipReferenced ? removableIds.length === 0 : refs.length > 0 || ids === undefined && access.inheritedRoute(session.route)
      const planId = remember(plans, { ...session, kind: 'remove', next, deletedIds: removableIds, remove: ids === undefined })
      return {
        planId,
        route: session.route,
        removeRoute: ids === undefined,
        references: refs,
        blocked,
        modelsRemoved: removableIds ?? raw.models?.map((x) => x.id) ?? [],
        requestedModelIds: ids ?? raw.models?.map((x) => x.id) ?? [],
        removableModelIds: removableIds ?? raw.models?.map((x) => x.id) ?? [],
        skippedModels,
        remainingCount: next?.models?.length ?? 0,
        credentialRetained: true,
        before: displayProfile(raw),
      }
    }),
    'models3-remove-commit': route(async ({ planId }) => {
      const plan = get(plans, planId)
      if (plan.kind !== 'remove') error('unknown-plan')
      if (!plan.remove && plan.deletedIds.length === 0) error('removal-blocked')
      const result = await apply(plan, plan.next, { deletedIds: plan.deletedIds, remove: plan.remove })
      plans.delete(planId)
      return { ...result, ...(plan.remove ? {} : { modelsRemoved: plan.deletedIds }) }
    }),
    'models3-restore-preview': route(async ({ route: id, restoreToken }) => {
      const access = modelSettingsFor(ctx)
      const state = await storeLoad()
      const snapshot = state.removed?.[id] ?? state.providers?.[id]
      if (!snapshot || !['removed', 'transaction'].includes(snapshot.kind)) error('nothing-to-restore')
      if (restoreToken !== undefined && restoreToken !== snapshot.token) error('restore-conflict')
      const raw = routeRaw(access, id)
      if (profileFingerprint(raw ?? null) !== snapshot.expectedAfter) error('restore-conflict')
      const next = clone(snapshot.before ?? undefined)
      if (snapshot.protectedHeaders && next) next.headers = { ...(next.headers ?? {}), ...Object.fromEntries(Object.entries(raw?.headers ?? {}).filter(([name]) => sensitiveHeader(name))) }
      const planId = remember(plans, { kind: 'restore', route: id, baseline: fingerprint(access), writeScope: access.writeScope, next, restoreToken: snapshot.token, remove: snapshot.before === null })
      return { planId, route: id, before: displayProfile(raw ?? {}), restore: displayProfile(snapshot.before ?? {}), removesRoute: snapshot.before === null, credentialValueRestored: false }
    }),
    'models3-restore-commit': route(async ({ planId }) => {
      const plan = get(plans, planId)
      if (plan.kind !== 'restore') error('unknown-plan')
      // 令牌复核与恢复写入必须同处写串行段：否则并发的遗忘可在复核通过后
      // 删除记录，恢复却仍按旧快照重建渠道。
      const result = await serialize(async () => {
        const state = await storeLoad()
        if ((state.removed?.[plan.route] ?? state.providers?.[plan.route])?.token !== plan.restoreToken) error('restore-conflict')
        const access = latestWritable(plan)
        const current = routeRaw(access, plan.route)
        const removedIds = (current?.models ?? []).filter((row) => !(plan.next?.models ?? []).some((x) => x.id === row.id)).map((row) => row.id)
        return applyLocked(plan, plan.next, { remove: plan.remove, deletedIds: removedIds })
      })
      plans.delete(planId)
      return result
    }),
    // Recently removed channel records can be forgotten one at a time. This only
    // deletes the exact removal snapshot; it never touches channels, credentials or
    // any other route's record. The plan pins the record token, and the commit
    // rechecks it inside the serialized sidecar write, so a concurrent re-removal
    // (which replaces the record with a new token) cannot be deleted by mistake.
    'models3-forget-preview': route(async (payload) => {
      const id = payload.route
      if (!validRoute(id)) error('bad-route')
      const state = await storeLoad()
      const record = forgettable(state, id)
      if (!record) error('nothing-to-forget')
      const before = record.before
      const planId = remember(plans, { kind: 'forget', route: id, recordToken: record.token })
      return {
        planId,
        route: id,
        displayName: typeof before.displayName === 'string' && before.displayName.trim() ? before.displayName.slice(0, 128) : id,
        removedAt: Number.isFinite(record.at) ? record.at : null,
        modelCount: Array.isArray(before.models) ? before.models.length : 0,
        irreversible: true,
        channelRetained: true,
        credentialRetained: true,
        otherRemovedRecordsRetained: true,
      }
    }),
    'models3-forget-commit': route(async ({ planId }) => serialize(async () => {
      // Read the handle inside the write gate: a replayed or cross-kind plan can
      // never borrow another operation's critical section.
      const plan = get(plans, planId)
      if (plan.kind !== 'forget' || !validRoute(plan.route) || typeof plan.recordToken !== 'string') error('unknown-plan')
      if (!workbenchStore) error('snapshot-unavailable')
      await workbenchStore.mutate((state) => {
        const record = forgettable(state, plan.route)
        if (!record || record.token !== plan.recordToken) error('forget-conflict')
        delete state.removed[plan.route]
      })
      plans.delete(planId)
      return { route: plan.route, forgotten: true, channelRetained: true, credentialRetained: true, otherRemovedRecordsRetained: true }
    })),
    'models3-create-preview': route(async ({ route: id, profile, key }) => {
      if (!MODELS_ROUTE_RE.test(id ?? '') || (id?.length ?? 0) > 64) error('bad-route')
      const access = modelSettingsFor(ctx)
      if (routeRaw(access, id)) error('route-taken')
      requireProtocol(access, profile?.api)
      if (profile?.api === 'google-generative-ai' && !(typeof key === 'string' && key.trim())) error('gemini-key-required')
      if (typeof key === 'string' && key.trim() && !credentialValueValid(key.trim())) error('bad-key')
      if (!object(profile) || Object.keys(profile).some((key) => ![...ROUTE_FIELDS.filter((x) => x !== 'apiKeyEnv'), 'models'].includes(key))) error('unknown-field')
      for (const [field, value] of Object.entries(profile)) if (field !== 'models') validateField(field, value, { api: profile.api, compat: access.compat.route })
      validateImageCountPair(profile)
      if (Array.isArray(profile.models) && profile.models.length > MAX_MODELS_PROFILE_ROWS) error('too-many-models')
      if (!PROTOCOLS.includes(profile.api) || !profile.baseURL || !selfCheckModelsPatch(profile.models).ok) error('schema-invalid')
      for (const row of profile.models) { if (Object.keys(row).some((x) => !['id', ...MODEL_FIELDS].includes(x))) error('unknown-field'); for (const [field, value] of Object.entries(row)) if (field !== 'id') validateField(field, value, { api: profile.api, compat: access.compat.model }) }
      const credentialRef = typeof key === 'string' && key.trim() ? `${deriveKeyRefFor(id)}_${uuid().replaceAll('-', '').slice(0, 12)}` : null
      const planId = remember(plans, { kind: 'create', route: id, baseline: fingerprint(access), writeScope: access.writeScope, next: clone(profile), key: typeof key === 'string' && key.trim() ? key.trim() : null, credentialRef, generation: credentialRef ? refGeneration(credentialRef) : undefined })
      return { planId, route: id, profile: displayProfile(profile), credentialStored: false }
    }),
    'models3-create-commit': route(async ({ planId }) => serialize(async () => {
      const plan = get(plans, planId)
      if (plan.kind !== 'create') error('unknown-plan')
      const access = latestWritable(plan)
      requireProtocol(access, plan.next.api)
      validateField('compat', plan.next.compat, { api: plan.next.api, compat: access.compat.route })
      for (const row of plan.next.models) validateField('compat', row.compat, { api: plan.next.api, compat: access.compat.model })
      const next = plan.key ? { ...plan.next, apiKeyEnv: plan.credentialRef } : plan.next
      const result = await applyLocked(plan, next, { createPlanId: planId })
      plans.delete(planId)
      return { ...result, credentialStored: !!plan.key }
    })),
    'models3-discover': route(async ({ sessionId, baseURL, api, key }) => {
      let routeName = ''
      let targetURL = baseURL
      let targetApi = api ?? 'openai-completions'
      let targetKey = typeof key === 'string' && key.trim() ? key.trim() : undefined
      let authorizationCheck
      if (sessionId) {
        const session = get(sessions, sessionId)
        const access = latest(session)
        const catalog = await ensurePiCatalog()
        const raw = routeRaw(access, session.route) ?? (builtin(catalog, session.route) ? {} : undefined)
        if (!raw) error('route-gone')
        routeName = session.route
        const targetInfo = routeTargetInfo(session.route, raw, catalog)
        targetURL = targetInfo.baseURL
        targetApi = targetInfo.api
        requireProtocol(access, targetApi)
        if (raw.apiKeyEnv) {
          const checked = probeBaseURLCheck(targetURL)
          if (!checked.ok) error(checked.code)
          if (!PROTOCOLS.includes(targetApi)) error('probe-protocol-unsupported')
          const scope = routeCredentialScope(session.route, raw, catalog)
          if (!scope || !hasCredentialGrant(scope)) error('credential-authorization-required')
          authorizationCheck = () => hasCredentialGrant(scope)
          const credentials = ctx.get('credentials')
          try { targetKey = (await credentials?.resolve(raw.apiKeyEnv))?.value } catch (_) { error('credential-missing') }
          if (typeof targetKey !== 'string' || !targetKey) error('credential-missing')
        }
      } else if (!targetURL) {
        error('unknown-plan')
      } else if (targetApi === 'google-generative-ai') {
        requireProtocol(modelSettingsFor(ctx), targetApi)
      }
      if (!PROTOCOLS.includes(targetApi)) error('probe-protocol-unsupported')
      let rows
      try { rows = await fetchModelsProbe(targetURL, targetKey, targetApi, authorizationCheck) } catch (failure) {
        const status = /^probe-status:(\d{3})$/.exec(failure?.message ?? '')?.[1]
        if (status === '401') error(targetKey ? 'discovery-auth-failed' : 'credential-missing')
        if (status === '403') error('discovery-forbidden')
        if (status === '429') error('discovery-rate-limited')
        if (status) error('discovery-http-' + status)
        throw failure
      }
      return { route: routeName, usedCredential: !!targetKey, candidates: rows.map((x) => ({ id: x.id, name: x.name })), saved: false }
    }),
    'models3-authorization-preview': route(async ({ sessionId }) => {
      const session = get(sessions, sessionId)
      const access = latest(session)
      const catalog = await ensurePiCatalog()
      const raw = routeRaw(access, session.route) ?? (builtin(catalog, session.route) ? {} : undefined)
      if (!raw) error('route-gone')
      if (!raw.apiKeyEnv) error('credential-missing')
      const info = routeTargetInfo(session.route, raw, catalog)
      requireProtocol(access, info.api)
      if (!PROTOCOLS.includes(info.api)) error('probe-protocol-unsupported')
      const checked = probeBaseURLCheck(info.baseURL)
      if (!checked.ok) error(checked.code)
      const scope = routeCredentialScope(session.route, raw, catalog)
      if (!scope) error('credential-authorization-unavailable')
      requireGrantService()
      const planId = remember(plans, { ...session, kind: 'authorization', scope, generation: refGeneration(scope.ref) })
      return {
        planId,
        scope,
        provider: session.route,
        displayName: typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName.slice(0, 128) : session.route,
        ref: scope.ref,
        target: scope.target,
        kind: scope.kind,
        purpose: 'models',
        alreadyGranted: hasCredentialGrant(scope),
      }
    }),
    'models3-authorization-commit': route(async ({ planId }) => serialize(async () => {
      const plan = get(plans, planId)
      if (plan.kind !== 'authorization' || !plan.scope) error('unknown-plan')
      const access = latestPinned(plan)
      const catalog = await ensurePiCatalog()
      const raw = routeRaw(access, plan.route) ?? (builtin(catalog, plan.route) ? {} : undefined)
      if (!raw) error('route-gone')
      const current = routeCredentialScope(plan.route, raw, catalog)
      if (!current || !sameGrant(current, plan.scope)) error('authorization-target-changed')
      requireGrantService()
      return await refLock(plan.scope.ref, async (state) => {
        if (plan.generation !== state.generation || state.changing || refChanging(plan.scope.ref)) error('authorization-target-changed')
        if (!grantCredential(plan.scope)) error('credential-authorization-failed')
        plans.delete(planId)
        return { authorized: true, scope: current }
      })
    })),
    'models3-credential-preview': route(async ({ sessionId, shared = false }) => {
      const session = get(sessions, sessionId)
      const access = latestPinned(session)
      const raw = routeRaw(access, session.route) ?? (builtin(await ensurePiCatalog(), session.route) ? {} : undefined)
      if (!raw) error('route-gone')
      const users = sharedProviderUsers(access, raw.apiKeyEnv)
      if (shared && !MODELS_KEY_REF_RE.test(raw.apiKeyEnv ?? '')) error('shared-ref-unavailable')
      // Default is a fresh owner-only reference: never overwrite or compensate a
      // pre-existing credential. Shared replacement is a separate explicit intent.
      const ref = shared && MODELS_KEY_REF_RE.test(raw.apiKeyEnv ?? '') ? raw.apiKeyEnv : `${deriveKeyRefFor(session.route)}_${uuid().replaceAll('-', '').slice(0, 12)}`
      const service = ctx.get('credentials')
      if (!service?.set || !service?.describe) error('credential-rejected')
      const info = await service.describe(ref)
      if (info?.writable === false) error('credential-rejected')
      const cards = shared ? await quotaUsers(ref) : []
      const grantUsers = raw.apiKeyEnv ? knownGrantScopes(raw.apiKeyEnv) : []
      const grantUsersUnavailable = grantUsers === null
      const catalog = await ensurePiCatalog()
      const scope = routeCredentialScope(session.route, { ...(raw ?? {}), apiKeyEnv: ref }, catalog)
      const planId = remember(plans, { ...session, kind: 'credential', credentialRef: ref, shared: shared === true, configured: info?.configured === true,
        postWriteScope: scope, generation: refGeneration(ref),
        ...(shared === true ? { quotaUsers: cards, sharedUsers: users, sharedGrantUsers: grantUsersUnavailable ? null : grantUsers } : {}) })
      // Shared previews also describe known grant holders in other purposes.
      return { planId, ref, shared: shared === true, users, externalConsumersUnknown: true, configured: info?.configured === true,
        ...(scope ? { target: scope.target, kind: scope.kind } : {}), quotaUsers: cards, grantUsers: grantUsers ?? [], grantUsersUnavailable }
    }),
    'models3-credential-commit': route(async ({ planId, key }) => serialize(async () => {
      const plan = get(plans, planId)
      if (plan.kind !== 'credential' || !plan.credentialRef) error('unknown-plan')
      const normalizedKey = typeof key === 'string' ? key.trim() : ''
      if (typeof key !== 'string' || !credentialValueValid(normalizedKey)) error('bad-key')
      return await refLock(plan.credentialRef, async (state) => {
        // Reject a confirmation captured before a concurrent replacement of this
        // reference; the value generation advances at both ends of every write.
        if (plan.generation !== state.generation || state.changing || refChanging(plan.credentialRef)) error('conflict')
        let access = latestWritable(plan)
        if (access.revisionTracked !== true) error('model-config-revision-unavailable')
        if (own((await storeLoad()).recovery, plan.route)) error('recovery-pending')
        const service = ctx.get('credentials')
        const info = await service?.describe?.(plan.credentialRef)
        if (!plan.shared && info?.configured) error('credential-taken')
        if (info?.writable === false) error('credential-rejected')
        if (plan.shared) {
          if (JSON.stringify(await quotaUsers(plan.credentialRef)) !== JSON.stringify(plan.quotaUsers)) error('shared-users-changed')
          const currentUsers = sharedProviderUsers(access, plan.credentialRef)
          if (JSON.stringify([...currentUsers].sort()) !== JSON.stringify([...(plan.sharedUsers ?? [])].sort())) error('shared-users-changed')
          if (grantServiceReady()) {
            const currentGrants = knownGrantScopes(plan.credentialRef)
            if (currentGrants === null || plan.sharedGrantUsers === null || JSON.stringify(currentGrants) !== JSON.stringify(plan.sharedGrantUsers ?? [])) error('shared-users-changed')
          }
        }
        const raw = routeRaw(access, plan.route)
        const next = { ...raw, apiKeyEnv: plan.credentialRef }
        return await state.change(async () => {
          const backup = await persistBefore(plan.route, raw, next, plan.baseline)
          try { access = latestWritable(plan); access.assertOwner?.() } catch (failure) { try { await rollbackSnapshot(plan.route, backup) } catch (_) {}; throw failure }
          // Replacing a shared secret changes the key used by every consumer. Invalidate
          // all known grants for that reference across plugin purposes before touching
          // the credential or configuration; a failed revocation aborts the replacement
          // and rolls back the pending snapshot.
          if (grantServiceReady()) {
            try {
              if (plan.shared) revokeGrantReference(plan.credentialRef)
              else revokeProviderGrants(plan.route)
            } catch (_) {
              try { await rollbackSnapshot(plan.route, backup) } catch (_) {}
              error('credential-authorization-revoke-failed')
            }
          }
          try { await service.set(plan.credentialRef, normalizedKey) } catch (_) { try { await rollbackSnapshot(plan.route, backup) } catch (_) {}; error('credential-rejected') }
          plans.delete(planId)
          try { await access.mutate('llm-pi-ai', [{ op: 'set', path: ['providers', plan.route, 'apiKeyEnv'], value: plan.credentialRef }], access.revision) } catch (_) {
            try { await rollbackSnapshot(plan.route, backup) } catch (_) {}
            // Never delete a credential during compensation. A concurrent consumer
            // may have adopted even a newly allocated reference after its creation.
            return { saved: false, credentialStored: true, ref: plan.credentialRef, shared: plan.shared, configurationFailed: true, undoable: false }
          }
          let recoveryRecorded = true
          try { await workbenchStore.mutate((state) => { if (state.providers?.[plan.route]?.token === backup.token) state.providers[plan.route].status = 'applied' }) } catch (_) { recoveryRecorded = false }
          clearProviderAuth(plan.route)
          if (plan.shared) {
            for (const [id, profile] of Object.entries(access.get('llm-pi-ai').providers ?? {})) {
              if (id !== plan.route && profile?.apiKeyEnv === plan.credentialRef) clearProviderAuth(id)
            }
          }
          // The operator explicitly supplied this key for this provider and target.
          // Any prior provider grant is invalidated; replacing a shared reference also
          // invalidates every other provider's grant for the changed key value.
          let credentialAuthorized = false
          try {
            const writtenScope = routeCredentialScope(plan.route, next, await ensurePiCatalog())
            // Only grant the exact scope the user previewed for this write. Never read
            // back a potentially replaced target and authorize it implicitly.
            if (writtenScope && plan.postWriteScope && sameGrant(writtenScope, plan.postWriteScope)) {
              credentialAuthorized = grantCredential(plan.postWriteScope)
            }
          } catch (_) { /* The key is stored; a missing grant will simply require explicit authorization later. */ }
          return { saved: true, credentialStored: true, ref: plan.credentialRef, shared: plan.shared, undoable: true, recoveryRecorded, credentialAuthorized }
        })
      })
    })),
    'models3-test-preview': route(async ({ sessionId, modelId }) => {
      const session = get(sessions, sessionId)
      const access = latest(session)
      const raw = routeRaw(access, session.route)
      requireProtocol(access, raw?.api)
      if (raw?.api === 'google-generative-ai' && !raw.apiKeyEnv) error('gemini-key-required')
      if (!raw?.models?.some((row) => row.id === modelId)) error('unknown-model')
      const planId = remember(plans, { ...session, kind: 'test', testModelId: modelId })
      return { planId, route: session.route, modelId, text: 'ping', system: 'Reply with OK.', maxTokens: 30000, timeoutMs: 120000, mayCharge: true, scope: 'basic-text-call' }
    }),
    'models3-test-commit': route(async ({ planId }) => {
      const plan = get(plans, planId)
      if (plan.kind !== 'test' || !plan.testModelId) error('unknown-plan')
      const access = latest(plan)
      requireProtocol(access, routeRaw(access, plan.route)?.api)
      plans.delete(planId)
      const llm = ctx.get('llm')
      if (!llm?.stream) error('llm-service-missing')
      const signal = AbortSignal.timeout(120000)
      const began = Date.now()
      let completed = false
      let finishReason
      let failureDetail
      let stage = 'start'
      const deadline = new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stream-timeout')), { once: true }))
      let iterator
      try {
        const stream = await Promise.race([Promise.resolve(llm.stream({ provider: plan.route, model: plan.testModelId, system: 'Reply with OK.', messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }], maxTokens: 30000, signal })), deadline])
        iterator = stream[Symbol.asyncIterator]()
        stage = 'stream'
        let visibleText = false
        while (true) {
          const step = await Promise.race([iterator.next(), deadline])
          if (step.done) break
          const chunk = step.value
          if (signal.aborted || completed) error('stream-failed')
          if (chunk?.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text.length > 0 || chunk?.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string' && chunk.block.text.length > 0) visibleText = true
          if (chunk?.type === 'finish') {
            finishReason = ['stop', 'error', 'aborted', 'max-tokens', 'tool-calls'].includes(chunk.reason?.kind) ? chunk.reason.kind : 'unknown'
            if (finishReason !== 'stop' || !visibleText) {
              failureDetail = modelTestFailure(chunk.reason?.failure, finishReason === 'stop' ? 'empty-output' : finishReason)
              error('stream-failed')
            }
            completed = true
          }
        }
        if (!completed) failureDetail = modelTestFailure(null, 'missing-finish')
      } catch (failure) {
        completed = false
        failureDetail ??= modelTestFailure(failure, signal.aborted ? 'stream-timeout' : 'stream-failed')
        try { Promise.resolve(iterator?.return?.()).catch(() => {}) } catch (_) {}
      }
      const result = { ok: completed, at: Date.now(), durationMs: Date.now() - began, modelId: plan.testModelId, scope: 'basic-text-call', ...(finishReason ? { finishReason } : {}), ...(!completed ? { failure: { stage, ...failureDetail } } : {}) }
      if (!completed) {
        try { ctx.logger?.warn?.('dsh-service: model test failed %s', JSON.stringify({ route: plan.route, ...result })) } catch (_) { /* Diagnostics cannot veto the test result. */ }
      }
      return result
    }),
  }
  // 只记录端点、结果与耗时；不记录配置、凭据或探测请求内容。
  for (const key of ['model-enabled', 'models-enabled-batch', 'enabled-commit', 'bind-source', 'save-model', 'add-models', 'save-route',
    'remove-commit', 'restore-commit', 'forget-commit', 'create-commit', 'discover', 'credential-commit', 'authorization-commit', 'test-commit']) {
    endpoints[`models3-${key}`].audit = true
  }
  return endpoints
}
