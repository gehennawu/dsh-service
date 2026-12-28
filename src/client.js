// Browser half of @gehennawu/dsh-service
// 设置面板「服务控制」：版本信息 + 检查更新 + 一键重启
window.__ModuleLoader__.load({
  id: '@gehennawu/dsh-service',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    const React = require('react')
    const NS = 'dsh-service'
    // ── 模型厂家/渠道图标（v1.8 新增）静态面 ──
    // 静态常量与纯解析函数放在工厂作用域（与 FILE_EDITOR_* 同规），既让 exports 能直接
    // 引用（apply 内的局部声明在导出点不可见），也便于测试直达。
    // 渲染路径由数据里的 c 字段决定，全部实测过（scripts/probe-model-icon-dom.mjs）：
    //   c=0（mono）mask + background-color:currentColor —— 颜色交给主题文字色，
    //              浅色 rgb(97,102,107) / 暗色 rgb(207,211,214) 自动跟随，零特判；
    //   c=1（color）background-image 原样上品牌色。
    // data-URI 是独立文档上下文，**不继承 currentColor**，所以 mono 必须走 mask
    // （直接写 fill="currentColor" 的 data-URI 会渲染成全黑/全透明）。
    const MODEL_ICON_ATTR = 'data-dshsvc-model-icon'
    const MODEL_ICON_SEAT_ATTR = 'data-dshsvc-model-icon-seat'
    const MODEL_ICON_VAR = '--dshsvc-model-icon'
    // 图标尺寸走变量：基准 15px，逐图标可被数据里的光学修正系数（o）覆盖。
    const MODEL_ICON_SIZE_VAR = '--dshsvc-model-icon-size'
    const MODEL_ICON_BASE_PX = 15
    const MODEL_ICON_VIEWBOX = '0 0 24 24'
    // ── 触发钮锚点（修复 DSH 桌面端图标全灭）────────────────────────────
    // 官方 ModelSelect 的 CSS Module 类名哈希**随构建漂移**，且桌面端与发行包不是同一套：
    // npm 0.1.7-rc.2 / 0.2.0-rc.1 = `_7KE1Ra_`、DSH 桌面端 0.2.0-rc.1 = `u91W7W_`、
    // 桌面端 0.2.0-rc.2 = `wq12jW_`——三次构建三个命名空间（桌面端那套 95 个前缀与发行包
    // 无一相同，内联的构建路径一个在 D:\develop、一个在 /home/runner/work）。写死哈希在
    // 桌面端一条都命中不到 → 图标**静默**失效：不报错、功能开关看着还是开的（真机现场）。
    // 故绘制规则只认**自有属性**：由引擎运行期按官方稳定锚点找到触发钮本体并打标，
    // 样式表里不再出现官方类名哈希。
    const MODEL_ICON_TRIGGER_ATTR = 'data-dshsvc-model-icon-trigger'
    // 触发钮的三级官方锚点（取证：0.1.5-rc.2 与 0.2.0-rc.2 桌面端产物）：
    //   ① slot 宿主 —— 官方 SlotOutlet 渲染 `<div data-slot={slotKey} style="display:contents">`
    //      （0.1.5-rc.2 自己的 CSS 就在指认 `[data-slot=conversation.session]`；0.2.0-rc.2
    //      桌面端 renderer 源码逐字是 `"data-slot": slotKey`）。该座 kind:single、官方
    //      ModelSelect 独占，其中第一个 button 就是触发钮。
    //   ② 触发钮自身的 `aria-haspopup="menu"` —— 桌面端 0.2.0-rc.2 实测恒在、不带条件。
    //   ③ 老发行包的旧类名哈希（npm 0.1.7-rc.2 / 0.2.0-rc.1；0.1.5-rc.2 产物里连这个哈希
    //      都没有，故它只是兜底、不是主路径）。
    const MODEL_SLOT_KEY = 'conversation.input.model'
    const MODEL_TRIGGER_ARIA_SELECTOR = 'button[aria-haspopup="menu"]'
    const MODEL_TRIGGER_LEGACY_SELECTOR = 'button[class*="_7KE1Ra_trigger"]'
    // 官方图标让位变量：官方样式是 `.triggerIcon{display:var(--dsh-composer-model-icon-display,none)}`
    // （桌面端 0.2.0-rc.2 产物逐字如此；slot 契约自 0.2.0-rc.1 起就写明这一对变量）。
    // 我方图标画到钮上之后把该变量在钮上压成 none，官方那枚通用图标自然让位，窄态不必
    // 再用类名哈希去隐藏。老宿主没有这条规则，那两条旧隐藏规则保留兜底——那边
    // mobile.css 用 `[class*="_7KE1Ra_triggerIcon"]{display:block!important}` 参与竞争，
    // 只有同为 !important 的规则才压得住，写变量在那里不管用。
    const MODEL_ICON_OFFICIAL_VAR = '--dsh-composer-model-icon-display'
    // ── 模型选择弹窗「分组标题（厂家/渠道商）」前的同一枚图标 ──
    // 官方 ModelSelect 的二级列表按 provider 分组，分组标题在 ≤0.2.0-rc.1 为 `_7KE1Ra_groupTitle`，
    // 在 ≥0.2.0-rc.2 重构为 MenuGroup（`[data-menu-group-heading]`），
    // 只渲染 group.name 一个文本节点，没有任何厂家标识。这里用同一套数据与渲染路径
    // 在其前画一枚图标：与 composer 座不同，菜单是**运行期才出现**的 DOM（官方在
    // 打开菜单时才 portal 一个 `<section role="group">` 列表），且每个分组是**不同**
    // 的 provider，所以不能像座上那样把变量挂在一个稳定锚点上——改为由引擎逐个分组
    // 打标（见 src/client/model-icons.js 的 decorateMenuGroups）。
    const MENU_GROUP_ATTR = 'data-dshsvc-model-group'
    // 标记本插件画出的图标节点：图标是**插入的真实子元素**而不是伪元素。标题的内容
    // 由官方 React 渲染，伪元素只能附着在标题自身、必然排到文本之后（表现为「渠道名
    // 后」），要放到名字**前**只能插入节点；重算时按该属性只摘自己插入的那一枚。
    const MENU_GROUP_ICON_ATTR = 'data-dshsvc-model-group-icon'
    // 分组标题只有一行、字号 12px（官方 line-height 18px）；图标取同一量级，
    // 由样式表统一尺寸与对齐，JS 侧只负责插节点。
    const MENU_GROUP_ICON_PX = 13
    // 分组标题的官方锚点：≥0.2.0-rc.2 的分组由官方 MenuGroup primitive 渲染——
    // `<section role="group" aria-labelledby data-menu-group><div data-menu-group-heading>渠道名`，
    // 该数据属性跨构建稳定（桌面端 0.2.0-rc.2 产物逐字如此，桌面端与发行包共用同一份
    // primitive）；≤0.2.0-rc.1 只有旧类名哈希。
    // **必须限定在模型菜单根之内**：MenuGroup 是官方通用 primitive，插件管理页、输入触发器
    // 等多处菜单都在用它，全局裸查会把厂家图标画到无关菜单的分组标题上。菜单根由触发钮的
    // `aria-controls` 指向的 portal 节点（官方 MenuSurface id）定位——该链路是 ARIA 语义，
    // 与类名哈希无关。
    const MENU_GROUP_TITLE_SELECTOR = '[data-menu-group-heading]'
    const MENU_GROUP_TITLE_LEGACY_SELECTOR = '[class*="_7KE1Ra_groupTitle"]'

    // 离线图标规格固定；按实际命中编码，不以用户提供的渠道名作为缓存键。
    const iconUris = new WeakMap()
    const modelIconDataUri = (spec, useMask) => {
      const mode = useMask ? 'mask' : 'color'
      const cached = iconUris.get(spec) || {}
      if (cached[mode]) return cached[mode]
      const viewBox = spec.v || MODEL_ICON_VIEWBOX
      const paint = useMask ? ' fill="#000" color="#000"' : ''
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"${paint}>${spec.m}</svg>`
      cached[mode] = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
      iconUris.set(spec, cached)
      return cached[mode]
    }

    // ── 额度查询（v0.18）：环与统计卡共用一份快照、一个轮询器；上游节流全部收敛在宿主。 ──
    // 快照仓放在工厂作用域（而非 apply 内）：模型图标的「余额查询手动适配判定」
    // 与自动化测试直视都需要在 apply 之外读到它；订阅方（圆环/额度页/图标引擎）
    // 全部各自随 effect/Fiber 清理，仓本身无生命周期副作用。
    const QUOTA_ICON_KINDS_KEY = 'dsh-service-quota-icon-kinds'
    const readCachedQuotaIconKinds = () => {
      try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(QUOTA_ICON_KINDS_KEY) : null
        if (!raw) return {}
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
        const clean = {}
        for (const [key, kind] of Object.entries(parsed)) {
          if (typeof key === 'string' && key !== '' && typeof kind === 'string' && Object.prototype.hasOwnProperty.call(MODEL_ICON_QUOTA_KINDS, kind)) {
            clean[key] = kind
          }
        }
        return clean
      } catch (_) {
        return {}
      }
    }
    const writeCachedQuotaIconKinds = (rows) => {
      try {
        if (typeof localStorage === 'undefined' || !Array.isArray(rows)) return
        const next = {}
        for (const candidate of rows) {
          const name = typeof candidate?.provider === 'string' ? candidate.provider.trim().toLowerCase() : ''
          const kind = typeof candidate?.kind === 'string' ? candidate.kind : ''
          if (name !== '' && candidate.adapted === true && (candidate.kindSource === undefined || candidate.kindSource === 'config') && Object.prototype.hasOwnProperty.call(MODEL_ICON_QUOTA_KINDS, kind)) {
            next[name] = kind
          }
        }
        if (Object.keys(next).length === 0) localStorage.removeItem(QUOTA_ICON_KINDS_KEY)
        else localStorage.setItem(QUOTA_ICON_KINDS_KEY, JSON.stringify(next))
      } catch (_) {}
    }
    const quotaStore = {
      snapshot: { providers: [], serverTime: 0 },
      published: false,
      listeners: new Set(),
      subscribe(listener) {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
      },
      getSnapshot() {
        return this.snapshot
      },
      publish(next) {
        this.snapshot = next
        this.published = true
        writeCachedQuotaIconKinds(next?.providers)
        for (const listener of [...this.listeners]) {
          try { listener() } catch (_) {}
        }
      },
    }

    // ── 余额查询「手动适配」→ 厂家图标（识别的兜底来源）────────────────────
    // 渠道名匹配不中时（自定义中转名：cpa、relay-xxx…），识别退而参考用户在余额查询里
    // 给该渠道手动适配的类型：适配成哪个 kind，就显示哪个 kind 的厂家图标。
    // CPA 因此只是本表的一行，不再是 `resolveModelIcon` 里的特例——旧行为
    // （只有手动适配成 cliproxy 才显示 CPA 标、且与渠道名无关）逐字保留。
    //
    // 两个前提缺一不可：
    //   ① 显式适配（kindSource === 'config'）：仅由 baseURL 自动推断出来的类型不算
    //      「用户手动适配过」，否则任何命中主机白名单的渠道都会凭空长出图标；
    //   ② 只作兜底：渠道名能识别时**以名字为准**（叫 cpa 却适配成 openrouter 时，
    //      仍按名字规则回落官方默认图标，不冒充 OpenRouter）。
    // 映射值必须是 MODEL_ICON_DATA 里真实存在的 slug（单测逐条断言）。
    const MODEL_ICON_QUOTA_KINDS = {
      'opencode-go': 'opencode',
      'zai-coding-cn': 'zhipu',
      'openrouter': 'openrouter',
      'kimi': 'kimi',
      'siliconflow': 'siliconcloud',
      'deepseek': 'deepseek',
      'cliproxy': 'cliproxy',
      'xiaomi-token-plan-cn': 'xiaomi',
      'stepfun': 'stepfun',
      'stepfun-step-plan': 'stepfun',
      'command-goat': 'commandcode',
    }

    /**
     * 取该 provider 在余额查询（quotaStore）中手动适配成的 kind；没有则 null。
     * 判定标准：快照中存在对应 provider 行，adapted 为 true，且 kindSource 为显式配置
     * （undefined 视作显式——老宿主快照不带该字段）。
     */
    const quotaAdaptedKindInStore = (provider) => {
      if (typeof provider !== 'string' || provider === '') return null
      const key = provider.trim().toLowerCase()
      try {
        if (typeof quotaStore !== 'object' || quotaStore === null || typeof quotaStore.getSnapshot !== 'function') return null
        if (quotaStore.published !== true) {
          const cached = readCachedQuotaIconKinds()[key]
          return typeof cached === 'string' ? cached : null
        }
        const snapshot = quotaStore.getSnapshot()
        const rows = Array.isArray(snapshot?.providers) ? snapshot.providers : []
        const row = rows.find((candidate) => {
          const name = typeof candidate?.provider === 'string' ? candidate.provider.trim().toLowerCase() : ''
          return name === key && candidate.adapted === true && (candidate.kindSource === undefined || candidate.kindSource === 'config')
        })
        return row !== undefined && typeof row.kind === 'string' ? row.kind : null
      } catch (_) {
        return null
      }
    }

    /**
     * provider 名 → 图标 slug。先精确命中内置表，再按前缀/别名规则匹配自定义渠道
     * （本机 7 条 provider 里 6 条是自定义名：opencode-goo → opencode、
     * openrouter-f → openrouter、zai-coding-cn → zhipu…）。
     *
     * 名字识别不到时，退而参考余额查询里的手动适配类型（MODEL_ICON_QUOTA_KINDS）。
     * 两者都命中不了返回 null，由调用方回落官方默认图标。
     */
    const resolveModelIcon = (provider, options = {}) => {
      if (typeof provider !== 'string' || provider === '') return null
      const key = provider.trim().toLowerCase()
      if (key === '') return null

      const forComposer = options.forComposer === true

      // 手动适配类型：options.quotaKind（字符串=覆盖 / null=显式无）优先，缺省读快照仓。
      const quotaKind = typeof options.quotaKind === 'string'
        ? options.quotaKind
        : options.quotaKind === null
          ? null
          : quotaAdaptedKindInStore(key)
      const cliproxyAdapted = quotaKind === 'cliproxy'

      // 未在余额查询中手动适配时，对话框（含额度卡片）不显示 CLIProxyAPI 图标，回落官方默认图标。
      // 下面四条解析路径都可能落到 cliproxy 这个 slug，故收敛成同一个谓词——逐路径手写容易改漏其中一条。
      const cliproxyGatedOut = (slug) => slug === 'cliproxy' && forComposer && !cliproxyAdapted

      // ② 内置 provider 精确表
      const exactSlug = MODEL_ICON_PROVIDERS[key]
      if (exactSlug !== undefined && MODEL_ICON_DATA[exactSlug] !== undefined) {
        if (cliproxyGatedOut(exactSlug)) return null
        return { slug: exactSlug, spec: MODEL_ICON_DATA[exactSlug] }
      }
      // ③ 前缀/别名（自定义渠道名）。表内长前缀排在前（opencode-go 先于 opencode），
      //    命中即返回；分隔符限定为 - _ . ，避免 'openaiish' 这类误命中 'openai'。
      for (const [prefix, slug] of MODEL_ICON_PREFIXES) {
        if (key !== prefix && !key.startsWith(prefix + '-') && !key.startsWith(prefix + '_') && !key.startsWith(prefix + '.')) continue
        if (cliproxyGatedOut(slug)) continue
        if (MODEL_ICON_DATA[slug] !== undefined) return { slug, spec: MODEL_ICON_DATA[slug] }
      }
      // ④ 兜底：key 本身或其分段就是 slug
      if (MODEL_ICON_DATA[key] !== undefined) {
        if (cliproxyGatedOut(key)) return null
        return { slug: key, spec: MODEL_ICON_DATA[key] }
      }
      for (const part of key.split(/[-_.]/)) {
        if (part !== '' && MODEL_ICON_DATA[part] !== undefined) {
          if (cliproxyGatedOut(part)) continue
          return { slug: part, spec: MODEL_ICON_DATA[part] }
        }
      }
      // ⑤ 兜底：渠道名认不出来，但用户在余额查询里手动适配过 → 用所适配类型的厂家图形
      //    （cpa 这类没有公开品牌图形、名字也无从匹配的中转，正是这条存在的理由）。
      //    注意排在任何名字规则之后：名字能识别时以名字为准（见文件头注释）。
      const adaptedSlug = quotaKind === null ? undefined : MODEL_ICON_QUOTA_KINDS[quotaKind]
      if (adaptedSlug !== undefined && MODEL_ICON_DATA[adaptedSlug] !== undefined) {
        if (cliproxyGatedOut(adaptedSlug)) return null
        return { slug: adaptedSlug, spec: MODEL_ICON_DATA[adaptedSlug] }
      }
      return null
    }

    /**
     * 渲染一枚内联厂家小图标（额度卡片渠道名前等 React 场景）。
     * 与 composer 座同一套渲染路径：mono 档 mask + currentColor、彩色档 background-image；
     * 未命中渠道返回 null（调用方不渲染，不占位）。显示门与对话框一致：
     * CLIProxyAPI 图标只在余额查询里手动适配过时出现（forComposer 门语义复用）。
     */
    const modelIconNode = (provider, size = 14, extraStyle = {}, testId) => {
      if (typeof provider !== 'string' || provider === '') return null
      const resolved = resolveModelIcon(provider, { forComposer: true })
      if (resolved === null) return null
      const useMask = resolved.spec.c !== 1
      const uri = modelIconDataUri(resolved.spec, useMask)
      const base = { display: 'inline-block', width: `${size}px`, height: `${size}px`, flexShrink: 0, ...extraStyle }
      const maskValue = `${uri} center / contain no-repeat`
      if (useMask) {
        base.backgroundColor = 'currentColor'
        base.WebkitMask = maskValue
        base.mask = maskValue
      } else {
        base.backgroundImage = uri
        base.backgroundPosition = 'center'
        base.backgroundSize = 'contain'
        base.backgroundRepeat = 'no-repeat'
      }
      return React.createElement('span', {
        ...(typeof testId === 'string' && testId !== '' ? { 'data-testid': testId } : {}),
        'data-dshsvc-model-icon': resolved.slug,
        'aria-hidden': true,
        style: base,
      })
    }

    /** 图标 CSS：宽态加在 label 前，窄态替换官方 svg。整组以属性为门，未命中渠道零规则。 */
    const MODEL_ICON_CSS = `
/* 宽态：模型名前加厂家图标（::before 是触发钮 flex 行的首个子项）。
   官方 triggerIcon 在宽态本就 display:none（走 --dsh-composer-model-icon-display
   的默认值），故宽态不会与官方图标重复。
   选择器只认**自有属性**：触发钮由引擎运行期按官方稳定锚点找到并打标（见
   MODEL_ICON_TRIGGER_ATTR 的说明——官方类名哈希随构建漂移，桌面端与发行包不是
   同一套，写死即在桌面端全灭）。当年限定 button 是为了绕开子串匹配把
   triggerLabel / triggerEffort 也命中（首版真机三枚并排）；改认自有属性后命中面
   由打标那一步保证，与类名无关。 */
html [${MODEL_ICON_TRIGGER_ATTR}][${MODEL_ICON_ATTR}]::before {
  content: '' !important;
  flex: none !important;
  display: block !important;
  /* 尺寸对齐额度圆环：圆环可见外径 13px（14px 的 SVG 盒，外圈 r=5.5 + 2 描边）。
     图标是实心块面、圆环是细描边环，同直径下实心更重，故基准取略小的 15px 让
     「视觉重量」相当（真机像素量测校准，见 scripts/measure-icon-ink.mjs）。
     能定一个统一数字的前提是生成期已把每个图标的 viewBox 收紧到真实绘制范围——
     否则各品牌留白不同，同一个数字画出来大小参差（⌘ 曾经只占 55%）。
     变量留给「形状填充率」这一层：满框形状（如 ⌘）即使外接尺寸相同也更显大，
     由数据里的光学系数 o 单独修正，见生成器 OPTICAL_SCALE。 */
  width: var(${MODEL_ICON_SIZE_VAR}, ${MODEL_ICON_BASE_PX}px) !important;
  height: var(${MODEL_ICON_SIZE_VAR}, ${MODEL_ICON_BASE_PX}px) !important;
  background-color: currentColor !important;
  -webkit-mask: var(${MODEL_ICON_VAR}) center/contain no-repeat !important;
  mask: var(${MODEL_ICON_VAR}) center/contain no-repeat !important;
}
/* 彩色档：原样上品牌色（去掉 mask，改用 background-image）。
   选择器与上方单色规则同为「触发钮属性 + 一个档位属性」两个属性门，特异性相同，
   靠**定义顺序**保证 !important 级联下后定义的 mask:none / transparent 胜出。 */
html [${MODEL_ICON_TRIGGER_ATTR}][${MODEL_ICON_SEAT_ATTR}="color"]::before {
  background-color: transparent !important;
  -webkit-mask: none !important;
  mask: none !important;
  background-image: var(${MODEL_ICON_VAR}) !important;
  background-position: center !important;
  background-size: contain !important;
  background-repeat: no-repeat !important;
}
/* 窄态「替换」：我方图标已表达厂家，官方那枚通用 IconDataOutline16 必须让位，
   否则两枚图标并排。两条门覆盖两种进入图标态的方式：
   ① ≤480px —— 本插件移动端显式把模型钮收成图标的那一档；
   ② 官方自己的容器查询 —— 容器 ≤360px 时官方本就切到图标态。
   两态都只在「已适配」时才有官方图标要藏：属性是 JS 按 provider 命中后才挂的，
   未命中渠道官方图标完全照旧。
   **选择器必须同时带两个自有属性**（而不是只带 seat 属性）：mobile.css 里那条
   「移动端作用域属性 + triggerIcon → display:block!important」与本规则同为
   !important、特异性也同为 (0,2,1)，而 mobile.css 在样式表顺序上排在后面——
   平局由顺序裁决，官方图标就会赢回来（真机实测：窄态出现两枚图标）。
   多带一个自身属性把特异性提到 (0,3,1)，即与插入顺序解耦，不依赖谁先挂。
   刻意不引用移动端作用域属性：本规则与移动端适配开关无关（关掉移动端适配、
   窄窗口下官方同样会收成图标），也避免与移动端引擎的挂载断言互相牵连。
   **下面两条只是老宿主兜底**：选择器里的类名哈希在 DSH 桌面端一个都命中不到（那边是
   另一套命名空间），桌面端走的是「引擎把 --dsh-composer-model-icon-display 在触发钮上
   压成 none」——官方 triggerIcon 的 display 读的就是这个变量，而桌面端 mobile.css 的
   哈希规则同样不命中，没有 !important 竞争者，故变量足以解决。在命中哈希的老发行包上，
   mobile.css 的 display:block!important 会参与竞争，只有这两条 !important 压得住。 */
@media (max-width: 480px) {
  html [${MODEL_ICON_SEAT_ATTR}][${MODEL_ICON_ATTR}] [class*="_7KE1Ra_triggerIcon"] { display: none !important; }
}
@container (width<=360px) {
  html [${MODEL_ICON_SEAT_ATTR}][${MODEL_ICON_ATTR}] [class*="_7KE1Ra_triggerIcon"] { display: none !important; }
}
html [data-model-compact] [${MODEL_ICON_SEAT_ATTR}][${MODEL_ICON_ATTR}] [class*="_7KE1Ra_triggerIcon"] { display: none !important; }
/* 模型选择弹窗：分组标题（厂家/渠道商）**前**的同一枚图标。
   与座上那枚同一套渲染路径（mono 走 mask+currentColor、彩色走 background-image），
   但挂载机制不同：菜单是运行期才 portal 出来的 DOM、每组是**不同**的 provider，
   没有稳定独占座可挂，所以由引擎逐组插一个真实节点并打上自有属性门。
   不能改用标题的伪元素：伪元素只能排在标题既有内容**之后**（表现为「渠道名后」），
   而需求是名字**前**——插入节点（firstChild 之前）是唯一能满足位置的做法。
   未命中渠道的组不写属性、不插节点，这里也就没有匹配对象——官方标题零改动。 */
html [${MENU_GROUP_ATTR}] [${MENU_GROUP_ICON_ATTR}] {
  display: inline-block !important;
  /* 标题一行 12px（官方 line-height 18px），图标同量级并贴基线；
     右侧留 5px 让图标与渠道名之间的缝隙与官方行内间距相当。 */
  width: var(${MODEL_ICON_SIZE_VAR}, ${MENU_GROUP_ICON_PX}px) !important;
  height: var(${MODEL_ICON_SIZE_VAR}, ${MENU_GROUP_ICON_PX}px) !important;
  margin-right: 5px !important;
  vertical-align: -2px !important;
  background-color: currentColor !important;
  -webkit-mask: var(${MODEL_ICON_VAR}) center/contain no-repeat !important;
  mask: var(${MODEL_ICON_VAR}) center/contain no-repeat !important;
}
/* 彩色档：与座上同规——去掉 mask、改用 background-image 上品牌色。
   选择器同样带 [${MODEL_ICON_ATTR}] 保持特异性平齐，保证 !important 级联下后一条胜出；
   属性同时挂在标题与图标节点上（标题那份让「哪些组被装饰过」在 DOM 上可读）。 */
html [${MENU_GROUP_ATTR}][${MODEL_ICON_SEAT_ATTR}="color"] [${MENU_GROUP_ICON_ATTR}] {
  background-color: transparent !important;
  -webkit-mask: none !important;
  mask: none !important;
  background-image: var(${MODEL_ICON_VAR}) !important;
  background-position: center !important;
  background-size: contain !important;
  background-repeat: no-repeat !important;
}
`

    // DOM 访问容错包装：真机是标准 Element，但测试替身/老外壳可能既没有 document
    // 也没有 hasAttribute，直接调用会在 effect 析构时抛 `document is not defined` /
    // `t.hasAttribute is not a function`（本功能首版就是这样红掉的）。
    const iconDomSetAttr = (el, name, value) => {
      try {
        if (el !== null && el !== undefined && typeof el.setAttribute === 'function') el.setAttribute(name, value)
      } catch (_) {}
    }
    const iconDomRemoveAttr = (el, name) => {
      try {
        if (el !== null && el !== undefined && typeof el.removeAttribute === 'function') el.removeAttribute(name)
      } catch (_) {}
    }
    const iconDomHasAttr = (el, name) => {
      try {
        return el !== null && el !== undefined && typeof el.hasAttribute === 'function' && el.hasAttribute(name) === true
      } catch (_) { return false }
    }
    const iconDomGetAttr = (el, name) => {
      try {
        return el !== null && el !== undefined && typeof el.getAttribute === 'function' ? el.getAttribute(name) : null
      } catch (_) { return null }
    }
    const iconDomSetVar = (el, name, value) => {
      try {
        if (el !== null && el !== undefined && el.style && typeof el.style.setProperty === 'function') el.style.setProperty(name, value)
      } catch (_) {}
    }
    const iconDomRemoveVar = (el, name) => {
      try {
        if (el !== null && el !== undefined && el.style && typeof el.style.removeProperty === 'function') el.style.removeProperty(name)
      } catch (_) {}
    }

    // ── 右栏文件编辑（v1.6 / v1.6.1）静态面：档位 id、可编辑后缀表、头部入口的纯函数 ──
    // 官方右栏文档预览把「渲染器」做成公开注册面（ctx.documentPreviews + keyed 正文槽）。
    // 这里注册一个「编辑」档位：priority 'builtin' 表示**故意不夺默认位**——官方渲染器仍是
    // 各后缀的默认，编辑器由预览头部的注入按钮或渲染器下拉进入。
    const FILE_EDITOR_ID = '@gehennawu/dsh-service/editor'
    // 首版固定表：纯文本/代码类后缀。官方按后缀匹配，故不列 tar.gz 这类复合后缀。
    const FILE_EDITOR_EXTENSION_TABLE = [
      'md', 'markdown', 'mdx', 'txt', 'text', 'log', 'ini', 'toml', 'conf', 'cfg', 'env',
      'json', 'jsonc', 'json5', 'yml', 'yaml', 'xml', 'csv', 'tsv', 'diff', 'patch',
      'ts', 'mts', 'cts', 'js', 'mjs', 'cjs', 'jsx', 'tsx', 'vue', 'svelte', 'astro',
      'css', 'scss', 'sass', 'less', 'html', 'htm', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd',
      'py', 'pyi', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh',
      'cs', 'php', 'sql', 'swift', 'lua', 'pl', 'pm', 'r', 'dart', 'scala', 'clj', 'ex', 'exs', 'erl',
      'hs', 'ml', 'nim', 'zig', 'vim', 'el', 'emacs', 'lisp', 'scm', 'gradle', 'properties',
      'dockerfile', 'makefile', 'gitignore', 'gitattributes', 'gitconfig', 'editorconfig',
      'npmrc', 'nvmrc', 'eslintignore', 'prettierignore',
    ]
    // 头部「编辑」入口只用稳定钩子：官方渲染器下拉钮 + 官方 Menu 渲染的菜单项。
    const EDITOR_ENTRY_ATTR = 'data-dshsvc-editor-entry'
    // 本插件在标签 ⋯ 菜单里的条目（官方 sidebar.right.tab.menu.item 座）：官方菜单同样把条目
    // 渲染成 [role=menuitem]，选档位时必须能把自己排除掉，否则点它会自我递归。
    const EDITOR_MENU_ITEM_ATTR = 'data-dshsvc-editor-menu-item'
    const VIEWER_MENU_SELECTOR = '[data-document-viewer-menu]'
    const VIEWER_ITEM_SELECTOR = '[role="menuitem"], [role="option"]'
    const docOrNull = () => {
      try { return typeof document === 'undefined' || document === null ? null : document } catch (_) { return null }
    }
    const queryAll = (doc, selector) => {
      try { return Array.from(doc.querySelectorAll(selector)) } catch (_) { return [] }
    }
    const textOfNode = (node) => String(node?.textContent ?? '').trim()
    /** 节点是否带某属性（替身/极简桩可能没有 getAttribute）。 */
    const hasAttr = (node, name) => {
      try { return typeof node?.getAttribute === 'function' && node.getAttribute(name) !== null } catch (_) { return false }
    }
    /**
     * 整圆/胶囊几何：官方 ui-theme 的 corner-shape.css 在 @supports 内用通配选择器给
     * **所有元素**加 corner-shape: superellipse(1.5)（全局圆角平滑，官方既定设计，不是缺陷）。
     * 官方约定「正圆与胶囊由所属组件把 corner-shape: round 与半径配对」（ui-theme README
     * §corner-shape.css，官方 20 个包均照此办理）；只写 border-radius: 50%/999px/100px 会被
     * 超级椭圆压成方角、胶囊两端削平。插件自有整圆/胶囊一律经此助手声明；不支持该属性的引擎
     * 忽略它，几何自动回落普通圆弧。
     */
    const fullRound = (radius) => ({ borderRadius: radius, cornerShape: 'round' })
    /**
     * 地址后缀是否落在可编辑表内（与官方按解码后文件名后缀匹配同口径）。
     * 只用于「⋯ 菜单要不要露出编辑入口」这类显示判定，真正的档位匹配仍由官方注册面负责。
     * @param address - `dsh-resource://file/…` 地址。
     * @returns 是否可能有「编辑」档位可选。
     */
    const editorExtensionMatches = (address) => {
      let name = ''
      try {
        const cut = address.search(/[?#]/)
        const raw = (cut === -1 ? address : address.slice(0, cut)).slice(address.lastIndexOf('/') + 1)
        name = decodeURIComponent(raw)
      } catch (_) {
        return false
      }
      const lower = name.toLowerCase()
      return FILE_EDITOR_EXTENSION_TABLE.some((extension) => lower.endsWith('.' + extension) || lower === extension)
    }
    /**
     * 从 pane 内节点（编辑器正文根 / 注入按钮）定位**所属 pane** 的官方下拉钮。
     *
     * 官方右栏支持双分栏，每个 pane 各有一份头部与 `[data-document-viewer-menu]`；
     * 入口必须操作自己 pane 的下拉，「全文档取第一个」就是多 pane 选错文件档位的根因。
     * 定位失败返回 null，由调用方安全失败（宁可不动作，也不操作别的 pane）。
     * @param root - pane 内的任意元素节点。
     * @returns 所属 pane 的下拉钮；无法确定所属时 null。
     */
    const findViewerMenuForNode = (root) => {
      if (root === null || root === undefined) return null
      try {
        if (typeof root.closest === 'function') {
          const pane = root.closest('[data-document-preview]')
          if (pane !== null && pane !== undefined) {
            const menu = pane.querySelector(VIEWER_MENU_SELECTOR)
            if (menu !== null && menu !== undefined) return menu
          }
        }
      } catch (_) {}
      // 兜底：壳版本没有 data-document-preview 时沿祖先逐层就近找——第一个包含下拉钮
      // 的祖先就是自己的 pane（分栏 pane 是兄弟节点，不会嵌套）。
      try {
        let node = typeof root.closest === 'function' ? root.parentElement : root.parentNode
        const ownerDoc = docOrNull()
        while (node !== null && node !== undefined && node !== ownerDoc) {
          if (typeof node.querySelector !== 'function') break
          const menu = node.querySelector(VIEWER_MENU_SELECTOR)
          if (menu !== null && menu !== undefined) return menu
          node = node.parentNode
        }
      } catch (_) {}
      return null
    }
    /** 延迟选档位的活性守卫登记表：入口引擎 teardown 时统一作废未决重试。 */
    const viewerSelectionGuards = new Set()
    const createViewerSelectionGuard = () => {
      const guard = { alive: true }
      viewerSelectionGuards.add(guard)
      return {
        isAlive: () => guard.alive === true,
        dispose: () => { guard.alive = false; viewerSelectionGuards.delete(guard) },
      }
    }
    // 入口引擎当前守卫；startEditorEntries 装配时替换，销毁时作废。
    let editorEntriesGuard = { isAlive: () => false, dispose: () => {} }
    const cancelPendingViewerSelections = () => {
      for (const guard of viewerSelectionGuards) guard.alive = false
      viewerSelectionGuards.clear()
    }
    /**
     * 在官方渲染器下拉里选中一个档位。
     *
     * 与旧版的关键差异：
     * - `options.menu` 必须是调用方 pane 自己的下拉钮（经 findViewerMenuForNode 取得），
     *   缺失即安全失败——绝不全局取第一个，杜绝多 pane 操作错面板；
     * - `options.isAlive` 活性守卫：功能关闭 / 插件卸载后，未决的延迟点击一律作废；
     * - 菜单条目仍全文档查找（官方 Menu portal 到 body，就近查不到），但打开动作只发生在
     *   自己 pane 的下拉钮上：先关掉别的 pane 可能开着的菜单，portal 里留下的才是本 pane 条目；
     *   就地命中仅在「全文档只有这一个下拉」时采用（此时任何已开 portal 都属于它）。
     * @param doc - 宿主 document（测试可传桩）。
     * @param match - 菜单项文案判定。
     * @param options - `{ menu: 本 pane 下拉钮, isAlive: 活性守卫 }`。
     * @returns 是否已经点中（重试路径返回 false，由定时器继续）。
     */
    const selectViewerItem = (doc, match, options = {}) => {
      const menu = options?.menu
      if (doc === null || menu === null || menu === undefined) return false
      const alive = typeof options?.isAlive === 'function' ? options.isAlive : () => true
      if (!alive()) return false
      const pick = () => queryAll(doc, VIEWER_ITEM_SELECTOR).find((item) => {
        // 官方 ⋯ 菜单的条目同样是 [role=menuitem]：必须跳过本插件自己的项，
        // 否则「点菜单项 → 找菜单项 → 又点自己」会自我递归。
        if (hasAttr(item, EDITOR_MENU_ITEM_ATTR)) return false
        return match(textOfNode(item))
      })
      const clickItem = (item) => {
        try { item.click() } catch (_) { return false }
        return true
      }
      let anchorCount = 0
      try { anchorCount = queryAll(doc, VIEWER_MENU_SELECTOR).length } catch (_) { anchorCount = 0 }
      if (anchorCount <= 1) {
        const opened = pick()
        if (opened !== undefined) return clickItem(opened)
      }
      try { menu.click() } catch (_) { return false }
      if (!alive()) return false
      const afterOpen = pick()
      if (afterOpen !== undefined) return clickItem(afterOpen)
      let remaining = 12
      const retry = () => {
        if (remaining <= 0 || !alive()) return
        remaining -= 1
        if (typeof setTimeout !== 'function') return
        setTimeout(() => {
          if (!alive()) return
          try {
            const late = pick()
            if (late !== undefined) { clickItem(late); return }
          } catch (_) {}
          retry()
        }, 60)
      }
      retry()
      return false
    }

    // BEGIN shared locale keys
    const zh = {
      'nav.brand': 'DSH Service',
      'nav.label': '服务控制',
      'nav.restart': '重启',
      'features.cardTitle': '服务控制（dsh-service）',
      'features.cardHint': '控制可选功能和外部能力。开关立即生效，无需重启。',
      'features.external': '外部能力',
      'features.healthDiagnostics': '健康诊断',
      'features.modelUsage': '模型统计',
      'features.quotaLookup': '额度查询',
      'features.backupMaintenance': '备份维护',
      'features.spaceCleanup': '空间管理',
      'features.gitActivity': '仓库提交活跃度',
      'features.taskNotifications': '任务通知',
      'features.healthz': '/healthz 探活端点',
      'features.skillManager': '技能管理',
      'features.readOnly': '当前设置不可写。',
      'features.saving': '正在保存「{name}」…',
      'subagent.dock.saveFailed': '无法保存累计行展示设置，请重试。',
      'features.instant': '更改即时生效',
      'features.saveFailed': '无法保存「{name}」，请重试。',
      'notification.requestFailed': '无法请求通知权限，请检查浏览器设置。',
      'notification.permissionTitle': '通知权限',
      'notification.needMaster': '请先开启通知总开关。',
      'config.navOrder.preview': '可见标签预览',
      'config.navOrder.count': '显示 {visible} / {total} 个标签',
      'config.navOrder.instructions': '拖动或使用上下箭头排序。更改立即生效。',
      'tabs.skills': '技能',
      'tabs.subagent': '子代理',
      'tabs.sessions': '会话管理',
      'features.mainModelFallback': '主模型限额回退',
      'features.subagentRoute': '子代理模型',
      'features.mobileAdaptation': '移动端适配',
      'features.sessionManager': '会话管理',
      'sessions.title': '会话管理',
      'sessions.filter.all': '全部',
      'sessions.filter.archived': '仅归档',
      'sessions.filter.deleted': '已删除',
      'sessions.filter.label': '会话范围',
      'sessions.col.session': '会话',
      'sessions.col.size': '体积',
      'sessions.col.time': '时间',
      'sessions.col.actions': '操作',
      'sessions.filter.subagent': '仅子代理',
      'sessions.refresh': '刷新',
      'sessions.batch.enter': '批量选择',
      'sessions.batch.exit': '退出批量',
      'sessions.batch.selectAll': '全选',
      'sessions.batch.selectAllHidden': '全选全部 {count} 项（含 {hidden} 项未显示）',
      'sessions.batch.clearAll': '取消全选',
      'sessions.batch.selectSubagents': '选中子代理',
      'sessions.batch.selected': '已选择 {count} 项',
      'sessions.batch.selectedHidden': '已选择 {count} 项（含 {hidden} 项未显示）',
      'sessions.batch.selectRow': '选择会话：{title}',
      'sessions.batch.export': '导出 ({count})',
      'sessions.batch.archive': '归档 ({count})',
      'sessions.batch.unarchive': '恢复 ({count})',
      'sessions.batch.delete': '删除 ({count})',
      'sessions.batch.clear': '清除 ({count})',
      'sessions.batch.completed': '已完成{action}：{count} 项',
      'sessions.batch.failed': '{action}完成 {done}/{total} 项；{error}',
      'sessions.batch.deleteTitle': '删除 {count} 个会话',
      'sessions.batch.deleteBody': '将永久删除以下已归档会话的日志文件，删除后不可恢复。',
      'sessions.batch.deleteItem': '{title}（{bytes}）',
      'sessions.batch.clearTitle': '清除 {count} 条已删除记录',
      'sessions.batch.clearBody': '确定要清除以下 {count} 条已删除记录吗？清除后将从记录列表中永久移除。',
      'sessions.status.loading': '加载中…',
      'sessions.refreshStale': '刷新失败，显示上次加载的列表 · 更新于 {time}',
      'sessions.status.working': '处理中…',
      'sessions.status.unavailableTime': '时间未知',
      'sessions.glyph.back': '←',
      'sessions.search.placeholder': '搜索对话内容…',
      'sessions.search.clear': '清空搜索',
      'sessions.search.archivedOnly': '仅搜归档',
      'sessions.sort.createdDesc': '创建时间倒序',
      'sessions.sort.createdAsc': '创建时间正序',
      'sessions.sort.title': '按标题',
      'sessions.sort.project': '按项目',
      'sessions.projectGroup.expandAll': '全部展开',
      'sessions.projectGroup.collapseAll': '全部折叠',
      'sessions.projectGroup.countOne': '1 个会话',
      'sessions.projectGroup.countMany': '{count} 个会话',
      'sessions.projectGroup.noCwd': '（无工作区）',
      'sessions.row.live': '运行中',
      'sessions.row.archived': '已归档',
      'sessions.row.deleted': '已删除',
      'sessions.row.subagent': '子代理',
      'sessions.subagent.hostLegacy': '当前插件宿主较旧，列表未携带子代理标志；升级插件并重启 dsh 后「仅子代理」才会生效',
      'sessions.row.events': '{count} 条事件',
      'sessions.row.noTitle': '（无标题）',
      'sessions.action.view': '查看',
      'sessions.action.export': '导出',
      'sessions.action.more': '更多操作',
      'sessions.action.archive': '归档',
      'sessions.action.archiveBlocked': '运行中的会话无法归档',
      'sessions.archive.title': '归档前确认（{count} 个会话）',
      'sessions.archive.consequences': '归档会隐藏会话并移除置顶，会话日志保留。取消归档仅恢复可见性，不恢复已移除的工作树或未提交文件。',
      'sessions.archive.worktree': '宿主可能异步移除会话自己创建的工作树，分支和提交保留。ignored、skip-worktree、assume-unchanged 文件改动不保证保留；进程占用不保证保留。下方仅显示会话工作区，不是已确认的清理目录。',
      'sessions.archive.candidate': '可能清理的候选：{path}（分支 {branch}）；不代表最终清理资格',
      'sessions.archive.noneRecorded': '未发现自己创建的工作树记录；不保证历史目录安全',
      'sessions.archive.unknown': '工作树候选与清理资格未知',
      'sessions.archive.limit': '每次最多确认归档 500 个会话；请减少选择，不会自动截断或拆批执行。',
      'sessions.archive.confirm': '确认归档',
      'sessions.archive.unavailable': '无法获取安全归档预览；请升级宿主插件并重启、刷新页面。不回退直接归档。',
      'sessions.archive.stale': '归档计划过期或状态已变化，请刷新列表并重新预览确认。',
      'sessions.archive.uncertain': '归档结果待核实；请刷新列表确认，不要重复归档。',
      'sessions.archive.results.summary': '归档结果：{done}/{total} 个会话',
      'sessions.archive.progress': '正在归档 {done}/{total}…',
      'sessions.archive.results.failure': '{title}：{error}',
      'sessions.archive.error.live': '会话正在运行，未归档；请停止会话后重试',
      'sessions.archive.error.active-session': '会话仍在活动，未归档；请停止会话后重试',
      'sessions.archive.error.confirmation-required': '宿主检测到可能需要清理工作树，本次未归档；请重新选择并确认后再试（不会自动重试）',
      'sessions.archive.error.result-unknown': '归档结果待核实；请刷新列表确认，不要重复归档',
      'sessions.action.unarchive': '恢复',
      'sessions.action.delete': '删除',
      'sessions.action.clear': '清除',
      'sessions.empty.all': '没有会话',
      'sessions.empty.archived': '没有归档会话',
      'sessions.empty.deleted': '暂无删除记录',
      'sessions.empty.search': '没有命中「{query}」',
      'sessions.error.load': '加载失败：{error}',
      'sessions.error.feature-disabled': '会话管理功能已在设置中关闭',
      'sessions.error.network': '网络错误：无法连接宿主',
      'sessions.error.session-not-found': '会话不存在或已被删除',
      'sessions.error.live-session-rejected': '会话正在运行，无法删除',
      'sessions.error.delete-linked': '会话有关联的子代理或侧会话，无法按单个会话安全删除。',
      'sessions.error.session-not-archived': '仅已归档会话可以删除',
      'sessions.error.unknown-delete-plan': '删除请求已失效，请重新发起',
      'sessions.error.invalid-session-ids': '无效的会话标识',
      'sessions.error.unarchive-unsupported': '当前宿主不支持恢复归档（需要 DSH ≥ 0.1.6）',
      'sessions.error.export-failed': '导出失败：{error}',
      'sessions.delete.progress.prepare': '正在准备删除 {done}/{total}…',
      'sessions.delete.progress.execute': '正在删除 {done}/{total}…',
      'sessions.delete.results.summary': '删除结果：{done}/{total} 个会话',
      'sessions.delete.results.failure': '{title}：{error}',
      'sessions.delete.uncertain': '删除结果待核实；请刷新列表确认，不要重复删除。',
      'sessions.delete.error.plan': '无法获取删除预览，请刷新列表后重试。',
      'sessions.delete.error.expired': '删除计划已过期，请刷新列表后重新选择并确认。',
      'sessions.delete.error.busy': '另一个删除或清理操作正在执行，请稍后重试。',
      'sessions.delete.error.failed': '会话删除失败，请刷新列表查看。',
      'sessions.delete.error.unknown': '删除结果未知；请刷新列表确认，不要重复删除。',
      'sessions.overview.title': '总览',
      'sessions.overview.show': '展开总览',
      'sessions.overview.hide': '收起总览',
      'sessions.overview.hint': '点击图表筛选列表；再点一次取消。',
      'sessions.overview.total': '总会话',
      'sessions.overview.active': '活跃',
      'sessions.overview.archived': '已归档',
      'sessions.overview.subagent': '子代理',
      'sessions.overview.bytes': '体积',
      'sessions.overview.bytesPending': '{count} 项体积未加载',
      'sessions.overview.projects': '按项目分布',
      'sessions.overview.months': '按月分布',
      'sessions.overview.other': '其他',
      'sessions.overview.yearTitle': '{year} 年按月分布',
      'sessions.overview.expandYear': '点击展开 {year} 年按月分布',
      'sessions.overview.back': '返回年份总览',
      'sessions.overview.chipProject': '项目：{name}',
      'sessions.overview.chipMonth': '月份：{month}',
      'sessions.overview.chipClear': '清除图表筛选',
      'sessions.overview.actionTotal': '点击清除图表筛选',
      'sessions.overview.actionArchived': '点击切换归档视图',
      'sessions.overview.actionSubagent': '点击切换仅子代理',
      'sessions.detail.back': '返回列表',
      'sessions.detail.open': '在官方会话中打开',
      'sessions.detail.archiveDisabled': '归档会话/空白会话无法在官方界面打开',
      'sessions.detail.exportAll': '导出全部 ZIP',
      'sessions.detail.exporting': '正在导出…',
      'sessions.list.showMore': '显示更多（剩余 {remaining}）',
      'sessions.detail.loadMore': '加载更多（{remaining}）',
      'sessions.detail.noMore': '已加载全部 {total} 条事件',
      'sessions.detail.noise': '系统事件',
      'sessions.detail.noiseBlock': '{count} 条系统事件',
      'sessions.detail.noiseExpand': '展开全部',
      'sessions.detail.noiseCollapse': '收起',
      'sessions.detail.toolBlock': '{count} 条工具消息',
      'sessions.detail.toolCollapse': '收起',
      'sessions.detail.cwd': '{cwd}',
      'sessions.detail.created': '创建于 {time}',
      // v1.4.2 修复：alpha.4 外壳 MarkdownText 的代码块渲染器无条件读 labels.code.copyLabel/
      // copiedLabel（footnotes 同理）——不传 labels 时事件文本含 ``` 栅栏会整节崩成空白。
      'sessions.md.copy': '复制',
      'sessions.md.copied': '已复制',
      'sessions.md.footnotes': '脚注',
      'sessions.hit.title': '命中 {count} 条',
      'sessions.hit.return': '返回搜索结果',
      'sessions.hit.badge': '命中',
      'sessions.hit.prev': '◀ 上一个',
      'sessions.hit.next': '下一个 ▶',
      'sessions.hit.inSession': '本会话 {count} 处命中',
      'sessions.delete.title': '删除会话',
      'sessions.delete.body': '将永久删除以下会话的日志文件，删除后不可恢复。',
      'sessions.delete.consequence.log': '删除会话日志（{bytes}）',
      'sessions.delete.consequence.sidebar': '会话从官方侧栏隐藏',
      'sessions.delete.confirm': '确认删除',
      'sessions.delete.cancel': '取消',
      'sessions.delete.done': '已删除',
      'sessions.clear.title': '清除已删除记录',
      'sessions.clear.body': '确定要清除该条已删除记录吗？清除后将从记录列表中永久移除。',
      'sessions.clear.confirm': '确认清除',
      'sessions.clear.cancel': '取消',
      'sessions.export.includes': '含子代理与附件',
      'sessions.navToggle': '设置页左列显示「会话管理」入口',
      'sessions.navToggleHint': '开启后在设置页左侧标签显示入口',
      'sessions.oneWay': '归档不可恢复',
      'sessions.oneWayHint': '归档后会话从官方侧栏隐藏；官方不支持恢复归档，只能通过本面板删除。',
      'mobile.fab.label': '打开侧栏菜单',
      'mobile.debug.title': '移动端诊断',
      'mobile.debug.viewport': '视口',
      'mobile.debug.drawer': '抽屉',
      'mobile.debug.sidebarPanel': '右栏',
      'mobile.debug.details': '预览列',
      'mobile.debug.rightbar': '右栏',
      'mobile.debug.errors': 'JS 错误',
      'mobile.debug.stateOn': '开',
      'mobile.debug.stateOff': '关',
      'mobile.debug.immersive': '沉浸',
      'mobile.debug.immersive.reason.gesture': '滑动回显',
      'mobile.debug.immersive.reason.arrival': '到底回显',
      'mobile.debug.immersive.reason.focus': '聚焦回显',
      'mobile.debug.immersive.reason.button': '回底钮回显',
      'mobile.debug.edge': '边缘',
      'mobile.debug.edge.fieldStart': '起',
      'mobile.debug.edge.fieldMoves': '动',
      'mobile.debug.edge.fieldLast': '末',
      'mobile.debug.edge.fieldCancel': '消',
      'mobile.debug.edge.fieldReason': '因',
      'mobile.debug.edge.open': '开',
      'mobile.debug.edge.leftOpen': '左开',
      'mobile.debug.edge.rightOpen': '右开',
      'mobile.debug.edge.leftClose': '左关',
      'mobile.debug.edge.rightClose': '右关',
      'mobile.debug.edge.reason.multiTouch': '多指',
      'mobile.debug.edge.reason.modal': '模态',
      'mobile.debug.edge.reason.hScroll': '横滚',
      'mobile.debug.edge.reason.noPoint': '无触点',
      'mobile.debug.edge.reason.absentRight': '右栏缺席',
      'mobile.debug.edge.reason.badButton': '右栏钮不可用',
      'mobile.debug.edge.reason.noTracker': '无追踪',
      'conversation.jump.previousReply': '上一条用户回复',
      'subagent.title': '派发模式',
      'subagent.primary': '首选模型',
      'subagent.rules': '派发规则',
      'subagent.instant': '立即生效，无需保存路由。',
      'subagent.history.title': '最近派发 · 全部会话',
      'subagent.history.show': '查看最近 10 条',
      'subagent.history.empty': '暂无派发记录',
      'subagent.history.failed': '读取派发记录失败，请重试。',
      'subagent.history.refresh': '刷新记录',
      'subagent.loading': '读取配置…',
      'subagent.scope': '仅对未指定模型的子代理生效。',
      'subagent.hint': '切换模式不会清除已保存的自定义模型与候选路由，切回「自定义」即恢复。',
      'subagent.mode.label': '模式',
      'subagent.mode.inherit': '初始（不干预）',
      'subagent.mode.inherit.desc': '不注入任何路由，沿用宿主在会话创建时确定的默认模型。',
      'subagent.mode.follow': '跟随主模型',
      'subagent.mode.follow.desc': '每次派生时读取主对话当前实际使用的模型（最近一次请求的渠道）并注入。',
      'subagent.mode.custom': '自定义',
      'subagent.mode.custom.desc': '优先使用下方模型；不可用时按候选顺序选择。',
      'subagent.preset': 'Agent 预设',
      'subagent.preset.inherit': '跟随父代（默认） / Inherit',
      'subagent.preset.chat': '聊天模式',
      'subagent.preset.cordis': '创造模式',
      'subagent.preset.minimal': '极简模式',
      'subagent.preset.ptc': 'PTC 模式',
      'subagent.preset.standard': '标准模式',
      'subagent.preset.desc': '普通子代理可单独设置角色和工具，默认跟随父代。派发时指定的预设优先。分叉子代理（fork）始终跟随父代。',
      'subagent.preset.empty': '宿主未提供可用的预设清单（需要 0.2.1-alpha.3+ 宿主）。',
      'subagent.provider': '供应商',
      'subagent.model': '模型',
      'subagent.reasoningEffort': '思考等级',
      'subagent.reasoningEffort.default': '使用模型默认（不指定）',
      'subagent.reasoningEffort.unavailable': '该模型未声明可选思考等级',
      'subagent.modelsEmpty': '模型清单为空：无法解析宿主 LLM 渠道。',
      'subagent.save': '保存',
      'subagent.saved': '已保存',
      'subagent.saving': '保存中…',
      'subagent.unavailable': '宿主未提供子代理注册表（subagents 服务缺席），配置不会生效。',
      'subagent.error': '操作失败：{error}',
      'subagent.error.feature-disabled': '子代理模型功能已在设置中关闭',
      'subagent.error.llm-unavailable': '宿主 LLM 服务不可用',
      'subagent.error.unknown-mode': '未知模式',
      'subagent.error.invalid-model-route': '供应商或模型不在宿主清单内',
      'subagent.error.invalid-reasoning-effort': '思考等级不受该模型支持，请重新选择',
      'subagent.error.network': '网络错误：无法连接宿主',
      'subagent.fallback.title': '候选路由（按优先级）',
      'subagent.fallback.item': '候选 {index}',
      'subagent.fallback.hint': '派发时按「额度健康 > 优先级」选一条；最近 5 分钟内失败过的路由会被自动跳过。全部候选都不可用时回落原生继承，不让派生失败。运行期自动回退仅旧版 DSH 支持，新版把失败记录用于下一次派发。',
      'subagent.fallback.add': '添加候选',
      'subagent.fallback.sort': '调整优先级',
      'subagent.fallback.sort.done': '完成排序',
      'subagent.fallback.remove': '移除',
      'subagent.fallback.up': '上移',
      'subagent.fallback.down': '下移',
      'subagent.fallback.empty': '未配置候选路由：主路由不可用时子代理回落到原生继承。',
      'subagent.fallback.limit': '已达上限（{max} 个）',
      'subagent.recentFailure.heading': '最近失败（自动跳过）',
      'subagent.recentFailure.item': '{provider}/{model} · {code} · 约 {minutes} 分钟后恢复参与选路',
      'subagent.recentFailure.badge': '临时跳过 · {code}',
      'subagent.recentFailure.title': '约 {minutes} 分钟后恢复参与选路',
      'subagent.error.invalid-fallback-route': '候选条目不在宿主清单内，请重新选择',
      'subagent.dock.label': '子代理：',
      'subagent.dock.details': '子代理详情',
      'subagent.dock.open': '打开子代理会话',
      'subagent.dock.openFailed': '无法打开此会话，请重试',
      'subagent.dock.running': '运行中',
      'subagent.dock.completed': '已完成',
      'subagent.dock.aborted': '已取消',
      'subagent.dock.error': '失败',
      'subagent.dock.interrupted': '已中断',
      'subagent.dock.blocked': '受阻',
      'subagent.dock.max-tokens': '已达 token 上限',
      'subagent.dock.forked': '已分叉',
      'subagent.dock.unknown': '状态未知',
      'subagent.dock.elapsed': '耗时',
      'subagent.dock.quota': '渠道共享额度',
      'subagent.dock.noQuota': '暂无可用额度数据',
      'subagent.dock.unsupported': '渠道未适配或未启用额度查询',
      'subagent.dock.quotaFailed': '额度查询失败',
      'subagent.dock.close': '关闭',
      'subagent.dock.stale': '刷新失败，显示上次记录',
      'subagent.dock.title': '输入框下方显示子代理信息',
      'skills.error': '操作失败：{error}',
      'skills.error.feature-disabled': '技能管理功能已在设置中关闭',
      'skills.error.network': '网络错误，请稍后重试',
      'skills.error.read-only-source': '该条目位于只读来源，无法修改',
      'skills.error.unknown-skill': '技能未找到，列表可能已变化，请刷新重试',
      'skills.error.invalid-skill': '条目当前无效：{reason}',
      'skills.error.invalid-field': '开关字段无效',
      'skills.error.invalid-enable': '开关值无效',
      'skills.error.invalid-model-route': '模型路由无效，请重新选择模型',
      'skills.error.invalid-description': '描述不能为空',
      'skills.error.describe-timeout': '模型生成超时（90 秒）',
      'skills.error.empty-output': '模型未产出正文（结束原因：{kind}）',
      'skills.error.batch-cancelled': '已取消',
      'skills.error.entry-changed': '条目在运行中发生变化，已跳过',
      'skills.error.unknown-batch-plan': '批量计划已失效，请重新生成',
      'skills.error.batch-already-done': '该批量计划已完成',
      'skills.error.batch-already-cancelled': '该批量计划已取消',
      'skills.error.annotated-confirm-required': '已注释技能需再次确认后才能被覆盖',
      'skills.empty': '未发现技能文件',
      'skills.fileScope': '这里只比较已扫描的同名技能文件。会话实际使用的技能还取决于运行时注册的技能。',
      'skills.filter': '按名称过滤…',
      'skills.expandAll': '全部展开',
      'skills.collapseAll': '全部折叠',
      'skills.colon': '：',
      'skills.group.auto': '自动加载',
      'skills.group.manual': '仅手动调用',
      'skills.group.disabled': '完全停用',
      'skills.source.project-dsh': '项目 .dsh',
      'skills.source.project-agents': '项目 .agents',
      'skills.source.user-dsh': '用户 DSH',
      'skills.source.user-agents': '用户 .agents',
      'skills.source.bundled': '内置',
      'skills.source.custom': '自定义目录',
      'skills.badge.shadowed': '被同名遮蔽',
      'skills.badge.readonly': '只读',
      'skills.badge.annotated': '已注释',
      'skills.note.stale': '正文已变更，待重新补全',
      'skills.note.remove': '移除 AI 注释',
      'skills.note.panelOnly': '注释仅保存在本面板展示，不写入 SKILL.md。',
      'skills.log.title': '运行日志',
      'skills.log.located': '已定位技能 {name}（文件 {chars} 字符）',
      'skills.log.attempt': '第 {n}/{total} 次生成：调用 {route}',
      'skills.log.received': '输出接收完成（{chars} 字符），解析 JSON…',
      'skills.log.parsed': '解析成功，草稿就绪',
      'skills.log.failed-retry': '失败：{message}，自动重试',
      'skills.log.failed': '失败：{message}',
      'skills.log.wait': '等待模型输出… {secs}s',
      'skills.log.first-delta': '模型已开始返回',
      'skills.log.first-reasoning': '模型已开始返回（先输出推理）',
      'skills.log.progress': '已接收 {chars} 字符',
      'skills.log.finish-reasoning-only': '模型结束：{kind}（仅推理 {chars} 字符，未产出正文）',
      'skills.log.finish-empty': '模型结束：{kind}（无任何输出）',
      'skills.log.block-extract': '从整块输出提取正文（{chars} 字符）',
      'skills.log.item-start': '开始生成注释…',
      'skills.list.showMore': '显示更多（剩余 {remaining}）',
      'skills.batch.toggle': '批量注释',
      'skills.batch.collapse': '收起',
      'skills.batch.already': '已有批量任务在进行中，请等待完成或先取消',
      'skills.invalid.legacy': '存在旧版调用键，已从模型目录剔除',
      'skills.invalid.other': '无效条目：{reason}',
      'skills.fix.legacy': '一键修复旧键',
      'skills.switch.model': '对模型可见',
      'skills.switch.user': '可被 / 调用',
      'skills.switch.confirm': '再次点击生效',
      'skills.describe.button': 'AI 补全说明',
      'skills.describe.title': 'AI 补全说明 — {name}',
      'skills.describe.model': '模型',
      'skills.describe.models.loading': '获取模型列表…',
      'skills.describe.models.empty': '未发现已配置模型',
      'skills.describe.run': '生成草稿',
      'skills.describe.running': '生成中…',
      'skills.apply.title': '保存 AI 注释 — {name}',
      'skills.apply.description': '描述',
      'skills.apply.usage': '用法',
      'skills.apply.old': '旧',
      'skills.apply.new': '新',
      'skills.apply.confirm': '保存注释',
      'skills.apply.done': '注释已保存',
      'skills.apply.keepusage': '（保留现有）',
      'skills.llm.unavailable': '宿主 LLM 服务不可用，无法 AI 补全。',
      'skills.batch.title': '批量补全技能说明',
      'skills.batch.hint': '逐条调用所选模型为未注释或正文有变的技能生成说明；已注释技能在计划中单列，再次确认后才会被覆盖。结果仅存插件内并展示在条目下方。',
      'skills.batch.plan': '生成计划',
      'skills.batch.candidates': '候选 {count} 项',
      'skills.batch.estBytes': '约发送 {size} 内容',
      'skills.batch.skipped': '跳过 {count} 项（无效 / 被遮蔽）',
      'skills.batch.annotated': '已注释将覆盖 {count} 项',
      'skills.batch.annotatedList': '将覆盖清单',
      'skills.batch.forceConfirm': '确认强制补全（覆盖 {count} 项已注释）',
      'skills.skippedList': '跳过清单',
      'skills.skip.shadowed': '被遮蔽',
      'skills.skip.invalid': '无效（{reason}）',
      'skills.skip.reason.missing-frontmatter': '缺 frontmatter',
      'skills.skip.reason.missing-name': '缺 name',
      'skills.skip.reason.invalid-name': 'name 不合法',
      'skills.skip.reason.missing-description': '缺 description',
      'skills.skip.reason.too-large': '文件过大',
      'skills.skip.reason.legacy-invocation-key': '旧版调用键',
      'skills.batch.start': '开始批量补全',
      'skills.batch.progress': '进度 {done}/{total}',
      'skills.batch.current': '当前：{name}',
      'skills.batch.cancel': '取消',
      'skills.refresh': '刷新技能列表',
      'skills.batch.phase.idle': '空闲',
      'skills.batch.phase.planned': '待开始（核对候选后点击「开始批量补全」）',
      'skills.batch.phase.running': '进行中',
      'skills.batch.phase.done': '已完成',
      'skills.batch.phase.cancelled': '已取消',
      'skills.visual.statusTitle': '技能分布',
      'skills.visual.totalCount': '{count} 个',
      'skills.visual.invalid': '无效条目',
      'skills.visual.notesTitle': 'AI 注释覆盖',
      'skills.visual.noteAnnotated': '已注释',
      'skills.visual.noteUnannotated': '待补全',
      'skills.visual.noteStale': '待更新',
      'skills.visual.sourcesTitle': '来源分布',
      'skills.visual.sourceKinds': '{count} 类来源',
      'skills.visual.shadowedCount': '遮蔽 {count}',
      'skills.visual.readonlyCount': '只读 {count}',
      'skills.visual.filterActive': '已筛选 {shown}/{total}',
      'skills.visual.clearFilters': '清除筛选',
      'skills.visual.emptyFiltered': '当前筛选条件下没有匹配的技能。',
      'skills.batch.failures': '失败 {count} 项',
      'skills.batch.no-candidates': '没有需要补全的候选',
      'skills.batch.model': '模型',
      // v0.39：技能/子代理的左列入口撤销，相关开关文案随之移除。
      'overlay.label': '服务重启状态',
      'recovery.waiting.title': '服务重启中…',
      'recovery.waiting.body': '正在等待新的 DSH Web 进程启动，已等待 {seconds} 秒。',
      'recovery.timeout.title': '服务尚未恢复',
      'recovery.timeout.body': '已等待 60 秒。请确认外部进程管理器已正确配置，或手动刷新页面重试。',
      'recovery.manual': '手动刷新',
      'health.title': '运行状况',
      'health.uptime': '系统运行时间',
      'runtime.usedMemory': '已用内存',
      'runtime.totalMemory': '总内存',
      'runtime.availableMemory': '可用内存',
      'runtime.estimatedUsed': '估算已用内存',
      'runtime.estimatedAvailable': '估算可用内存',
      'runtime.pageFile': '分页文件',
      'runtime.cores': '逻辑核心',
      'runtime.load': '平均负载 · 1 分钟',
      'runtime.loadPeriod': '5 / 15 分钟负载',
      'runtime.swap': '交换空间',
      'runtime.swapOff': '未启用',
      'runtime.peak': '峰值 {value}',
      'runtime.sampleRate': '每 10 秒采样',
      'health.platform': '平台',
      'health.nodeVersion': 'Node 版本',
      'health.liveSessions': '存活会话',
      'health.persistedSessions': '持久化会话',
      'health.activeAgents': '活跃 Agent',
      'health.activeJobs': '后台任务',
      'health.error': '无法读取运行状况',
      'health.check': '立即健康检查',
      'health.checking': '检查中…',
      'health.overall.ok': '正常',
      'health.overall.info': '提示',
      'health.notRun': '尚未运行诊断。点击「诊断」检查当前宿主。',
      'health.failed': '诊断失败，请重试。',
      'health.stale': '诊断失败，仍显示上次报告。请重新诊断。',
      'health.hostChecks': '宿主检查',
      'sessions.sort.label': '会话排序',
      'health.overall.warning': '警告',
      'health.overall.error': '错误',
      'health.alert.title': '健康提醒',
      'health.alert.diagnostics': '检查结果存在{status}，请查看下方异常项。',
      'health.status.ok': '正常',
      'health.status.warning': '警告',
      'health.status.error': '错误',
      'health.status.info': '信息',
      'health.check.session-storage': '会话存储',
      'health.check.workspace-registry': '工作区注册表',
      'health.check.dsh-home': 'DSH_HOME',
      'health.check.backup-storage': '备份存储',
      'health.check.tar': 'tar',
      'health.check.permissions': '文件权限',
      'health.check.runtime-env': '运行环境',
      'health.check.node-version': 'Node 运行时',
      'health.detail.runtime-env.managed': '由{kind}管理，重启后会自动拉起',
      'health.detail.runtime-env.declared': '已通过 DSH_SERVICE_RUNTIME_ENV 声明由外部进程管理器管理',
      'health.detail.runtime-env.manual': '疑似终端手动启动，重启后不会自动拉起；一键升级已改为不自动退出',
      'health.detail.runtime-env.unknown': '未检测到进程管理器，无法确认重启后是否自动拉起；如实际有，可设置 DSH_SERVICE_RUNTIME_ENV=managed 声明',
      'health.detail.runtime-env.desktop': '由桌面端托管（Electron）；重启由桌面应用负责，请从应用托盘/菜单退出后重新打开',
      'health.detail.node-version.ok': '{version}，满足 ≥{required} 要求',
      'health.detail.node-version.warning': '{version} 低于插件要求的 {required}.x，建议升级 Node',
      'health.detail.session-storage.ok': '可用，共 {count} 个会话快照',
      'health.detail.workspace-registry.ok': '可用，共 {count} 个工作区',
      'health.detail.dsh-home.ok': '目录可访问，权限模式 {mode}',
      'health.detail.backup-storage.empty': '备份目录可用，当前暂无备份',
      'health.detail.backup-storage.ok': '备份目录可用，共 {count} 个备份，占用 {size}',
      'health.detail.tar.ok': 'tar 可执行文件可用',
      'health.detail.permissions.ok': '文件权限检查正常，未发现异常',
      'health.detail.permissions.warning': '发现 {count} 个文件或目录权限异常',
      'health.detail.generic': '{status}',
      // 使用统计索引（工作区实现，未发布）：detail 三段 failed:indexed:updatedAt；'never' = 尚未建立索引。
      'health.check.usage-index': '使用统计索引',
      'health.detail.usage-index.never': '尚未建立统计索引，打开模型统计页后开始只读建立',
      'health.detail.usage-index.unavailable': '统计索引暂不可读',
      'health.detail.usage-index.ok': '已索引 {indexed} 个会话，更新于 {updated}',
      'health.detail.usage-index.info': '{failed} 个会话未能索引（统计少算），已索引 {indexed} 个，更新于 {updated}',
      'health.detail.usage-index.warning': '{failed} 个会话未能索引（统计少算），已索引 {indexed} 个，更新于 {updated}',
      // 浏览器通知权限：客户端专属检查行（宿主看不到浏览器权限）。仅在通知总开关开启时才有意义。
      'health.check.notification-permission': '通知权限',
      'health.detail.notification-permission.granted': '浏览器已授权系统通知',
      'health.detail.notification-permission.default': '浏览器尚未授权系统通知，可在「配置 → 通知」中启用',
      'health.detail.notification-permission.denied': '浏览器已拒绝系统通知，需在浏览器站点设置里恢复',
      'health.detail.notification-permission.unsupported': '当前浏览器不支持系统通知',
      // v1.3 插件健康检查：只检查异常（官方设置页已有完整插件清单与开关，这里不做重复清单）。
      'health.check.plugins': '插件',
      'health.compat.title': '插件兼容性自诊断',
      'health.compat.dshVersion': 'DSH 版本',
      'health.compat.pluginVersion': '插件版本',
      'health.compat.installSource': '安装来源',
      'health.compat.installSource.link': '本地链接',
      'health.compat.installSource.npm': 'npm 包',
      'health.compat.installSource.unknown': '未知',
      'health.compat.buildId': '构建标识',
      'health.compat.verifiedBaseline': '已验证基线',
      'health.compat.timerService': '计时器服务',
      'health.compat.requestEventMode': '请求事件',
      'health.compat.storageVersions': '存储域版本',
      'health.compat.storageNone': '无（未启用）',
      'health.compat.backupCoverage': '备份覆盖',
      'health.compat.backupCoverage.partial': '部分覆盖（不含全部 storages）',
      'health.compat.backupCoverage.standard': '标准覆盖',
      'modelsCard.quota.balance': '余额',
      'modelsCard.quota.updated': '最近刷新 {time}',
      'modelsCard.quota.cached': '缓存快照',
      'modelsCard.quota.details': '查看额度详情 →',
      'modelsCard.footer.hint': '服务控制提供完整额度明细与多渠道模型配置',
      'modelsCard.footer.openQuota': '查看额度总览 →',
      'modelsCard.footer.openModels': '打开模型工作台 →',
      'health.detail.plugins.unavailable': '插件体检不可用（宿主未暴露 Loader）',
      'health.detail.plugins.ok': '共 {total} 个插件，状态正常',
      'plugin.issue.failed': '{failed} 个插件失败',
      'plugin.issue.pending': '{pending} 个插件未就绪',
      'plugin.issue.info': '{count} 个插件状态需确认',
      'plugin.state.pending': '等待依赖',
      'plugin.state.loading': '加载中',
      'plugin.state.failed': '失败',
      'plugin.state.disposed': '已释放',
      'plugin.state.unknown': '未知状态',
      'plugin.state.unloading': '卸载中',
      'plugin.missingDeps': '依赖缺失：{deps}',
      'plugin.error': '错误：{error}',
      'plugin.restart': '重新加载',
      'plugin.restarting': '重新加载中…',
      'plugin.restartConfirm': '确认重新加载',
      'plugin.restartHint': '重新加载「{name}」，其启动逻辑将重新执行，失败状态会随之刷新。',
      'plugin.restartCancel': '取消',
      'plugin.restartFailed': '重新加载失败：{detail}',
      'plugin.error.unknown-plugin': '未找到该插件',
      'plugin.error.loader-unavailable': '宿主 Loader 不可用',
      'plugin.error.plugin-disabled': '插件已停用，无法重新加载',
      'plugin.error.not-failed': '该插件未处于失败状态',
      'plugin.error.restart-failed': '重新加载后仍然失败',
      'tabs.overview': '概览',
      'tabs.notify': '通知',
      'tabs.health': '健康诊断',
      'tabs.usage': '模型统计',
      'tabs.quota': '额度查询',
      'overview.container': '资源监控',
      'runtime.memory': '内存',
      'runtime.scope': '监控范围',
      'runtime.system': '系统',
      'runtime.process': '进程',
      'runtime.processCpu': '进程 CPU 占用',
      'runtime.processHint': '单核满载为 100%，多核可超过 100%',
      'runtime.rss': '进程内存 RSS',
      'runtime.processUptime': '进程运行时间',
      'runtime.heap': 'V8 堆内存',
      'runtime.external': '外部内存',
      'runtime.delay': '事件循环延迟',
      'runtime.performance': '性能',
      'runtime.storage': '存储',
      'runtime.cpu': '系统 CPU 占用',
      'runtime.cpuHint': '所有逻辑核心的整体使用率，全部满载为 100%',
      'runtime.disk': '磁盘使用率',
      'runtime.volume': '数据所在分区',
      'runtime.capacity': '磁盘容量',
      'runtime.free': '剩余空间',
      'runtime.home': 'DSH 数据占用',
      'runtime.remaining': '剩余 {percent}',
      'runtime.unavailable': '暂无数据',
      'overview.errors': '报错信息',
      // v0.39 概览分段布局：状态摘要/可行动项文案。
      'overview.status.normal': '所有系统运行正常',
      'overview.status.info': '有 {count} 条提示',
      'overview.status.warning': '有 {count} 项需要注意',
      'overview.status.error': '有 {count} 项需要处理',
      'overview.backupEmpty': '还没有备份，建议创建一份',
      'overview.backupOld': '备份目录已超过 {days} 天没有新文件，建议检查备份。',
      'overview.review': '查看{page}',
      'overview.updateAvailable': '检测到新版本可用',
      'overview.restartPending': '新版本已安装，重启服务后生效。',
      'overview.diskLow': '数据目录所在磁盘仅剩 {space} 可用，建议清理空间。',
      'overview.pluginsFailed': '有 {count} 个插件加载失败{names}。',
      'overview.syncFailed': '部分配置尚未同步到服务器，请检查连接后重试。',
      'overview.cardsExpiring': '有 {count} 张重置卡将在 {days} 天内到期，最早到期：{provider} · {date}。',
      'overview.network.dns': '无法解析更新服务地址，请检查服务器的 DNS 设置。',
      'overview.network.timeout': '连接更新服务超时，请检查服务器网络或代理设置。',
      'overview.network.connect': '无法连接更新服务，请检查服务器网络或代理设置。',
      'overview.network.tls': '更新服务证书验证失败，请检查服务器时间和证书设置。',
      'overview.retryUpdate': '重新检查',
      'overview.backupAccess': '备份目录无法访问或写入，请检查目录和权限。',
      'overview.backupInvalid': '备份路径不是普通目录，请检查是否为文件或符号链接。',
      'overview.authFailed': '模型渠道连续认证失败：{names}。请检查凭据或重新授权。',
      'overview.routeInvalid': '子代理自定义路由没有可用的模型，请检查主路由和候选路由。',
      'overview.scheduleFailed': '有 {count} 个定时任务连续执行失败至少 {times} 次{names}。',
      'overview.skillsFailed': '有 {count} 个技能文件无法读取或格式异常{names}。',
      'overview.moreAlerts': '展开其余 {count} 条',
      'overview.lessAlerts': '收起',
      'overview.alertActions': '提醒操作',
      'overview.openQuota': '查看额度详情',
      'overview.openUsage': '查看模型用量',
      'overview.openStorage': '前往空间清理',
      'overview.refresh': '刷新',
      'refresh.status.refreshing': '刷新中',
      'refresh.status.success': '刷新成功',
      'refresh.status.failed': '刷新失败：{reason}',
      'refresh.status.failedUnknown': '刷新失败',
      'overview.updatedAt': '上次更新：{time}',
      'overview.exactTokens': '{value} token',
      'overview.refreshing': '刷新中…',
      'overview.refreshStale': '刷新失败，显示上次成功的数据 · 更新于 {time}',
      'overview.rss.sampling': '每 10 秒采样走势',
      'overview.rss.samples': '{count} 次采样',
      'overview.rss.range': '范围 {min} – {max}',
      'overview.uptime.shortStart': '{time} 启动',
      'overview.rss.stable': '平稳',
      'overview.rss.sparklineAria': '系统已用内存走势图',
      'overview.rss.windowHint': '本窗口：{first} → {last}\n净变化：{change}',
      'overview.rss.tipRssLabel': '已用内存',
      'overview.rss.tipDeltaLabel': '较上次',
      'overview.rss.tooltipFirst': '首次采样',
      'overview.sessions.activeShare': '活跃占持久化 {pct}%',
      'overview.sessions.liveOnly': '当前内存中活跃会话',
      'overview.load.title': '实时负载',
      'overview.uptime.unit.day': '天',
      'overview.uptime.unit.hour': '小时',
      'overview.uptime.unit.minute': '分钟',
      'overview.uptime.unit.second': '秒',
      'overview.uptime.hint': '累计运行 {hours} 小时 {minutes} 分钟 · 启动于 {start}',
      'overview.uptime.startedAt': '启动于 {time}',
      'overview.uptime.since': '始于 {time}',
      'overview.backup.latest': '最近备份',
      'time.yesterday': '昨天',
      'overview.backup.today': '今天',
      'overview.backup.daysAgo': '{days} 天前',
      'overview.backup.freshOk': '7 天内已备份',
      'overview.backup.freshSoon': '临近 7 天',
      'overview.backup.freshStale': '已超过 7 天',
      'overview.backup.freshEmpty': '暂无备份',
      'overview.errors.modelHits': '模型 {count} 次 ({pct}%)',
      'overview.errors.toolHits': '工具 {count} 次 ({pct}%)',
      'overview.theme.light': '切换到浅色主题',
      'panel.maxWidth': '面板最大宽度',
      'panel.resetWidth': '恢复默认',
      'overview.theme.dark': '切换到深色主题',
      'overview.customize.button': '自定义卡片',
      'overview.customize.title': '自定义概览卡片',
      'overview.customize.hint': '点击上方卡片切换显隐；拖动卡片任意非按钮区域实时排序，或用顶栏按钮切换 1/2 格宽度与位置，键盘聚焦手柄可按方向键。',
      'overview.customize.reset': '恢复默认',
      'overview.customize.done': '完成',
      'overview.customize.empty': '当前未启用任何概览卡片，可点击下方按钮重新选择或恢复默认。',
      'overview.card.grip': '拖动排序：{name}',
      'overview.card.spanGroup': '卡片宽度：{name}',
      'overview.card.span1': '1 格',
      'overview.card.span2': '2 格',
      'overview.card.span1Title': '设为 1 格宽（宽屏双栏时并排显示）',
      'overview.card.span1AutoTitle': '当前设为 1 格宽（落单时自动补满整行）',
      'overview.card.span2Title': '设为 2 格宽（整行铺满）',
      'overview.card.spanStackNote': '（当前为单列视图，宽屏双栏时生效）',
      'overview.card.movePrev': '前移：{name}',
      'overview.card.moveNext': '后移：{name}',
      'overview.card.hide': '隐藏卡片：{name}',
      'overview.card.placeholder.errors': '当前近 48 小时无报错，出现报错时将按此处位置与宽度自动显示。',
      'overview.card.placeholder.generic': '当前暂无可展示内容，有内容时将按此处位置与宽度自动显示。',
      'overview.widget.status': '状态总览与提醒',
      'overview.widget.quota': '渠道额度',
      'overview.widget.quotaDesc': '只显示已有快照，不主动查询渠道',
      'overview.widget.actions': '常用操作',
      'overview.widget.actionsDesc': '前往已启用的模型、维护与配置子页面',
      'overview.actions.menu': '自定义常用操作',
      'overview.actions.selected': '已添加',
      'overview.actions.available': '可添加的二级入口',
      'overview.actions.empty': '暂未选择快捷入口，可点右上角 ⋯ 添加或恢复默认。',
      'overview.actions.toggle': '切换快捷入口：{name}',
      'overview.actions.moveUp': '上移：{name}',
      'overview.actions.moveDown': '下移：{name}',
      'overview.quota.empty': '暂无渠道额度数据。',
      'overview.quota.week': '每周',
      'quota.refreshAll': '刷新全部',
      'quota.refreshAllHint': '刷新显示且已启用的渠道，包括需手动重试的渠道',
      'quota.refreshAllFailed': '未能发起刷新：{names}',
      'quota.refreshRequested': '刷新请求已提交',
      'overview.widget.statusDesc': '展示系统健康摘要与需要处理的提醒事项',
      'overview.widget.runtime': '资源监控',
      'overview.widget.runtimeDesc': '展示平台、Node 版本及内存、会话、负载与运行时间',
      'overview.widget.version': '版本信息',
      'overview.widget.versionDesc': '展示插件与 DSH 当前版本、更新内容及升级入口',
      'overview.widget.errors': '近期报错',
      'overview.widget.errorsDesc': '最近 48 小时模型与工具报错分布（无报错时自动隐藏）',
      'overview.widget.usage': '今日模型用量',
      'overview.widget.usageDesc': '进入概览自动增量同步，展示今日 Token 构成、缓存命中率与热门模型排行',
      'overview.widget.usageTrend': '近 7 天用量走势',
      'overview.widget.usageTrendDesc': '进入概览自动增量同步，展示近 7 天堆叠柱与折线组合走势、日均与峰值',
      'overview.widget.storage': '空间占用概览',
      'overview.widget.storageDesc': '读取最近一次空间扫描记录，展示总占用、可清理量与磁盘水位',
      'overview.widget.gitActivity': '仓库提交活跃度',
      'overview.widget.gitActivityDesc': '统计工作区本地 Git 仓库每日提交热力图与各仓库提交数（全部作者/全部分支）',
      'overview.widgetLoadFailed': '数据暂时无法读取，可前往对应页面查看。',
      'overview.usage.todayTokens': '今日 Token',
      'overview.usage.todaySteps': '今日调用',
      'overview.usage.cacheHit': '缓存命中率',
      'overview.usage.emptyToday': '今日暂无模型调用记录。',
      'overview.usage.topModels': '今日模型占比',
      'overview.usage.moreModels': '另有 {count} 个模型',
      'overview.usage.modelCalls': '{count} 次',
      'overview.usage.sevenDays': '近 7 天总计',
      'overview.usageTrend.dailyAvg': '日均 Token',
      'overview.usageTrend.avgShort': '日均',
      'overview.usageTrend.peakDay': '单日峰值',
      'overview.usageTrend.totalLine': '总量趋势',
      'overview.storage.empty': '暂无空间扫描记录，可前往空间清理页运行首次扫描。',
      'overview.storage.total': 'DSH 数据占用',
      'overview.storage.eligible': '预计可清理',
      'overview.storage.diskFree': '磁盘可用',
      'overview.storage.diskUsage': '磁盘总计 {total} · 已用 {pct}',
      'overview.storage.scannedAt': '扫描于 {time}',
      'overview.storage.trendTitle': '近 7 天占用变化',
      'overview.storage.trendFew': '近 7 天记录不足 2 次，再次扫描后显示趋势。',
      'overview.storage.trendFlat': '基本持平',
      'overview.storage.trendHint': '近 7 天内，DSH 数据占用相对图中首次扫描的变化\n首次扫描：{first}\n最近扫描：{last}\n净变化：{change}',
      'overview.storage.trendSamples': '{count} 次扫描',
      'overview.storage.exactBytes': '{bytes} 字节',
      'overview.storage.totalHint': 'DSH 数据占用 · 精确 {exact}',
      'overview.storage.eligibleHint': '预计可清理 · 精确 {exact} · 占当前统计范围 {pct}',
      'overview.storage.eligibleHintNoShare': '预计可清理 · 精确 {exact} · 数据范围不足，不计算占比',
      'overview.storage.diskFreeHint': '磁盘用户可用 · 精确 {exact} · 占磁盘总量 {pct}',
      'overview.storage.diskFreeHintNoShare': '磁盘用户可用 · 精确 {exact} · 数据不足，不计算占比',
      'overview.storage.tipSize': 'DSH 数据占用',
      'overview.storage.tipDelta': '较上次',
      'overview.storage.pointFirst': '首次扫描',
      'overview.storage.diskBarTitle': '磁盘水位',
      'overview.storage.diskTotalLabel': '总量',
      'overview.storage.diskUsedLabel': '已用',
      'overview.storage.diskReservedLabel': '预留',
      'overview.storage.diskAvailLabel': '用户可用',
      'overview.storage.diskReservedNote': '紫色段为文件系统预留，不计入用户可用。',
      'overview.git.summary': '{year} 年共 {count} 次提交 · {repos} 个仓库',
      'overview.git.summaryFiltered': '{repo} · {year} 年共 {count} 次提交',
      'overview.git.yearLabel': '选择统计年份',
      'overview.git.clearFilter': '清除筛选 ×',
      'overview.git.unavailable': '未检测到可用的 git 命令，无法统计仓库提交。',
      'overview.git.emptyRepos': '当前工作区未发现本地 Git 仓库。',
      'overview.git.noCommits': '该时间范围内暂无提交记录。',
      'overview.git.repoTitle': '按仓库分布（{count} 个活跃仓库）',
      'overview.git.commits': '{count} 次提交',
      'overview.git.dayTip': '{date} · {count} 次提交',
      'overview.git.dayEmpty': '{date} · 无提交',
      'overview.git.commitsLabel': '提交',
      'overview.git.streak': '连续 {days} 天',
      'overview.git.streakYearEnd': '年末连续 {days} 天',
      'overview.git.streakTitle': '当前连续 {days} 天 · 年度最长 {longest} 天 · 活跃 {active} 天 · 单日最高 {max} 次提交',
      'overview.git.streakYearEndTitle': '年末连续 {days} 天 · 年度最长 {longest} 天 · 活跃 {active} 天 · 单日最高 {max} 次提交',
      'overview.git.moreRepos': '…另有 {count} 个仓库',
      'overview.git.scopeHint': '全部作者 · 本地全部分支（按提交去重）',
      'overview.git.gridLabel': '{start} 至 {end} 每日 Git 提交热力图',
      'overview.git.expandRepos': '展开其余 {count} 个仓库',
      'overview.git.collapseRepos': '收起仓库列表',
      'tabs.backup': '备份维护',
      'tabs.restart': '重启',
      // v0.39 六页信息架构：顶层 维护/配置 聚合页 + 配置页两个子页 + 功能分组标题。
      'tabs.maintenance': '维护',
      'tabs.configuration': '配置',
      // ── 模型配置工作台（v1.10）：252 键整段自旧分支迁移，zh/en 逐键对齐 ──
      'tabs.models': '模型配置',
      'page.models.desc': '供应商工作台：状态总览、单供应商「检查 → 建议 → 应用 → 验证」与持久化撤销；任意公网 HTTPS 中转都可安全检查。',
      'features.modelCatalog': '模型配置',
      'models.time.justNow': '刚刚',
      'models.time.minAgo': '{n} 分钟前',
      'models.time.hourAgo': '{n} 小时前',
      'models.security.title': '安全与数据说明',
      'models.security.urlTitle': 'URL 怎么用',
      'models.security.urlBody': '「检查并修复」只在你显式点击后请求一次该路由的 {baseURL}/models；任意公网 HTTPS 地址都可检查，但插件会先做安全校验（仅 HTTPS、仅默认 443 端口、拒绝内网与保留地址、DNS 解析后直连并钉住 Host），校验不过就拒绝请求。非公网地址仍可保存使用，只是不会被插件在线检查。',
      'models.security.keyTitle': 'API key 怎么存',
      'models.security.keyBody': '插件从不读取、回显或记录你的密钥；检查在你显式点击时才授权使用已存凭据，且只发往该路由当前地址；凭据动作不可撤销，也不进撤销快照。',
      'models.security.revertTitle': '配置怎么改回',
      'models.security.revertBody': '写入只落 settings.yaml 的 llm-pi-ai 段：字段级预览 → 两段确认 → 写前完整快照（不含密钥）持久化在本机，可随时撤销；校验不合法的数据会被整体拒绝。',
      'models.routes.title': '供应商列表',
      'models.plan.confirmArmed': '再点一次确认',
      'models.wb.edit.modelId': '模型 ID',
      'models.wb.edit.modelIdPlaceholder': '模型 ID',
      'models.wb.edit.displayNamePlaceholder': '留空时使用模型 ID',
      'models.wb.edit.context': '上下文窗口',
      'models.wb.edit.contextPlaceholder': '继承目录默认值',
      'models.wb.edit.maxTokens': '最大输出 token',
      'models.wb.edit.maxTokensPlaceholder': '继承目录默认值',
      'models.wb.edit.inputModalities': '输入模态',
      'models.wb.edit.outputModalities': '输出模态',
      'models.wb.edit.reasoningLevels': '推理档位',
      'models.error.last-model-undeletable': '不能删除最后一个模型：空清单会被宿主当成「继承目录」，与禁用渠道不等价。请改用「删除该渠道」，或先添加替代模型。',
      'models.error.builtin-inherited-list': '该内置渠道正在继承内置目录清单，追加模型会整份替换它。请改用「添加自定义渠道」另开一条路由，或用单模型编辑面板只改已有模型的参数。',
      'models.error.nothing-to-restore': '没有可恢复的已删除渠道。',
      'models.error.restore-failed': '恢复失败（{detail}）；快照已保留，可修正后重试。',
      'models.error.connection-failed': '连接信息写入失败：{detail}',
      'models.error.llm-missing': 'LLM 服务不可用，无法深度验证',
      'models.plan.field.name': '名称',
      'models.plan.field.contextWindow': '上下文窗口',
      'models.plan.field.maxTokens': '最大输出',
      'models.plan.field.input': '输入模态',
      'models.plan.field.reasoningEfforts': '思考等级',
      'models.error.catalog-unavailable': '目录不可用，请稍后重试',
      'models.error.route-gone': '该提供方已在设置中被移除',
      'models.error.plan-expired': '计划已过期，请重新检查',
      'models.error.inspect-gone': '检查结果已失效，请重新检查',
      'models.error.conflict': '配置已变化，计划被拒绝以避免覆盖外部修改',
      'models.error.unknown-suggestion': '包含未知建议项，请重新检查后再试',
      'models.error.nothing-to-undo': '没有可撤销的写入',
      'models.error.bad-route': 'Provider ID 需以小写字母开头，仅含小写字母、数字和短横线',
      'models.error.bad-api': '请选择支持的 API 协议',
      'models.error.bad-base-url': 'API 地址需为有效 HTTPS 地址',
      'models.error.route-taken': '已有提供方使用这个 ID',
      'models.error.no-base-url': '该路由未配置 baseURL，且 DSH 内置目录中也未找到对应渠道',
      'models.error.workbenchReadonly': '旧版写入已停用：请在「供应商与模型」工作台操作',
      'models.error.config-unavailable': '模型配置实例不可用，请在原生插件管理页确认 pi-ai 插件已启用。未执行写入。',
      'models.error.config-ambiguous': '检测到多个 pi-ai 配置实例，工作台不会猜测写入目标。请在原生插件管理页处理实例后重试。',
      'models.error.config-expression': '模型配置由动态表达式提供，请在原生配置入口编辑；工作台不会将其替换为静态值。',
      'models.error.config-inherited-route': '该渠道来自上层或内置配置，删除会恢复继承值而不是移除渠道。请在原生配置入口处理来源。',
      'models.error.bad-display-name': '请填写显示名称',
      'models.error.bad-key': '密钥过长（上限 4096 字符）',
      'models.error.no-models': '至少需要一个模型：勾选上面的候选，或填写手动模型 ID',
      'models.error.credential-rejected': '凭据写入被拒绝，未创建任何配置',
      'models.error.create-failed': '创建失败：{detail}',
      'models.error.draft-gone': '创建草稿已失效，请重新开始',
      'models.error.recovery-pending': '该路由处于「需人工恢复」状态，自动写入已被阻止：请先在官方设置页处理，再解除标记',
      'models.error.nothing-to-resolve': '没有需要解除的恢复标记',
      'models.error.bad-models': '模型数据不合法',
      'models.error.migration-required': '子代理路由正引用该模型：请选择替代模型后重试',
      'models.error.removal-blocked': '代理默认模型引用阻止移除：请先在官方设置页更换默认模型',
      'models.error.remove-failed': '移除失败：{detail}',
      'models.error.bad-model-id': '模型 ID 需为 1–256 个字符且不含控制字符',
      'models.error.model-detection-required': '请先检测该模型再继续',
      'models.error.model-unverified': '模型检测未通过，无法写入',
      'models.error.unknown-option': '候选项已失效，请重新获取',
      'models.error.unknown-detection': '检测结果已失效，请重新检测',
      'models.error.duplicate-model': '该模型已在供应商中配置',
      'models.error.builtin-only': '在线获取仅适用于自定义渠道；内置渠道请从内置目录选择',
      'models.error.online-custom-only': '该路由不是内置渠道，不能使用内置目录',
      'models.error.probe-protocol-unsupported': '该协议不支持在线获取模型清单',
      'models.error.unknown': '操作失败：{detail}',
      'tabs.providers': '供应商与模型',
      'tabs.subagentRoute': '子代理路由',
      'tabs.features': '功能',
      'tabs.notifications': '通知',
      'tabs.navOrder': '设置栏标签',
      'config.shortcuts.title': '设置页快捷入口',
      'config.shortcuts.hint': '选择要在设置页左侧显示的入口。更改立即在当前浏览器生效。',
      'features.subagentModelsDock': '子代理模型状态栏',
      'config.navOrder.title': '设置栏标签排序与显隐',
      'config.navOrder.moveUp': '上移',
      'config.navOrder.moveDown': '下移',
      'config.navOrder.visible': '显示',
      'config.navOrder.hidden': '隐藏',
      'config.navOrder.locked': '当前面板（不可隐藏）',
      'config.navOrder.reset': '恢复默认排序',
      'config.navOrder.saved': '已保存',
      'config.navOrder.save': '保存排序',
      'config.navOrder.empty': '未检测到已注册的设置栏标签',
      'maintenance.empty': '所有维护子页均已关闭。可在「配置 → 功能」中开启备份、技能、子代理或会话管理。',
      'config.notificationsDisabled': '任务通知功能已在「功能」页关闭，以下设置仅作展示；重新开启后通知才会生效。',
      'features.group.runtime': '运行与观测',
      'features.group.models': '模型',
      'features.group.maintenance': '维护',
      'features.group.interaction': '交互',
      // v0.39 页面头部描述（标题复用 tabs.*）。
      'page.configuration.desc': '功能开关、任务通知、告警规则与设置栏标签管理。',
      'tabs.alert.title': '服务控制提醒',
      'tabs.alert.body': '以下功能需要处理：{tabs}',
      'tabs.alert.join': '、',
      'tabs.alert.dot': '此标签存在故障提醒',
      'permissions.title': '文件权限',
      'permissions.windows': '加固凭据权限是可选操作。若电脑由多人共用，请核对哪些账户可以读取凭据。受组织管理的电脑请先咨询管理员。',
      'permissions.windowsShow': '查看权限',
      'permissions.harden': '加固凭据权限',
      'permissions.hardening': '加固中…',
      'permissions.confirmHarden': '确认加固',
      'permissions.homeDenied': '运行账户无法列出 DSH 数据目录。',
      'permissions.credentialDenied': '运行账户打开凭据文件进行读写时被拒绝。',
      'permissions.credentialExposed': '凭据文件允许广泛用户组读取，其他用户可能看到密钥。',
      'permissions.windowsOk': '未发现明确的访问拒绝或广泛读取授权。',
      'permissions.windowsReview': '与加固规则不同，按需核对',
      'permissions.windowsRoot': '未确认可写',
      'permissions.windowsDeep': '扫描 {scanned} 项，用时 {duration} ms；目录访问异常 {directories}，凭据广泛可读 {files}，无法读取 {unreadable}。',
      'permissions.windowsConfirm': '仅修改 DSH_HOME 下的 .credentials.yaml：关闭权限继承，仅向当前账户、SYSTEM 和管理员组授予完全控制。不会更改属主或工作区。修改前 ACL（SDDL）：',
      'permissions.windowsFailed': '无法完整读取 Windows 权限。请检查文件占用与 Windows PowerShell 可用性，刷新后重试。',
      'permissions.windowsUser': '运行账户 SID：{owner}',
      'permissions.windowsHome': '目录可访问（Windows ACL）',
      'permissions.description': '检查 Agent 能否读写并进入 DSH_HOME 与工作区。深检跳过 .git；修复补充当前用户所需权限并保留执行位。',
      'permissions.target': '目标属主：{owner}',
      'permissions.repair': '修复权限',
      'permissions.repairing': '修复中…',
      'permissions.confirm': '确认修复',
      'permissions.confirmHint': '跳过 .git，递归恢复当前用户属主并补充 Agent 读写权限，保留已有执行位。',
      'permissions.confirmOwned': '跳过 .git 和软链接，仅为当前用户拥有的目录和文件补充 Agent 读写权限并保留已有执行位。不会更改属主，其他用户的文件需管理员处理。',
      'permissions.cancel': '取消',
      // v0.39 折叠区开关文案。
      'permissions.show': '权限与修复',
      'permissions.hide': '收起',
      'permissions.error': '权限操作失败',
      'permissions.summary.ok': '{count} 个根目录检查正常',
      'permissions.summary.warning': '发现 {count} 个根目录异常',
      'permissions.showDetails': '查看详情',
      'permissions.hideDetails': '隐藏详情',
      'permissions.deep': '深度检查',
      'permissions.deepChecking': '扫描中…',
      'permissions.deepSummary': '扫描 {scanned} 项，用时 {duration} ms；属主或组不同 {owner}，目录不可编辑 {directories}，文件不可编辑 {files}，无法读取 {unreadable}。',
      'backup.title': '备份与恢复',
      'backup.estimate.action': '预估空间',
      'backup.estimate.close': '收起预估',
      'backup.estimate.loading': '正在统计备份范围…',
      'backup.estimate.refresh': '重新估算',
      'backup.estimate.failed': '暂时无法估算。请检查宿主是否已更新后重试。',
      'backup.estimate.sessions': '会话数据',
      'backup.estimate.config': '全局配置',
      'backup.estimate.profiles': 'Profile 清单和补丁',
      'backup.estimate.storages': '可选存储配置',
      'backup.estimate.meta': '版本与来源元数据',
      'backup.estimate.files': '{count} 个文件',
      'backup.estimate.total': '源数据约 {total} · 临时空间预计需 {required} · 可用 {free}',
      'backup.estimate.unknown': '未知',
      'backup.estimate.note': '{time} 估算，临时空间包含暂存副本与压缩包。实际大小取决于快照和压缩结果。',
      'backup.estimate.partial': '有项目无法统计，清单或空间信息不完整，不能据此判断空间充足。',
      'backup.estimate.low': '可用空间低于预计需求，建议先释放空间。',
      'backup.diff.title': '恢复差异预览',
      'backup.diff.hint': '按实际写入目标统计，内容相同也算覆盖。会话按顶层条目计，配置与 Profile 按文件计。',
      'backup.diff.added': '新增 {count}',
      'backup.diff.replaced': '覆盖 {count}',
      'backup.diff.removed': '移除 {count}',
      'backup.diff.kept': '保留 {count}',
      'backup.diff.preserved': '整体保留的其他 Profile：{count}',
      'backup.diff.unknown': '无法核对其他本机 Profile 的清单。',
      'backup.diff.more': '另有 {count} 项未列出',
      'backup.create': '创建备份',
      'backup.creating': '创建中…',
      'backup.progress.copy': '正在复制会话数据（{current}/{total}）…',
      'backup.progress.archive': '正在打包归档（{current}/{total}）…',
      'backup.progress.validate': '正在校验归档（{current}/{total}）…',
      'backup.progress.publish': '正在发布备份（{current}/{total}）…',
      'backup.total': '总体积：{size}',
      'backup.countOne': '1 份',
      'backup.countMany': '{count} 份',
      'backup.row.version': '备份时 DSH 版本：{version}',
      'skills.close': '关闭',
      'backup.row.running': '运行中 DSH：{version}',
      'backup.row.older': '早于运行版本',
      'backup.row.same': '与运行版本相同',
      'backup.row.newer': '晚于运行版本',
      'backup.empty': '创建第一份备份，或导入已有的 .tar.gz 文件。',
      'backup.delete': '删除',
      'backup.confirm': '确认删除',
      'backup.confirmHint': '确认删除这个备份？此操作无法撤销。',
      'backup.cancel': '取消',
      'backup.error': '备份操作失败',
      'backup.export': '导出',
      'backup.exporting': '导出中…',
      'backup.exportError': '备份导出失败',
      'backup.restore': '恢复',
      'backup.inspecting': '检查中…',
      'backup.restoreConfirm': '确认恢复',
      'backup.restoreHint': '完整性检查通过。确认后会按下方计划覆盖数据；提交前宿主会再次检查归档和当前目标是否发生变化。',
      'backup.restoreError': '备份恢复失败',
      'backup.error.restore-files-locked': '恢复失败：目标文件被占用。请退出桌面应用、暂停同步盘或关闭杀毒实时扫描后重试。',
      'backup.error.restore-mapping-invalid': '目标 profile 选择无效，请重新选择。',
      'backup.integrity.ok': '完整性检查通过',
      'backup.integrity.invalid': '归档不可恢复',
      'backup.integrity.summary': '共 {entries} 个条目，解压后 {size}；会话文件 {sessions}，配置文件 {config}，profile 清单 {profiles}。',
      'backup.integrity.format': '归档格式 {format}',
      'backup.integrity.sourceVersion': '备份时 DSH 版本：{version}',
      'backup.format.v1': 'v1（不含 Profile 补丁层）',
      'backup.format.v2': 'v2（含 Profile 补丁层）',
      'backup.format.v3': 'v3（含可选存储配置）',
      'backup.scope.title': '备份范围（不含附件）',
      'backup.scope.included': '包含会话、全局配置、Profile 清单与补丁、版本信息。备份不会自动清理。',
      'backup.scope.excluded': '不含独立附件、凭据文件、node_modules、pnpm 存储、缓存和第三方插件数据。',
      'backup.scope.excludedCount': '已排除 {count} 项存储数据。',
      'backup.scope.optionalTitle': '本次附加',
      'backup.scope.workspace': '工作区配置',
      'backup.scope.schedule': '计划任务',
      'backup.scope.domainVersion': 'v{version}',
      'backup.scope.snapshotHint': '普通备份不能完整回滚。跨主版本或次版本升降级前，请停止写入并为整个 DSH_HOME 创建快照。',
      'backup.plan.storages': '覆盖 {count} 个可选存储配置文件（{files}），不影响其余缓存与第三方存储',
      'backup.plan.sessions': '会话目录将整体替换',
      'backup.plan.config': '配置覆盖 {replace} 项，移除 {remove} 项',
      'backup.plan.profiles': '覆盖 {count} 个 profile 的 package.json，保留 node_modules 与其他文件',
      'backup.plan.profilePatches': '恢复 {count} 个 profile 的 cordis.patch.yml（Profile 配置层）',
      'backup.plan.profilePatchesAbsent': '该归档来自旧版备份，未包含 Profile 补丁层（cordis.patch.yml）：现有配置保持不变，不会被覆盖或删除。',
      'backup.plan.expires': '恢复计划有效至 {time}',
      'backup.plan.mappingHint': '恢复目标 profile：归档里的 profile 内容写入你选择的本机 profile（候选来自本机实际存在的 profile）。',
      'backup.plan.manifest': '同时覆盖插件清单',
      // 跨平台提示（只读，不阻断恢复）：文案只描述「会发生什么」，不替用户做决定。
      'backup.notice.migration-unchecked': '目标 {detail} 有配置文件超过 1 MiB，未检查该文件。请手动核对旧版 agent-loop.agents 和自动电脑操作组合包。',
      'backup.notice.legacy-agents': '目标 {detail} 的补丁可能含旧版 agent-loop.agents。DSH 0.3.0-rc.2 不会据此创建代理。请先核对需要保留的代理，恢复后单独重建。',
      'backup.notice.cua-selected': '目标 {detail} 选用了旧版自动电脑操作。从 DSH 0.3.0-rc.2 起，首次加载时会迁移插件清单和补丁，默认保留启用状态。',
      'backup.notice.cua-dependency': '目标 {detail} 仅安装了旧版自动电脑操作。从 DSH 0.3.0-rc.2 起，首次加载时会移除旧依赖，但这不代表功能已关闭。',
      'backup.plan.cuaDefault': '从 DSH 0.3.0-rc.3 起，macOS 和 Windows 默认开启自动电脑操作。请核对应用授权；如需保持关闭，请在恢复前确认目标配置将保留 ui-cua.enabled 为 false。',
      'backup.notice.source-platform-differs': '这份备份来自 {detail}，与当前系统不同：会话仍按原工作区路径归类，凭据、附件与 node_modules 不随备份迁移。',
      'backup.notice.target-case-collision': '归档中存在仅大小写不同的路径（{detail}），在当前系统上会折叠为同一个目标，可能相互覆盖。',
      'backup.notice.target-path-length': '目标路径最长将达 {detail} 个字符，超过 Windows 经典上限（260），写入可能失败；可启用系统长路径支持或改用更短的工作区路径。',
      'backup.notice.target-sessions-unwritable': '会话目录当前不可写（{detail}）：可能被其他进程占用或权限不足，恢复可能失败；请关闭占用方（桌面应用、同步盘、杀毒实时扫描）后重试。',
      'backup.notice.storage-not-included': '该备份未覆盖当前全部存储域（本机存在 {detail}）：若需跨版本降级，请恢复停写时的完整一致性快照，勿仅依赖普通备份。',
      'backup.notice.version-downgrade-risk': '归档来自更高版本（{detail}）：降级恢复可能导致当前宿主无法读取新版会话或存储结构，请确认已保留完整快照。',
      'backup.notice.storage-version-mismatch': '检测到存储域版本跨度或差异（{detail}）：恢复后建议检查工作区与计划任务状态，或改用同一时点的完整快照恢复。',
      'backup.manualRestartTitle': '恢复完成，需要手动重启',
      'backup.cleanupPending': '恢复已完成，旧数据待清理，暂时仍占用磁盘空间。请解除文件占用或检查目录权限，然后刷新此页或重启 DSH 以重试清理。',
      'backup.manualRestartBody': '数据已恢复，但当前进程仍在运行旧状态。请在运行 dsh 的终端按 Ctrl+C，然后重新启动 dsh。',
      'backup.manualRestartTitleDesktop': '恢复完成，需要重启桌面应用',
      'backup.manualRestartBodyDesktop': '数据已恢复，但当前进程仍在运行旧状态。请在桌面端退出应用后重新打开。',
      'backup.error.backup-gzip-invalid': '归档不是有效的 gzip 文件或已损坏。',
      'backup.error.backup-tar-invalid': 'tar 结构或校验和无效。',
      'backup.error.backup-entry-traversal': '归档含越界或不安全路径。',
      'backup.error.backup-entry-absolute': '归档含绝对路径。',
      'backup.error.backup-entry-link': '归档含符号链接或硬链接。',
      'backup.error.backup-entry-type': '归档含不支持的特殊条目。',
       'backup.error.backup-entry-platform': '归档包含其他系统不兼容的文件名。',
      'backup.error.backup-entry-unexpected': '归档含备份范围外的文件。',
      'backup.error.backup-profile-invalid': 'profile package.json 无效。',
      'backup.error.backup-storage-invalid': '归档内的存储配置文件（storages/*.json）不是有效 JSON。',
      'backup.error.backup-section-missing': '归档缺少必要分区。',
      'backup.error.backup-size-limit': '归档超过安全大小或条目限制。',
      'backup.error.backup-archive-invalid': '归档未通过完整性检查。',
      'backup.error.backup-archive-incomplete': '归档内容与备份源不一致（有文件未被完整收录），未发布。',
      'backup.error.backup-name-collision': '同名备份已存在，未覆盖。请稍后重新创建。',
      'backup.error.backup-publish-link-failed': '无法安全发布备份：请检查备份目录是否允许创建硬链接，以及文件系统是否支持硬链接。',
       'backup.error.backup-source-changed': '会话正在写入，备份未完成，请稍后重试。',
       'backup.error.backup-source-unsafe': '备份源含符号链接或特殊文件，已拒绝创建。',
       'backup.error.tar-failed': '归档工具执行失败，请检查 tar/gzip 是否可用。',
      'backup.error.active-work': '检测到运行中的工作，暂不能恢复。',
      'backup.error.restore-plan-expired': '恢复计划已过期，请重新检查。',
      'backup.error.restore-source-changed': '备份归档在确认前发生变化，请重新检查。',
      'backup.error.restore-target-changed': '当前数据在确认前发生变化，请重新检查。',
      'backup.error.restore-mount-unsupported': '备份目录或恢复目标涉及独立挂载，无法安全地原子替换。请在同一挂载内恢复。',
      'backup.error.restore-mount-unverified': '无法读取 Linux 挂载信息，已停止恢复。请检查 /proc/self/mountinfo 的可读性。',
      'backup.error.restore-target-unsafe': '当前目标含不安全的链接或特殊文件。',
      'backup.import': '导入备份',
      'backup.importing': '导入中…',
      'backup.showRecords': '展开备份记录',
      'backup.hideRecords': '收起备份记录',
      'backup.visual.storageTitle': '备份存储',
      'backup.visual.avgSize': '均 {size} / 份',
      'backup.visual.emptyHint': '暂无快照，建议定期备份',
      'backup.visual.versionsTitle': '覆盖版本',
      'backup.visual.versionKinds': '{count} 个版本',
      'backup.visual.versionUnrecorded': '未记录版本',
      'backup.visual.versionMore': '+{count} 更多',
      'backup.visual.latestBadge': '最新',
      'backup.visual.shareOfTotal': '占 {pct}%',
      'backup.visual.spaceMeter': '临时空间占用预估',
      'backup.visual.spaceOk': '空间充足',
      'backup.visual.spaceLow': '空间不足',
      'backup.visual.breakdownTitle': '备份内容构成',
      'backup.visual.step.copy': '复制',
      'backup.visual.step.archive': '打包',
      'backup.visual.step.validate': '校验',
      'backup.visual.step.publish': '发布',
      'backup.visual.preflightEntries': '总条目',
      'backup.visual.preflightLogical': '解压体积',
      'backup.visual.preflightSessions': '会话文件',
      'backup.visual.preflightConfigProfiles': '配置 / Profile',
      'version.title': '版本信息',
      'version.current': 'DSH：',
      'version.plugin': 'dsh-service：',
      'version.loading': '加载中…',
      'version.github': '跳转到 GitHub 查看 {name} 发布记录',
      'update.check': '检查更新',
      'update.checking': '检查中…',
      'update.current': '已是最新版本',
      'update.available': '有新版本：{version}',
      'update.installedPendingRestart': '已安装 {version}，重启后生效',
      'update.notes.button': '更新日志',
      'update.notes.viewLatest': '查看 {version} 的更新日志',
      'update.notes.versions': '选择版本',
      'update.notes.historyLoading': '正在读取版本列表…',
      'update.notes.historyFailed': '暂时无法读取其他版本。',
      'update.notes.historyUnsupported': '当前服务不支持历史版本。若刚更新插件，请重启 DSH 后刷新页面。',
      'update.notes.hide': '收起更新日志',
      'update.notes.loading': '正在读取更新内容…',
      'update.notes.empty': '这一版没有填写更新说明。',
      'update.notes.truncated': '（内容过长，仅显示前 {chars} 个字符）',
      'update.notes.publishedAt': '发布于 {date}',
      'update.notes.version': '版本 {version}',
      'update.notes.prerelease': '预发布',
      'update.notes.chip.currentPlugin': '当前已安装版本',
      'update.notes.chip.currentDsh': '当前运行版本',
      'update.notes.chip.available': '可升级版本',
      'update.notes.chip.other': '历史版本',
      'update.notes.error.release-not-found': '这一版的发布说明还没上线（版本先发到 npm、release 稍后补上）。',
      'update.notes.retry': '重试',
      'update.notes.error.release-unavailable': '读取更新内容失败，请稍后重试。',
      'update.unavailable': '暂时无法检查最新版本',
      'update.unpublished': '尚未发布可检查版本',
      'health.recheck': '重新诊断',
      'update.upgrade': '升级插件',
      'update.upgrading': '升级中…',
      'update.upgradeError': '插件升级失败',
      'update.upgradeErrorDetail': '插件升级失败（{detail}）',
      'update.upgradeSuccess': '升级成功，服务重启中…',
      'update.guardActiveWork': '有活动中的会话或后台任务，请处理完毕后再升级',
      'update.guardLinkInstall': '插件通过 link: 安装（开发模式），不能从 registry 一键升级；请更新源码仓库后重启',
      'update.guardFileInstall': '插件通过 file: 安装，不能从 registry 一键升级',
      'update.guardNoNewer': 'registry 最新版不高于当前版本，已拒绝可能回退的升级',
      'update.guardNoProfile': '没有找到安装了本插件的 profile，无法定位升级目标',
      'update.guardAmbiguous': '多个 profile 都安装了本插件且无法确定当前加载的副本，已中止',
      'update.guardStale': '命令报告成功但安装版本没有变化（可能被 pnpm 安全等待期拦下），保持当前版本不重启',
      'update.guardUnreadable': '命令成功但无法确认安装后的版本，已中止重启',
      'update.failPnpmMissing': '找不到 pnpm，无法执行升级；请先安装 pnpm 再重试',
      'update.failNetwork': '拉取依赖时网络临时失败，请稍后重试',
      'update.failFetchTimeout': '下载超时（网络较慢或安装包较大），请稍后重试',
      'update.failReleaseAge': '新版本被 pnpm 安全等待期拦截，已自动放行重试仍失败',
      'update.failHoist': 'profile 的 node_modules 由不同版本的 pnpm 创建，已重建重试仍失败',
      'update.failAddingToRoot': 'pnpm 拒绝在 workspace 根目录安装（缺少 -w）',
      'update.failNotWorkspace': 'profile 不是 pnpm workspace 却传入了 -w',
      'update.failIgnoredBuilds': '依赖构建脚本被 pnpm 默认拦截，无法完成升级',
      'env.kind.docker': 'Docker 容器',
      'env.kind.container': '容器（containerd/Kubernetes）',
      'env.kind.systemd': 'systemd 服务',
      'env.kind.pm2': 'pm2',
      'env.kind.supervisord': 'supervisord',
      'env.kind.kubernetes': 'Kubernetes',
      'env.kind.declared': '外部进程管理器（手动指定）',
      'update.manualConfirmTitle': '升级前请确认：当前疑似手动启动环境',
      'update.manualConfirm': '未检测到进程管理器。升级完成后 DSH 不会自动重启。',
      'update.manualProceed': '仍要升级',
      'update.manualRestartTitle': '升级完成，需要手动重启',
      'update.manualRestartBody': '新版本已安装，但当前进程仍在运行旧版本。请在运行 dsh 的终端窗口按 Ctrl+C（或直接关闭窗口），然后重新启动 dsh。',
      'update.manualRestartTitleDesktop': '升级完成，需要重启桌面应用',
      'update.manualRestartBodyDesktop': '新版本已安装，但当前进程仍在运行旧版本。请在桌面端退出应用后重新打开。',
      'update.desktopManagedUpgrade': '桌面端的插件由应用自己安装：请在桌面端的插件管理页更新本插件（命令行升级在桌面端不可用）。',
      'update.openingDesktopUpdate': '正在打开更新…',
      'restart.title': '服务重启',
      'restart.impact': '重启影响',
      'restart.checkTitle': '运行检查',
      'restart.beforeCheck': '先检查运行中的工作，再决定是否重启。',
      'restart.idleManual': '未检测到运行中的工作。确认后连接将断开。',
      'backup.records': '备份记录',
      'backup.showAll': '显示全部 {count} 份备份',
      'backup.showFirst': '仅显示前 10 份',
      'restart.description': '重启 dsh web 进程。运行中的工作会中断，持久化会话可恢复。',
      'restart.button': '重启 dsh web',
      'restart.sending': '发送中…',
      'restart.confirm': '确认重启',
      'restart.force': '仍要重启',
      'restart.cancel': '取消',
      'restart.sent': '重启指令已发出。',
      'restart.sentHint': '页面连接即将断开，服务恢复后将自动刷新。',
      'restart.idleHint': '当前没有检测到运行中的工作。确认后将断开连接，等待服务自动重启。',
      'restart.manualWarn': '当前疑似终端手动启动环境：确认后进程将退出且不会自动拉起，需要你手动重新运行 dsh。',
      'restart.sentManualHint': '当前为手动启动环境，服务不会自动拉起；请在原终端重新运行 dsh 后刷新。',
      'restart.desktopTitle': '重启桌面应用',
      'restart.desktopGuidanceBody': '当前由 DSH 桌面端托管，插件无法自动重启应用。退出应用会中断正在运行的工作，请先保存需要保留的内容。',
      'restart.desktopGuidanceSteps': '请从桌面应用的托盘或菜单退出 DSH，然后重新打开应用。已安装的更新和配置更改会在重新打开后生效。',
      'restart.desktopGuidanceNote': '本页仅提供重启说明，不会发送重启指令或关闭应用。',
      'restart.navToggle': '设置页左列显示「重启」入口',
      'restart.navToggleHint': '开启后在设置页左侧标签显示入口',
      'activity.agent': 'Agent',
      'activity.job': '后台任务',
      'activity.terminal': '终端',
      'activity.warning': '检测到 {count} 项运行中的工作，重启将中断。',
      'activity.item': '{type}：{label} ({status})',
      'error.update': '检查失败',
      'error.activity': '检查运行状态失败',
      'error.restart': '重启失败',
      'error.instance': '重启响应缺少进程实例标识',
      'usage.title': '模型使用',
      'usage.tooltip.date': '日期：{date}',
      'usage.tooltip.input': '输入 {value} token',
      'usage.tooltip.output': '输出 {value} token',
      'usage.tooltip.cache': '缓存 Token {value}',
      'usage.tooltip.cacheRead': '读取 {value}',
      'usage.tooltip.cacheWrite': '写入 {value}',
      'usage.dates': '{start} 至 {end} · 共 {count} 天，含今天',
      'usage.noDates': '没有统计日期',
      'usage.tooltip.total': 'token 总量 {value}',
      'usage.tooltip.steps': '成功模型步骤 {value} 次',
      'usage.tooltip.hitRate': '缓存命中率 {value}',
      'usage.tooltip.label.input': '输入',
      'usage.tooltip.label.output': '输出',
      'usage.tooltip.label.cache': '缓存 Token',
      'usage.tooltip.label.cacheRead': '读取',
      'usage.tooltip.label.cacheWrite': '写入',
      'usage.tooltip.label.total': '总量',
      'usage.tooltip.label.steps': '成功模型步骤',
      'usage.tooltip.label.hitRate': '缓存命中率',
      'usage.tooltip.unit.token': 'token',
      'usage.tooltip.unit.steps': '次',
      'usage.axis': 'token 纵轴',
      'usage.models.more': '展开其余 {count} 个模型',
      'usage.models.less': '收起模型列表',
      'usage.modelScope.today': '今日',
      'usage.modelScope.week': '近 7 天',
      'usage.modelScope.all': '累计',
      'usage.modelSortHint.today': '按今日 token 从多到少排列',
      'usage.modelSortHint.week': '按近 7 天 token 从多到少排列',
      'usage.modelSortHint.all': '按累计 token 从多到少排列',
      'usage.modelBar.today': '{model}：今日 {total} token',
      'usage.modelBar.week': '{model}：近 7 天 {total} token',
      'usage.modelBar.all': '{model}：累计 {total} token',
      'usage.refresh': '刷新统计',
      'usage.refreshStale': '刷新失败，显示上次成功的数据 · 更新于 {time}',
      'usage.refreshing': '刷新中…',
      'usage.empty': '尚未建立使用统计索引。点击刷新统计开始只读建立索引。',
      'usage.error': '无法读取模型使用统计',
      'usage.allProjects': '全部项目',
      'usage.projects.expand': '展开其余 {count} 个项目',
      'usage.projects.collapse': '收起',
      'usage.projects.collapseHint': '收起其余项目',
      'usage.range.tab.7': '7 天',
      'usage.range.tab.14': '14 天',
      'usage.range.tab.30': '30 天',
      'usage.range.tab.all': '累计',
      'usage.range.7': '近 7 天',
      'usage.range.14': '近 14 天',
      'usage.range.30': '近 30 天',
      'usage.range.all': '累计',
      'usage.chartSummary.7': '近 7 天累计用量 {total} token',
      'usage.chartSummary.14': '近 14 天累计用量 {total} token',
      'usage.chartSummary.30': '近 30 天累计用量 {total} token',
      'usage.chartSummary.all': '索引内累计用量 {total} token',
      'usage.barDay': '{day} 总用量 {total} token',
      'usage.total': 'token 总量',
      'usage.rank.title': '模型排名',
      'usage.rank.identity': '模型 / 渠道',
      'usage.rank.share': '占比',
      'usage.rank.steps': '步骤',
      'usage.rank.rate': '命中率',
      'usage.rank.details': '明细',
      'usage.steps': '成功模型步骤',
      'usage.stepsValue': '{count} 次',
      'usage.showEnglish': '切换为英文单位（K、M、B）',
      'usage.showChinese': '切换为中文单位（千、万、亿）',
      'usage.modelLine': '{steps}次 · 缓存命中 {hitRate} · 输入 {input} token · 输出 {output} token',
      'usage.input': '输入 token',
      'usage.output': '输出 token',
      'usage.cache': '缓存 token',
      'usage.hitRate': '缓存命中率',
      'usage.today': '今日',
      // 热力日历（卡片最下方）：覆盖宿主索引内全部日期；星期/月份名走 Intl，不入词典。
      'usage.heatmap.title': '每日用量日历',
      'usage.calendar.active': '当前日历活跃 {count} 天', 'usage.calendar.peak': '峰值日 {date}',
      'usage.heatmap.gridLabel': '每日 token 用量热力日历',
      'usage.heatmap.yearLabel': '选择统计年份',
      'usage.heatmap.cell': '{date}：{total} token · {steps} 次模型步骤',
      'usage.heatmap.hourTitle': '用量打卡图（星期 × 小时）',
      'usage.heatmap.hourGridLabel': '按星期与小时的 token 用量打卡图',
      'usage.heatmap.hourCell': '{weekday} {hour} 时：{total} token · {steps} 次模型步骤',
      'usage.heatmap.hourHeader': '{weekday} {hour} 时',
      'usage.heatmap.tokens': 'Token 用量',
      'usage.heatmap.steps': '模型步骤',
      'usage.heatmap.scope.day': '每日',
      'usage.heatmap.scope.hour': '小时',
      'usage.heatmap.less': '少',
      'usage.heatmap.more': '多',
      'usage.errors.title': '模型报错',
      'usage.errors.toggle': '模型报错（{count} 类）',
      'usage.errors.recent': '最近 48 小时',
      'usage.errors.empty': '最近 48 小时没有记录到模型报错。',
      'usage.toolErrors.title': '工具报错',
      'usage.toolErrors.toggle': '工具报错（{count} 类）',
      'usage.toolErrors.empty': '最近 48 小时没有记录到工具报错。',
      'usage.errors.count': '{count} 次',
      'usage.errors.projects': '{count} 个项目',
      'usage.failures.global': '全局会话统计（不受项目筛选影响）：成功统计 {successful} 个会话，跳过 {failed} 个会话。',
      'usage.failures.staleHint': '统计结果可能包含无法重新读取会话的旧缓存数据；这些数据已保留但可能过期。',
      'usage.failures.show': '查看跳过会话详情',
      'usage.failures.hide': '收起跳过会话详情',
      'usage.failures.dismiss': '关闭提示（出现新的跳过会话时会再次提示）',
      'usage.failures.id': '会话 ID',
      'usage.failures.code': '错误类型',
      'usage.failures.message': '原因',
      'usage.failures.stale': '保留上次统计（已过期，仍计入总量）',
      'usage.failures.notStale': '无可用缓存，未计入统计',
      'usage.failures.reason.format-migration-failed': '会话格式转换被拒绝。',
      'usage.failures.reason.session-read-failed': '无法打开或读取会话。',
      'usage.failures.reason.session-fold-failed': '无法统计会话事件。',
      'notification.title': '通知',
      'notification.description': '主会话任务结束，或会话需要授权、抉择时发送浏览器通知；子代理完成任务不通知。',
      'notification.enable': '开启通知',
      'notification.enabled': '通知已开启',
      'notification.disable': '关闭通知',
      'notification.denied': '通知权限被拒绝',
      'notification.master': '通知总开关',
      'notification.done': '任务结束通知',
      'notification.input': '授权与提问通知',
      'notification.fallbackTitle': '主备模型已互换',
      'notification.fallbackBody': '已切到 {primary} 并完成续跑，{backup} 已成为本对话的后备模型。',
      'notification.doneTitle': '任务完成',
      'notification.doneBody': '{title} 已完成本轮任务',
      'notification.inputTitle': '需要你的确认',
      'notification.inputBody': '{title}（{kind}）',
      'notification.kind.approval': '等待授权',
      'notification.kind.plan-review': '等待审阅计划',
      'notification.kind.question': '等待选择答案',
      'notification.bellOn': '通知开启',
      'notification.bellOff': '通知关闭',
      'notification.bellShow': '显示输入框旁的铃铛图标',
      'notification.perm.granted': '浏览器已授权',
      'notification.perm.default': '待请求权限',
      'notification.perm.denied': '浏览器已拒绝',
      'notification.desc.master': '控制全部浏览器桌面提醒的总开关',
      'notification.desc.done': '主会话完成本轮回复时提醒（子代理不提醒）',
      'notification.desc.input': '等待授权、审阅计划或选择答案时提醒',
      'notification.desc.bellShow': '在输入框左侧显示快捷切换铃铛按钮',
      'quota.cardTitle': '额度查询',
      'quota.navToggle': '设置页左列显示「额度查询」入口',
      'quota.navToggleHint': '开启后在设置页左侧标签显示入口',
      'models.navToggle': '设置页左列显示「模型配置」入口',
      'models.navToggleHint': '开启后在设置页左侧标签显示入口',
      'quota.window.rolling': '滚动 5 小时',
      'quota.window.tokens-limit-u3-n5': '5 小时 Token',
      'quota.window.tokens-limit-u6-n1': '本周 Token',
      'quota.window.tokens-limit': 'Token 额度',
      'quota.window.time-limit-u5-n1': 'MCP 配额',
      'quota.window.time-limit': 'MCP 配额',
      'quota.window.credit-limit': '点数额度',
      'quota.window.credits': '已用额度',
      'quota.window.balance': '余额',
      'quota.window.weekly': '本周',
      'quota.window.monthly': '本月',
      'quota.window.codex-5h': '5 小时',
      'quota.window.codex-day': '本日',
      'quota.window.codex-week': '本周',
      'quota.window.codex-month': '本月',
      'quota.window.gemini-5h': '5 小时',
      'quota.window.gemini-week': '本周',
      'quota.window.claude-5h': '5 小时',
      'quota.window.claude-week': '本周',
      'quota.panel.title': '额度用量',
      // 重置卡折叠（v1.9.1）：两处面板默认只显示最近要到期的那张，其余折叠。
      'quota.resetCard.more': '另有 {count} 张',
      'quota.resetCard.less': '收起',
      'quota.panel.used': '已用',
      'quota.panel.remaining': '剩余',
      'quota.ring.label': '额度查询',
      'mainModelFallback.label': '主模型限额回退',
      'mainModelFallback.state.on': '开启',
      'mainModelFallback.state.off': '关闭',
      'mainModelFallback.state.unavailable': '暂不可用',
      'mainModelFallback.model.choose': '选择后备模型',
      'mainModelFallback.model.empty': '没有可选的后备模型',
      'mainModelFallback.model.missing': '已保存的后备模型当前不可用，请另选一个。',
      'mainModelFallback.model.back': '‹ 返回回退设置',
      'mainModelFallback.provider.account': 'DeepSeek 账号',
      'mainModelFallback.saveError.same-model-route': '后备模型不能与当前模型相同。',
      'mainModelFallback.saveError.invalid-model-route': '该模型当前不可用，请重新选择。',
      'mainModelFallback.saveError.invalid-fallback-state': '回退开关状态无效，请重试。',
      'mainModelFallback.saveError.invalid-reasoning-effort': '该推理等级不可用，请重新选择。',
      'mainModelFallback.saveError.fallback-config-full': '回退配置已达保存上限。',
      'mainModelFallback.saveError.invalid-session': '无法识别当前对话，请重新打开对话。',
      'mainModelFallback.loading': '正在读取本对话的配置…',
      'mainModelFallback.loadError': '无法读取回退配置。',
      'mainModelFallback.retry': '重试',
      'mainModelFallback.unavailable': '当前对话暂不支持限额回退。',
      'mainModelFallback.saveError': '无法保存回退配置：{message}',
      'mainModelFallback.settings.disabled': '主模型限额回退已关闭，可在「插件配置」中重新开启。',
      'mainModelFallback.context.smaller': '后备模型的上下文窗口较小（{backup} 对 {primary} tokens）。长对话可能需要先压缩才能续跑。',
      'mainModelFallback.context.compactionFailed': '上次额度回退未能续跑：切换时对话上下文压缩失败，主备设置未互换。可查看会话报错详情，或在模型菜单选择上下文更大的模型。',
      'mainModelFallback.context.overflow': '上次额度回退未能续跑：对话超出后备模型的上下文窗口，主备设置未互换。请考虑使用上下文更大的模型。',
      'mainModelFallback.global.enable': '为所有对话启用回退',
      'mainModelFallback.global.description': '仅在主模型明确报额度耗尽时自动切换一次。关闭全局回退后，仍可在单个对话中设置后备模型并启用回退。',
      'mainModelFallback.global.changeHint': '保存全局变更后，各对话重新使用全局后备模型；对话的启用和暂停状态不变。',
      'mainModelFallback.global.model': '全局后备模型',
      'mainModelFallback.global.effort': '全局推理等级',
      'mainModelFallback.global.closePicker': '收起模型列表',
      'mainModelFallback.global.unavailable': '全局回退设置暂不可用，请确认宿主已加载最新插件。',
      'mainModelFallback.session.pause': '仅关闭本对话的自动回退',
      'mainModelFallback.session.paused': '本对话已关闭自动回退，不影响全局设置或其他对话。',
      'mainModelFallback.enable.label': '本对话启用限额回退',
      'mainModelFallback.enable.description': '仅在主模型明确报额度耗尽时自动切换一次。',
      'mainModelFallback.enable.hint.selectModel': '请先选择后备模型，开关才会启用。',
      'mainModelFallback.enable.hint.sameAsCurrent': '当前主模型不能作为后备模型，请另选一个。',
      'mainModelFallback.model.label': '后备模型',
      'mainModelFallback.model.description': '选择后备模型不会立即切换当前模型。',
      'mainModelFallback.model.loading': '正在加载模型…',
      'mainModelFallback.model.unavailable': '模型目录不可用',
      'mainModelFallback.model.error': '无法加载模型',
      'mainModelFallback.search.placeholder': '搜索模型…',
      'mainModelFallback.search.clear': '清除搜索',
      'mainModelFallback.search.empty': '没有匹配的模型。',
      'mainModelFallback.effort.label': '推理等级',
      'mainModelFallback.effort.default': '模型默认',
      'mainModelFallback.effort.defaultWith': '模型默认（{name}）',
      'mainModelFallback.effort.description': '不单独指定时跟随模型默认；更换后备模型会恢复默认。',
      'mainModelFallback.effort.unsupported': '该模型不支持推理等级设置。',
      'quota.gauge.baseline': '基准满额',
      'quota.gauge.calibrate': '设当前为满额',
      'quota.gauge.calibrateTip': '将当前余额 {amount} 设为 100% 满额基准',
      'quota.gauge.ratio': '余量 {percent}%',
      'quota.filter.showAll': '查看全部额度 ({count})',
      'quota.filter.currentOnly': '仅看当前模型',
      'quota.updated': '更新于 {time}',
      'quota.refreshing': '刷新中…',
      'quota.empty': '暂无数据',
      'quota.resetIn': '{time}后重置',
      'quota.resetImminent': '即将重置',
      'quota.window.stale': '缓存',
      'quota.window.staleTip': '该账号实时查询失败，显示的是 CPA 上次缓存的快照（非实时值）',
      'quota.family.gemini': 'Gemini',
      'quota.family.claude': 'Claude',
      'quota.family.codex': 'Codex',
      'quota.family.other': '其他',
      'quota.realmCap.edit': '设置每日模型量',
      'quota.realmCap.unit': 'M tokens',
      'quota.realmCap.save': '保存',
      'quota.realmCap.reset': '恢复默认',
      'quota.realmCap.invalid': '请填写大于 0 的每日上限（单位 M tokens）',
      'quota.realmCap.hint': '区域油表的分母：达到上限即 100%，超上限时右侧仍显示真实用量。',
      'quota.resetCard.title': '重置卡',
      // 弹窗重置卡分区的归属标题（仅 CPA）：卡都是 codex 账号的，不标注会被误读成 Gemini 的重置卡。
      'quota.resetCard.codexTitle': 'Codex 重置卡',
      'quota.resetCard.expires': '{date} 到期',
      'quota.resetCard.expired': '已过期',
      'quota.resetCard.edit': '添加重置卡',
      // v0.39 卡片分区：最紧窗口徽标 / 配置折叠 / 重置区标题。
      'quota.advanced': '配置',
      'quota.card.queryEnabled': '启用额度查询',
      'quota.card.pause': '暂停额度查询', 'quota.card.resume': '恢复额度查询',
      'quota.card.paused': '已暂停额度查询，不显示历史额度。恢复后会重新查询。',
      'quota.card.closeConfig': '收起配置',
      'quota.card.actions': '额度卡片操作',
      'quota.card.delete': '删除',
      'quota.card.deleteTitle': '删除额度卡片：{name}',
      'quota.card.deleteBody': '这会从额度查询列表移除该卡片并停止查询。模型渠道、凭据和重置卡记录不会删除；以后可以通过「手动适配」重新添加。',
      'quota.resetCard.dateLabel': '到期日期',
      'quota.resetCard.timeLabel': '到期时间（可选，默认当天结束）',
      'quota.resetCard.channel': '渠道：{name}',
      'quota.resetCard.accountLabel': 'Codex 账号',
      'quota.resetCard.pickAccount': '请选择账号',
      'quota.resetCard.manualAccount': '手动输入账号…',
      'quota.resetCard.accountTooLong': '账号长度不能超过 128 个字符。',
      'quota.resetCard.limit': '重置卡数量已达上限。请移除不需要的记录后再添加。',
      'quota.resetCard.expiryInPast': '到期时间已过，请选择尚未到期的日期或时间。',
      'quota.resetCard.saving': '保存中…',
      'quota.resetCard.nameLabel': '名称（可选）',
      'quota.resetCard.add': '添加',
      'quota.resetCard.cancel': '取消',
      'quota.resetCard.remove': '移除',
      'quota.retryAt': '{time} 后可重试',
      'quota.manualOnly': '自动重试已暂停，请手动重试',
      'quota.refresh': '刷新',
      'quota.refresh.manual': '重试连接',
      'quota.refresh.cooldown': '操作过于频繁，请在 {time} 后再试',
      'quota.refresh.failed': '刷新失败',
      'quota.reorder': '自定义卡片',
      'quota.order.title': '自定义额度卡片',
      'quota.order.hint': '点击上方渠道切换显隐；拖动卡片任意非按钮区域实时排序，或用顶栏按钮切换 1/2 格宽度与位置，键盘聚焦手柄可按方向键。',
      'quota.order.allHidden': '所有已适配卡片都被隐藏了；在「自定义卡片」里点击渠道或恢复默认即可重新显示。',
      'quota.card.span2AutoTitle': '当前设为 2 格宽（独占一行时自动补满整行）',
      'quota.usageLink': '打开官网用量页',
      'quota.adapt': '适配',
      'quota.kind.opencode-go': 'OpenCode Go',
      'quota.kind.zai-coding-cn': '智谱 GLM Coding Plan',
      'quota.kind.openrouter': 'OpenRouter',
      'quota.kind.kimi': 'Kimi / Moonshot',
      'quota.kind.siliconflow': '硅基流动',
      'quota.kind.deepseek': 'DeepSeek 开放平台',
      'quota.kind.stepfun': 'StepFun 余额',
      'quota.kind.stepfun-step-plan': 'StepFun Step Plan 订阅',
      'quota.kind.cliproxy': 'CLIProxyAPI 账号额度',
      'quota.kind.xiaomi-token-plan-cn': '小米 MiMo Token Plan',
      'quota.kind.command-goat': 'Command Code 账号额度',
      'quota.kind.poe': 'Poe 积分',
      'quota.kind.clinepass': 'ClinePass 套餐额度',
      'quota.kind.vercel-ai-gateway': 'Vercel AI Gateway 余额',
      'quota.window.points': '剩余积分',
      'quota.window.total_token': '套餐总额度',
      'quota.window.compensation_total_token': '补偿积分',
      'quota.window.plan-name': '订阅套餐',
      'quota.window.credit-pool': '月度 Credit 池',
      'quota.window.topup-credit': '加油包 Credit',
      'quota.window.five-hour': '5 小时额度',
      'quota.window.period-spend': '本周期已用',
      'quota.window.usage-window': '统计窗口',
      'quota.window.requests': '请求数',
      'quota.window.errors': '错误数',
      'quota.window.prompt-tokens': '输入 Token',
      'quota.window.completion-tokens': '输出 Token',
      'quota.window.total-tokens': '总 Token',
      'quota.window.usage-credits': '积分消耗',
      'quota.window.avg-latency': '平均延迟',
      'quota.window.cache-hit-rate': '缓存命中率',
      'quota.window.realm-usage': '区域用量',
      'quota.window.realm-daily-tokens': '每日模型量',
      'quota.window.account-usage': '账号用量',
      'quota.window.limit-models': '限流模型',
      'quota.window.rate-limits': '限流状态',
      'quota.window.account-cooling': '账号限流',
      'quota.part.requests': '请求',
      'quota.part.tokens': 'Token',
      'quota.part.credits': '积分',
      'quota.part.credit-balance': '剩余积分',
      'quota.part.reset-at': '重置',
      'quota.part.reason': '原因',
      'quota.error.no-subscription': '当前账号没有生效中的订阅额度',
      'quota.error.credential-rejected': '凭据被上游拒绝，请重新填写（控制台类渠道请重新从浏览器复制登录态）',
      'quota.credential.editCookie': '填写控制台 Cookie（网页登录态）',
      'quota.credential.editToken': '填写控制台令牌（Oasis-Token，浏览器登录态）',
      'quota.kindAuto': '自动识别',
      'quota.noAdapted': '暂无已适配的供应商，可在下方手动适配',
      'quota.followAuto': '跟随自动识别',
      'quota.addAdapt': '手动适配：',
      'quota.addPickProvider': '选择供应商',
      'quota.addPickKind': '选择类型',
      'quota.saveFailed': '保存失败：{error}',
      'quota.unknownProvider': '未知供应商',
      'quota.error.credential-missing': '凭据未配置（请在 DSH 凭据中设置对应 API key）',
      'quota.error.no-base-url': '该供应商未配置 baseURL',
      'quota.error.credentials-unavailable': '凭据服务不可用',
      'quota.error.http-status': '上游返回错误状态',
      'quota.error.network': '网络错误',
      'quota.error.network-transient': '网络不稳定（已自动重试）',
      'quota.error.timeout': '请求超时',
      'quota.error.bad-payload': '响应格式异常',
      'quota.error.mgmt-disabled': 'CLIProxyAPI 管理面未启用（remote-management secret-key 为空或未开启 allow-remote-management）',
      'quota.error.mgmt-banned': '已被 CLIProxyAPI 暂时封禁（连续认证失败触发 fail2ban，请等待或更换出口 IP）',
      'quota.error.host-not-pinned': 'baseURL 与适配时记录的域名不一致，请重新保存适配',
      'quota.error.upstream-status': '上游官方接口返回错误状态',
      'quota.error.upstream-error': '上游服务故障（额度接口报错，稍后自动重试）',
      'quota.credential.edit': '填写 API 密钥',
      'quota.credential.editExisting': '修改凭据（已配置）',
      'quota.credential.editManagement': '填写管理密钥（网页登录的 key）',
      'quota.credential.nameLabel': '凭据名称',
      'quota.credential.valueLabel': '密钥值',
      'quota.credential.save': '保存',
      'quota.credential.primary': '主名（别名存一即可）',
      'quota.credential.clear': '清除已存',
      'quota.credential.clearConfirm': '再次点击清除',
      'quota.credential.configured': '已配置',
      'quota.credential.notConfigured': '未配置',
      'quota.credential.saveFailed': '凭据保存失败：{error}',
      'quota.credential.unknown-hint': '未知凭据名',
      'quota.credential.invalid-value': '密钥值不能为空',
      'quota.credential.credentials-unavailable': '凭据服务不可用',
      'quota.error.unknown': '未知错误',
      'quota.unadapted': '该供应商未适配，请先在下方选择类型',
      'quota.unit.day': '{count} 天',
      'quota.unit.hour': '{count} 小时',
      'quota.unit.minute': '{count} 分钟',
      'quota.window.granted-balance': '赠送余额（未过期）',
      'quota.peak.nowIdle': '当前空闲时段 · 半价计费',
      'quota.peak.rules': '计费时段说明',
      'quota.peak.nowPeak': '当前高峰时段 · 标准价',
      'quota.peak.untilIdle': '{time} 转空闲（{dur}后）',
      'quota.peak.untilPeak': '{time} 转高峰（{dur}后）',
      'quota.peak.tag.peak': '忙时',
      'quota.peak.tag.idle': '闲时',
      'quota.peak.caption': '空闲时段价格为高峰时段价格的一半。高峰时段：北京时间周一至周五（不含中国法定节假日）09:00–12:00、14:00–18:00；其余时段，包括周末及中国法定节假日全天均为空闲时段。',
      'quota.peak.caption.degraded': '暂未收录 {year} 年的中国法定节假日安排，本年度按「周一至周五 09:00–12:00、14:00–18:00」估算，节假日期内可能显示为高峰；更新插件后即可自动收录当年安排。',
      'quota.peak.caption.zai': '非高峰时段模型调用按基础积分的 50% 抵扣。高峰时段：每周一至周五 14:00–18:00（UTC+8）；其余时间为非高峰时段，周六和周日全天空闲。',
      // ── 官方右栏文件编辑（v1.6 用户点名）────────────────────────────────
      'features.fileEditor': '右栏文件编辑',
      'features.modelProviderIcons': '模型厂家图标',
      'features.sidebarPanel': '侧栏运维面板',
      'features.summaryEnabled': '已启用 {enabled} / {total} 项功能',
      'features.desc.modelUsage': '按项目与日期统计 Token、费用与报错',
      'features.desc.quotaLookup': '查询各模型渠道的额度窗口与余额',
      'features.desc.modelCatalog': '可视化管理渠道、模型参数与智能填充',
      'features.desc.subagentRoute': '配置子代理默认路由与候选回退链',
      'features.desc.mainModelFallback': '主模型触及限额时自动切换备用模型',
      'features.desc.healthDiagnostics': '检测服务状态、依赖与文件权限',
      'features.desc.sessionManager': '浏览、搜索、归档与批量清理历史会话',
      'features.desc.skillManager': '管理本地技能开关与 AI 注释补全',
      'features.desc.backupMaintenance': '创建、导出与校验恢复 DSH 快照',
      'features.desc.spaceCleanup': '扫描与手动清理系统缓存及项目空间',
      'features.desc.gitActivity': '在概览统计工作区本地 Git 分支的每日提交活跃度',
      'features.desc.taskNotifications': '任务结束、授权与提问时发送桌面提醒',
      'features.desc.mobileAdaptation': '优化手机与窄屏下的触控及沉浸体验',
      'features.desc.modelProviderIcons': '在输入框、额度与菜单显示模型厂家图标',
      'features.desc.fileEditor': '在会话右栏直接预览并编辑工作区文件',
      'features.desc.sidebarPanel': '在左侧栏提供独立的运维面板页面',
      'features.desc.healthz': '暴露只读 /healthz 探活状态码供监控',
      'editor.viewer': '编辑',
      'editor.loading': '正在读取文件…',
      'editor.preview': '预览',
      'editor.save': '保存',
      'editor.saving': '保存中…',
      'editor.saved': '已保存',
      'editor.unsaved': '未保存',
      'editor.reload': '重新加载',
      'editor.undo': '撤销保存',
      'editor.keyHint': 'Ctrl/Cmd + S 保存',
      'editor.conflict.title': '磁盘内容已变化，保存被拒绝',
      'editor.conflict.body': '文件在打开后被其他改动覆盖（Agent 或其他窗口写入）。重新加载会丢弃你的修改，覆盖会把当前编辑内容直接写盘。',
      'editor.conflict.reload': '重新加载（丢弃修改）',
      'editor.conflict.overwrite': '用我的内容覆盖',
      'editor.confirm.previewTitle': '返回预览',
      'editor.confirm.previewBody': '有未保存的修改，返回官方预览将丢弃这些修改。',
      'editor.confirm.saveBack': '保存并返回',
      'editor.confirm.discardBack': '丢弃并返回',
      'editor.confirm.reloadTitle': '重新加载',
      'editor.confirm.reloadBody': '有未保存的修改，重新加载将丢弃这些修改并读取磁盘当前内容。',
      'editor.confirm.reloadGo': '丢弃并重新加载',
      'editor.confirm.undoTitle': '撤销保存',
      'editor.confirm.undoBody': '将把文件恢复为本次保存之前的内容；未保存的修改会一并丢弃。',
      'editor.confirm.cancel': '继续编辑',
      'editor.undoConflict.title': '无法自动撤销',
      'editor.undoConflict.body': '磁盘内容在本次保存之后又发生了变化，不能自动恢复为保存前内容；可重新加载查看当前内容。',
      'editor.undoConflict.dismiss': '关闭',
      'editor.readonlyHint': '只读',
      'editor.retry': '重试',
      'editor.error.file-not-found': '文件不存在（可能已被移动或删除）。',
      'editor.error.not-regular-file': '这不是普通文件，无法编辑。',
      'editor.error.too-large': '文件超过 {limit}，右栏编辑器只读：请用其他预览器查看。',
      'editor.error.binary-file': '不是 UTF-8 文本文件，右栏编辑器无法编辑。',
      'editor.error.session-not-live': '该会话当前未激活，无法编辑（可切换到其他预览器查看）。',
      'editor.error.file-forbidden': '当前会话的沙箱策略不允许写入这个文件。',
      'editor.error.unavailable': '宿主文件服务不可用，暂时无法编辑。',
      'editor.error.invalid-address': '文件地址无法识别，无法编辑。',
      'editor.error.file-stale': '磁盘内容已变化，请重新加载后再保存。',
      'editor.error.file-failed': '读写失败，请重试。',
      'editor.error.feature-disabled': '「右栏文件编辑」已在插件配置里关闭。',
      'editor.error.internal': '操作失败，请重试。',
    }
    const en = {
      'nav.brand': 'DSH Service',
      'nav.label': 'Service Control',
      'nav.restart': 'Restart',
      'features.cardTitle': 'Service control (dsh-service)',
      'features.cardHint': 'Controls optional features and external capabilities. Switches apply instantly without restart.',
      'features.external': 'External capabilities',
      'features.healthDiagnostics': 'Health diagnostics',
      'features.modelUsage': 'Model statistics',
      'features.quotaLookup': 'Quota lookup',
      'features.backupMaintenance': 'Backup maintenance',
      'features.spaceCleanup': 'Space management',
      'features.gitActivity': 'Git commit activity',
      'features.taskNotifications': 'Task notifications',
      'features.healthz': '/healthz liveness endpoint',
      'features.skillManager': 'Skill manager',
      'features.readOnly': 'These settings are read-only.',
      'features.saving': 'Saving {name}…',
      'subagent.dock.saveFailed': 'Could not save the cumulative row setting. Try again.',
      'features.instant': 'Changes take effect immediately',
      'features.saveFailed': 'Could not save {name}. Try again.',
      'notification.requestFailed': 'Could not request permission. Check browser settings.',
      'notification.permissionTitle': 'Notification permission',
      'notification.needMaster': 'Turn on notifications first.',
      'config.navOrder.preview': 'Visible tabs preview',
      'config.navOrder.count': 'Showing {visible} of {total} tabs',
      'config.navOrder.instructions': 'Drag or use the arrow buttons to reorder. Changes take effect immediately.',
      'tabs.skills': 'Skills',
      'tabs.subagent': 'Subagents',
      'tabs.sessions': 'Sessions',
      'features.mainModelFallback': 'Main model quota fallback',
      'features.subagentRoute': 'Subagent model',
      'features.mobileAdaptation': 'Mobile adaptation',
      'features.sessionManager': 'Session manager',
      'sessions.title': 'Session manager',
      'sessions.filter.all': 'All',
      'sessions.filter.archived': 'Archived',
      'sessions.filter.deleted': 'Deleted',
      'sessions.filter.label': 'Session scope',
      'sessions.col.session': 'Session',
      'sessions.col.size': 'Size',
      'sessions.col.time': 'Time',
      'sessions.col.actions': 'Actions',
      'sessions.filter.subagent': 'Subagents only',
      'sessions.refresh': 'Refresh',
      'sessions.batch.enter': 'Select multiple',
      'sessions.batch.exit': 'Exit selection',
      'sessions.batch.selectAll': 'Select all',
      'sessions.batch.selectAllHidden': 'Select all {count} ({hidden} unshown)',
      'sessions.batch.clearAll': 'Clear all',
      'sessions.batch.selectSubagents': 'Select subagents',
      'sessions.batch.selected': '{count} selected',
      'sessions.batch.selectedHidden': '{count} selected ({hidden} unshown)',
      'sessions.batch.selectRow': 'Select session: {title}',
      'sessions.batch.export': 'Export ({count})',
      'sessions.batch.archive': 'Archive ({count})',
      'sessions.batch.unarchive': 'Unarchive ({count})',
      'sessions.batch.delete': 'Delete ({count})',
      'sessions.batch.clear': 'Clear ({count})',
      'sessions.batch.completed': '{action} completed for {count}',
      'sessions.batch.failed': '{action} completed for {done}/{total}; {error}',
      'sessions.batch.deleteTitle': 'Delete {count} sessions',
      'sessions.batch.deleteBody': 'This permanently deletes the logs of the archived sessions below. This cannot be undone.',
      'sessions.batch.deleteItem': '{title} ({bytes})',
      'sessions.batch.clearTitle': 'Clear {count} deleted records',
      'sessions.batch.clearBody': 'Are you sure you want to clear the following {count} deleted records? They will be permanently removed from the record list.',
      'sessions.status.loading': 'Loading…',
      'sessions.refreshStale': 'Refresh failed — showing the last loaded list · Updated {time}',
      'sessions.status.working': 'Working…',
      'sessions.status.unavailableTime': 'Time unavailable',
      'sessions.glyph.back': '←',
      'sessions.search.placeholder': 'Search conversation content…',
      'sessions.search.clear': 'Clear search',
      'sessions.search.archivedOnly': 'Search archived only',
      'sessions.sort.createdDesc': 'Created (newest first)',
      'sessions.sort.createdAsc': 'Created (oldest first)',
      'sessions.sort.title': 'By title',
      'sessions.sort.project': 'By project',
      'sessions.projectGroup.expandAll': 'Expand all',
      'sessions.projectGroup.collapseAll': 'Collapse all',
      'sessions.projectGroup.countOne': '1 session',
      'sessions.projectGroup.countMany': '{count} sessions',
      'sessions.projectGroup.noCwd': '(no workspace)',
      'sessions.row.live': 'Running',
      'sessions.row.archived': 'Archived',
      'sessions.row.deleted': 'Deleted',
      'sessions.row.subagent': 'Subagent',
      'sessions.subagent.hostLegacy': 'The plugin host is outdated and the list carries no subagent flags; upgrade the plugin and restart dsh for “Subagents only” to take effect',
      'sessions.row.events': '{count} events',
      'sessions.row.noTitle': '（No title）',
      'sessions.action.view': 'View',
      'sessions.action.export': 'Export',
      'sessions.action.more': 'More actions',
      'sessions.action.archive': 'Archive',
      'sessions.action.archiveBlocked': 'Running sessions cannot be archived',
      'sessions.archive.title': 'Confirm archive ({count} sessions)',
      'sessions.archive.consequences': 'Archiving hides sessions and removes pins; session logs remain. Unarchiving restores visibility, not removed worktrees or uncommitted files.',
      'sessions.archive.worktree': 'The Host may asynchronously remove a checkout created by the session; branches and commits remain. Ignored, skip-worktree and assume-unchanged edits, and running processes, do not guarantee retention. The list shows session working directories, NOT confirmed cleanup targets.',
      'sessions.archive.candidate': 'Possible cleanup candidate: {path} (branch {branch}); final eligibility is not confirmed',
      'sessions.archive.noneRecorded': 'No owned creation record found; historical directories are not guaranteed safe',
      'sessions.archive.unknown': 'Worktree candidate and cleanup eligibility unknown',
      'sessions.archive.limit': 'Archive at most 500 sessions per confirmation. Select fewer; the selection is never truncated or split automatically.',
      'sessions.archive.confirm': 'Confirm archive',
      'sessions.archive.unavailable': 'Safe archive preview unavailable. Upgrade and restart the Host plugin, then refresh. Direct archive fallback is disabled.',
      'sessions.archive.stale': 'Archive plan expired or state changed. Refresh the list and preview again.',
      'sessions.archive.uncertain': 'Archive outcome unverified; refresh the list to confirm and do not repeat the archive.',
      'sessions.archive.results.summary': 'Archive result: {done}/{total} sessions',
      'sessions.archive.progress': 'Archiving {done}/{total}…',
      'sessions.archive.results.failure': '{title}: {error}',
      'sessions.archive.error.live': 'Session is running and was not archived; stop it and retry',
      'sessions.archive.error.active-session': 'Session is still active and was not archived; stop it and retry',
      'sessions.archive.error.confirmation-required': 'The Host detected possible worktree cleanup, so nothing was archived; reselect and confirm to retry (no automatic retry).',
      'sessions.archive.error.result-unknown': 'Archive outcome unverified; refresh the list to confirm and do not repeat the archive.',
      'sessions.action.unarchive': 'Unarchive',
      'sessions.action.delete': 'Delete',
      'sessions.action.clear': 'Clear',
      'sessions.empty.all': 'No sessions',
      'sessions.empty.archived': 'No archived sessions',
      'sessions.empty.deleted': 'No deleted sessions yet',
      'sessions.empty.search': 'No matches for “{query}”',
      'sessions.error.load': 'Load failed: {error}',
      'sessions.error.feature-disabled': 'Session manager is disabled in settings',
      'sessions.error.network': 'Network error: cannot reach the host',
      'sessions.error.session-not-found': 'Session not found or already deleted',
      'sessions.error.live-session-rejected': 'Session is running and cannot be deleted',
      'sessions.error.delete-linked': 'This session has subagent or side-session links and cannot safely be deleted individually.',
      'sessions.error.session-not-archived': 'Only archived sessions can be deleted',
      'sessions.error.unknown-delete-plan': 'Delete request expired, please retry',
      'sessions.error.invalid-session-ids': 'Invalid session IDs',
      'sessions.error.unarchive-unsupported': 'Unarchiving is not supported by current host (requires DSH ≥ 0.1.6)',
      'sessions.error.export-failed': 'Export failed: {error}',
      'sessions.delete.progress.prepare': 'Preparing to delete {done}/{total}…',
      'sessions.delete.progress.execute': 'Deleting {done}/{total}…',
      'sessions.delete.results.summary': 'Delete results: {done}/{total} sessions',
      'sessions.delete.results.failure': '{title}: {error}',
      'sessions.delete.uncertain': 'Delete outcome needs verification. Refresh the list to check; do not retry deletion.',
      'sessions.delete.error.plan': 'Could not load the delete preview. Refresh the list and try again.',
      'sessions.delete.error.expired': 'The delete plan expired. Refresh the list, select again, and confirm.',
      'sessions.delete.error.busy': 'Another delete or cleanup operation is running. Try again shortly.',
      'sessions.delete.error.failed': 'The session could not be deleted. Refresh the list to check its state.',
      'sessions.delete.error.unknown': 'Delete outcome is unknown. Refresh the list to verify; do not retry deletion.',
      'sessions.overview.title': 'Overview',
      'sessions.overview.show': 'Expand overview',
      'sessions.overview.hide': 'Collapse overview',
      'sessions.overview.hint': 'Click a chart to filter the list; click again to clear.',
      'sessions.overview.total': 'Sessions',
      'sessions.overview.active': 'Live',
      'sessions.overview.archived': 'Archived',
      'sessions.overview.subagent': 'Subagents',
      'sessions.overview.bytes': 'Size',
      'sessions.overview.bytesPending': '{count} sizes pending',
      'sessions.overview.projects': 'By project',
      'sessions.overview.months': 'By month',
      'sessions.overview.other': 'Others',
      'sessions.overview.yearTitle': 'Monthly distribution in {year}',
      'sessions.overview.expandYear': 'Click to expand {year} by month',
      'sessions.overview.back': 'Back to year overview',
      'sessions.overview.chipProject': 'Project: {name}',
      'sessions.overview.chipMonth': 'Month: {month}',
      'sessions.overview.chipClear': 'Clear chart filters',
      'sessions.overview.actionTotal': 'Click to clear chart filters',
      'sessions.overview.actionArchived': 'Click to switch the archived view',
      'sessions.overview.actionSubagent': 'Click to toggle subagents only',
      'sessions.detail.back': 'Back to list',
      'sessions.detail.open': 'Open in official view',
      'sessions.detail.archiveDisabled': 'Archived or blank sessions cannot be opened in the official view',
      'sessions.detail.exportAll': 'Export full ZIP',
      'sessions.detail.exporting': 'Exporting…',
      'sessions.list.showMore': 'Show more ({remaining} remaining)',
      'sessions.detail.loadMore': 'Load more ({remaining})',
      'sessions.detail.noMore': 'All {total} events loaded',
      'sessions.detail.noise': 'System events',
      'sessions.detail.noiseBlock': '{count} system events',
      'sessions.detail.noiseExpand': 'Expand all',
      'sessions.detail.noiseCollapse': 'Collapse',
      'sessions.detail.toolBlock': '{count} tool messages',
      'sessions.detail.toolCollapse': 'Collapse',
      'sessions.detail.cwd': '{cwd}',
      'sessions.detail.created': 'Created {time}',
      'sessions.md.copy': 'Copy',
      'sessions.md.copied': 'Copied',
      'sessions.md.footnotes': 'Footnotes',
      'sessions.hit.title': '{count} hits',
      'sessions.hit.return': 'Back to search results',
      'sessions.hit.badge': 'HIT',
      'sessions.hit.prev': '◀ Prev',
      'sessions.hit.next': 'Next ▶',
      'sessions.hit.inSession': '{count} matches in this session',
      'sessions.delete.title': 'Delete session',
      'sessions.delete.body': 'This permanently deletes the session log below. This cannot be undone.',
      'sessions.delete.consequence.log': 'Delete session log ({bytes})',
      'sessions.delete.consequence.sidebar': 'Session disappears from the official sidebar',
      'sessions.delete.confirm': 'Delete',
      'sessions.delete.cancel': 'Cancel',
      'sessions.delete.done': 'Deleted',
      'sessions.clear.title': 'Clear deleted record',
      'sessions.clear.body': 'Are you sure you want to clear this deleted record? It will be permanently removed from the record list.',
      'sessions.clear.confirm': 'Clear',
      'sessions.clear.cancel': 'Cancel',
      'sessions.export.includes': 'Includes subagents and attachments',
      'sessions.navToggle': 'Show “Sessions” entry in the settings sidebar',
      'sessions.navToggleHint': 'When enabled, an entry appears in the settings left navigation',
      'sessions.oneWay': 'Archiving cannot be undone',
      'sessions.oneWayHint': 'Archived sessions are hidden from the official sidebar; the official UI cannot unarchive, deletion here is the only way out.',
      'mobile.fab.label': 'Open sidebar menu',
      'mobile.debug.title': 'Mobile diagnostics',
      'mobile.debug.viewport': 'Viewport',
      'mobile.debug.drawer': 'Drawer',
      'mobile.debug.sidebarPanel': 'Side panel',
      'mobile.debug.details': 'Details',
      'mobile.debug.rightbar': 'Rightbar',
      'mobile.debug.errors': 'JS errors',
      'mobile.debug.stateOn': 'on',
      'mobile.debug.stateOff': 'off',
      'mobile.debug.immersive': 'Immersive',
      'mobile.debug.immersive.reason.gesture': 'swipe',
      'mobile.debug.immersive.reason.arrival': 'arrival',
      'mobile.debug.immersive.reason.focus': 'focus',
      'mobile.debug.immersive.reason.button': 'to-bottom',
      'mobile.debug.edge': 'Edge',
      'mobile.debug.edge.fieldStart': 'start',
      'mobile.debug.edge.fieldMoves': 'moves',
      'mobile.debug.edge.fieldLast': 'last',
      'mobile.debug.edge.fieldCancel': 'cancel',
      'mobile.debug.edge.fieldReason': 'reason',
      'mobile.debug.edge.open': 'open',
      'mobile.debug.edge.leftOpen': 'open L',
      'mobile.debug.edge.rightOpen': 'open R',
      'mobile.debug.edge.leftClose': 'close L',
      'mobile.debug.edge.rightClose': 'close R',
      'mobile.debug.edge.reason.multiTouch': 'multi-touch',
      'mobile.debug.edge.reason.modal': 'modal',
      'mobile.debug.edge.reason.hScroll': 'h-scroll',
      'mobile.debug.edge.reason.noPoint': 'no point',
      'mobile.debug.edge.reason.absentRight': 'right sidebar absent',
      'mobile.debug.edge.reason.badButton': 'right sidebar toggle unavailable',
      'mobile.debug.edge.reason.noTracker': 'no tracker',
      'conversation.jump.previousReply': 'Previous user message',
      'subagent.title': 'Dispatch mode',
      'subagent.primary': 'Preferred model',
      'subagent.rules': 'Dispatch rules',
      'subagent.instant': 'Applies immediately, without saving the route.',
      'subagent.history.title': 'Recent dispatches · All sessions',
      'subagent.history.show': 'Show latest 10',
      'subagent.history.empty': 'No dispatches yet',
      'subagent.history.failed': 'Could not load dispatches. Try again.',
      'subagent.history.refresh': 'Refresh records',
      'subagent.loading': 'Reading configuration…',
      'subagent.scope': 'Applies only when no model is explicitly requested.',
      'subagent.hint': 'Switching modes keeps the saved custom model and candidate routes; switch back to "Custom" to reuse them.',
      'subagent.mode.label': 'Mode',
      'subagent.mode.inherit': 'Default (no override)',
      'subagent.mode.inherit.desc': 'Injects nothing and keeps the native inheritance: subagents use the model baked in when the session was created.',
      'subagent.mode.follow': 'Follow main model',
      'subagent.mode.follow.desc': 'Each delegation reads the model the main conversation actually uses right now (route of its latest request) and injects it.',
      'subagent.mode.custom': 'Custom',
      'subagent.mode.custom.desc': 'Prefer the model below and use candidates in order if it is unavailable.',
      'subagent.preset': 'Agent preset',
      'subagent.preset.inherit': 'Inherit parent (default) / 跟随父代',
      'subagent.preset.chat': '聊天模式',
      'subagent.preset.cordis': '创造模式',
      'subagent.preset.minimal': '极简模式',
      'subagent.preset.ptc': 'PTC 模式',
      'subagent.preset.standard': '标准模式',
      'subagent.preset.desc': 'Spawned subagents can use a separate role and tool set. They inherit by default. A preset specified at launch takes precedence. Forks always inherit the parent preset.',
      'subagent.preset.empty': 'The host exposes no preset list (requires a 0.2.1-alpha.3+ host).',
      'subagent.provider': 'Provider',
      'subagent.model': 'Model',
      'subagent.reasoningEffort': 'Reasoning effort',
      'subagent.reasoningEffort.default': 'Use model default (unspecified)',
      'subagent.reasoningEffort.unavailable': 'This model does not declare selectable reasoning levels',
      'subagent.modelsEmpty': 'Model list is empty: host LLM channels cannot be resolved.',
      'subagent.save': 'Save',
      'subagent.saved': 'Saved',
      'subagent.saving': 'Saving…',
      'subagent.unavailable': 'The host exposes no subagents registry (service missing); this configuration has no effect.',
      'subagent.error': 'Operation failed: {error}',
      'subagent.error.feature-disabled': 'Subagent model is switched off in settings',
      'subagent.error.llm-unavailable': 'Host LLM service is unavailable',
      'subagent.error.unknown-mode': 'Unknown mode',
      'subagent.error.invalid-model-route': 'Provider or model is not in the host catalog',
      'subagent.error.invalid-reasoning-effort': 'This reasoning effort is not supported by the selected model; choose another',
      'subagent.error.network': 'Network error: cannot reach the host',
      'subagent.fallback.title': 'Candidate routes (by priority)',
      'subagent.fallback.item': 'Candidate {index}',
      'subagent.fallback.hint': 'One route is chosen at dispatch time by quota health first, then priority; routes that failed within the last 5 minutes are skipped. If no candidate is usable, the delegation falls back to native inheritance instead of failing. Runtime auto-fallback only exists on older DSH; newer hosts use recorded failures for the next dispatch.',
      'subagent.fallback.add': 'Add candidate',
      'subagent.fallback.sort': 'Reorder',
      'subagent.fallback.sort.done': 'Done',
      'subagent.fallback.remove': 'Remove',
      'subagent.fallback.up': 'Move up',
      'subagent.fallback.down': 'Move down',
      'subagent.fallback.empty': 'No candidate routes: delegations fall back to native inheritance when the primary route is unavailable.',
      'subagent.fallback.limit': 'Limit reached ({max})',
      'subagent.recentFailure.heading': 'Recently failed (auto-skipped)',
      'subagent.recentFailure.item': '{provider}/{model} · {code} · rejoins selection in about {minutes} min',
      'subagent.recentFailure.badge': 'Temporarily skipped · {code}',
      'subagent.recentFailure.title': 'Rejoins selection in about {minutes} min',
      'subagent.error.invalid-fallback-route': 'Candidate entry is not in the host catalog, please choose again',
      'subagent.dock.label': 'Subagents: ',
      'subagent.dock.details': 'Subagent details',
      'subagent.dock.running': 'Running',
      'subagent.dock.completed': 'Completed',
      'subagent.dock.aborted': 'Cancelled',
      'subagent.dock.error': 'Failed',
      'subagent.dock.interrupted': 'Interrupted',
      'subagent.dock.blocked': 'Blocked',
      'subagent.dock.max-tokens': 'Token limit reached',
      'subagent.dock.forked': 'Forked',
      'subagent.dock.unknown': 'Unknown status',
      'subagent.dock.elapsed': 'Elapsed',
      'subagent.dock.quota': 'Shared provider quota',
      'subagent.dock.noQuota': 'Quota data unavailable',
      'subagent.dock.unsupported': 'Quota lookup unsupported or disabled for this provider',
      'subagent.dock.quotaFailed': 'Quota lookup failed',
      'subagent.dock.open': 'Open subagent session',
      'subagent.dock.openFailed': 'Could not open this session. Try again.',
      'subagent.dock.close': 'Close',
      'subagent.dock.stale': 'Refresh failed. Showing previous records.',
      'subagent.dock.title': 'Show subagent info under the composer',
      'skills.error': 'Operation failed: {error}',
      'skills.error.feature-disabled': 'Skill manager is switched off in settings',
      'skills.error.network': 'Network error, try again later',
      'skills.error.read-only-source': 'This entry lives in a read-only source',
      'skills.error.unknown-skill': 'Skill not found; the list may have changed, refresh and retry',
      'skills.error.invalid-skill': 'Entry is currently invalid: {reason}',
      'skills.error.invalid-field': 'Invalid switch field',
      'skills.error.invalid-enable': 'Invalid switch value',
      'skills.error.invalid-model-route': 'Invalid model route; pick a model again',
      'skills.error.invalid-description': 'Description cannot be empty',
      'skills.error.describe-timeout': 'Model generation timed out (90s)',
      'skills.error.empty-output': 'Model produced no body output (finish: {kind})',
      'skills.error.batch-cancelled': 'Cancelled',
      'skills.error.entry-changed': 'Entry changed during the run; skipped',
      'skills.error.unknown-batch-plan': 'Batch plan is stale; regenerate it',
      'skills.error.batch-already-done': 'That batch already finished',
      'skills.error.batch-already-cancelled': 'That batch was already cancelled',
      'skills.error.annotated-confirm-required': 'Annotated skills need an explicit confirm before being overwritten',
      'skills.empty': 'No skill files found',
      'skills.fileScope': 'Only scanned files are compared for name conflicts. Skills registered at runtime can change which skill a session uses.',
      'skills.filter': 'Filter by name…',
      'skills.expandAll': 'Expand all',
      'skills.collapseAll': 'Collapse all',
      'skills.colon': ': ',
      'skills.group.auto': 'Auto-loaded',
      'skills.group.manual': 'Manual only',
      'skills.group.disabled': 'Fully disabled',
      'skills.source.project-dsh': 'Project .dsh',
      'skills.source.project-agents': 'Project .agents',
      'skills.source.user-dsh': 'User DSH',
      'skills.source.user-agents': 'User .agents',
      'skills.source.bundled': 'Bundled',
      'skills.source.custom': 'Custom dir',
      'skills.badge.shadowed': 'Shadowed',
      'skills.badge.readonly': 'Read-only',
      'skills.badge.annotated': 'Annotated',
      'skills.note.stale': 'Body changed; refill needed',
      'skills.note.remove': 'Remove AI note',
      'skills.note.panelOnly': 'Notes are stored and shown in this panel only; SKILL.md is never modified.',
      'skills.log.title': 'Run log',
      'skills.log.located': 'Located skill {name} ({chars} chars)',
      'skills.log.attempt': 'Attempt {n}/{total}: calling {route}',
      'skills.log.received': 'Output received ({chars} chars), parsing JSON…',
      'skills.log.parsed': 'Parsed OK, draft ready',
      'skills.log.failed-retry': 'Failed: {message}, retrying',
      'skills.log.failed': 'Failed: {message}',
      'skills.log.wait': 'Waiting for model output… {secs}s',
      'skills.log.first-delta': 'Model started returning',
      'skills.log.first-reasoning': 'Model started returning (reasoning first)',
      'skills.log.progress': 'Received {chars} chars',
      'skills.log.finish-reasoning-only': 'Finished: {kind} (only {chars} reasoning chars, no body)',
      'skills.log.finish-empty': 'Finished: {kind} (no output)',
      'skills.log.block-extract': 'Extracted body from whole block ({chars} chars)',
      'skills.log.item-start': 'Generating note…',
      'skills.list.showMore': 'Show more ({remaining} remaining)',
      'skills.batch.toggle': 'Batch annotate',
      'skills.batch.collapse': 'Collapse',
      'skills.batch.already': 'A batch is already running; wait for it or cancel first',
      'skills.invalid.legacy': 'Legacy invocation keys present; excluded from the model catalog',
      'skills.invalid.other': 'Invalid entry: {reason}',
      'skills.fix.legacy': 'Fix legacy keys',
      'skills.switch.model': 'Visible to model',
      'skills.switch.user': 'Invocable via /',
      'skills.switch.confirm': 'Click again to apply',
      'skills.describe.button': 'Fill with AI',
      'skills.describe.title': 'Fill metadata with AI — {name}',
      'skills.describe.model': 'Model',
      'skills.describe.models.loading': 'Loading models…',
      'skills.describe.models.empty': 'No configured models found',
      'skills.describe.run': 'Generate draft',
      'skills.describe.running': 'Generating…',
      'skills.apply.title': 'Save AI note — {name}',
      'skills.apply.description': 'Description',
      'skills.apply.usage': 'Usage',
      'skills.apply.old': 'Old',
      'skills.apply.new': 'New',
      'skills.apply.confirm': 'Save note',
      'skills.apply.done': 'Note saved',
      'skills.apply.keepusage': '(keep existing)',
      'skills.llm.unavailable': 'Host LLM service unavailable; AI fill disabled.',
      'skills.batch.title': 'Batch-fill skill descriptions',
      'skills.batch.hint': 'Call the selected model per skill to draft explanations for uncommented or changed skills; annotated skills are listed separately and are only overwritten after an explicit confirm. Results stay in the plugin and render below the entry.',
      'skills.batch.plan': 'Plan batch',
      'skills.batch.candidates': '{count} candidates',
      'skills.batch.estBytes': '~{size} of content will be sent',
      'skills.batch.skipped': '{count} skipped (invalid / shadowed)',
      'skills.batch.annotated': '{count} annotated will be overwritten',
      'skills.batch.annotatedList': 'To be overwritten',
      'skills.batch.forceConfirm': 'Confirm forced refill ({count} annotated)',
      'skills.skippedList': 'Skipped',
      'skills.skip.shadowed': 'shadowed',
      'skills.skip.invalid': 'invalid ({reason})',
      'skills.skip.reason.missing-frontmatter': 'no frontmatter',
      'skills.skip.reason.missing-name': 'missing name',
      'skills.skip.reason.invalid-name': 'invalid name',
      'skills.skip.reason.missing-description': 'missing description',
      'skills.skip.reason.too-large': 'file too large',
      'skills.skip.reason.legacy-invocation-key': 'legacy invocation keys',
      'skills.batch.start': 'Start batch',
      'skills.batch.progress': 'Progress {done}/{total}',
      'skills.batch.current': 'Current: {name}',
      'skills.batch.cancel': 'Cancel',
      'skills.refresh': 'Refresh skill list',
      'skills.batch.phase.idle': 'Idle',
      'skills.batch.phase.planned': 'Planned — review candidates, then press Start',
      'skills.batch.phase.running': 'Running',
      'skills.batch.phase.done': 'Done',
      'skills.batch.phase.cancelled': 'Cancelled',
      'skills.visual.statusTitle': 'Skills Status',
      'skills.visual.totalCount': '{count} total',
      'skills.visual.invalid': 'Invalid',
      'skills.visual.notesTitle': 'AI Notes Coverage',
      'skills.visual.noteAnnotated': 'Annotated',
      'skills.visual.noteUnannotated': 'Pending',
      'skills.visual.noteStale': 'Stale',
      'skills.visual.sourcesTitle': 'Sources',
      'skills.visual.sourceKinds': '{count} source(s)',
      'skills.visual.shadowedCount': '{count} shadowed',
      'skills.visual.readonlyCount': '{count} read-only',
      'skills.visual.filterActive': 'Filtered {shown}/{total}',
      'skills.visual.clearFilters': 'Clear filters',
      'skills.visual.emptyFiltered': 'No skills match the active filters.',
      'skills.batch.failures': '{count} failed',
      'skills.batch.no-candidates': 'Nothing to fill',
      'skills.batch.model': 'Model',
      'overlay.label': 'Service restart status',
      'recovery.waiting.title': 'Restarting service…',
      'recovery.waiting.body': 'Waiting for a new DSH Web process. Elapsed: {seconds} seconds.',
      'recovery.timeout.title': 'Service has not recovered',
      'recovery.timeout.body': 'Waited 60 seconds. Check the external process manager, or refresh the page manually.',
      'recovery.manual': 'Manual reload',
      'health.title': 'Health',
      'health.uptime': 'System uptime',
      'runtime.usedMemory': 'Used memory',
      'runtime.totalMemory': 'Total memory',
      'runtime.availableMemory': 'Available memory',
      'runtime.estimatedUsed': 'Est. used memory',
      'runtime.estimatedAvailable': 'Est. available memory',
      'runtime.pageFile': 'Page file',
      'runtime.cores': 'Logical CPUs',
      'runtime.load': 'Load · 1 min',
      'runtime.loadPeriod': 'Load · 5 / 15 min',
      'runtime.swap': 'Swap',
      'runtime.swapOff': 'Disabled',
      'runtime.peak': 'Peak {value}',
      'runtime.sampleRate': 'Sampled every 10s',
      'health.platform': 'Platform',
      'health.nodeVersion': 'Node version',
      'health.liveSessions': 'Live sessions',
      'health.persistedSessions': 'Persisted sessions',
      'health.activeAgents': 'Active agents',
      'health.activeJobs': 'Background jobs',
      'health.error': 'Could not read health metrics',
      'health.check': 'Run health check',
      'health.checking': 'Checking…',
      'health.overall.ok': 'Healthy',
      'health.overall.info': 'Info',
      'health.notRun': 'Run diagnostics to check this host.',
      'health.failed': 'Diagnostics failed. Try again.',
      'health.stale': 'Showing the last report because diagnostics failed. Run again to retry.',
      'health.hostChecks': 'Host checks',
      'sessions.sort.label': 'Sort sessions',
      'health.overall.warning': 'Warning',
      'health.overall.error': 'Error',
      'health.alert.title': 'Health alert',
      'health.alert.diagnostics': 'The health check reported {status}. Review the affected items below.',
      'health.status.ok': 'Healthy',
      'health.status.warning': 'Warning',
      'health.status.error': 'Error',
      'health.status.info': 'Info',
      'health.check.session-storage': 'Session storage',
      'health.check.workspace-registry': 'Workspace registry',
      'health.check.dsh-home': 'DSH_HOME',
      'health.check.backup-storage': 'Backup storage',
      'health.check.tar': 'tar',
      'health.check.permissions': 'File permissions',
      'health.check.runtime-env': 'Runtime environment',
      'health.check.node-version': 'Node runtime',
      'health.detail.runtime-env.managed': 'Managed by {kind}; the process restarts automatically after exit',
      'health.detail.runtime-env.declared': 'Declared externally managed via DSH_SERVICE_RUNTIME_ENV',
      'health.detail.runtime-env.manual': 'Likely a manual terminal launch — nothing restarts the process after exit; one-click upgrade already keeps it running',
      'health.detail.runtime-env.unknown': 'No process manager detected, so automatic restart cannot be confirmed; set DSH_SERVICE_RUNTIME_ENV=managed if one exists',
      'health.detail.runtime-env.desktop': 'Managed by DSH Desktop (Electron); restarting is the app\'s job — quit it from the tray/menu and open it again',
      'health.detail.node-version.ok': '{version}, meets the >={required} requirement',
      'health.detail.node-version.warning': '{version} is below the required {required}.x; upgrading Node is recommended',
      'health.detail.session-storage.ok': 'Available, with {count} session snapshots',
      'health.detail.workspace-registry.ok': 'Available, with {count} workspaces',
      'health.detail.dsh-home.ok': 'Directory is accessible with mode {mode}',
      'health.detail.backup-storage.empty': 'Backup directory is available; no backups exist yet',
      'health.detail.backup-storage.ok': 'Backup directory is available, with {count} backups using {size}',
      'health.detail.tar.ok': 'The tar executable is available',
      'health.detail.permissions.ok': 'Permission check passed with no anomalies',
      'health.detail.permissions.warning': 'Found {count} file or directory permission anomalies',
      'health.detail.generic': '{status}',
      'health.check.usage-index': 'Usage index',
      'health.detail.usage-index.never': 'No usage index yet; open the Model usage page to build it read-only',
      'health.detail.usage-index.unavailable': 'The usage index could not be read',
      'health.detail.usage-index.ok': '{indexed} sessions indexed, updated {updated}',
      'health.detail.usage-index.info': '{failed} session(s) could not be indexed (usage is undercounted); {indexed} indexed, updated {updated}',
      'health.detail.usage-index.warning': '{failed} session(s) could not be indexed (usage is undercounted); {indexed} indexed, updated {updated}',
      'health.check.notification-permission': 'Notification permission',
      'health.detail.notification-permission.granted': 'The browser is allowed to show system notifications',
      'health.detail.notification-permission.default': 'The browser has not granted system notifications yet; enable them under Configuration → Notifications',
      'health.detail.notification-permission.denied': 'The browser blocked system notifications; restore them in the site settings',
      'health.detail.notification-permission.unsupported': 'This browser does not support system notifications',
      'health.check.plugins': 'Plugins',
      'health.compat.title': 'Plugin compatibility self-check',
      'health.compat.dshVersion': 'DSH version',
      'health.compat.pluginVersion': 'Plugin version',
      'health.compat.installSource': 'Install source',
      'health.compat.installSource.link': 'Local link',
      'health.compat.installSource.npm': 'npm package',
      'health.compat.installSource.unknown': 'Unknown',
      'health.compat.buildId': 'Build ID',
      'health.compat.verifiedBaseline': 'Verified baseline',
      'health.compat.timerService': 'Timer service',
      'health.compat.requestEventMode': 'Request event',
      'health.compat.storageVersions': 'Storage schemas',
      'health.compat.storageNone': 'None',
      'health.compat.backupCoverage': 'Backup coverage',
      'health.compat.backupCoverage.partial': 'Partial (excludes full storages)',
      'health.compat.backupCoverage.standard': 'Standard',
      'modelsCard.quota.balance': 'Balance',
      'modelsCard.quota.updated': 'Updated {time}',
      'modelsCard.quota.cached': 'Cached snapshot',
      'modelsCard.quota.details': 'View quota details →',
      'modelsCard.footer.hint': 'Service Control provides full quota breakdowns and provider configuration',
      'modelsCard.footer.openQuota': 'Open quota overview →',
      'modelsCard.footer.openModels': 'Open model workbench →',
      'health.detail.plugins.unavailable': 'Plugin health check unavailable (host loader is not exposed)',
      'health.detail.plugins.ok': '{total} plugins healthy',
      'plugin.issue.failed': '{failed} failed plugin(s)',
      'plugin.issue.pending': '{pending} pending plugin(s)',
      'plugin.issue.info': '{count} plugin state(s) need review',
      'plugin.state.pending': 'Waiting',
      'plugin.state.loading': 'Loading',
      'plugin.state.failed': 'Failed',
      'plugin.state.disposed': 'Disposed',
      'plugin.state.unknown': 'Unknown state',
      'plugin.state.unloading': 'Unloading',
      'plugin.missingDeps': 'Missing deps: {deps}',
      'plugin.error': 'Error: {error}',
      'plugin.restart': 'Reload',
      'plugin.restarting': 'Reloading…',
      'plugin.restartConfirm': 'Confirm reload',
      'plugin.restartHint': 'Reloading "{name}" re-runs its startup logic; the failure state refreshes afterwards.',
      'plugin.restartCancel': 'Cancel',
      'plugin.restartFailed': 'Reload failed: {detail}',
      'plugin.error.unknown-plugin': 'Plugin not found',
      'plugin.error.loader-unavailable': 'Host loader unavailable',
      'plugin.error.plugin-disabled': 'The plugin is disabled and cannot be reloaded',
      'plugin.error.not-failed': 'The plugin is not in a failed state',
      'plugin.error.restart-failed': 'Still failed after reload',
      'tabs.overview': 'Overview',
      'tabs.notify': 'Notifications',
      'tabs.health': 'Health',
      'tabs.usage': 'Model usage',
      'tabs.quota': 'Quota lookup',
      'overview.container': 'Resource monitor',
      'runtime.memory': 'Memory',
      'runtime.scope': 'Monitoring scope',
      'runtime.system': 'System',
      'runtime.process': 'Process',
      'runtime.processCpu': 'Process CPU usage',
      'runtime.processHint': 'One full core is 100%; multiple cores can exceed 100%.',
      'runtime.rss': 'Process RSS',
      'runtime.processUptime': 'Process uptime',
      'runtime.heap': 'V8 heap',
      'runtime.external': 'External memory',
      'runtime.delay': 'Event loop delay',
      'runtime.performance': 'Performance',
      'runtime.storage': 'Storage',
      'runtime.cpu': 'System CPU usage',
      'runtime.cpuHint': 'Across all logical CPUs. 100% means all cores are busy.',
      'runtime.disk': 'Disk usage',
      'runtime.volume': 'Data volume',
      'runtime.capacity': 'Disk capacity',
      'runtime.free': 'Available space',
      'runtime.home': 'DSH data size',
      'runtime.remaining': '{percent} free',
      'runtime.unavailable': 'No data',
      'overview.errors': 'Errors',
      'overview.status.normal': 'All systems nominal',
      'overview.status.info': 'You have {count} note(s)',
      'overview.status.warning': 'You have {count} item(s) to review',
      'overview.status.error': 'You have {count} item(s) needing attention',
      'overview.backupEmpty': 'No backups yet — consider creating one',
      'overview.backupOld': 'No new backup files in over {days} days. Review your backups.',
      'overview.review': 'View {page}',
      'overview.updateAvailable': 'A new version is available',
      'overview.restartPending': 'A new version is installed. Restart the service to apply it.',
      'overview.diskLow': 'Only {space} available on the data volume. Consider freeing up space.',
      'overview.pluginsFailed': 'Failed to load {count} plugin(s){names}.',
      'overview.syncFailed': 'Some settings have not synced to the server. Check your connection and try again.',
      'overview.cardsExpiring': '{count} reset card(s) expire within {days} days. Earliest: {provider} · {date}.',
      'overview.network.dns': 'Cannot resolve the update service address. Check the server DNS settings.',
      'overview.network.timeout': 'The update check timed out. Check the server network or proxy settings.',
      'overview.network.connect': 'Cannot reach the update service. Check the server network or proxy settings.',
      'overview.network.tls': 'Update certificate verification failed. Check the server clock and certificates.',
      'overview.retryUpdate': 'Check again',
      'overview.backupAccess': 'Cannot access or write to the backup directory. Check the directory and permissions.',
      'overview.backupInvalid': 'The backup path is not a regular directory. Check for a file or symbolic link.',
      'overview.authFailed': 'Repeated model authentication failures: {names}. Check credentials or sign in again.',
      'overview.routeInvalid': 'No model is available for the custom subagent route. Check the primary route and fallbacks.',
      'overview.scheduleFailed': '{count} scheduled task(s) failed at least {times} times in a row{names}.',
      'overview.skillsFailed': '{count} skill file(s) are unreadable or invalid{names}.',
      'overview.moreAlerts': 'Show {count} more',
      'overview.lessAlerts': 'Show less',
      'overview.alertActions': 'Alert actions',
      'overview.openQuota': 'View quota details',
      'overview.openUsage': 'View model usage',
      'overview.openStorage': 'Go to storage cleanup',
      'overview.refresh': 'Refresh',
      'refresh.status.refreshing': 'Refreshing',
      'refresh.status.success': 'Refresh succeeded',
      'refresh.status.failed': 'Refresh failed: {reason}',
      'refresh.status.failedUnknown': 'Refresh failed',
      'overview.updatedAt': 'Last updated: {time}',
      'overview.exactTokens': '{value} tokens',
      'overview.refreshing': 'Refreshing…',
      'overview.refreshStale': 'Refresh failed — showing the last successful data · Updated {time}',
      'overview.rss.sampling': 'Sampled every 10s',
      'overview.rss.samples': '{count} samples',
      'overview.rss.range': 'Range {min} – {max}',
      'overview.uptime.shortStart': 'Started {time}',
      'overview.rss.stable': 'Stable',
      'overview.rss.sparklineAria': 'System memory usage trend',
      'overview.rss.windowHint': 'Window: {first} → {last}\nNet change: {change}',
      'overview.rss.tipRssLabel': 'Used memory',
      'overview.rss.tipDeltaLabel': 'Since last',
      'overview.rss.tooltipFirst': 'First sample',
      'overview.sessions.activeShare': '{pct}% active of persisted',
      'overview.sessions.liveOnly': 'Active sessions in memory',
      'overview.load.title': 'Live load',
      'overview.uptime.unit.day': 'd',
      'overview.uptime.unit.hour': 'h',
      'overview.uptime.unit.minute': 'm',
      'overview.uptime.unit.second': 's',
      'overview.uptime.hint': 'Uptime {hours} h {minutes} min · Started {start}',
      'overview.uptime.startedAt': 'Started {time}',
      'overview.uptime.since': 'Since {time}',
      'overview.backup.latest': 'Latest',
      'time.yesterday': 'Yesterday',
      'overview.backup.today': 'Today',
      'overview.backup.daysAgo': '{days}d ago',
      'overview.backup.freshOk': 'Within 7 days',
      'overview.backup.freshSoon': 'Near 7-day mark',
      'overview.backup.freshStale': 'Over 7 days',
      'overview.backup.freshEmpty': 'No backups',
      'overview.errors.modelHits': 'Model {count} ({pct}%)',
      'overview.errors.toolHits': 'Tool {count} ({pct}%)',
      'overview.theme.light': 'Switch to light theme',
      'panel.maxWidth': 'Max panel width',
      'panel.resetWidth': 'Reset',
      'overview.theme.dark': 'Switch to dark theme',
      'overview.customize.button': 'Customize cards',
      'overview.customize.title': 'Customize overview cards',
      'overview.customize.hint': 'Click card chips above to show or hide; drag anywhere on a card to reorder live, use header buttons to switch 1/2-column width or position, or focus a handle and use arrow keys.',
      'overview.customize.reset': 'Reset defaults',
      'overview.customize.done': 'Done',
      'overview.customize.empty': 'No overview cards are enabled. Open Customize or restore defaults to add cards back.',
      'overview.card.grip': 'Drag to reorder: {name}',
      'overview.card.spanGroup': 'Card width: {name}',
      'overview.card.span1': '1 col',
      'overview.card.span2': '2 cols',
      'overview.card.span1Title': 'Set to 1-column width (side-by-side on wide screens)',
      'overview.card.span1AutoTitle': 'Set to 1-column width (auto-fills full row when unpaired)',
      'overview.card.span2Title': 'Set to 2-column width (full row)',
      'overview.card.spanStackNote': ' (applies in wide two-column view)',
      'overview.card.movePrev': 'Move earlier: {name}',
      'overview.card.moveNext': 'Move later: {name}',
      'overview.card.hide': 'Hide card: {name}',
      'overview.card.placeholder.errors': 'No errors in the last 48h. This card appears automatically at this position and width when errors occur.',
      'overview.card.placeholder.generic': 'Nothing to show right now. This card appears automatically at this position and width when available.',
      'overview.widget.status': 'Status & alerts',
      'overview.widget.quota': 'Provider quotas',
      'overview.widget.quotaDesc': 'Show cached snapshots without querying providers',
      'overview.widget.actions': 'Quick actions',
      'overview.widget.actionsDesc': 'Open enabled model, maintenance, and configuration subpages',
      'overview.actions.menu': 'Customize quick actions',
      'overview.actions.selected': 'Pinned',
      'overview.actions.available': 'More subpages',
      'overview.actions.empty': 'No shortcuts pinned yet. Click ⋯ above to add subpages or reset defaults.',
      'overview.actions.toggle': 'Toggle shortcut: {name}',
      'overview.actions.moveUp': 'Move up: {name}',
      'overview.actions.moveDown': 'Move down: {name}',
      'overview.quota.empty': 'No provider quota data yet.',
      'overview.quota.week': 'Weekly',
      'quota.refreshAll': 'Refresh all',
      'quota.refreshAllHint': 'Refresh visible enabled providers, including manual retries',
      'quota.refreshAllFailed': 'Could not start refresh: {names}',
      'quota.refreshRequested': 'Refresh requested',
      'overview.widget.statusDesc': 'Overall system health bar and actionable alerts',
      'overview.widget.runtime': 'Resource monitor',
      'overview.widget.runtimeDesc': 'Platform, Node version, memory trend, sessions, live load, and uptime',
      'overview.widget.version': 'Version info',
      'overview.widget.versionDesc': 'Plugin and DSH versions, inline release notes, and upgrade actions',
      'overview.widget.errors': 'Recent errors',
      'overview.widget.errorsDesc': 'Model and tool errors in the last 48h (auto-hidden when empty)',
      'overview.widget.usage': 'Today’s model usage',
      'overview.widget.usageDesc': 'Auto-syncs on Overview to show today’s token breakdown, cache hit rate, and top models',
      'overview.widget.usageTrend': '7-day usage trend',
      'overview.widget.usageTrendDesc': 'Auto-syncs on Overview to show 7-day stacked bar and trend line chart, daily average, and peak day',
      'overview.widget.storage': 'Storage overview',
      'overview.widget.storageDesc': 'Reads latest saved cleanup scan to show data size, eligible cleanup, and disk usage',
      'overview.widget.gitActivity': 'Git commit activity',
      'overview.widget.gitActivityDesc': 'Daily commit heatmap and per-repo breakdown across local workspace Git repos (all authors & branches)',
      'overview.widgetLoadFailed': 'Data is temporarily unavailable. Open the full page to check.',
      'overview.usage.todayTokens': 'Today tokens',
      'overview.usage.todaySteps': 'Today calls',
      'overview.usage.cacheHit': 'Cache hit rate',
      'overview.usage.emptyToday': 'No model calls recorded today yet.',
      'overview.usage.topModels': 'Today’s top models',
      'overview.usage.moreModels': '+{count} more',
      'overview.usage.modelCalls': '{count} calls',
      'overview.usage.sevenDays': '7-day total',
      'overview.usageTrend.dailyAvg': 'Daily avg',
      'overview.usageTrend.avgShort': 'Avg',
      'overview.usageTrend.peakDay': 'Peak day',
      'overview.usageTrend.totalLine': 'Total trend',
      'overview.storage.empty': 'No saved scan yet. Run a scan in Space cleanup first.',
      'overview.storage.total': 'DSH data size',
      'overview.storage.eligible': 'Eligible cleanup',
      'overview.storage.diskFree': 'Disk available',
      'overview.storage.diskUsage': '{total} total · {pct} used',
      'overview.storage.scannedAt': 'Scanned {time}',
      'overview.storage.trendTitle': '7-day size trend',
      'overview.storage.trendFew': 'Need at least 2 scans in the last 7 days to show a trend.',
      'overview.storage.trendFlat': 'Unchanged',
      'overview.storage.trendHint': 'DSH storage change since the first scan shown in the last 7 days\nFirst scan: {first}\nLatest scan: {last}\nNet change: {change}',
      'overview.storage.trendSamples': '{count} scans',
      'overview.storage.exactBytes': '{bytes} bytes',
      'overview.storage.totalHint': 'DSH data size · exact {exact}',
      'overview.storage.eligibleHint': 'Eligible cleanup · exact {exact} · {pct} of current scope',
      'overview.storage.eligibleHintNoShare': 'Eligible cleanup · exact {exact} · scope incomplete, no share shown',
      'overview.storage.diskFreeHint': 'Disk available to users · exact {exact} · {pct} of disk total',
      'overview.storage.diskFreeHintNoShare': 'Disk available to users · exact {exact} · incomplete data, no share shown',
      'overview.storage.tipSize': 'DSH data size',
      'overview.storage.tipDelta': 'Since last',
      'overview.storage.pointFirst': 'First scan',
      'overview.storage.diskBarTitle': 'Disk usage',
      'overview.storage.diskTotalLabel': 'Total',
      'overview.storage.diskUsedLabel': 'Used',
      'overview.storage.diskReservedLabel': 'Reserved',
      'overview.storage.diskAvailLabel': 'Available to users',
      'overview.storage.diskReservedNote': 'The purple segment is filesystem reserve and is not counted as available to users.',
      'overview.git.summary': '{count} commits in {repos} repos in {year}',
      'overview.git.summaryFiltered': '{repo} · {count} commits in {year}',
      'overview.git.yearLabel': 'Select year',
      'overview.git.clearFilter': 'Clear filter ×',
      'overview.git.unavailable': 'git command is not available on the host.',
      'overview.git.emptyRepos': 'No local Git repositories found in registered workspaces.',
      'overview.git.noCommits': 'No commits in this time range.',
      'overview.git.repoTitle': 'By repository ({count} active)',
      'overview.git.commits': '{count} commits',
      'overview.git.dayTip': '{date} · {count} commits',
      'overview.git.dayEmpty': '{date} · No commits',
      'overview.git.commitsLabel': 'Commits',
      'overview.git.streak': '{days}-day streak',
      'overview.git.streakYearEnd': '{days}-day year-end streak',
      'overview.git.streakTitle': 'Current streak {days} days · Longest {longest} days · Active {active} days · Peak {max} commits',
      'overview.git.streakYearEndTitle': 'Year-end streak {days} days · Longest {longest} days · Active {active} days · Peak {max} commits',
      'overview.git.moreRepos': '…+{count} more repos',
      'overview.git.scopeHint': 'All authors · All local branches (deduplicated)',
      'overview.git.gridLabel': 'Daily Git commit heatmap from {start} to {end}',
      'overview.git.expandRepos': 'Show {count} more repos',
      'overview.git.collapseRepos': 'Collapse repos',
      'tabs.backup': 'Backup',
      'tabs.restart': 'Restart',
      'tabs.maintenance': 'Maintenance',
      'tabs.configuration': 'Configuration',
      // ── Model workbench (v1.10): 252 keys migrated from the legacy branch ──
      'tabs.models': 'Models',
      'page.models.desc': 'Provider workbench: status overview, per-provider check → suggest → apply → verify, and persistent undo; any public HTTPS relay can be checked safely.',
      'features.modelCatalog': 'Model catalog',
      'models.time.justNow': 'just now',
      'models.time.minAgo': '{n} min ago',
      'models.time.hourAgo': '{n} h ago',
      'models.security.title': 'Security & data notes',
      'models.security.urlTitle': 'How URLs are used',
      'models.security.urlBody': '"Check & fix" requests {baseURL}/models once, only when you click it. Any public HTTPS address can be checked, but the plugin validates it first (HTTPS only, default port 443 only, private and reserved ranges refused, DNS resolved and pinned for the direct connection) and refuses the request when validation fails. Non-public addresses still work when saved; the plugin just never checks them online.',
      'models.security.keyTitle': 'How API keys are stored',
      'models.security.keyBody': 'The plugin never reads, echoes, or logs your key. A check authorizes the stored credential only when you explicitly click, and sends it only to the route\'s current address. Credential actions are never undoable and never enter undo snapshots.',
      'models.security.revertTitle': 'How config is reverted',
      'models.security.revertBody': 'Writes only touch the llm-pi-ai section of settings.yaml: field-level preview → two-step confirmation → a full pre-write snapshot (without keys) persisted locally, undoable anytime. Data failing validation is rejected as a whole.',
      'models.routes.title': 'Providers',
      'models.plan.confirmArmed': 'Click again to confirm',
      'models.wb.edit.modelId': 'Model ID',
      'models.wb.edit.modelIdPlaceholder': 'Model ID',
      'models.wb.edit.displayNamePlaceholder': 'Falls back to the model ID when blank',
      'models.wb.edit.context': 'Context window',
      'models.wb.edit.contextPlaceholder': 'Inherit the catalog default',
      'models.wb.edit.maxTokens': 'Max output tokens',
      'models.wb.edit.maxTokensPlaceholder': 'Inherit the catalog default',
      'models.wb.edit.inputModalities': 'Input modalities',
      'models.wb.edit.outputModalities': 'Output modalities',
      'models.wb.edit.reasoningLevels': 'Reasoning levels',
      'models.error.last-model-undeletable': 'The last model cannot be removed: an empty list means "inherit the catalog" to the host, which is not the same as disabling the route. Delete the route instead, or add a replacement model first.',
      'models.error.builtin-inherited-list': 'This built-in channel inherits the bundled catalog; adding a model would replace that whole list. Add a custom channel as a separate route instead, or use the per-model panel to edit existing models only.',
      'models.error.nothing-to-restore': 'No deleted channel can be restored.',
      'models.error.restore-failed': 'Restore failed ({detail}); the snapshot is kept, so fix the cause and retry.',
      'models.error.connection-failed': 'Writing the connection failed: {detail}',
      'models.error.llm-missing': 'The LLM service is unavailable; deep validation is impossible',
      'models.plan.field.name': 'Name',
      'models.plan.field.contextWindow': 'Context window',
      'models.plan.field.maxTokens': 'Max output',
      'models.plan.field.input': 'Input modalities',
      'models.plan.field.reasoningEfforts': 'Thinking levels',
      'models.error.catalog-unavailable': 'Catalog unavailable; retry later',
      'models.error.route-gone': 'The provider was removed from settings',
      'models.error.plan-expired': 'The plan expired; re-check first',
      'models.error.inspect-gone': 'The check result expired; re-check first',
      'models.error.conflict': 'The configuration changed; the plan was refused to avoid overwriting external edits',
      'models.error.unknown-suggestion': 'Unknown suggestion ids; re-check and retry',
      'models.error.nothing-to-undo': 'Nothing to undo',
      'models.error.bad-route': 'Provider ID must start with a lowercase letter and contain only lowercase letters, digits, and dashes',
      'models.error.bad-api': 'Pick a supported API protocol',
      'models.error.bad-base-url': 'The API address must be a valid HTTPS URL',
      'models.error.route-taken': 'A provider already uses this ID',
      'models.error.no-base-url': 'This route has no baseURL configured and the built-in catalog has no matching channel',
      'models.error.workbenchReadonly': 'Legacy writes are disabled: use the Providers & Models workbench',
      'models.error.config-unavailable': 'The model configuration instance is unavailable. Check that pi-ai is enabled in the native Plugin Manager. Nothing was written.',
      'models.error.config-ambiguous': 'Multiple pi-ai configuration instances were found. The workbench will not guess a write target. Resolve the instances in the native Plugin Manager and retry.',
      'models.error.config-expression': 'The model configuration is expression-backed. Edit it in the native configuration surface; the workbench will not replace it with static values.',
      'models.error.config-inherited-route': 'This route is inherited. Deleting it would restore the inherited value rather than remove the route. Manage its source in the native configuration surface.',
      'models.error.bad-display-name': 'A display name is required',
      'models.error.bad-key': 'The key is too long (max 4096 chars)',
      'models.error.no-models': 'At least one model is required: pick candidates or enter manual model IDs',
      'models.error.credential-rejected': 'The credential write was refused; nothing was created',
      'models.error.create-failed': 'Create failed: {detail}',
      'models.error.draft-gone': 'The create draft expired; start over',
      'models.error.recovery-pending': 'This route is pending manual recovery; automatic writes are blocked: resolve it on the official settings page first, then clear the flag',
      'models.error.nothing-to-resolve': 'Nothing to clear',
      'models.error.bad-models': 'Invalid model data',
      'models.error.migration-required': 'Subagent routing references this model: pick a replacement and retry',
      'models.error.removal-blocked': 'The agent default references this route: change the default on the official settings first',
      'models.error.remove-failed': 'Removal failed: {detail}',
      'models.error.bad-model-id': 'Model id must be 1–256 characters without control characters',
      'models.error.model-detection-required': 'Detect this model first',
      'models.error.model-unverified': 'Model detection did not verify; cannot write',
      'models.error.unknown-option': 'That candidate expired; fetch it again',
      'models.error.unknown-detection': 'That detection expired; re-detect',
      'models.error.duplicate-model': 'This model is already configured on the provider',
      'models.error.builtin-only': 'Fetch online is for custom routes only; built-in routes use the local catalog',
      'models.error.online-custom-only': 'This route is not a built-in channel, so the built-in catalog is unavailable',
      'models.error.probe-protocol-unsupported': 'This protocol does not support listing models online',
      'models.error.unknown': 'Operation failed: {detail}',
      'tabs.providers': 'Providers & Models',
      'tabs.subagentRoute': 'Subagent routing',
      'tabs.features': 'Features',
      'tabs.notifications': 'Notifications',
      'tabs.navOrder': 'Settings Nav',
      'config.shortcuts.title': 'Settings shortcuts',
      'config.shortcuts.hint': 'Choose which shortcuts appear in the settings sidebar. Changes apply immediately in this browser.',
      'features.subagentModelsDock': 'Subagent model status bar',
      'config.navOrder.title': 'Settings Navigation Order & Visibility',
      'config.navOrder.moveUp': 'Move up',
      'config.navOrder.moveDown': 'Move down',
      'config.navOrder.visible': 'Visible',
      'config.navOrder.hidden': 'Hidden',
      'config.navOrder.locked': 'Current panel (locked)',
      'config.navOrder.reset': 'Reset to default',
      'config.navOrder.saved': 'Saved',
      'config.navOrder.save': 'Save order',
      'config.navOrder.empty': 'No registered settings tabs detected',
      'maintenance.empty': 'All maintenance pages are disabled. Enable backup, skills, subagents, or session management under “Configuration → Features”.',
      'config.notificationsDisabled': 'Task notifications are turned off on the Features page; these settings are shown for reference only until re-enabled.',
      'features.group.runtime': 'Runtime and observation',
      'features.group.models': 'Models',
      'features.group.maintenance': 'Maintenance',
      'features.group.interaction': 'Interaction',
      'page.configuration.desc': 'Feature switches, task notifications, alert rules, and settings navigation.',
      'tabs.alert.title': 'Service control alert',
      'tabs.alert.body': 'These areas need attention: {tabs}',
      'tabs.alert.join': ', ',
      'tabs.alert.dot': 'Alert on this tab',
      'permissions.title': 'File permissions',
      'permissions.windows': 'Credential hardening is optional. On shared computers, check who can read credentials. On managed computers, consult your administrator first.',
      'permissions.windowsShow': 'View permissions',
      'permissions.harden': 'Harden credential permissions',
      'permissions.hardening': 'Hardening…',
      'permissions.confirmHarden': 'Confirm hardening',
      'permissions.homeDenied': 'The running account cannot list the DSH data directory.',
      'permissions.credentialDenied': 'The running account was denied read/write access to the credentials file.',
      'permissions.credentialExposed': 'A broad user group can read the credentials file. Other users may see secrets.',
      'permissions.windowsOk': 'No confirmed access denial or broad read grant detected.',
      'permissions.windowsReview': 'Differs from the hardening policy; review if needed',
      'permissions.windowsRoot': 'Write access unconfirmed',
      'permissions.windowsDeep': 'Scanned {scanned} entries in {duration} ms; directory access issues {directories}, broadly readable credentials {files}, unreadable {unreadable}.',
      'permissions.windowsConfirm': 'Only .credentials.yaml under DSH_HOME will change. Disable inheritance and grant full control only to the current account, SYSTEM and Administrators. Ownership and workspaces stay unchanged. Previous ACL (SDDL):',
      'permissions.windowsFailed': 'Could not read all Windows permissions. Check file locks and Windows PowerShell availability, then refresh.',
      'permissions.windowsUser': 'Account SID: {owner}',
      'permissions.windowsHome': 'Directory accessible (Windows ACL)',
      'permissions.description': 'Checks whether the Agent can read, write, and enter DSH_HOME and workspaces. Deep scans skip .git; repair adds only the needed permissions and keeps execute bits.',
      'permissions.target': 'Target owner: {owner}',
      'permissions.repair': 'Repair permissions',
      'permissions.repairing': 'Repairing…',
      'permissions.confirm': 'Confirm repair',
      'permissions.confirmHint': 'Skips .git, restores ownership to the current user, adds Agent read/write access, and keeps existing execute bits.',
      'permissions.confirmOwned': 'Only files and directories owned by the current user receive Agent access. Existing execute bits are preserved. Skips .git and symlinks. Ownership is unchanged; other owners’ files require administrator assistance.',
      'permissions.cancel': 'Cancel',
      'permissions.show': 'Permissions & repair',
      'permissions.hide': 'Collapse',
      'permissions.error': 'Permission operation failed',
      'permissions.summary.ok': '{count} root path(s) passed the check',
      'permissions.summary.warning': '{count} root path(s) need attention',
      'permissions.showDetails': 'Show details',
      'permissions.hideDetails': 'Hide details',
      'permissions.deep': 'Deep check',
      'permissions.deepChecking': 'Scanning…',
      'permissions.deepSummary': 'Scanned {scanned} entries in {duration} ms; different owner or group {owner}, non-editable directories {directories}, non-editable files {files}, unreadable {unreadable}.',
      'backup.title': 'Backup and restore',
      'backup.estimate.action': 'Estimate space',
      'backup.estimate.close': 'Hide estimate',
      'backup.estimate.loading': 'Checking backup contents…',
      'backup.estimate.refresh': 'Recalculate',
      'backup.estimate.failed': 'Estimate unavailable. Check that the host is up to date and try again.',
      'backup.estimate.sessions': 'Session data',
      'backup.estimate.config': 'Global configuration',
      'backup.estimate.profiles': 'Profile manifests and patches',
      'backup.estimate.storages': 'Optional storage configs',
      'backup.estimate.meta': 'Version and source metadata',
      'backup.estimate.files': '{count} file(s)',
      'backup.estimate.total': 'Source: ~{total} · Temporary space needed: ~{required} · Available: {free}',
      'backup.estimate.unknown': 'Unknown',
      'backup.estimate.note': 'Estimated at {time}. Temporary space includes the staging copy and archive. Actual size depends on the snapshot and compression.',
      'backup.estimate.partial': 'Some items or disk statistics could not be checked. Do not assume there is enough space.',
      'backup.estimate.low': 'Available space is below the estimate. Consider freeing space first.',
      'backup.diff.title': 'Restore preview',
      'backup.diff.hint': 'Counts reflect planned writes, even when contents match. Sessions are grouped by top-level entry; configuration and profiles are counted by file.',
      'backup.diff.added': 'Add {count}',
      'backup.diff.replaced': 'Overwrite {count}',
      'backup.diff.removed': 'Remove {count}',
      'backup.diff.kept': 'Keep {count}',
      'backup.diff.preserved': 'Other profiles kept intact: {count}',
      'backup.diff.unknown': 'Could not list other local profiles.',
      'backup.diff.more': '{count} more not shown',
      'backup.create': 'Create backup',
      'backup.creating': 'Creating…',
      'backup.progress.copy': 'Copying session data ({current}/{total})…',
      'backup.progress.archive': 'Packing archive ({current}/{total})…',
      'backup.progress.validate': 'Verifying archive ({current}/{total})…',
      'backup.progress.publish': 'Publishing backup ({current}/{total})…',
      'backup.total': 'Total size: {size}',
      'backup.countOne': '1 backup',
      'backup.countMany': '{count} backups',
      'backup.row.version': 'DSH version at backup time: {version}',
      'skills.close': 'Close',
      'backup.row.running': 'Running DSH: {version}',
      'backup.row.older': 'Older than running version',
      'backup.row.same': 'Same as running version',
      'backup.row.newer': 'Newer than running version',
      'backup.empty': 'Create your first backup or import a .tar.gz file.',
      'backup.delete': 'Delete',
      'backup.confirm': 'Confirm delete',
      'backup.confirmHint': 'Delete this backup? This cannot be undone.',
      'backup.cancel': 'Cancel',
      'backup.error': 'Backup operation failed',
      'backup.export': 'Export',
      'backup.exporting': 'Exporting…',
      'backup.exportError': 'Backup export failed',
      'backup.restore': 'Restore',
      'backup.inspecting': 'Inspecting…',
      'backup.restoreConfirm': 'Confirm restore',
      'backup.restoreHint': 'The integrity check passed. Confirm to apply the plan below; the host will recheck the archive and current targets immediately before committing.',
      'backup.restoreError': 'Backup restore failed',
      'backup.error.restore-files-locked': 'Restore failed: a target file is in use. Quit the desktop app, pause sync clients, or disable real-time antivirus scanning, then retry.',
      'backup.error.restore-mapping-invalid': 'The selected target profile is invalid; choose again.',
      'backup.integrity.ok': 'Integrity check passed',
      'backup.integrity.invalid': 'Archive cannot be restored',
      'backup.integrity.summary': '{entries} entries, {size} expanded; {sessions} session file(s), {config} config file(s), {profiles} profile manifest(s).',
      'backup.integrity.format': 'Archive format {format}',
      'backup.integrity.sourceVersion': 'DSH version at backup time: {version}',
      'backup.format.v1': 'v1 (no Profile patch layer)',
      'backup.format.v2': 'v2 (includes the Profile patch layer)',
      'backup.format.v3': 'v3 (includes optional storage configs)',
      'backup.scope.title': 'Scope (no attachments)',
      'backup.scope.included': 'Includes sessions, global settings, profile manifests and patches, and version details. Backups are kept until deleted.',
      'backup.scope.excluded': 'Excludes separate attachments, credential files, node_modules, the pnpm store, caches and third-party plugin data.',
      'backup.scope.excludedCount': 'Excluded storage entries: {count}.',
      'backup.scope.optionalTitle': 'Also include',
      'backup.scope.workspace': 'Workspace settings',
      'backup.scope.schedule': 'Scheduled tasks',
      'backup.scope.domainVersion': 'v{version}',
      'backup.scope.snapshotHint': 'A backup cannot fully roll back an installation. Before changing major or minor versions, stop writes and snapshot all of DSH_HOME.',
      'backup.plan.storages': 'Replace {count} optional storage config file(s) ({files}); caches and other storage remain untouched',
      'backup.plan.sessions': 'The sessions directory will be replaced in full',
      'backup.plan.config': 'Replace {replace} config file(s), remove {remove}',
      'backup.plan.profiles': 'Replace package.json for {count} profile(s); keep node_modules and all other files',
      'backup.plan.profilePatches': 'Restore cordis.patch.yml (the Profile configuration layer) for {count} profile(s)',
      'backup.plan.profilePatchesAbsent': 'This archive predates the Profile patch layer: it carries no cordis.patch.yml, so your current configuration is left untouched rather than overwritten or removed.',
      'backup.plan.expires': 'Restore plan expires at {time}',
      'backup.plan.mappingHint': 'Restore target profile: the profile content in the archive is written into the local profile you pick (candidates come from profiles that actually exist on this machine).',
      'backup.plan.manifest': 'Also overwrite the plugin manifest',
      'backup.notice.migration-unchecked': 'A configuration file for {detail} exceeds 1 MiB and was not checked. Review legacy agent-loop.agents and the Computer Use bundle manually.',
      'backup.notice.legacy-agents': 'The patch for {detail} may contain legacy agent-loop.agents. DSH 0.3.0-rc.2 will not create those agents. Review which agents you need and recreate them separately after restoring.',
      'backup.notice.cua-selected': 'The old Computer Use bundle is selected for {detail}. Starting with DSH 0.3.0-rc.2, the first load migrates the manifest and patch, keeping Computer Use enabled by default.',
      'backup.notice.cua-dependency': 'The old Computer Use bundle is installed but not selected for {detail}. Starting with DSH 0.3.0-rc.2, the first load removes the old dependency. This does not mean Computer Use is off.',
      'backup.plan.cuaDefault': 'Starting with DSH 0.3.0-rc.3, Computer Use is on by default on macOS and Windows. Review app permissions. To keep it off, check before restoring that the resulting configuration will set ui-cua.enabled to false.',
      'backup.notice.source-platform-differs': 'This backup comes from {detail}, a different system: sessions stay grouped under their original workspace paths, and credentials, attachments and node_modules do not travel with a backup.',
      'backup.notice.target-case-collision': 'The archive contains paths that differ only by case ({detail}); on this system they collapse into one target and may overwrite each other.',
      'backup.notice.target-path-length': 'The longest target path will reach {detail} characters, past the classic Windows limit (260), so writing may fail; enable long-path support or use a shorter workspace path.',
      'backup.notice.target-sessions-unwritable': 'The sessions directory is currently not writable ({detail}): it may be held by another process or lack permissions. Close the holder (desktop app, sync client, real-time antivirus) and retry.',
      'backup.notice.storage-not-included': 'This backup does not cover all active storage domains ({detail} present locally): for a cross-version downgrade, restore a full stop-write consistent snapshot rather than a standard backup alone.',
      'backup.notice.version-downgrade-risk': 'This archive comes from a newer DSH version ({detail}): restoring onto an older host may fail to read newer session or storage schemas. Ensure you hold a full snapshot first.',
      'backup.notice.storage-version-mismatch': 'Storage schema version mismatch or cross-version span detected ({detail}): verify workspaces and schedules after restore, or restore a full snapshot from the same point in time.',
      'backup.manualRestartTitle': 'Restore completed — manual restart required',
      'backup.cleanupPending': 'Restore completed. Old data still takes up disk space until cleanup finishes. Release any file locks or check directory permissions, then refresh this page or restart DSH to retry cleanup.',
      'backup.manualRestartBody': 'The data is restored, but the current process is still running its old state. Press Ctrl+C in the terminal running dsh, then start dsh again.',
      'backup.manualRestartTitleDesktop': 'Restore completed — restart the desktop app',
      'backup.manualRestartBodyDesktop': 'The data is restored, but the current process is still running its old state. Quit the desktop app and open it again.',
      'backup.error.backup-gzip-invalid': 'The archive is not a valid gzip file or is damaged.',
      'backup.error.backup-tar-invalid': 'The tar structure or checksum is invalid.',
      'backup.error.backup-entry-traversal': 'The archive contains an unsafe path traversal.',
      'backup.error.backup-entry-absolute': 'The archive contains an absolute path.',
      'backup.error.backup-entry-link': 'The archive contains a symbolic or hard link.',
      'backup.error.backup-entry-type': 'The archive contains an unsupported special entry.',
       'backup.error.backup-entry-platform': 'The archive contains a filename incompatible with another platform.',
      'backup.error.backup-entry-unexpected': 'The archive contains files outside the backup scope.',
      'backup.error.backup-profile-invalid': 'A profile package.json is invalid.',
      'backup.error.backup-storage-invalid': 'A storage config file (storages/*.json) in the archive is not valid JSON.',
      'backup.error.backup-section-missing': 'The archive is missing a required section.',
      'backup.error.backup-size-limit': 'The archive exceeds a safe size or entry limit.',
      'backup.error.backup-archive-invalid': 'The archive failed its integrity check.',
      'backup.error.backup-archive-incomplete': 'The archive does not match the backup source (a file was not captured completely), so it was not published.',
      'backup.error.backup-name-collision': 'A backup with this name already exists and was not overwritten. Try creating the backup again shortly.',
      'backup.error.backup-publish-link-failed': 'The backup could not be published safely. Check that the backup directory permits hard links and that the file system supports them.',
       'backup.error.backup-source-changed': 'A session is being written; the backup was not completed. Try again shortly.',
       'backup.error.backup-source-unsafe': 'The backup source contains a link or special file, so creation was refused.',
       'backup.error.tar-failed': 'The archive tool failed. Check that tar and gzip are available.',
      'backup.error.active-work': 'Running work was detected; restore is blocked for now.',
      'backup.error.restore-plan-expired': 'The restore plan expired. Inspect the backup again.',
      'backup.error.restore-source-changed': 'The backup changed before confirmation. Inspect it again.',
      'backup.error.restore-target-changed': 'Current data changed before confirmation. Inspect it again.',
      'backup.error.restore-mount-unsupported': 'The backup directory or restore targets involve separate mounts. Atomic replacement requires a single mount.',
      'backup.error.restore-mount-unverified': 'Restore stopped because Linux mount information is unavailable. Check read access to /proc/self/mountinfo.',
      'backup.error.restore-target-unsafe': 'A restore target contains an unsafe link or special file.',
      'backup.import': 'Import backup',
      'backup.importing': 'Importing…',
      'backup.showRecords': 'Show backup records',
      'backup.hideRecords': 'Hide backup records',
      'backup.visual.storageTitle': 'Backup Storage',
      'backup.visual.avgSize': 'Avg {size} / snapshot',
      'backup.visual.emptyHint': 'No snapshots yet',
      'backup.visual.versionsTitle': 'DSH Versions',
      'backup.visual.versionKinds': '{count} version(s)',
      'backup.visual.versionUnrecorded': 'Unrecorded',
      'backup.visual.versionMore': '+{count} more',
      'backup.visual.latestBadge': 'Latest',
      'backup.visual.shareOfTotal': '{pct}% of total',
      'backup.visual.spaceMeter': 'Temp space usage estimate',
      'backup.visual.spaceOk': 'Space OK',
      'backup.visual.spaceLow': 'Low space',
      'backup.visual.breakdownTitle': 'Backup content breakdown',
      'backup.visual.step.copy': 'Copy',
      'backup.visual.step.archive': 'Archive',
      'backup.visual.step.validate': 'Validate',
      'backup.visual.step.publish': 'Publish',
      'backup.visual.preflightEntries': 'Entries',
      'backup.visual.preflightLogical': 'Unpacked',
      'backup.visual.preflightSessions': 'Sessions',
      'backup.visual.preflightConfigProfiles': 'Config / Profiles',
      'version.title': 'Version information',
      'version.current': 'DSH: ',
      'version.plugin': 'dsh-service: ',
      'version.loading': 'Loading…',
      'version.github': 'View {name} releases on GitHub',
      'update.check': 'Check for updates',
      'update.checking': 'Checking…',
      'update.current': 'Up to date',
      'update.available': 'New version: {version}',
      'update.installedPendingRestart': 'Installed {version} — restart to take effect',
      'update.notes.button': 'Changelog',
      'update.notes.viewLatest': 'View {version} release notes',
      'update.notes.versions': 'Choose a version',
      'update.notes.historyLoading': 'Loading versions…',
      'update.notes.historyFailed': 'Other versions are temporarily unavailable.',
      'update.notes.historyUnsupported': 'Version history is unavailable on this host. If you just updated the plugin, restart DSH and refresh the page.',
      'update.notes.hide': 'Hide changelog',
      'update.notes.loading': 'Loading release notes…',
      'update.notes.empty': 'This release has no notes.',
      'update.notes.truncated': '(Very long; showing the first {chars} characters)',
      'update.notes.publishedAt': 'Published {date}',
      'update.notes.version': 'Version {version}',
      'update.notes.prerelease': 'Pre-release',
      'update.notes.chip.currentPlugin': 'Installed version',
      'update.notes.chip.currentDsh': 'Running version',
      'update.notes.chip.available': 'Available update',
      'update.notes.chip.other': 'Older release',
      'update.notes.error.release-not-found': 'The release notes are not published yet (the version reached npm first; the release follows later).',
      'update.notes.retry': 'Retry',
      'update.notes.error.release-unavailable': 'Could not load the release notes. Try again later.',
      'update.unavailable': 'Latest version is temporarily unavailable',
      'update.unpublished': 'No published version is available to check',
      'health.recheck': 'Run again',
      'update.upgrade': 'Upgrade plugin',
      'update.upgrading': 'Upgrading…',
      'update.upgradeError': 'Plugin upgrade failed',
      'update.upgradeErrorDetail': 'Plugin upgrade failed ({detail})',
      'update.upgradeSuccess': 'Upgrade successful, restarting…',
      'update.guardActiveWork': 'Active sessions or background tasks are running; resolve them before upgrading',
      'update.guardLinkInstall': 'Installed via link: (development mode) — cannot one-click upgrade from the registry; update the source checkout and restart',
      'update.guardFileInstall': 'Installed via file: — cannot one-click upgrade from the registry',
      'update.guardNoNewer': 'The registry latest is not higher than the current version; refused a possible downgrade',
      'update.guardNoProfile': 'No profile with this plugin installed was found to target the upgrade at',
      'update.guardAmbiguous': 'Several profiles install this plugin and the loaded copy could not be determined; aborted',
      'update.guardStale': 'The command reported success but the installed version did not change (pnpm safety wait likely blocked it); keeping the current version without restarting',
      'update.guardUnreadable': 'The command succeeded but the installed version could not be confirmed; the restart was cancelled',
      'update.failPnpmMissing': 'pnpm was not found, so the upgrade cannot run; install pnpm first and retry',
      'update.failNetwork': 'A transient network failure occurred while fetching dependencies; please retry shortly',
      'update.failFetchTimeout': 'Download timed out (slow network or large package); please retry later',
      'update.failReleaseAge': 'The new release is blocked by pnpm\'s fresh-release safety wait; one automatic bypass retry also failed',
      'update.failHoist': 'This profile\'s node_modules was created by a different pnpm major; the rebuild retry also failed',
      'update.failAddingToRoot': 'pnpm refused to add at the workspace root (missing -w)',
      'update.failNotWorkspace': '-w was passed but the profile is not a pnpm workspace',
      'update.failIgnoredBuilds': 'Dependency build scripts are blocked by pnpm by default, so the upgrade could not finish',
      'env.kind.docker': 'Docker container',
      'env.kind.container': 'Container (containerd/Kubernetes)',
      'env.kind.systemd': 'systemd service',
      'env.kind.pm2': 'pm2',
      'env.kind.supervisord': 'supervisord',
      'env.kind.kubernetes': 'Kubernetes',
      'env.kind.declared': 'External process manager (declared manually)',
      'update.manualConfirmTitle': 'Confirm before upgrading: manual launch suspected',
      'update.manualConfirm': 'No process manager detected. DSH will not restart automatically after the upgrade.',
      'update.manualProceed': 'Upgrade anyway',
      'update.manualRestartTitle': 'Upgrade finished — manual restart required',
      'update.manualRestartBody': 'The new version is installed, but the current process still runs the old one. Press Ctrl+C in the terminal running dsh (or simply close the window), then start dsh again.',
      'update.manualRestartTitleDesktop': 'Upgrade finished — restart the desktop app',
      'update.manualRestartBodyDesktop': 'The new version is installed, but the current process still runs the old one. Quit the desktop app and open it again.',
      'update.desktopManagedUpgrade': 'DSH Desktop installs its own plugins: update this plugin from the desktop app\'s plugin manager page (the CLI upgrade path is unavailable there).',
      'update.openingDesktopUpdate': 'Opening update…',
      'restart.title': 'Service restart',
      'restart.impact': 'Restart impact',
      'restart.checkTitle': 'Activity check',
      'restart.beforeCheck': 'Check for running work before deciding whether to restart.',
      'restart.idleManual': 'No active work detected. Confirming will disconnect this page.',
      'backup.records': 'Backup records',
      'backup.showAll': 'Show all {count} backups',
      'backup.showFirst': 'Show first 10 only',
      'restart.description': 'Restarts the dsh web process. Running work is interrupted; persisted sessions recover.',
      'restart.button': 'Restart dsh web',
      'restart.sending': 'Sending…',
      'restart.confirm': 'Confirm restart',
      'restart.force': 'Force restart',
      'restart.cancel': 'Cancel',
      'restart.sent': 'Restart request sent.',
      'restart.sentHint': 'The connection will close shortly. The page will reload automatically after recovery.',
      'restart.idleHint': 'No active work was detected. Confirm to disconnect and wait for the service to restart.',
      'restart.manualWarn': 'This looks like a manual terminal launch: once confirmed the process exits and nothing restarts it — you must run dsh again yourself.',
      'restart.sentManualHint': 'Manual start detected — the service will not relaunch itself. Rerun dsh in the original terminal, then refresh.',
      'restart.desktopTitle': 'Restart the desktop app',
      'restart.desktopGuidanceBody': 'DSH Desktop manages this process, so the plugin cannot restart the app automatically. Quitting interrupts running work, so save anything you want to keep first.',
      'restart.desktopGuidanceSteps': 'Quit DSH from the desktop app\'s tray or menu, then open the app again. Installed updates and configuration changes take effect after relaunch.',
      'restart.desktopGuidanceNote': 'This page only provides restart instructions; it does not send a restart request or close the app.',
      'restart.navToggle': 'Show "Restart" entry in settings left nav',
      'restart.navToggleHint': 'When enabled, an entry appears in the settings left navigation',
      'activity.agent': 'Agent',
      'activity.job': 'Background job',
      'activity.terminal': 'Terminal',
      'activity.warning': 'Detected {count} active items; restart interrupts them.',
      'activity.item': '{type}: {label} ({status})',
      'error.update': 'Update check failed',
      'error.activity': 'Could not check active work',
      'error.restart': 'Restart failed',
      'error.instance': 'Restart response is missing the process instance ID',
      'usage.title': 'Model usage',
      'usage.tooltip.date': 'Date: {date}',
      'usage.tooltip.input': 'Input {value} token',
      'usage.tooltip.output': 'Output {value} token',
      'usage.tooltip.cache': 'Cache tokens {value}',
      'usage.tooltip.cacheRead': 'Read {value}',
      'usage.tooltip.cacheWrite': 'Write {value}',
      'usage.dates': '{start} to {end} · {count} days including today',
      'usage.noDates': 'No recorded dates',
      'usage.tooltip.total': 'Total tokens {value}',
      'usage.tooltip.steps': 'Successful model steps {value}',
      'usage.tooltip.hitRate': 'Cache hit rate {value}',
      'usage.tooltip.label.input': 'Input',
      'usage.tooltip.label.output': 'Output',
      'usage.tooltip.label.cache': 'Cache tokens',
      'usage.tooltip.label.cacheRead': 'Read',
      'usage.tooltip.label.cacheWrite': 'Write',
      'usage.tooltip.label.total': 'Total',
      'usage.tooltip.label.steps': 'Successful model steps',
      'usage.tooltip.label.hitRate': 'Cache hit rate',
      'usage.tooltip.unit.token': 'token',
      'usage.tooltip.unit.steps': 'steps',
      'usage.axis': 'token vertical axis',
      'usage.models.more': 'Show {count} more models',
      'usage.models.less': 'Collapse model list',
      'usage.modelScope.today': 'Today',
      'usage.modelScope.week': 'Last 7 days',
      'usage.modelScope.all': 'All time',
      'usage.modelSortHint.today': 'Sorted by tokens used today, largest first',
      'usage.modelSortHint.week': 'Sorted by tokens in the last 7 days, largest first',
      'usage.modelSortHint.all': 'Sorted by all-time tokens, largest first',
      'usage.modelBar.today': '{model}: {total} tokens today',
      'usage.modelBar.week': '{model}: {total} tokens in the last 7 days',
      'usage.modelBar.all': '{model}: {total} tokens in total',
      'usage.refresh': 'Refresh usage',
      'usage.refreshStale': 'Refresh failed — showing the last successful data · Updated {time}',
      'usage.refreshing': 'Refreshing…',
      'usage.empty': 'No usage index yet. Select Refresh usage to build the read-only index.',
      'usage.error': 'Could not read model usage',
      'usage.allProjects': 'All projects',
      'usage.projects.expand': 'Show {count} more projects',
      'usage.projects.collapse': 'Collapse',
      'usage.projects.collapseHint': 'Collapse extra projects',
      'usage.range.tab.7': '7 days',
      'usage.range.tab.14': '14 days',
      'usage.range.tab.30': '30 days',
      'usage.range.tab.all': 'All',
      'usage.range.7': 'Last 7 days',
      'usage.range.14': 'Last 14 days',
      'usage.range.30': 'Last 30 days',
      'usage.range.all': 'All time',
      'usage.chartSummary.7': 'Total usage in the last 7 days: {total} tokens',
      'usage.chartSummary.14': 'Total usage in the last 14 days: {total} tokens',
      'usage.chartSummary.30': 'Total usage in the last 30 days: {total} tokens',
      'usage.chartSummary.all': 'Total usage across the whole index: {total} tokens',
      'usage.barDay': '{day} total {total} tokens',
      'usage.total': 'Total tokens',
      'usage.rank.title': 'Model ranking',
      'usage.rank.identity': 'Model / provider',
      'usage.rank.share': 'Share',
      'usage.rank.steps': 'Steps',
      'usage.rank.rate': 'Hit rate',
      'usage.rank.details': 'Details',
      'usage.steps': 'Successful model steps',
      'usage.stepsValue': '{count} times',
      'usage.showEnglish': 'Switch to English units (K, M, B)',
      'usage.showChinese': 'Switch to Chinese units (千, 万, 亿)',
      'usage.modelLine': '{steps} times · Cache hit {hitRate} · Input {input} token · Output {output} token',
      'usage.input': 'Input token',
      'usage.output': 'Output token',
      'usage.cache': 'Cache token',
      'usage.hitRate': 'Cache hit rate',
      'usage.today': 'Today',
      // Heatmap calendar (bottom of the card): covers every day in the host index; weekday and
      // month names come from Intl, not the dictionary.
      'usage.heatmap.title': 'Daily usage calendar',
      'usage.calendar.active': '{count} active days shown', 'usage.calendar.peak': 'Peak day {date}',
      'usage.heatmap.gridLabel': 'Daily token usage heatmap calendar',
      'usage.heatmap.yearLabel': 'Select year',
      'usage.heatmap.cell': '{date}: {total} tokens · {steps} model steps',
      'usage.heatmap.hourTitle': 'Usage punch card (weekday × hour)',
      'usage.heatmap.hourGridLabel': 'Token usage punch card by weekday and hour',
      'usage.heatmap.hourCell': '{weekday} {hour}:00: {total} tokens · {steps} model steps',
      'usage.heatmap.hourHeader': '{weekday} {hour}:00',
      'usage.heatmap.tokens': 'Token usage',
      'usage.heatmap.steps': 'Model steps',
      'usage.heatmap.scope.day': 'Daily',
      'usage.heatmap.scope.hour': 'Hourly',
      'usage.heatmap.less': 'Less',
      'usage.heatmap.more': 'More',
      'usage.errors.title': 'Model errors',
      'usage.errors.toggle': 'Model errors ({count} types)',
      'usage.errors.recent': 'Last 48 hours',
      'usage.errors.empty': 'No model errors were recorded in the last 48 hours.',
      'usage.toolErrors.title': 'Tool errors',
      'usage.toolErrors.toggle': 'Tool errors ({count} types)',
      'usage.toolErrors.empty': 'No tool errors were recorded in the last 48 hours.',
      'usage.errors.count': '{count} occurrence(s)',
      'usage.errors.projects': '{count} projects',
      'usage.failures.global': 'Global session indexing (not affected by project filter): {successful} sessions indexed successfully, {failed} skipped.',
      'usage.failures.staleHint': 'Totals may include retained cached data from sessions that could not be read again; it may be stale.',
      'usage.failures.show': 'Show skipped session details',
      'usage.failures.hide': 'Hide skipped session details',
      'usage.failures.dismiss': 'Dismiss (shown again if new sessions are skipped)',
      'usage.failures.id': 'Session ID',
      'usage.failures.code': 'Error type',
      'usage.failures.message': 'Reason',
      'usage.failures.stale': 'Retained stale statistics (included in totals)',
      'usage.failures.notStale': 'No cached data, excluded from totals',
      'usage.failures.reason.format-migration-failed': 'Session format migration was refused.',
      'usage.failures.reason.session-read-failed': 'Session could not be opened or read.',
      'usage.failures.reason.session-fold-failed': 'Session events could not be indexed.',
      'notification.title': 'Notifications',
      'notification.description': 'Browser notifications when a root task finishes or approval/choice is needed; subagent completion stays silent.',
      'notification.enable': 'Enable notifications',
      'notification.enabled': 'Notifications enabled',
      'notification.disable': 'Disable notifications',
      'notification.denied': 'Notification permission denied',
      'notification.master': 'Master switch',
      'notification.done': 'Task completion',
      'notification.input': 'Approvals & questions',
      'notification.fallbackTitle': 'Primary and backup models swapped',
      'notification.fallbackBody': 'The task continued successfully on {primary}. {backup} is now the backup for this conversation.',
      'notification.doneTitle': 'Task complete',
      'notification.doneBody': '{title} has finished its turn',
      'notification.inputTitle': 'Your attention needed',
      'notification.inputBody': '{title} — {kind}',
      'notification.kind.approval': 'approval requested',
      'notification.kind.plan-review': 'plan review requested',
      'notification.kind.question': 'answer requested',
      'notification.bellOn': 'Notifications on',
      'notification.bellOff': 'Notifications off',
      'notification.bellShow': 'Show composer bell icon',
      'notification.perm.granted': 'Permission granted',
      'notification.perm.default': 'Permission needed',
      'notification.perm.denied': 'Permission blocked',
      'notification.desc.master': 'Master toggle for all browser desktop notifications',
      'notification.desc.done': 'Alert when a root session finishes (subagents stay silent)',
      'notification.desc.input': 'Alert on pending approvals, plan reviews, or questions',
      'notification.desc.bellShow': 'Show quick notification bell next to the composer',
      'quota.cardTitle': 'Quota lookup',
      'quota.navToggle': 'Show "Quota lookup" entry in settings left nav',
      'quota.navToggleHint': 'When enabled, an entry appears in the settings left navigation',
      'models.navToggle': 'Show "Models" entry in settings left nav',
      'models.navToggleHint': 'When enabled, an entry appears in the settings left navigation',
      'quota.window.rolling': '5h rolling',
      'quota.window.tokens-limit-u3-n5': '5-hour tokens',
      'quota.window.tokens-limit-u6-n1': 'Weekly tokens',
      'quota.window.tokens-limit': 'Token quota',
      'quota.window.time-limit-u5-n1': 'MCP quota',
      'quota.window.time-limit': 'MCP quota',
      'quota.window.credit-limit': 'Credit quota',
      'quota.window.credits': 'Credits used',
      'quota.window.balance': 'Balance',
      'quota.window.weekly': 'This week',
      'quota.window.monthly': 'This month',
      'quota.window.codex-5h': '5-hour',
      'quota.window.codex-day': 'Daily',
      'quota.window.codex-week': 'Weekly',
      'quota.window.codex-month': 'Monthly',
      'quota.window.gemini-5h': '5-hour',
      'quota.window.gemini-week': 'Weekly',
      'quota.window.claude-5h': '5-hour',
      'quota.window.claude-week': 'Weekly',
      'quota.panel.title': 'Quota usage',
      // Reset-card collapse (v1.9.1): both panels show only the nearest card by default.
      'quota.resetCard.more': '{count} more',
      'quota.resetCard.less': 'Collapse',
      'quota.panel.used': 'Used',
      'quota.panel.remaining': 'Remaining',
      'quota.ring.label': 'Quota lookup',
      'mainModelFallback.label': 'Main model quota fallback',
      'mainModelFallback.state.on': 'On',
      'mainModelFallback.state.off': 'Off',
      'mainModelFallback.state.unavailable': 'Unavailable',
      'mainModelFallback.model.choose': 'Choose a backup model',
      'mainModelFallback.model.empty': 'No backup models available',
      'mainModelFallback.model.missing': 'The saved backup is unavailable. Choose another model.',
      'mainModelFallback.model.back': '‹ Back to fallback settings',
      'mainModelFallback.provider.account': 'DeepSeek Account',
      'mainModelFallback.saveError.same-model-route': 'Choose a backup other than the current model.',
      'mainModelFallback.saveError.invalid-model-route': 'That model is unavailable. Choose a different one.',
      'mainModelFallback.saveError.invalid-fallback-state': 'The fallback state is invalid. Try again.',
      'mainModelFallback.saveError.invalid-reasoning-effort': 'That reasoning effort is unavailable. Choose another.',
      'mainModelFallback.saveError.fallback-config-full': 'The fallback settings store is full.',
      'mainModelFallback.saveError.invalid-session': 'Could not identify this conversation. Reopen it and try again.',
      'mainModelFallback.loading': 'Loading conversation settings…',
      'mainModelFallback.loadError': 'Could not load fallback settings.',
      'mainModelFallback.retry': 'Retry',
      'mainModelFallback.unavailable': 'Quota fallback is unavailable for this conversation.',
      'mainModelFallback.saveError': 'Could not save fallback settings: {message}',
      'mainModelFallback.settings.disabled': 'Main model quota fallback is disabled. Re-enable it in Plugin configuration.',
      'mainModelFallback.context.smaller': 'The backup has a smaller context window ({backup} vs. {primary} tokens). Long conversations may need compaction before continuing.',
      'mainModelFallback.context.compactionFailed': 'The last quota fallback could not continue: context compaction failed during the model switch. The primary and backup were not swapped. Check the turn error or choose a model with a larger context window.',
      'mainModelFallback.context.overflow': 'The last quota fallback could not continue: the conversation exceeded the backup model’s context window. The primary and backup were not swapped. Consider a model with a larger context window.',
      'mainModelFallback.global.enable': 'Enable fallback for all conversations',
      'mainModelFallback.global.description': 'Switches once only when the main model reports exhausted quota. With global fallback off, you can still choose a backup model and enable fallback in individual conversations.',
      'mainModelFallback.global.changeHint': 'Saving global changes resets conversations to the global backup model. Each conversation’s enable and pause settings stay unchanged.',
      'mainModelFallback.global.model': 'Global backup model',
      'mainModelFallback.global.effort': 'Global reasoning effort',
      'mainModelFallback.global.closePicker': 'Close model list',
      'mainModelFallback.global.unavailable': 'Global fallback settings are unavailable. Make sure the host has loaded the latest plugin.',
      'mainModelFallback.session.pause': 'Disable automatic fallback for this conversation only',
      'mainModelFallback.session.paused': 'Automatic fallback is off for this conversation. Global settings and other conversations are unchanged.',
      'mainModelFallback.enable.label': 'Enable quota fallback for this conversation',
      'mainModelFallback.enable.description': 'Switches once only when the main model reports exhausted quota.',
      'mainModelFallback.enable.hint.selectModel': 'Select a backup model to enable the switch.',
      'mainModelFallback.enable.hint.sameAsCurrent': 'The current main model cannot be the backup. Choose another one.',
      'mainModelFallback.model.label': 'Backup model',
      'mainModelFallback.model.description': 'Selecting a backup does not switch the current model.',
      'mainModelFallback.model.loading': 'Loading models…',
      'mainModelFallback.model.unavailable': 'Model catalog unavailable',
      'mainModelFallback.model.error': 'Could not load models',
      'mainModelFallback.search.placeholder': 'Search models…',
      'mainModelFallback.search.clear': 'Clear search',
      'mainModelFallback.search.empty': 'No matching models.',
      'mainModelFallback.effort.label': 'Reasoning effort',
      'mainModelFallback.effort.default': 'Model default',
      'mainModelFallback.effort.defaultWith': 'Model default ({name})',
      'mainModelFallback.effort.description': 'Follow the model default unless set explicitly; changing the backup model restores the default.',
      'mainModelFallback.effort.unsupported': 'This model has no reasoning effort settings.',
      'quota.gauge.baseline': 'Baseline full',
      'quota.gauge.calibrate': 'Set current as full',
      'quota.gauge.calibrateTip': 'Set current balance {amount} as the 100% baseline',
      'quota.gauge.ratio': '{percent}% remaining',
      'quota.filter.showAll': 'Show all quotas ({count})',
      'quota.filter.currentOnly': 'Current model only',
      'quota.updated': 'Updated {time}',
      'quota.refreshing': 'Refreshing…',
      'quota.empty': 'No data yet',
      'quota.resetIn': 'Resets in {time}',
      'quota.resetImminent': 'Resets soon',
      'quota.window.stale': 'cached',
      'quota.window.staleTip': "Live query failed for this account; showing CPA's last cached snapshot (not realtime)",
      'quota.family.gemini': 'Gemini',
      'quota.family.claude': 'Claude',
      'quota.family.codex': 'Codex',
      'quota.family.other': 'Other',
      'quota.realmCap.edit': 'Set daily volume',
      'quota.realmCap.unit': 'M tokens',
      'quota.realmCap.save': 'Save',
      'quota.realmCap.reset': 'Reset to default',
      'quota.realmCap.invalid': 'Enter a daily cap greater than 0 (M tokens)',
      'quota.realmCap.hint': 'Denominator of the realm gauge: reaching the cap shows 100%; the real figure stays visible when exceeded.',
      'quota.resetCard.title': 'Reset card',
      // Attribution title of the ring-panel reset section (CPA only): these cards all belong
      // to codex accounts; without the label they read as Gemini's reset cards.
      'quota.resetCard.codexTitle': 'Codex reset cards',
      'quota.resetCard.expires': 'expires {date}',
      'quota.resetCard.expired': 'expired',
      'quota.resetCard.edit': 'Add reset card',
      'quota.advanced': 'Configuration',
      'quota.card.queryEnabled': 'Enable quota checks',
      'quota.card.pause': 'Pause quota checks', 'quota.card.resume': 'Resume quota checks',
      'quota.card.paused': 'Quota checks are paused and previous results are hidden. Resume to refresh them.',
      'quota.card.closeConfig': 'Close configuration',
      'quota.card.actions': 'Quota card actions',
      'quota.card.delete': 'Delete',
      'quota.card.deleteTitle': 'Delete quota card: {name}',
      'quota.card.deleteBody': 'This removes the card from the quota list and stops quota checks. The model provider, credentials, and reset records are retained. You can add the card again through manual setup.',
      'quota.resetCard.dateLabel': 'Expiry date',
      'quota.resetCard.timeLabel': 'Expiry time (optional; defaults to end of day)',
      'quota.resetCard.channel': 'Provider: {name}',
      'quota.resetCard.accountLabel': 'Codex account',
      'quota.resetCard.pickAccount': 'Choose an account',
      'quota.resetCard.manualAccount': 'Enter an account manually…',
      'quota.resetCard.accountTooLong': 'Account names cannot exceed 128 characters.',
      'quota.resetCard.limit': 'The reset card limit has been reached. Remove an unneeded record before adding another.',
      'quota.resetCard.expiryInPast': 'That expiry has already passed. Choose a future date or time.',
      'quota.resetCard.saving': 'Saving…',
      'quota.resetCard.nameLabel': 'Name (optional)',
      'quota.resetCard.add': 'Add',
      'quota.resetCard.cancel': 'Cancel',
      'quota.resetCard.remove': 'Remove',
      'quota.retryAt': 'Retry allowed after {time}',
      'quota.manualOnly': 'Auto-retry paused — retry manually',
      'quota.refresh': 'Refresh',
      'quota.refresh.manual': 'Retry connection',
      'quota.refresh.cooldown': 'Too many attempts — try again after {time}',
      'quota.refresh.failed': 'Refresh failed',
      'quota.reorder': 'Customize cards',
      'quota.order.title': 'Customize quota cards',
      'quota.order.hint': 'Click provider chips above to show or hide; drag anywhere on a card to reorder live, use header buttons to switch 1/2-column width or position, or focus a handle and use arrow keys.',
      'quota.order.allHidden': 'All adapted cards are hidden; click a provider chip or Reset defaults under “Customize cards” to show them again.',
      'quota.card.span2AutoTitle': 'Set to 2-column width (auto-fills full row when alone on a row)',
      'quota.usageLink': 'Open the official usage page',
      'quota.adapt': 'Adapt',
      'quota.kind.opencode-go': 'OpenCode Go',
      'quota.kind.zai-coding-cn': 'Zhipu GLM Coding Plan',
      'quota.kind.openrouter': 'OpenRouter',
      'quota.kind.kimi': 'Kimi / Moonshot',
      'quota.kind.siliconflow': 'SiliconFlow',
      'quota.kind.cliproxy': 'CLIProxyAPI accounts',
      'quota.kind.deepseek': 'DeepSeek Platform',
      'quota.kind.stepfun': 'StepFun Balance',
      'quota.kind.stepfun-step-plan': 'StepFun Step Plan',
      'quota.kind.xiaomi-token-plan-cn': 'Xiaomi MiMo Token Plan',
      'quota.kind.command-goat': 'Command Code account quota',
      'quota.kind.poe': 'Poe points',
      'quota.kind.clinepass': 'ClinePass plan quota',
      'quota.kind.vercel-ai-gateway': 'Vercel AI Gateway balance',
      'quota.window.points': 'Remaining points',
      'quota.window.total_token': 'Plan total quota',
      'quota.window.compensation_total_token': 'Compensation credits',
      'quota.window.plan-name': 'Subscription plan',
      'quota.window.credit-pool': 'Monthly credit pool',
      'quota.window.topup-credit': 'Top-up credit',
      'quota.window.five-hour': '5-hour quota',
      'quota.window.period-spend': 'Spent this period',
      'quota.window.usage-window': 'Window',
      'quota.window.requests': 'Requests',
      'quota.window.errors': 'Errors',
      'quota.window.prompt-tokens': 'Input tokens',
      'quota.window.completion-tokens': 'Output tokens',
      'quota.window.total-tokens': 'Total tokens',
      'quota.window.usage-credits': 'Credits consumed',
      'quota.window.avg-latency': 'Average latency',
      'quota.window.cache-hit-rate': 'Cache hit rate',
      'quota.window.realm-usage': 'Realm usage',
      'quota.window.realm-daily-tokens': 'Daily volume',
      'quota.window.account-usage': 'Account usage',
      'quota.window.limit-models': 'Limited models',
      'quota.window.rate-limits': 'Rate limits',
      'quota.window.account-cooling': 'Account throttled',
      'quota.part.requests': 'requests',
      'quota.part.tokens': 'tokens',
      'quota.part.credits': 'credits',
      'quota.part.credit-balance': 'credits left',
      'quota.part.reset-at': 'resets',
      'quota.part.reason': 'reason',
      'quota.error.no-subscription': 'No active quota subscription on this account',
      'quota.error.credential-rejected': 'Credential rejected by upstream; enter it again (for console types, copy the browser session again)',
      'quota.credential.editCookie': 'Set console cookie (web session)',
      'quota.credential.editToken': 'Set console token (Oasis-Token, browser session)',
      'quota.kindAuto': 'Auto-detected',
      'quota.noAdapted': 'No adapted providers yet — adapt manually below',
      'quota.followAuto': 'Follow auto-detect',
      'quota.addAdapt': 'Manual adapt:',
      'quota.addPickProvider': 'Pick provider',
      'quota.addPickKind': 'Pick type',
      'quota.saveFailed': 'Save failed: {error}',
      'quota.unknownProvider': 'Unknown provider',
      'quota.error.credential-missing': 'Credential missing (set the API key in DSH credentials)',
      'quota.error.no-base-url': 'This provider has no baseURL configured',
      'quota.error.credentials-unavailable': 'Credential service unavailable',
      'quota.error.http-status': 'Upstream returned an error status',
      'quota.error.network': 'Network error',
      'quota.error.network-transient': 'Unstable network (auto-retried)',
      'quota.error.timeout': 'Request timed out',
      'quota.error.bad-payload': 'Unexpected response format',
      'quota.error.mgmt-disabled': 'CLIProxyAPI management API disabled (remote-management secret-key is empty or allow-remote-management is off)',
      'quota.error.mgmt-banned': 'Temporarily banned by CLIProxyAPI (fail2ban after repeated auth failures; wait or change the egress IP)',
      'quota.error.host-not-pinned': 'baseURL differs from the domain recorded when adapting; save the adapter again',
      'quota.error.upstream-status': 'Upstream official API returned an error status',
      'quota.error.upstream-error': 'Upstream service error (quota API failed; retrying automatically)',
      'quota.credential.edit': 'Set API credential',
      'quota.credential.editExisting': 'Edit credential (configured)',
      'quota.credential.editManagement': 'Set management key (web login key)',
      'quota.credential.nameLabel': 'Credential name',
      'quota.credential.valueLabel': 'Secret value',
      'quota.credential.save': 'Save',
      'quota.credential.primary': 'primary (one alias is enough)',
      'quota.credential.clear': 'Clear stored',
      'quota.credential.clearConfirm': 'Click again to clear',
      'quota.credential.configured': 'configured',
      'quota.credential.notConfigured': 'not set',
      'quota.credential.saveFailed': 'Failed to save credential: {error}',
      'quota.credential.unknown-hint': 'Unknown credential name',
      'quota.credential.invalid-value': 'Secret value must not be empty',
      'quota.credential.credentials-unavailable': 'Credential service unavailable',
      'quota.error.unknown': 'Unknown error',
      'quota.unadapted': 'Not adapted: pick a provider kind below first',
      'quota.unit.day': '{count} d',
      'quota.unit.hour': '{count} h',
      'quota.unit.minute': '{count} min',
      'quota.window.granted-balance': 'Granted balance (unexpired)',
      'quota.peak.nowIdle': 'Off-peak now · half price',
      'quota.peak.rules': 'Pricing schedule',
      'quota.peak.nowPeak': 'Peak now · standard price',
      'quota.peak.untilIdle': 'Half price from {time} (in {dur})',
      'quota.peak.untilPeak': 'Peak pricing from {time} (in {dur})',
      'quota.peak.tag.peak': 'Peak',
      'quota.peak.tag.idle': 'Off-peak',
      'quota.peak.caption': 'Off-peak price is half the peak price. Peak hours (GMT+8): Mon–Fri 09:00–12:00 and 14:00–18:00, excluding Chinese public holidays. All other times — including all day on weekends and Chinese public holidays — are off-peak.',
      'quota.peak.caption.degraded': 'The {year} Chinese public holiday schedule is not yet included; this year is estimated as "Mon–Fri 09:00–12:00 and 14:00–18:00", so holidays may still show as peak. Updating the plugin picks up the current year\'s schedule automatically.',
      'quota.peak.caption.zai': 'Off-peak calls deduct 50% of the base credits. Peak hours: Mon–Fri 14:00–18:00 (UTC+8). All other times are off-peak, including all day Saturday and Sunday.',
      // ── Official right-Sidebar file editing (v1.6) ──────────────────────
      'features.fileEditor': 'Right-Sidebar file editing',
      'features.modelProviderIcons': 'Model provider icons',
      'features.sidebarPanel': 'Sidebar ops panel',
      'features.summaryEnabled': '{enabled} / {total} features enabled',
      'features.desc.modelUsage': 'Track token usage, cost, and errors by project',
      'features.desc.quotaLookup': 'Monitor provider quota windows and balances',
      'features.desc.modelCatalog': 'Manage providers, models, and smart fill',
      'features.desc.subagentRoute': 'Route subagents with fallback chains',
      'features.desc.mainModelFallback': 'Switch to fallback model on quota limits',
      'features.desc.healthDiagnostics': 'Check runtime health, dependencies, and permissions',
      'features.desc.sessionManager': 'Browse, search, archive, and clean sessions',
      'features.desc.skillManager': 'Toggle local skills and generate AI notes',
      'features.desc.backupMaintenance': 'Create, export, and restore DSH snapshots',
      'features.desc.spaceCleanup': 'Scan and clean caches and workspace storage',
      'features.desc.gitActivity': 'Track daily local Git branch commit activity in the overview',
      'features.desc.taskNotifications': 'Desktop alerts on completion or approvals',
      'features.desc.mobileAdaptation': 'Optimize touch layout and gestures on mobile',
      'features.desc.modelProviderIcons': 'Show provider icons in composer and menus',
      'features.desc.fileEditor': 'Preview and edit workspace files in right pane',
      'features.desc.sidebarPanel': 'Open a standalone ops panel from the sidebar',
      'features.desc.healthz': 'Expose read-only /healthz probe for monitors',
      'editor.viewer': 'Edit',
      'editor.loading': 'Reading file…',
      'editor.preview': 'Preview',
      'editor.save': 'Save',
      'editor.saving': 'Saving…',
      'editor.saved': 'Saved',
      'editor.unsaved': 'Unsaved',
      'editor.reload': 'Reload',
      'editor.undo': 'Undo save',
      'editor.keyHint': 'Ctrl/Cmd + S to save',
      'editor.conflict.title': 'The file changed on disk; save rejected',
      'editor.conflict.body': 'Another change (an Agent or another window) overwrote this file after it was opened. Reload discards your edits; overwrite writes the current editor content to disk.',
      'editor.conflict.reload': 'Reload (discard edits)',
      'editor.conflict.overwrite': 'Overwrite with mine',
      'editor.confirm.previewTitle': 'Back to preview',
      'editor.confirm.previewBody': 'You have unsaved changes; going back to the preview discards them.',
      'editor.confirm.saveBack': 'Save & back',
      'editor.confirm.discardBack': 'Discard & back',
      'editor.confirm.reloadTitle': 'Reload',
      'editor.confirm.reloadBody': 'You have unsaved changes; reloading discards them and reads the current disk content.',
      'editor.confirm.reloadGo': 'Discard & reload',
      'editor.confirm.undoTitle': 'Undo save',
      'editor.confirm.undoBody': 'This restores the file to its content before the last save; unsaved changes are discarded as well.',
      'editor.confirm.cancel': 'Keep editing',
      'editor.undoConflict.title': 'Cannot undo automatically',
      'editor.undoConflict.body': 'The file changed on disk again after your save, so the previous content cannot be restored automatically; reload to see the current content.',
      'editor.undoConflict.dismiss': 'Dismiss',
      'editor.readonlyHint': 'Read-only',
      'editor.retry': 'Retry',
      'editor.error.file-not-found': 'The file does not exist (it may have been moved or deleted).',
      'editor.error.not-regular-file': 'This is not a regular file and cannot be edited.',
      'editor.error.too-large': 'The file exceeds {limit}; the right-Sidebar editor is read-only. Use another viewer.',
      'editor.error.binary-file': 'This is not a UTF-8 text file, so the right-Sidebar editor cannot edit it.',
      'editor.error.session-not-live': 'This session is not active right now, so it cannot be edited (switch to another viewer to read it).',
      'editor.error.file-forbidden': 'The sandbox policy of this session does not allow writing this file.',
      'editor.error.unavailable': 'The host file service is unavailable, so editing is not possible right now.',
      'editor.error.invalid-address': 'The file address is not recognized, so it cannot be edited.',
      'editor.error.file-stale': 'The file changed on disk; reload before saving again.',
      'editor.error.file-failed': 'Read or write failed. Please retry.',
      'editor.error.feature-disabled': '“Right-Sidebar file editing” is turned off in the plugin configuration.',
      'editor.error.internal': 'The operation failed. Please retry.',
    }
    // END shared locale keys

    // 设置页导航自定义图标：settings.section 协议没有 icon 字段，外壳 navIcon(id) 只认
    // models/agent-presets/plugins 三个官方 id，其余一律兜底齿轮。手法学 DSH-better-sidebar：
    // 运行时在设置弹窗 nav 里按本地化文案全文匹配自己的行、打自有 data 属性（不猜 DOM 位置，
    // 切语言靠 characterData 观察自动重挂），CSS 再藏齿轮、mask SVG 画自家图标。
    // disposer 断 observer 并摘光自家标记，随 Fiber 销毁。残余脆弱点：依赖外壳 dialog>nav>button
    // 结构；与其他条目同文案会误标（本插件三个文案足够独特）。
    const NAV_ICON_SVG_OPEN = '%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2724%27 height=%2724%27 viewBox=%270 0 24 24%27 fill=%27none%27 stroke=%27black%27 stroke-width=%272%27 stroke-linecap=%27round%27 stroke-linejoin=%27round%27%3E'
    const NAV_ICON_SVG_CLOSE = '%3C/svg%3E'
    const navIconMask = (body) => '-webkit-mask:url("data:image/svg+xml,' + NAV_ICON_SVG_OPEN + body + NAV_ICON_SVG_CLOSE + '") center/contain no-repeat;mask:url("data:image/svg+xml,' + NAV_ICON_SVG_OPEN + body + NAV_ICON_SVG_CLOSE + '") center/contain no-repeat'
    // 线性图标单一事实源（v0.31 用户点名：顶部标签胶囊复用既有 SVG）：每枚 = [tag, attrs]
    // 元素清单，两处消费——① 顶栏胶囊内联 React SVG；② 左列导航 mask 的 data URI 序列化。
    // 换图标只改这一处，两处永远同步。风格统一 lucide：24 viewBox、stroke 2、圆角线帽。
    // 02H-5 使用独立的 36 单位画布，两个半形绕中心旋转对称。
    const SERVICE_MARK_PATH = 'M30 10.5 18 3.6 5.5 10.8V15L16.5 19.7 M20 21.2 25.5 23.6 18 28 6 21.1'
    const SVG_ICONS = {
      service: [['path', { d: SERVICE_MARK_PATH }], ['path', { d: SERVICE_MARK_PATH, transform: 'rotate(180 18 18)' }]],
      // 概览 = 仪表盘四宫格
      overview: [['rect', { x: '3', y: '3', width: '7', height: '9', rx: '1' }], ['rect', { x: '14', y: '3', width: '7', height: '5', rx: '1' }], ['rect', { x: '14', y: '12', width: '7', height: '9', rx: '1' }], ['rect', { x: '3', y: '16', width: '7', height: '5', rx: '1' }]],
      // 模型配置 = 堆叠层（lucide layers）
      models: [['path', { d: 'm12 2 10 5-10 5-10-5Z' }], ['path', { d: 'm2 17 10 5 10-5' }], ['path', { d: 'm2 12 10 5 10-5' }]],
      // 通知 = 铃铛（取 BellIcon 铃体三笔，不带对钩/斜线变体）
      notify: [['path', { d: 'M10.268 21a2 2 0 0 0 3.464 0' }], ['path', { d: 'M16.8607 4.4824A6 6 0 0 0 6 8C6 12.499 4.589 13.956 3.262 15.326' }], ['path', { d: 'M3.262 15.326A1 1 0 0 0 4 17H20A1 1 0 0 0 20.74 15.327C20.209 14.779 19.665 14.218 19.203 13.454' }]],
      // 健康诊断 = 盾牌 + 对钩
      health: [['path', { d: 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z' }], ['path', { d: 'm9 12 2 2 4-4' }]],
      // 模型统计 = 坐标轴 + 三根柱
      usage: [['path', { d: 'M3 3v16a2 2 0 0 0 2 2h16' }], ['path', { d: 'M18 17V9' }], ['path', { d: 'M13 17V5' }], ['path', { d: 'M8 17v-3' }]],
      // 额度查询 = 仪表弧 + 指针
      quota: [['path', { d: 'm12 14 4-4' }], ['path', { d: 'M3.34 19a10 10 0 1 1 17.32 0' }]],
      // 备份维护 = 归档箱
      backup: [['rect', { x: '2', y: '3', width: '20', height: '5', rx: '1' }], ['path', { d: 'M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8' }], ['path', { d: 'M10 12h4' }]],
      // 技能 = 书本轮廓
      skills: [['path', { d: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20' }], ['path', { d: 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z' }]],
      // 子代理 = 机器人头
      subagent: [['path', { d: 'M12 8V4H8' }], ['rect', { width: '16', height: '12', x: '4', y: '8', rx: '2' }], ['path', { d: 'M2 14h2' }], ['path', { d: 'M20 14h2' }], ['path', { d: 'M15 13v2' }], ['path', { d: 'M9 13v2' }]],
      // 会话管理 = 对话气泡 + 对钩（查/导出/归档的管理语义）
      sessions: [['path', { d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' }], ['path', { d: 'm9 10 2 2 4-4' }]],
      // 重启 = 电源符号
      restart: [['path', { d: 'M12 2v10' }], ['path', { d: 'M18.4 6.6a9 9 0 1 1-12.77.04' }]],
      // 维护 = 扳手（v0.39 六页导航新 id）
      maintenance: [['path', { d: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z' }]],
      // 配置 = settings-2 双滑杆组
      configuration: [['path', { d: 'M20 7h-9' }], ['path', { d: 'M14 17H5' }], ['circle', { cx: '17', cy: '17', r: '3' }], ['circle', { cx: '7', cy: '7', r: '3' }]],
      // 主模型限额回退 = 分流回退（git-branch）
      fallback: [['line', { x1: '6', y1: '3', x2: '6', y2: '15' }], ['circle', { cx: '18', cy: '6', r: '3' }], ['circle', { cx: '6', cy: '18', r: '3' }], ['path', { d: 'M18 9a9 9 0 0 1-9 9' }]],
      // 空间清理 = 磁盘驱动器（hard-drive）
      cleanup: [['line', { x1: '22', y1: '12', x2: '2', y2: '12' }], ['path', { d: 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z' }], ['line', { x1: '6', y1: '16', x2: '6.01', y2: '16' }], ['line', { x1: '10', y1: '16', x2: '10.01', y2: '16' }]],
      // 功能开关 = 拨动开关（toggle-right）
      features: [['rect', { x: '2', y: '6', width: '20', height: '12', rx: '6' }], ['circle', { cx: '16', cy: '12', r: '2.5' }]],
      // 告警规则 = 警示三角（triangle-alert）
      alerts: [['path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z' }], ['path', { d: 'M12 9v4' }], ['path', { d: 'M12 17h.01' }]],
      // 设置栏标签 = 左侧栏面板（panel-left）
      navOrder: [['rect', { x: '3', y: '3', width: '18', height: '18', rx: '2' }], ['path', { d: 'M9 3v18' }]],
      // 版本信息 = 标签（tag）
      tag: [['path', { d: 'M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z' }], ['circle', { cx: '7.5', cy: '7.5', r: '.5', fill: 'currentColor' }]],
      // 系统资源 = 实时脉搏折线（activity）
      activity: [['path', { d: 'M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2' }]],
      // 用量走势 = 趋势折线（trending-up）
      trend: [['polyline', { points: '22 7 13.5 15.5 8.5 10.5 2 17' }], ['polyline', { points: '16 7 22 7 22 13' }]],
      // 仓库提交活跃度 = 提交节点（git-commit-horizontal）
      gitCommit: [['circle', { cx: '12', cy: '12', r: '3' }], ['line', { x1: '3', y1: '12', x2: '9', y2: '12' }], ['line', { x1: '15', y1: '12', x2: '21', y2: '12' }]],
      // 常用操作 = 快捷闪电（zap）
      zap: [['path', { d: 'M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z' }]],
    }
    // 左列 mask 的 data URI 体序列化：`<tag attr='val'/>` → %3Ctag%20attr=%27val%27/%3E。
    // 输出 byte 级等于历史上手写的常量（属性分隔用原始空格），外观零漂移。
    const iconMaskBody = (icon) => icon.map(([tag, attrs]) =>
      '%3C' + tag + Object.entries(attrs).map(([k, v]) => ` ${k}=%27${v}%27`).join('') + '/%3E').join('')
    // 旧设置栏的遮罩外壳固定为 24×24，缩放路径组而非更改其他图标的坐标系。
    const NAV_ICON_BODY_SERVICE = '%3Cg transform=%27scale(0.66666667)%27 stroke-width=%272.25%27 stroke-linecap=%27butt%27 stroke-linejoin=%27miter%27%3E' + iconMaskBody(SVG_ICONS.service) + '%3C/g%3E'
    const NAV_ICON_BODY_QUOTA = iconMaskBody(SVG_ICONS.quota)
    const NAV_ICON_BODY_MODELS = iconMaskBody(SVG_ICONS.models)
    const NAV_ICON_BODY_RESTART = iconMaskBody(SVG_ICONS.restart)
    // 会话管理 = 对话气泡 + 对钩（lucide message-circle check，16px 下可读）
    const NAV_ICON_BODY_SESSIONS = iconMaskBody(SVG_ICONS.sessions)
    // 设置页导航图标（官方槽，0.2.2-alpha.3+）：`settings.section.icon` 的注册 id 必须
    // 等于对应 `settings.section` 的 id，owner props 为 {size, active}；未注册时外壳回落
    // 默认齿轮。老宿主没有该槽，注册不会渲染任何东西，行上仍走 CSS 回退方案
    // （apply.js 的 navIconStyleRules，按行上的 data-dshsvc-official-icon 开关）。
    const SETTINGS_NAV_ICONS = [
      ['dsh-service', 'service'],
      ['dsh-service-quota', 'quota'],
      ['dsh-service-models', 'models'],
      ['dsh-service-restart', 'restart'],
      ['dsh-service-sessions', 'sessions'],
    ]
    function serviceMark(size, props = {}) {
      return React.createElement('svg', {
        xmlns: 'http://www.w3.org/2000/svg', viewBox: '0 0 36 36', width: size, height: size,
        fill: 'none', stroke: 'currentColor', strokeWidth: 2.25, strokeLinecap: 'butt', strokeLinejoin: 'miter',
        'aria-hidden': 'true', focusable: 'false', ...props,
      }, SVG_ICONS.service.map(([tag, attrs], key) => React.createElement(tag, { ...attrs, key })))
    }
    /** 官方图标组件：与顶栏胶囊共用同一份 SVG 数据源，换图标只改 SVG_ICONS。 */
    function createSettingsNavIcon(name) {
      return function SettingsNavIcon(props) {
        const elements = SVG_ICONS[name]
        if (!Array.isArray(elements)) return null
        const size = props !== null && props !== undefined && Number.isFinite(props.size) ? props.size : 16
        if (name === 'service') return serviceMark(size, { 'data-dshsvc-official-icon': name, style: { display: 'block' } })
        return React.createElement('svg', {
          viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
          strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': 'true', 'data-dshsvc-official-icon': name,
          style: { display: 'block' },
        }, elements.map(([tag, attrs], index) => React.createElement(tag, Object.assign({ key: index }, attrs))))
      }
    }
    /** 注册官方导航图标（传入调用方 ctx）；返回 disposer。槽不存在的老宿主上回调不会生效。 */
    function registerSettingsNavIcons(clientCtx) {
      if (clientCtx === null || clientCtx === undefined || clientCtx.slots === undefined || typeof clientCtx.slots.inject !== 'function') return () => {}
      const disposers = []
      for (const [id, icon] of SETTINGS_NAV_ICONS) {
        try {
          disposers.push(clientCtx.slots.inject('settings.section.icon', () => clientCtx.slots.register({
            name: 'settings.section.icon',
            id,
          }, createSettingsNavIcon(icon))))
        } catch (_) {}
      }
      return () => { for (const dispose of disposers) { try { dispose() } catch (_) {} } }
    }

    /** 顶栏胶囊的内联 SVG 图标：跟随 currentColor，尺寸 13px，随文字基线居中。 */
    function TabIcon({ name }) {
      const elements = SVG_ICONS[name]
      if (elements === undefined) return null
      return React.createElement('svg', {
        viewBox: '0 0 24 24', width: 13, height: 13, fill: 'none', stroke: 'currentColor',
        strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
        style: { flexShrink: 0, display: 'block' },
      }, elements.map(([tag, attrs], index) => React.createElement(tag, Object.assign({ key: index }, attrs))))
    }
    let syncNavDom = () => {}

    function markSettingsNavRows(rows) {
      if (typeof document === 'undefined' || !document.body) return () => {}
      let disposed = false
      let frame = null
      let nav = null
      let navObserver = null
      const scheduleSync = () => {
        if (disposed || frame !== null) return
        if (typeof requestAnimationFrame !== 'function') {
          sync()
          return
        }
        frame = requestAnimationFrame(() => {
          frame = null
          sync()
        })
      }
      const sync = () => {
        if (disposed) return
        // 设置页导航解析：优先官方设置面板标记（alpha.2 起即有）。0.2.2-alpha.3 起
        // 侧栏抽屉也是 role="dialog"，且在文档序上先于设置面板——通用选择器会命中
        // 抽屉的 nav（hHd-Xa_panelList），把标记打到错误节点、设置页行反而露出齿轮。
        // 老宿主无 drawer dialog 语义时两条路径等价。
        const resolveNav = () => {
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
        const nextNav = resolveNav()
        if (nextNav !== nav) {
          if (navObserver !== null) navObserver.disconnect()
          navObserver = null
          nav = nextNav
          // 语言切换可能原地改 text node，所以 characterData 只保留在小范围 nav 子树；
          // body 级观察器只负责发现 dialog/nav 的挂载和卸载，不再被聊天流式 token 唤醒。
          if (nav !== null) {
            navObserver = new MutationObserver(scheduleSync)
            navObserver.observe(nav, { childList: true, subtree: true, characterData: true })
          }
        }
        if (nav === null) return
        const buttons = typeof nav.querySelectorAll === 'function'
          ? nav.querySelectorAll('button')
          : document.querySelectorAll('[role="dialog"] nav button')
        for (const button of buttons) {
          const text = (button.textContent || '').trim()
          for (const row of rows) {
            const label = String(row.label() || '').trim()
            if (label && text === label) button.setAttribute(row.attr, '')
            else button.removeAttribute(row.attr)
          }
          // 官方图标已由我们注册并渲染（包裹层里存在带标记的 svg）时打开关：CSS 据此
          // 保留官方图标、不再藏包裹层/画 mask。老宿主没有该 svg，开关恒缺席 ⇒ 走回退。
          try {
            const official = typeof button.querySelector === 'function'
              ? button.querySelector('svg[data-dshsvc-official-icon]')
              : null
            if (official !== null && official !== undefined && typeof button.setAttribute === 'function') {
              button.setAttribute('data-dshsvc-official-icon', '')
            } else if (typeof button.removeAttribute === 'function') {
              button.removeAttribute('data-dshsvc-official-icon')
            }
          } catch (_) {}
        }
        syncNavDom()
      }
      sync()
      const bodyObserver = new MutationObserver(scheduleSync)
      bodyObserver.observe(document.body, { childList: true, subtree: true })
      return () => {
        disposed = true
        bodyObserver.disconnect()
        if (navObserver !== null) navObserver.disconnect()
        navObserver = null
        nav = null
        if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
        frame = null
        for (const row of rows) {
          for (const el of document.querySelectorAll('[' + row.attr + ']')) {
            el.removeAttribute(row.attr)
            el.removeAttribute('data-dshsvc-official-icon')
          }
        }
      }
    }

    // 设置服务不在这里：0.1.7-alpha.1 移除了 settingsScope、0.1.6 及更早没有 configForms，
    // 静态声明任一方都会在另一版本上阻断整个客户端激活。改为运行时能力探测
    // （createFeatureSettings -> configForms / settingsScope / 内存兜底）。
    // 0.4.0-alpha.2 将 timer 改名为 std:timer，静态依赖任一键都会挡住另一代宿主。
    const inject = ['slots', 'connection', 'locale', 'sessions']

    // ── 子代理行纯逻辑（模块级便于单测）──────────────────────────────────
    /** 按 provider/model/effort 聚合记录为展示条目（保持首个出现的顺序，同名路由计数）。 */
    function aggregateSubagentRoutes(records) {
      if (!Array.isArray(records)) return []
      const entries = []
      const index = new Map()
      for (const record of records) {
        if (record === null || typeof record !== 'object') continue
        const provider = typeof record.provider === 'string' && record.provider !== '' ? record.provider : undefined
        const model = typeof record.model === 'string' && record.model !== '' ? record.model : undefined
        if (provider === undefined || model === undefined) continue
        const effort = typeof record.reasoningEffort === 'string' && record.reasoningEffort !== '' ? record.reasoningEffort : undefined
        const key = provider + '\u0000' + model + '\u0000' + (effort ?? '')
        let entry = index.get(key)
        if (entry === undefined) {
          entry = { provider, model, ...(effort !== undefined ? { reasoningEffort: effort } : {}), count: 0 }
          index.set(key, entry)
          entries.push(entry)
        }
        entry.count += 1
      }
      return entries
    }

    /** 条目 → 一行文本：`provider/model (effort)`，计数>1 才带 ` ×n`，条目间 ` · `。 */
    function subagentRouteListText(entries) {
      return (Array.isArray(entries) ? entries : []).map((entry) => {
        if (entry === null || typeof entry !== 'object') return ''
        const provider = typeof entry.provider === 'string' ? entry.provider : ''
        const model = typeof entry.model === 'string' ? entry.model : ''
        const effort = typeof entry.reasoningEffort === 'string' && entry.reasoningEffort !== '' ? entry.reasoningEffort : undefined
        const count = Number.isFinite(entry.count) && entry.count > 1 ? ` ×${entry.count}` : ''
        return `${provider}/${model}${effort !== undefined ? ` (${effort})` : ''}${count}`
      }).filter((part) => part !== '').join(' · ')
    }

    function normalizeRpcResult(result) {
      if (!result || result.ok !== false || typeof result.error !== 'object' || result.error === null) return result
      const detail = typeof result.error.details?.detail === 'string' ? result.error.details.detail : result.detail
      const message = typeof result.error.message === 'string' ? result.error.message : result.error.code
      return { ...result, error: message || 'unknown', ...(detail !== undefined ? { detail } : {}) }
    }
