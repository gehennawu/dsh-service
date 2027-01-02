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
