import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VERIFIED_DSH_BASELINE as baseline } from '../compat-self-check.js'
import { issueMarkerFor, formatUpstreamIssueBody } from '../scripts/check-dsh-upstream.mjs'
import { assess, FILE_WRITE_STEPS, makePlan, readProbe, report } from '../scripts/dsh-matrix.mjs'
import { fileWriteCheck } from '../scripts/dsh-file-write-check.mjs'

const version = '9.1.0-rc.1'
const distTags = { latest: version, next: version, alpha: '9.1.0-alpha.3' }
const watch = { mode: 'watch', baseline, distTags }
const release = { version, tags: ['latest', 'next'] }

function goodProbe() {
  return {
    runtime: { ok: true, detail: 'RPC OK', auth: { unauthorizedStatus: 401, authenticatedStatus: 200 },
      browser: { ok: true, detail: '配置通过', statuses: [200, 404, 404, 200, 200], widths: [390, 360] },
      // The real editor save round trip is mandatory evidence on every non-legacy release.
      fileWrite: { ok: true, detail: '写盘通过', steps: [...FILE_WRITE_STEPS] } },
    compatReport: {
      ok: true, openCeiling: true, enginesDsh: '>=0.2.0-rc.2',
      stems: { activeHit: ['stem'], activeMissing: [], legacyOnlyCount: 0 },
      slots: { activeHit: ['slot'], activeMissing: [], legacyOnly: [] },
      hostContracts: { missingServices: [], missingEvents: [] },
    },
  }
}

test('a release without a completed file-save round trip fails even when every static probe is green', () => {
  // This is the exact shape of the 0.4.1-alpha.1 miss: stems, slots, services, auth and
  // browser config all passed while every save from the editor failed.
  const probe = goodProbe()
  delete probe.runtime.fileWrite
  const missing = assess(version, probe)
  assert.equal(missing.label, '🔴 文件保存失败')
  assert.equal(missing.failed, true)
  assert.equal(missing.browserOk, true, 'browser evidence stays green so the verdict isolates the save path')

  const partial = goodProbe()
  partial.runtime.fileWrite.steps = ['preview-open', 'saved', 'external-change-reflected', 'back-to-preview']
  assert.equal(assess(version, partial).label, '🔴 文件保存失败')
  assert.deepEqual(FILE_WRITE_STEPS.slice(4), [
    'stale-rejected', 'forced-overwrite',
    'draft-preserved', 'conflict-shown', 'conflict-overwrite', 'undo-retained', 'undo-restored',
  ])

  const failed = goodProbe()
  failed.runtime.fileWrite = { ok: false, detail: '文件写盘回归失败：保存。', steps: ['preview-open'] }
  const verdict = assess(version, failed)
  assert.equal(verdict.label, '🔴 文件保存失败')
  assert.equal(verdict.fileWriteOk, false)
})

test('editor draft, conflict and undo evidence is mandatory and ordered', () => {
  for (const missing of ['draft-preserved', 'conflict-shown', 'conflict-overwrite', 'undo-retained', 'undo-restored']) {
    const probe = goodProbe()
    probe.runtime.fileWrite.steps = FILE_WRITE_STEPS.filter((step) => step !== missing)
    const verdict = assess(version, probe)
    assert.equal(verdict.label, '🔴 文件保存失败', missing)
    assert.equal(verdict.failed, true, missing)
  }
  const swapped = goodProbe()
  swapped.runtime.fileWrite.steps = [...FILE_WRITE_STEPS]
  const [first, second] = [swapped.runtime.fileWrite.steps.length - 2, swapped.runtime.fileWrite.steps.length - 1]
  ;[swapped.runtime.fileWrite.steps[first], swapped.runtime.fileWrite.steps[second]] = [swapped.runtime.fileWrite.steps[second], swapped.runtime.fileWrite.steps[first]]
  assert.equal(assess(version, swapped).failed, true)
})

test('the file probe never overwrites or cleans up an existing file', async t => {
  const workspaceDir = mkdtempSync(join(tmpdir(), 'dsh-probe-collision-'))
  t.after(() => rmSync(workspaceDir, { recursive: true, force: true }))
  const file = join(workspaceDir, 'dsh-service-watch-probe.md')
  writeFileSync(file, 'keep')
  const result = await fileWriteCheck({ origin: 'http://127.0.0.1:1234', cookie: 'dsh-auth-test=example', workspaceDir },
    { loadPlaywright: async () => { throw new Error('browser unavailable') } })
  assert.equal(result.ok, false)
  assert.equal(readFileSync(file, 'utf8'), 'keep')
})

test('legacy hosts without a web editor are exempt from the file-save requirement', () => {
  const probe = goodProbe()
  delete probe.runtime.fileWrite
  // 0.1.x releases report `unsupported` before the save check; the exemption must hold
  // for a legacy release that nonetheless reached a complete runtime result.
  const verdict = assess('0.1.5-rc.2', probe)
  assert.equal(verdict.fileWriteOk, true)
  assert.notEqual(verdict.label, '🔴 文件保存失败')
})

test('file-save evidence is read back with markup stripped and only fixed step names kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-matrix-fw-'))
  try {
    writeFileSync(join(dir, `probe-${version}.json`), JSON.stringify({
      version,
      runtime: { ok: true, fileWrite: { ok: true, detail: 'ok <script>alert(1)</script>\u0000|inject', steps: [...FILE_WRITE_STEPS, 'not a step!', '/etc/passwd'] } },
      compatReport: null,
    }))
    const fw = readProbe(version, dir).runtime.fileWrite
    assert.equal(fw.ok, true)
    assert.deepEqual(fw.steps, [], 'an invalid step list must not be repaired into a passing report')
    assert.doesNotMatch(fw.detail, /[<>\\\u0000]|alert\(1\)/)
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
  assert.deepEqual(makePlan({ mode: 'watch', distTags: { alpha: '0.4.1-alpha.2' } }).map(x => x.version), ['0.4.1-alpha.2'])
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
  const badSave = goodProbe()
  badSave.runtime.fileWrite.steps.pop()
  assert.equal(await report(plan, { ...options, load: () => badSave }), false)
  assert.match(output[2], /文件保存失败[\s\S]*右栏文件保存[\s\S]*stale-rejected/)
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
