    // 「服务概览」主标签页组件（运行状态、版本与更新说明、系统/进程监控、空间/Git/额度/用量/告警卡片、拖拽编排）：
    // 自 ServicePanel 拆出并下沉全部概览局部状态、轮询与图表浮层；切页快照经 overviewStateRef 保留。
    function createOverviewSection({
      ctx, serviceTimer, rpcCall, useTranslation, useElementWidth, useRefreshFeedback,
      featureEnabled, currentUiLocale, formatShortDate, formatClockTime, formatLocalDateTime,
      formatSessionTime, browseTime, refreshButtonNode, refreshCheckGlyph,
      sessionMarkdownText, sessionMarkdownLabels,
      controlGlyph, overviewGlyph, overviewLinkButton,
      cardRowWidths, gridDragProps, releaseDragCapture, deferOverview, overviewFresh,
      configSyncFailures, runtimeHistory, OverviewQuotaSnapshot,
      fetchVersionSnapshot, refreshVersionSnapshot, compareSemver, startRecovery,
      isUpgradeInFlight, setUpgradeInFlight, getRuntimeEnvState,
      canLeaveModelConfig, overviewShortcutsBackend,
      PRIMARY_TAB_LABELS, MAINTENANCE_TAB_LABELS, MAINTENANCE_TAB_FEATURES, CONFIG_TABS,
      OVERVIEW_WIDGET_DEFS, OVERVIEW_WIDGET_IDS, REQUIRED_OVERVIEW_WIDGETS,
      OVERVIEW_SHORTCUT_IDS, defaultOverviewWidgetLayout, normalizeOverviewWidgetLayout,
      writeOverviewWidgetLayout,
    }) {
      const { useState, useEffect, useRef } = React
      // 系统内存与 CPU 共用概览轮询；切换视图不重启采样。
      const OVERVIEW_HEALTH_POLL_MS = 10000
      const runtimeScopeKey = 'dsh-service-runtime-scope'
      const runtimeScopes = ['system', 'process']
      const OVERVIEW_WIDGET_ICONS = {
        status: 'health',
        version: 'tag',
        runtime: 'activity',
        errors: 'alerts',
        usage: 'usage',
        usageTrend: 'trend',
        storage: 'cleanup',
        gitActivity: 'gitCommit',
        quota: 'quota',
        actions: 'zap',
      }
      const DEFAULT_OVERVIEW_SHORTCUTS = ['providers', 'subagent', 'sessions', 'cleanup', 'backup']
      const OVERVIEW_SHORTCUT_ICONS = {
        providers: 'models',
        subagent: 'subagent',
        fallback: 'fallback',
        diagnostics: 'health',
        sessions: 'sessions',
        skills: 'skills',
        backup: 'backup',
        cleanup: 'cleanup',
        restart: 'restart',
        features: 'features',
        notifications: 'notify',
        alerts: 'alerts',
        navOrder: 'navOrder',
      }
      // 「全部项目」视图把宿主的 项目×错误 分桶再合并成同类一行（计数相加、多项目时标注项目数）；
      // 选中具体项目时保持宿主原粒度，「跟随项目筛选」的口径不变。
      const selectOverviewErrors = (list, usageProject) => {
        const rows = (list || [])
          .filter((error) => usageProject === 'all' || error.projectId === usageProject)
        if (usageProject !== 'all') return rows.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
        const merged = new Map()
        for (const error of rows) {
          const count = Math.max(0, Number(error.count) || 0)
          const row = merged.get(error.key)
          if (row === undefined) merged.set(error.key, { ...error, count, projectIds: [error.projectId] })
          else {
            row.count += count
            if (!row.projectIds.includes(error.projectId)) row.projectIds.push(error.projectId)
          }
        }
        return [...merged.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
      }
      const STORAGE_GROWTH_BANDS = [
        { maxMiB: 100, tone: 'success' },
        { maxMiB: 200, tone: 'warning', style: { background: 'rgba(234,179,8,0.18)', color: 'var(--dsh-svc-warning)' } },
        { maxMiB: 500, tone: 'warning' },
      ]
      const storageTrendBadgeStyle = (deltaBytes) => {
        const deltaMiB = deltaBytes / (1024 * 1024)
        const band = STORAGE_GROWTH_BANDS.find(({ maxMiB }) => deltaMiB <= maxMiB)
        return band ? svcBadgeStyle(band.tone, band.style) : svcBadgeStyle('danger')
      }
      const DISK_USAGE_SEGMENTS = [
        { upToPct: 50, color: 'var(--dsh-svc-success)' },
        { upToPct: 75, color: '#eab308' },
        { upToPct: 90, color: 'var(--dsh-svc-warning)' },
        { upToPct: 100, color: 'var(--dsh-svc-danger)' },
      ]
      const diskUsageSegments = (used, total) => {
        if (!(total > 0)) return []
        const usedPct = (used / total) * 100
        const segments = []
        let startPct = 0
        for (const { upToPct, color } of DISK_USAGE_SEGMENTS) {
          if (usedPct <= startPct) break
          const widthPct = Math.round((Math.min(usedPct, upToPct) - startPct) * 100) / 100
          if (widthPct > 0) segments.push({ upToPct, widthPct, color })
          startPct = upToPct
        }
        return segments
      }

      function OverviewSection({
        features, alertPolicy, policyRef, savePolicy,
        overviewStoreRef, overviewNotesRefs, overviewCache, lazyLoads,
        overviewWidgets, setOverviewWidgets, editedOverview, overviewLayoutReady, setOverviewLayoutReady,
        overviewCustomizeOpen, setOverviewCustomizeOpen,
        healthError, setHealthError, setBackupDirIssue,
        diagnostics, diagnosticsFailed, diagnosticsLoadedAt,
        permissions, permissionError, permissionAbnormal, permissionWarning,
        diagnosticDetail,
        backups, backupListReady, backupBusy, backupError, restoreCleanupPending,
        version, setVersion, pluginVersion, setPluginVersion, setVersionCompat,
        updateInfo, setUpdateInfo, installedVersion, runtimeEnv, restartFlowState,
        usage, usageBusy, usageError, usageStale, usageLoadedRef, usageSyncRef, usageProject,
        chineseUnits, formatTokenValue, tokenValue, formatSharePct, formatSize, shareNumber,
        visibleModelTabs, maintenanceTabs,
        setActiveTab, selectMaintenanceTab, setModelsTab, setConfigTab,
        card, hint, row, toggle, sectionTitle,
      }) {
        const translate = useTranslation()
        const { limits, muted, disabled: disabledAlerts } = alertPolicy
        // 面板级响应式状态仓：异步请求即便在原 OverviewSection 卸载后才落地，也能同步写入
        // 共享存储并唤醒当前已挂载的实例，避免切页重挂载后状态与缓存时间戳脱节。
        const overviewStore = overviewStoreRef.current
        const [, setOverviewStoreTick] = useState(0)
        useEffect(() => {
          const onStoreUpdate = () => setOverviewStoreTick((tick) => tick + 1)
          overviewStore.listeners.add(onStoreUpdate)
          return () => { overviewStore.listeners.delete(onStoreUpdate) }
        }, [overviewStore])
        const writeOverviewStore = (key, next) => {
          const prev = overviewStore.values[key]
          const resolved = typeof next === 'function' ? next(prev) : next
          if (Object.is(prev, resolved) && key in overviewStore.values) return resolved
          overviewStore.values[key] = resolved
          for (const listener of overviewStore.listeners) listener(key, resolved)
          return resolved
        }
        const useCachedState = (key, fallback) => {
          if (!(key in overviewStore.values)) {
            overviewStore.values[key] = typeof fallback === 'function' ? fallback() : fallback
          }
          return [overviewStore.values[key], (next) => { writeOverviewStore(key, next) }]
        }
        // 概览宽窄档位由实测宽度驱动：compact ≤440、stack <960、dual 960–1119、wide ≥1120。
        const [overviewRef, overviewWidth] = useElementWidth()
        const overviewTier = overviewWidth >= 1094 ? 'wide' : overviewWidth >= 724 ? 'dual' : overviewWidth > 0 && overviewWidth <= 440 ? 'compact' : 'stack'
        const [health, setHealth] = useCachedState('health', null)
        const [alertsExpanded, setAlertsExpanded] = useState(false)
        const [alertMenuKey, setAlertMenuKey] = useState(null)
        const alertMenuRef = useRef(null)
        useEffect(() => {
          if (alertMenuKey === null || typeof document === 'undefined') return undefined
          const closeOutside = (event) => {
            if (!alertMenuRef.current?.contains(event.target)) setAlertMenuKey(null)
          }
          document.addEventListener('pointerdown', closeOutside, true)
          return () => document.removeEventListener('pointerdown', closeOutside, true)
        }, [alertMenuKey])
        const restoreAlerts = keys => {
          const current = policyRef.current
          const remaining = { ...current.muted }
          for (const key of keys) delete remaining[key]
          savePolicy({ ...current, muted: remaining })
        }
        const [syncFailures, setSyncFailures] = useState(configSyncFailures.getSnapshot())
        useEffect(() => {
          const refresh = () => setSyncFailures(configSyncFailures.getSnapshot())
          const unsubscribe = configSyncFailures.subscribe(refresh)
          refresh()
          return unsubscribe
        }, [])
        // 最近一次 health 响应的落地时刻：运行时长与启动时刻都以它为基准，重渲染不再读
        // Date.now()，否则每次切页/展开都会把启动时间往后推（采样时点才是可信基准）。
        const [healthSampleAt, setHealthSampleAt] = useCachedState('healthSampleAt', null)
        // 概览「持久化会话」按需值：null = 尚未取到/不可用，渲染为「—」。
        const [persistedSessions, setPersistedSessions] = useCachedState('persistedSessions', null)
        const [updateError, setUpdateError] = useCachedState('updateError', null)
        const [updateNetwork, setUpdateNetwork] = useCachedState('updateNetwork', null)
        const [updateRetryUntil, setUpdateRetryUntil] = useCachedState('updateRetryUntil', 0)
        const [retryingUpdate, setRetryingUpdate] = useCachedState('retryingUpdate', false)
        const [retryCooling, setRetryCooling] = useState(() => updateRetryUntil > Date.now())
        useEffect(() => {
          const remaining = updateRetryUntil > 0 ? Math.max(0, updateRetryUntil - Date.now()) : 0
          setRetryCooling(remaining > 0)
          if (remaining <= 0) {
            if (updateRetryUntil > 0) setUpdateRetryUntil(0)
            return undefined
          }
          return serviceTimer.timeout(() => {
            setRetryCooling(false)
            setUpdateRetryUntil(0)
          }, remaining)
        }, [updateRetryUntil])
        const [overviewErrors, setOverviewErrors] = useCachedState('overviewErrors', () => ({ models: [], tools: [] }))
        const [actionsMenuOpen, setActionsMenuOpen] = useState(false)
        const actionsMenuRef = useRef(null)
        useEffect(() => {
          if (!actionsMenuOpen || typeof document === 'undefined') return undefined
          const closeOutside = (event) => {
            if (!actionsMenuRef.current?.contains(event.target)) setActionsMenuOpen(false)
          }
          document.addEventListener('pointerdown', closeOutside, true)
          return () => document.removeEventListener('pointerdown', closeOutside, true)
        }, [actionsMenuOpen])
        const widgetDrag = useRef(null)
        const [widgetDropId, setWidgetDropId] = useState(null)
        const [widgetDragId, setWidgetDragId] = useState(null)
        const [widgetDragOrder, setWidgetDragOrder] = useState(null)
        // 键盘移动卡片后把焦点带到手柄的新位置：卡片节点随顺序重排会被移出再插回，焦点可能丢失。
        // 待回焦的卡片记在 ref 里，由顺序变化后的那次 effect 一次性消费；远端回写再次改变顺序时已清空。
        const gripRefs = useRef({})
        const focusGripId = useRef(null)
        useEffect(() => {
          const id = focusGripId.current
          if (id === null) return
          focusGripId.current = null
          gripRefs.current[id]?.focus?.()
        }, [overviewWidgets.order])
        // 拖拽期间按 Esc 立即取消并还原拖动前顺序。
        useEffect(() => {
          if (widgetDragId === null || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
          const onKeyDown = (e) => {
            if (e.key !== 'Escape' || !widgetDrag.current) return
            e.preventDefault()
            const activeDrag = widgetDrag.current
            widgetDrag.current = null
            releaseDragCapture(activeDrag)
            setWidgetDragId(null)
            setWidgetDropId(null)
            setWidgetDragOrder(null)
          }
          window.addEventListener('keydown', onKeyDown)
          return () => window.removeEventListener('keydown', onKeyDown)
        }, [widgetDragId])
        const [overviewStorage, setOverviewStorage] = useCachedState('overviewStorage', null)
        const [overviewStorageReady, setOverviewStorageReady] = useCachedState('overviewStorageReady', false)
        const [overviewStorageBusy, setOverviewStorageBusy] = useCachedState('overviewStorageBusy', false)
        const [overviewStorageError, setOverviewStorageError] = useCachedState('overviewStorageError', null)
        const [overviewGit, setOverviewGit] = useCachedState('overviewGit', null)
        const [overviewGitReady, setOverviewGitReady] = useCachedState('overviewGitReady', false)
        const [overviewGitBusy, setOverviewGitBusy] = useCachedState('overviewGitBusy', false)
        const [overviewGitError, setOverviewGitError] = useCachedState('overviewGitError', null)
        const [gitYear, setGitYear] = useCachedState('gitYear', () => new Date().getFullYear())
        const [gitSelectedRepo, setGitSelectedRepo] = useCachedState('gitSelectedRepo', null)
        const [gitReposExpanded, setGitReposExpanded] = useState(false)
        // 概览手动刷新反馈（今日用量/走势共享同一数据源，因此共用同一个反馈键）。
        const { run: runRefreshFeedback, phaseOf: refreshPhaseOf, messageOf: refreshMessageOf } = useRefreshFeedback()
        const [upgradeBusy, setUpgradeBusy] = useCachedState('upgradeBusy', false)
        const [desktopUpdateBusy, setDesktopUpdateBusy] = useCachedState('desktopUpdateBusy', false)
        const [upgradeError, setUpgradeError] = useCachedState('upgradeError', null)
        // 疑似手动启动环境的升级两段式：确认后果 → 仍要升级；成功后不自动退出，改示指引。
        const [upgradeManualConfirm, setUpgradeManualConfirm] = useState(false)
        const [upgradeManualPending, setUpgradeManualPending] = useCachedState('upgradeManualPending', false)
        const [modelErrorsOpen, setModelErrorsOpen] = useCachedState('modelErrorsOpen', false)
        const [toolErrorsOpen, setToolErrorsOpen] = useCachedState('toolErrorsOpen', false)
        const kpiUnknown = () => React.createElement('span', { className: 'dshsvc-kpi-unknown' }, '—')
        const kpiMeasure = (number, unit) => React.createElement('span', null, String(number),
          React.createElement('span', { className: 'dshsvc-kpi-unit' }, unit))
        // 概览主数字最多两位小数；进位时提升单位，避免显示 1000K 或 1024 MB。
        const kpiScaled = (value, scales, baseUnit = '') => {
          if (!Number.isFinite(value) || value < 0) return kpiUnknown()
          let scale = 1
          let unit = baseUnit
          let rounded = value
          for (const [next, suffix] of scales) {
            if (rounded < next / scale) break
            scale = next
            unit = suffix
            rounded = Math.round(value / scale * 100) / 100
          }
          return unit ? kpiMeasure(rounded, unit) : String(value)
        }
        const kpiBytes = (bytes) => kpiScaled(bytes, [[1024, ' KB'], [2 ** 20, ' MB'], [2 ** 30, ' GB'], [2 ** 40, ' TB']], ' B')
        const kpiTokens = (value, id) => React.createElement('span', {
          className: 'dshsvc-number-hint', 'data-testid': id,
          title: translate('overview.exactTokens', { value: value.toLocaleString('en-US') }),
        }, kpiScaled(value, chineseUnits ? [[1e3, '千'], [1e4, '万'], [1e8, '亿']] : [[1e3, 'K'], [1e6, 'M'], [1e9, 'B']]))
        // 共用浮层：三处图表提示共享定位/清理/触屏状态机；筛选、年份或页签变化即收起。
        const chartTip = useChartTooltip(`overview|${gitYear}|${gitSelectedRepo || ''}`)
        // 仓库日历横向滚动定位/渐隐。pending 仅在首次打开、切年或切回概览时置真，
        // 数据刷新不抢用户手动滚动的位置。
        const gitScrollRef = useRef(null)
        const gitScrollPendingRef = useRef(true)
        const [gitScrollFade, setGitScrollFade] = useState({ left: false, right: false })
        // 共享图表浮层：内存迷你图与空间卡（磁盘明细/趋势点）各用一份状态，
        // 切页/刷新时按 resetKey 自动收起，不再各写 fixed 定位与 document 清理。
        const [runtimeScope, setRuntimeScope] = useState(() => {
          try { return localStorage.getItem(runtimeScopeKey) === 'process' ? 'process' : 'system' } catch { return 'system' }
        })
        const selectRuntimeScope = scope => {
          setRuntimeScope(scope)
          try { localStorage.setItem(runtimeScopeKey, scope) } catch (_) {}
        }
        const healthKey = JSON.stringify([limits, features.modelUsage, features.backupMaintenance, features.skillManager, features.subagentRoute, features.quotaLookup])
        const rssChartTip = useChartTooltip(`overview-rss|${runtimeScope}`)
        const storageChartTip = useChartTooltip(`overview-storage|${overviewStorage?.latest?.scannedAt || ''}`)
        useEffect(() => {
          if (!overviewCustomizeOpen) {
            const activeDrag = widgetDrag.current
            widgetDrag.current = null
            releaseDragCapture(activeDrag)
            setWidgetDragId(null)
            setWidgetDropId(null)
            setWidgetDragOrder(null)
          }
        }, [overviewCustomizeOpen])
        useEffect(() => () => {
          const activeDrag = widgetDrag.current
          widgetDrag.current = null
          releaseDragCapture(activeDrag)
        }, [])
        // 「本次更新内容」：GitHub 的 release 页面对 iframe 一律 `x-frame-options: deny`，
        // 官方右栏浏览器 tab 载不出来；正文由宿主取回、客户端就地渲染。两个版本面共用一条
        // 状态机：`variant='current'`（版本号后的常驻入口，读当前这一版）与 `variant='latest'`
        // （有新版本时点状态文本，读可升级到的那一版）。按 `kind@variant` 分槽存快照，
        // 状态机 loading/ready/error 由 notesState 三态表达（loading 只在请求飞行中）。
        const notesCacheRef = overviewNotesRefs.cache
        // 两个端点各自的能力事实：浏览器半刷新即换、宿主半要重启才换，升级落地未重启的窗口里
        // 新端点必然缺席。分开记，才不至于因为「新版正文读不到」把**本来能用的**当前版入口
        // 一起收掉——旧宿主（连 release-notes 都没有）则两个都缺席，入口与状态文本一并降级。
        const notesHostUnsupportedRef = overviewNotesRefs.hostUnsupported
        const latestNotesHostUnsupportedRef = overviewNotesRefs.latestHostUnsupported
        const [notesState, setNotesState] = useState({ kind: null, variant: null, phase: 'idle', value: null, error: null })
        const [releaseHistory, setReleaseHistory] = useCachedState('releaseHistory', () => ({}))
        const [selectedRelease, setSelectedRelease] = useState(null)
        // 请求序号：收起（含外点关闭）与换行都 +1，让在飞的旧响应落地时自我作废——
        // 否则「关掉面板后才回来的 release 正文」会把面板又点亮，看起来像关不掉。
        const notesRequestRef = useRef(0)
        // 面板正文节点：外点判定要能区分「点面板内部」与「点面板外」——面板是行内展开，
        // 真实 DOM 里本就在版本卡子树内，这一层是元素级兜底（不依赖 closest 的实现）。
        const notesPanelRef = useRef(null)
        // 概览是唯一展示版本与更新状态的面板页；其它页首次打开不查询这两个接口。
        useEffect(() => {
          if (lazyLoads.current.version) return undefined
          lazyLoads.current.version = true
          let active = true
          let settled = false
          fetchVersionSnapshot().then((res) => {
            settled = true
            if (!active) return
            if (res && res.ok) {
              setVersion(res.value.current)
              setPluginVersion(res.value.pluginVersion || null)
              if (res.value.compat && typeof res.value.compat === 'object') setVersionCompat(res.value.compat)
            }
          }).catch(() => { settled = true })
          return () => {
            active = false
            if (!settled) lazyLoads.current.version = false
          }
        }, [])
        // 更新快照的统一落库口径：失败只置错误文案，成功同时清掉旧的错误态。
        const applyUpdateResult = (res) => {
          const nextNetwork = res?.value?.updateNetwork ?? res?.updateNetwork ?? null
          setUpdateNetwork(nextNetwork)
          const retryAfterMs = Number(nextNetwork?.retryAfterMs) || 0
          setUpdateRetryUntil(retryAfterMs > 0 ? Date.now() + retryAfterMs : 0)
          if (!res || res.ok === false) { setUpdateError(translate('update.unavailable')); return }
          setUpdateInfo(res.value)
          setUpdateError(null)
        }
        const retryUpdate = async () => {
          if (retryingUpdate || retryCooling) return
          setRetryingUpdate(true)
          try {
            applyUpdateResult(await rpcCall('check-update', { retry: true, networkThreshold: limits.network }))
          } catch (_) {
            setUpdateError(translate('update.unavailable'))
          } finally {
            setRetryingUpdate(false)
          }
        }
        useEffect(() => {
          if (lazyLoads.current.update) return undefined
          lazyLoads.current.update = true
          let active = true
          let settled = false
          rpcCall('check-update', limits.network === 2 ? {} : { networkThreshold: limits.network }).then((res) => {
            settled = true
            if (!active) return
            applyUpdateResult(res)
          }).catch(() => {
            settled = true
            if (active) setUpdateError(translate('update.unavailable'))
          })
          return () => {
            active = false
            if (!settled) lazyLoads.current.update = false
          }
        }, [])
        // 升级落地后宿主已作废其更新缓存，这里再取一次：让「已安装 X，重启后生效」立刻
        // 取代升级按钮，且概览不再误报「检测到新版本可用」。
        const refreshUpdate = async () => {
          const res = await rpcCall('check-update', limits.network === 2 ? {} : { networkThreshold: limits.network }).catch(() => null)
          if (res) applyUpdateResult(res)
        }
        // 「本次更新内容」的展开/收起：点开即取（宿主侧按 kind+版本缓存，重复点开只回缓存），
        // 面板内缓存到模块级 ref，同一 kind 不因收起再展开而重发请求。收起不清缓存，
        // 只切 kind（展开另一行）时覆盖显示槽。
        // 宿主半与客户端半同包发布，但浏览器半刷新即换、宿主半要重启才换：升级落地未重启
        // 那段窗口里 release-notes 会回 unknown-endpoint。与其每次点开都报错，不如认下
        // 「这个宿主还不支持」并把入口整体收起（与其它「旧宿主缺字段静默降级」同规）。
        const notesErrorCode = (error) => (error === 'release-not-found' ? 'release-not-found' : 'release-unavailable')
        const notesSlot = (kind, variant) => `${kind}@${variant}`
        // 客户端仍只送闭集字段（kind、variant），版本号一律宿主侧解析：`current` 走当前版本，
        // `latest` 走该 kind 的可用新版本——两条线都不接受浏览器送来的版本串或 URL（安全教义）。
        const loadNotes = async (kind, variant) => {
          const token = (notesRequestRef.current += 1)
          const stale = () => notesRequestRef.current !== token
          setNotesState({ kind, variant, phase: 'loading', value: null, error: null })
          let res = null
          try {
            res = await rpcCall(variant === 'latest' ? 'release-notes-latest' : 'release-notes', { kind })
          } catch (_) {
            res = null
          }
          if (res && res.ok !== false && res.value) {
            // 缓存先落、UI 后落：用户在飞行中收起时不该点亮面板，但拿到的正文仍值得留着——
            // 再展开直接命中缓存，不为一次外点关闭白扔一条已成功的请求。
            notesCacheRef.current[notesSlot(kind, variant)] = res.value
            if (stale()) return
            setNotesState({ kind, variant, phase: 'ready', value: res.value, error: null })
            return
          }
          if (stale()) return
          if (res?.error === 'unknown-endpoint') {
            // 「这个宿主还不支持」是环境事实，与面板是否还被看着无关，照记不误。
            // 按 variant 分别记：升级落地未重启时旧宿主缺的是 release-notes-latest，
            // 当前版入口不该被它连坐。
            if (variant === 'latest') latestNotesHostUnsupportedRef.current = true
            else notesHostUnsupportedRef.current = true
            setNotesState({ kind: null, variant: null, phase: 'idle', value: null, error: null })
            return
          }
          // `release-not-found` 不是故障而是上游发布时序：DSH 先发 npm、release 稍后补（实测最长
          // 95 分钟），这段窗口里 check-update 已经报「有新版本」而正文必然 404。落**待定态**：
          // 中性文案 + 重试按钮，不当错误渲染；宿主侧对 404 也不缓存，Release 一上线重试即得。
          const code = notesErrorCode(res?.error)
          setNotesState({ kind, variant, phase: code === 'release-not-found' ? 'pending' : 'error', value: null, error: code })
        }
        // 面板收起（含点击面板外、Esc）：在飞的响应一并作废，避免关掉后又被旧响应点亮。
        // 缓存保留——再展开直接命中缓存，不重发请求。
        const collapseNotes = () => {
          notesRequestRef.current += 1
          setNotesState({ kind: null, variant: null, phase: 'idle', value: null, error: null })
        }
        const loadHistory = async (kind) => {
          const store = value => setReleaseHistory(prev => ({ ...prev, [kind]: value }))
          store('loading')
          try {
            const res = await rpcCall('release-history', { kind })
            if (res?.error === 'unknown-endpoint') return store('unsupported')
            store(res?.ok && Array.isArray(res.value) ? res.value : 'error')
          } catch (_) { store('error') }
        }
        const toggleNotes = async (kind, variant) => {
          if (notesHostUnsupportedRef.current === true) return
          const current = notesState.kind === kind && notesState.variant === variant ? notesState : null
          // 「已就绪」与「读取中」再点是收起；待定态再点是重试（内容还没拿到，收起没有意义）。
          if (current !== null && (current.phase === 'ready' || current.phase === 'loading')) {
            collapseNotes()
            return
          }
          setSelectedRelease(null)
          // 列表与单版正文独立加载，旧宿主或列表失败时仍能查看原入口的正文。
          if (!releaseHistory[kind] || releaseHistory[kind] === 'error') loadHistory(kind)
          const cached = notesCacheRef.current[notesSlot(kind, variant)]
          if (cached !== undefined) {
            notesRequestRef.current += 1
            setNotesState({ kind, variant, phase: 'ready', value: cached, error: null })
            return
          }
          await loadNotes(kind, variant)
        }
        // 面板展开期间：点击版本卡之外任意位置（pointerdown）或按 Esc 即收起。
        // 内点判定**收在版本卡整棵子树上**，不是「只要落在面板节点上」——版本卡里还有另一行
        // 入口与升级按钮，点到它们面板不该自己关了（否则「切到 DSH 行」这类操作会被
        // 自己的外点逻辑搅乱）。面板节点再做一层 ref.contains 元素级兜底。
        // 监听随展开/收起精确挂卸（依赖 [notesOpen]），收起后不留常驻 document 监听。
        const notesOpen = notesState.kind !== null && notesState.phase !== 'idle'
        useEffect(() => {
          if (!notesOpen || typeof document === 'undefined') return undefined
          const onPointerDown = (event) => {
            const target = event?.target
            if (target != null && typeof target.closest === 'function') {
              try {
                if (target.closest('[data-testid="version-card"]') !== null) return
              } catch (_) {}
            }
            const panel = notesPanelRef.current
            if (panel != null && typeof panel.contains === 'function') {
              try { if (panel.contains(target)) return } catch (_) {}
            }
            collapseNotes()
          }
          const onKeyDown = (event) => {
            if (event?.key === 'Escape') collapseNotes()
          }
          document.addEventListener('pointerdown', onPointerDown)
          document.addEventListener('keydown', onKeyDown)
          return () => {
            document.removeEventListener('pointerdown', onPointerDown)
            document.removeEventListener('keydown', onKeyDown)
          }
        }, [notesOpen])
        // 概览只读错误摘要（usage-errors），不拉统计全量、不触发 usage-refresh；旧宿主没有该端点时
        // 回退到只读 usage 缓存（仍不折叠），避免丢失概览最近 48 小时报错区。
        useEffect(() => {
          if (!featureEnabled('modelUsage')) {
            overviewCache.current.errors = null
            setOverviewErrors((current) => current.models.length === 0 && current.tools.length === 0 ? current : { models: [], tools: [] })
            return () => {}
          }
          let active = true
          if (overviewFresh(overviewCache.current.errors)) return
          const apply = (value) => {
            overviewCache.current.errors = Date.now()
            setOverviewErrors({
              models: Array.isArray(value?.errors?.models) ? value.errors.models : [],
              tools: Array.isArray(value?.errors?.tools) ? value.errors.tools : [],
            })
          }
          const load = async () => {
            const res = await rpcCall('usage-errors', {}).catch(() => null)
            if (!active) return
            if (res?.ok === false && res.error === 'unknown-endpoint') {
              const cached = await rpcCall('usage', {}).catch(() => null)
              if (active && cached && cached.ok !== false) apply(cached.value)
              return
            }
            if (res && res.ok !== false) apply(res.value)
          }
          void load()
          return () => { active = false }
        }, [features.modelUsage])
        // 运行状况卡按 OVERVIEW_HEALTH_POLL_MS 轮询内存态；页面在后台/隐藏时完全不发请求，
        // 回到前台立即补一次（不等下一个周期），避免为一个数字常驻轮询。
        //
        // 单飞 + 单 timer：请求在飞时再触发可见性边沿不再并发第二次（否则两个响应各自
        // 排一条轮询链，切几次后台就叠出几条）；隐藏时直接摘掉链，恢复可见才重新起。
        useEffect(() => {
          let active = true
          let cancelNext = null
          let inflight = false
          const pageVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
          const clearTimer = () => {
            if (typeof cancelNext === 'function') cancelNext()
            cancelNext = null
          }
          const schedule = () => {
            clearTimer()
            if (!active || !pageVisible() || !overviewWidgets.enabled.runtime) return
            cancelNext = serviceTimer.timeout(() => {
              cancelNext = null
              void poll()
            }, OVERVIEW_HEALTH_POLL_MS)
          }
          const poll = async (enter = false) => {
            if (!active) return
            clearTimer()
            // 隐藏期间不实拉、也不留空转定时器；恢复可见由 visibilitychange 立即补一次。
            if (!pageVisible()) return
            // 单飞：在飞请求已经覆盖这一时刻，不并发第二条请求/第二条链。
            if (inflight) return
            inflight = true
            const cache = overviewCache.current
            // 首次完整检查兼作采样基线。TTL 仅在进入/恢复时检查，不由周期定时器续期。
            const full = enter && (cache.healthKey !== healthKey || !overviewFresh(cache.health))
            try {
              const key = full ? healthKey : 'runtime'
              if (cache.pendingHealth?.key !== key) {
                const promise = rpcCall('health', { system: true, includeProcess: true, ...(full ? { alertLimits: limits } : { mode: 'runtime' }) }).finally(() => {
                  if (cache.pendingHealth?.promise === promise) cache.pendingHealth = null
                })
                cache.pendingHealth = { key, promise }
              }
              const res = await cache.pendingHealth.promise
              if (!active) return
              if (!res || res.ok === false) throw new Error(res && res.error ? res.error : 'health failed')
              const sampledAt = Date.now()
              for (const [history, value] of [
                [runtimeHistory.system.memory, res.value?.system?.usedBytes],
                [runtimeHistory.system.performance, res.value?.system?.cpuPercent],
                [runtimeHistory.process.memory, res.value?.rssBytes],
                [runtimeHistory.process.performance, res.value?.cpuPercent],
              ]) {
                if (!Number.isFinite(value) || value < 0) continue
                history.push({ at: sampledAt, value })
                if (history.length > 30) history.shift()
              }
              if (full) {
                cache.health = sampledAt
                cache.healthKey = healthKey
                setHealthSampleAt(sampledAt)
              }
              setHealth(old => { const next = { ...(full ? { ...res.value, dshHomeBytes: old?.dshHomeBytes ?? null } : { ...old, ...res.value }), sampledAt }; setBackupDirIssue(Boolean(next?.backupDirectoryIssue)); return next })
              if (full || cache.healthKey === healthKey) setHealthError(null)
            } catch (_) {
              if (active) setHealthError(translate('health.error'))
            } finally {
              inflight = false
              // 请求落地时页面可能已隐藏：隐藏就停链，别把定时器带进后台。
              if (active) schedule()
            }
          }
          const onVisibilityChange = () => {
            if (!active) return
            if (!pageVisible()) {
              clearTimer()
              return
            }
            if (inflight) return
            void poll(true)
          }
          void poll(true)
          if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibilityChange)
          }
          return () => {
            active = false
            clearTimer()
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibilityChange)
            }
          }
        }, [healthKey, overviewWidgets.enabled.runtime])
        // 会话枚举不参与采样。快速切回复用成功结果或在途请求。
        useEffect(() => {
          const cache = overviewCache.current
          let active = true
          const cancel = deferOverview(600, async () => {
            if (overviewFresh(cache.sessions)) return
            cache.countPending ??= rpcCall('sessions-count', {}).catch(() => null).finally(() => { cache.countPending = null })
            const res = await cache.countPending
            if (!active) return
            const value = res?.ok ? res.value : null
            if (value && value.available !== false && Number.isFinite(Number(value.persisted))) {
              cache.sessions = Date.now()
              setPersistedSessions(Number(value.persisted))
            } else setPersistedSessions(null)
          })
          return () => { active = false; cancel() }
        }, [])
        // 概览自选「空间占用概览」卡：仅读已保存的扫描历史（cleanup-history），绝不触发磁盘扫描。
        const reloadOverviewStorage = async () => {
          if (!featureEnabled('spaceCleanup')) return { ok: false }
          if (overviewCache.current.storageBusy) return { ok: false, skipped: true }
          overviewCache.current.storageBusy = true
          const requestId = (overviewCache.current.storageRequestId = (overviewCache.current.storageRequestId || 0) + 1)
          setOverviewStorageBusy(true)
          setOverviewStorageError(null)
          try {
            const res = await rpcCall('cleanup-history', {})
            if (overviewCache.current.storageRequestId !== requestId) return { ok: false, skipped: true }
            if (res && res.ok !== false && res.value) {
              overviewCache.current.storage = Date.now()
              setOverviewStorage(res.value)
              setOverviewStorageReady(true)
              return { ok: true }
            } else {
              setOverviewStorageReady(true)
              setOverviewStorageError(translate('overview.widgetLoadFailed'))
              return { ok: false, message: translate('overview.widgetLoadFailed') }
            }
          } catch (_) {
            if (overviewCache.current.storageRequestId !== requestId) return { ok: false, skipped: true }
            setOverviewStorageReady(true)
            setOverviewStorageError(translate('overview.widgetLoadFailed'))
            return { ok: false, message: translate('overview.widgetLoadFailed') }
          } finally {
            overviewCache.current.storageBusy = false
            if (overviewCache.current.storageRequestId === requestId) setOverviewStorageBusy(false)
          }
        }
        useEffect(() => {
          if (!overviewLayoutReady || overviewWidgets.enabled.storage !== true || !featureEnabled('spaceCleanup')) return () => {}
          return deferOverview(2200, () => {
            if (!overviewFresh(overviewCache.current.storage)) void reloadOverviewStorage()
          })
        }, [overviewLayoutReady, overviewWidgets.enabled.storage, features.spaceCleanup])
        // 概览自选「仓库提交活跃度」卡：仅开启并在概览页时读取宿主工作区 Git 提交统计。
        const reloadOverviewGit = async (force = false, targetYear = gitYear, isCurrent = () => true) => {
          const requestId = (overviewCache.current.gitRequestId = (overviewCache.current.gitRequestId || 0) + 1)
          setOverviewGitBusy(true)
          setOverviewGitError(null)
          try {
            const res = await rpcCall('git-activity', {
              force: force === true,
              year: targetYear,
              timezoneOffsetMinutes: new Date().getTimezoneOffset(),
            })
            if (overviewCache.current.gitRequestId !== requestId || !isCurrent()) return { ok: false, skipped: true }
            if (res && res.ok !== false && res.value && res.value.year === targetYear) {
              setOverviewGit(res.value)
              setOverviewGitReady(true)
              return { ok: true }
            } else {
              setOverviewGitReady(true)
              setOverviewGitError(translate('overview.widgetLoadFailed'))
              return { ok: false, message: translate('overview.widgetLoadFailed') }
            }
          } catch (_) {
            if (overviewCache.current.gitRequestId !== requestId || !isCurrent()) return { ok: false, skipped: true }
            setOverviewGitReady(true)
            setOverviewGitError(translate('overview.widgetLoadFailed'))
            return { ok: false, message: translate('overview.widgetLoadFailed') }
          } finally {
            if (overviewCache.current.gitRequestId === requestId) setOverviewGitBusy(false)
          }
        }
        useEffect(() => {
          if (!overviewLayoutReady || overviewWidgets.enabled.gitActivity !== true || !featureEnabled('gitActivity')) return () => {}
          let active = true
          const load = () => {
            if (active) void reloadOverviewGit(false, gitYear, () => active)
          }
          const changedYear = overviewCache.current.year != null && overviewCache.current.year !== gitYear
          overviewCache.current.year = gitYear
          const cancel = deferOverview(2500, load, changedYear)
          return () => { active = false; cancel() }
        }, [overviewLayoutReady, overviewWidgets.enabled.gitActivity, features.gitActivity, gitYear])
        useEffect(() => {
          if (overviewWidgets.enabled.gitActivity !== true || features.gitActivity === false) chartTip.hide()
        }, [overviewWidgets.enabled.gitActivity, features.gitActivity])

        const updateGitScrollFade = (node) => {
          if (!node) return
          let left = false
          let right = false
          try {
            const scrollLeft = Number(node.scrollLeft) || 0
            const scrollWidth = Number(node.scrollWidth) || 0
            const clientWidth = Number(node.clientWidth) || 0
            const max = Math.max(0, scrollWidth - clientWidth)
            // 优先按真实可交互日期格判断方向：未来/年外占位格不可见，不能因此显示右侧渐隐。
            const cells = typeof node.querySelectorAll === 'function' ? node.querySelectorAll('[data-testid^="overview-git-cell-"]') : null
            const firstCell = cells && cells.length > 0 ? cells[0] : null
            const lastCell = cells && cells.length > 0 ? cells[cells.length - 1] : null
            const nodeRect = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null
            if (firstCell && lastCell && nodeRect
              && typeof firstCell.getBoundingClientRect === 'function' && typeof lastCell.getBoundingClientRect === 'function'
              && typeof nodeRect.left === 'number' && typeof nodeRect.right === 'number') {
              const firstRect = firstCell.getBoundingClientRect()
              const lastRect = lastCell.getBoundingClientRect()
              left = typeof firstRect.left === 'number' && firstRect.left < nodeRect.left - 1
              right = typeof lastRect.right === 'number' && lastRect.right > nodeRect.right + 1
            } else {
              left = max > 1 && scrollLeft > 1
              right = max > 1 && scrollLeft < max - 1
            }
          } catch (_) {}
          setGitScrollFade((current) => (current.left === left && current.right === right ? current : { left, right }))
        }
        const positionGitScroll = (node, year) => {
          if (!node) return
          try {
            const now = new Date()
            const currentYear = now.getFullYear()
            if (year === currentYear) {
              const pad = (value) => String(value).padStart(2, '0')
              const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
              let cell = null
              if (typeof node.querySelector === 'function') {
                try { cell = node.querySelector(`[data-testid="overview-git-cell-${todayKey}"]`) } catch (_) {}
              }
              if (cell && typeof cell.getBoundingClientRect === 'function' && typeof node.getBoundingClientRect === 'function') {
                const scrollRect = node.getBoundingClientRect()
                const cellRect = cell.getBoundingClientRect()
                const delta = cellRect.right - (scrollRect.right - 4)
                if (Number.isFinite(delta)) node.scrollLeft = Math.max(0, (Number(node.scrollLeft) || 0) + delta)
              } else if (Number.isFinite(Number(node.scrollWidth)) && Number.isFinite(Number(node.clientWidth))) {
                node.scrollLeft = Math.max(0, Number(node.scrollWidth) - Number(node.clientWidth))
              }
            } else {
              node.scrollLeft = 0
            }
          } catch (_) {}
          updateGitScrollFade(node)
        }
        const handleGitScroll = (event) => {
          updateGitScrollFade(event && event.currentTarget ? event.currentTarget : gitScrollRef.current)
        }
        useEffect(() => {
          const active = overviewWidgets.enabled.gitActivity === true && features.gitActivity !== false
          if (active) gitScrollPendingRef.current = true
        }, [overviewWidgets.enabled.gitActivity, features.gitActivity, gitYear])
        useEffect(() => {
          const node = gitScrollRef.current
          if (!node) return undefined
          if (gitScrollPendingRef.current) {
            gitScrollPendingRef.current = false
            positionGitScroll(node, gitYear)
          } else {
            updateGitScrollFade(node)
          }
          const onResize = () => updateGitScrollFade(gitScrollRef.current)
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('resize', onResize)
            return () => window.removeEventListener('resize', onResize)
          }
          return undefined
        }, [overviewGit, overviewGitReady, gitYear, overviewWidgets.enabled.gitActivity, features.gitActivity])

        // 宿主返回的稳定失败码 → 词典文案；未知错误详情（如 dsh-failed: …）透出原文。
        const UPGRADE_FAILURES = {
          'active-work': 'update.guardActiveWork',
          'link-install': 'update.guardLinkInstall',
          'file-install': 'update.guardFileInstall',
          'no-newer-version': 'update.guardNoNewer',
          'no-profile-found': 'update.guardNoProfile',
          'ambiguous-profile': 'update.guardAmbiguous',
          'upgrade-stale': 'update.guardStale',
          'upgrade-timeout': 'update.guardTimeout',
          'installed-version-unreadable': 'update.guardUnreadable',
          'pnpm-missing': 'update.failPnpmMissing',
          'transient-network': 'update.failNetwork',
          'fetch-timeout': 'update.failFetchTimeout',
          'release-age-violation': 'update.failReleaseAge',
          'hoist-pattern-diff': 'update.failHoist',
          'adding-to-root': 'update.failAddingToRoot',
          'not-a-workspace': 'update.failNotWorkspace',
          'ignored-builds': 'update.failIgnoredBuilds',
          // 桌面端不走命令行升级：客户端优先弹官方确认窗口（见 openDesktopUpdate），这里是兜底文案。
          'desktop-managed-upgrade': 'update.desktopManagedUpgrade',
        }
        const openDesktopUpdate = async () => {
          if (desktopUpdateBusy || isUpgradeInFlight()) return
          setDesktopUpdateBusy(true)
          try {
            const face = officialUpdateFace(ctx)
            // 确认窗口渲染在插件管理页内：先把本插件详情切到前台，也就是官方升级按钮所在页面。
            ctx.get('pluginNavigation')?.openBundle?.(PLUGIN_PACKAGE)
            if (!face) return
            const store = face.hooks?.pluginManager ?? face.pluginManager
            face.ensureVersions(PLUGIN_PACKAGE)
            let check = await waitForVersionList(serviceTimer, store, PLUGIN_PACKAGE, 10000)
            const isUpdate = (value) => value !== undefined && compareSemver(value, check.list.installed) === 1
            if (!isUpdate(officialUpdateTarget(check.list))) {
              face.checkVersions(PLUGIN_PACKAGE)
              check = await waitForVersionList(serviceTimer, store, PLUGIN_PACKAGE, 10000)
            }
            const target = officialUpdateTarget(check.list)
            if (isUpdate(target)) face.openUpdate(PLUGIN_PACKAGE, target)
            // 没有可更新目标时停在详情页：不兼容、已最新或检查失败由官方页面说明并提供重试。
          } catch (_) {
            // 版本检查超时或失败：同样停在详情页，由官方页面展示原因。
          } finally {
            setDesktopUpdateBusy(false)
          }
        }
        const upgradePlugin = async () => {
          if (isUpgradeInFlight()) return
          setUpgradeInFlight(true)
          try {
            // check-update 先于 version 返回时按钮可能先出现：env 未知就等共享快照落地再判。
            let env = runtimeEnv
            if (env === null) {
              await fetchVersionSnapshot()
              env = getRuntimeEnvState()
            }
            // 疑似终端手动启动：升级成功不会自动重启，先两段式确认后果再动手（安全教义）。
            if (!upgradeManualConfirm && env !== null && env.manualStartLikely === true) {
              setUpgradeError(null)
              setUpgradeManualConfirm(true)
              return
            }
            setUpgradeManualConfirm(false)
            setUpgradeBusy(true)
            setUpgradeError(null)
            const versionRes = await fetchVersionSnapshot()
            const previousInstanceId = versionRes && versionRes.ok ? versionRes.value.instanceId : undefined
            const res = await rpcCall('upgrade', {})
            if (!res || res.ok === false) {
              const code = res && typeof res.error === 'string' ? res.error.trim() : ''
              const mapped = typeof code === 'string' && code.length > 0 ? UPGRADE_FAILURES[code] : undefined
              // 已知失败码走双语词典；其余（如 npm-failed: …、dsh-failed: …）随通用文案透出宿主错误详情。
              if (mapped !== undefined) {
                setUpgradeError(translate(mapped))
              } else {
                setUpgradeError(translate('update.upgradeErrorDetail', { detail: code || 'upgrade failed' }))
              }
              return
            }
            if (res.value && res.value.requiresManualRestart === true) {
              // 宿主保持运行（没有 exit，就不会有新实例）：不启动恢复轮询，改示手动重启指引。
              setUpgradeManualPending(true)
            } else if (typeof previousInstanceId === 'string' && previousInstanceId.length > 0) {
              startRecovery(previousInstanceId).catch(() => {})
            }
            // 升级已落地：重取版本与更新快照，让「已安装 X，重启后生效」立刻取代升级按钮。
            // 组件重挂载或刷新页面后同样由这两个事实推导出来，不依赖本次点击留下的状态。
            refreshVersionSnapshot().catch(() => {})
            refreshUpdate().catch(() => {})
          } catch (err) {
            const detail = err instanceof Error && typeof err.message === 'string' && err.message !== 'upgrade failed' ? err.message.trim() : ''
            console.error('dsh-service: upgrade failed', detail || err)
            setUpgradeError(detail ? translate('update.upgradeErrorDetail', { detail }) : translate('update.upgradeError'))
          } finally {
            setUpgradeInFlight(false)
            setUpgradeBusy(false)
          }
        }

        // 运行时长分段：≥24h 用天/小时/分钟，<24h 省天，<1h 用分钟/秒。
        // 返回 [unit, value] 列表，渲染时数字与单位分开（数字强调、单位较小）。
        const formatUptimeParts = (seconds) => {
          const total = Math.max(0, Math.floor(Number(seconds) || 0))
          if (total >= 86400) {
            return [
              ['day', Math.floor(total / 86400)],
              ['hour', Math.floor((total % 86400) / 3600)],
              ['minute', Math.floor((total % 3600) / 60)],
            ]
          }
          if (total >= 3600) {
            return [
              ['hour', Math.floor(total / 3600)],
              ['minute', Math.floor((total % 3600) / 60)],
            ]
          }
          return [
            ['minute', Math.floor(total / 60)],
            ['second', total % 60],
          ]
        }
        // 秒级本地时钟：供悬停信息（启动时刻、采样起止）用，不参与主视觉。
        const formatClockSeconds = (timestamp) => {
          const date = new Date(timestamp)
          if (!Number.isFinite(date.getTime())) return ''
          const pad = (value) => String(value).padStart(2, '0')
          return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
        }
        const formatBytes = (bytes) => {
          const mb = Number(bytes) / (1024 * 1024)
          return (Math.round(mb * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' MB'
        }
        // 概览内存卡专用：≥1024 MB 改用 GB，避免 1,536 MB 这类长数字；其余体积口径不动。
        const formatMemorySize = (bytes) => {
          const value = Number(bytes)
          if (!Number.isFinite(value) || value < 0) return '—'
          if (value >= 1024 * 1024 * 1024) {
            const gb = value / (1024 * 1024 * 1024)
            return (Math.round(gb * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' GB'
          }
          return formatBytes(value)
        }
        const formatMemoryChange = (delta) => {
          const value = Number(delta)
          if (!Number.isFinite(value) || value === 0) return formatMemorySize(0)
          return `${value > 0 ? '+' : '-'}${formatMemorySize(Math.abs(value))}`
        }
          const modelErrors = selectOverviewErrors(overviewErrors.models, usageProject)
          const toolErrors = selectOverviewErrors(overviewErrors.tools, usageProject)
          const modelErrorHits = modelErrors.reduce((sum, entry) => sum + Math.max(0, Number(entry.count) || 0), 0)
          const toolErrorHits = toolErrors.reduce((sum, entry) => sum + Math.max(0, Number(entry.count) || 0), 0)
          const totalErrorHits = modelErrorHits + toolErrorHits
          const navigationLocked = overviewCustomizeOpen || widgetDragId !== null
          const navigationProps = (onClick) => navigationLocked
            ? { disabled: true, 'data-nav-locked': '' }
            : { onClick }
          const jumpToMaintenance = (subId) => {
            if (!canLeaveModelConfig()) return
            selectMaintenanceTab(subId)
            setActiveTab('maintenance')
          }
          const errorList = (kind, errors) => {
            const maxCount = Math.max(1, ...errors.map((entry) => Math.max(0, Number(entry.count) || 0)))
            const accent = kind === 'model' ? '#e5484d' : '#f3a83b'
            return React.createElement('div', { key: kind, style: { display: 'grid', gap: '6px', marginTop: '8px' } },
              errors.length === 0
                ? React.createElement('p', { style: hint }, translate(kind === 'model' ? 'usage.errors.empty' : 'usage.toolErrors.empty'))
                : errors.map((failure, index) => {
                    const count = Math.max(0, Number(failure.count) || 0)
                    const barPct = Math.max(6, Math.min(100, Math.round((count / maxCount) * 100)))
                    return React.createElement('div', { key: `${kind}:${failure.key}`, style: { padding: '8px 10px', borderRadius: '6px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', borderLeft: `3px solid ${accent}`, color: 'var(--dsw-alias-label-primary)', fontSize: '12px' } },
                      React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', fontWeight: 600 } },
                        React.createElement('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, kind === 'model'
                          ? `${failure.provider}/${failure.model} · ${failure.code}${failure.status === null ? '' : ` · ${failure.status}`}`
                          : `${failure.tool} · ${failure.code}`),
                        React.createElement('span', { style: { flexShrink: 0, display: 'inline-flex', alignItems: 'baseline', gap: '6px', fontVariantNumeric: 'tabular-nums' } },
                          React.createElement('span', null, translate('usage.errors.count', { count: failure.count })),
                          Array.isArray(failure.projectIds) && failure.projectIds.length > 1
                            ? React.createElement('span', { style: { color: 'var(--dsw-alias-label-tertiary)', fontWeight: 500 } }, translate('usage.errors.projects', { count: failure.projectIds.length }))
                            : null)),
                      React.createElement('div', { 'data-testid': `overview-error-bar-${kind}-${index}`, 'aria-hidden': 'true', style: { height: '4px', marginTop: '5px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                        React.createElement('div', { style: { height: '100%', width: barPct + '%', background: accent, ...fullRound('999px') } })),
                      React.createElement('div', { style: { color: 'var(--dsw-alias-label-secondary)', marginTop: '4px', overflowWrap: 'anywhere' } }, failure.message))
                  }))
          }
          // 平台标签：process.platform 映射为常见系统名，arch 跟在后面（均为专有名词，不走词典）。
          const platform = typeof health?.platform === 'string' ? health.platform : ''
          const platformLabel = platform
            ? `${Object.hasOwn(runtimePlatformNames, platform) ? runtimePlatformNames[platform] : platform}${typeof health.arch === 'string' && health.arch ? ` · ${health.arch}` : ''}`
            : '—'
          const nodeLabel = health && typeof health.nodeVersion === 'string' && health.nodeVersion ? health.nodeVersion : '—'
          const overviewBody = { minWidth: 0, color: 'var(--dsh-svc-text)' }
          const overviewLoading = (kind) => React.createElement('div', {
            className: 'dshsvc-overview-loading', role: 'status', 'data-testid': `overview-loading-${kind}`,
          }, translate('version.loading'),
          kind !== 'git' ? React.createElement('div', { className: 'dshsvc-overview-kpis', 'aria-hidden': true },
            [0, 1, 2].map(key => React.createElement('i', { key }))) : null,
          kind === 'trend'
            ? React.createElement('div', { className: 'dshsvc-overview-loading-chart', 'aria-hidden': true },
                Array.from({ length: 7 }, (_, key) => React.createElement('i', { key, style: { height: '75%' } })))
            : React.createElement('div', { className: 'dshsvc-overview-loading-rows', 'aria-hidden': true },
                (kind === 'git' ? [100, 100, 100, 100, 100] : [100, 82, 64]).map((width, key) => React.createElement('i', { key, style: { width: `${width}%` } }))))
          const statSubStyle = { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', lineHeight: 1.4, fontVariantNumeric: 'tabular-nums' }

          // ── 系统资源（图形指标仪表盘）──
          const renderRuntimeCards = () => {
            const valid = n => Number.isFinite(n) && n >= 0
            const size = n => valid(n) ? formatSize(n) : '—'
            const percent = n => valid(n) ? `${Number(n.toFixed(1))}%` : '—'
            const isProcess = runtimeScope === 'process'
            const clockPath = 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2'
            const cpuPath = 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3'
            const memoryPath = 'M2 6h20v11H2zM6 10v3m4-3v3m4-3v3m4-3v3M6 17v2m4-2v2m4-2v2m4-2v2'
            const wavePath = 'M2 12h5l3-9 4 18 3-9h5'
            const icon = path => React.createElement('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, React.createElement('path', { d: path }))
            const liveCount = Number.isFinite(Number(health.liveSessions)) ? Math.max(0, Number(health.liveSessions)) : 0
            const persistedText = persistedSessions === null ? '—' : String(persistedSessions)
            const activeShare = shareNumber(liveCount, persistedSessions)

            const activeAgents = Number.isFinite(Number(health.activeAgents)) ? Math.max(0, Number(health.activeAgents)) : 0
            const activeJobs = Number.isFinite(Number(health.activeJobs)) ? Math.max(0, Number(health.activeJobs)) : 0

            const system = health.system || {}
            const uptimeSec = isProcess ? health.uptimeSeconds : system.uptimeSeconds
            const memoryBytes = isProcess ? health.rssBytes : system.usedBytes
            const memoryPercent = valid(system.usedBytes) && system.totalBytes > 0 ? percent(system.usedBytes / system.totalBytes * 100) : '—'
            const load = Array.isArray(system.load) && system.load.length === 3 && system.load.every(valid) ? system.load.map(n => n.toFixed(2)) : null
            const uptimeValid = Number.isFinite(uptimeSec) && uptimeSec >= 0
            // 启动时刻以最近一次 health 响应的落地时刻为基准：重渲染不再读 Date.now()，
            // 否则每次状态变化都会把启动时间往后推。
            const startedAt = uptimeValid && health.sampledAt != null ? health.sampledAt - uptimeSec * 1000 : null
            const startedFull = startedAt !== null ? `${formatShortDate(startedAt)} ${formatClockSeconds(startedAt)}` : ''
            const uptimeHint = uptimeValid
              ? translate('overview.uptime.hint', {
                  hours: Math.floor(uptimeSec / 3600),
                  minutes: Math.floor((uptimeSec % 3600) / 60),
                  start: startedFull,
                })
              : undefined

            const metric = (id, path, label, value, detail) => React.createElement('div', { className: 'dshsvc-runtime-row', 'data-testid': `overview-card-${id}` },
              React.createElement('span', { className: 'dshsvc-runtime-label' },
                icon(path),
                translate(label)),
              React.createElement('div', { className: 'dshsvc-runtime-reading' },
                React.createElement('div', { className: 'dshsvc-runtime-primary' }, value), detail))
            const { totalBytes, availableBytes } = health.disk || {}
            const diskValid = valid(totalBytes) && totalBytes > 0 && valid(availableBytes) && availableBytes <= totalBytes
            const used = diskValid ? totalBytes - availableBytes : null
            const diskPct = diskValid ? used / totalBytes * 100 : null
            const trend = runtimeView => {
              const cpu = runtimeView === 'performance'
              const chartColor = cpu ? 'var(--dsh-svc-info)' : 'var(--rss-color)'
              const chartId = cpu ? 'overview-cpu' : 'overview-rss'
              const formatPoint = cpu ? percent : formatMemorySize
              const cpuLabel = isProcess ? 'runtime.processCpu' : 'runtime.cpu'
              const memoryLabel = isProcess ? 'runtime.rss' : system.memoryEstimated ? 'runtime.estimatedUsed' : 'runtime.usedMemory'
              const rssPoints = runtimeHistory[runtimeScope][runtimeView]
              const rssHasTrend = rssPoints.length >= 2
              const rssFirst = rssPoints[0] || null
              const rssLast = rssPoints[rssPoints.length - 1] || null
              let rssDeltaBadge = null
              if (!cpu && rssHasTrend) {
                const delta = rssLast.value - rssFirst.value
                const flat = Math.abs(delta) < 512 * 1024
                const changeText = flat ? translate('overview.rss.stable') : formatMemoryChange(delta)
                const windowTitle = translate('overview.rss.windowHint', {
                  first: `${formatShortDate(rssFirst.at)} ${formatClockSeconds(rssFirst.at)}`,
                  last: `${formatShortDate(rssLast.at)} ${formatClockSeconds(rssLast.at)}`,
                  change: changeText,
                })
                rssDeltaBadge = React.createElement('span', {
                  'data-testid': 'overview-rss-badge', className: 'dshsvc-number-hint', title: windowTitle,
                  style: Object.assign({}, svcBadgeStyle(flat ? 'neutral' : delta > 0 ? 'warning' : 'success'), { cursor: 'help' }),
                }, changeText)
              }
              const rssTip = rssChartTip.tip?.testId === chartId + '-tooltip' ? rssChartTip.tip : null
              const hoveredRssIndex = rssTip && rssTip.data ? rssPoints.findIndex((point) => point.at === rssTip.data.at) : -1
              const hoveredRssPoint = hoveredRssIndex >= 0 ? rssPoints[hoveredRssIndex] : null
              const sparkline = (() => {
                const W = 480, H = 82, padX = 4, padY = 7
                if (rssPoints.length === 0) {
                  return React.createElement(React.Fragment, null, React.createElement('div', { className: 'dshsvc-runtime-plot' }, translate('runtime.unavailable')), React.createElement('div', { className: 'dshsvc-runtime-stat-foot' }, translate('overview.rss.sampling')))
                }
                const values = rssPoints.map((entry) => entry.value)
                const minBytes = values.length > 0 ? Math.min(...values) : 0
                const maxBytes = values.length > 0 ? Math.max(...values) : 0
                const spread = maxBytes - minBytes
                const xAt = (index) => rssPoints.length <= 1
                  ? W - padX - 2
                  : padX + (index / (rssPoints.length - 1)) * (W - padX * 2)
                const yAt = (bytes) => spread > 0 ? padY + ((maxBytes - bytes) / spread) * (H - padY * 2) : H / 2
                const xPct = (index) => (xAt(index) / W) * 100
                const yPct = (bytes) => (yAt(bytes) / H) * 100
                const linePath = rssHasTrend
                  ? rssPoints.map((entry, index) => `${index === 0 ? 'M' : 'L'} ${xAt(index).toFixed(1)} ${yAt(entry.value).toFixed(1)}`).join(' ')
                  : ''
                const areaPath = rssHasTrend
                  ? `${linePath} L ${xAt(rssPoints.length - 1).toFixed(1)} ${H - 2} L ${xAt(0).toFixed(1)} ${H - 2} Z`
                  : ''
                const markers = []
                if (rssLast !== null && hoveredRssIndex !== rssPoints.length - 1) {
                  markers.push(React.createElement('span', {
                    key: 'rss-last', 'aria-hidden': 'true',
                    style: { position: 'absolute', left: xPct(rssPoints.length - 1) + '%', top: yPct(rssLast.value) + '%', width: '6px', height: '6px', transform: 'translate(-50%, -50%)', ...fullRound('50%'), background: chartColor, boxShadow: '0 0 0 2px var(--dsh-svc-raised-bg)' },
                  }))
                }
                if (hoveredRssPoint !== null) {
                  markers.push(
                    React.createElement('span', {
                      key: 'rss-hover-line', 'aria-hidden': 'true',
                      style: { position: 'absolute', left: xPct(hoveredRssIndex) + '%', top: 0, bottom: 0, width: '1px', transform: 'translateX(-50%)', background: chartColor, opacity: 0.55, pointerEvents: 'none' },
                    }),
                    React.createElement('span', {
                      key: 'rss-hover-dot', 'aria-hidden': 'true',
                      style: { position: 'absolute', left: xPct(hoveredRssIndex) + '%', top: yPct(hoveredRssPoint.value) + '%', width: '8px', height: '8px', transform: 'translate(-50%, -50%)', ...fullRound('50%'), background: chartColor, boxShadow: '0 0 0 2px var(--dsh-svc-raised-bg)', pointerEvents: 'none' },
                    }))
                }
                // 每个采样点一块透明命中带（边界取相邻点中点）：按最近采样点显示，鼠标/触屏
                // 都走共享的 chartTip.bind（含拖动阈值、外点/Esc/滚动关闭）。
                const hitBands = rssPoints.map((point, index) => {
                  const x = xPct(index)
                  const prevX = index === 0 ? null : xPct(index - 1)
                  const nextX = index === rssPoints.length - 1 ? null : xPct(index + 1)
                  const left = prevX === null ? 0 : (prevX + x) / 2
                  const right = nextX === null ? 100 : (x + nextX) / 2
                  return React.createElement('div', {
                    key: `rss-hit-${index}`,
                    'data-testid': `${chartId}-hit-${index}`,
                    ...rssChartTip.bind({
                      id: `${chartId}-${index}`,
                      testId: chartId + '-tooltip',
                      data: { ...point, previous: index > 0 ? rssPoints[index - 1].value : null },
                      estimate: { width: 210, height: 96 },
                    }),
                    style: { position: 'absolute', top: 0, bottom: 0, left: `${left}%`, width: `${Math.max(0, right - left)}%`, background: 'transparent', zIndex: 3 },
                  })
                })
                const chart = React.createElement('div', {
                  'data-testid': chartId + '-chart',
                  style: { position: 'relative', height: `${H}px`, touchAction: 'pan-y' },
                },
                  React.createElement('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': translate(cpu ? cpuLabel : isProcess ? memoryLabel : 'overview.rss.sparklineAria'), 'data-testid': chartId + '-sparkline', style: { display: 'block', width: '100%', height: `${H}px`, overflow: 'visible' } },
                    [padY, H / 2, H - padY].map(y => React.createElement('line', { key: y, x1: 0, x2: W, y1: y, y2: y, stroke: 'var(--dsh-svc-border)', strokeDasharray: '3 4', vectorEffect: 'non-scaling-stroke' })),
                    rssHasTrend
                      ? React.createElement(React.Fragment, null,
                          React.createElement('path', { d: areaPath, fill: chartColor, fillOpacity: 0.12, style: { maskImage: 'linear-gradient(to bottom,black,transparent)' } }),
                          React.createElement('path', { d: linePath, fill: 'none', stroke: chartColor, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', vectorEffect: 'non-scaling-stroke' }))
                      : null),
                  ...markers,
                  ...hitBands)
                const footer = rssHasTrend
                  ? React.createElement('div', { className: 'dshsvc-runtime-stat-foot' },
                      React.createElement('span', null, translate('overview.rss.samples', { count: rssPoints.length })),
                      React.createElement('span', null, translate('overview.rss.range', { min: formatPoint(minBytes), max: formatPoint(maxBytes) })))
                  : React.createElement('div', { className: 'dshsvc-runtime-stat-foot' }, translate('overview.rss.sampling'))
                const tipContent = rssTip && rssTip.data
                  ? React.createElement(React.Fragment, null,
                      chartTooltipHeader(`${formatShortDate(rssTip.data.at)} ${formatClockSeconds(rssTip.data.at)}`),
                      chartTooltipRow(translate(cpu ? cpuLabel : memoryLabel), formatPoint(rssTip.data.value), { bold: true }),
                      cpu ? null : rssTip.data.previous === null
                        ? chartTooltipRow(translate('overview.rss.tooltipFirst'), '')
                        : chartTooltipRow(translate('overview.rss.tipDeltaLabel'), formatMemoryChange(rssTip.data.value - rssTip.data.previous)))
                  : null
                const tip = React.createElement(ChartTooltip, { tip: rssTip, testId: chartId + '-tooltip' }, tipContent)
                return React.createElement(React.Fragment, null, chart, footer, tip)
              })()
              const reading = cpu ? percent(isProcess ? health.cpuPercent : system.cpuPercent) : valid(memoryBytes) ? formatMemorySize(memoryBytes) : '—'
              const unitAt = reading.endsWith('%') ? reading.length - 1 : reading.indexOf(' ')
              return React.createElement('div', { className: 'dshsvc-runtime-readout', 'data-testid': 'overview-card-' + runtimeView },
                React.createElement('span', { className: 'dshsvc-runtime-label', title: cpu ? translate(isProcess ? 'runtime.processHint' : 'runtime.cpuHint') : undefined }, icon(cpu ? cpuPath : memoryPath), translate(cpu ? cpuLabel : memoryLabel)),
                React.createElement('div', { className: 'dshsvc-runtime-value' },
                  React.createElement('span', null, React.createElement('strong', null, unitAt < 0 ? reading : reading.slice(0, unitAt)), unitAt < 0 ? null : reading.slice(unitAt)),
                  !cpu && !isProcess && valid(system.usedBytes) ? React.createElement('span', null, memoryPercent) : null,
                  cpu && rssHasTrend ? React.createElement('span', { className: 'dshsvc-runtime-note' }, translate('runtime.peak', { value: percent(Math.max(...rssPoints.map(p => p.value))) })) : null,
                  !cpu && !isProcess ? React.createElement('span', { className: 'dshsvc-runtime-note', 'data-testid': 'overview-card-memory-available' }, translate(system.memoryEstimated ? 'runtime.estimatedAvailable' : 'runtime.availableMemory'), ' ', size(system.availableBytes)) : null,
                  rssDeltaBadge), sparkline)
            }
            const uptime = React.createElement('span', { 'data-testid': 'overview-uptime-value', className: 'dshsvc-runtime-primary dshsvc-number-hint', title: uptimeHint },
              uptimeValid ? formatUptimeParts(uptimeSec).map(([unit, value]) => React.createElement('span', { key: unit }, String(value), React.createElement('span', { style: { marginInlineStart: '3px' } }, translate(`overview.uptime.unit.${unit}`)))) : '—')
            const sessions = React.createElement(React.Fragment, null, String(liveCount),
              React.createElement('span', { style: { fontSize: '14px', fontWeight: 500 } }, '/ ',
                React.createElement('span', { className: 'dshsvc-runtime-sr' }, translate('health.persistedSessions')), persistedText))
            return React.createElement('div', { 'data-testid': 'health-display', className: 'dshsvc-runtime', style: overviewBody },
              React.createElement('div', { className: 'dshsvc-runtime-head' },
                React.createElement('div', { style: Object.assign({}, sectionTitle, { margin: 0 }) }, translate('overview.container')),
                React.createElement('div', { className: 'dshsvc-runtime-scope', role: 'group', 'aria-label': translate('runtime.scope') },
                  runtimeScopes.map(id => React.createElement('button', { key: id, type: 'button', 'aria-pressed': runtimeScope === id, 'data-testid': 'runtime-scope-' + id, onClick: () => selectRuntimeScope(id) },
                    React.createElement('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
                      React.createElement('path', { d: id === 'system' ? 'M4 4h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM12 18v3m-5 0h10' : 'M6 5h12a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3' })), translate('runtime.' + id))))),
              React.createElement('div', { className: 'dshsvc-runtime-grid', 'data-testid': 'runtime-monitor' },
                React.createElement('div', { className: 'dshsvc-runtime-trends' }, trend('performance'), trend('memory')),
                React.createElement('div', { className: 'dshsvc-runtime-list' },
                  metric('uptime', clockPath, isProcess ? 'runtime.processUptime' : 'health.uptime', uptime),
                  isProcess ? React.createElement(React.Fragment, null,
                    metric('delay', wavePath, 'runtime.delay', valid(health.eventLoopDelayMs) ? `${health.eventLoopDelayMs.toFixed(1)} ms` : '—'),
                    metric('heap', memoryPath, 'runtime.heap', valid(health.heapUsedBytes) && valid(health.heapTotalBytes) ? `${size(health.heapUsedBytes)} / ${size(health.heapTotalBytes)}` : '—'),
                    metric('external', 'M3 7 12 2l9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10', 'runtime.external', size(health.externalBytes)),
                    metric('agents', cpuPath, 'health.activeAgents', activeAgents),
                    metric('jobs', 'M3 4h18v16H3zM7 9l3 3-3 3m6 0h4', 'health.activeJobs', activeJobs))
                  : React.createElement(React.Fragment, null,
                    metric('cores', cpuPath, 'runtime.cores', system.cores ?? '—'),
                    metric('load', wavePath, 'runtime.load', load?.[0] ?? '—'),
                    metric('load-long', wavePath, 'runtime.loadPeriod', load ? load.slice(1).join(' / ') : '—'),
                    metric('memory-total', memoryPath, 'runtime.totalMemory', size(system.totalBytes)),
                    metric('swap', 'M3 8h17l-4-4M21 16H4l4 4', system.pageFile ? 'runtime.pageFile' : 'runtime.swap', system.swapTotalBytes === 0 ? translate('runtime.swapOff') : valid(system.swapUsedBytes) && valid(system.swapTotalBytes) ? `${size(system.swapUsedBytes)} / ${size(system.swapTotalBytes)}` : '—')),
                  metric('storage', 'M3 13 6 4h12l3 9v6H3zM3 13h18M6 16h1M10 16h1', 'runtime.disk', percent(diskPct), diskValid ? `${size(used)} / ${size(totalBytes)}` : null),
                  diskValid && React.createElement('div', { role: 'meter', 'aria-label': translate('runtime.disk'), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': diskPct, style: { height: '5px', borderRadius: '5px', background: 'var(--dsh-svc-border)', overflow: 'hidden' } },
                    React.createElement('div', { style: { height: '100%', width: `${diskPct}%`, background: health.disk.low ? 'var(--dsh-svc-danger)' : 'var(--dsh-svc-text-muted)' } })))),
              React.createElement('div', { className: 'dshsvc-runtime-footer' },
                React.createElement('div', { className: 'dshsvc-runtime-env-meta' },
                    React.createElement('span', { 'data-testid': 'overview-env-platform' }, runtimeBrandIcon(platform), React.createElement('span', { className: 'dshsvc-runtime-sr' }, translate('health.platform')), platformLabel),
                    React.createElement('span', { 'data-testid': 'overview-env-node', title: translate('health.nodeVersion') }, runtimeBrandIcon('node'), React.createElement('span', { className: 'dshsvc-runtime-sr' }, translate('health.nodeVersion')), React.createElement('span', { 'aria-hidden': true }, 'Node'), nodeLabel)),
                React.createElement('div', { className: 'dshsvc-runtime-env-meta' },
                  React.createElement('span', { 'data-testid': 'overview-card-sessions' }, translate('health.liveSessions'), ' ', sessions,
                    activeShare === null ? null : React.createElement('span', { className: 'dshsvc-runtime-sr' }, translate('overview.sessions.activeShare', { pct: activeShare }))),
                  React.createElement('span', null, translate('runtime.sampleRate')))))
          }

          const containerInfoBlock = React.createElement('div', { key: 'container-info', 'data-testid': 'overview-widget-runtime', style: card },
            health ? renderRuntimeCards() : React.createElement(React.Fragment, null,
              React.createElement('div', { style: sectionTitle }, translate('overview.container')),
              React.createElement('p', { style: hint }, healthError || translate('version.loading'))))

          const overviewErrorsBlock = React.createElement('div', { key: 'overview-errors', style: card },
            React.createElement('div', { 'data-testid': 'overview-errors-title', style: sectionTitle }, translate('overview.errors')),
            React.createElement('div', { 'data-testid': 'overview-errors-region', style: overviewBody },
              React.createElement('div', { style: Object.assign({}, hint, { margin: '-3px 0 7px' }) }, translate('usage.errors.recent')),
              totalErrorHits > 0
                ? React.createElement('div', { 'data-testid': 'overview-errors-bar', style: { marginBottom: '10px', display: 'grid', gap: '5px' } },
                    React.createElement('div', { 'aria-hidden': 'true', style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: modelErrorHits > 0 && toolErrorHits > 0 ? '2px' : 0 } },
                      modelErrorHits > 0 ? React.createElement('div', { style: { height: '100%', width: `${(modelErrorHits / totalErrorHits) * 100}%`, background: '#e5484d' } }) : null,
                      toolErrorHits > 0 ? React.createElement('div', { style: { height: '100%', width: `${(toolErrorHits / totalErrorHits) * 100}%`, background: '#f3a83b' } }) : null),
                    React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' } },
                      modelErrorHits > 0
                        ? React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                            React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: '#e5484d' } }),
                            translate('overview.errors.modelHits', { count: modelErrorHits, pct: Math.round((modelErrorHits / totalErrorHits) * 100) }))
                        : null,
                      toolErrorHits > 0
                        ? React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                            React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: '#f3a83b' } }),
                            translate('overview.errors.toolHits', { count: toolErrorHits, pct: Math.round((toolErrorHits / totalErrorHits) * 100) }))
                        : null))
                : null,
              React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,320px),1fr))', gap: '8px 20px' } },
                React.createElement('div', null,
                  React.createElement('button', { style: toggle, 'aria-expanded': String(modelErrorsOpen), onClick: () => setModelErrorsOpen((value) => !value) }, controlGlyph('expand', modelErrorsOpen), `${translate('usage.errors.toggle', { count: modelErrors.length })}`),
                  modelErrorsOpen ? React.createElement('div', { style: { padding: '0 2px 8px' } }, errorList('model', modelErrors)) : null),
                React.createElement('div', null,
                  React.createElement('button', { style: toggle, 'aria-expanded': String(toolErrorsOpen), onClick: () => setToolErrorsOpen((value) => !value) }, controlGlyph('expand', toolErrorsOpen), `${translate('usage.toolErrors.toggle', { count: toolErrors.length })}`),
                  toolErrorsOpen ? React.createElement('div', { style: { padding: '0 2px 8px' } }, errorList('tool', toolErrors)) : null))))
          // 有更新时状态文本本身可点击：小三角 + 「有新版本：…」整体切换新版 release 内容的展开/收起。
          const chevronIcon = (open) => React.createElement('svg', { xmlns: 'http://www.w3.org/2000/svg', width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, style: { flexShrink: 0, display: 'block', transition: 'transform 150ms ease', transform: open ? 'rotate(90deg)' : 'none' } },
            React.createElement('path', { d: 'M9 6l6 6-6 6' }))
          // 更新日志默认选中当前版；
          // 「有新版本」那条路不在这里，它是状态文本本身可点（见 versionRow）。
          const notesEntry = (id) => {
            if (notesHostUnsupportedRef.current === true) return null
            const open = notesState.kind === id && notesState.variant === 'current' && notesState.phase !== 'idle'
            return React.createElement('button', {
              type: 'button',
              'data-testid': `version-${id}-notes-toggle`,
              'aria-expanded': String(open),
              title: translate(open ? 'update.notes.hide' : 'update.notes.button'),
              onClick: () => { toggleNotes(id, 'current') },
              className: 'dshsvc-version-changelog-btn',
            }, React.createElement('span', null, translate('update.notes.button')), chevronIcon(open))
          }
          // DSH Web 官方 favicon 的鲸鱼轮廓，随主题前景色显示。
          const versionIcon = (id) => {
            const plugin = id === 'plugin'
            return React.createElement('span', {
              'aria-hidden': 'true', 'data-testid': `version-${id}-icon`,
              style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '24px', height: '24px', color: 'var(--dsw-alias-label-primary)', flexShrink: 0 },
            }, plugin
              ? serviceMark(22)
              : React.createElement('svg', { width: 22, height: 22, viewBox: '0 0 50 50', fill: 'currentColor' },
                  React.createElement('path', { d: 'M48.8354 10.0479C48.3232 9.79199 48.1025 10.2798 47.8032 10.5278C47.7007 10.6079 47.6143 10.7119 47.5273 10.8076C46.7793 11.624 45.9048 12.1597 44.7622 12.0957C43.0923 12 41.666 12.5356 40.4058 13.8398C40.1377 12.2319 39.2476 11.272 37.8926 10.6558C37.1836 10.3359 36.4668 10.0156 35.9702 9.31982C35.6235 8.82373 35.5293 8.27197 35.356 7.72754C35.2456 7.3999 35.1353 7.06396 34.7651 7.00781C34.3633 6.94385 34.2056 7.2876 34.0479 7.57568C33.418 8.75195 33.1733 10.0479 33.1973 11.3599C33.2524 14.312 34.4736 16.6641 36.8999 18.3359C37.1758 18.5278 37.2466 18.7197 37.1597 19C36.9946 19.5757 36.7974 20.1357 36.624 20.7119C36.5137 21.0801 36.3486 21.1597 35.9624 21C34.6309 20.4321 33.481 19.5918 32.4644 18.5757C30.7393 16.8721 29.1792 14.9917 27.2334 13.52C26.7764 13.1758 26.3193 12.856 25.8467 12.5518C23.8618 10.584 26.1069 8.96777 26.627 8.77588C27.1704 8.57568 26.8159 7.8877 25.0591 7.896C23.3022 7.90381 21.6953 8.50391 19.647 9.30371C19.3477 9.42383 19.0322 9.51172 18.7095 9.58398C16.8501 9.22363 14.9199 9.14355 12.9033 9.37598C9.10596 9.80762 6.07275 11.6396 3.84326 14.7681C1.16455 18.5278 0.53418 22.7998 1.30664 27.2559C2.11768 31.9521 4.46582 35.8398 8.07373 38.8799C11.8159 42.0322 16.1255 43.5762 21.041 43.2803C24.0269 43.104 27.3516 42.6963 31.1016 39.4561C32.0469 39.936 33.0396 40.1279 34.686 40.272C35.9546 40.3921 37.1758 40.208 38.1211 40.0078C39.6021 39.688 39.4995 38.2881 38.9639 38.0322C34.623 35.9678 35.5762 36.8081 34.71 36.1279C36.9155 33.4639 40.2402 30.6958 41.54 21.728C41.6426 21.0161 41.5557 20.5679 41.54 19.9917C41.5322 19.6396 41.6108 19.5039 42.0049 19.4639C43.0923 19.3359 44.1479 19.0317 45.1167 18.4878C47.9292 16.9199 49.064 14.3438 49.3315 11.2559C49.3711 10.7837 49.3237 10.2959 48.8354 10.0479ZM24.3262 37.8398C20.1196 34.4639 18.0791 33.3521 17.2358 33.3999C16.4482 33.4482 16.5898 34.3682 16.7632 34.9678C16.9443 35.5601 17.1812 35.9683 17.5117 36.4878C17.7402 36.832 17.8979 37.3442 17.2832 37.728C15.9282 38.584 13.5728 37.4399 13.4624 37.3838C10.7207 35.7358 8.42822 33.5601 6.81348 30.584C5.25342 27.7197 4.34766 24.6479 4.19775 21.3677C4.1582 20.5757 4.38672 20.2959 5.15869 20.1519C6.17529 19.96 7.22314 19.9199 8.23926 20.0718C12.5327 20.7119 16.1885 22.6719 19.2529 25.7759C21.002 27.5439 22.3252 29.6558 23.6885 31.7202C25.1377 33.9121 26.6978 36 28.6831 37.7119C29.3843 38.312 29.9434 38.7681 30.479 39.104C28.8643 39.2881 26.1699 39.3281 24.3262 37.8398ZM26.3433 24.6001C26.3433 24.248 26.6191 23.9678 26.9658 23.9678C27.0444 23.9678 27.1152 23.9839 27.1782 24.0078C27.2651 24.04 27.3438 24.0879 27.4067 24.1602C27.5171 24.272 27.5801 24.4321 27.5801 24.6001C27.5801 24.9521 27.3042 25.2319 26.9575 25.2319C26.6108 25.2319 26.3433 24.9521 26.3433 24.6001ZM32.6064 27.8799C32.2046 28.0479 31.8027 28.1919 31.4165 28.208C30.8179 28.2397 30.1641 27.9922 29.8096 27.688C29.2583 27.2158 28.8643 26.9521 28.6987 26.1279C28.6279 25.7759 28.6675 25.2319 28.7305 24.9199C28.8721 24.248 28.7144 23.8159 28.2495 23.4238C27.8716 23.104 27.3911 23.0161 26.8633 23.0161C26.666 23.0161 26.4849 22.9277 26.3511 22.856C26.1304 22.7441 25.9492 22.4639 26.1226 22.1201C26.1777 22.0078 26.4458 21.7358 26.5088 21.688C27.2256 21.272 28.0527 21.4077 28.8169 21.7197C29.5259 22.0161 30.0615 22.5601 30.834 23.3281C31.6216 24.2559 31.7632 24.5117 32.2124 25.208C32.5669 25.752 32.8901 26.312 33.1104 26.9521C33.2446 27.3521 33.0713 27.6802 32.6064 27.8799Z' })))
          }
          const versionRow = (id, label, fallbackVersion, state, action, latestNotes, topBorder) => {
            const statusText = !state
              ? (updateError || translate('update.checking'))
              : state.restartPending ? translate('update.installedPendingRestart', { version: state.current || fallbackVersion || '' })
                : state.status === 'unpublished' ? translate('update.unpublished')
                  : state.status === 'unavailable' ? translate('update.unavailable')
                    : state.upToDate ? translate('update.current')
                      : translate('update.available', { version: state.latest })
            const isUpToDate = Boolean(state && !state.restartPending && state.status !== 'unpublished' && state.status !== 'unavailable' && state.upToDate)
            const available = Boolean(state && !state.restartPending && state.status !== 'unpublished' && state.status !== 'unavailable' && !state.upToDate)
            const notesOpen = latestNotes !== undefined && notesState.kind === latestNotes && notesState.variant === 'latest' && notesState.phase !== 'idle'
            const clickable = available && latestNotes !== undefined && latestNotesHostUnsupportedRef.current !== true
            // 普通更新不是警告。仅待重启使用警示色，旧宿主无新版日志时不显示操作箭头。
            const statusIndicatorStyle = {
              display: 'inline-flex', alignItems: 'center', gap: '5px', maxWidth: '100%',
              padding: '0 5px', minHeight: '28px', borderRadius: '6px', border: 0, background: 'transparent',
              font: 'inherit', fontSize: '12px', fontWeight: clickable ? 550 : 450, lineHeight: '18px',
              fontVariantNumeric: 'tabular-nums', textAlign: 'start',
              color: state?.restartPending ? 'var(--dsw-alias-state-warn-primary)' : clickable ? 'var(--dsh-svc-brand)' : 'var(--dsw-alias-label-secondary)',
              cursor: clickable ? 'pointer' : 'default',
            }
            const statusLabel = React.createElement('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, statusText)
            const rightSide = clickable
              ? React.createElement('button', { type: 'button', className: 'dshsvc-version-status-pill', 'aria-expanded': notesOpen, 'aria-label': translate(notesOpen ? 'update.notes.hide' : 'update.notes.viewLatest', { version: state.latest }), title: translate(notesOpen ? 'update.notes.hide' : 'update.notes.button'), style: statusIndicatorStyle, onClick: () => { toggleNotes(latestNotes, 'latest') } },
                  statusLabel, chevronIcon(notesOpen))
              : React.createElement('div', { className: 'dshsvc-version-status-pill', style: statusIndicatorStyle },
                  isUpToDate ? React.createElement('span', { 'aria-hidden': true, style: { display: 'inline-flex', color: 'var(--dsh-svc-success)' } }, refreshCheckGlyph()) : null,
                  statusLabel)
            const versionBadgeStyle = { ...svcVersionBadgeStyle(), marginLeft: '16px' }
            // 行内只有三件 inline 级内容落列：label、版本号、入口按钮；status 占第四列靠右。
            // 行内样式的 flex 布局是 @supports 缺席时的回落面，共享列由上面的 CSS 覆盖。
            return React.createElement('div', { key: id, className: 'dshsvc-version-row', style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px 16px', padding: '10px 6px', borderRadius: '8px', borderTop: topBorder ? '1px solid var(--dsw-alias-border-l1)' : 0 } },
              React.createElement('div', { className: 'dshsvc-version-identity', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 } },
                React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 650, whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-primary)' } }, versionIcon(id), `${label} `),
                !navigationLocked && state?.url
                  ? React.createElement('a', { 'data-testid': `version-${id}-link`, href: state.url, title: translate('version.github', { name: label }), target: '_blank', rel: 'noreferrer', style: versionBadgeStyle }, state.current || fallbackVersion || translate('version.loading'))
                  : React.createElement('code', { style: versionBadgeStyle }, state?.current || fallbackVersion || translate('version.loading')),
                // 入口紧跟在当前版本号之后：读作「这一版改了什么」的注脚。
                notesEntry(id)),
              React.createElement('div', { className: 'dshsvc-version-status', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: '8px', fontSize: '12px', minWidth: 0, overflowWrap: 'anywhere' } }, rightSide, action || null))
          }
          // 版本信息区块：两行都在有更新时由状态文本（小三角 + 有新版本）行内下拉展开新版 release 信息
          const dshUpdate = updateInfo?.dsh
          const pluginUpdate = updateInfo?.plugin && !updateInfo.plugin.upToDate && updateInfo.plugin.status === 'available'
          // 磁盘已装版本比运行进程新 = 升级已落地、只差重启（手动启动环境尤其常见）：这是宿主事实，
          // 不是本次点击的临时状态——重挂载、刷新页面后依然成立，升级按钮不再冒出来骗人
          // （用户点名，2026-09-12）。旧宿主无 installedVersion 时 compareSemver 得 null，退回现状。
          const runningPluginVersion = pluginVersion || updateInfo?.plugin?.current || null
          const installedAhead = compareSemver(installedVersion, runningPluginVersion) === 1
          const pluginRestartPending = upgradeManualPending || installedAhead
          const pluginState = pluginRestartPending && installedVersion !== null
            ? Object.assign({}, updateInfo?.plugin, { current: installedVersion, restartPending: true })
            : updateInfo?.plugin
          // 桌面端（DSH Desktop）：插件由应用自己安装，命令行升级不可用 ⇒ 优先弹官方升级确认窗口；
          // 宿主没有官方更新面时退回跳转插件详情页；两者都没有才置灰并给出指引（宿主端点另有短路兜底）。
          const desktopManaged = runtimeEnv !== null && runtimeEnv.electronShell === true
          const desktopMode = desktopManaged ? desktopUpdateMode(ctx) : null
          // 确认后果或已装好待重启期间收起升级按钮，避免重复触发或撞 no-newer-version 守卫。
          const pluginAction = pluginUpdate && !pluginRestartPending && !upgradeManualConfirm
            ? React.createElement('button', { className: svcButtonClass('brandGhost', 'xs'), 'data-testid': 'upgrade-plugin', disabled: upgradeBusy || desktopUpdateBusy || desktopMode === 'guide', title: desktopMode === 'guide' ? translate('update.desktopManagedUpgrade') : undefined, onClick: desktopManaged ? openDesktopUpdate : upgradePlugin }, translate(desktopUpdateBusy ? 'update.openingDesktopUpdate' : upgradeBusy ? 'update.upgrading' : 'update.upgrade'))
            : null
          // 桌面端升级指引：仅在既无官方更新面也无法跳转时出现；有可升级版本或已装好待重启时才占版面。
          const desktopUpgradeNote = desktopMode === 'guide' && (pluginUpdate || pluginRestartPending)
            ? React.createElement('p', { 'data-testid': 'upgrade-desktop-note', style: Object.assign({}, hint, { margin: '6px 0 0' }) }, translate('update.desktopManagedUpgrade'))
            : null
          // 手动重启指引：本次点击刚装好，或（事实层面）已装好待重启且当前是手动启动环境。
          // 托管环境由恢复轮询接管，不重复提示；桌面端与手动启动同理（宿主不退出、不会有新实例）。
          const manualRestartHint = upgradeManualPending || (installedAhead && runtimeEnv !== null && (runtimeEnv.manualStartLikely === true || desktopManaged))
          // 「本次更新内容」正文：折叠面板挂在触发它的那一行下方（`notesState.kind` 决定归属），
          // 正文按不可信文本渲染——能复用官方 MarkdownText 就用（与官方聊天观感一致、
          // 默认拒原始 HTML/危险链接），官方 seed 缺席的老外壳回落 pre-wrap 纯文本。
          // 同一 kind 的两种版本面（当前 / 新版）共用一个显示槽：面板归属由 variant 区分，
          // 测试 id 用 variant 后缀，两处入口各自命中自己的面板与状态节点。
          const releaseNotesPanel = (kind) => {
            if (notesState.kind !== kind || notesState.phase === 'idle') return null
            const variant = notesState.variant === 'latest' ? 'latest' : 'current'
            const testId = (suffix) => `version-${kind}-notes-${variant}${suffix}`
            const info = kind === 'plugin' ? pluginState : dshUpdate
            const initial = notesState.value?.version || (variant === 'latest' ? info?.latest : info?.current || (kind === 'plugin' ? pluginVersion : version))
            // 身份基准：插件取磁盘实际安装版本（升级落地未重启时即新版本），DSH 取运行版本；
            // 不能用可升级版本 latest 冒充当前版本。
            const currentVersion = kind === 'plugin'
              ? (installedVersion !== null && installedVersion !== undefined ? installedVersion : (runningPluginVersion || pluginVersion || null))
              : (version || dshUpdate?.current || null)
            const list = releaseHistory[kind]
            const history = Array.isArray(list) ? list : []
            // 已安装/运行版本与当前查看的版本都必须留在标签里，即使它不在最近 8 个 release 中；
            // 其余位置按新到旧取，总数仍封顶 8。
            const mustKeep = []
            if (typeof initial === 'string' && initial !== '' && !mustKeep.includes(initial)) mustKeep.push(initial)
            if (typeof currentVersion === 'string' && currentVersion !== '' && !mustKeep.includes(currentVersion)) mustKeep.push(currentVersion)
            const restVersions = Array.from(new Set(history.map(entry => entry?.version).filter(v => typeof v === 'string' && v !== ''))).filter(v => !mustKeep.includes(v))
            const versions = [...mustKeep, ...restVersions.slice(0, Math.max(0, 8 - mustKeep.length))]
              .sort((a, b) => compareSemver(b, a) || 0)
            const selected = history.find(entry => entry.version === selectedRelease && entry.version !== initial)
            const meta = selected || notesState.value || history.find(entry => entry.version === initial) || null
            const phase = meta ? 'ready' : notesState.phase
            const viewedVersion = selected?.version || initial
            // 发布日期只认可解析的字段；缺失/坏值宁可不说，也不猜。
            const publishedDate = (value) => {
              if (typeof value !== 'string' || value.trim() === '') return null
              const at = Date.parse(value)
              if (!Number.isFinite(at)) return null
              return new Date(at).toISOString().slice(0, 10)
            }
            const chipIdentity = (v) => {
              if (currentVersion !== null && v === currentVersion) {
                return translate(kind === 'plugin' ? 'update.notes.chip.currentPlugin' : 'update.notes.chip.currentDsh')
              }
              if (info?.latest && v === info.latest && info?.upToDate === false) return translate('update.notes.chip.available')
              return translate('update.notes.chip.other')
            }
            const chipPublished = (v) => {
              const entry = history.find(item => item.version === v)
              const loaded = notesState.value && notesState.value.version === v ? notesState.value : null
              return publishedDate(entry?.publishedAt) || publishedDate(loaded?.publishedAt)
            }
            const selectReleaseChip = (v) => {
              if (history.some(entry => entry.version === v)) {
                setSelectedRelease(v === initial ? null : v)
                return
              }
              if (v === initial) { setSelectedRelease(null); return }
              // 当前版本不在 release-history 中：它由当前版入口（variant=current）承载，
              // 切到对应版本面读取，不用历史里不存在的条目冒充正文。
              if (v === currentVersion) { void toggleNotes(kind, 'current'); return }
            }
            const chips = versions.length > 0 ? React.createElement('div', {
              role: 'group', 'aria-label': translate('update.notes.versions'),
              style: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
            }, ...versions.slice(0, 8).map(v => React.createElement('button', {
              key: v, type: 'button', className: 'dshsvc-release-chip', title: [chipIdentity(v), chipPublished(v) ? translate('update.notes.publishedAt', { date: chipPublished(v) }) : null].filter(Boolean).join('\n'),
              'data-testid': `version-${kind}-release-${v}`,
              'data-current': v === currentVersion ? 'true' : undefined,
              'aria-label': translate('update.notes.version', { version: v }),
              'aria-pressed': v === viewedVersion,
              onClick: () => selectReleaseChip(v),
              style: { display: 'inline-flex', alignItems: 'center', gap: '5px' },
            },
              v === currentVersion ? React.createElement('span', { key: 'dot', 'aria-hidden': 'true', 'data-testid': `version-${kind}-release-${v}-current`, style: { width: '6px', height: '6px', flexShrink: 0, ...fullRound('50%'), background: 'currentColor' } }) : null,
              React.createElement('span', { key: 'version' }, v)))) : null
            const historyStatus = typeof list === 'string'
              ? React.createElement('div', { role: 'status', style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', minHeight: '28px' } },
                  translate(list === 'unsupported' ? 'update.notes.historyUnsupported' : list === 'loading' ? 'update.notes.historyLoading' : 'update.notes.historyFailed'),
                  list === 'error' ? React.createElement('button', { type: 'button', className: svcButtonClass('ghost', 'xs'), onClick: () => loadHistory(kind) }, translate('update.notes.retry')) : null)
              : null
            const body = phase === 'loading'
              ? React.createElement('p', { 'data-testid': testId('-loading'), style: { margin: 0, fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('update.notes.loading'))
              // 待定态（上游先发 npm、release 稍后补）：中性文字 + 「重试」按钮，不是错误。
              // 红色 + role="alert" 会把它讲成故障，而这里既不是故障、用户也无事可做。
              : phase === 'pending'
                ? React.createElement('div', { 'data-testid': testId('-pending'), style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } },
                    React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
                      translate('update.notes.error.release-not-found')),
                    React.createElement('button', {
                      type: 'button',
                      'data-testid': testId('-retry'),
                      onClick: () => { loadNotes(kind, variant) },
                      className: svcButtonClass('ghost', 'xs'),
                    }, translate('update.notes.retry')))
                : phase === 'error'
                  ? React.createElement('p', { 'data-testid': testId('-error'), role: 'alert', style: { margin: 0, fontSize: '12px', color: 'var(--dsw-alias-state-error-primary)' } },
                      translate('update.notes.error.' + (typeof notesState.error === 'string' && notesState.error !== '' ? notesState.error : 'release-unavailable')))
                  : typeof meta?.notes === 'string' && meta.notes.trim() !== ''
                    ? React.createElement('div', { 'data-testid': testId('-body'), style: { fontSize: '12px', color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere' } },
                        !navigationLocked && sessionMarkdownText !== null
                          ? React.createElement(sessionMarkdownText, { text: meta.notes, labels: sessionMarkdownLabels(translate) })
                          : React.createElement('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.6 } }, meta.notes))
                    : React.createElement('p', { 'data-testid': testId('-empty'), style: { margin: 0, fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('update.notes.empty'))
            const metaLine = meta === null ? [] : [
              // 新版正文先把版本号摆出来：状态行只写「有新版本：x」，正文头部再明确这一份是哪一版。
              (variant === 'latest' || selected) && typeof meta.version === 'string' && meta.version !== ''
                ? React.createElement('span', { key: 'version', style: { color: 'var(--dsw-alias-label-secondary)', fontWeight: 600 } }, translate('update.notes.version', { version: meta.version }))
                : null,
              (() => {
                const date = meta === null ? null : publishedDate(meta.publishedAt)
                return date ? React.createElement('span', { key: 'published' }, translate('update.notes.publishedAt', { date })) : null
              })(),
              meta.prerelease === true ? React.createElement('span', { key: 'prerelease', style: { color: 'var(--dsw-alias-state-warn-primary)' } }, translate('update.notes.prerelease')) : null,
            ].filter((node) => node !== null)
            const metaTruncated = meta !== null && meta.truncated === true
              ? React.createElement('div', { 'data-testid': testId('-truncated'), style: { display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } },
                  React.createElement('span', null, translate('update.notes.truncated', { chars: Number(meta.notesLimit) > 0 ? meta.notesLimit : 20000 })))
              : null
            return React.createElement('div', { 'data-testid': `version-${kind}-notes`, 'data-dshsvc-notes-panel': '', ref: notesPanelRef, style: { marginTop: '4px', marginBottom: '6px', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsh-svc-raised-bg)', display: 'flex', flexDirection: 'column', gap: '8px' } },
              chips,
              historyStatus,
              // 标签下、正文前：版本/发布日期/预发布状态先交代清楚。
              metaLine.length > 0
                ? React.createElement('div', { 'data-testid': testId('-meta'), style: { display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, ...metaLine)
                : null,
              body,
              metaTruncated)
          }
          // 版本卡只放版本与升级：运行环境信息在健康诊断检查项与重启确认提示中呈现（用户复核口径）。
          const retryUpdateButton = React.createElement('button', {
            type: 'button', className: svcButtonClass('ghost', 'sm'), style: { flex: 'none' },
            'data-testid': 'overview-retry-update', disabled: retryingUpdate || retryCooling, onClick: retryUpdate,
          }, translate(retryingUpdate ? 'update.checking' : 'overview.retryUpdate'))
          const versionBlock = React.createElement('div', { key: 'version-card', 'data-testid': 'version-card', style: card },
            React.createElement('div', { key: 'title', style: sectionTitle }, translate('version.title')),
            React.createElement('div', { className: 'dshsvc-version-surface', style: overviewBody },
              versionRow('plugin', 'dsh-service', pluginVersion, pluginState, pluginAction, 'plugin', false),
              releaseNotesPanel('plugin'),
              versionRow('dsh', 'DSH', version, dshUpdate, null, 'dsh', true),
              releaseNotesPanel('dsh'),
              updateNetwork?.failed > 0 && (!updateNetwork.code || disabledAlerts.includes('network')) ? retryUpdateButton : null,
              upgradeManualConfirm
                ? React.createElement('div', { 'data-testid': 'upgrade-manual-confirm', style: { marginTop: '10px', padding: '10px 12px', borderRadius: '6px', background: 'rgba(211,51,51,0.08)', border: '1px solid rgba(211,51,51,0.3)' } },
                    React.createElement('p', { style: { margin: '0 0 6px', color: 'var(--dsw-alias-state-error-primary)', fontSize: '13px', fontWeight: 600 } }, translate('update.manualConfirmTitle')),
                    React.createElement('p', { style: Object.assign({}, hint, { margin: '0 0 8px' }) }, translate('update.manualConfirm')),
                    React.createElement('div', { style: row },
                      React.createElement('button', { className: svcButtonClass('dangerGhost', 'sm'), 'data-variant': 'dangerGhost', disabled: upgradeBusy, onClick: upgradePlugin }, translate(upgradeBusy ? 'update.upgrading' : 'update.manualProceed')),
                      React.createElement('button', { className: svcButtonClass('ghost', 'sm'), disabled: upgradeBusy, onClick: () => setUpgradeManualConfirm(false) }, translate('restart.cancel'))))
                : null,
              manualRestartHint
                ? React.createElement('div', { 'data-testid': 'upgrade-manual-pending', style: { marginTop: '10px', padding: '10px 12px', borderRadius: '6px', border: '1px solid var(--dsw-alias-state-warn-primary)', background: 'var(--dsh-svc-raised-bg)' } },
                    React.createElement('p', { style: { margin: '0 0 4px', color: 'var(--dsw-alias-state-warn-primary)', fontSize: '13px', fontWeight: 650 } }, translate(desktopManaged ? 'update.manualRestartTitleDesktop' : 'update.manualRestartTitle')),
                    React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate(desktopManaged ? 'update.manualRestartBodyDesktop' : 'update.manualRestartBody')))
                : null,
              desktopUpgradeNote,
              upgradeError ? React.createElement('p', { style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-error-primary)', margin: '4px 0 0' }) }, upgradeError) : null))

          // ── 概览状态聚合与仪表盘布局（2026-12-23 图形化升级）──
          // 状态总览 → 可行动项（仅在存在时）→ 运行指标图形卡 → 备份快照摘要 → 版本信息 → 近期报错。
          // 严重度 error > warning > info > normal：error=RPC/健康/诊断/备份/统计/额度/重启错误；
          // warning=权限异常/非 advisory 诊断警告；info=可更新/无备份。
          // 额度窗口占用不再聚合进概览状态；运行环境（疑似终端手动启动）不进概览状态项。
          const pendingRestart = pluginRestartPending || pluginState?.restartPending || dshUpdate?.restartPending
          const updateOutdated = (!dshUpdate?.restartPending && dshUpdate?.upToDate === false) ||
            (!pluginRestartPending && !pluginState?.restartPending && pluginState?.upToDate === false)
          const directoryIssue = features.backupMaintenance !== false && health?.backupDirectoryIssue
          const backupLoaded = features.backupMaintenance !== false && !directoryIssue && backupListReady && !backupBusy && !backupError
          const failingChecks = (diagnostics?.checks || []).filter((check) => check.status === 'error' || (check.status === 'warning' && check.advisory !== true && check.id !== 'permissions'))
          const statusItems = []
          if (diagnosticsFailed && featureEnabled('healthDiagnostics')) statusItems.push({ level: 'error', text: translate('health.failed'), page: 'diagnostics' })
          if (healthError) statusItems.push({ level: 'error', text: healthError, page: 'diagnostics' })
          if (usageError && features.modelUsage !== false) statusItems.push({ level: 'error', text: usageError, page: 'usage' })
          if (directoryIssue) statusItems.push({ level: 'error', text: translate(directoryIssue === 'invalid' ? 'overview.backupInvalid' : 'overview.backupAccess'), page: 'backup' })
          else if (backupError && features.backupMaintenance !== false) statusItems.push({ level: 'error', text: backupError, page: 'backup' })
          if (restartFlowState.error) statusItems.push({ level: 'error', text: String(restartFlowState.error), page: 'restart' })
          if (permissionError) statusItems.push({ level: 'error', text: permissionError, page: 'diagnostics' })
          for (const check of failingChecks) {
            if (check.id === 'backup-storage' && (directoryIssue || backupError)) continue
            if (check.id === 'plugins' && health?.pluginFailures != null && healthSampleAt >= diagnosticsLoadedAt) continue
            statusItems.push({ type: check.id === 'plugins' ? 'plugins' : 'diagnostics', identity: check.id, level: check.status === 'error' ? 'error' : 'warning', text: translate(`health.check.${check.id}`) + '：' + diagnosticDetail(check), page: 'diagnostics' })
          }
          const namesOf = (items) => items.slice(0, 3).join(translate('tabs.alert.join')) + (items.length > 3 ? '…' : '')
          const warn = (type, text, page, identity) => statusItems.push({ type, level: 'warning', text, page, identity })
          const auth = (health?.modelAuthFailures || []).map(item => item.provider).sort()
          for (const provider of auth) warn('auth', translate('overview.authFailed', { names: provider }), 'providers', provider)
          const quota = (health?.quotaQueryFailures || []).filter(item => item.failed >= limits.quota).map(item => item.provider)
          if (features.quotaLookup !== false) {
            for (const provider of quota) warn('quota', translate('alerts.quotaText', { times: limits.quota, names: provider }), 'quota', provider)
          }
          const failedUsage = health?.usageSyncFailure
          if (!usageError && features.modelUsage !== false && failedUsage?.pendingNewSessions > 0 && failedUsage.consecutiveFailures >= limits.usage) warn('usage', translate('alerts.usageText', { times: failedUsage.consecutiveFailures, count: failedUsage.pendingNewSessions }), 'usage')
          if (features.subagentRoute !== false && health?.routeIssue) warn('route', translate('overview.routeInvalid'), 'subagent', [health.routeIssue.provider, health.routeIssue.model])
          for (const [type, summary, key, page] of [['schedule', health?.scheduleFailures, 'overview.scheduleFailed', null], ['skills', features.skillManager !== false && health?.skillFailures, 'overview.skillsFailed', 'skills'], ['incompatible', health?.incompatiblePlugins, 'alerts.incompatibleText', null]]) {
            if (!(summary?.failed > 0)) continue
            const names = namesOf(summary.names || [])
            warn(type, translate(key, { count: summary.failed, times: limits.schedule, names: names ? ` (${names})` : '' }), page)
          }
          const failedPlugins = health?.pluginFailures
          if (failedPlugins?.failed > 0 && (healthSampleAt >= diagnosticsLoadedAt || !diagnostics?.checks?.some(check => check.id === 'plugins'))) {
            const names = failedPlugins.names?.join(translate('tabs.alert.join'))
            warn('plugins', translate('overview.pluginsFailed', { count: failedPlugins.failed, names: names ? ` (${names})` : '' }), compareSemver(version, '0.3.0-rc.1') === -1 ? 'diagnostics' : null)
          }
          if (syncFailures.length) warn('sync', translate('overview.syncFailed'), null)
          const disk = health?.disk
          const gib = 1024 ** 3
          const low = disk?.totalBytes > 0 ? disk.availableBytes < limits.diskGB * gib && disk.availableBytes / disk.totalBytes * 100 < limits.diskPct : disk?.low
          if (low) warn('disk', translate('overview.diskLow', { space: formatMemorySize(disk.availableBytes) }), 'cleanup')
          if (backupLoaded && disk?.totalBytes > 0 && backups.totalBytes > limits.largeGB * gib && backups.totalBytes / disk.totalBytes * 100 > limits.largePct) {
            statusItems.push({ type: 'large', level: 'info', text: translate('alerts.largeText', { size: formatMemorySize(backups.totalBytes), pct: +(100 * backups.totalBytes / disk.totalBytes).toFixed(1) }), page: 'backup' })
          }
          if (['dns', 'timeout', 'connect', 'tls'].includes(updateNetwork?.code)) {
            statusItems.push({ type: 'network', identity: [updateNetwork.kind, updateNetwork.code], level: 'warning', text: translate(`overview.network.${updateNetwork.code}`), retry: true })
          }
          if (permissionAbnormal > 0) warn('permissions', permissionWarning, 'diagnostics')
          if (features.backupMaintenance !== false && restoreCleanupPending) warn('cleanup', translate('backup.cleanupPending'), 'backup')
          if (pendingRestart) statusItems.push({ type: 'restart', identity: installedVersion, level: 'info', text: translate('overview.restartPending'), page: 'restart' })
          if (updateOutdated) statusItems.push({ type: 'update', identity: [dshUpdate?.latest, pluginState?.latest], level: 'info', text: translate('overview.updateAvailable') })
          const expiry = health?.resetCardExpiry
          if (features.quotaLookup !== false && expiry?.count > 0 && expiry.nearest > Date.now()) {
            statusItems.push({ type: 'expiry', identity: [expiry.provider, expiry.nearest], level: 'info', text: translate('overview.cardsExpiring', { days: limits.expiry, count: expiry.count, provider: expiry.provider, date: formatLocalDateTime(expiry.nearest) }), page: 'quota' })
          }
          if (backupLoaded && backups.items.length === 0) statusItems.push({ type: 'empty', level: 'info', text: translate('overview.backupEmpty'), page: 'backup' })
          // createdAt 是备份文件 mtime，不是归档内的快照时间；缺失或无效日期不推断过期。
          else if (backupLoaded && backups.items.every(({ createdAt }) => createdAt && new Date(createdAt).getTime() < Date.now() - limits.old * 86400000)) {
            statusItems.push({ type: 'old', level: 'info', text: translate('overview.backupOld', { days: limits.old }), page: 'backup' })
          }
          const reviewItem = (page) => {
            if (!page || features[MAINTENANCE_TAB_FEATURES[page]] === false || (page === 'providers' && features.modelCatalog === false)) return null
            const primary = page === 'usage' || page === 'quota'
            const modelPage = page === 'subagent' || page === 'providers'
            const label = modelPage ? (page === 'subagent' ? 'tabs.subagentRoute' : 'tabs.providers') : primary ? PRIMARY_TAB_LABELS[page] : MAINTENANCE_TAB_LABELS[page]
            return overviewLinkButton('overview-review-' + page, navigationProps(() => {
              if (!canLeaveModelConfig()) return
              if (modelPage) setModelsTab(page)
              else if (!primary) selectMaintenanceTab(page)
              setActiveTab(modelPage ? 'models' : primary ? page : 'maintenance')
            }), translate('overview.review', { page: translate(label) }))
          }
          const priority = { error: 0, warning: 1, info: 2 }
          const suppressed = []
          const activeAlerts = statusItems.filter(item => {
            item.key = alertKey(item.type, item.identity)
            if (item.level === 'error') return true
            if (disabledAlerts.includes(item.type)) return false
            if (!muted[item.key]) return true
            suppressed.push(item.key)
            return false
          }).sort((a, b) => priority[a.level] - priority[b.level])
          const hiddenCount = suppressed.length
          const moreCount = Math.max(0, activeAlerts.length - 3)
          const expandLabel = translate(alertsExpanded ? 'overview.lessAlerts' : 'overview.moreAlerts', { count: moreCount })
          const observation = {
            health, updateInfo, updateError, updateNetwork, version, installedVersion, backupLoaded,
            permissions, diagnostics, quotaEnabled: features.quotaLookup !== false,
          }
          const resolved = Object.keys(muted).filter(key => {
            const entry = muted[key]
            return entry.until === null && !healthError && !statusItems.some(item => item.key === key)
              && ALERT_RULES[entry.type].observed(observation, key)
          })
          const visibleAlerts = alertsExpanded ? activeAlerts : activeAlerts.slice(0, 3)
          const statusLevel = activeAlerts[0]?.level || (statusItems.length ? 'info' : 'normal')
          const statusText = statusLevel === 'normal'
            ? translate('overview.status.normal')
            : !activeAlerts.length ? translate('alerts.hidden') : translate(`overview.status.${statusLevel}`, { count: activeAlerts.length })
          const overviewStatusBlock = React.createElement('div', { 'data-testid': 'overview-status', style: Object.assign({}, overviewBody, { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', marginBottom: activeAlerts.length === 0 ? '12px' : 0 }) },
            React.createElement('span', { 'aria-hidden': 'true', style: { flex: 'none', width: '10px', height: '10px', ...fullRound('50%'), background: statusLevel === 'normal' ? 'var(--dsh-svc-success)' : statusLevel === 'warning' ? 'var(--dsh-svc-warning)' : statusLevel === 'error' ? 'var(--dsh-svc-danger)' : 'var(--dsh-svc-info)' } }),
            React.createElement('span', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--dsh-svc-text)' } }, statusText),
            React.createElement(AlertRecovery, { resolved: resolved.join(','), clear: restoreAlerts }),
            hiddenCount ? React.createElement('button', { type: 'button', className: svcButtonClass('ghost', 'sm'), 'data-testid': 'overview-restore-alerts', onClick: () => restoreAlerts(suppressed) }, translate('alerts.restoreHidden', { count: hiddenCount })) : null)
          const overviewActionablesBlock = activeAlerts.length === 0
            ? null
            : React.createElement('div', { 'data-testid': 'overview-actionables', style: Object.assign({}, overviewBody, { marginTop: '8px', borderTop: '1px solid var(--dsh-svc-border)' }) },
                visibleAlerts.map((item, index) => {
                  const menuId = `${item.key}-${index}`
                  const menuOpen = alertMenuKey === menuId
                  return React.createElement('div', { key: menuId, style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', padding: '6px 2px', fontSize: '12px', borderTop: index === 0 ? 0 : '1px solid var(--dsh-svc-border)' } },
                    React.createElement('span', { 'aria-hidden': 'true', style: { flex: 'none', width: '7px', height: '7px', ...fullRound('50%'), background: item.level === 'error' ? 'var(--dsh-svc-danger)' : item.level === 'warning' ? 'var(--dsh-svc-warning)' : 'var(--dsh-svc-info)' } }),
                    React.createElement('span', { style: { color: 'var(--dsh-svc-text)', flex: '1 1 160px', minWidth: 0, overflowWrap: 'anywhere' } }, item.text),
                    item.retry ? retryUpdateButton : reviewItem(item.page),
                    item.level === 'error' ? null : React.createElement('div', {
                      ref: menuOpen ? alertMenuRef : undefined,
                      className: 'dshsvc-alert-menu-wrap',
                      onBlur: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setAlertMenuKey(null) },
                      onKeyDown: (event) => {
                        if (!menuOpen || event.key !== 'Escape') return
                        event.stopPropagation()
                        setAlertMenuKey(null)
                        event.currentTarget.querySelector('button')?.focus()
                      },
                    },
                      React.createElement('button', {
                        type: 'button',
                        className: 'dshsvc-alert-menu-trigger',
                        'data-testid': `overview-alert-menu-${index}`,
                        'aria-haspopup': 'menu',
                        'aria-expanded': String(menuOpen),
                        'aria-label': `${translate('overview.alertActions')} · ${item.text}`,
                        title: translate('overview.alertActions'),
                        onClick: () => setAlertMenuKey(menuOpen ? null : menuId),
                      }, overviewGlyph('more')),
                      menuOpen ? React.createElement('div', {
                        role: 'menu',
                        'aria-label': translate('overview.alertActions'),
                        'data-testid': `overview-alert-menu-popup-${index}`,
                        className: 'dshsvc-alert-menu-popup',
                      },
                        React.createElement('button', {
                          type: 'button',
                          role: 'menuitem',
                          className: 'dshsvc-alert-menu-item',
                          'data-testid': `overview-alert-ignore-${index}`,
                          onClick: () => {
                            setAlertMenuKey(null)
                            savePolicy({ ...alertPolicy, muted: { ...muted, [item.key]: { type: item.type, until: null } } })
                          },
                        }, translate('alerts.ignore')),
                        React.createElement('button', {
                          type: 'button',
                          role: 'menuitem',
                          className: 'dshsvc-alert-menu-item',
                          'data-testid': `overview-alert-disable-${index}`,
                          onClick: () => {
                            setAlertMenuKey(null)
                            savePolicy({ ...alertPolicy, disabled: [...disabledAlerts, item.type] })
                          },
                        }, translate('alerts.disable')),
                        React.createElement('div', { role: 'separator', className: 'dshsvc-alert-menu-sep' }),
                        React.createElement('button', {
                          type: 'button',
                          role: 'menuitem',
                          className: 'dshsvc-alert-menu-item',
                          'data-testid': `overview-alert-settings-${index}`,
                          ...navigationProps(() => {
                            setAlertMenuKey(null)
                            setConfigTab('alerts')
                            setActiveTab('configuration')
                          }),
                        }, translate('alerts.title'))) : null))
                }),
                moreCount > 0 ? React.createElement('button', {
                  type: 'button', className: svcButtonClass('ghost', 'sm'), 'data-testid': 'overview-expand-alerts', 'aria-expanded': alertsExpanded,
                  title: expandLabel, 'aria-label': expandLabel,
                  style: { width: '100%', gap: '4px' }, onClick: () => setAlertsExpanded(!alertsExpanded),
                }, overviewGlyph(alertsExpanded ? 'up' : 'down'), alertsExpanded ? null : `+${moreCount}`) : null)
          const fmtOverviewDayKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
          const refreshTitle = (timestamp, scanned = false) => {
            const date = new Date(timestamp)
            if (!timestamp || !Number.isFinite(date.getTime())) return translate('overview.refresh')
            const time = formatLocalDateTime(timestamp)
            return `${translate('overview.refresh')} · ${translate(scanned ? 'overview.storage.scannedAt' : 'overview.updatedAt', { time })}`
          }
          const overviewCardActions = (refreshTestId, busy, onRefresh, gotoTestId, onGoto, title, destination, feedbackId = refreshTestId) => React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flexShrink: 0 } },
            onRefresh
              ? refreshButtonNode({
                  testId: refreshTestId,
                  title,
                  ariaLabel: title,
                  busy,
                  disabled: false,
                  phase: refreshPhaseOf(feedbackId),
                  failureMessage: refreshMessageOf(feedbackId) || translate('overview.widgetLoadFailed'),
                  translate,
                  onClick: () => {
                    void runRefreshFeedback(feedbackId, onRefresh, {
                      busy: busy === true,
                      disabled: false,
                      failureMessage: translate('overview.widgetLoadFailed'),
                    })
                  },
                })
              : null,
            overviewLinkButton(gotoTestId, navigationProps(onGoto), translate(destination)))
          // ── 可选概览组件：今日模型用量（开启后进概览自动同步最新用量，聚焦今日构成与模型排行）──
          const usageSummaryBlock = (features.modelUsage === false || overviewWidgets.enabled.usage !== true) ? null : (() => {
            const snap = usage
            const todayDate = new Date()
            todayDate.setHours(0, 0, 0, 0)
            const todayKey = fmtOverviewDayKey(todayDate)
            const todayDay = snap?.days ? snap.days[todayKey] : null
            const totals = todayDay?.totals || {}
            const inputTokens = Math.max(0, Number(totals.inputTokens) || 0)
            const outputTokens = Math.max(0, Number(totals.outputTokens) || 0)
            const cacheReadTokens = Math.max(0, Number(totals.cacheReadTokens) || 0)
            const cacheWriteTokens = Math.max(0, Number(totals.cacheWriteTokens) || 0)
            const cacheTokens = cacheReadTokens + cacheWriteTokens
            const totalTokens = inputTokens + outputTokens + cacheTokens
            const steps = Math.max(0, Number(totals.steps) || 0)
            const cacheDenom = inputTokens + cacheReadTokens + cacheWriteTokens
            const cacheHitLabel = cacheDenom > 0 ? kpiMeasure(((cacheReadTokens / cacheDenom) * 100).toFixed(1), '%') : kpiUnknown()

            // 聚合今日各项目下的模型消耗，按 Token 总量降序取前 4 个模型。
            const modelMap = new Map()
            for (const project of (Array.isArray(todayDay?.projects) ? todayDay.projects : [])) {
              for (const model of (Array.isArray(project?.models) ? project.models : [])) {
                if (!model || typeof model.id !== 'string' || model.id === '') continue
                const mt = model.totals || {}
                const prev = modelMap.get(model.id) || { id: model.id, steps: 0, input: 0, output: 0, cache: 0, total: 0 }
                const mIn = Math.max(0, Number(mt.inputTokens) || 0)
                const mOut = Math.max(0, Number(mt.outputTokens) || 0)
                const mCache = Math.max(0, Number(mt.cacheReadTokens) || 0) + Math.max(0, Number(mt.cacheWriteTokens) || 0)
                prev.steps += Math.max(0, Number(mt.steps) || 0)
                prev.input += mIn
                prev.output += mOut
                prev.cache += mCache
                prev.total += mIn + mOut + mCache
                modelMap.set(model.id, prev)
              }
            }
            const sortedModels = [...modelMap.values()].filter((m) => m.total > 0 || m.steps > 0).sort((a, b) => b.total - a.total || b.steps - a.steps || a.id.localeCompare(b.id))
            const topModels = sortedModels.slice(0, 4)
            const extraModelsCount = Math.max(0, sortedModels.length - topModels.length)
            const compSegments = [
              { key: 'input', label: translate('usage.input'), value: inputTokens, color: '#79aaf7' },
              { key: 'output', label: translate('usage.output'), value: outputTokens, color: '#f1b35b' },
              { key: 'cache', label: translate('usage.cache'), value: cacheTokens, color: '#48c7b0' },
            ]
            const ready = snap !== null || usageLoadedRef.current
            return React.createElement('div', { key: 'overview-usage-card', 'data-testid': 'overview-usage-card', style: card },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' } },
                React.createElement('div', { style: Object.assign({}, sectionTitle, { margin: 0 }) }, translate('overview.widget.usage')),
                overviewCardActions('overview-refresh-usage', usageBusy, () => usageSyncRef.current?.(true, false) ?? Promise.resolve({ ok: false, skipped: true }), 'overview-goto-usage', () => { if (canLeaveModelConfig()) setActiveTab('usage') }, refreshTitle(snap?.updatedAt), 'overview.openUsage', 'overview-usage')),
              React.createElement('div', { style: overviewBody },
                usageStale && snap !== null
                  ? React.createElement('p', { 'data-testid': 'overview-usage-stale', role: 'status', style: Object.assign({}, hint, { margin: '0 0 8px', color: 'var(--dsw-alias-state-warn-primary)' }) }, translate('overview.refreshStale', { time: formatLocalDateTime(snap?.updatedAt) || '—' }))
                  : null,
                usageError && snap === null
                  ? React.createElement('p', { role: 'alert', style: Object.assign({}, hint, { margin: 0, color: 'var(--dsw-alias-state-error-primary)' }) }, usageError)
                  : !ready
                    ? overviewLoading('usage')
                    : totalTokens === 0 && steps === 0
                      ? React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('overview.usage.emptyToday'))
                      : React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
                React.createElement('div', { className: 'dshsvc-overview-kpis' },
                            React.createElement('div', { style: { minWidth: 0 } },
                              React.createElement('div', { style: statSubStyle }, translate('overview.usage.todayTokens')),
                              React.createElement('div', { className: 'dshsvc-overview-kpi-val' }, kpiTokens(totalTokens, 'overview-token-today'))),
                            React.createElement('div', { style: { minWidth: 0 } },
                              React.createElement('div', { style: statSubStyle }, translate('overview.usage.todaySteps')),
                              React.createElement('div', { className: 'dshsvc-overview-kpi-val' }, Number.isSafeInteger(totals.steps) && totals.steps >= 0 ? steps.toLocaleString('en-US') : kpiUnknown())),
                            React.createElement('div', { style: { minWidth: 0 } },
                              React.createElement('div', { style: statSubStyle }, translate('overview.usage.cacheHit')),
                              React.createElement('div', { className: 'dshsvc-overview-kpi-val' }, cacheHitLabel))),
                          totalTokens > 0
                            ? React.createElement('div', { 'data-testid': 'overview-usage-composition', style: { display: 'grid', gap: '6px' } },
                                React.createElement('div', { 'aria-hidden': 'true', style: { height: '8px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: '2px' } },
                                  compSegments.filter((seg) => seg.value > 0).map((seg) => React.createElement('div', {
                                    key: seg.key,
                                    title: `${seg.label}: ${seg.value.toLocaleString('en-US')}`,
                                    style: { height: '100%', width: (seg.value / totalTokens) * 100 + '%', background: seg.color },
                                  }))),
                                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' } },
                                  compSegments.map((seg) => React.createElement('span', { key: seg.key, style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                                    React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: seg.color, flexShrink: 0 } }),
                                    `${seg.label} `, tokenValue(seg.value), ` (${shareNumber(seg.value, totalTokens)}%)`))))
                            : null,
                          topModels.length > 0
                            ? React.createElement('div', { 'data-testid': 'overview-usage-models', style: { container: 'dshsvc-model-list / inline-size', display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: '7px', paddingTop: '8px', borderTop: '1px solid var(--dsh-svc-border)' } },
                                React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', fontSize: '11.5px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' } },
                                  React.createElement('span', null, translate('overview.usage.topModels')),
                                  extraModelsCount > 0 ? React.createElement('span', { style: { fontWeight: 400, color: 'var(--dsw-alias-label-tertiary)' } }, translate('overview.usage.moreModels', { count: extraModelsCount })) : null),
                                topModels.map((item) => {
                                  const slash = item.id.indexOf('/')
                                  const providerKey = slash > 0 ? item.id.slice(0, slash) : item.id
                                  const sharePct = shareNumber(item.total, totalTokens)
                                  const barW = totalTokens > 0 ? item.total / totalTokens * 100 : 0
                                  return React.createElement('div', { key: item.id, 'data-testid': `overview-usage-model-${item.id}`, style: { display: 'grid', gap: '4px' } },
                                    React.createElement('div', { className: 'dshsvc-overview-model-head' },
                                      React.createElement('span', { className: 'dshsvc-overview-model-name', style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontWeight: 550, color: 'var(--dsw-alias-label-primary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: item.id },
                                        features.modelProviderIcons === false ? null : modelIconNode(providerKey, 13, { flexShrink: 0 }),
                                        React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, item.id)),
                                      React.createElement('span', null, tokenValue(item.total)),
                                      React.createElement('span', null, sharePct === null ? '—' : sharePct + '%'),
                                      React.createElement('span', null, translate('overview.usage.modelCalls', { count: item.steps }))),
                                    React.createElement('div', { 'aria-hidden': 'true', style: { height: '5px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                                      React.createElement('div', { 'data-testid': `overview-usage-share-${item.id}`, style: { height: '100%', width: barW + '%', display: 'flex', overflow: 'hidden', ...fullRound('999px') } },
                                        item.input > 0 ? React.createElement('div', { style: { height: '100%', width: `${(item.input / Math.max(1, item.total)) * 100}%`, background: '#79aaf7' } }) : null,
                                        item.output > 0 ? React.createElement('div', { style: { height: '100%', width: `${(item.output / Math.max(1, item.total)) * 100}%`, background: '#f1b35b' } }) : null,
                                        item.cache > 0 ? React.createElement('div', { style: { height: '100%', width: `${(item.cache / Math.max(1, item.total)) * 100}%`, background: '#48c7b0' } }) : null)))
                                }))
                            : null)))
          })()

          // ── 可选概览组件：近 7 天用量走势（默认关，与今日用量共用自动增量同步）──
          const usageTrendSummaryBlock = (features.modelUsage === false || overviewWidgets.enabled.usageTrend !== true) ? null : (() => {
            const snap = usage
            // 靛蓝与青色柱体区分，用主题前景色调节明暗。
            const trendAccent = 'color-mix(in srgb, #8085ec 65%, var(--dsw-alias-label-primary))'
            const todayDate = new Date()
            todayDate.setHours(0, 0, 0, 0)
            const recent7 = []
            for (let offset = 6; offset >= 0; offset -= 1) {
              const d = new Date(todayDate)
              d.setDate(d.getDate() - offset)
              const key = fmtOverviewDayKey(d)
              const tObj = snap?.days?.[key]?.totals || {}
              const input = Math.max(0, Number(tObj.inputTokens) || 0)
              const output = Math.max(0, Number(tObj.outputTokens) || 0)
              const cache = Math.max(0, Number(tObj.cacheReadTokens) || 0) + Math.max(0, Number(tObj.cacheWriteTokens) || 0)
              recent7.push({ key, label: key.slice(5), input, output, cache, tokens: input + output + cache, steps: Math.max(0, Number(tObj.steps) || 0) })
            }
            const sevenTotal = recent7.reduce((sum, entry) => sum + entry.tokens, 0)
            const avgTokens = Math.round(sevenTotal / 7)
            const peakEntry = recent7.reduce((best, entry) => (entry.tokens > best.tokens ? entry : best), recent7[0])
            const maxTokens = Math.max(1, peakEntry.tokens)
            const hasData = sevenTotal > 0
            const ratioOf = (value) => (hasData && value > 0 ? Math.min(1, value / maxTokens) : 0)
            const linePath = recent7.map((entry, idx) => {
              const x = ((idx + 0.5) / recent7.length) * 100
              const y = (1 - ratioOf(entry.tokens)) * 100
              return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`
            }).join(' ')
            const avgGutter = avgTokens > 0 ? Math.max(42, formatTokenValue(avgTokens).length * 7 + 14) : 0
            const avgPct = hasData ? Math.min(100, (avgTokens / maxTokens) * 100) : 0
            const ready = snap !== null || usageLoadedRef.current
            return React.createElement('div', { key: 'overview-usage-trend-card', 'data-testid': 'overview-usage-trend-card', style: card },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' } },
                React.createElement('div', { style: Object.assign({}, sectionTitle, { margin: 0 }) }, translate('overview.widget.usageTrend')),
                overviewCardActions('overview-refresh-usage-trend', usageBusy, () => usageSyncRef.current?.(true, false) ?? Promise.resolve({ ok: false, skipped: true }), 'overview-goto-usage-trend', () => { if (canLeaveModelConfig()) setActiveTab('usage') }, refreshTitle(snap?.updatedAt), 'overview.openUsage', 'overview-usage')),
              React.createElement('div', { style: overviewBody },
                usageStale && snap !== null
                  ? React.createElement('p', { 'data-testid': 'overview-usage-trend-stale', role: 'status', style: Object.assign({}, hint, { margin: '0 0 8px', color: 'var(--dsw-alias-state-warn-primary)' }) }, translate('overview.refreshStale', { time: formatLocalDateTime(snap?.updatedAt) || '—' }))
                  : null,
                usageError && snap === null
                  ? React.createElement('p', { role: 'alert', style: Object.assign({}, hint, { margin: 0, color: 'var(--dsw-alias-state-error-primary)' }) }, usageError)
                  : !ready
                    ? overviewLoading('trend')
                    : React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                        React.createElement('div', { className: 'dshsvc-overview-kpis' },
                          React.createElement('div', { style: { minWidth: 0 } },
                            React.createElement('div', { style: statSubStyle }, translate('overview.usage.sevenDays')),
                              React.createElement('div', { className: 'dshsvc-overview-kpi-val' }, kpiTokens(sevenTotal, 'overview-token-week'))),
                          React.createElement('div', { style: { minWidth: 0 } },
                            React.createElement('div', { style: statSubStyle }, translate('overview.usageTrend.dailyAvg')),
                              React.createElement('div', { className: 'dshsvc-overview-kpi-val' }, kpiTokens(avgTokens, 'overview-token-average'))),
                          React.createElement('div', { style: { minWidth: 0 } },
                            React.createElement('div', { style: statSubStyle }, translate('overview.usageTrend.peakDay')),
                              React.createElement('div', { className: 'dshsvc-overview-kpi-val' }, peakEntry.tokens > 0 ? React.createElement('span', null, kpiTokens(peakEntry.tokens, 'overview-token-peak'), ' ', React.createElement('span', { className: 'dshsvc-kpi-date' }, `(${peakEntry.label})`)) : kpiUnknown()))),
                        React.createElement('div', { style: { overflowX: 'auto' } },
                          React.createElement('div', { className: 'dshsvc-overview-trend-chart', style: { paddingRight: `${avgGutter}px`, boxSizing: 'content-box', minWidth: `${Math.max(36, ...recent7.map(entry => formatTokenValue(entry.tokens).length * 7 + 10)) * 7}px` } },
                          React.createElement('div', { className: 'dshsvc-overview-trend-plot' },
                            hasData && avgTokens > 0
                              ? React.createElement('div', { 'data-testid': 'overview-usage-trend-avg-line', 'aria-hidden': 'true', style: { position: 'absolute', left: 0, right: 0, bottom: `${avgPct.toFixed(2)}%`, borderTop: '1px dashed var(--dsw-alias-border-l2)', zIndex: 2, pointerEvents: 'none' } },
                                  React.createElement('span', { 'data-testid': 'overview-usage-trend-avg-label', style: { position: 'absolute', left: 'calc(100% + 6px)', transform: 'translateY(-50%)', display: 'grid', textAlign: 'center', lineHeight: 1.35, fontSize: '12px', whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' } },
                                    React.createElement('span', null, translate('overview.usageTrend.avgShort')),
                                    React.createElement('strong', null, formatTokenValue(avgTokens))))
                              : null,
                            // 折线层：列宽无 gap（靠列内 padding 留缝），列心恒为 (i + 0.5) / 7，与 HTML 圆点在任意宽度下逐像素重合。
                            React.createElement('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true', style: { position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', zIndex: 2, pointerEvents: 'none' } },
                              React.createElement('path', { 'data-testid': 'overview-usage-trend-line', d: linePath, fill: 'none', stroke: trendAccent, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', vectorEffect: 'non-scaling-stroke' })),
                            React.createElement('div', { 'data-testid': 'overview-usage-trend-bars', className: 'dshsvc-overview-trend-bars' },
                              recent7.map((entry, idx) => {
                                const ratio = ratioOf(entry.tokens)
                                const yPct = (ratio * 100).toFixed(2)
                                const isToday = idx === recent7.length - 1
                                const isPeak = hasData && entry.tokens === peakEntry.tokens
                                const pointContext = `${entry.key} · ${translate('overview.usage.modelCalls', { count: entry.steps })}${isPeak ? ` · ${translate('overview.usageTrend.peakDay')}` : ''}\n`
                                const dotColor = isPeak ? 'var(--dsh-svc-brand)' : trendAccent
                                const dotSize = isToday || isPeak ? 9 : 7
                                return React.createElement('div', {
                                  key: entry.key,
                                  className: 'dshsvc-overview-trend-col',
                                  title: `${entry.key}: ${entry.tokens.toLocaleString('en-US')} (${entry.steps})`,
                                },
                                  React.createElement('span', { className: 'dshsvc-overview-trend-val', style: { bottom: `calc(${yPct}% + 9px)`, color: isPeak || isToday ? 'var(--dsw-alias-label-primary)' : entry.tokens > 0 ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-tertiary)', fontWeight: isPeak ? 700 : isToday ? 650 : 400 } }, tokenValue(entry.tokens, undefined, pointContext)),
                                  entry.tokens > 0
                                    ? React.createElement('div', { className: 'dshsvc-overview-trend-bar', style: { height: `${yPct}%`, minHeight: '2px' } },
                                        entry.input > 0 ? React.createElement('div', { style: { width: '100%', height: `${(entry.input / entry.tokens) * 100}%`, background: '#79aaf7' } }) : null,
                                        entry.output > 0 ? React.createElement('div', { style: { width: '100%', height: `${(entry.output / entry.tokens) * 100}%`, background: '#f1b35b' } }) : null,
                                        entry.cache > 0 ? React.createElement('div', { style: { width: '100%', height: `${(entry.cache / entry.tokens) * 100}%`, background: '#48c7b0' } }) : null)
                                    : null,
                                  React.createElement('span', {
                                    'aria-hidden': 'true',
                                    className: 'dshsvc-overview-trend-dot',
                                    'data-peak': isPeak, 'data-today': isToday,
                                    style: {
                                      bottom: `${yPct}%`,
                                      width: `${dotSize}px`,
                                      height: `${dotSize}px`,
                                      boxSizing: 'border-box',
                                      border: isToday ? `2px solid ${dotColor}` : undefined,
                                      background: isToday && isPeak ? `radial-gradient(circle, ${dotColor} 1.5px, var(--dsh-svc-raised-bg) 2px)` : isToday ? 'var(--dsh-svc-raised-bg)' : entry.tokens > 0 ? dotColor : 'var(--dsw-alias-border-l2)',
                                      boxShadow: '0 0 0 2px var(--dsh-svc-raised-bg)',
                                    },
                                  }))
                              }))),
                          React.createElement('div', { className: 'dshsvc-overview-trend-dates' },
                            recent7.map((entry, idx) => {
                              const isToday = idx === recent7.length - 1
                              return React.createElement('span', { key: entry.key, className: 'dshsvc-overview-trend-day', style: { color: isToday ? trendAccent : 'var(--dsw-alias-label-tertiary)', fontWeight: isToday ? 650 : 400 } }, entry.label)
                            })))),
                        React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } },
                          [['usage.input', '#79aaf7'], ['usage.output', '#f1b35b'], ['usage.cache', '#48c7b0']].map(([labelKey, color]) => React.createElement('span', { key: labelKey, style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                            React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: color } }),
                            translate(labelKey))),
                          React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                            React.createElement('span', { 'aria-hidden': 'true', style: { width: '12px', height: '2px', borderRadius: '1px', background: trendAccent } }),
                            translate('overview.usageTrend.totalLine')),
                          hasData && avgTokens > 0
                            ? React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                                React.createElement('span', { 'aria-hidden': 'true', style: { width: '12px', height: 0, borderTop: '1.5px dashed var(--dsw-alias-border-l2)' } }),
                                translate('overview.usageTrend.dailyAvg'))
                            : null))))
          })()

          // ── 可选概览组件：空间占用概览（仅读 cleanup-history，绝不触发扫描）──
          const storageSummaryBlock = (features.spaceCleanup === false || overviewWidgets.enabled.storage !== true) ? null : (() => {
            const latest = overviewStorage?.latest || null
            const system = latest?.system || null
            const disk = system?.disk || null
            const totalBytes = Math.max(0, Number(system?.bytes) || 0)
            const totalKnown = Number.isFinite(system?.bytes) && system.bytes >= 0
            const eligibleKnown = Number.isSafeInteger(latest?.eligibleBytes) && latest.eligibleBytes >= 0
            const eligibleBytes = eligibleKnown ? latest.eligibleBytes : 0
            const diskTotalKnown = Number.isFinite(Number(disk?.total)) && Number(disk?.total) > 0
            const diskTotal = diskTotalKnown ? Number(disk.total) : 0
            const diskFreeKnown = Number.isFinite(disk?.free) && disk.free >= 0 && disk.free <= diskTotal
            const diskFree = diskFreeKnown ? Number(disk.free) : null
            const diskAvailKnown = Number.isFinite(disk?.available) && disk.available >= 0 && (!diskFreeKnown || disk.available <= diskFree) && (!diskTotalKnown || disk.available <= diskTotal)
            const diskAvail = diskAvailKnown ? Number(disk.available) : null
            const diskUsed = diskTotalKnown && diskFreeKnown ? Math.max(0, diskTotal - diskFree) : null
            const diskReserved = diskTotalKnown && diskFreeKnown && diskAvailKnown ? Math.max(0, diskFree - diskAvail) : null
            const diskUsedPct = formatSharePct(diskUsed, diskTotal)
            // 三个 KPI 的精确值提示：占比只在数据齐、范围可比（0 ≤ 分子 ≤ 分母）时计算。
            const exactBytesText = (bytes) => translate('overview.storage.exactBytes', { bytes: Math.round(Number(bytes) || 0).toLocaleString('en-US') })
            const totalHint = totalKnown
              ? translate('overview.storage.totalHint', { exact: exactBytesText(totalBytes) })
              : undefined
            const eligibleShare = eligibleKnown && totalKnown && totalBytes > 0 && eligibleBytes <= totalBytes
              ? formatSharePct(eligibleBytes, totalBytes)
              : null
            const eligibleHint = eligibleKnown
              ? translate(eligibleShare === null ? 'overview.storage.eligibleHintNoShare' : 'overview.storage.eligibleHint', {
                  exact: exactBytesText(eligibleBytes), pct: eligibleShare === null ? '' : eligibleShare,
                })
              : undefined
            const diskShare = diskAvailKnown && diskTotalKnown && diskAvail <= diskTotal ? formatSharePct(diskAvail, diskTotal) : null
            const diskFreeHint = diskAvailKnown
              ? translate(diskShare === null ? 'overview.storage.diskFreeHintNoShare' : 'overview.storage.diskFreeHint', {
                  exact: exactBytesText(diskAvail), pct: diskShare === null ? '' : diskShare,
                })
              : undefined
            const scanTime = latest?.scannedAt ? browseTime(latest.scannedAt, translate) : null
            const scannedLabel = scanTime?.label
            // 近 7 天占用变化趋势：合并 history 与 latest 并按 scannedAt 去重，仅取近 7 天快照、按时间升序排列。
            const chartColor = '#22c55e'
            const trendCutoff = Date.now() - 7 * 86400000
            const trendByTime = new Map()
            const pushTrendPoint = (scannedAt, rawBytes) => {
              if (typeof scannedAt !== 'string' || !scannedAt) return
              const ts = Date.parse(scannedAt)
              const bytes = Number(rawBytes)
              if (!Number.isFinite(ts) || !Number.isFinite(bytes) || bytes < 0) return
              if (ts < trendCutoff) return
              trendByTime.set(scannedAt, { scannedAt, ts, bytes })
            }
            if (Array.isArray(overviewStorage?.history)) {
              for (const entry of overviewStorage.history) pushTrendPoint(entry?.scannedAt, entry?.bytes)
            }
            pushTrendPoint(latest?.scannedAt, system?.bytes)
            const trendPoints = Array.from(trendByTime.values()).sort((a, b) => a.ts - b.ts).slice(-28)
            const hasTrend = trendPoints.length >= 2
            // 趋势点提示统一走共享 ChartTooltip：宽高实测前先用估算尺寸选方向。
            const storageTrendTip = storageChartTip.tip && storageChartTip.tip.testId === 'overview-storage-trend-tooltip' ? storageChartTip.tip : null
            const storageTrendTooltip = storageTrendTip && storageTrendTip.data
              ? React.createElement(ChartTooltip, { tip: storageTrendTip, testId: 'overview-storage-trend-tooltip' },
                  React.createElement(React.Fragment, null,
                    chartTooltipHeader(storageTrendTip.data.time),
                    chartTooltipRow(translate('overview.storage.tipSize'), storageTrendTip.data.size, { bold: true }),
                    chartTooltipRow(storageTrendTip.data.first ? translate('overview.storage.pointFirst') : translate('overview.storage.tipDelta'), storageTrendTip.data.first ? '' : storageTrendTip.data.delta)))
              : null
            const trendBlock = (() => {
              let deltaBadge = null
              if (hasTrend) {
                const firstVal = trendPoints[0].bytes
                const lastVal = trendPoints[trendPoints.length - 1].bytes
                const delta = lastVal - firstVal
                const flat = Math.abs(delta) < 1024 * 1024
                const sign = delta > 0 ? '+' : delta < 0 ? '-' : ''
                const pctText = firstVal > 0 ? ` (${sign}${Math.round((Math.abs(delta) / firstVal) * 1000) / 10}%)` : ''
                const change = `${sign}${formatSize(Math.abs(delta))}${pctText}`
                const scanLabel = point => `${formatShortDate(point.scannedAt)} ${formatClockTime(point.scannedAt)} · ${formatSize(point.bytes)}`
                const title = translate('overview.storage.trendHint', { first: scanLabel(trendPoints[0]), last: scanLabel(trendPoints[trendPoints.length - 1]), change })
                deltaBadge = React.createElement('span', {
                  'data-testid': 'overview-storage-trend-badge', className: 'dshsvc-number-hint', title,
                  style: { ...(flat ? svcBadgeStyle('neutral') : storageTrendBadgeStyle(delta)), cursor: 'help' },
                }, flat ? translate('overview.storage.trendFlat') : change)
              }
              const header = React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', minWidth: 0, flexWrap: 'wrap' } },
                  React.createElement('span', { style: { fontSize: '11.5px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' } }, translate('overview.storage.trendTitle')),
                  hasTrend ? React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', fontVariantNumeric: 'tabular-nums' } }, translate('overview.storage.trendSamples', { count: trendPoints.length })) : null),
                deltaBadge)
              if (!hasTrend) {
                const only = trendPoints[0] || null
                const onlyTime = only ? `${formatShortDate(only.ts)} ${formatClockTime(only.ts)}` : ''
                return React.createElement('div', { 'data-testid': 'overview-storage-trend', style: { display: 'grid', gap: '6px', paddingTop: '9px', borderTop: '1px solid var(--dsh-svc-border)' } },
                  header,
                  only
                    ? React.createElement('div', { style: { position: 'relative', height: '26px', display: 'flex', alignItems: 'center', padding: '0 4px', borderBottom: '1px solid var(--dsw-alias-border-l2)' } },
                        React.createElement('div', {
                          'data-testid': 'overview-storage-trend-point-0',
                          ...storageChartTip.bind({
                            id: 'storage-trend-0', testId: 'overview-storage-trend-tooltip',
                            data: { time: onlyTime, size: formatSize(only.bytes), delta: translate('overview.storage.pointFirst'), first: true },
                            estimate: { width: 210, height: 110 },
                          }),
                          style: { position: 'absolute', right: 0, top: 0, bottom: 0, width: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
                        },
                          React.createElement('span', {
                            'aria-hidden': 'true',
                            style: { width: '8px', height: '8px', ...fullRound('50%'), background: 'var(--dsh-svc-raised-bg)', border: `2px solid ${chartColor}`, boxSizing: 'border-box' },
                          })))
                    : null,
                  React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', ...statSubStyle } },
                    React.createElement('span', null, translate('overview.storage.trendFew')),
                    only ? React.createElement('span', { style: { fontVariantNumeric: 'tabular-nums' } }, `${onlyTime} · ${formatSize(only.bytes)}`) : null),
                  storageTrendTooltip)
              }
              const values = trendPoints.map((pt) => pt.bytes)
              const minBytes = Math.min(...values)
              const maxBytes = Math.max(...values)
              const spread = maxBytes - minBytes
              const pad = spread > 0 ? spread * 0.16 : Math.max(maxBytes * 0.05, 1)
              const axisMin = Math.max(0, minBytes - pad)
              const axisMax = maxBytes + pad
              const axisSpan = Math.max(1, axisMax - axisMin)
              const firstTs = trendPoints[0].ts
              const lastTs = trendPoints[trendPoints.length - 1].ts
              const tsSpan = lastTs - firstTs
              const xPctOf = (pt, idx) => (tsSpan > 0 ? ((pt.ts - firstTs) / tsSpan) * 100 : (idx / (trendPoints.length - 1)) * 100)
              const yPctOf = (bytes) => ((axisMax - bytes) / axisSpan) * 100
              const coords = trendPoints.map((pt, idx) => {
                const prevBytes = idx > 0 ? trendPoints[idx - 1].bytes : null
                const stepDelta = prevBytes === null ? null : pt.bytes - prevBytes
                return { pt, x: xPctOf(pt, idx), y: yPctOf(pt.bytes), stepDelta }
              })
              const linePath = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(2)} ${c.y.toFixed(2)}`).join(' ')
              const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(2)} 100 L ${coords[0].x.toFixed(2)} 100 Z`
              const gradId = 'dshsvc-storage-trend-grad'
              // 同行日期：同年一般 MM-DD，跨年补年份；同一天保留时分。
              const pad2 = (value) => String(value).padStart(2, '0')
              const monthDay = (ts) => {
                const date = new Date(ts)
                return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
              }
              const crossYear = new Date(firstTs).getFullYear() !== new Date(lastTs).getFullYear()
              const dayText = (ts) => crossYear ? formatShortDate(ts) : monthDay(ts)
              const sameDay = formatShortDate(firstTs) === formatShortDate(lastTs)
              const startLabel = sameDay ? formatClockTime(firstTs) : dayText(firstTs)
              const midTs = tsSpan >= 2 * 86400000 ? firstTs + tsSpan / 2 : null
              const midLabel = midTs !== null ? dayText(midTs) : null
              const startAxis = startLabel
              const endAxis = sameDay ? formatClockTime(lastTs) : dayText(lastTs)
              const showMid = midLabel !== null && midLabel !== startAxis && midLabel !== endAxis
              const axisTickStyle = { fontSize: '12px', lineHeight: 1.1, color: 'var(--dsw-alias-label-tertiary)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
              return React.createElement('div', { 'data-testid': 'overview-storage-trend', style: { display: 'grid', gap: '6px', paddingTop: '9px', borderTop: '1px solid var(--dsh-svc-border)' } },
                header,
                React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: '8px', alignItems: 'stretch' } },
                  // 左侧 Y 轴极值刻度（HTML 等宽排布，避免 SVG 文本拉伸变形）。
                  React.createElement('div', { 'aria-hidden': 'true', style: { display: 'flex', flexDirection: 'column', justifyContent: 'space-between', alignItems: 'flex-end', height: '76px', padding: '1px 0' } },
                    React.createElement('span', { style: axisTickStyle }, formatSize(maxBytes)),
                    spread > 0 ? React.createElement('span', { style: axisTickStyle }, formatSize(minBytes)) : null),
                  React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 } },
                    React.createElement('div', { style: { position: 'relative', height: '76px', borderBottom: '1px solid var(--dsw-alias-border-l2)', borderRadius: '2px 2px 0 0' } },
                      React.createElement('div', { style: { position: 'absolute', inset: '0 6px' } },
                        React.createElement('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true', style: { position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' } },
                          React.createElement('defs', null,
                            React.createElement('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' },
                              React.createElement('stop', { offset: '0%', stopColor: chartColor, stopOpacity: 0.24 }),
                              React.createElement('stop', { offset: '100%', stopColor: chartColor, stopOpacity: 0.02 }))),
                          React.createElement('path', { d: areaPath, fill: `url(#${gradId})` }),
                          React.createElement('path', { 'data-testid': 'overview-storage-trend-line', d: linePath, fill: 'none', stroke: chartColor, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', vectorEffect: 'non-scaling-stroke' })),
                        coords.map((c, idx) => {
                          const isLast = idx === coords.length - 1
                          const size = isLast ? 8 : 6
                          const timeText = `${formatShortDate(c.pt.ts)} ${formatClockTime(c.pt.ts)}`
                          const changeText = c.stepDelta === null
                            ? translate('overview.storage.pointFirst')
                            : c.stepDelta === 0
                              ? translate('overview.storage.trendFlat')
                              : `${c.stepDelta > 0 ? '+' : '-'}${formatSize(Math.abs(c.stepDelta))}`
                          return React.createElement('div', {
                            key: c.pt.scannedAt,
                            'data-testid': `overview-storage-trend-point-${idx}`,
                            ...storageChartTip.bind({
                              id: `storage-trend-${idx}`, testId: 'overview-storage-trend-tooltip',
                              data: { time: timeText, size: formatSize(c.pt.bytes), delta: changeText, first: c.stepDelta === null },
                              estimate: { width: 210, height: 110 },
                            }),
                            style: { position: 'absolute', left: `${c.x.toFixed(2)}%`, top: 0, bottom: 0, width: '18px', transform: 'translateX(-50%)', zIndex: 2 },
                          },
                            React.createElement('span', {
                              'aria-hidden': 'true',
                              style: {
                                position: 'absolute',
                                left: '50%',
                                top: `${c.y.toFixed(2)}%`,
                                width: `${size}px`,
                                height: `${size}px`,
                                transform: 'translate(-50%, -50%)',
                                ...fullRound('50%'),
                                // 最新点空心（描边），其余采样点实心；两者都带自身圆环以免被面积吞没。
                                background: isLast ? 'var(--dsh-svc-raised-bg)' : chartColor,
                                border: isLast ? `2px solid ${chartColor}` : 0,
                                boxSizing: 'border-box',
                                boxShadow: isLast ? 'none' : '0 0 0 2px var(--dsh-svc-raised-bg)',
                              },
                            }))
                        }))),
                    React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', padding: '0 2px' } },
                      React.createElement('span', { 'data-testid': 'overview-storage-trend-start', style: axisTickStyle }, startAxis),
                      showMid ? React.createElement('span', { 'data-testid': 'overview-storage-trend-mid', style: axisTickStyle }, midLabel) : null,
                      React.createElement('span', { 'data-testid': 'overview-storage-trend-end', style: Object.assign({}, axisTickStyle, { color: 'var(--dsw-alias-label-secondary)', fontWeight: 600 }) }, endAxis)))), storageTrendTooltip)
            })()
            const diskUsedSegments = diskUsageSegments(diskUsed, diskTotal).map(({ upToPct, widthPct, color }) =>
              React.createElement('div', { key: upToPct, style: { height: '100%', width: `${widthPct}%`, background: color } }))
            const storageDiskTip = storageChartTip.tip && storageChartTip.tip.testId === 'overview-storage-disk-tooltip' ? storageChartTip.tip : null
            const storageDiskTooltip = storageDiskTip && storageDiskTip.data
              ? React.createElement(ChartTooltip, { tip: storageDiskTip, testId: 'overview-storage-disk-tooltip' },
                  React.createElement(React.Fragment, null,
                    chartTooltipHeader(translate('overview.storage.diskBarTitle')),
                    chartTooltipRow(translate('overview.storage.diskTotalLabel'), storageDiskTip.data.total),
                    chartTooltipRow(translate('overview.storage.diskUsedLabel'), storageDiskTip.data.used),
                    storageDiskTip.data.reserved !== null
                      ? chartTooltipRow(translate('overview.storage.diskReservedLabel'), storageDiskTip.data.reserved, { color: '#9b7bf5' })
                      : null,
                    chartTooltipRow(translate('overview.storage.diskAvailLabel'), storageDiskTip.data.avail),
                    React.createElement('div', { style: { marginTop: '4px', fontSize: '11px', fontWeight: 500, color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'normal' } },
                      translate('overview.storage.diskReservedNote'))))
              : null
            return React.createElement('div', { key: 'overview-storage-card', 'data-testid': 'overview-storage-card', style: card },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' } },
                React.createElement('div', { style: Object.assign({}, sectionTitle, { margin: 0 }) }, translate('overview.widget.storage')),
                overviewCardActions('overview-refresh-storage', overviewStorageBusy, () => reloadOverviewStorage(), 'overview-goto-storage', () => jumpToMaintenance('cleanup'), refreshTitle(latest?.scannedAt, true), 'overview.openStorage')),
              React.createElement('div', { style: overviewBody },
                overviewStorageError && system
                  ? React.createElement('p', { 'data-testid': 'overview-storage-stale', role: 'status', style: Object.assign({}, hint, { margin: '0 0 8px', color: 'var(--dsw-alias-state-warn-primary)' }) }, translate('overview.refreshStale', { time: formatLocalDateTime(latest?.scannedAt) || '—' }))
                  : null,
                overviewStorageError && !system
                  ? React.createElement('p', { style: Object.assign({}, hint, { margin: 0, color: 'var(--dsw-alias-state-error-primary)' }) }, overviewStorageError)
                  : !overviewStorageReady && !system
                    ? overviewLoading('storage')
                    : !system
                      ? React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('overview.storage.empty'))
                      : React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                          React.createElement('div', { className: 'dshsvc-overview-kpis' },
                            React.createElement('div', { style: { minWidth: 0 } },
                              React.createElement('div', { style: statSubStyle }, translate('overview.storage.total')),
                              React.createElement('div', { 'data-testid': 'overview-storage-total', className: 'dshsvc-overview-kpi-val dshsvc-number-hint', title: totalHint }, kpiBytes(totalKnown ? totalBytes : null))),
                            React.createElement('div', { style: { minWidth: 0 } },
                              React.createElement('div', { style: statSubStyle }, translate('overview.storage.eligible')),
                              React.createElement('div', { 'data-testid': 'overview-storage-eligible', className: 'dshsvc-overview-kpi-val dshsvc-number-hint', title: eligibleHint, style: { color: eligibleBytes > 0 ? 'var(--dsh-svc-brand)' : 'var(--dsw-alias-label-primary)' } }, kpiBytes(eligibleKnown ? eligibleBytes : null))),
                            React.createElement('div', { style: { minWidth: 0 } },
                              React.createElement('div', { style: statSubStyle }, translate('overview.storage.diskFree')),
                              React.createElement('div', { 'data-testid': 'overview-storage-disk-free', className: 'dshsvc-overview-kpi-val dshsvc-number-hint', title: diskFreeHint }, kpiBytes(diskAvail)))),
                          diskTotalKnown && diskUsed !== null
                            ? React.createElement('div', {
                                'data-testid': 'overview-storage-disk-bar',
                                ...storageChartTip.bind({
                                  id: 'storage-disk-bar', testId: 'overview-storage-disk-tooltip',
                                  data: {
                                    total: formatSize(diskTotal),
                                    used: `${formatSize(diskUsed)} (${formatSharePct(diskUsed, diskTotal) || '—'})`,
                                    reserved: diskReserved !== null ? formatSize(diskReserved) : null,
                                    avail: diskAvailKnown ? `${formatSize(diskAvail)} (${diskShare || '—'})` : '—',
                                  },
                                  estimate: { width: 240, height: 160 },
                                }),
                                style: { display: 'grid', gap: '4px' },
                              },
                                React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px 8px', flexWrap: 'wrap', fontSize: '11px' } },
                                  React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, translate('overview.storage.diskUsage', { total: formatSize(diskTotal), pct: diskUsedPct === null ? '—' : diskUsedPct })),
                                  scannedLabel ? React.createElement('span', { title: scanTime.title, style: { color: 'var(--dsw-alias-label-tertiary)', fontVariantNumeric: 'tabular-nums' } }, translate('overview.storage.scannedAt', { time: scannedLabel })) : null),
                                React.createElement('div', { 'aria-hidden': 'true', style: { height: '6px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex' } },
                                  ...diskUsedSegments,
                                  diskReserved !== null && diskReserved > 0 ? React.createElement('div', { style: { height: '100%', width: `${Math.min(100, (diskReserved / diskTotal) * 100)}%`, background: '#9b7bf5' } }) : null))
                            : (scannedLabel ? React.createElement('div', { title: scanTime.title, style: statSubStyle }, translate('overview.storage.scannedAt', { time: scannedLabel })) : null),
                          trendBlock,
                          storageDiskTooltip)))
          })()

          // ── 可选概览组件：仓库提交活跃度（按自然年切换 GitHub 式热力图 + 仓库分布）──
          const gitActivitySummaryBlock = (overviewWidgets.enabled.gitActivity !== true || features.gitActivity === false) ? null : (() => {
            const rawData = overviewGit
            const nowDate = new Date()
            nowDate.setHours(0, 0, 0, 0)
            const currentYear = nowDate.getFullYear()
            const displayYear = Number.isInteger(gitYear) ? gitYear : currentYear
            // 只把与当前所选年份一致的数据当作本范围数字；切换年份的旧响应/旧快照不得冒充新值。
            const data = rawData && rawData.year === displayYear ? rawData : null
            const repoList = Array.isArray(data?.repos) ? data.repos : []
            const repoNameById = new Map(repoList.map((r) => [r.id, r.name]))
            const dayMap = data && data.days && typeof data.days === 'object' ? data.days : {}
            const activeRepo = gitSelectedRepo && repoNameById.has(gitSelectedRepo) ? gitSelectedRepo : null
            const availableYears = (Array.isArray(rawData?.years) && rawData.years.length > 0
              ? Array.from(new Set(rawData.years))
              : [currentYear]).sort((a, b) => a - b)
            const rangeStart = new Date(displayYear, 0, 1)
            const yearEnd = new Date(displayYear, 11, 31)
            const activeEnd = displayYear === currentYear ? nowDate : yearEnd
            const startKey = fmtOverviewDayKey(rangeStart)
            const endKey = fmtOverviewDayKey(activeEnd)

            // 聚合所选自然年内的各仓库提交数与每日提交数（支持单仓库筛选）。
            const repoTotals = new Map()
            let totalCommits = 0
            let maxDayCommits = 0
            const rangeDates = []
            for (let d = new Date(rangeStart); d.getTime() <= activeEnd.getTime(); d.setDate(d.getDate() + 1)) {
              const key = fmtOverviewDayKey(d)
              const bucket = dayMap[key]
              let dayTotal = 0
              if (bucket && bucket.repos && typeof bucket.repos === 'object') {
                for (const [repoId, rawCount] of Object.entries(bucket.repos)) {
                  const count = Math.max(0, Number(rawCount) || 0)
                  if (count <= 0) continue
                  repoTotals.set(repoId, (repoTotals.get(repoId) || 0) + count)
                  if (activeRepo === null || activeRepo === repoId) dayTotal += count
                }
              }
              totalCommits += dayTotal
              if (dayTotal > maxDayCommits) maxDayCommits = dayTotal
              rangeDates.push({ date: new Date(d), key, count: dayTotal, repos: bucket?.repos || null })
            }
            const streakIsCurrent = displayYear === currentYear
            const streakInfo = computeGitStreak(rangeDates, { currentYear: streakIsCurrent })
            const streakLabel = translate(streakIsCurrent ? 'overview.git.streak' : 'overview.git.streakYearEnd', { days: streakInfo.streak })
            const streakTitle = translate(streakIsCurrent ? 'overview.git.streakTitle' : 'overview.git.streakYearEndTitle', {
              days: streakInfo.streak,
              longest: streakInfo.longest,
              active: streakInfo.activeDays,
              max: streakInfo.maxDay,
            })

            const rankedRepos = Array.from(repoTotals.entries())
              .filter(([, count]) => count > 0)
              .map(([id, commits]) => ({ id, name: repoNameById.get(id) || id, commits }))
              .sort((a, b) => b.commits - a.commits || a.name.localeCompare(b.name))
            const activeRepoCount = activeRepo !== null ? (repoTotals.get(activeRepo) > 0 ? 1 : 0) : rankedRepos.length
            const topRepoCommits = rankedRepos.length > 0 ? Math.max(1, rankedRepos[0].commits) : 1
            const visibleRepos = gitReposExpanded ? rankedRepos : rankedRepos.slice(0, 8)
            const hiddenRepoCount = Math.max(0, rankedRepos.length - 8)

            // 固定铺满整年（1/1–12/31），切换年份时列宽稳定不跳动；未来日期隐藏占位。
            const gitLocale = currentUiLocale()
            const monthFmt = new Intl.DateTimeFormat(gitLocale, { month: 'short' })
            const weekdayFmt = new Intl.DateTimeFormat(gitLocale, { weekday: 'short' })
            const weekdays = Array.from({ length: 7 }, (_, i) => weekdayFmt.format(new Date(2024, 0, 1 + i)))
            const rangeByKey = new Map(rangeDates.map((entry) => [entry.key, entry]))
            const gridStart = new Date(rangeStart)
            const startDow = (gridStart.getDay() + 6) % 7
            gridStart.setDate(gridStart.getDate() - startDow)
            const columns = []
            let lastMonth = -1
            let lastMonthCol = -10
            for (let cursor = new Date(gridStart); cursor.getTime() <= yearEnd.getTime();) {
              const colIdx = columns.length
              const colDays = []
              let monthLabel = ''
              for (let row = 0; row < 7; row += 1) {
                const cellDate = new Date(cursor)
                const key = fmtOverviewDayKey(cellDate)
                const inRange = cellDate.getTime() >= rangeStart.getTime() && cellDate.getTime() <= activeEnd.getTime()
                const inYear = cellDate.getFullYear() === displayYear
                if (inYear && cellDate.getMonth() !== lastMonth && (cellDate.getDate() <= 7 || colIdx === 0) && colIdx - lastMonthCol >= 3) {
                  lastMonth = cellDate.getMonth()
                  lastMonthCol = colIdx
                  monthLabel = monthFmt.format(cellDate)
                }
                const info = inRange ? rangeByKey.get(key) : null
                colDays.push({ key, date: cellDate, inRange, count: info?.count || 0, repos: info?.repos || null })
                cursor.setDate(cursor.getDate() + 1)
              }
              columns.push({ key: colDays[0].key, monthLabel, days: colDays })
            }
            // 低提交量时每次最多升一档。
            const levelOf = (count) => Math.min(count, activityLevel(count, maxDayCommits))
            const formatDayTip = (cell) => {
              const head = cell.count > 0
                ? translate('overview.git.dayTip', { date: cell.key, count: cell.count.toLocaleString() })
                : translate('overview.git.dayEmpty', { date: cell.key })
              if (!cell.repos || cell.count <= 0) return head
              const rows = Object.entries(cell.repos)
                .filter(([id, n]) => Number(n) > 0 && (activeRepo === null || activeRepo === id))
                .map(([id, n]) => [repoNameById.get(id) || id, Number(n)])
                .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
              const shown = rows.slice(0, 8).map(([name, n]) => `${name}: ${n}`)
              if (rows.length > 8) shown.push(translate('overview.git.moreRepos', { count: rows.length - 8 }))
              return shown.length > 0 ? `${head}\n${shown.join('\n')}` : head
            }
            const activeGitTip = chartTip.tip && chartTip.tip.testId === 'overview-git-tooltip' ? chartTip.tip : null

            const yearSelectorNode = availableYears.length > 1
              ? React.createElement('div', { 'data-testid': 'overview-git-years', className: 'dshsvc-git-years', role: 'group', 'aria-label': translate('overview.git.yearLabel') },
                  availableYears.map((y) => React.createElement('button', {
                    key: y,
                    type: 'button',
                    className: 'dshsvc-git-year-btn',
                    'data-testid': `overview-git-year-${y}`,
                    'aria-pressed': y === displayYear,
                    onClick: () => { if (y !== displayYear) { chartTip.hide(); gitScrollPendingRef.current = true; setGitYear(y) } },
                  }, String(y))))
              : null
            const gitRefreshId = 'overview-refresh-git'
            const refreshBtn = refreshButtonNode({
              testId: gitRefreshId,
              title: refreshTitle(data?.generatedAt),
              ariaLabel: refreshTitle(data?.generatedAt),
              busy: overviewGitBusy,
              disabled: false,
              phase: refreshPhaseOf(gitRefreshId),
              failureMessage: refreshMessageOf(gitRefreshId) || translate('overview.widgetLoadFailed'),
              translate,
              onClick: () => {
                void runRefreshFeedback(gitRefreshId, () => reloadOverviewGit(true), {
                  busy: overviewGitBusy,
                  disabled: false,
                  failureMessage: translate('overview.widgetLoadFailed'),
                })
              },
            })
            const colTrack = { gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }

            return React.createElement('div', { key: 'overview-git-card', 'data-testid': 'overview-git-card', style: card },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' } },
                React.createElement('div', { style: Object.assign({}, sectionTitle, { margin: 0 }) }, translate('overview.widget.gitActivity')),
                refreshBtn),
              React.createElement('div', { style: overviewBody },
                data && overviewGitError
                  ? React.createElement('p', { 'data-testid': 'overview-git-stale', role: 'status', style: Object.assign({}, hint, { margin: '0 0 8px', color: 'var(--dsw-alias-state-warn-primary)' }) }, translate('overview.refreshStale', { time: formatLocalDateTime(data?.generatedAt) || '—' }))
                  : null,
                !data && overviewGitError
                  ? React.createElement(React.Fragment, null,
                      yearSelectorNode,
                      React.createElement('p', { style: Object.assign({}, hint, { margin: 0, color: 'var(--dsw-alias-state-error-primary)' }) }, overviewGitError))
                  : !data
                    ? React.createElement(React.Fragment, null,
                        yearSelectorNode,
                        overviewLoading('git'))
                    : data.available === false
                      ? React.createElement(React.Fragment, null,
                          yearSelectorNode,
                          React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('overview.git.unavailable')))
                      : repoList.length === 0
                        ? React.createElement(React.Fragment, null,
                            yearSelectorNode,
                            React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('overview.git.emptyRepos')))
                        : React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                            React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                              React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                                React.createElement('span', { style: { fontSize: '12.5px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums' } },
                                  activeRepo !== null
                                    ? translate('overview.git.summaryFiltered', { year: displayYear, repo: repoNameById.get(activeRepo) || activeRepo, count: totalCommits.toLocaleString() })
                                    : translate('overview.git.summary', { year: displayYear, count: totalCommits.toLocaleString(), repos: activeRepoCount.toLocaleString() })),
                                React.createElement('span', { 'data-testid': 'overview-git-streak', title: streakTitle, style: { fontSize: '11.5px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' } }, streakLabel),
                                activeRepo !== null
                                  ? React.createElement('button', {
                                      type: 'button',
                                      'data-testid': 'overview-git-clear-filter',
                                      style: svcBadgeStyle('info', { border: 0, cursor: 'pointer' }),
                                      onClick: () => setGitSelectedRepo(null),
                                    }, translate('overview.git.clearFilter'))
                                  : null),
                              yearSelectorNode),
                            React.createElement('div', { className: 'dshsvc-git-frame' },
                              React.createElement('div', { className: 'dshsvc-git-scroll-wrap' },
                              React.createElement('div', { className: 'dshsvc-git-scroll', ref: gitScrollRef, onScroll: handleGitScroll },
                                React.createElement('div', { className: 'dshsvc-git-matrix' },
                                  React.createElement('div', { 'aria-hidden': 'true' }),
                                  React.createElement('div', { 'aria-hidden': 'true', className: 'dshsvc-git-months', style: colTrack },
                                    columns.map((col) => React.createElement('span', {
                                      key: `m-${col.key}`,
                                      style: { fontSize: '9.5px', lineHeight: '14px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' },
                                    }, col.monthLabel))),
                                  React.createElement('div', { 'aria-hidden': 'true', className: 'dshsvc-git-weekdays' },
                                    // 隔行写字（周一/三/五/日），与用量打卡图的标签口径一致。
                                    weekdays.map((label, row) => React.createElement('span', { key: row }, row % 2 === 0 ? label : ''))),
                                  React.createElement('div', { 'data-testid': 'overview-git-heatmap', role: 'img', 'aria-label': translate('overview.git.gridLabel', { start: startKey, end: endKey }), className: 'dshsvc-git-grid', style: colTrack },
                                    columns.map((col) => React.createElement('div', { key: col.key, className: 'dshsvc-git-col' },
                                      col.days.map((cell) => {
                                        if (!cell.inRange) {
                                          return React.createElement('div', { key: cell.key, className: 'dshsvc-git-cell', style: { visibility: 'hidden' } })
                                        }
                                        const level = levelOf(cell.count)
                                        const tip = formatDayTip(cell)
                                        const cellId = `git-${cell.key}`
                                        const cellTip = chartTip.bind({
                                          id: cellId,
                                          testId: 'overview-git-tooltip',
                                          data: { key: cell.key, count: cell.count, repos: cell.repos },
                                          estimate: { width: 260, height: 190 },
                                        })
                                        const cellHovered = activeGitTip !== null && activeGitTip.id === cellId
                                        return React.createElement('div', {
                                          key: cell.key,
                                          className: 'dshsvc-git-cell',
                                          'data-testid': `overview-git-cell-${cell.key}`,
                                          'data-value': cell.count,
                                          'data-level': level,
                                          'aria-label': tip.replace(/\n/g, ' '),
                                          ...cellTip,
                                          style: {
                                            background: heatColors[level],
                                            boxShadow: heatBorder,
                                            ...(cellHovered ? { outline: '1px solid var(--dsw-alias-label-primary)', outlineOffset: '1px' } : {}),
                                          },
                                        })
                                      })))))),
                              gitScrollFade.left ? React.createElement('span', { 'data-testid': 'overview-git-fade-left', 'aria-hidden': 'true', className: 'dshsvc-git-fade dshsvc-git-fade-left' }) : null,
                              gitScrollFade.right ? React.createElement('span', { 'data-testid': 'overview-git-fade-right', 'aria-hidden': 'true', className: 'dshsvc-git-fade dshsvc-git-fade-right' }) : null),
                              // 口径描述随图例一起靠右，图例仍锚最右缘。
                              React.createElement('div', { style: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } },
                                React.createElement('span', null, translate('overview.git.scopeHint')),
                                React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                                  React.createElement('span', null, translate('usage.heatmap.less')),
                                  heatColors.map((background, lvl) => React.createElement('span', { key: lvl, 'data-testid': `overview-git-legend-${lvl}`, style: { width: '10px', height: '10px', borderRadius: '2px', background, boxShadow: heatBorder } })),
                                  React.createElement('span', null, translate('usage.heatmap.more'))))),
                            React.createElement('div', { 'data-testid': 'overview-git-repos', style: { display: 'grid', gap: '2px', paddingTop: '2px' } },
                              React.createElement('div', { style: { fontSize: '11.5px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', marginBottom: '2px' } },
                                translate('overview.git.repoTitle', { count: rankedRepos.length })),
                              rankedRepos.length === 0
                                ? React.createElement('div', { style: Object.assign({}, hint, { margin: 0 }) }, translate('overview.git.noCommits'))
                                : visibleRepos.map((repo, idx) => {
                                    const selected = activeRepo === repo.id
                                    const barPct = Math.max(3, Math.round((repo.commits / topRepoCommits) * 100))
                                    const barOpacity = Math.max(0.6, 1 - idx * 0.055)
                                    return React.createElement('button', {
                                      key: repo.id,
                                      type: 'button',
                                      className: 'dshsvc-git-repo-row',
                                      'data-testid': `overview-git-repo-${repo.name}`,
                                      'aria-pressed': selected,
                                      onClick: () => setGitSelectedRepo((cur) => (cur === repo.id ? null : repo.id)),
                                    },
                                      React.createElement('span', { style: { fontSize: '12px', fontWeight: selected ? 650 : 550, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }, title: repo.name }, repo.name),
                                      React.createElement('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, translate('overview.git.commits', { count: repo.commits.toLocaleString() })),
                                      React.createElement('div', { className: 'dshsvc-git-repo-bar', 'aria-hidden': 'true', style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                                        React.createElement('div', { style: { height: '100%', width: `${barPct}%`, ...fullRound('999px'), background: heatColors[3], opacity: barOpacity } })))
                                  }),
                              hiddenRepoCount > 0
                                ? React.createElement('button', {
                                    type: 'button',
                                    style: Object.assign({}, toggle, { padding: '4px 2px 0' }),
                                    onClick: () => setGitReposExpanded((v) => !v),
                                  }, controlGlyph('expand', gitReposExpanded), `${translate(gitReposExpanded ? 'overview.git.collapseRepos' : 'overview.git.expandRepos', { count: hiddenRepoCount })}`)
                                : null))),
              chartTip.tip && chartTip.tip.testId === 'overview-git-tooltip'
                ? React.createElement(ChartTooltip, { tip: chartTip.tip, testId: 'overview-git-tooltip' }, (() => {
                    const tipData = chartTip.tip.data || {}
                    const tipCount = Math.max(0, Number(tipData.count) || 0)
                    const tipCell = { key: tipData.key, count: tipCount, repos: tipData.repos || null }
                    const tipAria = formatDayTip(tipCell).replace(/\n/g, ' ')
                    const repoRows = tipCount > 0 && tipData.repos && typeof tipData.repos === 'object'
                      ? Object.entries(tipData.repos)
                          .filter(([id, n]) => Number(n) > 0 && (activeRepo === null || activeRepo === id))
                          .map(([id, n]) => [repoNameById.get(id) || id, Number(n)])
                          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                      : []
                    const rows = [
                      chartTooltipHeader(String(tipData.key || '')),
                      chartTooltipRow(translate('overview.git.commitsLabel'), tipCount.toLocaleString(), { bold: true, ariaLabel: tipAria }),
                      ...repoRows.slice(0, 8).map(([name, count], index) => chartTooltipRow(name, count.toLocaleString(), { key: `repo-${index}` })),
                    ]
                    if (repoRows.length > 8) {
                      rows.push(React.createElement('div', { key: 'more-repos', style: { marginTop: '3px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('overview.git.moreRepos', { count: repoRows.length - 8 })))
                    }
                    return rows
                  })())
                : null)
          })()

          // ── 概览组件自定义面板（紧凑芯片显隐 + 整栏拖拽实时预览 + 1/2 格宽度 + 前后移动 + 快捷隐藏 + 恢复默认）──
          const availableWidgetDefs = OVERVIEW_WIDGET_DEFS.filter((def) => def.feature === null || features[def.feature] !== false)
          const availableWidgetSet = new Set(availableWidgetDefs.map((def) => def.id))
          const activeWidgetOrder = widgetDragOrder || overviewWidgets.order
          const orderedAvailableIds = activeWidgetOrder.filter((id) => availableWidgetSet.has(id))
          const enabledAvailableCount = availableWidgetDefs.filter((def) => overviewWidgets.enabled[def.id] === true).length
          const columns = overviewTier === 'wide' ? 3 : overviewTier === 'dual' ? 2 : 1
          const commitOverviewWidgets = (next) => {
            const normalized = normalizeOverviewWidgetLayout(next)
            editedOverview.current = normalized
            setOverviewLayoutReady(true)
            setOverviewWidgets(normalized)
            writeOverviewWidgetLayout(normalized)
          }
          const toggleOverviewWidget = (id) => {
            if (REQUIRED_OVERVIEW_WIDGETS.has(id)) return
            commitOverviewWidgets(Object.assign({}, overviewWidgets, {
              enabled: Object.assign({}, overviewWidgets.enabled, { [id]: overviewWidgets.enabled[id] !== true }),
            }))
          }
          const setOverviewWidgetSpan = (id, span) => {
            if (REQUIRED_OVERVIEW_WIDGETS.has(id) || !availableWidgetSet.has(id) || ![1, 2, 3].includes(span)) return
            if (overviewWidgets.spans[id] === span) return
            commitOverviewWidgets(Object.assign({}, overviewWidgets, {
              spans: Object.assign({}, overviewWidgets.spans, { [id]: span }),
            }))
          }
          const reorderOrderList = (orderList, fromId, toId) => {
            if (!availableWidgetSet.has(fromId) || !availableWidgetSet.has(toId) || fromId === toId) return orderList
            const next = orderList.slice()
            const idxFrom = next.indexOf(fromId)
            const idxTo = next.indexOf(toId)
            if (idxFrom < 0 || idxTo < 0) return orderList
            next.splice(idxFrom, 1)
            next.splice(idxTo, 0, fromId)
            return next
          }
          const reorderOverviewWidgetTo = (fromId, toId) => {
            const nextOrder = reorderOrderList(overviewWidgets.order, fromId, toId)
            if (nextOrder === overviewWidgets.order) return
            commitOverviewWidgets(Object.assign({}, overviewWidgets, { order: nextOrder }))
          }
          const moveOverviewWidget = (id, delta) => {
            const idx = displayWidgetIds.indexOf(id)
            const target = displayWidgetIds[idx + delta]
            if (idx < 0 || target === undefined || target === id) return false
            reorderOverviewWidgetTo(id, target)
            return true
          }
          // 卡片拖动排序（自定义模式）：按住卡片顶栏任意非按钮区域或手柄并捕获指针，移动超过 4px 后
          // 按网格内各卡片的实际矩形命中目标（落在间隙取最近的一张），实时预览重排位置并带防抖冷却，
          // 松开时提交一次；取消（Esc / cancel / 丢失捕获）还原拖动前顺序、不提交。指针靠近最近滚动
          // 祖先的上下边缘时随移动事件滚动，长页面也能把卡片拖到视野之外。
          const scrollAncestor = (node) => {
            for (let cur = node && node.parentElement; cur; cur = cur.parentElement) {
              if (!(cur.scrollHeight > cur.clientHeight)) continue
              const root = typeof document !== 'undefined' && cur === document.scrollingElement
              if (root || (typeof getComputedStyle === 'function' && /auto|scroll/.test(getComputedStyle(cur).overflowY))) return cur
            }
            return null
          }
          const gridTarget = (e, scroll) => {
            const grid = e.currentTarget
            if (!grid || typeof grid.getBoundingClientRect !== 'function' || !grid.children) return null
            const bounds = grid.getBoundingClientRect()
            const { clientX: x, clientY: y } = e
            if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null
            if (scroll) {
              const scroller = scrollAncestor(grid)
              const frame = scroller ? scroller.getBoundingClientRect() : null
              if (frame && scroller.scrollHeight > scroller.clientHeight) {
                if (y < frame.top + 48) scroller.scrollTop -= 14
                else if (y > frame.bottom - 48) scroller.scrollTop += 14
              }
            }
            let nearest = null
            let distance = Number.POSITIVE_INFINITY
            for (const cell of grid.children) {
              const id = cell.dataset?.widget
              if (!id) continue
              const rect = cell.getBoundingClientRect()
              const gap = Math.max(rect.left - x, x - rect.right, rect.top - y, y - rect.bottom, 0)
              if (gap < distance) { nearest = id; distance = gap }
              if (gap === 0) break
            }
            return nearest
          }
          const startCardDrag = (id, e) => {
            if (e.button !== 0 || e.isPrimary === false || widgetDrag.current) return
            const grid = typeof e.currentTarget?.closest === 'function' ? e.currentTarget.closest('.dshsvc-overview-grid') : null
            if (!grid) return
            if (typeof grid.setPointerCapture === 'function') {
              try { grid.setPointerCapture(e.pointerId) } catch (_) {}
            }
            e.preventDefault()
            const initialOrder = overviewWidgets.order.slice()
            widgetDrag.current = {
              id,
              pointerId: e.pointerId,
              captureEl: grid,
              x: e.clientX,
              y: e.clientY,
              moved: false,
              initialOrder,
              previewOrder: initialOrder,
              cooldown: null,
            }
            setWidgetDragId(id)
          }
          const moveCardDrag = (e) => {
            const drag = widgetDrag.current
            if (!drag || drag.pointerId !== e.pointerId) return
            if (!drag.moved && Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) < 4) return
            drag.moved = true
            e.preventDefault()
            const target = gridTarget(e, true)
            setWidgetDropId(target)
            if (!target || target === drag.id) {
              if (target === null) drag.cooldown = null
              return
            }
            if (drag.cooldown && drag.cooldown.id === target) {
              if (Math.hypot(e.clientX - drag.cooldown.x, e.clientY - drag.cooldown.y) < 28) return
            }
            const nextOrder = reorderOrderList(drag.previewOrder, drag.id, target)
            if (nextOrder !== drag.previewOrder) {
              drag.previewOrder = nextOrder
              drag.cooldown = { id: target, x: e.clientX, y: e.clientY }
              setWidgetDragOrder(nextOrder)
            }
          }
          const finishCardDrag = (e, commit) => {
            const drag = widgetDrag.current
            if (!drag || drag.pointerId !== e.pointerId) return
            widgetDrag.current = null
            releaseDragCapture(drag)
            setWidgetDragId(null)
            setWidgetDropId(null)
            setWidgetDragOrder(null)
            if (!commit || !drag.moved) return
            let finalOrder = drag.previewOrder
            if (finalOrder === drag.initialOrder) {
              const fallbackTarget = gridTarget(e, false)
              if (fallbackTarget && fallbackTarget !== drag.id) {
                finalOrder = reorderOrderList(drag.initialOrder, drag.id, fallbackTarget)
              }
            }
            if (finalOrder !== drag.initialOrder) {
              commitOverviewWidgets(Object.assign({}, overviewWidgets, { order: finalOrder }))
            }
          }
          const CARD_DRAG_IGNORE_SELECTOR = 'button,a,input,select,textarea,summary,[role="button"],[role="switch"]'
          const cardSurfaceDragProps = (id) => ({
            onPointerDown: (e) => {
              if (e.target && typeof e.target.closest === 'function' && e.target.closest(CARD_DRAG_IGNORE_SELECTOR)) return
              startCardDrag(id, e)
            },
          })
          // 手柄同时是键盘入口：聚焦后 ↑↓←→ 按顺序移动一位，焦点随卡片新位置恢复。
          const cardGripProps = (id) => ({
            onPointerDown: (e) => {
              e.stopPropagation?.()
              startCardDrag(id, e)
            },
            onKeyDown: (e) => {
              const delta = (e.key === 'ArrowUp' || e.key === 'ArrowLeft') ? -1
                : (e.key === 'ArrowDown' || e.key === 'ArrowRight') ? 1 : 0
              if (delta === 0) return
              e.preventDefault()
              // 只有真的移动了才登记回焦，否则会在下一次无关的顺序变化时突然抢焦点。
              if (moveOverviewWidget(id, delta)) focusGripId.current = id
            },
          })
          const resetOverviewWidgets = () => {
            // 显式保存默认值，避免下次打开时再次套用后台模板。
            commitOverviewWidgets({ ...defaultOverviewWidgetLayout(), shortcuts: overviewWidgets.shortcuts })
          }

          const overviewCustomizePanel = !overviewCustomizeOpen ? null : React.createElement('div', {
            key: 'overview-customize-panel',
            'data-testid': 'overview-customize-panel',
            className: 'dshsvc-overview-customize-bar',
          },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
              React.createElement('div', { style: { minWidth: 0, flex: '1 1 220px' } },
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                  React.createElement('span', { style: { fontSize: '13px', fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, translate('overview.customize.title')),
                  React.createElement('span', { style: svcBadgeStyle('info') }, `${enabledAvailableCount} / ${availableWidgetDefs.length}`)),
                React.createElement('div', { style: { marginTop: '2px', fontSize: '11.5px', lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary)' } }, translate('overview.customize.hint'))),
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                React.createElement('button', { type: 'button', 'data-testid': 'overview-customize-reset', onClick: resetOverviewWidgets, className: svcButtonClass('ghost', 'sm') }, translate('overview.customize.reset')),
                React.createElement('button', { type: 'button', 'data-testid': 'overview-customize-done', onClick: () => setOverviewCustomizeOpen(false), className: svcButtonClass('primary', 'sm') }, translate('overview.customize.done')))),
            React.createElement('div', { 'data-testid': 'overview-customize-list', className: 'dshsvc-overview-widget-chips' },
              availableWidgetDefs.filter(({ id }) => !REQUIRED_OVERVIEW_WIDGETS.has(id)).map(({ id }) => {
                const isOn = overviewWidgets.enabled[id] === true
                const label = translate(`overview.widget.${id}`)
                const desc = translate(`overview.widget.${id}Desc`)
                return React.createElement('div', {
                  key: id,
                  'data-testid': `overview-widget-item-${id}`,
                  className: 'dshsvc-overview-widget-chip',
                  'data-enabled': isOn ? 'true' : 'false',
                },
                  React.createElement('button', {
                    type: 'button',
                    role: 'switch',
                    'aria-checked': isOn,
                    'aria-label': label,
                    title: desc,
                    'data-testid': `overview-widget-toggle-${id}`,
                    className: 'dshsvc-overview-widget-chip-btn',
                    onClick: () => toggleOverviewWidget(id),
                  },
                    React.createElement('span', { className: 'dshsvc-chip-icon', 'aria-hidden': 'true', style: { display: 'inline-flex', alignItems: 'center', flexShrink: 0 } },
                      React.createElement(TabIcon, { name: OVERVIEW_WIDGET_ICONS[id] || 'overview' })),
                    React.createElement('span', null, label)))
              })))

          // 常用入口：聚合模型、维护、配置三个主标签下全部已启用的二级子页，支持经右上角 ⋯ 菜单自由勾选与排序。
          const allShortcutItems = [
            ...visibleModelTabs.map((item) => ({ ...item, group: 'models' })),
            ...maintenanceTabs.map((item) => ({ ...item, group: 'maintenance' })),
            ...CONFIG_TABS.map((item) => ({ ...item, group: 'configuration' })),
          ]
          const shortcutById = new Map(allShortcutItems.map((item) => [item.id, item]))
          const rawSelectedShortcuts = Array.isArray(overviewWidgets.shortcuts) ? overviewWidgets.shortcuts : DEFAULT_OVERVIEW_SHORTCUTS
          const selectedShortcutItems = rawSelectedShortcuts.map((id) => shortcutById.get(id)).filter(Boolean)
          const selectedShortcutSet = new Set(selectedShortcutItems.map((item) => item.id))
          const unselectedShortcutItems = allShortcutItems.filter((item) => !selectedShortcutSet.has(item.id))
          const updateOverviewShortcuts = (nextIds) => {
            const base = { order: overviewWidgets.order, enabled: overviewWidgets.enabled, spans: overviewWidgets.spans }
            commitOverviewWidgets(nextIds === null ? base : Object.assign(base, { shortcuts: nextIds }))
            overviewShortcutsBackend.persist({ shortcuts: nextIds ?? DEFAULT_OVERVIEW_SHORTCUTS })
          }
          const toggleOverviewShortcut = (id) => {
            const current = selectedShortcutItems.map((item) => item.id)
            const next = selectedShortcutSet.has(id) ? current.filter((item) => item !== id) : [...current, id]
            updateOverviewShortcuts(next)
          }
          const moveOverviewShortcut = (id, delta) => {
            const current = selectedShortcutItems.map((item) => item.id)
            const idx = current.indexOf(id)
            const target = idx + delta
            if (idx < 0 || target < 0 || target >= current.length) return
            const [moved] = current.splice(idx, 1)
            current.splice(target, 0, moved)
            updateOverviewShortcuts(current)
          }
          const openShortcutItem = (item) => {
            if (item.group === 'maintenance') return jumpToMaintenance(item.id)
            if (item.group === 'models') {
              if (canLeaveModelConfig()) { setModelsTab(item.id); setActiveTab('models') }
              return
            }
            if (canLeaveModelConfig()) { setConfigTab(item.id); setActiveTab('configuration') }
          }
          const widgetNodes = {
            status: React.createElement('div', { key: 'overview-widget-status', 'data-testid': 'overview-widget-status' }, overviewStatusBlock, overviewActionablesBlock),
            runtime: containerInfoBlock,
            version: versionBlock,
            errors: modelErrors.length > 0 || toolErrors.length > 0 ? overviewErrorsBlock : null,
            usage: usageSummaryBlock,
            usageTrend: usageTrendSummaryBlock,
            storage: storageSummaryBlock,
            gitActivity: gitActivitySummaryBlock,
            quota: React.createElement(OverviewQuotaSnapshot, { translate, icons: features.modelProviderIcons !== false, navigation: navigationProps(() => setActiveTab('quota')) }),
            actions: allShortcutItems.length ? React.createElement('div', { 'data-testid': 'overview-quick-actions' },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '12px' } },
                React.createElement('div', { style: Object.assign({}, sectionTitle, { margin: 0 }) }, translate('overview.widget.actions')),
                React.createElement('div', {
                  ref: actionsMenuOpen ? actionsMenuRef : undefined,
                  className: 'dshsvc-alert-menu-wrap',
                  onBlur: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setActionsMenuOpen(false) },
                  onKeyDown: (event) => {
                    if (!actionsMenuOpen || event.key !== 'Escape') return
                    event.stopPropagation()
                    setActionsMenuOpen(false)
                    event.currentTarget.querySelector('button')?.focus()
                  },
                },
                  React.createElement('button', {
                    type: 'button',
                    className: 'dshsvc-alert-menu-trigger',
                    'data-testid': 'overview-actions-menu',
                    'aria-haspopup': 'dialog',
                    'aria-expanded': String(actionsMenuOpen),
                    'aria-label': translate('overview.actions.menu'),
                    title: translate('overview.actions.menu'),
                    onClick: () => setActionsMenuOpen((open) => !open),
                  }, overviewGlyph('more')),
                  actionsMenuOpen ? React.createElement('div', {
                    role: 'dialog',
                    'aria-label': translate('overview.actions.menu'),
                    'data-testid': 'overview-actions-popover',
                    className: 'dshsvc-actions-popover',
                  },
                    React.createElement('div', { className: 'dshsvc-actions-pop-head' },
                      React.createElement('span', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, translate('overview.actions.menu')),
                      React.createElement('button', {
                        type: 'button',
                        'data-testid': 'overview-actions-reset',
                        className: svcButtonClass('ghost', 'xs'),
                        onClick: () => updateOverviewShortcuts(null),
                      }, translate('overview.customize.reset'))),
                    selectedShortcutItems.length > 0 ? React.createElement(React.Fragment, null,
                      React.createElement('div', { className: 'dshsvc-actions-pop-section' }, translate('overview.actions.selected')),
                      selectedShortcutItems.map((item, idx) => {
                        const label = translate(item.labelKey)
                        return React.createElement('div', { key: item.id, className: 'dshsvc-actions-pop-row', 'data-testid': `overview-actions-row-${item.id}` },
                          React.createElement('button', {
                            type: 'button',
                            role: 'switch',
                            'aria-checked': true,
                            'aria-label': translate('overview.actions.toggle', { name: label }),
                            'data-testid': `overview-actions-toggle-${item.id}`,
                            className: 'dshsvc-actions-pop-toggle',
                            onClick: () => toggleOverviewShortcut(item.id),
                          },
                            React.createElement(TabIcon, { name: OVERVIEW_SHORTCUT_ICONS[item.id] || item.id }),
                            React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, label)),
                          React.createElement('button', {
                            type: 'button',
                            className: 'dshsvc-overview-card-action',
                            'data-testid': `overview-actions-up-${item.id}`,
                            'aria-label': translate('overview.actions.moveUp', { name: label }),
                            title: translate('overview.actions.moveUp', { name: label }),
                            disabled: idx === 0,
                            onClick: () => moveOverviewShortcut(item.id, -1),
                          }, '↑'),
                          React.createElement('button', {
                            type: 'button',
                            className: 'dshsvc-overview-card-action',
                            'data-testid': `overview-actions-down-${item.id}`,
                            'aria-label': translate('overview.actions.moveDown', { name: label }),
                            title: translate('overview.actions.moveDown', { name: label }),
                            disabled: idx === selectedShortcutItems.length - 1,
                            onClick: () => moveOverviewShortcut(item.id, 1),
                          }, '↓'))
                      })) : null,
                    unselectedShortcutItems.length > 0 ? React.createElement(React.Fragment, null,
                      selectedShortcutItems.length > 0 ? React.createElement('div', { className: 'dshsvc-alert-menu-sep' }) : null,
                      React.createElement('div', { className: 'dshsvc-actions-pop-section' }, translate('overview.actions.available')),
                      unselectedShortcutItems.map((item) => {
                        const label = translate(item.labelKey)
                        return React.createElement('div', { key: item.id, className: 'dshsvc-actions-pop-row', 'data-testid': `overview-actions-row-${item.id}` },
                          React.createElement('button', {
                            type: 'button',
                            role: 'switch',
                            'aria-checked': false,
                            'aria-label': translate('overview.actions.toggle', { name: label }),
                            'data-testid': `overview-actions-toggle-${item.id}`,
                            className: 'dshsvc-actions-pop-toggle',
                            onClick: () => toggleOverviewShortcut(item.id),
                          },
                            React.createElement('span', { 'aria-hidden': 'true', style: { display: 'inline-flex', alignItems: 'center', opacity: 0.65, flexShrink: 0 } },
                              React.createElement(TabIcon, { name: OVERVIEW_SHORTCUT_ICONS[item.id] || item.id })),
                            React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, label)))
                      })) : null) : null)),
              selectedShortcutItems.length > 0
                ? React.createElement('div', { className: 'dshsvc-overview-actions' }, selectedShortcutItems.map((item) => React.createElement('button', {
                    type: 'button', key: item.id, 'data-testid': `overview-shortcut-${item.id}`, className: svcButtonClass('neutral'),
                    ...navigationProps(() => openShortcutItem(item)),
                  }, React.createElement(TabIcon, { name: OVERVIEW_SHORTCUT_ICONS[item.id] || item.id }), translate(item.labelKey))))
                : React.createElement('div', { 'data-testid': 'overview-actions-empty', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                    React.createElement('span', { style: Object.assign({}, hint, { margin: 0 }) }, translate('overview.actions.empty')),
                    React.createElement('button', { type: 'button', className: svcButtonClass('ghost', 'sm'), onClick: () => updateOverviewShortcuts(null) }, translate('overview.customize.reset')))) : null,
          }
          const enabledWidgetIds = orderedAvailableIds.filter((id) => overviewWidgets.enabled[id] === true)
          // 非编辑态下无内容卡片（如近期无报错）自动隐藏；编辑态下保留占位，方便调整其顺序与宽度。
          const displayWidgetIds = overviewCustomizeOpen
            ? enabledWidgetIds
            : enabledWidgetIds.filter((id) => widgetNodes[id] != null)
          // 保持拖拽顺序，逐行装入；三列下用六条轨道兼容末行两张等宽卡。
          const rowWidths = cardRowWidths(displayWidgetIds, columns, overviewCustomizeOpen, id => overviewWidgets.spans[id])
          const renderedWidgets = displayWidgetIds.map((id, index) => {
            const prefSpan = overviewWidgets.spans[id]
            const rowColumns = rowWidths.get(id)
            const size = prefSpan >= rowColumns ? 'full' : rowColumns === 2 ? 'half'
              : prefSpan === 2 ? 'two-thirds' : 'third'
            const isAutoFilled = size === 'full' && prefSpan < columns
            const isPlaceholder = widgetNodes[id] == null
            const label = translate(`overview.widget.${id}`)
            return React.createElement('div', Object.assign({
              key: id,
              className: 'dshsvc-overview-cell',
              'data-widget': id,
              'data-span': size,
              'data-span-pref': String(prefSpan),
              'data-span-auto': isAutoFilled ? 'true' : undefined,
              'data-placeholder': isPlaceholder ? 'true' : undefined,
              'data-dragging': widgetDragId === id ? 'true' : undefined,
              'data-drop-target': widgetDropId === id && widgetDragId !== id ? 'true' : undefined,
            }, overviewCustomizeOpen ? cardSurfaceDragProps(id) : null),
              overviewCustomizeOpen ? React.createElement('div', {
                className: 'dshsvc-overview-card-bar',
                'data-testid': `overview-card-bar-${id}`,
              },
                React.createElement('button', Object.assign({
                  type: 'button', className: 'dshsvc-overview-card-grip', 'data-testid': `overview-card-grip-${id}`,
                  'aria-label': translate('overview.card.grip', { name: label }),
                  'aria-keyshortcuts': 'ArrowUp ArrowDown ArrowLeft ArrowRight',
                  ref: (node) => { gripRefs.current[id] = node },
                }, cardGripProps(id)), '⋮⋮'),
                React.createElement('span', { className: 'dshsvc-overview-card-title' }, label),
                React.createElement('div', { className: 'dshsvc-overview-card-actions' },
                  columns > 1 && !REQUIRED_OVERVIEW_WIDGETS.has(id) ? React.createElement('div', {
                    className: 'dshsvc-overview-span-group', role: 'group',
                    'aria-label': translate('overview.card.spanGroup', { name: label }),
                    'data-testid': `overview-card-span-${id}`,
                  }, Array.from({ length: columns }, (_, i) => {
                    const span = i + 1
                    return React.createElement('button', {
                      key: span, type: 'button', className: 'dshsvc-overview-span-btn',
                      'data-testid': `overview-card-span-${span}-${id}`,
                      'aria-pressed': Math.min(prefSpan, columns) === span,
                      title: translate(`overview.card.span${span}`),
                      onClick: () => setOverviewWidgetSpan(id, span),
                    }, translate(`overview.card.span${span}`))
                  })) : null,
                  React.createElement('button', {
                    type: 'button',
                    className: 'dshsvc-overview-card-action',
                    'data-testid': `overview-card-move-prev-${id}`,
                    'aria-label': translate('overview.card.movePrev', { name: label }),
                    title: translate('overview.card.movePrev', { name: label }),
                    disabled: index === 0,
                    onClick: () => moveOverviewWidget(id, -1),
                  }, '↑'),
                  React.createElement('button', {
                    type: 'button',
                    className: 'dshsvc-overview-card-action',
                    'data-testid': `overview-card-move-next-${id}`,
                    'aria-label': translate('overview.card.moveNext', { name: label }),
                    title: translate('overview.card.moveNext', { name: label }),
                    disabled: index === displayWidgetIds.length - 1,
                    onClick: () => moveOverviewWidget(id, 1),
                  }, '↓'),
                  REQUIRED_OVERVIEW_WIDGETS.has(id) ? null : React.createElement('button', {
                    type: 'button',
                    className: 'dshsvc-overview-card-action',
                    'data-testid': `overview-card-hide-${id}`,
                    'aria-label': translate('overview.card.hide', { name: label }),
                    title: translate('overview.card.hide', { name: label }),
                    onClick: () => toggleOverviewWidget(id),
                  }, '×')))
              : null,
              isPlaceholder
                ? React.createElement('div', { 'data-testid': `overview-widget-placeholder-${id}`, className: 'dshsvc-overview-placeholder' },
                    translate(id === 'errors' ? 'overview.card.placeholder.errors' : 'overview.card.placeholder.generic'))
                : widgetNodes[id])
          })

          return React.createElement('div', { 'data-testid': 'overview-widgets-container', ref: overviewRef, 'data-tier': overviewTier, 'data-arrange': overviewCustomizeOpen ? 'true' : undefined },
            overviewCustomizePanel,
            React.createElement('div', { className: 'dshsvc-overview-grid',
              ...(overviewCustomizeOpen ? gridDragProps(widgetDragId, moveCardDrag, finishCardDrag) : {}),
            }, renderedWidgets))
      }
      return { OverviewSection }
    }
