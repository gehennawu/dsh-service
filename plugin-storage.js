// 只读清单：不导入插件、不解析安装源，不把发现的目录交给删除器。
import { opendir, readdir, realpath, readFile } from 'node:fs/promises'
import { createScanControl } from './scan-coordinator.js'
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

function rethrowAbort(error, control) {
  if (error?.name === 'AbortError' || control.signal?.aborted) {
    control.check()
    throw error
  }
}

async function manifest(dir, control) {
  const path = join(dir, 'package.json')
  await control.step()
  if (await realpath(path) !== path) throw new Error('linked-manifest')
  control.check()
  const info = await control.stat(path)
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error('invalid-manifest')
  const text = await readFile(path, 'utf8')
  control.check()
  return JSON.parse(text)
}

// 只统计安装目录本身，不计嵌套依赖、符号链接、其他挂载点或工作区。
async function directoryBytes(root, device, control) {
  let bytes = 0
  let seen = 0
  const visit = async dir => {
    control.check()
    const real = await realpath(dir)
    control.check()
    if (real !== dir) throw new Error('linked-directory')
    let handle
    try { handle = await opendir(dir) } catch (error) { control.check(); throw error }
    try {
      let batch = []
      const flush = async () => {
        if (batch.length === 0) return
        const entries = batch
        batch = []
        for (const entry of entries) await control.step()
        const directories = []
        const settled = await Promise.allSettled(entries.map(async entry => {
          if (entry.isSymbolicLink() || entry.name === 'node_modules' || entry.name === '.git') return
          const path = join(dir, entry.name)
          const info = await control.stat(path)
          if (info.dev !== device) return
          return { path, info }
        }))
        control.check()
        let failure
        const files = []
        for (const result of settled) {
          if (result.status === 'rejected') { failure ??= result.reason; continue }
          if (result.value === undefined) continue
          const { path, info } = result.value
          if (info.isDirectory()) directories.push(path)
          if (info.isFile()) files.push(info.size)
        }
        if (failure !== undefined) throw failure
        for (const size of files) bytes += size
        for (const path of directories) await visit(path)
      }
      for (;;) {
        control.check()
        const entry = await handle.read()
        if (entry === null) break
        if (++seen > 50000) throw new Error('too-large')
        batch.push(entry)
        if (batch.length >= control.pluginConcurrency) await flush()
      }
      await flush()
    } finally {
      await handle.close().catch(() => {})
    }
  }
  await visit(root)
  return bytes
}

async function installation(path, source, control) {
  await control.step()
  if (source === 'link') return { source, bytes: null }
  try {
    const info = await control.stat(path)
    const real = await realpath(path)
    control.check()
    if (info.isSymbolicLink() || real !== path) return { source: 'link', bytes: null }
    if (!info.isDirectory()) throw new Error('not-directory')
    const pkg = await manifest(path, control)
    return { source, bytes: await directoryBytes(path, info.dev, control), version: /^[0-9][\w.+-]{0,63}$/.test(pkg.version) ? String(pkg.version) : null }
  } catch (error) {
    rethrowAbort(error, control)
    return { source, bytes: null }
  }
}

async function knownBytes(roots, files, control) {
  let bytes = 0
  for (const root of roots) for (const file of files) {
    const path = join(root, file)
    await control.step()
    try {
      if (await realpath(path) !== path) return null
      control.check()
      const info = await control.stat(path)
      if (!info.isFile()) return null
      bytes += info.size
    } catch (error) {
      rethrowAbort(error, control)
      if (error.code !== 'ENOENT') return null
    }
  }
  return bytes
}

// SSH 插件默认以系统用户目录为根，而非 DSH_HOME。记录可能包含终端内容，只读文件元数据。
async function sshRecords(userHome, control) {
  const root = join(userHome, '.dsh')
  const dir = join(root, 'ssh-ops-logs')
  const journal = await knownBytes([root], ['ssh-ops-transfer-journal.json'], control)
  let logs = 0
  try {
    if (await realpath(dir) !== dir) return null
    control.check()
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      await control.step()
      if (entry.isFile() && /\.(json|log)$/.test(entry.name)) logs += (await control.stat(join(dir, entry.name))).size
    }
  } catch (error) {
    rethrowAbort(error, control)
    if (error.code !== 'ENOENT') return null
  }
  return journal === null ? null : journal + logs
}

export async function pluginStorage(home, profiles, items, userHome = homedir(), budget = undefined) {
  const control = budget?.pluginConcurrency ? budget : createScanControl(budget)
  const rows = new Map()
  let partial = false
  function add(name, install) {
    if (!rows.has(name)) rows.set(name, { name, installs: [] })
    rows.get(name).installs.push(install)
  }
  for (const profile of profiles) {
    await control.step()
    const dir = join(home, 'profiles', profile)
    let pkg
    try { pkg = await manifest(dir, control) } catch (error) { rethrowAbort(error, control); partial = true; continue }
    const deps = { ...pkg.optionalDependencies, ...pkg.dependencies }
    for (const [name, spec] of Object.entries(deps)) {
      await control.step()
      if (name.startsWith('@deepseek-ai/')) continue
      if (!packageName.test(name) || name.length > 214 || typeof spec !== 'string') { partial = true; continue }
      const source = spec.startsWith('link:') ? 'link' : spec.startsWith('file:') ? 'file' : 'package'
      const path = join(dir, 'node_modules', name)
      add(name, { profile, ...await installation(path, source, control) })
    }
    const created = join(dir, 'created-plugins')
    try {
      if (await realpath(created) !== created) { partial = true; continue }
      control.check()
      for (const entry of await readdir(created, { withFileTypes: true })) {
        await control.step()
        if (!entry.isDirectory() || !/^[\da-f-]{36}$/i.test(entry.name)) continue
        const path = join(created, entry.name)
        const name = `@dsh-local/view-${entry.name}`
        if (Object.hasOwn(deps, name)) continue
        try {
          if ((await manifest(path, control)).name === name) add(name, { profile, ...await installation(path, 'created', control) })
        } catch (error) { rethrowAbort(error, control); partial = true }
      }
    } catch (error) {
      rethrowAbort(error, control)
      if (error.code !== 'ENOENT') partial = true
    }
  }
  for (const row of rows.values()) {
    const roots = row.installs.map(({ profile }) => join(home, 'profiles', profile))
    const shared = await knownBytes([home], homeFiles.get(row.name) ?? [], control)
    const local = await knownBytes(roots, profileFiles.get(row.name) ?? [], control)
    row.dataBytes = shared === null || local === null || !(homeFiles.has(row.name) || profileFiles.has(row.name)) ? null : shared + local
    if (row.name === 'dsh-ssh-ops') row.recordBytes = await sshRecords(userHome, control)
    const candidates = items.filter(item => item.detail?.plugin === row.name || (row.name === service && item.id === 'modelsdev-cache'))
    row.cacheBytes = candidates.filter(i => !i.id.endsWith('-logs')).reduce((sum, i) => sum + i.bytes, 0)
    row.logBytes = candidates.filter(i => i.id.endsWith('-logs')).reduce((sum, i) => sum + i.bytes, 0)
    row.cleanupIds = candidates.map(i => i.id)
    row.installBytes = row.installs.some(i => i.bytes === null) ? null : row.installs.reduce((n, i) => n + i.bytes, 0)
  }
  const size = r => (r.installBytes ?? 0) + (r.dataBytes ?? 0) + (r.recordBytes ?? 0) + r.cacheBytes + r.logBytes
  return { partial, rows: [...rows.values()].sort((a, b) => size(b) - size(a) || a.name.localeCompare(b.name)) }
}
