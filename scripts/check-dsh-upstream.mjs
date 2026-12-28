/**
 * 上游 DSH 新版本巡检脚本（供 GitHub Actions 定时任务与本地手动排查使用）。
 *
 * 工作流程：
 *   1. 查询 npm registry 上 `@deepseek-ai/dsh` 的 dist-tags（latest / next / alpha）；
 *   2. 按 SemVer 2.0 规则与 `compat-self-check.js` 中的 `VERIFIED_DSH_BASELINE` 比较，
 *      找出所有严格高于基线的新版本（忽略 0.0.0-* 等占位版）；
 *   3. 对每个新版本（在开启 `--create-issues` 时先对仓库现有 Issue 做去重，已存在则跳过）：
 *      - 可选安装到临时目录并运行 `runHostCompatCheck` 做静态兼容预检；
 *      - 输出报告，开启 `--create-issues` 时自动创建中文追踪 Issue。
 *
 * 用法：
 *   node scripts/check-dsh-upstream.mjs [--baseline <ver>] [--create-issues] [--skip-compat] [--json]
 */

import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { VERIFIED_DSH_BASELINE } from '../compat-self-check.js'
import { runHostCompatCheck } from './check-host-compat.mjs'

export const DSH_PACKAGE_NAME = '@deepseek-ai/dsh'
export const DSH_REGISTRY_URL = 'https://registry.npmjs.org/@deepseek-ai%2Fdsh'
export const WATCHED_DIST_TAGS = Object.freeze(['latest', 'next', 'alpha'])
export const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

const DEFAULT_TIMEOUT_MS = 20_000
const INSTALL_TIMEOUT_MS = 180_000
const MAX_ERROR_SNIPPET = 1200

export function parseSemver(version) {
  const match = SEMVER_RE.exec(String(version ?? '').trim())
  if (match === null) return null
  return {
    raw: match[0],
    release: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  }
}

function comparePrerelease(left, right) {
  if (left.length === 0 && right.length === 0) return 0
  if (left.length === 0) return 1
  if (right.length === 0) return -1
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const a = left[i]
    const b = right[i]
    if (a === undefined) return -1
    if (b === undefined) return 1
    const numericA = /^\d+$/.test(a)
    const numericB = /^\d+$/.test(b)
    if (numericA && numericB) {
      const diff = Number(a) - Number(b)
      if (diff !== 0) return diff < 0 ? -1 : 1
      continue
    }
    if (numericA !== numericB) return numericA ? -1 : 1
    if (a !== b) return a < b ? -1 : 1
  }
  return 0
}

export function compareSemver(left, right) {
  const a = parseSemver(left)
  const b = parseSemver(right)
  if (!a || !b) {
    throw new Error(`Invalid semver comparison: "${left}" vs "${right}"`)
  }
  for (let i = 0; i < 3; i += 1) {
    if (a.release[i] !== b.release[i]) return a.release[i] < b.release[i] ? -1 : 1
  }
  return comparePrerelease(a.prerelease, b.prerelease)
}

function isPlaceholderVersion(parsed) {
  return parsed.release[0] === 0 && parsed.release[1] === 0 && parsed.release[2] === 0
}

/**
 * 从 npm registry 的 `dist-tags` 与 `time` 中筛选出严格高于当前已验证基线的新版本。
 * 同一版本若同时位于多个 dist-tag 下，合并为一条并保留全部来源通道。
 */
export function findNewerDshReleases({
  distTags,
  time = {},
  baseline = VERIFIED_DSH_BASELINE,
  watchedTags = WATCHED_DIST_TAGS,
}) {
  if (!distTags || typeof distTags !== 'object') return []
  const parsedBaseline = parseSemver(baseline)
  if (!parsedBaseline) {
    throw new Error(`Invalid baseline version: "${baseline}"`)
  }

  const stableOrNextMax = ['latest', 'next']
    .map((tag) => parseSemver(distTags[tag]))
    .filter((parsed) => parsed && !isPlaceholderVersion(parsed))
    .sort((a, b) => compareSemver(b.raw, a.raw))[0] ?? null

  const byVersion = new Map()
  for (const tag of watchedTags) {
    const raw = distTags[tag]
    const parsed = parseSemver(raw)
    if (!parsed || isPlaceholderVersion(parsed)) continue
    if (compareSemver(parsed.raw, parsedBaseline.raw) <= 0) continue
    // alpha 通道若已被更新的 latest/next 超越，则视为历史旧预发布，不重复开单。
    if (tag === 'alpha' && stableOrNextMax && compareSemver(parsed.raw, stableOrNextMax.raw) <= 0) {
      continue
    }

    const existing = byVersion.get(parsed.raw)
    if (existing) {
      if (!existing.tags.includes(tag)) existing.tags.push(tag)
    } else {
      byVersion.set(parsed.raw, {
        version: parsed.raw,
        tags: [tag],
        publishedAt: typeof time?.[parsed.raw] === 'string' ? time[parsed.raw] : null,
      })
    }
  }

  return [...byVersion.values()].sort((a, b) => compareSemver(b.version, a.version))
}

export function issueMarkerFor(version) {
  return `<!-- dsh-upstream-watch:${version} -->`
}

export function issueTitleFor(version) {
  return `[DSH 上游] 发现新版本 ${version}`
}

/**
 * 判断仓库已有 Issue（含已关闭，排除 PR）中是否已经追踪过该版本。
 */
export function hasExistingIssueForVersion(issues, version) {
  if (!Array.isArray(issues)) return false
  const marker = issueMarkerFor(version)
  const expectedTitle = issueTitleFor(version)
  return issues.some((item) => {
    if (!item || typeof item !== 'object' || item.pull_request) return false
    if (item.title === expectedTitle) return true
    return typeof item.body === 'string' && item.body.includes(marker)
  })
}

function truncateText(text, maxLength = MAX_ERROR_SNIPPET) {
  const clean = String(text ?? '').trim()
  if (clean.length <= maxLength) return clean
  return `${clean.slice(0, maxLength)}\n...(truncated)`
}

export function formatUpstreamIssueBody({
  release,
  baseline = VERIFIED_DSH_BASELINE,
  compatReport = null,
  installError = null,
}) {
  const tagsLabel = release.tags.map((tag) => `\`${tag}\``).join('、')
  const npmUrl = `https://www.npmjs.com/package/@deepseek-ai/dsh/v/${encodeURIComponent(release.version)}`
  const githubReleaseUrl = `https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v${encodeURIComponent(release.version)}`

  const lines = [
    issueMarkerFor(release.version),
    `检测到上游 \`${DSH_PACKAGE_NAME}\` 发布了高于当前已验证基线（\`${baseline}\`）的新版本：**\`${release.version}\`**。`,
    '',
    '### 版本信息',
    `- **新版本**：\`${release.version}\``,
    `- **npm 通道（dist-tags）**：${tagsLabel}`,
    `- **发布时间**：${release.publishedAt ?? '未知'}`,
    `- **当前插件已验证基线**：\`${baseline}\``,
    `- **参考链接**：[npm 页面](${npmUrl}) · [GitHub Release（若已公开）](${githubReleaseUrl})`,
    '',
    '### 静态兼容预检（`check:compat`）',
  ]

  if (installError) {
    lines.push(
      '⚠️ **临时安装上游包失败**（上游发布件可能存在依赖断链、Node 版本要求变更或网络波动）：',
      '',
      '```text',
      truncateText(installError),
      '```',
    )
  } else if (compatReport && !compatReport.skipped) {
    lines.push(
      compatReport.ok
        ? '✅ **静态契约全部命中**（现行 CSS 词干、客户端槽位与宿主核心服务/事件未见漂移；仍需结合源码变更与隔离真机确认运行时行为）。'
        : '⚠️ **发现潜在破坏面或契约漂移**，请优先核查下方缺失项：',
      '',
      `- **CSS 词干**：命中 ${compatReport.stems.activeHit.length}，缺失 ${compatReport.stems.activeMissing.length}（另含 ${compatReport.stems.legacyOnlyCount} 条老宿主回退）`,
      `- **客户端槽位**：命中 ${compatReport.slots.activeHit.length}，缺失 ${compatReport.slots.activeMissing.length}（另含 ${compatReport.slots.legacyOnly.length} 条老宿主保留槽位）`,
      `- **宿主核心契约**：缺失服务 ${compatReport.hostContracts.missingServices.length}，缺失事件 ${compatReport.hostContracts.missingEvents.length}`,
      `- **兼容声明**：\`engines.dsh\` = \`${compatReport.enginesDsh}\`（openCeiling=${compatReport.openCeiling}）`,
    )
    if (compatReport.stems.activeMissing.length > 0) {
      lines.push(`- ❌ 缺失 CSS 词干：${compatReport.stems.activeMissing.map((s) => `\`${s}\``).join('、')}`)
    }
    if (compatReport.slots.activeMissing.length > 0) {
      lines.push(`- ❌ 缺失客户端槽位：${compatReport.slots.activeMissing.map((s) => `\`${s}\``).join('、')}`)
    }
    if (compatReport.hostContracts.missingServices.length > 0) {
      lines.push(`- ❌ 缺失宿主服务：${compatReport.hostContracts.missingServices.map((s) => `\`${s}\``).join('、')}`)
    }
    if (compatReport.hostContracts.missingEvents.length > 0) {
      lines.push(`- ❌ 缺失宿主事件：${compatReport.hostContracts.missingEvents.map((s) => `\`${s}\``).join('、')}`)
    }
  } else {
    lines.push('- 本次未执行静态兼容预检（`--skip-compat` 或宿主目录不可用）。')
  }

  lines.push(
    '',
    '### 建议跟进清单',
    `- [ ] 核对 \`${baseline}\` → \`${release.version}\` 的上游变更说明与核心包差异`,
    `- [ ] 在隔离实例上验证插件加载、只读 RPC、核心面板与窄屏/桌面端布局`,
    `- [ ] 如有破坏面，完成适配并补齐回归测试`,
    `- [ ] 验证通过后，同步更新 \`compat-self-check.js\`、\`test/compat-declaration.test.js\` 与中英 README 的已验证基线`,
    '',
    '---',
    '_由 GitHub Actions 上游版本巡检工作流自动创建，同一版本不会重复开单。_',
  )

  return lines.join('\n')
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`HTTP ${res.status} from ${url}: ${truncateText(body, 300)}`)
    }
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchDshRegistryMetadata() {
  const url = `${DSH_REGISTRY_URL}?cb=${Date.now()}`
  const data = await fetchJson(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'dsh-service-upstream-watch' },
  })
  return {
    distTags: data?.['dist-tags'] ?? {},
    time: data?.time ?? {},
  }
}

async function listAllRepoIssues({ repo, token }) {
  const issues = []
  for (let page = 1; page <= 10; page += 1) {
    const url = `https://api.github.com/repos/${repo}/issues?state=all&per_page=100&page=${page}`
    const batch = await fetchJson(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'dsh-service-upstream-watch',
      },
    })
    if (!Array.isArray(batch) || batch.length === 0) break
    issues.push(...batch)
    if (batch.length < 100) break
  }
  return issues
}

async function resolveOptionalTriageLabels({ repo, token }) {
  try {
    const labels = await fetchJson(`https://api.github.com/repos/${repo}/labels?per_page=100`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'dsh-service-upstream-watch',
      },
    })
    if (Array.isArray(labels) && labels.some((label) => label?.name === 'needs-triage')) {
      return ['needs-triage']
    }
  } catch (_) {}
  return []
}

async function createRepoIssue({ repo, token, title, body, labels }) {
  const payload = { title, body }
  if (Array.isArray(labels) && labels.length > 0) payload.labels = labels
  return fetchJson(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'dsh-service-upstream-watch',
    },
    body: JSON.stringify(payload),
  })
}

async function runCompatPrecheckForVersion(version) {
  if (!parseSemver(version)) {
    return { compatReport: null, installError: `Refused to install invalid version string: ${version}` }
  }
  const prefix = mkdtempSync(join(tmpdir(), 'dsh-upstream-watch-'))
  try {
    execFileSync(
      'npm',
      [
        'install',
        '-g',
        '--prefix',
        prefix,
        '--no-audit',
        '--no-fund',
        '--ignore-scripts',
        `${DSH_PACKAGE_NAME}@${version}`,
      ],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: INSTALL_TIMEOUT_MS,
        encoding: 'utf8',
      },
    )
    const dshDir = join(prefix, 'lib', 'node_modules', '@deepseek-ai', 'dsh')
    const compatReport = await runHostCompatCheck({ dshDir })
    return { compatReport, installError: null }
  } catch (err) {
    const detail = [err?.message, err?.stderr, err?.stdout].filter(Boolean).join('\n')
    return { compatReport: null, installError: detail || String(err) }
  } finally {
    rmSync(prefix, { recursive: true, force: true })
  }
}

function appendStepSummary(lines) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) return
  try {
    appendFileSync(summaryPath, `${lines.join('\n')}\n`, 'utf8')
  } catch (_) {}
}

function parseCliArgs(argv) {
  const args = {
    baseline: VERIFIED_DSH_BASELINE,
    createIssues: false,
    skipCompat: false,
    json: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--create-issues') args.createIssues = true
    else if (token === '--skip-compat') args.skipCompat = true
    else if (token === '--json') args.json = true
    else if (token === '--baseline' && argv[i + 1]) {
      args.baseline = argv[i + 1].trim()
      i += 1
    }
  }
  return args
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2))
  const { distTags, time } = await fetchDshRegistryMetadata()
  const newer = findNewerDshReleases({ distTags, time, baseline: args.baseline })

  const repo = process.env.GITHUB_REPOSITORY ?? ''
  const token = process.env.GITHUB_TOKEN ?? ''
  if (args.createIssues && (!repo || !token)) {
    throw new Error('--create-issues requires GITHUB_REPOSITORY and GITHUB_TOKEN')
  }

  const existingIssues = args.createIssues && newer.length > 0
    ? await listAllRepoIssues({ repo, token })
    : []
  const labels = args.createIssues && newer.length > 0
    ? await resolveOptionalTriageLabels({ repo, token })
    : []

  const results = []
  for (const release of newer) {
    if (args.createIssues && hasExistingIssueForVersion(existingIssues, release.version)) {
      results.push({ ...release, action: 'skipped-existing' })
      continue
    }

    const { compatReport, installError } = args.skipCompat
      ? { compatReport: null, installError: null }
      : await runCompatPrecheckForVersion(release.version)

    const title = issueTitleFor(release.version)
    const body = formatUpstreamIssueBody({
      release,
      baseline: args.baseline,
      compatReport,
      installError,
    })

    if (args.createIssues) {
      const created = await createRepoIssue({ repo, token, title, body, labels })
      results.push({
        ...release,
        action: 'created-issue',
        issueNumber: created.number,
        issueUrl: created.html_url,
        compatOk: compatReport?.ok ?? null,
        installError: installError ? truncateText(installError, 240) : null,
      })
    } else {
      results.push({
        ...release,
        action: 'dry-run',
        title,
        compatOk: compatReport?.ok ?? null,
        installError: installError ? truncateText(installError, 240) : null,
        body,
      })
    }
  }

  const summary = {
    baseline: args.baseline,
    distTags,
    newerCount: newer.length,
    results: results.map(({ body: _ignored, ...rest }) => rest),
  }

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    console.log(`Baseline: ${args.baseline}`)
    console.log(`Upstream dist-tags: ${JSON.stringify(distTags)}`)
    if (results.length === 0) {
      console.log('No newer upstream DSH release found above verified baseline.')
    } else {
      for (const item of results) {
        console.log(`- ${item.version} [${item.tags.join(', ')}]: ${item.action}${item.issueUrl ? ` -> ${item.issueUrl}` : ''}`)
        if (item.action === 'dry-run' && item.body) {
          console.log('\n--- Preview Issue Body ---\n' + item.body + '\n--------------------------\n')
        }
      }
    }
  }

  const mdSummary = [
    '## DSH 上游版本巡检结果',
    `- 已验证基线：\`${args.baseline}\``,
    `- 上游通道：${WATCHED_DIST_TAGS.map((t) => `\`${t}=${distTags[t] ?? '-'}\``).join(' · ')}`,
    `- 发现高于基线的新版本数：**${newer.length}**`,
    ...results.map((item) => {
      const compatText = item.installError
        ? '安装失败'
        : item.compatOk === true
          ? '静态兼容预检通过'
          : item.compatOk === false
            ? '静态兼容预检发现漂移'
            : '未执行预检'
      const link = item.issueUrl ? ` · [Issue #${item.issueNumber}](${item.issueUrl})` : ''
      return `- \`${item.version}\` (${item.tags.join(', ')}) — ${item.action}（${compatText}）${link}`
    }),
  ]
  appendStepSummary(mdSummary)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main()
}
