// 非严重提醒的唯一类别与阈值清单。阈值只接收有界整数，偏好按浏览器保存。
const ALERT_GROUPS = {
  versions: ['update', 'network', 'restart'],
  storage: ['empty', 'old', 'large', 'disk', 'cleanup'],
  models: ['auth', 'quota', 'expiry', 'route', 'usage'],
  service: ['plugins', 'incompatible', 'skills', 'schedule', 'sync', 'memory', 'permissions', 'diagnostics'],
}
const ALERT_LIMITS = {
  network: [['network', 2, 10, 'times']], old: [['old', 30, 365, 'days']],
  large: [['largeGB', 5, 10240, 'gb'], ['largePct', 10, 100, 'pct']],
  disk: [['diskGB', 5, 10240, 'gb'], ['diskPct', 10, 100, 'pct']],
  expiry: [['expiry', 7, 90, 'days']], memory: [['memoryPct', 85, 100, 'pct'], ['memoryMinutes', 5, 60, 'minutes']],
  ...Object.fromEntries(['auth', 'quota', 'schedule', 'usage'].map(id => [id, [[id, 3, 10, 'times']]])),
}
const ALERT_TYPES = Object.values(ALERT_GROUPS).flat()
const ALERT_STORE = 'dsh-service-alert-policy-v1'
const ALERT_I18N = { zh: {}, en: {} }
for (const [key, [cn, us]] of Object.entries({
  title: ['提醒管理', 'Alerts'], versions: ['版本与更新', 'Versions and updates'], storage: ['备份与存储', 'Backups and storage'],
  models: ['模型与额度', 'Models and quota'], service: ['服务与插件', 'Service and plugins'],
  update: ['新版本可用', 'Updates available'], network: ['更新检查网络异常', 'Update connection failures'], restart: ['升级完成待重启', 'Restart pending'],
  empty: ['尚未创建备份', 'No backups'], old: ['备份长期未更新', 'Outdated backups'], large: ['备份占用过大', 'Large backups'],
  disk: ['磁盘剩余空间不足', 'Low disk space'], cleanup: ['恢复后待清理', 'Cleanup after restore'],
  auth: ['模型认证异常', 'Authentication failures'], quota: ['额度查询持续失败', 'Manual quota check failures'], expiry: ['重置卡即将到期', 'Expiring reset cards'],
  route: ['子代理路由失效', 'Unavailable subagent routes'], usage: ['模型统计同步异常', 'Usage sync failures'],
  plugins: ['插件加载异常', 'Plugin load failures'], incompatible: ['插件版本不兼容', 'Incompatible plugins'], skills: ['技能加载异常', 'Skill load failures'],
  schedule: ['定时任务执行失败', 'Scheduled task failures'], sync: ['配置同步失败', 'Settings sync failures'], memory: ['容器内存持续紧张', 'Sustained memory pressure'],
  permissions: ['文件权限异常', 'Permission issues'], diagnostics: ['其他诊断警告', 'Other diagnostic warnings'],
  times: ['次', 'times'], days: ['天', 'days'], minutes: ['分钟', 'min'], gb: ['GB', 'GB'], pct: ['%', '%'],
  reset: ['恢复默认设置', 'Reset settings'], note: ['设置自动保存在此浏览器。红色错误始终显示，不能关闭、忽略或推迟。', 'Saved in this browser. Errors cannot be turned off, ignored or snoozed.'],
  largeHint: ['总大小和磁盘占比均超过阈值', 'Both size and disk share must exceed the limits'], diskHint: ['可用空间和剩余比例均低于阈值', 'Both available space and percentage must be below the limits'],
  memoryHint: ['使用率达到阈值并持续指定时间', 'At or above the threshold for the full duration'],
  restore: ['恢复', 'Restore'], until: ['恢复时间：{time}', 'Resumes: {time}'], ignored: ['已忽略的提醒', 'Ignored alerts'], later: ['已推迟的提醒', 'Snoozed alerts'],
  ignore: ['忽略本次提醒', 'Ignore this occurrence'], disable: ['关闭此类提醒', 'Disable this type'], hidden: ['当前没有待处理的提醒', 'No active alerts'],
  restoreHidden: ['恢复隐藏的提醒（{count}）', 'Restore hidden alerts ({count})'],
  quotaText: ['额度查询连续失败至少 {times} 次：{names}。', 'Manual quota checks failed at least {times} times in a row: {names}.'],
  usageText: ['模型统计连续同步失败 {times} 次，仍有 {count} 个会话未计入。', 'Usage sync failed {times} times in a row. {count} session(s) still missing.'],
  largeText: ['备份占用 {size}，占磁盘总容量的 {pct}%。', 'Backups use {size} ({pct}% of disk capacity).'],
  memoryText: ['容器内存使用率已连续 {minutes} 分钟达到或超过 {pct}%，当前为 {current}%。', 'Container memory has been at or above {pct}% for {minutes} min. Current: {current}%.'],
  incompatibleText: ['有 {count} 个插件因版本不兼容未加载{names}。', '{count} plugin(s) blocked by version requirements{names}.'],
})) {
  ALERT_I18N.zh[`alerts.${key}`] = cn
  ALERT_I18N.en[`alerts.${key}`] = us
}
function normalizeAlertPolicy(raw) {
  const limits = {}
  for (const [id, fallback, max] of Object.values(ALERT_LIMITS).flat()) {
    const value = raw?.limits?.[id]
    limits[id] = Number.isSafeInteger(value) && value > 0 && value <= max ? value : fallback
  }
  const disabled = ALERT_TYPES.filter(id => Array.isArray(raw?.disabled) && raw.disabled.includes(id))
  const muted = {}
  for (const [key, entry] of Object.entries(raw?.muted || {})) {
    if (!/^alert--?\d+$/.test(key) || !ALERT_TYPES.includes(entry?.type)) continue
    if (entry.until === null || (Number.isFinite(entry.until) && entry.until > Date.now() && entry.until <= Date.now() + 7 * 86400000)) muted[key] = { type: entry.type, until: entry.until }
  }
  return { limits, disabled, muted }
}
function readAlertPolicy() {
  try { return normalizeAlertPolicy(JSON.parse(localStorage.getItem(ALERT_STORE) || '{}')) } catch (_) { return normalizeAlertPolicy() }
}
function AlertRecovery({ clear, resolved }) {
  React.useEffect(() => { if (resolved) clear(resolved.split(',')) }, [resolved])
  return null
}
function AlertSettings({ policy, save, translate, formatTime, surface, heading, hint }) {
  const h = React.createElement
  const t = (id, params) => translate(`alerts.${id}`, params)
  const button = (id, label, onClick) => h('button', { type: 'button', 'data-testid': id, onClick, className: svcButtonClass('ghost', 'sm') }, label)
  const row = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', padding: '10px 0', borderTop: '1px solid var(--dsh-svc-border)', fontSize: '13px' }
  const label = { flex: '1 1 155px', minWidth: 0, overflowWrap: 'anywhere' }
  const panel = { ...surface, marginBottom: '12px', padding: '12px 16px' }
  const section = (key, children) => h('section', { key, style: panel }, h('div', { style: heading }, t(key)), children)
  const limitInput = (type, [id, , max, unit]) => h('label', { key: id, style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
    h('input', { key: `${id}-${policy.limits[id]}`, type: 'number', min: 1, max, step: 1, defaultValue: policy.limits[id],
      'aria-label': `${t(type)} · ${t(unit)}`, 'data-testid': `alert-limit-${id}`,
      style: { width: '68px', padding: '5px 6px', borderRadius: '6px', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-raised-bg)', color: 'inherit' },
      onKeyDown: event => { if (event.key === 'Enter') event.currentTarget.blur() },
      onBlur: event => {
        const value = Number(event.target.value)
        if (!Number.isSafeInteger(value) || value < 1 || value > max) { event.target.value = String(policy.limits[id]); return }
        if (value !== policy.limits[id]) save({ ...policy, limits: { ...policy.limits, [id]: value } })
      },
    }), t(unit))
  return h('div', { 'data-testid': 'config-alerts-page' },
    h('div', { style: { ...row, borderTop: 'none' } }, h('span', { style: { ...hint, ...label } }, t('note')),
      button('alerts-reset', t('reset'), () => save({ ...normalizeAlertPolicy(), muted: policy.muted }))),
    ['later', 'ignored'].map(group => {
      const items = Object.entries(policy.muted).filter(([, item]) => (item.until === null) === (group === 'ignored'))
      if (!items.length) return null
      return section(group, items.map(([key, item]) => h('div', { key, style: row }, h('div', { style: label }, t(item.type),
        item.until ? h('div', { style: hint }, t('until', { time: formatTime(item.until) })) : null),
        button(`alert-restore-${item.type}`, t('restore'), () => { const muted = { ...policy.muted }; delete muted[key]; save({ ...policy, muted }) }))))
    }),
    Object.entries(ALERT_GROUPS).map(([group, types]) => section(group, types.map(type => {
      const enabled = !policy.disabled.includes(type)
      return h('div', { key: type, style: row },
        h('div', { style: label }, t(type), ['large', 'disk', 'memory'].includes(type) ? h('div', { style: hint }, t(`${type}Hint`)) : null),
        h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, (ALERT_LIMITS[type] || []).map(field => limitInput(type, field))),
        h(SvcSwitch, { testId: `alert-toggle-${type}`, ariaLabel: t(type), checked: enabled, onClick: () => save({ ...policy, disabled: enabled ? [...policy.disabled, type] : policy.disabled.filter(id => id !== type) }) }))
    }))))
}
