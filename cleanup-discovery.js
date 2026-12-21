// 模型只选择探查类别。文件名和可操作 ID 都由宿主构造，缓存不包含文件列表或删除许可。
import { lstat, readdir, realpath, readFile, rename, writeFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { storageEvidence } from './plugin-storage.js'

const categories = new Set(['cache', 'logs', 'backup', 'history'])
const rules = new Map([
  ['dsh-ssh-ops', ['ssh-history:30', 'ssh-history:60', 'ssh-history:90']],
  ['dsh-dream-skin', ['skin-backup']],
])
const safeKinds = values => Array.isArray(values) ? [...new Set(values.filter(x => categories.has(x)))] : []

// 未适配的存储只读。仅匹配同名插件专属目录的一级普通文件，绝不递归或外发文件名。
async function measure(home, user, name, kinds) {
  if (!home || !/^(?:@[\w.-]+\/)?[a-z0-9][a-z0-9._-]{1,100}$/i.test(name)) return []
  const slug = name.split('/').pop()
  const found = []
  for (const kind of kinds) {
    const paths = [join(home, slug, kind), join(home, `${slug}-${kind}`)]
    if (kind === 'cache') paths.push(join(user, '.cache', slug))
    for (const dir of new Set(paths)) {
      try {
        if (await realpath(dir) !== dir) continue
        const entries = await readdir(dir, { withFileTypes: true })
        if (entries.length > 1000) continue
        let bytes = 0, count = 0
        for (const entry of entries) {
          if (!entry.isFile()) continue
          const info = await lstat(join(dir, entry.name))
          if (!info.isFile() || info.nlink !== 1) continue
          bytes += info.size
          count++
        }
        if (count) found.push({ kind, bytes, count, location: dir.startsWith(home + '/') ? 'DSH_HOME/' + dir.slice(home.length + 1) : '~/.cache/' + slug })
      } catch { /* 无法核实不展示 */ }
    }
  }
  return found
}

export function createDiscovery(home, spaceCleanup, user = homedir()) {
  const cache = new Map()
  const file = home && join(home, 'dsh-service-analysis-v1.json')
  let loaded = false
  async function load() {
    if (loaded || !file) return
    loaded = true
    try {
      if (await realpath(file) !== file) return
      const info = await lstat(file)
      if (!info.isFile() || info.size > 65536) return
      const data = JSON.parse(await readFile(file, 'utf8'))
      if (!Array.isArray(data)) return
      for (const row of data.slice(-256)) if (/^[\da-f]{64}$/.test(row?.key)) cache.set(row.key, safeKinds(row.kinds))
    } catch { /* 缺失或损坏时重新分析 */ }
  }
  async function save() {
    if (!file || await realpath(home).catch(() => '') !== home) return
    const tmp = file + '.' + randomUUID()
    try {
      await writeFile(tmp, JSON.stringify([...cache].map(([key, kinds]) => ({ key, kinds }))), { flag: 'wx', mode: 0o600 })
      await rename(tmp, file)
    } catch { await unlink(tmp).catch(() => {}) }
  }
  async function prepare(rows, force, refresh = false) {
    await load()
    const jobs = []
    if (refresh && !cache.size) return jobs
    for (const row of rows.slice(0, 40)) {
      const evidence = await storageEvidence(home, row)
      const key = evidence.fingerprint
      const kinds = force ? undefined : cache.get(key)
      if (refresh && !kinds) continue
      const ids = rules.get(row.name) ?? []
      const verified = ids.length ? await spaceCleanup.extra(ids) : []
      const { name, dataBytes, recordBytes, cacheBytes, logBytes } = row
      const facts = { name, dataBytes, recordBytes, cacheBytes, logBytes, signals: evidence.signals, snippets: evidence.snippets,
        verified: verified.map(({ id, bytes, count }) => ({ type: id.split(':')[0], bytes, count, days: id.split(':')[1] })) }
      jobs.push({ key, facts, kinds, verified })
    }
    return jobs
  }
  async function finish(jobs, findings = []) {
    const pending = jobs.filter(j => !j.kinds)
    const notes = new Map()
    for (const entry of findings) {
      if (!Number.isInteger(entry?.index) || !pending[entry.index]) continue
      const job = pending[entry.index]
      job.kinds = safeKinds(entry.probes)
      if (typeof entry.note === 'string') {
        const note = entry.note.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 240)
        if (note && job.verified.length) notes.set(job.facts.name, note)
      }
    }
    const items = [], evidence = [], unknown = [], inactive = []
    for (const job of jobs) {
      const { name, snippets } = job.facts
      const kinds = job.kinds ?? []
      if (pending.includes(job)) cache.set(job.key, kinds)
      if (job.verified.length) {
        items.push(...job.verified)
        evidence.push({ name, ids: job.verified.map(x => x.id), snippets: snippets.slice(0, 3), note: notes.get(name) })
      } else if (!rules.has(name)) {
        for (const match of await measure(home, user, name, kinds)) unknown.push({ name, ...match })
      }
      if (!job.verified.length && !unknown.some(entry => entry.name === name)) inactive.push(name)
    }
    while (cache.size > 256) cache.delete(cache.keys().next().value)
    if (pending.length) await save()
    return { count: jobs.length, cached: jobs.length - pending.length, items, evidence, unknown, inactive }
  }
  return { prepare, finish }
}
