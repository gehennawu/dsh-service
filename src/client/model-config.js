// Model editing owns three independent states: saved baseline, draft, suggestions.
// Modern card-based layout matching DSH official UI & workbench specifications.
function createModelConfig({ useTranslation, rpcCall, SvcTabs, SvcPageHeader, useFeatures, fetchVersionSnapshot, compareSemver, useElementWidth, refreshGlyph }) {
  const el = React.createElement
  const { useState, useEffect, useRef } = React
  function Modal({ children, ...props }) {
    const { Modal: ShellModal } = require('@deepseek-ai/dsh-client-ui-primitives')
    return el(ShellModal, props, children)
  }
  const card = { padding: '16px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '12px', background: 'var(--dsh-svc-surface-bg)', minWidth: 0, overflowWrap: 'anywhere', marginBottom: '12px' }
  const subCard = { padding: '12px 14px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '10px', background: 'var(--dsh-svc-raised-bg)', minWidth: 0, marginBottom: '8px' }
  const inputStyle = { width: '100%', minWidth: 0, boxSizing: 'border-box', minHeight: 'var(--dsh-svc-control-h, 36px)', padding: '6px 10px', borderRadius: 'var(--dsh-svc-radius-control)', border: '1px solid var(--dsh-svc-border-strong)', background: 'var(--dsh-svc-content-bg)', color: 'var(--dsh-svc-text)', font: 'inherit', fontSize: '13px', lineHeight: '20px' }
  const muted = { fontSize: '12px', color: 'var(--dsh-svc-text-muted)' }
  const labelStyle = { display: 'block', fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)', marginBottom: '4px' }
  const confirmationStyle = { display: 'grid', gap: '12px', minWidth: 0, fontSize: '14px', lineHeight: '22px', overflowWrap: 'anywhere' }
  const confirmationDetails = (rows) => el('dl', { style: { margin: 0, display: 'grid', gridTemplateColumns: 'fit-content(38%) minmax(0, 1fr)', gap: '8px 12px', fontSize: '13px', lineHeight: '20px' } },
    ...rows.map(([label, value]) => el(React.Fragment, { key: label },
      el('dt', { style: { color: muted.color } }, label),
      el('dd', { style: { margin: 0, minWidth: 0 } }, el('code', { style: { whiteSpace: 'normal', fontSize: 'inherit' } }, value)))))
  const grid2 = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '12px', marginBottom: '12px' }
  const actions = { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }
  const modelFields = ['name', 'contextWindow', 'maxTokens', 'input', 'reasoningEfforts', 'compat']
  const routeFields = ['displayName', 'api', 'baseURL']
  const numbers = ['contextWindow', 'maxTokens', 'defaultContextWindow', 'defaultMaxTokens', 'timeoutMs', 'websocketConnectTimeoutMs', 'streamIdleTimeoutMs', 'maxRequestImageBytes', 'requestImagePixelBudget', 'requestImageMaxBytes']
  const REASONING_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

  // 写入范围闸（0.3.0+ 宿主）：只有「仅当前 Profile」的目标允许从本页保存。
  // 共享 home 覆盖层被所有 Profile 共用，本页保存的是整份当前配置，可能把当前 Profile 的
  // 渠道地址与模型列表固化进共享层；命令行 --patch 覆盖层则无法从本页写回。两者都只停写、
  // 不停读：查看、快照、测试与诊断照常。旧宿主不带 writeScope 字段，本来就只写 profile
  // patch，因此缺字段保持原有可写行为。
  const writeScopes = { profile: true, legacy: true, 'shared-home': false, overlay: false, unknown: false }
  const writeBlockedKind = (value) => {
    const scope = value?.writeScope === undefined ? 'legacy' : value.writeScope
    if (typeof scope !== 'string' || !Object.hasOwn(writeScopes, scope)) return 'unknown'
    if (!writeScopes[scope]) return scope
    return value?.readOnly === true ? 'unknown' : null
  }
  const writeAllowed = (value) => writeBlockedKind(value) === null
  const writeScopeTitle = (tr, value) => {
    const kind = writeBlockedKind(value)
    return kind === null ? undefined : tr(`models.smart.writeScope.${kind}.title`)
  }
  // 权限刷新不是冲突合并。只读查询使用新会话，不能用新写入基线覆盖并发修改。
  async function refreshWriteScope(error, onScope, route) {
    if (typeof error !== 'string' || !error.startsWith('model-config-write-scope-')) return
    let scope = { writeScope: 'unknown', readOnly: true }
    try {
      const res = route === undefined ? await rpcCall('models3-snapshot', {}) : await rpcCall('models3-open', { route })
      if (res.ok && res.value && typeof res.value.writeScope === 'string') {
        scope = { writeScope: res.value.writeScope, readOnly: !writeAllowed(res.value) }
        if (scope.readOnly && res.value.sessionId) scope.sessionId = res.value.sessionId
      }
    } catch (_) { /* 无法复核时保持只读，保留原拒绝原因。 */ }
    onScope(scope)
  }
  function WriteScopeNotice({ value }) {
    const tr = useTranslation()
    const kind = writeBlockedKind(value)
    if (kind === null) return null
    return el('div', {
      role: 'status',
      'data-testid': 'model-write-scope',
      'data-write-scope': kind,
      style: { padding: '10px 12px', margin: '0 0 12px', border: '1px solid var(--dsw-alias-state-warn-primary)', borderRadius: '8px', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', fontSize: '12px', lineHeight: '18px', overflowWrap: 'anywhere' },
    },
      el('strong', { style: { display: 'block', fontSize: '13px', marginBottom: '4px' } }, writeScopeTitle(tr, value)),
      el('span', null, tr('models.smart.writeScope.' + kind + '.body')))
  }

  const capacity = (text) => {
    if (!String(text).trim()) return undefined
    const match = /^(\d+(?:\.\d+)?)([km])?$/i.exec(String(text).trim())
    if (!match) throw new Error('schema-invalid')
    const value = Number(match[1]) * (match[2]?.toLowerCase() === 'm' ? 1e6 : match[2]?.toLowerCase() === 'k' ? 1e3 : 1)
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('schema-invalid')
    return value
  }
  const formatCapacity = (value) => {
    if (!Number.isInteger(value) || value <= 0) return ''
    if (value >= 1e6 && value % 1e5 === 0) return `${value / 1e6}M`
    if (value >= 1e3 && value % 1e2 === 0) return `${value / 1e3}K`
    return String(value)
  }
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const shown = (value) => value === undefined ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value)
  const visibleTarget = (target) => String(target ?? '').replace(/\/#credential-target=.*$/, '')
  const initialTexts = (value, fields) => Object.fromEntries(fields.map((key) => [key, numbers.includes(key) ? value[key] === undefined ? '' : String(value[key]) : value[key] === undefined ? '' : value[key]]))
  function AdvancedCompat({ schema, scope, value, onChange, disabled }) {
    const tr = useTranslation()
    const keys = schema?.[scope + 'CompatKeys']
    if (!Array.isArray(keys) || !keys.length) return null
    const current = value && typeof value === 'object' ? value : {}
    return el('details', { 'data-testid': scope + '-alpha4-compat', style: { margin: '8px 0 14px' } },
      el('summary', { style: { ...muted, cursor: 'pointer' } }, tr('models.smart.advancedCompat')),
      el('div', { style: { ...grid2, marginTop: '8px' } }, ...keys.map((key) => {
        const modes = key === 'promptCacheKeyMode' ? schema[scope + 'CompatCacheModes'] ?? [] : ['true', 'false']
        const original = current[key]
        const selected = original === undefined ? '' : String(original)
        return el('label', { key },
          el('span', { style: labelStyle }, tr('models.smart.advancedCompat.' + key)),
          el('select', { style: inputStyle, disabled, 'data-testid': scope + '-compat-' + key, value: modes.includes(selected) ? selected : selected === '' ? '' : 'stored', onChange: (event) => {
            const choice = event.target.value
            if (choice && !modes.includes(choice)) return
            onChange(key, choice === '' ? null : key === 'promptCacheKeyMode' ? choice : choice === 'true')
          } }, el('option', { value: '' }, tr('models.smart.advancedCompat.inherit')),
          selected !== '' && !modes.includes(selected) ? el('option', { value: 'stored', disabled: true }, tr('models.smart.advancedCompat.stored')) : null,
          ...modes.map((mode) => el('option', { key: mode, value: mode }, tr('models.smart.advancedCompat.' + mode)))))
      })))
  }
  const rebaseUntouched = (draft, before, latest, fields, chosen = {}) => {
    const oldTexts = initialTexts(before, fields); const newTexts = initialTexts(latest, fields)
    return Object.fromEntries(fields.map((field) => [field, !chosen[field] && equal(draft[field], oldTexts[field]) ? newTexts[field] : draft[field]]))
  }
  const compatValue = (baseline, edits) => Object.fromEntries(Object.entries({ ...baseline, ...edits }).filter(([key]) => !Object.hasOwn(edits, key) || edits[key] !== null))
  const compatPayload = (edits) => Object.keys(edits).length ? { compatEdits: edits } : {}
  const updateCompat = (edits, baseline, key, value) => {
    const next = { ...edits }
    if (equal(value, baseline?.[key]) || value === null && baseline?.[key] === undefined) delete next[key]
    else next[key] = value
    return next
  }
  const numericText = (value) => {
    if (typeof value !== 'string') return value
    if (!value.trim() || !Number.isFinite(Number(value))) throw new Error('schema-invalid')
    return Number(value)
  }
  const structuredDraft = (field, value) => {
    if (field === 'thinkingBudgets' && value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, number]) => [key, numericText(number)]))
    if (field === 'retryPolicy' && value && typeof value === 'object') return { ...value, ...(value.maxRetries === undefined ? {} : { maxRetries: numericText(value.maxRetries) }), ...(value.backoff === undefined ? {} : { backoff: Object.fromEntries(Object.entries(value.backoff).map(([key, number]) => [key, numericText(number)])) }) }
    if (field === 'compat' && value && typeof value === 'object' && value.vllmPriority !== undefined) return { ...value, vllmPriority: numericText(value.vllmPriority) }
    return value
  }
  const parseDraft = (draft, baseline, fields) => {
    const patch = {}; const unset = []
    for (const key of fields) {
      let value = draft[key]
      if (numbers.includes(key)) {
        if (String(value ?? '').trim() === '') value = undefined
        else if (key === 'timeoutMs' || key === 'websocketConnectTimeoutMs' || key === 'streamIdleTimeoutMs') { value = Number(value); if (!Number.isFinite(value) || value < 0) throw new Error('schema-invalid') }
        else value = capacity(value)
      } else if (value === '') value = undefined
      else value = structuredDraft(key, value)
      if (equal(value, baseline[key])) continue
      if (value === undefined) unset.push(key); else patch[key] = value
    }
    return { patch, unset }
  }

  const dirtyGuards = new Set()
  const canLeave = () => [...dirtyGuards].every((check) => check())
  function useLeaveGuard(dirty, tr, owner) {
    const current = useRef({ dirty, tr }); current.current = { dirty, tr }
    useEffect(() => {
      const check = () => !current.current.dirty || typeof window !== 'undefined' && typeof window.confirm === 'function' && window.confirm(current.current.tr('models.smart.leave'))
      dirtyGuards.add(check)
      const beforeUnload = (event) => { if (current.current.dirty) { event.preventDefault(); event.returnValue = '' } }
      const escape = (event) => {
        if ((event.key === 'Enter' || event.key === ' ') && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
            event.target?.matches?.('[role="treeitem"][data-row-key^="session:"]')) {
          shellLeave(event)
          return
        }
        if (event.key !== 'Escape' || !current.current.dirty) return
        if (event.target?.dataset?.modelFilter && (event.target.value || event.isComposing || event.keyCode === 229)) return
        const dialog = event.target?.closest?.('[role="dialog"][aria-modal="true"]')
        if (dialog && !dialog.matches('[data-shortcut-modal="settings"]')) return
        if (!check()) { event.preventDefault(); event.stopImmediatePropagation?.() }
      }
      const shellLeave = (event) => {
        if (!current.current.dirty || typeof document === 'undefined') return
        const panel = document.querySelector?.('[role="dialog"][data-shortcut-modal="settings"]')
        const target = event.target?.closest ? event.target : event.target?.parentElement
        if (!target) return
        if (owner.current?.closest?.('[data-dshsvc-main-panel]')) {
          // 仅拦截宿主侧栏的导航，不拦截设置弹窗或本面板内的普通点击。
          const navigation = target.closest('nav button[class*="_panelRow"], button[class*="_newSession"], [role="treeitem"][data-row-key^="session:"]')
          if (navigation?.matches?.('[role="treeitem"]') && target.closest('button, input, [role="button"]')) return
          if (navigation && !navigation.closest('[data-dshsvc-main-panel]') &&
              navigation.getAttribute('aria-current') !== 'page' && !check()) {
            event.preventDefault(); event.stopImmediatePropagation?.()
          }
          return
        }
        if (!panel) return
        const close = target.closest('[class*="_close"]')
        const nav = target.closest('nav button')
        const mask = target.closest('[class*="_mask"]')
        const leaving = close && panel.contains(close) || nav && panel.contains(nav) && !nav.closest('[data-testid="service-panel-root"]') || mask && mask.parentElement === panel.parentElement
        if (leaving && !check()) { event.preventDefault(); event.stopImmediatePropagation?.() }
      }
      if (typeof window !== 'undefined') window.addEventListener?.('beforeunload', beforeUnload)
      if (typeof document !== 'undefined') { document.addEventListener?.('keydown', escape, true); document.addEventListener?.('click', shellLeave, true) }
      return () => { dirtyGuards.delete(check); if (typeof window !== 'undefined') window.removeEventListener?.('beforeunload', beforeUnload); if (typeof document !== 'undefined') { document.removeEventListener?.('keydown', escape, true); document.removeEventListener?.('click', shellLeave, true) } }
    }, [])
  }

  function modelFilter(tr, id, query, update, count, total, label = tr('models.smart.search')) {
    return el('div', { style: { ...actions, marginBottom: '8px' } },
      el('input', { type: 'text', role: 'searchbox', 'data-model-filter': id, 'data-testid': id,
        style: { ...inputStyle, flex: '1 1 140px', minWidth: 0 }, 'aria-label': label,
        value: query, placeholder: label, onChange: e => update(e.target.value),
        onKeyDown: e => {
          if (e.key !== 'Escape') return
          if (e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229) { e.stopPropagation(); return }
          if (!query) return
          e.preventDefault(); e.stopPropagation(); update('')
        },
      }),
      el('span', { role: 'status', style: muted }, tr('models.smart.matches').replace('{count}', String(count)).replace('{total}', String(total))),
      query ? el(Button, { compact: true, id: id + '-clear', onClick: () => update('') }, tr('models.smart.clearSearch')) : null)
  }
  function modelRowCopy(item, managing, tr) {
    const name = item.name?.trim()
    return el(managing ? 'span' : 'div', { className: 'dsh-model-row-copy',
      style: managing ? undefined : { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flexWrap: 'wrap' } },
      el('span', { className: 'dsh-model-row-name', title: item.id }, item.id),
      name && name !== item.id ? el('span', { style: muted }, managing ? ' ' + name : name) : null,
      managing ? null : modelCapabilities(item, tr))
  }

  function modelCapabilities(item, tr) {
    const fields = item.reasoningEfforts
    const levels = Array.isArray(fields) ? fields.filter(v => typeof v === 'string' && v) : fields && typeof fields === 'object' ? Object.keys(fields).filter(k => fields[k] != null && fields[k] !== false) : []
    const exact = n => Number.isSafeInteger(n) && n > 0 ? n.toLocaleString('en-US') : null
    const context = exact(item.contextWindow), output = exact(item.maxTokens)
    const capacity = [context && tr('models.smart.contextHelp') + ': ' + context, output && tr('models.smart.outputHelp') + ': ' + output].filter(Boolean).join(' · ')
    const image = Array.isArray(item.input) && item.input.includes('image') ? tr('models.smart.imageHelp') : ''
    const reasoning = levels.length ? tr('models.smart.effortsHelp') + ': ' + levels.join(', ') : ''
    if (!image && !reasoning && !capacity) return null
    const badge = (label, title) => el('span', { title, style: { ...svcBadgeStyle('neutral'), marginInlineEnd: '5px' } }, label)
    return el('details', { className: 'dsh-model-row-capabilities', 'data-testid': 'model-capabilities-' + item.id, style: { minWidth: 0, maxWidth: '100%', overflowWrap: 'anywhere' } },
      el('summary', { style: { cursor: 'pointer', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
        capacity ? badge(context ? formatCapacity(item.contextWindow) : tr('models.smart.outputHelp'), capacity) : null,
        image ? badge(tr('models.smart.imageBadge'), image) : null,
        reasoning ? badge(tr('models.smart.reasoningBadge'), reasoning) : null),
      el('div', { style: { ...muted, marginTop: '4px', fontVariantNumeric: 'tabular-nums' } }, [image, reasoning, capacity].filter(Boolean).join(' · ')))
  }

  function Button({ id, onClick, children, variant, danger = false, compact = false, disabled = false, style, className, ...rest }) {
    const resolvedVariant = variant ?? (danger ? 'dangerGhost' : compact ? 'row' : 'neutral')
    if (typeof svcButtonClass === 'function') {
      const cls = svcButtonClass(resolvedVariant, compact && resolvedVariant !== 'row' ? 'sm' : undefined) + (className ? ' ' + className : '')
      return el('button', { ...rest, type: 'button', 'data-testid': id, disabled, className: cls, style: { whiteSpace: 'nowrap', flexShrink: 0, ...style }, onClick }, children)
    }
    const baseStyle = compact ? svcRowActionStyle(danger ? { color: 'var(--dsh-svc-danger)', borderColor: 'var(--dsh-svc-danger)' } : {}) : svcButtonStyle(variant ?? (danger ? 'dangerGhost' : 'neutral'))
    return el('button', { ...rest, type: 'button', 'data-testid': id, disabled, ...(className ? { className } : {}), style: { ...baseStyle, whiteSpace: 'nowrap', flexShrink: 0, ...style }, onClick }, children)
  }
  function SwitchControl(props) {
    if (typeof SvcSwitch === 'function') return el(SvcSwitch, props)
    const on = props.checked === true
    return el('button', {
      type: 'button',
      role: 'switch',
      className: 'dshsvc-switch',
      ...(props.testId !== undefined ? { 'data-testid': props.testId } : {}),
      'aria-checked': props.ariaCheckedBoolean === true ? on : String(on),
      ...(props.ariaLabel !== undefined ? { 'aria-label': props.ariaLabel } : {}),
      ...(props.ariaDescribedBy !== undefined ? { 'aria-describedby': props.ariaDescribedBy } : {}),
      ...(props.ariaDescription !== undefined ? { 'aria-description': props.ariaDescription } : {}),
      ...(props.title !== undefined ? { title: props.title } : {}),
      ...(props.disabled !== undefined ? { disabled: props.disabled === true } : {}),
      onClick: props.onClick,
      onMouseEnter: props.onMouseEnter,
      onMouseMove: props.onMouseMove,
      onMouseLeave: props.onMouseLeave,
      onFocus: props.onFocus,
      onBlur: props.onBlur,
      onKeyDown: props.onKeyDown,
      style: { width: '34px', height: '20px', minWidth: 0, minHeight: 0, minInlineSize: 0, minBlockSize: 0, boxSizing: 'border-box', ...fullRound('999px'), padding: 0, flexShrink: 0, position: 'relative', border: '1px solid ' + (on ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-border-l2)'), background: on ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-bg-layer-2)', cursor: props.disabled ? 'default' : 'pointer', opacity: props.disabled ? 0.5 : 1, lineHeight: 0 },
    }, el('span', { 'aria-hidden': 'true', style: { position: 'absolute', top: '1px', left: on ? '15px' : '1px', width: '16px', height: '16px', ...fullRound('50%'), background: on ? '#fff' : 'var(--dsw-alias-label-tertiary)' } }))
  }
  function RowIcon({ kind }) {
    return el('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      kind === 'batch' ? el('path', { d: 'm3 6 2 2 4-5m3 3h9M3 12l2 2 4-5m3 3h9M3 18l2 2 4-5m3 3h9' }) : kind === 'test' ? el('g', { transform: 'rotate(-45 12 12)', fill: 'currentColor', stroke: 'none' },
        el('path', { d: 'M1 11h3V8h4v1h3v2H8v2h3v2H8v1H4v-3H1Z' }),
        el('path', { d: 'M23 11h-3V8h-4v1h-3v2h3v2h-3v2h3v1h4v-3h3Z' })) : kind === 'edit' ? el('path', { d: 'm15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15l-1 6Z' })
        : el('path', { d: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6m4-6v6' }))
  }
  function ReadValues({ value, exclude = [] }) {
    const tr = useTranslation()
    const rows = Object.entries(value ?? {}).filter(([key, entry]) => entry !== undefined && !['apiKeyEnv', 'models', 'maskedHeaders', 'hasModelOverrides', ...exclude].includes(key))
    if (!rows.length) return null
    return el('dl', { style: { ...subCard, marginTop: '12px' } }, ...rows.map(([key, entry]) => el('div', { key, style: { marginBottom: '8px' } },
      el('dt', { style: labelStyle }, tr('models.smart.field.' + key) === 'models.smart.field.' + key ? key : tr('models.smart.field.' + key)),
      el('dd', { style: { margin: 0, fontSize: '13px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, typeof entry === 'object' ? JSON.stringify(entry, null, 2) : String(entry))
    )))
  }
  const errorStyle = { color: 'var(--dsw-alias-state-error-primary)', fontSize: '13px', margin: '8px 0', overflowWrap: 'anywhere' }
  function errorMessage(tr, error) {
    const key = 'models.smart.error.' + error
    const message = tr(key)
    return message === key ? tr('models.smart.error.generic').replace('{code}', error) : message
  }
  function ErrorText({ error }) {
    const tr = useTranslation()
    if (!error) return null
    return el('p', { role: 'alert', 'data-testid': 'model-config-error', style: errorStyle }, errorMessage(tr, error))
  }

  // 基础调用失败的可见摘要：只列有界、已脱敏的字段，不改写为「成功」。
  function testResultText(tr, value) {
    const duration = Number.isFinite(value.durationMs) ? value.durationMs + ' ms' : ''
    if (value.ok) return [tr('models.smart.testPassed'), duration].filter(Boolean).join(' · ')
    return [tr('models.smart.testFailed'), duration, value?.failure?.code, value?.failure?.status ? 'HTTP ' + value.failure.status : '', value?.finishReason, value?.failure?.message]
      .filter(Boolean).join(' · ')
  }

  function Field({ field, value, onChange, schema, testId, readOnly = false }) {
    const tr = useTranslation()
    const label = tr('models.smart.field.' + field) === 'models.smart.field.' + field ? field : tr('models.smart.field.' + field)
    const enums = schema?.routeEnums?.[field]
    const control = enums
      ? el('select', { style: inputStyle, 'aria-label': label, 'data-testid': 'model-field-' + field, disabled: readOnly, value: value ?? '', onChange: (e) => onChange(e.target.value) }, ...(value && !enums.includes(value) ? [el('option', { key: value, value, disabled: true }, value)] : []), ...enums.map((x) => el('option', { key: x }, x)))
      : el('input', { style: inputStyle, 'aria-label': label, 'data-testid': testId ?? 'model-field-' + field, readOnly, value: value === undefined ? '' : value, onChange: (e) => onChange(e.target.value) })
    return el('div', { style: { minWidth: 0 } }, el('label', { style: { display: 'block' } }, el('span', { style: labelStyle }, label), control))
  }

  function SuggestionGroups({ groups, draft }) {
    const tr = useTranslation()
    return el('div', { 'data-testid': 'model-smart-groups', style: { marginTop: '8px' } },
      ...groups.map((group) => {
        const current = group.path?.length ? group.path.reduce((value, key) => value?.[key], draft) : draft[group.field]
        const fieldLabel = tr('models.smart.field.' + group.field)
        const normalize = (value) => group.field === 'input' && Array.isArray(value) ? [...new Set(value)].sort() : value
        const currentValue = normalize(current)
        const suggestedValue = normalize(group.candidate.value)
        const unchanged = equal(currentValue, suggestedValue) || (typeof currentValue !== 'object' && typeof suggestedValue !== 'object' && String(currentValue) === String(suggestedValue))
        const renderEfforts = (value) => {
          if (value === false) return el('span', { style: muted }, tr('models.smart.reasoning.false'))
          if (!value || typeof value !== 'object' || Object.keys(value).length === 0) return el('span', { style: muted }, tr('models.smart.reasoning.inherit'))
          return el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '4px' } },
            ...REASONING_LEVELS.filter((level) => Object.hasOwn(value, level)).map((level) => el('span', { key: level, style: svcBadgeStyle('neutral') }, level)))
        }
        return el('div', { key: group.key, style: { marginTop: '8px', fontSize: '12px', overflowWrap: 'anywhere' }, 'data-testid': 'model-suggestion-' + group.key },
          el('b', null, group.path?.length > 1 ? group.key : fieldLabel),
          group.field === 'reasoningEfforts' ? el('div', { 'data-testid': 'model-suggestion-diff-' + group.key, style: { marginTop: '6px' } },
            !unchanged ? el('div', { style: { marginBottom: '8px' } }, el('span', { style: muted }, tr('models.smart.currentEfforts')), renderEfforts(currentValue)) : null,
            el('span', { style: muted }, tr('models.smart.suggestedEfforts')), renderEfforts(suggestedValue))
            : el('div', { 'data-testid': 'model-suggestion-diff-' + group.key }, unchanged ? shown(suggestedValue) : shown(currentValue === '' ? undefined : currentValue) + ' → ' + shown(suggestedValue)))
      }))
  }

  // 只有页面可见的字段才进入一键填入；compat 没有编辑器，不能被静默写入。
  const SMART_FILL_FIELDS = ['name', 'contextWindow', 'maxTokens', 'input', 'reasoningEfforts']
  function smartFillGroups(result) {
    return (result?.groups ?? []).flatMap((group) => {
      const candidate = group.candidates?.find((entry) => entry.evidence === 'exact-channel-protocol') ?? group.candidates?.[0]
      return candidate && SMART_FILL_FIELDS.includes(group.field) ? [{ ...group, candidate }] : []
    })
  }

  function applySmartFill(draft, groups) {
    const next = { ...draft }
    for (const group of groups) {
      const value = group.candidate.value
      if (group.path?.length > 1) {
        next[group.path[0]] = { ...(next[group.path[0]] || {}), [group.path[1]]: value }
      } else {
        next[group.field] = numbers.includes(group.field) ? value === undefined ? '' : String(value) : value === undefined ? '' : value
        if (group.field === 'input' && Array.isArray(value)) next.input = [...new Set(['text', ...value])]
      }
    }
    return next
  }

  // Visual Modality Button (text instead of icon glyphs)
  function ModalityButton({ text, title, checked, disabled = false, onClick }) {
    return el('label', {
      title,
      style: { display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '6px 8px', ...fullRound('8px'), border: '1px solid var(--dsw-alias-border-l2)', background: checked ? 'var(--dsw-alias-bg-layer-2)' : 'var(--dsw-alias-bg-layer-3)', cursor: disabled ? 'default' : 'pointer', fontSize: '13px' },
    }, el('input', { type: 'checkbox', 'aria-label': title, checked, disabled, onChange: onClick, style: { margin: 0, width: '16px', height: '16px', accentColor: 'var(--dsw-alias-button-primary-fill)' } }), text)
  }

  function ModelDetail({ opened, replacePlanId, model, isNew = false, onBack, onSaved, onScope, owner }) {
    const tr = useTranslation()
    const baseline = model

    const [draft, setDraft] = useState(initialTexts(model, modelFields))
    const [modelId, setModelId] = useState(model.id ?? '')
    const [enabled, setEnabled] = useState(false)
    const [smartHelp, setSmartHelp] = useState(null)
    const [maxTokensHelp, setMaxTokensHelp] = useState(null)
    const [result, setResult] = useState(null)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [busy, setBusy] = useState(false)
    const [notice, setNotice] = useState('')
    const [queryRound, setQueryRound] = useState(0)
    const [fillPlan, setFillPlan] = useState(null)
    const suggestions = smartFillGroups(result)
    const [testPlan, setTestPlan] = useState(null)
    const [latestState, setLatestState] = useState(null)
    const [rebased, setRebased] = useState(null)
    const [baselineOverride, setBaselineOverride] = useState(null)
    const [conflictChoices, setConflictChoices] = useState({})
    const [compatEdits, setCompatEdits] = useState({})
    const currentOpened = rebased ?? opened
    const currentBaseline = baselineOverride ?? baseline
    // 每次打开/比对回来的结果都可能换了写入层，所以每次都从 currentOpened 重算。
    const currentWritable = writeAllowed(currentOpened)
    const catalogModel = currentOpened.catalogModels?.find((entry) => entry.id === modelId && (!model.api || entry.api === model.api)) ?? {}
    const resolvedModel = { ...catalogModel, ...(currentOpened.effective?.models?.find((entry) => entry.id === modelId) ?? {}), ...(currentOpened.resolved?.models?.find((entry) => entry.id === modelId) ?? {}) }
    if (resolvedModel.contextWindow === undefined) resolvedModel.contextWindow = currentOpened.profile.defaultContextWindow
    if (resolvedModel.maxTokens === undefined) resolvedModel.maxTokens = currentOpened.profile.defaultMaxTokens
    if (resolvedModel.input === undefined) resolvedModel.input = currentOpened.profile.defaultInput
    // 继承层条目仍用于压缩预算估算（恢复继承后实际会生效的值）。
    const inheritedModel = currentOpened.inherited?.models?.find((entry) => entry.id === (currentBaseline.id ?? modelId)) ?? {}
    const resolvedApi = opened.profile.api || resolvedModel.api || opened.resolvedApi || opened.effective?.api || opened.catalogModels?.find((entry) => entry.api)?.api
    const gemini = resolvedApi === 'google-generative-ai'
    const effortLevels = gemini ? REASONING_LEVELS.slice(0, 4) : REASONING_LEVELS
    const sequence = useRef(0)
    // 只读页不参与脏判定：输入已禁用，留着「未保存」只会引出永远存不掉的离开确认。
    const dirty = currentWritable && (!equal(draft, initialTexts(currentBaseline, modelFields)) || modelId !== (currentBaseline.id ?? '') || Object.keys(compatEdits).length > 0)
    useLeaveGuard(dirty, tr, owner)

    // maxTokens 语义提示（不自动改值）：route 配置的是**单次请求输出预留**，不是模型能力上限。
    // DSH compaction（装机 0.2.1-rc.2，默认 thresholdRatio 0.8 / headroom 65536 / retainRatio 0.16）：
    //   reserved = 请求头 config.maxTokens（仅模型条目显式配置时物化，否则 0）
    //   threshold = floor(min(窗口×0.8, 窗口 − reserved − 65536))
    //   retain    = floor((窗口 − reserved) × 0.16)
    // 阈值 ≤0 或 retain ≥ threshold 都会抛 TargetPressureConfigError ⇒ 自动压力压缩不可用
    // （只剩请求溢出后的强制压缩与手动压缩）。这里按同一公式做估算，不替用户改值。
    const capacityOr = (text, fallback) => {
      if (text === '' || text === undefined) return fallback
      if (typeof text === 'number') return text
      try { return capacity(text) } catch (_) { return fallback }
    }
    const [modernPressure, setModernPressure] = useState(false)
    useEffect(() => {
      let active = true
      try {
        Promise.resolve(fetchVersionSnapshot?.()).then(res => {
          const running = res?.value?.current
          if (active && typeof running === 'string') setModernPressure([0, 1].includes(compareSemver(running, '0.4.0-alpha.2')))
        }).catch(() => {})
      } catch (_) {}
      return () => { active = false }
    }, [])
    const hintContextWindow = capacityOr(draft.contextWindow, resolvedModel.contextWindow)
    // 预算按「保存这份草稿之后」的状态估算：草稿非空用草稿值；草稿空表示恢复继承/未声明，
    // 此时只有继承层条目会重新生效（渠道/目录默认值不物化进请求头，不能算作预留）。
    const hintExplicitMaxTokens = draft.maxTokens === ''
      ? (Number.isSafeInteger(inheritedModel.maxTokens) ? inheritedModel.maxTokens : undefined)
      : capacityOr(draft.maxTokens, undefined)
    const hintReserved = Number.isInteger(hintExplicitMaxTokens) && hintExplicitMaxTokens > 0 ? hintExplicitMaxTokens : 0
    let hintThreshold
    let hintUnsafe = false
    if (Number.isInteger(hintContextWindow) && hintContextWindow > 0) {
      hintThreshold = modernPressure
        ? Math.floor(Math.min(hintContextWindow * 0.9, hintContextWindow - 32768))
        : Math.floor(Math.min(hintContextWindow * 0.8, hintContextWindow - hintReserved - 65536))
      const hintRetain = Math.floor((hintContextWindow - hintReserved) * 0.16)
      hintUnsafe = hintThreshold <= 0 || (!modernPressure && hintRetain >= hintThreshold)
    }
    const capabilityCeiling = Array.isArray(result?.readonly)
      ? result.readonly.find((entry) => entry?.field === 'maxTokens' && entry?.kind === 'capability-ceiling' && typeof entry.value === 'number')
      : undefined
    // 按上下文窗口给一个可解释的建议值（不是模型能力上限，也不写配置）：
    //   1) 硬安全边界（默认 0.8/65536/0.16）：reserved 必须满足 W − reserved > 65536/(1−0.16) ≈ 78020，
    //      否则 retain ≥ threshold，DSH 会抛 TargetPressureConfigError 禁用自动压缩；
    //   2) 目标「阈值不低于约 60% 窗口」：reserved ≤ 0.4W − 65536，再向下取到 2 的幂档位；
    //   3) 输出预算封顶 64K（更长输出收益低且挤占输入），且不超过目录声明的能力上限；
    //   4) 无法安全预留时明确建议留空（此时显式值必然禁用自动压缩）。
    const recommendMaxTokens = (window, capability) => {
      if (!Number.isInteger(window) || window <= 0) return { kind: 'unknown' }
      const hardMax = window - 78020
      if (hardMax < 2048) return { kind: 'leave-empty' }
      const byThreshold = Math.floor(window * 0.4 - 65536)
      let ladder = 8192
      while (ladder * 2 <= byThreshold && ladder * 2 <= 65536) ladder *= 2
      let value = Math.min(ladder, 65536, hardMax)
      if (Number.isInteger(capability) && capability > 0 && capability < value) value = capability
      if (value < 1024) return { kind: 'leave-empty' }
      if (value % 1024 !== 0) value = Math.floor(value / 1024) * 1024
      return { kind: 'value', value }
    }
    // 新版阈值与输出上限解耦，不再用旧公式向智能填充提供推测值。
    const maxTokensRecommendation = modernPressure ? { kind: 'unknown' } : recommendMaxTokens(hintContextWindow, capabilityCeiling?.value)
    // 建议值填入后的阈值（与 DSH 同公式），用于直接展示「影响」。
    const recommendationThreshold = maxTokensRecommendation.kind === 'value'
      ? Math.floor(Math.min(hintContextWindow * 0.8, hintContextWindow - maxTokensRecommendation.value - 65536))
      : undefined
    // 建议值展示用 1024 进制（8K/32K/64K），避免 formatCapacity 的 65.536K 形态。
    const tokenLabel = (value) => value % 1024 === 0 ? (value / 1024) + 'K' : String(value)
    // 最大输出不再单独提供“填入建议值”按钮：开启智能填充后，一键填入按窗口推荐值一起写入草稿。
    const fillSuggestions = (() => {
      if (maxTokensRecommendation.kind !== 'value') return suggestions
      const current = String(capacityOr(draft.maxTokens, currentBaseline.maxTokens ?? '')).trim()
      if (current === String(maxTokensRecommendation.value)) return suggestions
      return [...suggestions, { key: 'maxTokensRecommendation', field: 'maxTokens', path: ['maxTokens'], candidate: { value: maxTokensRecommendation.value, source: 'context-window' }, candidates: [{ id: 'context-window', value: maxTokensRecommendation.value, source: 'context-window' }] }]
    })()

    useEffect(() => {
      const id = ++sequence.current
      if (!enabled || !modelId.trim()) { setResult(null); setLoading(false); return }
      let alive = true
      setResult(null); setFillPlan(null); setLoading(true)
      rpcCall('models3-fill', { route: opened.route, modelId: modelId.trim(), api: resolvedApi }).then((res) => {
        if (!alive || sequence.current !== id) return
        setLoading(false)
        if (!res.ok) { setError(res.error); return }
        setResult(res.value); setError((previous) => previous === 'conflict' || previous === 'schema-invalid' || previous === 'configuration-rejected' ? previous : '')
      }).catch(() => { if (alive && sequence.current === id) { setLoading(false); setError('operation-failed') } })
      return () => { alive = false; sequence.current++ }
    }, [enabled, modelId, opened.route, resolvedApi, queryRound])

    const reportFailure = (error) => {
      setError(error)
      return refreshWriteScope(error, (scope) => {
        setRebased((current) => current && { ...current, ...scope })
        onScope(scope)
      }, opened.route)
    }
    const save = async () => {
      if (!currentWritable) return
      if (!modelId.trim()) { setError('bad-model-id'); return }
      setBusy(true); setError(''); setNotice('')
      try {
        let patch; try { patch = parseDraft(draft, currentBaseline, modelFields) } catch (_) { setError('schema-invalid'); return }
        const res = await rpcCall('models3-save-model', { sessionId: currentOpened.sessionId, ...(replacePlanId ? { replacePlanId } : {}), modelId: modelId.trim(), ...(!isNew ? { originalModelId: currentBaseline.id } : {}), patch: patch.patch, unset: patch.unset, add: isNew, ...compatPayload(compatEdits) })
        if (!res.ok) await reportFailure(res.error); else onSaved(res.value)
      } catch (_) {
        // 传输层失败（宿主重启 / 断连 / 超时）必须复位并保留草稿，否则按钮永久不可用。
        setError('operation-failed')
      } finally {
        setBusy(false)
      }
    }

    const test = async () => {
      setError(''); setNotice('')
      try {
        const res = await rpcCall('models3-test-preview', { sessionId: currentOpened.sessionId, modelId: model.id })
        if (!res.ok) await reportFailure(res.error)
        else setTestPlan(res.value)
      } catch (_) { setError('operation-failed') }
    }

    // Modality handling (Text + Image)
    const currentInputModes = () => {
      const v = draft.input === '' || draft.input === undefined ? resolvedModel.input : draft.input
      if (Array.isArray(v) && v.length > 0) return v
      if (v === 'image') return ['text', 'image']
      if (v === 'image-only') return ['image']
      return ['text']
    }
    const toggleInputModality = (mod) => {
      if (mod === 'text') return
      const cur = [...new Set(['text', ...currentInputModes()])]
      let next
      if (cur.includes(mod)) {
        if (cur.length === 1 && mod === 'text') return // text must stay if lone
        next = cur.filter((x) => x !== mod)
      } else {
        next = [...cur, mod]
      }
      setDraft({ ...draft, input: next })
    }

    // Reasoning efforts handling
    const reasoningEfforts = draft.reasoningEfforts === '' || draft.reasoningEfforts === undefined ? resolvedModel.reasoningEfforts : draft.reasoningEfforts
    const isReasoningFalse = reasoningEfforts === false
    const effortMap = typeof reasoningEfforts === 'object' && reasoningEfforts !== null ? reasoningEfforts : {}
    const isEffortChecked = (lvl) => !isReasoningFalse && Object.hasOwn(effortMap, lvl)
    const toggleEffortLevel = (lvl) => {
      const next = { ...effortMap }
      if (Object.hasOwn(next, lvl)) {
        delete next[lvl]
      } else {
        next[lvl] = lvl === 'off' ? null : lvl
      }
      setDraft({ ...draft, reasoningEfforts: Object.keys(next).length === 0 ? undefined : next })
    }
    const setEffortWire = (lvl, wire) => {
      const next = { ...effortMap, [lvl]: wire }
      setDraft({ ...draft, reasoningEfforts: next })
    }

    const closeEditor = () => { if (!busy && !fillPlan && canLeave()) onBack() }
    return el(Modal, {
      open: true, className: 'dsh-model-editor', title: isNew ? tr('models.smart.newModel') : tr('models.smart.editTitle'),
      closeLabel: tr('models.smart.cancel'), onClose: closeEditor,
    }, el('article', { style: { minWidth: 0, overflowWrap: 'anywhere' }, 'data-testid': 'model-detail', 'data-model-id': modelId },
      busy ? el('p', { role: 'status', style: muted }, tr('models.smart.loading')) : null,
      el(WriteScopeNotice, { value: currentOpened }),

      fillPlan ? el(Modal, {
        open: true, title: tr('models.smart.fillAll'), closeLabel: tr('models.smart.cancel'), onClose: () => setFillPlan(null),
        footer: el('div', { style: actions },
          el(Button, { onClick: () => setFillPlan(null) }, tr('models.smart.cancel')),
          el(Button, { id: 'model-smart-fill-confirm', variant: 'primary', disabled: !currentWritable, onClick: () => { setDraft((current) => applySmartFill(current, fillPlan)); setFillPlan(null) } }, tr('models.smart.confirmFill'))),
      }, el('p', { style: muted }, tr('models.smart.fillConfirmPrompt')), el(SuggestionGroups, { groups: fillPlan, draft })) : null,

      // ── Section 1: 模型基础信息 (Identity Row - 2-Column Grid) ──
      el('h4', null, tr('models.smart.identity'), ' · ', modelId, dirty ? ' · ' + tr('models.smart.unsaved') : ''),
      el('div', { style: grid2 },
        el('div', null,
          el('label', { style: labelStyle }, tr('models.wb.edit.modelId')),
          el('input', { style: inputStyle, value: modelId, readOnly: !currentWritable, placeholder: tr('models.wb.edit.modelIdPlaceholder'), 'aria-label': tr('models.smart.field.modelId'), 'data-testid': isNew ? 'model-new-id' : undefined, onChange: (e) => setModelId(e.target.value) })
        ),
        el('div', null,
          el('label', { style: labelStyle }, tr('models.smart.field.name')),
          el('input', { style: inputStyle, value: draft.name ?? '', readOnly: !currentWritable, 'aria-label': tr('models.smart.field.name'), 'data-testid': 'model-field-name', placeholder: resolvedModel.name || tr('models.wb.edit.displayNamePlaceholder'), onChange: (e) => setDraft({ ...draft, name: e.target.value }) })
        )
      ),

      el('div', { style: { ...actions, margin: '36px 0 12px' } },
        el('span', { style: { fontSize: '13px' } }, tr('models.smart.title')),
        el(SwitchControl, {
          checked: enabled,
          ariaCheckedBoolean: true,
          testId: 'model-smart-toggle',
          ariaLabel: tr('models.smart.title'),
          ariaDescribedBy: smartHelp ? 'model-smart-help' : undefined,
          onMouseEnter: (event) => { const rect = event.currentTarget.getBoundingClientRect(); setSmartHelp({ x: rect.left, y: rect.bottom }) },
          onMouseLeave: () => setSmartHelp(null),
          onFocus: (event) => { const rect = event.currentTarget.getBoundingClientRect(); setSmartHelp({ x: rect.left, y: rect.bottom }) },
          onBlur: () => setSmartHelp(null),
          onClick: () => setEnabled(!enabled),
        }),
        enabled ? el(Button, { id: 'model-smart-refresh', onClick: () => setQueryRound(queryRound + 1) }, tr('models.smart.refresh')) : null),

      smartHelp ? el('div', { id: 'model-smart-help', role: 'tooltip', style: { position: 'fixed', zIndex: 1000, left: Math.max(12, Math.min(smartHelp.x, window.innerWidth - 312)), top: Math.max(12, Math.min(smartHelp.y + 8, window.innerHeight - 180)), width: '300px', maxWidth: 'calc(100vw - 24px)', boxSizing: 'border-box', padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', background: 'var(--dsw-alias-bg-overlay)', color: 'var(--dsw-alias-label-primary)', fontSize: '12px', lineHeight: '18px', overflowWrap: 'anywhere', pointerEvents: 'none' } }, tr('models.smart.help')) : null,

      enabled ? el('div', { style: { padding: '8px 12px', background: 'var(--dsw-alias-bg-layer-2)', borderRadius: '8px', marginBottom: '14px', border: '1px solid var(--dsw-alias-border-l2)' } },
        loading ? el('p', { role: 'status', 'data-testid': 'model-smart-loading', style: { ...muted, margin: 0 } }, tr('models.smart.loading')) : null,
        result ? el('div', null,
          fillSuggestions.length > 0 ? el('div', { 'data-testid': 'model-smart-inline-bar', style: { ...actions, justifyContent: 'space-between', marginBottom: '8px' } },
            el('b', { style: { fontSize: '12px' } }, tr('models.smart.suggestedValues')),
            el(Button, { id: 'model-smart-auto-fill', 'data-testid': 'model-smart-auto-fill', variant: 'primary', disabled: !currentWritable, onClick: () => setFillPlan(fillSuggestions) }, tr('models.smart.fillAll'))) : null,
          fillSuggestions.length === 0 ? el('p', { role: 'status', 'data-testid': 'model-smart-empty', style: { ...muted, margin: 0 } }, tr('models.smart.noSuggestions')) : el(SuggestionGroups, { groups: fillSuggestions, draft }),
          // 别名归一提示：原始 ID 在固定来源无记录、改按规范化别名查询时明示，避免误当成精确身份。
          result.identity?.via === 'alias' ? el('p', { role: 'status', 'data-testid': 'model-smart-alias', style: { ...muted, margin: '10px 0 0', lineHeight: '18px', overflowWrap: 'anywhere' } }, tr('models.smart.aliasIdentity').replace('{requested}', String(result.identity.requestedModelId ?? '')).replace('{matched}', String(result.identity.modelId ?? ''))) : null,
          !suggestions.some((group) => group.field === 'reasoningEfforts') ? el('p', { role: 'status', 'data-testid': 'model-smart-reasoning-empty', style: { ...muted, margin: '10px 0 0' } }, tr(result.reasoningSupported ? 'models.smart.reasoningSupportedNoLevels' : 'models.smart.noReasoningSuggestions')) : null,
        ) : null
      ) : null,

      // ── Section 2: 容量规格 (Capacity Row - 2-Column Grid Matching Screenshot) ──
      el('h4', null, tr('models.smart.capacity')),
      el('div', { style: grid2 },
        el('div', null,
          el('label', { style: labelStyle }, tr('models.wb.edit.context')),
          el('input', {
            style: inputStyle,
            'data-testid': 'model-field-contextWindow',
            'aria-label': tr('models.smart.field.contextWindow'),
            // 只显示草稿；占位符与旁注才体现继承/生效值，清空不会被旧值重新填回。
            value: draft.contextWindow,
            readOnly: !currentWritable,
            placeholder: formatCapacity(resolvedModel.contextWindow) || tr('models.wb.edit.contextPlaceholder'),
            onChange: (e) => setDraft({ ...draft, contextWindow: e.target.value }),
          }),
        ),
        el('div', null,
          el('label', { style: { ...labelStyle, display: 'inline-flex', alignItems: 'center', gap: '5px' } },
            tr('models.wb.edit.maxTokens'),
            // 说明收进带圈问号：默认不占版面，悬停或聚焦才展开。
            el('button', {
              type: 'button',
              'data-testid': 'model-maxTokens-help',
              'aria-label': tr('models.smart.maxTokensHelpLabel'),
              'aria-describedby': maxTokensHelp ? 'model-maxTokens-help-popup' : undefined,
              onMouseEnter: (event) => { const rect = event.currentTarget.getBoundingClientRect(); setMaxTokensHelp({ x: rect.left, y: rect.bottom }) },
              onMouseLeave: () => setMaxTokensHelp(null),
              onFocus: (event) => { const rect = event.currentTarget.getBoundingClientRect(); setMaxTokensHelp({ x: rect.left, y: rect.bottom }) },
              onBlur: () => setMaxTokensHelp(null),
              onKeyDown: (event) => { if (event.key === 'Escape') setMaxTokensHelp(null) },
              style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '16px', height: '16px', padding: 0, border: 0, background: 'transparent', color: 'var(--dsh-svc-text-muted)', cursor: 'help' },
            }, el('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': true },
              el('circle', { cx: 12, cy: 12, r: 9.2 }),
              el('path', { d: 'M9.7 9.4a2.4 2.4 0 1 1 3.4 2.1c-.7.4-1.1.9-1.1 1.7v.4' }),
              el('circle', { cx: 12, cy: 17.1, r: 0.95, fill: 'currentColor', stroke: 'none' })))
          ),
          el('input', {
            style: inputStyle,
            'data-testid': 'model-field-maxTokens',
            'aria-label': tr('models.smart.field.maxTokens'),
            value: draft.maxTokens,
            readOnly: !currentWritable,
            placeholder: formatCapacity(resolvedModel.maxTokens) || tr('models.wb.edit.maxTokensPlaceholder'),
            onChange: (e) => setDraft({ ...draft, maxTokens: e.target.value }),
          }),
          maxTokensHelp ? el('div', {
            id: 'model-maxTokens-help-popup',
            role: 'tooltip',
            'data-testid': 'model-maxTokens-help-popup',
            style: { position: 'fixed', zIndex: 1000, width: '320px', maxWidth: 'calc(100vw - 24px)', boxSizing: 'border-box', left: Math.max(12, Math.min(maxTokensHelp.x, window.innerWidth - 332)), top: Math.max(12, Math.min(maxTokensHelp.y + 8, window.innerHeight - 160)), padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', background: 'var(--dsw-alias-bg-overlay)', color: 'var(--dsw-alias-label-primary)', fontSize: '12px', lineHeight: '18px', overflowWrap: 'anywhere', pointerEvents: 'none' },
          },
            el('p', { 'data-testid': 'model-maxTokens-hint', style: { margin: '0 0 6px' } }, tr(modernPressure ? 'models.smart.pressureHint' : 'models.smart.maxTokensHint')),
            hintThreshold !== undefined ? el('p', {
              role: 'status',
              'data-testid': 'model-maxTokens-budget',
              style: { margin: '0 0 6px', color: hintUnsafe ? 'var(--dsw-alias-state-error-primary)' : 'inherit' },
            }, hintUnsafe
              ? tr(modernPressure ? 'models.smart.pressureUnsafe' : 'models.smart.maxTokensUnsafe')
              : tr('models.smart.maxTokensThreshold').replace('{tokens}', String(hintThreshold))) : null,
            maxTokensRecommendation.kind === 'value' ? el('p', { 'data-testid': 'model-maxTokens-recommend', style: { margin: '0 0 6px', color: 'var(--dsw-alias-label-secondary)' } },
              tr('models.smart.maxTokensRecommend').replace('{value}', tokenLabel(maxTokensRecommendation.value)).replace('{window}', String(hintContextWindow)).replace('{threshold}', String(recommendationThreshold))) : null,
            maxTokensRecommendation.kind === 'leave-empty' ? el('p', { 'data-testid': 'model-maxTokens-recommend', style: { margin: '0 0 6px', color: 'var(--dsw-alias-state-warn-primary)' } }, tr('models.smart.maxTokensRecommendEmpty')) : null,
            capabilityCeiling !== undefined ? el('p', { 'data-testid': 'model-maxTokens-capability', style: { margin: 0 } }, tr('models.smart.maxTokensCapability').replace('{value}', tokenLabel(capabilityCeiling.value))) : null
          ) : null
        )
      ),

      el('section', { style: { margin: '18px 0' }, 'data-testid': 'model-advanced-options' },
      el('h4', null, tr('models.smart.capabilities')),
      el('div', { 'data-testid': 'model-modalities-row', style: { display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)', gap: '8px', marginBottom: '18px' } },
        el('div', null,
          el('label', { style: labelStyle }, tr('models.wb.edit.inputModalities')),
          // Hidden/Accessible select to honor test automation
          el('select', { style: { display: 'none' }, 'aria-label': tr('models.smart.field.input'), disabled: !currentWritable, value: currentInputModes().includes('image') ? 'image' : 'text', onChange: (e) => setDraft({ ...draft, input: e.target.value === 'image' ? ['text', 'image'] : ['text'] }) },
            el('option', { value: 'text' }, 'text'),
            el('option', { value: 'image' }, 'image')
          ),
          el('div', { style: { display: 'flex', gap: '8px' } },
            el(ModalityButton, { text: tr('models.smart.modality.text'), title: tr('models.smart.modality.textInput'), checked: true, disabled: true, onClick: () => toggleInputModality('text') }),
            el(ModalityButton, { text: tr('models.smart.modality.image'), title: tr('models.smart.modality.imageInput'), checked: currentInputModes().includes('image'), disabled: !currentWritable, onClick: () => toggleInputModality('image') })
          )
        ),
        el('div', null,
          el('label', { style: labelStyle }, tr('models.wb.edit.outputModalities')),
          el('div', { style: { display: 'flex', gap: '8px' } },
            el(ModalityButton, { text: tr('models.smart.modality.text'), title: tr('models.smart.modality.textOutput'), checked: true, disabled: true })
          )
        )
      ),

      // ── Section 4: 推理档位 (Reasoning Level Chips Matching Screenshot) ──
      el('div', { style: { marginBottom: '14px' } },
        el('label', { style: labelStyle }, tr('models.wb.edit.reasoningLevels')),
        // 思考支持状态可见可选：继承/未声明、明确不支持、自定义 wire 映射。
        el('select', { style: { ...inputStyle, marginBottom: '6px' }, 'aria-label': tr('models.smart.field.reasoningEfforts'), 'data-testid': 'model-reasoning-mode', disabled: !currentWritable, value: isReasoningFalse ? 'false' : Object.keys(effortMap).length > 0 ? 'map' : 'inherit', onChange: (e) => setDraft({ ...draft, reasoningEfforts: e.target.value === 'false' ? false : e.target.value === 'map' ? {} : '' }) },
          el('option', { value: 'inherit' }, tr('models.smart.reasoning.inherit')),
          el('option', { value: 'false' }, tr('models.smart.reasoning.false')),
          el('option', { value: 'map' }, tr('models.smart.reasoning.map'))
        ),
        el('div', { className: 'dsh-model-efforts', 'data-testid': 'model-efforts-row', style: { display: 'flex', flexWrap: 'nowrap', gap: '2px', alignItems: 'stretch', margin: '6px 0', minWidth: 0 } },
          el('style', null, `.dsh-model-efforts { container-type:inline-size; } .dsh-model-efforts .dsh-model-effort-label { width:100%; box-sizing:border-box; justify-content:center; font-size:clamp(6px, 2.7cqw, 14px); gap:clamp(1px, .4cqw, 4px); padding:8px 1px; } .dsh-model-efforts .dsh-model-effort-check { width:clamp(8px, 2.9cqw, 16px); height:clamp(8px, 2.9cqw, 16px); }`),
          effortLevels.map((lvl) => {
            const checked = isEffortChecked(lvl)
            return el('span', { key: lvl, style: { display: 'flex', alignItems: 'stretch', minWidth: 0, flex: '1 1 0' } },
              el('label', {
                'data-testid': 'models-effort-' + lvl,
                className: 'dsh-model-effort-label',
                style: {
                  display: 'inline-flex', alignItems: 'center', whiteSpace: 'nowrap', ...fullRound('6px'), cursor: 'pointer',
                  border: '1px solid ' + (checked ? 'var(--dsh-svc-brand, #3b82f6)' : 'var(--dsw-alias-border-l2)'),
                  background: checked ? 'var(--dsw-alias-bg-layer-2)' : 'var(--dsw-alias-bg-layer-3)',
                  color: checked ? 'var(--dsw-alias-label-primary)' : 'var(--dsh-svc-text-muted)',
                  fontWeight: checked ? 600 : 400,
                },
              }, el('input', { type: 'checkbox', className: 'dsh-model-effort-check', checked, disabled: !currentWritable, 'aria-label': lvl, onChange: () => toggleEffortLevel(lvl), style: { margin: 0, flexShrink: 0, accentColor: 'var(--dsw-alias-button-primary-fill)' } }), lvl)
            )
          })
        ),
        gemini ? el('p', { role: 'note', 'data-testid': 'model-gemini-reasoning-hint', style: muted }, tr('models.smart.geminiReasoning')) : null,
        gemini && Object.entries(effortMap).some(([level, wire]) => !effortLevels.includes(level) || typeof wire !== 'string' || wire.toLowerCase() !== level) ? el('p', { role: 'alert', 'data-testid': 'model-gemini-legacy-wire', style: muted }, tr('models.smart.geminiExistingWire')) : null,
        // wire 值默认折叠：普通用户只用档位按钮；协议映射需要展开后再改。
        Object.keys(effortMap).length > 0 ? el('details', { 'data-testid': 'model-reasoning-wire-editor', style: { marginTop: '4px' } },
          el('summary', { style: { cursor: 'pointer', ...muted } }, tr('models.smart.wireEditor')),
          el('div', { 'data-testid': 'model-reasoning-wires', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '8px', margin: '8px 0 6px' } },
            ...REASONING_LEVELS.filter((level) => Object.hasOwn(effortMap, level)).map((level) => el('label', { key: level, style: { minWidth: 0 } },
              el('span', { style: { ...labelStyle, fontSize: '11px' } }, level + ' → ' + tr('models.smart.wireValue')),
              el('input', {
                style: { ...inputStyle, minHeight: '30px', fontSize: '12px' },
                'aria-label': level + ' wire',
                'data-testid': 'model-wire-' + level,
                value: typeof effortMap[level] === 'string' ? effortMap[level] : '',
                readOnly: gemini || !currentWritable,
                placeholder: tr('models.smart.wireRequired'),
                onChange: (e) => setEffortWire(level, e.target.value),
              })))),
          el('small', { style: { ...muted, display: 'block', lineHeight: '17px' } }, tr('models.smart.wireHint'))
        ) : null
      ),

      ),

      el(AdvancedCompat, { schema: currentOpened.schema, scope: 'model', value: compatValue(currentBaseline.compat, compatEdits), disabled: busy || !currentWritable, onChange: (key, value) => setCompatEdits(updateCompat(compatEdits, currentBaseline.compat, key, value)) }),
      isNew ? el('details', { style: { margin: '16px 0' }, 'data-testid': 'model-new-parameters' },
        el('summary', { style: { cursor: 'pointer', ...muted } }, tr('models.smart.parametersJson')),
        el('pre', { style: { padding: '12px', background: 'var(--dsw-alias-bg-layer-2)', borderRadius: '8px', fontSize: '12px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, JSON.stringify({ id: modelId, ...Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== '' && value !== undefined)) }, null, 2))) : null,

      // Error / Status notice
      el(ErrorText, { error }),
      notice ? el('p', { role: 'status', style: { color: notice === tr('models.smart.testFailed') ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-primary)', fontSize: '13px' } }, notice) : null,

      // Conflict comparison card
      error === 'conflict' ? el('section', { style: subCard, 'data-testid': 'model-conflict' },
        el(Button, { id: 'model-conflict-compare', onClick: async () => { const res = await rpcCall('models3-open', { route: opened.route }); if (!res.ok) setError(res.error); else setLatestState(res.value) } }, tr('models.smart.compareLatest')),
        latestState ? el('div', { style: { marginTop: '8px' } },
          ...modelFields.map((field) => el('div', { key: field, style: { marginTop: '6px' } }, el('b', { style: { fontSize: '12px' } }, field), el('p', { style: muted }, tr('models.smart.latest') + ': ' + shown(latestState.profile.models.find((x) => x.id === currentBaseline.id)?.[field]) + ' · ' + tr('models.smart.draft') + ': ' + shown(draft[field])), el(Button, { onClick: () => { const value = latestState.profile.models.find((x) => x.id === currentBaseline.id)?.[field]; setDraft({ ...draft, [field]: numbers.includes(field) ? value === undefined ? '' : String(value) : value === undefined ? '' : value }); setConflictChoices({ ...conflictChoices, [field]: true }) } }, tr('models.smart.useLatest')))),
          el(Button, { id: 'model-conflict-rebase', style: { marginTop: '8px' }, onClick: () => { const value = latestState.profile.models.find((x) => x.id === currentBaseline.id) ?? { id: modelId }; setDraft(rebaseUntouched(draft, currentBaseline, value, modelFields, conflictChoices)); setRebased(latestState); setBaselineOverride(value); setConflictChoices({}); setError(''); setLatestState(null) } }, tr('models.smart.rebaseDraft'))) : null
      ) : null,

      // 真实调用确认：内容、预算、超时与计费边界都先展示，确认后才提交。
      testPlan ? el('section', { style: subCard, 'data-testid': 'model-test-plan' },
        el('p', { style: { margin: '0 0 6px 0', fontSize: '12px' } }, tr('models.smart.testBoundary')),
        el('code', { style: { fontSize: '12px', display: 'block', marginBottom: '4px', overflowWrap: 'anywhere' } }, (testPlan.text ?? 'ping') + ' · maxTokens=' + testPlan.maxTokens + ' · ' + testPlan.timeoutMs + 'ms'),
        testPlan.mayCharge === true ? el('small', { style: { ...muted, display: 'block', marginBottom: '8px' } }, tr('models.smart.testMayCharge')) : null,
        el('div', { style: actions },
          el(Button, { id: 'model-test-confirm', disabled: busy, variant: 'primary', onClick: async () => {
            setBusy(true)
            try {
              const res = await rpcCall('models3-test-commit', { planId: testPlan.planId })
              setTestPlan(null)
              if (!res.ok) await reportFailure(res.error)
              else {
                if (res.value.ok) setNotice(testResultText(tr, res.value))
                else setError(testResultText(tr, res.value))
              }
            } catch (_) { setTestPlan(null); setError('operation-failed') } finally { setBusy(false) }
          } }, tr('models.smart.confirm')),
          el(Button, { onClick: () => setTestPlan(null) }, tr('models.smart.cancel'))
        )
      ) : null,
      el('div', { style: { ...actions, justifyContent: 'flex-end', marginTop: '20px', paddingTop: '16px', borderTop: '1px solid var(--dsw-alias-border-l2)' } },
        replacePlanId ? el('span', { style: { ...muted, flexBasis: '100%' } }, tr('models.smart.replaceHint')) : null,
        el(Button, { id: 'model-detail-back', disabled: busy, onClick: closeEditor }, tr('models.smart.cancel')),
        dirty ? el('span', { role: 'status', style: muted }, tr('models.smart.unsaved')) : null,
        // 测试只针对已保存状态；草稿未保存时给出明确原因而不是静默失败。
        el(Button, { id: 'model-detail-test', disabled: busy || dirty || isNew, title: dirty || isNew ? tr('models.smart.testNeedsSaved') : tr('models.smart.test'), onClick: () => void test() }, tr('models.smart.test')),
        el(Button, { id: 'model-detail-save', disabled: busy || !dirty || !currentWritable, title: writeScopeTitle(tr, currentOpened), onClick: () => void save(), variant: dirty ? 'primary' : 'neutral' }, tr(replacePlanId ? 'models.smart.replaceSave' : 'models.smart.save')))
    ))
  }

  function ProviderIcon({ row, size = 18 }) {
    const { value: features } = useFeatures()
    const [, setQuotaTick] = useState(0)
    useEffect(() => {
      if (features.modelProviderIcons === false || typeof quotaStore === 'undefined' || typeof quotaStore.subscribe !== 'function') return undefined
      return quotaStore.subscribe(() => setQuotaTick((n) => n + 1))
    }, [features.modelProviderIcons])
    return (features.modelProviderIcons !== false && (modelIconNode(row.route, size, { flexShrink: 0 }, 'model-provider-icon-' + row.route)
      || modelIconNode(row.displayName, size, { flexShrink: 0 }, 'model-provider-icon-' + row.route)))
      || el('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': true, style: { flexShrink: 0 }, 'data-testid': 'model-provider-fallback-' + row.route },
        el('path', { d: 'M12 3 21 8v10l-9 5-9-5V8l9-5Zm0 10 9-5M12 13 3 8m9 5v10M7.5 5.5l9 5' }))
  }

  function RouteDetail({ row, onBack, reload, onModelsChanged, onScope }) {
    const tr = useTranslation()
    const [opened, setOpened] = useState(null)
    const [draft, setDraft] = useState(null)
    const [model, setModel] = useState(null)
    const [error, setError] = useState('')
    const [actionError, setActionError] = useState('')
    const [notice, setNotice] = useState('')
    const [resetStatus, setResetStatus] = useState('')
    const [testRunning, setTestRunning] = useState(null)
    const [testElapsed, setTestElapsed] = useState(0)
    useEffect(() => {
      if (!testRunning) return
      const update = () => setTestElapsed(Math.floor((Date.now() - testRunning.startedAt) / 1000))
      update()
      const timer = window.setInterval(update, 1000)
      return () => window.clearInterval(timer)
    }, [testRunning])
    const [enabledHelp, setEnabledHelp] = useState(null)
    const [menuOpen, setMenuOpen] = useState(false)
    const [renaming, setRenaming] = useState(false)
    const [renameValue, setRenameValue] = useState('')
    const [latestRoute, setLatestRoute] = useState(null)
    const [routeConflictChoices, setRouteConflictChoices] = useState({})
    const [busy, setBusy] = useState(false)
    const [search, setSearch] = useState('')
    // null = browsing; an empty set keeps selection mode open after a successful action.
    const [selection, setSelection] = useState(null)
    const managing = selection !== null
    const [batchStatus, setBatchStatus] = useState('')
    const [batchUndo, setBatchUndo] = useState(null)
    const [replacement, setReplacement] = useState(null)
    const [discovered, setDiscovered] = useState(null)
    const [discoverySearch, setDiscoverySearch] = useState('')
    const [discovering, setDiscovering] = useState(false)
    const [picked, setPicked] = useState([])
    const [manual, setManual] = useState('')
    const [plan, setPlan] = useState(null)
    const [key, setKey] = useState('')
    const [compatEdits, setCompatEdits] = useState({})
    // 只有明确加载保存结果时才清空兼容性草稿；权限复核也会签发新会话。
    const writable = opened !== null && writeAllowed(opened)
    const routeDirty = writable && draft !== null && (!equal(draft, initialTexts(opened.profile, routeFields)) || Object.keys(compatEdits).length > 0)
    const dirty = writable && (routeDirty || key !== '' || manual !== '' || picked.length > 0)
    const owner = useRef(null)
    const exitBatch = () => { setSelection(null); setBatchStatus('') }
    useEffect(() => {
      if (!managing || plan || actionError || renaming || menuOpen || typeof document === 'undefined') return
      const escape = event => {
        if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
        if (event.target?.dataset?.modelFilter && event.target.value) return
        if (!owner.current?.closest?.('.dsh-model-content')?.contains(event.target) && event.target !== document.body) return
        event.preventDefault(); event.stopImmediatePropagation()
        if (!busy) exitBatch()
      }
      document.addEventListener('keydown', escape, true)
      return () => document.removeEventListener('keydown', escape, true)
    }, [managing, busy, plan, actionError, renaming, menuOpen])
    useLeaveGuard(model === null && dirty, tr, owner)

    const load = async () => {
      const res = await rpcCall('models3-open', { route: row.route })
      if (!res.ok) { setError(res.error || 'operation-failed'); return }
      setOpened(res.value); setError(''); setCompatEdits({})
      setDraft(initialTexts(res.value.profile, routeFields))
    }
    const updateScope = (scope) => {
      setOpened((current) => ({ ...current, ...scope }))
      onScope(scope)
    }
    const reportFailure = (error, report = setError) => {
      report(error)
      return refreshWriteScope(error, updateScope, row.route)
    }
    useEffect(() => { let alive = true; rpcCall('models3-open', { route: row.route }).then((res) => { if (!alive) return; if (!res.ok || !res.value) { setError(res?.error || 'operation-failed'); return }; setOpened(res.value); setDraft(initialTexts(res.value.profile, routeFields)) }); return () => { alive = false } }, [row.route])

    const saved = (result) => {
      if (replacement && result?.restoreToken) {
        setBatchUndo({ token: result.restoreToken, ids: replacement.removableModelIds, replaced: true })
      }
      setReplacement(null)
      setModel(null); setDiscovered(null); setPicked([]); setManual(''); setKey(''); setError(''); void load(); reload() }

    if (!opened || !draft) {
      if (error && !opened) return el('div', { style: card, role: 'alert' }, el(ErrorText, { error }),
        el('div', { style: actions },
          el(Button, { id: 'model-route-retry', onClick: () => { setError(''); void load() } }, tr('common.retry'))))
      return el('div', { style: card }, el('p', { role: 'status' }, tr('models.smart.loading')))
    }
    const fields = routeFields
    const blockedTitle = writeScopeTitle(tr, opened)
    const targetDraftChanged = String(draft.baseURL ?? '') !== String(opened.profile?.baseURL ?? '') || (draft.api ?? '') !== (opened.profile?.api ?? '')
    const prepare = async (endpoint, payload, kind) => {
      setError('')
      const report = kind === 'remove' ? setActionError : setError
      try {
        const res = await rpcCall(endpoint, payload)
        if (!res.ok) await reportFailure(res.error, report)
        else setPlan({ ...res.value, kind })
      } catch (_) { report('operation-failed') }
    }
    const requestDiscovery = async () => {
      const res = await rpcCall('models3-discover', { sessionId: opened.sessionId })
      if (!res.ok) {
        if (res.error === 'credential-authorization-required') {
          const preview = await rpcCall('models3-authorization-preview', { sessionId: opened.sessionId })
          if (!preview.ok) { await reportFailure(preview.error); return }
          setPlan({ ...preview.value, kind: 'authorization' })
          return
        }
        await reportFailure(res.error)
        return
      }
      // 重新发现不清空已有勾选：新列表之外的选择会以「筛选外」摘要显式呈现。
      setDiscoverySearch(''); setDiscovered(res.value.candidates || [])
    }
    const discoverRoute = async () => {
      if (discovering || busy) return
      setDiscovering(true); setError(''); setResetStatus('')
      try { await requestDiscovery() }
      catch (_) { setError('operation-failed') } finally { setDiscovering(false) }
    }
    const prepareDiscoveryReset = async () => {
      setMenuOpen(false); setBusy(true); setError(''); setResetStatus(''); setNotice('')
      try {
        const result = await rpcCall('credential-grants', {})
        const scope = opened.credentialAuthorization
        const record = result.ok && Array.isArray(result.value) && result.value.find(item => item.purpose === 'models' &&
          item.provider === row.route && item.ref === scope.ref && item.kind === scope.kind && item.target === scope.target)
        if (!record?.id) { setResetStatus('failed'); return }
        setPlan({ kind: 'resetDiscovery', id: record.id, target: record.target, ref: record.ref })
      } catch (_) { setResetStatus('failed') } finally { setBusy(false) }
    }
    const resetDiscovery = async () => {
      setBusy(true); setError('')
      try {
        const result = await rpcCall('credential-grant-revoke', { id: plan.id })
        if (!result.ok) { setResetStatus('failed'); return }
        setOpened(current => ({ ...current, credentialAuthorization: { ...current.credentialAuthorization, granted: false } }))
        setResetStatus('done')
      } catch (_) { setResetStatus('failed') } finally { setPlan(null); setBusy(false) }
    }
    const authorizeAndDiscover = async (authorization) => {
      if (busy || !writable) return
      setBusy(true); setError('')
      try {
        const committed = await rpcCall('models3-authorization-commit', { planId: authorization.planId })
        if (!committed.ok) { setPlan(null); await reportFailure(committed.error); return }
        setOpened((current) => current ? { ...current, credentialAuthorization: {
          ...(current.credentialAuthorization ?? {}), granted: true,
          ...(authorization.scope ? { target: authorization.scope.target, kind: authorization.scope.kind, ref: authorization.scope.ref, purpose: 'models' } : {}),
        } } : current)
        setPlan(null)
        await requestDiscovery()
      } catch (_) { setPlan(null); setError('operation-failed') } finally { setBusy(false) }
    }
    const saveRoute = async (confirmTargetChange = false) => {
      if (!writable) return
      setError('')
      let patch
      try { patch = parseDraft(draft, opened.profile, fields) } catch (_) { setError('schema-invalid'); return }
      setBusy(true)
      try {
        const res = await rpcCall('models3-save-route', { sessionId: opened.sessionId, ...patch, ...compatPayload(compatEdits),
          ...(confirmTargetChange ? { confirmTargetChange: true } : {}) })
        if (!res.ok) {
          if (res.error === 'target-change-confirmation-required') {
            setPlan({ kind: 'targetChange', route: row.route, beforeBaseURL: opened.profile?.baseURL ?? '', afterBaseURL: draft.baseURL ?? '',
              beforeApi: opened.profile?.api ?? '', afterApi: draft.api ?? '' })
            return
          }
          setPlan(null); await reportFailure(res.error)
        } else { setPlan(null); saved() }
      } catch (_) { setError('operation-failed') } finally { setBusy(false) }
    }
    const syncAvailability = (ids, disabled) => {
      setOpened(current => {
        if (!current || current.sessionId !== opened.sessionId) return current
        const states = new Map((current.modelAvailability ?? []).map(entry => [entry.id, entry]))
        for (const id of ids) states.set(id, { id, enabled: !disabled.has(id) })
        return { ...current, modelAvailability: [...states.values()] }
      })
    }
    const commitAvailability = async (preview) => {
      const result = await rpcCall('models3-enabled-commit', { planId: preview.planId })
      if (!result.ok) return reportFailure(result.error, setActionError)
      if (preview.modelId !== undefined) {
        syncAvailability([preview.modelId], new Set(preview.enabled ? [] : [preview.modelId]))
      }
      reload()
    }
    const changeAvailability = async (enabled, modelId) => {
      if (!writeAllowed(opened)) return
      setEnabledHelp(null); setBusy(true); setError('')
      try {
        const preview = await rpcCall('models3-enabled-preview', { sessionId: opened.sessionId, enabled, ...(modelId === undefined ? {} : { modelId }) })
        if (!preview.ok) { await reportFailure(preview.error, setActionError); return }
        // A host running the older endpoint ignores modelId and returns a provider-wide plan.
        if (preview.value.modelId !== modelId) { setActionError('model-availability-preview-unsupported'); return }
        if (!enabled && preview.value.references?.length) { setPlan({ ...preview.value, kind: 'availability' }); return }
        await commitAvailability(preview.value)
      } catch (_) { setActionError('operation-failed') } finally { setBusy(false) }
    }
    const models = replacement ? [] : opened.profile?.models ?? []
    const matching = models.filter(x => (x.id + ' ' + (x.name ?? '')).toLowerCase().includes(search.trim().toLowerCase()))
    const disabledIds = new Set(opened.modelAvailability?.filter(item => !item.enabled).map(item => item.id))
    const isModelEnabled = id => !disabledIds.has(id)
    const visibleIds = [...new Set(matching.map(item => item.id))]
    const selectedIds = managing ? [...new Set(models.map(item => item.id))].filter(id => selection.has(id)) : []
    const visibleCount = visibleIds.filter(id => selection?.has(id)).length
    const allVisible = visibleCount > 0 && visibleCount === visibleIds.length
    const hiddenCount = selectedIds.length - visibleCount
    const selectModels = (ids, checked) => {
      if (busy || !managing) return
      const next = new Set(selection)
      for (const id of ids) { if (checked) next.add(id); else next.delete(id) }
      setBatchStatus(''); setSelection(next)
    }
    const toEnable = selectedIds.filter(id => !isModelEnabled(id))
    const toDisable = selectedIds.filter(isModelEnabled)
    const batchLimit = 500
    const previewBatchRemoval = async (ids = selectedIds) => {
      if (!writable || busy || !ids.length || ids.length > batchLimit || !canLeave()) return
      setBusy(true); setBatchStatus('')
      try {
        const result = await rpcCall('models3-remove-preview', { sessionId: opened.sessionId, modelIds: ids, skipReferenced: true, allowReplacement: true })
        if (!result.ok) return await reportFailure(result.error, setActionError)
        const preview = result.value
        // Never accept a provider-wide or legacy plan for a selection.
        if (!preview?.planId || preview.removeRoute || !Array.isArray(preview.removableModelIds) || !Array.isArray(preview.skippedModels) ||
            !preview.removableModelIds.every(id => ids.includes(id))) return setActionError('operation-failed')
        setPlan({ ...preview, kind: 'batchRemove' })
      } catch (_) { setActionError('operation-failed') } finally { setBusy(false) }
    }
    const previewBatchUndo = async () => {
      if (busy || !writable || !batchUndo || !canLeave()) return
      setBusy(true)
      try {
        const result = await rpcCall('models3-restore-preview', { route: row.route, restoreToken: batchUndo.token })
        if (!result.ok) return await reportFailure(result.error, setActionError)
        if (!result.value?.planId || result.value.removesRoute) return setActionError('restore-conflict')
        setPlan({ kind: 'batchUndo', planId: result.value.planId, ids: batchUndo.ids })
      } catch (_) { setActionError('operation-failed') } finally { setBusy(false) }
    }
    const changeBatchAvailability = async (enabled) => {
      if (busy || !writeAllowed(opened)) return
      const targetIds = enabled ? toEnable : toDisable
      if (!targetIds.length || targetIds.length > batchLimit) return
      setEnabledHelp(null); setBusy(true); setError(''); setNotice(''); setBatchStatus('')
      try {
        const res = await rpcCall('models3-models-enabled-batch', { sessionId: opened.sessionId, modelIds: targetIds, enabled })
        if (!res.ok) { await reportFailure(res.error, setActionError); return }
        if (!Array.isArray(res.value?.disabled)) { setActionError('operation-failed'); return }
        syncAvailability(targetIds, new Set(res.value.disabled))
        const skipped = res.value.skipped ?? []
        setSelection(new Set(skipped))
        setBatchStatus(tr(skipped.length ? 'models.smart.batchSkippedRefs' : 'models.smart.batchUpdated')
          .replace('{updated}', String(res.value.updated.length)).replace('{skipped}', String(skipped.length)))
        reload()
      } catch (_) { setActionError('operation-failed') } finally { setBusy(false) }
    }

    return el('article', { ref: owner, style: { minWidth: 0 }, 'data-testid': 'model-route-detail' },
      model ? el(ModelDetail, { owner, replacePlanId: replacement?.planId, key: model.id ?? 'new', opened, model, isNew: model.isNew === true, onBack: () => setModel(null), onSaved: saved, onScope: updateScope }) : null,
      el(WriteScopeNotice, { value: opened }),
      el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '14px', flexWrap: 'wrap' } },
        (() => {
          const titleName = draft.displayName || row.displayName || row.route
          const routeHint = String(titleName || '').toLowerCase() !== String(row.route || '').toLowerCase() ? row.route : undefined
          return el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flexWrap: 'wrap' } },
            el(ProviderIcon, { row, size: 20 }),
            el('strong', { 'data-testid': 'model-route-title', style: { minWidth: 0, maxWidth: '100%', fontSize: '16px', fontWeight: 600, overflowWrap: 'anywhere' }, title: routeHint }, titleName))
        })(),
        el('div', { style: { ...actions, position: 'relative' } },
          el(SwitchControl, {
            checked: row.enabled !== false,
            ariaCheckedBoolean: true,
            testId: 'model-route-enabled',
            ariaLabel: tr('models.smart.providerEnabled'),
            ariaDescription: tr('models.smart.enableBoundary'),
            disabled: busy || !writable,
            onMouseEnter: (event) => setEnabledHelp({ x: event.clientX, y: event.clientY }), onMouseMove: (event) => setEnabledHelp({ x: event.clientX, y: event.clientY }), onMouseLeave: () => setEnabledHelp(null),
            onFocus: (event) => { const rect = event.currentTarget.getBoundingClientRect(); setEnabledHelp({ x: rect.right, y: rect.bottom }) }, onBlur: () => setEnabledHelp(null),
            onKeyDown: (event) => { if (event.key === 'Escape') setEnabledHelp(null) },
             onClick: () => changeAvailability(row.enabled === false),
          }),
          enabledHelp ? el('div', { role: 'tooltip', 'data-testid': 'model-route-enabled-help', style: { position: 'fixed', zIndex: 1000, left: Math.max(12, enabledHelp.x - Math.min(300, enabledHelp.x - 12)), top: Math.min(enabledHelp.y + 16, window.innerHeight - 100), width: Math.max(0, Math.min(300, enabledHelp.x - 12)), boxSizing: 'border-box', padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', background: 'var(--dsw-alias-bg-overlay)', color: 'var(--dsw-alias-label-primary)', fontSize: '12px', lineHeight: '18px', overflowWrap: 'anywhere', pointerEvents: 'none' } }, tr('models.smart.enableBoundary')) : null,
          el(Button, { id: 'model-route-menu', 'aria-label': tr('models.smart.providerActions'), 'aria-expanded': menuOpen, 'aria-haspopup': 'menu', compact: true, onClick: () => setMenuOpen(!menuOpen) }, '⋯'),
          menuOpen ? el('div', { role: 'menu', style: { position: 'absolute', top: 'calc(100% + 8px)', right: 0, zIndex: 2, minWidth: '160px', maxWidth: 'min(240px, calc(100vw - 48px))', boxSizing: 'border-box', padding: '4px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '10px', background: 'var(--dsw-alias-bg-overlay)', boxShadow: '0 6px 18px var(--dsw-alias-bg-mask-drop)' }, onKeyDown: (event) => { if (event.key === 'Escape') { event.stopPropagation(); setMenuOpen(false) } }, onBlur: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false) } },
            el(Button, { id: 'model-route-rename', role: 'menuitem', disabled: !writable, title: blockedTitle, style: { width: '100%', justifyContent: 'flex-start', border: 0 }, onClick: () => { if (!writable) return; setMenuOpen(false); setRenameValue(draft.displayName || row.displayName); setRenaming(true) } }, tr('models.smart.rename')),
            opened.credentialAuthorization?.granted ? el(Button, { id: 'model-reset-discovery', role: 'menuitem', disabled: busy || discovering,
              style: { width: '100%', justifyContent: 'flex-start', textAlign: 'start', whiteSpace: 'normal', overflowWrap: 'anywhere', height: 'auto', lineHeight: '20px', border: 0 }, onClick: () => void prepareDiscoveryReset() }, tr('models.smart.resetDiscovery')) : null,
            el(Button, { id: 'model-route-delete', role: 'menuitem', danger: true, disabled: !writable, title: blockedTitle, style: { width: '100%', justifyContent: 'flex-start', border: 0, borderTop: '1px solid var(--dsw-alias-border-l2)' }, onClick: () => { if (!writable) return; setMenuOpen(false); void prepare('models3-remove-preview', { sessionId: opened.sessionId }, 'remove') } }, tr('models.smart.deleteRoute'))
          ) : null
        )
      ),
      resetStatus === 'failed' ? el('p', { role: 'alert', style: errorStyle }, tr('models.smart.resetFailed'))
        : resetStatus === 'done' ? el('p', { role: 'status', style: { ...muted, margin: '0 0 12px' } }, tr('models.smart.resetDone')) : null,

      renaming ? el(Modal, {
        open: true, title: tr('models.smart.rename'), closeLabel: tr('models.smart.cancel'), onClose: () => setRenaming(false),
        footer: el(React.Fragment, null,
          el(Button, { onClick: () => setRenaming(false) }, tr('models.smart.cancel')),
          el(Button, { id: 'model-route-rename-confirm', disabled: !renameValue.trim() || !writable, variant: 'primary', onClick: () => { if (!writable) return; setDraft({ ...draft, displayName: renameValue.trim() }); setRenaming(false) } }, tr('models.smart.renameApply'))),
      }, el('input', { autoFocus: true, style: inputStyle, value: renameValue, 'aria-label': tr('models.smart.field.displayName'), onChange: (event) => setRenameValue(event.target.value) })) : null,
      el('section', { style: { minWidth: 0, marginBottom: '24px', display: 'grid', gap: '14px' } },
        el(Field, { field: 'baseURL', value: draft.baseURL, schema: opened.schema, readOnly: !writable, onChange: (v) => { if (!busy) setDraft({ ...draft, baseURL: v }) } }),
        el('div', { style: { display: 'grid', gap: '14px' } },
          (opened.builtin || row.source === 'builtin') ? el('label', null,
            el('span', { style: labelStyle }, tr('models.smart.field.api')),
            el('input', { style: inputStyle, readOnly: true, 'aria-label': tr('models.smart.field.api'), value: opened.resolvedApi || draft.api || opened.effective?.api || opened.catalogModels?.find((entry) => entry.api)?.api || tr('models.smart.protocolUnknown') })
          ) : el(Field, { field: 'api', value: draft.api, schema: opened.schema, readOnly: !writable, onChange: (v) => { if (!busy) { setDraft({ ...draft, api: v }); setCompatEdits({}) } } }),
          // 混合协议目录（v2.0.9）：宿主在目录含 ≥2 种 api 时下发 catalogApis，提示路由级协议的覆盖语义。
          Array.isArray(opened.catalogApis) && opened.catalogApis.length > 1 ? el('p', { 'data-testid': 'model-mixed-api-hint', role: 'note', style: { ...muted, margin: 0 } }, tr('models.smart.mixedApiHint').replace('{apis}', opened.catalogApis.join(', '))) : null
        ),
        el('div', null,
          el('label', { style: labelStyle }, tr('models.smart.key')),
          opened.credentialState === 'missing' ? el('p', { role: 'status', style: { ...muted, margin: '0 0 6px' } }, tr('models.smart.keyState.' + opened.credentialState)) : null,
          el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
            el('input', { type: 'password', autoComplete: 'new-password', style: { ...inputStyle, flex: 1, minWidth: 'min(100%, 200px)' }, 'aria-label': tr('models.smart.key'), value: key, readOnly: !writable, placeholder: tr(opened.credentialState === 'configured' ? 'models.smart.keyConfiguredPlaceholder' : 'models.smart.keyReplacePlaceholder'), onChange: (e) => setKey(e.target.value) }),
            el(Button, { id: 'model-key-preview', disabled: !key.trim() || !writable || !!replacement, title: replacement ? tr('models.smart.replaceFirst') : blockedTitle, onClick: () => { if (!writable) return; void prepare('models3-credential-preview', { sessionId: opened.sessionId, shared: false }, 'credential') } }, tr('models.smart.updateKey'))
          )
        ),
        draft.api === (opened.profile.api ?? '') ? el(AdvancedCompat, { schema: opened.schema, scope: 'route', value: compatValue(opened.profile.compat, compatEdits), disabled: busy || !writable, onChange: (key, value) => setCompatEdits(updateCompat(compatEdits, opened.profile.compat, key, value)) }) : null,
      ),


      el('section', { style: { minWidth: 0, marginBottom: '16px' } },
        el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '10px', flexWrap: 'wrap' } },
          el('h4', { style: { ...muted, margin: 0, fontSize: '14px', fontWeight: 500 } }, tr('models.smart.modelList'), ' · ', models.length),
          managing ? el(Button, { id: 'model-batch-exit', disabled: busy, onClick: exitBatch }, tr('models.smart.batchExit')) : el('div', { style: actions },
            models.length ? el(Button, { id: 'model-batch-enter', disabled: busy || discovering || !writable, title: blockedTitle,
              onClick: () => setSelection(new Set()) }, el(RowIcon, { kind: 'batch' }), tr('models.smart.batchManage')) : null,
            el(Button, { id: 'model-add', disabled: !writable, title: blockedTitle, onClick: () => { if (!writable) return; if (canLeave()) setModel({ isNew: true }) } }, '＋ ' + tr('models.smart.newModel')),
            el(Button, { id: 'model-discover', disabled: discovering || busy || targetDraftChanged, title: targetDraftChanged ? tr('models.smart.saveTargetBeforeDiscover') : undefined, onClick: () => void discoverRoute() }, discovering ? tr('models.smart.loading') : tr('models.smart.discover'))
          )
        ),

        // Discovered models picker
        discovered !== null ? (() => {
          const term = discoverySearch.trim().toLowerCase()
          const visible = discovered.filter((x) => (x.id + ' ' + (x.name ?? '')).toLowerCase().includes(term))
          const pickable = visible.filter((x) => !models.some((m) => m.id === x.id)).map((x) => x.id)
          const hiddenPicks = picked.filter((id) => !discovered.some((x) => x.id === id))
          return el(Modal, {
            open: true,
            title: tr('models.smart.discover'),
            closeLabel: tr('models.smart.cancel'),
            onClose: () => { if (!busy) { setDiscovered(null); setPicked([]) } },
            footer: el(React.Fragment, null,
              el(Button, { disabled: busy, onClick: () => { setDiscovered(null); setPicked([]) } }, tr('models.smart.cancel')),
              el(Button, { id: 'model-add-batch', disabled: busy || picked.length === 0 || !writable, title: blockedTitle, variant: 'primary', onClick: async () => {
                if (!writable) return
                setBusy(true); setError('')
                try {
                  const res = await rpcCall('models3-add-models', { sessionId: opened.sessionId, modelIds: picked, ...(replacement ? { replacePlanId: replacement.planId } : {}) })
                  if (!res.ok) await reportFailure(res.error); else saved(res.value)
                } catch (_) { setError('operation-failed') } finally { setBusy(false) }
              } }, tr(replacement ? 'models.smart.replaceSave' : 'models.smart.add'))
            ),
          }, el('div', { 'data-testid': 'model-discovery' },
            replacement ? el('p', { style: muted }, tr('models.smart.replaceHint')) : null,
            modelFilter(tr, 'model-discovery-search', discoverySearch, setDiscoverySearch, visible.length, discovered.length),
            el('div', { style: { ...actions, marginBottom: '8px' } },
              // 全选只并集当前可见且未添加的候选，不会丢弃搜索前已勾选的项。
              el(Button, { compact: true, disabled: busy || !writable, onClick: () => setPicked([...new Set([...picked, ...pickable])]) }, tr('models.smart.selectAll')),
              el(Button, { compact: true, disabled: busy, onClick: () => setPicked([]) }, tr('models.smart.clear'))
            ),
            picked.length > 0 ? el('div', { 'data-testid': 'model-discovery-selected', style: { ...muted, marginBottom: '8px', lineHeight: '18px' } },
              el('span', null, tr('models.smart.selectedCount').replace('{count}', String(picked.length))),
              hiddenPicks.length > 0 ? el('span', null, ' · ', tr('models.smart.hiddenPicks').replace('{count}', String(hiddenPicks.length)),
                el(Button, { id: 'model-discovery-remove-hidden', compact: true, style: { marginLeft: '6px' }, onClick: () => setPicked((current) => current.filter((id) => !hiddenPicks.includes(id))) }, tr('models.smart.removeHiddenPicks'))) : null
            ) : null,
            el('div', { style: { maxHeight: 'min(360px, 45dvh)', overflowY: 'auto' } },
              visible.length === 0 ? el('p', { 'data-testid': 'model-discovery-no-match', role: 'status', style: { ...muted, margin: '2px 0' } }, tr('models.smart.noSearchMatch')) : null,
              ...visible.map((x) => el('label', { key: x.id, style: { display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 4px', fontSize: '13px', borderBottom: '1px solid var(--dsw-alias-border-l2)' } },
                el('input', { type: 'checkbox', checked: picked.includes(x.id), disabled: busy || !writable || models.some((m) => m.id === x.id), onChange: (e) => setPicked(e.target.checked ? [...picked, x.id] : picked.filter((id) => id !== x.id)) }),
                el('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, x.id), models.some((m) => m.id === x.id) ? el('span', { style: svcBadgeStyle('neutral') }, tr('models.smart.added')) : null
              ))
            ),
            el(ErrorText, { error })
          ))
        })() : null,

        batchUndo ? el('div', { style: { ...actions, ...muted, marginBottom: '8px' }, role: 'status' },
          tr(batchUndo.replaced ? 'models.smart.replaced' : 'models.smart.batchDeleted').replace('{count}', String(batchUndo.ids.length)),
          el(Button, { id: 'model-batch-undo', compact: true, disabled: busy || !writable, onClick: () => void previewBatchUndo() }, tr(batchUndo.replaced ? 'models.smart.undoReplace' : 'models.smart.batchUndo')),
          el(Button, { compact: true, disabled: busy, onClick: () => setBatchUndo(null) }, tr('models.smart.dismissAction'))) : null,
        models.length > 5 || search ? modelFilter(tr, 'model-added-search', search, setSearch, matching.length, models.length) : null,
        managing ? el('div', { className: 'dsh-model-batch', role: 'group', 'aria-label': tr('models.smart.batchActions'), 'data-testid': 'model-batch-actions' },
          el('label', { style: { ...actions, cursor: 'pointer' } },
            el('input', { type: 'checkbox', 'data-testid': 'model-batch-all', checked: allVisible, disabled: busy || !visibleIds.length,
              ref: node => { if (node) node.indeterminate = visibleCount > 0 && !allVisible },
              onChange: event => selectModels(visibleIds, event.target.checked) }),
            tr(search.trim() ? 'models.smart.batchMatches' : 'models.smart.batchAll')),
          el('span', { role: 'status', style: muted }, tr('models.smart.selectedCount').replace('{count}', String(selectedIds.length)),
            hiddenCount ? ' · ' + tr('models.smart.hiddenPicks').replace('{count}', String(hiddenCount)) : null),
          el(Button, { id: 'model-batch-clear', compact: true, disabled: busy || !selectedIds.length,
            onClick: () => { setSelection(new Set()); setBatchStatus('') } }, tr('models.smart.batchClear')),
          el('div', { style: { ...actions, marginInlineStart: 'auto' } },
            el(Button, { id: 'model-enable-all', compact: true, disabled: busy || !writable || !toEnable.length || toEnable.length > batchLimit,
              title: blockedTitle, onClick: () => void changeBatchAvailability(true) }, tr('models.smart.batchEnable')),
            el(Button, { id: 'model-disable-all', compact: true, disabled: busy || !writable || !toDisable.length || toDisable.length > batchLimit,
              title: blockedTitle, onClick: () => void changeBatchAvailability(false) }, tr('models.smart.batchDisable')),
            el('span', { 'aria-hidden': true, style: { height: '16px', borderInlineStart: '1px solid var(--dsh-svc-border-strong)' } }),
            el(Button, { id: 'model-batch-delete', compact: true, danger: true, disabled: busy || !writable || !selectedIds.length || selectedIds.length > batchLimit,
              title: blockedTitle, onClick: () => void previewBatchRemoval() }, el(RowIcon, { kind: 'delete' }), tr('models.smart.remove'))),
          selectedIds.length > batchLimit || batchStatus ? el('span', { role: 'status', style: { ...muted, flexBasis: '100%' }, 'data-testid': selectedIds.length > batchLimit ? 'model-batch-limit' : 'model-batch-status' },
            selectedIds.length > batchLimit ? tr('models.smart.batchLimit') : batchStatus) : null
        ) : null,
        search && !matching.length ? el('p', { role: 'status', style: muted, 'data-testid': 'model-added-no-match' }, tr('models.smart.noSearchMatch')) : null,
        matching.length ? el('div', { className: 'dsh-model-list' }, matching.map((item, index) =>
          managing ? el('label', { key: item.id + ':' + index, className: 'dsh-model-row dsh-model-choice', 'data-selected': selection.has(item.id) },
            el('input', { type: 'checkbox', checked: selection.has(item.id), disabled: busy, 'data-testid': 'model-pick-' + item.id,
              onChange: event => selectModels([item.id], event.target.checked) }),
            modelRowCopy(item, managing, tr),
            el('span', { className: 'dsh-model-state', 'data-enabled': isModelEnabled(item.id) }, tr(isModelEnabled(item.id) ? 'models.smart.batchEnabled' : 'models.smart.batchDisabled'))
          ) : el('div', { key: item.id + ':' + (item.api ?? index), className: 'dsh-model-row' },
            modelRowCopy(item, managing, tr),
            el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
              el(Button, { id: 'model-test-' + item.id, compact: true, title: tr('models.smart.test'), 'aria-label': tr('models.smart.test') + ' ' + item.id, style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-secondary)', padding: '4px' }, disabled: busy, onClick: () => {
                // 可能计费的真实调用：先出确认卡（内容/预算/超时/费用），确认后才提交。
                setError(''); setNotice('')
                void prepare('models3-test-preview', { sessionId: opened.sessionId, modelId: item.id }, 'test')
              } }, el(RowIcon, { kind: 'test' })),
              el(Button, { id: 'model-open-' + item.id, compact: true, title: tr('models.smart.edit'), 'aria-label': tr('models.smart.edit') + ' ' + item.id, style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-secondary)', padding: '4px' }, onClick: () => { if (canLeave()) setModel(item) } }, el(RowIcon, { kind: 'edit' })),
              el(Button, { id: 'model-delete-' + item.id, compact: true, title: writable ? tr('models.smart.remove') : blockedTitle, 'aria-label': tr('models.smart.remove') + ' ' + item.id, disabled: !writable, style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-secondary)', padding: '4px' }, onClick: () => { if (!writable) return; if (models.length === 1) void previewBatchRemoval([item.id]); else void prepare('models3-remove-preview', { sessionId: opened.sessionId, modelIds: [item.id] }, 'remove') } }, el(RowIcon, { kind: 'delete' })),
              el(SwitchControl, {
                checked: isModelEnabled(item.id),
                ariaCheckedBoolean: true,
                testId: 'model-enabled-' + item.id,
                ariaLabel: tr('models.smart.modelEnabled') + ' ' + item.id,
                disabled: busy || !writable,
                onClick: () => changeAvailability(!isModelEnabled(item.id), item.id),
              })
            )
          )
        )) : null,
        replacement ? el('div', { 'data-testid': 'model-replace-draft', style: { ...subCard, ...actions, justifyContent: 'space-between' } },
          el('div', { role: 'status', style: { ...muted, flex: '1 1 240px', lineHeight: '20px' } },
            el('strong', { style: { display: 'block', color: 'var(--dsh-svc-text)', fontSize: '13px' } }, tr('models.smart.replaceTitle')), tr('models.smart.replaceDraft')),
          el(Button, { id: 'model-replace-cancel', compact: true, disabled: busy || discovering, onClick: () => setReplacement(null) }, tr('models.smart.replaceCancel'))
        ) : models.length === 0 ? el('p', { style: { ...muted, textAlign: 'center', padding: '8px 0' } }, tr('models.smart.noModels')) : null
      ),

      el('div', { style: { ...actions, marginTop: '12px' } },
        routeDirty ? el('span', { role: 'status', style: muted }, tr('models.smart.unsaved')) : null,
        writable ? el(Button, { id: 'model-route-save', disabled: busy || !routeDirty || !!replacement, title: replacement ? tr('models.smart.replaceFirst') : undefined, variant: routeDirty && !replacement ? 'primary' : 'neutral', onClick: () => void saveRoute(false) }, tr('models.smart.saveRoute')) : null,
      ),

      // Plan execution modal / card
      plan?.kind === 'resetDiscovery' ? el(Modal, {
        open: true, title: tr('models.smart.resetDiscovery'), closeLabel: tr('models.smart.cancel'), onClose: () => { if (!busy) setPlan(null) },
        footer: el(React.Fragment, null,
          el(Button, { id: 'model-reset-cancel', 'data-modal-autofocus': '', disabled: busy, onClick: () => setPlan(null) }, tr('models.smart.cancel')),
          el(Button, { id: 'model-reset-confirm', variant: 'primary', disabled: busy, onClick: () => void resetDiscovery() }, tr('models.smart.resetConfirm'))),
      }, el('div', { style: confirmationStyle },
        el('div', null, tr('models.smart.resetHint')),
        confirmationDetails([[tr('models.smart.authorizationRef'), plan.ref], [tr('models.smart.authorizationTarget'), visibleTarget(plan.target)]]))) : plan?.kind === 'authorization' ? el(Modal, {
        open: true, title: tr('models.smart.authorizationTitle').replace('{provider}', () => plan.displayName || plan.provider || row.displayName || row.route),
        closeLabel: tr('models.smart.cancel'), onClose: () => { if (!busy) setPlan(null) },
        footer: el(React.Fragment, null,
          el(Button, { id: 'model-authorization-cancel', 'data-modal-autofocus': '', disabled: busy, onClick: () => setPlan(null) }, tr('models.smart.cancel')),
          el(Button, { id: 'model-authorization-confirm', variant: 'primary', disabled: busy || !writable, onClick: () => void authorizeAndDiscover(plan) }, tr('models.smart.authorizationConfirm'))),
      }, el('div', { 'data-testid': 'model-authorization-preview', style: confirmationStyle },
        el('div', null, tr('models.smart.authorizationPrompt')),
        confirmationDetails([
          [tr('models.smart.authorizationProvider'), plan.provider || '—'],
          [tr('models.smart.authorizationRef'), plan.ref || '—'],
          [tr('models.smart.authorizationTarget'), visibleTarget(plan.target)],
          [tr('models.smart.authorizationKind'), plan.scope?.kind || '—'],
        ]),
        el('div', { style: { ...muted, lineHeight: '18px' } }, tr('models.smart.authorizationBoundary')))) : plan?.kind === 'targetChange' ? el(Modal, {
        open: true, title: tr('models.smart.targetChangeTitle'), closeLabel: tr('models.smart.cancel'), onClose: () => { if (!busy) setPlan(null) },
        footer: el(React.Fragment, null,
          el(Button, { id: 'model-target-cancel', 'data-modal-autofocus': '', disabled: busy, onClick: () => setPlan(null) }, tr('models.smart.cancel')),
          el(Button, { id: 'model-target-change-confirm', variant: 'primary', disabled: busy || !writable, onClick: () => void saveRoute(true) }, tr('models.smart.targetChangeConfirm'))),
      }, el('div', { 'data-testid': 'model-target-change', style: confirmationStyle },
        el('div', null, tr('models.smart.targetChangePrompt')),
        confirmationDetails([
          [tr('models.smart.targetChangeBefore'), (plan.beforeApi || '—') + ' · ' + (plan.beforeBaseURL || '—')],
          [tr('models.smart.targetChangeAfter'), (plan.afterApi || '—') + ' · ' + (plan.afterBaseURL || '—')],
        ]),
        el('div', { style: { ...muted, lineHeight: '18px' } }, tr('models.smart.targetChangeConsequence')))) : plan?.kind === 'batchUndo' ? el(Modal, {
        open: true, title: tr(batchUndo?.replaced ? 'models.smart.undoReplace' : 'models.smart.batchUndo'), closeLabel: tr('models.smart.cancel'), onClose: () => { if (!busy) setPlan(null) },
        footer: el(React.Fragment, null,
          el(Button, { 'data-modal-autofocus': '', disabled: busy, onClick: () => setPlan(null) }, tr('models.smart.cancel')),
          el(Button, { id: 'model-batch-restore', variant: 'primary', disabled: busy || !writable, onClick: async () => {
            if (busy || !writable) return
            setBusy(true)
            try {
              const result = await rpcCall('models3-restore-commit', { planId: plan.planId })
              if (!result.ok) return await reportFailure(result.error, setActionError)
              setBatchUndo(null); setBatchStatus(''); setNotice(tr('models.smart.batchRestored'))
              await load(); reload()
            } catch (_) { setActionError('operation-failed') } finally { setBusy(false); setPlan(null) }
          } }, tr('models.smart.confirm'))),
      }, el('p', null, tr(batchUndo?.replaced ? 'models.smart.undoReplaceHint' : 'models.smart.batchUndoHint').replace('{route}', () => row.route)),
        el('div', { style: { ...subCard, maxHeight: '32dvh', overflowY: 'auto', overflowWrap: 'anywhere' } }, ...plan.ids.map(id => el('code', { key: id, style: { display: 'block' } }, id)))
      ) : plan?.kind === 'batchRemove' ? el(Modal, {
        open: true, title: tr(plan.replacement ? 'models.smart.replaceTitle' : 'models.smart.batchDeleteTitle'), closeLabel: tr('models.smart.cancel'), onClose: () => { if (!busy) setPlan(null) },
        footer: el(React.Fragment, null,
          el(Button, { id: 'model-batch-cancel', 'data-modal-autofocus': '', disabled: busy, onClick: () => setPlan(null) }, tr('models.smart.cancel')),
          el(Button, { id: 'model-plan-confirm', variant: plan.replacement ? 'primary' : 'danger', disabled: busy || !writable || plan.blocked || !plan.removableModelIds.length,
            onClick: async () => {
              if (busy || !writable || plan.blocked || !plan.removableModelIds.length) return
              if (plan.replacement) {
                setReplacement(plan); setPlan(null); setSearch(''); setBatchUndo(null); exitBatch()
                return
              }
              setBusy(true)
              try {
                const result = await rpcCall('models3-remove-commit', { planId: plan.planId })
                if (!result.ok) return await reportFailure(result.error, setActionError)
                setSelection(new Set(plan.skippedModels.map(item => item.id)))
                if (result.value?.restoreToken) setBatchUndo({ token: result.value.restoreToken, ids: plan.removableModelIds })
                else setBatchStatus(tr('models.smart.batchDeleted').replace('{count}', String(plan.removableModelIds.length)))
                await load(); reload()
              } catch (_) { setActionError('operation-failed') } finally { setBusy(false); setPlan(null) }
            } }, tr(plan.replacement ? 'models.smart.replaceStart' : 'models.smart.batchDeleteCount').replace('{count}', String(plan.removableModelIds.length)))),
      }, el('div', { 'data-testid': 'model-batch-preview', style: { fontSize: '13px', overflowWrap: 'anywhere' } },
        plan.removableModelIds.length ? el('p', null, tr(plan.replacement ? 'models.smart.replacePreview' : 'models.smart.batchDeleteHint').replace('{route}', () => row.route).replace('{remaining}', String(plan.remainingCount))) : null,
        plan.removableModelIds.length ? el('div', { style: { ...subCard, maxHeight: '24dvh', overflowY: 'auto' } },
          ...plan.removableModelIds.map(id => el('code', { key: id, style: { display: 'block', lineHeight: '22px' } }, id))) : null,
        plan.skippedModels.length ? el('div', { role: 'note' }, tr('models.smart.batchProtected').replace('{count}', String(plan.skippedModels.length)),
          el('div', { style: { ...muted, maxHeight: '18dvh', overflowY: 'auto' } }, ...plan.skippedModels.map(item => el('div', { key: item.id }, item.id,
            ...(item.references ?? []).map(ref => ' · ' + tr('models.smart.referenceKind.' + ref.kind)))))) : null,
        !plan.removableModelIds.length ? el('p', { role: 'alert' }, tr('models.smart.batchNone')) : null
      )) : plan?.kind === 'remove' ? el(Modal, {
        open: true, title: tr(plan.removeRoute ? 'models.smart.deleteRoute' : 'models.smart.deleteModelTitle'), closeLabel: tr('models.smart.cancel'), onClose: () => { if (!busy) setPlan(null) },
        footer: el(React.Fragment, null,
           el(Button, { 'data-modal-autofocus': '', disabled: busy, onClick: () => setPlan(null) }, tr('models.smart.cancel')),
          el(Button, { id: 'model-plan-confirm', danger: true, disabled: busy || plan.blocked || !writable, title: blockedTitle, onClick: async (event) => {
            event?.stopPropagation?.()
             if (busy || plan.blocked || !writable) return
             setBusy(true); setError('')
            try {
              const res = await rpcCall('models3-remove-commit', { planId: plan.planId })
               if (!res.ok) { setPlan(null); await reportFailure(res.error, setActionError) }
              else if (plan.removeRoute) { setPlan(null); onBack() }
               else { setPlan(null); await load(); if (onModelsChanged) onModelsChanged(row); else reload() }
             } catch (_) { setActionError('operation-failed'); setPlan(null) } finally { setBusy(false) }
          } }, tr('models.smart.remove'))),
      }, el('div', { 'data-testid': 'model-plan' },
        el('p', { style: { fontSize: '14px', margin: '0 0 12px' } }, tr(plan.removeRoute ? 'models.smart.deleteRoutePrompt' : 'models.smart.deleteModelPrompt')),
        plan.removeRoute ? el('code', { style: { display: 'block', marginBottom: '8px', overflowWrap: 'anywhere' } }, plan.route) : null,
        ...(plan.modelsRemoved ?? []).map((id) => el('code', { key: id, style: { display: 'block', fontSize: '13px', overflowWrap: 'anywhere', marginBottom: '8px' } }, id)),
        (plan.references ?? []).length ? el('div', { role: 'alert', 'data-testid': 'model-removal-conflicts', style: { color: 'var(--dsw-alias-state-error-primary)', fontSize: '13px', overflowWrap: 'anywhere' } },
          el('b', null, tr('models.smart.removalConflicts')),
          el('ul', { style: { margin: '8px 0', paddingLeft: '20px' } }, ...plan.references.map((reference, index) => el('li', { key: index }, tr('models.smart.referenceKind.' + reference.kind) + '：', el('code', null, reference.provider + ' / ' + reference.model)))),
          el('p', { style: { margin: '8px 0' } }, tr('models.smart.resolveRemovalConflicts'))) : null,
        plan.blocked ? el('p', { role: 'alert', style: { ...muted, color: 'var(--dsw-alias-state-error-primary)' } }, tr('models.smart.error.removal-blocked')) : null
       )) : plan?.kind === 'availability' ? el(Modal, {
         open: true, title: tr(plan.modelId === undefined ? 'models.smart.disableProviderTitle' : 'models.smart.disableModelTitle').replace('{target}', () => plan.modelId ?? (plan.route || row.route)),
         closeLabel: tr('models.smart.dismissAction'), onClose: () => { if (!busy) setPlan(null) },
         footer: el(React.Fragment, null,
           el(Button, { id: 'model-disable-cancel', 'data-modal-autofocus': '', disabled: busy, onClick: () => setPlan(null) }, tr('models.smart.cancel')),
           el(Button, { id: 'model-plan-confirm', danger: true, disabled: busy || !writable, title: blockedTitle, onClick: async () => {
             if (busy || !writable) return
             setBusy(true)
             try { await commitAvailability(plan) }
             catch (_) { setActionError('operation-failed') }
             finally { setPlan(null); setBusy(false) }
           } }, tr(plan.modelId === undefined ? 'models.smart.disableProvider' : 'models.smart.disableModel'))),
       }, el('div', { 'data-testid': 'model-availability-references', style: { overflowWrap: 'anywhere' } },
         el('p', { style: { ...muted, margin: '0 0 6px' } }, tr(plan.modelId === undefined ? 'models.smart.disableBoundary' : 'models.smart.disableModelBoundary')),
         el('b', null, tr('models.smart.disableReferences')),
         el('ul', { style: { margin: '8px 0', paddingInlineStart: '20px' } }, ...(plan.references ?? []).map((reference, index) => el('li', { key: index }, tr('models.smart.referenceKind.' + reference.kind) + '：', el('code', null, reference.provider + ' / ' + reference.model))))
       )) : plan ? el('section', { style: { ...subCard, marginTop: '12px' }, 'data-testid': 'model-plan' },
         el('h4', { style: { margin: '0 0 6px 0', fontSize: '13px' } }, tr(plan.kind === 'test' ? 'models.smart.test' : 'models.smart.consequences')),
         el('p', { style: { ...muted, overflowWrap: 'anywhere' } }, plan.route || row.displayName),
        // 真实调用：固定内容、token 上限、超时与计费边界。
        plan.kind === 'test' ? el('div', { 'data-testid': 'model-test-details' },
          el('p', { style: { ...muted, margin: '0 0 6px' } }, tr('models.smart.testBoundary')),
          el('code', { style: { fontSize: '12px', display: 'block', marginBottom: '4px', overflowWrap: 'anywhere' } }, (plan.text ?? 'ping') + ' · maxTokens=' + plan.maxTokens + ' · ' + plan.timeoutMs + 'ms'),
          plan.mayCharge === true ? el('small', { style: { ...muted, display: 'block' } }, tr('models.smart.testMayCharge')) : null) : null,
         plan.kind === 'restore' ? el('p', { style: muted }, tr('models.smart.credentialRetained')) : null,
         plan.kind === 'credential' ? el('div', { 'data-testid': 'model-credential-consequences', style: { fontSize: '13px', lineHeight: '20px', overflowWrap: 'anywhere' } },
           plan.shared ? el(React.Fragment, null,
             el('p', { role: 'note', style: { color: 'var(--dsw-alias-state-warn-primary)' } }, tr('models.smart.keySharedConsequence')),
             el('p', null, tr('models.smart.keySharedChannels'), '：', el('code', null, (plan.users ?? []).join(', ') || '—')),
             plan.quotaUsers?.length ? el('p', null, tr('models.smart.keyQuotaCards'), '：', el('code', null, plan.quotaUsers.join(', '))) : null,
             el('p', { style: muted }, tr('models.smart.keySharedExternal')),
             plan.grantUsersUnavailable ? el('p', { role: 'alert', style: { ...muted, color: 'var(--dsw-alias-state-error-primary)' } }, tr('models.smart.keyGrantUnavailable'))
               : (plan.grantUsers ?? []).length ? el('div', { 'data-testid': 'model-credential-grant-users' },
                 el('p', { style: { margin: '4px 0' } }, tr('models.smart.keyGrantHolders'), '：'),
                 el('ul', { style: { margin: '4px 0', paddingLeft: '20px' } }, ...(plan.grantUsers ?? []).map((entry, index) => el('li', { key: index },
                  tr('models.smart.grantPurpose.' + (['models', 'quota'].includes(entry.purpose) ? entry.purpose : 'other')) + ' · ', el('code', null, entry.provider || ''), ' · ' + (entry.ref || '')))))
               : null) : el(React.Fragment, null,
             el('p', null, tr('models.smart.keyIndependent').replace('{ref}', () => plan.ref || '')),
             el('p', { style: muted }, tr('models.smart.keyIndependentConsequence'))),
           el('p', { 'data-testid': 'model-credential-grant-purpose', style: muted }, tr('models.smart.keyGrantPurpose')),
           plan.target ? el('p', { style: muted }, tr('models.smart.authorizationTarget'), '：', el('code', null, visibleTarget(plan.target))) : null
         ) : null,
        el('div', { style: actions },
          plan.kind === 'credential' && !plan.shared && opened.profile?.apiKeyEnv ? el(Button, { id: 'model-key-shared-preview', disabled: busy, onClick: () => void prepare('models3-credential-preview', { sessionId: opened.sessionId, shared: true }, 'credential') }, tr('models.smart.shared')) : null,
          el(Button, { id: 'model-plan-confirm', danger: plan.kind === 'remove' || (plan.kind === 'credential' && plan.shared), disabled: plan.blocked || busy || (!writable && plan.kind !== 'test') || (plan.kind === 'credential' && plan.shared && plan.grantUsersUnavailable), title: writable || plan.kind === 'test' ? undefined : blockedTitle, onClick: async () => {
            const kind = plan.kind
            if (!writable && kind !== 'test') return
            setBusy(true); setError('')
            if (kind === 'test') { setTestElapsed(0); setTestRunning({ modelId: plan.modelId, startedAt: Date.now() }) }
            try {
               const res = await rpcCall('models3-' + (kind === 'test' ? 'test' : kind === 'credential' ? 'credential' : 'restore') + '-commit', { planId: plan.planId, ...(kind === 'credential' ? { key } : {}) })
              setPlan(null)
              if (!res.ok) await reportFailure(res.error)
              else if (res.value.configurationFailed) { setKey(''); setNotice(tr('models.smart.keyPartial')) }
              else if (kind === 'test') {
                if (res.value.ok) setNotice(testResultText(tr, res.value)); else setError(testResultText(tr, res.value))
              }
              else if (kind === 'credential' && res.value.credentialAuthorized === false) { setNotice(tr('models.smart.keySavedGrantPending')); saved() }
               else saved()
            } catch (_) { setPlan(null); setError('operation-failed') } finally { setTestRunning(null); setBusy(false) }
          } }, tr('models.smart.confirm')),
          el(Button, { disabled: busy, onClick: () => setPlan(null) }, tr('models.smart.cancel'))
        )
      ) : null,

       actionError ? el(Modal, {
         open: true, title: tr('models.smart.actionFailed'), closeLabel: tr('models.smart.dismissAction'), onClose: () => setActionError(''),
         footer: el(Button, { id: 'model-action-error-dismiss', 'data-modal-autofocus': '', variant: 'primary', onClick: () => setActionError('') }, tr('models.smart.dismissAction')),
       }, el('p', { role: 'alert', 'data-testid': 'model-action-error', style: errorStyle }, errorMessage(tr, actionError === 'conflict' ? 'action-conflict' : actionError))) : null,
       el(ErrorText, { error }),
      notice ? el('p', { role: 'status', style: { color: notice === tr('models.smart.testFailed') ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-primary)', fontSize: '13px' } }, notice) : null,

      testRunning ? el('p', { role: 'status', 'aria-live': 'polite', 'data-testid': 'model-test-progress', style: { ...muted, fontSize: '13px', overflowWrap: 'anywhere' } }, testRunning.modelId + ' · ' + tr('models.smart.testing').replace('{seconds}', String(testElapsed))) : null,

      // Route conflict section
      error === 'conflict' ? el('section', { style: subCard, 'data-testid': 'model-route-conflict' },
        el(Button, { id: 'model-route-compare', onClick: async () => { const res = await rpcCall('models3-open', { route: row.route }); if (!res.ok) setError(res.error); else setLatestRoute(res.value) } }, tr('models.smart.compareLatest')),
        latestRoute ? el('div', { style: { marginTop: '8px' } },
          ...fields.map((field) => el('div', { key: field, style: { marginTop: '6px' } }, el('b', { style: { fontSize: '12px' } }, field), el('p', { style: muted }, tr('models.smart.latest') + ': ' + shown(latestRoute.profile[field]) + ' · ' + tr('models.smart.draft') + ': ' + shown(draft[field])), el(Button, { onClick: () => { setDraft({ ...draft, [field]: initialTexts(latestRoute.profile, fields)[field] }); setRouteConflictChoices({ ...routeConflictChoices, [field]: true }) } }, tr('models.smart.useLatest')))),
          el(Button, { id: 'model-route-rebase', style: { marginTop: '8px' }, onClick: () => { setDraft(rebaseUntouched(draft, opened.profile, latestRoute.profile, fields, routeConflictChoices)); setOpened(latestRoute); setRouteConflictChoices({}); setLatestRoute(null); setError(''); setPlan(null) } }, tr('models.smart.rebaseDraft'))
        ) : null
      ) : null
    )
  }

  function CreateRoute({ onBack, onCreated, templates = [], protocols = ['openai-completions', 'openai-responses', 'anthropic-messages'], snapshot, onScope }) {
    const writable = writeAllowed(snapshot)
    const tr = useTranslation()
    const [template, setTemplate] = useState('')
    const [id, setId] = useState('')
    const [name, setName] = useState('')
    const [api, setApi] = useState('openai-completions')
    const [url, setURL] = useState('')
    const [key, setKey] = useState('')
    const [ids, setIds] = useState('')
    const [candidateModels, setCandidateModels] = useState([])
    const [discovered, setDiscovered] = useState(null)
    // 渠道模板/在线发现都可能一次带回上百个候选（amazon-bedrock 模板实测 193 个），
    // 单靠 160px 的滚动条无法定位，故候选区带本地搜索（过滤口径见下方 modelSearchTerm）。
    const [modelSearch, setModelSearch] = useState('')
    const [picked, setPicked] = useState([])
    const [discovering, setDiscovering] = useState(false)
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')
    const [retainedRef, setRetainedRef] = useState('')
    // Match models3-create-preview on the trimmed value sent to the host.
    const routeId = id.trim()
    const routeIdValid = routeId.length <= 64 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(routeId)
    const routeIdError = !routeId && (id || error === 'route-id-required') ? 'models.smart.routeIdRequired'
      : (id && !routeIdValid) || error === 'bad-route' ? 'models.smart.routeIdInvalid' : null
    const routeIdErrorId = 'dshsvc-model-create-id-error'
    const dirty = writable && !!(id || name || url || key || ids || picked.length > 0 || api !== 'openai-completions')
    const owner = useRef(null)
    useLeaveGuard(dirty, tr, owner)

    const changed = (fn) => (e) => { fn(e.target.value); setError('') }
    const onTemplateChange = (e) => {
      const val = e.target.value
      setTemplate(val)
      setDiscovered(null)
      setModelSearch('')
      setPicked([])
      setError('')
      if (val && val !== 'custom') {
        const tmpl = templates.find((t) => t.id === val)
        if (tmpl) {
          setId(tmpl.id)
          setName(tmpl.name)
          setApi(tmpl.api || 'openai-completions')
          setURL(tmpl.baseURL || '')
          setCandidateModels(tmpl.models || [])
          return
        }
      }
      setId('')
      setName('')
      setApi('openai-completions')
      setURL('')
      setCandidateModels([])
    }

    const discoverLive = async () => {
      if (!url.trim()) { setError('schema-invalid'); return }
      setDiscovering(true); setError('')
      try {
        const res = await rpcCall('models3-discover', { baseURL: url.trim(), api, key: key.trim() })
        if (!res.ok) setError(res.error)
        // 重新发现不清空已有勾选：新列表之外的选择会以「筛选外」摘要显式呈现。
        else { setModelSearch(''); setDiscovered(res.value.candidates || []) }
      } catch (_) { setError('operation-failed') } finally { setDiscovering(false) }
    }
    const availableModels = discovered !== null ? discovered : candidateModels
    // 按 ID + 名称过滤，大小写不敏感（对齐渠道详情发现弹窗的口径，并额外 trim 首尾空白）；
    // 空查询不过滤，保持模板/发现的原始顺序。
    const modelSearchTerm = modelSearch.trim().toLowerCase()
    const visibleModels = modelSearchTerm
      ? availableModels.filter((m) => (m.id + ' ' + (m.name ?? '')).toLowerCase().includes(modelSearchTerm))
      : availableModels
    // 与渠道详情统一：全选只并集当前可见项，已勾但不可见的选择单独列出并可整体移除。
    const hiddenPicked = picked.filter((id) => !availableModels.some((m) => m.id === id))

    return el('article', { ref: owner, style: card, 'data-testid': 'model-create-route' },
      el(WriteScopeNotice, { value: snapshot }),
      el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '14px' } },
        el(Button, { onClick: () => { if (canLeave()) onBack() } }, tr('models.smart.back')),
        el('h3', { style: { margin: 0, fontSize: '14px', fontWeight: 700 } }, tr('models.smart.createRoute'))
      ),

      el('fieldset', { disabled: !writable, style: { border: 0, margin: 0, padding: 0, minWidth: 0 } },
      // Template Selector
      templates.length > 0 ? el('div', { style: { marginBottom: '12px' } },
        el('label', { style: labelStyle }, tr('models.smart.template')),
        el('select', { style: inputStyle, 'aria-label': tr('models.smart.template'), 'data-testid': 'model-create-template', value: template, onChange: onTemplateChange },
          el('option', { value: 'custom' }, tr('models.smart.templateCustom')),
          ...templates.map((t) => el('option', { key: t.id, value: t.id }, t.name + ' (' + t.id + ')'))
        )
      ) : null,

      // 混合协议模板（v2.0.9）：选中目录含多种协议的模板时提示路由级协议的覆盖语义（azure 等）。
      (() => {
        const tmpl = templates.find((t) => t.id === template)
        return tmpl !== undefined && Array.isArray(tmpl.apis) && tmpl.apis.length > 1
          ? el('p', { 'data-testid': 'model-create-mixed-api-hint', role: 'note', style: { ...muted, margin: '-6px 0 12px' } }, tr('models.smart.mixedApiHint').replace('{apis}', tmpl.apis.join(', ')))
          : null
      })(),

      // Identity & URL Grid
      el('div', { style: grid2 },
        el('div', null,
          el('label', { style: labelStyle, htmlFor: 'dshsvc-model-create-id' }, tr('models.smart.routeId')),
          el('input', {
            id: 'dshsvc-model-create-id',
            style: routeIdError ? { ...inputStyle, borderColor: 'var(--dsw-alias-state-error-primary)' } : inputStyle,
            value: id, 'aria-label': tr('models.smart.routeId'), 'aria-invalid': routeIdError ? true : undefined,
            'aria-describedby': routeIdError ? routeIdErrorId : undefined, 'aria-required': true,
            autoCapitalize: 'none', spellCheck: false, placeholder: 'my-provider-2', onChange: changed(setId),
          }),
          el('div', { id: routeIdErrorId, 'aria-live': 'polite', 'data-testid': 'model-create-id-feedback' }, routeIdError ? el('p', {
            'data-testid': 'model-create-id-error',
            style: { ...muted, color: 'var(--dsw-alias-state-error-primary)', margin: '4px 0 0' },
          }, tr(routeIdError)) : null)
        ),
        el('div', null,
          el('label', { style: labelStyle }, tr('models.smart.field.displayName')),
          el('input', { style: inputStyle, value: name, 'aria-label': tr('models.smart.field.displayName'), placeholder: 'DeepSeek, OpenAI...', onChange: changed(setName) })
        )
      ),

      el('div', { style: grid2 },
        el('div', null,
          el('label', { style: labelStyle }, tr('models.smart.field.api')),
          el('select', { style: inputStyle, 'aria-label': tr('models.smart.field.api'), value: api, onChange: changed(setApi) }, ...protocols.map((x) => el('option', { key: x }, x)))
        ),
        el('div', null,
          el('label', { style: labelStyle }, tr('models.smart.field.baseURL')),
          el('input', { style: inputStyle, value: url, 'aria-label': tr('models.smart.field.baseURL'), placeholder: api === 'google-generative-ai' ? 'https://generativelanguage.googleapis.com/v1beta' : 'https://api.openai.com/v1', onChange: changed(setURL) })
        )
      ),

      api === 'google-generative-ai' ? el('p', { 'data-testid': 'model-create-gemini-hint', role: 'note', style: muted }, tr('models.smart.geminiCreate')) : null,

      // API Key Field
      el('div', { style: { marginBottom: '12px' } },
        el('label', { style: labelStyle }, tr('models.smart.apiKey')),
        el('input', { type: 'password', autoComplete: 'new-password', style: inputStyle, value: key, placeholder: tr('models.smart.apiKeyPlaceholder'), 'aria-label': tr('models.smart.apiKey'), onChange: changed(setKey) })
      ),
      key.trim() ? el('p', { role: 'note', 'data-testid': 'model-create-key-grant', style: { ...muted, margin: '-4px 0 12px', lineHeight: '18px' } }, tr('models.smart.createKeyGrant')) : null,

      // Models Selection (Explicit checkboxes, UNCHECKED by default!)
      availableModels.length > 0 ? el('div', { style: { ...subCard, marginTop: '8px' } },
        el('p', { style: { ...labelStyle, margin: '0 0 6px 0' } }, tr('models.smart.selectModelsHint')),
        availableModels.length > 5 || modelSearch ? modelFilter(tr, 'model-create-search', modelSearch, value => { setModelSearch(value); setError('') }, visibleModels.length, availableModels.length) : null,
        el('div', { style: { maxHeight: '160px', overflowY: 'auto', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '6px', padding: '6px', background: 'var(--dsw-alias-bg-layer-2)' } },
          visibleModels.length ? visibleModels.map((m) => el('label', { key: m.id, style: { display: 'block', padding: '3px 0', fontSize: '13px' } },
            el('input', { type: 'checkbox', checked: picked.includes(m.id), onChange: (e) => setPicked(e.target.checked ? [...picked, m.id] : picked.filter((x) => x !== m.id)) }),
            ' ' + m.id + (m.name && m.name !== m.id ? ' (' + m.name + ')' : '')
          )) : el('p', { 'data-testid': 'model-create-no-match', role: 'status', style: { ...muted, margin: '2px 0' } }, tr('models.smart.noSearchMatch'))
        ),
        el('div', { style: { ...actions, marginTop: '8px' } },
          // 只加过滤后仍可见的候选，并保留此前已勾选项——搜索后再点全选不会静默丢弃看不见的选择。
          el(Button, { onClick: () => setPicked([...new Set([...picked, ...visibleModels.map((m) => m.id)])]) }, tr('models.smart.selectAll')),
          el(Button, { onClick: () => setPicked([]) }, tr('models.smart.clear')),
          el(Button, { id: 'model-create-discover', disabled: discovering, onClick: () => void discoverLive() }, discovering ? tr('models.smart.loading') : tr('models.smart.discover'))
        ),
        picked.length > 0 ? el('div', { 'data-testid': 'model-create-selected', style: { ...muted, marginTop: '8px', lineHeight: '18px' } },
          el('span', null, tr('models.smart.selectedCount').replace('{count}', String(picked.length))),
          hiddenPicked.length > 0 ? el('span', null, ' · ', tr('models.smart.hiddenPicks').replace('{count}', String(hiddenPicked.length)),
            el(Button, { id: 'model-create-remove-hidden', compact: true, style: { marginLeft: '6px' }, onClick: () => setPicked((current) => current.filter((value) => !hiddenPicked.includes(value))) }, tr('models.smart.removeHiddenPicks'))) : null) : null
      ) : (url.trim() ? el('div', { style: { marginBottom: '8px' } },
        el(Button, { id: 'model-create-discover', disabled: discovering, onClick: () => void discoverLive() }, discovering ? tr('models.smart.loading') : tr('models.smart.discover'))
      ) : null),

      el('div', { style: { marginBottom: '12px' } },
        el('label', { style: labelStyle }, tr('models.smart.manualIds')),
        el('textarea', { style: { ...inputStyle, minHeight: '60px' }, value: ids, 'aria-label': tr('models.smart.manualIds'), placeholder: 'gpt-4o, claude-3-5-sonnet...', onChange: changed(setIds) })
      ),

      ),
      dirty ? el('p', { role: 'status', style: muted }, tr('models.smart.unsaved')) : null,
      el(Button, { id: 'model-create-save', disabled: !writable || !dirty || saving || !!routeIdError, title: writeScopeTitle(tr, snapshot), variant: dirty ? 'primary' : 'neutral', onClick: async () => {
        if (!writable) return
        if (!routeIdValid) { if (!routeId) setError('route-id-required'); return }
        if (!protocols.includes(api)) { setError('protocol-unsupported'); return }
        if (api === 'google-generative-ai' && !key.trim()) { setError('gemini-key-required'); return }
        const allIds = [...new Set([...picked, ...ids.split(/[\s,]+/).filter(Boolean)])]
        if (allIds.length === 0) { setError('noModelsSelected'); return }
        setSaving(true); setError('')
        try {
          const models = allIds.map((modelId) => ({ id: modelId }))
          const payload = {
            route: routeId,
            profile: { displayName: name.trim() || routeId, api, baseURL: url.trim(), models },
            ...(key.trim() ? { key: key.trim() } : {}),
          }
          const prepared = await rpcCall('models3-create-preview', payload)
          if (!prepared.ok) { setError(prepared.error); await refreshWriteScope(prepared.error, onScope); return }
          const res = await rpcCall('models3-create-commit', { planId: prepared.value.planId })
          if (!res.ok) { setError(res.error); await refreshWriteScope(res.error, onScope) }
          else if (res.value?.configurationFailed) {
            setKey('')
            setRetainedRef(res.value.ref)
          }
          else onCreated(routeId)
        } catch (_) { setError('operation-failed') } finally { setSaving(false) }
      } }, tr('models.smart.save')),
      retainedRef ? el('p', { role: 'alert', style: errorStyle }, tr('models.smart.createKeyPartial').replace('{ref}', retainedRef)) : null,
      el(ErrorText, { error: error === 'route-id-required' || error === 'bad-route' ? '' : error === 'noModelsSelected' ? tr('models.smart.noModelsSelected') : error })
    )
  }

  function Providers() {
    const tr = useTranslation()
    const [snapshot, setSnapshot] = useState(null)
    const onScope = ({ writeScope, readOnly }) => setSnapshot((current) => ({ ...current, writeScope, readOnly }))
    const [error, setError] = useState('')
    const [selected, setSelected] = useState(null)
    const [query, setQuery] = useState('')
    const [visit, setVisit] = useState(0)
    const origin = useRef(null)
    const detail = useRef(null)
    // 容器查询会让本节点成为 fixed 后代（模型页三处按视口坐标定位的帮助浮层）的包含块，
    // 因此宽窄切换改由实测宽度驱动，不在任何祖先上声明 container-type。
    const [workspaceRef, workspaceWidth] = useElementWidth()
    const narrow = workspaceWidth > 0 && workspaceWidth <= 819
    const narrowNow = useRef(false)
    narrowNow.current = narrow
    useEffect(() => {
      // 窄栏里列表被隐藏，焦点必须随视图进入详情并在返回时回到原按钮；
      // 宽屏两栏并列时焦点保持在用户当前操作的控件上。
      if (narrowNow.current) {
        if (selected) detail.current?.focus?.()
        else origin.current?.focus?.({ preventScroll: true })
      }
    }, [visit])
    const [creating, setCreating] = useState(false)
    const [restore, setRestore] = useState(null)
    const [record, setRecord] = useState(null)
    const [forget, setForget] = useState(null)
    const [forgetBusy, setForgetBusy] = useState(false)
    const [refreshing, setRefreshing] = useState(false)
    const [notice, setNotice] = useState('')
    const selection = useRef(0)

    const reload = async (refreshDetail = false) => {
      if (refreshDetail) setRefreshing(true)
      try {
        const res = await rpcCall('models3-snapshot', {})
        if (!res.ok) { setError(res.error); return }
        setSnapshot(res.value); setError('')
        if (refreshDetail) {
          setSelected(current => res.value.routes?.find(row => row.route === current?.route) || null)
          setVisit(value => value + 1)
        }
      } finally {
        if (refreshDetail) setRefreshing(false)
      }
    }
    useEffect(() => { let alive = true; rpcCall('models3-snapshot', {}).then((res) => { if (!alive) return; if (!res.ok) setError(res.error); else { setSnapshot(res.value); setError('') } }); return () => { alive = false } }, [])

    // 最近删除记录有两种用途：恢复渠道，或只清除这条不可恢复的历史记录。
    // 已占用 ID 时不能预览恢复，但删除记录仍然可用，且不触碰当前渠道与密钥。
    const openRecord = async (row) => {
      selection.current += 1
      const token = selection.current
      setRecord(row); setRestore(null); setForget(null); setNotice(''); setError('')
      if (row.taken) return
      try {
        const res = await rpcCall('models3-restore-preview', { route: row.route })
        if (token !== selection.current) return
        if (!res.ok) { setError(res.error); await refreshWriteScope(res.error, onScope) } else setRestore(res.value)
      } catch (_) { if (token === selection.current) setError('operation-failed') }
    }
    const startForget = async (row) => {
      selection.current += 1
      const token = selection.current
      setError(''); setForgetBusy(true)
      try {
        const res = await rpcCall('models3-forget-preview', { route: row.route })
        if (token !== selection.current) return
        if (!res.ok) setError(res.error)
        else {
          const value = res.value && typeof res.value === 'object' ? res.value : {}
          setForget({ ...value, route: value.route ?? row.route, displayName: value.displayName ?? row.displayName, taken: row.taken })
        }
      } catch (_) { if (token === selection.current) setError('operation-failed') } finally { setForgetBusy(false) }
    }
    const closeRecord = () => { selection.current += 1; setRecord(null); setRestore(null); setForget(null); setError('') }
    const confirmForget = async () => {
      if (!forget || typeof forget.planId !== 'string' || !forget.planId) { setError('operation-failed'); return }
      setForgetBusy(true); setError('')
      try {
        const res = await rpcCall('models3-forget-commit', { planId: forget.planId })
        if (!res.ok) { setError(res.error); setForget(null) }
        else {
          selection.current += 1
          setForget(null); setRecord(null); setRestore(null); setNotice(tr('models.smart.forgetRecordDone'))
          void reload()
        }
      } catch (_) { setForget(null); setError('operation-failed') } finally { setForgetBusy(false) }
    }

    const routes = snapshot?.routes ?? []
    const lastProvider = 'dsh-service:last-provider'
    useEffect(() => {
      if (creating || workspaceWidth <= 819 || selected || !routes.length) return
      let previous
      try { previous = localStorage.getItem(lastProvider) } catch (_) {}
      setSelected(routes.find(row => row.route === previous) || routes.find(row => row.configured && row.enabled !== false) || routes[0])
    }, [creating, workspaceWidth, selected, snapshot])
    useEffect(() => {
      if (selected) { try { localStorage.setItem(lastProvider, selected.route) } catch (_) {} }
    }, [selected?.route])
    if (creating) return el(CreateRoute, { onBack: () => setCreating(false), onCreated: (route) => { setCreating(false); setSelected({ route, displayName: route }); void reload() }, templates: snapshot?.templates ?? [], protocols: snapshot?.protocols, snapshot, onScope })
    const snapshotWritable = snapshot !== null && writeAllowed(snapshot)
    const snapshotBlockedTitle = writeScopeTitle(tr, snapshot)
    const active = selected ? routes.find((row) => row.route === selected.route) ?? selected : null
    const select = (row, event) => {
      if (row && row.route === active?.route) return
      if (!canLeave()) return
      if (row) origin.current = event?.currentTarget

      setSelected(row)
      setVisit(value => value + 1)
    }
    const term = query.trim().toLowerCase()
    const filtered = routes.filter(row => [row.route, row.displayName].some(value => String(value || '').toLowerCase().includes(term)))

    return el('section', { style: { minWidth: 0, padding: '4px 0 14px', marginBottom: '12px' }, 'data-testid': 'model-providers' },
      el('style', { 'data-plugin': '@gehennawu/dsh-service' }, `
        .dsh-model-workspace { display:grid; grid-template-columns:clamp(220px,25%,260px) minmax(0,1fr); min-width:0; background:var(--dsh-svc-card-bg); border:1px solid var(--dsh-svc-border); border-radius:12px; overflow-wrap:anywhere; }
        .dsh-model-tree { min-width:0; border-inline-end:1px solid var(--dsh-svc-border); }
        .dsh-model-directory { position:sticky; top:8px; max-height:75dvh; overflow:auto; padding:16px 10px; box-sizing:border-box; }
        .dsh-model-provider { display:flex; align-items:center; gap:9px; width:100%; min-width:0; min-height:38px; padding:6px 10px; border:1px solid transparent; border-radius:8px; background:transparent; font:inherit; color:inherit; cursor:pointer; text-align:start; overflow-wrap:anywhere; }
        .dsh-model-provider:hover { background:var(--dsw-alias-interactive-bg-hover); }
        .dsh-model-provider[aria-current=true] { border-color:var(--dsh-svc-border-strong); background:var(--dsh-svc-raised-bg); }
        .dsh-model-provider:focus-visible { outline:2px solid var(--dsw-focus-ring-color); outline-offset:2px; }
        .dsh-model-content { min-width:0; padding:20px 24px; }
        .dsh-model-batch { position:sticky; top:0; z-index:1; display:flex; flex-wrap:wrap; align-items:center; gap:6px 10px; padding:6px 12px; margin-bottom:8px; border:1px solid var(--dsh-svc-border); border-radius:10px; background:var(--dsh-svc-raised-bg); font-size:13px; }
        .dsh-model-batch input,.dsh-model-choice input { margin:0; width:16px; height:16px; flex:none; accent-color:var(--dsh-svc-brand); cursor:pointer; }
        .dsh-model-list .dsh-model-choice { flex-wrap:nowrap; gap:10px; cursor:pointer; }
        .dsh-model-choice:first-child { border-start-start-radius:9px; border-start-end-radius:9px; }
        .dsh-model-choice:last-child { border-end-start-radius:9px; border-end-end-radius:9px; }
        .dsh-model-choice:hover { background:var(--dsw-alias-interactive-bg-hover); }
        .dsh-model-choice[data-selected=true] { background:color-mix(in srgb,var(--dsh-svc-brand) 9%,transparent); }
        .dsh-model-state { display:inline-flex; align-items:center; gap:6px; color:var(--dsh-svc-text-muted); font-size:12px; white-space:nowrap; }
        .dsh-model-state::before { content:''; width:6px; height:6px; border-radius:50%; background:var(--dsh-svc-border-strong); }
        .dsh-model-state[data-enabled=true]::before { background:var(--dsh-svc-success); }
        @media(pointer:coarse) { .dsh-model-batch button,.dsh-model-batch label { min-height:44px; } }
        .dsh-model-list { border:1px solid var(--dsh-svc-border); border-radius:10px; }
        .dsh-model-row { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:6px; padding:6px 12px; min-height:44px; min-width:0; box-sizing:border-box; }
        .dsh-model-row + .dsh-model-row { border-top:1px solid var(--dsh-svc-border); }
        .dsh-model-row-copy { flex:1 1 190px; min-width:0; overflow-wrap:anywhere; }
        .dsh-model-row-name { min-width:0; max-width:100%; overflow-wrap:anywhere; font:13px/20px var(--dsh-svc-font-mono); }
        .dsh-model-workspace[data-narrow=true] { grid-template-columns:minmax(0,1fr); }
        .dsh-model-workspace[data-narrow=true] .dsh-model-directory { position:static; max-height:none; }
        .dsh-model-workspace[data-narrow=true] .dsh-model-tree { border:0; }
        .dsh-model-workspace[data-narrow=true][data-open=true] .dsh-model-tree,
        .dsh-model-workspace[data-narrow=true][data-open=false] .dsh-model-content { display:none; }
        .dsh-model-workspace[data-narrow=true] .dsh-model-content { padding:14px; }
        .dsh-model-editor.dsh-model-editor { width:min(680px,94vw); max-width:94vw; }
        @media(pointer:coarse) { .dsh-model-provider, .dsh-model-row button:not([role=switch]) { min-height:44px; min-width:44px; } }
      `),
      el('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '14px', flexWrap: 'wrap' } },
        el('p', { style: { ...muted, margin: 0, fontSize: '13px' } }, tr('models.smart.homeDescription')),
        el('div', { style: actions },
          el('button', {
            type: 'button',
            id: 'model-routes-refresh',
            'data-testid': 'model-routes-refresh',
            'aria-label': tr('models.smart.refreshProviders'),
            title: tr('models.smart.refreshProviders'),
            'aria-busy': refreshing ? 'true' : 'false',
            'aria-disabled': refreshing ? 'true' : 'false',
            'data-refresh-busy': refreshing ? 'true' : 'false',
            className: 'dshsvc-refresh-btn',
            style: { flexShrink: 0 },
            onClick: () => { if (!refreshing && canLeave()) void reload(true) },
          }, typeof refreshGlyph === 'function' ? refreshGlyph() : '↻'),
          el(Button, { id: 'model-route-create', variant: 'primary', disabled: !snapshotWritable, title: snapshotBlockedTitle, onClick: () => { if (!snapshotWritable) return; if (canLeave()) setCreating(true) } }, '＋ ' + tr('models.smart.createRoute'))
        )
      ),

      el(ErrorText, { error }),
      el(WriteScopeNotice, { value: snapshot }),
      notice ? el('p', { role: 'status', 'data-testid': 'model-config-notice', style: { color: 'var(--dsw-alias-label-primary)', fontSize: '13px', margin: '8px 0', overflowWrap: 'anywhere' } }, notice) : null,
      snapshot === null && !error ? el('p', { style: muted }, tr('models.smart.loading')) : null,
      routes.length === 0 && snapshot !== null && !error ? el('p', { style: { ...muted, padding: '16px 0', textAlign: 'center' }, 'data-testid': 'models-empty-notice' }, tr('models.smart.noProviders')) : null,

      routes.length ? el('div', {
        className: 'dsh-model-workspace', 'data-open': !!active, 'data-narrow': narrow, 'data-testid': 'model-workspace',
        ref: workspaceRef,
      },
        el('div', { className: 'dsh-model-tree', role: 'group', 'aria-label': tr('models.smart.providers'), 'data-testid': 'model-provider-list' },
          el('div', { className: 'dsh-model-directory' },
          modelFilter(tr, 'model-tree-search', query, setQuery, filtered.length, routes.length, tr('models.smart.treeSearch')),
          !filtered.length ? el('p', { role: 'status', style: muted }, tr('models.smart.noSearchMatch')) : null,
          ...['builtin', 'custom'].map((source) => {
            const group = filtered.filter((row) => (row.source === 'builtin' ? 'builtin' : 'custom') === source)
            return group.length ? el('section', { key: source, style: { marginBottom: '18px' } },
              el('h4', { style: { ...muted, margin: '4px 10px 12px', fontWeight: 600 } }, tr(source === 'builtin' ? 'models.smart.builtin' : 'models.smart.customProviders')),
              ...group.map(row => el('button', {
                key: row.route, type: 'button', className: 'dsh-model-provider', 'data-testid': 'model-route-open-' + row.route,
                'aria-current': active?.route === row.route,
                'aria-label': `${row.displayName} · ${tr(row.configured ? 'models.smart.configSaved' : 'models.smart.configInherited')}`,
                onClick: event => select(row, event),
              },
                el(ProviderIcon, { row }),
                el('span', { style: { flex: 1, minWidth: 0, fontSize: '14px' } }, row.displayName || row.route),
                el('span', { 'aria-hidden': 'true', title: tr(row.configured ? 'models.smart.configSaved' : 'models.smart.configInherited'), style: { width: '7px', height: '7px', ...fullRound('50%'), flexShrink: 0, background: row.enabled !== false && row.configured ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-idle-primary)' } })
              ))) : null
          }))
        ),
        el('div', { className: 'dsh-model-content', ref: detail, tabIndex: -1, 'data-testid': active ? 'model-provider-content' : 'model-provider-placeholder' },
          active && narrow ? el(Button, { id: 'model-tree-back', style: { marginBottom: '12px' }, onClick: () => select(null) }, tr('models.smart.back')) : null,
          active ? el(RouteDetail, { key: `${active.route}:${visit}`, row: active, onScope, reload: () => void reload(), onModelsChanged: (current) => { setSelected(current); void reload() }, onBack: () => { setSnapshot(current => ({ ...current, routes: routes.filter(row => row.route !== active.route) })); setSelected(null); void reload() } }) : null
        )
      ) : null,

      // Removed routes section
      (snapshot?.removedRoutes ?? []).length ? el('section', { 'data-testid': 'model-removed-routes', style: { marginTop: '16px', borderTop: '1px solid var(--dsw-alias-border-l2)', paddingTop: '12px' } },
        el('h4', { style: { margin: '0 0 8px 0', fontSize: '13px' } }, tr('models.smart.deleted')),
        ...snapshot.removedRoutes.map((row) => el(Button, {
          key: row.route, id: 'model-removed-' + row.route, style: { marginRight: '6px' },
          title: row.taken ? tr('models.smart.forgetRecordTaken').replace('{route}', row.route) : undefined,
          onClick: () => void openRecord(row),
        }, row.displayName))
      ) : null,

      record ? el('section', { style: { ...subCard, marginTop: '12px' }, 'data-testid': 'model-removed-record' },
        el('h4', { style: { margin: '0 0 6px 0', fontSize: '13px' } }, tr('models.smart.consequences')),
        el('p', { style: { ...muted, overflowWrap: 'anywhere' } }, record.displayName || record.route),
        el('code', { style: { display: 'block', fontSize: '12px', marginBottom: '8px', overflowWrap: 'anywhere' } }, record.route),
        record.taken ? el('p', { role: 'alert', 'data-testid': 'model-removed-taken', style: { ...muted, color: 'var(--dsw-alias-state-warn-primary)', margin: '0 0 8px' } }, tr('models.smart.forgetRecordTaken').replace('{route}', record.route)) : null,
        restore ? el('p', { style: muted }, tr('models.smart.credentialRetained')) : null,
        el('div', { style: actions },
          restore ? el(Button, { id: 'model-restore-confirm', variant: 'primary', disabled: forgetBusy || !snapshotWritable, title: snapshotBlockedTitle, onClick: async () => {
            if (!snapshotWritable) return
            const res = await rpcCall('models3-restore-commit', { planId: restore.planId })
            if (!res.ok) { setError(res.error); await refreshWriteScope(res.error, onScope) }
            else { selection.current += 1; setRestore(null); setRecord(null); void reload() }
          } }, tr('models.smart.confirm')) : null,
          el(Button, { id: 'model-forget-open', danger: true, disabled: forgetBusy, onClick: () => void startForget(record) }, tr('models.smart.forgetRecordOpen')),
          el(Button, { disabled: forgetBusy, onClick: closeRecord }, tr('models.smart.cancel'))
        )
      ) : null,

      forget ? el(Modal, {
        open: true,
        title: tr('models.smart.forgetRecordTitle'),
        closeLabel: tr('models.smart.cancel'),
        onClose: () => { if (!forgetBusy) setForget(null) },
        footer: [
          el(Button, { disabled: forgetBusy, onClick: () => setForget(null) }, tr('models.smart.cancel')),
          el(Button, { id: 'model-forget-confirm', danger: true, disabled: forgetBusy, onClick: () => void confirmForget() }, tr('models.smart.forgetRecordConfirm')),
        ],
      }, el('div', { 'data-testid': 'model-forget-dialog' },
        el('p', { style: { margin: '0 0 8px', fontSize: '13px', overflowWrap: 'anywhere' } }, tr('models.smart.forgetRecordPrompt').replace('{name}', forget.displayName || forget.route)),
        el('code', { style: { display: 'block', fontSize: '12px', marginBottom: '8px', overflowWrap: 'anywhere' } }, forget.route),
        el('p', { role: 'alert', style: { ...muted, color: 'var(--dsw-alias-state-error-primary)', margin: '8px 0' } }, tr('models.smart.forgetRecordBoundary')),
        forget.taken ? el('p', { 'data-testid': 'model-forget-taken', style: { ...muted, margin: '8px 0' } }, tr('models.smart.forgetRecordTaken').replace('{route}', forget.route)) : null
      )) : null
    )
  }

  function ModelsSection({ SubagentSection, FallbackSection, embedded = false, activeTab: controlledTab, onTabChange }) {
    const tr = useTranslation()
    const { value: features } = useFeatures()
    const [tab, setTab] = useState('providers')
    const items = [
      ...(features.modelCatalog !== false ? [{ id: 'providers', label: tr('tabs.providers') }] : []),
      ...(features.subagentRoute !== false ? [{ id: 'subagent', label: tr('tabs.subagentRoute') }] : []),
      ...(FallbackSection ? [{ id: 'fallback', label: tr('mainModelFallback.label') }] : []),
    ]
    const currentTab = embedded === true && typeof controlledTab === 'string' ? controlledTab : tab
    const active = items.some((x) => x.id === currentTab) ? currentTab : items[0]?.id
    const selectTab = (id) => {
      if (!canLeave()) return
      if (typeof onTabChange === 'function') onTabChange(id)
      setTab(id)
    }
    const content = active === 'providers'
      ? el(Providers, null)
      : active === 'subagent'
        ? el(SubagentSection, null)
        : active === 'fallback'
          ? el(FallbackSection, null)
          : null
    if (embedded === true) {
      return el('div', { 'data-testid': 'models-page' }, content)
    }
    const headerNode = SvcPageHeader
      ? el(SvcPageHeader, { title: tr('tabs.models') })
      : el('header', { 'data-testid': 'svc-page-header', className: 'dshsvc-page-header' },
          el('div', { className: 'dshsvc-page-header-row' },
            el('h2', { className: 'dshsvc-page-title', style: { margin: 0, fontSize: '18px', fontWeight: 700, lineHeight: 1.4, color: 'var(--dsh-svc-text)' } }, tr('tabs.models'))))
    return el('div', { 'data-testid': 'models-page', 'data-dshsvc-root': '', className: 'dshsvc-page' },
      headerNode,
      items.length > 1 ? el(SvcTabs, { items, activeId: active, onChange: selectTab, testIdPrefix: 'models-tab', variant: 'sub', ariaLabel: tr('tabs.models') }) : null,
      el('div', { style: { padding: '14px 2px 2px', color: 'var(--dsw-alias-label-primary)' } }, content))
  }

  return { ModelsSection, canLeave, ModelDetail, RouteDetail, parseDraft, capacity, formatCapacity }
}
