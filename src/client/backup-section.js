    // 维护页「备份与恢复」子页组件（估容、进度条、导入导出、两段式预检与 profile 映射恢复）：
    // 自 ServicePanel 拆出并下沉备份页本地操作与确认状态。
    function createBackupSection({ serviceTimer, rpcCall, useTranslation, startRecovery, compareSemver, formatSessionTime }) {
      const { useState, useEffect, useRef } = React
      function BackupSection({
        features, backups, setBackups, backupListReady, backupBusy, setBackupBusy,
        backupCreating, setBackupCreating, backupProgress, setBackupProgress, backupProgressPercentRef,
        backupImportBusy, setBackupImportBusy, backupExportId, setBackupExportId, backupExportLockRef,
        backupManualRestart, setBackupManualRestart,
        backupError, setBackupError, restoreCleanupPending, setRestoreCleanupPending, retryBackupList,
        version, updateInfo, runtimeEnv, formatSize, shareNumber, card, hint,
      }) {
        const translate = useTranslation()
        const [backupStorageChoice, setBackupStorageChoice] = useState({ workspace: false, schedule: false })
        const backupStoragePayload = () => {
          const includeStorages = {}
          if (backupStorageChoice.workspace) includeStorages.workspace = true
          if (backupStorageChoice.schedule) includeStorages.schedule = true
          return Object.keys(includeStorages).length > 0 ? { includeStorages } : {}
        }
        const [estimate, setEstimate] = useState(null)
        const estimateGeneration = useRef(0)
        useEffect(() => {
          setEstimate(null)
          return () => { estimateGeneration.current += 1 }
        }, [features.backupMaintenance, backups, backupStorageChoice.workspace, backupStorageChoice.schedule])
        const estimateBackup = async () => {
          if (estimate === 'loading' || backupBusy || backupImportBusy) return
          const generation = ++estimateGeneration.current
          setEstimate('loading')
          try {
            const res = await rpcCall('backup-estimate', backupStoragePayload())
            if (generation !== estimateGeneration.current) return
            setEstimate(res?.ok && res.value?.sections && res.value?.temporary ? res.value : 'failed')
          } catch (_) {
            if (generation === estimateGeneration.current) setEstimate('failed')
          }
        }
        // 备份创建进行中时按 1000ms 轮询 backup-progress；切页卸载时停表、切回备份页后自动续连，
        // 隐藏标签页停表、恢复可见立即补拉；单飞 + 单 timer 避免可见性切换叠加请求链。
        useEffect(() => {
          if (!backupCreating) return undefined
          let stopped = false
          let cancelNext = null
          let inflight = false
          let queued = false
          const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
          const clear = () => {
            if (typeof cancelNext === 'function') cancelNext()
            cancelNext = null
          }
          const schedule = () => {
            clear()
            if (stopped || !visible()) return
            cancelNext = serviceTimer.timeout(() => {
              cancelNext = null
              void poll()
            }, 1000)
          }
          const poll = async () => {
            if (stopped || !visible()) return
            if (inflight) { queued = true; return }
            inflight = true
            clear()
            try {
              const res = await rpcCall('backup-progress', {})
              if (!stopped && res && res.ok) setBackupProgress(res.value?.active === true ? res.value : null)
            } catch (_) {} finally {
              inflight = false
              if (!stopped) {
                if (!visible()) queued = false
                else if (queued) { queued = false; void poll() }
                else schedule()
              }
            }
          }
          const onVisibility = () => {
            if (stopped) return
            if (!visible()) { queued = false; clear(); return }
            void poll()
          }
          if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onVisibility)
          void poll()
          return () => {
            stopped = true
            queued = false
            clear()
            if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onVisibility)
          }
        }, [backupCreating])
        const [backupDeleteId, setBackupDeleteId] = useState(null)
        const [backupRestoreId, setBackupRestoreId] = useState(null)
        const [backupRestoreReport, setBackupRestoreReport] = useState(null)
        const [backupRestorePlan, setBackupRestorePlan] = useState(null)
        // 目标 profile 清单（宿主侧 readdir 结果）与用户当前选择：映射只在宿主给出的
        // 名字里挑（或与源同名），浏览器不构造路径。
        const [backupTargetProfiles, setBackupTargetProfiles] = useState(null)
        const [backupProfileChoice, setBackupProfileChoice] = useState({})
        const [backupDetails, setBackupDetails] = useState(false)
        const createBackup = async () => {
          setBackupBusy(true)
          setBackupCreating(true)
          setBackupError(null)
          setBackupProgress(null)
          backupProgressPercentRef.current = 0
          try {
            const res = await rpcCall('backup-create', backupStoragePayload())
            if (!res || res.ok === false) throw Object.assign(new Error('backup failed'), { code: res?.error })
            setBackups(prev => ({ ...(prev?.storageMeta ? { storageMeta: prev.storageMeta } : {}), items: res.value.items, totalBytes: res.value.totalBytes }))
          } catch (error) {
            setBackupError(mapBackupRestoreError(error?.code))
          } finally {
            setBackupCreating(false)
            setBackupProgress(null)
            setBackupBusy(false)
          }
        }

        const deleteBackup = async (id) => {
          setBackupBusy(true)
          setBackupError(null)
          try {
            const res = await rpcCall('backup-delete', { id })
            if (!res || res.ok === false) throw new Error('backup failed')
            setBackups(res.value)
            setBackupDeleteId(null)
          } catch (_) {
            setBackupError(translate('backup.error'))
          } finally {
            setBackupBusy(false)
          }
        }

        const backupVersionHint = created => {
          const running = version || updateInfo?.dsh?.current
          const order = compareSemver(created, running)
          return [translate('backup.row.version', { version: created }),
            running && translate('backup.row.running', { version: running }),
            order !== null && translate(order < 0 ? 'backup.row.older' : order > 0 ? 'backup.row.newer' : 'backup.row.same')
          ].filter(Boolean).join(' · ')
        }
        const exportBackup = async (id) => {
          if (backupBusy || backupExportLockRef.current) return
          backupExportLockRef.current = true
          setBackupExportId(id)
          setBackupError(null)
          try {
            const res = await rpcCall('backup-export', { id })
            if (!res || res.ok === false) throw new Error('export failed')
            const a = document.createElement('a')
            a.href = res.value.url
            a.download = res.value.name
            document.body.appendChild(a)
            a.click()
            document.body.removeChild(a)
          } catch (_) {
            setBackupError(translate('backup.exportError'))
          } finally {
            backupExportLockRef.current = false
            setBackupExportId(null)
          }
        }

        const mapBackupRestoreError = (code) => {
          const key = 'backup.error.' + String(code || '')
          const translated = translate(key)
          return translated === key ? translate('backup.restoreError') : translated
        }

        const prepareBackupRestore = async (id, profiles) => {
          setBackupBusy(true)
          setBackupError(null)
          setBackupManualRestart(false)
          if (profiles === undefined) {
            setBackupRestoreReport(null)
            setBackupRestorePlan(null)
            setBackupRestoreId(id)
            setBackupTargetProfiles(null)
            setBackupProfileChoice({})
          }
          try {
            const inspected = await rpcCall('backup-inspect', { id })
            if (!inspected || inspected.ok === false) throw Object.assign(new Error('backup inspect failed'), { code: inspected?.error })
            setBackupRestoreReport(inspected.value)
            if (inspected.value.validForRestore !== true) {
              setBackupRestorePlan(null)
              return
            }
            const prepared = await rpcCall('backup-restore-prepare', profiles === undefined ? { id } : { id, profiles })
            if (!prepared || prepared.ok === false) throw Object.assign(new Error('backup prepare failed'), { code: prepared?.error })
            setBackupRestorePlan(prepared.value)
            // 计划里的 mapping 是宿主确认过的选择：回写本地选择状态，选择器显示的就是
            // 「即将执行」的那套映射。需要选择器时再取目标清单（宿主侧 readdir 事实，
            // 浏览器只在清单内选名字，绝不构造路径）。
            if (profiles === undefined) {
              const mapping = prepared.value?.targets?.profiles?.mapping ?? []
              const choice = {}
              for (const entry of mapping) choice[entry.source] = { target: entry.target, manifest: entry.manifest === true }
              setBackupProfileChoice(choice)
              if (mapping.length > 0) {
                const targets = await rpcCall('backup-target-profiles', {})
                if (targets && targets.ok !== false) setBackupTargetProfiles(targets.value)
              }
            }
          } catch (error) {
            // 重算失败后不能再用旧计划确认另一套映射。
            if (profiles !== undefined) setBackupRestorePlan(null)
            setBackupError(mapBackupRestoreError(error?.code))
          } finally {
            setBackupBusy(false)
          }
        }

        // 选择器改动：先落本地选择，再把**显式映射**送回宿主重新生成计划（映射校验、
        // 目标指纹、跨平台提示都在宿主侧重算）。
        const changeBackupRestoreMapping = (id, next) => {
          setBackupProfileChoice(next)
          const entries = Object.keys(next).sort().map((source) => ({ source, target: next[source].target, manifest: next[source].manifest === true }))
          return prepareBackupRestore(id, entries)
        }

        const commitBackupRestore = async () => {
          if (!backupRestorePlan || backupBusy) return
          setBackupBusy(true)
          setBackupError(null)
          try {
            const res = await rpcCall('backup-restore-commit', { planId: backupRestorePlan.planId })
            if (!res || res.ok === false) throw Object.assign(new Error('backup restore failed'), { code: res?.error })
            if (res.value?.restoreCleanupPending === true) setRestoreCleanupPending(true)
            setBackupRestoreId(null)
            setBackupRestoreReport(null)
            setBackupRestorePlan(null)
            if (res.value?.restart?.requiresManualRestart === true) {
              setBackupManualRestart(true)
            } else {
              const previousInstanceId = res.value?.restart?.previousInstanceId || res.value?.previousInstanceId
              if (typeof previousInstanceId === 'string' && previousInstanceId.length > 0) startRecovery(previousInstanceId).catch(() => {})
            }
          } catch (error) {
            setBackupRestorePlan(null)
            setBackupError(mapBackupRestoreError(error?.code))
          } finally {
            setBackupBusy(false)
          }
        }

        const cancelBackupRestore = () => {
          if (backupBusy) return
          setBackupRestoreId(null)
          setBackupRestoreReport(null)
          setBackupRestorePlan(null)
          setBackupTargetProfiles(null)
          setBackupProfileChoice({})
        }

         const importBackup = (event) => {
           const file = event.target.files && event.target.files[0]
           event.target.value = ''
           if (!file) return
           setBackupImportBusy(true)
           setBackupError(null)
           const reader = new FileReader()
           reader.onload = async () => {
             try {
               const bytes = new Uint8Array(reader.result)
               let binary = ''
               for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
               const res = await rpcCall('backup-import', { name: file.name, data: btoa(binary) })
               if (!res || res.ok === false) throw Object.assign(new Error('backup import failed'), { code: res?.error })
               setBackups(res.value)
             } catch (error) {
               setBackupError(error?.code ? mapBackupRestoreError(error.code) : translate('backup.error'))
             } finally {
               setBackupImportBusy(false)
             }
           }
           reader.onerror = () => {
             setBackupImportBusy(false)
             setBackupError(translate('backup.error'))
           }
           reader.readAsArrayBuffer(file)
         }
          // v0.45 进度显示：一根连续不清零的总进度条，按阶段加权映射——
          // 复制 0–30%（真实字节）、打包 30–70%（已写入归档字节 ÷ 源字节估算）、校验 70–95%（无细分信号，保持段起点）、发布 95–100%。
          // 校验/发布段的 95/100 差值在发布完成瞬间补满，避免打包估算误差导致条回退。
          const BACKUP_PHASE_STEP = { copy: 1, archive: 2, validate: 3, publish: 4 }
          const BACKUP_PHASE_ORDER = ['copy', 'archive', 'validate', 'publish']
          const backupProgressActive = backupBusy && backupProgress?.active === true
          const backupProgressPhase = backupProgressActive ? (backupProgress.phase || 'copy') : 'copy'
          const backupProgressStep = BACKUP_PHASE_STEP[backupProgressPhase] || 1
          const backupProgressPercent = (() => {
            if (!backupProgressActive) return 0
            const total = Number(backupProgress.totalBytes) || 0
            let raw
            if (backupProgressPhase === 'copy') raw = total > 0 ? Math.min(30, Math.floor(backupProgress.copiedBytes / total * 30)) : 0
            else if (backupProgressPhase === 'archive') {
              const ratio = total > 0 ? Math.min(1, Number(backupProgress.archiveBytes) / total) : 0
              raw = Math.min(70, 30 + Math.floor(ratio * 40))
            } else if (backupProgressPhase === 'validate') raw = 70
            else raw = 100
            // 单调守卫：只进不退（重试从 0 重跑或异常快照不回退条幅）。
            const shown = Math.max(backupProgressPercentRef.current, raw)
            backupProgressPercentRef.current = shown
            return shown
          })()
          const backupProgressDetail = !backupProgressActive ? ''
            : backupProgressPhase === 'copy'
              ? `${formatSize(backupProgress.copiedBytes)} / ${formatSize(backupProgress.totalBytes)}`
              : (backupProgress.archiveBytes > 0 ? formatSize(backupProgress.archiveBytes) : '')

          const backupItems = Array.isArray(backups?.items) ? backups.items : []
          const backupCount = backupItems.length
          const backupTotalBytes = Math.max(0, Number(backups?.totalBytes) || 0)
          const datedBackupEntries = backupItems
            .map((item) => ({ item, ts: item && item.createdAt ? new Date(item.createdAt).getTime() : NaN }))
            .filter((entry) => Number.isFinite(entry.ts) && entry.ts > 0)
          const latestBackupEntry = datedBackupEntries.reduce((best, entry) => (!best || entry.ts > best.ts ? entry : best), null)
          const latestBackupId = latestBackupEntry ? latestBackupEntry.item.id : (backupItems[0]?.id || null)
          const latestBackupTs = latestBackupEntry ? latestBackupEntry.ts : 0
          const backupAgeMs = latestBackupTs > 0 ? Math.max(0, Date.now() - latestBackupTs) : null
          const weekMs = 7 * 86400000
          // 摘要只保留「距 7 天」的状态文字；临近与超期才提色，正常态不抢视线。
          const backupWarning = backupAgeMs !== null && backupAgeMs >= 5 * 86400000
          const freshnessLabel = backupAgeMs === null ? null : translate(backupAgeMs >= weekMs
            ? 'overview.backup.freshStale' : backupWarning ? 'overview.backup.freshSoon' : 'overview.backup.freshOk')
          const backupLatestTimeLabel = latestBackupTs > 0 ? formatSessionTime(latestBackupTs, translate) : '—'
          const avgBackupBytes = backupCount > 0 ? Math.round(backupTotalBytes / backupCount) : 0

          // 版本分布统计（只统计带 dshVersion 的快照，不伪造未知版本）
          const versionCountMap = new Map()
          for (const item of backupItems) {
            if (item && typeof item.dshVersion === 'string' && item.dshVersion) {
              versionCountMap.set(item.dshVersion, (versionCountMap.get(item.dshVersion) || 0) + 1)
            }
          }
          const versionGroups = Array.from(versionCountMap.entries()).sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))

          const storageMeta = backups?.storageMeta ?? estimate?.coverage?.storages
          const optionalKeys = ['workspace', 'schedule'].filter(key => storageMeta?.optional?.[key]?.present)
          const summaryText = [
            translate(backupCount === 1 ? 'backup.countOne' : 'backup.countMany', { count: backupCount }),
            formatSize(backupTotalBytes),
            versionGroups.length > 1 ? translate('backup.visual.versionKinds', { count: versionGroups.length }) : null,
          ].filter(Boolean).join(' · ')
          const previewStyle = { ...hint, padding: '12px 14px', margin: '8px 0 10px', borderRadius: '8px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', overflowWrap: 'anywhere' }
          const ESTIMATE_COLORS = { sessions: '#4f8cff', config: '#2fbf71', profiles: '#f3a83b', storages: '#14b8a6', meta: '#9b7bff' }
          const renderEstimate = () => {
            if (estimate === 'failed') return React.createElement('p', { role: 'status', style: hint }, translate('backup.estimate.failed'))
            if (!estimate?.sections) return null
            const { sections, temporary, checkedAt } = estimate
            const size = (bytes) => Number.isFinite(bytes) ? formatSize(bytes) : translate('backup.estimate.unknown')
            const partial = !estimate.complete || !estimate.available || !Number.isFinite(temporary.availableBytes)
            const sectionEntries = ['sessions', 'config', 'profiles', 'storages', 'meta']
              .map((key) => ({ key, section: sections[key], bytes: Math.max(0, Number(sections[key]?.bytes) || 0), color: ESTIMATE_COLORS[key] }))
              .filter((entry) => Boolean(entry.section))
            const breakdownTotal = sectionEntries.reduce((sum, entry) => sum + entry.bytes, 0)
            const reqBytes = Number(temporary?.requiredBytes)
            const freeBytes = Number(temporary?.availableBytes)
            const hasSpaceMeter = Number.isFinite(reqBytes) && Number.isFinite(freeBytes) && freeBytes > 0
            const spaceUsagePct = hasSpaceMeter ? Math.max(2, Math.min(100, Math.round((reqBytes / freeBytes) * 100))) : (temporary?.sufficient === false ? 100 : 0)
            const spaceColor = temporary?.sufficient === false ? 'var(--dsh-svc-danger)' : spaceUsagePct >= 75 ? '#f3a83b' : 'var(--dsh-svc-success)'
            return React.createElement('div', { 'data-testid': 'backup-estimate-result', role: 'status', style: previewStyle },
              React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } },
                React.createElement('span', { style: { fontSize: '12px', fontWeight: 650, color: 'var(--dsw-alias-label-primary)' } }, translate('backup.visual.breakdownTitle')),
                temporary?.sufficient === false
                  ? React.createElement('span', { style: svcBadgeStyle('danger') }, translate('backup.visual.spaceLow'))
                  : (!partial ? React.createElement('span', { style: svcBadgeStyle('success') }, translate('backup.visual.spaceOk')) : null)),
              breakdownTotal > 0
                ? React.createElement('div', { 'data-testid': 'backup-estimate-breakdown-bar', 'aria-hidden': 'true', style: { height: '8px', marginBottom: '10px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: '2px' } },
                    sectionEntries.filter((entry) => entry.bytes > 0).map((entry) => React.createElement('div', {
                      key: entry.key,
                      title: `${translate('backup.estimate.' + entry.key)}: ${size(entry.bytes)}`,
                      style: { width: Math.max(2, (entry.bytes / breakdownTotal) * 100) + '%', height: '100%', background: entry.color },
                    })))
                : null,
              React.createElement('div', { style: { display: 'grid', gap: '5px' } },
                sectionEntries.map(({ key, section, bytes, color }) => {
                  const sharePct = shareNumber(bytes, breakdownTotal)
                  return React.createElement('div', { key, style: { display: 'flex', flexWrap: 'wrap', gap: '6px', justifyContent: 'space-between', alignItems: 'center', padding: '3px 0', fontSize: '12px' } },
                    React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', color: 'var(--dsw-alias-label-primary)' } },
                      React.createElement('span', { 'aria-hidden': 'true', style: { width: '8px', height: '8px', ...fullRound('50%'), background: color, flexShrink: 0 } }),
                      translate('backup.estimate.' + key)),
                    React.createElement('span', { style: { fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-secondary)' } },
                      Number.isFinite(section.files) ? translate('backup.estimate.files', { count: section.files }) + ' · ' : '',
                      size(section.bytes),
                      breakdownTotal > 0 ? ` (${sharePct}%)` : ''))
                })),
              React.createElement('div', { 'data-testid': 'backup-estimate-space-meter', style: { marginTop: '10px', paddingTop: '8px', borderTop: '1px solid var(--dsw-alias-border-l1)', display: 'grid', gap: '5px' } },
                React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontWeight: 600, fontSize: '12px', color: 'var(--dsw-alias-label-primary)' } },
                  React.createElement('span', null, translate('backup.visual.spaceMeter')),
                  hasSpaceMeter ? React.createElement('span', { style: { fontSize: '11.5px', fontVariantNumeric: 'tabular-nums', color: spaceColor } }, `${spaceUsagePct}%`) : null),
                hasSpaceMeter || temporary?.sufficient === false
                  ? React.createElement('div', { 'aria-hidden': 'true', style: { height: '6px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                      React.createElement('div', { style: { height: '100%', width: spaceUsagePct + '%', background: spaceColor, ...fullRound('999px'), transition: 'width 200ms ease' } }))
                  : null,
                React.createElement('div', { style: { fontWeight: 600, fontSize: '11.5px', color: 'var(--dsw-alias-label-primary)' } }, translate('backup.estimate.total', { total: size(estimate.totalBytes), required: size(temporary.requiredBytes), free: size(temporary.availableBytes) }))),
              React.createElement('div', { style: { marginTop: '4px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('backup.estimate.note', { time: new Date(checkedAt).toLocaleString() })),
              partial ? React.createElement('div', { style: { marginTop: '4px', color: 'var(--dsh-svc-warning)', fontWeight: 550 } }, translate('backup.estimate.partial')) : null,
              temporary.sufficient === false ? React.createElement('div', { style: { marginTop: '4px', color: 'var(--dsh-svc-danger)', fontWeight: 600 } }, translate('backup.estimate.low')) : null)
          }
          const renderRestoreDiff = (diff) => {
            if (diff?.version !== 1) return null
            const DIFF_STYLES = {
              removed: { color: '#e5484d', tone: 'danger' },
              replaced: { color: '#f3a83b', tone: 'warning' },
              added: { color: '#4f8cff', tone: 'info' },
              kept: { color: '#2fbf71', tone: 'success' },
            }
            const totalByAction = { removed: 0, replaced: 0, added: 0, kept: 0 }
            for (const key of ['sessions', 'config', 'profiles', 'storages']) {
              const counts = diff[key]?.counts
              if (!counts) continue
              for (const action of ['removed', 'replaced', 'added', 'kept']) {
                totalByAction[action] += Math.max(0, Number(counts[action]) || 0)
              }
            }
            const totalDiffItems = totalByAction.removed + totalByAction.replaced + totalByAction.added + totalByAction.kept
            const row = (key, label, count, items) => count > 0 ? React.createElement('details', { key, style: { margin: '3px 0' } },
              React.createElement('summary', { style: { cursor: 'pointer', color: key === 'removed' ? 'var(--dsh-svc-danger)' : 'inherit' } }, translate(label, { count })),
              React.createElement('ul', { style: { paddingLeft: '18px', margin: '4px 0' } },
                items.map((name) => React.createElement('li', { key: name }, React.createElement('bdi', null, name))),
                count > items.length ? React.createElement('li', null, translate('backup.diff.more', { count: count - items.length })) : null)) : null
            return React.createElement('div', { 'data-testid': 'backup-diff', style: previewStyle },
              React.createElement('strong', { style: { color: 'var(--dsw-alias-label-primary)' } }, translate('backup.diff.title')),
              React.createElement('div', { style: { marginTop: '2px' } }, translate('backup.diff.hint')),
              totalDiffItems > 0
                ? React.createElement('div', { 'data-testid': 'backup-diff-summary-bar', style: { margin: '8px 0 6px', display: 'grid', gap: '6px' } },
                    React.createElement('div', { 'aria-hidden': 'true', style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: '2px' } },
                      ['removed', 'replaced', 'added', 'kept'].filter((action) => totalByAction[action] > 0).map((action) => React.createElement('div', {
                        key: action,
                        style: { width: Math.max(3, (totalByAction[action] / totalDiffItems) * 100) + '%', height: '100%', background: DIFF_STYLES[action].color },
                      }))),
                    React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
                      ['removed', 'replaced', 'added', 'kept'].filter((action) => totalByAction[action] > 0).map((action) => React.createElement('span', {
                        key: action,
                        style: svcBadgeStyle(DIFF_STYLES[action].tone),
                      }, translate('backup.diff.' + action, { count: totalByAction[action] })))))
                : null,
              React.createElement('div', { 'data-testid': 'backup-diff-groups', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,245px),1fr))', gap: '12px', overflowWrap: 'anywhere' } },
              ['sessions', 'config', 'profiles', 'storages'].map((key) => {
                const group = diff[key]
                const actions = ['removed', 'replaced', 'added', 'kept'].filter((action) => group?.counts?.[action] > 0)
                if (!actions.length) return null
                return React.createElement('div', { key, style: { marginTop: '8px' } },
                  React.createElement('strong', null, translate('backup.estimate.' + key)),
                  actions.map((action) => row(action, 'backup.diff.' + action, group.counts[action], group.items[action])))
              })),
              diff.profiles?.preservedProfilesKnown === false ? React.createElement('div', null, translate('backup.diff.unknown'))
                : row('preserved', 'backup.diff.preserved', diff.profiles?.preservedProfilesCount, diff.profiles?.preservedProfiles))
          }
          const backupBlock = React.createElement('div', { key: 'backup-section', className: 'dshsvc-backup-page' },
            React.createElement('div', { className: 'dshsvc-backup-toolbar' },
              React.createElement('div', { 'data-testid': 'backup-overview-panel', className: 'dshsvc-backup-summary' },
                backupCount > 0 ? React.createElement(React.Fragment, null,
                  React.createElement('span', null, translate('overview.backup.latest')),
                  React.createElement('strong', { 'data-testid': 'backup-kpi-freshness', title: freshnessLabel || undefined }, backupLatestTimeLabel),
                  backupWarning ? React.createElement('span', { style: { color: 'var(--dsh-svc-warning)' } }, freshnessLabel) : null)
                  : backupListReady ? React.createElement('strong', null, translate('overview.backup.freshEmpty')) : null),
                React.createElement('div', { 'data-testid': 'backup-toolbar-actions', className: 'dshsvc-backup-toolbar-actions' },
                  React.createElement('button', {
                    type: 'button',
                    className: svcButtonClass('primary'),
                    onClick: createBackup,
                    disabled: backupBusy || backupImportBusy,
                  },
                    React.createElement('svg', { width: '13', height: '13', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.4', strokeLinecap: 'round', strokeLinejoin: 'round' },
                      React.createElement('path', { d: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z' }),
                      React.createElement('polyline', { points: '17 21 17 13 7 13 7 21' }),
                      React.createElement('polyline', { points: '7 3 7 8 15 8' })),
                    translate(backupProgressActive ? 'backup.creating' : 'backup.create')),
                  React.createElement('label', {
                    className: svcButtonClass('ghost', 'sm'),
                    style: { cursor: backupBusy || backupImportBusy ? 'default' : 'pointer' },
                  },
                    React.createElement('svg', { width: '13', height: '13', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.4', strokeLinecap: 'round', strokeLinejoin: 'round' },
                      React.createElement('path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }),
                      React.createElement('polyline', { points: '17 8 12 3 7 8' }),
                      React.createElement('line', { x1: '12', y1: '3', x2: '12', y2: '15' })),
                    translate(backupImportBusy ? 'backup.importing' : 'backup.import'),
                    React.createElement('input', { type: 'file', accept: '.tar.gz,application/gzip', disabled: backupBusy || backupImportBusy, onChange: importBackup, style: { position: 'absolute', width: '1px', height: '1px', clipPath: 'inset(50%)', overflow: 'hidden' } })))),
            React.createElement('div', null,
              React.createElement('div', { className: 'dshsvc-backup-options' },
                React.createElement('details', { 'data-testid': 'backup-upgrade-safety' },
                  React.createElement('summary', null, translate('backup.scope.title')),
                  React.createElement('div', null, translate('backup.scope.included')),
                  React.createElement('div', null, translate('backup.scope.excluded'),
                    storageMeta?.excludedCount > 0 ? ' ' + translate('backup.scope.excludedCount', { count: storageMeta.excludedCount }) : null),
                  React.createElement('div', null, translate('backup.scope.snapshotHint'))),
                optionalKeys.length ? React.createElement('span', null, translate('backup.scope.optionalTitle')) : null,
                optionalKeys.map(key => {
                  const config = storageMeta.optional[key]
                  return React.createElement('label', { key },
                    React.createElement('input', {
                      type: 'checkbox', 'data-testid': `backup-include-${key}`,
                      checked: backupStorageChoice[key] === true, disabled: backupBusy,
                      onChange: event => {
                        const checked = event.target.checked
                        setBackupStorageChoice(prev => ({ ...prev, [key]: checked }))
                      },
                    }),
                    translate('backup.scope.' + key),
                    React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } },
                      config.version != null ? translate('backup.scope.domainVersion', { version: config.version }) + ' · ' : null,
                      formatSize(config.bytes || 0)))
                }),
                React.createElement('button', {
                  type: 'button', 'data-testid': 'backup-estimate', className: svcButtonClass('ghost', 'sm'),
                  disabled: backupBusy || backupImportBusy || estimate === 'loading', onClick: estimateBackup,
                }, translate(estimate === 'loading' ? 'backup.estimate.loading' : estimate ? 'backup.estimate.refresh' : 'backup.estimate.action')),
                estimate && estimate !== 'loading' ? React.createElement('button', {
                  type: 'button', className: svcButtonClass('ghost', 'sm'), style: { marginInlineStart: 0 }, onClick: () => setEstimate(null),
                }, translate('backup.estimate.close')) : null),
              renderEstimate(),
              backupBusy && backupProgress?.active === true
                ? React.createElement('div', { 'data-testid': 'backup-progress', role: 'status', style: { marginBottom: '12px', padding: '12px 14px', borderRadius: '8px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', display: 'grid', gap: '8px' } },
                    React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)', fontWeight: 550 } },
                      React.createElement('span', null, translate('backup.progress.' + backupProgressPhase, { current: backupProgressStep, total: 4 })),
                      React.createElement('span', { style: { color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums' } }, backupProgressDetail ? `${backupProgressDetail} · ${backupProgressPercent}%` : `${backupProgressPercent}%`)),
                    React.createElement('div', { style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                      React.createElement('div', { style: { height: '100%', width: backupProgressPercent + '%', background: 'var(--dsh-svc-success)', ...fullRound('999px'), transition: 'width 240ms ease' } })),
                    React.createElement('div', { 'data-testid': 'backup-progress-steps', className: 'dshsvc-backup-progress-steps' },
                      BACKUP_PHASE_ORDER.map((phaseKey, idx) => {
                        const stepNum = idx + 1
                        const done = stepNum < backupProgressStep
                        const current = stepNum === backupProgressStep
                        const dotBg = done || current ? 'var(--dsh-svc-success)' : 'var(--dsw-alias-border-l2)'
                        const labelColor = done ? 'var(--dsw-alias-label-secondary)' : current ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)'
                        return React.createElement('div', { key: phaseKey, style: { display: 'flex', alignItems: 'center', gap: '5px', minWidth: 0, fontSize: '11px', fontWeight: current ? 650 : 500, color: labelColor } },
                          React.createElement('span', { 'aria-hidden': 'true', style: { width: '16px', height: '16px', ...fullRound('50%'), background: dotBg, boxShadow: current ? '0 0 0 3px rgba(22, 163, 74, 0.22)' : undefined, color: done || current ? '#fff' : 'var(--dsw-alias-label-secondary)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', fontWeight: 700, flexShrink: 0 } }, done ? '✓' : String(stepNum)),
                          React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, translate('backup.visual.step.' + phaseKey)))
                      })))
                : null,
              backupManualRestart ? React.createElement('div', { 'data-testid': 'backup-manual-restart', style: { marginTop: '10px', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--dsw-alias-state-warn-primary)', background: 'rgba(198,128,0,0.10)' } },
                React.createElement('div', { style: { fontWeight: 650, color: 'var(--dsw-alias-state-warn-primary)' } }, translate(runtimeEnv !== null && runtimeEnv.electronShell === true ? 'backup.manualRestartTitleDesktop' : 'backup.manualRestartTitle')),
                React.createElement('p', { style: Object.assign({}, hint, { margin: '4px 0 0' }) }, translate(runtimeEnv !== null && runtimeEnv.electronShell === true ? 'backup.manualRestartBodyDesktop' : 'backup.manualRestartBody'))) : null,
              restoreCleanupPending ? React.createElement('p', { role: 'status', 'data-testid': 'backup-cleanup-pending', style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-warn-primary)' }) }, translate('backup.cleanupPending')) : null,
              backupError ? React.createElement('p', { role: 'alert', style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-error-primary)' }) }, backupError) : null,
              !backupListReady && backupError && typeof retryBackupList === 'function' ? React.createElement('button', {
                type: 'button', 'data-testid': 'backup-list-retry', className: svcButtonClass('ghost', 'sm'),
                style: { marginBottom: '8px' }, onClick: retryBackupList,
              }, translate('common.retry')) : null,
              backupCount === 0
                ? backupListReady ? React.createElement('p', { style: hint }, translate('backup.empty'))
                  : !backupError ? React.createElement('p', { role: 'status', style: hint }, translate('version.loading')) : null
                : React.createElement('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '10px', margin: '16px 0 10px' } },
                    React.createElement('strong', { style: { fontSize: '16px' } }, translate('backup.records')),
                    React.createElement('span', { 'data-testid': 'backup-kpi-storage', style: { marginInlineEnd: 'auto', color: 'var(--dsw-alias-label-secondary)', fontSize: '14px' },
                      title: [backupCount > 1 ? translate('backup.visual.avgSize', { size: formatSize(avgBackupBytes) }) : null,
                        ...versionGroups.map(([version, count]) => `${version} × ${count}`)].filter(Boolean).join(' · '),
                    }, summaryText),
                    backupCount > 10 ? React.createElement('button', {
                      type: 'button', 'data-testid': 'backup-expand-records', 'aria-expanded': backupDetails,
                      disabled: backupBusy || backupRestoreId !== null || backupDeleteId !== null,
                      className: svcButtonClass('ghost', 'sm'), onClick: () => setBackupDetails(value => !value),
                    }, translate(backupDetails ? 'backup.showFirst' : 'backup.showAll', { count: backupCount })) : null),
              backupCount > 0
                ? React.createElement('div', { 'data-testid': 'backup-list', style: { marginTop: '4px', display: 'grid', borderRadius: '10px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                    backupItems.filter((item, index) => backupDetails || index < 10 || item.id === backupRestoreId || item.id === backupDeleteId).map((item, index) => {
                      const isLatestRow = item.id === latestBackupId
                      const itemBytes = Math.max(0, Number(item.sizeBytes) || 0)
                      const sharePct = shareNumber(itemBytes, backupTotalBytes)
                      const hasShare = sharePct !== null && backupCount > 1
                      return React.createElement('div', {
                        key: item.id,
                        'data-testid': `backup-row-${item.id}`,
                        // 记录是同一张表里的行：用分隔线而不是每条各套一张卡片。
                        style: {
                          padding: '12px 14px',
                          borderTop: index > 0 ? '1px solid var(--dsw-alias-border-l1)' : 0,
                          color: 'var(--dsw-alias-label-primary)',
                        },
                      },
                      React.createElement('div', { className: 'dshsvc-backup-row-main' },
                        React.createElement('div', { className: 'dshsvc-backup-row-info' },
                          React.createElement('div', { 'aria-hidden': true, style: { display: 'flex', alignItems: 'center', flexShrink: 0, color: 'var(--dsw-alias-label-tertiary)' } },
                            React.createElement('svg', { width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round' },
                              React.createElement('polyline', { points: '21 8 21 21 3 21 3 8' }),
                              React.createElement('rect', { x: '1', y: '3', width: '22', height: '5' }),
                              React.createElement('line', { x1: '10', y1: '12', x2: '14', y2: '12' }))),
                          React.createElement('div', { className: 'dshsvc-backup-record', style: { minWidth: 0, flex: '1 1 auto' } },
                            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                              React.createElement('span', { style: { fontFamily: 'var(--dsh-svc-font-mono)', fontSize: '12.5px', fontWeight: 500, overflowWrap: 'anywhere', color: 'var(--dsw-alias-label-primary)' } }, item.name),
                              isLatestRow ? React.createElement('span', { 'data-testid': `backup-row-latest-${item.id}`, style: svcBadgeStyle('neutral') }, translate('backup.visual.latestBadge')) : null),
                            React.createElement('div', { className: 'dshsvc-backup-metadata', style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: '3px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
                              React.createElement('span', { style: { fontVariantNumeric: 'tabular-nums' } }, formatSize(item.sizeBytes), ' · ', formatSessionTime(item.createdAt, translate)),
                              hasShare ? React.createElement(React.Fragment, { key: 'share' },
                                React.createElement('span', { className: 'dshsvc-backup-meta-sep', 'aria-hidden': true }, '· '),
                                React.createElement('span', { style: { fontVariantNumeric: 'tabular-nums' } }, translate('backup.visual.shareOfTotal', { pct: sharePct }))) : null,
                              item.dshVersion ? React.createElement(React.Fragment, { key: 'version' },
                                React.createElement('span', { className: 'dshsvc-backup-meta-sep', 'aria-hidden': true }, '· '),
                                React.createElement('span', { 'data-testid': `backup-row-version-${item.id}`, title: backupVersionHint(item.dshVersion), className: 'dshsvc-number-hint', style: { gridColumn: hasShare ? 3 : 2, maxWidth: '100%', overflowWrap: 'anywhere', display: 'inline-flex', alignItems: 'center', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } }, 'DSH ', item.dshVersion)) : null))),
                        React.createElement('div', { className: 'dshsvc-backup-row-actions' },
                          backupDeleteId === item.id || backupRestoreId === item.id
                            ? null
                            : React.createElement('button', { className: svcButtonClass('row'), 'data-testid': `backup-export-${item.id}`, disabled: backupExportId !== null || backupBusy, onClick: () => exportBackup(item.id) }, translate(backupExportId === item.id ? 'backup.exporting' : 'backup.export')),
                          backupDeleteId === item.id || backupRestoreId === item.id
                            ? null
                            : React.createElement('button', { className: svcButtonClass('row'), disabled: backupBusy, onClick: () => prepareBackupRestore(item.id) }, translate(backupBusy && backupRestoreId === item.id ? 'backup.inspecting' : 'backup.restore')),
                          backupDeleteId === item.id || backupRestoreId === item.id
                            ? null
                            : React.createElement('button', { className: svcButtonClass('dangerGhost', 'sm'), 'data-variant': 'dangerGhost', disabled: backupBusy, onClick: () => setBackupDeleteId(item.id) }, translate('backup.delete')),
                        )),
                      backupDeleteId === item.id
                        ? React.createElement('div', { style: { marginTop: '8px', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--dsw-alias-state-error-primary)', background: 'rgba(235, 71, 71, 0.06)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
                            React.createElement('p', { style: { margin: 0, fontSize: '12px', color: 'var(--dsw-alias-state-error-primary)', fontWeight: 550 } }, translate('backup.confirmHint')),
                            React.createElement('div', { style: { display: 'flex', gap: '8px' } },
                              React.createElement('button', { className: svcButtonClass('danger', 'sm'), 'data-variant': 'danger', disabled: backupBusy, onClick: () => deleteBackup(item.id) }, translate('backup.confirm')),
                              React.createElement('button', { className: svcButtonClass('ghost', 'sm'), disabled: backupBusy, onClick: () => setBackupDeleteId(null) }, translate('backup.cancel'))))
                        : backupRestoreId === item.id
                          ? React.createElement('div', { 'data-testid': 'backup-restore-preflight', style: { marginTop: '10px', padding: '12px', borderRadius: '8px', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsw-alias-bg-layer-2)' } },
                              backupBusy && backupRestoreReport === null
                                ? React.createElement('p', { style: hint }, translate('backup.inspecting'))
                                : backupRestoreReport !== null
                                  ? React.createElement('div', null,
                                      React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                                        React.createElement('span', { style: svcBadgeStyle(backupRestoreReport.validForRestore ? 'success' : 'danger') }, translate(backupRestoreReport.validForRestore ? 'backup.integrity.ok' : 'backup.integrity.invalid')),
                                        React.createElement('span', { 'data-testid': 'backup-archive-format', style: svcBadgeStyle('neutral') }, translate('backup.integrity.format', { format: translate(backupRestoreReport.archiveFormat === 'v3' ? 'backup.format.v3' : backupRestoreReport.archiveFormat === 'v2' ? 'backup.format.v2' : 'backup.format.v1') })),
                                        (backupRestoreReport.dshVersion ?? backupRestorePlan?.reportSummary?.dshVersion)
                                          ? React.createElement('span', { 'data-testid': 'backup-source-version', style: svcBadgeStyle('info') }, translate('backup.integrity.sourceVersion', { version: backupRestoreReport.dshVersion ?? backupRestorePlan.reportSummary.dshVersion }))
                                          : null),
                                      React.createElement('div', { 'data-testid': 'backup-preflight-metrics', className: 'dshsvc-backup-preflight-metrics' },
                                        React.createElement('div', { style: { padding: '6px 8px', borderRadius: '6px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)' } },
                                          React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('backup.visual.preflightEntries')),
                                          React.createElement('div', { style: { fontSize: '13px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' } }, String(backupRestoreReport.archive?.entryCount || 0))),
                                        React.createElement('div', { style: { padding: '6px 8px', borderRadius: '6px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)' } },
                                          React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('backup.visual.preflightLogical')),
                                          React.createElement('div', { style: { fontSize: '13px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' } }, formatSize(backupRestoreReport.archive?.logicalBytes || 0))),
                                        React.createElement('div', { style: { padding: '6px 8px', borderRadius: '6px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)' } },
                                          React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('backup.visual.preflightSessions')),
                                          React.createElement('div', { style: { fontSize: '13px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' } }, String(backupRestoreReport.sections?.sessions?.files || 0))),
                                        React.createElement('div', { style: { padding: '6px 8px', borderRadius: '6px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)' } },
                                          React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('backup.visual.preflightConfigProfiles')),
                                          React.createElement('div', { style: { fontSize: '13px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' } }, `${backupRestoreReport.sections?.config?.files?.length || 0} / ${backupRestoreReport.sections?.profiles?.count || 0}`))),
                                      React.createElement('p', { style: Object.assign({}, hint, { margin: '6px 0 0' }) }, translate('backup.integrity.summary', {
                                        entries: backupRestoreReport.archive?.entryCount || 0,
                                        size: formatSize(backupRestoreReport.archive?.logicalBytes || 0),
                                        sessions: backupRestoreReport.sections?.sessions?.files || 0,
                                        config: backupRestoreReport.sections?.config?.files?.length || 0,
                                        profiles: backupRestoreReport.sections?.profiles?.count || 0,
                                      })),
                                      backupRestoreReport.validForRestore !== true
                                        ? React.createElement('ul', { style: Object.assign({}, hint, { margin: '6px 0 0', paddingLeft: '18px', color: 'var(--dsh-svc-danger)' }) }, (backupRestoreReport.issues || []).map((issue, index) => React.createElement('li', { key: index }, mapBackupRestoreError(issue.code))))
                                        : null)
                                  : null,
                              backupRestorePlan !== null ? React.createElement('div', { style: { marginTop: '8px' } },
                                // 跨平台提示（只读）：优先用计划里的（按映射后路径重算），没有计划时退回报告版。
                                (backupRestorePlan.notices?.length || backupRestoreReport?.notices?.length)
                                  ? React.createElement('ul', { 'data-testid': 'backup-restore-notices', style: Object.assign({}, hint, { margin: '0 0 8px', paddingLeft: '18px', color: 'var(--dsw-alias-state-warn-primary)' }) },
                                      (backupRestorePlan.notices?.length ? backupRestorePlan.notices : backupRestoreReport.notices).map((notice, index) => React.createElement('li', { key: `${notice.code}-${index}`, 'data-notice': notice.code }, translate(`backup.notice.${notice.code}`, { detail: notice.detail || '' }))))
                                  : null,
                                backupRestorePlan.targets?.profiles?.mapping?.some(entry => entry.patch || entry.manifest)
                                  ? React.createElement('p', { style: hint }, translate('backup.plan.cuaDefault')) : null,
                                // profile 映射（P1）：源 profile → 本机目标 profile。目标候选只有
                                // 「宿主清单」与「与源同名」两种；改动即让宿主按新映射重算计划。
                                (backupRestorePlan.targets?.profiles?.mapping?.length || 0) > 0
                                  ? React.createElement('div', { 'data-testid': 'backup-restore-mapping', style: { margin: '0 0 8px' } },
                                      React.createElement('div', { style: Object.assign({}, hint, { margin: '0 0 4px' }) }, translate('backup.plan.mappingHint')),
                                      backupRestorePlan.targets.profiles.mapping.map((entry) => {
                                        const choice = backupProfileChoice[entry.source] ?? { target: entry.target, manifest: entry.manifest === true }
                                        const candidates = [...new Set([entry.source, ...(backupTargetProfiles?.profiles ?? []).map((profile) => profile.name)])].sort()
                                        const change = (next) => changeBackupRestoreMapping(backupRestoreId, Object.assign({}, backupProfileChoice, { [entry.source]: next }))
                                        return React.createElement('div', { key: entry.source, style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', margin: '2px 0' } },
                                          React.createElement('span', { style: { fontFamily: 'var(--dsh-svc-font-mono)', fontSize: '11px' } }, entry.source),
                                          React.createElement('span', { style: hint }, '→'),
                                          React.createElement('select', {
                                            'data-testid': `backup-mapping-target-${entry.source}`,
                                            'aria-label': translate('backup.plan.mappingHint'),
                                            value: choice.target,
                                            disabled: backupBusy,
                                            onChange: (event) => change({ target: event.target.value, manifest: event.target.value === entry.source }),
                                            style: { fontSize: '11px', padding: '2px 4px' },
                                          }, candidates.map((candidate) => React.createElement('option', { key: candidate, value: candidate }, candidate))),
                                          React.createElement('label', { style: Object.assign({}, hint, { display: 'inline-flex', alignItems: 'center', gap: '4px' }) },
                                            React.createElement('input', {
                                              type: 'checkbox',
                                              'data-testid': `backup-mapping-manifest-${entry.source}`,
                                              checked: choice.manifest === true,
                                              disabled: backupBusy,
                                              onChange: (event) => change({ target: choice.target, manifest: event.target.checked }),
                                            }),
                                            translate('backup.plan.manifest')))
                                      }))
                                  : null,
                                React.createElement('p', { style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-warn-primary)', margin: '0 0 6px' }) }, translate('backup.restoreHint')),
                                React.createElement('ul', { style: Object.assign({}, hint, { margin: '0 0 8px', paddingLeft: '18px' }) },
                                  React.createElement('li', null, translate('backup.plan.sessions')),
                                  backupRestorePlan.diff?.version === 1 ? null : React.createElement('li', null, translate('backup.plan.config', { replace: backupRestorePlan.targets?.config?.replace?.length || 0, remove: backupRestorePlan.targets?.config?.remove?.length || 0 })),
                                  backupRestorePlan.diff?.version === 1 ? null : React.createElement('li', null, translate('backup.plan.profiles', { count: backupRestorePlan.targets?.profiles?.upsert?.length || 0 })),
                                  // 补丁层单独一行：为 0 时用「旧归档不覆盖现有配置」的说明替代，不能让
                                  // 用户以为 patch 也被回滚了（实际是刻意保留）。
                                  React.createElement('li', { 'data-testid': 'backup-plan-profile-patches' }, (backupRestorePlan.targets?.profiles?.patches?.length || 0) > 0
                                    ? translate('backup.plan.profilePatches', { count: backupRestorePlan.targets.profiles.patches.length })
                                    : translate('backup.plan.profilePatchesAbsent')),
                                  (backupRestorePlan.targets?.storages?.replace?.length || 0) > 0
                                    ? React.createElement('li', { 'data-testid': 'backup-plan-storages' }, translate('backup.plan.storages', { count: backupRestorePlan.targets.storages.replace.length, files: backupRestorePlan.targets.storages.replace.join(', ') }))
                                    : null),
                                backupBusy ? null : renderRestoreDiff(backupRestorePlan.diff),
                                React.createElement('p', { style: Object.assign({}, hint, { margin: '0 0 8px' }) }, translate('backup.plan.expires', { time: new Date(backupRestorePlan.expiresAt).toLocaleTimeString() })),
                                React.createElement('div', { style: { display: 'flex', gap: '8px' } },
                                  React.createElement('button', { className: svcButtonClass('danger', 'sm'), 'data-variant': 'danger', disabled: backupBusy, onClick: commitBackupRestore }, translate('backup.restoreConfirm')),
                                  React.createElement('button', { className: svcButtonClass('ghost', 'sm'), disabled: backupBusy, onClick: cancelBackupRestore }, translate('backup.cancel'))))
                                : React.createElement('button', { className: svcButtonClass('ghost', 'sm'), disabled: backupBusy, onClick: cancelBackupRestore }, translate('backup.cancel')))
                          : null)
                    }))
                : null))

          return React.createElement('div', { key: 'maintenance-card', 'data-testid': 'maintenance-card', style: card }, backupBlock)
      }
      return { BackupSection }
    }
