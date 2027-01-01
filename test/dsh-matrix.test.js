import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VERIFIED_DSH_BASELINE as baseline } from '../compat-self-check.js'
import { issueMarkerFor, formatUpstreamIssueBody } from '../scripts/check-dsh-upstream.mjs'
import { assess, makePlan, readProbe, report } from '../scripts/dsh-matrix.mjs'

const version = '9.1.0-rc.1'
const distTags = { latest: version, next: version, alpha: '9.1.0-alpha.3' }
const watch = { mode: 'watch', baseline, distTags }
const release = { version, tags: ['latest', 'next'] }

function goodProbe() {
  return {
    runtime: { ok: true, detail: 'RPC OK', auth: { unauthorizedStatus: 401, authenticatedStatus: 200 },
      browser: { ok: true, detail: '配置通过', statuses: [200, 404, 404, 200, 200], widths: [390, 360] },
    },
    compatReport: {
      ok: true, openCeiling: true, enginesDsh: '>=0.2.0-rc.2',
      stems: { activeHit: ['stem'], activeMissing: [], legacyOnlyCount: 0 },
      slots: { activeHit: ['slot'], activeMissing: [], legacyOnly: [] },
      hostContracts: { missingServices: [], missingEvents: [] },
    },
  }
}

test('legacy file-save evidence is ignored without breaking probe or verdict compatibility', () => {
  const probe = goodProbe()
  assert.equal(assess(version, probe).failed, false)
  probe.runtime.fileWrite = { ok: false, detail: '旧编辑器保存失败', steps: ['saved'] }
  assert.equal(assess(version, probe).failed, false)
  assert.equal(assess('0.1.5-rc.2', probe).failed, false)
  const dir = mkdtempSync(join(tmpdir(), 'dsh-matrix-fw-'))
  try {
    writeFileSync(join(dir, `probe-${version}.json`), JSON.stringify({
      version,
      runtime: { ok: true, fileWrite: { ok: false, detail: 'ok <script>alert(1)</script>\u0000|inject', steps: ['/etc/passwd'] } },
      compatReport: null,
    }))
    const result = readProbe(version, dir)
    assert.equal(result.missing, undefined)
    assert.equal(Object.hasOwn(result.runtime, 'fileWrite'), false)
    assert.doesNotMatch(JSON.stringify(result), /旧编辑器|alert\(1\)|\/etc\/passwd/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('known gaps are scoped to exact releases and contract categories; new gaps fail', () => {
  const probe = goodProbe()
  assert.match(assess(version, probe).label, /🟢/)
  const c = probe.compatReport
  c.ok = false
  c.slots.activeMissing.push('conversation.input.model.pane')
  const known = assess('0.2.2-rc.5', probe)
  assert.match(known.label, /🔵/)
  assert.equal(known.failed, false)
  for (const v of ['0.2.2-rc.4', '0.2.3-alpha.3', version]) assert.equal(assess(v, probe).failed, true)
  c.hostContracts.missingEvents.push('conversation.input.model.pane')
  const drift = assess('0.2.2-rc.5', probe)
  assert.deepEqual(drift.unexpected, ['事件:conversation.input.model.pane'])
  assert.equal(drift.failed, true)
  assert.match(drift.label, /🟠/)
  const body = formatUpstreamIssueBody({ release, ...probe, verdict: drift })
  assert.match(body, /未登记差异：`事件:/)
  assert.match(body, /已登记差异：`槽位:/)
  assert.match(body, /匿名 401 \/ 认证 200/)
})

test('auth evidence is mandatory even when a runner claims success on an old release', () => {
  for (const [anonymous, authenticated] of [[200, 200], [403, 200], [401, 403], [null, null]]) {
    const probe = goodProbe()
    probe.runtime.auth = { unauthorizedStatus: anonymous, authenticatedStatus: authenticated }
    const outcome = assess('0.2.0-rc.2', probe)
    assert.equal(outcome.failed, true)
    assert.match(outcome.label, /🔴/)
  }
  const probe = goodProbe()
  probe.compatReport.openCeiling = false
  assert.equal(assess(version, probe).failed, true)
  probe.runtime.ok = false
  assert.match(assess(version, probe).label, /🔴/)
})

test('browser evidence must confirm both reloads, both widths and successful execution', () => {
  for (const change of [{ ok: false }, { widths: [390] }, { statuses: [200, 404, 200, 200, 200] }, { statuses: [200, 404, 404, 200] }]) {
    const p = goodProbe()
    Object.assign(p.runtime.browser, change)
    assert.equal(assess(version, p).failed, true)
  }
  const p = goodProbe()
  const text = formatUpstreamIssueBody({ release, ...p, verdict: assess(version, p) })
  assert.match(text, /200 → 404 → 404 → 200 → 200/)
  delete p.runtime.browser
  assert.equal(assess(version, p).failed, true)
})

test('watch skips the handled alpha without hiding a later stable release or manual checks', () => {
  const alpha = '0.4.1-alpha.1'
  const options = { mode: 'watch', distTags: { latest: '0.4.0', alpha } }
  assert.deepEqual(makePlan(options).map(x => x.version), ['0.4.0'])
  assert.deepEqual(makePlan({ ...options, baseline: '0.4.0-rc.2' }).map(x => x.version), [alpha, '0.4.0'])
  assert.ok(makePlan({ ...options, mode: 'matrix' }).some(x => x.version === alpha))
  assert.deepEqual(makePlan({ mode: 'watch', distTags: { alpha: '0.4.1-alpha.3' } }).map(x => x.version), ['0.4.1-alpha.3'])
  assert.deepEqual(makePlan({ mode: 'watch', distTags: { alpha: baseline } }), [])
  assert.deepEqual(makePlan({ mode: 'matrix', target: baseline }), [{ version: baseline, tags: ['手动'] }])
})

test('daily watch excludes superseded alpha, existing issues and equal baseline', () => {
  assert.deepEqual(makePlan(watch), [{ ...release, publishedAt: null }])
  assert.deepEqual(makePlan({ ...watch, issues: [{ body: issueMarkerFor(version), state: 'closed' }] }), [])
  assert.deepEqual(makePlan({ ...watch, baseline: version }), [])
})

test('weekly matrix includes floor, history, verified version and all channels exactly once', () => {
  const entries = makePlan({ mode: 'matrix', distTags: { ...distTags, latest: baseline, next: baseline } })
  assert.equal(entries.length, new Set(entries.map(x => x.version)).size)
  assert.ok(entries.some(x => x.version === '0.2.0-rc.2' && x.tags.includes('最低支持')))
  assert.ok(entries.some(x => x.version === '0.2.2-rc.5'))
  const old = '0.1.5-rc.2'
  assert.ok(!makePlan({ mode: 'matrix', distTags: { alpha: old } }).some(x => x.version === old))
  assert.equal(makePlan({ mode: 'matrix', target: old })[0].version, old)
  assert.ok(entries.some(x => x.version === distTags.alpha))
  assert.ok(entries.find(x => x.version === baseline).tags.includes('latest'))
  assert.deepEqual(makePlan({ mode: 'matrix', target: version }), [{ version, tags: ['手动'] }])
})

test('manual inputs cannot select a package spec, path or extra output', async () => {
  for (const target of ['latest', '../1.2.3', '1.2.3\nissue=true', '1.2.3;echo', 'file:local']) {
    assert.throws(() => makePlan({ mode: 'matrix', target }))
    assert.throws(() => makePlan({ ...watch, baseline: target }))
  }
  assert.throws(() => makePlan({ ...watch, target: version }))
  await assert.rejects(report({ mode: 'matrix' }, { publish: true }), /禁止写入/)
})

test('untrusted artifacts cannot override target identity or inject issue markup', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-matrix-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const save = value => writeFileSync(join(dir, `probe-${version}.json`), JSON.stringify(value))
  assert.equal(readProbe(version, dir).missing, true)
  save({ version: baseline })
  assert.equal(readProbe(version, dir).missing, true)
  const probe = goodProbe()
  probe.compatReport.dshVersion = version
  save({ version, ...probe })
  assert.equal(assess(version, readProbe(version, dir)).failed, false)
  probe.runtime.auth.unauthorizedStatus = '401'
  save({ version, ...probe })
  assert.equal(assess(version, readProbe(version, dir)).failed, true)
  probe.compatReport.slots.activeMissing = ['conversation.input.model.pane`@user']
  save({ version, ...probe })
  assert.equal(readProbe(version, dir).missing, true)
  save({ version, runtime: { ok: true, detail: '@user\n<bad>' }, diff: 'spoof' })
  const result = readProbe(version, dir)
  assert.doesNotMatch(result.runtime.detail, /[@\n<>]/)
  assert.equal(result.diff, undefined)
  save({ version, installError: 'private logs' })
  assert.doesNotMatch(readProbe(version, dir).installError, /private/)
})

test('report shows failures and comparison without posting for dry runs', async t => {
  const output = []
  const prior = process.env.GITHUB_STEP_SUMMARY
  delete process.env.GITHUB_STEP_SUMMARY
  t.after(() => { if (prior !== undefined) process.env.GITHUB_STEP_SUMMARY = prior })
  t.mock.method(console, 'log', line => output.push(line))
  const plan = { ...watch, entries: [release] }
  const options = { load: () => ({ installError: 'install failed' }), compare: async () => 'source diff' }
  assert.equal(await report(plan, options), false)
  assert.match(output[0], /install failed/)
  assert.match(output[0], /source diff/)
  assert.doesNotMatch(output[0], /检测到上游/)
  assert.equal(await report(plan, { load: () => ({ missing: true }) }), false)
  assert.match(output[1], /无报告/)
  const badBrowser = goodProbe()
  badBrowser.runtime.browser.ok = false
  assert.equal(await report(plan, { ...options, load: () => badBrowser }), false)
  assert.match(output[2], /配置验证失败/)
  assert.match(output[0], /\| 配置与窄屏 \| 结论 \|/)
  assert.doesNotMatch(output.join('\n'), /文件保存|右栏文件保存/)
  const body = formatUpstreamIssueBody({ release, runtime: { ok: true, detail: 'RPC OK' }, diff: 'source diff' })
  assert.ok(body.includes(issueMarkerFor(version)))
  assert.match(body, /RPC OK[\s\S]*source diff/)
})

test('publish rechecks duplicates and opens only a single issue with the failure report', async t => {
  const entries = [release, { version: '9.2.0', tags: ['alpha'] }]
  const sent = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.method === 'POST') {
      sent.push(JSON.parse(options.body))
      return Response.json({ number: 12, html_url: 'https://example.invalid/12' })
    }
    if (url.includes('/labels?')) return Response.json([{ name: 'needs-triage' }])
    return Response.json([{ body: issueMarkerFor(version) }])
  })
  t.mock.method(console, 'log', () => {})
  const prior = process.env.GITHUB_STEP_SUMMARY
  delete process.env.GITHUB_STEP_SUMMARY
  t.after(() => { if (prior !== undefined) process.env.GITHUB_STEP_SUMMARY = prior })
  const ok = await report({ ...watch, entries }, {
    publish: true, compare: async () => 'source diff', load: () => ({ installError: 'install failed' }),
  })
  assert.equal(ok, false)
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].labels, ['needs-triage'])
  assert.ok(sent[0].body.includes(issueMarkerFor('9.2.0')))
  assert.match(sent[0].body, /install failed[\s\S]*source diff/)
})
