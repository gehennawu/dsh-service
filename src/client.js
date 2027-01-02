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
    // 静态常量与纯解析函数放在工厂作用域，既让 exports 能直接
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
    // 官方 ModelSelect 的二级列表按 provider 分组，分组标题由 MenuGroup 渲染，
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
    // primitive）。
    // **必须限定在模型菜单根之内**：MenuGroup 是官方通用 primitive，插件管理页、输入触发器
    // 等多处菜单都在用它，全局裸查会把厂家图标画到无关菜单的分组标题上。菜单根由触发钮的
    // `aria-controls` 指向的 portal 节点（官方 MenuSurface id）定位——该链路是 ARIA 语义，
    // 与类名哈希无关。
    const MENU_GROUP_TITLE_SELECTOR = '[data-menu-group-heading]'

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

    const docOrNull = () => {
      try { return typeof document === 'undefined' || document === null ? null : document } catch (_) { return null }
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

    // INLINE_SHARED_LOCALE_KEYS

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
      // 常用入口 = 快捷闪电（zap）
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

    // 设置服务不在这里：configForms 是可选服务（引导竞态/精简环境可能缺席），
    // 静态声明会在缺席时阻断整个客户端激活。改为运行时能力探测
    // （createFeatureSettings -> configForms / 内存兜底）。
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
