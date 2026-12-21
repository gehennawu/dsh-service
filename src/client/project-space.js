// 项目空间分析（只读）。分片与 space-cleanup.js 共用客户端工厂作用域，不直接访问宿主或文件系统。
const PROJECT_SPACE_I18N = {
  zh: {
    'project.title': '项目空间分析',
    'project.subtitle': '查看项目目录的容量与文件分布。只读统计，不修改或删除文件。',
    'project.choose': '选择文件夹', 'project.change': '更换文件夹', 'project.again': '重新分析', 'project.ai': 'AI 分析此项目',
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
    'project.skippedCount': '已跳过 {count} 项',
    'project.skippedReasons': '跳过原因（{count}）',
    'project.skip.link': '符号链接（不跟随）', 'project.skip.permission': '权限不足或读取失败',
    'project.skip.device': '其他设备或挂载点', 'project.skip.limit': '超过扫描上限', 'project.skip.other': '其他',
    'project.treeTrimmed': '目录树仅展示主要文件夹，容量统计完整。',
    'project.treeTrimmedIncomplete': '目录树仅展示主要文件夹；部分目录未统计，结果可能不完整。',
    'project.rootFiles': '根目录文件', 'project.categoryFolders': '主要一级目录', 'project.categoryNoFolders': '暂无目录明细。',
    'project.categoryFiles': '{count} 个文件',
    'project.local': '本层文件及未展开部分', 'project.noext': '无扩展名',
    'project.duplicates': '已识别 {count} 个重复项', 'project.partialReport': '部分目录未统计，总占用可能偏低。',
    'project.categories': '空间分布', 'project.types': '文件类型', 'project.typesHint': '按文件扩展名统计',
    'project.more': '展开其余 {count} 项', 'project.less': '收起',
    'project.tree': '目录树图', 'project.treeHint': '点击文件夹查看下一级，面积代表容量。',
    'project.ranking': '文件夹排行', 'project.rankingHint': '点击文件夹下钻查看。',
    'project.emptyFolder': '没有可统计的子项', 'project.other': '其他',
    'project.largest': '大文件', 'project.filterAll': '全部大小', 'project.filterSize': '大于 {size}',
    'project.largestEmpty': '没有符合条件的文件', 'project.largestLimit': '仅显示前 {count} 个',
    'project.showMore': '显示更多', 'project.mtime': '修改于 {time}',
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
    'project.error.generic': '操作失败，请重试。',
  },
  en: {
    'project.title': 'Project space',
    'project.subtitle': 'Inspect the size and file distribution of a project folder. Read-only; nothing is changed or deleted.',
    'project.choose': 'Choose folder', 'project.change': 'Change folder', 'project.again': 'Analyze again', 'project.ai': 'Analyze with AI',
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
    'project.skippedCount': '{count} skipped',
    'project.skippedReasons': 'Skipped ({count})',
    'project.skip.link': 'Symlinks (not followed)', 'project.skip.permission': 'Permission or read errors',
    'project.skip.device': 'Other devices or mounts', 'project.skip.limit': 'Scan limit reached', 'project.skip.other': 'Other',
    'project.treeTrimmed': 'The directory map shows major folders only; size totals are complete.',
    'project.treeTrimmedIncomplete': 'The directory map is abbreviated and some folders were skipped; totals may be lower.',
    'project.rootFiles': 'Files in root', 'project.categoryFolders': 'Top-level folders in this category', 'project.categoryNoFolders': 'No folder breakdown available.',
    'project.categoryFiles': '{count} files',
    'project.local': 'Direct files and omitted folders', 'project.noext': 'No extension',
    'project.duplicates': '{count} duplicates detected', 'project.partialReport': 'Some folders were skipped; total size may be lower.',
    'project.categories': 'Space by category', 'project.types': 'File types', 'project.typesHint': 'Grouped by file extension',
    'project.more': 'Show {count} more', 'project.less': 'Show less',
    'project.tree': 'Directory map', 'project.treeHint': 'Click a folder to go deeper. Area represents size.',
    'project.ranking': 'Folder ranking', 'project.rankingHint': 'Click a folder to drill down.',
    'project.emptyFolder': 'No measurable items here', 'project.other': 'Other',
    'project.largest': 'Largest files', 'project.filterAll': 'Any size', 'project.filterSize': 'Over {size}',
    'project.largestEmpty': 'No matching files', 'project.largestLimit': 'Showing the first {count}',
    'project.showMore': 'Show more', 'project.mtime': 'Modified {time}',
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
    'project.error.generic': 'The operation failed. Try again.',
  },
}

function createProjectSpace({ rpcCall, useTranslation }) {
  const h = React.createElement
  const { useState, useEffect, useRef } = React
  const CATEGORY_COLORS = {
    deps: '#4f8cff', source: '#22a884', git: '#9b7bf5', build: '#f3a83b',
    cache: '#26b8c9', backup: '#d886bd', temp: '#e6c84f', data: '#ee6b6e', other: '#8b98a8',
    plugins: '#4f8cff', store: '#26b8c9', sessions: '#22a884', backups: '#9b7bf5',
    attachments: '#f3a83b', pluginData: '#d886bd', logs: '#b07a57',
  }
  const PALETTE = ['#4f8cff', '#22a884', '#9b7bf5', '#f3a83b', '#26b8c9', '#d886bd', '#e6c84f', '#ee6b6e', '#8b98a8']
  const LARGE_FILTERS = [0, 1, 10, 100, 1024]
  const SKIP_REASONS = ['link', 'permission', 'device', 'limit', 'other']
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
  function useStorageReportView({ report, system = false, rightPanel = null, folderStatus = null }) {
    const t = useTranslation()
    const [path, setPath] = useState([])
    const [rankExpanded, setRankExpanded] = useState(false)
    const [typesExpanded, setTypesExpanded] = useState(false)
    const [typesOpen, setTypesOpen] = useState(!system)
    const [largestOpen, setLargestOpen] = useState(!system)
    const [largeFilter, setLargeFilter] = useState(0)
    const [largestExpanded, setLargestExpanded] = useState(false)
    const [selectedCategory, setSelectedCategory] = useState(null)
    useEffect(() => {
      setPath([])
      setRankExpanded(false)
      setTypesExpanded(false)
      setTypesOpen(!system)
      setLargestOpen(!system)
      setLargeFilter(0)
      setLargestExpanded(false)
      setSelectedCategory(null)
    }, [report?.tree, system])
    if (!report) return null

    const surface = svcSurfaceStyle()
    const hint = { color: 'var(--dsh-svc-text-muted)', fontSize: '12px', lineHeight: 1.5, margin: '4px 0 0', overflowWrap: 'anywhere' }
    const sectionTitle = { fontSize: '13px', fontWeight: 650, margin: '0 0 8px', color: 'var(--dsh-svc-text)' }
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
    const donut = categories.length === 0 ? h('p', { style: hint }, t('project.emptyFolder')) : h('div', { 'data-testid': 'project-donut', style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '22px', flexWrap: 'wrap', minHeight: '204px', flex: '1 1 auto' } },
      h('div', { style: { position: 'relative', width: '184px', height: '184px', flex: '0 0 auto' } },
        h('svg', { viewBox: '0 0 120 120', width: 184, height: 184, role: 'img', 'aria-label': t('project.categories'), 'data-testid': 'project-donut-svg' },
          h('circle', { cx: 60, cy: 60, r: 42, fill: 'none', stroke: 'var(--dsh-svc-border)', strokeWidth: 16 }),
          categories.map((entry) => {
            const length = CIRCUMFERENCE * ((Number(entry.bytes) || 0) / (categoryTotal || 1))
            const color = CATEGORY_COLORS[entry.name] || CATEGORY_COLORS.other
            const segment = h('circle', { key: entry.name, 'data-testid': 'project-donut-segment-' + entry.name, cx: 60, cy: 60, r: 42, fill: 'none', stroke: color, strokeWidth: 16, strokeDasharray: `${Math.max(0, length)} ${Math.max(0, CIRCUMFERENCE - length)}`, strokeDashoffset: -offset, transform: 'rotate(-90 60 60)', style: { cursor: 'pointer' }, onClick: () => chooseCategory(entry.name) }, h('title', null, categoryText(entry.name) + ': ' + formatSize(entry.bytes)))
            offset += length
            return segment
          })),
        h('div', { style: { position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', textAlign: 'center', pointerEvents: 'none' } },
          h('strong', { style: { fontSize: '20px', lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' } }, formatSize(totalBytes)), h('span', { style: { ...hint, margin: 0 } }, t('project.total')))),
      h('div', { style: { display: 'grid', gap: '6px', flex: '1 1 210px', minWidth: 0, maxWidth: '380px' } }, categories.map((entry) => {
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
    const selectedDetail = !selectedEntry ? null : h('div', { 'data-testid': 'project-category-detail', style: { ...surface, marginTop: '12px', padding: '10px', minWidth: 0 } },
      h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' } },
        h('strong', { style: { fontSize: '13px', overflowWrap: 'anywhere' } }, categoryText(selectedEntry.name)),
        h('span', { style: { ...hint, margin: 0, fontVariantNumeric: 'tabular-nums' } }, formatSize(selectedEntry.bytes), ' · ', percentLabel(selectedEntry.bytes, categoryTotal), ' · ', t('project.categoryFiles', { count: formatCount(selectedEntry.files) }))),
      selectedFolders.length === 0 ? h('p', { style: hint }, t('project.categoryNoFolders')) : h('div', { style: { display: 'grid', gap: '5px', marginTop: '8px' } },
        h('div', { style: hint }, t('project.categoryFolders')),
        selectedFolders.map((folder, index) => {
          const root = folder.name === ''
          const key = (root ? 'root' : folder.name) + '-' + index
          return h('div', { key, 'data-testid': 'project-category-folder-' + (root ? 'root' : folder.name), style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: '8px', alignItems: 'center', fontSize: '12px' } },
            h('span', { style: { overflowWrap: 'anywhere' } }, root ? t('project.rootFiles') : folder.name),
            h('span', { style: { fontVariantNumeric: 'tabular-nums', color: 'var(--dsh-svc-text-muted)' } }, formatSize(folder.bytes), ' · ', percentLabel(folder.bytes, selectedEntry.bytes)))
        })))

    const types = sortByBytes((report.types || []).filter((entry) => entry && (Number(entry.bytes) || 0) > 0))
    const visibleTypes = typesExpanded ? types : types.slice(0, 8)
    const typesContent = types.length === 0 ? h('p', { style: hint }, t('project.emptyFolder')) : h('div', null,
      h('div', { style: { display: 'grid', gap: '8px' } }, visibleTypes.map((entry, index) =>
        h('div', { key: (entry.name || '') + index, style: { display: 'grid', gap: '3px' } },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '12px' } },
            h('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, entry.name === '(none)' ? t('project.noext') : entry.name === '(other)' ? t('project.other') : entry.name || '—'),
            h('span', { style: { flex: '0 0 auto', color: 'var(--dsh-svc-text-muted)', fontVariantNumeric: 'tabular-nums' } }, formatSize(entry.bytes) + ' · ' + formatCount(entry.files))),
          h('div', { style: { height: '5px', background: 'var(--dsh-svc-border)', borderRadius: '3px', overflow: 'hidden' } },
            h('div', { style: { width: Math.max(1, Math.min(100, ((Number(entry.bytes) || 0) / (totalBytes || 1)) * 100)) + '%', height: '100%', background: PALETTE[index % PALETTE.length], borderRadius: '3px' } })))),
      types.length > 8 ? h('button', { type: 'button', 'data-testid': 'project-types-toggle', onClick: () => setTypesExpanded((value) => !value), style: { border: 0, background: 'transparent', color: 'var(--dsh-svc-brand)', cursor: 'pointer', padding: '6px 0 0', fontSize: '12px' } }, typesExpanded ? t('project.less') : t('project.more', { count: types.length - 8 })) : null))
    const typesSection = types.length === 0 ? null : h('section', { 'data-testid': 'project-types-section', style: { ...surface, padding: '12px', minWidth: 0 } },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
        h('button', { type: 'button', 'data-testid': 'project-types-section-toggle', 'aria-expanded': typesOpen, onClick: () => setTypesOpen((value) => !value), style: { border: 0, padding: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit', fontSize: '13px', fontWeight: 650, display: 'inline-flex', alignItems: 'center', gap: '5px' } }, (typesOpen ? '▾ ' : '▸ ') + t('project.types'))),
      h('p', { style: { ...hint, marginBottom: typesOpen ? '8px' : 0 } }, t('project.typesHint')),
      typesOpen ? typesContent : null)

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
    const treemap = !rects.length ? h('p', { style: hint }, t('project.emptyFolder')) : h('div', { 'data-testid': 'project-treemap', style: { position: 'relative', width: '100%', height: 'clamp(260px, 34vw, 420px)', background: 'var(--dsh-svc-page-bg)', borderRadius: '10px', overflow: 'hidden', border: '1px solid var(--dsh-svc-border)' } },
      rects.map((rect, index) => {
        const color = PALETTE[index % PALETTE.length]
        const label = rect.name + ' · ' + formatSize(rect.bytes)
        const style = { position: 'absolute', left: (rect.x / 1000 * 100) + '%', top: (rect.y / 320 * 100) + '%', width: (rect.w / 1000 * 100) + '%', height: (rect.h / 320 * 100) + '%', padding: '6px', border: '1px solid var(--dsh-svc-page-bg)', borderRadius: '5px', background: color + '26', boxShadow: 'inset 0 0 0 1px ' + color + '66', color: 'var(--dsh-svc-text)', overflow: 'hidden', textAlign: 'left', fontSize: '11px', lineHeight: 1.3, cursor: rect.node && childrenOf(rect.node).length ? 'pointer' : 'default' }
        const content = rect.w > 120 && rect.h > 55 ? h('span', { style: { display: 'grid', gap: '2px', minWidth: 0 } },
          h('span', { style: { fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, rect.name),
          h('span', { style: { opacity: 0.78, fontVariantNumeric: 'tabular-nums' } }, formatSize(rect.bytes))) : null
        const canDrill = rect.node && childrenOf(rect.node).length > 0
        return canDrill
          ? h('button', { key: rect.name + index, type: 'button', title: label, 'aria-label': label, 'data-testid': 'project-treemap-item-' + rect.name, onClick: () => { setPath([...path, rect.name]); setRankExpanded(false) }, style: { ...style, border: '1px solid var(--dsh-svc-page-bg)' } }, content)
          : h('div', { key: rect.name + index, title: label, 'aria-label': label, 'data-testid': 'project-treemap-item-' + rect.name, style }, content)
      }))
    const rankingRows = currentChildren.slice(0, rankExpanded ? currentChildren.length : 12)
    const ranking = currentChildren.length === 0 ? h('p', { style: hint }, t('project.emptyFolder')) : h('div', { style: { display: 'grid', gap: '6px', maxHeight: rankExpanded ? 'none' : '365px', overflow: rankExpanded ? 'visible' : 'auto' } },
      rankingRows.map((child) => {
        const drillable = childrenOf(child).length > 0
        const percent = Math.max(1, Math.min(100, ((Number(child.bytes) || 0) / ((Number(current.bytes) || 0) || 1)) * 100))
        const rootStatus = path.length === 0 && typeof folderStatus === 'function' ? folderStatus(child.name) : null
        const inner = h('span', { style: { display: 'grid', gap: '4px', width: '100%', minWidth: 0 } },
          h('span', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '12px' } },
            h('span', { style: { minWidth: 0, overflowWrap: 'anywhere', textAlign: 'left' } }, child.name),
            h('span', { style: { flex: '0 0 auto', fontVariantNumeric: 'tabular-nums', color: 'var(--dsh-svc-text-muted)' } }, formatSize(child.bytes))),
          h('span', { 'aria-hidden': true, style: { display: 'block', height: '4px', background: 'var(--dsh-svc-border)', borderRadius: '2px', overflow: 'hidden' } },
            h('span', { style: { display: 'block', width: percent + '%', height: '100%', background: 'var(--dsh-svc-brand)', borderRadius: '2px', opacity: 0.75 } })))
        const row = drillable
          ? h('button', { ...(rootStatus ? {} : { key: child.name }), type: 'button', 'data-testid': 'project-rank-' + child.name, onClick: () => { setPath([...path, child.name]); setRankExpanded(false) }, style: { width: '100%', padding: '4px 2px', border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', textAlign: 'left' } }, inner)
          : h('div', { ...(rootStatus ? {} : { key: child.name }), 'data-testid': 'project-rank-' + child.name, style: { padding: '4px 2px', width: '100%', minWidth: 0 } }, inner)
        return rootStatus ? h('div', { key: child.name, style: { minWidth: 0 } }, row, rootStatus) : row
      }),
      currentChildren.length > 12 ? h('button', { type: 'button', 'data-testid': 'project-rank-toggle', onClick: () => setRankExpanded((value) => !value), style: { border: 0, background: 'transparent', color: 'var(--dsh-svc-brand)', cursor: 'pointer', padding: '4px 0', fontSize: '12px', textAlign: 'left' } }, rankExpanded ? t('project.less') : t('project.more', { count: currentChildren.length - 12 })) : null)

    const treeTrimmed = report.treeTrimmed === true
    const incomplete = typeof report.incomplete === 'boolean' ? report.incomplete : report.partial === true
    const directoryBlock = h('section', { 'data-testid': 'project-tree-section', style: { ...surface, padding: '12px', marginTop: '10px' } },
      h('div', { style: sectionTitle }, t('project.tree')),
      h('p', { style: { ...hint, marginBottom: '8px' } }, t('project.treeHint')),
      treeTrimmed ? h('p', { role: 'status', 'data-testid': 'project-tree-trimmed', style: { ...hint, marginBottom: '8px', marginTop: 0, color: 'var(--dsh-svc-text-muted)' } }, t(incomplete ? 'project.treeTrimmedIncomplete' : 'project.treeTrimmed')) : null,
      pathCrumbs,
      h('div', { style: { display: 'flex', gap: '18px', flexWrap: 'wrap', alignItems: 'flex-start' } },
        h('div', { style: { flex: '2 1 420px', minWidth: 0 } }, treemap),
        h('div', { style: { flex: '1 1 250px', minWidth: 0, maxWidth: '100%' } },
          h('div', { style: { fontSize: '12px', fontWeight: 650, marginBottom: '6px' } }, t('project.ranking')),
          h('p', { style: { ...hint, marginBottom: '6px' } }, t('project.rankingHint')), ranking)))

    const largest = [...(report.largest || [])].filter((entry) => entry && typeof entry.path === 'string').sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0))
    const filteredLargest = largest.filter((entry) => (Number(entry.size) || 0) >= largeFilter * 1024 * 1024)
    const visibleLargest = largestExpanded ? filteredLargest : filteredLargest.slice(0, 20)
    const largestContent = filteredLargest.length === 0 ? h('p', { style: hint }, t('project.largestEmpty')) : h('div', { style: { display: 'grid', gap: '0', marginTop: '6px' } },
      visibleLargest.map((entry, index) => h('div', { key: entry.path + index, 'data-testid': 'project-largest-file', style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: '10px', padding: '8px 0', borderBottom: '1px solid var(--dsh-svc-border)', alignItems: 'start' } },
        h('div', { style: { minWidth: 0 } },
          h('div', { style: { fontSize: '12px', overflowWrap: 'anywhere' } }, entry.path),
          entry.mtime !== null && entry.mtime !== undefined && Number.isFinite(Number(entry.mtime)) ? h('div', { style: hint }, t('project.mtime', { time: new Date(Number(entry.mtime)).toLocaleString() })) : null),
        h('span', { style: { fontSize: '12px', fontWeight: 600, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, formatSize(entry.size)))),
      filteredLargest.length > 20 ? h('button', { type: 'button', 'data-testid': 'project-largest-toggle', onClick: () => setLargestExpanded((value) => !value), style: { border: 0, background: 'transparent', color: 'var(--dsh-svc-brand)', cursor: 'pointer', padding: '6px 0', fontSize: '12px', textAlign: 'left' } }, largestExpanded ? t('project.less') : t('project.showMore')) : null,
      !largestExpanded && filteredLargest.length > 20 ? h('p', { style: hint }, t('project.largestLimit', { count: 20 })) : null)
    const largestSection = h('section', { 'data-testid': 'project-largest-section', style: { ...surface, padding: '12px', marginTop: '10px' } },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
        h('button', { type: 'button', 'data-testid': 'project-largest-section-toggle', 'aria-expanded': largestOpen, onClick: () => setLargestOpen((value) => !value), style: { border: 0, padding: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit', fontSize: '13px', fontWeight: 650, display: 'inline-flex', alignItems: 'center', gap: '5px' } }, (largestOpen ? '▾ ' : '▸ ') + t('project.largest')),
        largestOpen ? h('select', { 'aria-label': t('project.largest'), 'data-testid': 'project-large-filter', value: largeFilter, onChange: (event) => { setLargeFilter(Number(event.target.value)); setLargestExpanded(false) }, style: { padding: '5px 8px', borderRadius: '7px', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-content-bg)', color: 'inherit', fontSize: '12px' } },
          LARGE_FILTERS.map((size) => h('option', { key: size, value: size }, size === 0 ? t('project.filterAll') : t('project.filterSize', { size: size >= 1024 ? (size / 1024) + ' GB' : size + ' MB' })))) : null),
      largestOpen ? largestContent : null)

    const skippedCount = Math.max(0, Number(report.skipped) || 0)
    const rawReasons = report.skippedReasons && typeof report.skippedReasons === 'object' ? report.skippedReasons : {}
    const reasons = SKIP_REASONS.map((key) => ({ key, count: Math.max(0, Number(rawReasons[key]) || 0) })).filter((entry) => entry.count > 0)
    const reasonsTotal = reasons.reduce((sum, entry) => sum + entry.count, 0)
    const skippedDisplay = skippedCount || reasonsTotal
    const skippedDetails = reasons.length === 0 ? null : h('details', { key: 'skipped', 'data-testid': 'project-skipped-details', style: { ...hint, margin: 0 } },
      h('summary', { style: { cursor: 'pointer' } }, t('project.skippedReasons', { count: formatCount(skippedDisplay) })),
      h('div', { style: { display: 'grid', gap: '3px', marginTop: '5px' } }, reasons.map((entry) => h('div', { key: entry.key, 'data-testid': 'project-skip-' + entry.key }, t('project.skip.' + entry.key) + ' · ' + formatCount(entry.count)))))
    const duplicates = Math.max(0, Number(report.duplicates) || 0)
    const metaItems = []
    if (duplicates > 0) metaItems.push(h('span', { key: 'duplicates', style: { ...hint, margin: 0 } }, t('project.duplicates', { count: formatCount(duplicates) })))
    if (skippedDetails) metaItems.push(skippedDetails)
    else if (skippedCount > 0 && system) metaItems.push(h('span', { key: 'skipped', style: { ...hint, margin: 0 } }, t('project.skippedCount', { count: formatCount(skippedCount) })))
    if (incomplete) metaItems.push(h('span', { key: 'incomplete', role: 'status', style: { ...hint, margin: 0, color: 'var(--dsh-svc-warning)' } }, t('project.partialReport')))
    const meta = metaItems.length === 0 ? null : h('div', { 'data-testid': 'project-meta', style: { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginTop: '6px' } }, metaItems)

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
    const overview = h('div', { 'data-testid': 'project-overview', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: '8px', marginTop: '10px' } },
      statRows.map(([key, label, value]) => h('div', { key, 'data-testid': 'storage-stat-' + key, style: { ...surface, padding: '10px', minWidth: 0 } },
        h('div', { style: { ...hint, margin: 0 } }, label),
        h('strong', { style: { display: 'block', fontSize: '19px', marginTop: '2px', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' } }, value))))

    const topRight = system ? rightPanel : (rightPanel || typesSection)
    const rightWrapProps = { style: { minWidth: 0, display: 'flex', flexDirection: 'column' } }
    if (system) rightWrapProps['data-testid'] = 'system-right-panel'
    const topGrid = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(300px,100%),1fr))', gap: '10px', marginTop: '10px', alignItems: 'stretch' } },
      h('section', { 'data-testid': 'project-categories-section', style: { ...surface, padding: '14px', minWidth: 0, display: 'flex', flexDirection: 'column' } },
        h('div', { style: sectionTitle }, t('project.categories')), donut, selectedDetail),
      topRight ? h('div', { key: 'right-panel', ...rightWrapProps }, topRight) : null)
    const bottom = system
      ? h('div', { style: { display: 'grid', gap: '10px', marginTop: '10px' } }, directoryBlock, typesSection, largestSection)
      : h('div', { style: { display: 'grid', gap: '10px', marginTop: '10px' } }, directoryBlock, largestSection)
    return h('div', { 'data-testid': system ? 'system-storage-report' : 'project-report', className: 'dsh-storage-report' }, overview, meta, topGrid, bottom)
  }

  function StorageReport(props) {
    return useStorageReportView(props)
  }

  function ProjectSpace({ onReport, onOpenAI, hidden = false }) {
    const t = useTranslation()
    const [picker, setPicker] = useState({ open: false, loading: false, folders: [], current: null, parents: [], partial: false, error: null })
    const [selected, setSelected] = useState(null)
    const [job, setJob] = useState({ state: 'idle' })
    const [report, setReport] = useState(null)
    const [cancelling, setCancelling] = useState(false)
    const mounted = useRef(true)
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
      setReport(null)
      reportHandler.current?.(null)
      setCancelling(false)
      setJob({ state: 'starting', name: folder.name, files: 0, dirs: 0, bytes: 0, skipped: 0, seconds: 0 })
      try {
        const value = await call('project-start', { id: folder.id })
        if (!mounted.current) return
        if (typeof value?.jobId !== 'string' || !value.jobId) throw new Error('generic')
        setJob({ state: 'running', jobId: value.jobId, name: folder.name, files: 0, dirs: 0, bytes: 0, skipped: 0, seconds: 0 })
      } catch {
        if (mounted.current) setJob({ state: 'failed', name: folder.name, error: 'start', files: 0, dirs: 0, bytes: 0, skipped: 0, seconds: 0 })
      }
    }
    const cancel = async () => {
      if (job.state !== 'running' || !job.jobId || cancelling) return
      setCancelling(true)
      try {
        await call('project-cancel', { jobId: job.jobId })
        if (mounted.current) setJob((previous) => ({ ...previous, error: null }))
      } catch {
        if (mounted.current) setJob((previous) => ({ ...previous, error: 'cancel' }))
      } finally {
        if (mounted.current) setCancelling(false)
      }
    }

    useEffect(() => {
      if (job.state !== 'running' || !job.jobId) return
      let stopped = false
      let timer
      const tick = async () => {
        try {
          const value = await call('project-status', { jobId: job.jobId })
          if (stopped || !mounted.current) return
          const state = ['running', 'done', 'cancelled', 'failed'].includes(value?.state) ? value.state : 'failed'
          setJob({ ...value, state, jobId: job.jobId, name: job.name, error: state === 'failed' ? 'status' : null })
          if (state === 'running') timer = setTimeout(tick, 450)
          if (state === 'done' && value?.report) {
            setReport(value.report)
            reportHandler.current?.(value.report)
          }
        } catch {
          if (!stopped && mounted.current) setJob((previous) => ({ ...previous, state: 'failed', error: 'status' }))
        }
      }
      tick()
      return () => { stopped = true; clearTimeout(timer) }
    }, [job.jobId, job.state])

    const reportView = useStorageReportView({ report, system: false })
    if (hidden) return null
    const busy = ['starting', 'running', 'cancelling'].includes(job.state)
    const surface = svcSurfaceStyle()
    const hint = { color: 'var(--dsh-svc-text-muted)', fontSize: '12px', lineHeight: 1.5, margin: '4px 0 0', overflowWrap: 'anywhere' }
    const action = (label, testId, onClick, variant = 'brandGhost', disabled = false) =>
      h('button', { type: 'button', className: svcButtonClass(variant, 'sm'), 'data-testid': testId, disabled, onClick }, label)

    const pickerBlock = !picker.open ? null : h('section', { role: 'region', 'aria-label': t('project.pickTitle'), 'data-testid': 'project-picker', style: { ...surface, padding: '12px', marginTop: '10px' } },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
        h('strong', { style: { fontSize: '13px' } }, t('project.pickTitle')),
        action(t('project.close'), 'project-picker-close', () => setPicker((previous) => ({ ...previous, open: false })), 'ghost')),
      h('p', { style: hint }, t('project.pickHint')),
      h('div', { 'data-testid': 'project-breadcrumbs', style: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap', margin: '8px 0', fontSize: '12px' } },
        h('button', { type: 'button', onClick: () => loadFolders(), disabled: picker.loading, style: { border: 0, padding: '2px 4px', background: 'transparent', color: 'var(--dsh-svc-brand)', cursor: 'pointer' } }, t('project.root')),
        picker.parents.map((entry) => h('span', { key: entry.id, style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } }, '/',
          h('button', { type: 'button', onClick: () => loadFolders(entry.id), disabled: picker.loading, style: { border: 0, padding: '2px 4px', background: 'transparent', color: 'var(--dsh-svc-brand)', cursor: 'pointer' } }, entry.name))),
        picker.current ? h('span', { style: { display: 'inline-flex', gap: '4px' } }, '/', h('strong', null, picker.current.name)) : null),
      picker.partial ? h('p', { role: 'status', style: { ...hint, color: 'var(--dsh-svc-warning)' } }, t('project.partial')) : null,
      picker.error ? h('p', { role: 'alert', style: { ...hint, color: 'var(--dsh-svc-danger)' } }, t('project.foldersFailed')) : null,
      picker.loading ? h('p', { role: 'status', style: hint }, t('project.loadingFolders')) : h('div', { style: { maxHeight: '230px', overflow: 'auto', border: '1px solid var(--dsh-svc-border)', borderRadius: '8px', marginTop: '8px' } },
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
            h('span', null, job.error === 'status' ? t('project.statusFailed') : job.error === 'start' ? errorText('start') : t('project.failed')),
            job.error === 'status' && job.jobId ? action(t('project.retryProgress'), 'project-retry-progress', () => setJob((previous) => ({ ...previous, state: 'running', error: null })), 'ghost') : null)
        : null

    const heading = h('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
      h('div', { style: { minWidth: 0 } },
        h('p', { style: hint }, t('project.subtitle'))),
      h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
        action(selected && report ? t('project.change') : t('project.choose'), 'project-choose', () => loadFolders(), 'brandGhost', busy),
        selected && !busy ? action(t('project.again'), 'project-again', () => begin(selected), 'ghost') : null,
        report && onOpenAI ? action(t('project.ai'), 'project-open-ai', () => onOpenAI(report), 'ghost', busy) : null))

    return h('section', { className: 'dsh-project-space', 'data-testid': 'project-space', style: { marginTop: '12px' } },
      heading,
      pickerBlock,
      progressBlock,
      terminalBlock,
      reportView,
      !report && !picker.open && !busy && job.state === 'idle' ? h('p', { role: 'status', style: { ...hint, marginTop: '10px' } }, t('project.noReport')) : null)
  }

  return { ProjectSpace, StorageReport }
}
