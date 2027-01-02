import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomicSync } from './host-fs.js'

const fields = ['purpose', 'provider', 'kind', 'ref', 'target']
const maxBytes = 1024 * 1024
const maxCredentialValueBytes = 4096
const credentialValueRe = /^[\x20-\x7e]+$/
const sameChannel = (a, b) => a.purpose === b.purpose && a.provider === b.provider
const matches = (a, b) => fields.every(key => a[key] === b?.[key])

// Header-safe credential value: no zero-width/control/non-ASCII characters may reach a header.
export function credentialValueValid(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxCredentialValueBytes && credentialValueRe.test(value)
}

// 只允许宿主生成的元数据；永不序列化调用方的整个对象。
function metadata(scope) {
  const row = Object.fromEntries(fields.map(key => [key, scope?.[key]]))
  if (!['quota', 'models'].includes(row.purpose) || fields.some(key =>
    typeof row[key] !== 'string' || !row[key] || row[key].length > 2048 || /[\x00-\x1f\x7f]/.test(row[key]))
    || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(row.ref)) throw new Error('invalid-grant')
  for (const target of row.target.split(',')) {
    const url = new URL(target)
    if (url.protocol !== 'https:' || (url.origin !== target &&
      !(target === url.origin + '/' + url.hash && /^#credential-target=[a-f0-9]{64}$/.test(url.hash)))) throw new Error('invalid-target')
  }
  return row
}

function load(path) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > maxBytes || (stat.mode & 0o022)) throw new Error('unsafe-grant-store')
    const data = JSON.parse(readFileSync(fd, 'utf8'))
    if (data.version !== 1 || !Array.isArray(data.grants)) throw new Error('invalid-grant-store')
    const ids = new Set(), channels = new Set()
    return data.grants.map(item => {
      const scope = metadata(item)
      const channel = scope.purpose + ':' + scope.provider
      if (typeof item.id !== 'string' || !/^[a-f0-9-]{36}$/.test(item.id) || ids.has(item.id) || channels.has(channel)) throw new Error('invalid-grant-store')
      ids.add(item.id)
      channels.add(channel)
      return { ...scope, id: item.id }
    })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** Per-reference write serialization and credential value generation shared by every host write path. */
export function createCredentialRefGates() {
  const refGates = new Map()
  const gateFor = (ref) => {
    if (typeof ref !== 'string' || ref === '') return null
    let gate = refGates.get(ref)
    if (gate === undefined) {
      gate = { tail: Promise.resolve(), generation: 0, changing: 0 }
      refGates.set(ref, gate)
    }
    return gate
  }
  return {
    refGeneration(ref) { return gateFor(ref)?.generation ?? 0 },
    refChanging(ref) { return (gateFor(ref)?.changing ?? 0) > 0 },
    // Serialize work for a reference. `state.change(fn)` advances the generation
    // before and after a real value write so previews from either side go stale.
    withRefLock(ref, work) {
      const gate = gateFor(ref)
      if (gate === null) return Promise.resolve().then(() => work({ generation: 0, changing: false, change: (fn) => Promise.resolve().then(fn) }))
      const run = gate.tail.then(() => work({
        generation: gate.generation,
        changing: gate.changing > 0,
        change: async (fn) => {
          gate.changing += 1
          gate.generation += 1
          try { return await fn() }
          finally { gate.changing -= 1; gate.generation += 1 }
        },
      }))
      gate.tail = run.then(() => undefined, () => undefined)
      return run
    },
  }
}

export function createCredentialGrants(dir) {
  const path = join(dir, 'dsh-service-credential-grants.json')
  const listeners = new Set()
  const refGates = createCredentialRefGates()
  let rows
  try { rows = load(path) } catch { rows = null }
  const current = () => {
    if (rows === null) throw new Error('grant-store-unavailable')
    return rows
  }
  // 只在用户确认时写入。先原子替换，再发布内存状态，失败不得放行。
  function commit(next, removed = []) {
    const data = JSON.stringify({ version: 1, grants: next })
    if (Buffer.byteLength(data) > maxBytes) throw new Error('grant-store-full')
    writeFileAtomicSync(path, data, { mode: 0o600, flush: true })
    rows = next
    for (const row of removed) for (const fn of listeners) fn({ ...row })
    return true
  }
  return {
    list: () => current().map(row => ({ ...row })),
    has: scope => rows?.some(row => matches(row, scope)) ?? false,
    grant(scope) {
      const item = metadata(scope)
      const old = current().find(row => sameChannel(row, item))
      if (old && matches(old, item)) return true
      return commit([...rows.filter(row => row !== old), { ...item, id: randomUUID() }], old ? [old] : [])
    },
    revoke(scope) {
      const old = current().find(row => matches(row, scope) && (!scope.id || scope.id === row.id))
      return old ? commit(rows.filter(row => row !== old), [old]) : false
    },
    revokeRef(ref) {
      const affected = current().filter(row => row.ref === ref)
      return !affected.length || commit(rows.filter(row => row.ref !== ref), affected)
    },
    onRevoke(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    ...refGates,
  }
}

// 即使业务开关关闭也可撤销。没有接受任意目标或引用的通用授权 RPC。
export function credentialGrantRoutes(store) {
  const handle = revoke => async payload => {
    try {
      if (revoke) {
        const row = store.list().find(item => item.id === payload?.id)
        if (!row || !store.revoke(row)) return { ok: false, error: 'grant-changed' }
      }
      return { ok: true, value: store.list() }
    } catch { return { ok: false, error: 'grant-store-unavailable' } }
  }
  return {
    'credential-grants': { handle: handle(false) },
    'credential-grant-revoke': { audit: true, handle: handle(true) },
  }
}
