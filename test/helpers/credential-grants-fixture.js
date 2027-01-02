import { createCredentialRefGates } from '../../credential-grants.js'

const FIELDS = ['purpose', 'provider', 'ref', 'target', 'kind']
const scopeOf = (value) => Object.fromEntries(FIELDS.map((field) => [field, value[field]]))
export function createCredentialGrantsFixture({ failRevokeRef = false } = {}) {
  const scopes = new Map()
  const listeners = new Set()
  const refGates = createCredentialRefGates()
  let nextId = 1
  const same = (left, right) => FIELDS.every((field) => left[field] === right[field])
  const remove = (entry) => {
    scopes.delete(entry.id)
    const plain = scopeOf(entry)
    for (const listener of listeners) listener(plain)
  }
  const validTarget = (target) => {
    try {
      const url = new URL(target.split('/#')[0])
      return /^https:\/\/[^/]+\/#credential-target=[0-9a-f]{64}$/.test(target) && url.protocol === 'https:' && !url.port
    } catch (_) { return false }
  }
  return {
    scopes, failRevokeRef,
    has(scope) { return [...scopes.values()].some((entry) => same(entry, scope)) },
    grant(scope) {
      if (!validTarget(scope?.target)) throw new Error('invalid-target')
      for (const entry of [...scopes.values()]) if (entry.purpose === scope.purpose && entry.provider === scope.provider) remove(entry)
      const entry = { ...scopeOf(scope), id: 'grant-' + nextId++ }
      scopes.set(entry.id, entry)
      return true
    },
    revoke(scope) {
      let removed = false
      for (const entry of [...scopes.values()]) if (same(entry, scope)) { remove(entry); removed = true }
      return removed
    },
    revokeRef(ref) {
      if (this.failRevokeRef) throw new Error('revoke-failed')
      let count = 0
      for (const entry of [...scopes.values()]) if (entry.ref === ref) { remove(entry); count += 1 }
      return count
    },
    list() { return [...scopes.values()].map((entry) => ({ ...entry })) },
    onRevoke(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    ...refGates,
  }
}
