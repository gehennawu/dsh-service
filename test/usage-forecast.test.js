import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../src/client/usage-forecast.js', import.meta.url), 'utf8')
const context = vm.createContext({})
vm.runInContext(source + '\nthis.dict = USAGE_FORECAST_I18N', context)
const now = new Date(2026, 11, 19, 15)
const bucket = (inputTokens, extra) => ({ totals: { inputTokens, ...extra }, projects: [] })
const analyze = (days, metric = 'month', project = 'all', date = now) => context.buildUsageForecast({ usage: { days }, metric, project, now: date })

test('week windows exclude today and future records, include four token fields and honor project scope', () => {
  const days = { '2026-12-19': bucket(999), '2026-12-20': bucket(1000) }
  for (let d = 5; d <= 18; d++) {
    const row = bucket(d < 12 ? 25 : 40, d < 12 ? {} : { outputTokens: 30, cacheReadTokens: 20, cacheWriteTokens: 10 })
    row.projects.push({ id: 'one', totals: { inputTokens: 10 } })
    days['2026-12-' + String(d).padStart(2, '0')] = row
  }
  const before = JSON.stringify(days)
  const { baseline, previous, status } = analyze(days)
  assert.equal(status, 'ready')
  assert.equal(baseline.startKey, '2026-12-12')
  assert.equal(baseline.endKey, '2026-12-18')
  assert.equal(baseline.total, 700)
  assert.equal(baseline.average, 100)
  assert.equal(previous.comparison.changePercent, 300)
  assert.equal(analyze(days, 'today').extra.share, 999)
  assert.equal(analyze(days, 'month', 'one').baseline.average, 10)
  assert.equal(analyze(days, 'month', 'one').previous.comparison.direction, 'same')
  assert.equal(analyze(days, 'month', 'missing').status, 'empty')
  assert.equal(JSON.stringify(days), before)
})

test('weekly average counts idle days as zero and compares even one active day per week', () => {
  const sparse = { '2026-12-12': bucket(70), '2026-12-05': bucket(35) }
  assert.equal(analyze(sparse).baseline.average, 10)
  assert.equal(analyze(sparse).previous.comparison.changePercent, 100)
  assert.equal(analyze({}).previous.comparison.changePercent, null)
  const days = { '2026-12-12': bucket(70), '2026-12-13': bucket(70), '2026-12-14': bucket(70), '2026-12-15': bucket('10', { outputTokens: -10, cacheReadTokens: Infinity, cacheWriteTokens: NaN }) }
  assert.equal(analyze(days).baseline.average, 30)
  assert.equal(analyze(days).baseline.total, 210)
  assert.equal(analyze(days, 'today').extra.share, 0)
  days['2026-12-15'] = bucket(70)
  assert.equal(analyze(days).baseline.average, 40)
  assert.equal(analyze(days).previous.comparison.available, false)
  for (let d = 5; d <= 8; d++) days[`2026-12-0${d}`] = bucket(140)
  assert.equal(analyze(days).previous.comparison.changePercent, -50)
})

test('month includes today but compares only matching completed days across leap month and year boundaries', () => {
  const days = { '2024-02-29': bucket(50), '2024-03-29': bucket(100), '2024-03-30': bucket(40), '2024-03-31': bucket(80), '2024-04-01': bucket(999) }
  const march = analyze(days, 'month', 'all', new Date(2024, 2, 31)).extra
  assert.equal(march.total, 220)
  assert.equal(march.change, 100)
  const jan = { '2025-12-01': bucket(200), '2026-01-01': bucket(100), '2026-01-02': bucket(300) }
  assert.equal(analyze(jan, 'month', 'all', new Date(2026, 0, 1)).extra.change, null)
  assert.equal(analyze(jan, 'month', 'all', new Date(2026, 0, 2)).extra.change, -50)
})

test('cache rate weights tokens instead of averaging daily percentages, peak ties favor newest', () => {
  const days = { '2026-12-05': bucket(50, { cacheReadTokens: 50 }), '2026-12-12': bucket(0, { cacheReadTokens: 10, outputTokens: 80 }), '2026-12-18': bucket(60, { cacheWriteTokens: 30 }) }
  assert.equal(analyze(days, 'cache').extra.rate, 10)
  assert.equal(analyze(days, 'cache').extra.points, -40)
  assert.equal(analyze(days, 'peak').extra.date, '2026-12-18')
  assert.equal(analyze({}, 'cache').extra.rate, null)
  assert.equal(analyze({}, 'peak').extra.date, undefined)
})

test('top model combines usage across providers and respects the selected project', () => {
  const model = (id, name, inputTokens) => ({ id, model: name, totals: { inputTokens } })
  const days = { '2026-12-12': { totals: { inputTokens: 100 }, projects: [
    { id: 'p', totals: { inputTokens: 70 }, models: [model('a/x', 'x', 30), model('a/y', 'y', 40)] },
    { id: 'q', totals: { inputTokens: 30 }, models: [model('b/x', 'x', 30)] },
  ] } }
  assert.equal(analyze(days, 'model').extra.name, 'x')
  assert.equal(analyze(days, 'model').extra.share, 60)
  assert.equal(analyze(days, 'model', 'p').extra.name, 'y')
  assert.equal(analyze({}, 'model').extra.name, undefined)
})

test('all five choices have translated labels and details, persisted or invalid preferences load safely', () => {
  const { zh, en } = context.dict
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  context.React = { createElement: (type, props, ...children) => ({ type, props, children }), useRef: () => ({ current: null }), useState: (init) => [typeof init === 'function' ? init() : init, () => {}] }
  for (const lang of [zh, en]) {
    const { UsageForecast } = context.createUsageForecast({ useTranslation: () => (key) => { assert.ok(lang[key], key); return lang[key] }, formatTokens: String })
    for (const saved of ['month', 'today', 'peak', 'model', 'cache', 'invalid']) {
      context.localStorage = { getItem: () => saved }
      const result = UsageForecast({ usage: { days: {} }, now })
      const selector = result.children[2].children[0].children[0]
      assert.equal(selector.props.value, saved === 'invalid' ? 'month' : saved)
      assert.equal(selector.children[0].length, 5)
      assert.equal(result.children.length, 3)
    }
  }
})

test('today share below 0.1% keeps the <0.1% floor instead of rounding to 0%', () => {
  const { zh } = context.dict
  context.React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useRef: () => ({ current: null }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
  }
  context.localStorage = { getItem: () => 'today' }
  const days = {}
  for (let day = 12; day <= 18; day++) days[`2026-12-${day}`] = { totals: { inputTokens: 1_000_000 }, projects: [] }
  days['2026-12-19'] = { totals: { inputTokens: 1 }, projects: [] }
  const translate = (key, params = {}) => (zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => params[name] ?? '')
  const { UsageForecast } = context.createUsageForecast({ useTranslation: () => translate, formatTokens: String })
  const result = UsageForecast({ usage: { days }, now })
  const extra = result.children[2]
  assert.equal(extra.props['data-testid'], 'usage-trend-extra')
  assert.equal(extra.children[2].children[0], '日均的 <0.1%')
})
