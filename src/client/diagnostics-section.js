    // 维护页「健康诊断」子页组件（检查项清单、异常插件重启、权限深检与修复、兼容自检卡）：
    // 自 ServicePanel 拆出并下沉诊断页本地交互与确认状态。
    function createDiagnosticsSection({ rpcCall, useTranslation, controlGlyph }) {
      const { useState } = React
      function DiagnosticsSection({
        features, diagnostics, diagnosticsBusy, diagnosticsFailed, runDiagnostics,
        permissions, setPermissions, permissionError, setPermissionError,
        windowsAcl, permissionAbnormal, permissionWarning, diagnosticDetail,
        versionCompat, card, displaySurface, hint, sectionTitle,
      }) {
        const translate = useTranslation()
        // v1.3 插件健康检查：失败插件「重新加载」两段式（确认条目/忙碌条目/错误文案）。
        const [pluginConfirmEntry, setPluginConfirmEntry] = useState(null)
        const [pluginBusyEntry, setPluginBusyEntry] = useState(null)
        const [pluginRestartError, setPluginRestartError] = useState(null)
        const [permissionConfirm, setPermissionConfirm] = useState(false)
        const [permissionBusy, setPermissionBusy] = useState(false)
        const [permissionDetails, setPermissionDetails] = useState(false)
        // v0.39：权限与修复默认折叠（确认规格：汇总 → 两行检查清单 → 折叠权限/深检/修复区）。
        const [permissionOpen, setPermissionOpen] = useState(false)
        const [permissionDeep, setPermissionDeep] = useState(null)
        const [permissionDeepBusy, setPermissionDeepBusy] = useState(false)
        // v1.3 插件失败状态映射：稳定码走词典；restart-failed 码带底层原文（宿主并入 message）。
        const mapPluginRestartError = (error) => {
          const message = typeof error === 'string' && error.length > 0 ? error : 'internal-error'
          if (message.startsWith('restart-failed:')) {
            const detail = message.slice('restart-failed:'.length).trim()
            const base = translate('plugin.error.restart-failed')
            return translate('plugin.restartFailed', { detail: detail === '' ? base : `${base}（${detail}）` })
          }
          const known = {
            'unknown-plugin': 'plugin.error.unknown-plugin',
            'loader-unavailable': 'plugin.error.loader-unavailable',
            'plugin-disabled': 'plugin.error.plugin-disabled',
            'not-failed': 'plugin.error.not-failed',
          }
          const key = known[message]
          return translate('plugin.restartFailed', { detail: key === undefined ? message : translate(key) })
        }

        const restartPlugin = async (entry) => {
          if (entry === null || typeof entry !== 'object' || pluginBusyEntry !== null) return
          setPluginBusyEntry(entry.entryId)
          setPluginRestartError(null)
          try {
            const res = await rpcCall('plugin-restart', { entryId: entry.entryId })
            if (!res || res.ok !== true) throw Object.assign(new Error('plugin restart failed'), { code: res?.error })
            setPluginConfirmEntry(null)
            // 成功即强刷诊断：失败行换成新相位（仍失败则错误原文更新为新一次启动的报错）。
            await runDiagnostics(true)
          } catch (error) {
            setPluginConfirmEntry(null)
            setPluginRestartError(mapPluginRestartError(error?.code ?? String(error?.message || error)))
          } finally {
            setPluginBusyEntry(null)
          }
        }
        const deepCheckPermissions = async () => {
          if (!permissions || permissions.supported !== true) return
          setPermissionDeepBusy(true)
          setPermissionError(null)
          try {
            const res = await rpcCall('permissions-deep', { planId: permissions.planId })
            if (!res || res.ok === false) throw new Error('deep permission check failed')
            setPermissionDeep(res.value)
          } catch (_) {
            setPermissionError(translate('permissions.error'))
          } finally {
            setPermissionDeepBusy(false)
          }
        }

        const repairPermissions = async () => {
          if (!permissions || permissions.supported !== true) return
          setPermissionBusy(true)
          setPermissionError(null)
          try {
            const res = await rpcCall('permissions-repair', { planId: permissions.planId })
            if (!res || res.ok === false) throw new Error('permission repair failed')
            setPermissions(res.value)
            setPermissionDeep(null)
            setPermissionConfirm(false)
          } catch (_) {
            setPermissionError(translate('permissions.error'))
          } finally {
            setPermissionBusy(false)
          }
        }
          // 诊断检查项行渲染（宿主检查项与客户端专属行共用）：主行=检查名+状态点，次行=详情；
          // 异常行（error/非 advisory warning）局部淡染强调，正常行低对比。
          const renderCheckRow = (check, detailText) => {
            const abnormal = check.status === 'error' || (check.status === 'warning' && check.advisory !== true)
            const dotColor = check.status === 'ok' ? 'var(--dsh-svc-success)' : check.status === 'warning' ? 'var(--dsh-svc-warning)' : check.status === 'info' ? 'var(--dsh-svc-info)' : 'var(--dsh-svc-danger)'
            return React.createElement('div', { key: check.id, 'data-testid': `health-check-${check.id}`, style: { display: 'flex', alignItems: 'flex-start', gap: '9px', padding: '12px 8px', borderRadius: abnormal ? '8px' : 0, minWidth: 0, overflowWrap: 'anywhere', borderTop: '1px solid var(--dsh-svc-border)', background: abnormal ? `color-mix(in srgb,${dotColor} 9%,transparent)` : 'transparent' } },
              React.createElement('span', { 'aria-hidden': 'true', style: { flex: 'none', width: '7px', height: '7px', ...fullRound('50%'), marginTop: '5px', background: dotColor } }),
              React.createElement('div', { style: { minWidth: 0, flex: 1 } },
                React.createElement('div', { style: { fontSize: '13px', fontWeight: abnormal ? 650 : 550, color: 'var(--dsh-svc-text)' } }, translate('health.check.' + check.id),
                  React.createElement('span', { style: { marginInlineStart: '8px', fontSize: '12px', color: 'var(--dsh-svc-text-muted)' } }, translate('health.overall.' + check.status))),
                React.createElement('div', { style: { fontSize: '12px', lineHeight: 1.5, marginTop: '4px', color: check.status === 'ok' ? 'var(--dsh-svc-text-muted)' : abnormal ? (check.status === 'error' ? 'var(--dsh-svc-danger)' : 'var(--dsh-svc-warning)') : 'var(--dsh-svc-text-muted)' } }, detailText)))
          }
          // 浏览器通知权限检查（客户端专属）：宿主看不到浏览器侧权限，故此行的数据源必须在客户端。
          // 语义：granted → ok；尚未授权（default）与被拒（denied）都是「通知不会响」= warning；
          // 浏览器不支持 → info（非用户可修的故障）。功能关闭时返回 null（整行不渲染）。
          // 刻意不进入 diagnostics.checks：概览可行动项与诊断标签 ⚠ 都只消费宿主下发的检查项，
          // 本行仅作诊断页内的可见性补足（被拒时静默失效才是真问题）。
          const notificationPermissionCheck = features.taskNotifications === false
            ? null
            : typeof Notification === 'undefined'
              ? { status: 'info', detail: translate('health.detail.notification-permission.unsupported') }
              : Notification.permission === 'granted'
                ? { status: 'ok', detail: translate('health.detail.notification-permission.granted') }
                : { status: 'warning', detail: translate(Notification.permission === 'denied' ? 'health.detail.notification-permission.denied' : 'health.detail.notification-permission.default') }
          const priority = check => check.status === 'error' ? 0 : check.status === 'warning' && !check.advisory ? 1 : 2
          const ordered = [...(diagnostics?.checks || [])].sort((a, b) => priority(a) - priority(b))
          const healthSummaryBlock = React.createElement('div', { 'data-testid': 'health-diagnostics-region', 'aria-busy': diagnosticsBusy, style: { ...displaySurface, background: 'var(--dsh-svc-card-bg)', padding: '16px', borderRadius: '12px' } },
            diagnosticsFailed ? React.createElement('p', { role: 'alert', 'data-testid': 'diagnostics-error', style: { ...hint, color: 'var(--dsh-svc-danger)' } }, translate(diagnostics ? 'health.stale' : 'health.failed')) : null,
            !diagnostics && (!diagnosticsFailed || diagnosticsBusy) ? React.createElement('p', { role: 'status', style: hint }, translate(diagnosticsBusy ? 'health.checking' : 'health.notRun')) : null,
            React.createElement('div', { 'data-testid': 'diagnostics-summary', style: { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: diagnostics ? '12px' : 0 } },
              React.createElement('strong', { style: { fontSize: '16px', marginInlineEnd: 'auto' } }, translate('health.hostChecks'), diagnostics ? ' · ' + ordered.length : null),
              diagnostics ? ['error', 'warning', 'info', 'ok'].map(status => React.createElement('span', { key: status, 'data-testid': 'diagnostics-count-' + status, style: svcBadgeStyle(status === 'ok' ? 'success' : status === 'error' ? 'danger' : status) },
                translate('health.overall.' + status), ' ', ordered.filter(check => check.status === status).length)) : null,
              React.createElement('button', { type: 'button', 'data-testid': 'diagnostics-recheck', 'data-variant': 'neutral', className: svcButtonClass('neutral', 'sm'), onClick: () => runDiagnostics(true), disabled: diagnosticsBusy }, translate(diagnosticsBusy ? 'health.checking' : diagnostics ? 'health.recheck' : 'health.check'))),
            diagnostics && diagnostics.status !== 'ok'
              ? React.createElement('div', { style: { marginTop: '10px', padding: '9px 11px', borderRadius: '7px', background: diagnostics.status === 'error' ? 'rgba(211,51,51,0.1)' : 'rgba(198,128,0,0.12)', border: '1px solid ' + (diagnostics.status === 'error' ? 'rgba(211,51,51,0.3)' : 'rgba(198,128,0,0.3)') } },
                  React.createElement('div', { style: { fontSize: '12px', fontWeight: 700 } }, translate('health.alert.title')),
                  React.createElement('div', { style: hint }, translate('health.alert.diagnostics', { status: translate('health.overall.' + diagnostics.status) })))
              : null,
            diagnostics
              ? React.createElement('div', { 'data-testid': 'health-check-list', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,390px),1fr))', gap: '0 20px', marginTop: diagnostics.status !== 'ok' ? '8px' : 0, padding: '2px 0' } },
                  ...ordered.map(check => renderCheckRow(check, diagnosticDetail(check))),
                  // 浏览器通知权限（客户端专属检查行，追加在宿主检查项之后）：宿主看不到浏览器侧权限，
                  // 故不塞进 diagnostics.checks（那是宿主下发的结构化报告，客户端伪造会混淆数据来源），
                  // 也不进概览可行动项与标签 ⚠——只在诊断页呈现。
                  ...(notificationPermissionCheck === null
                    ? []
                    : [renderCheckRow(
                        { id: 'notification-permission', status: notificationPermissionCheck.status },
                        notificationPermissionCheck.detail)]))
              : null)
          // v1.3 插件健康检查：只显示异常插件（官方设置页已有完整插件清单与开关，不做重复清单）。
          // 检查项行内摘要把 failed/pending/informational 计数说清楚；这里列出每个异常插件的名字、
          // 错误原文/缺失依赖，并对失败插件提供「重新加载」两段式。
          const pluginIssues = Array.isArray(diagnostics?.pluginIssues) ? diagnostics.pluginIssues : []
          const pluginIssueBlock = pluginIssues.length === 0
            ? null
            : React.createElement('div', { 'data-testid': 'plugin-issue-list', style: { marginTop: '6px', padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-raised-bg)' } },
                pluginIssues.map((issue, index) => {
                  const failed = issue.phase === 'failed'
                  const informational = issue.phase === 'disposed' || issue.phase === 'unknown'
                  const phaseColor = failed ? 'var(--dsh-svc-danger)' : informational ? 'var(--dsh-svc-info)' : 'var(--dsh-svc-warning)'
                  const confirming = pluginConfirmEntry === issue.entryId
                  const busy = pluginBusyEntry === issue.entryId
                  return React.createElement('div', { key: issue.entryId, 'data-testid': `plugin-issue-${issue.entryId}`, style: { display: 'flex', alignItems: 'flex-start', gap: '9px', padding: '8px 2px', borderTop: index === 0 ? 0 : '1px solid var(--dsh-svc-border)' } },
                    React.createElement('span', { 'aria-hidden': 'true', style: { flex: 'none', width: '7px', height: '7px', ...fullRound('50%'), marginTop: '6px', background: phaseColor } }),
                    React.createElement('div', { style: { minWidth: 0, flex: 1 } },
                      React.createElement('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' } },
                        React.createElement('span', { style: { fontFamily: 'var(--dsh-svc-font-mono)', fontSize: '12px', fontWeight: 600, overflowWrap: 'anywhere', color: 'var(--dsw-alias-label-primary)' } }, issue.moduleName),
                        React.createElement('span', { style: { fontSize: '11px', fontWeight: 650, color: phaseColor } }, translate('plugin.state.' + issue.phase))),
                      issue.error !== undefined && issue.error !== null
                        ? React.createElement('div', { style: { fontSize: '11px', marginTop: '3px', color: 'var(--dsh-svc-danger)', lineHeight: 1.5, overflowWrap: 'anywhere' } }, translate('plugin.error', { error: issue.error }))
                        : null,
                      issue.missingDeps !== undefined && issue.missingDeps.length > 0
                        ? React.createElement('div', { style: { fontSize: '11px', marginTop: '3px', color: 'var(--dsh-svc-warning)', lineHeight: 1.5, overflowWrap: 'anywhere' } }, translate('plugin.missingDeps', { deps: issue.missingDeps.join(', ') }))
                        : null,
                      failed
                        ? React.createElement('div', { style: { marginTop: '6px' } },
                            confirming
                              ? React.createElement('div', { style: { padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--dsw-alias-state-error-primary)', background: 'rgba(211,51,51,0.08)' } },
                                  React.createElement('p', { style: Object.assign({}, hint, { margin: '0 0 6px', color: 'var(--dsw-alias-state-error-primary)' }) }, translate('plugin.restartHint', { name: issue.moduleName })),
                                  React.createElement('div', { style: { display: 'flex', gap: '8px' } },
                                    React.createElement('button', { type: 'button', 'data-testid': `plugin-restart-confirm-${issue.entryId}`, className: svcButtonClass('danger', 'sm'), 'data-variant': 'danger', disabled: busy, onClick: () => restartPlugin(issue) }, translate(busy ? 'plugin.restarting' : 'plugin.restartConfirm')),
                                    React.createElement('button', { type: 'button', className: svcButtonClass('ghost', 'sm'), disabled: busy, onClick: () => { setPluginConfirmEntry(null); setPluginRestartError(null) } }, translate('plugin.restartCancel'))))
                              : React.createElement('button', { type: 'button', 'data-testid': `plugin-restart-${issue.entryId}`, className: svcButtonClass('dangerGhost', 'sm'), 'data-variant': 'dangerGhost', disabled: busy, onClick: () => { setPluginConfirmEntry(issue.entryId); setPluginRestartError(null) } }, translate(busy ? 'plugin.restarting' : 'plugin.restart')))
                        : null,
                      pluginRestartError ? React.createElement('p', { 'data-testid': 'plugin-restart-error', role: 'alert', style: Object.assign({}, hint, { margin: '4px 0 0', color: 'var(--dsw-alias-state-error-primary)' }) }, pluginRestartError) : null))
                }))
          const permissionNeedsRepair = windowsAcl ? permissions.repairable : permissionAbnormal > 0 || (permissionDeep && (permissionDeep.ownerIssues > 0 || permissionDeep.directoryModeIssues > 0 || permissionDeep.fileModeIssues > 0 || permissionDeep.unreadable > 0))
          const permissionBlock = permissions && permissions.supported === true
            ? React.createElement('div', { key: 'permissions-section', style: { ...displaySurface, marginTop: '16px', minWidth: 0, overflowWrap: 'anywhere' } },
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
                  React.createElement('div', { style: sectionTitle }, translate('permissions.title')),
                  React.createElement('button', {
                    type: 'button',
                    'data-testid': 'permissions-toggle',
                    'aria-expanded': String(permissionOpen),
                    onClick: () => setPermissionOpen((value) => !value),
                    className: svcButtonClass('ghost', 'sm'),
                    ...(permissionAbnormal > 0 ? { style: { color: 'var(--dsw-alias-state-warn-primary)' } } : {}),
                  }, controlGlyph('expand', permissionOpen), `${translate(permissionOpen ? 'permissions.hide' : windowsAcl ? 'permissions.windowsShow' : 'permissions.show')}${permissionAbnormal > 0 ? ` · ${permissionAbnormal}` : ''}`)),
                permissionOpen
                  ? React.createElement('div', { style: Object.assign({}, displaySurface, { marginTop: '4px' }) },
                React.createElement('p', { style: hint }, translate(windowsAcl ? 'permissions.windows' : 'permissions.description')),
                permissions.aclUnavailable ? React.createElement('p', { style: hint }, translate('permissions.windowsFailed')) : null,
                permissionAbnormal > 0 ? React.createElement('div', { style: { marginTop: '8px', padding: '9px 11px', borderRadius: '7px', background: 'rgba(198,128,0,0.12)', border: '1px solid rgba(198,128,0,0.3)' } },
                  React.createElement('div', { style: { fontSize: '12px', fontWeight: 700 } }, translate('health.alert.title')),
                  React.createElement('div', { style: hint }, permissionWarning)) : null,
                permissionAbnormal === 0 && !permissions.aclUnavailable ? React.createElement('p', { style: Object.assign({}, hint, { fontWeight: 600, color: 'var(--dsw-alias-label-primary)' }) }, translate(windowsAcl ? 'permissions.windowsOk' : 'permissions.summary.ok', { count: permissions.items.length })) : null,
                React.createElement('p', { style: Object.assign({}, hint, { fontWeight: 600 }) }, translate(windowsAcl ? 'permissions.windowsUser' : 'permissions.target', { owner: permissions.targetOwner })),
                React.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
                  React.createElement('button', { className: svcButtonClass('neutral', 'sm'), onClick: () => setPermissionDetails((value) => !value) }, translate(permissionDetails ? 'permissions.hideDetails' : 'permissions.showDetails')),
                  React.createElement('button', { className: svcButtonClass('neutral', 'sm'), 'data-variant': 'neutral', onClick: deepCheckPermissions, disabled: permissionDeepBusy }, translate(permissionDeepBusy ? 'permissions.deepChecking' : 'permissions.deep'))),
                permissionDeep ? React.createElement('p', { style: hint }, translate(windowsAcl ? 'permissions.windowsDeep' : 'permissions.deepSummary', { scanned: permissionDeep.scanned, duration: permissionDeep.durationMs, owner: permissionDeep.ownerIssues, directories: permissionDeep.directoryModeIssues, files: permissionDeep.fileModeIssues, unreadable: permissionDeep.unreadable })) : null,
                permissionDetails || permissionConfirm ? React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,300px),1fr))', gap: '8px', marginTop: '8px' } },
                  permissions.items.map((item) => React.createElement('div', {
                    key: item.path,
                    style: { padding: '9px 10px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsh-svc-raised-bg)', color: 'var(--dsw-alias-label-primary)' },
                  },
                  React.createElement('div', { style: { fontSize: '12px', fontWeight: 600 } }, item.label),
                  React.createElement('div', { style: { fontFamily: 'var(--dsh-svc-font-mono)', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' } }, item.path),
                  React.createElement('div', { style: { fontFamily: 'var(--dsh-svc-font-mono)', fontSize: '12px', marginTop: '3px' } }, `${item.owner} · ${item.mode}${windowsAcl && item.writable === false && !item.error ? ` · ${translate(item.credential ? 'permissions.windowsReview' : 'permissions.windowsRoot')}` : ''}`)))) : null,
                permissionConfirm
                  ? React.createElement('div', { style: { marginTop: '10px' } },
                      React.createElement('p', { style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-error-primary)' }) }, translate(windowsAcl ? 'permissions.windowsConfirm' : permissions.canChown === false ? 'permissions.confirmOwned' : 'permissions.confirmHint')),
                      windowsAcl ? React.createElement('code', null, permissions.previousAcl) : null,
                      React.createElement('div', { style: { display: 'flex', gap: '8px' } },
                        React.createElement('button', { className: svcButtonClass('danger', 'sm'), 'data-variant': 'danger', disabled: permissionBusy, onClick: repairPermissions }, translate(windowsAcl ? (permissionBusy ? 'permissions.hardening' : 'permissions.confirmHarden') : (permissionBusy ? 'permissions.repairing' : 'permissions.confirm'))),
                        React.createElement('button', { className: svcButtonClass('ghost', 'sm'), disabled: permissionBusy, onClick: () => setPermissionConfirm(false) }, translate('permissions.cancel'))))
                  : permissionNeedsRepair
                     ? React.createElement('button', { className: svcButtonClass('dangerGhost', 'sm'), style: { marginTop: '10px' }, 'data-variant': 'dangerGhost', disabled: permissionBusy, onClick: () => setPermissionConfirm(true) }, translate(windowsAcl ? 'permissions.harden' : 'permissions.repair'))
                     : null,
                permissionError ? React.createElement('p', { role: 'alert', style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-error-primary)' }) }, permissionError) : null)
                : null)
            : null

          const compatInfo = diagnostics?.compat ?? versionCompat
          const compatBlock = compatInfo
            ? (() => {
                const sv = compatInfo.storageVersions || {}
                const storageParts = []
                if (sv.workspace != null) storageParts.push(`workspace v${sv.workspace}`)
                if (sv.schedule != null) storageParts.push(`schedule v${sv.schedule}`)
                const storageText = storageParts.length > 0 ? storageParts.join(' · ') : translate('health.compat.storageNone')
                const rows = [
                  ['dshVersion', compatInfo.dshVersion || '—'],
                  ['pluginVersion', compatInfo.pluginVersion || '—'],
                  ['installSource', translate(`health.compat.installSource.${compatInfo.installSource || 'unknown'}`)],
                  ['buildId', compatInfo.buildId || '—'],
                  ['verifiedBaseline', compatInfo.verifiedBaseline || '—'],
                  ['timerService', compatInfo.timerService || '—'],
                  ['requestEventMode', compatInfo.requestEventMode || '—'],
                  ['storageVersions', storageText],
                  ['backupCoverage', translate(`health.compat.backupCoverage.${compatInfo.backupCoverage === 'partial' ? 'partial' : 'standard'}`)],
                ]
                return React.createElement('div', {
                  'data-testid': 'compat-self-check-card',
                  style: { ...displaySurface, marginTop: '14px', background: 'var(--dsh-svc-card-bg)', padding: '14px 16px', borderRadius: '12px' },
                },
                  React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '10px' } },
                    React.createElement('strong', { style: { fontSize: '14px', color: 'var(--dsh-svc-text)' } }, translate('health.compat.title')),
                    React.createElement('span', { style: svcBadgeStyle(compatInfo.status === 'warning' ? 'warning' : 'success') }, translate('health.overall.' + (compatInfo.status === 'warning' ? 'warning' : 'ok')))),
                  React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,180px),1fr))', gap: '8px 14px' } },
                    rows.map(([key, value]) => React.createElement('div', { key, 'data-testid': `compat-field-${key}`, style: { minWidth: 0, padding: '6px 8px', borderRadius: '6px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)' } },
                      React.createElement('div', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', marginBottom: '2px' } }, translate(`health.compat.${key}`)),
                      React.createElement('div', { style: { fontSize: '12.5px', fontWeight: 600, fontFamily: key === 'buildId' || key === 'timerService' || key === 'requestEventMode' ? 'var(--dsh-svc-font-mono)' : undefined, color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere' } }, String(value))))))
              })()
            : null

          return React.createElement('div', { key: 'health-section', 'data-testid': 'health-card', style: card },
            healthSummaryBlock,
            compatBlock,
            pluginIssueBlock,
            permissionBlock)
      }
      return { DiagnosticsSection }
    }
