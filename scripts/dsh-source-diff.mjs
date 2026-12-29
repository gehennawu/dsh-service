/**
 * DSH 上游源码差异摘要（供版本巡检报告引用）。
 *
 * 仅请求固定仓库的公开 compare 与 git trees API。compare 被 300 文件上限截断时，
 * 用两端递归树的 blob SHA 补全路径；输出仍是启发式线索，不是兼容性结论。
 */

export const SOURCE_DIFF_MAX_CHARS = 4800

const REPO = 'deepseek-ai/deepseek-harness'
const API_ROOT = `https://api.github.com/repos/${REPO}`
const WEB_ROOT = `https://github.com/${REPO}`
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/
const MAX_COMPARE_FILES = 300
const REQUEST_TIMEOUT_MS = 15_000

const CATEGORIES = [
  {
    id: 'runtime',
    label: '插件加载与依赖注入',
    impact: '核查 Cordis 服务注入、插件清单和生命周期契约',
    paths: [
      /^packages\/(?:core\/scope|extensions|boot\/plugin-manager|host\/plugin-inventory|client\/modules)\//,
      /(?:^|\/)(?:cordis|plugin-loader|plugin-manager)(?:\/|\.)/,
    ],
  },
  {
    id: 'rpc',
    label: 'RPC、鉴权与通信',
    impact: '核查 Connection 方法、宿主鉴权、账号与远程访问行为',
    paths: [
      /^packages\/api\//,
      /^packages\/(?:account|credentials)\//,
      /^packages\/host\/(?:webserver|authentication|device-hub|frontend-static)\//,
      /^packages\/client\/(?:connection|remote-connection|config)\//,
    ],
  },
  {
    id: 'agent',
    label: '子代理、模型路由与工具',
    impact: '核查子代理派发、模型渠道、预设、工具调用与设置结构',
    paths: [
      /^packages\/(?:subagent|llm|settings|skill|mcp|preset|ptc-runtime)\//,
      /^packages\/core\/(?:agent|agent-loop|agent-default-model|tool-registry|tools)/,
      /^packages\/client\/ui-(?:model-selection|settings-models|subagent)\//,
    ],
  },
  {
    id: 'ui',
    label: 'Web UI 契约与布局',
    impact: '核查槽位、客户端静态服务、React 渲染、主题和响应式布局',
    paths: [/^packages\/client\/(?:ui-|web\/)/, /^apps\/web\//],
  },
  {
    id: 'session',
    label: '会话、持久化与备份',
    impact: '核查会话格式、查询接口、归档、工作区和备份边界',
    paths: [
      /^packages\/(?:session|session-query|session-search|workspace)\//,
      /^packages\/core\/(?:session|session-data|session-store)(?:\/|$)/,
    ],
  },
  {
    id: 'ops',
    label: '启动、终端与维护',
    impact: '核查启动参数、升级重启、终端、调度及运行环境要求',
    paths: [
      /^packages\/(?:shell|terminal|schedule|boot|sdk|spill|attachment|sandbox|browser-use|computer-use)\//,
      /^packages\/bundle\//,
      /^apps\/(?:cli|desktop|desktop-host|desktop-publisher|plugin-market-generator)\//,
    ],
  },
]

function escapeCode(value, maxLength = 120) {
  const clean = String(value).replace(/[\u0000-\u001f\u007f`]/g, "'")
  return `\`${clean.length > maxLength ? `${clean.slice(0, maxLength - 1)}…` : clean}\``
}

function safeUrlPart(value) {
  return encodeURIComponent(value)
}

function safePathUrl(tag, filename) {
  return `${WEB_ROOT}/blob/${safeUrlPart(tag)}/${filename.split('/').map(safeUrlPart).join('/')}`
}

function fileUrl(file, targetTag, baseTag) {
  return safePathUrl(file.status === 'removed' ? baseTag : targetTag, file.filename)
}

function normalizeVersion(value) {
  if (typeof value !== 'string') return null
  const normalized = value.trim().replace(/^v/, '')
  return SEMVER_RE.test(normalized) ? normalized : null
}

function nonNegativeInt(value) {
  return Number.isFinite(value) && value >= 0 ? Math.floor(Math.min(value, 999999999)) : null
}

function classify(filename) {
  if (/(?:^|\/)(?:tests?|__tests__)\//.test(filename) || /\.(?:test|spec)\.[^/]+$/.test(filename)) return 'noise'
  if (
    /^(?:docs|\.agents)\//.test(filename) || /(?:^|\/)(?:CHANGELOG|UPGRADE|MIGRATION|BREAKING)[^/]*$/i.test(filename)
  ) {
    return /(?:upgrade|migrat|breaking|changelog|release[-_ ]?notes)/i.test(filename) ? 'guides' : 'docs'
  }
  if (
    /^(?:package\.json|package-lock\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|\.nvmrc|\.node-version)$/.test(filename)
  ) {
    return 'dependencies'
  }
  if (filename.endsWith('/package.json')) return 'manifests'
  if (/\/locale\/|\/(?:tsconfig[^/]*\.json|README[^/]*)$|\.(md|mdx)$/.test(filename)) return 'docs'
  for (const category of CATEGORIES) {
    if (category.paths.some((pattern) => pattern.test(filename))) return category.id
  }
  return 'other'
}

function limitMarkdown(markdown, maxChars, compareUrl) {
  if (markdown.length <= maxChars) return markdown
  const notice = `\n\n> 报告因展示长度限制截断；完整差异见 [GitHub 比较](${compareUrl})。`
  const room = maxChars - notice.length
  if (room <= 0) return notice.slice(0, maxChars)
  const prefix = markdown.slice(0, room)
  const boundary = prefix.lastIndexOf('\n')
  return `${prefix.slice(0, boundary > 0 ? boundary : room)}${notice}`
}

function failureMarkdown(reason, baseline, target, compareUrl, maxChars) {
  const lines = [
    '## DSH 上游源码差异预检失败',
    '',
    `- 基线：${escapeCode(baseline ?? '(无效)')} → 目标：${escapeCode(target ?? '(无效)')}`,
    `- 原因：${reason}`,
    '- **未完成源码比较**，本次不能据此判断兼容性，请人工核对上游发布说明。',
  ]
  if (compareUrl) lines.push(`- [GitHub 源码比较](${compareUrl})`)
  return limitMarkdown(lines.join('\n'), maxChars, compareUrl || WEB_ROOT)
}

function failureReason(status) {
  if (status === 404) return '上游版本 tag 不存在，或两版本无共同历史（需要 `dsh-v<版本>` tag）。'
  if (status === 403 || status === 429) {
    return `GitHub API 限流或无权限（HTTP ${status}）；未认证请求限额较低，可配置 GITHUB_TOKEN 后重试。`
  }
  return `GitHub compare API 返回 HTTP ${status}。`
}

function redactError(error, token) {
  if (error?.name === 'AbortError') return '请求超时或被取消（15 秒）'
  const raw = String(error?.message ?? error ?? '未知错误')
  const redacted = token ? raw.split(String(token)).join('<REDACTED>') : raw
  return redacted.replace(/\s+/g, ' ').slice(0, 180)
}

async function requestJson(url, headers, fetchImpl, token) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    let response
    try {
      response = await fetchImpl(url, { headers: { ...headers }, signal: controller.signal })
    } catch (error) {
      return { ok: false, error: redactError(error, token) }
    }
    if (!response || typeof response.ok !== 'boolean') return { ok: false, error: '响应对象无效' }
    if (!response.ok) return { ok: false, status: Number.isInteger(response.status) ? response.status : 0 }
    try {
      return { ok: true, payload: await response.json() }
    } catch (_) {
      return { ok: false, invalidJson: true }
    }
  } finally {
    clearTimeout(timer)
  }
}

async function fetchTree(tag, headers, fetchImpl, token) {
  const result = await requestJson(`${API_ROOT}/git/trees/${safeUrlPart(tag)}?recursive=1`, headers, fetchImpl, token)
  if (!result.ok) {
    const reason = result.error
      ? result.error
      : result.invalidJson
        ? 'JSON 无效'
        : result.status === 403 || result.status === 429
          ? `HTTP ${result.status}（限流或权限）`
          : `HTTP ${result.status}`
    return { ok: false, reason }
  }
  if (!result.payload || typeof result.payload !== 'object' || !Array.isArray(result.payload.tree)) {
    return { ok: false, reason: '响应缺少 tree 数组' }
  }
  const entries = new Map()
  for (const entry of result.payload.tree) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.path !== 'string' ||
      typeof entry.sha !== 'string' ||
      typeof entry.type !== 'string'
    ) {
      return { ok: false, reason: '响应含无效树条目' }
    }
    if (entry.type === 'blob' || entry.type === 'commit') entries.set(entry.path, entry.sha)
  }
  return { ok: true, entries, truncated: result.payload.truncated === true }
}

/**
 * 用完整或部分递归树补充 compare 未返回的路径。
 * 任一端树不完整时只接受“两端都存在且 SHA 不同”的修改，避免把缺失误判为新增/删除。
 */
function supplementWithTrees(compareFiles, baseTree, targetTree) {
  const existing = new Map(compareFiles.map((file) => [file.filename, file]))
  const renameSources = new Set(
    compareFiles
      .filter((file) => file.status === 'renamed' && typeof file.previous_filename === 'string')
      .map((file) => file.previous_filename),
  )
  const complete = !baseTree.truncated && !targetTree.truncated
  const extras = []
  for (const [filename, targetSha] of targetTree.entries) {
    if (existing.has(filename)) continue
    const baseSha = baseTree.entries.get(filename)
    if (baseSha === undefined) {
      if (complete) extras.push({ filename, status: 'added' })
    } else if (baseSha !== targetSha) {
      extras.push({ filename, status: 'modified' })
    }
  }
  if (complete) {
    for (const filename of baseTree.entries.keys()) {
      if (targetTree.entries.has(filename) || existing.has(filename) || renameSources.has(filename)) continue
      extras.push({ filename, status: 'removed' })
    }
  }
  extras.sort((a, b) => a.filename.localeCompare(b.filename))
  return { files: [...compareFiles, ...extras], extraCount: extras.length, complete }
}

/**
 * 获取并格式化两个已发布 DSH 版本之间的源码差异摘要。
 * 网络、鉴权、无效输入和响应异常均转为 Markdown 失败说明，不抛出异常。
 * 可选 options：fetchImpl、token、maxChars（用于测试或有界展示）。
 */
export async function sourceDiff(baseline, version, options = {}) {
  options ??= {}
  const maxChars = Math.min(
    SOURCE_DIFF_MAX_CHARS,
    Math.max(1000, Number.isFinite(options.maxChars) ? Math.floor(options.maxChars) : SOURCE_DIFF_MAX_CHARS),
  )
  try {
    return await buildSourceDiff(baseline, version, options, maxChars)
  } catch (error) {
    const baselineVersion = normalizeVersion(baseline)
    const targetVersion = normalizeVersion(version)
    const compareUrl =
      baselineVersion && targetVersion
        ? `${WEB_ROOT}/compare/dsh-v${safeUrlPart(baselineVersion)}...dsh-v${safeUrlPart(targetVersion)}`
        : null
    const token = options.token ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? ''
    return failureMarkdown(
      `生成源码差异报告失败：${escapeCode(redactError(error, token))}`,
      baseline,
      version,
      compareUrl,
      maxChars,
    )
  }
}

async function buildSourceDiff(baseline, version, options, maxChars) {
  const baselineVersion = normalizeVersion(baseline)
  const targetVersion = normalizeVersion(version)
  const compareUrl =
    baselineVersion && targetVersion
      ? `${WEB_ROOT}/compare/dsh-v${safeUrlPart(baselineVersion)}...dsh-v${safeUrlPart(targetVersion)}`
      : null

  if (!baselineVersion || !targetVersion) {
    return failureMarkdown(
      '版本号不是合法的 DSH SemVer（示例：`0.4.0-rc.1`），未请求 GitHub。',
      baseline,
      version,
      compareUrl,
      maxChars,
    )
  }
  if (baselineVersion === targetVersion) {
    return limitMarkdown(
      [
        '## DSH 上游源码差异',
        '',
        `基线 \`${baselineVersion}\` 与目标 \`${targetVersion}\` 相同，无需比较源码。`,
        `- [版本页面](${WEB_ROOT}/tree/dsh-v${safeUrlPart(targetVersion)})`,
      ].join('\n'),
      maxChars,
      compareUrl,
    )
  }

  const baseTag = `dsh-v${baselineVersion}`
  const targetTag = `dsh-v${targetVersion}`
  const token = options.token ?? process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? ''
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'dsh-service-source-diff',
  }
  if (token) headers.Authorization = `Bearer ${token}`

  const compared = await requestJson(
    `${API_ROOT}/compare/${safeUrlPart(baseTag)}...${safeUrlPart(targetTag)}`,
    headers,
    fetchImpl,
    token,
  )
  if (!compared.ok) {
    const reason = compared.error
      ? `请求 GitHub compare 失败：${escapeCode(compared.error)}`
      : compared.invalidJson
        ? 'GitHub compare API 返回了无法解析的 JSON。'
        : failureReason(compared.status)
    return failureMarkdown(reason, baselineVersion, targetVersion, compareUrl, maxChars)
  }
  const payload = compared.payload
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.files)) {
    return failureMarkdown('GitHub compare API 响应结构异常（缺少 files 数组）。', baselineVersion, targetVersion, compareUrl, maxChars)
  }

  const compareFiles = payload.files.filter((file) => file && typeof file === 'object' && typeof file.filename === 'string')
  const compareTruncated = payload.truncated === true || payload.files.length >= MAX_COMPARE_FILES
  let files = compareFiles
  let treeState = { mode: 'skipped' }
  if (compareTruncated) {
    const [baseTree, targetTree] = await Promise.all([
      fetchTree(baseTag, headers, fetchImpl, token),
      fetchTree(targetTag, headers, fetchImpl, token),
    ])
    if (!baseTree.ok || !targetTree.ok) {
      const failures = []
      if (!baseTree.ok) failures.push(`基线树：${baseTree.reason}`)
      if (!targetTree.ok) failures.push(`目标树：${targetTree.reason}`)
      treeState = { mode: 'failed', reason: failures.join('；') }
    } else {
      const supplemented = supplementWithTrees(compareFiles, baseTree, targetTree)
      files = supplemented.files
      treeState = {
        mode: supplemented.complete ? 'complete' : 'partial',
        extraCount: supplemented.extraCount,
        baseEntries: baseTree.entries.size,
        targetEntries: targetTree.entries.size,
      }
    }
  }

  const statusCount = { added: 0, modified: 0, removed: 0, renamed: 0, other: 0 }
  const buckets = new Map()
  let additions = 0
  let deletions = 0
  for (const file of files) {
    const filename = file.filename.replace(/[\u0000-\u001f\u007f]/g, '')
    const bucket = classify(filename)
    if (!buckets.has(bucket)) buckets.set(bucket, [])
    buckets.get(bucket).push(file)
    if (statusCount[file.status] !== undefined) statusCount[file.status] += 1
    else statusCount.other += 1
    additions += nonNegativeInt(file.additions) ?? 0
    deletions += nonNegativeInt(file.deletions) ?? 0
  }
  const bucketSummary = (id) => buckets.get(id)?.length ?? 0
  const dependencyCount = bucketSummary('dependencies')
  const guideCount = bucketSummary('guides')
  const manifestCount = bucketSummary('manifests')
  const lowSignal = ['noise', 'docs', 'other'].reduce((sum, id) => sum + bucketSummary(id), 0)

  const status = typeof payload.status === 'string' ? payload.status : 'unknown'
  const commits = nonNegativeInt(payload.total_commits)
  const compareStatusLabel = {
    ahead: '目标领先基线',
    behind: '目标落后基线',
    diverged: '历史分叉',
    identical: '内容相同',
  }[status]
  const lines = [
    '## DSH 上游源码差异',
    '',
    `\`${baselineVersion}\` → \`${targetVersion}\` · [GitHub 源码比较](${compareUrl}) · [目标版本](${WEB_ROOT}/tree/${safeUrlPart(targetTag)})`,
    '',
    '> 启发式源码线索，不替代兼容性结论或真机验证。',
    '',
    `- 比较状态：${compareStatusLabel ?? escapeCode(status)}${compareStatusLabel ? `（\`${status}\`）` : ''}`,
    `- 差异规模：${commits === null ? '提交数未知' : `${commits} 个提交`}；识别 ${files.length} 个变更文件（新增 ${statusCount.added} / 修改 ${statusCount.modified} / 删除 ${statusCount.removed} / 重命名 ${statusCount.renamed} / 其他 ${statusCount.other}）；compare 可见行变更 +${additions} / -${deletions}`,
  ]
  if (status !== 'ahead') {
    lines.push('> ⚠️ 目标并非基线之后的线性领先版本；请核对 tag 与分支关系，勿直接当作升级差异。')
  }
  if (compareTruncated) {
    const returned = compareFiles.length
    if (treeState.mode === 'complete') {
      lines.push(
        `> ⚠️ compare 截断（返回 ${returned} 条）；两端 git trees 完整（${treeState.baseEntries} / ${treeState.targetEntries} 条），已按 blob SHA 补全到 ${files.length} 条变更（compare 之外 +${treeState.extraCount}）。行增删仍仅按 compare 可见数据统计。`,
      )
    } else if (treeState.mode === 'partial') {
      lines.push(
        `> ⚠️ compare 截断（返回 ${returned} 条）；至少一端 git trees 也被截断，仅补全两端均存在且 SHA 不同的路径（+${treeState.extraCount}），新增/删除仍不可靠，结论不完整。`,
      )
    } else {
      lines.push(
        `> ⚠️ compare 截断（返回 ${returned} 条）；git trees 补全失败（${escapeCode(treeState.reason, 100)}），以下仅覆盖 compare 返回清单。`,
      )
      if (manifestCount > files.length / 2) {
        lines.push(`> 返回清单中包清单占 ${manifestCount} / ${files.length} 条，关键源码可能未被 compare 返回。`)
      }
    }
  }
  if (files.length === 0) {
    lines.push('', treeState.mode === 'complete' ? '两端递归树未发现文件差异。' : '未发现可报告的路径差异；请查看完整比较。')
  }

  const keySections = []
  for (const category of CATEGORIES) {
    const changed = buckets.get(category.id) ?? []
    if (changed.length === 0) continue
    const priority = file => /(?:slot-catalog|api-catalog|plugin-loader|authenticat|connection|session-store|subagent|plugin-manager).*\.[cm]?[jt]sx?$/.test(file.filename) ? 2 : Number(/\.(?:[cm]?[jt]sx?|css)$/.test(file.filename))
    const sorted = [...changed].sort(
      (a, b) =>
        priority(b) - priority(a) ||
        (nonNegativeInt(b.additions) ?? 0) +
        (nonNegativeInt(b.deletions) ?? 0) -
        ((nonNegativeInt(a.additions) ?? 0) + (nonNegativeInt(a.deletions) ?? 0)),
    )
    keySections.push(`- **${category.label}（${changed.length}）**：${category.impact}。`)
    for (const file of sorted.slice(0, 2)) {
      const added = nonNegativeInt(file.additions)
      const deleted = nonNegativeInt(file.deletions)
      const stat = added === null || deleted === null ? '' : `（+${added}/-${deleted}）`
      keySections.push(`  - [${escapeCode(file.filename)}](${fileUrl(file, targetTag, baseTag)})${stat}`)
    }
  }
  if (keySections.length > 0) {
    lines.push('', '### 关键模块与插件影响', '', ...keySections)
  } else if (files.length > 0) {
    lines.push('', '### 关键模块与插件影响', '', '- 未命中关键模块；这不代表没有兼容风险。')
  }
  if (dependencyCount > 0 || manifestCount > 0) {
    lines.push(
      '',
      '### 发布与依赖元数据',
      '',
      `- 根依赖/环境清单 ${dependencyCount} 个；包清单 ${manifestCount} 个。核查 Node 下限、安装门禁与发布件依赖。`,
    )
    for (const file of (buckets.get('dependencies') ?? []).slice(0, 3)) {
      lines.push(`  - [${escapeCode(file.filename)}](${fileUrl(file, targetTag, baseTag)})`)
    }
  }
  if (guideCount > 0) {
    lines.push('', `### 升级指南候选（${guideCount}）`, '')
    const priority = file => (file.status === 'removed' ? -10 : 0) + (file.filename.includes(`/v${targetVersion}/`) ? 4 : 0) + (/\.zh\.md$/.test(file.filename) ? 2 : Number(file.filename.endsWith('.md')))
    for (const file of buckets.get('guides').sort((a, b) => priority(b) - priority(a)).slice(0, 4)) {
      lines.push(`- [${escapeCode(file.filename)}](${fileUrl(file, targetTag, baseTag)})`)
    }
  }
  if (lowSignal > 0) lines.push('', `- 文档、测试及其他低信号文件：${lowSignal} 个。`)
  lines.push('', '_本摘要不自动修改基线。_')
  return limitMarkdown(lines.join('\n'), maxChars, compareUrl)
}
