    // 每次激活独立持有会话列表、大小缓存和详情操作状态。快捷入口和维护页共享同一实例。
    function createSessionsSection({
        ctx, rpcCall, serviceTimer, useTranslation, sessionMarkdownText, sessionMarkdownLabels,
        browseTime, formatSessionTime, formatBytes, formatLocalDateTime, controlGlyph, refreshButtonNode,
        SvcPageHeader, SVC_TAB_PANEL_STYLE,
    }) {
      function sessionRowGlyph(kind) {
        const common = { 'aria-hidden': true, width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }
        if (kind === 'view') return React.createElement('svg', common,
          React.createElement('path', { d: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z' }),
          React.createElement('circle', { cx: 12, cy: 12, r: 3 }))
        if (kind === 'download') return React.createElement('svg', common,
          React.createElement('path', { d: 'M12 3v11' }),
          React.createElement('path', { d: 'm7 10 5 5 5-5' }),
          React.createElement('path', { d: 'M5 19h14' }))
        if (kind === 'archive') return React.createElement('svg', common,
          ...SVG_ICONS.backup.map(([tag, attrs], key) => React.createElement(tag, { ...attrs, key })))
        if (kind === 'delete') return React.createElement('svg', common,
          React.createElement('path', { d: 'M3 6h18' }),
          React.createElement('path', { d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6' }),
          React.createElement('path', { d: 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' }),
          React.createElement('path', { d: 'M10 11v6' }),
          React.createElement('path', { d: 'M14 11v6' }))
        return React.createElement('svg', common,
          React.createElement('rect', { x: 2, y: 3, width: 20, height: 5, rx: 1 }),
          React.createElement('path', { d: 'M4 8v11a2 2 0 0 0 2 2h2' }),
          React.createElement('path', { d: 'M20 8v11a2 2 0 0 1-2 2h-2' }),
          React.createElement('path', { d: 'm9 15 3-3 3 3' }),
          React.createElement('path', { d: 'M12 12v9' }))
      }

      // 会话行目录显示名：默认只显示末级目录；同名路径逐级补父级目录直到彼此可区分。
      // 根目录保持 "/"，空值不进入映射（调用方不渲染目录）；完整路径由调用方放在 title 上。
      function sessionPathLabels(paths) {
        const unique = []
        const seen = new Set()
        for (const value of Array.isArray(paths) ? paths : []) {
          if (typeof value !== 'string' || value === '') continue
          const raw = value.length > 1 ? (value.replace(/[\\/]+$/, '') || value) : value
          if (seen.has(raw)) continue
          seen.add(raw)
          unique.push(raw)
        }
        const segments = new Map()
        const labels = new Map()
        for (const raw of unique) {
          const parts = raw.split(/[\\/]+/).filter(Boolean)
          segments.set(raw, parts)
          labels.set(raw, parts.length > 0 ? parts[parts.length - 1] : raw)
        }
        // 每轮只给仍有同名冲突的路径补一级父目录；全部展开仍重名时停止，避免死循环。
        for (let round = 0; round <= 32; round += 1) {
          const groups = new Map()
          for (const raw of unique) {
            const label = labels.get(raw)
            const group = groups.get(label) || []
            group.push(raw)
            groups.set(label, group)
          }
          let changed = false
          for (const group of groups.values()) {
            if (group.length < 2) continue
            for (const raw of group) {
              const parts = segments.get(raw)
              const label = labels.get(raw)
              const depth = label.includes('/') ? label.split('/').length : 1
              if (depth < parts.length) {
                labels.set(raw, parts.slice(-(depth + 1)).join('/'))
                changed = true
              }
            }
          }
          if (!changed) break
        }
        return labels
      }
      // 会话总览（图形区）：月份桶键按本地时区取 YYYY-MM；调色板与 project-space 方块图同源。
      function sessionMonthKey(value) {
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
        const date = new Date(value)
        return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0')
      }
      const SESSIONS_OVERVIEW_PALETTE = ['#4f8cff', '#22a884', '#9b7bf5', '#f3a83b', '#26b8c9', '#d886bd', '#e6c84f', '#ee6b6e', '#8b98a8']
      const SESSIONS_MONTH_WINDOW = 12
      // 空 cwd 项目的筛选哨兵：'' 已被「未激活」占用；真实 cwd 不会包含 NUL 字符。
      const SESSIONS_NO_CWD_FILTER = '\u0000'
      function highlightSessionSnippet(text, query, keyPrefix) {
        const source = typeof text === 'string' ? text : ''
        const tokens = typeof query === 'string' ? query.trim().split(/\s+/).filter(Boolean) : []
        if (source === '' || tokens.length === 0) return source
        let pattern
        try {
          pattern = new RegExp(tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'gi')
        } catch (_) {
          return source
        }
        const children = []
        let cursor = 0
        let match
        let index = 0
        while ((match = pattern.exec(source)) !== null) {
          if (match.index > cursor) children.push(source.slice(cursor, match.index))
          children.push(React.createElement('mark', { key: keyPrefix + '-' + index, 'data-testid': keyPrefix + '-' + index, style: { background: 'rgba(198,128,0,0.24)', color: 'inherit', borderRadius: '3px', padding: '0 1px' } }, match[0]))
          cursor = match.index + match[0].length
          index += 1
        }
        if (children.length === 0) return source
        if (cursor < source.length) children.push(source.slice(cursor))
        return children
      }
      function mapSessionError(translate, code) {
        // 白屏修复二道闸：rpcCall 出口已把枚举对象归一为字符串；此处兜底把一切
        // 非字符串（未来绕过归一层的形状）压成可读文本，杜绝对象进 React children。
        if (typeof code !== 'string') {
          const error = code && typeof code === 'object' ? code : {}
          return typeof error.message === 'string' && error.message !== '' ? error.message : typeof error.code === 'string' && error.code !== '' ? error.code : 'unknown'
        }
        if (code === 'feature-disabled') return translate('sessions.error.feature-disabled')
        if (code === 'session-not-found') return translate('sessions.error.session-not-found')
        if (code === 'live-session-rejected') return translate('sessions.error.live-session-rejected')
        if (code === 'delete-linked') return translate('sessions.error.delete-linked')
        if (code === 'delete-unsupported') return translate('sessions.error.delete-unsupported')
        if (code === 'session-not-archived') return translate('sessions.error.session-not-archived')
        if (code === 'unknown-delete-plan') return translate('sessions.error.unknown-delete-plan')
        if (code === 'delete-plan-expired') return translate('sessions.delete.error.expired')
        if (code === 'delete-busy') return translate('sessions.delete.error.busy')
        if (code === 'delete-failed') return translate('sessions.delete.error.failed')
        if (code === 'invalid-session-ids') return translate('sessions.error.invalid-session-ids')
        if (code === 'unarchive-unsupported') return translate('sessions.error.unarchive-unsupported')
        if (code === 'network') return translate('sessions.error.network')
        return code
      }
      // v0.36：连续的系统事件合并为一块（DOM/视觉噪音双降），
      // 点击展开显示明细。普通事件原样保留。
      // v1.6.x：宿主对工具消息同样打 tool 标志
      // （tool/* 事件 + 通篇只有工具调用的 assistant/message），此处按**同类的连续事件**合并——
      // 系统事件与工具消息各自成块、绝不混排（两类事件语义不同，混排后块标题说不清）。
      // 记 firstIndex/lastIndex（块在 items 里的闭区间下标）：块成员恰好是这段切片，展开时直接
      // slice，不必按 seq 数值区间回扫全表（也免疫个别事件 seq 缺失）。
      // 返回 [{_block:'noise'|'tool', count, firstSeq, lastSeq, firstIndex, lastIndex} | event]。
      function collapseEventItems(items) {
        const out = []
        const list = Array.isArray(items) ? items : []
        for (let index = 0; index < list.length; index += 1) {
          const item = list[index]
          const kind = item.noise === true ? 'noise' : item.tool === true ? 'tool' : null
          if (kind === null) {
            out.push(item)
            continue
          }
          const last = out[out.length - 1]
          if (last !== undefined && last._block === kind) {
            last.count += 1
            last.lastSeq = item.seq
            last.lastIndex = index
          } else {
            out.push({ _block: kind, count: 1, firstSeq: item.seq, lastSeq: item.seq, firstIndex: index, lastIndex: index })
          }
        }
        return out
      }

      // v0.37：进详情前记录列表滚动位置，返回时恢复。
      // 滚动容器不是本插件的 DOM——官方设置面板的内容列（.VOzbGW_options，overflow-y:auto）在
      // panel > content 里，跨列表⇄详情切换一直挂载（哈希类名跨版本会漂，故不按类名找）。
      // 从点击行的 DOM 祖先链向上找第一个「真的能滚」的滚动祖先（computed overflowY；测试替身
      // 无 document 时回落 inline style）。找不到容器（宽度撑不满/异常布局）= 无需恢复，静默降级。
      function findSessionScrollContainer(event) {
        let node = event !== null && event !== undefined && event.currentTarget ? event.currentTarget : null
        const doc = typeof document !== 'undefined' ? document : null
        while (node !== null && node !== undefined && node.nodeType === 1) {
          let overflowY = ''
          if (doc !== null && doc.defaultView && typeof doc.defaultView.getComputedStyle === 'function') {
            try {
              const style = doc.defaultView.getComputedStyle(node)
              overflowY = style ? String(style.overflowY || '') : ''
            } catch (_) { /* 个别节点 computed style 抛错：当无样式处理 */ }
          } else if (node.style) {
            overflowY = String(node.style.overflowY || node.style.overflow || '')
          }
          if ((overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay')
            && typeof node.scrollHeight === 'number' && typeof node.clientHeight === 'number'
            && node.scrollHeight > node.clientHeight + 1) {
            return node
          }
          node = node.parentNode
        }
        return null
      }

      // v0.37 搜索命中定位（参考 dsh-session-kb 的 Locate）：命中窗口渲染完成后把详情滚动到
      // 目标命中行并闪烁高亮 2s。行按 testid sessions-jump-target-<seq> 找（seq 来自宿主可信
      // 清单，非用户输入）；滚动为 best-effort——测试替身无真实 DOM/行未渲染时静默跳过。
      function jumpScrollToHit(seq) {
        if (typeof document === 'undefined' || document === null) return () => {}
        try {
          const element = document.querySelector('[data-testid="sessions-jump-target-' + seq + '"]')
          if (element === null || element === undefined) return () => {}
          try {
            element.scrollIntoView({ behavior: 'smooth', block: 'center' })
          } catch (_) {
            try { element.scrollIntoView() } catch (_) {}
          }
          if (element.classList && typeof element.classList.add === 'function') {
            element.classList.add('dshsv-locate-flash')
            const disposeTimer = serviceTimer.timeout(() => {
              try {
                if (element.classList && typeof element.classList.remove === 'function') element.classList.remove('dshsv-locate-flash')
              } catch (_) {}
            }, 2000)
            return () => {
              disposeTimer()
              try {
                if (element.classList && typeof element.classList.remove === 'function') element.classList.remove('dshsv-locate-flash')
              } catch (_) {}
            }
          }
        } catch (_) {
          // 定位滚动失败不影响查看：保持现状
        }
        return () => {}
      }

      // v0.36：列表/体积缓存从组件 state 提升到
      // **模块级**（页面加载期间一直存活，设置面板关闭只是组件卸载、数据保留；刷新页面才清零）。
      // 测试替代环境的 ?test= 查询串让每个 renderer 独立评估本模块，互不污染。
      const sessionPanelListCache = { all: undefined, archived: undefined, deleted: undefined }
      // 每个 scope 上次成功读取的时刻：刷新失败时与旧列表一起展示，不把这次请求的发起时间冒充成功时间。
      const sessionPanelListUpdatedAt = { all: null, archived: null, deleted: null }
      const sessionPanelBytesCache = new Map()

      const SESSION_ARCHIVE_ERROR_KEYS = new Map([
        ['archive-confirmation-required', 'sessions.archive.error.confirmation-required'],
        ['archive-plan-stale', 'sessions.archive.stale'],
        ['archive-plan-expired', 'sessions.archive.stale'],
        ['unknown-archive-plan', 'sessions.archive.stale'],
        ['archive-plan-limit', 'sessions.archive.limit'],
        ['archive-limit-exceeded', 'sessions.archive.limit'],
        ['live-session-rejected', 'sessions.archive.error.live'],
        ['session-not-found', 'sessions.error.session-not-found'],
        ['invalid-session-ids', 'sessions.error.invalid-session-ids'],
        ['feature-disabled', 'sessions.error.feature-disabled'],
      ])
      const SESSION_ARCHIVE_ITEM_ERROR_KEYS = new Map([
        ...SESSION_ARCHIVE_ERROR_KEYS,
        ['active-session-rejected', 'sessions.archive.error.active-session'],
        ['archive-result-unknown', 'sessions.archive.error.result-unknown'],
      ])
      const SESSION_DELETE_ERROR_SPECS = [
        ['delete-plan-expired', 'sessions.delete.error.expired', true],
        ['unknown-delete-plan', 'sessions.error.unknown-delete-plan', true],
        ['delete-busy', 'sessions.delete.error.busy', true],
        ['delete-failed', 'sessions.delete.error.failed', false],
        ['delete-result-unknown', 'sessions.delete.error.unknown', false],
        ['live-session-rejected', 'sessions.error.live-session-rejected', true],
        ['delete-linked', 'sessions.error.delete-linked', true],
        ['delete-unsupported', 'sessions.error.delete-unsupported', true],
        ['session-not-archived', 'sessions.error.session-not-archived', true],
        ['session-not-found', 'sessions.error.session-not-found', true],
        ['feature-disabled', 'sessions.error.feature-disabled', true],
        ['invalid-session-ids', 'sessions.error.invalid-session-ids', true],
      ]
      const SESSION_DELETE_ERROR_KEYS = new Map(SESSION_DELETE_ERROR_SPECS.map(([code, key]) => [code, key]))
      const SESSION_DELETE_PLAN_REJECTED_CODES = new Set(SESSION_DELETE_ERROR_SPECS.filter(([, , reject]) => reject).map(([code]) => code))

      function SessionsSection({ standalone = false } = {}) {
        const translate = useTranslation()
        const { useState, useEffect, useRef } = React
        const SESSION_RENDER_BATCH = 50
        // 范围分段控件的档位顺序（radiogroup 的 ←→ 遍历顺序与 DOM 顺序一致）。
        const SESSION_FILTER_KEYS = ['all', 'archived', 'deleted']
        // 列表状态
        // 测试替身 React 的 useState 只接受直接值（不接受初始化函数），模块缓存读取放表达式里。
        const cachedArchivedList = sessionPanelListCache.archived
        const [list, setList] = useState(cachedArchivedList !== undefined ? cachedArchivedList : null)
        const [listUpdatedAt, setListUpdatedAt] = useState(sessionPanelListUpdatedAt.archived ?? null)
        // v0.36：列表/体积为模块级缓存——面板关闭再打开直接复用（零 RPC 秒开），
        // 切换筛选走同一缓存；「刷新」按钮强制重拉。
        const [loading, setLoading] = useState(cachedArchivedList === undefined)
        const [error, setError] = useState('')
        // 强制刷新失败但仍有可见列表：保留旧列表并标过期，不把整块替换成错误页。
        const [refreshError, setRefreshError] = useState('')
        // v0.36：行体积懒加载——bytesById 初始自模块级缓存，跨面板关闭复用
        //（刷新浏览器/宿主重启后宿主另有内存缓存接管 sessions-bytes 秒回）。
        const [bytesById, setBytesById] = useState(Object.fromEntries(sessionPanelBytesCache))
        const bytesInFlight = useRef(new Set())
        // v0.35：默认停在「仅归档」——不再每次打开都全量拉全部会话（过得快）。
        const [filter, setFilter] = useState('archived')      // all | archived | deleted
        // 长列表分批构建 DOM：选择/全选/搜索仍覆盖完整逻辑集合，仅限制当前渲染行数。
        const [renderLimit, setRenderLimit] = useState(SESSION_RENDER_BATCH)
        // 子代理正交筛选（toggle，非第四 scope）：all/archived 下叠加过滤 subagent 行；
        // deleted 墓碑记录无该标志，chip 在该视图隐藏但状态保留（切回即恢复）。
        const [subagentOnly, setSubagentOnly] = useState(false)
        // v2.x 会话总览（图形区）：图表筛选（项目/月份）是列表的正交过滤维度——
        // 只作用于普通列表视图，不进搜索命中视图；切 scope 时与搜索词一并清空；
        // 批量模式不退出，选择集由裁剪 effect 自动收敛。
        const [overviewOpen, setOverviewOpen] = useState(true)
        const [projectFilter, setProjectFilter] = useState('')
        const [monthFilter, setMonthFilter] = useState('')
        const [expandedYear, setExpandedYear] = useState(null)
        const clearOverviewFilters = () => { setProjectFilter(''); setMonthFilter(''); setExpandedYear(null) }
        const [sort, setSort] = useState('createdDesc')      // createdDesc | createdAsc | title | project
        // v1.4.x：按项目分区默认折叠——展开集合按项目路径记忆于组件 state（切换筛选/排序保留，
        // 面板重开回默认折叠；初始恒空 = 全折叠）。
        const [expandedProjects, setExpandedProjects] = useState([])
        const toggleProjectExpanded = (project) => setExpandedProjects((current) => current.includes(project) ? current.filter((value) => value !== project) : [...current, project])
        // 批量选择只作用于当前普通列表视图：进入后可点击整行（复选框仍可单独操作）或全选当前筛选结果；
        // 搜索结果/已删除记录不进入批量模式，切换筛选或进入详情时自动退出，避免把隐藏行带进选择集。
        const [batchMode, setBatchMode] = useState(false)
        const [selectedIds, setSelectedIds] = useState([])
        const [search, setSearch] = useState('')
        const [searchScopeArchived, setSearchScopeArchived] = useState(false)
        const [searchRunning, setSearchRunning] = useState(false)
        const [searchResult, setSearchResult] = useState(null)
        useEffect(() => {
          setRenderLimit(SESSION_RENDER_BATCH)
        }, [filter, subagentOnly, sort, search, searchScopeArchived])
        // 详情状态
        const [detail, setDetail] = useState(null)            // {sessionId, title, view: 'events'|'search', cursor, items, total, hitItems}
        const [detailLoading, setDetailLoading] = useState(false)
        const [detailError, setDetailError] = useState('')
        // v0.36：系统事件块的展开态（key=块首条 seq），默认折叠；v1.6.x 起工具消息块共用
        // 这一张表（seq 全局唯一，两类块不会撞 key）。显式记录的是**用户点击后的目标态**——
        // 传入当前生效态取反，块因命中自动展开时第一次点击就是「收起」（不是又置成展开）。
        const [eventBlockOpen, setEventBlockOpen] = useState({})
        const toggleEventBlock = (firstSeq, open) => setEventBlockOpen((current) => ({ ...current, [firstSeq]: !open }))
        // v0.37 详情返回保持列表滚动位置：进详情时保存一次、回列表时恢复一次。记录当下列表
        // 上下文（筛选/排序/搜索），返回时上下文一致才回写 scrollTop——在详情里切了筛选/
        // 搜了新词，列表内容已换，不恢复旧位置（避免冲到别的视图上）。
        const savedListScroll = useRef(null)
        const listScrollKey = () => filter + '\u0000' + sort + '\u0000' + search + '\u0000' + (searchScopeArchived ? 1 : 0)
        // 导出状态
        const [exportingId, setExportingId] = useState('')
        const [exportError, setExportError] = useState('')
        // 批量操作状态：按钮只处理当前选择中符合各动作边界的行（归档排除 live/已归档，
        // 删除只含非 live 的已归档行）；删除仍逐项向宿主申请 plan，并合并到一次确认中。
        const [batchWorking, setBatchWorking] = useState('')
        const [batchResult, setBatchResult] = useState('')
        const [batchError, setBatchError] = useState('')
        // 删除确认状态
        const [deletePlan, setDeletePlan] = useState(null)
        const [deleting, setDeleting] = useState(false)
        const [deleteError, setDeleteError] = useState('')
        const [deleteProgress, setDeleteProgress] = useState(null)
        const [deleteResults, setDeleteResults] = useState([])
        const deleteBusy = useRef(false)
        const deleteGeneration = useRef(0)
        const deleteProgressClosers = useRef(new Set())
        useEffect(() => () => {
          deleteGeneration.current += 1
          for (const close of deleteProgressClosers.current) close()
          deleteProgressClosers.current.clear()
        }, [])
        const [doneTick, setDoneTick] = useState(0)
        // 清除已删除记录状态
        const [clearPlan, setClearPlan] = useState(null)
        const [clearing, setClearing] = useState(false)
        const [clearError, setClearError] = useState('')
        // 归档/恢复状态
        const [archivingId, setArchivingId] = useState('')
        const [unarchivingId, setUnarchivingId] = useState('')
        const [archiveError, setArchiveError] = useState('')
        const [archiveProgress, setArchiveProgress] = useState(null)
        const [archivePlan, setArchivePlan] = useState(null)
        const [archiveResults, setArchiveResults] = useState([])
        const [archiveAnnouncement, setArchiveAnnouncement] = useState('')
        const archiveFocus = useRef(null)
        useEffect(() => {
          const pending = archiveFocus.current
          if (pending === null || archiveAnnouncement === '' || typeof document === 'undefined') return
          archiveFocus.current = null
          const active = document.activeElement
          if (active && active !== document.body && active !== pending.trigger) return
          const buttons = pending.row?.querySelectorAll?.('button') || []
          // 行内动作改为图标直出后不再有「更多」按钮：归档完成回「恢复」、恢复完成回「归档」，同槽位接管焦点。
          const replacement = Array.from(buttons).find(button => {
            const testId = button.getAttribute?.('data-testid')
            return testId === 'sessions-row-unarchive-' + pending.id
              || testId === 'sessions-row-archive-' + pending.id
              || testId === 'sessions-row-delete-' + pending.id
          })
          const next = replacement || buttons[0]
          next?.focus?.()
        }, [archiveAnnouncement])
        const archiveBusy = useRef(false)
        const archiveGeneration = useRef(0)
        const archiveProgressClosers = useRef(new Set())
        // 搜索代际：慢的旧查询返回时不得覆盖新查询的结果或收起「搜索中」。
        const searchGeneration = useRef(0)
        const archiveDialog = useRef(null)
        useEffect(() => () => {
          archiveGeneration.current += 1
          for (const close of archiveProgressClosers.current) close()
          archiveProgressClosers.current.clear()
        }, [])
        const beginSessionProgressPolling = ({ closers, generationRef, generation, endpoint, query, stage, total, setProgress, immediate = false }) => {
          const state = { closed: false, cancel: null }
          const close = () => {
            if (state.closed) return
            state.closed = true
            closers.current.delete(close)
            const cancel = state.cancel
            state.cancel = null
            if (typeof cancel === 'function') cancel()
          }
          const poll = () => {
            if (state.closed || generation !== generationRef.current) return
            state.cancel = null
            void (async () => {
              try {
                const res = await rpcCall(endpoint, query)
                if (state.closed || generation !== generationRef.current) return
                if (res?.ok && res.value && Number.isSafeInteger(res.value.done) && Number.isSafeInteger(res.value.total)) {
                  setProgress(stage === undefined ? { done: res.value.done, total: res.value.total } : { stage, done: res.value.done, total: res.value.total })
                }
              } catch (_) {}
              if (state.closed || generation !== generationRef.current) return
              state.cancel = serviceTimer.timeout(poll, 800)
            })()
          }
          closers.current.add(close)
          setProgress(stage === undefined ? { done: 0, total } : { stage, done: 0, total })
          if (immediate) poll()
          else state.cancel = serviceTimer.timeout(poll, 800)
          return close
        }
        useEffect(() => {
          if (archivePlan === null || typeof document === 'undefined') return
          const previous = document.activeElement
          const buttons = () => Array.from(archiveDialog.current?.querySelectorAll?.('button:not(:disabled)') || [])
          buttons()[0]?.focus?.()
          const keydown = event => {
            if (event.key === 'Escape' && !archiveBusy.current) { event.preventDefault(); archiveGeneration.current += 1; setArchivePlan(null) }
            if (event.key === 'Tab') {
              const items = buttons()
              if (!items.length) { event.preventDefault(); return }
              const index = items.indexOf(document.activeElement)
              if (event.shiftKey && index <= 0) { event.preventDefault(); items[items.length - 1].focus() }
              else if (!event.shiftKey && (index < 0 || index === items.length - 1)) { event.preventDefault(); items[0].focus() }
            }
          }
          document.addEventListener?.('keydown', keydown)
          return () => { document.removeEventListener?.('keydown', keydown); if (previous?.isConnected !== false) previous?.focus?.() }
        }, [archivePlan])

        const hint = { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px', lineHeight: 1.5 }
        const sectionTitle = { fontSize: '16px', fontWeight: 600, margin: '0 0 12px', color: 'var(--dsw-alias-label-primary)' }
        const chipButton = svcRowActionStyle()
        const inputStyle = { fontSize: '12px', padding: '6px 10px', borderRadius: '7px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', width: '100%', boxSizing: 'border-box' }
        const selectStyle = { fontSize: '12px', padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', maxWidth: '100%' }

        // 当前筛选对应的宿主 scope：archived/deleted 只在宿主侧拉对应子集，
        // 避免每次打开/切换都全量拉取全部会话。
        const scopeForFilter = (key) => key === 'archived' ? 'archived' : key === 'deleted' ? 'deleted' : 'all'
        // v0.36 用户选定「秒显 + 后台静默刷新」：打开面板先渲染缓存，再无感 re-fetch 一次。
        // filterRef 每次渲染同步当前筛选——loadList 响应回来时若视图已切走，不应用 setList（防竞态覆盖）。
        const filterRef = useRef(filter)
        filterRef.current = filter
        const loadList = async (scope, options = {}) => {
          const target = scope !== undefined ? scope : scopeForFilter(filter)
          const cached = sessionPanelListCache[target]
          const reuse = !options.force && cached !== undefined
          const keepVisible = options.force === true
            && list !== null && Array.isArray(list.items) && list.items.length > 0
            && scopeForFilter(filterRef.current) === target
          if (reuse) {
            setList(cached)
            setListUpdatedAt(sessionPanelListUpdatedAt[target] ?? null)
            setError('')
            setRefreshError('')
            setLoading(false)
            // 打开面板（组件重挂载）走 silent：秒显缓存后再后台静默刷新一次——
            // 不置 loading、失败保留缓存视图；普通缓存命中（切换筛选）零 RPC 直接返回。
            if (options.silent !== true) return
          } else {
            if (options.silent !== true) setRefreshError('')
            // 有数据时刷新不清空；只有首载或切换范围时才占位。
            if (!keepVisible) setLoading(true)
          }
          try {
            const res = await rpcCall('sessions-list', { scope: target })
            if (res.ok) {
              sessionPanelListCache[target] = res.value
              // 竞态防护：静默/普通刷新响应回来时用户可能已切到别的 scope——缓存照写、
              // 视图只在仍处于该 scope 时原地更新（filterRef 是发起后最新值）。
              if (scopeForFilter(filterRef.current) === target) {
                setList(res.value)
                const loadedAt = Date.now()
                sessionPanelListUpdatedAt[target] = loadedAt
                setListUpdatedAt(loadedAt)
                setError('')
                setRefreshError('')
              }
            } else if (!(reuse && options.silent)) {
              const message = mapSessionError(translate, res.error || 'unknown')
              if (keepVisible) setRefreshError(message)
              else setError(message)
            }
          } catch (_) {
            if (!(reuse && options.silent)) {
              const message = translate('sessions.error.network')
              if (keepVisible) setRefreshError(message)
              else setError(message)
            }
          } finally {
            if (!(reuse && options.silent)) setLoading(false)
          }
        }
        // 「刷新」在途态：按钮旋转 + aria-busy；ref 守卫防止连点重入（闭包里的 state 可能还是旧值）。
        const [refreshing, setRefreshing] = useState(false)
        const refreshingRef = useRef(false)
        const refreshList = async () => {
          if (refreshingRef.current) return
          refreshingRef.current = true
          setRefreshing(true)
          try {
            await loadList(undefined, { force: true })
          } finally {
            refreshingRef.current = false
            setRefreshing(false)
          }
        }
        const changeFilter = (key) => {
          if (key === filter) return
          archiveGeneration.current += 1
          setArchivePlan(null)
          setFilter(key)
          setBatchMode(false)
          setSelectedIds([])
          setBatchResult('')
          setBatchError('')
          if (!deleting) deleteGeneration.current += 1
          setDeleteProgress(null)
          setDeleteResults([])
          invalidateSearch()
          setSearch('')
          clearOverviewFilters()
          setDetail(null)
          setClearPlan(null)
          setClearError('')
          void loadList(key)
        }
        useEffect(() => { void loadList('archived', { silent: true }) }, [])

        // v0.36：体积懒加载——列表落地后只对缺体积的行发起一次 sessions-bytes 批量请求
        // （分片防超宿主上限）；请求失败留在缺失集，下次列表变更自动重试；筛选切换时
        // bytesById 已在组件状态里，同一面板内不重复请求。
        useEffect(() => {
          if (list === null) return
          const items = Array.isArray(list.items) ? list.items : []
          const missing = []
          for (const item of items) {
            const id = item.id
            if (bytesById[id] !== undefined || bytesInFlight.current.has(id)) continue
            bytesInFlight.current.add(id)
            missing.push(id)
          }
          if (missing.length === 0) return
          let cancelled = false
          const MAX_PER_REQUEST = 100
          const fetchSlice = async (sliceIds) => {
            try {
              const res = await rpcCall('sessions-bytes', { ids: sliceIds })
              if (cancelled) return
              const map = res && res.ok && res.value && typeof res.value.bytes === 'object' ? res.value.bytes : {}
              if (Object.keys(map).length > 0) {
                for (const id of sliceIds) {
                  if (map[id] !== undefined) sessionPanelBytesCache.set(id, map[id])
                }
                setBytesById((current) => {
                  const next = { ...current }
                  for (const id of sliceIds) {
                    if (map[id] !== undefined) next[id] = map[id]
                  }
                  return next
                })
              }
            } catch (_) {
              // 网络失败：保持缺失，下次列表变更重试
            } finally {
              if (!cancelled) {
                for (const id of sliceIds) bytesInFlight.current.delete(id)
              }
            }
          }
          for (let index = 0; index < missing.length; index += MAX_PER_REQUEST) {
            void fetchSlice(missing.slice(index, index + MAX_PER_REQUEST))
          }
          return () => {
            cancelled = true
            for (const id of missing) bytesInFlight.current.delete(id)
          }
        }, [list])

        // 同步作废当前查询代际并清掉旧 hits：输入/清空/scope/过滤一变就先失效，
        // 不依赖旧请求完成来收尾（否则慢响应会继续显示上一查询的结果、或把「搜索中」提前收起）。
        const invalidateSearch = (nextRunning = false) => {
          searchGeneration.current += 1
          setSearchResult(null)
          // 换查询时立即给出「搜索中」反馈；清空/切筛选时才落回非忙碌态。
          setSearchRunning(nextRunning)
        }
        const runSearch = async (query, generation, archivedOnly) => {
          // 定时器排队期间输入/scope 可能又变了：代际已前进就直接放弃，不再白打一次请求。
          if (searchGeneration.current !== generation) return
          try {
            const res = await rpcCall('sessions-search', {
              query: query.trim(),
              scope: archivedOnly ? 'archived' : 'all',
            })
            if (searchGeneration.current !== generation) return
            if (res.ok) setSearchResult(res.value)
            else setSearchResult({ available: true, query, scope: archivedOnly ? 'archived' : 'all', hits: [], error: res.error })
          } catch (_) {
            if (searchGeneration.current !== generation) return
            setSearchResult({ available: true, query, scope: archivedOnly ? 'archived' : 'all', hits: [], error: 'network' })
          } finally {
            if (searchGeneration.current === generation) setSearchRunning(false)
          }
        }
        // 防抖 300ms。每次输入/scope/过滤变更（含卸载）先把旧代作废：旧响应落地时
        // generation 已前进，既不回填 hits 也不改「搜索中」。
        useEffect(() => {
          const generation = (searchGeneration.current += 1)
          setSearchResult(null)
          if (filter === 'deleted' || search.trim() === '') {
            setSearchRunning(false)
            return () => { searchGeneration.current += 1 }
          }
          setSearchRunning(true)
          const dispose = serviceTimer.timeout(() => { void runSearch(search, generation, searchScopeArchived) }, 300)
          return () => {
            searchGeneration.current += 1
            if (typeof dispose === 'function') dispose()
          }
        }, [search, searchScopeArchived, filter])

        const openDetail = (sessionId, view, hitItems, event, targetSeq) => {
          archiveGeneration.current += 1
          setArchivePlan(null)
          setBatchMode(false)
          setSelectedIds([])
          setBatchResult('')
          setBatchError('')
          if (!deleting) deleteGeneration.current += 1
          setDeleteProgress(null)
          setDeleteResults([])
          setClearPlan(null)
          setClearError('')
          // v0.37：进详情前沿点击行的 DOM 祖先链找官方面板内容滚动容器（.VOzbGW_options），
          // 记下列表位置；找不到容器（宽度撑不满/异常布局/无点击事件）→ 不保存，返回时保持现状。
          const scrollContainer = findSessionScrollContainer(event)
          if (scrollContainer !== null) {
            savedListScroll.current = { key: listScrollKey(), container: scrollContainer, scrollTop: scrollContainer.scrollTop }
          }
          setEventBlockOpen({})
          setDetail({ sessionId, view: view || 'events', cursor: undefined, items: [], total: 0, hitItems: hitItems || null, loadedTitle: '', centerSeq: undefined })
          setDetailError('')
          setDetailLoading(false)
          if ((view || 'events') === 'search' && Array.isArray(hitItems) && hitItems.length > 0) {
            // v0.37 搜索命中不再从头分页（旧实现浪费一次拉取且看不到上下文）：
            // 直接进命中窗口视图，围绕首个命中（或点击的 seq 芯片）拉上下文窗口。
            const seq = Number.isSafeInteger(targetSeq) ? Number(targetSeq) : Number(hitItems[0].seq)
            void loadJumpWindow(sessionId, Number.isSafeInteger(seq) ? seq : 0)
          } else {
            void loadDetailPage(sessionId, undefined, view || 'events')
          }
        }
        const loadDetailPage = async (sessionId, cursor, view) => {
          setDetailLoading(true)
          try {
            const res = await rpcCall('sessions-view', { id: sessionId, cursor })
            if (res.ok) {
              setDetail((current) => {
                const merged = current === null ? {} : current
                const appended = cursor === undefined ? (res.value.items || []) : [...(merged.items || []), ...(res.value.items || [])]
                return {
                  ...merged,
                  sessionId,
                  view: view || merged.view || 'events',
                  cursor: res.value.nextCursor,
                  items: appended,
                  total: res.value.total,
                  loadedTitle: merged.loadedTitle || (res.value.session && res.value.session.id !== undefined ? '' : ''),
                }
              })
              setDetailError('')
            } else {
              setDetailError(mapSessionError(translate, res.error || 'unknown'))
            }
          } catch (_) {
            setDetailError(translate('sessions.error.network'))
          } finally {
            setDetailLoading(false)
          }
        }
        // v0.37 命中窗口视图：围绕命中 seq 拉上下文窗口（宿主端快照缓存切片，无额外读取）。
        const loadJumpWindow = async (sessionId, seq) => {
          setDetailLoading(true)
          setDetailError('')
          try {
            const res = await rpcCall('sessions-view', { id: sessionId, center: seq })
            if (res.ok) {
              setDetail((current) => {
                const merged = current === null ? {} : current
                return {
                  ...merged,
                  sessionId,
                  view: 'search',
                  cursor: res.value.nextCursor,
                  items: res.value.items || [],
                  total: res.value.total,
                  // 命中行不一定是窗口几何中心（窗口两端被行首/行尾裁剪），以宿主回传为准。
                  centerSeq: Number.isSafeInteger(res.value.centerSeq) ? res.value.centerSeq : seq,
                  loadedTitle: merged.loadedTitle || '',
                }
              })
              setDetailError('')
            } else {
              setDetailError(mapSessionError(translate, res.error || 'unknown'))
            }
          } catch (_) {
            setDetailError(translate('sessions.error.network'))
          } finally {
            setDetailLoading(false)
          }
        }

        const downloadSessionExport = async (sessionId) => {
          try {
            const res = await rpcCall('sessions-export', { id: sessionId })
            if (!res.ok) return { ok: false, error: mapSessionError(translate, res.error || 'unknown') }
            // 复用官方 ZIP 下载：HEAD 探测 → 触发浏览器下载（同源 loopback）。
            const url = res.value.url
            const head = await fetch(url, { method: 'HEAD' })
            if (!head.ok) return { ok: false, error: translate('sessions.error.export-failed', { error: 'HTTP ' + head.status }) }
            const anchor = document.createElement('a')
            anchor.href = url
            anchor.download = 'dsh-session-' + sessionId.replace(/[^A-Za-z0-9_-]/g, '_') + '.zip'
            anchor.click()
            return { ok: true }
          } catch (_) {
            return { ok: false, error: translate('sessions.error.network') }
          }
        }
        const doExport = async (sessionId) => {
          setExportingId(sessionId)
          setExportError('')
          const result = await downloadSessionExport(sessionId)
          if (!result.ok) setExportError(result.error)
          setExportingId('')
          return result
        }

        const applyArchivedSession = (sessionId) => {
          // 本地同步模块级缓存（不重拉）：all/archived 缓存里该行标 archived，
          // archived 缓存缺此行则补入（切「仅归档」/重开面板直接命中新行）。
          const currentAll = sessionPanelListCache.all
          if (currentAll !== undefined && Array.isArray(currentAll.items)) {
            sessionPanelListCache.all = { ...currentAll, items: currentAll.items.map((item) => item.id === sessionId ? { ...item, archived: true } : item) }
          }
          const archived = sessionPanelListCache.archived
          if (archived !== undefined && Array.isArray(archived.items)) {
            const exists = archived.items.some((item) => item.id === sessionId)
            const sourceRow = currentAll?.items?.find((item) => item.id === sessionId)
            sessionPanelListCache.archived = exists
              ? { ...archived, items: archived.items.map((item) => item.id === sessionId ? { ...item, archived: true } : item) }
              : sourceRow !== undefined
                ? { ...archived, items: [{ ...sourceRow, archived: true }, ...archived.items] }
                : archived
          }
          setList((current) => {
            if (current === null || !Array.isArray(current.items)) return current
            return { ...current, items: current.items.map((item) => item.id === sessionId ? { ...item, archived: true } : item) }
          })
        }
        // 归档结果只保留「是否归档 + 失败原因/下一步」；不再展示工作树清理状态，也不
        // 提供状态刷新入口。旧宿主返回的 cleanup 字段兼容保留但一律忽略。
        const archiveKnownErrorKey = (code) => SESSION_ARCHIVE_ERROR_KEYS.get(code) ?? ''
        const archivePlanError = (code) => {
          const key = archiveKnownErrorKey(code)
          return key !== '' ? translate(key) : translate('sessions.archive.unavailable')
        }
        const archiveItemError = (code) => {
          const key = SESSION_ARCHIVE_ITEM_ERROR_KEYS.get(code)
          if (key !== undefined) return translate(key)
          return mapSessionError(translate, typeof code === 'string' && code !== '' ? code : 'archive-result-unknown')
        }
        const settleArchiveResults = (plan, results) => {
          const byId = new Map(results.map(item => [item?.id, item]))
          const normalized = plan.sessions.map((item) => {
            const result = byId.get(item.id) || {}
            const archived = result.archived === true
            return {
              id: item.id,
              title: item.title || item.id,
              archived,
              error: archived ? '' : (typeof result.error === 'string' && result.error !== '' ? result.error : 'archive-result-unknown'),
            }
          })
          const completed = normalized.filter(item => item.archived).map(item => item.id)
          for (const id of completed) applyArchivedSession(id)
          if (completed.length > 0) setSelectedIds(current => current.filter(id => !completed.includes(id)))
          // 全部成功只更新列表，不再占用一行动作结果；只有混合/失败才展示摘要与
          // 逐项原因（失败项保留标题，便于定位后重试）。
          const hasFailures = normalized.some(item => !item.archived)
          setArchiveResults(hasFailures ? normalized : [])
          if (!hasFailures) setArchiveAnnouncement(translate('sessions.archive.results.summary', { done: completed.length, total: normalized.length }))
        }
        // 只有宿主明确拒绝/计划失效这类“确定未执行”的错误才直接提示；其余（连接异常、
        // 畸形回执、无错误码）都按结果未知处理，用只读 status 回读核实一次，绝不重试写。
        const archiveSubmitError = (code) => {
          const key = archiveKnownErrorKey(code)
          return key !== '' ? translate(key) : ''
        }
        const reconcileArchiveOutcome = async (plan) => {
          let items = null
          try {
            const status = await rpcCall('sessions-archive-status', { ids: plan.sessions.map(item => item.id) })
            if (status.ok && Array.isArray(status.value?.items)) items = status.value.items
          } catch (_) {}
          // 连只读回读都失败：整体结果未知，只给一条「下一步」提示，不编造逐项状态。
          if (items === null) { setArchiveError(translate('sessions.archive.uncertain')); return }
          const archived = new Set(items.filter(item => item?.archived === true).map(item => item?.id))
          const results = plan.sessions.map(item => ({
            id: item.id,
            archived: archived.has(item.id),
            error: archived.has(item.id) ? '' : 'archive-result-unknown',
          }))
          settleArchiveResults(plan, results)
        }
        const executeArchive = async (plan, withoutConfirmation) => {
          setArchiveError('')
          setArchiveResults([])
          // 批量执行期间轮询宿主进度（单件归档很快，不轮询）；落定即停并清空展示。
          const generationAtStart = archiveGeneration.current
          const closeProgress = Array.isArray(plan.sessions) && plan.sessions.length > 1
            ? beginSessionProgressPolling({
                closers: archiveProgressClosers,
                generationRef: archiveGeneration,
                generation: generationAtStart,
                endpoint: 'sessions-archive-progress',
                query: { planId: plan.planId },
                total: plan.sessions.length,
                setProgress: setArchiveProgress,
                immediate: true,
              })
            : () => {}
          let results = null
          try {
            const res = await rpcCall('sessions-archive', withoutConfirmation
              ? { planId: plan.planId, withoutConfirmation: true }
              : { planId: plan.planId })
            if (!res?.ok) {
              const message = archiveSubmitError(typeof res?.error === 'string' ? res.error : '')
              if (message !== '') setArchiveError(message)
              else await reconcileArchiveOutcome(plan)
              return
            }
            if (!Array.isArray(res.value?.results)) { await reconcileArchiveOutcome(plan); return }
            results = res.value.results
          } catch (_) {
            await reconcileArchiveOutcome(plan)
            return
          } finally {
            closeProgress()
            setArchiveProgress(null)
          }
          if (results !== null) settleArchiveResults(plan, results)
        }
        const requestArchive = async (ids, options = {}) => {
          if (ids.length > 500) { setArchiveError(translate('sessions.archive.limit')); return }
          if (archiveBusy.current || archivePlan !== null) return
          const batch = options.batch === true
          const trigger = options.trigger
          const focusRow = trigger && typeof trigger.closest === 'function'
            ? trigger.closest('[data-dshsvc-session-actions]')
            : null
          const focusTarget = !batch && trigger && typeof document !== 'undefined' && document.activeElement === trigger
            ? { trigger, id: ids[0], row: focusRow || trigger.parentElement }
            : null
          archiveFocus.current = null
          setArchiveAnnouncement('')
          archiveBusy.current = true
          const generation = ++archiveGeneration.current
          setArchiveError('')
          setArchiveResults([])
          if (batch) setBatchWorking('archive')
          else setArchivingId(ids[0] || '')
          try {
            const res = await rpcCall('sessions-archive-plan', { ids })
            if (generation !== archiveGeneration.current) return
            const plan = res?.ok ? res.value : null
            if (!plan || typeof plan.planId !== 'string' || !Number.isFinite(plan.expiresAt) || !Array.isArray(plan.sessions) || plan.sessions.length === 0) {
              setArchiveError(archivePlanError(typeof res?.error === 'string' ? res.error : ''))
              return
            }
            // 只有宿主字面声明 false（已核实仅隐藏会话）才一键执行；true、缺失
            // （旧宿主）或任何其它值都回到既有确认模态，不在客户端推断风险。
            if (plan.requiresConfirmation === false) {
              if (Date.now() >= plan.expiresAt) { setArchiveError(translate('sessions.archive.stale')); return }
              archiveFocus.current = focusTarget
              await executeArchive(plan, true)
              return
            }
            setArchivePlan(plan)
          } catch (_) {
            if (generation === archiveGeneration.current) setArchiveError(translate('sessions.error.network'))
          } finally {
            archiveBusy.current = false
            if (batch) setBatchWorking('')
            else setArchivingId('')
          }
        }
        const doArchive = (id, event) => requestArchive([id], { trigger: event?.currentTarget })
        const confirmArchive = async () => {
          if (archiveBusy.current || archivePlan === null) return
          const plan = archivePlan
          if (Date.now() >= plan.expiresAt) { setArchivePlan(null); setArchiveError(translate('sessions.archive.stale')); return }
          archiveBusy.current = true
          setBatchWorking('archive')
          try {
            await executeArchive(plan, false)
          } finally {
            archiveBusy.current = false
            setBatchWorking('')
            setArchivePlan(null)
          }
        }

        const applyUnarchivedSession = (sessionId) => {
          // 本地同步模块级缓存（不重拉）：all 缓存里该行改标 archived: false，
          // archived 缓存移除该行（切「仅归档」不再显示）。
          const currentAll = sessionPanelListCache.all
          if (currentAll !== undefined && Array.isArray(currentAll.items)) {
            sessionPanelListCache.all = { ...currentAll, items: currentAll.items.map((item) => item.id === sessionId ? { ...item, archived: false } : item) }
          }
          const archived = sessionPanelListCache.archived
          if (archived !== undefined && Array.isArray(archived.items)) {
            sessionPanelListCache.archived = { ...archived, items: archived.items.filter((item) => item.id !== sessionId) }
          }
          setList((current) => {
            if (current === null || !Array.isArray(current.items)) return current
            // RPC 在途时可能切换筛选，按响应完成时的当前视图更新。
            if (filterRef.current === 'archived') {
              return { ...current, items: current.items.filter((item) => item.id !== sessionId) }
            }
            return { ...current, items: current.items.map((item) => item.id === sessionId ? { ...item, archived: false } : item) }
          })
        }
        const unarchiveSession = async (sessionId) => {
          try {
            const res = await rpcCall('sessions-unarchive', { id: sessionId })
            if (!res.ok) return { ok: false, error: mapSessionError(translate, res.error || 'unknown') }
            applyUnarchivedSession(sessionId)
            return { ok: true }
          } catch (_) {
            return { ok: false, error: translate('sessions.error.network') }
          }
        }
        const doUnarchive = async (sessionId) => {
          setUnarchivingId(sessionId)
          setArchiveError('')
          const result = await unarchiveSession(sessionId)
          if (!result.ok) setArchiveError(result.error)
          setUnarchivingId('')
          return result
        }

        const requestDelete = async (sessionId) => {
          // 在途防重：确认模态已开时不重复发起 plan。
          if (deletePlan !== null || deleting) return
          setDeleteError('')
          try {
            const res = await rpcCall('sessions-delete-plan', { id: sessionId })
            if (res.ok) {
              setDeletePlan(res.value)
            } else {
              setDeleteError(mapSessionError(translate, res.error || 'unknown'))
            }
          } catch (_) {
            setDeleteError(translate('sessions.error.network'))
          }
        }
        const applyDeletedSessions = (sessions) => {
          const deletedIds = new Set()
          const records = []
          const deletedAt = Date.now()
          const rowsById = new Map(Array.isArray(list?.items) ? list.items.map((item) => [item.id, item]) : [])
          for (const session of sessions) {
            const removedId = session?.id ?? ''
            if (removedId === '' || deletedIds.has(removedId)) continue
            deletedIds.add(removedId)
            const removedRow = rowsById.get(removedId)
            records.push({
              id: removedId,
              title: typeof session?.title === 'string' ? session.title : (removedRow?.title ?? ''),
              cwd: session?.cwd ?? removedRow?.cwd ?? null,
              deletedAt,
            })
          }
          if (deletedIds.size === 0) return
          // v0.36：删除同步模块级缓存（all/archived 移除行、deleted 缓存补记录）——
          // 切回已加载过的视图/关掉面板再打开都不再重拉；deleted 缓存从未加载时首次切换仍按 scope 拉一次。
          for (const scope of ['all', 'archived']) {
            const value = sessionPanelListCache[scope]
            if (value !== undefined && Array.isArray(value.items)) {
              sessionPanelListCache[scope] = { ...value, items: value.items.filter((item) => !deletedIds.has(item.id)) }
            }
          }
          const deletedValue = sessionPanelListCache.deleted
          if (deletedValue !== undefined) {
            sessionPanelListCache.deleted = {
              ...deletedValue,
              deleted: [
                ...records,
                ...(Array.isArray(deletedValue.deleted) ? deletedValue.deleted : []).filter((item) => !deletedIds.has(item.id)),
              ],
            }
          }
          for (const id of deletedIds) sessionPanelBytesCache.delete(id)
          setList((current) => {
            if (current === null) return current
            const items = Array.isArray(current.items) ? current.items : []
            return {
              ...current,
              items: items.filter((item) => !deletedIds.has(item.id)),
              deleted: [
                ...records,
                ...(Array.isArray(current.deleted) ? current.deleted : []).filter((item) => !deletedIds.has(item.id)),
              ],
            }
          })
          setBytesById((current) => {
            const next = { ...current }
            for (const id of deletedIds) delete next[id]
            return next
          })
          for (const id of deletedIds) bytesInFlight.current.delete(id)
        }
        const applyDeletedSession = (session) => applyDeletedSessions([session])
        const createDeleteRequestId = () => {
          const cryptoApi = typeof window !== 'undefined' ? window.crypto : undefined
          if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
            const uuid = cryptoApi.randomUUID()
            if (typeof uuid === 'string' && /^[A-Za-z0-9-]{8,100}$/.test(uuid)) return uuid
          }
          const randomPart = () => Math.random().toString(36).slice(2, 10)
          return `delete-${Date.now().toString(36)}-${randomPart()}-${randomPart()}`
        }
        const deleteErrorFromCode = (code, fallbackKey) => {
          const key = SESSION_DELETE_ERROR_KEYS.get(code)
          if (key !== undefined) return translate(key)
          return fallbackKey === '' ? '' : translate(fallbackKey)
        }
        const deletePlanError = (code) => deleteErrorFromCode(code, 'sessions.delete.error.plan')
        const deleteItemError = (code) => deleteErrorFromCode(code, 'sessions.delete.error.unknown')
        const deletePlanRejected = (code) => SESSION_DELETE_PLAN_REJECTED_CODES.has(code)
        const beginDeleteProgressPolling = (generation, query, stage, total) =>
          beginSessionProgressPolling({
            closers: deleteProgressClosers,
            generationRef: deleteGeneration,
            generation,
            endpoint: 'sessions-delete-progress',
            query,
            stage,
            total,
            setProgress: setDeleteProgress,
          })
        const settleDeleteResults = (plan, results) => {
          const byId = new Map()
          for (const item of results) {
            if (item && typeof item.id === 'string' && !byId.has(item.id)) byId.set(item.id, item)
          }
          const normalized = plan.sessions.map((session) => {
            const result = byId.get(session.id)
            const ok = result?.ok === true
            const error = ok ? '' : (typeof result?.error === 'string' && result.error !== '' ? result.error : 'delete-result-unknown')
            return { id: session.id, title: session.title || session.id, ok, error }
          })
          const completed = normalized.filter((item) => item.ok)
          const completedIds = new Set(completed.map((item) => item.id))
          applyDeletedSessions(plan.sessions.filter((session) => completedIds.has(session.id)))
          if (completed.length > 0) setSelectedIds((current) => current.filter((id) => !completedIds.has(id)))
          const hasFailures = normalized.some((item) => !item.ok)
          setDeleteResults(hasFailures ? normalized : [])
          if (hasFailures) {
            setBatchResult('')
            setBatchError('')
            if (normalized.some((item) => !item.ok && (item.error === 'delete-failed' || item.error === 'delete-result-unknown'))) {
              void loadList(undefined, { force: true })
            }
          } else {
            setBatchError('')
            setBatchResult(translate('sessions.batch.completed', { action: translate('sessions.action.delete'), count: completed.length }))
            setDoneTick((tick) => tick + 1)
          }
        }
        const reconcileUnknownDeleteOutcome = (messageKey) => {
          setBatchResult('')
          setDeleteResults([])
          setBatchError(translate(messageKey))
          void loadList(undefined, { force: true })
        }
        const executeBatchDelete = async (plan) => {
          const generation = deleteGeneration.current
          setDeleting(true)
          setDeleteError('')
          setDeleteResults([])
          setBatchResult('')
          setBatchError('')
          const closeProgress = beginDeleteProgressPolling(generation, { planId: plan.planId }, 'execute', plan.sessions.length)
          try {
            let res
            try {
              res = await rpcCall('sessions-delete', { planId: plan.planId })
            } catch (_) {
              if (generation === deleteGeneration.current) reconcileUnknownDeleteOutcome('sessions.delete.uncertain')
              return
            }
            if (generation !== deleteGeneration.current) return
            if (res?.ok === true && Array.isArray(res.value?.results)) {
              settleDeleteResults(plan, res.value.results)
              return
            }
            if (res?.ok === false) {
              const code = typeof res.error === 'string' ? res.error : ''
              if (deletePlanRejected(code)) {
                setBatchError(deletePlanError(code))
                return
              }
              if (code === 'delete-failed') {
                reconcileUnknownDeleteOutcome('sessions.delete.error.failed')
                return
              }
            }
            reconcileUnknownDeleteOutcome('sessions.delete.uncertain')
          } finally {
            closeProgress()
            setDeleteProgress(null)
            setDeleting(false)
            setDeletePlan(null)
            deleteBusy.current = false
          }
        }
        const confirmDelete = async () => {
          if (deletePlan === null || deleting || deleteBusy.current) return
          if (deletePlan.batch === true) {
            deleteBusy.current = true
            await executeBatchDelete(deletePlan)
            return
          }
          setDeleting(true)
          setDeleteError('')
          let failure = ''
          try {
            const res = await rpcCall('sessions-delete', { planId: deletePlan.planId })
            if (res.ok) {
              applyDeletedSession(deletePlan.session)
              setDeletePlan(null)
              setDoneTick((tick) => tick + 1)
            } else {
              failure = mapSessionError(translate, res.error || 'unknown')
            }
          } catch (_) {
            failure = translate('sessions.error.network')
          }
          if (failure !== '') {
            // 保持单项确认框与旧行为一致：失败原因仍在模态内可见，用户可取消后重新发起计划。
            setDeleteError(failure)
          }
          setDeleting(false)
        }
        // 删除完成自动刷新一次列表（loadList 已做，doneTick 仅用于复位列表外的状态）
        useEffect(() => { if (doneTick > 0) setDetail(null) }, [doneTick])
        // v0.37：离开详情回到列表时恢复原滚动位置。
        // effect 在列表重新渲染进 DOM 后运行——此时回写 scrollTop 才不会被详情内容的高度
        // 把值裁掉（连详情内滚到深处的场景也一并纠正）。保存的上下文与当前不一致则放弃。
        useEffect(() => {
          if (detail !== null) return
          const saved = savedListScroll.current
          savedListScroll.current = null
          if (saved === null) return
          if (saved.key !== listScrollKey()) return
          if (saved.container === null || saved.container === undefined) return
          const top = typeof saved.scrollTop === 'number' ? saved.scrollTop : 0
          try {
            if (typeof saved.container.scrollTop === 'number') saved.container.scrollTop = top
          } catch (_) {
            // 容器已脱离文档（面板被关）：忽略——下次打开自然从顶部开始
          }
        }, [detail])

        // v0.37 命中窗口自动定位：窗口落地（centerSeq 或 items.length 变化）后滚动到目标命中
        // 行并闪烁高亮——第一次打开与「上一个/下一个命中」翻跳共用，滚动为 best-effort。
        const jumpCenterSeq = detail !== null && detail.view === 'search' ? detail.centerSeq : null
        const jumpItemsLen = detail !== null && detail.view === 'search' && Array.isArray(detail.items) ? detail.items.length : 0
        useEffect(() => {
          if (jumpCenterSeq === null || typeof jumpCenterSeq !== 'number') return
          return jumpScrollToHit(jumpCenterSeq)
        }, [jumpCenterSeq, jumpItemsLen])

        const computeVisibleItems = () => {
          if (list === null) return []
          if (filter === 'deleted') {
            const items = Array.isArray(list.deleted) ? list.deleted : []
            return items.slice().sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0)).map((item) => ({ ...item, _deleted: true, archived: true }))
          }
          // 宿主按 scope 已过滤（archived 只回归档条目、all 全量）；本地只要排序。
          let items = (Array.isArray(list.items) ? list.items : []).slice()
          // 仅子代理：客户端本地过滤（老宿主无 subagent 字段时无行可命中，视图为空不报错）。
          if (subagentOnly) items = items.filter((item) => item.subagent === true)
          // 总览图表筛选：项目 = 会话 cwd 精确匹配；月份 = 本地时区创建月。正交叠加，
          // 空字符串 = 未激活（不进入过滤，避免对未激活态做无谓遍历）。
          if (projectFilter !== '') items = items.filter((item) => (projectFilter === SESSIONS_NO_CWD_FILTER ? String(item.cwd || '') === '' : String(item.cwd || '') === projectFilter))
          if (monthFilter !== '') items = items.filter((item) => sessionMonthKey(item.createdAt) === monthFilter)
          if (sort === 'createdAsc') items.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
          else if (sort === 'title') items.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')))
          // v1.4.x：按项目排序——项目即会话 cwd（行内展示的工作区路径）；同项目内保持默认
          // 的创建时间倒序（最新在前），跨项目按路径字母序。
          else if (sort === 'project') items.sort((a, b) => String(a.cwd || '').localeCompare(String(b.cwd || '')) || (b.createdAt || 0) - (a.createdAt || 0))
          else items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
          return items
        }
        // 体积补查、选择和详情交互不改变列表顺序，仅缓存最近一次筛选结果。
        const listViewRef = useRef(null)
        const lastView = listViewRef.current
        if (!lastView || lastView.list !== list || lastView.filter !== filter || lastView.sort !== sort || lastView.subagentOnly !== subagentOnly || lastView.projectFilter !== projectFilter || lastView.monthFilter !== monthFilter) {
          listViewRef.current = { list, filter, sort, subagentOnly, projectFilter, monthFilter, items: computeVisibleItems() }
        }
        const view = listViewRef.current
        const visibleItems = view.items
        const groupItemsByProject = (items) => {
          const groups = []
          for (const item of items) {
            const project = String(item.cwd || '')
            const group = groups.length > 0 && groups[groups.length - 1].project === project ? groups[groups.length - 1] : null
            if (group === null) groups.push({ project, items: [item] })
            else group.items.push(item)
          }
          return groups
        }
        // 展开分组共享渲染预算，但为每个展开组保留至少一行，避免前面大组占满后留下空展开区。
        const planProjectGroups = (groups) => {
          const expandedSet = new Set(expandedProjects)
          const expanded = groups.filter((group) => expandedSet.has(group.project))
          let budget = Math.max(renderLimit, expanded.length)
          let reserve = expanded.length
          return groups.map((group) => {
            if (!expandedSet.has(group.project)) return { ...group, collapsed: true, shownItems: [] }
            reserve -= 1
            const shownItems = group.items.slice(0, Math.max(1, budget - reserve))
            budget -= shownItems.length
            return { ...group, collapsed: false, shownItems }
          })
        }
        const projectPlans = sort === 'project' && filter !== 'deleted' && search.trim() === '' && !loading && error === '' && visibleItems.length > 0
          ? planProjectGroups(view.groups ??= groupItemsByProject(visibleItems))
          : []
        const renderedDisplayedIds = (() => {
          if (!batchMode || loading || error !== '') return new Set()
          if (search.trim() !== '' && filter !== 'deleted') {
            return new Set(searchResult === null ? [] : (searchResult.hits || []).slice(0, renderLimit).map((hit) => hit.sessionId))
          }
          if (sort !== 'project' || filter === 'deleted') return new Set(visibleItems.slice(0, renderLimit).map((item) => item.id))
          return new Set(projectPlans.flatMap((plan) => plan.shownItems.map((item) => item.id)))
        })()
        const visibleSelectableIds = !batchMode || search.trim() !== ''
          ? []
          : filter === 'deleted'
            ? visibleItems.map((item) => item.id)
            : visibleItems.filter((item) => item._deleted !== true).map((item) => item.id)
        const selectedSet = new Set(selectedIds)
        const selectedItems = selectedSet.size ? visibleItems.filter((item) => selectedSet.has(item.id)) : []
        const batchExportItems = selectedItems.filter((item) => item._deleted !== true)
        const batchArchiveItems = selectedItems.filter((item) => item._deleted !== true && item.live !== true && item.archived !== true)
        const batchUnarchiveItems = selectedItems.filter((item) => item._deleted !== true && item.archived === true)
        const batchDeleteItems = selectedItems.filter((item) => item._deleted !== true && item.live !== true && item.archived === true)
        const batchClearItems = selectedItems.filter((item) => item._deleted === true)
        const allVisibleSelected = visibleSelectableIds.length > 0 && visibleSelectableIds.every((id) => selectedSet.has(id))
        const unshownSelectableCount = visibleSelectableIds.filter((id) => !renderedDisplayedIds.has(id)).length
        const selectedUnshownCount = selectedIds.filter((id) => !renderedDisplayedIds.has(id)).length
        useEffect(() => {
          if (!batchMode) return
          const allowed = new Set(visibleSelectableIds)
          setSelectedIds((current) => {
            const next = current.filter((id) => allowed.has(id))
            return next.length === current.length ? current : next
          })
        }, [list, filter, batchMode, subagentOnly, projectFilter, monthFilter])
        const enterBatchMode = () => {
          setBatchMode(true)
          setSelectedIds([])
          setBatchResult('')
          setBatchError('')
          setDeleteResults([])
        }
        const exitBatchMode = () => {
          if (!deleting) deleteGeneration.current += 1
          setBatchMode(false)
          setSelectedIds([])
          setBatchResult('')
          setBatchError('')
          setDeleteProgress(null)
          setDeleteResults([])
        }
        const toggleSelected = (id) => {
          setSelectedIds((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id])
        }
        const toggleSelectAll = () => {
          if (allVisibleSelected) {
            setSelectedIds([])
          } else {
            setSelectedIds(visibleSelectableIds.slice())
          }
        }
        // 选中子代理（批量态一键勾选）：把当前可见条目中的 subagent 行并入选择集
        // （追加语义，不清既有选择）；无可见子代理时按钮 disabled 兜底。
        const visibleSubagentIds = !batchMode || filter === 'deleted'
          ? []
          : visibleItems.filter((item) => item.subagent === true).map((item) => item.id)
        const selectSubagents = () => {
          setSelectedIds((current) => {
            const existing = new Set(current)
            const additions = visibleSubagentIds.filter((id) => !existing.has(id))
            return additions.length === 0 ? current : [...current, ...additions]
          })
        }
        const runBatchExport = async () => {
          if (batchWorking !== '' || batchExportItems.length === 0) return
          setBatchWorking('export')
          setBatchResult('')
          setBatchError('')
          let completed = 0
          let failure = ''
          for (const item of batchExportItems) {
            const result = await downloadSessionExport(item.id)
            if (result.ok) completed += 1
            else if (failure === '') failure = result.error
          }
          if (failure === '') setBatchResult(translate('sessions.batch.completed', { action: translate('sessions.action.export'), count: completed }))
          else setBatchError(translate('sessions.batch.failed', { action: translate('sessions.action.export'), done: completed, total: batchExportItems.length, error: failure }))
          setBatchWorking('')
        }
        const runBatchArchive = () => requestArchive(batchArchiveItems.map(item => item.id), { batch: true })
        const runBatchUnarchive = async () => {
          if (batchWorking !== '' || batchUnarchiveItems.length === 0) return
          setBatchWorking('unarchive')
          setBatchResult('')
          setBatchError('')
          let completed = 0
          let failure = ''
          const ids = batchUnarchiveItems.map((item) => item.id)
          const completedIds = []
          for (const id of ids) {
            const result = await unarchiveSession(id)
            if (result.ok) {
              completed += 1
              completedIds.push(id)
            } else if (failure === '') failure = result.error
          }
          if (completedIds.length > 0) setSelectedIds((current) => current.filter((id) => !completedIds.includes(id)))
          if (failure === '') setBatchResult(translate('sessions.batch.completed', { action: translate('sessions.action.unarchive'), count: completed }))
          else setBatchError(translate('sessions.batch.failed', { action: translate('sessions.action.unarchive'), done: completed, total: ids.length, error: failure }))
          setBatchWorking('')
        }
        const requestBatchDelete = async () => {
          if (batchWorking !== '' || deletePlan !== null || deleting || deleteBusy.current || batchDeleteItems.length === 0) return
          const ids = batchDeleteItems.map((item) => item.id)
          const requestId = createDeleteRequestId()
          const generation = ++deleteGeneration.current
          deleteBusy.current = true
          setBatchWorking('delete-plan')
          setBatchResult('')
          setBatchError('')
          setDeleteResults([])
          setDeleteError('')
          const closeProgress = beginDeleteProgressPolling(generation, { requestId }, 'prepare', ids.length)
          try {
            const res = await rpcCall('sessions-delete-plan', { ids, requestId })
            if (generation !== deleteGeneration.current) return
            const plan = res?.ok === true ? res.value : null
            const returnedIds = Array.isArray(plan?.sessions)
              ? plan.sessions.map((item) => item && typeof item.id === 'string' ? item.id : '')
              : []
            const expected = new Set(ids)
            const valid = plan !== null
              && typeof plan === 'object'
              && typeof plan.planId === 'string' && plan.planId !== ''
              && Number.isFinite(plan.expiresAt)
              && Array.isArray(plan.sessions)
              && returnedIds.length === ids.length
              && new Set(returnedIds).size === ids.length
              && returnedIds.every((id) => expected.has(id))
            if (!valid) {
              setBatchError(deletePlanError(res?.ok === false && typeof res.error === 'string' ? res.error : ''))
              return
            }
            if (Date.now() >= plan.expiresAt) {
              setBatchError(deletePlanError('delete-plan-expired'))
              return
            }
            setDeletePlan({
              batch: true,
              planId: plan.planId,
              requestId,
              sessions: plan.sessions,
              consequences: Array.isArray(plan.consequences) ? plan.consequences : [],
              expiresAt: plan.expiresAt,
            })
          } catch (_) {
            if (generation === deleteGeneration.current) setBatchError(translate('sessions.delete.error.plan'))
          } finally {
            closeProgress()
            setDeleteProgress(null)
            setBatchWorking('')
            deleteBusy.current = false
          }
        }
        const requestClear = (item) => {
          if (clearPlan !== null || clearing) return
          setClearError('')
          setClearPlan({
            batch: false,
            items: [{ id: item.id, title: item.title }],
          })
        }
        const requestBatchClear = () => {
          if (clearPlan !== null || clearing || batchClearItems.length === 0) return
          setClearError('')
          setClearPlan({
            batch: true,
            items: batchClearItems.map((item) => ({ id: item.id, title: item.title })),
          })
        }
        const applyClearedDeletedSessions = (ids) => {
          const idSet = new Set(ids)
          const deletedCache = sessionPanelListCache.deleted
          if (deletedCache !== undefined && Array.isArray(deletedCache.deleted)) {
            sessionPanelListCache.deleted = {
              ...deletedCache,
              deleted: deletedCache.deleted.filter((item) => !idSet.has(item.id)),
            }
          }
          setList((current) => {
            if (current === null) return current
            const currentDeleted = Array.isArray(current.deleted) ? current.deleted : []
            return {
              ...current,
              deleted: currentDeleted.filter((item) => !idSet.has(item.id)),
            }
          })
          setSelectedIds((current) => current.filter((id) => !idSet.has(id)))
        }
        const confirmClear = async () => {
          if (clearPlan === null || clearing) return
          setClearing(true)
          setClearError('')
          const items = Array.isArray(clearPlan.items) ? clearPlan.items : []
          const ids = items.map((item) => item.id)
          const isBatch = clearPlan.batch === true
          try {
            const res = await rpcCall('sessions-clear-deleted', { ids })
            if (res.ok) {
              applyClearedDeletedSessions(ids)
              setClearPlan(null)
              if (isBatch) {
                setBatchResult(translate('sessions.batch.completed', { action: translate('sessions.action.clear'), count: ids.length }))
                setBatchError('')
              }
            } else {
              const msg = mapSessionError(translate, res.error || 'unknown')
              if (isBatch) {
                setBatchError(translate('sessions.batch.failed', { action: translate('sessions.action.clear'), done: 0, total: ids.length, error: msg }))
              } else {
                setClearError(msg)
              }
            }
          } catch (_) {
            const msg = translate('sessions.error.network')
            if (isBatch) {
              setBatchError(translate('sessions.batch.failed', { action: translate('sessions.action.clear'), done: 0, total: ids.length, error: msg }))
            } else {
              setClearError(msg)
            }
          } finally {
            setClearing(false)
          }
        }

        // 目录显示名基于当前 scope 的完整列表计算，图表/搜索/文字筛选不改变同一批目录的写法。
        const cwdSource = list !== null && Array.isArray(filter === 'deleted' ? list.deleted : list.items)
          ? (filter === 'deleted' ? list.deleted : list.items)
          : []
        const cwdLabels = sessionPathLabels(cwdSource.map((entry) => entry && entry.cwd))
        const listRow = (item) => {
          const isDeleted = item._deleted === true
          const id = item.id
          const title = isDeleted ? (item.title || translate('sessions.row.noTitle')) : (item.title !== '' ? item.title : translate('sessions.row.noTitle'))
          const live = item.live === true
          const isArchived = item.archived === true
          const archived = isArchived || isDeleted
          const selected = selectedSet.has(id)
          const clickableTitle = !batchMode && !isDeleted
          // v0.36：体积懒加载——未返回前不占位（无「—」），返回后行内显示。
          const sizeBit = (() => {
            const value = bytesById[id]
            return typeof value === 'number' && value > 0 ? formatBytes(value) : null
          })()
          const rowTime = isDeleted ? item.deletedAt : item.createdAt
          const rowTimeInfo = rowTime ? browseTime(rowTime, translate) : null
          // 状态只在标题旁出现一次；meta 只留目录末级、体积与浏览时间。
          const rawCwd = typeof item.cwd === 'string' && item.cwd !== ''
            ? (item.cwd.length > 1 ? (item.cwd.replace(/[\\/]+$/, '') || item.cwd) : item.cwd)
            : ''
          const cwdLabel = rawCwd !== '' ? (cwdLabels.get(rawCwd) || item.cwd) : ''
          // 行 = 四列栅格：名称（标题 + 徽标 / 第二行路径）| 体积 | 时间 | 操作。
          // 状态只在标题旁出现一次；体积与时间各自独立成列（列头标注、数字右对齐等宽）。
          const pathTitle = rawCwd !== '' ? item.cwd : ''
          const timeTitle = rowTimeInfo !== null && typeof rowTimeInfo.title === 'string' ? rowTimeInfo.title : undefined
          const actions = []
          const actionIconStyle = { minWidth: '28px', minHeight: '28px', padding: '4px' }
          if (!isDeleted) {
            // 常驻三枚图标动作：查看（每行主动作，品牌色）/ 下载 / 归档或恢复。
            // 运行中不能归档 → 灰色禁用占位；已归档 → 恢复图标（老宿主不能恢复 → 灰色占位）。
            actions.push(React.createElement('button', {
              key: 'view',
              type: 'button',
              'data-testid': 'sessions-row-view-' + id,
              'aria-label': translate('sessions.action.view'),
              title: translate('sessions.action.view'),
              className: svcButtonClass('link', 'sm') + ' dshsvc-btn--accent',
              onClick: (event) => { event?.stopPropagation?.(); openDetail(id, 'events', null, event) },
              style: actionIconStyle,
            }, sessionRowGlyph('view')))
            const exportLabel = exportingId === id ? translate('sessions.detail.exporting') : translate('sessions.action.export')
            actions.push(React.createElement('button', {
              key: 'export',
              type: 'button',
              'data-testid': 'sessions-row-export-' + id,
              'aria-label': exportLabel,
              title: exportLabel,
              disabled: exportingId === id,
              className: svcButtonClass('link', 'sm'),
              onClick: (event) => { event?.stopPropagation?.(); void doExport(id) },
              style: actionIconStyle,
            }, sessionRowGlyph('download')))
            // 归档槽：已归档 → 恢复（老宿主不能恢复 → 灰色占位）/ 运行中 → 灰色归档占位 / 冷会话 → 归档。
            if (isArchived) {
              if (list?.canUnarchive !== false) {
                actions.push(React.createElement('button', {
                  key: 'unarchive',
                  type: 'button',
                  'data-testid': 'sessions-row-unarchive-' + id,
                  'aria-label': unarchivingId === id ? translate('sessions.status.working') : translate('sessions.action.unarchive'),
                  title: translate('sessions.action.unarchive'),
                  disabled: unarchivingId === id,
                  className: svcButtonClass('link', 'sm'),
                  onClick: (event) => { event?.stopPropagation?.(); void doUnarchive(id) },
                  style: actionIconStyle,
                }, sessionRowGlyph('unarchive')))
              } else {
                actions.push(React.createElement('button', {
                  key: 'archive',
                  type: 'button',
                  'data-testid': 'sessions-row-archive-' + id,
                  'aria-label': translate('sessions.action.archive'),
                  title: translate('sessions.row.archived'),
                  disabled: true,
                  className: svcButtonClass('quiet', 'sm'),
                  style: actionIconStyle,
                }, sessionRowGlyph('archive')))
              }
            } else if (live) {
              actions.push(React.createElement('button', {
                key: 'archive',
                type: 'button',
                'data-testid': 'sessions-row-archive-' + id,
                'aria-label': translate('sessions.action.archive'),
                title: translate('sessions.action.archiveBlocked'),
                disabled: true,
                className: svcButtonClass('quiet', 'sm'),
                style: actionIconStyle,
              }, sessionRowGlyph('archive')))
            } else {
              actions.push(React.createElement('button', {
                key: 'archive',
                type: 'button',
                'data-testid': 'sessions-row-archive-' + id,
                'aria-label': archivingId === id ? translate('sessions.status.working') : translate('sessions.action.archive'),
                title: translate('sessions.action.archive'),
                disabled: archivingId === id,
                className: svcButtonClass('link', 'sm'),
                onClick: (event) => { event?.stopPropagation?.(); doArchive(id, event) },
                style: actionIconStyle,
              }, sessionRowGlyph('archive')))
            }
          }
          // 危险动作也直出图标，不再藏进三点菜单：已归档（非运行中）→ 删除；已删除记录 → 清除。
          if (!isDeleted) {
            if (!live && isArchived && list?.canDelete !== false) {
              actions.push(React.createElement('button', {
                key: 'delete',
                type: 'button',
                'data-testid': 'sessions-row-delete-' + id,
                'aria-label': translate('sessions.action.delete'),
                title: translate('sessions.action.delete'),
                className: svcButtonClass('link', 'sm') + ' dshsvc-btn--dangerLink',
                onClick: (event) => { event?.stopPropagation?.(); void requestDelete(id) },
                style: actionIconStyle,
              }, sessionRowGlyph('delete')))
            }
          } else {
            actions.push(React.createElement('button', {
              key: 'clear',
              type: 'button',
              'data-testid': 'sessions-row-clear-' + id,
              'aria-label': translate('sessions.action.clear'),
              title: translate('sessions.action.clear'),
              className: svcButtonClass('link', 'sm') + ' dshsvc-btn--dangerLink',
              onClick: (event) => { event?.stopPropagation?.(); requestClear(item) },
              style: actionIconStyle,
            }, sessionRowGlyph('delete')))
          }
          return React.createElement('div', {
            key: id,
            'data-testid': 'sessions-row-' + id,
            // 布局钩子：桌面 = .dshsvc-session-row 四列栅格；手机断点（mobile.js）按这些属性
            // 折成标题、路径、体积与时间、操作四行。已删除视图没有体积列（data-cols="time"）。
            'data-dshsvc-session-row': 'true',
            'data-selected': batchMode && selected ? 'true' : undefined,
            'data-cols': isDeleted ? 'time' : undefined,
            className: 'dshsvc-session-row',
            onClick: batchMode ? () => toggleSelected(id) : undefined,
            style: { background: 'transparent', boxShadow: batchMode && selected ? 'inset 3px 0 0 var(--dsw-alias-brand-primary)' : 'none', cursor: batchMode ? 'pointer' : 'default' },
          },
            React.createElement('div', { 'data-dshsvc-session-info': 'true', className: 'dshsvc-session-info', style: { display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0 } },
              batchMode ? React.createElement('input', {
                type: 'checkbox',
                'data-testid': 'sessions-select-' + id,
                'aria-label': translate('sessions.batch.selectRow', { title }),
                checked: selected,
                onClick: (event) => event.stopPropagation(),
                onChange: () => toggleSelected(id),
                style: { width: '16px', height: '16px', flexShrink: 0, accentColor: 'var(--dsw-alias-brand-primary)', cursor: 'pointer' },
              }) : null,
              React.createElement('div', { className: 'dshsvc-session-data', style: { minWidth: 0, flex: 1 } },
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', minWidth: 0 } },
                  React.createElement('span', {
                    'data-testid': 'sessions-title-' + id,
                    'data-clickable': clickableTitle ? 'true' : undefined,
                    title,
                    role: clickableTitle ? 'button' : undefined,
                    tabIndex: clickableTitle ? 0 : undefined,
                    'aria-label': clickableTitle ? title : undefined,
                    onClick: clickableTitle ? (event) => { event?.stopPropagation?.(); openDetail(id, 'events', null, event) } : undefined,
                    onKeyDown: clickableTitle ? (event) => {
                      if (event?.key !== 'Enter' && event?.key !== ' ') return
                      event.preventDefault?.()
                      event.stopPropagation?.()
                      openDetail(id, 'events', null, event)
                    } : undefined,
                    style: { fontSize: '13px', fontWeight: 600, color: 'var(--dsh-svc-title-color, var(--dsw-alias-label-primary))', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, maxWidth: '100%', flex: '0 1 auto', cursor: clickableTitle ? 'pointer' : 'default', borderRadius: '3px', transition: 'color var(--dsh-svc-dur-fast, 120ms)' },
                  }, title),
                  live ? React.createElement('span', { 'data-testid': 'sessions-tag-live-' + id, style: svcBadgeStyle('success') }, translate('sessions.row.live')) : null,
                  !isDeleted && isArchived ? React.createElement('span', { 'data-testid': 'sessions-tag-archived-' + id, style: svcBadgeStyle('warning') }, translate('sessions.row.archived')) : null,
                  isDeleted ? React.createElement('span', { 'data-testid': 'sessions-tag-deleted-' + id, style: svcBadgeStyle('danger') }, translate('sessions.row.deleted')) : null,
                  !isDeleted && item.subagent === true ? React.createElement('span', { 'data-testid': 'sessions-tag-subagent-' + id, style: svcBadgeStyle('info') }, translate('sessions.row.subagent')) : null),
                // 第二行路径：无 cwd 的行也保留节点（空），行高一致且不渲染误导性路径；完整路径可悬停查看。
                React.createElement('div', { 'data-testid': 'sessions-meta-' + id, title: pathTitle !== '' ? pathTitle : undefined, className: 'dshsvc-session-meta', style: { fontSize: '12px', lineHeight: '16px', color: 'var(--dsw-alias-label-secondary)', marginTop: '2px', minHeight: '16px' } }, cwdLabel))),
            // 体积 / 时间：包一层 display:contents，两枚数字在桌面直接落进第 2、3 列，手机端再显式定位。
            React.createElement('div', { className: 'dshsvc-session-facts' },
              ...(isDeleted ? [] : [React.createElement('span', { key: 'size', 'data-testid': 'sessions-size-' + id, className: 'dshsvc-session-num' }, sizeBit)]),
              React.createElement('span', { key: 'time', 'data-testid': 'sessions-time-' + id, className: 'dshsvc-session-num', title: timeTitle }, rowTimeInfo !== null ? rowTimeInfo.label : null)),
            !batchMode ? React.createElement('div', {
              onClick: (event) => event.stopPropagation(),
              'data-dshsvc-session-actions': 'true',
              className: 'dshsvc-session-actions',
              style: { display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0, justifyContent: 'flex-end' },
            }, ...actions) : null)
        }

        const eventCard = (event, index) => {
          const noise = event.noise === true
          const hasText = typeof event.text === 'string' && event.text !== ''
          // v0.36：正文用官方 MarkdownText 渲染（与官方聊天观感一致、主题 token 同源、
          // 默认拒原始 HTML/危险链接）；官方 seed 缺席的老外壳自动回落纯文本（pre-wrap）。
          const body = hasText
            ? React.createElement('div', { 'data-testid': 'sessions-event-text-' + event.seq, style: { marginTop: '4px' } },
                sessionMarkdownText !== null
                  ? React.createElement(sessionMarkdownText, { text: event.text, labels: sessionMarkdownLabels(translate) })
                  : React.createElement('div', { style: { fontSize: '12px', lineHeight: 1.55, color: 'var(--dsw-alias-label-primary)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, event.text))
            : null
          return React.createElement('div', {
            key: String(event.seq),
            'data-testid': 'sessions-event-' + event.seq,
            style: {
              padding: hasText ? '8px 10px' : '5px 9px',
              borderRadius: '8px',
              border: '1px solid var(--dsw-alias-border-l1)',
              background: noise ? 'transparent' : 'var(--dsw-alias-bg-layer-3)',
              marginBottom: hasText ? '6px' : '4px',
            },
          },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } },
              React.createElement('span', { 'data-testid': 'sessions-event-type-' + event.seq, style: { fontWeight: 600, color: noise ? 'inherit' : 'var(--dsw-alias-label-secondary)' } }, noise ? translate('sessions.detail.noise') : event.type),
              event.time ? React.createElement('span', null, formatSessionTime(event.time, translate)) : null),
            body)
        }

        const renderListBody = () => {
          if (loading) return React.createElement('p', { style: hint }, translate('sessions.status.loading'))
          if (error !== '') return React.createElement('p', { 'data-testid': 'sessions-error', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, error)
          if (search.trim() !== '' && filter !== 'deleted') {
            if (searchResult === null) return React.createElement('p', { style: hint }, searchRunning ? translate('sessions.status.loading') : translate('sessions.search.placeholder'))
            if (searchResult.error) return React.createElement('p', { style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, mapSessionError(translate, searchResult.error))
            if (searchResult.hits.length === 0) return React.createElement('p', { style: hint }, translate('sessions.empty.search', { query: search }))
            const shownHits = searchResult.hits.slice(0, renderLimit)
            const remainingHits = searchResult.hits.length - shownHits.length
            return [
              ...shownHits.map((hit) => React.createElement('div', { key: hit.sessionId, 'data-testid': 'sessions-hit-' + hit.sessionId, style: { padding: '9px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-3)', marginBottom: '6px' } },
              React.createElement('button', { type: 'button', 'data-testid': 'sessions-hit-open-' + hit.sessionId, title: hit.title !== '' ? hit.title : translate('sessions.row.noTitle'), style: { ...chipButton, border: 0, padding: 0, textAlign: 'left', display: 'inline', maxWidth: '100%' }, onClick: (event) => openDetail(hit.sessionId, 'search', hit.items, event) },
                React.createElement('span', { style: { fontWeight: 600, color: 'var(--dsw-alias-label-primary)', display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom' } }, hit.title !== '' ? hit.title : translate('sessions.row.noTitle')),
                React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)', marginLeft: '6px', fontSize: '11.5px' } }, translate('sessions.hit.title', { count: hit.items.length }))),
              // v0.37：命中位置直接可见可点——点 seq 芯片直达该命中（不绕一次「打开→翻跳」）。
              hit.items.length > 1 ? React.createElement('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', marginTop: '5px' } },
                hit.items.map((item) => React.createElement('button', { key: item.seq, type: 'button', 'data-testid': 'sessions-hit-seq-' + hit.sessionId + '-' + item.seq, style: { ...chipButton, padding: '1px 8px', fontSize: '11px', ...fullRound('999px'), color: 'var(--dsw-alias-label-tertiary)' }, onClick: (event) => openDetail(hit.sessionId, 'search', hit.items, event, Number(item.seq)) }, '#' + item.seq))) : null,
              hit.items.slice(0, 1).map((item, index) => React.createElement('div', { key: index, 'data-testid': 'sessions-hit-snippet-' + hit.sessionId, style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', marginTop: '5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, highlightSessionSnippet(item.snippet, searchResult.query || search, 'sessions-hit-highlight-' + hit.sessionId))))),
              ...(remainingHits > 0 ? [React.createElement('button', { key: 'sessions-search-show-more', type: 'button', 'data-testid': 'sessions-search-show-more', className: svcButtonClass('row', 'sm'), onClick: () => setRenderLimit((current) => current + SESSION_RENDER_BATCH) }, translate('sessions.list.showMore', { remaining: remainingHits }))] : []),
            ]
          }
          if (visibleItems.length === 0) {
            const emptyKey = filter === 'archived' ? 'sessions.empty.archived' : filter === 'deleted' ? 'sessions.empty.deleted' : 'sessions.empty.all'
            return React.createElement('p', { style: hint }, translate(emptyKey))
          }
          // 列头：与行共用同一套栅格（.dshsvc-session-thead），标注「会话 / 体积 / 时间 / 操作」；
          // 已删除视图没有体积列；批量态行内没有操作区，末列留空保持对齐。
          const listHeadChildren = [React.createElement('span', { key: 'session' }, translate('sessions.col.session'))]
          if (filter !== 'deleted') listHeadChildren.push(React.createElement('span', { key: 'size', 'data-align': 'end' }, translate('sessions.col.size')))
          listHeadChildren.push(React.createElement('span', { key: 'time', 'data-align': 'end' }, translate('sessions.col.time')))
          listHeadChildren.push(batchMode
            ? React.createElement('span', { key: 'actions' })
            : React.createElement('span', { key: 'actions', 'data-align': 'end' }, translate('sessions.col.actions')))
          const listHead = React.createElement('div', { 'data-testid': 'sessions-list-head', className: 'dshsvc-session-thead', 'data-cols': filter === 'deleted' ? 'time' : undefined }, ...listHeadChildren)
          // v1.4.x：按项目排序时分区显示——每个工作区一个分区头（路径 + 会话数），
          // 同项目内保持创建时间倒序；visibleItems 已按 (cwd, createdAt desc) 排序，
          // 分组只做遍历切段，零排序逻辑重复。仅项目排序 + 非已删除视图生效，
          // 已删除视图恒按删除时间倒序平铺（既有行为）。
          // v1.4.x 二轮：分区默认折叠——只渲染分区头，行按需展开（点击分区头切换，
          // 展开集合按项目路径记忆于组件 state：切换筛选/排序保留，重开面板回默认折叠）。
          if (sort !== 'project' || filter === 'deleted') {
            const shownItems = visibleItems.slice(0, renderLimit)
            const remaining = visibleItems.length - shownItems.length
            return [
              listHead,
              ...shownItems.map(listRow),
              ...(remaining > 0 ? [React.createElement('button', { key: 'sessions-list-show-more', type: 'button', 'data-testid': 'sessions-list-show-more', className: svcButtonClass('row', 'sm'), onClick: () => setRenderLimit((current) => current + SESSION_RENDER_BATCH) }, translate('sessions.list.showMore', { remaining }))] : []),
            ]
          }
          const allProjectNames = projectPlans.map((g) => g.project)
          const allProjectsExpanded = allProjectNames.length > 0 && allProjectNames.every((p) => expandedProjects.includes(p))
          const toggleAllProjects = () => {
            if (allProjectsExpanded) setExpandedProjects([])
            else setExpandedProjects(allProjectNames)
          }
          const toggleAllHeader = projectPlans.length > 1 ? React.createElement('div', {
            style: { display: 'flex', justifyContent: 'flex-end', margin: '0 4px 6px' },
          },
            React.createElement('button', {
              type: 'button',
              'data-testid': 'sessions-project-toggle-all',
              onClick: toggleAllProjects,
              style: {
                border: 0,
                background: 'transparent',
                color: 'var(--dsw-alias-label-secondary)',
                fontSize: '11.5px',
                cursor: 'pointer',
                padding: '2px 6px',
                borderRadius: '4px',
                transition: 'color var(--dsh-svc-dur-fast, 120ms)',
              },
            }, translate(allProjectsExpanded ? 'sessions.projectGroup.collapseAll' : 'sessions.projectGroup.expandAll'))) : null
          const shownRows = projectPlans.reduce((total, plan) => total + plan.shownItems.length, 0)
          const groupNodes = projectPlans.map((group, index) => {
            const collapsed = group.collapsed
            return React.createElement('div', {
              key: 'project-group-' + (group.project === '' ? '__none__' : group.project),
              'data-testid': 'sessions-project-group-' + index,
              style: { marginBottom: '14px' },
            },
              React.createElement('div', {
                'data-testid': 'sessions-project-header-' + index,
                'data-project': group.project,
                'data-collapsed': collapsed ? 'true' : 'false',
                role: 'button',
                'aria-expanded': String(!collapsed),
                onClick: () => toggleProjectExpanded(group.project),
                style: { display: 'flex', alignItems: 'center', gap: '8px', margin: '0 2px 4px', padding: '4px 6px', borderRadius: '6px', cursor: 'pointer', userSelect: 'none', background: collapsed ? 'transparent' : 'var(--dsw-alias-bg-layer-2)' },
              },
                React.createElement('span', { style: { color: 'var(--dsw-alias-label-tertiary)', flex: 'none', display: 'inline-flex' } }, controlGlyph('expand', !collapsed)),
                React.createElement('span', { style: { fontSize: '12px', fontWeight: 650, color: 'var(--dsw-alias-label-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 auto' } }, group.project === '' ? translate('sessions.projectGroup.noCwd') : group.project),
                React.createElement('span', { 'data-testid': 'sessions-project-count-' + index, style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', flexShrink: 0 } }, group.items.length === 1 ? translate('sessions.projectGroup.countOne') : translate('sessions.projectGroup.countMany', { count: group.items.length }))),
              collapsed ? null : group.shownItems.map(listRow))
          })
          const expandedTotal = projectPlans.reduce((total, group) => total + (group.collapsed ? 0 : group.items.length), 0)
          const remaining = expandedTotal - shownRows
          const showMore = remaining > 0 ? React.createElement('button', { key: 'sessions-list-show-more', type: 'button', 'data-testid': 'sessions-list-show-more', className: svcButtonClass('row', 'sm'), onClick: () => setRenderLimit((current) => current + SESSION_RENDER_BATCH) }, translate('sessions.list.showMore', { remaining })) : null
          return [
            listHead,
            ...(toggleAllHeader !== null ? [toggleAllHeader] : []),
            ...groupNodes,
            showMore,
          ].filter((node) => node !== null)
        }

        const renderDetail = () => {
          if (detail === null) return null
          const target = list !== null && Array.isArray(list.items) ? list.items.find((item) => item.id === detail.sessionId) : undefined
          const targetTitle = search !== '' && detail.view === 'search' && searchResult !== null
            ? (searchResult.hits.find((hit) => hit.sessionId === detail.sessionId)?.title || '')
            : (target !== undefined && target.title !== '' ? target.title : '')
          const mineRow = list !== null && Array.isArray(list.items) ? list.items.find((item) => item.id === detail.sessionId) : undefined
          // v0.37 命中导航：seq 芯片 + 上一个/下一个——翻跳只在详情内换窗口中心，不重载整个会话。
          const hitSeqList = detail.view === 'search' && Array.isArray(detail.hitItems)
            ? detail.hitItems.map((item) => Number(item.seq)).filter((seq) => Number.isSafeInteger(seq))
            : []
          const hitIndex = detail.view === 'search' && typeof detail.centerSeq === 'number' ? hitSeqList.indexOf(detail.centerSeq) : -1
          const jumpPrevSeq = hitIndex > 0 ? hitSeqList[hitIndex - 1] : undefined
          const jumpNextSeq = hitIndex >= 0 && hitIndex < hitSeqList.length - 1 ? hitSeqList[hitIndex + 1] : undefined
          const hitSet = new Set(hitSeqList)
          // 折叠块的两种形态（v0.36 系统事件 / v1.6.x 工具消息）：testid 前缀与文案键各自一套，
          // 渲染与开合逻辑完全共用（成员由 collapseEventItems 记的下标区间切出，与形态无关）。
          // 工具消息块的成员卡沿用原始事件类型（tool/call、tool/result…）——展开就是来看工具
          // 流量的，原始类型比「工具消息」更有信息量。
          const EVENT_BLOCK_KINDS = {
            noise: { testId: 'sessions-noisewall-', countKey: 'sessions.detail.noiseBlock', collapseKey: 'sessions.detail.noiseCollapse' },
            tool: { testId: 'sessions-toolwall-', countKey: 'sessions.detail.toolBlock', collapseKey: 'sessions.detail.toolCollapse' },
          }
          // 详情事件列表渲染（v0.36 噪音折叠 + v0.37 命中高亮共用）：命中行套命中徽章/强调框，
          // 带 sessions-jump-target-<seq> 定位 testid（jumpScrollToHit 按它滚）——折叠块内的
          // 命中行同样要套（否则自动展开后没有锚点、也看不到高亮）。
          // v1.6.x：命中落在折叠块内时**默认展开**——否则搜索跳转的目标行被折叠藏起来，
          // jumpScrollToHit 找不到锚点、用户也看不到高亮（v0.37 的命中定位前提）。用户手动
          // 开合优先于该默认值（显式收起后不再自动弹开）。
          const renderEventList = (items, matchSet) => {
            const eventNode = (item, index) => {
              if (matchSet !== null && matchSet.has(Number(item.seq))) {
                return React.createElement('div', { key: 'jump-' + item.seq, 'data-testid': 'sessions-jump-target-' + item.seq, style: { borderRadius: '8px', border: '1px solid rgba(198,128,0,0.55)', background: 'rgba(198,128,0,0.10)', padding: '6px 8px', marginBottom: '6px' } },
                  React.createElement('div', { 'data-testid': 'sessions-jump-badge-' + item.seq, style: { fontSize: '12px', fontWeight: 700, color: 'var(--dsw-alias-state-warn-primary)', marginBottom: '3px' } }, translate('sessions.hit.badge')),
                  eventCard(item, index))
              }
              return eventCard(item, index)
            }
            return collapseEventItems(items).map((item, index) => {
              if (item._block !== undefined) {
                const meta = EVENT_BLOCK_KINDS[item._block]
                const blockEvents = Array.isArray(items) ? items.slice(item.firstIndex, item.lastIndex + 1) : []
                const chosen = eventBlockOpen[item.firstSeq]
                const containsHit = matchSet !== null && blockEvents.some((event) => matchSet.has(Number(event.seq)))
                const open = chosen === undefined ? containsHit : chosen === true
                return React.createElement('div', { key: item._block + '-' + item.firstSeq, 'data-testid': meta.testId + item.firstSeq, style: { padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)', background: 'transparent', marginBottom: '5px' } },
                  React.createElement('button', { type: 'button', 'data-testid': meta.testId + 'toggle-' + item.firstSeq, style: { ...chipButton, border: 0, padding: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: '11px' }, onClick: () => toggleEventBlock(item.firstSeq, open) },
                    controlGlyph('expand', open), ' ', translate(open ? meta.collapseKey : meta.countKey, { count: item.count })),
                  open && blockEvents.length > 0 ? React.createElement('div', { style: { marginTop: '6px' } }, blockEvents.map((event) => eventNode(event, index))) : null)
              }
              return eventNode(item, index)
            })
          }
          return React.createElement('div', { 'data-testid': 'sessions-detail' },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' } },
              React.createElement('button', { type: 'button', 'data-testid': 'sessions-detail-back', className: svcButtonClass('row'), style: { flexShrink: 0 }, onClick: () => setDetail(null) }, translate('sessions.glyph.back') + ' ' + translate('sessions.detail.back')),
              React.createElement('span', {
                title: targetTitle,
                style: { fontSize: '14px', fontWeight: 700, color: 'var(--dsw-alias-label-primary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 auto' },
              }, targetTitle !== '' ? targetTitle : translate('sessions.row.noTitle')),
              !mineRow?.archived ? React.createElement('button', { type: 'button', 'data-testid': 'sessions-detail-open', className: svcButtonClass('row'), style: { flexShrink: 0 }, onClick: () => { try { (ctx.get?.('uiWorkspace')?.openSession ?? ctx.sessions?.open)?.(detail.sessionId) } catch (_) {} } }, translate('sessions.detail.open')) : React.createElement('span', { title: translate('sessions.detail.archiveDisabled'), style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', flexShrink: 0 } }, translate('sessions.detail.archiveDisabled')),
              React.createElement('button', { type: 'button', 'data-testid': 'sessions-detail-export', className: svcButtonClass('row'), style: { flexShrink: 0 }, disabled: exportingId === detail.sessionId, onClick: () => void doExport(detail.sessionId) }, exportingId === detail.sessionId ? translate('sessions.detail.exporting') : translate('sessions.detail.exportAll'))),
            detail.view === 'search' && detail.hitItems !== null ? React.createElement('div', { 'data-testid': 'sessions-jump-view', style: { marginBottom: '10px' } },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' } },
                React.createElement('button', { type: 'button', 'data-testid': 'sessions-detail-return-search', className: svcButtonClass('row'), onClick: () => setDetail(null) }, translate('sessions.glyph.back') + ' ' + translate('sessions.hit.return')),
                React.createElement('span', { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('sessions.hit.inSession', { count: Array.isArray(detail.hitItems) ? detail.hitItems.length : 0 })),
                React.createElement('button', { type: 'button', 'data-testid': 'sessions-jump-prev', className: svcButtonClass('row'), disabled: jumpPrevSeq === undefined || detailLoading, onClick: () => { if (jumpPrevSeq !== undefined) void loadJumpWindow(detail.sessionId, jumpPrevSeq) } }, translate('sessions.hit.prev')),
                React.createElement('button', { type: 'button', 'data-testid': 'sessions-jump-next', className: svcButtonClass('row'), disabled: jumpNextSeq === undefined || detailLoading, onClick: () => { if (jumpNextSeq !== undefined) void loadJumpWindow(detail.sessionId, jumpNextSeq) } }, translate('sessions.hit.next'))),
              React.createElement('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', marginBottom: '8px' } },
                hitSeqList.map((seq) => React.createElement('button', { key: seq, type: 'button', 'data-testid': 'sessions-jump-chip-' + seq, style: { ...chipButton, padding: '1px 8px', fontSize: '11px', ...fullRound('999px'), background: seq === detail.centerSeq ? 'var(--dsh-svc-tab-active-bg)' : 'transparent', color: seq === detail.centerSeq ? 'var(--dsh-svc-tab-active-text)' : 'var(--dsw-alias-label-secondary)' }, onClick: () => void loadJumpWindow(detail.sessionId, seq) }, '#' + seq))),
              detailLoading && detail.items.length === 0 ? React.createElement('p', { style: hint }, translate('sessions.status.loading')) : null,
              renderEventList(detail.items, hitSet),
              detail.cursor !== undefined && detail.items.length > 0 ? React.createElement('button', { type: 'button', 'data-testid': 'sessions-detail-more', className: svcButtonClass('row'), disabled: detailLoading, onClick: () => void loadDetailPage(detail.sessionId, detail.cursor, detail.view) }, translate('sessions.detail.loadMore', { remaining: Math.max(0, detail.total - detail.items.length) })) : null,
              detail.cursor === undefined && detail.items.length > 0 ? React.createElement('p', { style: hint }, translate('sessions.detail.noMore', { total: detail.total })) : null) : null,
            detailError !== '' ? React.createElement('p', { style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, detailError) : null,
            detail.view !== 'search' ? renderEventList(detail.items, null) : null,
            detail.view !== 'search' && detail.cursor !== undefined ? React.createElement('button', { type: 'button', 'data-testid': 'sessions-detail-more', className: svcButtonClass('row'), disabled: detailLoading, onClick: () => void loadDetailPage(detail.sessionId, detail.cursor, detail.view) }, translate('sessions.detail.loadMore', { remaining: Math.max(0, detail.total - detail.items.length) })) : null,
            detail.view !== 'search' && detail.cursor === undefined && detail.items.length > 0 ? React.createElement('p', { style: hint }, translate('sessions.detail.noMore', { total: detail.total })) : null)
        }

        const renderClearModal = () => {
          if (clearPlan === null) return null
          const isBatch = clearPlan.batch === true
          const items = Array.isArray(clearPlan.items) ? clearPlan.items : []
          const count = items.length
          return React.createElement(SvcConfirmModal, {
            testId: 'sessions-clear-modal',
            titleId: 'dshsvc-clear-title',
            title: isBatch ? translate('sessions.batch.clearTitle', { count }) : translate('sessions.clear.title'),
            body: isBatch ? translate('sessions.batch.clearBody', { count }) : translate('sessions.clear.body'),
            error: clearError,
            cancelTestId: 'sessions-clear-cancel',
            cancelLabel: translate('sessions.clear.cancel'),
            confirmTestId: 'sessions-clear-confirm',
            confirmLabel: clearing ? translate('sessions.status.working') : translate('sessions.clear.confirm'),
            busy: clearing,
            onCancel: () => { setClearPlan(null); setClearError('') },
            onConfirm: () => void confirmClear(),
          },
            isBatch
              ? React.createElement('ul', { 'data-testid': 'sessions-clear-list', style: { margin: '0 0 6px', paddingLeft: '18px', maxHeight: '220px', overflowY: 'auto', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } },
                  items.map((item) => React.createElement('li', { key: item.id }, item.title || translate('sessions.row.noTitle'))))
              : React.createElement('div', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)', marginBottom: '6px' } }, items[0]?.title || translate('sessions.row.noTitle')))
        }

        const renderArchiveModal = () => {
          if (archivePlan === null) return null
          return React.createElement(SvcConfirmModal, {
            testId: 'sessions-archive-modal',
            titleId: 'dshsvc-archive-title',
            title: translate('sessions.archive.title', { count: archivePlan.sessions.length }),
            body: translate('sessions.archive.consequences'),
            dialogRef: archiveDialog,
            maxWidth: 520,
            cancelTestId: 'sessions-archive-cancel',
            cancelLabel: translate('sessions.delete.cancel'),
            confirmTestId: 'sessions-archive-confirm',
            confirmLabel: translate('sessions.archive.confirm'),
            busy: batchWorking === 'archive',
            onCancel: () => { archiveGeneration.current += 1; setArchivePlan(null) },
            onConfirm: () => void confirmArchive(),
          },
            React.createElement('p', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5, margin: '0 0 8px' } }, translate('sessions.archive.worktree')),
            React.createElement('ul', { style: { margin: '0 0 6px', paddingLeft: '18px', maxHeight: '220px', overflowY: 'auto', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } },
              archivePlan.sessions.map((item) => React.createElement('li', { key: item.id }, item.title || item.id, ' · ', item.cwd || '—', ' · ', item.worktree === 'candidate' ? translate('sessions.archive.candidate', { path: item.worktreeCandidate?.path || '', branch: item.worktreeCandidate?.branch || '' }) : translate(item.worktree === 'none-recorded' ? 'sessions.archive.noneRecorded' : 'sessions.archive.unknown')))))
        }

        const renderDeleteModal = () => {
          if (deletePlan === null) return null
          const batchSessions = deletePlan.batch === true && Array.isArray(deletePlan.sessions) ? deletePlan.sessions : null
          const session = batchSessions === null ? (deletePlan.session || {}) : {}
          return React.createElement(SvcConfirmModal, {
            testId: 'sessions-delete-modal',
            titleId: 'dshsvc-delete-title',
            title: batchSessions === null ? translate('sessions.delete.title') : translate('sessions.batch.deleteTitle', { count: batchSessions.length }),
            body: batchSessions === null ? translate('sessions.delete.body') : translate('sessions.batch.deleteBody'),
            error: deleteError,
            cancelTestId: 'sessions-delete-cancel',
            cancelLabel: translate('sessions.delete.cancel'),
            confirmTestId: 'sessions-delete-confirm',
            confirmLabel: deleting ? translate('sessions.status.working') : translate('sessions.delete.confirm'),
            busy: deleting,
            onCancel: () => { setDeletePlan(null); setDeleteError('') },
            onConfirm: () => void confirmDelete(),
          },
            batchSessions === null
              ? React.createElement('div', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)', marginBottom: '6px' } }, session.title || translate('sessions.row.noTitle'))
              : React.createElement('ul', { 'data-testid': 'sessions-batch-delete-list', style: { margin: '0 0 6px', paddingLeft: '18px', maxHeight: '220px', overflowY: 'auto', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } },
                  batchSessions.map((item) => React.createElement('li', { key: item.id }, translate('sessions.batch.deleteItem', { title: item.title || translate('sessions.row.noTitle'), bytes: formatBytes(item.bytes) })))),
            batchSessions === null ? React.createElement('ul', { style: { margin: '0 0 6px', paddingLeft: '18px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } },
              React.createElement('li', null, translate('sessions.delete.consequence.log', { bytes: formatBytes(session.bytes) })),
              deletePlan.consequences && deletePlan.consequences.includes('hides-from-official-sidebar') ? React.createElement('li', null, translate('sessions.delete.consequence.sidebar')) : null) : null,
            deletePlan.consequences?.includes('deletes-bound-schedules')
              ? React.createElement('p', { 'data-testid': 'sessions-delete-schedules', style: hint }, translate('sessions.delete.consequence.schedules')) : null,
            batchSessions !== null && deleteProgress !== null
              ? React.createElement('p', { 'data-testid': 'sessions-delete-progress', role: 'status', 'aria-live': 'polite', style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5, margin: '6px 0 0' } },
                  translate(deleteProgress.stage === 'prepare' ? 'sessions.delete.progress.prepare' : 'sessions.delete.progress.execute', { done: deleteProgress.done, total: deleteProgress.total }))
              : null)
        }

        // ─── 会话总览（图形区，2026-12-22）：指标条 + 项目圆环 + 按月柱状 ────────
        // facet 语义：聚合当前 scope 全量条目，不受 subagentOnly/图表筛选影响（计数恒定）。
        const overviewData = (() => {
          if (filter === 'deleted' || list === null || !Array.isArray(list.items) || list.items.length === 0) return null
          const items = list.items
          const projectCounts = new Map()
          let live = 0
          let archived = 0
          let subagents = 0
          let loadedBytes = 0
          let missingBytes = 0
          for (const item of items) {
            const project = String(item.cwd || '')
            projectCounts.set(project, (projectCounts.get(project) || 0) + 1)
            if (item.live === true) live += 1
            if (item.archived === true) archived += 1
            if (item.subagent === true) subagents += 1
            const bytes = bytesById[item.id]
            if (typeof bytes === 'number' && Number.isFinite(bytes)) loadedBytes += bytes
            else missingBytes += 1
          }
          const now = new Date()
          const months = []
          const years = new Map()
          const outsideYears = new Set()
          for (let index = SESSIONS_MONTH_WINDOW - 1; index >= 0; index -= 1) {
            const cursor = new Date(now.getFullYear(), now.getMonth() - index, 1)
            months.push({ key: cursor.getFullYear() + '-' + String(cursor.getMonth() + 1).padStart(2, '0'), count: 0 })
          }
          for (const item of items) {
            const key = sessionMonthKey(item.createdAt)
            if (key === '') continue
            const year = Number(key.slice(0, 4))
            const monthInYear = Number(key.slice(5, 7))
            const bucket = months.find((month) => month.key === key)
            if (bucket !== undefined) bucket.count += 1
            else outsideYears.add(year)
            // 年度柱统计完整自然年，不因该年部分月份已进入滚动窗口而截断；只要该年有窗口外
            // 数据就保留年度入口，点击后下钻整年（与近 12 个月月柱有意重叠，而非重复计数）。
            let entry = years.get(year)
            if (entry === undefined) { entry = { year, count: 0, peak: 0, months: new Map() }; years.set(year, entry) }
            entry.count += 1
            entry.months.set(monthInYear, (entry.months.get(monthInYear) || 0) + 1)
          }
          const yearBars = [...years.values()].filter((entry) => outsideYears.has(entry.year)).sort((a, b) => a.year - b.year).map((entry) => {
            let peak = 0
            for (const count of entry.months.values()) peak = Math.max(peak, count)
            entry.peak = peak
            return {
              year: entry.year,
              count: entry.count,
              peak,
              months: [...entry.months.entries()].sort((a, b) => a[0] - b[0]).map(([month, count]) => ({ key: entry.year + '-' + String(month).padStart(2, '0'), count })),
            }
          })
          const projects = [...projectCounts.entries()]
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
          return { total: items.length, live, archived, subagents, loadedBytes, missingBytes, projects, months: months.filter((month) => month.count > 0), years: yearBars }
        })()
        // 圆环分段：数量前 8 + 「其他」聚合（其他不可点击——它不是单一项目）。
        const overviewDonutSegments = (() => {
          if (overviewData === null) return []
          const top = overviewData.projects.slice(0, 8).map((entry, index) => ({
            key: entry.name,
            label: entry.name === '' ? translate('sessions.projectGroup.noCwd') : entry.name,
            count: entry.count,
            color: SESSIONS_OVERVIEW_PALETTE[index % SESSIONS_OVERVIEW_PALETTE.length],
            actionable: true,
          }))
          const rest = overviewData.projects.slice(8)
          if (rest.length > 0) top.push({ key: '__other__', label: translate('sessions.overview.other'), count: rest.reduce((sum, entry) => sum + entry.count, 0), color: SESSIONS_OVERVIEW_PALETTE[8], actionable: false })
          return top
        })()
        const overviewFilterKey = (segment) => segment.key === '' ? SESSIONS_NO_CWD_FILTER : segment.key
        const overviewChips = []
        if (projectFilter !== '') overviewChips.push({ kind: 'project', label: translate('sessions.overview.chipProject', { name: projectFilter === SESSIONS_NO_CWD_FILTER ? translate('sessions.projectGroup.noCwd') : projectFilter }), clear: () => setProjectFilter('') })
        if (monthFilter !== '') overviewChips.push({ kind: 'month', label: translate('sessions.overview.chipMonth', { month: monthFilter }), clear: () => setMonthFilter('') })
        const renderSessionsOverview = () => {
          if (overviewData === null) return null
          const metricLabelStyle = { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' }
          const metricValueStyle = { fontSize: '21px', overflowWrap: 'anywhere', fontWeight: 700, color: 'var(--dsw-alias-label-primary)', lineHeight: 1.3, fontVariantNumeric: 'tabular-nums' }
          const metricCardStyle = { minWidth: 0, padding: '12px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '12px', background: 'var(--dsh-svc-card-bg)', display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-start' }
          const metricNode = (testId, label, value, action, onClick) => onClick === undefined
            ? React.createElement('div', { key: testId, 'data-testid': testId, style: { ...metricCardStyle, cursor: 'default' } },
                React.createElement('span', { style: metricLabelStyle }, label),
                React.createElement('span', { style: metricValueStyle }, value))
            : React.createElement('button', { key: testId, type: 'button', 'data-testid': testId, title: action, 'aria-label': action, onClick, style: { ...metricCardStyle, cursor: 'pointer', textAlign: 'left', font: 'inherit' } },
                React.createElement('span', { style: metricLabelStyle }, label),
                React.createElement('span', { style: metricValueStyle }, value))
          const DONUT_CIRCUMFERENCE = 2 * Math.PI * 42
          const donutTotal = overviewDonutSegments.reduce((sum, segment) => sum + segment.count, 0)
          let donutOffset = 0
          const donutSegments = overviewDonutSegments.map((segment) => {
            const length = donutTotal > 0 ? (segment.count / donutTotal) * DONUT_CIRCUMFERENCE : 0
            const node = { ...segment, length, offset: donutOffset }
            donutOffset += length
            return node
          })
          // 下钻态：expandedYear 必须仍存在于当前数据（切 scope/刷新后年份可能消失，此时视为未下钻）。
          const drilledYear = expandedYear !== null && overviewData.years.some((entry) => entry.year === expandedYear) ? expandedYear : null
          const drilledMonths = drilledYear !== null ? (overviewData.years.find((entry) => entry.year === drilledYear)?.months ?? []) : []
          // 柱高同尺度归一：窗口月柱与年度柱共用一个 max（年度柱取该年最大单月，总量在计数标签/title 里），
          // 避免「年总量 ≈ 12×月量」把月柱压成矮桩。
          const barScale = drilledYear !== null
            ? drilledMonths.reduce((max, month) => Math.max(max, month.count), 0)
            : overviewData.years.reduce((max, year) => Math.max(max, year.peak), overviewData.months.reduce((max, month) => Math.max(max, month.count), 0))
          const overviewBar = (testId, label, count, peakValue, title, onClick, pressed, boldLabel) => {
            const height = barScale > 0 && peakValue > 0 ? Math.round(10 + 54 * (peakValue / barScale)) : 3
            return React.createElement('button', {
              type: 'button',
              'data-testid': testId,
              'aria-pressed': String(pressed),
              title,
              onClick,
              style: { flex: '1 1 0', minWidth: '26px', maxWidth: '64px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '3px', padding: '4px 4px 2px', border: 0, background: 'transparent', cursor: 'pointer', borderRadius: '6px', font: 'inherit' },
            },
              React.createElement('span', { style: { fontSize: '12px', color: pressed ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)', fontVariantNumeric: 'tabular-nums' } }, String(count)),
              React.createElement('span', { style: { display: 'block', width: '60%', maxWidth: '24px', height: height + 'px', borderRadius: '4px 4px 2px 2px', background: pressed ? 'var(--dsh-svc-brand)' : 'rgba(79, 140, 255, 0.45)', transition: 'height 140ms ease, background 140ms ease' } }),
              React.createElement('span', { style: { fontSize: '12px', fontWeight: boldLabel ? 650 : 400, color: pressed ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' } }, label))
          }
          const overviewTitleNode = React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: overviewOpen ? '8px' : '0' } },
            React.createElement('span', { style: { fontSize: '13px', fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, translate('sessions.overview.title')),
            overviewOpen ? React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('sessions.overview.hint')) : null,
            React.createElement('button', {
              type: 'button',
              'data-testid': 'sessions-overview-toggle',
              'aria-expanded': String(overviewOpen),
              'aria-label': translate(overviewOpen ? 'sessions.overview.hide' : 'sessions.overview.show'),
              title: translate(overviewOpen ? 'sessions.overview.hide' : 'sessions.overview.show'),
              onClick: () => setOverviewOpen(!overviewOpen),
              style: { marginLeft: 'auto', border: 0, background: 'transparent', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', cursor: 'pointer', padding: '2px 6px', borderRadius: '4px' },
            }, controlGlyph('expand', overviewOpen)))
          const metricsNode = React.createElement('div', { 'data-testid': 'sessions-metrics', style: { display: 'grid', gap: '12px', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,125px),1fr))' } },
            metricNode('sessions-overview-metric-total', translate('sessions.overview.total'), String(overviewData.total), translate('sessions.overview.actionTotal'), clearOverviewFilters),
            metricNode('sessions-overview-metric-active', translate('sessions.overview.active'), String(overviewData.live)),
            metricNode('sessions-overview-metric-archived', translate('sessions.overview.archived'), String(overviewData.archived), translate('sessions.overview.actionArchived'), () => changeFilter(filter === 'all' ? 'archived' : 'all')),
            metricNode('sessions-overview-metric-subagent', translate('sessions.overview.subagent'), String(overviewData.subagents), translate('sessions.overview.actionSubagent'), () => setSubagentOnly(!subagentOnly)),
            React.createElement('div', { key: 'bytes', 'data-testid': 'sessions-overview-metric-bytes', style: { ...metricCardStyle, cursor: 'default' } },
              React.createElement('span', { style: metricLabelStyle }, translate('sessions.overview.bytes')),
              React.createElement('span', { style: metricValueStyle }, formatBytes(overviewData.loadedBytes)),
              overviewData.missingBytes > 0 ? React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('sessions.overview.bytesPending', { count: overviewData.missingBytes })) : null))
          const chartsNode = React.createElement('div', { 'data-testid': 'sessions-charts', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,360px),1fr))', gap: '16px', marginTop: '16px' } },
            React.createElement('div', { 'data-testid': 'sessions-overview-projects', style: { flex: '1 1 260px', minWidth: 0 } },
              React.createElement('p', { style: { ...hint, margin: '0 0 6px' } }, translate('sessions.overview.projects')),
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' } },
                React.createElement('svg', { viewBox: '0 0 120 120', width: 150, height: 150, role: 'img', 'aria-label': translate('sessions.overview.projects'), 'data-testid': 'sessions-overview-donut', style: { flexShrink: 0 } },
                  React.createElement('circle', { cx: 60, cy: 60, r: 42, fill: 'none', stroke: 'var(--dsw-alias-border-l1)', strokeWidth: 16 }),
                  donutSegments.map((segment) => {
                    const filterKey = overviewFilterKey(segment)
                    const active = segment.actionable && projectFilter !== '' && projectFilter === filterKey
                    const dimmed = segment.actionable && projectFilter !== '' && !active
                    return React.createElement('circle', {
                      key: segment.key === '' ? '__nocwd__' : segment.key,
                      'data-testid': 'sessions-overview-donut-segment-' + (segment.key === '' ? 'nocwd' : segment.key === '__other__' ? 'other' : segment.key),
                      cx: 60, cy: 60, r: 42, fill: 'none',
                      stroke: segment.color,
                      strokeWidth: active ? 19 : 16,
                      strokeDasharray: Math.max(0, segment.length) + ' ' + Math.max(0, DONUT_CIRCUMFERENCE - segment.length),
                      strokeDashoffset: -segment.offset,
                      transform: 'rotate(-90 60 60)',
                      style: { cursor: segment.actionable ? 'pointer' : 'default', opacity: dimmed ? 0.42 : 1, transition: 'opacity 140ms ease, stroke-width 140ms ease' },
                      onClick: segment.actionable ? () => setProjectFilter(projectFilter === filterKey ? '' : filterKey) : undefined,
                    }, React.createElement('title', null, segment.label + ': ' + segment.count))
                  })),
                React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '140px', flex: '1 1 140px' } },
                  donutSegments.map((segment) => {
                    const filterKey = overviewFilterKey(segment)
                    const active = segment.actionable && projectFilter === filterKey
                    const legendChildren = [
                      React.createElement('span', { key: 'dot', style: { width: '9px', height: '9px', ...fullRound('50%'), background: segment.color, flexShrink: 0 } }),
                      React.createElement('span', { key: 'label', style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left' } }, segment.label),
                      React.createElement('span', { key: 'count', style: { color: 'var(--dsw-alias-label-tertiary)', fontVariantNumeric: 'tabular-nums' } }, String(segment.count)),
                    ]
                    return segment.actionable
                      ? React.createElement('button', { key: 'legend-' + (segment.key === '' ? '__nocwd__' : segment.key), type: 'button', 'data-testid': 'sessions-overview-legend-' + (segment.key === '' ? 'nocwd' : segment.key), onClick: () => setProjectFilter(active ? '' : filterKey), title: segment.label, style: { ...chipButton, display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', padding: '3px 8px', borderRadius: '6px', fontWeight: active ? 700 : 400, color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)' } }, legendChildren)
                      : React.createElement('div', { key: 'legend-' + segment.key, style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', padding: '3px 8px', borderRadius: '6px', color: 'var(--dsw-alias-label-secondary)' } }, legendChildren)
                  })))),
            React.createElement('div', { 'data-testid': 'sessions-overview-months', style: { flex: '1 1 240px', minWidth: 0 } },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', margin: '0 0 6px' } },
                React.createElement('p', { style: { ...hint, margin: 0 } }, drilledYear !== null ? translate('sessions.overview.yearTitle', { year: drilledYear }) : translate('sessions.overview.months')),
                drilledYear !== null ? React.createElement('button', { type: 'button', 'data-testid': 'sessions-overview-back', onClick: () => setExpandedYear(null), style: { ...chipButton, fontSize: '12px', padding: '1px 8px', borderRadius: '999px', color: 'var(--dsw-alias-label-secondary)' } }, translate('sessions.overview.back')) : null),
              React.createElement('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '6px', overflowX: 'auto', paddingBottom: '2px' } },
                ...(drilledYear === null ? overviewData.years.map((year) => overviewBar('sessions-overview-year-' + year.year, String(year.year), year.count, year.peak, translate('sessions.overview.expandYear', { year: year.year }) + ' · ' + year.count, () => setExpandedYear(year.year), false, true)) : []),
                ...(drilledYear !== null ? drilledMonths : overviewData.months).map((month) => {
                  const active = monthFilter === month.key
                  return overviewBar('sessions-overview-month-' + month.key, month.key, month.count, month.count, month.key + ': ' + month.count, () => setMonthFilter(active ? '' : month.key), active, false)
                }))))
          return React.createElement('div', { 'data-testid': 'sessions-overview', style: { margin: '0 0 10px', padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '10px', background: 'var(--dsh-svc-surface-bg)' } },
            overviewTitleNode,
            overviewOpen ? metricsNode : null,
            overviewOpen ? chartsNode : null,
            overviewChips.length > 0 ? React.createElement('div', { 'data-testid': 'sessions-overview-chips', style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: overviewOpen ? '8px' : '0' } },
              overviewChips.map((chip) => React.createElement('button', { key: chip.kind, type: 'button', 'data-testid': 'sessions-overview-chip-' + chip.kind, onClick: chip.clear, title: chip.label, style: { ...chipButton, display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', padding: '2px 8px', borderRadius: '999px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } },
                chip.label,
                React.createElement('span', { 'aria-hidden': true, style: { fontSize: '12px', lineHeight: 1 } }, controlGlyph('close')))),
              React.createElement('button', { type: 'button', 'data-testid': 'sessions-overview-chip-clear', onClick: clearOverviewFilters, style: { ...chipButton, fontSize: '12px', padding: '2px 8px', borderRadius: '999px', color: 'var(--dsw-alias-label-secondary)' } }, translate('sessions.overview.chipClear'))) : null)
        }

        // 根节点带 testid（与 remote-quota-card / restart-card / skills-section 一致），
        // 便于真机取证与结构断言定位这一块；此前是唯一没有根 testid 的顶层页块。
        const sectionNode = React.createElement('div', { 'data-testid': 'sessions-section', style: svcCardStyle() },
          // 工具栏位于总览之下：先看全局数字，再选范围 / 排序，最后落到对列表的动作。
          detail === null && filter !== 'deleted' && search.trim() === '' ? renderSessionsOverview() : null,
          React.createElement('div', { 'data-testid': 'sessions-toolbar', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', margin: '0 0 10px' } },
            // 三档范围 = 一个单选分段控件（radiogroup + 漫游 tabIndex；←→↑↓/Home/End 直接切换），
            // 取代三枚各自描边的「按钮」——「三选一」的语义靠轨道与单枚选中段表达。
            React.createElement('div', {
              role: 'radiogroup',
              'aria-label': translate('sessions.filter.label'),
              className: 'dshsvc-seg',
              'data-testid': 'sessions-scope-seg',
              onKeyDown: (event) => {
                const key = event?.key
                if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return
                const items = Array.from(event?.currentTarget?.querySelectorAll?.('[role="radio"]') || [])
                if (items.length === 0) return
                event.preventDefault?.()
                const current = items.indexOf(event.target)
                let next = current
                if (key === 'ArrowRight' || key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length
                else if (key === 'ArrowLeft' || key === 'ArrowUp') next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length
                else if (key === 'Home') next = 0
                else next = items.length - 1
                items[next]?.focus?.()
                const nextKey = SESSION_FILTER_KEYS[next]
                if (nextKey !== undefined && nextKey !== filter) changeFilter(nextKey)
              },
            }, SESSION_FILTER_KEYS.map((key) => React.createElement('button', {
              key, type: 'button', role: 'radio', 'data-testid': 'sessions-filter-' + key,
              'aria-checked': String(filter === key), tabIndex: filter === key ? 0 : -1,
              className: svcButtonClass(),
              onClick: () => changeFilter(key),
            }, translate('sessions.filter.' + key)))),
            React.createElement('select', { 'data-testid': 'sessions-sort', 'aria-label': translate('sessions.sort.label'), style: { ...selectStyle, width: 'auto', minHeight: 'var(--dsh-svc-control-h,36px)', padding: '0 10px', borderRadius: 'var(--dsh-svc-radius-control,8px)', marginInlineStart: 'auto' }, value: sort, onChange: (event) => setSort(event.target.value) },
              React.createElement('option', { value: 'createdDesc' }, translate('sessions.sort.createdDesc')),
              React.createElement('option', { value: 'createdAsc' }, translate('sessions.sort.createdAsc')),
              React.createElement('option', { value: 'title' }, translate('sessions.sort.title')),
              React.createElement('option', { value: 'project' }, translate('sessions.sort.project'))),
            // 「刷新」复用概览/额度的原位反馈钮（在途旋转 + aria-live，连点由 ref 守卫挡住）；
            // v0.36：切换筛选复用已取过的 scope 缓存，只有「刷新」强制重拉当前 scope。
            refreshButtonNode({ testId: 'sessions-refresh', title: translate('sessions.refresh'), ariaLabel: translate('sessions.refresh'), busy: refreshing, className: 'dshsvc-toolbar-refresh', translate, onClick: () => { void refreshList() } }),
            // 批量选择 = 列表的唯一主操作：关 = 低饱和品牌描边（非破坏主操作），开 = 品牌实底。
            detail === null && search.trim() === '' ? React.createElement('button', {
              type: 'button',
              'data-testid': 'sessions-batch-toggle',
              'aria-pressed': String(batchMode),
              'data-variant': batchMode ? 'primary' : 'brandGhost',
              className: svcButtonClass(batchMode ? 'primary' : 'brandGhost'),
            onClick: batchMode ? exitBatchMode : enterBatchMode,
            }, translate(batchMode ? 'sessions.batch.exit' : 'sessions.batch.enter')) : null),
          detail === null && batchMode ? React.createElement('div', { 'data-testid': 'sessions-batch-bar', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', margin: '0 0 10px', padding: '8px 10px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '8px', background: 'var(--dsh-svc-surface-bg)' } },
            React.createElement('button', { type: 'button', 'data-testid': 'sessions-select-all', className: svcButtonClass('row'), disabled: visibleSelectableIds.length === 0 || batchWorking !== '' || deleting || clearing, onClick: toggleSelectAll },
              translate(allVisibleSelected ? 'sessions.batch.clearAll' : unshownSelectableCount > 0 ? 'sessions.batch.selectAllHidden' : 'sessions.batch.selectAll', { count: visibleSelectableIds.length, hidden: unshownSelectableCount })),
            // 收纳：仅在可见子代理 > 0 时出现（隐藏代替禁用，零子代理视图少一个按钮）。
            filter !== 'deleted' && visibleSubagentIds.length > 0 ? React.createElement('button', { type: 'button', 'data-testid': 'sessions-batch-select-subagents', className: svcButtonClass('row'), disabled: batchWorking !== '' || deleting || clearing, onClick: selectSubagents }, translate('sessions.batch.selectSubagents')) : null,
            React.createElement('span', { 'data-testid': 'sessions-selected-count', role: 'status', style: { fontSize: '12px', color: selectedIds.length > 0 ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)', fontWeight: selectedIds.length > 0 ? 600 : 400, marginRight: 'auto' } },
              translate(selectedUnshownCount > 0 ? 'sessions.batch.selectedHidden' : 'sessions.batch.selected', { count: selectedIds.length, hidden: selectedUnshownCount })),
            filter === 'deleted'
              ? React.createElement('button', { type: 'button', 'data-testid': 'sessions-batch-clear', className: svcButtonClass('dangerGhost', 'sm'), ...(batchClearItems.length > 0 ? { style: { fontWeight: 650, background: 'rgba(235, 71, 71, 0.08)' } } : {}), disabled: batchClearItems.length === 0 || batchWorking !== '' || deleting || clearing, onClick: () => void requestBatchClear() }, translate('sessions.batch.clear', { count: batchClearItems.length }))
              : [
                  React.createElement('button', { key: 'export', type: 'button', 'data-testid': 'sessions-batch-export', className: svcButtonClass(batchExportItems.length > 0 ? 'neutral' : 'row', 'sm'), disabled: batchExportItems.length === 0 || batchWorking !== '' || deleting || clearing, onClick: () => void runBatchExport() }, batchWorking === 'export' ? translate('sessions.status.working') : translate('sessions.batch.export', { count: batchExportItems.length })),
                  React.createElement('button', { key: 'archive', type: 'button', 'data-testid': 'sessions-batch-archive', className: svcButtonClass(batchArchiveItems.length > 0 ? 'neutral' : 'row', 'sm'), disabled: batchArchiveItems.length === 0 || batchWorking !== '' || deleting || clearing, onClick: () => void runBatchArchive() }, batchWorking === 'archive' ? translate('sessions.status.working') : translate('sessions.batch.archive', { count: batchArchiveItems.length })),
                  list?.canUnarchive !== false ? React.createElement('button', { key: 'unarchive', type: 'button', 'data-testid': 'sessions-batch-unarchive', className: svcButtonClass(batchUnarchiveItems.length > 0 ? 'neutral' : 'row', 'sm'), disabled: batchUnarchiveItems.length === 0 || batchWorking !== '' || deleting || clearing, onClick: () => void runBatchUnarchive() }, batchWorking === 'unarchive' ? translate('sessions.status.working') : translate('sessions.batch.unarchive', { count: batchUnarchiveItems.length })) : null,
                  list?.canDelete !== false ? React.createElement('button', { key: 'delete', type: 'button', 'data-testid': 'sessions-batch-delete', className: svcButtonClass('dangerGhost', 'sm'), ...(batchDeleteItems.length > 0 ? { style: { fontWeight: 650, background: 'rgba(235, 71, 71, 0.08)' } } : {}), disabled: batchDeleteItems.length === 0 || batchWorking !== '' || deleting || clearing, onClick: () => void requestBatchDelete() }, batchWorking === 'delete-plan' ? translate('sessions.status.working') : translate('sessions.batch.delete', { count: batchDeleteItems.length })) : null,
                ]) : null,
          detail === null && filter !== 'deleted' ? React.createElement('div', { 'data-testid': 'sessions-search-row', style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap' } },
            React.createElement('div', { 'data-testid': 'sessions-search-field', style: { position: 'relative', flex: '1 1 200px', minWidth: '160px', display: 'flex', alignItems: 'center' } },
              React.createElement('span', { style: { position: 'absolute', left: '9px', display: 'flex', alignItems: 'center', pointerEvents: 'none', color: 'var(--dsw-alias-label-tertiary)' } },
                React.createElement('svg', { width: '13', height: '13', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.2', strokeLinecap: 'round', strokeLinejoin: 'round' },
                  React.createElement('circle', { cx: '11', cy: '11', r: '8' }),
                  React.createElement('line', { x1: '21', y1: '21', x2: '16.65', y2: '16.65' }))),
              React.createElement('input', {
                'data-testid': 'sessions-search-input', 'aria-label': translate('sessions.search.placeholder'),
                type: 'text',
                placeholder: translate('sessions.search.placeholder'),
                value: search,
                onChange: (event) => {
                  const next = event.target.value
                  // 同值事件不重跑 effect：此处若清空/作废会永久无结果，先按值守卫。
                  if (next === search) return
                  if (batchMode) exitBatchMode()
                  invalidateSearch(next.trim() !== '')
                  setSearch(next)
                },
                style: Object.assign({}, inputStyle, { paddingLeft: '28px', paddingRight: search !== '' ? '28px' : '10px' }),
              }),
              search !== '' ? React.createElement('button', {
                type: 'button',
                'data-testid': 'sessions-search-clear',
                title: translate('sessions.search.clear'),
                'aria-label': translate('sessions.search.clear'),
                onClick: () => { if (search === '') return; invalidateSearch(); setSearch('') },
                style: { position: 'absolute', right: '7px', width: '18px', height: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, border: 0, ...fullRound('50%'), background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px', lineHeight: 1, cursor: 'pointer' },
              }, controlGlyph('close')) : null),
            filter === 'all' ? React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: '5px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap', userSelect: 'none', cursor: 'pointer' } },
              React.createElement('input', { type: 'checkbox', 'data-testid': 'sessions-search-archived', checked: searchScopeArchived, onChange: (event) => { const next = event.target.checked; if (next === searchScopeArchived) return; invalidateSearch(search.trim() !== ''); setSearchScopeArchived(next) } }),
              translate('sessions.search.archivedOnly')) : null,
            // 仅子代理：与「仅搜归档」同款复选框（收纳：两个「仅…」限定条件归一行、同一控件语言）；
            // 正交于 scope，批量态可用且不退出批量；已删除视图整行隐藏（墓碑记录无该标志）。
            React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: '5px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap', userSelect: 'none', cursor: 'pointer' } },
              React.createElement('input', { type: 'checkbox', 'data-testid': 'sessions-filter-subagent', checked: subagentOnly, onChange: (event) => setSubagentOnly(event.target.checked) }),
              translate('sessions.filter.subagent'))) : null,
          React.createElement('span', { role: 'status', 'aria-live': 'polite', 'data-testid': 'sessions-archive-announcement', style: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' } }, archiveAnnouncement),
          filter === 'deleted' && detail === null ? React.createElement('p', { style: hint }, translate('sessions.deleted.scope')) : null,
          archiveError !== '' ? React.createElement('p', { role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, archiveError + (list?.canUnarchive !== false ? '' : (' · ' + translate('sessions.oneWayHint')))) : null,
          refreshError !== '' ? React.createElement('p', { 'data-testid': 'sessions-refresh-stale', role: 'status', style: { ...hint, color: 'var(--dsw-alias-state-warn-primary)' } }, `${translate('sessions.refreshStale', { time: formatLocalDateTime(listUpdatedAt) || '—' })} · ${refreshError}`) : null,
          exportError !== '' ? React.createElement('p', { role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, exportError) : null,
          archiveProgress !== null ? React.createElement('p', { 'data-testid': 'sessions-archive-progress', role: 'status', 'aria-live': 'polite', style: { ...hint, color: 'var(--dsw-alias-label-secondary)' } }, translate('sessions.archive.progress', { done: archiveProgress.done, total: archiveProgress.total })) : null,
          deleteProgress !== null && deletePlan === null ? React.createElement('p', { 'data-testid': 'sessions-delete-progress', role: 'status', 'aria-live': 'polite', style: { ...hint, color: 'var(--dsw-alias-label-secondary)' } }, translate(deleteProgress.stage === 'prepare' ? 'sessions.delete.progress.prepare' : 'sessions.delete.progress.execute', { done: deleteProgress.done, total: deleteProgress.total })) : null,
          batchResult !== '' ? React.createElement('p', { 'data-testid': 'sessions-batch-result', role: 'status', style: { ...hint, color: 'var(--dsw-alias-label-secondary)' } }, batchResult) : null,
          batchError !== '' ? React.createElement('p', { 'data-testid': 'sessions-batch-error', role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, batchError) : null,
          deleteResults.length > 0 ? React.createElement('div', { 'data-testid': 'sessions-delete-results', role: 'status', 'aria-live': 'polite' },
            React.createElement('p', { 'data-testid': 'sessions-delete-results-summary', style: { ...hint, color: 'var(--dsw-alias-label-secondary)' } }, translate('sessions.delete.results.summary', { done: deleteResults.filter(item => item.ok).length, total: deleteResults.length })),
            deleteResults.filter(item => !item.ok).map(item => React.createElement('p', { key: item.id, 'data-testid': 'sessions-delete-result-' + item.id, style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, translate('sessions.delete.results.failure', { title: item.title || item.id, error: deleteItemError(item.error) })))) : null,
          // 老宿主提示：仅子代理开启但本次列表没有携带任何 subagent 标志 → 不是真的没有
          // 子代理，而是宿主半未升级；明示原因，避免「开了筛选列表空了」的困惑。
          (() => {
            const items = list !== null && Array.isArray(list.items) ? list.items : []
            const legacyHost = subagentOnly && filter !== 'deleted' && items.length > 0 && items.every((item) => item.subagent === undefined)
            return legacyHost ? React.createElement('p', { 'data-testid': 'sessions-subagent-legacy-hint', style: { ...hint, color: 'var(--dsh-svc-warning)' } }, translate('sessions.subagent.hostLegacy')) : null
          })(),
          archiveResults.length > 0 ? React.createElement('div', { 'data-testid': 'sessions-archive-results', role: 'status', 'aria-live': 'polite' },
            React.createElement('p', { style: { ...hint, color: 'var(--dsw-alias-label-secondary)' } }, translate('sessions.archive.results.summary', { done: archiveResults.filter(item => item.archived).length, total: archiveResults.length })),
            archiveResults.filter(item => !item.archived).map(item => React.createElement('p', { key: item.id, style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, translate('sessions.archive.results.failure', { title: item.title || item.id, error: archiveItemError(item.error) })))) : null,
          renderDetail() ?? renderListBody(),
          renderArchiveModal(),
          renderDeleteModal(),
          renderClearModal())
        if (standalone === true) {
          return React.createElement('div', { 'data-dshsvc-root': '', className: 'dshsvc-page' },
            React.createElement(SvcPageHeader, { title: translate('sessions.title') }),
            React.createElement('div', { style: SVC_TAB_PANEL_STYLE }, sectionNode))
        }
        return sectionNode
      }
      return SessionsSection
    }
