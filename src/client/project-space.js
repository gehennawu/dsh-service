// 项目空间分析（只读）。分片与 space-cleanup.js 共用客户端工厂作用域，不直接访问宿主或文件系统。
const PROJECT_SPACE_I18N = {
  zh: {
    'project.subtitle': '查看项目目录的容量与文件分布。只读统计，不修改或删除文件。',
    'project.choose': '选择文件夹', 'project.change': '更换文件夹', 'project.again': '重新分析',
    'project.cancel': '取消分析', 'project.cancelling': '正在取消…', 'project.prepare': '正在准备分析…',
    'project.progress': '正在分析 {name}', 'project.scanning': '正在扫描目录…',
    'project.cancelHint': '分析在后台继续执行，取消会停止扫描。',
    'project.cancelled': '已取消分析，未生成报告。',
    'project.failed': '分析失败，请重试或选择其他文件夹。',
    'project.statusFailed': '暂时无法获取分析进度。', 'project.retryProgress': '重试获取进度',
    'project.pickTitle': '选择分析目录', 'project.pickHint': '选择 DSH 所在服务器或容器内可访问的文件夹。',
    'project.root': '根目录', 'project.loadingFolders': '正在读取文件夹…',
    'project.emptyFolders': '此目录没有子文件夹', 'project.partial': '部分目录无法读取，结果可能不完整。',
    'project.selectHere': '分析当前文件夹', 'project.selectFolderHint': '请先进入一个文件夹，再开始分析。',
    'project.close': '关闭', 'project.foldersFailed': '无法读取文件夹列表。',
    'project.noReport': '尚未分析。点击「选择文件夹」开始。',
    'project.total': '总占用', 'project.allocated': '实际分配', 'project.files': '文件', 'project.dirs': '文件夹',
    'project.skipped': '已跳过', 'project.seconds': '用时 {seconds} 秒',
    'project.eligible': '可清理', 'project.diskFree': '磁盘剩余',
    'project.treeTrimmedIncomplete': '目录树仅展示主要文件夹；部分目录未统计，结果可能不完整。',
    'project.rootFiles': '根目录文件', 'project.categoryFolders': '主要一级目录', 'project.categoryNoFolders': '暂无目录明细。',
    'project.categoryFiles': '{count} 个文件',
    'project.local': '本层文件及未展开部分',
    'project.partialReport': '部分目录未统计，总占用可能偏低。',
    'project.categories': '空间分布', 'project.categoriesHint': '点击分类查看主要一级目录。',
    'project.more': '展开其余 {count} 项', 'project.less': '收起',
    'project.tree': '空间占用方块图',
    'project.ranking': '文件夹排行', 'project.rankingHint': '点击文件夹下钻查看。',
    'project.emptyFolder': '没有可统计的子项', 'project.other': '其他',
    'project.category.deps': '项目依赖', 'project.category.source': '项目源码',
    'project.category.git': '版本管理', 'project.category.build': '构建产物',
    'project.category.cache': '开发缓存', 'project.category.backup': '历史备份',
    'project.category.temp': '临时文件', 'project.category.data': '数据文件',
    'project.category.plugins': '插件安装文件', 'project.category.store': '插件安装缓存',
    'project.category.sessions': '会话数据', 'project.category.backups': '系统备份',
    'project.category.attachments': '附件文件', 'project.category.pluginData': '第三方插件数据',
    'project.category.logs': '日志文件',
    'project.category.other': '其他',
    'project.error.start': '无法开始分析，请重试。', 'project.error.folders': '无法读取文件夹。',
    'project.error.status': '无法获取分析进度。', 'project.error.cancel': '无法取消分析，请稍后再试。',
    'project.error.project-busy': '已有项目扫描正在运行，请稍后再试。', 'project.error.busy': '已有项目扫描正在运行，请稍后再试。',
    'project.error.timeout': '扫描超时，未生成报告。', 'project.error.scan-timeout': '扫描超时，未生成报告。',
    'project.error.limit': '已达到扫描资源限制，未生成报告。', 'project.error.scan-limit': '已达到扫描资源限制，未生成报告。',
    'project.error.incomplete': '扫描未完成，未生成报告。', 'project.error.scan-incomplete': '扫描未完成，未生成报告。',
    'project.error.failed': '分析失败，请重试或选择其他文件夹。',
    'project.error.generic': '操作失败，请重试。',
  },
  en: {
    'project.subtitle': 'Inspect the size and file distribution of a project folder. Read-only; nothing is changed or deleted.',
    'project.choose': 'Choose folder', 'project.change': 'Change folder', 'project.again': 'Analyze again',
    'project.cancel': 'Cancel analysis', 'project.cancelling': 'Cancelling…', 'project.prepare': 'Preparing analysis…',
    'project.progress': 'Analyzing {name}', 'project.scanning': 'Scanning folders…',
    'project.cancelHint': 'The scan continues in the background; cancelling stops it.',
    'project.cancelled': 'Analysis cancelled. No report was generated.',
    'project.failed': 'Analysis failed. Try again or choose another folder.',
    'project.statusFailed': 'Progress is temporarily unavailable.', 'project.retryProgress': 'Retry progress',
    'project.pickTitle': 'Choose a folder', 'project.pickHint': 'Choose a folder available on the DSH server or container.',
    'project.root': 'Root', 'project.loadingFolders': 'Reading folders…',
    'project.emptyFolders': 'No subfolders here', 'project.partial': 'Some folders could not be read; results may be incomplete.',
    'project.selectHere': 'Analyze this folder', 'project.selectFolderHint': 'Open a folder before starting analysis.',
    'project.close': 'Close', 'project.foldersFailed': 'Could not read the folder list.',
    'project.noReport': 'No analysis yet. Choose a folder to start.',
    'project.total': 'Total', 'project.allocated': 'Allocated', 'project.files': 'Files', 'project.dirs': 'Folders',
    'project.skipped': 'Skipped', 'project.seconds': 'Took {seconds}s',
    'project.eligible': 'Cleanable', 'project.diskFree': 'Disk free',
    'project.treeTrimmedIncomplete': 'The directory map is abbreviated and some folders were skipped; totals may be lower.',
    'project.rootFiles': 'Files in root', 'project.categoryFolders': 'Top-level folders in this category', 'project.categoryNoFolders': 'No folder breakdown available.',
    'project.categoryFiles': '{count} files',
    'project.local': 'Direct files and omitted folders',
    'project.partialReport': 'Some folders were skipped; total size may be lower.',
    'project.categories': 'Space by category', 'project.categoriesHint': 'Click a category to inspect its top folders.',
    'project.more': 'Show {count} more', 'project.less': 'Show less',
    'project.tree': 'Space treemap',
    'project.ranking': 'Folder ranking', 'project.rankingHint': 'Click a folder to drill down.',
    'project.emptyFolder': 'No measurable items here', 'project.other': 'Other',
    'project.category.deps': 'Dependencies', 'project.category.source': 'Source code',
    'project.category.git': 'Version control', 'project.category.build': 'Build output',
    'project.category.cache': 'Dev cache', 'project.category.backup': 'Backups',
    'project.category.temp': 'Temporary', 'project.category.data': 'Data',
    'project.category.plugins': 'Installed plugin files', 'project.category.store': 'Plugin download cache',
    'project.category.sessions': 'Session data', 'project.category.backups': 'System backups',
    'project.category.attachments': 'Attachments', 'project.category.pluginData': 'Third-party plugin data',
    'project.category.logs': 'Log files',
    'project.category.other': 'Other',
    'project.error.start': 'Could not start analysis. Try again.', 'project.error.folders': 'Could not read folders.',
    'project.error.status': 'Could not fetch analysis progress.', 'project.error.cancel': 'Could not cancel analysis. Try again.',
    'project.error.project-busy': 'Another project scan is running. Try again later.', 'project.error.busy': 'Another project scan is running. Try again later.',
    'project.error.timeout': 'Scan timed out. No report was generated.', 'project.error.scan-timeout': 'Scan timed out. No report was generated.',
    'project.error.limit': 'Scan resource limit reached. No report was generated.', 'project.error.scan-limit': 'Scan resource limit reached. No report was generated.',
    'project.error.incomplete': 'Scan did not finish. No report was generated.', 'project.error.scan-incomplete': 'Scan did not finish. No report was generated.',
    'project.error.failed': 'Analysis failed. Try again or choose another folder.',
    'project.error.generic': 'The operation failed. Try again.',
  },
}

function createProjectSpace({ serviceTimer, rpcCall, useTranslation, ctx }) {
  const h = React.createElement
  const { useState, useEffect, useRef } = React
  const CATEGORY_COLORS = {
    deps: '#4f8cff', source: '#22a884', git: '#9b7bf5', build: '#f3a83b',
    cache: '#26b8c9', backup: '#d886bd', temp: '#e6c84f', data: '#ee6b6e', other: '#8b98a8',
    plugins: '#4f8cff', store: '#26b8c9', sessions: '#22a884', backups: '#9b7bf5',
    attachments: '#f3a83b', pluginData: '#d886bd', logs: '#b07a57',
  }
  const PALETTE = ['#4f8cff', '#22a884', '#9b7bf5', '#f3a83b', '#26b8c9', '#d886bd', '#e6c84f', '#ee6b6e', '#8b98a8']
  const formatSize = (value) => {
    let bytes = Math.max(0, Number(value) || 0)
    if (bytes < 1024) return Math.round(bytes) + ' B'
    const units = ['KB', 'MB', 'GB', 'TB']
    let unit = -1
    do { bytes /= 1024; unit++ } while (bytes >= 1024 && unit < units.length - 1)
    return (Math.round(bytes * 10) / 10).toFixed(bytes >= 100 ? 0 : 1) + ' ' + units[unit]
  }
  const hasNumber = (value) => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value))
  const formatMaybeSize = (value) => hasNumber(value) ? formatSize(value) : '—'
  const formatCount = (value) => {
    const number = Math.max(0, Math.trunc(Number(value) || 0))
    return String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  }
  const percentLabel = (bytes, total) => {
    const value = Number(bytes) || 0
    const denominator = Number(total) || 0
    if (value <= 0 || denominator <= 0) return '0%'
    const percent = (value / denominator) * 100
    return percent < 1 ? '<1%' : Math.round(percent) + '%'
  }
  const childrenOf = (node) => Array.isArray(node?.children) ? node.children.filter((child) => child && typeof child.name === 'string') : []
  const sortByBytes = (rows) => [...rows].sort((a, b) => (Number(b.bytes) || 0) - (Number(a.bytes) || 0))
  const nodeAt = (root, path) => {
    let node = root
    for (const name of path) {
      node = childrenOf(node).find((child) => child.name === name)
      if (!node) return root
    }
    return node || root
  }
  // 矩形树图只布局当前层，按容量递归对半分，避免为整个目录树生成大量节点。
  const layout = (items, width = 1000, height = 320) => {
    const rects = []
    const visit = (rows, x, y, w, hgt) => {
      if (!rows.length) return
      if (rows.length === 1) { rects.push({ ...rows[0], x, y, w, h: hgt }); return }
      const total = rows.reduce((sum, row) => sum + row.bytes, 0) || 1
      let split = 0, acc = 0
      while (split < rows.length - 1 && acc + rows[split].bytes < total / 2) { acc += rows[split].bytes; split++ }
      split = Math.max(1, Math.min(rows.length - 1, split + (acc + rows[split].bytes >= total / 2 ? 0 : 1)))
      const head = rows.slice(0, split), tail = rows.slice(split)
      const ratio = Math.max(0.001, Math.min(0.999, head.reduce((sum, row) => sum + row.bytes, 0) / total))
      if (w >= hgt) {
        visit(head, x, y, w * ratio, hgt)
        visit(tail, x + w * ratio, y, w * (1 - ratio), hgt)
      } else {
        visit(head, x, y, w, hgt * ratio)
        visit(tail, x, y + hgt * ratio, w, hgt * (1 - ratio))
      }
    }
    visit(items, 0, 0, width, height)
    return rects
  }

  // 共用渲染 Hook：ProjectSpace 直接调用，StorageReport 作为组件入口。两者都保持稳定 Hook 顺序。
  function useStorageReportView({ report, system = false, rightPanel = null, overviewCards = null, actionSlot = null, middleSlot = null, extraDetails = null, viewStateRef = null }) {
    const t = useTranslation()
    const savedState = viewStateRef?.current && viewStateRef.current.tree === report?.tree ? viewStateRef.current : null
    const [path, setPath] = useState(() => savedState?.path ?? [])
    const [rankExpanded, setRankExpanded] = useState(() => savedState?.rankExpanded ?? false)
    const [selectedCategory, setSelectedCategory] = useState(() => savedState?.selectedCategory ?? null)
    const lastTree = useRef(report?.tree)
    const treeSectionRef = useRef(null)
    useEffect(() => {
      if (lastTree.current === report?.tree) return
      lastTree.current = report?.tree
      setPath([])
      setRankExpanded(false)
      setSelectedCategory(null)
    }, [report?.tree, system])
    if (viewStateRef) {
      viewStateRef.current = { tree: report?.tree, path, rankExpanded, selectedCategory }
    }
    if (!report) return null

    const surface = svcSurfaceStyle()
    const hint = { color: 'var(--dsh-svc-text-muted)', fontSize: '12px', lineHeight: 1.5, margin: '4px 0 0', overflowWrap: 'anywhere' }
    const sectionTitle = { fontSize: '16px', fontWeight: 650, margin: '0 0 2px', color: 'var(--dsh-svc-text)' }
    const categoryText = (name) => {
      const key = 'project.category.' + name
      const text = t(key)
      return text === key ? t('project.category.other') : text
    }
    const chooseCategory = (name) => setSelectedCategory((previous) => previous === name ? null : name)

    const totalBytes = Math.max(0, Number(report.bytes) || 0)
    const categories = sortByBytes((report.categories || []).filter((entry) => entry && typeof entry.name === 'string' && (Number(entry.bytes) || 0) > 0))
    const categoryTotal = categories.reduce((sum, entry) => sum + (Number(entry.bytes) || 0), 0)
    const selectedEntry = categories.find((entry) => entry.name === selectedCategory) || null
    const CIRCUMFERENCE = 2 * Math.PI * 42
    let offset = 0
    const donut = categories.length === 0 ? h('p', { style: hint }, t('project.emptyFolder')) : h('div', { 'data-testid': 'project-donut', style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '24px', flexWrap: 'wrap', minHeight: '196px', flex: '1 1 auto', marginTop: '8px' } },
      h('div', { style: { position: 'relative', width: '184px', height: '184px', flex: '0 0 auto' } },
        h('svg', { viewBox: '0 0 120 120', width: 184, height: 184, role: 'img', 'aria-label': t('project.categories'), 'data-testid': 'project-donut-svg' },
          h('circle', { cx: 60, cy: 60, r: 42, fill: 'none', stroke: 'var(--dsh-svc-border)', strokeWidth: 16 }),
          categories.map((entry) => {
            const length = CIRCUMFERENCE * ((Number(entry.bytes) || 0) / (categoryTotal || 1))
            const color = CATEGORY_COLORS[entry.name] || CATEGORY_COLORS.other
            const active = selectedCategory === entry.name
            const dimmed = selectedCategory !== null && !active
            const segment = h('circle', { key: entry.name, 'data-testid': 'project-donut-segment-' + entry.name, cx: 60, cy: 60, r: 42, fill: 'none', stroke: color, strokeWidth: active ? 19 : 16, strokeDasharray: `${Math.max(0, length)} ${Math.max(0, CIRCUMFERENCE - length)}`, strokeDashoffset: -offset, transform: 'rotate(-90 60 60)', style: { cursor: 'pointer', opacity: dimmed ? 0.42 : 1, transition: 'opacity 140ms ease, stroke-width 140ms ease' }, onClick: () => chooseCategory(entry.name) }, h('title', null, categoryText(entry.name) + ': ' + formatSize(entry.bytes)))
            offset += length
            return segment
          })),
        h('div', { style: { position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', textAlign: 'center', pointerEvents: 'none', padding: '0 14px' } },
          h('strong', { style: { fontSize: '17px', lineHeight: 1.2, fontVariantNumeric: 'tabular-nums', maxWidth: '100%' } }, formatSize(totalBytes)), h('span', { style: { ...hint, margin: 0 } }, t('project.total')))),
      h('div', { style: { display: 'grid', gap: '5px', flex: '1 1 240px', minWidth: 0, maxWidth: rightPanel ? '380px' : '480px' } }, categories.map((entry) => {
        const color = CATEGORY_COLORS[entry.name] || CATEGORY_COLORS.other
        const active = selectedCategory === entry.name
        return h('button', { key: entry.name, type: 'button', 'data-testid': 'project-category-' + entry.name, 'aria-pressed': active, onClick: () => chooseCategory(entry.name), style: { display: 'grid', gridTemplateColumns: '10px minmax(0,1fr) auto auto', gap: '8px', alignItems: 'center', minWidth: 0, width: '100%', padding: '6px 8px', border: '1px solid ' + (active ? color : 'transparent'), borderRadius: '8px', background: active ? color + '18' : 'transparent', color: 'inherit', cursor: 'pointer', textAlign: 'left', fontSize: '12px' } },
          h('span', { 'aria-hidden': true, style: { width: '10px', height: '10px', borderRadius: '3px', background: color } }),
          h('span', { style: { overflowWrap: 'anywhere', fontWeight: active ? 650 : 450 } }, categoryText(entry.name)),
          h('span', { style: { fontWeight: 600, fontVariantNumeric: 'tabular-nums' } }, formatSize(entry.bytes)),
          h('span', { style: { color: 'var(--dsh-svc-text-muted)', fontVariantNumeric: 'tabular-nums', minWidth: '38px', textAlign: 'right' } }, percentLabel(entry.bytes, categoryTotal)))
      })))
    const selectedFolders = selectedEntry && Array.isArray(selectedEntry.folders)
      ? sortByBytes(selectedEntry.folders.filter((folder) => folder && typeof folder.name === 'string' && (Number(folder.bytes) || 0) > 0)).slice(0, 10)
      : []
    const selectedColor = selectedEntry ? (CATEGORY_COLORS[selectedEntry.name] || CATEGORY_COLORS.other) : 'var(--dsh-svc-brand)'
    const maxFolderBytes = selectedFolders.reduce((max, folder) => Math.max(max, Number(folder.bytes) || 0), 0)
    const rootChildrenByName = new Map(childrenOf(report.tree).map((child) => [child.name, child]))
    const selectedDetail = !selectedEntry ? null : h('div', { 'data-testid': 'project-category-detail', style: { marginTop: '12px', paddingTop: '10px', borderTop: '1px solid var(--dsh-svc-border)', minWidth: 0 } },
      h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '6px' } },
        h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
          h('span', { 'aria-hidden': true, style: { width: '10px', height: '10px', borderRadius: '50%', background: selectedColor, flex: '0 0 auto' } }),
          h('strong', { style: { fontSize: '13px', overflowWrap: 'anywhere' } }, categoryText(selectedEntry.name)),
          h('span', { style: { ...hint, margin: 0, fontVariantNumeric: 'tabular-nums' } }, formatSize(selectedEntry.bytes), ' · ', percentLabel(selectedEntry.bytes, categoryTotal), ' · ', t('project.categoryFiles', { count: formatCount(selectedEntry.files) }))),
        h('button', { type: 'button', onClick: () => setSelectedCategory(null), style: { border: 0, background: 'transparent', color: 'var(--dsh-svc-brand)', cursor: 'pointer', padding: '2px 4px', fontSize: '12px' } }, t('project.less'))),
      selectedFolders.length === 0 ? h('p', { style: hint }, t('project.categoryNoFolders')) : h('div', null,
        h('div', { style: { ...hint, margin: '0 0 6px' } }, t('project.categoryFolders')),
        selectedFolders.map((folder, index) => {
          const root = folder.name === ''
          const key = (root ? 'root' : folder.name) + '-' + index
          const widthPct = maxFolderBytes > 0 ? Math.max(2, Math.min(100, ((Number(folder.bytes) || 0) / maxFolderBytes) * 100)) : 0
          const treeNode = !root ? rootChildrenByName.get(folder.name) : null
          const canDrill = Boolean(treeNode && childrenOf(treeNode).length > 0)
          const rowInner = h('div', { style: { width: '100%', minWidth: 0 } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontSize: '12px', marginBottom: '5px', overflowWrap: 'anywhere' } },
              h('strong', { style: { minWidth: 0, overflowWrap: 'anywhere', textAlign: 'left', display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                root ? t('project.rootFiles') : folder.name,
                canDrill ? h('span', { 'aria-hidden': true, style: { color: 'var(--dsh-svc-brand)', fontSize: '11px' } }, '▸') : null),
              h('span', { style: { flex: '0 0 auto', fontVariantNumeric: 'tabular-nums', color: 'var(--dsh-svc-text-muted)' } }, formatSize(folder.bytes), ' · ', percentLabel(folder.bytes, selectedEntry.bytes))),
            h('div', { 'aria-hidden': true, style: { display: 'flex', height: '6px', overflow: 'hidden', borderRadius: '6px', background: 'var(--dsh-svc-border)' } },
              h('span', { style: { width: widthPct + '%', background: selectedColor, borderRadius: '6px' } })))
          return canDrill
            ? h('button', { key, type: 'button', className: 'dshsvc-cleanup-drill', 'data-testid': 'project-category-folder-' + folder.name, onClick: () => { setPath([folder.name]); setRankExpanded(false); treeSectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }) }, style: { width: '100%', padding: '8px 4px', border: 0, borderTop: '1px solid var(--dsh-svc-border)', background: 'transparent', color: 'inherit', cursor: 'pointer', textAlign: 'left' } }, rowInner)
            : h('div', { key, 'data-testid': 'project-category-folder-' + (root ? 'root' : folder.name), style: { padding: '8px 4px', borderTop: '1px solid var(--dsh-svc-border)' } }, rowInner)
        })))

    const pathCrumbs = h('div', { style: { display: 'flex', alignItems: 'center', gap: '3px', flexWrap: 'wrap', fontSize: '12px', marginBottom: '8px' } },
      h('button', { type: 'button', 'data-testid': 'project-crumb-root', onClick: () => { setPath([]); setRankExpanded(false) }, style: { border: 0, background: 'transparent', color: 'var(--dsh-svc-brand)', cursor: 'pointer', padding: '2px 4px' } }, t('project.root')),
      path.map((name, index) => h('span', { key: name + index, style: { display: 'inline-flex', alignItems: 'center', gap: '3px' } }, '/',
        index === path.length - 1 ? h('strong', { style: { overflowWrap: 'anywhere' } }, name) :
          h('button', { type: 'button', onClick: () => { setPath(path.slice(0, index + 1)); setRankExpanded(false) }, style: { border: 0, background: 'transparent', color: 'var(--dsh-svc-brand)', cursor: 'pointer', padding: '2px 4px', overflowWrap: 'anywhere', textAlign: 'left' } }, name))))

    const current = nodeAt(report.tree || { name: report.name, bytes: report.bytes, children: [] }, path)
    const currentChildren = sortByBytes(childrenOf(current).filter((child) => (Number(child.bytes) || 0) > 0))
    const treemapRows = currentChildren.slice(0, 15).map((child) => ({ name: child.name, bytes: Number(child.bytes) || 0, node: child }))
    const localBytes = (current?.bytes ?? 0) - currentChildren.reduce((sum, child) => sum + (Number(child.bytes) || 0), 0)
    if (localBytes > 0) treemapRows.push({ name: t('project.local'), bytes: localBytes, node: null })
    const rest = currentChildren.slice(15)
    if (rest.length) treemapRows.push({ name: t('project.other'), bytes: rest.reduce((sum, child) => sum + (Number(child.bytes) || 0), 0), node: null, synthetic: true, count: rest.length })
    const rects = layout(sortByBytes(treemapRows))
    // 顶层目录按占用最大的已知分类着色；相同大小按类别名决胜，避免排序改变颜色。
    const dominant = new Map()
    for (const category of categories) {
      for (const folder of Array.isArray(category.folders) ? category.folders : []) {
        if (!folder?.name || !(folder.bytes > 0)) continue
        const prev = dominant.get(folder.name)
        const bytes = Number(folder.bytes)
        if (!prev || bytes > prev.bytes || (bytes === prev.bytes && category.name < prev.name)) {
          dominant.set(folder.name, { bytes, name: category.name })
        }
      }
    }
    const folderColor = name => {
      const category = dominant.get(path[0] || name)
      if (category && CATEGORY_COLORS[category.name]) return CATEGORY_COLORS[category.name]
      let hash = 0
      for (const char of [...path, name].join('/')) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
      return PALETTE[hash % PALETTE.length]
    }
    const treemap = !rects.length ? h('p', { style: hint }, t('project.emptyFolder')) : h('div', { 'data-testid': 'project-treemap', style: { position: 'relative', boxSizing: 'border-box', width: '100%', height: 'clamp(250px, 32vw, 380px)', background: 'var(--dsh-svc-card-bg)', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--dsh-svc-border)' } },
      rects.map((rect, index) => {
        const color = rect.node ? folderColor(rect.name) : CATEGORY_COLORS.other
        const label = rect.name + ' · ' + formatSize(rect.bytes)
        const showText = rect.w > 135 && rect.h > 60
        const canDrill = Boolean(rect.node && childrenOf(rect.node).length > 0)
        const style = {
          position: 'absolute', boxSizing: 'border-box', margin: 0, minWidth: 0, minHeight: 0,
          left: (rect.x / 1000 * 100) + '%', top: (rect.y / 320 * 100) + '%',
          width: (rect.w / 1000 * 100) + '%', height: (rect.h / 320 * 100) + '%',
          padding: showText ? '6px 8px' : 0, border: 0, borderRadius: '5px',
          background: color + '6b', boxShadow: 'inset 0 0 0 1px var(--dsh-svc-card-bg), inset 0 0 0 2px ' + color + 'cc',
          color: 'var(--dsh-svc-text)', overflow: 'hidden',
          display: 'flex', flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'flex-start',
          textAlign: 'left', fontSize: '11.5px', lineHeight: 1.35, cursor: canDrill ? 'pointer' : 'default',
        }
        const content = showText ? h('span', { style: { display: 'grid', gap: '2px', minWidth: 0, maxWidth: '100%' } },
          h('span', { style: { fontWeight: 650, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, rect.name, canDrill ? ' ▸' : ''),
          h('span', { style: { opacity: 0.88, fontWeight: 500, fontVariantNumeric: 'tabular-nums' } }, formatSize(rect.bytes))) : null
        return canDrill
          ? h('button', { key: rect.name + index, type: 'button', title: label, 'aria-label': label, 'data-testid': 'project-treemap-item-' + rect.name, onClick: () => { setPath([...path, rect.name]); setRankExpanded(false) }, style }, content)
          : h('div', { key: rect.name + index, title: label, 'aria-label': label, 'data-testid': 'project-treemap-item-' + rect.name, style }, content)
      }))
    const rankingRows = currentChildren.slice(0, rankExpanded ? currentChildren.length : 12)
    const ranking = currentChildren.length === 0 ? h('p', { style: hint }, t('project.emptyFolder')) : h('div', { 'data-testid': 'project-ranking-grid', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,320px),1fr))', gap: '8px 20px' } },
      rankingRows.map((child) => {
        const drillable = childrenOf(child).length > 0
        const percent = Math.max(1, Math.min(100, ((Number(child.bytes) || 0) / ((Number(current.bytes) || 0) || 1)) * 100))
        const barColor = folderColor(child.name)
        const inner = h('span', { style: { display: 'grid', gap: '4px', width: '100%', minWidth: 0 } },
          h('span', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '12px' } },
            h('span', { style: { display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px', minWidth: 0, textAlign: 'left' } },
              h('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, child.name),
              drillable ? h('span', { 'aria-hidden': true, style: { color: 'var(--dsh-svc-brand)', fontSize: '11px' } }, '▸') : null),
            h('span', { style: { flex: '0 0 auto', fontVariantNumeric: 'tabular-nums', color: 'var(--dsh-svc-text-muted)' } }, formatSize(child.bytes))),
          h('span', { 'aria-hidden': true, style: { display: 'block', height: '4px', background: 'var(--dsh-svc-border)', borderRadius: '2px', overflow: 'hidden' } },
            h('span', { style: { display: 'block', width: percent + '%', height: '100%', background: barColor, borderRadius: '2px' } })))
        const row = drillable
          ? h('button', { key: child.name, type: 'button', className: 'dshsvc-cleanup-drill', 'data-testid': 'project-rank-' + child.name, onClick: () => { setPath([...path, child.name]); setRankExpanded(false) }, style: { width: '100%', padding: '4px 4px', border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', textAlign: 'left' } }, inner)
          : h('div', { key: child.name, 'data-testid': 'project-rank-' + child.name, style: { padding: '4px 4px', width: '100%', minWidth: 0 } }, inner)
        return row
      }),
      currentChildren.length > 12 ? h('button', { type: 'button', 'data-testid': 'project-rank-toggle', onClick: () => setRankExpanded((value) => !value), style: { border: 0, background: 'transparent', color: 'var(--dsh-svc-brand)', cursor: 'pointer', padding: '4px 0', fontSize: '12px', textAlign: 'left' } }, rankExpanded ? t('project.less') : t('project.more', { count: currentChildren.length - 12 })) : null)

    const treeTrimmed = report.treeTrimmed === true
    const incomplete = typeof report.incomplete === 'boolean' ? report.incomplete : report.partial === true
    const directoryBlock = h('section', { ref: treeSectionRef, 'data-testid': 'project-tree-section', style: { ...surface, minWidth: 0, padding: '16px' } },
      h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: '18px' } },
        h('div', { style: { minWidth: 0 } },
          h('div', { style: sectionTitle }, t('project.tree')),
          treeTrimmed && incomplete ? h('p', { role: 'status', 'data-testid': 'project-tree-trimmed', style: { ...hint, marginBottom: '8px', marginTop: 0, color: 'var(--dsh-svc-text-muted)' } }, t('project.treeTrimmedIncomplete')) : null,
          pathCrumbs,
          treemap),
        h('div', { style: { minWidth: 0, maxWidth: '100%' } },
          h('div', { style: sectionTitle }, t('project.ranking')),
          h('p', { style: { ...hint, marginBottom: '6px' } }, t('project.rankingHint')), ranking)))

    const meta = incomplete ? h('div', { role: 'status', 'data-testid': 'project-meta', style: { ...hint, marginTop: 6, color: 'var(--dsh-svc-warning)' } }, t('project.partialReport')) : null

    const statRows = system ? [
      ['total', t('project.total'), formatSize(report.bytes)],
      ['allocated', t('project.allocated'), formatSize(report.allocated)],
      ['eligible', t('project.eligible'), formatMaybeSize(report.eligible)],
      ['files', t('project.files'), formatCount(report.files)],
      ['diskFree', t('project.diskFree'), formatMaybeSize(report.disk?.available)],
    ] : [
      ['total', t('project.total'), formatSize(report.bytes)],
      ['allocated', t('project.allocated'), formatSize(report.allocated)],
      ['files', t('project.files'), formatCount(report.files)],
      ['dirs', t('project.dirs'), formatCount(report.dirs)],
      ['skipped', t('project.skipped'), formatCount(report.skipped)],
    ]
    const overview = overviewCards || h('div', { 'data-testid': 'project-overview', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,140px),1fr))', gap: '8px', marginTop: '10px' } },
      statRows.map(([key, label, value]) => h('div', { key, 'data-testid': 'storage-stat-' + key, style: { ...surface, padding: '10px', minWidth: 0 } },
        h('div', { style: { ...hint, margin: 0 } }, label),
        h('strong', { style: { display: 'block', fontSize: '19px', marginTop: '2px', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' } }, value))))

    const categoriesCard = h('section', { 'data-testid': 'project-categories-section', style: { ...surface, padding: '14px', minWidth: 0, display: 'flex', flexDirection: 'column' } },
      h('div', { style: sectionTitle }, t('project.categories')),
      h('p', { style: { ...hint, margin: 0 } }, t('project.categoriesHint')),
      donut, selectedDetail)
    const rightWrapProps = { style: { minWidth: 0, display: 'flex', flexDirection: 'column' } }
    if (system) rightWrapProps['data-testid'] = 'system-right-panel'
    const topGrid = rightPanel
      ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(410px,100%),1fr))', gap: '16px', marginTop: '16px', alignItems: 'stretch' } },
          categoriesCard,
          h('div', { key: 'right-panel', ...rightWrapProps }, rightPanel))
      : h('div', { style: { marginTop: '10px' } }, categoriesCard)

    const extraList = (Array.isArray(extraDetails) ? extraDetails : [extraDetails]).filter(Boolean)
    const moreDetails = extraList.length === 0 ? null : h('section', { 'data-testid': 'cleanup-more-details', style: { ...surface, padding: '4px 14px', minWidth: 0 } },
      extraList.map((node, index) => h('div', { key: index, style: index > 0 ? { borderTop: '1px solid var(--dsh-svc-border)' } : undefined }, node)))

    const bottom = h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: '16px', marginTop: '16px' } }, directoryBlock, middleSlot, moreDetails)
    return h('div', { 'data-testid': system ? 'system-storage-report' : 'project-report', className: 'dsh-storage-report' }, overview, meta, actionSlot ? h('div', { style: { marginTop: '10px' } }, actionSlot) : null, topGrid, bottom)
  }

  function StorageReport(props) {
    return useStorageReportView(props)
  }

  function useProjectSpace({ onReport } = {}) {
    const t = useTranslation()
    const [picker, setPicker] = useState({ open: false, loading: false, folders: [], current: null, parents: [], partial: false, error: null })
    const [selected, setSelected] = useState(null)
    const [job, setJob] = useState({ state: 'idle' })
    const [report, setReport] = useState(null)
    const [cancelling, setCancelling] = useState(false)
    const mounted = useRef(true)
    const previousReport = useRef(null)
    const reportHandler = useRef(onReport)
    reportHandler.current = onReport
    useEffect(() => {
      mounted.current = true
      return () => { mounted.current = false }
    }, [])

    const errorText = (code) => {
      const key = 'project.error.' + String(code || 'generic')
      const text = t(key)
      return text === key ? t('project.error.generic') : text
    }
    const call = async (endpoint, payload) => {
      const response = await rpcCall(endpoint, payload)
      if (!response || response.ok === false) throw new Error(typeof response?.error === 'string' ? response.error : 'generic')
      return response.value
    }
    const loadFolders = async (id) => {
      setPicker((previous) => ({ ...previous, open: true, loading: true, error: null }))
      try {
        const value = await call('project-folders', id === undefined ? {} : { id })
        if (!mounted.current) return
        setPicker({
          open: true, loading: false, error: null,
          folders: Array.isArray(value?.folders) ? value.folders.filter((entry) => entry && typeof entry.id === 'string' && typeof entry.name === 'string') : [],
          current: value?.current && typeof value.current.id === 'string' ? value.current : null,
          parents: Array.isArray(value?.parents) ? value.parents.filter((entry) => entry && typeof entry.id === 'string') : [],
          partial: value?.partial === true,
        })
      } catch {
        if (mounted.current) setPicker((previous) => ({ ...previous, open: true, loading: false, error: 'folders' }))
      }
    }
    const begin = async (folder) => {
      if (!folder?.id || job.state === 'starting' || job.state === 'running' || job.state === 'cancelling') return
      setSelected({ id: folder.id, name: folder.name })
      setPicker((previous) => ({ ...previous, open: false }))
      previousReport.current = report
      setReport(null)
      reportHandler.current?.(null)
      setCancelling(false)
      setJob({ state: 'starting', name: folder.name, files: 0, dirs: 0, bytes: 0, skipped: 0, seconds: 0 })
      try {
        const value = await call('project-start', { id: folder.id })
        if (!mounted.current) return
        if (typeof value?.jobId !== 'string' || !value.jobId) throw new Error('generic')
        setJob({ state: 'running', jobId: value.jobId, name: folder.name, files: 0, dirs: 0, bytes: 0, skipped: 0, seconds: 0 })
      } catch (failure) {
        if (mounted.current) {
          if (previousReport.current) {
            setReport(previousReport.current)
            reportHandler.current?.(previousReport.current)
          }
          setJob({ state: 'failed', name: folder.name, error: typeof failure?.message === 'string' && failure.message ? failure.message : 'start', files: 0, dirs: 0, bytes: 0, skipped: 0, seconds: 0 })
        }
      }
    }
    const cancel = async () => {
      if (job.state !== 'running' || !job.jobId || cancelling) return
      setCancelling(true)
      try {
        await call('project-cancel', { jobId: job.jobId })
        if (mounted.current) setJob((previous) => ({ ...previous, error: null }))
      } catch {
        if (mounted.current) {
          setCancelling(false)
          setJob((previous) => ({ ...previous, error: 'cancel' }))
        }
      }
    }

    useEffect(() => {
      if (job.state !== 'running' || !job.jobId) return
      let stopped = false
      let cancel
      const tick = async () => {
        try {
          const value = await call('project-status', { jobId: job.jobId })
          if (stopped || !mounted.current) return
          const rawState = value?.state
          const state = ['running', 'done', 'cancelled', 'failed'].includes(rawState) ? rawState : 'failed'
          const failure = value?.error ?? value?.failureCode ?? value?.code
          const failureCode = typeof failure === 'string' && failure ? failure
            : failure && typeof failure === 'object' ? (failure.code || failure.kind || 'failed')
              : rawState === 'timeout' ? 'timeout' : 'failed'
          if (state !== 'running') setCancelling(false)
          setJob({ ...value, state, jobId: job.jobId, name: job.name, error: state === 'failed' ? failureCode : null })
          if (state === 'running') cancel = serviceTimer.timeout(tick, 450)
          if (state === 'done' && value?.report) {
            previousReport.current = null
            setReport(value.report)
            reportHandler.current?.(value.report)
          } else if ((state === 'cancelled' || state === 'failed') && previousReport.current) {
            setReport(previousReport.current)
            reportHandler.current?.(previousReport.current)
          }
        } catch {
          if (!stopped && mounted.current) {
            setCancelling(false)
            setJob((previous) => ({ ...previous, state: 'failed', error: 'status' }))
          }
        }
      }
      tick()
      return () => { stopped = true; cancel?.() }
    }, [job.jobId, job.state])

    const reportView = useStorageReportView({ report, system: false })
    const busy = ['starting', 'running', 'cancelling'].includes(job.state)
    const surface = svcSurfaceStyle()
    const hint = { color: 'var(--dsh-svc-text-muted)', fontSize: '12px', lineHeight: 1.5, margin: '4px 0 0', overflowWrap: 'anywhere' }
    const action = (label, testId, onClick, variant = 'brandGhost', disabled = false) =>
      h('button', { type: 'button', className: svcButtonClass(variant, 'sm'), 'data-testid': testId, disabled, onClick }, label)

    const pickerBlock = !picker.open ? null : h('section', { role: 'region', 'aria-label': t('project.pickTitle'), 'data-testid': 'project-picker', style: { ...surface, padding: '12px', marginTop: '10px' } },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
        h('strong', { style: { fontSize: '13px' } }, t('project.pickTitle'), !picker.loading && picker.folders.length ? ' · ' + formatCount(picker.folders.length) : null),
        action(t('project.close'), 'project-picker-close', () => setPicker((previous) => ({ ...previous, open: false })), 'ghost')),
      h('p', { style: hint }, t('project.pickHint')),
      h('div', { 'data-testid': 'project-breadcrumbs', style: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap', margin: '8px 0', fontSize: '12px' } },
        h('button', { type: 'button', onClick: () => loadFolders(), disabled: picker.loading, style: { border: 0, padding: '2px 4px', background: 'transparent', color: 'var(--dsh-svc-brand)', cursor: 'pointer' } }, t('project.root')),
        picker.parents.map((entry) => h('span', { key: entry.id, style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } }, '/',
          h('button', { type: 'button', onClick: () => loadFolders(entry.id), disabled: picker.loading, style: { border: 0, padding: '2px 4px', background: 'transparent', color: 'var(--dsh-svc-brand)', cursor: 'pointer' } }, entry.name))),
        picker.current ? h('span', { style: { display: 'inline-flex', gap: '4px' } }, '/', h('strong', null, picker.current.name)) : null),
      picker.partial ? h('p', { role: 'status', style: { ...hint, color: 'var(--dsh-svc-warning)' } }, t('project.partial')) : null,
      picker.error ? h('p', { role: 'alert', style: { ...hint, color: 'var(--dsh-svc-danger)' } }, t('project.foldersFailed')) : null,
      picker.loading ? h('p', { role: 'status', style: hint }, t('project.loadingFolders')) : h('div', { style: { maxHeight: 'min(440px, 55vh)', overflow: 'auto', border: '1px solid var(--dsh-svc-border)', borderRadius: '8px', marginTop: '8px' } },
        picker.folders.length === 0 ? h('p', { style: { ...hint, padding: '10px' } }, t('project.emptyFolders')) : picker.folders.map((entry) =>
          h('button', { key: entry.id, type: 'button', 'data-testid': 'project-folder-choice', onClick: () => loadFolders(entry.id), style: { display: 'flex', alignItems: 'center', gap: '8px', width: '100%', padding: '8px 10px', border: 0, borderBottom: '1px solid var(--dsh-svc-border)', background: 'transparent', color: 'inherit', cursor: 'pointer', textAlign: 'left', fontSize: '13px' } },
            h('span', { 'aria-hidden': true, style: { color: 'var(--dsh-svc-brand)', flex: '0 0 auto' } }, '▸'), h('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, entry.name)))),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '10px' } },
        action(t('project.selectHere'), 'project-select-here', () => begin(picker.current), 'primary', !picker.current || picker.loading || busy),
        picker.current ? null : h('span', { style: { ...hint, margin: 0 } }, t('project.selectFolderHint'))))

    const progressBlock = !['starting', 'running', 'cancelling'].includes(job.state) ? null : h('section', { role: 'status', 'aria-live': 'polite', 'data-testid': 'project-progress', style: { ...surface, padding: '12px', marginTop: '10px' } },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
        h('strong', { style: { fontSize: '13px' } }, job.state === 'starting' ? t('project.prepare') : t('project.progress', { name: job.name || selected?.name || '' })),
        job.state === 'running' ? action(t(cancelling ? 'project.cancelling' : 'project.cancel'), 'project-cancel', cancel, 'dangerGhost', cancelling) : null),
      h('progress', { max: 100, style: { width: '100%', height: '6px', margin: '8px 0' } }),
      h('div', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap', fontSize: '12px', color: 'var(--dsh-svc-text-muted)' } },
        h('span', null, t('project.scanning')), h('span', null, t('project.files') + ' ' + formatCount(job.files)),
        h('span', null, t('project.dirs') + ' ' + formatCount(job.dirs)), h('span', null, formatSize(job.bytes)),
        (job.skipped || 0) > 0 ? h('span', null, t('project.skipped') + ' ' + formatCount(job.skipped)) : null,
        h('span', null, t('project.seconds', { seconds: Math.round(Number(job.seconds) || 0) }))),
      h('p', { style: hint }, job.error === 'cancel' ? errorText('cancel') : t('project.cancelHint')))

    const terminalBlock = job.state === 'cancelled'
      ? h('p', { role: 'status', 'data-testid': 'project-cancelled', style: { ...hint, marginTop: '10px' } }, t('project.cancelled'))
      : job.state === 'failed'
        ? h('div', { role: 'alert', 'data-testid': 'project-failed', style: { ...surface, padding: '10px', marginTop: '10px', color: 'var(--dsh-svc-danger)', fontSize: '12px', display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
            h('span', null, job.error === 'status' ? t('project.statusFailed') : job.error ? errorText(job.error) : t('project.failed')),
            job.error === 'status' && job.jobId ? action(t('project.retryProgress'), 'project-retry-progress', () => setJob((previous) => ({ ...previous, state: 'running', error: null })), 'ghost') : null)
        : null

    return {
      picker, selected, job, report, busy, cancelling,
      loadFolders, begin, cancel,
      pickerBlock, progressBlock, terminalBlock, reportView,
    }
  }

  function ProjectSpace({ onReport, hidden = false }) {
    const t = useTranslation()
    const {
      picker, selected, job, report, busy,
      loadFolders, begin,
      pickerBlock, progressBlock, terminalBlock, reportView,
    } = useProjectSpace({ onReport })
    if (hidden) return null
    const surface = svcSurfaceStyle()
    const hint = { color: 'var(--dsh-svc-text-muted)', fontSize: '12px', lineHeight: 1.5, margin: '4px 0 0', overflowWrap: 'anywhere' }
    const action = (label, testId, onClick, variant = 'brandGhost', disabled = false) =>
      h('button', { type: 'button', className: svcButtonClass(variant, 'sm'), 'data-testid': testId, disabled, onClick }, label)

    const heading = h('div', { style: { ...surface, padding: '12px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
      h('div', { style: { minWidth: 0, flex: '1 1 220px' } },
        selected && report ? h('div', { style: { fontSize: '13px', fontWeight: 650, overflowWrap: 'anywhere' } }, report.name || selected.name) : null,
        h('p', { style: { ...hint, margin: selected && report ? '2px 0 0' : 0 } }, t('project.subtitle'))),
      h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', flex: '0 0 auto' } },
        action(selected && report ? t('project.change') : t('project.choose'), 'project-choose', () => loadFolders(), 'brandGhost', busy),
        selected && !busy ? action(t('project.again'), 'project-again', () => begin(selected), 'ghost') : null))

    return h('section', { className: 'dsh-project-space', 'data-testid': 'project-space' },
      heading,
      pickerBlock,
      progressBlock,
      terminalBlock,
      reportView,
      !report && !picker.open && !busy && job.state === 'idle' ? h('p', { role: 'status', style: { ...hint, marginTop: '10px' } }, t('project.noReport')) : null)
  }

  return { ProjectSpace, StorageReport, useProjectSpace }
}
