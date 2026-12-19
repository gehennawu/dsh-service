// 只保存固定动作、布尔状态及数量；不接受自由文本、请求体或配置快照。
import { lstat, readFile, writeFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { MODEL_FIELDS, ROUTE_FIELDS } from './model-config-schema.js'

const LIMIT = 100
const actions = new Map(Object.entries({
  'models3-save-model': 'model', 'models3-add-models': 'addModels', 'models3-save-route': 'route',
  'models3-create-commit': 'create', 'models3-remove-commit': 'remove', 'models3-restore-commit': 'restore',
  'models3-credential-commit': 'credential', 'models3-model-enabled': 'availability', 'models3-enabled-commit': 'availability',
  'main-model-fallback-save': 'fallback', 'main-model-fallback-defaults-save': 'defaults',
  'quota-config': 'quota', 'quota-realm-caps': 'caps', 'quota-reset-card': 'reset',
  'quota-credential-set': 'quotaKey', 'quota-credential-unset': 'quotaKeyRemoved',
  'skills-toggle': 'skill', 'skills-fix-keys': 'skillKeys',
}))
const kinds = new Set([...actions.values(), 'partialCredential', 'feature', 'settingsNav', 'quotaCards', 'subagent'])
const fields = new Set(['order', 'hidden', 'mode', 'fallbacks', 'preset', 'provider', 'model', 'reasoningEffort'])
const modelFields = new Set([...MODEL_FIELDS, ...ROUTE_FIELDS])
const allowed = (v) => typeof v === 'boolean' || (Number.isSafeInteger(v) && v >= 0) || ['inherit', 'follow', 'custom'].includes(v)

export function createConfigHistory(dir, features) {
  const file = dir ? join(dir, 'dsh-service-config-history.json') : null
  let entries = []
  let loaded = false
  let persistent = false
  let tail = Promise.resolve()
  function project(item) {
    if (!kinds.has(item?.kind) || !Number.isSafeInteger(item.at) || item.at <= 0) return null
    const row = { at: item.at, kind: item.kind }
    if (item.kind === 'feature') {
      if (typeof item.feature !== 'string' || !Object.hasOwn(features, item.feature)) return null
      row.feature = item.feature
    }
    if (typeof item.enabled === 'boolean') row.enabled = item.enabled
    if (Array.isArray(item.edited)) row.edited = [...new Set(item.edited.filter((field) => modelFields.has(field)))]
    if (Array.isArray(item.changes)) {
      row.changes = []
      for (const change of item.changes.slice(0, fields.size)) {
        if (!fields.has(change?.field)) continue
        const detail = { field: change.field }
        if (allowed(change.before) && allowed(change.after)) Object.assign(detail, { before: change.before, after: change.after })
        row.changes.push(detail)
      }
    }
    return row
  }
  async function load() {
    if (loaded || !file) return
    loaded = true
    try {
      const info = await lstat(file)
      if (!info.isFile() || info.size > 256 * 1024) return
      const stored = JSON.parse(await readFile(file, 'utf8'))
      if (stored?.version !== 1 || !Array.isArray(stored.items)) return
      entries = stored.items.slice(0, LIMIT).map(project).filter(Boolean)
      persistent = true
    } catch (e) { persistent = e?.code === 'ENOENT' }
  }
  function enqueue(work) {
    tail = tail.then(load).then(work).catch(() => { persistent = false })
    return tail
  }
  const record = (item) => {
    const row = project({ ...item, at: Date.now() })
    if (!row) return
    return enqueue(async () => {
      entries = [row, ...entries.slice(0, LIMIT - 1)]
      if (!persistent) return
      const tmp = `${file}.${randomUUID()}.tmp`
      try {
        await writeFile(tmp, JSON.stringify({ version: 1, items: entries }), { mode: 0o600, flag: 'wx' })
        await rename(tmp, file)
      } catch (error) {
        if (error?.code !== 'EEXIST') await unlink(tmp).catch(() => {})
        throw error
      }
    })
  }
  const compare = (kind, before, after) => {
    const changes = []
    for (const field of kind === 'subagent' ? ['mode', 'fallbacks', 'preset', 'provider', 'model', 'reasoningEffort'] : ['order', 'hidden']) {
      const a = before?.[field], b = after?.[field]
      if (JSON.stringify(a) === JSON.stringify(b)) continue
      const change = { field }
      if (['order', 'hidden', 'fallbacks'].includes(field)) {
        const from = Array.isArray(a) ? a.length : 0, to = Array.isArray(b) ? b.length : 0
        if (!from && !to && field !== 'order') continue
        if (from !== to) Object.assign(change, { before: from, after: to })
      } else if (field === 'mode') Object.assign(change, { before: a, after: b })
      changes.push(change)
    }
    if (changes.length) return record({ kind, changes })
  }
  const success = (endpoint, value, payload) => {
    const kind = actions.get(endpoint)
    if (!kind) return
    if (kind === 'credential' && value?.configurationFailed) return record({ kind: 'partialCredential' })
    if (kind === 'model' || kind === 'route') {
      const edited = [...Object.keys(payload?.patch ?? {}), ...(Array.isArray(payload?.unset) ? payload.unset : [])]
      if (payload?.compatEdits) edited.push('compat')
      return record({ kind, edited })
    }
    return record({ kind, enabled: kind === 'availability' ? value?.enabled : undefined })
  }
  return {
    compare, success,
    feature: (feature, enabled) => record({ kind: 'feature', feature, enabled }),
    async list() {
      await enqueue(() => {})
      return { items: structuredClone(entries), persistent, limit: LIMIT }
    },
  }
}
