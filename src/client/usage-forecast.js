// 仅从已有日桶聚合，日历日期按本地正午移动，避免跨夏令时错日。
const USAGE_METRICS = ['month', 'today', 'cache', 'peak', 'model']
const USAGE_METRIC_KEY = 'dsh-service-usage-trend-metric'
const USAGE_FORECAST_I18N = {
  zh: {
    'trend.average': '日均用量', 'trend.total': '合计 {value}',
    'trend.week': '较上周（{value}）', 'trend.previous': '上周日均 {value}', 'trend.same': '持平',
    'trend.none': '暂无记录', 'trend.choose': '选择统计指标',
    'trend.month': '本月累计', 'trend.today': '今日用量', 'trend.cache': '缓存命中率',
    'trend.peak': '单日峰值', 'trend.model': '最常用模型', 'trend.share': '占用量 {value}',
    'trend.progress': '日均的 {value}', 'trend.monthChange': '较上月同期 {value}',
    'trend.monthDays': '本月已记录 {count} 天', 'trend.points': '较上周 {value} 个百分点',
  },
  en: {
    'trend.average': 'Daily average', 'trend.total': 'Total {value}',
    'trend.week': 'vs prior week ({value})', 'trend.previous': 'Prior avg {value}', 'trend.same': 'Unchanged',
    'trend.none': 'No records', 'trend.choose': 'Choose metric',
    'trend.month': 'Month to date', 'trend.today': 'Today', 'trend.cache': 'Cache hit rate',
    'trend.peak': 'Daily peak', 'trend.model': 'Top model', 'trend.share': '{value} of usage',
    'trend.progress': '{value} of daily avg', 'trend.monthChange': '{value} vs last month',
    'trend.monthDays': '{count} active days', 'trend.points': '{value} pp vs prior week',
  },
}

function buildUsageForecast({ usage, project = 'all', now = Date.now(), metric = 'month' } = {}) {
  const anchor = new Date(now)
  const year = anchor.getFullYear(), month = anchor.getMonth(), day = anchor.getDate()
  const pad = (n) => String(n).padStart(2, '0')
  const keyAt = (offset) => {
    const date = new Date(year, month, day + offset, 12)
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  }
  const positive = (n) => Number.isFinite(n) && n > 0 ? n : 0
  const input = (t) => positive(t?.inputTokens) + positive(t?.cacheReadTokens) + positive(t?.cacheWriteTokens)
  const total = (t) => input(t) + positive(t?.outputTokens)
  const bucket = (key) => {
    const source = usage?.days?.[key]
    return project === 'all' ? source : source?.projects?.find((row) => row.id === project)
  }
  const windowFor = (start, length) => {
    const days = []
    let sum = 0, activeDays = 0, reads = 0, inputs = 0
    for (let i = 0; i < length; i++) {
      const key = keyAt(start + i)
      const totals = bucket(key)?.totals
      const tokens = total(totals)
      if (tokens > 0) activeDays++
      sum += tokens
      reads += positive(totals?.cacheReadTokens)
      inputs += input(totals)
      days.push({ key, tokens })
    }
    return { startKey: days[0]?.key, endKey: days.at(-1)?.key, days, total: sum, activeDays,
      average: length ? sum / length : null, hitRate: inputs > 0 ? reads / inputs * 100 : null }
  }
  const baseline = windowFor(-7, 7), previous = windowFor(-14, 7)
  const status = baseline.activeDays ? 'ready' : 'empty'
  const reason = previous.total ? null : 'prior-empty'
  const changePercent = reason ? null : (baseline.total - previous.total) / previous.total * 100
  previous.comparison = { available: !reason, reason, changePercent,
    direction: reason ? null : Math.round(changePercent * 10) === 0 ? 'same' : changePercent > 0 ? 'up' : 'down' }
  let extra = {}
  if (metric === 'month') {
    const monthStart = 1 - day
    const lastMonthLength = new Date(year, month, 0, 12).getDate()
    const matched = Math.min(day - 1, lastMonthLength)
    const current = windowFor(monthStart, day)
    const prior = windowFor(monthStart - lastMonthLength, matched)
    const comparable = current.days.slice(0, matched).reduce((sum, row) => sum + row.tokens, 0)
    extra = { total: current.total, activeDays: current.activeDays, change: prior.total && comparable ? (comparable / prior.total - 1) * 100 : null }
  } else if (metric === 'today') {
    const today = total(bucket(keyAt(0))?.totals)
    extra = { total: today, share: baseline.average ? today / baseline.average * 100 : null }
  } else if (metric === 'cache') {
    extra = { rate: baseline.hitRate, points: baseline.hitRate === null || previous.hitRate === null ? null : baseline.hitRate - previous.hitRate }
  } else if (metric === 'peak') {
    for (const row of baseline.days) if (row.tokens && row.tokens >= (extra.total ?? 0)) extra = { total: row.tokens, date: row.key }
  } else if (metric === 'model') {
    const counts = new Map()
    for (const { key } of baseline.days) {
      for (const row of usage?.days?.[key]?.projects ?? []) {
        if (project !== 'all' && row.id !== project) continue
        for (const model of row.models ?? []) {
          const name = model.model || model.id
          if (name) counts.set(name, (counts.get(name) ?? 0) + total(model.totals))
        }
      }
    }
    for (const [name, tokens] of counts) if (tokens > (extra.total ?? 0) && baseline.total) extra = { name, total: tokens, share: tokens / baseline.total * 100 }
  }
  return { version: 1, todayKey: keyAt(0), status, baseline, previous, extra }
}

function createUsageForecast({ useTranslation, formatTokens: defaultFormat }) {
  function UsageForecast({ usage, project = 'all', now, cardStyle, rawTokens = false, formatTokens = defaultFormat }) {
    const t = useTranslation()
    const [metric, setMetric] = React.useState(() => {
      try {
        const saved = localStorage.getItem(USAGE_METRIC_KEY)
        if (USAGE_METRICS.includes(saved)) return saved
      } catch (_) {}
      return 'month'
    })
    const cache = React.useRef(null)
    if (!usage) return null
    const day = new Date(now ?? Date.now()).setHours(0, 0, 0, 0)
    const last = cache.current
    if (!last || last.usage !== usage || last.project !== project || last.metric !== metric || last.day !== day) {
      cache.current = { usage, project, metric, day, result: buildUsageForecast({ usage, project, now: day, metric }) }
    }
    const { status, baseline, previous, extra } = cache.current.result
    const el = React.createElement
    const date = (key) => key.slice(5).replace('-', '.')
    const percent = (n) => `${Math.round(n * 10) / 10}%`
    // 份额文本：非零不足 0.1% 显示 <0.1%，不四舍五入成 0%。
    const shareText = (n) => n > 0 && n < 0.1 ? '<0.1%' : percent(n)
    const change = (n) => Math.round(n * 10) === 0 ? t('trend.same') : `${n > 0 ? '↑' : '↓'} ${percent(Math.abs(n))}`
    const text = (key, value) => t('trend.' + key, { value })
    const sub = { fontSize: '12px', lineHeight: '17px', color: 'var(--dsw-alias-label-secondary)' }
    const hint = (value) => !rawTokens && Number.isFinite(value) ? { title: value.toLocaleString('en-US'), className: 'dshsvc-number-hint' } : {}
    const card = (id, label, value, detail, amount, subAmount) => el('div', { 'data-testid': 'usage-trend-' + id, style: {
      ...cardStyle, boxSizing: 'border-box', flex: '1 1 145px', minWidth: 0, fontVariantNumeric: 'tabular-nums',
    } }, el('div', { style: { ...sub, minHeight: '20px' } }, label),
    el('div', { ...hint(amount), style: { fontSize: '17px', lineHeight: '24px', fontWeight: 650, overflowWrap: 'anywhere' } }, value),
    el('div', { ...hint(subAmount), style: sub }, detail))
    const selector = el('select', { 'data-testid': 'usage-trend-selector', 'aria-label': t('trend.choose'), value: metric,
      style: { maxWidth: '100%', font: 'inherit', color: 'inherit', cursor: 'pointer', background: 'var(--dsh-svc-raised-bg)', border: 0, padding: 0 },
      onChange: (event) => {
        const next = event.target.value
        if (!USAGE_METRICS.includes(next)) return
        setMetric(next)
        try { localStorage.setItem(USAGE_METRIC_KEY, next) } catch (_) {}
      },
    }, USAGE_METRICS.map((key) => el('option', { key, value: key }, t('trend.' + key))))
    let value = '—', detail = t('trend.none')
    if (metric === 'month') {
      value = formatTokens(extra.total)
      detail = extra.change === null ? t('trend.monthDays', { count: extra.activeDays }) : text('monthChange', change(extra.change))
    } else if (metric === 'today') {
      value = formatTokens(extra.total)
      detail = extra.share === null ? '—' : text('progress', shareText(extra.share))
    } else if (metric === 'cache' && extra.rate !== null) {
      value = percent(extra.rate)
      detail = extra.points === null ? '—' : text('points', `${extra.points > 0 ? '+' : ''}${Math.round(extra.points * 10) / 10}`)
    } else if (metric === 'peak' && extra.date) {
      value = formatTokens(extra.total)
      detail = date(extra.date)
    } else if (metric === 'model' && extra.name) {
      value = extra.name
      detail = text('share', shareText(extra.share))
    }
    return el('div', { 'data-testid': 'usage-forecast', 'data-status': status, style: {
      minWidth: 0, marginTop: '10px', overflowWrap: 'anywhere',
      display: 'flex', flexWrap: 'wrap', gap: '8px',
    } },
      card('average', `${t('trend.average')} · ${date(baseline.startKey)} – ${date(baseline.endKey)}`, formatTokens(baseline.average), text('total', formatTokens(baseline.total)), baseline.average, baseline.total),
      card('comparison', text('week', date(baseline.startKey) + ' – ' + date(baseline.endKey)), previous.comparison.available ? change(previous.comparison.changePercent) : '—', text('previous', formatTokens(previous.average)), undefined, previous.average),
      card('extra', selector, value, detail, ['month', 'today', 'peak'].includes(metric) ? extra.total : undefined))
  }
  return { UsageForecast, buildUsageForecast }
}
