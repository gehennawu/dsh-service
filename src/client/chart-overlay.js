// 图表浮层与热力日历共用的交互基元：定位/翻转/边界限制、触屏轻点与拖动阈值、
// 外点/Esc/滚动清理集中在这里，供用量堆叠图、热力日历、Git 日历和概览迷你图复用。
// 纯函数与 hook 都在工厂作用域，apply.js 直接调用，不新增模块边界。
const CHART_TOOLTIP_GAP = 12
const CHART_TOOLTIP_MARGIN = 8
const CHART_TOOLTIP_FALLBACK_WIDTH = 220
const CHART_TOOLTIP_FALLBACK_HEIGHT = 120
const CHART_TOOLTIP_GHOST_MOUSE_MS = 800

function chartTooltipViewport() {
  let width = 1024
  let height = 768
  try {
    if (typeof window !== 'undefined') {
      const view = window.visualViewport
      if (view && Number.isFinite(view.width) && view.width > 0 && Number.isFinite(view.height) && view.height > 0) {
        width = view.width
        height = view.height
      } else {
        if (Number.isFinite(window.innerWidth) && window.innerWidth > 0) width = window.innerWidth
        if (Number.isFinite(window.innerHeight) && window.innerHeight > 0) height = window.innerHeight
      }
    }
  } catch (_) {}
  return { width, height }
}

/**
 * 按浮层实际尺寸选择展开方向并限制在可视区域内。
 * 优先右下；右侧越界翻到左侧，底部越界翻到上方；翻转后仍越界则贴边夹取。
 * @param {{x:number,y:number}} point 指针坐标（clientX/clientY）
 * @param {{width:number,height:number}} size 浮层实际尺寸
 * @param {{width:number,height:number}} [viewport]
 * @param {{gap?:number,margin?:number}} [options]
 * @returns {{left:number,top:number,horizontal:string,vertical:string}}
 */
function chartTooltipPosition(point, size, viewport, options = {}) {
  const gap = Number.isFinite(options.gap) ? options.gap : CHART_TOOLTIP_GAP
  const margin = Number.isFinite(options.margin) ? options.margin : CHART_TOOLTIP_MARGIN
  const view = viewport && Number.isFinite(viewport.width) && Number.isFinite(viewport.height)
    ? viewport
    : chartTooltipViewport()
  const viewWidth = view.width > 0 ? view.width : 1024
  const viewHeight = view.height > 0 ? view.height : 768
  const width = Math.max(0, Number(size && size.width) || 0)
  const height = Math.max(0, Number(size && size.height) || 0)
  const rawX = Number(point && point.x)
  const rawY = Number(point && point.y)
  const x = Number.isFinite(rawX) ? rawX : 0
  const y = Number.isFinite(rawY) ? rawY : 0
  const maxLeft = Math.max(margin, viewWidth - margin - width)
  const maxTop = Math.max(margin, viewHeight - margin - height)

  let horizontal = 'right'
  let left = x + gap
  if (left + width > viewWidth - margin) {
    horizontal = 'left'
    left = x - gap - width
  }
  if (left < margin) {
    const rightCandidate = x + gap
    if (horizontal === 'left' && rightCandidate + width <= viewWidth - margin) {
      horizontal = 'right'
      left = rightCandidate
    } else {
      left = margin
    }
  }
  left = Math.max(margin, Math.min(left, maxLeft))

  let vertical = 'bottom'
  let top = y + gap
  if (top + height > viewHeight - margin) {
    vertical = 'top'
    top = y - gap - height
  }
  if (top < margin) {
    const bottomCandidate = y + gap
    if (vertical === 'top' && bottomCandidate + height <= viewHeight - margin) {
      vertical = 'bottom'
      top = bottomCandidate
    } else {
      top = margin
    }
  }
  top = Math.max(margin, Math.min(top, maxTop))

  return { left: Math.round(left), top: Math.round(top), horizontal, vertical }
}

function chartTooltipEventPoint(event) {
  if (!event || typeof event !== 'object') return null
  let x = Number(event.clientX)
  let y = Number(event.clientY)
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    const touches = event.touches && event.touches.length > 0
      ? event.touches
      : event.changedTouches && event.changedTouches.length > 0 ? event.changedTouches : null
    if (touches) {
      const touch = touches[0]
      x = Number(touch && touch.clientX)
      y = Number(touch && touch.clientY)
    }
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

function chartTooltipEventTarget(event) {
  if (!event || typeof event !== 'object') return null
  return event.currentTarget || event.target || null
}

/**
 * 共享图表浮层状态机。每个页面组件在顶层调用一次即可：
 *   const chartTip = useChartTooltip(resetKey)
 * 用 chartTip.bind(...) 绑定图表元素；用 <ChartTooltip tip={chartTip.tip}> 渲染。
 * 负责鼠标悬停、触屏/笔轻点、拖动阈值、外部 pointerdown、Esc、滚动与切页重置。
 */
function useChartTooltip(resetKey) {
  const [tip, setTip] = React.useState(null)
  const tipRef = React.useRef(null)
  const gestureRef = React.useRef(null)
  const suppressClickRef = React.useRef(null)
  const lastTouchRef = React.useRef(0)
  tipRef.current = tip
  const noteTouch = () => { lastTouchRef.current = Date.now() }
  const ghostMouse = () => {
    const at = lastTouchRef.current
    return at > 0 && Date.now() - at < CHART_TOOLTIP_GHOST_MOUSE_MS
  }

  const close = () => setTip(null)
  const show = (id, event, options = {}) => {
    const point = chartTooltipEventPoint(event)
    if (!point) return
    setTip({
      id,
      x: point.x,
      y: point.y,
      testId: options.testId ?? null,
      data: options.data,
      estimate: options.estimate,
      target: options.target !== undefined ? options.target : chartTooltipEventTarget(event),
    })
  }
  const move = (id, event) => {
    const point = chartTooltipEventPoint(event)
    if (!point) return
    setTip((current) => {
      if (!current || current.id !== id) return current
      if (current.x === point.x && current.y === point.y) return current
      return Object.assign({}, current, { x: point.x, y: point.y })
    })
  }
  const hide = (id) => {
    setTip((current) => {
      if (!current) return current
      if (id !== undefined && current.id !== id) return current
      return null
    })
  }

  // 切页/切筛选：resetKey 变化即收起浮层，避免旧范围的提示挂在新内容上。
  React.useEffect(() => {
    if (tipRef.current !== null) setTip(null)
    gestureRef.current = null
    suppressClickRef.current = null
  }, [resetKey])

  // 浮层打开期间监听外部关闭条件；滚动用 capture 才能收到任意滚动容器的事件。
  const open = tip !== null
  React.useEffect(() => {
    if (!open) return undefined
    const doc = typeof document !== 'undefined' ? document : null
    const win = typeof window !== 'undefined' ? window : null
    const onKeyDown = (event) => {
      if (!tipRef.current) return
      if (event && event.key === 'Escape') {
        if (typeof event.preventDefault === 'function') event.preventDefault()
        setTip(null)
      }
    }
    const onScroll = () => setTip(null)
    const onPointerDown = (event) => {
      const current = tipRef.current
      if (!current) return
      const target = event && event.target
      const owner = current.target
      if (owner && target && (owner === target || (typeof owner.contains === 'function' && owner.contains(target)))) return
      setTip(null)
    }
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('keydown', onKeyDown)
      doc.addEventListener('pointerdown', onPointerDown, true)
    }
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('scroll', onScroll, true)
    }
    return () => {
      if (doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('keydown', onKeyDown)
        doc.removeEventListener('pointerdown', onPointerDown, true)
      }
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('scroll', onScroll, true)
      }
    }
  }, [open])

  const bind = (descriptor = {}) => {
    const id = descriptor.id
    const testId = descriptor.testId
    const data = descriptor.data
    const estimate = descriptor.estimate
    const isTouchPointer = (event) => Boolean(event && (event.pointerType === 'touch' || event.pointerType === 'pen'))
    const openForEvent = (event) => show(id, event, { testId, data, estimate, target: chartTooltipEventTarget(event) })
    const recordGesture = (event, touch = false) => {
      if (!touch && !isTouchPointer(event)) return
      noteTouch()
      const point = chartTooltipEventPoint(event)
      const target = chartTooltipEventTarget(event)
      if (!point) return
      gestureRef.current = { id, x: point.x, y: point.y, moved: false, target }
    }
    const trackGesture = (event) => {
      const gesture = gestureRef.current
      if (!gesture || gesture.id !== id) return
      const point = chartTooltipEventPoint(event)
      if (!point) return
      if (Math.abs(point.x - gesture.x) > 8 || Math.abs(point.y - gesture.y) > 8) gesture.moved = true
    }
    const finishGesture = (event) => {
      const gesture = gestureRef.current
      if (!gesture || gesture.id !== id) return
      gestureRef.current = null
      const point = chartTooltipEventPoint(event)
      if (point && (Math.abs(point.x - gesture.x) > 8 || Math.abs(point.y - gesture.y) > 8)) gesture.moved = true
      if (gesture.moved) {
        suppressClickRef.current = { id, at: Date.now() }
        return
      }
      openForEvent(event)
    }
    return {
      onMouseEnter: (event) => {
        if (event && (event.pointerType === 'touch' || event.pointerType === 'pen')) return
        if (ghostMouse()) return
        openForEvent(event)
      },
      onMouseMove: (event) => {
        if (event && (event.pointerType === 'touch' || event.pointerType === 'pen')) return
        if (ghostMouse()) return
        move(id, event)
      },
      onMouseLeave: (event) => {
        if (event && (event.pointerType === 'touch' || event.pointerType === 'pen')) return
        if (ghostMouse()) return
        hide(id)
      },
      onPointerDown: (event) => recordGesture(event),
      onPointerMove: (event) => {
        if (isTouchPointer(event)) noteTouch()
        trackGesture(event)
      },
      onPointerCancel: () => {
        if (gestureRef.current && gestureRef.current.id === id) gestureRef.current = null
      },
      onPointerUp: (event) => {
        if (isTouchPointer(event)) noteTouch()
        finishGesture(event)
      },
      onTouchStart: (event) => {
        if (!gestureRef.current || gestureRef.current.id !== id) recordGesture(event, true)
        else noteTouch()
      },
      onTouchMove: (event) => {
        noteTouch()
        if (!gestureRef.current || gestureRef.current.id !== id) return
        trackGesture(event)
      },
      onTouchEnd: (event) => {
        noteTouch()
        if (!gestureRef.current || gestureRef.current.id !== id) return
        finishGesture(event)
      },
      onTouchCancel: () => {
        noteTouch()
        if (gestureRef.current && gestureRef.current.id === id) gestureRef.current = null
      },
      onClick: (event) => {
        const suppressed = suppressClickRef.current
        if (suppressed && suppressed.id === id && Date.now() - suppressed.at < 700) {
          suppressClickRef.current = null
          return
        }
        if (ghostMouse()) return
        openForEvent(event)
      },
    }
  }

  return { tip, show, move, hide, bind }
}

/** 浮层内的标题/日期行。 */
function chartTooltipHeader(text) {
  return React.createElement('div', {
    key: 'chart-tooltip-header',
    style: {
      fontWeight: 650,
      marginBottom: '5px',
      color: 'var(--dsw-alias-label-primary)',
      overflowWrap: 'anywhere',
    },
  }, text)
}

/**
 * 浮层内的一行：可选图例色点 + 可换行标签 + 右侧等宽数字。
 * @param {string} label
 * @param {string|number} value
 * @param {{color?:string,bold?:boolean,ariaLabel?:string,title?:string,indent?:boolean}} [options]
 */
function chartTooltipRow(label, value, options = {}) {
  return React.createElement('div', {
    key: options.key !== undefined ? options.key : String(label),
    ...(options.ariaLabel !== undefined ? { 'aria-label': options.ariaLabel } : {}),
    ...(options.title !== undefined ? { title: options.title } : {}),
    style: {
      display: 'flex',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: '14px',
      padding: '1px 0',
      paddingInlineStart: options.indent === true ? '10px' : undefined,
      fontWeight: options.bold === true ? 700 : 550,
    },
  },
    React.createElement('span', {
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        minWidth: 0,
        overflowWrap: 'anywhere',
        color: 'var(--dsw-alias-label-secondary)',
      },
    },
      options.color
        ? React.createElement('span', {
            'aria-hidden': 'true',
            style: { width: '7px', height: '7px', flex: 'none', ...fullRound('50%'), background: options.color },
          })
        : null,
      label),
    React.createElement('span', {
      style: {
        flex: 'none',
        whiteSpace: 'nowrap',
        fontVariantNumeric: 'tabular-nums',
        fontWeight: options.bold === true ? 700 : 600,
      },
    }, value))
}

/**
 * 受控图表浮层：测量自身实际尺寸后按视口选择方向并夹取；窗口缩放时重测。
 * 仅当 tip.testId 与 testId 一致（或未传 testId）时渲染，便于各卡片各挂一个节点。
 */
function ChartTooltip({ tip, testId, children, style }) {
  const [measured, setMeasured] = React.useState({ key: null, width: 0, height: 0 })
  const measuredRef = React.useRef(null)
  const ref = React.useRef(null)
  const tipKey = tip ? `${tip.testId || ''}:${tip.id || ''}` : null
  const estimate = tip && tip.estimate && typeof tip.estimate === 'object' ? tip.estimate : null
  const fallbackWidth = estimate && Number.isFinite(estimate.width) && estimate.width > 0 ? estimate.width : CHART_TOOLTIP_FALLBACK_WIDTH
  const fallbackHeight = estimate && Number.isFinite(estimate.height) && estimate.height > 0 ? estimate.height : CHART_TOOLTIP_FALLBACK_HEIGHT
  const size = measured.key === tipKey && measured.width > 0
    ? { width: measured.width, height: measured.height }
    : { width: fallbackWidth, height: fallbackHeight }

  React.useEffect(() => {
    if (!tip) return undefined
    let cancelled = false
    const measure = () => {
      if (cancelled) return
      const node = ref.current
      let width = 0
      let height = 0
      if (node && typeof node.getBoundingClientRect === 'function') {
        try {
          const rect = node.getBoundingClientRect()
          width = Number(rect && rect.width) || 0
          height = Number(rect && rect.height) || 0
        } catch (_) {}
      }
      if (!(width > 0)) width = fallbackWidth
      if (!(height > 0)) height = fallbackHeight
      const key = `${tip.testId || ''}:${tip.id || ''}`
      const previous = measuredRef.current
      if (previous && previous.key === key && previous.width === width && previous.height === height) return
      const next = { key, width, height }
      measuredRef.current = next
      setMeasured(next)
    }
    measure()
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', measure)
      return () => {
        cancelled = true
        window.removeEventListener('resize', measure)
      }
    }
    return () => { cancelled = true }
  }, [tip, children])

  if (!tip) return null
  if (testId !== undefined && tip.testId !== testId) return null
  const position = chartTooltipPosition({ x: tip.x, y: tip.y }, size, chartTooltipViewport())
  return React.createElement('div', {
    'data-testid': tip.testId || testId || 'chart-tooltip',
    role: 'tooltip',
    'data-horizontal': position.horizontal,
    'data-vertical': position.vertical,
    ref,
    style: {
      position: 'fixed',
      left: `${position.left}px`,
      top: `${position.top}px`,
      zIndex: 1000,
      pointerEvents: 'none',
      padding: '8px 10px',
      borderRadius: '8px',
      background: 'var(--dsw-alias-bg-overlay)',
      color: 'var(--dsw-alias-label-primary)',
      border: '1px solid var(--dsw-alias-border-l2)',
      boxShadow: '0 4px 12px rgba(0,0,0,0.2)',
      fontSize: '12px',
      fontWeight: 600,
      lineHeight: 1.45,
      whiteSpace: 'pre-line',
      textAlign: 'left',
      maxWidth: 'min(320px, calc(100vw - 16px))',
      overflowWrap: 'anywhere',
      wordBreak: 'break-word',
      fontVariantNumeric: 'tabular-nums',
      boxSizing: 'border-box',
      ...(style || {}),
    },
  }, children)
}

/**
 * Git 年度活跃摘要的连续天数计算（纯函数，按已有每日记录与选中仓库聚合后的日计数）。
 * @param {Array<{key:string,count:number}>} entries 所选年按日期升序（当前年只到今日）
 * @param {{currentYear?:boolean}} [options]
 * @returns {{streak:number,longest:number,activeDays:number,maxDay:number}}
 */
function computeGitStreak(entries, options = {}) {
  const counts = (Array.isArray(entries) ? entries : []).map((entry) => Math.max(0, Number(entry && entry.count) || 0))
  let longest = 0
  let running = 0
  let activeDays = 0
  let maxDay = 0
  for (const count of counts) {
    if (count > 0) {
      running += 1
      activeDays += 1
      if (running > longest) longest = running
      if (count > maxDay) maxDay = count
    } else {
      running = 0
    }
  }
  let streak = 0
  if (counts.length > 0) {
    let index = counts.length - 1
    // 当前年：今天尚无提交时从昨天回溯（今天已提交则从今天开始）；历史年固定从年末回溯。
    if (options.currentYear === true && counts[index] <= 0) index -= 1
    for (let i = index; i >= 0 && counts[i] > 0; i -= 1) streak += 1
  }
  return { streak, longest, activeDays, maxDay }
}
