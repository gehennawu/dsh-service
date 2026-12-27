// 客户端半分片：设置栏左侧标签手动排序与显隐（动态映射 Slot order 与版本通知）。
// 分片不是模块——按 scripts/client-source.mjs 清单拼接成同一个 factory 作用域。
// 原 apply 内「枢纽段」整段迁出：除两组件外还向 apply 其余部分暴露排序/显隐读写
// 助手与 createSectionBackendSync（额度卡段复用），全部经工厂返回值解构回原名。
// 参数面 { ctx, rpcCall }；syncNavDom 重赋值命中 client.js 工厂作用域的同一 let，
// 无需箱体；hooks 本段未用。

function createSettingsNavTabs({ ctx, rpcCall }) {
      // ── 设置栏左侧标签手动排序与显隐（动态映射 Slot order 与版本通知）────
      const STORAGE_KEY_NAV_ORDER = 'dsh-service-settings-nav-order'
      const STORAGE_KEY_NAV_HIDDEN = 'dsh-service-settings-nav-hidden'
      const SETTINGS_NAV_ID_RE = /^[A-Za-z0-9._-]{1,64}$/
      const SETTINGS_NAV_MAX_ITEMS = 64

      const readSettingsNavIdList = (storageKey, fallback, options = {}) => {
        try {
          const raw = localStorage.getItem(storageKey)
          if (!raw) return fallback
          const parsed = JSON.parse(raw)
          if (!Array.isArray(parsed) || parsed.length > SETTINGS_NAV_MAX_ITEMS) return fallback
          if (!parsed.every((id) => typeof id === 'string' && SETTINGS_NAV_ID_RE.test(id))) return fallback
          return options.excludeHost === true ? parsed.filter((id) => id !== 'dsh-service') : parsed
        } catch (_) {
          return fallback
        }
      }

      const readSettingsNavOrder = () => readSettingsNavIdList(STORAGE_KEY_NAV_ORDER, null)

      const writeSettingsNavOrder = (order) => {
        try {
          if (order === null) {
            localStorage.removeItem(STORAGE_KEY_NAV_ORDER)
          } else {
            localStorage.setItem(STORAGE_KEY_NAV_ORDER, JSON.stringify(order))
          }
        } catch (_) {}
      }

      const readSettingsNavHidden = () => readSettingsNavIdList(STORAGE_KEY_NAV_HIDDEN, [], { excludeHost: true })

      const writeSettingsNavHidden = (hidden) => {
        try {
          if (hidden === null || hidden.length === 0) {
            localStorage.removeItem(STORAGE_KEY_NAV_HIDDEN)
          } else {
            const filtered = hidden.filter((id) => id !== 'dsh-service')
            localStorage.setItem(STORAGE_KEY_NAV_HIDDEN, JSON.stringify(filtered))
          }
        } catch (_) {}
      }

      let navOrderRevision = 0
      // 长期集合只登记「本插件自己接管」的订阅者：包装 subscribe 转发进来的回调（各自
      // disposer 精确摘除，见 restoreSlots）与管理页组件的监听。原生账本里的既有订阅者
      // 绝不复制进来——复制品没有对应 disposer，原生退订后仍会滞留到插件卸载，并在
      // 此期间被每轮通知直呼。
      const navOrderListeners = new Set()
      // 私有 SlotCore 属兼容探测面（不在公开契约内，不能增强依赖）：只用于「现读当前记录与
      // 订阅者快照」，读到的对象当轮用完即弃；宿主没有该私有面时自动退化为公开路径
      // （包装订阅者 + __dsh_nav_bump__ 哨兵），不抛错、不留残留。
      const readSettingsSectionRecord = () => {
        try {
          const core = ctx.slots?._core
          if (core && typeof core.record === 'function') return core.record('settings.section') || null
        } catch (_) {}
        return null
      }
      const collectNativeSlotListeners = (record) => {
        const snapshot = new Set()
        try {
          const listeners = record && record.listeners
          if (listeners && typeof listeners[Symbol.iterator] === 'function') {
            for (const fn of listeners) {
              if (typeof fn === 'function') snapshot.add(fn)
            }
          }
        } catch (_) {}
        return snapshot
      }

      const notifyNavOrderChanged = () => {
        navOrderRevision++
        // 每轮现读现取：先于插件加载的原生订阅者只活在本次调用的局部快照里，绝不长期持有。
        const record = readSettingsSectionRecord()
        const roundCandidates = new Set()
        for (const listener of navOrderListeners) roundCandidates.add(listener)
        for (const listener of collectNativeSlotListeners(record)) roundCandidates.add(listener)
        // 调用前逐项复核「此刻仍被订阅」：同一轮里前面的回调注销掉别的 fn（React 卸载清理、
        // 包装订阅 disposer）后，后面的快照枚举不得把它复活；长期集合里没有、当前原生账本里
        // 也没有即视为已注销，跳过。（集合本身是当轮的 Set，天然对两个来源去重。）
        const isStillSubscribed = (listener) => {
          if (navOrderListeners.has(listener)) return true
          const latest = readSettingsSectionRecord()
          return collectNativeSlotListeners(latest).has(listener)
        }
        for (const listener of roundCandidates) {
          if (typeof listener !== 'function') continue
          if (!isStillSubscribed(listener)) continue
          try { listener() } catch (_) {}
        }
        // 唤醒底层 SlotCore 及其已注册订阅者（如 DSH 外壳 useSections）：私有面探测后才调。
        try {
          if (record) {
            const core = ctx.slots?._core
            if (core && typeof core.markDirty === 'function') core.markDirty('settings.section', record)
            if (core && typeof core.flush === 'function') core.flush()
          }
        } catch (_) {}
        // 兜底原生变动触发器
        try {
          if (typeof ctx.slots?.register === 'function') {
            const dispose = ctx.slots.register({ name: 'settings.section', id: '__dsh_nav_bump__' }, () => null)
            if (typeof dispose === 'function') dispose()
          }
        } catch (_) {}
        syncNavDom()
      }

      let origSlotsEntries = null
      let restoreSlots = null
      if (ctx.slots && typeof ctx.slots.entries === 'function') {
        const origEntries = ctx.slots.entries.bind(ctx.slots)
        origSlotsEntries = origEntries
        const origGetVersion = typeof ctx.slots.getVersion === 'function' ? ctx.slots.getVersion.bind(ctx.slots) : null
        const origSubscribe = typeof ctx.slots.subscribe === 'function' ? ctx.slots.subscribe.bind(ctx.slots) : null

        ctx.slots.entries = function (key) {
          const raw = origEntries(key)
          if (key !== 'settings.section') return raw
          const customOrder = readSettingsNavOrder()
          const hiddenList = readSettingsNavHidden()
          const hiddenSet = new Set(hiddenList)

          const visibleEntries = raw.filter((e) => {
            const id = e.options?.id ?? e.options?.key ?? ''
            if (id === '__dsh_nav_bump__') return false
            if (id === 'dsh-service') return true
            return !hiddenSet.has(id)
          })

          if (!customOrder || customOrder.length === 0) {
            return visibleEntries
          }

          return visibleEntries.map((e) => {
            const id = e.options?.id ?? e.options?.key ?? ''
            const idx = customOrder.indexOf(id)
            const order = idx !== -1 ? idx * 10 : 10000 + (e.options?.order ?? 0)
            return Object.assign({}, e, {
              options: Object.assign({}, e.options, { order }),
            })
          })
        }

        if (origGetVersion) {
          ctx.slots.getVersion = function (key) {
            const base = origGetVersion(key)
            if (key === 'settings.section') {
              return base + navOrderRevision * 100000
            }
            return base
          }
        }

        const forwardedSettingsSubscriptions = new Set()
        if (origSubscribe) {
          ctx.slots.subscribe = function (key, fn) {
            if (key === 'settings.section') {
              navOrderListeners.add(fn)
              const nativeUnsub = origSubscribe(key, fn)
              const disposeForwarded = () => {
                if (!forwardedSettingsSubscriptions.delete(disposeForwarded)) return
                navOrderListeners.delete(fn)
                if (typeof nativeUnsub === 'function') nativeUnsub()
              }
              forwardedSettingsSubscriptions.add(disposeForwarded)
              return disposeForwarded
            }
            return origSubscribe(key, fn)
          }
        }

        restoreSlots = () => {
          ctx.slots.entries = origEntries
          if (origGetVersion) ctx.slots.getVersion = origGetVersion
          if (origSubscribe) ctx.slots.subscribe = origSubscribe
          for (const disposeForwarded of Array.from(forwardedSettingsSubscriptions)) disposeForwarded()
          navOrderListeners.clear()
        }
      }

      ctx.effect(() => () => {
        if (restoreSlots) restoreSlots()
      }, 'dsh-service settings nav slot wrapping')

      const getRawSettingsSections = () => {
        let list = []
        if (origSlotsEntries) list = origSlotsEntries('settings.section')
        else if (typeof ctx.slots?.entries === 'function') list = ctx.slots.entries('settings.section')
        return list.filter((e) => (e.options?.id ?? e.options?.key) !== '__dsh_nav_bump__')
      }

      const resolveSectionLabel = (options) => {
        if (!options) return ''
        const label = options.label
        if (typeof label === 'function') {
          try {
            const res = label()
            if (res) return String(res)
          } catch (_) {}
        } else if (typeof label === 'string' && label) {
          return label
        }
        return String(options.id ?? options.key ?? '')
      }

      syncNavDom = () => {
        if (typeof document === 'undefined' || !document.body) return
        // 优先官方设置面板标记；0.2.2-alpha.3 起侧栏抽屉也是 role="dialog" 且在文档序
        // 上前置，通用选择器会把抽屉 nav 当成设置页导航（排序/隐藏打到错误节点）。
        const resolveSettingsNav = () => {
          if (typeof document.querySelector !== 'function') return null
          const scoped = document.querySelector('[role="dialog"][data-shortcut-modal="settings"] nav')
          if (scoped !== null && scoped !== undefined) return scoped
          const generic = document.querySelector('[role="dialog"] nav')
          if (generic === null || generic === undefined) return null
          const owner = typeof generic.closest === 'function' ? generic.closest('[role="dialog"]') : null
          const kind = owner !== null && owner !== undefined && typeof owner.getAttribute === 'function'
            ? owner.getAttribute('data-shortcut-modal')
            : null
          return kind === 'sidebar' ? null : generic
        }
        const nav = resolveSettingsNav()
        if (!nav) return
        ensureSettingsNavBackendSynced()
        const buttons = typeof nav.querySelectorAll === 'function'
          ? nav.querySelectorAll('button')
          : []
        if (!buttons || buttons.length === 0) return

        const hiddenList = readSettingsNavHidden()
        const hiddenSet = new Set(hiddenList)
        const customOrder = readSettingsNavOrder()

        const raw = getRawSettingsSections()
        const labelToId = new Map()
        for (const e of raw) {
          const id = e.options?.id ?? e.options?.key ?? ''
          if (!id || id === '__dsh_nav_bump__') continue
          const label = resolveSectionLabel(e.options)
          if (label) labelToId.set(label.trim(), id)
          labelToId.set(id, id)
        }

        for (const button of buttons) {
          const readAttr = (name) => {
            if (typeof button.getAttribute !== 'function') return null
            try { return button.getAttribute(name) } catch (_) { return null }
          }
          const hasAttr = (name) => {
            if (typeof button.hasAttribute === 'function') return button.hasAttribute(name)
            if (button.attrs && typeof button.attrs.has === 'function') return button.attrs.has(name)
            return false
          }
          const labelSpan = typeof button.querySelector === 'function' ? button.querySelector('span') : null
          const text = (labelSpan ? labelSpan.textContent : button.textContent || '').trim()
          const title = (readAttr('title') || '').trim()
          const ariaLabel = (readAttr('aria-label') || '').trim()
          // 每次按「当前标签与当前 raw 账本」重新识别，不信任任何自身历史标记：行被 React 复用时
          // 旧 data-dsh-section-id（或本插件自打的四个归属标记）会指向已消失/已换名的条目，
          // 照它下发显隐与排序就是 stale 误伤。识别不出即按未知行清理。
          const id = labelToId.get(text) || labelToId.get(title) || labelToId.get(ariaLabel) || null
          if (!id) {
            // 行消失/换名/无法识别：与 markSettingsNavRows 的摘标记对齐，归属标记与内联样式一并还原，
            // 避免旧标记残留、被后续行复用时误伤（显隐/排序以后续 DOM 同步为准）。
            if (hasAttr('data-dsh-section-id') && typeof button.removeAttribute === 'function') {
              try { button.removeAttribute('data-dsh-section-id') } catch (_) {}
            }
            if (button.style) {
              button.style.display = ''
              button.style.order = ''
            }
            continue
          }
          if (readAttr('data-dsh-section-id') !== id && typeof button.setAttribute === 'function') {
            try { button.setAttribute('data-dsh-section-id', id) } catch (_) {}
          }

          if (button.style) {
            if (id === 'dsh-service') {
              button.style.display = ''
            } else if (hiddenSet.has(id)) {
              button.style.display = 'none'
            } else {
              button.style.display = ''
            }

            if (customOrder && customOrder.length > 0) {
              const idx = customOrder.indexOf(id)
              button.style.order = idx !== -1 ? String(idx) : '9999'
            } else {
              button.style.order = ''
            }
          }
        }

        // 老版本外壳的 nav 可能没有 children（或不足两项）：先探测再取，避免可选链之外的下标直取报错。
        const navChildren = nav.children
        const navList = typeof nav.querySelector === 'function'
          ? (nav.querySelector('[class*="navList"]') || (navChildren && navChildren[1]) || null)
          : null
        if (navList && navList.style && customOrder && customOrder.length > 0) {
          navList.style.display = 'flex'
        }
      }

      // 统一配置区块的后端同步（设置栏标签、额度卡排序、概览组件布局共用一份实现）：
      // 拉取失败本会话内可重试；写后端失败挂 pending，下次拉取成功后重推本地。
      // localStorage 仍是首帧缓存，后端成功拉到时为权威事实源。
      // 值形态通用核心：readLocal/writeLocal 操作整个区块值；hasPayload 判远端是否已存过该区块；
      // refreshOnMount 区块区分显式重置和空缓存；迁移只允许填充尚未配置的区块。
      const configSyncFailureListeners = new Set()
      let configSyncFailureSections = Object.freeze([])
      const setConfigSyncSectionFailed = (section, failed) => {
        const present = configSyncFailureSections.includes(section)
        if (present === failed) return
        configSyncFailureSections = Object.freeze(failed
          ? [...configSyncFailureSections, section].sort()
          : configSyncFailureSections.filter((item) => item !== section))
        for (const listener of Array.from(configSyncFailureListeners)) {
          if (!configSyncFailureListeners.has(listener)) continue
          try { listener() } catch (_) {}
        }
      }
      // 旧宿主不识别新区块时按既有降级口径静默运行，不把兼容缺口当成同步故障。
      const isUnsupportedConfigSection = (res) => res?.ok === false && ['invalid-section', 'unknown-endpoint', 'unsupported'].includes(res.error)
      const configSyncFailures = {
        getSnapshot: () => configSyncFailureSections,
        subscribe: (listener) => {
          if (typeof listener !== 'function') return () => {}
          configSyncFailureListeners.add(listener)
          return () => { configSyncFailureListeners.delete(listener) }
        },
      }
      ctx.effect(() => () => {
        configSyncFailureListeners.clear()
        configSyncFailureSections = Object.freeze([])
      }, 'dsh-service config sync failures')
      const createSectionValueSync = ({ section, readLocal, writeLocal, hasPayload, isBlank, refreshOnMount = false }) => {
        let synced = false
        let revision = 0
        let pending = null
        let writing = null
        const markFailed = () => setConfigSyncSectionFailed(section, true)
        const markSucceeded = () => setConfigSyncSectionFailed(section, false)
        const settleWrite = (res) => {
          if (res?.ok === true) markSucceeded()
          else if (!isUnsupportedConfigSection(res)) markFailed()
        }
        const persist = (value) => {
          const edit = { value }
          pending = edit
          revision++
          const send = async () => {
            try {
              const res = await rpcCall('config-set', { section, value })
              if (pending === edit) settleWrite(res)
              if (res?.ok === true && pending === edit) pending = null
            } catch (_) {
              // 保留最后一次未确认的编辑，下一次挂载重试。
              if (pending === edit) markFailed()
            }
          }
          const task = writing ? writing.then(send) : send()
          writing = task
          return task.then(() => { if (writing === task) writing = null })
        }
        const pull = async () => {
          const ticket = ++revision
          try {
            if (writing) await writing
            if (ticket !== revision) return
            if (pending) return persist(pending.value)
            const res = await rpcCall('config-get', { section })
            if (ticket !== revision) return
            if (!res || res.ok !== true || res.value === undefined) {
              synced = false
              if (!isUnsupportedConfigSection(res)) markFailed()
              return
            }
            markSucceeded()
            const remote = res.value
            if (hasPayload(remote)) {
              writeLocal(remote)
              return
            }
            // 宿主尚未存入该配置，但当前本地已有历史配置 → 自动初次迁移至后端
            const local = readLocal()
            if (!refreshOnMount) return persist(isBlank(local) ? null : local)
            if (isBlank(local)) return
            const result = await rpcCall('config-set', { section, value: local, onlyIfAbsent: true })
            if (ticket !== revision) return
            if (result?.ok === true) {
              markSucceeded()
              if (hasPayload(result.value)) writeLocal(result.value)
            } else if (!isUnsupportedConfigSection(result)) {
              markFailed()
            }
          } catch (_) {
            // 拉取失败（瞬时网络/宿主重启窗口）：允许同会话内下次打开面板重试。
            if (ticket === revision) {
              synced = false
              markFailed()
            }
          }
        }
        return {
          persist,
          persistReset: () => persist(null),
          ensureSynced: () => {
            if (!refreshOnMount && synced && !pending) return
            synced = true
            return pull()
          },
        }
      }

      // order/hidden 形态（设置栏标签、额度卡排序）的适配层：与通用核心同语义，
      // 既有调用者签名不变——persist 支持两参（order, hidden）与可选第三参 spans。空配置视同「没配置过」。
      const createSectionBackendSync = ({ section, readOrder, readHidden, readSpans, writeLocal }) => {
        const backend = createSectionValueSync({
          section,
          readLocal: () => {
            const base = { order: readOrder(), hidden: readHidden() }
            if (typeof readSpans === 'function') {
              const spans = readSpans()
              if (spans && typeof spans === 'object' && Object.keys(spans).length > 0) base.spans = spans
            }
            return base
          },
          writeLocal: (value) => writeLocal(
            Array.isArray(value.order) ? value.order : null,
            Array.isArray(value.hidden) ? value.hidden : [],
            value.spans !== null && typeof value.spans === 'object' && !Array.isArray(value.spans) ? value.spans : undefined,
          ),
          hasPayload: (value) => value !== null && typeof value === 'object'
            && (Array.isArray(value.order)
              || Array.isArray(value.hidden)
              || (typeof readSpans === 'function' && value.spans !== null && typeof value.spans === 'object')),
          isBlank: (value) => !(
            (value.order && value.order.length > 0)
            || (value.hidden && value.hidden.length > 0)
            || (value.spans && typeof value.spans === 'object' && Object.keys(value.spans).length > 0)
          ),
        })
        return {
          ...backend,
          persist: (order, hidden, spans) => backend.persist(
            spans !== undefined ? { order, hidden, spans } : { order, hidden },
          ),
        }
      }

      const settingsNavBackend = createSectionBackendSync({
        section: 'settingsNav',
        readOrder: () => readSettingsNavOrder(),
        readHidden: () => readSettingsNavHidden(),
        writeLocal: (order, hidden) => {
          writeSettingsNavOrder(order)
          writeSettingsNavHidden(hidden)
          notifyNavOrderChanged()
        },
      })
  const ensureSettingsNavBackendSynced = settingsNavBackend.ensureSynced
  return { settingsNavBackend, createSectionBackendSync, createSectionValueSync, configSyncFailures, SETTINGS_NAV_MAX_ITEMS, getRawSettingsSections, navOrderListeners, notifyNavOrderChanged, readSettingsNavHidden, readSettingsNavOrder, resolveSectionLabel, writeSettingsNavHidden, writeSettingsNavOrder, ensureSettingsNavBackendSynced }
}
