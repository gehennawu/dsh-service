    // 「用量统计」主标签页组件（总览 KPI、主趋势图、模型明细表、热力日历/打卡图、预测卡片）：
    // 自 ServicePanel 拆出并下沉用量页局部筛选、滚动与浮层状态。
    function createUsageSection({
      useTranslation, currentUiLocale, formatShortDate, formatLocalDateTime,
      refreshButtonNode, UsageForecast, controlGlyph,
      USAGE_FORMAT_KEY, USAGE_FAILURE_DISMISS_KEY,
    }) {
      const { useState, useEffect, useRef } = React
      function UsageSection({
        features, usage, usageBusy, usageError, usageStale, refreshUsage,
        usageProject, setUsageProject, chineseUnits, setTokenUnits,
        formatTokenValue, tokenValue, formatSharePct,
        card, hint, row, toggle,
      }) {
        const translate = useTranslation()
        const [, setUsageIconTick] = useState(0)
        const [usageFailureDetails, setUsageFailureDetails] = useState(false)
        // 已关闭的跳过会话告警：存失败集合指纹（而非布尔），空串/null 表示未关闭。
        // 与「维护子页记忆」同法：先默认值，mount 后从 localStorage 读回，避免渲染期副作用。
        const [usageFailureDismissed, setUsageFailureDismissed] = useState(null)
        // 热力块维度切换：'day' = 每日日历（默认），'hour' = 打卡图（星期 × 小时）。
        const [heatScope, setHeatScope] = useState('day')
        // 每日日历按自然年展示（与仓库提交活跃度卡片同一套年份切换口径）。
        const [usageHeatYear, setUsageHeatYear] = useState(() => new Date().getFullYear())
        const heatScrollRef = useRef(null)
        const heatScrollPendingRef = useRef(true)
        const [heatScrollFade, setHeatScrollFade] = useState({ left: false, right: false })
        const [usageProjectsExpanded, setUsageProjectsExpanded] = useState(false)
        const usageDataCacheRef = useRef(null)
        const [modelsOpen, setModelsOpen] = useState(false)
        // 模型列表口径：today=仅今日（默认，v0.31 用户点名）/ week=近 7 天 / all=宿主索引内全部日期累计。
        const [modelScope, setModelScope] = useState('today')
        const [usageRange, setUsageRange] = useState('7')
        const chartTip = useChartTooltip(`${usageProject}|${heatScope}|${usageHeatYear}`)
        const inlineTab = { background: 'transparent', color: 'var(--dsw-alias-label-secondary)', border: 0, borderBottom: '2px solid transparent', padding: '8px 10px', cursor: 'pointer', fontSize: '13px', fontWeight: 550, transition: 'color 120ms, border-color 120ms' }
        const inlineTabActive = { color: 'var(--dsw-alias-brand-primary)', borderBottom: '2px solid var(--dsw-alias-brand-primary)', fontWeight: 700 }
        // 模型列表头部的紧凑口径切换：沿用下划线标签语言，但按 11px 行高缩比。
        const compactTab = Object.assign({}, inlineTab, { padding: '3px 6px', fontSize: '11px' })
        // 跳过会话告警的关闭记忆：mount 时读回（与维护子页记忆同法），读失败按未关闭处理。
        useEffect(() => {
          try { setUsageFailureDismissed(localStorage.getItem(USAGE_FAILURE_DISMISS_KEY)) } catch (_) { setUsageFailureDismissed(null) }
        }, [])
        useEffect(() => {
          setUsageFailureDetails(false)
        }, [usage])
        // 模型统计页图标兜底依赖 quotaStore（如手动适配的 CLIProxyAPI）：快照更新时触发重绘，不主动发 RPC。
        useEffect(() => {
          if (features.modelProviderIcons === false) return undefined
          return quotaStore.subscribe(() => setUsageIconTick((tick) => tick + 1))
        }, [features.modelProviderIcons])
        // 日用量日历整年视图的横向滚动定位/渐隐：当前年滚到今天，往年停在 1 月。
        const updateUsageHeatScrollFade = (node) => {
          if (!node) return
          let left = false
          let right = false
          try {
            const scrollLeft = Number(node.scrollLeft) || 0
            const scrollWidth = Number(node.scrollWidth) || 0
            const clientWidth = Number(node.clientWidth) || 0
            const max = Math.max(0, scrollWidth - clientWidth)
            const cells = typeof node.querySelectorAll === 'function' ? node.querySelectorAll('[data-testid^="usage-heatmap-cell-"]') : null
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
          setHeatScrollFade((current) => (current.left === left && current.right === right ? current : { left, right }))
        }
        const positionUsageHeatScroll = (node) => {
          if (!node) return
          try {
            const now = new Date()
            const pad = (value) => String(value).padStart(2, '0')
            const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
            let cell = null
            if (typeof node.querySelector === 'function') {
              try { cell = node.querySelector(`[data-testid="usage-heatmap-cell-${todayKey}"]`) } catch (_) {}
            }
            if (cell && typeof cell.getBoundingClientRect === 'function' && typeof node.getBoundingClientRect === 'function') {
              const scrollRect = node.getBoundingClientRect()
              const cellRect = cell.getBoundingClientRect()
              const delta = cellRect.right - (scrollRect.right - 4)
              if (Number.isFinite(delta)) node.scrollLeft = Math.max(0, (Number(node.scrollLeft) || 0) + delta)
            } else {
              // 往年视图没有今天的格子；回到年初即可。
              node.scrollLeft = 0
            }
          } catch (_) {}
          updateUsageHeatScrollFade(node)
        }
        const handleUsageHeatScroll = (event) => {
          updateUsageHeatScrollFade(event && event.currentTarget ? event.currentTarget : heatScrollRef.current)
        }
        useEffect(() => {
          if (heatScope === 'day') heatScrollPendingRef.current = true
        }, [heatScope, usageHeatYear])
        useEffect(() => {
          const node = heatScrollRef.current
          if (!node) return undefined
          if (heatScrollPendingRef.current) {
            heatScrollPendingRef.current = false
            positionUsageHeatScroll(node)
          } else {
            updateUsageHeatScrollFade(node)
          }
          const onResize = () => updateUsageHeatScrollFade(heatScrollRef.current)
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('resize', onResize)
            return () => window.removeEventListener('resize', onResize)
          }
          return undefined
        }, [usage, usageHeatYear, usageProject, heatScope])
          const dateKey = (date) => {
            const digits = (value) => String(value).padStart(2, '0')
            return `${date.getFullYear()}-${digits(date.getMonth() + 1)}-${digits(date.getDate())}`
          }
          // 'YYYY-MM-DD' → 本地零点 Date；形状或取值非法时返回 null（与热力块同一条口径，避免两处解析漂移）。
          const parseLocalDayKey = (key) => {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null
            const [year, month, day] = key.split('-').map(Number)
            const date = new Date(year, month - 1, day)
            return dateKey(date) === key ? date : null
          }
          const usageToday = new Date()
          usageToday.setHours(0, 0, 0, 0)
          const todayDayKey = dateKey(usageToday)
          const recentUsageDay = (offset) => {
            const date = new Date(usageToday)
            date.setDate(date.getDate() - offset)
            return date
          }
          const usageSegments = [
            ['inputTokens', 'usage.input', '#79aaf7'],
            ['outputTokens', 'usage.output', '#f1b35b'],
            ['cacheTokens', 'usage.cache', '#48c7b0'],
          ]
          const usageTotalsFor = (day) => {
            const source = usage && usage.days ? usage.days[day] : null
            if (!source) return { steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
            if (usageProject === 'all') return source.totals
            const project = source.projects.find((item) => item.id === usageProject)
            return project ? project.totals : { steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
          }
          const modelCacheHitRate = (model) => {
             const denominator = Number(model.inputTokens || 0) + Number(model.cacheReadTokens || 0) + Number(model.cacheWriteTokens || 0)
             return denominator === 0 ? 0 : Number(model.cacheReadTokens || 0) / denominator
           }
           const modelTotalTokens = (model) => Number(model.inputTokens || 0) + Number(model.outputTokens || 0) + Number(model.cacheReadTokens || 0) + Number(model.cacheWriteTokens || 0)
           const modelSegmentValue = (model, metric) => metric === 'cacheTokens'
             ? Number(model.cacheReadTokens || 0) + Number(model.cacheWriteTokens || 0)
             : Number(model[metric] || 0)
           const usageValue = (totals, metricName) => metricName === 'cacheTokens'
            ? Number(totals.cacheReadTokens || 0) + Number(totals.cacheWriteTokens || 0)
            : totals[metricName] || 0
          const formatUsageValue = (value, metricName) => metricName === 'cacheHitRate'
            ? (Number(value) * 100).toFixed(1) + '%'
            : metricName === 'steps'
              ? translate('usage.stepsValue', { count: Number(value).toLocaleString() })
              : formatTokenValue(value)
          // ── 日用量热力日历（卡片最下方）：GitHub 贡献图式，按自然年展示 ──
          // `usage.days` 由宿主按本地日折叠；热力图的显示范围独立于主图切换。
          // 维度选择：格 = 一个自然日（本地日，与宿主分桶口径一致），强度 = 当日 token 总量。
          // 整年视图与仓库提交活跃度卡片同口径：列 = 周（周一起始），行 = 周一..周日，支持年份切换；
          // 复用概览的自适应周列；仅窄容器滚动（当前年定位今天，往年停在 1 月）。
          // 打卡图是 24 列，在 484px 预算下专用 16px 格：24×16 + 23×4 = 476 恰好进。
          const HEAT_GAP = 4
          const PUNCH_CELL = 16
          // 文案走词典，星期/月份名走 Intl（与仓库既有 toLocaleString 用法同源），避免 19 个一次性死键。
          const heatLocale = currentUiLocale() === 'zh' ? 'zh-CN' : 'en-US'
          const heatToday = new Date(usageToday)
          const heatDayKeys = Object.keys(usage?.days || {}).filter((key) => parseLocalDayKey(key) !== null)
          const heatCurrentYear = heatToday.getFullYear()
          const heatYears = Array.from(new Set([heatCurrentYear, ...heatDayKeys.map((key) => Number(key.slice(0, 4)))]))
            .filter((year) => Number.isInteger(year) && year >= 1970)
            .sort((a, b) => a - b)
          const heatYear = heatYears.includes(usageHeatYear)
            ? usageHeatYear
            : (heatYears.includes(heatCurrentYear) ? heatCurrentYear : heatYears[heatYears.length - 1])
          // 快照可能同毫秒更新，不能仅按 updatedAt 命中。每个面板只保留当前快照的派生数据。
          const cached = usageDataCacheRef.current
          if (!cached || cached.usage !== usage || cached.project !== usageProject || cached.locale !== heatLocale || cached.day !== todayDayKey || cached.year !== heatYear) {
            const heatFormatMonth = (date) => date.toLocaleDateString(heatLocale, { month: 'short' })
            const heatTotalsByDay = new Map()
            for (const key of heatDayKeys) {
              const totals = usageTotalsFor(key)
              heatTotalsByDay.set(key, { total: usageSegments.reduce((sum, [metricName]) => sum + usageValue(totals, metricName), 0), steps: Number(totals.steps || 0) })
            }
            const heatDays = []
            const heatColumns = []
            let heatMax = 0
            if (heatDayKeys.length > 0) {
              const yearStart = new Date(heatYear, 0, 1)
              const yearEnd = new Date(heatYear, 11, 31)
              const activeEnd = heatYear === heatCurrentYear ? heatToday : yearEnd
              // 首列从年初所在周的周一开始；年外/未来日期保留隐藏占位，保证列、星期与月份对齐。
              const gridStart = new Date(yearStart)
              gridStart.setDate(gridStart.getDate() - ((gridStart.getDay() + 6) % 7))
              let lastMonth = -1
              let lastMonthCol = -10
              for (let cursor = new Date(gridStart); cursor.getTime() <= yearEnd.getTime();) {
                const colIdx = heatColumns.length
                const colDays = []
                let monthLabel = ''
                for (let row = 0; row < 7; row += 1) {
                  const cellDate = new Date(cursor)
                  const key = dateKey(cellDate)
                  const inRange = cellDate.getTime() >= yearStart.getTime() && cellDate.getTime() <= activeEnd.getTime()
                  const inYear = cellDate.getFullYear() === heatYear
                  if (inYear && cellDate.getMonth() !== lastMonth && (cellDate.getDate() <= 7 || colIdx === 0) && colIdx - lastMonthCol >= 3) {
                    lastMonth = cellDate.getMonth()
                    lastMonthCol = colIdx
                    monthLabel = heatFormatMonth(cellDate)
                  }
                  if (inRange) {
                    heatDays.push(new Date(cellDate))
                    const dayTotal = heatTotalsByDay.get(key)?.total || 0
                    if (dayTotal > heatMax) heatMax = dayTotal
                  }
                  colDays.push({ key, date: cellDate, inRange })
                  cursor.setDate(cursor.getDate() + 1)
                }
                heatColumns.push({ key: colDays[0].key, monthLabel, days: colDays })
              }
            }
            // 星期标签取固定参照周的周一..周日：行序恒定，与数据范围无关。
            const heatWeekdayReference = new Date(2024, 0, 1)
            const heatWeekdays = [0, 1, 2, 3, 4, 5, 6].map((row) => { const date = new Date(heatWeekdayReference); date.setDate(date.getDate() + row); return date.toLocaleDateString(heatLocale, { weekday: 'short' }) })
            const selectedProjects = new Set(usageProject === 'all'
              ? (usage?.projects || []).map((project) => project.id)
              : [usageProject])
            // ── 打卡图（星期 × 小时）数据面 ──
            // `usage.hours` 由宿主按客户端时区把同一批小时桶折成「本地星期 × 本地小时」，
            // 与日视图同源、零新增持久化字段。格 = 该时段累计 token，行 = 周一..周日，列 = 0..23 时。
            const hourTotalsFor = (bucket) => {
              const totals = usageProject === 'all' ? bucket.totals : (bucket.projects || []).find((project) => project.id === usageProject)?.totals
              return totals || { steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
            }
            const punchBuckets = Array.isArray(usage?.hours) ? usage.hours : []
            const punchBySlot = new Map()
            for (const bucket of punchBuckets) {
              const weekday = Number(bucket?.weekday)
              const hour = Number(bucket?.hour)
              if (!Number.isInteger(weekday) || !Number.isInteger(hour) || weekday < 0 || weekday > 6 || hour < 0 || hour > 23) continue
              const totals = hourTotalsFor(bucket)
              punchBySlot.set(`${weekday}-${hour}`, {
                total: usageSegments.reduce((sum, [metricName]) => sum + usageValue(totals, metricName), 0),
                steps: Number(totals.steps || 0),
              })
            }
            const punchValues = [...punchBySlot.values()]
            const punchMax = punchValues.reduce((max, entry) => Math.max(max, entry.total), 0)
            const emptyModelTotals = (id) => ({ id, steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
            const accumulateModelTotals = (buckets, model) => {
              const existing = buckets.get(model.id) || emptyModelTotals(model.id)
              existing.steps += model.totals.steps || 0
              existing.inputTokens += model.totals.inputTokens || 0
              existing.outputTokens += model.totals.outputTokens || 0
              existing.cacheReadTokens += model.totals.cacheReadTokens || 0
              existing.cacheWriteTokens += model.totals.cacheWriteTokens || 0
              buckets.set(model.id, existing)
            }
            let firstDay = null
            const modelTodayTotals = new Map()
            const modelWeekTotals = new Map()
            const modelAllTotals = new Map()
            const weekDayKeys = new Set(Array.from({ length: 7 }, (_, offset) => dateKey(recentUsageDay(offset))))
            // 累计口径遍历宿主下发的全部日期键（可早于 7 天窗口）；周/今日按窗口命中累积。
            for (const [dayKey, source] of Object.entries(usage?.days || {})) {
              if (dayKey > todayDayKey || !parseLocalDayKey(dayKey)) continue
              if (usageProject === 'all' && source.totals && (!firstDay || dayKey < firstDay)) firstDay = dayKey
              const targets = [modelAllTotals]
              if (weekDayKeys.has(dayKey)) targets.push(modelWeekTotals)
              if (dayKey === todayDayKey) targets.push(modelTodayTotals)
              for (const project of source.projects || []) {
                if (!selectedProjects.has(project.id)) continue
                if (!firstDay || dayKey < firstDay) firstDay = dayKey
                for (const model of project.models || []) {
                  for (const buckets of targets) accumulateModelTotals(buckets, model)
                }
              }
            }
            usageDataCacheRef.current = {
              usage, project: usageProject, locale: heatLocale, day: todayDayKey, year: heatYear,
              heatLabels: new Map(),
              rankings: new Map(), firstDay,
              heatTotalsByDay,
              heatDays,
              heatMax,
              heatColumns,
              heatWeekdays,
              punchBuckets,
              punchBySlot,
              punchMax,
              modelTodayTotals,
              modelWeekTotals,
              modelAllTotals,
            }
          }
          const data = usageDataCacheRef.current
          // 切换窗口不重建热力图数据；悬浮和展开操作不重复遍历累计日期。
          if (data.chart?.range !== usageRange) {
            const usageDays = []
            if (usageRange === 'all') {
              // 只用所选项目最早的真实日期。空图保留今天占位，不宣称有记录。
              const earliest = data.firstDay ? parseLocalDayKey(data.firstDay) : usageToday
              for (const cursor = new Date(earliest); dateKey(cursor) <= todayDayKey; cursor.setDate(cursor.getDate() + 1)) {
                usageDays.push({ key: dateKey(cursor), label: `${cursor.getMonth() + 1}/${cursor.getDate()}` })
              }
            } else {
              for (let offset = Number(usageRange) - 1; offset >= 0; offset -= 1) {
                const date = recentUsageDay(offset)
                usageDays.push({ key: dateKey(date), label: `${date.getMonth() + 1}/${date.getDate()}` })
              }
            }
            const chartTotals = usageDays.map((day) => usageTotalsFor(day.key))
            const chartValues = chartTotals.map((totals) => usageSegments.reduce((sum, [metricName]) => sum + usageValue(totals, metricName), 0))
            const chartMax = chartValues.reduce((max, value) => Math.max(max, value), 1)
            const chartTicks = [chartMax, chartMax * 0.75, chartMax * 0.5, chartMax * 0.25, 0]
            // 宽窗口的列距与日期标签步长：柱列与日期轴共用 plotGap；标签锚定右端（今天必标）按步长抽稀。
            const plotGap = usageRange === '7' ? 'clamp(8px, 4%, 40px)'
              : usageDays.length <= 7 ? '8px' : usageDays.length <= 14 ? '3px' : usageDays.length <= 30 ? '2px' : `min(2px, ${35 / (usageDays.length - 1)}%)`
            const rangeLabelStride = usageRange === 'all' ? Math.max(1, Math.ceil(usageDays.length / 8)) : (usageRange === '14' ? 2 : usageRange === '30' ? 5 : 1)
            const todayTotals = usageTotalsFor(todayDayKey)
            const rangeTotals = chartTotals.reduce((total, source) => {
              total.steps += source.steps || 0
              total.inputTokens += source.inputTokens || 0
              total.outputTokens += source.outputTokens || 0
              total.cacheReadTokens += source.cacheReadTokens || 0
              total.cacheWriteTokens += source.cacheWriteTokens || 0
              return total
            }, { steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
            const rangeDenominator = rangeTotals.inputTokens + rangeTotals.cacheReadTokens + rangeTotals.cacheWriteTokens
            rangeTotals.cacheHitRate = rangeDenominator === 0 ? 0 : rangeTotals.cacheReadTokens / rangeDenominator
            const chartTotal = chartValues.reduce((a, b) => a + b, 0)
            data.chart = { range: usageRange, usageDays, chartTotals, chartValues, chartTotal, chartMax, chartTicks, plotGap, rangeLabelStride, todayTotals, rangeTotals }
          }
          const { usageDays, chartTotals, chartValues, chartTotal, chartMax, chartTicks, plotGap, rangeLabelStride, todayTotals, rangeTotals } = data.chart
          const punchHourLabels = (hour) => (hour % 3 === 0 ? String(hour).padStart(2, '0') : '')
          const {
            heatTotalsByDay,
            heatDays,
            heatMax,
            heatColumns,
            heatWeekdays,
            punchBuckets,
            punchBySlot,
            punchMax,
            modelTodayTotals,
            modelWeekTotals,
            modelAllTotals,
          } = data
          const scopedModelTotals = modelScope === 'today' ? modelTodayTotals : modelScope === 'all' ? modelAllTotals : modelWeekTotals
          const rangeHint = id => {
            if (id === 'all' && !data.firstDay) return translate('usage.noDates')
            const start = id === 'all' ? data.firstDay : dateKey(recentUsageDay(Number(id) - 1))
            const ordinal = key => Date.parse(key + 'T00:00:00Z') / 86400000
            return translate('usage.dates', { start, end: todayDayKey, count: ordinal(todayDayKey) - ordinal(start) + 1 })
          }
          const summaryItems = (totals) => [
            ['usage.total', tokenValue(usageValue(totals, 'inputTokens') + usageValue(totals, 'outputTokens') + usageValue(totals, 'cacheTokens'))],
            ...usageSegments.map(([metricName, label]) => [label, tokenValue(usageValue(totals, metricName))]),
            ['usage.steps', formatUsageValue(totals.steps, 'steps')],
            ['usage.hitRate', formatUsageValue(totals.cacheHitRate, 'cacheHitRate')],
          ]
          const usageCardStyle = { padding: '10px', borderRadius: '8px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', color: 'var(--dsw-alias-label-primary)' }
          const summaryBlock = (id, title, totals) => React.createElement('div', { 'data-testid': `usage-period-${id}`, title: id === 'range' ? rangeHint(usageRange) : todayDayKey, style: usageCardStyle },
            React.createElement('div', { style: { fontSize: '12px', fontWeight: 700, marginBottom: '5px' } }, translate(title)),
            summaryItems(totals).map(([label, value], index) => React.createElement('div', { key: label, 'data-testid': `usage-summary-${id}-${index}`, style: { display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '4px 0', fontSize: '12px', borderTop: index === 0 ? 0 : '1px solid var(--dsw-alias-border-l1)' } },
              React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, translate(label)),
              React.createElement('span', { style: { fontWeight: 650, minWidth: 0, overflowWrap: 'anywhere', textAlign: 'end' } }, value)))
          )
          const rankModels = buckets => [...buckets.values()].sort((a, b) => modelTotalTokens(b) - modelTotalTokens(a) || b.steps - a.steps || a.id.localeCompare(b.id))
          if (!data.rankings.has(modelScope)) data.rankings.set(modelScope, rankModels(scopedModelTotals))
          const sortedModels = data.rankings.get(modelScope)
          const visibleModels = modelsOpen ? sortedModels : sortedModels.slice(0, 3)
          const hiddenModelCount = Math.max(0, sortedModels.length - 3)
          // 条长和占比使用同一分母，展开更多行不会改变比例。
          const rankedTotal = sortedModels.reduce((sum, model) => sum + modelTotalTokens(model), 0)
          const rankLabels = ['usage.rank.identity', 'usage.total', 'usage.rank.share', 'usage.input', 'usage.output', 'usage.cache', 'usage.rank.steps', 'usage.rank.rate']

          const usageFailures = Array.isArray(usage?.failedSessions) ? usage.failedSessions : []
          const usageSuccessfulSessions = Number.isFinite(Number(usage?.successfulSessions))
            ? Number(usage.successfulSessions)
            : Math.max(0, Number(usage?.indexedSessions || 0) - usageFailures.filter((failure) => failure && failure.stale === true).length)
          // 失败集合指纹：id+错误码排序后拼串（不排序则宿主列表顺序变化就会误判为新失败）。
          // 关闭告警时把这个指纹写进 localStorage，之后只有**同一组**失败被静音；一旦出现新的
          // 失败会话（增删/换码，如这次读不动的旧日志被修好、或又冒出别的坏会话）指纹即变，
          // 告警自动重新出现——避免「关一次就永远看不到新问题」。
          const usageFailureFingerprint = usageFailures
            .map((failure) => `${failure && typeof failure.id === 'string' ? failure.id : ''}\u0000${failure && typeof failure.code === 'string' ? failure.code : ''}`)
            .sort()
            .join('\u0001')
          const usageFailureWarning = usageFailures.length === 0 || usageFailureDismissed === usageFailureFingerprint
            ? null
            : React.createElement('div', { 'data-testid': 'usage-failure-warning', style: { marginTop: '10px', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--dsh-svc-warning)', background: 'var(--dsh-svc-raised-bg)', color: 'var(--dsh-svc-text)' } },
                React.createElement('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '8px' } },
                  React.createElement('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                    React.createElement('div', { style: { fontSize: '12px', lineHeight: 1.5, fontWeight: 650 } }, translate('usage.failures.global', { successful: usageSuccessfulSessions.toLocaleString(), failed: usageFailures.length.toLocaleString() })),
                    usageFailures.some((failure) => failure && failure.stale === true)
                      ? React.createElement('div', { style: { marginTop: '4px', fontSize: '12px', lineHeight: 1.5, color: 'var(--dsh-svc-text-muted)' } }, translate('usage.failures.staleHint'))
                      : null),
                  React.createElement('button', {
                    type: 'button',
                    'data-testid': 'usage-failure-dismiss',
                    'aria-label': translate('usage.failures.dismiss'),
                    title: translate('usage.failures.dismiss'),
                    style: { flex: 'none', background: 'transparent', border: 0, padding: '0 2px', cursor: 'pointer', color: 'var(--dsh-svc-text-muted)', fontSize: '16px', lineHeight: 1 },
                    onClick: () => {
                      setUsageFailureDismissed(usageFailureFingerprint)
                      try { localStorage.setItem(USAGE_FAILURE_DISMISS_KEY, usageFailureFingerprint) } catch (_) {}
                    },
                  }, controlGlyph('close'))),
                React.createElement('button', { type: 'button', 'data-testid': 'usage-failure-details-toggle', 'aria-expanded': String(usageFailureDetails), style: Object.assign({}, toggle, { marginTop: '5px', padding: 0 }), onClick: () => setUsageFailureDetails((value) => !value) }, controlGlyph('expand', usageFailureDetails), `${translate(usageFailureDetails ? 'usage.failures.hide' : 'usage.failures.show')}`),
                 usageFailureDetails
                  ? React.createElement('div', { 'data-testid': 'usage-failure-details', style: { display: 'grid', gap: '6px', marginTop: '8px' } },
                       usageFailures.map((failure, index) => {
                         const item = failure && typeof failure === 'object' ? failure : {}
                         return React.createElement('div', { key: `${String(item.id || 'unknown')}:${index}`, style: { padding: '7px 9px', borderRadius: '6px', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-card-bg)', fontSize: '12px', lineHeight: 1.5 } },
                          React.createElement('div', { style: { overflowWrap: 'anywhere' } }, `${translate('usage.failures.id')}: ${typeof item.id === 'string' && item.id !== '' ? item.id : '—'}`),
                          React.createElement('div', { style: { overflowWrap: 'anywhere' } }, `${translate('usage.failures.code')}: ${typeof item.code === 'string' && item.code !== '' ? item.code : '—'}`),
                          React.createElement('div', { style: { overflowWrap: 'anywhere', color: 'var(--dsh-svc-text-muted)' } }, `${translate('usage.failures.message')}: ${['format-migration-failed', 'session-read-failed', 'session-fold-failed'].includes(item.code) ? translate(`usage.failures.reason.${item.code}`) : typeof item.message === 'string' && item.message !== '' ? item.message : '—'}`),
                          React.createElement('div', { style: { marginTop: '2px', color: 'var(--dsh-svc-warning)' } }, translate(item.stale === true ? 'usage.failures.stale' : 'usage.failures.notStale')))
                       }))
                   : null)
          const usageRefreshStale = usageStale && usage !== null
            ? React.createElement('p', {
                'data-testid': 'usage-stale',
                role: 'status',
                style: Object.assign({}, hint, { margin: '0 0 8px', color: 'var(--dsw-alias-state-warn-primary)' }),
              }, translate('usage.refreshStale', { time: formatLocalDateTime(usage.updatedAt) || '—' }))
            : null
          // ── 日用量热力日历（卡片最下方）──
          // 承载「索引内全部日期」的长期视图：主图只画近 7 天，这里回答「哪天在烧、有没有断档」。
          // 随项目筛选联动（usageTotalsFor 已按 usageProject 取值），与上方各块口径一致。
          // 单独成块（而非塞进 usageBlock 的数组）是为了把嵌套压平——塞进去时括号层级过深，极易错配。
          const heatCellOutline = (hovered) => {
            if (hovered) return { outline: '1px solid var(--dsw-alias-label-primary)', outlineOffset: '1px' }
            // 今天格不常驻描边：主题色在浅色主题下读作一圈黑框，只在悬停时给临时反馈。
            return {}
          }
          // 每个图表只有一个 Tab 停靠点；方向键按日期/时段浏览，避免上百个 Tab 停靠点。
          const chartFocus = (id, testId, detail, first, columns) => ({
            'data-usage-focus': testId, role: 'img', tabIndex: first ? 0 : -1,
            onFocus: event => {
              const target = event.currentTarget
              if (target.matches && !target.matches(':focus-visible')) return
              const rect = target.getBoundingClientRect()
              chartTip.show(id, { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 },
                { testId, data: detail, target, estimate: { width: 230, height: testId === 'usage-tooltip' ? 230 : 86 } })
            },
            onBlur: () => chartTip.hide(id),
            onKeyDown: event => {
              const deltas = detail.kind === 'day'
                ? { ArrowRight: 7, ArrowLeft: -7, ArrowDown: 1, ArrowUp: -1 }
                : { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }
              if (!Object.hasOwn(deltas, event.key) && event.key !== 'Home' && event.key !== 'End') return
              const el = event.currentTarget
              const nodes = Array.from(el.closest('.dshsvc-statistics').querySelectorAll(`[data-usage-focus="${testId}"]`))
              const idx = event.key === 'Home' ? 0 : event.key === 'End' ? nodes.length - 1 : nodes.indexOf(el) + deltas[event.key]
              event.preventDefault()
              nodes[idx]?.focus()
            },
          })
          const activeHeatId = chartTip.tip && chartTip.tip.testId === 'usage-heatmap-tooltip' ? chartTip.tip.id : null
          const heatFirstKey = heatDays.length > 0 ? dateKey(heatDays[0]) : ''
          const heatCellStyle = (date) => {
            const key = dateKey(date)
            const entry = heatTotalsByDay.get(key) || { total: 0, steps: 0 }
            const level = activityLevel(entry.total, heatMax)
            const labelKey = `${chineseUnits}:${key}`
            if (!data.heatLabels.has(labelKey)) {
              const day = date.toLocaleDateString(heatLocale, { month: 'short', day: 'numeric' })
              data.heatLabels.set(labelKey, translate('usage.heatmap.cell', { date: day, total: formatTokenValue(entry.total), steps: Number(entry.steps || 0).toLocaleString() }))
            }
            const label = data.heatLabels.get(labelKey)
            const id = `heat-${key}`
            const tip = chartTip.bind({
              id,
              testId: 'usage-heatmap-tooltip',
              data: { kind: 'day', key, total: entry.total, steps: Number(entry.steps || 0) },
              estimate: { width: 190, height: 86 },
            })
            return {
              key,
              'data-testid': `usage-heatmap-cell-${key}`,
              ...chartFocus(id, 'usage-heatmap-tooltip', { kind: 'day', key, total: entry.total, steps: Number(entry.steps || 0) }, key === heatFirstKey, 7),
              'data-value': entry.total,
              'data-level': level,
              'aria-label': label,
              ...tip,
              className: 'dshsvc-git-cell',
              style: {
                cursor: entry.total > 0 ? 'pointer' : 'default',
                background: heatColors[level],
                boxShadow: heatBorder,
                ...heatCellOutline(activeHeatId === id),
              },
            }
          }
          // 打卡图格：行=星期、列=小时。小时维度用 16px 格（24 列在 484px 预算下的唯一解）。
          const punchCellStyle = (weekday, hour) => {
            const entry = punchBySlot.get(`${weekday}-${hour}`) || { total: 0, steps: 0 }
            const level = activityLevel(entry.total, punchMax)
            const label = translate('usage.heatmap.hourCell', { weekday: heatWeekdays[weekday], hour: String(hour).padStart(2, '0'), total: formatTokenValue(entry.total), steps: Number(entry.steps || 0).toLocaleString() })
            const id = `punch-${weekday}-${hour}`
            const tip = chartTip.bind({
              id,
              testId: 'usage-heatmap-tooltip',
              data: { kind: 'hour', weekday, hour, total: entry.total, steps: Number(entry.steps || 0) },
              estimate: { width: 190, height: 86 },
            })
            return {
              key: `${weekday}-${hour}`,
              'data-testid': `usage-punch-cell-${weekday}-${hour}`,
              ...chartFocus(id, 'usage-heatmap-tooltip', { kind: 'hour', weekday, hour, total: entry.total, steps: Number(entry.steps || 0) }, weekday === 0 && hour === 0, 24),
              'data-value': entry.total,
              'data-level': level,
              'aria-label': label,
              ...tip,
              style: {
                width: `${PUNCH_CELL}px`,
                height: `${PUNCH_CELL}px`,
                borderRadius: '3px',
                flex: 'none',
                cursor: entry.total > 0 ? 'pointer' : 'default',
                background: heatColors[level],
                boxShadow: heatBorder,
                ...heatCellOutline(activeHeatId === id),
              },
            }
          }
          const heatScopeTabs = React.createElement('div', { 'data-testid': 'usage-heatmap-scope-tabs', style: { display: 'flex', gap: '2px' } },
            ['day', 'hour'].map((scopeId) => React.createElement('button', {
              key: scopeId,
              type: 'button',
              'data-testid': `usage-heatmap-scope-${scopeId}`,
              style: Object.assign({}, compactTab, heatScope === scopeId ? inlineTabActive : { color: 'var(--dsw-alias-label-secondary)', borderBottom: '2px solid transparent' }),
              onClick: () => setHeatScope(scopeId),
            }, translate(`usage.heatmap.scope.${scopeId}`))))
          // 打卡图：7 行（周一..周日）× 24 列（0..23 时），每 3 小时标一次刻度减少拥挤。
          const punchGrid = heatScope === 'hour' && React.createElement('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-start', overflowX: 'auto', paddingBottom: '2px' } },
            React.createElement('div', { 'aria-hidden': 'true', style: { display: 'flex', flexDirection: 'column', gap: `${HEAT_GAP}px`, flex: 'none', paddingTop: '19px' } },
              heatWeekdays.map((label, row) => React.createElement('div', { key: row, style: { height: `${PUNCH_CELL}px`, fontSize: '12px', lineHeight: `${PUNCH_CELL}px`, color: 'var(--dsw-alias-label-secondary)' } }, label))),
            React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: `${HEAT_GAP}px`, minWidth: 0, flex: 'none' } },
              React.createElement('div', { 'aria-hidden': 'true', style: { display: 'flex', gap: `${HEAT_GAP}px`, height: '15px' } },
                Array.from({ length: 24 }, (_, hour) => React.createElement('div', { key: `hour-${hour}`, style: { width: `${PUNCH_CELL}px`, flex: 'none', fontSize: '12px', lineHeight: '15px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap' } }, punchHourLabels(hour)))),
              React.createElement('div', { 'data-testid': 'usage-punch-grid', role: 'group', 'aria-label': translate('usage.heatmap.hourGridLabel'), style: { display: 'flex', flexDirection: 'column', gap: `${HEAT_GAP}px` } },
                [0, 1, 2, 3, 4, 5, 6].map((weekday) => React.createElement('div', { key: weekday, style: { display: 'flex', gap: `${HEAT_GAP}px` } },
                  Array.from({ length: 24 }, (_, hour) => React.createElement('div', punchCellStyle(weekday, hour))))))))
          const calendarStats = heatScope !== 'hour' && heatDays.length ? (() => {
            let active = 0, peakDay = '', peak = 0
            for (const date of heatDays) {
              const key = dateKey(date)
              const day = heatTotalsByDay.get(key)
              if (!day) continue
              if (day.total > 0 || day.steps > 0) active++
              if (day.total > peak) { peak = day.total; peakDay = key }
            }
            const yearLabel = new Intl.DateTimeFormat(heatLocale, { year: 'numeric' }).format(new Date(heatYear, 0, 1))
            return React.createElement('div', { 'data-testid': 'usage-calendar-stats', style: { display: 'flex', gap: '12px 22px', alignItems: 'center', flexWrap: 'wrap', fontVariantNumeric: 'tabular-nums', fontSize: '13px' } },
              React.createElement('span', { 'data-testid': 'usage-calendar-year', style: { fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, yearLabel),
              React.createElement('span', null, translate('usage.calendar.active', { count: active })),
              peakDay ? React.createElement('span', null, translate('usage.calendar.peak', { date: peakDay }), ' ', React.createElement('strong', null, tokenValue(peak))) : null)
          })() : null
          const heatYearSelector = heatScope === 'day' && heatYears.length > 1
            ? React.createElement('div', { 'data-testid': 'usage-heatmap-years', className: 'dshsvc-git-years', role: 'group', 'aria-label': translate('usage.heatmap.yearLabel') },
                heatYears.map((year) => React.createElement('button', {
                  key: year,
                  type: 'button',
                  className: 'dshsvc-git-year-btn',
                  'data-testid': `usage-heatmap-year-${year}`,
                  'aria-pressed': year === heatYear,
                  onClick: () => {
                    if (year === heatYear) return
                    chartTip.hide()
                    heatScrollPendingRef.current = true
                    setUsageHeatYear(year)
                  },
                }, String(year))))
            : null
          const heatTracks = { gridTemplateColumns: `repeat(${heatColumns.length}, minmax(0, 1fr))` }
          const heatWeekdayColumn = React.createElement('div', { 'aria-hidden': 'true', className: 'dshsvc-git-weekdays' },
            heatWeekdays.map((label, row) => React.createElement('span', { key: row }, row % 2 === 0 ? label : '')))
          const heatMonthRow = React.createElement('div', { 'aria-hidden': 'true', className: 'dshsvc-git-months', style: heatTracks },
            heatColumns.map((column) => React.createElement('span', { key: `month-${column.key}`, style: { fontSize: '9.5px', lineHeight: '14px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' } }, column.monthLabel)))
          const heatGrid = React.createElement('div', { 'data-testid': 'usage-heatmap-grid', role: 'group', 'aria-label': translate('usage.heatmap.gridLabel'), className: 'dshsvc-git-grid', style: heatTracks },
            heatColumns.map((column) => React.createElement('div', { key: column.key, className: 'dshsvc-git-col' },
              column.days.map((cell) => cell.inRange
                ? React.createElement('div', heatCellStyle(cell.date))
                : React.createElement('div', { key: cell.key, 'aria-hidden': 'true', className: 'dshsvc-git-cell', style: { visibility: 'hidden' } })))))
          const heatScrollWrap = React.createElement('div', { style: { position: 'relative', minWidth: 0 } },
            React.createElement('div', { 'data-testid': 'usage-heatmap-scroll', ref: heatScrollRef, onScroll: handleUsageHeatScroll, style: { overflowX: 'auto', paddingBottom: '2px' } },
              React.createElement('div', { className: 'dshsvc-git-matrix' },
                React.createElement('div', { 'aria-hidden': 'true' }),
                heatMonthRow, heatWeekdayColumn, heatGrid)),
            heatScrollFade.left ? React.createElement('span', { 'data-testid': 'usage-heatmap-fade-left', 'aria-hidden': 'true', style: { position: 'absolute', top: 0, bottom: '2px', left: 0, width: '16px', pointerEvents: 'none', zIndex: 2, background: 'linear-gradient(to right,var(--dsh-svc-card-bg),transparent)' } }) : null,
            heatScrollFade.right ? React.createElement('span', { 'data-testid': 'usage-heatmap-fade-right', 'aria-hidden': 'true', style: { position: 'absolute', top: 0, bottom: '2px', right: 0, width: '16px', pointerEvents: 'none', zIndex: 2, background: 'linear-gradient(to left,var(--dsh-svc-card-bg),transparent)' } }) : null)
          const dayHeatCalendar = React.createElement(React.Fragment, null,
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px 16px', flexWrap: 'wrap', marginBottom: '8px' } },
              calendarStats,
              heatYearSelector),
            heatScrollWrap)
          const heatmapBlock = (heatDays.length === 0 && punchBuckets.length === 0) ? null : React.createElement('div', {
            key: 'usage-heatmap',
            'data-testid': 'usage-heatmap',


            style: { marginTop: '16px', padding: '16px', borderRadius: '12px', background: 'var(--dsh-svc-card-bg)', border: '1px solid var(--dsw-alias-border-l1)' },
          },
          React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap', marginBottom: '8px' } },
            React.createElement('div', { 'data-testid': 'usage-heatmap-title', style: { fontSize: '16px', fontWeight: 600 } }, translate(heatScope === 'hour' ? 'usage.heatmap.hourTitle' : 'usage.heatmap.title')),
            heatScopeTabs),
          heatScope === 'hour' ? punchGrid : dayHeatCalendar,
          React.createElement('div', { style: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '5px', marginTop: '8px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
            React.createElement('span', null, translate('usage.heatmap.less')),
            heatColors.map((background, level) => React.createElement('span', { key: level, 'data-testid': `usage-heatmap-legend-${level}`, style: { width: '12px', height: '12px', borderRadius: '3px', background, boxShadow: heatBorder } })),
            React.createElement('span', null, translate('usage.heatmap.more'))),
          chartTip.tip && chartTip.tip.testId === 'usage-heatmap-tooltip'
            ? React.createElement(ChartTooltip, { tip: chartTip.tip, testId: 'usage-heatmap-tooltip' }, (() => {
                const tipData = chartTip.tip.data || {}
                const tokenUnit = translate('usage.tooltip.unit.token')
                const stepUnit = translate('usage.tooltip.unit.steps')
                const header = tipData.kind === 'hour'
                  ? translate('usage.heatmap.hourHeader', { weekday: heatWeekdays[tipData.weekday], hour: String(tipData.hour).padStart(2, '0') })
                  : String(tipData.key || '')
                const total = Number(tipData.total || 0)
                const steps = Number(tipData.steps || 0)
                return [
                  chartTooltipHeader(header),
                  chartTooltipRow(translate('usage.heatmap.tokens'), `${formatTokenValue(total)} ${tokenUnit}`, { color: 'var(--dsh-svc-success)', bold: true }),
                  chartTooltipRow(translate('usage.heatmap.steps'), `${steps.toLocaleString()} ${stepUnit}`),
                ]
              })())
            : null)

          const USAGE_PROJECT_COLLAPSED_LIMIT = 5
          const rawVisibleProjects = usage && Array.isArray(usage.projects)
            ? usage.projects.filter((project) => project.missing !== true)
            : []
          const usageHasActivity = (totals) => {
            if (!totals || typeof totals !== 'object') return false
            return Number(totals.steps || 0) > 0
              || Number(totals.inputTokens || 0) + Number(totals.outputTokens || 0) + Number(totals.cacheReadTokens || 0) + Number(totals.cacheWriteTokens || 0) > 0
          }
          // 优先使用宿主下发的精确小时级 lastUsedAt；若连接旧宿主未提供该字段，则按 usage.days 兜底推算最近有统计的日期。
          const fallbackProjectLastUsed = new Map()
          if (rawVisibleProjects.some((project) => typeof project.lastUsedAt !== 'number' || !Number.isFinite(project.lastUsedAt))) {
            for (const [dayKey, bucket] of Object.entries(usage?.days || {})) {
              const dayTime = Date.parse(`${dayKey}T00:00:00.000Z`)
              if (!Number.isFinite(dayTime)) continue
              for (const entry of (Array.isArray(bucket?.projects) ? bucket.projects : [])) {
                if (!usageHasActivity(entry?.totals)) continue
                if (dayTime > (fallbackProjectLastUsed.get(entry.id) || 0)) fallbackProjectLastUsed.set(entry.id, dayTime)
              }
            }
          }
          const projectRecency = (project) => (typeof project.lastUsedAt === 'number' && Number.isFinite(project.lastUsedAt))
            ? project.lastUsedAt
            : (fallbackProjectLastUsed.get(project.id) || 0)
          const sortedUsageProjects = [...rawVisibleProjects].sort((a, b) =>
            (projectRecency(b) - projectRecency(a))
            || String(a.title || '').localeCompare(String(b.title || ''))
            || String(a.id || '').localeCompare(String(b.id || '')))
          // 同名项目先看最短可辨识的目录后缀；路径缺失或相同时才使用 ID。
          const names = new Map()
          for (const project of sortedUsageProjects) {
            if (!names.has(project.title)) names.set(project.title, [])
            names.get(project.title).push(project)
          }
          const projectLabel = project => {
            const { title, path, id } = project
            const peers = names.get(title)
            if (peers.length === 1) return title
            const parts = typeof path === 'string' ? path.split('/').filter(Boolean) : []
            for (let length = 1; length <= parts.length; length++) {
              const suffix = parts.slice(-length).join('/')
              if (peers.some(other => other !== project && String(other.path || '').split('/').filter(Boolean).slice(-length).join('/') === suffix)) continue
              return parts.at(-1) === title ? suffix : `${title} · ${suffix}`
            }
            const key = String(id)
            let length = 4
            while (length < key.length && peers.some(other => other !== project && String(other.id).endsWith(key.slice(-length)))) length++
            return `${title} · ${key.slice(-length)}`
          }
          const canCollapseUsageProjects = sortedUsageProjects.length > USAGE_PROJECT_COLLAPSED_LIMIT
          let visibleUsageProjects = sortedUsageProjects
          if (canCollapseUsageProjects && !usageProjectsExpanded) {
            const topProjects = sortedUsageProjects.slice(0, USAGE_PROJECT_COLLAPSED_LIMIT)
            const selectedProject = usageProject !== 'all' && !topProjects.some((project) => project.id === usageProject)
              ? sortedUsageProjects.find((project) => project.id === usageProject)
              : null
            // 折叠态若当前选中项目原本位于折叠区，则将其前置到紧邻「全部项目」的位置，窄屏横滑时无需滑动即可直接看到当前筛选。
            visibleUsageProjects = selectedProject
              ? [selectedProject, ...sortedUsageProjects.slice(0, USAGE_PROJECT_COLLAPSED_LIMIT - 1)]
              : topProjects
          }
          const hiddenUsageProjectCount = sortedUsageProjects.length - visibleUsageProjects.length
          const formatHint = translate(chineseUnits ? 'usage.showEnglish' : 'usage.showChinese')
          const formatToggle = React.createElement('button', {
            type: 'button', className: 'dshsvc-token-format', 'data-testid': 'usage-token-format',
            'data-compact': 'true', title: formatHint, 'aria-label': formatHint,
            onClick: () => {
              const next = chineseUnits ? 'en' : 'zh'
              setTokenUnits(next)
              chartTip.hide()
              try { localStorage.setItem(USAGE_FORMAT_KEY, next) } catch (_) {}
            },
          }, chineseUnits ? 'M/B' : '万/亿', React.createElement('span', { 'aria-hidden': true, style: { fontSize: '13px' } }, '⇄'))
          const hasProjects = Array.isArray(usage?.projects) && usage.projects.length > 0

          return React.createElement('div', { key: 'usage-section', 'data-testid': 'usage-card', style: card },
            hasProjects
              ? React.createElement('div', {
                  'data-testid': 'usage-project-tabs',
                  className: 'dshsvc-usage-projects',
                  style: { marginBottom: '12px', borderBottom: '1px solid var(--dsw-alias-border-l1)' },
                },
                  React.createElement('div', {
                    'data-testid': 'usage-project-tabs-row',
                    'data-expanded': String(usageProjectsExpanded),
                    className: 'dshsvc-usage-projects-row',
                  },
                    React.createElement('div', { 'data-testid': 'usage-project-tabs-list', className: 'dshsvc-usage-project-list' },
                      React.createElement('button', { type: 'button', 'data-testid': 'usage-project-tab-all', 'aria-pressed': usageProject === 'all', className: 'dshsvc-usage-project-tab', style: Object.assign({}, inlineTab, usageProject === 'all' ? inlineTabActive : { color: 'var(--dsw-alias-label-secondary)', borderBottom: '2px solid transparent' }), onClick: () => setUsageProject('all') }, translate('usage.allProjects')),
                      // 项目文件夹已删除的条目不再提供入口（其用量仍计入「全部」总量与热力图）；默认按最近有统计排序，超出上限时折叠并以 +N 标识。
                      visibleUsageProjects.map((project) => React.createElement('button', { key: project.id, type: 'button', 'data-testid': `usage-project-tab-${project.id}`, className: 'dshsvc-usage-project-tab', title: names.get(project.title).length > 1 ? `${project.path || project.title} · ${project.id}` : project.title, 'aria-pressed': usageProject === project.id, style: Object.assign({}, inlineTab, usageProject === project.id ? inlineTabActive : { color: 'var(--dsw-alias-label-secondary)', borderBottom: '2px solid transparent' }), onClick: () => setUsageProject(project.id) }, projectLabel(project)))),
                    canCollapseUsageProjects
                      ? React.createElement('button', {
                          type: 'button',
                          'data-testid': 'usage-project-tabs-toggle',
                          'data-hidden-count': hiddenUsageProjectCount,
                          'aria-expanded': String(usageProjectsExpanded),
                          'aria-label': usageProjectsExpanded ? translate('usage.projects.collapseHint') : translate('usage.projects.expand', { count: hiddenUsageProjectCount }),
                          title: usageProjectsExpanded ? translate('usage.projects.collapseHint') : translate('usage.projects.expand', { count: hiddenUsageProjectCount }),
                          className: 'dshsvc-usage-project-toggle',
                          onClick: () => setUsageProjectsExpanded((value) => !value),
                        }, usageProjectsExpanded ? translate('usage.projects.collapse') : `+${hiddenUsageProjectCount}`)
                      : null))
              : null,
            usageRefreshStale,
            usageFailureWarning,
            usage && usage.indexedSessions > 0
              ? React.createElement('div', { 'data-testid': 'usage-statistics-region', className: 'dshsvc-statistics', style: { marginTop: '4px', background: 'transparent', padding: 0 } },
                  React.createElement('div', { 'data-testid': 'usage-region-header', className: 'dshsvc-usage-header', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
                    React.createElement('div', { style: { display: 'flex', gap: '14px', flexWrap: 'wrap', fontSize: '11px' } },
                      usageSegments.map(([, label, color]) => React.createElement('span', { key: label, style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                        React.createElement('span', { style: { width: '9px', height: '9px', borderRadius: '2px', background: color } }),
                        translate(label)))),
                    React.createElement('div', { className: 'dshsvc-usage-actions' },
                      React.createElement('div', { 'data-testid': 'usage-range-tabs', className: 'dshsvc-usage-ranges' },
                        ['7', '14', '30', 'all'].map((rangeId) => React.createElement('button', {
                          key: rangeId,
                          type: 'button',
                          'data-testid': `usage-range-${rangeId}`, title: rangeHint(rangeId),
                          style: Object.assign({}, compactTab, usageRange === rangeId ? inlineTabActive : { color: 'var(--dsw-alias-label-secondary)', borderBottom: '2px solid transparent' }),
                          'aria-pressed': usageRange === rangeId,
                          onClick: () => {
                            chartTip.hide()
                            setUsageRange(rangeId)
                          },
                        }, translate(`usage.range.tab.${rangeId}`)))),
                      React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', marginInlineStart: 'auto' } },
                        formatToggle,
                        refreshButtonNode({
                          testId: 'usage-refresh', className: 'dshsvc-usage-refresh',
                          title: translate(usageBusy ? 'usage.refreshing' : 'usage.refresh'),
                          phase: usageBusy ? 'spinning' : 'idle', onClick: refreshUsage, translate,
                        })))),
                  React.createElement('div', { 'data-testid': 'usage-chart', style: { position: 'relative', display: 'grid', gridTemplateColumns: `${Math.max(42, ...chartTicks.map(tick => formatTokenValue(tick).length * 7 + 13))}px minmax(0, 1fr)`, gridTemplateRows: '164px', alignContent: 'center', boxSizing: 'content-box', height: '180px', padding: '24px 10px 4px', borderRadius: '8px', background: 'var(--dsh-svc-raised-bg)', color: 'var(--dsw-alias-label-primary)', border: '1px solid var(--dsw-alias-border-l1)', borderBottom: '1px solid var(--dsw-alias-border-l2)' } },
                    React.createElement('div', { 'data-testid': 'usage-y-axis', 'aria-label': translate('usage.axis'), style: { position: 'relative', height: '144px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
                      chartTicks.map((tick, index) => React.createElement('span', { key: index, style: { position: 'absolute', right: '7px', top: `${index * 25}%`, transform: index === 4 ? 'translateY(-100%)' : 'translateY(-50%)' } }, formatTokenValue(tick)))),
                    React.createElement('div', { 'data-testid': 'usage-plot', style: { position: 'relative', height: '164px' } },
                      // 七天视图按绘图区宽度留白，较长时间窗口仍压缩列距。
                      // 柱列与日期轴必须用同一 gap，flex:1 列宽才能逐列对齐。
                      React.createElement('div', { style: { position: 'absolute', inset: '0 0 20px', display: 'flex', alignItems: 'end', gap: plotGap, borderBottom: '1px solid var(--dsw-alias-border-l2)' } },
                        chartTicks.map((_, index) => React.createElement('div', { key: index, 'data-testid': `usage-grid-${index}`, style: { position: 'absolute', left: 0, right: 0, top: `${index * 25}%`, borderTop: '1px solid var(--dsw-alias-border-l1)', pointerEvents: 'none' } })),
                        usageDays.map((day, index) => React.createElement('div', { key: day.key, ...chartFocus(day.key, 'usage-tooltip', { date: day.key, totals: chartTotals[index] }, index === 0, 1), 'aria-label': translate('usage.barDay', { day: day.label, total: formatTokenValue(chartValues[index]) }), style: { position: 'relative', zIndex: 1, flex: 1, minWidth: 0, alignSelf: 'end' } },
                          React.createElement('div', { 'data-testid': `usage-bar-${day.key}`, style: { height: `${Math.max(2, chartValues[index] / chartMax * 144)}px`, display: 'flex', flexDirection: 'column-reverse', justifyContent: 'flex-start', borderRadius: '4px 4px 0 0', overflow: 'hidden' } },
                            usageSegments.map(([metricName, label, color]) => {
                              const value = usageValue(chartTotals[index], metricName)
                              const segmentHeight = chartValues[index] === 0 ? 0 : value / chartValues[index] * 100
                              const segmentId = `${day.key}-${metricName}`
                              const active = chartTip.tip && chartTip.tip.testId === 'usage-tooltip' && (chartTip.tip.id === segmentId || chartTip.tip.id === day.key)
                              const segmentTip = chartTip.bind({
                                id: segmentId,
                                testId: 'usage-tooltip',
                                data: { date: day.key, totals: chartTotals[index] },
                                estimate: { width: 230, height: 230 },
                              })
                              return React.createElement('div', {
                                key: metricName,
                                'data-testid': `usage-segment-${segmentId}`,
                                'data-value': value,
                                ...segmentTip,
                                style: { height: `${segmentHeight}%`, minHeight: value > 0 ? '2px' : 0, background: color, opacity: chartTip.tip && chartTip.tip.testId === 'usage-tooltip' && !active ? 0.42 : 1, cursor: value > 0 ? 'pointer' : 'default', transition: 'opacity 120ms ease' },
                              })
                            }))))),
                      React.createElement('div', { 'data-testid': 'usage-x-axis', style: { position: 'absolute', left: 0, right: 0, bottom: '0', height: '20px', display: 'flex', gap: plotGap, alignItems: 'end' } },
                        // 标签锚定右端抽稀：今天必标，向左每 stride 列标一次（7 天逐日、14 天隔 2 天、30 天每 5 天、
                        // 累计最多显示 8 个标签）；空槽仍占位，日期轴与柱列逐列对齐。
                        usageDays.map((day, index) => {
                          const fromEnd = usageDays.length - 1 - index
                          // 密集柱位比日期窄，边缘标签向图内展开，避免越过卡片边界。
                          const dense = usageRange === 'all' || usageRange === '30'
                          const justifyContent = dense && fromEnd === 0 ? 'flex-end' : dense && index === 0 ? 'flex-start' : 'center'
                          return React.createElement('div', { key: day.key, style: {
                            flex: 1, minWidth: 0, display: 'flex', justifyContent, whiteSpace: 'nowrap',
                            fontSize: '12px', color: 'var(--dsw-alias-label-secondary)',
                          } }, fromEnd % rangeLabelStride === 0 ? day.label : '')
                        })))),

                  // 可访问的文本图表摘要：视觉上不可见，屏幕阅读器可见（v0.39 确认规格）。
                  React.createElement('div', { 'data-testid': 'usage-chart-summary', style: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } },
                    translate(`usage.chartSummary.${usageRange}`, { total: formatTokenValue(chartTotal) })),
                  // 提示框追加三行汇总：token 总量 / 成功模型步骤 / 缓存命中率。
                  // 命中率取宿主已按当日桶加权的 cacheHitRate（比率不可跨桶相加，见知识库同名条目）；
                  // 旧宿主缺该字段时按同一加权式 ΣcacheRead ÷ Σ(input+cacheRead+cacheWrite) 回算。
                  chartTip.tip && chartTip.tip.testId === 'usage-tooltip'
                    ? React.createElement(ChartTooltip, { tip: chartTip.tip, testId: 'usage-tooltip' }, (() => {
                        const tipData = chartTip.tip.data || {}
                        const totals = tipData.totals || {}
                        const tokenUnit = translate('usage.tooltip.unit.token')
                        const stepUnit = translate('usage.tooltip.unit.steps')
                        const input = Number(totals.inputTokens || 0)
                        const output = Number(totals.outputTokens || 0)
                        const cacheRead = Number(totals.cacheReadTokens || 0)
                        const cacheWrite = Number(totals.cacheWriteTokens || 0)
                        const cacheTotal = cacheRead + cacheWrite
                        const totalValue = usageValue(totals, 'inputTokens') + usageValue(totals, 'outputTokens') + usageValue(totals, 'cacheTokens')
                        const denominator = input + cacheRead + cacheWrite
                        const hitRate = Number.isFinite(Number(totals.cacheHitRate))
                          ? Number(totals.cacheHitRate)
                          : (denominator === 0 ? 0 : cacheRead / denominator)
                        const steps = Number(totals.steps || 0)
                        const rows = [
                          chartTooltipHeader(translate('usage.tooltip.date', { date: tipData.date })),
                          chartTooltipRow(translate('usage.tooltip.label.input'), `${input.toLocaleString()} ${tokenUnit}`, { color: '#79aaf7', ariaLabel: translate('usage.tooltip.input', { value: input.toLocaleString() }) }),
                          chartTooltipRow(translate('usage.tooltip.label.output'), `${output.toLocaleString()} ${tokenUnit}`, { color: '#f1b35b', ariaLabel: translate('usage.tooltip.output', { value: output.toLocaleString() }) }),
                          chartTooltipRow(translate('usage.tooltip.label.cache'), `${cacheTotal.toLocaleString()} ${tokenUnit}`, { color: '#48c7b0', ariaLabel: translate('usage.tooltip.cache', { value: cacheTotal.toLocaleString() }) }),
                        ]
                        if (cacheWrite > 0) {
                          rows.push(
                            chartTooltipRow(translate('usage.tooltip.label.cacheRead'), `${cacheRead.toLocaleString()} ${tokenUnit}`, { color: '#48c7b0', indent: true, ariaLabel: translate('usage.tooltip.cacheRead', { value: cacheRead.toLocaleString() }) }),
                            chartTooltipRow(translate('usage.tooltip.label.cacheWrite'), `${cacheWrite.toLocaleString()} ${tokenUnit}`, { color: '#48c7b0', indent: true, ariaLabel: translate('usage.tooltip.cacheWrite', { value: cacheWrite.toLocaleString() }) }))
                        }
                        rows.push(
                          chartTooltipRow(translate('usage.tooltip.label.total'), `${totalValue.toLocaleString('en-US')} ${tokenUnit}`, { bold: true, ariaLabel: translate('usage.tooltip.total', { value: totalValue.toLocaleString('en-US') }) }),
                          chartTooltipRow(translate('usage.tooltip.label.steps'), `${steps.toLocaleString()} ${stepUnit}`, { ariaLabel: translate('usage.tooltip.steps', { value: steps.toLocaleString() }) }),
                          chartTooltipRow(translate('usage.tooltip.label.hitRate'), `${(hitRate * 100).toFixed(1)}%`, { ariaLabel: translate('usage.tooltip.hitRate', { value: (hitRate * 100).toFixed(1) + '%' }) }))
                        return rows
                      })())
                    : null,
                  React.createElement('div', { className: 'dshsvc-compare', 'data-testid': 'usage-compare' },
                    summaryBlock('today', 'usage.today', todayTotals),
                    summaryBlock('range', `usage.range.${usageRange}`, rangeTotals)),
                  React.createElement(UsageForecast, { usage, project: usageProject, cardStyle: usageCardStyle, formatTokens: formatTokenValue }),
                  React.createElement('div', { 'data-testid': 'usage-model-list', className: 'dshsvc-model-ranking', style: { marginTop: '16px', padding: '16px', borderRadius: '12px', background: 'var(--dsh-svc-card-bg)', border: '1px solid var(--dsw-alias-border-l1)' } },
                    React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' } },
                      React.createElement('div', null,
                        React.createElement('strong', { style: { color: 'var(--dsh-svc-text)', fontSize: '16px', marginInlineEnd: '12px' } }, translate('usage.rank.title')),
                        React.createElement('span', { 'data-testid': 'usage-model-sort-hint', style: { fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' } }, translate(`usage.modelSortHint.${modelScope}`))),
                      React.createElement('div', { 'data-testid': 'usage-model-scope-tabs', style: { display: 'flex', gap: '2px' } },
                        ['today', 'week', 'all'].map((scopeId) => React.createElement('button', {
                          key: scopeId,
                          'data-testid': `usage-model-scope-${scopeId}`,
                          style: Object.assign({}, compactTab, modelScope === scopeId ? inlineTabActive : { color: 'var(--dsw-alias-label-secondary)', borderBottom: '2px solid transparent' }),
                          onClick: () => setModelScope(scopeId),
                        }, translate(`usage.modelScope.${scopeId}`))))),
                    React.createElement('div', { className: 'dshsvc-rank-columns dshsvc-rank-head' },
                      rankLabels.map(key => React.createElement('span', { key }, translate(key)))),
                    visibleModels.map((model, index) => {
                      const total = modelTotalTokens(model)
                      const fillWidth = `${Math.round(total / Math.max(1, rankedTotal) * 10000) / 100}%`
                      const share = formatSharePct(total, rankedTotal) ?? '—'
                      const cache = modelSegmentValue(model, 'cacheTokens')
                      const steps = Number(model.steps || 0).toLocaleString()
                      const hitRate = formatUsageValue(modelCacheHitRate(model), 'cacheHitRate')
                      const slash = model.id.indexOf('/')
                      const providerKey = slash > 0 ? model.id.slice(0, slash) : model.id
                      return React.createElement('div', { key: model.id, 'data-testid': `usage-model-row-${model.id}`, style: { padding: '8px 2px', borderTop: index === 0 ? 0 : '1px solid var(--dsw-alias-border-l1)' } },
                        React.createElement('div', { className: 'dshsvc-rank-columns' },
                          React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '7px', minWidth: 0, overflowWrap: 'anywhere' } },
                            features.modelProviderIcons === false ? null : modelIconNode(providerKey, 18, { flexShrink: 0 }, `usage-model-icon-${model.id}`),
                            React.createElement('span', null, model.id)),
                          React.createElement('span', { style: { fontWeight: 650 } }, tokenValue(total)),
                          React.createElement('span', { 'data-testid': `usage-model-share-${model.id}` }, share),
                          ...[model.inputTokens, model.outputTokens, cache].map((value, idx) =>
                            React.createElement('span', { key: rankLabels[idx + 3], style: { fontWeight: 500 } }, tokenValue(value))),
                          React.createElement('span', null, steps), React.createElement('span', null, hitRate)),
                        React.createElement('div', { 'data-testid': `usage-model-bar-${model.id}`, 'data-value': total, 'aria-label': translate(`usage.modelBar.${modelScope}`, { model: model.id, total: formatTokenValue(total) }), style: { height: '8px', borderRadius: '4px', marginTop: '6px', overflow: 'hidden', background: 'var(--dsw-alias-border-l1)' } },
                          React.createElement('div', { style: { display: 'flex', height: '100%', width: fillWidth } },
                            usageSegments.map(([metricName, , color]) => {
                              const value = modelSegmentValue(model, metricName)
                              return value > 0 ? React.createElement('div', { key: metricName, 'data-testid': `usage-model-segment-${model.id}-${metricName}`, style: { width: `${value / total * 100}%`, background: color } }) : null
                            }))),
                        React.createElement('details', { className: 'dshsvc-rank-compact' },
                          React.createElement('summary', null, `${translate('usage.rank.details')} · ${share} · ${hitRate}`),
                          translate('usage.modelLine', { steps, hitRate, input: formatTokenValue(model.inputTokens), output: formatTokenValue(model.outputTokens) }),
                          React.createElement('div', null, translate('usage.cache'), ' ', tokenValue(cache))))
                    }),
                    hiddenModelCount > 0 ? React.createElement('button', { style: Object.assign({}, toggle, { borderTop: '1px solid var(--dsw-alias-border-l1)', marginTop: '2px' }), 'aria-expanded': String(modelsOpen), onClick: () => setModelsOpen((value) => !value) }, controlGlyph('expand', modelsOpen), `${translate(modelsOpen ? 'usage.models.less' : 'usage.models.more', { count: hiddenModelCount })}`) : null),
                    // 热力日历是统计区（usage-statistics-region）的**同级子块**，与图表/汇总卡/模型列表同一容器、
                    // 同一内缩；此前误挂在 usage-card 上（跳过 region），导致它比上方各块宽 13px/侧而显得脱节。
                    heatmapBlock)
              : usage === null && usageError === null
                ? React.createElement('p', { style: hint }, translate('version.loading'))
                : React.createElement('p', { style: hint }, usageError || translate('usage.empty')),
            ...(usage && usage.indexedSessions > 0 ? [] : [React.createElement('div', { key: 'usage-refresh-fallback', style: row }, React.createElement('button', { className: svcButtonClass('neutral', 'sm'), 'data-variant': 'neutral', onClick: refreshUsage, disabled: usageBusy }, translate(usageBusy ? 'usage.refreshing' : 'usage.refresh')))]))
      }
      return { UsageSection }
    }
