// 子代理模型路由（subagent）的 RPC 端点：从 apply 的端点表按功能域拆出。
// 依赖显式注入（工厂解构名单即本模块完整依赖面）；handler 体与拆分前一致，
// 例外：可重赋值的 let（subagentRouteConfig/subagentSeamInstalled）以 { current } 箱体注入保活绑定。
// 注意：客户端半有单产物约束，宿主半无此约束——兄弟 ESM 模块是本仓库既有惯例
// （quota-adapters.js / backup-integrity.js / plugin-health.js）。

// 手选权限和固定默认模型相互独立。旧宿主或某一项读取失败时不推断其值。
function readHostModelPolicy(ctx, onDefault) {
  const selection = ctx.get('subagentModelSelection')
  if (!selection) return undefined
  const policy = {}
  try {
    if (typeof selection.defaultRoute === 'function') {
      const route = selection.defaultRoute()
      if (route === undefined) policy.defaultModel = null
      else if (typeof route?.provider === 'string' && route.provider && typeof route.model === 'string' && route.model) {
        policy.defaultModel = `${route.provider}/${route.model}`
        onDefault?.(route)
      }
    }
  } catch { /* 不影响插件路由 */ }
  try {
    if (typeof selection.allowedRoutes === 'function') {
      const routes = selection.allowedRoutes()
      if (routes === undefined || Array.isArray(routes)) policy.canChoose = routes !== undefined
    }
  } catch { /* 旧授权列表可能未通过校验 */ }
  return Object.keys(policy).length ? policy : undefined
}

// 旧配置保留 cordis 原值。仅宿主确认别名时补入映射，显式声明始终优先。
export async function subagentPresets(registry, selected) {
  const rows = await registry.list()
  if (!Array.isArray(rows)) return []
  if (selected !== 'cordis' || rows.some(row => row?.id === 'cordis') || typeof registry.resolve !== 'function') return rows
  try {
    const resolved = await registry.resolve('cordis')
    const target = rows.find(row => row?.id === 'standard')
    if (resolved?.id === 'standard' && target) return [...rows, { ...target, id: 'cordis', aliasOf: 'standard' }]
  } catch { /* 旧宿主不支持该别名，按缺失处理。 */ }
  return rows
}

export function createSubagentRoutes({
  ctx,
  sessionRoutes,
  validRouteField,
  dispatchRing,
  serializeSubagentRouteWrite,
  subagentRouteRef,
  subagentRouteLoadPromise,
  subagentSeamRef,
  MAX_SUBAGENT_ROUTE_FIELD,
  SUBAGENT_ROUTE_FALLBACK_MAX,
  SUBAGENT_ROUTE_MODES,
  listSubagentDispatches,
  listSubagentModels,
  listRecentRouteFailures,
  rpcTechnicalFailure,
  providerAvailability,
}) {
  const sessionRoute = (save) => ({
    feature: 'subagentRoute',
    ...(save ? { audit: true } : {}),
    async handle(payload) {
      try {
        const id = payload?.sessionId
        if (!validRouteField(id)) return { ok: false, error: 'invalid-session' }
        const getAgent = () => ctx.get('agents')?.get?.(id)
        const agent = getAgent()
        const header = agent?.session?.header
        if (!header || header.origin === 'subagent' || header.delegationDepth > 0 || agent.session.id !== id) return { ok: false, error: 'invalid-session' }
        const catalog = async () => {
          await providerAvailability?.loading
          const llm = ctx.get('llm')
          if (!llm || typeof llm.listProviders !== 'function') return []
          return (await listSubagentModels(llm, ctx.get('agentDefaultModel'))).models
        }
        const view = (current) => {
          let effective = null
          const hostPolicy = readHostModelPolicy(ctx, ({ provider, model }) => {
            effective = { provider, model, source: 'official' }
          })
          if (!effective) {
            try {
              const local = current.mode === 'global' ? undefined : current
              const chosen = subagentSeamRef.preview?.(agent, local)
              const route = chosen ?? agent.model?.current?.()
              if (route?.provider && route.model) {
                effective = { provider: route.provider, model: route.model, source: chosen ? current.mode : 'parent' }
              }
            } catch { /* 预览不可用不影响读取和保存 */ }
          }
          return { ...current, effective, ...(hostPolicy ? { hostPolicy } : {}) }
        }
        await Promise.all([subagentRouteLoadPromise, providerAvailability?.loading])
        if (!save) {
          const models = payload.catalog === true ? await catalog() : undefined
          const current = await sessionRoutes.get(id, true) ?? { mode: 'global' }
          return { ok: true, value: { ...view(current), ...(models ? { models } : {}) } }
        }
        const { mode, provider, model, reasoningEffort } = payload
        if (!['global', 'follow', 'custom'].includes(mode)) return { ok: false, error: 'unknown-mode' }
        const route = { mode }
        if (mode === 'custom') {
          if (!validRouteField(provider) || !validRouteField(model)) return { ok: false, error: 'invalid-model-route' }
          const item = (await catalog()).find(row => row.provider === provider && row.id === model)
          if (!item) return { ok: false, error: 'invalid-model-route' }
          route.provider = provider
          route.model = model
          if (reasoningEffort !== undefined && reasoningEffort !== '') {
            if (!validRouteField(reasoningEffort) || !item.reasoning?.efforts?.some(level => level.id === reasoningEffort)) {
              return { ok: false, error: 'invalid-reasoning-effort' }
            }
            route.reasoningEffort = reasoningEffort
          }
        }
        const result = await sessionRoutes.save(id, route, () => {
          if (mode === 'custom') providerAvailability?.assertEnabled(provider, model)
          return getAgent() === agent
        })
        return result.ok ? { ok: true, value: view(result.value) } : result
      } catch (error) { return rpcTechnicalFailure(error) }
    },
  })
  return {
    'subagent-session-route': sessionRoute(false),
    'subagent-session-route-save': sessionRoute(true),
    'subagent-route': { feature: 'subagentRoute', handle: async (payload, rpcEndpoint) => {
      try {
        await subagentRouteLoadPromise
        if (providerAvailability) await providerAvailability.loading
        const llm = ctx.get('llm')
        // 模型清单沿用 skills-models 的白名单口径（llm.listProviders × listModels，单渠道失败跳过），
        // 并对每个精确模型附加 adapter 的 reasoning metadata（resolveModelInfo 缺席时保留原目录项）；
        // llm 服务缺席时清单为空——自定义模式在保存端也会被拒（llm-unavailable），快照仍可下发。
        let models = []
        let current
        if (llm !== undefined && typeof llm.listProviders === 'function') {
          const catalog = await listSubagentModels(llm, ctx.get('agentDefaultModel'))
          models = catalog.models
          current = catalog.current
        }
        const config = subagentRouteRef.current
        // 独立 Agent 预设（v2.0.9）：清单来自宿主 agentPresets 服务（0.2.1-alpha.3+；旧宿主缺席
        // ⇒ 空清单 + presetSupported:false，客户端禁用选择器）。broken 的声明照常下发但带标记，
        // 保存端拒绝选中它。
        let presets = []
        let presetSupported = false
        const presetRegistry = ctx.get('agentPresets')
        if (presetRegistry !== undefined && presetRegistry !== null && typeof presetRegistry.list === 'function') {
          presetSupported = true
          try {
            const declared = await subagentPresets(presetRegistry, config.preset)
            // 只标注菜单可见性，不用新会话菜单过滤独立子代理。
            let unavailable
            if (typeof presetRegistry.remoteExportList === 'function') {
              try { unavailable = (await presetRegistry.remoteExportList())?.unavailable } catch { /* 可选展示信息 */ }
            }
            presets = declared
              .filter(entry => entry && typeof entry.id === 'string' && entry.id !== '')
              .map(entry => ({
                id: entry.id,
                ...(typeof entry.name === 'string' && entry.name ? { name: entry.name } : {}),
                ...(typeof entry.broken === 'string' && entry.broken ? { broken: entry.broken } : {}),
                ...(entry.aliasOf === 'standard' ? { aliasOf: 'standard' } : {}),
                ...(Object.hasOwn(unavailable ?? {}, entry.aliasOf ?? entry.id) ? { hidden: true } : {}),
              }))
              .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
          } catch (_) {
            presets = []
          }
        }
        const hostPolicy = readHostModelPolicy(ctx)
        // 自定义路由草稿（v1.4.12）：三模式统一下发——客户端据此回填表单，切换模式不丢配置。
        const routePresent = typeof config.provider === 'string' && config.provider !== '' && typeof config.model === 'string' && config.model !== ''
        return {
          ok: true,
          value: {
            available: subagentSeamRef.current,
            ...(hostPolicy ? { hostPolicy } : {}),
            mode: config.mode,
            ...(routePresent ? {
              provider: config.provider,
              model: config.model,
              ...(typeof config.reasoningEffort === 'string' && config.reasoningEffort !== '' ? { reasoningEffort: config.reasoningEffort } : {}),
            } : {}),
            ...(Array.isArray(config.fallbacks) && config.fallbacks.length > 0 ? { fallbacks: config.fallbacks } : {}),
            ...(typeof config.preset === 'string' && config.preset !== '' ? { preset: config.preset } : {}),
            presetSupported,
            presets,
            models,
            ...(current !== undefined ? { current } : {}),
            // 运行期失败短名单（0.2.2-alpha.2 重设计）：客户端据此给候选行标「临时跳过」。
            ...(typeof listRecentRouteFailures === 'function' ? { recentFailures: listRecentRouteFailures() } : {}),
          },
        }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'subagent-dispatches': { feature: 'subagentRoute', handle: async (payload, rpcEndpoint) => {
      try {
        const records = listSubagentDispatches(dispatchRing, payload)
        return { ok: true, value: { records, revision: dispatchRing.revision?.(payload.parentId) } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'subagent-route-save': { feature: 'subagentRoute', audit: true, handle: async (payload, rpcEndpoint) => {
      const mode = payload?.mode
      if (!SUBAGENT_ROUTE_MODES.includes(mode)) return { ok: false, error: 'unknown-mode' }
      try {
        let whitelist
        const loadWhitelist = async () => {
          if (whitelist === undefined) {
            const llm = ctx.get('llm')
            if (llm === undefined || typeof llm.stream !== 'function') return null
            whitelist = await listSubagentModels(llm, ctx.get('agentDefaultModel'))
          }
          return whitelist
        }
        const primary = { mode }
        if (mode === 'custom') {
          const provider = typeof payload?.provider === 'string' ? payload.provider.trim() : ''
          const model = typeof payload?.model === 'string' ? payload.model.trim() : ''
          if (provider === '' || model === '') return { ok: false, error: 'invalid-model-route' }
          const catalog = await loadWhitelist()
          if (catalog === null) return { ok: false, error: 'llm-unavailable' }
          // 与 skills-describe 同一道闸：provider/model 必须命中运行时清单白名单；同时取该
          // exact model 的 adapter reasoning metadata 用于校验 reasoningEffort 是否受支持。
          const modelEntry = catalog.models.find((item) => item.provider === provider && item.id === model)
          if (modelEntry === undefined) return { ok: false, error: 'invalid-model-route' }
          const rawEffort = payload?.reasoningEffort
          if (rawEffort !== undefined && rawEffort !== '') {
            if (typeof rawEffort !== 'string') return { ok: false, error: 'invalid-reasoning-effort' }
            const effort = rawEffort.trim().slice(0, MAX_SUBAGENT_ROUTE_FIELD)
            if (effort !== '') {
              if (!(modelEntry.reasoning?.efforts ?? []).some((entry) => entry.id === effort)) return { ok: false, error: 'invalid-reasoning-effort' }
              primary.reasoningEffort = effort
            }
          }
          primary.provider = provider.slice(0, MAX_SUBAGENT_ROUTE_FIELD)
          primary.model = model.slice(0, MAX_SUBAGENT_ROUTE_FIELD)
        }
        // 回退列表（v1.1）：custom 与 follow 共用；每条与主路由同一道白名单闸，条目非法整体拒绝。
        const fallbacks = []
        const rawFallbacks = Array.isArray(payload?.fallbacks) ? payload.fallbacks : []
        if (rawFallbacks.length > 0 && mode !== 'inherit') {
          const catalog = await loadWhitelist()
          if (catalog === null) return { ok: false, error: 'llm-unavailable' }
          for (const entry of rawFallbacks) {
            if (fallbacks.length >= SUBAGENT_ROUTE_FALLBACK_MAX) break
            if (entry === null || typeof entry !== 'object') return { ok: false, error: 'invalid-fallback-route' }
            const provider = typeof entry.provider === 'string' ? entry.provider.trim() : ''
            const model = typeof entry.model === 'string' ? entry.model.trim() : ''
            const modelEntry = catalog.models.find((item) => item.provider === provider && item.id === model)
            if (modelEntry === undefined) return { ok: false, error: 'invalid-fallback-route' }
            let effort = ''
            const rawEffort = entry.reasoningEffort
            if (rawEffort !== undefined && rawEffort !== '') {
              if (typeof rawEffort !== 'string') return { ok: false, error: 'invalid-fallback-route' }
              const trimmed = rawEffort.trim().slice(0, MAX_SUBAGENT_ROUTE_FIELD)
              if (trimmed !== '' && !(modelEntry.reasoning?.efforts ?? []).some((candidate) => candidate.id === trimmed)) return { ok: false, error: 'invalid-fallback-route' }
              effort = trimmed
            }
            const normalized = { provider: provider.slice(0, MAX_SUBAGENT_ROUTE_FIELD), model: model.slice(0, MAX_SUBAGENT_ROUTE_FIELD), ...(effort !== '' ? { reasoningEffort: effort } : {}) }
            if (fallbacks.some((candidate) => candidate.provider === normalized.provider && candidate.model === normalized.model)) continue
            fallbacks.push(normalized)
          }
        }
        // 独立 Agent 预设（v2.0.9）：与模式无关，payload 携带 `preset` 键才生效（缺省 = 保留原值，
        // 与 fallbacks 的草稿语义一致）；空串 = 清除（跟随父代）。非空值必须在 agentPresets 清单内
        // 且未 broken——宿主在派生端还会按 provider 能力二次把关，这里只挡「明显无效」的引用。
        let preset
        if (Object.prototype.hasOwnProperty.call(payload ?? {}, 'preset')) {
          const rawPreset = payload.preset
          if (rawPreset === undefined || rawPreset === null || rawPreset === '') {
            preset = ''
          } else if (typeof rawPreset !== 'string') {
            return { ok: false, error: 'invalid-preset' }
          } else {
            const candidate = rawPreset.trim().slice(0, MAX_SUBAGENT_ROUTE_FIELD)
            if (candidate === '') {
              preset = ''
            } else {
              const registry = ctx.get('agentPresets')
              if (registry === undefined || registry === null || typeof registry.list !== 'function') return { ok: false, error: 'preset-unavailable' }
              let declared = []
              try {
                declared = await subagentPresets(registry, candidate)
              } catch (_) {
                declared = []
              }
              const hit = (Array.isArray(declared) ? declared : []).find((entry) => entry !== null && typeof entry === 'object' && entry.id === candidate)
              if (hit === undefined) return { ok: false, error: 'invalid-preset' }
              if (typeof hit.broken === 'string' && hit.broken !== '') return { ok: false, error: 'invalid-preset' }
              preset = candidate
            }
          }
        }
        return await serializeSubagentRouteWrite(async (config) => {
          if (providerAvailability) {
            await providerAvailability.loading
            if (primary.provider) providerAvailability.assertEnabled(primary.provider, primary.model)
            for (const fallback of fallbacks) providerAvailability.assertEnabled(fallback.provider, fallback.model)
          }
          config.mode = mode
          if (mode === 'custom') {
            config.provider = primary.provider
            config.model = primary.model
            // 先删旧值，只有新值非空时才写入：空/未提供代表「使用模型默认」。
            delete config.reasoningEffort
            if (primary.reasoningEffort !== undefined) config.reasoningEffort = primary.reasoningEffort
          }
          // follow / inherit（v1.4.12 草稿保留）：不携带 provider/model/reasoningEffort 时已保存的
          // 自定义路由原样保留（此时不生效，切回 custom 即恢复），切换模式不再销毁配置。
          // 回退列表：custom/follow 页面渲染完整编辑器、总是全量提交（缺省/空 = 清空）；inherit
          // 页面没有回退编辑器、payload 不会携带 → 保留原值（resolveSubagentInjection 对 inherit
          // 零消费，纯函数层纵深防御不变）。
          if (mode !== 'inherit') {
            if (fallbacks.length > 0) config.fallbacks = fallbacks
            else delete config.fallbacks
          }
          // 预设：与模式无关；只有本轮 payload 携带了 `preset` 键才写/清。空值一律不落盘
          // （磁盘形状与不认识该字段的旧版本逐字节兼容；注入端 absent = 跟随父代）。
          if (preset !== undefined) {
            if (preset === '') delete config.preset
            else config.preset = preset
          }
          if (config.preset === '') delete config.preset
          const routePresent = typeof config.provider === 'string' && config.provider !== '' && typeof config.model === 'string' && config.model !== ''
          return { value: { ok: true, mode: config.mode, ...(routePresent ? {
            provider: config.provider,
            model: config.model,
            ...(typeof config.reasoningEffort === 'string' && config.reasoningEffort !== '' ? { reasoningEffort: config.reasoningEffort } : {}),
          } : {}), ...(Array.isArray(config.fallbacks) && config.fallbacks.length > 0 ? { fallbacks: config.fallbacks } : {}), ...(typeof config.preset === 'string' && config.preset !== '' ? { preset: config.preset } : {}) } }
        })
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
  }
}
