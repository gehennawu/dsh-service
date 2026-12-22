// 只读清单：不导入插件、不解析安装源，不把发现的目录交给删除器。
import { lstat, readdir, realpath, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i
const service = '@gehennawu/dsh-service'
const homeFiles = new Map([
  ['dsh-ssh-ops', ['storages/db_ops_profiles.json', ...['profiles', 'settings', 'credentials', 'workspaces', 'known_hosts'].map(key => `storages/ssh_ops_${key}.json`)]],
  ['dsh-dream-skin', ['dream-skin.json', 'dream-skin.json.bak']],
  ['dsh-acp-agy', ['storages/antigravity_chat.json']],
  ['@local/dsh-cline-1017-routing', ['cline-1017-routing.json']],
  ['dshmarket', ['dsh-market/telemetry.json', 'dsh-market/printed-build-keys.json']],
  [service, ['config', 'quota', 'session-titles', 'sessions-deleted', 'skills-index', 'subagent-route', 'usage-index', 'model-workbench'].map(key => `dsh-service-${key}.json`)],
])
const profileFiles = new Map([
  ['@local/dsh-dynamic-card', ['data/dynamic-card/cards.json']],
  [service, ['dsh-service-model-workbench.json', 'dsh-service-main-model-fallback.json', 'dsh-service-config-history.json']],
  ['dshmarket', ['state.json', 'pending-rows.json', 'pending-updates.json', 'pending-checkout-links.json', 'presets.json', 'discovery-compatibility-v1.json.journal', 'discovery-github-compatibility-v1.json.journal'].map(key => `.dsh-market/${key}`)],
])

async function manifest(dir) {
  const path = join(dir, 'package.json')
  if (await realpath(path) !== path) throw new Error('linked-manifest')
  const info = await lstat(path)
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error('invalid-manifest')
  return JSON.parse(await readFile(path, 'utf8'))
}

// 只统计安装目录本身，不计嵌套依赖、符号链接、其他挂载点或工作区。
async function directoryBytes(root, device) {
  let bytes = 0
  const pending = [root]
  let budget = 50000
  while (pending.length) {
    const dir = pending.pop()
    if (await realpath(dir) !== dir) throw new Error('linked-directory')
    const entries = await readdir(dir, { withFileTypes: true })
    if ((budget -= entries.length) < 0) throw new Error('too-large')
    for (let i = 0; i < entries.length; i += 32) {
      await Promise.all(entries.slice(i, i + 32).map(async entry => {
        if (entry.isSymbolicLink() || entry.name === 'node_modules' || entry.name === '.git') return
        const path = join(dir, entry.name)
        const info = await lstat(path)
        if (info.dev !== device) return
        if (info.isDirectory()) pending.push(path)
        if (info.isFile()) bytes += info.size
      }))
    }
  }
  return bytes
}

async function installation(path, source) {
  if (source === 'link') return { source, bytes: null }
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink() || await realpath(path) !== path) return { source: 'link', bytes: null }
    if (!info.isDirectory()) throw new Error('not-directory')
    const pkg = await manifest(path)
    return { source, bytes: await directoryBytes(path, info.dev), version: /^[0-9][\w.+-]{0,63}$/.test(pkg.version) ? String(pkg.version) : null }
  } catch { return { source, bytes: null } }
}

async function knownBytes(roots, files) {
  let bytes = 0
  for (const root of roots) for (const file of files) {
    const path = join(root, file)
    try {
      if (await realpath(path) !== path) return null
      const info = await lstat(path)
      if (!info.isFile()) return null
      bytes += info.size
    } catch (error) { if (error.code !== 'ENOENT') return null }
  }
  return bytes
}

// SSH 插件默认以系统用户目录为根，而非 DSH_HOME。记录可能包含终端内容，只读文件元数据。
async function sshRecords(userHome) {
  const root = join(userHome, '.dsh')
  const dir = join(root, 'ssh-ops-logs')
  const journal = await knownBytes([root], ['ssh-ops-transfer-journal.json'])
  let logs = 0
  try {
    if (await realpath(dir) !== dir) return null
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isFile() && /\.(json|log)$/.test(entry.name)) logs += (await lstat(join(dir, entry.name))).size
    }
  } catch (error) { if (error.code !== 'ENOENT') return null }
  return journal === null ? null : journal + logs
}

export async function pluginStorage(home, profiles, items, userHome = homedir()) {
  const rows = new Map()
  let partial = false
  function add(name, install) {
    if (!rows.has(name)) rows.set(name, { name, installs: [] })
    rows.get(name).installs.push(install)
  }
  for (const profile of profiles) {
    const dir = join(home, 'profiles', profile)
    let pkg
    try { pkg = await manifest(dir) } catch { partial = true; continue }
    const deps = { ...pkg.optionalDependencies, ...pkg.dependencies }
    for (const [name, spec] of Object.entries(deps)) {
      if (name.startsWith('@deepseek-ai/')) continue
      if (!packageName.test(name) || name.length > 214 || typeof spec !== 'string') { partial = true; continue }
      const source = spec.startsWith('link:') ? 'link' : spec.startsWith('file:') ? 'file' : 'package'
      const path = join(dir, 'node_modules', name)
      add(name, { profile, ...await installation(path, source) })
    }
    const created = join(dir, 'created-plugins')
    try {
      if (await realpath(created) !== created) { partial = true; continue }
      for (const entry of await readdir(created, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[\da-f-]{36}$/i.test(entry.name)) continue
        const path = join(created, entry.name)
        const name = `@dsh-local/view-${entry.name}`
        if (Object.hasOwn(deps, name)) continue
        try {
          if ((await manifest(path)).name === name) add(name, { profile, ...await installation(path, 'created') })
        } catch { partial = true }
      }
    } catch (error) { if (error.code !== 'ENOENT') partial = true }
  }
  for (const row of rows.values()) {
    const roots = row.installs.map(({ profile }) => join(home, 'profiles', profile))
    const shared = await knownBytes([home], homeFiles.get(row.name) ?? [])
    const local = await knownBytes(roots, profileFiles.get(row.name) ?? [])
    row.dataBytes = shared === null || local === null || !(homeFiles.has(row.name) || profileFiles.has(row.name)) ? null : shared + local
    if (row.name === 'dsh-ssh-ops') row.recordBytes = await sshRecords(userHome)
    const candidates = items.filter(item => item.detail?.plugin === row.name || (row.name === service && item.id === 'modelsdev-cache'))
    row.cacheBytes = candidates.filter(i => !i.id.endsWith('-logs')).reduce((sum, i) => sum + i.bytes, 0)
    row.logBytes = candidates.filter(i => i.id.endsWith('-logs')).reduce((sum, i) => sum + i.bytes, 0)
    row.cleanupIds = candidates.map(i => i.id)
    row.installBytes = row.installs.some(i => i.bytes === null) ? null : row.installs.reduce((n, i) => n + i.bytes, 0)
  }
  const size = r => (r.installBytes ?? 0) + (r.dataBytes ?? 0) + (r.recordBytes ?? 0) + r.cacheBytes + r.logBytes
  return { partial, rows: [...rows.values()].sort((a, b) => size(b) - size(a) || a.name.localeCompare(b.name)) }
}
