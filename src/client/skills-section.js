    // 技能管理子页（三区列表、启停、AI 补全与批量标注）：正文自 src/client/apply.js
    // 整段迁出为工厂作用域分片，清单见 scripts/client-source.mjs。
    function createSkillsSection({
      ctx, serviceTimer, rpcCall, featureEnabled, featureScope, currentUiLocale,
      useTranslation, SvcSectionHeader, controlGlyph, refreshButtonNode,
    }) {
      const { useState, useEffect, useRef } = React
      // ─── 技能管理（v0.22）：三区列表 / 启停 / AI 补全 / 批量 ────────────────
      const SKILLS_MODEL_STORAGE_KEY = 'dsh-service-skills-model'
      const SKILL_RPC = (endpoint, payload) => rpcCall(endpoint, payload)
      function formatSkillBytes(size) {
        return size >= 1024 * 1024 ? (size / 1024 / 1024).toFixed(1) + ' MB' : size >= 1024 ? (size / 1024).toFixed(1) + ' KB' : String(size) + ' B'
      }
      function skillModelKey(item) { return item.provider + '\u0000' + item.id }
      function readStoredSkillModel() {
        try {
          const parsed = JSON.parse(localStorage.getItem(SKILLS_MODEL_STORAGE_KEY) || 'null')
          if (parsed && typeof parsed.provider === 'string' && typeof parsed.model === 'string') return parsed
        } catch (_) {}
        return null
      }
      function pickSkillModel(models, preferred) {
        const current = typeof preferred === 'object' && preferred !== null ? preferred : readStoredSkillModel()
        if (current !== null) {
          const match = models.find((item) => item.provider === current.provider && item.id === current.model)
          if (match !== undefined) return match
        }
        return models[0] ?? null
      }

      // 批量与单条共用的模型预选：localStorage 记忆 > 宿主当前默认 > 清单首个。
      const resolveSkillModelChoice = (models, current) => {
        let item = pickSkillModel(models, readStoredSkillModel())
        if (item === null && current !== undefined) {
          item = models.find((candidate) => candidate.provider === current.provider && candidate.id === current.model) ?? null
        }
        return item
      }

      // 技能批量共享态工厂：正文见 src/client/skills-batch-shared.js；模型目录三件套已在前文定义，
      // 此处按值传入（调用点晚于其声明，无 TDZ）；返回值解构回原名供技能段消费。
      const { adoptSkillsBatchStatus, cancelSkillsBatchShared, changeSkillsBatchModel, fetchSkillsBatchModels, planSkillsBatchShared, publishSkillsBatch, skillsBatchListDirtyRef, startSkillsBatchShared, useSkillsBatch } = createSkillsBatchShared({ serviceTimer, ctx, rpcCall, featureEnabled, featureScope, currentUiLocale, SKILLS_MODEL_STORAGE_KEY, skillModelKey, resolveSkillModelChoice })

      // 宿主下发的日志条目是结构化 {at, name?, code, params}：时间戳按本机时区格式化（用户点名：
      // 原先 toISOString 出 UTC 时刻，看日志对不上本地钟）、文案词典渲染，词典没有的 code 原样透出。
      const formatSkillLogLine = (translate, entry) => {
        if (entry === null || typeof entry !== 'object') return String(entry)
        const date = new Date(entry.at)
        const pad = (value) => String(value).padStart(2, '0')
        const time = Number.isFinite(date.getTime())
          ? pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
          : '--:--:--'
        const key = 'skills.log.' + entry.code
        const label = translate(key, entry.params ?? {})
        return '[' + time + ']' + (entry.name !== undefined ? ' [' + entry.name + ']' : '') + ' ' + (label === key ? entry.code : label)
      }

      // 错误码 → 本地化文案：translate 必须由调用方传入（本函数所在作用域没有 translate，
      // 此前直接引用自由变量，技能页一出错误就 ReferenceError 整页崩溃）。
      function mapSkillErrorMessage(translate, code) {
        if (code === 'models-empty') return translate('skills.describe.models.empty')
        if (code === 'llm-unavailable') return translate('skills.llm.unavailable')
        if (code === 'batch-already-running') return translate('skills.batch.already')
        if (code === 'feature-disabled') return translate('skills.error.feature-disabled')
        if (code === 'network') return translate('skills.error.network')
        if (code === 'read-only-source') return translate('skills.error.read-only-source')
        if (code === 'unknown-skill') return translate('skills.error.unknown-skill')
        if (code === 'invalid-field') return translate('skills.error.invalid-field')
        if (code === 'invalid-enable') return translate('skills.error.invalid-enable')
        if (code === 'invalid-model-route') return translate('skills.error.invalid-model-route')
        if (code === 'invalid-description') return translate('skills.error.invalid-description')
        if (code === 'describe-timeout') return translate('skills.error.describe-timeout')
        if (code === 'batch-cancelled') return translate('skills.error.batch-cancelled')
        if (code === 'entry-changed') return translate('skills.error.entry-changed')
        if (code === 'unknown-batch-plan') return translate('skills.error.unknown-batch-plan')
        if (code === 'batch-already-done') return translate('skills.error.batch-already-done')
        if (code === 'batch-already-cancelled') return translate('skills.error.batch-already-cancelled')
        if (code === 'annotated-confirm-required') return translate('skills.error.annotated-confirm-required')
        if (typeof code === 'string' && code.startsWith('empty-output')) {
          const kind = code.slice('empty-output:'.length)
          return translate('skills.error.empty-output', { kind: kind === '' ? '?' : kind })
        }
        if (typeof code === 'string' && code.startsWith('invalid-skill')) {
          const reason = code.startsWith('invalid-skill:') ? code.slice('invalid-skill:'.length) : ''
          return translate('skills.error.invalid-skill', { reason })
        }
        return translate('skills.error', { error: code })
      }

      function SkillsSection() {
        const translate = useTranslation()
        const SKILLS_RENDER_BATCH = 30
        const [data, setData] = useState(null)
        const [error, setError] = useState('')
        const [loading, setLoading] = useState(true)
        const [filterText, setFilterText] = useState('')
        const [statusFilter, setStatusFilter] = useState('')
        const [sourceFilter, setSourceFilter] = useState('')
        const [noteFilter, setNoteFilter] = useState('')
        // 长列表分批构建 DOM；筛选与分组仍基于完整命中集，显示更多只扩大渲染批次。
        const [renderLimit, setRenderLimit] = useState(SKILLS_RENDER_BATCH)
        // 技能条目默认全部折叠（长列表先当索引用）：记录已展开的条目签名 ID，
        // 点条目各自开合，顶部按钮对当前可见条目一键全开/全收。
        const [expandedSkillIds, setExpandedSkillIds] = useState([])
        const [confirmingKey, setConfirmingKey] = useState(null)
        const [describe, setDescribe] = useState(null)   // {entry, models, modelItem, draft, busy, error, applied}
        const [batchBusy, setBatchBusy] = useState(false)
        const [describeLogs, setDescribeLogs] = useState([])
        // 运行日志盒：生成中自动展开；落定自动折叠为一行开关，可手动展开回看。
        // 初值恒为折叠（此时 batch 尚未解构），挂载后的阶段 effect 会立即校正。
        const [batchLogOpen, setBatchLogOpen] = useState(false)
        // 跳过清单：默认折叠，点开看逐条原因。
        const [skippedOpen, setSkippedOpen] = useState(false)
        // 计划含已注释条目时的强制覆盖确认：第一击只武装（3 秒自动复位），第二击才真正启动。
        const [batchAnnotatedArmed, setBatchAnnotatedArmed] = useState(false)
        // 将覆盖清单（已注释条目）：默认折叠，点开看被覆盖的技能名。
        const [annotatedListOpen, setAnnotatedListOpen] = useState(false)
        // 批量进度/计划/模型来自工厂共享作用域：跨标签与设置面板开关存活。
        const { batch, plan: batchPlan, models: batchModels, modelItem: batchModelItem, error: batchError, modelsError } = useSkillsBatch()
        const refreshBatchModels = () => fetchSkillsBatchModels(true).then(publishSkillsBatch)
        // 运行日志盒：生成中自动展开；落定自动折叠为一行开关，可手动展开回看。
        const batchPhaseForLog = batch !== null ? batch.phase : null
        useEffect(() => { setBatchLogOpen(batchPhaseForLog === 'running') }, [batchPhaseForLog])

        const load = async () => {
          setLoading(true)
          try {
            const res = await SKILL_RPC('skills-list', {})
            if (res.ok) { setData(res.value); setError('') } else setError(res.error || 'unknown')
          } catch (_) {
            // 断连/传输失败也要落到错误态，而不是静默 unhandled rejection。
            setError('network')
          } finally { setLoading(false) }
        }
        useEffect(() => {
          void load()
          void adoptSkillsBatchStatus()
          void refreshBatchModels()
        }, [])
        // 落定后刷新列表拿最新注释标记；订阅回调里消费脏标记。
        useEffect(() => {
          if (batch !== null && (batch.phase === 'done' || batch.phase === 'cancelled') && skillsBatchListDirtyRef.current) {
            skillsBatchListDirtyRef.current = false
            void load()
          }
        }, [batch !== null && batch.phase])
        // 只为生成任务拉日志；保存注释不启动轮询。终态等在途请求结束后补拉一次。
        const logRun = describe?.run
        const logRequest = useRef(null)
        const generating = describe?.generating
        useEffect(() => {
          if (!logRun) return undefined
          const entryId = describe.entry.id
          let active = true
          let cancel = null
          let delay = 1600
          let pending = false
          const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
          const clear = () => { cancel?.(); cancel = null }
          const fetchLog = async () => {
            if (!active || pending || !visible()) return
            pending = true
            clear()
            let success = false
            try {
              if (logRequest.current?.run === logRun) await logRequest.current.promise.catch(() => {})
              if (!active || !visible()) return
              const promise = SKILL_RPC('skills-describe-log', { id: entryId })
              logRequest.current = { run: logRun, promise }
              if (!generating && typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onVisibility)
              const res = await promise
              if (active && res.ok) {
                setDescribeLogs(res.value.logs ?? [])
                success = true
              }
            } catch (_) {
              // 日志失败不影响生成本身。
            } finally {
              pending = false
              if (active && generating && visible()) {
                delay = success ? 1600 : Math.min(delay * 2, 12800)
                cancel = serviceTimer.timeout(() => void fetchLog(), delay)
              }
            }
          }
          const onVisibility = () => {
            if (!visible()) clear()
            else void fetchLog()
          }
          if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onVisibility)
          void fetchLog()
          return () => {
            active = false
            clear()
            if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onVisibility)
          }
        }, [logRun, generating])

        const patchEntry = (next) => {
          setData((prev) => prev === null ? prev : { ...prev, entries: prev.entries.map((entry) => entry.id === next.id ? next : entry) })
        }
        const toggleSkillExpanded = (id) => setExpandedSkillIds((prev) => prev.includes(id) ? prev.filter((item) => item !== id) : prev.concat([id]))
        // 待确认态 3 秒无第二击自动复位（armed 态不再无限滞留）。
        useEffect(() => {
          if (confirmingKey === null) return undefined
          const handle = setTimeout(() => setConfirmingKey(null), 3000)
          return () => clearTimeout(handle)
        }, [confirmingKey])
        // 强制覆盖确认同样 3 秒自动复位；批量相位/计划变化（落定、重新计划）时武装状态作废。
        useEffect(() => {
          if (!batchAnnotatedArmed) return undefined
          const handle = setTimeout(() => setBatchAnnotatedArmed(false), 3000)
          return () => clearTimeout(handle)
        }, [batchAnnotatedArmed])
        useEffect(() => { setBatchAnnotatedArmed(false) }, [batchPhaseForLog, batchPlan])
        const toggleSkill = async (entry, field) => {
          const key = entry.id + ':' + field
          // 两段式：第一击只进入待确认态，3 秒内再击才下发；超时点别处自然复位。
          if (confirmingKey !== key) { setConfirmingKey(key); return }
          setConfirmingKey(null)
          const enable = field === 'model' ? entry.invocation.model !== true : entry.invocation.user !== true
          try {
            const res = await SKILL_RPC('skills-toggle', { id: entry.id, field, enable })
            if (res.ok) patchEntry(res.value.entry)
            else setError(res.error + (res.detail ? ':' + res.detail : '') || 'unknown')
          } catch (_) { setError('network') }
        }
        const fixLegacyKeys = async (entry) => {
          // 与开关同款两段式：一键修复会直接改写 SKILL.md frontmatter，先确认再动手。
          const key = entry.id + ':fix'
          if (confirmingKey !== key) { setConfirmingKey(key); return }
          setConfirmingKey(null)
          try {
            const res = await SKILL_RPC('skills-fix-keys', { id: entry.id })
            if (res.ok) patchEntry(res.value.entry)
            else setError(res.error + (res.detail ? ':' + res.detail : '') || 'unknown')
          } catch (_) { setError('network') }
        }
        const clearNote = async (entry) => {
          const res = await SKILL_RPC('skills-note-clear', { id: entry.id })
          if (res.ok) patchEntry(res.value.entry)
          else setError(res.error || 'unknown')
        }

        const describeRpc = async (endpoint, payload) => {
          try { return await SKILL_RPC(endpoint, payload) } catch (_) { return { ok: false, error: 'network' } }
        }
        const updateDialog = (dialog, patch) => setDescribe((prev) => prev?.dialog === dialog ? { ...prev, ...patch } : prev)
        const openDescribe = async (entry) => {
          const dialog = {}
          const stored = readStoredSkillModel()
          setDescribe({ dialog, entry, models: null, modelItem: null, draft: null, draftModel: null, busy: false, error: '', applied: false, preferred: stored })
          setDescribeLogs([])
          const res = await describeRpc('skills-models', {})
          if (!res.ok) { updateDialog(dialog, { error: res.error || 'unknown' }); return }
          const models = res.value.models ?? []
          updateDialog(dialog, { models, modelItem: resolveSkillModelChoice(models, res.value.current) })
        }
        const runDescribe = async () => {
          if (describe === null || describe.modelItem === null) return
          const { entry, modelItem, dialog } = describe
          // 草稿绑定生成时模型：之后即使下拉改选别的模型，应用时也回写真实生成模型。
          const generatedModel = { provider: modelItem.provider, id: modelItem.id }
          setDescribeLogs([])
          updateDialog(dialog, { busy: true, generating: true, run: {}, error: '' })
          const res = await describeRpc('skills-describe', { id: entry.id, provider: modelItem.provider, model: modelItem.id, lang: currentUiLocale() })
          if (res.ok) {
            try { localStorage.setItem(SKILLS_MODEL_STORAGE_KEY, JSON.stringify({ provider: modelItem.provider, model: modelItem.id })) } catch (_) {}
            updateDialog(dialog, { draft: res.value.draft, draftModel: generatedModel, busy: false, generating: false })
          } else {
            updateDialog(dialog, { busy: false, generating: false, error: res.error + (res.detail ? ':' + res.detail : '') })
          }
        }
        const applyDraft = async () => {
          if (describe === null || describe.draft === null) return
          const draftModel = describe.draftModel ?? describe.modelItem
          if (draftModel === null) return
          const { entry, draft, dialog } = describe
          updateDialog(dialog, { busy: true, error: '' })
          const res = await describeRpc('skills-note-save', { id: entry.id, patch: { description: draft.description, usage: draft.usage }, model: draftModel.provider + '/' + draftModel.id })
          if (res.ok) {
            patchEntry(res.value.entry)
            updateDialog(dialog, { busy: false, applied: true })
          } else {
            updateDialog(dialog, { busy: false, error: res.error || 'unknown' })
          }
        }

        const planBatch = async () => {
          setBatchBusy(true)
          try { await planSkillsBatchShared() } finally { setBatchBusy(false) }
        }
        const startBatch = async () => {
          // 计划含已注释条目：第一击只武装「确认强制补全」，第二击（3 秒内）才真正启动并携带
          // forceAnnotated；无已注释条目时行为与原来一致，单击即启。
          const annotatedCount = Array.isArray(batchPlan?.annotated) ? batchPlan.annotated.length : 0
          if (annotatedCount > 0 && !batchAnnotatedArmed) { setBatchAnnotatedArmed(true); return }
          setBatchAnnotatedArmed(false)
          setBatchBusy(true)
          try { await startSkillsBatchShared(annotatedCount > 0) } finally { setBatchBusy(false) }
        }
        const cancelBatch = async () => { await cancelSkillsBatchShared() }

        // ── 渲染 ──
        const hint = { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px', lineHeight: 1.5 }
        const badge = (text, tone) => React.createElement('span', { key: text, style: svcBadgeStyle(tone === 'warn' ? 'warning' : tone === 'danger' ? 'danger' : 'neutral') }, text)
        const pillSwitch = (checked, opts) => React.createElement(SvcSwitch, {
          testId: opts.testid,
          checked,
          armed: opts.armed === true,
          title: opts.title,
          disabled: opts.disabled,
          onClick: opts.onClick,
        })
        // v0.31 用户点名两连修：AI 注释块独占整行占满技能展示区；技能自带的描述/用法行
        // 回到「文本 | 开关」双栏的左列原宽度，给右侧胶囊开关列留位。头部行 = 名称 +
        // 自带描述/用法/无效行（左列）+ 右侧开关列，注释块铺满全宽垫底。
        // 条目默认折叠：头部行只剩折叠箭头 + 名称徽标行（可点，独立开合）；描述/用法/开关/
        // 注释都进折叠体。无效 ⚠ 行是警告不是细节，折叠态也照常露出。
        const entryCard = { minWidth: 0, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '10px', padding: '12px 14px', background: 'var(--dsh-svc-raised-bg)' }
        const skillsGrid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,360px),1fr))', gap: '10px', alignItems: 'start' }

        const renderEntry = (entry) => {
          const expanded = expandedSkillSet.has(entry.id)
          const invalidLegacy = typeof entry.invalid === 'string' && entry.invalid.startsWith('legacy-invocation-key:')
          const nameLine = React.createElement('div', { style: { fontSize: '14px', fontWeight: 650, color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px' } },
            React.createElement('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, entry.name),
            entry.shadowed ? badge(translate('skills.badge.shadowed'), 'warn') : null,
            !entry.writable ? badge(translate('skills.badge.readonly'), 'danger') : null)
          const descLine = React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', marginTop: '3px', lineHeight: 1.45, overflowWrap: 'anywhere' } }, entry.description)
          // 原文无 whenToUse 就不渲染该行，不放占位文案。
          const usageLine = entry.usage === '' ? null : React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', marginTop: '2px', lineHeight: 1.45, overflowWrap: 'anywhere' } },
            translate('skills.apply.usage') + '：' + entry.usage)
          // AI 注释块：只存插件侧车索引、只在面板展示；正文变更后自动标记过期。
          const noteLine = entry.note !== undefined ? React.createElement('div', { 'data-testid': 'skill-note-' + entry.name, style: { marginTop: '6px', padding: '7px 10px', borderRadius: '7px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l2)', fontSize: '14px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)', display: 'flex', gap: '8px', alignItems: 'flex-start' } },
            React.createElement('div', { style: { minWidth: 0, flex: 1 } },
              entry.note.stale === true ? React.createElement('div', { style: { marginBottom: '3px', color: 'var(--dsw-alias-state-warn-primary)' } }, controlGlyph('warning'), ' ', translate('skills.note.stale')) : null,
              React.createElement('div', { style: { overflowWrap: 'anywhere' } },
                React.createElement('span', { style: { fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, translate('skills.apply.description') + '：'),
                React.createElement('span', null, entry.note.description)),
              entry.note.usage === '' ? null : React.createElement('div', { style: { overflowWrap: 'anywhere', marginTop: '3px' } },
                React.createElement('span', { style: { fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, translate('skills.apply.usage') + '：'),
                React.createElement('span', null, entry.note.usage))),
            React.createElement('button', { type: 'button', 'data-testid': 'skill-note-remove-' + entry.name, onClick: () => void clearNote(entry), 'aria-label': translate('skills.note.remove'), title: translate('skills.note.remove'), style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', fontSize: '13px', flexShrink: 0, lineHeight: 1 } }, controlGlyph('close'))) : null
          const invalidLine = entry.invalid !== undefined ? React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-state-warn-primary)', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            controlGlyph('warning'), ' ', invalidLegacy ? translate('skills.invalid.legacy') : translate('skills.invalid.other', { reason: entry.invalid }),
            invalidLegacy && entry.writable ? React.createElement('button', { type: 'button', 'data-testid': 'skill-fix-' + entry.name, onClick: () => void fixLegacyKeys(entry), title: confirmingKey === entry.id + ':fix' ? translate('skills.switch.confirm') : undefined, style: { fontSize: '11px', padding: '2px 9px', borderRadius: 'var(--dsh-svc-radius-control)', border: '1px solid var(--dsw-alias-state-warn-primary)', background: confirmingKey === entry.id + ':fix' ? 'rgba(198,128,0,0.14)' : 'transparent', color: 'var(--dsw-alias-state-warn-primary)', cursor: 'pointer' } }, confirmingKey === entry.id + ':fix' ? translate('skills.switch.confirm') : translate('skills.fix.legacy')) : null) : null
          const switches = entry.invalid === undefined ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px', alignItems: 'flex-end', flexShrink: 0, marginInlineStart: 'auto', maxWidth: '100%' } },
            React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: '7px', fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)' } }, translate('skills.switch.model'),
              pillSwitch(entry.invocation.model, { testid: 'skill-switch-model-' + entry.name, disabled: !entry.writable, armed: confirmingKey === entry.id + ':model', title: confirmingKey === entry.id + ':model' ? translate('skills.switch.confirm') : undefined, onClick: () => void toggleSkill(entry, 'model') })),
            React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: '7px', fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)' } }, translate('skills.switch.user'),
              pillSwitch(entry.invocation.user, { testid: 'skill-switch-user-' + entry.name, disabled: !entry.writable, armed: confirmingKey === entry.id + ':user', title: confirmingKey === entry.id + ':user' ? translate('skills.switch.confirm') : undefined, onClick: () => void toggleSkill(entry, 'user') })),
            data !== null && data.llmAvailable ? React.createElement('button', { type: 'button', 'data-testid': 'skill-describe-' + entry.name, onClick: () => void openDescribe(entry), className: svcButtonClass('row'), style: { fontSize: '11px', padding: '3px 10px' } }, controlGlyph('generate'), ' ', translate('skills.describe.button')) : null) : null
          const headerRow = React.createElement('button', { type: 'button', 'data-testid': 'skill-header-' + entry.name, 'aria-expanded': String(expanded), onClick: () => toggleSkillExpanded(entry.id), style: { display: 'flex', alignItems: 'flex-start', gap: '8px', width: '100%', padding: 0, border: 0, background: 'transparent', color: 'inherit', textAlign: 'left', cursor: 'pointer' } },
            React.createElement('span', { 'aria-hidden': 'true', style: { flexShrink: 0, fontSize: '11px', lineHeight: '20px', color: 'var(--dsw-alias-label-tertiary)' } }, controlGlyph('expand', expanded)),
            React.createElement('div', { style: { minWidth: 0, flex: 1 } }, nameLine))
          const body = expanded ? React.createElement('div', { 'data-testid': 'skill-body-' + entry.name, style: { marginTop: '2px' } },
            React.createElement('div', { style: { display: 'flex', gap: '12px', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap' } },
              React.createElement('div', { style: { minWidth: 0, flex: '1 1 220px' } }, descLine, usageLine),
              switches),
            noteLine) : null
          return React.createElement('div', { key: entry.id, 'data-testid': 'skill-entry-' + entry.name, style: expanded || describe?.entry.id === entry.id ? { ...entryCard, gridColumn: '1/-1' } : entryCard },
            headerRow,
            invalidLine,
            body)
        }

        const renderLogBox = (testid, lines, showHeader) => lines.length === 0 ? null : React.createElement('div', { 'data-testid': testid, style: { marginTop: '9px', padding: '7px 10px', borderRadius: '7px', background: 'var(--dsw-alias-bg-layer-3)', border: '1px solid var(--dsw-alias-border-l2)', maxHeight: '130px', overflowY: 'auto' } },
          showHeader ? React.createElement('div', { style: { fontSize: '11px', fontWeight: 700, color: 'var(--dsw-alias-label-secondary)', marginBottom: '3px' } }, translate('skills.log.title')) : null,
          ...lines.map((line, index) => React.createElement('div', { key: index, style: { fontSize: '11px', lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary)', fontFamily: 'var(--dsh-svc-font-mono)', overflowWrap: 'anywhere' } }, line)))

        const renderDescribeDialog = (entryOverride) => {
          if (describe === null) return null
          const entry = entryOverride ?? describe.entry
          const { models, modelItem, draft, busy, error, applied } = describe
          const inputStyle = { fontSize: '12px', padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', maxWidth: '100%' }
          const diffRows = draft === null ? null : [['description', entry.note !== undefined ? entry.note.description : '', draft.description], ['usage', entry.note !== undefined ? entry.note.usage : '', draft.usage === '' ? null : draft.usage]].map(([field, oldText, newText]) =>
            React.createElement('div', { key: field, 'data-testid': 'skill-diff-' + field, style: { marginBottom: '9px' } },
              React.createElement('div', { style: { fontSize: '12px', fontWeight: 700, marginBottom: '3px' } }, translate('skills.apply.' + field)),
              React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', textDecoration: 'line-through', lineHeight: 1.45 } }, translate('skills.apply.old') + '：' + (oldText === '' ? '—' : oldText)),
              React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-primary)', lineHeight: 1.45 } }, translate('skills.apply.new') + '：' + (newText === null ? translate('skills.apply.keepusage') : newText))))
          return React.createElement('div', { key: 'skill-describe-' + entry.id, 'data-testid': 'skill-describe-dialog', style: { gridColumn: '1/-1', minWidth: 0, overflowWrap: 'anywhere', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '12px', padding: '14px 16px', marginBottom: '14px', background: 'var(--dsh-svc-raised-bg)' } },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' } },
              React.createElement('div', { style: { fontSize: '14px', fontWeight: 700 } }, translate('skills.describe.title', { name: entry.name })),
              React.createElement('button', { type: 'button', 'aria-label': translate('skills.close'), onClick: () => setDescribe(null), style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', fontSize: '15px' } }, controlGlyph('close'))),
            models === null && error === '' ? React.createElement('p', { role: 'status', style: hint }, translate('skills.describe.models.loading')) : null,
            (models === null && error !== '') || models?.length === 0 ? React.createElement('button', { type: 'button', 'data-testid': 'skill-models-retry', onClick: () => void openDescribe(entry), className: svcButtonClass('neutral', 'sm') }, translate('common.retry')) : null,
            models !== null && models.length === 0 ? React.createElement('p', { style: hint }, translate('skills.describe.models.empty')) : null,
            models !== null && models.length > 0 ? React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '10px', flexWrap: 'wrap' } },
              React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, translate('skills.describe.model')),
              React.createElement('select', { 'data-testid': 'skill-describe-model', value: modelItem === null ? '' : skillModelKey(modelItem), onChange: (event) => setDescribe((prev) => prev === null ? prev : { ...prev, modelItem: models.find((item) => skillModelKey(item) === event.target.value) ?? null }), style: inputStyle },
                models.map((item) => React.createElement('option', { key: skillModelKey(item), value: skillModelKey(item) }, item.providerName + ' / ' + item.name))),
              draft === null ? React.createElement('button', { type: 'button', 'data-testid': 'skill-describe-run', disabled: busy || modelItem === null, onClick: () => void runDescribe(), className: svcButtonClass('neutral', 'sm') }, busy ? translate('skills.describe.running') : translate('skills.describe.run')) : null) : null,
            error !== '' ? React.createElement('p', { 'data-testid': 'skill-describe-error', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, mapSkillErrorMessage(translate, error)) : null,
            renderLogBox('skill-describe-log', describeLogs.map((line) => formatSkillLogLine(translate, line))),
            diffRows,
            applied ? React.createElement('p', { 'data-testid': 'skill-apply-done', style: { ...hint, color: 'var(--dsw-alias-label-secondary)' } }, '✓ ' + translate('skills.apply.done')) : null,
            draft !== null && !applied ? React.createElement('p', { 'data-testid': 'skill-note-disclaimer', style: { ...hint, fontSize: '11px' } }, translate('skills.note.panelOnly')) : null,
            draft !== null && !applied ? React.createElement('button', { type: 'button', 'data-testid': 'skill-apply-confirm', disabled: busy, onClick: () => void applyDraft(), className: svcButtonClass('primary', 'sm') }, translate('skills.apply.confirm')) : null)
        }

        // 过滤后的可见条目：顶部「全部展开」按钮、图表交互筛选与分组列表共用同一份口径。
        const allEntries = data !== null && Array.isArray(data.entries) ? data.entries : []
        const needle = filterText.trim().toLowerCase()
        const hasFacetFilters = statusFilter !== '' || sourceFilter !== '' || noteFilter !== ''
        const toggleStatusFilter = (next) => { setStatusFilter((prev) => prev === next ? '' : next); setRenderLimit(SKILLS_RENDER_BATCH) }
        const toggleSourceFilter = (next) => { setSourceFilter((prev) => prev === next ? '' : next); setRenderLimit(SKILLS_RENDER_BATCH) }
        const toggleNoteFilter = (next) => { setNoteFilter((prev) => prev === next ? '' : next); setRenderLimit(SKILLS_RENDER_BATCH) }
        const clearFacetFilters = () => { setStatusFilter(''); setSourceFilter(''); setNoteFilter(''); setRenderLimit(SKILLS_RENDER_BATCH) }
        const entryStatusKey = (entry) => {
          if (entry.invalid !== undefined) return 'invalid'
          if (entry.invocation?.model) return 'auto'
          if (entry.invocation?.user) return 'manual'
          return 'disabled'
        }
        const visibleEntries = data === null ? [] : allEntries.filter((entry) => {
          if (needle !== '' && !entry.name.toLowerCase().includes(needle)) return false
          if (statusFilter !== '' && entryStatusKey(entry) !== statusFilter) return false
          if (sourceFilter !== '' && entry.source !== sourceFilter) return false
          if (noteFilter === 'annotated' && !entry.annotated) return false
          if (noteFilter === 'unannotated' && (entry.invalid !== undefined || entry.annotated)) return false
          if (noteFilter === 'stale' && !(entry.annotated && entry.note?.stale === true)) return false
          return true
        })
        const expandedSkillSet = new Set(expandedSkillIds)
        const allVisibleExpanded = visibleEntries.length > 0 && visibleEntries.every((entry) => expandedSkillSet.has(entry.id))
        const toggleAllVisible = () => {
          const visibleIds = visibleEntries.map((entry) => entry.id)
          if (allVisibleExpanded) {
            const hide = new Set(visibleIds)
            setExpandedSkillIds((prev) => prev.filter((id) => !hide.has(id)))
            return
          }
          setExpandedSkillIds((prev) => [...new Set([...prev, ...visibleIds])])
        }

        const renderSkillsOverview = () => {
          if (data === null || allEntries.length === 0) return null
          const total = allEntries.length
          const counts = { auto: 0, manual: 0, disabled: 0, invalid: 0 }
          let validTotal = 0
          let freshNotes = 0
          let staleNotes = 0
          let shadowedCount = 0
          let readonlyCount = 0
          const sourceMap = new Map()
          for (const entry of allEntries) {
            const status = entryStatusKey(entry)
            counts[status] += 1
            if (status !== 'invalid') {
              validTotal += 1
              if (entry.annotated) {
                if (entry.note?.stale === true) staleNotes += 1
                else freshNotes += 1
              }
            }
            if (entry.shadowed) shadowedCount += 1
            if (!entry.writable) readonlyCount += 1
            const srcKey = entry.source || 'custom'
            sourceMap.set(srcKey, (sourceMap.get(srcKey) || 0) + 1)
          }
          const annotatedTotal = freshNotes + staleNotes
          const unannotatedTotal = Math.max(0, validTotal - annotatedTotal)
          const noteCoveragePct = validTotal > 0 ? Math.round((annotatedTotal / validTotal) * 100) : 0
          const freshPct = validTotal > 0 ? Math.round((freshNotes / validTotal) * 100) : 0
          const stalePct = validTotal > 0 ? Math.round((staleNotes / validTotal) * 100) : 0
          const sourceRows = Array.from(sourceMap.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          const maxSourceCount = sourceRows.reduce((max, [, cnt]) => Math.max(max, cnt), 1)

          const statusSegments = [
            { key: 'auto', label: translate('skills.group.auto'), count: counts.auto, color: '#2fbf71' },
            { key: 'manual', label: translate('skills.group.manual'), count: counts.manual, color: '#4f8cff' },
            { key: 'disabled', label: translate('skills.group.disabled'), count: counts.disabled, color: '#8b98a8' },
            { key: 'invalid', label: translate('skills.visual.invalid'), count: counts.invalid, color: '#f3a83b' },
          ]
          const kpiCard = { padding: '10px 12px', borderRadius: '8px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '7px' }
          const kpiHead = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }
          const kpiLabel = { fontSize: '11.5px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' }
          const chipBtnStyle = (active, accent) => ({
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            padding: '2px 7px',
            borderRadius: '6px',
            border: active ? `1px solid ${accent}` : '1px solid var(--dsw-alias-border-l1)',
            background: active ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
            color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
            font: 'inherit',
            fontSize: '12px',
            fontWeight: active ? 650 : 500,
            cursor: 'pointer',
            fontVariantNumeric: 'tabular-nums',
          })

          return React.createElement('div', { 'data-testid': 'skills-overview-panel', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%,185px), 1fr))', gap: '16px', marginBottom: '16px' } },
            // 卡 1：调用状态分布（可点击筛选）
            React.createElement('div', { 'data-testid': 'skills-kpi-status', style: kpiCard },
              React.createElement('div', { style: kpiHead },
                React.createElement('span', { style: kpiLabel }, translate('skills.visual.statusTitle')),
                React.createElement('span', { style: svcBadgeStyle('info') }, translate('skills.visual.totalCount', { count: total }))),
              React.createElement('div', { 'data-testid': 'skills-status-bar', 'aria-hidden': 'true', style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: '2px' } },
                statusSegments.filter((seg) => seg.count > 0).map((seg) => React.createElement('div', {
                  key: seg.key,
                  title: `${seg.label}: ${seg.count}`,
                  style: { width: Math.max(4, (seg.count / total) * 100) + '%', height: '100%', background: seg.color },
                }))),
              React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } },
                statusSegments.filter((seg) => seg.count > 0 || seg.key !== 'invalid').map((seg) => React.createElement('button', {
                  key: seg.key,
                  type: 'button',
                  'data-testid': 'skills-filter-status-' + seg.key,
                  'aria-pressed': String(statusFilter === seg.key),
                  onClick: () => toggleStatusFilter(seg.key),
                  style: chipBtnStyle(statusFilter === seg.key, seg.color),
                },
                  React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: seg.color, flexShrink: 0 } }),
                  seg.label,
                  React.createElement('span', { style: { fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, String(seg.count)))))),
            // 卡 2：AI 注释覆盖率（可点击筛选）
            React.createElement('div', { 'data-testid': 'skills-kpi-notes', style: kpiCard },
              React.createElement('div', { style: kpiHead },
                React.createElement('span', { style: kpiLabel }, translate('skills.visual.notesTitle')),
                React.createElement('span', { style: { fontSize: '14px', fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-primary)' } }, `${noteCoveragePct}%`)),
              React.createElement('div', { 'data-testid': 'skills-notes-bar', 'aria-hidden': 'true', style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: freshNotes > 0 && staleNotes > 0 ? '2px' : 0 } },
                freshNotes > 0 ? React.createElement('div', { style: { width: Math.max(3, freshPct) + '%', height: '100%', background: 'var(--dsh-svc-success)' } }) : null,
                staleNotes > 0 ? React.createElement('div', { style: { width: Math.max(3, stalePct) + '%', height: '100%', background: '#f3a83b' } }) : null),
              React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } },
                React.createElement('button', {
                  type: 'button',
                  'data-testid': 'skills-filter-note-annotated',
                  'aria-pressed': String(noteFilter === 'annotated'),
                  onClick: () => toggleNoteFilter('annotated'),
                  style: chipBtnStyle(noteFilter === 'annotated', '#2fbf71'),
                },
                  React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: '#2fbf71', flexShrink: 0 } }),
                  translate('skills.visual.noteAnnotated'),
                  React.createElement('span', { style: { fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, String(annotatedTotal))),
                React.createElement('button', {
                  type: 'button',
                  'data-testid': 'skills-filter-note-unannotated',
                  'aria-pressed': String(noteFilter === 'unannotated'),
                  onClick: () => toggleNoteFilter('unannotated'),
                  style: chipBtnStyle(noteFilter === 'unannotated', '#4f8cff'),
                },
                  React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: '#8b98a8', flexShrink: 0 } }),
                  translate('skills.visual.noteUnannotated'),
                  React.createElement('span', { style: { fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, String(unannotatedTotal))),
                staleNotes > 0 ? React.createElement('button', {
                  type: 'button',
                  'data-testid': 'skills-filter-note-stale',
                  'aria-pressed': String(noteFilter === 'stale'),
                  onClick: () => toggleNoteFilter('stale'),
                  style: chipBtnStyle(noteFilter === 'stale', '#f3a83b'),
                },
                  React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: '#f3a83b', flexShrink: 0 } }),
                  translate('skills.visual.noteStale'),
                  React.createElement('span', { style: { fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, String(staleNotes))) : null)),
            // 卡 3：来源目录分布（横向柱条，可点击筛选）
            React.createElement('div', { 'data-testid': 'skills-kpi-sources', style: kpiCard },
              React.createElement('div', { style: kpiHead },
                React.createElement('span', { style: kpiLabel }, translate('skills.visual.sourcesTitle')),
                React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' } },
                  shadowedCount > 0 ? React.createElement('span', { style: svcBadgeStyle('warning') }, translate('skills.visual.shadowedCount', { count: shadowedCount })) : null,
                  readonlyCount > 0 ? React.createElement('span', { style: svcBadgeStyle('neutral') }, translate('skills.visual.readonlyCount', { count: readonlyCount })) : null,
                  shadowedCount === 0 && readonlyCount === 0 ? React.createElement('span', { style: svcBadgeStyle('neutral') }, translate('skills.visual.sourceKinds', { count: sourceRows.length })) : null)),
              React.createElement('div', { style: { display: 'grid', gap: '4px' } },
                sourceRows.slice(0, 4).map(([srcKey, cnt]) => {
                  const srcLabel = translate('skills.source.' + srcKey) === 'skills.source.' + srcKey ? srcKey : translate('skills.source.' + srcKey)
                  const barPct = Math.max(8, Math.round((cnt / maxSourceCount) * 100))
                  const active = sourceFilter === srcKey
                  return React.createElement('button', {
                    key: srcKey,
                    type: 'button',
                    'data-testid': 'skills-source-bar-' + srcKey,
                    'aria-pressed': String(active),
                    onClick: () => toggleSourceFilter(srcKey),
                    style: {
                      display: 'grid',
                      gridTemplateColumns: 'minmax(0, 1fr) 56px 24px',
                      alignItems: 'center',
                      gap: '6px',
                      width: '100%',
                      padding: '2px 4px',
                      borderRadius: '5px',
                      border: active ? '1px solid #4f8cff' : '1px solid transparent',
                      background: active ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
                      color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
                      font: 'inherit',
                      fontSize: '11px',
                      textAlign: 'left',
                      cursor: 'pointer',
                    },
                  },
                    React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: active ? 650 : 500 } }, srcLabel),
                    React.createElement('span', { 'aria-hidden': 'true', style: { display: 'block', height: '5px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                      React.createElement('span', { style: { display: 'block', height: '100%', width: barPct + '%', background: active ? '#4f8cff' : 'rgba(79, 140, 255, 0.55)', ...fullRound('999px') } })),
                    React.createElement('span', { style: { textAlign: 'right', fontWeight: 650, fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-primary)' } }, String(cnt)))
                }))))
        }

        const renderGroups = () => {
          if (data === null || data.entries.length === 0) return React.createElement('div', null,
            describe !== null ? renderDescribeDialog() : null,
            React.createElement('p', { style: hint }, translate('skills.empty')))
          if (visibleEntries.length === 0 && hasFacetFilters) {
            return React.createElement('div', { 'data-testid': 'skills-filtered-empty', style: { padding: '14px', borderRadius: '8px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
              describe !== null ? renderDescribeDialog() : null,
              React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, translate('skills.visual.emptyFiltered')),
              React.createElement('button', { type: 'button', className: svcButtonClass('ghost', 'sm'), onClick: clearFacetFilters }, translate('skills.visual.clearFilters')))
          }
          const invalidEntries = visibleEntries.filter((entry) => entry.invalid !== undefined)
          const validEntries = visibleEntries.filter((entry) => entry.invalid === undefined)
          const GROUP_ACCENT = { auto: '#2fbf71', manual: '#4f8cff', disabled: '#8b98a8' }
          const groups = [
            ['skills.group.auto', validEntries.filter((entry) => entry.invocation.model)],
            ['skills.group.manual', validEntries.filter((entry) => !entry.invocation.model && entry.invocation.user)],
            ['skills.group.disabled', validEntries.filter((entry) => !entry.invocation.model && !entry.invocation.user)],
          ]
          let budget = renderLimit
          const shownInvalid = invalidEntries.slice(0, budget)
          budget -= shownInvalid.length
          const shownGroups = groups.map(([label, items]) => {
            const shown = items.slice(0, budget)
            budget -= shown.length
            return [label, items, shown]
          })
          const shownCount = shownInvalid.length + shownGroups.reduce((sum, [, , shown]) => sum + shown.length, 0)
          const remaining = visibleEntries.length - shownCount
          // 正在编辑的注释草稿不属于列表切片：条目被过滤、换组或翻到未渲染页后仍保留对话框。
          const isDraft = (entry) => entry.id === describe.entry.id
          const detachedDescribe = describe !== null && !shownInvalid.some(isDraft) && !shownGroups.some(([, , shown]) => shown.some(isDraft)) ? renderDescribeDialog() : null
          const renderItem = (entry) => {
            const entryNode = renderEntry(entry)
            if (describe !== null && describe.entry.id === entry.id) {
              return [entryNode, renderDescribeDialog(entry)]
            }
            return [entryNode]
          }
          return React.createElement('div', null,
            detachedDescribe,
            shownInvalid.length > 0 ? React.createElement('div', { 'data-testid': 'skills-invalid-group', style: { ...skillsGrid, marginBottom: '12px' } }, shownInvalid.flatMap(renderItem)) : null,
            shownGroups.map(([label, items, shown]) => {
              if (shown.length === 0) return null
              const groupKey = label.split('.').pop()
              return React.createElement('div', { key: label, 'data-testid': 'skills-group-' + groupKey, style: { ...skillsGrid, marginBottom: '20px' } },
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', gridColumn: '1/-1', fontSize: '15px', fontWeight: 700, margin: '0', color: 'var(--dsw-alias-label-secondary)' } },
                  React.createElement('span', { 'aria-hidden': 'true', style: { width: '8px', height: '8px', ...fullRound('50%'), background: GROUP_ACCENT[groupKey] || '#8b98a8', flexShrink: 0 } }),
                  translate(label) + ' · ' + items.length),
                shown.flatMap(renderItem))
            }),
            remaining > 0 ? React.createElement('button', {
              type: 'button',
              'data-testid': 'skills-list-show-more',
              className: svcButtonClass('neutral', 'sm'),
              onClick: () => setRenderLimit((current) => current + SKILLS_RENDER_BATCH),
            }, translate('skills.list.showMore', { remaining })) : null)
        }

        // 跳过原因 → 本地化标签：已知原因走词典，未知原因原样透出（已注释条目不再进跳过清单，
        // 而是单列「将覆盖」候选，见 renderBatchCard）。
        const skipReasonLabel = (reason) => {
          if (reason === 'shadowed') return translate('skills.skip.shadowed')
          if (typeof reason === 'string' && reason.startsWith('legacy-invocation-key')) return translate('skills.skip.reason.legacy-invocation-key')
          const mapped = translate('skills.skip.reason.' + reason)
          return mapped === 'skills.skip.reason.' + reason ? reason : mapped
        }

        const renderBatchCard = () => {
          // 页面刷新会丢掉本端计划但宿主仍停在 planned（孤儿状态）：此时按空闲处理，
          // 让「生成计划」按钮回来形成闭环，而不是卡在没有可用按钮的死路里。
          const effectivePhase = batch !== null && batch.phase === 'planned' && batchPlan === null ? 'idle' : batch !== null ? batch.phase : 'idle'
          const phaseLabel = effectivePhase
          const progress = batch !== null && batch.total > 0 ? Math.round((batch.done / batch.total) * 100) : 0
          const batchAnnotatedCount = Array.isArray(batchPlan?.annotated) ? batchPlan.annotated.length : 0
          const batchPlanTotal = batchPlan !== null ? (batchPlan.candidates.length + batchAnnotatedCount + batchPlan.skipped.length) : 0
          return React.createElement('div', { 'data-testid': 'skills-batch-card', style: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '12px', padding: '13px 15px', margin: '12px 0', background: 'var(--dsh-svc-raised-bg)' } },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' } },
              React.createElement('div', { style: { fontSize: '13.5px', fontWeight: 700 } }, translate('skills.batch.title')),
              React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-collapse', onClick: () => setBatchCardOpen(false), style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', fontSize: '12px' } }, translate('skills.batch.collapse'), ' ', controlGlyph('expand', true))),
            React.createElement('p', { style: { ...hint, marginTop: '4px' } }, translate('skills.batch.hint')),
            modelsError ? React.createElement('div', { style: hint }, mapSkillErrorMessage(translate, modelsError), ' ',
              React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-models-retry', onClick: () => void refreshBatchModels(), className: svcButtonClass('neutral', 'sm') }, translate('common.retry'))) : null,
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '9px', flexWrap: 'wrap' } },
              batchModels !== null && batchModels.length > 0 ? React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, translate('skills.batch.model'),
                React.createElement('select', { 'data-testid': 'skills-batch-model', value: batchModelItem === null ? '' : skillModelKey(batchModelItem), disabled: batchBusy || (batch !== null && batch.phase === 'running'), onChange: (event) => changeSkillsBatchModel(event.target.value), style: { fontSize: '12px', padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', maxWidth: '100%' } },
                  batchModels.map((item) => React.createElement('option', { key: skillModelKey(item), value: skillModelKey(item) }, item.providerName + ' / ' + item.name)))) : null,
              effectivePhase === 'idle' || effectivePhase === 'done' || effectivePhase === 'cancelled' ? React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-plan', disabled: batchBusy, onClick: () => void planBatch(), className: svcButtonClass('neutral', 'sm') }, translate('skills.batch.plan')) : null,
              batchPlan !== null ? React.createElement('span', { 'data-testid': 'skills-batch-candidates', style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
                translate('skills.batch.candidates', { count: batchPlan.candidates.length }) + (batchPlan.estBytes > 0 ? ' · ' + translate('skills.batch.estBytes', { size: formatSkillBytes(batchPlan.estBytes) }) : '') + (batchAnnotatedCount > 0 ? ' · ' + translate('skills.batch.annotated', { count: batchAnnotatedCount }) : '') + ' · ' + translate('skills.batch.skipped', { count: batchPlan.skipped.length })) : null,
              batchPlan !== null && effectivePhase === 'planned' ? React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-start', disabled: batchBusy || (batchPlan.candidates.length === 0 && batchAnnotatedCount === 0), onClick: () => void startBatch(), title: batchAnnotatedArmed ? translate('skills.switch.confirm') : undefined, className: svcButtonClass('primary', 'sm'), ...(batchAnnotatedArmed ? { style: { background: 'var(--dsh-svc-warning)', borderColor: 'var(--dsh-svc-warning)' } } : {}) }, batchAnnotatedArmed && batchAnnotatedCount > 0 ? translate('skills.batch.forceConfirm', { count: batchAnnotatedCount }) : translate('skills.batch.start')) : null,
              batch !== null && batch.phase === 'running' ? React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-cancel', onClick: () => void cancelBatch(), className: svcButtonClass('dangerGhost', 'sm') }, translate('skills.batch.cancel')) : null,
              batch !== null ? React.createElement('span', { 'data-testid': 'skills-batch-phase', style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('skills.batch.phase.' + phaseLabel)) : null),
            batchPlan !== null && batchPlanTotal > 0
              ? React.createElement('div', { 'data-testid': 'skills-batch-plan-bar', 'aria-hidden': 'true', style: { marginTop: '8px', height: '6px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: '2px' } },
                  batchPlan.candidates.length > 0 ? React.createElement('div', { style: { width: Math.max(4, (batchPlan.candidates.length / batchPlanTotal) * 100) + '%', height: '100%', background: '#4f8cff' } }) : null,
                  batchAnnotatedCount > 0 ? React.createElement('div', { style: { width: Math.max(4, (batchAnnotatedCount / batchPlanTotal) * 100) + '%', height: '100%', background: '#f3a83b' } }) : null,
                  batchPlan.skipped.length > 0 ? React.createElement('div', { style: { width: Math.max(4, (batchPlan.skipped.length / batchPlanTotal) * 100) + '%', height: '100%', background: '#8b98a8' } }) : null)
              : null,
            batchPlan !== null && batchPlan.candidates.length === 0 && batchAnnotatedCount === 0 ? React.createElement('p', { style: hint }, translate('skills.batch.no-candidates')) : null,
            // 跳过清单不只报数量：可展开查看每条的名称与原因（宿主本来就下发了 name+reason）。
            (() => {
              if (batchPlan === null || batchPlan.skipped.length === 0) return null
              return React.createElement('div', { 'data-testid': 'skills-batch-skipped', style: { marginTop: '6px' } },
                React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-skipped-toggle', onClick: () => setSkippedOpen((value) => !value), style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', fontSize: '11.5px', padding: 0 } },
                  controlGlyph('expand', skippedOpen), ' ', translate('skills.skippedList') + '（' + batchPlan.skipped.length + '）'),
                skippedOpen ? React.createElement('div', { style: { marginTop: '4px', fontSize: '11.5px', lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary)' } },
                  batchPlan.skipped.map((item, index) => React.createElement('div', { key: item.id ?? index, 'data-testid': 'skills-batch-skipped-item' },
                    (item.name === '' ? item.id : item.name) + translate('skills.colon') + skipReasonLabel(item.reason)))) : null)
            })(),
            // 将覆盖清单：已注释条目单列，展开看名称（强制覆盖前先看后果清单，两段式确认具象化）。
            (() => {
              const annotatedItems = Array.isArray(batchPlan?.annotated) ? batchPlan.annotated : []
              if (batchPlan === null || annotatedItems.length === 0) return null
              return React.createElement('div', { 'data-testid': 'skills-batch-annotated', style: { marginTop: '6px' } },
                React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-annotated-toggle', onClick: () => setAnnotatedListOpen((value) => !value), style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', fontSize: '11.5px', padding: 0 } },
                  controlGlyph('expand', annotatedListOpen), ' ', translate('skills.batch.annotatedList') + '（' + annotatedItems.length + '）'),
                annotatedListOpen ? React.createElement('div', { style: { marginTop: '4px', fontSize: '11.5px', lineHeight: 1.6, color: 'var(--dsh-svc-warning)' } },
                  annotatedItems.map((item, index) => React.createElement('div', { key: item.id ?? index, 'data-testid': 'skills-batch-annotated-item' },
                    (item.name === '' ? item.id : item.name)))) : null)
            })(),
            batch !== null && batch.total > 0 && effectivePhase !== 'idle' ? (() => {
              const failuresNode = Array.isArray(batch.failures) && batch.failures.length > 0 ? React.createElement('div', { 'data-testid': 'skills-batch-failures', style: { marginTop: '7px', fontSize: '11.5px', color: 'var(--dsw-alias-state-error-primary)', lineHeight: 1.5 } },
                translate('skills.batch.failures', { count: batch.failures.length }) + '：' + batch.failures.map((failure) => failure.name + '(' + failure.reason + ')').join('、')) : null
              const logLines = Array.isArray(batch.logs) ? batch.logs : []
              const logNode = logLines.length === 0 ? null : React.createElement('div', null,
                React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-log-toggle', onClick: () => setBatchLogOpen((value) => !value), style: { marginTop: '7px', border: 0, background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', fontSize: '11.5px', padding: 0 } },
                  controlGlyph('expand', batchLogOpen), ' ', translate('skills.log.title') + '（' + logLines.length + '）'),
                batchLogOpen ? renderLogBox('skills-batch-log', logLines.slice(-30).map((line) => formatSkillLogLine(translate, line)), false) : null)
              return React.createElement('div', { style: { marginTop: '10px' } },
                React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '5px' } },
                  React.createElement('div', { 'data-testid': 'skills-batch-progress', role: 'status', style: { minWidth: 0, overflowWrap: 'anywhere', fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' } },
                    translate('skills.batch.progress', { done: batch.done, total: batch.total }) + (batch.current !== null ? ' · ' + translate('skills.batch.current', { name: batch.current }) : '')),
                  React.createElement('span', { style: { fontSize: '11.5px', fontWeight: 650, color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums' } }, `${progress}%`)),
                React.createElement('div', { style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex' } },
                  React.createElement('div', { style: { height: '100%', width: progress + '%', background: 'var(--dsh-svc-success)', ...fullRound('999px'), transition: 'width .3s' } })),
                failuresNode,
                logNode)
            })() : null)
        }

        // 批量注释默认折叠成单个入口按钮；有任务在途（运行/待开始）或已有进度快照时自动展开。
        const [batchCardOpen, setBatchCardOpen] = useState(() => batch !== null)
        useEffect(() => {
          if (batch !== null && (batch.phase === 'running' || batch.phase === 'planned')) setBatchCardOpen(true)
        }, [batch !== null && batch.phase])
        // 维护子页统一用卡式容器（同 subagent-section 的 cardStyle / restart-card 的 card），
        // 使本页首块与其它子页一样从 tab-panel 内容顶开始、底部留出同量留白。
        return React.createElement('div', { 'data-testid': 'skills-section', style: svcCardStyle() },
          React.createElement(SvcSectionHeader, {
            action: React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              data !== null && data.llmAvailable ? React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-toggle', 'aria-expanded': String(batchCardOpen), onClick: () => setBatchCardOpen((value) => !value), className: svcButtonClass('neutral', 'sm'), ...(batchCardOpen ? { style: { borderColor: 'var(--dsw-alias-label-dimmed)' } } : {}) }, controlGlyph('expand', batchCardOpen), ' ', translate('skills.batch.toggle')) : null,
              // 条目默认折叠：一键全开/全收当前可见条目（过滤后只作用于命中的那些）。
              React.createElement('button', { type: 'button', 'data-testid': 'skills-expand-all', 'data-variant': 'neutral', disabled: visibleEntries.length === 0, className: svcButtonClass('neutral', 'sm'), onClick: () => toggleAllVisible() }, allVisibleExpanded ? translate('skills.collapseAll') : translate('skills.expandAll')),
              refreshButtonNode({
                testId: 'skills-refresh',
                title: translate('skills.refresh'),
                ariaLabel: translate('skills.refresh'),
                busy: loading,
                translate,
                onClick: () => { void load() },
              })),
          }),
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', marginBottom: '10px' } },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', flex: '1 1 200px', minWidth: 0 } },
              React.createElement('input', { 'data-testid': 'skills-filter', type: 'search', 'aria-label': translate('skills.filter'), value: filterText, placeholder: translate('skills.filter'), onChange: (event) => { setFilterText(event.target.value); setRenderLimit(SKILLS_RENDER_BATCH) }, style: { fontSize: '12px', padding: '6px 10px', borderRadius: '7px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', flex: '1 1 240px', minWidth: 0, maxWidth: '420px', boxSizing: 'border-box' } }),
              hasFacetFilters ? React.createElement('div', { 'data-testid': 'skills-active-filters', style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                React.createElement('span', { style: svcBadgeStyle('info') }, translate('skills.visual.filterActive', { shown: visibleEntries.length, total: allEntries.length })),
                React.createElement('button', { type: 'button', 'data-testid': 'skills-clear-filters', className: svcButtonClass('ghost', 'sm'), onClick: clearFacetFilters }, translate('skills.visual.clearFilters'))) : null)),
          loading && data === null ? React.createElement('p', { role: 'status', style: hint }, translate('version.loading')) : null,
          (error !== '' || batchError !== '') ? React.createElement('p', { 'data-testid': 'skills-error', role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, mapSkillErrorMessage(translate, error !== '' ? error : batchError)) : null,
          data !== null ? React.createElement('p', { style: hint }, translate('skills.fileScope')) : null,
          batchCardOpen && data !== null && data.llmAvailable ? renderBatchCard() : null,
          renderSkillsOverview(),
          renderGroups())
      }
      return { SkillsSection, useSkillsBatch }
    }
