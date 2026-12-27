// 客户端半分片：版本/重启流子系统——恢复(recovery)·重启流·运行环境·已装版本四组共享状态机、
// 版本快照拉取、进程身份同步、升级在途闸、semver 工具与 Service/Restart 覆盖层、RestartSection。
// 分片不是模块——按 scripts/client-source.mjs 清单拼接成同一个 factory 作用域；正文与拆分前
// 逐字节一致。upgradeInFlight/runtimeEnvState 两个 let 的区域外读写经访问器暴露
// （isUpgradeInFlight/setUpgradeInFlight/getRuntimeEnvState），let 本体留在厂内保持单事实源。
function createVersionRestartFlow({ serviceTimer, ctx, rpcCall, t, useTranslation, restartNavToggle, SvcPageHeader, SvcSectionHeader, SvcShortcutToggle }) {
  const { useState, useEffect } = React
      const recoveryListeners = new Set()
      let recoveryState = { status: 'idle', elapsedMs: 0 }
      let recoveryGeneration = 0

      const setRecoveryState = (next) => {
        recoveryState = next
        for (const listener of recoveryListeners) listener(next)
      }

      // 重启流程共享状态：设置面板「重启」标签与专属设置页共用同一份 stage/activity/busy/error，
      // 触发路径（两段式确认、强制重启、恢复浮层）完全一致。
      const restartFlowListeners = new Set()
      let restartFlow = { stage: 0, activity: null, busy: false, error: null }
      const setRestartFlow = (next) => {
        restartFlow = next
        for (const listener of restartFlowListeners) listener(next)
      }
      const useRestartFlow = () => {
        const [snapshot, setSnapshot] = useState(restartFlow)
        useEffect(() => {
          restartFlowListeners.add(setSnapshot)
          setSnapshot(restartFlow)
          return () => restartFlowListeners.delete(setSnapshot)
        }, [])
        return snapshot
      }

      // 运行环境（version RPC 随 instanceId 返回）：概览展示、升级前置确认与重启警告共用。
      // null = 宿主未返回该字段（旧版本）或尚未拉取，一切行为静默退回现状。
      const runtimeEnvListeners = new Set()
      let runtimeEnvState = null
      const setRuntimeEnvState = (next) => {
        runtimeEnvState = next
        for (const listener of runtimeEnvListeners) listener(next)
      }
      const useRuntimeEnv = () => {
        const [snapshot, setSnapshot] = useState(runtimeEnvState)
        useEffect(() => {
          runtimeEnvListeners.add(setSnapshot)
          setSnapshot(runtimeEnvState)
          return () => runtimeEnvListeners.delete(setSnapshot)
        }, [])
        return snapshot
      }
      // 宿主字段按形状校验后才入库：manualStartLikely 必须 boolean、supervisorKind 缺省或 string，
      // 形状不对按「旧宿主无该字段」降级，绝不让坏值悄悄关掉确认门。electronShell 是桌面端
      // （DSH Desktop）标记：只在严格等于 true 时成立，其余一律按非桌面端处理（旧宿主无该字段）。
      const applyVersionRuntimeEnv = (value) => {
        const env = value ? value.runtimeEnv : undefined
        if (env === null || typeof env !== 'object') return
        if (typeof env.manualStartLikely !== 'boolean') return
        if (env.supervisorKind !== undefined && env.supervisorKind !== null && typeof env.supervisorKind !== 'string') return
        setRuntimeEnvState({ platform: typeof env.platform === 'string' ? env.platform : '', supervisorKind: env.supervisorKind === undefined || env.supervisorKind === null ? null : env.supervisorKind, manualStartLikely: env.manualStartLikely, electronShell: env.electronShell === true })
      }
      // 磁盘已安装版本（与 runtimeEnv 同随 version RPC 返回）：运行中的 pluginVersion 要等进程
      // 重启才变，磁盘版本升级落地即变——两者不一致 = 「已装好、待重启生效」。null = 旧宿主
      // 未返回该字段或尚未拉取，一律静默退回现状。
      const installedVersionListeners = new Set()
      let installedVersionState = null
      const setInstalledVersionState = (next) => {
        installedVersionState = next
        for (const listener of installedVersionListeners) listener(next)
      }
      const useInstalledVersion = () => {
        const [snapshot, setSnapshot] = useState(installedVersionState)
        useEffect(() => {
          installedVersionListeners.add(setSnapshot)
          setSnapshot(installedVersionState)
          return () => installedVersionListeners.delete(setSnapshot)
        }, [])
        return snapshot
      }
      // 形状校验后才入库（非空字符串、无空白、长度上限）：坏值视同旧宿主，
      // 绝不让坏值把界面误判成「已装好待重启」而收起升级按钮。
      const applyInstalledVersion = (value) => {
        const raw = value ? value.installedVersion : undefined
        const next = typeof raw === 'string' && raw.length > 0 && raw.length <= 64 && !/\s/.test(raw) ? raw : null
        if (next !== installedVersionState) setInstalledVersionState(next)
      }
      // version 快照全插件只取一次：ServicePanel 与左列入口无论谁先挂载都共享同一请求，
      // 升级前取 instanceId/运行环境也复用它。失败清缓存，下一个消费者重试。
      let versionSnapshotPromise = null
      // 在飞标记：刷新请求不能把「同一 tick 里刚发出、还没回来」的那次请求丢掉重发。
      let versionSnapshotPending = false
      const fetchVersionSnapshot = () => {
        if (versionSnapshotPromise === null) {
          versionSnapshotPending = true
          versionSnapshotPromise = rpcCall('version', {})
            .then((res) => {
              if (res && res.ok) {
                applyVersionRuntimeEnv(res.value)
                applyInstalledVersion(res.value)
              }
              return res
            })
            .catch(() => {
              versionSnapshotPromise = null
              return null
            })
            .finally(() => {
              versionSnapshotPending = false
            })
        }
        return versionSnapshotPromise
      }
      // 升级落地后必须重取：缓存快照里的 installedVersion 还是升级前那份，不刷新就还会
      // 显示升级按钮（用户报的「以为没升级成功」，2026-09-12）。在飞时不弃旧重发，
      // 但要等它落地后再实拉一次：两次贴着落地的请求只多付一次往返，绝不让「升级后仍读到
      // 升级前的事实」的旧结果顶掉新状态。
      const refreshVersionSnapshot = () => {
        if (!versionSnapshotPending) {
          versionSnapshotPromise = null
          return fetchVersionSnapshot()
        }
        return versionSnapshotPromise.then(() => {
          versionSnapshotPromise = null
          return fetchVersionSnapshot()
        })
      }
      // 页面加载时的进程身份基线：/restart 是**宿主命令**（commands.register → exit(42)），
      // 不经过客户端「重启」按钮，客户端拿不到 previousInstanceId；于是每个连接世代建立时
      // 重取一次 instanceId，与基线比对——不同即新进程已起，照按钮那条路刷新页面。
      // 基线不能懒取：用户在对话里敲 /restart 时设置面板通常从未打开过，那时也必须已有基线。
      // 判据仍然只有一条：instanceId 变化 = 新进程；断线重连本身绝不触发刷新（AGENTS.md 不变量）。
      let bootInstanceId = null
      const syncProcessIdentity = async (fresh) => {
        // 重连时必须实拉（缓存里那份还是老进程的）。但**基线建立之前**的 reset 一律复用共享
        // 快照：那次 reset 只是本次连接自己的世代建立，instanceId 不可能变；此时实拉等于
        // 启动期把同一个 version 请求发两遍（8 ms + 199 ms 两条资源条目）。
        const res = await (fresh === true && bootInstanceId !== null ? refreshVersionSnapshot() : fetchVersionSnapshot())
        const nextInstanceId = res && res.ok ? res.value && res.value.instanceId : undefined
        if (typeof nextInstanceId !== 'string' || nextInstanceId.length === 0) return
        if (bootInstanceId === null) {
          bootInstanceId = nextInstanceId
          return
        }
        if (nextInstanceId !== bootInstanceId) window.location.reload()
      }
      // 升级执行中标志放在 factory 作用域：闭包状态挡不住同一 tick 的重入，跨渲染的新闭包
      // 也各自持有独立的 false，只有插件级可变标志能同时覆盖两种情况。
      let upgradeInFlight = false
      const validActivity = value => Array.isArray(value?.items) && value.hasActive === (value.items.length > 0)
        && value.items.every(item => item && typeof item.type === 'string' && typeof item.label === 'string' && typeof item.status === 'string')
      const checkRestart = async () => {
        if (restartFlow.busy || restartFlow.stage !== 0) return
        setRestartFlow({ ...restartFlow, busy: true, error: null })
        try {
          const res = await rpcCall('activity', {})
          if (!res?.ok || !validActivity(res.value)) {
            console.error('dsh-service: activity check failed', res?.error)
            throw new Error(t('error.activity'))
          }
          const nextActivity = res.value
          setRestartFlow({ ...restartFlow, activity: nextActivity, stage: nextActivity.hasActive ? 3 : 1, busy: false, error: null })
        } catch (err) {
          setRestartFlow({ ...restartFlow, error: err && err.message ? String(err.message) : String(err), stage: 0, busy: false })
        }
      }
      const restartWeb = async (force) => {
        if (restartFlow.busy || restartFlow.stage !== (force ? 3 : 1)) return
        setRestartFlow({ ...restartFlow, busy: true, error: null })
        try {
          const res = await rpcCall('web', { force: force === true })
          if (res && res.ok === false) {
            if (res.error === 'active-work' && validActivity(res.value) && res.value.hasActive) {
              setRestartFlow({ ...restartFlow, activity: res.value, stage: 3, busy: false, error: null })
              return
            }
            console.error('dsh-service: restart failed', res.error)
            throw new Error(t('error.restart'))
          }
          const previousInstanceId = res && res.value ? res.value.instanceId : undefined
          // 桌面端（与终端手动启动同理）：宿主不退出 ⇒ 不会出现新实例。启动恢复轮询只会白等
          // 60 秒再报超时，故直接进「已发出」终态，由卡片示桌面端/手动重启指引。
          if (res && res.value && res.value.requiresManualRestart === true) {
            setRestartFlow({ ...restartFlow, stage: 2, busy: false, error: null })
            return
          }
          if (typeof previousInstanceId !== 'string' || previousInstanceId.length === 0) {
            throw new Error(t('error.instance'))
          }
          setRestartFlow({ ...restartFlow, stage: 2, busy: false, error: null })
          startRecovery(previousInstanceId).catch((err) => console.error('dsh-service: recovery failed', err))
        } catch (err) {
          setRestartFlow({ ...restartFlow, error: err && err.message ? String(err.message) : String(err), stage: 0, busy: false })
        }
      }

      const useRecoveryState = () => {
        const [snapshot, setSnapshot] = useState(recoveryState)
        useEffect(() => {
          recoveryListeners.add(setSnapshot)
          setSnapshot(recoveryState)
          return () => recoveryListeners.delete(setSnapshot)
        }, [])
        return snapshot
      }

      const startRecovery = async (previousInstanceId) => {
        const generation = ++recoveryGeneration
        let elapsedMs = 0
        let delayMs = 1000
        setRecoveryState({ status: 'waiting', elapsedMs })

        while (elapsedMs < 60000 && generation === recoveryGeneration) {
          const waitMs = Math.min(delayMs, 60000 - elapsedMs)
          try {
            await serviceTimer.timeout(waitMs)
          } catch (_) {
            return
          }
          if (generation !== recoveryGeneration) return

          elapsedMs += waitMs
          setRecoveryState({ status: 'waiting', elapsedMs })
          try {
            const res = await rpcCall('version', {})
            const nextInstanceId = res && res.ok ? res.value && res.value.instanceId : undefined
            if (typeof nextInstanceId === 'string' && nextInstanceId.length > 0 && nextInstanceId !== previousInstanceId) {
              window.location.reload()
              return
            }
          } catch (_) {}

          if (elapsedMs >= 60000) {
            setRecoveryState({ status: 'timeout', elapsedMs })
            return
          }
          delayMs = Math.min(delayMs * 2, 10000)
        }
      }

      ctx.effect(() => () => {
        recoveryGeneration += 1
        recoveryListeners.clear()
        restartFlowListeners.clear()
        runtimeEnvListeners.clear()
      }, 'dsh-service recovery')

      // 宿主命令重启（对话里的 /restart）没有客户端发起方：新进程上线时 connection 会起一个
      // 新世代并广播 connection/reset，这里借此比对 instanceId 完成「自动刷新」——
      // 与「重启」按钮的恢复轮询同判据、同结果（按钮路径仍走轮询，两条路互不干扰）。
      ctx.effect(() => {
        const dispose = ctx.on('connection/reset', () => { syncProcessIdentity(true).catch(() => {}) })
        syncProcessIdentity(false).catch(() => {})
        return dispose
      }, 'dsh-service process identity')

      const parseSemver = (value) => {
        if (typeof value !== 'string') return null
        const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value)
        if (!match) return null
        return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] ? match[4].split('.') : null }
      }
      const semverIdentifier = (id) => (/^\d+$/.test(id) ? Number(id) : id)
      const compareSemver = (a, b) => {
        const pa = parseSemver(a)
        const pb = parseSemver(b)
        if (!pa || !pb) return null
        for (const key of ['major', 'minor', 'patch']) {
          if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1
        }
        if (pa.pre === null && pb.pre === null) return 0
        if (pa.pre === null) return 1
        if (pb.pre === null) return -1
        const length = Math.min(pa.pre.length, pb.pre.length)
        for (let i = 0; i < length; i += 1) {
          const ia = semverIdentifier(pa.pre[i])
          const ib = semverIdentifier(pb.pre[i])
          if (ia === ib) continue
          if (typeof ia === 'number' && typeof ib === 'number') return ia < ib ? -1 : 1
          if (typeof ia === 'string' && typeof ib === 'string') return ia < ib ? -1 : 1
          return typeof ia === 'number' ? -1 : 1
        }
        return pa.pre.length < pb.pre.length ? -1 : pa.pre.length === pb.pre.length ? 0 : 1
      }

      function ServiceOverlay() {
        const recovery = useRecoveryState()
        const translate = useTranslation()
        if (recovery.status === 'idle') return null

        const timedOut = recovery.status === 'timeout'
        return React.createElement('div', {
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 10000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            background: 'rgba(12, 14, 20, 0.72)',
            backdropFilter: 'blur(4px)',
            pointerEvents: 'auto',
          },
        },
        React.createElement('div', {
          style: {
            width: 'min(420px, 100%)',
            padding: '24px',
            borderRadius: '12px',
            background: 'var(--dsw-alias-bg-overlay)',
            color: 'var(--dsw-alias-label-primary)',
            border: '1px solid var(--dsw-alias-border-l2)',
            boxShadow: '0 18px 60px rgba(0,0,0,0.35)',
            textAlign: 'center',
          },
        },
        React.createElement('div', { style: { fontSize: '18px', fontWeight: 700, marginBottom: '10px' } },
          translate(timedOut ? 'recovery.timeout.title' : 'recovery.waiting.title')),
        React.createElement('p', { style: { margin: 0, fontSize: '13px', lineHeight: 1.7, color: 'var(--dsw-alias-label-secondary)' } },
          timedOut
            ? translate('recovery.timeout.body')
            : translate('recovery.waiting.body', { seconds: Math.floor(recovery.elapsedMs / 1000) })),
        timedOut
          ? React.createElement('button', {
              className: svcButtonClass('ghost') + ' dshsvc-btn--row',
              style: { marginTop: '16px', padding: '7px 16px' },
              onClick: () => window.location.reload(),
            }, translate('recovery.manual'))
          : null))
      }

      function RestartOverlay() {
        return React.createElement(ServiceOverlay, null)
      }

      // 重启区块：设置面板「重启」标签与设置页左列底部的专属入口共用，状态取自共享重启流。
      // showNavToggle 仅「重启」标签传入：控制设置页左列入口是否显示（默认关闭）。
      function RestartSection({ showNavToggle, standalone = false }) {
        const translate = useTranslation()
        const flow = useRestartFlow()
        const runtimeEnv = useRuntimeEnv()
        const desktopManaged = runtimeEnv !== null && runtimeEnv.electronShell === true
        // 左列专属入口可能先于「服务控制」面板挂载：走共享 version 快照（与面板同一次请求）。
        useEffect(() => {
          fetchVersionSnapshot()
        }, [])
        const [navEnabled, setNavEnabled] = restartNavToggle.useEnabled()
        const dangerClass = svcButtonClass('danger')
        const dangerGhostClass = svcButtonClass('dangerGhost')
        const ghostClass = svcButtonClass('ghost')
        const row = { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '12px', flexWrap: 'wrap' }
        const hint = { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px', lineHeight: 1.5 }
        const card = svcCardStyle()
        const displaySurface = svcSurfaceStyle()
        const sectionTitle = { fontSize: '16px', fontWeight: 600, margin: '0 0 12px', color: 'var(--dsw-alias-label-primary)' }
        const navSwitch = showNavToggle === true
          ? (SvcShortcutToggle
              ? React.createElement(SvcShortcutToggle, { testId: 'restart-nav-switch', label: translate('restart.navToggle'), hint: translate('restart.navToggleHint'), checked: navEnabled, onToggle: () => setNavEnabled(!navEnabled) })
              : React.createElement(SvcSwitch, { testId: 'restart-nav-switch', ariaLabel: translate('restart.navToggle'), title: translate('restart.navToggle'), checked: navEnabled, onClick: () => setNavEnabled(!navEnabled) }))
          : null
        const renderSectionHeader = () => {
          if (standalone === true) return null
          return SvcSectionHeader
            ? React.createElement(SvcSectionHeader, { title: translate(desktopManaged ? 'restart.desktopTitle' : 'restart.title'), action: navSwitch })
            : React.createElement('div', { style: sectionTitle }, translate(desktopManaged ? 'restart.desktopTitle' : 'restart.title'))
        }
        const wrapStandalone = (inner) => {
          if (standalone !== true) return inner
          const title = translate(desktopManaged ? 'restart.desktopTitle' : 'restart.title')
          const headerNode = SvcPageHeader
            ? React.createElement(SvcPageHeader, { title })
            : React.createElement('header', { 'data-testid': 'svc-page-header', className: 'dshsvc-page-header' },
                React.createElement('div', { className: 'dshsvc-page-header-row' },
                  React.createElement('h2', { className: 'dshsvc-page-title', style: { margin: 0, fontSize: '18px', fontWeight: 700, lineHeight: 1.4, color: 'var(--dsh-svc-text)' } }, title)))
          return React.createElement('div', { 'data-dshsvc-root': '', className: 'dshsvc-page' },
            headerNode,
            React.createElement('div', { style: { padding: '14px 2px 2px', color: 'var(--dsw-alias-label-primary)' } }, inner))
        }

        // 桌面端不能由插件重启：只保留说明卡片，不显示重启按钮、确认门或活动检查。
        if (desktopManaged) {
          return wrapStandalone(React.createElement('div', { 'data-testid': 'restart-card', style: card },
            renderSectionHeader(),
            React.createElement('div', { 'data-testid': 'restart-desktop-guidance', style: { ...displaySurface, padding: '16px', background: 'var(--dsh-svc-card-bg)', borderRadius: '12px', display: 'grid', gap: '8px', minWidth: 0, overflowWrap: 'anywhere' } },
              React.createElement('p', { style: { margin: 0, fontSize: '13px', lineHeight: 1.6 } }, translate('restart.desktopGuidanceBody')),
              React.createElement('p', { 'data-testid': 'restart-desktop-guidance-steps', style: { margin: 0, fontSize: '13px', lineHeight: 1.6 } }, translate('restart.desktopGuidanceSteps')),
              React.createElement('p', { style: { ...hint, marginTop: 0 } }, translate('restart.desktopGuidanceNote')))))
        }

        // 重启后提示：手动启动环境不会自动拉起，等待文案换成指引；托管环境仍示「服务恢复后自动刷新」。
        if (flow.stage === 2) {
          return wrapStandalone(React.createElement('div', { 'data-testid': 'restart-card', style: card },
            renderSectionHeader(),
            React.createElement('p', { role: 'status', style: { margin: 0, fontSize: '16px', fontWeight: 650 } }, translate('restart.sent')),
            React.createElement('p', { style: hint }, translate(runtimeEnv !== null && runtimeEnv.manualStartLikely === true ? 'restart.sentManualHint' : 'restart.sentHint'))))
        }

        const activityLabels = {
          agent: translate('activity.agent'),
          job: translate('activity.job'),
          terminal: translate('activity.terminal'),
        }
        const activityItems = flow.activity && Array.isArray(flow.activity.items) ? flow.activity.items : []
        // 疑似终端手动启动：确认前就把「退出后无人拉起」讲清楚（两段式确认的后果清单）。
        const manualWarn = runtimeEnv !== null && runtimeEnv.manualStartLikely === true
          ? React.createElement('p', { 'data-testid': 'restart-manual-warn', style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-warn-primary)', margin: '6px 0 0' }) }, translate('restart.manualWarn'))
          : null
        const activityWarning = flow.stage === 3
          ? React.createElement('div', { role: 'alert', 'data-testid': 'restart-activity-warning', style: { marginTop: '12px', padding: '10px 12px', borderRadius: '6px', background: 'rgba(211,51,51,0.1)', border: '1px solid rgba(211,51,51,0.35)' } },
              React.createElement('p', { style: { margin: '0 0 8px', color: 'var(--dsw-alias-state-error-primary)', fontSize: '13px', fontWeight: 600 } },
                translate('activity.warning', { count: activityItems.length })),
              React.createElement('ul', { style: { margin: 0, paddingLeft: '20px', fontSize: '12px', lineHeight: 1.7 } },
                activityItems.map((item) => React.createElement('li', { key: item.type + ':' + item.id },
                  translate('activity.item', {
                    type: activityLabels[item.type] || item.type,
                    label: item.label,
                    status: item.status,
                  }))))
            )
          : null

        // 重启按钮区块
        return wrapStandalone(React.createElement('div', { 'data-testid': 'restart-card', style: card },
          renderSectionHeader(),
          React.createElement('div', { 'data-testid': 'restart-region', className: 'dshsvc-restart-region', style: { ...displaySurface, padding: '16px', background: 'var(--dsh-svc-card-bg)', borderRadius: '12px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,350px),1fr))', gap: '18px', overflowWrap: 'anywhere' } },
            React.createElement('section', { 'data-testid': 'restart-impact', style: { minWidth: 0, padding: 0 } },
              React.createElement('h3', { style: sectionTitle }, translate('restart.impact')),
              React.createElement('p', { style: { margin: 0, fontSize: '13px', lineHeight: 1.6 } }, translate('restart.description')),
              manualWarn),
            React.createElement('section', { 'data-testid': 'restart-check', className: 'dshsvc-restart-check', 'aria-busy': flow.busy, style: { minWidth: 0, borderInlineStart: '3px solid var(--dsh-svc-border-strong)', paddingInlineStart: '16px' } },
              React.createElement('h3', { style: sectionTitle }, translate('restart.checkTitle')),
              flow.stage === 0 ? React.createElement('p', { style: hint }, translate('restart.beforeCheck')) : null,
              flow.stage === 1 ? React.createElement('p', { role: 'status', style: hint }, translate(manualWarn ? 'restart.idleManual' : 'restart.idleHint')) : null,
              activityWarning,
              flow.error ? React.createElement('p', { role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, String(flow.error)) : null,
              React.createElement('div', { style: row },
              flow.stage === 0
                ? React.createElement('button', { className: dangerGhostClass, 'data-variant': 'dangerGhost', onClick: checkRestart, disabled: flow.busy }, translate(flow.busy ? 'update.checking' : 'restart.button'))
                : flow.stage === 1
                  ? [
                      React.createElement('button', { key: 'confirm', className: dangerClass, 'data-variant': 'danger', onClick: () => restartWeb(false), disabled: flow.busy }, translate(flow.busy ? 'restart.sending' : 'restart.confirm')),
                      React.createElement('button', { key: 'cancel', className: ghostClass, onClick: () => setRestartFlow({ ...restartFlow, activity: null, stage: 0, busy: false, error: null }), disabled: flow.busy }, translate('restart.cancel')),
                    ]
                  : flow.stage === 3
                    ? [
                        React.createElement('button', { key: 'force', className: dangerClass, 'data-variant': 'danger', onClick: () => restartWeb(true), disabled: flow.busy }, translate(flow.busy ? 'restart.sending' : 'restart.force')),
                        React.createElement('button', { key: 'cancel', className: ghostClass, onClick: () => setRestartFlow({ ...restartFlow, activity: null, stage: 0, busy: false, error: null }), disabled: flow.busy }, translate('restart.cancel')),
                      ]
                    : null
              )))))
      }
  // 区域外读写 upgradeInFlight/runtimeEnvState 两个 let 的访问器：let 本体留在厂内单事实源，
  // ServicePanel 升级两段式与健康快照经此跨界（原裸赋值/裸读的等价替换）。
  const isUpgradeInFlight = () => upgradeInFlight
  const setUpgradeInFlight = (value) => { upgradeInFlight = value }
  const getRuntimeEnvState = () => runtimeEnvState
  return { RestartOverlay, RestartSection, compareSemver, fetchVersionSnapshot, refreshVersionSnapshot, startRecovery, useInstalledVersion, useRestartFlow, useRuntimeEnv, isUpgradeInFlight, setUpgradeInFlight, getRuntimeEnvState }
}
