// 技能管理（skills）深模块：收口扫描、frontmatter 解析与安全重写、侧车索引持久化、
// AI 补全与批量调度状态机及 RPC 路由；对外暴露内核函数与精简路由工厂。

import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { lstat, open, readFile, readdir, realpath, rename, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { hasAgentAccess, isAtOrUnderPath, writeJsonAtomic } from './host-fs.js'
import { workspaceDirectory } from './workspace-directory.js'

const name = 'dsh-service'

// 技能管理（v0.22）：来源 rank 表复制自 @deepseek-ai/dsh-skill-filesystem 0.1.1-rc.2
// 常量，只用于展示与同名遮蔽判定；官方升级改值时此处同步。
const SKILL_SOURCE_RANK = Object.freeze({ 'project-dsh': 100, 'project-agents': 200, custom: 300, 'user-dsh': 400, 'user-agents': 500, bundled: 600 })
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SKILLS_INDEX_VERSION = 2
const SKILLS_INDEX_FILE = 'dsh-service-skills-index.json'
const MAX_SKILL_FILE_BYTES = 512 * 1024
const SKILL_DESCRIBE_TIMEOUT_MS = 90 * 1000
const SKILL_DESCRIBE_MAX_TOKENS = 2000
const SKILL_DESCRIBE_ATTEMPTS = 3
const SKILL_DESCRIPTION_MAX_CHARS = 200
const SKILL_USAGE_MAX_CHARS = 300
const skillsIdSecret = randomBytes(32)
// 官方解析器整条剔除的 legacy 调用键 → 规范键与语义换算。invert:true 表示 legacy 真值
// 等价规范键「不写行」（如 modelInvocable:true ≡ 无 disable-model-invocation）。
const SKILL_LEGACY_KEYS = {
  disableModelInvocation: { canonical: 'disable-model-invocation', invert: false },
  modelInvocable: { canonical: 'disable-model-invocation', invert: true },
  userInvocable: { canonical: 'user-invocable', invert: true },
}

function skillIdFor(path) {
  return createHmac('sha256', skillsIdSecret).update(path).digest('base64url')
}

function bodyHashOf(raw, bodyStart) {
  return createHash('sha256').update(raw.slice(bodyStart)).digest('hex')
}

function contentHashOf(raw) {
  return createHash('sha256').update(raw).digest('hex')
}

/** 定位 frontmatter：返回内部区间索引；无 frontmatter 返回 undefined。 */
function locateSkillFrontmatter(raw) {
  const firstLineEnd = raw.indexOf('\n')
  if (firstLineEnd < 0) return undefined
  if (raw.slice(0, firstLineEnd).replace(/\r$/, '') !== '---') return undefined
  let lineStart = firstLineEnd + 1
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline
    if (raw.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') {
      return { headStart: firstLineEnd + 1, headEnd: lineStart, bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1 }
    }
    if (nextNewline < 0) return undefined
    lineStart = nextNewline + 1
  }
  return undefined
}

function unquoteScalar(text) {
  const trimmed = text.trim()
  if (trimmed.length >= 2) {
    const quote = trimmed[0]
    if ((quote === '"' || quote === '\'') && trimmed.endsWith(quote)) return trimmed.slice(1, -1)
  }
  return trimmed
}

/** 官方解析器同款宽松布尔：true/false、yes/no、on/off、1/0；其余 undefined。 */
function parseLooseBoolean(value) {
  if (typeof value !== 'string') return undefined
  switch (value.trim().toLowerCase()) {
    case 'true': case 'yes': case 'on': case '1': return true
    case 'false': case 'no': case 'off': case '0': return false
    default: return undefined
  }
}

// 保守解析 frontmatter 顶层字段：只承诺管理动作需要的简单标量；块标量/嵌套结构归 complex
// （展示用拼接文本），绝不假装理解完整 YAML——官方解析器若因复杂结构得出不同结论，
// 条目会以 invalid 或只读形态出现，不会误写。
function parseSkillFrontmatterData(raw) {
  const located = locateSkillFrontmatter(raw)
  if (located === undefined) return undefined
  const inner = raw.slice(located.headStart, located.headEnd)
  const lines = inner.split(/\r?\n/)
  const fields = new Map()
  const TOP_LEVEL = /^([A-Za-z][A-Za-z0-9_-]*):(?:[ \t]*(.*))?$/
  for (let index = 0; index < lines.length;) {
    const match = lines[index].match(TOP_LEVEL)
    if (match === null) { index += 1; continue }
    const key = match[1]
    let rest = typeof match[2] === 'string' ? match[2].trim() : ''
    index += 1
    let complex = false
    let text = rest
    if (rest === '' || rest === '|' || rest === '>' || rest.startsWith('|') || rest.startsWith('>') || rest.startsWith('[') || rest.startsWith('{')) {
      complex = true
      const collected = []
      if (rest !== '' && rest !== '|' && rest !== '>') collected.push(rest.replace(/^[|>][+-]?[0-9]*$/, '').trim())
      while (index < lines.length && lines[index].match(TOP_LEVEL) === null) {
        collected.push(lines[index].replace(/^[ \t]+/, ''))
        index += 1
      }
      text = collected.filter((part) => part !== '').join(' ')
    } else if (rest.startsWith('"') && !rest.endsWith('"')) {
      complex = true
      const collected = [rest]
      while (index < lines.length && !lines[index].endsWith('"')) { collected.push(lines[index].trim()); index += 1 }
      text = collected.join(' ')
    }
    fields.set(key, { value: complex ? text : unquoteScalar(rest), complex })
  }
  return { fields, inner, headStart: located.headStart, headEnd: located.headEnd, bodyStart: located.bodyStart }
}

/** 由解析出的字段求调用位状态；官方语义：缺席即允许，宽松布尔失败按允许处理。 */
function resolveSkillInvocationState(parsed) {
  const legacyKeys = Object.keys(SKILL_LEGACY_KEYS).filter((key) => parsed.fields.has(key))
  const disable = parsed.fields.get('disable-model-invocation')
  const userKey = parsed.fields.get('user-invocable')
  return {
    modelInvocable: parseLooseBoolean(disable?.value) !== true,
    userInvocable: parseLooseBoolean(userKey?.value) !== false,
    legacyKeys,
  }
}

/** 单文件评估：产出列表条目核心（不含来源/可写等扫描上下文）。 */
function evaluateSkillFile(raw) {
  const parsed = parseSkillFrontmatterData(raw)
  if (parsed === undefined) return { invalid: 'missing-frontmatter' }
  const invocation = resolveSkillInvocationState(parsed)
  const nameField = parsed.fields.get('name')
  const descriptionField = parsed.fields.get('description')
  const usageField = parsed.fields.get('whenToUse')
  const name = String(nameField?.value ?? '')
  if (name === '') return { invalid: 'missing-name', invocation }
  if (!SKILL_NAME_RE.test(name)) return { invalid: 'invalid-name', invocation }
  if (invocation.legacyKeys.length > 0) return { name, description: String(descriptionField?.value ?? ''), invocation, invalid: 'legacy-invocation-key:' + invocation.legacyKeys.join(',') }
  const description = String(descriptionField?.value ?? '')
  if (description === '') return { invalid: 'missing-description', invocation }
  return {
    name,
    description,
    usage: usageField !== undefined ? String(usageField.value ?? '') : '',
    invocation,
  }
}

/** 在 frontmatter 内做顶层行级手术的原语：返回新的完整文件文本。 */
function rewriteFrontmatterInner(raw, located, nextLines) {
  return raw.slice(0, located.headStart) + nextLines.join('\n') + '\n' + raw.slice(located.headEnd)
}

function splitHeaderLines(located, raw) {
  const lines = raw.slice(located.headStart, located.headEnd).split(/\r?\n/)
  // 收尾空串来自「关闭 --- 前的换行」，不还原会在每次手术时累积空行。
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

// 启停开关：model → 规范键 disable-model-invocation（禁用行值 true）；user → user-invocable（禁用行值 false）。
// enable=true 删键行（缺席即允许），enable=false 原位写入或改值。
function setSkillInvocationKey(raw, kind, enable) {
  const located = locateSkillFrontmatter(raw)
  if (located === undefined) throw new Error('missing-frontmatter')
  const canonical = kind === 'model' ? 'disable-model-invocation' : 'user-invocable'
  const disabledLine = kind === 'model' ? 'disable-model-invocation: true' : 'user-invocable: false'
  const lines = splitHeaderLines(located, raw)
  const matcher = new RegExp('^' + canonical + ':(?:[ \t].*)?$')
  const next = []
  let existing = false
  for (const line of lines) {
    if (matcher.test(line)) {
      existing = true
      if (!enable) next.push(disabledLine)
      continue
    }
    next.push(line)
  }
  if (!existing && !enable) next.unshift(disabledLine)
  return rewriteFrontmatterInner(raw, located, next)
}

/** legacy 调用键一键修复：换算为规范键或删除默认真值行；不可解析的布尔保持原样。 */
function fixLegacySkillInvocationKeys(raw) {
  const located = locateSkillFrontmatter(raw)
  if (located === undefined) throw new Error('missing-frontmatter')
  const lines = splitHeaderLines(located, raw)
  const next = []
  const renamed = []
  for (const line of lines) {
    const legacy = Object.keys(SKILL_LEGACY_KEYS).find((key) => line.startsWith(key + ':'))
    if (legacy === undefined) { next.push(line); continue }
    const { canonical, invert } = SKILL_LEGACY_KEYS[legacy]
    const value = parseLooseBoolean(line.slice(legacy.length + 1))
    if (value === undefined) { next.push(line); continue }
    // 换算语义：legacy 值等价于「该调用位被禁用」时才保留规范禁用行，否则删行。
    const disabled = invert ? !value : value
    renamed.push(legacy)
    if (disabled) next.push(canonical === 'disable-model-invocation' ? 'disable-model-invocation: true' : 'user-invocable: false')
  }
  return { text: rewriteFrontmatterInner(raw, located, next), changed: renamed.length > 0, renamed }
}

/** 扫描根固定五类；工作区路径精确去重（权限面板同口径）。custom 来源 v1 不扫。 */
function buildSkillRoots(ctx, dshHome) {
  const roots = []
  const seenProjects = new Set()
  const workspaceRegistry = ctx.get('workspaceRegistry')
  if (typeof workspaceRegistry?.list === 'function') {
    for (const workspace of workspaceRegistry.list()) {
      const projectRoot = workspaceDirectory(workspaceRegistry, workspace)
      if (projectRoot === undefined || seenProjects.has(projectRoot)) continue
      seenProjects.add(projectRoot)
      roots.push({ source: 'project-dsh', projectRoot, dir: join(projectRoot, '.dsh', 'skills'), writable: true })
      roots.push({ source: 'project-agents', projectRoot, dir: join(projectRoot, '.agents', 'skills'), writable: true })
    }
  }
  const agentsHome = process.env.DSH_AGENTS_HOME?.trim() || join(homedir(), '.agents')
  roots.push({ source: 'user-dsh', dir: join(dshHome, 'skills'), writable: true })
  roots.push({ source: 'user-agents', dir: join(agentsHome, 'skills'), writable: true })
  const bundledDir = process.env.DSH_BUNDLED_SKILL_DIR?.trim()
  if (bundledDir !== undefined && bundledDir !== '') roots.push({ source: 'bundled', dir: bundledDir, writable: false })
  return roots
}

/** 全量扫描：一层深度发现目录 bundle 与扁平 .md，逐文件评估并标注同名遮蔽。
 *  fileCache 只跳过「读文件 + 解析」这一步：目录发现、realpath 去重、权限与 stat
 *  每次都重跑，缓存命中判据是 stat 的 size+mtimeMs 指纹（先记录后复用）。 */
async function scanSkillEntries(ctx, dshHome, fileCache) {
  const roots = []
  const entries = []
  // 同一物理目录可能被两条根规则同时命中（典型：HOME 本身注册为工作区时，
  // ~/.agents/skills 既是 user-agents 又是该工作区的 project-agents）。按解析路径
  // 去重、保留 rank 最高（数字最小）的来源标签，否则整个目录的候选都会双份并互相标遮蔽。
  const effectiveRoots = new Map()
  for (const def of buildSkillRoots(ctx, dshHome)) {
    let resolvedDir
    try {
      if (def.projectRoot) {
        // 工作区根由宿主登记，其下的 .dsh/.agents 和 skills 均须为真实目录。
        if (!(await lstat(dirname(def.dir))).isDirectory() || !(await lstat(def.dir)).isDirectory()) continue
      } else if (!(await stat(def.dir)).isDirectory()) continue
      resolvedDir = await realpath(def.dir)
      if (def.projectRoot && !isAtOrUnderPath(await realpath(def.projectRoot), resolvedDir)) continue
    } catch (_) { continue }
    const previous = effectiveRoots.get(resolvedDir)
    const rank = SKILL_SOURCE_RANK[def.source] ?? 999
    if (previous === undefined || rank < previous.rank) {
      effectiveRoots.set(resolvedDir, { ...def, dir: resolvedDir, rank })
    }
  }
  for (const def of effectiveRoots.values()) {
    const dirWritable = def.writable && await hasAgentAccess(def.dir, true)
    roots.push({ source: def.source, dir: def.dir, writable: dirWritable })
    let dirents
    try {
      dirents = await readdir(def.dir, { withFileTypes: true })
    } catch (error) {
      roots[roots.length - 1].error = error?.code || error?.message || String(error)
      continue
    }
    for (const dirent of [...dirents].sort((left, right) => left.name.localeCompare(right.name))) {
      const bundlePath = join(def.dir, dirent.name)
      const path = dirent.isDirectory() ? join(bundlePath, 'SKILL.md') : dirent.isFile() && dirent.name.endsWith('.md') ? bundlePath : undefined
      if (path === undefined) continue
      const base = { id: skillIdFor(path), path, source: def.source, rank: def.rank, dir: def.dir, writable: dirWritable && await hasAgentAccess(path, false) }
      try {
        const info = await lstat(path)
        if (!info.isFile()) continue
        if (info.size > MAX_SKILL_FILE_BYTES) { entries.push({ ...base, invalid: 'too-large', bytes: info.size }); continue }
        const cached = fileCache?.get(path)
        if (cached !== undefined && cached.size === info.size && cached.mtimeMs === info.mtimeMs && typeof cached.contentHash === 'string') {
          entries.push({ ...base, ...cached.evaluated, bodyHash: cached.bodyHash, contentHash: cached.contentHash, bytes: info.size, dev: info.dev, ino: info.ino })
          continue
        }
        const raw = await readFile(path, 'utf8')
        const evaluated = evaluateSkillFile(raw)
        const bodyHash = bodyHashOf(raw, locateSkillFrontmatter(raw)?.bodyStart ?? 0)
        const contentHash = contentHashOf(raw)
        fileCache?.set(path, { size: info.size, mtimeMs: info.mtimeMs, evaluated, bodyHash, contentHash })
        entries.push({ ...base, ...evaluated, bodyHash, contentHash, bytes: info.size, dev: info.dev, ino: info.ino })
      } catch (error) {
        entries.push({ ...base, invalid: 'read-error:' + (error?.code || error?.message || String(error)).slice(0, 80) })
      }
    }
  }
  // 本轮未再出现的路径从缓存剔除：技能被删除/改名后缓存不残留悬挂条目。
  if (fileCache !== undefined) {
    const seen = new Set(entries.map((entry) => entry.path))
    for (const key of [...fileCache.keys()]) if (!seen.has(key)) fileCache.delete(key)
  }
  const winners = new Map()
  for (const entry of entries) {
    if (entry.invalid !== undefined) continue
    const current = winners.get(entry.name)
    const better = current === undefined
      || entry.rank < current.rank
      || (entry.rank === current.rank && (entry.path < current.path))
    if (better) winners.set(entry.name, entry)
  }
  for (const entry of entries) {
    if (entry.invalid === undefined && winners.get(entry.name) !== entry) entry.shadowed = true
  }
  entries.sort((left, right) => left.rank - right.rank || (left.name ?? '').localeCompare(right.name ?? '') || left.path.localeCompare(right.path))
  return { roots, entries }
}

// 批量计划在排队或前序条目生成期间可能遇到项目分支切换/技能同步：计划锁定文件身份与
// 全文摘要，发送给模型前按计划核验 realpath、文件身份、限长读取结果与内容摘要；
// 任一项不符都按 entry-changed 失败，绝不把计划外内容送入模型。
async function readPlannedSkillFile(planned) {
  if (planned === null || typeof planned !== 'object' || typeof planned.path !== 'string') throw new Error('entry-changed')
  if (skillIdFor(planned.path) !== planned.id || typeof planned.contentHash !== 'string') throw new Error('entry-changed')
  let resolved
  try { resolved = await realpath(planned.path) } catch (_) { throw new Error('entry-changed') }
  if (resolved !== planned.path) throw new Error('entry-changed')
  let before
  try { before = await lstat(planned.path) } catch (_) { throw new Error('entry-changed') }
  if (!before.isFile() || before.nlink !== 1) throw new Error('entry-changed')
  if (before.dev !== planned.dev || before.ino !== planned.ino) throw new Error('entry-changed')
  if (before.size > MAX_SKILL_FILE_BYTES) throw new Error('entry-changed')
  let file
  try {
    file = await open(planned.path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK)
  } catch (_) { throw new Error('entry-changed') }
  try {
    const info = await file.stat()
    if (!info.isFile() || info.nlink !== 1 || info.dev !== before.dev || info.ino !== before.ino) throw new Error('entry-changed')
    if (info.size > MAX_SKILL_FILE_BYTES) throw new Error('entry-changed')
    const chunks = []
    let total = 0
    const buffer = Buffer.allocUnsafe(64 * 1024)
    for (;;) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > MAX_SKILL_FILE_BYTES) throw new Error('entry-changed')
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)))
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    if (contentHashOf(raw) !== planned.contentHash) throw new Error('entry-changed')
    return raw
  } catch (error) {
    if (error?.message === 'entry-changed') throw error
    throw new Error('entry-changed')
  } finally {
    await file.close().catch(() => {})
  }
}

async function loadSkillsIndex(dshHome) {
  try {
    const parsed = JSON.parse(await readFile(join(dshHome, SKILLS_INDEX_FILE), 'utf8'))
    if (parsed?.version !== SKILLS_INDEX_VERSION || typeof parsed.entries !== 'object' || parsed.entries === null) return {}
    const entries = {}
    for (const [path, record] of Object.entries(parsed.entries)) {
      if (typeof path !== 'string' || typeof record?.bodyHash !== 'string') continue
      // v2 起记录携带 AI 注释本体（仅面板展示，不写技能文件）；无 note 的记录视为无效丢弃。
      const note = record.note
      if (note === undefined || note === null) continue
      if (typeof note.description !== 'string' || note.description === '' || typeof note.usage !== 'string') continue
      entries[path] = { bodyHash: record.bodyHash, note: { description: note.description, usage: note.usage }, ...(typeof record.model === 'string' ? { model: record.model } : {}), ...(typeof record.at === 'number' ? { at: record.at } : {}) }
    }
    return entries
  } catch (_) { return {} }
}

async function saveSkillsIndex(dshHome, entries) {
  await writeJsonAtomic(join(dshHome, SKILLS_INDEX_FILE), { version: SKILLS_INDEX_VERSION, entries })
}

/** 批量候选：非 invalid、非遮蔽；未注释或正文已变的进候选，已注释（正文未变）单列待确认覆盖。 */
function selectSkillBatchCandidates(entries, index) {
  const candidates = []
  const annotated = []
  const skipped = []
  for (const entry of entries) {
    if (entry.invalid !== undefined) skipped.push({ id: entry.id, name: entry.name ?? '', reason: entry.invalid })
    else if (entry.shadowed === true) skipped.push({ id: entry.id, name: entry.name, reason: 'shadowed' })
    else {
      const record = index[entry.path]
      if (record?.note !== undefined && record.bodyHash === entry.bodyHash) annotated.push({ id: entry.id, name: entry.name, source: entry.source })
      else candidates.push({ id: entry.id, name: entry.name, source: entry.source })
    }
  }
  return { candidates, annotated, skipped }
}

function publicSkillEntry(entry, index) {
  const record = entry.path !== undefined ? index[entry.path] : undefined
  const noteFresh = record !== undefined && record.bodyHash === entry.bodyHash && record.note !== undefined
  return {
    id: entry.id,
    name: entry.name ?? '',
    description: entry.description ?? '',
    usage: entry.usage ?? '',
    invocation: {
      model: entry.invocation?.modelInvocable !== false,
      user: entry.invocation?.userInvocable !== false,
    },
    source: entry.source,
    writable: entry.writable === true,
    shadowed: entry.shadowed === true,
    ...(entry.invalid !== undefined ? { invalid: entry.invalid } : {}),
    ...(record?.note !== undefined ? { note: { ...record.note, stale: !noteFresh }, model: record.model, at: record.at } : {}),
    annotated: noteFresh,
  }
}

/** 变更类动作共用通道：重扫定位签名 ID（浏览器零路径输入），校验后执行手术。 */
async function mutateSkillEntryById(ctx, dshHome, index, id, allowInvalid, mutate, fileCache) {
  if (typeof id !== 'string' || id === '') return { ok: false, error: 'unknown-skill' }
  const { entries } = await scanSkillEntries(ctx, dshHome, fileCache)
  const entry = entries.find((candidate) => candidate.id === id)
  if (entry === undefined) return { ok: false, error: 'unknown-skill' }
  if (entry.invalid !== undefined && !(allowInvalid === true && entry.invalid.startsWith('legacy-invocation-key:'))) return { ok: false, error: 'invalid-skill', detail: entry.invalid }
  if (entry.writable !== true) return { ok: false, error: 'read-only-source' }
  const before = await lstat(entry.path)
  if (!before.isFile() || before.nlink !== 1 || await realpath(entry.path) !== entry.path) return { ok: false, error: 'read-only-source' }
  const raw = await readFile(entry.path, 'utf8')
  const outcome = mutate(raw, entry)
  if (outcome.text !== raw) {
    const temp = join(dirname(entry.path), `.skill-${randomUUID()}.tmp`)
    const file = await open(temp, 'wx', 0o600)
    try {
      try {
        await file.writeFile(outcome.text, 'utf8')
        const created = await file.stat()
        if (created.uid !== before.uid || created.gid !== before.gid) await file.chown(before.uid, before.gid)
        await file.chmod(before.mode & 0o777)
      } finally { await file.close() }
      const current = await lstat(entry.path)
      if (current.ino !== before.ino || current.dev !== before.dev || current.ctimeMs !== before.ctimeMs ||
          await realpath(entry.path) !== entry.path) return { ok: false, error: 'unknown-skill' }
      await rename(temp, entry.path)
    } finally { await unlink(temp).catch(() => {}) }
    // 宿主自身写入主动失效缓存：不依赖 mtime 指纹在极端情况下（同毫秒同尺寸）的判断。
    fileCache?.delete(entry.path)
  }
  const evaluated = evaluateSkillFile(outcome.text)
  const freshLocated = locateSkillFrontmatter(outcome.text)
  const fresh = { ...entry, ...evaluated, bodyHash: bodyHashOf(outcome.text, freshLocated?.bodyStart ?? 0) }
  if (evaluated.invalid === undefined) delete fresh.invalid
  return { ok: true, entry: publicSkillEntry(fresh, index), entryPath: entry.path }
}

// 补全输出语言白名单：只认 'zh'，其余一切输入（含缺省/伪造）一律按 'en' 处理——
// 与 DSH locale 服务的 en 兜底语义一致；语言是枚举开关，浏览器永远送不进自由文本。
function normalizeSkillDescribeLang(value) {
  return value === 'zh' ? 'zh' : 'en'
}

function skillDescribeSystemPrompt(lang) {
  // 输出语言跟随 DSH 界面语言（客户端下发 effective locale 枚举）：中文环境出简体中文，
  // 英文环境出英文；无论哪种，都不跟随技能正文自身的语言。
  const languageRule = lang === 'zh'
    ? '"description" and "whenToUse" MUST be written in Simplified Chinese regardless of the skill body language'
    : '"description" and "whenToUse" MUST be written in English regardless of the skill body language'
  return [
    'You write catalog metadata for agent-harness skills.',
    'Reply with STRICT JSON only, no markdown fences, no extra keys, no commentary:',
    '{"description":"...","whenToUse":"..."}',
    'Rules: ' + languageRule + '; "description" is ONE routing sentence (max ' + SKILL_DESCRIPTION_MAX_CHARS + ' characters) saying what the skill does and when to pick it; "whenToUse" is short usage guidance (max ' + SKILL_USAGE_MAX_CHARS + ' characters); never use line breaks inside either value.',
  ].join(' ')
}

function sanitizeSkillDraftText(value, maxChars) {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex -- 控制字符按不可信输入剔除
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .trim()
    .slice(0, maxChars)
}

function extractSkillDraftJson(text) {
  // 模型输出按不可信数据处理：先剥掉会破坏 JSON.parse 的裸控制字符（保留换行/回车/制表）。
  const cleaned = String(text ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('no-json-object')
  const parsed = JSON.parse(cleaned.slice(start, end + 1))
  const description = sanitizeSkillDraftText(parsed?.description, SKILL_DESCRIPTION_MAX_CHARS)
  if (description === '') throw new Error('empty-description')
  return { description, usage: sanitizeSkillDraftText(parsed?.whenToUse, SKILL_USAGE_MAX_CHARS) }
}

// 日志事件为结构化 {code, params}：宿主只发稳定代码，本地化文案由客户端词典渲染，
// 宿主侧不拼任何用户可见语言（AGENTS.md 双语约束）。
async function collectLlmText(llm, options) {
  const controller = new AbortController()
  const timeoutHandle = setTimeout(() => controller.abort(new Error('describe-timeout')), options.timeoutMs ?? SKILL_DESCRIBE_TIMEOUT_MS)
  // 外部取消（批量取消 / Fiber 销毁）级联到本地 controller，立即中断在途流。
  const onExternalAbort = () => controller.abort(new Error('batch-cancelled'))
  if (options.signal !== undefined) options.signal.addEventListener('abort', onExternalAbort)
  // 等待首包/长输出的可观测性：每 10 秒向日志回调报告一次已等待时长。
  const startedAt = Date.now()
  const waitTicker = options.onEvent === undefined ? undefined : setInterval(() => {
    options.onEvent('wait', { secs: Math.round((Date.now() - startedAt) / 1000) })
  }, 10 * 1000)
  try {
    let text = ''
    let reasoningChars = 0
    let finishKind = null
    let blockText
    const stream = llm.stream({
      provider: options.provider,
      model: options.model,
      system: options.system ?? skillDescribeSystemPrompt(normalizeSkillDescribeLang(options.lang)),
      ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
      messages: [createSkillDescribeMessage(options.prompt)],
      maxTokens: options.maxTokens ?? SKILL_DESCRIBE_MAX_TOKENS,
      signal: controller.signal,
    })
    let firstChunkSeen = false
    let receivedChars = 0
    for await (const chunk of stream) {
      if (options.onChunk) {
        controller.signal.throwIfAborted()
        options.onChunk(chunk)
      }
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
        if (!firstChunkSeen) {
          firstChunkSeen = true
          options.onEvent?.('first-delta')
        }
        receivedChars += chunk.text.length
        if (chunk.text.length > 0 && receivedChars % 200 < chunk.text.length) options.onEvent?.('progress', { chars: receivedChars })
        text += chunk.text
      } else if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
        // 推理流不进正文，但要计数并在日志里可见：推理耗尽预算正是「正文 0 字符」的头号原因。
        if (!firstChunkSeen) {
          firstChunkSeen = true
          options.onEvent?.('first-reasoning')
        }
        reasoningChars += chunk.text.length
      } else if (chunk?.type === 'block-end' && chunk.block !== undefined && chunk.block !== null && chunk.block.type === 'text' && typeof chunk.block.text === 'string') {
        // 个别适配器不发 text-delta，只在整块里给正文：先存着，流结束后正文仍为空时兜底。
        if (blockText === undefined) blockText = chunk.block.text
      } else if (chunk?.type === 'finish' && chunk.reason !== undefined && chunk.reason !== null) {
        finishKind = typeof chunk.reason === 'object' ? String(chunk.reason.kind ?? '') : String(chunk.reason)
        if (finishKind === '') finishKind = null
      }
    }
    if (text === '' && finishKind !== null) {
      options.onEvent?.(reasoningChars > 0 ? 'finish-reasoning-only' : 'finish-empty', { kind: finishKind, ...(reasoningChars > 0 ? { chars: reasoningChars } : {}) })
    }
    if (text === '' && typeof blockText === 'string' && blockText !== '') {
      options.onEvent?.('block-extract', { chars: blockText.length })
      text = blockText
    }
    if (text === '') {
      // 空输出给出带结束码的明确错误，不再落进误导性的 no-json-object。
      throw new Error('empty-output' + (finishKind !== null ? ':' + finishKind : ''))
    }
    return text
  } catch (error) {
    if (options.onChunk && controller.signal.aborted) throw controller.signal.reason
    throw error
  } finally {
    clearTimeout(timeoutHandle)
    if (waitTicker !== undefined) clearInterval(waitTicker)
    if (options.signal !== undefined) options.signal.removeEventListener('abort', onExternalAbort)
  }
}

// dsh-llm 的消息构造走 createUserMessage；此处只依赖其形状，避免拉起可选依赖。
function createSkillDescribeMessage(prompt) {
  return { role: 'user', content: [{ type: 'text', text: prompt }] }
}

async function describeSkillDraft(llm, entryName, rawContent, provider, model, onEvent, options = {}) {
  const prompt = 'Skill name: ' + entryName + '\n\nSkill file content:\n' + rawContent.slice(0, 16000)
  let lastError
  for (let attempt = 0; attempt < SKILL_DESCRIBE_ATTEMPTS; attempt += 1) {
    // 外部取消（批量取消 / Fiber 销毁）不重试：立即以稳定错误码出栈。
    if (options.signal?.aborted) throw new Error('batch-cancelled')
    try {
      onEvent?.('attempt', { n: attempt + 1, total: SKILL_DESCRIBE_ATTEMPTS, route: provider + '/' + model })
      // 重试时逐级放大输出预算：推理型模型可能耗尽配额却产不出正文。
      const text = await collectLlmText(llm, { provider, model, prompt, onEvent, maxTokens: SKILL_DESCRIBE_MAX_TOKENS * Math.pow(4, attempt), signal: options.signal, lang: options.lang })
      onEvent?.('received', { chars: text.length })
      const draft = extractSkillDraftJson(text)
      onEvent?.('parsed')
      return draft
    } catch (error) {
      if (options.signal?.aborted) throw new Error('batch-cancelled')
      const message = String((error && error.message) || error).slice(0, 120)
      onEvent?.(attempt < SKILL_DESCRIBE_ATTEMPTS - 1 ? 'failed-retry' : 'failed', { message })
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

/** 模型清单白名单：describe/批量运行时以此复核 provider/model 组合。 */
async function listSkillModels(llm, agentDefaultModel, inspector) {
  // 通道串行枚举期间若宿主发出模型/适配器更新事件，本轮的快照已过期：用代次标记结果，
  // 完成时由 inspector 丢弃，避免旧清单覆盖更新后的快照。
  const modelGeneration = typeof inspector?.begin === 'function' ? inspector.begin() : undefined
  const providers = typeof llm.listProviders === 'function' ? llm.listProviders() : []
  let complete = Array.isArray(providers) && providers.length > 0
  const models = []
  const seen = new Set()
  for (const provider of Array.isArray(providers) ? providers : []) {
    if (typeof provider?.id !== 'string') { complete = false; continue }
    let providerModels
    try {
      providerModels = await llm.listModels(provider.id)
    } catch (_) { complete = false; continue }
    if (!Array.isArray(providerModels)) complete = false
    for (const model of Array.isArray(providerModels) ? providerModels : []) {
      if (typeof model?.id !== 'string') { complete = false; continue }
      const key = provider.id + '\u0000' + model.id
      if (seen.has(key)) continue
      seen.add(key)
      models.push({ provider: provider.id, providerName: typeof provider.name === 'string' ? provider.name : provider.id, id: model.id, name: typeof model.name === 'string' ? model.name : model.id })
    }
  }
  let current
  try {
    const selection = agentDefaultModel?.currentSelection?.()
    if (typeof selection?.provider === 'string' && typeof selection?.model === 'string') current = { provider: selection.provider, model: selection.model }
  } catch (_) {}
  inspector?.observe(models, { complete, ...(modelGeneration !== undefined ? { generation: modelGeneration } : {}) })
  return { models, ...(current !== undefined ? { current } : {}) }
}

// 适配器私有 reasoning metadata → 可下发 JSON：efforts 只留 id/name/非空 description，去重保序；

export {
  SKILL_SOURCE_RANK,
  SKILL_DESCRIPTION_MAX_CHARS,
  SKILL_USAGE_MAX_CHARS,
  skillIdFor,
  bodyHashOf,
  locateSkillFrontmatter,
  parseSkillFrontmatterData,
  resolveSkillInvocationState,
  evaluateSkillFile,
  setSkillInvocationKey,
  fixLegacySkillInvocationKeys,
  scanSkillEntries,
  loadSkillsIndex,
  saveSkillsIndex,
  selectSkillBatchCandidates,
  publicSkillEntry,
  mutateSkillEntryById,
  normalizeSkillDescribeLang,
  sanitizeSkillDraftText,
  extractSkillDraftJson,
  describeSkillDraft,
  listSkillModels,
}

export function createSkillsRoutes(options = {}) {
  const {
    ctx,
    dshHome,
    name: logName = name,
    observeModels,
    rpcTechnicalFailure,
    skillFileCache: providedSkillFileCache,
    onDispose,
    listSkillModels: providedListSkillModels,
  } = options
  const skillFileCache = providedSkillFileCache ?? new Map()
  const skillsIndexRef = { current: loadSkillsIndex(dshHome) }
  const skillsBatchRef = { current: null }
  const describeJobs = new Map()
  const makeDescribeJobLogger = (jobKey) => {
    if (!describeJobs.has(jobKey) && describeJobs.size >= 20) describeJobs.delete(describeJobs.keys().next().value)
    const job = { logs: [] }
    job.push = (code, params = {}) => {
      job.logs.push({ at: Date.now(), code, params })
      if (job.logs.length > 60) job.logs.shift()
    }
    describeJobs.set(jobKey, job)
    return job
  }
  let skillsIndexWrites = Promise.resolve()
  const serializeSkillsIndexWrite = (work) => {
    const result = skillsIndexWrites.then(async () => {
      const current = { ...(await skillsIndexRef.current) }
      const outcome = await work(current)
      if (outcome?.save === false) return outcome?.value
      await saveSkillsIndex(dshHome, current)
      skillsIndexRef.current = Promise.resolve(current)
      return outcome?.value
    })
    skillsIndexWrites = result.then(() => undefined, () => undefined)
    return result
  }
  const skillsActiveControllers = new Set()
  const registerSkillCall = () => {
    const call = new AbortController()
    skillsActiveControllers.add(call)
    return {
      signal: call.signal,
      abort: (reason) => call.abort(reason),
      done: () => skillsActiveControllers.delete(call),
    }
  }
  const resolveSkillModels = providedListSkillModels
    ?? (typeof observeModels === 'function' ? observeModels(listSkillModels) : listSkillModels)
  ctx.effect?.(() => () => {
    if (skillsBatchRef.current !== null) skillsBatchRef.current.aborted = true
    for (const call of skillsActiveControllers) {
      try { call.abort(new Error('batch-cancelled')) } catch (_) {}
    }
    skillsActiveControllers.clear()
    onDispose?.()
    skillFileCache.clear()
  }, 'dsh-service skills batch teardown')

  // 仅批量循环持有的调用句柄：取消批量只能中断自己的 signal，单项生成保持独立。
  let activeBatchCall = null
  // 开关和旧键修复共用队列，重扫、读、改、替换均在同一临界区内。
  let edits = Promise.resolve()
  const editSkill = (...args) => {
    const current = edits.then(() => mutateSkillEntryById(...args))
    edits = current.then(() => undefined, () => undefined)
    return current
  }
  return {
    'skills-list': { feature: 'skillManager', handle: async (payload, rpcEndpoint) => {
      try {
        const index = await skillsIndexRef.current
        const { roots, entries } = await scanSkillEntries(ctx, dshHome, skillFileCache)
        return {
          ok: true,
          value: {
            roots: roots.map(({ source, dir, writable }) => ({ source, dir, writable })),
            entries: entries.map((entry) => publicSkillEntry(entry, index)),
            llmAvailable: ctx.get('llm') !== undefined,
          },
        }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'skills-models': { feature: 'skillManager', handle: async (payload, rpcEndpoint) => {
      const llm = ctx.get('llm')
      if (llm === undefined || typeof llm.stream !== 'function') return { ok: false, error: 'llm-unavailable' }
      try {
        return { ok: true, value: await resolveSkillModels(llm, ctx.get('agentDefaultModel')) }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'skills-toggle': { feature: 'skillManager', audit: true, handle: async (payload, rpcEndpoint) => {
      const field = payload?.field === 'model' || payload?.field === 'user' ? payload.field : null
      if (field === null) return { ok: false, error: 'invalid-field' }
      if (typeof payload?.enable !== 'boolean') return { ok: false, error: 'invalid-enable' }
      try {
        const index = await skillsIndexRef.current
        const outcome = await editSkill(ctx, dshHome, index, payload?.id, false, (raw) => ({ text: setSkillInvocationKey(raw, field, payload.enable) }), skillFileCache)
        if (!outcome.ok) return { ok: false, error: outcome.error, ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}) }
        return { ok: true, value: { entry: outcome.entry } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'skills-fix-keys': { feature: 'skillManager', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        const index = await skillsIndexRef.current
        const outcome = await editSkill(ctx, dshHome, index, payload?.id, true, (raw) => {
          const fixed = fixLegacySkillInvocationKeys(raw)
          return { text: fixed.text }
        }, skillFileCache)
        if (!outcome.ok) return { ok: false, error: outcome.error, ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}) }
        return { ok: true, value: { entry: outcome.entry } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'skills-describe': { feature: 'skillManager', handle: async (payload, rpcEndpoint) => {
      const llm = ctx.get('llm')
      if (llm === undefined || typeof llm.stream !== 'function') return { ok: false, error: 'llm-unavailable' }
      const provider = typeof payload?.provider === 'string' ? payload.provider : ''
      const model = typeof payload?.model === 'string' ? payload.model : ''
      if (provider === '' || model === '') return { ok: false, error: 'invalid-model-route' }
      try {
        // provider/model 必须命中白名单；条目必须能被签名 ID 重新定位。
        const whitelist = await resolveSkillModels(llm, ctx.get('agentDefaultModel'))
        if (!whitelist.models.some((item) => item.provider === provider && item.id === model)) return { ok: false, error: 'invalid-model-route' }
        const index = await skillsIndexRef.current
        const { entries } = await scanSkillEntries(ctx, dshHome, skillFileCache)
        const entry = entries.find((candidate) => candidate.id === payload?.id)
        if (entry === undefined) return { ok: false, error: 'unknown-skill' }
        if (entry.invalid !== undefined) return { ok: false, error: 'invalid-skill', detail: entry.invalid }
        const raw = await readFile(entry.path, 'utf8')
        const job = makeDescribeJobLogger(entry.id)
        job.push('located', { name: entry.name ?? '', chars: raw.length })
        // 注册进活动调用表：Fiber 销毁时立即中断，不再僵尸到 90s 超时。
        const call = registerSkillCall()
        try {
          const draft = await describeSkillDraft(llm, entry.name ?? '', raw, provider, model, (code, params) => job.push(code, params), { signal: call.signal, lang: normalizeSkillDescribeLang(payload?.lang) })
          return { ok: true, value: { draft } }
        } finally {
          call.done()
        }
      } catch (error) {
        return rpcTechnicalFailure(error, error?.message === 'describe-timeout' ? { detail: 'timeout' } : {})
      }

    } },
    'skills-describe-log': { feature: 'skillManager', handle: async (payload, rpcEndpoint) => {
      const job = describeJobs.get(typeof payload?.id === 'string' ? payload.id : '')
      return { ok: true, value: { logs: job ? [...job.logs] : [] } }

    } },
    'skills-note-save': { feature: 'skillManager', audit: true, handle: async (payload, rpcEndpoint) => {
      const description = sanitizeSkillDraftText(payload?.patch?.description, SKILL_DESCRIPTION_MAX_CHARS)
      const usage = sanitizeSkillDraftText(payload?.patch?.usage ?? '', SKILL_USAGE_MAX_CHARS)
      if (description === '') return { ok: false, error: 'invalid-description' }
      try {
        // 注释只进插件侧车索引，绝不写回技能文件；因此不要求条目可写，只要求能被签名 ID 定位。
        const { entries } = await scanSkillEntries(ctx, dshHome, skillFileCache)
        const entry = entries.find((candidate) => candidate.id === payload?.id)
        if (entry === undefined) return { ok: false, error: 'unknown-skill' }
        const index = await serializeSkillsIndexWrite((current) => {
          current[entry.path] = {
            bodyHash: entry.bodyHash,
            note: { description, usage },
            ...(typeof payload?.model === 'string' ? { model: payload.model.slice(0, 120) } : {}),
            at: Date.now(),
          }
          return { value: current }
        })
        return { ok: true, value: { entry: publicSkillEntry({ ...entry }, index) } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'skills-note-clear': { feature: 'skillManager', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        const { entries } = await scanSkillEntries(ctx, dshHome, skillFileCache)
        const entry = entries.find((candidate) => candidate.id === payload?.id)
        if (entry === undefined) return { ok: false, error: 'unknown-skill' }
        const index = await serializeSkillsIndexWrite((current) => {
          delete current[entry.path]
          return { value: current }
        })
        return { ok: true, value: { entry: publicSkillEntry(entry, index) } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'skills-batch-plan': { feature: 'skillManager', audit: true, handle: async (payload, rpcEndpoint) => {
      // 覆盖竞态守卫：运行中生成新计划会让在途循环错位到新清单，直接拒绝。
      if (skillsBatchRef.current !== null && (skillsBatchRef.current.running || skillsBatchRef.current.phase === 'running')) return { ok: false, error: 'batch-already-running' }
      const provider = typeof payload?.provider === 'string' ? payload.provider : ''
      const model = typeof payload?.model === 'string' ? payload.model : ''
      if (provider === '' || model === '') return { ok: false, error: 'invalid-model-route' }
      try {
        // 与单条 describe 同款白名单：批量路由必须命中 skills-models 清单。
        const llm = ctx.get('llm')
        if (llm === undefined || typeof llm.stream !== 'function') return { ok: false, error: 'llm-unavailable' }
        const whitelist = await resolveSkillModels(llm, ctx.get('agentDefaultModel'))
        if (!whitelist.models.some((item) => item.provider === provider && item.id === model)) return { ok: false, error: 'invalid-model-route' }
        const index = await skillsIndexRef.current
        const { entries } = await scanSkillEntries(ctx, dshHome, skillFileCache)
        // 清单扫描期间另一页面可能已启动旧计划；提交新计划前再次核对。
        if (activeBatchCall !== null) return { ok: false, error: 'batch-already-running' }
        const { candidates, annotated, skipped } = selectSkillBatchCandidates(entries, index)
        const planId = randomUUID()
        // 已注释条目也进计划（单列待客户端确认），体积估算含两者——确认后整批运行。
        const planIds = new Set([...candidates, ...annotated].map((candidate) => candidate.id))
        // 计划绑定每个条目的路径、文件身份与全文摘要：运行前/发送前据此核验，防止
        // 排队期间分支切换或同步写入把计划外的内容送给模型。指纹只留在宿主内存。
        const fingerprints = new Map()
        for (const entry of entries) {
          if (!planIds.has(entry.id)) continue
          fingerprints.set(entry.id, Object.freeze({ id: entry.id, path: entry.path, contentHash: entry.contentHash, dev: entry.dev, ino: entry.ino }))
        }
        skillsBatchRef.current = { phase: 'planned', planId, provider, model, candidates, annotated, items: candidates, fingerprints, total: candidates.length + annotated.length, done: 0, failures: [], aborted: false, running: false, current: null, logs: [], estBytes: entries.filter((entry) => planIds.has(entry.id)).reduce((sum, entry) => sum + (entry.bytes ?? 0), 0) }
        return { ok: true, value: { planId, candidates, annotated, skipped, estBytes: skillsBatchRef.current.estBytes } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'skills-batch-run': { feature: 'skillManager', audit: true, handle: async (payload, rpcEndpoint) => {
      if (skillsBatchRef.current === null || skillsBatchRef.current.planId !== payload?.planId) return { ok: false, error: 'unknown-batch-plan' }
      if (skillsBatchRef.current.running || skillsBatchRef.current.phase === 'done' || skillsBatchRef.current.phase === 'cancelled') return { ok: false, error: 'batch-already-' + (skillsBatchRef.current.running ? 'running' : skillsBatchRef.current.phase) }
      // 已注释条目的强制覆盖确认闸：计划含已注释条目时，客户端必须显式确认
      // （forceAnnotated: true）才允许启动——注释过不等于永远不能再次补全，但覆盖旧注释要有确认。
      const planAnnotated = Array.isArray(skillsBatchRef.current.annotated) ? skillsBatchRef.current.annotated : []
      if (planAnnotated.length > 0 && payload?.forceAnnotated !== true) return { ok: false, error: 'annotated-confirm-required' }
      // 确认后新注释覆盖旧注释：候选 + 已注释合并成一个运行清单，进度口径随之更新。
      skillsBatchRef.current.items = [...(skillsBatchRef.current.candidates ?? []), ...planAnnotated]
      skillsBatchRef.current.total = skillsBatchRef.current.items.length
      skillsBatchRef.current.phase = 'running'
      skillsBatchRef.current.running = true
      // 补全语言在 run 时刻定格（而非 plan 时刻）：计划确认前切换界面语言，按新语言补全。
      skillsBatchRef.current.lang = normalizeSkillDescribeLang(payload?.lang)
      // 批量级 AbortController：取消/销毁时立即中断在途 LLM 调用（不只等当前条目自然结束）。
      const batchCall = registerSkillCall()
      activeBatchCall = batchCall
      // 有意不 await：批量在后台顺序执行，客户端轮询 skills-batch-status 取进度。
      void (async () => {
        // 扫描一次建立 id→条目映射；逐条只重读目标文件校验新鲜度，不再每条全量重扫五类根。
        let byId = new Map()
        try {
          const { entries } = await scanSkillEntries(ctx, dshHome, skillFileCache)
          byId = new Map(entries.map((entry) => [entry.id, entry]))
        } catch (_) {}
        for (let cursor = 0; cursor < skillsBatchRef.current.items.length; cursor += 1) {
          const item = skillsBatchRef.current.items[cursor]
          if (skillsBatchRef.current.aborted) break
          skillsBatchRef.current.current = item.name
          const batchLog = (code, params = {}) => {
            skillsBatchRef.current.logs.push({ at: Date.now(), name: item.name, code, params })
            if (skillsBatchRef.current.logs.length > 120) skillsBatchRef.current.logs.shift()
          }
          batchLog('item-start')
          try {
            const llm = ctx.get('llm')
            if (llm === undefined) throw new Error('llm-unavailable')
            const entry = byId.get(item.id)
            if (entry === undefined || entry.invalid !== undefined) throw new Error('entry-changed')
            const planned = skillsBatchRef.current.fingerprints?.get(item.id)
            if (planned === undefined || planned.path !== entry.path) throw new Error('entry-changed')
            const raw = await readPlannedSkillFile(planned)
            const evaluated = evaluateSkillFile(raw)
            if (evaluated.invalid !== undefined) throw new Error('entry-changed')
            const located = locateSkillFrontmatter(raw)
            const draft = await describeSkillDraft(llm, entry.name ?? '', raw, skillsBatchRef.current.provider, skillsBatchRef.current.model, batchLog, { signal: batchCall.signal, lang: skillsBatchRef.current.lang })
            // 注释只进侧车索引：文件零改动，正文哈希取当前内容（正文再变更即自动回到待补全）。
            await serializeSkillsIndexWrite((current) => {
              current[entry.path] = { bodyHash: bodyHashOf(raw, located?.bodyStart ?? 0), note: { description: draft.description, usage: draft.usage }, model: skillsBatchRef.current.provider + '/' + skillsBatchRef.current.model, at: Date.now() }
              return {}
            })
            skillsBatchRef.current.done += 1
          } catch (error) {
            // 取消导致的失败不是条目失败：直接跳出，由循环外的 phase 落定。
            if (skillsBatchRef.current.aborted || batchCall.signal.aborted) break
            skillsBatchRef.current.failures.push({ name: item.name, reason: String(error?.message || error).slice(0, 160) })
          } finally {
            skillsBatchRef.current.current = null
          }
        }
        batchCall.done()
        if (activeBatchCall === batchCall) activeBatchCall = null
        skillsBatchRef.current.phase = skillsBatchRef.current.aborted || batchCall.signal.aborted ? 'cancelled' : 'done'
        skillsBatchRef.current.running = false
      })()
      return { ok: true, value: { started: true, total: skillsBatchRef.current.total } }

    } },
    'skills-batch-status': { feature: 'skillManager', handle: async (payload, rpcEndpoint) => {
      if (skillsBatchRef.current === null) return { ok: true, value: { phase: 'idle', total: 0, done: 0, failures: [] } }
      return {
        ok: true,
        value: {
          phase: skillsBatchRef.current.phase,
          total: skillsBatchRef.current.total,
          done: skillsBatchRef.current.done,
          failures: [...skillsBatchRef.current.failures],
          current: skillsBatchRef.current.current,
          estBytes: skillsBatchRef.current.estBytes,
          logs: skillsBatchRef.current.logs.slice(-30),
        },
      }

    } },
    'skills-batch-cancel': { feature: 'skillManager', audit: true, handle: async (payload, rpcEndpoint) => {
      if (skillsBatchRef.current !== null) skillsBatchRef.current.aborted = true
      // 立即中断在途批量 LLM 调用，但不波及同一时间的单项生成（卸载时仍由宿主统一中断全部）。
      if (activeBatchCall !== null) activeBatchCall.abort(new Error('batch-cancelled'))
      return { ok: true, value: { phase: skillsBatchRef.current?.phase ?? 'idle' } }

    } },
  }
}
