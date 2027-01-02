import assert from 'node:assert/strict'

export function createRenderer(rpcCall, options = {}) {
  let moduleDefinition
  let moduleExports
  let activeCtx = null
  const slotComponents = new Map()
  const slotVersions = new Map()
  const slotSubscribers = new Map()
  // 声明面（ui-slots 的 spec 表）：子槽在**父条目注册那一刻**就建记录，此时它可能
  // 一个占用者都没有——「外壳自带设置行」判定正是靠这一点（声明在、占用空）。
  const slotSpecs = new Map(Object.entries(options.slotSpecs || {}))
  // ── 子槽声明生命周期记账 ───────────────────────────────────────────────
  // 真实 ui-slots 在「父条目注册的 children」那一刻就建子槽记录（spec 查得到、entries
  // 仍为空，正是「外壳自带设置行」的判据）；父条目注销且无其他声明者时，该声明随之
  // 折叠。旧替身只在 initialSlots 播种时看 children、register 时完全忽略，于是复现
  // 不了「外壳稍后才声明 settings.launcher」与「父条目注销后又回到无声明」两条生命周期。
  const slotDeclarationOwners = new Map()
  const declaredChildren = new Map()
  // 由「条目 children」机制亲自建立 spec 记录的子槽：只有这些才允许在最后一个声明者
  // 注销时折叠；options.slotSpecs 预置或用别的方式建过的声明不归本机制删。
  const declarationCreatedSpecs = new Set()
  const slotOwnerId = (slotName, entryKey) => `${slotName}\u0000${entryKey}`
  const notifySlot = (key) => {
    const listeners = slotSubscribers.get(key)
    if (listeners) for (const listener of listeners) listener()
  }
  // 同一次注册/注销里的多个子槽按 key 去重；返回「本次新声明」的 key 列表，
  // 由 register/fold 在条目、版本等状态全部落地后一次性批量派发（不在中途回调订阅者）。
  const declareChildren = (slotName, entryKey, children) => {
    if (children === null || children === undefined || typeof children !== 'object') return []
    const owner = slotOwnerId(slotName, entryKey)
    let owned = declaredChildren.get(owner)
    if (!owned) { owned = new Set(); declaredChildren.set(owner, owned) }
    const announced = new Set()
    for (const [childKey, childSpec] of Object.entries(children)) {
      if (owned.has(childKey)) continue
      owned.add(childKey)
      let owners = slotDeclarationOwners.get(childKey)
      if (!owners) { owners = new Set(); slotDeclarationOwners.set(childKey, owners) }
      owners.add(owner)
      if (!slotSpecs.has(childKey)) { slotSpecs.set(childKey, childSpec); announced.add(childKey); declarationCreatedSpecs.add(childKey) }
    }
    return [...announced]
  }
  const foldChildren = (slotName, entryKey) => {
    const owner = slotOwnerId(slotName, entryKey)
    const owned = declaredChildren.get(owner)
    if (!owned) return []
    declaredChildren.delete(owner)
    const folded = new Set()
    for (const childKey of owned) {
      const owners = slotDeclarationOwners.get(childKey)
      if (!owners) continue
      owners.delete(owner)
      if (owners.size === 0) {
        slotDeclarationOwners.delete(childKey)
        if (declarationCreatedSpecs.has(childKey)) { declarationCreatedSpecs.delete(childKey); slotSpecs.delete(childKey); folded.add(childKey) }
      }
    }
    return [...folded]
  }
  if (options.initialSlots) {
    for (const [name, list] of Object.entries(options.initialSlots)) {
      const map = new Map()
      for (const item of list) {
        const entryKey = item.options?.key ?? item.options?.id ?? 'entry'
        map.set(entryKey, item)
        declareChildren(name, entryKey, item.options?.children)
      }
      slotComponents.set(name, map)
      slotVersions.set(name, 1)
    }
  }
  const mountedSlots = new Set()
  const renderedComponents = new Map()
  const hookState = new Map()
  // 已接线过的宿主元素 ref（options.wireRefs）：同一 ref 函数只调一次，等同真实 React 的挂载语义。
  const wiredRefs = new WeakSet()
  const effectState = new Map()
  const effectCleanups = new Map()
  const timers = []
  const factoryDisposers = []
  // slots.inject 的返回 disposer：真实运行时它挂在下达注入的 Fiber 上，Fiber 销毁时执行。
  // 旧替身把这个 disposer 直接丢掉，于是「插件卸载后条目/订阅仍在」类缺陷测不出来。
  const slotInjectDisposers = new Set()
  // 真实注入语义（opt-in，options.realisticInjection）：槽未声明时 slots.inject 回调不运行、
  // 服务未就绪时 ctx.inject 回调不运行；声明/服务上线后补跑。默认仍是「立即回调」的软替身，
  // 既有用例全部依赖那种宽松语义。declareSlot / provideService 是两个补跑入口。
  const pendingSlotInjections = new Map()
  const pendingServiceInjections = []
  const localeListeners = new Set()
  const localeDictionaries = new Map()
  const sessionListeners = new Set()
  const eventHandlers = new Map()
  const sentNotifications = []
  const notificationInstances = []
  let focuses = 0
  const storage = new Map(Object.entries(options.initialStorage || {}))
  const featureListeners = new Set()
  // 设置服务拓扑替身：默认 'configForms'（现行宿主），可切 'memory'（服务缺席的引导
  // 竞态/精简环境），用于覆盖门面的两条能力探测分支。
  // 计数用于证明门面「按能力探测」真的询问了对应服务，而不是兜底到内存。
  const settingsBackend = options.settingsBackend ?? 'configForms'
  const settingsProbes = { configForms: 0 }
  // 实际发生的绑定次数：与探测次数分开，证明「探测到了」之后确实接入了该服务。
  const settingsBinds = { configForms: 0 }
  let featureSettings = {
    modelUsage: true,
    quotaLookup: true,
    backupMaintenance: true,
    taskNotifications: true,
    healthz: true,
    skillManager: true,
    subagentRoute: true,
    // v1.8：模型厂家/渠道图标默认开（与宿主 DEFAULT_FEATURE_SETTINGS 同值）。
    modelProviderIcons: true,
    // v1.10：模型配置工作台默认开（与宿主 DEFAULT_FEATURE_SETTINGS 同值）。
    modelCatalog: true,
    // P1：侧栏运维面板默认开（与宿主 DEFAULT_FEATURE_SETTINGS 同值）。
    sidebarPanel: true,
    ...(options.featureSettings || {}),
  }
  const featureScope = {
    getSnapshot: () => ({ status: 'ready', value: featureSettings, base: {}, user: featureSettings, revision: 0, writable: true, mode: 'host' }),
    subscribe(listener) {
      featureListeners.add(listener)
      return () => featureListeners.delete(listener)
    },
    async set(field, value) {
      // 可选门控：让用例控制宿主写入的时机或失败，用来断言「保存中」与失败反馈。
      if (typeof options.featureSet === 'function') await options.featureSet(field, value)
      featureSettings = { ...featureSettings, [field]: value }
      for (const listener of featureListeners) listener()
    },
    async unset(field) {
      featureSettings = { ...featureSettings }
      delete featureSettings[field]
      for (const listener of featureListeners) listener()
    },
  }
  globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  }
  let notificationPermission = options.notificationPermission
  let sessionSnapshot = { ids: [], byId: {}, current: undefined, phase: 'ready' }
  const statusListeners = new Set()
  const statusPending = new Map()
  const statusRunning = new Map()
  let statusSnapshot = new Map()
  // publishStatus 同构：ids = byId ∪ running ∪ pending，每个会话都有条目，
  // 无待审时会话的 pendingInteraction 为 undefined（而非条目缺席）。
  const publishStatusSnapshot = () => {
    const ids = new Set([...statusRunning.keys(), ...statusPending.keys()])
    const next = new Map()
    for (const id of ids) next.set(id, { running: statusRunning.get(id), pendingInteraction: statusPending.get(id) })
    statusSnapshot = next
    for (const listener of statusListeners) listener()
  }
  let activeLocale = 'zh'
  let localeRevision = 0
  let currentComponent
  let currentSlot
  let currentEntry
  let renderActiveComponents = null
  const entryPrefix = (slot, key) => `${slot}:${JSON.stringify(key)}:`
  let hookCursor = 0
  const hookCounts = new Map()
  const componentIds = new WeakMap()
  let nextComponentId = 0
  let roots = new Map()
  let reloads = 0
  // React #31 语义（真实 react-dom 行为）：children 里出现「裸对象」——不是本替身
  // createElement 产物（无 type 字段）、也不是带 $$typeof 的官方元素——就抛错。
  // 真壳会把这类树整个炸掉（设置节槽位错误边界吞成白屏），软替身曾把它掩盖
  // （会话管理「清除已删除记录」白屏根因：对象形态 res.error 直接进了 React children）。
  const isElementLike = (value) => value !== null && typeof value === 'object' && (('type' in value) || ('$$typeof' in value))
  const assertValidChildren = (children) => {
    for (const child of children) {
      if (child === null || child === undefined || typeof child !== 'object') continue
      if (Array.isArray(child)) { assertValidChildren(child); continue }
      if (isElementLike(child)) continue
      throw new Error('Minified React error #31 (test double): object is not a valid React child: ' + JSON.stringify(child).slice(0, 120))
    }
  }
  // strict session 槽语义（opt-in）：模拟真实渲染器的 (entry,binding) inject 缓存与
  // 会话绑定生命周期（undefined→session、卸载重挂都换新 binding；同 binding 重渲染
  // 复用首次注入产物）。默认关闭，行为与既有硬编码 session-1 完全一致。
  const sessionSlot = {
    mounted: options.initialSessionMounted !== false,
    sessionId: options.initialSessionId === undefined ? 'session-1' : options.initialSessionId,
    binding: {},
    epoch: 0,
  }
  const sessionInjectCache = new WeakMap()
  let activeModelDirectories = options.modelDirectories

  function scheduleRender() {
    renderAll()
  }

  const React = {
    createElement(type, props, ...children) {
      if (options.createdIds && props?.['data-testid']) options.createdIds.add(props['data-testid'])
      assertValidChildren(children)
      return { type, props: props || {}, children }
    },
    useState(initial) {
      assert.ok(currentComponent, 'useState called outside a component')
      const hooks = hookState.get(currentComponent) || []
      hookState.set(currentComponent, hooks)
      const index = hookCursor++
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial
      return [hooks[index], (value) => {
        hooks[index] = typeof value === 'function' ? value(hooks[index]) : value
        scheduleRender()
      }]
    },
    useEffect(effect, dependencies) {
      assert.ok(currentComponent, 'useEffect called outside a component')
      const component = currentComponent
      const effects = effectState.get(component) || new Map()
      effectState.set(component, effects)
      const index = hookCursor++
      const previous = effects.get(index)
      const changed = previous === undefined
        || dependencies === undefined
        || previous.length !== dependencies.length
        || dependencies.some((value, dependencyIndex) => !Object.is(value, previous[dependencyIndex]))
      if (!changed) return
      effects.set(index, dependencies === undefined ? undefined : dependencies.slice())
      const cleanups = effectCleanups.get(component) || new Map()
      effectCleanups.set(component, cleanups)
      const previousCleanup = cleanups.get(index)
      if (typeof previousCleanup === 'function') previousCleanup()
      cleanups.delete(index)
      queueMicrotask(() => {
        if (effectCleanups.get(component) !== cleanups) return
        const cleanup = effect()
        if (typeof cleanup === 'function') cleanups.set(index, cleanup)
      })
    },
    useRef(initial) {
      assert.ok(currentComponent, 'useRef called outside a component')
      const hooks = hookState.get(currentComponent) || []
      hookState.set(currentComponent, hooks)
      const index = hookCursor++
      if (!(index in hooks)) hooks[index] = { current: initial }
      return hooks[index]
    },
    // 与真实 react-dom 的 createPortal 同语义的测试替身：portal 子树仍在渲染树里
    // 可遍历（断言用），但挂在带 portalContainer 标记的 #portal 节点之下。
    createPortal(child, container) {
      return { type: '#portal', props: { portalContainer: container }, children: [child] }
    },
  }

  globalThis.window = {
    __ModuleLoader__: {
      load(definition) {
        moduleDefinition = definition
      },
    },
    focus() {
      focuses += 1
    },
    location: {
      reload() {
        reloads += 1
      },
    },
  }

  function evaluate(node) {
    if (Array.isArray(node)) return node.map(evaluate)
    if (node === null || node === undefined || typeof node !== 'object') return node
    if (typeof node.type === 'function') {
      const previousComponent = currentComponent
      const previousCursor = hookCursor
      const epochSuffix = currentSlot === 'conversation.input.right' && options.strictSessionSlots === true ? ':' + sessionSlot.epoch : ''
      if (!componentIds.has(node.type)) componentIds.set(node.type, ++nextComponentId)
      currentComponent = currentSlot === undefined ? node.type : entryPrefix(currentSlot, currentEntry) + componentIds.get(node.type) + epochSuffix
      if (renderActiveComponents !== null) renderActiveComponents.add(currentComponent)
      hookCursor = 0
      // 真实 react-dom 语义：createElement 的第三参及之后会成为 props.children
      // （单子为值本身、多子为数组、无子为 undefined）。替身此前只转交 props，
      // 函数组件收到的 children 恒为 undefined——model-config 的 Button 这类
      // 「函数组件 + children」写法在真机有文案、在替身里却渲染成空标签。
      const output = node.type(node.children.length === 0
        ? node.props
        : { ...node.props, children: node.children.length === 1 ? node.children[0] : node.children })
      // React 规则：同一组件实例每次渲染的 hook 数必须恒定。软替身此前不校验，
      // 「提前 return 之后才声明 hook」的组件（QuotaRing 的 bottomOffset）在
      // 「无数据 → 数据落地」的同挂载重渲染里 hook 数变化，真机 React 直接抛错、
      // 圆环被槽位错误边界吞掉，测试却全绿。产物是压缩过的，组件名不可靠，
      // 因此按渲染键（与 hookState 同一套键）对全部函数组件强制恒定。
      if (typeof currentComponent === 'string') {
        const previousCount = hookCounts.get(currentComponent)
        if (previousCount !== undefined) assert.equal(hookCursor, previousCount, `hook count changed between renders for ${currentComponent}`)
        hookCounts.set(currentComponent, hookCursor)
      }
      currentComponent = previousComponent
      hookCursor = previousCursor
      return evaluate(output)
    }
    const output = { ...node, children: node.children.map(evaluate) }
    // opt-in 的 ref 接线（options.wireRefs）：替身默认不调用宿主元素的 ref，需要断言
    // 「滚动/测量」这类直接操作 DOM 节点的行为时打开它。真实 React 只在挂载时对同一
    // ref 函数调一次，这里用 WeakSet 复刻同一语义；options.refElement 可给出每次新对象。
    const hostRef = node.props?.ref
    const refIsObject = hostRef !== null && typeof hostRef === 'object' && 'current' in hostRef
    if (options.wireRefs === true && (typeof hostRef === 'function' || refIsObject) && !wiredRefs.has(hostRef)) {
      wiredRefs.add(hostRef)
      const element = typeof options.refElement === 'function' ? options.refElement(output) : {}
      if (typeof hostRef === 'function') hostRef(element)
      else hostRef.current = element
    }
    return output
  }

  function renderAll() {
    const next = new Map()
    const activeComponents = new Set()
    const previousActive = renderActiveComponents
    renderActiveComponents = activeComponents
    try {
      for (const [slot, entries] of slotComponents) {
        if (!mountedSlots.has(slot)) continue
        currentSlot = slot
        const rendered = []
        for (const [entryKey, { component, options: entryOptions }] of entries) {
          currentEntry = entryKey
          let occupantProps
          if (options.strictSessionSlots === true && slot === 'conversation.input.right') {
            // strict 语义：会话未就绪不渲染；同 (entry,binding) 缓存首次注入产物。
            if (sessionSlot.mounted !== true || sessionSlot.sessionId === undefined || sessionSlot.sessionId === null) continue
            if (entryOptions === undefined || typeof entryOptions.inject !== 'function') continue
            let perBinding = sessionInjectCache.get(entryOptions)
            if (perBinding === undefined) {
              perBinding = new WeakMap()
              sessionInjectCache.set(entryOptions, perBinding)
            }
            occupantProps = perBinding.get(sessionSlot.binding)
            if (occupantProps === undefined) {
              occupantProps = entryOptions.inject(sessionSlot.sessionId)
              perBinding.set(sessionSlot.binding, occupantProps)
            }
          } else {
            // 与真实外壳一致：条目 meta 的 inject(sessionId) 产物作为组件 props。
            occupantProps = entryOptions && typeof entryOptions.inject === 'function'
              ? entryOptions.inject(entryOptions.testSessionId === undefined ? 'session-1' : entryOptions.testSessionId)
              : null
          }
          // 槽主注入的 owner props（如右栏文档槽的 resourceAddress/content/wrap）：
          // 真实运行由槽主 renderSlot 时给出，测试用 options.slotProps[槽名] 提供同一形态。
          const ownerProps = (options.slotProps || {})[slot]
          if (ownerProps !== undefined) {
            occupantProps = Object.assign({}, occupantProps === null || occupantProps === undefined ? {} : occupantProps, ownerProps)
          }
          rendered.push(evaluate(React.createElement(component, occupantProps)))
        }
        currentSlot = undefined
        renderedComponents.set(slot, entries)
        next.set(slot, rendered)
      }
    } finally {
      renderActiveComponents = previousActive
    }
    roots = next
    // 真实 React 语义：本轮不再渲染的条件子组件视作卸载，必须重置其本地 state/hook
    // 并执行所有 useEffect cleanup（否则切页卸载的子组件会残留旧定时器与旧局部态）。
    if (previousActive === null) {
      const staleCleanups = []
      for (const key of [...hookCounts.keys()]) {
        if (activeComponents.has(key)) continue
        const cleanups = effectCleanups.get(key)
        effectCleanups.delete(key)
        effectState.delete(key)
        hookState.delete(key)
        hookCounts.delete(key)
        if (cleanups) for (const cleanup of cleanups.values()) staleCleanups.push(cleanup)
      }
      for (const cleanup of staleCleanups) cleanup()
    }
    return roots
  }

  function clearHooks(prefix) {
    for (const key of hookCounts.keys()) {
      if (!key.startsWith(prefix)) continue
      const cleanups = effectCleanups.get(key)
      effectCleanups.delete(key)
      effectState.delete(key)
      hookState.delete(key)
      hookCounts.delete(key)
      if (cleanups) for (const cleanup of cleanups.values()) cleanup()
    }
  }

  function unmountSlot(slot) {
    mountedSlots.delete(slot)
    const component = renderedComponents.get(slot)
    if (component !== undefined) {
      clearHooks(slot + ':')
      renderedComponents.delete(slot)
    }
    renderAll()
  }

  function visit(node, callback) {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, callback)
      return
    }
    if (node === null || node === undefined || typeof node !== 'object') return
    callback(node)
    for (const child of node.children || []) visit(child, callback)
  }

  function textOf(node) {
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node !== 'object') return String(node)
    return (node.children || []).map(textOf).join('')
  }

  return {
    async load() {
      if (notificationPermission === undefined) {
        delete globalThis.Notification
      } else {
        class FakeNotification {
          constructor(title, options) {
            sentNotifications.push({ title, body: options?.body })
            notificationInstances.push(this)
          }
          static requestPermission() {
            notificationPermission = 'granted'
            FakeNotification.permission = 'granted'
            return Promise.resolve('granted')
          }
          close() {}
        }
        FakeNotification.permission = notificationPermission
        globalThis.Notification = FakeNotification
      }
      if (options.evaluateClient) options.evaluateClient()
      else await import(`../client.js?test=${Date.now()}-${Math.random()}`)
      assert.equal(moduleDefinition.id, '@gehennawu/dsh-service')
      const plugin = moduleDefinition.factory((name) => {
        // react-dom 在平台 seed 表内（dsh-web-frontend 前端 bundle 核实）；圆环窄视口
        // 弹窗 portal 用它，这里提供同语义替身。
        if (name === 'react-dom') return { createPortal: React.createPortal }
        // 官方 markdown 渲染器同样在平台 seed 表内（seed.ts 核实，v0.36 接入）：
        // 默认提供可断言的替身组件；options.noUiPrimitives=true 模拟老外壳 seed 缺席（抛错）。
        if (name === '@deepseek-ai/dsh-client-ui-primitives') {
          if (options.noUiPrimitives === true) throw new Error('simulated legacy shell without ui-primitives seed')
          const plain = {
            // v1.4.2 回归替身：复现 DSH 0.1.2-alpha.4 外壳的崩溃语义——渲染器对代码块
            // 无条件解引用 labels.code.copyLabel/copiedLabel（源码核实：wp 内 o.labels.code.*）。
            // text 含 ``` 栅栏而调用方没传 labels 时，抛与真机一致的 TypeError（整节空白根因）。
            MarkdownText: (props) => {
              const text = props && props.text
              const hasFence = typeof text === 'string' && text.includes('```')
              if (hasFence && (props === undefined || props.labels === undefined || props.labels.code === undefined)) {
                throw new TypeError("Cannot read properties of undefined (reading 'code')")
              }
              const node = React.createElement('div', { 'data-testid': 'md-markdown' }, text)
              if (props !== undefined && props.labels !== undefined) node.props['data-labels-code-copy'] = String(props.labels.code && props.labels.code.copyLabel)
              return node
            },
            MessageText: (props) => React.createElement('div', { 'data-testid': 'md-message' }, props && props.text),
          }
          // options.nestedMarkdown=true 模拟互操作包裹形态：组件被包成 {default: fn}。
          if (options.nestedMarkdown === true) {
            return { MarkdownText: { default: plain.MarkdownText }, MessageText: { default: plain.MessageText } }
          }
          // options.memoMarkdown=true 模拟真实 shell 的真机形态（v0.36 实证 keys=[$$typeof,type,compare]）：
          // MarkdownText 是 React.memo 的返回对象，本身是合法组件类型（createElement 直通）。
          if (options.memoMarkdown === true) {
            return {
              MarkdownText: { $$typeof: Symbol.for('react.memo'), type: plain.MarkdownText, compare: null },
              MessageText: { $$typeof: Symbol.for('react.memo'), type: plain.MessageText, compare: null },
            }
          }
          return plain
        }
        assert.equal(name, 'react')
        return React
      })
      const ctx = {
        connection: { rpc: { call: rpcCall } },
        locale: {
          register(namespace, dictionaries) {
            localeDictionaries.set(namespace, dictionaries)
            localeRevision += 1
            for (const listener of localeListeners) listener()
            return () => localeDictionaries.delete(namespace)
          },
          bind(namespace) {
            return (key, params = {}) => {
              const dictionaries = localeDictionaries.get(namespace) || {}
              const template = dictionaries[activeLocale]?.[key] ?? dictionaries.zh?.[key] ?? key
              return template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match)
            }
          },
          getSnapshot() {
            return { active: activeLocale, revision: localeRevision, locales: [{ id: 'zh', label: '中文' }, { id: 'en', label: 'English' }] }
          },
          subscribe(listener) {
            localeListeners.add(listener)
            return () => localeListeners.delete(listener)
          },
          setLocale(locale) {
            activeLocale = locale
            localeRevision += 1
            for (const listener of localeListeners) listener()
          },
        },
        timer: {
          timeout(callbackOrDelay, maybeDelay) {
            if (typeof callbackOrDelay === 'function') {
              const timer = { delay: maybeDelay, resolve: callbackOrDelay }
              timers.push(timer)
              return () => {
                const index = timers.indexOf(timer)
                if (index >= 0) timers.splice(index, 1)
              }
            }
            return new Promise((resolve) => timers.push({ delay: callbackOrDelay, resolve }))
          },
        },
        slots: {
          inject(key, callback) {
            // 与 cordis 的 slot 注入同语义：回调返回的 disposer 是这条注入的效应，
            // 句柄被释放（或槽声明折叠）时执行它。旧替身丢弃返回值，会掩盖
            // 「开关关闭后条目仍挂着」这类真实缺陷；同时把该 disposer 挂到工厂作用域，
            // 由 disposeFactory() 模拟 Fiber 销毁时统一回收（重复释放幂等）。
            let active = true
            let invoked = false
            let disposer = null
            const invoke = () => {
              if (!active || invoked) return
              invoked = true
              disposer = callback()
            }
            const dispose = () => {
              if (!active) return
              active = false
              slotInjectDisposers.delete(dispose)
              const bucket = pendingSlotInjections.get(key)
              if (bucket) {
                bucket.delete(invoke)
                if (bucket.size === 0) pendingSlotInjections.delete(key)
              }
              if (typeof disposer === 'function') disposer()
            }
            // realisticInjection：槽未声明时回调不运行（真实 ui-slots 语义）；声明后由
            // declareSlot 补跑。默认立即回调，保持既有用例的宽松语义。
            if (options.realisticInjection === true && !slotSpecs.has(key)) {
              let bucket = pendingSlotInjections.get(key)
              if (!bucket) { bucket = new Set(); pendingSlotInjections.set(key, bucket) }
              bucket.add(invoke)
            } else {
              invoke()
            }
            if (active) slotInjectDisposers.add(dispose)
            return dispose
          },
          register(slotOptions, component) {
            // keyed 槽（sidebar.right.tab.document 一类）用 key 标识条目，普通槽用 id。
            const entryKey = slotOptions.key ?? slotOptions.id ?? 'entry'
            const entries = slotComponents.get(slotOptions.name) || new Map()
            entries.set(entryKey, { component, options: slotOptions })
            slotComponents.set(slotOptions.name, entries)
            // 子槽声明随父条目注册当场建立（与真实 ui-slots 同序）；通知在状态落地后批量派发。
            const announcedChildren = declareChildren(slotOptions.name, entryKey, slotOptions.children)
            slotVersions.set(slotOptions.name, (slotVersions.get(slotOptions.name) || 0) + 1)
            // 挂载门控：mountOnly 白名单优先（只挂被测槽，其余一律不渲染）；
            // 否则默认不挂「右栏编辑正文」（它需要槽主注入的 owner props，
            // 无 props 渲染会发出 file-read 请求，干扰与它无关的用例）。
            const defaultUnmounted = ['sidebar.right.tab.document']
            const shouldMount = Array.isArray(options.mountOnly)
              ? options.mountOnly.includes(slotOptions.name)
              : slotOptions.name !== 'settings.plugin.item' && !(options.initiallyUnmounted ?? defaultUnmounted).includes(slotOptions.name)
            if (shouldMount) mountedSlots.add(slotOptions.name)
            for (const key of new Set([slotOptions.name, ...announcedChildren])) notifySlot(key)
            return () => {
              // 与真实 cordis 一致：disposer 只摘除本条目，整槽无占用时才取消挂载。
              // 此前误杀整个槽名——「关闭左列入口」会把整个设置面板从渲染树里炸掉。
              const name = slotOptions.name
              const live = slotComponents.get(name)
              if (live) {
                live.delete(entryKey)
                clearHooks(entryPrefix(name, entryKey))
                if (live.size === 0) mountedSlots.delete(name)
              }
              // 本条目声明的子槽随之折叠（无其他声明者时）；通知同样批量派发。
              const foldedChildren = foldChildren(name, entryKey)
              slotVersions.set(name, (slotVersions.get(name) || 0) + 1)
              for (const key of new Set([name, ...foldedChildren])) notifySlot(key)
              renderAll()
            }
          },
          entries(key) {
            // 其他插件的槽位条目（如官方插件管理器在 main 上的 plugins 面板）由用例按需提供。
            const external = options.slotEntries?.[key] ?? []
            const map = slotComponents.get(key)
            if (!map) return [...external]
            return [...external, ...Array.from(map.values())]
          },
          spec(key) {
            return slotSpecs.get(key)
          },
          getVersion(key) {
            return slotVersions.get(key) || 0
          },
          subscribe(key, listener) {
            let listeners = slotSubscribers.get(key)
            if (!listeners) {
              listeners = new Set()
              slotSubscribers.set(key, listeners)
            }
            listeners.add(listener)
            return () => {
              listeners.delete(listener)
            }
          },
        },
        // 真实 Cordis 运行时标准方法：随时可用。
        // options.services / options.modelDirectories / 动态服务均经 get / inject 读取。
        inject(deps, callback) {
          const list = Array.isArray(deps) ? deps : [deps]
          const run = () => {
            const scope = {}
            for (const dep of list) scope[dep] = this.get(dep)
            return callback(scope)
          }
          // realisticInjection：依赖未就绪时回调不运行（真实 cordis 语义），
          // provideService 上线后补跑；默认立即回调，保持既有用例的宽松语义。
          if (options.realisticInjection === true && !list.every((dep) => this.get(dep) !== undefined)) {
            pendingServiceInjections.push({ deps: list, run })
            return () => {}
          }
          const disposer = run()
          return () => { if (typeof disposer === 'function') disposer() }
        },
        get(service) {
          if (service === 'slots') return this.slots
          if (service === (options.legacyRuntime ? 'timer' : 'std:timer')) return options.timerUnavailable ? undefined : ctx.timer
          if (service === 'sessions') return this.sessions
          if (service === 'modelDirectories') return activeModelDirectories
          // 设置服务：门面按能力探测读取，故这里也走 get。默认现行宿主路径（configForms），
          // `settingsBackend: 'memory'` 模拟服务缺席的引导竞态/精简环境。
          if (service === 'configForms') { settingsProbes.configForms += 1; return settingsBackend === 'configForms' ? { get: (entryId) => { assert.equal(entryId, 'dsh-service'); settingsBinds.configForms += 1; return featureScope } } : undefined }
          if (service === 'uiSession' || service === 'uiSession.sessionStatus') {
            if (options.legacyRuntime) return undefined
            const status = {
              getSnapshot: () => statusSnapshot,
              subscribe(listener) {
                statusListeners.add(listener)
                return () => statusListeners.delete(listener)
              },
            }
            // 旧宿主（≤0.2.2）拓扑：状态只是 uiSession 的普通属性，点号服务名不存在。
            // 注意本替身的 inject 不建模「依赖缺席 ⇒ 回调不触发」，只用来验证属性路径本身。
            if (options.legacySessionStatusProperty === true) {
              return service === 'uiSession' ? { sessionStatus: status } : undefined
            }
            return service === 'uiSession' ? { sessionStatus: status } : status
          }
          return options.services?.[service]
        },
        effect(callback) {
          const dispose = callback()
          if (typeof dispose === 'function') factoryDisposers.push(dispose)
          return typeof dispose === 'function' ? dispose : () => {}
        },
        on(event, handler) {
          const handlers = eventHandlers.get(event) || new Set()
          handlers.add(handler)
          eventHandlers.set(event, handlers)
          return () => handlers.delete(handler)
        },
        sessions: {
          subagentAddress: options.subagentAddress,
          list: {
            getSnapshot: () => sessionSnapshot,
            subscribe(listener) {
              sessionListeners.add(listener)
              return () => sessionListeners.delete(listener)
            },
          },
        },
      }
      // 真实 Cordis 运行时行为守卫：对未在 inject 声明的服务进行直接属性访问必须抛错，
      // 防止写出看似安全却在真机触发 cannot get property without inject 的代码。
      // 设置服务**不在**其中：configForms 是可选服务，只能经 ctx.get / ctx.inject 动态探测
      // （静态声明会在服务缺席时阻断整个客户端激活）。
      const declaredInjectedServices = new Set([
        'slots', 'connection', 'locale', 'sessions',
        'effect', 'on', 'inject', 'get', 'baseUrl', 'logger',
      ])
      const guardedCtx = new Proxy(ctx, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && !declaredInjectedServices.has(prop) && !(prop in Object.prototype)) {
            throw new Error(`cannot get property "${prop}" without inject`)
          }
          return Reflect.get(target, prop, receiver)
        },
      })
      activeCtx = guardedCtx
      plugin.apply(guardedCtx)
      moduleExports = plugin
      renderAll()
      await this.flush()
    },
    settingsBackend() {
      return settingsBackend
    },
    settingsProbes() {
      return { ...settingsProbes }
    },
    configFormsBinds() {
      return settingsBinds.configForms
    },
    async flush() {
      await new Promise((resolve) => setImmediate(resolve))
      await Promise.resolve()
    },
    // 工厂级 ctx.effect 与 slots.inject 的 disposer（批量轮询表、槽条目/订阅等）：
    // 测试末尾显式停表并模拟 Fiber 销毁，防止真实 setInterval 挂住进程、条目残留到下一个用例。
    disposeFactory() {
      let rounds = 0
      while ((factoryDisposers.length > 0 || slotInjectDisposers.size > 0) && rounds < 1000) {
        rounds += 1
        const batch = factoryDisposers.splice(0)
        for (const dispose of batch) dispose()
        for (const dispose of Array.from(slotInjectDisposers)) dispose()
      }
    },
    async advanceTimer(expectedDelay) {
      const index = expectedDelay === undefined ? 0 : timers.findIndex((timer) => timer.delay === expectedDelay)
      const [timer] = index < 0 ? [] : timers.splice(index, 1)
      assert.ok(timer, expectedDelay === undefined ? 'no pending timer' : `no pending ${expectedDelay}ms timer`)
      timer.resolve()
      await this.flush()
      return timer.delay
    },
    async advanceNonHealthTimer() {
      const index = timers.findIndex((timer) => timer.delay !== 10000)
      const [timer] = index < 0 ? [] : timers.splice(index, 1)
      assert.ok(timer, 'no pending non-health timer')
      timer.resolve()
      await this.flush()
      return timer.delay
    },
    pendingTimerDelays() {
      return timers.map((timer) => timer.delay)
    },
    findButton(label) {
      let match
      for (const tree of roots.values()) {
        visit(tree, (node) => {
          if (node.type === 'button' && textOf(node) === label) match = node
        })
      }
      assert.ok(match, `button ${JSON.stringify(label)} was not rendered; tree text: ${this.text()}`)
      return match
    },
    findSwitches() {
      const switches = []
      for (const tree of roots.values()) {
        visit(tree, (node) => {
          if (node.type === 'button' && node.props?.role === 'switch') switches.push(node)
        })
      }
      return switches
    },
    setSessions(byId) {
      sessionSnapshot = { ids: Object.keys(byId), byId, current: undefined, phase: 'ready' }
      // reconcileStatus 同构：list 快照播种/回收 running 事实；待审事实独立于 list 快照，
      // 不因行刷新清除（真实运行时里 pending 只随 publishPendingInteractions 变化）。
      for (const [id, row] of Object.entries(byId)) statusRunning.set(id, row.running === true)
      for (const id of [...statusRunning.keys()]) if (!(id in byId)) statusRunning.delete(id)
      for (const listener of sessionListeners) listener()
      publishStatusSnapshot()
      renderAll()
    },
    // 待审事实（publishPendingInteractions 同构）：entries 为 [sessionId, {pendingInteraction}]，
    // pendingInteraction 是交互对象（{kind, key, sessionId}）或 undefined；传全量即整体替换。
    setSessionStatus(entries) {
      statusPending.clear()
      for (const [id, status] of entries) statusPending.set(id, status?.pendingInteraction)
      publishStatusSnapshot()
      renderAll()
    },
    // 选定当前会话（引擎按 list.current 找 modelDirectory）：会话切换用例需要它。
    setCurrentSession(sessionId, byId = { [sessionId]: { id: sessionId } }) {
      sessionSnapshot = { ids: Object.keys(byId), byId, current: sessionId, phase: 'ready' }
      for (const listener of sessionListeners) listener()
      renderAll()
    },
    // 新版 DSH 运行时（0.1.6）：快照中无 current 字段，以 retainedBy.mainView 标识当前主会话。
    setMainViewSession(sessionId, byId = { [sessionId]: { id: sessionId, retainedBy: { mainView: 1 } } }) {
      sessionSnapshot = { ids: Object.keys(byId), byId, phase: 'ready' }
      for (const listener of sessionListeners) listener()
      renderAll()
    },
    sessionSubscriptionCount() {
      return sessionListeners.size
    },
    emitConnectionReset() {
      for (const handler of eventHandlers.get('connection/reset') || []) handler()
    },
    emitThemeChange(snapshot) {
      for (const handler of eventHandlers.get('theme/change') || []) handler(snapshot)
    },
    notifications() {
      return sentNotifications.slice()
    },
    notificationInstances() {
      return notificationInstances.slice()
    },
    focusCount() {
      return focuses
    },
    mount(slot) {
      assert.ok(slotComponents.has(slot), `slot ${slot} is not registered`)
      mountedSlots.add(slot)
      renderAll()
    },
    unmount(slot) {
      unmountSlot(slot)
    },
    dictionaries(namespace) {
      return localeDictionaries.get(namespace)
    },
    setLocale(locale) {
      activeLocale = locale
      localeRevision += 1
      for (const listener of localeListeners) listener()
      renderAll()
    },
    hasSlot(name) {
      return slotComponents.has(name)
    },
    roots() {
      return [...roots.values()]
    },
    hasTest(testId) {
      let found = false
      for (const tree of roots.values()) visit(tree, (node) => { if (node.props && node.props['data-testid'] === testId) found = true })
      return found
    },
    async setFeature(field, value) {
      await featureScope.set(field, value)
      renderAll()
      await this.flush()
    },
    // realisticInjection 的补跑入口：声明一个槽（真实外壳稍后才声明 sidebar.panellist 等）。
    declareSlot(key, spec) {
      slotSpecs.set(key, spec !== undefined ? spec : { kind: 'list', scope: 'root' })
      slotVersions.set(key, (slotVersions.get(key) || 0) + 1)
      const bucket = pendingSlotInjections.get(key)
      if (bucket) {
        pendingSlotInjections.delete(key)
        for (const invoke of [...bucket]) invoke()
      }
      renderAll()
    },
    // realisticInjection 的补跑入口：让一个可选服务晚于插件上线。
    provideService(name, value) {
      options.services = options.services || {}
      options.services[name] = value
      for (const pending of [...pendingServiceInjections]) {
        if (pending.deps.every((dep) => options.services[dep] !== undefined)) {
          const index = pendingServiceInjections.indexOf(pending)
          if (index >= 0) pendingServiceInjections.splice(index, 1)
          pending.run()
        }
      }
      renderAll()
    },
    featureSettings() {
      return { ...featureSettings }
    },
    setSessionSlot({ sessionId, mounted = true, keepBinding = false } = {}) {
      const changed = sessionId !== undefined && sessionId !== sessionSlot.sessionId
      if (changed || !keepBinding) {
        sessionSlot.binding = {}
        sessionSlot.epoch += 1
      }
      if (sessionId !== undefined) sessionSlot.sessionId = sessionId
      if (mounted === false) {
        sessionSlot.mounted = false
        unmountSlot('conversation.input.right')
        return
      }
      sessionSlot.mounted = true
      mountedSlots.add('conversation.input.right')
      renderAll()
    },
    setModelDirectories(value) {
      activeModelDirectories = value
      renderAll()
    },
    registrations() {
      const out = {}
      for (const [slot, entries] of slotComponents) {
        out[slot] = []
        for (const { options } of entries.values()) out[slot].push({ ...options })
      }
      return out
    },
    /** 取某槽已注册条目（含组件本体），供需要渲染结果而非仅注册参数的用例使用。 */
    registrationsWithComponents(slot) {
      const entries = slotComponents.get(slot)
      return entries ? [...entries.entries()].map(([key, entry]) => ({ key, options: { ...entry.options }, component: entry.component })) : []
    },
    get ctx() {
      return activeCtx
    },
    get slots() {
      return activeCtx ? activeCtx.slots : null
    },
    slotSubscriptionCount(key) {
      return slotSubscribers.get(key)?.size ?? 0
    },
    reloadCount() {
      return reloads
    },
    moduleExports() {
      return moduleExports
    },
    findByTestId(testId) {
      let match
      for (const tree of roots.values()) visit(tree, (node) => {
        if (node.props?.['data-testid'] === testId) match = node
      })
      assert.ok(match, `test id ${JSON.stringify(testId)} was not rendered`)
      return match
    },
    findAllByTestIdPrefix(prefix) {
      const matches = []
      for (const tree of roots.values()) visit(tree, (node) => {
        if (typeof node.props?.['data-testid'] === 'string' && node.props['data-testid'].startsWith(prefix)) matches.push(node)
      })
      return matches
    },
    // 带父指针的结构查找：断言 DOM 归属（如某节点挂在哪个容器里、紧跟谁）时用。
    findNode(predicate) {
      let match
      const walk = (node, parent) => {
        if (Array.isArray(node)) { for (const child of node) walk(child, parent); return }
        if (node === null || node === undefined || typeof node !== 'object') return
        if (match === undefined && predicate(node)) { match = { node, parent }; return }
        for (const child of node.children || []) walk(child, node)
      }
      for (const tree of roots.values()) walk(tree, undefined)
      return match
    },
    text(slot) {
      if (slot !== undefined) return textOf(roots.get(slot))
      return [...roots.values()].map(textOf).join('')
    },
  }
}
