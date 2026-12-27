const ALERT_TYPES = Object.keys(ALERT_RULES)
const ALERT_GROUPS = {}
for (const id of ALERT_TYPES) (ALERT_GROUPS[ALERT_RULES[id].group] ??= []).push(id)
const ALERT_STORE = 'dsh-service-alert-policy-v1'
const ALERT_I18N = { zh: {}, en: {} }
for (const [key, [cn, us]] of Object.entries({
  title: ['告警规则', 'Alert rules'], all: ['全部', 'All'], enabledCount: ['已启用 {count} / {total} 条规则', '{count} of {total} rules enabled'],
  condition: ['触发阈值', 'Threshold'], rule: ['规则', 'Rule'], enabled: ['启用', 'Enabled'],
  versions: ['版本与更新', 'Versions and updates'], storage: ['备份与存储', 'Backups and storage'],
  models: ['模型与额度', 'Models and quota'], service: ['服务与插件', 'Service and plugins'],
  update: ['新版本可用', 'Updates available'], network: ['更新检查网络异常', 'Update connection failures'], restart: ['升级完成待重启', 'Restart pending'],
  empty: ['尚未创建备份', 'No backups'], old: ['备份长期未更新', 'Outdated backups'], large: ['备份占用过大', 'Large backups'],
  disk: ['磁盘剩余空间不足', 'Low disk space'], cleanup: ['恢复后待清理', 'Cleanup after restore'],
  auth: ['模型认证异常', 'Authentication failures'], quota: ['额度查询持续失败', 'Manual quota check failures'], expiry: ['重置卡即将到期', 'Expiring reset cards'],
  route: ['子代理路由失效', 'Unavailable subagent routes'], usage: ['模型统计同步异常', 'Usage sync failures'],
  plugins: ['插件加载异常', 'Plugin load failures'], incompatible: ['插件版本不兼容', 'Incompatible plugins'], skills: ['技能加载异常', 'Skill load failures'],
  schedule: ['定时任务执行失败', 'Scheduled task failures'], sync: ['配置同步失败', 'Settings sync failures'],
  permissions: ['文件权限异常', 'Permission issues'], diagnostics: ['其他诊断警告', 'Other diagnostic warnings'],
  times: ['次', 'times'], days: ['天', 'days'], gb: ['GB', 'GB'], pct: ['%', '%'],
  reset: ['恢复默认设置', 'Reset settings'], note: ['设置自动保存在此浏览器。红色错误始终显示，不能关闭、忽略或推迟。', 'Saved in this browser. Errors cannot be turned off, ignored or snoozed.'],
  largeHint: ['总大小和磁盘占比均超过阈值', 'Both size and disk share must exceed the limits'], diskHint: ['可用空间和剩余比例均低于阈值', 'Both available space and percentage must be below the limits'],
  restore: ['恢复', 'Restore'], until: ['恢复时间：{time}', 'Resumes: {time}'], ignored: ['已忽略的提醒', 'Ignored alerts'], later: ['已推迟的提醒', 'Snoozed alerts'],
  ignore: ['忽略本次提醒', 'Ignore this occurrence'], disable: ['关闭此类提醒', 'Disable this type'], hidden: ['当前没有待处理的提醒', 'No active alerts'],
  restoreHidden: ['恢复隐藏的提醒（{count}）', 'Restore hidden alerts ({count})'],
  quotaText: ['额度查询连续失败至少 {times} 次：{names}。', 'Manual quota checks failed at least {times} times in a row: {names}.'],
  usageText: ['模型统计连续同步失败 {times} 次，仍有 {count} 个会话未计入。', 'Usage sync failed {times} times in a row. {count} session(s) still missing.'],
  largeText: ['备份占用 {size}，占磁盘总容量的 {pct}%。', 'Backups use {size} ({pct}% of disk capacity).'],
  incompatibleText: ['有 {count} 个插件因版本不兼容未加载{names}。', '{count} plugin(s) blocked by version requirements{names}.'],
})) {
  ALERT_I18N.zh[`alerts.${key}`] = cn
  ALERT_I18N.en[`alerts.${key}`] = us
}
function normalizeAlertPolicy(raw) {
  const limits = normalizeAlertLimits(raw?.limits)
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
  const [filter, setFilter] = React.useState('all')
  const h = React.createElement
  const t = (id, params) => translate(`alerts.${id}`, params)
  const button = (id, label, onClick) => h('button', { type: 'button', 'data-testid': id, onClick, className: svcButtonClass('ghost', 'sm') }, label)
  const row = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', padding: '12px 0', borderTop: '1px solid var(--dsh-svc-border)', fontSize: '14px', lineHeight: '22px' }
  const label = { flex: '1 1 155px', minWidth: 0, overflowWrap: 'anywhere' }
  const panel = { ...surface, borderRadius: '12px', background: 'var(--dsh-svc-card-bg)', minWidth: 0, padding: '16px', overflowWrap: 'anywhere' }
  const section = (key, children) => {
    return h('section', { key, 'data-testid': `alerts-group-${key}`, style: panel },
      h('h3', { style: heading }, t(key)), children)
  }
  const limitInput = (type, [id, , max, unit]) => h('label', { key: id, style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
    h('input', { key: `${id}-${policy.limits[id]}`, type: 'number', min: 1, max, step: 1, defaultValue: policy.limits[id],
      'aria-label': `${t(type)} · ${t(unit)}`, 'data-testid': `alert-limit-${id}`,
      style: { boxSizing: 'border-box', width: '78px', minHeight: '34px', padding: '5px 6px', fontVariantNumeric: 'tabular-nums', borderRadius: '6px', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-raised-bg)', color: 'inherit' },
      onKeyDown: event => { if (event.key === 'Enter') event.currentTarget.blur() },
      onBlur: event => {
        const value = Number(event.target.value)
        if (!Number.isSafeInteger(value) || value < 1 || value > max) { event.target.value = String(policy.limits[id]); return }
        if (value !== policy.limits[id]) save({ ...policy, limits: { ...policy.limits, [id]: value } })
      },
    }), t(unit))
  return h('div', { 'data-testid': 'config-alerts-page', style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: '16px' } },
    h('style', null, `
      .dshsvc-alert-table{container-type:inline-size;min-width:0}
      .dshsvc-alert-line{display:grid;grid-template-columns:minmax(0,1fr) minmax(240px,34%) 64px;gap:12px;align-items:center;padding:12px 16px;border-top:1px solid var(--dsh-svc-border);font-size:14px;line-height:22px}
      .dshsvc-alert-line>:last-child{justify-self:end;grid-column:3;grid-row:1}
      .dshsvc-alert-limits{display:flex;gap:8px 16px;flex-wrap:wrap;align-items:center;font-size:13px;color:var(--dsw-alias-label-secondary)}
      .dshsvc-alert-header{color:var(--dsw-alias-label-secondary);font-size:12px;border:0;padding-block:8px}
      @container(max-width:620px){
        .dshsvc-alert-line{grid-template-columns:minmax(0,1fr) auto;gap:8px 12px;padding:12px}
        .dshsvc-alert-line>:last-child{grid-column:2}
        .dshsvc-alert-header{display:none}
        .dshsvc-alert-limits{grid-row:2;grid-column:1/-1}
      }
      @media(pointer:coarse){.dshsvc-alert-limits input{min-height:44px}}
    `),
    h('div', { style: { ...row, borderTop: 'none', padding: 0 } },
      h('div', { style: label },
        h('strong', { 'data-testid': 'alerts-enabled-count', role: 'status', style: { fontSize: '16px', fontWeight: 600 } }, t('enabledCount', { count: ALERT_TYPES.length - policy.disabled.length, total: ALERT_TYPES.length })),
        h('div', { style: { ...hint, marginTop: '4px', fontSize: '13px' } }, t('note'))),
      button('alerts-reset', t('reset'), () => save({ ...normalizeAlertPolicy(), muted: policy.muted }))),
    ['later', 'ignored'].map(group => {
      const items = Object.entries(policy.muted).filter(([, item]) => (item.until === null) === (group === 'ignored'))
      if (!items.length) return null
      return section(group, items.map(([key, item]) => h('div', { key, style: row }, h('div', { style: label }, t(item.type),
        item.until ? h('div', { style: hint }, t('until', { time: formatTime(item.until) })) : null),
        button(`alert-restore-${item.type}`, t('restore'), () => { const muted = { ...policy.muted }; delete muted[key]; save({ ...policy, muted }) }))))
    }),
    h('div', { role: 'group', 'aria-label': t('title'), style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } },
      ['all', ...Object.keys(ALERT_GROUPS)].map(key => h('button', {
        key, type: 'button', 'data-testid': `alert-filter-${key}`, 'aria-pressed': filter === key,
        className: svcButtonClass('row') + ' dshsvc-btn--segment', onClick: () => setFilter(key),
      }, t(key)))),
    h('div', { className: 'dshsvc-alert-table', 'data-testid': 'alerts-rules-grid', style: { ...panel, padding: 0 } },
      h('div', { className: 'dshsvc-alert-line dshsvc-alert-header', 'aria-hidden': true },
        h('span', null, t('rule')), h('span', null, t('condition')), h('span', null, t('enabled'))),
      Object.entries(ALERT_GROUPS).filter(([key]) => filter === 'all' || filter === key).map(([group, types]) =>
        h('section', { key: group, 'data-testid': `alerts-group-${group}` },
          h('h3', { style: { ...heading, margin: 0, padding: '10px 16px', display: 'flex', gap: '12px', alignItems: 'center', background: 'var(--dsh-svc-raised-bg)' } },
            t(group), h('span', { style: { ...hint, margin: 0, fontVariantNumeric: 'tabular-nums' } }, `${types.filter(id => !policy.disabled.includes(id)).length} / ${types.length}`)),
          types.map(type => {
            const enabled = !policy.disabled.includes(type)
            const limits = ALERT_RULES[type].limits
            return h('div', { key: type, className: 'dshsvc-alert-line' },
              h('div', { style: { ...label, color: enabled ? 'var(--dsh-svc-text)' : 'var(--dsh-svc-text-muted)' } }, t(type),
                ['large', 'disk'].includes(type) ? h('div', { style: { ...hint, marginTop: '2px' } }, t(`${type}Hint`)) : null),
              limits?.length ? h('div', { className: 'dshsvc-alert-limits' }, limits.map(field => limitInput(type, field))) : null,
              h(SvcSwitch, { testId: `alert-toggle-${type}`, ariaLabel: t(type), checked: enabled, onClick: () => save({ ...policy, disabled: enabled ? [...policy.disabled, type] : policy.disabled.filter(id => id !== type) }) }))
          })))))
}
