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

      // 侧栏抽屉也是 dialog，排序和跨页跳转都只使用设置导航。
      const resolveSettingsNav = () => {
          if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return null
          const scoped = document.querySelector('[role="dialog"][data-shortcut-modal="settings"] nav')
          if (scoped !== null && scoped !== undefined) return scoped
          const generic = document.querySelector('[role="dialog"] nav')
          if (generic === null || generic === undefined) return null
          const owner = typeof generic.closest === 'function' ? generic.closest('[role="dialog"]') : null
          const kind = owner !== null && owner !== undefined && typeof owner.getAttribute === 'function'
            ? owner.getAttribute('data-shortcut-modal')
            : null
          return kind && kind !== 'settings' ? null : generic
      }
      syncNavDom = () => {
        if (typeof document === 'undefined' || !document.body) return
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

      // 统一配置区块的后端同步（设置栏标签、额度卡排序、概览常用操作共用一份实现）：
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
  return { resolveSettingsNav, settingsNavBackend, createSectionBackendSync, createSectionValueSync, configSyncFailures, SETTINGS_NAV_MAX_ITEMS, getRawSettingsSections, navOrderListeners, notifyNavOrderChanged, readSettingsNavHidden, readSettingsNavOrder, resolveSectionLabel, writeSettingsNavHidden, writeSettingsNavOrder, ensureSettingsNavBackendSynced }
}

// 设置栏导航管理子页组件（排序、显隐与独立快捷入口开关）：自 src/client/apply.js 迁入同域分片。
function createSettingsNavOrderSection({
  ctx, serviceTimer, featureEnabled, useTranslation,
  quotaNavToggle, modelsNavToggle, sessionsNavToggle, restartNavToggle,
  getRawSettingsSections, navOrderListeners, notifyNavOrderChanged,
  persistSettingsNavReset, persistSettingsNavToBackend,
  readSettingsNavHidden, readSettingsNavOrder, resolveSectionLabel,
  writeSettingsNavHidden, writeSettingsNavOrder,
}) {
  const { useState, useEffect, useRef } = React
      // ─── 设置栏导航管理（排序与显隐）：集中在「配置 → 设置栏标签」子页 ────
      function SettingsNavOrderSection() {
        const translate = useTranslation()
        const shortcuts = [
          ['quota', quotaNavToggle, quotaNavToggle.useEnabled()],
          ['models', modelsNavToggle, modelsNavToggle.useEnabled()],
          ['sessions', sessionsNavToggle, sessionsNavToggle.useEnabled()],
          ['restart', restartNavToggle, restartNavToggle.useEnabled()],
        ].filter(([, entry]) => !entry.feature || featureEnabled(entry.feature))
        const [orderList, setOrderList] = useState(readSettingsNavOrder())
        const [hiddenIds, setHiddenIds] = useState(readSettingsNavHidden())
        const [savedTip, setSavedTip] = useState(false)
        const [dragIndex, setDragIndex] = useState(null)
        const savedTipTimerRef = useRef(null)
        const [, setTick] = useState(0)

        const showSavedTip = () => {
          setSavedTip(true)
          if (savedTipTimerRef.current !== null) savedTipTimerRef.current()
          savedTipTimerRef.current = serviceTimer.timeout(() => {
            savedTipTimerRef.current = null
            setSavedTip(false)
          }, 2000)
        }

        useEffect(() => () => {
          if (savedTipTimerRef.current !== null) savedTipTimerRef.current()
          savedTipTimerRef.current = null
        }, [])

        useEffect(() => {
          if (typeof ctx.slots?.subscribe === 'function') {
            return ctx.slots.subscribe('settings.section', () => setTick((v) => v + 1))
          }
        }, [])

        useEffect(() => {
          const update = () => {
            setOrderList(readSettingsNavOrder())
            setHiddenIds(readSettingsNavHidden())
          }
          navOrderListeners.add(update)
          return () => navOrderListeners.delete(update)
        }, [])

        const raw = getRawSettingsSections()
        const rawMap = new Map()
        for (const e of raw) {
          const id = e.options?.id ?? e.options?.key ?? ''
          if (!id || rawMap.has(id)) continue
          rawMap.set(id, {
            id,
            label: resolveSectionLabel(e.options),
            defaultOrder: e.options?.order ?? 0,
          })
        }

        let displayItems = []
        if (orderList && orderList.length > 0) {
          for (const id of orderList) {
            if (rawMap.has(id)) {
              displayItems.push(rawMap.get(id))
              rawMap.delete(id)
            }
          }
        }
        const remaining = Array.from(rawMap.values()).sort((a, b) => a.defaultOrder - b.defaultOrder)
        displayItems = displayItems.concat(remaining)

        const moveItem = (from, to) => {
          if (from < 0 || to < 0 || from >= displayItems.length || to >= displayItems.length || from === to) return
          const ids = displayItems.map((it) => it.id)
          const [moved] = ids.splice(from, 1)
          ids.splice(to, 0, moved)
          setOrderList(ids)
          writeSettingsNavOrder(ids)
          notifyNavOrderChanged()
          persistSettingsNavToBackend(ids, Array.isArray(hiddenIds) ? hiddenIds : [])
        }

        const toggleVisible = (id) => {
          if (id === 'dsh-service') return
          const currentHidden = Array.isArray(hiddenIds) ? hiddenIds : []
          const next = new Set(currentHidden)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          const arr = Array.from(next)
          setHiddenIds(arr)
          writeSettingsNavHidden(arr)
          notifyNavOrderChanged()
          persistSettingsNavToBackend(Array.isArray(orderList) ? orderList : null, arr)
        }

        const resetDefault = () => {
          setOrderList(null)
          setHiddenIds([])
          writeSettingsNavOrder(null)
          writeSettingsNavHidden(null)
          notifyNavOrderChanged()
          showSavedTip()
          persistSettingsNavReset()
        }

        const handleSave = () => {
          const ids = displayItems.map((it) => it.id)
          setOrderList(ids)
          writeSettingsNavOrder(ids)
          writeSettingsNavHidden(hiddenIds)
          notifyNavOrderChanged()
          showSavedTip()
          persistSettingsNavToBackend(ids, Array.isArray(hiddenIds) ? hiddenIds : [])
        }

        const hiddenSet = new Set(Array.isArray(hiddenIds) ? hiddenIds : [])
        const renderShortcut = ([name, entry, [enabled, setEnabled]]) => {
          const hidden = hiddenSet.has(entry.sectionId)
          const label = translate(name + '.navToggle')
          return React.createElement('div', { key: name, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', minHeight: '40px', fontSize: '13px' } },
            React.createElement('span', null, translate(entry.labelKey)),
            React.createElement(SvcSwitch, { testId: name + '-nav-switch', ariaLabel: label, title: label, checked: enabled && !hidden,
              onClick: () => {
                // 旧版允许已注册的入口在排序列表里再次隐藏。重新开启时同步解除旧隐藏标记。
                if (hidden) toggleVisible(entry.sectionId)
                if (!enabled || !hidden) setEnabled(!enabled)
              } }))
        }

        const visibleItems = displayItems.filter(item => item.id === 'dsh-service' || !hiddenSet.has(item.id))
        const preview = React.createElement('aside', { 'data-testid': 'nav-order-preview', style: {
          ...svcSurfaceStyle(), minWidth: 0, flex: '1 1 270px', padding: '16px', overflowWrap: 'anywhere',
        } },
          React.createElement('strong', null, translate('config.navOrder.preview')),
          React.createElement('p', { role: 'status', style: { fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' } },
            translate('config.navOrder.count', { visible: visibleItems.length, total: displayItems.length })),
          React.createElement('ol', { style: { paddingInlineStart: '24px', margin: 0, fontSize: '13px', lineHeight: 1.8 } },
            visibleItems.map(item => React.createElement('li', { key: item.id, 'data-testid': 'nav-preview-' + item.id }, item.label || item.id))))
        return React.createElement('div', {
          'data-testid': 'config-nav-order-page',
          // 页内首块上边距交回 tab-panel（同其它页的 card 约定），此处不再自带 marginTop。
          style: { display: 'flex', flexDirection: 'column', gap: '12px' },
        },
        React.createElement('section', { 'data-testid': 'settings-shortcuts', style: { ...svcSurfaceStyle(), padding: '16px' } },
          React.createElement('strong', null, translate('config.shortcuts.title')),
          React.createElement('p', { style: { margin: '4px 0 8px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, translate('config.shortcuts.hint')),
          React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,210px),1fr))', columnGap: '28px' } },
            shortcuts.map(renderShortcut))),
        React.createElement('div', {
          style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' },
        },
        React.createElement('div', { style: { minWidth: 0, flex: '1 1 260px' } },
          React.createElement('div', { 'data-testid': 'nav-order-title', style: { fontSize: '16px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, translate('config.navOrder.title')),
          React.createElement('p', { style: { margin: '4px 0 0', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, translate('config.navOrder.instructions'))),
        React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
          savedTip ? React.createElement('span', {
            'data-testid': 'nav-order-saved-tip', role: 'status',
            style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
          }, '✓ ' + translate('config.navOrder.saved')) : null,
          React.createElement('button', {
            type: 'button',
            'data-testid': 'nav-order-reset',
            onClick: resetDefault,
            className: svcButtonClass('ghost'),
          }, translate('config.navOrder.reset')),
          React.createElement('button', {
            type: 'button',
            'data-testid': 'nav-order-save',
            onClick: handleSave,
            className: svcButtonClass('primary'),
          }, translate('config.navOrder.save')))),
        displayItems.length === 0
          ? React.createElement('div', { style: { padding: '16px', textAlign: 'center', color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px' } }, translate('config.navOrder.empty'))
          : React.createElement('div', {
            'data-testid': 'nav-order-workspace', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'start', gap: '16px' },
          }, preview, React.createElement('div', {
            'data-testid': 'nav-order-list',
            style: { display: 'flex', flexDirection: 'column', padding: '0 12px', borderRadius: '12px', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-card-bg)', flex: '3 1 550px', minWidth: 0 },
          }, displayItems.map((item, index) => {
            const isVisible = item.id === 'dsh-service' ? true : !hiddenSet.has(item.id)
            const isLocked = item.id === 'dsh-service'
            const isDragging = dragIndex === index

            return React.createElement('div', {
              key: item.id,
              'data-testid': 'nav-order-item-' + item.id,
              draggable: true,
              onDragStart: (e) => {
                try {
                  e.dataTransfer.setData('text/plain', String(index))
                  e.dataTransfer.effectAllowed = 'move'
                } catch (_) {}
                setDragIndex(index)
              },
              onDragOver: (e) => {
                e.preventDefault()
                try { e.dataTransfer.dropEffect = 'move' } catch (_) {}
              },
              onDrop: (e) => {
                e.preventDefault()
                let from = index
                try {
                  const rawData = e.dataTransfer.getData('text/plain')
                  from = Number.parseInt(rawData, 10)
                } catch (_) {}
                if (!Number.isNaN(from) && from !== index) {
                  moveItem(from, index)
                }
                setDragIndex(null)
              },
              onDragEnd: () => setDragIndex(null),
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                padding: '10px 0', flexWrap: 'wrap', minWidth: 0,
                outline: isDragging ? '2px solid var(--dsh-svc-brand)' : undefined,
                borderTop: index ? '1px solid var(--dsh-svc-border)' : 0,
                background: isDragging ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
                opacity: isVisible ? 1 : 0.8,
                transition: 'border-color 120ms, background 120ms, opacity 120ms',
                cursor: 'grab',
                userSelect: 'none',
              },
            },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: '1 1 235px', flexWrap: 'wrap', overflowWrap: 'anywhere' } },
              React.createElement('span', {
                style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px', cursor: 'grab', letterSpacing: '-1px' },
                'aria-hidden': 'true',
              }, '⋮⋮'),
              React.createElement('span', { 'aria-hidden': true, style: { display: 'inline-block', width: '2ch', flexShrink: 0, textAlign: 'end', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' } }, index + 1),
              React.createElement('span', {
                style: { fontSize: '13px', fontWeight: 550, color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere', minWidth: 0 },
              }, item.label || item.id),
              React.createElement('span', {
                style: { fontSize: '11px', padding: '1px 6px', borderRadius: '4px', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-tertiary)', fontFamily: 'var(--dsh-svc-font-mono)' },
              }, item.id),
              isLocked ? React.createElement('span', {
                style: { fontSize: '11px', padding: '1px 6px', borderRadius: '4px', background: 'color-mix(in srgb,var(--dsh-svc-brand) 12%,transparent)', color: 'var(--dsh-svc-brand)', fontWeight: 500 },
              }, translate('config.navOrder.locked')) : null,
            ),
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0, marginInlineStart: 'auto' } },
              React.createElement('button', {
                type: 'button',
                'data-testid': 'nav-order-up-' + item.id,
                'aria-label': (item.label || item.id) + ' · ' + translate('config.navOrder.moveUp'),
                title: translate('config.navOrder.moveUp'),
                disabled: index === 0,
                onClick: (e) => { e.stopPropagation(); moveItem(index, index - 1) },
                style: {
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  width: '34px', height: '34px', padding: 0,
                  borderRadius: '6px',
                  border: '1px solid var(--dsw-alias-border-l2)',
                  background: 'var(--dsw-alias-bg-layer-2)',
                  color: index === 0 ? 'var(--dsw-alias-label-tertiary)' : 'var(--dsw-alias-label-primary)',
                  cursor: index === 0 ? 'default' : 'pointer',
                  opacity: index === 0 ? 0.35 : 1,
                  fontSize: '12px',
                  lineHeight: '24px',
                },
              }, '↑'),
              React.createElement('button', {
                type: 'button',
                'data-testid': 'nav-order-down-' + item.id,
                'aria-label': (item.label || item.id) + ' · ' + translate('config.navOrder.moveDown'),
                title: translate('config.navOrder.moveDown'),
                disabled: index === displayItems.length - 1,
                onClick: (e) => { e.stopPropagation(); moveItem(index, index + 1) },
                style: {
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  width: '34px', height: '34px', padding: 0,
                  borderRadius: '6px',
                  border: '1px solid var(--dsw-alias-border-l2)',
                  background: 'var(--dsw-alias-bg-layer-2)',
                  color: index === displayItems.length - 1 ? 'var(--dsw-alias-label-tertiary)' : 'var(--dsw-alias-label-primary)',
                  cursor: index === displayItems.length - 1 ? 'default' : 'pointer',
                  opacity: index === displayItems.length - 1 ? 0.35 : 1,
                  fontSize: '12px',
                  lineHeight: '24px',
                },
              }, '↓'),
              shortcuts.some(([, entry]) => entry.sectionId === item.id) ? null : React.createElement(SvcSwitch, {
                testId: 'nav-order-toggle-' + item.id,
                checked: isVisible,
                ariaLabel: (item.label || item.id) + ' · ' + translate(isVisible ? 'config.navOrder.visible' : 'config.navOrder.hidden'),
                title: isLocked ? translate('config.navOrder.locked') : translate(isVisible ? 'config.navOrder.visible' : 'config.navOrder.hidden'),
                disabled: isLocked,
                onClick: (e) => { e.stopPropagation(); toggleVisible(item.id) },
              }),
            ))
          }))))
      }
  return { SettingsNavOrderSection }
}
