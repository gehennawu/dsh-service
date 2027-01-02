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

// 对话输入栏通知铃铛入口：自 src/client/apply.js 迁入通知服务同域分片。
function createInlineNotifyBell({ useNotifyState, useTranslation }) {
      const bellPaths = {
        on: ['M10.268 21a2 2 0 0 0 3.464 0', 'm15 8 2 2 4-4', 'M16.8607 4.4824A6 6 0 0 0 6 8C6 12.499 4.589 13.956 3.262 15.326', 'M3.262 15.326A1 1 0 0 0 4 17H20A1 1 0 0 0 20.74 15.327C20.209 14.779 19.665 14.218 19.203 13.454'],
        off: ['M10.268 21a2 2 0 0 0 3.464 0', 'M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742', 'm2 2 20 20', 'M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05'],
      }
      function BellIcon(on) {
        return React.createElement('svg', { xmlns: 'http://www.w3.org/2000/svg', width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', style: { display: 'block' } },
          (on ? bellPaths.on : bellPaths.off).map(function (d, i) { return React.createElement('path', { key: i, d: d }) }))
      }
      function InlineNotifyBell() {
        const { enabled, setEnabled } = useNotifyState()
        const translate = useTranslation()
        return React.createElement('button', {
          type: 'button',
          title: translate(enabled ? 'notification.bellOn' : 'notification.bellOff'),
          style: { background: 'transparent', border: 0, cursor: 'pointer', padding: '2px 4px', color: 'inherit', opacity: enabled ? 1 : 0.45, lineHeight: 0 },
          onClick: () => {
            if (typeof Notification === 'undefined') return
            if (Notification.permission !== 'granted') {
              Notification.requestPermission().then((p) => { if (p === 'granted') setEnabled(true) })
              return
            }
            setEnabled(!enabled)
          },
        }, BellIcon(enabled))
      }
  return { InlineNotifyBell }
}

// 配置页通知子页组件（权限申请与四档开关）：自 ServicePanel 拆出并下沉本地权限请求态。
function createNotificationsSection({ useNotifyState, useTranslation, featureEnabled }) {
  const { useState, useRef } = React
  function NotificationsSection({ settingsEntry, features, hint, sectionTitle }) {
    const translate = useTranslation()
        const [permissionRequest, setPermissionRequest] = useState('idle')
        const requestingPermission = useRef(false)
        const { enabled: notifyOn, done: notifyDoneOn, input: notifyInputOn, bell: notifyBellOn, setEnabled: setNotifyOn, setDone: setNotifyDoneOn, setInput: setNotifyInputOn, setBell: setNotifyBellOn } = useNotifyState()
          const notifSupported = typeof Notification !== 'undefined'
          const notifPermission = notifSupported ? Notification.permission : 'denied'
          const paused = features.taskNotifications === false
          const requestPermission = async () => {
            if (paused || requestingPermission.current || !notifSupported) return
            requestingPermission.current = true
            setPermissionRequest('pending')
            try {
              const permission = await Notification.requestPermission()
              if (permission === 'granted' && featureEnabled('taskNotifications')) setNotifyOn(true)
              setPermissionRequest('idle')
            } catch (_) { setPermissionRequest('failed') }
            finally { requestingPermission.current = false }
          }
          const notifyRow = (testId, label, labelHint, on, onChange, disabled, withDivider) => {
            return React.createElement('div', {
              'data-testid': testId,
              className: 'dshsvc-switch-row',
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '16px',
                padding: '10px 16px',
                borderTop: withDivider ? '1px solid var(--dsw-alias-border-l1)' : undefined,
                minWidth: 0,
                opacity: disabled || paused ? 0.85 : 1,
              },
            },
            React.createElement('div', { style: { minWidth: 0, flex: '1 1 auto', display: 'grid', gap: '2px', opacity: 1 } },
              React.createElement('span', { style: { fontSize: '14px', fontWeight: 550, lineHeight: '22px', color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere' } }, label),
              labelHint ? React.createElement('span', { style: { fontSize: '12px', lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' } }, labelHint) : null),
            React.createElement(SvcSwitch, { checked: on === true, ariaLabel: label,
              ariaDisabled: disabled || paused ? 'true' : undefined,
              title: paused ? translate('config.notificationsDisabled') : disabled ? translate('notification.needMaster') : label,
              onClick: disabled || paused ? undefined : () => onChange(!on),
            }))
          }
          const permBadgeTone = notifPermission === 'granted' ? 'success' : notifPermission === 'denied' ? 'danger' : 'warning'
          const permBadgeText = notifPermission === 'granted'
            ? translate('notification.perm.granted')
            : notifPermission === 'denied'
              ? translate('notification.perm.denied')
              : translate('notification.perm.default')
          // 仅被「配置 → 通知」页消费；不带自身 marginTop——页内定位统一交给该页的 card 容器。
          const panel = { minWidth: 0, borderRadius: '12px', background: 'var(--dsh-svc-card-bg)', border: '1px solid var(--dsh-svc-border)', overflowWrap: 'anywhere' }
          return React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,380px),1fr))', gap: '16px', alignItems: 'start' } },
            React.createElement('section', { 'data-testid': 'notify-permission-panel', style: { ...panel, padding: '16px' } },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
                React.createElement('strong', { style: { fontSize: '16px', fontWeight: 600 } }, translate('notification.permissionTitle')),
                notifSupported ? React.createElement('span', { 'data-testid': 'notify-permission-badge', style: svcBadgeStyle(permBadgeTone) }, permBadgeText) : null),
              React.createElement('p', { style: hint }, translate('notification.description')),
              !notifSupported ? React.createElement('p', { role: 'status', style: hint }, translate('health.detail.notification-permission.unsupported'))
                : notifPermission === 'denied' ? React.createElement('p', { role: 'status', style: hint }, translate('health.detail.notification-permission.denied'))
                  : notifPermission !== 'granted' ? React.createElement('button', { type: 'button', 'data-testid': 'notify-permission-request', className: svcButtonClass('brandGhost', 'sm'), disabled: paused || permissionRequest === 'pending', onClick: requestPermission }, translate('notification.enable')) : null,
              permissionRequest === 'failed' ? React.createElement('p', { role: 'alert', style: hint }, translate('notification.requestFailed')) : null),
            notifSupported && notifPermission === 'granted' ? React.createElement('section', { 'data-testid': 'notify-cards-grid', style: panel },
              settingsEntry ? React.createElement('h3', { style: { ...sectionTitle, margin: '16px 16px 0' } }, translate('notification.title')) : null,
                        notifyRow('notify-row-master', translate('notification.master'), translate('notification.desc.master'), notifyOn, setNotifyOn, false, false),
                        notifyRow('notify-row-done', translate('notification.done'), translate('notification.desc.done'), notifyDoneOn, setNotifyDoneOn, !notifyOn, true),
                        notifyRow('notify-row-input', translate('notification.input'), translate('notification.desc.input'), notifyInputOn, setNotifyInputOn, !notifyOn, true),
                        // 铃铛显隐独立于通知总开关：藏掉只是收起输入框旁的快捷入口（v0.31 用户点名）。
                        notifyRow('notify-row-bell', translate('notification.bellShow'), translate('notification.desc.bellShow'), notifyBellOn, setNotifyBellOn, false, true)) : null)
  }
  return { NotificationsSection }
}
