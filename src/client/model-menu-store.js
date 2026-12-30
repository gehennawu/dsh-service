// 两个模型菜单各自创建实例；同一菜单的入口和面板共享会话快照。
function createModelMenuStore(idleSnapshot, emptyRequests, limit = Number.POSITIVE_INFINITY) {
  const stores = new Map()
  const storeFor = (sessionId) => {
    let entry = stores.get(sessionId)
    if (entry === undefined) {
      if (stores.size >= limit) {
        for (const [id, old] of stores) {
          if (old.listeners.size || old.snapshot.saving) continue
          stores.delete(id)
          break
        }
      }
      entry = { snapshot: idleSnapshot(), listeners: new Set(), ...emptyRequests, epoch: 0 }
      stores.set(sessionId, entry)
    }
    return entry
  }
  const emit = (entry) => {
    for (const listener of [...entry.listeners]) {
      try { listener() } catch (_) {}
    }
  }
  const patch = (entry, next) => {
    entry.snapshot = Object.assign({}, entry.snapshot, next)
    emit(entry)
  }
  const resetEntry = (entry) => {
    entry.epoch += 1
    Object.assign(entry, emptyRequests)
    entry.snapshot = idleSnapshot()
    emit(entry)
  }

  const useStoreSnapshot = (sessionId) => {
    const [snapshot, setSnapshot] = React.useState(() => storeFor(sessionId).snapshot)
    React.useEffect(() => {
      const entry = storeFor(sessionId)
      const listener = () => setSnapshot(entry.snapshot)
      setSnapshot(entry.snapshot)
      entry.listeners.add(listener)
      return () => { entry.listeners.delete(listener) }
    }, [sessionId])
    return snapshot
  }
  return { stores, storeFor, patch, resetEntry, useStoreSnapshot }
}

// 旧外壳可能不提供会话 hooks。两个菜单均须隐藏子会话入口。
function useModelMenuSubagent(props) {
  const addressed = typeof props?.useSession === 'function' && props.useSession(snapshot => snapshot?.subagent != null)
  const listed = typeof props?.useSessions === 'function' && props.useSessions(state => state?.byId?.[props.sessionId]?.origin === 'subagent')
  return addressed === true || listed === true
}
