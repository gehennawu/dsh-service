import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  compareSemver,
  findNewerDshReleases,
  formatUpstreamIssueBody,
  hasExistingIssueForVersion,
  issueMarkerFor,
  issueTitleFor,
  parseSemver,
} from '../scripts/check-dsh-upstream.mjs'

test('old preview CLI refuses to publish without matrix checks', () => {
  const cli = fileURLToPath(new URL('../scripts/check-dsh-upstream.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [cli, '--skip-compat', '--create-issues'], { encoding: 'utf8', env: {} })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /--create-issues 已停用/)
})

test('compareSemver orders stable and prerelease versions accurately', () => {
  assert.equal(compareSemver('0.4.0-rc.1', '0.4.0-rc.1'), 0)
  assert.equal(compareSemver('0.4.0-rc.2', '0.4.0-rc.1'), 1)
  assert.equal(compareSemver('0.4.0', '0.4.0-rc.1'), 1)
  assert.equal(compareSemver('0.4.0-alpha.3', '0.4.0-rc.1'), -1)
  assert.equal(compareSemver('0.4.0-rc.10', '0.4.0-rc.2'), 1)
  assert.equal(compareSemver('0.4.1-alpha.1', '0.4.0'), 1)
  assert.equal(parseSemver('not-a-version'), null)
})

test('findNewerDshReleases merges duplicate channels, ignores older/placeholder versions, and sorts descending', () => {
  const distTags = {
    latest: '0.4.0-rc.2',
    next: '0.4.0-rc.2',
    alpha: '0.4.1-alpha.1',
    stage: '0.0.0-stage.9',
    beta: '9.9.9',
  }
  const time = {
    '0.4.0-rc.2': '2026-12-29T01:00:00.000Z',
    '0.4.1-alpha.1': '2026-12-30T02:00:00.000Z',
  }

  const found = findNewerDshReleases({ distTags, time, baseline: '0.4.0-rc.1' })
  assert.deepEqual(found, [
    { version: '0.4.1-alpha.1', tags: ['alpha'], publishedAt: '2026-12-30T02:00:00.000Z' },
    { version: '0.4.0-rc.2', tags: ['latest', 'next'], publishedAt: '2026-12-29T01:00:00.000Z' },
  ])

  // Alpha behind a newer latest/next should be suppressed even when above baseline.
  const supersededAlpha = findNewerDshReleases({
    distTags: { latest: '0.4.0-rc.1', next: '0.4.0-rc.1', alpha: '0.4.0-alpha.3', stage: '0.0.0-stage.1' },
    baseline: '0.3.0-rc.5',
  })
  assert.deepEqual(supersededAlpha, [
    { version: '0.4.0-rc.1', tags: ['latest', 'next'], publishedAt: null },
  ])

  // Alpha behind baseline rc should not trigger an alert.
  const none = findNewerDshReleases({
    distTags: { latest: '0.4.0-rc.1', next: '0.4.0-rc.1', alpha: '0.4.0-alpha.3', stage: '0.0.0-stage.1' },
    baseline: '0.4.0-rc.1',
  })
  assert.deepEqual(none, [])
})

test('hasExistingIssueForVersion deduplicates open/closed issues by marker or title and ignores PRs', () => {
  const issues = [
    { number: 1, title: 'Unrelated', body: 'hello' },
    { number: 2, title: issueTitleFor('0.4.0-rc.2'), body: '', pull_request: { url: 'https://example.invalid' } },
    { number: 3, title: 'Custom title', body: `${issueMarkerFor('0.4.0-rc.3')}\ndetails` },
    { number: 4, title: issueTitleFor('0.4.0'), body: 'closed earlier' },
  ]
  assert.equal(hasExistingIssueForVersion(issues, '0.4.0-rc.2'), false)
  assert.equal(hasExistingIssueForVersion(issues, '0.4.0-rc.3'), true)
  assert.equal(hasExistingIssueForVersion(issues, '0.4.0'), true)
  assert.equal(hasExistingIssueForVersion(issues, '0.4.1'), false)
})

test('formatUpstreamIssueBody renders compat precheck results and install errors clearly', () => {
  const release = { version: '0.4.0-rc.2', tags: ['latest', 'next'], publishedAt: '2026-12-29T01:00:00.000Z' }

  const driftBody = formatUpstreamIssueBody({
    release,
    baseline: '0.4.0-rc.1',
    runtime: { ok: true, detail: 'RPC OK', fileWrite: { ok: false, detail: 'legacy editor failed', steps: ['saved'] } },
    compatReport: {
      ok: false,
      dshVersion: '0.4.0-rc.2',
      verifiedBaseline: '0.4.0-rc.1',
      enginesDsh: '>=0.1.1-rc.2',
      openCeiling: true,
      stems: { total: 67, activeHit: Array(44).fill('x'), activeMissing: ['ABC123_missing'], legacyOnlyCount: 22 },
      slots: { total: 15, activeHit: Array(13).fill('s'), activeMissing: ['shell.missing'], legacyOnly: ['settings.plugin.item'] },
      hostContracts: { missingServices: ['subagents'], missingEvents: [] },
    },
  })
  assert.ok(driftBody.includes(issueMarkerFor('0.4.0-rc.2')))
  assert.ok(driftBody.includes('`latest`、`next`'))
  assert.ok(driftBody.includes('`ABC123_missing`'))
  assert.ok(driftBody.includes('`shell.missing`'))
  assert.ok(driftBody.includes('`subagents`'))
  assert.doesNotMatch(driftBody, /右栏文件保存|legacy editor failed/)

  const errBody = formatUpstreamIssueBody({
    release,
    baseline: '0.4.0-rc.1',
    installError: 'ERESOLVE could not resolve dependency',
  })
  assert.ok(errBody.includes('临时安装上游包失败'))
  assert.ok(errBody.includes('ERESOLVE could not resolve dependency'))
})
