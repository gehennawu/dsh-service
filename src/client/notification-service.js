// 客户端半分片：全局通知状态服务——四档开关（总开关/任务完成/需要输入/铃铛显隐）、
// localStorage 持久化、监听发布、React 订阅钩子（useNotifyState）与系统通知触发。
// 开关原为 apply 作用域 let，跨段活读改用 { current } 箱体（消费方 notifyState.current.*）。
// 零参数：React 取自工厂作用域，其余皆浏览器 API。分片不是模块——拼接见 scripts/client-source.mjs。

function observeFallbackSwapNotifications({ serviceTimer, ctx, rpcCall, t, featureEnabled, featureScope, notifyState,
  subscribeNotify, notifyPermissionGranted, fireNotification }) {
  let generation = 0
  let controller
  let cursor = {}
  let retryMs = 1000
  let cancel
  const enabled = () => featureEnabled('taskNotifications') && featureEnabled('mainModelFallback') && notifyState.current.enabled
  const stop = () => { generation++; controller?.abort(); controller = undefined; cancel?.(); cancel = undefined }
  const sync = () => {
    if (!enabled() || !notifyPermissionGranted()) { stop(); cursor = {}; return }
    if (controller) return
    controller = new AbortController()
    const own = ++generation
    const poll = async (wait = false) => {
      if (own !== generation || !enabled()) return
      let delay = retryMs
      try {
        if (notifyPermissionGranted()) {
          const result = await rpcCall('main-model-fallback-notices', wait ? { ...cursor, wait: true } : cursor, controller.signal)
          if (own !== generation || !enabled()) return
          if (!notifyPermissionGranted()) { sync(); return }
          if (result?.ok === false && ['unknown-endpoint', 'unsupported', 'not-found'].includes(result.error)) return
          const value = result?.ok === true ? result.value : null
          if (typeof value?.epoch === 'string' && Number.isSafeInteger(value.sequence) && value.sequence >= 0) {
            const previous = cursor
            cursor = { epoch: value.epoch, after: value.sequence }
            if (previous.epoch === cursor.epoch && Array.isArray(value.events)) {
              for (const event of value.events) {
                if (Number.isSafeInteger(event?.sequence) && event.sequence > previous.after && event.sequence <= cursor.after
                  && typeof event.primary === 'string' && typeof event.backup === 'string') {
                  previous.after = event.sequence
                  fireNotification(t('notification.fallbackTitle'), t('notification.fallbackBody', { primary: event.primary, backup: event.backup }), `dsh-service-fallback-${cursor.epoch}-${event.sequence}`)
                }
              }
            }
            if (value.push === true) {
              // A successful catch-up alone doesn't prove that the transport can hold a wait.
              if (wait) retryMs = 1000
              void poll(true)
              return
            }
            // Older hosts lack event waits: retain background delivery at a lower frequency.
            delay = 30000
          }
        } else { sync(); return }
      } catch (_) { /* Retry from the last committed cursor after transport loss. */ }
      if (own !== generation || !enabled()) return
      retryMs = Math.min(delay * 2, 30000)
      cancel = serviceTimer.timeout(() => { void poll() }, delay)
    }
    void poll()
  }
  const unsubFeatures = featureScope.subscribe(sync)
  const unsubNotify = subscribeNotify(sync)
  const reset = ctx.on('connection/reset', () => { stop(); sync() })
  if (typeof window !== 'undefined') window.addEventListener?.('focus', sync)
  sync()
  return () => {
    stop(); unsubFeatures(); unsubNotify(); reset?.()
    if (typeof window !== 'undefined') window.removeEventListener?.('focus', sync)
  }
}

function createNotificationService() {
  const { useState, useEffect } = React
      // 全局通知：任务结束 + 需要授权/选择答案，两个独立子开关受总开关管辖
      const notifyState = { current: { enabled: false, done: true, input: true, bellVisible: true } }
      // 输入框铃铛图标的显隐（v0.31 用户点名）：默认显示，独立于通知行为开关——
      // 藏掉铃铛只是收起快捷入口，通知照常按既有三档工作。
      try { notifyState.current.enabled = localStorage.getItem('dsh-service-notify') === 'true' } catch (_) {}
      try { notifyState.current.done = localStorage.getItem('dsh-service-notify-done') !== 'false' } catch (_) {}
      try { notifyState.current.input = localStorage.getItem('dsh-service-notify-input') !== 'false' } catch (_) {}
      try { notifyState.current.bellVisible = localStorage.getItem('dsh-service-notify-bell') !== 'false' } catch (_) {}
      const notifyListeners = new Set()
      const bellListeners = new Set()
      const persistNotify = (key, value) => { try { localStorage.setItem(key, value ? 'true' : 'false') } catch (_) {} }
      const publishNotify = () => { for (const listener of notifyListeners) listener() }
      const publishBell = () => { for (const listener of bellListeners) listener() }
      const setNotifyEnabled = (value) => { notifyState.current.enabled = value; persistNotify('dsh-service-notify', value); publishNotify() }
      const setNotifyDone = (value) => { notifyState.current.done = value; persistNotify('dsh-service-notify-done', value); publishNotify() }
      const setNotifyInput = (value) => { notifyState.current.input = value; persistNotify('dsh-service-notify-input', value); publishNotify() }
      const setNotifyBellVisible = (value) => {
        notifyState.current.bellVisible = value === true
        persistNotify('dsh-service-notify-bell', notifyState.current.bellVisible)
        publishBell()
      }
      /** 槽位注入回调用：铃铛显隐变化时重挂 conversation.input.left 条目。 */
      const subscribeBellVisible = (listener) => { bellListeners.add(listener); return () => bellListeners.delete(listener) }
      const useNotifyState = () => {
        const [, setTick] = useState(0)
        const [enabled, setEnabled] = useState(notifyState.current.enabled)
        const [done, setDone] = useState(notifyState.current.done)
        const [input, setInput] = useState(notifyState.current.input)
        const [bell, setBell] = useState(notifyState.current.bellVisible)
        React.useEffect(() => {
          const update = () => { setEnabled(notifyState.current.enabled); setDone(notifyState.current.done); setInput(notifyState.current.input); setBell(notifyState.current.bellVisible); setTick((t) => t + 1) }
          notifyListeners.add(update)
          bellListeners.add(update)
          return () => { notifyListeners.delete(update); bellListeners.delete(update) }
        }, [])
        return { enabled, done, input, bell, setEnabled: (v) => setNotifyEnabled(v), setDone: (v) => setNotifyDone(v), setInput: (v) => setNotifyInput(v), setBell: setNotifyBellVisible }
      }
      const NOTIFY_KIND_KEYS = {
        approval: 'notification.kind.approval',
        'plan-review': 'notification.kind.plan-review',
        question: 'notification.kind.question',
      }
      const notifyPermissionGranted = () => typeof Notification !== 'undefined' && Notification.permission === 'granted'
      const fireNotification = (title, body, tag) => {
        if (!notifyPermissionGranted()) return
        try {
          const notification = new Notification(title, tag === undefined ? { body } : { body, tag })
          // 点击系统通知弹窗：聚焦 DSH 页面并关闭该通知（chrome/ff 从通知点击回调
          // 视为用户手势，window.focus() 可把标签页带到前台）
          notification.onclick = () => {
            try { window.focus() } catch (_) {}
            try { notification.close() } catch (_) {}
          }
        } catch (_) {}
      }
  return { notifyState, useNotifyState, NOTIFY_KIND_KEYS, fireNotification, subscribeBellVisible,
    subscribeNotify: (listener) => { notifyListeners.add(listener); return () => notifyListeners.delete(listener) }, notifyPermissionGranted }
}
