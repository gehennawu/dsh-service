// 客户端半分片：模型用量的近 7 个完整自然日趋势与未来 7 天平滑估算。
// 只消费既有 usage.days / projects 数据（零新增 RPC、零写入、零费用推断）。
// 今日是不完整日，基准取 D−7..D−1；上周取 D−14..D−8；预测区间取 D+1..D+7。
// 日均按 7 个自然日摊算（无记录日按 0），但至少 4 天有正用量才展示日均与预测；
// 与上周的百分比还要求上周也有至少 4 天记录，避免用单日尖峰硬算趋势。

const USAGE_FORECAST_MIN_ACTIVE_DAYS = 4
const USAGE_FORECAST_I18N = Object.freeze({
  zh: Object.freeze({
    'usage.forecast.title': '用量趋势与预测',
    'usage.forecast.basis': '基准：近 7 个完整自然日（{start}–{end}，不含今天）',
    'usage.forecast.average': '日均用量',
    'usage.forecast.averageValue': '{value} token / 天',
    'usage.forecast.total7': '7 日合计 {value} token',
    'usage.forecast.previous': '较上周',
    'usage.forecast.changeUp': '↑ {value}',
    'usage.forecast.changeDown': '↓ {value}',
    'usage.forecast.changeSame': '持平',
    'usage.forecast.previousAvg': '上周日均 {value} token',
    'usage.forecast.previousNone': '上周无记录',
    'usage.forecast.previousInsufficient': '样本不足（{days}/7 天）',
    'usage.forecast.next7': '未来 7 天预测',
    'usage.forecast.forecastValue': '约 {value} token',
    'usage.forecast.forecastRange': '{start}–{end}（明天起）',
    'usage.forecast.forecastBasis': '按近 7 日日均估算，不代表实际用量或费用。',
    'usage.forecast.notEnough': '近 7 个完整自然日仅 {days}/7 天有记录，暂不估算日均与未来用量（至少需 4 天）。',
    'usage.forecast.recordedTotal': '已记录用量 {value} token',
    'usage.forecast.empty': '近 7 个完整自然日暂无用量记录。',
    'usage.forecast.sampleRule': '日均按 7 个自然日摊算（无记录日按 0）；至少 4 天有记录才展示日均与预测，对比另需上周至少 4 天有记录。',
    'usage.forecast.note': '仅汇总输入、输出与缓存读写 token；未计入今日。',
  }),
  en: Object.freeze({
    'usage.forecast.title': 'Usage trend and forecast',
    'usage.forecast.basis': 'Baseline: last 7 complete local days ({start}–{end}, excluding today)',
    'usage.forecast.average': 'Daily average',
    'usage.forecast.averageValue': '{value} tokens / day',
    'usage.forecast.total7': '7-day total: {value} tokens',
    'usage.forecast.previous': 'vs previous week',
    'usage.forecast.changeUp': '↑ {value}',
    'usage.forecast.changeDown': '↓ {value}',
    'usage.forecast.changeSame': 'Unchanged',
    'usage.forecast.previousAvg': 'Previous week avg: {value} tokens',
    'usage.forecast.previousNone': 'No records last week',
    'usage.forecast.previousInsufficient': 'Insufficient sample ({days}/7 days)',
    'usage.forecast.next7': 'Next 7 days forecast',
    'usage.forecast.forecastValue': '~{value} tokens',
    'usage.forecast.forecastRange': '{start}–{end} (starting tomorrow)',
    'usage.forecast.forecastBasis': 'Extrapolated from the 7-day daily average; not actual usage or cost.',
    'usage.forecast.notEnough': 'Only {days}/7 of the last 7 complete days have records; daily average and forecast withheld (at least 4 days required).',
    'usage.forecast.recordedTotal': 'Recorded usage: {value} tokens',
    'usage.forecast.empty': 'No usage recorded in the last 7 complete local days.',
    'usage.forecast.sampleRule': 'The average divides by 7 calendar days (days without records count as 0). At least 4 recorded days are needed for the average and forecast; comparison also needs 4 recorded days last week.',
    'usage.forecast.note': 'Sums input, output, cache read/write tokens; excludes today.',
  }),
})

function usageForecastPad2(value) {
  return String(value).padStart(2, '0')
}

function usageForecastDayKey(date) {
  return `${date.getFullYear()}-${usageForecastPad2(date.getMonth() + 1)}-${usageForecastPad2(date.getDate())}`
}

function usageForecastDayKeyAt(anchor, offset) {
  // 以本地正午为锚，跨夏令时不会因 00:00 偶发不存在而跳到相邻日期。
  return usageForecastDayKey(new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + offset, 12, 0, 0, 0))
}

function usageForecastParseDayKey(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return null
  const [year, month, day] = key.split('-').map(Number)
  const date = new Date(year, month - 1, day, 12, 0, 0, 0)
  return usageForecastDayKey(date) === key ? date : null
}

function usageForecastFormatDay(key, locale) {
  const date = usageForecastParseDayKey(key)
  if (date === null) return String(key)
  try {
    return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' }).format(date)
  } catch (_) {
    return key
  }
}

function usageForecastTokens(value, locale) {
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) return '—'
  const tag = locale === 'zh' ? 'zh-CN' : 'en-US'
  const format = (raw) => raw.toLocaleString(tag, { maximumFractionDigits: 1 })
  if (number >= 1e9) return format(Math.round(number / 1e8) / 10) + 'B'
  if (number >= 1e6) return format(Math.round(number / 1e5) / 10) + 'M'
  if (number >= 1e3) return format(Math.round(number / 1e2) / 10) + 'K'
  return format(Math.round(number * 10) / 10)
}

function usageForecastPercent(value) {
  if (!Number.isFinite(value)) return '—'
  const rounded = Math.round(Math.abs(value) * 10) / 10
  return (Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)) + '%'
}

function usageForecastDayTotal(totals) {
  if (totals === null || typeof totals !== 'object') return 0
  let sum = 0
  // 口径与现有统计卡一致：输入 + 输出 + 缓存读 + 缓存写；非法值按 0 忽略。
  for (const field of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']) {
    const value = totals[field]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      const next = sum + value
      if (Number.isFinite(next)) sum = next
    }
  }
  return sum
}

function usageForecastDayTokens(usage, dayKey, project) {
  const days = usage !== null && typeof usage === 'object' ? usage.days : undefined
  if (days === null || typeof days !== 'object') return 0
  if (!Object.prototype.hasOwnProperty.call(days, dayKey)) return 0
  const bucket = days[dayKey]
  if (bucket === null || typeof bucket !== 'object') return 0
  if (project === 'all') return usageForecastDayTotal(bucket.totals)
  const rows = Array.isArray(bucket.projects) ? bucket.projects : []
  const found = rows.find((row) => row !== null && typeof row === 'object' && row.id === project)
  return found === undefined ? 0 : usageForecastDayTotal(found.totals)
}

function usageForecastWindow(usage, anchor, project, startOffset, endOffset) {
  const days = []
  let total = 0
  let activeDays = 0
  for (let offset = startOffset; offset <= endOffset; offset += 1) {
    const key = usageForecastDayKeyAt(anchor, offset)
    const tokens = usageForecastDayTokens(usage, key, project)
    if (tokens > 0) {
      activeDays += 1
      const next = total + tokens
      if (Number.isFinite(next)) total = next
    }
    days.push({ key, tokens })
  }
  return {
    startKey: days[0].key,
    endKey: days[days.length - 1].key,
    days,
    total,
    activeDays,
    average: null,
  }
}

// 纯分析函数：不读写 localStorage、不发请求、不读取当前真实时钟（now 可注入）。
// 返回的结构同时是组件与回归测试的单一事实源。
function buildUsageForecast({ usage, project = 'all', now = Date.now() } = {}) {
  const source = usage !== null && typeof usage === 'object' ? usage : {}
  const normalizedProject = project === undefined || project === null || project === 'all' ? 'all' : String(project)
  const rawNow = now instanceof Date ? now.getTime() : now
  const candidate = new Date(rawNow === undefined || rawNow === null ? Date.now() : rawNow)
  const current = Number.isFinite(candidate.getTime()) ? candidate : new Date()
  const anchor = new Date(current.getFullYear(), current.getMonth(), current.getDate(), 12, 0, 0, 0)
  const baseline = usageForecastWindow(source, anchor, normalizedProject, -7, -1)
  const previous = usageForecastWindow(source, anchor, normalizedProject, -14, -8)
  const status = baseline.activeDays === 0 ? 'empty' : baseline.activeDays < USAGE_FORECAST_MIN_ACTIVE_DAYS ? 'insufficient' : 'ready'
  if (status === 'ready') baseline.average = baseline.total / 7
  if (previous.activeDays >= USAGE_FORECAST_MIN_ACTIVE_DAYS) previous.average = previous.total / 7

  let compareReason = null
  if (status !== 'ready') compareReason = 'insufficient-baseline'
  else if (previous.activeDays === 0) compareReason = 'prior-empty'
  else if (previous.activeDays < USAGE_FORECAST_MIN_ACTIVE_DAYS) compareReason = 'prior-insufficient'
  else if (previous.total <= 0) compareReason = 'prior-zero'
  let changePercent = null
  let direction = null
  if (compareReason === null) {
    changePercent = ((baseline.total - previous.total) / previous.total) * 100
    direction = Math.round(changePercent * 10) === 0 ? 'same' : changePercent > 0 ? 'up' : 'down'
  }

  const forecastAvailable = status === 'ready'
  const forecastTotal = forecastAvailable ? baseline.average * 7 : null
  return {
    version: 1,
    project: normalizedProject,
    todayKey: usageForecastDayKey(anchor),
    minActiveDays: USAGE_FORECAST_MIN_ACTIVE_DAYS,
    status,
    baseline,
    previous: {
      ...previous,
      comparison: {
        available: compareReason === null,
        reason: compareReason,
        changePercent,
        direction,
      },
    },
    forecast: {
      startKey: usageForecastDayKeyAt(anchor, 1),
      endKey: usageForecastDayKeyAt(anchor, 7),
      available: forecastAvailable,
      reason: status === 'ready' ? null : status === 'empty' ? 'empty' : 'insufficient-baseline',
      total: forecastTotal,
      average: forecastAvailable ? baseline.average : null,
    },
  }
}

function createUsageForecast({ useTranslation, currentUiLocale, formatTokens } = {}) {
  const interpolate = (template, params) => String(template).replace(/\{(\w+)\}/g, (match, name) => (
    params !== undefined && params !== null && Object.prototype.hasOwnProperty.call(params, name)
      ? String(params[name])
      : match
  ))
  function UsageForecast({ usage, project = 'all', now } = {}) {
    const translate = useTranslation?.()
    if (usage === null || typeof usage !== 'object') return null
    let locale = 'en'
    try { if (typeof currentUiLocale === 'function' && currentUiLocale() === 'zh') locale = 'zh' } catch (_) {}
    const text = (key, params) => {
      let value = null
      try { if (typeof translate === 'function') value = translate(key, params) } catch (_) { value = null }
      if (typeof value === 'string' && value !== '' && value !== key) return value
      return interpolate(USAGE_FORECAST_I18N[locale]?.[key] ?? USAGE_FORECAST_I18N.en[key] ?? key, params)
    }
    const tokens = (value) => typeof formatTokens === 'function' ? formatTokens(value) : usageForecastTokens(value, locale)
    const model = buildUsageForecast({ usage, project, now })
    const day = (key) => usageForecastFormatDay(key, locale)
    const basis = text('usage.forecast.basis', { start: day(model.baseline.startKey), end: day(model.baseline.endKey) })
    const sectionStyle = {
      margin: '10px 0', padding: '9px 10px 10px', borderRadius: '8px',
      border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsh-svc-raised-bg)',
      color: 'var(--dsw-alias-label-primary)', minWidth: 0, overflowWrap: 'anywhere',
    }

    if (model.status === 'empty') {
      return React.createElement('section', {
        'data-testid': 'usage-forecast',
        'data-status': 'empty',
        'aria-label': text('usage.forecast.title'),
        style: sectionStyle,
      },
        React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '3px 10px' } },
          React.createElement('strong', { style: { fontSize: '12px', fontWeight: 650 } }, text('usage.forecast.title')),
          React.createElement('span', { 'data-testid': 'usage-forecast-basis', style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } }, basis)),
        React.createElement('p', { 'data-testid': 'usage-forecast-empty', style: { margin: '7px 0 0', fontSize: '11px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' } }, text('usage.forecast.empty')))
    }

    const cardStyle = {
      padding: '8px 9px', borderRadius: '6px', minWidth: 0,
      border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-2)',
      fontVariantNumeric: 'tabular-nums',
    }
    const labelStyle = { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.35 }
    const valueStyle = { marginTop: '3px', fontSize: '14px', fontWeight: 650, lineHeight: 1.35, overflowWrap: 'anywhere' }
    const subStyle = { marginTop: '3px', fontSize: '11px', lineHeight: 1.4, color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' }

    let comparisonValue = text('usage.forecast.previousNone')
    let comparisonSub = ''
    let comparisonState = 'insufficient'
    if (model.status === 'ready') {
      if (model.previous.comparison.available) {
        const { direction, changePercent } = model.previous.comparison
        comparisonState = direction
        comparisonValue = direction === 'same'
          ? text('usage.forecast.changeSame')
          : text(direction === 'up' ? 'usage.forecast.changeUp' : 'usage.forecast.changeDown', { value: usageForecastPercent(changePercent) })
        comparisonSub = text('usage.forecast.previousAvg', { value: tokens(model.previous.average) })
      } else if (model.previous.comparison.reason === 'prior-empty') {
        comparisonState = 'empty'
      } else if (model.previous.comparison.reason === 'prior-zero') {
        comparisonState = 'empty'
        comparisonValue = text('usage.forecast.previousNone')
      } else {
        comparisonState = 'insufficient'
        comparisonValue = text('usage.forecast.previousInsufficient', { days: model.previous.activeDays })
      }
    } else {
      comparisonValue = text('usage.forecast.previousInsufficient', { days: model.previous.activeDays })
    }

    const header = React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '3px 10px' } },
      React.createElement('strong', { style: { fontSize: '12px', fontWeight: 650 } }, text('usage.forecast.title')),
      React.createElement('span', { 'data-testid': 'usage-forecast-basis', style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } }, basis))
    const footnotes = React.createElement('div', { 'data-testid': 'usage-forecast-note', style: { marginTop: '8px', fontSize: '11px', lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' } },
      model.status === 'ready' ? text('usage.forecast.forecastBasis') : null,
      React.createElement('div', null, text('usage.forecast.sampleRule')),
      React.createElement('div', null, text('usage.forecast.note')))

    if (model.status === 'insufficient') {
      return React.createElement('section', {
        'data-testid': 'usage-forecast',
        'data-status': 'insufficient',
        'data-active-days': String(model.baseline.activeDays),
        'aria-label': text('usage.forecast.title'),
        style: sectionStyle,
      },
        header,
        React.createElement('p', { 'data-testid': 'usage-forecast-insufficient', style: { margin: '7px 0 0', fontSize: '11px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' } },
          text('usage.forecast.notEnough', { days: model.baseline.activeDays })),
        React.createElement('p', { 'data-testid': 'usage-forecast-recorded', style: { margin: '3px 0 0', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } },
          text('usage.forecast.recordedTotal', { value: tokens(model.baseline.total) })),
        footnotes)
    }

    const forecastValue = text('usage.forecast.forecastValue', { value: tokens(model.forecast.total) })
    return React.createElement('section', {
      'data-testid': 'usage-forecast',
      'data-status': 'ready',
      'data-active-days': String(model.baseline.activeDays),
      'data-baseline-start': model.baseline.startKey,
      'data-baseline-end': model.baseline.endKey,
      'data-forecast-start': model.forecast.startKey,
      'data-forecast-end': model.forecast.endKey,
      'aria-label': text('usage.forecast.title'),
      style: sectionStyle,
    },
      header,
      React.createElement('div', {
        'data-testid': 'usage-forecast-metrics',
        style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))', gap: '8px', marginTop: '8px', minWidth: 0 },
      },
        React.createElement('div', { 'data-testid': 'usage-forecast-average', style: cardStyle },
          React.createElement('div', { style: labelStyle }, text('usage.forecast.average')),
          React.createElement('div', { style: valueStyle }, text('usage.forecast.averageValue', { value: tokens(model.baseline.average) })),
          React.createElement('div', { style: subStyle }, text('usage.forecast.total7', { value: tokens(model.baseline.total) }))),
        React.createElement('div', { 'data-testid': 'usage-forecast-comparison', 'data-state': comparisonState, style: cardStyle },
          React.createElement('div', { style: labelStyle }, text('usage.forecast.previous')),
          React.createElement('div', { style: valueStyle }, comparisonValue),
          comparisonSub === '' ? null : React.createElement('div', { style: subStyle }, comparisonSub)),
        React.createElement('div', { 'data-testid': 'usage-forecast-projection', style: cardStyle },
          React.createElement('div', { style: labelStyle }, text('usage.forecast.next7')),
          React.createElement('div', { style: valueStyle }, forecastValue),
          React.createElement('div', { style: subStyle }, text('usage.forecast.forecastRange', { start: day(model.forecast.startKey), end: day(model.forecast.endKey) })))),
      footnotes)
  }
  return { UsageForecast, buildUsageForecast }
}
