// 会话管理（sessions）深模块：收口会话目录列表、标题/体积/详情缓存、全文搜索、
// 归档/删除两段式计划与 RPC 路由；对外暴露内核函数与精简路由工厂（同时保留测试覆写入参）。

import { randomUUID } from 'node:crypto'
import { readFile, readdir, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { writeJsonAtomic } from './host-fs.js'

// 已删除会话的插件侧记录（官方无删除 API）：删除 = 删会话目录 + 记此清单，
// 供「已删除」筛选展示与归档视图过滤死条目；不存内容、不可恢复。
const SESSIONS_DELETED_VERSION = 1
const SESSIONS_DELETED_FILE = 'dsh-service-sessions-deleted.json'
const SESSIONS_VIEW_PAGE_SIZE = 100
// v0.37 搜索命中窗口：center 模式围绕命中 seq 前后各取 N 条（直接切片已缓存快照，不另 readEvent）。
const SESSIONS_VIEW_CONTEXT = 15
const SESSIONS_SEARCH_PER_SESSION_LIMIT = 5
const SESSIONS_SEARCH_TOTAL_LIMIT = 50
const SESSIONS_SEARCH_INDEX_LIMIT = 20
const SESSIONS_DELETE_PLAN_TTL_MS = 5 * 60 * 1000
// sessions-bytes 宿主缓存（v0.36 懒加载：去掉「—」占位、行体积按需拉取）：apply() 状态，
// 宿主不重启就在，浏览器刷新/面板重开直接命中不重扫。
const SESSIONS_BYTES_TTL_MS = 5 * 60 * 1000
const SESSIONS_BYTES_MAX_IDS = 200
const SESSIONS_BYTES_MAX_ENTRIES = 1000
// 详情快照缓存（v0.36 查看渲染优化）：live 会话 30s 后重读保新鲜，冷会话长期复用至槽位失效/删除。
const SESSIONS_VIEW_LIVE_TTL_MS = 30 * 1000
// 会话标题缓存（v1.1.3 列表加载优化）：0.1.2-alpha.3 的 readTitleSnapshots 经 SessionCorpus.
// projectMany → persistence.inspect 对每个冷会话全量解析整份 JSONL 日志且零官方缓存——会话一多，
// 每次 sessions-list 都是整库日志重读，远贵于体积 stat。标题按 revision（stat 指纹，跨重启稳定）
// 键控缓存：冷会话文件不变标题不变，只对新增/revision 变更/live 超时条目重读；缓存持久化到
// DSH_HOME（仅标题+revision，不含内容），宿主重启后首个列表加载同样命中。
const SESSIONS_TITLE_FILE = 'dsh-service-session-titles.json'
const SESSIONS_TITLE_VERSION = 1
const SESSIONS_TITLE_MAX_ENTRIES = 2000
const SESSIONS_TITLE_LIVE_TTL_MS = 30 * 1000
const SESSIONS_TITLE_COLD_TTL_MS = 5 * 60 * 1000
// 详情里视为「工具消息」的事件类型前缀（官方 0.1.5 装机包 SessionEventMap 核实：tool/call、
// tool/result、tool/ptc-dispatch、tool/ptc-dispatch-start 全落在 tool/ 命名空间）——按前缀归类，
// 官方日后新增工具事件类型无需改表。另有「通篇只有工具调用的 assistant/message」同归此类，
// 判定见 assistantMessageCarriesOnlyToolCalls。
const SESSION_TOOL_TYPE_PREFIX = 'tool/'

// 详情/检索里视为「机制性噪声」的事件类型：折叠展示计数，用户可展开。
const SESSION_NOISE_TYPES = new Set([
  'turn/start', 'step/start', 'step/end', 'assistant/chunk', 'request/header',
  'token/meter', 'compaction', 'session/created', 'goal/status',
  // 0.1.5 会话格式 V3：系统提示词入史为 system/message 事件——内容在 data.message.content
  // 里、sessionEventText 白名单外（渲染为空文本），详情页会出空白卡，归入噪声直接隐藏。
  'system/message',
])

function persistenceListSnapshots(persistence) {
  // 两个方法在 0.1.1-rc.2 ~ 0.1.2-rc.1 上**同时在位且语义不同**：listSnapshots() 给
  // {header, revision}，list() 只给裸 header（当时 list 的契约就是「只列 metadata」）。
  // 先探测 list() 会拿到裸 header，消费方读 record.header.id 即 undefined.id 抛错——
  // 旧宿主上表现为模型统计永远建不起索引（其余功能不依赖这个形状，故只有统计坏掉）。
  // 0.1.3-alpha.2 起反过来：listSnapshots 移除，list() 的返回值升级成
  // {header, revision, sizeBytes}。故按「语义正确者优先」探测，与版本号无关。
  if (typeof persistence.listSnapshots === 'function') return persistence.listSnapshots()
  return persistence.list()
}

// Cordis 可以为同一个服务返回不同的代理。只解包比较身份，调用仍走代理保留上下文。
const cordisOriginal = Symbol.for('cordis.original')
const serviceIdentity = (service) => service?.[cordisOriginal] ?? service

function deletionMode(ctx, persistence) {
  if (ctx.get('workspaceRegistry')?.canDeleteSessions === false) return null
  if (!persistence) return null
  if (persistence.capabilities === undefined && persistence.reserveDeletion === undefined) {
    // 仅保留旧宿主的目录删除路径；新版后端未实现契约时不能退回 rm。
    return ctx.get('workspaceRegistry')?.environments == null ? 'legacy' : null
  }
  if (typeof persistence.capabilities !== 'function' || persistence.capabilities()?.delete !== true) return null
  if (typeof ctx.get('workspaceRegistry')?.deleteSession === 'function') return 'registry'
  return typeof persistence.reserveDeletion === 'function' ? 'reserved' : null
}

// 0.4.0-alpha.2 起会级联删除 subagent/side，插件确认框仅覆盖单项，不得隐式扩展。
async function checkSingleDeletion(ctx, ids) {
  const query = ctx.get('sessionQuery')
  if (typeof query?.listSessions !== 'function') return 'delete-failed'
  const records = await query.listSessions()
  if (!Array.isArray(records)) return 'delete-failed'
  const selected = new Set(ids)
  const seen = new Set()
  for (const { header, live } of records) {
    if (!header?.id) return 'delete-failed'
    if (selected.has(header.parentSession) && ['side', 'subagent'].includes(header.origin)) return 'delete-linked'
    if (!selected.has(header.id)) continue
    if (live) return 'live-session-rejected'
    if (header.origin === 'subagent' && header.parentSession) return 'delete-linked'
    seen.add(header.id)
  }
  return seen.size === selected.size ? null : 'session-not-found'
}
const ARCHIVE_FAILURE_CODES = new Set(['archive-preview-unavailable', 'session-not-found', 'live-session-rejected', 'archive-plan-stale'])

export function sessionOperationState({ id, record, archived, isLive }) {
  return {
    live: record?.live === true || isLive === true,
    archived: archived instanceof Set ? archived.has(id) : Array.isArray(archived) && archived.includes(id),
  }
}

class SessionOperationRejected extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

function createEmptyDeletedSessions() {
  return { version: SESSIONS_DELETED_VERSION, items: [] }
}

async function loadDeletedSessions(dshHome, strict = false) {
  try {
    const parsed = JSON.parse(await readFile(join(dshHome, SESSIONS_DELETED_FILE), 'utf8'))
    if (parsed?.version !== SESSIONS_DELETED_VERSION || !Array.isArray(parsed.items)) throw new Error('invalid-deletion-history')
    const items = parsed.items.filter((item) => item && typeof item.id === 'string')
    if (strict && items.length !== parsed.items.length) throw new Error('invalid-deletion-history')
    return { version: SESSIONS_DELETED_VERSION, items }
  } catch (error) {
    if (strict && error.code !== 'ENOENT') throw error
    return createEmptyDeletedSessions()
  }
}

async function saveDeletedSessions(dshHome, data) {
  await writeJsonAtomic(join(dshHome, SESSIONS_DELETED_FILE), data)
}

// 标题缓存磁盘持久化：{version, items: {id: {title, revision?, live}}}——只存标题与指纹，
// 不含任何会话内容；损坏/版本不符整体丢弃（回退全量拉取，宁慢勿错）。at 不落盘：
// 加载后按 0 处理，revision 对不上或缺失时自然判定过期重读。
async function loadSessionTitles(dshHome) {
  try {
    const parsed = JSON.parse(await readFile(join(dshHome, SESSIONS_TITLE_FILE), 'utf8'))
    if (parsed?.version !== SESSIONS_TITLE_VERSION || typeof parsed.items !== 'object' || parsed.items === null) return new Map()
    const entries = new Map()
    for (const [id, entry] of Object.entries(parsed.items)) {
      if (typeof id !== 'string' || id === '') continue
      if (typeof entry?.title !== 'string' || typeof entry.revision !== 'string') continue
      entries.set(id, { title: entry.title, revision: entry.revision, live: entry.live === true, at: 0 })
    }
    return entries
  } catch (_) {
    return new Map()
  }
}

async function saveSessionTitles(dshHome, cache) {
  const items = {}
  for (const [id, entry] of cache) {
    if (typeof entry?.title !== 'string') continue
    items[id] = { title: entry.title, ...(typeof entry.revision === 'string' ? { revision: entry.revision } : {}), live: entry.live === true }
  }
  await writeJsonAtomic(join(dshHome, SESSIONS_TITLE_FILE), { version: SESSIONS_TITLE_VERSION, items })
}

/**
 * assistant/message 是否「通篇只有工具调用」——含 tool-call 块、且没有任何非空文本块。
 * 官方 agent-loop 把工具调用写进 assistant/message 的 content（append 后才发 tool/call + tool/result），
 * 真实长会话里这类消息占绝大多数（52k 事件样本：873 条 assistant/message，其中 526 条通篇工具调用），
 * 详情页逐条铺开就是「工具相关消息」的主噪音源，故与 tool/* 事件同归折叠块。
 */
function assistantMessageCarriesOnlyToolCalls(event) {
  const content = event?.data?.message?.content
  if (!Array.isArray(content)) return false
  let hasToolCall = false
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    if (block.type === 'tool-call') { hasToolCall = true; continue }
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') return false
  }
  return hasToolCall
}

/** 详情列表的事件归类：'noise'（机制性系统事件）/ 'tool'（工具消息）/ undefined（原样渲染）。 */
function sessionEventCollapseKind(event) {
  const type = event?.type
  if (typeof type !== 'string') return undefined
  if (SESSION_NOISE_TYPES.has(type)) return 'noise'
  if (type.startsWith(SESSION_TOOL_TYPE_PREFIX)) return 'tool'
  if (type === 'assistant/message' && assistantMessageCarriesOnlyToolCalls(event)) return 'tool'
  return undefined
}

/**
 * 单个会话的事件文本（官方 extractSessionEventText 语义，不依赖官方内部包）。
 * **一处有意偏离官方**（v1.6.x 用户点名「tool 相关的消息默认折叠」）：既有文本又有工具调用的
 * assistant/message，正文只留文本——工具调用的 name/arguments 由紧随其后的 tool/call 事件
 * （同一份内容）承载，展开工具消息折叠块即可看到，界面整体不丢信息；通篇只有工具调用的
 * assistant/message 本身就在折叠块里，保留原文，展开后仍见当时的参数。
 */
function sessionEventText(event) {
  if (typeof event !== 'object' || event === null) return ''
  const data = event.data
  if (typeof data !== 'object' || data === null) return ''
  const joinText = (parts) => parts
    .filter((part) => typeof part === 'string')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('\n')
  const blockText = (block) => {
    if (typeof block !== 'object' || block === null) return []
    switch (block.type) {
      case 'text': return typeof block.text === 'string' ? [block.text] : []
      case 'tool-call': return [block.name, block.arguments]
      case 'tool-result': return Array.isArray(block.content) ? block.content.flatMap(blockText) : []
      case 'reasoning':
      case 'image':
      default: return []
    }
  }
  const contentText = (content, options) => joinText(Array.isArray(content)
    ? content.flatMap((block) => (options?.skipToolCalls === true && block?.type === 'tool-call' ? [] : blockText(block)))
    : [])
  const turnEndText = (reason) => {
    switch (reason?.kind) {
      case 'error': return joinText(['error', reason.error?.message])
      case 'aborted': return 'aborted'
      case 'max-tokens':
      case 'interrupted': return reason.kind
      case 'completed':
      default: return ''
    }
  }
  switch (event.type) {
    case 'user/message': return contentText(data.content)
    case 'assistant/message': return contentText(data.message?.content, { skipToolCalls: !assistantMessageCarriesOnlyToolCalls(event) })
    case 'tool/call': return joinText([data.name, data.arguments])
    case 'tool/result': return joinText([contentText(data.message?.content), data.error?.name, data.error?.code])
    case 'todo/write': return joinText(Array.isArray(data.todos) ? data.todos.flatMap((todo) => [todo.status, todo.content]) : [])
    case 'turn/end': return turnEndText(data.reason)
    default: return ''
  }
}

/** 会话目录大小（字节）；会话档案或定位缺失时返回 null。 */
async function sessionDirectoryBytes(ctx, header) {
  try {
    const sessionPersistence = ctx.get('sessionPersistence')
    const location = sessionPersistence?.locate?.(header)
    const dir = typeof location?.path === 'string' ? dirname(location.path) : undefined
    if (dir === undefined) return null
    let total = 0
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) continue
      try {
        const info = await stat(join(dir, entry.name))
        total += info.isFile() ? info.size : 0
      } catch (_) {}
    }
    return total
  } catch (_) {
    return null
  }
}

// 标题相关 revision 键：0.1.7-alpha.1 起，历史（迁移代际）会话的 revision 是
// `${fileRevision}:${corpusHash}` —— fileRevision 自身恰为 5 段（dev:ino:size:mtimeNs:ctimeNs），
// corpusHash 是**全语料**摘要（官方 historicalCorpusRevision 遍历所有会话文件 stat 求和）。
// 后果：任一会话有一次追加，全部历史会话的 revision 立刻变化。
// 标题只由本会话自己的事件折叠而来，语料摘要与标题无关，故比较时剥掉尾部的语料段；
// 本会话文件一变（身份 5 段变化）仍然立刻失效。官方同样按「生命周期身份」而非 revision
// 绑定投影缓存（SessionProjectionCache#cachedPredecessorTitle 用 lifecycleIdentityOf），
// 这里的收窄与之一致。格式不符（段数 ≤5 或非 6 段）时原样返回，不猜结构。
function titleRevisionKey(revision) {
  if (typeof revision !== 'string') return revision
  const segments = revision.split(':')
  if (segments.length !== 6) return revision
  return segments.slice(0, 5).join(':')
}

// 标题缓存条目是否仍新鲜：有 revision 源（sessionPersistence.listSnapshots 可用）时按指纹
// 精确判定——文件没变标题就不变，冷会话永久命中；快照清单里缺席的 id（纯内存 live 会话）
// 及 revision 源不可用时按 TTL 兜底。宁重读不展示旧标题。
// 比较用 titleRevisionKey 归一的键：0.1.5~0.1.6 的 5 段 revision 原样，0.1.7 的 6 段剥掉
// 全局语料摘要（已落盘的旧条目含 6 段原值，归一后同样命中，无需清缓存）。
function sessionTitleFresh(entry, record, revisions, now) {
  if (entry === undefined) return false
  if (revisions !== null) {
    const revision = revisions.get(record.header.id)
    if (revision !== undefined) return titleRevisionKey(entry.revision) === titleRevisionKey(revision)
    return now - entry.at < SESSIONS_TITLE_LIVE_TTL_MS
  }
  const ttl = record.live === true ? SESSIONS_TITLE_LIVE_TTL_MS : SESSIONS_TITLE_COLD_TTL_MS
  return now - entry.at < ttl
}

// 会话管理列表：live + 冷会话合并，标注归档/已删除，补标题。列表不携带体积——
// 体积走 sessions-bytes 懒加载（v0.36：全量下发意味着打开/切换就要逐个 readdir+stat）。
// v1.1.3：readTitleSnapshots 对每个冷会话全量解析整份日志（官方零缓存），改为 revision
// 键控缓存——列表加载只对新增/变更条目重读，重复加载/面板重开零整库扫描；listing 与
// 已删除清单并行获取。
async function listSessionsForManage(ctx, dshHome, scope = 'all', titleCache = null) {
  const sessionQuery = ctx.get('sessionQuery')
  const workspaceRegistry = ctx.get('workspaceRegistry')
  const canUnarchive = workspaceRegistry !== undefined && typeof workspaceRegistry.unarchiveSession === 'function'
  const available = sessionQuery !== undefined && typeof sessionQuery.listSessions === 'function'
  if (!available) {
    return { available: false, items: [], archivedIds: [], deleted: [], canUnarchive: false }
  }
  if (scope === 'deleted') {
    return { available: true, items: [], archivedIds: [], deleted: (await loadDeletedSessions(dshHome)).items, canUnarchive }
  }
  const now = Date.now()
  // revision 源：缓存启用时尽早并行拉取（一次 header-only 目录遍历 + 每会话一次 stat，
  // 与 listSessions 内部同量级）；不可用/失败回落 null → TTL 兜底。
  const sessionPersistence = titleCache !== null ? ctx.get('sessionPersistence') : undefined
  const revisionsPromise = sessionPersistence !== undefined && (typeof sessionPersistence.listSnapshots === 'function' || typeof sessionPersistence.list === 'function')
    ? persistenceListSnapshots(sessionPersistence).then((snapshots) => {
      const revisions = new Map()
      for (const snapshot of Array.isArray(snapshots) ? snapshots : []) {
        if (typeof snapshot?.header?.id === 'string' && typeof snapshot.revision === 'string') revisions.set(snapshot.header.id, snapshot.revision)
      }
      return revisions
    }).catch(() => null)
    : Promise.resolve(null)
  const [records, deletedSnapshot] = await Promise.all([
    sessionQuery.listSessions(),
    loadDeletedSessions(dshHome),
  ])
  const deleted = deletedSnapshot.items
  const revisions = await revisionsPromise
  const archivedIds = workspaceRegistry !== undefined && Array.isArray(workspaceRegistry.archivedSessionIds)
    ? [...workspaceRegistry.archivedSessionIds]
    : []
  const archivedSet = new Set(archivedIds)
  const deletedSet = new Set(deleted.map((item) => item.id))
  // scope=archived 只保留归档条目（含 live 会话被归档的情况）；此时仍需标题。
  const recordsInScope = scope === 'archived'
    ? records.filter((record) => archivedSet.has(record.header.id))
    : records
  // 标题折叠（缓存优先）：只重读新增/revision 变更/live 超时的条目；fulfilled 才入缓存
  //（rejected 留空且不缓存，下次自动重试）。缓存条目按插入序 LRU 式淘汰封顶。
  const staleRecords = []
  if (titleCache !== null) {
    for (const record of recordsInScope) {
      if (deletedSet.has(record.header.id)) continue
      if (!sessionTitleFresh(titleCache.get(record.header.id), record, revisions, now)) staleRecords.push(record)
    }
  } else {
    for (const record of recordsInScope) {
      if (!deletedSet.has(record.header.id)) staleRecords.push(record)
    }
  }
  const titles = new Map()
  if (typeof sessionQuery.readTitleSnapshots === 'function' && staleRecords.length > 0) {
    const observed = await sessionQuery.readTitleSnapshots(staleRecords.map((record) => record.header.id))
    for (const entry of observed) {
      if (entry?.sessionId !== undefined && entry?.status === 'fulfilled' && entry.value?.title?.title !== undefined) {
        titles.set(entry.sessionId, entry.value.title.title)
      }
    }
    if (titleCache !== null) {
      const recordById = new Map(staleRecords.map((record) => [record.header.id, record]))
      for (const [id, title] of titles) {
        const record = recordById.get(id)
        if (record === undefined) continue
        titleCache.set(id, { title, revision: revisions !== null ? revisions.get(id) : undefined, at: now, live: record.live === true })
      }
      while (titleCache.size > SESSIONS_TITLE_MAX_ENTRIES) {
        const oldest = titleCache.keys().next().value
        if (oldest === undefined) break
        titleCache.delete(oldest)
      }
      // 落盘随 RPC 收敛（不留在 Fiber 外）：仅本次确实重读过标题才写，原子替换 0600。
      if (titles.size > 0) {
        try { await saveSessionTitles(dshHome, titleCache) } catch (_) {}
      }
    }
  }
  const items = []
  for (const record of recordsInScope) {
    const id = record.header.id
    if (deletedSet.has(id)) continue
    // 子代理识别（官方 SessionHeader 字段）：origin='subagent' 是官方产品分类
    // （dsh-subagent 创建时写入，官方自身也按此圈定）；delegationDepth>0 兜底
    // 老日志缺 origin 的子代理；parentSession 只是 fork 血统（普通 fork 也写），不作判据。
    const subagent = record.header.origin === 'subagent'
      || (typeof record.header.delegationDepth === 'number' && record.header.delegationDepth > 0)
    items.push({
      id,
      title: titles.get(id) ?? (titleCache !== null ? titleCache.get(id)?.title : undefined) ?? '',
      cwd: record.header.cwd ?? null,
      createdAt: record.header.createdAt ?? 0,
      live: record.live === true,
      persisted: record.persisted === true,
      archived: archivedSet.has(id),
      subagent,
    })
  }
  items.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
  return { available: true, items, archivedIds, deleted, canUnarchive }
}

// 批量取会话体积（sessions-bytes 用）：命中缓存秒回、不碰磁盘；未命中再做一次
// listSessions 定位 + 目标目录 stat。缓存键=会话 id（live 体积随增长变化，TTL 兜底、
// 删除主动失效）；未知会话返回 null（不缓存，列表里本就不该出现）。
async function resolveSessionBytesForIds(ctx, ids, cache) {
  const bytes = {}
  const misses = []
  const now = Date.now()
  for (const id of ids) {
    const hit = cache.get(id)
    if (hit !== undefined && now - hit.at < SESSIONS_BYTES_TTL_MS) bytes[id] = hit.bytes
    else misses.push(id)
  }
  if (misses.length === 0) return bytes
  const sessionQuery = ctx.get('sessionQuery')
  let headerById = null
  if (sessionQuery !== undefined && typeof sessionQuery.listSessions === 'function') {
    headerById = new Map()
    try {
      for (const record of await sessionQuery.listSessions()) {
        if (record?.header?.id !== undefined) headerById.set(record.header.id, record.header)
      }
    } catch (_) {
      headerById = null
    }
  }
  // 未命中目录 stat 并发执行（8 路封顶）：首个列表加载的 stat 风暴从串行排队压成小批并行。
  const SESSIONS_BYTES_STAT_CONCURRENCY = 8
  let statCursor = 0
  const statWorkers = Array.from({ length: Math.min(SESSIONS_BYTES_STAT_CONCURRENCY, misses.length) }, async () => {
    while (statCursor < misses.length) {
      const id = misses[statCursor++]
      const header = headerById === null ? undefined : headerById.get(id)
      if (header === undefined) {
        bytes[id] = null
        continue
      }
      const value = await sessionDirectoryBytes(ctx, header)
      cache.set(id, { bytes: value, at: Date.now() })
      if (cache.size > SESSIONS_BYTES_MAX_ENTRIES) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      bytes[id] = value
    }
  })
  await Promise.all(statWorkers)
  return bytes
}

// 分页读取会话事件：readSession 全量后按 seq 游标切片，单槽位宿主缓存（v0.36：冷会话
// 文件不变长期复用、live 会话 30s TTL 兜底新鲜度）；v0.37 center 模式忽略 cursor，围绕命中
// seq ±SESSIONS_VIEW_CONTEXT 条窗口（命中行不一定居中，被行首/行尾裁剪），回传实际 centerSeq，
// nextCursor 指向窗口末条可继续翻页。
async function viewSessionPage(ctx, id, cursor, cacheRef, limit = SESSIONS_VIEW_PAGE_SIZE, center) {
  const sessionQuery = ctx.get('sessionQuery')
  if (sessionQuery === undefined || typeof sessionQuery.readSession !== 'function') return { ok: false, error: 'session-query-unavailable' }
  const live = sessionIsLive(ctx, id)
  const hit = cacheRef !== null && cacheRef.id === id && cacheRef.snapshot !== null && (!cacheRef.live || Date.now() - cacheRef.at < SESSIONS_VIEW_LIVE_TTL_MS)
  let snapshot
  if (hit) {
    snapshot = cacheRef.snapshot
  } else {
    try {
      snapshot = await sessionQuery.readSession(id)
    } catch (error) {
      if (error?.code === 'SESSION_QUERY_NOT_FOUND' || /not found/i.test(String(error?.message || error))) return { ok: false, error: 'session-not-found' }
      return { ok: false, error: error?.message || String(error) }
    }
    // 单槽位：详情同一时刻只浏览一个会话，直接整槽替换；live 只对当前快照记 live 标志。
    cacheRef.id = id
    cacheRef.snapshot = snapshot
    cacheRef.at = Date.now()
    cacheRef.live = live
  }
  const events = Array.isArray(snapshot.events) ? snapshot.events : []
  const total = events.length
  let start
  let centerSeq
  if (center !== undefined && Number.isSafeInteger(center) && total > 0) {
    // seq 有序但不必连续。命中已不存在时定位到其后第一条，越过末尾则取最后一条。
    const match = events.findIndex(event => Number(event.seq) >= center)
    const index = match === -1 ? total - 1 : match
    start = Math.max(0, index - SESSIONS_VIEW_CONTEXT)
    limit = Math.min(total, index + SESSIONS_VIEW_CONTEXT + 1) - start
    centerSeq = Number(events[index].seq)
  } else {
    if (cursor === undefined) {
      start = 0
    } else {
      const nextIndex = events.findIndex((event) => Number(event.seq) > Number(cursor))
      start = nextIndex === -1 ? total : nextIndex
    }
  }
  const slice = events.slice(start, start + limit)
  const items = slice.map((event) => {
    const seq = Number(event.seq)
    // v1.6.x（用户点名）：工具消息与系统事件同样默认折叠——客户端按这两个标志各自合并连续
    // 同类事件成块（noise=机制性系统事件、tool=工具消息），未标记的事件原样渲染。
    const kind = sessionEventCollapseKind(event)
    return {
      seq,
      type: event.type,
      time: typeof event.time === 'number' ? event.time : undefined,
      text: sessionEventText(event),
      noise: kind === 'noise',
      tool: kind === 'tool',
    }
  })
  return {
    ok: true,
    value: {
      session: {
        id: snapshot.session?.id ?? id,
        title: undefined,
        cwd: snapshot.session?.cwd ?? null,
        createdAt: snapshot.session?.createdAt ?? 0,
      },
      items,
      nextCursor: start + items.length < total ? items.at(-1)?.seq : undefined,
      total,
      ...(centerSeq !== undefined ? { centerSeq } : {}),
    },
  }
}

// 内容搜索：优先官方全文索引；不支持索引时回落到有预算的逐会话文本扫描。
async function searchSessionsContent(ctx, dshHome, query, scope = 'all', titleCache = null) {
  const sessionQuery = ctx.get('sessionQuery')
  const result = { available: sessionQuery !== undefined && (typeof sessionQuery.searchSessions === 'function' || typeof sessionQuery.filterEvents === 'function'), query, scope, hits: [] }
  if (!result.available) return result
  const q = typeof query === 'string' ? query.trim() : ''
  if (q === '') return result
  const listed = await listSessionsForManage(ctx, dshHome, 'all', titleCache)
  if (!listed.available) return result
  // scope=all 搜全部会话（含 live，readSession/filterEvents 均支持 live 快照）；archived 只搜归档冷会话。
  const targets = scope === 'archived'
    ? listed.items.filter((item) => item.archived && !item.live)
    : listed.items
  if (targets.length === 0) return result
  const titleById = new Map(targets.map((item) => [item.id, item.title]))
  // 先让 FTS 按归档会话 ID 限定语料，再排名 / 截断；否则归档结果可能全被全局前 N 条挤掉。
  if (typeof sessionQuery.searchSessions === 'function') {
    let page
    try {
      page = await sessionQuery.searchSessions({
        query: q,
        limit: SESSIONS_SEARCH_INDEX_LIMIT,
        ...(scope === 'archived' ? { sessionFilters: [{ kind: 'id', values: [...titleById.keys()] }] } : {}),
      })
    } catch (_) {
      page = undefined
    }
    if (page !== undefined) {
      const hits = []
      for (const hit of Array.isArray(page.items) ? page.items : []) {
        const id = typeof hit?.header?.id === 'string' ? hit.header.id : ''
        if (id === '' || !titleById.has(id)) continue
        // `searchEvents` 每次都会重跑整语料 reconcile（官方实现里与 searchSessions 同价），
        // 逐会话再调 20 次会把一次搜索拖成几分钟；索引路径只取官方已返回的最强匹配。
        const doc = hit.bestMatch
        if (doc === undefined || doc === null) continue
        hits.push({
          sessionId: id,
          title: titleById.get(id) ?? '',
          items: [{
            seq: Number(doc.seq),
            type: doc.type,
            snippet: typeof doc.snippet === 'string' ? doc.snippet : typeof doc.text === 'string' ? doc.text : sessionEventText(doc),
          }],
        })
        if (hits.length >= SESSIONS_SEARCH_INDEX_LIMIT) break
      }
      result.hits = hits
      return result
    }
  }
  if (typeof sessionQuery.filterEvents !== 'function') return result
  let total = 0
  for (const item of targets) {
    if (total >= SESSIONS_SEARCH_TOTAL_LIMIT) break
    let docs
    try {
      const filters = [{ kind: 'text', text: q }]
      docs = await sessionQuery.filterEvents(item.id, filters)
    } catch (_) {
      continue
    }
    const remaining = SESSIONS_SEARCH_TOTAL_LIMIT - total
    const bounded = (Array.isArray(docs) ? docs : []).slice(0, Math.min(SESSIONS_SEARCH_PER_SESSION_LIMIT, remaining))
    if (bounded.length === 0) continue
    result.hits.push({
      sessionId: item.id,
      title: titleById.get(item.id) ?? '',
      items: bounded.map((doc) => ({
        seq: Number(doc.seq),
        type: doc.type,
        snippet: typeof doc.snippet === 'string' ? doc.snippet : typeof doc.text === 'string' ? doc.text : sessionEventText(doc),
      })),
    })
    total += bounded.length
  }
  return result
}

/** 会话是否存在（live 或 persistence）；缺失返回 false。 */
async function sessionExists(ctx, id) {
  const sessions = ctx.get('sessions')
  if (sessions?.get?.(id) !== undefined) return true
  const sessionQuery = ctx.get('sessionQuery')
  try {
    const record = (await sessionQuery.listSessions()).find((entry) => entry.header?.id === id)
    return record !== undefined
  } catch (_) {
    return false
  }
}

/** 会话当前是否 live（运行中，删除必须拒绝）。 */
function sessionIsLive(ctx, id) {
  return ctx.get('sessions')?.get?.(id) !== undefined
}

// 一份会话表快照；标题和目录只读选中项，限制同时解码的日志数量。
async function resolveSessionsForDelete(ctx, ids, progress) {
  const sessionQuery = ctx.get('sessionQuery')
  if (typeof sessionQuery?.listSessions !== 'function') return []
  const records = await sessionQuery.listSessions()
  const recordsById = new Map(records.map((record) => [record?.header?.id, record]))
  const sessionPersistence = ctx.get('sessionPersistence')
  const archived = new Set(ctx.get('workspaceRegistry')?.archivedSessionIds ?? [])
  const targets = []
  for (const id of ids) {
    const record = recordsById.get(id)
    const header = record?.header
    const location = header && sessionPersistence?.locate?.(header)
    if (typeof location?.path !== 'string' || !isAbsolute(location.path)) return []
    const dir = dirname(resolve(location.path))
    if (dir === dirname(dir)) return []
    const state = sessionOperationState({ id, record, archived, isLive: sessionIsLive(ctx, id) })
    targets.push({ id, cwd: header.cwd ?? null, archived: state.archived, live: state.live, dir })
  }
  for (let i = 0; i < targets.length; i += 16) {
    const chunk = targets.slice(i, i + 16)
    let titles
    try { titles = await sessionQuery.readTitleSnapshots?.(chunk.map(item => item.id)) } catch (_) {}
    await Promise.all(chunk.map(async (item, j) => {
      item.title = titles?.[j]?.value?.title?.title ?? ''
      item.bytes = await sessionDirectoryBytes(ctx, recordsById.get(item.id)?.header)
      if (progress) progress.done++
    }))
  }
  return targets
}


export {
  SESSIONS_BYTES_MAX_IDS,
  SESSIONS_DELETE_PLAN_TTL_MS,
  SESSIONS_VIEW_PAGE_SIZE,
  persistenceListSnapshots,
  loadDeletedSessions,
  saveDeletedSessions,
  loadSessionTitles,
  saveSessionTitles,
  assistantMessageCarriesOnlyToolCalls,
  sessionEventCollapseKind,
  sessionEventText,
  titleRevisionKey,
  listSessionsForManage,
  resolveSessionBytesForIds,
  viewSessionPage,
  searchSessionsContent,
  sessionExists,
  sessionIsLive,
  resolveSessionsForDelete,
}

const DEFAULT_SESSION_ROUTE_DEPS = {
  name: 'dsh-service',
  SESSIONS_BYTES_MAX_IDS,
  SESSIONS_DELETE_PLAN_TTL_MS,
  SESSIONS_VIEW_PAGE_SIZE,
  listSessionsForManage,
  loadDeletedSessions,
  resolveSessionBytesForIds,
  resolveSessionsForDelete,
  saveDeletedSessions,
  searchSessionsContent,
  sessionExists,
  sessionIsLive,
  viewSessionPage,
}

export function createSessionsRoutes(options = {}) {
  const defined = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined))
  const {
    ctx,
    dshHome,
    name,
    rpcFailure,
    rpcTechnicalFailure,
    SESSIONS_BYTES_MAX_IDS,
    SESSIONS_DELETE_PLAN_TTL_MS,
    SESSIONS_VIEW_PAGE_SIZE,
    listSessionsForManage,
    loadDeletedSessions,
    resolveSessionBytesForIds,
    resolveSessionsForDelete,
    saveDeletedSessions,
    searchSessionsContent,
    sessionExists,
    sessionIsLive,
    viewSessionPage,
  } = { ...DEFAULT_SESSION_ROUTE_DEPS, ...defined }

  const sessionDeletePlans = options.sessionDeletePlans ?? new Map()
  const sessionBytesCache = options.sessionBytesCache ?? new Map()
  const sessionTitleCache = options.sessionTitleCache ?? new Map()
  const sessionTitlesReady = options.sessionTitlesReady ?? (typeof dshHome === 'string' && dshHome !== ''
    ? loadSessionTitles(dshHome).then((entries) => {
        for (const [id, entry] of entries) sessionTitleCache.set(id, entry)
      }).catch(() => {})
    : Promise.resolve())
  const sessionViewCache = options.sessionViewCache ?? { id: null, snapshot: null, at: 0, live: false }
  if (typeof ctx?.effect === 'function') {
    if (!options.sessionDeletePlans) ctx.effect(() => () => sessionDeletePlans.clear(), 'dsh-service session delete plans')
    if (!options.sessionBytesCache) ctx.effect(() => () => sessionBytesCache.clear(), 'dsh-service session bytes cache')
    if (!options.sessionTitleCache) ctx.effect(() => () => sessionTitleCache.clear(), 'dsh-service session title cache')
    if (!options.sessionViewCache) ctx.effect(() => () => { sessionViewCache.id = null; sessionViewCache.snapshot = null }, 'dsh-service session view cache')
  }
  const archivePlans = new Map()
  const cleanupStates = new Map()
  // 大批量执行是逐项串行，固定 5 分钟会让后半段撞过期；TTL 随批量伸缩：≤50 件 5 分钟，
  // 此后每件 +2s（263 件 ≈ 12 分钟），覆盖「预览→确认→串行执行」全程。
  const planTtl = (count) => 5 * 60 * 1000 + (count > 50 ? (count - 50) * 2000 : 0)
  const maxIds = 500
  let disposed = false
  let executing = false
  const archiveProgress = new Map()
  const deleteProgress = new Map()
  let historyBusy = false
  const inspectSession = (id, { record, archived } = {}) => sessionOperationState({
    id,
    record,
    archived: archived === undefined ? ctx.get('workspaceRegistry')?.archivedSessionIds : archived,
    isLive: sessionIsLive(ctx, id),
  })
  const deleteGuard = (id) => {
    if (disposed) return 'unknown-delete-plan'
    const state = inspectSession(id)
    if (state.live) return 'live-session-rejected'
    if (!state.archived) return 'session-not-archived'
  }

  // 每批只读一次历史。逐项原子记录后才允许删除，不能预先把尚未执行的整批写成已删除。
  const deleteOne = async (target, history, plan) => {
    const persistence = ctx.get('sessionPersistence')
    const valid = () => serviceIdentity(ctx.get('sessionPersistence')) === plan.backend && deletionMode(ctx, persistence) === plan.mode
      && (plan.mode !== 'registry' || serviceIdentity(ctx.get('workspaceRegistry')) === plan.registry)
    const rejected = deleteGuard(target.id)
    if (rejected || !valid()) return { ok: false, error: rejected || 'unknown-delete-plan' }
    if (plan.mode === 'legacy') return commitDeletion(target, history, valid)
    if (plan.mode === 'registry') return commitDeletion(target, history, valid, undefined, ctx.get('workspaceRegistry'))
    let reservation
    try {
      reservation = await persistence.reserveDeletion(target.id)
    } catch (error) {
      return rpcTechnicalFailure(error)
    }
    try {
      if (typeof reservation?.delete !== 'function' || typeof reservation.release !== 'function') return { ok: false, error: 'delete-failed' }
      if (await persistence.stat(target.id) == null) return { ok: false, error: 'session-not-found' }
      return await commitDeletion(target, history, valid, reservation)
    } finally {
      await reservation?.release?.()
    }
  }
  const commitDeletion = async (target, history, valid, reservation, registry) => {
    const { id, title, cwd, dir } = target
    const rejected = deleteGuard(id)
    if (rejected || !valid()) return { ok: false, error: rejected || 'unknown-delete-plan' }
    const previous = history.items
    history.items = previous.filter(item => item.id !== id)
    history.items.push({ id, title, cwd, deletedAt: Date.now() })
    await saveDeletedSessions(dshHome, history)
    try {
      if (registry) {
        const blocked = await checkSingleDeletion(ctx, [id])
        if (blocked) throw new SessionOperationRejected(blocked)
      }
      const changed = deleteGuard(id)
      if (changed) throw new SessionOperationRejected(changed)
      if (!valid()) throw new SessionOperationRejected('unknown-delete-plan')
      if (registry) {
        // 0.4.1-alpha.2 起，持有全部删除锁后、移除历史之前再次核实。
        // 保留锁前检查：锁内回调之前宿主已尝试停止关联会话。
        const precondition = async () => {
          const blocked = await checkSingleDeletion(ctx, [id])
          const reason = blocked || deleteGuard(id)
          if (reason || !valid()) throw new SessionOperationRejected(reason || 'unknown-delete-plan')
          return true
        }
        const deleted = registry.canDeleteSessions === true
          ? await registry.deleteSession(id, { precondition })
          : await registry.deleteSession(id)
        if (!Array.isArray(deleted) || deleted.length !== 1 || deleted[0] !== id) throw new SessionOperationRejected('delete-result-unknown')
      } else if (reservation) await reservation.delete()
      else await rm(dir, { recursive: true, force: true })
    } catch (error) {
      history.items = previous
      await saveDeletedSessions(dshHome, history)
      if (error instanceof SessionOperationRejected) return { ok: false, error: error.code }
      return rpcTechnicalFailure(error)
    }
    sessionBytesCache.delete(id)
    if (sessionViewCache.id === id) sessionViewCache.id = null
    if (registry) return { ok: true, value: { deleted: true, id } }
    // 官方列表和归档集合分开维护；同步失败不能把已落盘的删除报成失败。
    try { ctx.emit('api-session/removed', id) } catch (_) {}
    try { await ctx.get('workspaceRegistry')?.unarchiveSession?.(id) } catch (_) {}
    return { ok: true, value: { deleted: true, id } }
  }
  const disposeCleanup = ctx.on?.('worktree/cleanup', (info) => {
    if (disposed || typeof info?.sessionId !== 'string' || !Number.isSafeInteger(info?.cleanup?.revision)
      || !['scheduled', 'retained', 'removed', 'failed'].includes(info.cleanup.status)) return
    const previous = cleanupStates.get(info.sessionId)
    if (previous && (previous.revision > info.cleanup.revision || (previous.revision === info.cleanup.revision && previous.status !== 'scheduled'))) return
    if (cleanupStates.size >= 1000 && !cleanupStates.has(info.sessionId)) cleanupStates.delete(cleanupStates.keys().next().value)
    cleanupStates.set(info.sessionId, { revision: info.cleanup.revision, status: info.cleanup.status })
  })
  ctx.effect?.(() => () => {
    disposed = true
    if (typeof disposeCleanup === 'function') disposeCleanup()
    archivePlans.clear()
    cleanupStates.clear()
    archiveProgress.clear()
    deleteProgress.clear()
  }, 'dsh-service session confirmations')
  const archiveFailure = (error) => error instanceof SessionOperationRejected && ARCHIVE_FAILURE_CODES.has(error.code)
    ? { ok: false, error: error.code }
    : typeof rpcTechnicalFailure === 'function' ? rpcTechnicalFailure(new Error('archive-preview-unavailable')) : { ok: false, error: 'archive-preview-unavailable' }
  const readArchiveSnapshot = async (ids) => {
    const query = ctx.get('sessionQuery')
    if (typeof query?.listSessions !== 'function') throw new SessionOperationRejected('archive-preview-unavailable')
    const records = await query.listSessions()
    const titles = typeof query.readTitleSnapshots === 'function' ? await query.readTitleSnapshots(ids) : []
    if (titles.some(item => item.status === 'rejected')) throw new SessionOperationRejected('archive-preview-unavailable')
    return {
      query,
      recordsById: new Map(records.map((item) => [item.header.id, item])),
      titlesById: new Map(titles.map((item) => [item.sessionId, item])),
      archived: new Set(ctx.get('workspaceRegistry')?.archivedSessionIds || []),
    }
  }
  const archiveRecords = async (ids) => {
    const { query, recordsById, titlesById, archived } = await readArchiveSnapshot(ids)
    return await mapWithConcurrency(ids, ARCHIVE_READ_CONCURRENCY, async (id) => {
      const record = recordsById.get(id)
      if (!record) throw new SessionOperationRejected('session-not-found')
      const state = inspectSession(id, { record, archived })
      if (state.live) throw new SessionOperationRejected('live-session-rejected')
      if (state.archived) throw new SessionOperationRejected('archive-plan-stale')
      const title = titlesById.get(id)?.value?.title?.title
      const risk = await archiveWorktreeRisk(query, id)
      return { id, title: typeof title === 'string' ? title : id, archived: false, cwd: record.header.cwd ?? null, createdAt: record.header.createdAt ?? null, ...risk }
    })
  }
  const ARCHIVE_READ_CONCURRENCY = 16
  const mapWithConcurrency = async (items, limit, fn) => {
    const results = new Array(items.length)
    let cursor = 0
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++
        results[index] = await fn(items[index], index)
      }
    }))
    return results
  }
  // 执行前的廉价整批校验：表头/标题/归档态任一变化仍整批作废；worktree 风险不在此复读
  // （由逐项临档前的新鲜复读兜住）。比旧版的全量 readSession 复读便宜两个数量级。
  const archiveHeaderVerify = async (planSessions) => {
    const { recordsById, titlesById, archived } = await readArchiveSnapshot(planSessions.map(item => item.id))
    for (const expected of planSessions) {
      const record = recordsById.get(expected.id)
      if (!record) throw new SessionOperationRejected('session-not-found')
      const state = inspectSession(expected.id, { record, archived })
      if (state.live) throw new SessionOperationRejected('live-session-rejected')
      if (state.archived) throw new SessionOperationRejected('archive-plan-stale')
      const title = titlesById.get(expected.id)?.value?.title?.title
      if ((typeof title === 'string' ? title : expected.id) !== expected.title
        || (record.header.cwd ?? null) !== expected.cwd
        || (record.header.createdAt ?? null) !== expected.createdAt) throw new SessionOperationRejected('archive-plan-stale')
    }
  }
  const archiveWorktreeRisk = async (query, id) => {
    if (typeof query?.readSession !== 'function') return { worktree: 'unknown' }
    const snapshot = await query.readSession(id)
    const { inheritedEventCount, events } = snapshot ?? {}
    if (!Number.isSafeInteger(inheritedEventCount) || inheritedEventCount < 0 || !Array.isArray(events)) return { worktree: 'unknown' }
    // 和 DSH 的 worktree 投影一致：继承的创建记录仅是引用，不是本会话创建的目录。
    const keys = ['path', 'branch', 'baseCommit', 'repositoryRoot']
    let unknown = false
    for (const event of events) {
      if (event?.type !== 'plugin:worktree/created' || event.ignorable !== true) continue
      if (!Number.isSafeInteger(event.seq) || event.seq < 0) { unknown = true; continue }
      if (event.seq < inheritedEventCount) continue
      const data = event.data
      if (data && typeof data === 'object' && !Array.isArray(data)
        && Object.keys(data).length === keys.length && keys.every(key => typeof data[key] === 'string' && data[key].length > 0)) {
        return { worktree: 'candidate', worktreeCandidate: Object.fromEntries(keys.map(key => [key, data[key]])) }
      }
      unknown = true
    }
    return { worktree: unknown ? 'unknown' : 'none-recorded' }
  }
  return {
    'sessions-list': { feature: 'sessionManager', handle: async (payload, rpcEndpoint) => {
      const scope = payload?.scope === 'archived' || payload?.scope === 'deleted' ? payload.scope : 'all'
      try {
        await sessionTitlesReady
        const value = await listSessionsForManage(ctx, dshHome, scope, sessionTitleCache)
        const canDelete = ctx.get('workspaceRegistry')?.canDeleteSessions
        if (typeof canDelete === 'boolean') return { ok: true, value: { ...value, canDelete } }
        // 已删除记录独立下发（供「已删除」筛选）：字段只为展示，绝不包含内容。
        return { ok: true, value }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'sessions-bytes': { feature: 'sessionManager', handle: async (payload, rpcEndpoint) => {
      const raw = Array.isArray(payload?.ids) ? payload.ids : []
      const ids = []
      const seen = new Set()
      for (const id of raw) {
        if (typeof id !== 'string' || id === '' || seen.has(id)) continue
        seen.add(id)
        ids.push(id)
        if (ids.length >= SESSIONS_BYTES_MAX_IDS) break
      }
      if (ids.length === 0) return { ok: false, error: 'invalid-session-ids' }
      try {
        // 安全教义：id 只用来在宿主 listSessions 结果里查找头信息，定位/统计路径全部来自
        // 宿主侧记录（locate），浏览器不提供任何路径。
        return { ok: true, value: { bytes: await resolveSessionBytesForIds(ctx, ids, sessionBytesCache) } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'sessions-view': { feature: 'sessionManager', handle: async (payload, rpcEndpoint) => {
      const id = typeof payload?.id === 'string' ? payload.id : ''
      if (id === '') return { ok: false, error: 'invalid-session-id' }
      const cursor = typeof payload?.cursor === 'number' && Number.isFinite(payload.cursor) ? payload.cursor : undefined
      const center = typeof payload?.center === 'number' && Number.isSafeInteger(payload.center) ? payload.center : undefined
      try {
        return await viewSessionPage(ctx, id, cursor, sessionViewCache, SESSIONS_VIEW_PAGE_SIZE, center)
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'sessions-search': { feature: 'sessionManager', handle: async (payload, rpcEndpoint) => {
      const query = typeof payload?.query === 'string' ? payload.query : ''
      const scope = payload?.scope === 'archived' ? 'archived' : 'all'
      try {
        await sessionTitlesReady
        return { ok: true, value: await searchSessionsContent(ctx, dshHome, query, scope, sessionTitleCache) }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'sessions-export': { feature: 'sessionManager', audit: true, handle: async (payload, rpcEndpoint) => {
      const id = typeof payload?.id === 'string' ? payload.id : ''
      if (id === '') return { ok: false, error: 'invalid-session-id' }
      try {
        if (!(await sessionExists(ctx, id))) return { ok: false, error: 'session-not-found' }
        // 复用官方 ZIP 导出路由：浏览器半下载同源 URL（含子代理+附件），宿主不自己拼包。
        const url = `/api/session.export?sessionId=${encodeURIComponent(id)}&includeDescendants=true`
        return { ok: true, value: { url, includesDescendants: true } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'sessions-archive-plan': { feature: 'sessionManager', handle: async (payload) => {
      const raw = payload?.ids
      // 超限与形状非法分开报：超限给「archive-limit-exceeded」（客户端映射到上限提示），
      // 形状/空/非数组才报「invalid-session-ids」——混用会让超限误显示为「无效的会话标识」。
      if (!Array.isArray(raw) || raw.length === 0 || raw.some(id => typeof id !== 'string' || id.trim() === '')) return { ok: false, error: 'invalid-session-ids' }
      if (raw.length > maxIds) return { ok: false, error: 'archive-limit-exceeded' }
      if (disposed) return { ok: false, error: 'archive-preview-unavailable' }
      const registry = ctx.get('workspaceRegistry')
      if (typeof registry?.archiveSession !== 'function') return { ok: false, error: 'workspace-unavailable' }
      for (const [key, plan] of archivePlans) if (Date.now() >= plan.expiresAt) archivePlans.delete(key)
      if (archivePlans.size >= 100) return { ok: false, error: 'archive-plan-limit' }
      try {
        const sessions = await archiveRecords([...new Set(raw)])
        if (disposed) return { ok: false, error: 'archive-preview-unavailable' }
        if (archivePlans.size >= 100) return { ok: false, error: 'archive-plan-limit' }
        const planId = randomUUID()
        const requiresConfirmation = sessions.some(item => item.worktree !== 'none-recorded')
        const plan = { sessions, expiresAt: Date.now() + planTtl(sessions.length), requiresConfirmation }
        archivePlans.set(planId, plan)
        const consequences = ['hides-session', 'removes-pin']
        if (requiresConfirmation) consequences.push('conditional-worktree-removal', 'unarchive-does-not-restore-files')
        return { ok: true, value: { planId, sessions, expiresAt: plan.expiresAt, requiresConfirmation, consequences, cleanup: 'unknown' } }
      } catch (error) { return archiveFailure(error) }
    } },
    'sessions-archive': { feature: 'sessionManager', audit: true, handle: async (payload) => {
      if (typeof payload?.planId !== 'string' || payload?.id !== undefined || payload?.ids !== undefined
        || (payload.withoutConfirmation !== undefined && payload.withoutConfirmation !== true)) return { ok: false, error: 'archive-confirmation-required' }
      const plan = archivePlans.get(payload.planId)
      if (!plan) return { ok: false, error: 'unknown-archive-plan' }
      if (Date.now() >= plan.expiresAt) { archivePlans.delete(payload.planId); return { ok: false, error: 'archive-plan-expired' } }
      const withoutConfirmation = payload.withoutConfirmation === true
      if (withoutConfirmation && plan.requiresConfirmation !== false) return { ok: false, error: 'archive-confirmation-required' }
      archivePlans.delete(payload.planId)
      if (disposed || executing) return { ok: false, error: 'archive-plan-stale' }
      executing = true
      try {
        archiveProgress.set(payload.planId, { done: 0, total: plan.sessions.length })
        // 廉价整批校验：表头/标题/归档态任一变化仍整批作废；worktree 风险不在此复读，
        // 由逐项临档前的新鲜复读兜住——风险变化单项作废，不再连坐整批（2N 全量读替代 3N）。
        await archiveHeaderVerify(plan.sessions)
        if (disposed) return { ok: false, error: 'archive-plan-stale' }
        const registry = ctx.get('workspaceRegistry')
        if (typeof registry?.archiveSession !== 'function') return { ok: false, error: 'workspace-unavailable' }
        const progress = archiveProgress.get(payload.planId)
        const results = []
        for (const item of plan.sessions) {
          if (disposed) { results.push({ id: item.id, archived: false, error: 'archive-plan-stale' }); continue }
          try {
            // 批量逐项 await：前一项执行期间，后一项的日志或运行态还可能变化。
            // 临档前的新鲜风险复读是安全底线，单件也不跳过（submit 复读语义由测试钉死）。
            const risk = await archiveWorktreeRisk(ctx.get('sessionQuery'), item.id)
            if (withoutConfirmation && risk.worktree !== 'none-recorded') {
              results.push({ id: item.id, archived: false, error: 'archive-confirmation-required' })
              continue
            }
            if (risk.worktree !== item.worktree || JSON.stringify(risk.worktreeCandidate) !== JSON.stringify(item.worktreeCandidate)
              || disposed || Date.now() >= plan.expiresAt || serviceIdentity(ctx.get('workspaceRegistry')) !== serviceIdentity(registry)
              || registry.archivedSessionIds?.includes(item.id)) {
              results.push({ id: item.id, archived: false, error: 'archive-plan-stale' })
              continue
            }
            if (inspectSession(item.id).live) {
              results.push({ id: item.id, archived: false, error: 'live-session-rejected' })
              continue
            }
            cleanupStates.delete(item.id)
            await registry.archiveSession(item.id)
            results.push({ id: item.id, archived: true, cleanup: cleanupStates.get(item.id) ?? { status: 'unknown' } })
          } catch (error) {
            results.push({ id: item.id, archived: false, error: error?.name === 'WorkspaceActiveSessionError' ? 'active-session-rejected' : error?.name === 'WorkspaceUnknownSessionError' ? 'session-not-found' : 'archive-result-unknown' })
          } finally {
            if (progress) progress.done = results.length
          }
        }
        return { ok: true, value: { results } }
      } catch (error) { return archiveFailure(error) }
      finally { executing = false; archiveProgress.delete(payload.planId) }
    } },
    'sessions-archive-status': { feature: 'sessionManager', handle: async (payload) => {
      if (!Array.isArray(payload?.ids) || payload.ids.length > maxIds || payload.ids.some(id => typeof id !== 'string' || !id)) return { ok: false, error: 'invalid-session-ids' }
      const archived = ctx.get('workspaceRegistry')?.archivedSessionIds || []
      return { ok: true, value: { items: [...new Set(payload.ids)].map(id => ({ id, archived: archived.includes(id), cleanup: archived.includes(id) ? cleanupStates.get(id) ?? { status: 'unknown' } : { status: 'unknown' } })) } }
    } },
    'sessions-archive-progress': { feature: 'sessionManager', handle: async (payload) => {
      if (typeof payload?.planId !== 'string' || payload.planId === '') return { ok: false, error: 'unknown-archive-plan' }
      const progress = archiveProgress.get(payload.planId)
      if (!progress) return { ok: false, error: 'unknown-archive-plan' }
      return { ok: true, value: { done: progress.done, total: progress.total } }
    } },
    'sessions-unarchive': { feature: 'sessionManager', audit: true, handle: async (payload, rpcEndpoint) => {
      const id = typeof payload?.id === 'string' ? payload.id : ''
      if (id === '') return { ok: false, error: 'invalid-session-id' }
      const workspaceRegistry = ctx.get('workspaceRegistry')
      if (workspaceRegistry === undefined) return { ok: false, error: 'workspace-unavailable' }
      if (typeof workspaceRegistry.unarchiveSession !== 'function') return { ok: false, error: 'unarchive-unsupported' }
      try {
        await workspaceRegistry.unarchiveSession(id)
        return {
          ok: true,
          value: {
            archived: false,
            archivedSessionIds: Array.isArray(workspaceRegistry.archivedSessionIds) ? [...workspaceRegistry.archivedSessionIds] : [],
          },
        }
      } catch (error) {
        return rpcTechnicalFailure(error)
      }

    } },
    'sessions-delete-progress': { feature: 'sessionManager', handle: async (payload) => {
      const progress = deleteProgress.get(payload?.planId ? `run:${payload.planId}` : `preview:${payload?.requestId}`)
      return progress ? { ok: true, value: { ...progress } } : { ok: false, error: 'unknown-delete-plan' }
    } },
    'sessions-delete-plan': { feature: 'sessionManager', audit: true, handle: async (payload) => {
      const batch = payload?.ids !== undefined
      const ids = batch ? payload.ids : [payload?.id]
      if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length) return { ok: false, error: 'invalid-session-id' }
      const requestId = payload?.requestId ?? randomUUID()
      if (typeof requestId !== 'string' || !/^[\w-]{8,100}$/.test(requestId)) return { ok: false, error: 'invalid-request-id' }
      const key = `preview:${requestId}`
      if (deleteProgress.has(key)) return { ok: false, error: 'delete-busy' }
      const progress = { done: 0, total: ids.length }
      deleteProgress.set(key, progress)
      try {
        const persistence = ctx.get('sessionPersistence')
        const mode = deletionMode(ctx, persistence)
        if (!mode) return { ok: false, error: ctx.get('workspaceRegistry')?.canDeleteSessions === false ? 'delete-unsupported' : 'delete-failed' }
        const backend = serviceIdentity(persistence)
        const registry = serviceIdentity(ctx.get('workspaceRegistry'))
        if (mode === 'registry') {
          const blocked = await checkSingleDeletion(ctx, ids)
          if (blocked) return { ok: false, error: blocked }
        }
        const targets = await resolveSessionsForDelete(ctx, ids, progress)
        if (serviceIdentity(ctx.get('sessionPersistence')) !== backend) return { ok: false, error: 'unknown-delete-plan' }
        if (targets.length !== ids.length) return { ok: false, error: 'session-not-found' }
        if (new Set(targets.map(item => item.dir)).size !== targets.length) return { ok: false, error: 'session-not-found' }
        for (const target of targets) {
          if (target.live) return { ok: false, error: 'live-session-rejected' }
          if (!target.archived) return { ok: false, error: 'session-not-archived' }
          const error = deleteGuard(target.id)
          if (error) return { ok: false, error }
        }
        const now = Date.now()
        for (const [id, plan] of sessionDeletePlans) if (now >= plan.expires) sessionDeletePlans.delete(id)
        // 旧客户端仍按每个会话申请单项计划，不能让单项占用整批计划的配额。
        const sameKind = [...sessionDeletePlans.values()].filter(plan => plan.batch === batch)
        if (sameKind.length >= (batch ? 100 : 1024)) return { ok: false, error: 'delete-busy' }
        const planId = randomUUID()
        const expiresAt = now + (batch ? planTtl(ids.length) : SESSIONS_DELETE_PLAN_TTL_MS)
        sessionDeletePlans.set(planId, { targets, batch, expires: expiresAt, backend, mode, registry })
        const sessions = targets.map(({ id, title, cwd, bytes }) => ({ id, title, cwd, bytes, archived: true }))
        const consequences = ['deletes-session-log']
        if (mode === 'registry' && ctx.get('workspaceRegistry')?.canDeleteSessions === true) consequences.push('deletes-bound-schedules')
        return { ok: true, value: { planId, ...(batch ? { sessions, expiresAt } : { session: sessions[0] }), consequences } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      } finally {
        deleteProgress.delete(key)
      }

    } },
    'sessions-delete': { feature: 'sessionManager', audit: true, handle: async (payload, rpcEndpoint) => {
      const planId = typeof payload?.planId === 'string' ? payload.planId : ''
      const plan = sessionDeletePlans.get(planId)
      if (plan === undefined) return { ok: false, error: 'unknown-delete-plan' }
      if (historyBusy) return { ok: false, error: 'delete-busy' }
      sessionDeletePlans.delete(planId)
      if (Date.now() >= plan.expires) return { ok: false, error: 'delete-plan-expired' }
      historyBusy = true
      const progress = { done: 0, total: plan.targets.length }
      deleteProgress.set(`run:${planId}`, progress)
      try {
        const history = await loadDeletedSessions(dshHome, true)
        if (!plan.batch) return await deleteOne(plan.targets[0], history, plan)
        const results = []
        let stopped = false
        for (const target of plan.targets) {
          // TTL 限制确认时刻；已确认任务不因先前项耗时而失效。记录写入或回滚异常则停止。
          let result
          if (!stopped) {
            try { result = await deleteOne(target, history, plan) } catch { stopped = true }
          }
          const error = typeof result?.error === 'string' ? result.error : 'delete-failed'
          results.push(result?.ok ? { id: target.id, ok: true } : { id: target.id, ok: false, error })
          progress.done++
        }
        return { ok: true, value: { results } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      } finally {
        historyBusy = false
        deleteProgress.delete(`run:${planId}`)
      }
    } },
    'sessions-clear-deleted': { feature: 'sessionManager', audit: true, handle: async (payload, rpcEndpoint) => {
      const all = payload?.all === true
      const raw = Array.isArray(payload?.ids) ? payload.ids : []
      const ids = []
      const seen = new Set()
      for (const id of raw) {
        if (typeof id !== 'string' || id.trim() === '') continue
        const cleanId = id.trim()
        if (seen.has(cleanId)) continue
        seen.add(cleanId)
        ids.push(cleanId)
      }
      if (!all && ids.length === 0) return rpcFailure(new Error('invalid-session-ids'))
      if (historyBusy) return { ok: false, error: 'delete-busy' }
      historyBusy = true
      try {
        const deleted = await loadDeletedSessions(dshHome, true)
        let removedCount = 0
        const removedIds = []
        if (all) {
          removedCount = deleted.items.length
          for (const item of deleted.items) removedIds.push(item.id)
          deleted.items = []
        } else {
          const targetSet = new Set(ids)
          const remaining = []
          for (const item of deleted.items) {
            if (targetSet.has(item.id)) {
              removedCount++
              removedIds.push(item.id)
            } else {
              remaining.push(item)
            }
          }
          deleted.items = remaining
        }
        if (removedCount > 0) {
          await saveDeletedSessions(dshHome, deleted)
        }
        if (sessionTitleCache !== null) {
          for (const id of removedIds) sessionTitleCache.delete(id)
        }
        return { ok: true, value: { cleared: true, count: removedCount, ids: removedIds } }
      } catch (error) {
        return rpcTechnicalFailure(error)
      } finally {
        historyBusy = false
      }
    } },
  }
}
