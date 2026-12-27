// 客户端半分片：移动端适配引擎（v0.30）。
// 分片不是模块——与 src/client.js 等按 scripts/client-source.mjs 清单拼接成同一个
// factory 作用域；缩进保留自 apply 体的搬运原深，terser 产物不受影响。
// 原 apply 内「常量 + 样式表 + 引擎」整段迁出；闭包捕获改为显式参数
// { ctx, t, featureEnabled, createConversationNav }，调用点在 apply.js。

      // ─── 移动端适配引擎（v0.30）─────────────────────────────────────────
      // 断点与官方外壳一致取 <1024px（AppFrame 的 SIDEBAR_AUTO_COLLAPSE）。
      // 全部规则作用域于 html[data-dshsvc-mobile] 属性下；抽屉开合走官方
      // ctx.layout 服务，不重挂宿主 DOM。桌面 ≥1024px 或功能关闭时零效果。
      const MOBILE_ACTIVE_QUERY = '(max-width: 1023px)'
      const MOBILE_DEBUG_PARAM = 'dshsvc-mobile-debug'
      // —— 滑动沉浸（v0.36）：方向手势藏「会话头部 + composer 座」，把手/上滑/到底回显。
      // 全部走官方属性钩子（[data-conversation-scroll]、[data-composer-seat]、[data-phase]），
      // 不依赖类哈希，外壳升级零漂移。
      const IMMERSIVE_HIDE_PX = 64        // 累计下滑越过此值 → 隐藏（位移按手势窗口内连续累加）
      const IMMERSIVE_SHOW_PX = 24        // 上滑回显阈值：更小的迟滞带，避免阅读翻页闪烁
      const IMMERSIVE_BOTTOM_PX = 80      // 距底小于此值且是用户手势 → 强制回显
      const IMMERSIVE_DELTA_CAP_PX = 200  // 单事件位移上限：scrollTo 跳变不算手势
      const IMMERSIVE_ACC_CLAMP_PX = 240  // 累加器饱和界：防止极端长滑程数值无意义膨胀
      const IMMERSIVE_MIN_SCROLLABLE_PX = 24
      const GESTURE_WINDOW_MS = 800       // touchstart/move/wheel 后的有效窗口；窗口外一律视为程序化滚动
      // —— 边缘手势开合抽屉（2026-09 用户点名；真机返工第三轮）——
      // 系统手势竞争：iOS Safari / Android Edge|Chrome 的「边缘滑动=返回」会抢走
      // 从物理边缘起滑的触摸。四条缓解：开启追踪对齐关闭手势的任意起点语义
      // （真机第三轮用户点名：贴边限制太严，滑动范围大了失败）；touchcancel 用
      // 取消事件最终触点按放宽阈值补完；快速短拂补完（类原生抽屉速度语义）；
      // debug 芯片边缘遥测（?dshsvc-mobile-debug=1，真机定位用）。
      // 补完只作用于【贴边起滑】的开启追踪：系统手势竞争只存在于屏幕边缘，
      // 非贴边起点走完整触发阈即可；关闭路径不放大（不扰动已验证行为）。
      const EDGE_ZONE_PX = 32             // 贴边判定带（仅决定是否享有放宽补完，不再限制 arm）
      const EDGE_TRIGGER_PX = 56          // 水平位移触发阈值（触摸存活期间的完整触发）
      const EDGE_CANCEL_PX = 6            // touchcancel 补完阈值：系统接管时已达此横移即完成动作（
                                          // 6px 起判：静止触被取消 dx≈0 不命中，纵向滚动接管被斜率检查拒绝）
      const EDGE_SLANT_PX = 12            // 纵向主导作废阈：|dy|>|dx| 且超过此值即放弃（滚动优先）
      const EDGE_FLICK_PX = 32            // 快速短拂补完阈值（touchend；仅贴边起滑的开启追踪）
      const EDGE_FLICK_MS = 260           // 快速短拂的时长上限（起触到抬手）
      const MOBILE_CSS = `
/* 侧栏/详情列改 absolute 后会退出 grid 排版流，中列会被自动放置进第 1 轨
   （0px）而整屏变黑 —— 三列必须用 grid-column 显式钉位，绝不依赖子元素顺序。 */
html[data-dshsvc-mobile] [data-dshsvc-frame] { grid-template-columns: 0px minmax(0, 1fr) 0px !important; }
/* 0.1.5+ 右栏列（rightbarCol）：官方右栏自有窄屏语义（<768 开=浮层全屏 portal 到
   body，闭=0 轨），第三轨改 auto 让官方宽度生效——钉 0px 会把 push 态面板挤没。
   :has 特异性高于上一条，天然覆盖；旧宿主无 rightbar 标记时仍走 0px 模板。 */
html[data-dshsvc-mobile] [data-dshsvc-frame][data-dshsvc-has-rightbar] { grid-template-columns: 0px minmax(0, 1fr) auto !important; }
html[data-dshsvc-mobile] [data-dshsvc-sidebar] { grid-column: 1 !important; grid-row: 1 !important; }
html[data-dshsvc-mobile] [data-dshsvc-center] { grid-column: 2 !important; grid-row: 1 !important; }
html[data-dshsvc-mobile] [data-dshsvc-details] { grid-column: 3 !important; grid-row: 1 !important; }
html[data-dshsvc-mobile] [data-dshsvc-rightbar] { grid-column: 3 !important; grid-row: 1 !important; }
/* 侧栏/详情列 → overlay 抽屉。两条铁律：
   ① 隐藏禁用 transform —— 设置模态（未 portal）长在本列子树里，
      transform 会成为其 fixed 定位的包含块；
   ② 离屏偏移必须用 vw 长度而非百分比 —— 这些列带显式 grid-column 钉位
      （修中列黑屏所需），绝对定位子项的包含块会变成那格 grid area（0px 宽），
      百分比对 0 取值全变 0，元素被超约束解算推回屏内盖住会话。 */
html[data-dshsvc-mobile] [data-dshsvc-sidebar] {
  position: absolute !important;
  top: 0 !important;
  bottom: 0 !important;
  left: calc(-100vw - 24px) !important;
  /* 外壳 sidebar slot 的原生展开内容固定 280px；外层也必须同宽，否则右侧
     会露出一条只有 sidebarCol 背景、没有内容的空带。窄于 280px 时按视口裁切。 */
  width: min(100vw, 280px) !important;
  border-right: none !important;
  z-index: 32;
  transition: left var(--ds-transition-duration-slow, .25s) var(--ds-ease-in-out, ease);
}
html[data-dshsvc-mobile] [data-dshsvc-frame]:not([data-sidebar-collapsed]) [data-dshsvc-sidebar] {
  left: 0 !important;
  box-shadow: 8px 0 32px rgba(0, 0, 0, .22);
}
/* 详情列（预览/文件树）→ 移动端永久离屏。官方 computeColumns 在窄视口恒为
   0 宽（原生手机本就不显示该列），抽屉化只会用空态盖住会话且关闭路径
   与 backdrop/抽屉状态纠缠（真机反馈）。引擎在激活与属性观察时会自愈式
   closeDetails()，保证 store 也是干净的关闭态。 */
html[data-dshsvc-mobile] [data-dshsvc-details] {
  position: absolute !important;
  top: 0 !important;
  bottom: 0 !important;
  right: calc(-100vw - 24px) !important;
  width: min(92vw, 420px) !important;
  z-index: 30;
}
/* 模态 → 全屏面板：外壳 portal 根是 fixed inset:0 flex 容器（无 transform，
   无 containing-block 陷阱），dialog 改 absolute 四边拉满即可。
   真机反馈：底部 sheet 顶部留空难看 → 顶部贴顶、圆角归零；
   刘海/home 条遮挡由 dialog 自身 env() padding 补回。
   0.2.2-alpha.3 起侧栏抽屉本身也是 role="dialog" aria-modal（SidebarRoot drawer 态），
   必须排除：否则抽屉被套上全屏几何（absolute/overflow/env padding/圆角归零），
   在刘海机型上还会被 padding-top 顶下去。老宿主抽屉无 dialog 语义、:not 恒真。 */
html[data-dshsvc-mobile] div[role="presentation"]:has(> [role="dialog"][aria-modal="true"]) {
  padding: 0 !important;
}
html[data-dshsvc-mobile] [role="dialog"][aria-modal="true"]:not([data-shortcut-modal="sidebar"]) {
  position: absolute !important;
  top: 0 !important;
  right: 0 !important;
  bottom: 0 !important;
  left: 0 !important;
  margin: 0 !important;
  width: 100% !important;
  max-width: none !important;
  max-height: none !important;
  height: 100% !important;
  border-radius: 0 !important;
  overflow: hidden auto !important;
  flex-direction: column !important;
  padding-top: env(safe-area-inset-top, 0px) !important;
  padding-bottom: env(safe-area-inset-bottom, 0px) !important;
}
/* 插件市场（dshmarket）在 ≤560px 媒体查询里把设置导航 display:none 藏掉
   独占面板（其自有 CSS：[role=dialog]:has([data-dsh-market-root])>nav），
   手机上会把用户困在市场分区 —— 用更高优先级把横滑标签条顶回来。 */
html[data-dshsvc-mobile] [role="dialog"]:has([data-dsh-market-root]) > nav { display: flex !important; }
/* 设置页标签条：nav 从 188px 竖列变顶部横滑条（宽度与列向必须显式推翻）。
   右侧留 52px 给钉到角落的关闭钮。
   0.2.2-alpha.3 起侧栏抽屉也是 role="dialog"，其 nav（hHd-Xa_panelList 插件/自动化
   任务/更多）会被这条规则压成横排 45px 高并裁掉末项——必须排除抽屉，只作用于
   真正的设置/模态面板。 */
html[data-dshsvc-mobile] [role="dialog"]:not([data-shortcut-modal="sidebar"]) nav {
  flex-direction: row !important;
  align-items: center !important;
  gap: 6px !important;
  width: auto !important;
  flex: none !important;
  padding: 8px 52px 0 12px !important;
  overflow-x: auto !important;
  overflow-y: hidden !important;
  border-right: none !important;
  border-bottom: 1px solid var(--dsw-alias-border-l2);
}
html[data-dshsvc-mobile] [role="dialog"]:not([data-shortcut-modal="sidebar"]) nav > div { flex: none !important; }
/* 0.2.2-alpha.2 触摸横滑修复：官方 .navList 自带 overflow-y:auto；插件改成横排后，
   浏览器把「visible 轴」提升为 auto ⇒ navList 自己也成了横滚容器（scrollW==clientW）。
   触摸手势会被这个不能滚的嵌套容器吃掉，表现为 nav 可程序化滚动、手指拖不动。
   手机上把 navList 的滚动语义交还给外层 nav（nav 才是唯一横滚容器）。 */
html[data-dshsvc-mobile] [role="dialog"] [class*="navList"] {
  flex-direction: row !important;
  overflow: visible !important;
  overflow-x: visible !important;
  overflow-y: visible !important;
}
html[data-dshsvc-mobile] [role="dialog"] [class*="navCell"] { white-space: nowrap !important; flex: none !important; }
/* 关闭钮钉到设置页右上角并压到面板顶层（原生在内容区头行、导航条下方，
   会被横滑条/内容重叠遮挡——用户点名要顶层）；加不透明圆形底衬保证任何
   内容上都可辨识，底衬与钮同节点、随之置顶。类哈希 VOzbGW_ 取自
   dsh-client-ui-settings-general SettingsRoot.module.css（rc.2），升级需复核 */
html[data-dshsvc-mobile] [role="dialog"][aria-modal="true"] [class*="VOzbGW_close"] {
  position: absolute !important;
  top: calc(env(safe-area-inset-top, 0px) + 9px) !important;
  right: 10px !important;
  z-index: 60;
  background-color: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1)) !important;
  border: 1px solid var(--dsw-alias-border-l2) !important;
  border-radius: 999px !important;
  corner-shape: round !important;
  box-shadow: var(--dsw-shadow-lv2, 0 4px 12px rgba(0, 0, 0, .12)) !important;
}
/* 设置内容列利用率：手机全屏后内容仍被
   宿主 options 24px → 插件看板卡 12px → 汇总小卡 10px 的多层内边距套娃收窄
   （单侧 ~46px、约一成屏宽）。只收紧间距不动物料：options 是宿主滚动容器、
   全分区生效（24→14）；看板/图表卡按 testid 收紧；汇总行禁折行——label/value
   两个 span 在窄卡会被 flex 按比例收缩成 40~70px 盒子导致短标签折行
   （2026-09-18 真机 360/390px 实测），nowrap 后装不下时值列省略兜底。 */
html[data-dshsvc-mobile] [class*="VOzbGW_options"] { padding: 0 14px 18px !important; }
/* 设置页头行给钉在右上角的关闭钮留位：官方 actions（「打开配置文件」等）原本贴到
   right:14px，被 28px 关闭钮压住（真机截图文字被 X 盖住）。 */
html[data-dshsvc-mobile] [role="dialog"][aria-modal="true"] [class*="VOzbGW_header"] {
  padding-right: 48px !important;
}
/* 备份页（维护 → 备份维护）：手机上行内「文件名 + 导出/恢复/删除」并排会把文件名
   压到 ~120px（overflow-wrap:anywhere 折成 4 行）。改为上下两段：信息整行、操作
   整行三等分；版本徽标不折行；工具栏的创建/导入也等宽铺满。 */
html[data-dshsvc-mobile] [data-testid="backup-toolbar-actions"] {
  flex: 1 1 100% !important;
  min-width: 0 !important;
}
html[data-dshsvc-mobile] [data-testid="backup-toolbar-actions"] > button,
html[data-dshsvc-mobile] [data-testid="backup-toolbar-actions"] > label {
  flex: 1 1 0 !important;
  min-width: 0 !important;
  justify-content: center !important;
}
html[data-dshsvc-mobile] [data-testid^="backup-row-"] > div:first-child {
  flex-wrap: wrap !important;
  row-gap: 8px !important;
}
html[data-dshsvc-mobile] [data-testid^="backup-row-"] > div:first-child > div:first-child {
  flex: 1 1 100% !important;
  align-items: flex-start !important;
  min-width: 0 !important;
}
html[data-dshsvc-mobile] [data-testid^="backup-row-"] > div:first-child > div:first-child > div:first-child {
  font-size: 12px !important;
  line-height: 1.35 !important;
}
html[data-dshsvc-mobile] [data-testid^="backup-row-"] > div:first-child > div:last-child {
  flex: 1 1 100% !important;
  display: flex !important;
  gap: 8px !important;
}
html[data-dshsvc-mobile] [data-testid^="backup-row-"] > div:first-child > div:last-child:empty { display: none !important; }
html[data-dshsvc-mobile] [data-testid^="backup-row-"] > div:first-child > div:last-child > button {
  flex: 1 1 0 !important;
  min-width: 0 !important;
  min-height: 32px !important;
  justify-content: center !important;
}
html[data-dshsvc-mobile] [data-testid^="backup-row-version-"] { white-space: normal !important; overflow-wrap: anywhere; }
/* 会话管理（维护 → 会话管理）条目行：一行放「标题 + 标签 + 操作钮」，meta 独占
   下一行整行。此前左右两栏并排会把信息列压到 126px（已归档行 4 个钮），长 cwd 溢出
   到按钮底下；改成通栏等宽大按钮又太重。做法：行改 2×2 栅格（title|actions /
   meta 跨两列），信息列 display:contents 把标题行与 meta 提升为栅格项；操作组紧凑
   （11.5px / 26px 高）贴右上角；标题单行省略、标签不缩；meta 任意断点整行展示。
   工具栏 6 列栅格：筛选三枚各占 2 列（等于分段控件），排序 + 刷新 + 批量选择一行；
   批量按钮缺席（详情/搜索态）时排序与刷新按 4:2 铺满，不留下空格。 */
html[data-dshsvc-mobile] [data-dshsvc-session-row] {
  display: grid !important;
  grid-template-columns: minmax(0, 1fr) auto !important;
  grid-template-areas: "title actions" "meta meta" !important;
  column-gap: 8px !important;
  row-gap: 2px !important;
  align-items: center !important;
  padding: 9px 8px !important;
}
/* 批量态：行首勾选框独占一列（跨两行），标题/meta 让到右侧；操作组不存在。 */
html[data-dshsvc-mobile] [data-dshsvc-session-row]:has([data-testid^="sessions-select-"]) {
  grid-template-columns: auto minmax(0, 1fr) !important;
  grid-template-areas: "check title" "check meta" !important;
}
html[data-dshsvc-mobile] [data-dshsvc-session-info] { display: contents !important; }
html[data-dshsvc-mobile] [data-dshsvc-session-info] > div { display: contents !important; }
/* 标题行（标题 + 标签）：单行、标题可省略、标签保持原宽。 */
html[data-dshsvc-mobile] [data-dshsvc-session-info] > div > div:first-child {
  grid-area: title !important;
  flex-wrap: nowrap !important;
  min-width: 0 !important;
}
html[data-dshsvc-mobile] [data-dshsvc-session-info] > div > div:first-child > span:not([data-testid^="sessions-title-"]) { flex: 0 0 auto !important; }
html[data-dshsvc-mobile] [data-testid^="sessions-title-"] {
  flex: 0 1 auto !important;
  min-width: 0 !important;
  display: block !important;
  white-space: nowrap !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  line-height: 1.35 !important;
}
html[data-dshsvc-mobile] [data-testid^="sessions-meta-"] {
  grid-area: meta !important;
  margin-top: 0 !important;
  overflow-wrap: anywhere !important;
  word-break: break-word !important;
  white-space: normal !important;
  line-height: 1.5 !important;
  max-width: 100% !important;
}
/* 操作组：紧凑小钮、贴右上角（栅格第一行右列），不拉通栏。 */
html[data-dshsvc-mobile] [data-dshsvc-session-actions] {
  grid-area: actions !important;
  flex: 0 0 auto !important;
  width: auto !important;
  flex-wrap: nowrap !important;
  align-self: center !important;
  justify-content: flex-end !important;
  gap: 4px !important;
}
html[data-dshsvc-mobile] [data-dshsvc-session-actions] > button {
  flex: 0 0 auto !important;
  min-width: 0 !important;
  min-height: 26px !important;
  padding: 2px 8px !important;
  font-size: 11.5px !important;
  line-height: 1.2 !important;
  justify-content: center !important;
  white-space: nowrap !important;
}
html[data-dshsvc-mobile] [data-dshsvc-session-info] > [data-testid^="sessions-select-"] {
  grid-area: check !important;
  align-self: center !important;
}
/* ≤360px：四个钮并排会把标题挤到 2 字；操作组改成 2 列小网格（2×2 / 2+1），
   宽度固定为两钮宽，把剩余宽度留给标题与标签。 */
@media (max-width: 360px) {
  html[data-dshsvc-mobile] [data-dshsvc-session-actions] {
    display: grid !important;
    grid-template-columns: repeat(2, minmax(0, auto)) !important;
    flex-wrap: nowrap !important;
  }
  /* 操作组两行时行内改顶部对齐：标题/标签与第一行按钮同顶，不被居中到两行之间。 */
  html[data-dshsvc-mobile] [data-dshsvc-session-row] { align-items: start !important; }
}
html[data-dshsvc-mobile] [data-testid="sessions-toolbar"] {
  display: grid !important;
  grid-template-columns: repeat(6, minmax(0, 1fr)) !important;
  gap: 8px !important;
  align-items: center !important;
}
html[data-dshsvc-mobile] [data-testid="sessions-toolbar"] > button[data-testid^="sessions-filter-"] { grid-column: span 2 !important; }
html[data-dshsvc-mobile] [data-testid="sessions-toolbar"] > select { grid-column: span 3 !important; width: 100% !important; min-width: 0 !important; }
html[data-dshsvc-mobile] [data-testid="sessions-toolbar"] > button[data-testid="sessions-refresh"] { grid-column: span 1 !important; }
/* 320px 档栅格单列只剩 ~41px，刷新钮默认左右 10px 内边距会把「刷新」挤成两行
   （真机截图确认），收紧内边距并禁折行。 */
html[data-dshsvc-mobile] [data-testid="sessions-toolbar"] > button[data-testid="sessions-refresh"] {
  padding-left: 6px !important;
  padding-right: 6px !important;
  white-space: nowrap !important;
}
html[data-dshsvc-mobile] [data-testid="sessions-toolbar"] > button[data-testid="sessions-batch-toggle"] { grid-column: span 2 !important; }
html[data-dshsvc-mobile] [data-testid="sessions-toolbar"]:not(:has(> [data-testid="sessions-batch-toggle"])) > select { grid-column: span 4 !important; }
html[data-dshsvc-mobile] [data-testid="sessions-toolbar"]:not(:has(> [data-testid="sessions-batch-toggle"])) > button[data-testid="sessions-refresh"] { grid-column: span 2 !important; }
html[data-dshsvc-mobile] [data-testid="sessions-search-row"] > div[data-testid="sessions-search-field"] {
  flex: 1 1 200px !important;
  min-width: 0 !important;
}
html[data-dshsvc-mobile] [data-testid="sessions-search-row"] > label { flex: 0 0 auto !important; }
/* 窄屏（≤430px）：两个「仅…」限定并排时搜索框独占一行——否则第二个限定会
   单独掉到下一行左对齐，看起来像漏排。只有一个限定时（已归档视图）保持同排，
   避免多出一行只有一个复选框。 */
@media (max-width: 430px) {
  html[data-dshsvc-mobile] [data-testid="sessions-search-row"]:has(> label:nth-of-type(2)) > div[data-testid="sessions-search-field"] { flex: 1 1 100% !important; }
}
html[data-dshsvc-mobile] [data-testid="usage-statistics-region"] { padding: 8px !important; }
html[data-dshsvc-mobile] [data-testid="usage-chart"] { padding: 18px 8px 2px !important; }
html[data-dshsvc-mobile] [data-testid^="usage-summary-"] { column-gap: 8px !important; }
html[data-dshsvc-mobile] [data-testid^="usage-summary-"] { flex-wrap: wrap; }
html[data-dshsvc-mobile] [data-testid^="usage-summary-"] > span:last-child {
  min-width: 0 !important;
  margin-inline-start: auto;
  overflow-wrap: anywhere;
  text-align: end;
}
/* 设置/任意模态打开时藏抽屉钮：由合并节流观察器写入 html[data-dshsvc-modal-open]，
   避免全局祖先伪类匹配在流式输出与 DOM 变化时触发全树样式失效。 */
html[data-dshsvc-mobile][data-dshsvc-modal-open] [data-dshsvc-fab] {
  display: none !important;
}
/* 0.2.2-alpha.3 起官方把 shell.leading 座从「macOS 折叠专用」扩成「所有抽屉态」，
   web 窄屏头部会渲染原生抽屉钮（data-sidebar-opener）。由状态属性 data-dshsvc-native-opener
   驱动 FAB 让位，避免全局祖先伪类匹配开销；老宿主无该属性，FAB 照常。 */
html[data-dshsvc-mobile][data-dshsvc-native-opener] [data-dshsvc-fab] {
  display: none !important;
}
/* 0.2.2-alpha.3 官方自带抽屉遮罩（data-sidebar-mask）：由状态属性 data-dshsvc-native-mask
   驱动隐藏插件自有 backdrop，避免两层遮罩叠加。 */
html[data-dshsvc-mobile][data-dshsvc-native-mask] [data-dshsvc-backdrop] {
  display: none !important;
}
/* composer 底行单行紧凑：收紧间距与左右内边距，换出可用宽度。
   类哈希 uV2eYG_/Sh0Q9G_/pXSMma_ 取自 dsh-client-ui-conversation composer
   （rc.2，0.1.6-alpha.1 漂移至 JObwrW_ 并存），升级需复核。 */
/* 0.2.2-alpha.2 起官方 observeControlRow 用「行内容宽 ≥ 子项宽度和 + gap」判定
   模型钮是否收成 compact：expanded 状态差 4px 就整块收掉模型名（480 档实测
   available 437 / needed 441，模型名凭空消失只剩思考等级）。手机端把行内边距
   10→8、列间距 4→2、控制组间距 6→4，多让出 ~10px：短名模型恢复完整展示，
   真正放不下的长名/窄屏仍由官方逻辑收缩。 */
html[data-dshsvc-mobile] [class*="uV2eYG_row"] {
  column-gap: 2px !important;
  padding-left: 8px !important;
  padding-right: 8px !important;
}
html[data-dshsvc-mobile] [class*="uV2eYG_tools"],
html[data-dshsvc-mobile] [class*="uV2eYG_modes"] { gap: 6px !important; min-width: 0 !important; }
html[data-dshsvc-mobile] [class*="uV2eYG_trailing"] { gap: 4px !important; min-width: 0 !important; margin-left: auto !important; }
/* 0.1.7-alpha.1 在 trailing 内新包了一层 standardControls（会话右槽 + 模型触发钮同组，
   官方 gap:12px）。外层 trailing 的 gap 收紧管不到它，≤480px 时这 12px 会把整组顶出
   容器、触发换行错位。老宿主没有这个类，规则不命中，纯增量。 */
html[data-dshsvc-mobile] [class*="uV2eYG_standardControls"] { gap: 4px !important; min-width: 0 !important; flex: 0 1 auto !important; }
html[data-dshsvc-mobile] [class*="Sh0Q9G_trigger"],
html[data-dshsvc-mobile] [class*="JObwrW_trigger"] { max-width: 38vw !important; }
html[data-dshsvc-mobile] [class*="pXSMma_workspace"] { max-width: 30vw !important; }
/* 模型选择按钮自适应形态（移动端零截断 + 思考程度常驻）：
   1. 放宽官方 45cqw 硬限宽（max-width: none），使 observeControlRow 能按真实无截断全宽测算；
   2. 空间充裕时完整展示「厂家图标 + 模型全名 + 思考程度」（零截断）；
   3. 空间不足时（小屏手机、长模型名或被其他插件占用工具栏），模型全名自动收缩，
      但思考程度（如 High / Low）在紧凑态下依然保持显示（[厂家图标] High ▾），
      无思考程度的模型则收成 45px 纯图标钮，全程单行不折行、不截断文字。 */
html[data-dshsvc-mobile] [class*="_7KE1Ra_trigger"] {
  max-width: none !important;
}
html[data-dshsvc-mobile] [class*="uV2eYG_row"][data-model-compact] [class*="_7KE1Ra_triggerEffort"] {
  display: inline-block !important;
  flex-shrink: 0 !important;
  color: var(--dsw-alias-label-caption) !important;
  font-size: 12px !important;
}
/* 移动端模型选择弹窗：隐藏「搜索模型」输入框。
   手机触屏打开下拉菜单时，官方 autoFocus 的搜索框会立即强制唤起软键盘，
   遮挡大半屏幕与列表项；移动端列表已按厂家分组且篇幅有限，隐藏搜索行更清爽直接。 */
html[data-dshsvc-mobile] [class*="_7KE1Ra_searchRow"],
/* 旧版结构回退只隐藏直接包含搜索输入的行，不隐藏整个插件子面板（语义属性 data-model-menu 优先）。 */
html[data-dshsvc-mobile] [data-model-menu] > div:has(> [role="searchbox"], > span > [role="searchbox"]):not(:has([data-dshsvc-main-model-fallback-pane])),
html[data-dshsvc-mobile] [class*="_7KE1Ra_menu"] > div:has(> [role="searchbox"], > span > [role="searchbox"]):not(:has([data-dshsvc-main-model-fallback-pane])) {
  display: none !important;
}
/* 工作区侧板（fixed z25 层内的 nArs4W_panel z40）开屏后会盖住它自己的外部
   开关钮（tab bar 行 nArs4W_toggleButton）——手机上抽屉一开就再没有任何
   可点的关闭入口（真机反馈「关不上」本体）。把开关钮提到面板之上，
   恢复「同一颗钮开/关」语义。 */
html[data-dshsvc-mobile] [class*="nArs4W_toggleButton"] {
  position: relative !important;
  z-index: 45 !important;
}
/* 会话底部统计条（composer 下方两枚统计：轮/步/tok/s ｜ tok/缓存命中）：
   官方这条行自带左右各 32px 内边距 + 12px 列间距，手机上先吃掉 76px；两枚 pill
   完整显示需 ~380px，于是官方让它们各自收缩、把每枚的文字截断（0.1.5-rc.2 的
   截断落在每枚 pill 自己的 bOPqQW_label 上）。用户点名（2026-09-15）：「不要换行，
   保持一行、把空间利用最大化」。
   修法：只收紧这条行自身的内边距/间距（32→2px、12→3px），行内两枚按官方
   justify-content 居中排开、flex-wrap:nowrap 保持一行；宽度不够时两枚按 shrink
   比例各让一点（比官方的固定截断少一个数量级），全程不换行、不横向滚动。
   注意「用满宽度」是靠**收窄行的内边距**换来的，不是靠子项 flex-grow——grow 会把
   整组推向左侧（老宿主形态，见下方 bOPqQW_root 规则注）。
   旧宿主（0.1.2-alpha.2 ~ 0.1.4）的单行横滑规则（NDN2W_root）原样保留。 */
/* 统计条与外部上下文圆环的单行布局：
   0.1.6 官方把上下文圆环（JObwrW_root / JObwrW_trigger）移入输入框外部下方的
   uV2eYG_dock，与统计胶囊（bOPqQW_root）并列，挤占了移动端可用宽度。
   修法：
   ① 收紧 uV2eYG_root 两侧内边距至 8px，uV2eYG_dock 间距收至 3px；换行保持开启——
   圆环与统计胶囊共占第一行，插件的子代理累计行（flex-basis:100%，见 apply.js svcStyle）
   独占第二行，官方条目之间仍不换行；
   ② 降低统计条与上下文圆环字号至 11px（≤375px 极窄视口阶梯降至 10px），行高 16px；
   ③ 收紧 pill 内边距、sep 间隔及 svg 尺寸（11px），上下文圆环内边距收至 1px 3px；
   保证从 360px 起所有移动端视口下统计与上下文圆环均零截断、单行排开。
   旧宿主（0.1.2-alpha.2 ~ 0.1.4）的单行横滑规则（NDN2W_root）原样保留。 */
html[data-dshsvc-mobile] [class*="uV2eYG_root"] {
  padding-left: 8px !important;
  padding-right: 8px !important;
}
html[data-dshsvc-mobile] [class*="uV2eYG_dock"] {
  gap: 0 3px !important;
  max-width: 100% !important;
  flex-wrap: wrap !important;
  justify-content: center !important;
}
html[data-dshsvc-mobile] [class*="NDN2W_root"] {
  overflow-x: auto !important;
  overflow-y: hidden !important;
  text-overflow: clip !important;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none !important;
}
html[data-dshsvc-mobile] [class*="NDN2W_root"]::-webkit-scrollbar { display: none !important; }
/* 统计行在老宿主上是「整行宽 + 居中」，子项 flex-grow 一旦非 0 整组就会左偏：
   官方这条行的盒子随版本变过两次形态——
   · 0.1.5-rc.2：width:100% + padding:0 32px + justify-content:center，宽度
     **等于整行**（它是 composer 卡片里的一行），行内必有富余宽度；
   · 0.1.6 起：max-width:100%，行**收缩到内容宽**，再由外层 dock 居中，行内零富余。
   富余宽度落在 justify-content:center 上才是「两枚统计居中」；若给子项 flex-grow，
   两枚 anchor 先把富余吃干，而行内每枚 pill 是默认 justify-content:flex-start
   ⇒ 文字贴着行内容盒左端、右端留出与富余等宽的空洞（实测 606px 视口尾空 144.7px、
   整组中心偏移 −72.3px，即「统计是歪的」）。故子项 grow 必须为 0：老宿主上交还给
   官方 justify-content 居中，新宿主上行本就无富余、写成 0 与 1 等效（空操作）。
   收缩仍保留 shrink:1，窄视口按比例让位的既定行为不变。 */
html[data-dshsvc-mobile] [class*="bOPqQW_root"] {
  flex-wrap: nowrap !important;
  padding-left: 2px !important;
  padding-right: 2px !important;
  column-gap: 3px !important;
  font-size: 11px !important;
  line-height: 16px !important;
}
/* 子项用 flex:0 1 auto（= flex 初始值）而非 flex:1 1 auto：
   grow 必须为 0，否则老宿主把统计整组推歪（见上方 rc.2 注）。 */
html[data-dshsvc-mobile] [class*="bOPqQW_root"] > * { flex: 0 1 auto !important; min-width: 0 !important; }
/* DSH 0.2.1-alpha.1 起官方把这条统计行拆成两个 dock 条目（id 'activity' / 'usage'），
   行根 .root 被整体删除（bOPqQW_root 在产物中归零，上面两条 bOPqQW_root 规则只在老宿主命中），
   行级布局改由 dock 承担（uV2eYG_dock 的 gap/padding 规则同上）。
   新宿主里等价于旧「行内子项」的是条目根：官方新钩子 data-composer-stat 打在
   bOPqQW_anchor 上（形如 span[data-composer-stat] > span.pill），故补一条同形约束；
   bOPqQW_pill/label/sep 两级规则两版同名，继续覆盖新宿主。
   两套选择器并存：老宿主命中旧锚、新宿主命中新锚，互不干扰。 */
html[data-dshsvc-mobile] [data-composer-stat] {
  flex: 0 1 auto !important;
  min-width: 0 !important;
}
html[data-dshsvc-mobile] [class*="bOPqQW_pill"] {
  min-width: 0 !important;
  padding-left: 2px !important;
  padding-right: 2px !important;
  gap: 2px !important;
  font-size: 11px !important;
  line-height: 16px !important;
}
html[data-dshsvc-mobile] [class*="bOPqQW_pill"] svg {
  width: 11px !important;
  height: 11px !important;
  flex: none !important;
}
html[data-dshsvc-mobile] [class*="bOPqQW_sep"] {
  margin: 0 1px !important;
}
html[data-dshsvc-mobile] [class*="bOPqQW_label"] {
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  white-space: nowrap !important;
}
html[data-dshsvc-mobile] [class*="JObwrW_root"] {
  flex: none !important;
  min-width: 0 !important;
}
html[data-dshsvc-mobile] [class*="JObwrW_trigger"] {
  font-size: 11px !important;
  line-height: 16px !important;
  padding: 1px 3px !important;
  gap: 2px !important;
}
html[data-dshsvc-mobile] [class*="JObwrW_trigger"] svg {
  width: 11px !important;
  height: 11px !important;
  flex: none !important;
}
html[data-dshsvc-mobile] [data-dsh-service-subagent-models-dock] {
  font-size: 11px !important;
  line-height: 16px !important;
  padding: 1px 2px !important;
}
@media (max-width: 375px) {
  html[data-dshsvc-mobile] [class*="bOPqQW_root"],
  html[data-dshsvc-mobile] [data-composer-stat],
  html[data-dshsvc-mobile] [class*="bOPqQW_pill"],
  html[data-dshsvc-mobile] [class*="JObwrW_trigger"],
  html[data-dshsvc-mobile] [data-dsh-service-subagent-models-dock] {
    font-size: 10px !important;
  }
}
/* Assistant 回合尾部的运行元信息行（MessageIconActions）使用官方目录属性
   data-chat-flow-kind="turn-tail" 定位，内层兜底走回合尾节点自带的稳定
   data-turn-tail（0.1.2-alpha.2 起 data-time-hover-root 已删除）：
   「带 data-turn-tail 的节点」的最后一个子项 = actions 行，其最后一个 span =
   end-clock 时间文本（bundle 源码核实：clock:"end" 渲染在 children 末位）。
   行容器 min-width:0、时间文本可收缩并省略，以免移动端时间信息把复制/分支
   按钮挤出可视区域。 */
html[data-dshsvc-mobile] [data-chat-flow-kind="turn-tail"] [data-turn-tail] > :last-child {
  min-width: 0 !important;
  max-width: 100% !important;
}
html[data-dshsvc-mobile] [data-chat-flow-kind="turn-tail"] [data-turn-tail] > :last-child > span:last-child {
  flex: 1 1 auto !important;
  min-width: 0 !important;
  white-space: nowrap !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  padding-inline: 2px !important;
}
/* 回到底部按钮簇（官方 *_toBottom 词干后缀，rc.2 Md3f7G_ → 0.1.2-alpha.2 EvIC1a_，
   自有上箭头 data-dshsvc-user-jump）：
   移动端右侧还有约一行留白（scroll 的 --dsh-composer-side-clearance 侧清理），
   官方按钮纯位移右移贴边（transform 只动绘制不动布局，sticky 定位不受影响）。
   :not([class*="Slot"]) 排除命名含 Slot 的 sticky 槽层，只移官方按钮本体。自有上箭头的
   right 已由 JS 按官方按钮实测右缘计算，再做同一平移会重复右移（实测偏差 28px）。
   方向：正 translateX 向右；位移量 = 侧清理 +16（scroll 右 padding）再留 4px 缓冲。 */
html[data-dshsvc-mobile] [class*="_toBottom"]:not([class*="Slot"]):not([data-dshsvc-user-jump]) {
  transform: translateX(calc(var(--dsh-composer-side-clearance, 16px) + 16px - 4px)) !important;
}
/* 左上角抽屉钮：悬停/按压用外壳交互底色 */
html[data-dshsvc-mobile] [data-dshsvc-fab]:hover,
html[data-dshsvc-mobile] [data-dshsvc-fab]:active { background: var(--dsw-alias-interactive-bg-hover) !important; }
/* 抽屉钮让位内边距：FAB 是 fixed 覆盖件，中心列里**每一屏**的头行都要给它让位，
   所以选择器按几何泛化（任意 header）；但让位**只写 padding-left** ——
   旧写法把整条 padding 按会话头部的几何一起写死（10px 20px 0 46px），连带改写
   了官方其它页面头部自己的内边距：官方插件面板页头部（PluginManagerPage
   .X_2TxG_pageHead）官方只有 padding-top:28px，被改成 10px/20px 后头行可用宽度
   再少 20px，412px 视口实测简介与「添加插件」双双折行（详见下方插件面板页组）。 */
/* 选择器用自有标记 [data-dshsvc-center]，不再按帧的子序号取中列：
   0.2.2-alpha.3 在帧里新增了 data-sidebar-mask（抽屉遮罩）作为首个子节点，子序号整体
   后移 ⇒ 中列从第 2 个变成第 3 个，旧写法会指到侧栏列（真机实测：中列头部内边距退回
   官方值、让位规则整条失效）。自有标记跨版本稳定。 */
html[data-dshsvc-mobile] [data-dshsvc-center] header { padding-left: 46px !important; }
/* 标题行的重复让位：页头已按 46px 给抽屉钮（官方钮落在 x12..40，或插件自绘 FAB）
   让位，titleRow 又按 --dsh-frame-leading-clearance 额外让出 28px（实测 46→74），
   属于同一件让位的第二次扣减——真机 390 白丢 28px。只归零**标题行**的内边距：
   不动页头，标签行（对话/轨迹…）位置与官方一致，标题左缘 50px 仍比官方钮右缘
   多 10px。390 实测 crumbs 136→164px、可见字符 +18%，零重叠零横向溢出。 */
html[data-dshsvc-mobile] [data-dshsvc-center] header[class*="wSkVaW_header"] [class*="wSkVaW_titleRow"] { padding-inline-start: 0 !important; }
/* 会话头部自己的移动端内边距（官方 10px 28px 0 [10px] 的收紧版：右 28→20）
   只作用于会话头部本体：引擎标记属性优先，官方类哈希兜底覆盖未打标的空头部
   （wSkVaW_ 取自 dsh-client-ui-conversation，0.1.5-rc.2 与 0.2.0-rc.1 两代同名同值，
   升级需复核）。其余页面头部保持官方纵向与右侧内边距不变。 */
html[data-dshsvc-mobile] [data-dshsvc-center] header[class*="wSkVaW_header"],
html[data-dshsvc-mobile] [data-dshsvc-center] header[data-dshsvc-chat-header] { padding: 10px 20px 0 46px !important; }
/* 官方插件面板页（dsh-client-ui-plugin-manager 的 main 面板，页面根
   section[data-plugin-panel]，头行 = 直接子 header[data-window-drag]）移动端适配。
   官方 pageHead 是**不换行**的单行 flex：左「标题+简介」、右「刷新+添加插件」，
   两块固有宽度 ≈ 154 + 16 + 140；移动端中心列还要扣掉抽屉钮让位的 46px 与页面
   自身的左右各 24px。视口 ≲404px 起两块互相挤压（真机 412px 实测：简介折两行、
   末字孤行；「添加插件」被压到 90px 后按钮内文案折两行、溢出 32px 高的胶囊）。
   修法：头行允许换行 + 工具栏保持固有宽度并右对齐 —— 放得下仍是一行，放不下
   工具栏整体落到第二行右缘，标题/简介/按钮文案各自单行，不再互相借宽度；
   按钮文案 nowrap 是第二道保险（任何容器宽度下都不许在胶囊内折行）。
   data-plugin-panel / data-window-drag 为官方稳定钩子；类哈希 X_2TxG_ 取自
   dsh-client-ui-plugin-manager PluginManagerPage.module.css（0.2.0-rc.1），
   升级需复核（与 uV2eYG_ 等同规）。
   0.2.2-alpha.2 分界：页头被包进 div[data-plugin-body] > div[data-plugin-bar]，
   上面的直子选择器在**新宿主**上不再命中（旧宿主 ≤0.2.1-rc.4 仍需它们，故保留）。
   新宿主的 pageBar 自带 sticky / 测量态（data-measuring / data-natural）与
   --plugin-header-rest-height 裁剪，官方 CSS 在 390px 下已自行换行（实测
   header 342×128、addButton 32×32 nowrap、scrollW=clientW=390、子项相交 0），
   因此**故意不把规则改成后代选择器**：对带测量态的粘性页头强加 flex-wrap
   可能与官方折叠/裁剪冲突。若未来新版再次出现挤压，再按 pageBar 结构单独适配。 */
html[data-dshsvc-mobile] [data-plugin-panel] > [data-window-drag] { flex-wrap: wrap !important; }
html[data-dshsvc-mobile] [data-plugin-panel] > [data-window-drag] > :first-child { min-width: 0 !important; }
html[data-dshsvc-mobile] [data-plugin-panel] > [data-window-drag] > [class*="X_2TxG_toolbar"] {
  margin-left: auto !important;
  flex: none !important;
}
html[data-dshsvc-mobile] [data-plugin-panel] [class*="X_2TxG_addButton"] { white-space: nowrap !important; }
/* 会话顶栏移动端适配：
   titleRow 里 标题crumb / 「N 个子代理」计数芯片 / 预设芯片（创造模式）互相挤压——
   官方 crumbs 自带 overflow:hidden，放不下的尾部被**硬裁**：计数芯片拦腰截断
   （真机 390px 实测裁掉 49px，视觉即「1 个子代…」），标题缩到 ~119px。
   只收紧固定几何 + 改收缩优先级，不重挂 DOM、不藏任何信息：
   ① 头部右内边距 28→20：corner 钮自带 margin-right:-16px 悬出，20 仍留 4px 边距；
   ② 更多操作钮的 utilities 左距 20→4（blank 空头部该层 :empty 隐藏，不受影响）；
   ③ titleCluster 列距 10→6；
   ④ 计数组（分隔符+计数触发钮）列距 10→4，并 flex:none 不可挤压——标题按钮
      自带 overflow:hidden + ellipsis（min-content=0）天生是收缩担当，让省出的
      宽度全部归标题；计数文案与触发钮 aria-label（「N 个子代理」）原样保留。
      :not(:has(switcherTrigger)) 守卫带 lineage 切换器的根（其内部自有
      min-width:0 收缩链，钉死会溢出）；:has 不支持时整条失效，退回官方行为。
   类哈希 wSkVaW_ 取自 dsh-client-ui-conversation ConversationRoot.module.css、
   ZKlsPq_ 取自 dsh-client-ui-subagent SubagentHeaderLineage.module.css
   （均 0.1.6-alpha.2），升级需复核。 */
html[data-dshsvc-mobile] [class*="wSkVaW_headerUtilities"] { margin-left: 4px !important; }
html[data-dshsvc-mobile] [class*="wSkVaW_titleCluster"] { gap: 4px !important; }
html[data-dshsvc-mobile] [class*="ZKlsPq_root"] { gap: 4px !important; }
html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] { flex: none !important; }
/* 动作芯片泊位 v4（rc.3 图标+数量态；模式回标题行，子代理+任务下标签行
   右锚成对；官方标签行没有第三方挂载点，泊位=自有 CSS absolute 定位）：
   · rc.2 标定（任务 right:110 + max-width calc(100vw−282px)、子代理 right:16、
     计数长文案）在 rc.3 会撞上官方新增的 22px「更多会话视图」钮：
     390px 实测任务芯片 172–280 × 43–71 覆盖 More（216–238 × 47–69），
     重叠 484px²、More 中心 elementFromPoint 命中芯片；第三个 View 标签也被压。
   · rc.3 起 ≤560 改为「图标 + 数字」胶囊（两枚同形态）：
     官方计数文本整段隐藏，数字由 JS 抽到 data-dshsvc-count、CSS ::after 只画数字
     ——不裁官方文本，避免「个」字被裁成半个；完整文案仍在 aria-label。
     胶囊 = bg-layer-2 底 + border-l1 内描边、999px 圆角、图标/数字间距 2px；
     任务右锚 58px、子代理 16px，宽度自适应；图标=官方 activitySlot sprite
     （任务 layers、子代理 users，rc.2 起），箭头/spinner/旧圆点隐藏。
     任务运行中**官方图标（color）与胶囊底色同节奏闪烁**（business 蓝紫 ↔
     label-secondary 灰，1200ms，判据=官方在场的 textModeActivity spinner），
     不加光点、不染色数字；子代理 trigger 在 rc.2 无运行标记，恒常亮。
     胶囊底色的动画必须依赖非 !important 的
     background（!important 声明会压过 keyframes）。
     图标带最左 = 视口 − ~110px，More 永不落入；同时给 viewTabs 封顶
     calc(100vw − 215px)，避免长标签 + 三枚可见 tab 时 More 反向压到图标带。
   · 计数定位：任务为 QsffPG_count 类；子代理 rc.2 起为 ZKlsPq_count 类
     （旧宿主为无类 span，两条隐藏规则并存）。JS 计数抽取读 aria-label 数字，
     与计数文本的类/结构无关；rc.2 的 chat-header 标记要等沉浸路径才打，
     装饰因此改为全文档按 stem 查找（见 decorateHeaderChips）。
   · 旧宿主/新版菜单锚定不变：两枚芯片的下拉菜单改右锚展开并按视口封顶
     （旧版 max-width 100vw−122）；alpha.2 任务菜单 portal 至 body 后按触发器
     位置算 fixed 坐标，不能覆盖其 left/right；
   · 预设芯片（SVAs4q_label）随官方 headerActions 留在标题行，不泊动；
   · ≤560 门：561~1023 行宽足够（标题 ≥115px），保持官方在流。blank 空头部
     :not 守卫不泊。类哈希 QsffPG_ 取自 dsh-client-ui-jobs JobListAction.module.css、
     ZKlsPq_ 取自 dsh-client-ui-subagent SubagentHeaderLineage.module.css（rc.3 复核
     结构 rc.2 复核：任务 trigger = [activitySlot(layers+spinner?)][.count]、
     子代理 trigger = [activitySlot(users)][.count]，均无 chevron）。:has 不支持时回落官方布局；
     未来版本仍须复核哈希。 */
@media (max-width: 560px) {
  html[data-dshsvc-mobile] [data-dshsvc-center] header:not([class*="wSkVaW_headerBlank"]) { position: relative !important; }
  /* 0.2.3-alpha.1 起官方把任务/子代理头部芯片并入会话面板，开关（稳定属性
     data-session-panel-toggle）独占 headerUtilities 的 36px（28px 按钮 + 8px 间距）。
     ≤560 视觉搬到标签行右缘旧子代理位（right:16 / bottom:4）：headerUtilities 只剩
     「更多」，标题 crumbs 实测 +36px（390 164→200、360 134→170、320 94→130），
     开关与 More/标签/右栏钮都不在同一垂直带、零重叠。只位移官方按钮本体（DOM 仍在
     headerUtilities）：开合、aria、蓝点、tooltip 全部沿用；锚官方稳定属性，不依赖
     类哈希。561+ 保持官方位置；老宿主无该属性，规则空转。 */
  html[data-dshsvc-mobile] [data-dshsvc-center] header:not([class*="wSkVaW_headerBlank"]) [data-session-panel-toggle] {
    position: absolute !important;
    right: 16px !important;
    bottom: 4px !important;
    z-index: 2 !important;
  }
  html[data-dshsvc-mobile] [class*="wSkVaW_tabs"] { gap: 20px !important; }
  /* 会话标题紧凑态：文本 14→13px（官方 .wSkVaW_crumb 自带 14px，不继承 nav，
     写 nav 字号是无效改动），crumbs 改 flex:1 1 auto 吸收 cluster 富余、单行省略，
     同排 lineage 切换器标题同步收紧。仅 ≤560 生效，561~1023 保持官方形态。
     宽度上限的真相（390 实测）：头行被 FAB 让位 24 + 标题 136 + 模式芯片 68 +
     utilities 64 + 官方 20px 渐隐缓冲吃满；那 20px 与 cluster 的 -20px 负外边距
     是官方给「文字在图标下方渐隐」配对的缓冲，只减内边距会让模式芯片压进
     utilities（实测重叠 12px），故保持官方值、宽度收益只能从字号拿。 */
  html[data-dshsvc-mobile] [class*="wSkVaW_crumbs"] { flex: 1 1 auto !important; }
  /* 标题文本在 .wSkVaW_crumb 上自带 14px（不继承 nav 字号，只改 nav 是无效改动——
     真机 390 复核：crumbs 13px 而文本仍 14px）。必须直接命中 crumb 本体。 */
  html[data-dshsvc-mobile] [class*="wSkVaW_crumb"] { font-size: 13px !important; line-height: 18px !important; }
  html[data-dshsvc-mobile] [class*="ZKlsPq_switcherTrigger"] { font-size: 13px !important; }
  /* 0.2.2-alpha.2：titleCluster 新增 overflow:clip + 右缘渐隐 mask（官方窄栏「溢出的头部
     状态入口渐隐」）。插件把任务/子代理芯片绝对定位到标题行下方的 tab 行（bottom:4px），
     落在 cluster 盒外 ⇒ 被整块裁掉（真机 390：芯片 rect y43..71 vs cluster clip y7..43）。
     芯片在场时解除该层 clip/mask，让既有泊位重新可见；无芯片时保留官方渐隐。 */
  html[data-dshsvc-mobile] [class*="wSkVaW_titleCluster"][data-dshsvc-has-chips] {
    overflow: visible !important;
    overflow-x: visible !important;
    overflow-y: visible !important;
    -webkit-mask: none !important;
    mask: none !important;
    -webkit-mask-image: none !important;
    mask-image: none !important;
  }
  /* 注意：官方 titleCluster 的 padding-right:20px 与 margin-right:-20px 是**成对**的
     ——那 20px 是给 mask 渐隐留的文字缓冲，负外边距把盒右缘拉回去盖住缓冲。只减内边距
     会让内容（模式芯片）压进 headerUtilities（真机 390 实测重叠 12px：三点/面板图标
     压在「创造模式」上），两者同减又只是把 cluster 变窄、标题零收益。故此处保持官方值，
     标题宽度改从字号（下面 13px）与右侧芯片尺寸上找。 */
  html[data-dshsvc-mobile] [class*="wSkVaW_headerActions"] div:has(> button[class*="QsffPG_trigger"]),
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] {
    position: absolute !important;
    bottom: 4px !important;
    z-index: 2;
  }
  /* 图标带只在右侧 ~110px 内：viewTabs 封顶，长标签也不会把 More 推进来 */
  html[data-dshsvc-mobile] [class*="wSkVaW_viewTabs"] { max-width: calc(100vw - 215px) !important; }
  html[data-dshsvc-mobile] [class*="wSkVaW_headerActions"] div:has(> button[class*="QsffPG_trigger"]) {
    right: 58px !important;
    width: auto !important;
    max-width: none !important;
  }
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] {
    right: 16px !important;
    width: auto !important;
  }
  /* 分隔符只作用于已泊出的子代理根；带 lineage 切换器而留在 crumbs 里的根保持官方形态不受影响。 */
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] [class*="ZKlsPq_separator"] { display: none !important; }
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"],
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] [class*="ZKlsPq_trigger"] {
    position: relative !important;
    box-sizing: border-box !important;
    height: 28px !important;
    min-width: 0 !important;
    min-height: 28px !important;
    max-width: 100% !important;
    gap: 2px !important;
    justify-content: center !important;
    border-radius: 999px !important;
    background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.12));
    box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18)) !important;
    color: var(--dsw-alias-label-secondary) !important;
    transition: background-color 150ms ease, color 150ms ease !important;
    animation: dshsvc-chip-in 180ms ease-out;
  }
  /* 两枚芯片同形态：图标 + 数字胶囊。rc.2 起官方 trigger 自带 sprite 图标
     （任务 activitySlot = compactIcon「layers」、子代理 =「users」），胶囊直接
     复用官方 activitySlot 图标、不再自绘 mask：官方换图标时无需跟随改版。
     旧版结构的直子 chevron/StateDot 与 rc.2 的运行 spinner（textModeActivity）
     整体隐藏，activitySlot 是胶囊唯一图标，尺寸钉 14px。 */
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"] { width: auto !important; min-width: 28px !important; padding: 0 7px !important; }
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] [class*="ZKlsPq_trigger"] { width: auto !important; min-width: 28px !important; padding: 0 7px !important; }
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"] > svg,
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"] > [class*="QsffPG_triggerDot"],
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"] [class*="QsffPG_textModeActivity"],
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] [class*="ZKlsPq_trigger"] > svg { display: none !important; }
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"] [class*="QsffPG_activitySlot"],
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"] [class*="QsffPG_activitySlot"] > svg,
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] [class*="ZKlsPq_trigger"] [class*="ZKlsPq_activitySlot"],
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] [class*="ZKlsPq_trigger"] [class*="ZKlsPq_activitySlot"] > svg { width: 14px !important; height: 14px !important; }
  /* 两枚芯片的官方计数文本整段隐藏（rc.2 子代理计数已带 ZKlsPq_count 类；
     旧宿主为无类 span，两条都保留），数字由 JS 抽到 data-dshsvc-count、::after 只画数字
     （不裁文本 ⇒ 不会出现半个「个」）。 */
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"] > [class*="QsffPG_count"] { display: none !important; }
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] [class*="ZKlsPq_trigger"] > [class*="ZKlsPq_count"],
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] [class*="ZKlsPq_trigger"] > span:not([class]) { display: none !important; }
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"][data-dshsvc-count]::after,
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] [class*="ZKlsPq_trigger"][data-dshsvc-count]::after {
    content: attr(data-dshsvc-count);
    margin-left: 0;
    font-size: 11px !important;
    line-height: 1 !important;
    font-variant-numeric: tabular-nums;
    color: inherit;
  }
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"]:hover,
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] [class*="ZKlsPq_trigger"]:hover { background: var(--dsw-alias-interactive-bg-hover); }
  /* 运行中闪烁：由 decorateHeaderChips 幂等打标的 data-dshsvc-chip-running 驱动，避免 :has() 重算。 */
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"][data-dshsvc-chip-running] [class*="QsffPG_activitySlot"] {
    animation: dshsvc-chip-icon-blink 1200ms ease-in-out infinite;
  }
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"][data-dshsvc-chip-running] {
    animation: dshsvc-chip-in 180ms ease-out, dshsvc-chip-pill-blink 1200ms ease-in-out infinite;
  }
  html[data-dshsvc-mobile] [class*="QsffPG_root"] > [class*="QsffPG_menu"],
  html[data-dshsvc-mobile] [class*="ZKlsPq_menu"] {
    left: auto !important;
    right: 0 !important;
    max-width: calc(100vw - 122px) !important;
  }
  /* 预设芯片右靠：margin-left:auto 把 crumbs 与
     动作组之间的全部富余收到中间——标题贴左、模式芯片贴住更多钮（间距 4px），
     标题长短变化时芯片位置稳定不飘。 */
  html[data-dshsvc-mobile] header:not([class*="wSkVaW_headerBlank"]) [class*="wSkVaW_headerActions"] { margin-left: auto !important; }
}
/* 计数芯片图标态的进场与运行闪烁（≤560 泊位专用；reduced-motion 下关闭） */
@keyframes dshsvc-chip-in {
  from { opacity: 0; transform: scale(0.92); }
  to { opacity: 1; transform: none; }
}
@keyframes dshsvc-chip-icon-blink {
  0%, 100% { color: var(--dsw-alias-state-business-primary, #b48df5); }
  50% { color: var(--dsw-alias-label-secondary, #8a8a8a); }
}
@keyframes dshsvc-chip-pill-blink {
  0%, 100% { background-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, #b48df5) 18%, var(--dsw-alias-bg-layer-2, #222)); }
  50% { background-color: color-mix(in srgb, var(--dsw-alias-label-secondary, #8a8a8a) 10%, var(--dsw-alias-bg-layer-2, #222)); }
}
@media (prefers-reduced-motion: reduce) {
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"],
  html[data-dshsvc-mobile] [class*="ZKlsPq_root"][data-dshsvc-chip-root="count"] [class*="ZKlsPq_trigger"],
  html[data-dshsvc-mobile] [class*="QsffPG_trigger"] [class*="QsffPG_activitySlot"] { animation: none !important; }
}
/* 模式芯片（创造/默认等预设名）恢复可见 —— 官方 0.1.7-rc.1 起的窄屏隐藏语义
   与移动端「模式=会话身份」的定稿冲突（todo-82 方案二：模式芯片留标题行）。
   取证（0.1.7-rc.2 真机 + npm 产物逐版对照）：
   · 隐藏来源是官方 dsh-client-ui-agent-preset 的 AgentPresetLabel.module.css
     ".SVAs4q_label{display:none}"，容器是官方 dsh-client-ui-conversation
     ".wSkVaW_titleRow{container-type:inline-size}"；0.1.7-alpha.2 及以前两处都不存在。
   · 判定宽度是 titleRow（非视口）：本插件移动端下 titleRow = 视口 − 66px，
     540 阈值 ⇒ 606px 视口起才显示，320~606 全档（所有手机）均被隐藏。
   · 覆盖只在 "html[data-dshsvc-mobile]" 内生效（≥1024 引擎拆卸后官方语义逐字不变）；
     与官方规则同为 (0,1,0) 特异性，靠 !important 取胜。
   恢复后余量实测：390px+ 标题完整不裁（198px），仅 320/360/375 档标题按省略号
   收缩（分别 -70/-30/-15px），文档零横向溢出、titleRow 溢出恒为官方 corner 钮
   固有的 16px —— 与恢复前逐字相同。 */
html[data-dshsvc-mobile] [class*="SVAs4q_label"] { display: inline-flex !important; }
/* Agent Team 弹窗右锚：修复移动端面板右侧超出视口。
   面板 = 官方 @deepseek-ai/dsh-experimental-client-ui-agent-team 的 TeamAction，
   注册在 conversation.session.header.actions（与任务/子代理芯片同槽）。它自己的
   CSS 是 position:absolute; left:0; top:calc(100% + 5px);
   width:min(560px,100vw - 32px)——**左锚在触发钮左缘**，而该槽位在移动端位于
   头部右侧（右锚泊位之外），面板便整体右移越屏：真机实测 320~560px 越出
   112~352px、768/1023 越出 198/140px（面板右缘 = 触发钮左缘 + 面板宽）。

   修法（三条规则，均基于稳定属性而非类哈希）：
   ① 面板的包含块要落在**头部**而不是触发钮：会话头部在 ≥561px 官方为 static，
      而 .root{position:relative} 会让面板锚在触发钮上 → 引擎已打的
      data-dshsvc-chat-header 上补 position:relative（≤560 档泊位组已设过，
      这里把覆盖面扩到整个移动端，幂等），再把 TeamAction 根改 static 把
      包含块让给头部；
   ② 面板本身改右锚：left:auto + right:16px，与它自带的
      100vw − 32px 宽度公式（两侧各 16px）对称，并补 max-width 封顶以防
      官方改宽。桌面 ≥1024 引擎拆卸、标记与属性同时下线 → 官方几何逐字不变。

   选右锚而非 fixed：沉浸态头部带 transform（translateY(-100%)），被变换的
   祖先会成为 fixed 后代的包含块——本文件顶部记载的 containing-block 陷阱；
   真机实测 fixed 变体在沉浸态随头部一起位移（top 84→-68），与 absolute 无异，
   却另外硬编码了一份纵向几何。右锚复用头部包含块，两者行为一致且不写死 top。 */
html[data-dshsvc-mobile] [data-dshsvc-chat-header] { position: relative !important; }
html[data-dshsvc-mobile] [data-team-action] { position: static !important; }
html[data-dshsvc-mobile] [data-team-action] [role="dialog"] {
  left: auto !important;
  right: 16px !important;
  max-width: calc(100vw - 32px) !important;
}
/* 刘海安全区：viewport-fit=cover 后由 env() 补回遮挡区 */
html[data-dshsvc-mobile] body {
  padding-top: env(safe-area-inset-top, 0px);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  box-sizing: border-box;
}
/* 双击缩放与 iOS 聚焦放大 */
html[data-dshsvc-mobile] button,
html[data-dshsvc-mobile] a,
html[data-dshsvc-mobile] [role="button"],
html[data-dshsvc-mobile] input,
html[data-dshsvc-mobile] textarea,
html[data-dshsvc-mobile] select { touch-action: manipulation; }
html[data-dshsvc-mobile] input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]),
html[data-dshsvc-mobile] textarea { font-size: max(16px, 1em) !important; }
/* composer 防挤压：真机反馈后迭代。0.1.5-rc.2 起外壳已无含 "toolbar"/"inputTriggers"
   的类名（活页面命中 0，2026-09-15 死规则审计），两条泛化规则删除；只留仍命中的
   "composer"（composerSeat 等）——min-width:0 + max-width:100% 防子项撑破容器。 */
html[data-dshsvc-mobile] [class*="composer" i] { min-width: 0 !important; max-width: 100% !important; }
/* —— 滑动沉浸（v0.36；2026-09-15 几何返工）——
   原先用 transform: translateY(115%) 把 composer 座滑出视口：**变换后的视觉溢出会被
   计入滚动容器的可滚动区域**（实测 +147px），于是「沉浸态滑到底」时内容被抬高、底部露出
   291px 空带（用户反馈「对话框和输出空一大段」）；回显时这 147px 又消失，滚动位置随之
   错位、最后一段被输入框压住（用户反馈「输出跑到对话框下面去了」）。
   现改为沉浸时把该座**移出文档流**（让出 128px 占位、内容真正铺满整屏）+ 淡出：既不加
   可滚动溢出，也不改 --dsh-composer-height（ResizeObserver 仍读到座高，外壳的浮钮偏移
   与贴底锚定不受影响）。回显侧因占位收回会改变可滚动长度，由 setImmersive 做「贴底补偿」。 */
html[data-dshsvc-mobile] [data-composer-seat] {
  transition: opacity var(--ds-transition-duration-slow, .25s) var(--ds-ease-in-out, ease) !important;
}
html[data-dshsvc-mobile][data-dshsvc-immersive] [data-composer-seat] {
  position: absolute !important;
  left: 0 !important;
  /* 钉住静息实测宽（--dshsvc-seat-w，引擎 RO 维护）：座 absolute 后 containing block
     变宽（滚动体内容盒 vs 全幅，实测 383→390），行可用宽随之 +7px 摆动——官方
     observeControlRow 的 compact 判定迟滞仅 ~2px，摆幅落在「模型名×行子项×屏宽」
     组合带内时，过渡帧里模型名就在全长↔缩略之间来回翻转。钉宽后摆幅归零。 */
  width: var(--dshsvc-seat-w, 100%) !important;
  bottom: 0 !important;
  opacity: 0 !important;
  visibility: hidden !important;
  pointer-events: none !important;
}
/* 会话头部（面包屑+视图标签）在滚动体外面，藏在根列里：translateY(-100%) 上滑出
   data-phase=active 根的 overflow:hidden 裁剪区，负 margin-top 用引擎测得的高度
   （--dshsvc-header-h，ResizeObserver 实时校正；老内核无 RO 时回退常量）补位，
   否则留一条空带。
   v2.1.4 抖动修复：margin-top 是布局属性——逐帧过渡会让整根滚动体（万级像素高）
   每帧全量重排，实测每次沉浸切换 8-11 次 layout-shift（真机即「对话栏隐藏/出现
   转换阶段窗口抖动」）。现改为空间一步收齐（单次跳变），滑出动画只留给 transform
   （合成器动画，零重排）；头部补不透明底色，滑动期间盖住已上移的内容不叠字。 */
html[data-dshsvc-mobile] [data-dshsvc-chat-header] {
  transition: transform var(--ds-transition-duration-slow, .25s) var(--ds-ease-in-out, ease);
  background-color: var(--dsw-alias-bg-base, transparent) !important;
}
html[data-dshsvc-mobile][data-dshsvc-immersive] [data-dshsvc-chat-header] {
  transform: translateY(-100%) !important;
  margin-top: calc(0px - var(--dshsvc-header-h, 76px)) !important;
}
/* 左上角侧栏抽屉图标（FAB）在进入对话框隐藏全屏模式（沉浸态）时同步向上滑出淡出，
   参照右上角右侧栏抽屉按钮随顶栏上滑隐藏的体验，保持全屏阅读区域整洁。 */
html[data-dshsvc-mobile] [data-dshsvc-fab] {
  transition: transform var(--ds-transition-duration-slow, .25s) var(--ds-ease-in-out, ease),
    opacity var(--ds-transition-duration-slow, .25s) var(--ds-ease-in-out, ease);
}
html[data-dshsvc-mobile][data-dshsvc-immersive] [data-dshsvc-fab] {
  transform: translateY(calc(0px - var(--dshsvc-header-h, 76px) - env(safe-area-inset-top, 0px))) !important;
  opacity: 0 !important;
  pointer-events: none !important;
}
/* 0.2.2-alpha.3 起官方抽屉钮挂在帧根独立的 shell.leading 座（[data-shell-leading]），
   由 html[data-dshsvc-native-opener] 状态属性门控，避免全局祖先伪类重排扫描。 */
html[data-dshsvc-mobile][data-dshsvc-native-opener] [data-shell-leading] {
  transition: transform var(--ds-transition-duration-slow, .25s) var(--ds-ease-in-out, ease),
    opacity var(--ds-transition-duration-slow, .25s) var(--ds-ease-in-out, ease);
}
html[data-dshsvc-mobile][data-dshsvc-immersive][data-dshsvc-native-opener] [data-shell-leading] {
  transform: translateY(calc(0px - var(--dshsvc-header-h, 76px) - env(safe-area-inset-top, 0px))) !important;
  opacity: 0 !important;
  pointer-events: none !important;
}
@media (prefers-reduced-motion: reduce) {
  html[data-dshsvc-mobile][data-dshsvc-immersive] [data-composer-seat],
  html[data-dshsvc-mobile][data-dshsvc-immersive] [data-dshsvc-chat-header],
  html[data-dshsvc-mobile] [data-dshsvc-chat-header],
  html[data-dshsvc-mobile][data-dshsvc-immersive] [data-dshsvc-fab],
  html[data-dshsvc-mobile] [data-dshsvc-fab],
  html[data-dshsvc-mobile][data-dshsvc-immersive][data-dshsvc-native-opener] [data-shell-leading],
  html[data-dshsvc-mobile][data-dshsvc-native-opener] [data-shell-leading] { transition: none !important; }
}
`

      function createMobileAdaptation({ ctx, t, featureEnabled, createConversationNav }) {
        const state = {
          active: false,
          mq: null,
          mqHandler: null,
          frameObserver: null,
          mountObserver: null,
          workspaceObserver: null,
          errorHandler: null,
          resizeHandler: null,
          styleTag: null,
          backdrop: null,
          fab: null,
          debugChip: null,
          debugEnabled: false,
          errorCount: 0,
          drawerOpen: false,
          detailsOpen: false,
          // 0.1.5 官方右栏（rightbarCol）开合态：右缘手势/FAB 让位/debug 芯片用；
          // 与旧宿主的 detailsOpen 互斥——按 layout 服务能力判定形态（见 readOverlayState）。
          rightbarOpen: false,
          workspaceOpen: false,
          edgeGesture: null,
          // 边缘手势遥测：仅 debug 模式记录最近一次触摸的事件流（起触点、armed
          // 或拒绝原因、move 数、末次/取消时相对位移、是否补完成功），真机定位用
          edgeTelemetry: null,
          lastFabDisplay: null,
          lastBackdropDisplay: null,
          // —— 滑动沉浸（v0.36）状态 ——
          immersive: false,
          repinTimer: null,
          repinAnchor: null,
          repinToBottom: false,
          chatAvailable: false,
          chatScrollLastY: null,
          gestureAt: 0,
          immersiveAcc: 0,
          immersiveLockDir: null,
          zoneArmed: null,
          arrivalDone: false,
          // 最近一次回显的来路（gesture 手势 / arrival 到底 / focus 聚焦 / button
          // 点官方回底按钮）：debug 芯片真机定位「为什么没回显」用。
          lastRevealReason: null,
          headerEl: null,
          headerRO: null,
          seatRO: null,
        }

        // 导航器和媒体查询监听在功能首次启用时才创建，默认关闭时不注册宿主监听。
        let nav = null
        const navigation = () => (nav ??= createConversationNav())

        const layoutService = () => {
          try { return typeof ctx.get === 'function' ? ctx.get('layout') : undefined } catch (_) { return undefined }
        }

        const setHtmlFlag = (attr, on) => {
          const root = document.documentElement
          if (!root) return
          const has = typeof root.hasAttribute === 'function' ? root.hasAttribute(attr) : root.getAttribute?.(attr) !== null
          if (on && !has) { try { root.setAttribute(attr, '') } catch (_) {} }
          else if (!on && has) { try { root.removeAttribute(attr) } catch (_) {} }
        }

        const syncShellStateAttrs = () => {
          let hasOpener = false
          let hasMask = false
          let hasModal = false
          try { hasOpener = document.querySelector('[data-sidebar-opener]') !== null } catch (_) {}
          try { hasMask = document.querySelector('[data-sidebar-mask]') !== null } catch (_) {}
          try { hasModal = document.querySelector('[role="dialog"][aria-modal="true"]:not([data-shortcut-modal="sidebar"])') !== null } catch (_) {}
          setHtmlFlag('data-dshsvc-native-opener', hasOpener)
          setHtmlFlag('data-dshsvc-native-mask', hasMask)
          setHtmlFlag('data-dshsvc-modal-open', hasModal)
          setHtmlFlag('data-dshsvc-has-fab', state.fab !== null && state.fab.isConnected !== false)
        }

        const syncSurfaces = () => {
          // 详情列移动端永久离屏（CSS），backdrop 只服务侧栏抽屉；
          // 若外部把详情打开（openDetails），这里自愈式收掉，避免空态盖屏。
          if (state.detailsOpen) {
            const layout = layoutService()
            if (layout !== undefined) {
              try { layout.closeDetails() } catch (_) {}
            }
            state.detailsOpen = false
          }
          syncShellStateAttrs()
          // 抽屉开启时收起 FAB：关闭走外壳原生侧栏钮或外侧遮罩，绝不在
          // 抽屉面板上叠画第二套关闭件（真机反馈：
          // 那只会变成糊在侧栏 logo 上的不明物）。工作区侧板、官方右栏
          // 全屏抽屉同理互斥。
          // 变化才写：innerHTML/display 若无条件重写会喂活 body 级观察器死循环。
          const nextDisplay = (state.drawerOpen || state.workspaceOpen || state.rightbarOpen) ? 'none' : 'flex'
          if (state.fab !== null && state.lastFabDisplay !== nextDisplay) {
            state.lastFabDisplay = nextDisplay
            state.fab.style.display = nextDisplay
          }
          const backdropNext = state.drawerOpen ? 'block' : 'none'
          if (state.backdrop !== null && state.lastBackdropDisplay !== backdropNext) {
            state.lastBackdropDisplay = backdropNext
            state.backdrop.style.display = backdropNext
          }
          if (state.debugEnabled && state.debugChip !== null) updateDebugChip()
          decorateHeaderChips()
        }

        /** body 级监听的节流入口：同帧多次变更合并为一次读改（脏标记 + 单发调度），
            追踪校准定时器防抖复用，杜绝流式输出时堆积并发同步布局。 */
        let syncScheduled = false
        const syncTimers = { fast: null, settle1: null, settle2: null }
        const clearSyncTimers = () => {
          syncScheduled = false
          for (const key of ['fast', 'settle1', 'settle2']) {
            if (syncTimers[key] !== null) {
              try { clearTimeout(syncTimers[key]) } catch (_) {}
              syncTimers[key] = null
            }
          }
        }
        const runSyncPass = () => {
          if (!state.active) return
          try {
            readOverlayState()
            syncSurfaces()
          } catch (_) {}
        }
        const scheduleSync = () => {
          if (syncScheduled || !state.active) return
          syncScheduled = true
          // 定时器可能活过宿主环境/测试清理期——回调整体兜底，绝不外抛
          syncTimers.fast = setTimeout(() => {
            syncTimers.fast = null
            syncScheduled = false
            runSyncPass()
          }, 50)
          // 追踪采样：防抖合并，避免高频 DOM 变化堆积重复布局读。
          if (syncTimers.settle1 !== null) { try { clearTimeout(syncTimers.settle1) } catch (_) {} }
          if (syncTimers.settle2 !== null) { try { clearTimeout(syncTimers.settle2) } catch (_) {} }
          syncTimers.settle1 = setTimeout(() => { syncTimers.settle1 = null; runSyncPass() }, 400)
          syncTimers.settle2 = setTimeout(() => { syncTimers.settle2 = null; runSyncPass() }, 900)
        }

        const readOverlayState = () => {
          const frame = document.querySelector('[data-dshsvc-frame]')
          state.drawerOpen = frame !== null && !frame.hasAttribute('data-sidebar-collapsed')
          // 右列形态按官方右栏两态判断（开合口径与手势 fire 保持 100% 统一）：
          state.rightbarOpen = officialRightbarOpenedNow()
          const layout = layoutService()
          const rightbarMode = (layout !== undefined && typeof layout.openRightbar === 'function') || state.rightbarOpen
          state.detailsOpen = rightbarMode ? false : (frame !== null && !frame.hasAttribute('data-details-collapsed'))
          // 工作区侧板（外壳 tab 系统 nArs4W_panel）：可见 = 任一匹配节点解除
          // PanelHidden 且进入视口。注意 panelBody 等 同哈希同名 子串节点会混入
          // querySelector 匹配，必须逐个甄别取「或」，否则状态时对时错。
          state.workspaceOpen = false
          try {
            for (const el of document.querySelectorAll('[class*="nArs4W_panel"]')) {
              const cls = typeof el.className === 'string' ? el.className : ''
              if (/nArs4W_panelHidden/.test(cls)) continue
              const rect = el.getBoundingClientRect()
              if (rect.width > 0 && rect.left < window.innerWidth - 2 && getComputedStyle(el).visibility !== 'hidden') {
                state.workspaceOpen = true
                break
              }
            }
          } catch (_) { state.workspaceOpen = false }
          refreshImmersiveAvailability()
        }

        // ===== 滑动沉浸（v0.36）：方向手势藏「头部+composer」，三路回显 =====
        // 范围=整套、回显=上滑方向+常驻底部小把手、开关并入 mobileAdaptation（用户三问选型）。
        // 手势可信度是命门：流式贴底 scrollTo / 跳转 scrollIntoView 等程序化滚动必须无视——
        // 判据=800ms 手势窗口（touchstart/move/wheel 刷新时间戳），窗口外的 scroll 只更新基线、
        // 绝不翻转状态（贴底强制回显同样只认手势窗口内）。

        const cssVarSupported = (styleEl) => typeof styleEl.setProperty === 'function'

        const setHeaderHeightVar = (px) => {
          const styleEl = document.documentElement.style
          if (cssVarSupported(styleEl)) styleEl.setProperty('--dshsvc-header-h', `${Math.max(0, Math.round(px))}px`)
        }

        const setSeatWidthVar = (px) => {
          const styleEl = document.documentElement.style
          if (cssVarSupported(styleEl)) styleEl.setProperty('--dshsvc-seat-w', `${Math.max(0, Math.round(px))}px`)
        }

        /** 会话骨架三要素定位：全部官方属性钩子 + parentNode 走树，无类哈希。
         *  相位根与 scrollBody 之间可能隔着**任意层 display:contents 包裹**：0.1.2-alpha.2
         *  只多一层 .wSkVaW_body；0.2.3 起官方槽位与品牌层还会再插 data-slot /
         *  .q08b7a_layer（display:contents）——旧实现写死「最多上溯两层」会在最外层
         *  包裹处折断，phase=null 让 chatAvailable 恒 false、沉浸整链哑火（2026-11-29
         *  真机：长会话滑不动，scrollBody 祖先链 = q08b7a_layer → data-slot →
         *  .wSkVaW_body[phase 根]）。改为沿祖先逐层找 data-phase，最多 8 层、遇
         *  documentElement 即停；命中最近的相位根就采纳，不猜外层同名属性。 */
        const PHASE_CLIMB_MAX = 8
        const chatContext = () => {
          let scroller = null
          try { scroller = document.querySelector('[data-conversation-scroll]') } catch (_) { return null }
          if (scroller === null || scroller.isConnected === false) return null
          let rootEl = scroller.parentNode
          if (rootEl === null || rootEl === document.documentElement) return null
          let phase = null
          let cursor = rootEl
          for (let depth = 0; cursor !== null && cursor !== undefined && cursor !== document.documentElement && depth < PHASE_CLIMB_MAX; depth += 1) {
            let found = null
            try { found = cursor.getAttribute('data-phase') } catch (_) { break }
            if (found !== null) { rootEl = cursor; phase = found; break }
            cursor = cursor.parentNode
          }
          return { scroller, rootEl, phase }
        }

        /** 在某节点的子树里找第一个 HEADER 节点（限深，不依赖 querySelector，假桩环境全兼容）。 */
        const findHeaderNodeIn = (node, depthLeft) => {
          if (depthLeft <= 0 || node === null || typeof node.children === 'undefined' || node.children === null) return null
          for (const c of node.children || []) {
            const t = typeof c.tagName === 'string' ? c.tagName.toUpperCase() : ''
            if (t === 'HEADER') return c
            const deeper = findHeaderNodeIn(c, depthLeft - 1)
            if (deeper !== null) return deeper
          }
          return null
        }

        /**
         * 给会话头部打自有标记属性。
         * v0.36.1 真机取证两连修正（puppeteer29/30）：
         * ① rc.2 的 header 不是 root 直接子元素——官方把槽位内容包在一层
         *    <div data-slot="conversation.session.header"> 里，直接子扫描永远扑空；
         * ② 该包裹层是 display:contents（不产生盒子、getBoundingClientRect 恒 0），
         *    真正的布局占位者是内层 header 本人——transform/负 margin 必须落在它
         *    身上才有效果。因此双层穿透最终定位到【HEADER 节点】打标，RO 同步测其
         *    高度；找到后停止向上传递，兼容未来官方去掉包裹层的直渲染形态。
         */
        const tagChatHeader = (ctx) => {
          const rootEl = ctx !== null ? ctx.rootEl : null
          if (rootEl === null || typeof rootEl.children === 'undefined') return state.headerEl
          if (state.headerEl !== null && state.headerEl.isConnected) {
            try { state.headerEl.setAttribute('data-dshsvc-chat-header', '') } catch (_) {}
            return state.headerEl
          }
          let target = null
          for (const child of rootEl.children || []) {
            const tagName = typeof child.tagName === 'string' ? child.tagName.toUpperCase() : ''
            if (tagName === 'HEADER') { target = child; break }
          }
          if (target === null) {
            for (const child of rootEl.children || []) {
              const found = findHeaderNodeIn(child, 3)
              if (found !== null) { target = found; break }
            }
          }
          if (target !== null) {
            target.setAttribute('data-dshsvc-chat-header', '')
            state.headerEl = target
            measureChatHeader(target)
            return target
          }
          return null
        }

        /**
         * 窄屏计数芯片取数：把「N 个子智能体」/「N 个后台任务…」里的数字抽到
         * data-dshsvc-count。图标态下官方 count span 整段隐藏、CSS 用 ::after + attr()
         * 只画数字——这样不会把「个」字裁成半个（真机目视反馈）。
         * React 重渲染只覆盖它自己管理的文本/属性，不认 data-*，因此每轮同步幂等重打；
         * 值不变就不写，避免 body 级观察器自激。
         */
        const decorateHeaderChips = () => {
          // 幂等打标：同时维护计数数字、非 switcher 子代理根标记、任务运行标记及 titleCluster
          // 芯片在场标记，替代 15 处高频 :has() / :not(:has(...)) 样式重算；值不变不写 DOM。
          try {
            for (const root of document.querySelectorAll('[class*="ZKlsPq_root"]')) {
              const isSwitcher = typeof root.querySelector === 'function' && root.querySelector('[class*="ZKlsPq_switcherTrigger"]') !== null
              const cur = typeof root.getAttribute === 'function' ? root.getAttribute('data-dshsvc-chip-root') : null
              if (!isSwitcher && cur !== 'count') root.setAttribute('data-dshsvc-chip-root', 'count')
              else if (isSwitcher && cur !== null) root.removeAttribute('data-dshsvc-chip-root')
            }
          } catch (_) {}
          try {
            for (const cluster of document.querySelectorAll('[class*="wSkVaW_titleCluster"]')) {
              const hasChip = typeof cluster.querySelector === 'function' && cluster.querySelector('[class*="ZKlsPq_root"], [class*="QsffPG_trigger"]') !== null
              const cur = typeof cluster.hasAttribute === 'function' ? cluster.hasAttribute('data-dshsvc-has-chips') : cluster.getAttribute?.('data-dshsvc-has-chips') !== null
              if (hasChip && !cur) cluster.setAttribute('data-dshsvc-has-chips', '')
              else if (!hasChip && cur) cluster.removeAttribute('data-dshsvc-has-chips')
            }
          } catch (_) {}
          let nodes = []
          try { nodes = document.querySelectorAll('[class*="ZKlsPq_trigger"], [class*="QsffPG_trigger"]') } catch (_) { return }
          for (const el of nodes) {
            const cls = typeof el.className === 'string' ? el.className : ''
            if (/ZKlsPq_switcherTrigger/.test(cls)) continue
            if (/QsffPG_trigger/.test(cls)) {
              const running = typeof el.querySelector === 'function' && el.querySelector('[class*="QsffPG_textModeActivity"]') !== null
              const curRun = typeof el.hasAttribute === 'function' ? el.hasAttribute('data-dshsvc-chip-running') : el.getAttribute?.('data-dshsvc-chip-running') !== null
              if (running && !curRun) { try { el.setAttribute('data-dshsvc-chip-running', '') } catch (_) {} }
              else if (!running && curRun) { try { el.removeAttribute('data-dshsvc-chip-running') } catch (_) {} }
            }
            const label = typeof el.getAttribute === 'function' ? el.getAttribute('aria-label') : null
            const text = typeof el.textContent === 'string' ? el.textContent : ''
            const match = /(\d+)/.exec(label || '') || /(\d+)/.exec(text)
            if (match === null) continue
            const count = match[1]
            if (typeof el.getAttribute === 'function' && el.getAttribute('data-dshsvc-count') === count) continue
            try { el.setAttribute('data-dshsvc-count', count) } catch (_) {}
          }
        }

        /** 头部高度测量 → --dshsvc-header-h。无 ResizeObserver 的环境保持 CSS 常量兜底。 */
        const measureChatHeader = (headerEl) => {
          if (typeof ResizeObserver !== 'function') return
          if (state.headerRO !== null && state.headerRO.__el === headerEl) return
          if (state.headerRO !== null) { try { state.headerRO.disconnect() } catch (_) {} }
          try {
            const observer = new ResizeObserver(() => {
              try {
                const height = headerEl.offsetHeight
                if (typeof height === 'number' && height > 0) setHeaderHeightVar(height)
              } catch (_) {}
            })
            observer.__el = headerEl
            observer.observe(headerEl)
            state.headerRO = observer
            const initial = headerEl.offsetHeight
            if (typeof initial === 'number' && initial > 0) setHeaderHeightVar(initial)
          } catch (_) {
            state.headerRO = null
          }
        }

        /** 座宽测量 → --dshsvc-seat-w（沉浸态钉宽用）。只在**非沉浸**时写值：沉浸态座是
            absolute 铺满宽（正是要消除的 +7px 摆幅），绝不能把那个宽度写进变量。 */
        const measureComposerSeat = (seatEl) => {
          if (typeof ResizeObserver !== 'function') return
          if (state.seatRO !== null && state.seatRO.__el === seatEl) return
          if (state.seatRO !== null) { try { state.seatRO.disconnect() } catch (_) {} }
          try {
            const observer = new ResizeObserver(() => {
              if (state.immersive) return
              try {
                const width = seatEl.getBoundingClientRect().width
                if (typeof width === 'number' && width > 0) setSeatWidthVar(width)
              } catch (_) {}
            })
            observer.__el = seatEl
            observer.observe(seatEl)
            state.seatRO = observer
            if (!state.immersive) {
              const initial = seatEl.getBoundingClientRect().width
              if (typeof initial === 'number' && initial > 0) setSeatWidthVar(initial)
            }
          } catch (_) {
            state.seatRO = null
          }
        }

        const nodeContains = (ancestor, node) => {
          let cursor = node
          while (cursor !== null && cursor !== undefined) {
            if (cursor === ancestor) return true
            cursor = cursor.parentNode
          }
          return false
        }

        /** 会话滚动体是否停在内容末尾（按当前几何判定；沉浸态下末尾不含 composer 占位）。 */
        const scrollerAtContentEnd = () => {
          const ctx = chatContext()
          if (ctx === null || ctx.scroller === null) return false
          try {
            const scrollTop = Number(ctx.scroller.scrollTop)
            const scrollHeight = Number(ctx.scroller.scrollHeight)
            const clientHeight = Number(ctx.scroller.clientHeight)
            if (!Number.isFinite(scrollTop) || !Number.isFinite(scrollHeight) || !Number.isFinite(clientHeight)) return false
            return scrollHeight - clientHeight - scrollTop <= IMMERSIVE_BOTTOM_PX
          } catch (_) { return false }
        }

        /** 回显贴底补偿：沉浸态让出的 composer 占位随属性移除收回，可滚动长度因此变长 ——
            回显前若停在内容末尾，不补偿就会把最后一段推到输入框下面（真机反馈「输出跑到对话框
            下面去了」）。两条纪律：① 等手势停稳（260ms 无新滚动）再对齐，绝不和进行中的手指
            抢位置；② 对齐前复查「此刻仍在末尾」——占位刚收回，末尾在几何上表现为距底约一个
            座高 + 原空档，超过这个量说明用户已经往回读了，此时对齐会把人硬拽到底，必须放弃。 */
        const IMMERSIVE_REPIN_SETTLE_MS = 260

        const revealRepinIfStillAtEnd = () => {
          state.repinTimer = null
          // 判据用「回显当下的滚动位置」而不是几何差值：占位收回会让距底从 ~0 变 ~一个座高，
          // 拿阈值去猜容易差几像素失灵。用户是否往回读，直接看 scrollTop 有没有变小最可靠。
          const anchor = state.repinAnchor
          const snapToBottom = state.repinToBottom
          state.repinAnchor = null
          state.repinToBottom = false
          const ctx = chatContext()
          if (ctx === null || ctx.scroller === null) return
          try {
            const scrollTop = Number(ctx.scroller.scrollTop)
            const scrollHeight = Number(ctx.scroller.scrollHeight)
            const clientHeight = Number(ctx.scroller.clientHeight)
            if (!Number.isFinite(scrollTop) || !Number.isFinite(scrollHeight) || !Number.isFinite(clientHeight)) return
            // 取「最大滚动位置」而不是 scrollHeight：真实浏览器会自行 clamp，假桩环境需同一语义。
            const floor = Math.max(0, scrollHeight - clientHeight)
            if (snapToBottom) {
              // 「点回底」模式：跳转目标按点击当下的滚动高度算，而回显刚把坐位收回文档流，
              // 真实末尾还会更远 —— 只要求停稳时仍在末尾一带，已往回读（超过底部区）就放弃。
              if (floor - scrollTop > IMMERSIVE_BOTTOM_PX) return
              ctx.scroller.scrollTop = floor
              return
            }
            if (anchor === null) return
            if (scrollTop < anchor - 4) return   // 回显后用户已往回读 → 放弃，绝不把人拽到底
            ctx.scroller.scrollTop = floor
          } catch (_) {}
        }

        const scheduleImmersiveRepin = (anchor, snapToBottom = false) => {
          cancelImmersiveRepin()
          state.repinAnchor = anchor
          state.repinToBottom = snapToBottom
          try {
            state.repinTimer = setTimeout(revealRepinIfStillAtEnd, IMMERSIVE_REPIN_SETTLE_MS)
          } catch (_) { revealRepinIfStillAtEnd() }
        }

        const cancelImmersiveRepin = () => {
          state.repinAnchor = null
          state.repinToBottom = false
          if (state.repinTimer === null) return
          try { clearTimeout(state.repinTimer) } catch (_) {}
          state.repinTimer = null
        }

        const setImmersive = (hidden, reason = null) => {
          if (!state.active || !state.chatAvailable) hidden = false
          if (state.immersive === hidden) return
          // 回显前先按**沉浸几何**判定是否停在内容末尾（属性一去掉几何就变了）。
          const repinAnchor = !hidden && scrollerAtContentEnd() ? Number((chatContext() || {}).scroller?.scrollTop) : null
          const repin = repinAnchor !== null && Number.isFinite(repinAnchor)
          state.immersive = hidden
          if (!hidden && reason !== null) state.lastRevealReason = reason
          const htmlEl = document.documentElement
          try {
            if (hidden) htmlEl.setAttribute('data-dshsvc-immersive', '')
            else htmlEl.removeAttribute('data-dshsvc-immersive')
          } catch (_) {}
          if (hidden) cancelImmersiveRepin()
          else if (repin) scheduleImmersiveRepin(repinAnchor)
          if (state.debugEnabled) updateDebugChip()
        }

        /** 清掉沉浸态与手势基线（阶段切换/不可滚/卸载共用）。 */
        const resetImmersive = () => {
          state.chatScrollLastY = null
          state.immersiveAcc = 0
          state.immersiveLockDir = null
          state.zoneArmed = null
          state.arrivalDone = false
          setImmersive(false)
        }

        /** 会话可用性门控：无会话/hero/settling/内容不可滚时整体禁用并复位。 */
        const refreshImmersiveAvailability = () => {
          const ctx = chatContext()
          let available = false
          if (ctx !== null && ctx.phase === 'active') {
            tagChatHeader(ctx)
            decorateHeaderChips()
            const seat = (() => { try { return document.querySelector('[data-composer-seat]') } catch (_) { return null } })()
            if (seat !== null && nodeContains(ctx.scroller, seat)) {
              measureComposerSeat(seat)
              let scrollTop = NaN; let scrollHeight = NaN; let clientHeight = NaN
              try {
                scrollTop = Number(ctx.scroller.scrollTop)
                scrollHeight = Number(ctx.scroller.scrollHeight)
                clientHeight = Number(ctx.scroller.clientHeight)
              } catch (_) {}
              available = Number.isFinite(scrollTop) && Number.isFinite(scrollHeight) && Number.isFinite(clientHeight) &&
                scrollHeight - clientHeight > IMMERSIVE_MIN_SCROLLABLE_PX
            }
          }
          state.chatAvailable = available
          if (!available) resetImmersive()
        }

        const gestureFresh = () => {
          const now = Date.now()
          return state.gestureAt > 0 && now - state.gestureAt <= GESTURE_WINDOW_MS
        }

        /** scroll 捕获监听的主判定（v0.36.1 真机返工）。
            首版拿「单次 scroll 事件的位移」比阈值：测试桩一步跳 70px 必中，真机拖拽
            每帧只产生几像素的高频增量，单个事件永远摸不到 64px —— 表现即「下滑几乎
            不触发」。现改为**方向累加器**：手势窗口内的位移连续求和（反向滚动自然
            抵消），越过阈值立即翻转并清零；窗口外/大跳变只重基线与累加器，绝不翻转
            （流式贴底 scrollTo、scrollIntoView 跳转全部免疫）。
            聚焦硬阻断同步移除（首版只要焦点在输入框里就压住一切方向判定——打完字
            去读历史是常态操作，表现为整个功能失灵）：获焦仅保留「立即回显」一次，
            之后滑动照常生效。 */
        const evaluateImmersiveScroll = (scroller) => {
          if (!state.active || !state.chatAvailable) return
          let scrollTop = NaN; let scrollHeight = NaN; let clientHeight = NaN
          try {
            scrollTop = Number(scroller.scrollTop)
            scrollHeight = Number(scroller.scrollHeight)
            clientHeight = Number(scroller.clientHeight)
          } catch (_) { return }
          if (!Number.isFinite(scrollTop) || !Number.isFinite(scrollHeight) || !Number.isFinite(clientHeight)) return
          const lastY = state.chatScrollLastY === null ? scrollTop : state.chatScrollLastY
          const delta = scrollTop - lastY
          state.chatScrollLastY = scrollTop
          // 免疫层：程序化滚动（无手势窗口）或单事件大跳变 → 只重基线与累加器。
          // 窗口一过再到达的事件一律视为外壳自驱（贴底锚定），顺手把残留累加清零，
          // 保证下一次真实触摸从干净状态起算。
          if (!gestureFresh() || Math.abs(delta) > IMMERSIVE_DELTA_CAP_PX) {
            state.immersiveAcc = 0
            return
          }
          // 已在内容末尾的沉浸态：往回一点点就该回显。末尾之后没有更多「前进」内容，
          // 任何向后位移只可能是要回看或要操作；再用 24px 迟滞带会让人「点回底后
          // 上滑一下再下滑、还要试几次」（2026-09-15 真机反馈）。
          // 判据用**本事件之前**的位置（lastY）：往回的第一个像素就已经让当前 scrollTop
          // 离开末尾（实测 8px），拿当前值判永远不成立。只有严格停在滚动末端才放宽，
          // 阅读中途的迟滞带原样保留。
          if (state.immersive && delta < 0 && lastY + clientHeight >= scrollHeight - 1) {
            state.immersiveAcc = 0
            state.immersiveLockDir = -1
            setImmersive(false, 'gesture')
            return
          }
          // 到底回显：仅认「本手势起点在底部区之外、正向下滑跨入边界」的到达；
          // 程序化贴底进不了手势层。起点就在区内的新手势不得触发（否则区内每次
          // 下拉都会被抢着掀开，沉浸根本无法维持）；向上经过底部区也不得进入本分支
          // （与累加器的向上回显打架：前一事件刚显示、下一事件又被藏回）。
          const inBottomZone = scrollTop + clientHeight >= scrollHeight - IMMERSIVE_BOTTOM_PX
          if (state.zoneArmed === null) state.zoneArmed = inBottomZone
          if (
            state.zoneArmed === false && inBottomZone && !state.arrivalDone &&
            state.immersive && delta > 0
          ) {
            state.arrivalDone = true
            state.immersiveAcc = 0
            state.immersiveLockDir = 1
            setImmersive(false, 'arrival')
            return
          }
          // 同方向手势段内只翻转一次（方向锁）：到底回显后继续滑入底部的剩余动量
          // 不允许把刚回显的界面再次藏起（真机三连教训）。反向滚动或下一次触摸解锁。
          const dirSign = Math.sign(delta)
          if (dirSign !== 0 && state.immersiveLockDir !== null) {
            if (dirSign === -state.immersiveLockDir) state.immersiveLockDir = null
            else { state.immersiveAcc = 0; return }
          }
          // 方向段语义：手势一反转就清零重来——隐藏触发后的下滑残量不允许
          // 吃掉下一次上滑的前几像素，否则回显也会「感觉失灵」（真机二连教训）。
          if (state.immersiveAcc > 0 && delta < 0) state.immersiveAcc = 0
          else if (state.immersiveAcc < 0 && delta > 0) state.immersiveAcc = 0
          state.immersiveAcc += delta
          if (state.immersiveAcc > IMMERSIVE_ACC_CLAMP_PX) state.immersiveAcc = IMMERSIVE_ACC_CLAMP_PX
          else if (state.immersiveAcc < -IMMERSIVE_ACC_CLAMP_PX) state.immersiveAcc = -IMMERSIVE_ACC_CLAMP_PX
          if (state.immersiveAcc >= IMMERSIVE_HIDE_PX) {
            state.immersiveAcc = 0
            state.immersiveLockDir = 1
            setImmersive(true)
          } else if (state.immersiveAcc <= -IMMERSIVE_SHOW_PX) {
            state.immersiveAcc = 0
            state.immersiveLockDir = -1
            setImmersive(false, 'gesture')
          }
        }

        /** 捕获式 scroll 监听挂在根元素上：scroll 事件不冒泡但捕获可达，
            会话切换/视图重建换节点也无需重绑。 */
        const onDocumentScroll = (event) => {
          if (!state.active) return
          let el = event && event.target
          for (let depth = 0; el !== null && el !== undefined && depth < 6; depth += 1) {
            if (typeof el.hasAttribute === 'function') {
              try { if (el.hasAttribute('data-conversation-scroll')) { evaluateImmersiveScroll(el); return } } catch (_) {}
            }
            el = el.parentNode
          }
        }

        const markGesture = () => {
          state.gestureAt = Date.now()
          state.immersiveLockDir = null // 新触摸开始：同方向段锁作废
          state.zoneArmed = null        // 底部区基线待首个事件采样
          state.arrivalDone = false
        }

        const onFocusIn = (event) => {
          if (!state.active) return
          let seat = null
          try { seat = document.querySelector('[data-composer-seat]') } catch (_) { return }
          if (seat === null) return
          // v0.36.1：聚焦只负责「立即回显」；此后滑动照常生效（首版的
          // 聚焦硬阻断把「打完字读历史」这一常态场景整个压死，已撤）。
          if (nodeContains(seat, event?.target)) {
            state.immersiveAcc = 0
            if (state.immersive) setImmersive(false, 'focus')
          }
        }

        /** 点官方「回到底部」按钮 → 立即回显（2026-09-15 真机反馈：点回底后
            composer 不回来，要手动上滑一点再下滑、还得试几次）。
            官方 toBottom 只是一次 `el.scrollTop = el.scrollHeight` 的瞬时赋值：在引擎
            的免疫层里和流式贴底同形（无手势窗口/超 200px 跳变一律不翻转），所以「用户
            到底了」这个事实引擎看不见——只有事件目标能表达它，故按点击目标识别，不猜位移。
            点完跳转还会在点按自身开出的 800ms 手势窗口里留下同向前进位移（跳 64~200px
            时足以把刚回显的界面立刻再藏回去），因此顺手落一个方向锁吞掉它；
            反方向位移照常解锁，后续滑动不受影响。 */
        const onChatClick = (event) => {
          if (!state.active || !state.chatAvailable || !state.immersive) return
          if (!navigation().isToBottomButton(event && event.target)) return
          state.immersiveAcc = 0
          state.immersiveLockDir = 1
          setImmersive(false, 'button')
          // 官方这一跳按「点按当下」的滚动高度算目标，而回显刚把坐位收回文档流、真实末尾
          // 还会更远；不补一次对齐就只能等外壳自己跟随（实测 0.5s 起步，且不一定发生，
          // 停在距底 ~76px 处 = 最后一段压在输入框下）。停稳时仍在末尾一带才对，往回读放弃。
          scheduleImmersiveRepin(null, true)
        }

        // ===== 边缘手势开合抽屉（2026-09 用户点名）=====
        // 边缘手势开合抽屉：右滑开官方左抽屉 / 开着时反向滑关；左滑开官方右栏
        // 抽屉（无右栏则手势无效）/ 开着时反向滑关。识别器与沉浸引擎共用
        // documentElement 捕获式监听；所有判定只消费触摸坐标，绝不可 preventDefault
        //（passive），翻转动作在阈值达成后走既有服务/DOM 缝。
        // 状态读取铁律：arm（touchstart）与 fire（touchmove 达阈值）都实时重读
        // DOM 缝，绝不消费观察器缓存的 state.rightbarOpen（50ms 调度窗口会陈旧）。

        /** 兼容桩环境的首触点提取：真浏览器读 touches[0]，桩直接给同形对象。 */
        const edgeTouchPoint = (event) => {
          try {
            const list = event !== null && event !== undefined && event.touches !== undefined && event.touches !== null && event.touches.length > 0
              ? event.touches
              : (event !== null && event !== undefined ? event.changedTouches : null)
            if (list === undefined || list === null || list.length === 0) return null
            const x = Number(list[0].clientX)
            const y = Number(list[0].clientY)
            if (!Number.isFinite(x) || !Number.isFinite(y)) return null
            return { x, y }
          } catch (_) { return null }
        }

        /** 左抽屉实时开合态：true=折叠（含 frame 缺席的骨架未就绪期）。 */
        const leftDrawerCollapsedNow = () => {
          try {
            const frame = document.querySelector('[data-dshsvc-frame]')
            return frame === null || frame.hasAttribute('data-sidebar-collapsed')
          } catch (_) { return true }
        }

        const sidebarRightService = () => {
          try { return typeof ctx.get === 'function' ? ctx.get('sidebarRight') : undefined } catch (_) { return undefined }
        }

        /** 官方右栏存在性与展开态分别判断。面板和内部 toggle 在收起时仍挂载，
            不能拿 toggle 的存在性判断展开；展开按钮只在折叠时出现。
            无挂载面板及活跃服务时手势无效。 */
        const officialRightbarAvailableNow = () => {
          try {
            if (document.querySelector('[data-sidebar-right-expand], [data-sidebar-right-toggle], [data-sidebar-right-panel]') !== null) {
              return true
            }
          } catch (_) {}
          const sr = sidebarRightService()
          return sr !== undefined && typeof sr.toggleExpanded === 'function' && sr.active() !== undefined
        }

        const officialRightbarOpenedNow = () => {
          if (!officialRightbarAvailableNow()) return false
          // 1. 服务层权威判断（读当前会话的 layout.expanded）
          const sr = sidebarRightService()
          if (sr !== undefined && typeof sr.isExpanded === 'function') {
            try {
              const exp = sr.isExpanded()
              if (typeof exp === 'boolean') return exp
            } catch (_) {}
          }
          // 2. DOM 展开标记：面板展开时带有 [data-sidebar-right-open] 属性
          try {
            if (document.querySelector('[data-sidebar-right-open]') !== null) return true
          } catch (_) {}
          // 3. 常驻展开钮存在时必为折叠态（避免将常驻 DOM 内的折叠收起按钮误读为展开态）
          try {
            if (document.querySelector('[data-sidebar-right-expand]') !== null) return false
          } catch (_) {}
          // 4. 外壳 frame 兜底（桌面/平板非全屏 track 模式）：cols.rightbar > 0 时无 data-rightbar-collapsed
          try {
            const frame = document.querySelector('[data-dshsvc-frame]')
            if (frame !== null && !frame.hasAttribute('data-rightbar-collapsed')) return true
          } catch (_) {}
          return false
        }

        /**
         * 驱动官方右栏开合：
         * 1. 优先直接点击官方对应的按钮（与用户手点展开 ExpandButton / 收起 toggle 同链路，
         *    成功立即返回，绝不穿透调用服务层导致同一手势下重复翻转/开了又关）；
         * 2. 其次通过官方 sidebarRight 服务切换会话右栏状态（方向复核，防误反转）；
         * 3. 极简布局外壳降级（测试桩未挂载组件但提供了 layout 服务时）。
         */
        const toggleOfficialRightbar = (wantOpen) => {
          // 1. 优先直接触发官方对应的开合按钮
          try {
            const btn = wantOpen
              ? document.querySelector('[data-sidebar-right-expand]')
              : (document.querySelector('[data-sidebar-right-open] [data-sidebar-right-toggle]') || (officialRightbarOpenedNow() ? document.querySelector('[data-sidebar-right-toggle]') : null))
            if (btn !== null && typeof btn.click === 'function') {
              btn.click()
              return true
            }
          } catch (_) {}

          // 2. 服务层：通过官方 sidebarRight 服务切换会话右栏状态（方向复核）
          const sr = sidebarRightService()
          if (sr !== undefined && typeof sr.toggleExpanded === 'function') {
            try {
              if (typeof sr.isExpanded !== 'function' || sr.isExpanded() !== wantOpen) {
                sr.toggleExpanded()
                return true
              }
            } catch (_) {}
          }

          // 3. 布局外壳呈现同步（极简测试桩或外壳 grid 呈现）
          const layout = layoutService()
          if (layout !== undefined) {
            try {
              if (wantOpen && typeof layout.openRightbar === 'function') {
                layout.openRightbar(false, true)
                return true
              } else if (!wantOpen && typeof layout.closeRightbar === 'function') {
                layout.closeRightbar()
                return true
              }
            } catch (_) {}
          }

          return false
        }

        /** 模态全屏态门控：与移动 CSS 的 body:has 规则同一判定选择器。
            桩环境的 matchesSelector 不支持带值选择器时恒回 null → 视为无模态。
            0.2.2-alpha.3 起侧栏抽屉自身也是 role="dialog" aria-modal —— 必须排除，
            否则「抽屉开着 → 滑动手势（滑关）」会被自己误判成模态而整条放弃
            （真机复现：开抽屉后左滑不关）。老宿主抽屉无 dialog 语义，行为不变。 */
        const modalOpenNow = () => {
          try {
            if (typeof document.querySelectorAll !== 'function') return document.querySelector('[role="dialog"][aria-modal="true"]') !== null
            for (const dialog of document.querySelectorAll('[role="dialog"][aria-modal="true"]')) {
              const kind = typeof dialog.getAttribute === 'function' ? dialog.getAttribute('data-shortcut-modal') : null
              if (kind !== 'sidebar') return true
            }
            return false
          } catch (_) { return false }
        }

        /** 起点是否在某【可交互横滚】内容内（CodeMirror 横滚区、tab 条、统计条）：
            这类横滑属于内容自身的滚动语义，不得触发边缘手势。
            判据必须同时满足 scrollWidth > clientWidth **且** computed
            overflow-x ∈ {auto, scroll, overlay}——只看 scrollWidth 会把
            「纵向滚动 + overflow-x:hidden 裁剪」的容器误判成横滚区：会话
            滚动体带一个宽代码块（横向溢出只是被裁掉、用户横拖它毫无反应）
            就会把对话页全部边缘手势杀掉（真机第二轮「开不了」的主嫌疑）。
            限深向上走、到 body 即止——根元素级溢出属布局 bug，不拿来禁手势。 */
        const insideHorizontalScroller = (node) => {
          try {
            let cursor = node
            for (let depth = 0; cursor !== null && cursor !== undefined && depth < 8; depth += 1) {
              if (cursor === document.body || cursor === document.documentElement) return false
              if (typeof cursor.scrollWidth === 'number' && typeof cursor.clientWidth === 'number' &&
                cursor.scrollWidth > cursor.clientWidth + 1) {
                // 溢出还需「可横向滚」才算横滚语义：hidden/visible/clip 的横向
                // 溢出是裁剪不是滚动。无 getComputedStyle（极简桩）时保守沿用
                // 旧判据（真实浏览器必有 CSSOM，不受影响）。
                if (typeof getComputedStyle !== 'function') return true
                const style = getComputedStyle(cursor)
                const overflowX = style !== null && style !== undefined ? String(style.overflowX || '') : ''
                if (overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'overlay') return true
              }
              cursor = cursor.parentNode
            }
          } catch (_) {}
          return false
        }

        /** 手势追踪种类/遥测原因的语义 token（评审收敛：不裸写魔法串）。 */
        const EDGE_KIND = {
          open: 'open',
          leftClose: 'left-close',
          rightClose: 'right-close',
          leftOpen: 'left-open',
          rightOpen: 'right-open',
          // 遥测原因 token（渲染时经词典翻译，绝不直接进 UI）
          multiTouch: 'multi-touch',
          modal: 'modal',
          hScroll: 'h-scroll',
          noPoint: 'no-point',
          absentRight: 'right-absent',
          badButton: 'toggle-unavailable',
          noTracker: 'no-tracker',
        }

        /**
         * 开合动作统一包装：两个抽屉（左侧栏 / 官方右栏）的 target 描述 +
         * 单一执行器。门控语义：状态已是要达成的样子时 no-op（防 arm 后被
         * 抢先翻转的竞态）；左抽屉缺 layout 服务时静默放弃；右栏执行失败
         * 时回报执行结果给遥测。
         */
        const drawerTargets = {
          left: {
            opened: () => !leftDrawerCollapsedNow(),
            toggle: () => {
              const layout = layoutService()
              if (layout === undefined) return false
              try { layout.toggleSidebar(); return true } catch (_) { return false }
            },
          },
          right: {
            opened: () => officialRightbarOpenedNow(),
            toggle: (wantOpen) => toggleOfficialRightbar(wantOpen),
          },
        }
        const fireDrawer = (side, wantOpen) => {
          const target = drawerTargets[side]
          if (target === undefined) return false
          if (target.opened() === wantOpen) return false
          return target.toggle(wantOpen) === true
        }

        /** touchstart：清旧追踪 → 多指/模态直接放弃 → 决定是否 arm。
            arm 规则（优先级即互斥）：某抽屉开着 → 只 arm 它的关闭追踪（任意起点，
            横滚内容除外）；双关 → arm 开启追踪（真机第三轮用户点名：对齐关闭手势
            的任意起点语义，方向在 fire 时结算——+x 开左抽屉、−x 开右栏）。
            debug 模式下全程写遥测：armed/拒绝原因 + 起触点，配合芯片读数定位真机。 */
        const onEdgeTouchStart = (event) => {
          if (!state.active) return
          state.edgeGesture = null
          const tele = state.debugEnabled ? { start: '—', kind: '—', moves: 0, last: '—', cancel: '—', fired: false } : null
          state.edgeTelemetry = tele
          try {
            if (event !== null && event !== undefined && event.touches !== undefined && event.touches !== null && event.touches.length > 1) {
              if (tele !== null) tele.kind = EDGE_KIND.multiTouch
              return
            }
          } catch (_) {}
          if (modalOpenNow()) {
            if (tele !== null) tele.kind = EDGE_KIND.modal
            return
          }
          const point = edgeTouchPoint(event)
          if (point === null) {
            if (tele !== null) tele.kind = EDGE_KIND.noPoint
            return
          }
          if (tele !== null) tele.start = `${Math.round(point.x)},${Math.round(point.y)}`
          const leftOpen = !leftDrawerCollapsedNow()
          const rightAvailable = officialRightbarAvailableNow()
          const rightOpen = rightAvailable && officialRightbarOpenedNow()
          if (leftOpen || rightOpen) {
            // 关闭追踪：任意起点，但横滚内容（编辑器/tab 条）的横滑是内容滚动语义
            if (insideHorizontalScroller(event?.target)) {
              if (tele !== null) tele.kind = EDGE_KIND.hScroll
              return
            }
            state.edgeGesture = { kind: leftOpen ? EDGE_KIND.leftClose : EDGE_KIND.rightClose, edge: null, startX: point.x, startY: point.y, at: Date.now(), fired: false }
            if (tele !== null) tele.kind = leftOpen ? EDGE_KIND.leftClose : EDGE_KIND.rightClose
            return
          }
          // 开启追踪：任意起点；横滚内容内不起（编辑器/统计条的横滑是内容滚动语义）
          if (insideHorizontalScroller(event?.target)) {
            if (tele !== null) tele.kind = EDGE_KIND.hScroll
            return
          }
          // 贴边起滑记录在案：只有贴边起点享有 touchcancel/短拂两类放宽补完
          //（系统手势竞争只存在于屏幕边缘），非贴边起点走完整触发阈
          const vw = Number(window.innerWidth)
          let edge = null
          if (point.x <= EDGE_ZONE_PX) edge = 'left'
          else if (Number.isFinite(vw) && point.x >= vw - EDGE_ZONE_PX) edge = 'right'
          state.edgeGesture = { kind: EDGE_KIND.open, edge, startX: point.x, startY: point.y, at: Date.now(), fired: false }
          if (tele !== null) tele.kind = edge === 'left' ? EDGE_KIND.leftOpen : edge === 'right' ? EDGE_KIND.rightOpen : EDGE_KIND.open
          if (state.debugEnabled) updateDebugChip()
        }

        /** 共用判定：纵向主导即作废（滚动/沉浸优先）→ 达阈值 fire 一次并锁定
            （fired 后同一触摸内不重复翻转）。threshold 由调用方给：触摸存活期间
            用完整触发阈，touchcancel/touchend 补完用放宽阈。返回是否发生了值得
            刷新遥测的事件（fire 或记录了原因）。 */
        const evaluateEdgeGesture = (gesture, point, threshold) => {
          if (gesture === null || gesture.fired || point === null) return false
          const dx = point.x - gesture.startX
          const dy = point.y - gesture.startY
          if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > EDGE_SLANT_PX) {
            state.edgeGesture = null
            return false
          }
          // 方向结算：关闭追踪方向固定（left-close 沿 −x、right-close 沿 +x）；
          // 开启追踪方向在达阈时结算——+x 开左抽屉、−x 开右栏（右栏缺席则该向
          // 无效并记录原因，对齐「不存在支持右侧栏的插件则无效」的语义）。
          let side = null
          let wantOpen = false
          let kind = null
          if (gesture.kind === EDGE_KIND.open) {
            if (dx >= threshold) { side = 'left'; wantOpen = true; kind = EDGE_KIND.leftOpen }
            else if (dx <= -threshold) {
              side = 'right'; wantOpen = true; kind = EDGE_KIND.rightOpen
              if (!officialRightbarAvailableNow()) {
                // 官方右栏未就绪（如处于 Hero 首页或非会话状态）：记录专属原因
                if (state.edgeTelemetry !== null) state.edgeTelemetry.reason = EDGE_KIND.absentRight
                return true
              }
            }
          } else if (gesture.kind === EDGE_KIND.leftClose) {
            if (dx <= -threshold) { side = 'left'; kind = EDGE_KIND.leftClose }
          } else if (gesture.kind === EDGE_KIND.rightClose) {
            if (dx >= threshold) { side = 'right'; kind = EDGE_KIND.rightClose }
          }
          if (side === null) return false
          const executed = fireDrawer(side, wantOpen)
          gesture.fired = true
          if (state.edgeTelemetry !== null) {
            state.edgeTelemetry.fired = executed
            state.edgeTelemetry.kind = kind
            if (!executed && kind === EDGE_KIND.rightOpen) {
              // 动作未生效：右栏开关钮不可用（无会话态 aria-disabled 等）
              state.edgeTelemetry.reason = EDGE_KIND.badButton
            }
          }
          return true
        }

        const onEdgeTouchMove = (event) => {
          const gesture = state.edgeGesture
          if (gesture === null || gesture.fired) return
          // 中途并指（评审 Spec 防御）：单指起滑后第二指落下（捏合/双指操作），
          // 触摸序列不得被结算成边缘手势——move 阶段复查并作废追踪
          try {
            if (event !== null && event !== undefined && event.touches !== undefined && event.touches !== null && event.touches.length > 1) {
              state.edgeGesture = null
              if (state.edgeTelemetry !== null) state.edgeTelemetry.reason = EDGE_KIND.multiTouch
              if (state.debugEnabled) updateDebugChip()
              return
            }
          } catch (_) {}
          const point = edgeTouchPoint(event)
          const tele = state.edgeTelemetry
          if (tele !== null && point !== null) {
            tele.moves += 1
            tele.last = `${Math.round(point.x - gesture.startX)},${Math.round(point.y - gesture.startY)}`
          }
          const notable = evaluateEdgeGesture(gesture, point, EDGE_TRIGGER_PX)
          if (state.debugEnabled && notable) updateDebugChip()
        }

        /** touchend：只对【贴边起滑的开启追踪】做快速短拂补完——横移主导 ≥32px、
            起触到抬手 ≤260ms 的快拂，是「系统手势没接管但位移不足完整阈」的最
            自然形态（类原生抽屉的速度语义）。非贴边起点与关闭路径不做短拂放大；
            静止短触（FAB 点击、选择长按）位移为零自然不命中。绝不刷新 800ms
            手势窗口——沉浸引擎语义：touchend 不是可信手势信号。 */
        const onEdgeTouchEnd = (event) => {
          const gesture = state.edgeGesture
          if (gesture === null || gesture.fired) {
            state.edgeGesture = null
            return
          }
          const lenient = gesture.kind === 'open' && gesture.edge !== null
          const point = lenient ? edgeTouchPoint(event) : null
          if (lenient && point !== null && Date.now() - gesture.at <= EDGE_FLICK_MS) {
            evaluateEdgeGesture(gesture, point, EDGE_FLICK_PX)
          }
          state.edgeGesture = null
          if (state.debugEnabled && gesture.fired) updateDebugChip()
        }

        /** touchcancel = 触摸被浏览器/系统接管（边缘返回手势、原生滚动接管等）。
            系统手势竞争只存在于屏幕边缘：仅【贴边起滑的开启追踪】用取消事件的
            最终触点按放宽阈值（EDGE_CANCEL_PX）补完——右向横移就被系统截走的
            触摸，意图显然是开抽屉；纵向主导的（原生滚动接管）由共用判定的斜率
            检查天然拒绝。非贴边起点与关闭路径不做补完（不扰动已验证的行为）。 */
        const onEdgeTouchCancel = (event) => {
          const gesture = state.edgeGesture
          const tele = state.edgeTelemetry
          if (gesture === null) {
            if (tele !== null) tele.cancel = EDGE_KIND.noTracker
            if (state.debugEnabled) updateDebugChip()
            return
          }
          const lenient = gesture.kind === 'open' && gesture.edge !== null
          const point = edgeTouchPoint(event)
          if (tele !== null && point !== null) {
            tele.cancel = `${Math.round(point.x - gesture.startX)},${Math.round(point.y - gesture.startY)}`
          }
          if (lenient) evaluateEdgeGesture(gesture, point, EDGE_CANCEL_PX)
          state.edgeGesture = null
          if (state.debugEnabled) updateDebugChip()
        }

        const immersiveListeners = [
          ['scroll', onDocumentScroll, { capture: true, passive: true }],
          ['touchstart', markGesture, { capture: true, passive: true }],
          ['touchmove', markGesture, { capture: true, passive: true }],
          ['touchstart', onEdgeTouchStart, { capture: true, passive: true }],
          ['touchmove', onEdgeTouchMove, { capture: true, passive: true }],
          // 只清边缘追踪器/补完被接管的触摸，不刷新手势窗口（见各自注释）
          ['touchend', onEdgeTouchEnd, { capture: true, passive: true }],
          ['touchcancel', onEdgeTouchCancel, { capture: true, passive: true }],
          ['wheel', markGesture, { capture: true, passive: true }],
          ['focusin', onFocusIn, { capture: true }],
          // 官方「回到底部」按钮：跳转本身是程序化滚动，只有点击目标能表达用户意图。
          // 捕获阶段挂在 documentElement 上，早于 React 在根容器上的 onClick，
          // 所以回显先于官方 `scrollTop = scrollHeight` 落地（随之贴到收回坐位后的新末尾）。
          ['click', onChatClick, { capture: true }],
        ]
        let immersiveBound = false

        const attachImmersiveListeners = () => {
          if (immersiveBound) return
          immersiveBound = true
          for (const [type, handler, opts] of immersiveListeners) {
            try { document.documentElement.addEventListener(type, handler, opts) } catch (_) {}
          }
        }

        const detachImmersiveListeners = () => {
          if (!immersiveBound) return
          immersiveBound = false
          for (const [type, handler, opts] of immersiveListeners) {
            try { document.documentElement.removeEventListener(type, handler, opts) } catch (_) {}
          }
        }

        const FAB_OPEN_ICON =
          '<svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
          '<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" stroke="currentColor" stroke-width="1.5"/>' +
          '<line x1="6.25" y1="3.5" x2="6.25" y2="12.5" stroke="currentColor" stroke-width="1.5"/></svg>'

        const updateDebugChip = () => {
          const chip = state.debugChip
          if (chip === null) return
          const onOff = (value) => (value ? t('mobile.debug.stateOn') : t('mobile.debug.stateOff'))
          // 回显来路：真机「为什么没回显 / 是谁把它掀开的」一读即知。
          const revealReason = (token) => {
            if (token === 'gesture') return t('mobile.debug.immersive.reason.gesture')
            if (token === 'arrival') return t('mobile.debug.immersive.reason.arrival')
            if (token === 'focus') return t('mobile.debug.immersive.reason.focus')
            if (token === 'button') return t('mobile.debug.immersive.reason.button')
            return token
          }
          const lines = [
            [
              `${t('mobile.debug.viewport')} ${window.innerWidth}×${window.innerHeight}`,
              `≤1023 ${onOff(state.active)}`,
              `${t('mobile.debug.drawer')} ${onOff(state.drawerOpen)}`,
              `${t('mobile.debug.details')} ${onOff(state.detailsOpen)}`,
              `${t('mobile.debug.rightbar')} ${onOff(state.rightbarOpen)}`,
              `${t('mobile.debug.immersive')} ${onOff(state.immersive)}` +
                (state.lastRevealReason === null ? '' : `(${revealReason(state.lastRevealReason)})`),
              `${t('mobile.debug.errors')} ${state.errorCount}`,
            ].join(' · '),
          ]
          // 边缘遥测第二行：起触点 + armed/拒绝原因 + move 数 + 末次相对位移 +
          // 取消时相对位移 + 遥测原因 + 是否生效。真机「开不了」时读这行即可
          // 区分「没到阈值 / 被横滚拦截 / 右栏缺席 / 开关钮不可用」。种类与原因
          // token 一律经词典翻译（评审：debug 面也是用户可见 UI，不得硬编码文案）。
          const edgeKindLabel = (token) => {
            if (token === EDGE_KIND.leftOpen) return t('mobile.debug.edge.leftOpen')
            if (token === EDGE_KIND.rightOpen) return t('mobile.debug.edge.rightOpen')
            if (token === EDGE_KIND.leftClose) return t('mobile.debug.edge.leftClose')
            if (token === EDGE_KIND.rightClose) return t('mobile.debug.edge.rightClose')
            if (token === EDGE_KIND.open) return t('mobile.debug.edge.open')
            if (token === EDGE_KIND.multiTouch) return t('mobile.debug.edge.reason.multiTouch')
            if (token === EDGE_KIND.modal) return t('mobile.debug.edge.reason.modal')
            if (token === EDGE_KIND.hScroll) return t('mobile.debug.edge.reason.hScroll')
            if (token === EDGE_KIND.noPoint) return t('mobile.debug.edge.reason.noPoint')
            if (token === EDGE_KIND.absentRight) return t('mobile.debug.edge.reason.absentRight')
            if (token === EDGE_KIND.badButton) return t('mobile.debug.edge.reason.badButton')
            if (token === EDGE_KIND.noTracker) return t('mobile.debug.edge.reason.noTracker')
            return token
          }
          const tele = state.edgeTelemetry
          if (tele !== null && tele.start !== undefined) {
            let line = `${t('mobile.debug.edge')} ${t('mobile.debug.edge.fieldStart')}(${tele.start}) ${edgeKindLabel(tele.kind)} ${t('mobile.debug.edge.fieldMoves')}${tele.moves} ${t('mobile.debug.edge.fieldLast')}(${tele.last}) ${t('mobile.debug.edge.fieldCancel')}(${edgeKindLabel(tele.cancel)})`
            if (tele.reason !== undefined) line += ` ${t('mobile.debug.edge.fieldReason')}(${edgeKindLabel(tele.reason)})`
            if (tele.fired) line += ' ✓'
            lines.push(line)
          }
          chip.textContent = lines.join('\n')
        }

        /** 给外壳三栏骨架打自有标记属性；找不到骨架（异常布局）时返回 false 跳过抽屉件。 */
        const tagShellFrame = () => {
          // overlayLayer 是 frame 的子元素且带官方 data-shell-overlay 属性（源码核实）
          const overlayLayer = document.querySelector('[data-shell-overlay]')
          const frame = overlayLayer !== null ? overlayLayer.parentNode : null
          if (frame === null || frame === document.documentElement) return false
          frame.setAttribute('data-dshsvc-frame', '')
          let sawSidebar = false
          let sawCenter = false
          let sawDetails = false
          let sawRightbar = false
          for (const child of frame.children) {
            const className = typeof child.className === 'string' ? child.className : ''
            if (!sawSidebar && /sidebarCol/.test(className)) {
              child.setAttribute('data-dshsvc-sidebar', '')
              sawSidebar = true
            } else if (!sawCenter && /centerCol/.test(className)) {
              child.setAttribute('data-dshsvc-center', '')
              sawCenter = true
            } else if (!sawDetails && /detailsCol/.test(className)) {
              child.setAttribute('data-dshsvc-details', '')
              sawDetails = true
            } else if (!sawRightbar && /rightbarCol/.test(className)) {
              child.setAttribute('data-dshsvc-rightbar', '')
              frame.setAttribute('data-dshsvc-has-rightbar', '')
              sawRightbar = true
            }
          }
          if (!sawRightbar) frame.removeAttribute('data-dshsvc-has-rightbar')
          return true
        }

        const WORKSPACE_PANEL_SELECTOR = '[class*="nArs4W_panel"]'
        const HEADER_CHIP_SELECTOR = '[class*="ZKlsPq_trigger"], [class*="QsffPG_trigger"]'
        const MOUNTED_MOBILE_SURFACE_SELECTORS = [
          WORKSPACE_PANEL_SELECTOR,
          HEADER_CHIP_SELECTOR,
          '[data-conversation-scroll]',
          '[data-composer-seat]',
          '[data-sidebar-opener]',
          '[data-sidebar-mask]',
          '[role="dialog"]',
          '[data-sidebar-right-open]',
          '[data-sidebar-right-expand]',
          '[data-sidebar-right-toggle]',
          'header',
        ]
        // 合并选择器：每个变化节点至多扫描一次子树，滚动体自身样式变化不触发校准。
        const mountedSelector = MOUNTED_MOBILE_SURFACE_SELECTORS.join(', ')
        const attributeSelector = MOUNTED_MOBILE_SURFACE_SELECTORS.filter((selector) => selector !== '[data-conversation-scroll]').join(', ')
        const interiorSelector = `${WORKSPACE_PANEL_SELECTOR}, ${HEADER_CHIP_SELECTOR}`
        const containsSurface = (node, selector) => {
          if (!node || node.nodeType === 3) return false
          return node.matches?.(selector) === true || node.querySelector?.(selector) != null
        }
        const nodeInsideMobileInterior = (node) => node?.closest?.(interiorSelector) != null
        const WORKSPACE_RELEVANT_ATTRIBUTES = new Set([
          'data-phase',
          'data-conversation-scroll',
          'data-composer-seat',
          'data-sidebar-right-open',
          'data-sidebar-right-expand',
        ])
        const workspaceMutationRelevant = (records) => {
          // 测试桩/极简观察器可能不带 records：保守刷新，保持旧行为。
          if (!Array.isArray(records) || records.length === 0) return true
          for (const record of records) {
            if (record === null || typeof record !== 'object') return true
            const target = record.target
            if (record.type === 'attributes') {
              if (target === document.body || target === document.documentElement) return true
              if (WORKSPACE_RELEVANT_ATTRIBUTES.has(record.attributeName)) return true
              if (containsSurface(target, attributeSelector) || nodeInsideMobileInterior(target)) return true
            } else if (record.type === 'childList') {
              if (nodeInsideMobileInterior(target)) return true
              for (const node of record.addedNodes || []) {
                if (containsSurface(node, mountedSelector)) return true
              }
              for (const node of record.removedNodes || []) {
                if (containsSurface(node, mountedSelector)) return true
              }
            }
          }
          return false
        }
        const SHELL_OVERLAY_SELECTOR = '[data-shell-overlay]'
        const mountMutationRelevant = (records) => {
          if (!Array.isArray(records) || records.length === 0) return true
          for (const record of records) {
            if (record === null || typeof record !== 'object') return true
            if (record.type !== 'childList') continue
            for (const node of record.addedNodes || []) {
              if (node === null || node === undefined || typeof node !== 'object') continue
              try {
                if (typeof node.matches === 'function' && node.matches(SHELL_OVERLAY_SELECTOR)) return true
                if (typeof node.querySelector === 'function' && node.querySelector(SHELL_OVERLAY_SELECTOR) !== null) return true
              } catch (_) {}
            }
          }
          return false
        }
        /** 建 backdrop/FAB 并接上抽屉状态观察。外壳骨架就绪才算成功；
            手机直接窄屏冷加载时骨架往往还没挂载（真机反馈：抽屉钮缺失 +
            官方 rail 残留，就是这个竞态），失败则由 watchForShell 重试。 */
        const buildSurfaces = () => {
          if (state.fab !== null) return true
          if (!tagShellFrame()) return false
          state.backdrop = document.createElement('div')
          state.backdrop.setAttribute('data-dshsvc-backdrop', '')
          state.backdrop.setAttribute('aria-hidden', 'true')
          Object.assign(state.backdrop.style, {
            position: 'fixed', inset: '0', zIndex: '31', display: 'none',
            background: 'rgba(0,0,0,.42)', backdropFilter: 'blur(1px)',
          })
          state.backdrop.addEventListener('click', () => {
            const layout = layoutService()
            if (layout === undefined) return
            if (state.drawerOpen) layout.toggleSidebar()
          })
          document.body.appendChild(state.backdrop)

          state.fab = document.createElement('button')
          state.fab.type = 'button'
          state.fab.setAttribute('data-dshsvc-fab', '')
          state.fab.setAttribute('aria-label', t('mobile.fab.label'))
          // 样式对齐外壳幽灵图标钮（设置关闭钮同族：28px 圆形、透明底、主题色），
          // 位置钉会话头部左上角（safe-area 感知），图标为侧栏面板开关。
          Object.assign(state.fab.style, {
            position: 'fixed',
            left: 'calc(env(safe-area-inset-left, 0px) + 10px)',
            top: 'calc(env(safe-area-inset-top, 0px) + 12px)',
            width: '32px', height: '32px', borderRadius: '16px', zIndex: '33', display: 'flex',
            alignItems: 'center', justifyContent: 'center',
            border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-primary)',
            padding: '0', cursor: 'pointer', touchAction: 'manipulation',
          })
          state.fab.innerHTML =
            '<svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
            '<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" stroke="currentColor" stroke-width="1.5"/>' +
            '<line x1="6.25" y1="3.5" x2="6.25" y2="12.5" stroke="currentColor" stroke-width="1.5"/></svg>'
          // 标准 click 是唯一激活路径：浏览器会把一次触屏手势归一为一个 click，
          // 同时保留鼠标、键盘与辅助技术支持。不得在 pointerdown 提前翻转再按时间窗
          // 吞合成 click——主线程忙时 click 可晚到时间窗外，导致同一短按开后又关，
          // 表现成「必须长按才能打开」。touch-action:manipulation 已消除旧式点按延迟。
          state.fab.addEventListener('click', () => {
            const layout = layoutService()
            if (layout !== undefined) layout.toggleSidebar()
          })
          document.body.appendChild(state.fab)
          readOverlayState()

          // 不在 sidebarCol 上代理关闭：侧栏右上角已有外壳原生 toggle。若祖先再监听
          // click，同一事件会先由按钮关闭、再冒泡触发第二次 toggle，结果立即重新打开。
          // 抽屉关闭路径只保留原生 toggle 与外侧 backdrop，两者职责互不重叠。

          // 工作区侧板（nArs4W_panel，fixed z25 层）不受三栏属性驱动；
          // body 级监听只置脏标记、单发调度处理（绝不在回调里同步写 DOM，
          // 否则 写DOM→再触发→再写 的自激循环会打满主线程，页面永久转圈）
          try {
            state.workspaceObserver = new MutationObserver((records) => {
              if (!syncScheduled && workspaceMutationRelevant(records)) scheduleSync()
            })
            state.workspaceObserver.observe(document.body, {
              attributes: true,
              attributeFilter: [
                'class', 'style', 'hidden', 'aria-label', 'role', 'aria-modal',
                'data-phase', 'data-conversation-scroll', 'data-composer-seat',
                'data-sidebar-opener', 'data-sidebar-mask',
                'data-sidebar-right-open', 'data-sidebar-right-expand',
              ],
              childList: true,
              subtree: true,
            })
          } catch (_) {
            state.workspaceObserver = null
          }

          // frame 属性观察是抽屉状态主驱动：同步处理（监听范围受控、无自激风险）
          state.frameObserver = new MutationObserver(() => {
            readOverlayState()
            syncSurfaces()
          })
          const frame = document.querySelector('[data-dshsvc-frame]')
          if (frame !== null) state.frameObserver.observe(frame, { attributes: true, attributeFilter: ['data-sidebar-collapsed', 'data-details-collapsed', 'data-rightbar-collapsed'] })

          if (state.mountObserver !== null) { state.mountObserver.disconnect(); state.mountObserver = null }
          syncSurfaces()
          return true
        }

        /** 外壳骨架晚挂载的重试观察：AppFrame 一进 DOM 就补建抽屉件。 */
        const watchForShell = () => {
          if (state.mountObserver !== null || typeof MutationObserver !== 'function') return
          try {
            state.mountObserver = new MutationObserver((records) => {
              if (mountMutationRelevant(records)) buildSurfaces()
            })
            state.mountObserver.observe(document.documentElement, { childList: true, subtree: true })
          } catch (_) {
            state.mountObserver = null
          }
        }

        const ensureViewportCover = () => {
          for (const meta of document.querySelectorAll('meta[name="viewport"]')) {
            const content = meta.getAttribute('content') || ''
            if (/(^|,)\s*viewport-fit\s*=/.test(content)) continue
            meta.setAttribute('content', content.trim() === '' ? 'viewport-fit=cover' : content.trim() + ', viewport-fit=cover')
          }
        }

        const activate = () => {
          if (state.active) return
          if (layoutService() === undefined) return // 无官方 layout 服务时不出交互件，避免不可收起的抽屉
          state.active = true
          // 全部规则的作用域开关：CSS 与 DOM 标记都以它为门
          document.documentElement.setAttribute('data-dshsvc-mobile', '')
          ensureViewportCover()
          state.styleTag = document.createElement('style')
          state.styleTag.dataset.plugin = '@gehennawu/dsh-service'
          state.styleTag.dataset.pluginCss = '@gehennawu/dsh-service/mobile.css'
          state.styleTag.textContent = MOBILE_CSS
          document.head.appendChild(state.styleTag)
          if (!buildSurfaces()) watchForShell()
          attachImmersiveListeners()
          refreshImmersiveAvailability()

          let debugRequested = false
          try { debugRequested = new URLSearchParams(window.location.search).has(MOBILE_DEBUG_PARAM) } catch (_) {}
          if (debugRequested) {
            state.debugEnabled = true
            state.errorHandler = () => {
              state.errorCount += 1
              updateDebugChip()
            }
            window.addEventListener('error', state.errorHandler)
            state.resizeHandler = () => updateDebugChip()
            window.addEventListener('resize', state.resizeHandler)
            state.debugChip = document.createElement('div')
            state.debugChip.setAttribute('data-dshsvc-debug', '')
            Object.assign(state.debugChip.style, {
              position: 'fixed', left: '8px', bottom: 'calc(env(safe-area-inset-bottom, 0px) + 8px)',
              zIndex: '60', maxWidth: '94vw', padding: '4px 8px', borderRadius: '8px',
              font: '11px/1.5 var(--ds-font-family-code, monospace)',
              background: 'var(--dsw-alias-bg-layer-2, #333)', color: 'var(--dsw-alias-label-primary, #eee)',
              pointerEvents: 'none', whiteSpace: 'pre-wrap', overflow: 'hidden', textOverflow: 'ellipsis',
            })
            state.debugChip.title = t('mobile.debug.title')
            document.body.appendChild(state.debugChip)
            updateDebugChip()
          }
          syncSurfaces()
        }

        const deactivate = () => {
          if (!state.active) return
          state.active = false
          clearSyncTimers()
          state.drawerOpen = false
          state.detailsOpen = false
          state.rightbarOpen = false
          state.edgeGesture = null
          state.edgeTelemetry = null
          detachImmersiveListeners()
          document.documentElement.removeAttribute('data-dshsvc-mobile')
          document.documentElement.removeAttribute('data-dshsvc-immersive')
          document.documentElement.removeAttribute('data-dshsvc-native-opener')
          document.documentElement.removeAttribute('data-dshsvc-native-mask')
          document.documentElement.removeAttribute('data-dshsvc-modal-open')
          document.documentElement.removeAttribute('data-dshsvc-has-fab')
          if (state.headerRO !== null) {
            try { state.headerRO.disconnect() } catch (_) {}
            state.headerRO = null
          }
          if (state.seatRO !== null) {
            try { state.seatRO.disconnect() } catch (_) {}
            state.seatRO = null
          }
          state.headerEl = null
          if (state.frameObserver !== null) { state.frameObserver.disconnect(); state.frameObserver = null }
          if (state.workspaceObserver !== null) { state.workspaceObserver.disconnect(); state.workspaceObserver = null }
          if (state.mountObserver !== null) { state.mountObserver.disconnect(); state.mountObserver = null }
          if (state.errorHandler !== null) window.removeEventListener('error', state.errorHandler)
          if (state.resizeHandler !== null) window.removeEventListener('resize', state.resizeHandler)
          state.errorHandler = null
          state.resizeHandler = null
          for (const el of [state.styleTag, state.backdrop, state.fab, state.debugChip]) {
            if (el !== null && el.isConnected) el.remove()
          }
          for (const el of document.querySelectorAll('[data-dshsvc-count],[data-dshsvc-chip-root],[data-dshsvc-chip-running],[data-dshsvc-has-chips]')) {
            try {
              el.removeAttribute('data-dshsvc-count')
              el.removeAttribute('data-dshsvc-chip-root')
              el.removeAttribute('data-dshsvc-chip-running')
              el.removeAttribute('data-dshsvc-has-chips')
            } catch (_) {}
          }
          for (const el of document.querySelectorAll('[data-dshsvc-frame],[data-dshsvc-has-rightbar],[data-dshsvc-sidebar],[data-dshsvc-center],[data-dshsvc-details],[data-dshsvc-rightbar],[data-dshsvc-chat-header]')) {
            el.removeAttribute('data-dshsvc-frame')
            el.removeAttribute('data-dshsvc-has-rightbar')
            el.removeAttribute('data-dshsvc-sidebar')
            el.removeAttribute('data-dshsvc-center')
            el.removeAttribute('data-dshsvc-details')
            el.removeAttribute('data-dshsvc-rightbar')
            el.removeAttribute('data-dshsvc-chat-header')
          }
          const headerStyle = (() => { try { return document.documentElement.style } catch (_) { return null } })()
          if (headerStyle !== null) {
            try { headerStyle.removeProperty('--dshsvc-header-h') } catch (_) { headerStyle['--dshsvc-header-h'] = '' }
          }
          state.styleTag = null
          state.backdrop = null
          state.fab = null
          cancelImmersiveRepin()
          state.debugChip = null
          state.debugEnabled = false
          resetImmersive()
        }

        const evaluate = () => {
          if (!featureEnabled('mobileAdaptation')) {
            deactivate()
            return
          }
          ensureMedia()
          const want = state.mq !== null && state.mmqMatches()
          if (want) activate()
          else deactivate()
        }

        const dispose = () => {
          deactivate()
          if (state.mq !== null && state.mqHandler !== null) {
            if (typeof state.mq.removeEventListener === 'function') state.mq.removeEventListener('change', state.mqHandler)
            else if (typeof state.mq.removeListener === 'function') state.mq.removeListener('change', state.mqHandler)
          }
          state.mqHandler = null
        }

        let mediaRequested = false
        const ensureMedia = () => {
          if (mediaRequested) return
          mediaRequested = true
          // 测试环境可能只提供最小桩；不支持时仅停用移动适配。
          try {
            state.mq = window.matchMedia(MOBILE_ACTIVE_QUERY)
          } catch (_) {
            state.mq = null
          }
          state.mmqMatches = () => {
            try { return state.mq !== null && state.mq.matches === true } catch (_) { return false }
          }
          if (state.mq !== null) {
            state.mqHandler = () => evaluate()
            if (typeof state.mq.addEventListener === 'function') state.mq.addEventListener('change', state.mqHandler)
            else if (typeof state.mq.addListener === 'function') state.mq.addListener(state.mqHandler)
          }
        }

        return { evaluate, dispose }
      }
