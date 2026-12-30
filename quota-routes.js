// 额度查询（quota）的 RPC 端点：从 apply 的端点表按功能域拆出。
// 依赖显式注入（工厂解构名单即本模块完整依赖面）；handler 体与拆分前逐字一致。
// 注意：客户端半有单产物约束，宿主半无此约束——兄弟 ESM 模块是本仓库既有惯例
// （quota-adapters.js / backup-integrity.js / plugin-health.js）。

import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import { prepareQuotaAdapterConfig, quotaAdapterRealmCaps, quotaAdapterUsageUrl, sanitizeRealmCaps } from './quota-adapters.js'

export function createQuotaRoutes({
  ctx,
  kickQuotaRefresh,
  quotaThrottle,
  refreshQuotaConfigCache,
  serializeQuotaConfigWrite,
  MAX_QUOTA_PROVIDER_NAME,
  MAX_QUOTA_RESET_CARDS,
  MAX_QUOTA_RESET_CARDS_PER_PROVIDER,
  MAX_QUOTA_RESET_CARD_ACCOUNT,
  canonicalResetCardExpiresAt,
  QUOTA_ADAPTER_BY_KIND,
  name,
  quotaCredentialConfigured,
  quotaCredentials,
  quotaCredentialHintNames,
  quotaProviderPaused,
  readQuotaProfiles,
  resolveQuotaKind,
  rpcTechnicalFailure,
  quotaQueryFailures,
}) {
  return {
    'quota': { feature: 'quotaLookup', handle: async (payload, rpcEndpoint) => {
      try {
        const providers = readQuotaProfiles(ctx.get('settings'), ctx.get('llm'))
        quotaThrottle.prune(new Set(providers.map((profile) => profile.name)))
        const config = await refreshQuotaConfigCache()
        const allResetCards = Array.isArray(config.resetCards) ? config.resetCards : []
        const resetCardsByProvider = new Map()
        for (const card of allResetCards) {
          const bucket = resetCardsByProvider.get(card.provider) ?? []
          bucket.push(card)
          resetCardsByProvider.set(card.provider, bucket)
        }
        const requestedProviders = Array.isArray(payload?.providers)
          ? new Set(payload.providers.filter((provider) => typeof provider === 'string' && provider.length <= MAX_QUOTA_PROVIDER_NAME))
          : null
        const refreshAll = payload?.scope === 'all' || requestedProviders === null
        // 凭据窗口的数据源：**已适配行一律附带**候选线索名的配置状态，不再以「未配置」为门槛——
        // 已保存的凭据（密钥轮换、换账号、填错想改）此前没有任何 GUI 修改入口（用户点名）。
        // describe 只回配置与否/来源/可写，绝不带值，且是内存查询；凭据服务缺席时省略字段，
        // 客户端随之隐藏入口、退回文案指引。
        const describeCredentialHints = async (kind, profile) => {
          const credentials = ctx.get('credentials')
          if (credentials === undefined || typeof credentials.describe !== 'function') return undefined
          const described = []
          for (const name of quotaCredentialHintNames(kind, profile)) {
            try {
              const info = await Promise.resolve(credentials.describe(name))
              described.push({
                name,
                configured: info?.configured === true,
                ...(typeof info?.source === 'string' ? { source: info.source } : {}),
                ...(info?.writable === false ? { writable: false } : {}),
              })
            } catch (_) {
              described.push({ name, configured: false })
            }
          }
          return described
        }
        const rows = []
        for (const profile of providers) {
          // kind 解析优先序：配置显式 kind > 配置 null（手动停用，永不外呼）> baseURL 自动推断。
          const { adapter, kind, kindSource } = resolveQuotaKind(config, profile)
          if (adapter === undefined || kind === undefined) {
            // 未适配（无 kind/已停用/白名单外且不可推断）：灰色行，宿主绝不主动外呼。
            rows.push({ provider: profile.name, displayName: profile.displayName, adapted: false })
            continue
          }
          // 某些自动识别 Adapter 在凭据未配置时应整行静默隐藏；可见性属于 Adapter 凭据策略，
          // index.js 只消费统一 policy，不再按 kind 写特例。显式适配仍照常显示填写入口。
          const credentialPolicy = adapter.credentialPolicy(profile)
          const paused = quotaProviderPaused(config, profile.name)
          const inspected = quotaCredentials === undefined ? undefined : await quotaCredentials.inspect(profile.name)
          const grant = inspected?.ok === true ? inspected.value : undefined
          const grantState = grant?.state
          // 暂停行豁免自动凭据门：暂停后凭据若失效，行被隐藏就再也点不到「恢复」或改凭据，
          // 只能手改配置文件——暂停状态本身必须保持可见、可配置。
          if (!paused && kindSource === 'auto' && credentialPolicy.autoVisibility === 'credential-gated'
            && (quotaCredentials === undefined ? !(await quotaCredentialConfigured(ctx, kind, profile)) : grantState === 'missing')) continue
          const providerResetCards = resetCardsByProvider.get(profile.name) ?? []
          const credentialHints = await describeCredentialHints(kind, profile)
          // 暂停：保留适配与全部配置（安全 pin/分母/重置卡/凭据入口），但不下发任何窗口或错误——
          // 旧客户端与圆环没有 enabled 概念，只能靠「没有窗口/错误」避免继续展示旧数据；
          // 同时不再 kick，暂停期间零上游请求。恢复后由下一次快照重新拉取（暂停时缓存已作废）。
          if (paused) {
            rows.push({
              provider: profile.name,
              displayName: profile.displayName,
              adapted: true,
              enabled: false,
              kind,
              ...(kindSource !== undefined ? { kindSource } : {}),
              status: 'ok',
              ...(providerResetCards.length > 0 ? { resetCards: providerResetCards } : {}),
              ...(credentialHints !== undefined ? { credentialHints } : {}),
              credentialEntryKey: credentialPolicy.entryKey,
              ...(grant !== undefined ? { grant } : {}),
              ...(typeof quotaAdapterUsageUrl(adapter) === 'string' && quotaAdapterUsageUrl(adapter) !== '' ? { usageUrl: quotaAdapterUsageUrl(adapter) } : {}),
              ...(() => {
                const caps = quotaAdapterRealmCaps(adapter, config?.realmCaps?.[profile.name])
                return caps === undefined ? {} : { realmCaps: caps }
              })(),
            })
            continue
          }
          // 未授权的渠道只展示授权入口：不 kick、不借首屏查询顺手取凭据或出网。
          if ((refreshAll || requestedProviders.has(profile.name)) && quotaCredentials !== undefined && grantState === 'granted') kickQuotaRefresh(profile, adapter, config)
          const view = quotaThrottle.view(profile.name)
          const windows = Array.isArray(view.windows) ? view.windows : []
          // 「凭据类」错误 = 填/换一份凭据就能恢复的状态，客户端按 unconfigured 渲染填写表单。
          // credential-rejected（v0.29 修复）：Cookie/key 被上游拒绝时恰恰最需要重新填入——
          // 漏掉它会把卡片锁死在错误态，用户找不到任何入口（GUI 反馈「失效后无法再次填入」）。
          const credentialClass = view.lastError === 'credential-missing' || view.lastError === 'no-base-url' || view.lastError === 'credentials-unavailable' || view.lastError === 'credential-rejected'
          rows.push({
            provider: profile.name,
            displayName: profile.displayName,
            adapted: true,
            enabled: true,
            kind,
            ...(kindSource !== undefined ? { kindSource } : {}),
            refreshing: view.refreshing,
            status: grantState === 'required' && windows.length === 0 && !view.refreshing ? 'authorization-required' : grantState === 'missing' && windows.length === 0 && !view.refreshing ? 'unconfigured' : credentialClass && !view.refreshing ? 'unconfigured' : view.lastError !== undefined && windows.length === 0 ? 'error' : 'ok',
            ...(grant !== undefined ? { grant } : {}),
            ...(grantState === 'missing' && windows.length === 0 && !view.refreshing && view.lastError === undefined ? { errorCode: 'credential-missing' } : {}),
            ...(windows.length > 0 ? { windows, fetchedAt: view.fetchedAt } : {}),
            ...(view.lastError !== undefined ? { errorCode: view.lastError } : {}),
            ...(view.lastErrorDetail !== undefined ? { errorDetail: view.lastErrorDetail } : {}),
            ...(view.lastErrorEndpoint !== undefined ? { errorEndpoint: view.lastErrorEndpoint } : {}),
            ...(view.lastErrorAccount !== undefined ? { errorAccount: view.lastErrorAccount } : {}),
            nextAllowedAt: view.nextAllowedAt,
            // 确定性失败后的手动模式：客户端据此把「{time} 后可重试」换成「自动重试已暂停」。
            ...(view.manualOnly === true ? { manualOnly: true } : {}),
            ...(providerResetCards.length > 0 ? { resetCards: providerResetCards } : {}),
            ...(credentialHints !== undefined ? { credentialHints } : {}),
            // 凭据入口语义由 Adapter policy 下发稳定键，客户端只负责本地化，不再对 kind 重复分支。
            credentialEntryKey: adapter.credentialPolicy(profile).entryKey,
            // 官网用户页余额网址由具体 Adapter 持有（宿主常量白名单；无则缺省）。
            ...(typeof quotaAdapterUsageUrl(adapter) === 'string' && quotaAdapterUsageUrl(adapter) !== '' ? { usageUrl: quotaAdapterUsageUrl(adapter) } : {}),
            // 油表分母（默认 + 配置覆盖）：只有声明了默认值的 Adapter 才有，客户端据此渲染
            // 「每日模型量」输入框；未声明的渠道不下发，UI 自然不出现这块。
            ...(() => {
              const caps = quotaAdapterRealmCaps(adapter, config?.realmCaps?.[profile.name])
              return caps === undefined ? {} : { realmCaps: caps }
            })(),
          })
        }
        return { ok: true, value: { providers: rows, serverTime: Date.now() } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'quota-refresh': { feature: 'quotaLookup', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        // 手动重试/连接入口：provider 过白名单且 kind 已适配；这是「确定性失败转手动模式」之后
        // 唯一还能打上游的路径（kick 带 manual 标记，跳过手动模式与退避/TTL/间隔三道闸）。
        // 单飞仍生效（在途时本次点击为 no-op）；只受不可绕过的手动冷却约束；上游结果经后续
        // quota 快照带出，不在此等待。
        const providerName = typeof payload?.provider === 'string' ? payload.provider : ''
        const profile = readQuotaProfiles(ctx.get('settings'), ctx.get('llm')).find((candidate) => candidate.name === providerName)
        if (profile === undefined) return { ok: false, error: 'unknown-provider' }
        const config = await refreshQuotaConfigCache()
        const { adapter } = resolveQuotaKind(config, profile)
        if (adapter === undefined) return { ok: false, error: 'not-adapted' }
        // 暂停即不出网：手动连接也不例外（恢复查询后按钮才可用）。放在 force 之前，
        // 不消耗手动冷却，避免用户恢复后立刻点刷新却被「刚刚」拦住。
        if (quotaProviderPaused(config, providerName)) return { ok: false, error: 'quota-paused' }
        if (quotaCredentials === undefined) return { ok: false, error: 'grant-store-unavailable' }
        const inspected = await quotaCredentials.inspect(providerName)
        if (inspected?.ok === true && inspected.value.state !== 'granted') {
          return { ok: false, error: inspected.value.state === 'required' ? 'grant-required' : 'credential-missing' }
        }
        const forced = quotaThrottle.force(providerName)
        if (!forced.ok) {
          if (forced.reason === 'inflight') return { ok: true }
          return { ok: false, error: 'refresh-cooldown', nextAllowedAt: forced.nextAllowedAt }
        }
        // 只有通过 force 接受、真正发起的手动查询才进入连续失败计数。缓存命中、单飞/冷却拒绝
        // 在上方已经返回；自动 quota 快照不调用 begin。结果由宿主 settle 包装器配对。
        quotaQueryFailures?.begin(providerName)
        try {
          kickQuotaRefresh(profile, adapter, config, { manual: true })
        } catch (error) {
          quotaQueryFailures?.cancelPending(providerName)
          throw error
        }
        return { ok: true }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'quota-config': { feature: 'quotaLookup', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        const providerName = typeof payload?.provider === 'string' ? payload.provider : ''
        // 三种写法，语义对齐配置文件解析（显式 kind > 显式 null 停用 > 自动推断）：
        // {clear:true} 删掉覆盖键回退自动推断；{kind:null} 存显式停用（baseURL 可推断也不外呼）；{kind:<name>} 指定适配。
        const profileForProvider = readQuotaProfiles(ctx.get('settings'), ctx.get('llm')).find((candidate) => candidate.name === providerName)
        if (profileForProvider === undefined) return { ok: false, error: 'unknown-provider' }
        // 暂停开关是独立字段：{provider, enabled:boolean}，与改适配（kind/clear）互斥——
        // 同一请求里混用无法判定「保留 adapter 但暂停」的语义，直接拒绝。严格布尔，
        // 只接受宿主清单里**已适配**的渠道（未适配行没有可暂停的查询）。
        const hasEnabled = payload !== null && typeof payload === 'object' && Object.prototype.hasOwnProperty.call(payload, 'enabled')
        if (hasEnabled) {
          if (Object.prototype.hasOwnProperty.call(payload, 'kind') || Object.prototype.hasOwnProperty.call(payload, 'clear')) {
            return { ok: false, error: 'conflicting-fields' }
          }
          if (typeof payload.enabled !== 'boolean') return { ok: false, error: 'invalid-enabled' }
          const enabled = payload.enabled
          const result = await serializeQuotaConfigWrite(async (config) => {
            const { adapter } = resolveQuotaKind(config, profileForProvider)
            if (adapter === undefined) return { save: false, value: { ok: false, error: 'not-adapted' } }
            if (enabled) delete config.paused[providerName]
            else config.paused[providerName] = true
            // 切换暂停态即作废旧窗口/旧错误：旧客户端与圆环只看缓存字段，不清就会显示过期数据。
            quotaThrottle.forget(providerName)
            return { value: { ok: true } }
          })
          if (result?.ok === true && quotaCredentials !== undefined) quotaCredentials.reconcile(providerName, await refreshQuotaConfigCache())
          return result
        }
        const result = await serializeQuotaConfigWrite(async (config) => {
          const previousKind = resolveQuotaKind(config, profileForProvider).kind
          if (payload?.clear === true) {
            delete config.kinds[providerName]
            delete config.allowedHosts[providerName]
          } else {
            const kind = payload?.kind
            const adapter = kind === null ? undefined : QUOTA_ADAPTER_BY_KIND.get(kind)
            if (kind !== null && adapter === undefined) return { save: false, value: { ok: false, error: 'unknown-kind' } }
            if (adapter === undefined) {
              // 显式停用不保留任何 Adapter 私有安全状态。
              delete config.allowedHosts[providerName]
            } else {
              // 配置校验/钉住派生由具体 Adapter 决定；index.js 只应用统一结果。
              const prepared = prepareQuotaAdapterConfig(adapter, profileForProvider)
              if (prepared.ok !== true) return { save: false, value: { ok: false, error: prepared.error } }
              if (Array.isArray(prepared.allowedHosts) && prepared.allowedHosts.length > 0) {
                config.allowedHosts[providerName] = [...prepared.allowedHosts]
              } else {
                delete config.allowedHosts[providerName]
              }
            }
            config.kinds[providerName] = kind
            // 删除卡片（显式停用）同时清掉暂停状态：以后通过「手动适配」重新添加时默认启用。
            if (kind === null) delete config.paused[providerName]
          }
          // 适配变更即清闸（v0.29 用户反馈：填完凭据/改完类型就该立刻重试，不继承旧失败的退避）。
          // 删除（显式 null）还要作废旧窗口/旧错误：适配已不存在，缓存只会让旧客户端、圆环与
          // 子代理额度闸继续展示/消费已删渠道的数据，故用 forget 而非 resetGates。
          if (payload?.clear !== true && payload?.kind === null) quotaThrottle.forget(providerName)
          else quotaThrottle.resetGates(providerName)
          // 适配协议改变会改变凭据格式（API Key/Cookie/Token）；旧专用引用必须清掉重新配置/授权。
          if (resolveQuotaKind(config, profileForProvider).kind !== previousKind && config.credentialRefs !== undefined) {
            delete config.credentialRefs[providerName]
          }
          return { value: { ok: true } }
        })
        if (result?.ok === true && quotaCredentials !== undefined) quotaCredentials.reconcile(providerName, await refreshQuotaConfigCache())
        return result
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'quota-realm-caps': { feature: 'quotaLookup', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        // 油表分母的 provider 级覆盖：{provider, caps:{realm: tokens}} 写入，{clear:true} 恢复默认。
        // 只接受已适配且**声明了默认分母**的 Adapter——其它渠道写进来
        // 也没有消费者，反而会污染配置文件。provider 必须来自宿主自己的渠道清单。
        const providerName = typeof payload?.provider === 'string' ? payload.provider : ''
        const profileForProvider = readQuotaProfiles(ctx.get('settings'), ctx.get('llm')).find((candidate) => candidate.name === providerName)
        if (profileForProvider === undefined) return { ok: false, error: 'unknown-provider' }
        const config = await refreshQuotaConfigCache()
        const { adapter } = resolveQuotaKind(config, profileForProvider)
        if (adapter === undefined) return { ok: false, error: 'not-adapted' }
        if (quotaAdapterRealmCaps(adapter, {}) === undefined) return { ok: false, error: 'realm-caps-unsupported' }
        let nextCaps = {}
        if (payload?.clear !== true) {
          nextCaps = sanitizeRealmCaps(payload?.caps)
          if (Object.keys(nextCaps).length === 0) return { ok: false, error: 'invalid-caps' }
        }
        return await serializeQuotaConfigWrite(async (draft) => {
          if (Object.keys(nextCaps).length === 0) delete draft.realmCaps[providerName]
          else draft.realmCaps[providerName] = nextCaps
          // 分母变了，缓存里的窗口还是旧口径：清闸让客户端随后那次手动刷新真的打上游重算。
          quotaThrottle.resetGates(providerName)
          return { value: { ok: true, value: { realmCaps: nextCaps } } }
        })
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'quota-credential-set': { feature: 'quotaLookup', audit: true, handle: payload => quotaCredentials === undefined ? { ok: false, error: 'grant-store-unavailable' } : quotaCredentials.setCredential(payload) },
    'quota-credential-unset': { feature: 'quotaLookup', audit: true, handle: payload => quotaCredentials === undefined ? { ok: false, error: 'grant-store-unavailable' } : quotaCredentials.unsetCredential(payload) },
    'quota-grant': { feature: 'quotaLookup', audit: true, handle: payload => quotaCredentials === undefined ? { ok: false, error: 'grant-store-unavailable' } : quotaCredentials.grant(payload) },
    'quota-grant-revoke': { feature: 'quotaLookup', audit: true, handle: payload => quotaCredentials === undefined ? { ok: false, error: 'grant-store-unavailable' } : quotaCredentials.grantRevoke(payload) },
    'quota-reset-card': { feature: 'quotaLookup', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        // 手录重置卡（v0.19 过渡方案；v0.20 免次数、每 provider 可多条）的面板写入口：
        // provider 过宿主清单白名单；{remove:true,id} 删除宿主下发 id 对应的那一条，
        // 其余载荷为追加一条（label/expiresAt 截断限长），单 provider 上限 10 条防配置膨胀。
        // v1.9.1：可带 account（CLIProxyAPI 多账号细分）——同一 provider 下按账号分别记事。
        // 与 label 同等对待：只是随卡存下的展示标识，截断限长，绝不进命令/路径/URL，
        // 因而无需（也不能）对着上游清单做白名单校验——那会在写路径上引入一次外呼。
        const providerName = typeof payload?.provider === 'string' ? payload.provider : ''
        if (!readQuotaProfiles(ctx.get('settings'), ctx.get('llm')).some((candidate) => candidate.name === providerName)) {
          return { ok: false, error: 'unknown-provider' }
        }
        const accountName = typeof payload?.account === 'string' && payload.account.trim() !== ''
          ? payload.account.trim().slice(0, MAX_QUOTA_RESET_CARD_ACCOUNT)
          : ''
        return await serializeQuotaConfigWrite(async (config) => {
          const allCards = Array.isArray(config.resetCards) ? config.resetCards : []
          if (payload?.remove === true) {
            const cardId = typeof payload?.id === 'string' ? payload.id : ''
            // 删除按 id 精确定位（同 provider 下 id 唯一），account 不参与匹配。
            config.resetCards = allCards.filter((card) => !(card.provider === providerName && card.id === cardId))
          } else {
            if (allCards.length >= MAX_QUOTA_RESET_CARDS || allCards.filter((card) => card.provider === providerName).length >= MAX_QUOTA_RESET_CARDS_PER_PROVIDER) {
              return { save: false, value: { ok: false, error: 'too-many-cards' } }
            }
            const card = { id: `rc-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`, provider: providerName }
            if (accountName !== '') card.account = accountName
            if (typeof payload?.label === 'string' && payload.label.trim() !== '') card.label = payload.label.trim().slice(0, 40)
            // 新客户端发送按目标日期解析的 ISO；存量客户端裸串按请求时区固化，不能依赖宿主时区。
            // 缺少时区信息或无法解析时保留原文，不做无依据的改写。
            if (typeof payload?.expiresAt === 'string' && payload.expiresAt.trim() !== '') {
              card.expiresAt = String(canonicalResetCardExpiresAt(
                payload.expiresAt.trim(),
                payload?.timezoneOffsetMinutes,
                payload?.timeZone,
              )).slice(0, 32)
            }
            config.resetCards = [...allCards, card]
          }
          return { value: { ok: true } }
        })
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
  }
}
