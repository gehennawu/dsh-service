// 客户端半分片：Svc 视觉基元（v0.39 建立，P1/P2 改为类驱动并收敛 Switch / ConfirmModal）——
// 按钮/开关/确认弹层/徽标/展示面样式单一事实源。
// 纯函数与轻量 React 基元（仅依赖 client.js 工厂作用域的 React 与 fullRound），下沉工厂作用域：
// apply 与其余分片直接引用，不占接口面。分片不是模块——按 scripts/client-source.mjs 清单拼接。
// variant 语义（安全教义对齐）：dangerGhost 危险描边 = 破坏动作初次出现；danger 危险实底 =
// 仅最终确认；brandGhost 浅底品牌色 = 非破坏主操作；primary 品牌实底 = 唯一主操作。
      // ── Svc 视觉基元：类驱动按钮 + 统一开关 + 确认弹层 + 展示面/卡片 ────
      const SVC_BTN_CLASS = 'dshsvc-btn'
      const svcButtonClass = (variant, size) => {
        const mod = typeof variant === 'string' && variant !== '' ? ' ' + SVC_BTN_CLASS + '--' + variant : ''
        const sizeMod = size === 'sm' || size === 'xs' ? ' ' + SVC_BTN_CLASS + '--' + size : ''
        return SVC_BTN_CLASS + mod + sizeMod
      }
      // 按钮内联样式助手（model-config / sessions 及隔离单测使用）；新 UI 优先走 svcButtonClass。
      const SVC_BTN_BASE = { minHeight: 'var(--dsh-svc-control-h, 36px)', padding: '6px 14px', borderRadius: 'var(--dsh-svc-radius-control)', border: '1px solid transparent', cursor: 'pointer', fontSize: '13px', fontWeight: 550, transition: 'border-color 120ms ease, color 120ms ease, background 120ms ease', lineHeight: '20px' }
      const svcButtonStyle = (variant) => {
        if (variant === 'primary') return { ...SVC_BTN_BASE, background: 'var(--dsh-svc-brand)', borderColor: 'var(--dsh-svc-brand)', color: 'var(--dsh-svc-brand-text)' }
        if (variant === 'danger') return { ...SVC_BTN_BASE, background: 'var(--dsh-svc-danger)', borderColor: 'var(--dsh-svc-danger)', color: '#ffffff' }
        if (variant === 'dangerGhost') return { ...SVC_BTN_BASE, background: 'transparent', color: 'var(--dsh-svc-danger)', borderColor: 'var(--dsh-svc-danger)' }
        if (variant === 'brandGhost') return { ...SVC_BTN_BASE, background: 'color-mix(in srgb,var(--dsh-svc-brand) 10%,transparent)', color: 'var(--dsh-svc-brand)' }
        if (variant === 'ghost') return { ...SVC_BTN_BASE, background: 'transparent', color: 'var(--dsh-svc-text)' }
        return { ...SVC_BTN_BASE, background: 'color-mix(in srgb,var(--dsh-svc-text) 7%,transparent)', color: 'var(--dsh-svc-text)' }
      }
      const svcRowActionStyle = (overrides) => Object.assign({}, SVC_BTN_BASE, { background: 'transparent', color: 'var(--dsh-svc-text)', minHeight: '28px', padding: '4px 10px', fontSize: '12px', borderRadius: 'var(--dsh-svc-radius-control)' }, overrides)
      // 统一开关基元（34×20px，999px 全圆胶囊 + 16px 圆珠，开启绿底、关闭浅底，支持 armed 警告态）。
      function SvcSwitch({
        checked,
        disabled,
        armed = false,
        testId,
        id,
        ariaLabel,
        ariaDescribedBy,
        ariaDescription,
        ariaDisabled,
        ariaCheckedBoolean = false,
        title,
        onClick,
        onMouseEnter,
        onMouseMove,
        onMouseLeave,
        onFocus,
        onBlur,
        onKeyDown,
      }) {
        const on = checked === true
        const isDisabled = disabled === true || ariaDisabled === 'true'
        const trackColor = armed
          ? 'transparent'
          : on
            ? 'var(--dsw-alias-state-success-primary)'
            : 'var(--dsw-alias-bg-layer-2)'
        const borderColor = armed
          ? 'var(--dsw-alias-state-warn-primary)'
          : on
            ? 'var(--dsw-alias-state-success-primary)'
            : 'var(--dsw-alias-border-l2)'
        const thumbColor = armed
          ? 'var(--dsw-alias-state-warn-primary)'
          : on
            ? '#fff'
            : 'var(--dsw-alias-label-tertiary)'
        return React.createElement('button', {
          type: 'button',
          role: 'switch',
          className: 'dshsvc-switch',
          ...(id !== undefined ? { id } : {}),
          ...(testId !== undefined ? { 'data-testid': testId } : {}),
          'aria-checked': ariaCheckedBoolean === true ? on : String(on),
          ...(ariaLabel !== undefined ? { 'aria-label': ariaLabel } : {}),
          ...(ariaDescribedBy !== undefined ? { 'aria-describedby': ariaDescribedBy } : {}),
          ...(ariaDescription !== undefined ? { 'aria-description': ariaDescription } : {}),
          ...(ariaDisabled !== undefined ? { 'aria-disabled': ariaDisabled } : {}),
          ...(title !== undefined ? { title } : {}),
          ...(disabled !== undefined ? { disabled: disabled === true } : {}),
          onClick,
          ...(onMouseEnter !== undefined ? { onMouseEnter } : {}),
          ...(onMouseMove !== undefined ? { onMouseMove } : {}),
          ...(onMouseLeave !== undefined ? { onMouseLeave } : {}),
          ...(onFocus !== undefined ? { onFocus } : {}),
          ...(onBlur !== undefined ? { onBlur } : {}),
          ...(onKeyDown !== undefined ? { onKeyDown } : {}),
          style: {
            width: '34px',
            height: '20px',
            minWidth: 0,
            minHeight: 0,
            minInlineSize: 0,
            minBlockSize: 0,
            boxSizing: 'border-box',
            ...fullRound('999px'),
            padding: 0,
            flexShrink: 0,
            position: 'relative',
            border: '1px solid ' + borderColor,
            background: trackColor,
            cursor: isDisabled ? 'default' : 'pointer',
            opacity: isDisabled ? 0.5 : 1,
            lineHeight: 0,
            transition: 'background var(--dsh-svc-dur-fast, 120ms) ease, border-color var(--dsh-svc-dur-fast, 120ms) ease',
          },
        }, React.createElement('span', {
          'aria-hidden': 'true',
          style: {
            position: 'absolute',
            top: '1px',
            left: on && !armed ? '15px' : '1px',
            width: '16px',
            height: '16px',
            ...fullRound('50%'),
            background: thumbColor,
            transition: 'left var(--dsh-svc-dur-fast, 120ms) ease',
          },
        }))
      }
      // 统一破坏性确认弹层基元：role="dialog" + aria-modal + aria-labelledby + Escape/遮罩取消 + 统一页脚动作。
      function SvcConfirmModal({
        testId,
        titleId,
        title,
        body,
        children,
        error,
        cancelTestId,
        cancelLabel,
        confirmTestId,
        confirmLabel,
        confirmVariant = 'danger',
        confirmDisabled = false,
        busy = false,
        onCancel,
        onConfirm,
        dialogRef,
        maxWidth = 480,
      }) {
        React.useEffect(() => {
          if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
          const onKeyDown = (event) => {
            if (event.key === 'Escape' && !busy && typeof onCancel === 'function') {
              event.preventDefault?.()
              onCancel()
            }
          }
          document.addEventListener('keydown', onKeyDown)
          return () => document.removeEventListener('keydown', onKeyDown)
        }, [busy, onCancel])
        return React.createElement('div', {
          'data-testid': testId,
          ...(dialogRef !== undefined ? { ref: dialogRef } : {}),
          role: 'dialog',
          'aria-modal': true,
          'aria-labelledby': titleId,
          className: 'dshsvc-modal-backdrop',
          onClick: (event) => { if (!busy && event.target === event.currentTarget && typeof onCancel === 'function') onCancel() },
          style: { position: 'fixed', inset: 0, zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.45)' },
        },
          React.createElement('div', {
            className: 'dshsvc-modal-dialog',
            style: { width: `min(${maxWidth}px, calc(100vw - 32px))`, maxHeight: '85vh', overflowY: 'auto', overflowWrap: 'anywhere', background: 'var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2))', color: 'var(--dsw-alias-label-primary)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsh-svc-radius-panel, 16px)', padding: '18px 20px', boxShadow: '0 12px 40px rgba(0,0,0,0.25)' },
          },
            React.createElement('h3', { id: titleId, style: { margin: '0 0 8px', fontSize: '15px', fontWeight: 700, lineHeight: 1.4, color: 'var(--dsw-alias-label-primary)' } }, title),
            body !== undefined && body !== null && body !== ''
              ? React.createElement('p', { style: { fontSize: '13px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5, margin: '0 0 10px' } }, body)
              : null,
            children,
            error !== undefined && error !== null && error !== ''
              ? React.createElement('p', { role: 'alert', style: { fontSize: '12px', lineHeight: 1.5, margin: '6px 0 0', color: 'var(--dsw-alias-state-error-primary)' } }, error)
              : null,
            React.createElement('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '14px', flexWrap: 'wrap' } },
              React.createElement('button', { type: 'button', 'data-testid': cancelTestId, className: svcButtonClass('ghost', 'sm'), disabled: busy, onClick: onCancel }, cancelLabel),
              React.createElement('button', { type: 'button', 'data-testid': confirmTestId, className: svcButtonClass(confirmVariant, 'sm'), 'data-variant': confirmVariant, disabled: busy || confirmDisabled, onClick: onConfirm }, confirmLabel))))
      }
      // v0.39 徽标工厂：状态/标签统一无边框软底 pill 语言（10px 字 + 语义淡色底 + 清晰可读文字；success 不用绿字避免浅/深主题低对比）。
      const svcBadgeBase = {
        fontFamily: 'inherit',
        fontSize: '12px',
        fontWeight: 500,
        lineHeight: '18px',
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
      }
      const svcBadgeStyle = (tone, extra) => Object.assign({
        ...svcBadgeBase,
        display: 'inline-flex',
        alignItems: 'center',
        flex: 'none',
        padding: '1px 7px',
        ...fullRound(999),
        ...({
          success: { background: 'rgba(16,185,129,0.14)', color: 'var(--dsh-svc-text)' },
          warning: { background: 'rgba(198,128,0,0.14)', color: 'var(--dsh-svc-warning)' },
          danger: { background: 'rgba(220,38,38,0.12)', color: 'var(--dsh-svc-danger)' },
          info: { background: 'rgba(59,130,246,0.14)', color: 'var(--dsh-svc-info)' },
          neutral: { background: 'var(--dsh-svc-page-bg)', color: 'var(--dsh-svc-text-muted)' },
        }[tone] || {}),
      }, extra)
      const svcVersionBadgeStyle = () => ({
        ...svcBadgeBase,
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsh-svc-raised-bg)',
        border: 0,
        borderRadius: '6px',
        padding: '2px 8px',
      })
      // 展示面（只读信息容器）：页面级浅底 + 细边框，与操作卡片区分。
      const svcSurfaceStyle = (extra) => Object.assign({ background: 'var(--dsh-svc-surface-bg)', color: 'var(--dsh-svc-text)', border: '1px solid var(--dsh-svc-border)', borderRadius: 'var(--dsh-svc-radius-control)', padding: '10px' }, extra)
      // 页面级「区块卡」容器：统一纵向节奏与首块起点。
      const svcCardStyle = (extra) => Object.assign({ padding: '4px 0 14px', marginBottom: '12px', color: 'var(--dsw-alias-label-primary)' }, extra)

      // 实测宽度钩子：container-type 会把节点变成 fixed 后代（图表提示框、帮助浮层）的包含块，
      // 所以凡内部有 fixed 浮层的容器，宽窄切换一律由实测宽度驱动属性选择器，不声明容器查询。
      // 回调 ref 在每次节点挂载时重新观测、卸载时断开：节点重建后观察器不会仍挂在旧节点上。
      // 只用 useState / useEffect / useRef，与测试渲染器支持的 Hook 面一致。
      function useElementWidth() {
        const [width, setWidth] = React.useState(0)
        const latest = React.useRef(0)
        const observer = React.useRef(null)
        const attach = React.useRef(null)
        if (attach.current === null) {
          attach.current = (node) => {
            if (observer.current !== null) { observer.current.disconnect(); observer.current = null }
            if (!node) return
            const measure = () => {
              const next = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect().width : 0
              if (next === latest.current) return
              latest.current = next
              setWidth(next)
            }
            measure()
            if (typeof ResizeObserver === 'function' && typeof node.getBoundingClientRect === 'function') {
              observer.current = new ResizeObserver(measure)
              observer.current.observe(node)
            }
          }
        }
        React.useEffect(() => () => {
          if (observer.current !== null) { observer.current.disconnect(); observer.current = null }
        }, [])
        return [attach.current, width]
      }

      // ── 类驱动控件原语 CSS：矩形几何沿用插件令牌（8px 圆角 / 36·28·22 三档），交互态取自 DSH 语义令牌 ──
      // 类名全部带 dshsvc- 专属前缀，不限定在 [data-dshsvc-root] 内，保证官方 ShellModal portal 与全屏恢复层同样命中。
      const SVC_PRIMITIVE_CSS = [
        '.dshsvc-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;box-sizing:border-box;min-height:var(--dsh-svc-control-h,36px);padding:6px 14px;border:1px solid transparent;border-radius:var(--dsh-svc-radius-control,8px);cursor:pointer;font:inherit;font-size:13px;font-weight:550;line-height:20px;color:var(--dsh-svc-text);background:var(--dsh-svc-content-bg);transition:border-color var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease,background var(--dsh-svc-dur-fast,120ms) ease,transform var(--dsh-svc-dur-fast,120ms) ease}',
        '[data-dshsvc-root] :is(button,summary,a,select,input):focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsh-svc-brand));outline-offset:2px}',
        '@media(pointer:coarse){[role=dialog] .dshsvc-btn:not([role=switch]),[data-dshsvc-root] :is(.dshsvc-btn,button[data-testid^=nav-order-],button[data-testid^=usage-model-scope-],button[data-testid=sessions-overview-toggle]):not([role=switch]){min-block-size:44px;min-inline-size:44px}}',
        '.dshsvc-btn:disabled{cursor:not-allowed;opacity:.45}',
        // 触感按压：只动 transform（硬件合成），减少动态效果时由全局规则把过渡时长归零。
        '.dshsvc-btn:active:not(:disabled){transform:translateY(1px)}',
        // 文字链：行内低强调动作（查看/导出）——透明底、次级文字色，悬停才浮出底色与品牌色；--accent 标出每行的主动作。
        '.dshsvc-btn--link{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary);padding-inline:8px}',
        '.dshsvc-btn--link:hover:not(:disabled){color:var(--dsh-svc-brand);background:var(--dsw-alias-interactive-bg-hover,var(--dsh-svc-surface-bg))}',
        '.dshsvc-btn--link:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active,var(--dsh-svc-page-bg))}',
        // 图标危险动作（删除 / 清除）：红色线稿，悬停才浮出淡红底；不在菜单里藏成文字项。
        // 注意不能复用 --danger（那是危险实底 / 最终确认语义），否则会把图标按钮涂成红块。
        '.dshsvc-btn--dangerLink{color:var(--dsh-svc-danger)}',
        '.dshsvc-btn--dangerLink:hover:not(:disabled){background:rgba(220,38,38,.12);background:color-mix(in srgb,var(--dsh-svc-danger) 12%,transparent);color:var(--dsh-svc-danger)}',
        '.dshsvc-btn--accent{color:var(--dsh-svc-brand);font-weight:600}',
        // 展开态的图标钮（行内「更多」）：aria-expanded=true 时保留浮起底色，替代原先写死的内联背景。
        '.dshsvc-btn--quiet[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,var(--dsh-svc-surface-bg));color:var(--dsw-alias-label-primary)}',
        // 分段控件（单选语义）：轨道 = 内容底 + 描边；选中段沿用子标签的品牌色调语言；焦点环内缩不越出轨道。
        '.dshsvc-seg{display:inline-flex;align-items:stretch;gap:2px;padding:3px;border:1px solid var(--dsh-svc-border-strong);border-radius:var(--dsh-svc-radius-control,8px);background:var(--dsh-svc-content-bg);box-sizing:border-box}',
        '.dshsvc-seg>.dshsvc-btn{min-height:28px;padding:3px 12px;border-color:transparent;border-radius:6px;background:transparent;color:var(--dsh-svc-text-muted);font-weight:500}',
        '.dshsvc-seg>.dshsvc-btn:hover:not(:disabled):not([aria-checked="true"]){background:var(--dsw-alias-interactive-bg-hover,var(--dsh-svc-surface-bg));color:var(--dsh-svc-text)}',
        '.dshsvc-seg>.dshsvc-btn[aria-checked="true"]{background:color-mix(in srgb,var(--dsh-svc-brand) 14%,transparent);color:var(--dsh-svc-brand);font-weight:650}',
        '.dshsvc-seg>.dshsvc-btn:focus-visible{outline-offset:-2px}',
        '.dshsvc-btn--sm{min-height:28px;padding:4px 10px;font-size:12px;line-height:18px}',
        '.dshsvc-btn--xs{min-height:22px;padding:1px 8px;font-size:11px;line-height:16px;gap:4px}',
        '.dshsvc-btn--primary{background:var(--dsh-svc-brand);border-color:var(--dsh-svc-brand);color:var(--dsh-svc-brand-text)}',
        '.dshsvc-btn--primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsh-svc-brand));opacity:.92}',
        '.dshsvc-btn--ghost{background:transparent;color:var(--dsh-svc-text)}',
        '.dshsvc-btn--ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsh-svc-surface-bg))}',
        '.dshsvc-btn--ghost:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active,var(--dsh-svc-page-bg))}',
        '.dshsvc-btn--outline,.dshsvc-btn--neutral{background:color-mix(in srgb,var(--dsh-svc-text) 7%,transparent);color:var(--dsh-svc-text)}',
        '.dshsvc-btn--outline:hover:not(:disabled),.dshsvc-btn--neutral:hover:not(:disabled){background:color-mix(in srgb,var(--dsh-svc-text) 13%,transparent)}',
        '.dshsvc-btn--brandGhost{background:color-mix(in srgb,var(--dsh-svc-brand) 10%,transparent);color:var(--dsh-svc-brand)}',
        '.dshsvc-btn--brandGhost:hover:not(:disabled){background:color-mix(in srgb,var(--dsh-svc-brand) 16%,transparent)}',
        '.dshsvc-btn--danger{background:var(--dsh-svc-danger);border-color:var(--dsh-svc-danger);color:#ffffff}',
        '.dshsvc-btn--danger:hover:not(:disabled){background:var(--dsw-alias-state-error-primary,var(--dsh-svc-danger));opacity:.92}',
        '.dshsvc-btn--dangerGhost{background:transparent;border-color:var(--dsh-svc-danger);color:var(--dsh-svc-danger)}',
        '.dshsvc-btn--dangerGhost:hover:not(:disabled){background:rgba(220,38,38,.12);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,var(--dsh-svc-danger)) 12%,transparent)}',
        '.dshsvc-btn--row{background:transparent;color:var(--dsh-svc-text);min-height:28px;padding:4px 10px;font-size:12px;line-height:18px}',
        '.dshsvc-btn--row:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsh-svc-surface-bg))}',
        '.dshsvc-btn--row:active:not(:disabled){background:var(--dsw-alias-interactive-bg-active,var(--dsh-svc-page-bg))}',
        '.dshsvc-btn--segment[aria-pressed="true"]{background:var(--dsh-svc-tab-active-bg);border-color:var(--dsh-svc-tab-active-bg);color:var(--dsh-svc-tab-active-text);font-weight:650}',
        '.dshsvc-btn--segment[aria-pressed="false"]{background:transparent;color:var(--dsh-svc-text)}',
        '.dshsvc-btn--segment[aria-pressed="false"]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsh-svc-surface-bg))}',
        '.dshsvc-btn--quiet{border-color:transparent;background:transparent;color:var(--dsw-alias-label-tertiary)}',
        '.dshsvc-btn--quiet:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsh-svc-surface-bg))}',
        '.dshsvc-switch:hover:not(:disabled):not([aria-disabled="true"]){filter:brightness(.96)}',
        '.dshsvc-switch:disabled,.dshsvc-switch[aria-disabled="true"]{cursor:not-allowed}',
      ].join('')

      // 高频面板共享样式常量（冻结单例）：避免主面板与各子页每次 render 重复分配同一批基础 style 对象。
      const SVC_HINT_STYLE = Object.freeze({ color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px', lineHeight: 1.5 })
      const SVC_SECTION_TITLE_STYLE = Object.freeze({ fontSize: '16px', fontWeight: 600, margin: '0 0 12px', color: 'var(--dsw-alias-label-primary)' })
      const SVC_ROW_STYLE = Object.freeze({ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '12px', flexWrap: 'wrap' })
      const SVC_TOGGLE_STYLE = Object.freeze({ minHeight: 'var(--dsh-svc-control-h, 36px)', fontSize: '13px', lineHeight: '20px', cursor: 'pointer', background: 'transparent', color: 'var(--dsw-alias-label-primary)', border: 0, borderTop: '1px solid var(--dsw-alias-border-l1)', borderRadius: 0, padding: '10px 2px', width: '100%', textAlign: 'left', fontWeight: 600 })
      const SVC_CARD_STYLE = Object.freeze(svcCardStyle())
      const SVC_SURFACE_STYLE = Object.freeze(svcSurfaceStyle())
      const SVC_INLINE_TAB_STYLE = Object.freeze({ background: 'transparent', color: 'var(--dsw-alias-label-secondary)', border: 0, borderBottom: '2px solid transparent', padding: '8px 10px', cursor: 'pointer', fontSize: '13px', fontWeight: 550, transition: 'color 120ms, border-color 120ms' })
      const SVC_INLINE_TAB_ACTIVE_STYLE = Object.freeze({ color: 'var(--dsw-alias-brand-primary)', borderBottom: '2px solid var(--dsw-alias-brand-primary)', fontWeight: 700 })
      const SVC_COMPACT_TAB_STYLE = Object.freeze(Object.assign({}, SVC_INLINE_TAB_STYLE, { padding: '3px 6px', fontSize: '11px' }))
