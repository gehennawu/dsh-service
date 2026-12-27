// 客户端半分片：官方模型设置页扩展（P2）。
// 挂接两个官方扩展槽：
//   1. settings.models.provider-card（keyed，按 adapter namespace 分发）：
//      在已配置的供应商卡片内嵌轻量额度摘要，只读 quotaStore 现有缓存，零额外上游请求。
//   2. settings.models.footer（list）：
//      在官方供应商列表底部提供直达服务控制「额度总览 / 模型配置」的轻量入口。
// 构造与 sync 全程 try/catch 保护，老宿主无此两槽时 slots.inject 回调不触发、零副作用。

function createProviderCardQuotaExtension({
  ctx,
  t,
  useTranslation,
  featureEnabled,
  featureScope,
  quotaStore,
  quotaExtractBalance,
  quotaWindowDisplayLabel,
  quotaWindowValueText,
  formatClockTime,
  navigateServiceSection,
}) {
  const { useState, useEffect } = React
  const CARD_SLOT = 'settings.models.provider-card'
  const FOOTER_SLOT = 'settings.models.footer'

  // 常见官方适配器 namespace；运行时若 modelDirectories 已就绪会动态补充其余 namespace。
  const DEFAULT_ADAPTER_NAMESPACES = [
    'llm-deepseek',
    'llm-pi-ai',
    'llm-openai',
    'llm-anthropic',
    'llm-google',
    'llm-openrouter',
    'llm-kimi',
    'llm-zhipu',
    'llm-siliconflow',
    'llm-minimax',
    'llm-stepfun',
    'llm-xiaomi',
  ]

  const guard = (label, run) => (...args) => {
    try { return run(...args) } catch (error) {
      try { console.warn('[dsh-service] ' + label + ' failed', error) } catch (_) {}
      return undefined
    }
  }

  const collectAdapterNamespaces = () => {
    const namespaces = new Set(DEFAULT_ADAPTER_NAMESPACES)
    try {
      const dirs = typeof ctx.get === 'function' ? ctx.get('modelDirectories') : undefined
      const list = typeof dirs?.list === 'function' ? dirs.list() : Array.isArray(dirs) ? dirs : []
      for (const entry of list || []) {
        if (typeof entry?.settingsNs === 'string' && entry.settingsNs.trim()) namespaces.add(entry.settingsNs.trim())
        if (typeof entry?.adapterNs === 'string' && entry.adapterNs.trim()) namespaces.add(entry.adapterNs.trim())
      }
    } catch (_) {}
    return [...namespaces]
  }

  const matchQuotaRow = (snapshot, providerEntry) => {
    const rows = Array.isArray(snapshot?.providers) ? snapshot.providers : []
    if (rows.length === 0 || !providerEntry) return null
    const routeId = typeof providerEntry.provider === 'string' ? providerEntry.provider.trim() : ''
    if (!routeId) return null
    const lower = routeId.toLowerCase()
    const exact = rows.find((row) => typeof row?.provider === 'string' && row.provider.trim().toLowerCase() === lower)
    if (exact) return exact
    // deepseek-official / deepseek-account 同属 deepseek 渠道族时保守按别名回退。
    if (lower === 'deepseek-official' || lower === 'deepseek-account') {
      return rows.find((row) => {
        const p = typeof row?.provider === 'string' ? row.provider.trim().toLowerCase() : ''
        return p === 'deepseek' || p === 'deepseek-official' || p === 'deepseek-account'
      }) || null
    }
    return null
  }

  const formatBalanceText = (balanceInfo) => {
    if (!balanceInfo) return null
    const amount = Number(balanceInfo.amount)
    if (!Number.isFinite(amount)) return null
    const prefix = typeof balanceInfo.currency === 'string' && balanceInfo.currency
      ? (balanceInfo.currency === 'CNY' || balanceInfo.currency === 'RMB' ? '¥' : balanceInfo.currency === 'USD' ? '$' : balanceInfo.currency + ' ')
      : ''
    return `${prefix}${amount.toFixed(2)}`
  }

  const ProviderCardQuotaSummary = (props) => {
    const translate = useTranslation()
    const [snapshot, setSnapshot] = useState(() => quotaStore.getSnapshot())
    useEffect(() => quotaStore.subscribe(() => setSnapshot(quotaStore.getSnapshot())), [])

    if (!featureEnabled('quotaLookup')) return null
    if (!props || props.configured !== true || !props.provider) return null
    const row = matchQuotaRow(snapshot, props.provider)
    if (!row || row.status === 'unconfigured' || row.status === 'disabled') return null
    const windows = Array.isArray(row.windows) ? row.windows.filter(Boolean) : []
    const balanceInfo = typeof quotaExtractBalance === 'function' ? quotaExtractBalance(windows) : null
    const balanceText = formatBalanceText(balanceInfo)
    const primaryWindow = windows.find((w) => w && (Number.isFinite(Number(w.remaining)) || Number.isFinite(Number(w.used)) || Number.isFinite(Number(w.remainingPercent)) || Number.isFinite(Number(w.usedPercent)))) || windows[0] || null
    if (!balanceText && !primaryWindow) return null

    const metricLabel = balanceText
      ? translate('modelsCard.quota.balance')
      : quotaWindowDisplayLabel(primaryWindow, translate)
    const metricValue = balanceText || quotaWindowValueText(primaryWindow)
    const checkedAt = Number(row.checkedAt || snapshot?.updatedAt || 0)
    const refreshedText = checkedAt > 0 ? formatClockTime(checkedAt) : null

    return React.createElement('div', {
      'data-testid': `provider-card-quota-${props.provider.provider}`,
      'data-dshsvc-provider-quota': '',
      style: {
        marginTop: '8px',
        padding: '8px 10px',
        borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2, transparent)',
        display: 'grid',
        gap: '4px',
        fontSize: '12px',
        color: 'var(--dsw-alias-label-secondary)',
      },
    },
      React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
        React.createElement('span', null, metricLabel),
        React.createElement('strong', { style: { color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums', fontWeight: 600 } }, metricValue)),
      React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', fontSize: '11.5px' } },
        React.createElement('span', { style: { color: 'var(--dsw-alias-label-tertiary)' } },
          refreshedText ? translate('modelsCard.quota.updated', { time: refreshedText }) : translate('modelsCard.quota.cached')),
        React.createElement('button', {
          type: 'button',
          'data-testid': `provider-card-quota-link-${props.provider.provider}`,
          onClick: () => navigateServiceSection?.('quota'),
          style: {
            border: 0,
            padding: 0,
            background: 'transparent',
            color: 'var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary))',
            fontSize: '11.5px',
            fontWeight: 550,
            cursor: 'pointer',
          },
        }, translate('modelsCard.quota.details'))))
  }

  const ModelsFooterLinks = () => {
    const translate = useTranslation()
    const showQuota = featureEnabled('quotaLookup')
    const showModels = featureEnabled('modelConfig')
    if (!showQuota && !showModels) return null
    return React.createElement('div', {
      'data-testid': 'models-footer-dshsvc',
      style: {
        marginTop: '12px',
        padding: '10px 12px',
        borderRadius: '10px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-2, transparent)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        flexWrap: 'wrap',
        fontSize: '12px',
        color: 'var(--dsw-alias-label-secondary)',
      },
    },
      React.createElement('span', null, translate('modelsCard.footer.hint')),
      React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
        showQuota
          ? React.createElement('button', {
              type: 'button',
              'data-testid': 'models-footer-quota-link',
              onClick: () => navigateServiceSection?.('quota'),
              style: { border: 0, padding: '2px 0', background: 'transparent', color: 'var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary))', fontSize: '12px', fontWeight: 550, cursor: 'pointer' },
            }, translate('modelsCard.footer.openQuota'))
          : null,
        showModels
          ? React.createElement('button', {
              type: 'button',
              'data-testid': 'models-footer-workbench-link',
              onClick: () => navigateServiceSection?.('models'),
              style: { border: 0, padding: '2px 0', background: 'transparent', color: 'var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary))', fontSize: '12px', fontWeight: 550, cursor: 'pointer' },
            }, translate('modelsCard.footer.openModels'))
          : null))
  }

  const mount = guard('provider-card quota mount', () => {
    if (!ctx?.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') return () => {}
    const disposers = []

    const releaseCardSlot = ctx.slots.inject(CARD_SLOT, () => {
      let entryDisposers = []
      const clearEntries = () => {
        for (const fn of entryDisposers) { try { fn() } catch (_) {} }
        entryDisposers = []
      }
      const syncCards = () => {
        clearEntries()
        if (!featureEnabled('quotaLookup')) return
        for (const ns of collectAdapterNamespaces()) {
          try {
            const disposeEntry = ctx.slots.register(
              { name: CARD_SLOT, key: ns, id: `dsh-service-quota-${ns}`, order: 50 },
              (props) => React.createElement(ProviderCardQuotaSummary, props),
            )
            if (typeof disposeEntry === 'function') entryDisposers.push(disposeEntry)
          } catch (_) {}
        }
      }
      syncCards()
      const unsub = typeof featureScope?.subscribe === 'function' ? featureScope.subscribe(syncCards) : () => {}
      return () => { unsub(); clearEntries() }
    })
    if (typeof releaseCardSlot === 'function') disposers.push(releaseCardSlot)

    const releaseFooterSlot = ctx.slots.inject(FOOTER_SLOT, () => {
      let disposeFooter = null
      const syncFooter = () => {
        if (disposeFooter !== null) { try { disposeFooter() } catch (_) {} disposeFooter = null }
        if (!featureEnabled('quotaLookup') && !featureEnabled('modelConfig')) return
        try {
          disposeFooter = ctx.slots.register(
            { name: FOOTER_SLOT, id: 'dsh-service-models-footer', order: 90, label: () => t('nav.label') },
            () => React.createElement(ModelsFooterLinks, null),
          )
        } catch (_) {}
      }
      syncFooter()
      const unsub = typeof featureScope?.subscribe === 'function' ? featureScope.subscribe(syncFooter) : () => {}
      return () => { unsub(); if (disposeFooter !== null) { try { disposeFooter() } catch (_) {} } }
    })
    if (typeof releaseFooterSlot === 'function') disposers.push(releaseFooterSlot)

    return () => {
      for (const fn of disposers) { try { fn() } catch (_) {} }
    }
  })

  return { mount, matchQuotaRow, ProviderCardQuotaSummary, ModelsFooterLinks }
}
