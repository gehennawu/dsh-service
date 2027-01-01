// 会话管理（sessions）的 RPC 端点：从 apply 的端点表按功能域拆出。
// 依赖显式注入（工厂解构名单即本模块完整依赖面）；handler 体与拆分前逐字一致。
// 注意：客户端半有单产物约束，宿主半无此约束——兄弟 ESM 模块是本仓库既有惯例
// （quota-adapters.js / backup-integrity.js / plugin-health.js）。

import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'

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

export function createSessionsRoutes({
  ctx,
  dshHome,
  sessionBytesCache,
  sessionDeletePlans,
  sessionTitleCache,
  sessionTitlesReady,
  sessionViewCache,
  SESSIONS_BYTES_MAX_IDS,
  SESSIONS_DELETE_PLAN_TTL_MS,
  SESSIONS_VIEW_PAGE_SIZE,
  listSessionsForManage,
  loadDeletedSessions,
  name,
  resolveSessionBytesForIds,
  resolveSessionsForDelete,
  rpcFailure,
  rpcTechnicalFailure,
  saveDeletedSessions,
  searchSessionsContent,
  sessionExists,
  sessionIsLive,
  viewSessionPage,
}) {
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
