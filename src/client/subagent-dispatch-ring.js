// 客户端半分片：v1.2 子代理派发记录缓存 + 输入框下累计行组件。
// 分片不是模块——按 scripts/client-source.mjs 清单拼接成同一个 factory 作用域。
// 原 apply 内整段迁出；本段不是单一引擎而是「缓存状态 + 一组件」，故包成工厂，
// apply.js 以 const { SubagentModelsDock } = createSubagentDispatchRing(
// { ctx, rpcCall, useTranslation }) 解构回原名——组件消费点与原语义零差异（工厂在 apply 内
// 原位调用，每次 apply 一份新缓存状态，与原 apply 作用域状态等命）。
// hooks 由分片自 React 解构（与 apply.js 顶部同一来源）；正文缩进保留搬运原深。
// 历史：v1.2 曾另有回合尾行组件（conversation.chat.turnTail 槽位），后按口径收敛
// 移除，对话页仅保留本累计行一个显示面。

function createSubagentDispatchRing({ serviceTimer, ctx, rpcCall, useTranslation, quotaEnabled, acquireQuota, releaseQuota, fetchQuota, renderAgentQuota }) {
  const { useState, useEffect } = React
      // ── v1.2 子代理派发记录缓存：按父会话聚合；TTL 10s 按会话单飞去重 ──
      // 宿主记录在宿主内存（进程重启即清、页面刷新不丢）；拉取失败进冷却并保留旧缓存（fail-open，
      // 渲染已有行不闪断）。
      const DISPATCH_TTL_MS = 10 * 1000
      // 与宿主 SUBAGENT_DISPATCH_PAGE_MAX 同步（= 环形容量）：一次请求取回环内全部记录。
      const SUBAGENT_DISPATCH_LIMIT = 400
      // 客户端只保留最近使用的 50 个父会话；挂载中与在途会话不参与淘汰。
      const SUBAGENT_DISPATCH_CACHE_LIMIT = 50
      const dispatchByParent = new Map()
      const dispatchFetchedAt = new Map()
      const dispatchInflight = new Map()
      const revisions = new Map()
      const mountedSessions = new Map()
      const cacheOrder = new Map()
      const touchCache = (sessionId) => {
        if (!dispatchByParent.has(sessionId) && !dispatchFetchedAt.has(sessionId) && !revisions.has(sessionId)) return
        cacheOrder.delete(sessionId)
        cacheOrder.set(sessionId, true)
      }
      const cacheProtected = (sessionId) => (mountedSessions.get(sessionId) ?? 0) > 0 || dispatchInflight.has(sessionId)
      const pruneCache = () => {
        if (cacheOrder.size <= SUBAGENT_DISPATCH_CACHE_LIMIT) return
        for (const sessionId of cacheOrder.keys()) {
          if (cacheOrder.size <= SUBAGENT_DISPATCH_CACHE_LIMIT) break
          if (cacheProtected(sessionId)) continue
          cacheOrder.delete(sessionId)
          dispatchByParent.delete(sessionId)
          dispatchFetchedAt.delete(sessionId)
          revisions.delete(sessionId)
        }
      }
      const retainMountedSession = (sessionId) => {
        mountedSessions.set(sessionId, (mountedSessions.get(sessionId) ?? 0) + 1)
        touchCache(sessionId)
      }
      const releaseMountedSession = (sessionId) => {
        const count = (mountedSessions.get(sessionId) ?? 0) - 1
        if (count > 0) mountedSessions.set(sessionId, count)
        else mountedSessions.delete(sessionId)
        pruneCache()
      }
      const refreshSubagentDispatches = (sessionId, force = false) => {
        if (typeof sessionId !== 'string' || sessionId === '') return Promise.resolve([])
        const now = Date.now()
        // force：累计行的轮询刷新（绕过 TTL 去重，保证轮值总是实拉；挂载首拉不受影响）。
        if (!force && now - (dispatchFetchedAt.get(sessionId) ?? 0) < DISPATCH_TTL_MS) {
          touchCache(sessionId)
          return Promise.resolve(dispatchByParent.get(sessionId) ?? [])
        }
        let inflight = dispatchInflight.get(sessionId)
        if (inflight !== undefined) touchCache(sessionId)
        if (inflight === undefined) {
          // limit = 宿主单次上限（= 环形容量）一次性取回环内全部记录。
          inflight = rpcCall('subagent-dispatches', { parentId: sessionId, limit: SUBAGENT_DISPATCH_LIMIT }).then((result) => {
            if (!result?.ok || !Array.isArray(result.value?.records)) throw new Error('dispatch snapshot unavailable')
            const records = result.value.records
            const raw = []
            for (const record of records) {
              if (record === null || typeof record !== 'object') continue
              raw.push(record)
            }
            dispatchByParent.set(sessionId, raw)
            revisions.set(sessionId, result.value.revision)
            dispatchFetchedAt.set(sessionId, Date.now())
            touchCache(sessionId)
            return raw
          }).catch(() => {
            // 失败进冷却：避免一回合内同一会话渲染风暴；旧缓存原样保留。返回 null 区分「失败」，
            // 累计行的首拉据此决定是否启动轮询链（宿主不可用时静默、不常驻定时器）。
            dispatchFetchedAt.set(sessionId, Date.now())
            touchCache(sessionId)
            return null
          })
          dispatchInflight.set(sessionId, inflight)
          inflight.finally(() => {
            dispatchInflight.delete(sessionId)
            pruneCache()
          }).catch(() => {})
        }
        return inflight
      }

      // 会话级累计行（v1.2）：输入框下方常驻「本会话子代理」模型行，独占官方统计的下一行。
      // 由宿主派发记录驱动，不依赖回合数据、不受事件流折叠影响，任何视图/任意回合都能
      // 看到。收起时空闲不订阅；运行中按父会话版本等待派发，仅不支持或失败时退回 20s。
      // 页面不可见时彻底停表（不再留空 tick）；恢复可见时无条件补拉一次（含 trailing
      // 强拉，避免「边沿前的在途请求」用旧数据把边沿吃掉），即使此前没有任何记录、
      // 整段回合都在后台完成，也能补上首次派发。
      const SUBAGENT_DOCK_POLL_MS = 20 * 1000
      function SubagentModelsDock(props) {
        const translate = useTranslation()
        const [snapshot, setSnapshot] = useState(null)
        const [expanded, setExpanded] = useState(null)
        const [failedChild, setFailedChild] = useState(null)
        const dialog = React.useRef(null)
        const triggerRef = React.useRef(null)
        const records = snapshot?.sessionId === props.sessionId ? snapshot?.records ?? [] : []
        const entries = aggregateSubagentRoutes(records)
        const open = entries.length > 0 && expanded === props.sessionId
        const [, setQuota] = useState(null)
        const [quotaState, setQuotaState] = useState('loading')
        const showQuota = open && quotaEnabled()
        const modelsByProvider = new Map()
        if (showQuota) for (const { provider, model } of entries) {
          if (!modelsByProvider.has(provider)) modelsByProvider.set(provider, [])
          modelsByProvider.get(provider).push(model)
        }
        const providers = JSON.stringify([...modelsByProvider.keys()].sort())
        useEffect(() => {
          if (!open) return
          dialog.current?.showModal?.()
          const node = dialog.current
          return () => {
            node?.close?.()
            triggerRef.current?.focus?.({ preventScroll: true })
          }
        }, [open])
        useEffect(() => {
          if (!showQuota) return
          let active = true
          acquireQuota()
          setQuotaState('loading')
          const dispose = quotaStore.subscribe(() => {
            setQuota(quotaStore.getSnapshot())
            setQuotaState('ready')
          })
          fetchQuota(JSON.parse(providers)).then((ok) => {
            if (active) setQuotaState(ok ? 'ready' : 'failed')
          })
          return () => { active = false; dispose(); releaseQuota() }
        }, [showQuota, providers])
        useEffect(() => {
          const sessionId = typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : undefined
          if (sessionId === undefined) return undefined
          retainMountedSession(sessionId)
          return () => releaseMountedSession(sessionId)
        }, [props.sessionId])
        useEffect(() => {
          let cancelled = false
          let pollChain = undefined
          let unsubscribeSessions = null
          let unsubscribeVisibility = null
          const sessionId = typeof props.sessionId === 'string' ? props.sessionId : undefined
          if (sessionId === undefined) {
            setSnapshot(null)
            return undefined
          }
          // 展示一律从缓存条目读取（成功=新数据，失败=旧缓存原样）：瞬时 RPC 失败不闪断。
          const setFromCache = (stale) => {
            const records = dispatchByParent.get(sessionId) ?? []
            setSnapshot({ sessionId, records, stale })
            if (!records.length) setExpanded(null)
          }
          // true=回合进行中，false=空闲，null=宿主没有客户端会话快照服务（退回旧口径）。
          const readRunning = () => {
            try {
              const list = ctx.sessions?.list
              if (list === undefined || typeof list.getSnapshot !== 'function') return null
              const snapshot = list.getSnapshot()
              if (snapshot === undefined || snapshot === null || snapshot.byId === null || typeof snapshot.byId !== 'object') return null
              const row = snapshot.byId[sessionId]
              if (row === undefined) return false
              // 行上没有 running 字段（更老的宿主）= 没有可用的运行态事实，退回旧口径，
              // 不能把「不知道」当成「空闲」。
              return 'running' in row ? row.running === true : null
            } catch (_) {
              return null
            }
          }
          const pageVisible = () => {
            try {
              return typeof document === 'undefined' || document.visibilityState !== 'hidden'
            } catch (_) {
              return true
            }
          }
          let running = readRunning()
          let subscription
          const clearChain = () => {
            subscription?.abort()
            subscription = undefined
            if (typeof pollChain === 'function') pollChain()
            pollChain = undefined
          }
          // 实拉一次：成功后按当前运行态重排轮询链；失败保留旧缓存（不闪断），
          // 由调用方决定是否继续挂链（轮内失败继续、首拉失败静默不常驻）。
          const pullOnce = (force) => refreshSubagentDispatches(sessionId, force === true).then((records) => {
            if (cancelled) return null
            setFromCache(records === null)
            return records
          }).catch(() => {
            if (!cancelled) setFromCache(true)
            return null
          })
          // 边沿强拉：若调用时已有一次在途请求，它会带着「边沿之前」的数据落地——
          // 可见性/回合结束边沿必须再补一次 trailing 强拉，否则这个边沿被旧响应吃掉、
          // 新派发永远看不到（单飞只保证不并发，不保证覆盖新事实）。无在途时不重复拉。
          const pull = (force) => {
            const trailing = force === true && dispatchInflight.has(sessionId)
            const first = pullOnce(force)
            if (!trailing) return first
            return first.then(() => {
              // 在途落地前又切后台/卸载：trailing 强拉一并取消，等下一次可见边沿。
              if (cancelled || !pageVisible()) return null
              return pullOnce(true)
            })
          }
          const tick = () => {
            pollChain = undefined
            if (cancelled) return
            // 页面不可见时彻底停表：后台标签不再空转，避免「hidden 期间的完整回合」
            // 结束后仍把心跳留到前台；恢复可见由 visibilitychange 先补拉一次再重排。
            if (!pageVisible()) return
            // 轮内失败也续链（旧缓存照旧显示，下轮再试）。
            pull(true).then((records) => { if (!cancelled) arm(records === null) })
          }
          const hasActiveDispatch = () => {
            const records = dispatchByParent.get(sessionId) ?? []
            // status 缺失时无法确认已终态（例如更老的宿主快照），保留刷新避免停表漏更新。
            return records.some((row) => row?.status === 'running' || row?.status === undefined || row?.status === null)
          }
          const waitForDispatchChange = (failed) => {
            if (failed) return false
            const revision = revisions.get(sessionId)
            if (typeof revision !== 'string') return false
            const controller = new AbortController()
            subscription = controller
            rpcCall('subagent-dispatch-wait', { parentId: sessionId, revision }, controller.signal).then((result) => {
              if (controller.signal.aborted) return
              if (!result?.ok || !result.value?.changed) return arm(true)
              pull(true).then((records) => { if (!controller.signal.aborted) arm(records === null) })
            }, () => { if (!controller.signal.aborted) arm(true) })
            return true
          }
          const arm = (failed = false) => {
            clearChain()
            // 隐藏时前一次 in-flight 才落地：不得把新定时器带进后台。
            if (cancelled || !pageVisible()) return
            // 详情展开且仍有活动派发：保留 2 秒指标刷新（状态未知同样继续）。
            if (open && hasActiveDispatch()) {
              pollChain = serviceTimer.timeout(tick, 2000)
              return
            }
            if (!open && running === false) return
            // 详情已全部终态也等待新派发；收起空闲停表，运行中等待派发。
            if (waitForDispatchChange(failed)) return
            pollChain = serviceTimer.timeout(tick, SUBAGENT_DOCK_POLL_MS)
          }
          // running 边沿（任意方向都实拉一次）：回合开始立刻看到新派发，回合结束补拉收尾
          // （最后一个派发可能落在上次刷新之后），随后空闲即停表。
          const onSessionsChanged = () => {
            if (cancelled) return
            const next = readRunning()
            if (next === running) return
            running = next
            clearChain()
            // 后台只记账不实拉：回来时的可见性边沿会无条件补拉一次（即使此前没有任何
            // 记录、整段回合都在后台完成，也不会漏掉首次派发）。
            if (!pageVisible()) return
            pull(true).then((records) => { if (!cancelled) arm(records === null) })
          }
          // 可见性边沿：隐藏即停表；恢复可见无条件补拉一次再按当前运行态重排。
          // 这是「后台完整回合/后台首次派发」的兜底——不依赖 running 边沿是否被完整观察到。
          const onVisibilityChange = () => {
            if (cancelled) return
            if (!pageVisible()) {
              clearChain()
              return
            }
            clearChain()
            pull(true).then((records) => { if (!cancelled) arm(records === null) })
          }
          const unsubscribeReset = ctx.on('connection/reset', onVisibilityChange)
          try {
            const list = ctx.sessions?.list
            if (list !== undefined && typeof list.subscribe === 'function') unsubscribeSessions = list.subscribe(onSessionsChanged)
          } catch (_) {
            unsubscribeSessions = null
          }
          try {
            if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
              document.addEventListener('visibilitychange', onVisibilityChange)
              unsubscribeVisibility = () => document.removeEventListener('visibilitychange', onVisibilityChange)
            }
          } catch (_) {
            unsubscribeVisibility = null
          }
          // 首拉只发一次（旧实现同一 tick 发两次）；后台挂载不拉，交给可见性边沿。
          // 成功才起链，宿主不可用时静默、不常驻定时器（重进会话或页面刷新后自愈）。
          if (pageVisible()) pull(open).then((records) => { if (!cancelled && (open || records !== null)) arm() })
          return () => {
            cancelled = true
            clearChain()
            unsubscribeReset?.()
            if (typeof unsubscribeSessions === 'function') unsubscribeSessions()
            if (typeof unsubscribeVisibility === 'function') unsubscribeVisibility()
          }
        }, [props.sessionId, open])
        useEffect(() => { setExpanded(null); setFailedChild(null) }, [props.sessionId])
        // 挂输入卡下方 dock 行（conversation.composer.dock 槽位）：给父 dock 幂等打标
        // data-dshsvc-subagent-dock，替代 CSS :has() 选择器降低流式输出样式重算开销。
        // 必须位于条件 return null 之前，严格遵守 React Hooks 调用顺序不变量。
        useEffect(() => {
          if (!entries.length) return undefined
          const dock = triggerRef.current?.closest?.('[class*="uV2eYG_dock"]') ?? null
          if (!dock) return undefined
          try { dock.setAttribute('data-dshsvc-subagent-dock', '') } catch (_) {}
          return () => {
            try { dock.removeAttribute('data-dshsvc-subagent-dock') } catch (_) {}
          }
        }, [entries.length])
        if (!entries.length) return null
        const text = subagentRouteListText(entries)
        const h = React.createElement
        const title = translate('subagent.dock.details')
        const close = () => { setExpanded(null); setFailedChild(null) }
        const workspace = open && ctx.get?.('uiWorkspace')
        const openChild = (childId) => {
          try {
            // 未打开过的子会话可能不在会话列表中；支持地址的宿主按直接父子关系读取历史。
            const target = typeof ctx.sessions?.subagentAddress === 'function'
              ? ctx.sessions.subagentAddress(childId) ?? { parentSessionId: props.sessionId, childSessionId: childId, mode: 'unknown' }
              : childId
            workspace.openSession(target)
            close()
          } catch (_) { setFailedChild(childId) }
        }
        const secondary = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12 }
        const separator = '1px solid var(--dsw-alias-border-l1)'
        const count = (value) => Number.isFinite(value) ? value.toLocaleString() : '—'
        const panel = open && h('dialog', {
          ref: dialog, 'data-testid': 'subagent-details', 'aria-label': title,
          onCancel: close, onClick: (event) => { if (event.target === event.currentTarget) close() },
          style: { margin: 'auto', padding: 0, width: 'min(420px, calc(100vw - 32px))', maxHeight: '70dvh', overflowY: 'auto',
            color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-specific-menu)', borderRadius: 12,
            border: separator, boxShadow: 'var(--dsw-shadow-lv3)',
            textAlign: 'left', whiteSpace: 'normal', overflowWrap: 'anywhere', fontSize: 13, lineHeight: '20px' },
        }, h('div', { style: { position: 'sticky', top: 0, zIndex: 1, background: 'var(--dsw-specific-menu)', padding: '8px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
          h('strong', null, `${title} · ${records.length}`),
          h('button', { type: 'button', onClick: close, 'data-testid': 'subagent-close', 'aria-label': translate('subagent.dock.close'),
            style: { background: 'transparent', border: 0, color: 'inherit', cursor: 'pointer', fontSize: 20, width: 32, height: 32 } }, '×')),
        snapshot.stale && h('div', { style: { padding: '0 14px' } }, translate('subagent.dock.stale')),
        ...[...records].sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running')).map((row) => {
          const ms = row.elapsedMs
          const elapsed = ms == null ? '—' : `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`
          const statusColor = row.status === 'running' ? 'var(--dsw-alias-brand-text)' : row.status === 'error' ? 'var(--dsw-alias-state-error-primary)' : secondary.color
          const name = row.name || row.childId
          const label = row.label && row.label !== name ? `${name} · ${row.label}` : name
          const canOpen = typeof workspace?.openSession === 'function' && typeof row.childId === 'string' && row.childId.trim() && row.childId !== props.sessionId
          return h('section', { key: row.childId, 'data-dsh-service-subagent-entry': canOpen || undefined,
            style: { position: 'relative', padding: '8px 14px', borderTop: separator } },
            h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8 } },
              h('strong', { style: { flex: 1, minWidth: 0 } }, canOpen ? h('button', {
                type: 'button', 'data-dsh-service-subagent-open': true, 'data-testid': `subagent-open-${row.childId}`,
                title: translate('subagent.dock.open'), 'aria-label': `${translate('subagent.dock.open')} · ${label}`,
                onClick: () => openChild(row.childId),
              }, h('span', { style: { minWidth: 0 } }, label),
              h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, style: { flexShrink: 0, color: secondary.color } },
                h('path', { d: 'M6 3.5 10.5 8 6 12.5', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' }))) : label),
              h('span', { style: { color: statusColor, maxWidth: '45%' } }, translate(`subagent.dock.${row.status || 'unknown'}`)),
              h('span', { style: { ...secondary, flexShrink: 0, fontVariantNumeric: 'tabular-nums' }, title: translate('subagent.dock.elapsed') }, elapsed)),
            failedChild && failedChild === row.childId && h('div', { role: 'alert', style: { color: 'var(--dsw-alias-state-error-primary)' } }, translate('subagent.dock.openFailed')),
            h('div', { style: secondary }, subagentRouteListText([row]),
              ['routed', 'explicit', 'inherited', 'default'].includes(row.source)
                ? ` · ${translate(`subagent.dock.source.${row.source}`)}` : null),
            (row.totalTokens != null || row.inputTokens != null || row.outputTokens != null) && h('div', { style: secondary },
              [row.totalTokens != null && `${count(row.totalTokens)} tok`, row.inputTokens != null && `${translate('usage.input')} ${count(row.inputTokens)}`,
                row.outputTokens != null && `${translate('usage.output')} ${count(row.outputTokens)}`].filter(Boolean).join(' · ')))
        }),
        showQuota && h('footer', { style: { padding: '10px 14px', borderTop: separator, display: 'grid', gap: 6, gridTemplateColumns: 'minmax(0, 1fr)' } },
          h('strong', null, translate('subagent.dock.quota')),
          quotaState === 'loading' ? translate('quota.refreshing') : quotaState === 'failed' ? translate('subagent.dock.quotaFailed') :
            [...modelsByProvider].map(([provider, models]) => h('div', { key: provider },
              h('div', { style: secondary }, provider), renderAgentQuota(provider, models, translate)))))
        const trigger = h('button', {
          ref: triggerRef, type: 'button', title, 'aria-haspopup': 'dialog', 'aria-expanded': open,
          'aria-label': `${translate('subagent.dock.label')}${text}`,
          onClick: () => setExpanded(open ? null : props.sessionId),
          'data-testid': 'subagent-models-dock',
          'data-dsh-service-subagent-models-dock': true,
          style: {
            boxSizing: 'border-box',
            cursor: 'pointer', border: 0, fontFamily: 'inherit',
            width: 'fit-content', minWidth: 0,
            textAlign: 'center',
            fontSize: '12px',
            lineHeight: '18px',
            color: 'var(--dsh-svc-text-muted, var(--dsw-alias-label-secondary, #6b7280))',
            padding: '0 4px',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            maxWidth: '100%',
          },
        }, h('svg', {
          width: 16, height: 16, 'aria-hidden': true, 'data-icon': 'dsw-icon-agents-outline-regular',
          style: { display: 'inline-block', verticalAlign: 'middle', marginRight: 4 },
        }, h('use', { href: '#dsw-icon-agents-outline-regular' })), text)
        // 只有布局容器占整行；按钮的悬停、焦点和点击范围均随文字收缩。
        return h('div', {
          'data-dsh-service-subagent-row': true, 'data-testid': 'subagent-models-row',
          style: { display: 'flex', justifyContent: 'center', order: 1, minWidth: 0, maxWidth: '100%' },
        }, trigger, panel)
      }
  return { SubagentModelsDock }
}
