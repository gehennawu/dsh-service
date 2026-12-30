// GitHub Actions: plan (只读) → probe (隔离 runner) → report (仅正式巡检可写 Issue)。
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { VERIFIED_DSH_BASELINE } from '../compat-self-check.js'
import { sourceDiff } from './dsh-source-diff.mjs'
import { browserCheck, HEALTH_SEQUENCE, NARROW_WIDTHS } from './dsh-browser-check.mjs'
import { fileWriteCheck, FILE_WRITE_STEPS } from './dsh-file-write-check.mjs'
import { legacyProfile, runtimeSmoke } from './dsh-runtime-smoke.mjs'
import {
  HANDLED_DSH_RELEASES, WATCHED_DIST_TAGS, compareSemver, createRepoIssue, fetchDshRegistryMetadata,
  findNewerDshReleases, formatUpstreamIssueBody, hasExistingIssueForVersion, issueTitleFor,
  listAllRepoIssues, resolveOptionalTriageLabels, runCompatPrecheckForVersion,
} from './check-dsh-upstream.mjs'

// The right-sidebar editor probe must complete exactly these steps, in order, on disk.
export { FILE_WRITE_STEPS }
const floor = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).engines.dsh.slice(2)
const env = process.env
const github = { repo: env.GITHUB_REPOSITORY, token: env.GITHUB_TOKEN }
const summary = text => {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text + '\n')
  else console.log(text)
}

function exact(value) {
  if (typeof value !== 'string' || value.length > 80 || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.test(value)) {
    throw new Error('需要精确 DSH 版本，例如 0.4.0-rc.1')
  }
  return value
}

export function makePlan({ mode, baseline, target, distTags, time = {}, issues = [] }) {
  exact(baseline ?? VERIFIED_DSH_BASELINE)
  if (mode === 'watch') {
    if (target) throw new Error('指定目标版本请使用 matrix 模式')
    return findNewerDshReleases({ baseline, distTags, time })
      .filter(item => !hasExistingIssueForVersion(issues, item.version))
      .map(({ version, tags, publishedAt }) => ({ version: exact(version), tags, publishedAt }))
  }
  if (mode !== 'matrix') throw new Error('未知预检模式')
  const versions = new Map()
  function add(version, label) {
    exact(version)
    if (!versions.has(version)) versions.set(version, { version, tags: [] })
    versions.get(version).tags.push(label)
  }
  if (target) add(target, '手动')
  else {
    add(floor, '最低支持')
    add('0.2.2-rc.5', '历史')
    add('0.2.3-alpha.3', '历史')
    add('0.3.0-rc.5', '历史')
    add(VERIFIED_DSH_BASELINE, '已验证')
    for (const tag of WATCHED_DIST_TAGS) {
      if (distTags[tag] && compareSemver(distTags[tag], floor) >= 0) add(distTags[tag], tag)
    }
  }
  return [...versions.values()]
}

async function plan() {
  const mode = env.MODE
  const override = env.BASELINE?.trim() || undefined
  const baseline = override ?? VERIFIED_DSH_BASELINE
  const target = env.TARGET?.trim()
  const metadata = target ? {} : await fetchDshRegistryMetadata()
  if (!target && !metadata.distTags.latest) throw new Error('npm 未返回 latest，无法判断是否有新版本')
  const publish = mode === 'watch' && env.PUBLISH === 'true'
  const options = { mode, baseline: override, target, ...metadata }
  let entries = makePlan(options)
  const found = entries.length
  if (publish && found) entries = makePlan({ ...options, issues: await listAllRepoIssues(github) })
  const data = { baseline, mode, entries }
  const outputs = { plan: JSON.stringify(data), versions: JSON.stringify(entries.map(e => e.version)), publish }
  for (const [key, value] of Object.entries(outputs)) appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`)
  summary(`## DSH ${mode === 'watch' ? '上游巡检' : '兼容矩阵'} · ${publish ? '自动开单' : '只读'}\n\n比较基线：\`${baseline}\` · 已追踪跳过 ${found - entries.length} · 待测 ${entries.length}\n\n` +
    (mode === 'watch' && !override && HANDLED_DSH_RELEASES.length ? `已适配（未推进验证基线）：${HANDLED_DSH_RELEASES.join(', ')}\n\n` : '') +
    (metadata.distTags ? WATCHED_DIST_TAGS.map(k => `\`${k}=${metadata.distTags[k] ?? '-'}\``).join(' · ') : `指定版本：${target}`))
}

// 不把 runner 的 npm 错误、进程日志、工作路径或凭据原文传入 Issue。
export async function probe(version) {
  exact(version)
  const { compatReport, runtime, installError } = await runCompatPrecheckForVersion(version,
    options => runtimeSmoke({ ...options, checkBrowser: browserCheck, checkFileWrite: fileWriteCheck }))
  const result = { version, compatReport, runtime, installError: installError ? 'npm 安装失败，请检查发布件依赖、Node 版本及网络。' : null }
  writeFileSync(`probe-${version}.json`, JSON.stringify(result, null, 2))
  return result
}

// 探测任务运行上游代码；有写权限的任务只接收受限字段，不执行下载的内容。
export function readProbe(version, dir = 'reports') {
  try {
    const data = JSON.parse(readFileSync(resolve(dir, `probe-${exact(version)}.json`), 'utf8'))
    if (data.version !== version) throw new Error()
    if (data.installError) return { installError: 'npm 安装未成功，未执行静态及运行检查。' }
    const c = data.compatReport
    const names = a => {
      if (!Array.isArray(a) || a.length > 500 || a.some(s => typeof s !== 'string' || !/^[a-zA-Z0-9_.:/-]{1,150}$/.test(s))) throw new Error('invalid probe')
      return a
    }
    const status = n => Number.isInteger(n) && n >= 100 && n <= 599 ? n : null
    const browser = data.runtime?.browser
    const fileWrite = data.runtime?.fileWrite
    const runtime = {
      browser: browser && {
        ok: browser.ok === true,
        detail: String(browser.detail || '').replace(/[^\p{L}\p{N} .:，。、；（）/-]/gu, '').slice(0, 150),
        statuses: Array.isArray(browser.statuses) && browser.statuses.length <= HEALTH_SEQUENCE.length ? browser.statuses.map(status) : [],
        widths: Array.isArray(browser.widths) && browser.widths.length <= NARROW_WIDTHS.length ? browser.widths.filter(Number.isInteger) : [],
      },
      fileWrite: fileWrite && {
        ok: fileWrite.ok === true,
        detail: String(fileWrite.detail || '').replace(/[^\p{L}\p{N} .:，。、；（）/-]/gu, '').slice(0, 150),
        // Only the fixed step vocabulary survives; never paths, cookies or page text.
        steps: Array.isArray(fileWrite.steps) && fileWrite.steps.length <= FILE_WRITE_STEPS.length && fileWrite.steps.every(step => FILE_WRITE_STEPS.includes(step))
          ? fileWrite.steps
          : [],
      },
      ok: data.runtime?.ok === true,
      auth: {
        unauthorizedStatus: status(data.runtime?.auth?.unauthorizedStatus),
        authenticatedStatus: status(data.runtime?.auth?.authenticatedStatus),
      },
      unsupported: legacyProfile(version) && data.runtime?.unsupported === true,
      detail: String(data.runtime?.detail || '运行验证无结果').replace(/[^\p{L}\p{N} .:，。、；（）/-]/gu, '').slice(0, 250),
    }
    if (!c || c.skipped || c.dshVersion !== version || c.enginesDsh !== `>=${floor}`) return { runtime, compatReport: null }
    const compatReport = {
      ok: c.ok === true, enginesDsh: `>=${floor}`, openCeiling: c.openCeiling === true,
      stems: { activeHit: names(c.stems.activeHit), activeMissing: names(c.stems.activeMissing), legacyOnlyCount: Number(c.stems.legacyOnlyCount) },
      slots: { activeHit: names(c.slots.activeHit), activeMissing: names(c.slots.activeMissing), legacyOnly: names(c.slots.legacyOnly) },
      hostContracts: { missingServices: names(c.hostContracts.missingServices), missingEvents: names(c.hostContracts.missingEvents) },
    }
    return { runtime, compatReport }
  } catch {
    return { missing: true }
  }
}

// 六版隔离实测（2026-12-29）。仅登记精确版本的静态未命中，不推断整个版本系列或服务不可用。
const catalog = ['服务:std:timer', '事件:agent/request-finish']
const early = [...catalog, '服务:sessionPersistence', '服务:workspaceRegistry', '服务:subagents', '槽位:conversation.input.model.pane']
const knownByVersion = new Map([
  ['0.2.0-rc.2', [...early, 'CSS:wSkVaW_viewTabs', '槽位:conversation.input.model.options', '槽位:settings.section.icon']],
  ['0.2.2-rc.5', early],
  ['0.2.3-alpha.3', catalog],
  ['0.3.0-rc.5', catalog],
])

export function assess(version, { compatReport: c, runtime, installError, missing }) {
  const expected = knownByVersion.get(version) ?? []
  const gaps = !c ? [] : [
    ...c.stems.activeMissing.map(s => `CSS:${s}`), ...c.slots.activeMissing.map(s => `槽位:${s}`),
    ...c.hostContracts.missingServices.map(s => `服务:${s}`), ...c.hostContracts.missingEvents.map(s => `事件:${s}`),
  ]
  const known = gaps.filter(s => expected.includes(s))
  const unexpected = gaps.filter(s => !expected.includes(s))
  const auth = runtime?.auth
  const authOk = auth?.unauthorizedStatus === 401 && auth?.authenticatedStatus === 200
  const ui = runtime?.browser
  const matches = (values, expected) => Array.isArray(values) && values.length === expected.length && expected.every((v, i) => v === values[i])
  const browserOk = ui?.ok === true && matches(ui.statuses, HEALTH_SEQUENCE) && matches(ui.widths, NARROW_WIDTHS)
  const fw = runtime?.fileWrite
  // Legacy 0.1.x hosts cannot be driven to the editor over the Web at all; every other
  // version must complete the real save round trip.
  const fileWriteRequired = !legacyProfile(version)
  const fileWriteOk = !fileWriteRequired || (fw?.ok === true && matches(fw.steps, FILE_WRITE_STEPS))
  const verdict = (label, failed, reason) => ({ label, failed, reason, known, unexpected, authOk, browserOk, fileWriteOk })
  if (missing) return verdict('🟠 需要复核', true, '报告缺失或格式不正确')
  if (installError) return verdict('🔴 安装失败', true, '未完成安装，不能判定插件是否兼容')
  if (runtime?.unsupported) return verdict('🟠 需要复核', true, '旧版 Web 未验证')
  if (!authOk && (runtime?.ok || auth?.unauthorizedStatus != null || auth?.authenticatedStatus != null)) {
    return verdict('🔴 鉴权未通过', true, '必须同时取得匿名 401 和认证 200')
  }
  if (!runtime?.ok) return verdict('🔴 运行失败', true, runtime?.detail || '运行结果缺失')
  if (!browserOk) return verdict('🔴 配置验证失败', true, ui?.ok === false ? ui.detail : '缺少完整的开关状态与窄屏验证记录')
  if (!fileWriteOk) return verdict('🔴 文件保存失败', true, fw?.ok === false ? fw.detail : '缺少完整的右栏编辑器写盘记录')
  if (!c || !c.openCeiling || c.ok !== (gaps.length === 0)) return verdict('🟠 需要复核', true, '静态报告缺失、声明异常或结果不一致')
  if (unexpected.length) return verdict('🟠 需要复核', true, '发现未登记的静态差异')
  if (known.length) return verdict('🔵 兼容降级', false, '仅命中已登记的历史差异')
  return verdict('🟢 预检通过', false, '静态契约、隔离运行、鉴权、浏览器配置和真实文件保存检查均通过')
}

export async function report({ mode, entries, baseline }, { publish = false, load = readProbe, compare = sourceDiff } = {}) {
  if (publish && mode !== 'watch') throw new Error('矩阵禁止写入 Issue')
  const issues = publish ? await listAllRepoIssues(github) : []
  const runUrl = github.repo && env.GITHUB_RUN_ID ? `https://github.com/${github.repo}/actions/runs/${env.GITHUB_RUN_ID}` : ''
  let failed = false
  const rows = ['## DSH 自动适配预检', '', '| 版本 | 来源 | 已知 / 未登记差异 | 匿名 / 认证 | 配置与窄屏 | 文件保存 | 结论 |', '|---|---|---|---|---|---|---|']
  const details = []
  for (const release of entries) {
    const version = exact(release.version)
    const result = load(version)
    const verdict = assess(version, result)
    const auth = result.runtime?.auth
    const gaps = result.compatReport ? `${verdict.known.length} / ${verdict.unexpected.length}` : '—'
    const ui = verdict.browserOk ? '通过' : result.runtime?.browser ? '失败' : '未完成'
    const fw = verdict.fileWriteOk ? (legacyProfile(version) ? '不适用' : '通过') : result.runtime?.fileWrite ? '失败' : '未完成'
    rows.push(`| ${version} | ${release.tags.join(' / ')} | ${gaps} | ${auth?.unauthorizedStatus ?? '—'} / ${auth?.authenticatedStatus ?? '—'} | ${ui} | ${fw} | ${verdict.label} |`)
    failed ||= verdict.failed
    if (result.missing) {
      details.push(`${version}：无报告或格式异常，请检查探测任务。`)
      continue
    }
    const diff = compareSemver(version, baseline) > 0 ? await compare(baseline, version) : ''
    const info = { release, baseline, ...result, verdict, diff, runUrl }
    if (mode === 'watch' && publish && !hasExistingIssueForVersion(issues, version)) {
      const labels = await resolveOptionalTriageLabels(github)
      const created = await createRepoIssue({ ...github, title: issueTitleFor(version), body: formatUpstreamIssueBody(info), labels })
      details.push(`[Issue #${created.number}](${created.html_url})`)
    }
    details.push(`<details><summary>${version} · 预检详情</summary>\n\n${formatUpstreamIssueBody({ ...info, checksOnly: true })}\n\n</details>`)
  }
  summary(rows.join('\n') + '\n\n蓝色仅表示已登记的静态差异，不代表对应服务一定不可用。橙色或红色会使汇总任务失败；不自动更新基线。\n\n' + details.join('\n\n'))
  return !failed
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  switch (process.argv[2]) {
    case 'plan': await plan(); break
    case 'probe': await probe(env.VERSION); break
    case 'report': if (!await report(JSON.parse(env.PLAN), { publish: env.PUBLISH === 'true' })) process.exitCode = 1; break
    default: throw new Error('使用 plan、probe 或 report')
  }
}
