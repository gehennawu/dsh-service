// 测试上下文只暴露显式声明的服务与属性；访问未声明项时直接失败。
export function createStrictContext({ services = {}, properties = {} } = {}) {
  if (Object.hasOwn(properties, 'get')) throw new Error('ctx.get is reserved')
  const target = {}
  Object.defineProperties(target, Object.getOwnPropertyDescriptors(properties))
  const serviceMap = services instanceof Map ? services : null
  Object.defineProperty(target, 'get', {
    enumerable: true,
    value(name) {
      if (serviceMap ? !serviceMap.has(name) : !Object.hasOwn(services, name)) {
        throw new Error(`undeclared service: ${String(name)}`)
      }
      return serviceMap ? serviceMap.get(name) : services[name]
    },
  })
  return new Proxy(target, {
    get(object, key, receiver) {
      if (Object.hasOwn(object, key)) return Reflect.get(object, key, receiver)
      throw new Error(`undeclared context property: ${String(key)}`)
    },
  })
}
