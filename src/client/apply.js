    const heatColors = ['#eff2f5', '#cdf4d6', '#aceebb', '#4ac26b', '#2da44e'].map(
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

    // 桌面端（Electron 外壳）不能 spawn CLI：改走官方插件管理器自己的升级确认窗口。
    // 官方没有公开「打开更新」的导航入口，更新动作挂在它注册到 main 槽位（key=plugins）
    // 条目的 inject 面上；openUpdate 要求该包的版本列表已检查完成，否则静默不动。
    const PLUGIN_PACKAGE = '@gehennawu/dsh-service'
    const PLUGIN_MANAGER_MODULE = '@deepseek-ai/dsh-client-ui-plugin-manager'
    function officialUpdateFace(ctx) {
      try {
        const slots = ctx.get('slots')
        if (typeof slots?.entries !== 'function') return undefined
        const entry = slots.entries('main').find((item) => item?.options?.key === 'plugins'
          && (item.module === undefined || item.module === PLUGIN_MANAGER_MODULE)
          && typeof item.inject === 'function')
        if (!entry) return undefined
        const face = entry.inject()
        // 状态存储挂在面的 hooks 上（官方 index.ts 原样传递）；直接读 face.pluginManager 会得到 undefined。
        const store = face?.hooks?.pluginManager ?? face?.pluginManager
        if (typeof face?.openUpdate !== 'function' || typeof face?.ensureVersions !== 'function'
          || typeof face?.checkVersions !== 'function' || typeof store?.getSnapshot !== 'function' || typeof store?.subscribe !== 'function') return undefined
        return face
      } catch (_) {
        return undefined
      }
    }
    function desktopUpdateMode(ctx) {
      if (officialUpdateFace(ctx)) return 'dialog'
      return typeof ctx.get('pluginNavigation')?.openBundle === 'function' ? 'navigate' : 'guide'
    }
    // 与官方 updateCandidate 同口径：最新可安装、未弃用、非预发布的版本。
    function officialUpdateTarget(list) {
      if (list?.status !== 'listed' || !Array.isArray(list.versions)) return undefined
      return list.versions.find((version) => version?.bundle === true && version.incompatible === undefined
        && version.deprecated === undefined && !version.prerelease)?.version
    }
    function waitForVersionList(serviceTimer, store, packageName, timeoutMs) {
      return new Promise((resolve, reject) => {
        const settled = () => {
          const check = store.getSnapshot()?.versions?.[packageName]
          return check?.phase === 'done' ? check : undefined
        }
        const current = settled()
        if (current) { resolve(current); return }
        let unsubscribe = () => {}
        const finish = (settle, value) => { cancelTimer(); unsubscribe(); settle(value) }
        const cancelTimer = serviceTimer.timeout(() => finish(reject, new Error('version-check-timeout')), timeoutMs)
        unsubscribe = store.subscribe(() => {
          const check = settled()
          if (check) finish(resolve, check)
        }) ?? (() => {})
        const again = settled()
        if (again) finish(resolve, again)
      })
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
          '.dshsvc-switch-row{transition:background var(--dsh-svc-dur-fast) ease}',
          '.dshsvc-switch-row:hover{background:var(--dsw-alias-interactive-bg-hover)}',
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
          '[data-dshsvc-root] .dshsvc-rank-columns{display:grid;align-items:center;grid-template-columns:minmax(170px,2.4fr) minmax(0,1fr) minmax(0,.8fr) repeat(3,minmax(0,1fr)) repeat(2,minmax(0,.8fr));gap:10px;font-size:13px;text-align:end;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-rank-columns>span:first-child{text-align:start}',
          '[data-dshsvc-root] .dshsvc-rank-head{color:var(--dsh-svc-text-muted);padding:12px 2px;border-bottom:1px solid var(--dsh-svc-border)}',
          '[data-dshsvc-root] .dshsvc-rank-compact{display:none}',
          '@container dshsvc-ranking (max-width:799px){',
          '[data-dshsvc-root] .dshsvc-rank-columns{grid-template-columns:minmax(0,1fr) minmax(0,.65fr)}',
          '[data-dshsvc-root] .dshsvc-rank-columns>span:nth-child(n+3){display:none}',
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
          '[data-dshsvc-root] .dshsvc-token-format:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsh-svc-surface-bg))}',
          '@media (pointer:coarse){[data-dshsvc-root] .dshsvc-token-format{min-height:var(--dsh-svc-control-h,36px)}}',
          '[data-dshsvc-root] .dshsvc-usage-projects-row{display:flex;align-items:center;gap:8px;min-inline-size:0}',
          '[data-dshsvc-root] .dshsvc-usage-project-list{display:flex;flex-wrap:wrap;align-items:center;gap:4px 14px;flex:1 1 auto;min-inline-size:0}',
          '[data-dshsvc-root] .dshsvc-usage-project-tab{flex:none;white-space:nowrap;max-inline-size:220px;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box}',
          '[data-dshsvc-root] .dshsvc-usage-project-toggle{flex:none;align-self:flex-start;margin-block-start:6px;display:inline-flex;align-items:center;justify-content:center;padding:2px 8px;border-radius:999px;corner-shape:round;border:1px solid var(--dsw-alias-border-l1);background:var(--dsh-svc-raised-bg);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;font-weight:600;line-height:18px;font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap;box-sizing:border-box;transition:background var(--dsh-svc-dur-fast,120ms) ease,border-color var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] :is(.dshsvc-release-chip,.dshsvc-token-format,.dshsvc-usage-project-toggle){border-color:transparent}',
          '[data-dshsvc-root] .dshsvc-usage-project-toggle:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.10));color:var(--dsw-alias-label-primary)}',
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
          // 备份页按可用栏宽换行，设置和独立面板共用。
          '[data-dshsvc-root] .dshsvc-backup-page{container-name:dshsvc-backup;container-type:inline-size;min-inline-size:0;font-variant-numeric:tabular-nums}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-bottom:16px;border-bottom:1px solid var(--dsh-svc-border)}',
          '[data-dshsvc-root] .dshsvc-backup-summary,[data-dshsvc-root] .dshsvc-backup-options{display:flex;align-items:center;gap:4px 16px;flex-wrap:wrap;color:var(--dsw-alias-label-secondary);font-size:14px;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-backup-summary strong{font-size:clamp(18px,2cqi,22px);letter-spacing:-.02em;color:var(--dsh-svc-text);font-weight:650}',
          '[data-dshsvc-root] .dshsvc-backup-options{padding-block:8px;border-bottom:1px solid var(--dsh-svc-border);margin-bottom:16px}',
          '[data-dshsvc-root] .dshsvc-backup-options label{display:flex;align-items:center;gap:6px;min-height:44px;cursor:pointer;color:var(--dsh-svc-text)}',
          '[data-dshsvc-root] .dshsvc-backup-options input{accent-color:var(--dsh-svc-brand);margin:0}',
          '[data-dshsvc-root] .dshsvc-backup-options summary{cursor:pointer;line-height:44px;color:var(--dsh-svc-text)}',
          '[data-dshsvc-root] .dshsvc-backup-options details[open]{flex-basis:100%}',
          '[data-dshsvc-root] .dshsvc-backup-options details>div{max-width:65ch;line-height:1.65;margin-bottom:6px}',
          '[data-dshsvc-root] .dshsvc-backup-options button{margin-inline-start:auto;color:var(--dsh-svc-brand)}',
          '[data-dshsvc-root] .dshsvc-backup-page :is(.dshsvc-backup-toolbar-actions,.dshsvc-backup-options,.dshsvc-backup-row-actions)>:is(button,label){min-height:44px;height:auto;white-space:normal}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar-actions label:focus-within{outline:2px solid var(--dsh-svc-brand);outline-offset:2px}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar-actions{display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap}',
          '[data-dshsvc-root] .dshsvc-backup-progress-steps{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}',
          '[data-dshsvc-root] .dshsvc-backup-row-main{display:flex;justify-content:space-between;gap:12px;align-items:center}',
          '[data-dshsvc-root] .dshsvc-backup-row-info{display:flex;align-items:center;gap:10px;min-inline-size:0;flex:1 1 auto}',
          '[data-dshsvc-root] .dshsvc-backup-row-actions{display:flex;gap:6px;flex-shrink:0}',
          '@container dshsvc-backup (min-width:900px){[data-dshsvc-root] .dshsvc-backup-record{display:grid;grid-template-columns:minmax(0,1fr) minmax(355px,52%);gap:14px;align-items:center}[data-dshsvc-root] .dshsvc-backup-metadata{display:grid!important;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr) minmax(0,1fr);align-items:center;overflow-wrap:anywhere}[data-dshsvc-root] .dshsvc-backup-row-actions{min-width:215px;justify-content:flex-end}}',
          '[data-dshsvc-root] .dshsvc-backup-row-actions:empty{display:none}',
          '[data-dshsvc-root] .dshsvc-backup-meta-sep{display:inline}',
          '@container dshsvc-backup (min-width:900px){[data-dshsvc-root] .dshsvc-backup-meta-sep{display:none!important}}',
          '[data-dshsvc-root] .dshsvc-restart-region{container-type:inline-size;container-name:dshsvc-restart}',
          '@container dshsvc-restart (width < 718px){[data-dshsvc-root] .dshsvc-restart-check{border-inline-start:0!important;padding-inline-start:0!important;border-top:1px solid var(--dsh-svc-border);padding-top:14px}}',
          '[data-dshsvc-root] .dshsvc-backup-row-actions>button:not(:hover):not(:focus-visible){border-color:transparent;background:transparent}',
          '[data-dshsvc-root] .dshsvc-backup-preflight-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-top:8px}',
          '@container dshsvc-backup (max-width:767px){',
          '[data-dshsvc-root] .dshsvc-backup-options{display:grid;grid-template-columns:minmax(0,1fr);gap:0}',
          '[data-dshsvc-root] .dshsvc-backup-options button{margin-inline-start:0;justify-self:start}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar-actions{flex:1 1 100%;min-inline-size:0}',
          '[data-dshsvc-root] .dshsvc-backup-toolbar-actions>button,[data-dshsvc-root] .dshsvc-backup-toolbar-actions>label{flex:1 1 0;min-inline-size:0;min-height:44px !important;height:auto !important;justify-content:center}',
          '[data-dshsvc-root] .dshsvc-backup-progress-steps{grid-template-columns:repeat(2,minmax(0,1fr))}',
          '[data-dshsvc-root] .dshsvc-backup-row-main{flex-wrap:wrap;row-gap:8px}',
          '[data-dshsvc-root] .dshsvc-backup-row-info{flex:1 1 100%;align-items:flex-start}',
          '[data-dshsvc-root] .dshsvc-backup-row-actions{flex:1 1 100%;gap:8px}',
          '[data-dshsvc-root] .dshsvc-backup-row-actions>button{flex:1 1 0;min-inline-size:0;min-block-size:44px;justify-content:center}',
          '[data-dshsvc-root] .dshsvc-backup-preflight-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}',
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
          // 用组件挂接的 data-dshsvc-subagent-dock 替代 :has()，避免 dock 频繁变化触发祖先样式失效。
          '[data-dshsvc-subagent-dock]{flex-wrap:wrap;width:100%;row-gap:0}',
          // 累计行「独占一行」的 flex:0 0 100% 只在 0.1.6 的 dock 行形态下声明（后代选择
          // 器，穿透槽位 wrapper 的 display:contents 依然命中）；老宿主上这条 dock 行不存在，
          // 累计行回到列布局的内容高（单行），不再被撑成整座容器那么高。
          '[data-dshsvc-subagent-dock] [data-dsh-service-subagent-row],[class*="uV2eYG_dock"] [data-dsh-service-subagent-row]{flex:0 0 100%}',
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
          '[data-dshsvc-root] .dshsvc-overview-link{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:0;border-radius:8px;cursor:pointer;transition:background var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-overview-link:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.08));color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-overview-link:disabled{cursor:default;opacity:.55}',
          '[data-dshsvc-root] .dshsvc-alert-menu-wrap{position:relative;flex:none}',
          '[data-dshsvc-root] .dshsvc-alert-menu-trigger{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:16px;line-height:1;cursor:pointer;transition:background var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-alert-menu-trigger:hover,[data-dshsvc-root] .dshsvc-alert-menu-trigger:focus-visible,[data-dshsvc-root] .dshsvc-alert-menu-trigger[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.12));color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-alert-menu-popup{position:absolute;top:calc(100% + 6px);inset-inline-end:0;z-index:20;min-width:152px;padding:5px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,var(--dsh-svc-border));background:var(--dsw-alias-bg-overlay,var(--dsh-svc-raised-bg));box-shadow:0 8px 24px var(--dsw-alias-bg-mask-drop,rgba(0,0,0,0.24));display:flex;flex-direction:column;gap:2px}',
          '[data-dshsvc-root] .dshsvc-alert-menu-item{display:flex;align-items:center;width:100%;min-height:32px;padding:6px 10px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;font-weight:500;line-height:1.35;text-align:start;white-space:nowrap;cursor:pointer;transition:background var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-alert-menu-item:hover,[data-dshsvc-root] .dshsvc-alert-menu-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.12))}',
          '[data-dshsvc-root] .dshsvc-alert-menu-sep{height:1px;margin:3px 6px;background:var(--dsh-svc-border)}',
          '[data-dshsvc-root] .dshsvc-actions-popover{position:absolute;top:calc(100% + 6px);inset-inline-end:0;z-index:20;width:268px;max-width:min(280px,calc(100vw - 40px));max-height:360px;overflow-y:auto;padding:8px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,var(--dsh-svc-border));background:var(--dsw-alias-bg-overlay,var(--dsh-svc-raised-bg));box-shadow:0 8px 24px var(--dsw-alias-bg-mask-drop,rgba(0,0,0,0.24));display:flex;flex-direction:column;gap:6px}',
          '[data-dshsvc-root] .dshsvc-actions-pop-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 4px 6px;border-bottom:1px solid var(--dsh-svc-border)}',
          '[data-dshsvc-root] .dshsvc-actions-pop-section{font-size:11px;font-weight:600;color:var(--dsw-alias-label-tertiary);padding:2px 6px 0}',
          '[data-dshsvc-root] .dshsvc-actions-pop-row{display:flex;align-items:center;gap:4px;min-width:0}',
          '[data-dshsvc-root] .dshsvc-actions-pop-toggle{display:flex;align-items:center;gap:7px;flex:1 1 auto;min-width:0;min-height:30px;padding:4px 7px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;font-weight:500;line-height:1.3;text-align:start;cursor:pointer;transition:background var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-actions-pop-toggle:hover,[data-dshsvc-root] .dshsvc-actions-pop-toggle:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.12))}',
          '[data-dshsvc-root] .dshsvc-actions-pop-toggle[aria-checked="false"]{color:var(--dsw-alias-label-secondary)}',
          '[data-dshsvc-root] .dshsvc-overview-customize-btn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:550;padding:4px 9px;border-radius:7px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;white-space:nowrap;transition:background var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-overview-customize-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.10));color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-overview-customize-btn[aria-expanded="true"]{background:rgba(79,140,255,0.12);background:color-mix(in srgb,var(--dsh-svc-brand) 12%,transparent);color:var(--dsh-svc-brand)}',
          // 概览组件容器查询与移动端窄屏适配（不依赖移动手势开关，桌面窄弹窗与手机同样生效）。
          // 概览容器不声明 container-type：其内部有按视口坐标定位的 fixed 图表提示框，布局包含会改变
          // 它们的包含块。宽窄档位由 useElementWidth 实测后写入 data-tier（compact ≤440 / stack / dual ≥960 / wide ≥1120）。
          '[data-dshsvc-root] .dshsvc-overview-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;align-items:stretch}',
          '[data-dshsvc-root] .dshsvc-overview-cell{min-width:0;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-overview-cell>div:not(.dshsvc-overview-card-bar){padding:0!important;margin-bottom:0!important}.dshsvc-overview-cell [data-testid=overview-status]{margin-bottom:0!important}',
          '[data-dshsvc-root] .dshsvc-overview-cell{background:var(--dsh-svc-card-bg);border:1px solid var(--dsh-svc-border);border-color:color-mix(in srgb,var(--dsh-svc-border) 78%,transparent);border-radius:var(--dsh-svc-radius-card);padding:16px;--dsh-svc-surface-bg:var(--dsh-svc-raised-bg);transition:border-color var(--dsh-svc-dur-fast) ease}',
          '[data-dshsvc-root] .dshsvc-overview-cell:focus-within{border-color:var(--dsh-svc-border)}',
          '[data-dshsvc-root] .dshsvc-overview-loading{display:grid;gap:12px;font-size:12px;color:var(--dsw-alias-label-secondary)}',
          '[data-dshsvc-root] .dshsvc-overview-loading i{display:block;border-radius:5px;background:var(--dsw-alias-border-l1);background:color-mix(in srgb,currentColor 10%,transparent)}',
          '[data-dshsvc-root] .dshsvc-overview-loading .dshsvc-overview-kpis i{height:24px;width:68%}',
          '[data-dshsvc-root] .dshsvc-overview-loading-chart{display:flex;align-items:flex-end;gap:3%;height:104px}',
          '[data-dshsvc-root] .dshsvc-overview-loading-chart i{flex:1}',
          '[data-dshsvc-root] .dshsvc-overview-loading-rows{display:grid;gap:14px;padding-block:4px}',
          '[data-dshsvc-root] .dshsvc-overview-loading-rows i{height:9px}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-widget="status"]{padding:10px 16px}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-span="full"]{grid-column:1/-1}',
          // 依据卡片自身的可用宽度换行，不建立会改变固定定位提示框的容器查询上下文。
          '[data-dshsvc-root] .dshsvc-runtime{--rss-color:#117f71;font-variant-numeric:tabular-nums;font-size:12px;line-height:1.45}',
          '[data-dshsvc-root] .dshsvc-runtime-grid{color:var(--dsh-svc-text-muted)}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-widget="runtime"],[data-dshsvc-root] .dshsvc-overview-cell[data-widget="runtime"]>div:not(.dshsvc-overview-card-bar),[data-dshsvc-root] .dshsvc-runtime{display:flex;flex-direction:column;flex:1;min-width:0}',
          'body[data-ds-dark-theme] [data-dshsvc-root] .dshsvc-runtime{--rss-color:#60d6ba}',
          '[data-dshsvc-root] .dshsvc-runtime-head,[data-dshsvc-root] .dshsvc-runtime-row,[data-dshsvc-root] .dshsvc-runtime-stat-foot{display:flex;align-items:center;justify-content:space-between;gap:6px 12px;flex-wrap:wrap}',
          '[data-dshsvc-root] .dshsvc-runtime-head{justify-content:flex-start;gap:8px 16px}',
          '[data-dshsvc-root] .dshsvc-runtime-scope{display:inline-flex;order:2;margin-inline-start:auto;align-self:center;background:color-mix(in srgb,var(--dsh-svc-text) 6%,transparent);border-radius:9px;padding:3px;gap:2px}',
          '[data-dshsvc-root] .dshsvc-runtime-scope button{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:30px;margin:0;padding:0 11px;border:0;border-radius:6px;box-shadow:none;background:transparent;color:var(--dsh-svc-text-muted);font:inherit;font-size:13px;font-weight:500;line-height:1.25;white-space:nowrap;cursor:pointer}',
          '[data-dshsvc-root] .dshsvc-runtime-scope button:hover{color:var(--dsh-svc-text);background:color-mix(in srgb,var(--dsh-svc-text) 5%,transparent)}',
          '[data-dshsvc-root] .dshsvc-runtime-scope button[aria-pressed=true]{background:var(--dsh-svc-switch-active,#fff);color:var(--dsh-svc-text);box-shadow:0 1px 3px #0002,0 0 0 1px #00000008;font-weight:600}',
          'body[data-ds-dark-theme] [data-dshsvc-root] .dshsvc-runtime-scope{--dsh-svc-switch-active:#484e5a;background:#191b20}',
          '[data-dshsvc-root] .dshsvc-runtime-scope button:focus-visible{outline:2px solid var(--dsh-svc-info);outline-offset:1px}',
          '[data-dshsvc-root] [data-tier=compact] .dshsvc-runtime-scope button{padding-inline:9px;min-height:34px}',
          '[data-dshsvc-root] [data-tier=compact] .dshsvc-runtime-scope svg{display:none}',
          '[data-dshsvc-root] .dshsvc-runtime-footer,[data-dshsvc-root] .dshsvc-runtime-env-meta{display:flex;align-items:center;gap:6px 16px;flex-wrap:wrap;color:var(--dsh-svc-text-muted);font-size:12px;font-variant-numeric:tabular-nums}',
          '[data-dshsvc-root] .dshsvc-runtime-footer{justify-content:space-between;border-top:1px solid var(--dsh-svc-border);padding-top:13px}',
          '[data-dshsvc-root] .dshsvc-runtime-env-meta>span{display:inline-flex;align-items:center;gap:5px;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-runtime-env-meta svg{width:14px;height:14px;flex:none;color:var(--dsh-svc-text)}',
          '[data-dshsvc-root] .dshsvc-runtime-grid{display:flex;flex-wrap:wrap;align-items:stretch;gap:18px 28px;padding:20px 0;font-variant-numeric:tabular-nums}',
          '[data-dshsvc-root] .dshsvc-runtime-trends{flex:1.36 1 350px;min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:18px}',
          '[data-dshsvc-root] .dshsvc-runtime-readout{display:flex;flex-direction:column;gap:7px;justify-content:space-between}',
          '[data-dshsvc-root] .dshsvc-runtime-readout+.dshsvc-runtime-readout{border-top:1px solid var(--dsh-svc-border);padding-top:17px}',
          '[data-dshsvc-root] .dshsvc-runtime-plot{height:82px;display:flex;align-items:center}',
          '[data-dshsvc-root] .dshsvc-runtime-stat-foot{min-height:17px;font-size:11px;color:var(--dsh-svc-text-muted)}',
          '[data-dshsvc-root] .dshsvc-runtime-value{display:flex;align-items:baseline;gap:4px 10px;flex-wrap:wrap;font-size:13px;color:var(--dsh-svc-text-muted)}',
          '[data-dshsvc-root] .dshsvc-runtime-value strong{font-size:30px;line-height:1.15;letter-spacing:-.6px;color:var(--dsh-svc-text);font-weight:650;margin-inline-end:3px}',
          '[data-dshsvc-root] .dshsvc-runtime-note{font-size:12px;margin-inline-start:auto}',
          '[data-dshsvc-root] .dshsvc-runtime-list{flex:1 1 310px;min-width:0;display:flex;flex-direction:column;border-inline-start:1px solid var(--dsh-svc-border);padding-inline-start:26px}',
          '[data-dshsvc-root] .dshsvc-runtime-row{flex:1;padding:10px 0;min-height:46px;box-sizing:border-box}',
          '[data-dshsvc-root] .dshsvc-runtime-row+.dshsvc-runtime-row{border-top:1px solid var(--dsh-svc-border)}',
          '[data-dshsvc-root] .dshsvc-runtime-label{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--dsh-svc-text-muted)}',
          '[data-dshsvc-root] .dshsvc-runtime-readout>.dshsvc-runtime-label{color:var(--dsh-svc-text);font-weight:550;font-size:14px}',
          '[data-dshsvc-root] .dshsvc-runtime-reading{margin-inline-start:auto;text-align:end;display:flex;align-items:baseline;justify-content:flex-end;gap:2px 6px;flex-wrap:wrap;min-width:0;font-size:12px;color:var(--dsh-svc-text-muted)}',
          '[data-dshsvc-root] .dshsvc-runtime-primary{display:flex;align-items:baseline;justify-content:flex-end;gap:2px 5px;flex-wrap:wrap;font-size:15px;font-weight:600;color:var(--dsh-svc-text);line-height:1.35}',
          '[data-dshsvc-root] .dshsvc-runtime-grid{container:runtime-grid / inline-size}',
          '@container runtime-grid (max-width:730px){[data-dshsvc-root] .dshsvc-runtime-grid .dshsvc-runtime-list{flex-basis:100%;border:0;padding:0;border-top:1px solid var(--dsh-svc-border)}[data-dshsvc-root] .dshsvc-runtime-row{min-height:42px}}',
          '@container runtime-grid (min-width:540px) and (max-width:730px){[data-dshsvc-root] .dshsvc-runtime-grid .dshsvc-runtime-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:24px}[data-dshsvc-root] .dshsvc-runtime-list .dshsvc-runtime-row:nth-child(2){border:0}[data-dshsvc-root] .dshsvc-runtime-list :is([data-testid=overview-card-storage],[role=meter]){grid-column:1/-1}}',
          '[data-dshsvc-root] .dshsvc-runtime-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}',
          '[data-dshsvc-root] .dshsvc-quota-grid a[data-testid^="quota-usage-link-"]:not(:hover,:focus-visible){color:inherit;text-decoration:none}',
          '[data-dshsvc-root] .dshsvc-overview-actions{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));gap:8px}',
          '[data-dshsvc-root] .dshsvc-overview-actions button{display:flex;align-items:center;justify-content:flex-start;gap:8px;text-align:start;min-height:42px;white-space:normal}',
          '[data-dshsvc-root] .dshsvc-oq-list{display:grid;grid-template-columns:minmax(0,1fr)}',
          '[data-dshsvc-root] :is([data-tier="dual"],[data-tier="wide"]) .dshsvc-overview-cell[data-span="full"] .dshsvc-oq-list[data-cols="2"]{grid-template-columns:repeat(2,minmax(0,1fr));column-gap:28px}',
          '[data-dshsvc-root] .dshsvc-overview-quota-row{display:flex;align-items:center;gap:4px 14px;flex-wrap:wrap;padding:8px 0;border-top:1px solid var(--dsh-svc-border);font-size:13px;font-variant-numeric:tabular-nums}',
          '[data-dshsvc-root] .dshsvc-overview-quota-row:last-child,[data-dshsvc-root] :is([data-tier="dual"],[data-tier="wide"]) .dshsvc-overview-cell[data-span="full"] .dshsvc-oq-list[data-cols="2"] .dshsvc-overview-quota-row:nth-last-child(2):nth-child(odd){padding-bottom:0}',
          '[data-dshsvc-root] .dshsvc-oq-identity{display:flex;align-items:center;gap:8px;flex:1 1 130px;min-width:0;overflow-wrap:anywhere;line-height:1.3}',
          '[data-dshsvc-root] .dshsvc-oq-identity strong{font-size:14px;font-weight:600}',
          '[data-dshsvc-root] .dshsvc-oq-identity small{display:block;color:var(--dsh-svc-text-muted);font-size:12px;line-height:1.3}',
          '[data-dshsvc-root] .dshsvc-oq-windows{flex:0 1 320px;min-width:min(100%,230px);max-width:100%;margin-inline-start:auto;display:grid;gap:3px}',
          '[data-dshsvc-root] .dshsvc-oq-window{display:grid;grid-template-columns:minmax(0,1fr) minmax(42px,1.5fr) var(--oq-value-width);align-items:center;gap:8px;line-height:1.25}',
          '[data-dshsvc-root] .dshsvc-oq-window>span{color:var(--dsh-svc-text-muted);font-size:12px;overflow-wrap:anywhere;text-align:end;margin-inline-end:-4px}',
          '[data-dshsvc-root] .dshsvc-oq-window b{font-weight:550;text-align:end;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-oq-window[data-pair] b{display:flex;justify-content:space-between;align-items:baseline;gap:4px}',
          '[data-dshsvc-root] .dshsvc-oq-window[data-text] b{grid-column:2/-1}',
          '[data-dshsvc-root] .dshsvc-oq-window[data-text][data-pair] b{grid-column:2/-1;justify-self:end;min-width:var(--oq-value-width);max-width:100%}',
          '[data-dshsvc-root] .dshsvc-oq-window[data-text][data-pair] b>span{color:var(--dsh-svc-text-muted);font-size:12px}',
          '[data-dshsvc-root] [data-tier="dual"] .dshsvc-overview-grid{grid-template-columns:repeat(2,minmax(0,1fr))}',
          '[data-dshsvc-root] [data-tier="wide"] .dshsvc-overview-grid{grid-template-columns:repeat(6,minmax(0,1fr))}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-span="third"]{grid-column:span 2}',
          '[data-dshsvc-root] [data-tier="wide"] .dshsvc-overview-cell[data-span="half"]{grid-column:span 3}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-span="two-thirds"]{grid-column:span 4}',
          '[data-dshsvc-root] .dshsvc-quota-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,354px),1fr));gap:12px;align-items:stretch}',
          '[data-dshsvc-root] [data-quota-cols="1"] .dshsvc-quota-grid{grid-template-columns:minmax(0,1fr)}',
          '[data-dshsvc-root] [data-quota-cols="2"] .dshsvc-quota-grid{grid-template-columns:repeat(2,minmax(0,1fr))}',
          '[data-dshsvc-root] .dshsvc-quota-grid>[data-quota-card]{min-width:0;overflow-wrap:anywhere;--dsh-svc-raised-bg:var(--dsh-svc-card-bg)}',
          '[data-dshsvc-root] .dshsvc-quota-grid>[data-quota-card][data-span="full"]{grid-column:1/-1}',
          '[data-dshsvc-root] .dshsvc-quota-grid>[data-quota-expanded="true"]{grid-column:1/-1}',
          '[data-dshsvc-root] :is(.dshsvc-quota-windows,.dshsvc-quota-accounts,.dshsvc-quota-families){display:grid;grid-template-columns:minmax(0,1fr);gap:6px}',
          '[data-dshsvc-root] .dshsvc-quota-window{container:dshsvc-window / inline-size}',
          '[data-dshsvc-root] .dshsvc-quota-line{display:grid;grid-template-columns:min(31%,10em) minmax(0,1fr) fit-content(40%);align-items:baseline;gap:2px 8px;font-size:12.5px;line-height:17px;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-quota-reading{grid-column:-2;min-width:0;flex-wrap:wrap;justify-content:flex-end}',
          '[data-dshsvc-root] .dshsvc-quota-reading>[data-testid^="quota-card-stale-"]{order:-1}',
          '[data-dshsvc-root] .dshsvc-cpa-line{grid-template-columns:5em minmax(0,1fr) fit-content(40%)}',
          '[data-dshsvc-root] .dshsvc-cpa-line[data-model-label]{grid-template-columns:min(40%,14em) minmax(0,1fr) fit-content(36%)}',
          '[data-dshsvc-root] .dshsvc-cpa-account{grid-column:1/-1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}',
          '@container dshsvc-window (width < 460px){[data-dshsvc-root] .dshsvc-cpa-separator{display:none}}',
          '@container dshsvc-window (min-width:460px){[data-dshsvc-root] .dshsvc-cpa-line:not([data-model-label]){grid-template-columns:min(40%,16em) 5em minmax(0,1fr) fit-content(28%)}[data-dshsvc-root] .dshsvc-cpa-line:not([data-model-label]) .dshsvc-cpa-account{grid-column:1}}',
          '[data-dshsvc-root] .dshsvc-cpa-line[data-model-label] .dshsvc-cpa-separator{display:none}',
          '@container dshsvc-window (width < 340px){[data-dshsvc-root] .dshsvc-quota-line,[data-dshsvc-root] .dshsvc-cpa-line[data-model-label]{grid-template-columns:minmax(0,1fr) fit-content(60%)}[data-dshsvc-root] .dshsvc-quota-line>div{grid-column:1/-1;order:1}}',
          '[data-dshsvc-root] [data-quota-cols="1"] .dshsvc-overview-span-group{opacity:.72}',
          '[data-dshsvc-root] [data-arrange="true"] .dshsvc-quota-grid>[data-quota-card]{cursor:grab;user-select:none;transition:border-color 120ms ease,box-shadow 120ms ease,outline-color 120ms ease,opacity 120ms ease}',
          '[data-dshsvc-root] [data-arrange="true"] .dshsvc-quota-grid>[data-quota-card]:hover:not([data-dragging="true"]){outline:1.5px dashed var(--dsh-svc-brand);outline:1.5px dashed color-mix(in srgb,var(--dsh-svc-brand) 72%,transparent);outline-offset:2px}',
          '[data-dshsvc-root] .dshsvc-quota-grid>[data-quota-card][data-dragging="true"]{opacity:.72;border-color:var(--dsh-svc-brand);border-style:dashed;box-shadow:0 0 0 2px color-mix(in srgb,var(--dsh-svc-brand) 22%,transparent);cursor:grabbing}',
          '[data-dshsvc-root] .dshsvc-quota-grid>[data-quota-card][data-dragging="true"] .dshsvc-overview-card-bar,[data-dshsvc-root] .dshsvc-quota-grid>[data-quota-card][data-dragging="true"] .dshsvc-overview-card-grip{cursor:grabbing}',
          '[data-dshsvc-root] .dshsvc-quota-grid>[data-quota-card][data-drop-target="true"]{outline:2px solid var(--dsh-svc-brand);outline-offset:2px}',
          '[data-dshsvc-root] .dshsvc-quota-grid .dshsvc-quota-updated{display:block;order:1;margin-top:auto;padding-top:6px;border-top:1px solid var(--dsh-svc-border)}',
          '[data-dshsvc-root] .dshsvc-quota-grid [data-quota-card-menu]{min-width:32px!important;min-height:32px!important}',
          '[data-dshsvc-root] .dshsvc-overview-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}',
          '[data-dshsvc-root] .dshsvc-overview-trend-val span[title]{pointer-events:auto}',
          '[data-dshsvc-root] :is(time,[data-quota-card],[data-testid^="quota-reset-"],[data-testid^="usage-summary-"],[data-testid^="usage-model-row-"],[data-testid^="sessions-meta-"],.dshsvc-backup-row-info){font-variant-numeric:tabular-nums}',
          '[data-dshsvc-root] .dshsvc-number-hint{cursor:default;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}',
          '[data-dshsvc-root] a[href]:is(:hover,:focus-visible){color:var(--dsh-svc-brand);text-decoration:underline dotted;text-underline-offset:3px}',
          '[data-dshsvc-root] :is(a[href],[role=button],summary):focus-visible{outline:2px solid var(--dsh-svc-brand);outline-offset:2px}',
          '[data-dshsvc-root] .dshsvc-number-hint:hover{text-decoration:underline dotted;text-underline-offset:3px}',
          '[data-dshsvc-root] :is(.dshsvc-overview-link,.dshsvc-alert-menu-trigger,.dshsvc-refresh-btn)[title]{position:relative}',
          '[data-dshsvc-root] :is(.dshsvc-overview-link,.dshsvc-alert-menu-trigger,.dshsvc-refresh-btn):focus-visible{outline:2px solid var(--dsh-svc-brand);outline-offset:2px}',
          '[data-dshsvc-root] .dshsvc-overview-link{display:inline-flex;align-items:center;justify-content:center;flex:none;min-width:28px;min-height:28px}',
          '[data-dshsvc-root] .dshsvc-overview-link[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsh-svc-brand)}',
          '@media (pointer:coarse){[data-dshsvc-root] :is(.dshsvc-overview-link,.dshsvc-alert-menu-trigger){min-width:36px;min-height:36px}}',
          // 刷新入口（概览卡与额度卡共用）：15px 单色图标、桌面 28×28 / 粗指针 36×36，
          // 旋转/对勾/警示原位切换，宽度不随状态文本变化；键盘焦点可读完整提示。
          '[data-dshsvc-root] .dshsvc-refresh-btn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);padding:0;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;min-width:28px;min-height:28px;cursor:pointer;transition:background var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-refresh-btn:hover:not(:disabled):not([aria-disabled="true"]){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.08));color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-refresh-btn:disabled,[data-dshsvc-root] .dshsvc-refresh-btn[aria-disabled="true"]{cursor:default;opacity:.55}',
          '[data-dshsvc-root] .dshsvc-refresh-btn[data-refresh-phase="success"]{color:var(--dsw-alias-state-success-primary)}',
          '[data-dshsvc-root] .dshsvc-refresh-btn[data-refresh-phase="error"]{color:var(--dsw-alias-state-warn-primary)}',
          '[data-dshsvc-root] :is(.dshsvc-overview-link,.dshsvc-alert-menu-trigger,.dshsvc-refresh-btn)[title]:focus-visible:not([aria-expanded="true"])::after{content:attr(title);position:absolute;inset-inline-end:0;top:calc(100% + 5px);z-index:5;width:max-content;max-width:min(64vw,320px);padding:5px 9px;background:var(--dsh-svc-raised-bg);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;box-shadow:0 3px 10px rgba(0,0,0,.08);pointer-events:none;font-size:12px;font-weight:400;line-height:1.4;white-space:normal;overflow-wrap:anywhere;text-align:start}',
          '@media (pointer:coarse){[data-dshsvc-root] .dshsvc-refresh-btn{min-width:36px;min-height:36px}}',
          '@keyframes dshsvc-refresh-spin{to{transform:rotate(360deg)}}',
          '[data-dshsvc-root] .dshsvc-refresh-btn[data-refresh-busy="true"] svg{animation:dshsvc-refresh-spin 700ms linear infinite}',
          '@media (prefers-reduced-motion:reduce){[data-dshsvc-root] .dshsvc-refresh-btn[data-refresh-busy="true"] svg{animation:none}}',
          // 正常额度卡把更新时间收进刷新提示；触屏（没有 hover）仍能在卡内读到时间。
          // 失败/缓存行加 data-persistent="true"，桌面也保持可见。
          '[data-dshsvc-root] .dshsvc-quota-updated{display:none}',
          '[data-dshsvc-root] .dshsvc-quota-updated[data-persistent="true"]{display:inline}',
          '@media (pointer:coarse){[data-dshsvc-root] .dshsvc-quota-updated{display:inline}}',
          '[data-dshsvc-root] .dshsvc-overview-kpi-val{font-size:20px;font-weight:600;line-height:1.3;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-kpi-unit,[data-dshsvc-root] .dshsvc-kpi-date{font-size:12px;font-weight:450;color:var(--dsw-alias-label-secondary);white-space:nowrap}',
          '[data-dshsvc-root] .dshsvc-kpi-unit{margin-inline-start:2px}',
          '[data-dshsvc-root] .dshsvc-kpi-unknown{color:var(--dsw-alias-label-tertiary);font-weight:400}',
          '[data-dshsvc-root] .dshsvc-overview-trend-chart{display:flex;flex-direction:column;gap:6px;padding-top:2px}',
          '[data-dshsvc-root] .dshsvc-overview-trend-plot{position:relative;height:104px;margin-top:22px;border-bottom:1px solid var(--dsw-alias-border-l2)}',
          '[data-dshsvc-root] .dshsvc-overview-trend-bars{position:relative;display:grid;grid-template-columns:repeat(7,minmax(0,1fr));height:100%;align-items:end}',
          '[data-dshsvc-root] .dshsvc-overview-trend-col{position:relative;height:100%;display:flex;align-items:flex-end;justify-content:center;padding:0 4px;min-width:0;box-sizing:border-box}',
          '[data-dshsvc-root] .dshsvc-overview-trend-bar{width:100%;max-width:34px;display:flex;flex-direction:column-reverse;border-radius:4px 4px 1px 1px;overflow:hidden;opacity:0.72;transition:opacity var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-overview-trend-bar{transition:opacity var(--dsh-svc-dur-fast) ease}',
          '[data-dshsvc-root] .dshsvc-overview-trend-col:is(:hover,:focus-within) .dshsvc-overview-trend-bar{opacity:1}',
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
          'body[data-ds-dark-theme] [data-dshsvc-root]{--dsh-svc-git-0:#393d45;--dsh-svc-git-1:#9dd7ac;--dsh-svc-git-2:#6fc887;--dsh-svc-git-3:#41b963;--dsh-svc-git-4:#30914c}',
          '[data-dshsvc-root] .dshsvc-git-repo-row{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(84px,40%);align-items:center;gap:12px;width:100%;padding:6px 8px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;transition:background var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-git-repo-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.08))}',
          '[data-dshsvc-root] .dshsvc-git-repo-row[aria-pressed="true"]{border-color:var(--dsh-svc-success);background:rgba(47,191,113,0.10);background:color-mix(in srgb,var(--dsh-svc-success) 10%,transparent)}',
          '[data-dshsvc-root] .dshsvc-git-years{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap}',
          '[data-dshsvc-root] .dshsvc-git-year-btn{border:0;border-radius:6px;padding:3px 9px;font:inherit;font-size:11.5px;font-weight:550;font-variant-numeric:tabular-nums;cursor:pointer;background:transparent;color:var(--dsw-alias-label-secondary);transition:background var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-git-year-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.10));color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-git-year-btn[aria-pressed="true"]{background:var(--dsh-svc-brand,#2563eb);color:var(--dsh-svc-brand-text,#fff)}',
          '[data-dshsvc-root] .dshsvc-overview-model-head{display:grid;grid-template-columns:minmax(0,1fr) 10ch 8ch 10ch;align-items:center;gap:2px 8px;font-size:12px;min-width:0}',
          '[data-dshsvc-root] .dshsvc-overview-model-head>span:not(:first-child){text-align:end;font-size:11.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}',
          '@container dshsvc-model-list (max-width:420px){[data-dshsvc-root] .dshsvc-overview-model-head{grid-template-columns:repeat(3,minmax(0,1fr))}[data-dshsvc-root] .dshsvc-overview-model-name{grid-column:1/-1}}',
          // 自定义模式顶部紧凑工具条（芯片式显隐切换 + 重置/完成），避免把下方卡片挤出首屏。
          '[data-dshsvc-root] .dshsvc-overview-customize-bar{position:sticky;top:0;z-index:6;display:flex;flex-direction:column;gap:8px;margin:0 0 14px;padding:10px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsh-svc-surface-bg);box-shadow:0 4px 16px rgba(0,0,0,0.08)}',
          '[data-dshsvc-root] .dshsvc-overview-widget-chips{display:flex;flex-wrap:wrap;gap:6px}',
          '[data-dshsvc-root] .dshsvc-overview-widget-chip{display:inline-flex;min-width:0}',
          '[data-dshsvc-root] .dshsvc-overview-widget-chip-btn{display:inline-flex;align-items:center;gap:6px;min-height:28px;padding:4px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;font-weight:550;line-height:1.2;cursor:pointer;transition:background var(--dsh-svc-dur-fast,120ms) ease,border-color var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease,opacity var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-overview-widget-chip-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.10));color:var(--dsw-alias-label-primary);opacity:1}',
          '[data-dshsvc-root] .dshsvc-overview-widget-chip-btn[aria-checked="true"]{border-color:var(--dsw-alias-border-l2,var(--dsh-svc-border));border-color:color-mix(in srgb,var(--dsh-svc-brand) 46%,var(--dsw-alias-border-l1));background:var(--dsh-svc-raised-bg);background:color-mix(in srgb,var(--dsh-svc-brand) 13%,var(--dsh-svc-raised-bg));color:var(--dsw-alias-label-primary);opacity:1}',
          '[data-dshsvc-root] .dshsvc-overview-widget-chip-btn[aria-checked="false"]{border-style:dashed;opacity:.56}',
          '[data-dshsvc-root] .dshsvc-overview-widget-chip-btn[aria-checked="false"]:hover{opacity:.88}',
          '[data-dshsvc-root] .dshsvc-overview-widget-chip-btn[aria-checked="false"] .dshsvc-chip-icon{filter:grayscale(0.75);opacity:.65}',
          // 自定义模式下每张卡片顶部的排序与宽度条：整条可拖拽，右侧提供 1/2 格、前移/后移与快捷隐藏。
          '[data-dshsvc-root] .dshsvc-overview-card-bar{display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;margin:-16px -16px 12px;padding:5px 8px 5px 4px;border-bottom:1px dashed var(--dsh-svc-border);border-radius:calc(var(--dsh-svc-radius-card) - 1px) calc(var(--dsh-svc-radius-card) - 1px) 0 0;background:var(--dsh-svc-raised-bg);user-select:none;cursor:grab;touch-action:none}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-widget="status"] .dshsvc-overview-card-bar{margin:-10px -16px 8px;padding:4px 8px 4px 4px}',
          '[data-dshsvc-root] .dshsvc-overview-card-title{min-width:0;flex:1 1 auto;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
          '[data-dshsvc-root] .dshsvc-overview-card-grip{display:inline-flex;align-items:center;justify-content:center;flex:none;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:14px;letter-spacing:-1px;line-height:1;cursor:grab;touch-action:none}',
          '[data-dshsvc-root] .dshsvc-overview-card-grip:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.08));color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-overview-card-actions{display:inline-flex;align-items:center;gap:4px;margin-left:auto;flex-shrink:0}',
          '[data-dshsvc-root] .dshsvc-overview-span-group{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:6px;border:1px solid var(--dsh-svc-border);background:var(--dsh-svc-card-bg)}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-span-group,[data-dshsvc-root] [data-tier="stack"] .dshsvc-overview-span-group{opacity:.72}',
          '[data-dshsvc-root] .dshsvc-overview-span-btn{display:inline-flex;align-items:center;justify-content:center;min-height:22px;padding:0 7px;border:0;border-radius:4px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;font-weight:550;line-height:1;cursor:pointer;white-space:nowrap;transition:background var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-overview-span-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.10));color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-overview-span-btn[aria-pressed="true"]{background:rgba(79,140,255,0.16);background:color-mix(in srgb,var(--dsh-svc-brand) 16%,transparent);color:var(--dsh-svc-brand);font-weight:650}',
          '[data-dshsvc-root] .dshsvc-overview-card-action{display:inline-flex;align-items:center;justify-content:center;min-width:24px;min-height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;cursor:pointer;transition:background var(--dsh-svc-dur-fast,120ms) ease,color var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] .dshsvc-overview-card-action:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,0.10));color:var(--dsw-alias-label-primary)}',
          '[data-dshsvc-root] .dshsvc-overview-card-action:disabled{opacity:.35;cursor:default}',
          '[data-dshsvc-root] [data-arrange="true"] .dshsvc-overview-cell{cursor:grab;user-select:none;transition:border-color 120ms ease,box-shadow 120ms ease,outline-color 120ms ease,opacity 120ms ease}',
          '[data-dshsvc-root] [data-arrange="true"] .dshsvc-overview-cell:hover:not([data-dragging="true"]){outline:1.5px dashed var(--dsh-svc-brand);outline:1.5px dashed color-mix(in srgb,var(--dsh-svc-brand) 72%,transparent);outline-offset:2px}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-placeholder="true"]{border-style:dashed;opacity:.86}',
          '[data-dshsvc-root] .dshsvc-overview-placeholder{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);padding:6px 2px}',
          '[data-dshsvc-root] [data-arrange="true"] .dshsvc-overview-cell [data-nav-locked]{pointer-events:none;opacity:.6}',
          '[data-dshsvc-root] [data-card-drag-active],[data-dshsvc-root] [data-card-drag-active] *{cursor:grabbing!important}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-dragging="true"]{opacity:.72;border-color:var(--dsh-svc-brand);border-style:dashed;box-shadow:0 0 0 2px color-mix(in srgb,var(--dsh-svc-brand) 22%,transparent);cursor:grabbing}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-dragging="true"] .dshsvc-overview-card-bar,[data-dshsvc-root] .dshsvc-overview-cell[data-dragging="true"] .dshsvc-overview-card-grip{cursor:grabbing}',
          '[data-dshsvc-root] .dshsvc-overview-cell[data-drop-target="true"]{outline:2px solid var(--dsh-svc-brand);outline-offset:2px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-kpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 10px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-kpis>:last-child:nth-child(odd){grid-column:1/-1}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-kpi-val{font-size:17px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-trend-col{padding:0 2px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-trend-bar{max-width:24px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-trend-val{font-size:9px;letter-spacing:-0.2px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-trend-day{font-size:9.5px;letter-spacing:-0.2px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-git-frame{padding:10px 10px 8px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-git-repo-row{grid-template-columns:minmax(0,1fr) auto;row-gap:5px;padding:6px}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-git-repo-bar{grid-column:1/-1}',
          '[data-dshsvc-root] [data-tier="compact"] .dshsvc-overview-widget-row{gap:8px !important;padding:8px !important}',
          '@media (pointer:coarse){',
          '[data-dshsvc-root] .dshsvc-overview-customize-btn{min-block-size:44px;padding:5px 10px}',
          '[data-dshsvc-root] .dshsvc-alert-menu-trigger{width:36px;height:36px}',
          '[data-dshsvc-root] .dshsvc-alert-menu-item{min-height:38px}',
          '[data-dshsvc-root] .dshsvc-overview-widget-chip-btn{min-height:36px;padding:6px 12px}',
          '[data-dshsvc-root] .dshsvc-overview-card-grip{width:38px;height:38px}',
          '[data-dshsvc-root] .dshsvc-overview-card-action{min-width:34px;min-height:34px}',
          '[data-dshsvc-root] .dshsvc-overview-span-btn{min-height:30px;padding:0 8px}',
          '[data-dshsvc-root] .dshsvc-quota-grid [data-quota-card-menu],[data-dshsvc-root] button[data-testid^="quota-card-order-"],[data-dshsvc-root] .dshsvc-usage-project-tab,[data-dshsvc-root] .dshsvc-rate-summary{min-width:44px!important;min-height:44px!important}',
          '}',
          // 空间清理的工具栏与定时扫描卡（窄容器）：工具栏改成纵向——目标下拉整行、
          // 最近扫描整行、开始扫描整行主按钮；定时扫描卡把标题行与说明行分开，设置入口对齐标题。
          // 不直接用视口媒体查询——桌面窄面板里这两块也可能变窄换行。
          '[data-dshsvc-root] .dshsvc-cleanup-toolbar{container-type:inline-size;container-name:dshsvc-cleanup}',
          '[data-dshsvc-root] [data-testid="cleanup-settings"]{container-type:inline-size;container-name:dshsvc-cleanup-settings}',
          '[data-dshsvc-root] [data-testid="cleanup-system-view"]{container-type:inline-size;container-name:dshsvc-cleanup-report}',
          '[data-dshsvc-root] .dshsvc-cleanup-split{--cleanup-mint:#096c53;--cleanup-amber:#8b4809;display:grid;grid-template-columns:minmax(0,1fr) minmax(330px,31%);align-items:start;gap:14px;color:var(--dsh-svc-text);font-size:13px;font-variant-numeric:tabular-nums}',
          'body[data-ds-dark-theme] [data-dshsvc-root] .dshsvc-cleanup-split{--cleanup-mint:#90d9ba;--cleanup-amber:#f3be75}',
          '[data-dshsvc-root] .dshsvc-cleanup-risk{display:inline-flex;align-items:center;gap:5px;font-size:13px;font-weight:600;line-height:18px;white-space:nowrap;padding:4px 9px;border-radius:8px;background:color-mix(in srgb,currentColor 10%,transparent)}',
          '[data-dshsvc-root] .dshsvc-cleanup-risk svg{width:18px;height:18px;flex:none;color:inherit}',
          '[data-dshsvc-root] .dshsvc-cleanup-split>section{container:dshsvc-items / inline-size;min-width:0}',
          '[data-dshsvc-root] .dshsvc-cleanup-inspector{display:grid;gap:10px;line-height:1.55;overflow-wrap:anywhere;min-width:0;background:var(--dsh-svc-card-bg);border:1px solid var(--dsh-svc-border);border-radius:12px;padding:16px;position:sticky;top:10px}',
          '[data-dshsvc-root] .dshsvc-cleanup-split :is(button.dshsvc-cleanup-cells,.dshsvc-cleanup-cells button,.dshsvc-cleanup-fold){font:inherit;background:transparent;border:0;color:inherit;cursor:pointer;text-align:start;padding:0;min-height:44px}',
          '[data-dshsvc-root] .dshsvc-cleanup-fold{display:flex;align-items:center;flex-wrap:wrap;gap:6px;flex:1 1 auto}',
          '[data-dshsvc-root] .dshsvc-cleanup-split .dshsvc-cleanup-cells{display:grid;align-items:center;flex:1;min-width:0;grid-template-columns:minmax(0,1fr) 16% 21% minmax(90px,auto) 12px;gap:8px;padding-inline-end:10px;overflow-wrap:anywhere}',
          '[data-dshsvc-root] .dshsvc-cleanup-split div.dshsvc-cleanup-cells{margin-inline-start:44px;color:var(--dsh-svc-text-muted);border-top:1px solid var(--dsh-svc-border)}',
          '[data-dshsvc-root] .dshsvc-cleanup-split .dshsvc-cleanup-cells>:nth-child(4){text-align:end}',
          '[data-dshsvc-root] .dshsvc-cleanup-row>.dshsvc-cleanup-inspector{flex:0 0 100%;box-sizing:border-box;position:static;border-radius:0;border-inline:0;border-bottom:0}',
          '@container dshsvc-items (max-width:680px){[data-dshsvc-root] .dshsvc-cleanup-split .dshsvc-cleanup-cells{grid-template-columns:minmax(0,1fr) 21% 90px 12px}[data-dshsvc-root] .dshsvc-cleanup-cells>:nth-child(3){display:none}}',
          '@container dshsvc-items (max-width:490px){[data-dshsvc-root] .dshsvc-cleanup-split .dshsvc-cleanup-cells{grid-template-columns:minmax(0,1fr) 76px 10px;gap:4px}[data-dshsvc-root] .dshsvc-cleanup-cells>:nth-child(2){display:none}}',
          '@container dshsvc-cleanup-report (max-width:810px){[data-dshsvc-root] .dshsvc-cleanup-split{grid-template-columns:minmax(0,1fr)}[data-dshsvc-root] .dshsvc-cleanup-inspector{position:static}}',
          // 触屏（含窄桌面面板）上把下拉与按钮抬到 36px 控件高，避免 28px 细按钮在手机上难按。
          '@media (pointer:coarse){',
          '[data-dshsvc-root] .dshsvc-cleanup-toolbar select,[data-dshsvc-root] .dshsvc-cleanup-toolbar .dshsvc-btn--sm{min-block-size:var(--dsh-svc-control-h,36px)}',
          '[data-dshsvc-root] [data-testid^="cleanup-detail-toggle-"]{min-width:44px!important;min-height:44px!important}',
          '[data-dshsvc-root] [data-testid="cleanup-settings-summary"],[data-dshsvc-root] [data-testid="cleanup-history-baseline"],[data-dshsvc-root] [data-testid="cleanup-rank-sort"]{min-height:44px!important}',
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
          '@container dshsvc-cleanup-settings (max-width:560px){[data-dshsvc-root] [data-testid="cleanup-settings-summary"]{min-height:44px!important}}',
          '@container dshsvc-cleanup-report (max-width:560px){[data-dshsvc-root] [data-testid^="cleanup-detail-toggle-"]{min-width:44px!important;min-height:44px!important}[data-dshsvc-root] [data-testid="cleanup-history-baseline"],[data-dshsvc-root] [data-testid="cleanup-rank-sort"]{min-height:44px!important}}',
          '@media (prefers-reduced-motion:reduce){[data-dshsvc-root] *,[data-dshsvc-root] *::before,[data-dshsvc-root] *::after{transition-duration:0.01ms !important;animation-duration:0.01ms !important}}',
          // v1.4.x：按项目分区头可点击——hover 背景提示可展开/收起。
          '[data-testid^="sessions-project-header-"]{transition:background var(--dsh-svc-dur-fast,120ms)}',
          '[data-testid^="sessions-project-header-"]:hover{background:var(--dsw-alias-bg-layer-3,#f2f3f5)}',
          // 会话列表：列头与行共用同一套四列栅格（名称 | 体积 | 84px | 时间 104px | 操作固定 108px）。
          // 操作列必须定宽而不是 auto——列头只有两个字、行有三枚按钮，auto 会让两套栅格错位。
          // 已删除视图无体积列（data-cols="time"）。
          '[data-dshsvc-root] .dshsvc-session-thead,[data-dshsvc-root] .dshsvc-session-row{display:grid;grid-template-columns:minmax(0,1fr) 84px 104px 136px;column-gap:12px;align-items:center}',
          '[data-dshsvc-root] .dshsvc-session-thead[data-cols="time"],[data-dshsvc-root] .dshsvc-session-row[data-cols="time"]{grid-template-columns:minmax(0,1fr) 104px 136px}',
          '[data-dshsvc-root] .dshsvc-session-thead{padding:0 6px 6px 8px;border-bottom:1px solid var(--dsh-svc-border-strong);font-size:11px;line-height:16px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-tertiary);user-select:none}',
          '[data-dshsvc-root] .dshsvc-session-thead>[data-align="end"]{text-align:end}',
          '[data-dshsvc-root] .dshsvc-session-row{position:relative;padding:8px 6px 8px 8px;border-bottom:1px solid var(--dsh-svc-border);border-radius:6px;transition:background var(--dsh-svc-dur-fast,120ms) ease}',
          '[data-dshsvc-root] [data-dshsvc-session-row]:hover{background:var(--dsw-alias-bg-layer-3,rgba(0,0,0,0.03))}',
          '[data-dshsvc-root] .dshsvc-session-num{display:block;min-width:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);text-align:end;white-space:nowrap;font-variant-numeric:tabular-nums}',
          '[data-dshsvc-root] [data-testid="sessions-overview"]{container-type:inline-size;container-name:dshsvc-sessions-overview}',
          '@container dshsvc-sessions-overview (min-width:262px) and (width < 399px){[data-dshsvc-root] [data-testid="sessions-metrics"]>:last-child:nth-child(odd){grid-column:1/-1}}',
          '@container dshsvc-sessions-overview (min-width:536px) and (width < 673px){[data-dshsvc-root] [data-testid="sessions-metrics"]>:last-child:nth-child(odd){grid-column:1/-1}}',
          '[data-dshsvc-root] .dshsvc-session-facts{display:contents}',
          '[data-dshsvc-root] .dshsvc-session-actions{display:flex;align-items:center;gap:6px;justify-content:flex-end;white-space:nowrap}',
          '[data-dshsvc-root] .dshsvc-session-meta{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
          '[data-dshsvc-root] [data-testid="sessions-toolbar"] .dshsvc-refresh-btn{min-width:var(--dsh-svc-control-h,36px);min-height:var(--dsh-svc-control-h,36px)}',
          '[data-dshsvc-root] [data-testid^="sessions-title-"][data-clickable="true"]:is(:hover,:focus-visible){--dsh-svc-title-color:var(--dsh-svc-brand)}',
          '[data-dshsvc-session-menu] button:focus-visible{outline:2px solid var(--dsh-svc-brand);outline-offset:2px}',
          '[data-testid^="backup-row-"]:hover{background:var(--dsw-alias-bg-layer-3,rgba(0,0,0,0.03))}',
          // 主导航与子导航：宽栏平铺、窄栏保持单行横向滚动标签（配边缘渐隐与选中项自动滚入），
          // 不再切为原生下拉弹窗。容器限制只施加在导航上，不改变图表浮层或固定弹窗的定位上下文。
          '[data-dshsvc-root] .dshsvc-nav-row{display:flex;align-items:center;border-bottom:1px solid var(--dsh-svc-border)}',
          '[data-dshsvc-root] .dshsvc-nav-row .dshsvc-tabs{min-width:0;flex:1;border-bottom:0}',
          '[data-dshsvc-root] .dshsvc-nav-row .dshsvc-overview-customize-btn{flex:none;min-height:32px;margin-inline-start:6px}',
          '@container dshsvc-nav (max-width:767px){.dshsvc-nav-row .dshsvc-overview-customize-btn span{display:none}}',
          '[data-dshsvc-root] .dshsvc-navigation{container:dshsvc-nav / inline-size;min-width:0}',
          '[data-dshsvc-root] .dshsvc-tabs{display:flex;align-items:stretch;flex-wrap:nowrap;gap:clamp(6px,2.5cqw,36px);width:100%;box-sizing:border-box;border-bottom:1px solid var(--dsh-svc-border);overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;scrollbar-width:none;-webkit-overflow-scrolling:touch}',
          '[data-dshsvc-root] .dshsvc-tabs::-webkit-scrollbar,.dshsvc-subtabs::-webkit-scrollbar,[data-dshsvc-root] .dshsvc-subtabs::-webkit-scrollbar{display:none}',
          '[data-dshsvc-root] .dshsvc-tab{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:none;box-sizing:border-box;white-space:nowrap;gap:8px;padding:12px;margin:0;border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;color:var(--dsh-svc-text-muted);font:inherit;font-size:14px;font-weight:550;line-height:22px;cursor:pointer}',
          '[data-dshsvc-root] .dshsvc-tab>svg{width:17px;height:17px;flex:none}',
          '[data-dshsvc-root] .dshsvc-tab:not([aria-selected="true"]):hover,[data-dshsvc-root] .dshsvc-subtab:not([aria-selected="true"]):hover{color:var(--dsh-svc-text);background:var(--dsw-alias-interactive-bg-hover,var(--dsh-svc-surface-bg))}',
          '[data-dshsvc-root] .dshsvc-tab[aria-selected="true"]{color:var(--dsh-svc-brand);border-bottom-color:currentColor;font-weight:650}',
          '[data-dshsvc-root] .dshsvc-tab:focus-visible,[data-dshsvc-root] .dshsvc-subtab:focus-visible{outline-offset:-3px}',
          '.dshsvc-subtabs,[data-dshsvc-root] .dshsvc-subtabs{display:flex;flex-wrap:wrap;gap:4px;margin:12px 0 0;box-sizing:border-box;border-bottom:1px solid var(--dsh-svc-border);scrollbar-width:none}',
          '.dshsvc-subtab,[data-dshsvc-root] .dshsvc-subtab{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:none;box-sizing:border-box;white-space:nowrap;appearance:none;background:transparent;border:0;border-bottom:2px solid transparent;border-radius:0;padding:7px 12px;font:inherit;font-size:14px;font-weight:550;line-height:20px;color:var(--dsh-svc-text-muted);cursor:pointer}',
          '.dshsvc-subtab[aria-selected="true"],[data-dshsvc-root] .dshsvc-subtab[aria-selected="true"]{color:var(--dsh-svc-brand);border-bottom-color:currentColor;font-weight:650}',
          '[data-dshsvc-root] :is(.dshsvc-tabs,.dshsvc-subtabs)[data-scroll-right="true"]:not([data-scroll-left="true"]){-webkit-mask-image:linear-gradient(to right,#000 0,#000 calc(100% - 24px),transparent 100%);mask-image:linear-gradient(to right,#000 0,#000 calc(100% - 24px),transparent 100%)}',
          '[data-dshsvc-root] :is(.dshsvc-tabs,.dshsvc-subtabs)[data-scroll-left="true"]:not([data-scroll-right="true"]){-webkit-mask-image:linear-gradient(to right,transparent 0,#000 24px,#000 100%);mask-image:linear-gradient(to right,transparent 0,#000 24px,#000 100%)}',
          '[data-dshsvc-root] :is(.dshsvc-tabs,.dshsvc-subtabs)[data-scroll-left="true"][data-scroll-right="true"]{-webkit-mask-image:linear-gradient(to right,transparent 0,#000 24px,#000 calc(100% - 24px),transparent 100%);mask-image:linear-gradient(to right,transparent 0,#000 24px,#000 calc(100% - 24px),transparent 100%)}',
          '@container dshsvc-nav (max-width:767px){',
          '[data-dshsvc-root] .dshsvc-navigation .dshsvc-tabs{gap:4px}',
          '[data-dshsvc-root] .dshsvc-navigation .dshsvc-tab{min-height:44px;padding:10px 12px;gap:6px;font-size:13.5px;line-height:20px}',
          '[data-dshsvc-root] .dshsvc-navigation .dshsvc-tab>svg{width:16px;height:16px}',
          '[data-dshsvc-root] .dshsvc-navigation .dshsvc-subtabs{flex-wrap:nowrap;align-items:center;gap:6px;margin:10px 0 0;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch}',
          '[data-dshsvc-root] .dshsvc-navigation .dshsvc-subtab{min-height:36px;padding:6px 12px;font-size:13px;line-height:20px}',
          '}',
          '@media (max-width:640px){',
          '[data-dshsvc-root] .dshsvc-tabs{gap:4px}',
          '[data-dshsvc-root] .dshsvc-tab{min-height:44px;padding:10px 12px;gap:6px;font-size:13.5px;line-height:20px}',
          '[data-dshsvc-root] .dshsvc-tab>svg{width:16px;height:16px}',
          '.dshsvc-subtabs,[data-dshsvc-root] .dshsvc-subtabs{flex-wrap:nowrap;align-items:center;gap:6px;margin:10px 0 0;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;-webkit-overflow-scrolling:touch}',
          '.dshsvc-subtab,[data-dshsvc-root] .dshsvc-subtab{min-height:36px;padding:6px 12px;font-size:13px;line-height:20px}',
          '}',
          '@media (pointer:coarse){',
          '[data-dshsvc-root] .dshsvc-tab{min-height:44px}',
          '.dshsvc-subtab,[data-dshsvc-root] .dshsvc-subtab{min-height:40px}',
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
      const DEFAULT_FEATURES = { healthDiagnostics: true, modelUsage: true, quotaLookup: true, backupMaintenance: true, spaceCleanup: true, gitActivity: true, taskNotifications: true, healthz: true, skillManager: true, subagentRoute: true, mainModelFallback: true, subagentModelsDock: true, mobileAdaptation: false, sessionManager: true, modelProviderIcons: true, modelCatalog: true, sidebarPanel: true }

      // 特性设置门面：静态 inject 不带任何设置服务，运行时按能力探测接入
      // （configForms → 内存兜底；见 src/client/feature-settings.js）。
      // configForms 是可选服务，静态依赖会在服务缺席的引导竞态/精简环境上阻断
      // 整个客户端激活（Proxy 直接抛 cannot get property without inject），故只走动态探测。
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
      const { resolveSettingsNav, settingsNavBackend, createSectionBackendSync, createSectionValueSync, configSyncFailures, SETTINGS_NAV_MAX_ITEMS, getRawSettingsSections, navOrderListeners, notifyNavOrderChanged, readSettingsNavHidden, readSettingsNavOrder, resolveSectionLabel, writeSettingsNavHidden, writeSettingsNavOrder, ensureSettingsNavBackendSynced } = createSettingsNavTabs({ ctx, rpcCall })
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
        fetchQuota: (providers) => fetchQuotaSnapshot({ providers }), renderAgentQuota: (provider, models, translate) => renderAgentQuota(provider, models, translate) })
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
        if (!title && !description && !action && !secondary) return null
        return React.createElement('header', { 'data-testid': 'svc-page-header', className: 'dshsvc-page-header' },
          title || action || secondary ? React.createElement('div', { className: 'dshsvc-page-header-row', style: title ? undefined : { justifyContent: 'flex-end' } },
            title ? React.createElement('h2', { className: 'dshsvc-page-title', style: { margin: 0, fontSize: '22px', fontWeight: 650, lineHeight: 1.4, color: 'var(--dsh-svc-text)' } }, title) : null,
            action !== undefined && action !== null ? action : null,
            secondary !== undefined && secondary !== null ? React.createElement('div', { className: 'dshsvc-page-secondary', style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } }, secondary) : null) : null,
          description ? React.createElement('p', { className: 'dshsvc-page-desc', style: { margin: '2px 0 0', fontSize: '13px', color: 'var(--dsh-svc-text-muted)', lineHeight: 1.5 } }, description) : null)
      }
      /** 区块标题行基元：统一子页/区块首行 14px 标题与右侧操作或快捷入口开关。 */
      function SvcSectionHeader({ title, action, testId, style }) {
        return React.createElement('div', {
          style: Object.assign({ display: 'flex', alignItems: 'center', justifyContent: title ? 'space-between' : 'flex-end', gap: '12px', flexWrap: 'wrap', marginBottom: '8px' }, style),
        },
          title ? React.createElement('div', { ...(testId !== undefined ? { 'data-testid': testId } : {}), style: { fontSize: '16px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, title) : null,
          action !== undefined && action !== null ? action : null)
      }
      /** 导航条基元：variant 'primary' = 分段条（激活=反色块），'sub' = 下划线子标签。
       * items=[{id,label,icon?,warning?,badge?}]；role=tablist/tab + aria-selected，
       * 状态点只做视觉补充，语义由 aria-label 文字承载。 */
      function SvcTabs({ items, activeId, onChange, testIdPrefix, variant, dotLabel, ariaLabel }) {
        const isSub = variant === 'sub'
        const listRef = React.useRef(null)
        const mountedRef = React.useRef(false)
        const updateScrollEdges = (node) => {
          if (!node || typeof node.setAttribute !== 'function' || typeof node.removeAttribute !== 'function') return
          const scrollWidth = Number(node.scrollWidth)
          const clientWidth = Number(node.clientWidth)
          const scrollLeft = Number(node.scrollLeft)
          if (!Number.isFinite(scrollWidth) || !Number.isFinite(clientWidth) || !Number.isFinite(scrollLeft) || clientWidth <= 0) return
          const canLeft = scrollLeft > 2
          const canRight = scrollWidth - clientWidth - scrollLeft > 2
          if (canLeft) node.setAttribute('data-scroll-left', 'true')
          else node.removeAttribute('data-scroll-left')
          if (canRight) node.setAttribute('data-scroll-right', 'true')
          else node.removeAttribute('data-scroll-right')
        }
        const ensureActiveVisible = (node, smooth) => {
          if (!node || typeof node.querySelector !== 'function') return
          const scrollWidth = Number(node.scrollWidth)
          const clientWidth = Number(node.clientWidth)
          if (!Number.isFinite(scrollWidth) || !Number.isFinite(clientWidth) || clientWidth <= 0 || scrollWidth <= clientWidth + 2) return
          let activeEl = null
          try { activeEl = node.querySelector('[role="tab"][aria-selected="true"]') } catch (_) {}
          if (!activeEl) return
          const currentLeft = Number(node.scrollLeft) || 0
          let tabLeft = NaN
          let tabWidth = NaN
          if (typeof activeEl.getBoundingClientRect === 'function' && typeof node.getBoundingClientRect === 'function') {
            try {
              const listRect = node.getBoundingClientRect()
              const tabRect = activeEl.getBoundingClientRect()
              if (Number.isFinite(listRect.left) && Number.isFinite(tabRect.left) && Number.isFinite(tabRect.width)) {
                tabLeft = tabRect.left - listRect.left + currentLeft
                tabWidth = tabRect.width
              }
            } catch (_) {}
          }
          if (!Number.isFinite(tabLeft) || !Number.isFinite(tabWidth)) {
            tabLeft = Number(activeEl.offsetLeft)
            tabWidth = Number(activeEl.offsetWidth)
          }
          if (!Number.isFinite(tabLeft) || !Number.isFinite(tabWidth) || tabWidth <= 0) return
          const tabRight = tabLeft + tabWidth
          // 留出边缘渐隐安全区；激活项完整可见时不打断用户手动滚动位置。
          const safeMargin = Math.min(24, Math.floor(clientWidth / 6))
          const visibleLeft = currentLeft + safeMargin
          const visibleRight = currentLeft + clientWidth - safeMargin
          if (tabLeft >= visibleLeft && tabRight <= visibleRight) return
          const maxScroll = Math.max(0, scrollWidth - clientWidth)
          const target = Math.max(0, Math.min(maxScroll, Math.round(tabLeft + tabWidth / 2 - clientWidth / 2)))
          if (Math.abs(target - currentLeft) < 1) return
          const reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? (() => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true } catch (_) { return false } })()
            : false
          if (smooth && !reducedMotion && typeof node.scrollTo === 'function') {
            try { node.scrollTo({ left: target, behavior: 'smooth' }) } catch (_) { node.scrollLeft = target }
          } else {
            node.scrollLeft = target
          }
        }
        const itemKey = items.map((item) => item.id).join('|')
        React.useEffect(() => {
          const node = listRef.current
          if (!node) return undefined
          const smooth = mountedRef.current
          mountedRef.current = true
          ensureActiveVisible(node, smooth)
          updateScrollEdges(node)
          let ro = null
          const onResize = () => updateScrollEdges(listRef.current)
          if (typeof ResizeObserver === 'function') {
            try {
              ro = new ResizeObserver(onResize)
              ro.observe(node)
            } catch (_) { ro = null }
          }
          const listenWin = ro === null && typeof window !== 'undefined' && typeof window.addEventListener === 'function'
          if (listenWin) window.addEventListener('resize', onResize)
          return () => {
            if (ro !== null) { try { ro.disconnect() } catch (_) {} }
            if (listenWin) window.removeEventListener('resize', onResize)
          }
        }, [activeId, itemKey])
        return React.createElement('div', {
          ref: listRef,
          role: 'tablist',
          'aria-label': ariaLabel,
          className: isSub ? 'dshsvc-subtabs' : 'dshsvc-tabs',
          'data-testid': testIdPrefix + '-list',
          onScroll: (event) => updateScrollEdges(event?.currentTarget || listRef.current),
        },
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
              item.badge ? React.createElement('span', { 'data-testid': item.badge.testid, style: svcBadgeStyle('warning', { position: 'relative', padding: '0 4px', background: 'var(--dsw-alias-state-warn-primary)', color: '#ffffff', fontWeight: 700 }) }, item.badge.text) : null)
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
        return { sync, setEnabled, useEnabled, disposeEntry, sectionId, labelKey, feature }
      }
      // 设置页快捷入口各自独立，默认关闭。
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
      const subagentSessionModel = createSubagentSessionModel({ ctx, rpcCall, t, useTranslation, useFeatures })
      ctx.effect(() => subagentSessionModel.start(), 'dsh-service subagent session model menu')
      ctx.effect(() => observeFallbackSwapNotifications({ serviceTimer, ctx, rpcCall, t, featureEnabled, featureScope, notifyState,
        subscribeNotify, notifyPermissionGranted, fireNotification }), 'dsh-service quota fallback notifications')
      // 会话活跃观察已抽至 src/client/session-activity.js。

      // ── 版本/重启流子系统：已整段抽至 src/client/version-restart.js（工厂作用域分片，
      // 清单见 scripts/client-source.mjs）。返回值解构回原名供 ServicePanel/导航入口/覆盖层消费；
      // upgradeInFlight/runtimeEnvState 两个 let 经访问器跨界（见下方调用点的 is/set/get 改写）。
      const { RestartOverlay, RestartSection, compareSemver, fetchVersionSnapshot, refreshVersionSnapshot, startRecovery, useInstalledVersion, useRestartFlow, useRuntimeEnv, isUpgradeInFlight, setUpgradeInFlight, getRuntimeEnvState } = createVersionRestartFlow({ serviceTimer, ctx, rpcCall, t, useTranslation, SvcPageHeader, SvcSectionHeader })
      const { CleanupSection } = createSpaceCleanup({ serviceTimer, rpcCall, useTranslation, SvcPageHeader, SvcSectionHeader, ctx })

      // ── 额度核心：已整段抽至 src/client/quota-core.js（工厂作用域分片，清单见
      // scripts/client-source.mjs）。返回值解构回原名供 RemoteQuotaCard/峰谷时段等消费。
      const { QUOTA_KIND_OPTIONS, acquireQuotaLoop, applyQuotaCardOrder, formatClockTime, formatShortDate, humanizeDuration, subscribeQuotaCards, commitQuotaCards, resetQuotaCards, ensureQuotaCardsSynced, quotaWindowDisplayLabel, quotaWindowPartsText, quotaWindowValueText, readQuotaCardHidden, readQuotaCardOrder, readQuotaCardSpans, releaseQuotaLoop, quotaExtractBalance, resolveBalanceBaseline, setManualBalanceBaseline, computeBalanceGaugeState, fetchQuotaSnapshot } = createQuotaCore({ serviceTimer, ctx, rpcCall, featureEnabled, getModelDirectories, sessionActivity, createSectionBackendSync, SETTINGS_NAV_MAX_ITEMS, formatCompactCount })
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
      // 概览和额度的自定义卡片入口共用四格图标。
      const customizeGridGlyph = () => React.createElement('svg', { xmlns: 'http://www.w3.org/2000/svg', width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', style: { display: 'block', flexShrink: 0 } },
        React.createElement('rect', { width: '7', height: '7', x: '3', y: '3', rx: '1.5' }),
        React.createElement('rect', { width: '7', height: '7', x: '14', y: '3', rx: '1.5' }),
        React.createElement('rect', { width: '7', height: '7', x: '14', y: '14', rx: '1.5' }),
        React.createElement('rect', { width: '7', height: '7', x: '3', y: '14', rx: '1.5' }))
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

      // ── 远端额度可视化与卡片 UI：正文已整段抽至 src/client/quota-card.js（工厂作用域分片，
      // 清单见 scripts/client-source.mjs）。返回值解构回原名供 ServicePanel、输入栏圆环与设置入口消费。
      const { QuotaRing, RemoteQuotaCard, OverviewQuotaSnapshot, QuotaSection, useQuotaPageRefresh, renderAgentQuota } = createQuotaCardUi({
        serviceTimer, rpcCall, useTranslation, useFeatures, useRefreshFeedback,
        currentUiLocale, getModelDirectories,
        SvcPageHeader, SvcSectionHeader, SVC_TAB_PANEL_STYLE,
        controlGlyph, customizeGridGlyph, refreshButtonNode, overviewLinkButton,
        cardRowWidths, gridDragProps, releaseDragCapture, deferOverview,
        formatLocalDateTime, formatLocalDateTimeWithWeekday,
        QUOTA_KIND_OPTIONS, acquireQuotaLoop, applyQuotaCardOrder, commitQuotaCards,
        computeBalanceGaugeState, ensureQuotaCardsSynced, fetchQuotaSnapshot,
        formatClockTime, formatShortDate, humanizeDuration, quotaExtractBalance,
        quotaWindowDisplayLabel, quotaWindowPartsText, quotaWindowValueText,
        readQuotaCardHidden, readQuotaCardOrder, readQuotaCardSpans, releaseQuotaLoop,
        resetQuotaCards, resolveBalanceBaseline, setManualBalanceBaseline, subscribeQuotaCards,
      })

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
        ['features.group.interaction', ['taskNotifications', 'mobileAdaptation', 'modelProviderIcons', 'sidebarPanel']],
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
              padding: '10px 16px',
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
          React.createElement('div', { 'data-testid': 'features-summary-bar', style: { padding: '10px 16px', borderRadius: '10px', background: 'var(--dsh-svc-surface-bg)', border: '1px solid var(--dsh-svc-border)', display: 'grid', gap: '6px' } },
            React.createElement('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              React.createElement('span', { style: { fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, translate('features.summaryEnabled', { enabled: enabledCount, total: totalCount })),
              React.createElement('span', { style: svcBadgeStyle(enabledCount > 0 ? 'success' : 'neutral') }, `${enabledPct}%`)),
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
                React.createElement('span', { style: svcBadgeStyle(groupOn === keys.length ? 'success' : groupOn > 0 ? 'info' : 'neutral') }, `${groupOn}/${keys.length}`)),
              React.createElement('div', { style: { display: 'flex', flexDirection: 'column' } }, keys.map((key, idx) => row(key, idx))))
            })))
      }

      // ── 设置栏导航管理子页：正文已迁入 src/client/settings-nav-tabs.js。
      const { SettingsNavOrderSection } = createSettingsNavOrderSection({
        ctx, serviceTimer, featureEnabled, useTranslation,
        quotaNavToggle, modelsNavToggle, sessionsNavToggle, restartNavToggle,
        getRawSettingsSections, navOrderListeners, notifyNavOrderChanged,
        persistSettingsNavReset, persistSettingsNavToBackend,
        readSettingsNavHidden, readSettingsNavOrder, resolveSectionLabel,
        writeSettingsNavHidden, writeSettingsNavOrder,
      })

      // ── 子代理路由配置子页：正文已抽至 src/client/subagent-section.js。
      const { SubagentSection } = createSubagentSection({ featureScope, rpcCall, useFeatures, useTranslation })


      function controlGlyph(name, open = false) {
        const paths = {
          close: 'M6 6l12 12M6 18L18 6',
          expand: 'M9 5l7 7-7 7',
          warning: 'M12 3L2 21h20L12 3zM12 9v5m0 3v.2',
          generate: 'M10 4l2.5 6.5L19 13l-6.5 2.5L10 22l-2.5-6.5L1 13l6.5-2.5zM19 2v6m-3-3h6',
        }
        return React.createElement('svg', { 'aria-hidden': true, width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', style: { verticalAlign: 'middle', flexShrink: 0, transform: open ? 'rotate(90deg)' : undefined } }, React.createElement('path', { d: paths[name] }))
      }
      // ── 技能管理子页：正文已抽至 src/client/skills-section.js。
      const { SkillsSection, useSkillsBatch } = createSkillsSection({
        ctx, serviceTimer, rpcCall, featureEnabled, featureScope, currentUiLocale,
        useTranslation, SvcSectionHeader, controlGlyph, refreshButtonNode,
      })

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

      const SessionsSection = createSessionsSection({
        ctx, rpcCall, serviceTimer, useTranslation, sessionMarkdownText, sessionMarkdownLabels,
        browseTime, formatSessionTime, formatBytes, formatLocalDateTime, controlGlyph, refreshButtonNode,
        SvcPageHeader, SVC_TAB_PANEL_STYLE,
      })

      // 实时排序会移动卡片 DOM；捕获和后续事件必须留在不参与重排的网格上。
      function releaseDragCapture(drag) {
        const el = drag?.captureEl
        if (!el || typeof el.releasePointerCapture !== 'function') return
        try {
          if (typeof el.hasPointerCapture !== 'function' || el.hasPointerCapture(drag.pointerId)) {
            el.releasePointerCapture(drag.pointerId)
          }
        } catch (_) {}
      }

      function gridDragProps(dragId, move, finish) {
        return {
          'data-card-drag-active': dragId !== null ? '' : undefined,
          onPointerMove: move,
          onPointerUp: (e) => finish(e, true),
          onPointerCancel: (e) => finish(e, false),
          onLostPointerCapture: (e) => { if (e.target === e.currentTarget) finish(e, false) },
        }
      }

      function readThemeScheme(theme) {
        if (!theme || typeof theme.getTheme !== 'function') return null
        try {
          const scheme = theme.getTheme()?.active?.colorScheme
          return scheme === 'dark' || scheme === 'light' ? scheme : null
        } catch (_) {
          return null
        }
      }

      function ThemeToggle() {
        const translate = useTranslation()
        const theme = ctx.get('theme')
        const canSwitch = Boolean(theme && typeof theme.getTheme === 'function' && typeof theme.setTheme === 'function')
        const [scheme, setScheme] = React.useState(() => (canSwitch ? readThemeScheme(theme) : null))
        React.useEffect(() => {
          if (!canSwitch) return undefined
          const sync = () => setScheme(readThemeScheme(theme))
          const dispose = typeof ctx.on === 'function' ? ctx.on('theme/change', sync) : undefined
          sync()
          return typeof dispose === 'function' ? dispose : undefined
        }, [theme, canSwitch])
        if (!canSwitch || !scheme) return null
        const target = scheme === 'dark' ? 'light' : 'dark'
        const label = translate(`overview.theme.${target}`)
        return React.createElement('button', {
          type: 'button', 'data-testid': 'overview-theme-toggle', title: label, 'aria-label': label,
          className: 'dshsvc-theme-btn',
          onClick: () => { try { theme.setTheme(target) } catch (_) {} },
        }, React.createElement('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
          target === 'light' ? React.createElement('circle', { cx: 12, cy: 12, r: 4 }) : null,
          React.createElement('path', { d: target === 'light'
            ? 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5'
            : 'M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z' })))
      }

      const overviewGlyphPaths = {
        jump: 'M7 17 17 7M7 7h10v10',
        more: 'M5 12h.01M12 12h.01M19 12h.01',
        up: 'm6 15 6-6 6 6', down: 'm6 9 6 6 6-6',
      }
      function overviewGlyph(name) {
        return React.createElement('svg', {
          width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: name === 'more' ? 3 : 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
        }, React.createElement('path', { d: overviewGlyphPaths[name] }))
      }
      function overviewLinkButton(testId, navigation, title) {
        return React.createElement('button', {
          type: 'button', className: 'dshsvc-overview-link', 'data-testid': testId,
          title, 'aria-label': title, ...navigation,
        }, overviewGlyph('jump'))
      }
      // 按显示顺序换行；编辑时保留空位，浏览时按本行实际格数等比铺满。
      function cardRowWidths(ids, columns, editing, spanOf) {
        const widths = new Map()
        let row = []
        let used = 0
        function flush() {
          for (const id of row) widths.set(id, editing ? columns : used)
          row = []
          used = 0
        }
        for (const id of ids) {
          const span = Math.min(columns, spanOf(id))
          if (used + span > columns) flush()
          row.push(id)
          used += span
        }
        flush()
        return widths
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
      const overviewFresh = at => at != null && Date.now() >= at && Date.now() - at < 60000
      // 前台排一次，隐藏/离页取消；恢复可见时重新错峰。
      function deferOverview(ms, load, immediate = false) {
        let cancel
        const schedule = () => {
          cancel?.()
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          cancel = serviceTimer.timeout(load, ms)
        }
        if (immediate && (typeof document === 'undefined' || document.visibilityState !== 'hidden')) load()
        else schedule()
        if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', schedule)
        return () => {
          cancel?.()
          if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', schedule)
        }
      }
      const runtimeHistory = { system: { memory: [], performance: [] }, process: { memory: [], performance: [] } }
      ctx.effect(() => () => {
        for (const history of Object.values(runtimeHistory)) history.memory.length = history.performance.length = 0
      }, 'dsh-service overview runtime history')
      // 概览卡片白名单，同时定义首次使用和恢复默认时的顺序、显隐和格数。
      const OVERVIEW_WIDGETS_STORAGE_KEY = 'dsh-service-overview-widgets'
      const OVERVIEW_WIDGET_DEFS = [
        { id: 'status', defaultEnabled: true, defaultSpan: 3, feature: null },
        { id: 'version', defaultEnabled: true, defaultSpan: 3, feature: null },
        { id: 'runtime', defaultEnabled: true, defaultSpan: 3, feature: null },
        { id: 'usage', defaultEnabled: true, defaultSpan: 2, feature: 'modelUsage' },
        { id: 'storage', defaultEnabled: true, defaultSpan: 1, feature: 'spaceCleanup' },
        { id: 'quota', defaultEnabled: false, defaultSpan: 1, feature: 'quotaLookup' },
        { id: 'usageTrend', defaultEnabled: true, defaultSpan: 2, feature: 'modelUsage' },
        { id: 'actions', defaultEnabled: true, defaultSpan: 1, feature: null },
        { id: 'gitActivity', defaultEnabled: true, defaultSpan: 3, feature: 'gitActivity' },
        { id: 'errors', defaultEnabled: false, defaultSpan: 1, feature: 'modelUsage' },
      ]
      const OVERVIEW_WIDGET_IDS = OVERVIEW_WIDGET_DEFS.map((item) => item.id)
      const REQUIRED_OVERVIEW_WIDGETS = new Set(['status', 'version'])
      // 概览「常用入口」白名单与默认集合（对应模型、维护、配置三个主标签下的全部二级子页）。
      const OVERVIEW_SHORTCUT_IDS = ['providers', 'subagent', 'fallback', 'diagnostics', 'sessions', 'skills', 'backup', 'cleanup', 'restart', 'features', 'notifications', 'alerts', 'navOrder']
      const normalizeOverviewShortcuts = (raw) => {
        if (!Array.isArray(raw)) return null
        const valid = new Set(OVERVIEW_SHORTCUT_IDS)
        const seen = new Set()
        const list = []
        for (const id of raw) {
          if (typeof id === 'string' && valid.has(id) && !seen.has(id)) {
            seen.add(id)
            list.push(id)
          }
        }
        return list
      }
      const defaultOverviewWidgetLayout = () => ({
        order: OVERVIEW_WIDGET_IDS.slice(),
        enabled: Object.fromEntries(OVERVIEW_WIDGET_DEFS.map((item) => [item.id, item.defaultEnabled])),
        spans: Object.fromEntries(OVERVIEW_WIDGET_DEFS.map((item) => [item.id, item.defaultSpan])),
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
        // 旧用户可能主动收起了全部卡片。只有全新布局或显式重置才默认显示这些入口。
        if (seen.size || Object.keys(raw.enabled || {}).length) {
          for (const id of ['usage', 'usageTrend', 'storage', 'gitActivity', 'quota', 'actions']) if (!seen.has(id)) enabled[id] = false
        }
        if (raw.enabled && typeof raw.enabled === 'object') {
          for (const id of OVERVIEW_WIDGET_IDS) {
            if (!REQUIRED_OVERVIEW_WIDGETS.has(id) && typeof raw.enabled[id] === 'boolean') enabled[id] = raw.enabled[id]
          }
        }
        const spans = Object.assign({}, fallback.spans)
        if (raw.spans && typeof raw.spans === 'object' && !Array.isArray(raw.spans)) {
          for (const id of OVERVIEW_WIDGET_IDS) {
            if (!REQUIRED_OVERVIEW_WIDGETS.has(id) && [1, 2, 3].includes(raw.spans[id])) spans[id] = raw.spans[id]
          }
        }
        const shortcuts = normalizeOverviewShortcuts(raw.shortcuts)
        return shortcuts === null ? { order, enabled, spans } : { order, enabled, spans, shortcuts }
      }
      const hasOverviewLayout = (value) => Array.isArray(value?.order)
        || [value?.enabled, value?.spans].some(field => field && typeof field === 'object' && !Array.isArray(field))
      const readStoredOverview = () => {
        try {
          return JSON.parse(localStorage.getItem(OVERVIEW_WIDGETS_STORAGE_KEY))
        } catch (_) {
          return null
        }
      }
      const readOverviewWidgetLayout = () => normalizeOverviewWidgetLayout(readStoredOverview())
      const writeOverviewWidgetLayout = (layout) => {
        try {
          localStorage.setItem(OVERVIEW_WIDGETS_STORAGE_KEY, JSON.stringify(normalizeOverviewWidgetLayout(layout)))
        } catch (_) {}
      }
      // 后台布局只用于首次初始化；快捷入口仍独立同步。
      let applyRemoteOverview = null
      const overviewShortcutsBackend = createSectionValueSync({
        section: 'overviewWidgets',
        refreshOnMount: true,
        readLocal: () => ({ shortcuts: readOverviewWidgetLayout().shortcuts }),
        writeLocal: value => applyRemoteOverview?.(value),
        hasPayload: (value) => hasOverviewLayout(value) || Array.isArray(value?.shortcuts),
        isBlank: (value) => !Array.isArray(value.shortcuts),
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
        refreshGlyph,
        // 传 hook 本身而不是快照：ModelsSection 在自己的渲染期调用它，才能随开关热更新
        // （工厂这里位于 ServicePanel 之外，拿不到它的局部 features 快照）。
        useFeatures,
      })

      // ── 面板主标签子组件（通知 / 诊断 / 备份）：正文已抽至各自功能域分片。
      const { NotificationsSection } = createNotificationsSection({ useNotifyState, useTranslation, featureEnabled })
      const { DiagnosticsSection } = createDiagnosticsSection({ rpcCall, useTranslation, controlGlyph })
      const { BackupSection } = createBackupSection({ serviceTimer, rpcCall, useTranslation, startRecovery, compareSemver, formatSessionTime })
      const { UsageSection } = createUsageSection({ useTranslation, currentUiLocale, formatShortDate, formatLocalDateTime, refreshButtonNode, UsageForecast, controlGlyph, USAGE_FORMAT_KEY, USAGE_FAILURE_DISMISS_KEY })
      const { OverviewSection } = createOverviewSection({
        ctx, serviceTimer, rpcCall, useTranslation, useElementWidth, useRefreshFeedback,
        featureEnabled, currentUiLocale, formatShortDate, formatClockTime, formatLocalDateTime,
        formatSessionTime, browseTime, refreshButtonNode, refreshCheckGlyph,
        sessionMarkdownText, sessionMarkdownLabels,
        controlGlyph, overviewGlyph, overviewLinkButton,
        cardRowWidths, gridDragProps, releaseDragCapture, deferOverview, overviewFresh,
        configSyncFailures, runtimeHistory, OverviewQuotaSnapshot,
        fetchVersionSnapshot, refreshVersionSnapshot, compareSemver, startRecovery,
        isUpgradeInFlight, setUpgradeInFlight, getRuntimeEnvState,
        canLeaveModelConfig, overviewShortcutsBackend,
        PRIMARY_TAB_LABELS, MAINTENANCE_TAB_LABELS, MAINTENANCE_TAB_FEATURES, CONFIG_TABS,
        OVERVIEW_WIDGET_DEFS, OVERVIEW_WIDGET_IDS, REQUIRED_OVERVIEW_WIDGETS,
        OVERVIEW_SHORTCUT_IDS, defaultOverviewWidgetLayout, normalizeOverviewWidgetLayout,
        writeOverviewWidgetLayout,
      })

      function ServicePanel({ settingsEntry = false } = {}) {
        const translate = useTranslation()
        const { value: features } = useFeatures()
        const [alertPolicy, setAlertPolicy] = useState(readAlertPolicy)
        const policyRef = useRef(alertPolicy)
        const savePolicy = (next) => {
          const policy = normalizeAlertPolicy(next)
          if (policy.limits.network !== policyRef.current.limits.network) lazyLoads.current.update = false
          policyRef.current = policy
          setAlertPolicy(policy)
          try { localStorage.setItem(ALERT_STORE, JSON.stringify(policy)) } catch (_) {}
        }
        const [healthError, setHealthError] = useState(null)
        const [backupDirIssue, setBackupDirIssue] = useState(false)
        const overviewStoreRef = useRef(null)
        if (overviewStoreRef.current === null) overviewStoreRef.current = { values: {}, listeners: new Set() }
        const overviewNotesRefs = useRef({ cache: { current: {} }, hostUnsupported: { current: false }, latestHostUnsupported: { current: false } }).current
        const [diagnostics, setDiagnostics] = useState(null)
        const [diagnosticsBusy, setDiagnosticsBusy] = useState(false)
        const [diagnosticsFailed, setDiagnosticsFailed] = useState(false)
        const diagnosticsRequest = useRef(null)
        const [diagnosticsLoadedAt, setDiagnosticsLoadedAt] = useState(0)
        const [permissions, setPermissions] = useState(null)
        const [permissionError, setPermissionError] = useState(null)
        const [backups, setBackups] = useState({ items: [], totalBytes: 0 })
        const [backupListReady, setBackupListReady] = useState(false)
        const [backupListRetry, setBackupListRetry] = useState(0)
        const backupDirectoryFailed = useRef(false)
        const [backupBusy, setBackupBusy] = useState(false)
        const [backupCreating, setBackupCreating] = useState(false)
        const [backupProgress, setBackupProgress] = useState(null)
        const backupProgressPercentRef = useRef(0)
        const [backupImportBusy, setBackupImportBusy] = useState(false)
        const [backupExportId, setBackupExportId] = useState(null)
        const backupExportLockRef = useRef(false)
        const [backupManualRestart, setBackupManualRestart] = useState(false)
        const [backupError, setBackupError] = useState(null)
        const [restoreCleanupPending, setRestoreCleanupPending] = useState(false)
        const [version, setVersion] = useState(null)
        const [pluginVersion, setPluginVersion] = useState(null)
        const [versionCompat, setVersionCompat] = useState(null)
        const [updateInfo, setUpdateInfo] = useState(null)
        const [usage, setUsage] = useState(null)
        // 概览独立摘要：不借用统计页的 usage 缓存，只在概览读 usage-errors（旧宿主回退只读缓存）。
        // 概览组件化卡片布局（显隐 + 顺序，localStorage 持久化）与按需自选组件状态。
        const [overviewWidgets, setOverviewWidgets] = useState(readOverviewWidgetLayout)
        const editedOverview = useRef(null)
        const [overviewLayoutReady, setOverviewLayoutReady] = useState(() => hasOverviewLayout(readStoredOverview()))
        const [overviewCustomizeOpen, setOverviewCustomizeOpen] = useState(false)
        const [quotaCustomizeOpen, setQuotaCustomizeOpen] = useState(false)
        const [quotaCanEdit, setQuotaCanEdit] = useState(false)
        const [usageBusy, setUsageBusy] = useState(false)
        const [usageError, setUsageError] = useState(null)
        // 最近一次刷新失败、但页面上仍保留同范围旧数据：单独标记为过期，不把旧值当新值。
        const [usageStale, setUsageStale] = useState(false)
        const [usageProject, setUsageProject] = useState('all')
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
        // 主图窗口：'7'=近 7 天（默认，保持既有视图）/ '14' / '30' / 'all'=宿主索引内最早日期铺到今天（含中间空日）。
        // 纯客户端口径：usage.days 本就全量下发窗口外日期，切窗零 RPC 变化；与 modelScope（模型明细口径）互相独立。
        const [tokenUnits, setTokenUnits] = useState(() => {
          try {
            const saved = localStorage.getItem(USAGE_FORMAT_KEY)
            if (saved === 'en' || saved === 'raw') return 'en'
            if (saved === 'zh') return 'zh'
          } catch (_) {}
          return null
        })
        const chineseUnits = (tokenUnits ?? currentUiLocale()) === 'zh'
        const formatTokenValue = (value) => {
          const n = Number(value)
          if (!Number.isFinite(n)) return '0'
          if (!chineseUnits) return formatCompactCount(n, { billions: true })
          if (n >= 1e8) return `${Math.round(n / 1e6) / 100}亿`
          if (n >= 1e4) return `${Math.round(n / 100) / 100}万`
          if (n >= 1e3) return `${Math.round(n / 10) / 100}千`
          return String(n)
        }
        const tokenValue = (value, id, context = '') => {
          const title = context + translate('overview.exactTokens', { value: value.toLocaleString('en-US') })
          return React.createElement('span', { className: title ? 'dshsvc-number-hint' : undefined, title, 'data-testid': id }, formatTokenValue(value))
        }
        function shareNumber(value, total) {
          if (!(total > 0) || !Number.isFinite(total) || !Number.isFinite(value) || value < 0) return null
          const pct = value / total * 100
          return pct > 0 && pct < 0.1 ? '<0.1' : String(Math.round(pct * 10) / 10)
        }
        const [activeTab, setActiveTab] = useState(() => {
          const requested = settingsEntry && consumePendingServiceTab()
          return requested || 'overview'
        })
        useEffect(() => settingsEntry ? subscribePendingServiceTab(setActiveTab) : undefined, [settingsEntry])
        const overviewCache = useRef({})
        // 维护子页状态提前声明，供按需数据加载判断当前是否仍在该子页。
        const [maintenanceTab, setMaintenanceTab] = useState('subagent')
        const panelMaintenancePage = activeTab === 'maintenance' ? normalizeMaintenanceTab(maintenanceTab, features) : null
        const lazyLoads = useRef({ version: false, update: false, backup: false, permissions: false })
        // 重启流程状态来自共享流（与设置页左列底部的专属入口同源）
        const restartFlowState = useRestartFlow()
        const runtimeEnv = useRuntimeEnv()
        const installedVersion = useInstalledVersion()
        const usageRequestPayload = { timezoneOffsetMinutes: new Date().getTimezoneOffset() }

        useEffect(() => {
          ensureSettingsNavBackendSynced()
          const applyOverview = (value) => {
            // 返回时优先保留本次编辑，即使浏览器禁止持久化也不覆盖。
            const local = editedOverview.current ?? readStoredOverview()
            const seed = !hasOverviewLayout(local) && hasOverviewLayout(value)
            const shortcuts = normalizeOverviewShortcuts(value.shortcuts ?? local?.shortcuts)
            if (!seed && JSON.stringify(local?.shortcuts ?? null) === JSON.stringify(shortcuts)) return
            const next = normalizeOverviewWidgetLayout({ ...(seed ? value : local), shortcuts })
            writeOverviewWidgetLayout(next)
            setOverviewWidgets(next)
          }
          applyRemoteOverview = applyOverview
          let mounted = true
          overviewShortcutsBackend.ensureSynced().finally(() => {
            if (mounted) setOverviewLayoutReady(true)
          })
          return () => {
            mounted = false
            if (applyRemoteOverview === applyOverview) applyRemoteOverview = null
          }
        }, [])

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
        // 统计页直接同步；概览仅在有用量卡片时延迟同步，手动刷新不受 TTL 限制。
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
              overviewCache.current.usage = Date.now()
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
            overviewCache.current.usage = null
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
            if (activeTab === 'usage' && !isHidden()) run()
          }
          if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibilityChange)
          }
          // ③ 进入边沿：首次先读缓存并折叠，之后只折叠补最新。
          const enter = () => {
            const firstEntry = !usageLoadedRef.current
            if (activeTab === 'overview' && !firstEntry && overviewFresh(overviewCache.current.usage)) return
            run(firstEntry, firstEntry)
          }
          const cancelEntry = activeTab === 'overview' ? deferOverview(1500, enter) : null
          if (!cancelEntry) enter()
          return () => {
            active = false
            usagePageActiveRef.current = false
            cancelEntry?.()
            if (cancelMidnight !== null && cancelMidnight !== undefined) cancelMidnight()
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibilityChange)
            }
          }
        }, [features.modelUsage, usageConsumerActive, activeTab])
        const retryBackupList = () => {
          if (!featureEnabled('backupMaintenance')) return
          if (lazyLoads.current.backup) return
          setBackupListRetry((tick) => tick + 1)
        }
        useEffect(() => {
          if (!featureEnabled('backupMaintenance')) {
            lazyLoads.current.backup = false
            setBackupListReady(false)
            return undefined
          }
          if (backupDirIssue) backupDirectoryFailed.current = true
          else if (backupDirIssue === null && backupDirectoryFailed.current) {
            backupDirectoryFailed.current = false
            lazyLoads.current.backup = false
          }
          if ((activeTab !== 'overview' && !(activeTab === 'maintenance' && panelMaintenancePage === 'backup')) || lazyLoads.current.backup) return undefined
          lazyLoads.current.backup = true
          setBackupError(null)
          let active = true
          let settled = false
          rpcCall('backup-list', {}).then((res) => {
            settled = true
            if (!active) return
            if (!res || res.ok === false) {
              setBackupError(translate('backup.error'))
              // 首次读取失败不能永久锁死：复位后切页回来或点重试都会重新发起。
              lazyLoads.current.backup = false
            }
            else {
              setBackupError(null)
              setBackups(res.value)
              setBackupListReady(true)
              setRestoreCleanupPending(res.value?.restoreCleanupPending === true)
            }
          }).catch(() => {
            settled = true
            if (active) {
              setBackupError(translate('backup.error'))
              lazyLoads.current.backup = false
            }
          })
          return () => {
            active = false
            if (!settled) lazyLoads.current.backup = false
          }
        }, [features.backupMaintenance, activeTab, panelMaintenancePage, backupDirIssue, backupListRetry])
        useEffect(() => {
          if (activeTab !== 'overview') setOverviewCustomizeOpen(false)
          if (activeTab !== 'quota') {
            setQuotaCustomizeOpen(false)
            setQuotaCanEdit(false)
          }
        }, [activeTab])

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



        // 按钮改走类驱动原语（svcButtonClass + SVC_PRIMITIVE_CSS），仅保留折叠行触发钮与布局常量。
        const toggle = SVC_TOGGLE_STYLE
        const row = SVC_ROW_STYLE
        const hint = SVC_HINT_STYLE
        const card = SVC_CARD_STYLE
        const displaySurface = SVC_SURFACE_STYLE
        const tabPanel = SVC_TAB_PANEL_STYLE
        const sectionTitle = SVC_SECTION_TITLE_STYLE

        const formatSize = (bytes) => {
          const value = Number(bytes)
          if (value < 1024) return value + ' B'
          if (value < 1024 * 1024) return (Math.round(value / 102.4) / 10) + ' KB'
          if (value < 1024 * 1024 * 1024) return (Math.round(value / (1024 * 1024) * 10) / 10) + ' MB'
          return (Math.round(value / (1024 * 1024 * 1024) * 10) / 10) + ' GB'
        }
        // 只在分子分母都可信、分母为正时才算占比；至多一位小数、去尾零。
        const formatSharePct = (numerator, denominator) => {
          const value = shareNumber(numerator, denominator)
          return value === null ? null : `${value}%`
        }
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
          if (check.id === 'dsh-home' && check.status === 'ok') return detail === 'ACL' ? translate('permissions.windowsHome') : translate('health.detail.dsh-home.ok', { mode: detail })
          if (check.id === 'backup-storage') {
            const [count = '0', size = '0'] = detail.split(':')
            return Number(count) === 0
              ? translate('health.detail.backup-storage.empty')
              : translate('health.detail.backup-storage.ok', { count, size: formatSize(size) })
          }
          if (check.id === 'tar' && check.status === 'ok') return translate('health.detail.tar.ok')
          if (check.id === 'permissions' && detail === 'windows') return translate('permissions.windowsOk')
          if (check.id === 'permissions' && /^(credentialExposed|credentialDenied|homeDenied)/.test(detail)) return riskMessage(detail.split(','))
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
        const windowsAcl = permissions?.platform === 'win32'
        const riskMessage = risks => risks.map(key => translate(`permissions.${key}`)).join(' ')
        const permissionAbnormal = windowsAcl ? permissions.risks?.length || 0 : permissions && permissions.supported === true
          ? permissions.items.filter((item) => item.writable === false).length
          : 0
        const permissionWarning = windowsAcl ? riskMessage(permissions.risks || []) : translate('permissions.summary.warning', { count: permissionAbnormal })

        // 保留面板状态和钩子顺序，只构建当前页的图表、列表和操作区。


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
        const overviewNeedsQuota = overviewLayoutReady && visiblePrimaryTab === 'overview' && overviewWidgets.enabled.quota && features.quotaLookup !== false
        useQuotaPageRefresh(visiblePrimaryTab === 'quota' || overviewNeedsQuota ? visiblePrimaryTab : null)
        const visibleMaintenanceTab = normalizeMaintenanceTab(maintenanceTab, features)
        const visibleModelsTab = visibleModelTabs.some((item) => item.id === modelsTab) ? modelsTab : (visibleModelTabs[0]?.id ?? null)
        const quotaTab = visiblePrimaryTab === 'quota'
        const customizeOpen = quotaTab ? quotaCustomizeOpen : overviewCustomizeOpen
        const setCustomizeOpen = quotaTab ? setQuotaCustomizeOpen : setOverviewCustomizeOpen
        const customizeLabel = translate(customizeOpen ? 'overview.customize.done' : 'overview.customize.button')
        const customizeToggle = visiblePrimaryTab === 'overview' || (quotaTab && quotaCanEdit)
          ? React.createElement('button', {
              type: 'button',
              'data-testid': quotaTab ? 'quota-reorder-toggle' : 'overview-customize-toggle',
              'aria-expanded': String(customizeOpen),
              className: 'dshsvc-overview-customize-btn',
              title: customizeLabel,
              'aria-label': customizeLabel,
              onClick: () => setCustomizeOpen((open) => !open),
            }, customizeGridGlyph(), React.createElement('span', null, customizeLabel))
          : null
        const tabContent = visiblePrimaryTab === 'overview'
          ? React.createElement(OverviewSection, {
              features, alertPolicy, policyRef, savePolicy,
              overviewStoreRef, overviewNotesRefs, overviewCache, lazyLoads,
              overviewWidgets, setOverviewWidgets, editedOverview, overviewLayoutReady, setOverviewLayoutReady,
              overviewCustomizeOpen, setOverviewCustomizeOpen,
              healthError, setHealthError, setBackupDirIssue,
              diagnostics, diagnosticsFailed, diagnosticsLoadedAt,
              permissions, permissionError, permissionAbnormal, permissionWarning,
              diagnosticDetail,
              backups, backupListReady, backupBusy, backupError, restoreCleanupPending,
              version, setVersion, pluginVersion, setPluginVersion, setVersionCompat,
              updateInfo, setUpdateInfo, installedVersion, runtimeEnv, restartFlowState,
              usage, usageBusy, usageError, usageStale, usageLoadedRef, usageSyncRef, usageProject,
              chineseUnits, formatTokenValue, tokenValue, formatSharePct, formatSize, shareNumber,
              visibleModelTabs, maintenanceTabs,
              setActiveTab, selectMaintenanceTab, setModelsTab, setConfigTab,
              card, hint, row, toggle, sectionTitle,
            })
          : visiblePrimaryTab === 'usage'
            ? React.createElement(UsageSection, { features, usage, usageBusy, usageError, usageStale, refreshUsage, usageProject, setUsageProject, chineseUnits, setTokenUnits, formatTokenValue, tokenValue, formatSharePct, card, hint, row, toggle })
            : visiblePrimaryTab === 'quota'
              ? React.createElement(RemoteQuotaCard, { editing: quotaCustomizeOpen, onEditingChange: setQuotaCustomizeOpen, onCanEditChange: setQuotaCanEdit })
            : visiblePrimaryTab === 'models'
              // SubagentSection 是 apply 内后置的函数声明；此处只在渲染期求值，不受声明顺序影响。
              ? React.createElement(ModelsSection, { SubagentSection, FallbackSection: mainModelFallback.SettingsSection, embedded: true, activeTab: visibleModelsTab, onTabChange: setModelsTab })
            : visiblePrimaryTab === 'maintenance'
              ? (visibleMaintenanceTab === null
                  ? React.createElement('div', { 'data-testid': 'maintenance-empty', style: displaySurface }, translate('maintenance.empty'))
                  : visibleMaintenanceTab === 'diagnostics'
                    ? React.createElement(DiagnosticsSection, { features, diagnostics, diagnosticsBusy, diagnosticsFailed, runDiagnostics, permissions, setPermissions, permissionError, setPermissionError, windowsAcl, permissionAbnormal, permissionWarning, diagnosticDetail, versionCompat, card, displaySurface, hint, sectionTitle })
                    : visibleMaintenanceTab === 'restart'
                      ? React.createElement(RestartSection, { showTitle: settingsEntry })
                      : visibleMaintenanceTab === 'backup'
                        ? React.createElement(BackupSection, { features, backups, setBackups, backupListReady, backupBusy, setBackupBusy, backupCreating, setBackupCreating, backupProgress, setBackupProgress, backupProgressPercentRef, backupImportBusy, setBackupImportBusy, backupExportId, setBackupExportId, backupExportLockRef, backupManualRestart, setBackupManualRestart, backupError, setBackupError, restoreCleanupPending, setRestoreCleanupPending, retryBackupList, version, updateInfo, runtimeEnv, formatSize, shareNumber, card, hint })
                        : visibleMaintenanceTab === 'cleanup'
                          ? React.createElement(CleanupSection, null)
                        : visibleMaintenanceTab === 'skills'
                          ? React.createElement(SkillsSection, null)
                          : visibleMaintenanceTab === 'subagent'
                            ? React.createElement(SubagentSection, null)
                            : React.createElement(SessionsSection, null))
            : configTab === 'notifications'
              ? React.createElement('div', { 'data-testid': 'config-notifications-page', style: card },
                  React.createElement(NotificationsSection, { settingsEntry, features, hint, sectionTitle }),
                  ...(features.taskNotifications === false ? [React.createElement('p', { key: 'notify-off-hint', style: Object.assign({}, hint, { marginTop: '8px' }) }, translate('config.notificationsDisabled'))] : []))
              : configTab === 'alerts'
                ? React.createElement(AlertSettings, { policy: alertPolicy, save: savePolicy, translate, formatTime: formatLocalDateTime, surface: displaySurface, heading: sectionTitle, hint })
              : configTab === 'navOrder'
                ? React.createElement(SettingsNavOrderSection, null)
                // FeatureGroups 的根不带卡式内边距（官方插件卡共用该组件），配置页在这里补上，
                // 使本页首块与其它页一样从 tab-panel 内容顶开始（原先靠 marginTop:10px 下沉 10px）。
                : React.createElement('div', { style: card },
                    React.createElement(FeatureGroups, null))
        const tabWarning = warningTabs.length > 0 ? React.createElement('div', { role: 'alert', style: { marginBottom: '12px', padding: '11px 13px', borderRadius: '8px', background: 'rgba(198,128,0,0.16)', border: '1px solid rgba(198,128,0,0.48)' } },
            React.createElement('div', { style: { fontSize: '13px', fontWeight: 700 } }, translate('tabs.alert.title')),
            React.createElement('div', { style: Object.assign({}, hint, { marginTop: '3px' }) }, translate('tabs.alert.body', { tabs: warningTabs.join(translate('tabs.alert.join')) }))) : null
        const primaryList = React.createElement(SvcTabs, {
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
            })
        const secondaryLists = [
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
              : null,
        ].filter(Boolean)
        const primaryNav = React.createElement('nav', { className: 'dshsvc-navigation', 'aria-label': translate('nav.label') },
          React.createElement('div', { className: 'dshsvc-nav-row' }, primaryList, customizeToggle), ...secondaryLists)
        const content = [
          // 页面头部：标题随当前页切换（标签词条复用），描述见 PAGE_DESCRIPTIONS；
          React.createElement(SvcPageHeader, {
            title: settingsEntry ? translate(visiblePrimaryTab === 'maintenance' && visibleMaintenanceTab === 'backup' ? 'backup.title' : PRIMARY_TAB_LABELS[visiblePrimaryTab]) : null,
            description: PAGE_DESCRIPTIONS[visiblePrimaryTab] !== undefined ? translate(PAGE_DESCRIPTIONS[visiblePrimaryTab]) : null,
          }),
          React.createElement('div', { 'data-testid': 'tab-panel', style: tabPanel }, tabContent),
        ]
        const rootProps = { 'data-testid': 'service-panel-root', 'data-dshsvc-root': '', 'data-dshsvc-page': visiblePrimaryTab, className: 'dshsvc-page' }
        if (settingsEntry) return React.createElement('div', rootProps, tabWarning, primaryNav, ...content)
        const subPage = visiblePrimaryTab === 'maintenance' ? visibleMaintenanceTab : visiblePrimaryTab === 'models' ? visibleModelsTab : visiblePrimaryTab === 'configuration' ? configTab : ''
        return React.createElement('div', rootProps, primaryNav,
          React.createElement('div', { className: 'dshsvc-service-body', key: visiblePrimaryTab + ':' + subPage }, tabWarning, ...content))
      }

      // ── 输入栏通知铃铛：正文已迁入 src/client/notification-service.js。
      const { InlineNotifyBell } = createInlineNotifyBell({ useNotifyState, useTranslation })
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
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register(
        { name: 'plugins.bundle.config', key: '@gehennawu/dsh-service' },
        (props) => props?.view === 'page' ? React.createElement(FeatureSettingsCard, null) : null,
      ))
      // ── 侧栏主面板（P1，功能开关 sidebarPanel 默认开）──────────────────
      // 三道门（功能开关 / layout 服务 / sidebar.panellist 槽）全过才成对注册
      // main 与 sidebar.panellist；声明、注销顺序与页面壳见 src/client/main-panel.js。
      // 构造失败只记告警：加载期异常会让活体用户的插件客户端半整体失效。
      let mainPanel = null
      try {
        mainPanel = createMainPanel({ ctx, t, ServicePanel, ThemeToggle, featureEnabled })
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
      let pendingServiceTab = null
      const pendingServiceTabListeners = new Set()
      const consumePendingServiceTab = () => {
        const next = pendingServiceTab
        pendingServiceTab = null
        return next && Date.now() < next.expires ? next.tab : null
      }
      const subscribePendingServiceTab = (listener) => {
        pendingServiceTabListeners.add(listener)
        return () => pendingServiceTabListeners.delete(listener)
      }
      const navigateServiceSection = (targetTab) => {
        pendingServiceTab = null
        if (pendingServiceTabListeners.size) {
          if (!canLeaveModelConfig()) return
          for (const listener of pendingServiceTabListeners) listener(targetTab)
          return
        }
        try {
          const nav = resolveSettingsNav()
          if (!nav) return
          const buttons = Array.from(nav.querySelectorAll('button, [role="tab"]')).filter(btn =>
            !btn.disabled && !btn.hidden && btn.style?.display !== 'none' && !btn.closest?.('[hidden], [aria-hidden="true"]') &&
            (!btn.getClientRects || btn.getClientRects().length > 0))
          const byLabel = label => buttons.find(btn => (btn.textContent || '').trim() === label)
          const shortcut = targetTab === 'quota' && byLabel(t('tabs.quota'))
          if (shortcut) { shortcut.click(); return }
          const service = byLabel(t('nav.label'))
          if (service) {
            pendingServiceTab = { tab: targetTab, expires: Date.now() + 2000 }
            service.click()
          }
        } catch (_) { pendingServiceTab = null }
      }
      const { mount: mountProviderCardQuota } = createProviderCardQuotaExtension({
        ctx,
        t,
        useTranslation,
        featureEnabled,
        featureScope,
        quotaStore,
        quotaExtractBalance,
        quotaWindowDisplayLabel,
        quotaWindowPartsText,
        quotaWindowValueText,
        formatClockTime,
        navigateServiceSection,
      })
      ctx.effect(() => mountProviderCardQuota() || (() => {}), 'dsh-service provider-card quota')

      ctx.slots.inject('settings.section', () => {
        const disposePanel = ctx.slots.register(
          { name: 'settings.section', id: 'dsh-service', order: 99, label: () => t('nav.label') },
          () => React.createElement(ServicePanel, { settingsEntry: true }),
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
      groupTitleSelector: MENU_GROUP_TITLE_SELECTOR,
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
