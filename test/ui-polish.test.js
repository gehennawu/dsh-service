import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/client/apply.js', import.meta.url), 'utf8')

test('browse timestamps distinguish local midnight, year change and missing dates', () => {
  const start = source.indexOf('function browseTime(')
  const browse = Function(`${source.slice(start, source.indexOf('function formatSessionTime(', start))}; return browseTime`)()
  const format = (date, now = new Date(2026, 0, 1, 0, 1)) => browse(date, key => key, now)
  assert.deepEqual(format(new Date(2025, 11, 31, 23, 59, 4)), { label: 'time.yesterday 23:59', title: '2025-12-31 23:59:04' })
  assert.equal(format(new Date(2026, 0, 1)).label, 'overview.backup.today 00:00')
  assert.equal(format(new Date(2025, 11, 30)).label, '2025-12-30')
  assert.equal(format(new Date(2026, 2, 8, 11, 3), new Date(2026, 2, 10)).label, '03-08 11:03')
  for (const bad of [null, undefined, 0, NaN, 'bad']) assert.equal(format(bad).label, 'sessions.status.unavailableTime')
})

test('trend dots and pills opt out of superellipse; numeric hints stay non-actionable', () => {
  for (const name of ['overview-trend-dot', 'token-format', 'usage-project-toggle']) {
    assert.match(source, new RegExp(`\\.dshsvc-${name}\\{[^}]*corner-shape:round`))
  }
  assert.match(source, /\.dshsvc-number-hint\{cursor:default;[^}]*tabular-nums/)
  assert.match(source, /a\[href\].*focus-visible.*underline dotted/)
})
