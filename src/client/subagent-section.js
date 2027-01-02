    // 子代理路由配置子页（RouteHistory + SubagentSection）：正文自 src/client/apply.js
    // 整段迁出为工厂作用域分片，清单见 scripts/client-source.mjs。
    function createSubagentSection({ featureScope, rpcCall, useFeatures, useTranslation }) {
      const { useState, useRef } = React
      // ─── 子代理模型（v0.27）：三态路由配置 ────────────────────────────────
      function mapSubagentError(translate, code) {
        if (code === 'feature-disabled') return translate('subagent.error.feature-disabled')
        if (code === 'llm-unavailable') return translate('subagent.error.llm-unavailable')
        if (code === 'unknown-mode') return translate('subagent.error.unknown-mode')
        if (code === 'invalid-model-route') return translate('subagent.error.invalid-model-route')
        if (code === 'invalid-reasoning-effort') return translate('subagent.error.invalid-reasoning-effort')
        if (code === 'network') return translate('subagent.error.network')
        return code
      }

      const SUBAGENT_MODES = ['inherit', 'follow', 'custom']
      // 首帧秒开缓存（v1.7.1）：上次成功快照的模式、草稿与模型清单。宿主快照是本页面唯一
      // 事实源，但「进入 → 请求返回」这段窗口里若直接画 state 初值，会先亮「初始（不干预）」
      // 再跳到磁盘上真实的「自定义」——模式高亮与整块表单（自定义下拉/回退编辑器）随之从
      // 287px 撑到 937px，进入本页时按钮和内容跳一下。缓存只作首帧初值，响应到达后整体覆盖；
      // 结构非法一律忽略，且只存宿主确认过的值（保存后同样经 load 回填）。
      const SUBAGENT_ROUTE_CACHE_KEY = 'dsh-service-subagent-route-cache'
      const isSubagentModelEntry = (item) => item !== null && typeof item === 'object'
        && typeof item.provider === 'string' && typeof item.id === 'string'
      function readSubagentRouteCache() {
        try {
          const parsed = JSON.parse(localStorage.getItem(SUBAGENT_ROUTE_CACHE_KEY) || 'null')
          if (parsed === null || typeof parsed !== 'object') return null
          if (!SUBAGENT_MODES.includes(parsed.mode)) return null
          if (!Array.isArray(parsed.models) || !parsed.models.every(isSubagentModelEntry)) return null
          return {
            mode: parsed.mode,
            provider: typeof parsed.provider === 'string' ? parsed.provider : '',
            model: typeof parsed.model === 'string' ? parsed.model : '',
            reasoningEffort: typeof parsed.reasoningEffort === 'string' ? parsed.reasoningEffort : '',
            fallbacks: Array.isArray(parsed.fallbacks) ? parsed.fallbacks : [],
            models: parsed.models,
            ...(parsed.current !== null && typeof parsed.current === 'object' ? { current: parsed.current } : {}),
            ...(typeof parsed.available === 'boolean' ? { available: parsed.available } : {}),
          }
        } catch (_) { return null }
      }
      function writeSubagentRouteCache(value) {
        if (value === null || typeof value !== 'object' || !SUBAGENT_MODES.includes(value.mode)) return
        if (!Array.isArray(value.models)) return
        try {
          localStorage.setItem(SUBAGENT_ROUTE_CACHE_KEY, JSON.stringify({
            mode: value.mode,
            provider: typeof value.provider === 'string' ? value.provider : '',
            model: typeof value.model === 'string' ? value.model : '',
            reasoningEffort: typeof value.reasoningEffort === 'string' ? value.reasoningEffort : '',
            fallbacks: Array.isArray(value.fallbacks) ? value.fallbacks : [],
            models: value.models.filter(isSubagentModelEntry),
            ...(value.current !== null && typeof value.current === 'object' ? { current: value.current } : {}),
            ...(typeof value.available === 'boolean' ? { available: value.available } : {}),
          }))
        } catch (_) {}
      }
      // 全会话记录只在明确操作时读取，不复用会话 dock 的轮询或额度租约。
      function RouteHistory() {
        const tr = useTranslation()
        const [rows, setRows] = useState(null)
        const [status, setStatus] = useState('idle')
        const running = useRef(false)
        const read = async () => {
          if (running.current) return
          running.current = true
          setStatus('loading')
          try {
            const res = await rpcCall('subagent-dispatches', { limit: 10 })
            if (!res?.ok || !Array.isArray(res.value?.records)) { setStatus('error'); return }
            setRows(res.value.records.filter(Boolean))
            setStatus('idle')
          } catch (_) { setStatus('error') } finally { running.current = false }
        }
        return React.createElement('aside', { 'data-testid': 'subagent-history', style: { ...svcSurfaceStyle({ padding: '16px', borderRadius: '12px', background: 'var(--dsh-svc-card-bg)' }), minWidth: 0, overflowWrap: 'anywhere' } },
          React.createElement('strong', { style: { fontSize: '16px', fontWeight: 600 } }, tr('subagent.history.title')),
          React.createElement('div', { style: { margin: '12px 0' } },
            React.createElement('button', { type: 'button', 'data-testid': 'subagent-history-read', className: svcButtonClass('row'), disabled: status === 'loading', onClick: read },
              tr(status === 'loading' ? 'subagent.loading' : rows ? 'subagent.history.refresh' : 'subagent.history.show'))),
          status === 'error' ? React.createElement('p', { role: 'alert' }, tr('subagent.history.failed')) : null,
          rows?.length === 0 ? React.createElement('p', { role: 'status' }, tr('subagent.history.empty')) : null,
          rows?.map(row => React.createElement('div', { key: row.childId, style: { borderTop: '1px solid var(--dsh-svc-border)', padding: '10px 0', fontSize: '13px' } },
            React.createElement('strong', null, row.name || row.childId), ' · ', tr(`subagent.dock.${row.status || 'unknown'}`),
            React.createElement('div', { style: { color: 'var(--dsw-alias-label-secondary)' } }, subagentRouteListText([row])))))
      }

      function SubagentSection() {
        const translate = useTranslation()
        const { useState, useEffect } = React
        // 挂载期只读一次缓存作首帧初值：之后的轮询/保存回填不重读。
        const initialRoute = React.useRef(null)
        if (initialRoute.current === null) initialRoute.current = { cached: readSubagentRouteCache() }
        // v1.2：输入框底部累计行独立开关（默认开，存 dsh-service settings，热生效）。
        const features = useFeatures()
        const dockEnabled = features.value.subagentModelsDock !== false
        const [dockError, setDockError] = useState('')
        // v0.39：子代理的设置页左列入口已撤销（维护页内有完整功能），不再有段内入口开关。
        const bootstrap = initialRoute.current.cached
        const [snapshot, setSnapshot] = useState(bootstrap)
        const [mode, setMode] = useState(bootstrap !== null ? bootstrap.mode : 'inherit')
        const [provider, setProvider] = useState(bootstrap !== null ? bootstrap.provider : '')
        const [model, setModel] = useState(bootstrap !== null ? bootstrap.model : '')
        const [loading, setLoading] = useState(true)
        const [saving, setSaving] = useState(false)
        const [savedTick, setSavedTick] = useState(0)
        const [error, setError] = useState('')
        const [reasoningEffort, setReasoningEffort] = useState(bootstrap !== null ? bootstrap.reasoningEffort : '')
        const [fallbacks, setFallbacks] = useState(bootstrap !== null ? bootstrap.fallbacks : [])
        // 独立 Agent 预设（v2.0.9）：'' = 跟随父代；清单来自宿主 agentPresets（旧宿主为空 ⇒ 选择器禁用）。
        const [preset, setPreset] = useState(bootstrap !== null && typeof bootstrap.preset === 'string' ? bootstrap.preset : '')
        // 0.2.2-alpha.2 重设计：运行期失败短名单（provider/model + code + remainingMs），
        // 候选行据此标「临时跳过」，说明下一次派发会自动避开。
        const [recentFailures, setRecentFailures] = useState(Array.isArray(bootstrap?.recentFailures) ? bootstrap.recentFailures : [])
        const [reorderMode, setReorderMode] = useState(false)
        const hintStyle = { color: 'var(--dsw-alias-label-secondary)', fontSize: '13px', margin: '6px 0 0', lineHeight: '20px' }
        const selectStyle = { width: '100%', minWidth: 0, boxSizing: 'border-box', minHeight: '36px', fontSize: '13px', padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', maxWidth: '100%' }

        const load = async () => {
          setLoading(true)
          try {
            const res = await rpcCall('subagent-route', {})
            if (res.ok) {
              setSnapshot(res.value)
              setMode(res.value.mode)
              setFallbacks(Array.isArray(res.value.fallbacks) ? res.value.fallbacks : [])
              // 自定义路由草稿三模式统一回填（宿主 v1.4.12 起草稿保留）：切换模式保存后
              // provider/model/reasoningEffort 仍随快照下发，切回「自定义」无需重新选择。
              if (typeof res.value.provider === 'string') setProvider(res.value.provider)
              if (typeof res.value.model === 'string') setModel(res.value.model)
              setReasoningEffort(typeof res.value.reasoningEffort === 'string' ? res.value.reasoningEffort : '')
              setPreset(typeof res.value.preset === 'string' ? res.value.preset : '')
              setRecentFailures(Array.isArray(res.value.recentFailures) ? res.value.recentFailures : [])
              // 只缓存宿主确认过的状态（保存后同样经 load 回填），下次进入以此为初值。
              writeSubagentRouteCache(res.value)
              setError('')
            } else {
              setError(res.error || 'unknown')
            }
          } catch (_) {
            setError('network')
          } finally {
            setLoading(false)
          }
        }
        useEffect(() => { void load() }, [])

        const models = snapshot !== null && Array.isArray(snapshot.models) ? snapshot.models : []
        // 供应商分组：清单顺序去重；模型下拉随供应商切换。
        const providers = []
        const providerName = {}
        for (const item of models) {
          if (providerName[item.provider] === undefined) {
            providerName[item.provider] = item.providerName
            providers.push(item.provider)
          }
        }
        const modelsFor = (providerId) => models.filter((item) => item.provider === providerId)
        // 精确模型及其 adapter 声明的可选思考等级（host 已裁剪；此处再做防御性过滤/去重）。
        const effortsFor = (modelEntry) => {
          const options = []
          const seenIds = new Set()
          for (const entry of (modelEntry?.reasoning?.efforts ?? [])) {
            if (entry === null || typeof entry !== 'object') continue
            const id = typeof entry.id === 'string' ? entry.id : ''
            if (id === '' || seenIds.has(id)) continue
            seenIds.add(id)
            options.push({ id, name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : id, description: typeof entry.description === 'string' && entry.description !== '' ? entry.description : undefined })
          }
          return options
        }
        // 派生选择（derive, don't synchronize）：provider/model/reasoningEffort state 只存用户意图，
        // 展示与保存一律用派生值——供应商不在清单回落首项、模型不属于当前供应商回落其首项、
        // 等级不被当前模型支持回落「使用默认」。不把派生值写回 state：快照异步回填（切换模式后
        // 草稿恢复）与用户中途改选都不会被过期归一化效果覆盖。
        const effectiveProvider = providers.includes(provider) ? provider : providers[0] ?? ''
        const providerModels = modelsFor(effectiveProvider)
        // 当前精确模型及其 adapter 声明的可选思考等级（host 已裁剪；此处再做防御性过滤/去重）。
        const effectiveModel = providerModels.some((item) => item.id === model) ? model : providerModels[0]?.id ?? ''
        const selectedModel = providerModels.find((item) => item.id === effectiveModel) ?? null
        const effortOptions = effortsFor(selectedModel)
        const effectiveReasoningEffort = effortOptions.some((option) => option.id === reasoningEffort) ? reasoningEffort : ''

        // 回退模型（v1.1）：有序候选列表，custom/follow 共用；上限与宿主常量一致。
        const FALLBACK_MAX = 10
        const clearIncompatibleEffort = (entry, effort) => (
          typeof effort === 'string' && effort !== '' && !effortsFor(entry).some((option) => option.id === effort)
            ? { reasoningEffort: undefined } : {}
        )
        const updateFallback = (index, patch) => {
          setFallbacks((rows) => rows.map((row, i) => {
            if (i !== index) return row
            const next = { ...row, ...patch }
            for (const key of Object.keys(patch)) if (patch[key] === undefined) delete next[key]
            return next
          }))
        }
        const removeFallback = (index) => {
          setFallbacks((rows) => rows.filter((_, i) => i !== index))
        }
        const moveFallback = (index, delta) => {
          setFallbacks((rows) => {
            const target = index + delta
            if (target < 0 || target >= rows.length) return rows
            const next = [...rows]
            const moving = next.splice(index, 1)[0]
            next.splice(target, 0, moving)
            return next
          })
        }
        const addFallback = () => {
          setFallbacks((rows) => {
            if (rows.length >= FALLBACK_MAX) return rows
            const firstProvider = providers[0] ?? ''
            return [...rows, { provider: firstProvider, model: modelsFor(firstProvider)[0]?.id ?? '' }]
          })
        }
        // 排序模式只对 ≥2 条有意义：删到只剩一条时自动退出。
        useEffect(() => {
          if (reorderMode && fallbacks.length < 2) setReorderMode(false)
        }, [fallbacks.length])

        const save = async () => {
          setSaving(true)
          setError('')
          try {
            const withFallbacks = (mode === 'custom' || mode === 'follow') && fallbacks.length > 0 ? { fallbacks } : {}
            const payload = mode === 'custom'
              ? { mode: 'custom', provider: effectiveProvider, model: effectiveModel, ...(effectiveReasoningEffort !== '' ? { reasoningEffort: effectiveReasoningEffort } : {}), ...withFallbacks }
              : { mode, ...withFallbacks }
            // 预设与模式无关：宿主暴露预设清单时总是全量提交（空串 = 跟随父代）；旧宿主
            // （presetSupported:false）不携带该键，保存语义与 v2.0.8 完全一致。
            if (snapshot?.presetSupported === true) payload.preset = preset
            const res = await rpcCall('subagent-route-save', payload)
            if (res.ok) {
              setSavedTick((tick) => tick + 1)
              await load()
            } else {
              setError(res.error || 'unknown')
            }
          } catch (_) {
            setError('network')
          } finally {
            setSaving(false)
          }
        }

        const cardStyle = svcCardStyle()
        const modeButton = (candidate) => React.createElement('button', {
          type: 'button',
          key: candidate,
          'data-testid': 'subagent-mode-' + candidate,
          'aria-pressed': String(mode === candidate),
          disabled: loading || saving,
          onClick: () => { if (mode !== candidate) { setSavedTick(0); setMode(candidate) } },
          style: { flex: '1 1 120px', minHeight: '36px', whiteSpace: 'normal', padding: '6px 8px', border: 0, borderRadius: '7px', fontSize: '13px' },
          className: svcButtonClass('row') + ' dshsvc-btn--segment',
        }, translate('subagent.mode.' + candidate))

        const fallbackRemoveButton = (testId, disabled, onClick, label) => React.createElement('button', {
          type: 'button',
          'data-testid': testId,
          'aria-label': label,
          title: label,
          disabled: loading || disabled || saving,
          onClick,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '30px',
            height: '30px',
            padding: 0,
            borderRadius: '6px',
            border: 0,
            background: 'transparent',
            color: 'var(--dsw-alias-state-error-primary)',
            cursor: disabled || saving ? 'default' : 'pointer',
            opacity: disabled || saving ? 0.55 : 1,
          },
        }, React.createElement('svg', {
          'aria-hidden': true,
          width: 16,
          height: 16,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }, React.createElement('path', { d: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6m4-6v6' })))
        // 排序箭头：仅图标（▲/▼），无文字。
        const fallbackArrowButton = (testId, disabled, onClick, glyph) => React.createElement('button', {
          type: 'button',
          'data-testid': testId,
          'aria-label': translate(glyph === '▲' ? 'subagent.fallback.up' : 'subagent.fallback.down'),
          disabled: loading || disabled || saving,
          onClick,
          style: {
            fontSize: '12px',
            lineHeight: '14px',
            width: '30px',
            height: '30px',
            padding: 0,
            borderRadius: '6px',
            border: '1px solid var(--dsh-svc-border-strong)',
            background: 'transparent',
            color: 'var(--dsh-svc-text)',
            cursor: disabled || saving ? 'default' : 'pointer',
            opacity: disabled || saving ? 0.55 : 1,
          },
        }, glyph)

        const fieldStyle = { display: 'grid', minWidth: 0, gap: '6px', alignContent: 'start' }
        const fieldLabelStyle = { fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' }
        const fieldGrid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,160px),1fr))', gap: '12px', alignItems: 'start' }
        const routeHeading = { margin: 0, fontSize: '16px', fontWeight: 600, lineHeight: '24px' }
        const routeDivider = { marginTop: '18px', paddingTop: '16px', borderTop: '1px solid var(--dsh-svc-border)' }
        const routeSurface = svcSurfaceStyle({ padding: '16px', borderRadius: '12px', background: 'var(--dsh-svc-card-bg)', minWidth: 0, overflowWrap: 'anywhere' })

        // 失败短名单查询：候选行与顶部摘要共用（短名单只影响派发排序，不改变已保存的配置）。
        const recentFailureFor = (candidateProvider, candidateModel) => {
          if (!Array.isArray(recentFailures)) return undefined
          return recentFailures.find((entry) => entry !== null && typeof entry === 'object' && entry.provider === candidateProvider && entry.model === candidateModel)
        }
        const recentFailureMinutes = (entry) => String(Math.max(1, Math.ceil((Number(entry?.remainingMs) || 0) / 60000)))
        const recentFailureLabel = (entry) => translate('subagent.recentFailure.badge', { code: typeof entry?.code === 'string' && entry.code !== '' ? entry.code : 'model-error' })
        const recentFailureSummary = Array.isArray(recentFailures) ? recentFailures.filter((entry) => entry !== null && typeof entry === 'object') : []
        const hostPolicy = snapshot?.hostPolicy
        const fixedModel = hostPolicy?.defaultModel
        const hostStatus = [
          typeof hostPolicy?.canChoose === 'boolean' && translate(hostPolicy.canChoose ? 'subagent.host.on' : 'subagent.host.off'),
          fixedModel === null ? translate('subagent.host.unset') : fixedModel && translate('subagent.host.fixed', { model: fixedModel }),
        ].filter(Boolean).join(' · ')
        const hostConflict = mode !== 'inherit' && !!fixedModel

        return React.createElement('div', { 'data-testid': 'subagent-workspace', style: { ...cardStyle, display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'start' } },
          React.createElement('style', null, '@media(pointer:coarse){[data-testid=subagent-workspace] :is(select,button:not([role=switch])){min-height:44px;min-width:44px}}'),
          React.createElement('section', { 'data-testid': 'subagent-section', style: { ...routeSurface, flex: '2 1 560px' } },
          React.createElement('h3', { style: routeHeading }, translate('subagent.title')),
          React.createElement('p', { style: hintStyle }, translate('subagent.scope')),

          snapshot !== null && snapshot.available === false ? React.createElement('p', { 'data-testid': 'subagent-unavailable', style: { ...hintStyle, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagent.unavailable')) : null,
          // 首帧无缓存（首次安装/换浏览器）：给一行读取提示，避免整页空白像「坏掉了」。
          // 有缓存时首帧就是最终形态，不出现这行。
          loading && snapshot === null ? React.createElement('p', { 'data-testid': 'subagent-loading', style: hintStyle }, translate('subagent.loading')) : null,
          React.createElement('div', { 'data-testid': 'subagent-modes', role: 'group', 'aria-label': translate('subagent.mode.label'), style: { display: 'flex', gap: '4px', marginTop: '12px', flexWrap: 'wrap', padding: '4px', background: 'var(--dsh-svc-raised-bg)', borderRadius: '10px' } },
            SUBAGENT_MODES.map(modeButton)),
          React.createElement('p', { 'data-testid': 'subagent-mode-desc', style: { ...hintStyle, marginTop: '8px' } }, translate('subagent.mode.' + mode + '.desc')),
          React.createElement('div', { 'data-testid': 'subagent-host-policy', style: { ...hintStyle, marginTop: '10px', padding: '10px 12px', background: 'var(--dsh-svc-raised-bg)', borderRadius: '8px', overflowWrap: 'anywhere' } },
            React.createElement('strong', { style: { display: 'block', marginBottom: '4px', color: 'var(--dsw-alias-label-primary)' } }, translate('subagent.host.path')),
            hostStatus && React.createElement('div', { style: { marginBottom: '4px' } }, hostStatus),
            React.createElement('div', null, translate('subagent.host.help')),
            hostConflict ? React.createElement('div', { 'data-testid': 'subagent-host-conflict', role: 'status', style: { color: 'var(--dsw-alias-state-warn-primary)', marginTop: '4px' } }, translate('subagent.host.conflict')) : null,
            mode !== 'inherit' && fixedModel !== null ? React.createElement('div', { style: { marginTop: '4px' } }, translate('subagent.host.setup')) : null),
          mode === 'custom' ? React.createElement('section', { 'data-testid': 'subagent-primary', style: routeDivider },
            React.createElement('h3', { style: { ...routeHeading, marginBottom: '10px' } }, translate('subagent.primary')),
            React.createElement('div', { 'data-testid': 'subagent-custom', style: fieldGrid },
            // 供应商行
            React.createElement('label', { style: fieldStyle },
              React.createElement('span', { style: fieldLabelStyle }, translate('subagent.provider')),
              React.createElement('select', { 'data-testid': 'subagent-provider', value: effectiveProvider, disabled: loading || providers.length === 0 || saving, onChange: (event) => { setSavedTick(0); setProvider(event.target.value) }, style: selectStyle },
                providers.map((id) => React.createElement('option', { key: id, value: id }, providerName[id] ?? id)))),
            // 模型行
            React.createElement('label', { style: fieldStyle },
              React.createElement('span', { style: fieldLabelStyle }, translate('subagent.model')),
              React.createElement('select', { 'data-testid': 'subagent-model', value: effectiveModel, disabled: loading || providerModels.length === 0 || saving, onChange: (event) => { setSavedTick(0); setModel(event.target.value) }, style: selectStyle },
                providerModels.map((item) => React.createElement('option', { key: item.id, value: item.id }, item.name ?? item.id)))),
            // 思考等级行：选模型后出现；无等级信息时给提示。
            effectiveModel !== '' ? React.createElement('label', { 'data-testid': 'subagent-reasoning-row', style: fieldStyle },
              React.createElement('span', { style: fieldLabelStyle }, translate('subagent.reasoningEffort')),
              React.createElement('select', { 'data-testid': 'subagent-reasoning-effort', value: effectiveReasoningEffort, disabled: loading || saving || effortOptions.length === 0, onChange: (event) => { setSavedTick(0); setReasoningEffort(event.target.value) }, style: selectStyle },
                React.createElement('option', { value: '' }, translate('subagent.reasoningEffort.default')),
                ...effortOptions.map((option) => React.createElement('option', { key: option.id, value: option.id, ...(option.description !== undefined ? { title: option.description } : {}) }, option.name))),
              effortOptions.length === 0 ? React.createElement('span', { 'data-testid': 'subagent-reasoning-effort-unavailable', style: { fontSize: '12px', color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagent.reasoningEffort.unavailable')) : null) : null)) : null,
          mode === 'custom' && models.length === 0 && !loading ? React.createElement('p', { 'data-testid': 'subagent-models-empty', style: { ...hintStyle, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagent.modelsEmpty')) : null,
          mode === 'custom' || mode === 'follow' ? React.createElement('div', { 'data-testid': 'subagent-fallback-block', style: routeDivider },
            React.createElement('h3', { style: routeHeading }, translate('subagent.fallback.title')),

            recentFailureSummary.length > 0 ? React.createElement('div', { 'data-testid': 'subagent-recent-failures', style: { marginTop: '8px', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-state-warn-primary)', background: 'rgba(198,128,0,0.10)' } },
              React.createElement('div', { style: { fontSize: '12px', fontWeight: 650, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagent.recentFailure.heading')),
              recentFailureSummary.map((entry, index) => React.createElement('p', { key: index, 'data-testid': 'subagent-recent-failure-' + index, style: { margin: '4px 0 0', fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' } },
                translate('subagent.recentFailure.item', { provider: String(entry.provider ?? ''), model: String(entry.model ?? ''), code: typeof entry.code === 'string' && entry.code !== '' ? entry.code : 'model-error', minutes: recentFailureMinutes(entry) })))) : null,
            fallbacks.length === 0 ? React.createElement('p', { 'data-testid': 'subagent-fallback-empty', style: { ...hintStyle, color: 'var(--dsw-alias-label-secondary)' } }, translate('subagent.fallback.empty')) : null,
            fallbacks.map((fallback, index) => {
              const rowKnownProvider = providers.includes(fallback.provider)
              const rowProviderModels = rowKnownProvider ? modelsFor(fallback.provider) : []
              const rowModelEntry = rowProviderModels.find((item) => item.id === fallback.model) ?? null
              const rowEffortOptions = effortsFor(rowModelEntry)
              const rowEffortIds = rowEffortOptions.map((option) => option.id)
              return React.createElement('div', { key: index, 'data-testid': 'subagent-fallback-row', style: { borderTop: index ? '1px solid var(--dsh-svc-border)' : 0, padding: '12px 0' } },
                // 标题行：序号 + 右侧操作（移除 / 排序箭头）。
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } },
                  React.createElement('span', { style: { fontSize: '13px', fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: 'var(--dsh-svc-tab-active-text)', background: 'var(--dsh-svc-tab-active-bg)', borderRadius: '6px', padding: '3px 8px' } }, translate('subagent.fallback.item', { index: String(index + 1) })),
                  (() => { const rowFailure = recentFailureFor(fallback.provider, fallback.model); return rowFailure === undefined ? null : React.createElement('span', { 'data-testid': 'subagent-fallback-recent-failure-' + index, title: translate('subagent.recentFailure.title', { minutes: recentFailureMinutes(rowFailure) }), style: { fontSize: '12px', padding: '1px 6px', borderRadius: '4px', border: '1px solid var(--dsw-alias-state-warn-primary)', color: 'var(--dsw-alias-state-warn-primary)' } }, recentFailureLabel(rowFailure)) })(),
                  React.createElement('span', { style: { marginLeft: 'auto' } }),
                  fallbackRemoveButton('subagent-fallback-remove-' + index, false, () => { setSavedTick(0); removeFallback(index) }, translate('subagent.fallback.remove')),
                  reorderMode ? fallbackArrowButton('subagent-fallback-up-' + index, index === 0, () => { setSavedTick(0); moveFallback(index, -1) }, '▲') : null,
                  reorderMode ? fallbackArrowButton('subagent-fallback-down-' + index, index === fallbacks.length - 1, () => { setSavedTick(0); moveFallback(index, 1) }, '▼') : null),
                React.createElement('div', { style: fieldGrid },
                React.createElement('label', { style: fieldStyle },
                  React.createElement('span', { style: fieldLabelStyle }, translate('subagent.provider')),
                  React.createElement('select', { 'data-testid': 'subagent-fallback-provider-' + index, value: rowKnownProvider ? fallback.provider : '', disabled: loading || saving, onChange: (event) => { setSavedTick(0); const nextProvider = event.target.value; const nextEntry = modelsFor(nextProvider)[0] ?? null; const nextModel = nextEntry?.id ?? ''; updateFallback(index, { provider: nextProvider, model: nextModel, ...clearIncompatibleEffort(nextEntry, fallback.reasoningEffort) }) }, style: selectStyle },
                    React.createElement('option', { value: '' }, ''),
                    providers.map((id) => React.createElement('option', { key: id, value: id }, providerName[id] ?? id)))),
                // 模型行
                React.createElement('label', { style: fieldStyle },
                  React.createElement('span', { style: fieldLabelStyle }, translate('subagent.model')),
                  React.createElement('select', { 'data-testid': 'subagent-fallback-model-' + index, value: rowProviderModels.some((item) => item.id === fallback.model) ? fallback.model : '', disabled: loading || rowProviderModels.length === 0 || saving, onChange: (event) => { setSavedTick(0); const nextModel = event.target.value; const nextEntry = rowProviderModels.find((item) => item.id === nextModel) ?? null; updateFallback(index, { model: nextModel, ...clearIncompatibleEffort(nextEntry, fallback.reasoningEffort) }) }, style: selectStyle },
                    rowProviderModels.map((item) => React.createElement('option', { key: item.id, value: item.id }, item.name ?? item.id)))),
                // 思考等级行：模型无等级信息时给提示。
                rowEffortOptions.length > 0
                  ? React.createElement('label', { 'data-testid': 'subagent-fallback-reasoning-row', style: fieldStyle },
                    React.createElement('span', { style: fieldLabelStyle }, translate('subagent.reasoningEffort')),
                    React.createElement('select', { 'data-testid': 'subagent-fallback-effort-' + index, value: rowEffortIds.includes(fallback.reasoningEffort) ? fallback.reasoningEffort : '', disabled: loading || saving, onChange: (event) => { setSavedTick(0); updateFallback(index, { reasoningEffort: event.target.value === '' ? undefined : event.target.value }) }, style: selectStyle },
                      React.createElement('option', { value: '' }, translate('subagent.reasoningEffort.default')),
                      ...rowEffortOptions.map((option) => React.createElement('option', { key: option.id, value: option.id, ...(option.description !== undefined ? { title: option.description } : {}) }, option.name))))
                  : React.createElement('span', { 'data-testid': 'subagent-fallback-effort-unavailable-' + index, style: { display: 'inline-block', marginTop: '4px', fontSize: '12px', color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagent.reasoningEffort.unavailable'))))
            }),
            React.createElement('div', { style: { display: 'flex', gap: '10px', marginTop: '8px', flexWrap: 'wrap' } },
              fallbacks.length >= FALLBACK_MAX
              ? React.createElement('p', { 'data-testid': 'subagent-fallback-limit', style: { ...hintStyle, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagent.fallback.limit', { max: String(FALLBACK_MAX) }))
              : React.createElement('button', { type: 'button', 'data-testid': 'subagent-fallback-add', disabled: loading || saving || providers.length === 0, onClick: () => { setSavedTick(0); addFallback() }, className: svcButtonClass('ghost', 'sm'), style: { borderStyle: 'dashed' } }, translate('subagent.fallback.add')),
                  fallbacks.length > 1 ? React.createElement('button', { type: 'button', 'data-testid': 'subagent-fallback-sort', 'aria-pressed': String(reorderMode), disabled: loading || saving, onClick: () => setReorderMode((value) => !value), className: svcButtonClass('row') + ' dshsvc-btn--segment' }, translate(reorderMode ? 'subagent.fallback.sort.done' : 'subagent.fallback.sort')) : null))
              : null,
          // 独立 Agent 预设（v2.0.9）：与模式无关的统一选择；'' = 跟随父代当前预设。
          // 宿主未暴露 agentPresets（旧宿主）时禁用并说明；派生时宿主还会按 provider 能力二次把关。
          React.createElement('label', { 'data-testid': 'subagent-preset-row', style: { ...fieldStyle, ...routeDivider } },
            React.createElement('span', { style: routeHeading }, translate('subagent.preset')),
            React.createElement('select', { 'data-testid': 'subagent-preset', 'aria-label': translate('subagent.preset'), value: preset, disabled: loading || saving || !snapshot?.presetSupported || (snapshot?.presets ?? []).length === 0, onChange: (event) => { setSavedTick(0); setPreset(event.target.value) }, style: selectStyle },
              React.createElement('option', { value: '' }, translate('subagent.preset.inherit')),
              ...(snapshot?.presets ?? []).map((entry) => {
                const id = entry.aliasOf ?? entry.id
                const name = !entry.name && ['chat', 'cordis', 'minimal', 'ptc', 'standard'].includes(id)
                  ? translate('subagent.preset.' + id) : entry.name
                const label = name ? name + ' (' + entry.id + ')' : entry.id
                return React.createElement('option', { key: entry.id, value: entry.id, disabled: !!entry.broken }, label + (entry.hidden ? translate('subagent.preset.hidden') : ''))
              })),
            !snapshot?.presetSupported || (snapshot?.presets ?? []).length === 0 ? React.createElement('span', { 'data-testid': 'subagent-preset-empty', style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, translate('subagent.preset.empty')) : null),
          React.createElement('p', { 'data-testid': 'subagent-preset-desc', style: { ...hintStyle, marginTop: '6px' } }, translate('subagent.preset.desc')),
          error !== '' ? React.createElement('p', { 'data-testid': 'subagent-error', role: 'alert', style: { ...hintStyle, color: 'var(--dsw-alias-state-error-primary)' } }, mapSubagentError(translate, error)) : null,
          savedTick > 0 && error === '' ? React.createElement('p', { 'data-testid': 'subagent-saved', role: 'status', style: { ...hintStyle, color: 'var(--dsw-alias-label-secondary)' } }, '✓ ' + translate('subagent.saved')) : null,
          React.createElement('div', { style: { ...routeDivider, display: 'flex', justifyContent: 'flex-end' } },
            React.createElement('button', { type: 'button', 'data-testid': 'subagent-save', disabled: saving || loading || (mode === 'custom' && (effectiveProvider === '' || effectiveModel === '')), onClick: () => void save(), className: svcButtonClass('primary') }, saving ? translate('subagent.saving') : translate('subagent.save')))),
          React.createElement('div', { 'data-testid': 'subagent-sidebar', style: { flex: '1 1 280px', minWidth: 0, display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: '16px' } },
            React.createElement('aside', { style: routeSurface, 'data-testid': 'subagent-dispatch-rules' },
              React.createElement('h3', { style: routeHeading }, translate('subagent.rules')),
              React.createElement('p', { style: hintStyle }, translate('subagent.hint')),
              mode !== 'inherit' ? React.createElement('p', { style: { ...hintStyle, ...routeDivider } }, translate('subagent.fallback.hint')) : null),
            React.createElement(RouteHistory),
            React.createElement('section', { style: routeSurface },
              // v1.2：输入框下方累计行开关（独立于路由配置，feature 热生效；关闭即隐藏累计行，
              // 对话页不再有其他子代理显示面）。
              React.createElement('div', { 'data-testid': 'subagent-dock-toggle-row', style: { display: 'flex', alignItems: 'center', gap: '10px', justifyContent: 'space-between' } },
                React.createElement('div', { style: { flex: 1, minWidth: 0 } },
                  React.createElement('div', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, translate('subagent.dock.title'))),
                React.createElement(SvcSwitch, {
                  testId: 'subagent-dock-toggle',
                  ariaLabel: translate('subagent.dock.title'),
                  checked: dockEnabled,
                  onClick: () => {
                    setDockError('')
                    featureScope.set('subagentModelsDock', !dockEnabled).catch(() => setDockError('failed'))
                  },
                })),
              dockError !== '' ? React.createElement('p', { role: 'alert', 'data-testid': 'subagent-dock-error', style: { ...hintStyle, color: 'var(--dsw-alias-state-error-primary)' } }, translate('subagent.dock.saveFailed')) : null,
              React.createElement('p', { style: hintStyle }, translate('subagent.instant')))))
      }
      return { SubagentSection }
    }
