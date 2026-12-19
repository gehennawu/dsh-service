import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../src/client/usage-forecast.js', import.meta.url), 'utf8')
const context = vm.createContext({
  React: {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false) }
    },
  },
})
vm.runInContext(source + '\nthis.__usageForecast = { USAGE_FORECAST_I18N, createUsageForecast, buildUsageForecast }', context)
const { USAGE_FORECAST_I18N, createUsageForecast, buildUsageForecast } = context.__usageForecast

const NOW = new Date(2026, 11, 19, 15, 30) // 本地 2026-12-19 下午；今天是不完整日。

function localKey(offset) {
  const date = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + offset, 12)
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function totalsOf(value) {
  return {
    inputTokens: value * 0.4,
    outputTokens: value * 0.2,
    cacheReadTokens: value * 0.3,
    cacheWriteTokens: value * 0.1,
  }
}

function bucket(all, p1, p2) {
  return {
    totals: totalsOf(all),
    projects: [
      { id: 'p1', title: 'Project One', totals: totalsOf(p1) },
      { id: 'p2', title: 'Project Two', totals: totalsOf(p2) },
    ],
  }
}

function allProjectsFixture() {
  const days = {
    [localKey(-15)]: bucket(999999, 999999, 999999),
    [localKey(0)]: bucket(888888, 888888, 888888),
    [localKey(1)]: bucket(777777, 777777, 777777),
  }
  for (let offset = -14; offset <= -8; offset += 1) days[localKey(offset)] = bucket(100, 30, 70)
  for (let offset = -7; offset <= -1; offset += 1) {
    const all = (offset + 8) * 100
    days[localKey(offset)] = bucket(all, all * 0.6, all * 0.4)
  }
  return days
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return (node.children ?? []).map(textOf).filter(Boolean).join(' ')
}

function byTestId(node, id) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (node.props?.['data-testid'] === id) return node
  for (const child of node.children ?? []) {
    const found = byTestId(child, id)
    if (found !== null) return found
  }
  return null
}

function dictionaryTranslator(dictionary, locale) {
  return (key, params) => {
    const template = dictionary[locale]?.[key] ?? dictionary.en[key] ?? key
    return template.replace(/\{(\w+)\}/g, (match, name) => (
      params !== undefined && params !== null && Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
    ))
  }
}

test('windows use only the last 7 complete local days, include all token fields, and filter projects', () => {
  const usage = deepFreeze({ days: allProjectsFixture(), indexedSessions: 12 })
  const before = JSON.stringify(usage)
  const all = buildUsageForecast({ usage, now: NOW })
  assert.equal(all.version, 1)
  assert.equal(all.status, 'ready')
  assert.equal(all.minActiveDays, 4)
  assert.equal(all.todayKey, localKey(0))
  assert.equal(all.baseline.startKey, localKey(-7))
  assert.equal(all.baseline.endKey, localKey(-1))
  assert.equal(all.baseline.total, 2800)
  assert.equal(all.baseline.activeDays, 7)
  assert.equal(all.baseline.average, 400)
  assert.equal(all.previous.startKey, localKey(-14))
  assert.equal(all.previous.endKey, localKey(-8))
  assert.equal(all.previous.total, 700)
  assert.equal(all.previous.activeDays, 7)
  assert.equal(all.previous.average, 100)
  assert.deepEqual({ ...all.previous.comparison }, { available: true, reason: null, changePercent: 300, direction: 'up' })
  assert.equal(all.forecast.startKey, localKey(1))
  assert.equal(all.forecast.endKey, localKey(7))
  assert.equal(all.forecast.available, true)
  assert.equal(all.forecast.total, 2800, 'flat 7-day projection equals the 7-day baseline total')
  assert.equal(all.forecast.average, 400)
  assert.equal(all.baseline.days.length, 7)

  const p1 = buildUsageForecast({ usage, project: 'p1', now: NOW })
  assert.equal(p1.status, 'ready')
  assert.equal(p1.baseline.total, 1680)
  assert.equal(p1.baseline.average, 240)
  assert.equal(p1.previous.total, 210)
  assert.equal(p1.previous.comparison.changePercent, 700)
  const p2 = buildUsageForecast({ usage, project: 'p2', now: NOW })
  assert.equal(p2.baseline.total, 1120)
  assert.ok(Math.abs(p2.previous.comparison.changePercent - ((1120 - 490) / 490) * 100) < 1e-9)
  assert.equal(p2.forecast.total, 1120)

  const missing = buildUsageForecast({ usage, project: 'missing', now: NOW })
  assert.equal(missing.status, 'empty')
  assert.equal(missing.baseline.total, 0)
  assert.equal(missing.forecast.available, false)
  assert.equal(missing.forecast.reason, 'empty')
  assert.equal(missing.previous.comparison.available, false)
  assert.equal(missing.previous.comparison.reason, 'insufficient-baseline')
  assert.equal(JSON.stringify(usage), before, 'analysis and rendering inputs are never mutated')
})

test('fewer than four active days withholds average and forecast while keeping the recorded total', () => {
  const days = { [localKey(0)]: bucket(500000, 500000, 0) }
  for (let offset = -14; offset <= -8; offset += 1) days[localKey(offset)] = bucket(100, 100, 0)
  days[localKey(-7)] = bucket(300, 300, 0)
  days[localKey(-2)] = { totals: totalsOf(0), projects: [] }
  days[localKey(-4)] = bucket(600, 600, 0)
  days[localKey(-1)] = bucket(900, 900, 0)
  const usage = { days }
  const low = buildUsageForecast({ usage, now: NOW })
  assert.equal(low.status, 'insufficient')
  assert.equal(low.baseline.total, 1800)
  assert.equal(low.baseline.activeDays, 3)
  assert.equal(low.baseline.average, null)
  assert.equal(low.previous.average, 100)
  assert.equal(low.previous.comparison.available, false)
  assert.equal(low.previous.comparison.reason, 'insufficient-baseline')
  assert.equal(low.forecast.available, false)
  assert.equal(low.forecast.total, null)
  assert.equal(low.forecast.average, null)

  days[localKey(-3)] = bucket(700, 700, 0)
  const boundary = buildUsageForecast({ usage, now: NOW })
  assert.equal(boundary.status, 'ready', 'exactly four recorded days is enough')
  assert.equal(boundary.baseline.activeDays, 4)
  assert.equal(boundary.baseline.total, 2500)
  assert.ok(Math.abs(boundary.baseline.average - 2500 / 7) < 1e-9)
  assert.equal(boundary.forecast.total, 2500)
  assert.equal(boundary.previous.comparison.available, true)
})

test('comparison degrades independently from a valid forecast and supports down/same directions', () => {
  const days = {}
  for (let offset = -7; offset <= -1; offset += 1) days[localKey(offset)] = bucket(100, 100, 0)
  const noPrior = buildUsageForecast({ usage: { days }, now: NOW })
  assert.equal(noPrior.status, 'ready')
  assert.equal(noPrior.previous.activeDays, 0)
  assert.equal(noPrior.previous.comparison.available, false)
  assert.equal(noPrior.previous.comparison.reason, 'prior-empty')
  assert.equal(noPrior.previous.comparison.changePercent, null)
  assert.equal(noPrior.previous.comparison.direction, null)
  assert.equal(noPrior.forecast.available, true)
  assert.equal(noPrior.forecast.total, 700)

  for (const offset of [-14, -13, -12]) days[localKey(offset)] = bucket(200, 200, 0)
  const priorFew = buildUsageForecast({ usage: { days }, now: NOW })
  assert.equal(priorFew.previous.activeDays, 3)
  assert.equal(priorFew.previous.comparison.reason, 'prior-insufficient')
  assert.equal(priorFew.previous.comparison.available, false)
  assert.equal(priorFew.previous.average, null)
  assert.equal(priorFew.forecast.available, true)

  for (const offset of [-11, -10, -9, -8]) days[localKey(offset)] = bucket(200, 200, 0)
  const down = buildUsageForecast({ usage: { days }, now: NOW })
  assert.equal(down.previous.total, 7 * 200)
  assert.equal(down.previous.activeDays, 7)
  assert.equal(down.previous.comparison.available, true)
  assert.equal(down.previous.comparison.changePercent, -50)
  assert.equal(down.previous.comparison.direction, 'down')

  for (const offset of [-14, -13, -12, -11, -10, -9, -8]) days[localKey(offset)] = bucket(100, 100, 0)
  const same = buildUsageForecast({ usage: { days }, now: NOW })
  assert.equal(same.previous.comparison.available, true)
  assert.equal(same.previous.comparison.changePercent, 0)
  assert.equal(same.previous.comparison.direction, 'same')
})

test('malformed or negative token fields are ignored without inflating samples', () => {
  const days = {}
  for (let offset = -7; offset <= -1; offset += 1) {
    days[localKey(offset)] = { totals: { inputTokens: '1000', outputTokens: -50, cacheReadTokens: Number.NaN, cacheWriteTokens: Number.POSITIVE_INFINITY } }
  }
  const invalid = buildUsageForecast({ usage: { days }, now: NOW })
  assert.equal(invalid.status, 'empty')
  assert.equal(invalid.baseline.total, 0)
  assert.equal(invalid.baseline.activeDays, 0)

  for (let offset = -7; offset <= -4; offset += 1) {
    days[localKey(offset)] = { totals: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 20, cacheWriteTokens: 10 } }
  }
  const mixed = buildUsageForecast({ usage: { days }, now: NOW })
  assert.equal(mixed.status, 'ready')
  assert.equal(mixed.baseline.activeDays, 4)
  assert.equal(mixed.baseline.total, 4 * 180)
  assert.equal(mixed.baseline.average, 4 * 180 / 7)
  assert.equal(mixed.forecast.total, 4 * 180)
  assert.equal(buildUsageForecast({ usage: null, now: NOW }).status, 'empty')
  assert.equal(buildUsageForecast({ usage: { days: [] }, now: NOW }).status, 'empty')
  assert.equal(buildUsageForecast({ usage: { days }, now: new Date('invalid') }).status === 'ready' || buildUsageForecast({ usage: { days }, now: new Date('invalid') }).status === 'empty', true)
})

test('Chinese forecast renders average, comparison and projection with honest disclosures', () => {
  const usage = deepFreeze({ days: allProjectsFixture() })
  const factory = createUsageForecast({
    useTranslation: () => dictionaryTranslator(USAGE_FORECAST_I18N, 'zh'),
    currentUiLocale: () => 'zh',
  })
  const render = factory.UsageForecast({ usage, now: NOW })
  assert.equal(render.type, 'section')
  assert.equal(render.props['data-testid'], 'usage-forecast')
  assert.equal(render.props['data-status'], 'ready')
  assert.equal(render.props['data-baseline-start'], localKey(-7))
  assert.equal(render.props['data-baseline-end'], localKey(-1))
  assert.equal(render.props['data-forecast-start'], localKey(1))
  assert.equal(render.props['data-forecast-end'], localKey(7))
  assert.equal(render.props.style.minWidth, 0)
  assert.equal(render.props.style.overflowWrap, 'anywhere')
  const text = textOf(render)
  assert.match(text, /用量趋势与预测/)
  assert.match(text, /基准：近 7 个完整自然日.*不含今天/)
  assert.match(text, /日均用量/)
  assert.match(text, /400 token \/ 天/)
  assert.match(text, /7 日合计 2\.8K token/)
  assert.match(text, /较上周/)
  assert.match(text, /↑ 300%/)
  assert.match(text, /上周日均 100 token/)
  assert.match(text, /未来 7 天预测/)
  assert.match(text, /约 2\.8K token/)
  assert.match(text, /按近 7 日日均估算，不代表实际用量或费用/)
  assert.match(text, /日均按 7 个自然日摊算（无记录日按 0）；至少 4 天有记录才展示日均与预测，对比另需上周至少 4 天有记录/)
  assert.match(text, /未计入今日/)
  assert.equal(byTestId(render, 'usage-forecast-comparison').props['data-state'], 'up')
  const metrics = byTestId(render, 'usage-forecast-metrics')
  assert.match(metrics.props.style.gridTemplateColumns, /minmax\(min\(100%, 150px\), 1fr\)/)
  assert.equal(byTestId(render, 'usage-forecast-projection') !== null, true)
})

test('English, undersampled and empty states render their own copy without fabricated numbers', () => {
  const usage = deepFreeze({ days: allProjectsFixture() })
  const fallback = createUsageForecast({ currentUiLocale: () => 'en' }).UsageForecast({ usage, now: NOW })
  const enText = textOf(fallback)
  assert.match(enText, /Usage trend and forecast/)
  assert.match(enText, /400 tokens \/ day/)
  assert.match(enText, /↑ 300%/)
  assert.match(enText, /2\.8K tokens/)
  assert.match(enText, /Extrapolated from the 7-day daily average; not actual usage or cost\./)

  const days = { [localKey(-7)]: bucket(300, 300, 0), [localKey(-4)]: bucket(600, 600, 0), [localKey(-1)]: bucket(900, 900, 0) }
  const zh = createUsageForecast({ useTranslation: () => dictionaryTranslator(USAGE_FORECAST_I18N, 'zh'), currentUiLocale: () => 'zh' })
  const low = zh.UsageForecast({ usage: { days }, now: NOW })
  assert.equal(low.props['data-status'], 'insufficient')
  assert.equal(byTestId(low, 'usage-forecast-average'), null)
  assert.equal(byTestId(low, 'usage-forecast-projection'), null)
  const lowText = textOf(low)
  assert.match(lowText, /仅 3\/7 天有记录，暂不估算日均与未来用量/)
  assert.match(lowText, /已记录用量 1\.8K token/)
  assert.doesNotMatch(lowText, /日均用量|未来 7 天预测|暂无用量记录/)
  assert.equal(byTestId(low, 'usage-forecast-note') !== null, true)

  const empty = zh.UsageForecast({ usage: { days: { [localKey(0)]: bucket(100, 100, 0) } }, now: NOW })
  assert.equal(empty.props['data-status'], 'empty')
  assert.match(textOf(empty), /近 7 个完整自然日暂无用量记录/)
  assert.equal(byTestId(empty, 'usage-forecast-metrics'), null)
  assert.equal(zh.UsageForecast({ usage: null, now: NOW }), null)
})

test('zh and en dictionaries are complete mirrors and cover every rendered key', () => {
  assert.deepEqual(Object.keys(USAGE_FORECAST_I18N.zh).sort(), Object.keys(USAGE_FORECAST_I18N.en).sort())
  for (const key of [
    'usage.forecast.title', 'usage.forecast.basis', 'usage.forecast.average',
    'usage.forecast.averageValue', 'usage.forecast.total7', 'usage.forecast.previous',
    'usage.forecast.changeUp', 'usage.forecast.changeDown', 'usage.forecast.changeSame',
    'usage.forecast.previousAvg', 'usage.forecast.previousNone',
    'usage.forecast.previousInsufficient', 'usage.forecast.next7',
    'usage.forecast.forecastValue', 'usage.forecast.forecastRange',
    'usage.forecast.forecastBasis', 'usage.forecast.notEnough',
    'usage.forecast.recordedTotal', 'usage.forecast.empty',
    'usage.forecast.sampleRule', 'usage.forecast.note',
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(USAGE_FORECAST_I18N.zh, key), `zh missing ${key}`)
    assert.ok(Object.prototype.hasOwnProperty.call(USAGE_FORECAST_I18N.en, key), `en missing ${key}`)
  }
  for (const locale of ['zh', 'en']) {
    for (const [key, value] of Object.entries(USAGE_FORECAST_I18N[locale])) {
      assert.ok(key.startsWith('usage.forecast.'))
      assert.equal(typeof value, 'string')
      assert.ok(value.trim().length > 0)
    }
  }
})
