// 测试专用：按真机 Cordis Context Proxy 的规则保护服务属性读取。
// 真机在根 fiber 只放行插件 inject 声明的服务；ctx.inject([...]) 会建立
// 新的作用域，只额外放行该作用域声明的服务。直接访问未声明的服务属性要抛错，
// 不能像裸对象一样静默返回 undefined；ctx.get() 仍是无条件的安全读取入口。
const RESERVED_WORDS = ['prototype', 'then']

function isSpecialProperty(property) {
  return typeof property === 'symbol'
    || RESERVED_WORDS.includes(property)
    || parseInt(property).toString() === property
    || property.startsWith('_')
}

export function createHostContext({ target, inject = [], injectors = [], disposers = [], hasService, readService }) {
  const states = new WeakMap()
  let rootState

  function wrap(raw, state) {
    const proxy = new Proxy(raw, {
      get(holder, property, receiver) {
        if (isSpecialProperty(property) || Reflect.has(holder, property)) {
          return Reflect.get(holder, property, receiver)
        }
        if (!state.allowed.has(property)) {
          throw new Error(`cannot get property "${property}" without inject`)
        }
        if (!state.active() || !hasService(property)) {
          throw new Error(`cannot get required service "${property}" in inactive context`)
        }
        return readService(property, receiver)
      },
    })
    states.set(proxy, state)
    return proxy
  }

  function cleanup(entry) {
    entry.active = false
    for (const child of [...entry.children]) discard(child)
    for (const dispose of entry.effects.splice(0).reverse()) dispose()
  }

  function discard(entry) {
    if (entry.discarded) return
    entry.discarded = true
    if (entry.parent) entry.parent.children.delete(entry)
    cleanup(entry)
    for (const list of [injectors, disposers]) {
      const dispose = list === disposers ? entry.stop : entry
      const index = list.indexOf(dispose)
      if (index >= 0) list.splice(index, 1)
    }
  }

  target.inject = function inject(required, callback) {
    const parent = states.get(this) ?? rootState
    const names = Array.isArray(required) ? [...required] : [required]
    const entry = { names, effects: [], active: false, discarded: false, children: new Set(), parent: parent.entry, stop: null }
    const allowed = new Set(parent.allowed)
    for (const name of names) allowed.add(name)
    const raw = Object.create(parent.raw)
    // 作用域自己的 effect 随该作用域销毁；根上下文的 effect 仍归宿主生命周期。
    raw.effect = (setup) => {
      const dispose = setup()
      if (typeof dispose === 'function') entry.effects.push(dispose)
      return dispose
    }
    const state = {
      raw,
      allowed,
      entry,
      active: () => !entry.discarded && entry.active && parent.active(),
    }
    const scope = wrap(raw, state)
    entry.scope = scope
    if (parent.entry) parent.entry.children.add(entry)
    entry.run = () => {
      if (entry.discarded || entry.active || !parent.active()) return
      if (!names.every((name) => hasService(name))) return
      entry.active = true
      try {
        const dispose = callback(scope)
        if (typeof dispose === 'function') entry.effects.push(dispose)
      } catch (error) {
        cleanup(entry)
        throw error
      }
    }
    entry.stop = () => {
      if (entry.discarded) return
      cleanup(entry)
    }
    injectors.push(entry)
    disposers.push(entry.stop)
    entry.run()
    return entry.stop
  }

  rootState = { raw: target, allowed: new Set(inject), entry: null, active: () => true }
  return wrap(target, rootState)
}
