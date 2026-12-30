// 客户端半分片：会话级子代理模型（官方模型菜单原生二级面板）。
// 分片不是模块——按 scripts/client-source.mjs 清单拼接成同一个 factory 作用域。
//
// 官方接缝（dsh-client-ui-model-selection 源码核实）：
//  · `conversation.input.model.options`（session/list）：根菜单追加控件；条目必须是
//    role=menuitem 的 button，并用 data-model-menu-pane 指认 pane key。
//  · `conversation.input.model.pane`（session/keyed）：由根条目 openPane({key,title})
//    进入；面板自行设置初始焦点，Escape/Tab/方向键仍由官方 MenuSurface 处理。
//
// 本段只负责浏览器半的展示与配置读写：状态按 sessionId 隔离；宿主是唯一事实源
// （读取 `subagent-session-route`、保存 `subagent-session-route-save`）。
// 一级菜单读取省略 catalog（不加载模型清单）；面板打开后才带 catalog:true 取 models。
// 保存由面板「保存」按钮触发：custom 提交 provider/model/可选 reasoningEffort，
// global/follow 只提交 mode。绝不调用官方 select、不切换主模型、不写全局子代理配置。

function createSubagentSessionModel({ ctx, rpcCall, t, useTranslation, useFeatures }) {
  const { useState, useEffect, useRef } = React
  const PANE_KEY = 'subagent-session-model'
  const OPTION_ATTR = 'data-dshsvc-subagent-session-model'
  const ROW_ATTR = 'data-dshsvc-subagent-session-model-row'
  const PANE_ATTR = 'data-dshsvc-subagent-session-model-pane'
  const MODES = ['global', 'follow', 'custom']
  const h = React.createElement
  let ui = {}
  try { ui = require('@deepseek-ai/dsh-client-ui-primitives') } catch (_) {}
  const MenuGroup = ui.MenuGroup || function LocalMenuGroup({ label, children }) {
    return h('section', { role: 'group', 'data-menu-group': '' }, h('div', { 'data-menu-group-heading': '' }, label), children)
  }
  const Check = ui.IconCheckOutlineRegular || (() => '✓')
  // 宿主结构化错误码 -> 词典键。未知错误仍带原始 message 显示，不吞错。
  const SAVE_ERROR_KEYS = {
    'invalid-model-route': 'subagentSessionModel.saveError.invalid-model-route',
    'invalid-reasoning-effort': 'subagentSessionModel.saveError.invalid-reasoning-effort',
    'invalid-session': 'subagentSessionModel.saveError.invalid-session',
    'session-route-full': 'subagentSessionModel.saveError.session-route-full',
  }

  const validMode = (value) => (MODES.includes(value) ? value : 'global')
  const stringOrNull = (value) => (typeof value === 'string' && value !== '' ? value : null)

  const idleSnapshot = () => ({
    status: 'idle', loaded: false, available: true,
    mode: 'global', provider: null, model: null, reasoningEffort: null,
    models: [], catalogLoaded: false, hostPolicy: null,
    effective: null,
    saving: false, error: null,
  })

  // ── 按 sessionId 隔离的轻量 store：row 与 pane 共享同一份配置快照 ──
  const stores = new Map()
  const storeFor = (sessionId) => {
    let entry = stores.get(sessionId)
    if (entry === undefined) {
      if (stores.size >= 32) {
        for (const [id, old] of stores) {
          if (old.listeners.size || old.snapshot.saving) continue
          stores.delete(id)
          break
        }
      }
      entry = { snapshot: idleSnapshot(), listeners: new Set(), inflightBase: null, inflightCatalog: null, epoch: 0 }
      stores.set(sessionId, entry)
    }
    return entry
  }
  const emit = (entry) => {
    for (const listener of [...entry.listeners]) {
      try { listener() } catch (_) {}
    }
  }
  const patch = (entry, next) => {
    entry.snapshot = Object.assign({}, entry.snapshot, next)
    emit(entry)
  }
  const resetEntry = (entry) => {
    entry.epoch += 1
    entry.inflightBase = null
    entry.inflightCatalog = null
    entry.snapshot = idleSnapshot()
    emit(entry)
  }

  const errorText = (result) => {
    if (result && typeof result.error === 'string' && result.error !== '') return result.error
    if (result && result.error && typeof result.error.message === 'string') return result.error.message
    return 'error'
  }
  const isUnsupported = (result) => result !== null && typeof result === 'object'
    && result.ok === false
    && (result.error === 'unknown-endpoint' || result.error === 'unsupported' || result.error === 'not-found')

  // ── 宿主回包规范化（只接受已知字段，模型清单统一为扁平数组）──
  const normalizeReasoning = (raw) => {
    if (raw === null || typeof raw !== 'object') return null
    const efforts = []
    const seen = new Set()
    if (Array.isArray(raw.efforts)) {
      for (const entry of raw.efforts) {
        if (entry === null || typeof entry !== 'object') continue
        if (typeof entry.id !== 'string' || entry.id === '' || seen.has(entry.id)) continue
        seen.add(entry.id)
        efforts.push({
          id: entry.id,
          name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : entry.id,
          description: typeof entry.description === 'string' ? entry.description : '',
        })
      }
    }
    const defaultEffort = typeof raw.defaultEffort === 'string' && raw.defaultEffort !== '' ? raw.defaultEffort : null
    if (efforts.length === 0 && defaultEffort === null) return null
    return { efforts, defaultEffort }
  }
  const normalizeModels = (raw) => {
    const out = []
    const seen = new Set()
    for (const item of Array.isArray(raw) ? raw : []) {
      if (item === null || typeof item !== 'object') continue
      if (typeof item.provider !== 'string' || item.provider === '') continue
      if (typeof item.id !== 'string' || item.id === '') continue
      const key = item.provider + '\u0000' + item.id
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        provider: item.provider,
        providerName: typeof item.providerName === 'string' && item.providerName !== '' ? item.providerName : item.provider,
        id: item.id,
        name: typeof item.name === 'string' && item.name !== '' ? item.name : item.id,
        reasoning: normalizeReasoning(item.reasoning),
      })
    }
    return out
  }
  const normalizeHostPolicy = (raw) => {
    if (raw === null || typeof raw !== 'object') return null
    const policy = {}
    if (typeof raw.defaultModel === 'string' && raw.defaultModel !== '') policy.defaultModel = raw.defaultModel
    else if (raw.defaultModel === null) policy.defaultModel = null
    if (typeof raw.canChoose === 'boolean') policy.canChoose = raw.canChoose
    return Object.keys(policy).length > 0 ? policy : null
  }
  const readPayload = (value) => {
    if (value === null || typeof value !== 'object') return { available: false }
    if (value.available === false) return { available: false }
    return {
      available: true,
      mode: validMode(value.mode),
      provider: stringOrNull(value.provider),
      model: stringOrNull(value.model),
      reasoningEffort: stringOrNull(value.reasoningEffort),
      effective: value.effective?.provider && value.effective?.model ? value.effective : null,
      hostPolicy: normalizeHostPolicy(value.hostPolicy),
    }
  }

  // 一级菜单只读取基础状态（省略 catalog，models 缺省）；面板另带 catalog:true 拉模型。
  const load = (sessionId, options) => {
    const catalog = options !== undefined && options !== null && options.catalog === true
    const force = options !== undefined && options !== null && options.force === true
    const entry = storeFor(sessionId)
    if (entry.snapshot.saving === true) return Promise.resolve(entry.snapshot)
    if (catalog) {
      if (entry.inflightCatalog !== null) return entry.inflightCatalog
      if (force !== true && entry.snapshot.loaded === true && entry.snapshot.catalogLoaded === true && entry.snapshot.status === 'ready') {
        return Promise.resolve(entry.snapshot)
      }
    } else {
      if (entry.inflightBase !== null) return entry.inflightBase
      if (force !== true && entry.snapshot.loaded === true && entry.snapshot.status === 'ready') {
        return Promise.resolve(entry.snapshot)
      }
    }
    const epoch = entry.epoch
    patch(entry, { status: entry.snapshot.loaded === true ? 'refreshing' : 'loading', error: null })
    let request
    try {
      request = rpcCall('subagent-session-route', catalog ? { sessionId, catalog: true } : { sessionId })
    } catch (error) {
      request = Promise.reject(error)
    }
    const settle = (result) => {
      if (entry.epoch !== epoch) return entry.snapshot
      if (result !== null && typeof result === 'object' && result.ok === true) {
        const next = readPayload(result.value)
        if (next.available !== true) {
          patch(entry, {
            status: 'unavailable', loaded: true, available: false,
            saving: false, error: null,
          })
          return entry.snapshot
        }
        const value = result.value
        const nextPatch = {
          status: 'ready', loaded: true, available: true,
          mode: next.mode, provider: next.provider, model: next.model, reasoningEffort: next.reasoningEffort,
          hostPolicy: next.hostPolicy,
          effective: next.effective,
          saving: false, error: null,
        }
        if (catalog) {
          nextPatch.models = normalizeModels(value.models)
          nextPatch.catalogLoaded = true
        } else if (Array.isArray(value.models)) {
          nextPatch.models = normalizeModels(value.models)
          nextPatch.catalogLoaded = true
        }
        patch(entry, nextPatch)
        return entry.snapshot
      }
      if (isUnsupported(result)) {
        patch(entry, { status: 'unsupported', loaded: true, available: false, saving: false, error: null })
      } else {
        patch(entry, { status: 'error', loaded: true, saving: false, error: errorText(result) })
      }
      return entry.snapshot
    }
    const pending = Promise.resolve(request).then(settle, (error) => settle({ ok: false, error: errorText({ error }) }))
    const slot = catalog ? 'inflightCatalog' : 'inflightBase'
    entry[slot] = pending
    const clear = () => { if (entry[slot] === pending) entry[slot] = null }
    pending.then(clear, clear)
    return pending
  }

  const save = (sessionId, config) => {
    const entry = storeFor(sessionId)
    if (entry.snapshot.saving === true) return Promise.resolve(false)
    const mode = config !== null && typeof config === 'object' && typeof config.mode === 'string' ? config.mode : ''
    const payload = { sessionId, mode }
    if (mode === 'custom') {
      const provider = stringOrNull(config.provider)
      const model = stringOrNull(config.model)
      const reasoningEffort = stringOrNull(config.reasoningEffort)
      if (provider !== null) payload.provider = provider
      if (model !== null) payload.model = model
      if (reasoningEffort !== null) payload.reasoningEffort = reasoningEffort
    }
    const epoch = ++entry.epoch
    entry.inflightBase = null
    entry.inflightCatalog = null
    patch(entry, { saving: true, error: null })
    let request
    try {
      request = rpcCall('subagent-session-route-save', payload)
    } catch (error) {
      request = Promise.reject(error)
    }
    const settle = (result) => {
      if (entry.epoch !== epoch) return false
      if (result !== null && typeof result === 'object' && result.ok === true) {
        const value = result.value !== null && typeof result.value === 'object' ? result.value : {}
        patch(entry, {
          status: 'ready', loaded: true, available: true,
          ...readPayload(value),
          saving: false, error: null,
        })
        return true
      }
      if (isUnsupported(result)) {
        patch(entry, { status: 'unsupported', loaded: true, available: false, saving: false, error: null })
      } else {
        patch(entry, { saving: false, error: errorText(result) })
      }
      return false
    }
    return Promise.resolve(request).then(settle, (error) => settle({ ok: false, error: errorText({ error }) }))
  }

  const useStoreSnapshot = (sessionId) => {
    const [snapshot, setSnapshot] = useState(() => storeFor(sessionId).snapshot)
    useEffect(() => {
      const entry = storeFor(sessionId)
      const listener = () => setSnapshot(entry.snapshot)
      setSnapshot(entry.snapshot)
      entry.listeners.add(listener)
      return () => { entry.listeners.delete(listener) }
    }, [sessionId])
    return snapshot
  }

  // 子代理会话不提供入口（与官方 agent-team / main-model-fallback 同一判据）。
  const useSubagentSession = (props) => {
    const useSession = props !== null && typeof props === 'object' && typeof props.useSession === 'function' ? props.useSession : null
    const useSessions = props !== null && typeof props === 'object' && typeof props.useSessions === 'function' ? props.useSessions : null
    const addressed = useSession !== null
      ? useSession((snapshot) => snapshot !== null && snapshot !== undefined && snapshot.subagent !== null && snapshot.subagent !== undefined)
      : false
    const listed = useSessions !== null
      ? useSessions((state) => {
        const row = state !== null && state !== undefined && state.byId ? state.byId[props.sessionId] : null
        return row !== null && row !== undefined && row.origin === 'subagent'
      })
      : false
    return addressed === true || listed === true
  }

  // ── 扁平模型清单的查询/过滤/分组纯函数 ──
  const normalizeSearch = (value) => (typeof value === 'string' ? value.normalize('NFKC').toLowerCase() : '')
  const modelMatchRank = (model, needle) => {
    if (needle === '') return 0
    const rank = (text) => {
      const value = normalizeSearch(text)
      if (value.startsWith(needle)) return 0
      if (value.includes(needle)) return 1
      let index = 0
      for (const char of value) {
        if (needle.startsWith(char, index) && (index += char.length) === needle.length) return 2
      }
      return Number.POSITIVE_INFINITY
    }
    return Math.min(
      rank(model.name), rank(model.id), rank(model.providerName), rank(model.provider),
    )
  }
  const filterModels = (models, query) => {
    const needle = normalizeSearch(query).trim()
    const out = []
    for (let index = 0; index < models.length; index += 1) {
      const model = models[index]
      const rank = modelMatchRank(model, needle)
      if (Number.isFinite(rank)) out.push({ model, rank, index })
    }
    out.sort((left, right) => left.rank - right.rank || left.index - right.index)
    return out.map(({ model }) => model)
  }
  const providerDisplayName = (translate, id, fallback) => {
    if (id === 'deepseek-account') return translate('subagentSessionModel.provider.account')
    if (typeof fallback === 'string' && fallback !== '') return fallback
    return typeof id === 'string' && id !== '' ? id : ''
  }
  const groupModels = (models, translate) => {
    const groups = new Map()
    for (const model of models) {
      let group = groups.get(model.provider)
      if (group === undefined) {
        group = { id: model.provider, name: providerDisplayName(translate, model.provider, model.providerName), models: [] }
        groups.set(model.provider, group)
      }
      group.models.push(model)
    }
    return [...groups.values()]
  }
  const findModel = (models, provider, model) => {
    if (typeof provider !== 'string' || typeof model !== 'string') return null
    for (const entry of models) {
      if (entry.provider === provider && entry.id === model) return entry
    }
    return null
  }
  const findProviderName = (models, provider) => {
    if (typeof provider !== 'string') return ''
    for (const entry of models) {
      if (entry.provider === provider) return entry.providerName
    }
    return ''
  }
  const modelLabel = (model) => (typeof model.name === 'string' && model.name !== '' ? model.name : model.id)
  const effortMetaOf = (model) => {
    const reasoning = model !== null && model !== undefined && typeof model === 'object' ? model.reasoning : null
    if (reasoning === null || typeof reasoning !== 'object') return { efforts: [], defaultEffort: null }
    return {
      efforts: Array.isArray(reasoning.efforts) ? reasoning.efforts : [],
      defaultEffort: typeof reasoning.defaultEffort === 'string' && reasoning.defaultEffort !== '' ? reasoning.defaultEffort : null,
    }
  }

  const Chevron = () => React.createElement('svg', {
    xmlns: 'http://www.w3.org/2000/svg',
    width: 12,
    height: 12,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2.4,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': 'true',
    style: { flex: 'none', display: 'block', color: 'var(--dsw-alias-label-tertiary)' },
  }, React.createElement('path', { d: 'M9 6l6 6-6 6' }))

  const optionStyle = (disabled) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    boxSizing: 'border-box',
    width: '100%',
    height: '34px',
    padding: '0 8px',
    border: 0,
    borderRadius: 'var(--dsw-radius-md)',
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'inherit',
    fontSize: '13px',
    fontWeight: 400,
    lineHeight: '20px',
    textAlign: 'start',
    cursor: disabled === true ? 'default' : 'pointer',
    opacity: disabled === true ? 0.5 : 1,
  })
  const labelStyle = { flex: '1', minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }
  const stateStyle = { ...labelStyle, flex: '0 1 auto', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' }
  const cardRowStyle = { ...optionStyle(), background: 'var(--dsw-alias-bg-layer-2)' }
  const hintStyle = { margin: 0, color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', lineHeight: '18px', overflowWrap: 'anywhere' }
  const errorStyle = { margin: 0, padding: '4px 8px', color: 'var(--dsw-alias-state-error-primary)', fontSize: '12px', lineHeight: '18px', overflowWrap: 'anywhere' }
  const linkButtonStyle = { alignSelf: 'flex-start', margin: '0 2px', padding: '2px 8px', minHeight: '26px', border: 0, borderRadius: 'var(--dsw-radius-md)', background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: '12px', cursor: 'pointer' }
  const policyStyle = { display: 'grid', gap: '4px', padding: '8px 10px', borderRadius: 'var(--dsw-radius-md)', border: '1px solid var(--dsh-svc-border, var(--dsw-alias-border-l2, #d9dce1))', background: 'var(--dsw-alias-bg-layer-2)' }
  const modeGroupStyle = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '4px' }
  const modeButtonStyle = (active, disabled) => ({
    ...optionStyle(disabled), height: 'auto', padding: '7px 8px', gap: '7px',
    whiteSpace: 'normal', textAlign: 'start',
    background: active ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
  })
  const saveButtonStyle = (disabled) => ({
    alignSelf: 'flex-end',
    height: '32px',
    padding: '0 12px',
    border: 0,
    borderRadius: 'var(--dsw-radius-md)',
    background: disabled === true ? 'var(--dsw-alias-interactive-bg-hover)' : 'var(--dsw-alias-button-primary-fill, var(--dsh-svc-brand))',
    color: disabled === true ? 'var(--dsw-alias-label-tertiary)' : 'var(--dsh-svc-brand-text, var(--dsw-alias-label-primary-foreground, #ffffff))',
    fontFamily: 'inherit',
    fontSize: '12px',
    fontWeight: 600,
    cursor: disabled === true ? 'default' : 'pointer',
    opacity: disabled === true ? 0.6 : 1,
  })

  function SubagentSessionOption(props) {
    const translate = useTranslation()
    const features = useFeatures()
    const enabled = features.value.subagentRoute !== false
    const sessionId = props !== null && typeof props === 'object' && typeof props.sessionId === 'string' ? props.sessionId : ''
    const snapshot = useStoreSnapshot(sessionId)
    const subagent = useSubagentSession(props)
    const openPane = props !== null && typeof props === 'object' && typeof props.openPane === 'function' ? props.openPane : null
    const canRender = openPane !== null && sessionId !== ''
    const firstLoad = useRef(true)
    useEffect(() => {
      if (enabled !== true || canRender !== true || subagent === true) return undefined
      if (firstLoad.current === true) {
        firstLoad.current = false
        load(sessionId, { force: true })
        return undefined
      }
      if (snapshot.status === 'idle') load(sessionId)
      return undefined
    }, [enabled, canRender, subagent, sessionId, snapshot.status])
    if (enabled !== true || canRender !== true || subagent === true) return null
    if (snapshot.status === 'unsupported') return null
    const disabled = snapshot.status === 'loading' || snapshot.saving === true
      || (props !== null && typeof props === 'object' && props.locked === true)
    const known = snapshot.status === 'ready' || snapshot.status === 'refreshing'
    const failed = snapshot.status === 'unavailable' || snapshot.status === 'error'
    let stateText = null
    let stateTitle = null
    if (known) {
      const effective = snapshot.effective
      if (effective) {
        const entry = findModel(snapshot.models, effective.provider, effective.model)
        stateText = entry ? modelLabel(entry) : effective.model
        stateTitle = translate('subagentSessionModel.preview', { route: effective.provider + '/' + effective.model })
      } else if (snapshot.mode === 'global') stateText = translate('subagentSessionModel.state.global')
      else if (snapshot.mode === 'follow') stateText = translate('subagentSessionModel.state.follow')
      else {
        const entry = findModel(snapshot.models, snapshot.provider, snapshot.model)
        stateText = entry !== null ? modelLabel(entry) : (snapshot.model !== null ? snapshot.model : translate('subagentSessionModel.model.choose'))
      }
    } else if (failed) {
      stateText = translate('subagentSessionModel.state.unavailable')
    }
    return React.createElement('button', {
      type: 'button',
      role: 'menuitem',
      [OPTION_ATTR]: '',
      'data-testid': 'subagent-session-model-option',
      'data-model-menu-pane': PANE_KEY,
      'data-state': snapshot.status,
      'data-mode': snapshot.mode,
      'aria-busy': snapshot.status === 'loading' ? 'true' : undefined,
      disabled,
      onClick: () => {
        if (disabled) return
        // 目录只在展开时刷新，不能把已经移除的模型永久留在菜单。
        patch(storeFor(sessionId), { catalogLoaded: false })
        openPane({ key: PANE_KEY, title: translate('subagentSessionModel.label') })
      },
      style: optionStyle(disabled),
    }, [
      React.createElement('span', { key: 'label', style: { ...labelStyle, flex: '1 0 auto' } }, translate('subagentSessionModel.label')),
      stateText !== null ? React.createElement('span', { key: 'state', style: stateStyle, title: stateTitle ?? stateText }, stateText) : null,
      React.createElement('span', { key: 'chevron', style: { display: 'flex', flex: 'none' } }, React.createElement(Chevron, null)),
    ])
  }

  function SubagentSessionPane(props) {
    const translate = useTranslation()
    const features = useFeatures()
    const enabled = features.value.subagentRoute !== false
    const sessionId = props !== null && typeof props === 'object' && typeof props.sessionId === 'string' ? props.sessionId : ''
    const snapshot = useStoreSnapshot(sessionId)
    const subagent = useSubagentSession(props)
    const canRender = sessionId !== ''
    const locked = props !== null && typeof props === 'object' && props.locked === true

    const [draftMode, setDraftMode] = useState('global')
    const [draftProvider, setDraftProvider] = useState(null)
    const [draftModel, setDraftModel] = useState(null)
    const [draftEffort, setDraftEffort] = useState(null)
    const [query, setQuery] = useState('')
    const [picker, setPicker] = useState(false)
    const [choosingMode, setChoosingMode] = useState(false)
    const [expanded, setExpanded] = useState(false)
    const [saved, setSaved] = useState(false)
    const seededFor = useRef(null)
    const searchRef = useRef(null)
    const resultsRef = useRef(null)
    const customRef = useRef(null)
    const summaryRef = useRef(null)
    const effortToggleRef = useRef(null)
    const restoreFocus = useRef(false)

    // 面板打开时补拉模型清单（catalog:true）；错误状态不自动重试，由重试按钮强制刷新。
    useEffect(() => {
      if (enabled !== true || canRender !== true || subagent === true) return undefined
      if (snapshot.status === 'idle') {
        load(sessionId, { catalog: true })
        return undefined
      }
      if (snapshot.status === 'ready' && snapshot.catalogLoaded !== true && snapshot.saving !== true) {
        load(sessionId, { catalog: true })
      }
      return undefined
    }, [enabled, canRender, subagent, sessionId, snapshot.status, snapshot.catalogLoaded, snapshot.saving])

    // 草稿只在首次拿到会话快照时回填（会话切换或连接重置后重新回填），异步刷新不覆盖用户选择。
    useEffect(() => {
      if (snapshot.status === 'idle') {
        seededFor.current = null
        return
      }
      if (snapshot.status !== 'ready' && snapshot.status !== 'refreshing') return
      if (seededFor.current === sessionId) return
      setDraftMode(snapshot.mode)
      setDraftProvider(snapshot.provider)
      setDraftModel(snapshot.model)
      setDraftEffort(snapshot.reasoningEffort)
      setQuery('')
      setPicker(false)
      setChoosingMode(false)
      setExpanded(false)
      setSaved(false)
      seededFor.current = sessionId
    }, [sessionId, snapshot.status, snapshot.mode, snapshot.provider, snapshot.model, snapshot.reasoningEffort])

    useEffect(() => {
      if (enabled !== true || canRender !== true || subagent === true) return undefined
      if (picker && !(typeof ui.isMobileDevice === 'function' && ui.isMobileDevice())) searchRef.current?.focus?.()
      if (!picker && restoreFocus.current === true) {
        restoreFocus.current = false
        ;(summaryRef.current ?? customRef.current)?.focus?.()
      }
      return undefined
    }, [picker, enabled, canRender, subagent])

    useEffect(() => {
      if (enabled !== true || canRender !== true || subagent === true) return undefined
      if (picker && resultsRef.current && typeof ui.observeStickyMenuGroups === 'function') {
        return ui.observeStickyMenuGroups(resultsRef.current)
      }
      return undefined
    }, [picker, enabled, canRender, subagent, snapshot.models, query])

    if (enabled !== true || canRender !== true || subagent === true) return null
    if (snapshot.status === 'unsupported') return null

    const iconsEnabled = features.value.modelProviderIcons !== false
    const providerIcon = (id, name) => (iconsEnabled ? modelIconNode(name, 13) || modelIconNode(id, 13) : null)
    const busy = snapshot.saving === true || locked === true
    const loading = snapshot.status === 'idle' || snapshot.status === 'loading'
    const loadFailed = snapshot.status === 'error'
    const unavailable = snapshot.status === 'unavailable' || snapshot.available === false
    const ready = !loading && !loadFailed && !unavailable
    const seeded = seededFor.current === sessionId
    const viewMode = validMode(seeded ? draftMode : snapshot.mode)
    const viewProvider = seeded ? draftProvider : snapshot.provider
    const viewModel = seeded ? draftModel : snapshot.model
    const viewEffort = seeded ? draftEffort : snapshot.reasoningEffort
    const models = snapshot.models
    const catalogLoaded = snapshot.catalogLoaded === true
    const catalogLoading = catalogLoaded !== true
    const selectedModel = findModel(models, viewProvider, viewModel)
    const selectedProviderName = providerDisplayName(translate, viewProvider, findProviderName(models, viewProvider))
    const effortMeta = selectedModel !== null ? effortMetaOf(selectedModel) : { efforts: [], defaultEffort: null }
    const effortEfforts = effortMeta.efforts
    const defaultEffort = effortMeta.defaultEffort
    const explicitEffort = viewEffort !== null && effortEfforts.some((level) => level.id === viewEffort) ? viewEffort : null
    const filteredModels = filterModels(models, query)
    const filteredGroups = groupModels(filteredModels, translate)
    const saveErrorText = (message) => {
      const key = SAVE_ERROR_KEYS[message]
      if (typeof key === 'string') return translate(key)
      return translate('subagentSessionModel.saveError', { message })
    }

    const selectMode = (mode) => {
      if (busy || loading) return
      setChoosingMode(false)
      if (mode === 'custom') {
        if (viewMode === 'custom') return
        setQuery('')
        setPicker(true)
        return
      }
      if (mode === viewMode) return
      setDraftMode(mode)
      setSaved(false)
      setExpanded(false)
    }
    const closePicker = () => {
      restoreFocus.current = true
      setPicker(false)
    }
    const selectModel = (provider, modelId) => {
      if (busy) return
      setChoosingMode(false)
      setDraftMode('custom')
      setDraftProvider(provider)
      setDraftModel(modelId)
      if (provider !== viewProvider || modelId !== viewModel) setDraftEffort(null)
      setSaved(false)
      setExpanded(false)
      closePicker()
    }
    const selectEffort = (levelId) => {
      if (busy) return
      const next = levelId === '' || levelId === defaultEffort ? null : levelId
      setDraftEffort(next)
      setSaved(false)
      setExpanded(false)
      effortToggleRef.current?.focus?.()
    }
    const draftMissing = viewMode === 'custom' && (!catalogLoaded || selectedModel === null)
    const changed = viewMode !== snapshot.mode || (viewMode === 'custom' && (
      viewProvider !== snapshot.provider || viewModel !== snapshot.model || viewEffort !== snapshot.reasoningEffort))
    const canSave = ready && !busy && !draftMissing && changed
    const handleSave = async (event) => {
      if (canSave !== true) return
      event?.currentTarget?.focus?.({ preventScroll: true })
      const config = { mode: viewMode }
      if (viewMode === 'custom') {
        config.provider = viewProvider
        config.model = viewModel
        if (explicitEffort !== null) config.reasoningEffort = explicitEffort
      }
      setSaved(false)
      const ok = await save(sessionId, config)
      if (ok === true) setSaved(true)
    }

    let pickerNode = null
    if (ready && picker) {
      const showEmpty = catalogLoaded && filteredGroups.length === 0
      pickerNode = h('div', { key: 'picker', 'data-testid': 'subagent-session-model-picker', className: 'dshsvc-ssm-picker' },
        h('div', { className: 'dshsvc-ssm-search', 'data-query': query !== '' ? '' : undefined },
          h(ui.Input || 'input', {
            ref: searchRef, type: 'text', role: 'searchbox',
            'data-testid': 'subagent-session-model-search',
            'aria-label': translate('subagentSessionModel.search.placeholder'),
            'aria-controls': 'dshsvc-ssm-model-results',
            placeholder: translate('subagentSessionModel.search.placeholder'),
            value: query, readOnly: busy,
            onChange: (event) => setQuery(event.target.value),
          }),
          query !== '' && h('button', {
            type: 'button', className: 'dshsvc-ssm-clear', 'data-testid': 'subagent-session-model-search-clear',
            'aria-label': translate('subagentSessionModel.search.clear'), disabled: busy,
            onClick: () => { setQuery(''); searchRef.current?.focus?.() },
          }, ui.IconCloseFillRegular ? h(ui.IconCloseFillRegular) : '×')),
        catalogLoading && h('p', { role: 'status', style: hintStyle }, translate('subagentSessionModel.model.loading')),
        showEmpty && h('p', { role: 'status', style: hintStyle }, translate(query.trim() ? 'subagentSessionModel.search.empty' : 'subagentSessionModel.model.empty')),
        h('div', {
          ref: resultsRef, id: 'dshsvc-ssm-model-results', role: 'menu', className: 'scrollable dshsvc-ssm-results',
          hidden: filteredGroups.length === 0, 'aria-label': translate('subagentSessionModel.model.label'),
          'aria-busy': snapshot.saving, 'data-testid': 'subagent-session-model-results',
        }, filteredGroups.map((group) => h(MenuGroup, {
          key: group.id,
          label: h('span', { className: 'dshsvc-ssm-provider', 'data-testid': 'subagent-session-model-group' }, providerIcon(group.id, group.name), group.name),
        }, group.models.map((model) => {
          const selected = viewProvider === group.id && viewModel === model.id
          return h('button', {
            key: model.id, type: 'button', role: 'menuitemradio', 'aria-checked': selected ? 'true' : 'false',
            'data-testid': 'subagent-session-model-model-option', 'data-provider-id': group.id, 'data-model-id': model.id,
            [ROW_ATTR]: '', disabled: busy || catalogLoading, 'aria-disabled': snapshot.saving || undefined, title: modelLabel(model),
            onClick: () => selectModel(group.id, model.id), style: optionStyle(busy || catalogLoading),
          }, h('span', { style: labelStyle }, modelLabel(model)), h('span', { className: 'dshsvc-ssm-check', 'aria-hidden': true }, selected && h(Check)))
        })))),
        h('button', {
          type: 'button', role: 'menuitem', [ROW_ATTR]: '', style: { ...optionStyle(busy), flex: 'none' }, disabled: busy,
          'data-testid': 'subagent-session-model-picker-back', onClick: closePicker,
        }, translate('subagentSessionModel.model.back')))
    }

    const body = []
    if (loading) {
      body.push(h('p', { key: 'loading', 'data-testid': 'subagent-session-model-loading', role: 'status', style: hintStyle }, translate('subagentSessionModel.loading')))
    } else if (loadFailed) {
      body.push(h('p', { key: 'load-error', 'data-testid': 'subagent-session-model-error', role: 'alert', style: errorStyle }, translate('subagentSessionModel.loadError')))
      body.push(h('button', {
        key: 'retry', type: 'button', role: 'menuitem', 'data-testid': 'subagent-session-model-retry',
        onClick: () => { load(sessionId, { catalog: true, force: true }) }, style: linkButtonStyle,
      }, translate('subagentSessionModel.retry')))
    } else if (unavailable) {
      body.push(h('p', { key: 'unavailable', 'data-testid': 'subagent-session-model-unavailable', role: 'status', style: hintStyle }, translate('subagentSessionModel.unavailable')))
      body.push(h('button', {
        key: 'retry', type: 'button', role: 'menuitem', 'data-testid': 'subagent-session-model-retry',
        onClick: () => { load(sessionId, { catalog: true, force: true }) }, style: linkButtonStyle,
      }, translate('subagentSessionModel.retry')))
    } else if (pickerNode !== null) {
      body.push(pickerNode)
    } else if (ready) {
      if (typeof snapshot.error === 'string' && snapshot.error !== '') {
        body.push(h('p', { key: 'save-error', 'data-testid': 'subagent-session-model-error', role: 'alert', style: errorStyle }, saveErrorText(snapshot.error)))
      }
      const customView = viewMode === 'custom' && !choosingMode
      if (customView && !expanded) {
        body.push(h('button', {
          key: 'change-mode', type: 'button', role: 'menuitem', [ROW_ATTR]: '',
          'data-testid': 'subagent-session-model-change-mode', disabled: busy,
          onClick: () => { setExpanded(false); setChoosingMode(true) },
          style: { ...optionStyle(busy), height: '28px' },
        }, h('span', { style: labelStyle }, translate('subagentSessionModel.mode.custom')),
        h('span', { style: hintStyle }, translate('subagentSessionModel.changeMode')), h(Chevron)))
      } else if (!customView) {
        body.push(h('div', { key: 'scope', style: { padding: '2px 8px' } },
          h('strong', { style: { fontSize: '13px' } }, translate('subagentSessionModel.mode.label')),
          h('p', { style: hintStyle }, translate('subagentSessionModel.scope'))))
        body.push(h('div', { key: 'modes', 'data-testid': 'subagent-session-model-modes', role: 'group', 'aria-label': translate('subagentSessionModel.mode.label'), style: modeGroupStyle },
          MODES.map((mode) => {
            const active = viewMode === mode
            return h('button', {
              ref: mode === 'custom' ? customRef : undefined,
              key: mode, type: 'button', role: 'menuitemradio', 'aria-checked': active ? 'true' : 'false',
              'data-testid': 'subagent-session-model-mode-' + mode, [ROW_ATTR]: '',
              disabled: busy || loading, 'aria-disabled': snapshot.saving || undefined,
              onClick: () => selectMode(mode), style: modeButtonStyle(active, busy || loading),
            }, h('span', { 'aria-hidden': true, className: 'dshsvc-ssm-check' }, active && h(Check)),
            h('span', { style: { flex: 1, minWidth: 0 } },
              h('span', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 600 } },
                translate('subagentSessionModel.mode.' + mode),
                mode === snapshot.mode && h('span', { style: { ...hintStyle, fontWeight: 400 } }, translate('subagentSessionModel.current'))),
              h('span', { style: { ...hintStyle, display: 'block' } }, translate('subagentSessionModel.mode.' + mode + '.desc'))),
            mode === 'custom' && h(Chevron))
          })))
      }

      const fixedModel = snapshot.hostPolicy !== null && typeof snapshot.hostPolicy.defaultModel === 'string' && snapshot.hostPolicy.defaultModel !== ''
        ? snapshot.hostPolicy.defaultModel
        : null
      if (fixedModel !== null && !expanded) {
        body.push(h('div', { key: 'host-policy', 'data-testid': 'subagent-session-model-host-policy', style: policyStyle },
          h('p', { style: { ...hintStyle, color: 'var(--dsw-alias-label-primary)' } }, translate('subagentSessionModel.host.fixed', { model: fixedModel })),
          viewMode !== 'global' ? h('p', { 'data-testid': 'subagent-session-model-host-conflict', role: 'status', style: { ...hintStyle, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagentSessionModel.host.conflict')) : null))
      }

      if (customView) {
        const selectedName = selectedModel !== null ? modelLabel(selectedModel) : viewModel
        const summaryTitle = selectedName !== null && selectedName !== undefined && selectedName !== ''
          ? selectedName + (selectedProviderName !== '' ? ' · ' + selectedProviderName : '')
          : translate('subagentSessionModel.model.choose')
        const customChildren = [
          h('button', {
            key: 'model-summary', ref: summaryRef, type: 'button', role: 'menuitem', [ROW_ATTR]: '',
            'data-testid': 'subagent-session-model-summary', disabled: busy,
            onClick: () => { if (!busy) { setQuery(''); setExpanded(false); setPicker(true) } },
            title: summaryTitle,
            style: { ...cardRowStyle, height: 'auto', minHeight: '42px', paddingBlock: '4px', opacity: busy ? 0.5 : 1, cursor: busy ? 'default' : 'pointer' },
          }, h('span', { style: { ...labelStyle, whiteSpace: 'normal', display: 'flex', flexDirection: 'column', gap: '2px' } },
            h('span', { style: hintStyle }, translate('subagentSessionModel.model.label')),
            h('span', { className: 'dshsvc-ssm-provider' },
              selectedName ? providerIcon(viewProvider, selectedProviderName) : null,
              h('span', { style: { ...labelStyle, fontWeight: 600 } }, selectedName || translate('subagentSessionModel.model.choose'))),
            selectedProviderName && h('span', { style: { ...hintStyle, overflowWrap: 'anywhere' } }, selectedProviderName)),
          h(Chevron)),
        ]
        if (catalogLoaded && snapshot.models.length === 0) {
          customChildren.push(h('p', { key: 'models-empty', 'data-testid': 'subagent-session-model-models-empty', style: { ...hintStyle, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagentSessionModel.model.empty')))
        }
        if (catalogLoaded && selectedModel === null && viewProvider !== null && viewModel !== null) {
          customChildren.push(h('p', { key: 'model-missing', 'data-testid': 'subagent-session-model-model-missing', style: hintStyle }, translate('subagentSessionModel.model.missing')))
        }
        if (selectedModel !== null && effortEfforts.length > 0) {
          const hasDefaultLevel = defaultEffort !== null && effortEfforts.some((level) => level.id === defaultEffort)
          const defaultName = defaultEffort !== null
            ? (effortEfforts.find((level) => level.id === defaultEffort)?.name ?? defaultEffort)
            : null
          const levels = hasDefaultLevel
            ? effortEfforts
            : [{ id: '', name: defaultName !== null ? translate('subagentSessionModel.effort.defaultWith', { name: defaultName }) : translate('subagentSessionModel.effort.default'), description: '' }, ...effortEfforts]
          const effectiveEffort = explicitEffort !== null ? explicitEffort : defaultEffort
          let effortLabel = translate('subagentSessionModel.effort.default')
          if (explicitEffort !== null) {
            const level = effortEfforts.find((item) => item.id === explicitEffort)
            effortLabel = level !== undefined ? level.name : explicitEffort
          } else if (defaultName !== null) {
            effortLabel = translate('subagentSessionModel.effort.defaultWith', { name: defaultName })
          }
          customChildren.push(h('div', {
            key: 'effort', 'data-testid': 'subagent-session-model-effort-section', 'data-model-id': viewModel,
            style: { display: 'flex', flexDirection: 'column', minWidth: 0 },
          },
            h('button', {
              ref: effortToggleRef, type: 'button', role: 'menuitem', [ROW_ATTR]: '', disabled: busy,
              'aria-disabled': snapshot.saving || undefined, 'aria-expanded': expanded,
              'data-testid': 'subagent-session-model-effort-toggle',
              onClick: () => { if (!busy) setExpanded(!expanded) },
              style: { ...cardRowStyle, opacity: busy ? 0.5 : 1, cursor: busy ? 'default' : 'pointer' },
            },
            h('span', { style: labelStyle }, translate('subagentSessionModel.effort.label')),
            h('span', { style: { ...labelStyle, flex: '0 1 auto', color: 'var(--dsw-alias-label-secondary)' }, title: effortLabel }, effortLabel),
            h('span', { style: { display: 'flex', transform: 'rotate(' + (expanded ? -90 : 90) + 'deg)' } }, h(Chevron))),
            expanded && h('div', { role: 'group', 'aria-label': translate('subagentSessionModel.effort.label'), style: { paddingInlineStart: '8px', maxHeight: 'min(204px, 37vh)', overflowY: 'auto', overscrollBehavior: 'contain' } },
              levels.map((level) => {
                const checked = level.id === effectiveEffort || (level.id === '' && explicitEffort === null)
                const name = level.id !== '' && level.id === defaultEffort
                  ? translate('subagentSessionModel.effort.defaultWith', { name: level.name })
                  : level.name
                return h('button', {
                  key: level.id !== '' ? level.id : 'default', type: 'button', role: 'menuitemradio', 'aria-checked': checked ? 'true' : 'false',
                  'data-testid': 'subagent-session-model-effort-option', 'data-effort-id': level.id, [ROW_ATTR]: '',
                  disabled: busy, 'aria-disabled': snapshot.saving || undefined, title: level.description || name,
                  onClick: () => selectEffort(level.id), style: optionStyle(busy),
                }, h('span', { style: labelStyle }, name), checked && h(Check))
              }))))
        } else if (selectedModel !== null && catalogLoaded) {
          customChildren.push(h('p', { key: 'effort-unsupported', 'data-testid': 'subagent-session-model-effort-unsupported', style: { ...hintStyle, paddingInline: '8px' } }, translate('subagentSessionModel.effort.unsupported')))
        }
        body.push(h('div', { key: 'custom', 'data-testid': 'subagent-session-model-custom', style: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 } }, customChildren))
      }

      if (!expanded && !choosingMode && (changed || saved || snapshot.saving)) body.push(h('div', { key: 'actions', style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px', marginTop: '2px' } },
        changed && !snapshot.saving && h('span', { key: 'pending', role: 'status', style: hintStyle }, translate('subagentSessionModel.pending')),
        saved && h('span', { key: 'saved', 'data-testid': 'subagent-session-model-saved', role: 'status', style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, translate('subagentSessionModel.saved')),
        h('button', {
          key: 'save', type: 'button', role: 'menuitem', 'data-testid': 'subagent-session-model-save',
          // 暂存期间保留焦点，让官方菜单仍能收到 Escape；handleSave 拦截重复提交。
          disabled: locked || draftMissing, 'aria-disabled': !canSave,
          onClick: handleSave, style: saveButtonStyle(!canSave),
        }, snapshot.saving === true ? translate('subagentSessionModel.saving') : translate('subagentSessionModel.save'))))
    }

    return h('div', {
      [PANE_ATTR]: '',
      'data-testid': 'subagent-session-model-pane',
      'data-mode': viewMode,
      role: 'group',
      'aria-label': translate('subagentSessionModel.label'),
      style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0, minHeight: 0, padding: '2px 0 4px' },
    }, body)
  }

  function MenuOption(props) {
    const key = props !== null && typeof props === 'object' ? props.sessionId : undefined
    return h(SubagentSessionOption, Object.assign({}, props || {}, { key }))
  }

  function MenuPane(props) {
    const key = props !== null && typeof props === 'object' ? props.sessionId : undefined
    return h(SubagentSessionPane, Object.assign({}, props || {}, { key }))
  }

  const start = () => {
    const disposers = []
    if (typeof document !== 'undefined' && document !== null && document.head) {
      const styleTag = document.createElement('style')
      styleTag.dataset.plugin = '@gehennawu/dsh-service'
      styleTag.dataset.pluginCss = '@gehennawu/dsh-service/subagent-session-model.css'
      styleTag.textContent = [
        '[' + OPTION_ATTR + ']:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
        '[' + OPTION_ATTR + ']:focus-visible{outline:none;background:var(--dsw-alias-interactive-bg-hover)}',
        '[' + ROW_ATTR + ']:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)!important}',
        '[' + ROW_ATTR + ']:focus-visible{outline:none;background:var(--dsw-alias-interactive-bg-hover)!important}',
        '[data-model-menu]:has(.dshsvc-ssm-picker){width:min(300px,calc(100vw - 24px))}',
        '[data-model-menu] > .scrollable:has(.dshsvc-ssm-picker){display:flex;flex-direction:column;overflow:hidden}',
        '.dshsvc-ssm-picker{display:flex;flex-direction:column;min-height:0;min-width:0}',
        '.dshsvc-ssm-search{position:relative;flex:none;margin:2px 0 3px}',
        '.dshsvc-ssm-search > :first-child{box-sizing:border-box;width:100%;height:auto;padding:5px 7px;border:0;border-radius:var(--dsw-radius-md);background:transparent}',
        '.dshsvc-ssm-search[data-query] > :first-child{padding-inline-end:34px}',
        '.dshsvc-ssm-search input{color:inherit;font:inherit;font-size:12px;line-height:normal}',
        '.dshsvc-ssm-search > :not(input) input{padding:0}',
        '.dshsvc-ssm-search input::placeholder{color:var(--dsw-alias-label-caption)}',
        '.dshsvc-ssm-search input:focus-visible{outline:1px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}',
        '.dshsvc-ssm-clear{position:absolute;top:50%;inset-inline-end:4px;transform:translateY(-50%);display:grid;place-items:center;width:24px;height:24px;border:0;border-radius:50%;corner-shape:round;background:none;color:var(--dsw-alias-label-secondary);cursor:pointer;padding:0}',
        '.dshsvc-ssm-clear:hover,.dshsvc-ssm-clear:focus-visible{background:var(--dsw-alias-interactive-bg-hover)}',
        '.dshsvc-ssm-results:not([hidden]){min-height:0;overflow:hidden auto;overscroll-behavior:contain}',
        '.dshsvc-ssm-results button{scroll-margin-top:25px}',
        '.dshsvc-ssm-provider{display:flex;align-items:center;gap:5px;min-width:0}',
        '.dshsvc-ssm-check{display:grid;place-items:center;flex:none;width:16px;height:16px;color:var(--dsw-alias-label-secondary)}',
        '@media(pointer:coarse){.dshsvc-ssm-search input{font-size:16px}}',
      ].join('')
      document.head.appendChild(styleTag)
      disposers.push(() => {
        try { styleTag.remove() } catch (_) {}
      })
    }
    disposers.push(ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
      name: 'conversation.input.model.options',
      id: PANE_KEY,
      order: 60,
      label: () => t('subagentSessionModel.label'),
    }, MenuOption)))
    disposers.push(ctx.slots.inject('conversation.input.model.pane', () => ctx.slots.register({
      name: 'conversation.input.model.pane',
      key: PANE_KEY,
      label: () => t('subagentSessionModel.label'),
    }, MenuPane)))
    let disposeReset = null
    if (typeof ctx.on === 'function') {
      disposeReset = ctx.on('connection/reset', () => {
        for (const entry of stores.values()) resetEntry(entry)
      })
    }
    return () => {
      for (const dispose of disposers) {
        try { dispose() } catch (_) {}
      }
      if (typeof disposeReset === 'function') {
        try { disposeReset() } catch (_) {}
      }
      stores.clear()
    }
  }

  return { start }
}
