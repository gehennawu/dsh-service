// Pure policy shared by health RPC validation and the browser settings page.
// An absent observation must never be interpreted as a recovery.
const failureLimit = id => [[id, 3, 10, 'times']]
export const ALERT_RULES = {
  update: { group: 'versions', observed: s => s.updateInfo && !s.updateError && s.updateInfo.dsh?.status !== 'unavailable' && s.updateInfo.plugin?.status !== 'unavailable' },
  network: { group: 'versions', limits: [['network', 2, 10, 'times']], observed: s => s.updateInfo && !s.updateError && !s.updateNetwork?.failed },
  restart: { group: 'versions', observed: s => s.version && s.installedVersion },
  empty: { group: 'storage', observed: s => s.backupLoaded },
  old: { group: 'storage', limits: [['old', 30, 365, 'days']], observed: s => s.backupLoaded },
  large: { group: 'storage', limits: [['largeGB', 5, 10240, 'gb'], ['largePct', 10, 100, 'pct']], observed: s => s.backupLoaded && s.health?.disk },
  disk: { group: 'storage', limits: [['diskGB', 5, 10240, 'gb'], ['diskPct', 10, 100, 'pct']], observed: s => s.health?.disk },
  cleanup: { group: 'storage', observed: s => s.backupLoaded },
  auth: { group: 'models', limits: failureLimit('auth'), observed: (s, key) => s.health?.modelAuthRecovered?.some(provider => alertKey('auth', provider) === key) },
  quota: { group: 'models', limits: failureLimit('quota'), observed: s => s.health?.quotaQueryFailures },
  expiry: { group: 'models', limits: [['expiry', 7, 90, 'days']], observed: s => s.health && s.quotaEnabled },
  route: { group: 'models', observed: s => s.health?.routeIssue === null },
  usage: { group: 'models', limits: failureLimit('usage'), observed: s => s.health && 'usageSyncFailure' in s.health },
  plugins: { group: 'service', observed: s => s.health?.pluginFailures },
  incompatible: { group: 'service', observed: s => s.health?.incompatiblePlugins },
  skills: { group: 'service', observed: s => s.health?.skillFailures },
  schedule: { group: 'service', limits: failureLimit('schedule'), observed: s => s.health?.scheduleFailures },
  sync: { group: 'service', observed: s => s.overviewLayoutReady },
  permissions: { group: 'service', observed: s => s.permissions },
  diagnostics: { group: 'service', observed: s => s.diagnostics },
}

const limitFields = Object.values(ALERT_RULES).flatMap(rule => rule.limits || [])
export function normalizeAlertLimits(raw) {
  const limits = {}
  for (const [id, fallback, max] of limitFields) {
    const value = raw?.[id]
    limits[id] = Number.isSafeInteger(value) && value > 0 && value <= max ? value : fallback
  }
  return limits
}

// Aggregate alerts last until the next clean observation. Counts, names and
// localized summaries are presentation data, not identifiers for an incident.
export function alertKey(type, subject) {
  const value = JSON.stringify([type, subject])
  let hash = 0
  for (let i = 0; i < value.length; i++) hash = (Math.imul(hash, 31) + value.charCodeAt(i)) | 0
  return `alert-${hash}`
}
