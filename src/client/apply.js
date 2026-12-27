    // 额度页「设置每日模型量」入口（油表分母编辑器）的展示开关。
    // 2026-10-18 用户要求暂时下线：先按默认分母观察几天，确认油表口径无误后再恢复。
    // **恢复 = 改 true**；宿主侧 RPC `quota-realm-caps`、配置区块 `realmCaps` 与快照下发
    // 全部保留不动，所以恢复时只需翻这一个开关（无数据迁移、无宿主改动）。
    const QUOTA_REALM_CAP_EDITOR_VISIBLE = false

    const heatColors = ['#eff2f5', '#aceebb', '#4ac26b', '#2da44e', '#116329'].map(
      (color, level) => `var(--dsh-svc-git-${level}, ${color})`)
    const heatBorder = 'inset 0 0 0 1px rgba(27,31,36,0.06)'
    const activityLevel = (value, peak) => {
      if (value <= 0 || peak <= 0) return 0
      const r = value / peak
      return r <= 0.1 ? 1 : r <= 0.25 ? 2 : r <= 0.5 ? 3 : 4
    }

    // 组合脚本加载失败时插件可能先于计时器服务激活。每次调度重新探测，
    // 缺席时保留 timeout 的回调、等待两种签名，并随插件卸载回收。
    function createServiceTimer(ctx) {
      const pending = new Set()
      let disposed = false
      ctx.effect(() => () => {
        disposed = true
        for (const cancel of pending) cancel()
      }, 'dsh-service browser timers')
      return { timeout(callback, delay) {
        const waiting = typeof callback === 'number'
        if (disposed) return waiting ? Promise.reject(new Error('timer disposed')) : () => {}
        const timer = ctx.get('std:timer') ?? ctx.get('timer')
        if (typeof timer?.timeout === 'function') return waiting ? timer.timeout(callback) : timer.timeout(callback, delay)
        const schedule = (run, ms, reject) => {
          const handle = setTimeout(() => {
            pending.delete(cancel)
            run()
          }, ms)
          const cancel = () => {
            if (!pending.delete(cancel)) return
            clearTimeout(handle)
            reject?.(new Error('timer disposed'))
          }
          pending.add(cancel)
          return cancel
        }
        return waiting ? new Promise((resolve, reject) => schedule(resolve, callback, reject)) : schedule(callback, delay)
      } }
    }

    function apply(ctx) {
      const serviceTimer = createServiceTimer(ctx)
      const { useState, useEffect, useRef } = React
      // v1.4.x（白屏修复）：宿主对 ok:false 一律回 rpcErrorSchema 枚举对象
      // （{code,message,details}），真实外壳的严格校验放行对象后，消费方若把
      // res.error 直接当字符串用（mapSessionError 透传 → setClearError → React
      // children），React 会以 #31「object is not a valid React child」炸掉整个
      // 渲染树——插件设置节被外壳错误边界吞成白屏（「清除已删除记录」实测触发，
      // 宿主未重载新端点时 unknown-endpoint 即命中）。归一回字符串语义（error=message、
      // 恢复 details.detail）后全插件既有 `res.error` 字符串消费零改动。
      // 需要浏览器时区偏移的端点：宿主用「用户墙上时间」解释无时区的重置卡到期串
      // （纯日期 / datetime-local；容器多为 UTC，两边各算一套会让卡在界面上「已过期」
      // 却仍被宿主判为未过期，既不自动移除也继续提示）。只在这几个端点上附带，
      // 不给其余请求的载荷平白加字段——偏移是少数端点的真需求，不是全局协议。
      const TZ_AWARE_ENDPOINTS = new Set(['quota', 'quota-reset-card', 'health'])
      const rpcCall = (endpoint, payload, signal) => {
        const base = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
        const withOffset = TZ_AWARE_ENDPOINTS.has(endpoint) && base.timezoneOffsetMinutes === undefined
          ? { ...base, timezoneOffsetMinutes: new Date().getTimezoneOffset() }
          : base
        const request = TZ_AWARE_ENDPOINTS.has(endpoint)
          ? { ...withOffset, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
          : withOffset
        // datetime-local 必须在浏览器按目标日期解析；当前偏移不能代表跨夏令时的到期日。
        if (endpoint === 'quota-reset-card' && typeof request.expiresAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/.test(request.expiresAt)) {
          const at = new Date(request.expiresAt)
          if (Number.isFinite(at.getTime())) request.expiresAt = at.toISOString()
        }
        return Promise.resolve(ctx.connection.rpc.call('/dsh-service', endpoint, request, signal)).then(normalizeRpcResult)
      }


      // 设置页导航图标样式（两代宿主共用一份生成器）：
      //  · 官方槽可用时（0.2.2-alpha.3+）：行上有 data-dshsvc-official-icon，CSS 全不参与；
      //  · 老宿主 / 官方槽未渲染：按 `:not([data-dshsvc-official-icon])` 走回退——藏官方图标
      //    （直子形态 + alpha.3 的 navIcon 包裹层形态各一条），再用 mask 画自家图标。
      const NAV_ICON_ROWS = [
        ['data-dsh-service-nav', NAV_ICON_BODY_SERVICE],
        ['data-dsh-service-quota-nav', NAV_ICON_BODY_QUOTA],
        ['data-dsh-service-models-nav', NAV_ICON_BODY_MODELS],
        ['data-dsh-service-sessions-nav', NAV_ICON_BODY_SESSIONS],
        ['data-dsh-service-restart-nav', NAV_ICON_BODY_RESTART],
      ]
      const navIconFallback = (attr) => '[' + attr + ']:not([data-dshsvc-official-icon])'
      const navIconStyleRules = [
        NAV_ICON_ROWS.map(([attr]) => navIconFallback(attr) + '>svg:first-child').join(',') + '{display:none}',
        NAV_ICON_ROWS.map(([attr]) => navIconFallback(attr) + ' [class*="navIcon"]').join(',') + '{display:none}',
        NAV_ICON_ROWS.map(([attr]) => navIconFallback(attr) + '::before').join(',') + "{content:'';flex:none;width:16px;height:16px;background:currentColor}",
        ...NAV_ICON_ROWS.map(([attr, body]) => navIconFallback(attr) + '::before{' + navIconMask(body) + '}'),
      ]
      let svcStyle
      if (typeof document !== 'undefined' && document.head) {
        svcStyle = document.createElement('style')
        // 归属标记：0.1.6-alpha.2 起客户端加载器按 style[data-plugin] 精确移除（removeOwnedStyles），
        // 未标记的标签会被 claimStyles 收归「当前物化的插件」——归属就取决于物化时机。
        // 本插件四处注入统一显式声明，不依赖该时序假设。
        svcStyle.dataset.plugin = '@gehennawu/dsh-service'
        svcStyle.dataset.pluginCss = '@gehennawu/dsh-service/theme-tokens.css'
        svcStyle.textContent = [
          // ── 统一视觉语言令牌（v0.39）：--dsh-svc-* 单一事实源──
          // 铁律一：恒为 var(--dsw-alias-*, <兜底>)，暗色块只换兜底叶值，不覆盖别名解析。
          // 铁律二：主题相关令牌（含别名链）一律声明在 body 而非 :root——var() 在声明元素上求值，
          // :root 上声明会先于 body[data-ds-dark-theme] 定格，暗色覆盖永远赶不上（真机实证）。
          'body{--dsh-svc-page-bg:#f4f5f7;--dsh-svc-content-bg:#eff1f5;--dsh-svc-raised-bg:#eff1f5;--dsh-svc-text:#16191f;--dsh-svc-text-muted:#434b57;--dsh-svc-border:#d4d9e2;--dsh-svc-brand:var(--dsw-alias-brand-primary,#2563eb);--dsh-svc-brand-text:var(--dsw-alias-label-primary-foreground,#ffffff);--dsh-svc-info:#2563eb;--dsh-svc-success:var(--dsw-alias-state-success-primary,#16a34a);--dsh-svc-warning:var(--dsw-alias-state-warn-primary,#d97706);--dsh-svc-danger:var(--dsw-alias-state-error-primary,#dc2626)}',
          // 卡片区域与浮起子卡采用统一双层中性灰：浅色 #e6e9ef（卡区/头）/#eff1f5（卡片体），深色 #25272d（浅炭灰卡区）/#2e3138（浮起灰子卡），
          // 不给页面整体铺底，仅按卡片自身背景呈现清晰层次。
          'body{--dsh-svc-card-bg:#e6e9ef}',
          // 加强边框只用于按钮描边：浅色深灰、深色亮灰。
          'body{--dsh-svc-border-strong:#b4bcc9}',
          'body[data-ds-dark-theme]{--dsh-svc-border-strong:#525866}',
          'body[data-ds-dark-theme]{--dsh-svc-card-bg:#25272d}',
          'body[data-ds-dark-theme]{--dsh-svc-page-bg:var(--dsw-alias-bg-layer-1,#17181c);--dsh-svc-content-bg:#2b2e35;--dsh-svc-raised-bg:#2e3138;--dsh-svc-text:#f2f4f8;--dsh-svc-text-muted:#c4cbd6;--dsh-svc-border:#3c414d;--dsh-svc-info:#7cb3ff}',
          // 品牌实底按钮（v0.42.2）：深色下跟随宿主 label-primary-foreground（官方暗色为近黑配近白底，彩色皮肤可为白字），缺席兜底 #111318。
          'body[data-ds-dark-theme]{--dsh-svc-brand-text:var(--dsw-alias-label-primary-foreground,#111318)}',
          // 几何与密度令牌（与主题无关，:root 即可）：间距 4/8/12/16/20/24/32；圆角 控件8/卡片12/面板16/胶囊999；控件高 紧凑32/默认36/主操作40。
          ':root{--dsh-svc-space-1:4px;--dsh-svc-space-2:8px;--dsh-svc-space-3:12px;--dsh-svc-space-4:16px;--dsh-svc-space-5:20px;--dsh-svc-space-6:24px;--dsh-svc-space-8:32px;--dsh-svc-radius-control:8px;--dsh-svc-radius-card:12px;--dsh-svc-radius-panel:16px;--dsh-svc-radius-pill:999px;--dsh-svc-control-h:36px;--dsh-svc-control-h-compact:32px;--dsh-svc-control-h-primary:40px;--dsh-svc-content-max:1240px;--dsh-svc-dur-fast:120ms;--dsh-svc-dur-view:170ms;--dsh-svc-font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}',
          // 兼容别名：展示面底=卡片底；分段条激活块=文字反色块（铁律二同样适用，暗色只改叶值）。
          'body{--dsh-svc-surface-bg:var(--dsh-svc-card-bg);--dsh-svc-tab-active-bg:var(--dsh-svc-text);--dsh-svc-tab-active-danger:var(--dsh-svc-text);--dsh-svc-tab-active-text:#ffffff}',
          'body[data-ds-dark-theme]{--dsh-svc-tab-active-text:#111318}',
          // 设置页导航行图标：官方 slot 可用时由外壳渲染我们注册的图标（行上带
          // data-dshsvc-official-icon，这些规则全部不参与）；否则退回「藏官方图标 +
          // mask 画自家图标」。两代外壳形态（直子 svg / alpha.3 的 navIcon 包裹层）都覆盖。
          ...navIconStyleRules,
          // 侧栏底部常驻「设置」入口（账号按钮上方）：几何对齐账号按钮——24px 图标位让
          // 两行文字左缘同列（6px padding + 24px 图标位 + 8px gap）；折叠成图标条时 36px 居中。
          '[data-dshsvc-settings-entry]{box-sizing:border-box;width:calc(100% + 4px);height:44px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;display:flex;align-items:center;gap:8px;padding:0 10px 0 6px;margin:0 -2px;cursor:pointer;overflow:hidden;flex:none;text-align:left}',
          '[data-dshsvc-settings-entry]:hover{background:var(--dsw-alias-interactive-bg-hover)}',
          '[data-dshsvc-settings-entry][data-collapsed="true"]{width:36px;height:36px;padding:0;margin:0;justify-content:center;gap:0}',
          '[data-dshsvc-settings-entry-icon]{width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;flex:none}',
          '[data-dshsvc-settings-entry-label]{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
          '.dshsvc-switch-row{transition:background var(--dsh-svc-dur-fast) ease}',
          '.dshsvc-switch-row:hover{background:var(--dsw-alias-interactive-bg-hover)}',
          // 窄面板主导航（v0.39）：≤640px 六页单行横滑——本插件自己的面板 UI，不挂 data-dshsvc-mobile。
          '@media (max-width:640px){',
          '[data-dshsvc-root] .dshsvc-tabs{flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch;padding:3px}',
          '[data-dshsvc-root] .dshsvc-tabs::-webkit-scrollbar{display:none}',
          '[data-dshsvc-root] .dshsvc-tab{padding:9px 13px;min-height:36px;box-sizing:border-box;font-size:13px;white-space:nowrap;flex:none}',
          '[data-dshsvc-root] .dshsvc-tab svg{flex:none}',
          '}',
          // 两行共享一套列（label / 版本号 / 「本次更新内容」/ 状态）：原先每行各自
          // space-between，label 宽窄不同（dsh-service 比 DSH 宽）就把版本号与入口按钮推成
          // 两行各自的位置——两行的入口按钮右缘对不齐。共享列后，两行的版本号与入口按钮
          // 天然同列，且与版本号长度无关：列宽取两行里最宽的那个版本号，长版本号只把整列
          // 一起推宽，不会让某一行错位。
          // 版本号右对齐（`justify-self:end`）：列宽按最长版本号取，短版本号（1.9.8 对
          // 0.1.7-rc.1）若左对齐会在它和入口按钮之间留出一段随长度变化的空隙。右对齐把
          // 这段余量挪到版本号**前面**（label 与版本号之间），版本号与入口按钮之间就只剩
          // 固定的列间距——两行的这段间距因此完全一致，且入口按钮位置不受影响（列宽与
          // 列间距都没变，按钮列不动）。
          // subgrid 是承重件：`display:contents` 让 identity 的三个子项直接落进行共享列，
          // 不新增包装层（DOM 结构不变，外点判定与结构断言照旧）。老引擎整块跳过，
          // 退回原有的 flex + space-between 行为（功能可用，仅不额外对齐）。
          '@supports (grid-template-columns:subgrid){',
          '[data-dshsvc-root] .dshsvc-version-surface{display:grid !important;grid-template-columns:max-content max-content max-content minmax(0,1fr);column-gap:16px}',
          '[data-dshsvc-root] .dshsvc-version-surface>*{grid-column:1/-1}',
          '[data-dshsvc-root] .dshsvc-version-row{display:grid !important;grid-template-columns:subgrid;justify-content:normal !important;align-items:center}',
          '[data-dshsvc-root] .dshsvc-version-identity{display:contents !important}',
          '[data-dshsvc-root] .dshsvc-version-identity>a,[data-dshsvc-root] .dshsvc-version-identity>code{margin-left:0 !important;justify-self:end}',
          '[data-dshsvc-root] .dshsvc-version-status{grid-column:4;justify-self:end}',
          '}',
          // 版本卡自身作为查询容器：窄设置面板与手机都按可用宽度排版，不依赖移动手势开关。
          // 窄容器两行：label+版本号+入口连排一块（identity 自己撑满整行）/ 状态行（status）。
          '[data-dshsvc-root] [data-testid="version-card"]{container-type:inline-size;container-name:dshsvc-version}',
          '@container dshsvc-version (max-width:480px){',
          // 窄卡放不下四列共享网格，必须逐条撤回上面 @supports 的 grid/contents——
          // subgrid 失去父网格会退化成单列堆叠，两行契约（identity 整行 + status 整行）就没了。
          '[data-dshsvc-root] .dshsvc-version-surface{display:block !important}',
          '[data-dshsvc-root] .dshsvc-version-row{display:flex !important;justify-content:space-between !important;gap:6px !important;padding:12px 2px !important}',
          // identity 保持 flex（勿改回 block）：block 下行内子项之间的 gap 失效，
          // label / 版本号 / 入口按钮会贴在一起（手机实拍「1.9.8」紧贴「本次更新内容」）。
          // flex + gap:8px 让三者之间恒有间隔；入口按钮 flex:none 不被压扁，放不下时
          // 整体折到下一行（版本号本身保持 nowrap，不被拆行）。
          '[data-dshsvc-root] .dshsvc-version-identity{flex-basis:100%;display:flex !important;flex-wrap:wrap;align-items:center;gap:8px}',
          // 窄容器同样要「两行同列」——只是用 flex 而非 subgrid 兑现：版本号 flex:1 吃掉
          // 本行剩余空间（余量落在 label 与版本号之间，与宽容器一致），文本右对齐使它紧贴
          // 入口按钮（间距恒为 gap:8px）；入口按钮 flex:none 后自然贴住行右缘，两行的
          // 行宽相同 → 两行的版本号右缘与入口按钮左右缘各自对齐。宽度不足需要折行时，
          // 版本号 min-width:0 先收缩、再整体折行，按钮的 margin-left:auto 保证它单独
          // 占一行时仍靠右（折行的行之间也对齐）。只给版本号与按钮加规则，label 维持
          // flex:none 靠左。
          '[data-dshsvc-root] .dshsvc-version-identity>a,[data-dshsvc-root] .dshsvc-version-identity>code{margin-left:0 !important;white-space:normal !important;overflow-wrap:anywhere;min-width:0;justify-self:auto !important;flex:1 1 auto;text-align:right}',
          '[data-dshsvc-root] .dshsvc-version-identity>button{flex:none;margin-left:auto}',
          '[data-dshsvc-root] .dshsvc-version-status{grid-column:auto !important;justify-self:stretch !important;flex-basis:100%;justify-content:flex-start !important}',
          '[data-dshsvc-root] .dshsvc-version-identity>a,[data-dshsvc-root] .dshsvc-version-identity>code{background:transparent !important;border-color:transparent !important;padding:0 !important}',
          '}',
          '[data-dshsvc-root] .dshsvc-version-row{transition:background var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-version-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.05))}',
          '[data-dshsvc-root] .dshsvc-version-identity>a{text-decoration:none}',
          '[data-dshsvc-root] .dshsvc-version-identity>a:is(:hover,:focus-visible){color:var(--dsh-svc-brand) !important;text-decoration:underline dotted;text-underline-offset:3px}',
          '[data-dshsvc-root] .dshsvc-version-changelog-btn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);min-height:28px;box-sizing:border-box;padding:3px 8px;border-radius:6px;font:inherit;font-size:12px;font-weight:500;line-height:18px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;white-space:nowrap;transition:background var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-version-changelog-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.10));color:var(--dsh-svc-brand)}',
          '[data-dshsvc-root] .dshsvc-version-changelog-btn[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.08));color:var(--dsh-svc-brand)}',
          '[data-dshsvc-root] .dshsvc-release-chip{display:inline-flex;align-items:center;gap:5px;font:inherit;font-size:12px;font-variant-numeric:tabular-nums;line-height:18px;padding:4px 9px;border-radius:9px;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;max-width:100%;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-release-chip:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsh-svc-raised-bg))}',
          '[data-dshsvc-root] .dshsvc-release-chip[aria-pressed="true"]{color:var(--dsw-alias-label-primary);border-color:currentColor;background:var(--dsw-alias-interactive-bg-hover,var(--dsh-svc-raised-bg))}',
          '@media (pointer:coarse){[data-dshsvc-root] .dshsvc-release-chip{min-height:36px}}',
          '[data-dshsvc-root] button.dshsvc-version-status-pill:is(:hover,:focus-visible,[aria-expanded="true"]){background:var(--dsw-alias-interactive-bg-hover) !important}',
          '[data-dshsvc-root] button.dshsvc-version-status-pill:is(:hover,:focus-visible)>span{text-decoration:underline dotted;text-underline-offset:3px}',
          '@media (pointer:coarse){[data-dshsvc-root] button.dshsvc-version-status-pill,[data-dshsvc-root] .dshsvc-version-changelog-btn{min-height:36px !important}}',
          '@media (prefers-reduced-motion:reduce){[data-dshsvc-root] :is(.dshsvc-version-status-pill,.dshsvc-version-changelog-btn) svg{transition:none !important}}',
          // 只约束头部，图表与热力图的 fixed 提示框仍相对视口定位。
          // 统计图提示使用视口定位；不能给其祖先加 inline-size containment。
          '[data-dshsvc-root] .dshsvc-statistics{display:flex;flex-wrap:wrap;align-items:stretch;gap:16px;min-width:0}',
          '[data-dshsvc-root] .dshsvc-statistics>div{flex:1 1 100%;min-width:0}',
          '[data-dshsvc-root] .dshsvc-statistics>[data-testid="usage-chart"]{flex:3 1 510px}',
          '[data-dshsvc-root] .dshsvc-statistics>.dshsvc-compare{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;flex:2 1 410px}',
          '[data-dshsvc-root] .dshsvc-compare>div{min-width:0;display:grid;grid-template-rows:auto repeat(6,1fr);align-items:center}',
          '[data-dshsvc-root] .dshsvc-compare [data-testid^="usage-summary-"]{flex-wrap:wrap;align-items:baseline;min-width:0;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-compare [data-testid^="usage-summary-"]>span:last-child{margin-inline-start:auto}',
          '[data-dshsvc-root] .dshsvc-model-ranking{container:dshsvc-ranking / inline-size}',
          '[data-dshsvc-root] .dshsvc-rank-columns{display:grid;align-items:center;grid-template-columns:minmax(170px,2.4fr) repeat(4,minmax(0,1fr)) repeat(3,minmax(0,.8fr));gap:10px;font-size:13px;text-align:end;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-rank-columns>span:first-child{text-align:start}',
          '[data-dshsvc-root] .dshsvc-rank-head{color:var(--dsh-svc-text-muted);padding:12px 2px;border-bottom:1px solid var(--dsh-svc-border)}',
          '[data-dshsvc-root] .dshsvc-rank-compact{display:none}',
          '@container dshsvc-ranking (max-width:799px){',
          '[data-dshsvc-root] .dshsvc-rank-columns{grid-template-columns:minmax(0,1fr) minmax(0,.65fr)}',
          '[data-dshsvc-root] .dshsvc-rank-columns>span:not(:first-child):not(:nth-child(5)){display:none}',
          '[data-dshsvc-root] .dshsvc-rank-compact{display:block;margin-top:4px;font-size:13px;color:var(--dsh-svc-text-muted);overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-rank-compact summary{cursor:pointer;min-height:36px;line-height:36px}',
          '}',
          '[data-dshsvc-root] [data-usage-focus]:focus-visible{outline:2px solid var(--dsh-svc-brand);outline-offset:-2px}',
          '[data-dshsvc-root] .dshsvc-usage-header{container-name:dshsvc-usage;container-type:inline-size}',
          '[data-dshsvc-root] .dshsvc-usage-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-inline-size:0;max-inline-size:100%;margin-inline-start:auto}',
          '[data-dshsvc-root] .dshsvc-usage-ranges{display:flex;gap:2px;flex-wrap:wrap;min-inline-size:0}',
          '[data-dshsvc-root] .dshsvc-usage-ranges>button,[data-dshsvc-root] .dshsvc-usage-refresh{white-space:nowrap}',
          // 顶部项目筛选容器：自身作为尺寸查询容器，窄屏（≤560px）折叠态单行横滑并将 +N 固定在右侧，避免数字标识落单或被挤到多行末尾；展开态全宽折行并将「收起」置于末行右端。
          '[data-dshsvc-root] .dshsvc-usage-projects{container-name:dshsvc-usage-projects;container-type:inline-size;min-inline-size:0}',
          '[data-dshsvc-root] .dshsvc-token-format{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;box-sizing:border-box;width:66px;min-height:24px;padding:1px 5px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;corner-shape:round;background:var(--dsh-svc-raised-bg);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;font-weight:550;font-variant-numeric:tabular-nums;cursor:pointer}',
          '[data-dshsvc-root] .dshsvc-token-format[data-compact="true"]{color:var(--dsh-svc-brand);background:color-mix(in srgb,var(--dsh-svc-brand) 8%,transparent)}',
          '[data-dshsvc-root] .dshsvc-token-format:hover{border-color:currentColor}',
          '@media (pointer:coarse){[data-dshsvc-root] .dshsvc-token-format{min-height:var(--dsh-svc-control-h,36px)}}',
          '[data-dshsvc-root] .dshsvc-usage-projects-row{display:flex;align-items:center;gap:8px;min-inline-size:0}',
          '[data-dshsvc-root] .dshsvc-usage-project-list{display:flex;flex-wrap:wrap;align-items:center;gap:4px 14px;flex:1 1 auto;min-inline-size:0}',
          '[data-dshsvc-root] .dshsvc-usage-project-tab{flex:none;white-space:nowrap;max-inline-size:220px;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box}',
          '[data-dshsvc-root] .dshsvc-usage-project-toggle{flex:none;align-self:flex-start;margin-block-start:6px;display:inline-flex;align-items:center;justify-content:center;padding:2px 8px;border-radius:999px;corner-shape:round;border:1px solid var(--dsw-alias-border-l1);background:var(--dsh-svc-raised-bg);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;font-weight:600;line-height:18px;font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap;box-sizing:border-box;transition:background var(--dsh-svc-dur-fast,120ms) ease,border-color var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-usage-project-toggle:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.10));border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-usage-projects-row[data-expanded="true"]{flex-wrap:wrap;gap:4px 14px}',
          '[data-dshsvc-root] .dshsvc-usage-projects-row[data-expanded="true"] .dshsvc-usage-project-list{display:contents}',
          '[data-dshsvc-root] .dshsvc-usage-projects-row[data-expanded="true"] .dshsvc-usage-project-toggle{align-self:center;margin-inline-start:auto;margin-block:4px}',
          '@container dshsvc-usage-projects (max-width:560px){',
          '[data-dshsvc-root] .dshsvc-usage-projects-row{flex-wrap:nowrap;gap:6px}',
          '[data-dshsvc-root] .dshsvc-usage-project-list{flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch;gap:6px}',
          '[data-dshsvc-root] .dshsvc-usage-project-list::-webkit-scrollbar{display:none}',
          '[data-dshsvc-root] .dshsvc-usage-project-tab{max-inline-size:148px;min-block-size:var(--dsh-svc-control-h,36px)}',
          '[data-dshsvc-root] .dshsvc-usage-project-toggle{align-self:center;margin-block-start:0;min-block-size:var(--dsh-svc-control-h-compact,32px);min-inline-size:36px;padding:3px 10px;font-size:12px}',
          '[data-dshsvc-root] .dshsvc-usage-projects-row[data-expanded="true"]{flex-wrap:wrap;gap:2px 6px;padding-block-end:4px}',
          '[data-dshsvc-root] .dshsvc-usage-projects-row[data-expanded="true"] .dshsvc-usage-project-list{display:contents;overflow:visible}',
          '[data-dshsvc-root] .dshsvc-usage-projects-row[data-expanded="true"] .dshsvc-usage-project-toggle{margin-inline-start:auto;margin-block:4px}',
          '}',
          // 窄面板的操作行与图表同宽；刷新位置不随文案或忙碌状态跳动。
          '@container dshsvc-usage (max-width:560px){',
          '[data-dshsvc-root] .dshsvc-usage-actions{flex-basis:100%}',
          '[data-dshsvc-root] .dshsvc-usage-ranges>button,[data-dshsvc-root] .dshsvc-usage-refresh{min-block-size:var(--dsh-svc-control-h,36px)}',
          // 提高选择器优先级，避免后面的通用刷新按钮规则将窄屏点击区域缩回 28px。
          '[data-dshsvc-root] .dshsvc-refresh-btn.dshsvc-usage-refresh{min-width:var(--dsh-svc-control-h,36px);min-height:var(--dsh-svc-control-h,36px)}',
          '}',
          '@media (pointer:coarse){',
          '[data-dshsvc-root] .dshsvc-usage-ranges>button,[data-dshsvc-root] .dshsvc-usage-refresh{min-block-size:var(--dsh-svc-control-h,36px)}',
          '[data-dshsvc-root] .dshsvc-usage-project-tab{min-block-size:var(--dsh-svc-control-h,36px)}',
          '[data-dshsvc-root] .dshsvc-usage-project-toggle{min-block-size:var(--dsh-svc-control-h-compact,32px);min-inline-size:36px;padding:3px 10px}',
          '}',
          // 备份维护页容器查询：窄屏/移动端不依赖移动手势开关即可自适应，避免 3 卡 2 列留下空位、4 项指标 3+1 落单及行内按钮挤压文件名。
          '[data-dshsvc-root] .dshsvc-backup-page{container-name:dshsvc-backup;container-type:inline-size;min-inline-size:0}',
          '[data-dshsvc-root] .dshsvc-backup-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px 24px;padding:16px;border:1px solid var(--dsh-svc-border);border-radius:12px;background:var(--dsh-svc-card-bg)}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar-info{min-inline-size:0;display:flex;align-items:center;flex-wrap:wrap;gap:4px 12px;margin-bottom:12px}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar-info button{color:var(--dsh-svc-brand);padding-inline:0;border-color:transparent;background:transparent}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar-info button:is(:hover,:focus-visible){text-decoration:underline dotted;text-underline-offset:3px}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar-actions label:focus-within{outline:2px solid var(--dsh-svc-brand);outline-offset:2px}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar-actions{display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap}',
          '[data-dshsvc-root] .dshsvc-backup-progress-steps{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}',
          '[data-dshsvc-root] .dshsvc-backup-row-main{display:flex;justify-content:space-between;gap:12px;align-items:center}',
          '[data-dshsvc-root] .dshsvc-backup-row-info{display:flex;align-items:center;gap:10px;min-inline-size:0;flex:1 1 auto}',
          '[data-dshsvc-root] .dshsvc-backup-row-actions{display:flex;gap:6px;flex-shrink:0}',
          '@container dshsvc-backup (min-width:900px){[data-dshsvc-root] .dshsvc-backup-record{display:grid;grid-template-columns:minmax(0,1fr) minmax(355px,52%);gap:14px;align-items:center}[data-dshsvc-root] .dshsvc-backup-metadata{display:grid!important;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr) minmax(0,1fr);align-items:center;overflow-wrap:anywhere}[data-dshsvc-root] .dshsvc-backup-row-actions{min-width:215px;justify-content:flex-end}}',
          '[data-dshsvc-root] .dshsvc-backup-row-actions:empty{display:none}',
          '[data-dshsvc-root] .dshsvc-backup-row-actions>button:not(:hover):not(:focus-visible){border-color:transparent;background:transparent}',
          '[data-dshsvc-root] .dshsvc-backup-preflight-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-top:8px}',
          '@container dshsvc-backup (max-width:520px){',
          '[data-dshsvc-root] .dshsvc-backup-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}',
          '[data-dshsvc-root] .dshsvc-backup-kpis>[data-testid="backup-kpi-versions"]{grid-column:1 / -1}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar{gap:10px}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar-info{flex-basis:100%}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar-actions{flex:1 1 100%;min-inline-size:0}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar-actions>button,[data-dshsvc-root] .dshsvc-backup-toolbar-actions>label{flex:1 1 0;min-inline-size:0;min-height:var(--dsh-svc-control-h,36px) !important;height:auto !important;justify-content:center}',
          '[data-dshsvc-root] .dshsvc-backup-progress-steps{grid-template-columns:repeat(2,minmax(0,1fr))}',
          '[data-dshsvc-root] .dshsvc-backup-row-main{flex-wrap:wrap;row-gap:8px}',
          '[data-dshsvc-root] .dshsvc-backup-row-info{flex:1 1 100%;align-items:flex-start}',
          '[data-dshsvc-root] .dshsvc-backup-row-actions{flex:1 1 100%;gap:8px}',
          '[data-dshsvc-root] .dshsvc-backup-row-actions>button{flex:1 1 0;min-inline-size:0;min-block-size:32px;justify-content:center}',
          '[data-dshsvc-root] .dshsvc-backup-preflight-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}',
          '}',
          '@container dshsvc-backup (max-width:290px){',
          '[data-dshsvc-root] .dshsvc-backup-kpis{grid-template-columns:minmax(0,1fr)}',
          '[data-dshsvc-root] .dshsvc-backup-kpis>[data-testid="backup-kpi-versions"]{grid-column:auto}',
          '}',
          // 搜索命中定位闪烁（jumpScrollToHit）。
          '@keyframes dshsv-locate-flash{0%,100%{background-color:rgba(198,128,0,0.10)}30%,70%{background-color:rgba(198,128,0,0.45)}}.dshsv-locate-flash{animation:dshsv-locate-flash 2s ease}',
          // 会话累计行独占 dock 行的下一行（v1.8.x 布局修订）：官方 dock 行（uV2eYG_dock，
          // content-sized + nowrap 的 flex 行）默认把槽位内容与统计胶囊/上下文圆环挤在一行；
          // 仅当累计行在场（:has 限定，功能关闭时官方行零影响）才开 wrap + 撑满整行。
          // 累计行 flex:0 0 100%（下方按形态限定的规则）+ order:1——order 后移是关键：官方 DOM
          // 里槽位排在上下文圆环之前，不同后移会把圆环挤到第三行；后移后统计胶囊+圆环
          // 共占第一行（官方原位），累计行居第二行。row-gap:0 把换行后的两行贴紧
          // （官方 gap:12px 纵横同值，拆开只收纵向、横向列距不动）。
          // 哈希词干随 DSH 版本漂移，与 mobile.css 同一口径按当前词干匹配、升级时复核。
          '[class*="uV2eYG_dock"]:has([data-dsh-service-subagent-models-dock]){flex-wrap:wrap;width:100%;row-gap:0}',
          // 累计行「独占一行」的 flex:0 0 100% 只在 0.1.6 的 dock 行形态下声明（后代选择
          // 器，穿透槽位 wrapper 的 display:contents 依然命中）；老宿主上这条 dock 行不存在，
          // 累计行回到列布局的内容高（单行），不再被撑成整座容器那么高。
          '[class*="uV2eYG_dock"] [data-dsh-service-subagent-row]{flex:0 0 100%}',
          '@media(pointer:coarse){[data-dsh-service-subagent-models-dock]{min-height:32px}}',
          '[data-dsh-service-subagent-models-dock]{background:transparent;border-radius:6px;text-decoration:none}',
          '[data-dsh-service-subagent-models-dock]:is(:hover,:focus-visible){background:var(--dsw-alias-interactive-bg-hover)}',
          '[data-dsh-service-subagent-open]{display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer}',
          '[data-dsh-service-subagent-open]::after{content:"";position:absolute;inset:0}',
          '[data-dsh-service-subagent-entry]:is(:hover,:focus-within){background:var(--dsw-alias-interactive-bg-hover)}',
          // 老宿主（0.1.5-rc.1/rc.2）下累计行若仍声称占满 100% 会出 issue #3 的空白：
          // 官方聊天包把统计胶囊（order 0）与累计行（order 60）注册在**同一个**
          // conversation.composer.dock 槽位，该槽位当时渲染为 uV2eYG_root 的子项，而
          // uV2eYG_root 是 flex-direction:column（主轴=纵向）——横向语义的
          // flex-basis:100% 在纵向容器上解析为「占满容器高度」，一行文字的累计行被撑成
          // ~150px 空壳，输入框下方出现一大块空白。判据不能用父级：0.1.6 上槽位
          // wrapper（data-slot，class 为空、display:contents）才是累计行的直接父级，
          // 按父级分流会同时命中新宿主；「祖先是否有 dock 行」CSS 选不了祖先，但能反着
          // 用后代选择器——老宿主根本没有 uV2eYG_dock 元素。故累计行的 flex 一律不写
          // 行内样式、交给上面这条按形态限定的规则。此规则组无条件注入（与移动端开关
          // 无关，老宿主不开移动端适配同样空白）。
          // ── 统一视觉语言基础层（v0.39）：.dshsvc-* 命名空间类，锚在 data-dshsvc-root 不外溢 ──
          // 线宽主、阴影次；动效 120/170ms；reduced-motion 归零；页面根不铺全局底色，按卡片内背景区分层次；
          // 在插件根节点内按灰底卡片对比度校准主/次/三级文字与边框令牌，绝不外溢到宿主页面。
          '[data-dshsvc-root],[data-testid="features-groups-root"]{--dsw-alias-label-primary:#16191f;--dsw-alias-label-secondary:#434b57;--dsw-alias-label-tertiary:#5a6473;--dsw-alias-border-l1:#d4d9e2;--dsw-alias-border-l2:#c4cbd6}',
          'body[data-ds-dark-theme] [data-dshsvc-root],body[data-ds-dark-theme] [data-testid="features-groups-root"]{--dsw-alias-label-primary:#f2f4f8;--dsw-alias-label-secondary:#c4cbd6;--dsw-alias-label-tertiary:#9fa8b7;--dsw-alias-border-l1:#3c414d;--dsw-alias-border-l2:#4b5261}',
          'html[data-ds-theme-source="dark"] [data-dshsvc-root],html[data-ds-theme-source="dark"] [data-testid="features-groups-root"]{--dsw-alias-label-primary:#f2f4f8;--dsw-alias-label-secondary:#c4cbd6;--dsw-alias-label-tertiary:#9fa8b7;--dsw-alias-border-l1:#3c414d;--dsw-alias-border-l2:#4b5261}',
          '[data-dshsvc-root]{color:var(--dsh-svc-text);font-size:14px;line-height:1.55;background:transparent;border-radius:0;padding:0}',
          ':where([data-dshsvc-root] button,[data-testid="features-groups-root"] button){color:inherit}',
          ':where([data-dshsvc-root] a){color:var(--dsh-svc-info)}',
          '[data-dshsvc-root].dshsvc-page{box-sizing:border-box;min-width:0;width:100%;max-width:var(--dsh-svc-content-max);margin:0 auto}',
          '[data-dshsvc-root] button:focus-visible,[data-dshsvc-root] [role="switch"]:focus-visible,[data-dshsvc-root] select:focus-visible,[data-dshsvc-root] input:focus-visible{outline:2px solid var(--dsh-svc-brand);outline-offset:2px}',
          '[data-dshsvc-root] select{background-color:var(--dsh-svc-content-bg);color:var(--dsh-svc-text)}',
          '[data-dshsvc-root] select option,[data-dshsvc-root] select optgroup{background-color:var(--dsh-svc-content-bg);color:var(--dsh-svc-text)}',
          'body[data-ds-dark-theme] [data-dshsvc-root] select,body[data-ds-dark-theme] [data-dshsvc-root] input[type="date"],body[data-ds-dark-theme] [data-dshsvc-root] input[type="time"]{color-scheme:dark}',
          '[data-dshsvc-root] .dshsvc-cleanup-row{transition:background var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-cleanup-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.08))}',
          '[data-dshsvc-root] .dshsvc-cleanup-drill{transition:background var(--dsh-svc-dur-fast,120ms) ease;border-radius:6px}',
          '[data-dshsvc-root] .dshsvc-cleanup-drill:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.08))}',
          '[data-dshsvc-root] .dshsvc-overview-link{border:0;background:transparent;color:var(--dsh-svc-brand);font:inherit;font-size:12px;font-weight:550;padding:2px 6px;border-radius:6px;cursor:pointer;transition:background var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-overview-link:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.08))}',
          '[data-dshsvc-root] .dshsvc-overview-customize-btn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:550;padding:4px 9px;border-radius:7px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;white-space:nowrap;transition:background var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-overview-customize-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.10));color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-overview-customize-btn[aria-expanded="true"]{background:rgba(79,140,255,0.12);background:color-mix(in srgb,var(--dsh-svc-brand) 12%,transparent);color:var(--dsh-svc-brand)}',
          // 概览组件容器查询与移动端窄屏适配（不依赖移动手势开关，桌面窄弹窗与手机同样生效）。
          // 概览容器不声明 container-type：其内部有按视口坐标定位的 fixed 图表提示框，布局包含会改变
          // 它们的包含块。宽窄档位由 useElementWidth 实测后写入 data-tier（compact ≤440 / stack / dual ≥960 / wide ≥1120）。
          '[data-dshsvc-root] .dshsvc-overview-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;align-items:stretch}',
          '[data-dshsvc-root] .dshsvc-overview-cell{min-width:0;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-overview-cell>div:not(.dshsvc-overview-card-bar){padding:0!important;margin-bottom:0!important}.dshsvc-overview-cell [data-testid=overview-status]{margin-bottom:0!important}',
          '[data-dshsvc-root] .dshsvc-overview-cell{background:var(--dsh-svc-card-bg);border:1px solid var(--dsh-svc-border);border-radius:var(--dsh-svc-radius-card);padding:16px;--dsh-svc-surface-bg:var(--dsh-svc-raised-bg)}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-widget="status"]{padding:10px 16px}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-span="full"]{grid-column:1/-1}',
          '[data-dshsvc-root] .dshsvc-quota-grid a[data-testid^="quota-usage-link-"]:not(:hover,:focus-visible){color:inherit;text-decoration:none}',
          // 版本卡整行铺满：它自带 480px 窄容器规则，落在双栏的一格会把每行版本条目折成两行。
          '[data-dshsvc-root] .dshsvc-overview-cell[data-widget="status"],[data-dshsvc-root] .dshsvc-overview-cell[data-widget="version"],[data-dshsvc-root] .dshsvc-overview-cell[data-widget="gitActivity"]{grid-column:1/-1}',
          '[data-dshsvc-root] .dshsvc-overview-actions{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));gap:8px}',
          '[data-dshsvc-root] .dshsvc-overview-actions button{display:flex;align-items:center;justify-content:flex-start;gap:8px;text-align:start;min-height:42px;white-space:normal}',
          '[data-dshsvc-root] .dshsvc-overview-quota-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 0;border-top:1px solid var(--dsh-svc-border);font-size:13px;font-variant-numeric:tabular-nums}',
          '[data-dshsvc-root] [data-tier="dual"] .dshsvc-overview-grid{grid-template-columns:repeat(2,minmax(0,1fr))}',
          '[data-dshsvc-root] [data-tier="wide"] .dshsvc-overview-grid{grid-template-columns:minmax(0,1.13fr) minmax(0,1fr)}',
          '[data-dshsvc-root] .dshsvc-quota-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,354px),1fr));gap:16px;align-items:stretch}',
          '[data-dshsvc-root] .dshsvc-quota-grid>[data-quota-card]{min-width:0;overflow-wrap:anywhere;--dsh-svc-raised-bg:var(--dsh-svc-card-bg)}',
          '[data-dshsvc-root] .dshsvc-quota-grid>[data-quota-expanded="true"]{grid-column:1/-1}',
          '[data-dshsvc-root] .dshsvc-quota-grid .dshsvc-quota-updated{display:block;order:1;margin-top:auto;padding-top:10px;border-top:1px solid var(--dsh-svc-border)}',
          '[data-dshsvc-root] .dshsvc-quota-grid [data-quota-card-menu]{min-width:32px!important;min-height:32px!important}',
          '[data-dshsvc-root] .dshsvc-overview-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}',
          '[data-dshsvc-root] .dshsvc-overview-trend-val span[title]{pointer-events:auto}',
          '[data-dshsvc-root] :is(time,[data-quota-card],[data-testid^="quota-reset-"],[data-testid^="usage-summary-"],[data-testid^="usage-model-row-"],[data-testid^="sessions-meta-"],.dshsvc-backup-row-info){font-variant-numeric:tabular-nums}',
          '[data-dshsvc-root] .dshsvc-number-hint{cursor:default;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}',
          '[data-dshsvc-root] a[href]:is(:hover,:focus-visible){color:var(--dsh-svc-brand);text-decoration:underline dotted;text-underline-offset:3px}',
          '[data-dshsvc-root] :is(a[href],[role=button],summary):focus-visible{outline:2px solid var(--dsh-svc-brand);outline-offset:2px}',
          '@media (hover:hover) and (pointer:fine){[data-dshsvc-root] .dshsvc-rank-touch{display:none}}',
          '[data-dshsvc-root] .dshsvc-number-hint:hover{text-decoration:underline dotted;text-underline-offset:3px}',
          '[data-dshsvc-root] .dshsvc-overview-link[title]:focus-visible::after{content:attr(title);position:absolute;right:0;top:100%;z-index:5;width:max-content;max-width:64vw;padding:4px 8px;background:var(--dsh-svc-raised-bg);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;pointer-events:none}',
          '[data-dshsvc-root] .dshsvc-overview-link[title]{position:relative}',
          '[data-dshsvc-root] .dshsvc-overview-link:has(svg){display:inline-flex;align-items:center;justify-content:center;min-width:28px;min-height:28px}',
          '@media (pointer:coarse){[data-dshsvc-root] .dshsvc-overview-link:has(svg){min-width:36px;min-height:36px}}',
          // 刷新入口（概览卡与额度卡共用）：15px 单色图标、桌面 28×28 / 粗指针 36×36，
          // 旋转/对勾/警示原位切换，宽度不随状态文本变化；键盘焦点可读完整提示。
          '[data-dshsvc-root] .dshsvc-refresh-btn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);padding:0;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;min-width:28px;min-height:28px;cursor:pointer;transition:background var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-refresh-btn:hover:not(:disabled):not([aria-disabled="true"]){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.08));color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-refresh-btn:disabled,[data-dshsvc-root] .dshsvc-refresh-btn[aria-disabled="true"]{cursor:default;opacity:.55}',
          '[data-dshsvc-root] .dshsvc-refresh-btn[data-refresh-phase="success"]{color:var(--dsw-alias-state-success-primary)}',
          '[data-dshsvc-root] .dshsvc-refresh-btn[data-refresh-phase="error"]{color:var(--dsw-alias-state-warn-primary)}',
          '[data-dshsvc-root] .dshsvc-refresh-btn[title]{position:relative}',
          '[data-dshsvc-root] .dshsvc-refresh-btn[title]:focus-visible::after{content:attr(title);position:absolute;right:0;top:100%;z-index:5;width:max-content;max-width:64vw;padding:4px 8px;background:var(--dsh-svc-raised-bg);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;pointer-events:none;font-size:12px;font-weight:400;line-height:1.4;white-space:normal;text-align:left}',
          '@media (pointer:coarse){[data-dshsvc-root] .dshsvc-refresh-btn{min-width:36px;min-height:36px}}',
          '@keyframes dshsvc-refresh-spin{to{transform:rotate(360deg)}}',
          '[data-dshsvc-root] .dshsvc-refresh-btn[data-refresh-busy="true"] svg{animation:dshsvc-refresh-spin 700ms linear infinite}',
          '@media (prefers-reduced-motion:reduce){[data-dshsvc-root] .dshsvc-refresh-btn[data-refresh-busy="true"] svg{animation:none}}',
          // 正常额度卡把更新时间收进刷新提示；触屏（没有 hover）仍能在卡内读到时间。
          // 失败/缓存行加 data-persistent="true"，桌面也保持可见。
          '[data-dshsvc-root] .dshsvc-quota-updated{display:none}',
          '[data-dshsvc-root] .dshsvc-quota-updated[data-persistent="true"]{display:inline}',
          '@media (pointer:coarse){[data-dshsvc-root] .dshsvc-quota-updated{display:inline}}',
          '[data-dshsvc-root] .dshsvc-overview-kpi-val{font-size:16px;font-weight:700;line-height:1.3;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-overview-trend-chart{display:flex;flex-direction:column;gap:6px;padding-top:2px}',
          '[data-dshsvc-root] .dshsvc-overview-trend-plot{position:relative;height:104px;margin-top:22px;border-bottom:1px solid var(--dsw-alias-border-l2)}',
          '[data-dshsvc-root] .dshsvc-overview-trend-bars{position:relative;display:grid;grid-template-columns:repeat(7,minmax(0,1fr));height:100%;align-items:end}',
          '[data-dshsvc-root] .dshsvc-overview-trend-col{position:relative;height:100%;display:flex;align-items:flex-end;justify-content:center;padding:0 4px;min-width:0;box-sizing:border-box}',
          '[data-dshsvc-root] .dshsvc-overview-trend-bar{width:100%;max-width:34px;display:flex;flex-direction:column-reverse;border-radius:4px 4px 1px 1px;overflow:hidden;opacity:0.72;transition:opacity var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-overview-trend-col:hover .dshsvc-overview-trend-bar{opacity:1}',
          '[data-dshsvc-root] .dshsvc-overview-trend-dot{position:absolute;left:50%;transform:translate(-50%,50%);border-radius:50%;corner-shape:round;pointer-events:none;z-index:3}',
          '[data-dshsvc-root] .dshsvc-overview-trend-val{position:absolute;left:50%;transform:translateX(-50%);font-size:12px;line-height:1.1;font-variant-numeric:tabular-nums;white-space:nowrap;pointer-events:none;z-index:4}',
          '[data-dshsvc-root] .dshsvc-overview-trend-dates{display:grid;grid-template-columns:repeat(7,minmax(0,1fr))}',
          '[data-dshsvc-root] .dshsvc-overview-trend-day{font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap;text-align:center}',
          '[data-dshsvc-root] .dshsvc-git-frame{border-radius:8px;padding:12px 14px 10px;background:var(--dsh-svc-raised-bg);border:1px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:8px}',
          '[data-dshsvc-root] .dshsvc-git-scroll{overflow-x:auto;padding-bottom:2px}',
          '[data-dshsvc-root] .dshsvc-git-scroll-wrap{position:relative;min-width:0}',
          '[data-dshsvc-root] .dshsvc-git-fade{position:absolute;top:0;bottom:2px;width:16px;pointer-events:none;z-index:2}',
          '[data-dshsvc-root] .dshsvc-git-fade-left{left:0;background:linear-gradient(to right,var(--dsh-svc-raised-bg),transparent)}',
          '[data-dshsvc-root] .dshsvc-git-fade-right{right:0;background:linear-gradient(to left,var(--dsh-svc-raised-bg),transparent)}',
          '[data-dshsvc-root] .dshsvc-git-matrix{--git-gap:clamp(2px,0.32cqi,3px);display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:7px;row-gap:3px;align-items:center;min-width:520px;width:100%}',
          '[data-dshsvc-root] .dshsvc-git-months{display:grid;column-gap:var(--git-gap);height:14px;align-items:end}',
          '[data-dshsvc-root] .dshsvc-git-weekdays{display:grid;grid-template-rows:repeat(7,minmax(0,1fr));row-gap:var(--git-gap);align-self:stretch;align-items:center;text-align:right;font-size:9.5px;line-height:1;color:var(--dsw-alias-label-tertiary);white-space:nowrap}',
          '[data-dshsvc-root] .dshsvc-git-grid{display:grid;column-gap:var(--git-gap);width:100%}',
          '[data-dshsvc-root] .dshsvc-git-col{display:flex;flex-direction:column;gap:var(--git-gap);min-width:0}',
          '[data-dshsvc-root] .dshsvc-git-cell{width:100%;aspect-ratio:1/1;border-radius:2px;box-sizing:border-box}',
          'body[data-ds-dark-theme] [data-dshsvc-root]{--dsh-svc-git-0:#393d45;--dsh-svc-git-1:#0e5535;--dsh-svc-git-2:#087f42;--dsh-svc-git-3:#26a641;--dsh-svc-git-4:#39d353}',
          '[data-dshsvc-root] .dshsvc-git-repo-row{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(84px,40%);align-items:center;gap:12px;width:100%;padding:6px 8px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;transition:background var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-git-repo-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.08))}',
          '[data-dshsvc-root] .dshsvc-git-repo-row[aria-pressed="true"]{border-color:var(--dsh-svc-success);background:rgba(47,191,113,0.10);background:color-mix(in srgb,var(--dsh-svc-success) 10%,transparent)}',
          '[data-dshsvc-root] .dshsvc-git-years{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap}',
          '[data-dshsvc-root] .dshsvc-git-year-btn{border:0;border-radius:6px;padding:3px 9px;font:inherit;font-size:11.5px;font-weight:550;font-variant-numeric:tabular-nums;cursor:pointer;background:transparent;color:var(--dsw-alias-label-secondary);transition:background var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-git-year-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.10));color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-git-year-btn[aria-pressed="true"]{background:var(--dsh-svc-brand,#2563eb);color:var(--dsh-svc-brand-text,#fff)}',
          '[data-dshsvc-root] .dshsvc-overview-model-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;min-width:0}',
          // 自定义模式下每张卡片顶部的排序条：手柄 + 卡片名。条铺到卡片内边距边缘，内容区不另留空。
          '[data-dshsvc-root] .dshsvc-overview-card-bar{display:flex;align-items:center;gap:6px;margin:-16px -16px 12px;padding:4px 10px 4px 4px;border-bottom:1px dashed var(--dsh-svc-border);border-radius:calc(var(--dsh-svc-radius-card) - 1px) calc(var(--dsh-svc-radius-card) - 1px) 0 0;background:var(--dsh-svc-raised-bg);user-select:none}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-widget="status"] .dshsvc-overview-card-bar{margin:0 0 6px;padding:0;border:0;border-radius:0;background:transparent}',
          '[data-dshsvc-root] .dshsvc-overview-card-grip{display:inline-flex;align-items:center;justify-content:center;flex:none;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:14px;letter-spacing:-1px;line-height:1;cursor:grab;touch-action:none}',
          '[data-dshsvc-root] .dshsvc-overview-card-grip:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.08));color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-dragging="true"]{opacity:.6}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-dragging="true"] .dshsvc-overview-card-grip{cursor:grabbing}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-drop-target="true"]{outline:2px solid var(--dsh-svc-brand);outline-offset:2px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-kpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 10px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-kpis>:last-child:nth-child(odd){grid-column:1/-1}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-kpi-val{font-size:15px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-trend-col{padding:0 2px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-trend-bar{max-width:24px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-trend-val{font-size:9px;letter-spacing:-0.2px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-trend-day{font-size:9.5px;letter-spacing:-0.2px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-git-frame{padding:10px 10px 8px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-git-repo-row{grid-template-columns:minmax(0,1fr) auto;row-gap:5px;padding:6px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-git-repo-bar{grid-column:1/-1}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-model-head{flex-wrap:wrap;row-gap:2px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-model-name{flex:1 1 100%}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-widget-row{gap:8px !important;padding:8px !important}',
          '@media (pointer:coarse){',
          '[data-dshsvc-root] .dshsvc-overview-customize-btn{min-block-size:44px;padding:5px 10px}',
          '[data-dshsvc-root] .dshsvc-overview-card-grip{width:44px;height:44px}',
          '[data-dshsvc-root] .dshsvc-quota-grid [data-quota-card-menu],[data-dshsvc-root] button[data-testid^="quota-card-order-"],[data-dshsvc-root] .dshsvc-usage-project-tab,[data-dshsvc-root] .dshsvc-rate-summary{min-width:44px!important;min-height:44px!important}',
          '}',
          // 空间清理的工具栏与定时扫描卡（窄容器）：工具栏改成纵向——目标下拉整行、
          // 最近扫描整行、开始扫描整行主按钮；定时扫描卡把标题行与说明行分开，设置入口对齐标题。
          // 不直接用视口媒体查询——桌面窄面板里这两块也可能变窄换行。
          '[data-dshsvc-root] .dshsvc-cleanup-toolbar{container-type:inline-size;container-name:dshsvc-cleanup}',
          '[data-dshsvc-root] [data-testid="cleanup-settings"]{container-type:inline-size;container-name:dshsvc-cleanup-settings}',
          // 触屏（含窄桌面面板）上把下拉与按钮抬到 36px 控件高，避免 28px 细按钮在手机上难按。
          '@media (pointer:coarse){',
          '[data-dshsvc-root] .dshsvc-cleanup-toolbar select,[data-dshsvc-root] .dshsvc-cleanup-toolbar .dshsvc-btn--sm{min-block-size:var(--dsh-svc-control-h,36px)}',
          '}',
          '@container dshsvc-cleanup (max-width:560px){',
          '[data-dshsvc-root] .dshsvc-cleanup-toolbar{align-items:stretch!important}',
          '[data-dshsvc-root] .dshsvc-cleanup-toolbar-target{flex:1 1 100% !important}',
          '[data-dshsvc-root] .dshsvc-cleanup-toolbar-target>select{flex:1 1 auto;min-width:0;min-block-size:var(--dsh-svc-control-h,36px)}',
          '[data-dshsvc-root] .dshsvc-cleanup-toolbar-target .dshsvc-btn--sm{min-block-size:var(--dsh-svc-control-h,36px)}',
          '[data-dshsvc-root] .dshsvc-cleanup-toolbar-actions{flex:1 1 100% !important;flex-direction:column!important;align-items:stretch!important}',
          '[data-dshsvc-root] .dshsvc-cleanup-toolbar-actions>[data-testid="cleanup-rescan"]{width:100%;min-block-size:var(--dsh-svc-control-h-primary,40px)}',
          '}',
          '@container dshsvc-cleanup-settings (max-width:560px){',
          '[data-dshsvc-root] [data-testid="cleanup-settings"]{align-items:flex-start!important;padding:10px 12px!important}',
          '[data-dshsvc-root] [data-testid="cleanup-settings-summary"]{align-items:flex-start!important;gap:10px!important}',
          '[data-dshsvc-root] [data-testid="cleanup-settings-status"]{flex-direction:column!important;align-items:flex-start!important;gap:4px!important}',
          '[data-dshsvc-root] .dshsvc-cleanup-settings-link{align-self:flex-start;padding-top:1px}',
          '}',
          '@media (prefers-reduced-motion:reduce){[data-dshsvc-root] *,[data-dshsvc-root] *::before,[data-dshsvc-root] *::after{transition-duration:0.01ms !important;animation-duration:0.01ms !important}}',
          // v1.4.x：按项目分区头可点击——hover 背景提示可展开/收起。
          '[data-testid^="sessions-project-header-"]{transition:background var(--dsh-svc-dur-fast,120ms)}',
          '[data-testid^="sessions-project-header-"]:hover{background:var(--dsw-alias-bg-layer-3,#f2f3f5)}',
          '[data-dshsvc-root] .dshsvc-session-info{container:session-info / inline-size;flex-basis:0!important}',
          '[data-dshsvc-root] .dshsvc-session-meta{display:flex;flex-wrap:wrap;gap:4px 12px;min-width:0}',
          '@container session-info (min-width:640px){[data-dshsvc-root] .dshsvc-session-data{display:grid;grid-template-columns:minmax(0,1fr) minmax(340px,54%);gap:12px;align-items:center}[data-dshsvc-root] .dshsvc-session-meta{display:grid;grid-template-columns:minmax(0,1fr) 78px 108px;align-items:center;text-align:end}}',
          '[data-testid^="sessions-row-"]:hover{background:var(--dsw-alias-bg-layer-3,rgba(0,0,0,0.03))}',
          '[data-dshsvc-root] [data-testid^="sessions-title-"][data-clickable="true"]:is(:hover,:focus-visible){--dsh-svc-title-color:var(--dsh-svc-brand)}',
          '[data-dshsvc-session-menu] button:focus-visible{outline:2px solid var(--dsh-svc-brand);outline-offset:2px}',
          '[data-testid^="backup-row-"]:hover{background:var(--dsw-alias-bg-layer-3,rgba(0,0,0,0.03))}',
          // 主导航：宽栏标签，窄栏原生分组选择器，不支持容器查询时回退到横滑标签。
          // 容器限制只施加在导航上，不改变图表浮层或固定弹窗的定位上下文。
          '[data-dshsvc-root] .dshsvc-navigation{container:dshsvc-nav / inline-size;min-width:0}',
          '[data-dshsvc-root] .dshsvc-nav-picker{display:none}',
          '[data-dshsvc-root] .dshsvc-tabs{display:flex;align-items:stretch;flex-wrap:nowrap;gap:clamp(6px,2.5cqw,36px);width:100%;box-sizing:border-box;border-bottom:1px solid var(--dsh-svc-border);overflow-x:auto;overflow-y:hidden;scrollbar-width:none}',
          '[data-dshsvc-root] .dshsvc-tabs::-webkit-scrollbar{display:none}',
          '[data-dshsvc-root] .dshsvc-tab{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:none;white-space:nowrap;gap:8px;padding:12px;margin:0;border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;color:var(--dsh-svc-text-muted);font:inherit;font-size:14px;font-weight:550;line-height:22px;cursor:pointer}',
          '[data-dshsvc-root] .dshsvc-tab>svg{width:17px;height:17px}',
          '[data-dshsvc-root] .dshsvc-tab:not([aria-selected="true"]):hover,[data-dshsvc-root] .dshsvc-subtab:hover{color:var(--dsh-svc-text);background:var(--dsw-alias-interactive-bg-hover,var(--dsh-svc-surface-bg))}',
          '[data-dshsvc-root] .dshsvc-tab[aria-selected="true"]{color:var(--dsh-svc-brand);border-bottom-color:currentColor;font-weight:650}',
          '[data-dshsvc-root] .dshsvc-tab:focus-visible{outline-offset:-3px}',
          '.dshsvc-subtabs,[data-dshsvc-root] .dshsvc-subtabs{display:flex;flex-wrap:wrap;gap:4px;margin:12px 0 0}',
          '.dshsvc-subtab,[data-dshsvc-root] .dshsvc-subtab{position:relative;appearance:none;background:transparent;border:0;border-radius:var(--dsh-svc-radius-control);padding:8px 12px;font:inherit;font-size:14px;font-weight:550;color:var(--dsh-svc-text-muted);cursor:pointer}',
          '.dshsvc-subtab[aria-selected="true"],[data-dshsvc-root] .dshsvc-subtab[aria-selected="true"]{color:var(--dsh-svc-brand);background:var(--dsh-svc-card-bg);background:color-mix(in srgb,var(--dsh-svc-brand) 12%,transparent);font-weight:650}',
          '@container dshsvc-nav (max-width:767px){',
          '[data-dshsvc-root] .dshsvc-navigation .dshsvc-tabs,[data-dshsvc-root] .dshsvc-navigation .dshsvc-subtabs{display:none}',
          '[data-dshsvc-root] .dshsvc-navigation .dshsvc-nav-picker{display:block;box-sizing:border-box;width:100%;min-height:44px;margin:8px 0 0;padding:8px 12px;border:1px solid var(--dsh-svc-border);border-radius:var(--dsh-svc-radius-control);font:inherit;font-weight:600;color:var(--dsh-svc-text);background-color:var(--dsh-svc-raised-bg)}',
          '}',
          '[data-dshsvc-root] .dshsvc-page-header{margin:16px 0 0}',
          '[data-dshsvc-root] .dshsvc-page-header-row{display:flex;align-items:center;justify-content:space-between;gap:var(--dsh-svc-space-3);flex-wrap:wrap}',
          // 类驱动控件原语层（按钮/开关交互态，见 visual-primitives.js SVC_PRIMITIVE_CSS）。
          SVC_PRIMITIVE_CSS,
        ].join('')
        document.head.appendChild(svcStyle)
      }
      ctx.effect(() => () => { if (svcStyle) svcStyle.remove() }, 'dsh-service theme styles')
      ctx.effect(() => ctx.locale.register(NS, { zh: { ...zh, ...ALERT_I18N.zh, ...USAGE_FORECAST_I18N.zh, ...SPACE_CLEANUP_I18N.zh, ...PROJECT_SPACE_I18N.zh }, en: { ...en, ...ALERT_I18N.en, ...USAGE_FORECAST_I18N.en, ...SPACE_CLEANUP_I18N.en, ...PROJECT_SPACE_I18N.en } }), 'dsh-service dictionaries')
      const t = ctx.locale.bind(NS)
      // 当前生效界面语言（显式设置 > 浏览器语言 > en 兜底，locale 快照已折算）：'zh' | 'en'。
      // 供 AI 补全等宿主侧语言相关动作取用；宿主只收枚举，不收自由文本。
      const currentUiLocale = () => ((ctx.locale?.getSnapshot?.()?.active) === 'zh' ? 'zh' : 'en')
      /** 十进制数量缩写共用实现，可启用 B；非法值由调用方指定兜底。 */
      const formatCompactCount = (value, options = {}) => {
        const number = Number(value)
        if (!Number.isFinite(number)) return options.invalid ?? ''
        if (options.billions === true && number >= 1e9) return `${Math.round(number / 1e8) / 10}B`
        if (number >= 1e6) return `${Math.round(number / 1e5) / 10}M`
        if (number >= 1e3) return `${Math.round(number / 1e2) / 10}K`
        return number.toLocaleString()
      }
      // mobileAdaptation 默认关闭（v0.31 用户点名）：宿主与客户端默认值必须一致。
      const DEFAULT_FEATURES = { healthDiagnostics: true, modelUsage: true, quotaLookup: true, backupMaintenance: true, spaceCleanup: true, gitActivity: true, taskNotifications: true, healthz: true, skillManager: true, subagentRoute: true, mainModelFallback: true, subagentModelsDock: true, mobileAdaptation: false, sessionManager: true, fileEditor: true, modelProviderIcons: true, modelCatalog: true, sidebarSettingsEntry: true, sidebarPanel: false }
      // 特性设置门面：静态 inject 不带任何设置服务，运行时按能力探测接入
      // （configForms → settingsScope → 内存兜底；见 src/client/feature-settings.js）。
      // 0.1.7-alpha.1 移除了 settingsScope，静态依赖它会在该版本阻断整个客户端激活；
      // 反向静态依赖 configForms 又会在 0.1.5~0.1.6 上同样阻断，故只走动态探测。
      const { featureScope, featureSnapshot, featureValue, featureEnabled, useFeatures } = createFeatureSettings({
        ctx,
        namespace: NS,
        defaults: DEFAULT_FEATURES,
        React,
      })
      ctx.effect(() => () => featureScope.dispose(), 'dsh-service feature settings facade')
      // 设置页左列三行打标记，配合上方样式换成各自图标；label 走 locale 绑定值。
      // 官方设置导航图标槽（0.2.2-alpha.3+）；老宿主无该槽时不渲染，样式回退照常。
      ctx.effect(() => registerSettingsNavIcons(ctx), 'dsh-service settings nav official icons')
      ctx.effect(
        () => markSettingsNavRows([
          { attr: 'data-dsh-service-nav', label: () => t('nav.label') },
          { attr: 'data-dsh-service-quota-nav', label: () => t('tabs.quota') },
          { attr: 'data-dsh-service-models-nav', label: () => t('tabs.models') },
          { attr: 'data-dsh-service-restart-nav', label: () => t('nav.restart') },
          { attr: 'data-dsh-service-sessions-nav', label: () => t('tabs.sessions') },
        ]),
        'dsh-service settings nav icons (fallback)',
      )
      // ── 设置栏左侧标签手动排序与显隐：正文已整段抽至 src/client/settings-nav-tabs.js
      // （工厂作用域分片，清单见 scripts/client-source.mjs）。工厂在本位原位调用，返回值
      // 解构回原名供下游（导航管理子页、额度卡、版本通知等）零改动消费。
      const { settingsNavBackend, createSectionBackendSync, createSectionValueSync, configSyncFailures, SETTINGS_NAV_MAX_ITEMS, getRawSettingsSections, navOrderListeners, notifyNavOrderChanged, readSettingsNavHidden, readSettingsNavOrder, resolveSectionLabel, writeSettingsNavHidden, writeSettingsNavOrder, ensureSettingsNavBackendSynced } = createSettingsNavTabs({ ctx, rpcCall })
      const persistSettingsNavToBackend = settingsNavBackend.persist
      const persistSettingsNavReset = settingsNavBackend.persistReset

      const useTranslation = () => {
        const [, setSnapshot] = useState(ctx.locale.getSnapshot())
        useEffect(() => ctx.locale.subscribe(() => setSnapshot(ctx.locale.getSnapshot())), [])
        return t
      }
      // ── v1.2 子代理派发记录缓存：正文与两组件已整段抽至 src/client/subagent-dispatch-ring.js
      // （工厂作用域分片，清单见 scripts/client-source.mjs）。工厂调用在 useTranslation 定义
      // 之后（见「Svc 视觉基元」段前），避免按值传参的 TDZ；每次 apply 调用产出一份新缓存状态，
      // 与原 apply 作用域声明等命。
      const { SubagentModelsDock } = createSubagentDispatchRing({ serviceTimer, ctx, rpcCall, useTranslation,
        quotaEnabled: () => featureEnabled('quotaLookup'),
        acquireQuota: () => acquireQuotaLoop({ defer: true }), releaseQuota: () => releaseQuotaLoop(),
        fetchQuota: (providers) => fetchQuotaSnapshot({ providers }), renderAgentQuota })
      const { UsageForecast } = createUsageForecast({ useTranslation, formatTokens: (value) => formatCompactCount(value, { billions: true }) })
      // ── 导航纯函数（六页信息架构）────────────────────────────────
      // 可见性/顺序/回退全部收敛为纯函数（可独立测试）；ServicePanel 只持状态与业务块。
      // v1.10 模型配置工作台：插入在「额度查询」之后（与旧分支的信息架构一致）。
      // 门控 = modelCatalog（供应商与模型 + 子代理路由两个子标签都由本页承载）。
      // 健康诊断不再是顶层页：收敛为维护子页（用户点名，2026-11-05），主标签收敛六页。
      const PRIMARY_TAB_ORDER = ['overview', 'usage', 'quota', 'models', 'maintenance', 'configuration']
      const PRIMARY_TAB_LABELS = { overview: 'tabs.overview', usage: 'tabs.usage', quota: 'tabs.quota', models: 'tabs.models', maintenance: 'tabs.maintenance', configuration: 'tabs.configuration' }
      const PRIMARY_TAB_FEATURES = { usage: 'modelUsage', quota: 'quotaLookup' }
      const getVisiblePrimaryTabs = (features, warnings) => PRIMARY_TAB_ORDER
        .filter((id) => PRIMARY_TAB_FEATURES[id] === undefined || (Array.isArray(PRIMARY_TAB_FEATURES[id]) ? PRIMARY_TAB_FEATURES[id].some((key) => features[key] !== false) : features[PRIMARY_TAB_FEATURES[id]] !== false))
        .map((id) => ({ id, labelKey: PRIMARY_TAB_LABELS[id], warning: warnings !== undefined && warnings[id] === true }))
      // 维护子页顺序（健康诊断移入维护页最前，用户点名 2026-11-05）：
      // diagnostics → sessions → skills → backup → cleanup → restart；
      // restart 不受功能门控（重启永远可用），其余按对应功能开关显隐。
      const MAINTENANCE_TAB_ORDER = ['diagnostics', 'sessions', 'skills', 'backup', 'cleanup', 'restart']
      const MAINTENANCE_TAB_LABELS = { diagnostics: 'tabs.health', sessions: 'tabs.sessions', skills: 'tabs.skills', subagent: 'tabs.subagent', backup: 'tabs.backup', cleanup: 'tabs.cleanup', restart: 'tabs.restart' }
      const MAINTENANCE_TAB_FEATURES = { diagnostics: 'healthDiagnostics', sessions: 'sessionManager', skills: 'skillManager', subagent: 'subagentRoute', backup: 'backupMaintenance', cleanup: 'spaceCleanup' }
      const getVisibleMaintenanceTabs = (features) => MAINTENANCE_TAB_ORDER
        .filter((id) => MAINTENANCE_TAB_FEATURES[id] === undefined || features[MAINTENANCE_TAB_FEATURES[id]] !== false)
        .map((id) => ({ id, labelKey: MAINTENANCE_TAB_LABELS[id] }))
      // 维护子页记忆规整：值必须在当前可见白名单内，否则回退到首个可用页；全关返回 null。
      const normalizeMaintenanceTab = (value, features) => {
        const visible = getVisibleMaintenanceTabs(features)
        if (visible.length === 0) return null
        return visible.some((item) => item.id === value) ? value : visible[0].id
      }
      const CONFIG_TABS = [
        { id: 'features', labelKey: 'tabs.features' },
        { id: 'notifications', labelKey: 'tabs.notifications' },
        { id: 'alerts', labelKey: 'alerts.title' },
        { id: 'navOrder', labelKey: 'tabs.navOrder' },
      ]
      const getVisibleModelTabs = (features, hasFallback) => [
        ...(features.modelCatalog !== false ? [{ id: 'providers', labelKey: 'tabs.providers' }] : []),
        ...(features.subagentRoute !== false ? [{ id: 'subagent', labelKey: 'tabs.subagentRoute' }] : []),
        ...(hasFallback ? [{ id: 'fallback', labelKey: 'mainModelFallback.label' }] : []),
      ]
      // v0.39 页面元数据：每页一行描述（标题复用 tabs.* 词条）。
      // 概览/模型统计/维护/额度/诊断页 的描述取消（undefined = 不渲染），仅配置页保留一行。
      const PAGE_DESCRIPTIONS = {
        configuration: 'page.configuration.desc',
      }
      const SVC_TAB_PANEL_STYLE = { padding: '14px 2px 2px', color: 'var(--dsw-alias-label-primary)' }
      /** 页面头部基元：非吸附轻量标题 + 一行描述；主操作位由各页逐步接入（action prop）。 */
      function SvcPageHeader({ title, description, action, secondary }) {
        return React.createElement('header', { 'data-testid': 'svc-page-header', className: 'dshsvc-page-header' },
          React.createElement('div', { className: 'dshsvc-page-header-row' },
            React.createElement('h2', { className: 'dshsvc-page-title', style: { margin: 0, fontSize: '22px', fontWeight: 650, lineHeight: 1.4, color: 'var(--dsh-svc-text)' } }, title),
            action !== undefined && action !== null ? action : null,
            secondary !== undefined && secondary !== null ? React.createElement('div', { className: 'dshsvc-page-secondary', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } }, secondary) : null),
          description ? React.createElement('p', { className: 'dshsvc-page-desc', style: { margin: '2px 0 0', fontSize: '13px', color: 'var(--dsh-svc-text-muted)', lineHeight: 1.5 } }, description) : null)
      }
      /** 区块标题行基元：统一子页/区块首行 14px 标题与右侧操作或快捷入口开关。 */
      function SvcSectionHeader({ title, action, testId, style }) {
        return React.createElement('div', {
          style: Object.assign({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', marginBottom: '8px' }, style),
        },
          React.createElement('div', { ...(testId !== undefined ? { 'data-testid': testId } : {}), style: { fontSize: '16px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, title),
          action !== undefined && action !== null ? action : null)
      }
      /** 四处设置页左列快捷入口的统一开关控件。 */
      function SvcShortcutToggle({ testId, label, hint: toggleHint, checked, onToggle }) {
        return React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flexShrink: 0 } },
          React.createElement('span', { style: { fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)', textAlign: 'right' } }, toggleHint),
          React.createElement(SvcSwitch, { testId, ariaLabel: label, title: label, checked: checked === true, onClick: onToggle }))
      }
      /** 导航条基元：variant 'primary' = 分段条（激活=反色块），'sub' = 下划线子标签。
       * items=[{id,label,icon?,warning?,badge?}]；role=tablist/tab + aria-selected，
       * 状态点只做视觉补充，语义由 aria-label 文字承载。 */
      function SvcTabs({ items, activeId, onChange, testIdPrefix, variant, dotLabel, ariaLabel }) {
        const isSub = variant === 'sub'
        return React.createElement('div', { role: 'tablist', 'aria-label': ariaLabel, className: isSub ? 'dshsvc-subtabs' : 'dshsvc-tabs', 'data-testid': testIdPrefix + '-list' },
          items.map((item) => {
            const isActive = item.id === activeId
            return React.createElement('button', {
              key: item.id,
              type: 'button',
              role: 'tab',
              'aria-selected': String(isActive),
              'data-testid': testIdPrefix + '-' + item.id,
              className: isSub ? 'dshsvc-subtab' : 'dshsvc-tab',
              onKeyDown: (event) => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                const tabs = event.currentTarget.parentElement.querySelectorAll('[role="tab"]')
                const index = Array.prototype.indexOf.call(tabs, event.currentTarget)
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                  : (index + (event.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length
                event.preventDefault()
                tabs[next].focus()
              },
              onClick: () => onChange(item.id),
            },
              item.icon !== undefined ? React.createElement(TabIcon, { name: item.icon }) : null,
              item.label,
              item.warning ? React.createElement('span', { 'data-testid': 'tab-dot-' + item.id, 'aria-label': dotLabel, style: { position: 'absolute', top: '3px', right: '2px', width: '8px', height: '8px', ...fullRound('50%'), background: 'var(--dsw-alias-state-warn-primary)', boxShadow: '0 0 0 2px var(--dsw-alias-bg-layer-1)' } }) : null,
              item.badge ? React.createElement('span', { 'data-testid': item.badge.testid, style: { position: 'relative', fontSize: '9px', lineHeight: '14px', padding: '0 4px', ...fullRound('999px'), background: 'var(--dsw-alias-state-warn-primary)', color: '#ffffff', fontWeight: 700 } }, item.badge.text) : null)
          }))
      }
      // 全局通知状态服务已抽至 src/client/notification-service.js（工厂作用域分片）；开关
      // let 改为 notifyState.current.* 箱体活读（原 let 快照语义不跨工厂边界）。
      const { notifyState, useNotifyState, NOTIFY_KIND_KEYS, fireNotification, subscribeBellVisible, subscribeNotify, notifyPermissionGranted } = createNotificationService()
      // 设置页左列入口开关的通用实现（重启/额度/技能三个入口共用，不再三套复制）：
      // localStorage 持久化、默认关；开启才注册 settings.section 条目、关闭即注销——
      // 导航列单元格由外壳渲染，null 内容不能隐藏导航项。feature 可选：功能关闭时同样注销。
      const createNavEntryToggle = ({ storageKey, legacyStorageKey, sectionId, order, labelKey, feature, renderContent }) => {
        let enabled = false
        try {
          let raw = localStorage.getItem(storageKey)
          // v0.39 快捷入口键更名（用户点名）：旧键只读一次、迁移写入新键，此后只认新键。
          if (raw === null && legacyStorageKey !== undefined) {
            const legacy = localStorage.getItem(legacyStorageKey)
            if (legacy !== null) {
              try { localStorage.setItem(storageKey, legacy) } catch (_) {}
              raw = legacy
            }
          }
          enabled = raw === 'true'
        } catch (_) {}
        let dispose = null
        // 当前区块是否已注册。feature 订阅在宿主设置面每次变更后都会回调（包括与本功能
        // 无关的配置写入），只有可见性真正变化时才允许注销/重注册：重建 settings.section
        // 会卸载页面组件、丢掉页内导航状态（例如渠道详情被退回模型配置首页）。
        let registered = false
        const listeners = new Set()
        const sync = () => {
          const visible = enabled && (feature === undefined || featureEnabled(feature))
          if (visible === registered) return
          if (dispose) { dispose(); dispose = null }
          registered = visible
          if (!visible) return
          dispose = ctx.slots.register(
            { name: 'settings.section', id: sectionId, order, label: () => t(labelKey) },
            renderContent,
          )
        }
        const setEnabled = (value) => {
          enabled = value === true
          try { localStorage.setItem(storageKey, enabled ? 'true' : 'false') } catch (_) {}
          sync()
          if (typeof notifyNavOrderChanged === 'function') notifyNavOrderChanged()
          for (const listener of listeners) listener()
        }
        const useEnabled = () => {
          const [state, setState] = useState(enabled)
          useEffect(() => {
            const update = () => setState(enabled)
            listeners.add(update)
            setState(enabled)
            return () => listeners.delete(update)
          }, [])
          return [state, setEnabled]
        }
        const disposeEntry = () => {
          if (dispose) { dispose(); dispose = null }
          registered = false
        }
        return { sync, setEnabled, useEnabled, disposeEntry }
      }
      // v0.39 快捷入口收敛为三个（用户点名）：重启/额度查询/会话管理，各自独立开关、默认关。
      // 技能与子代理的左列入口撤销（维护页内仍有完整功能）；存储键统一迁到 shortcut-* 命名。
      const restartNavToggle = createNavEntryToggle({ storageKey: 'dsh-service-shortcut-restart', legacyStorageKey: 'dsh-service-restart-nav', sectionId: 'dsh-service-restart', order: 499, labelKey: 'nav.restart', renderContent: () => React.createElement(RestartSection, { standalone: true }) })
      const quotaNavToggle = createNavEntryToggle({ storageKey: 'dsh-service-shortcut-quota', legacyStorageKey: 'dsh-service-quota-nav', sectionId: 'dsh-service-quota', order: 498, labelKey: 'tabs.quota', feature: 'quotaLookup', renderContent: () => React.createElement(QuotaSection, null) })
      const modelsNavToggle = createNavEntryToggle({ storageKey: 'dsh-service-shortcut-models', legacyStorageKey: 'dsh-service-models-nav', sectionId: 'dsh-service-models', order: 497, labelKey: 'tabs.models', renderContent: () => React.createElement(ModelsSection, { SubagentSection, FallbackSection: mainModelFallback.SettingsSection }) })
      const sessionsNavToggle = createNavEntryToggle({ storageKey: 'dsh-service-shortcut-sessions', legacyStorageKey: 'dsh-service-sessions-nav', sectionId: 'dsh-service-sessions', order: 495, labelKey: 'tabs.sessions', feature: 'sessionManager', renderContent: () => React.createElement(SessionsSection, { standalone: true }) })
      // ── 批量补全共享状态：跨标签/设置面板开关存活（宿主任务本身不随 UI 停止）──
      // ── 批量补全共享状态：正文已抽至 src/client/skills-batch-shared.js（工厂作用域分片）；
      // 工厂调用点在「技能管理」段 resolveSkillModelChoice 定义之后（模型目录三件套按值传入）。
      // 会话边沿通知：running→idle 记一次任务结束；pendingInteraction 出现记一次需要确认。
      // 数据源是客户端运行时的会话列表快照（订阅推送）；首个快照只建立基线，重连后重建基线，二者都不响铃。
      // NOTIFY_KIND_KEYS 与 fireNotification 已并入 src/client/notification-service.js（见上方解构）。
      const getModelDirectories = () => {
        try {
          if (typeof ctx.get === 'function') return ctx.get('modelDirectories')
        } catch (_) {}
        return undefined
      }
      // 会话活跃态（sessions.list 快照派生，订阅推送更新）：任务通知与额度圆环的活跃供应商集合共享这一事实源。
      // 两项都关闭时彻底摘除订阅；任一重新开启时重新建立当前快照基线，不补发关闭期间的旧边沿。
      const sessionActivity = { runningSessionIds: new Set() }
      const mainModelFallback = createMainModelFallback({ serviceTimer, ctx, rpcCall, getModelDirectories, t, useTranslation, useFeatures })
      ctx.effect(() => mainModelFallback.start(), 'dsh-service main model quota fallback menu')
      ctx.effect(() => observeFallbackSwapNotifications({ serviceTimer, ctx, rpcCall, t, featureEnabled, featureScope, notifyState,
        subscribeNotify, notifyPermissionGranted, fireNotification }), 'dsh-service quota fallback notifications')
      // 会话活跃观察已抽至 src/client/session-activity.js。

      // ── 版本/重启流子系统：已整段抽至 src/client/version-restart.js（工厂作用域分片，
      // 清单见 scripts/client-source.mjs）。返回值解构回原名供 ServicePanel/导航入口/覆盖层消费；
      // upgradeInFlight/runtimeEnvState 两个 let 经访问器跨界（见下方调用点的 is/set/get 改写）。
      const { RestartOverlay, RestartSection, compareSemver, fetchVersionSnapshot, refreshVersionSnapshot, startRecovery, useInstalledVersion, useRestartFlow, useRuntimeEnv, isUpgradeInFlight, setUpgradeInFlight, getRuntimeEnvState } = createVersionRestartFlow({ serviceTimer, ctx, rpcCall, t, useTranslation, restartNavToggle, SvcPageHeader, SvcSectionHeader, SvcShortcutToggle })
      const { CleanupSection } = createSpaceCleanup({ serviceTimer, rpcCall, useTranslation, SvcPageHeader, SvcSectionHeader, ctx })

      // ── 额度核心：已整段抽至 src/client/quota-core.js（工厂作用域分片，清单见
      // scripts/client-source.mjs）。返回值解构回原名供 RemoteQuotaCard/峰谷时段等消费。
      const { QUOTA_KIND_OPTIONS, acquireQuotaLoop, applyQuotaCardOrder, formatClockTime, formatShortDate, humanizeDuration, subscribeQuotaCards, commitQuotaCards, resetQuotaCards, ensureQuotaCardsSynced, quotaWindowDisplayLabel, quotaWindowPartsText, quotaWindowValueText, readQuotaCardHidden, readQuotaCardOrder, releaseQuotaLoop, quotaExtractBalance, resolveBalanceBaseline, setManualBalanceBaseline, computeBalanceGaugeState, fetchQuotaSnapshot } = createQuotaCore({ serviceTimer, ctx, rpcCall, featureEnabled, getModelDirectories, sessionActivity, createSectionBackendSync, SETTINGS_NAV_MAX_ITEMS, formatCompactCount })
      createSessionActivityObserver({ ctx, sessionActivity, t, featureEnabled, featureScope, notifyState, fireNotification, NOTIFY_KIND_KEYS })

      // 完整本地日期时间（含秒）：额度更新时间与倒计时悬停提示共用。只把已经成功的时间戳
      // 交给它；请求发起时刻不得冒充成功时刻。
      function formatLocalDateTime(timestamp) {
        const date = new Date(timestamp)
        if (!Number.isFinite(date.getTime())) return ''
        const digits = (value) => String(value).padStart(2, '0')
        return `${date.getFullYear()}-${digits(date.getMonth() + 1)}-${digits(date.getDate())} ${digits(date.getHours())}:${digits(date.getMinutes())}:${digits(date.getSeconds())}`
      }
      function formatLocalDateTimeWithWeekday(timestamp) {
        const date = new Date(timestamp)
        if (!Number.isFinite(date.getTime())) return ''
        const zh = currentUiLocale() === 'zh'
        let weekday = ''
        try {
          weekday = new Intl.DateTimeFormat(zh ? 'zh-CN' : 'en-US', { weekday: 'long' }).format(date)
        } catch (_) {}
        const base = formatLocalDateTime(timestamp)
        if (weekday === '') return base
        const split = base.indexOf(' ')
        return zh ? `${base.slice(0, split)} ${weekday} ${base.slice(split + 1)}` : `${weekday}, ${base}`
      }

      // 概览与额度卡共用同一枚 15px 单色刷新图标与同一套原位反馈按钮。
      const refreshGlyph = () => React.createElement('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        React.createElement('path', { d: 'M20 5v6h-6 M20 11a8 8 0 1 0-1.6 6' }))
      const refreshCheckGlyph = () => React.createElement('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        React.createElement('path', { d: 'M20 6 9 17l-5-5' }))
      const refreshWarnGlyph = () => React.createElement('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        React.createElement('path', { d: 'M12 3 2.6 20h18.8L12 3z' }),
        React.createElement('path', { d: 'M12 9v5' }),
        React.createElement('circle', { cx: 12, cy: 17.2, r: 0.9, fill: 'currentColor', stroke: 'none' }))
      function refreshButtonNode(options = {}) {
        const { testId, title, ariaLabel, busy, disabled, phase, failureMessage, onClick, className, translate } = options
        const t = typeof translate === 'function' ? translate : (key) => key
        const isBusy = busy === true || phase === 'spinning'
        const baseTitle = typeof title === 'string' ? title : ''
        const reason = typeof failureMessage === 'string' && failureMessage !== '' ? failureMessage : ''
        const shownTitle = phase === 'error' && reason !== '' ? `${baseTitle} · ${reason}` : baseTitle
        const statusText = phase === 'spinning'
          ? t('refresh.status.refreshing')
          : phase === 'success'
            ? t('refresh.status.success')
            : phase === 'error'
              ? (reason !== '' ? t('refresh.status.failed', { reason }) : t('refresh.status.failedUnknown'))
              : ''
        const icon = isBusy || phase === 'idle' || phase === undefined || phase === null
          ? refreshGlyph()
          : phase === 'success' ? refreshCheckGlyph() : refreshWarnGlyph()
        return React.createElement('button', {
          type: 'button',
          'data-testid': testId,
          title: shownTitle,
          'aria-label': ariaLabel || shownTitle,
          'aria-busy': isBusy ? 'true' : 'false',
          // 请求中不设原生 disabled：否则正在这个按钮上的键盘焦点会丢。用 aria-disabled
          // 与 onClick 守卫阻止重入；真正不可用（暂停、配置写入中）仍保留原生 disabled。
          disabled: disabled === true,
          'aria-disabled': (disabled === true || isBusy) ? 'true' : 'false',
          'data-refresh-phase': phase || 'idle',
          'data-refresh-busy': isBusy ? 'true' : 'false',
          className: `dshsvc-refresh-btn${className ? ` ${className}` : ''}`,
          onClick: (event) => {
            if (disabled === true || isBusy) return
            if (typeof onClick === 'function') onClick(event)
          },
        }, icon, React.createElement('span', {
          role: 'status',
          'aria-live': 'polite',
          'aria-atomic': 'true',
          'data-testid': `${testId}-status`,
          style: { position: 'absolute', width: '1px', height: '1px', padding: 0, margin: '-1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 },
        }, statusText))
      }
      // 手动刷新反馈（概览 / 额度卡各自持有）：旋转 → 成功对勾约 1 秒 → 恢复；
      // 失败保留警示与原因；只由手动触发，自动刷新不会亮对勾；销毁清计时器；旧响应按 token 丢弃。
      // 所有 id 账本用 Map：id 可含 provider 名，绝不落普通对象原型键。
      function useRefreshFeedback() {
        const [states, setStates] = useState(() => new Map())
        const timersRef = useRef(new Map())
        const tokensRef = useRef(new Map())
        const phasesRef = useRef(new Map())
        const mountedRef = useRef(true)
        const clearTimer = (id) => {
          const disposer = timersRef.current.get(id)
          if (typeof disposer === 'function') {
            try { disposer() } catch (_) {}
            timersRef.current.delete(id)
          }
        }
        useEffect(() => {
          // StrictMode 会 setup→cleanup→setup：setup 必须把 mounted 置回 true，否则运行期
          // 永远认为已卸载。token 账本在 cleanup 中只递增不重置，避免旧请求与新请求同号（ABA）。
          mountedRef.current = true
          return () => {
            mountedRef.current = false
            for (const id of [...timersRef.current.keys()]) clearTimer(id)
            for (const id of [...tokensRef.current.keys()]) tokensRef.current.set(id, (tokensRef.current.get(id) || 0) + 1)
            phasesRef.current = new Map()
          }
        }, [])
        const setPhase = (id, phase, message) => {
          phasesRef.current.set(id, phase)
          setStates((previous) => {
            const next = new Map(previous)
            next.set(id, { phase, message: message || '' })
            return next
          })
        }
        const run = async (id, action, options = {}) => {
          if (options.disabled === true || options.busy === true || phasesRef.current.get(id) === 'spinning') return false
          const token = (tokensRef.current.get(id) || 0) + 1
          tokensRef.current.set(id, token)
          clearTimer(id)
          setPhase(id, 'spinning', '')
          let outcome
          try {
            outcome = await action()
          } catch (_) {
            outcome = { ok: false }
          }
          if (!mountedRef.current || tokensRef.current.get(id) !== token) return false
          // 同一数据的另一入口已发起请求：按「跳过」处理，既不重复取数，也不误报失败/成功。
          if (outcome !== null && typeof outcome === 'object' && outcome.skipped === true) {
            setPhase(id, 'idle', '')
            return false
          }
          if (outcome === true || outcome?.ok === true) {
            setPhase(id, 'success', '')
            timersRef.current.set(id, serviceTimer.timeout(() => {
              timersRef.current.delete(id)
              if (mountedRef.current && tokensRef.current.get(id) === token && phasesRef.current.get(id) === 'success') setPhase(id, 'idle', '')
            }, 1000))
            return true
          }
          const reason = outcome !== null && typeof outcome === 'object' && typeof outcome.message === 'string' ? outcome.message : ''
          setPhase(id, 'error', reason || (typeof options.failureMessage === 'string' ? options.failureMessage : ''))
          return false
        }
        const phaseOf = (id) => (states.get(id)?.phase || 'idle')
        const messageOf = (id) => (states.get(id)?.message || '')
        return { run, phaseOf, messageOf }
      }

      // ─── 峰谷时段（v0.25 deepseek，v1.3.1 起扩表到 zai-coding-cn）─────────────
      // 各家计费口径同族：非高峰时段按高峰价格的一半计/抵扣。北京时间固定 UTC+8 无夏令时：
      // nowMs 平移 8h 后读 UTC 字段即得。segments = 高峰分钟区间（当日分钟数，北京零点起算），
      // 仅周一至周五生效；两家周六日全天空闲。captionKey 指向各自的规则说明词典键。
      // 用 null 原型表防 kind 撞上 Object.prototype 键名（constructor 等）。
      //
      // holidays：**是否为该 kind 叠加「中国法定节假日全天算空闲」**。只有 DeepSeek 官方定价页
      // 有此口径（脚注：北京时间周一至周五「不含中国法定节假日」9:00-12:00、14:00-18:00 为高峰）；
      // 智谱 GLM Coding Plan 的官方口径只看星期（每周一至周五 14:00-18:00），**不得**跟着变。
      // 调休上班的周末仍算空闲是两家共同的既有行为：判定从不查「工作日」概念，只在周一至周五
      // 里剔除法定节假日，故本次唯一增量是「工作日里的假期整天转空闲」，不存在反向案例。
      const QUOTA_PEAK_SCHEDULES = Object.assign(Object.create(null), {
        // DeepSeek 开放平台：高峰 = 9:00–12:00、14:00–18:00，**不含中国法定节假日**（官方定价页）。
        deepseek: { segments: [[540, 720], [840, 1080]], captionKey: 'quota.peak.caption', holidays: true },
        // 智谱 GLM Coding Plan：高峰 = 14:00–18:00（官方套餐概览：非高峰时段模型调用按基础积分的 50% 抵扣）。
        'zai-coding-cn': { segments: [[840, 1080]], captionKey: 'quota.peak.caption.zai', holidays: false },
      })
      const QUOTA_PEAK_COLOR = '#f0952f'
      const QUOTA_PEAK_IDLE_COLOR = 'var(--dsw-alias-state-success-primary)'
      const QUOTA_PEAK_TICK_MS = 30000
      // 换挡倒计时用数字钟时刻（formatBeijingClockTime），无 boundary 类词典键。
      // 色带无外部刻度：只画两段——当前时段剩余 + 下一个相反时段（可跨天，用户点名隐藏
      // 过去时间），左缘细标线即当前时刻，段内短词「忙时/闲时」过窄自动隐藏。
      function beijingCivilParts(nowMs) {
        const shifted = new Date(nowMs + 8 * 3600 * 1000)
        return { dayIndex: shifted.getUTCDay(), minutesOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() }
      }
      // 峰谷扫描的最大天数：**由数据覆盖范围推导**而不是固定魔法数——长假可达 9 天
      // （2026 春节 2/15–2/23），旧的「扫 7 天必然覆盖」不变量在有节假日维度后不再成立，
      // 会让 flips 为空、倒计时整块不渲染（静默缺失）。生成表里最晚覆盖年份的年末
      // + 元旦高峰边界所需天数，并保证退化为纯星期判定时仍 ≥ 8（覆盖「周五最后一个
      // 边界点后下个翻转在周一」）。
      const QUOTA_PEAK_SCAN_DAYS = (() => {
        let latest = 0
        const years = Array.isArray(HOLIDAY_DATA?.years) ? HOLIDAY_DATA.years : []
        for (const year of years) {
          const value = Number(year)
          if (Number.isFinite(value) && value > latest) latest = value
        }
        if (latest === 0) return 8
        // 覆盖年全年 + 跨年到下一个元旦高峰边界（约 8 天）留足余量。
        return Math.max(8, Math.ceil((new Date(Date.UTC(latest, 11, 31)).getTime() - Date.now()) / 86400000) + 8)
      })()
      // ── 节假日集合：生成表（构建期内联，见 scripts/generate-holidays.mjs），唯一事实源 ──
      // 生成物只含**已由国务院公告确认**的年份。未覆盖年份**不查节假日**（退回纯星期判定）
      // ——静态表空数据必须表现为「没有信息」而不是「没有假期」，否则等于把未知伪装成已知；
      // 降级状态由说明行的附加提示说出来。曾有「月历点选即改」的配置补丁层，已整层取消：
      // 判定只认生成表，不再读任何用户配置（历史遗留的补丁键/配置区块被直接无视）。
      const quotaHolidayYears = new Set(Array.isArray(HOLIDAY_DATA?.years) ? HOLIDAY_DATA.years.map((year) => String(year)) : [])
      const quotaHolidayGenerated = HOLIDAY_DATA?.offDays && typeof HOLIDAY_DATA.offDays === 'object' ? HOLIDAY_DATA.offDays : {}
      /** 北京日历日的 `YYYY-MM-DD`。 */
      function beijingDateKey(nowMs) {
        const shifted = new Date(nowMs + 8 * 3600 * 1000)
        const digits = (value) => String(value).padStart(2, '0')
        return `${shifted.getUTCFullYear()}-${digits(shifted.getUTCMonth() + 1)}-${digits(shifted.getUTCDate())}`
      }
      /** 该北京年是否有节假日数据（生成表覆盖年）。无数据 → 退回纯星期判定，
       * 并由说明行的降级提示把「这是估算」说出来。 */
      function quotaHolidayDataCovers(yearKey) {
        return quotaHolidayYears.has(yearKey)
      }
      /** 该北京日历日是否算放假日（生成表说了算）。 */
      function quotaIsHolidayDate(dateKey) {
        return typeof quotaHolidayGenerated[dateKey] === 'string'
      }
      function quotaIsPeakMinute(schedule, nowMs) {
        const civil = beijingCivilParts(nowMs)
        if (civil.dayIndex === 0 || civil.dayIndex === 6) return false
        // 法定节假日全天算空闲：只在数据覆盖该年时才生效——未覆盖年份退回星期判定，并由
        // 卡片上的降级提示把「这是估算」说出来（绝不静默显示一个可能错的忙/闲）。
        if (schedule.holidays === true) {
          const dateKey = beijingDateKey(nowMs)
          if (quotaHolidayDataCovers(dateKey.slice(0, 4)) && quotaIsHolidayDate(dateKey)) return false
        }
        return schedule.segments.some(([start, end]) => civil.minutesOfDay >= start && civil.minutesOfDay < end)
      }
      /** 从当前时刻起收集前 count 个峰谷切换时刻（毫秒，升序）。
       * 候选翻转点 = 当日高峰边界 + 次日的零点，逐点比较状态是否翻转——周末与法定节假日
       * 没有边界点，其「整段空闲」由零点处的状态比较兜住。扫描上界 QUOTA_PEAK_SCAN_DAYS
       * 覆盖最长假期（9 天），长假期间不会再出现 flips 为空、倒计时整块消失的情形。 */
      function quotaUpcomingFlips(schedule, nowMs, count) {
        const shifted = new Date(nowMs + 8 * 3600 * 1000)
        shifted.setUTCHours(0, 0, 0, 0)
        const beijingDayStart = shifted.getTime() - 8 * 3600 * 1000
        const boundariesPerDay = schedule.segments.flat()
        const flips = []
        let previous = quotaIsPeakMinute(schedule, nowMs)
        for (let dayOffset = 0; dayOffset <= QUOTA_PEAK_SCAN_DAYS && flips.length < count; dayOffset++) {
          const dayStart = beijingDayStart + dayOffset * 86400000
          const candidates = boundariesPerDay.map((minute) => dayStart + minute * 60000)
          candidates.push(dayStart + 86400000)
          for (const candidate of candidates) {
            if (candidate <= nowMs) continue
            const current = quotaIsPeakMinute(schedule, candidate)
            if (current === previous) continue
            flips.push(candidate)
            previous = current
            if (flips.length >= count) return flips
          }
        }
        return flips
      }
      function formatBeijingClockTime(ms) {
        const shifted = new Date(ms + 8 * 3600 * 1000)
        const digits = (value) => String(value).padStart(2, '0')
        return `${digits(shifted.getUTCHours())}:${digits(shifted.getUTCMinutes())}`
      }

      /** 峰谷块显隐判定：kind 命中峰谷时段表且有窗口数据（额度卡与圆环面板共用一处口径）。
       * 返回命中的 schedule（segments + captionKey），未命中返回 null。 */
      function quotaPeakScheduleFor(row, windows) {
        if (Array.isArray(windows) === false || windows.length === 0) return null
        return QUOTA_PEAK_SCHEDULES[row?.kind] ?? null
      }

      /** 峰谷提示块（kind 对应时段表见 QUOTA_PEAK_SCHEDULES，当前 deepseek 与 zai-coding-cn）：
       * 当前状态徽标 + 数字钟换挡倒计时、两段式峰谷色带（橙=高峰、绿=空闲；当前时段剩余 +
       * 下一个相反时段，可跨天）、左缘细标线即当前时刻，规则说明行可选。额度卡与圆环面板共用，
       * 圆环面板窄所以不渲染说明行（showCaption:false）。schedule 必传（由 quotaPeakScheduleFor 判定）。
       * 时刻推进用 serviceTimer 自续链而非 setInterval：测试桩里不会留真实定时器挂住进程，卸载即断链。
       * 说明行在节假日数据未覆盖当前年份时追加一条降级提示——「按工作日估算」必须让用户看见，
       * 否则等于把一次可能算错的忙/闲伪装成确定结论。 */
      function QuotaPeakTimeline({ showCaption, schedule }) {
        const translate = useTranslation()
        // 测试桩的 useState 不调用函数式初始化器，直接传值（多算一次 Date.now 无副作用）。
        const [now, setNow] = useState(Date.now())
        useEffect(() => {
          let disposed = false
          let disposer = null
          const tick = () => {
            if (disposed) return
            disposer = serviceTimer.timeout(() => {
              setNow(Date.now())
              tick()
            }, QUOTA_PEAK_TICK_MS)
          }
          tick()
          return () => {
            disposed = true
            if (disposer !== null && disposer !== undefined) disposer()
          }
        }, [])
        const inPeak = quotaIsPeakMinute(schedule, now)
        const flips = quotaUpcomingFlips(schedule, now, 2)
        const nextFlip = flips[0] ?? null
        const accentColor = inPeak ? QUOTA_PEAK_COLOR : QUOTA_PEAK_IDLE_COLOR
        const stateLabel = translate(inPeak ? 'quota.peak.nowPeak' : 'quota.peak.nowIdle')
        // 降级提示：节假日维度只属于声明了 holidays 的 kind（当前仅 deepseek），且只在数据
        // 覆盖当前北京年时生效；未覆盖年份忙/闲退回纯星期判定，必须说清这是估算。
        // （节假日不做任何专门显示——假期语境只存在于说明行，判定层静默生效。）
        const holidayDateKey = beijingDateKey(now)
        const degraded = schedule.holidays === true && !quotaHolidayDataCovers(holidayDateKey.slice(0, 4))
        // pctOf 复用 /1440 归一：传入「权重占比 ×1440」得到百分比（保留 4 位小数）。
        const pctOf = (minute) => Math.round((minute / 1440) * 1000000) / 10000
        return React.createElement('div', { 'data-testid': 'quota-peak-timeline', style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px', minHeight: '16px' } },
            React.createElement('span', {
              'data-testid': 'quota-peak-state',
              'data-in-peak': String(inPeak),
              // nowrap + flexShrink:0：容器过窄时整块折行，绝不把文字挤成一列竖排（用户点名）。
              style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', lineHeight: '16px', color: accentColor, whiteSpace: 'nowrap', flexShrink: 0 },
            },
            React.createElement('span', { style: { width: '7px', height: '7px', ...fullRound('50%'), background: accentColor, flexShrink: 0 } }),
            stateLabel),
            nextFlip !== null ? React.createElement('span', {
              'data-testid': 'quota-peak-next',
              style: { marginLeft: 'auto', fontSize: '12px', lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' },
            }, translate(inPeak ? 'quota.peak.untilIdle' : 'quota.peak.untilPeak', {
              time: formatBeijingClockTime(nextFlip),
              dur: humanizeDuration(nextFlip - now, translate),
            })) : null),
          React.createElement('div', {
            'data-testid': 'quota-peak-bar',
            style: { position: 'relative', height: '18px', ...fullRound(999), overflow: 'hidden', background: 'var(--dsw-alias-interactive-bg-hover)' },
          },
          // 两段式（用户点名）：第一段 = 当前时段剩余，第二段 = 下一个相反时段（可跨天），
          // 宽度按实际时长比例；段内只标「忙时/闲时」，过窄自动隐藏（精确时刻在倒计时与说明行）。
          (flips.length > 0 ? [
            { peak: inPeak, weight: flips[0] - now },
            ...(flips.length > 1 ? [{ peak: !inPeak, weight: flips[1] - flips[0] }] : []),
          ] : [{ peak: inPeak, weight: 1 }]).map((segment, index, all) => {
            const totalWeight = all.reduce((sum, part) => sum + part.weight, 0)
            const widthPct = pctOf(segment.weight / totalWeight * 1440)
            return React.createElement('span', {
              key: index,
              'data-testid': `quota-peak-segment-${index}`,
              'data-peak': String(segment.peak),
              style: { position: 'absolute', top: 0, bottom: 0, left: `${index === 0 ? 0 : pctOf(all[0].weight / totalWeight * 1440)}%`, width: `${widthPct}%`, background: segment.peak ? QUOTA_PEAK_COLOR : QUOTA_PEAK_IDLE_COLOR, overflow: 'hidden' },
            },
            widthPct >= 11 ? React.createElement('span', { style: { position: 'absolute', inset: 0, textAlign: 'center', fontSize: '12px', lineHeight: '18px', fontWeight: 600, color: 'var(--dsh-svc-text)', background: 'color-mix(in srgb,var(--dsh-svc-card-bg) 72%, transparent)' } }, translate(segment.peak ? 'quota.peak.tag.peak' : 'quota.peak.tag.idle')) : null)
          }),
          // 左缘细标线即「当前」时刻（原移动圆点在 now 起点域下恒在左缘，退化为标线）。
          React.createElement('span', {
            'data-testid': 'quota-peak-now',
            style: { position: 'absolute', top: 0, bottom: 0, left: 0, width: '3px', borderRadius: '3px', background: 'var(--dsw-specific-menu)' },
          })),
          showCaption === true ? React.createElement('details', { style: { marginTop: '4px', fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)' } },
            React.createElement('summary', { className: 'dshsvc-rate-summary', style: { cursor: 'pointer', alignContent: 'center' } }, translate('quota.peak.rules')),
            React.createElement('div', { 'data-testid': 'quota-peak-caption', style: { marginTop: '4px' } }, translate(schedule.captionKey))) : null,
          showCaption === true && degraded ? React.createElement('div', {
            'data-testid': 'quota-peak-caption-degraded',
            style: { fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary)', marginTop: '2px' },
          }, translate('quota.peak.caption.degraded', { year: holidayDateKey.slice(0, 4) })) : null)
      }

      /**
       * 手录重置卡的到期时刻（毫秒）：与宿主 `resetCardExpiryMs` 同口径——
       * 带时刻的串按真实时刻；纯日期（`YYYY-MM-DD`）顺延到当日 23:59:59.999（当天仍有效）；
       * 缺失/无法解析 → null（永不过期）。
       */
      function resetCardExpiryMs(expiresAt) {
        if (typeof expiresAt !== 'string') return null
        const raw = expiresAt.trim()
        if (raw === '') return null
        // 纯日期必须取浏览器本地日末，不能用 UTC 零点加 24h（DST 日可能只有 23/25 小时）。
        const parsed = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59.999` : raw)
        return Number.isFinite(parsed) ? parsed : null
      }

      /** 手录重置卡的统一文案与过期态：卡片行与圆环面板共用。v0.20 起免次数。 */
      function resetCardContent(card, translate) {
        const rawExpiry = typeof card.expiresAt === 'string' && card.expiresAt.trim() !== '' ? card.expiresAt.trim() : ''
        const at = resetCardExpiryMs(rawExpiry)
        const expired = at !== null && at < Date.now()
        let expiryPart = ''
        if (rawExpiry !== '') {
          let shown = rawExpiry
          if (at !== null) {
            shown = rawExpiry.length > 10 ? `${formatShortDate(at)} ${formatClockTime(at)}` : formatShortDate(at)
            shown = expired
              ? `${shown} ${translate('quota.resetCard.expired')}`
              : translate('quota.resetCard.expires', { date: shown })
          }
          expiryPart = shown
        }
        const labelSuffix = typeof card.label === 'string' && card.label !== '' ? ` · ${card.label}` : ''
        return {
          expired,
          title: `${translate('quota.resetCard.title')}${labelSuffix}`,
          expiry: expiryPart,
          // 重置卡是「类别」不是「状态」：图标染成绿色提示这是重置卡（视觉锚点），
          // 文字保持中性可读；过期时图标随行文字一起转警示色。用令牌而非硬编码绿色，
          // 深色模式自动跟随。
          iconColor: expired ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)',
          textColor: expired ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-label-secondary)',
        }
      }
      /**
       * 重置卡排序：**最近要到期的排最前**。未过期且能解析出时刻的按升序在前；
       * 已过期 / 无到期时刻的排到末尾（各自内部保持原序，稳定）。「只显示最近一张」即取首个。
       */
      function orderResetCardsByNearest(resetCards, now = Date.now()) {
        const list = Array.isArray(resetCards) ? resetCards : []
        return list
          .map((card, index) => {
            const at = resetCardExpiryMs(card?.expiresAt)
            return { card, index, key: at !== null && at >= now ? at : Number.POSITIVE_INFINITY }
          })
          .sort((a, b) => (a.key - b.key) || (a.index - b.index))
          .map((entry) => entry.card)
      }

      /**
       * 重置卡按账号归组（两处面板共用）：provider 级（无 account）归一组，账号级各归一组。
       * 组序：provider 级在前，账号按首次出现序。组内按「最近要到期」排序。
       */
      function groupResetCards(resetCards, now = Date.now()) {
        if (!Array.isArray(resetCards) || resetCards.length === 0) return []
        const groups = []
        const indexByKey = new Map()
        for (const card of resetCards) {
          const account = typeof card?.account === 'string' ? card.account.trim() : ''
          const key = account === '' ? '\u0000provider' : account
          let slot = indexByKey.get(key)
          if (slot === undefined) {
            slot = groups.length
            indexByKey.set(key, slot)
            groups.push({ account, cards: [] })
          }
          groups[slot].cards.push(card)
        }
        for (const group of groups) group.cards = orderResetCardsByNearest(group.cards, now)
        return groups
      }

      function quotaErrorMessage(code, translate) {
        const key = `quota.error.${code}`
        const text = translate(key)
        return text === key ? translate('quota.error.unknown') : text
      }
      /**
       * 统一错误行（v1.5.2）：稳定错误码查词典取主文案，`http-status:401` 这类后缀状态码、
       * 宿主下发的渠道事实（多候选链的失败端点 / CPA 的失败账号）与上游原话统一按
       * 「主文案 (HTTP 401 · api.z.ai · 账号 · 上游原话)」拼装，末尾附自动重试时刻。
       * 额度卡与圆环面板共用这一处，渠道之间不再各写一套提示。
       * `manualOnly`（确定性失败已转手动）：自动重试已停，末尾改报「自动重试已暂停」——
       * 此时宿主不会到点自动打上游，再显示「{time} 后可重试」就是假承诺。
       */
      function quotaErrorLine(row, translate) {
        const code = typeof row?.errorCode === 'string' ? row.errorCode : ''
        const colon = code.indexOf(':')
        const family = colon === -1 ? code : code.slice(0, colon)
        const status = colon === -1 ? '' : code.slice(colon + 1)
        const facts = [
          /^\d{3}$/.test(status) ? `HTTP ${status}` : undefined,
          typeof row?.errorEndpoint === 'string' && row.errorEndpoint !== '' ? row.errorEndpoint : undefined,
          typeof row?.errorAccount === 'string' && row.errorAccount !== '' ? row.errorAccount : undefined,
          typeof row?.errorDetail === 'string' && row.errorDetail !== '' ? row.errorDetail : undefined,
        ].filter((part) => part !== undefined)
        const retrySuffix = row?.manualOnly === true
          ? ` · ${translate('quota.manualOnly')}`
          : typeof row?.nextAllowedAt === 'number' && row.nextAllowedAt > Date.now()
            ? ` · ${translate('quota.retryAt', { time: formatClockTime(row.nextAllowedAt) })}`
            : ''
        return `${quotaErrorMessage(family, translate)}${facts.length > 0 ? ` (${facts.join(' · ')})` : ''}${retrySuffix}`
      }
      /** 弹窗/卡片共用的横向进度条。默认已用口径（≥80% 警黄）；remaining 口径数值即剩余%，≤20% 才警黄。 */
      function quotaBar(testId, percent, height, remainingBasis) {
        const warning = remainingBasis === true ? percent <= 20 : percent >= 80
        return React.createElement('div', {
          'data-testid': testId,
          style: { height, ...fullRound(999), background: 'var(--dsw-alias-interactive-bg-hover)', overflow: 'hidden' },
        },
        React.createElement('div', {
          style: { height: '100%', width: `${Math.max(0, Math.min(100, percent))}%`, ...fullRound(999), background: warning ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)' },
        }))
      }
      /** 窗口行的统一渲染，圆环面板与额度卡共用（此前两处各写一份，配色/倒计时格式容易漂移）：
       * 百分比窗口三段式（标签+百分比 / 独立进度条 / 重置倒计时单独一行）；文本窗口（余额类）单行。
       * testid 约定：面板 quota-text|quota-window-bar|quota-reset-<id>；卡片 quota-card-window|bar|text|reset-<provider>-<id>。 */
      function renderQuotaWindowRow(window, translate, provider, showBasis = false) {
        const inCard = provider !== null && provider !== undefined
        // 标签可能很长（cliproxy 是「账号 · 窗口名」两段式）：标签溢出省略，百分比整体不换行、不被挤压。
        const labelText = quotaWindowDisplayLabel(window, translate)
        const labelStyle = inCard ? { minWidth: 0, fontSize: '14px', fontWeight: 600, overflowWrap: 'anywhere' } : { color: 'var(--dsw-alias-label-secondary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
        const valueStyle = { color: 'var(--dsw-alias-label-primary)', fontWeight: 500, fontVariantNumeric: 'tabular-nums', whiteSpace: inCard ? 'normal' : 'nowrap', flexShrink: inCard ? 1 : 0, minWidth: 0, overflowWrap: 'anywhere', textAlign: 'end', fontSize: inCard ? '14px' : undefined }
        // 重置倒计时（两种窗口共用）：文本窗也可能是周期性的（如订阅套餐的计费周期结束），
        // 早退会让 resetsAt 静默丢失，故与百分比窗走同一段渲染。
        let resetNode = null
        if (typeof window.resetsAt === 'string') {
          const at = Date.parse(window.resetsAt)
          const now = Date.now()
          if (Number.isFinite(at) && at > now) {
            const remaining = at - now
            const countdown = remaining < 60000
              ? translate('quota.resetImminent')
              : translate('quota.resetIn', { time: humanizeDuration(remaining, translate) })
            resetNode = React.createElement('div', {
              'data-testid': inCard ? `quota-card-reset-${provider}-${window.id}` : `quota-reset-${window.id}`,
              title: formatLocalDateTimeWithWeekday(at),
              style: { fontSize: '11px', lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)' },
            }, countdown)
          }
        }
        // 文本窗口：单值 text（余额/套餐名）或 parts 多段汇总（Workbuddy 网关的账号/区域用量）。
        const partsText = typeof window.text === 'string' ? null : quotaWindowPartsText(window, translate)
        if (typeof window.text === 'string' || partsText !== null) {
          return React.createElement('div', {
            key: window.id,
            ...(inCard ? { 'data-testid': `quota-card-window-${provider}-${window.id}` } : {}),
          },
          React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '10px', fontSize: '12px', lineHeight: '18px' } },
            React.createElement('span', { style: labelStyle, title: labelText }, labelText),
            React.createElement('span', {
              'data-testid': inCard ? `quota-card-text-${provider}-${window.id}` : `quota-text-${window.id}`,
              style: valueStyle,
            }, typeof window.text === 'string' ? window.text : partsText)),
          resetNode)
        }
        return React.createElement('div', {
          key: window.id,
          ...(inCard ? { 'data-testid': `quota-card-window-${provider}-${window.id}` } : {}),
        },
        React.createElement('div', { 'data-value': window.percent, style: { display: 'flex', flexWrap: inCard ? 'wrap' : 'nowrap', justifyContent: 'space-between', gap: '10px', fontSize: '12px', lineHeight: '18px' } },
          React.createElement('span', { style: labelStyle, title: labelText }, labelText),
          // stale（v1.3.1）：cliproxy 实时 api-call 失败时回退的 auth-files 快照窗口，宿主打标——
          // 没有徽标时缓存值与实时值在面板上不可区分，正是「额度一直停在昨天」观感的来源。
          React.createElement('span', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0, maxWidth: '100%' } },
            React.createElement('span', { style: valueStyle }, showBasis ? `${translate(window.remaining ? 'quota.panel.remaining' : 'quota.panel.used')} ` : null, quotaWindowValueText(window)),
            window.stale === true
              ? React.createElement('span', {
                  'data-testid': inCard ? `quota-card-stale-${provider}-${window.id}` : `quota-stale-${window.id}`,
                  title: translate('quota.window.staleTip'),
                  style: svcBadgeStyle('warning', { padding: '1px 7px', flexShrink: 0 }),
                }, translate('quota.window.stale'))
              : null)),
        quotaBar(inCard ? `quota-card-bar-${provider}-${window.id}` : `quota-window-bar-${window.id}`, window.percent, inCard ? '7px' : '4px', window.remaining === true),
        resetNode)
      }

      // v0.21.1 圆环弹窗窄视口居中：宿主事实（别再翻外壳源码）——composer 工具行容器带
      // container-type:inline-size（布局包含：fixed 后代的 containing block 是它而非视口），
      // 外层会话滚动体又是 overflow:hidden auto，挂在 conversation.input.right 的弹层在手机上
      // 必然被裁一半，CSS 覆盖救不了。唯一可靠解法是 portal 到 document.body 后 fixed 视口居中。
      // react-dom 在平台 seed 表内（官方附件插件同源用 createPortal），老外壳可能缺席：
      // 惰性尝试，拿不到就回落原锚定弹层（与 modelDirectories 同款可选依赖哲学）。
      let quotaCreatePortal = null
      try {
        const reactDom = require('react-dom')
        if (reactDom !== null && reactDom !== undefined && typeof reactDom.createPortal === 'function') {
          quotaCreatePortal = reactDom.createPortal
        }
      } catch (_) {
        quotaCreatePortal = null
      }

      /** 移动视口判定：与 v0.30 整体适配共用 1023px 断点；matchMedia 优先，
       * 缺席时 innerWidth 兜底。无 window（SSR/测试）一律宽视口，维持圆环上方锚定。 */
      function quotaNarrowViewport() {
        if (typeof window === 'undefined' || window === null) return false
        if (typeof window.matchMedia === 'function') {
          const query = window.matchMedia('(max-width: 1023px)')
          return typeof query.matches === 'boolean' ? query.matches : false
        }
        return typeof window.innerWidth === 'number' && window.innerWidth <= 1023
      }

      /** 从模型名称推断上游产品家族（CPA 多账号适配路由）：
       * - claude / gpt-oss -> 'claude'
       * - gemini -> 'gemini'
       * - codex / gpt / chatgpt / o1 / o3 -> 'codex' */
      function inferModelFamily(modelId) {
        if (typeof modelId !== 'string' || modelId.trim() === '') return null
        const m = modelId.trim().toLowerCase()
        if (m.includes('claude') || m.includes('gpt-oss')) return 'claude'
        if (m.includes('gemini')) return 'gemini'
        if (m.includes('codex') || m.includes('gpt') || m.includes('chatgpt') || /(?:^|[-_/])o[134](?:[-_/]|$)/.test(m)) return 'codex'
        return null
      }

      /** 模型 id 的区域前缀：中转网关用 `<realm>:<model>`（如 `cn:deepseek-v4.1-flash`）标记走哪个区域。
       * 圆环据此挑「当前模型所在区域」的油表——否则跨区域渠道里 100% 的 global 会一直压过正在用的 cn。
       * 只解析前缀、不猜内容；没有前缀返回 null（回退到「最紧窗口」口径，老行为不变）。 */
      function inferModelRealm(modelId) {
        if (typeof modelId !== 'string') return null
        const match = modelId.trim().match(/^([A-Za-z][A-Za-z0-9_-]{0,31})\s*[:/]/)
        return match === null ? null : match[1].toLowerCase()
      }

      const CPA_FAMILIES = ['gemini', 'claude', 'codex']

      function windowFamily(window) {
        const key = String(window?.kindKey ? window.kindKey : (window?.id ?? '')).toLowerCase()
        if (key.includes('gemini')) return 'gemini'
        if (key.includes('claude') || key.includes('gpt-oss')) return 'claude'
        if (key.includes('codex') || key.includes('chatgpt')) return 'codex'
        return 'other'
      }

      function windowMatchesFamily(window, family) {
        if (!family) return true
        return windowFamily(window) === family
      }

      function groupWindowsByFamily(windows) {
        const map = new Map()
        for (const w of windows) {
          const fam = windowFamily(w)
          const list = map.get(fam) || []
          list.push(w)
          map.set(fam, list)
        }
        const groups = []
        for (const fam of [...CPA_FAMILIES, 'other']) {
          const list = map.get(fam)
          if (list && list.length > 0) {
            groups.push({ family: fam, windows: list })
          }
        }
        return groups
      }

      const quotaAccountName = (value) => typeof value === 'string' ? value.trim() : ''
      const quotaResetGroupKey = (provider, account) => JSON.stringify([provider, account])

      function localCalendarDate(date) {
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      }

      // ─── 大号精细带指针油表（展开面板用，#todo-77）─────────────────
      function QuotaBigFuelGauge(props) {
        const { balanceInfo, gaugeState, onCalibrate, translate } = props
        const [hoverCalibrate, setHoverCalibrate] = useState(false)
        const angle = gaugeState.needleAngle
        const symbol = balanceInfo.symbol
        const baselineText = `${symbol}${gaugeState.baseline.toFixed(2)}`
        const balanceText = balanceInfo.rawText

        return React.createElement('div', {
          'data-testid': 'quota-big-fuel-gauge',
          style: {
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            marginTop: '8px',
            marginBottom: '8px',
            padding: '10px 4px 8px',
            borderRadius: '10px',
            background: 'var(--dsw-alias-surface-l1, rgba(127, 127, 127, 0.05))',
            border: '1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.1))',
          },
        },
          React.createElement('svg', {
            viewBox: '0 0 180 96',
            width: '180',
            height: '96',
            style: { overflow: 'visible', display: 'block' },
            'aria-hidden': true,
          },
            // 底轨（全段背景）
            React.createElement('path', {
              d: 'M 25 82 A 65 65 0 0 1 155 82',
              fill: 'none',
              stroke: 'var(--dsw-alias-border-l2)',
              strokeWidth: '7',
              strokeLinecap: 'round',
            }),
            // 红色区段 (0% ~ 20%): 180° 到 144°
            React.createElement('path', {
              d: 'M 25 82 A 65 65 0 0 1 37.4 43.8',
              fill: 'none',
              stroke: 'var(--dsw-alias-state-error-primary)',
              strokeWidth: '7',
              strokeLinecap: 'round',
            }),
            // 黄色区段 (20% ~ 50%): 144° 到 90°
            React.createElement('path', {
              d: 'M 37.4 43.8 A 65 65 0 0 1 90 17',
              fill: 'none',
              stroke: 'var(--dsw-alias-state-warn-primary)',
              strokeWidth: '7',
            }),
            // 绿色区段 (50% ~ 100%): 90° 到 0°
            React.createElement('path', {
              d: 'M 90 17 A 65 65 0 0 1 155 82',
              fill: 'none',
              stroke: 'var(--dsw-alias-state-success-primary)',
              strokeWidth: '7',
              strokeLinecap: 'round',
            }),
            // E 标
            React.createElement('text', {
              x: '18',
              y: '86',
              fontSize: '11',
              fontWeight: '700',
              fill: 'var(--dsw-alias-state-error-primary)',
              textAnchor: 'end',
            }, 'E'),
            // F 标
            React.createElement('text', {
              x: '162',
              y: '86',
              fontSize: '11',
              fontWeight: '700',
              fill: 'var(--dsw-alias-state-success-primary)',
              textAnchor: 'start',
            }, 'F'),
            // 50% 顶部中点刻度线
            React.createElement('line', {
              x1: '90', y1: '17', x2: '90', y2: '23',
              stroke: 'var(--dsw-specific-menu)', strokeWidth: '1.5',
            }),
            // 轴心底座
            React.createElement('circle', {
              cx: '90',
              cy: '82',
              r: '7',
              fill: 'var(--dsw-alias-label-secondary)',
            }),
            // 指针组（以 90px 82px 为中心平滑旋转）
            React.createElement('g', {
              style: {
                transformOrigin: '90px 82px',
                transform: `rotate(${angle}deg)`,
                transition: 'transform 0.4s cubic-bezier(0.2, 0.8, 0.2, 1)',
              },
            },
              React.createElement('line', {
                x1: '90',
                y1: '82',
                x2: '90',
                y2: '26',
                stroke: 'var(--dsw-alias-label-primary)',
                strokeWidth: '2.4',
                strokeLinecap: 'round',
              }),
              React.createElement('circle', {
                cx: '90',
                cy: '27',
                r: '1.8',
                fill: gaugeState.color,
              })
            ),
            // 轴心中心圆点
            React.createElement('circle', {
              cx: '90',
              cy: '82',
              r: '3.5',
              fill: 'var(--dsw-specific-menu)',
            })
          ),
          // 数值与满额基准
          React.createElement('div', {
            style: {
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              marginTop: '-6px',
              gap: '2px',
            },
          },
            React.createElement('div', {
              'data-testid': 'quota-gauge-balance-text',
              style: {
                fontSize: '20px',
                fontWeight: 700,
                color: 'var(--dsw-alias-label-primary)',
                lineHeight: '26px',
              },
            }, balanceText),
            React.createElement('div', {
              style: {
                fontSize: '11px',
                color: gaugeState.color,
                fontWeight: 600,
              },
            }, translate('quota.gauge.ratio', { percent: gaugeState.ratio })),
            React.createElement('div', {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                marginTop: '4px',
                fontSize: '11px',
                color: 'var(--dsw-alias-label-tertiary)',
              },
            },
              React.createElement('span', null, `${translate('quota.gauge.baseline')}: ${baselineText}`),
              React.createElement('button', {
                type: 'button',
                'data-testid': 'quota-gauge-calibrate-btn',
                title: translate('quota.gauge.calibrateTip', { amount: balanceText }),
                onClick: onCalibrate,
                onMouseEnter: () => setHoverCalibrate(true),
                onMouseLeave: () => setHoverCalibrate(false),
                style: {
                  background: 'none',
                  border: 'none',
                  padding: '1px 4px',
                  fontSize: '11px',
                  color: 'var(--dsw-alias-brand-primary)',
                  cursor: 'pointer',
                  textDecoration: hoverCalibrate ? 'underline' : 'none',
                },
              }, `[${translate('quota.gauge.calibrate')}]`)
            )
          )
        )
      }

      function renderAgentQuota(provider, models, translate) {
        const row = quotaStore.getSnapshot().providers?.find((item) => item.provider === provider)
        if (!row?.adapted || row.enabled === false) return translate('subagent.dock.unsupported')
        const windows = row.windows ?? []
        const families = row.kind === 'cliproxy' ? models.map(inferModelFamily).filter(Boolean) : []
        const realms = models.map(inferModelRealm).filter(Boolean)
        const matched = windows.filter((item) => families.length ? families.some((family) => windowMatchesFamily(item, family))
          : item.kindKey === 'realm-daily-tokens' && realms.includes(String(item.label).trim().toLowerCase()))
        const visible = families.length || matched.length ? matched : windows
        return React.createElement('div', null,
          row.refreshing ? translate('quota.refreshing') : row.errorCode ? translate(visible.length ? 'subagent.dock.stale' : 'subagent.dock.quotaFailed') : !visible.length ? translate('subagent.dock.noQuota') : null,
          ...visible.map((item) => renderQuotaWindowRow(item, translate, null, true)))
      }

      function QuotaRing(props) {
        const translate = useTranslation()
        const [quota, setQuota] = useState(quotaStore.getSnapshot())
        useEffect(() => quotaStore.subscribe(() => setQuota(quotaStore.getSnapshot())), [])
        // 重置卡分区的展开态（v1.9.1）：默认收起，只显示每个账号最近要到期的那张。
        // 键为 `panel:<组序>`，与额度页管理列表的展开态互不影响。
        const [expandedResetGroups, setExpandedResetGroups] = useState(new Set())
        const toggleResetGroup = (key) => setExpandedResetGroups((current) => {
          const next = new Set(current)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
        // CPA 重置卡分区整体默认折叠：卡是手录的次要信息，弹窗里只留一行标题，
        // 点开标题才显示账号分组内容（非 CPA 行无标题，不折叠）。
        const [panelResetOpen, setPanelResetOpen] = useState(false)
        // 自愈（v1.1.2）：真实渲染器把 inject 产物按 (entry,binding) 缓存——刷新/首进
        // 旧会话时 directoryFor 可能因会话作用域尚未热身抛错，空 props 被缓存后圆环静默。
        // 注入失败也携带 sessionId；store 缺席时组件内按 serviceTimer 退避重试解析目录，
        // 成功即接管后续 effect（成功路径零变化，失败路径最多 7 次 ≈30s 后放弃）。
        const propsStore = props && props.directoryStore
        const sessionId = props && typeof props.sessionId === 'string' && props.sessionId !== '' ? props.sessionId : undefined
        const [retriedStore, setRetriedStore] = useState(null)
        const store = propsStore !== undefined && propsStore !== null ? propsStore : retriedStore
        useEffect(() => {
          if (propsStore !== undefined && propsStore !== null) return undefined
          if (sessionId === undefined) return undefined
          let stopped = false
          let dispose = null
          const RETRY_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000, 15000]
          const attempt = (round) => {
            if (stopped) return
            let models = null
            try {
              models = getModelDirectories()
            } catch (_) {
              models = null
            }
            // 服务彻底缺席（老版本 DSH）是永久条件：不重试、不挂定时器。
            if (models === undefined || models === null || typeof models.directoryFor !== 'function') return
            let next = null
            try {
              next = models.directoryFor(sessionId)
            } catch (_) {
              next = null
            }
            if (next !== null && next !== undefined && next.store !== undefined && next.store !== null) {
              setRetriedStore(next.store)
              try {
                const pending = next.load()
                if (pending && typeof pending.catch === 'function') pending.catch(() => {})
              } catch (_) {}
              return
            }
            if (round >= RETRY_DELAYS_MS.length) return
            dispose = serviceTimer.timeout(() => { dispose = null; attempt(round + 1) }, RETRY_DELAYS_MS[round])
          }
          attempt(0)
          return () => { stopped = true; if (dispose !== null) dispose() }
        }, [propsStore, sessionId])
        useEffect(() => {
          // 无 modelDirectories 服务（或条目 props 为空）：不启动轮询、不发 RPC、不渲染内容。
          if (!store) return undefined
          acquireQuotaLoop()
          return releaseQuotaLoop
        }, [store])
        const [directoryState, setDirectoryState] = useState(store ? store.getSnapshot() : null)
        useEffect(() => {
          if (!store) return undefined
          setDirectoryState(store.getSnapshot())
          return store.subscribe(() => setDirectoryState(store.getSnapshot()))
        }, [store])
        useEffect(() => {
          if (store && (directoryState === null || directoryState?.current == null) && props && typeof props.loadDirectory === 'function') props.loadDirectory()
        }, [store, directoryState, props && props.loadDirectory])
        const [open, setOpen] = useState(false)
        const rootRef = useRef(null)
        const panelRef = useRef(null)
        // 移动视口：弹层 portal 到 body，在对话区域下半部保持水平居中；宽视口保持圆环上方锚定。
        // matchMedia change 订阅让旋转/拖宽窗口时弹层几何实时迁移，open 态不丢。
        const [narrow, setNarrow] = useState(quotaNarrowViewport)
        useEffect(() => {
          if (typeof window === 'undefined' || window === null || typeof window.matchMedia !== 'function') return undefined
          const query = window.matchMedia('(max-width: 1023px)')
          const sync = () => setNarrow(query.matches)
          sync()
          if (typeof query.addEventListener === 'function') query.addEventListener('change', sync)
          else if (typeof query.addListener === 'function') query.addListener(sync)
          return () => {
            if (typeof query.removeEventListener === 'function') query.removeEventListener('change', sync)
            else if (typeof query.removeListener === 'function') query.removeListener(sync)
          }
        }, [])
        const [showAll, setShowAll] = useState(false)
        const provider = directoryState?.current?.provider ?? null
        const currentModel = directoryState?.current?.model ?? null
        const row = provider !== null ? (quota.providers || []).find((entry) => entry.provider === provider && entry.adapted === true && entry.enabled !== false) : null
        const allWindows = Array.isArray(row?.windows) ? row.windows : []

        // 当提供方是 cliproxy (CPA) 时，根据当前会话模型推断上游（Claude / Gemini / Codex）
        const family = row?.kind === 'cliproxy' ? inferModelFamily(currentModel) : null
        const familyLabel = family === 'claude' ? 'Claude' : family === 'gemini' ? 'Gemini' : family === 'codex' ? 'Codex' : null
        const matchedWindows = family !== null ? allWindows.filter((w) => windowMatchesFamily(w, family)) : allWindows
        const activeWindows = (matchedWindows.length > 0 && !showAll) ? matchedWindows : allWindows

        // 区域油表（Workbuddy 一类跨区域渠道）：当前模型的 `<realm>:` 前缀命中某个区域行时，
        // 圆环只读该区域（否则另一区 100% 会把正在用的区域盖掉）；命中不到就维持原「最紧窗口」口径。
        const modelRealm = inferModelRealm(currentModel)
        const realmWindows = modelRealm === null
          ? []
          : allWindows.filter((window) => window.kindKey === 'realm-daily-tokens' && String(window.label ?? '').trim().toLowerCase() === modelRealm)
        const displayWindows = realmWindows.length === 0
          ? activeWindows
          : [...realmWindows, ...activeWindows.filter((window) => realmWindows.indexOf(window) === -1)]

        const percentWindows = (realmWindows.length > 0 ? realmWindows : (matchedWindows.length > 0 ? matchedWindows : allWindows)).filter((window) => typeof window.percent === 'number')
        // 最紧约束：已用口径取最高占用；剩余口径取最低余量。两种口径并存时按压力值（贴近耗尽程度）比较。
        const pressureOf = (window) => (window.remaining === true ? 100 - window.percent : window.percent)
        const tightest = percentWindows.length > 0 ? percentWindows.reduce((best, current) => (pressureOf(current) > pressureOf(best) ? current : best), percentWindows[0]) : null

        // 余额型渠道判定（v1.9.1+ #todo-77）：无百分比窗口，但包含数字金额文本窗口
        const balanceInfo = tightest === null ? quotaExtractBalance(activeWindows) : null
        const isBalanceMode = balanceInfo !== null
        // 校准只落持久基准并触发重渲染；后续渲染一律走 resolveBalanceBaseline——
        // 规格参数 2 的充值检测无条件生效，不能被内存值短路冻结（校准后充值仍会抬基准）。
        const [, bumpCalibration] = useState(0)
        const currentBaseline = isBalanceMode
          ? resolveBalanceBaseline(provider, balanceInfo.amount, balanceInfo.currency)
          : 0
        const gaugeState = isBalanceMode
          ? computeBalanceGaugeState(balanceInfo.amount, currentBaseline, balanceInfo.currency)
          : null
        const handleCalibrate = () => {
          if (!isBalanceMode || !provider || !balanceInfo) return
          if (setManualBalanceBaseline(provider, balanceInfo.amount, balanceInfo.currency) !== null) bumpCalibration((tick) => tick + 1)
        }

        useEffect(() => {
          setShowAll(false)
        }, [provider, currentModel, open])

        // 切换会话/模型后，若目标 provider 有适配行但尚无数据（重启后首拉缺失等），
        // 主动补一次快照请求（宿主节流兜底）；Set 防抖避免发布→重渲染死循环。
        const quotaRefetchRequested = useRef(new Set())
        useEffect(() => {
          if (provider === null) return
          const matchedRow = (quota.providers || []).find((entry) => entry.provider === provider && entry.adapted === true)
          const needsData = matchedRow === undefined || (matchedRow.enabled !== false && Array.isArray(matchedRow.windows) === false && matchedRow.refreshing !== true && matchedRow.errorCode === undefined)
          if (needsData && !quotaRefetchRequested.current.has(provider)) {
            quotaRefetchRequested.current.add(provider)
            fetchQuotaSnapshot({ providers: [provider] })
          }
        }, [provider, quota])
        useEffect(() => {
          if (!open || typeof document === 'undefined') return undefined
          const onPointerDown = (event) => {
            if (rootRef.current && event.target instanceof Node && rootRef.current.contains(event.target)) return
            // portal 模式下面板挂在 body 下、不在 rootRef 子树内：点面板本体不算外点。
            if (panelRef.current && event.target instanceof Node && panelRef.current.contains(event.target)) return
            setOpen(false)
          }
          const onKeyDown = (event) => {
            if (event.key === 'Escape') setOpen(false)
          }
          document.addEventListener('pointerdown', onPointerDown)
          document.addEventListener('keydown', onKeyDown)
          return () => {
            document.removeEventListener('pointerdown', onPointerDown)
            document.removeEventListener('keydown', onKeyDown)
          }
        }, [open])
        // 面板挂载几何：移动视口 portal 到 document.body 后 fixed，以底部为基准向上展开
        // （水平居中、下边缘锁定在触发区上方）；宽视口或 react-dom 缺席时锚定圆环上方。
        // 这两个 hook 必须在下面的 row 空判提前返回之前声明：组件「目录未就绪（返回 null）
        // → 数据落地同挂载重渲染」时 hook 数必须恒定，否则真实 React 抛
        // “Rendered more hooks than during the previous render”，圆环被槽位错误边界吞掉，
        // 表现为「切换模型（重挂载）后圆环才出现」。
        const centered = open && narrow && quotaCreatePortal !== null
          && typeof document !== 'undefined' && document.body !== null && document.body !== undefined
        const [bottomOffset, setBottomOffset] = useState(null)
        useEffect(() => {
          if (!open || !centered) return undefined
          const updatePos = () => {
            if (rootRef.current && typeof rootRef.current.getBoundingClientRect === 'function' && typeof window !== 'undefined') {
              try {
                const rect = rootRef.current.getBoundingClientRect()
                if (rect && typeof rect.top === 'number' && Number.isFinite(rect.top)) {
                  setBottomOffset(Math.max(16, Math.round(window.innerHeight - rect.top + 8)))
                }
              } catch (_) {}
            }
          }
          updatePos()
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('resize', updatePos)
            window.addEventListener('scroll', updatePos, true)
          }
          return () => {
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
              window.removeEventListener('resize', updatePos)
              window.removeEventListener('scroll', updatePos, true)
            }
          }
        }, [open, centered])
        if (row === undefined || row === null) return null
        // 纯用量统计（Workbuddy 网关）：既无百分比窗口也无余额金额，圆环没有可表达的量纲——
        // 不画空环、不显示假「剩余」。数据仍在设置页额度卡里完整展示。
        // 必须放在全部 hook 声明之后：提前 return 会让两次渲染的 hook 数不等，真实 React 直接抛错。
        if (allWindows.length > 0 && tightest === null && balanceInfo === null) return null
        const percent = tightest === null ? 0 : tightest.percent
        // 纯文本窗口（余额类：DeepSeek/Kimi/硅基流动）没有百分比可「已用」，头部按剩余口径显示；
        // 百分比窗口仍按方言的 remaining 标记切换已用/剩余。
        const hasPercentWindow = tightest !== null
        const remainingBasis = !hasPercentWindow || tightest.remaining === true
        const usedWord = remainingBasis ? translate('quota.panel.remaining') : translate('quota.panel.used')
        const color = isBalanceMode
          ? gaugeState.color
          : ((remainingBasis ? percent <= 20 : percent >= 80) ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)')
        const radius = 5.5
        const circumference = 2 * Math.PI * radius
        const providerDisplayName = row?.displayName || provider
        // 区域命中时把区域码也带上（「Workbuddy · cn」）：圆环没有文字，弹层头部要能说明读的是哪一区。
        const providerTag = [providerDisplayName, familyLabel, realmWindows.length > 0 ? modelRealm : null]
          .filter((part) => typeof part === 'string' && part !== '')
          .join(' · ')
        const ariaText = hasPercentWindow
          ? `${translate('quota.ring.label')} · ${providerTag} · ${usedWord} ${percent}%`
          : `${translate('quota.ring.label')} · ${providerTag}`
        const errorNode = row.errorCode !== undefined
          ? React.createElement('div', { style: { marginTop: '8px', fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-state-error-primary)' } },
              quotaErrorLine(row, translate))
          : null
        const updatedNode = row.refreshing === true || typeof row.fetchedAt === 'number'
          ? React.createElement('div', { style: { marginTop: '8px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } },
              row.refreshing === true ? translate('quota.refreshing') : translate('quota.updated', { time: formatClockTime(row.fetchedAt) }))
          : null
        // 面板先构造、再决定挂载方式（centered/bottomOffset 的 hook 声明在 row 空判之前）：
        // 移动视口 portal 到 document.body 后 fixed；宽视口或 react-dom 缺席时锚定圆环上方。
        const panelPeakSchedule = quotaPeakScheduleFor(row, allWindows)
        const triggerNode = React.createElement('button', {
            type: 'button',
            'data-testid': 'quota-ring-trigger',
            'aria-label': ariaText,
            'aria-haspopup': 'dialog',
            'aria-expanded': open,
            title: ariaText,
            onClick: () => {
              // 只在打开时补拉快照；关闭面板的那次请求没有意义（宿主闸门本就会兜住）。
              const next = !open
              if (next && rootRef.current && typeof rootRef.current.getBoundingClientRect === 'function' && typeof window !== 'undefined') {
                try {
                  const rect = rootRef.current.getBoundingClientRect()
                  if (rect && typeof rect.top === 'number' && Number.isFinite(rect.top)) {
                    setBottomOffset(Math.max(16, Math.round(window.innerHeight - rect.top + 8)))
                  }
                } catch (_) {}
              }
              setOpen(next)
              if (next) fetchQuotaSnapshot({ providers: provider === null ? [] : [provider] })
            },
            style: { width: '28px', height: '28px', border: 'none', ...fullRound('999px'), background: 'transparent', cursor: 'pointer', display: 'grid', placeItems: 'center', padding: 0, color: 'var(--dsw-alias-label-secondary)' },
          },
          isBalanceMode
            ? React.createElement('svg', { viewBox: '0 0 20 20', width: '17', height: '17', 'aria-hidden': true, style: { display: 'block' } },
                React.createElement('path', {
                  d: 'M 3.8 15 A 7.5 7.5 0 1 1 16.2 15',
                  fill: 'none',
                  stroke: 'var(--dsw-alias-border-l3)',
                  strokeWidth: '2.2',
                  strokeLinecap: 'round',
                }),
                React.createElement('path', {
                  d: gaugeState.gear === 'high'
                    ? 'M 3.8 15 A 7.5 7.5 0 1 1 16.2 15'
                    : gaugeState.gear === 'mid'
                    ? 'M 3.8 15 A 7.5 7.5 0 0 1 10 3.0'
                    : 'M 3.8 15 A 7.5 7.5 0 0 1 2.6 9.2',
                  fill: 'none',
                  stroke: gaugeState.color,
                  strokeWidth: '2.2',
                  strokeLinecap: 'round',
                }),
                React.createElement('circle', {
                  cx: '10',
                  cy: '10.5',
                  r: '2.0',
                  fill: gaugeState.color,
                }),
                React.createElement('line', {
                  x1: '10',
                  y1: '10.5',
                  x2: gaugeState.gear === 'high' ? '13.9' : gaugeState.gear === 'mid' ? '10' : '6.1',
                  y2: gaugeState.gear === 'high' ? '8.25' : gaugeState.gear === 'mid' ? '5.5' : '12.8',
                  stroke: gaugeState.color,
                  strokeWidth: '2.0',
                  strokeLinecap: 'round',
                }))
            : React.createElement('svg', { viewBox: '0 0 14 14', width: '14', height: '14', 'aria-hidden': true },
                React.createElement('circle', { cx: '7', cy: '7', r: radius, fill: 'none', stroke: 'var(--dsw-alias-border-l3)', strokeWidth: '2' }),
                React.createElement('circle', {
                  cx: '7', cy: '7', r: radius, fill: 'none', stroke: color, strokeWidth: '2', strokeLinecap: 'round',
                  strokeDasharray: `${(circumference * percent) / 100} ${circumference}`,
                  transform: 'rotate(-90 7 7)',
                })))
        const panelNode = open ? React.createElement('div', {
          ref: panelRef,
          role: 'dialog',
          'aria-label': translate('quota.panel.title'),
          'data-testid': 'quota-ring-panel',
          style: centered
            ? { position: 'fixed', left: '50%', bottom: (bottomOffset !== null ? bottomOffset : 80) + 'px', transform: 'translateX(-50%)', zIndex: 1000, boxSizing: 'border-box', width: 'min(280px, calc(100vw - 32px))', maxHeight: `min(560px, calc(100dvh - ${(bottomOffset !== null ? bottomOffset : 80) + 16}px))`, overflowY: 'auto', padding: '12px', borderRadius: '12px', background: 'var(--dsw-specific-menu)', border: '1px solid var(--dsw-alias-border-inverted)', boxShadow: 'var(--dsw-shadow-lv3)' }
            : { position: 'absolute', bottom: 'calc(100% + 8px)', right: 0, zIndex: 100, boxSizing: 'border-box', width: 'max-content', minWidth: '240px', maxWidth: 'min(480px, calc(100vw - 32px))', padding: '12px', borderRadius: '12px', background: 'var(--dsw-specific-menu)', border: '1px solid var(--dsw-alias-border-inverted)', boxShadow: 'var(--dsw-shadow-lv3)' },
        },
          React.createElement('div', { style: { display: 'flex', alignItems: 'baseline', gap: '6px' } },
            React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, usedWord),
            React.createElement('span', { style: { marginLeft: 'auto', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } }, providerTag)),
          ...(isBalanceMode
            ? [React.createElement(QuotaBigFuelGauge, {
                key: 'panel-big-fuel-gauge',
                balanceInfo,
                gaugeState,
                onCalibrate: handleCalibrate,
                translate,
              })]
            : []),
          React.createElement('div', { style: { marginTop: isBalanceMode ? '4px' : '10px', display: 'flex', flexDirection: 'column', gap: '8px' } },
            (() => {
              const ringGroups = (row?.kind === 'cliproxy' && (showAll || family === null)) ? groupWindowsByFamily(activeWindows) : null
              if (ringGroups && ringGroups.length > 1) {
                return ringGroups.map((group, groupIndex) => React.createElement('div', {
                  key: `ring-family-${group.family}`,
                  'data-testid': `quota-ring-family-${group.family}`,
                  style: {
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                    marginTop: groupIndex === 0 ? '0' : '4px',
                    paddingTop: groupIndex === 0 ? '0' : '8px',
                    borderTop: groupIndex === 0 ? 'none' : '1px solid var(--dsw-alias-border-l1)',
                  },
                },
                  React.createElement('div', {
                    'data-testid': `quota-ring-family-title-${group.family}`,
                    style: {
                      fontSize: '11px',
                      fontWeight: 600,
                      color: 'var(--dsw-alias-label-secondary)',
                    },
                  }, translate('quota.family.' + group.family)),
                  group.windows.map((window) => renderQuotaWindowRow(window, translate, null))
                ))
              }
              return displayWindows.map((window) => renderQuotaWindowRow(window, translate, null))
            })()),
          allWindows.length > matchedWindows.length && matchedWindows.length > 0
            ? React.createElement('div', { style: { marginTop: '6px', textAlign: 'center' } },
                React.createElement('button', {
                  type: 'button',
                  'data-testid': 'quota-ring-toggle-all',
                  onClick: () => setShowAll(!showAll),
                  style: {
                    fontSize: '11px',
                    color: 'var(--dsw-alias-brand-primary)',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    padding: '2px 6px',
                    textDecoration: 'underline',
                  },
                }, showAll ? translate('quota.filter.currentOnly') : translate('quota.filter.showAll', { count: allWindows.length })))
            : null,
          ...(panelPeakSchedule !== null
            ? [React.createElement(QuotaPeakTimeline, { key: 'panel-peak-timeline', showCaption: false, schedule: panelPeakSchedule })]
            : []),
          ...(() => {
            // 重置卡分区（弹窗）：按账号独立展示，**每账号默认只展开最近要到期的那张**，
            // 其余折叠在「另有 N 张」后面（多账号下既分得清归属，也不会一屏铺满旧卡）。
            const groups = groupResetCards(row.resetCards)
            if (groups.length === 0) return []
            // 折叠态也要让用户看到最近一张卡的时间（用户点名）：全局取「最近要到期」的那张，
    // 带账号前缀标明归属；展开后由分组渲染接管，此行不再出现。
            const collapsedNearest = row?.kind === 'cliproxy' && !panelResetOpen
              ? (() => {
                  const card = orderResetCardsByNearest(row.resetCards)[0]
                  if (card === undefined) return null
                  const owner = groups.find((group) => group.cards.includes(card))?.account ?? ''
                  return { owner, content: resetCardContent(card, translate) }
                })()
              : null
            return [React.createElement('div', {
              key: 'panel-reset-cards',
              'data-testid': 'panel-reset-cards',
              style: { marginTop: '10px', paddingTop: '8px', borderTop: '1px solid var(--dsw-alias-border-l1)', display: 'flex', flexDirection: 'column', gap: '6px' },
            },
            // CPA 的卡都归属 codex 账号：弹窗窗口区已按 Codex/Gemini 分族展示，分区若不标
            // codex，只看 Gemini 窗口时极易把这张卡读成 Gemini 的重置卡。标题即折叠钮
            // （默认收起，点开才是账号分组内容，与「配置」钮同款 ▸/▾ 前缀）；非 CPA 行
            // 无标题、不折叠，行为不变。
            row?.kind === 'cliproxy'
              ? React.createElement('button', {
                  key: 'panel-reset-title',
                  type: 'button',
                  'data-testid': 'quota-panel-reset-title',
                  'aria-expanded': String(panelResetOpen),
                  onClick: () => setPanelResetOpen(!panelResetOpen),
                  style: { display: 'flex', alignItems: 'center', alignSelf: 'flex-start', fontSize: '11px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, textAlign: 'left' },
                }, controlGlyph('expand', panelResetOpen), `${translate('quota.resetCard.codexTitle')}`)
              : null,
            collapsedNearest !== null ? React.createElement('div', {
              'data-testid': 'quota-panel-reset-nearest',
              style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', lineHeight: '16px', color: collapsedNearest.content.textColor },
            },
            React.createElement('svg', { width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: collapsedNearest.content.iconColor, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, style: { flexShrink: 0 } },
              React.createElement('rect', { x: 2, y: 5, width: 20, height: 14, rx: 2 }),
              React.createElement('line', { x1: 2, y1: 10, x2: 22, y2: 10 })),
            React.createElement('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
              `${collapsedNearest.owner !== '' ? `${collapsedNearest.owner} · ` : ''}${collapsedNearest.content.expiry !== '' ? `${collapsedNearest.content.title} · ${collapsedNearest.content.expiry}` : collapsedNearest.content.title}`)) : null,
            ...(row?.kind === 'cliproxy' && !panelResetOpen ? [] : groups.map((group, groupIndex) => {
              const expanded = expandedResetGroups.has(`panel:${groupIndex}`)
              const shown = expanded ? group.cards : group.cards.slice(0, 1)
              const hidden = group.cards.length - shown.length
              // 账号名兜底：provider 级组用「重置卡」标题词条，账号组直接用账号标识（纯数据）。
              const owner = group.account !== '' ? group.account : translate('quota.resetCard.title')
              return React.createElement('div', {
                key: `panel-reset-group-${groupIndex}`,
                'data-testid': `quota-panel-reset-group-${groupIndex}`,
                style: { display: 'flex', flexDirection: 'column', gap: '2px' },
              },
              // 账号名行：多组时各组都要归属；只有一组但它是账号组时同样要标——CPA 禁用
              // 账号后块里只剩一张无窗口的卡，不标名就分不出是哪个 codex 号的。
              // provider 级单组不标（卡行标题本就是「重置卡」，没有归属可言）。
              groups.length > 1 || group.account !== ''
                ? React.createElement('div', { 'data-testid': `quota-panel-reset-owner-${groupIndex}`, title: owner, style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, owner)
                : null,
              shown.map((card, cardIndex) => {
                const content = resetCardContent(card, translate)
                return React.createElement('div', {
                  key: `panel-reset-card-${cardIndex}`,
                  'data-testid': `quota-panel-reset-card-${groupIndex}-${cardIndex}`,
                  style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', lineHeight: '16px', color: content.textColor },
                },
                React.createElement('svg', { width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: content.iconColor, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, style: { flexShrink: 0 } },
                  React.createElement('rect', { x: 2, y: 5, width: 20, height: 14, rx: 2 }),
                  React.createElement('line', { x1: 2, y1: 10, x2: 22, y2: 10 })),
                React.createElement('span', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, content.expiry !== '' ? `${content.title} · ${content.expiry}` : content.title))
              }),
              hidden > 0
                ? React.createElement('button', {
                    type: 'button',
                    'data-testid': `quota-panel-reset-more-${groupIndex}`,
                    onClick: () => toggleResetGroup(`panel:${groupIndex}`),
                    style: { alignSelf: 'flex-start', fontSize: '11px', color: 'var(--dsw-alias-brand-primary)', background: 'transparent', border: 'none', cursor: 'pointer', padding: '0 2px', textDecoration: 'underline' },
                  }, translate('quota.resetCard.more', { count: hidden }))
                : null,
              expanded && group.cards.length > 1
                ? React.createElement('button', {
                    type: 'button',
                    'data-testid': `quota-panel-reset-less-${groupIndex}`,
                    onClick: () => toggleResetGroup(`panel:${groupIndex}`),
                    style: { alignSelf: 'flex-start', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', background: 'transparent', border: 'none', cursor: 'pointer', padding: '0 2px', textDecoration: 'underline' },
                  }, translate('quota.resetCard.less'))
                : null)
            })))]
          })(),
          errorNode,
          updatedNode) : null
        return React.createElement('span', { ref: rootRef, style: { position: 'relative', display: 'inline-flex' } },
          triggerNode,
          centered ? quotaCreatePortal(panelNode, document.body) : panelNode)
      }

      function FeatureSettingsCard() {
        const translate = useTranslation()
        const { snapshot } = useFeatures()
        const [open, setOpen] = React.useState(false)
        const writable = snapshot.status === 'ready' && snapshot.writable === true
        return React.createElement('li', {
          style: { listStyle: 'none', border: '1px solid ' + (open ? 'var(--dsw-alias-label-dimmed)' : 'var(--dsw-alias-border-l2)'), borderRadius: '12px', color: 'var(--dsw-alias-label-primary)', background: open ? 'var(--dsw-alias-bg-layer-2)' : 'var(--dsw-alias-bg-layer-3)' },
        },
        React.createElement('button', {
          type: 'button',
          'data-testid': 'feature-card-toggle',
          'aria-expanded': String(open),
          onClick: () => setOpen(!open),
          style: { appearance: 'none', width: '100%', display: 'flex', alignItems: 'center', gap: '12px', padding: '14px 16px', border: 0, borderRadius: '12px', background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer' },
        },
        React.createElement('span', { style: { display: 'flex', minWidth: 0, flex: 1, flexDirection: 'column', gap: '4px' } },
          React.createElement('span', { style: { fontSize: '15px', fontWeight: 600, lineHeight: 1.4 } }, translate('features.cardTitle')),
          React.createElement('span', { style: { fontSize: '13px', lineHeight: 1.5, color: 'var(--dsw-alias-label-tertiary)' } }, translate('features.cardHint'))),
        React.createElement('svg', {
          viewBox: '0 0 14 14',
          width: 14,
          height: 14,
          'aria-hidden': 'true',
          style: { flex: 'none', color: 'var(--dsw-alias-label-tertiary)', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .16s' },
        }, React.createElement('path', { d: 'M3 5.25 7 9l4-3.75', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }))),
        open ? React.createElement('div', { style: { margin: '0 16px', padding: '12px 0 8px', borderTop: '1px solid var(--dsw-alias-border-l2)' } },
          // v0.39：开关体收敛为分组式 FeatureGroups（与面板「配置 → 功能」页同一事实源）。
          React.createElement(FeatureGroups, { embedded: true }),
          !writable ? React.createElement('p', { style: { margin: '6px 0 0', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('features.readOnly')) : null) : null)
      }

      // ─── 功能开关分组（v0.39）：配置页与官方插件卡共用的分组事实源 ──────────
      // 分组按现行六页导航归属对齐（运行与观测 / 模型配置 / 维护 / 交互 / 外部能力）。
      // 两处共用同一分组与同一写入路径（featureScope.set，行级 saving 锁）。
      const FEATURE_GROUPS = [
        ['features.group.runtime', ['modelUsage', 'quotaLookup', 'gitActivity']],
        ['features.group.models', ['modelCatalog', 'subagentRoute', 'mainModelFallback']],
        ['features.group.maintenance', ['healthDiagnostics', 'sessionManager', 'skillManager', 'backupMaintenance', 'spaceCleanup']],
        ['features.group.interaction', ['taskNotifications', 'mobileAdaptation', 'modelProviderIcons', 'fileEditor', 'sidebarSettingsEntry', 'sidebarPanel']],
        ['features.external', ['healthz']],
      ]
      const FEATURE_GROUP_ACCENT = {
        'features.group.runtime': '#4f8cff',
        'features.group.models': '#9b7bff',
        'features.group.maintenance': '#2fbf71',
        'features.group.interaction': '#f3a83b',
        'features.external': '#8b98a8',
      }
      function FeatureGroups({ embedded = false } = {}) {
        const translate = useTranslation()
        const { snapshot, value } = useFeatures()
        const [saving, setSaving] = useState('')
        const [failed, setFailed] = useState('')
        const writing = useRef(false)
        const writable = snapshot.status === 'ready' && snapshot.writable === true
        const allKeys = FEATURE_GROUPS.flatMap(([, keys]) => keys)
        const totalCount = allKeys.length
        const enabledCount = allKeys.filter((key) => value[key] !== false).length
        const enabledPct = totalCount > 0 ? Math.round((enabledCount / totalCount) * 100) : 0
        const descText = (key) => {
          const dKey = 'features.desc.' + key
          const out = translate(dKey)
          return out === dKey ? '' : out
        }
        const row = (key, idx) => {
          const checked = value[key] !== false
          const desc = descText(key)
          return React.createElement('div', {
            key,
            className: 'dshsvc-switch-row',
            'data-testid': 'feature-card-' + key,
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '16px',
              padding: '10px 14px',
              borderTop: idx > 0 ? '1px solid var(--dsw-alias-border-l1)' : undefined,
              minWidth: 0,
            },
          },
          React.createElement('div', { style: { minWidth: 0, flex: '1 1 auto', display: 'grid', gap: '2px', opacity: 1 } },
            React.createElement('span', { style: { fontSize: '13px', fontWeight: 550, lineHeight: 1.35, color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere' } }, translate('features.' + key)),
            desc ? React.createElement('span', { style: { fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' } }, desc) : null),
          React.createElement(SvcSwitch, {
            testId: 'feature-switch-' + key,
            checked,
            ariaLabel: translate('features.' + key),
            disabled: !writable || saving !== '',
            onClick: async () => {
              if (!writable || writing.current) return
              writing.current = true
              setFailed('')
              setSaving(key)
              try { await featureScope.set(key, !checked) }
              catch (_) { setFailed(key) }
              finally { writing.current = false; setSaving('') }
            },
          }))
        }
        // 注意：本组件的根**不带** `card` 内边距——它同时被官方插件卡的折叠面板复用
        // （那里的容器已自带 `margin: 0 16px; padding: 12px 0 8px`），在根上加卡式内边距会串味。
        // 配置页所需的卡式内边距由调用处那层容器负责（见 tabContent 的 configuration 分支）。
        return React.createElement('div', { 'data-testid': 'features-groups-root', 'aria-busy': saving !== '', style: { display: 'grid', gap: '16px', marginTop: '6px', minWidth: 0 } },
          !embedded ? React.createElement('div', { 'data-testid': 'features-write-mode', style: { fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' } }, translate(writable ? 'features.instant' : 'features.readOnly')) : null,
          saving ? React.createElement('p', { role: 'status', 'data-testid': 'features-saving', style: { margin: 0, fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' } }, translate('features.saving', { name: translate('features.' + saving) })) : null,
          failed ? React.createElement('div', { role: 'alert', style: { color: 'var(--dsh-svc-danger)' } }, translate('features.saveFailed', { name: translate('features.' + failed) })) : null,
          React.createElement('div', { 'data-testid': 'features-summary-bar', style: { padding: '10px 14px', borderRadius: '10px', background: 'var(--dsh-svc-surface-bg)', border: '1px solid var(--dsh-svc-border)', display: 'grid', gap: '6px' } },
            React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              React.createElement('span', { style: { fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, translate('features.summaryEnabled', { enabled: enabledCount, total: totalCount })),
              React.createElement('span', { style: Object.assign({}, svcBadgeStyle(enabledCount > 0 ? 'success' : 'neutral'), { fontSize: '12px', padding: '1px 7px' }) }, `${enabledPct}%`)),
            React.createElement('div', { 'aria-hidden': 'true', style: { height: '6px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
              React.createElement('div', { style: { height: '100%', width: enabledPct + '%', background: 'var(--dsh-svc-success)', ...fullRound('999px'), transition: 'width 200ms ease' } }))),
          React.createElement('div', { 'data-testid': 'features-groups-grid', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, max(355px, 45%)), 1fr))', gap: '16px', alignItems: 'start' } },
            FEATURE_GROUPS.map(([groupKey, keys]) => {
              const groupOn = keys.filter((key) => value[key] !== false).length
              const accent = FEATURE_GROUP_ACCENT[groupKey] || '#4f8cff'
              return React.createElement('div', {
                key: groupKey,
                'data-testid': 'features-group-' + groupKey.split('.').pop(),
                style: { gridColumn: groupKey === 'features.external' ? '1/-1' : undefined, borderRadius: '12px', background: 'var(--dsh-svc-card-bg)', border: '1px solid var(--dsh-svc-border)', overflow: 'hidden', minWidth: 0 },
              },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '12px 16px', borderBottom: '1px solid var(--dsw-alias-border-l1)' } },
                React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '7px', fontSize: '16px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } },
                  React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: accent, flexShrink: 0 } }),
                  translate(groupKey)),
                React.createElement('span', { style: Object.assign({}, svcBadgeStyle(groupOn === keys.length ? 'success' : groupOn > 0 ? 'info' : 'neutral'), { fontSize: '12px', padding: '1px 6px' }) }, `${groupOn}/${keys.length}`)),
              React.createElement('div', { style: { display: 'flex', flexDirection: 'column' } }, keys.map((key, idx) => row(key, idx))))
            })))
      }

      // ─── 设置栏导航管理（排序与显隐）：集中在「配置 → 设置栏标签」子页 ────
      function SettingsNavOrderSection() {
        const translate = useTranslation()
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
          }, React.createElement('div', {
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
              React.createElement('span', { 'aria-hidden': true, style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' } }, index + 1),
              React.createElement('span', {
                style: { fontSize: '13px', fontWeight: 550, color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere', minWidth: 0 },
              }, item.label || item.id),
              React.createElement('span', {
                style: { fontSize: '11px', padding: '1px 6px', borderRadius: '4px', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-tertiary)', fontFamily: 'monospace' },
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
              React.createElement(SvcSwitch, {
                testId: 'nav-order-toggle-' + item.id,
                checked: isVisible,
                ariaLabel: (item.label || item.id) + ' · ' + translate(isVisible ? 'config.navOrder.visible' : 'config.navOrder.hidden'),
                title: isLocked ? translate('config.navOrder.locked') : translate(isVisible ? 'config.navOrder.visible' : 'config.navOrder.hidden'),
                disabled: isLocked,
                onClick: (e) => { e.stopPropagation(); toggleVisible(item.id) },
              }),
            ))
          })), preview))
      }

      // ─── 子代理模型（v0.27）：三态路由配置 ────────────────────────────────
      function mapSubagentError(translate, code) {
        if (code === 'feature-disabled') return translate('subagent.error.feature-disabled')
        if (code === 'llm-unavailable') return translate('subagent.error.llm-unavailable')
        if (code === 'unknown-mode') return translate('subagent.error.unknown-mode')
        if (code === 'invalid-model-route') return translate('subagent.error.invalid-model-route')
        if (code === 'invalid-reasoning-effort') return translate('subagent.error.invalid-reasoning-effort')
        if (code === 'network') return translate('subagent.error.network')
        return code
      }

      const SUBAGENT_MODES = ['inherit', 'follow', 'custom']
      // 首帧秒开缓存（v1.7.1）：上次成功快照的模式、草稿与模型清单。宿主快照是本页面唯一
      // 事实源，但「进入 → 请求返回」这段窗口里若直接画 state 初值，会先亮「初始（不干预）」
      // 再跳到磁盘上真实的「自定义」——模式高亮与整块表单（自定义下拉/回退编辑器）随之从
      // 287px 撑到 937px，进入本页时按钮和内容跳一下。缓存只作首帧初值，响应到达后整体覆盖；
      // 结构非法一律忽略，且只存宿主确认过的值（保存后同样经 load 回填）。
      const SUBAGENT_ROUTE_CACHE_KEY = 'dsh-service-subagent-route-cache'
      const isSubagentModelEntry = (item) => item !== null && typeof item === 'object'
        && typeof item.provider === 'string' && typeof item.id === 'string'
      function readSubagentRouteCache() {
        try {
          const parsed = JSON.parse(localStorage.getItem(SUBAGENT_ROUTE_CACHE_KEY) || 'null')
          if (parsed === null || typeof parsed !== 'object') return null
          if (!SUBAGENT_MODES.includes(parsed.mode)) return null
          if (!Array.isArray(parsed.models) || !parsed.models.every(isSubagentModelEntry)) return null
          return {
            mode: parsed.mode,
            provider: typeof parsed.provider === 'string' ? parsed.provider : '',
            model: typeof parsed.model === 'string' ? parsed.model : '',
            reasoningEffort: typeof parsed.reasoningEffort === 'string' ? parsed.reasoningEffort : '',
            fallbacks: Array.isArray(parsed.fallbacks) ? parsed.fallbacks : [],
            models: parsed.models,
            ...(parsed.current !== null && typeof parsed.current === 'object' ? { current: parsed.current } : {}),
            ...(typeof parsed.available === 'boolean' ? { available: parsed.available } : {}),
          }
        } catch (_) { return null }
      }
      function writeSubagentRouteCache(value) {
        if (value === null || typeof value !== 'object' || !SUBAGENT_MODES.includes(value.mode)) return
        if (!Array.isArray(value.models)) return
        try {
          localStorage.setItem(SUBAGENT_ROUTE_CACHE_KEY, JSON.stringify({
            mode: value.mode,
            provider: typeof value.provider === 'string' ? value.provider : '',
            model: typeof value.model === 'string' ? value.model : '',
            reasoningEffort: typeof value.reasoningEffort === 'string' ? value.reasoningEffort : '',
            fallbacks: Array.isArray(value.fallbacks) ? value.fallbacks : [],
            models: value.models.filter(isSubagentModelEntry),
            ...(value.current !== null && typeof value.current === 'object' ? { current: value.current } : {}),
            ...(typeof value.available === 'boolean' ? { available: value.available } : {}),
          }))
        } catch (_) {}
      }
      // 全会话记录只在明确操作时读取，不复用会话 dock 的轮询或额度租约。
      function RouteHistory() {
        const tr = useTranslation()
        const [rows, setRows] = useState(null)
        const [status, setStatus] = useState('idle')
        const running = useRef(false)
        const read = async () => {
          if (running.current) return
          running.current = true
          setStatus('loading')
          try {
            const res = await rpcCall('subagent-dispatches', { limit: 10 })
            if (!res?.ok || !Array.isArray(res.value?.records)) { setStatus('error'); return }
            setRows(res.value.records.filter(Boolean))
            setStatus('idle')
          } catch (_) { setStatus('error') } finally { running.current = false }
        }
        return React.createElement('aside', { 'data-testid': 'subagent-history', style: { ...svcSurfaceStyle({ padding: '16px', borderRadius: '12px', background: 'var(--dsh-svc-card-bg)' }), minWidth: 0, overflowWrap: 'anywhere' } },
          React.createElement('strong', { style: { fontSize: '16px', fontWeight: 600 } }, tr('subagent.history.title')),
          React.createElement('div', { style: { margin: '12px 0' } },
            React.createElement('button', { type: 'button', 'data-testid': 'subagent-history-read', className: svcButtonClass('row'), disabled: status === 'loading', onClick: read },
              tr(status === 'loading' ? 'subagent.loading' : rows ? 'subagent.history.refresh' : 'subagent.history.show'))),
          status === 'error' ? React.createElement('p', { role: 'alert' }, tr('subagent.history.failed')) : null,
          rows?.length === 0 ? React.createElement('p', { role: 'status' }, tr('subagent.history.empty')) : null,
          rows?.map(row => React.createElement('div', { key: row.childId, style: { borderTop: '1px solid var(--dsh-svc-border)', padding: '10px 0', fontSize: '13px' } },
            React.createElement('strong', null, row.name || row.childId), ' · ', tr(`subagent.dock.${row.status || 'unknown'}`),
            React.createElement('div', { style: { color: 'var(--dsw-alias-label-secondary)' } }, subagentRouteListText([row])))))
      }

      function SubagentSection() {
        const translate = useTranslation()
        const { useState, useEffect } = React
        // 挂载期只读一次缓存作首帧初值：之后的轮询/保存回填不重读。
        const initialRoute = React.useRef(null)
        if (initialRoute.current === null) initialRoute.current = { cached: readSubagentRouteCache() }
        // v1.2：输入框底部累计行独立开关（默认开，存 dsh-service settings，热生效）。
        const features = useFeatures()
        const dockEnabled = features.value.subagentModelsDock !== false
        const [dockError, setDockError] = useState('')
        // v0.39：子代理的设置页左列入口已撤销（维护页内有完整功能），不再有段内入口开关。
        const bootstrap = initialRoute.current.cached
        const [snapshot, setSnapshot] = useState(bootstrap)
        const [mode, setMode] = useState(bootstrap !== null ? bootstrap.mode : 'inherit')
        const [provider, setProvider] = useState(bootstrap !== null ? bootstrap.provider : '')
        const [model, setModel] = useState(bootstrap !== null ? bootstrap.model : '')
        const [loading, setLoading] = useState(true)
        const [saving, setSaving] = useState(false)
        const [savedTick, setSavedTick] = useState(0)
        const [error, setError] = useState('')
        const [reasoningEffort, setReasoningEffort] = useState(bootstrap !== null ? bootstrap.reasoningEffort : '')
        const [fallbacks, setFallbacks] = useState(bootstrap !== null ? bootstrap.fallbacks : [])
        // 独立 Agent 预设（v2.0.9）：'' = 跟随父代；清单来自宿主 agentPresets（旧宿主为空 ⇒ 选择器禁用）。
        const [preset, setPreset] = useState(bootstrap !== null && typeof bootstrap.preset === 'string' ? bootstrap.preset : '')
        // 0.2.2-alpha.2 重设计：运行期失败短名单（provider/model + code + remainingMs），
        // 候选行据此标「临时跳过」，说明下一次派发会自动避开。
        const [recentFailures, setRecentFailures] = useState(Array.isArray(bootstrap?.recentFailures) ? bootstrap.recentFailures : [])
        const [reorderMode, setReorderMode] = useState(false)
        const hintStyle = { color: 'var(--dsw-alias-label-secondary)', fontSize: '13px', margin: '6px 0 0', lineHeight: '20px' }
        const selectStyle = { width: '100%', minWidth: 0, boxSizing: 'border-box', minHeight: '36px', fontSize: '13px', padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', maxWidth: '100%' }

        const load = async () => {
          setLoading(true)
          try {
            const res = await rpcCall('subagent-route', {})
            if (res.ok) {
              setSnapshot(res.value)
              setMode(res.value.mode)
              setFallbacks(Array.isArray(res.value.fallbacks) ? res.value.fallbacks : [])
              // 自定义路由草稿三模式统一回填（宿主 v1.4.12 起草稿保留）：切换模式保存后
              // provider/model/reasoningEffort 仍随快照下发，切回「自定义」无需重新选择。
              if (typeof res.value.provider === 'string') setProvider(res.value.provider)
              if (typeof res.value.model === 'string') setModel(res.value.model)
              setReasoningEffort(typeof res.value.reasoningEffort === 'string' ? res.value.reasoningEffort : '')
              setPreset(typeof res.value.preset === 'string' ? res.value.preset : '')
              setRecentFailures(Array.isArray(res.value.recentFailures) ? res.value.recentFailures : [])
              // 只缓存宿主确认过的状态（保存后同样经 load 回填），下次进入以此为初值。
              writeSubagentRouteCache(res.value)
              setError('')
            } else {
              setError(res.error || 'unknown')
            }
          } catch (_) {
            setError('network')
          } finally {
            setLoading(false)
          }
        }
        useEffect(() => { void load() }, [])

        const models = snapshot !== null && Array.isArray(snapshot.models) ? snapshot.models : []
        // 供应商分组：清单顺序去重；模型下拉随供应商切换。
        const providers = []
        const providerName = {}
        for (const item of models) {
          if (providerName[item.provider] === undefined) {
            providerName[item.provider] = item.providerName
            providers.push(item.provider)
          }
        }
        const modelsFor = (providerId) => models.filter((item) => item.provider === providerId)
        // 精确模型及其 adapter 声明的可选思考等级（host 已裁剪；此处再做防御性过滤/去重）。
        const effortsFor = (modelEntry) => {
          const options = []
          const seenIds = new Set()
          for (const entry of (modelEntry?.reasoning?.efforts ?? [])) {
            if (entry === null || typeof entry !== 'object') continue
            const id = typeof entry.id === 'string' ? entry.id : ''
            if (id === '' || seenIds.has(id)) continue
            seenIds.add(id)
            options.push({ id, name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : id, description: typeof entry.description === 'string' && entry.description !== '' ? entry.description : undefined })
          }
          return options
        }
        // 派生选择（derive, don't synchronize）：provider/model/reasoningEffort state 只存用户意图，
        // 展示与保存一律用派生值——供应商不在清单回落首项、模型不属于当前供应商回落其首项、
        // 等级不被当前模型支持回落「使用默认」。不把派生值写回 state：快照异步回填（切换模式后
        // 草稿恢复）与用户中途改选都不会被过期归一化效果覆盖。
        const effectiveProvider = providers.includes(provider) ? provider : providers[0] ?? ''
        const providerModels = modelsFor(effectiveProvider)
        // 当前精确模型及其 adapter 声明的可选思考等级（host 已裁剪；此处再做防御性过滤/去重）。
        const effectiveModel = providerModels.some((item) => item.id === model) ? model : providerModels[0]?.id ?? ''
        const selectedModel = providerModels.find((item) => item.id === effectiveModel) ?? null
        const effortOptions = effortsFor(selectedModel)
        const effectiveReasoningEffort = effortOptions.some((option) => option.id === reasoningEffort) ? reasoningEffort : ''

        // 回退模型（v1.1）：有序候选列表，custom/follow 共用；上限与宿主常量一致。
        const FALLBACK_MAX = 10
        const updateFallback = (index, patch) => {
          setFallbacks((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
        }
        const removeFallback = (index) => {
          setFallbacks((rows) => rows.filter((_, i) => i !== index))
        }
        const moveFallback = (index, delta) => {
          setFallbacks((rows) => {
            const target = index + delta
            if (target < 0 || target >= rows.length) return rows
            const next = [...rows]
            const moving = next.splice(index, 1)[0]
            next.splice(target, 0, moving)
            return next
          })
        }
        const addFallback = () => {
          setFallbacks((rows) => {
            if (rows.length >= FALLBACK_MAX) return rows
            const firstProvider = providers[0] ?? ''
            return [...rows, { provider: firstProvider, model: modelsFor(firstProvider)[0]?.id ?? '' }]
          })
        }
        // 排序模式只对 ≥2 条有意义：删到只剩一条时自动退出。
        useEffect(() => {
          if (reorderMode && fallbacks.length < 2) setReorderMode(false)
        }, [fallbacks.length])

        const save = async (nextMode) => {
          setSaving(true)
          setError('')
          try {
            const withFallbacks = (nextMode === 'custom' || nextMode === 'follow') && fallbacks.length > 0 ? { fallbacks } : {}
            const payload = nextMode === 'custom'
              ? { mode: 'custom', provider: effectiveProvider, model: effectiveModel, ...(effectiveReasoningEffort !== '' ? { reasoningEffort: effectiveReasoningEffort } : {}), ...withFallbacks }
              : { mode: nextMode, ...withFallbacks }
            // 预设与模式无关：宿主暴露预设清单时总是全量提交（空串 = 跟随父代）；旧宿主
            // （presetSupported:false）不携带该键，保存语义与 v2.0.8 完全一致。
            if (snapshot?.presetSupported === true) payload.preset = preset
            const res = await rpcCall('subagent-route-save', payload)
            if (res.ok) {
              setSavedTick((tick) => tick + 1)
              await load()
            } else {
              setError(res.error || 'unknown')
            }
          } catch (_) {
            setError('network')
          } finally {
            setSaving(false)
          }
        }

        const cardStyle = svcCardStyle()
        const modeButton = (candidate) => React.createElement('button', {
          type: 'button',
          key: candidate,
          'data-testid': 'subagent-mode-' + candidate,
          'aria-pressed': String(mode === candidate),
          disabled: loading || saving,
          onClick: () => { if (mode !== candidate) { setSavedTick(0); setMode(candidate) } },
          style: { flex: '1 1 120px', minHeight: '36px', whiteSpace: 'normal', padding: '6px 8px', border: 0, borderRadius: '7px', fontSize: '13px' },
          className: svcButtonClass('row') + ' dshsvc-btn--segment',
        }, translate('subagent.mode.' + candidate))

        const fallbackIconButton = (testId, disabled, onClick, label, danger = false) => React.createElement('button', {
          type: 'button',
          'data-testid': testId,
          disabled: disabled || saving,
          onClick,
          style: {
            fontSize: '12px',
            padding: '3px 8px',
            borderRadius: '6px',
            border: 0,
            background: 'transparent',
            color: danger ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsh-svc-text)',
            cursor: disabled || saving ? 'default' : 'pointer',
            opacity: disabled || saving ? 0.55 : 1,
          },
        }, label)
        // 排序箭头：仅图标（▲/▼），无文字。
        const fallbackArrowButton = (testId, disabled, onClick, glyph) => React.createElement('button', {
          type: 'button',
          'data-testid': testId,
          'aria-label': translate(glyph === '▲' ? 'subagent.fallback.up' : 'subagent.fallback.down'),
          disabled: disabled || saving,
          onClick,
          style: {
            fontSize: '12px',
            lineHeight: '14px',
            width: '30px',
            height: '30px',
            padding: 0,
            borderRadius: '6px',
            border: '1px solid var(--dsh-svc-border-strong)',
            background: 'transparent',
            color: 'var(--dsh-svc-text)',
            cursor: disabled || saving ? 'default' : 'pointer',
            opacity: disabled || saving ? 0.55 : 1,
          },
        }, glyph)

        const fieldStyle = { display: 'grid', minWidth: 0, gap: '6px', alignContent: 'start' }
        const fieldLabelStyle = { fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' }
        const fieldGrid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,160px),1fr))', gap: '12px', alignItems: 'start' }
        const routeHeading = { margin: 0, fontSize: '16px', fontWeight: 600, lineHeight: '24px' }
        const routeDivider = { marginTop: '18px', paddingTop: '16px', borderTop: '1px solid var(--dsh-svc-border)' }
        const routeSurface = svcSurfaceStyle({ padding: '16px', borderRadius: '12px', background: 'var(--dsh-svc-card-bg)', minWidth: 0, overflowWrap: 'anywhere' })

        // 失败短名单查询：候选行与顶部摘要共用（短名单只影响派发排序，不改变已保存的配置）。
        const recentFailureFor = (candidateProvider, candidateModel) => {
          if (!Array.isArray(recentFailures)) return undefined
          return recentFailures.find((entry) => entry !== null && typeof entry === 'object' && entry.provider === candidateProvider && entry.model === candidateModel)
        }
        const recentFailureMinutes = (entry) => String(Math.max(1, Math.ceil((Number(entry?.remainingMs) || 0) / 60000)))
        const recentFailureLabel = (entry) => translate('subagent.recentFailure.badge', { code: typeof entry?.code === 'string' && entry.code !== '' ? entry.code : 'model-error' })
        const recentFailureSummary = Array.isArray(recentFailures) ? recentFailures.filter((entry) => entry !== null && typeof entry === 'object') : []

        return React.createElement('div', { 'data-testid': 'subagent-workspace', style: { ...cardStyle, display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'start' } },
          React.createElement('style', null, '@media(pointer:coarse){[data-testid=subagent-workspace] :is(select,button:not([role=switch])){min-height:44px;min-width:44px}}'),
          React.createElement('section', { 'data-testid': 'subagent-section', style: { ...routeSurface, flex: '2 1 560px' } },
          React.createElement('h3', { style: routeHeading }, translate('subagent.title')),
          React.createElement('p', { style: hintStyle }, translate('subagent.scope')),

          snapshot !== null && snapshot.available === false ? React.createElement('p', { 'data-testid': 'subagent-unavailable', style: { ...hintStyle, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagent.unavailable')) : null,
          // 首帧无缓存（首次安装/换浏览器）：给一行读取提示，避免整页空白像「坏掉了」。
          // 有缓存时首帧就是最终形态，不出现这行。
          loading && snapshot === null ? React.createElement('p', { 'data-testid': 'subagent-loading', style: hintStyle }, translate('subagent.loading')) : null,
          React.createElement('div', { 'data-testid': 'subagent-modes', role: 'group', 'aria-label': translate('subagent.mode.label'), style: { display: 'flex', gap: '4px', marginTop: '12px', flexWrap: 'wrap', padding: '4px', background: 'var(--dsh-svc-raised-bg)', borderRadius: '10px' } },
            SUBAGENT_MODES.map(modeButton)),
          React.createElement('p', { 'data-testid': 'subagent-mode-desc', style: { ...hintStyle, marginTop: '8px' } }, translate('subagent.mode.' + mode + '.desc')),
          mode === 'custom' ? React.createElement('section', { 'data-testid': 'subagent-primary', style: routeDivider },
            React.createElement('h3', { style: { ...routeHeading, marginBottom: '10px' } }, translate('subagent.primary')),
            React.createElement('div', { 'data-testid': 'subagent-custom', style: fieldGrid },
            // 供应商行
            React.createElement('label', { style: fieldStyle },
              React.createElement('span', { style: fieldLabelStyle }, translate('subagent.provider')),
              React.createElement('select', { 'data-testid': 'subagent-provider', value: effectiveProvider, disabled: providers.length === 0 || saving, onChange: (event) => { setSavedTick(0); setProvider(event.target.value) }, style: selectStyle },
                providers.map((id) => React.createElement('option', { key: id, value: id }, providerName[id] ?? id)))),
            // 模型行
            React.createElement('label', { style: fieldStyle },
              React.createElement('span', { style: fieldLabelStyle }, translate('subagent.model')),
              React.createElement('select', { 'data-testid': 'subagent-model', value: effectiveModel, disabled: providerModels.length === 0 || saving, onChange: (event) => { setSavedTick(0); setModel(event.target.value) }, style: selectStyle },
                providerModels.map((item) => React.createElement('option', { key: item.id, value: item.id }, item.name ?? item.id)))),
            // 思考等级行：选模型后出现；无等级信息时给提示。
            effectiveModel !== '' ? React.createElement('label', { 'data-testid': 'subagent-reasoning-row', style: fieldStyle },
              React.createElement('span', { style: fieldLabelStyle }, translate('subagent.reasoningEffort')),
              React.createElement('select', { 'data-testid': 'subagent-reasoning-effort', value: effectiveReasoningEffort, disabled: saving || effortOptions.length === 0, onChange: (event) => { setSavedTick(0); setReasoningEffort(event.target.value) }, style: selectStyle },
                React.createElement('option', { value: '' }, translate('subagent.reasoningEffort.default')),
                ...effortOptions.map((option) => React.createElement('option', { key: option.id, value: option.id, ...(option.description !== undefined ? { title: option.description } : {}) }, option.name))),
              effortOptions.length === 0 ? React.createElement('span', { 'data-testid': 'subagent-reasoning-effort-unavailable', style: { fontSize: '12px', color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagent.reasoningEffort.unavailable')) : null) : null)) : null,
          mode === 'custom' && models.length === 0 && !loading ? React.createElement('p', { 'data-testid': 'subagent-models-empty', style: { ...hintStyle, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagent.modelsEmpty')) : null,
          mode === 'custom' || mode === 'follow' ? React.createElement('div', { 'data-testid': 'subagent-fallback-block', style: routeDivider },
            React.createElement('h3', { style: routeHeading }, translate('subagent.fallback.title')),

            recentFailureSummary.length > 0 ? React.createElement('div', { 'data-testid': 'subagent-recent-failures', style: { marginTop: '8px', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-state-warn-primary)', background: 'rgba(198,128,0,0.10)' } },
              React.createElement('div', { style: { fontSize: '12px', fontWeight: 650, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagent.recentFailure.heading')),
              recentFailureSummary.map((entry, index) => React.createElement('p', { key: index, 'data-testid': 'subagent-recent-failure-' + index, style: { margin: '4px 0 0', fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' } },
                translate('subagent.recentFailure.item', { provider: String(entry.provider ?? ''), model: String(entry.model ?? ''), code: typeof entry.code === 'string' && entry.code !== '' ? entry.code : 'model-error', minutes: recentFailureMinutes(entry) })))) : null,
            fallbacks.length === 0 ? React.createElement('p', { 'data-testid': 'subagent-fallback-empty', style: { ...hintStyle, color: 'var(--dsw-alias-label-secondary)' } }, translate('subagent.fallback.empty')) : null,
            fallbacks.map((fallback, index) => {
              const rowKnownProvider = providers.includes(fallback.provider)
              const rowProviderModels = rowKnownProvider ? modelsFor(fallback.provider) : []
              const rowModelEntry = rowProviderModels.find((item) => item.id === fallback.model) ?? null
              const rowEffortOptions = effortsFor(rowModelEntry)
              const rowEffortIds = rowEffortOptions.map((option) => option.id)
              return React.createElement('div', { key: index, 'data-testid': 'subagent-fallback-row', style: { borderTop: index ? '1px solid var(--dsh-svc-border)' : 0, padding: '12px 0' } },
                // 标题行：序号 + 右侧操作（移除 / 排序箭头）。
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } },
                  React.createElement('span', { style: { fontSize: '13px', fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: 'var(--dsh-svc-tab-active-text)', background: 'var(--dsh-svc-tab-active-bg)', borderRadius: '6px', padding: '3px 8px' } }, translate('subagent.fallback.item', { index: String(index + 1) })),
                  (() => { const rowFailure = recentFailureFor(fallback.provider, fallback.model); return rowFailure === undefined ? null : React.createElement('span', { 'data-testid': 'subagent-fallback-recent-failure-' + index, title: translate('subagent.recentFailure.title', { minutes: recentFailureMinutes(rowFailure) }), style: { fontSize: '12px', padding: '1px 6px', borderRadius: '4px', border: '1px solid var(--dsw-alias-state-warn-primary)', color: 'var(--dsw-alias-state-warn-primary)' } }, recentFailureLabel(rowFailure)) })(),
                  React.createElement('span', { style: { marginLeft: 'auto' } }),
                  fallbackIconButton('subagent-fallback-remove-' + index, false, () => { setSavedTick(0); removeFallback(index) }, translate('subagent.fallback.remove'), true),
                  reorderMode ? fallbackArrowButton('subagent-fallback-up-' + index, index === 0, () => { setSavedTick(0); moveFallback(index, -1) }, '▲') : null,
                  reorderMode ? fallbackArrowButton('subagent-fallback-down-' + index, index === fallbacks.length - 1, () => { setSavedTick(0); moveFallback(index, 1) }, '▼') : null),
                React.createElement('div', { style: fieldGrid },
                React.createElement('label', { style: fieldStyle },
                  React.createElement('span', { style: fieldLabelStyle }, translate('subagent.provider')),
                  React.createElement('select', { 'data-testid': 'subagent-fallback-provider-' + index, value: rowKnownProvider ? fallback.provider : '', disabled: saving, onChange: (event) => { setSavedTick(0); const nextProvider = event.target.value; updateFallback(index, { provider: nextProvider, model: modelsFor(nextProvider)[0]?.id ?? '' }) }, style: selectStyle },
                    React.createElement('option', { value: '' }, ''),
                    providers.map((id) => React.createElement('option', { key: id, value: id }, providerName[id] ?? id)))),
                // 模型行
                React.createElement('label', { style: fieldStyle },
                  React.createElement('span', { style: fieldLabelStyle }, translate('subagent.model')),
                  React.createElement('select', { 'data-testid': 'subagent-fallback-model-' + index, value: rowProviderModels.some((item) => item.id === fallback.model) ? fallback.model : '', disabled: rowProviderModels.length === 0 || saving, onChange: (event) => { setSavedTick(0); const nextModel = event.target.value; const nextEntry = rowProviderModels.find((item) => item.id === nextModel) ?? null; const nextIds = effortsFor(nextEntry).map((option) => option.id); updateFallback(index, { model: nextModel, ...(typeof fallback.reasoningEffort === 'string' && fallback.reasoningEffort !== '' && !nextIds.includes(fallback.reasoningEffort) ? { reasoningEffort: undefined } : {}) }) }, style: selectStyle },
                    rowProviderModels.map((item) => React.createElement('option', { key: item.id, value: item.id }, item.name ?? item.id)))),
                // 思考等级行：模型无等级信息时给提示。
                rowEffortOptions.length > 0
                  ? React.createElement('label', { 'data-testid': 'subagent-fallback-reasoning-row', style: fieldStyle },
                    React.createElement('span', { style: fieldLabelStyle }, translate('subagent.reasoningEffort')),
                    React.createElement('select', { 'data-testid': 'subagent-fallback-effort-' + index, value: rowEffortIds.includes(fallback.reasoningEffort) ? fallback.reasoningEffort : '', disabled: saving, onChange: (event) => { setSavedTick(0); updateFallback(index, { reasoningEffort: event.target.value === '' ? undefined : event.target.value }) }, style: selectStyle },
                      React.createElement('option', { value: '' }, translate('subagent.reasoningEffort.default')),
                      ...rowEffortOptions.map((option) => React.createElement('option', { key: option.id, value: option.id, ...(option.description !== undefined ? { title: option.description } : {}) }, option.name))))
                  : React.createElement('span', { 'data-testid': 'subagent-fallback-effort-unavailable-' + index, style: { display: 'inline-block', marginTop: '4px', fontSize: '12px', color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagent.reasoningEffort.unavailable'))))
            }),
            React.createElement('div', { style: { display: 'flex', gap: '10px', marginTop: '8px', flexWrap: 'wrap' } },
              fallbacks.length >= FALLBACK_MAX
              ? React.createElement('p', { 'data-testid': 'subagent-fallback-limit', style: { ...hintStyle, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('subagent.fallback.limit', { max: String(FALLBACK_MAX) }))
              : React.createElement('button', { type: 'button', 'data-testid': 'subagent-fallback-add', disabled: saving || providers.length === 0, onClick: () => { setSavedTick(0); addFallback() }, className: svcButtonClass('ghost', 'sm'), style: { borderStyle: 'dashed' } }, translate('subagent.fallback.add')),
                  fallbacks.length > 1 ? React.createElement('button', { type: 'button', 'data-testid': 'subagent-fallback-sort', 'aria-pressed': String(reorderMode), disabled: saving, onClick: () => setReorderMode((value) => !value), className: svcButtonClass('row') + ' dshsvc-btn--segment' }, translate(reorderMode ? 'subagent.fallback.sort.done' : 'subagent.fallback.sort')) : null))
              : null,
          // 独立 Agent 预设（v2.0.9）：与模式无关的统一选择；'' = 跟随父代当前预设。
          // 宿主未暴露 agentPresets（旧宿主）时禁用并说明；派生时宿主还会按 provider 能力二次把关。
          React.createElement('label', { 'data-testid': 'subagent-preset-row', style: { ...fieldStyle, ...routeDivider } },
            React.createElement('span', { style: routeHeading }, translate('subagent.preset')),
            React.createElement('select', { 'data-testid': 'subagent-preset', 'aria-label': translate('subagent.preset'), value: preset, disabled: loading || saving || !snapshot?.presetSupported || (snapshot?.presets ?? []).length === 0, onChange: (event) => { setSavedTick(0); setPreset(event.target.value) }, style: selectStyle },
              React.createElement('option', { value: '' }, translate('subagent.preset.inherit')),
              ...(snapshot?.presets ?? []).map((entry) => React.createElement('option', { key: entry.id, value: entry.id, ...(entry.broken ? { disabled: true } : {}) }, entry.name ? entry.name + ' (' + entry.id + ')' : entry.id))),
            !snapshot?.presetSupported || (snapshot?.presets ?? []).length === 0 ? React.createElement('span', { 'data-testid': 'subagent-preset-empty', style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, translate('subagent.preset.empty')) : null),
          React.createElement('p', { 'data-testid': 'subagent-preset-desc', style: { ...hintStyle, marginTop: '6px' } }, translate('subagent.preset.desc')),
          error !== '' ? React.createElement('p', { 'data-testid': 'subagent-error', role: 'alert', style: { ...hintStyle, color: 'var(--dsw-alias-state-error-primary)' } }, mapSubagentError(translate, error)) : null,
          savedTick > 0 && error === '' ? React.createElement('p', { 'data-testid': 'subagent-saved', role: 'status', style: { ...hintStyle, color: 'var(--dsw-alias-label-secondary)' } }, '✓ ' + translate('subagent.saved')) : null,
          React.createElement('div', { style: { ...routeDivider, display: 'flex', gap: '10px', justifyContent: 'flex-end', flexWrap: 'wrap' } },
            React.createElement('button', { type: 'button', 'data-testid': 'subagent-save', disabled: saving || loading || (mode === 'custom' && (effectiveProvider === '' || effectiveModel === '')), onClick: () => void save(mode), className: svcButtonClass('primary') }, saving ? translate('subagent.saving') : translate('subagent.save')),
            mode !== 'inherit' ? React.createElement('button', { type: 'button', 'data-testid': 'subagent-reset', disabled: saving || loading, onClick: () => { setMode('inherit'); void save('inherit') }, className: svcButtonClass('dangerGhost', 'sm') }, translate('subagent.reset')) : null)),
          React.createElement('div', { 'data-testid': 'subagent-sidebar', style: { flex: '1 1 280px', minWidth: 0, display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: '16px' } },
            React.createElement('aside', { style: routeSurface, 'data-testid': 'subagent-dispatch-rules' },
              React.createElement('h3', { style: routeHeading }, translate('subagent.rules')),
              React.createElement('p', { style: hintStyle }, translate('subagent.hint')),
              mode !== 'inherit' ? React.createElement('p', { style: { ...hintStyle, ...routeDivider } }, translate('subagent.fallback.hint')) : null),
            React.createElement(RouteHistory),
            React.createElement('section', { style: routeSurface },
              // v1.2：输入框下方累计行开关（独立于路由配置，feature 热生效；关闭即隐藏累计行，
              // 对话页不再有其他子代理显示面）。
              React.createElement('div', { 'data-testid': 'subagent-dock-toggle-row', style: { display: 'flex', alignItems: 'center', gap: '10px', justifyContent: 'space-between' } },
                React.createElement('div', { style: { flex: 1, minWidth: 0 } },
                  React.createElement('div', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, translate('subagent.dock.title'))),
                React.createElement(SvcSwitch, {
                  testId: 'subagent-dock-toggle',
                  ariaLabel: translate('subagent.dock.title'),
                  checked: dockEnabled,
                  onClick: () => {
                    setDockError('')
                    featureScope.set('subagentModelsDock', !dockEnabled).catch(() => setDockError('failed'))
                  },
                })),
              dockError !== '' ? React.createElement('p', { role: 'alert', 'data-testid': 'subagent-dock-error', style: { ...hintStyle, color: 'var(--dsw-alias-state-error-primary)' } }, translate('subagent.dock.saveFailed')) : null,
              React.createElement('p', { style: hintStyle }, translate('subagent.instant')))))
      }

      // ─── 技能管理（v0.22）：三区列表 / 启停 / AI 补全 / 批量 ────────────────
      const SKILLS_MODEL_STORAGE_KEY = 'dsh-service-skills-model'
      const SKILL_RPC = (endpoint, payload) => rpcCall(endpoint, payload)
      function formatSkillBytes(size) {
        return size >= 1024 * 1024 ? (size / 1024 / 1024).toFixed(1) + ' MB' : size >= 1024 ? (size / 1024).toFixed(1) + ' KB' : String(size) + ' B'
      }
      function skillModelKey(item) { return item.provider + '\u0000' + item.id }
      function readStoredSkillModel() {
        try {
          const parsed = JSON.parse(localStorage.getItem(SKILLS_MODEL_STORAGE_KEY) || 'null')
          if (parsed && typeof parsed.provider === 'string' && typeof parsed.model === 'string') return parsed
        } catch (_) {}
        return null
      }
      function pickSkillModel(models, preferred) {
        const current = typeof preferred === 'object' && preferred !== null ? preferred : readStoredSkillModel()
        if (current !== null) {
          const match = models.find((item) => item.provider === current.provider && item.id === current.model)
          if (match !== undefined) return match
        }
        return models[0] ?? null
      }

      // 批量与单条共用的模型预选：localStorage 记忆 > 宿主当前默认 > 清单首个。
      const resolveSkillModelChoice = (models, current) => {
        let item = pickSkillModel(models, readStoredSkillModel())
        if (item === null && current !== undefined) {
          item = models.find((candidate) => candidate.provider === current.provider && candidate.id === current.model) ?? null
        }
        return item
      }

      // 技能批量共享态工厂：正文见 src/client/skills-batch-shared.js；模型目录三件套已在前文定义，
      // 此处按值传入（调用点晚于其声明，无 TDZ）；返回值解构回原名供技能段消费。
      const { adoptSkillsBatchStatus, cancelSkillsBatchShared, changeSkillsBatchModel, fetchSkillsBatchModels, planSkillsBatchShared, publishSkillsBatch, skillsBatchListDirtyRef, startSkillsBatchShared, useSkillsBatch } = createSkillsBatchShared({ serviceTimer, ctx, rpcCall, featureEnabled, featureScope, currentUiLocale, SKILLS_MODEL_STORAGE_KEY, skillModelKey, resolveSkillModelChoice })

      // 宿主下发的日志条目是结构化 {at, name?, code, params}：时间戳按本机时区格式化（用户点名：
      // 原先 toISOString 出 UTC 时刻，看日志对不上本地钟）、文案词典渲染，词典没有的 code 原样透出。
      const formatSkillLogLine = (translate, entry) => {
        if (entry === null || typeof entry !== 'object') return String(entry)
        const date = new Date(entry.at)
        const pad = (value) => String(value).padStart(2, '0')
        const time = Number.isFinite(date.getTime())
          ? pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
          : '--:--:--'
        const key = 'skills.log.' + entry.code
        const label = translate(key, entry.params ?? {})
        return '[' + time + ']' + (entry.name !== undefined ? ' [' + entry.name + ']' : '') + ' ' + (label === key ? entry.code : label)
      }

      // 错误码 → 本地化文案：translate 必须由调用方传入（本函数所在作用域没有 translate，
      // 此前直接引用自由变量，技能页一出错误就 ReferenceError 整页崩溃）。
      function mapSkillErrorMessage(translate, code) {
        if (code === 'models-empty') return translate('skills.describe.models.empty')
        if (code === 'llm-unavailable') return translate('skills.llm.unavailable')
        if (code === 'batch-already-running') return translate('skills.batch.already')
        if (code === 'feature-disabled') return translate('skills.error.feature-disabled')
        if (code === 'network') return translate('skills.error.network')
        if (code === 'read-only-source') return translate('skills.error.read-only-source')
        if (code === 'unknown-skill') return translate('skills.error.unknown-skill')
        if (code === 'invalid-field') return translate('skills.error.invalid-field')
        if (code === 'invalid-enable') return translate('skills.error.invalid-enable')
        if (code === 'invalid-model-route') return translate('skills.error.invalid-model-route')
        if (code === 'invalid-description') return translate('skills.error.invalid-description')
        if (code === 'describe-timeout') return translate('skills.error.describe-timeout')
        if (code === 'batch-cancelled') return translate('skills.error.batch-cancelled')
        if (code === 'entry-changed') return translate('skills.error.entry-changed')
        if (code === 'unknown-batch-plan') return translate('skills.error.unknown-batch-plan')
        if (code === 'batch-already-done') return translate('skills.error.batch-already-done')
        if (code === 'batch-already-cancelled') return translate('skills.error.batch-already-cancelled')
        if (code === 'annotated-confirm-required') return translate('skills.error.annotated-confirm-required')
        if (typeof code === 'string' && code.startsWith('empty-output')) {
          const kind = code.slice('empty-output:'.length)
          return translate('skills.error.empty-output', { kind: kind === '' ? '?' : kind })
        }
        if (typeof code === 'string' && code.startsWith('invalid-skill')) {
          const reason = code.startsWith('invalid-skill:') ? code.slice('invalid-skill:'.length) : ''
          return translate('skills.error.invalid-skill', { reason })
        }
        return translate('skills.error', { error: code })
      }

      function controlGlyph(name, open = false) {
        const paths = {
          close: 'M6 6l12 12M6 18L18 6',
          expand: 'M9 5l7 7-7 7',
          warning: 'M12 3L2 21h20L12 3zM12 9v5m0 3v.2',
          generate: 'M10 4l2.5 6.5L19 13l-6.5 2.5L10 22l-2.5-6.5L1 13l6.5-2.5zM19 2v6m-3-3h6',
        }
        return React.createElement('svg', { 'aria-hidden': true, width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', style: { verticalAlign: 'middle', flexShrink: 0, transform: open ? 'rotate(90deg)' : undefined } }, React.createElement('path', { d: paths[name] }))
      }
      function SkillsSection() {
        const translate = useTranslation()
        const SKILLS_RENDER_BATCH = 30
        const [data, setData] = useState(null)
        const [error, setError] = useState('')
        const [loading, setLoading] = useState(true)
        const [filterText, setFilterText] = useState('')
        const [statusFilter, setStatusFilter] = useState('')
        const [sourceFilter, setSourceFilter] = useState('')
        const [noteFilter, setNoteFilter] = useState('')
        // 长列表分批构建 DOM；筛选与分组仍基于完整命中集，显示更多只扩大渲染批次。
        const [renderLimit, setRenderLimit] = useState(SKILLS_RENDER_BATCH)
        // 技能条目默认全部折叠（长列表先当索引用）：记录已展开的条目签名 ID，
        // 点条目各自开合，顶部按钮对当前可见条目一键全开/全收。
        const [expandedSkillIds, setExpandedSkillIds] = useState([])
        const [confirmingKey, setConfirmingKey] = useState(null)
        const [describe, setDescribe] = useState(null)   // {entry, models, modelItem, draft, busy, error, applied}
        const [batchBusy, setBatchBusy] = useState(false)
        const [describeLogs, setDescribeLogs] = useState([])
        // 运行日志盒：生成中自动展开；落定自动折叠为一行开关，可手动展开回看。
        // 初值恒为折叠（此时 batch 尚未解构），挂载后的阶段 effect 会立即校正。
        const [batchLogOpen, setBatchLogOpen] = useState(false)
        // 跳过清单：默认折叠，点开看逐条原因。
        const [skippedOpen, setSkippedOpen] = useState(false)
        // 计划含已注释条目时的强制覆盖确认：第一击只武装（3 秒自动复位），第二击才真正启动。
        const [batchAnnotatedArmed, setBatchAnnotatedArmed] = useState(false)
        // 将覆盖清单（已注释条目）：默认折叠，点开看被覆盖的技能名。
        const [annotatedListOpen, setAnnotatedListOpen] = useState(false)
        // 批量进度/计划/模型来自工厂共享作用域：跨标签与设置面板开关存活。
        const { batch, plan: batchPlan, models: batchModels, modelItem: batchModelItem, error: batchError, modelsError } = useSkillsBatch()
        const refreshBatchModels = () => fetchSkillsBatchModels(true).then(publishSkillsBatch)
        // 运行日志盒：生成中自动展开；落定自动折叠为一行开关，可手动展开回看。
        const batchPhaseForLog = batch !== null ? batch.phase : null
        useEffect(() => { setBatchLogOpen(batchPhaseForLog === 'running') }, [batchPhaseForLog])

        const load = async () => {
          setLoading(true)
          try {
            const res = await SKILL_RPC('skills-list', {})
            if (res.ok) { setData(res.value); setError('') } else setError(res.error || 'unknown')
          } catch (_) {
            // 断连/传输失败也要落到错误态，而不是静默 unhandled rejection。
            setError('network')
          } finally { setLoading(false) }
        }
        useEffect(() => {
          void load()
          void adoptSkillsBatchStatus()
          void refreshBatchModels()
        }, [])
        // 落定后刷新列表拿最新注释标记；订阅回调里消费脏标记。
        useEffect(() => {
          if (batch !== null && (batch.phase === 'done' || batch.phase === 'cancelled') && skillsBatchListDirtyRef.current) {
            skillsBatchListDirtyRef.current = false
            void load()
          }
        }, [batch !== null && batch.phase])
        // 只为生成任务拉日志；保存注释不启动轮询。终态等在途请求结束后补拉一次。
        const logRun = describe?.run
        const logRequest = useRef(null)
        const generating = describe?.generating
        useEffect(() => {
          if (!logRun) return undefined
          const entryId = describe.entry.id
          let active = true
          let cancel = null
          let delay = 1600
          let pending = false
          const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
          const clear = () => { cancel?.(); cancel = null }
          const fetchLog = async () => {
            if (!active || pending || !visible()) return
            pending = true
            clear()
            let success = false
            try {
              if (logRequest.current?.run === logRun) await logRequest.current.promise.catch(() => {})
              if (!active || !visible()) return
              const promise = SKILL_RPC('skills-describe-log', { id: entryId })
              logRequest.current = { run: logRun, promise }
              if (!generating && typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onVisibility)
              const res = await promise
              if (active && res.ok) {
                setDescribeLogs(res.value.logs ?? [])
                success = true
              }
            } catch (_) {
              // 日志失败不影响生成本身。
            } finally {
              pending = false
              if (active && generating && visible()) {
                delay = success ? 1600 : Math.min(delay * 2, 12800)
                cancel = serviceTimer.timeout(() => void fetchLog(), delay)
              }
            }
          }
          const onVisibility = () => {
            if (!visible()) clear()
            else void fetchLog()
          }
          if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onVisibility)
          void fetchLog()
          return () => {
            active = false
            clear()
            if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onVisibility)
          }
        }, [logRun, generating])

        const patchEntry = (next) => {
          setData((prev) => prev === null ? prev : { ...prev, entries: prev.entries.map((entry) => entry.id === next.id ? next : entry) })
        }
        const toggleSkillExpanded = (id) => setExpandedSkillIds((prev) => prev.includes(id) ? prev.filter((item) => item !== id) : prev.concat([id]))
        // 待确认态 3 秒无第二击自动复位（armed 态不再无限滞留）。
        useEffect(() => {
          if (confirmingKey === null) return undefined
          const handle = setTimeout(() => setConfirmingKey(null), 3000)
          return () => clearTimeout(handle)
        }, [confirmingKey])
        // 强制覆盖确认同样 3 秒自动复位；批量相位/计划变化（落定、重新计划）时武装状态作废。
        useEffect(() => {
          if (!batchAnnotatedArmed) return undefined
          const handle = setTimeout(() => setBatchAnnotatedArmed(false), 3000)
          return () => clearTimeout(handle)
        }, [batchAnnotatedArmed])
        useEffect(() => { setBatchAnnotatedArmed(false) }, [batchPhaseForLog, batchPlan])
        const toggleSkill = async (entry, field) => {
          const key = entry.id + ':' + field
          // 两段式：第一击只进入待确认态，3 秒内再击才下发；超时点别处自然复位。
          if (confirmingKey !== key) { setConfirmingKey(key); return }
          setConfirmingKey(null)
          const enable = field === 'model' ? entry.invocation.model !== true : entry.invocation.user !== true
          try {
            const res = await SKILL_RPC('skills-toggle', { id: entry.id, field, enable })
            if (res.ok) patchEntry(res.value.entry)
            else setError(res.error + (res.detail ? ':' + res.detail : '') || 'unknown')
          } catch (_) { setError('network') }
        }
        const fixLegacyKeys = async (entry) => {
          // 与开关同款两段式：一键修复会直接改写 SKILL.md frontmatter，先确认再动手。
          const key = entry.id + ':fix'
          if (confirmingKey !== key) { setConfirmingKey(key); return }
          setConfirmingKey(null)
          try {
            const res = await SKILL_RPC('skills-fix-keys', { id: entry.id })
            if (res.ok) patchEntry(res.value.entry)
            else setError(res.error + (res.detail ? ':' + res.detail : '') || 'unknown')
          } catch (_) { setError('network') }
        }
        const clearNote = async (entry) => {
          const res = await SKILL_RPC('skills-note-clear', { id: entry.id })
          if (res.ok) patchEntry(res.value.entry)
          else setError(res.error || 'unknown')
        }

        const describeRpc = async (endpoint, payload) => {
          try { return await SKILL_RPC(endpoint, payload) } catch (_) { return { ok: false, error: 'network' } }
        }
        const updateDialog = (dialog, patch) => setDescribe((prev) => prev?.dialog === dialog ? { ...prev, ...patch } : prev)
        const openDescribe = async (entry) => {
          const dialog = {}
          const stored = readStoredSkillModel()
          setDescribe({ dialog, entry, models: null, modelItem: null, draft: null, busy: false, error: '', applied: false, preferred: stored })
          setDescribeLogs([])
          const res = await describeRpc('skills-models', {})
          if (!res.ok) { updateDialog(dialog, { error: res.error || 'unknown' }); return }
          const models = res.value.models ?? []
          updateDialog(dialog, { models, modelItem: resolveSkillModelChoice(models, res.value.current) })
        }
        const runDescribe = async () => {
          if (describe === null || describe.modelItem === null) return
          const { entry, modelItem, dialog } = describe
          setDescribeLogs([])
          updateDialog(dialog, { busy: true, generating: true, run: {}, error: '' })
          const res = await describeRpc('skills-describe', { id: entry.id, provider: modelItem.provider, model: modelItem.id, lang: currentUiLocale() })
          if (res.ok) {
            try { localStorage.setItem(SKILLS_MODEL_STORAGE_KEY, JSON.stringify({ provider: modelItem.provider, model: modelItem.id })) } catch (_) {}
            updateDialog(dialog, { draft: res.value.draft, busy: false, generating: false })
          } else {
            updateDialog(dialog, { busy: false, generating: false, error: res.error + (res.detail ? ':' + res.detail : '') })
          }
        }
        const applyDraft = async () => {
          if (describe === null || describe.draft === null || describe.modelItem === null) return
          const { entry, draft, modelItem, dialog } = describe
          updateDialog(dialog, { busy: true, error: '' })
          const res = await describeRpc('skills-note-save', { id: entry.id, patch: { description: draft.description, usage: draft.usage }, model: modelItem.provider + '/' + modelItem.id })
          if (res.ok) {
            patchEntry(res.value.entry)
            updateDialog(dialog, { busy: false, applied: true })
          } else {
            updateDialog(dialog, { busy: false, error: res.error || 'unknown' })
          }
        }

        const planBatch = async () => {
          setBatchBusy(true)
          try { await planSkillsBatchShared() } finally { setBatchBusy(false) }
        }
        const startBatch = async () => {
          // 计划含已注释条目：第一击只武装「确认强制补全」，第二击（3 秒内）才真正启动并携带
          // forceAnnotated；无已注释条目时行为与原来一致，单击即启。
          const annotatedCount = Array.isArray(batchPlan?.annotated) ? batchPlan.annotated.length : 0
          if (annotatedCount > 0 && !batchAnnotatedArmed) { setBatchAnnotatedArmed(true); return }
          setBatchAnnotatedArmed(false)
          setBatchBusy(true)
          try { await startSkillsBatchShared(annotatedCount > 0) } finally { setBatchBusy(false) }
        }
        const cancelBatch = async () => { await cancelSkillsBatchShared() }

        // ── 渲染 ──
        const hint = { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px', lineHeight: 1.5 }
        const badge = (text, tone) => React.createElement('span', { key: text, style: svcBadgeStyle(tone === 'warn' ? 'warning' : tone === 'danger' ? 'danger' : 'neutral', { marginLeft: '6px', padding: '1px 7px', verticalAlign: 'middle' }) }, text)
        const pillSwitch = (checked, opts) => React.createElement(SvcSwitch, {
          testId: opts.testid,
          checked,
          armed: opts.armed === true,
          title: opts.title,
          disabled: opts.disabled,
          onClick: opts.onClick,
        })
        // v0.31 用户点名两连修：AI 注释块独占整行占满技能展示区；技能自带的描述/用法行
        // 回到「文本 | 开关」双栏的左列原宽度，给右侧胶囊开关列留位。头部行 = 名称 +
        // 自带描述/用法/无效行（左列）+ 右侧开关列，注释块铺满全宽垫底。
        // 条目默认折叠：头部行只剩折叠箭头 + 名称徽标行（可点，独立开合）；描述/用法/开关/
        // 注释都进折叠体。无效 ⚠ 行是警告不是细节，折叠态也照常露出。
        const entryCard = { minWidth: 0, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '10px', padding: '12px 14px', background: 'var(--dsh-svc-raised-bg)' }
        const skillsGrid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,360px),1fr))', gap: '10px', alignItems: 'start' }

        const renderEntry = (entry) => {
          const expanded = expandedSkillSet.has(entry.id)
          const invalidLegacy = typeof entry.invalid === 'string' && entry.invalid.startsWith('legacy-invocation-key:')
          const nameLine = React.createElement('div', { style: { fontSize: '14px', fontWeight: 650, color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere' } },
            entry.name,
            badge(translate('skills.source.' + entry.source) === 'skills.source.' + entry.source ? entry.source : translate('skills.source.' + entry.source)),
            entry.shadowed ? badge(translate('skills.badge.shadowed'), 'warn') : null,
            !entry.writable ? badge(translate('skills.badge.readonly'), 'danger') : null,
            entry.annotated ? badge(translate('skills.badge.annotated')) : null)
          const descLine = React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', marginTop: '3px', lineHeight: 1.45, overflowWrap: 'anywhere' } }, entry.description)
          // 原文无 whenToUse 就不渲染该行，不放占位文案。
          const usageLine = entry.usage === '' ? null : React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', marginTop: '2px', lineHeight: 1.45, overflowWrap: 'anywhere' } },
            translate('skills.apply.usage') + '：' + entry.usage)
          // AI 注释块：只存插件侧车索引、只在面板展示；正文变更后自动标记过期。
          const noteLine = entry.note !== undefined ? React.createElement('div', { 'data-testid': 'skill-note-' + entry.name, style: { marginTop: '6px', padding: '7px 10px', borderRadius: '7px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l2)', fontSize: '14px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)', display: 'flex', gap: '8px', alignItems: 'flex-start' } },
            React.createElement('div', { style: { minWidth: 0, flex: 1 } },
              entry.note.stale === true ? React.createElement('div', { style: { marginBottom: '3px', color: 'var(--dsw-alias-state-warn-primary)' } }, controlGlyph('warning'), ' ', translate('skills.note.stale')) : null,
              React.createElement('div', { style: { overflowWrap: 'anywhere' } },
                React.createElement('span', { style: { fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, translate('skills.apply.description') + '：'),
                React.createElement('span', null, entry.note.description)),
              entry.note.usage === '' ? null : React.createElement('div', { style: { overflowWrap: 'anywhere', marginTop: '3px' } },
                React.createElement('span', { style: { fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, translate('skills.apply.usage') + '：'),
                React.createElement('span', null, entry.note.usage))),
            React.createElement('button', { type: 'button', 'data-testid': 'skill-note-remove-' + entry.name, onClick: () => void clearNote(entry), 'aria-label': translate('skills.note.remove'), title: translate('skills.note.remove'), style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', fontSize: '13px', flexShrink: 0, lineHeight: 1 } }, controlGlyph('close'))) : null
          const invalidLine = entry.invalid !== undefined ? React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-state-warn-primary)', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            controlGlyph('warning'), ' ', invalidLegacy ? translate('skills.invalid.legacy') : translate('skills.invalid.other', { reason: entry.invalid }),
            invalidLegacy && entry.writable ? React.createElement('button', { type: 'button', 'data-testid': 'skill-fix-' + entry.name, onClick: () => void fixLegacyKeys(entry), title: confirmingKey === entry.id + ':fix' ? translate('skills.switch.confirm') : undefined, style: { fontSize: '11px', padding: '2px 9px', borderRadius: 'var(--dsh-svc-radius-control)', border: '1px solid var(--dsw-alias-state-warn-primary)', background: confirmingKey === entry.id + ':fix' ? 'rgba(198,128,0,0.14)' : 'transparent', color: 'var(--dsw-alias-state-warn-primary)', cursor: 'pointer' } }, confirmingKey === entry.id + ':fix' ? translate('skills.switch.confirm') : translate('skills.fix.legacy')) : null) : null
          const switches = entry.invalid === undefined ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px', alignItems: 'flex-end', flexShrink: 0 } },
            React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: '7px', fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)' } }, translate('skills.switch.model'),
              pillSwitch(entry.invocation.model, { testid: 'skill-switch-model-' + entry.name, disabled: !entry.writable, armed: confirmingKey === entry.id + ':model', title: confirmingKey === entry.id + ':model' ? translate('skills.switch.confirm') : undefined, onClick: () => void toggleSkill(entry, 'model') })),
            React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: '7px', fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)' } }, translate('skills.switch.user'),
              pillSwitch(entry.invocation.user, { testid: 'skill-switch-user-' + entry.name, disabled: !entry.writable, armed: confirmingKey === entry.id + ':user', title: confirmingKey === entry.id + ':user' ? translate('skills.switch.confirm') : undefined, onClick: () => void toggleSkill(entry, 'user') })),
            data !== null && data.llmAvailable ? React.createElement('button', { type: 'button', 'data-testid': 'skill-describe-' + entry.name, onClick: () => void openDescribe(entry), className: svcButtonClass('row'), style: { fontSize: '11px', padding: '3px 10px' } }, controlGlyph('generate'), ' ', translate('skills.describe.button')) : null) : null
          const headerRow = React.createElement('button', { type: 'button', 'data-testid': 'skill-header-' + entry.name, 'aria-expanded': String(expanded), onClick: () => toggleSkillExpanded(entry.id), style: { display: 'flex', alignItems: 'flex-start', gap: '8px', width: '100%', padding: 0, border: 0, background: 'transparent', color: 'inherit', textAlign: 'left', cursor: 'pointer' } },
            React.createElement('span', { 'aria-hidden': 'true', style: { flexShrink: 0, fontSize: '11px', lineHeight: '20px', color: 'var(--dsw-alias-label-tertiary)' } }, controlGlyph('expand', expanded)),
            React.createElement('div', { style: { minWidth: 0, flex: 1 } }, nameLine))
          const body = expanded ? React.createElement('div', { 'data-testid': 'skill-body-' + entry.name, style: { marginTop: '2px' } },
            React.createElement('div', { style: { display: 'flex', gap: '12px', alignItems: 'flex-start', justifyContent: 'space-between' } },
              React.createElement('div', { style: { minWidth: 0, flex: 1 } }, descLine, usageLine),
              switches),
            noteLine) : null
          return React.createElement('div', { key: entry.id, 'data-testid': 'skill-entry-' + entry.name, style: expanded || describe?.entry.id === entry.id ? { ...entryCard, gridColumn: '1/-1' } : entryCard },
            headerRow,
            invalidLine,
            body)
        }

        const renderLogBox = (testid, lines, showHeader) => lines.length === 0 ? null : React.createElement('div', { 'data-testid': testid, style: { marginTop: '9px', padding: '7px 10px', borderRadius: '7px', background: 'var(--dsw-alias-bg-layer-3)', border: '1px solid var(--dsw-alias-border-l2)', maxHeight: '130px', overflowY: 'auto' } },
          showHeader ? React.createElement('div', { style: { fontSize: '11px', fontWeight: 700, color: 'var(--dsw-alias-label-secondary)', marginBottom: '3px' } }, translate('skills.log.title')) : null,
          ...lines.map((line, index) => React.createElement('div', { key: index, style: { fontSize: '11px', lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', overflowWrap: 'anywhere' } }, line)))

        const renderDescribeDialog = (entryOverride) => {
          if (describe === null) return null
          const entry = entryOverride ?? describe.entry
          const { models, modelItem, draft, busy, error, applied } = describe
          const inputStyle = { fontSize: '12px', padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', maxWidth: '100%' }
          const diffRows = draft === null ? null : [['description', entry.note !== undefined ? entry.note.description : '', draft.description], ['usage', entry.note !== undefined ? entry.note.usage : '', draft.usage === '' ? null : draft.usage]].map(([field, oldText, newText]) =>
            React.createElement('div', { key: field, 'data-testid': 'skill-diff-' + field, style: { marginBottom: '9px' } },
              React.createElement('div', { style: { fontSize: '12px', fontWeight: 700, marginBottom: '3px' } }, translate('skills.apply.' + field)),
              React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', textDecoration: 'line-through', lineHeight: 1.45 } }, translate('skills.apply.old') + '：' + (oldText === '' ? '—' : oldText)),
              React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-primary)', lineHeight: 1.45 } }, translate('skills.apply.new') + '：' + (newText === null ? translate('skills.apply.keepusage') : newText))))
          return React.createElement('div', { key: 'skill-describe-' + entry.id, 'data-testid': 'skill-describe-dialog', style: { gridColumn: '1/-1', minWidth: 0, overflowWrap: 'anywhere', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '12px', padding: '14px 16px', marginBottom: '14px', background: 'var(--dsh-svc-raised-bg)' } },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' } },
              React.createElement('div', { style: { fontSize: '14px', fontWeight: 700 } }, translate('skills.describe.title', { name: entry.name })),
              React.createElement('button', { type: 'button', 'aria-label': translate('skills.close'), onClick: () => setDescribe(null), style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', fontSize: '15px' } }, controlGlyph('close'))),
            models === null && error === '' ? React.createElement('p', { role: 'status', style: hint }, translate('skills.describe.models.loading')) : null,
            (models === null && error !== '') || models?.length === 0 ? React.createElement('button', { type: 'button', 'data-testid': 'skill-models-retry', onClick: () => void openDescribe(entry), className: svcButtonClass('neutral', 'sm') }, translate('editor.retry')) : null,
            models !== null && models.length === 0 ? React.createElement('p', { style: hint }, translate('skills.describe.models.empty')) : null,
            models !== null && models.length > 0 ? React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '10px', flexWrap: 'wrap' } },
              React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, translate('skills.describe.model')),
              React.createElement('select', { 'data-testid': 'skill-describe-model', value: modelItem === null ? '' : skillModelKey(modelItem), onChange: (event) => setDescribe((prev) => prev === null ? prev : { ...prev, modelItem: models.find((item) => skillModelKey(item) === event.target.value) ?? null }), style: inputStyle },
                models.map((item) => React.createElement('option', { key: skillModelKey(item), value: skillModelKey(item) }, item.providerName + ' / ' + item.name))),
              draft === null ? React.createElement('button', { type: 'button', 'data-testid': 'skill-describe-run', disabled: busy || modelItem === null, onClick: () => void runDescribe(), className: svcButtonClass('neutral', 'sm') }, busy ? translate('skills.describe.running') : translate('skills.describe.run')) : null) : null,
            error !== '' ? React.createElement('p', { 'data-testid': 'skill-describe-error', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, mapSkillErrorMessage(translate, error)) : null,
            renderLogBox('skill-describe-log', describeLogs.map((line) => formatSkillLogLine(translate, line))),
            diffRows,
            applied ? React.createElement('p', { 'data-testid': 'skill-apply-done', style: { ...hint, color: 'var(--dsw-alias-label-secondary)' } }, '✓ ' + translate('skills.apply.done')) : null,
            draft !== null && !applied ? React.createElement('p', { 'data-testid': 'skill-note-disclaimer', style: { ...hint, fontSize: '11px' } }, translate('skills.note.panelOnly')) : null,
            draft !== null && !applied ? React.createElement('button', { type: 'button', 'data-testid': 'skill-apply-confirm', disabled: busy, onClick: () => void applyDraft(), className: svcButtonClass('primary', 'sm') }, translate('skills.apply.confirm')) : null)
        }

        // 过滤后的可见条目：顶部「全部展开」按钮、图表交互筛选与分组列表共用同一份口径。
        const allEntries = data !== null && Array.isArray(data.entries) ? data.entries : []
        const needle = filterText.trim().toLowerCase()
        const hasFacetFilters = statusFilter !== '' || sourceFilter !== '' || noteFilter !== ''
        const toggleStatusFilter = (next) => { setStatusFilter((prev) => prev === next ? '' : next); setRenderLimit(SKILLS_RENDER_BATCH) }
        const toggleSourceFilter = (next) => { setSourceFilter((prev) => prev === next ? '' : next); setRenderLimit(SKILLS_RENDER_BATCH) }
        const toggleNoteFilter = (next) => { setNoteFilter((prev) => prev === next ? '' : next); setRenderLimit(SKILLS_RENDER_BATCH) }
        const clearFacetFilters = () => { setStatusFilter(''); setSourceFilter(''); setNoteFilter(''); setRenderLimit(SKILLS_RENDER_BATCH) }
        const entryStatusKey = (entry) => {
          if (entry.invalid !== undefined) return 'invalid'
          if (entry.invocation?.model) return 'auto'
          if (entry.invocation?.user) return 'manual'
          return 'disabled'
        }
        const visibleEntries = data === null ? [] : allEntries.filter((entry) => {
          if (needle !== '' && !entry.name.toLowerCase().includes(needle)) return false
          if (statusFilter !== '' && entryStatusKey(entry) !== statusFilter) return false
          if (sourceFilter !== '' && entry.source !== sourceFilter) return false
          if (noteFilter === 'annotated' && !entry.annotated) return false
          if (noteFilter === 'unannotated' && (entry.invalid !== undefined || entry.annotated)) return false
          if (noteFilter === 'stale' && !(entry.annotated && entry.note?.stale === true)) return false
          return true
        })
        const expandedSkillSet = new Set(expandedSkillIds)
        const allVisibleExpanded = visibleEntries.length > 0 && visibleEntries.every((entry) => expandedSkillSet.has(entry.id))
        const toggleAllVisible = () => {
          const visibleIds = visibleEntries.map((entry) => entry.id)
          if (allVisibleExpanded) {
            const hide = new Set(visibleIds)
            setExpandedSkillIds((prev) => prev.filter((id) => !hide.has(id)))
            return
          }
          setExpandedSkillIds((prev) => [...new Set([...prev, ...visibleIds])])
        }

        const renderSkillsOverview = () => {
          if (data === null || allEntries.length === 0) return null
          const total = allEntries.length
          const counts = { auto: 0, manual: 0, disabled: 0, invalid: 0 }
          let validTotal = 0
          let freshNotes = 0
          let staleNotes = 0
          let shadowedCount = 0
          let readonlyCount = 0
          const sourceMap = new Map()
          for (const entry of allEntries) {
            const status = entryStatusKey(entry)
            counts[status] += 1
            if (status !== 'invalid') {
              validTotal += 1
              if (entry.annotated) {
                if (entry.note?.stale === true) staleNotes += 1
                else freshNotes += 1
              }
            }
            if (entry.shadowed) shadowedCount += 1
            if (!entry.writable) readonlyCount += 1
            const srcKey = entry.source || 'custom'
            sourceMap.set(srcKey, (sourceMap.get(srcKey) || 0) + 1)
          }
          const annotatedTotal = freshNotes + staleNotes
          const unannotatedTotal = Math.max(0, validTotal - annotatedTotal)
          const noteCoveragePct = validTotal > 0 ? Math.round((annotatedTotal / validTotal) * 100) : 0
          const freshPct = validTotal > 0 ? Math.round((freshNotes / validTotal) * 100) : 0
          const stalePct = validTotal > 0 ? Math.round((staleNotes / validTotal) * 100) : 0
          const sourceRows = Array.from(sourceMap.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          const maxSourceCount = sourceRows.reduce((max, [, cnt]) => Math.max(max, cnt), 1)

          const statusSegments = [
            { key: 'auto', label: translate('skills.group.auto'), count: counts.auto, color: '#2fbf71' },
            { key: 'manual', label: translate('skills.group.manual'), count: counts.manual, color: '#4f8cff' },
            { key: 'disabled', label: translate('skills.group.disabled'), count: counts.disabled, color: '#8b98a8' },
            { key: 'invalid', label: translate('skills.visual.invalid'), count: counts.invalid, color: '#f3a83b' },
          ]
          const kpiCard = { padding: '10px 12px', borderRadius: '8px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '7px' }
          const kpiHead = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }
          const kpiLabel = { fontSize: '11.5px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' }
          const chipBtnStyle = (active, accent) => ({
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            padding: '2px 7px',
            borderRadius: '6px',
            border: active ? `1px solid ${accent}` : '1px solid var(--dsw-alias-border-l1)',
            background: active ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
            color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
            font: 'inherit',
            fontSize: '12px',
            fontWeight: active ? 650 : 500,
            cursor: 'pointer',
            fontVariantNumeric: 'tabular-nums',
          })

          return React.createElement('div', { 'data-testid': 'skills-overview-panel', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%,185px), 1fr))', gap: '16px', marginBottom: '16px' } },
            // 卡 1：调用状态分布（可点击筛选）
            React.createElement('div', { 'data-testid': 'skills-kpi-status', style: kpiCard },
              React.createElement('div', { style: kpiHead },
                React.createElement('span', { style: kpiLabel }, translate('skills.visual.statusTitle')),
                React.createElement('span', { style: Object.assign({}, svcBadgeStyle('info'), { fontSize: '12px', padding: '1px 6px' }) }, translate('skills.visual.totalCount', { count: total }))),
              React.createElement('div', { 'data-testid': 'skills-status-bar', 'aria-hidden': 'true', style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: '2px' } },
                statusSegments.filter((seg) => seg.count > 0).map((seg) => React.createElement('div', {
                  key: seg.key,
                  title: `${seg.label}: ${seg.count}`,
                  style: { width: Math.max(4, (seg.count / total) * 100) + '%', height: '100%', background: seg.color },
                }))),
              React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } },
                statusSegments.filter((seg) => seg.count > 0 || seg.key !== 'invalid').map((seg) => React.createElement('button', {
                  key: seg.key,
                  type: 'button',
                  'data-testid': 'skills-filter-status-' + seg.key,
                  'aria-pressed': String(statusFilter === seg.key),
                  onClick: () => toggleStatusFilter(seg.key),
                  style: chipBtnStyle(statusFilter === seg.key, seg.color),
                },
                  React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: seg.color, flexShrink: 0 } }),
                  seg.label,
                  React.createElement('span', { style: { fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, String(seg.count)))))),
            // 卡 2：AI 注释覆盖率（可点击筛选）
            React.createElement('div', { 'data-testid': 'skills-kpi-notes', style: kpiCard },
              React.createElement('div', { style: kpiHead },
                React.createElement('span', { style: kpiLabel }, translate('skills.visual.notesTitle')),
                React.createElement('span', { style: { fontSize: '14px', fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-primary)' } }, `${noteCoveragePct}%`)),
              React.createElement('div', { 'data-testid': 'skills-notes-bar', 'aria-hidden': 'true', style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: freshNotes > 0 && staleNotes > 0 ? '2px' : 0 } },
                freshNotes > 0 ? React.createElement('div', { style: { width: Math.max(3, freshPct) + '%', height: '100%', background: 'var(--dsh-svc-success)' } }) : null,
                staleNotes > 0 ? React.createElement('div', { style: { width: Math.max(3, stalePct) + '%', height: '100%', background: '#f3a83b' } }) : null),
              React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } },
                React.createElement('button', {
                  type: 'button',
                  'data-testid': 'skills-filter-note-annotated',
                  'aria-pressed': String(noteFilter === 'annotated'),
                  onClick: () => toggleNoteFilter('annotated'),
                  style: chipBtnStyle(noteFilter === 'annotated', '#2fbf71'),
                },
                  React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: '#2fbf71', flexShrink: 0 } }),
                  translate('skills.visual.noteAnnotated'),
                  React.createElement('span', { style: { fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, String(annotatedTotal))),
                React.createElement('button', {
                  type: 'button',
                  'data-testid': 'skills-filter-note-unannotated',
                  'aria-pressed': String(noteFilter === 'unannotated'),
                  onClick: () => toggleNoteFilter('unannotated'),
                  style: chipBtnStyle(noteFilter === 'unannotated', '#4f8cff'),
                },
                  React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: '#8b98a8', flexShrink: 0 } }),
                  translate('skills.visual.noteUnannotated'),
                  React.createElement('span', { style: { fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, String(unannotatedTotal))),
                staleNotes > 0 ? React.createElement('button', {
                  type: 'button',
                  'data-testid': 'skills-filter-note-stale',
                  'aria-pressed': String(noteFilter === 'stale'),
                  onClick: () => toggleNoteFilter('stale'),
                  style: chipBtnStyle(noteFilter === 'stale', '#f3a83b'),
                },
                  React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: '#f3a83b', flexShrink: 0 } }),
                  translate('skills.visual.noteStale'),
                  React.createElement('span', { style: { fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, String(staleNotes))) : null)),
            // 卡 3：来源目录分布（横向柱条，可点击筛选）
            React.createElement('div', { 'data-testid': 'skills-kpi-sources', style: kpiCard },
              React.createElement('div', { style: kpiHead },
                React.createElement('span', { style: kpiLabel }, translate('skills.visual.sourcesTitle')),
                React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' } },
                  shadowedCount > 0 ? React.createElement('span', { style: Object.assign({}, svcBadgeStyle('warning'), { fontSize: '12px', padding: '0 5px' }) }, translate('skills.visual.shadowedCount', { count: shadowedCount })) : null,
                  readonlyCount > 0 ? React.createElement('span', { style: Object.assign({}, svcBadgeStyle('neutral'), { fontSize: '12px', padding: '0 5px' }) }, translate('skills.visual.readonlyCount', { count: readonlyCount })) : null,
                  shadowedCount === 0 && readonlyCount === 0 ? React.createElement('span', { style: Object.assign({}, svcBadgeStyle('neutral'), { fontSize: '12px', padding: '1px 6px' }) }, translate('skills.visual.sourceKinds', { count: sourceRows.length })) : null)),
              React.createElement('div', { style: { display: 'grid', gap: '4px' } },
                sourceRows.slice(0, 4).map(([srcKey, cnt]) => {
                  const srcLabel = translate('skills.source.' + srcKey) === 'skills.source.' + srcKey ? srcKey : translate('skills.source.' + srcKey)
                  const barPct = Math.max(8, Math.round((cnt / maxSourceCount) * 100))
                  const active = sourceFilter === srcKey
                  return React.createElement('button', {
                    key: srcKey,
                    type: 'button',
                    'data-testid': 'skills-source-bar-' + srcKey,
                    'aria-pressed': String(active),
                    onClick: () => toggleSourceFilter(srcKey),
                    style: {
                      display: 'grid',
                      gridTemplateColumns: 'minmax(0, 1fr) 56px 24px',
                      alignItems: 'center',
                      gap: '6px',
                      width: '100%',
                      padding: '2px 4px',
                      borderRadius: '5px',
                      border: active ? '1px solid #4f8cff' : '1px solid transparent',
                      background: active ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
                      color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
                      font: 'inherit',
                      fontSize: '11px',
                      textAlign: 'left',
                      cursor: 'pointer',
                    },
                  },
                    React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: active ? 650 : 500 } }, srcLabel),
                    React.createElement('span', { 'aria-hidden': 'true', style: { display: 'block', height: '5px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                      React.createElement('span', { style: { display: 'block', height: '100%', width: barPct + '%', background: active ? '#4f8cff' : 'rgba(79, 140, 255, 0.55)', ...fullRound('999px') } })),
                    React.createElement('span', { style: { textAlign: 'right', fontWeight: 650, fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-primary)' } }, String(cnt)))
                }))))
        }

        const renderGroups = () => {
          if (data === null || data.entries.length === 0) return React.createElement('div', null,
            describe !== null ? renderDescribeDialog() : null,
            React.createElement('p', { style: hint }, translate('skills.empty')))
          if (visibleEntries.length === 0 && hasFacetFilters) {
            return React.createElement('div', { 'data-testid': 'skills-filtered-empty', style: { padding: '14px', borderRadius: '8px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
              describe !== null ? renderDescribeDialog() : null,
              React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, translate('skills.visual.emptyFiltered')),
              React.createElement('button', { type: 'button', className: svcButtonClass('ghost', 'sm'), onClick: clearFacetFilters }, translate('skills.visual.clearFilters')))
          }
          const invalidEntries = visibleEntries.filter((entry) => entry.invalid !== undefined)
          const validEntries = visibleEntries.filter((entry) => entry.invalid === undefined)
          const GROUP_ACCENT = { auto: '#2fbf71', manual: '#4f8cff', disabled: '#8b98a8' }
          const groups = [
            ['skills.group.auto', validEntries.filter((entry) => entry.invocation.model)],
            ['skills.group.manual', validEntries.filter((entry) => !entry.invocation.model && entry.invocation.user)],
            ['skills.group.disabled', validEntries.filter((entry) => !entry.invocation.model && !entry.invocation.user)],
          ]
          let budget = renderLimit
          const shownInvalid = invalidEntries.slice(0, budget)
          budget -= shownInvalid.length
          const shownGroups = groups.map(([label, items]) => {
            const shown = items.slice(0, budget)
            budget -= shown.length
            return [label, items, shown]
          })
          const shownCount = shownInvalid.length + shownGroups.reduce((sum, [, , shown]) => sum + shown.length, 0)
          const remaining = visibleEntries.length - shownCount
          // 正在编辑的注释草稿不属于列表切片：条目被过滤、换组或翻到未渲染页后仍保留对话框。
          const isDraft = (entry) => entry.id === describe.entry.id
          const detachedDescribe = describe !== null && !shownInvalid.some(isDraft) && !shownGroups.some(([, , shown]) => shown.some(isDraft)) ? renderDescribeDialog() : null
          const renderItem = (entry) => {
            const entryNode = renderEntry(entry)
            if (describe !== null && describe.entry.id === entry.id) {
              return [entryNode, renderDescribeDialog(entry)]
            }
            return [entryNode]
          }
          return React.createElement('div', null,
            detachedDescribe,
            shownInvalid.length > 0 ? React.createElement('div', { 'data-testid': 'skills-invalid-group', style: { ...skillsGrid, marginBottom: '12px' } }, shownInvalid.flatMap(renderItem)) : null,
            shownGroups.map(([label, items, shown]) => {
              if (shown.length === 0) return null
              const groupKey = label.split('.').pop()
              return React.createElement('div', { key: label, 'data-testid': 'skills-group-' + groupKey, style: { ...skillsGrid, marginBottom: '20px' } },
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', gridColumn: '1/-1', fontSize: '15px', fontWeight: 700, margin: '0', color: 'var(--dsw-alias-label-secondary)' } },
                  React.createElement('span', { 'aria-hidden': 'true', style: { width: '8px', height: '8px', ...fullRound('50%'), background: GROUP_ACCENT[groupKey] || '#8b98a8', flexShrink: 0 } }),
                  translate(label) + ' · ' + items.length),
                shown.flatMap(renderItem))
            }),
            remaining > 0 ? React.createElement('button', {
              type: 'button',
              'data-testid': 'skills-list-show-more',
              className: svcButtonClass('neutral', 'sm'),
              onClick: () => setRenderLimit((current) => current + SKILLS_RENDER_BATCH),
            }, translate('skills.list.showMore', { remaining })) : null)
        }

        // 跳过原因 → 本地化标签：已知原因走词典，未知原因原样透出（已注释条目不再进跳过清单，
        // 而是单列「将覆盖」候选，见 renderBatchCard）。
        const skipReasonLabel = (reason) => {
          if (reason === 'shadowed') return translate('skills.skip.shadowed')
          if (typeof reason === 'string' && reason.startsWith('legacy-invocation-key')) return translate('skills.skip.reason.legacy-invocation-key')
          const mapped = translate('skills.skip.reason.' + reason)
          return mapped === 'skills.skip.reason.' + reason ? reason : mapped
        }

        const renderBatchCard = () => {
          // 页面刷新会丢掉本端计划但宿主仍停在 planned（孤儿状态）：此时按空闲处理，
          // 让「生成计划」按钮回来形成闭环，而不是卡在没有可用按钮的死路里。
          const effectivePhase = batch !== null && batch.phase === 'planned' && batchPlan === null ? 'idle' : batch !== null ? batch.phase : 'idle'
          const phaseLabel = effectivePhase
          const progress = batch !== null && batch.total > 0 ? Math.round((batch.done / batch.total) * 100) : 0
          const batchAnnotatedCount = Array.isArray(batchPlan?.annotated) ? batchPlan.annotated.length : 0
          const batchPlanTotal = batchPlan !== null ? (batchPlan.candidates.length + batchAnnotatedCount + batchPlan.skipped.length) : 0
          return React.createElement('div', { 'data-testid': 'skills-batch-card', style: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '12px', padding: '13px 15px', margin: '12px 0', background: 'var(--dsh-svc-raised-bg)' } },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' } },
              React.createElement('div', { style: { fontSize: '13.5px', fontWeight: 700 } }, translate('skills.batch.title')),
              React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-collapse', onClick: () => setBatchCardOpen(false), style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', fontSize: '12px' } }, translate('skills.batch.collapse'), ' ', controlGlyph('expand', true))),
            React.createElement('p', { style: { ...hint, marginTop: '4px' } }, translate('skills.batch.hint')),
            modelsError ? React.createElement('div', { style: hint }, mapSkillErrorMessage(translate, modelsError), ' ',
              React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-models-retry', onClick: () => void refreshBatchModels(), className: svcButtonClass('neutral', 'sm') }, translate('editor.retry'))) : null,
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '9px', flexWrap: 'wrap' } },
              batchModels !== null && batchModels.length > 0 ? React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, translate('skills.batch.model'),
                React.createElement('select', { 'data-testid': 'skills-batch-model', value: batchModelItem === null ? '' : skillModelKey(batchModelItem), disabled: batchBusy || (batch !== null && batch.phase === 'running'), onChange: (event) => changeSkillsBatchModel(event.target.value), style: { fontSize: '12px', padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', maxWidth: '100%' } },
                  batchModels.map((item) => React.createElement('option', { key: skillModelKey(item), value: skillModelKey(item) }, item.providerName + ' / ' + item.name)))) : null,
              effectivePhase === 'idle' || effectivePhase === 'done' || effectivePhase === 'cancelled' ? React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-plan', disabled: batchBusy, onClick: () => void planBatch(), className: svcButtonClass('neutral', 'sm') }, translate('skills.batch.plan')) : null,
              batchPlan !== null ? React.createElement('span', { 'data-testid': 'skills-batch-candidates', style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
                translate('skills.batch.candidates', { count: batchPlan.candidates.length }) + (batchPlan.estBytes > 0 ? ' · ' + translate('skills.batch.estBytes', { size: formatSkillBytes(batchPlan.estBytes) }) : '') + (batchAnnotatedCount > 0 ? ' · ' + translate('skills.batch.annotated', { count: batchAnnotatedCount }) : '') + ' · ' + translate('skills.batch.skipped', { count: batchPlan.skipped.length })) : null,
              batchPlan !== null && effectivePhase === 'planned' ? React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-start', disabled: batchBusy || (batchPlan.candidates.length === 0 && batchAnnotatedCount === 0), onClick: () => void startBatch(), title: batchAnnotatedArmed ? translate('skills.switch.confirm') : undefined, className: svcButtonClass('primary', 'sm'), ...(batchAnnotatedArmed ? { style: { background: 'var(--dsh-svc-warning)', borderColor: 'var(--dsh-svc-warning)' } } : {}) }, batchAnnotatedArmed && batchAnnotatedCount > 0 ? translate('skills.batch.forceConfirm', { count: batchAnnotatedCount }) : translate('skills.batch.start')) : null,
              batch !== null && batch.phase === 'running' ? React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-cancel', onClick: () => void cancelBatch(), className: svcButtonClass('dangerGhost', 'sm') }, translate('skills.batch.cancel')) : null,
              batch !== null ? React.createElement('span', { 'data-testid': 'skills-batch-phase', style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('skills.batch.phase.' + phaseLabel)) : null),
            batchPlan !== null && batchPlanTotal > 0
              ? React.createElement('div', { 'data-testid': 'skills-batch-plan-bar', 'aria-hidden': 'true', style: { marginTop: '8px', height: '6px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: '2px' } },
                  batchPlan.candidates.length > 0 ? React.createElement('div', { style: { width: Math.max(4, (batchPlan.candidates.length / batchPlanTotal) * 100) + '%', height: '100%', background: '#4f8cff' } }) : null,
                  batchAnnotatedCount > 0 ? React.createElement('div', { style: { width: Math.max(4, (batchAnnotatedCount / batchPlanTotal) * 100) + '%', height: '100%', background: '#f3a83b' } }) : null,
                  batchPlan.skipped.length > 0 ? React.createElement('div', { style: { width: Math.max(4, (batchPlan.skipped.length / batchPlanTotal) * 100) + '%', height: '100%', background: '#8b98a8' } }) : null)
              : null,
            batchPlan !== null && batchPlan.candidates.length === 0 && batchAnnotatedCount === 0 ? React.createElement('p', { style: hint }, translate('skills.batch.no-candidates')) : null,
            // 跳过清单不只报数量：可展开查看每条的名称与原因（宿主本来就下发了 name+reason）。
            (() => {
              if (batchPlan === null || batchPlan.skipped.length === 0) return null
              return React.createElement('div', { 'data-testid': 'skills-batch-skipped', style: { marginTop: '6px' } },
                React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-skipped-toggle', onClick: () => setSkippedOpen((value) => !value), style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', fontSize: '11.5px', padding: 0 } },
                  controlGlyph('expand', skippedOpen), ' ', translate('skills.skippedList') + '（' + batchPlan.skipped.length + '）'),
                skippedOpen ? React.createElement('div', { style: { marginTop: '4px', fontSize: '11.5px', lineHeight: 1.6, color: 'var(--dsw-alias-label-tertiary)' } },
                  batchPlan.skipped.map((item, index) => React.createElement('div', { key: item.id ?? index, 'data-testid': 'skills-batch-skipped-item' },
                    (item.name === '' ? item.id : item.name) + translate('skills.colon') + skipReasonLabel(item.reason)))) : null)
            })(),
            // 将覆盖清单：已注释条目单列，展开看名称（强制覆盖前先看后果清单，两段式确认具象化）。
            (() => {
              const annotatedItems = Array.isArray(batchPlan?.annotated) ? batchPlan.annotated : []
              if (batchPlan === null || annotatedItems.length === 0) return null
              return React.createElement('div', { 'data-testid': 'skills-batch-annotated', style: { marginTop: '6px' } },
                React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-annotated-toggle', onClick: () => setAnnotatedListOpen((value) => !value), style: { border: 0, background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', fontSize: '11.5px', padding: 0 } },
                  controlGlyph('expand', annotatedListOpen), ' ', translate('skills.batch.annotatedList') + '（' + annotatedItems.length + '）'),
                annotatedListOpen ? React.createElement('div', { style: { marginTop: '4px', fontSize: '11.5px', lineHeight: 1.6, color: 'var(--dsh-svc-warning)' } },
                  annotatedItems.map((item, index) => React.createElement('div', { key: item.id ?? index, 'data-testid': 'skills-batch-annotated-item' },
                    (item.name === '' ? item.id : item.name)))) : null)
            })(),
            batch !== null && batch.total > 0 && effectivePhase !== 'idle' ? (() => {
              const failuresNode = Array.isArray(batch.failures) && batch.failures.length > 0 ? React.createElement('div', { 'data-testid': 'skills-batch-failures', style: { marginTop: '7px', fontSize: '11.5px', color: 'var(--dsw-alias-state-error-primary)', lineHeight: 1.5 } },
                translate('skills.batch.failures', { count: batch.failures.length }) + '：' + batch.failures.map((failure) => failure.name + '(' + failure.reason + ')').join('、')) : null
              const logLines = Array.isArray(batch.logs) ? batch.logs : []
              const logNode = logLines.length === 0 ? null : React.createElement('div', null,
                React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-log-toggle', onClick: () => setBatchLogOpen((value) => !value), style: { marginTop: '7px', border: 0, background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer', fontSize: '11.5px', padding: 0 } },
                  controlGlyph('expand', batchLogOpen), ' ', translate('skills.log.title') + '（' + logLines.length + '）'),
                batchLogOpen ? renderLogBox('skills-batch-log', logLines.slice(-30).map((line) => formatSkillLogLine(translate, line)), false) : null)
              return React.createElement('div', { style: { marginTop: '10px' } },
                React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '5px' } },
                  React.createElement('div', { 'data-testid': 'skills-batch-progress', role: 'status', style: { minWidth: 0, overflowWrap: 'anywhere', fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' } },
                    translate('skills.batch.progress', { done: batch.done, total: batch.total }) + (batch.current !== null ? ' · ' + translate('skills.batch.current', { name: batch.current }) : '')),
                  React.createElement('span', { style: { fontSize: '11.5px', fontWeight: 650, color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums' } }, `${progress}%`)),
                React.createElement('div', { style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex' } },
                  React.createElement('div', { style: { height: '100%', width: progress + '%', background: 'var(--dsh-svc-success)', ...fullRound('999px'), transition: 'width .3s' } })),
                failuresNode,
                logNode)
            })() : null)
        }

        // 批量注释默认折叠成单个入口按钮；有任务在途（运行/待开始）时自动展开。
        const [batchCardOpen, setBatchCardOpen] = useState(false)
        useEffect(() => {
          if (batch !== null && (batch.phase === 'running' || batch.phase === 'planned')) setBatchCardOpen(true)
        }, [batch !== null && batch.phase])
        // 维护子页统一用卡式容器（同 subagent-section 的 cardStyle / restart-card 的 card），
        // 使本页首块与其它子页一样从 tab-panel 内容顶开始、底部留出同量留白。
        return React.createElement('div', { 'data-testid': 'skills-section', style: svcCardStyle() },
          React.createElement(SvcSectionHeader, {
            title: translate('tabs.skills'),
            action: React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              data !== null && data.llmAvailable ? React.createElement('button', { type: 'button', 'data-testid': 'skills-batch-toggle', 'aria-expanded': String(batchCardOpen), onClick: () => setBatchCardOpen((value) => !value), className: svcButtonClass('neutral', 'sm'), ...(batchCardOpen ? { style: { borderColor: 'var(--dsw-alias-label-dimmed)' } } : {}) }, controlGlyph('expand', batchCardOpen), ' ', translate('skills.batch.toggle')) : null,
              // 条目默认折叠：一键全开/全收当前可见条目（过滤后只作用于命中的那些）。
              React.createElement('button', { type: 'button', 'data-testid': 'skills-expand-all', 'data-variant': 'neutral', disabled: visibleEntries.length === 0, className: svcButtonClass('neutral', 'sm'), onClick: () => toggleAllVisible() }, allVisibleExpanded ? translate('skills.collapseAll') : translate('skills.expandAll')),
              React.createElement('button', { type: 'button', 'data-testid': 'skills-refresh', 'data-variant': 'neutral', className: svcButtonClass('neutral', 'sm'), onClick: () => void load(), 'aria-label': translate('skills.refresh'), title: translate('skills.refresh') }, refreshGlyph())),
          }),
          React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', marginBottom: '10px' } },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', flex: '1 1 200px', minWidth: 0 } },
              React.createElement('input', { 'data-testid': 'skills-filter', type: 'search', 'aria-label': translate('skills.filter'), value: filterText, placeholder: translate('skills.filter'), onChange: (event) => { setFilterText(event.target.value); setRenderLimit(SKILLS_RENDER_BATCH) }, style: { fontSize: '12px', padding: '6px 10px', borderRadius: '7px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', flex: '1 1 240px', minWidth: 0, maxWidth: '420px', boxSizing: 'border-box' } }),
              hasFacetFilters ? React.createElement('div', { 'data-testid': 'skills-active-filters', style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                React.createElement('span', { style: Object.assign({}, svcBadgeStyle('info'), { fontSize: '11px', padding: '2px 7px' }) }, translate('skills.visual.filterActive', { shown: visibleEntries.length, total: allEntries.length })),
                React.createElement('button', { type: 'button', 'data-testid': 'skills-clear-filters', className: svcButtonClass('ghost', 'sm'), onClick: clearFacetFilters }, translate('skills.visual.clearFilters'))) : null)),
          loading && data === null ? React.createElement('p', { role: 'status', style: hint }, translate('version.loading')) : null,
          (error !== '' || batchError !== '') ? React.createElement('p', { 'data-testid': 'skills-error', role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, mapSkillErrorMessage(translate, error !== '' ? error : batchError)) : null,
          data !== null ? React.createElement('p', { style: hint }, translate('skills.fileScope')) : null,
          batchCardOpen && data !== null && data.llmAvailable ? renderBatchCard() : null,
          renderSkillsOverview(),
          renderGroups())
      }

      function QuotaSection() {
        const translate = useTranslation()
        const [quotaNav, setQuotaNav] = quotaNavToggle.useEnabled()
        const navSwitch = React.createElement(SvcShortcutToggle, {
          testId: 'quota-nav-switch',
          label: translate('quota.navToggle'),
          hint: translate('quota.navToggleHint'),
          checked: quotaNav,
          onToggle: () => setQuotaNav(!quotaNav),
        })
        return React.createElement('div', { 'data-dshsvc-root': '', className: 'dshsvc-page' },
          React.createElement(SvcPageHeader, { title: translate('quota.cardTitle'), secondary: navSwitch }),
          React.createElement('div', { style: SVC_TAB_PANEL_STYLE }, React.createElement(RemoteQuotaCard, { embedded: true })))
      }

      // ─── 会话管理（v0.35）：列表/搜索/详情/导出/归档/删除 ──────────────────
      // v0.36：体积不在列表下发，行内懒加载（sessions-bytes）；非正数不渲染占位符。
      function formatBytes(value) {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return ''
        if (value === 0) return '0 B'
        const units = ['B', 'KB', 'MB', 'GB']
        let size = value
        let unit = 0
        while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1 }
        return (unit === 0 ? String(size) : size.toFixed(1)) + ' ' + units[unit]
      }
      // 仅用于浏览摘要。按本地日历退一天，夏令时切换日不一定有 24 小时。
      function browseTime(value, translate, now = new Date()) {
        const date = new Date(value)
        if (!(date.getTime() > 0)) return { label: translate('sessions.status.unavailableTime') }
        const pad = n => String(n).padStart(2, '0')
        const day = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
        const yesterday = new Date(now)
        yesterday.setDate(now.getDate() - 1)
        const key = day(date)
        const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
        const prefix = key === day(now) ? translate('overview.backup.today')
          : key === day(yesterday) ? translate('time.yesterday')
          : date.getFullYear() === now.getFullYear() ? key.slice(5) : null
        return { label: prefix ? `${prefix} ${clock}` : key, title: `${key} ${clock}:${pad(date.getSeconds())}` }
      }
      function formatSessionTime(value, translate) {
        const { label, title } = browseTime(value, translate)
        return React.createElement('time', { title, dateTime: title ? new Date(value).toISOString() : undefined, className: 'dshsvc-number-hint' }, label)
      }
      // 会话行目录显示名：默认只显示末级目录；同名路径逐级补父级目录直到彼此可区分。
      // 根目录保持 "/"，空值不进入映射（调用方不渲染目录）；完整路径由调用方放在 title 上。
      function sessionPathLabels(paths) {
        const unique = []
        const seen = new Set()
        for (const value of Array.isArray(paths) ? paths : []) {
          if (typeof value !== 'string' || value === '') continue
          const raw = value.length > 1 ? (value.replace(/[\\/]+$/, '') || value) : value
          if (seen.has(raw)) continue
          seen.add(raw)
          unique.push(raw)
        }
        const segments = new Map()
        const labels = new Map()
        for (const raw of unique) {
          const parts = raw.split(/[\\/]+/).filter(Boolean)
          segments.set(raw, parts)
          labels.set(raw, parts.length > 0 ? parts[parts.length - 1] : raw)
        }
        // 每轮只给仍有同名冲突的路径补一级父目录；全部展开仍重名时停止，避免死循环。
        for (let round = 0; round <= 32; round += 1) {
          const groups = new Map()
          for (const raw of unique) {
            const label = labels.get(raw)
            const group = groups.get(label) || []
            group.push(raw)
            groups.set(label, group)
          }
          let changed = false
          for (const group of groups.values()) {
            if (group.length < 2) continue
            for (const raw of group) {
              const parts = segments.get(raw)
              const label = labels.get(raw)
              const depth = label.includes('/') ? label.split('/').length : 1
              if (depth < parts.length) {
                labels.set(raw, parts.slice(-(depth + 1)).join('/'))
                changed = true
              }
            }
          }
          if (!changed) break
        }
        return labels
      }
      // 会话行「更多」菜单浮层定位：默认右缘对齐触发钮、向下展开；
      // 触到视口左右/下缘时水平收回、垂直翻到上方，最后仍越界则夹回安全区。
      function sessionMenuPosition(trigger, menu, viewport, gutter = 8) {
        const t = trigger || {}
        const m = menu || {}
        const v = viewport || {}
        const width = Number.isFinite(v.width) && v.width > 0 ? v.width : 1024
        const height = Number.isFinite(v.height) && v.height > 0 ? v.height : 768
        const menuWidth = Number.isFinite(m.width) && m.width > 0 ? m.width : 148
        const menuHeight = Number.isFinite(m.height) && m.height > 0 ? m.height : 120
        const right = Number.isFinite(t.right) ? t.right : (Number.isFinite(t.left) ? t.left : 0)
        const left = Number.isFinite(t.left) ? t.left : right
        const bottom = Number.isFinite(t.bottom) ? t.bottom : (Number.isFinite(t.top) ? t.top : 0)
        const top = Number.isFinite(t.top) ? t.top : bottom
        let x = right - menuWidth
        if (x > width - gutter - menuWidth) x = width - gutter - menuWidth
        if (x < gutter) x = gutter
        let y = bottom + 4
        if (y + menuHeight > height - gutter) y = top - menuHeight - 4
        if (y < gutter) y = gutter
        if (y + menuHeight > height - gutter) y = Math.max(gutter, height - gutter - menuHeight)
        return { top: Math.round(y), left: Math.round(x) }
      }
      // 会话总览（图形区）：月份桶键按本地时区取 YYYY-MM；调色板与 project-space 方块图同源。
      function sessionMonthKey(value) {
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return ''
        const date = new Date(value)
        return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0')
      }
      const SESSIONS_OVERVIEW_PALETTE = ['#4f8cff', '#22a884', '#9b7bf5', '#f3a83b', '#26b8c9', '#d886bd', '#e6c84f', '#ee6b6e', '#8b98a8']
      const SESSIONS_MONTH_WINDOW = 12
      // 空 cwd 项目的筛选哨兵：'' 已被「未激活」占用；真实 cwd 不会包含 NUL 字符。
      const SESSIONS_NO_CWD_FILTER = '\u0000'
      function highlightSessionSnippet(text, query, keyPrefix) {
        const source = typeof text === 'string' ? text : ''
        const tokens = typeof query === 'string' ? query.trim().split(/\s+/).filter(Boolean) : []
        if (source === '' || tokens.length === 0) return source
        let pattern
        try {
          pattern = new RegExp(tokens.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'gi')
        } catch (_) {
          return source
        }
        const children = []
        let cursor = 0
        let match
        let index = 0
        while ((match = pattern.exec(source)) !== null) {
          if (match.index > cursor) children.push(source.slice(cursor, match.index))
          children.push(React.createElement('mark', { key: keyPrefix + '-' + index, 'data-testid': keyPrefix + '-' + index, style: { background: 'rgba(198,128,0,0.24)', color: 'inherit', borderRadius: '3px', padding: '0 1px' } }, match[0]))
          cursor = match.index + match[0].length
          index += 1
        }
        if (children.length === 0) return source
        if (cursor < source.length) children.push(source.slice(cursor))
        return children
      }
      function mapSessionError(translate, code) {
        // 白屏修复二道闸：rpcCall 出口已把枚举对象归一为字符串；此处兜底把一切
        // 非字符串（未来绕过归一层的形状）压成可读文本，杜绝对象进 React children。
        if (typeof code !== 'string') {
          const error = code && typeof code === 'object' ? code : {}
          return typeof error.message === 'string' && error.message !== '' ? error.message : typeof error.code === 'string' && error.code !== '' ? error.code : 'unknown'
        }
        if (code === 'feature-disabled') return translate('sessions.error.feature-disabled')
        if (code === 'session-not-found') return translate('sessions.error.session-not-found')
        if (code === 'live-session-rejected') return translate('sessions.error.live-session-rejected')
        if (code === 'delete-linked') return translate('sessions.error.delete-linked')
        if (code === 'session-not-archived') return translate('sessions.error.session-not-archived')
        if (code === 'unknown-delete-plan') return translate('sessions.error.unknown-delete-plan')
        if (code === 'delete-plan-expired') return translate('sessions.delete.error.expired')
        if (code === 'delete-busy') return translate('sessions.delete.error.busy')
        if (code === 'delete-failed') return translate('sessions.delete.error.failed')
        if (code === 'invalid-session-ids') return translate('sessions.error.invalid-session-ids')
        if (code === 'unarchive-unsupported') return translate('sessions.error.unarchive-unsupported')
        if (code === 'network') return translate('sessions.error.network')
        return code
      }
      // v0.36（用户点名「查看渲染优化」）：连续的系统事件合并为一块（DOM/视觉噪音双降），
      // 点击展开显示明细。普通事件原样保留。
      // v1.6.x（用户点名「tool 相关的消息也默认折叠」）：宿主对工具消息同样打 tool 标志
      // （tool/* 事件 + 通篇只有工具调用的 assistant/message），此处按**同类的连续事件**合并——
      // 系统事件与工具消息各自成块、绝不混排（两类事件语义不同，混排后块标题说不清）。
      // 记 firstIndex/lastIndex（块在 items 里的闭区间下标）：块成员恰好是这段切片，展开时直接
      // slice，不必按 seq 数值区间回扫全表（也免疫个别事件 seq 缺失）。
      // 返回 [{_block:'noise'|'tool', count, firstSeq, lastSeq, firstIndex, lastIndex} | event]。
      function collapseEventItems(items) {
        const out = []
        const list = Array.isArray(items) ? items : []
        for (let index = 0; index < list.length; index += 1) {
          const item = list[index]
          const kind = item.noise === true ? 'noise' : item.tool === true ? 'tool' : null
          if (kind === null) {
            out.push(item)
            continue
          }
          const last = out[out.length - 1]
          if (last !== undefined && last._block === kind) {
            last.count += 1
            last.lastSeq = item.seq
            last.lastIndex = index
          } else {
            out.push({ _block: kind, count: 1, firstSeq: item.seq, lastSeq: item.seq, firstIndex: index, lastIndex: index })
          }
        }
        return out
      }

      // v0.37 用户点名「查看详情后返回列表维持原位置」：进详情前记录列表滚动位置，返回时恢复。
      // 滚动容器不是本插件的 DOM——官方设置面板的内容列（.VOzbGW_options，overflow-y:auto）在
      // panel > content 里，跨列表⇄详情切换一直挂载（哈希类名跨版本会漂，故不按类名找）。
      // 从点击行的 DOM 祖先链向上找第一个「真的能滚」的滚动祖先（computed overflowY；测试替身
      // 无 document 时回落 inline style）。找不到容器（宽度撑不满/异常布局）= 无需恢复，静默降级。
      function findSessionScrollContainer(event) {
        let node = event !== null && event !== undefined && event.currentTarget ? event.currentTarget : null
        const doc = typeof document !== 'undefined' ? document : null
        while (node !== null && node !== undefined && node.nodeType === 1) {
          let overflowY = ''
          if (doc !== null && doc.defaultView && typeof doc.defaultView.getComputedStyle === 'function') {
            try {
              const style = doc.defaultView.getComputedStyle(node)
              overflowY = style ? String(style.overflowY || '') : ''
            } catch (_) { /* 个别节点 computed style 抛错：当无样式处理 */ }
          } else if (node.style) {
            overflowY = String(node.style.overflowY || node.style.overflow || '')
          }
          if ((overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay')
            && typeof node.scrollHeight === 'number' && typeof node.clientHeight === 'number'
            && node.scrollHeight > node.clientHeight + 1) {
            return node
          }
          node = node.parentNode
        }
        return null
      }

      // v0.37 搜索命中定位（参考 dsh-session-kb 的 Locate）：命中窗口渲染完成后把详情滚动到
      // 目标命中行并闪烁高亮 2s。行按 testid sessions-jump-target-<seq> 找（seq 来自宿主可信
      // 清单，非用户输入）；滚动为 best-effort——测试替身无真实 DOM/行未渲染时静默跳过。
      function jumpScrollToHit(seq) {
        if (typeof document === 'undefined' || document === null) return () => {}
        try {
          const element = document.querySelector('[data-testid="sessions-jump-target-' + seq + '"]')
          if (element === null || element === undefined) return () => {}
          try {
            element.scrollIntoView({ behavior: 'smooth', block: 'center' })
          } catch (_) {
            try { element.scrollIntoView() } catch (_) {}
          }
          if (element.classList && typeof element.classList.add === 'function') {
            element.classList.add('dshsv-locate-flash')
            const disposeTimer = serviceTimer.timeout(() => {
              try {
                if (element.classList && typeof element.classList.remove === 'function') element.classList.remove('dshsv-locate-flash')
              } catch (_) {}
            }, 2000)
            return () => {
              disposeTimer()
              try {
                if (element.classList && typeof element.classList.remove === 'function') element.classList.remove('dshsv-locate-flash')
              } catch (_) {}
            }
          }
        } catch (_) {
          // 定位滚动失败不影响查看：保持现状
        }
        return () => {}
      }

      // v0.36 用户反馈「关掉面板再打开又要重新加载」：列表/体积缓存从组件 state 提升到
      // **模块级**（页面加载期间一直存活，设置面板关闭只是组件卸载、数据保留；刷新页面才清零）。
      // 测试替代环境的 ?test= 查询串让每个 renderer 独立评估本模块，互不污染。
      const sessionPanelListCache = { all: undefined, archived: undefined, deleted: undefined }
      // 每个 scope 上次成功读取的时刻：刷新失败时与旧列表一起展示，不把这次请求的发起时间冒充成功时间。
      const sessionPanelListUpdatedAt = { all: null, archived: null, deleted: null }
      const sessionPanelBytesCache = new Map()
      // v0.36 详情正文 markdown：复用官方渲染器 @deepseek-ai/dsh-client-ui-primitives 的
      // MarkdownText（untrusted 安全设计，老 DSH 缺席时 try/catch 回落纯文本）。
      // 官方导出是 React.memo 返回对象（keys=[$$typeof,type,compare]），createElement 直通——
      // 判「可渲染组件」认 function 或 exotic $$typeof（memo/forwardRef/lazy），
      // {default: fn} 互操作形态作第二候选解包（把 memo 对象当不可用是当初误判的根源）。
      const EXOTIC_COMPONENT_TYPES = [Symbol.for('react.memo'), Symbol.for('react.forward_ref'), Symbol.for('react.lazy')]
      const isRenderableComponent = (value) => {
        if (typeof value === 'function') return true
        if (value !== null && typeof value === 'object' && typeof value.$$typeof === 'symbol') {
          return EXOTIC_COMPONENT_TYPES.includes(value.$$typeof)
        }
        return false
      }
      let sessionMarkdownText = null
      // v1.4.2 修复（alpha.4 详情空白根因）：外壳 MarkdownText 的代码块渲染器无条件读
      // labels.code.copyLabel / labels.code.copiedLabel（脚注标题同族 labels.footnotes）。
      // 选项对象不像 text 有默认值——缺失又碰到 ``` 栅栏就会 TypeError 把整个 settings.section
      // 崩成空白。词典键带兜底常量：即便未来词典缺键也绝不传 undefined。memo 组件用同一引用
      // 无妨（labels 只是文案字典，不参与渲染 memo 判定）；逐次新建只为语言切换即时生效。
      const sessionMarkdownLabels = (translate) => {
        const copy = translate('sessions.md.copy')
        const copied = translate('sessions.md.copied')
        const footnotes = translate('sessions.md.footnotes')
        return {
          code: {
            copyLabel: typeof copy === 'string' && copy !== '' ? copy : 'Copy',
            copiedLabel: typeof copied === 'string' && copied !== '' ? copied : 'Copied',
          },
          footnotes: typeof footnotes === 'string' && footnotes !== '' ? footnotes : 'Footnotes',
        }
      }
      try {
        const uiPrimitives = require('@deepseek-ai/dsh-client-ui-primitives')
        let candidate = uiPrimitives === null || uiPrimitives === undefined ? null : uiPrimitives.MarkdownText
        // 直通判定：函数 / memo / forwardRef / lazy。
        if (isRenderableComponent(candidate)) {
          sessionMarkdownText = candidate
        } else if (candidate !== null && typeof candidate === 'object') {
          // 互操作命名空间包裹 {default: fn}：解包后再判定。
          const unwrapped = typeof candidate.default === 'function' ? candidate.default
            : typeof candidate.MarkdownText === 'function' ? candidate.MarkdownText
              : null
          candidate = unwrapped
          if (isRenderableComponent(candidate)) {
            sessionMarkdownText = candidate
          } else {
            let shape = String(typeof candidate)
            try { shape += ' keys=[' + Object.keys(candidate).join(',') + ']' } catch (_) {}
            console.warn('[dsh-service-md] MarkdownText is an unexpected value (' + shape + ') — falling back to plain text')
          }
        } else {
          // v0.36 排查埋点（[dsh-service-md] tag）：seed 拿到了但 MarkdownText 缺席——
          // 之前静默吞掉导致「不渲染却无原因」。打开 DevTools Console 即可看到。
          console.warn('[dsh-service-md] ui-primitives seed present, but MarkdownText unavailable (' + typeof candidate + ') — falling back to plain text')
        }
      } catch (error) {
        // v0.36 排查埋点：老外壳 seed 缺席 require 抛错——warn 一次让「为何回落」可见。
        console.warn('[dsh-service-md] ui-primitives require failed: ' + (error && error.message ? error.message : String(error)))
      }
      if (sessionMarkdownText !== null) console.info('[dsh-service-md] session detail markdown renderer ready')

      const SESSION_ARCHIVE_ERROR_KEYS = new Map([
        ['archive-confirmation-required', 'sessions.archive.error.confirmation-required'],
        ['archive-plan-stale', 'sessions.archive.stale'],
        ['archive-plan-expired', 'sessions.archive.stale'],
        ['unknown-archive-plan', 'sessions.archive.stale'],
        ['archive-plan-limit', 'sessions.archive.limit'],
        ['archive-limit-exceeded', 'sessions.archive.limit'],
        ['live-session-rejected', 'sessions.archive.error.live'],
        ['session-not-found', 'sessions.error.session-not-found'],
        ['invalid-session-ids', 'sessions.error.invalid-session-ids'],
        ['feature-disabled', 'sessions.error.feature-disabled'],
      ])
      const SESSION_ARCHIVE_ITEM_ERROR_KEYS = new Map([
        ...SESSION_ARCHIVE_ERROR_KEYS,
        ['active-session-rejected', 'sessions.archive.error.active-session'],
        ['archive-result-unknown', 'sessions.archive.error.result-unknown'],
      ])
      const SESSION_DELETE_ERROR_SPECS = [
        ['delete-plan-expired', 'sessions.delete.error.expired', true],
        ['unknown-delete-plan', 'sessions.error.unknown-delete-plan', true],
        ['delete-busy', 'sessions.delete.error.busy', true],
        ['delete-failed', 'sessions.delete.error.failed', false],
        ['delete-result-unknown', 'sessions.delete.error.unknown', false],
        ['live-session-rejected', 'sessions.error.live-session-rejected', true],
        ['delete-linked', 'sessions.error.delete-linked', true],
        ['session-not-archived', 'sessions.error.session-not-archived', true],
        ['session-not-found', 'sessions.error.session-not-found', true],
        ['feature-disabled', 'sessions.error.feature-disabled', true],
        ['invalid-session-ids', 'sessions.error.invalid-session-ids', true],
      ]
      const SESSION_DELETE_ERROR_KEYS = new Map(SESSION_DELETE_ERROR_SPECS.map(([code, key]) => [code, key]))
      const SESSION_DELETE_PLAN_REJECTED_CODES = new Set(SESSION_DELETE_ERROR_SPECS.filter(([, , reject]) => reject).map(([code]) => code))

      function SessionsSection({ standalone = false } = {}) {
        const translate = useTranslation()
        const { useState, useEffect, useRef } = React
        const SESSION_RENDER_BATCH = 50
        const [navEnabled, setNavEnabled] = sessionsNavToggle.useEnabled()
        // 列表状态
        // 测试替身 React 的 useState 只接受直接值（不接受初始化函数），模块缓存读取放表达式里。
        const cachedArchivedList = sessionPanelListCache.archived
        const [list, setList] = useState(cachedArchivedList !== undefined ? cachedArchivedList : null)
        const [listUpdatedAt, setListUpdatedAt] = useState(sessionPanelListUpdatedAt.archived ?? null)
        // v0.36：列表/体积为模块级缓存——面板关闭再打开直接复用（零 RPC 秒开），
        // 切换筛选走同一缓存；「刷新」按钮强制重拉（用户反馈：关闭再打开不该重新加载）。
        const [loading, setLoading] = useState(cachedArchivedList === undefined)
        const [error, setError] = useState('')
        // 强制刷新失败但仍有可见列表：保留旧列表并标过期，不把整块替换成错误页。
        const [refreshError, setRefreshError] = useState('')
        // v0.36：行体积懒加载——bytesById 初始自模块级缓存，跨面板关闭复用
        //（刷新浏览器/宿主重启后宿主另有内存缓存接管 sessions-bytes 秒回）。
        const [bytesById, setBytesById] = useState(Object.fromEntries(sessionPanelBytesCache))
        const bytesInFlight = useRef(new Set())
        // v0.35 用户反馈：默认停在「仅归档」——不再每次打开都全量拉全部会话（过得快）。
        const [filter, setFilter] = useState('archived')      // all | archived | deleted
        // 长列表分批构建 DOM：选择/全选/搜索仍覆盖完整逻辑集合，仅限制当前渲染行数。
        const [renderLimit, setRenderLimit] = useState(SESSION_RENDER_BATCH)
        // 子代理正交筛选（toggle，非第四 scope）：all/archived 下叠加过滤 subagent 行；
        // deleted 墓碑记录无该标志，chip 在该视图隐藏但状态保留（切回即恢复）。
        const [subagentOnly, setSubagentOnly] = useState(false)
        // v2.x 会话总览（图形区）：图表筛选（项目/月份）是列表的正交过滤维度——
        // 只作用于普通列表视图，不进搜索命中视图；切 scope 时与搜索词一并清空；
        // 批量模式不退出，选择集由裁剪 effect 自动收敛。
        const [overviewOpen, setOverviewOpen] = useState(true)
        const [projectFilter, setProjectFilter] = useState('')
        const [monthFilter, setMonthFilter] = useState('')
        const [expandedYear, setExpandedYear] = useState(null)
        const clearOverviewFilters = () => { setProjectFilter(''); setMonthFilter(''); setExpandedYear(null) }
        const [sort, setSort] = useState('createdDesc')      // createdDesc | createdAsc | title | project
        // v1.4.x：按项目分区默认折叠——展开集合按项目路径记忆于组件 state（切换筛选/排序保留，
        // 面板重开回默认折叠；初始恒空 = 全折叠）。
        const [expandedProjects, setExpandedProjects] = useState([])
        const toggleProjectExpanded = (project) => setExpandedProjects((current) => current.includes(project) ? current.filter((value) => value !== project) : [...current, project])
        // 批量选择只作用于当前普通列表视图：进入后可点击整行（复选框仍可单独操作）或全选当前筛选结果；
        // 搜索结果/已删除记录不进入批量模式，切换筛选或进入详情时自动退出，避免把隐藏行带进选择集。
        const [batchMode, setBatchMode] = useState(false)
        const [selectedIds, setSelectedIds] = useState([])
        const [search, setSearch] = useState('')
        const [searchScopeArchived, setSearchScopeArchived] = useState(false)
        const [searchRunning, setSearchRunning] = useState(false)
        const [searchResult, setSearchResult] = useState(null)
        useEffect(() => {
          setRenderLimit(SESSION_RENDER_BATCH)
        }, [filter, subagentOnly, sort, search, searchScopeArchived])
        // 详情状态
        const [detail, setDetail] = useState(null)            // {sessionId, title, view: 'events'|'search', cursor, items, total, hitItems}
        const [detailLoading, setDetailLoading] = useState(false)
        const [detailError, setDetailError] = useState('')
        // v0.36：系统事件块的展开态（key=块首条 seq），默认折叠；v1.6.x 起工具消息块共用
        // 这一张表（seq 全局唯一，两类块不会撞 key）。显式记录的是**用户点击后的目标态**——
        // 传入当前生效态取反，块因命中自动展开时第一次点击就是「收起」（不是又置成展开）。
        const [eventBlockOpen, setEventBlockOpen] = useState({})
        const toggleEventBlock = (firstSeq, open) => setEventBlockOpen((current) => ({ ...current, [firstSeq]: !open }))
        // v0.37 详情返回保持列表滚动位置：进详情时保存一次、回列表时恢复一次。记录当下列表
        // 上下文（筛选/排序/搜索），返回时上下文一致才回写 scrollTop——在详情里切了筛选/
        // 搜了新词，列表内容已换，不恢复旧位置（避免冲到别的视图上）。
        const savedListScroll = useRef(null)
        const listScrollKey = () => filter + '\u0000' + sort + '\u0000' + search + '\u0000' + (searchScopeArchived ? 1 : 0)
        // 导出状态
        const [exportingId, setExportingId] = useState('')
        const [exportError, setExportError] = useState('')
        // 批量操作状态：按钮只处理当前选择中符合各动作边界的行（归档排除 live/已归档，
        // 删除只含非 live 的已归档行）；删除仍逐项向宿主申请 plan，并合并到一次确认中。
        const [batchWorking, setBatchWorking] = useState('')
        const [batchResult, setBatchResult] = useState('')
        const [batchError, setBatchError] = useState('')
        // 删除确认状态
        const [deletePlan, setDeletePlan] = useState(null)
        const [deleting, setDeleting] = useState(false)
        const [deleteError, setDeleteError] = useState('')
        const [deleteProgress, setDeleteProgress] = useState(null)
        const [deleteResults, setDeleteResults] = useState([])
        const deleteBusy = useRef(false)
        const deleteGeneration = useRef(0)
        const deleteProgressClosers = useRef(new Set())
        useEffect(() => () => {
          deleteGeneration.current += 1
          for (const close of deleteProgressClosers.current) close()
          deleteProgressClosers.current.clear()
        }, [])
        const [doneTick, setDoneTick] = useState(0)
        // 清除已删除记录状态
        const [clearPlan, setClearPlan] = useState(null)
        const [clearing, setClearing] = useState(false)
        const [clearError, setClearError] = useState('')
        // 归档/恢复状态
        const [archivingId, setArchivingId] = useState('')
        const [unarchivingId, setUnarchivingId] = useState('')
        const [archiveError, setArchiveError] = useState('')
        const [archiveProgress, setArchiveProgress] = useState(null)
        const [archivePlan, setArchivePlan] = useState(null)
        const [archiveResults, setArchiveResults] = useState([])
        const [archiveAnnouncement, setArchiveAnnouncement] = useState('')
        const archiveFocus = useRef(null)
        useEffect(() => {
          const pending = archiveFocus.current
          if (pending === null || archiveAnnouncement === '' || typeof document === 'undefined') return
          archiveFocus.current = null
          const active = document.activeElement
          if (active && active !== document.body && active !== pending.trigger) return
          const buttons = pending.row?.querySelectorAll?.('button') || []
          const replacement = Array.from(buttons).find(button => {
            const testId = button.getAttribute?.('data-testid')
            return testId === 'sessions-row-unarchive-' + pending.id || testId === 'sessions-row-more-' + pending.id
          })
          const next = replacement || buttons[0]
          next?.focus?.()
        }, [archiveAnnouncement])
        const archiveBusy = useRef(false)
        const archiveGeneration = useRef(0)
        const archiveProgressClosers = useRef(new Set())
        // 搜索代际：慢的旧查询返回时不得覆盖新查询的结果或收起「搜索中」。
        const searchGeneration = useRef(0)
        const archiveDialog = useRef(null)
        // 会话行操作区「更多」菜单：一次只开一行；关闭后焦点回到触发钮。
        const [rowMenu, setRowMenu] = useState(null)
        const rowMenuPanel = useRef(null)
        const rowMenuTriggers = useRef(new Map())
        const rowMenuOpenId = rowMenu !== null ? rowMenu.id : null
        useEffect(() => () => {
          archiveGeneration.current += 1
          for (const close of archiveProgressClosers.current) close()
          archiveProgressClosers.current.clear()
        }, [])
        const beginSessionProgressPolling = ({ closers, generationRef, generation, endpoint, query, stage, total, setProgress, immediate = false }) => {
          const state = { closed: false, cancel: null }
          const close = () => {
            if (state.closed) return
            state.closed = true
            closers.current.delete(close)
            const cancel = state.cancel
            state.cancel = null
            if (typeof cancel === 'function') cancel()
          }
          const poll = () => {
            if (state.closed || generation !== generationRef.current) return
            state.cancel = null
            void (async () => {
              try {
                const res = await rpcCall(endpoint, query)
                if (state.closed || generation !== generationRef.current) return
                if (res?.ok && res.value && Number.isSafeInteger(res.value.done) && Number.isSafeInteger(res.value.total)) {
                  setProgress(stage === undefined ? { done: res.value.done, total: res.value.total } : { stage, done: res.value.done, total: res.value.total })
                }
              } catch (_) {}
              if (state.closed || generation !== generationRef.current) return
              state.cancel = serviceTimer.timeout(poll, 800)
            })()
          }
          closers.current.add(close)
          setProgress(stage === undefined ? { done: 0, total } : { stage, done: 0, total })
          if (immediate) poll()
          else state.cancel = serviceTimer.timeout(poll, 800)
          return close
        }
        useEffect(() => {
          if (archivePlan === null || typeof document === 'undefined') return
          const previous = document.activeElement
          const buttons = () => Array.from(archiveDialog.current?.querySelectorAll?.('button:not(:disabled)') || [])
          buttons()[0]?.focus?.()
          const keydown = event => {
            if (event.key === 'Escape' && !archiveBusy.current) { event.preventDefault(); archiveGeneration.current += 1; setArchivePlan(null) }
            if (event.key === 'Tab') {
              const items = buttons()
              if (!items.length) { event.preventDefault(); return }
              const index = items.indexOf(document.activeElement)
              if (event.shiftKey && index <= 0) { event.preventDefault(); items[items.length - 1].focus() }
              else if (!event.shiftKey && (index < 0 || index === items.length - 1)) { event.preventDefault(); items[0].focus() }
            }
          }
          document.addEventListener?.('keydown', keydown)
          return () => { document.removeEventListener?.('keydown', keydown); if (previous?.isConnected !== false) previous?.focus?.() }
        }, [archivePlan])

        // 会话行「更多」菜单——外点/ Esc 关闭、Esc 后焦点回到触发钮；
        // 打开后量一次实际浮层尺寸做边界避让，并把焦点送进第一项（键盘可达）。
        useEffect(() => {
          if (rowMenu === null || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
          const id = rowMenu.id
          const onPointerDown = (event) => {
            const target = event?.target
            const panel = rowMenuPanel.current
            if (panel !== null && panel !== undefined && typeof panel.contains === 'function' && panel.contains(target)) return
            const trigger = rowMenuTriggers.current.get(id)
            if (trigger !== null && trigger !== undefined && typeof trigger.contains === 'function' && trigger.contains(target)) return
            setRowMenu(null)
          }
          const onFocusIn = (event) => {
            const target = event?.target
            const panel = rowMenuPanel.current
            if (panel !== null && panel !== undefined && typeof panel.contains === 'function' && panel.contains(target)) return
            const trigger = rowMenuTriggers.current.get(id)
            if (trigger !== null && trigger !== undefined && typeof trigger.contains === 'function' && trigger.contains(target)) return
            setRowMenu(null)
          }
          const onScroll = (event) => {
            const target = event?.target
            const panel = rowMenuPanel.current
            if (panel !== null && panel !== undefined && typeof panel.contains === 'function' && panel.contains(target)) return
            setRowMenu(null)
          }
          const onResize = () => setRowMenu(null)
          const onKeyDown = (event) => {
            if (event?.key !== 'Escape') return
            event.preventDefault?.()
            event.stopPropagation?.()
            setRowMenu(null)
            const trigger = rowMenuTriggers.current.get(id)
            if (trigger !== null && trigger !== undefined && typeof trigger.focus === 'function') trigger.focus()
          }
          document.addEventListener('pointerdown', onPointerDown, true)
          document.addEventListener('focusin', onFocusIn)
          document.addEventListener('scroll', onScroll, true)
          document.addEventListener('keydown', onKeyDown)
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('resize', onResize)
          return () => {
            document.removeEventListener?.('pointerdown', onPointerDown, true)
            document.removeEventListener?.('focusin', onFocusIn)
            document.removeEventListener?.('scroll', onScroll, true)
            document.removeEventListener?.('keydown', onKeyDown)
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('resize', onResize)
          }
        }, [rowMenuOpenId])
        useEffect(() => {
          if (rowMenu === null) return undefined
          const panel = rowMenuPanel.current
          if (panel === null || panel === undefined) return undefined
          if (typeof panel.querySelector === 'function') {
            const first = panel.querySelector('[role="menuitem"]:not(:disabled)')
            if (first !== null && first !== undefined && typeof first.focus === 'function') first.focus()
          }
          if (typeof window === 'undefined') return undefined
          const trigger = rowMenuTriggers.current.get(rowMenu.id)
          if (!trigger || typeof trigger.getBoundingClientRect !== 'function' || typeof panel.getBoundingClientRect !== 'function') return undefined
          try {
            const triggerRect = trigger.getBoundingClientRect()
            const menuRect = panel.getBoundingClientRect()
            const viewport = {
              width: typeof window.innerWidth === 'number' && window.innerWidth > 0 ? window.innerWidth : 1024,
              height: typeof window.innerHeight === 'number' && window.innerHeight > 0 ? window.innerHeight : 768,
            }
            const position = sessionMenuPosition(triggerRect, { width: menuRect.width, height: menuRect.height }, viewport)
            if (position.top !== rowMenu.top || position.left !== rowMenu.left) setRowMenu({ ...rowMenu, top: position.top, left: position.left })
          } catch (_) {}
          return undefined
        }, [rowMenuOpenId])
        // 列表切换（筛选/排序/搜索/批量/详情/刷新）一律收起当前行菜单，避免菜单悬在旧行上。
        useEffect(() => {
          setRowMenu(null)
        }, [list, filter, sort, search, searchScopeArchived, batchMode, detail])

        const hint = { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px', lineHeight: 1.5 }
        const sectionTitle = { fontSize: '16px', fontWeight: 600, margin: '0 0 12px', color: 'var(--dsw-alias-label-primary)' }
        const chipButton = svcRowActionStyle()
        const inputStyle = { fontSize: '12px', padding: '6px 10px', borderRadius: '7px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', width: '100%', boxSizing: 'border-box' }
        const selectStyle = { fontSize: '12px', padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', maxWidth: '100%' }

        // 当前筛选对应的宿主 scope：archived/deleted 只在宿主侧拉对应子集，
        // 避免每次打开/切换都全量拉取全部会话（v0.35 用户反馈：全量刷新多余）。
        const scopeForFilter = (key) => key === 'archived' ? 'archived' : key === 'deleted' ? 'deleted' : 'all'
        // v0.36 用户选定「秒显 + 后台静默刷新」：打开面板先渲染缓存，再无感 re-fetch 一次。
        // filterRef 每次渲染同步当前筛选——loadList 响应回来时若视图已切走，不应用 setList（防竞态覆盖）。
        const filterRef = useRef(filter)
        filterRef.current = filter
        const loadList = async (scope, options = {}) => {
          const target = scope !== undefined ? scope : scopeForFilter(filter)
          const cached = sessionPanelListCache[target]
          const reuse = !options.force && cached !== undefined
          const keepVisible = options.force === true
            && list !== null && Array.isArray(list.items) && list.items.length > 0
            && scopeForFilter(filterRef.current) === target
          if (reuse) {
            setList(cached)
            setListUpdatedAt(sessionPanelListUpdatedAt[target] ?? null)
            setError('')
            setRefreshError('')
            setLoading(false)
            // 打开面板（组件重挂载）走 silent：秒显缓存后再后台静默刷新一次——
            // 不置 loading、失败保留缓存视图；普通缓存命中（切换筛选）零 RPC 直接返回。
            if (options.silent !== true) return
          } else {
            if (options.silent !== true) setRefreshError('')
            // 有数据时刷新不清空；只有首载或切换范围时才占位。
            if (!keepVisible) setLoading(true)
          }
          try {
            const res = await rpcCall('sessions-list', { scope: target })
            if (res.ok) {
              sessionPanelListCache[target] = res.value
              // 竞态防护：静默/普通刷新响应回来时用户可能已切到别的 scope——缓存照写、
              // 视图只在仍处于该 scope 时原地更新（filterRef 是发起后最新值）。
              if (scopeForFilter(filterRef.current) === target) {
                setList(res.value)
                const loadedAt = Date.now()
                sessionPanelListUpdatedAt[target] = loadedAt
                setListUpdatedAt(loadedAt)
                setError('')
                setRefreshError('')
              }
            } else if (!(reuse && options.silent)) {
              const message = mapSessionError(translate, res.error || 'unknown')
              if (keepVisible) setRefreshError(message)
              else setError(message)
            }
          } catch (_) {
            if (!(reuse && options.silent)) {
              const message = translate('sessions.error.network')
              if (keepVisible) setRefreshError(message)
              else setError(message)
            }
          } finally {
            if (!(reuse && options.silent)) setLoading(false)
          }
        }
        const refreshList = () => void loadList(undefined, { force: true })
        const changeFilter = (key) => {
          if (key === filter) return
          archiveGeneration.current += 1
          setArchivePlan(null)
          setRowMenu(null)
          setFilter(key)
          setBatchMode(false)
          setSelectedIds([])
          setBatchResult('')
          setBatchError('')
          if (!deleting) deleteGeneration.current += 1
          setDeleteProgress(null)
          setDeleteResults([])
          invalidateSearch()
          setSearch('')
          clearOverviewFilters()
          setDetail(null)
          setClearPlan(null)
          setClearError('')
          void loadList(key)
        }
        useEffect(() => { void loadList('archived', { silent: true }) }, [])

        // v0.36：体积懒加载——列表落地后只对缺体积的行发起一次 sessions-bytes 批量请求
        // （分片防超宿主上限）；请求失败留在缺失集，下次列表变更自动重试；筛选切换时
        // bytesById 已在组件状态里，同一面板内不重复请求。
        useEffect(() => {
          if (list === null) return
          const items = Array.isArray(list.items) ? list.items : []
          const missing = []
          for (const item of items) {
            const id = item.id
            if (bytesById[id] !== undefined || bytesInFlight.current.has(id)) continue
            bytesInFlight.current.add(id)
            missing.push(id)
          }
          if (missing.length === 0) return
          let cancelled = false
          const MAX_PER_REQUEST = 100
          const fetchSlice = async (sliceIds) => {
            try {
              const res = await rpcCall('sessions-bytes', { ids: sliceIds })
              if (cancelled) return
              const map = res && res.ok && res.value && typeof res.value.bytes === 'object' ? res.value.bytes : {}
              if (Object.keys(map).length > 0) {
                for (const id of sliceIds) {
                  if (map[id] !== undefined) sessionPanelBytesCache.set(id, map[id])
                }
                setBytesById((current) => {
                  const next = { ...current }
                  for (const id of sliceIds) {
                    if (map[id] !== undefined) next[id] = map[id]
                  }
                  return next
                })
              }
            } catch (_) {
              // 网络失败：保持缺失，下次列表变更重试
            } finally {
              if (!cancelled) {
                for (const id of sliceIds) bytesInFlight.current.delete(id)
              }
            }
          }
          for (let index = 0; index < missing.length; index += MAX_PER_REQUEST) {
            void fetchSlice(missing.slice(index, index + MAX_PER_REQUEST))
          }
          return () => {
            cancelled = true
            for (const id of missing) bytesInFlight.current.delete(id)
          }
        }, [list])

        // 同步作废当前查询代际并清掉旧 hits：输入/清空/scope/过滤一变就先失效，
        // 不依赖旧请求完成来收尾（否则慢响应会继续显示上一查询的结果、或把「搜索中」提前收起）。
        const invalidateSearch = (nextRunning = false) => {
          searchGeneration.current += 1
          setSearchResult(null)
          // 换查询时立即给出「搜索中」反馈；清空/切筛选时才落回非忙碌态。
          setSearchRunning(nextRunning)
        }
        const runSearch = async (query, generation, archivedOnly) => {
          // 定时器排队期间输入/scope 可能又变了：代际已前进就直接放弃，不再白打一次请求。
          if (searchGeneration.current !== generation) return
          try {
            const res = await rpcCall('sessions-search', {
              query: query.trim(),
              scope: archivedOnly ? 'archived' : 'all',
            })
            if (searchGeneration.current !== generation) return
            if (res.ok) setSearchResult(res.value)
            else setSearchResult({ available: true, query, scope: archivedOnly ? 'archived' : 'all', hits: [], error: res.error })
          } catch (_) {
            if (searchGeneration.current !== generation) return
            setSearchResult({ available: true, query, scope: archivedOnly ? 'archived' : 'all', hits: [], error: 'network' })
          } finally {
            if (searchGeneration.current === generation) setSearchRunning(false)
          }
        }
        // 防抖 300ms。每次输入/scope/过滤变更（含卸载）先把旧代作废：旧响应落地时
        // generation 已前进，既不回填 hits 也不改「搜索中」。
        useEffect(() => {
          const generation = (searchGeneration.current += 1)
          setSearchResult(null)
          if (filter === 'deleted' || search.trim() === '') {
            setSearchRunning(false)
            return () => { searchGeneration.current += 1 }
          }
          setSearchRunning(true)
          const dispose = serviceTimer.timeout(() => { void runSearch(search, generation, searchScopeArchived) }, 300)
          return () => {
            searchGeneration.current += 1
            if (typeof dispose === 'function') dispose()
          }
        }, [search, searchScopeArchived, filter])

        const openDetail = (sessionId, view, hitItems, event, targetSeq) => {
          archiveGeneration.current += 1
          setArchivePlan(null)
          setRowMenu(null)
          setBatchMode(false)
          setSelectedIds([])
          setBatchResult('')
          setBatchError('')
          if (!deleting) deleteGeneration.current += 1
          setDeleteProgress(null)
          setDeleteResults([])
          setClearPlan(null)
          setClearError('')
          // v0.37：进详情前沿点击行的 DOM 祖先链找官方面板内容滚动容器（.VOzbGW_options），
          // 记下列表位置；找不到容器（宽度撑不满/异常布局/无点击事件）→ 不保存，返回时保持现状。
          const scrollContainer = findSessionScrollContainer(event)
          if (scrollContainer !== null) {
            savedListScroll.current = { key: listScrollKey(), container: scrollContainer, scrollTop: scrollContainer.scrollTop }
          }
          setEventBlockOpen({})
          setDetail({ sessionId, view: view || 'events', cursor: undefined, items: [], total: 0, hitItems: hitItems || null, loadedTitle: '', centerSeq: undefined })
          setDetailError('')
          setDetailLoading(false)
          if ((view || 'events') === 'search' && Array.isArray(hitItems) && hitItems.length > 0) {
            // v0.37 搜索命中不再从头分页（旧实现浪费一次拉取且看不到上下文）：
            // 直接进命中窗口视图，围绕首个命中（或点击的 seq 芯片）拉上下文窗口。
            const seq = Number.isSafeInteger(targetSeq) ? Number(targetSeq) : Number(hitItems[0].seq)
            void loadJumpWindow(sessionId, Number.isSafeInteger(seq) ? seq : 0)
          } else {
            void loadDetailPage(sessionId, undefined, view || 'events')
          }
        }
        const loadDetailPage = async (sessionId, cursor, view) => {
          setDetailLoading(true)
          try {
            const res = await rpcCall('sessions-view', { id: sessionId, cursor })
            if (res.ok) {
              setDetail((current) => {
                const merged = current === null ? {} : current
                const appended = cursor === undefined ? (res.value.items || []) : [...(merged.items || []), ...(res.value.items || [])]
                return {
                  ...merged,
                  sessionId,
                  view: view || merged.view || 'events',
                  cursor: res.value.nextCursor,
                  items: appended,
                  total: res.value.total,
                  loadedTitle: merged.loadedTitle || (res.value.session && res.value.session.id !== undefined ? '' : ''),
                }
              })
              setDetailError('')
            } else {
              setDetailError(mapSessionError(translate, res.error || 'unknown'))
            }
          } catch (_) {
            setDetailError(translate('sessions.error.network'))
          } finally {
            setDetailLoading(false)
          }
        }
        // v0.37 命中窗口视图：围绕命中 seq 拉上下文窗口（宿主端快照缓存切片，无额外读取）。
        const loadJumpWindow = async (sessionId, seq) => {
          setDetailLoading(true)
          setDetailError('')
          try {
            const res = await rpcCall('sessions-view', { id: sessionId, center: seq })
            if (res.ok) {
              setDetail((current) => {
                const merged = current === null ? {} : current
                return {
                  ...merged,
                  sessionId,
                  view: 'search',
                  cursor: res.value.nextCursor,
                  items: res.value.items || [],
                  total: res.value.total,
                  // 命中行不一定是窗口几何中心（窗口两端被行首/行尾裁剪），以宿主回传为准。
                  centerSeq: Number.isSafeInteger(res.value.centerSeq) ? res.value.centerSeq : seq,
                  loadedTitle: merged.loadedTitle || '',
                }
              })
              setDetailError('')
            } else {
              setDetailError(mapSessionError(translate, res.error || 'unknown'))
            }
          } catch (_) {
            setDetailError(translate('sessions.error.network'))
          } finally {
            setDetailLoading(false)
          }
        }

        const downloadSessionExport = async (sessionId) => {
          try {
            const res = await rpcCall('sessions-export', { id: sessionId })
            if (!res.ok) return { ok: false, error: mapSessionError(translate, res.error || 'unknown') }
            // 复用官方 ZIP 下载：HEAD 探测 → 触发浏览器下载（同源 loopback）。
            const url = res.value.url
            const head = await fetch(url, { method: 'HEAD' })
            if (!head.ok) return { ok: false, error: translate('sessions.error.export-failed', { error: 'HTTP ' + head.status }) }
            const anchor = document.createElement('a')
            anchor.href = url
            anchor.download = 'dsh-session-' + sessionId.replace(/[^A-Za-z0-9_-]/g, '_') + '.zip'
            anchor.click()
            return { ok: true }
          } catch (_) {
            return { ok: false, error: translate('sessions.error.network') }
          }
        }
        const doExport = async (sessionId) => {
          setExportingId(sessionId)
          setExportError('')
          const result = await downloadSessionExport(sessionId)
          if (!result.ok) setExportError(result.error)
          setExportingId('')
          return result
        }

        const applyArchivedSession = (sessionId) => {
          // 本地同步模块级缓存（不重拉）：all/archived 缓存里该行标 archived，
          // archived 缓存缺此行则补入（切「仅归档」/重开面板直接命中新行）。
          const currentAll = sessionPanelListCache.all
          if (currentAll !== undefined && Array.isArray(currentAll.items)) {
            sessionPanelListCache.all = { ...currentAll, items: currentAll.items.map((item) => item.id === sessionId ? { ...item, archived: true } : item) }
          }
          const archived = sessionPanelListCache.archived
          if (archived !== undefined && Array.isArray(archived.items)) {
            const exists = archived.items.some((item) => item.id === sessionId)
            const sourceRow = currentAll?.items?.find((item) => item.id === sessionId)
            sessionPanelListCache.archived = exists
              ? { ...archived, items: archived.items.map((item) => item.id === sessionId ? { ...item, archived: true } : item) }
              : sourceRow !== undefined
                ? { ...archived, items: [{ ...sourceRow, archived: true }, ...archived.items] }
                : archived
          }
          setList((current) => {
            if (current === null || !Array.isArray(current.items)) return current
            return { ...current, items: current.items.map((item) => item.id === sessionId ? { ...item, archived: true } : item) }
          })
        }
        // 归档结果只保留「是否归档 + 失败原因/下一步」；不再展示工作树清理状态，也不
        // 提供状态刷新入口。旧宿主返回的 cleanup 字段兼容保留但一律忽略。
        const archiveKnownErrorKey = (code) => SESSION_ARCHIVE_ERROR_KEYS.get(code) ?? ''
        const archivePlanError = (code) => {
          const key = archiveKnownErrorKey(code)
          return key !== '' ? translate(key) : translate('sessions.archive.unavailable')
        }
        const archiveItemError = (code) => {
          const key = SESSION_ARCHIVE_ITEM_ERROR_KEYS.get(code)
          if (key !== undefined) return translate(key)
          return mapSessionError(translate, typeof code === 'string' && code !== '' ? code : 'archive-result-unknown')
        }
        const settleArchiveResults = (plan, results) => {
          const byId = new Map(results.map(item => [item?.id, item]))
          const normalized = plan.sessions.map((item) => {
            const result = byId.get(item.id) || {}
            const archived = result.archived === true
            return {
              id: item.id,
              title: item.title || item.id,
              archived,
              error: archived ? '' : (typeof result.error === 'string' && result.error !== '' ? result.error : 'archive-result-unknown'),
            }
          })
          const completed = normalized.filter(item => item.archived).map(item => item.id)
          for (const id of completed) applyArchivedSession(id)
          if (completed.length > 0) setSelectedIds(current => current.filter(id => !completed.includes(id)))
          // 全部成功只更新列表，不再占用一行动作结果；只有混合/失败才展示摘要与
          // 逐项原因（失败项保留标题，便于定位后重试）。
          const hasFailures = normalized.some(item => !item.archived)
          setArchiveResults(hasFailures ? normalized : [])
          if (!hasFailures) setArchiveAnnouncement(translate('sessions.archive.results.summary', { done: completed.length, total: normalized.length }))
        }
        // 只有宿主明确拒绝/计划失效这类“确定未执行”的错误才直接提示；其余（连接异常、
        // 畸形回执、无错误码）都按结果未知处理，用只读 status 回读核实一次，绝不重试写。
        const archiveSubmitError = (code) => {
          const key = archiveKnownErrorKey(code)
          return key !== '' ? translate(key) : ''
        }
        const reconcileArchiveOutcome = async (plan) => {
          let items = null
          try {
            const status = await rpcCall('sessions-archive-status', { ids: plan.sessions.map(item => item.id) })
            if (status.ok && Array.isArray(status.value?.items)) items = status.value.items
          } catch (_) {}
          // 连只读回读都失败：整体结果未知，只给一条「下一步」提示，不编造逐项状态。
          if (items === null) { setArchiveError(translate('sessions.archive.uncertain')); return }
          const archived = new Set(items.filter(item => item?.archived === true).map(item => item?.id))
          const results = plan.sessions.map(item => ({
            id: item.id,
            archived: archived.has(item.id),
            error: archived.has(item.id) ? '' : 'archive-result-unknown',
          }))
          settleArchiveResults(plan, results)
        }
        const executeArchive = async (plan, withoutConfirmation) => {
          setArchiveError('')
          setArchiveResults([])
          // 批量执行期间轮询宿主进度（单件归档很快，不轮询）；落定即停并清空展示。
          const generationAtStart = archiveGeneration.current
          const closeProgress = Array.isArray(plan.sessions) && plan.sessions.length > 1
            ? beginSessionProgressPolling({
                closers: archiveProgressClosers,
                generationRef: archiveGeneration,
                generation: generationAtStart,
                endpoint: 'sessions-archive-progress',
                query: { planId: plan.planId },
                total: plan.sessions.length,
                setProgress: setArchiveProgress,
                immediate: true,
              })
            : () => {}
          let results = null
          try {
            const res = await rpcCall('sessions-archive', withoutConfirmation
              ? { planId: plan.planId, withoutConfirmation: true }
              : { planId: plan.planId })
            if (!res?.ok) {
              const message = archiveSubmitError(typeof res?.error === 'string' ? res.error : '')
              if (message !== '') setArchiveError(message)
              else await reconcileArchiveOutcome(plan)
              return
            }
            if (!Array.isArray(res.value?.results)) { await reconcileArchiveOutcome(plan); return }
            results = res.value.results
          } catch (_) {
            await reconcileArchiveOutcome(plan)
            return
          } finally {
            closeProgress()
            setArchiveProgress(null)
          }
          if (results !== null) settleArchiveResults(plan, results)
        }
        const requestArchive = async (ids, options = {}) => {
          if (ids.length > 500) { setArchiveError(translate('sessions.archive.limit')); return }
          if (archiveBusy.current || archivePlan !== null) return
          const batch = options.batch === true
          const trigger = options.trigger
          const focusRow = trigger && typeof trigger.closest === 'function'
            ? trigger.closest('[data-dshsvc-session-actions]')
            : null
          const focusTarget = !batch && trigger && typeof document !== 'undefined' && document.activeElement === trigger
            ? { trigger, id: ids[0], row: focusRow || trigger.parentElement }
            : null
          archiveFocus.current = null
          setArchiveAnnouncement('')
          archiveBusy.current = true
          const generation = ++archiveGeneration.current
          setArchiveError('')
          setArchiveResults([])
          if (batch) setBatchWorking('archive')
          else setArchivingId(ids[0] || '')
          try {
            const res = await rpcCall('sessions-archive-plan', { ids })
            if (generation !== archiveGeneration.current) return
            const plan = res?.ok ? res.value : null
            if (!plan || typeof plan.planId !== 'string' || !Number.isFinite(plan.expiresAt) || !Array.isArray(plan.sessions) || plan.sessions.length === 0) {
              setArchiveError(archivePlanError(typeof res?.error === 'string' ? res.error : ''))
              return
            }
            // 只有宿主字面声明 false（已核实仅隐藏会话）才一键执行；true、缺失
            // （旧宿主）或任何其它值都回到既有确认模态，不在客户端推断风险。
            if (plan.requiresConfirmation === false) {
              if (Date.now() >= plan.expiresAt) { setArchiveError(translate('sessions.archive.stale')); return }
              archiveFocus.current = focusTarget
              await executeArchive(plan, true)
              return
            }
            setArchivePlan(plan)
          } catch (_) {
            if (generation === archiveGeneration.current) setArchiveError(translate('sessions.error.network'))
          } finally {
            archiveBusy.current = false
            if (batch) setBatchWorking('')
            else setArchivingId('')
          }
        }
        const doArchive = (id, event) => requestArchive([id], { trigger: event?.currentTarget })
        const confirmArchive = async () => {
          if (archiveBusy.current || archivePlan === null) return
          const plan = archivePlan
          if (Date.now() >= plan.expiresAt) { setArchivePlan(null); setArchiveError(translate('sessions.archive.stale')); return }
          archiveBusy.current = true
          setBatchWorking('archive')
          try {
            await executeArchive(plan, false)
          } finally {
            archiveBusy.current = false
            setBatchWorking('')
            setArchivePlan(null)
          }
        }

        const applyUnarchivedSession = (sessionId) => {
          // 本地同步模块级缓存（不重拉）：all 缓存里该行改标 archived: false，
          // archived 缓存移除该行（切「仅归档」不再显示）。
          const currentAll = sessionPanelListCache.all
          if (currentAll !== undefined && Array.isArray(currentAll.items)) {
            sessionPanelListCache.all = { ...currentAll, items: currentAll.items.map((item) => item.id === sessionId ? { ...item, archived: false } : item) }
          }
          const archived = sessionPanelListCache.archived
          if (archived !== undefined && Array.isArray(archived.items)) {
            sessionPanelListCache.archived = { ...archived, items: archived.items.filter((item) => item.id !== sessionId) }
          }
          setList((current) => {
            if (current === null || !Array.isArray(current.items)) return current
            // RPC 在途时可能切换筛选，按响应完成时的当前视图更新。
            if (filterRef.current === 'archived') {
              return { ...current, items: current.items.filter((item) => item.id !== sessionId) }
            }
            return { ...current, items: current.items.map((item) => item.id === sessionId ? { ...item, archived: false } : item) }
          })
        }
        const unarchiveSession = async (sessionId) => {
          try {
            const res = await rpcCall('sessions-unarchive', { id: sessionId })
            if (!res.ok) return { ok: false, error: mapSessionError(translate, res.error || 'unknown') }
            applyUnarchivedSession(sessionId)
            return { ok: true }
          } catch (_) {
            return { ok: false, error: translate('sessions.error.network') }
          }
        }
        const doUnarchive = async (sessionId) => {
          setUnarchivingId(sessionId)
          setArchiveError('')
          const result = await unarchiveSession(sessionId)
          if (!result.ok) setArchiveError(result.error)
          setUnarchivingId('')
          return result
        }

        const requestDelete = async (sessionId) => {
          // 在途防重：确认模态已开时不重复发起 plan。
          if (deletePlan !== null || deleting) return
          setDeleteError('')
          try {
            const res = await rpcCall('sessions-delete-plan', { id: sessionId })
            if (res.ok) {
              setDeletePlan(res.value)
            } else {
              setDeleteError(mapSessionError(translate, res.error || 'unknown'))
            }
          } catch (_) {
            setDeleteError(translate('sessions.error.network'))
          }
        }
        const applyDeletedSessions = (sessions) => {
          const deletedIds = new Set()
          const records = []
          const deletedAt = Date.now()
          const rowsById = new Map(Array.isArray(list?.items) ? list.items.map((item) => [item.id, item]) : [])
          for (const session of sessions) {
            const removedId = session?.id ?? ''
            if (removedId === '' || deletedIds.has(removedId)) continue
            deletedIds.add(removedId)
            const removedRow = rowsById.get(removedId)
            records.push({
              id: removedId,
              title: typeof session?.title === 'string' ? session.title : (removedRow?.title ?? ''),
              cwd: session?.cwd ?? removedRow?.cwd ?? null,
              deletedAt,
            })
          }
          if (deletedIds.size === 0) return
          // v0.36：删除同步模块级缓存（all/archived 移除行、deleted 缓存补记录）——
          // 切回已加载过的视图/关掉面板再打开都不再重拉；deleted 缓存从未加载时首次切换仍按 scope 拉一次。
          for (const scope of ['all', 'archived']) {
            const value = sessionPanelListCache[scope]
            if (value !== undefined && Array.isArray(value.items)) {
              sessionPanelListCache[scope] = { ...value, items: value.items.filter((item) => !deletedIds.has(item.id)) }
            }
          }
          const deletedValue = sessionPanelListCache.deleted
          if (deletedValue !== undefined) {
            sessionPanelListCache.deleted = {
              ...deletedValue,
              deleted: [
                ...records,
                ...(Array.isArray(deletedValue.deleted) ? deletedValue.deleted : []).filter((item) => !deletedIds.has(item.id)),
              ],
            }
          }
          for (const id of deletedIds) sessionPanelBytesCache.delete(id)
          setList((current) => {
            if (current === null) return current
            const items = Array.isArray(current.items) ? current.items : []
            return {
              ...current,
              items: items.filter((item) => !deletedIds.has(item.id)),
              deleted: [
                ...records,
                ...(Array.isArray(current.deleted) ? current.deleted : []).filter((item) => !deletedIds.has(item.id)),
              ],
            }
          })
          setBytesById((current) => {
            const next = { ...current }
            for (const id of deletedIds) delete next[id]
            return next
          })
          for (const id of deletedIds) bytesInFlight.current.delete(id)
        }
        const applyDeletedSession = (session) => applyDeletedSessions([session])
        const createDeleteRequestId = () => {
          const cryptoApi = typeof window !== 'undefined' ? window.crypto : undefined
          if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
            const uuid = cryptoApi.randomUUID()
            if (typeof uuid === 'string' && /^[A-Za-z0-9-]{8,100}$/.test(uuid)) return uuid
          }
          const randomPart = () => Math.random().toString(36).slice(2, 10)
          return `delete-${Date.now().toString(36)}-${randomPart()}-${randomPart()}`
        }
        const deleteErrorFromCode = (code, fallbackKey) => {
          const key = SESSION_DELETE_ERROR_KEYS.get(code)
          if (key !== undefined) return translate(key)
          return fallbackKey === '' ? '' : translate(fallbackKey)
        }
        const deletePlanError = (code) => deleteErrorFromCode(code, 'sessions.delete.error.plan')
        const deleteItemError = (code) => deleteErrorFromCode(code, 'sessions.delete.error.unknown')
        const deletePlanRejected = (code) => SESSION_DELETE_PLAN_REJECTED_CODES.has(code)
        const beginDeleteProgressPolling = (generation, query, stage, total) =>
          beginSessionProgressPolling({
            closers: deleteProgressClosers,
            generationRef: deleteGeneration,
            generation,
            endpoint: 'sessions-delete-progress',
            query,
            stage,
            total,
            setProgress: setDeleteProgress,
          })
        const settleDeleteResults = (plan, results) => {
          const byId = new Map()
          for (const item of results) {
            if (item && typeof item.id === 'string' && !byId.has(item.id)) byId.set(item.id, item)
          }
          const normalized = plan.sessions.map((session) => {
            const result = byId.get(session.id)
            const ok = result?.ok === true
            const error = ok ? '' : (typeof result?.error === 'string' && result.error !== '' ? result.error : 'delete-result-unknown')
            return { id: session.id, title: session.title || session.id, ok, error }
          })
          const completed = normalized.filter((item) => item.ok)
          const completedIds = new Set(completed.map((item) => item.id))
          applyDeletedSessions(plan.sessions.filter((session) => completedIds.has(session.id)))
          if (completed.length > 0) setSelectedIds((current) => current.filter((id) => !completedIds.has(id)))
          const hasFailures = normalized.some((item) => !item.ok)
          setDeleteResults(hasFailures ? normalized : [])
          if (hasFailures) {
            setBatchResult('')
            setBatchError('')
            if (normalized.some((item) => !item.ok && (item.error === 'delete-failed' || item.error === 'delete-result-unknown'))) {
              void loadList(undefined, { force: true })
            }
          } else {
            setBatchError('')
            setBatchResult(translate('sessions.batch.completed', { action: translate('sessions.action.delete'), count: completed.length }))
            setDoneTick((tick) => tick + 1)
          }
        }
        const reconcileUnknownDeleteOutcome = (messageKey) => {
          setBatchResult('')
          setDeleteResults([])
          setBatchError(translate(messageKey))
          void loadList(undefined, { force: true })
        }
        const executeBatchDelete = async (plan) => {
          const generation = deleteGeneration.current
          setDeleting(true)
          setDeleteError('')
          setDeleteResults([])
          setBatchResult('')
          setBatchError('')
          const closeProgress = beginDeleteProgressPolling(generation, { planId: plan.planId }, 'execute', plan.sessions.length)
          try {
            let res
            try {
              res = await rpcCall('sessions-delete', { planId: plan.planId })
            } catch (_) {
              if (generation === deleteGeneration.current) reconcileUnknownDeleteOutcome('sessions.delete.uncertain')
              return
            }
            if (generation !== deleteGeneration.current) return
            if (res?.ok === true && Array.isArray(res.value?.results)) {
              settleDeleteResults(plan, res.value.results)
              return
            }
            if (res?.ok === false) {
              const code = typeof res.error === 'string' ? res.error : ''
              if (deletePlanRejected(code)) {
                setBatchError(deletePlanError(code))
                return
              }
              if (code === 'delete-failed') {
                reconcileUnknownDeleteOutcome('sessions.delete.error.failed')
                return
              }
            }
            reconcileUnknownDeleteOutcome('sessions.delete.uncertain')
          } finally {
            closeProgress()
            setDeleteProgress(null)
            setDeleting(false)
            setDeletePlan(null)
            deleteBusy.current = false
          }
        }
        const confirmDelete = async () => {
          if (deletePlan === null || deleting || deleteBusy.current) return
          if (deletePlan.batch === true) {
            deleteBusy.current = true
            await executeBatchDelete(deletePlan)
            return
          }
          setDeleting(true)
          setDeleteError('')
          let failure = ''
          try {
            const res = await rpcCall('sessions-delete', { planId: deletePlan.planId })
            if (res.ok) {
              applyDeletedSession(deletePlan.session)
              setDeletePlan(null)
              setDoneTick((tick) => tick + 1)
            } else {
              failure = mapSessionError(translate, res.error || 'unknown')
            }
          } catch (_) {
            failure = translate('sessions.error.network')
          }
          if (failure !== '') {
            // 保持单项确认框与旧行为一致：失败原因仍在模态内可见，用户可取消后重新发起计划。
            setDeleteError(failure)
          }
          setDeleting(false)
        }
        // 删除完成自动刷新一次列表（loadList 已做，doneTick 仅用于复位列表外的状态）
        useEffect(() => { if (doneTick > 0) setDetail(null) }, [doneTick])
        // v0.37（用户点名「返回列表不要回到顶部」）：离开详情回到列表时恢复原滚动位置。
        // effect 在列表重新渲染进 DOM 后运行——此时回写 scrollTop 才不会被详情内容的高度
        // 把值裁掉（连详情内滚到深处的场景也一并纠正）。保存的上下文与当前不一致则放弃。
        useEffect(() => {
          if (detail !== null) return
          const saved = savedListScroll.current
          savedListScroll.current = null
          if (saved === null) return
          if (saved.key !== listScrollKey()) return
          if (saved.container === null || saved.container === undefined) return
          const top = typeof saved.scrollTop === 'number' ? saved.scrollTop : 0
          try {
            if (typeof saved.container.scrollTop === 'number') saved.container.scrollTop = top
          } catch (_) {
            // 容器已脱离文档（面板被关）：忽略——下次打开自然从顶部开始
          }
        }, [detail])

        // v0.37 命中窗口自动定位：窗口落地（centerSeq 或 items.length 变化）后滚动到目标命中
        // 行并闪烁高亮——第一次打开与「上一个/下一个命中」翻跳共用，滚动为 best-effort。
        const jumpCenterSeq = detail !== null && detail.view === 'search' ? detail.centerSeq : null
        const jumpItemsLen = detail !== null && detail.view === 'search' && Array.isArray(detail.items) ? detail.items.length : 0
        useEffect(() => {
          if (jumpCenterSeq === null || typeof jumpCenterSeq !== 'number') return
          return jumpScrollToHit(jumpCenterSeq)
        }, [jumpCenterSeq, jumpItemsLen])

        const computeVisibleItems = () => {
          if (list === null) return []
          if (filter === 'deleted') {
            const items = Array.isArray(list.deleted) ? list.deleted : []
            return items.slice().sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0)).map((item) => ({ ...item, _deleted: true, archived: true }))
          }
          // 宿主按 scope 已过滤（archived 只回归档条目、all 全量）；本地只要排序。
          let items = (Array.isArray(list.items) ? list.items : []).slice()
          // 仅子代理：客户端本地过滤（老宿主无 subagent 字段时无行可命中，视图为空不报错）。
          if (subagentOnly) items = items.filter((item) => item.subagent === true)
          // 总览图表筛选：项目 = 会话 cwd 精确匹配；月份 = 本地时区创建月。正交叠加，
          // 空字符串 = 未激活（不进入过滤，避免对未激活态做无谓遍历）。
          if (projectFilter !== '') items = items.filter((item) => (projectFilter === SESSIONS_NO_CWD_FILTER ? String(item.cwd || '') === '' : String(item.cwd || '') === projectFilter))
          if (monthFilter !== '') items = items.filter((item) => sessionMonthKey(item.createdAt) === monthFilter)
          if (sort === 'createdAsc') items.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
          else if (sort === 'title') items.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')))
          // v1.4.x：按项目排序——项目即会话 cwd（行内展示的工作区路径）；同项目内保持默认
          // 的创建时间倒序（最新在前），跨项目按路径字母序。
          else if (sort === 'project') items.sort((a, b) => String(a.cwd || '').localeCompare(String(b.cwd || '')) || (b.createdAt || 0) - (a.createdAt || 0))
          else items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
          return items
        }
        // 体积补查、选择和详情交互不改变列表顺序，仅缓存最近一次筛选结果。
        const listViewRef = useRef(null)
        const lastView = listViewRef.current
        if (!lastView || lastView.list !== list || lastView.filter !== filter || lastView.sort !== sort || lastView.subagentOnly !== subagentOnly || lastView.projectFilter !== projectFilter || lastView.monthFilter !== monthFilter) {
          listViewRef.current = { list, filter, sort, subagentOnly, projectFilter, monthFilter, items: computeVisibleItems() }
        }
        const view = listViewRef.current
        const visibleItems = view.items
        const groupItemsByProject = (items) => {
          const groups = []
          for (const item of items) {
            const project = String(item.cwd || '')
            const group = groups.length > 0 && groups[groups.length - 1].project === project ? groups[groups.length - 1] : null
            if (group === null) groups.push({ project, items: [item] })
            else group.items.push(item)
          }
          return groups
        }
        // 展开分组共享渲染预算，但为每个展开组保留至少一行，避免前面大组占满后留下空展开区。
        const planProjectGroups = (groups) => {
          const expandedSet = new Set(expandedProjects)
          const expanded = groups.filter((group) => expandedSet.has(group.project))
          let budget = Math.max(renderLimit, expanded.length)
          let reserve = expanded.length
          return groups.map((group) => {
            if (!expandedSet.has(group.project)) return { ...group, collapsed: true, shownItems: [] }
            reserve -= 1
            const shownItems = group.items.slice(0, Math.max(1, budget - reserve))
            budget -= shownItems.length
            return { ...group, collapsed: false, shownItems }
          })
        }
        const projectPlans = sort === 'project' && filter !== 'deleted' && search.trim() === '' && !loading && error === '' && visibleItems.length > 0
          ? planProjectGroups(view.groups ??= groupItemsByProject(visibleItems))
          : []
        const renderedDisplayedIds = (() => {
          if (!batchMode || loading || error !== '') return new Set()
          if (search.trim() !== '' && filter !== 'deleted') {
            return new Set(searchResult === null ? [] : (searchResult.hits || []).slice(0, renderLimit).map((hit) => hit.sessionId))
          }
          if (sort !== 'project' || filter === 'deleted') return new Set(visibleItems.slice(0, renderLimit).map((item) => item.id))
          return new Set(projectPlans.flatMap((plan) => plan.shownItems.map((item) => item.id)))
        })()
        const visibleSelectableIds = !batchMode || search.trim() !== ''
          ? []
          : filter === 'deleted'
            ? visibleItems.map((item) => item.id)
            : visibleItems.filter((item) => item._deleted !== true).map((item) => item.id)
        const selectedSet = new Set(selectedIds)
        const selectedItems = selectedSet.size ? visibleItems.filter((item) => selectedSet.has(item.id)) : []
        const batchExportItems = selectedItems.filter((item) => item._deleted !== true)
        const batchArchiveItems = selectedItems.filter((item) => item._deleted !== true && item.live !== true && item.archived !== true)
        const batchUnarchiveItems = selectedItems.filter((item) => item._deleted !== true && item.archived === true)
        const batchDeleteItems = selectedItems.filter((item) => item._deleted !== true && item.live !== true && item.archived === true)
        const batchClearItems = selectedItems.filter((item) => item._deleted === true)
        const allVisibleSelected = visibleSelectableIds.length > 0 && visibleSelectableIds.every((id) => selectedSet.has(id))
        const unshownSelectableCount = visibleSelectableIds.filter((id) => !renderedDisplayedIds.has(id)).length
        const selectedUnshownCount = selectedIds.filter((id) => !renderedDisplayedIds.has(id)).length
        useEffect(() => {
          if (!batchMode) return
          const allowed = new Set(visibleSelectableIds)
          setSelectedIds((current) => {
            const next = current.filter((id) => allowed.has(id))
            return next.length === current.length ? current : next
          })
        }, [list, filter, batchMode, subagentOnly, projectFilter, monthFilter])
        const enterBatchMode = () => {
          setRowMenu(null)
          setBatchMode(true)
          setSelectedIds([])
          setBatchResult('')
          setBatchError('')
          setDeleteResults([])
        }
        const exitBatchMode = () => {
          if (!deleting) deleteGeneration.current += 1
          setBatchMode(false)
          setSelectedIds([])
          setBatchResult('')
          setBatchError('')
          setDeleteProgress(null)
          setDeleteResults([])
        }
        const toggleSelected = (id) => {
          setSelectedIds((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id])
        }
        const toggleSelectAll = () => {
          if (allVisibleSelected) {
            setSelectedIds([])
          } else {
            setSelectedIds(visibleSelectableIds.slice())
          }
        }
        // 选中子代理（批量态一键勾选）：把当前可见条目中的 subagent 行并入选择集
        // （追加语义，不清既有选择）；无可见子代理时按钮 disabled 兜底。
        const visibleSubagentIds = !batchMode || filter === 'deleted'
          ? []
          : visibleItems.filter((item) => item.subagent === true).map((item) => item.id)
        const selectSubagents = () => {
          setSelectedIds((current) => {
            const existing = new Set(current)
            const additions = visibleSubagentIds.filter((id) => !existing.has(id))
            return additions.length === 0 ? current : [...current, ...additions]
          })
        }
        const runBatchExport = async () => {
          if (batchWorking !== '' || batchExportItems.length === 0) return
          setBatchWorking('export')
          setBatchResult('')
          setBatchError('')
          let completed = 0
          let failure = ''
          for (const item of batchExportItems) {
            const result = await downloadSessionExport(item.id)
            if (result.ok) completed += 1
            else if (failure === '') failure = result.error
          }
          if (failure === '') setBatchResult(translate('sessions.batch.completed', { action: translate('sessions.action.export'), count: completed }))
          else setBatchError(translate('sessions.batch.failed', { action: translate('sessions.action.export'), done: completed, total: batchExportItems.length, error: failure }))
          setBatchWorking('')
        }
        const runBatchArchive = () => requestArchive(batchArchiveItems.map(item => item.id), { batch: true })
        const runBatchUnarchive = async () => {
          if (batchWorking !== '' || batchUnarchiveItems.length === 0) return
          setBatchWorking('unarchive')
          setBatchResult('')
          setBatchError('')
          let completed = 0
          let failure = ''
          const ids = batchUnarchiveItems.map((item) => item.id)
          const completedIds = []
          for (const id of ids) {
            const result = await unarchiveSession(id)
            if (result.ok) {
              completed += 1
              completedIds.push(id)
            } else if (failure === '') failure = result.error
          }
          if (completedIds.length > 0) setSelectedIds((current) => current.filter((id) => !completedIds.includes(id)))
          if (failure === '') setBatchResult(translate('sessions.batch.completed', { action: translate('sessions.action.unarchive'), count: completed }))
          else setBatchError(translate('sessions.batch.failed', { action: translate('sessions.action.unarchive'), done: completed, total: ids.length, error: failure }))
          setBatchWorking('')
        }
        const requestBatchDelete = async () => {
          if (batchWorking !== '' || deletePlan !== null || deleting || deleteBusy.current || batchDeleteItems.length === 0) return
          const ids = batchDeleteItems.map((item) => item.id)
          const requestId = createDeleteRequestId()
          const generation = ++deleteGeneration.current
          deleteBusy.current = true
          setBatchWorking('delete-plan')
          setBatchResult('')
          setBatchError('')
          setDeleteResults([])
          setDeleteError('')
          const closeProgress = beginDeleteProgressPolling(generation, { requestId }, 'prepare', ids.length)
          try {
            const res = await rpcCall('sessions-delete-plan', { ids, requestId })
            if (generation !== deleteGeneration.current) return
            const plan = res?.ok === true ? res.value : null
            const returnedIds = Array.isArray(plan?.sessions)
              ? plan.sessions.map((item) => item && typeof item.id === 'string' ? item.id : '')
              : []
            const expected = new Set(ids)
            const valid = plan !== null
              && typeof plan === 'object'
              && typeof plan.planId === 'string' && plan.planId !== ''
              && Number.isFinite(plan.expiresAt)
              && Array.isArray(plan.sessions)
              && returnedIds.length === ids.length
              && new Set(returnedIds).size === ids.length
              && returnedIds.every((id) => expected.has(id))
            if (!valid) {
              setBatchError(deletePlanError(res?.ok === false && typeof res.error === 'string' ? res.error : ''))
              return
            }
            if (Date.now() >= plan.expiresAt) {
              setBatchError(deletePlanError('delete-plan-expired'))
              return
            }
            setDeletePlan({
              batch: true,
              planId: plan.planId,
              requestId,
              sessions: plan.sessions,
              consequences: Array.isArray(plan.consequences) ? plan.consequences : [],
              expiresAt: plan.expiresAt,
            })
          } catch (_) {
            if (generation === deleteGeneration.current) setBatchError(translate('sessions.delete.error.plan'))
          } finally {
            closeProgress()
            setDeleteProgress(null)
            setBatchWorking('')
            deleteBusy.current = false
          }
        }
        const requestClear = (item) => {
          if (clearPlan !== null || clearing) return
          setClearError('')
          setClearPlan({
            batch: false,
            items: [{ id: item.id, title: item.title }],
          })
        }
        const requestBatchClear = () => {
          if (clearPlan !== null || clearing || batchClearItems.length === 0) return
          setClearError('')
          setClearPlan({
            batch: true,
            items: batchClearItems.map((item) => ({ id: item.id, title: item.title })),
          })
        }
        const applyClearedDeletedSessions = (ids) => {
          const idSet = new Set(ids)
          const deletedCache = sessionPanelListCache.deleted
          if (deletedCache !== undefined && Array.isArray(deletedCache.deleted)) {
            sessionPanelListCache.deleted = {
              ...deletedCache,
              deleted: deletedCache.deleted.filter((item) => !idSet.has(item.id)),
            }
          }
          setList((current) => {
            if (current === null) return current
            const currentDeleted = Array.isArray(current.deleted) ? current.deleted : []
            return {
              ...current,
              deleted: currentDeleted.filter((item) => !idSet.has(item.id)),
            }
          })
          setSelectedIds((current) => current.filter((id) => !idSet.has(id)))
        }
        const confirmClear = async () => {
          if (clearPlan === null || clearing) return
          setClearing(true)
          setClearError('')
          const items = Array.isArray(clearPlan.items) ? clearPlan.items : []
          const ids = items.map((item) => item.id)
          const isBatch = clearPlan.batch === true
          try {
            const res = await rpcCall('sessions-clear-deleted', { ids })
            if (res.ok) {
              applyClearedDeletedSessions(ids)
              setClearPlan(null)
              if (isBatch) {
                setBatchResult(translate('sessions.batch.completed', { action: translate('sessions.action.clear'), count: ids.length }))
                setBatchError('')
              }
            } else {
              const msg = mapSessionError(translate, res.error || 'unknown')
              if (isBatch) {
                setBatchError(translate('sessions.batch.failed', { action: translate('sessions.action.clear'), done: 0, total: ids.length, error: msg }))
              } else {
                setClearError(msg)
              }
            }
          } catch (_) {
            const msg = translate('sessions.error.network')
            if (isBatch) {
              setBatchError(translate('sessions.batch.failed', { action: translate('sessions.action.clear'), done: 0, total: ids.length, error: msg }))
            } else {
              setClearError(msg)
            }
          } finally {
            setClearing(false)
          }
        }

        const closeRowMenu = (restoreFocus = false) => {
          const id = rowMenu !== null ? rowMenu.id : null
          setRowMenu(null)
          if (!restoreFocus || id === null) return
          const trigger = rowMenuTriggers.current.get(id)
          if (trigger !== null && trigger !== undefined && typeof trigger.focus === 'function') trigger.focus()
        }
        const openRowMenu = (id, event, itemCount, separated) => {
          event?.stopPropagation?.()
          if (rowMenu !== null && rowMenu.id === id) {
            setRowMenu(null)
            return
          }
          const trigger = event?.currentTarget ?? rowMenuTriggers.current.get(id)
          let position = { top: 0, left: 0 }
          if (trigger !== null && trigger !== undefined && typeof trigger.getBoundingClientRect === 'function') {
            try {
              const viewport = {
                width: typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0 ? window.innerWidth : 1024,
                height: typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? window.innerHeight : 768,
              }
              position = sessionMenuPosition(trigger.getBoundingClientRect(), {
                width: 148,
                height: 8 + itemCount * 28 + (separated ? 9 : 0),
              }, viewport)
            } catch (_) {}
          }
          setRowMenu({ id, top: position.top, left: position.left })
        }
        // 目录显示名基于当前 scope 的完整列表计算，图表/搜索/文字筛选不改变同一批目录的写法。
        const cwdSource = list !== null && Array.isArray(filter === 'deleted' ? list.deleted : list.items)
          ? (filter === 'deleted' ? list.deleted : list.items)
          : []
        const cwdLabels = sessionPathLabels(cwdSource.map((entry) => entry && entry.cwd))
        const listRow = (item) => {
          const isDeleted = item._deleted === true
          const id = item.id
          const title = isDeleted ? (item.title || translate('sessions.row.noTitle')) : (item.title !== '' ? item.title : translate('sessions.row.noTitle'))
          const live = item.live === true
          const isArchived = item.archived === true
          const archived = isArchived || isDeleted
          const selected = selectedSet.has(id)
          const clickableTitle = !batchMode && !isDeleted
          // v0.36：体积懒加载——未返回前不占位（无「—」），返回后行内显示。
          const sizeBit = (() => {
            const value = bytesById[id]
            return typeof value === 'number' && value > 0 ? formatBytes(value) : null
          })()
          const rowTime = isDeleted ? item.deletedAt : item.createdAt
          const rowTimeInfo = rowTime ? browseTime(rowTime, translate) : null
          // 状态只在标题旁出现一次；meta 只留目录末级、体积与浏览时间。
          const rawCwd = typeof item.cwd === 'string' && item.cwd !== ''
            ? (item.cwd.length > 1 ? (item.cwd.replace(/[\\/]+$/, '') || item.cwd) : item.cwd)
            : ''
          const cwdLabel = rawCwd !== '' ? (cwdLabels.get(rawCwd) || item.cwd) : ''
          const metaBits = [
            rawCwd !== '' ? translate('sessions.detail.cwd', { cwd: cwdLabel }) : null,
            sizeBit,
            rowTimeInfo !== null ? rowTimeInfo.label : null,
          ]
          const metaTitle = [
            rawCwd !== '' ? item.cwd : '',
            rowTimeInfo !== null && typeof rowTimeInfo.title === 'string' ? rowTimeInfo.title : '',
          ].filter(Boolean).join('\n')
          const actions = []
          if (!isDeleted) {
            actions.push(React.createElement('button', { key: 'view', type: 'button', 'data-testid': 'sessions-row-view-' + id, className: svcButtonClass('row'), onClick: (event) => { event?.stopPropagation?.(); openDetail(id, 'events', null, event) } }, translate('sessions.action.view')))
            const exportLabel = exportingId === id ? translate('sessions.detail.exporting') : translate('sessions.action.export')
            actions.push(React.createElement('button', {
              key: 'export',
              type: 'button',
              'data-testid': 'sessions-row-export-' + id,
              'aria-label': exportLabel,
              title: exportLabel,
              disabled: exportingId === id,
              className: svcButtonClass('quiet', 'xs'),
              onClick: (event) => { event?.stopPropagation?.(); void doExport(id) },
              style: { minWidth: '28px', minHeight: '28px', padding: '4px', border: 'none', color: 'var(--dsw-alias-label-secondary)' },
            }, React.createElement('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
              React.createElement('path', { d: 'M12 3v11' }),
              React.createElement('path', { d: 'm7 10 5 5 5-5' }),
              React.createElement('path', { d: 'M5 19h14' }))))
          }
          // 低频动作按原可用性进「更多」菜单：归档/恢复为普通项，删除/清除为危险项。
          const menuItems = []
          if (!isDeleted) {
            if (!live && !archived) {
              menuItems.push({
                key: 'archive',
                testId: 'sessions-row-archive-' + id,
                label: archivingId === id ? translate('sessions.status.working') : translate('sessions.action.archive'),
                disabled: archivingId === id,
                danger: false,
                run: (trigger) => { void doArchive(id, { currentTarget: trigger }) },
              })
            }
            if (isArchived && list?.canUnarchive !== false) {
              menuItems.push({
                key: 'unarchive',
                testId: 'sessions-row-unarchive-' + id,
                label: unarchivingId === id ? translate('sessions.status.working') : translate('sessions.action.unarchive'),
                disabled: unarchivingId === id,
                danger: false,
                run: () => { void doUnarchive(id) },
              })
            }
            if (!live && isArchived) {
              menuItems.push({
                key: 'delete',
                testId: 'sessions-row-delete-' + id,
                label: translate('sessions.action.delete'),
                disabled: false,
                danger: true,
                run: () => { void requestDelete(id) },
              })
            }
          } else {
            menuItems.push({
              key: 'clear',
              testId: 'sessions-row-clear-' + id,
              label: translate('sessions.action.clear'),
              disabled: false,
              danger: true,
              run: () => { requestClear(item) },
            })
          }
          const normalItems = menuItems.filter((entry) => !entry.danger)
          const dangerItems = menuItems.filter((entry) => entry.danger)
          const menuSeparated = normalItems.length > 0 && dangerItems.length > 0
          const menuOpen = !batchMode && rowMenuOpenId === id && menuItems.length > 0
          const useMenuPortal = quotaCreatePortal !== null && typeof document !== 'undefined'
            && document.body !== null && document.body !== undefined
          const menuSurface = {
            minWidth: '132px',
            maxWidth: 'min(240px, calc(100vw - 16px))',
            display: 'grid',
            gap: '2px',
            padding: '4px',
            borderRadius: '10px',
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-overlay)',
            boxShadow: '0 8px 24px var(--dsw-alias-bg-mask-drop, rgba(0,0,0,0.18))',
            boxSizing: 'border-box',
          }
          const renderMenuItem = (entry) => React.createElement('button', {
            key: entry.key,
            type: 'button',
            role: 'menuitem',
            'data-testid': entry.testId,
            disabled: entry.disabled === true,
            className: svcButtonClass(entry.danger ? 'dangerGhost' : 'ghost', 'sm'),
            onClick: (event) => {
              event?.stopPropagation?.()
              const trigger = rowMenuTriggers.current.get(id) || null
              setRowMenu(null)
              if (trigger !== null && trigger !== undefined && typeof trigger.focus === 'function') trigger.focus()
              entry.run(trigger)
            },
            style: { justifyContent: 'flex-start', minHeight: '28px', whiteSpace: 'nowrap', borderColor: 'transparent', width: '100%' },
          }, entry.label)
          const menuChildren = []
          for (const entry of normalItems) menuChildren.push(renderMenuItem(entry))
          if (menuSeparated) menuChildren.push(React.createElement('div', { key: 'separator', role: 'separator', 'aria-orientation': 'horizontal', style: { height: '1px', background: 'var(--dsw-alias-border-l2)', margin: '3px 4px' } }))
          for (const entry of dangerItems) menuChildren.push(renderMenuItem(entry))
          const menuNode = menuOpen ? React.createElement('div', {
            ref: rowMenuPanel,
            role: 'menu',
            'aria-label': translate('sessions.action.more'),
            'data-testid': 'sessions-row-menu-' + id,
            'data-dshsvc-session-menu': 'true',
            'data-dshsvc-root': '',
            onClick: (event) => event?.stopPropagation?.(),
            onBlur: (event) => {
              const next = event?.relatedTarget
              const panel = rowMenuPanel.current
              if (next !== null && next !== undefined && panel !== null && panel !== undefined && typeof panel.contains === 'function' && panel.contains(next)) return
              setRowMenu(null)
            },
            onKeyDown: (event) => {
              if (event?.key === 'Escape') {
                event.preventDefault?.()
                event.stopPropagation?.()
                closeRowMenu(true)
                return
              }
              if (event?.key !== 'ArrowDown' && event?.key !== 'ArrowUp' && event?.key !== 'Home' && event?.key !== 'End') return
              const items = Array.from(rowMenuPanel.current?.querySelectorAll?.('[role="menuitem"]:not(:disabled)') || [])
              if (items.length === 0) return
              event.preventDefault?.()
              const index = items.indexOf(event.target)
              let next = index
              if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length
              else if (event.key === 'ArrowUp') next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length
              else if (event.key === 'Home') next = 0
              else if (event.key === 'End') next = items.length - 1
              items[next]?.focus?.()
            },
            ...(useMenuPortal
              ? { style: { ...menuSurface, position: 'fixed', top: rowMenu.top + 'px', left: rowMenu.left + 'px', zIndex: 1100 } }
              : { style: { ...menuSurface, position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 20 } }),
          }, ...menuChildren) : null
          const renderedMenu = menuNode === null ? null : (useMenuPortal ? quotaCreatePortal(menuNode, document.body) : menuNode)
          const moreButton = menuItems.length > 0 ? React.createElement('button', {
            key: 'more',
            ref: (node) => {
              if (node !== null && node !== undefined) rowMenuTriggers.current.set(id, node)
              else rowMenuTriggers.current.delete(id)
            },
            type: 'button',
            'data-testid': 'sessions-row-more-' + id,
            'aria-haspopup': 'menu',
            'aria-expanded': String(menuOpen),
            'aria-label': translate('sessions.action.more') + ' · ' + title,
            title: translate('sessions.action.more'),
            className: svcButtonClass('quiet', 'xs'),
            onClick: (event) => openRowMenu(id, event, menuItems.length, menuSeparated),
            style: {
              minWidth: '28px',
              minHeight: '28px',
              padding: '4px',
              border: 'none',
              color: menuOpen ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
              background: menuOpen ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
            },
          }, React.createElement('span', { 'aria-hidden': true, style: { display: 'inline-flex' } }, React.createElement('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'currentColor' }, React.createElement('circle', { cx: 5, cy: 12, r: 1.8 }), React.createElement('circle', { cx: 12, cy: 12, r: 1.8 }), React.createElement('circle', { cx: 19, cy: 12, r: 1.8 })))) : null
          if (moreButton !== null) actions.push(moreButton)
          return React.createElement('div', {
            key: id,
            'data-testid': 'sessions-row-' + id,
            // 移动端布局钩子（2026-10-28）：行内「信息 + 操作」并排时，长 cwd 会溢出
            // 信息列被右侧按钮压住；手机断点按这两个属性把行改成上下两段。
            'data-dshsvc-session-row': 'true',
            'data-selected': batchMode && selected ? 'true' : undefined,
            onClick: batchMode ? () => toggleSelected(id) : undefined,
            style: { position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: batchMode ? '9px 2px 9px 8px' : '9px 8px', borderBottom: '1px solid var(--dsh-svc-border)', background: 'transparent', borderRadius: '6px', boxShadow: batchMode && selected ? 'inset 3px 0 0 var(--dsw-alias-brand-primary)' : 'none', cursor: batchMode ? 'pointer' : 'default' },
          },
            React.createElement('div', { 'data-dshsvc-session-info': 'true', className: 'dshsvc-session-info', style: { display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0, flex: '1 1 auto' } },
              batchMode ? React.createElement('input', {
                type: 'checkbox',
                'data-testid': 'sessions-select-' + id,
                'aria-label': translate('sessions.batch.selectRow', { title }),
                checked: selected,
                onClick: (event) => event.stopPropagation(),
                onChange: () => toggleSelected(id),
                style: { width: '16px', height: '16px', flexShrink: 0, accentColor: 'var(--dsw-alias-brand-primary)', cursor: 'pointer' },
              }) : null,
              React.createElement('div', { className: 'dshsvc-session-data', style: { minWidth: 0, flex: 1 } },
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', minWidth: 0 } },
                  React.createElement('span', {
                    'data-testid': 'sessions-title-' + id,
                    'data-clickable': clickableTitle ? 'true' : undefined,
                    title,
                    role: clickableTitle ? 'button' : undefined,
                    tabIndex: clickableTitle ? 0 : undefined,
                    'aria-label': clickableTitle ? title : undefined,
                    onClick: clickableTitle ? (event) => { event?.stopPropagation?.(); openDetail(id, 'events', null, event) } : undefined,
                    onKeyDown: clickableTitle ? (event) => {
                      if (event?.key !== 'Enter' && event?.key !== ' ') return
                      event.preventDefault?.()
                      event.stopPropagation?.()
                      openDetail(id, 'events', null, event)
                    } : undefined,
                    style: { fontSize: '13px', fontWeight: 600, color: 'var(--dsh-svc-title-color, var(--dsw-alias-label-primary))', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, maxWidth: '100%', flex: '0 1 auto', cursor: clickableTitle ? 'pointer' : 'default', borderRadius: '3px', transition: 'color var(--dsh-svc-dur-fast, 120ms)' },
                  }, title),
                  live ? React.createElement('span', { 'data-testid': 'sessions-tag-live-' + id, style: svcBadgeStyle('success') }, translate('sessions.row.live')) : null,
                  !isDeleted && isArchived ? React.createElement('span', { 'data-testid': 'sessions-tag-archived-' + id, style: svcBadgeStyle('warning') }, translate('sessions.row.archived')) : null,
                  isDeleted ? React.createElement('span', { 'data-testid': 'sessions-tag-deleted-' + id, style: svcBadgeStyle('danger') }, translate('sessions.row.deleted')) : null,
                  !isDeleted && item.subagent === true ? React.createElement('span', { 'data-testid': 'sessions-tag-subagent-' + id, style: svcBadgeStyle('info') }, translate('sessions.row.subagent')) : null),
                React.createElement('div', { 'data-testid': 'sessions-meta-' + id, title: metaTitle !== '' ? metaTitle : undefined, className: 'dshsvc-session-meta', style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', marginTop: '3px', overflowWrap: 'anywhere' } },
                  metaBits.map((bit, index) => bit ? React.createElement('span', { key: index, style: { gridColumn: index + 1 } }, bit) : null)))),
            !batchMode ? React.createElement('div', {
              onClick: (event) => event.stopPropagation(),
              'data-dshsvc-session-actions': 'true',
              style: { display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' },
            }, ...actions) : null,
            renderedMenu)
        }

        const eventCard = (event, index) => {
          const noise = event.noise === true
          const hasText = typeof event.text === 'string' && event.text !== ''
          // v0.36 用户点名：正文用官方 MarkdownText 渲染（与官方聊天观感一致、主题 token 同源、
          // 默认拒原始 HTML/危险链接）；官方 seed 缺席的老外壳自动回落纯文本（pre-wrap）。
          const body = hasText
            ? React.createElement('div', { 'data-testid': 'sessions-event-text-' + event.seq, style: { marginTop: '4px' } },
                sessionMarkdownText !== null
                  ? React.createElement(sessionMarkdownText, { text: event.text, labels: sessionMarkdownLabels(translate) })
                  : React.createElement('div', { style: { fontSize: '12px', lineHeight: 1.55, color: 'var(--dsw-alias-label-primary)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, event.text))
            : null
          return React.createElement('div', {
            key: String(event.seq),
            'data-testid': 'sessions-event-' + event.seq,
            style: {
              padding: hasText ? '8px 10px' : '5px 9px',
              borderRadius: '8px',
              border: '1px solid var(--dsw-alias-border-l1)',
              background: noise ? 'transparent' : 'var(--dsw-alias-bg-layer-3)',
              marginBottom: hasText ? '6px' : '4px',
            },
          },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } },
              React.createElement('span', { 'data-testid': 'sessions-event-type-' + event.seq, style: { fontWeight: 600, color: noise ? 'inherit' : 'var(--dsw-alias-label-secondary)' } }, noise ? translate('sessions.detail.noise') : event.type),
              event.time ? React.createElement('span', null, formatSessionTime(event.time, translate)) : null),
            body)
        }

        const renderListBody = () => {
          if (loading) return React.createElement('p', { style: hint }, translate('sessions.status.loading'))
          if (error !== '') return React.createElement('p', { 'data-testid': 'sessions-error', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, error)
          if (search.trim() !== '' && filter !== 'deleted') {
            if (searchResult === null) return React.createElement('p', { style: hint }, searchRunning ? translate('sessions.status.loading') : translate('sessions.search.placeholder'))
            if (searchResult.error) return React.createElement('p', { style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, mapSessionError(translate, searchResult.error))
            if (searchResult.hits.length === 0) return React.createElement('p', { style: hint }, translate('sessions.empty.search', { query: search }))
            const shownHits = searchResult.hits.slice(0, renderLimit)
            const remainingHits = searchResult.hits.length - shownHits.length
            return [
              ...shownHits.map((hit) => React.createElement('div', { key: hit.sessionId, 'data-testid': 'sessions-hit-' + hit.sessionId, style: { padding: '9px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-3)', marginBottom: '6px' } },
              React.createElement('button', { type: 'button', 'data-testid': 'sessions-hit-open-' + hit.sessionId, title: hit.title !== '' ? hit.title : translate('sessions.row.noTitle'), style: { ...chipButton, border: 0, padding: 0, textAlign: 'left', display: 'inline', maxWidth: '100%' }, onClick: (event) => openDetail(hit.sessionId, 'search', hit.items, event) },
                React.createElement('span', { style: { fontWeight: 600, color: 'var(--dsw-alias-label-primary)', display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom' } }, hit.title !== '' ? hit.title : translate('sessions.row.noTitle')),
                React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)', marginLeft: '6px', fontSize: '11.5px' } }, translate('sessions.hit.title', { count: hit.items.length }))),
              // v0.37：命中位置直接可见可点——点 seq 芯片直达该命中（不绕一次「打开→翻跳」）。
              hit.items.length > 1 ? React.createElement('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', marginTop: '5px' } },
                hit.items.map((item) => React.createElement('button', { key: item.seq, type: 'button', 'data-testid': 'sessions-hit-seq-' + hit.sessionId + '-' + item.seq, style: { ...chipButton, padding: '1px 8px', fontSize: '11px', ...fullRound('999px'), color: 'var(--dsw-alias-label-tertiary)' }, onClick: (event) => openDetail(hit.sessionId, 'search', hit.items, event, Number(item.seq)) }, '#' + item.seq))) : null,
              hit.items.slice(0, 1).map((item, index) => React.createElement('div', { key: index, 'data-testid': 'sessions-hit-snippet-' + hit.sessionId, style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', marginTop: '5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, highlightSessionSnippet(item.snippet, searchResult.query || search, 'sessions-hit-highlight-' + hit.sessionId))))),
              ...(remainingHits > 0 ? [React.createElement('button', { key: 'sessions-search-show-more', type: 'button', 'data-testid': 'sessions-search-show-more', className: svcButtonClass('row', 'sm'), onClick: () => setRenderLimit((current) => current + SESSION_RENDER_BATCH) }, translate('sessions.list.showMore', { remaining: remainingHits }))] : []),
            ]
          }
          if (visibleItems.length === 0) {
            const emptyKey = filter === 'archived' ? 'sessions.empty.archived' : filter === 'deleted' ? 'sessions.empty.deleted' : 'sessions.empty.all'
            return React.createElement('p', { style: hint }, translate(emptyKey))
          }
          // v1.4.x：按项目排序时分区显示——每个工作区一个分区头（路径 + 会话数），
          // 同项目内保持创建时间倒序；visibleItems 已按 (cwd, createdAt desc) 排序，
          // 分组只做遍历切段，零排序逻辑重复。仅项目排序 + 非已删除视图生效，
          // 已删除视图恒按删除时间倒序平铺（既有行为）。
          // v1.4.x 二轮：分区默认折叠——只渲染分区头，行按需展开（点击分区头切换，
          // 展开集合按项目路径记忆于组件 state：切换筛选/排序保留，重开面板回默认折叠）。
          if (sort !== 'project' || filter === 'deleted') {
            const shownItems = visibleItems.slice(0, renderLimit)
            const remaining = visibleItems.length - shownItems.length
            return [
              ...shownItems.map(listRow),
              ...(remaining > 0 ? [React.createElement('button', { key: 'sessions-list-show-more', type: 'button', 'data-testid': 'sessions-list-show-more', className: svcButtonClass('row', 'sm'), onClick: () => setRenderLimit((current) => current + SESSION_RENDER_BATCH) }, translate('sessions.list.showMore', { remaining }))] : []),
            ]
          }
          const allProjectNames = projectPlans.map((g) => g.project)
          const allProjectsExpanded = allProjectNames.length > 0 && allProjectNames.every((p) => expandedProjects.includes(p))
          const toggleAllProjects = () => {
            if (allProjectsExpanded) setExpandedProjects([])
            else setExpandedProjects(allProjectNames)
          }
          const toggleAllHeader = projectPlans.length > 1 ? React.createElement('div', {
            style: { display: 'flex', justifyContent: 'flex-end', margin: '0 4px 6px' },
          },
            React.createElement('button', {
              type: 'button',
              'data-testid': 'sessions-project-toggle-all',
              onClick: toggleAllProjects,
              style: {
                border: 0,
                background: 'transparent',
                color: 'var(--dsw-alias-label-secondary)',
                fontSize: '11.5px',
                cursor: 'pointer',
                padding: '2px 6px',
                borderRadius: '4px',
                transition: 'color var(--dsh-svc-dur-fast, 120ms)',
              },
            }, translate(allProjectsExpanded ? 'sessions.projectGroup.collapseAll' : 'sessions.projectGroup.expandAll'))) : null
          const shownRows = projectPlans.reduce((total, plan) => total + plan.shownItems.length, 0)
          const groupNodes = projectPlans.map((group, index) => {
            const collapsed = group.collapsed
            return React.createElement('div', {
              key: 'project-group-' + (group.project === '' ? '__none__' : group.project),
              'data-testid': 'sessions-project-group-' + index,
              style: { marginBottom: '14px' },
            },
              React.createElement('div', {
                'data-testid': 'sessions-project-header-' + index,
                'data-project': group.project,
                'data-collapsed': collapsed ? 'true' : 'false',
                role: 'button',
                'aria-expanded': String(!collapsed),
                onClick: () => toggleProjectExpanded(group.project),
                style: { display: 'flex', alignItems: 'center', gap: '8px', margin: '0 2px 4px', padding: '4px 6px', borderRadius: '6px', cursor: 'pointer', userSelect: 'none', background: collapsed ? 'transparent' : 'var(--dsw-alias-bg-layer-2)' },
              },
                React.createElement('span', { style: { color: 'var(--dsw-alias-label-tertiary)', flex: 'none', display: 'inline-flex' } }, controlGlyph('expand', !collapsed)),
                React.createElement('span', { style: { fontSize: '12px', fontWeight: 650, color: 'var(--dsw-alias-label-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 auto' } }, group.project === '' ? translate('sessions.projectGroup.noCwd') : group.project),
                React.createElement('span', { 'data-testid': 'sessions-project-count-' + index, style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', flexShrink: 0 } }, group.items.length === 1 ? translate('sessions.projectGroup.countOne') : translate('sessions.projectGroup.countMany', { count: group.items.length }))),
              collapsed ? null : group.shownItems.map(listRow))
          })
          const expandedTotal = projectPlans.reduce((total, group) => total + (group.collapsed ? 0 : group.items.length), 0)
          const remaining = expandedTotal - shownRows
          const showMore = remaining > 0 ? React.createElement('button', { key: 'sessions-list-show-more', type: 'button', 'data-testid': 'sessions-list-show-more', className: svcButtonClass('row', 'sm'), onClick: () => setRenderLimit((current) => current + SESSION_RENDER_BATCH) }, translate('sessions.list.showMore', { remaining })) : null
          return [
            ...(toggleAllHeader !== null ? [toggleAllHeader] : []),
            ...groupNodes,
            showMore,
          ].filter((node) => node !== null)
        }

        const renderDetail = () => {
          if (detail === null) return null
          const target = list !== null && Array.isArray(list.items) ? list.items.find((item) => item.id === detail.sessionId) : undefined
          const targetTitle = search !== '' && detail.view === 'search' && searchResult !== null
            ? (searchResult.hits.find((hit) => hit.sessionId === detail.sessionId)?.title || '')
            : (target !== undefined && target.title !== '' ? target.title : '')
          const mineRow = list !== null && Array.isArray(list.items) ? list.items.find((item) => item.id === detail.sessionId) : undefined
          // v0.37 命中导航：seq 芯片 + 上一个/下一个——翻跳只在详情内换窗口中心，不重载整个会话。
          const hitSeqList = detail.view === 'search' && Array.isArray(detail.hitItems)
            ? detail.hitItems.map((item) => Number(item.seq)).filter((seq) => Number.isSafeInteger(seq))
            : []
          const hitIndex = detail.view === 'search' && typeof detail.centerSeq === 'number' ? hitSeqList.indexOf(detail.centerSeq) : -1
          const jumpPrevSeq = hitIndex > 0 ? hitSeqList[hitIndex - 1] : undefined
          const jumpNextSeq = hitIndex >= 0 && hitIndex < hitSeqList.length - 1 ? hitSeqList[hitIndex + 1] : undefined
          const hitSet = new Set(hitSeqList)
          // 折叠块的两种形态（v0.36 系统事件 / v1.6.x 工具消息）：testid 前缀与文案键各自一套，
          // 渲染与开合逻辑完全共用（成员由 collapseEventItems 记的下标区间切出，与形态无关）。
          // 工具消息块的成员卡沿用原始事件类型（tool/call、tool/result…）——展开就是来看工具
          // 流量的，原始类型比「工具消息」更有信息量。
          const EVENT_BLOCK_KINDS = {
            noise: { testId: 'sessions-noisewall-', countKey: 'sessions.detail.noiseBlock', collapseKey: 'sessions.detail.noiseCollapse' },
            tool: { testId: 'sessions-toolwall-', countKey: 'sessions.detail.toolBlock', collapseKey: 'sessions.detail.toolCollapse' },
          }
          // 详情事件列表渲染（v0.36 噪音折叠 + v0.37 命中高亮共用）：命中行套命中徽章/强调框，
          // 带 sessions-jump-target-<seq> 定位 testid（jumpScrollToHit 按它滚）——折叠块内的
          // 命中行同样要套（否则自动展开后没有锚点、也看不到高亮）。
          // v1.6.x：命中落在折叠块内时**默认展开**——否则搜索跳转的目标行被折叠藏起来，
          // jumpScrollToHit 找不到锚点、用户也看不到高亮（v0.37 的命中定位前提）。用户手动
          // 开合优先于该默认值（显式收起后不再自动弹开）。
          const renderEventList = (items, matchSet) => {
            const eventNode = (item, index) => {
              if (matchSet !== null && matchSet.has(Number(item.seq))) {
                return React.createElement('div', { key: 'jump-' + item.seq, 'data-testid': 'sessions-jump-target-' + item.seq, style: { borderRadius: '8px', border: '1px solid rgba(198,128,0,0.55)', background: 'rgba(198,128,0,0.10)', padding: '6px 8px', marginBottom: '6px' } },
                  React.createElement('div', { 'data-testid': 'sessions-jump-badge-' + item.seq, style: { fontSize: '12px', fontWeight: 700, color: 'var(--dsw-alias-state-warn-primary)', marginBottom: '3px' } }, translate('sessions.hit.badge')),
                  eventCard(item, index))
              }
              return eventCard(item, index)
            }
            return collapseEventItems(items).map((item, index) => {
              if (item._block !== undefined) {
                const meta = EVENT_BLOCK_KINDS[item._block]
                const blockEvents = Array.isArray(items) ? items.slice(item.firstIndex, item.lastIndex + 1) : []
                const chosen = eventBlockOpen[item.firstSeq]
                const containsHit = matchSet !== null && blockEvents.some((event) => matchSet.has(Number(event.seq)))
                const open = chosen === undefined ? containsHit : chosen === true
                return React.createElement('div', { key: item._block + '-' + item.firstSeq, 'data-testid': meta.testId + item.firstSeq, style: { padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)', background: 'transparent', marginBottom: '5px' } },
                  React.createElement('button', { type: 'button', 'data-testid': meta.testId + 'toggle-' + item.firstSeq, style: { ...chipButton, border: 0, padding: 0, color: 'var(--dsw-alias-label-tertiary)', fontSize: '11px' }, onClick: () => toggleEventBlock(item.firstSeq, open) },
                    controlGlyph('expand', open), ' ', translate(open ? meta.collapseKey : meta.countKey, { count: item.count })),
                  open && blockEvents.length > 0 ? React.createElement('div', { style: { marginTop: '6px' } }, blockEvents.map((event) => eventNode(event, index))) : null)
              }
              return eventNode(item, index)
            })
          }
          return React.createElement('div', { 'data-testid': 'sessions-detail' },
            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' } },
              React.createElement('button', { type: 'button', 'data-testid': 'sessions-detail-back', className: svcButtonClass('row'), style: { flexShrink: 0 }, onClick: () => setDetail(null) }, translate('sessions.glyph.back') + ' ' + translate('sessions.detail.back')),
              React.createElement('span', {
                title: targetTitle,
                style: { fontSize: '14px', fontWeight: 700, color: 'var(--dsw-alias-label-primary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1 1 auto' },
              }, targetTitle !== '' ? targetTitle : translate('sessions.row.noTitle')),
              !mineRow?.archived ? React.createElement('button', { type: 'button', 'data-testid': 'sessions-detail-open', className: svcButtonClass('row'), style: { flexShrink: 0 }, onClick: () => { try { (ctx.get?.('uiWorkspace')?.openSession ?? ctx.sessions?.open)?.(detail.sessionId) } catch (_) {} } }, translate('sessions.detail.open')) : React.createElement('span', { title: translate('sessions.detail.archiveDisabled'), style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', flexShrink: 0 } }, translate('sessions.detail.archiveDisabled')),
              React.createElement('button', { type: 'button', 'data-testid': 'sessions-detail-export', className: svcButtonClass('row'), style: { flexShrink: 0 }, disabled: exportingId === detail.sessionId, onClick: () => void doExport(detail.sessionId) }, exportingId === detail.sessionId ? translate('sessions.detail.exporting') : translate('sessions.detail.exportAll'))),
            detail.view === 'search' && detail.hitItems !== null ? React.createElement('div', { 'data-testid': 'sessions-jump-view', style: { marginBottom: '10px' } },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '6px' } },
                React.createElement('button', { type: 'button', 'data-testid': 'sessions-detail-return-search', className: svcButtonClass('row'), onClick: () => setDetail(null) }, translate('sessions.glyph.back') + ' ' + translate('sessions.hit.return')),
                React.createElement('span', { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('sessions.hit.inSession', { count: Array.isArray(detail.hitItems) ? detail.hitItems.length : 0 })),
                React.createElement('button', { type: 'button', 'data-testid': 'sessions-jump-prev', className: svcButtonClass('row'), disabled: jumpPrevSeq === undefined || detailLoading, onClick: () => { if (jumpPrevSeq !== undefined) void loadJumpWindow(detail.sessionId, jumpPrevSeq) } }, translate('sessions.hit.prev')),
                React.createElement('button', { type: 'button', 'data-testid': 'sessions-jump-next', className: svcButtonClass('row'), disabled: jumpNextSeq === undefined || detailLoading, onClick: () => { if (jumpNextSeq !== undefined) void loadJumpWindow(detail.sessionId, jumpNextSeq) } }, translate('sessions.hit.next'))),
              React.createElement('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap', marginBottom: '8px' } },
                hitSeqList.map((seq) => React.createElement('button', { key: seq, type: 'button', 'data-testid': 'sessions-jump-chip-' + seq, style: { ...chipButton, padding: '1px 8px', fontSize: '11px', ...fullRound('999px'), background: seq === detail.centerSeq ? 'var(--dsh-svc-tab-active-bg)' : 'transparent', color: seq === detail.centerSeq ? 'var(--dsh-svc-tab-active-text)' : 'var(--dsw-alias-label-secondary)' }, onClick: () => void loadJumpWindow(detail.sessionId, seq) }, '#' + seq))),
              detailLoading && detail.items.length === 0 ? React.createElement('p', { style: hint }, translate('sessions.status.loading')) : null,
              renderEventList(detail.items, hitSet),
              detail.cursor !== undefined && detail.items.length > 0 ? React.createElement('button', { type: 'button', 'data-testid': 'sessions-detail-more', className: svcButtonClass('row'), disabled: detailLoading, onClick: () => void loadDetailPage(detail.sessionId, detail.cursor, detail.view) }, translate('sessions.detail.loadMore', { remaining: Math.max(0, detail.total - detail.items.length) })) : null,
              detail.cursor === undefined && detail.items.length > 0 ? React.createElement('p', { style: hint }, translate('sessions.detail.noMore', { total: detail.total })) : null) : null,
            detailError !== '' ? React.createElement('p', { style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, detailError) : null,
            detail.view !== 'search' ? renderEventList(detail.items, null) : null,
            detail.view !== 'search' && detail.cursor !== undefined ? React.createElement('button', { type: 'button', 'data-testid': 'sessions-detail-more', className: svcButtonClass('row'), disabled: detailLoading, onClick: () => void loadDetailPage(detail.sessionId, detail.cursor, detail.view) }, translate('sessions.detail.loadMore', { remaining: Math.max(0, detail.total - detail.items.length) })) : null,
            detail.view !== 'search' && detail.cursor === undefined && detail.items.length > 0 ? React.createElement('p', { style: hint }, translate('sessions.detail.noMore', { total: detail.total })) : null)
        }

        const renderClearModal = () => {
          if (clearPlan === null) return null
          const isBatch = clearPlan.batch === true
          const items = Array.isArray(clearPlan.items) ? clearPlan.items : []
          const count = items.length
          return React.createElement(SvcConfirmModal, {
            testId: 'sessions-clear-modal',
            titleId: 'dshsvc-clear-title',
            title: isBatch ? translate('sessions.batch.clearTitle', { count }) : translate('sessions.clear.title'),
            body: isBatch ? translate('sessions.batch.clearBody', { count }) : translate('sessions.clear.body'),
            error: clearError,
            cancelTestId: 'sessions-clear-cancel',
            cancelLabel: translate('sessions.clear.cancel'),
            confirmTestId: 'sessions-clear-confirm',
            confirmLabel: clearing ? translate('sessions.status.working') : translate('sessions.clear.confirm'),
            busy: clearing,
            onCancel: () => { setClearPlan(null); setClearError('') },
            onConfirm: () => void confirmClear(),
          },
            isBatch
              ? React.createElement('ul', { 'data-testid': 'sessions-clear-list', style: { margin: '0 0 6px', paddingLeft: '18px', maxHeight: '220px', overflowY: 'auto', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } },
                  items.map((item) => React.createElement('li', { key: item.id }, item.title || translate('sessions.row.noTitle'))))
              : React.createElement('div', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)', marginBottom: '6px' } }, items[0]?.title || translate('sessions.row.noTitle')))
        }

        const renderArchiveModal = () => {
          if (archivePlan === null) return null
          return React.createElement(SvcConfirmModal, {
            testId: 'sessions-archive-modal',
            titleId: 'dshsvc-archive-title',
            title: translate('sessions.archive.title', { count: archivePlan.sessions.length }),
            body: translate('sessions.archive.consequences'),
            dialogRef: archiveDialog,
            maxWidth: 520,
            cancelTestId: 'sessions-archive-cancel',
            cancelLabel: translate('sessions.delete.cancel'),
            confirmTestId: 'sessions-archive-confirm',
            confirmLabel: translate('sessions.archive.confirm'),
            busy: batchWorking === 'archive',
            onCancel: () => { archiveGeneration.current += 1; setArchivePlan(null) },
            onConfirm: () => void confirmArchive(),
          },
            React.createElement('p', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5, margin: '0 0 8px' } }, translate('sessions.archive.worktree')),
            React.createElement('ul', { style: { margin: '0 0 6px', paddingLeft: '18px', maxHeight: '220px', overflowY: 'auto', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } },
              archivePlan.sessions.map((item) => React.createElement('li', { key: item.id }, item.title || item.id, ' · ', item.cwd || '—', ' · ', item.worktree === 'candidate' ? translate('sessions.archive.candidate', { path: item.worktreeCandidate?.path || '', branch: item.worktreeCandidate?.branch || '' }) : translate(item.worktree === 'none-recorded' ? 'sessions.archive.noneRecorded' : 'sessions.archive.unknown')))))
        }

        const renderDeleteModal = () => {
          if (deletePlan === null) return null
          const batchSessions = deletePlan.batch === true && Array.isArray(deletePlan.sessions) ? deletePlan.sessions : null
          const session = batchSessions === null ? (deletePlan.session || {}) : {}
          return React.createElement(SvcConfirmModal, {
            testId: 'sessions-delete-modal',
            titleId: 'dshsvc-delete-title',
            title: batchSessions === null ? translate('sessions.delete.title') : translate('sessions.batch.deleteTitle', { count: batchSessions.length }),
            body: batchSessions === null ? translate('sessions.delete.body') : translate('sessions.batch.deleteBody'),
            error: deleteError,
            cancelTestId: 'sessions-delete-cancel',
            cancelLabel: translate('sessions.delete.cancel'),
            confirmTestId: 'sessions-delete-confirm',
            confirmLabel: deleting ? translate('sessions.status.working') : translate('sessions.delete.confirm'),
            busy: deleting,
            onCancel: () => { setDeletePlan(null); setDeleteError('') },
            onConfirm: () => void confirmDelete(),
          },
            batchSessions === null
              ? React.createElement('div', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)', marginBottom: '6px' } }, session.title || translate('sessions.row.noTitle'))
              : React.createElement('ul', { 'data-testid': 'sessions-batch-delete-list', style: { margin: '0 0 6px', paddingLeft: '18px', maxHeight: '220px', overflowY: 'auto', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } },
                  batchSessions.map((item) => React.createElement('li', { key: item.id }, translate('sessions.batch.deleteItem', { title: item.title || translate('sessions.row.noTitle'), bytes: formatBytes(item.bytes) })))),
            batchSessions === null ? React.createElement('ul', { style: { margin: '0 0 6px', paddingLeft: '18px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.7 } },
              React.createElement('li', null, translate('sessions.delete.consequence.log', { bytes: formatBytes(session.bytes) })),
              deletePlan.consequences && deletePlan.consequences.includes('hides-from-official-sidebar') ? React.createElement('li', null, translate('sessions.delete.consequence.sidebar')) : null) : null,
            batchSessions !== null && deleteProgress !== null
              ? React.createElement('p', { 'data-testid': 'sessions-delete-progress', role: 'status', 'aria-live': 'polite', style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5, margin: '6px 0 0' } },
                  translate(deleteProgress.stage === 'prepare' ? 'sessions.delete.progress.prepare' : 'sessions.delete.progress.execute', { done: deleteProgress.done, total: deleteProgress.total }))
              : null)
        }

        // ─── 会话总览（图形区，2026-12-22）：指标条 + 项目圆环 + 按月柱状 ────────
        // facet 语义：聚合当前 scope 全量条目，不受 subagentOnly/图表筛选影响（计数恒定）。
        const overviewData = (() => {
          if (filter === 'deleted' || list === null || !Array.isArray(list.items) || list.items.length === 0) return null
          const items = list.items
          const projectCounts = new Map()
          let live = 0
          let archived = 0
          let subagents = 0
          let loadedBytes = 0
          let missingBytes = 0
          for (const item of items) {
            const project = String(item.cwd || '')
            projectCounts.set(project, (projectCounts.get(project) || 0) + 1)
            if (item.live === true) live += 1
            if (item.archived === true) archived += 1
            if (item.subagent === true) subagents += 1
            const bytes = bytesById[item.id]
            if (typeof bytes === 'number' && Number.isFinite(bytes)) loadedBytes += bytes
            else missingBytes += 1
          }
          const now = new Date()
          const months = []
          const years = new Map()
          const outsideYears = new Set()
          for (let index = SESSIONS_MONTH_WINDOW - 1; index >= 0; index -= 1) {
            const cursor = new Date(now.getFullYear(), now.getMonth() - index, 1)
            months.push({ key: cursor.getFullYear() + '-' + String(cursor.getMonth() + 1).padStart(2, '0'), count: 0 })
          }
          for (const item of items) {
            const key = sessionMonthKey(item.createdAt)
            if (key === '') continue
            const year = Number(key.slice(0, 4))
            const monthInYear = Number(key.slice(5, 7))
            const bucket = months.find((month) => month.key === key)
            if (bucket !== undefined) bucket.count += 1
            else outsideYears.add(year)
            // 年度柱统计完整自然年，不因该年部分月份已进入滚动窗口而截断；只要该年有窗口外
            // 数据就保留年度入口，点击后下钻整年（与近 12 个月月柱有意重叠，而非重复计数）。
            let entry = years.get(year)
            if (entry === undefined) { entry = { year, count: 0, peak: 0, months: new Map() }; years.set(year, entry) }
            entry.count += 1
            entry.months.set(monthInYear, (entry.months.get(monthInYear) || 0) + 1)
          }
          const yearBars = [...years.values()].filter((entry) => outsideYears.has(entry.year)).sort((a, b) => a.year - b.year).map((entry) => {
            let peak = 0
            for (const count of entry.months.values()) peak = Math.max(peak, count)
            entry.peak = peak
            return {
              year: entry.year,
              count: entry.count,
              peak,
              months: [...entry.months.entries()].sort((a, b) => a[0] - b[0]).map(([month, count]) => ({ key: entry.year + '-' + String(month).padStart(2, '0'), count })),
            }
          })
          const projects = [...projectCounts.entries()]
            .map(([name, count]) => ({ name, count }))
            .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
          return { total: items.length, live, archived, subagents, loadedBytes, missingBytes, projects, months: months.filter((month) => month.count > 0), years: yearBars }
        })()
        // 圆环分段：数量前 8 + 「其他」聚合（其他不可点击——它不是单一项目）。
        const overviewDonutSegments = (() => {
          if (overviewData === null) return []
          const top = overviewData.projects.slice(0, 8).map((entry, index) => ({
            key: entry.name,
            label: entry.name === '' ? translate('sessions.projectGroup.noCwd') : entry.name,
            count: entry.count,
            color: SESSIONS_OVERVIEW_PALETTE[index % SESSIONS_OVERVIEW_PALETTE.length],
            actionable: true,
          }))
          const rest = overviewData.projects.slice(8)
          if (rest.length > 0) top.push({ key: '__other__', label: translate('sessions.overview.other'), count: rest.reduce((sum, entry) => sum + entry.count, 0), color: SESSIONS_OVERVIEW_PALETTE[8], actionable: false })
          return top
        })()
        const overviewFilterKey = (segment) => segment.key === '' ? SESSIONS_NO_CWD_FILTER : segment.key
        const overviewChips = []
        if (projectFilter !== '') overviewChips.push({ kind: 'project', label: translate('sessions.overview.chipProject', { name: projectFilter === SESSIONS_NO_CWD_FILTER ? translate('sessions.projectGroup.noCwd') : projectFilter }), clear: () => setProjectFilter('') })
        if (monthFilter !== '') overviewChips.push({ kind: 'month', label: translate('sessions.overview.chipMonth', { month: monthFilter }), clear: () => setMonthFilter('') })
        const renderSessionsOverview = () => {
          if (overviewData === null) return null
          const metricLabelStyle = { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' }
          const metricValueStyle = { fontSize: '21px', overflowWrap: 'anywhere', fontWeight: 700, color: 'var(--dsw-alias-label-primary)', lineHeight: 1.3, fontVariantNumeric: 'tabular-nums' }
          const metricCardStyle = { minWidth: 0, padding: '12px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '12px', background: 'var(--dsh-svc-card-bg)', display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-start' }
          const metricNode = (testId, label, value, action, onClick) => onClick === undefined
            ? React.createElement('div', { key: testId, 'data-testid': testId, style: { ...metricCardStyle, cursor: 'default' } },
                React.createElement('span', { style: metricLabelStyle }, label),
                React.createElement('span', { style: metricValueStyle }, value))
            : React.createElement('button', { key: testId, type: 'button', 'data-testid': testId, title: action, 'aria-label': action, onClick, style: { ...metricCardStyle, cursor: 'pointer', textAlign: 'left', font: 'inherit' } },
                React.createElement('span', { style: metricLabelStyle }, label),
                React.createElement('span', { style: metricValueStyle }, value))
          const DONUT_CIRCUMFERENCE = 2 * Math.PI * 42
          const donutTotal = overviewDonutSegments.reduce((sum, segment) => sum + segment.count, 0)
          let donutOffset = 0
          const donutSegments = overviewDonutSegments.map((segment) => {
            const length = donutTotal > 0 ? (segment.count / donutTotal) * DONUT_CIRCUMFERENCE : 0
            const node = { ...segment, length, offset: donutOffset }
            donutOffset += length
            return node
          })
          // 下钻态：expandedYear 必须仍存在于当前数据（切 scope/刷新后年份可能消失，此时视为未下钻）。
          const drilledYear = expandedYear !== null && overviewData.years.some((entry) => entry.year === expandedYear) ? expandedYear : null
          const drilledMonths = drilledYear !== null ? (overviewData.years.find((entry) => entry.year === drilledYear)?.months ?? []) : []
          // 柱高同尺度归一：窗口月柱与年度柱共用一个 max（年度柱取该年最大单月，总量在计数标签/title 里），
          // 避免「年总量 ≈ 12×月量」把月柱压成矮桩。
          const barScale = drilledYear !== null
            ? drilledMonths.reduce((max, month) => Math.max(max, month.count), 0)
            : overviewData.years.reduce((max, year) => Math.max(max, year.peak), overviewData.months.reduce((max, month) => Math.max(max, month.count), 0))
          const overviewBar = (testId, label, count, peakValue, title, onClick, pressed, boldLabel) => {
            const height = barScale > 0 && peakValue > 0 ? Math.round(10 + 54 * (peakValue / barScale)) : 3
            return React.createElement('button', {
              type: 'button',
              'data-testid': testId,
              'aria-pressed': String(pressed),
              title,
              onClick,
              style: { flex: '1 1 0', minWidth: '26px', maxWidth: '64px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '3px', padding: '4px 4px 2px', border: 0, background: 'transparent', cursor: 'pointer', borderRadius: '6px', font: 'inherit' },
            },
              React.createElement('span', { style: { fontSize: '12px', color: pressed ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)', fontVariantNumeric: 'tabular-nums' } }, String(count)),
              React.createElement('span', { style: { display: 'block', width: '60%', maxWidth: '24px', height: height + 'px', borderRadius: '4px 4px 2px 2px', background: pressed ? 'var(--dsh-svc-brand)' : 'rgba(79, 140, 255, 0.45)', transition: 'height 140ms ease, background 140ms ease' } }),
              React.createElement('span', { style: { fontSize: '12px', fontWeight: boldLabel ? 650 : 400, color: pressed ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' } }, label))
          }
          const overviewTitleNode = React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: overviewOpen ? '8px' : '0' } },
            React.createElement('span', { style: { fontSize: '13px', fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, translate('sessions.overview.title')),
            overviewOpen ? React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('sessions.overview.hint')) : null,
            React.createElement('button', {
              type: 'button',
              'data-testid': 'sessions-overview-toggle',
              'aria-expanded': String(overviewOpen),
              'aria-label': translate(overviewOpen ? 'sessions.overview.hide' : 'sessions.overview.show'),
              title: translate(overviewOpen ? 'sessions.overview.hide' : 'sessions.overview.show'),
              onClick: () => setOverviewOpen(!overviewOpen),
              style: { marginLeft: 'auto', border: 0, background: 'transparent', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', cursor: 'pointer', padding: '2px 6px', borderRadius: '4px' },
            }, controlGlyph('expand', overviewOpen)))
          const metricsNode = React.createElement('div', { 'data-testid': 'sessions-metrics', style: { display: 'grid', gap: '12px', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,125px),1fr))' } },
            metricNode('sessions-overview-metric-total', translate('sessions.overview.total'), String(overviewData.total), translate('sessions.overview.actionTotal'), clearOverviewFilters),
            metricNode('sessions-overview-metric-active', translate('sessions.overview.active'), String(overviewData.live)),
            metricNode('sessions-overview-metric-archived', translate('sessions.overview.archived'), String(overviewData.archived), translate('sessions.overview.actionArchived'), () => changeFilter(filter === 'all' ? 'archived' : 'all')),
            metricNode('sessions-overview-metric-subagent', translate('sessions.overview.subagent'), String(overviewData.subagents), translate('sessions.overview.actionSubagent'), () => setSubagentOnly(!subagentOnly)),
            React.createElement('div', { key: 'bytes', 'data-testid': 'sessions-overview-metric-bytes', style: { ...metricCardStyle, cursor: 'default' } },
              React.createElement('span', { style: metricLabelStyle }, translate('sessions.overview.bytes')),
              React.createElement('span', { style: metricValueStyle }, formatBytes(overviewData.loadedBytes)),
              overviewData.missingBytes > 0 ? React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('sessions.overview.bytesPending', { count: overviewData.missingBytes })) : null))
          const chartsNode = React.createElement('div', { 'data-testid': 'sessions-charts', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,360px),1fr))', gap: '16px', marginTop: '16px' } },
            React.createElement('div', { 'data-testid': 'sessions-overview-projects', style: { flex: '1 1 260px', minWidth: 0 } },
              React.createElement('p', { style: { ...hint, margin: '0 0 6px' } }, translate('sessions.overview.projects')),
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' } },
                React.createElement('svg', { viewBox: '0 0 120 120', width: 150, height: 150, role: 'img', 'aria-label': translate('sessions.overview.projects'), 'data-testid': 'sessions-overview-donut', style: { flexShrink: 0 } },
                  React.createElement('circle', { cx: 60, cy: 60, r: 42, fill: 'none', stroke: 'var(--dsw-alias-border-l1)', strokeWidth: 16 }),
                  donutSegments.map((segment) => {
                    const filterKey = overviewFilterKey(segment)
                    const active = segment.actionable && projectFilter !== '' && projectFilter === filterKey
                    const dimmed = segment.actionable && projectFilter !== '' && !active
                    return React.createElement('circle', {
                      key: segment.key === '' ? '__nocwd__' : segment.key,
                      'data-testid': 'sessions-overview-donut-segment-' + (segment.key === '' ? 'nocwd' : segment.key === '__other__' ? 'other' : segment.key),
                      cx: 60, cy: 60, r: 42, fill: 'none',
                      stroke: segment.color,
                      strokeWidth: active ? 19 : 16,
                      strokeDasharray: Math.max(0, segment.length) + ' ' + Math.max(0, DONUT_CIRCUMFERENCE - segment.length),
                      strokeDashoffset: -segment.offset,
                      transform: 'rotate(-90 60 60)',
                      style: { cursor: segment.actionable ? 'pointer' : 'default', opacity: dimmed ? 0.42 : 1, transition: 'opacity 140ms ease, stroke-width 140ms ease' },
                      onClick: segment.actionable ? () => setProjectFilter(projectFilter === filterKey ? '' : filterKey) : undefined,
                    }, React.createElement('title', null, segment.label + ': ' + segment.count))
                  })),
                React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '140px', flex: '1 1 140px' } },
                  donutSegments.map((segment) => {
                    const filterKey = overviewFilterKey(segment)
                    const active = segment.actionable && projectFilter === filterKey
                    const legendChildren = [
                      React.createElement('span', { key: 'dot', style: { width: '9px', height: '9px', ...fullRound('50%'), background: segment.color, flexShrink: 0 } }),
                      React.createElement('span', { key: 'label', style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left' } }, segment.label),
                      React.createElement('span', { key: 'count', style: { color: 'var(--dsw-alias-label-tertiary)', fontVariantNumeric: 'tabular-nums' } }, String(segment.count)),
                    ]
                    return segment.actionable
                      ? React.createElement('button', { key: 'legend-' + (segment.key === '' ? '__nocwd__' : segment.key), type: 'button', 'data-testid': 'sessions-overview-legend-' + (segment.key === '' ? 'nocwd' : segment.key), onClick: () => setProjectFilter(active ? '' : filterKey), title: segment.label, style: { ...chipButton, display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', padding: '3px 8px', borderRadius: '6px', fontWeight: active ? 700 : 400, color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)' } }, legendChildren)
                      : React.createElement('div', { key: 'legend-' + segment.key, style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', padding: '3px 8px', borderRadius: '6px', color: 'var(--dsw-alias-label-secondary)' } }, legendChildren)
                  })))),
            React.createElement('div', { 'data-testid': 'sessions-overview-months', style: { flex: '1 1 240px', minWidth: 0 } },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', margin: '0 0 6px' } },
                React.createElement('p', { style: { ...hint, margin: 0 } }, drilledYear !== null ? translate('sessions.overview.yearTitle', { year: drilledYear }) : translate('sessions.overview.months')),
                drilledYear !== null ? React.createElement('button', { type: 'button', 'data-testid': 'sessions-overview-back', onClick: () => setExpandedYear(null), style: { ...chipButton, fontSize: '12px', padding: '1px 8px', borderRadius: '999px', color: 'var(--dsw-alias-label-secondary)' } }, translate('sessions.overview.back')) : null),
              React.createElement('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '6px', overflowX: 'auto', paddingBottom: '2px' } },
                ...(drilledYear === null ? overviewData.years.map((year) => overviewBar('sessions-overview-year-' + year.year, String(year.year), year.count, year.peak, translate('sessions.overview.expandYear', { year: year.year }) + ' · ' + year.count, () => setExpandedYear(year.year), false, true)) : []),
                ...(drilledYear !== null ? drilledMonths : overviewData.months).map((month) => {
                  const active = monthFilter === month.key
                  return overviewBar('sessions-overview-month-' + month.key, month.key, month.count, month.count, month.key + ': ' + month.count, () => setMonthFilter(active ? '' : month.key), active, false)
                }))))
          return React.createElement('div', { 'data-testid': 'sessions-overview', style: { margin: '0 0 10px', padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '10px', background: 'var(--dsh-svc-surface-bg)' } },
            overviewTitleNode,
            overviewOpen ? metricsNode : null,
            overviewOpen ? chartsNode : null,
            overviewChips.length > 0 ? React.createElement('div', { 'data-testid': 'sessions-overview-chips', style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: overviewOpen ? '8px' : '0' } },
              overviewChips.map((chip) => React.createElement('button', { key: chip.kind, type: 'button', 'data-testid': 'sessions-overview-chip-' + chip.kind, onClick: chip.clear, title: chip.label, style: { ...chipButton, display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', padding: '2px 8px', borderRadius: '999px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } },
                chip.label,
                React.createElement('span', { 'aria-hidden': true, style: { fontSize: '12px', lineHeight: 1 } }, controlGlyph('close')))),
              React.createElement('button', { type: 'button', 'data-testid': 'sessions-overview-chip-clear', onClick: clearOverviewFilters, style: { ...chipButton, fontSize: '12px', padding: '2px 8px', borderRadius: '999px', color: 'var(--dsw-alias-label-secondary)' } }, translate('sessions.overview.chipClear'))) : null)
        }

        const navSwitch = React.createElement(SvcShortcutToggle, {
          testId: 'sessions-nav-switch',
          label: translate('sessions.navToggle'),
          hint: translate('sessions.navToggleHint'),
          checked: navEnabled,
          onToggle: () => setNavEnabled(!navEnabled),
        })

        // 根节点带 testid（与 remote-quota-card / restart-card / skills-section 一致），
        // 便于真机取证与结构断言定位这一块；此前是唯一没有根 testid 的顶层页块。
        const sectionNode = React.createElement('div', { 'data-testid': 'sessions-section', style: svcCardStyle() },
          standalone === true ? null : React.createElement(SvcSectionHeader, { title: translate('sessions.title'), action: navSwitch }),
          React.createElement('div', { 'data-testid': 'sessions-toolbar', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', margin: '0 0 10px' } },
            (['all', 'archived', 'deleted']).map((key) => React.createElement('button', { key, type: 'button', 'data-testid': 'sessions-filter-' + key, 'aria-pressed': String(filter === key), className: svcButtonClass('row') + ' dshsvc-btn--segment', onClick: () => changeFilter(key) }, translate('sessions.filter.' + key))),
            React.createElement('select', { 'data-testid': 'sessions-sort', 'aria-label': translate('sessions.sort.label'), style: { ...selectStyle, marginInlineStart: 'auto' }, value: sort, onChange: (event) => setSort(event.target.value) },
              React.createElement('option', { value: 'createdDesc' }, translate('sessions.sort.createdDesc')),
              React.createElement('option', { value: 'createdAsc' }, translate('sessions.sort.createdAsc')),
              React.createElement('option', { value: 'title' }, translate('sessions.sort.title')),
              React.createElement('option', { value: 'project' }, translate('sessions.sort.project'))),
            // v0.36：切换筛选复用已取过的 scope 缓存；「刷新」才强制重拉当前 scope。
            React.createElement('button', { type: 'button', 'data-testid': 'sessions-refresh', 'data-variant': 'neutral', className: svcButtonClass('neutral', 'sm'), onClick: () => refreshList() }, translate('sessions.refresh')),
            detail === null && search.trim() === '' ? React.createElement('button', {
              type: 'button',
              'data-testid': 'sessions-batch-toggle',
              'data-variant': batchMode ? 'primary' : 'neutral',
              className: svcButtonClass(batchMode ? 'primary' : 'neutral', 'sm'),
            onClick: batchMode ? exitBatchMode : enterBatchMode,
            }, translate(batchMode ? 'sessions.batch.exit' : 'sessions.batch.enter')) : null),
          detail === null && filter !== 'deleted' && search.trim() === '' ? renderSessionsOverview() : null,
          detail === null && batchMode ? React.createElement('div', { 'data-testid': 'sessions-batch-bar', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', margin: '0 0 10px', padding: '8px 10px', border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '8px', background: 'var(--dsh-svc-surface-bg)' } },
            React.createElement('button', { type: 'button', 'data-testid': 'sessions-select-all', className: svcButtonClass('row'), disabled: visibleSelectableIds.length === 0 || batchWorking !== '' || deleting || clearing, onClick: toggleSelectAll },
              translate(allVisibleSelected ? 'sessions.batch.clearAll' : unshownSelectableCount > 0 ? 'sessions.batch.selectAllHidden' : 'sessions.batch.selectAll', { count: visibleSelectableIds.length, hidden: unshownSelectableCount })),
            // 收纳：仅在可见子代理 > 0 时出现（隐藏代替禁用，零子代理视图少一个按钮）。
            filter !== 'deleted' && visibleSubagentIds.length > 0 ? React.createElement('button', { type: 'button', 'data-testid': 'sessions-batch-select-subagents', className: svcButtonClass('row'), disabled: batchWorking !== '' || deleting || clearing, onClick: selectSubagents }, translate('sessions.batch.selectSubagents')) : null,
            React.createElement('span', { 'data-testid': 'sessions-selected-count', role: 'status', style: { fontSize: '12px', color: selectedIds.length > 0 ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)', fontWeight: selectedIds.length > 0 ? 600 : 400, marginRight: 'auto' } },
              translate(selectedUnshownCount > 0 ? 'sessions.batch.selectedHidden' : 'sessions.batch.selected', { count: selectedIds.length, hidden: selectedUnshownCount })),
            filter === 'deleted'
              ? React.createElement('button', { type: 'button', 'data-testid': 'sessions-batch-clear', className: svcButtonClass('dangerGhost', 'sm'), ...(batchClearItems.length > 0 ? { style: { fontWeight: 650, background: 'rgba(235, 71, 71, 0.08)' } } : {}), disabled: batchClearItems.length === 0 || batchWorking !== '' || deleting || clearing, onClick: () => void requestBatchClear() }, translate('sessions.batch.clear', { count: batchClearItems.length }))
              : [
                  React.createElement('button', { key: 'export', type: 'button', 'data-testid': 'sessions-batch-export', className: svcButtonClass(batchExportItems.length > 0 ? 'neutral' : 'row', 'sm'), disabled: batchExportItems.length === 0 || batchWorking !== '' || deleting || clearing, onClick: () => void runBatchExport() }, batchWorking === 'export' ? translate('sessions.status.working') : translate('sessions.batch.export', { count: batchExportItems.length })),
                  React.createElement('button', { key: 'archive', type: 'button', 'data-testid': 'sessions-batch-archive', className: svcButtonClass(batchArchiveItems.length > 0 ? 'neutral' : 'row', 'sm'), disabled: batchArchiveItems.length === 0 || batchWorking !== '' || deleting || clearing, onClick: () => void runBatchArchive() }, batchWorking === 'archive' ? translate('sessions.status.working') : translate('sessions.batch.archive', { count: batchArchiveItems.length })),
                  list?.canUnarchive !== false ? React.createElement('button', { key: 'unarchive', type: 'button', 'data-testid': 'sessions-batch-unarchive', className: svcButtonClass(batchUnarchiveItems.length > 0 ? 'neutral' : 'row', 'sm'), disabled: batchUnarchiveItems.length === 0 || batchWorking !== '' || deleting || clearing, onClick: () => void runBatchUnarchive() }, batchWorking === 'unarchive' ? translate('sessions.status.working') : translate('sessions.batch.unarchive', { count: batchUnarchiveItems.length })) : null,
                  React.createElement('button', { key: 'delete', type: 'button', 'data-testid': 'sessions-batch-delete', className: svcButtonClass('dangerGhost', 'sm'), ...(batchDeleteItems.length > 0 ? { style: { fontWeight: 650, background: 'rgba(235, 71, 71, 0.08)' } } : {}), disabled: batchDeleteItems.length === 0 || batchWorking !== '' || deleting || clearing, onClick: () => void requestBatchDelete() }, batchWorking === 'delete-plan' ? translate('sessions.status.working') : translate('sessions.batch.delete', { count: batchDeleteItems.length })),
                ]) : null,
          detail === null && filter !== 'deleted' ? React.createElement('div', { 'data-testid': 'sessions-search-row', style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap' } },
            React.createElement('div', { 'data-testid': 'sessions-search-field', style: { position: 'relative', flex: '1 1 200px', minWidth: '160px', display: 'flex', alignItems: 'center' } },
              React.createElement('span', { style: { position: 'absolute', left: '9px', display: 'flex', alignItems: 'center', pointerEvents: 'none', color: 'var(--dsw-alias-label-tertiary)' } },
                React.createElement('svg', { width: '13', height: '13', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.2', strokeLinecap: 'round', strokeLinejoin: 'round' },
                  React.createElement('circle', { cx: '11', cy: '11', r: '8' }),
                  React.createElement('line', { x1: '21', y1: '21', x2: '16.65', y2: '16.65' }))),
              React.createElement('input', {
                'data-testid': 'sessions-search-input', 'aria-label': translate('sessions.search.placeholder'),
                type: 'text',
                placeholder: translate('sessions.search.placeholder'),
                value: search,
                onChange: (event) => {
                  const next = event.target.value
                  // 同值事件不重跑 effect：此处若清空/作废会永久无结果，先按值守卫。
                  if (next === search) return
                  if (batchMode) exitBatchMode()
                  invalidateSearch(next.trim() !== '')
                  setSearch(next)
                },
                style: Object.assign({}, inputStyle, { paddingLeft: '28px', paddingRight: search !== '' ? '28px' : '10px' }),
              }),
              search !== '' ? React.createElement('button', {
                type: 'button',
                'data-testid': 'sessions-search-clear',
                title: translate('sessions.search.clear'),
                'aria-label': translate('sessions.search.clear'),
                onClick: () => { if (search === '') return; invalidateSearch(); setSearch('') },
                style: { position: 'absolute', right: '7px', width: '18px', height: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, border: 0, ...fullRound('50%'), background: 'transparent', color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px', lineHeight: 1, cursor: 'pointer' },
              }, controlGlyph('close')) : null),
            filter === 'all' ? React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: '5px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap', userSelect: 'none', cursor: 'pointer' } },
              React.createElement('input', { type: 'checkbox', 'data-testid': 'sessions-search-archived', checked: searchScopeArchived, onChange: (event) => { const next = event.target.checked; if (next === searchScopeArchived) return; invalidateSearch(search.trim() !== ''); setSearchScopeArchived(next) } }),
              translate('sessions.search.archivedOnly')) : null,
            // 仅子代理：与「仅搜归档」同款复选框（收纳：两个「仅…」限定条件归一行、同一控件语言）；
            // 正交于 scope，批量态可用且不退出批量；已删除视图整行隐藏（墓碑记录无该标志）。
            React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: '5px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap', userSelect: 'none', cursor: 'pointer' } },
              React.createElement('input', { type: 'checkbox', 'data-testid': 'sessions-filter-subagent', checked: subagentOnly, onChange: (event) => setSubagentOnly(event.target.checked) }),
              translate('sessions.filter.subagent'))) : null,
          React.createElement('span', { role: 'status', 'aria-live': 'polite', 'data-testid': 'sessions-archive-announcement', style: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' } }, archiveAnnouncement),
          archiveError !== '' ? React.createElement('p', { role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, archiveError + (list?.canUnarchive !== false ? '' : (' · ' + translate('sessions.oneWayHint')))) : null,
          refreshError !== '' ? React.createElement('p', { 'data-testid': 'sessions-refresh-stale', role: 'status', style: { ...hint, color: 'var(--dsw-alias-state-warn-primary)' } }, `${translate('sessions.refreshStale', { time: formatLocalDateTime(listUpdatedAt) || '—' })} · ${refreshError}`) : null,
          exportError !== '' ? React.createElement('p', { role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, exportError) : null,
          archiveProgress !== null ? React.createElement('p', { 'data-testid': 'sessions-archive-progress', role: 'status', 'aria-live': 'polite', style: { ...hint, color: 'var(--dsw-alias-label-secondary)' } }, translate('sessions.archive.progress', { done: archiveProgress.done, total: archiveProgress.total })) : null,
          deleteProgress !== null && deletePlan === null ? React.createElement('p', { 'data-testid': 'sessions-delete-progress', role: 'status', 'aria-live': 'polite', style: { ...hint, color: 'var(--dsw-alias-label-secondary)' } }, translate(deleteProgress.stage === 'prepare' ? 'sessions.delete.progress.prepare' : 'sessions.delete.progress.execute', { done: deleteProgress.done, total: deleteProgress.total })) : null,
          batchResult !== '' ? React.createElement('p', { 'data-testid': 'sessions-batch-result', role: 'status', style: { ...hint, color: 'var(--dsw-alias-label-secondary)' } }, batchResult) : null,
          batchError !== '' ? React.createElement('p', { 'data-testid': 'sessions-batch-error', role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, batchError) : null,
          deleteResults.length > 0 ? React.createElement('div', { 'data-testid': 'sessions-delete-results', role: 'status', 'aria-live': 'polite' },
            React.createElement('p', { 'data-testid': 'sessions-delete-results-summary', style: { ...hint, color: 'var(--dsw-alias-label-secondary)' } }, translate('sessions.delete.results.summary', { done: deleteResults.filter(item => item.ok).length, total: deleteResults.length })),
            deleteResults.filter(item => !item.ok).map(item => React.createElement('p', { key: item.id, 'data-testid': 'sessions-delete-result-' + item.id, style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, translate('sessions.delete.results.failure', { title: item.title || item.id, error: deleteItemError(item.error) })))) : null,
          // 老宿主提示：仅子代理开启但本次列表没有携带任何 subagent 标志 → 不是真的没有
          // 子代理，而是宿主半未升级；明示原因，避免「开了筛选列表空了」的困惑。
          (() => {
            const items = list !== null && Array.isArray(list.items) ? list.items : []
            const legacyHost = subagentOnly && filter !== 'deleted' && items.length > 0 && items.every((item) => item.subagent === undefined)
            return legacyHost ? React.createElement('p', { 'data-testid': 'sessions-subagent-legacy-hint', style: { ...hint, color: 'var(--dsh-svc-warning)' } }, translate('sessions.subagent.hostLegacy')) : null
          })(),
          archiveResults.length > 0 ? React.createElement('div', { 'data-testid': 'sessions-archive-results', role: 'status', 'aria-live': 'polite' },
            React.createElement('p', { style: { ...hint, color: 'var(--dsw-alias-label-secondary)' } }, translate('sessions.archive.results.summary', { done: archiveResults.filter(item => item.archived).length, total: archiveResults.length })),
            archiveResults.filter(item => !item.archived).map(item => React.createElement('p', { key: item.id, style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, translate('sessions.archive.results.failure', { title: item.title || item.id, error: archiveItemError(item.error) })))) : null,
          renderDetail() ?? renderListBody(),
          renderArchiveModal(),
          renderDeleteModal(),
          renderClearModal())
        if (standalone === true) {
          return React.createElement('div', { 'data-dshsvc-root': '', className: 'dshsvc-page' },
            React.createElement(SvcPageHeader, { title: translate('sessions.title'), secondary: navSwitch }),
            React.createElement('div', { style: SVC_TAB_PANEL_STYLE }, sectionNode))
        }
        return sectionNode
      }

      // 概览只订阅当前快照和已有排序，不获取轮询租约，不触发新 RPC。
      function OverviewQuotaSnapshot({ translate, icons, open }) {
        const [, redraw] = useState(0)
        useEffect(() => {
          const update = () => redraw(tick => tick + 1)
          const unsubscribe = quotaStore.subscribe(update)
          const unsubscribeOrder = subscribeQuotaCards(update)
          return () => { unsubscribe(); unsubscribeOrder() }
        }, [])
        const hidden = new Set(readQuotaCardHidden())
        const adapted = (quotaStore.getSnapshot().providers || []).filter(row => row.adapted === true)
        const rows = applyQuotaCardOrder(adapted, readQuotaCardOrder()).filter(row => !hidden.has(row.provider))
        return React.createElement('div', { 'data-testid': 'overview-quota-snapshot' },
          React.createElement(SvcSectionHeader, { title: translate('overview.widget.quota'), action:
            React.createElement('button', { type: 'button', className: 'dshsvc-overview-link', onClick: open, 'data-testid': 'overview-open-quota' }, translate('overview.viewLink')) }),
          !rows.length ? React.createElement('p', { style: { fontSize: '13px', color: 'var(--dsh-svc-text-muted)' } }, translate(adapted.length ? 'quota.order.allHidden' : 'overview.quota.empty')) : null,
          rows.map(row => {
            const windows = Array.isArray(row.windows) ? row.windows : []
            const primary = windows.find(w => w && (Number.isFinite(w.percent) || typeof w.text === 'string' || quotaWindowPartsText(w, translate) !== null))
            const stale = row.errorCode !== undefined || primary?.stale === true
            const value = !primary ? translate(stale ? 'quota.refresh.failed' : 'quota.empty')
              : primary.text ?? quotaWindowPartsText(primary, translate) ?? `${translate(primary.remaining ? 'quota.panel.remaining' : 'quota.panel.used')} ${quotaWindowValueText(primary)}`
            return React.createElement('div', { key: row.provider, className: 'dshsvc-overview-quota-row' },
              React.createElement('strong', null, icons ? modelIconNode(row.provider, 19, { verticalAlign: '-4px', marginRight: '7px' }, `overview-quota-icon-${row.provider}`) : null, row.displayName || row.provider),
              React.createElement('span', { style: { minWidth: 0, textAlign: 'end' } }, row.enabled === false ? translate('quota.card.paused') :
                [primary && quotaWindowDisplayLabel(primary, translate), value, primary && stale && translate('quota.window.stale'), row.refreshing && translate('quota.refreshing')].filter(Boolean).join(' · ')))
          }))
      }

      function RemoteQuotaCard({ embedded = false } = {}) {
        const translate = useTranslation()
        const { value: features } = useFeatures()
        const [quotaNav, setQuotaNav] = quotaNavToggle.useEnabled()
        const hint = { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px', lineHeight: 1.5 }
        const sectionTitle = { fontSize: '16px', fontWeight: 600, margin: '0 0 12px', color: 'var(--dsw-alias-label-primary)' }
        // 刷新反馈状态在卡片容器里按 provider 记账（每个按钮独立，共享同一份手动刷新语义）。
        const { run: runRefreshFeedback, phaseOf: refreshPhaseOf, messageOf: refreshMessageOf } = useRefreshFeedback()
        const [quota, setQuota] = useState(quotaStore.getSnapshot())
        useEffect(() => quotaStore.subscribe(() => setQuota(quotaStore.getSnapshot())), [])
        useEffect(() => {
          acquireQuotaLoop({ all: true })
          return () => releaseQuotaLoop({ all: true })
        }, [])
        // 重置卡分区的展开态（v1.9.1）：默认收起，每个账号只显示最近要到期的那张。
        // 按渠道和真实账号名定位，与圆环弹窗的展开态互不影响。
        const [expandedResetGroups, setExpandedResetGroups] = useState(new Set())
        const toggleResetGroup = (key) => setExpandedResetGroups((current) => {
          const next = new Set(current)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
        // 排序与显隐的多端同步：进入额度页时拉一次后端权威值（拉取失败下次进入重试），
        // 并订阅本地/远端变更刷新管理列表。
        useEffect(() => {
          ensureQuotaCardsSynced()
          const update = () => {
            setCardOrder(readQuotaCardOrder())
            setCardHidden(readQuotaCardHidden())
          }
          return subscribeQuotaCards(update)
        }, [])
        const [configError, setConfigError] = useState('')
        const providers = quota.providers || []
        const [cardEditor, setCardEditor] = useState(null)
        // v0.39 卡片分区（确认规格：身份 → 核心余额 → 最紧窗口 → 重置 → 折叠配置）。
        // 配置区（凭据入口/类型切换等）按卡折叠，一次只开一张。
        const [advancedOpen, setAdvancedOpen] = useState(null)
        const [quotaActionsOpen, setQuotaActionsOpen] = useState(null)
        const quotaActionsRef = useRef(null)
        useEffect(() => {
          if (quotaActionsOpen === null || typeof document === 'undefined') return undefined
          const closeOutside = (event) => {
            if (!quotaActionsRef.current?.contains(event.target)) setQuotaActionsOpen(null)
          }
          document.addEventListener('pointerdown', closeOutside, true)
          return () => document.removeEventListener('pointerdown', closeOutside, true)
        }, [quotaActionsOpen])
        const [quotaDeleteTarget, setQuotaDeleteTarget] = useState(null)
        const [quotaCardPending, setQuotaCardPending] = useState(null)
        const [quotaCardError, setQuotaCardError] = useState(null)
        const [cardDraft, setCardDraft] = useState({ accountChoice: '', manualAccount: '', date: '', time: '', label: '' })
        const [resetCardError, setResetCardError] = useState('')
        const [resetCardSaving, setResetCardSaving] = useState(false)
        const resetCardInFlight = useRef(false)
        const openCardEditor = (row) => {
          const codex = row.kind === 'cliproxy'
          const accounts = codex ? [...new Set([
            ...(row.windows ?? []).filter((window) => windowFamily(window) === 'codex').map((window) => quotaAccountName(window.label)),
            ...(row.resetCards ?? []).map((card) => quotaAccountName(card.account)),
          ].filter(Boolean))] : []
          setCardDraft({ accountChoice: '', manualAccount: '', date: localCalendarDate(new Date()), time: '', label: '' })
          setResetCardError('')
          setCardEditor({ provider: row.provider, name: row.displayName || row.provider, codex, accounts })
        }
        const closeCardEditor = () => { if (!resetCardInFlight.current) setCardEditor(null) }
        const resetAccount = cardEditor?.codex
          ? cardEditor.accounts.length === 0 || cardDraft.accountChoice === 'manual'
            ? quotaAccountName(cardDraft.manualAccount)
            : cardEditor.accounts.find((account) => `account:${account}` === cardDraft.accountChoice) ?? ''
          : ''
        const resetAccountValid = !cardEditor?.codex || (resetAccount !== '' && resetAccount.length <= 128)
        // 凭据填写窗口（v0.24）：未配置行的「填写 API 密钥」内联表单；宿主写入凭据库后立即强制
        // 重拉该 provider（清退避闸），密钥值只随保存请求发出、绝不回显。
        const [credEditor, setCredEditor] = useState(null)
        const [credDraft, setCredDraft] = useState({ name: '', value: '' })
        // 清除已存凭据的两段式确认武装态（skill 开关同款）：3 秒无第二击自动复位。
        const [credClearArmed, setCredClearArmed] = useState(false)
        useEffect(() => {
          if (!credClearArmed) return undefined
          const handle = setTimeout(() => setCredClearArmed(false), 3000)
          return () => clearTimeout(handle)
        }, [credClearArmed])
        const closeCredEditor = () => {
          setCredEditor(null)
          setCredDraft({ name: '', value: '' })
          setCredClearArmed(false)
        }
        const openCredEditor = (row) => {
          const hints = Array.isArray(row.credentialHints) ? row.credentialHints : []
          // 默认选中「已配置」的那个槽位（别名链里可能已有生效值）；全空才落回主名。
          setCredEditor({ provider: row.provider })
          setCredDraft({ name: (hints.find((hint) => hint.configured === true) ?? hints[0])?.name ?? '', value: '' })
          setCredClearArmed(false)
        }
        const credentialFailCopy = (res) => {
          const code = String(res?.error ?? '')
          const known = ['unknown-hint', 'invalid-value', 'credentials-unavailable']
          const reason = known.includes(code) ? translate(`quota.credential.${code}`) : `${code}${res?.detail ? ` (${res.detail})` : ''}`
          return translate('quota.credential.saveFailed', { error: reason })
        }
        const saveCredential = async (providerName) => {
          setConfigError('')
          try {
            const res = await rpcCall('quota-credential-set', { provider: providerName, name: credDraft.name, value: credDraft.value })
            if (res?.ok !== true) {
              setConfigError(credentialFailCopy(res))
              return
            }
            closeCredEditor()
            await refreshAfterQuotaEdit(providerName)
          } catch (_) {
            setConfigError(translate('quota.saveFailed', { error: 'network' }))
          }
        }
        const clearCredential = async (providerName, name) => {
          setConfigError('')
          try {
            const res = await rpcCall('quota-credential-unset', { provider: providerName, name })
            if (res?.ok !== true) {
              setConfigError(credentialFailCopy(res))
              return
            }
            await refreshAfterQuotaEdit(providerName)
          } catch (_) {
            setConfigError(translate('quota.saveFailed', { error: 'network' }))
          }
        }
        const saveResetCard = async () => {
          if (cardEditor === null || !resetAccountValid || resetCardInFlight.current) return
          const expiresAt = cardDraft.date === '' || cardDraft.time === '' ? cardDraft.date : `${cardDraft.date}T${cardDraft.time}`
          const expiry = resetCardExpiryMs(expiresAt)
          if (expiry !== null && expiry < Date.now()) {
            setResetCardError(translate('quota.resetCard.expiryInPast'))
            return
          }
          resetCardInFlight.current = true
          setResetCardSaving(true)
          setResetCardError('')
          try {
            const payload = { provider: cardEditor.provider }
            if (cardEditor.codex) payload.account = resetAccount
            if (expiresAt !== '') payload.expiresAt = expiresAt
            if (cardDraft.label.trim() !== '') payload.label = cardDraft.label.trim()
            const res = await rpcCall('quota-reset-card', payload)
            if (res?.ok !== true) {
              setResetCardError(res?.error === 'too-many-cards'
                ? translate('quota.resetCard.limit')
                : translate('quota.saveFailed', { error: String(res?.error ?? '') }))
              return
            }
            if (cardEditor.codex) setExpandedResetGroups((current) => new Set([...current, quotaResetGroupKey(cardEditor.provider, resetAccount)]))
            setCardEditor(null)
            // 只重读快照以显示新记录；新增重置卡不需要查询上游，暂停状态也不变。
            void fetchQuotaSnapshot({ providers: [] })
          } catch (error) {
            const detail = error instanceof Error && typeof error.message === 'string' && error.message.trim() !== '' ? error.message.trim() : 'network'
            setResetCardError(translate('quota.saveFailed', { error: detail }))
          } finally {
            resetCardInFlight.current = false
            setResetCardSaving(false)
          }
        }
        // 逐条移除：provider + 宿主下发的卡片 id 定位，不再依赖「每 provider 一张」的旧约束。
        const removeResetCard = async (providerName, cardId) => {
          setConfigError('')
          try {
            await rpcCall('quota-reset-card', { provider: providerName, remove: true, id: cardId })
            await fetchQuotaSnapshot({ scope: 'all' })
          } catch (_) {
            setConfigError(translate('quota.saveFailed', { error: 'network' }))
          }
        }
        // 手动重试/连接：确定性失败转手动模式后，这是唯一还能打上游的入口——宿主对它跳过手动模式
        // 与退避/TTL/间隔，只保留不可绕过的手动冷却（refresh-cooldown 带 nextAllowedAt）；单飞仍生效。
        // 落定接续（fetchQuotaSnapshot 的 settle 补拉）统一接管，这里不自建补拉定时器。
        const refreshProvider = async (providerName, batch = false) => {
          if (!batch) setConfigError('')
          try {
            const res = await rpcCall('quota-refresh', { provider: providerName })
            if (res?.ok !== true) {
              const code = String(res?.error ?? '')
              // 冷却不是失败，是「刚刚已连接」：给本地化文案 + 剩余等待时间，绝不显示原始码。
              if (code === 'refresh-cooldown' && typeof res?.nextAllowedAt === 'number') {
                const message = translate('quota.refresh.cooldown', { time: formatClockTime(res.nextAllowedAt) })
                if (!batch) setConfigError(message)
                return { ok: false, message }
              }
              const message = code === 'unknown-provider' ? translate('quota.unknownProvider') : code === 'not-adapted' ? translate('quota.unadapted') : code === 'quota-paused' ? translate('quota.card.paused') : translate('quota.saveFailed', { error: code })
              if (!batch) setConfigError(message)
              return { ok: false, message }
            }
            if (!batch) await fetchQuotaSnapshot({ scope: 'all' })
            return { ok: true }
          } catch (_) {
            const message = translate('quota.saveFailed', { error: 'network' })
            if (!batch) setConfigError(message)
            return { ok: false, message }
          }
        }
        const requestQuotaConfig = async (payload) => {
          setConfigError('')
          try {
            const res = await rpcCall('quota-config', payload)
            if (res?.ok !== true) {
              setConfigError(res?.error === 'unknown-provider' ? translate('quota.unknownProvider') : translate('quota.saveFailed', { error: String(res?.error ?? '') }))
              return
            }
            await fetchQuotaSnapshot({ scope: 'all' })
          } catch (_) {
            setConfigError(translate('quota.saveFailed', { error: 'network' }))
          }
        }
        const refreshAfterQuotaEdit = (provider) => providers.find((row) => row.provider === provider)?.enabled === false
          ? fetchQuotaSnapshot({ providers: [] })
          : refreshProvider(provider)
        // kind 传 null = 显式停用（宿主存 null，baseURL 可推断也不外呼）。
        const adaptProvider = (providerName, kind) => requestQuotaConfig({ provider: providerName, kind })
        // 删掉手动覆盖键，回退 baseURL 自动推断。
        const clearAdaptedKind = (providerName) => requestQuotaConfig({ provider: providerName, clear: true })
        const updateQuotaCard = async (provider, change) => {
          if (quotaCardPending !== null) return
          setQuotaCardPending(provider)
          setQuotaCardError(null)
          try {
            const res = await rpcCall('quota-config', { provider, ...change })
            if (res?.ok !== true) {
              setQuotaCardError({ provider, text: translate('quota.saveFailed', { error: String(res?.error ?? '') }) })
              return
            }
            if (change.kind === null) {
              setQuotaDeleteTarget(null)
              setAdvancedOpen((current) => current === provider ? null : current)
              if (credEditor?.provider === provider) closeCredEditor()
              if (cardEditor?.provider === provider) setCardEditor(null)
              if (realmCapDraft?.provider === provider) setRealmCapDraft(null)
            }
            await fetchQuotaSnapshot({ providers: change.enabled === true ? [provider] : [] })
          } catch (_) {
            setQuotaCardError({ provider, text: translate('quota.saveFailed', { error: 'network' }) })
          } finally { setQuotaCardPending(null) }
        }
        // 油表分母（每日模型量）在额度页配置：输入框按 M tokens 展示（用户口径「200M」），
        // 提交前乘 1e6 换成绝对值——宿主侧只认 tokens，不认单位字符串。
        const [realmCapDraft, setRealmCapDraft] = useState(null)
        const [realmCapSaving, setRealmCapSaving] = useState(false)
        const openRealmCapEditor = (row) => {
          const caps = row?.realmCaps !== null && typeof row?.realmCaps === 'object' ? row.realmCaps : {}
          const values = {}
          for (const [realm, value] of Object.entries(caps)) {
            const millions = Number(value) / 1e6
            values[realm] = Number.isFinite(millions) && millions > 0 ? String(Math.round(millions * 100) / 100) : ''
          }
          setRealmCapDraft({ provider: row.provider, values })
          setConfigError('')
        }
        const realmCapPayload = () => {
          const caps = {}
          for (const [realm, text] of Object.entries(realmCapDraft?.values ?? {})) {
            const millions = Number(String(text).trim())
            if (!Number.isFinite(millions) || millions <= 0) continue
            caps[realm] = Math.round(millions * 1e6)
          }
          return caps
        }
        const saveRealmCaps = async () => {
          if (realmCapDraft === null) return
          const providerName = realmCapDraft.provider
          const caps = realmCapPayload()
          if (Object.keys(caps).length === 0) {
            setConfigError(translate('quota.realmCap.invalid'))
            return
          }
          setRealmCapSaving(true)
          setConfigError('')
          try {
            const res = await rpcCall('quota-realm-caps', { provider: providerName, caps })
            if (res?.ok !== true) {
              setConfigError(translate('quota.saveFailed', { error: String(res?.error ?? '') }))
              return
            }
            setRealmCapDraft(null)
            // 分母变了：宿主节流里缓存的是旧口径窗口，必须再打一次上游才会按新分母归一。
            await refreshAfterQuotaEdit(providerName)
          } catch (_) {
            setConfigError(translate('quota.saveFailed', { error: 'network' }))
          } finally {
            setRealmCapSaving(false)
          }
        }
        const resetRealmCaps = async (providerName) => {
          setConfigError('')
          try {
            const res = await rpcCall('quota-realm-caps', { provider: providerName, clear: true })
            if (res?.ok !== true) {
              setConfigError(translate('quota.saveFailed', { error: String(res?.error ?? '') }))
              return
            }
            setRealmCapDraft(null)
            await refreshAfterQuotaEdit(providerName)
          } catch (_) {
            setConfigError(translate('quota.saveFailed', { error: 'network' }))
          }
        }
        // 卡片排序与显隐：localStorage 名单驱动展示序，后端统一配置多端同步；
        // 新供应商自然排末尾。管理界面照搬「设置栏标签」的列表形态（拖拽 + ↑↓ + 显隐开关）。
        const [cardOrder, setCardOrder] = useState(readQuotaCardOrder())
        const [cardHidden, setCardHidden] = useState(readQuotaCardHidden())
        // 面板开合：平时不显示管理列表，点「调整排序」才展开，避免常驻占位。
        const [reorderMode, setReorderMode] = useState(false)
        const [cardsSavedTip, setCardsSavedTip] = useState(false)
        const [cardDragIndex, setCardDragIndex] = useState(null)
        const cardsSavedTipTimer = useRef(null)
        useEffect(() => () => {
          if (cardsSavedTipTimer.current !== null) cardsSavedTipTimer.current()
          cardsSavedTipTimer.current = null
        }, [])
        // 已适配的暂停卡仍保留；未适配或已删除的卡收进底部「手动适配」行。
        const adaptedRows = applyQuotaCardOrder(providers.filter((row) => row.adapted === true), cardOrder)
        const hiddenCardSet = new Set(cardHidden)
        const visibleCardRows = adaptedRows.filter((row) => !hiddenCardSet.has(row.provider))
        // 仅用户点击触发。复用单渠道防重入与冷却，全部受理后只补读一次快照。
        const batchId = 'quota-batch'
        const batchPhase = refreshPhaseOf(batchId)
        const refreshable = visibleCardRows.filter(row => row.enabled !== false && !row.refreshing && refreshPhaseOf(`quota-refresh-${row.provider}`) !== 'spinning')
        const refreshVisible = () => runRefreshFeedback(batchId, async () => {
          setConfigError('')
          const results = await Promise.all(refreshable.map(row => runRefreshFeedback(`quota-refresh-${row.provider}`,
            () => refreshProvider(row.provider, true), { failureMessage: translate('quota.refresh.failed') })))
          const failed = refreshable.filter((_, i) => !results[i])
          if (results.some(Boolean) && !await fetchQuotaSnapshot({ scope: 'all' })) return { ok: false, message: translate('quota.refresh.failed') }
          return failed.length ? { ok: false, message: translate('quota.refreshAllFailed', { names: failed.map(row => row.displayName || row.provider).join(', ') }) } : { ok: true }
        }, { disabled: !refreshable.length || quotaCardPending !== null })
        const candidateRows = providers.filter((row) => row.adapted !== true)
        const quotaSelectStyle = { fontSize: '12px', padding: '3px 6px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)' }
        const showCardsSavedTip = () => {
          setCardsSavedTip(true)
          if (cardsSavedTipTimer.current !== null) cardsSavedTipTimer.current()
          cardsSavedTipTimer.current = serviceTimer.timeout(() => {
            cardsSavedTipTimer.current = null
            setCardsSavedTip(false)
          }, 2000)
        }
        const commitCards = (order, hidden) => {
          setCardOrder(order)
          setCardHidden(hidden)
          commitQuotaCards(order, hidden)
        }
        // 管理列表的展示项：记忆序在前，快照里新出现的按快照相对顺序追加在后。
        const managedCardItems = applyQuotaCardOrder(adaptedRows, cardOrder).map((row) => ({ id: row.provider, label: row.displayName || row.provider }))
        // ↑↓ 换位：以当前管理列表交换相邻项并整体落盘（新见过的供应商一并入册）。
        const moveQuotaCard = (providerName, delta) => {
          const names = managedCardItems.map((item) => item.id)
          const from = names.indexOf(providerName)
          const to = from + delta
          if (from < 0 || to < 0 || to >= names.length || from === to) return
          names.splice(to, 0, names.splice(from, 1)[0])
          commitCards(names, cardHidden)
        }
        const toggleCardVisible = (providerName) => {
          const next = new Set(cardHidden)
          if (next.has(providerName)) next.delete(providerName)
          else next.add(providerName)
          commitCards(managedCardItems.map((item) => item.id), Array.from(next))
        }
        const saveCardsConfig = () => {
          commitCards(managedCardItems.map((item) => item.id), cardHidden)
          showCardsSavedTip()
        }
        const resetCardsConfig = () => {
          setCardOrder([])
          setCardHidden([])
          resetQuotaCards()
          showCardsSavedTip()
        }

        // 手动适配行（未适配/已停用的候选供应商）的选择状态；拆成两个独立 state 避免对象草稿接力更新。
        const [addProvider, setAddProvider] = useState('')
        const [addKind, setAddKind] = useState('')
        const resetInputStyle = { ...quotaSelectStyle, width: '100%', minWidth: 0, boxSizing: 'border-box' }
        const resetField = (label, control) => React.createElement('label', {
          style: { display: 'grid', gap: '4px', minWidth: 0, fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
        }, translate(`quota.resetCard.${label}`), control)
        const resetChange = (key) => (event) => {
          const value = event.target.value
          setCardDraft((draft) => ({ ...draft, [key]: value }))
        }
        const resetInput = (key, label, type, props = {}) => resetField(label, React.createElement('input', {
          type, 'data-testid': `quota-reset-input-${key}`, value: cardDraft[key], onChange: resetChange(key),
          style: resetInputStyle, disabled: resetCardSaving, ...props,
        }))
        // 顶层页块用工厂级 `svcCardStyle()`（同为设置页左列快捷入口的 `RestartSection` 一致）：
        // 上内边距让标题贴住 tab-panel 内容顶，页内首块不再各自写 marginTop。
        // 注意 `RemoteQuotaCard` 还被设置页左列快捷入口直接复用（`renderContent` 原样挂进
        // `settings.section` 槽位、外层无包裹），`card` 的 padding/margin 在两个场景下都成立。
        return React.createElement('div', { 'data-testid': 'remote-quota-card', style: svcCardStyle() },
          embedded === true
            ? null
            : React.createElement(SvcSectionHeader, {
                title: translate('quota.cardTitle'),
                action: React.createElement(SvcShortcutToggle, {
                  testId: 'quota-nav-switch',
                  label: translate('quota.navToggle'),
                  hint: translate('quota.navToggleHint'),
                  checked: quotaNav,
                  onToggle: () => setQuotaNav(!quotaNav),
                }),
              }),
          configError !== '' ? React.createElement('p', { 'data-testid': 'quota-config-error', style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-error-primary)' }) }, configError) : null,
          React.createElement('div', { 'data-testid': 'quota-surface-region', style: { background: 'transparent', padding: 0 } },
            // 「调整排序」开关（形状照搬设置栏标签管理页：展开列表 + 拖拽/↑↓/显隐 + 恢复默认/保存）。
            ...(adaptedRows.length >= 2
              ? [React.createElement('div', { key: 'quota-reorder-row', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', justifyContent: 'flex-end', margin: '0 0 14px' } },
                batchPhase === 'error' ? React.createElement('span', { role: 'alert', style: { color: 'var(--dsh-svc-danger)', overflowWrap: 'anywhere' } }, refreshMessageOf(batchId)) : null,
                React.createElement('button', {
                  type: 'button', 'data-testid': 'quota-refresh-visible', title: translate('quota.refreshAllHint'),
                  className: svcButtonClass('brandGhost', 'sm'), disabled: !refreshable.length || quotaCardPending !== null || batchPhase === 'spinning',
                  onClick: refreshVisible,
                }, translate(batchPhase === 'spinning' ? 'quota.refreshing' : batchPhase === 'success' ? 'quota.refreshRequested' : 'quota.refreshAll')),
                React.createElement('button', {
                  type: 'button',
                  'data-testid': 'quota-reorder-toggle',
                  'aria-expanded': String(reorderMode),
                  title: translate('quota.reorder'),
                  onClick: () => setReorderMode(!reorderMode),
                  className: svcButtonClass(reorderMode ? 'brandGhost' : 'ghost', 'sm'),
                }, translate('quota.reorder')))]
            : []),
          reorderMode && adaptedRows.length >= 2
            ? React.createElement('div', {
                'data-testid': 'quota-card-order-panel',
                style: { display: 'flex', flexDirection: 'column', gap: '10px', margin: '0 0 12px', padding: '10px 12px 12px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsh-svc-raised-bg)' },
              },
              React.createElement('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' } },
                React.createElement('div', { style: { minWidth: 0, flex: '1 1 240px' } },
                  React.createElement('div', { 'data-testid': 'quota-card-order-title', style: { fontSize: '13px', fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, translate('quota.order.title')),
                  React.createElement('div', { style: { marginTop: '3px', fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)' } }, translate('quota.order.hint'))),
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                  cardsSavedTip ? React.createElement('span', {
                    'data-testid': 'quota-card-order-saved',
                    style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
                  }, '✓ ' + translate('config.navOrder.saved')) : null,
                  React.createElement('button', {
                    type: 'button',
                    'data-testid': 'quota-card-order-reset',
                    onClick: resetCardsConfig,
                    className: svcButtonClass('ghost'),
                  }, translate('config.navOrder.reset')),
                  React.createElement('button', {
                    type: 'button',
                    'data-testid': 'quota-card-order-save',
                    onClick: saveCardsConfig,
                    className: svcButtonClass('primary'),
                  }, translate('config.navOrder.save')))),
              React.createElement('div', {
                'data-testid': 'quota-card-order-list',
                style: { display: 'flex', flexDirection: 'column', gap: '8px' },
              }, managedCardItems.map((item, index) => {
                const isVisible = !hiddenCardSet.has(item.id)
                const isDragging = cardDragIndex === index
                return React.createElement('div', {
                  key: item.id,
                  'data-testid': 'quota-card-order-item-' + item.id,
                  draggable: true,
                  onDragStart: (e) => {
                    try {
                      e.dataTransfer.setData('text/plain', String(index))
                      e.dataTransfer.effectAllowed = 'move'
                    } catch (_) {}
                    setCardDragIndex(index)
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
                      const names = managedCardItems.map((entry) => entry.id)
                      const [moved] = names.splice(from, 1)
                      names.splice(index, 0, moved)
                      commitCards(names, cardHidden)
                    }
                    setCardDragIndex(null)
                  },
                  onDragEnd: () => setCardDragIndex(null),
                  style: {
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px',
                    padding: '7px 10px', borderRadius: 'var(--dsh-svc-radius-control, 8px)',
                    border: '1px solid ' + (isDragging ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'),
                    background: isDragging ? 'var(--dsw-alias-interactive-bg-hover)' : 'var(--dsh-svc-card-bg)',
                    opacity: isVisible ? 1 : 0.5,
                    transition: 'border-color 120ms, background 120ms, opacity 120ms',
                    cursor: 'grab', userSelect: 'none',
                  },
                },
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 } },
                  React.createElement('span', { style: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '13px', letterSpacing: '-1px' }, 'aria-hidden': 'true' }, '⋮⋮'),
                  React.createElement('span', { style: { fontSize: '13px', fontWeight: 550, color: 'var(--dsw-alias-label-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, item.label)),
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 } },
                  React.createElement('button', {
                    type: 'button',
                    'data-testid': 'quota-card-order-up-' + item.id,
                    'aria-label': (item.label || item.id) + ' · ' + translate('config.navOrder.moveUp'),
                    title: translate('config.navOrder.moveUp'),
                    disabled: index === 0,
                    onClick: (e) => { e.stopPropagation(); moveQuotaCard(item.id, -1) },
                    style: {
                      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                      width: '24px', height: '24px', padding: 0, borderRadius: '6px',
                      border: '1px solid var(--dsw-alias-border-l2)',
                      background: 'var(--dsw-alias-bg-layer-2)',
                      color: index === 0 ? 'var(--dsw-alias-label-tertiary)' : 'var(--dsw-alias-label-primary)',
                      cursor: index === 0 ? 'default' : 'pointer',
                      opacity: index === 0 ? 0.35 : 1, fontSize: '12px', lineHeight: '24px',
                    },
                  }, '↑'),
                  React.createElement('button', {
                    type: 'button',
                    'data-testid': 'quota-card-order-down-' + item.id,
                    'aria-label': (item.label || item.id) + ' · ' + translate('config.navOrder.moveDown'),
                    title: translate('config.navOrder.moveDown'),
                    disabled: index === managedCardItems.length - 1,
                    onClick: (e) => { e.stopPropagation(); moveQuotaCard(item.id, 1) },
                    style: {
                      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                      width: '24px', height: '24px', padding: 0, borderRadius: '6px',
                      border: '1px solid var(--dsw-alias-border-l2)',
                      background: 'var(--dsw-alias-bg-layer-2)',
                      color: index === managedCardItems.length - 1 ? 'var(--dsw-alias-label-tertiary)' : 'var(--dsw-alias-label-primary)',
                      cursor: index === managedCardItems.length - 1 ? 'default' : 'pointer',
                      opacity: index === managedCardItems.length - 1 ? 0.35 : 1, fontSize: '12px', lineHeight: '24px',
                    },
                  }, '↓'),
                  React.createElement(SvcSwitch, {
                    testId: 'quota-card-order-toggle-' + item.id,
                    checked: isVisible,
                    ariaLabel: translate(isVisible ? 'config.navOrder.visible' : 'config.navOrder.hidden'),
                    title: translate(isVisible ? 'config.navOrder.visible' : 'config.navOrder.hidden'),
                    onClick: (e) => { e.stopPropagation(); toggleCardVisible(item.id) },
                  })))
              })))
            : null,
          adaptedRows.length === 0
            ? React.createElement('p', { style: hint }, translate('quota.noAdapted'))
            : visibleCardRows.length === 0
              ? React.createElement('p', { 'data-testid': 'quota-cards-all-hidden', style: hint }, translate('quota.order.allHidden'))
              : React.createElement('div', { 'data-testid': 'quota-card-list', className: 'dshsvc-quota-grid' },
                visibleCardRows.map((row, index) => {
                   const nameNode = React.createElement('span', { style: { fontWeight: 650, fontSize: '16px', minWidth: 0, overflowWrap: 'anywhere' } },
                    // 渠道名前的厂家小图标：与对话框同源解析（mono mask / 彩色 background），
                    // 未命中渠道返回 null 不渲染、不占位；inline-block 参与行内排版，长名照常折行。
                    // 与对话框同受 modelProviderIcons 开关管辖（关闭即全量摘除，卡片不留半截装饰）。
                    features.modelProviderIcons === false
                      ? null
                      : modelIconNode(row.provider, 20, { verticalAlign: '-4px', marginRight: '8px' }, `quota-provider-icon-${row.provider}`),
                    // 官网用量页链接（用户点名）：宿主按 kind 下发 usageUrl 时，展示名本身即外链。
                    typeof row.usageUrl === 'string' && row.usageUrl !== ''
                      ? React.createElement('a', {
                          'data-testid': `quota-usage-link-${row.provider}`,
                          href: row.usageUrl,
                          target: '_blank',
                          rel: 'noreferrer',
                          title: translate('quota.usageLink'),
                          style: { color: 'var(--dsw-alias-brand-primary)' },
                        }, row.displayName || row.provider)
                      : (row.displayName || row.provider),
                    row.kindSource === 'auto'
                      ? React.createElement('span', {
                          'data-testid': `quota-auto-tag-${row.provider}`,
                          style: svcBadgeStyle('neutral', { marginLeft: '6px', verticalAlign: 'middle' }),
                        }, translate('quota.kindAuto'))
                      : null)
                  const windows = Array.isArray(row.windows) ? row.windows : []
                  const isAdvanced = advancedOpen === row.provider
                  // 账号 slug（CLIProxyAPI codex 账号块的 testid 后缀）：纯展示用稳定键，与宿主侧同规则。
                  const accountSlugOf = (account, index) => String(account).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || `acct-${index}`
                  // 每个窗口三段式：标签+百分比 / 进度条 / 重置单独一行；文本窗口（余额）只有一行（renderQuotaWindowRow 统一渲染）。
                  const windowBlocks = windows.map((window) => renderQuotaWindowRow(window, translate, row.provider, true))
                                    // 手录重置卡（v0.19 过渡方案；v0.20 免次数、可多条）：每条一行，
                  // 行首卡片图标 + 标题/到期两段；「移除」只在展开「配置」区后出现（平时不挂删除钮）。
                  // 账号级（v1.9.1）：CLIProxyAPI 一行多账号，card.account 标明归属；缺省 = provider 级。
                  const resetCardsAll = Array.isArray(row.resetCards) ? row.resetCards : []
                  const providerLevelResetCards = resetCardsAll.filter((card) => quotaAccountName(card.account) === '')
                  // 仅合并同一归属下的展示项。进入配置后恢复逐卡操作，保留原始 id。
                  const resetBatches = (cards) => {
                    const batches = new Map()
                    cards.forEach((card, index) => {
                      const key = isAdvanced ? index : JSON.stringify([card.label || '', card.expiresAt || ''])
                      const batch = batches.get(key)
                      if (batch) batch.count++
                      else batches.set(key, { card, index, count: 1 })
                    })
                    return [...batches.values()]
                  }
                  const renderResetCards = (batches, showOwner = false) => batches.length === 0 ? null : React.createElement('div', {
                    key: 'reset-cards', style: { display: 'flex', flexWrap: 'wrap', gap: '6px', minWidth: 0 },
                  }, batches.map(({ card, index: cardIndex, count }) => {
                    const content = resetCardContent(card, translate)
                    const cardId = typeof card.id === 'string' && card.id !== '' ? card.id : `idx-${cardIndex}`
                    const accountSuffix = (showOwner || isAdvanced) && card.account ? ` · ${card.account}` : ''
                    return React.createElement('div', {
                      key: cardId,
                      'data-testid': `quota-reset-card-${row.provider}-${cardId}`,
                      title: card.account || undefined,
                      style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box', padding: '4px 8px', borderRadius: '7px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-2)', fontSize: '11px', lineHeight: '16px', color: content.textColor },
                    },
                    // 行首卡片图标：与「刷新」同为 12px stroke 线性图标；染色成绿色（类别锚点，
                    // 见 `resetCardContent`），过期时转警示色，与文字颜色解耦。
                    React.createElement('svg', { width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: content.iconColor, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, style: { flexShrink: 0 } },
                      React.createElement('rect', { x: 2, y: 5, width: 20, height: 14, rx: 2 }),
                      React.createElement('line', { x1: 2, y1: 10, x2: 22, y2: 10 })),
                    React.createElement('span', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 8px', minWidth: 0, overflowWrap: 'anywhere' } },
                      React.createElement('span', { style: { fontWeight: 600, color: content.expired ? 'inherit' : 'var(--dsw-alias-label-primary)' } }, `${content.title}${count > 1 ? ` ×${count}` : ''}${accountSuffix}`),
                      content.expiry !== '' ? React.createElement('span', { style: { fontVariantNumeric: 'tabular-nums' } }, content.expiry) : null),
                    // 移除钮只在「配置」展开时渲染：平时卡片行是纯展示，避免常驻破坏性按钮。
                    isAdvanced
                      ? React.createElement('button', {
                          type: 'button',
                          'data-testid': `quota-remove-${row.provider}-${cardId}`,
                          onClick: () => removeResetCard(row.provider, cardId),
                          className: svcButtonClass('dangerGhost', 'xs'),
                          style: { flexShrink: 0, whiteSpace: 'nowrap' },
                        }, translate('quota.resetCard.remove'))
                      : null)
                  }))
                  const resetCardNodes = renderResetCards(resetBatches(orderResetCardsByNearest(providerLevelResetCards)))
                  // 账号级卡按账号归集：账号块的成员是「窗口里的账号」∪「已有卡的账号」——
                  // 只看窗口会让刚保存（行回到 refreshing、暂无窗口）或查询失败的账号卡无处可挂，
                  // 表现为「添加成功但卡片不显示」。
                  const accountCardsByKey = new Map()
                  for (const card of resetCardsAll) {
                    const account = quotaAccountName(card.account)
                    if (account === '') continue
                    if (!accountCardsByKey.has(account)) accountCardsByKey.set(account, [])
                    accountCardsByKey.get(account).push(card)
                  }
                  const accountCardKeys = [...accountCardsByKey.keys()]
                  // 账号块里的重置卡：**默认只显示最近要到期的那张**，其余折叠在「另有 N 张」后面
                  // （与圆环弹窗同款规则，避免多账号下每张卡的旧卡铺满页面）。
                  const accountResetCardNodes = (account, slug, showOwner) => {
                    const cards = orderResetCardsByNearest(accountCardsByKey.get(account) ?? [])
                    const key = quotaResetGroupKey(row.provider, account)
                    const expanded = expandedResetGroups.has(key)
                    const batches = resetBatches(cards)
                    const shown = expanded || isAdvanced ? batches : batches.slice(0, 1)
                    const hidden = cards.length - shown.reduce((sum, batch) => sum + batch.count, 0)
                    return [
                      renderResetCards(shown, showOwner),
                      hidden > 0
                        ? React.createElement('button', {
                            key: 'reset-more',
                            type: 'button',
                            'data-testid': `quota-reset-more-${row.provider}-${slug}`,
                            onClick: () => toggleResetGroup(key),
                            style: { alignSelf: 'flex-start', fontSize: '11px', color: 'var(--dsw-alias-brand-primary)', background: 'transparent', border: 'none', cursor: 'pointer', padding: '0 2px', textDecoration: 'underline' },
                          }, translate('quota.resetCard.more', { count: hidden }))
                        : null,
                      !isAdvanced && expanded && batches.length > 1
                        ? React.createElement('button', {
                            key: 'reset-less',
                            type: 'button',
                            'data-testid': `quota-reset-less-${row.provider}-${slug}`,
                            onClick: () => toggleResetGroup(key),
                            style: { alignSelf: 'flex-start', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', background: 'transparent', border: 'none', cursor: 'pointer', padding: '0 2px', textDecoration: 'underline' },
                          }, translate('quota.resetCard.less'))
                        : null,
                    ]
                  }
                  // 单个账号块的渲染：窗口行（可空）→ 该账号的重置卡。
                  const renderAccountBlock = (account, slug, windowNodes) => React.createElement('div', {
                    key: account,
                    'data-testid': `quota-cpa-account-${row.provider}-${slug}`,
                    style: { display: 'flex', flexDirection: 'column', gap: '10px' },
                  },
                  windowNodes.length > 0
                    ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } }, windowNodes)
                    : null,
                  ...accountResetCardNodes(account, slug, windowNodes.length === 0))
                  const inputStyle = { fontSize: '12px', padding: '3px 6px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)', width: '130px' }

                  let body
                  // 无窗口可渲染时的兜底：账号级卡不能因为没有窗口就消失（刚保存的行会短暂处于
                  // refreshing/无窗口状态；查询失败的行也拿不到窗口）。有账号卡则先渲染它们的块。
                  const accountOnlyBody = () => {
                    if (accountCardKeys.length === 0) return null
                    return React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                      accountCardKeys.map((account, accountIndex) => renderAccountBlock(account, accountSlugOf(account, accountIndex), [])))
                  }
                  if (row.refreshing === true && windows.length === 0) {
                    body = React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                      React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('quota.refreshing')),
                      accountOnlyBody())
                  } else if (row.errorCode !== undefined && windows.length === 0) {
                    body = React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                      React.createElement('span', { 'data-testid': `quota-error-${row.provider}`, style: { fontSize: '12px', color: 'var(--dsw-alias-state-error-primary)' } },
                        quotaErrorLine(row, translate)),
                      accountOnlyBody())
                  } else if (windows.length > 0) {
                    // CLIProxyAPI 的 Codex 分区按账号切块；已有卡但没有窗口的账号也要成块。
                    const accountBlockFor = (group) => {
                      const byAccount = []
                      const indexByAccount = new Map()
                      for (const window of group.windows) {
                        const account = quotaAccountName(window.label)
                        let slot = indexByAccount.get(account)
                        if (slot === undefined) {
                          slot = byAccount.length
                          indexByAccount.set(account, slot)
                          byAccount.push({ account, windows: [] })
                        }
                        byAccount[slot].windows.push(window)
                      }
                      // 有卡无窗口的账号补在窗口账号之后（保持窗口序在前）。
                      for (const account of accountCardKeys) {
                        if (indexByAccount.has(account)) continue
                        indexByAccount.set(account, byAccount.length)
                        byAccount.push({ account, windows: [] })
                      }
                      return byAccount.map((entry, accountIndex) => renderAccountBlock(
                        entry.account,
                        accountSlugOf(entry.account, accountIndex),
                        entry.windows.map((window) => renderQuotaWindowRow(window, translate, row.provider, true)),
                      ))
                    }
                    const cpaGroups = row.kind === 'cliproxy' ? groupWindowsByFamily(windows) : null
                    if (cpaGroups && accountCardKeys.length > 0 && !cpaGroups.some(({ family }) => family === 'codex')) {
                      cpaGroups.push({ family: 'codex', windows: [] })
                    }
                    if (cpaGroups && cpaGroups.length > 0) {
                      body = React.createElement('div', {
                        'data-testid': `quota-card-families-${row.provider}`,
                        style: { display: 'flex', flexDirection: 'column', gap: '10px' },
                      },
                        cpaGroups.map((group, groupIndex) => React.createElement('div', {
                          key: `family-${group.family}`,
                          'data-testid': `quota-card-family-${row.provider}-${group.family}`,
                          style: {
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '10px',
                            marginTop: groupIndex === 0 ? '0' : '4px',
                            paddingTop: groupIndex === 0 ? '0' : '10px',
                            borderTop: groupIndex === 0 ? 'none' : '1px solid var(--dsw-alias-border-l1)',
                          },
                        },
                          React.createElement('div', {
                            'data-testid': `quota-card-family-title-${row.provider}-${group.family}`,
                            style: {
                              fontSize: '12px',
                              fontWeight: 600,
                              color: 'var(--dsw-alias-label-primary)',
                            },
                          }, translate('quota.family.' + group.family)),
                          // codex：按账号切块（含账号级重置卡）；其余家族：原样窗口列表。
                          group.family === 'codex'
                            ? React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } }, accountBlockFor(group))
                            : React.createElement('div', {
                                style: { display: 'flex', flexDirection: 'column', gap: '14px' },
                              },
                                group.windows.map((window) => renderQuotaWindowRow(window, translate, row.provider, true))
                              )
                        ))
                      )
                    } else {
                      // 窗口块之间的留白由列容器统一控制（14px），进度条吃满整行宽度。
                      body = React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } }, windowBlocks)
                    }
                  } else {
                    body = React.createElement(React.Fragment, null,
                      React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('quota.empty')),
                      accountOnlyBody())
                  }
                  // 峰谷提示块（deepseek / zai-coding-cn，时段表见 QUOTA_PEAK_SCHEDULES）：
                  // 状态徽标 + 换挡倒计时 + 两段色带 + 规则说明行。
                  const peakSchedule = quotaPeakScheduleFor(row, windows)
                  const peakTimeline = peakSchedule !== null
                    ? React.createElement(QuotaPeakTimeline, { key: 'peak-timeline', showCaption: true, schedule: peakSchedule })
                    : null
                   const enabled = row.enabled !== false
                   const actionsOpen = quotaActionsOpen === row.provider
                   const fetchedAt = typeof row.fetchedAt === 'number' && Number.isFinite(row.fetchedAt) ? row.fetchedAt : null
                   const updatedText = fetchedAt !== null ? formatLocalDateTime(fetchedAt) : ''
                   const refreshAction = row.manualOnly === true ? translate('quota.refresh.manual') : translate('quota.refresh')
                   const refreshTitleText = updatedText !== '' ? `${refreshAction} · ${translate('quota.updated', { time: updatedText })}` : refreshAction
                   const refreshId = `quota-refresh-${row.provider}`
                   const refreshDisabled = !enabled || quotaCardPending === row.provider || batchPhase === 'spinning'
                   const staleWindows = windows.some((window) => window && window.stale === true)
                   const persistentTime = row.errorCode !== undefined || staleWindows
                   return React.createElement('div', { key: row.provider, 'data-quota-card': '', 'data-quota-expanded': String(isAdvanced), 'data-testid': `quota-provider-card-${row.provider}`, style: { display: 'flex', flexDirection: 'column', gap: '14px', padding: '16px', borderRadius: 'var(--dsh-svc-radius-card)', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-raised-bg)' } },
                     React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' } },
                      nameNode,
                       React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '5px', flexShrink: 0 } },
                        // 排序与显隐统一收进上方管理面板（形状照搬设置栏标签页），
                        // 卡片头部不再常驻 ↑↓，避免「平时就挂着小钮」。
                        // 手动刷新：与概览共用 15px 单色图标与 28/36px 热区；在途旋转，
                        // 成功对勾约 1 秒，失败保留警示与原因；完整更新时间在提示里。
                        refreshButtonNode({
                          testId: refreshId,
                          title: refreshTitleText,
                          ariaLabel: refreshAction,
                          busy: row.refreshing === true,
                          disabled: refreshDisabled,
                          phase: refreshPhaseOf(refreshId),
                          failureMessage: refreshMessageOf(refreshId) || translate('quota.refresh.failed'),
                          translate,
                          onClick: () => {
                            void runRefreshFeedback(refreshId, () => refreshProvider(row.provider), {
                              busy: row.refreshing === true,
                              disabled: refreshDisabled,
                              failureMessage: translate('quota.refresh.failed'),
                            })
                          },
                        }),
                         React.createElement(SvcSwitch, {
                           testId: `quota-enabled-${row.provider}`, checked: enabled, disabled: quotaCardPending !== null,
                           ariaLabel: `${translate('quota.card.queryEnabled')} · ${row.displayName || row.provider}`,
                           title: translate(enabled ? 'quota.card.pause' : 'quota.card.resume'),
                           onClick: () => updateQuotaCard(row.provider, { enabled: !enabled }),
                         }),
                         React.createElement('div', {
                           ref: actionsOpen ? quotaActionsRef : undefined,
                           style: { position: 'relative' },
                           onBlur: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setQuotaActionsOpen(null) },
                           onKeyDown: (event) => {
                             if (!actionsOpen || event.key !== 'Escape') return
                             event.stopPropagation(); setQuotaActionsOpen(null)
                             event.currentTarget.querySelector('button')?.focus()
                           },
                         }, React.createElement('button', {
                           type: 'button', 'data-quota-card-menu': '', 'data-testid': `quota-actions-${row.provider}`, 'aria-expanded': actionsOpen,
                           'aria-label': `${translate('quota.card.actions')} · ${row.displayName || row.provider}`,
                           title: translate('quota.card.actions'), className: svcButtonClass('ghost', 'xs'), style: { minWidth: '24px', minHeight: '24px', border: 'none', color: 'var(--dsw-alias-label-secondary)' },
                           onClick: () => setQuotaActionsOpen(actionsOpen ? null : row.provider),
                         }, React.createElement('span', { style: { fontSize: '16px', lineHeight: 1 }, 'aria-hidden': true }, '⋯')), actionsOpen ? React.createElement('div', {
                           role: 'group', 'aria-label': translate('quota.card.actions'),
                           style: { position: 'absolute', top: 'calc(100% + 4px)', insetInlineEnd: 0, zIndex: 2, minWidth: '110px', display: 'grid', padding: '4px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-overlay)', boxShadow: '0 6px 18px var(--dsw-alias-bg-mask-drop)' },
                         }, React.createElement('button', {
                           type: 'button', 'data-testid': `quota-advanced-toggle-${row.provider}`, 'aria-expanded': isAdvanced,
                           className: svcButtonClass('ghost', 'xs'), style: { minHeight: '24px', whiteSpace: 'nowrap', borderColor: 'transparent' }, onClick: (event) => {
                             const trigger = event?.currentTarget?.parentElement?.previousElementSibling
                             setAdvancedOpen(isAdvanced ? null : row.provider); setQuotaActionsOpen(null)
                             if (isAdvanced) trigger?.focus()
                             else if (trigger) Promise.resolve().then(() => {
                               const config = trigger.closest('[data-quota-card]')?.querySelector('[data-quota-config-close]')
                               config?.focus()
                             })
                           },
                          }, translate(isAdvanced ? 'quota.card.closeConfig' : 'quota.advanced')),
                          row.kind === 'zai-coding-cn' || row.kind === 'cliproxy' ? React.createElement('button', {
                            type: 'button', 'data-testid': `quota-reset-menu-${row.provider}`, disabled: quotaCardPending !== null,
                            className: svcButtonClass('ghost', 'xs'), style: { minHeight: '24px', whiteSpace: 'nowrap', borderColor: 'transparent' }, onClick: (event) => {
                              event?.currentTarget?.parentElement?.previousElementSibling?.focus()
                              setQuotaActionsOpen(null)
                              openCardEditor(row)
                            },
                          }, `${translate('quota.resetCard.edit')}…`) : null,
                          React.createElement('button', {
                           type: 'button', 'data-testid': `quota-delete-${row.provider}`, disabled: quotaCardPending !== null,
                           className: svcButtonClass('dangerGhost', 'xs'), style: { minHeight: '24px', borderColor: 'transparent' }, onClick: (event) => {
                             event?.currentTarget?.parentElement?.previousElementSibling?.focus()
                             setQuotaActionsOpen(null); setQuotaCardError(null); setQuotaDeleteTarget(row)
                           },
                         }, translate('quota.card.delete'))) : null))),
                     enabled && fetchedAt !== null
                       ? React.createElement('span', {
                           'data-testid': `quota-updated-${row.provider}`,
                           className: 'dshsvc-quota-updated',
                           'data-persistent': String(persistentTime),
                           title: formatLocalDateTimeWithWeekday(fetchedAt),
                           style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' },
                         }, translate('quota.updated', { time: updatedText })) : null,
                     enabled ? body : React.createElement(React.Fragment, null,
                       React.createElement('span', { 'data-testid': `quota-paused-${row.provider}`, style: hint }, translate('quota.card.paused')),
                       accountOnlyBody()),
                     enabled && row.errorCode !== undefined && windows.length > 0
                       ? React.createElement('p', {
                           'data-testid': `quota-card-error-inline-${row.provider}`,
                           style: { ...hint, margin: 0, color: 'var(--dsw-alias-state-error-primary)' },
                         }, quotaErrorLine(row, translate)) : null,
                     ...(enabled && peakTimeline !== null ? [peakTimeline] : []),
                     quotaDeleteTarget?.provider !== row.provider && quotaCardError?.provider === row.provider
                       ? React.createElement('p', { role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, quotaCardError.text) : null,
                     isAdvanced ? React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginTop: '2px' } },
                       React.createElement('span', { style: { fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' } }, translate('quota.advanced')),
                       React.createElement('button', {
                         type: 'button', 'data-quota-config-close': '', className: svcButtonClass('ghost', 'xs'), style: { borderColor: 'transparent', whiteSpace: 'nowrap' },
                         onClick: (event) => { event?.currentTarget?.closest('[data-quota-card]')?.querySelector('[data-quota-card-menu]')?.focus(); setAdvancedOpen(null) },
                       }, translate('quota.card.closeConfig'))) : null,
                    ...(isAdvanced && Array.isArray(row.credentialHints) && row.credentialHints.length > 0
                      ? (() => {
                          const editingCred = credEditor !== null && credEditor.provider === row.provider
                          const hints = row.credentialHints
                          const selectedName = hints.some((hint) => hint.name === credDraft.name) ? credDraft.name : (hints[0]?.name ?? '')
                          const selectedHint = hints.find((hint) => hint.name === selectedName)
                          // 已保存的凭据同样要有入口（密钥轮换 / 换账号 / 填错想改）：宿主对已适配行
                          // 一律下发 credentialHints，这里只按「有没有已配置的线索」切换入口文案。
                          const anyConfigured = hints.some((hint) => hint.configured === true)
                          return [editingCred
                            ? React.createElement('div', { key: 'cred-editor', 'data-testid': `quota-cred-editor-${row.provider}`, style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-end', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsh-svc-card-bg)' } },
                                hints.length > 1
                                  ? React.createElement('label', { style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } },
                                      translate('quota.credential.nameLabel'),
                                      React.createElement('select', {
                                        'data-testid': 'quota-cred-name-select',
                                        value: selectedName,
                                        onChange: (event) => { setCredDraft({ ...credDraft, name: event.target.value }); setCredClearArmed(false) },
                                        style: quotaSelectStyle,
                                      },
                                      // 别名链说明：多个名字是同一密钥的备用存放槽（发现按序取第一个已配置的值），主名带「主名」标记。
                                      hints.map((hint, hintIndex) => React.createElement('option', { key: hint.name, value: hint.name }, `${hint.name}${hintIndex === 0 ? ` · ${translate('quota.credential.primary')}` : ''} · ${hint.configured === true ? translate('quota.credential.configured') : translate('quota.credential.notConfigured')}`))))
                                  : React.createElement('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)', alignSelf: 'center' } }, `${selectedName}${selectedHint?.configured === true ? ` · ${translate('quota.credential.configured')}` : ''}`),
                                React.createElement('label', { style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } },
                                  translate('quota.credential.valueLabel'),
                                  React.createElement('input', {
                                    type: 'password',
                                    'data-testid': 'quota-cred-input-value',
                                    value: credDraft.value,
                                    onChange: (event) => setCredDraft({ ...credDraft, value: event.target.value }),
                                    autoComplete: 'off',
                                    style: inputStyle,
                                  })),
                                React.createElement('button', { type: 'button', 'data-testid': 'quota-cred-save', onClick: () => saveCredential(row.provider), disabled: credDraft.value.trim() === '', className: svcButtonClass(credDraft.value.trim() === '' ? 'brandGhost' : 'primary', 'sm') }, translate('quota.credential.save')),
                                ...(selectedHint?.configured === true && selectedHint?.writable !== false ? [React.createElement('button', { type: 'button', key: 'cred-clear', 'data-testid': 'quota-cred-clear', title: credClearArmed ? translate('quota.credential.clearConfirm') : undefined, onClick: () => { if (!credClearArmed) { setCredClearArmed(true); return } setCredClearArmed(false); void clearCredential(row.provider, selectedName) }, className: svcButtonClass(credClearArmed ? 'danger' : 'dangerGhost', 'sm'), style: { whiteSpace: 'nowrap' } }, translate(credClearArmed ? 'quota.credential.clearConfirm' : 'quota.credential.clear'))] : []),
                                React.createElement('button', { type: 'button', 'data-testid': 'quota-cred-cancel', onClick: closeCredEditor, className: svcButtonClass('row') }, translate('quota.resetCard.cancel')),
                              )
                            : React.createElement('div', { key: 'cred-entry', style: { display: 'flex' } },
                                React.createElement('button', {
                                  type: 'button',
                                  'data-testid': `quota-cred-edit-${row.provider}`,
                                  onClick: () => openCredEditor(row),
                                  className: svcButtonClass('brandGhost', 'sm'),
                                  style: { flex: '0 0 auto', whiteSpace: 'nowrap' },
                                // 宿主按 kind registry 下发凭据入口语义键；客户端只本地化，避免新增 kind 时复制分支。
                                // 已配置行统一显示「修改凭据（已配置）」——同一个编辑器，进去就能覆盖或清除。
                                }, translate(anyConfigured
                                  ? 'quota.credential.editExisting'
                                  : `quota.credential.${typeof row.credentialEntryKey === 'string' && row.credentialEntryKey !== '' ? row.credentialEntryKey : 'edit'}`)))]
                        })()
                      : []),
                    resetCardNodes,
                     // 卡片脚部（配置区）：类型下拉（当前选中 / 跟随自动识别）。
                    ...(isAdvanced ? [
                      React.createElement('div', { key: 'advanced-footer', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                      React.createElement('select', {
                        'data-testid': `quota-kind-select-${row.provider}`,
                        value: row.kind,
                        'aria-label': `${translate('quota.adapt')} · ${row.displayName || row.provider}`,
                        onChange: (event) => {
                           if (event.target.value === '__auto__') clearAdaptedKind(row.provider)
                          else adaptProvider(row.provider, event.target.value)
                        },
                        style: quotaSelectStyle,
                      },
                      QUOTA_KIND_OPTIONS.map((kind) => React.createElement('option', { key: kind, value: kind }, translate(`quota.kind.${kind}`))),
                       React.createElement('option', { value: '__auto__' }, translate('quota.followAuto')))),
                    // 油表分母（每日模型量）：只有宿主下发 realmCaps 的渠道才有这块。
                    // 平时是一个入口按钮，点开后给每个区域一个 M tokens 输入框 + 保存/恢复默认。
                    ...(isAdvanced && QUOTA_REALM_CAP_EDITOR_VISIBLE && row.realmCaps !== null && typeof row.realmCaps === 'object'
                      ? (() => {
                          const editing = realmCapDraft !== null && realmCapDraft.provider === row.provider
                          if (!editing) {
                            return [React.createElement('div', { key: 'realm-cap-entry', style: { display: 'flex' } },
                              React.createElement('button', {
                                type: 'button',
                                'data-testid': `quota-realm-cap-edit-${row.provider}`,
                                onClick: () => openRealmCapEditor(row),
                                className: svcButtonClass('ghost', 'sm'),
                                style: { flex: '0 0 auto', whiteSpace: 'nowrap' },
                              }, translate('quota.realmCap.edit')))]
                          }
                          const realms = Object.keys(row.realmCaps)
                          return [React.createElement('div', {
                            key: 'realm-cap-editor',
                            'data-testid': `quota-realm-cap-editor-${row.provider}`,
                            style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-end', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsh-svc-card-bg)' },
                          },
                          ...realms.map((realm) => React.createElement('label', { key: `realm-${realm}`, style: { display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } },
                            `${realm} · ${translate('quota.realmCap.unit')}`,
                            React.createElement('input', {
                              type: 'number',
                              min: '0.01',
                              step: '1',
                              'data-testid': `quota-realm-cap-input-${row.provider}-${realm}`,
                              value: realmCapDraft.values[realm] ?? '',
                              onChange: (event) => setRealmCapDraft({ ...realmCapDraft, values: { ...realmCapDraft.values, [realm]: event.target.value } }),
                              style: inputStyle,
                            }))),
                          React.createElement('button', {
                            type: 'button',
                            'data-testid': `quota-realm-cap-save-${row.provider}`,
                            disabled: realmCapSaving,
                            onClick: saveRealmCaps,
                            className: svcButtonClass('primary', 'sm'),
                          }, translate('quota.realmCap.save')),
                          React.createElement('button', {
                            type: 'button',
                            'data-testid': `quota-realm-cap-reset-${row.provider}`,
                            onClick: () => resetRealmCaps(row.provider),
                            className: svcButtonClass('row'),
                          }, translate('quota.realmCap.reset')),
                          React.createElement('button', {
                            type: 'button',
                            'data-testid': `quota-realm-cap-cancel-${row.provider}`,
                            onClick: () => setRealmCapDraft(null),
                            className: svcButtonClass('row'),
                          }, translate('quota.resetCard.cancel')),
                          React.createElement('div', { style: { flexBasis: '100%', fontSize: '12px', lineHeight: '16px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('quota.realmCap.hint')))]
                        })()
                      : []),
                     ] : []))
                 })),
          cardEditor !== null ? React.createElement(require('@deepseek-ai/dsh-client-ui-primitives').Modal, {
            open: true, title: translate('quota.resetCard.edit'), closeLabel: translate('quota.resetCard.cancel'), onClose: closeCardEditor,
          }, React.createElement('form', {
            'data-testid': 'quota-reset-dialog', 'aria-busy': resetCardSaving,
            onSubmit: (event) => { event.preventDefault(); void saveResetCard() },
            style: { display: 'grid', gap: '12px', minWidth: 0 },
          },
            React.createElement('p', { 'data-testid': 'quota-reset-channel', style: { margin: 0, overflowWrap: 'anywhere' } },
              translate('quota.resetCard.channel', { name: cardEditor.name })),
            cardEditor.codex && cardEditor.accounts.length > 0 ? resetField('accountLabel', React.createElement('select', {
              'data-testid': 'quota-reset-account-select', 'data-modal-autofocus': '', value: cardDraft.accountChoice,
              onChange: resetChange('accountChoice'), disabled: resetCardSaving, required: true, style: resetInputStyle,
            }, React.createElement('option', { value: '', disabled: true }, translate('quota.resetCard.pickAccount')),
            cardEditor.accounts.map((account) => React.createElement('option', { key: account, value: `account:${account}` }, account)),
            React.createElement('option', { value: 'manual' }, translate('quota.resetCard.manualAccount')))) : null,
            cardEditor.codex && (cardEditor.accounts.length === 0 || cardDraft.accountChoice === 'manual')
              ? resetInput('manualAccount', 'accountLabel', 'text', { required: true, 'data-modal-autofocus': cardEditor.accounts.length === 0 ? '' : undefined }) : null,
            resetAccount.length > 128 ? React.createElement('p', { role: 'alert', style: { ...hint, margin: 0, color: 'var(--dsw-alias-state-error-primary)' } }, translate('quota.resetCard.accountTooLong')) : null,
            resetInput('date', 'dateLabel', 'date', { 'data-modal-autofocus': cardEditor.codex ? undefined : '' }),
            resetInput('time', 'timeLabel', 'time', { disabled: resetCardSaving || cardDraft.date === '' }),
            resetInput('label', 'nameLabel', 'text', { maxLength: 40, 'data-testid': 'quota-reset-input-name' }),
            resetCardError !== '' ? React.createElement('p', { role: 'alert', 'data-testid': 'quota-reset-error', style: { ...hint, margin: 0, color: 'var(--dsw-alias-state-error-primary)', overflowWrap: 'anywhere' } }, resetCardError) : null,
            React.createElement('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
              React.createElement('button', { type: 'button', 'data-testid': 'quota-reset-cancel', disabled: resetCardSaving, onClick: closeCardEditor, className: svcButtonClass('ghost', 'sm') }, translate('quota.resetCard.cancel')),
              React.createElement('button', { type: 'submit', 'data-testid': 'quota-reset-card-save', disabled: resetCardSaving || !resetAccountValid, className: svcButtonClass('primary', 'sm') }, translate(resetCardSaving ? 'quota.resetCard.saving' : 'quota.resetCard.add'))))) : null,
          quotaDeleteTarget !== null ? React.createElement(require('@deepseek-ai/dsh-client-ui-primitives').Modal, {
            open: true, title: translate('quota.card.deleteTitle', { name: quotaDeleteTarget.displayName || quotaDeleteTarget.provider }),
            closeLabel: translate('quota.resetCard.cancel'), onClose: () => { if (quotaCardPending === null) { setQuotaDeleteTarget(null); setQuotaCardError(null) } },
            footer: React.createElement(React.Fragment, null,
              React.createElement('button', { type: 'button', 'data-testid': 'quota-delete-cancel', 'data-modal-autofocus': '', disabled: quotaCardPending !== null, onClick: () => { setQuotaDeleteTarget(null); setQuotaCardError(null) }, className: svcButtonClass('ghost', 'sm') }, translate('quota.resetCard.cancel')),
              React.createElement('button', { type: 'button', 'data-testid': 'quota-delete-confirm', disabled: quotaCardPending !== null, onClick: () => updateQuotaCard(quotaDeleteTarget.provider, { kind: null }), className: svcButtonClass('danger', 'sm') }, translate('quota.card.delete'))),
          }, React.createElement('p', null, translate('quota.card.deleteBody')),
          quotaCardError?.provider === quotaDeleteTarget.provider ? React.createElement('p', { role: 'alert', style: { ...hint, color: 'var(--dsw-alias-state-error-primary)' } }, quotaCardError.text) : null) : null,
          ...(candidateRows.length > 0 ? [React.createElement('div', { key: 'quota-add-adapt', 'data-testid': 'quota-add-adapt', style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginTop: adaptedRows.length > 0 ? '10px' : '4px', paddingTop: '10px', borderTop: '1px solid var(--dsw-alias-border-l1)' } },
            React.createElement('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('quota.addAdapt')),
            React.createElement('select', { 'data-testid': 'quota-add-provider', value: addProvider, onChange: (event) => setAddProvider(event.target.value), style: quotaSelectStyle },
              React.createElement('option', { value: '' }, translate('quota.addPickProvider')),
              candidateRows.map((row) => React.createElement('option', { key: row.provider, value: row.provider }, row.displayName || row.provider))),
            React.createElement('select', { 'data-testid': 'quota-add-kind', value: addKind, onChange: (event) => setAddKind(event.target.value), style: quotaSelectStyle },
              React.createElement('option', { value: '' }, translate('quota.addPickKind')),
              QUOTA_KIND_OPTIONS.map((kind) => React.createElement('option', { key: kind, value: kind }, translate(`quota.kind.${kind}`)))),
            React.createElement('button', {
              type: 'button',
              'data-testid': 'quota-add-submit',
              disabled: addProvider === '' || addKind === '',
              onClick: () => {
                adaptProvider(addProvider, addKind)
                setAddProvider('')
                setAddKind('')
              },
              className: svcButtonClass(addProvider === '' || addKind === '' ? 'brandGhost' : 'primary', 'sm'),
            }, translate('quota.adapt')))] : [])))
      }

      // 跳过会话告警的「已关闭」记忆键。存的是**失败集合指纹**（见 ServicePanel 内注释），
      // 不是布尔值——同组失败关掉后不再提示，出现新的失败会话则指纹变化、告警重新出现。
      const USAGE_FORMAT_KEY = 'dsh-service-usage-token-format'
      const USAGE_FAILURE_DISMISS_KEY = 'dsh-service-usage-failures-dismissed'

      // 统计同步的触发**边沿**（不再是固定周期）：三处边沿各管一类「数据确实变了」的场景，
      // 配合挂载时那一次无条件补拉，覆盖「重开面板 / 跨本地零点 / 从后台切回」全部主场景。
      //
      // 为什么放弃 60s 自续链：宿主 `usage-refresh` 对「有历史代(v3)的会话」会整份重读
      // （持久化层 read(offset) 不做 seek），本机实测活跃使用时单次折叠约 30s、而空闲时
      // 0.3s；若语料一直在动，60s 周期会让宿主长期按高占空比重折。改成边沿后，
      // 「一直敞着且语料在动」不再周期性烧 CPU，而三个真正会改变今天数字的时刻仍然刷新。
      // 越过零点后再等 1s 触发，避开「本地时钟刚好落在 0:00:00.000」时宿主仍按前一日
      // 分桶的边界竞态。
      const USAGE_MIDNIGHT_GRACE_MS = 1000
      // 概览 RSS 内存趋势采样缓存（纯客户端内存态，最多保留最近 30 次 30s 轮询值；跨标签/面板重开保留，插件卸载清空）。
      const OVERVIEW_RSS_HISTORY_MAX = 30
      const overviewRssHistory = []
      ctx.effect(() => () => { overviewRssHistory.length = 0 }, 'dsh-service overview rss history')
      // 概览组件化卡片配置：白名单定义、默认显隐（用量/走势/空间/仓库提交默认关）与 localStorage 持久化。
      const OVERVIEW_WIDGETS_STORAGE_KEY = 'dsh-service-overview-widgets'
      const OVERVIEW_WIDGET_DEFS = [
        { id: 'status', defaultEnabled: true, feature: null },
        { id: 'version', defaultEnabled: true, feature: null },
        { id: 'runtime', defaultEnabled: true, feature: null },
        { id: 'errors', defaultEnabled: true, feature: 'modelUsage' },
        { id: 'usage', defaultEnabled: false, feature: 'modelUsage' },
        { id: 'usageTrend', defaultEnabled: false, feature: 'modelUsage' },
        { id: 'storage', defaultEnabled: false, feature: 'spaceCleanup' },
        { id: 'gitActivity', defaultEnabled: false, feature: 'gitActivity' },
        { id: 'quota', defaultEnabled: true, feature: 'quotaLookup' },
        { id: 'actions', defaultEnabled: true, feature: null },
      ]
      const OVERVIEW_WIDGET_IDS = OVERVIEW_WIDGET_DEFS.map((item) => item.id)
      // 「全部项目」视图把宿主的 项目×错误 分桶再合并成同类一行（计数相加、多项目时标注项目数）；
      // 选中具体项目时保持宿主原粒度，「跟随项目筛选」的口径不变。
      const selectOverviewErrors = (list, usageProject) => {
        const rows = (list || [])
          .filter((error) => usageProject === 'all' || error.projectId === usageProject)
        if (usageProject !== 'all') return rows.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
        const merged = new Map()
        for (const error of rows) {
          const count = Math.max(0, Number(error.count) || 0)
          const row = merged.get(error.key)
          if (row === undefined) merged.set(error.key, { ...error, count, projectIds: [error.projectId] })
          else {
            row.count += count
            if (!row.projectIds.includes(error.projectId)) row.projectIds.push(error.projectId)
          }
        }
        return [...merged.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
      }
      const STORAGE_GROWTH_BANDS = [
        { maxMiB: 100, tone: 'success' },
        { maxMiB: 200, tone: 'warning', style: { background: 'rgba(234,179,8,0.18)', color: 'var(--dsh-svc-warning)' } },
        { maxMiB: 500, tone: 'warning' },
      ]
      const storageTrendBadgeStyle = (deltaBytes) => {
        const deltaMiB = deltaBytes / (1024 * 1024)
        const band = STORAGE_GROWTH_BANDS.find(({ maxMiB }) => deltaMiB <= maxMiB)
        return band ? svcBadgeStyle(band.tone, band.style) : svcBadgeStyle('danger')
      }
      const DISK_USAGE_SEGMENTS = [
        { upToPct: 50, color: 'var(--dsh-svc-success)' },
        { upToPct: 75, color: '#eab308' },
        { upToPct: 90, color: 'var(--dsh-svc-warning)' },
        { upToPct: 100, color: 'var(--dsh-svc-danger)' },
      ]
      const diskUsageSegments = (used, total) => {
        if (!(total > 0)) return []
        const usedPct = (used / total) * 100
        const segments = []
        let startPct = 0
        for (const { upToPct, color } of DISK_USAGE_SEGMENTS) {
          if (usedPct <= startPct) break
          const widthPct = Math.round((Math.min(usedPct, upToPct) - startPct) * 100) / 100
          if (widthPct > 0) segments.push({ upToPct, widthPct, color })
          startPct = upToPct
        }
        return segments
      }
      const defaultOverviewWidgetLayout = () => ({
        order: OVERVIEW_WIDGET_IDS.slice(),
        enabled: Object.fromEntries(OVERVIEW_WIDGET_DEFS.map((item) => [item.id, item.defaultEnabled])),
      })
      const normalizeOverviewWidgetLayout = (raw) => {
        const fallback = defaultOverviewWidgetLayout()
        if (!raw || typeof raw !== 'object') return fallback
        const validSet = new Set(OVERVIEW_WIDGET_IDS)
        const seen = new Set()
        const order = []
        if (Array.isArray(raw.order)) {
          for (const id of raw.order) {
            if (typeof id === 'string' && validSet.has(id) && !seen.has(id)) {
              seen.add(id)
              order.push(id)
            }
          }
        }
        for (const id of OVERVIEW_WIDGET_IDS) {
          if (!seen.has(id)) order.push(id)
        }
        const enabled = Object.assign({}, fallback.enabled)
        // 旧用户可能主动收起了全部卡片。只有全新布局或显式重置才默认显示新增入口。
        if (seen.size || Object.keys(raw.enabled || {}).length) {
          for (const id of ['quota', 'actions']) if (!seen.has(id)) enabled[id] = false
        }
        if (raw.enabled && typeof raw.enabled === 'object') {
          for (const id of OVERVIEW_WIDGET_IDS) {
            if (typeof raw.enabled[id] === 'boolean') enabled[id] = raw.enabled[id]
          }
        }
        return { order, enabled }
      }
      const readOverviewWidgetLayout = () => {
        try {
          const raw = localStorage.getItem(OVERVIEW_WIDGETS_STORAGE_KEY)
          if (!raw) return defaultOverviewWidgetLayout()
          return normalizeOverviewWidgetLayout(JSON.parse(raw))
        } catch (_) {
          return defaultOverviewWidgetLayout()
        }
      }
      const writeOverviewWidgetLayout = (layout) => {
        try {
          localStorage.setItem(OVERVIEW_WIDGETS_STORAGE_KEY, JSON.stringify(normalizeOverviewWidgetLayout(layout)))
        } catch (_) {}
      }
      const resetOverviewWidgetLayoutStorage = () => {
        try { localStorage.removeItem(OVERVIEW_WIDGETS_STORAGE_KEY) } catch (_) {}
      }
      // 「本地视为未配置」判据：顺序与显隐都与默认一致时不做远端迁移，
      // 避免从未自定义过的浏览器把默认布局写上后端。
      const isDefaultOverviewWidgetLayout = (layout) => {
        const fallback = defaultOverviewWidgetLayout()
        if (!layout || typeof layout !== 'object') return true
        if (JSON.stringify(layout.order) !== JSON.stringify(fallback.order)) return false
        return OVERVIEW_WIDGET_IDS.every((id) => (layout.enabled?.[id] === true) === (fallback.enabled[id] === true))
      }
      // 概览组件布局的后端同步：沿用统一配置三步（远端权威覆盖本地、写后端失败挂 pending
      // 重推、远端为空且本地有自定义时首次迁移上后端）。writeLocal 经间接层落到当前面板
      // 实例的 setState——这里位于工厂作用域，早于组件创建、拿不到 hook。
      let applyRemoteOverviewWidgetLayout = null
      const overviewWidgetsBackend = createSectionValueSync({
        section: 'overviewWidgets',
        refreshOnMount: true,
        readLocal: () => readOverviewWidgetLayout(),
        writeLocal: (value) => {
          const normalized = normalizeOverviewWidgetLayout(value)
          writeOverviewWidgetLayout(normalized)
          if (applyRemoteOverviewWidgetLayout !== null) applyRemoteOverviewWidgetLayout(normalized)
        },
        hasPayload: (value) => value !== null && typeof value === 'object'
          && (Array.isArray(value.order) || (value.enabled !== null && typeof value.enabled === 'object')),
        isBlank: (value) => isDefaultOverviewWidgetLayout(value),
      })
      // ── 模型配置页（src/client/model-config.js）─────────────────
      // 页面内提供供应商、子代理路由与当前会话的主模型回退设置。
      // SubagentSection 是 apply 内的函数声明，晚于本处定义但早于 ServicePanel 调用，
      // 而组件只在渲染期被引用（不是立即求值），故这里传引用是安全的。
      const { ModelsSection, canLeave: canLeaveModelConfig } = createModelConfig({
        fetchVersionSnapshot, compareSemver,
        useTranslation,
        rpcCall,
        useElementWidth,
        SvcTabs,
        SvcPageHeader,
        SvcShortcutToggle,
        // 传 hook 本身而不是快照：ModelsSection 在自己的渲染期调用它，才能随开关热更新
        // （工厂这里位于 ServicePanel 之外，拿不到它的局部 features 快照）。
        useFeatures,
        modelsNavToggle,
      })

      function ServicePanel() {
        const translate = useTranslation()
        // 概览宽窄档位由实测宽度驱动：compact ≤440、stack <960、dual 960–1119、wide ≥1120。
        const [overviewRef, overviewWidth] = useElementWidth()
        const overviewTier = overviewWidth >= 1120 ? 'wide' : overviewWidth >= 960 ? 'dual' : overviewWidth > 0 && overviewWidth <= 440 ? 'compact' : 'stack'
        const { value: features } = useFeatures()
        const [health, setHealth] = useState(null)
        const [alertsExpanded, setAlertsExpanded] = useState(false)
        const [alertPolicy, setAlertPolicy] = useState(readAlertPolicy)
        const { limits, muted, disabled: disabledAlerts } = alertPolicy
        const policyRef = useRef(alertPolicy)
        const savePolicy = (next) => {
          const policy = normalizeAlertPolicy(next)
          if (policy.limits.network !== policyRef.current.limits.network) lazyLoads.current.update = false
          policyRef.current = policy
          setAlertPolicy(policy)
          try { localStorage.setItem(ALERT_STORE, JSON.stringify(policy)) } catch (_) {}
        }
        const restoreAlerts = keys => {
          const current = policyRef.current
          const remaining = { ...current.muted }
          for (const key of keys) delete remaining[key]
          savePolicy({ ...current, muted: remaining })
        }
        useEffect(() => {
          const deadlines = Object.values(muted).map(item => item.until).filter(Number.isFinite)
          if (!deadlines.length) return undefined
          return serviceTimer.timeout(() => savePolicy(policyRef.current), Math.max(1, Math.min(...deadlines) - Date.now()))
        }, [muted])
        const [syncFailures, setSyncFailures] = useState(configSyncFailures.getSnapshot())
        useEffect(() => {
          const refresh = () => setSyncFailures(configSyncFailures.getSnapshot())
          const unsubscribe = configSyncFailures.subscribe(refresh)
          refresh()
          return unsubscribe
        }, [])
        const [healthError, setHealthError] = useState(null)
        // 最近一次 health 响应的落地时刻：运行时长与启动时刻都以它为基准，重渲染不再读
        // Date.now()，否则每次切页/展开都会把启动时间往后推（采样时点才是可信基准）。
        const [healthSampleAt, setHealthSampleAt] = useState(null)
        // 概览「持久化会话」按需值：null = 尚未取到/不可用，渲染为「—」。
        const [persistedSessions, setPersistedSessions] = useState(null)
        const [diagnostics, setDiagnostics] = useState(null)
        const [diagnosticsBusy, setDiagnosticsBusy] = useState(false)
        const [diagnosticsFailed, setDiagnosticsFailed] = useState(false)
        const diagnosticsRequest = useRef(null)
        const [diagnosticsLoadedAt, setDiagnosticsLoadedAt] = useState(0)
        // v1.3 插件健康检查：失败插件「重新加载」两段式（确认条目/忙碌条目/错误文案）。
        const [pluginConfirmEntry, setPluginConfirmEntry] = useState(null)
        const [pluginBusyEntry, setPluginBusyEntry] = useState(null)
        const [pluginRestartError, setPluginRestartError] = useState(null)
        const [permissions, setPermissions] = useState(null)
        const [permissionConfirm, setPermissionConfirm] = useState(false)
        const [permissionBusy, setPermissionBusy] = useState(false)
        const [permissionError, setPermissionError] = useState(null)
        const [permissionDetails, setPermissionDetails] = useState(false)
        // v0.39：权限与修复默认折叠（确认规格：汇总 → 两行检查清单 → 折叠权限/深检/修复区）。
        const [permissionOpen, setPermissionOpen] = useState(false)
        const [permissionDeep, setPermissionDeep] = useState(null)
        const [permissionDeepBusy, setPermissionDeepBusy] = useState(false)
        const [backups, setBackups] = useState({ items: [], totalBytes: 0 })
        const [estimate, setEstimate] = useState(null)
        const estimateGeneration = useRef(0)
        useEffect(() => {
          setEstimate(null)
          return () => { estimateGeneration.current += 1 }
        }, [features.backupMaintenance, backups])
        const estimateBackup = async () => {
          if (estimate === 'loading' || backupBusy || backupImportBusy) return
          const generation = ++estimateGeneration.current
          setEstimate('loading')
          try {
            const res = await rpcCall('backup-estimate', {})
            if (generation !== estimateGeneration.current) return
            setEstimate(res?.ok && res.value?.sections && res.value?.temporary ? res.value : 'failed')
          } catch (_) {
            if (generation === estimateGeneration.current) setEstimate('failed')
          }
        }
        const [backupListReady, setBackupListReady] = useState(false)
        const backupDirectoryFailed = useRef(false)
        const [backupBusy, setBackupBusy] = useState(false)
        const [backupProgress, setBackupProgress] = useState(null)
        // v0.45.1 单调守卫：总进度只进不退（重试/异常快照不回退条幅）。
        const backupProgressPercentRef = useRef(0)
        const stopBackupPolling = useRef(null)
        useEffect(() => () => stopBackupPolling.current?.(), [])
        const [backupError, setBackupError] = useState(null)
        const [backupDeleteId, setBackupDeleteId] = useState(null)
        const [backupRestoreId, setBackupRestoreId] = useState(null)
        const [backupRestoreReport, setBackupRestoreReport] = useState(null)
        const [backupRestorePlan, setBackupRestorePlan] = useState(null)
        // 目标 profile 清单（宿主侧 readdir 结果）与用户当前选择：映射只在宿主给出的
        // 名字里挑（或与源同名），浏览器不构造路径。
        const [backupTargetProfiles, setBackupTargetProfiles] = useState(null)
        const [backupProfileChoice, setBackupProfileChoice] = useState({})
        const [backupManualRestart, setBackupManualRestart] = useState(false)
        const [restoreCleanupPending, setRestoreCleanupPending] = useState(false)
        const [backupExportId, setBackupExportId] = useState(null)
        const exportLock = useRef(false)
        const [backupImportBusy, setBackupImportBusy] = useState(false)
        const [backupDetails, setBackupDetails] = useState(false)
        const [version, setVersion] = useState(null)
        const [pluginVersion, setPluginVersion] = useState(null)
        const [updateInfo, setUpdateInfo] = useState(null)
        const [updateError, setUpdateError] = useState(null)
        const [updateNetwork, setUpdateNetwork] = useState(null)
        const [retryingUpdate, setRetryingUpdate] = useState(false)
        const [retryCooling, setRetryCooling] = useState(false)
        useEffect(() => {
          const delay = updateNetwork?.retryAfterMs
          setRetryCooling(delay > 0)
          if (delay > 0) return serviceTimer.timeout(() => setRetryCooling(false), delay)
        }, [updateNetwork])
        const [usage, setUsage] = useState(null)
        // 概览独立摘要：不借用统计页的 usage 缓存，只在概览读 usage-errors（旧宿主回退只读缓存）。
        const [overviewErrors, setOverviewErrors] = useState({ models: [], tools: [] })
        // 概览组件化卡片布局（显隐 + 顺序，localStorage 持久化）与按需自选组件状态。
        const [overviewWidgets, setOverviewWidgets] = useState(readOverviewWidgetLayout)
        const [overviewLayoutReady, setOverviewLayoutReady] = useState(false)
        const [overviewCustomizeOpen, setOverviewCustomizeOpen] = useState(false)
        const widgetDrag = useRef(null)
        const [widgetDropId, setWidgetDropId] = useState(null)
        const [widgetDragId, setWidgetDragId] = useState(null)
        // 键盘移动卡片后把焦点带到手柄的新位置：卡片节点随顺序重排会被移出再插回，焦点可能丢失。
        // 待回焦的卡片记在 ref 里，由顺序变化后的那次 effect 一次性消费；远端回写再次改变顺序时已清空。
        const gripRefs = useRef({})
        const focusGripId = useRef(null)
        useEffect(() => {
          const id = focusGripId.current
          if (id === null) return
          focusGripId.current = null
          gripRefs.current[id]?.focus?.()
        }, [overviewWidgets.order])
        const [overviewStorage, setOverviewStorage] = useState(null)
        const [overviewStorageReady, setOverviewStorageReady] = useState(false)
        const [overviewStorageBusy, setOverviewStorageBusy] = useState(false)
        const [overviewStorageError, setOverviewStorageError] = useState(null)
        const [overviewGit, setOverviewGit] = useState(null)
        const [overviewGitReady, setOverviewGitReady] = useState(false)
        const [overviewGitBusy, setOverviewGitBusy] = useState(false)
        const [overviewGitError, setOverviewGitError] = useState(null)
        const [gitYear, setGitYear] = useState(() => new Date().getFullYear())
        const [gitSelectedRepo, setGitSelectedRepo] = useState(null)
        const [gitReposExpanded, setGitReposExpanded] = useState(false)
        const overviewGitRequestRef = useRef(0)
        const overviewStorageRequestRef = useRef(0)
        const [, setUsageIconTick] = useState(0)
        const [usageBusy, setUsageBusy] = useState(false)
        const [usageError, setUsageError] = useState(null)
        // 最近一次刷新失败、但页面上仍保留同范围旧数据：单独标记为过期，不把旧值当新值。
        const [usageStale, setUsageStale] = useState(false)
        // 概览手动刷新反馈（今日用量/走势共享同一数据源，因此共用同一个反馈键）。
        const { run: runRefreshFeedback, phaseOf: refreshPhaseOf, messageOf: refreshMessageOf } = useRefreshFeedback()
        const [usageFailureDetails, setUsageFailureDetails] = useState(false)
        // 已关闭的跳过会话告警：存失败集合指纹（而非布尔），空串/null 表示未关闭。
        // 与「维护子页记忆」同法：先默认值，mount 后从 localStorage 读回，避免渲染期副作用。
        const [usageFailureDismissed, setUsageFailureDismissed] = useState(null)
        const [upgradeBusy, setUpgradeBusy] = useState(false)
        const [upgradeError, setUpgradeError] = useState(null)
        // 疑似手动启动环境的升级两段式：确认后果 → 仍要升级；成功后不自动退出，改示指引。
        const [upgradeManualConfirm, setUpgradeManualConfirm] = useState(false)
        const [upgradeManualPending, setUpgradeManualPending] = useState(false)
        // 热力块维度切换：'day' = 每日日历（默认），'hour' = 打卡图（星期 × 小时）。
        const [heatScope, setHeatScope] = useState('day')
        const [usageProject, setUsageProject] = useState('all')
        const [usageProjectsExpanded, setUsageProjectsExpanded] = useState(false)
        const usageDataCacheRef = useRef(null)
        // 统计页按需同步与三处触发边沿共用同一个 sync（后者经此 ref 取用，避免把函数写进
        // 依赖数组导致 effect 每轮重建定时器/监听）。null = 面板未挂载或未启用。
        const usageSyncRef = useRef(null)
        // 串行闸：折叠可长达数十秒，边沿触发与手动刷新若并发，既浪费一次全量折叠，
        // 也会让两边的 usageBusy 互相提前清掉。同一时刻只放行一个。
        const usageInflightRef = useRef(false)
        // 统计页是否已经成功展示过用量（首次进入需先读持久缓存出画，之后切页只补折叠）。
        const usageLoadedRef = useRef(false)
        // 离开统计页后尚未落地的前置读取不得续发 usage-refresh；回到统计页由进页边沿重试。
        const usagePageActiveRef = useRef(false)
        const [modelErrorsOpen, setModelErrorsOpen] = useState(false)
        const [toolErrorsOpen, setToolErrorsOpen] = useState(false)
        const [modelsOpen, setModelsOpen] = useState(false)
        // 模型列表口径：today=仅今日（默认，v0.31 用户点名）/ week=近 7 天 / all=宿主索引内全部日期累计。
        const [modelScope, setModelScope] = useState('today')
        // 主图窗口：'7'=近 7 天（默认，保持既有视图）/ '14' / '30' / 'all'=宿主索引内最早日期铺到今天（含中间空日）。
        // 纯客户端口径：usage.days 本就全量下发窗口外日期，切窗零 RPC 变化；与 modelScope（模型明细口径）互相独立。
        const [rawTokens, setRawTokens] = useState(() => {
          try { return localStorage.getItem(USAGE_FORMAT_KEY) === 'raw' } catch (_) { return false }
        })
        const chineseUnits = currentUiLocale() === 'zh'
        const formatTokenValue = (value) => {
          const n = Number(value)
          if (!Number.isFinite(n)) return '0'
          if (rawTokens) return n.toLocaleString('en-US')
          if (!chineseUnits) return formatCompactCount(n, { billions: true })
          if (n >= 1e8) return `${Math.round(n / 1e6) / 100}亿`
          if (n >= 1e4) return `${Math.round(n / 100) / 100}万`
          if (n >= 1e3) return `${Math.round(n / 10) / 100}千`
          return String(n)
        }
        const tokenValue = (value, id, context = '') => {
          const title = rawTokens ? context.trim() || undefined : context + translate('overview.exactTokens', { value: value.toLocaleString('en-US') })
          return React.createElement('span', { className: title ? 'dshsvc-number-hint' : undefined, title, 'data-testid': id }, formatTokenValue(value))
        }
        function shareNumber(value, total) {
          if (!(total > 0) || !Number.isFinite(total) || !Number.isFinite(value) || value < 0) return null
          const pct = value / total * 100
          return pct > 0 && pct < 0.1 ? '<0.1' : String(Math.round(pct * 10) / 10)
        }
        const [usageRange, setUsageRange] = useState('7')
        const [activeTab, setActiveTab] = useState('overview')
        // 共用浮层：三处图表提示共享定位/清理/触屏状态机；筛选、年份或页签变化即收起。
        const chartTip = useChartTooltip(`${activeTab}|${usageProject}|${heatScope}|${gitYear}|${gitSelectedRepo || ''}`)
        // 仓库日历横向滚动定位/渐隐。pending 仅在首次打开、切年或切回概览时置真，
        // 数据刷新不抢用户手动滚动的位置。
        const gitScrollRef = useRef(null)
        const gitScrollPendingRef = useRef(true)
        const [gitScrollFade, setGitScrollFade] = useState({ left: false, right: false })
        // 共享图表浮层：内存迷你图与空间卡（磁盘明细/趋势点）各用一份状态，
        // 切页/刷新时按 resetKey 自动收起，不再各写 fixed 定位与 document 清理。
        const rssChartTip = useChartTooltip(`overview-rss|${activeTab}`)
        const storageChartTip = useChartTooltip(`overview-storage|${activeTab}|${overviewStorage?.latest?.scannedAt || ''}`)
        useEffect(() => {
          if (!overviewCustomizeOpen || activeTab !== 'overview') {
            widgetDrag.current = null
            setWidgetDropId(null)
          }
        }, [activeTab, overviewCustomizeOpen])
        // 维护子页状态提前声明，供按需数据加载判断当前是否仍在该子页。
        const [maintenanceTab, setMaintenanceTab] = useState('subagent')
        const panelMaintenancePage = activeTab === 'maintenance' ? normalizeMaintenanceTab(maintenanceTab, features) : null
        const lazyLoads = useRef({ version: false, update: false, backup: false, permissions: false })
        // 「本次更新内容」：GitHub 的 release 页面对 iframe 一律 `x-frame-options: deny`，
        // 官方右栏浏览器 tab 载不出来；正文由宿主取回、客户端就地渲染。两个版本面共用一条
        // 状态机：`variant='current'`（版本号后的常驻入口，读当前这一版）与 `variant='latest'`
        // （有新版本时点状态文本，读可升级到的那一版）。按 `kind@variant` 分槽存快照，
        // 状态机 loading/ready/error 由 notesState 三态表达（loading 只在请求飞行中）。
        const notesCacheRef = useRef({})
        // 两个端点各自的能力事实：浏览器半刷新即换、宿主半要重启才换，升级落地未重启的窗口里
        // 新端点必然缺席。分开记，才不至于因为「新版正文读不到」把**本来能用的**当前版入口
        // 一起收掉——旧宿主（连 release-notes 都没有）则两个都缺席，入口与状态文本一并降级。
        const notesHostUnsupportedRef = useRef(false)
        const latestNotesHostUnsupportedRef = useRef(false)
        const [notesState, setNotesState] = useState({ kind: null, variant: null, phase: 'idle', value: null, error: null })
        const [releaseHistory, setReleaseHistory] = useState({})
        const [selectedRelease, setSelectedRelease] = useState(null)
        // 请求序号：收起（含外点关闭）与换行都 +1，让在飞的旧响应落地时自我作废——
        // 否则「关掉面板后才回来的 release 正文」会把面板又点亮，看起来像关不掉。
        const notesRequestRef = useRef(0)
        // 面板正文节点：外点判定要能区分「点面板内部」与「点面板外」——面板是行内展开，
        // 真实 DOM 里本就在版本卡子树内，这一层是元素级兜底（不依赖 closest 的实现）。
        const notesPanelRef = useRef(null)
        // 重启流程状态来自共享流（与设置页左列底部的专属入口同源）
        const restartFlowState = useRestartFlow()
        const runtimeEnv = useRuntimeEnv()
        const installedVersion = useInstalledVersion()
        const usageRequestPayload = { timezoneOffsetMinutes: new Date().getTimezoneOffset() }

        useEffect(() => {
          ensureSettingsNavBackendSynced()
          // 概览组件布局：挂载即拉后端（远端权威 → 写本地缓存并更新当前视图；远端为空且
          // 本地有自定义 → 首次迁移）。间接层只在本面板存活期有效。
          const applyLayout = (value) => setOverviewWidgets(value)
          applyRemoteOverviewWidgetLayout = applyLayout
          // 缓存只负责首帧展示，待权威布局返回（或失败降级）后才启动自选卡的数据请求。
          overviewWidgetsBackend.ensureSynced().then(() => {
            if (applyRemoteOverviewWidgetLayout === applyLayout) setOverviewLayoutReady(true)
          })
          return () => {
            if (applyRemoteOverviewWidgetLayout === applyLayout) applyRemoteOverviewWidgetLayout = null
          }
        }, [])

        // 概览是唯一展示版本与更新状态的面板页；其它页首次打开不查询这两个接口。
        useEffect(() => {
          if (activeTab !== 'overview' || lazyLoads.current.version) return undefined
          lazyLoads.current.version = true
          let active = true
          let settled = false
          fetchVersionSnapshot().then((res) => {
            settled = true
            if (!active) return
            if (res && res.ok) {
              setVersion(res.value.current)
              setPluginVersion(res.value.pluginVersion || null)
            }
          }).catch(() => { settled = true })
          return () => {
            active = false
            if (!settled) lazyLoads.current.version = false
          }
        }, [activeTab])
        // 更新快照的统一落库口径：失败只置错误文案，成功同时清掉旧的错误态。
        const applyUpdateResult = (res) => {
          setUpdateNetwork(res?.value?.updateNetwork ?? res?.updateNetwork ?? null)
          if (!res || res.ok === false) { setUpdateError(translate('update.unavailable')); return }
          setUpdateInfo(res.value)
          setUpdateError(null)
        }
        const retryUpdate = async () => {
          if (retryingUpdate || retryCooling) return
          setRetryingUpdate(true)
          try {
            applyUpdateResult(await rpcCall('check-update', { retry: true, networkThreshold: limits.network }))
          } catch (_) {
            setUpdateError(translate('update.unavailable'))
          } finally {
            setRetryingUpdate(false)
          }
        }
        useEffect(() => {
          if (activeTab !== 'overview' || lazyLoads.current.update) return undefined
          lazyLoads.current.update = true
          let active = true
          let settled = false
          rpcCall('check-update', limits.network === 2 ? {} : { networkThreshold: limits.network }).then((res) => {
            settled = true
            if (!active) return
            applyUpdateResult(res)
          }).catch(() => {
            settled = true
            if (active) setUpdateError(translate('update.unavailable'))
          })
          return () => {
            active = false
            if (!settled) lazyLoads.current.update = false
          }
        }, [activeTab])
        // 升级落地后宿主已作废其更新缓存，这里再取一次：让「已安装 X，重启后生效」立刻
        // 取代升级按钮，且概览不再误报「检测到新版本可用」。
        const refreshUpdate = async () => {
          const res = await rpcCall('check-update', limits.network === 2 ? {} : { networkThreshold: limits.network }).catch(() => null)
          if (res) applyUpdateResult(res)
        }
        // 「本次更新内容」的展开/收起：点开即取（宿主侧按 kind+版本缓存，重复点开只回缓存），
        // 面板内缓存到模块级 ref，同一 kind 不因收起再展开而重发请求。收起不清缓存，
        // 只切 kind（展开另一行）时覆盖显示槽。
        // 宿主半与客户端半同包发布，但浏览器半刷新即换、宿主半要重启才换：升级落地未重启
        // 那段窗口里 release-notes 会回 unknown-endpoint。与其每次点开都报错，不如认下
        // 「这个宿主还不支持」并把入口整体收起（与其它「旧宿主缺字段静默降级」同规）。
        const notesErrorCode = (error) => (error === 'release-not-found' ? 'release-not-found' : 'release-unavailable')
        const notesSlot = (kind, variant) => `${kind}@${variant}`
        // 客户端仍只送闭集字段（kind、variant），版本号一律宿主侧解析：`current` 走当前版本，
        // `latest` 走该 kind 的可用新版本——两条线都不接受浏览器送来的版本串或 URL（安全教义）。
        const loadNotes = async (kind, variant) => {
          const token = (notesRequestRef.current += 1)
          const stale = () => notesRequestRef.current !== token
          setNotesState({ kind, variant, phase: 'loading', value: null, error: null })
          let res = null
          try {
            res = await rpcCall(variant === 'latest' ? 'release-notes-latest' : 'release-notes', { kind })
          } catch (_) {
            res = null
          }
          if (res && res.ok !== false && res.value) {
            // 缓存先落、UI 后落：用户在飞行中收起时不该点亮面板，但拿到的正文仍值得留着——
            // 再展开直接命中缓存，不为一次外点关闭白扔一条已成功的请求。
            notesCacheRef.current[notesSlot(kind, variant)] = res.value
            if (stale()) return
            setNotesState({ kind, variant, phase: 'ready', value: res.value, error: null })
            return
          }
          if (stale()) return
          if (res?.error === 'unknown-endpoint') {
            // 「这个宿主还不支持」是环境事实，与面板是否还被看着无关，照记不误。
            // 按 variant 分别记：升级落地未重启时旧宿主缺的是 release-notes-latest，
            // 当前版入口不该被它连坐。
            if (variant === 'latest') latestNotesHostUnsupportedRef.current = true
            else notesHostUnsupportedRef.current = true
            setNotesState({ kind: null, variant: null, phase: 'idle', value: null, error: null })
            return
          }
          // `release-not-found` 不是故障而是上游发布时序：DSH 先发 npm、release 稍后补（实测最长
          // 95 分钟），这段窗口里 check-update 已经报「有新版本」而正文必然 404。落**待定态**：
          // 中性文案 + 重试按钮，不当错误渲染；宿主侧对 404 也不缓存，Release 一上线重试即得。
          const code = notesErrorCode(res?.error)
          setNotesState({ kind, variant, phase: code === 'release-not-found' ? 'pending' : 'error', value: null, error: code })
        }
        // 面板收起（含点击面板外、Esc）：在飞的响应一并作废，避免关掉后又被旧响应点亮。
        // 缓存保留——再展开直接命中缓存，不重发请求。
        const collapseNotes = () => {
          notesRequestRef.current += 1
          setNotesState({ kind: null, variant: null, phase: 'idle', value: null, error: null })
        }
        const loadHistory = async (kind) => {
          const store = value => setReleaseHistory(prev => ({ ...prev, [kind]: value }))
          store('loading')
          try {
            const res = await rpcCall('release-history', { kind })
            if (res?.error === 'unknown-endpoint') return store('unsupported')
            store(res?.ok && Array.isArray(res.value) ? res.value : 'error')
          } catch (_) { store('error') }
        }
        const toggleNotes = async (kind, variant) => {
          if (notesHostUnsupportedRef.current === true) return
          const current = notesState.kind === kind && notesState.variant === variant ? notesState : null
          // 「已就绪」与「读取中」再点是收起；待定态再点是重试（内容还没拿到，收起没有意义）。
          if (current !== null && (current.phase === 'ready' || current.phase === 'loading')) {
            collapseNotes()
            return
          }
          setSelectedRelease(null)
          // 列表与单版正文独立加载，旧宿主或列表失败时仍能查看原入口的正文。
          if (!releaseHistory[kind] || releaseHistory[kind] === 'error') loadHistory(kind)
          const cached = notesCacheRef.current[notesSlot(kind, variant)]
          if (cached !== undefined) {
            notesRequestRef.current += 1
            setNotesState({ kind, variant, phase: 'ready', value: cached, error: null })
            return
          }
          await loadNotes(kind, variant)
        }
        // 面板展开期间：点击版本卡之外任意位置（pointerdown）或按 Esc 即收起。
        // 内点判定**收在版本卡整棵子树上**，不是「只要落在面板节点上」——版本卡里还有另一行
        // 入口与升级按钮，点到它们面板不该自己关了（否则「切到 DSH 行」这类操作会被
        // 自己的外点逻辑搅乱）。面板节点再做一层 ref.contains 元素级兜底。
        // 监听随展开/收起精确挂卸（依赖 [notesOpen]），收起后不留常驻 document 监听。
        const notesOpen = notesState.kind !== null && notesState.phase !== 'idle'
        useEffect(() => {
          if (!notesOpen || typeof document === 'undefined') return undefined
          const onPointerDown = (event) => {
            const target = event?.target
            if (target != null && typeof target.closest === 'function') {
              try {
                if (target.closest('[data-testid="version-card"]') !== null) return
              } catch (_) {}
            }
            const panel = notesPanelRef.current
            if (panel != null && typeof panel.contains === 'function') {
              try { if (panel.contains(target)) return } catch (_) {}
            }
            collapseNotes()
          }
          const onKeyDown = (event) => {
            if (event?.key === 'Escape') collapseNotes()
          }
          document.addEventListener('pointerdown', onPointerDown)
          document.addEventListener('keydown', onKeyDown)
          return () => {
            document.removeEventListener('pointerdown', onPointerDown)
            document.removeEventListener('keydown', onKeyDown)
          }
        }, [notesOpen])
        useEffect(() => {
          // 健康诊断开关关闭时权限浅检查属于被门禁功能：不发起请求，也不落错误态。
          if (!featureEnabled('healthDiagnostics')) {
            lazyLoads.current.permissions = false
            return undefined
          }
          if ((activeTab !== 'overview' && !(activeTab === 'maintenance' && panelMaintenancePage === 'diagnostics')) || lazyLoads.current.permissions) return undefined
          lazyLoads.current.permissions = true
          let active = true
          let settled = false
          rpcCall('permissions-plan', {}).then((res) => {
            settled = true
            if (!active) return
            if (!res || res.ok === false) setPermissionError(translate('permissions.error'))
            else setPermissions(res.value)
          }).catch(() => {
            settled = true
            if (active) setPermissionError(translate('permissions.error'))
          })
          return () => {
            active = false
            if (!settled) lazyLoads.current.permissions = false
          }
        }, [features.healthDiagnostics, activeTab, panelMaintenancePage])
        // 跳过会话告警的关闭记忆：mount 时读回（与维护子页记忆同法），读失败按未关闭处理。
        useEffect(() => {
          try { setUsageFailureDismissed(localStorage.getItem(USAGE_FAILURE_DISMISS_KEY)) } catch (_) { setUsageFailureDismissed(null) }
        }, [])
        // 概览只读错误摘要（usage-errors），不拉统计全量、不触发 usage-refresh；旧宿主没有该端点时
        // 回退到只读 usage 缓存（仍不折叠），避免丢失概览最近 48 小时报错区。
        useEffect(() => {
          if (!featureEnabled('modelUsage')) {
            setOverviewErrors((current) => current.models.length === 0 && current.tools.length === 0 ? current : { models: [], tools: [] })
            return () => {}
          }
          if (activeTab !== 'overview') return () => {}
          let active = true
          const apply = (value) => {
            setOverviewErrors({
              models: Array.isArray(value?.errors?.models) ? value.errors.models : [],
              tools: Array.isArray(value?.errors?.tools) ? value.errors.tools : [],
            })
          }
          const load = async () => {
            const res = await rpcCall('usage-errors', {}).catch(() => null)
            if (!active) return
            if (res?.ok === false && res.error === 'unknown-endpoint') {
              const cached = await rpcCall('usage', {}).catch(() => null)
              if (active && cached && cached.ok !== false) apply(cached.value)
              return
            }
            if (res && res.ok !== false) apply(res.value)
          }
          void load()
          return () => { active = false }
        }, [features.modelUsage, activeTab])
        // 用量统计只在进入统计页时按需同步：首次进入先读持久缓存立即出画，再增量折叠到最新；
        // 之后每次回到统计页/可见性恢复/跨本地零点补一次折叠。概览等其它页面不读不折叠。
        // 与手动刷新共用 usageBusy：冷折叠本机实测约 30s（纯读仅 32ms），不显示「刷新中…」
        // 的话静默的 30 秒看起来就像没反应。
        useEffect(() => {
          if (!featureEnabled('modelUsage')) return () => {}
          let active = true
          let generation = 0
          // interactive=true 只决定「失败要不要显式报错」；自动同步与手动刷新**都**点亮
          // usageBusy——自动那次同样可能触发数十秒冷折叠，用户需要看到反馈。
          //
          // 首屏先读一次持久索引（纯读约 32ms）立即出画，再折叠补到最新：折叠可能是数十秒
          // 的冷折叠，没有缓存首屏的话面板会空白等到折叠结束。`withCache` 只给首次进统计页用，
          // 后续边沿已有画面，不再多传一份 payload。
          const sync = async (interactive, withCache = false) => {
            // 同一次数据刷新只允许一条链在飞：另一张用量卡此时点到的是同一份数据，
            // 返回 skipped 由反馈层保持静默，既不重复取数也不误报失败。
            if (usageInflightRef.current) return { ok: false, skipped: true }
            const own = ++generation
            usageInflightRef.current = true
            setUsageBusy(true)
            let cachedShown = false
            const current = () => active && own === generation
            try {
              if (withCache) {
                const cached = await rpcCall('usage', usageRequestPayload).catch(() => null)
                if (!current() || !usagePageActiveRef.current) return { ok: false, skipped: true }
                if (cached && cached.ok !== false) {
                  cachedShown = true
                  usageLoadedRef.current = true
                  setUsageError(null)
                  setUsageFailureDetails(false)
                  setUsage(cached.value)
                }
              }
              if (!current() || !usagePageActiveRef.current) return { ok: false, skipped: true }
              const refreshed = await rpcCall('usage-refresh', usageRequestPayload).catch(() => null)
              if (!current()) return { ok: false, skipped: true }
              if (!refreshed || refreshed.ok === false) {
                // 折叠失败保留已画出的缓存；没有缓存首屏时回落到只读缓存，保住画面。
                if (!cachedShown && usagePageActiveRef.current) {
                  const cached = await rpcCall('usage', usageRequestPayload).catch(() => null)
                  if (!current() || !usagePageActiveRef.current) return { ok: false, skipped: true }
                  if (cached && cached.ok !== false) {
                    cachedShown = true
                    usageLoadedRef.current = true
                    setUsageError(null)
                    setUsageFailureDetails(false)
                    setUsage(cached.value)
                  }
                }
                // 有旧数据就保留并明确标过期；没有旧数据才落到错误态。
                if (cachedShown || usageLoadedRef.current) setUsageStale(true)
                if (!cachedShown && interactive) setUsageError(translate('usage.error'))
                return { ok: false, message: translate('usage.error') }
              }
              usageLoadedRef.current = true
              setUsageStale(false)
              setUsageError(null)
              setUsageFailureDetails(false)
              setUsage(refreshed.value)
              return { ok: true }
            } catch (_) {
              if (current() && (cachedShown || usageLoadedRef.current)) setUsageStale(true)
              if (current() && interactive && !cachedShown) setUsageError(translate('usage.error'))
              return { ok: false, message: translate('usage.error') }
            } finally {
              if (current()) {
                usageInflightRef.current = false
                setUsageBusy(false)
              }
            }
          }
          usageSyncRef.current = sync
          return () => {
            active = false
            generation += 1
            usageLoadedRef.current = false
            usageInflightRef.current = false
            usageSyncRef.current = null
          }
        }, [features.modelUsage])
        // 三处触发边沿——在**统计页**或**概览页已启用用量/走势卡片**时生效，全部走 serviceTimer / 事件监听并返回
        // disposer（卸载/切页即断链，测试桩里不会留真实定时器）：
        //   ① 跨本地零点：`serviceTimer.timeout` 精确排到「本地次日 0 点 + 1s」。
        //   ② 页面从后台切回前台：`visibilitychange` → 可见时补一次。
        //   ③ 进入统计页或概览启用用量卡片：首次先读持久缓存立即出画，随后增量折叠到最新；后续切回直接补折叠。
        // 概览未开启用量/走势卡片时完全不触发，保持默认概览零折叠开销。
        const overviewNeedsUsage = overviewLayoutReady && (overviewWidgets.enabled.usage === true || overviewWidgets.enabled.usageTrend === true)
        const usageConsumerActive = activeTab === 'usage' || (activeTab === 'overview' && overviewNeedsUsage)
        useEffect(() => {
          if (!featureEnabled('modelUsage')) return () => {}
          if (!usageConsumerActive) return () => {}
          let active = true
          let cancelMidnight = null
          usagePageActiveRef.current = true
          const isHidden = () => {
            try { return typeof document !== 'undefined' && document.visibilityState === 'hidden' } catch (_) { return false }
          }
          const run = (interactive = false, withCache = false) => {
            if (!active) return
            const sync = usageSyncRef.current
            if (sync !== null && sync !== undefined) {
              try { sync(interactive, withCache) } catch (_) {}
            }
          }
          // ① 排到下一个本地零点之后（凌晨 0:00:01），触发后再排下一天。
          const scheduleMidnight = () => {
            if (!active) return
            // 用 `new Date(Date.now())` 而不是 `new Date()`：前者既可被测试替换的时钟驱动
            // （仓库既有用例统一覆盖 Date.now），又仍按**本地时区**取年月日分量。
            const now = new Date(Date.now())
            const nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, USAGE_MIDNIGHT_GRACE_MS / 1000, 0)
            const delay = Math.max(1000, nextDay.getTime() - now.getTime())
            cancelMidnight = serviceTimer.timeout(() => {
              if (!active) return
              // 隐藏期间跨日只重排下一天，不发起新读取；恢复可见时由可见性边沿补一次。
              if (!isHidden()) run()
              scheduleMidnight()
            }, delay)
          }
          scheduleMidnight()
          // ② 可见性边沿：只在「重新变可见」时补，隐藏时不做任何事。
          const onVisibilityChange = () => {
            if (!active) return
            if (!isHidden()) run()
          }
          if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibilityChange)
          }
          // ③ 进入边沿：首次先读缓存并折叠，之后只折叠补最新。
          const firstEntry = !usageLoadedRef.current
          run(firstEntry, firstEntry)
          return () => {
            active = false
            usagePageActiveRef.current = false
            if (cancelMidnight !== null && cancelMidnight !== undefined) cancelMidnight()
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibilityChange)
            }
          }
        }, [features.modelUsage, usageConsumerActive])
        useEffect(() => {
          if (!featureEnabled('backupMaintenance')) {
            lazyLoads.current.backup = false
            setBackupListReady(false)
            return undefined
          }
          if (health?.backupDirectoryIssue) backupDirectoryFailed.current = true
          else if (health?.backupDirectoryIssue === null && backupDirectoryFailed.current) {
            backupDirectoryFailed.current = false
            lazyLoads.current.backup = false
          }
          if ((activeTab !== 'overview' && !(activeTab === 'maintenance' && panelMaintenancePage === 'backup')) || lazyLoads.current.backup) return undefined
          lazyLoads.current.backup = true
          let active = true
          let settled = false
          rpcCall('backup-list', {}).then((res) => {
            settled = true
            if (!active) return
            if (!res || res.ok === false) setBackupError(translate('backup.error'))
            else {
              setBackupError(null)
              setBackups(res.value)
              setBackupListReady(true)
              setRestoreCleanupPending(res.value?.restoreCleanupPending === true)
            }
          }).catch(() => {
            settled = true
            if (active) setBackupError(translate('backup.error'))
          })
          return () => {
            active = false
            if (!settled) lazyLoads.current.backup = false
          }
        }, [features.backupMaintenance, activeTab, panelMaintenancePage, Boolean(health?.backupDirectoryIssue)])
        // 运行状况卡只读内存态，30 s 一次足够；页面在后台/隐藏时完全不发请求，
        // 回到前台立即补一次（不等下一个周期），避免为一个数字常驻轮询。
        //
        // 单飞 + 单 timer：请求在飞时再触发可见性边沿不再并发第二次（否则两个响应各自
        // 排一条 30 s 链，切几次后台就叠出几条）；隐藏时直接摘掉链，恢复可见才重新起。
        useEffect(() => {
          // 卡片只属于概览页：离开概览立即停链，别让 30 s 定时器在其它页常驻。
          if (activeTab !== 'overview') return () => {}
          let active = true
          let cancelNext = null
          let inflight = false
          const pageVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
          const clearTimer = () => {
            if (typeof cancelNext === 'function') cancelNext()
            cancelNext = null
          }
          const schedule = () => {
            clearTimer()
            if (!active || !pageVisible()) return
            cancelNext = serviceTimer.timeout(() => {
              cancelNext = null
              void poll()
            }, 30000)
          }
          const poll = async () => {
            if (!active) return
            clearTimer()
            // 隐藏期间不实拉、也不留空转定时器；恢复可见由 visibilitychange 立即补一次。
            if (!pageVisible()) return
            // 单飞：在飞请求已经覆盖这一时刻，不并发第二条请求/第二条链。
            if (inflight) return
            inflight = true
            try {
              const res = await rpcCall('health', { alertLimits: limits })
              if (!active) return
              if (!res || res.ok === false) throw new Error(res && res.error ? res.error : 'health failed')
              const sampledAt = Date.now()
              const rssSample = Number(res.value?.rssBytes)
              if (Number.isFinite(rssSample) && rssSample >= 0) {
                overviewRssHistory.push({ at: sampledAt, bytes: rssSample })
                if (overviewRssHistory.length > OVERVIEW_RSS_HISTORY_MAX) overviewRssHistory.splice(0, overviewRssHistory.length - OVERVIEW_RSS_HISTORY_MAX)
              }
              setHealthSampleAt(sampledAt)
              setHealth(res.value)
              setHealthError(null)
            } catch (_) {
              if (active) setHealthError(translate('health.error'))
            } finally {
              inflight = false
              // 请求落地时页面可能已隐藏：隐藏就停链，别把定时器带进后台。
              if (active) schedule()
            }
          }
          const onVisibilityChange = () => {
            if (!active) return
            if (!pageVisible()) {
              clearTimer()
              return
            }
            if (inflight) return
            void poll()
          }
          void poll()
          if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibilityChange)
          }
          return () => {
            active = false
            clearTimer()
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibilityChange)
            }
          }
        }, [activeTab])
        // 概览「持久化会话」按需一次：宿主侧走 `sessionQuery.listSessions()`——枚举会话目录、
        // 逐会话 stat 并读取文件首行的 header（同一进程内按文件 revision 记忆，未变更的文件不
        // 重读；标题与日志正文不解析），所以只在进入概览时取一次，不进 health 的 30 s 轮询。
        // 每次进入先回到「—」占位符（上一次的计数是旧快照，不当当前值展示）；离开概览时本轮
        // 请求随 active 作废，晚到的旧响应不得覆盖新一轮的值。
        useEffect(() => {
          if (activeTab !== 'overview') return () => {}
          let active = true
          setPersistedSessions(null)
          rpcCall('sessions-count', {}).then((res) => {
            if (!active) return
            const value = res && res.ok !== false ? res.value : null
            setPersistedSessions(value && value.available !== false && Number.isFinite(Number(value.persisted)) ? Number(value.persisted) : null)
          }).catch(() => { if (active) setPersistedSessions(null) })
          return () => { active = false }
        }, [activeTab])
        useEffect(() => {
          if (activeTab !== 'overview') setOverviewCustomizeOpen(false)
        }, [activeTab])
        // 模型统计页图标兜底依赖 quotaStore（如手动适配的 CLIProxyAPI）：快照更新时触发重绘，不主动发 RPC。
        useEffect(() => {
          if (activeTab !== 'usage' || features.modelProviderIcons === false) return undefined
          return quotaStore.subscribe(() => setUsageIconTick((n) => n + 1))
        }, [activeTab, features.modelProviderIcons])
        // 概览自选「空间占用概览」卡：默认关闭；仅读已保存的扫描历史（cleanup-history），绝不触发磁盘扫描。
        const reloadOverviewStorage = async () => {
          if (!featureEnabled('spaceCleanup')) return { ok: false }
          const requestId = ++overviewStorageRequestRef.current
          setOverviewStorageBusy(true)
          setOverviewStorageError(null)
          try {
            const res = await rpcCall('cleanup-history', {})
            if (overviewStorageRequestRef.current !== requestId) return { ok: false, skipped: true }
            if (res && res.ok !== false && res.value) {
              setOverviewStorage(res.value)
              setOverviewStorageReady(true)
              return { ok: true }
            } else {
              setOverviewStorageReady(true)
              setOverviewStorageError(translate('overview.widgetLoadFailed'))
              return { ok: false, message: translate('overview.widgetLoadFailed') }
            }
          } catch (_) {
            if (overviewStorageRequestRef.current !== requestId) return { ok: false, skipped: true }
            setOverviewStorageReady(true)
            setOverviewStorageError(translate('overview.widgetLoadFailed'))
            return { ok: false, message: translate('overview.widgetLoadFailed') }
          } finally {
            if (overviewStorageRequestRef.current === requestId) setOverviewStorageBusy(false)
          }
        }
        useEffect(() => {
          if (!overviewLayoutReady || activeTab !== 'overview' || overviewWidgets.enabled.storage !== true || !featureEnabled('spaceCleanup')) return () => {}
          void reloadOverviewStorage()
          const onVisibilityChange = () => {
            try { if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return } catch (_) {}
            void reloadOverviewStorage()
          }
          if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibilityChange)
          }
          return () => {
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibilityChange)
            }
          }
        }, [activeTab, overviewLayoutReady, overviewWidgets.enabled.storage, features.spaceCleanup])
        // 概览自选「仓库提交活跃度」卡：默认关闭；仅开启并在概览页时读取宿主工作区 Git 提交统计。
        const reloadOverviewGit = async (force = false, targetYear = gitYear, isCurrent = () => true) => {
          const requestId = ++overviewGitRequestRef.current
          setOverviewGitBusy(true)
          setOverviewGitError(null)
          try {
            const res = await rpcCall('git-activity', {
              force: force === true,
              year: targetYear,
              timezoneOffsetMinutes: new Date().getTimezoneOffset(),
            })
            if (overviewGitRequestRef.current !== requestId || !isCurrent()) return { ok: false, skipped: true }
            if (res && res.ok !== false && res.value && res.value.year === targetYear) {
              setOverviewGit(res.value)
              setOverviewGitReady(true)
              return { ok: true }
            } else {
              setOverviewGitReady(true)
              setOverviewGitError(translate('overview.widgetLoadFailed'))
              return { ok: false, message: translate('overview.widgetLoadFailed') }
            }
          } catch (_) {
            if (overviewGitRequestRef.current !== requestId || !isCurrent()) return { ok: false, skipped: true }
            setOverviewGitReady(true)
            setOverviewGitError(translate('overview.widgetLoadFailed'))
            return { ok: false, message: translate('overview.widgetLoadFailed') }
          } finally {
            if (overviewGitRequestRef.current === requestId && isCurrent()) setOverviewGitBusy(false)
          }
        }
        useEffect(() => {
          if (!overviewLayoutReady || activeTab !== 'overview' || overviewWidgets.enabled.gitActivity !== true || !featureEnabled('gitActivity')) return () => {}
          let active = true
          const load = (force) => {
            if (active) void reloadOverviewGit(force, gitYear, () => active)
          }
          load(false)
          const onVisibilityChange = () => {
            if (!active) return
            try { if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return } catch (_) {}
            // 切回前台绕过 60s 宿主缓存，读取离开期间可能新增的提交。
            load(true)
          }
          if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibilityChange)
          }
          return () => {
            active = false
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibilityChange)
            }
          }
        }, [activeTab, overviewLayoutReady, overviewWidgets.enabled.gitActivity, features.gitActivity, gitYear])
        useEffect(() => {
          if (activeTab !== 'overview' || overviewWidgets.enabled.gitActivity !== true || features.gitActivity === false) chartTip.hide()
        }, [activeTab, overviewWidgets.enabled.gitActivity, features.gitActivity])

        const updateGitScrollFade = (node) => {
          if (!node) return
          let left = false
          let right = false
          try {
            const scrollLeft = Number(node.scrollLeft) || 0
            const scrollWidth = Number(node.scrollWidth) || 0
            const clientWidth = Number(node.clientWidth) || 0
            const max = Math.max(0, scrollWidth - clientWidth)
            // 优先按真实可交互日期格判断方向：未来/年外占位格不可见，不能因此显示右侧渐隐。
            const cells = typeof node.querySelectorAll === 'function' ? node.querySelectorAll('[data-testid^="overview-git-cell-"]') : null
            const firstCell = cells && cells.length > 0 ? cells[0] : null
            const lastCell = cells && cells.length > 0 ? cells[cells.length - 1] : null
            const nodeRect = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null
            if (firstCell && lastCell && nodeRect
              && typeof firstCell.getBoundingClientRect === 'function' && typeof lastCell.getBoundingClientRect === 'function'
              && typeof nodeRect.left === 'number' && typeof nodeRect.right === 'number') {
              const firstRect = firstCell.getBoundingClientRect()
              const lastRect = lastCell.getBoundingClientRect()
              left = typeof firstRect.left === 'number' && firstRect.left < nodeRect.left - 1
              right = typeof lastRect.right === 'number' && lastRect.right > nodeRect.right + 1
            } else {
              left = max > 1 && scrollLeft > 1
              right = max > 1 && scrollLeft < max - 1
            }
          } catch (_) {}
          setGitScrollFade((current) => (current.left === left && current.right === right ? current : { left, right }))
        }
        const positionGitScroll = (node, year) => {
          if (!node) return
          try {
            const now = new Date()
            const currentYear = now.getFullYear()
            if (year === currentYear) {
              const pad = (value) => String(value).padStart(2, '0')
              const todayKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
              let cell = null
              if (typeof node.querySelector === 'function') {
                try { cell = node.querySelector(`[data-testid="overview-git-cell-${todayKey}"]`) } catch (_) {}
              }
              if (cell && typeof cell.getBoundingClientRect === 'function' && typeof node.getBoundingClientRect === 'function') {
                const scrollRect = node.getBoundingClientRect()
                const cellRect = cell.getBoundingClientRect()
                const delta = cellRect.right - (scrollRect.right - 4)
                if (Number.isFinite(delta)) node.scrollLeft = Math.max(0, (Number(node.scrollLeft) || 0) + delta)
              } else if (Number.isFinite(Number(node.scrollWidth)) && Number.isFinite(Number(node.clientWidth))) {
                node.scrollLeft = Math.max(0, Number(node.scrollWidth) - Number(node.clientWidth))
              }
            } else {
              node.scrollLeft = 0
            }
          } catch (_) {}
          updateGitScrollFade(node)
        }
        const handleGitScroll = (event) => {
          updateGitScrollFade(event && event.currentTarget ? event.currentTarget : gitScrollRef.current)
        }
        useEffect(() => {
          const active = overviewLayoutReady && activeTab === 'overview' && overviewWidgets.enabled.gitActivity === true && features.gitActivity !== false
          if (active) gitScrollPendingRef.current = true
        }, [activeTab, overviewLayoutReady, overviewWidgets.enabled.gitActivity, features.gitActivity, gitYear])
        useEffect(() => {
          const node = gitScrollRef.current
          if (!node) return undefined
          if (gitScrollPendingRef.current) {
            gitScrollPendingRef.current = false
            positionGitScroll(node, gitYear)
          } else {
            updateGitScrollFade(node)
          }
          const onResize = () => updateGitScrollFade(gitScrollRef.current)
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('resize', onResize)
            return () => window.removeEventListener('resize', onResize)
          }
          return undefined
        }, [overviewGit, overviewGitReady, gitYear, activeTab, overviewLayoutReady, overviewWidgets.enabled.gitActivity, features.gitActivity])

        const runDiagnostics = (force = false) => {
          if (!featureEnabled('healthDiagnostics')) return
          if (diagnosticsRequest.current) return diagnosticsRequest.current
          if (!force && !diagnosticsFailed && diagnosticsLoadedAt > 0 && Date.now() - diagnosticsLoadedAt <= 30000) return
          setDiagnosticsBusy(true)
          diagnosticsRequest.current = Promise.resolve().then(() => rpcCall('diagnostics', {})).then(res => {
            if (!res?.ok || !Array.isArray(res.value?.checks)) throw new Error('diagnostics failed')
            setDiagnostics(res.value)
            setDiagnosticsFailed(false)
            setDiagnosticsLoadedAt(Date.now())
          }).catch(() => setDiagnosticsFailed(true)).finally(() => {
            diagnosticsRequest.current = null
            setDiagnosticsBusy(false)
          })
          return diagnosticsRequest.current
        }

        // v1.3 插件失败状态映射：稳定码走词典；restart-failed 码带底层原文（宿主并入 message）。
        const mapPluginRestartError = (error) => {
          const message = typeof error === 'string' && error.length > 0 ? error : 'internal-error'
          if (message.startsWith('restart-failed:')) {
            const detail = message.slice('restart-failed:'.length).trim()
            const base = translate('plugin.error.restart-failed')
            return translate('plugin.restartFailed', { detail: detail === '' ? base : `${base}（${detail}）` })
          }
          const known = {
            'unknown-plugin': 'plugin.error.unknown-plugin',
            'loader-unavailable': 'plugin.error.loader-unavailable',
            'plugin-disabled': 'plugin.error.plugin-disabled',
            'not-failed': 'plugin.error.not-failed',
          }
          const key = known[message]
          return translate('plugin.restartFailed', { detail: key === undefined ? message : translate(key) })
        }

        const restartPlugin = async (entry) => {
          if (entry === null || typeof entry !== 'object' || pluginBusyEntry !== null) return
          setPluginBusyEntry(entry.entryId)
          setPluginRestartError(null)
          try {
            const res = await rpcCall('plugin-restart', { entryId: entry.entryId })
            if (!res || res.ok !== true) throw Object.assign(new Error('plugin restart failed'), { code: res?.error })
            setPluginConfirmEntry(null)
            // 成功即强刷诊断：失败行换成新相位（仍失败则错误原文更新为新一次启动的报错）。
            await runDiagnostics(true)
          } catch (error) {
            setPluginConfirmEntry(null)
            setPluginRestartError(mapPluginRestartError(error?.code ?? String(error?.message || error)))
          } finally {
            setPluginBusyEntry(null)
          }
        }

        const refreshUsage = async () => {
          // 与自动同步共用串行闸与 usageBusy：自动那轮在飞时点按钮只是把「刷新中…」再确认一次，
          // 不会并发发起第二次全量折叠（冷折叠可长达 30s，并发纯属浪费）。
          if (usageInflightRef.current) return
          usageInflightRef.current = true
          setUsageBusy(true)
          setUsageError(null)
          try {
            const res = await rpcCall('usage-refresh', usageRequestPayload)
            if (!res || res.ok === false) throw new Error('usage refresh failed')
            usageLoadedRef.current = true
            setUsageStale(false)
            setUsage(res.value)
          } catch (_) {
            if (usageLoadedRef.current) setUsageStale(true)
            setUsageError(translate('usage.error'))
          } finally {
            usageInflightRef.current = false
            setUsageBusy(false)
          }
        }

        const deepCheckPermissions = async () => {
          if (!permissions || permissions.supported !== true) return
          setPermissionDeepBusy(true)
          setPermissionError(null)
          try {
            const res = await rpcCall('permissions-deep', { planId: permissions.planId })
            if (!res || res.ok === false) throw new Error('deep permission check failed')
            setPermissionDeep(res.value)
          } catch (_) {
            setPermissionError(translate('permissions.error'))
          } finally {
            setPermissionDeepBusy(false)
          }
        }

        const repairPermissions = async () => {
          if (!permissions || permissions.supported !== true) return
          setPermissionBusy(true)
          setPermissionError(null)
          try {
            const res = await rpcCall('permissions-repair', { planId: permissions.planId })
            if (!res || res.ok === false) throw new Error('permission repair failed')
            setPermissions(res.value)
            setPermissionConfirm(false)
          } catch (_) {
            setPermissionError(translate('permissions.error'))
          } finally {
            setPermissionBusy(false)
          }
        }

        const createBackup = async () => {
          setBackupBusy(true)
          setBackupError(null)
          setBackupProgress(null)
          backupProgressPercentRef.current = 0
          // 创建期间每 1000ms 拉一次 backup-progress；隐藏停表，恢复可见立即补拉。
          // 单飞 + 单 timer 防止可见性切换叠加请求/链；完成/失败即停链并清快照。
          let stopped = false
          let cancelNext = null
          let inflight = false
          let queued = false
          const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
          const clear = () => {
            if (typeof cancelNext === 'function') cancelNext()
            cancelNext = null
          }
          const schedule = () => {
            clear()
            if (stopped || !visible()) return
            cancelNext = serviceTimer.timeout(() => {
              cancelNext = null
              void poll()
            }, 1000)
          }
          const poll = async () => {
            if (stopped || !visible()) return
            if (inflight) { queued = true; return }
            inflight = true
            clear()
            try {
              const res = await rpcCall('backup-progress', {})
              if (!stopped && res && res.ok) setBackupProgress(res.value?.active === true ? res.value : null)
            } catch (_) {} finally {
              inflight = false
              if (!stopped) {
                if (!visible()) queued = false
                else if (queued) { queued = false; void poll() }
                else schedule()
              }
            }
          }
          const onVisibility = () => {
            if (stopped) return
            if (!visible()) { queued = false; clear(); return }
            void poll()
          }
          const stop = () => {
            stopped = true
            queued = false
            clear()
            if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onVisibility)
          }
          stopBackupPolling.current = stop
          if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onVisibility)
          void poll()
          try {
            const res = await rpcCall('backup-create', {})
            if (!res || res.ok === false) throw Object.assign(new Error('backup failed'), { code: res?.error })
            setBackups({ items: res.value.items, totalBytes: res.value.totalBytes })
          } catch (error) {
            setBackupError(mapBackupRestoreError(error?.code))
          } finally {
            stop()
            stopBackupPolling.current = null
            setBackupProgress(null)
            setBackupBusy(false)
          }
        }

        const deleteBackup = async (id) => {
          setBackupBusy(true)
          setBackupError(null)
          try {
            const res = await rpcCall('backup-delete', { id })
            if (!res || res.ok === false) throw new Error('backup failed')
            setBackups(res.value)
            setBackupDeleteId(null)
          } catch (_) {
            setBackupError(translate('backup.error'))
          } finally {
            setBackupBusy(false)
          }
        }

        const backupVersionHint = created => {
          const running = version || updateInfo?.dsh?.current
          const order = compareSemver(created, running)
          return [translate('backup.row.version', { version: created }),
            running && translate('backup.row.running', { version: running }),
            order !== null && translate(order < 0 ? 'backup.row.older' : order > 0 ? 'backup.row.newer' : 'backup.row.same')
          ].filter(Boolean).join(' · ')
        }
        const exportBackup = async (id) => {
          if (backupBusy || exportLock.current) return
          exportLock.current = true
          setBackupExportId(id)
          setBackupError(null)
          try {
            const res = await rpcCall('backup-export', { id })
            if (!res || res.ok === false) throw new Error('export failed')
            const a = document.createElement('a')
            a.href = res.value.url
            a.download = res.value.name
            document.body.appendChild(a)
            a.click()
            document.body.removeChild(a)
          } catch (_) {
            setBackupError(translate('backup.exportError'))
          } finally {
            exportLock.current = false
            setBackupExportId(null)
          }
        }

        const mapBackupRestoreError = (code) => {
          const key = 'backup.error.' + String(code || '')
          const translated = translate(key)
          return translated === key ? translate('backup.restoreError') : translated
        }

        const prepareBackupRestore = async (id, profiles) => {
          setBackupBusy(true)
          setBackupError(null)
          setBackupManualRestart(false)
          if (profiles === undefined) {
            setBackupRestoreReport(null)
            setBackupRestorePlan(null)
            setBackupRestoreId(id)
            setBackupTargetProfiles(null)
            setBackupProfileChoice({})
          }
          try {
            const inspected = await rpcCall('backup-inspect', { id })
            if (!inspected || inspected.ok === false) throw Object.assign(new Error('backup inspect failed'), { code: inspected?.error })
            setBackupRestoreReport(inspected.value)
            if (inspected.value.validForRestore !== true) {
              setBackupRestorePlan(null)
              return
            }
            const prepared = await rpcCall('backup-restore-prepare', profiles === undefined ? { id } : { id, profiles })
            if (!prepared || prepared.ok === false) throw Object.assign(new Error('backup prepare failed'), { code: prepared?.error })
            setBackupRestorePlan(prepared.value)
            // 计划里的 mapping 是宿主确认过的选择：回写本地选择状态，选择器显示的就是
            // 「即将执行」的那套映射。需要选择器时再取目标清单（宿主侧 readdir 事实，
            // 浏览器只在清单内选名字，绝不构造路径）。
            if (profiles === undefined) {
              const mapping = prepared.value?.targets?.profiles?.mapping ?? []
              const choice = {}
              for (const entry of mapping) choice[entry.source] = { target: entry.target, manifest: entry.manifest === true }
              setBackupProfileChoice(choice)
              if (mapping.length > 0) {
                const targets = await rpcCall('backup-target-profiles', {})
                if (targets && targets.ok !== false) setBackupTargetProfiles(targets.value)
              }
            }
          } catch (error) {
            // 重算失败后不能再用旧计划确认另一套映射。
            if (profiles !== undefined) setBackupRestorePlan(null)
            setBackupError(mapBackupRestoreError(error?.code))
          } finally {
            setBackupBusy(false)
          }
        }

        // 选择器改动：先落本地选择，再把**显式映射**送回宿主重新生成计划（映射校验、
        // 目标指纹、跨平台提示都在宿主侧重算）。
        const changeBackupRestoreMapping = (id, next) => {
          setBackupProfileChoice(next)
          const entries = Object.keys(next).sort().map((source) => ({ source, target: next[source].target, manifest: next[source].manifest === true }))
          return prepareBackupRestore(id, entries)
        }

        const commitBackupRestore = async () => {
          if (!backupRestorePlan || backupBusy) return
          setBackupBusy(true)
          setBackupError(null)
          try {
            const res = await rpcCall('backup-restore-commit', { planId: backupRestorePlan.planId })
            if (!res || res.ok === false) throw Object.assign(new Error('backup restore failed'), { code: res?.error })
            if (res.value?.restoreCleanupPending === true) setRestoreCleanupPending(true)
            setBackupRestoreId(null)
            setBackupRestoreReport(null)
            setBackupRestorePlan(null)
            if (res.value?.restart?.requiresManualRestart === true) {
              setBackupManualRestart(true)
            } else {
              const previousInstanceId = res.value?.restart?.previousInstanceId || res.value?.previousInstanceId
              if (typeof previousInstanceId === 'string' && previousInstanceId.length > 0) startRecovery(previousInstanceId).catch(() => {})
            }
          } catch (error) {
            setBackupRestorePlan(null)
            setBackupError(mapBackupRestoreError(error?.code))
          } finally {
            setBackupBusy(false)
          }
        }

        const cancelBackupRestore = () => {
          if (backupBusy) return
          setBackupRestoreId(null)
          setBackupRestoreReport(null)
          setBackupRestorePlan(null)
          setBackupTargetProfiles(null)
          setBackupProfileChoice({})
        }

         const importBackup = (event) => {
           const file = event.target.files && event.target.files[0]
           event.target.value = ''
           if (!file) return
           setBackupImportBusy(true)
           setBackupError(null)
           const reader = new FileReader()
           reader.onload = async () => {
             try {
               const bytes = new Uint8Array(reader.result)
               let binary = ''
               for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
               const res = await rpcCall('backup-import', { name: file.name, data: btoa(binary) })
               if (!res || res.ok === false) throw Object.assign(new Error('backup import failed'), { code: res?.error })
               setBackups(res.value)
             } catch (error) {
               setBackupError(error?.code ? mapBackupRestoreError(error.code) : translate('backup.error'))
             } finally {
               setBackupImportBusy(false)
             }
           }
           reader.onerror = () => {
             setBackupImportBusy(false)
             setBackupError(translate('backup.error'))
           }
           reader.readAsArrayBuffer(file)
         }

        // 宿主返回的稳定失败码 → 词典文案；未知错误详情（如 dsh-failed: …）透出原文。
        const UPGRADE_FAILURES = {
          'active-work': 'update.guardActiveWork',
          'link-install': 'update.guardLinkInstall',
          'file-install': 'update.guardFileInstall',
          'no-newer-version': 'update.guardNoNewer',
          'no-profile-found': 'update.guardNoProfile',
          'ambiguous-profile': 'update.guardAmbiguous',
          'upgrade-stale': 'update.guardStale',
          'installed-version-unreadable': 'update.guardUnreadable',
          'pnpm-missing': 'update.failPnpmMissing',
          'transient-network': 'update.failNetwork',
          'fetch-timeout': 'update.failFetchTimeout',
          'release-age-violation': 'update.failReleaseAge',
          'hoist-pattern-diff': 'update.failHoist',
          'adding-to-root': 'update.failAddingToRoot',
          'not-a-workspace': 'update.failNotWorkspace',
          'ignored-builds': 'update.failIgnoredBuilds',
          // 桌面端升级端点直接短路（不 spawn CLI）：客户端按钮本已置灰，这里是兜底文案。
          'desktop-managed-upgrade': 'update.desktopManagedUpgrade',
        }
        const upgradePlugin = async () => {
          if (isUpgradeInFlight()) return
          setUpgradeInFlight(true)
          try {
            // check-update 先于 version 返回时按钮可能先出现：env 未知就等共享快照落地再判。
            let env = runtimeEnv
            if (env === null) {
              await fetchVersionSnapshot()
              env = getRuntimeEnvState()
            }
            // 疑似终端手动启动：升级成功不会自动重启，先两段式确认后果再动手（安全教义）。
            if (!upgradeManualConfirm && env !== null && env.manualStartLikely === true) {
              setUpgradeError(null)
              setUpgradeManualConfirm(true)
              return
            }
            setUpgradeManualConfirm(false)
            setUpgradeBusy(true)
            setUpgradeError(null)
            const versionRes = await fetchVersionSnapshot()
            const previousInstanceId = versionRes && versionRes.ok ? versionRes.value.instanceId : undefined
            const res = await rpcCall('upgrade', {})
            if (!res || res.ok === false) {
              const code = res && typeof res.error === 'string' ? res.error.trim() : ''
              const mapped = typeof code === 'string' && code.length > 0 ? UPGRADE_FAILURES[code] : undefined
              // 已知失败码走双语词典；其余（如 npm-failed: …、dsh-failed: …）随通用文案透出宿主错误详情。
              if (mapped !== undefined) {
                setUpgradeError(translate(mapped))
              } else {
                setUpgradeError(translate('update.upgradeErrorDetail', { detail: code || 'upgrade failed' }))
              }
              return
            }
            if (res.value && res.value.requiresManualRestart === true) {
              // 宿主保持运行（没有 exit，就不会有新实例）：不启动恢复轮询，改示手动重启指引。
              setUpgradeManualPending(true)
            } else if (typeof previousInstanceId === 'string' && previousInstanceId.length > 0) {
              startRecovery(previousInstanceId).catch(() => {})
            }
            // 升级已落地：重取版本与更新快照，让「已安装 X，重启后生效」立刻取代升级按钮。
            // 组件重挂载或刷新页面后同样由这两个事实推导出来，不依赖本次点击留下的状态。
            refreshVersionSnapshot().catch(() => {})
            refreshUpdate().catch(() => {})
          } catch (err) {
            const detail = err instanceof Error && typeof err.message === 'string' && err.message !== 'upgrade failed' ? err.message.trim() : ''
            console.error('dsh-service: upgrade failed', detail || err)
            setUpgradeError(detail ? translate('update.upgradeErrorDetail', { detail }) : translate('update.upgradeError'))
          } finally {
            setUpgradeInFlight(false)
            setUpgradeBusy(false)
          }
        }

        // 按钮改走类驱动原语（svcButtonClass + SVC_PRIMITIVE_CSS），仅保留折叠行触发钮与布局常量。
        const toggle = { minHeight: 'var(--dsh-svc-control-h, 36px)', fontSize: '13px', lineHeight: '20px', cursor: 'pointer', background: 'transparent', color: 'var(--dsw-alias-label-primary)', border: 0, borderTop: '1px solid var(--dsw-alias-border-l1)', borderRadius: 0, padding: '10px 2px', width: '100%', textAlign: 'left', fontWeight: 600 }
        const row = { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '12px', flexWrap: 'wrap' }
        const hint = { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '8px', lineHeight: 1.5 }
        const card = svcCardStyle()
        const displaySurface = svcSurfaceStyle()
        const tabPanel = SVC_TAB_PANEL_STYLE
        const inlineTab = { background: 'transparent', color: 'var(--dsw-alias-label-secondary)', border: 0, borderBottom: '2px solid transparent', padding: '8px 10px', cursor: 'pointer', fontSize: '13px', fontWeight: 550, transition: 'color 120ms, border-color 120ms' }
        const inlineTabActive = { color: 'var(--dsw-alias-brand-primary)', borderBottom: '2px solid var(--dsw-alias-brand-primary)', fontWeight: 700 }
        // 模型列表头部的紧凑口径切换：沿用下划线标签语言，但按 11px 行高缩比。
        const compactTab = Object.assign({}, inlineTab, { padding: '3px 6px', fontSize: '11px' })
        const sectionTitle = { fontSize: '16px', fontWeight: 600, margin: '0 0 12px', color: 'var(--dsw-alias-label-primary)' }

        const formatSize = (bytes) => {
          const value = Number(bytes)
          if (value < 1024) return value + ' B'
          if (value < 1024 * 1024) return (Math.round(value / 102.4) / 10) + ' KB'
          if (value < 1024 * 1024 * 1024) return (Math.round(value / (1024 * 1024) * 10) / 10) + ' MB'
          return (Math.round(value / (1024 * 1024 * 1024) * 10) / 10) + ' GB'
        }
        // 运行时长分段：≥24h 用天/小时/分钟，<24h 省天，<1h 用分钟/秒。
        // 返回 [unit, value] 列表，渲染时数字与单位分开（数字强调、单位较小）。
        const formatUptimeParts = (seconds) => {
          const total = Math.max(0, Math.floor(Number(seconds) || 0))
          if (total >= 86400) {
            return [
              ['day', Math.floor(total / 86400)],
              ['hour', Math.floor((total % 86400) / 3600)],
              ['minute', Math.floor((total % 3600) / 60)],
            ]
          }
          if (total >= 3600) {
            return [
              ['hour', Math.floor(total / 3600)],
              ['minute', Math.floor((total % 3600) / 60)],
            ]
          }
          return [
            ['minute', Math.floor(total / 60)],
            ['second', total % 60],
          ]
        }
        // 秒级本地时钟：供悬停信息（启动时刻、采样起止）用，不参与主视觉。
        const formatClockSeconds = (timestamp) => {
          const date = new Date(timestamp)
          if (!Number.isFinite(date.getTime())) return ''
          const pad = (value) => String(value).padStart(2, '0')
          return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
        }
        const formatBytes = (bytes) => {
          const mb = Number(bytes) / (1024 * 1024)
          return (Math.round(mb * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' MB'
        }
        // 概览内存卡专用：≥1024 MB 改用 GB，避免 1,536 MB 这类长数字；其余体积口径不动。
        const formatMemorySize = (bytes) => {
          const value = Number(bytes)
          if (!Number.isFinite(value) || value < 0) return '—'
          if (value >= 1024 * 1024 * 1024) {
            const gb = value / (1024 * 1024 * 1024)
            return (Math.round(gb * 10) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' GB'
          }
          return formatBytes(value)
        }
        const formatMemoryChange = (delta) => {
          const value = Number(delta)
          if (!Number.isFinite(value) || value === 0) return formatMemorySize(0)
          return `${value > 0 ? '+' : '-'}${formatMemorySize(Math.abs(value))}`
        }
        // 只在分子分母都可信、分母为正时才算占比；至多一位小数、去尾零。
        const formatSharePct = (numerator, denominator) => {
          const value = shareNumber(numerator, denominator)
          return value === null ? null : `${value}%`
        }
        const metric = (labelKey, value) => React.createElement('div', {
          key: labelKey,
          style: { padding: '8px 10px', borderRadius: '6px', background: 'var(--dsh-svc-raised-bg)', color: 'var(--dsw-alias-label-primary)', border: '1px solid var(--dsw-alias-border-l1)' },
        },
        React.createElement('div', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', marginBottom: '2px' } }, translate(labelKey)),
        React.createElement('div', { style: { fontSize: '14px', fontWeight: 600 } }, value))
        const diagnosticDetail = (check) => {
          const detail = String(check.detail ?? '')
          if (check.id === 'usage-index') {
            // 三段 failed:indexed:updatedAt；'never' = 尚未建立索引，'unavailable' = 索引不可读。
            if (detail === 'never') return translate('health.detail.usage-index.never')
            if (detail === 'unavailable') return translate('health.detail.usage-index.unavailable')
            const [failed = '0', indexed = '0', updatedAt = '0'] = detail.split(':')
            const at = Number(updatedAt)
            const params = { failed, indexed, updated: at > 0 ? `${formatShortDate(at)} ${formatClockTime(at)}` : '—' }
            return translate(Number(failed) > 0 ? (check.status === 'warning' ? 'health.detail.usage-index.warning' : 'health.detail.usage-index.info') : 'health.detail.usage-index.ok', params)
          }
          if (check.id === 'session-storage' && check.status === 'ok') return translate('health.detail.session-storage.ok', { count: detail })
          if (check.id === 'workspace-registry' && check.status === 'ok') return translate('health.detail.workspace-registry.ok', { count: detail })
          if (check.id === 'dsh-home' && check.status === 'ok') return translate('health.detail.dsh-home.ok', { mode: detail })
          if (check.id === 'backup-storage') {
            const [count = '0', size = '0'] = detail.split(':')
            return Number(count) === 0
              ? translate('health.detail.backup-storage.empty')
              : translate('health.detail.backup-storage.ok', { count, size: formatSize(size) })
          }
          if (check.id === 'tar' && check.status === 'ok') return translate('health.detail.tar.ok')
          if (check.id === 'permissions') return translate(check.status === 'ok' ? 'health.detail.permissions.ok' : 'health.detail.permissions.warning', { count: detail || '0' })
          if (check.id === 'runtime-env') {
            // 桌面端（Electron）是独立的 ok 事实，令牌先于 managed 的 kind 分支判定。
            if (detail === 'desktop') return translate('health.detail.runtime-env.desktop')
            if (detail === 'manual') return translate('health.detail.runtime-env.manual')
            if (detail === 'declared') return translate('health.detail.runtime-env.declared')
            if (detail === 'unknown') return translate('health.detail.runtime-env.unknown')
            // 已识别的管理器 kind：复用概览运行环境的标签词典。
            return translate('health.detail.runtime-env.managed', { kind: translate(`env.kind.${detail}`) })
          }
          if (check.id === 'node-version') {
            const [version = '', required = ''] = detail.split(':')
            return translate(check.status === 'ok' ? 'health.detail.node-version.ok' : 'health.detail.node-version.warning', { version, required })
          }
          if (check.id === 'plugins') {
            // detail 四段 total:failed:pending:informational（前三段兼容旧客户端）；停用插件不进统计。
            if (detail === 'unavailable') return translate('health.detail.plugins.unavailable')
            const [total, failed, pending, informational] = detail.split(':')
            if (check.status === 'ok') return translate('health.detail.plugins.ok', { total })
            const segments = []
            if ((Number(failed) || 0) > 0) segments.push(translate('plugin.issue.failed', { failed }))
            if ((Number(pending) || 0) > 0) segments.push(translate('plugin.issue.pending', { pending }))
            if ((Number(informational) || 0) > 0) segments.push(translate('plugin.issue.info', { count: informational }))
            return segments.join('，')
          }
          return translate('health.detail.generic', { status: translate(`health.status.${check.status}`) })
        }
        const permissionAbnormal = permissions && permissions.supported === true
          ? permissions.items.filter((item) => item.writable === false).length
          : 0
        const [permissionRequest, setPermissionRequest] = useState('idle')
        const requestingPermission = useRef(false)
        const { enabled: notifyOn, done: notifyDoneOn, input: notifyInputOn, bell: notifyBellOn, setEnabled: setNotifyOn, setDone: setNotifyDoneOn, setInput: setNotifyInputOn, setBell: setNotifyBellOn } = useNotifyState()

        // 保留面板状态和钩子顺序，只构建当前页的图表、列表和操作区。
        const renderUsage = () => {
          const dateKey = (date) => {
            const digits = (value) => String(value).padStart(2, '0')
            return `${date.getFullYear()}-${digits(date.getMonth() + 1)}-${digits(date.getDate())}`
          }
          // 'YYYY-MM-DD' → 本地零点 Date；形状或取值非法时返回 null（与热力块同一条口径，避免两处解析漂移）。
          const parseLocalDayKey = (key) => {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null
            const [year, month, day] = key.split('-').map(Number)
            const date = new Date(year, month - 1, day)
            return dateKey(date) === key ? date : null
          }
          const usageToday = new Date()
          usageToday.setHours(0, 0, 0, 0)
          const todayDayKey = dateKey(usageToday)
          const recentUsageDay = (offset) => {
            const date = new Date(usageToday)
            date.setDate(date.getDate() - offset)
            return date
          }
          const usageSegments = [
            ['inputTokens', 'usage.input', '#79aaf7'],
            ['outputTokens', 'usage.output', '#f1b35b'],
            ['cacheTokens', 'usage.cache', '#48c7b0'],
          ]
          const usageTotalsFor = (day) => {
            const source = usage && usage.days ? usage.days[day] : null
            if (!source) return { steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
            if (usageProject === 'all') return source.totals
            const project = source.projects.find((item) => item.id === usageProject)
            return project ? project.totals : { steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cacheHitRate: 0 }
          }
          const modelCacheHitRate = (model) => {
             const denominator = Number(model.inputTokens || 0) + Number(model.cacheReadTokens || 0) + Number(model.cacheWriteTokens || 0)
             return denominator === 0 ? 0 : Number(model.cacheReadTokens || 0) / denominator
           }
           const modelTotalTokens = (model) => Number(model.inputTokens || 0) + Number(model.outputTokens || 0) + Number(model.cacheReadTokens || 0) + Number(model.cacheWriteTokens || 0)
           const modelSegmentValue = (model, metric) => metric === 'cacheTokens'
             ? Number(model.cacheReadTokens || 0) + Number(model.cacheWriteTokens || 0)
             : Number(model[metric] || 0)
           const usageValue = (totals, metricName) => metricName === 'cacheTokens'
            ? Number(totals.cacheReadTokens || 0) + Number(totals.cacheWriteTokens || 0)
            : totals[metricName] || 0
          const formatUsageValue = (value, metricName) => metricName === 'cacheHitRate'
            ? (Number(value) * 100).toFixed(1) + '%'
            : metricName === 'steps'
              ? translate('usage.stepsValue', { count: Number(value).toLocaleString() })
              : formatTokenValue(value)
          // ── 日用量热力日历（卡片最下方）：GitHub 贡献图式，覆盖宿主索引内**全部**日期键 ──
          // `usage.days` 由宿主按本地日折叠；热力图的显示范围独立于主图切换。
          // 维度选择：格 = 一个自然日（本地日，与宿主分桶口径一致），强度 = 当日 token 总量。
          // 格边长 20px + 间距 4px：单格明显变大，7 行格网高 164px（原 15px 时为 123px），整块也更舒展。
          // 上限 **20 周**：本块与图表/模型列表同为 `usage-statistics-region` 的子块，内容宽实测 484px
          // （region 外框 530 − region padding 12×2 − 本块 padding 10×2 − 边框 2），20×20 + 19×4 = 476 恰好进；
          // 21 周需 500px 会溢出。数据不满时右侧留白（GitHub 新账号的稀疏日历同样表现），
          // **不拉伸填满**——试过 flex 铺满，格子会变成 82×10 的细长条，热力图的可读性依赖方格。
          // 打卡图是 24 列，同样的 484px 预算下 20px 格需 24×20 + 23×4 = 572px 会溢出 88px，
          // 故小时维度专用 16px 格：24×16 + 23×4 = 476 恰好进（与日视图同一套约束算法）。
          const HEAT_CELL = 20
          const HEAT_GAP = 4
          const HEAT_MAX_WEEKS = 20
          const PUNCH_CELL = 16
          // 文案走词典，星期/月份名走 Intl（与仓库既有 toLocaleString 用法同源），避免 19 个一次性死键。
          const heatLocale = currentUiLocale() === 'zh' ? 'zh-CN' : 'en-US'
          // 快照可能同毫秒更新，不能仅按 updatedAt 命中。每个面板只保留当前快照的派生数据。
          const cached = usageDataCacheRef.current
          if (!cached || cached.usage !== usage || cached.project !== usageProject || cached.locale !== heatLocale || cached.day !== todayDayKey) {
            const heatFormatMonth = (date) => date.toLocaleDateString(heatLocale, { month: 'short' })
            const heatDayKeys = Object.keys(usage?.days || {}).filter((key) => parseLocalDayKey(key) !== null)
            const heatTotalsByDay = new Map()
            for (const key of heatDayKeys) {
              const totals = usageTotalsFor(key)
              heatTotalsByDay.set(key, { total: usageSegments.reduce((sum, [metricName]) => sum + usageValue(totals, metricName), 0), steps: Number(totals.steps || 0) })
            }
            const heatDays = []
            const heatToday = new Date()
            heatToday.setHours(0, 0, 0, 0)
            if (heatDayKeys.length > 0) {
              const earliest = heatDayKeys.map(parseLocalDayKey).reduce((min, date) => (date < min ? date : min))
              const thisMonday = new Date(heatToday)
              thisMonday.setDate(thisMonday.getDate() - ((thisMonday.getDay() + 6) % 7))
              const floor = new Date(thisMonday)
              floor.setDate(floor.getDate() - ((HEAT_MAX_WEEKS - 1) * 7))
              const earliestMonday = new Date(earliest)
              earliestMonday.setDate(earliestMonday.getDate() - ((earliestMonday.getDay() + 6) % 7))
              const start = earliestMonday < floor ? floor : earliestMonday
              for (const cursor = new Date(start); cursor <= heatToday; cursor.setDate(cursor.getDate() + 1)) heatDays.push(new Date(cursor))
            }
            const heatMax = heatDays.reduce((max, date) => Math.max(max, heatTotalsByDay.get(dateKey(date))?.total || 0), 0)
            const heatColumns = []
            for (let index = 0; index < heatDays.length; index += 7) {
              const columnDays = heatDays.slice(index, index + 7)
              const first = columnDays[0]
              const previous = index === 0 ? null : heatDays[index - 7]
              heatColumns.push({
                key: dateKey(first),
                // 列首月变化时才写标签，避免同一月份每列重复。
                monthLabel: previous !== null && previous.getMonth() === first.getMonth() ? '' : heatFormatMonth(first),
                days: columnDays,
              })
            }
            // 星期标签取固定参照周的周一..周日：行序恒定，与数据范围无关。
            const heatWeekdayReference = new Date(2024, 0, 1)
            const heatWeekdays = [0, 1, 2, 3, 4, 5, 6].map((row) => { const date = new Date(heatWeekdayReference); date.setDate(date.getDate() + row); return date.toLocaleDateString(heatLocale, { weekday: 'short' }) })
            const selectedProjects = new Set(usageProject === 'all'
              ? (usage?.projects || []).map((project) => project.id)
              : [usageProject])
            // ── 打卡图（星期 × 小时）数据面 ──
            // `usage.hours` 由宿主按客户端时区把同一批小时桶折成「本地星期 × 本地小时」，
            // 与日视图同源、零新增持久化字段。格 = 该时段累计 token，行 = 周一..周日，列 = 0..23 时。
            const hourTotalsFor = (bucket) => {
              const totals = usageProject === 'all' ? bucket.totals : (bucket.projects || []).find((project) => project.id === usageProject)?.totals
              return totals || { steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
            }
            const punchBuckets = Array.isArray(usage?.hours) ? usage.hours : []
            const punchBySlot = new Map()
            for (const bucket of punchBuckets) {
              const weekday = Number(bucket?.weekday)
              const hour = Number(bucket?.hour)
              if (!Number.isInteger(weekday) || !Number.isInteger(hour) || weekday < 0 || weekday > 6 || hour < 0 || hour > 23) continue
              const totals = hourTotalsFor(bucket)
              punchBySlot.set(`${weekday}-${hour}`, {
                total: usageSegments.reduce((sum, [metricName]) => sum + usageValue(totals, metricName), 0),
                steps: Number(totals.steps || 0),
              })
            }
            const punchValues = [...punchBySlot.values()]
            const punchMax = punchValues.reduce((max, entry) => Math.max(max, entry.total), 0)
            const emptyModelTotals = (id) => ({ id, steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
            const accumulateModelTotals = (buckets, model) => {
              const existing = buckets.get(model.id) || emptyModelTotals(model.id)
              existing.steps += model.totals.steps || 0
              existing.inputTokens += model.totals.inputTokens || 0
              existing.outputTokens += model.totals.outputTokens || 0
              existing.cacheReadTokens += model.totals.cacheReadTokens || 0
              existing.cacheWriteTokens += model.totals.cacheWriteTokens || 0
              buckets.set(model.id, existing)
            }
            const yesterdayKey = dateKey(recentUsageDay(1))
            const yesterdayModels = new Map()
            let firstDay = null
            let hasYesterday = false
            const modelTodayTotals = new Map()
            const modelWeekTotals = new Map()
            const modelAllTotals = new Map()
            const weekDayKeys = new Set(Array.from({ length: 7 }, (_, offset) => dateKey(recentUsageDay(offset))))
            // 累计口径遍历宿主下发的全部日期键（可早于 7 天窗口）；周/今日按窗口命中累积。
            for (const [dayKey, source] of Object.entries(usage?.days || {})) {
              if (dayKey > todayDayKey || !parseLocalDayKey(dayKey)) continue
              if (usageProject === 'all' && source.totals && (!firstDay || dayKey < firstDay)) firstDay = dayKey
              const targets = [modelAllTotals]
              if (dayKey === yesterdayKey) targets.push(yesterdayModels)
              if (weekDayKeys.has(dayKey)) targets.push(modelWeekTotals)
              if (dayKey === todayDayKey) targets.push(modelTodayTotals)
              for (const project of source.projects || []) {
                if (!selectedProjects.has(project.id)) continue
                if (!firstDay || dayKey < firstDay) firstDay = dayKey
                if (dayKey === yesterdayKey && project.models?.length) hasYesterday = true
                for (const model of project.models || []) {
                  for (const buckets of targets) accumulateModelTotals(buckets, model)
                }
              }
            }
            usageDataCacheRef.current = {
              usage, project: usageProject, locale: heatLocale, day: todayDayKey,
              heatLabels: new Map(),
              rankings: new Map(), firstDay, yesterdayModels, hasYesterday,
              heatTotalsByDay,
              heatDays,
              heatMax,
              heatColumns,
              heatWeekdays,
              punchBuckets,
              punchBySlot,
              punchMax,
              modelTodayTotals,
              modelWeekTotals,
              modelAllTotals,
            }
          }
          const data = usageDataCacheRef.current
          // 切换窗口不重建热力图数据；悬浮和展开操作不重复遍历累计日期。
          if (data.chart?.range !== usageRange) {
            const usageDays = []
            if (usageRange === 'all') {
              // 只用所选项目最早的真实日期。空图保留今天占位，不宣称有记录。
              const earliest = data.firstDay ? parseLocalDayKey(data.firstDay) : usageToday
              for (const cursor = new Date(earliest); dateKey(cursor) <= todayDayKey; cursor.setDate(cursor.getDate() + 1)) {
                usageDays.push({ key: dateKey(cursor), label: `${cursor.getMonth() + 1}/${cursor.getDate()}` })
              }
            } else {
              for (let offset = Number(usageRange) - 1; offset >= 0; offset -= 1) {
                const date = recentUsageDay(offset)
                usageDays.push({ key: dateKey(date), label: `${date.getMonth() + 1}/${date.getDate()}` })
              }
            }
            const chartTotals = usageDays.map((day) => usageTotalsFor(day.key))
            const chartValues = chartTotals.map((totals) => usageSegments.reduce((sum, [metricName]) => sum + usageValue(totals, metricName), 0))
            const chartMax = chartValues.reduce((max, value) => Math.max(max, value), 1)
            const chartTicks = [chartMax, chartMax * 0.75, chartMax * 0.5, chartMax * 0.25, 0]
            // 宽窗口的列距与日期标签步长：柱列与日期轴共用 plotGap；标签锚定右端（今天必标）按步长抽稀。
            const plotGap = usageRange === '7' ? 'clamp(8px, 4%, 40px)'
              : usageDays.length <= 7 ? '8px' : usageDays.length <= 14 ? '3px' : usageDays.length <= 30 ? '2px' : `min(2px, ${35 / (usageDays.length - 1)}%)`
            const rangeLabelStride = usageRange === 'all' ? Math.max(1, Math.ceil(usageDays.length / 8)) : (usageRange === '14' ? 2 : usageRange === '30' ? 5 : 1)
            const todayTotals = usageTotalsFor(todayDayKey)
            const rangeTotals = chartTotals.reduce((total, source) => {
              total.steps += source.steps || 0
              total.inputTokens += source.inputTokens || 0
              total.outputTokens += source.outputTokens || 0
              total.cacheReadTokens += source.cacheReadTokens || 0
              total.cacheWriteTokens += source.cacheWriteTokens || 0
              return total
            }, { steps: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
            const rangeDenominator = rangeTotals.inputTokens + rangeTotals.cacheReadTokens + rangeTotals.cacheWriteTokens
            rangeTotals.cacheHitRate = rangeDenominator === 0 ? 0 : rangeTotals.cacheReadTokens / rangeDenominator
            const chartTotal = chartValues.reduce((a, b) => a + b, 0)
            data.chart = { range: usageRange, usageDays, chartTotals, chartValues, chartTotal, chartMax, chartTicks, plotGap, rangeLabelStride, todayTotals, rangeTotals }
          }
          const { usageDays, chartTotals, chartValues, chartTotal, chartMax, chartTicks, plotGap, rangeLabelStride, todayTotals, rangeTotals } = data.chart
          const punchHourLabels = (hour) => (hour % 3 === 0 ? String(hour).padStart(2, '0') : '')
          const {
            heatTotalsByDay,
            heatDays,
            heatMax,
            heatColumns,
            heatWeekdays,
            punchBuckets,
            punchBySlot,
            punchMax,
            modelTodayTotals,
            modelWeekTotals,
            modelAllTotals,
          } = data
          const scopedModelTotals = modelScope === 'today' ? modelTodayTotals : modelScope === 'all' ? modelAllTotals : modelWeekTotals
          const rangeHint = id => {
            if (id === 'all' && !data.firstDay) return translate('usage.noDates')
            const start = id === 'all' ? data.firstDay : dateKey(recentUsageDay(Number(id) - 1))
            const ordinal = key => Date.parse(key + 'T00:00:00Z') / 86400000
            return translate('usage.dates', { start, end: todayDayKey, count: ordinal(todayDayKey) - ordinal(start) + 1 })
          }
          const summaryItems = (totals) => [
            ['usage.total', tokenValue(usageValue(totals, 'inputTokens') + usageValue(totals, 'outputTokens') + usageValue(totals, 'cacheTokens'))],
            ...usageSegments.map(([metricName, label]) => [label, tokenValue(usageValue(totals, metricName))]),
            ['usage.steps', formatUsageValue(totals.steps, 'steps')],
            ['usage.hitRate', formatUsageValue(totals.cacheHitRate, 'cacheHitRate')],
          ]
          const usageCardStyle = { padding: '10px', borderRadius: '8px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', color: 'var(--dsw-alias-label-primary)' }
          const summaryBlock = (id, title, totals) => React.createElement('div', { 'data-testid': `usage-period-${id}`, title: id === 'range' ? rangeHint(usageRange) : todayDayKey, style: usageCardStyle },
            React.createElement('div', { style: { fontSize: '12px', fontWeight: 700, marginBottom: '5px' } }, translate(title)),
            summaryItems(totals).map(([label, value], index) => React.createElement('div', { key: label, 'data-testid': `usage-summary-${id}-${index}`, style: { display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '4px 0', fontSize: '12px', borderTop: index === 0 ? 0 : '1px solid var(--dsw-alias-border-l1)' } },
              React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, translate(label)),
              React.createElement('span', { style: { fontWeight: 650, minWidth: 0, overflowWrap: 'anywhere', textAlign: 'end' } }, value)))
          )
          const rankModels = buckets => [...buckets.values()].sort((a, b) => modelTotalTokens(b) - modelTotalTokens(a) || b.steps - a.steps || a.id.localeCompare(b.id))
          if (!data.rankings.has(modelScope)) data.rankings.set(modelScope, rankModels(scopedModelTotals))
          const sortedModels = data.rankings.get(modelScope)
          const rankDetail = (id, rank) => {
            if (modelScope !== 'today') return undefined
            if (!data.yesterdayRanks) data.yesterdayRanks = new Map(rankModels(data.yesterdayModels).map((m, i) => [m.id, i + 1]))
            const before = data.yesterdayRanks.get(id)
            const today = translate('usage.rank.today', { rank })
            if (!before) return today + ' · ' + translate(data.hasYesterday ? 'usage.rank.new' : 'usage.rank.missing')
            const delta = before - rank
            return [today, translate('usage.rank.yesterday', { rank: before }), translate(delta > 0 ? 'usage.rank.up' : delta < 0 ? 'usage.rank.down' : 'usage.rank.same', { count: Math.abs(delta) })].join(' · ')
          }
          const visibleModels = modelsOpen ? sortedModels : sortedModels.slice(0, 3)
          const hiddenModelCount = Math.max(0, sortedModels.length - 3)
          // 条长和占比使用同一分母，展开更多行不会改变比例。
          const rankedTotal = sortedModels.reduce((sum, model) => sum + modelTotalTokens(model), 0)
          const rankLabels = ['usage.rank.identity', 'usage.input', 'usage.output', 'usage.cache', 'usage.total', 'usage.rank.share', 'usage.rank.steps', 'usage.rank.rate']

          const usageFailures = Array.isArray(usage?.failedSessions) ? usage.failedSessions : []
          const usageSuccessfulSessions = Number.isFinite(Number(usage?.successfulSessions))
            ? Number(usage.successfulSessions)
            : Math.max(0, Number(usage?.indexedSessions || 0) - usageFailures.filter((failure) => failure && failure.stale === true).length)
          // 失败集合指纹：id+错误码排序后拼串（不排序则宿主列表顺序变化就会误判为新失败）。
          // 关闭告警时把这个指纹写进 localStorage，之后只有**同一组**失败被静音；一旦出现新的
          // 失败会话（增删/换码，如这次读不动的旧日志被修好、或又冒出别的坏会话）指纹即变，
          // 告警自动重新出现——避免「关一次就永远看不到新问题」。
          const usageFailureFingerprint = usageFailures
            .map((failure) => `${failure && typeof failure.id === 'string' ? failure.id : ''}\u0000${failure && typeof failure.code === 'string' ? failure.code : ''}`)
            .sort()
            .join('\u0001')
          const usageFailureWarning = usageFailures.length === 0 || usageFailureDismissed === usageFailureFingerprint
            ? null
            : React.createElement('div', { 'data-testid': 'usage-failure-warning', style: { marginTop: '10px', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--dsh-svc-warning)', background: 'var(--dsh-svc-raised-bg)', color: 'var(--dsh-svc-text)' } },
                React.createElement('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '8px' } },
                  React.createElement('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                    React.createElement('div', { style: { fontSize: '12px', lineHeight: 1.5, fontWeight: 650 } }, translate('usage.failures.global', { successful: usageSuccessfulSessions.toLocaleString(), failed: usageFailures.length.toLocaleString() })),
                    usageFailures.some((failure) => failure && failure.stale === true)
                      ? React.createElement('div', { style: { marginTop: '4px', fontSize: '12px', lineHeight: 1.5, color: 'var(--dsh-svc-text-muted)' } }, translate('usage.failures.staleHint'))
                      : null),
                  React.createElement('button', {
                    type: 'button',
                    'data-testid': 'usage-failure-dismiss',
                    'aria-label': translate('usage.failures.dismiss'),
                    title: translate('usage.failures.dismiss'),
                    style: { flex: 'none', background: 'transparent', border: 0, padding: '0 2px', cursor: 'pointer', color: 'var(--dsh-svc-text-muted)', fontSize: '16px', lineHeight: 1 },
                    onClick: () => {
                      setUsageFailureDismissed(usageFailureFingerprint)
                      try { localStorage.setItem(USAGE_FAILURE_DISMISS_KEY, usageFailureFingerprint) } catch (_) {}
                    },
                  }, controlGlyph('close'))),
                React.createElement('button', { type: 'button', 'data-testid': 'usage-failure-details-toggle', 'aria-expanded': String(usageFailureDetails), style: Object.assign({}, toggle, { marginTop: '5px', padding: 0 }), onClick: () => setUsageFailureDetails((value) => !value) }, controlGlyph('expand', usageFailureDetails), `${translate(usageFailureDetails ? 'usage.failures.hide' : 'usage.failures.show')}`),
                 usageFailureDetails
                  ? React.createElement('div', { 'data-testid': 'usage-failure-details', style: { display: 'grid', gap: '6px', marginTop: '8px' } },
                       usageFailures.map((failure, index) => {
                         const item = failure && typeof failure === 'object' ? failure : {}
                         return React.createElement('div', { key: `${String(item.id || 'unknown')}:${index}`, style: { padding: '7px 9px', borderRadius: '6px', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-card-bg)', fontSize: '12px', lineHeight: 1.5 } },
                          React.createElement('div', { style: { overflowWrap: 'anywhere' } }, `${translate('usage.failures.id')}: ${typeof item.id === 'string' && item.id !== '' ? item.id : '—'}`),
                          React.createElement('div', { style: { overflowWrap: 'anywhere' } }, `${translate('usage.failures.code')}: ${typeof item.code === 'string' && item.code !== '' ? item.code : '—'}`),
                          React.createElement('div', { style: { overflowWrap: 'anywhere', color: 'var(--dsh-svc-text-muted)' } }, `${translate('usage.failures.message')}: ${['format-migration-failed', 'session-read-failed', 'session-fold-failed'].includes(item.code) ? translate(`usage.failures.reason.${item.code}`) : typeof item.message === 'string' && item.message !== '' ? item.message : '—'}`),
                          React.createElement('div', { style: { marginTop: '2px', color: 'var(--dsh-svc-warning)' } }, translate(item.stale === true ? 'usage.failures.stale' : 'usage.failures.notStale')))
                       }))
                   : null)
          const usageRefreshStale = usageStale && usage !== null
            ? React.createElement('p', {
                'data-testid': 'usage-stale',
                role: 'status',
                style: Object.assign({}, hint, { margin: '0 0 8px', color: 'var(--dsw-alias-state-warn-primary)' }),
              }, translate('usage.refreshStale', { time: formatLocalDateTime(usage.updatedAt) || '—' }))
            : null
          // ── 日用量热力日历（卡片最下方）──
          // 承载「索引内全部日期」的长期视图：主图只画近 7 天，这里回答「哪天在烧、有没有断档」。
          // 随项目筛选联动（usageTotalsFor 已按 usageProject 取值），与上方各块口径一致。
          // 单独成块（而非塞进 usageBlock 的数组）是为了把嵌套压平——塞进去时括号层级过深，极易错配。
          const heatCellOutline = (hovered) => {
            if (hovered) return { outline: '1px solid var(--dsw-alias-label-primary)', outlineOffset: '1px' }
            // 今天格不常驻描边：主题色在浅色主题下读作一圈黑框，只在悬停时给临时反馈。
            return {}
          }
          // 每个图表只有一个 Tab 停靠点；方向键按日期/时段浏览，避免上百个 Tab 停靠点。
          const chartFocus = (id, testId, detail, first, columns) => ({
            'data-usage-focus': testId, role: 'img', tabIndex: first ? 0 : -1,
            onFocus: event => {
              const target = event.currentTarget
              if (target.matches && !target.matches(':focus-visible')) return
              const rect = target.getBoundingClientRect()
              chartTip.show(id, { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 },
                { testId, data: detail, target, estimate: { width: 230, height: testId === 'usage-tooltip' ? 230 : 86 } })
            },
            onBlur: () => chartTip.hide(id),
            onKeyDown: event => {
              const deltas = detail.kind === 'day'
                ? { ArrowRight: 7, ArrowLeft: -7, ArrowDown: 1, ArrowUp: -1 }
                : { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }
              if (!Object.hasOwn(deltas, event.key) && event.key !== 'Home' && event.key !== 'End') return
              const el = event.currentTarget
              const nodes = Array.from(el.closest('.dshsvc-statistics').querySelectorAll(`[data-usage-focus="${testId}"]`))
              const idx = event.key === 'Home' ? 0 : event.key === 'End' ? nodes.length - 1 : nodes.indexOf(el) + deltas[event.key]
              event.preventDefault()
              nodes[idx]?.focus()
            },
          })
          const activeHeatId = chartTip.tip && chartTip.tip.testId === 'usage-heatmap-tooltip' ? chartTip.tip.id : null
          const heatCellStyle = (date) => {
            const key = dateKey(date)
            const entry = heatTotalsByDay.get(key) || { total: 0, steps: 0 }
            const level = activityLevel(entry.total, heatMax)
            const labelKey = `${rawTokens}:${key}`
            if (!data.heatLabels.has(labelKey)) {
              const day = date.toLocaleDateString(heatLocale, { month: 'short', day: 'numeric' })
              data.heatLabels.set(labelKey, translate('usage.heatmap.cell', { date: day, total: formatTokenValue(entry.total), steps: Number(entry.steps || 0).toLocaleString() }))
            }
            const label = data.heatLabels.get(labelKey)
            const id = `heat-${key}`
            const tip = chartTip.bind({
              id,
              testId: 'usage-heatmap-tooltip',
              data: { kind: 'day', key, total: entry.total, steps: Number(entry.steps || 0) },
              estimate: { width: 190, height: 86 },
            })
            return {
              key,
              'data-testid': `usage-heatmap-cell-${key}`,
              ...chartFocus(id, 'usage-heatmap-tooltip', { kind: 'day', key, total: entry.total, steps: Number(entry.steps || 0) }, date === heatDays[0], 7),
              'data-value': entry.total,
              'data-level': level,
              'aria-label': label,
              ...tip,
              style: {
                width: `${HEAT_CELL}px`,
                height: `${HEAT_CELL}px`,
                borderRadius: '4px',
                flex: 'none',
                cursor: entry.total > 0 ? 'pointer' : 'default',
                background: heatColors[level],
                boxShadow: heatBorder,
                ...heatCellOutline(activeHeatId === id),
              },
            }
          }
          // 打卡图格：行=星期、列=小时。小时维度用 16px 格（24 列在 484px 预算下的唯一解）。
          const punchCellStyle = (weekday, hour) => {
            const entry = punchBySlot.get(`${weekday}-${hour}`) || { total: 0, steps: 0 }
            const level = activityLevel(entry.total, punchMax)
            const label = translate('usage.heatmap.hourCell', { weekday: heatWeekdays[weekday], hour: String(hour).padStart(2, '0'), total: formatTokenValue(entry.total), steps: Number(entry.steps || 0).toLocaleString() })
            const id = `punch-${weekday}-${hour}`
            const tip = chartTip.bind({
              id,
              testId: 'usage-heatmap-tooltip',
              data: { kind: 'hour', weekday, hour, total: entry.total, steps: Number(entry.steps || 0) },
              estimate: { width: 190, height: 86 },
            })
            return {
              key: `${weekday}-${hour}`,
              'data-testid': `usage-punch-cell-${weekday}-${hour}`,
              ...chartFocus(id, 'usage-heatmap-tooltip', { kind: 'hour', weekday, hour, total: entry.total, steps: Number(entry.steps || 0) }, weekday === 0 && hour === 0, 24),
              'data-value': entry.total,
              'data-level': level,
              'aria-label': label,
              ...tip,
              style: {
                width: `${PUNCH_CELL}px`,
                height: `${PUNCH_CELL}px`,
                borderRadius: '3px',
                flex: 'none',
                cursor: entry.total > 0 ? 'pointer' : 'default',
                background: heatColors[level],
                boxShadow: heatBorder,
                ...heatCellOutline(activeHeatId === id),
              },
            }
          }
          const heatScopeTabs = React.createElement('div', { 'data-testid': 'usage-heatmap-scope-tabs', style: { display: 'flex', gap: '2px' } },
            ['day', 'hour'].map((scopeId) => React.createElement('button', {
              key: scopeId,
              type: 'button',
              'data-testid': `usage-heatmap-scope-${scopeId}`,
              style: Object.assign({}, compactTab, heatScope === scopeId ? inlineTabActive : { color: 'var(--dsw-alias-label-secondary)', borderBottom: '2px solid transparent' }),
              onClick: () => setHeatScope(scopeId),
            }, translate(`usage.heatmap.scope.${scopeId}`))))
          // 打卡图：7 行（周一..周日）× 24 列（0..23 时），每 3 小时标一次刻度减少拥挤。
          const punchGrid = heatScope === 'hour' && React.createElement('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-start', overflowX: 'auto', paddingBottom: '2px' } },
            React.createElement('div', { 'aria-hidden': 'true', style: { display: 'flex', flexDirection: 'column', gap: `${HEAT_GAP}px`, flex: 'none', paddingTop: '19px' } },
              heatWeekdays.map((label, row) => React.createElement('div', { key: row, style: { height: `${PUNCH_CELL}px`, fontSize: '12px', lineHeight: `${PUNCH_CELL}px`, color: 'var(--dsw-alias-label-secondary)' } }, label))),
            React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: `${HEAT_GAP}px`, minWidth: 0, flex: 'none' } },
              React.createElement('div', { 'aria-hidden': 'true', style: { display: 'flex', gap: `${HEAT_GAP}px`, height: '15px' } },
                Array.from({ length: 24 }, (_, hour) => React.createElement('div', { key: `hour-${hour}`, style: { width: `${PUNCH_CELL}px`, flex: 'none', fontSize: '12px', lineHeight: '15px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap' } }, punchHourLabels(hour)))),
              React.createElement('div', { 'data-testid': 'usage-punch-grid', role: 'group', 'aria-label': translate('usage.heatmap.hourGridLabel'), style: { display: 'flex', flexDirection: 'column', gap: `${HEAT_GAP}px` } },
                [0, 1, 2, 3, 4, 5, 6].map((weekday) => React.createElement('div', { key: weekday, style: { display: 'flex', gap: `${HEAT_GAP}px` } },
                  Array.from({ length: 24 }, (_, hour) => React.createElement('div', punchCellStyle(weekday, hour))))))))
          const calendarStats = heatScope !== 'hour' && heatDays.length ? (() => {
            let active = 0, peakDay = '', peak = 0
            for (const date of heatDays) {
              const key = dateKey(date)
              const day = heatTotalsByDay.get(key)
              if (!day) continue
              if (day.total > 0 || day.steps > 0) active++
              if (day.total > peak) { peak = day.total; peakDay = key }
            }
            return React.createElement('div', { 'data-testid': 'usage-calendar-stats', style: { display: 'flex', gap: '12px 22px', alignItems: 'center', flexWrap: 'wrap', fontVariantNumeric: 'tabular-nums', fontSize: '13px' } },
              React.createElement('span', null, translate('usage.calendar.active', { count: active })),
              peakDay ? React.createElement('span', null, translate('usage.calendar.peak', { date: peakDay }), ' ', React.createElement('strong', null, tokenValue(peak))) : null)
          })() : null
          const heatmapBlock = (heatDays.length === 0 && punchBuckets.length === 0) ? null : React.createElement('div', {
            key: 'usage-heatmap',
            'data-testid': 'usage-heatmap',


            style: { marginTop: '16px', padding: '16px', borderRadius: '12px', background: 'var(--dsh-svc-card-bg)', border: '1px solid var(--dsw-alias-border-l1)' },
          },
          React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap', marginBottom: '8px' } },
            React.createElement('div', { 'data-testid': 'usage-heatmap-title', style: { fontSize: '16px', fontWeight: 600 } }, translate(heatScope === 'hour' ? 'usage.heatmap.hourTitle' : 'usage.heatmap.title')),
            heatScopeTabs),
          heatScope === 'hour' ? punchGrid : React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '16px' } },
            React.createElement('div', { style: { display: 'flex', minWidth: 0, gap: '8px', alignItems: 'flex-start', overflowX: 'auto', paddingBottom: '2px' } },
            // 星期标签列（周一..周日，与列内行序一致）；隔行写字（周一/三/五/日），格变大后 11px 文字不挤。
            React.createElement('div', { 'aria-hidden': 'true', style: { display: 'flex', flexDirection: 'column', gap: `${HEAT_GAP}px`, flex: 'none', paddingTop: '19px' } },
              heatWeekdays.map((label, row) => React.createElement('div', { key: row, style: { height: `${HEAT_CELL}px`, fontSize: '12px', lineHeight: `${HEAT_CELL}px`, color: 'var(--dsw-alias-label-secondary)' } }, row % 2 === 0 ? label : ''))),
            React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: `${HEAT_GAP}px`, minWidth: 0, flex: 'none' } },
              // 月份标签行：与列一一对齐（仅月首列有文字，其余留空占位保持列宽）。
              React.createElement('div', { 'aria-hidden': 'true', style: { display: 'flex', gap: `${HEAT_GAP}px`, height: '15px' } },
                heatColumns.map((column) => React.createElement('div', { key: `month-${column.key}`, style: { width: `${HEAT_CELL}px`, flex: 'none', fontSize: '12px', lineHeight: '15px', color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'nowrap' } }, column.monthLabel))),
              React.createElement('div', { 'data-testid': 'usage-heatmap-grid', role: 'group', 'aria-label': translate('usage.heatmap.gridLabel'), style: { display: 'flex', gap: `${HEAT_GAP}px` } },
                heatColumns.map((column) => React.createElement('div', { key: column.key, style: { display: 'flex', flexDirection: 'column', gap: `${HEAT_GAP}px`, flex: 'none' } },
                  column.days.map((date) => React.createElement('div', heatCellStyle(date)))))))), calendarStats),
          React.createElement('div', { style: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '5px', marginTop: '8px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
            React.createElement('span', null, translate('usage.heatmap.less')),
            heatColors.map((background, level) => React.createElement('span', { key: level, 'data-testid': `usage-heatmap-legend-${level}`, style: { width: '12px', height: '12px', borderRadius: '3px', background, boxShadow: heatBorder } })),
            React.createElement('span', null, translate('usage.heatmap.more'))),
          chartTip.tip && chartTip.tip.testId === 'usage-heatmap-tooltip'
            ? React.createElement(ChartTooltip, { tip: chartTip.tip, testId: 'usage-heatmap-tooltip' }, (() => {
                const tipData = chartTip.tip.data || {}
                const tokenUnit = translate('usage.tooltip.unit.token')
                const stepUnit = translate('usage.tooltip.unit.steps')
                const header = tipData.kind === 'hour'
                  ? translate('usage.heatmap.hourHeader', { weekday: heatWeekdays[tipData.weekday], hour: String(tipData.hour).padStart(2, '0') })
                  : String(tipData.key || '')
                const total = Number(tipData.total || 0)
                const steps = Number(tipData.steps || 0)
                return [
                  chartTooltipHeader(header),
                  chartTooltipRow(translate('usage.heatmap.tokens'), `${formatTokenValue(total)} ${tokenUnit}`, { color: 'var(--dsh-svc-success)', bold: true }),
                  chartTooltipRow(translate('usage.heatmap.steps'), `${steps.toLocaleString()} ${stepUnit}`),
                ]
              })())
            : null)

          const USAGE_PROJECT_COLLAPSED_LIMIT = 5
          const rawVisibleProjects = usage && Array.isArray(usage.projects)
            ? usage.projects.filter((project) => project.missing !== true)
            : []
          const usageHasActivity = (totals) => {
            if (!totals || typeof totals !== 'object') return false
            return Number(totals.steps || 0) > 0
              || Number(totals.inputTokens || 0) + Number(totals.outputTokens || 0) + Number(totals.cacheReadTokens || 0) + Number(totals.cacheWriteTokens || 0) > 0
          }
          // 优先使用宿主下发的精确小时级 lastUsedAt；若连接旧宿主未提供该字段，则按 usage.days 兜底推算最近有统计的日期。
          const fallbackProjectLastUsed = new Map()
          if (rawVisibleProjects.some((project) => typeof project.lastUsedAt !== 'number' || !Number.isFinite(project.lastUsedAt))) {
            for (const [dayKey, bucket] of Object.entries(usage?.days || {})) {
              const dayTime = Date.parse(`${dayKey}T00:00:00.000Z`)
              if (!Number.isFinite(dayTime)) continue
              for (const entry of (Array.isArray(bucket?.projects) ? bucket.projects : [])) {
                if (!usageHasActivity(entry?.totals)) continue
                if (dayTime > (fallbackProjectLastUsed.get(entry.id) || 0)) fallbackProjectLastUsed.set(entry.id, dayTime)
              }
            }
          }
          const projectRecency = (project) => (typeof project.lastUsedAt === 'number' && Number.isFinite(project.lastUsedAt))
            ? project.lastUsedAt
            : (fallbackProjectLastUsed.get(project.id) || 0)
          const sortedUsageProjects = [...rawVisibleProjects].sort((a, b) =>
            (projectRecency(b) - projectRecency(a))
            || String(a.title || '').localeCompare(String(b.title || ''))
            || String(a.id || '').localeCompare(String(b.id || '')))
          // 同名项目先看最短可辨识的目录后缀；路径缺失或相同时才使用 ID。
          const names = new Map()
          for (const project of sortedUsageProjects) {
            if (!names.has(project.title)) names.set(project.title, [])
            names.get(project.title).push(project)
          }
          const projectLabel = project => {
            const { title, path, id } = project
            const peers = names.get(title)
            if (peers.length === 1) return title
            const parts = typeof path === 'string' ? path.split('/').filter(Boolean) : []
            for (let length = 1; length <= parts.length; length++) {
              const suffix = parts.slice(-length).join('/')
              if (peers.some(other => other !== project && String(other.path || '').split('/').filter(Boolean).slice(-length).join('/') === suffix)) continue
              return parts.at(-1) === title ? suffix : `${title} · ${suffix}`
            }
            const key = String(id)
            let length = 4
            while (length < key.length && peers.some(other => other !== project && String(other.id).endsWith(key.slice(-length)))) length++
            return `${title} · ${key.slice(-length)}`
          }
          const canCollapseUsageProjects = sortedUsageProjects.length > USAGE_PROJECT_COLLAPSED_LIMIT
          let visibleUsageProjects = sortedUsageProjects
          if (canCollapseUsageProjects && !usageProjectsExpanded) {
            const topProjects = sortedUsageProjects.slice(0, USAGE_PROJECT_COLLAPSED_LIMIT)
            const selectedProject = usageProject !== 'all' && !topProjects.some((project) => project.id === usageProject)
              ? sortedUsageProjects.find((project) => project.id === usageProject)
              : null
            // 折叠态若当前选中项目原本位于折叠区，则将其前置到紧邻「全部项目」的位置，窄屏横滑时无需滑动即可直接看到当前筛选。
            visibleUsageProjects = selectedProject
              ? [selectedProject, ...sortedUsageProjects.slice(0, USAGE_PROJECT_COLLAPSED_LIMIT - 1)]
              : topProjects
          }
          const hiddenUsageProjectCount = sortedUsageProjects.length - visibleUsageProjects.length
          const formatHint = translate(rawTokens ? 'usage.showCompact' : 'usage.showRaw')
          const formatToggle = React.createElement('button', {
            type: 'button', className: 'dshsvc-token-format', 'data-testid': 'usage-token-format',
            'data-compact': String(!rawTokens), title: formatHint, 'aria-label': `${formatTokenValue(10000)} · ${formatHint}`,
            onClick: () => {
              setRawTokens(!rawTokens)
              chartTip.hide()
              try { localStorage.setItem(USAGE_FORMAT_KEY, rawTokens ? 'compact' : 'raw') } catch (_) {}
            },
          }, formatTokenValue(10000), React.createElement('span', { 'aria-hidden': true, style: { fontSize: '13px' } }, '⇄'))
          const hasProjects = Array.isArray(usage?.projects) && usage.projects.length > 0

          return React.createElement('div', { key: 'usage-section', 'data-testid': 'usage-card', style: card },
            hasProjects
              ? React.createElement('div', {
                  'data-testid': 'usage-project-tabs',
                  className: 'dshsvc-usage-projects',
                  style: { marginBottom: '12px', borderBottom: '1px solid var(--dsw-alias-border-l1)' },
                },
                  React.createElement('div', {
                    'data-testid': 'usage-project-tabs-row',
                    'data-expanded': String(usageProjectsExpanded),
                    className: 'dshsvc-usage-projects-row',
                  },
                    React.createElement('div', { 'data-testid': 'usage-project-tabs-list', className: 'dshsvc-usage-project-list' },
                      React.createElement('button', { type: 'button', 'data-testid': 'usage-project-tab-all', 'aria-pressed': usageProject === 'all', className: 'dshsvc-usage-project-tab', style: Object.assign({}, inlineTab, usageProject === 'all' ? inlineTabActive : { color: 'var(--dsw-alias-label-secondary)', borderBottom: '2px solid transparent' }), onClick: () => setUsageProject('all') }, translate('usage.allProjects')),
                      // 项目文件夹已删除的条目不再提供入口（其用量仍计入「全部」总量与热力图）；默认按最近有统计排序，超出上限时折叠并以 +N 标识。
                      visibleUsageProjects.map((project) => React.createElement('button', { key: project.id, type: 'button', 'data-testid': `usage-project-tab-${project.id}`, className: 'dshsvc-usage-project-tab', title: names.get(project.title).length > 1 ? `${project.path || project.title} · ${project.id}` : project.title, 'aria-pressed': usageProject === project.id, style: Object.assign({}, inlineTab, usageProject === project.id ? inlineTabActive : { color: 'var(--dsw-alias-label-secondary)', borderBottom: '2px solid transparent' }), onClick: () => setUsageProject(project.id) }, projectLabel(project)))),
                    canCollapseUsageProjects
                      ? React.createElement('button', {
                          type: 'button',
                          'data-testid': 'usage-project-tabs-toggle',
                          'data-hidden-count': hiddenUsageProjectCount,
                          'aria-expanded': String(usageProjectsExpanded),
                          'aria-label': usageProjectsExpanded ? translate('usage.projects.collapseHint') : translate('usage.projects.expand', { count: hiddenUsageProjectCount }),
                          title: usageProjectsExpanded ? translate('usage.projects.collapseHint') : translate('usage.projects.expand', { count: hiddenUsageProjectCount }),
                          className: 'dshsvc-usage-project-toggle',
                          onClick: () => setUsageProjectsExpanded((value) => !value),
                        }, usageProjectsExpanded ? translate('usage.projects.collapse') : `+${hiddenUsageProjectCount}`)
                      : null))
              : null,
            usageRefreshStale,
            usageFailureWarning,
            usage && usage.indexedSessions > 0
              ? React.createElement('div', { 'data-testid': 'usage-statistics-region', className: 'dshsvc-statistics', style: { marginTop: '4px', background: 'transparent', padding: 0 } },
                  React.createElement('div', { 'data-testid': 'usage-region-header', className: 'dshsvc-usage-header', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
                    React.createElement('div', { style: { display: 'flex', gap: '14px', flexWrap: 'wrap', fontSize: '11px' } },
                      usageSegments.map(([, label, color]) => React.createElement('span', { key: label, style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                        React.createElement('span', { style: { width: '9px', height: '9px', borderRadius: '2px', background: color } }),
                        translate(label)))),
                    React.createElement('div', { className: 'dshsvc-usage-actions' },
                      React.createElement('div', { 'data-testid': 'usage-range-tabs', className: 'dshsvc-usage-ranges' },
                        ['7', '14', '30', 'all'].map((rangeId) => React.createElement('button', {
                          key: rangeId,
                          type: 'button',
                          'data-testid': `usage-range-${rangeId}`, title: rangeHint(rangeId),
                          style: Object.assign({}, compactTab, usageRange === rangeId ? inlineTabActive : { color: 'var(--dsw-alias-label-secondary)', borderBottom: '2px solid transparent' }),
                          'aria-pressed': usageRange === rangeId,
                          onClick: () => {
                            chartTip.hide()
                            setUsageRange(rangeId)
                          },
                        }, translate(`usage.range.tab.${rangeId}`)))),
                      React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', marginInlineStart: 'auto' } },
                        formatToggle,
                        refreshButtonNode({
                          testId: 'usage-refresh', className: 'dshsvc-usage-refresh',
                          title: translate(usageBusy ? 'usage.refreshing' : 'usage.refresh'),
                          phase: usageBusy ? 'spinning' : 'idle', onClick: refreshUsage, translate,
                        })))),
                  React.createElement('div', { 'data-testid': 'usage-chart', style: { position: 'relative', display: 'grid', gridTemplateColumns: `${Math.max(42, ...chartTicks.map(tick => formatTokenValue(tick).length * 7 + 13))}px minmax(0, 1fr)`, gridTemplateRows: '164px', alignContent: 'center', boxSizing: 'content-box', height: '180px', padding: '24px 10px 4px', borderRadius: '8px', background: 'var(--dsh-svc-raised-bg)', color: 'var(--dsw-alias-label-primary)', border: '1px solid var(--dsw-alias-border-l1)', borderBottom: '1px solid var(--dsw-alias-border-l2)' } },
                    React.createElement('div', { 'data-testid': 'usage-y-axis', 'aria-label': translate('usage.axis'), style: { position: 'relative', height: '144px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
                      chartTicks.map((tick, index) => React.createElement('span', { key: index, style: { position: 'absolute', right: '7px', top: `${index * 25}%`, transform: index === 4 ? 'translateY(-100%)' : 'translateY(-50%)' } }, formatTokenValue(tick)))),
                    React.createElement('div', { 'data-testid': 'usage-plot', style: { position: 'relative', height: '164px' } },
                      // 七天视图按绘图区宽度留白，较长时间窗口仍压缩列距。
                      // 柱列与日期轴必须用同一 gap，flex:1 列宽才能逐列对齐。
                      React.createElement('div', { style: { position: 'absolute', inset: '0 0 20px', display: 'flex', alignItems: 'end', gap: plotGap, borderBottom: '1px solid var(--dsw-alias-border-l2)' } },
                        chartTicks.map((_, index) => React.createElement('div', { key: index, 'data-testid': `usage-grid-${index}`, style: { position: 'absolute', left: 0, right: 0, top: `${index * 25}%`, borderTop: '1px solid var(--dsw-alias-border-l1)', pointerEvents: 'none' } })),
                        usageDays.map((day, index) => React.createElement('div', { key: day.key, ...chartFocus(day.key, 'usage-tooltip', { date: day.key, totals: chartTotals[index] }, index === 0, 1), 'aria-label': translate('usage.barDay', { day: day.label, total: formatTokenValue(chartValues[index]) }), style: { position: 'relative', zIndex: 1, flex: 1, minWidth: 0, alignSelf: 'end' } },
                          React.createElement('div', { 'data-testid': `usage-bar-${day.key}`, style: { height: `${Math.max(2, chartValues[index] / chartMax * 144)}px`, display: 'flex', flexDirection: 'column-reverse', justifyContent: 'flex-start', borderRadius: '4px 4px 0 0', overflow: 'hidden' } },
                            usageSegments.map(([metricName, label, color]) => {
                              const value = usageValue(chartTotals[index], metricName)
                              const segmentHeight = chartValues[index] === 0 ? 0 : value / chartValues[index] * 100
                              const segmentId = `${day.key}-${metricName}`
                              const active = chartTip.tip && chartTip.tip.testId === 'usage-tooltip' && (chartTip.tip.id === segmentId || chartTip.tip.id === day.key)
                              const segmentTip = chartTip.bind({
                                id: segmentId,
                                testId: 'usage-tooltip',
                                data: { date: day.key, totals: chartTotals[index] },
                                estimate: { width: 230, height: 230 },
                              })
                              return React.createElement('div', {
                                key: metricName,
                                'data-testid': `usage-segment-${segmentId}`,
                                'data-value': value,
                                ...segmentTip,
                                style: { height: `${segmentHeight}%`, minHeight: value > 0 ? '2px' : 0, background: color, opacity: chartTip.tip && chartTip.tip.testId === 'usage-tooltip' && !active ? 0.42 : 1, cursor: value > 0 ? 'pointer' : 'default', transition: 'opacity 120ms ease' },
                              })
                            }))))),
                      React.createElement('div', { 'data-testid': 'usage-x-axis', style: { position: 'absolute', left: 0, right: 0, bottom: '0', height: '20px', display: 'flex', gap: plotGap, alignItems: 'end' } },
                        // 标签锚定右端抽稀：今天必标，向左每 stride 列标一次（7 天逐日、14 天隔 2 天、30 天每 5 天、
                        // 累计最多显示 8 个标签）；空槽仍占位，日期轴与柱列逐列对齐。
                        usageDays.map((day, index) => React.createElement('div', { key: day.key, style: { flex: 1, minWidth: 0, textAlign: 'center', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, (usageDays.length - 1 - index) % rangeLabelStride === 0 ? day.label : ''))))),

                  // 可访问的文本图表摘要：视觉上不可见，屏幕阅读器可见（v0.39 确认规格）。
                  React.createElement('div', { 'data-testid': 'usage-chart-summary', style: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } },
                    translate(`usage.chartSummary.${usageRange}`, { total: formatTokenValue(chartTotal) })),
                  // 提示框追加三行汇总：token 总量 / 成功模型步骤 / 缓存命中率。
                  // 命中率取宿主已按当日桶加权的 cacheHitRate（比率不可跨桶相加，见知识库同名条目）；
                  // 旧宿主缺该字段时按同一加权式 ΣcacheRead ÷ Σ(input+cacheRead+cacheWrite) 回算。
                  chartTip.tip && chartTip.tip.testId === 'usage-tooltip'
                    ? React.createElement(ChartTooltip, { tip: chartTip.tip, testId: 'usage-tooltip' }, (() => {
                        const tipData = chartTip.tip.data || {}
                        const totals = tipData.totals || {}
                        const tokenUnit = translate('usage.tooltip.unit.token')
                        const stepUnit = translate('usage.tooltip.unit.steps')
                        const input = Number(totals.inputTokens || 0)
                        const output = Number(totals.outputTokens || 0)
                        const cacheRead = Number(totals.cacheReadTokens || 0)
                        const cacheWrite = Number(totals.cacheWriteTokens || 0)
                        const cacheTotal = cacheRead + cacheWrite
                        const totalValue = usageValue(totals, 'inputTokens') + usageValue(totals, 'outputTokens') + usageValue(totals, 'cacheTokens')
                        const denominator = input + cacheRead + cacheWrite
                        const hitRate = Number.isFinite(Number(totals.cacheHitRate))
                          ? Number(totals.cacheHitRate)
                          : (denominator === 0 ? 0 : cacheRead / denominator)
                        const steps = Number(totals.steps || 0)
                        const rows = [
                          chartTooltipHeader(translate('usage.tooltip.date', { date: tipData.date })),
                          chartTooltipRow(translate('usage.tooltip.label.input'), `${input.toLocaleString()} ${tokenUnit}`, { color: '#79aaf7', ariaLabel: translate('usage.tooltip.input', { value: input.toLocaleString() }) }),
                          chartTooltipRow(translate('usage.tooltip.label.output'), `${output.toLocaleString()} ${tokenUnit}`, { color: '#f1b35b', ariaLabel: translate('usage.tooltip.output', { value: output.toLocaleString() }) }),
                          chartTooltipRow(translate('usage.tooltip.label.cache'), `${cacheTotal.toLocaleString()} ${tokenUnit}`, { color: '#48c7b0', ariaLabel: translate('usage.tooltip.cache', { value: cacheTotal.toLocaleString() }) }),
                        ]
                        if (cacheWrite > 0) {
                          rows.push(
                            chartTooltipRow(translate('usage.tooltip.label.cacheRead'), `${cacheRead.toLocaleString()} ${tokenUnit}`, { color: '#48c7b0', indent: true, ariaLabel: translate('usage.tooltip.cacheRead', { value: cacheRead.toLocaleString() }) }),
                            chartTooltipRow(translate('usage.tooltip.label.cacheWrite'), `${cacheWrite.toLocaleString()} ${tokenUnit}`, { color: '#48c7b0', indent: true, ariaLabel: translate('usage.tooltip.cacheWrite', { value: cacheWrite.toLocaleString() }) }))
                        }
                        rows.push(
                          chartTooltipRow(translate('usage.tooltip.label.total'), `${totalValue.toLocaleString('en-US')} ${tokenUnit}`, { bold: true, ariaLabel: translate('usage.tooltip.total', { value: totalValue.toLocaleString('en-US') }) }),
                          chartTooltipRow(translate('usage.tooltip.label.steps'), `${steps.toLocaleString()} ${stepUnit}`, { ariaLabel: translate('usage.tooltip.steps', { value: steps.toLocaleString() }) }),
                          chartTooltipRow(translate('usage.tooltip.label.hitRate'), `${(hitRate * 100).toFixed(1)}%`, { ariaLabel: translate('usage.tooltip.hitRate', { value: (hitRate * 100).toFixed(1) + '%' }) }))
                        return rows
                      })())
                    : null,
                  React.createElement('div', { className: 'dshsvc-compare', 'data-testid': 'usage-compare' },
                    summaryBlock('today', 'usage.today', todayTotals),
                    summaryBlock('range', `usage.range.${usageRange}`, rangeTotals)),
                  React.createElement(UsageForecast, { usage, project: usageProject, cardStyle: usageCardStyle, formatTokens: formatTokenValue, rawTokens }),
                  React.createElement('div', { 'data-testid': 'usage-model-list', className: 'dshsvc-model-ranking', style: { marginTop: '16px', padding: '16px', borderRadius: '12px', background: 'var(--dsh-svc-card-bg)', border: '1px solid var(--dsw-alias-border-l1)' } },
                    React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' } },
                      React.createElement('div', null,
                        React.createElement('strong', { style: { color: 'var(--dsh-svc-text)', fontSize: '16px', marginInlineEnd: '12px' } }, translate('usage.rank.title')),
                        React.createElement('span', { 'data-testid': 'usage-model-sort-hint', style: { fontSize: '13px', color: 'var(--dsw-alias-label-secondary)' } }, translate(`usage.modelSortHint.${modelScope}`))),
                      React.createElement('div', { 'data-testid': 'usage-model-scope-tabs', style: { display: 'flex', gap: '2px' } },
                        ['today', 'week', 'all'].map((scopeId) => React.createElement('button', {
                          key: scopeId,
                          'data-testid': `usage-model-scope-${scopeId}`,
                          style: Object.assign({}, compactTab, modelScope === scopeId ? inlineTabActive : { color: 'var(--dsw-alias-label-secondary)', borderBottom: '2px solid transparent' }),
                          onClick: () => setModelScope(scopeId),
                        }, translate(`usage.modelScope.${scopeId}`))))),
                    React.createElement('div', { className: 'dshsvc-rank-columns dshsvc-rank-head' },
                      rankLabels.map(key => React.createElement('span', { key }, translate(key)))),
                    visibleModels.map((model, index) => {
                      const rankHint = rankDetail(model.id, index + 1)
                      const total = modelTotalTokens(model)
                      const fillWidth = `${Math.round(total / Math.max(1, rankedTotal) * 10000) / 100}%`
                      const share = formatSharePct(total, rankedTotal) ?? '—'
                      const cache = modelSegmentValue(model, 'cacheTokens')
                      const steps = Number(model.steps || 0).toLocaleString()
                      const hitRate = formatUsageValue(modelCacheHitRate(model), 'cacheHitRate')
                      const slash = model.id.indexOf('/')
                      const providerKey = slash > 0 ? model.id.slice(0, slash) : model.id
                      return React.createElement('div', { key: model.id, 'data-testid': `usage-model-row-${model.id}`, style: { padding: '8px 2px', borderTop: index === 0 ? 0 : '1px solid var(--dsw-alias-border-l1)' } },
                        React.createElement('div', { className: 'dshsvc-rank-columns' },
                          React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '7px', minWidth: 0, overflowWrap: 'anywhere' } },
                            features.modelProviderIcons === false ? null : modelIconNode(providerKey, 18, { flexShrink: 0 }, `usage-model-icon-${model.id}`),
                            React.createElement('span', { title: rankHint, className: rankHint ? 'dshsvc-number-hint' : undefined }, model.id)),
                          ...[model.inputTokens, model.outputTokens, cache, total].map((value, idx) =>
                            React.createElement('span', { key: rankLabels[idx + 1], style: { fontWeight: idx === 3 ? 650 : 500 } }, tokenValue(value))),
                          React.createElement('span', { 'data-testid': `usage-model-share-${model.id}` }, share),
                          React.createElement('span', null, steps), React.createElement('span', null, hitRate)),
                        rankHint ? React.createElement('div', { className: 'dshsvc-rank-touch', style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, rankHint) : null,
                        React.createElement('div', { 'data-testid': `usage-model-bar-${model.id}`, 'data-value': total, 'aria-label': translate(`usage.modelBar.${modelScope}`, { model: model.id, total: formatTokenValue(total) }), style: { height: '8px', borderRadius: '4px', marginTop: '6px', overflow: 'hidden', background: 'var(--dsw-alias-border-l1)' } },
                          React.createElement('div', { style: { display: 'flex', height: '100%', width: fillWidth } },
                            usageSegments.map(([metricName, , color]) => {
                              const value = modelSegmentValue(model, metricName)
                              return value > 0 ? React.createElement('div', { key: metricName, 'data-testid': `usage-model-segment-${model.id}-${metricName}`, style: { width: `${value / total * 100}%`, background: color } }) : null
                            }))),
                        React.createElement('details', { className: 'dshsvc-rank-compact' },
                          React.createElement('summary', null, `${translate('usage.rank.details')} · ${share} · ${hitRate}`),
                          translate('usage.modelLine', { steps, hitRate, input: formatTokenValue(model.inputTokens), output: formatTokenValue(model.outputTokens) }),
                          React.createElement('div', null, translate('usage.cache'), ' ', tokenValue(cache))))
                    }),
                    hiddenModelCount > 0 ? React.createElement('button', { style: Object.assign({}, toggle, { borderTop: '1px solid var(--dsw-alias-border-l1)', marginTop: '2px' }), 'aria-expanded': String(modelsOpen), onClick: () => setModelsOpen((value) => !value) }, controlGlyph('expand', modelsOpen), `${translate(modelsOpen ? 'usage.models.less' : 'usage.models.more', { count: hiddenModelCount })}`) : null),
                    // 热力日历是统计区（usage-statistics-region）的**同级子块**，与图表/汇总卡/模型列表同一容器、
                    // 同一内缩；此前误挂在 usage-card 上（跳过 region），导致它比上方各块宽 13px/侧而显得脱节。
                    heatmapBlock)
              : usage === null && usageError === null
                ? React.createElement('p', { style: hint }, translate('version.loading'))
                : React.createElement('p', { style: hint }, usageError || translate('usage.empty')),
            ...(usage && usage.indexedSessions > 0 ? [] : [React.createElement('div', { key: 'usage-refresh-fallback', style: row }, React.createElement('button', { className: svcButtonClass('neutral', 'sm'), 'data-variant': 'neutral', onClick: refreshUsage, disabled: usageBusy }, translate(usageBusy ? 'usage.refreshing' : 'usage.refresh')))]))
        }

        const renderDiagnostics = () => {
          // 诊断检查项行渲染（宿主检查项与客户端专属行共用）：主行=检查名+状态点，次行=详情；
          // 异常行（error/非 advisory warning）局部淡染强调，正常行低对比。
          const renderCheckRow = (check, detailText) => {
            const abnormal = check.status === 'error' || (check.status === 'warning' && check.advisory !== true)
            const dotColor = check.status === 'ok' ? 'var(--dsh-svc-success)' : check.status === 'warning' ? 'var(--dsh-svc-warning)' : check.status === 'info' ? 'var(--dsh-svc-info)' : 'var(--dsh-svc-danger)'
            return React.createElement('div', { key: check.id, 'data-testid': `health-check-${check.id}`, style: { display: 'flex', alignItems: 'flex-start', gap: '9px', padding: '12px 8px', borderRadius: abnormal ? '8px' : 0, minWidth: 0, overflowWrap: 'anywhere', borderTop: '1px solid var(--dsh-svc-border)', background: abnormal ? `color-mix(in srgb,${dotColor} 9%,transparent)` : 'transparent' } },
              React.createElement('span', { 'aria-hidden': 'true', style: { flex: 'none', width: '7px', height: '7px', ...fullRound('50%'), marginTop: '5px', background: dotColor } }),
              React.createElement('div', { style: { minWidth: 0, flex: 1 } },
                React.createElement('div', { style: { fontSize: '13px', fontWeight: abnormal ? 650 : 550, color: 'var(--dsh-svc-text)' } }, translate('health.check.' + check.id),
                  React.createElement('span', { style: { marginInlineStart: '8px', fontSize: '12px', color: 'var(--dsh-svc-text-muted)' } }, translate('health.overall.' + check.status))),
                React.createElement('div', { style: { fontSize: '12px', lineHeight: 1.5, marginTop: '4px', color: check.status === 'ok' ? 'var(--dsh-svc-text-muted)' : abnormal ? (check.status === 'error' ? 'var(--dsh-svc-danger)' : 'var(--dsh-svc-warning)') : 'var(--dsh-svc-text-muted)' } }, detailText)))
          }
          // 浏览器通知权限检查（客户端专属）：宿主看不到浏览器侧权限，故此行的数据源必须在客户端。
          // 语义：granted → ok；尚未授权（default）与被拒（denied）都是「通知不会响」= warning；
          // 浏览器不支持 → info（非用户可修的故障）。功能关闭时返回 null（整行不渲染）。
          // 刻意不进入 diagnostics.checks：概览可行动项与诊断标签 ⚠ 都只消费宿主下发的检查项，
          // 本行仅作诊断页内的可见性补足（被拒时静默失效才是真问题）。
          const notificationPermissionCheck = features.taskNotifications === false
            ? null
            : typeof Notification === 'undefined'
              ? { status: 'info', detail: translate('health.detail.notification-permission.unsupported') }
              : Notification.permission === 'granted'
                ? { status: 'ok', detail: translate('health.detail.notification-permission.granted') }
                : { status: 'warning', detail: translate(Notification.permission === 'denied' ? 'health.detail.notification-permission.denied' : 'health.detail.notification-permission.default') }
          const priority = check => check.status === 'error' ? 0 : check.status === 'warning' && !check.advisory ? 1 : 2
          const ordered = [...(diagnostics?.checks || [])].sort((a, b) => priority(a) - priority(b))
          const healthSummaryBlock = React.createElement('div', { 'data-testid': 'health-diagnostics-region', 'aria-busy': diagnosticsBusy, style: { ...displaySurface, background: 'var(--dsh-svc-card-bg)', padding: '16px', borderRadius: '12px' } },
            diagnosticsFailed ? React.createElement('p', { role: 'alert', 'data-testid': 'diagnostics-error', style: { ...hint, color: 'var(--dsh-svc-danger)' } }, translate(diagnostics ? 'health.stale' : 'health.failed')) : null,
            !diagnostics && (!diagnosticsFailed || diagnosticsBusy) ? React.createElement('p', { role: 'status', style: hint }, translate(diagnosticsBusy ? 'health.checking' : 'health.notRun')) : null,
            diagnostics ? React.createElement('div', { 'data-testid': 'diagnostics-summary', style: { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '12px' } },
              React.createElement('strong', { style: { fontSize: '16px', marginInlineEnd: 'auto' } }, translate('health.hostChecks'), ' · ', ordered.length),
              ...['error', 'warning', 'info', 'ok'].map(status => React.createElement('span', { key: status, 'data-testid': 'diagnostics-count-' + status, style: { ...svcBadgeStyle(status === 'ok' ? 'success' : status === 'error' ? 'danger' : status), fontVariantNumeric: 'tabular-nums' } },
                translate('health.overall.' + status), ' ', ordered.filter(check => check.status === status).length))) : null,
            // v0.39 用户复核：重新诊断按钮移入页面头右侧（SvcPageHeader action 位），此处不再独占一行。
            diagnostics && diagnostics.status !== 'ok'
              ? React.createElement('div', { style: { marginTop: '10px', padding: '9px 11px', borderRadius: '7px', background: diagnostics.status === 'error' ? 'rgba(211,51,51,0.1)' : 'rgba(198,128,0,0.12)', border: '1px solid ' + (diagnostics.status === 'error' ? 'rgba(211,51,51,0.3)' : 'rgba(198,128,0,0.3)') } },
                  React.createElement('div', { style: { fontSize: '12px', fontWeight: 700 } }, translate('health.alert.title')),
                  React.createElement('div', { style: hint }, translate('health.alert.diagnostics', { status: translate('health.overall.' + diagnostics.status) })))
              : null,
            diagnostics
              ? React.createElement('div', { 'data-testid': 'health-check-list', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,390px),1fr))', gap: '0 20px', marginTop: diagnostics.status !== 'ok' ? '8px' : 0, padding: '2px 0' } },
                  ...ordered.map(check => renderCheckRow(check, diagnosticDetail(check))),
                  // 浏览器通知权限（客户端专属检查行，追加在宿主检查项之后）：宿主看不到浏览器侧权限，
                  // 故不塞进 diagnostics.checks（那是宿主下发的结构化报告，客户端伪造会混淆数据来源），
                  // 也不进概览可行动项与标签 ⚠——只在诊断页呈现。
                  ...(notificationPermissionCheck === null
                    ? []
                    : [renderCheckRow(
                        { id: 'notification-permission', status: notificationPermissionCheck.status },
                        notificationPermissionCheck.detail)]))
              : null)
          // v1.3 插件健康检查：只显示异常插件（官方设置页已有完整插件清单与开关，不做重复清单）。
          // 检查项行内摘要把 failed/pending/informational 计数说清楚；这里列出每个异常插件的名字、
          // 错误原文/缺失依赖，并对失败插件提供「重新加载」两段式。
          const pluginIssues = Array.isArray(diagnostics?.pluginIssues) ? diagnostics.pluginIssues : []
          const pluginIssueBlock = pluginIssues.length === 0
            ? null
            : React.createElement('div', { 'data-testid': 'plugin-issue-list', style: { marginTop: '6px', padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-raised-bg)' } },
                pluginIssues.map((issue, index) => {
                  const failed = issue.phase === 'failed'
                  const informational = issue.phase === 'disposed' || issue.phase === 'unknown'
                  const phaseColor = failed ? 'var(--dsh-svc-danger)' : informational ? 'var(--dsh-svc-info)' : 'var(--dsh-svc-warning)'
                  const confirming = pluginConfirmEntry === issue.entryId
                  const busy = pluginBusyEntry === issue.entryId
                  return React.createElement('div', { key: issue.entryId, 'data-testid': `plugin-issue-${issue.entryId}`, style: { display: 'flex', alignItems: 'flex-start', gap: '9px', padding: '8px 2px', borderTop: index === 0 ? 0 : '1px solid var(--dsh-svc-border)' } },
                    React.createElement('span', { 'aria-hidden': 'true', style: { flex: 'none', width: '7px', height: '7px', ...fullRound('50%'), marginTop: '6px', background: phaseColor } }),
                    React.createElement('div', { style: { minWidth: 0, flex: 1 } },
                      React.createElement('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' } },
                        React.createElement('span', { style: { fontFamily: 'var(--ds-font-family-code, monospace)', fontSize: '12px', fontWeight: 600, overflowWrap: 'anywhere', color: 'var(--dsw-alias-label-primary)' } }, issue.moduleName),
                        React.createElement('span', { style: { fontSize: '11px', fontWeight: 650, color: phaseColor } }, translate('plugin.state.' + issue.phase))),
                      issue.error !== undefined && issue.error !== null
                        ? React.createElement('div', { style: { fontSize: '11px', marginTop: '3px', color: 'var(--dsh-svc-danger)', lineHeight: 1.5, overflowWrap: 'anywhere' } }, translate('plugin.error', { error: issue.error }))
                        : null,
                      issue.missingDeps !== undefined && issue.missingDeps.length > 0
                        ? React.createElement('div', { style: { fontSize: '11px', marginTop: '3px', color: 'var(--dsh-svc-warning)', lineHeight: 1.5, overflowWrap: 'anywhere' } }, translate('plugin.missingDeps', { deps: issue.missingDeps.join(', ') }))
                        : null,
                      failed
                        ? React.createElement('div', { style: { marginTop: '6px' } },
                            confirming
                              ? React.createElement('div', { style: { padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--dsw-alias-state-error-primary)', background: 'rgba(211,51,51,0.08)' } },
                                  React.createElement('p', { style: Object.assign({}, hint, { margin: '0 0 6px', color: 'var(--dsw-alias-state-error-primary)' }) }, translate('plugin.restartHint', { name: issue.moduleName })),
                                  React.createElement('div', { style: { display: 'flex', gap: '8px' } },
                                    React.createElement('button', { type: 'button', 'data-testid': `plugin-restart-confirm-${issue.entryId}`, className: svcButtonClass('danger', 'sm'), 'data-variant': 'danger', disabled: busy, onClick: () => restartPlugin(issue) }, translate(busy ? 'plugin.restarting' : 'plugin.restartConfirm')),
                                    React.createElement('button', { type: 'button', className: svcButtonClass('ghost', 'sm'), disabled: busy, onClick: () => { setPluginConfirmEntry(null); setPluginRestartError(null) } }, translate('plugin.restartCancel'))))
                              : React.createElement('button', { type: 'button', 'data-testid': `plugin-restart-${issue.entryId}`, className: svcButtonClass('dangerGhost', 'sm'), 'data-variant': 'dangerGhost', disabled: busy, onClick: () => { setPluginConfirmEntry(issue.entryId); setPluginRestartError(null) } }, translate(busy ? 'plugin.restarting' : 'plugin.restart')))
                        : null,
                      pluginRestartError ? React.createElement('p', { 'data-testid': 'plugin-restart-error', role: 'alert', style: Object.assign({}, hint, { margin: '4px 0 0', color: 'var(--dsw-alias-state-error-primary)' }) }, pluginRestartError) : null))
                }))
          const permissionNeedsRepair = permissionAbnormal > 0 || (permissionDeep && (permissionDeep.ownerIssues > 0 || permissionDeep.directoryModeIssues > 0 || permissionDeep.fileModeIssues > 0 || permissionDeep.unreadable > 0))
          const permissionBlock = permissions && permissions.supported === true
            ? React.createElement('div', { key: 'permissions-section', style: { ...displaySurface, marginTop: '16px', minWidth: 0, overflowWrap: 'anywhere' } },
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
                  React.createElement('div', { style: sectionTitle }, translate('permissions.title')),
                  React.createElement('button', {
                    type: 'button',
                    'data-testid': 'permissions-toggle',
                    'aria-expanded': String(permissionOpen),
                    onClick: () => setPermissionOpen((value) => !value),
                    className: svcButtonClass('ghost', 'sm'),
                    ...(permissionAbnormal > 0 ? { style: { color: 'var(--dsw-alias-state-warn-primary)' } } : {}),
                  }, controlGlyph('expand', permissionOpen), `${translate(permissionOpen ? 'permissions.hide' : 'permissions.show')}${permissionAbnormal > 0 ? ` · ${permissionAbnormal}` : ''}`)),
                permissionOpen
                  ? React.createElement('div', { style: Object.assign({}, displaySurface, { marginTop: '4px' }) },
                React.createElement('p', { style: hint }, translate('permissions.description')),
                permissionAbnormal > 0 ? React.createElement('div', { style: { marginTop: '8px', padding: '9px 11px', borderRadius: '7px', background: 'rgba(198,128,0,0.12)', border: '1px solid rgba(198,128,0,0.3)' } },
                  React.createElement('div', { style: { fontSize: '12px', fontWeight: 700 } }, translate('health.alert.title')),
                  React.createElement('div', { style: hint }, translate('permissions.summary.warning', { count: permissionAbnormal }))) : null,
                React.createElement('p', { style: Object.assign({}, hint, { fontWeight: 600, color: permissionAbnormal > 0 ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-label-primary)' }) }, translate(permissionAbnormal > 0 ? 'permissions.summary.warning' : 'permissions.summary.ok', { count: permissionAbnormal > 0 ? permissionAbnormal : permissions.items.length })),
                React.createElement('p', { style: Object.assign({}, hint, { fontWeight: 600 }) }, translate('permissions.target', { owner: permissions.targetOwner })),
                React.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
                  React.createElement('button', { className: svcButtonClass('neutral', 'sm'), onClick: () => setPermissionDetails((value) => !value) }, translate(permissionDetails ? 'permissions.hideDetails' : 'permissions.showDetails')),
                  React.createElement('button', { className: svcButtonClass('neutral', 'sm'), 'data-variant': 'neutral', onClick: deepCheckPermissions, disabled: permissionDeepBusy }, translate(permissionDeepBusy ? 'permissions.deepChecking' : 'permissions.deep'))),
                permissionDeep ? React.createElement('p', { style: hint }, translate('permissions.deepSummary', { scanned: permissionDeep.scanned, duration: permissionDeep.durationMs, owner: permissionDeep.ownerIssues, directories: permissionDeep.directoryModeIssues, files: permissionDeep.fileModeIssues, unreadable: permissionDeep.unreadable })) : null,
                permissionDetails ? React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,300px),1fr))', gap: '8px', marginTop: '8px' } },
                  permissions.items.map((item) => React.createElement('div', {
                    key: item.path,
                    style: { padding: '9px 10px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsh-svc-raised-bg)', color: 'var(--dsw-alias-label-primary)' },
                  },
                  React.createElement('div', { style: { fontSize: '12px', fontWeight: 600 } }, item.label),
                  React.createElement('div', { style: { fontFamily: 'monospace', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' } }, item.path),
                  React.createElement('div', { style: { fontFamily: 'monospace', fontSize: '12px', marginTop: '3px' } }, `${item.owner} · ${item.mode}`)))) : null,
                permissionConfirm
                  ? React.createElement('div', { style: { marginTop: '10px' } },
                      React.createElement('p', { style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-error-primary)' }) }, translate('permissions.confirmHint')),
                      React.createElement('div', { style: { display: 'flex', gap: '8px' } },
                        React.createElement('button', { className: svcButtonClass('danger', 'sm'), 'data-variant': 'danger', disabled: permissionBusy, onClick: repairPermissions }, translate(permissionBusy ? 'permissions.repairing' : 'permissions.confirm')),
                        React.createElement('button', { className: svcButtonClass('ghost', 'sm'), disabled: permissionBusy, onClick: () => setPermissionConfirm(false) }, translate('permissions.cancel'))))
                  : permissionNeedsRepair
                     ? React.createElement('button', { className: svcButtonClass('dangerGhost', 'sm'), style: { marginTop: '10px' }, 'data-variant': 'dangerGhost', disabled: permissionBusy, onClick: () => setPermissionConfirm(true) }, translate('permissions.repair'))
                     : null,
                permissionError ? React.createElement('p', { role: 'alert', style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-error-primary)' }) }, permissionError) : null)
                : null)
            : null

          const diagnosticsRecheckButton = React.createElement('button', { type: 'button', 'data-testid': 'diagnostics-recheck', 'data-variant': 'neutral', className: svcButtonClass('neutral', 'sm'), onClick: () => runDiagnostics(true), disabled: diagnosticsBusy }, translate(diagnosticsBusy ? 'health.checking' : diagnostics ? 'health.recheck' : 'health.check'))
          return React.createElement('div', { key: 'health-section', 'data-testid': 'health-card', style: card },
            // 区块标题与「重新诊断」同归健康诊断子页内，不再越级放到「维护」父页头。
            React.createElement(SvcSectionHeader, { title: translate('tabs.health'), action: diagnosticsRecheckButton }),
            healthSummaryBlock,
            pluginIssueBlock,
            permissionBlock)
        }

        const renderBackup = () => {
          // v0.45 进度显示：一根连续不清零的总进度条，按阶段加权映射——
          // 复制 0–30%（真实字节）、打包 30–70%（已写入归档字节 ÷ 源字节估算）、校验 70–95%（无细分信号，保持段起点）、发布 95–100%。
          // 校验/发布段的 95/100 差值在发布完成瞬间补满，避免打包估算误差导致条回退。
          const BACKUP_PHASE_STEP = { copy: 1, archive: 2, validate: 3, publish: 4 }
          const BACKUP_PHASE_ORDER = ['copy', 'archive', 'validate', 'publish']
          const backupProgressActive = backupBusy && backupProgress?.active === true
          const backupProgressPhase = backupProgressActive ? (backupProgress.phase || 'copy') : 'copy'
          const backupProgressStep = BACKUP_PHASE_STEP[backupProgressPhase] || 1
          const backupProgressPercent = (() => {
            if (!backupProgressActive) return 0
            const total = Number(backupProgress.totalBytes) || 0
            let raw
            if (backupProgressPhase === 'copy') raw = total > 0 ? Math.min(30, Math.floor(backupProgress.copiedBytes / total * 30)) : 0
            else if (backupProgressPhase === 'archive') {
              const ratio = total > 0 ? Math.min(1, Number(backupProgress.archiveBytes) / total) : 0
              raw = Math.min(70, 30 + Math.floor(ratio * 40))
            } else if (backupProgressPhase === 'validate') raw = 70
            else raw = 100
            // 单调守卫：只进不退（重试从 0 重跑或异常快照不回退条幅）。
            const shown = Math.max(backupProgressPercentRef.current, raw)
            backupProgressPercentRef.current = shown
            return shown
          })()
          const backupProgressDetail = !backupProgressActive ? ''
            : backupProgressPhase === 'copy'
              ? `${formatSize(backupProgress.copiedBytes)} / ${formatSize(backupProgress.totalBytes)}`
              : (backupProgress.archiveBytes > 0 ? formatSize(backupProgress.archiveBytes) : '')

          const backupItems = Array.isArray(backups?.items) ? backups.items : []
          const backupCount = backupItems.length
          const backupTotalBytes = Math.max(0, Number(backups?.totalBytes) || 0)
          const datedBackupEntries = backupItems
            .map((item) => ({ item, ts: item && item.createdAt ? new Date(item.createdAt).getTime() : NaN }))
            .filter((entry) => Number.isFinite(entry.ts) && entry.ts > 0)
          const latestBackupEntry = datedBackupEntries.reduce((best, entry) => (!best || entry.ts > best.ts ? entry : best), null)
          const latestBackupId = latestBackupEntry ? latestBackupEntry.item.id : (backupItems[0]?.id || null)
          const latestBackupTs = latestBackupEntry ? latestBackupEntry.ts : 0
          const backupAgeMs = latestBackupTs > 0 ? Math.max(0, Date.now() - latestBackupTs) : null
          const weekMs = 7 * 86400000
          // 摘要只保留「距 7 天」的状态文字；临近与超期才提色，正常态不抢视线。
          const backupWarning = backupAgeMs !== null && backupAgeMs >= 5 * 86400000
          const freshnessLabel = backupAgeMs === null ? null : translate(backupAgeMs >= weekMs
            ? 'overview.backup.freshStale' : backupWarning ? 'overview.backup.freshSoon' : 'overview.backup.freshOk')
          const backupLatestTimeLabel = latestBackupTs > 0 ? formatSessionTime(latestBackupTs, translate) : '—'
          const avgBackupBytes = backupCount > 0 ? Math.round(backupTotalBytes / backupCount) : 0

          // 版本分布统计（只统计带 dshVersion 的快照，不伪造未知版本）
          const versionCountMap = new Map()
          for (const item of backupItems) {
            if (item && typeof item.dshVersion === 'string' && item.dshVersion) {
              versionCountMap.set(item.dshVersion, (versionCountMap.get(item.dshVersion) || 0) + 1)
            }
          }
          const versionGroups = Array.from(versionCountMap.entries()).sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))

          // 三张摘要共用一块无边框底板，不再每张各套一层卡片。
          const backupKpiCard = { minWidth: 0, display: 'grid', alignContent: 'start', gap: '4px', overflowWrap: 'anywhere' }
          const backupKpiLabel = { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', fontWeight: 500 }
          const backupKpiValue = { fontSize: '21px', fontWeight: 650, lineHeight: 1.3, color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums' }
          const backupKpiSub = { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.45, fontVariantNumeric: 'tabular-nums' }

          const previewStyle = { ...hint, padding: '12px 14px', margin: '8px 0 10px', borderRadius: '8px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', overflowWrap: 'anywhere' }
          const ESTIMATE_COLORS = { sessions: '#4f8cff', config: '#2fbf71', profiles: '#f3a83b', meta: '#9b7bff' }
          const renderEstimate = () => {
            if (estimate === 'failed') return React.createElement('p', { role: 'status', style: hint }, translate('backup.estimate.failed'))
            if (!estimate?.sections) return null
            const { sections, temporary, checkedAt } = estimate
            const size = (bytes) => Number.isFinite(bytes) ? formatSize(bytes) : translate('backup.estimate.unknown')
            const partial = !estimate.complete || !estimate.available || !Number.isFinite(temporary.availableBytes)
            const sectionEntries = ['sessions', 'config', 'profiles', 'meta']
              .map((key) => ({ key, section: sections[key], bytes: Math.max(0, Number(sections[key]?.bytes) || 0), color: ESTIMATE_COLORS[key] }))
              .filter((entry) => Boolean(entry.section))
            const breakdownTotal = sectionEntries.reduce((sum, entry) => sum + entry.bytes, 0)
            const reqBytes = Number(temporary?.requiredBytes)
            const freeBytes = Number(temporary?.availableBytes)
            const hasSpaceMeter = Number.isFinite(reqBytes) && Number.isFinite(freeBytes) && freeBytes > 0
            const spaceUsagePct = hasSpaceMeter ? Math.max(2, Math.min(100, Math.round((reqBytes / freeBytes) * 100))) : (temporary?.sufficient === false ? 100 : 0)
            const spaceColor = temporary?.sufficient === false ? 'var(--dsh-svc-danger)' : spaceUsagePct >= 75 ? '#f3a83b' : 'var(--dsh-svc-success)'
            return React.createElement('div', { 'data-testid': 'backup-estimate-result', role: 'status', style: previewStyle },
              React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' } },
                React.createElement('span', { style: { fontSize: '12px', fontWeight: 650, color: 'var(--dsw-alias-label-primary)' } }, translate('backup.visual.breakdownTitle')),
                temporary?.sufficient === false
                  ? React.createElement('span', { style: svcBadgeStyle('danger') }, translate('backup.visual.spaceLow'))
                  : (!partial ? React.createElement('span', { style: svcBadgeStyle('success') }, translate('backup.visual.spaceOk')) : null)),
              breakdownTotal > 0
                ? React.createElement('div', { 'data-testid': 'backup-estimate-breakdown-bar', 'aria-hidden': 'true', style: { height: '8px', marginBottom: '10px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: '2px' } },
                    sectionEntries.filter((entry) => entry.bytes > 0).map((entry) => React.createElement('div', {
                      key: entry.key,
                      title: `${translate('backup.estimate.' + entry.key)}: ${size(entry.bytes)}`,
                      style: { width: Math.max(2, (entry.bytes / breakdownTotal) * 100) + '%', height: '100%', background: entry.color },
                    })))
                : null,
              React.createElement('div', { style: { display: 'grid', gap: '5px' } },
                sectionEntries.map(({ key, section, bytes, color }) => {
                  const sharePct = shareNumber(bytes, breakdownTotal)
                  return React.createElement('div', { key, style: { display: 'flex', flexWrap: 'wrap', gap: '6px', justifyContent: 'space-between', alignItems: 'center', padding: '3px 0', fontSize: '12px' } },
                    React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', color: 'var(--dsw-alias-label-primary)' } },
                      React.createElement('span', { 'aria-hidden': 'true', style: { width: '8px', height: '8px', ...fullRound('50%'), background: color, flexShrink: 0 } }),
                      translate('backup.estimate.' + key)),
                    React.createElement('span', { style: { fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-secondary)' } },
                      Number.isFinite(section.files) ? translate('backup.estimate.files', { count: section.files }) + ' · ' : '',
                      size(section.bytes),
                      breakdownTotal > 0 ? ` (${sharePct}%)` : ''))
                })),
              React.createElement('div', { 'data-testid': 'backup-estimate-space-meter', style: { marginTop: '10px', paddingTop: '8px', borderTop: '1px solid var(--dsw-alias-border-l1)', display: 'grid', gap: '5px' } },
                React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontWeight: 600, fontSize: '12px', color: 'var(--dsw-alias-label-primary)' } },
                  React.createElement('span', null, translate('backup.visual.spaceMeter')),
                  hasSpaceMeter ? React.createElement('span', { style: { fontSize: '11.5px', fontVariantNumeric: 'tabular-nums', color: spaceColor } }, `${spaceUsagePct}%`) : null),
                hasSpaceMeter || temporary?.sufficient === false
                  ? React.createElement('div', { 'aria-hidden': 'true', style: { height: '6px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                      React.createElement('div', { style: { height: '100%', width: spaceUsagePct + '%', background: spaceColor, ...fullRound('999px'), transition: 'width 200ms ease' } }))
                  : null,
                React.createElement('div', { style: { fontWeight: 600, fontSize: '11.5px', color: 'var(--dsw-alias-label-primary)' } }, translate('backup.estimate.total', { total: size(estimate.totalBytes), required: size(temporary.requiredBytes), free: size(temporary.availableBytes) }))),
              React.createElement('div', { style: { marginTop: '4px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('backup.estimate.note', { time: new Date(checkedAt).toLocaleString() })),
              partial ? React.createElement('div', { style: { marginTop: '4px', color: 'var(--dsh-svc-warning)', fontWeight: 550 } }, translate('backup.estimate.partial')) : null,
              temporary.sufficient === false ? React.createElement('div', { style: { marginTop: '4px', color: 'var(--dsh-svc-danger)', fontWeight: 600 } }, translate('backup.estimate.low')) : null)
          }
          const renderRestoreDiff = (diff) => {
            if (diff?.version !== 1) return null
            const DIFF_STYLES = {
              removed: { color: '#e5484d', tone: 'danger' },
              replaced: { color: '#f3a83b', tone: 'warning' },
              added: { color: '#4f8cff', tone: 'info' },
              kept: { color: '#2fbf71', tone: 'success' },
            }
            const totalByAction = { removed: 0, replaced: 0, added: 0, kept: 0 }
            for (const key of ['sessions', 'config', 'profiles']) {
              const counts = diff[key]?.counts
              if (!counts) continue
              for (const action of ['removed', 'replaced', 'added', 'kept']) {
                totalByAction[action] += Math.max(0, Number(counts[action]) || 0)
              }
            }
            const totalDiffItems = totalByAction.removed + totalByAction.replaced + totalByAction.added + totalByAction.kept
            const row = (key, label, count, items) => count > 0 ? React.createElement('details', { key, style: { margin: '3px 0' } },
              React.createElement('summary', { style: { cursor: 'pointer', color: key === 'removed' ? 'var(--dsh-svc-danger)' : 'inherit' } }, translate(label, { count })),
              React.createElement('ul', { style: { paddingLeft: '18px', margin: '4px 0' } },
                items.map((name) => React.createElement('li', { key: name }, React.createElement('bdi', null, name))),
                count > items.length ? React.createElement('li', null, translate('backup.diff.more', { count: count - items.length })) : null)) : null
            return React.createElement('div', { 'data-testid': 'backup-diff', style: previewStyle },
              React.createElement('strong', { style: { color: 'var(--dsw-alias-label-primary)' } }, translate('backup.diff.title')),
              React.createElement('div', { style: { marginTop: '2px' } }, translate('backup.diff.hint')),
              totalDiffItems > 0
                ? React.createElement('div', { 'data-testid': 'backup-diff-summary-bar', style: { margin: '8px 0 6px', display: 'grid', gap: '6px' } },
                    React.createElement('div', { 'aria-hidden': 'true', style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: '2px' } },
                      ['removed', 'replaced', 'added', 'kept'].filter((action) => totalByAction[action] > 0).map((action) => React.createElement('div', {
                        key: action,
                        style: { width: Math.max(3, (totalByAction[action] / totalDiffItems) * 100) + '%', height: '100%', background: DIFF_STYLES[action].color },
                      }))),
                    React.createElement('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
                      ['removed', 'replaced', 'added', 'kept'].filter((action) => totalByAction[action] > 0).map((action) => React.createElement('span', {
                        key: action,
                        style: Object.assign({}, svcBadgeStyle(DIFF_STYLES[action].tone), { fontSize: '12px', padding: '1px 7px' }),
                      }, translate('backup.diff.' + action, { count: totalByAction[action] })))))
                : null,
              React.createElement('div', { 'data-testid': 'backup-diff-groups', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,245px),1fr))', gap: '12px', overflowWrap: 'anywhere' } },
              ['sessions', 'config', 'profiles'].map((key) => {
                const group = diff[key]
                const actions = ['removed', 'replaced', 'added', 'kept'].filter((action) => group?.counts?.[action] > 0)
                if (!actions.length) return null
                return React.createElement('div', { key, style: { marginTop: '8px' } },
                  React.createElement('strong', null, translate('backup.estimate.' + key)),
                  actions.map((action) => row(action, 'backup.diff.' + action, group.counts[action], group.items[action])))
              })),
              diff.profiles?.preservedProfilesKnown === false ? React.createElement('div', null, translate('backup.diff.unknown'))
                : row('preserved', 'backup.diff.preserved', diff.profiles?.preservedProfilesCount, diff.profiles?.preservedProfiles))
          }
          const backupBlock = React.createElement('div', { key: 'backup-section', className: 'dshsvc-backup-page' },
            React.createElement('div', { className: 'dshsvc-backup-toolbar' },
              React.createElement('div', { style: { ...sectionTitle, margin: 0 } }, translate('backup.title')),
                React.createElement('div', { 'data-testid': 'backup-toolbar-actions', className: 'dshsvc-backup-toolbar-actions' },
                  React.createElement('button', {
                    type: 'button',
                    className: svcButtonClass('brandGhost', 'sm'),
                    style: { height: '32px', minHeight: '32px' },
                    'data-variant': 'brandGhost',
                    onClick: createBackup,
                    disabled: backupBusy,
                  },
                    React.createElement('svg', { width: '13', height: '13', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.4', strokeLinecap: 'round', strokeLinejoin: 'round' },
                      React.createElement('path', { d: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z' }),
                      React.createElement('polyline', { points: '17 21 17 13 7 13 7 21' }),
                      React.createElement('polyline', { points: '7 3 7 8 15 8' })),
                    translate(backupBusy ? 'backup.creating' : 'backup.create')),
                  React.createElement('label', {
                    className: svcButtonClass('ghost', 'sm'),
                    style: { height: '32px', minHeight: '32px', cursor: backupImportBusy ? 'default' : 'pointer' },
                  },
                    React.createElement('svg', { width: '13', height: '13', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2.4', strokeLinecap: 'round', strokeLinejoin: 'round' },
                      React.createElement('path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }),
                      React.createElement('polyline', { points: '17 8 12 3 7 8' }),
                      React.createElement('line', { x1: '12', y1: '3', x2: '12', y2: '15' })),
                    translate(backupImportBusy ? 'backup.importing' : 'backup.import'),
                    React.createElement('input', { type: 'file', accept: '.tar.gz,application/gzip', disabled: backupImportBusy, onChange: importBackup, style: { position: 'absolute', width: '1px', height: '1px', clipPath: 'inset(50%)', overflow: 'hidden' } })))),
            React.createElement('div', null,
              // 摘要：三列文字，不套卡片、不放徽标和进度条；信息只说一次。
              React.createElement('div', { 'data-testid': 'backup-overview-panel', style: { marginBottom: '12px' } },
                React.createElement('div', { 'data-testid': 'backup-kpi-grid', className: 'dshsvc-backup-kpis' },
                  React.createElement('div', { 'data-testid': 'backup-kpi-storage', style: backupKpiCard },
                    React.createElement('span', { style: backupKpiLabel }, translate('backup.visual.storageTitle')),
                    React.createElement('div', { style: backupKpiValue }, formatSize(backupTotalBytes)),
                    React.createElement('div', { style: backupKpiSub },
                      translate(backupCount === 1 ? 'backup.countOne' : 'backup.countMany', { count: backupCount }),
                      backupCount > 1 ? ` · ${translate('backup.visual.avgSize', { size: formatSize(avgBackupBytes) })}` : null)),
                  React.createElement('div', { 'data-testid': 'backup-kpi-freshness', style: backupKpiCard },
                    React.createElement('span', { style: backupKpiLabel }, translate('overview.backup.latest')),
                    React.createElement('div', { style: backupKpiValue }, backupLatestTimeLabel),
                    React.createElement('div', { style: backupWarning ? { ...backupKpiSub, color: 'var(--dsh-svc-warning)', fontWeight: 600 } : backupKpiSub },
                      freshnessLabel || (backupCount > 0 ? '—' : translate('backup.visual.emptyHint')))),
                  React.createElement('div', { 'data-testid': 'backup-kpi-versions', style: backupKpiCard },
                    React.createElement('span', { style: backupKpiLabel }, translate('backup.visual.versionsTitle')),
                    React.createElement('div', { style: backupKpiValue }, versionGroups.length > 0 ? translate('backup.visual.versionKinds', { count: versionGroups.length }) : '—'),
                    React.createElement('div', { style: backupKpiSub },
                      versionGroups.length > 0
                        ? versionGroups.slice(0, 3).map(([ver, cnt]) => (cnt > 1 ? `${ver}×${cnt}` : ver)).join(' · ') + (versionGroups.length > 3 ? ` · ${translate('backup.visual.versionMore', { count: versionGroups.length - 3 })}` : '')
                        : (backupCount > 0 ? translate('backup.visual.versionUnrecorded') : null))))),
              // 范围说明与「清单与空间预估」降为次级文字行；主操作已在标题行。
              React.createElement('div', { className: 'dshsvc-backup-toolbar-info' },
                React.createElement('p', { style: Object.assign({}, hint, { margin: 0, fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' }) }, translate('backup.description')),
                React.createElement('button', {
                  type: 'button',
                  'data-testid': 'backup-estimate',
                  className: svcButtonClass('ghost', 'sm'),
                  disabled: backupBusy || backupImportBusy || estimate === 'loading',
                  onClick: estimateBackup,
                }, translate(estimate === 'loading' ? 'backup.estimate.loading' : estimate ? 'backup.estimate.refresh' : 'backup.estimate.action'))),
              renderEstimate(),
              backupBusy && backupProgress?.active === true
                ? React.createElement('div', { 'data-testid': 'backup-progress', role: 'status', style: { marginBottom: '12px', padding: '12px 14px', borderRadius: '8px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', display: 'grid', gap: '8px' } },
                    React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)', fontWeight: 550 } },
                      React.createElement('span', null, translate('backup.progress.' + backupProgressPhase, { current: backupProgressStep, total: 4 })),
                      React.createElement('span', { style: { color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums' } }, backupProgressDetail ? `${backupProgressDetail} · ${backupProgressPercent}%` : `${backupProgressPercent}%`)),
                    React.createElement('div', { style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                      React.createElement('div', { style: { height: '100%', width: backupProgressPercent + '%', background: 'var(--dsh-svc-success)', ...fullRound('999px'), transition: 'width 240ms ease' } })),
                    React.createElement('div', { 'data-testid': 'backup-progress-steps', className: 'dshsvc-backup-progress-steps' },
                      BACKUP_PHASE_ORDER.map((phaseKey, idx) => {
                        const stepNum = idx + 1
                        const done = stepNum < backupProgressStep
                        const current = stepNum === backupProgressStep
                        const dotBg = done || current ? 'var(--dsh-svc-success)' : 'var(--dsw-alias-border-l2)'
                        const labelColor = done ? 'var(--dsw-alias-label-secondary)' : current ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)'
                        return React.createElement('div', { key: phaseKey, style: { display: 'flex', alignItems: 'center', gap: '5px', minWidth: 0, fontSize: '11px', fontWeight: current ? 650 : 500, color: labelColor } },
                          React.createElement('span', { 'aria-hidden': 'true', style: { width: '16px', height: '16px', ...fullRound('50%'), background: dotBg, boxShadow: current ? '0 0 0 3px rgba(22, 163, 74, 0.22)' : undefined, color: done || current ? '#fff' : 'var(--dsw-alias-label-secondary)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', fontWeight: 700, flexShrink: 0 } }, done ? '✓' : String(stepNum)),
                          React.createElement('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, translate('backup.visual.step.' + phaseKey)))
                      })))
                : null,
              backupManualRestart ? React.createElement('div', { 'data-testid': 'backup-manual-restart', style: { marginTop: '10px', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--dsw-alias-state-warn-primary)', background: 'rgba(198,128,0,0.10)' } },
                React.createElement('div', { style: { fontWeight: 650, color: 'var(--dsw-alias-state-warn-primary)' } }, translate(runtimeEnv !== null && runtimeEnv.electronShell === true ? 'backup.manualRestartTitleDesktop' : 'backup.manualRestartTitle')),
                React.createElement('p', { style: Object.assign({}, hint, { margin: '4px 0 0' }) }, translate(runtimeEnv !== null && runtimeEnv.electronShell === true ? 'backup.manualRestartBodyDesktop' : 'backup.manualRestartBody'))) : null,
              restoreCleanupPending ? React.createElement('p', { role: 'status', 'data-testid': 'backup-cleanup-pending', style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-warn-primary)' }) }, translate('backup.cleanupPending')) : null,
              backupError ? React.createElement('p', { role: 'alert', style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-error-primary)' }) }, backupError) : null,
              backupCount === 0
                ? backupListReady ? React.createElement('p', { style: hint }, translate('backup.empty'))
                  : !backupError ? React.createElement('p', { role: 'status', style: hint }, translate('version.loading')) : null
                : React.createElement('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '10px', margin: '16px 0 10px' } },
                    React.createElement('strong', { style: { marginInlineEnd: 'auto', fontSize: '16px' } }, translate('backup.records')),
                    backupCount > 10 ? React.createElement('button', {
                      type: 'button', 'data-testid': 'backup-expand-records', 'aria-expanded': backupDetails,
                      disabled: backupBusy || backupRestoreId !== null || backupDeleteId !== null,
                      className: svcButtonClass('ghost', 'sm'), onClick: () => setBackupDetails(value => !value),
                    }, translate(backupDetails ? 'backup.showFirst' : 'backup.showAll', { count: backupCount })) : null),
              backupCount > 0
                ? React.createElement('div', { 'data-testid': 'backup-list', style: { marginTop: '4px', display: 'grid', borderRadius: '10px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                    backupItems.filter((item, index) => backupDetails || index < 10 || item.id === backupRestoreId || item.id === backupDeleteId).map((item, index) => {
                      const isLatestRow = item.id === latestBackupId
                      const itemBytes = Math.max(0, Number(item.sizeBytes) || 0)
                      const sharePct = shareNumber(itemBytes, backupTotalBytes)
                      return React.createElement('div', {
                        key: item.id,
                        'data-testid': `backup-row-${item.id}`,
                        // 记录是同一张表里的行：用分隔线而不是每条各套一张卡片。
                        style: {
                          padding: '12px 14px',
                          borderTop: index > 0 ? '1px solid var(--dsw-alias-border-l1)' : 0,
                          color: 'var(--dsw-alias-label-primary)',
                        },
                      },
                      React.createElement('div', { className: 'dshsvc-backup-row-main' },
                        React.createElement('div', { className: 'dshsvc-backup-row-info' },
                          React.createElement('div', { 'aria-hidden': true, style: { display: 'flex', alignItems: 'center', flexShrink: 0, color: 'var(--dsw-alias-label-tertiary)' } },
                            React.createElement('svg', { width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round' },
                              React.createElement('polyline', { points: '21 8 21 21 3 21 3 8' }),
                              React.createElement('rect', { x: '1', y: '3', width: '22', height: '5' }),
                              React.createElement('line', { x1: '10', y1: '12', x2: '14', y2: '12' }))),
                          React.createElement('div', { className: 'dshsvc-backup-record', style: { minWidth: 0, flex: '1 1 auto' } },
                            React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                              React.createElement('span', { style: { fontFamily: 'ui-monospace, monospace', fontSize: '12.5px', fontWeight: 500, overflowWrap: 'anywhere', color: 'var(--dsw-alias-label-primary)' } }, item.name),
                              isLatestRow ? React.createElement('span', { 'data-testid': `backup-row-latest-${item.id}`, style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)' } }, translate('backup.visual.latestBadge')) : null),
                            React.createElement('div', { className: 'dshsvc-backup-metadata', style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginTop: '3px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
                              React.createElement('span', { style: { fontVariantNumeric: 'tabular-nums' } }, formatSize(item.sizeBytes), ' · ', formatSessionTime(item.createdAt, translate)),
                              sharePct !== null && backupCount > 1 ? React.createElement('span', { style: { fontVariantNumeric: 'tabular-nums' } }, `· ${translate('backup.visual.shareOfTotal', { pct: sharePct })}`) : null,
                              item.dshVersion ? React.createElement('span', { 'data-testid': `backup-row-version-${item.id}`, title: backupVersionHint(item.dshVersion), className: 'dshsvc-number-hint', style: { gridColumn: 3, maxWidth: '100%', overflowWrap: 'anywhere', display: 'inline-flex', alignItems: 'center', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } }, 'DSH ', item.dshVersion) : null))),
                        React.createElement('div', { className: 'dshsvc-backup-row-actions' },
                          backupDeleteId === item.id || backupRestoreId === item.id
                            ? null
                            : React.createElement('button', { className: svcButtonClass('row'), 'data-testid': `backup-export-${item.id}`, disabled: backupExportId !== null || backupBusy, onClick: () => exportBackup(item.id) }, translate(backupExportId === item.id ? 'backup.exporting' : 'backup.export')),
                          backupDeleteId === item.id || backupRestoreId === item.id
                            ? null
                            : React.createElement('button', { className: svcButtonClass('row'), disabled: backupBusy, onClick: () => prepareBackupRestore(item.id) }, translate(backupBusy && backupRestoreId === item.id ? 'backup.inspecting' : 'backup.restore')),
                          backupDeleteId === item.id || backupRestoreId === item.id
                            ? null
                            : React.createElement('button', { className: svcButtonClass('dangerGhost', 'sm'), 'data-variant': 'dangerGhost', disabled: backupBusy, onClick: () => setBackupDeleteId(item.id) }, translate('backup.delete')),
                        )),
                      backupDeleteId === item.id
                        ? React.createElement('div', { style: { marginTop: '8px', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--dsw-alias-state-error-primary)', background: 'rgba(235, 71, 71, 0.06)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
                            React.createElement('p', { style: { margin: 0, fontSize: '12px', color: 'var(--dsw-alias-state-error-primary)', fontWeight: 550 } }, translate('backup.confirmHint')),
                            React.createElement('div', { style: { display: 'flex', gap: '8px' } },
                              React.createElement('button', { className: svcButtonClass('danger', 'sm'), 'data-variant': 'danger', disabled: backupBusy, onClick: () => deleteBackup(item.id) }, translate('backup.confirm')),
                              React.createElement('button', { className: svcButtonClass('ghost', 'sm'), disabled: backupBusy, onClick: () => setBackupDeleteId(null) }, translate('backup.cancel'))))
                        : backupRestoreId === item.id
                          ? React.createElement('div', { 'data-testid': 'backup-restore-preflight', style: { marginTop: '10px', padding: '12px', borderRadius: '8px', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsw-alias-bg-layer-2)' } },
                              backupBusy && backupRestoreReport === null
                                ? React.createElement('p', { style: hint }, translate('backup.inspecting'))
                                : backupRestoreReport !== null
                                  ? React.createElement('div', null,
                                      React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                                        React.createElement('span', { style: svcBadgeStyle(backupRestoreReport.validForRestore ? 'success' : 'danger') }, translate(backupRestoreReport.validForRestore ? 'backup.integrity.ok' : 'backup.integrity.invalid')),
                                        React.createElement('span', { 'data-testid': 'backup-archive-format', style: Object.assign({}, svcBadgeStyle('neutral'), { fontSize: '12px' }) }, translate('backup.integrity.format', { format: translate(backupRestoreReport.archiveFormat === 'v2' ? 'backup.format.v2' : 'backup.format.v1') })),
                                        (backupRestoreReport.dshVersion ?? backupRestorePlan?.reportSummary?.dshVersion)
                                          ? React.createElement('span', { 'data-testid': 'backup-source-version', style: Object.assign({}, svcBadgeStyle('info'), { fontSize: '12px' }) }, translate('backup.integrity.sourceVersion', { version: backupRestoreReport.dshVersion ?? backupRestorePlan.reportSummary.dshVersion }))
                                          : null),
                                      React.createElement('div', { 'data-testid': 'backup-preflight-metrics', className: 'dshsvc-backup-preflight-metrics' },
                                        React.createElement('div', { style: { padding: '6px 8px', borderRadius: '6px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)' } },
                                          React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('backup.visual.preflightEntries')),
                                          React.createElement('div', { style: { fontSize: '13px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' } }, String(backupRestoreReport.archive?.entryCount || 0))),
                                        React.createElement('div', { style: { padding: '6px 8px', borderRadius: '6px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)' } },
                                          React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('backup.visual.preflightLogical')),
                                          React.createElement('div', { style: { fontSize: '13px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' } }, formatSize(backupRestoreReport.archive?.logicalBytes || 0))),
                                        React.createElement('div', { style: { padding: '6px 8px', borderRadius: '6px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)' } },
                                          React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('backup.visual.preflightSessions')),
                                          React.createElement('div', { style: { fontSize: '13px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' } }, String(backupRestoreReport.sections?.sessions?.files || 0))),
                                        React.createElement('div', { style: { padding: '6px 8px', borderRadius: '6px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)' } },
                                          React.createElement('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('backup.visual.preflightConfigProfiles')),
                                          React.createElement('div', { style: { fontSize: '13px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' } }, `${backupRestoreReport.sections?.config?.files?.length || 0} / ${backupRestoreReport.sections?.profiles?.count || 0}`))),
                                      React.createElement('p', { style: Object.assign({}, hint, { margin: '6px 0 0' }) }, translate('backup.integrity.summary', {
                                        entries: backupRestoreReport.archive?.entryCount || 0,
                                        size: formatSize(backupRestoreReport.archive?.logicalBytes || 0),
                                        sessions: backupRestoreReport.sections?.sessions?.files || 0,
                                        config: backupRestoreReport.sections?.config?.files?.length || 0,
                                        profiles: backupRestoreReport.sections?.profiles?.count || 0,
                                      })),
                                      backupRestoreReport.validForRestore !== true
                                        ? React.createElement('ul', { style: Object.assign({}, hint, { margin: '6px 0 0', paddingLeft: '18px', color: 'var(--dsh-svc-danger)' }) }, (backupRestoreReport.issues || []).map((issue, index) => React.createElement('li', { key: index }, mapBackupRestoreError(issue.code))))
                                        : null)
                                  : null,
                              backupRestorePlan !== null ? React.createElement('div', { style: { marginTop: '8px' } },
                                // 跨平台提示（只读）：优先用计划里的（按映射后路径重算），没有计划时退回报告版。
                                (backupRestorePlan.notices?.length || backupRestoreReport?.notices?.length)
                                  ? React.createElement('ul', { 'data-testid': 'backup-restore-notices', style: Object.assign({}, hint, { margin: '0 0 8px', paddingLeft: '18px', color: 'var(--dsw-alias-state-warn-primary)' }) },
                                      (backupRestorePlan.notices?.length ? backupRestorePlan.notices : backupRestoreReport.notices).map((notice, index) => React.createElement('li', { key: `${notice.code}-${index}`, 'data-notice': notice.code }, translate(`backup.notice.${notice.code}`, { detail: notice.detail || '' }))))
                                  : null,
                                backupRestorePlan.targets?.profiles?.mapping?.some(entry => entry.patch || entry.manifest)
                                  ? React.createElement('p', { style: hint }, translate('backup.plan.cuaDefault')) : null,
                                // profile 映射（P1）：源 profile → 本机目标 profile。目标候选只有
                                // 「宿主清单」与「与源同名」两种；改动即让宿主按新映射重算计划。
                                (backupRestorePlan.targets?.profiles?.mapping?.length || 0) > 0
                                  ? React.createElement('div', { 'data-testid': 'backup-restore-mapping', style: { margin: '0 0 8px' } },
                                      React.createElement('div', { style: Object.assign({}, hint, { margin: '0 0 4px' }) }, translate('backup.plan.mappingHint')),
                                      backupRestorePlan.targets.profiles.mapping.map((entry) => {
                                        const choice = backupProfileChoice[entry.source] ?? { target: entry.target, manifest: entry.manifest === true }
                                        const candidates = [...new Set([entry.source, ...(backupTargetProfiles?.profiles ?? []).map((profile) => profile.name)])].sort()
                                        const change = (next) => changeBackupRestoreMapping(backupRestoreId, Object.assign({}, backupProfileChoice, { [entry.source]: next }))
                                        return React.createElement('div', { key: entry.source, style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', margin: '2px 0' } },
                                          React.createElement('span', { style: { fontFamily: 'monospace', fontSize: '11px' } }, entry.source),
                                          React.createElement('span', { style: hint }, '→'),
                                          React.createElement('select', {
                                            'data-testid': `backup-mapping-target-${entry.source}`,
                                            'aria-label': translate('backup.plan.mappingHint'),
                                            value: choice.target,
                                            disabled: backupBusy,
                                            onChange: (event) => change({ target: event.target.value, manifest: event.target.value === entry.source }),
                                            style: { fontSize: '11px', padding: '2px 4px' },
                                          }, candidates.map((candidate) => React.createElement('option', { key: candidate, value: candidate }, candidate))),
                                          React.createElement('label', { style: Object.assign({}, hint, { display: 'inline-flex', alignItems: 'center', gap: '4px' }) },
                                            React.createElement('input', {
                                              type: 'checkbox',
                                              'data-testid': `backup-mapping-manifest-${entry.source}`,
                                              checked: choice.manifest === true,
                                              disabled: backupBusy,
                                              onChange: (event) => change({ target: choice.target, manifest: event.target.checked }),
                                            }),
                                            translate('backup.plan.manifest')))
                                      }))
                                  : null,
                                React.createElement('p', { style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-warn-primary)', margin: '0 0 6px' }) }, translate('backup.restoreHint')),
                                React.createElement('ul', { style: Object.assign({}, hint, { margin: '0 0 8px', paddingLeft: '18px' }) },
                                  React.createElement('li', null, translate('backup.plan.sessions')),
                                  backupRestorePlan.diff?.version === 1 ? null : React.createElement('li', null, translate('backup.plan.config', { replace: backupRestorePlan.targets?.config?.replace?.length || 0, remove: backupRestorePlan.targets?.config?.remove?.length || 0 })),
                                  backupRestorePlan.diff?.version === 1 ? null : React.createElement('li', null, translate('backup.plan.profiles', { count: backupRestorePlan.targets?.profiles?.upsert?.length || 0 })),
                                  // 补丁层单独一行：为 0 时用「旧归档不覆盖现有配置」的说明替代，不能让
                                  // 用户以为 patch 也被回滚了（实际是刻意保留）。
                                  React.createElement('li', { 'data-testid': 'backup-plan-profile-patches' }, (backupRestorePlan.targets?.profiles?.patches?.length || 0) > 0
                                    ? translate('backup.plan.profilePatches', { count: backupRestorePlan.targets.profiles.patches.length })
                                    : translate('backup.plan.profilePatchesAbsent'))),
                                backupBusy ? null : renderRestoreDiff(backupRestorePlan.diff),
                                React.createElement('p', { style: Object.assign({}, hint, { margin: '0 0 8px' }) }, translate('backup.plan.expires', { time: new Date(backupRestorePlan.expiresAt).toLocaleTimeString() })),
                                React.createElement('div', { style: { display: 'flex', gap: '8px' } },
                                  React.createElement('button', { className: svcButtonClass('danger', 'sm'), 'data-variant': 'danger', disabled: backupBusy, onClick: commitBackupRestore }, translate('backup.restoreConfirm')),
                                  React.createElement('button', { className: svcButtonClass('ghost', 'sm'), disabled: backupBusy, onClick: cancelBackupRestore }, translate('backup.cancel'))))
                                : React.createElement('button', { className: svcButtonClass('ghost', 'sm'), disabled: backupBusy, onClick: cancelBackupRestore }, translate('backup.cancel')))
                          : null)
                    }))
                : null))

          return React.createElement('div', { key: 'maintenance-card', 'data-testid': 'maintenance-card', style: card }, backupBlock)
        }

        const renderOverview = () => {
          const modelErrors = selectOverviewErrors(overviewErrors.models, usageProject)
          const toolErrors = selectOverviewErrors(overviewErrors.tools, usageProject)
          const modelErrorHits = modelErrors.reduce((sum, entry) => sum + Math.max(0, Number(entry.count) || 0), 0)
          const toolErrorHits = toolErrors.reduce((sum, entry) => sum + Math.max(0, Number(entry.count) || 0), 0)
          const totalErrorHits = modelErrorHits + toolErrorHits
          const jumpToMaintenance = (subId) => {
            if (!canLeaveModelConfig()) return
            selectMaintenanceTab(subId)
            setActiveTab('maintenance')
          }
          const errorList = (kind, errors) => {
            const maxCount = Math.max(1, ...errors.map((entry) => Math.max(0, Number(entry.count) || 0)))
            const accent = kind === 'model' ? '#e5484d' : '#f3a83b'
            return React.createElement('div', { key: kind, style: { display: 'grid', gap: '6px', marginTop: '8px' } },
              errors.length === 0
                ? React.createElement('p', { style: hint }, translate(kind === 'model' ? 'usage.errors.empty' : 'usage.toolErrors.empty'))
                : errors.map((failure, index) => {
                    const count = Math.max(0, Number(failure.count) || 0)
                    const barPct = Math.max(6, Math.min(100, Math.round((count / maxCount) * 100)))
                    return React.createElement('div', { key: `${kind}:${failure.key}`, style: { padding: '8px 10px', borderRadius: '6px', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsw-alias-border-l1)', borderLeft: `3px solid ${accent}`, color: 'var(--dsw-alias-label-primary)', fontSize: '12px' } },
                      React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', fontWeight: 600 } },
                        React.createElement('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, kind === 'model'
                          ? `${failure.provider}/${failure.model} · ${failure.code}${failure.status === null ? '' : ` · ${failure.status}`}`
                          : `${failure.tool} · ${failure.code}`),
                        React.createElement('span', { style: { flexShrink: 0, display: 'inline-flex', alignItems: 'baseline', gap: '6px', fontVariantNumeric: 'tabular-nums' } },
                          React.createElement('span', null, translate('usage.errors.count', { count: failure.count })),
                          Array.isArray(failure.projectIds) && failure.projectIds.length > 1
                            ? React.createElement('span', { style: { color: 'var(--dsw-alias-label-tertiary)', fontWeight: 500 } }, translate('usage.errors.projects', { count: failure.projectIds.length }))
                            : null)),
                      React.createElement('div', { 'data-testid': `overview-error-bar-${kind}-${index}`, 'aria-hidden': 'true', style: { height: '4px', marginTop: '5px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                        React.createElement('div', { style: { height: '100%', width: barPct + '%', background: accent, ...fullRound('999px') } })),
                      React.createElement('div', { style: { color: 'var(--dsw-alias-label-secondary)', marginTop: '4px', overflowWrap: 'anywhere' } }, failure.message))
                  }))
          }
          // 平台标签：process.platform 映射为常见系统名，arch 跟在后面（均为专有名词，不走词典）。
          const platformNames = { win32: 'Windows', darwin: 'macOS', linux: 'Linux', freebsd: 'FreeBSD', openbsd: 'OpenBSD' }
          const platformLabel = (health && typeof health.platform === 'string' && health.platform)
            ? `${platformNames[health.platform] || health.platform}${typeof health.arch === 'string' && health.arch ? ` · ${health.arch}` : ''}`
            : '—'
          const nodeLabel = health && typeof health.nodeVersion === 'string' && health.nodeVersion ? health.nodeVersion : '—'
          const overviewBody = { minWidth: 0, color: 'var(--dsh-svc-text)' }
          const overviewStatCard = { padding: '6px 0', color: 'var(--dsw-alias-label-primary)', minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '6px' }
          const statLabelStyle = { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', fontWeight: 550 }
          const statValueStyle = { fontSize: '20px', fontWeight: 700, lineHeight: 1.25, color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums' }
          const statSubStyle = { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', lineHeight: 1.4, fontVariantNumeric: 'tabular-nums' }
          const envChipStyle = { display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '2px 12px 2px 0', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' }

          // ── 进程与运行环境（图形指标仪表盘）──
          // 静态环境信息（平台、Node 版本）收成顶部紧凑标签行；动态运行数据以 2×2 图形卡呈现：
          // 内存 RSS（30s 轮询趋势折线 + 采样定位） / 会话态势 / 实时负载 / 运行时间（分段文本）。
          const renderRuntimeCards = () => {
            const chartColor = '#329e88'
            const jobColor = '#f3a83b'
            const rssNum = Number(health.rssBytes)
            const rssValid = Number.isFinite(rssNum) && rssNum >= 0
            const rssPoints = overviewRssHistory.slice()
            const rssHasTrend = rssPoints.length >= 2
            const rssFirst = rssPoints[0] || null
            const rssLast = rssPoints[rssPoints.length - 1] || null
            let rssDeltaBadge = null
            if (rssHasTrend) {
              const delta = rssLast.bytes - rssFirst.bytes
              const flat = Math.abs(delta) < 512 * 1024
              const changeText = flat ? translate('overview.rss.stable') : formatMemoryChange(delta)
              const windowTitle = translate('overview.rss.windowHint', {
                first: `${formatShortDate(rssFirst.at)} ${formatClockSeconds(rssFirst.at)}`,
                last: `${formatShortDate(rssLast.at)} ${formatClockSeconds(rssLast.at)}`,
                change: changeText,
              })
              rssDeltaBadge = React.createElement('span', {
                'data-testid': 'overview-rss-badge', className: 'dshsvc-number-hint', title: windowTitle,
                style: Object.assign({}, svcBadgeStyle(flat ? 'neutral' : delta > 0 ? 'warning' : 'success'), { cursor: 'help' }),
              }, changeText)
            }
            const rssTip = rssChartTip.tip && rssChartTip.tip.testId === 'overview-rss-tooltip' ? rssChartTip.tip : null
            const hoveredRssIndex = rssTip && rssTip.data ? rssPoints.findIndex((point) => point.at === rssTip.data.at) : -1
            const hoveredRssPoint = hoveredRssIndex >= 0 ? rssPoints[hoveredRssIndex] : null
            const rssSparkline = (() => {
              const W = 180, H = 34, padX = 4, padY = 5
              if (rssPoints.length === 0) {
                return React.createElement('div', { style: statSubStyle }, translate('overview.rss.sampling'))
              }
              const values = rssPoints.map((entry) => entry.bytes)
              const minBytes = values.length > 0 ? Math.min(...values) : 0
              const maxBytes = values.length > 0 ? Math.max(...values) : 0
              const spread = maxBytes - minBytes
              const xAt = (index) => rssPoints.length <= 1
                ? W - padX - 2
                : padX + (index / (rssPoints.length - 1)) * (W - padX * 2)
              const yAt = (bytes) => spread > 0 ? padY + ((maxBytes - bytes) / spread) * (H - padY * 2) : H / 2
              const xPct = (index) => (xAt(index) / W) * 100
              const yPct = (bytes) => (yAt(bytes) / H) * 100
              const linePath = rssHasTrend
                ? rssPoints.map((entry, index) => `${index === 0 ? 'M' : 'L'} ${xAt(index).toFixed(1)} ${yAt(entry.bytes).toFixed(1)}`).join(' ')
                : ''
              const areaPath = rssHasTrend
                ? `${linePath} L ${xAt(rssPoints.length - 1).toFixed(1)} ${H - 2} L ${xAt(0).toFixed(1)} ${H - 2} Z`
                : ''
              const markers = []
              if (rssLast !== null && hoveredRssIndex !== rssPoints.length - 1) {
                markers.push(React.createElement('span', {
                  key: 'rss-last', 'aria-hidden': 'true',
                  style: { position: 'absolute', left: xPct(rssPoints.length - 1) + '%', top: yPct(rssLast.bytes) + '%', width: '6px', height: '6px', transform: 'translate(-50%, -50%)', ...fullRound('50%'), background: chartColor, boxShadow: '0 0 0 2px var(--dsh-svc-raised-bg)' },
                }))
              }
              if (hoveredRssPoint !== null) {
                markers.push(
                  React.createElement('span', {
                    key: 'rss-hover-line', 'aria-hidden': 'true',
                    style: { position: 'absolute', left: xPct(hoveredRssIndex) + '%', top: 0, bottom: 0, width: '1px', transform: 'translateX(-50%)', background: chartColor, opacity: 0.55, pointerEvents: 'none' },
                  }),
                  React.createElement('span', {
                    key: 'rss-hover-dot', 'aria-hidden': 'true',
                    style: { position: 'absolute', left: xPct(hoveredRssIndex) + '%', top: yPct(hoveredRssPoint.bytes) + '%', width: '8px', height: '8px', transform: 'translate(-50%, -50%)', ...fullRound('50%'), background: chartColor, boxShadow: '0 0 0 2px var(--dsh-svc-raised-bg)', pointerEvents: 'none' },
                  }))
              }
              // 每个采样点一块透明命中带（边界取相邻点中点）：按最近采样点显示，鼠标/触屏
              // 都走共享的 chartTip.bind（含拖动阈值、外点/Esc/滚动关闭）。
              const hitBands = rssPoints.map((point, index) => {
                const x = xPct(index)
                const prevX = index === 0 ? null : xPct(index - 1)
                const nextX = index === rssPoints.length - 1 ? null : xPct(index + 1)
                const left = prevX === null ? 0 : (prevX + x) / 2
                const right = nextX === null ? 100 : (x + nextX) / 2
                return React.createElement('div', {
                  key: `rss-hit-${index}`,
                  'data-testid': `overview-rss-hit-${index}`,
                  ...rssChartTip.bind({
                    id: `rss-${index}`,
                    testId: 'overview-rss-tooltip',
                    data: { at: point.at, bytes: point.bytes, prevBytes: index > 0 ? rssPoints[index - 1].bytes : null },
                    estimate: { width: 210, height: 96 },
                  }),
                  style: { position: 'absolute', top: 0, bottom: 0, left: `${left}%`, width: `${Math.max(0, right - left)}%`, background: 'transparent', zIndex: 3 },
                })
              })
              const chart = React.createElement('div', {
                'data-testid': 'overview-rss-chart',
                style: { position: 'relative', height: '34px', touchAction: 'pan-y' },
              },
                React.createElement('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': translate('overview.rss.sparklineAria'), 'data-testid': 'overview-rss-sparkline', style: { display: 'block', width: '100%', height: '34px', overflow: 'visible' } },
                  rssHasTrend
                    ? React.createElement(React.Fragment, null,
                        React.createElement('path', { d: areaPath, fill: chartColor, fillOpacity: 0.11 }),
                        React.createElement('path', { d: linePath, fill: 'none', stroke: chartColor, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', vectorEffect: 'non-scaling-stroke' }))
                    : React.createElement('line', { x1: padX, y1: H / 2, x2: W - padX, y2: H / 2, stroke: 'var(--dsw-alias-border-l2)', strokeWidth: 1.2, strokeDasharray: '3 3', vectorEffect: 'non-scaling-stroke' })),
                ...markers,
                ...hitBands)
              const footer = rssHasTrend
                ? React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '6px', ...statSubStyle } },
                    React.createElement('span', null, `${formatMemorySize(minBytes)} – ${formatMemorySize(maxBytes)}`),
                    React.createElement('span', null, translate('overview.rss.samples', { count: rssPoints.length })))
                : React.createElement('div', { style: statSubStyle }, translate('overview.rss.sampling'))
              const tipContent = rssTip && rssTip.data
                ? React.createElement(React.Fragment, null,
                    chartTooltipHeader(`${formatShortDate(rssTip.data.at)} ${formatClockSeconds(rssTip.data.at)}`),
                    chartTooltipRow(translate('overview.rss.tipRssLabel'), formatMemorySize(rssTip.data.bytes), { bold: true }),
                    rssTip.data.prevBytes === null
                      ? chartTooltipRow(translate('overview.rss.tooltipFirst'), '')
                      : chartTooltipRow(translate('overview.rss.tipDeltaLabel'), formatMemoryChange(rssTip.data.bytes - rssTip.data.prevBytes)))
                : null
              const tip = React.createElement(ChartTooltip, { tip: rssTip, testId: 'overview-rss-tooltip' }, tipContent)
              return React.createElement(React.Fragment, null, chart, footer, tip)
            })()

            const liveCount = Number.isFinite(Number(health.liveSessions)) ? Math.max(0, Number(health.liveSessions)) : 0
            const persistedText = persistedSessions === null ? '—' : String(persistedSessions)
            const persistedValid = persistedSessions !== null && persistedSessions > 0
            const sessionSharePct = persistedValid ? Math.min(100, liveCount / persistedSessions * 100) : 0
            const sessionShareText = persistedValid ? shareNumber(Math.min(liveCount, persistedSessions), persistedSessions) : null
            const sessionFillPct = persistedValid ? (liveCount > 0 ? Math.max(4, sessionSharePct) : 0) : (liveCount > 0 ? 100 : 0)

            const activeAgents = Number.isFinite(Number(health.activeAgents)) ? Math.max(0, Number(health.activeAgents)) : 0
            const activeJobs = Number.isFinite(Number(health.activeJobs)) ? Math.max(0, Number(health.activeJobs)) : 0
            const activeTotal = activeAgents + activeJobs
            const agentPct = activeTotal > 0 ? (activeAgents / activeTotal) * 100 : 0
            const jobPct = activeTotal > 0 ? (activeJobs / activeTotal) * 100 : 0

            const uptimeSec = Number(health.uptimeSeconds)
            const uptimeValid = Number.isFinite(uptimeSec) && uptimeSec >= 0
            // 启动时刻以最近一次 health 响应的落地时刻为基准：重渲染不再读 Date.now()，
            // 否则每次状态变化都会把启动时间往后推。
            const startedAt = uptimeValid && healthSampleAt !== null ? healthSampleAt - uptimeSec * 1000 : null
            const startedText = startedAt !== null ? `${formatShortDate(startedAt)} ${formatClockTime(startedAt)}` : '—'
            const startedFull = startedAt !== null ? `${formatShortDate(startedAt)} ${formatClockSeconds(startedAt)}` : ''
            const uptimeHint = uptimeValid
              ? translate('overview.uptime.hint', {
                  hours: Math.floor(uptimeSec / 3600),
                  minutes: Math.floor((uptimeSec % 3600) / 60),
                  start: startedFull,
                })
              : undefined

            return React.createElement('div', { 'data-testid': 'health-display', style: Object.assign({}, overviewBody) },
              React.createElement('div', { 'data-testid': 'overview-env-bar', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '10px', paddingBottom: '8px', borderBottom: '1px solid var(--dsh-svc-border)' } },
                React.createElement('span', { 'data-testid': 'overview-env-platform', style: envChipStyle },
                  React.createElement('span', null, translate('health.platform')),
                  React.createElement('strong', { style: { color: 'var(--dsw-alias-label-primary)', fontWeight: 600 } }, platformLabel)),
                React.createElement('span', { 'data-testid': 'overview-env-node', style: envChipStyle },
                  React.createElement('span', null, translate('health.nodeVersion')),
                  React.createElement('code', { style: { color: 'var(--dsw-alias-label-primary)', fontWeight: 600, fontSize: '12px' } }, nodeLabel))),
              React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(210px, 100%), 1fr))', gap: '12px 18px' } },
                React.createElement('div', { 'data-testid': 'overview-card-memory', style: overviewStatCard },
                  React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                    React.createElement('span', { style: statLabelStyle }, translate('health.rss')),
                    rssDeltaBadge),
                  React.createElement('div', { style: statValueStyle }, rssValid ? formatMemorySize(rssNum) : '—'),
                  rssSparkline),
                React.createElement('div', { 'data-testid': 'overview-card-sessions', style: overviewStatCard },
                  React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                    React.createElement('span', { style: statLabelStyle }, translate('health.liveSessions'))),
                  React.createElement('div', { style: { display: 'flex', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap' } },
                    React.createElement('span', { style: statValueStyle }, String(liveCount)),
                    React.createElement('span', { style: statSubStyle }, `/ ${translate('health.persistedSessions')} `, React.createElement('strong', { style: { color: 'var(--dsw-alias-label-secondary)', fontWeight: 600 } }, persistedText))),
                  React.createElement('div', { 'data-testid': 'overview-sessions-bar', 'aria-hidden': 'true', style: { height: '6px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                    React.createElement('div', { style: { height: '100%', width: sessionFillPct + '%', background: chartColor, ...fullRound('999px'), transition: 'width 200ms ease' } })),
                  React.createElement('div', { style: statSubStyle }, persistedValid ? translate('overview.sessions.activeShare', { pct: sessionShareText }) : translate('overview.sessions.liveOnly'))),
                React.createElement('div', { 'data-testid': 'overview-card-load', style: overviewStatCard },
                  React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                    React.createElement('span', { style: statLabelStyle }, translate('overview.load.title')),
                    React.createElement('span', { style: svcBadgeStyle(activeTotal > 0 ? 'success' : 'neutral') }, translate(activeTotal > 0 ? 'overview.load.running' : 'overview.load.idle'))),
                  React.createElement('div', { style: statValueStyle }, String(activeTotal)),
                  React.createElement('div', { 'data-testid': 'overview-load-bar', 'aria-hidden': 'true', style: { height: '6px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: activeAgents > 0 && activeJobs > 0 ? '2px' : 0 } },
                    activeAgents > 0 ? React.createElement('div', { style: { height: '100%', width: agentPct + '%', background: chartColor } }) : null,
                    activeJobs > 0 ? React.createElement('div', { style: { height: '100%', width: jobPct + '%', background: jobColor } }) : null),
                  React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', ...statSubStyle } },
                    React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                      React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: chartColor } }),
                      `${translate('health.activeAgents')} ${activeAgents}`),
                    React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                      React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: jobColor } }),
                      `${translate('health.activeJobs')} ${activeJobs}`))),
                React.createElement('div', { 'data-testid': 'overview-card-uptime', style: overviewStatCard },
                  React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                    React.createElement('span', { style: statLabelStyle }, translate('health.uptime'))),
                  React.createElement('div', {
                    'data-testid': 'overview-uptime-value', className: 'dshsvc-number-hint', title: uptimeHint,
                    style: Object.assign({}, statValueStyle, { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: '2px 6px' }),
                  }, uptimeValid
                    ? formatUptimeParts(uptimeSec).map(([unit, value]) => React.createElement('span', { key: unit, style: { display: 'inline-flex', alignItems: 'baseline', gap: '2px' } },
                        React.createElement('span', { style: { color: 'var(--dsw-alias-label-primary)', fontWeight: 700, fontVariantNumeric: 'tabular-nums' } }, String(value)),
                        React.createElement('span', { style: { fontSize: '11px', fontWeight: 500, color: 'var(--dsw-alias-label-secondary)', lineHeight: 1 } }, translate(`overview.uptime.unit.${unit}`))))
                    : '—'),
                  React.createElement('div', { 'data-testid': 'overview-uptime-since', title: startedAt !== null ? translate('overview.uptime.startedAt', { time: startedFull }) : undefined, style: statSubStyle }, translate('overview.uptime.since', { time: startedText })))))
          }

          const containerInfoBlock = React.createElement('div', { key: 'container-info', 'data-testid': 'overview-widget-runtime', style: card },
            React.createElement('div', { style: sectionTitle }, translate('overview.container')),
            health
              ? renderRuntimeCards()
              : React.createElement('p', { style: hint }, healthError || translate('version.loading')))

          const overviewErrorsBlock = React.createElement('div', { key: 'overview-errors', style: card },
            React.createElement('div', { 'data-testid': 'overview-errors-title', style: sectionTitle }, translate('overview.errors')),
            React.createElement('div', { 'data-testid': 'overview-errors-region', style: overviewBody },
              React.createElement('div', { style: Object.assign({}, hint, { margin: '-3px 0 7px' }) }, translate('usage.errors.recent')),
              totalErrorHits > 0
                ? React.createElement('div', { 'data-testid': 'overview-errors-bar', style: { marginBottom: '10px', display: 'grid', gap: '5px' } },
                    React.createElement('div', { 'aria-hidden': 'true', style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: modelErrorHits > 0 && toolErrorHits > 0 ? '2px' : 0 } },
                      modelErrorHits > 0 ? React.createElement('div', { style: { height: '100%', width: `${(modelErrorHits / totalErrorHits) * 100}%`, background: '#e5484d' } }) : null,
                      toolErrorHits > 0 ? React.createElement('div', { style: { height: '100%', width: `${(toolErrorHits / totalErrorHits) * 100}%`, background: '#f3a83b' } }) : null),
                    React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' } },
                      modelErrorHits > 0
                        ? React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                            React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: '#e5484d' } }),
                            translate('overview.errors.modelHits', { count: modelErrorHits, pct: Math.round((modelErrorHits / totalErrorHits) * 100) }))
                        : null,
                      toolErrorHits > 0
                        ? React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                            React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: '#f3a83b' } }),
                            translate('overview.errors.toolHits', { count: toolErrorHits, pct: Math.round((toolErrorHits / totalErrorHits) * 100) }))
                        : null))
                : null,
              React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,320px),1fr))', gap: '8px 20px' } },
                React.createElement('div', null,
                  React.createElement('button', { style: toggle, 'aria-expanded': String(modelErrorsOpen), onClick: () => setModelErrorsOpen((value) => !value) }, controlGlyph('expand', modelErrorsOpen), `${translate('usage.errors.toggle', { count: modelErrors.length })}`),
                  modelErrorsOpen ? React.createElement('div', { style: { padding: '0 2px 8px' } }, errorList('model', modelErrors)) : null),
                React.createElement('div', null,
                  React.createElement('button', { style: toggle, 'aria-expanded': String(toolErrorsOpen), onClick: () => setToolErrorsOpen((value) => !value) }, controlGlyph('expand', toolErrorsOpen), `${translate('usage.toolErrors.toggle', { count: toolErrors.length })}`),
                  toolErrorsOpen ? React.createElement('div', { style: { padding: '0 2px 8px' } }, errorList('tool', toolErrors)) : null))))
          // 有更新时状态文本本身可点击：小三角 + 「有新版本：…」整体切换新版 release 内容的展开/收起。
          const chevronIcon = (open) => React.createElement('svg', { xmlns: 'http://www.w3.org/2000/svg', width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, style: { flexShrink: 0, display: 'block', transition: 'transform 150ms ease', transform: open ? 'rotate(90deg)' : 'none' } },
            React.createElement('path', { d: 'M9 6l6 6-6 6' }))
          // 更新日志默认选中当前版；
          // 「有新版本」那条路不在这里，它是状态文本本身可点（见 versionRow）。
          const notesEntry = (id) => {
            if (notesHostUnsupportedRef.current === true) return null
            const open = notesState.kind === id && notesState.variant === 'current' && notesState.phase !== 'idle'
            return React.createElement('button', {
              type: 'button',
              'data-testid': `version-${id}-notes-toggle`,
              'aria-expanded': String(open),
              title: translate(open ? 'update.notes.hide' : 'update.notes.button'),
              onClick: () => { toggleNotes(id, 'current') },
              className: 'dshsvc-version-changelog-btn',
            }, React.createElement('span', null, translate('update.notes.button')), chevronIcon(open))
          }
          // DSH Web 官方 favicon 的鲸鱼轮廓，随主题前景色显示。
          const versionIcon = (id) => {
            const plugin = id === 'plugin'
            return React.createElement('span', {
              'aria-hidden': 'true', 'data-testid': `version-${id}-icon`,
              style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '24px', height: '24px', color: 'var(--dsw-alias-label-primary)', flexShrink: 0 },
            }, plugin
              ? serviceMark(22)
              : React.createElement('svg', { width: 22, height: 22, viewBox: '0 0 50 50', fill: 'currentColor' },
                  React.createElement('path', { d: 'M48.8354 10.0479C48.3232 9.79199 48.1025 10.2798 47.8032 10.5278C47.7007 10.6079 47.6143 10.7119 47.5273 10.8076C46.7793 11.624 45.9048 12.1597 44.7622 12.0957C43.0923 12 41.666 12.5356 40.4058 13.8398C40.1377 12.2319 39.2476 11.272 37.8926 10.6558C37.1836 10.3359 36.4668 10.0156 35.9702 9.31982C35.6235 8.82373 35.5293 8.27197 35.356 7.72754C35.2456 7.3999 35.1353 7.06396 34.7651 7.00781C34.3633 6.94385 34.2056 7.2876 34.0479 7.57568C33.418 8.75195 33.1733 10.0479 33.1973 11.3599C33.2524 14.312 34.4736 16.6641 36.8999 18.3359C37.1758 18.5278 37.2466 18.7197 37.1597 19C36.9946 19.5757 36.7974 20.1357 36.624 20.7119C36.5137 21.0801 36.3486 21.1597 35.9624 21C34.6309 20.4321 33.481 19.5918 32.4644 18.5757C30.7393 16.8721 29.1792 14.9917 27.2334 13.52C26.7764 13.1758 26.3193 12.856 25.8467 12.5518C23.8618 10.584 26.1069 8.96777 26.627 8.77588C27.1704 8.57568 26.8159 7.8877 25.0591 7.896C23.3022 7.90381 21.6953 8.50391 19.647 9.30371C19.3477 9.42383 19.0322 9.51172 18.7095 9.58398C16.8501 9.22363 14.9199 9.14355 12.9033 9.37598C9.10596 9.80762 6.07275 11.6396 3.84326 14.7681C1.16455 18.5278 0.53418 22.7998 1.30664 27.2559C2.11768 31.9521 4.46582 35.8398 8.07373 38.8799C11.8159 42.0322 16.1255 43.5762 21.041 43.2803C24.0269 43.104 27.3516 42.6963 31.1016 39.4561C32.0469 39.936 33.0396 40.1279 34.686 40.272C35.9546 40.3921 37.1758 40.208 38.1211 40.0078C39.6021 39.688 39.4995 38.2881 38.9639 38.0322C34.623 35.9678 35.5762 36.8081 34.71 36.1279C36.9155 33.4639 40.2402 30.6958 41.54 21.728C41.6426 21.0161 41.5557 20.5679 41.54 19.9917C41.5322 19.6396 41.6108 19.5039 42.0049 19.4639C43.0923 19.3359 44.1479 19.0317 45.1167 18.4878C47.9292 16.9199 49.064 14.3438 49.3315 11.2559C49.3711 10.7837 49.3237 10.2959 48.8354 10.0479ZM24.3262 37.8398C20.1196 34.4639 18.0791 33.3521 17.2358 33.3999C16.4482 33.4482 16.5898 34.3682 16.7632 34.9678C16.9443 35.5601 17.1812 35.9683 17.5117 36.4878C17.7402 36.832 17.8979 37.3442 17.2832 37.728C15.9282 38.584 13.5728 37.4399 13.4624 37.3838C10.7207 35.7358 8.42822 33.5601 6.81348 30.584C5.25342 27.7197 4.34766 24.6479 4.19775 21.3677C4.1582 20.5757 4.38672 20.2959 5.15869 20.1519C6.17529 19.96 7.22314 19.9199 8.23926 20.0718C12.5327 20.7119 16.1885 22.6719 19.2529 25.7759C21.002 27.5439 22.3252 29.6558 23.6885 31.7202C25.1377 33.9121 26.6978 36 28.6831 37.7119C29.3843 38.312 29.9434 38.7681 30.479 39.104C28.8643 39.2881 26.1699 39.3281 24.3262 37.8398ZM26.3433 24.6001C26.3433 24.248 26.6191 23.9678 26.9658 23.9678C27.0444 23.9678 27.1152 23.9839 27.1782 24.0078C27.2651 24.04 27.3438 24.0879 27.4067 24.1602C27.5171 24.272 27.5801 24.4321 27.5801 24.6001C27.5801 24.9521 27.3042 25.2319 26.9575 25.2319C26.6108 25.2319 26.3433 24.9521 26.3433 24.6001ZM32.6064 27.8799C32.2046 28.0479 31.8027 28.1919 31.4165 28.208C30.8179 28.2397 30.1641 27.9922 29.8096 27.688C29.2583 27.2158 28.8643 26.9521 28.6987 26.1279C28.6279 25.7759 28.6675 25.2319 28.7305 24.9199C28.8721 24.248 28.7144 23.8159 28.2495 23.4238C27.8716 23.104 27.3911 23.0161 26.8633 23.0161C26.666 23.0161 26.4849 22.9277 26.3511 22.856C26.1304 22.7441 25.9492 22.4639 26.1226 22.1201C26.1777 22.0078 26.4458 21.7358 26.5088 21.688C27.2256 21.272 28.0527 21.4077 28.8169 21.7197C29.5259 22.0161 30.0615 22.5601 30.834 23.3281C31.6216 24.2559 31.7632 24.5117 32.2124 25.208C32.5669 25.752 32.8901 26.312 33.1104 26.9521C33.2446 27.3521 33.0713 27.6802 32.6064 27.8799Z' })))
          }
          const versionRow = (id, label, fallbackVersion, state, action, latestNotes, topBorder) => {
            const statusText = !state
              ? (updateError || translate('update.checking'))
              : state.restartPending ? translate('update.installedPendingRestart', { version: state.current || fallbackVersion || '' })
                : state.status === 'unpublished' ? translate('update.unpublished')
                  : state.status === 'unavailable' ? translate('update.unavailable')
                    : state.upToDate ? translate('update.current')
                      : translate('update.available', { version: state.latest })
            const isUpToDate = Boolean(state && !state.restartPending && state.status !== 'unpublished' && state.status !== 'unavailable' && state.upToDate)
            const available = Boolean(state && !state.restartPending && state.status !== 'unpublished' && state.status !== 'unavailable' && !state.upToDate)
            const notesOpen = latestNotes !== undefined && notesState.kind === latestNotes && notesState.variant === 'latest' && notesState.phase !== 'idle'
            const clickable = available && latestNotes !== undefined && latestNotesHostUnsupportedRef.current !== true
            // 普通更新不是警告。仅待重启使用警示色，旧宿主无新版日志时不显示操作箭头。
            const statusIndicatorStyle = {
              display: 'inline-flex', alignItems: 'center', gap: '5px', maxWidth: '100%',
              padding: '0 5px', minHeight: '28px', borderRadius: '6px', border: 0, background: 'transparent',
              font: 'inherit', fontSize: '12px', fontWeight: clickable ? 550 : 450, lineHeight: '18px',
              fontVariantNumeric: 'tabular-nums', textAlign: 'start',
              color: state?.restartPending ? 'var(--dsw-alias-state-warn-primary)' : clickable ? 'var(--dsh-svc-brand)' : 'var(--dsw-alias-label-secondary)',
              cursor: clickable ? 'pointer' : 'default',
            }
            const statusLabel = React.createElement('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, statusText)
            const rightSide = clickable
              ? React.createElement('button', { type: 'button', className: 'dshsvc-version-status-pill', 'aria-expanded': notesOpen, 'aria-label': translate(notesOpen ? 'update.notes.hide' : 'update.notes.viewLatest', { version: state.latest }), title: translate(notesOpen ? 'update.notes.hide' : 'update.notes.button'), style: statusIndicatorStyle, onClick: () => { toggleNotes(latestNotes, 'latest') } },
                  statusLabel, chevronIcon(notesOpen))
              : React.createElement('div', { className: 'dshsvc-version-status-pill', style: statusIndicatorStyle },
                  isUpToDate ? React.createElement('span', { 'aria-hidden': true, style: { display: 'inline-flex', color: 'var(--dsh-svc-success)' } }, refreshCheckGlyph()) : null,
                  statusLabel)
            const versionBadgeStyle = {
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: '12px',
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
              color: 'var(--dsw-alias-label-primary)',
              background: 'var(--dsh-svc-raised-bg)',
              border: 0,
              borderRadius: '6px',
              padding: '2px 8px',
              lineHeight: '18px',
              whiteSpace: 'nowrap',
              marginLeft: '16px',
            }
            // 行内只有三件 inline 级内容落列：label、版本号、入口按钮；status 占第四列靠右。
            // 行内样式的 flex 布局是 @supports 缺席时的回落面，共享列由上面的 CSS 覆盖。
            return React.createElement('div', { key: id, className: 'dshsvc-version-row', style: { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px 16px', padding: '10px 6px', borderRadius: '8px', borderTop: topBorder ? '1px solid var(--dsw-alias-border-l1)' : 0 } },
              React.createElement('div', { className: 'dshsvc-version-identity', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 } },
                React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 650, whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-primary)' } }, versionIcon(id), `${label} `),
                state?.url
                  ? React.createElement('a', { 'data-testid': `version-${id}-link`, href: state.url, title: translate('version.github', { name: label }), target: '_blank', rel: 'noreferrer', style: versionBadgeStyle }, state.current || fallbackVersion || translate('version.loading'))
                  : React.createElement('code', { style: versionBadgeStyle }, state?.current || fallbackVersion || translate('version.loading')),
                // 入口紧跟在当前版本号之后：读作「这一版改了什么」的注脚。
                notesEntry(id)),
              React.createElement('div', { className: 'dshsvc-version-status', style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: '8px', fontSize: '12px', minWidth: 0, overflowWrap: 'anywhere' } }, rightSide, action || null))
          }
          // 版本信息区块：两行都在有更新时由状态文本（小三角 + 有新版本）行内下拉展开新版 release 信息
          const dshUpdate = updateInfo?.dsh
          const pluginUpdate = updateInfo?.plugin && !updateInfo.plugin.upToDate && updateInfo.plugin.status === 'available'
          // 磁盘已装版本比运行进程新 = 升级已落地、只差重启（手动启动环境尤其常见）：这是宿主事实，
          // 不是本次点击的临时状态——重挂载、刷新页面后依然成立，升级按钮不再冒出来骗人
          // （用户点名，2026-09-12）。旧宿主无 installedVersion 时 compareSemver 得 null，退回现状。
          const runningPluginVersion = pluginVersion || updateInfo?.plugin?.current || null
          const installedAhead = compareSemver(installedVersion, runningPluginVersion) === 1
          const pluginRestartPending = upgradeManualPending || installedAhead
          const pluginState = pluginRestartPending && installedVersion !== null
            ? Object.assign({}, updateInfo?.plugin, { current: installedVersion, restartPending: true })
            : updateInfo?.plugin
          // 桌面端（DSH Desktop）：插件由应用自己安装，命令行升级在桌面端不可用 ⇒ 按钮保持可见
          // 但置灰并给出同一指引，而不是让用户点下去才吃一个错误码（宿主端点另有短路兜底）。
          const desktopManaged = runtimeEnv !== null && runtimeEnv.electronShell === true
          // 确认后果或已装好待重启期间收起升级按钮，避免重复触发或撞 no-newer-version 守卫。
          const pluginAction = pluginUpdate && !pluginRestartPending && !upgradeManualConfirm
            ? React.createElement('button', { className: svcButtonClass('brandGhost', 'xs'), disabled: upgradeBusy || desktopManaged, title: desktopManaged ? translate('update.desktopManagedUpgrade') : undefined, onClick: upgradePlugin }, translate(upgradeBusy ? 'update.upgrading' : 'update.upgrade'))
            : null
          // 桌面端升级指引：只在「有可升级版本」或「已装好待重启」时出现，无新版本时不占版面。
          const desktopUpgradeNote = desktopManaged && (pluginUpdate || pluginRestartPending)
            ? React.createElement('p', { 'data-testid': 'upgrade-desktop-note', style: Object.assign({}, hint, { margin: '6px 0 0' }) }, translate('update.desktopManagedUpgrade'))
            : null
          // 手动重启指引：本次点击刚装好，或（事实层面）已装好待重启且当前是手动启动环境。
          // 托管环境由恢复轮询接管，不重复提示；桌面端与手动启动同理（宿主不退出、不会有新实例）。
          const manualRestartHint = upgradeManualPending || (installedAhead && runtimeEnv !== null && (runtimeEnv.manualStartLikely === true || desktopManaged))
          // 「本次更新内容」正文：折叠面板挂在触发它的那一行下方（`notesState.kind` 决定归属），
          // 正文按不可信文本渲染——能复用官方 MarkdownText 就用（与官方聊天观感一致、
          // 默认拒原始 HTML/危险链接），官方 seed 缺席的老外壳回落 pre-wrap 纯文本。
          // 同一 kind 的两种版本面（当前 / 新版）共用一个显示槽：面板归属由 variant 区分，
          // 测试 id 用 variant 后缀，两处入口各自命中自己的面板与状态节点。
          const releaseNotesPanel = (kind) => {
            if (notesState.kind !== kind || notesState.phase === 'idle') return null
            const variant = notesState.variant === 'latest' ? 'latest' : 'current'
            const testId = (suffix) => `version-${kind}-notes-${variant}${suffix}`
            const info = kind === 'plugin' ? pluginState : dshUpdate
            const initial = notesState.value?.version || (variant === 'latest' ? info?.latest : info?.current || (kind === 'plugin' ? pluginVersion : version))
            // 身份基准：插件取磁盘实际安装版本（升级落地未重启时即新版本），DSH 取运行版本；
            // 不能用可升级版本 latest 冒充当前版本。
            const currentVersion = kind === 'plugin'
              ? (installedVersion !== null && installedVersion !== undefined ? installedVersion : (runningPluginVersion || pluginVersion || null))
              : (version || dshUpdate?.current || null)
            const list = releaseHistory[kind]
            const history = Array.isArray(list) ? list : []
            // 已安装/运行版本与当前查看的版本都必须留在标签里，即使它不在最近 8 个 release 中；
            // 其余位置按新到旧取，总数仍封顶 8。
            const mustKeep = []
            if (typeof initial === 'string' && initial !== '' && !mustKeep.includes(initial)) mustKeep.push(initial)
            if (typeof currentVersion === 'string' && currentVersion !== '' && !mustKeep.includes(currentVersion)) mustKeep.push(currentVersion)
            const restVersions = Array.from(new Set(history.map(entry => entry?.version).filter(v => typeof v === 'string' && v !== ''))).filter(v => !mustKeep.includes(v))
            const versions = [...mustKeep, ...restVersions.slice(0, Math.max(0, 8 - mustKeep.length))]
              .sort((a, b) => compareSemver(b, a) || 0)
            const selected = history.find(entry => entry.version === selectedRelease && entry.version !== initial)
            const meta = selected || notesState.value || history.find(entry => entry.version === initial) || null
            const phase = meta ? 'ready' : notesState.phase
            const viewedVersion = selected?.version || initial
            // 发布日期只认可解析的字段；缺失/坏值宁可不说，也不猜。
            const publishedDate = (value) => {
              if (typeof value !== 'string' || value.trim() === '') return null
              const at = Date.parse(value)
              if (!Number.isFinite(at)) return null
              return new Date(at).toISOString().slice(0, 10)
            }
            const chipIdentity = (v) => {
              if (currentVersion !== null && v === currentVersion) {
                return translate(kind === 'plugin' ? 'update.notes.chip.currentPlugin' : 'update.notes.chip.currentDsh')
              }
              if (info?.latest && v === info.latest && info?.upToDate === false) return translate('update.notes.chip.available')
              return translate('update.notes.chip.other')
            }
            const chipPublished = (v) => {
              const entry = history.find(item => item.version === v)
              const loaded = notesState.value && notesState.value.version === v ? notesState.value : null
              return publishedDate(entry?.publishedAt) || publishedDate(loaded?.publishedAt)
            }
            const selectReleaseChip = (v) => {
              if (history.some(entry => entry.version === v)) {
                setSelectedRelease(v === initial ? null : v)
                return
              }
              if (v === initial) { setSelectedRelease(null); return }
              // 当前版本不在 release-history 中：它由当前版入口（variant=current）承载，
              // 切到对应版本面读取，不用历史里不存在的条目冒充正文。
              if (v === currentVersion) { void toggleNotes(kind, 'current'); return }
            }
            const chips = versions.length > 0 ? React.createElement('div', {
              role: 'group', 'aria-label': translate('update.notes.versions'),
              style: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
            }, ...versions.slice(0, 8).map(v => React.createElement('button', {
              key: v, type: 'button', className: 'dshsvc-release-chip', title: [chipIdentity(v), chipPublished(v) ? translate('update.notes.publishedAt', { date: chipPublished(v) }) : null].filter(Boolean).join('\n'),
              'data-testid': `version-${kind}-release-${v}`,
              'data-current': v === currentVersion ? 'true' : undefined,
              'aria-label': translate('update.notes.version', { version: v }),
              'aria-pressed': v === viewedVersion,
              onClick: () => selectReleaseChip(v),
              style: { display: 'inline-flex', alignItems: 'center', gap: '5px' },
            },
              v === currentVersion ? React.createElement('span', { key: 'dot', 'aria-hidden': 'true', 'data-testid': `version-${kind}-release-${v}-current`, style: { width: '6px', height: '6px', flexShrink: 0, ...fullRound('50%'), background: 'currentColor' } }) : null,
              React.createElement('span', { key: 'version' }, v)))) : null
            const historyStatus = typeof list === 'string'
              ? React.createElement('div', { role: 'status', style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', minHeight: '28px' } },
                  translate(list === 'unsupported' ? 'update.notes.historyUnsupported' : list === 'loading' ? 'update.notes.historyLoading' : 'update.notes.historyFailed'),
                  list === 'error' ? React.createElement('button', { type: 'button', className: svcButtonClass('ghost', 'xs'), onClick: () => loadHistory(kind) }, translate('update.notes.retry')) : null)
              : null
            const body = phase === 'loading'
              ? React.createElement('p', { 'data-testid': testId('-loading'), style: { margin: 0, fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('update.notes.loading'))
              // 待定态（上游先发 npm、release 稍后补）：中性文字 + 「重试」按钮，不是错误。
              // 红色 + role="alert" 会把它讲成故障，而这里既不是故障、用户也无事可做。
              : phase === 'pending'
                ? React.createElement('div', { 'data-testid': testId('-pending'), style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' } },
                    React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
                      translate('update.notes.error.release-not-found')),
                    React.createElement('button', {
                      type: 'button',
                      'data-testid': testId('-retry'),
                      onClick: () => { loadNotes(kind, variant) },
                      className: svcButtonClass('ghost', 'xs'),
                    }, translate('update.notes.retry')))
                : phase === 'error'
                  ? React.createElement('p', { 'data-testid': testId('-error'), role: 'alert', style: { margin: 0, fontSize: '12px', color: 'var(--dsw-alias-state-error-primary)' } },
                      translate('update.notes.error.' + (typeof notesState.error === 'string' && notesState.error !== '' ? notesState.error : 'release-unavailable')))
                  : typeof meta?.notes === 'string' && meta.notes.trim() !== ''
                    ? React.createElement('div', { 'data-testid': testId('-body'), style: { fontSize: '12px', color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere' } },
                        sessionMarkdownText !== null
                          ? React.createElement(sessionMarkdownText, { text: meta.notes, labels: sessionMarkdownLabels(translate) })
                          : React.createElement('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.6 } }, meta.notes))
                    : React.createElement('p', { 'data-testid': testId('-empty'), style: { margin: 0, fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('update.notes.empty'))
            const metaLine = meta === null ? [] : [
              // 新版正文先把版本号摆出来：状态行只写「有新版本：x」，正文头部再明确这一份是哪一版。
              (variant === 'latest' || selected) && typeof meta.version === 'string' && meta.version !== ''
                ? React.createElement('span', { key: 'version', style: { color: 'var(--dsw-alias-label-secondary)', fontWeight: 600 } }, translate('update.notes.version', { version: meta.version }))
                : null,
              (() => {
                const date = meta === null ? null : publishedDate(meta.publishedAt)
                return date ? React.createElement('span', { key: 'published' }, translate('update.notes.publishedAt', { date })) : null
              })(),
              meta.prerelease === true ? React.createElement('span', { key: 'prerelease', style: { color: 'var(--dsw-alias-state-warn-primary)' } }, translate('update.notes.prerelease')) : null,
            ].filter((node) => node !== null)
            const metaTruncated = meta !== null && meta.truncated === true
              ? React.createElement('div', { 'data-testid': testId('-truncated'), style: { display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } },
                  React.createElement('span', null, translate('update.notes.truncated', { chars: Number(meta.notesLimit) > 0 ? meta.notesLimit : 20000 })))
              : null
            return React.createElement('div', { 'data-testid': `version-${kind}-notes`, 'data-dshsvc-notes-panel': '', ref: notesPanelRef, style: { marginTop: '4px', marginBottom: '6px', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsh-svc-raised-bg)', display: 'flex', flexDirection: 'column', gap: '8px' } },
              chips,
              historyStatus,
              // 标签下、正文前：版本/发布日期/预发布状态先交代清楚。
              metaLine.length > 0
                ? React.createElement('div', { 'data-testid': testId('-meta'), style: { display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, ...metaLine)
                : null,
              body,
              metaTruncated)
          }
          // 版本卡只放版本与升级：运行环境信息在健康诊断检查项与重启确认提示中呈现（用户复核口径）。
          const retryUpdateButton = React.createElement('button', {
            type: 'button', className: svcButtonClass('ghost', 'sm'), style: { flex: 'none' },
            'data-testid': 'overview-retry-update', disabled: retryingUpdate || retryCooling, onClick: retryUpdate,
          }, translate(retryingUpdate ? 'update.checking' : 'overview.retryUpdate'))
          const versionBlock = React.createElement('div', { key: 'version-card', 'data-testid': 'version-card', style: card },
            React.createElement('div', { key: 'title', style: sectionTitle }, translate('version.title')),
            React.createElement('div', { className: 'dshsvc-version-surface', style: overviewBody },
              versionRow('plugin', 'dsh-service', pluginVersion, pluginState, pluginAction, 'plugin', false),
              releaseNotesPanel('plugin'),
              versionRow('dsh', 'DSH', version, dshUpdate, null, 'dsh', true),
              releaseNotesPanel('dsh'),
              updateNetwork?.failed > 0 && (!updateNetwork.code || disabledAlerts.includes('network')) ? retryUpdateButton : null,
              upgradeManualConfirm
                ? React.createElement('div', { 'data-testid': 'upgrade-manual-confirm', style: { marginTop: '10px', padding: '10px 12px', borderRadius: '6px', background: 'rgba(211,51,51,0.08)', border: '1px solid rgba(211,51,51,0.3)' } },
                    React.createElement('p', { style: { margin: '0 0 6px', color: 'var(--dsw-alias-state-error-primary)', fontSize: '13px', fontWeight: 600 } }, translate('update.manualConfirmTitle')),
                    React.createElement('p', { style: Object.assign({}, hint, { margin: '0 0 8px' }) }, translate('update.manualConfirm')),
                    React.createElement('div', { style: row },
                      React.createElement('button', { className: svcButtonClass('dangerGhost', 'sm'), 'data-variant': 'dangerGhost', disabled: upgradeBusy, onClick: upgradePlugin }, translate(upgradeBusy ? 'update.upgrading' : 'update.manualProceed')),
                      React.createElement('button', { className: svcButtonClass('ghost', 'sm'), disabled: upgradeBusy, onClick: () => setUpgradeManualConfirm(false) }, translate('restart.cancel'))))
                : null,
              manualRestartHint
                ? React.createElement('div', { 'data-testid': 'upgrade-manual-pending', style: { marginTop: '10px', padding: '10px 12px', borderRadius: '6px', border: '1px solid var(--dsw-alias-state-warn-primary)', background: 'var(--dsh-svc-raised-bg)' } },
                    React.createElement('p', { style: { margin: '0 0 4px', color: 'var(--dsw-alias-state-warn-primary)', fontSize: '13px', fontWeight: 650 } }, translate(desktopManaged ? 'update.manualRestartTitleDesktop' : 'update.manualRestartTitle')),
                    React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate(desktopManaged ? 'update.manualRestartBodyDesktop' : 'update.manualRestartBody')))
                : null,
              desktopUpgradeNote,
              upgradeError ? React.createElement('p', { style: Object.assign({}, hint, { color: 'var(--dsw-alias-state-error-primary)', margin: '4px 0 0' }) }, upgradeError) : null))

          // ── 概览状态聚合与仪表盘布局（2026-12-23 图形化升级）──
          // 状态总览 → 可行动项（仅在存在时）→ 运行指标图形卡 → 备份快照摘要 → 版本信息 → 近期报错。
          // 严重度 error > warning > info > normal：error=RPC/健康/诊断/备份/统计/额度/重启错误；
          // warning=权限异常/非 advisory 诊断警告；info=可更新/无备份。
          // 额度窗口占用不再聚合进概览状态；运行环境（疑似终端手动启动）不进概览状态项。
          const pendingRestart = pluginRestartPending || pluginState?.restartPending || dshUpdate?.restartPending
          const updateOutdated = (!dshUpdate?.restartPending && dshUpdate?.upToDate === false) ||
            (!pluginRestartPending && !pluginState?.restartPending && pluginState?.upToDate === false)
          const directoryIssue = features.backupMaintenance !== false && health?.backupDirectoryIssue
          const backupLoaded = features.backupMaintenance !== false && !directoryIssue && backupListReady && !backupBusy && !backupError
          const failingChecks = (diagnostics?.checks || []).filter((check) => check.status === 'error' || (check.status === 'warning' && check.advisory !== true && check.id !== 'permissions'))
          const statusItems = []
          if (diagnosticsFailed && featureEnabled('healthDiagnostics')) statusItems.push({ level: 'error', text: translate('health.failed'), page: 'diagnostics' })
          if (healthError) statusItems.push({ level: 'error', text: healthError, page: 'diagnostics' })
          if (usageError && features.modelUsage !== false) statusItems.push({ level: 'error', text: usageError, page: 'usage' })
          if (directoryIssue) statusItems.push({ level: 'error', text: translate(directoryIssue === 'invalid' ? 'overview.backupInvalid' : 'overview.backupAccess'), page: 'backup' })
          else if (backupError && features.backupMaintenance !== false) statusItems.push({ level: 'error', text: backupError, page: 'backup' })
          if (restartFlowState.error) statusItems.push({ level: 'error', text: String(restartFlowState.error), page: 'restart' })
          if (permissionError) statusItems.push({ level: 'error', text: permissionError, page: 'diagnostics' })
          for (const check of failingChecks) {
            if (check.id === 'backup-storage' && (directoryIssue || backupError)) continue
            if (check.id === 'plugins' && health?.pluginFailures != null && healthSampleAt >= diagnosticsLoadedAt) continue
            statusItems.push({ type: check.id === 'plugins' ? 'plugins' : 'diagnostics', identity: check.id, level: check.status === 'error' ? 'error' : 'warning', text: translate(`health.check.${check.id}`) + '：' + diagnosticDetail(check), page: 'diagnostics' })
          }
          const namesOf = (items) => items.slice(0, 3).join(translate('tabs.alert.join')) + (items.length > 3 ? '…' : '')
          const warn = (type, text, page, identity) => statusItems.push({ type, level: 'warning', text, page, identity })
          const auth = (health?.modelAuthFailures || []).map(item => item.provider).sort()
          for (const provider of auth) warn('auth', translate('overview.authFailed', { names: provider }), 'providers', provider)
          const quota = (health?.quotaQueryFailures || []).filter(item => item.failed >= limits.quota).map(item => item.provider)
          if (features.quotaLookup !== false) {
            for (const provider of quota) warn('quota', translate('alerts.quotaText', { times: limits.quota, names: provider }), 'quota', provider)
          }
          const failedUsage = health?.usageSyncFailure
          if (!usageError && features.modelUsage !== false && failedUsage?.pendingNewSessions > 0 && failedUsage.consecutiveFailures >= limits.usage) warn('usage', translate('alerts.usageText', { times: failedUsage.consecutiveFailures, count: failedUsage.pendingNewSessions }), 'usage')
          if (features.subagentRoute !== false && health?.routeIssue) warn('route', translate('overview.routeInvalid'), 'subagent', [health.routeIssue.provider, health.routeIssue.model])
          for (const [type, summary, key, page] of [['schedule', health?.scheduleFailures, 'overview.scheduleFailed', null], ['skills', features.skillManager !== false && health?.skillFailures, 'overview.skillsFailed', 'skills'], ['incompatible', health?.incompatiblePlugins, 'alerts.incompatibleText', null]]) {
            if (!(summary?.failed > 0)) continue
            const names = namesOf(summary.names || [])
            warn(type, translate(key, { count: summary.failed, times: limits.schedule, names: names ? ` (${names})` : '' }), page)
          }
          const failedPlugins = health?.pluginFailures
          if (failedPlugins?.failed > 0 && (healthSampleAt >= diagnosticsLoadedAt || !diagnostics?.checks?.some(check => check.id === 'plugins'))) {
            const names = failedPlugins.names?.join(translate('tabs.alert.join'))
            warn('plugins', translate('overview.pluginsFailed', { count: failedPlugins.failed, names: names ? ` (${names})` : '' }), compareSemver(version, '0.3.0-rc.1') === -1 ? 'diagnostics' : null)
          }
          if (syncFailures.length) warn('sync', translate('overview.syncFailed'), null)
          const disk = health?.disk
          const gib = 1024 ** 3
          const low = disk?.totalBytes > 0 ? disk.availableBytes < limits.diskGB * gib && disk.availableBytes / disk.totalBytes * 100 < limits.diskPct : disk?.low
          if (low) warn('disk', translate('overview.diskLow', { space: formatMemorySize(disk.availableBytes) }), 'cleanup')
          if (backupLoaded && disk?.totalBytes > 0 && backups.totalBytes > limits.largeGB * gib && backups.totalBytes / disk.totalBytes * 100 > limits.largePct) {
            statusItems.push({ type: 'large', level: 'info', text: translate('alerts.largeText', { size: formatMemorySize(backups.totalBytes), pct: +(100 * backups.totalBytes / disk.totalBytes).toFixed(1) }), page: 'backup' })
          }
          if (['dns', 'timeout', 'connect', 'tls'].includes(updateNetwork?.code)) {
            statusItems.push({ type: 'network', identity: [updateNetwork.kind, updateNetwork.code], level: 'warning', text: translate(`overview.network.${updateNetwork.code}`), retry: true })
          }
          if (permissionAbnormal > 0) warn('permissions', translate('permissions.summary.warning', { count: permissionAbnormal }), 'diagnostics')
          if (features.backupMaintenance !== false && restoreCleanupPending) warn('cleanup', translate('backup.cleanupPending'), 'backup')
          if (pendingRestart) statusItems.push({ type: 'restart', identity: installedVersion, level: 'info', text: translate('overview.restartPending'), page: 'restart' })
          if (updateOutdated) statusItems.push({ type: 'update', identity: [dshUpdate?.latest, pluginState?.latest], level: 'info', text: translate('overview.updateAvailable') })
          const expiry = health?.resetCardExpiry
          if (features.quotaLookup !== false && expiry?.count > 0 && expiry.nearest > Date.now()) {
            statusItems.push({ type: 'expiry', identity: [expiry.provider, expiry.nearest], level: 'info', text: translate('overview.cardsExpiring', { days: limits.expiry, count: expiry.count, provider: expiry.provider, date: formatLocalDateTime(expiry.nearest) }), page: 'quota' })
          }
          if (backupLoaded && backups.items.length === 0) statusItems.push({ type: 'empty', level: 'info', text: translate('overview.backupEmpty'), page: 'backup' })
          // createdAt 是备份文件 mtime，不是归档内的快照时间；缺失或无效日期不推断过期。
          else if (backupLoaded && backups.items.every(({ createdAt }) => createdAt && new Date(createdAt).getTime() < Date.now() - limits.old * 86400000)) {
            statusItems.push({ type: 'old', level: 'info', text: translate('overview.backupOld', { days: limits.old }), page: 'backup' })
          }
          const reviewItem = (page) => {
            if (!page || features[MAINTENANCE_TAB_FEATURES[page]] === false || (page === 'providers' && features.modelCatalog === false)) return null
            const primary = page === 'usage' || page === 'quota'
            const modelPage = page === 'subagent' || page === 'providers'
            const label = modelPage ? (page === 'subagent' ? 'tabs.subagentRoute' : 'tabs.providers') : primary ? PRIMARY_TAB_LABELS[page] : MAINTENANCE_TAB_LABELS[page]
            return React.createElement('button', {
              type: 'button', className: svcButtonClass('ghost', 'sm'), style: { flex: 'none' },
              'data-testid': 'overview-review-' + page,
              onClick: () => {
                if (!canLeaveModelConfig()) return
                if (modelPage) setModelsTab(page)
                else if (!primary) selectMaintenanceTab(page)
                setActiveTab(modelPage ? 'models' : primary ? page : 'maintenance')
              },
            }, translate('overview.review', { page: translate(label) }))
          }
          const priority = { error: 0, warning: 1, info: 2 }
          const suppressed = []
          const activeAlerts = statusItems.filter(item => {
            item.key = alertKey(item.type, item.identity)
            if (item.level === 'error') return true
            if (disabledAlerts.includes(item.type)) return false
            if (!muted[item.key]) return true
            suppressed.push(item.key)
            return false
          }).sort((a, b) => priority[a.level] - priority[b.level])
          const snoozedCount = suppressed.length
          const observation = {
            health, updateInfo, updateError, updateNetwork, version, installedVersion, backupLoaded,
            permissions, diagnostics, overviewLayoutReady, quotaEnabled: features.quotaLookup !== false,
          }
          const resolved = Object.keys(muted).filter(key => {
            const entry = muted[key]
            return entry.until === null && !healthError && !statusItems.some(item => item.key === key)
              && ALERT_RULES[entry.type].observed(observation, key)
          })
          const visibleAlerts = alertsExpanded ? activeAlerts : activeAlerts.slice(0, 3)
          const statusLevel = activeAlerts[0]?.level || (statusItems.length ? 'info' : 'normal')
          const statusText = statusLevel === 'normal'
            ? translate('overview.status.normal')
              : !activeAlerts.length ? translate(!snoozedCount || suppressed.some(key => muted[key].until === null) ? 'alerts.hidden' : 'overview.allSnoozed') : translate(`overview.status.${statusLevel}`, { count: activeAlerts.length })
          const overviewStatusBlock = React.createElement('div', { 'data-testid': 'overview-status', style: Object.assign({}, overviewBody, { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', marginBottom: activeAlerts.length === 0 ? '12px' : 0 }) },
            React.createElement('span', { 'aria-hidden': 'true', style: { flex: 'none', width: '10px', height: '10px', ...fullRound('50%'), background: statusLevel === 'normal' ? 'var(--dsh-svc-success)' : statusLevel === 'warning' ? 'var(--dsh-svc-warning)' : statusLevel === 'error' ? 'var(--dsh-svc-danger)' : 'var(--dsh-svc-info)' } }),
            React.createElement('span', { style: { fontSize: '13px', fontWeight: 600, color: 'var(--dsh-svc-text)' } }, statusText),
            React.createElement(AlertRecovery, { resolved: resolved.join(','), clear: restoreAlerts }),
            snoozedCount ? React.createElement('button', { type: 'button', className: svcButtonClass('ghost', 'sm'), 'data-testid': 'overview-restore-alerts', onClick: () => restoreAlerts(suppressed) }, translate(suppressed.some(key => muted[key].until === null) ? 'alerts.restoreHidden' : 'overview.restoreAlerts', { count: snoozedCount })) : null)
          const overviewActionablesBlock = activeAlerts.length === 0
            ? null
            : React.createElement('div', { 'data-testid': 'overview-actionables', style: Object.assign({}, overviewBody, { marginTop: '8px', borderTop: '1px solid var(--dsh-svc-border)' }) },
                visibleAlerts.map((item, index) => React.createElement('div', { key: `${item.key}-${index}`, style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', padding: '6px 2px', fontSize: '12px', borderTop: index === 0 ? 0 : '1px solid var(--dsh-svc-border)' } },
                  React.createElement('span', { 'aria-hidden': 'true', style: { flex: 'none', width: '7px', height: '7px', ...fullRound('50%'), background: item.level === 'error' ? 'var(--dsh-svc-danger)' : item.level === 'warning' ? 'var(--dsh-svc-warning)' : 'var(--dsh-svc-info)' } }),
                  React.createElement('span', { style: { color: 'var(--dsh-svc-text)', flex: '1 1 160px', minWidth: 0, overflowWrap: 'anywhere' } }, item.text),
                  item.retry ? retryUpdateButton : reviewItem(item.page),
                  item.level === 'error' ? null : React.createElement('select', {
                    value: '', 'data-testid': `overview-snooze-${index}`, 'aria-label': `${translate('overview.snooze')} · ${item.text}`,
                    style: { width: '50px', fontSize: '14px', color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsh-svc-raised-bg)', border: '1px solid var(--dsh-svc-border)', borderRadius: '6px', padding: '5px' },
                    onChange: event => {
                      const action = event.target.value
                      if (action === 'settings') { setConfigTab('alerts'); setActiveTab('configuration'); return }
                      if (action === 'disable') { savePolicy({ ...alertPolicy, disabled: [...disabledAlerts, item.type] }); return }
                      const days = Number(action)
                      if (action !== 'ignore' && ![1, 3, 7].includes(days)) return
                      const until = action === 'ignore' ? null : Date.now() + days * 86400000
                      savePolicy({ ...alertPolicy, muted: { ...muted, [item.key]: { type: item.type, until } } })
                    },
                  }, React.createElement('option', { value: '', disabled: true }, '⋯'),
                  [1, 3, 7].map(days => React.createElement('option', { key: days, value: String(days) }, translate('overview.snoozeDays', { days }))),
                  React.createElement('option', { value: 'ignore' }, translate('alerts.ignore')),
                  React.createElement('option', { value: 'disable' }, translate('alerts.disable')),
                  React.createElement('option', { value: 'settings' }, translate('alerts.title'))))),
                activeAlerts.length > 3 ? React.createElement('button', {
                  type: 'button', className: svcButtonClass('ghost', 'sm'), 'data-testid': 'overview-expand-alerts', 'aria-expanded': alertsExpanded,
                  style: { width: '100%' }, onClick: () => setAlertsExpanded(!alertsExpanded),
                }, translate(alertsExpanded ? 'overview.lessAlerts' : 'overview.moreAlerts', { count: activeAlerts.length - 3 })) : null)
          const fmtOverviewDayKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
          const refreshTitle = (timestamp, scanned = false) => {
            const date = new Date(timestamp)
            if (!timestamp || !Number.isFinite(date.getTime())) return translate('overview.refresh')
            const time = formatLocalDateTime(timestamp)
            return `${translate('overview.refresh')} · ${translate(scanned ? 'overview.storage.scannedAt' : 'overview.updatedAt', { time })}`
          }
          const overviewCardActions = (refreshTestId, busy, onRefresh, gotoTestId, onGoto, title, feedbackId = refreshTestId) => React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flexShrink: 0 } },
            onRefresh
              ? refreshButtonNode({
                  testId: refreshTestId,
                  title,
                  ariaLabel: title,
                  busy,
                  disabled: false,
                  phase: refreshPhaseOf(feedbackId),
                  failureMessage: refreshMessageOf(feedbackId) || translate('overview.widgetLoadFailed'),
                  translate,
                  onClick: () => {
                    void runRefreshFeedback(feedbackId, onRefresh, {
                      busy: busy === true,
                      disabled: false,
                      failureMessage: translate('overview.widgetLoadFailed'),
                    })
                  },
                })
              : null,
            React.createElement('button', { type: 'button', 'data-testid': gotoTestId, className: 'dshsvc-overview-link', onClick: onGoto }, translate('overview.viewLink')))
          // ── 可选概览组件：今日模型用量（默认关，开启后进概览自动同步最新用量，聚焦今日构成与模型排行）──
          const usageSummaryBlock = (features.modelUsage === false || overviewWidgets.enabled.usage !== true) ? null : (() => {
            const snap = usage
            const todayDate = new Date()
            todayDate.setHours(0, 0, 0, 0)
            const todayKey = fmtOverviewDayKey(todayDate)
            const todayDay = snap?.days ? snap.days[todayKey] : null
            const totals = todayDay?.totals || {}
            const inputTokens = Math.max(0, Number(totals.inputTokens) || 0)
            const outputTokens = Math.max(0, Number(totals.outputTokens) || 0)
            const cacheReadTokens = Math.max(0, Number(totals.cacheReadTokens) || 0)
            const cacheWriteTokens = Math.max(0, Number(totals.cacheWriteTokens) || 0)
            const cacheTokens = cacheReadTokens + cacheWriteTokens
            const totalTokens = inputTokens + outputTokens + cacheTokens
            const steps = Math.max(0, Number(totals.steps) || 0)
            const cacheDenom = inputTokens + cacheReadTokens + cacheWriteTokens
            const cacheHitLabel = cacheDenom > 0 ? `${((cacheReadTokens / cacheDenom) * 100).toFixed(1)}%` : '—'

            // 聚合今日各项目下的模型消耗，按 Token 总量降序取前 4 个模型。
            const modelMap = new Map()
            for (const project of (Array.isArray(todayDay?.projects) ? todayDay.projects : [])) {
              for (const model of (Array.isArray(project?.models) ? project.models : [])) {
                if (!model || typeof model.id !== 'string' || model.id === '') continue
                const mt = model.totals || {}
                const prev = modelMap.get(model.id) || { id: model.id, steps: 0, input: 0, output: 0, cache: 0, total: 0 }
                const mIn = Math.max(0, Number(mt.inputTokens) || 0)
                const mOut = Math.max(0, Number(mt.outputTokens) || 0)
                const mCache = Math.max(0, Number(mt.cacheReadTokens) || 0) + Math.max(0, Number(mt.cacheWriteTokens) || 0)
                prev.steps += Math.max(0, Number(mt.steps) || 0)
                prev.input += mIn
                prev.output += mOut
                prev.cache += mCache
                prev.total += mIn + mOut + mCache
                modelMap.set(model.id, prev)
              }
            }
            const sortedModels = [...modelMap.values()].filter((m) => m.total > 0 || m.steps > 0).sort((a, b) => b.total - a.total || b.steps - a.steps || a.id.localeCompare(b.id))
            const topModels = sortedModels.slice(0, 4)
            const extraModelsCount = Math.max(0, sortedModels.length - topModels.length)
            const compSegments = [
              { key: 'input', label: translate('usage.input'), value: inputTokens, color: '#79aaf7' },
              { key: 'output', label: translate('usage.output'), value: outputTokens, color: '#f1b35b' },
              { key: 'cache', label: translate('usage.cache'), value: cacheTokens, color: '#48c7b0' },
            ]
            const ready = snap !== null || usageLoadedRef.current
            return React.createElement('div', { key: 'overview-usage-card', 'data-testid': 'overview-usage-card', style: card },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' } },
                React.createElement('div', { style: Object.assign({}, sectionTitle, { margin: 0 }) }, translate('overview.widget.usage')),
                overviewCardActions('overview-refresh-usage', usageBusy, () => usageSyncRef.current?.(true, false) ?? Promise.resolve({ ok: false, skipped: true }), 'overview-goto-usage', () => { if (canLeaveModelConfig()) setActiveTab('usage') }, refreshTitle(snap?.updatedAt), 'overview-usage')),
              React.createElement('div', { style: overviewBody },
                usageStale && snap !== null
                  ? React.createElement('p', { 'data-testid': 'overview-usage-stale', role: 'status', style: Object.assign({}, hint, { margin: '0 0 8px', color: 'var(--dsw-alias-state-warn-primary)' }) }, translate('overview.refreshStale', { time: formatLocalDateTime(snap?.updatedAt) || '—' }))
                  : null,
                usageError && snap === null
                  ? React.createElement('p', { role: 'alert', style: Object.assign({}, hint, { margin: 0, color: 'var(--dsw-alias-state-error-primary)' }) }, usageError)
                  : !ready
                    ? React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('version.loading'))
                    : totalTokens === 0 && steps === 0
                      ? React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('overview.usage.emptyToday'))
                      : React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
                React.createElement('div', { className: 'dshsvc-overview-kpis' },
                            React.createElement('div', { style: { minWidth: 0 } },
                              React.createElement('div', { style: statSubStyle }, translate('overview.usage.todayTokens')),
                              React.createElement('div', { className: 'dshsvc-overview-kpi-val' }, tokenValue(totalTokens, 'overview-token-today'))),
                            React.createElement('div', { style: { minWidth: 0 } },
                              React.createElement('div', { style: statSubStyle }, translate('overview.usage.todaySteps')),
                              React.createElement('div', { className: 'dshsvc-overview-kpi-val' }, steps.toLocaleString())),
                            React.createElement('div', { style: { minWidth: 0 } },
                              React.createElement('div', { style: statSubStyle }, translate('overview.usage.cacheHit')),
                              React.createElement('div', { className: 'dshsvc-overview-kpi-val' }, cacheHitLabel))),
                          totalTokens > 0
                            ? React.createElement('div', { 'data-testid': 'overview-usage-composition', style: { display: 'grid', gap: '6px' } },
                                React.createElement('div', { 'aria-hidden': 'true', style: { height: '8px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex', gap: '2px' } },
                                  compSegments.filter((seg) => seg.value > 0).map((seg) => React.createElement('div', {
                                    key: seg.key,
                                    title: `${seg.label}: ${seg.value.toLocaleString('en-US')}`,
                                    style: { height: '100%', width: (seg.value / totalTokens) * 100 + '%', background: seg.color },
                                  }))),
                                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' } },
                                  compSegments.map((seg) => React.createElement('span', { key: seg.key, style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                                    React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: seg.color, flexShrink: 0 } }),
                                    `${seg.label} `, tokenValue(seg.value), ` (${shareNumber(seg.value, totalTokens)}%)`))))
                            : null,
                          topModels.length > 0
                            ? React.createElement('div', { 'data-testid': 'overview-usage-models', style: { display: 'grid', gap: '7px', paddingTop: '8px', borderTop: '1px solid var(--dsh-svc-border)' } },
                                React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', fontSize: '11.5px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' } },
                                  React.createElement('span', null, translate('overview.usage.topModels')),
                                  extraModelsCount > 0 ? React.createElement('span', { style: { fontWeight: 400, color: 'var(--dsw-alias-label-tertiary)' } }, translate('overview.usage.moreModels', { count: extraModelsCount })) : null),
                                topModels.map((item) => {
                                  const slash = item.id.indexOf('/')
                                  const providerKey = slash > 0 ? item.id.slice(0, slash) : item.id
                                  const sharePct = shareNumber(item.total, totalTokens)
                                  const barW = totalTokens > 0 ? item.total / totalTokens * 100 : 0
                                  return React.createElement('div', { key: item.id, 'data-testid': `overview-usage-model-${item.id}`, style: { display: 'grid', gap: '4px' } },
                                    React.createElement('div', { className: 'dshsvc-overview-model-head' },
                                      React.createElement('span', { className: 'dshsvc-overview-model-name', style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontWeight: 550, color: 'var(--dsw-alias-label-primary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: item.id },
                                        features.modelProviderIcons === false ? null : modelIconNode(providerKey, 13, { flexShrink: 0 }),
                                        item.id),
                                      React.createElement('span', { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums', flexShrink: 0 } },
                                        tokenValue(item.total), ` · ${sharePct === null ? '—' : sharePct + '%'} · ${translate('overview.usage.modelCalls', { count: item.steps })}`)),
                                    React.createElement('div', { 'aria-hidden': 'true', style: { height: '5px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                                      React.createElement('div', { 'data-testid': `overview-usage-share-${item.id}`, style: { height: '100%', width: barW + '%', display: 'flex', overflow: 'hidden', ...fullRound('999px') } },
                                        item.input > 0 ? React.createElement('div', { style: { height: '100%', width: `${(item.input / Math.max(1, item.total)) * 100}%`, background: '#79aaf7' } }) : null,
                                        item.output > 0 ? React.createElement('div', { style: { height: '100%', width: `${(item.output / Math.max(1, item.total)) * 100}%`, background: '#f1b35b' } }) : null,
                                        item.cache > 0 ? React.createElement('div', { style: { height: '100%', width: `${(item.cache / Math.max(1, item.total)) * 100}%`, background: '#48c7b0' } }) : null)))
                                }))
                            : null)))
          })()

          // ── 可选概览组件：近 7 天用量走势（默认关，与今日用量共用自动增量同步）──
          const usageTrendSummaryBlock = (features.modelUsage === false || overviewWidgets.enabled.usageTrend !== true) ? null : (() => {
            const snap = usage
            // 靛蓝与青色柱体区分，用主题前景色调节明暗。
            const trendAccent = 'color-mix(in srgb, #8085ec 65%, var(--dsw-alias-label-primary))'
            const todayDate = new Date()
            todayDate.setHours(0, 0, 0, 0)
            const recent7 = []
            for (let offset = 6; offset >= 0; offset -= 1) {
              const d = new Date(todayDate)
              d.setDate(d.getDate() - offset)
              const key = fmtOverviewDayKey(d)
              const tObj = snap?.days?.[key]?.totals || {}
              const input = Math.max(0, Number(tObj.inputTokens) || 0)
              const output = Math.max(0, Number(tObj.outputTokens) || 0)
              const cache = Math.max(0, Number(tObj.cacheReadTokens) || 0) + Math.max(0, Number(tObj.cacheWriteTokens) || 0)
              recent7.push({ key, label: key.slice(5), input, output, cache, tokens: input + output + cache, steps: Math.max(0, Number(tObj.steps) || 0) })
            }
            const sevenTotal = recent7.reduce((sum, entry) => sum + entry.tokens, 0)
            const avgTokens = Math.round(sevenTotal / 7)
            const peakEntry = recent7.reduce((best, entry) => (entry.tokens > best.tokens ? entry : best), recent7[0])
            const maxTokens = Math.max(1, peakEntry.tokens)
            const hasData = sevenTotal > 0
            const ratioOf = (value) => (hasData && value > 0 ? Math.min(1, value / maxTokens) : 0)
            const linePath = recent7.map((entry, idx) => {
              const x = ((idx + 0.5) / recent7.length) * 100
              const y = (1 - ratioOf(entry.tokens)) * 100
              return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`
            }).join(' ')
            const avgGutter = avgTokens > 0 ? Math.max(42, formatTokenValue(avgTokens).length * 7 + 14) : 0
            const avgPct = hasData ? Math.min(100, (avgTokens / maxTokens) * 100) : 0
            const ready = snap !== null || usageLoadedRef.current
            return React.createElement('div', { key: 'overview-usage-trend-card', 'data-testid': 'overview-usage-trend-card', style: card },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' } },
                React.createElement('div', { style: Object.assign({}, sectionTitle, { margin: 0 }) }, translate('overview.widget.usageTrend')),
                overviewCardActions('overview-refresh-usage-trend', usageBusy, () => usageSyncRef.current?.(true, false) ?? Promise.resolve({ ok: false, skipped: true }), 'overview-goto-usage-trend', () => { if (canLeaveModelConfig()) setActiveTab('usage') }, refreshTitle(snap?.updatedAt), 'overview-usage')),
              React.createElement('div', { style: overviewBody },
                usageStale && snap !== null
                  ? React.createElement('p', { 'data-testid': 'overview-usage-trend-stale', role: 'status', style: Object.assign({}, hint, { margin: '0 0 8px', color: 'var(--dsw-alias-state-warn-primary)' }) }, translate('overview.refreshStale', { time: formatLocalDateTime(snap?.updatedAt) || '—' }))
                  : null,
                usageError && snap === null
                  ? React.createElement('p', { role: 'alert', style: Object.assign({}, hint, { margin: 0, color: 'var(--dsw-alias-state-error-primary)' }) }, usageError)
                  : !ready
                    ? React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('version.loading'))
                    : React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                        React.createElement('div', { className: 'dshsvc-overview-kpis' },
                          React.createElement('div', { style: { minWidth: 0 } },
                            React.createElement('div', { style: statSubStyle }, translate('overview.usage.sevenDays')),
                            React.createElement('div', { className: 'dshsvc-overview-kpi-val' }, tokenValue(sevenTotal, 'overview-token-week'))),
                          React.createElement('div', { style: { minWidth: 0 } },
                            React.createElement('div', { style: statSubStyle }, translate('overview.usageTrend.dailyAvg')),
                            React.createElement('div', { className: 'dshsvc-overview-kpi-val' }, tokenValue(avgTokens, 'overview-token-average'))),
                          React.createElement('div', { style: { minWidth: 0 } },
                            React.createElement('div', { style: statSubStyle }, translate('overview.usageTrend.peakDay')),
                            React.createElement('div', { className: 'dshsvc-overview-kpi-val' }, peakEntry.tokens > 0 ? React.createElement('span', null, tokenValue(peakEntry.tokens, 'overview-token-peak'), ` (${peakEntry.label})`) : '—'))),
                        React.createElement('div', { style: { overflowX: 'auto' } },
                          React.createElement('div', { className: 'dshsvc-overview-trend-chart', style: { paddingRight: `${avgGutter}px`, boxSizing: 'content-box', minWidth: `${Math.max(36, ...recent7.map(entry => formatTokenValue(entry.tokens).length * 7 + 10)) * 7}px` } },
                          React.createElement('div', { className: 'dshsvc-overview-trend-plot' },
                            hasData && avgTokens > 0
                              ? React.createElement('div', { 'data-testid': 'overview-usage-trend-avg-line', 'aria-hidden': 'true', style: { position: 'absolute', left: 0, right: 0, bottom: `${avgPct.toFixed(2)}%`, borderTop: '1px dashed var(--dsw-alias-border-l2)', zIndex: 2, pointerEvents: 'none' } },
                                  React.createElement('span', { 'data-testid': 'overview-usage-trend-avg-label', style: { position: 'absolute', left: 'calc(100% + 6px)', transform: 'translateY(-50%)', display: 'grid', textAlign: 'center', lineHeight: 1.35, fontSize: '12px', whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' } },
                                    React.createElement('span', null, translate('overview.usageTrend.avgShort')),
                                    React.createElement('strong', null, formatTokenValue(avgTokens))))
                              : null,
                            // 折线层：列宽无 gap（靠列内 padding 留缝），列心恒为 (i + 0.5) / 7，与 HTML 圆点在任意宽度下逐像素重合。
                            React.createElement('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true', style: { position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', zIndex: 2, pointerEvents: 'none' } },
                              React.createElement('path', { 'data-testid': 'overview-usage-trend-line', d: linePath, fill: 'none', stroke: trendAccent, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', vectorEffect: 'non-scaling-stroke' })),
                            React.createElement('div', { 'data-testid': 'overview-usage-trend-bars', className: 'dshsvc-overview-trend-bars' },
                              recent7.map((entry, idx) => {
                                const ratio = ratioOf(entry.tokens)
                                const yPct = (ratio * 100).toFixed(2)
                                const isToday = idx === recent7.length - 1
                                const isPeak = hasData && entry.tokens === peakEntry.tokens
                                const pointContext = `${entry.key} · ${translate('overview.usage.modelCalls', { count: entry.steps })}${isPeak ? ` · ${translate('overview.usageTrend.peakDay')}` : ''}\n`
                                const dotColor = isPeak ? 'var(--dsh-svc-brand)' : trendAccent
                                const dotSize = isToday || isPeak ? 9 : 7
                                return React.createElement('div', {
                                  key: entry.key,
                                  className: 'dshsvc-overview-trend-col',
                                  title: `${entry.key}: ${entry.tokens.toLocaleString('en-US')} (${entry.steps})`,
                                },
                                  React.createElement('span', { className: 'dshsvc-overview-trend-val', style: { bottom: `calc(${yPct}% + 9px)`, color: isPeak || isToday ? 'var(--dsw-alias-label-primary)' : entry.tokens > 0 ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-tertiary)', fontWeight: isPeak ? 700 : isToday ? 650 : 400 } }, tokenValue(entry.tokens, undefined, pointContext)),
                                  entry.tokens > 0
                                    ? React.createElement('div', { className: 'dshsvc-overview-trend-bar', style: { height: `${yPct}%`, minHeight: '2px' } },
                                        entry.input > 0 ? React.createElement('div', { style: { width: '100%', height: `${(entry.input / entry.tokens) * 100}%`, background: '#79aaf7' } }) : null,
                                        entry.output > 0 ? React.createElement('div', { style: { width: '100%', height: `${(entry.output / entry.tokens) * 100}%`, background: '#f1b35b' } }) : null,
                                        entry.cache > 0 ? React.createElement('div', { style: { width: '100%', height: `${(entry.cache / entry.tokens) * 100}%`, background: '#48c7b0' } }) : null)
                                    : null,
                                  React.createElement('span', {
                                    'aria-hidden': 'true',
                                    className: 'dshsvc-overview-trend-dot',
                                    'data-peak': isPeak, 'data-today': isToday,
                                    style: {
                                      bottom: `${yPct}%`,
                                      width: `${dotSize}px`,
                                      height: `${dotSize}px`,
                                      boxSizing: 'border-box',
                                      border: isToday ? `2px solid ${dotColor}` : undefined,
                                      background: isToday && isPeak ? `radial-gradient(circle, ${dotColor} 1.5px, var(--dsh-svc-raised-bg) 2px)` : isToday ? 'var(--dsh-svc-raised-bg)' : entry.tokens > 0 ? dotColor : 'var(--dsw-alias-border-l2)',
                                      boxShadow: '0 0 0 2px var(--dsh-svc-raised-bg)',
                                    },
                                  }))
                              }))),
                          React.createElement('div', { className: 'dshsvc-overview-trend-dates' },
                            recent7.map((entry, idx) => {
                              const isToday = idx === recent7.length - 1
                              return React.createElement('span', { key: entry.key, className: 'dshsvc-overview-trend-day', style: { color: isToday ? trendAccent : 'var(--dsw-alias-label-tertiary)', fontWeight: isToday ? 650 : 400 } }, entry.label)
                            })))),
                        React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } },
                          [['usage.input', '#79aaf7'], ['usage.output', '#f1b35b'], ['usage.cache', '#48c7b0']].map(([labelKey, color]) => React.createElement('span', { key: labelKey, style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                            React.createElement('span', { 'aria-hidden': 'true', style: { width: '7px', height: '7px', ...fullRound('50%'), background: color } }),
                            translate(labelKey))),
                          React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                            React.createElement('span', { 'aria-hidden': 'true', style: { width: '12px', height: '2px', borderRadius: '1px', background: trendAccent } }),
                            translate('overview.usageTrend.totalLine')),
                          hasData && avgTokens > 0
                            ? React.createElement('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                                React.createElement('span', { 'aria-hidden': 'true', style: { width: '12px', height: 0, borderTop: '1.5px dashed var(--dsw-alias-border-l2)' } }),
                                translate('overview.usageTrend.dailyAvg'))
                            : null))))
          })()

          // ── 可选概览组件：空间占用概览（默认关，仅读 cleanup-history，绝不触发扫描）──
          const storageSummaryBlock = (features.spaceCleanup === false || overviewWidgets.enabled.storage !== true) ? null : (() => {
            const latest = overviewStorage?.latest || null
            const system = latest?.system || null
            const disk = system?.disk || null
            const totalBytes = Math.max(0, Number(system?.bytes) || 0)
            const totalKnown = Number.isFinite(system?.bytes) && system.bytes >= 0
            const eligibleKnown = Number.isSafeInteger(latest?.eligibleBytes) && latest.eligibleBytes >= 0
            const eligibleBytes = eligibleKnown ? latest.eligibleBytes : 0
            const diskTotalKnown = Number.isFinite(Number(disk?.total)) && Number(disk?.total) > 0
            const diskTotal = diskTotalKnown ? Number(disk.total) : 0
            const diskFreeKnown = Number.isFinite(disk?.free) && disk.free >= 0 && disk.free <= diskTotal
            const diskFree = diskFreeKnown ? Number(disk.free) : null
            const diskAvailKnown = Number.isFinite(disk?.available) && disk.available >= 0 && (!diskFreeKnown || disk.available <= diskFree) && (!diskTotalKnown || disk.available <= diskTotal)
            const diskAvail = diskAvailKnown ? Number(disk.available) : null
            const diskUsed = diskTotalKnown && diskFreeKnown ? Math.max(0, diskTotal - diskFree) : null
            const diskReserved = diskTotalKnown && diskFreeKnown && diskAvailKnown ? Math.max(0, diskFree - diskAvail) : null
            const diskUsedPct = formatSharePct(diskUsed, diskTotal)
            // 三个 KPI 的精确值提示：占比只在数据齐、范围可比（0 ≤ 分子 ≤ 分母）时计算。
            const exactBytesText = (bytes) => translate('overview.storage.exactBytes', { bytes: Math.round(Number(bytes) || 0).toLocaleString('en-US') })
            const totalHint = totalKnown
              ? translate('overview.storage.totalHint', { exact: exactBytesText(totalBytes) })
              : undefined
            const eligibleShare = eligibleKnown && totalKnown && totalBytes > 0 && eligibleBytes <= totalBytes
              ? formatSharePct(eligibleBytes, totalBytes)
              : null
            const eligibleHint = eligibleKnown
              ? translate(eligibleShare === null ? 'overview.storage.eligibleHintNoShare' : 'overview.storage.eligibleHint', {
                  exact: exactBytesText(eligibleBytes), pct: eligibleShare === null ? '' : eligibleShare,
                })
              : undefined
            const diskShare = diskAvailKnown && diskTotalKnown && diskAvail <= diskTotal ? formatSharePct(diskAvail, diskTotal) : null
            const diskFreeHint = diskAvailKnown
              ? translate(diskShare === null ? 'overview.storage.diskFreeHintNoShare' : 'overview.storage.diskFreeHint', {
                  exact: exactBytesText(diskAvail), pct: diskShare === null ? '' : diskShare,
                })
              : undefined
            const scanTime = latest?.scannedAt ? browseTime(latest.scannedAt, translate) : null
            const scannedLabel = scanTime?.label
            // 近 7 天占用变化趋势：合并 history 与 latest 并按 scannedAt 去重，仅取近 7 天快照、按时间升序排列。
            const chartColor = '#22c55e'
            const trendCutoff = Date.now() - 7 * 86400000
            const trendByTime = new Map()
            const pushTrendPoint = (scannedAt, rawBytes) => {
              if (typeof scannedAt !== 'string' || !scannedAt) return
              const ts = Date.parse(scannedAt)
              const bytes = Number(rawBytes)
              if (!Number.isFinite(ts) || !Number.isFinite(bytes) || bytes < 0) return
              if (ts < trendCutoff) return
              trendByTime.set(scannedAt, { scannedAt, ts, bytes })
            }
            if (Array.isArray(overviewStorage?.history)) {
              for (const entry of overviewStorage.history) pushTrendPoint(entry?.scannedAt, entry?.bytes)
            }
            pushTrendPoint(latest?.scannedAt, system?.bytes)
            const trendPoints = Array.from(trendByTime.values()).sort((a, b) => a.ts - b.ts).slice(-28)
            const hasTrend = trendPoints.length >= 2
            // 趋势点提示统一走共享 ChartTooltip：宽高实测前先用估算尺寸选方向。
            const storageTrendTip = storageChartTip.tip && storageChartTip.tip.testId === 'overview-storage-trend-tooltip' ? storageChartTip.tip : null
            const storageTrendTooltip = storageTrendTip && storageTrendTip.data
              ? React.createElement(ChartTooltip, { tip: storageTrendTip, testId: 'overview-storage-trend-tooltip' },
                  React.createElement(React.Fragment, null,
                    chartTooltipHeader(storageTrendTip.data.time),
                    chartTooltipRow(translate('overview.storage.tipSize'), storageTrendTip.data.size, { bold: true }),
                    chartTooltipRow(storageTrendTip.data.first ? translate('overview.storage.pointFirst') : translate('overview.storage.tipDelta'), storageTrendTip.data.first ? '' : storageTrendTip.data.delta)))
              : null
            const trendBlock = (() => {
              let deltaBadge = null
              if (hasTrend) {
                const firstVal = trendPoints[0].bytes
                const lastVal = trendPoints[trendPoints.length - 1].bytes
                const delta = lastVal - firstVal
                const flat = Math.abs(delta) < 1024 * 1024
                const sign = delta > 0 ? '+' : delta < 0 ? '-' : ''
                const pctText = firstVal > 0 ? ` (${sign}${Math.round((Math.abs(delta) / firstVal) * 1000) / 10}%)` : ''
                const change = `${sign}${formatSize(Math.abs(delta))}${pctText}`
                const scanLabel = point => `${formatShortDate(point.scannedAt)} ${formatClockTime(point.scannedAt)} · ${formatSize(point.bytes)}`
                const title = translate('overview.storage.trendHint', { first: scanLabel(trendPoints[0]), last: scanLabel(trendPoints[trendPoints.length - 1]), change })
                deltaBadge = React.createElement('span', {
                  'data-testid': 'overview-storage-trend-badge', className: 'dshsvc-number-hint', title,
                  style: { ...(flat ? svcBadgeStyle('neutral') : storageTrendBadgeStyle(delta)), cursor: 'help' },
                }, flat ? translate('overview.storage.trendFlat') : change)
              }
              const header = React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', minWidth: 0, flexWrap: 'wrap' } },
                  React.createElement('span', { style: { fontSize: '11.5px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' } }, translate('overview.storage.trendTitle')),
                  hasTrend ? React.createElement('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)', fontVariantNumeric: 'tabular-nums' } }, translate('overview.storage.trendSamples', { count: trendPoints.length })) : null),
                deltaBadge)
              if (!hasTrend) {
                const only = trendPoints[0] || null
                const onlyTime = only ? `${formatShortDate(only.ts)} ${formatClockTime(only.ts)}` : ''
                return React.createElement('div', { 'data-testid': 'overview-storage-trend', style: { display: 'grid', gap: '6px', paddingTop: '9px', borderTop: '1px solid var(--dsh-svc-border)' } },
                  header,
                  only
                    ? React.createElement('div', { style: { position: 'relative', height: '26px', display: 'flex', alignItems: 'center', padding: '0 4px', borderBottom: '1px solid var(--dsw-alias-border-l2)' } },
                        React.createElement('div', {
                          'data-testid': 'overview-storage-trend-point-0',
                          ...storageChartTip.bind({
                            id: 'storage-trend-0', testId: 'overview-storage-trend-tooltip',
                            data: { time: onlyTime, size: formatSize(only.bytes), delta: translate('overview.storage.pointFirst'), first: true },
                            estimate: { width: 210, height: 110 },
                          }),
                          style: { position: 'absolute', right: 0, top: 0, bottom: 0, width: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center' },
                        },
                          React.createElement('span', {
                            'aria-hidden': 'true',
                            style: { width: '8px', height: '8px', ...fullRound('50%'), background: 'var(--dsh-svc-raised-bg)', border: `2px solid ${chartColor}`, boxSizing: 'border-box' },
                          })))
                    : null,
                  React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', ...statSubStyle } },
                    React.createElement('span', null, translate('overview.storage.trendFew')),
                    only ? React.createElement('span', { style: { fontVariantNumeric: 'tabular-nums' } }, `${onlyTime} · ${formatSize(only.bytes)}`) : null),
                  storageTrendTooltip)
              }
              const values = trendPoints.map((pt) => pt.bytes)
              const minBytes = Math.min(...values)
              const maxBytes = Math.max(...values)
              const spread = maxBytes - minBytes
              const pad = spread > 0 ? spread * 0.16 : Math.max(maxBytes * 0.05, 1)
              const axisMin = Math.max(0, minBytes - pad)
              const axisMax = maxBytes + pad
              const axisSpan = Math.max(1, axisMax - axisMin)
              const firstTs = trendPoints[0].ts
              const lastTs = trendPoints[trendPoints.length - 1].ts
              const tsSpan = lastTs - firstTs
              const xPctOf = (pt, idx) => (tsSpan > 0 ? ((pt.ts - firstTs) / tsSpan) * 100 : (idx / (trendPoints.length - 1)) * 100)
              const yPctOf = (bytes) => ((axisMax - bytes) / axisSpan) * 100
              const coords = trendPoints.map((pt, idx) => {
                const prevBytes = idx > 0 ? trendPoints[idx - 1].bytes : null
                const stepDelta = prevBytes === null ? null : pt.bytes - prevBytes
                return { pt, x: xPctOf(pt, idx), y: yPctOf(pt.bytes), stepDelta }
              })
              const linePath = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(2)} ${c.y.toFixed(2)}`).join(' ')
              const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(2)} 100 L ${coords[0].x.toFixed(2)} 100 Z`
              const gradId = 'dshsvc-storage-trend-grad'
              // 同行日期：同年一般 MM-DD，跨年补年份；同一天保留时分。
              const pad2 = (value) => String(value).padStart(2, '0')
              const monthDay = (ts) => {
                const date = new Date(ts)
                return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
              }
              const crossYear = new Date(firstTs).getFullYear() !== new Date(lastTs).getFullYear()
              const dayText = (ts) => crossYear ? formatShortDate(ts) : monthDay(ts)
              const sameDay = formatShortDate(firstTs) === formatShortDate(lastTs)
              const startLabel = sameDay ? formatClockTime(firstTs) : dayText(firstTs)
              const midTs = tsSpan >= 2 * 86400000 ? firstTs + tsSpan / 2 : null
              const midLabel = midTs !== null ? dayText(midTs) : null
              const startAxis = startLabel
              const endAxis = sameDay ? formatClockTime(lastTs) : dayText(lastTs)
              const showMid = midLabel !== null && midLabel !== startAxis && midLabel !== endAxis
              const axisTickStyle = { fontSize: '12px', lineHeight: 1.1, color: 'var(--dsw-alias-label-tertiary)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
              return React.createElement('div', { 'data-testid': 'overview-storage-trend', style: { display: 'grid', gap: '6px', paddingTop: '9px', borderTop: '1px solid var(--dsh-svc-border)' } },
                header,
                React.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: '8px', alignItems: 'stretch' } },
                  // 左侧 Y 轴极值刻度（HTML 等宽排布，避免 SVG 文本拉伸变形）。
                  React.createElement('div', { 'aria-hidden': 'true', style: { display: 'flex', flexDirection: 'column', justifyContent: 'space-between', alignItems: 'flex-end', height: '76px', padding: '1px 0' } },
                    React.createElement('span', { style: axisTickStyle }, formatSize(maxBytes)),
                    spread > 0 ? React.createElement('span', { style: axisTickStyle }, formatSize(minBytes)) : null),
                  React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 } },
                    React.createElement('div', { style: { position: 'relative', height: '76px', borderBottom: '1px solid var(--dsw-alias-border-l2)', borderRadius: '2px 2px 0 0' } },
                      React.createElement('div', { style: { position: 'absolute', inset: '0 6px' } },
                        React.createElement('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true', style: { position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' } },
                          React.createElement('defs', null,
                            React.createElement('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' },
                              React.createElement('stop', { offset: '0%', stopColor: chartColor, stopOpacity: 0.24 }),
                              React.createElement('stop', { offset: '100%', stopColor: chartColor, stopOpacity: 0.02 }))),
                          React.createElement('path', { d: areaPath, fill: `url(#${gradId})` }),
                          React.createElement('path', { 'data-testid': 'overview-storage-trend-line', d: linePath, fill: 'none', stroke: chartColor, strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', vectorEffect: 'non-scaling-stroke' })),
                        coords.map((c, idx) => {
                          const isLast = idx === coords.length - 1
                          const size = isLast ? 8 : 6
                          const timeText = `${formatShortDate(c.pt.ts)} ${formatClockTime(c.pt.ts)}`
                          const changeText = c.stepDelta === null
                            ? translate('overview.storage.pointFirst')
                            : c.stepDelta === 0
                              ? translate('overview.storage.trendFlat')
                              : `${c.stepDelta > 0 ? '+' : '-'}${formatSize(Math.abs(c.stepDelta))}`
                          return React.createElement('div', {
                            key: c.pt.scannedAt,
                            'data-testid': `overview-storage-trend-point-${idx}`,
                            ...storageChartTip.bind({
                              id: `storage-trend-${idx}`, testId: 'overview-storage-trend-tooltip',
                              data: { time: timeText, size: formatSize(c.pt.bytes), delta: changeText, first: c.stepDelta === null },
                              estimate: { width: 210, height: 110 },
                            }),
                            style: { position: 'absolute', left: `${c.x.toFixed(2)}%`, top: 0, bottom: 0, width: '18px', transform: 'translateX(-50%)', zIndex: 2 },
                          },
                            React.createElement('span', {
                              'aria-hidden': 'true',
                              style: {
                                position: 'absolute',
                                left: '50%',
                                top: `${c.y.toFixed(2)}%`,
                                width: `${size}px`,
                                height: `${size}px`,
                                transform: 'translate(-50%, -50%)',
                                ...fullRound('50%'),
                                // 最新点空心（描边），其余采样点实心；两者都带自身圆环以免被面积吞没。
                                background: isLast ? 'var(--dsh-svc-raised-bg)' : chartColor,
                                border: isLast ? `2px solid ${chartColor}` : 0,
                                boxSizing: 'border-box',
                                boxShadow: isLast ? 'none' : '0 0 0 2px var(--dsh-svc-raised-bg)',
                              },
                            }))
                        }))),
                    React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', padding: '0 2px' } },
                      React.createElement('span', { 'data-testid': 'overview-storage-trend-start', style: axisTickStyle }, startAxis),
                      showMid ? React.createElement('span', { 'data-testid': 'overview-storage-trend-mid', style: axisTickStyle }, midLabel) : null,
                      React.createElement('span', { 'data-testid': 'overview-storage-trend-end', style: Object.assign({}, axisTickStyle, { color: 'var(--dsw-alias-label-secondary)', fontWeight: 600 }) }, endAxis)))), storageTrendTooltip)
            })()
            const diskUsedSegments = diskUsageSegments(diskUsed, diskTotal).map(({ upToPct, widthPct, color }) =>
              React.createElement('div', { key: upToPct, style: { height: '100%', width: `${widthPct}%`, background: color } }))
            const storageDiskTip = storageChartTip.tip && storageChartTip.tip.testId === 'overview-storage-disk-tooltip' ? storageChartTip.tip : null
            const storageDiskTooltip = storageDiskTip && storageDiskTip.data
              ? React.createElement(ChartTooltip, { tip: storageDiskTip, testId: 'overview-storage-disk-tooltip' },
                  React.createElement(React.Fragment, null,
                    chartTooltipHeader(translate('overview.storage.diskBarTitle')),
                    chartTooltipRow(translate('overview.storage.diskTotalLabel'), storageDiskTip.data.total),
                    chartTooltipRow(translate('overview.storage.diskUsedLabel'), storageDiskTip.data.used),
                    storageDiskTip.data.reserved !== null
                      ? chartTooltipRow(translate('overview.storage.diskReservedLabel'), storageDiskTip.data.reserved, { color: '#9b7bf5' })
                      : null,
                    chartTooltipRow(translate('overview.storage.diskAvailLabel'), storageDiskTip.data.avail),
                    React.createElement('div', { style: { marginTop: '4px', fontSize: '11px', fontWeight: 500, color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'normal' } },
                      translate('overview.storage.diskReservedNote'))))
              : null
            return React.createElement('div', { key: 'overview-storage-card', 'data-testid': 'overview-storage-card', style: card },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' } },
                React.createElement('div', { style: Object.assign({}, sectionTitle, { margin: 0 }) }, translate('overview.widget.storage')),
                overviewCardActions('overview-refresh-storage', overviewStorageBusy, () => reloadOverviewStorage(), 'overview-goto-storage', () => jumpToMaintenance('cleanup'), refreshTitle(latest?.scannedAt, true))),
              React.createElement('div', { style: overviewBody },
                overviewStorageError && system
                  ? React.createElement('p', { 'data-testid': 'overview-storage-stale', role: 'status', style: Object.assign({}, hint, { margin: '0 0 8px', color: 'var(--dsw-alias-state-warn-primary)' }) }, translate('overview.refreshStale', { time: formatLocalDateTime(latest?.scannedAt) || '—' }))
                  : null,
                overviewStorageError && !system
                  ? React.createElement('p', { style: Object.assign({}, hint, { margin: 0, color: 'var(--dsw-alias-state-error-primary)' }) }, overviewStorageError)
                  : !overviewStorageReady
                    ? React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('version.loading'))
                    : !system
                      ? React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('overview.storage.empty'))
                      : React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                          React.createElement('div', { className: 'dshsvc-overview-kpis' },
                            React.createElement('div', { style: { minWidth: 0 } },
                              React.createElement('div', { style: statSubStyle }, translate('overview.storage.total')),
                              React.createElement('div', { 'data-testid': 'overview-storage-total', className: 'dshsvc-overview-kpi-val dshsvc-number-hint', title: totalHint }, totalKnown ? formatSize(totalBytes) : '—')),
                            React.createElement('div', { style: { minWidth: 0 } },
                              React.createElement('div', { style: statSubStyle }, translate('overview.storage.eligible')),
                              React.createElement('div', { 'data-testid': 'overview-storage-eligible', className: 'dshsvc-overview-kpi-val dshsvc-number-hint', title: eligibleHint, style: { color: eligibleBytes > 0 ? 'var(--dsh-svc-brand)' : 'var(--dsw-alias-label-primary)' } }, eligibleKnown ? formatSize(eligibleBytes) : '—')),
                            React.createElement('div', { style: { minWidth: 0 } },
                              React.createElement('div', { style: statSubStyle }, translate('overview.storage.diskFree')),
                              React.createElement('div', { 'data-testid': 'overview-storage-disk-free', className: 'dshsvc-overview-kpi-val dshsvc-number-hint', title: diskFreeHint }, diskAvail !== null ? formatSize(diskAvail) : '—'))),
                          diskTotalKnown && diskUsed !== null
                            ? React.createElement('div', {
                                'data-testid': 'overview-storage-disk-bar',
                                ...storageChartTip.bind({
                                  id: 'storage-disk-bar', testId: 'overview-storage-disk-tooltip',
                                  data: {
                                    total: formatSize(diskTotal),
                                    used: `${formatSize(diskUsed)} (${formatSharePct(diskUsed, diskTotal) || '—'})`,
                                    reserved: diskReserved !== null ? formatSize(diskReserved) : null,
                                    avail: diskAvailKnown ? `${formatSize(diskAvail)} (${diskShare || '—'})` : '—',
                                  },
                                  estimate: { width: 240, height: 160 },
                                }),
                                style: { display: 'grid', gap: '4px' },
                              },
                                React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px 8px', flexWrap: 'wrap', fontSize: '11px' } },
                                  React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, translate('overview.storage.diskUsage', { total: formatSize(diskTotal), pct: diskUsedPct === null ? '—' : diskUsedPct })),
                                  scannedLabel ? React.createElement('span', { title: scanTime.title, style: { color: 'var(--dsw-alias-label-tertiary)', fontVariantNumeric: 'tabular-nums' } }, translate('overview.storage.scannedAt', { time: scannedLabel })) : null),
                                React.createElement('div', { 'aria-hidden': 'true', style: { height: '6px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden', display: 'flex' } },
                                  ...diskUsedSegments,
                                  diskReserved !== null && diskReserved > 0 ? React.createElement('div', { style: { height: '100%', width: `${Math.min(100, (diskReserved / diskTotal) * 100)}%`, background: '#9b7bf5' } }) : null))
                            : (scannedLabel ? React.createElement('div', { title: scanTime.title, style: statSubStyle }, translate('overview.storage.scannedAt', { time: scannedLabel })) : null),
                          trendBlock,
                          storageDiskTooltip)))
          })()

          // ── 可选概览组件：仓库提交活跃度（默认关，按自然年切换 GitHub 式热力图 + 仓库分布）──
          const gitActivitySummaryBlock = (overviewWidgets.enabled.gitActivity !== true || features.gitActivity === false) ? null : (() => {
            const rawData = overviewGit
            const nowDate = new Date()
            nowDate.setHours(0, 0, 0, 0)
            const currentYear = nowDate.getFullYear()
            const displayYear = Number.isInteger(gitYear) ? gitYear : currentYear
            // 只把与当前所选年份一致的数据当作本范围数字；切换年份的旧响应/旧快照不得冒充新值。
            const data = rawData && rawData.year === displayYear ? rawData : null
            const repoList = Array.isArray(data?.repos) ? data.repos : []
            const repoNameById = new Map(repoList.map((r) => [r.id, r.name]))
            const dayMap = data && data.days && typeof data.days === 'object' ? data.days : {}
            const activeRepo = gitSelectedRepo && repoNameById.has(gitSelectedRepo) ? gitSelectedRepo : null
            const availableYears = (Array.isArray(rawData?.years) && rawData.years.length > 0
              ? Array.from(new Set(rawData.years))
              : [currentYear]).sort((a, b) => a - b)
            const rangeStart = new Date(displayYear, 0, 1)
            const yearEnd = new Date(displayYear, 11, 31)
            const activeEnd = displayYear === currentYear ? nowDate : yearEnd
            const startKey = fmtOverviewDayKey(rangeStart)
            const endKey = fmtOverviewDayKey(activeEnd)

            // 聚合所选自然年内的各仓库提交数与每日提交数（支持单仓库筛选）。
            const repoTotals = new Map()
            let totalCommits = 0
            let maxDayCommits = 0
            const rangeDates = []
            for (let d = new Date(rangeStart); d.getTime() <= activeEnd.getTime(); d.setDate(d.getDate() + 1)) {
              const key = fmtOverviewDayKey(d)
              const bucket = dayMap[key]
              let dayTotal = 0
              if (bucket && bucket.repos && typeof bucket.repos === 'object') {
                for (const [repoId, rawCount] of Object.entries(bucket.repos)) {
                  const count = Math.max(0, Number(rawCount) || 0)
                  if (count <= 0) continue
                  repoTotals.set(repoId, (repoTotals.get(repoId) || 0) + count)
                  if (activeRepo === null || activeRepo === repoId) dayTotal += count
                }
              }
              totalCommits += dayTotal
              if (dayTotal > maxDayCommits) maxDayCommits = dayTotal
              rangeDates.push({ date: new Date(d), key, count: dayTotal, repos: bucket?.repos || null })
            }
            const streakIsCurrent = displayYear === currentYear
            const streakInfo = computeGitStreak(rangeDates, { currentYear: streakIsCurrent })
            const streakLabel = translate(streakIsCurrent ? 'overview.git.streak' : 'overview.git.streakYearEnd', { days: streakInfo.streak })
            const streakTitle = translate(streakIsCurrent ? 'overview.git.streakTitle' : 'overview.git.streakYearEndTitle', {
              days: streakInfo.streak,
              longest: streakInfo.longest,
              active: streakInfo.activeDays,
              max: streakInfo.maxDay,
            })

            const rankedRepos = Array.from(repoTotals.entries())
              .filter(([, count]) => count > 0)
              .map(([id, commits]) => ({ id, name: repoNameById.get(id) || id, commits }))
              .sort((a, b) => b.commits - a.commits || a.name.localeCompare(b.name))
            const activeRepoCount = activeRepo !== null ? (repoTotals.get(activeRepo) > 0 ? 1 : 0) : rankedRepos.length
            const topRepoCommits = rankedRepos.length > 0 ? Math.max(1, rankedRepos[0].commits) : 1
            const visibleRepos = gitReposExpanded ? rankedRepos : rankedRepos.slice(0, 8)
            const hiddenRepoCount = Math.max(0, rankedRepos.length - 8)

            // 固定铺满整年（1/1–12/31），切换年份时列宽稳定不跳动；未来日期隐藏占位。
            const gitLocale = currentUiLocale()
            const monthFmt = new Intl.DateTimeFormat(gitLocale, { month: 'short' })
            const weekdayFmt = new Intl.DateTimeFormat(gitLocale, { weekday: 'short' })
            const weekdays = Array.from({ length: 7 }, (_, i) => weekdayFmt.format(new Date(2024, 0, 1 + i)))
            const rangeByKey = new Map(rangeDates.map((entry) => [entry.key, entry]))
            const gridStart = new Date(rangeStart)
            const startDow = (gridStart.getDay() + 6) % 7
            gridStart.setDate(gridStart.getDate() - startDow)
            const columns = []
            let lastMonth = -1
            let lastMonthCol = -10
            for (let cursor = new Date(gridStart); cursor.getTime() <= yearEnd.getTime();) {
              const colIdx = columns.length
              const colDays = []
              let monthLabel = ''
              for (let row = 0; row < 7; row += 1) {
                const cellDate = new Date(cursor)
                const key = fmtOverviewDayKey(cellDate)
                const inRange = cellDate.getTime() >= rangeStart.getTime() && cellDate.getTime() <= activeEnd.getTime()
                const inYear = cellDate.getFullYear() === displayYear
                if (inYear && cellDate.getMonth() !== lastMonth && (cellDate.getDate() <= 7 || colIdx === 0) && colIdx - lastMonthCol >= 3) {
                  lastMonth = cellDate.getMonth()
                  lastMonthCol = colIdx
                  monthLabel = monthFmt.format(cellDate)
                }
                const info = inRange ? rangeByKey.get(key) : null
                colDays.push({ key, date: cellDate, inRange, count: info?.count || 0, repos: info?.repos || null })
                cursor.setDate(cursor.getDate() + 1)
              }
              columns.push({ key: colDays[0].key, monthLabel, days: colDays })
            }
            // 低提交量时每次最多升一档。
            const levelOf = (count) => Math.min(count, activityLevel(count, maxDayCommits))
            const formatDayTip = (cell) => {
              const head = cell.count > 0
                ? translate('overview.git.dayTip', { date: cell.key, count: cell.count.toLocaleString() })
                : translate('overview.git.dayEmpty', { date: cell.key })
              if (!cell.repos || cell.count <= 0) return head
              const rows = Object.entries(cell.repos)
                .filter(([id, n]) => Number(n) > 0 && (activeRepo === null || activeRepo === id))
                .map(([id, n]) => [repoNameById.get(id) || id, Number(n)])
                .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
              const shown = rows.slice(0, 8).map(([name, n]) => `${name}: ${n}`)
              if (rows.length > 8) shown.push(translate('overview.git.moreRepos', { count: rows.length - 8 }))
              return shown.length > 0 ? `${head}\n${shown.join('\n')}` : head
            }
            const activeGitTip = chartTip.tip && chartTip.tip.testId === 'overview-git-tooltip' ? chartTip.tip : null

            const yearSelectorNode = availableYears.length > 1
              ? React.createElement('div', { 'data-testid': 'overview-git-years', className: 'dshsvc-git-years', role: 'group', 'aria-label': translate('overview.git.yearLabel') },
                  availableYears.map((y) => React.createElement('button', {
                    key: y,
                    type: 'button',
                    className: 'dshsvc-git-year-btn',
                    'data-testid': `overview-git-year-${y}`,
                    'aria-pressed': y === displayYear,
                    onClick: () => { if (y !== displayYear) { chartTip.hide(); gitScrollPendingRef.current = true; setGitYear(y) } },
                  }, String(y))))
              : null
            const gitRefreshId = 'overview-refresh-git'
            const refreshBtn = refreshButtonNode({
              testId: gitRefreshId,
              title: refreshTitle(data?.generatedAt),
              ariaLabel: refreshTitle(data?.generatedAt),
              busy: overviewGitBusy,
              disabled: false,
              phase: refreshPhaseOf(gitRefreshId),
              failureMessage: refreshMessageOf(gitRefreshId) || translate('overview.widgetLoadFailed'),
              translate,
              onClick: () => {
                void runRefreshFeedback(gitRefreshId, () => reloadOverviewGit(true), {
                  busy: overviewGitBusy,
                  disabled: false,
                  failureMessage: translate('overview.widgetLoadFailed'),
                })
              },
            })
            const colTrack = { gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }

            return React.createElement('div', { key: 'overview-git-card', 'data-testid': 'overview-git-card', style: card },
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' } },
                React.createElement('div', { style: Object.assign({}, sectionTitle, { margin: 0 }) }, translate('overview.widget.gitActivity')),
                refreshBtn),
              React.createElement('div', { style: overviewBody },
                data && overviewGitError
                  ? React.createElement('p', { 'data-testid': 'overview-git-stale', role: 'status', style: Object.assign({}, hint, { margin: '0 0 8px', color: 'var(--dsw-alias-state-warn-primary)' }) }, translate('overview.refreshStale', { time: formatLocalDateTime(data?.generatedAt) || '—' }))
                  : null,
                !data && overviewGitError
                  ? React.createElement(React.Fragment, null,
                      yearSelectorNode,
                      React.createElement('p', { style: Object.assign({}, hint, { margin: 0, color: 'var(--dsw-alias-state-error-primary)' }) }, overviewGitError))
                  : !data
                    ? React.createElement(React.Fragment, null,
                        yearSelectorNode,
                        React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('version.loading')))
                    : data.available === false
                      ? React.createElement(React.Fragment, null,
                          yearSelectorNode,
                          React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('overview.git.unavailable')))
                      : repoList.length === 0
                        ? React.createElement(React.Fragment, null,
                            yearSelectorNode,
                            React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('overview.git.emptyRepos')))
                        : React.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                            React.createElement('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                              React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                                React.createElement('span', { style: { fontSize: '12.5px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums' } },
                                  activeRepo !== null
                                    ? translate('overview.git.summaryFiltered', { year: displayYear, repo: repoNameById.get(activeRepo) || activeRepo, count: totalCommits.toLocaleString() })
                                    : translate('overview.git.summary', { year: displayYear, count: totalCommits.toLocaleString(), repos: activeRepoCount.toLocaleString() })),
                                React.createElement('span', { 'data-testid': 'overview-git-streak', title: streakTitle, style: { fontSize: '11.5px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' } }, streakLabel),
                                activeRepo !== null
                                  ? React.createElement('button', {
                                      type: 'button',
                                      'data-testid': 'overview-git-clear-filter',
                                      style: Object.assign({}, svcBadgeStyle('info'), { border: 0, cursor: 'pointer', font: 'inherit' }),
                                      onClick: () => setGitSelectedRepo(null),
                                    }, translate('overview.git.clearFilter'))
                                  : null),
                              yearSelectorNode),
                            React.createElement('div', { className: 'dshsvc-git-frame' },
                              React.createElement('div', { className: 'dshsvc-git-scroll-wrap' },
                              React.createElement('div', { className: 'dshsvc-git-scroll', ref: gitScrollRef, onScroll: handleGitScroll },
                                React.createElement('div', { className: 'dshsvc-git-matrix' },
                                  React.createElement('div', { 'aria-hidden': 'true' }),
                                  React.createElement('div', { 'aria-hidden': 'true', className: 'dshsvc-git-months', style: colTrack },
                                    columns.map((col) => React.createElement('span', {
                                      key: `m-${col.key}`,
                                      style: { fontSize: '9.5px', lineHeight: '14px', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap' },
                                    }, col.monthLabel))),
                                  React.createElement('div', { 'aria-hidden': 'true', className: 'dshsvc-git-weekdays' },
                                    // 隔行写字（周一/三/五/日），与用量打卡图的标签口径一致。
                                    weekdays.map((label, row) => React.createElement('span', { key: row }, row % 2 === 0 ? label : ''))),
                                  React.createElement('div', { 'data-testid': 'overview-git-heatmap', role: 'img', 'aria-label': translate('overview.git.gridLabel', { start: startKey, end: endKey }), className: 'dshsvc-git-grid', style: colTrack },
                                    columns.map((col) => React.createElement('div', { key: col.key, className: 'dshsvc-git-col' },
                                      col.days.map((cell) => {
                                        if (!cell.inRange) {
                                          return React.createElement('div', { key: cell.key, className: 'dshsvc-git-cell', style: { visibility: 'hidden' } })
                                        }
                                        const level = levelOf(cell.count)
                                        const tip = formatDayTip(cell)
                                        const cellId = `git-${cell.key}`
                                        const cellTip = chartTip.bind({
                                          id: cellId,
                                          testId: 'overview-git-tooltip',
                                          data: { key: cell.key, count: cell.count, repos: cell.repos },
                                          estimate: { width: 260, height: 190 },
                                        })
                                        const cellHovered = activeGitTip !== null && activeGitTip.id === cellId
                                        return React.createElement('div', {
                                          key: cell.key,
                                          className: 'dshsvc-git-cell',
                                          'data-testid': `overview-git-cell-${cell.key}`,
                                          'data-value': cell.count,
                                          'data-level': level,
                                          'aria-label': tip.replace(/\n/g, ' '),
                                          ...cellTip,
                                          style: {
                                            background: heatColors[level],
                                            boxShadow: heatBorder,
                                            ...(cellHovered ? { outline: '1px solid var(--dsw-alias-label-primary)', outlineOffset: '1px' } : {}),
                                          },
                                        })
                                      })))))),
                              gitScrollFade.left ? React.createElement('span', { 'data-testid': 'overview-git-fade-left', 'aria-hidden': 'true', className: 'dshsvc-git-fade dshsvc-git-fade-left' }) : null,
                              gitScrollFade.right ? React.createElement('span', { 'data-testid': 'overview-git-fade-right', 'aria-hidden': 'true', className: 'dshsvc-git-fade dshsvc-git-fade-right' }) : null),
                              // 口径描述随图例一起靠右，图例仍锚最右缘。
                              React.createElement('div', { style: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } },
                                React.createElement('span', null, translate('overview.git.scopeHint')),
                                React.createElement('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                                  React.createElement('span', null, translate('usage.heatmap.less')),
                                  heatColors.map((background, lvl) => React.createElement('span', { key: lvl, 'data-testid': `overview-git-legend-${lvl}`, style: { width: '10px', height: '10px', borderRadius: '2px', background, boxShadow: heatBorder } })),
                                  React.createElement('span', null, translate('usage.heatmap.more'))))),
                            React.createElement('div', { 'data-testid': 'overview-git-repos', style: { display: 'grid', gap: '2px', paddingTop: '2px' } },
                              React.createElement('div', { style: { fontSize: '11.5px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', marginBottom: '2px' } },
                                translate('overview.git.repoTitle', { count: rankedRepos.length })),
                              rankedRepos.length === 0
                                ? React.createElement('div', { style: Object.assign({}, hint, { margin: 0 }) }, translate('overview.git.noCommits'))
                                : visibleRepos.map((repo, idx) => {
                                    const selected = activeRepo === repo.id
                                    const barPct = Math.max(3, Math.round((repo.commits / topRepoCommits) * 100))
                                    const barOpacity = Math.max(0.6, 1 - idx * 0.055)
                                    return React.createElement('button', {
                                      key: repo.id,
                                      type: 'button',
                                      className: 'dshsvc-git-repo-row',
                                      'data-testid': `overview-git-repo-${repo.name}`,
                                      'aria-pressed': selected,
                                      onClick: () => setGitSelectedRepo((cur) => (cur === repo.id ? null : repo.id)),
                                    },
                                      React.createElement('span', { style: { fontSize: '12px', fontWeight: selected ? 650 : 550, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }, title: repo.name }, repo.name),
                                      React.createElement('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, translate('overview.git.commits', { count: repo.commits.toLocaleString() })),
                                      React.createElement('div', { className: 'dshsvc-git-repo-bar', 'aria-hidden': 'true', style: { height: '7px', ...fullRound('999px'), background: 'var(--dsw-alias-border-l1)', overflow: 'hidden' } },
                                        React.createElement('div', { style: { height: '100%', width: `${barPct}%`, ...fullRound('999px'), background: heatColors[3], opacity: barOpacity } })))
                                  }),
                              hiddenRepoCount > 0
                                ? React.createElement('button', {
                                    type: 'button',
                                    style: Object.assign({}, toggle, { padding: '4px 2px 0' }),
                                    onClick: () => setGitReposExpanded((v) => !v),
                                  }, controlGlyph('expand', gitReposExpanded), `${translate(gitReposExpanded ? 'overview.git.collapseRepos' : 'overview.git.expandRepos', { count: hiddenRepoCount })}`)
                                : null))),
              chartTip.tip && chartTip.tip.testId === 'overview-git-tooltip'
                ? React.createElement(ChartTooltip, { tip: chartTip.tip, testId: 'overview-git-tooltip' }, (() => {
                    const tipData = chartTip.tip.data || {}
                    const tipCount = Math.max(0, Number(tipData.count) || 0)
                    const tipCell = { key: tipData.key, count: tipCount, repos: tipData.repos || null }
                    const tipAria = formatDayTip(tipCell).replace(/\n/g, ' ')
                    const repoRows = tipCount > 0 && tipData.repos && typeof tipData.repos === 'object'
                      ? Object.entries(tipData.repos)
                          .filter(([id, n]) => Number(n) > 0 && (activeRepo === null || activeRepo === id))
                          .map(([id, n]) => [repoNameById.get(id) || id, Number(n)])
                          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                      : []
                    const rows = [
                      chartTooltipHeader(String(tipData.key || '')),
                      chartTooltipRow(translate('overview.git.commitsLabel'), tipCount.toLocaleString(), { bold: true, ariaLabel: tipAria }),
                      ...repoRows.slice(0, 8).map(([name, count], index) => chartTooltipRow(name, count.toLocaleString(), { key: `repo-${index}` })),
                    ]
                    if (repoRows.length > 8) {
                      rows.push(React.createElement('div', { key: 'more-repos', style: { marginTop: '3px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('overview.git.moreRepos', { count: repoRows.length - 8 })))
                    }
                    return rows
                  })())
                : null)
          })()

          // ── 概览组件自定义面板（显隐切换 + 拖拽/↑↓ 排序 + 恢复默认）──
          const availableWidgetDefs = OVERVIEW_WIDGET_DEFS.filter((def) => def.feature === null || features[def.feature] !== false)
          const availableWidgetSet = new Set(availableWidgetDefs.map((def) => def.id))
          const orderedAvailableIds = overviewWidgets.order.filter((id) => availableWidgetSet.has(id))
          const enabledAvailableCount = orderedAvailableIds.filter((id) => overviewWidgets.enabled[id] === true).length
          const commitOverviewWidgets = (next) => {
            const normalized = normalizeOverviewWidgetLayout(next)
            setOverviewWidgets(normalized)
            writeOverviewWidgetLayout(normalized)
            // 本地已生效即推后端（失败由同步器挂 pending，下次挂载重推收窄多端漂移）。
            overviewWidgetsBackend.persist(normalized)
          }
          const toggleOverviewWidget = (id) => {
            commitOverviewWidgets({
              order: overviewWidgets.order,
              enabled: Object.assign({}, overviewWidgets.enabled, { [id]: overviewWidgets.enabled[id] !== true }),
            })
          }
          const reorderOverviewWidgetTo = (fromId, toId) => {
            if (!availableWidgetSet.has(fromId) || !availableWidgetSet.has(toId) || fromId === toId) return
            const fullOrder = overviewWidgets.order.slice()
            const idxFrom = fullOrder.indexOf(fromId)
            const idxTo = fullOrder.indexOf(toId)
            if (idxFrom < 0 || idxTo < 0) return
            fullOrder.splice(idxFrom, 1)
            fullOrder.splice(idxTo, 0, fromId)
            commitOverviewWidgets({ order: fullOrder, enabled: overviewWidgets.enabled })
          }
          const moveOverviewWidget = (id, delta) => {
            const target = visibleWidgetIds[visibleWidgetIds.indexOf(id) + delta]
            if (target === undefined || target === id) return false
            reorderOverviewWidgetTo(id, target)
            return true
          }
          // 卡片拖动排序（自定义模式）：从卡片手柄按下并捕获指针，按网格内各卡片的实际矩形命中目标
          // （落在间隙取最近的一张），松开时提交一次；取消或丢失捕获不提交。指针靠近最近滚动祖先的
          // 上下边缘时随移动事件滚动，长页面也能把卡片拖到视野之外。
          const scrollAncestor = (node) => {
            for (let cur = node && node.parentElement; cur; cur = cur.parentElement) {
              if (!(cur.scrollHeight > cur.clientHeight)) continue
              const root = typeof document !== 'undefined' && cur === document.scrollingElement
              if (root || (typeof getComputedStyle === 'function' && /auto|scroll/.test(getComputedStyle(cur).overflowY))) return cur
            }
            return null
          }
          const gridTarget = (e, scroll) => {
            const grid = e.currentTarget.closest('.dshsvc-overview-grid')
            if (!grid || typeof grid.getBoundingClientRect !== 'function' || !grid.children) return null
            const bounds = grid.getBoundingClientRect()
            const { clientX: x, clientY: y } = e
            if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null
            if (scroll) {
              const scroller = scrollAncestor(grid)
              const frame = scroller ? scroller.getBoundingClientRect() : null
              if (frame && scroller.scrollHeight > scroller.clientHeight) {
                if (y < frame.top + 48) scroller.scrollTop -= 14
                else if (y > frame.bottom - 48) scroller.scrollTop += 14
              }
            }
            let nearest = null
            let distance = Number.POSITIVE_INFINITY
            for (const cell of grid.children) {
              const id = cell.dataset?.widget
              if (!id) continue
              const rect = cell.getBoundingClientRect()
              const gap = Math.max(rect.left - x, x - rect.right, rect.top - y, y - rect.bottom, 0)
              if (gap < distance) { nearest = id; distance = gap }
              if (gap === 0) break
            }
            return nearest
          }
          const finishCardDrag = (e, commit) => {
            const drag = widgetDrag.current
            if (!drag || drag.pointerId !== e.pointerId) return
            widgetDrag.current = null
            setWidgetDragId(null)
            setWidgetDropId(null)
            if (commit && drag.moved) reorderOverviewWidgetTo(drag.id, gridTarget(e, false))
          }
          // 手柄同时是键盘入口：聚焦后 ↑↓ 按顺序移动一位，焦点随卡片新位置恢复。
          const cardGripProps = (id) => ({
            onPointerDown: (e) => {
              if (e.button !== 0 || e.isPrimary === false || widgetDrag.current) return
              e.currentTarget.setPointerCapture(e.pointerId)
              e.preventDefault()
              widgetDrag.current = { id, pointerId: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
              setWidgetDragId(id)
            },
            onPointerMove: (e) => {
              const drag = widgetDrag.current
              if (!drag || drag.pointerId !== e.pointerId) return
              if (!drag.moved && Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) < 4) return
              drag.moved = true
              e.preventDefault()
              setWidgetDropId(gridTarget(e, true))
            },
            onPointerUp: (e) => finishCardDrag(e, true),
            onPointerCancel: (e) => finishCardDrag(e, false),
            onLostPointerCapture: (e) => finishCardDrag(e, false),
            onKeyDown: (e) => {
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
              e.preventDefault()
              // 只有真的移动了才登记回焦，否则会在下一次无关的顺序变化时突然抢焦点。
              if (moveOverviewWidget(id, e.key === 'ArrowUp' ? -1 : 1)) focusGripId.current = id
            },
          })
          const resetOverviewWidgets = () => {
            const defaults = defaultOverviewWidgetLayout()
            setOverviewWidgets(defaults)
            resetOverviewWidgetLayoutStorage()
            // 空名单按当前默认值归一化；保留区块，防止其他设备把旧缓存重新迁移回来。
            overviewWidgetsBackend.persist({ order: [], enabled: {} })
          }

          const overviewCustomizePanel = !overviewCustomizeOpen ? null : React.createElement('div', {
            key: 'overview-customize-panel',
            'data-testid': 'overview-customize-panel',
            style: { display: 'flex', flexDirection: 'column', gap: '10px', margin: '0 0 14px', padding: '12px 14px', borderRadius: '10px', border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsh-svc-surface-bg)' },
          },
            React.createElement('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' } },
              React.createElement('div', { style: { minWidth: 0, flex: '1 1 220px' } },
                React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                  React.createElement('span', { style: { fontSize: '13px', fontWeight: 700, color: 'var(--dsw-alias-label-primary)' } }, translate('overview.customize.title')),
                  React.createElement('span', { style: svcBadgeStyle('info') }, `${enabledAvailableCount} / ${orderedAvailableIds.length}`)),
                React.createElement('div', { style: { marginTop: '2px', fontSize: '12px', lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)' } }, translate('overview.customize.hint'))),
              React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                React.createElement('button', { type: 'button', 'data-testid': 'overview-customize-reset', onClick: resetOverviewWidgets, className: svcButtonClass('ghost', 'sm') }, translate('overview.customize.reset')),
                React.createElement('button', { type: 'button', 'data-testid': 'overview-customize-done', onClick: () => setOverviewCustomizeOpen(false), className: svcButtonClass('primary', 'sm') }, translate('overview.customize.done')))),
            React.createElement('div', { 'data-testid': 'overview-customize-list', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(min(100%,300px),1fr))', gap: '6px' } },
              orderedAvailableIds.map((id) => {
                const isOn = overviewWidgets.enabled[id] === true
                return React.createElement('div', {
                  key: id,
                  'data-testid': `overview-widget-item-${id}`,
                  className: 'dshsvc-overview-widget-row',
                  style: {
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px',
                    padding: '8px 10px', borderRadius: '8px',
                    border: '1px solid var(--dsw-alias-border-l1)',
                    background: 'var(--dsh-svc-raised-bg)',
                    opacity: isOn ? 1 : 0.65, transition: 'opacity 120ms',
                  },
                },
                  React.createElement('div', { style: { minWidth: 0 } },
                    React.createElement('div', { style: { fontSize: '12.5px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)', lineHeight: 1.35 } }, translate(`overview.widget.${id}`)),
                    React.createElement('div', { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.4, overflowWrap: 'anywhere' } }, translate(`overview.widget.${id}Desc`))),
                  React.createElement(SvcSwitch, {
                    testId: `overview-widget-toggle-${id}`,
                    checked: isOn,
                    ariaLabel: translate(`overview.widget.${id}`),
                    onClick: () => toggleOverviewWidget(id),
                  }))
              })))

          const shortcuts = [
            ...visibleModelTabs.filter(item => item.id !== 'fallback').map(item => ({ ...item, model: true })),
            ...maintenanceTabs.filter(item => ['backup', 'skills', 'sessions', 'diagnostics'].includes(item.id)),
          ]
          const widgetNodes = {
            status: React.createElement('div', { key: 'overview-widget-status', 'data-testid': 'overview-widget-status' }, overviewStatusBlock, overviewActionablesBlock),
            runtime: containerInfoBlock,
            version: versionBlock,
            errors: modelErrors.length > 0 || toolErrors.length > 0 ? overviewErrorsBlock : null,
            usage: usageSummaryBlock,
            usageTrend: usageTrendSummaryBlock,
            storage: storageSummaryBlock,
            gitActivity: gitActivitySummaryBlock,
            quota: React.createElement(OverviewQuotaSnapshot, { translate, icons: features.modelProviderIcons !== false, open: () => setActiveTab('quota') }),
            actions: shortcuts.length ? React.createElement('div', { 'data-testid': 'overview-quick-actions' },
              React.createElement('div', { style: sectionTitle }, translate('overview.widget.actions')),
              React.createElement('div', { className: 'dshsvc-overview-actions' }, shortcuts.map(item => React.createElement('button', {
                type: 'button', key: item.id, 'data-testid': `overview-shortcut-${item.id}`, className: svcButtonClass('neutral'),
                onClick: () => {
                  if (!item.model) return jumpToMaintenance(item.id)
                  if (canLeaveModelConfig()) { setModelsTab(item.id); setActiveTab('models') }
                },
              }, React.createElement(TabIcon, { name: item.model ? 'models' : item.id }), translate(item.labelKey))))) : null,
          }
          const enabledWidgetIds = orderedAvailableIds.filter((id) => overviewWidgets.enabled[id] === true)
          const visibleWidgetIds = enabledWidgetIds.filter(id => widgetNodes[id] != null)
          // 每组以全宽区块为界，只给孤行补宽，不改变可见顺序或持久化配置。
          const spans = new Set(['status', 'version', 'gitActivity'])
          let pending = null
          for (const id of visibleWidgetIds) {
            if (spans.has(id)) {
              if (pending) spans.add(pending)
              pending = null
            } else pending = pending ? null : id
          }
          if (pending) spans.add(pending)
          const renderedWidgets = visibleWidgetIds.map(id =>
            React.createElement('div', {
              key: id, className: 'dshsvc-overview-cell', 'data-widget': id, 'data-span': spans.has(id) ? 'full' : 'half',
              'data-dragging': widgetDragId === id ? 'true' : undefined,
              'data-drop-target': widgetDropId === id && widgetDragId !== id ? 'true' : undefined,
            },
              overviewCustomizeOpen ? React.createElement('div', { className: 'dshsvc-overview-card-bar', 'data-testid': `overview-card-bar-${id}` },
                React.createElement('button', Object.assign({
                  type: 'button', className: 'dshsvc-overview-card-grip', 'data-testid': `overview-card-grip-${id}`,
                  'aria-label': translate('overview.card.grip', { name: translate(`overview.widget.${id}`) }),
                  'aria-keyshortcuts': 'ArrowUp ArrowDown',
                  ref: (node) => { gripRefs.current[id] = node },
                }, cardGripProps(id)), '⋮⋮'),
                React.createElement('span', { style: { minWidth: 0, fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, translate(`overview.widget.${id}`)))
              : null,
              widgetNodes[id]))

          return React.createElement('div', { 'data-testid': 'overview-widgets-container', ref: overviewRef, 'data-tier': overviewTier, 'data-arrange': overviewCustomizeOpen ? 'true' : undefined },
            overviewCustomizePanel,
            renderedWidgets.length === 0
              ? React.createElement('div', { 'data-testid': 'overview-widgets-empty', style: Object.assign({}, displaySurface, { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px', padding: '24px 16px', textAlign: 'center' }) },
                  React.createElement('p', { style: Object.assign({}, hint, { margin: 0 }) }, translate('overview.customize.empty')),
                  React.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
                    React.createElement('button', { type: 'button', onClick: () => setOverviewCustomizeOpen(true), className: svcButtonClass('brandGhost', 'sm') }, translate('overview.customize.button')),
                    React.createElement('button', { type: 'button', onClick: resetOverviewWidgets, className: svcButtonClass('ghost', 'sm') }, translate('overview.customize.reset'))))
              : React.createElement('div', { className: 'dshsvc-overview-grid' }, renderedWidgets))
        }

        const renderNotifications = () => {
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
                padding: '10px 14px',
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
              React.createElement('h3', { style: { ...sectionTitle, margin: '16px 16px 0' } }, translate('notification.title')),
                        notifyRow('notify-row-master', translate('notification.master'), translate('notification.desc.master'), notifyOn, setNotifyOn, false, false),
                        notifyRow('notify-row-done', translate('notification.done'), translate('notification.desc.done'), notifyDoneOn, setNotifyDoneOn, !notifyOn, true),
                        notifyRow('notify-row-input', translate('notification.input'), translate('notification.desc.input'), notifyInputOn, setNotifyInputOn, !notifyOn, true),
                        // 铃铛显隐独立于通知总开关：藏掉只是收起输入框旁的快捷入口（v0.31 用户点名）。
                        notifyRow('notify-row-bell', translate('notification.bellShow'), translate('notification.desc.bellShow'), notifyBellOn, setNotifyBellOn, false, true)) : null)
        }

        // advisory 警告（如手动启动环境的黄色提示）只做行内呈现，不点亮标签 ⚠ 与顶部服务控制提醒。
        const diagnosticFailure = diagnostics?.checks?.some((check) => check.status === 'error' || (check.status === 'warning' && check.advisory !== true)) === true
        // 健康诊断侧故障源（RPC/权限错误、非 advisory 检查项、权限异常计数）随页面并入维护标签：
        // 既点亮维护子页内「健康诊断」的 ⚠，也聚合进维护主标签 ⚠ 与顶部提醒（顶层不再单列健康诊断）。
        const diagnosticsWarning = Boolean(healthError || diagnosticsFailed || permissionError || diagnosticFailure || permissionAbnormal > 0)
        // 批量进行中在「维护」标签右上角显示进度计数角标（done/total）。
        const { batch: skillsBadgeBatch } = useSkillsBatch()
        // 六页信息架构：顶层 overview→usage→quota→models→maintenance→configuration。
        // 通知不再是顶层页：归入 配置→通知（功能关闭时页面保留、置灰标注）。
        // 健康诊断不再是顶层页：归入 维护→健康诊断（用户点名，2026-11-05）。
        const tabWarnings = {
          overview: false,
          usage: Boolean(usageError),
          quota: false,
          maintenance: Boolean(backupError || restartFlowState.error || diagnosticsWarning),
          configuration: false,
        }
        // 维护子页记忆：首次开面板默认白名单首项（现为健康诊断），此后读写 localStorage；
        // 非法/被功能关闭的值按白名单顺序回退到首个可用页；全关返回 null（重启恒开，实际不会发生）。
        // 配置页恒开在 features，无子页记忆（用户点名）。
        const [modelsTab, setModelsTab] = useState('providers')
        const [configTab, setConfigTab] = useState('features')
        const [quotaNav, setQuotaNav] = quotaNavToggle.useEnabled()
        const [modelsNav, setModelsNav] = modelsNavToggle.useEnabled()
        useEffect(() => {
          let stored = null
          try { stored = localStorage.getItem('dsh-service-maintenance-tab') } catch (_) {}
          // 无记忆键 = 首次进入：保留「子代理」默认值（不可用时由渲染期 normalize 回退）；
          // 有键但非法/被关 = 回退白名单首项。
          setMaintenanceTab(normalizeMaintenanceTab(stored, features))
        }, [])
        const selectMaintenanceTab = (id) => {
          setMaintenanceTab(id)
          try { localStorage.setItem('dsh-service-maintenance-tab', id) } catch (_) {}
          // 进入健康诊断子页即跑一次诊断（30s 节流，与旧顶层标签入口同口径）。
          if (id === 'diagnostics') runDiagnostics(false)
        }
        const primaryTabs = getVisiblePrimaryTabs(features, tabWarnings)
        const maintenanceTabs = getVisibleMaintenanceTabs(features)
        const visibleModelTabs = getVisibleModelTabs(features, Boolean(mainModelFallback.SettingsSection))
        const warningTabs = primaryTabs.filter((item) => item.warning).map((item) => translate(item.labelKey))
        const visiblePrimaryTab = primaryTabs.some((item) => item.id === activeTab) ? activeTab : 'overview'
        const visibleMaintenanceTab = normalizeMaintenanceTab(maintenanceTab, features)
        const visibleModelsTab = visibleModelTabs.some((item) => item.id === modelsTab) ? modelsTab : (visibleModelTabs[0]?.id ?? null)
        const pageHeaderSecondary = visiblePrimaryTab === 'overview'
          ? React.createElement('button', {
              type: 'button',
              'data-testid': 'overview-customize-toggle',
              'aria-expanded': String(overviewCustomizeOpen),
              className: 'dshsvc-overview-customize-btn',
              onClick: () => setOverviewCustomizeOpen((open) => !open),
            },
              React.createElement('svg', { xmlns: 'http://www.w3.org/2000/svg', width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', style: { display: 'block', flexShrink: 0 } },
                React.createElement('rect', { width: '7', height: '7', x: '3', y: '3', rx: '1.5' }),
                React.createElement('rect', { width: '7', height: '7', x: '14', y: '3', rx: '1.5' }),
                React.createElement('rect', { width: '7', height: '7', x: '14', y: '14', rx: '1.5' }),
                React.createElement('rect', { width: '7', height: '7', x: '3', y: '14', rx: '1.5' })),
              translate('overview.customize.button'))
          : visiblePrimaryTab === 'quota'
            ? React.createElement(SvcShortcutToggle, { testId: 'quota-nav-switch', label: translate('quota.navToggle'), hint: translate('quota.navToggleHint'), checked: quotaNav, onToggle: () => setQuotaNav(!quotaNav) })
            : visiblePrimaryTab === 'models'
              ? React.createElement(SvcShortcutToggle, { testId: 'models-nav-switch', label: translate('models.navToggle'), hint: translate('models.navToggleHint'), checked: modelsNav, onToggle: () => setModelsNav(!modelsNav) })
              : null
        const tabContent = visiblePrimaryTab === 'overview'
          ? renderOverview()
          : visiblePrimaryTab === 'usage'
            ? renderUsage()
            : visiblePrimaryTab === 'quota'
              ? React.createElement(RemoteQuotaCard, { embedded: true })
            : visiblePrimaryTab === 'models'
              // SubagentSection 是 apply 内后置的函数声明；此处只在渲染期求值，不受声明顺序影响。
              ? React.createElement(ModelsSection, { SubagentSection, FallbackSection: mainModelFallback.SettingsSection, embedded: true, activeTab: visibleModelsTab, onTabChange: setModelsTab })
            : visiblePrimaryTab === 'maintenance'
              ? (visibleMaintenanceTab === null
                  ? React.createElement('div', { 'data-testid': 'maintenance-empty', style: displaySurface }, translate('maintenance.empty'))
                  : visibleMaintenanceTab === 'diagnostics'
                    ? renderDiagnostics()
                    : visibleMaintenanceTab === 'restart'
                      ? React.createElement(RestartSection, { showNavToggle: true })
                      : visibleMaintenanceTab === 'backup'
                        ? renderBackup()
                        : visibleMaintenanceTab === 'cleanup'
                          ? React.createElement(CleanupSection, null)
                        : visibleMaintenanceTab === 'skills'
                          ? React.createElement(SkillsSection, null)
                          : visibleMaintenanceTab === 'subagent'
                            ? React.createElement(SubagentSection, null)
                            : React.createElement(SessionsSection, null))
            : configTab === 'notifications'
              ? React.createElement('div', { 'data-testid': 'config-notifications-page', style: card },
                  renderNotifications(),
                  ...(features.taskNotifications === false ? [React.createElement('p', { key: 'notify-off-hint', style: Object.assign({}, hint, { marginTop: '8px' }) }, translate('config.notificationsDisabled'))] : []))
              : configTab === 'alerts'
                ? React.createElement(AlertSettings, { policy: alertPolicy, save: savePolicy, translate, formatTime: formatLocalDateTime, surface: displaySurface, heading: sectionTitle, hint })
              : configTab === 'navOrder'
                ? React.createElement(SettingsNavOrderSection, null)
                // FeatureGroups 的根不带卡式内边距（官方插件卡共用该组件），配置页在这里补上，
                // 使本页首块与其它页一样从 tab-panel 内容顶开始（原先靠 marginTop:10px 下沉 10px）。
                : React.createElement('div', { style: card },
                    React.createElement('div', { style: sectionTitle }, translate('tabs.features')),
                    React.createElement(FeatureGroups, null))
        // 选择器与宽屏标签共用可见白名单及离开守卫；隐藏的分支不挂载页面内容。
        const navGroups = {
          models: { items: visibleModelTabs, active: visibleModelsTab, select: setModelsTab },
          maintenance: { items: maintenanceTabs, active: visibleMaintenanceTab, select: selectMaintenanceTab },
          configuration: { items: CONFIG_TABS, active: configTab, select: setConfigTab },
        }
        const activeChild = navGroups[visiblePrimaryTab]?.active
        const navPicker = React.createElement('select', {
          className: 'dshsvc-nav-picker', 'data-testid': 'service-nav-picker', 'aria-label': translate('nav.label'),
          value: activeChild ? `${visiblePrimaryTab}:${activeChild}` : visiblePrimaryTab,
          onChange: (event) => {
            const [id, child] = event.target.value.split(':')
            if (!primaryTabs.some(item => item.id === id)) return
            const group = navGroups[id]
            if (group ? !group.items.some(item => item.id === child) : child !== undefined) return
            if (!canLeaveModelConfig()) return
            if (group) group.select(child)
            if (id !== visiblePrimaryTab) setActiveTab(id)
          },
        }, primaryTabs.map(item => {
          const group = navGroups[item.id]
          const title = translate(item.labelKey)
          const label = item.warning ? `${title} · ${translate('tabs.alert.dot')}` : title
          if (!group) return React.createElement('option', { key: item.id, value: item.id }, label)
          const progress = item.id === 'maintenance' && skillsBadgeBatch?.phase === 'running'
            ? ` · ${skillsBadgeBatch.done}/${skillsBadgeBatch.total}` : ''
          return React.createElement('optgroup', { key: item.id, label: label + progress },
            group.items.map(child => React.createElement('option', { key: child.id, value: `${item.id}:${child.id}` },
              `${title} / ${translate(child.labelKey)}${child.id === 'skills' ? progress : ''}`)))
        }))
        return React.createElement('div', { 'data-testid': 'service-panel-root', 'data-dshsvc-root': '', 'data-dshsvc-page': visiblePrimaryTab, className: 'dshsvc-page' },
          warningTabs.length > 0 ? React.createElement('div', { role: 'alert', style: { marginBottom: '12px', padding: '11px 13px', borderRadius: '8px', background: 'rgba(198,128,0,0.16)', border: '1px solid rgba(198,128,0,0.48)' } },
            React.createElement('div', { style: { fontSize: '13px', fontWeight: 700 } }, translate('tabs.alert.title')),
            React.createElement('div', { style: Object.assign({}, hint, { marginTop: '3px' }) }, translate('tabs.alert.body', { tabs: warningTabs.join(translate('tabs.alert.join')) }))) : null,
          React.createElement('nav', { className: 'dshsvc-navigation', 'aria-label': translate('nav.label') },
            navPicker,
            React.createElement(SvcTabs, {
              items: primaryTabs.map((item) => ({
                id: item.id,
                label: translate(item.labelKey),
                icon: item.id,
                warning: item.warning,
                badge: item.id === 'maintenance' && skillsBadgeBatch !== null && skillsBadgeBatch.phase === 'running'
                  ? { testid: 'skills-tab-badge', text: skillsBadgeBatch.done + '/' + skillsBadgeBatch.total }
                  : null,
              })),
              activeId: visiblePrimaryTab,
              onChange: (id) => { if (!canLeaveModelConfig()) return; setActiveTab(id) },
              testIdPrefix: 'service-tab',
              dotLabel: translate('tabs.alert.dot'),
              ariaLabel: translate('nav.label'),
            }),
            visiblePrimaryTab === 'models' && visibleModelTabs.length > 1
              ? React.createElement(SvcTabs, {
                  items: visibleModelTabs.map((item) => ({ id: item.id, label: translate(item.labelKey) })),
                  activeId: visibleModelsTab,
                  onChange: (id) => { if (!canLeaveModelConfig()) return; setModelsTab(id) },
                  testIdPrefix: 'models-tab',
                  variant: 'sub',
                  ariaLabel: translate('tabs.models'),
                })
              : null,
            visiblePrimaryTab === 'maintenance' && maintenanceTabs.length > 0
              ? React.createElement(SvcTabs, {
                  items: maintenanceTabs.map((item) => ({ id: item.id, label: translate(item.labelKey), warning: item.id === 'diagnostics' && diagnosticsWarning })),
                  activeId: visibleMaintenanceTab,
                  onChange: selectMaintenanceTab,
                  testIdPrefix: 'maintenance-tab',
                  variant: 'sub',
                  dotLabel: translate('tabs.alert.dot'),
                  ariaLabel: translate('tabs.maintenance'),
                })
              : null,
            visiblePrimaryTab === 'configuration'
              ? React.createElement(SvcTabs, {
                  items: CONFIG_TABS.map((item) => ({ id: item.id, label: translate(item.labelKey) })),
                  activeId: configTab,
                  onChange: setConfigTab,
                  testIdPrefix: 'config-tab',
                  variant: 'sub',
                  ariaLabel: translate('tabs.configuration'),
                })
              : null),
          // 页面头部：标题随当前页切换（标签词条复用），描述见 PAGE_DESCRIPTIONS；
          // 顶层直接对应左列快捷入口的页签把开关统一放在页头右侧 secondary 位。
          React.createElement(SvcPageHeader, {
            title: translate(PRIMARY_TAB_LABELS[visiblePrimaryTab]),
            description: PAGE_DESCRIPTIONS[visiblePrimaryTab] !== undefined ? translate(PAGE_DESCRIPTIONS[visiblePrimaryTab]) : null,
            secondary: pageHeaderSecondary,
          }),
          React.createElement('div', { 'data-testid': 'tab-panel', style: tabPanel }, tabContent))
      }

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
      ctx.slots.inject('conversation.input.left', () => {
        let dispose = null
        const sync = () => {
          if (dispose !== null) { dispose(); dispose = null }
          // 铃铛显隐开关关闭时整条注销（v0.31 用户点名），通知行为不受影响。
          if (!featureEnabled('taskNotifications') || !notifyState.current.bellVisible) return
          dispose = ctx.slots.register(
            { name: 'conversation.input.left', id: 'dsh-service-notify', order: 90, label: () => t('notification.bellOn') },
            () => React.createElement(InlineNotifyBell, null),
          )
        }
        sync()
        const unsubscribe = featureScope.subscribe(sync)
        const unsubscribeBell = subscribeBellVisible(sync)
        return () => { unsubscribe(); unsubscribeBell(); if (dispose !== null) dispose() }
      })
      ctx.slots.inject('settings.plugin.item', () => ctx.slots.register(
        { name: 'settings.plugin.item', id: 'dsh-service', key: 'dsh-service', order: 40 },
        () => React.createElement(FeatureSettingsCard, null),
      ))
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register(
        { name: 'plugins.bundle.config', key: '@gehennawu/dsh-service' },
        (props) => props?.view === 'page' ? React.createElement(FeatureSettingsCard, null) : null,
      ))
      // ── 侧栏主面板（P1，功能开关 sidebarPanel 默认关）──────────────────
      // 三道门（功能开关 / layout 服务 / sidebar.panellist 槽）全过才成对注册
      // main 与 sidebar.panellist；声明、注销顺序与页面壳见 src/client/main-panel.js。
      // 构造失败只记告警：加载期异常会让活体用户的插件客户端半整体失效。
      let mainPanel = null
      try {
        mainPanel = createMainPanel({ ctx, t, ServicePanel, featureEnabled })
      } catch (error) {
        try { console.warn('[dsh-service] sidebar main panel unavailable', error) } catch (_) {}
      }
      if (mainPanel !== null) {
        ctx.effect(() => {
          mainPanel.sync()
          const unsubscribePanel = featureScope.subscribe(mainPanel.sync)
          return () => {
            unsubscribePanel()
            mainPanel.dispose()
          }
        }, 'dsh-service sidebar main panel')
      }
      ctx.slots.inject('settings.section', () => {
        const disposePanel = ctx.slots.register(
          { name: 'settings.section', id: 'dsh-service', order: 99, label: () => t('nav.label') },
          () => React.createElement(ServicePanel, null),
        )
        // 主面板的能力门可能与设置节的声明时序不同，在同一批时机复查一次（幂等）。
        if (mainPanel !== null) mainPanel.sync()
        // 左列「重启」「额度查询」「模型配置」「会话管理」入口由各自页内的开关控制，默认不注册
        restartNavToggle.sync()
        quotaNavToggle.sync()
        modelsNavToggle.sync()
        sessionsNavToggle.sync()
        const unsubscribeFeatures = featureScope.subscribe(quotaNavToggle.sync)
        const unsubscribeFeaturesModels = featureScope.subscribe(modelsNavToggle.sync)
        const unsubscribeFeaturesSessions = featureScope.subscribe(sessionsNavToggle.sync)
        return () => {
          unsubscribeFeatures()
          unsubscribeFeaturesModels()
          unsubscribeFeaturesSessions()
          disposePanel()
          restartNavToggle.disposeEntry()
          quotaNavToggle.disposeEntry()
          modelsNavToggle.disposeEntry()
          sessionsNavToggle.disposeEntry()
        }
      })
      ctx.slots.inject('shell.overlay', () => ctx.slots.register(
        { name: 'shell.overlay', id: 'dsh-service-restart', order: 100, label: () => t('overlay.label') },
        () => React.createElement(RestartOverlay, null),
      ))
      // 侧栏底部常驻「设置」入口：官方 list 槽 sidebar.footer.action 渲染在账号按钮
      // （sidebar.settings）正上方。账号按钮把设置藏在弹出菜单里，未登录/已登录都得先点
      // 账号按钮——这里直接给出常驻入口，点击打开官方设置面板（打开路径见
      // src/client/settings-entry.js 的分片头注释）。槽缺席的老宿主上 inject 不生效，
      // 入口不渲染，其余功能零影响。
      //
      // 让位规则：外壳自己在 settings.launcher 无人占用时会渲染一行齿轮 +「设置」，
      // 此时插件行整条不注册（同屏两行重复）；外壳那行是账号按钮时（槽被占用）插件行
      // 才必要。账号模块经 remoteAccess.whenAccess 异步注册，故订阅 settings.launcher
      // 的声明/条目变化重挂。判定与「宁可有行不误删」的保守方向见
      // settingsEntry.hostOwnsSettingsTrigger。
      const settingsEntry = createSettingsEntry({ ctx, useTranslation })
      ctx.slots.inject('sidebar.footer.action', () => {
        let disposeEntry = null
        const sync = () => {
          const visible = featureEnabled('sidebarSettingsEntry') && !settingsEntry.hostOwnsSettingsTrigger()
          if (visible === (disposeEntry !== null)) return
          // 槽通知共享同一轮监听器派发；单条注册失败不能打断其他插件的订阅。
          try {
            if (disposeEntry !== null) {
              const release = disposeEntry
              disposeEntry = null
              release()
            }
            if (visible) disposeEntry = ctx.slots.register(
              { name: 'sidebar.footer.action', id: 'dsh-service-settings-entry', order: 50, label: () => t('settingsEntry.label') },
              (props) => React.createElement(settingsEntry.SettingsEntry, props),
            )
          } catch (error) {
            console.warn('[dsh-service] settings entry sync failed', error)
          }
        }
        sync()
        const unsubscribeFeatures = featureScope.subscribe(sync)
        // 订阅失败（老宿主无该 API）不影响本轮判定结果：sync 已跑过一次。
        let unsubscribeLauncher = null
        try {
          if (typeof ctx.slots.subscribe === 'function') unsubscribeLauncher = ctx.slots.subscribe('settings.launcher', sync)
        } catch (_) { unsubscribeLauncher = null }
        return () => {
          unsubscribeFeatures()
          if (typeof unsubscribeLauncher === 'function') unsubscribeLauncher()
          if (disposeEntry !== null) { disposeEntry(); disposeEntry = null }
        }
      })

      // 额度查询圆环：跟随当前会话所选模型的供应商。modelDirectories 是可选服务
      // （老版本 DSH 没有）。槽位条目无条件注册，服务在条目渲染时（inject(sessionId)）
      // 经 ctx.get 惰性解析——此时会话已渲染、model-selection 必然已挂载，不受注入时序影响。
      // 真实渲染器按 (entry,binding) 缓存注入产物（v1.1.2 教训）：目录未热身时 inject
      // 只带 sessionId，QuotaRing 组件内按 serviceTimer 退避重试自愈，不能指望重渲染重算 inject；
      // 老版本 DSH 无该服务时 props 同样只带 sessionId，重试永远落空即静默，其他功能零影响。
      ctx.slots.inject('conversation.input.right', () => {
        let dispose = null
        const sync = () => {
          if (dispose !== null) { dispose(); dispose = null }
          if (!featureEnabled('quotaLookup')) return
          dispose = ctx.slots.register({
            name: 'conversation.input.right',
            id: 'dsh-service-quota-ring',
            order: 95,
            label: () => t('quota.ring.label'),
            inject: (sessionId) => {
              if (sessionId === undefined || sessionId === null) return {}
              try {
                const models = getModelDirectories()
                if (models === undefined || typeof models.directoryFor !== 'function') return { sessionId }
                const directory = models.directoryFor(sessionId)
                return {
                  sessionId,
                  directoryStore: directory.store,
                  loadDirectory: () => {
                    try {
                      const pending = directory.load()
                      if (pending && typeof pending.catch === 'function') pending.catch(() => {})
                    } catch (_) {}
                  },
                }
              } catch (_) {
                // 渲染器按 (entry,binding) 缓存注入产物：这里绝不能返回空对象——
                // 带上 sessionId 让 QuotaRing 组件内退避重试自愈（刷新/首进旧会话时
                // 会话作用域可能尚未热身，directoryFor 会暂时抛错）。
                return { sessionId }
              }
            },
          }, (props) => React.createElement(QuotaRing, props))
        }
        sync()
        const unsubscribe = featureScope.subscribe(sync)
        return () => { unsubscribe(); if (dispose !== null) dispose() }
      })

      // 会话级累计行（输入卡下方、官方统计行的下一行）：挂官方 conversation.composer.dock
      // 槽位（与统计胶囊/上下文圆环同一 dock 行），但通过 svcStyle 的行级规则让该行启用
      // 换行、累计行 flex-basis:100% 独占下一行——不再与官方条目同行挤占。
      // 对话页唯一显示面；不依赖回合数据，任何视图可见。order 后置（60）排在同槽官方条目之后。
      ctx.slots.inject('conversation.composer.dock', () => {
        let dispose = null
        const sync = () => {
          if (dispose !== null) { dispose(); dispose = null }
          // 双门控：v1.2 独立开关（子代理页可关）+ 路由功能总门。
          if (!featureEnabled('subagentRoute') || !featureEnabled('subagentModelsDock')) return
          dispose = ctx.slots.register({
            name: 'conversation.composer.dock',
            id: 'dsh-service-subagent-models-dock',
            order: 60,
            label: () => t('subagent.dock.label'),
            inject: (sessionId) => ({ sessionId }),
          }, (props) => React.createElement(SubagentModelsDock, props))
        }
        sync()
        const unsubscribe = featureScope.subscribe(sync)
        return () => { unsubscribe(); if (dispose !== null) dispose() }
      })

      // ─── 官方右栏文件编辑（v1.6 用户点名）───────────────────────────────
      // 官方右栏的文档预览（@deepseek-ai/dsh-client-ui-sidebar-documentpreview）把「渲染器」
      // 做成公开注册面：ctx.documentPreviews.register 声明元数据（extensions/priority/
      // loading/wrap），同 id 的 keyed body 挂在 session 作用域槽 sidebar.right.tab.document。
      // 这里注册「编辑」档位——priority 'builtin' 表示**故意不夺默认位**：官方渲染器仍是各
      // 后缀的默认，编辑器只在下拉里可选，打开文件的行为零变化。正文读写走自有 RPC
      // （官方 content 是分页累积前缀，不足以编辑），地址逐字回传 tab.contentId，会话与
      // 工作区根由宿主侧解析（前端不送路径、不送 root）。
      // 与宿主 FILE_EDITOR_MAX_BYTES 同步（= 2 MiB）：只用于文案，不参与判定。
      const FILE_EDITOR_LIMIT_LABEL = '2 MiB'
      const FILE_EDITOR_EXTENSIONS = FILE_EDITOR_EXTENSION_TABLE
      /** 错误码 → 词典文案；词典缺键（bind 原样返回 key）时退回通用文案，绝不把 key 漏到界面上。 */
      const fileEditorErrorText = (translate, code) => {
        const key = 'editor.error.' + (typeof code === 'string' && code !== '' ? code : 'internal')
        const text = translate(key, { limit: FILE_EDITOR_LIMIT_LABEL })
        return text === key ? translate('editor.error.internal') : text
      }

      // ─── 预览头部的「编辑」按钮（v1.6.1 用户点名：右上角一个显式入口）──────
      // 官方预览没有工具栏扩展座（头部只有渲染器下拉、wrap 开关与重载），所以按钮由本插件
      // 注入头部控件簇：插在渲染器下拉左边（即右上角），点击 = 在下拉里选中本插件的「编辑」
      // 档位；已处于编辑档位时按钮收起，由编辑正文自己的「预览」负责返回。
      // DOM 触点只用稳定钩子：`[data-document-viewer-menu]`（官方下拉钮）与官方 Menu 渲染的
      // `[role="menuitem"|"option"]`（按文案匹配，文案是本插件自己的档位名）。
      // 已注入的按钮（多分栏 / 浮动面板各有一份头部，逐个记账以便整体回收）。
      const editorEntries = []
      const dropEditorEntry = (index) => {
        const entry = editorEntries[index]
        try { entry.button.remove() } catch (_) {}
        editorEntries.splice(index, 1)
      }
      const disposeEditorEntries = () => { while (editorEntries.length > 0) dropEditorEntry(editorEntries.length - 1) }
      /**
       * 对齐当前 DOM：需要按钮的预览头补齐，不再需要的（功能关闭 / 档位已是「编辑」/ 标签已切走）收起。
       */
      const syncEditorEntries = () => {
        const doc = docOrNull()
        if (doc === null) return
        const label = t('editor.viewer')
        const enabled = featureEnabled('fileEditor')
        const menus = enabled ? queryAll(doc, VIEWER_MENU_SELECTOR) : []
        for (let index = editorEntries.length - 1; index >= 0; index -= 1) {
          const entry = editorEntries[index]
          if (!menus.includes(entry.menu) || textOfNode(entry.menu) === label) dropEditorEntry(index)
        }
        if (!enabled) return
        // 语言切换后同步在位的按钮文案。**只在真的变了时才写**：`textContent = 同值` 同样会
        // 重建文本节点 → 观察者再回调 → 再写，构成无限微任务环，实测把整个右栏饿死（点击全部
        // 挂起、页面无响应）；`setAttribute` 同值不产生 mutation 记录，顺手也判一下。
        for (const entry of editorEntries) {
          if (entry.button.textContent === label) continue
          entry.button.textContent = label
          try {
            entry.button.setAttribute('aria-label', label)
            entry.button.setAttribute('title', label)
          } catch (_) {}
        }
        for (const menu of menus) {
          if (textOfNode(menu) === label) continue
          if (editorEntries.some((entry) => entry.menu === menu)) continue
          const parent = menu.parentNode
          if (parent === null || parent === undefined || typeof doc.createElement !== 'function' || typeof parent.insertBefore !== 'function') continue
          const button = doc.createElement('button')
          button.type = 'button'
          button.setAttribute(EDITOR_ENTRY_ATTR, '')
          button.setAttribute('aria-label', label)
          button.setAttribute('title', label)
          button.textContent = label
          Object.assign(button.style, {
            minHeight: '22px',
            marginRight: '4px',
            padding: '1px 8px',
            border: '1px solid var(--dsw-alias-border-l2)',
            borderRadius: 'var(--dsh-svc-radius-control, 6px)',
            background: 'transparent',
            color: 'var(--dsw-alias-label-secondary)',
            font: 'inherit',
            fontSize: '12px',
            lineHeight: '18px',
            cursor: 'pointer',
            flex: 'none',
          })
          button.addEventListener('click', (event) => {
            try { event?.preventDefault?.() } catch (_) {}
            try { event?.stopPropagation?.() } catch (_) {}
            // 只操作自己 pane 的下拉：双分栏下绝不允许全局取第一个（会切错别的文件）。
            // 守卫随入口引擎销毁——功能关闭/插件卸载后，未决的延迟重试全部作废。
            selectViewerItem(doc, (text) => text === label, { menu: findViewerMenuForNode(button), isAlive: () => editorEntriesGuard.isAlive() })
          })
          parent.insertBefore(button, menu)
          editorEntries.push({ menu, button })
        }
      }
      /** 节点自身或子树里是否有官方渲染器下拉；用于把全页 DOM 观察收窄到菜单相关变化。 */
      const editorNodeHasViewerMenu = (node) => {
        if (node === null || node === undefined || typeof node !== 'object') return false
        try {
          if (typeof node.matches === 'function' && node.matches(VIEWER_MENU_SELECTOR)) return true
          if (typeof node.querySelector === 'function' && node.querySelector(VIEWER_MENU_SELECTOR) !== null) return true
        } catch (_) {}
        return false
      }
      /** 下拉自身或其后代的变化（包括编辑态下未跟踪的菜单文案切回预览）必须重扫。 */
      const editorNodeInsideViewerMenu = (node) => {
        if (node === null || node === undefined) return false
        try {
          if (typeof node.closest === 'function') return node.closest(VIEWER_MENU_SELECTOR) !== null
        } catch (_) {}
        let current = node
        while (current !== null && current !== undefined) {
          try {
            if (typeof current.matches === 'function' && current.matches(VIEWER_MENU_SELECTOR)) return true
          } catch (_) {}
          current = current.parentNode
        }
        return false
      }
      const editorMutationRelevant = (records) => {
        // 测试桩/极简观察器可能不带 records：保守重扫，保持旧行为。
        if (!Array.isArray(records) || records.length === 0) return true
        for (const record of records) {
          if (record === null || typeof record !== 'object') return true
          if (record.type !== 'childList') continue
          for (const node of record.addedNodes || []) {
            if (editorNodeHasViewerMenu(node)) return true
          }
          for (const node of record.removedNodes || []) {
            if (editorNodeHasViewerMenu(node)) return true
          }
          if (editorNodeInsideViewerMenu(record.target)) return true
        }
        return false
      }
      /** 起观察：DOM 变化（换标签、切档位、开关功能）后按微任务合并重扫一次。 */
      const startEditorEntries = () => {
        editorEntriesGuard = createViewerSelectionGuard()
        syncEditorEntries()
        // 语言切换不换 DOM 结构，观察者不会响：显式订阅 locale 刷新按钮文案。
        let disposeLocale = () => {}
        try {
          if (typeof ctx.locale?.subscribe === 'function') {
            const unsubscribe = ctx.locale.subscribe(() => { try { syncEditorEntries() } catch (_) {} })
            if (typeof unsubscribe === 'function') disposeLocale = unsubscribe
          }
        } catch (_) {}
        const doc = docOrNull()
        if (doc === null || typeof MutationObserver !== 'function') {
          return () => { disposeLocale(); disposeEditorEntries() }
        }
        let scheduled = false
        let disposed = false
        const schedule = () => {
          if (scheduled || disposed) return
          scheduled = true
          Promise.resolve().then(() => {
            scheduled = false
            if (disposed) return
            try { syncEditorEntries() } catch (_) {}
          })
        }
        let observer = null
        try {
          observer = new MutationObserver((records) => {
            if (!disposed && editorMutationRelevant(records)) schedule()
          })
          observer.observe(doc.documentElement ?? doc.body ?? doc, { childList: true, subtree: true })
        } catch (_) { observer = null }
        return () => {
          disposed = true
          try { observer?.disconnect() } catch (_) {}
          disposeLocale()
          disposeEditorEntries()
          // 作废未决的选档位重试：功能关闭 / 卸载后，延迟定时器不得再点任何菜单。
          editorEntriesGuard.dispose()
          cancelPendingViewerSelections()
        }
      }

      /**
       * 标签 ⋯ 菜单里的「编辑」入口（v1.6.2，官方 `sidebar.right.tab.menu.item` 座，零 DOM 注入）。
       *
       * 与头部按钮互为冗余：头部按钮靠注入 DOM 实现，万一将来某个壳版本上注入失效，这条官方路径
       * 仍然可用。只在该标签确实是「官方文档预览能打开、且本插件有对应档位」的文件、并且当前不在
       * 编辑档位时露出；动作后按契约调用 `dismiss()` 关闭菜单。
       */
      function FileEditorMenuItem(props) {
        const translate = useTranslation()
        const address = typeof props?.tab?.contentId === 'string' ? props.tab.contentId : ''
        if (!address.startsWith('dsh-resource://file/') || !editorExtensionMatches(address)) return null
        const doc = docOrNull()
        const viewers = doc === null ? [] : queryAll(doc, VIEWER_MENU_SELECTOR)
        // 任一 pane 已在编辑档位就不露出（单 pane 与旧行为一致；多 pane 从保守）。
        if (viewers.some((viewer) => textOfNode(viewer) === translate('editor.viewer'))) return null
        return React.createElement('button', {
          type: 'button',
          role: 'menuitem',
          'data-testid': 'file-editor-menu-item',
          [EDITOR_MENU_ITEM_ATTR]: '',
          onClick: () => {
            try { props?.dismiss?.() } catch (_) {}
            // 多 pane 时菜单项无法可靠映射到所属 pane 的下拉（portal 菜单拿不到 tab 的 pane 根），
            // 唯一锚点才执行，歧义时宁可不动作——这是头部按钮之外的冗余路径，不需要激进兜底。
            const clickDoc = docOrNull()
            const anchors = clickDoc === null ? [] : queryAll(clickDoc, VIEWER_MENU_SELECTOR)
            if (anchors.length !== 1) return
            selectViewerItem(clickDoc, (text) => text === translate('editor.viewer'), { menu: anchors[0], isAlive: () => editorEntriesGuard.isAlive() })
          },
          style: {
            display: 'block',
            width: '100%',
            textAlign: 'left',
            padding: '6px 10px',
            border: 0,
            background: 'transparent',
            color: 'var(--dsw-alias-label-primary)',
            font: 'inherit',
            fontSize: '12px',
            lineHeight: '18px',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          },
        }, translate('editor.viewer'))
      }

      /**
       * 「编辑」档位的正文：等宽 textarea + 保存/重载/撤销 + 冲突横幅与内联确认。
       *
       * 交互基线（v1.6 审查后）：保存期间允许继续输入，响应只确认提交内容；冲突覆盖取
       * 编辑器当前草稿；离开/重读/撤销遇未保存内容先内联确认。首版刻意不做语法高亮、
       * 多光标与查找替换——插件半没有打包器，借不到编辑器组件。
       */
      function FileEditorBody(props) {
        const translate = useTranslation()
        const address = typeof props?.resourceAddress === 'string' ? props.resourceAddress : ''
        const wrap = props?.wrap !== false
        const officialContent = props?.content
        const [doc, setDoc] = React.useState({ phase: 'loading', text: '', version: '', path: '', bytes: 0, error: '' })
        const [draft, setDraft] = React.useState(null)
        const [busy, setBusy] = React.useState(false)
        const [notice, setNotice] = React.useState('')
        const [conflict, setConflict] = React.useState(null)
        const [undo, setUndo] = React.useState(null)
        const [confirm, setConfirm] = React.useState(null)
        // 请求代次：切文件 / 重新加载 / 保存都会作废在途响应，避免过期结果覆盖新状态。
        const requestRef = React.useRef(0)
        const contentRef = React.useRef(officialContent)
        // 延迟 RPC 回调必须对齐「最新本地状态」而不是发起请求时的快照：保存期间允许继续
        // 输入，响应只能确认提交的内容，绝不能清掉更晚的草稿。以下 ref 经包装 setter 同步。
        const docRef = React.useRef(doc)
        const draftRef = React.useRef(null)
        const busyRef = React.useRef(false)
        const undoRef = React.useRef(null)
        const rootRef = React.useRef(null)
        const textareaRef = React.useRef(null)
        // 已经处理过的导航（revision + 行）：同一 revision 只滚一次，保存/静默重读的
        // 重渲染不再把用户从当前阅读位置拽走。
        const navigatedRef = React.useRef({ revision: undefined, line: null })
        const setDocValue = (value) => { docRef.current = value; setDoc(value) }
        const setDraftValue = (value) => { draftRef.current = value; setDraft(value) }
        const setBusyValue = (value) => { busyRef.current = value; setBusy(value) }
        const setUndoValue = (value) => { undoRef.current = value; setUndo(value) }
        const beginRequest = () => { requestRef.current += 1; return requestRef.current }
        const isCurrent = (id) => requestRef.current === id

        // 行号只来自本标签页的公开导航参数（useTabInfo().tab.navigation）：
        // 用户从对话里的 `path:12` / `#L12` 链接或右键「在侧栏打开」带行打开文件后，
        // 切到「编辑」档位时沿用同一行。取不到（老外壳/无行/非法行）就没有行可跳。
        // 绝不读 CodeMirror 私有实例，也不按 scrollTop 反推当前位置。
        const tabInfo = (() => {
          if (props === null || props === undefined || typeof props.useTabInfo !== 'function') return undefined
          try { return props.useTabInfo() } catch (_) { return undefined }
        })()
        const navigation = tabInfo?.tab?.navigation
        const navigationParams = navigation?.params
        const rawLine = navigationParams !== null && typeof navigationParams === 'object' && Object.hasOwn(navigationParams, 'line')
          ? navigationParams.line
          : undefined
        const lineTarget = Number.isSafeInteger(rawLine) && rawLine >= 1 ? rawLine : null
        const lineRevision = navigation?.revision

        const load = () => {
          // 写盘在途时禁止重读：重读会作废在途保存回调，磁盘结果与界面从此对不上。
          if (busyRef.current === true) return
          const id = beginRequest()
          setDocValue({ phase: 'loading', text: '', version: '', path: '', bytes: 0, error: '' })
          setDraftValue(null)
          setConflict(null)
          setUndoValue(null)
          setNotice('')
          setBusyValue(false)
          rpcCall('file-read', { address }).then((result) => {
            if (!isCurrent(id)) return
            if (!result || result.ok !== true) {
              setDocValue({ phase: 'error', text: '', version: '', path: '', bytes: 0, error: typeof result?.error === 'string' ? result.error : 'internal' })
              return
            }
            const value = result.value || {}
            setDocValue({
              phase: 'ready',
              text: typeof value.text === 'string' ? value.text : '',
              version: typeof value.version === 'string' ? value.version : '',
              path: typeof value.path === 'string' ? value.path : '',
              bytes: Number.isFinite(value.bytes) ? value.bytes : 0,
              error: '',
            })
          }).catch(() => {
            if (!isCurrent(id)) return
            setDocValue({ phase: 'error', text: '', version: '', path: '', bytes: 0, error: 'internal' })
          })
        }

        /**
         * 写盘。kind：'save' 用户保存 / 冲突覆盖；'undo' 撤销本次保存（不产生新的撤销项）。
         *
         * 响应只确认 submittedText 这份提交内容：发起请求之后用户继续输入的草稿（draftRef）
         * 与提交内容不同时原样保留为「未保存」，绝不覆盖、不误报已保存。
         */
        const write = (submittedText, version, options = {}) => {
          const kind = options?.kind === 'undo' ? 'undo' : 'save'
          if (busyRef.current === true) return
          if (typeof submittedText !== 'string') return
          const id = beginRequest()
          setBusyValue(true)
          setNotice('')
          rpcCall('file-write', { address, text: submittedText, version, force: options?.force === true }).then((result) => {
            if (!isCurrent(id)) return
            setBusyValue(false)
            if (!result || result.ok !== true) {
              const errorCode = typeof result?.error === 'string' ? result.error : 'internal'
              // 版本冲突不是错误而是待用户裁决的状态：进横幅，不写顶部错误行。
              // 撤销保存遇到冲突绝不提供无条件覆盖——那会把更老的回滚内容压过磁盘新改动。
              if (errorCode === 'file-stale') {
                setConflict({ kind })
                return
              }
              setNotice(errorCode)
              return
            }
            const value = result.value || {}
            const newVersion = typeof value.version === 'string' && value.version !== '' ? value.version : (typeof version === 'string' ? version : '')
            const previous = docRef.current
            setDocValue({
              phase: 'ready',
              text: submittedText,
              version: newVersion,
              path: typeof value.path === 'string' && value.path !== '' ? value.path : previous.path,
              bytes: Number.isFinite(value.bytes) ? value.bytes : previous.bytes,
              error: '',
            })
            // 先记录后变更：宿主回传 before 即回滚状态；撤销本身不再挂新的撤销项（不做「撤销的撤销」）。
            if (kind === 'undo') {
              setUndoValue(null)
            } else {
              setUndoValue(typeof value.before === 'string' ? { text: value.before, version: newVersion } : null)
            }
            // 保存期间继续输入：草稿保留为未保存，只有内容与提交一致时才清空并报已保存。
            const latestDraft = draftRef.current
            if (latestDraft !== null && latestDraft !== submittedText) {
              setConflict(null)
              return
            }
            setDraftValue(null)
            setConflict(null)
            setNotice('saved')
            // 「保存并返回」：本次提交就是用户最终内容时才真正返回；期间又输入了则留在编辑器。
            if (options?.leaveAfter === 'preview') selectPreview()
          }).catch(() => {
            if (!isCurrent(id)) return
            setBusyValue(false)
            setNotice('internal')
          })
        }

        // 挂载 / 换文件：首次读取。地址变化必须重读，否则会拿旧文件的版本去写新文件。
        React.useEffect(() => {
          contentRef.current = officialContent
          load()
          return () => { requestRef.current += 1 }
        }, [address])

        // 官方工具栏的「重新加载」会换掉 content 引用：草稿与磁盘基线一致（或没有草稿）时
        // 静默跟随重读；有实际差异时不打扰用户（此时版本已过期，保存会走 file-stale 冲突
        // 横幅，由用户裁决）。写盘在途时同样不跟随，避免作废在途保存。
        React.useEffect(() => {
          if (contentRef.current === officialContent) return
          contentRef.current = officialContent
          if (busyRef.current === true) return
          const latestDraft = draftRef.current
          if (latestDraft !== null && latestDraft !== docRef.current.text) return
          load()
        }, [officialContent])

        // 行定位：正文就绪后把目标行滚进视野。只滚不读——不重发 file-read、不动草稿、
        // 不换 key 重挂；有未保存草稿时同样只滚（行号是同一份文档的坐标）。
        React.useEffect(() => {
          if (lineTarget === null) return
          if (doc.phase !== 'ready') return
          const seen = navigatedRef.current
          if (seen.revision === lineRevision && seen.line === lineTarget) return
          const latestDraft = draftRef.current
          const text = latestDraft !== null ? latestDraft : docRef.current.text
          const scrolled = scrollEditorToLine(textareaRef.current, { line: lineTarget, text, wrap })
          if (scrolled === null) return
          navigatedRef.current = { revision: lineRevision, line: lineTarget }
        }, [lineTarget, lineRevision, doc.phase])

        const dirty = draft !== null && draft !== doc.text
        const code = doc.phase === 'error' ? doc.error : ''
        // 状态优先级：保存中 > 有未保存内容 > 刚保存完成。保存期间的新输入永远压过「已保存」。
        const statusText = busy === true ? translate('editor.saving') : dirty === true ? translate('editor.unsaved') : notice === 'saved' ? translate('editor.saved') : ''
        const statusColor = busy === true ? 'var(--dsw-alias-label-secondary)' : dirty === true ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-label-secondary)'
        const buttonStyle = (variant) => ({
          minHeight: '26px',
          padding: '2px 9px',
          fontSize: '12px',
          borderRadius: 'var(--dsh-svc-radius-control, 6px)',
          border: '1px solid ' + (variant === 'primary' ? 'var(--dsh-svc-brand)' : 'var(--dsw-alias-border-l2)'),
          background: variant === 'primary' ? 'var(--dsh-svc-brand)' : 'transparent',
          color: variant === 'primary' ? 'var(--dsh-svc-brand-text)' : 'var(--dsw-alias-label-primary)',
          cursor: 'pointer',
        })
        const action = (testid, labelKey, onClick, variant, disabled) => React.createElement('button', {
          type: 'button',
          'data-testid': testid,
          disabled: disabled === true,
          onClick,
          style: Object.assign(buttonStyle(variant), disabled === true ? { opacity: 0.5, cursor: 'default' } : {}),
        }, translate(labelKey))

        // ── 离开保护与档位切换：全部经所属 pane 的下拉，定位失败宁可不动作 ─────────
        const selectPreview = () => {
          const menu = findViewerMenuForNode(rootRef.current)
          if (menu === null || menu === undefined) return false
          return selectViewerItem(docOrNull(), (text) => text !== translate('editor.viewer'), { menu, isAlive: () => editorEntriesGuard.isAlive() })
        }
        const cancelConfirm = () => {
          setConfirm(null)
          try { textareaRef.current?.focus?.() } catch (_) {}
        }
        const requestPreview = () => {
          if (busyRef.current === true) return
          if (dirty === true) { setConfirm('preview'); return }
          selectPreview()
        }
        const requestReload = () => {
          if (busyRef.current === true) return
          if (dirty === true) { setConfirm('reload'); return }
          load()
        }
        const requestUndo = () => {
          if (busyRef.current === true || undo === null) return
          setConfirm('undo')
        }
        const confirmUndo = () => {
          const target = undoRef.current
          setConfirm(null)
          if (target === null || target === undefined) return
          // 撤销会把磁盘恢复为保存前内容，确认面板已说明未保存修改会丢弃。
          setDraftValue(null)
          write(target.text, target.version, { kind: 'undo' })
        }

        const header = React.createElement('div', {
          style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', padding: '6px 10px', borderBottom: '1px solid var(--dsw-alias-border-l1)', fontSize: '12px' },
        },
        React.createElement('span', {
          'data-testid': 'file-editor-path',
          title: doc.path !== '' ? doc.path : address,
          style: { flex: '1 1 90px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--ds-font-family-code, monospace)', color: 'var(--dsw-alias-label-secondary)' },
        }, doc.path !== '' ? doc.path : address),
        statusText !== '' ? React.createElement('span', {
          'data-testid': 'file-editor-status',
          role: 'status',
          'aria-live': 'polite',
          style: { flex: 'none', fontWeight: 600, color: statusColor },
        }, statusText) : null,
        React.createElement('span', { style: { display: 'flex', gap: '6px', marginLeft: 'auto', flex: 'none' } },
          // 返回官方默认渲染器（本 pane 下拉里第一个非本插件的档位）：编辑模式不是单向门。
          action('file-editor-preview', 'editor.preview', () => requestPreview(), 'ghost', busy),
          // 「撤销保存」常驻（只要还有回滚状态）：先确认再写，撤销不做二次撤销。
          undo !== null ? action('file-editor-undo', 'editor.undo', () => requestUndo(), 'ghost', busy) : null,
          action('file-editor-reload', 'editor.reload', () => requestReload(), 'ghost', busy),
          action('file-editor-save', 'editor.save', () => write(draftRef.current ?? doc.text, doc.version, { kind: 'save' }), 'primary', busy || !dirty)))

        // 保存版本冲突：重新加载（丢弃）或用编辑器**当前**内容覆盖——横幅出现后用户继续
        // 修改的内容也算数，覆盖永远取最新草稿而不是被拒绝时的快照。
        const saveConflictBanner = conflict !== null && conflict.kind === 'save' ? React.createElement('div', {
          'data-testid': 'file-editor-conflict',
          style: { margin: '8px 10px 0', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-state-warn-primary)', background: 'var(--dsh-svc-raised-bg, transparent)', fontSize: '12px', lineHeight: 1.6 },
        },
        React.createElement('div', { style: { fontWeight: 700, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('editor.conflict.title')),
        React.createElement('p', { style: { margin: '4px 0 8px', color: 'var(--dsw-alias-label-secondary)' } }, translate('editor.conflict.body')),
        React.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          action('file-editor-conflict-reload', 'editor.conflict.reload', () => load(), 'ghost', busy),
          action('file-editor-conflict-overwrite', 'editor.conflict.overwrite', () => write(draftRef.current ?? doc.text, doc.version, { kind: 'save', force: true }), 'primary', busy))) : null

        // 撤销保存遇到冲突：磁盘在保存后又变了，回滚内容不能无条件压上去——只给重载/关闭。
        const undoConflictBanner = conflict !== null && conflict.kind === 'undo' ? React.createElement('div', {
          'data-testid': 'file-editor-undo-conflict',
          style: { margin: '8px 10px 0', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-state-warn-primary)', background: 'var(--dsh-svc-raised-bg, transparent)', fontSize: '12px', lineHeight: 1.6 },
        },
        React.createElement('div', { style: { fontWeight: 700, color: 'var(--dsw-alias-state-warn-primary)' } }, translate('editor.undoConflict.title')),
        React.createElement('p', { style: { margin: '4px 0 8px', color: 'var(--dsw-alias-label-secondary)' } }, translate('editor.undoConflict.body')),
        React.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          action('file-editor-undo-conflict-reload', 'editor.conflict.reload', () => load(), 'ghost', busy),
          action('file-editor-undo-conflict-dismiss', 'editor.undoConflict.dismiss', () => setConflict(null), 'ghost', false))) : null

        // 未保存离开 / 撤销的内联确认面板：取消回到编辑（焦点回 textarea），主操作按意图执行。
        const confirmTitles = { preview: 'editor.confirm.previewTitle', reload: 'editor.confirm.reloadTitle', undo: 'editor.confirm.undoTitle' }
        const confirmBodies = { preview: 'editor.confirm.previewBody', reload: 'editor.confirm.reloadBody', undo: 'editor.confirm.undoBody' }
        const confirmPanel = confirm === null ? null : React.createElement('div', {
          'data-testid': 'file-editor-confirm',
          role: 'alertdialog',
          'aria-label': translate(confirmTitles[confirm] ?? 'editor.confirm.previewTitle'),
          style: { margin: '8px 10px 0', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsh-svc-raised-bg, transparent)', fontSize: '12px', lineHeight: 1.6 },
        },
        React.createElement('div', { style: { fontWeight: 700 } }, translate(confirmTitles[confirm] ?? 'editor.confirm.previewTitle')),
        React.createElement('p', { style: { margin: '4px 0 8px', color: 'var(--dsw-alias-label-secondary)' } }, translate(confirmBodies[confirm] ?? 'editor.confirm.previewBody')),
        React.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
          confirm === 'preview' ? action('file-editor-confirm-save', 'editor.confirm.saveBack', () => { setConfirm(null); write(draftRef.current ?? doc.text, doc.version, { kind: 'save', leaveAfter: 'preview' }) }, 'primary', busy) : null,
          confirm === 'undo' ? action('file-editor-confirm-save', 'editor.undo', () => confirmUndo(), 'primary', busy) : null,
          confirm === 'reload' ? action('file-editor-confirm-discard', 'editor.confirm.reloadGo', () => { setConfirm(null); load() }, 'primary', busy) : null,
          confirm === 'preview' ? action('file-editor-confirm-discard', 'editor.confirm.discardBack', () => { setConfirm(null); selectPreview() }, 'ghost', false) : null,
          action('file-editor-confirm-cancel', 'editor.confirm.cancel', () => cancelConfirm(), 'ghost', false)))

        const noticeLine = notice === '' || notice === 'saved' ? null : React.createElement('p', {
          'data-testid': 'file-editor-notice',
          style: { margin: '8px 10px 0', fontSize: '12px', color: 'var(--dsw-alias-state-error-primary)' },
        }, fileEditorErrorText(translate, notice))

        const body = doc.phase === 'loading'
          ? React.createElement('p', { 'data-testid': 'file-editor-loading', style: { margin: '12px 10px', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary)' } }, translate('editor.loading'))
          : doc.phase === 'error'
            ? React.createElement('div', { 'data-testid': 'file-editor-error', style: { margin: '12px 10px', fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)' } },
              React.createElement('p', { style: { margin: '0 0 8px' } }, fileEditorErrorText(translate, code)),
              action('file-editor-retry', 'editor.retry', () => load(), 'ghost', false))
            : React.createElement('textarea', {
              'data-testid': 'file-editor-textarea',
              ref: textareaRef,
              'aria-label': translate('editor.viewer'),
              value: draft !== null ? draft : doc.text,
              spellCheck: false,
              onChange: (event) => setDraftValue(typeof event?.target?.value === 'string' ? event.target.value : ''),
              onKeyDown: (event) => {
                if ((event?.ctrlKey === true || event?.metaKey === true) && (event?.key === 's' || event?.key === 'S')) {
                  event.preventDefault()
                  if (busyRef.current !== true && dirty) write(draftRef.current ?? doc.text, doc.version, { kind: 'save' })
                }
              },
              style: {
                flex: '1 1 auto',
                minHeight: '160px',
                margin: 0,
                padding: '8px 10px',
                border: 0,
                outline: 'none',
                resize: 'none',
                background: 'transparent',
                color: 'var(--dsw-alias-label-primary)',
                fontFamily: 'var(--ds-font-family-code, monospace)',
                fontSize: '12px',
                lineHeight: 1.6,
                tabSize: 2,
                whiteSpace: wrap ? 'pre-wrap' : 'pre',
                overflow: 'auto',
                overflowWrap: wrap ? 'anywhere' : 'normal',
              },
            })

        return React.createElement('div', {
          'data-dshsvc-editor': '',
          ref: rootRef,
          style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, color: 'var(--dsw-alias-label-primary)' },
        },
        header,
        confirmPanel,
        saveConflictBanner,
        undoConflictBanner,
        noticeLine,
        body,
        React.createElement('div', {
          style: { flex: 'none', padding: '4px 10px 6px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary)' },
        }, translate('editor.keyHint')))
      }

      // 注册 = 元数据（下拉里的档位）+ keyed body（正文）。两段都属于本 effect，
      // 开关关闭或插件卸载时一起消失；documentPreviews 服务缺失（旧宿主 / 官方预览未挂载）
      // 时整块静默跳过，不注册 body、不报错。
      const setupFileEditor = () => {
        if (!featureEnabled('fileEditor')) return undefined
        const disposers = []
        const previewsOf = (scope) => {
          if (scope !== undefined && scope !== null && scope.documentPreviews !== undefined) return scope.documentPreviews
          try { return typeof ctx.get === 'function' ? ctx.get('documentPreviews') : undefined } catch (_) { return undefined }
        }
        const registerPreviews = (previews) => {
          if (previews === undefined || previews === null || typeof previews.register !== 'function') return
          // 真机实测：ctx.inject(deps, cb) **不接管** cb 的返回值（只有 slots.inject 接管），
          // 所以元数据 disposer 必须自己记账——否则重建时会撞「duplicate implementation」抛错，
          // 整块引擎（含头部按钮与正文）从此不再注册。
          let disposeRegistration = null
          try {
            disposeRegistration = previews.register({
              id: FILE_EDITOR_ID,
              extensions: FILE_EDITOR_EXTENSIONS,
              priority: 'builtin',
              title: () => t('editor.viewer'),
              loading: 'text-pages',
              wrap: true,
            })
          } catch (_) {
            return
          }
          disposers.push(disposeRegistration)
          // 档位注册成功才挂 body 与头部按钮：没有档位可选的正文/按钮都是死代码。
          disposers.push(ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
            name: 'sidebar.right.tab.document',
            key: FILE_EDITOR_ID,
            locale: NS,
          }, FileEditorBody)))
          // 标签 ⋯ 菜单项（官方座，零 DOM）：档位注册成功就一起挂上。
          disposers.push(ctx.slots.inject('sidebar.right.tab.menu.item', () => ctx.slots.register({
            name: 'sidebar.right.tab.menu.item',
            id: 'dsh-service-editor',
            order: 40,
          }, (props) => React.createElement(FileEditorMenuItem, props))))
          disposers.push(startEditorEntries())
        }
        if (typeof ctx.inject === 'function') {
          disposers.push(ctx.inject(['documentPreviews'], (scope) => { registerPreviews(previewsOf(scope)) }))
        } else {
          registerPreviews(previewsOf(undefined))
        }
        return () => { for (const dispose of disposers) { try { dispose() } catch (_) {} } }
      }
      ctx.effect(() => {
        // 只在 fileEditor 开关值真正变化时才重挂：无关功能开关更新也会触发 featureScope
        // 订阅，若不判值就整块卸载重挂，会把用户正开着的编辑器（连同未保存草稿）一起掀掉。
        let lastEnabled = featureEnabled('fileEditor')
        let teardown = lastEnabled === true ? setupFileEditor() : undefined
        const unsubscribe = featureScope.subscribe(() => {
          const enabled = featureEnabled('fileEditor')
          if (enabled === lastEnabled) return
          lastEnabled = enabled
          if (typeof teardown === 'function') teardown()
          teardown = enabled === true ? setupFileEditor() : undefined
        })
        return () => {
          unsubscribe()
          if (typeof teardown === 'function') teardown()
        }
      }, 'dsh-service file editor')

      // 移动端适配引擎（v0.30）与会话导航适配层已整段抽至 src/client/mobile.js 与
      // src/client/conversation-nav.js（工厂作用域分片，清单见 scripts/client-source.mjs）；
      // 调用点 createMobileAdaptation({ ... }) 在本文件下方。

      /**
       * 全平台「跳上一条用户回复」引擎：
       * 在官方「回到底部」按钮（to-bottom 槽位，哈希后缀 _toBottomSlot 匹配，
       * rc.2 Md3f7G_ / 0.1.2-alpha.2 EvIC1a_）内注入
       * 同款圆形上箭头按钮（absolute bottom:42px → 稳居官方按钮上方 8px），
       * 随该按钮成组显隐（离开底部才渲染）、跟随 composer 高度偏移。
       * 点击按官方 data-chat-flow-kind="user" 行定位上一条用户回复（流程坐标
       * flowTop = rect.top - scrollport.rect.top，与官方 pagingAnchor 同系），
       * 逐击向上步进；程序化滚动天然受沉浸引擎 800ms 手势窗口免疫。
       * 0.1.2-alpha.2 官方自带回合导航条（TurnNavigator rail，桌面宽窗可见）：
       * 它是回合级跳转，本按钮是「上一条用户回复」逐条步进——语义位置都不同，
       * 历来共存；曾试过「rail 可见即让位」，用户实测否决后回退共存。
       * 与 mobileAdaptation 无关：不依赖 matchMedia、不引用 any 移动属性。
       * v0.36.4 三处真机反馈修正：
       *  ① 图标严格克隆官方按钮内 svg（旋转 180°），不再手绘近似；
       *  ② 桌面 right 对齐实测「slot 右缘 − 官方按钮右缘」（slot 的 padding-right
       *     会把 absolute right:0 推到内容区之外，桌面差一整个侧清理）；
       *  ③ 目标不存在时自动点击「加载更早」（older 分页按钮）并短窗重试，
       *     直到新历史里找到目标或按钮消失/重试耗尽。
       * v0.36.6 iPhone 白屏修复：跳转一律瞬时 scrollTop 直接赋值，绝不
       *   scrollTo({behavior:'smooth'})——真机排查（2026-08-27）：iOS WebKit 上
       *   smooth 滚动 + sticky composer/transform 变换层会让合成层不重绘（点按
       *   上箭头 → 视口白屏，再触发一次滚动才恢复）；Android/桌面 Blink 均无此
       *   问题，官方全应用滚动也从来只用瞬时赋值。别把动画加回来。
       */
      const createUserJump = (labelOf) => {
        const state = { observer: null, btn: null, styleTag: null, retryTimer: null, retryLeft: 0, scrollHandler: null, rafId: null, slotRO: null }
        const nav = createConversationNav()
        const cancelRetryTimer = () => {
          if (state.retryTimer === null) return
          try { state.retryTimer() } catch (_) {}
          state.retryTimer = null
        }
        const UP_SVG_FALLBACK =
          '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">' +
          '<path d="M7 10.5V3.5M3.5 7 7 3.5 10.5 7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'

        /**
         * 按钮显隐（v0.36.5 用户点名：达到最顶部后隐藏）：
         * 还有「可跳的上一条」（flowTop<4 的 user 行）或还有官方「加载更早」
         * （点了能加载出更早目标）→ 显示；两者皆无（真正到顶且历史已加载完）→ 隐藏。
         * v1.1.1 曾加「官方回合导航条可见即让位」：实测被用户否决——官方 rail 是
         * 回合级跳转（≤900px 容器整条隐藏，移动端永远没有），上箭头是「上一条
         * 用户回复」逐条步进，语义与位置都不同，两代共存，显隐只由可达目标驱动。
         */
        const updateVisibility = () => {
          if (state.btn === null || !state.btn.isConnected) return
          try {
            const slot = nav.toBottomSlot()
            if (slot === null) return
            const scroll = nav.scrollportOf(slot)
            if (scroll === null || typeof scroll.querySelectorAll !== 'function') return
            let hasTarget = false
            for (const row of nav.userRows(scroll)) {
              if (nav.flowTopOf(scroll, row) < 4) { hasTarget = true; break }
            }
            const hasOlder = nav.loadOlderButton(scroll) !== null
            state.btn.style.display = hasTarget || hasOlder ? 'flex' : 'none'
            syncPosition()
          } catch (_) {}
        }

        /** 克隆官方回到底部按钮内的 svg 并旋转 180° → 图标与官方严格一致。 */
        const officialUpSvg = (slot) => {
          try {
            const source = nav.toBottomButton(slot)
            const svg = source !== null ? source.querySelector('svg') : null
            if (svg !== null && typeof svg.outerHTML === 'string') {
              return svg.outerHTML.replace(/<svg/i, '<svg style="transform:rotate(180deg)"')
            }
          } catch (_) {}
          return UP_SVG_FALLBACK
        }

        /** 实时重测右缘对齐（v1.1.1）：官方 WidthHandle 拖动会改 --dsh-chat-content-width
         *  → 槽位 padding-right 变化 → 官方按钮右移；absolute right 是挂载时量的一次性
         *  偏移，不会跟随。ResizeObserver 观察槽位 content-box（padding 变化即触发）
         *  重测「slot 右缘 − 官方按钮右缘」；滚动驱动的 updateVisibility 顺带再校一次。 */
        const syncPosition = () => {
          if (state.btn === null || !state.btn.isConnected) return
          try {
            const slot = nav.toBottomSlot()
            if (slot === null || typeof slot.querySelector !== 'function') return
            const official = nav.toBottomButton(slot)
            let rightGap = 0
            if (official !== null) {
              const slotRight = slot.getBoundingClientRect().right
              const officialRight = official.getBoundingClientRect().right
              rightGap = Math.max(0, Math.round(slotRight - officialRight))
            }
            const next = `${rightGap}px`
            if (state.btn.style.right !== next) state.btn.style.right = next
          } catch (_) {}
        }

        /** 槽位 content-box 尺寸变化的观察：只挂当前槽位，重建即重挂。 */
        const attachSlotRO = () => {
          if (typeof ResizeObserver !== 'function') return
          if (state.slotRO !== null) {
            try { state.slotRO.disconnect() } catch (_) {}
            state.slotRO = null
          }
          try {
            const slot = nav.toBottomSlot()
            if (slot === null) return
            const ro = new ResizeObserver(() => { syncPosition() })
            ro.observe(slot)
            state.slotRO = ro
          } catch (_) {
            state.slotRO = null
          }
        }

        const mount = () => {
          if (state.btn !== null && state.btn.isConnected) return
          try {
            const slot = nav.toBottomSlot()
            if (slot === null || typeof slot.appendChild !== 'function' || typeof slot.querySelector !== 'function') return
            const official = nav.toBottomButton(slot)
            const btn = document.createElement('button')
            btn.type = 'button'
            btn.setAttribute('data-dshsvc-user-jump', '')
            btn.setAttribute('aria-label', labelOf())
            // 桌面 slot 有 padding-right（内容区居中垫白）→ absolute right:0 会比
            // 官方按钮偏右一整个 padding；实测「slot 右缘 − 官方按钮右缘」对齐。
            // 拖动调宽后由 attachSlotRO → syncPosition 持续跟随官方按钮右缘。
            let rightGap = 0
            try {
              if (official !== null) {
                const slotRight = slot.getBoundingClientRect().right
                const officialRight = official.getBoundingClientRect().right
                rightGap = Math.max(0, Math.round(slotRight - officialRight))
              }
            } catch (_) {}
            Object.assign(btn.style, {
              position: 'absolute', right: `${rightGap}px`, bottom: '42px', zIndex: '1',
              width: '34px', height: '34px', padding: '0', cursor: 'pointer',
              border: '1px solid var(--dsw-alias-border-l2)',
              background: 'var(--dsw-alias-button-floating-fill)',
              color: 'var(--dsw-alias-label-primary)',
              boxShadow: 'var(--dsw-shadow-lv2)',
              ...fullRound('100px'), display: 'flex', alignItems: 'center',
              justifyContent: 'center', pointerEvents: 'auto',
            })
            btn.innerHTML = officialUpSvg(slot)
            btn.addEventListener('click', () => {
              const scroll = nav.scrollportOf(slot)
              if (scroll === null || typeof scroll.querySelectorAll !== 'function') return
              const baseScrollTop = Number(scroll.scrollTop) || 0
              // flowTop 与 scrollTop 不同系：flowTop 是相对滚动视口的坐标（0=视口顶，
              // 负=上方）。「上一条用户回复」= flowTop<4（已滚出视口顶之上）的最后一行；
              // 目标文档坐标 = scrollTop + flowTop − 顶部留白。
              const jumpOnce = () => {
                state.retryTimer = null
                // 官方 loadOlderAnchored 加载后会按锚点移动视口（常把视口拉去别处）——
                // 以点击时的基准视口为准即时拉回，避免跳转目标被劫持。
                const now = Number(scroll.scrollTop) || 0
                if (Math.abs(now - baseScrollTop) > 40) {
                  try { scroll.scrollTop = baseScrollTop } catch (_) {}
                }
                const rows = nav.userRows(scroll)
                let target = null
                for (let i = rows.length - 1; i >= 0; i -= 1) {
                  if (nav.flowTopOf(scroll, rows[i]) < 4) { target = rows[i]; break }
                }
                if (target !== null) {
                  const top = Math.max(0, baseScrollTop + nav.flowTopOf(scroll, target) - 12)
                  try { scroll.scrollTop = top } catch (_) {}
                  return
                }
                // 目标不在已加载历史里：官方「加载更早」分页按钮还在 → 持续加载直到
                // 目标出现或历史尽头（按钮消失）。每个 220ms 窗口都消耗一次配额，
                // disabled 只是不重复点击，绝不能因此把约 4.4s 上限变成无限等待。
                if (state.retryLeft <= 0) return
                state.retryLeft -= 1
                const older = nav.loadOlderButton(scroll)
                if (older === null) return // 历史已全部加载且无目标 → 停（按钮随显隐规则隐藏）
                if (older.disabled !== true) {
                  try { older.click() } catch (_) { /* 官方 loading 态下点击无害 */ }
                }
                state.retryTimer = serviceTimer.timeout(jumpOnce, 220)
              }
              cancelRetryTimer()
              state.retryLeft = 20 // 最多约 4.4s 的加载重试窗（多批分页），防无限加载
              jumpOnce()
            })
            slot.appendChild(btn)
            state.btn = btn
            attachSlotRO()
            updateVisibility()
          } catch (_) { /* 外壳结构变化期间探不到槽位时静默等待下轮 */ }
        }

        const start = () => {
          try {
            if (state.styleTag === null) {
              const tag = document.createElement('style')
              tag.dataset.plugin = '@gehennawu/dsh-service'
              tag.dataset.pluginCss = '@gehennawu/dsh-service/user-jump.css'
              tag.textContent =
                '[data-dshsvc-user-jump]:hover,[data-dshsvc-user-jump]:active{background:var(--dsw-alias-button-floating-hover)!important}'
              document.head.appendChild(tag)
              state.styleTag = tag
            }
          } catch (_) {}
          mount()
          if (state.observer !== null) return
          // 流式输出期间 documentElement 每批变更都会来这里：只置脏，按帧合并成一次
          // mount + 显隐测量，避免每个 token 都触发全量行扫描与强制布局。
          const scheduleSync = () => {
            if (typeof requestAnimationFrame !== 'function') { mount(); updateVisibility(); return }
            if (state.rafId !== null) return
            state.rafId = requestAnimationFrame(() => {
              state.rafId = null
              mount()
              updateVisibility()
            })
          }
          try {
            state.observer = new MutationObserver(scheduleSync)
            state.observer.observe(document.documentElement, { childList: true, subtree: true })
          } catch (_) {
            state.observer = null
          }
          if (state.scrollHandler === null) {
            try {
              state.scrollHandler = () => {
                if (typeof requestAnimationFrame === 'function') {
                  if (state.rafId !== null) return
                  state.rafId = requestAnimationFrame(() => { state.rafId = null; updateVisibility() })
                } else {
                  updateVisibility()
                }
              }
              document.documentElement.addEventListener('scroll', state.scrollHandler, true)
            } catch (_) {
              state.scrollHandler = null
            }
          }
        }

        const stop = () => {
          cancelRetryTimer()
          if (state.slotRO !== null) {
            try { state.slotRO.disconnect() } catch (_) {}
            state.slotRO = null
          }
          if (state.scrollHandler !== null) {
            try { document.documentElement.removeEventListener('scroll', state.scrollHandler, true) } catch (_) {}
            state.scrollHandler = null
          }
          if (state.rafId !== null) {
            try { cancelAnimationFrame(state.rafId) } catch (_) {}
            state.rafId = null
          }
          if (state.observer !== null) {
            try { state.observer.disconnect() } catch (_) {}
            state.observer = null
          }
          if (state.btn !== null) {
            try { state.btn.remove() } catch (_) {}
            state.btn = null
          }
          if (state.styleTag !== null) {
            try { state.styleTag.remove() } catch (_) {}
            state.styleTag = null
          }
        }

        return { start, stop }
      }

      const userJump = createUserJump(() => t('conversation.jump.previousReply'))
      ctx.effect(() => {
        userJump.start()
        return () => userJump.stop()
      }, 'dsh-service user reply jump')

      // ─── 模型厂家/渠道图标（v1.8 新增）：设计说明与引擎正文见 src/client/model-icons.js，调用点在下方 ───

      const modelIconEngine = createModelProviderIcons({ ctx, getModelDirectories })
      ctx.effect(() => {
        let subscribed = false
        const sync = () => {
          const enabled = featureEnabled('modelProviderIcons')
          if (enabled && !subscribed) {
            subscribed = true
            // stop() 把引擎标成 disposed 并断开观察者；重新打开必须复位该标记，
            // 否则热重开会「订阅挂上了、重算全被 disposed 早退挡掉」——表现为
            // 关闭后再打开，弹窗分组图标不再回来（真机实测）。
            modelIconEngine.revive()
            modelIconEngine.start()
          } else if (!enabled && subscribed) {
            subscribed = false
            modelIconEngine.stop()
          }
        }
        const unsubscribeFeatures = featureScope.subscribe(sync)
        sync()
        return () => {
          unsubscribeFeatures()
          if (subscribed) modelIconEngine.stop()
        }
      }, 'dsh-service model provider icons')

      const mobileEngine = createMobileAdaptation({ ctx, t, featureEnabled, createConversationNav })
      ctx.effect(() => {
        const unsubscribeFeatures = featureScope.subscribe(() => mobileEngine.evaluate())
        mobileEngine.evaluate()
        return () => {
          unsubscribeFeatures()
          mobileEngine.dispose()
        }
      }, 'dsh-service mobile adaptation')
    }

    exports.inject = inject
    exports.apply = apply
    // 子代理行纯逻辑出口：仅供自动化测试直达，运行时无消费者。
    exports.subagentLine = { aggregateSubagentRoutes, subagentRouteListText }
    // 特性设置门面的具名工厂：供单测在隔离 ctx 上直接覆盖三条能力探测分支。
    exports.featureSettings = { create: createFeatureSettings }
    // 图表浮层/热力日历/Git 活跃摘要的纯逻辑面：共享定位、行布局与连续天数计算，供测试直接取用。
    exports.chartTools = { chartTooltipPosition, chartTooltipViewport, chartTooltipHeader, chartTooltipRow, ChartTooltip, useChartTooltip, computeGitStreak }
    // 右栏文件编辑（v1.6/v1.6.1）：档位 id、可编辑后缀表与入口引擎的纯函数面，供测试与排障复用。
    exports.fileEditor = { id: FILE_EDITOR_ID, extensions: FILE_EDITOR_EXTENSION_TABLE, selectViewerItem, editorExtensionMatches, attr: EDITOR_ENTRY_ATTR, menuItemAttr: EDITOR_MENU_ITEM_ATTR }
    // v1.8 模型厂家/渠道图标：纯解析面 + 图标数据规模，供自动化测试与排障直视。
    exports.modelProviderIcons = {
      resolve: resolveModelIcon,
      dataUri: modelIconDataUri,
      attr: MODEL_ICON_ATTR,
      seatAttr: MODEL_ICON_SEAT_ATTR,
      // 触发钮锚点（桌面端修复）：绘制规则只认自有属性，由引擎按官方稳定锚点运行期打标。
      // officialIconVar 是官方那枚通用图标让位用的变量；slotKey 是 slot 宿主锚点。
      triggerAttr: MODEL_ICON_TRIGGER_ATTR,
      officialIconVar: MODEL_ICON_OFFICIAL_VAR,
      slotKey: MODEL_SLOT_KEY,
      ariaTriggerSelector: MODEL_TRIGGER_ARIA_SELECTOR,
      triggerLegacySelector: MODEL_TRIGGER_LEGACY_SELECTOR,
      // 分组标题锚点：≥0.2.0-rc.2 的稳定数据属性 + ≤0.2.0-rc.1 的旧类名哈希兜底。
      groupTitleSelector: MENU_GROUP_TITLE_SELECTOR,
      groupTitleLegacySelector: MENU_GROUP_TITLE_LEGACY_SELECTOR,
      sizeVar: MODEL_ICON_SIZE_VAR,
      basePx: MODEL_ICON_BASE_PX,
      // 模型选择弹窗分组标题（厂家/渠道商）前的同一枚图标：门属性 + 节点属性 + 基准尺寸。
      menuGroupAttr: MENU_GROUP_ATTR,
      menuGroupIconAttr: MENU_GROUP_ICON_ATTR,
      menuGroupPx: MENU_GROUP_ICON_PX,
      css: MODEL_ICON_CSS,
      slugs: Object.keys(MODEL_ICON_DATA),
      providerCount: Object.keys(MODEL_ICON_PROVIDERS).length,
      // 余额查询手动适配（识别兜底来源）：kind 取值器 + kind→slug 表，供测试与排障直视。
      quotaAdaptedKind: quotaAdaptedKindInStore,
      quotaKindSlugs: MODEL_ICON_QUOTA_KINDS,
      quotaStore,
    }
    return module.exports
  },
})
