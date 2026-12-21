// 客户端半分片：空间清理页（维护子页）。统一目标下拉选择（系统空间 / 项目目录）+ 单一「开始扫描」入口；
// 只读扫描 → 可选 AI 空间解读 → 用户逐条勾选（零默认）→ 预览后果 → 两段式确认 → 提交。
// 分片不是模块——按 scripts/client-source.mjs 清单拼接成同一个 factory 作用域；视觉基元
// （SvcConfirmModal / svcButtonClass / svcCardStyle / svcSurfaceStyle）直接引用 visual-primitives.js 的
// 工厂作用域声明，SvcPageHeader / SvcSectionHeader 定义在 apply.js 之后、经工厂参数传入。
// 规格：docs/planning/space-cleanup.md。
const SPACE_CLEANUP_I18N = {
  zh: {
    'tabs.cleanup': '空间清理',
    'cleanup.title': '空间清理',
    'cleanup.target.label': '扫描目标',
    'cleanup.target.system': 'DSH 系统空间',
    'cleanup.target.project': '项目目录',
    'cleanup.target.projectNamed': '项目目录 · {name}',
    'cleanup.intro': '点击「开始扫描」查看空间占用与可清理项目。默认不勾选任何项目，核对清单并确认后才会删除文件。',
    'cleanup.projectIntro': '选择项目目录后点击「开始扫描」，只读查看目录容量与文件分布，不会修改或删除文件。',
    'cleanup.rescan': '开始扫描',
    'cleanup.clearSelection': '清空',
    'cleanup.selectLow': '勾选低风险',
    'cleanup.selectAll': '全选',
    'cleanup.details.show': '详情',
    'cleanup.details.hide': '收起',
    'cleanup.disk.failed': '未能读取系统空间分布，仍可核对下方清理项目。',
    'cleanup.disk.unavailable': '无法获取文件系统容量',
    'cleanup.disk.reserved': '预留 {size}',
    'cleanup.dash.allocated': '实际分配 {size}',
    'cleanup.dash.dirs': '{count} 个文件夹',
    'cleanup.dash.diskSummary': '共 {total} · 已用 {pct}%',
    'cleanup.dash.total': '可清理估算',
    'cleanup.dash.selectedShort': '已选',
    'cleanup.dash.afterShort': '保留',
    'cleanup.dash.note': '可清理估算仅计入 DSH 数据目录内可用项目，已排除重复项、受保护数据和外部记录；保留量按逻辑大小估算。',
    'cleanup.dash.partial': '扫描不完整，暂不估算保留量。',
    'cleanup.dash.list': '可清理项目',
    'cleanup.dash.readonly': '无可清理项',
    'cleanup.list.summary': '{count} 项 · 约 {size}',
    'cleanup.list.emptyHint': '勾选上方项目即可预览清理',
    'cleanup.tag.residue': '临时残留',
    'cleanup.tag.store': '安装缓存',
    'cleanup.tag.cache': '会话缓存',
    'cleanup.tag.thirdparty': '插件市场',
    'cleanup.tag.tmp': '仅查看',
    'cleanup.rank.title': '第三方插件占用排行',
    'cleanup.rank.byTotal': '按占用排序',
    'cleanup.rank.byEligible': '按可清理容量排序',
    'cleanup.rank.install': '安装文件',
    'cleanup.rank.data': '用户数据',
    'cleanup.rank.cache': '可清缓存',
    'cleanup.rank.history': '可选日志',
    'cleanup.rank.note': '按已识别的逻辑大小展示，含外部 SSH 记录。共享依赖和链接可能导致插件合计与系统占用不同。',
    'cleanup.plugins.unknown': '未统计',
    'cleanup.plugins.available': '可选清理 {size}',
    'cleanup.ai': 'AI 空间解读 · 可选',
    'cleanup.ai.systemTitle': 'AI 空间解读与清理建议（可选）',
    'cleanup.ai.projectTitle': 'AI 空间解读（只读 · 可选）',
    'cleanup.ai.systemInfo': '仅发送分类占用、扩展名汇总和可清理项目估算，不发送路径、文件名或内容。不会自动删除文件；调用模型可能消耗额度。',
    'cleanup.ai.projectInfo': '只发送按类别和扩展名汇总的大小与文件数，不发送项目名、路径或文件内容。建议仅供参考，不会删除项目文件；调用模型可能消耗额度。',
    'cleanup.ai.projectResult': '项目建议 · 只读，容量不代表可释放空间',
    'cleanup.ai.empty': '没有额外建议。',
    'cleanup.ai.partialProject': '仅分析已扫描到的部分。',
    'cleanup.ai.recommend': '推荐优先勾选 {count} 项（约 {size}）：{names}',
    'cleanup.ai.apply': '按建议勾选',
    'cleanup.ai.applied': '已勾选推荐项',
    'cleanup.ai.level': '思考程度',
    'cleanup.ai.default': '模型默认',
    'cleanup.ai.model': '选择分析模型',
    'cleanup.ai.start': '开始解读',
    'cleanup.ai.again': '重新解读',
    'cleanup.ai.wait': '正在解读…',
    'cleanup.ai.fail': '解读暂不可用，可重试或继续手动清理。',
    'cleanup.ai.retry': '重新获取模型',
    'cleanup.ai.log': '分析日志',
    'cleanup.ai.stats': '{seconds} 秒 · 思考 {reasoning} 字符 · 正文 {chars} 字符 · 输出上限 {budget} Token · {finish}',
    'cleanup.ai.collect': '正在汇总空间数据',
    'cleanup.ai.waiting': '等待模型响应',
    'cleanup.ai.thinking': '模型正在思考',
    'cleanup.ai.writing': '正在生成建议',
    'cleanup.ai.parsing': '正在解析结果',
    'cleanup.ai.complete': '解读完成',
    'cleanup.ai.error.effort': '模型不支持此思考程度，请刷新模型列表。',
    'cleanup.ai.error.model': '模型不可用，请刷新模型列表。',
    'cleanup.ai.error.stale': '扫描已失效，请先重新扫描空间占用。',
    'cleanup.ai.error.busy': '已有分析正在运行，请稍后再试。',
    'cleanup.ai.error.quota': '模型额度不足，请检查余额或更换模型。',
    'cleanup.ai.error.limit': '模型服务限流，请稍后重试。',
    'cleanup.ai.error.auth': '模型鉴权失败，请检查服务商配置。',
    'cleanup.ai.error.budget': '已达到输出上限，请降低思考程度或更换模型。',
    'cleanup.ai.error.reasoning': '模型只返回了思考内容，请降低思考程度重试。',
    'cleanup.ai.error.empty': '模型没有返回正文。',
    'cleanup.ai.error.format': '模型回复格式不完整，请重新解读。',
    'cleanup.ai.error.timeout': '模型响应超时，请降低思考程度或稍后重试。',
    'cleanup.ai.error.provider': '模型调用失败，请检查服务商状态或更换模型。',
    'cleanup.risk.low': '低风险',
    'cleanup.risk.review': '需核对',
    'cleanup.risk.keep': '受保护',
    'cleanup.risk.unknown': '未确认',
    'cleanup.scan.loading': '正在扫描…',
    'cleanup.scan.failed': '扫描失败',
    'cleanup.empty': '没有发现可清理的内容。',
    'cleanup.scannedAt': '扫描于 {time}',
    'cleanup.scannedAtCached': '最近扫描 {time}（历史记录）',
    'cleanup.history.title': '空间占用历史对比',
    'cleanup.history.count': '共 {count} 条历史记录',
    'cleanup.history.baseline': '对比基准',
    'cleanup.history.prev': '上一次 · {time}（{size}）',
    'cleanup.history.entry': '{time}（{size}）',
    'cleanup.history.total': '总占用变化',
    'cleanup.history.eligible': '可清理变化',
    'cleanup.history.files': '文件数变化',
    'cleanup.history.same': '无变化',
    'cleanup.history.noDiff': '与所选历史记录相比，空间占用无明显变化。',
    'cleanup.history.categories': '分类变化',
    'cleanup.history.folders': '一级目录变化',
    'cleanup.history.trend': '最近扫描趋势（点击柱子切换对比）',
    'cleanup.history.current': '本次',
    'cleanup.history.vsPrev': '较上次 {delta}',
    'cleanup.group.residue': '临时文件和旧记录',
    'cleanup.group.store': '插件安装缓存',
    'cleanup.group.cache': '会话缓存',
    'cleanup.group.thirdparty': '第三方插件缓存（dshmarket）',
    'cleanup.group.tmp': '开发临时文件（仅查看）',
    'cleanup.item.restore-plan-orphans': '检查备份时解压的临时文件',
    'cleanup.item.projcache-orphans': '找不到对应会话的缓存',
    'cleanup.item.modelsdev-cache': '旧版模型列表',
    'cleanup.item.dsh-cache': '发送给模型的图片副本',
    'cleanup.item.startup-logs': 'DSH 启动失败记录',
    'cleanup.item.plugin-manager-logs': '插件安装和更新记录',
    'cleanup.item.pnpm-store-prune': '插件历史安装缓存',
    'cleanup.item.projcache-all': '全部会话的显示和统计缓存',
    'cleanup.item.market-catalog-served': '插件列表缓存',
    'cleanup.item.market-discovery-legacy': '旧版插件兼容性记录',
    'cleanup.item.market-logs': '插件市场操作记录',
    'cleanup.item.tmp-repo-copies': '可能是本插件的开发副本',
    'cleanup.item.tmp-script-residue': '测试截图和临时文件',
    'cleanup.hint.restore-plan-orphans': '检查备份时留下的解压副本。清理不会删除备份包，也不会改变当前会话。',
    'cleanup.hint.projcache-orphans': '没有找到对应的会话文件夹。清理只移除缓存，不删除聊天内容。',
    'cleanup.hint.modelsdev-cache': '当前版本已不再使用这份列表。清理不会更改你配置的模型和渠道。',
    'cleanup.hint.dsh-cache': '只清理超过 24 小时的图片副本。原图和聊天附件会保留。',
    'cleanup.hint.startup-logs': '清理后无法再查看这些启动错误。如需排查近期故障，建议先保留。',
    'cleanup.hint.plugin-manager-logs': '清理后无法再查看这些操作的详细记录。已安装的插件和设置会保留。',
    'cleanup.hint.pnpm-store-prune': '清理安装或更新插件时留下的缓存和临时文件。不会卸载插件或更改设置。以后安装、更新或回退版本时，可能需要联网重新下载部分文件。',
    'cleanup.hint.projcache-all': '也会清理找不到对应会话的缓存。聊天记录会保留，下次打开会话列表或查看统计时可能较慢。',
    'cleanup.hint.market-catalog-served': '下次打开插件市场时可能需要联网重新获取列表。已安装的插件不受影响。',
    'cleanup.hint.market-discovery-legacy': '只清理旧版保存的检查结果。保留当前记录，缺失的信息可能需要联网重新查询。',
    'cleanup.hint.market-logs': '清理后无法再查看这些操作记录。市场设置和待处理的任务会保留。',
    'cleanup.hint.tmp-repo-copies': '这些文件夹可能含有正在编辑的代码。这里只显示占用空间，不会删除。',
    'cleanup.hint.tmp-script-residue': '这些文件可能用于核对测试结果。这里只显示占用空间，不会删除。',
    'cleanup.consequence.restore-plan-orphans': '只删除检查备份时解压的临时文件，保留原备份。下次检查时会重新解压。',
    'cleanup.consequence.projcache-orphans': '只删除找不到对应会话文件夹的缓存，不删除聊天记录。',
    'cleanup.consequence.modelsdev-cache': '删除不再使用的模型列表，保留当前模型和渠道设置。',
    'cleanup.consequence.dsh-cache': '删除超过 24 小时的图片副本。原图和聊天附件会保留，需要时会重新生成副本。',
    'cleanup.consequence.startup-logs': '删除超过 30 天的启动失败记录。之后无法用这些记录排查问题。',
    'cleanup.consequence.plugin-manager-logs': '删除超过 30 天的插件管理记录。插件会保留，但无法再查看这些安装或更新的详情。',
    'cleanup.consequence.pnpm-store-prune': '只清理安装缓存和临时文件，不卸载插件。清理期间请勿安装或更新插件。如果需要离线重装或回退版本，建议取消并保留缓存。',
    'cleanup.consequence.projcache-all': '清理所有会话的显示和统计缓存，保留聊天记录。DSH 需要重新计算这些信息，首次加载可能较慢。',
    'cleanup.consequence.market-catalog-served': '删除本地保存的插件列表。打开市场时可能需要重新下载，缓存也会再次占用空间。',
    'cleanup.consequence.market-discovery-legacy': '删除旧版兼容性检查记录，保留当前记录。缺少的信息可能需要联网重新查询。',
    'cleanup.consequence.market-logs': '删除插件市场的历史操作记录和结果报告，保留设置和待处理任务。',
    'cleanup.consequence.tmp-repo-copies': '只统计开发副本占用的空间，不会删除。',
    'cleanup.consequence.tmp-script-residue': '只统计测试文件占用的空间，不会删除。',
    'cleanup.unavailable.scan-only': '仅统计占用，不提供删除',
    'cleanup.unavailable.active-work': '还有任务正在运行，请等任务结束后重新扫描。',
    'cleanup.unavailable.plugin-operation-running': '插件正在安装或更新，请等操作结束后重新扫描。',
    'cleanup.unavailable.pnpm-missing': '找不到插件安装工具 pnpm，暂时无法清理。',
    'cleanup.itemCount': '{count} 个文件',
    'cleanup.dirCount': '{count} 个文件夹',
    'cleanup.detail.store': '可清理缓存 {orphan} · 临时文件 {tmp} · 正在使用 {referenced}（保留，不计入清理量）',
    'cleanup.detail.profiles': '使用此缓存的环境：{profiles}',
    'cleanup.detail.skipped': '保留最近生成的 {count} 个文件',
    'cleanup.detail.dirs': '{count} 个文件夹 · 最早的副本距今 {hours} 小时',
    'cleanup.selected': '已选 {count} 项 · 预计可释放 {size}',
    'cleanup.preview': '查看清理清单',
    'cleanup.previewing': '正在核对文件…',
    'cleanup.confirm.title': '确认清理',
    'cleanup.confirm.body': '将清理以下 {count} 项，预计释放 {size}。删除后无法撤销，请先核对清单。',
    'cleanup.confirm': '确认清理',
    'cleanup.cancel': '取消',
    'cleanup.committing': '正在清理…',
    'cleanup.result.title': '清理结果',
    'cleanup.result.freed': '预计共释放 {size}',
    'cleanup.result.ok': '已清理约 {size}',
    'cleanup.result.failed': '未完成：{error}',
    'cleanup.result.none': '没有条目被清理。',
    'cleanup.result.partial': '部分项目未完成，请重新扫描后再试。',
    'cleanup.warning.profile-busy': '“{profile}”环境正在安装或更新插件，本次跳过相关文件。',
    'cleanup.warning.store-unreadable': '无法确认“{profile}”环境的插件缓存位置或内容，本次已跳过。',
    'cleanup.error.item-changed': '目标已变化，请重新扫描。',
    'cleanup.error.cleanup-busy': '已有清理任务正在执行。',
    'cleanup.error.delete-failed': '删除未完成，请重新扫描。',
    'cleanup.error.pnpm-failed': '插件安装缓存未清理完，请重新扫描。',
    'cleanup.error.cleanup-nothing-selected': '请先勾选至少一项。',
    'cleanup.error.cleanup-unknown-item': '勾选包含未知条目，请重新扫描。',
    'cleanup.error.cleanup-too-many-items': '一次最多清理 32 项。',
    'cleanup.error.cleanup-item-unavailable': '条目已不存在或已被清理，请重新扫描。',
    'cleanup.error.cleanup-item-changed': '条目在扫描后发生变化，请重新扫描。',
    'cleanup.error.cleanup-rescan-needed': '条目列表已变化，请重新扫描。',
    'cleanup.error.cleanup-plan-unknown': '预览已失效，请重新预览。',
    'cleanup.error.cleanup-plan-expired': '预览已过期（5 分钟），请重新预览。',
    'cleanup.error.active-work': '请等正在运行的任务结束后再清理。',
    'cleanup.error.plugin-operation-running': '插件安装进行中，请稍后再试。',
    'cleanup.error.pnpm-missing': '找不到插件安装工具 pnpm，无法清理安装缓存。',
    'cleanup.error.generic': '操作失败，请重试。',
  },
  en: {
    'tabs.cleanup': 'Space cleanup',
    'cleanup.title': 'Space cleanup',
    'cleanup.target.label': 'Scan target',
    'cleanup.target.system': 'DSH system space',
    'cleanup.target.project': 'Project folder',
    'cleanup.target.projectNamed': 'Project · {name}',
    'cleanup.intro': 'Click Start scan to inspect disk usage and eligible cleanup items. Nothing is selected by default; files are deleted only after confirmation.',
    'cleanup.projectIntro': 'Choose a project folder and click Start scan for a read-only storage breakdown. Nothing is modified or deleted.',
    'cleanup.rescan': 'Start scan',
    'cleanup.clearSelection': 'Clear',
    'cleanup.selectLow': 'Select low risk',
    'cleanup.selectAll': 'Select all',
    'cleanup.details.show': 'Details',
    'cleanup.details.hide': 'Hide',
    'cleanup.disk.failed': 'Storage breakdown unavailable. You can still review cleanup options below.',
    'cleanup.disk.unavailable': 'Filesystem capacity unavailable',
    'cleanup.disk.reserved': '{size} reserved',
    'cleanup.dash.allocated': 'Allocated {size}',
    'cleanup.dash.dirs': '{count} folders',
    'cleanup.dash.diskSummary': '{total} total · {pct}% used',
    'cleanup.dash.total': 'Estimated eligible',
    'cleanup.dash.selectedShort': 'Selected',
    'cleanup.dash.afterShort': 'Remaining',
    'cleanup.dash.note': 'Eligible estimates include available items inside the DSH data directory only, excluding overlaps, protected data and external records. Remaining size is a logical estimate.',
    'cleanup.dash.partial': 'Incomplete scan. Remaining size unavailable.',
    'cleanup.dash.list': 'Cleanup items',
    'cleanup.dash.readonly': 'No eligible items',
    'cleanup.list.summary': '{count} items · est. {size}',
    'cleanup.list.emptyHint': 'Select items above to review cleanup',
    'cleanup.tag.residue': 'Residue',
    'cleanup.tag.store': 'Install cache',
    'cleanup.tag.cache': 'Session cache',
    'cleanup.tag.thirdparty': 'Market',
    'cleanup.tag.tmp': 'View only',
    'cleanup.rank.title': 'Plugin storage ranking',
    'cleanup.rank.byTotal': 'Sort by size',
    'cleanup.rank.byEligible': 'Sort by eligible size',
    'cleanup.rank.install': 'Installed',
    'cleanup.rank.data': 'User data',
    'cleanup.rank.cache': 'Eligible cache',
    'cleanup.rank.history': 'Optional logs',
    'cleanup.rank.note': 'Measured logical sizes including external SSH records. Shared dependencies and links can differ from system totals.',
    'cleanup.plugins.unknown': 'Unmeasured',
    'cleanup.plugins.available': '{size} eligible',
    'cleanup.ai': 'AI space insights · Optional',
    'cleanup.ai.systemTitle': 'AI space insights & cleanup advice (optional)',
    'cleanup.ai.projectTitle': 'AI space insights (read-only · optional)',
    'cleanup.ai.systemInfo': 'Only category totals, file type summaries and eligible cleanup estimates are shared—never paths, filenames or contents. Nothing is deleted automatically; model calls may incur charges.',
    'cleanup.ai.projectInfo': 'Only category and file-type totals are shared—never project names, paths or file contents. Advice is read-only and cannot delete files; model calls may incur charges.',
    'cleanup.ai.projectResult': 'Read-only suggestions · Sizes are not potential savings',
    'cleanup.ai.empty': 'No additional suggestions.',
    'cleanup.ai.partialProject': 'Only the scanned portion is analyzed.',
    'cleanup.ai.recommend': 'Recommended to select {count} item(s) (~{size}): {names}',
    'cleanup.ai.apply': 'Apply recommendations',
    'cleanup.ai.applied': 'Recommendations selected',
    'cleanup.ai.level': 'Reasoning effort',
    'cleanup.ai.default': 'Model default',
    'cleanup.ai.model': 'Choose a model',
    'cleanup.ai.start': 'Analyze',
    'cleanup.ai.again': 'Retry analysis',
    'cleanup.ai.wait': 'Analyzing…',
    'cleanup.ai.fail': 'Analysis unavailable. Retry or continue manually.',
    'cleanup.ai.retry': 'Reload models',
    'cleanup.ai.log': 'Analysis log',
    'cleanup.ai.stats': '{seconds}s · {reasoning} reasoning chars · {chars} text chars · {budget} token limit · {finish}',
    'cleanup.ai.collect': 'Preparing storage summary',
    'cleanup.ai.waiting': 'Waiting for model',
    'cleanup.ai.thinking': 'Reasoning',
    'cleanup.ai.writing': 'Generating advice',
    'cleanup.ai.parsing': 'Parsing response',
    'cleanup.ai.complete': 'Analysis complete',
    'cleanup.ai.error.effort': 'Unsupported reasoning effort. Reload models.',
    'cleanup.ai.error.model': 'Model unavailable. Reload models.',
    'cleanup.ai.error.stale': 'Scan expired. Run Start scan first.',
    'cleanup.ai.error.busy': 'Analysis already running. Try again later.',
    'cleanup.ai.error.quota': 'Insufficient quota. Check your balance or switch models.',
    'cleanup.ai.error.limit': 'Rate limited. Retry later.',
    'cleanup.ai.error.auth': 'Authentication failed. Check provider settings.',
    'cleanup.ai.error.budget': 'Output limit reached. Reduce reasoning effort or switch models.',
    'cleanup.ai.error.reasoning': 'Only reasoning was returned. Try a lower effort.',
    'cleanup.ai.error.empty': 'No text returned.',
    'cleanup.ai.error.format': 'Invalid response format. Retry analysis.',
    'cleanup.ai.error.timeout': 'Model timed out. Reduce effort or retry later.',
    'cleanup.ai.error.provider': 'Model request failed. Check provider status or switch models.',
    'cleanup.risk.low': 'Low risk',
    'cleanup.risk.review': 'Review',
    'cleanup.risk.keep': 'Protected',
    'cleanup.risk.unknown': 'Unverified',
    'cleanup.scan.loading': 'Scanning…',
    'cleanup.scan.failed': 'Scan failed',
    'cleanup.empty': 'Nothing to clean up was found.',
    'cleanup.scannedAt': 'Scanned at {time}',
    'cleanup.scannedAtCached': 'Last scan {time} (saved)',
    'cleanup.history.title': 'Storage history comparison',
    'cleanup.history.count': '{count} saved snapshots',
    'cleanup.history.baseline': 'Compare against',
    'cleanup.history.prev': 'Previous · {time} ({size})',
    'cleanup.history.entry': '{time} ({size})',
    'cleanup.history.total': 'Total size',
    'cleanup.history.eligible': 'Cleanable size',
    'cleanup.history.files': 'File count',
    'cleanup.history.same': 'No change',
    'cleanup.history.noDiff': 'No noticeable storage changes compared to the selected snapshot.',
    'cleanup.history.categories': 'Category changes',
    'cleanup.history.folders': 'Top-level folder changes',
    'cleanup.history.trend': 'Recent scans (click a bar to compare)',
    'cleanup.history.current': 'Current',
    'cleanup.history.vsPrev': 'vs prev {delta}',
    'cleanup.group.residue': 'Temporary files and old records',
    'cleanup.group.store': 'Plugin installation cache',
    'cleanup.group.cache': 'Session cache',
    'cleanup.group.thirdparty': 'Third-party plugin cache (dshmarket)',
    'cleanup.group.tmp': 'Temporary development files (view only)',
    'cleanup.item.restore-plan-orphans': 'Temporary files from backup checks',
    'cleanup.item.projcache-orphans': 'Cache with no matching session',
    'cleanup.item.modelsdev-cache': 'Old model list',
    'cleanup.item.dsh-cache': 'Copies of images sent to models',
    'cleanup.item.startup-logs': 'DSH startup error logs',
    'cleanup.item.plugin-manager-logs': 'Plugin installation and update logs',
    'cleanup.item.pnpm-store-prune': 'Cached plugin installation files',
    'cleanup.item.projcache-all': 'Display and statistics cache for all sessions',
    'cleanup.item.market-catalog-served': 'Cached plugin list',
    'cleanup.item.market-discovery-legacy': 'Old plugin compatibility records',
    'cleanup.item.market-logs': 'Plugin market activity logs',
    'cleanup.item.tmp-repo-copies': 'Possible development copies of this plugin',
    'cleanup.item.tmp-script-residue': 'Test screenshots and temporary files',
    'cleanup.hint.restore-plan-orphans': 'Left over from unpacking backups for inspection. Cleaning keeps your backup archives and sessions.',
    'cleanup.hint.projcache-orphans': 'No matching session folder was found. Cleaning removes only cached data, not conversations.',
    'cleanup.hint.modelsdev-cache': 'This list is no longer used. Your models and provider settings stay unchanged.',
    'cleanup.hint.dsh-cache': 'Only copies older than 24 hours are removed. Original images and chat attachments are kept.',
    'cleanup.hint.startup-logs': 'You will lose these error details. Keep them if you are investigating startup issues.',
    'cleanup.hint.plugin-manager-logs': 'You will lose the details of these operations. Installed plugins and settings are kept.',
    'cleanup.hint.pnpm-store-prune': 'Removes cached downloads and temporary files without uninstalling plugins or changing settings. Installing, updating or rolling back later may require downloading some files again.',
    'cleanup.hint.projcache-all': 'Includes cache entries without a matching session. Conversations are kept. The session list and statistics may load more slowly next time.',
    'cleanup.hint.market-catalog-served': 'The market may need to download the list again next time. Installed plugins are unaffected.',
    'cleanup.hint.market-discovery-legacy': 'Only older copies of compatibility checks are removed. Current records are kept. Missing details may need an online lookup.',
    'cleanup.hint.market-logs': 'You will lose this activity history. Market settings and pending tasks are kept.',
    'cleanup.hint.tmp-repo-copies': 'These folders may contain work in progress. Their size is shown for reference only.',
    'cleanup.hint.tmp-script-residue': 'These files may be needed to review test results. Their size is shown for reference only.',
    'cleanup.consequence.restore-plan-orphans': 'Removes unpacked copies, not the backup archives. The next check will unpack them again.',
    'cleanup.consequence.projcache-orphans': 'Removes cached entries without matching session folders. Conversations are kept.',
    'cleanup.consequence.modelsdev-cache': 'Removes the unused list. Current models and provider settings are kept.',
    'cleanup.consequence.dsh-cache': 'Removes image copies older than 24 hours. Originals and attachments are kept. Copies can be recreated.',
    'cleanup.consequence.startup-logs': 'Deletes startup errors older than 30 days. These logs will no longer be available for troubleshooting.',
    'cleanup.consequence.plugin-manager-logs': 'Deletes plugin management logs older than 30 days. Plugins are kept, but the operation details will be lost.',
    'cleanup.consequence.pnpm-store-prune': 'Removes cached installation files and temporary data, not installed plugins. Do not install or update plugins during cleanup. Keep the cache if you may need to reinstall or roll back offline.',
    'cleanup.consequence.projcache-all': 'Clears display and statistics caches for all sessions, not conversations. The first load may take longer while DSH rebuilds them.',
    'cleanup.consequence.market-catalog-served': 'Deletes the local plugin list. The market may download and cache it again when opened.',
    'cleanup.consequence.market-discovery-legacy': 'Deletes older compatibility checks and keeps current records. Missing details may need an online lookup.',
    'cleanup.consequence.market-logs': 'Deletes past market activity and reports. Settings and pending tasks are kept.',
    'cleanup.consequence.tmp-repo-copies': 'Development copies are measured only, never deleted.',
    'cleanup.consequence.tmp-script-residue': 'Test files are measured only, never deleted.',
    'cleanup.unavailable.scan-only': 'Size only; deletion not available',
    'cleanup.unavailable.active-work': 'Wait for running tasks to finish, then scan again.',
    'cleanup.unavailable.plugin-operation-running': 'Wait for plugin installation or updates to finish, then rescan.',
    'cleanup.unavailable.pnpm-missing': 'The package manager (pnpm) is unavailable. This cache cannot be cleared now.',
    'cleanup.itemCount': '{count} files',
    'cleanup.dirCount': '{count} folders',
    'cleanup.detail.store': 'Unused cache: {orphan} · Temporary files: {tmp} · In use: {referenced} (kept, not included in estimate)',
    'cleanup.detail.profiles': 'Used by: {profiles}',
    'cleanup.detail.skipped': 'Keeping {count} newer files',
    'cleanup.detail.dirs': '{count} folders · Oldest copy: {hours} hours ago',
    'cleanup.selected': '{count} selected · Estimated space to free: {size}',
    'cleanup.preview': 'Review cleanup',
    'cleanup.previewing': 'Checking files…',
    'cleanup.confirm.title': 'Confirm cleanup',
    'cleanup.confirm.body': 'Cleaning these {count} items could free about {size}. Check the list first. Deletion cannot be undone.',
    'cleanup.confirm': 'Confirm cleanup',
    'cleanup.cancel': 'Cancel',
    'cleanup.committing': 'Cleaning up…',
    'cleanup.result.title': 'Cleanup result',
    'cleanup.result.freed': 'Estimated total freed: {size}',
    'cleanup.result.ok': 'Cleaned about {size}',
    'cleanup.result.failed': 'Incomplete: {error}',
    'cleanup.result.none': 'Nothing was cleaned.',
    'cleanup.result.partial': 'Some items were not fully cleaned. Rescan and try again.',
    'cleanup.warning.profile-busy': 'A plugin operation is running in “{profile}”. Related files were skipped.',
    'cleanup.warning.store-unreadable': 'Could not verify the plugin cache location or contents for “{profile}”. It was skipped.',
    'cleanup.error.item-changed': 'Targets changed. Rescan before retrying.',
    'cleanup.error.cleanup-busy': 'Another cleanup is in progress.',
    'cleanup.error.delete-failed': 'Deletion incomplete. Rescan before retrying.',
    'cleanup.error.pnpm-failed': 'The installation cache was not fully cleaned. Rescan to check what remains.',
    'cleanup.error.cleanup-nothing-selected': 'Select at least one item first.',
    'cleanup.error.cleanup-unknown-item': 'The selection contains an unknown item; rescan.',
    'cleanup.error.cleanup-too-many-items': 'At most 32 items per cleanup.',
    'cleanup.error.cleanup-item-unavailable': 'An item no longer exists or was already cleaned; rescan.',
    'cleanup.error.cleanup-item-changed': 'An item changed after the scan; rescan.',
    'cleanup.error.cleanup-rescan-needed': 'The item list changed; rescan.',
    'cleanup.error.cleanup-plan-unknown': 'The preview is no longer valid; preview again.',
    'cleanup.error.cleanup-plan-expired': 'The preview expired (5 minutes); preview again.',
    'cleanup.error.active-work': 'Wait for running tasks to finish before cleaning.',
    'cleanup.error.plugin-operation-running': 'A plugin install is in progress; try again later.',
    'cleanup.error.pnpm-missing': 'The package manager (pnpm) is unavailable. Installation files cannot be cleaned.',
    'cleanup.error.generic': 'The operation failed; try again.',
  },
}

function createSpaceCleanup({ rpcCall, useTranslation, SvcPageHeader, SvcSectionHeader }) {
  const { StorageReport, useProjectSpace } = createProjectSpace({ rpcCall, useTranslation })
  const { useState, useEffect } = React
  const baseId = (id) => String(id).replace(/:\d+$/, '')
  const formatSize = (bytes) => {
    const value = Number(bytes) || 0
    if (value >= 1024 ** 4) return (value / 1024 ** 4).toFixed(2) + ' TB'
    if (value < 1024) return value + ' B'
    if (value < 1024 * 1024) return (Math.round(value / 102.4) / 10) + ' KB'
    if (value < 1024 * 1024 * 1024) return (Math.round(value / (1024 * 1024) * 10) / 10) + ' MB'
    return (Math.round(value / (1024 * 1024 * 1024) * 10) / 10) + ' GB'
  }
  const formatCount = (value) => String(Math.max(0, Math.trunc(Number(value) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const errorMessage = (translate, code) => {
    const key = 'cleanup.error.' + String(code || '')
    const text = translate(key)
    return text === key ? translate('cleanup.error.generic') : text
  }

  const h = React.createElement
  const palette = { low: ['#159669', '✓'], review: ['#d68b12', '△'], keep: ['#dc5252', '◆'], unknown: ['#8994a4', '?'] }
  const itemRisk = item => item.available === false ? 'unknown' : ['modelsdev-cache', 'market-catalog-served', 'market-discovery-legacy', 'projcache-orphans'].includes(baseId(item.id)) ? 'low' : 'review'
  function risk(t, level) {
    const [color, symbol] = palette[level] || palette.review
    return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, fontWeight: 550, borderRadius: 10, padding: '1px 6px', background: color + '1c', whiteSpace: 'nowrap' } },
      h('b', { 'aria-hidden': true, style: { color, fontSize: 12 } }, symbol), t('cleanup.risk.' + (palette[level] ? level : 'review')))
  }
  function tag(label) {
    return h('span', { style: { display: 'inline-flex', alignItems: 'center', fontSize: 11, borderRadius: 10, padding: '1px 6px', background: 'var(--dsh-svc-page-bg)', border: '1px solid var(--dsh-svc-border)', color: 'var(--dsh-svc-text-muted)', whiteSpace: 'nowrap' } }, label)
  }

  const sumBytes = rows => rows.reduce((sum, row) => sum + (row.bytes || 0), 0)
  const lineStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }
  function bar(parts, total, height = 6) {
    return h('div', { 'aria-hidden': true, style: { display: 'flex', height, overflow: 'hidden', borderRadius: height, background: 'var(--dsh-svc-border)' } },
      parts.map(([bytes, color], i) => h('span', { key: i, style: { width: (total ? Math.min(100, 100 * bytes / total) : 0) + '%', background: color } })))
  }

  function formatSignedSize(delta) {
    const value = Number(delta) || 0
    if (value === 0) return '0 B'
    return (value > 0 ? '+' : '-') + formatSize(Math.abs(value))
  }
  function formatSignedCount(delta) {
    const value = Math.trunc(Number(delta) || 0)
    if (value === 0) return '0'
    return (value > 0 ? '+' : '-') + formatCount(Math.abs(value))
  }
  function deltaBadge(t, delta, formatter = formatSignedSize, suffix = '') {
    const value = Number(delta) || 0
    const color = value === 0 ? '#8994a4' : value < 0 ? '#159669' : '#d68b12'
    const text = value === 0 ? t('cleanup.history.same') : formatter(value) + suffix
    return h('span', {
      style: { display: 'inline-flex', alignItems: 'center', fontSize: 11, fontWeight: 600, fontVariantNumeric: 'tabular-nums', borderRadius: 10, padding: '1px 6px', background: color + '1c', color, whiteSpace: 'nowrap' },
    }, text)
  }

  function HistoryCompare({ system, scannedAt, eligibleTotal, history, baselineIndex, onBaselineChange, hint }) {
    const t = useTranslation()
    if (!system || !Array.isArray(history) || history.length === 0) return null
    const safeIndex = baselineIndex >= 0 && baselineIndex < history.length ? baselineIndex : 0
    const baseline = history[safeIndex]
    if (!baseline) return null

    const currentBytes = Math.max(0, Number(system.bytes) || 0)
    const currentFiles = Math.max(0, Number(system.files) || 0)
    const bytesDelta = currentBytes - (Number(baseline.bytes) || 0)
    const pctText = baseline.bytes > 0 && bytesDelta !== 0 ? ` (${bytesDelta > 0 ? '+' : ''}${Math.round((bytesDelta / baseline.bytes) * 100)}%)` : ''
    const eligibleDelta = (Number(eligibleTotal) || 0) - (Number(baseline.eligibleBytes) || 0)
    const filesDelta = currentFiles - (Number(baseline.files) || 0)

    const currentCategories = {}
    for (const entry of (system.categories || [])) {
      if (entry && typeof entry.name === 'string') currentCategories[entry.name] = Number(entry.bytes) || 0
    }
    const baseCategories = baseline.categories || {}
    const categoryNames = [...new Set([...Object.keys(currentCategories), ...Object.keys(baseCategories)])]
    const categoryDiffs = categoryNames
      .map(name => ({ name, before: Number(baseCategories[name]) || 0, after: Number(currentCategories[name]) || 0, delta: (Number(currentCategories[name]) || 0) - (Number(baseCategories[name]) || 0) }))
      .filter(row => row.delta !== 0)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 6)

    const currentFolders = {}
    for (const child of (system.tree?.children || [])) {
      if (child && typeof child.name === 'string') currentFolders[child.name] = Number(child.bytes) || 0
    }
    const baseFolders = baseline.folders || {}
    const folderNames = [...new Set([...Object.keys(currentFolders), ...Object.keys(baseFolders)])]
    const folderDiffs = folderNames
      .map(name => ({ name, before: Number(baseFolders[name]) || 0, after: Number(currentFolders[name]) || 0, delta: (Number(currentFolders[name]) || 0) - (Number(baseFolders[name]) || 0) }))
      .filter(row => row.delta !== 0)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 6)

    const categoryLabel = (name) => {
      const key = 'project.category.' + name
      const text = t(key)
      return text === key ? name : text
    }
    const shortTime = (iso) => {
      const date = new Date(iso)
      return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleString()
    }

    // 迷你趋势条：按时间从旧到新展示最近最多 11 条历史 + 本次
    const trendHistory = history.slice(0, 11).map((entry, idx) => ({ ...entry, historyIndex: idx })).reverse()
    const trendPoints = [...trendHistory, { scannedAt: scannedAt || '', bytes: currentBytes, current: true }]
    const maxTrendBytes = trendPoints.reduce((max, p) => Math.max(max, Number(p.bytes) || 0), 1)

    const surface = svcSurfaceStyle()
    const metricCell = { padding: '8px 10px', borderRadius: 8, background: 'var(--dsh-svc-page-bg)', border: '1px solid var(--dsh-svc-border)', minWidth: 0, display: 'grid', gap: 3 }
    const diffList = (rows, labelFn, prefix) => h('div', { style: { display: 'grid', gap: 4, minWidth: 0 } },
      rows.map(row => h('div', { key: row.name, 'data-testid': prefix + row.name, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12, padding: '3px 0', borderBottom: '1px solid var(--dsh-svc-border)' } },
        h('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, labelFn(row.name)),
        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, flex: '0 0 auto', fontVariantNumeric: 'tabular-nums' } },
          h('span', { style: { color: 'var(--dsh-svc-text-muted)', fontSize: 11 } }, formatSize(row.before), ' → ', formatSize(row.after)),
          deltaBadge(t, row.delta)))))

    return h('section', { 'data-testid': 'cleanup-history-compare', style: { ...surface, padding: '12px 14px', marginBottom: '10px', minWidth: 0 } },
      h('div', { style: { ...lineStyle, marginBottom: 10 } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 13 } }, t('cleanup.history.title')),
          h('span', { style: { ...hint, margin: 0 } }, t('cleanup.history.count', { count: history.length }))),
        h('select', {
          'aria-label': t('cleanup.history.baseline'),
          'data-testid': 'cleanup-history-baseline',
          value: String(safeIndex),
          onChange: e => onBaselineChange(Number(e.target.value)),
          style: { maxWidth: '100%', background: 'var(--dsh-svc-content-bg)', color: 'inherit', borderRadius: 7, padding: '4px 8px', border: '1px solid var(--dsh-svc-border)', fontSize: 12 },
        }, history.map((entry, idx) => h('option', { key: entry.scannedAt + '-' + idx, value: String(idx) },
          t(idx === 0 ? 'cleanup.history.prev' : 'cleanup.history.entry', { time: shortTime(entry.scannedAt), size: formatSize(entry.bytes) }))))),
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 8 } },
        h('div', { style: metricCell, 'data-testid': 'history-delta-bytes' },
          h('div', { style: { ...hint, margin: 0, fontSize: 11 } }, t('cleanup.history.total')),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            deltaBadge(t, bytesDelta, formatSignedSize, pctText),
            h('span', { style: { fontSize: 11, color: 'var(--dsh-svc-text-muted)', fontVariantNumeric: 'tabular-nums' } }, formatSize(baseline.bytes), ' → ', formatSize(currentBytes)))),
        h('div', { style: metricCell, 'data-testid': 'history-delta-eligible' },
          h('div', { style: { ...hint, margin: 0, fontSize: 11 } }, t('cleanup.history.eligible')),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            deltaBadge(t, eligibleDelta),
            h('span', { style: { fontSize: 11, color: 'var(--dsh-svc-text-muted)', fontVariantNumeric: 'tabular-nums' } }, formatSize(baseline.eligibleBytes), ' → ', formatSize(eligibleTotal)))),
        h('div', { style: metricCell, 'data-testid': 'history-delta-files' },
          h('div', { style: { ...hint, margin: 0, fontSize: 11 } }, t('cleanup.history.files')),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            deltaBadge(t, filesDelta, formatSignedCount),
            h('span', { style: { fontSize: 11, color: 'var(--dsh-svc-text-muted)', fontVariantNumeric: 'tabular-nums' } }, formatCount(baseline.files), ' → ', formatCount(currentFiles))))),
      categoryDiffs.length === 0 && folderDiffs.length === 0
        ? h('p', { style: { ...hint, marginTop: 8, marginBottom: 0 } }, t('cleanup.history.noDiff'))
        : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(240px,100%),1fr))', gap: 12, marginTop: 10 } },
            categoryDiffs.length > 0 ? h('div', { style: { minWidth: 0 } },
              h('div', { style: { fontSize: 11, fontWeight: 650, color: 'var(--dsh-svc-text-muted)', marginBottom: 4 } }, t('cleanup.history.categories')),
              diffList(categoryDiffs, categoryLabel, 'history-cat-')) : null,
            folderDiffs.length > 0 ? h('div', { style: { minWidth: 0 } },
              h('div', { style: { fontSize: 11, fontWeight: 650, color: 'var(--dsh-svc-text-muted)', marginBottom: 4 } }, t('cleanup.history.folders')),
              diffList(folderDiffs, name => name, 'history-folder-')) : null),
      trendPoints.length >= 2 ? h('div', { style: { marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--dsh-svc-border)' } },
        h('div', { style: { ...hint, margin: '0 0 6px', fontSize: 11 } }, t('cleanup.history.trend')),
        h('div', { 'data-testid': 'cleanup-history-trend', style: { display: 'flex', alignItems: 'flex-end', gap: 4, height: 42 } },
          trendPoints.map((point, idx) => {
            const pct = Math.max(12, Math.round(((Number(point.bytes) || 0) / maxTrendBytes) * 100))
            const isSelected = !point.current && point.historyIndex === safeIndex
            const label = (point.current ? t('cleanup.history.current') : shortTime(point.scannedAt)) + ' · ' + formatSize(point.bytes)
            const barStyle = {
              flex: '1 1 0',
              minWidth: 10,
              maxWidth: 44,
              height: pct + '%',
              borderRadius: '4px 4px 2px 2px',
              border: isSelected ? '2px solid var(--dsh-svc-brand)' : '1px solid transparent',
              background: point.current ? 'var(--dsh-svc-brand)' : isSelected ? '#518ded55' : 'var(--dsh-svc-border)',
              cursor: point.current ? 'default' : 'pointer',
              padding: 0,
            }
            return point.current
              ? h('div', { key: 'cur', title: label, 'aria-label': label, style: barStyle })
              : h('button', { key: point.scannedAt + '-' + idx, type: 'button', title: label, 'aria-label': label, 'data-testid': 'history-trend-' + point.historyIndex, onClick: () => onBaselineChange(point.historyIndex), style: barStyle })
          }))) : null)
  }

  function PluginRanking({ plugins, items, hint }) {
    const t = useTranslation()
    const [open, setOpen] = useState(false)
    const [sort, setSort] = useState('byTotal')
    if (!plugins.length) return null
    const colors = ['#518ded', '#9775da', palette.low[0], palette.review[0]]
    const labels = ['install', 'data', 'cache', 'history'].map(key => t('cleanup.rank.' + key))
    const rows = plugins.map(row => {
      const related = items.filter(i => i.available !== false && row.cleanupIds.includes(i.id))
      const cache = sumBytes(related.filter(i => !i.id.endsWith('-logs')))
      const history = sumBytes(related) - cache
      const measured = (row.dataBytes ?? 0) + (row.recordBytes ?? 0) + row.cacheBytes + row.logBytes
      const parts = [row.installBytes ?? 0, Math.max(0, measured - history - cache), cache, history]
      return { name: row.name, parts, total: parts.reduce((a, b) => a + b, 0), eligible: cache + history, linked: row.installBytes === null }
    }).sort((a, b) => (sort === 'byEligible' ? b.eligible - a.eligible : 0) || b.total - a.total || a.name.localeCompare(b.name))
    const max = rows.reduce((n, row) => Math.max(n, row.total), 0)
    return h('section', { style: { padding: '10px 0', minWidth: 0 }, 'data-testid': 'cleanup-plugin-ranking' },
      h('div', { style: lineStyle },
        h('button', { type: 'button', 'data-testid': 'cleanup-plugin-ranking-toggle', 'aria-expanded': open, onClick: () => setOpen(v => !v), style: { border: 0, padding: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit', fontSize: 13, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 5 } },
          (open ? '▾ ' : '▸ ') + t('cleanup.rank.title') + ' · ' + rows.length),
        open ? h('select', { 'aria-label': t('cleanup.rank.title'), 'data-testid': 'cleanup-rank-sort', value: sort, onChange: e => setSort(e.target.value), style: { background: 'var(--dsh-svc-content-bg)', color: 'inherit', borderRadius: 6, padding: '4px 8px', border: '1px solid var(--dsh-svc-border)', fontSize: 12 } },
          ['byTotal', 'byEligible'].map(key => h('option', { key, value: key }, t('cleanup.rank.' + key)))) : null),
      open ? h('div', { style: { marginTop: 8 } },
        h('p', { style: { ...hint, margin: '0 0 8px' } }, t('cleanup.rank.note')),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 10, ...hint, margin: '0 0 8px' } },
          labels.map((label, i) => h('span', { key: label }, h('b', { style: { color: colors[i] } }, '● '), label))),
        rows.map(row => h('div', { key: row.name, 'data-testid': 'cleanup-ranked-' + row.name, style: { padding: '8px 0', borderTop: '1px solid var(--dsh-svc-border)' } },
          h('div', { style: { ...lineStyle, fontSize: 12, marginBottom: 5, overflowWrap: 'anywhere' } },
            h('strong', null, row.name), h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, row.total || !row.linked ? formatSize(row.total) : t('cleanup.plugins.unknown'), row.eligible ? ' · ' + t('cleanup.plugins.available', { size: formatSize(row.eligible) }) : '')),
          bar(row.parts.map((bytes, i) => [bytes, colors[i]]), max, 6),
          h('div', { style: hint }, row.parts.map((bytes, i) => bytes ? labels[i] + ' ' + formatSize(bytes) : i === 0 && row.linked ? t('cleanup.plugins.unknown') : '').filter(Boolean).join(' · '))))) : null)
  }

  function SystemDashboard({ system, scannedAt, items, selectedItems, plugins, history, baselineIndex, onBaselineChange, hint, middleSlot }) {
    const t = useTranslation()
    if (!system) return null
    // 全部投影缓存已经覆盖孤儿部分，仅扣除重复字节数以保留估算口径。
    const inside = item => item.available !== false && item.group !== 'tmp' && !!item.folder
    const candidates = items.filter(inside)
    const orphans = candidates.find(item => item.id === 'projcache-orphans')?.bytes ?? 0
    const eligible = candidates.map(item => item.id === 'projcache-all' ? { ...item, bytes: Math.max(0, item.bytes - orphans) } : item)
    const total = sumBytes(eligible)
    const selected = sumBytes(selectedItems.filter(inside))
    const remaining = system.incomplete || selected > system.bytes ? null : system.bytes - selected
    const prevEntry = Array.isArray(history) && history.length > 0 ? history[0] : null
    const prevDelta = prevEntry ? (Number(system.bytes) || 0) - (Number(prevEntry.bytes) || 0) : null
    const { disk } = system
    const used = disk?.total ? Math.max(0, disk.total - disk.free) : 0
    const reserved = disk?.total ? Math.max(0, disk.free - disk.available) : 0
    const usedPct = disk?.total ? Math.round(100 * used / disk.total) : 0
    const surface = svcSurfaceStyle()
    const statCard = { ...surface, padding: '10px 12px', minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 4 }
    const statValue = { display: 'block', fontSize: 18, lineHeight: 1.25, fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }
    const subHint = { ...hint, margin: 0, fontSize: 11, fontVariantNumeric: 'tabular-nums' }

    const overviewCards = h('div', { 'data-testid': 'project-overview', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 8, marginTop: 10 } },
      h('div', { 'data-testid': 'storage-stat-total', style: statCard },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 } },
          h('span', { style: subHint }, t('project.total')),
          prevDelta !== null ? deltaBadge(t, prevDelta) : null),
        h('strong', { style: statValue }, formatSize(system.bytes)),
        h('div', { style: subHint }, t('cleanup.dash.allocated', { size: formatSize(system.allocated) }))),
      h('div', { 'data-testid': 'storage-stat-eligible', style: statCard },
        h('div', { style: subHint }, t('cleanup.dash.total')),
        h('strong', { style: { ...statValue, color: total > 0 ? 'var(--dsh-svc-brand)' : undefined } }, formatSize(total)),
        h('div', { style: subHint },
          t('cleanup.dash.selectedShort'), ' ', h('strong', { 'data-testid': 'system-selected' }, formatSize(selected)),
          ' · ', t('cleanup.dash.afterShort'), ' ', h('strong', { 'data-testid': 'system-after' }, remaining === null ? '—' : formatSize(remaining)))),
      h('div', { 'data-testid': 'storage-stat-files', style: statCard },
        h('div', { style: subHint }, t('project.files')),
        h('strong', { style: statValue }, formatCount(system.files)),
        h('div', { style: subHint }, t('cleanup.dash.dirs', { count: formatCount(system.dirs) }))),
      h('div', { 'data-testid': disk?.total ? 'cleanup-filesystem' : 'storage-stat-diskFree', style: statCard },
        h('div', { style: subHint }, t('project.diskFree')),
        h('strong', { style: statValue }, disk?.available !== undefined && disk?.available !== null ? formatSize(disk.available) : '—'),
        disk?.total
          ? h('div', { style: { display: 'grid', gap: 4 } },
              bar([[used, '#518ded'], [reserved, '#9b7bf5']], disk.total, 5),
              h('div', { style: subHint }, t('cleanup.dash.diskSummary', { total: formatSize(disk.total), pct: usedPct }),
                reserved ? ' · ' + t('cleanup.disk.reserved', { size: formatSize(reserved) }) : null))
          : h('div', { style: subHint }, t('cleanup.disk.unavailable'))))

    const folderStatus = name => {
      const subset = eligible.filter(item => item.folder === name)
      const bytes = sumBytes(subset)
      return h('span', { style: { ...hint, margin: 0, display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
        bytes ? [risk(t, subset.some(item => itemRisk(item) === 'review') ? 'review' : 'low'), h('span', { key: 'size' }, t('cleanup.plugins.available', { size: formatSize(bytes) }))]
          : ['sessions', 'attachments', 'backups'].includes(name) ? risk(t, 'keep') : t('cleanup.dash.readonly'))
    }

    return h('div', { 'data-testid': 'cleanup-dashboard' },
      h(StorageReport, {
        report: { ...system, eligible: total },
        system: true,
        rightPanel: null,
        folderStatus,
        overviewCards,
        middleSlot: h('div', null,
          h(HistoryCompare, { system, scannedAt, eligibleTotal: total, history, baselineIndex, onBaselineChange, hint }),
          middleSlot),
        extraDetails: plugins.length ? h(PluginRanking, { plugins, items, hint }) : null,
      }),
      h('p', { style: { ...hint, marginTop: 6 } }, t(remaining === null ? 'cleanup.dash.partial' : 'cleanup.dash.note')))
  }

  function SpaceAdvisor({ scanId, hint, onResult, locked, project = false, resultContent = null }) {
    const t = useTranslation()
    const [models, setModels] = useState([])
    const [choice, select] = useState('')
    const [effort, setEffort] = useState('')
    const [reason, setReason] = useState('')
    const [log, setLog] = useState(null)
    const levels = models[choice]?.reasoning?.efforts ?? []
    const [state, update] = useState('idle')
    const busy = state === 'loading' || state === 'running'
    const reset = () => { setEffort(''); setLog(null); setReason('') }
    const load = async () => {
      reset()
      update('loading')
      try {
        const res = await rpcCall('cleanup-models', {})
        if (!res?.ok || !res.value?.models?.length) throw new Error()
        setModels(res.value.models)
        update('ready')
      } catch { update('failed') }
    }
    useEffect(() => {
      if (state !== 'running') return
      let stopped = false, timer
      const poll = async () => {
        try {
          const res = await rpcCall('cleanup-analysis-status', { scanId, project })
          if (!stopped && res?.ok) setLog(res.value)
        } catch { /* Progress must not interrupt analysis. */ }
        if (!stopped) timer = setTimeout(poll, 1200)
      }
      timer = setTimeout(poll, 800)
      return () => { stopped = true; clearTimeout(timer) }
    }, [state, scanId])
    const start = async () => {
      const model = models[choice]
      if (!model || busy) return
      update('running')
      setReason('')
      setLog(null)
      try {
        const res = await rpcCall('cleanup-analyze', { scanId, project, provider: model.provider, model: model.id, ...(effort ? { reasoningEffort: effort } : {}), en: t('cleanup.title') === SPACE_CLEANUP_I18N.en['cleanup.title'] })
        if (!res?.ok) throw new Error(res?.error)
        onResult(res.value)
        update('ready')
      } catch (failure) {
        const code = failure?.message
        if (Object.hasOwn(SPACE_CLEANUP_I18N.en, 'cleanup.ai.error.' + code)) setReason(code)
        update('failed')
      }
      try {
        const res = await rpcCall('cleanup-analysis-status', { scanId, project })
        if (res?.ok && res.value?.ended) setLog(res.value)
      } catch { /* Best effort only. */ }
    }
    return h('details', {
      style: svcSurfaceStyle({ padding: '10px 12px' }),
      'data-testid': project ? 'cleanup-ai-project' : 'cleanup-ai',
      onToggle: e => { if (e.currentTarget.open && state === 'idle') load() },
    },
      h('summary', { style: { cursor: 'pointer', fontWeight: 600, fontSize: 13 } }, '✦ ', t(project ? 'cleanup.ai.projectTitle' : 'cleanup.ai.systemTitle')),
      h('p', { style: { ...hint, margin: '6px 0 8px' } }, t(project ? 'cleanup.ai.projectInfo' : 'cleanup.ai.systemInfo')),
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' } },
        h('select', { 'aria-label': t('cleanup.ai.model'), 'data-testid': project ? 'project-ai-model' : 'cleanup-ai-model', disabled: busy, value: choice, style: { maxWidth: '100%', minWidth: 0, flex: '1 1 180px', padding: 6, borderRadius: 8, border: '1px solid var(--dsh-svc-border)', color: 'var(--dsh-svc-text)', background: 'var(--dsh-svc-content-bg)' }, onChange: e => { select(e.target.value); reset(); update('ready') } },
          h('option', { value: '', disabled: true }, t('cleanup.ai.model')), models.map((m, i) => h('option', { key: i, value: String(i) }, m.provider + ' / ' + m.id))),
        levels.length ? h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, maxWidth: '100%' } }, t('cleanup.ai.level'),
          h('select', { 'data-testid': project ? 'project-ai-effort' : 'cleanup-ai-effort', value: effort, disabled: busy, style: { minWidth: 0, padding: 6, borderRadius: 8, border: '1px solid var(--dsh-svc-border)', color: 'var(--dsh-svc-text)', background: 'var(--dsh-svc-content-bg)' }, onChange: e => { reset(); setEffort(e.target.value); update('ready') } },
            h('option', { value: '' }, t('cleanup.ai.default')), levels.map(level => h('option', { key: level.id, value: level.id }, level.name || level.id)))) : null,
        h('button', { type: 'button', className: svcButtonClass('brandGhost', 'sm'), disabled: busy || locked || !choice || reason === 'stale', onClick: start }, t(state === 'running' ? 'cleanup.ai.wait' : state === 'failed' ? 'cleanup.ai.again' : 'cleanup.ai.start'))),
      busy ? h('progress', { 'aria-label': t('cleanup.ai'), style: { width: '100%', height: 5, marginTop: 8 } }) : null,
      state === 'running' && log ? h('div', { role: 'status', style: hint }, t('cleanup.ai.' + log.phase), ' · ', log.seconds, 's') : null,
      state === 'failed' ? h('div', { role: 'alert', style: { ...hint, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', color: 'var(--dsh-svc-danger)' } },
        h('span', null, t(reason ? 'cleanup.ai.error.' + reason : 'cleanup.ai.fail')),
        !choice || ['model', 'effort'].includes(reason) ? h('button', { type: 'button', className: svcButtonClass('brandGhost', 'sm'), onClick: () => { select(''); setModels([]); load() } }, t('cleanup.ai.retry')) : null) : null,
      log ? h('details', { style: hint }, h('summary', { style: { cursor: 'pointer' } }, t('cleanup.ai.log')), t('cleanup.ai.stats', { ...log, finish: log.finish || '—' }), log.error ? ' · ' + log.error : null) : null,
      resultContent)
  }

  function CleanupSection() {
    const translate = useTranslation()
    const [target, setTarget] = useState('system')
    const [systemAdvice, setSystemAdvice] = useState(null)
    const [projectAdvice, setProjectAdvice] = useState(null)
    const [scan, setScan] = useState({ status: 'idle', items: [], warnings: [], cached: false })
    const [history, setHistory] = useState([])
    const [baselineIndex, setBaselineIndex] = useState(0)
    const [selected, setSelected] = useState(() => new Set())
    const [expanded, setExpanded] = useState(() => new Set())
    const [plan, setPlan] = useState(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState(null)
    const [results, setResults] = useState(null)
    const manualScanStarted = React.useRef(false)

    const projectSpace = useProjectSpace()
    const project = projectSpace.report

    // 进入页面只读取本地已保存的最近扫描记录和历史列表，绝不自动触发磁盘扫描。
    useEffect(() => {
      let stopped = false
      const loadSaved = async () => {
        try {
          const res = await rpcCall('cleanup-history', {})
          if (stopped || manualScanStarted.current || !res?.ok || !res.value) return
          const savedHistory = Array.isArray(res.value.history) ? res.value.history : []
          setHistory(savedHistory)
          setBaselineIndex(0)
          const latest = res.value.latest
          if (latest && typeof latest === 'object') {
            setScan({
              status: 'ready',
              cached: true,
              items: Array.isArray(latest.items) ? latest.items : [],
              warnings: Array.isArray(latest.warnings) ? latest.warnings : [],
              scannedAt: latest.scannedAt,
              plugins: latest.plugins,
              scanId: latest.scanId,
              system: latest.system,
            })
          }
        } catch { /* 旧宿主或无历史记录时保持空态 */ }
      }
      loadSaved()
      return () => { stopped = true }
    }, [])

    const runSystemScan = async () => {
      if (busy || plan || scan.status === 'loading') return
      manualScanStarted.current = true
      setScan({ status: 'loading', items: [], warnings: [], cached: false })
      setError(null)
      setSystemAdvice(null)
      try {
        const res = await rpcCall('cleanup-scan', {})
        if (!res || res.ok === false) throw new Error(res?.error || 'generic')
        setSelected(new Set())
        setExpanded(new Set())
        setPlan(null)
        setResults(null)
        if (Array.isArray(res.value?.history)) {
          setHistory(res.value.history)
          setBaselineIndex(0)
        }
        setScan({ status: 'ready', cached: false, items: Array.isArray(res.value?.items) ? res.value.items : [], warnings: Array.isArray(res.value?.warnings) ? res.value.warnings : [], scannedAt: res.value?.scannedAt, plugins: res.value?.plugins, scanId: res.value?.scanId, system: res.value?.system })
      } catch (failure) {
        setScan({ status: 'failed', items: [], warnings: [], cached: false })
        setError(errorMessage(translate, failure?.message))
      }
    }

    const onPrimaryScanClick = () => {
      if (target === 'system') {
        runSystemScan()
        return
      }
      if (projectSpace.busy) return
      if (projectSpace.selected) projectSpace.begin(projectSpace.selected)
      else projectSpace.loadFolders()
    }

    const toggle = (id) => {
      setSelected((previous) => {
        const next = new Set(previous)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    }
    const toggleDetails = (id) => {
      setExpanded((previous) => {
        const next = new Set(previous)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    }

    // 主清单只展示真正可管理的系统/插件缓存项（不含只读 /tmp 临时目录）。
    const mainItems = scan.items
      .filter(item => item.group !== 'tmp')
      .sort((a, b) => Number(b.available !== false) - Number(a.available !== false) || (Number(b.bytes) || 0) - (Number(a.bytes) || 0) || a.id.localeCompare(b.id))
    const selectedItems = mainItems.filter((item) => selected.has(item.id) && item.available !== false && !(item.id === 'projcache-orphans' && selected.has('projcache-all')))
    const selectedBytes = selectedItems.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0)

    const preview = async () => {
      if (selectedItems.length === 0 || busy) return
      setBusy(true)
      setError(null)
      try {
        const res = await rpcCall('cleanup-plan', { ids: selectedItems.map((item) => item.id) })
        if (!res || res.ok === false) throw new Error(res?.error || 'generic')
        setPlan(res.value)
      } catch (failure) {
        setError(errorMessage(translate, failure?.message))
      } finally {
        setBusy(false)
      }
    }
    const commit = async () => {
      if (plan === null || busy) return
      setBusy(true)
      setError(null)
      try {
        const res = await rpcCall('cleanup-commit', { planId: plan.planId })
        if (!res || res.ok === false) throw new Error(res?.error || 'generic')
        setResults(res.value.results ?? [])
        setPlan(null)
        setSelected(new Set())
        setExpanded(new Set())
        setSystemAdvice(null)
        setScan({ status: 'idle', items: [], warnings: [] })
      } catch (failure) {
        setError(errorMessage(translate, failure?.message))
        setPlan(null)
      } finally {
        setBusy(false)
      }
    }

    const card = svcCardStyle()
    const surface = svcSurfaceStyle()
    const hint = { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '4px', lineHeight: 1.5, overflowWrap: 'anywhere' }
    const sectionTitle = { fontSize: '14px', fontWeight: 700, margin: 0, color: 'var(--dsw-alias-label-primary)' }

    const detailText = (item) => {
      const detail = item.detail ?? {}
      const parts = []
      if (item.kind === 'pnpm-prune') parts.push(translate('cleanup.detail.store', { orphan: formatSize(detail.orphanBytes), referenced: formatSize(detail.referencedBytes), tmp: formatSize(detail.tmpBytes) }))
      else if (item.id === 'restore-plan-orphans') parts.push(translate('cleanup.detail.dirs', { count: detail.directories ?? 0, hours: detail.oldestAgeHours ?? 0 }))
      else parts.push(translate('cleanup.itemCount', { count: item.count ?? 0 }))
      if (typeof detail.skipped === 'number' && detail.skipped > 0) parts.push(translate('cleanup.detail.skipped', { count: detail.skipped }))
      if (typeof detail.profiles === 'string' && detail.profiles !== '') parts.push(translate('cleanup.detail.profiles', { profiles: detail.profiles }))
      return parts.join(' · ')
    }
    const shortSummary = (item) => {
      const detail = item.detail ?? {}
      if (item.available === false) return translate('cleanup.unavailable.' + (item.unavailableReason || 'active-work'))
      if (item.kind === 'pnpm-prune') return translate('cleanup.detail.store', { orphan: formatSize(detail.orphanBytes), referenced: formatSize(detail.referencedBytes), tmp: formatSize(detail.tmpBytes) })
      if (item.id === 'restore-plan-orphans') return translate('cleanup.detail.dirs', { count: detail.directories ?? 0, hours: detail.oldestAgeHours ?? 0 })
      return translate('cleanup.itemCount', { count: item.count ?? 0 })
    }
    const groupTagLabel = (item) => {
      const key = 'cleanup.tag.' + (item.group || 'residue')
      const text = translate(key)
      return text === key ? '' : text
    }

    const plugins = scan.plugins?.rows ?? []
    const eligibleItems = mainItems.filter(item => item.available !== false)
    const eligibleIds = eligibleItems.map(item => item.id)
    const lowRiskIds = eligibleItems.filter(item => itemRisk(item) === 'low').map(item => item.id)
    const allEligibleSelected = eligibleIds.length > 0 && eligibleIds.every(id => selected.has(id))
    const maxItemBytes = mainItems.reduce((max, item) => Math.max(max, Number(item.bytes) || 0), 0)
    const eligibleOrphans = eligibleItems.find(item => item.id === 'projcache-orphans')?.bytes ?? 0
    const eligibleTotalBytes = eligibleItems.reduce((sum, item) => sum + (item.id === 'projcache-all' ? Math.max(0, (item.bytes || 0) - eligibleOrphans) : (item.bytes || 0)), 0)

    const renderCompactRow = (item) => {
      const disabled = item.available === false
      const checked = selected.has(item.id) && !disabled
      const isOpen = expanded.has(item.id)
      const level = itemRisk(item)
      const [barColor] = palette[level] || palette.review
      const categoryLabel = groupTagLabel(item)
      const widthPct = maxItemBytes > 0 ? Math.max(2, Math.min(100, ((Number(item.bytes) || 0) / maxItemBytes) * 100)) : 0
      return h('div', {
        key: item.id,
        className: 'dshsvc-cleanup-row',
        'data-testid': 'cleanup-item-' + item.id,
        style: {
          borderTop: '1px solid var(--dsh-svc-border)',
          padding: '11px 14px',
          opacity: disabled ? 0.56 : 1,
          background: checked ? 'rgba(81,141,237,0.10)' : undefined,
          boxShadow: checked ? 'inset 3px 0 0 var(--dsh-svc-brand)' : undefined,
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '10px', minWidth: 0 } },
          h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: '10px', flex: '1 1 auto', minWidth: 0, cursor: disabled ? 'not-allowed' : 'pointer' } },
            h('input', { type: 'checkbox', 'data-testid': 'cleanup-check-' + item.id, checked, disabled: disabled || busy, onChange: () => toggle(item.id), style: { marginTop: '3px', width: '15px', height: '15px', flex: '0 0 auto', accentColor: 'var(--dsh-svc-brand)', cursor: disabled ? 'not-allowed' : 'pointer' } }),
            h('span', { style: { minWidth: 0, flex: '1 1 auto', display: 'grid', gap: '4px', overflowWrap: 'anywhere' } },
              h('span', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: '13px', fontWeight: 650, color: 'var(--dsh-svc-text)' } },
                h('span', null, translate('cleanup.item.' + baseId(item.id))),
                risk(translate, level),
                categoryLabel ? tag(categoryLabel) : null),
              h('span', {
                role: disabled ? 'status' : undefined,
                'data-testid': 'cleanup-summary-' + item.id,
                style: { ...hint, margin: 0, fontSize: '12px', color: disabled ? 'var(--dsh-svc-warning)' : 'var(--dsh-svc-text-muted)' },
              }, shortSummary(item)),
              h('span', { 'aria-hidden': true, style: { display: 'flex', height: '4px', marginTop: '2px', overflow: 'hidden', borderRadius: '4px', background: 'var(--dsh-svc-border)' } },
                h('span', { style: { width: widthPct + '%', background: barColor, borderRadius: '4px', opacity: checked ? 1 : 0.72 } })))),
          h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px', flex: '0 0 auto' } },
            h('span', { 'data-testid': 'cleanup-bytes-' + item.id, style: { fontVariantNumeric: 'tabular-nums', fontWeight: 700, fontSize: '14px', whiteSpace: 'nowrap', color: checked ? 'var(--dsh-svc-brand)' : 'var(--dsh-svc-text)' } }, formatSize(item.bytes)),
            h('button', {
              type: 'button',
              'data-testid': 'cleanup-detail-toggle-' + item.id,
              'aria-expanded': isOpen,
              onClick: () => toggleDetails(item.id),
              style: { border: '1px solid var(--dsh-svc-border)', borderRadius: '999px', background: 'var(--dsh-svc-page-bg)', color: 'var(--dsh-svc-text-muted)', cursor: 'pointer', padding: '2px 8px', fontSize: '11px', lineHeight: 1.4, whiteSpace: 'nowrap' },
            }, translate(isOpen ? 'cleanup.details.hide' : 'cleanup.details.show'), isOpen ? ' ▴' : ' ▾'))),
        isOpen ? h('div', { 'data-testid': 'cleanup-details-' + item.id, style: { marginTop: '10px', marginLeft: '25px', padding: '9px 11px', borderRadius: '8px', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-page-bg)', display: 'grid', gap: '4px' } },
          h('div', { 'data-testid': 'cleanup-hint-' + item.id, style: { ...hint, margin: 0, color: 'var(--dsh-svc-text)' } }, translate('cleanup.hint.' + baseId(item.id))),
          h('div', { 'data-testid': 'cleanup-detail-' + item.id, style: { ...hint, margin: 0, fontSize: '11px' } }, detailText(item)),
          item.detail?.displayPath ? h('code', { style: { fontSize: '11px', color: 'var(--dsh-svc-text-muted)', whiteSpace: 'normal', overflowWrap: 'anywhere' } }, item.detail.displayPath) : null) : null)
    }

    const applyIds = (ids) => {
      if (!ids.length || busy) return
      setSelected(prev => {
        const next = new Set(prev)
        for (const id of ids) next.add(id)
        return next
      })
    }

    const currentSystemAdvice = systemAdvice?.scanId === scan.scanId ? systemAdvice : null
    const recommendedItems = currentSystemAdvice
      ? eligibleItems.filter(item => currentSystemAdvice.recommendedIds?.includes(item.id))
      : []
    const recommendedSelected = recommendedItems.length > 0 && recommendedItems.every(item => selected.has(item.id))
    const recommendedBytes = recommendedItems
      .filter(item => !(item.id === 'projcache-orphans' && recommendedItems.some(other => other.id === 'projcache-all')))
      .reduce((sum, item) => sum + (Number(item.bytes) || 0), 0)

    const systemAdviceResult = !currentSystemAdvice ? null : h('div', { 'data-testid': 'cleanup-ai-result', role: 'status', style: { marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--dsh-svc-border)', display: 'grid', gap: 8 } },
      currentSystemAdvice.summary ? h('div', { style: { fontSize: 13, fontWeight: 600, lineHeight: 1.5, overflowWrap: 'anywhere' } }, currentSystemAdvice.summary) : null,
      currentSystemAdvice.suggestions?.length
        ? h('div', { style: { display: 'grid', gap: 6 } }, currentSystemAdvice.suggestions.map((entry, idx) =>
            h('div', { key: idx, style: { padding: '8px 10px', borderRadius: 8, border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-page-bg)', fontSize: 12, overflowWrap: 'anywhere' } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontWeight: 600 } },
                risk(translate, entry.level),
                h('span', null, entry.title)),
              h('div', { style: { ...hint, marginTop: 3 } }, entry.note))))
        : (!currentSystemAdvice.summary ? h('p', { style: hint }, translate('cleanup.ai.empty')) : null),
      recommendedItems.length > 0
        ? h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-raised-bg)' } },
            h('span', { style: { fontSize: 12, flex: '1 1 200px', overflowWrap: 'anywhere' } },
              translate('cleanup.ai.recommend', {
                count: recommendedItems.length,
                size: formatSize(recommendedBytes),
                names: recommendedItems.map(item => translate('cleanup.item.' + baseId(item.id))).join('、'),
              })),
            h('button', {
              type: 'button',
              className: svcButtonClass(recommendedSelected ? 'ghost' : 'brandGhost', 'sm'),
              'data-testid': 'cleanup-ai-apply',
              disabled: busy || recommendedSelected,
              onClick: () => applyIds(recommendedItems.map(item => item.id)),
            }, translate(recommendedSelected ? 'cleanup.ai.applied' : 'cleanup.ai.apply')))
        : null)

    const systemAdvisorBlock = scan.status === 'ready' && scan.scanId && (scan.system || mainItems.length > 0)
      ? h('div', { style: { marginTop: '10px' } },
          h(SpaceAdvisor, {
            key: scan.scanId,
            scanId: scan.scanId,
            hint,
            locked: busy || !!plan,
            onResult: value => setSystemAdvice({ ...value, scanId: scan.scanId }),
            resultContent: systemAdviceResult,
          }))
      : null

    const resultsBlock = results === null ? null : h('div', { 'data-testid': 'cleanup-result', role: 'status', style: Object.assign({}, surface, { marginTop: '10px', padding: '12px 14px' }) },
      h('div', { style: { ...sectionTitle, marginBottom: '6px' } }, translate('cleanup.result.title')),
      results.length === 0
        ? h('p', { style: hint }, translate('cleanup.result.none'))
        : results.map((result) => h('div', { key: result.id, 'data-testid': 'cleanup-result-' + result.id, style: { padding: '3px 0', fontSize: '13px', overflowWrap: 'anywhere' } },
            result.ok
              ? translate('cleanup.result.ok', { size: formatSize(result.freedBytes) }) + ' · ' + translate('cleanup.item.' + baseId(result.id))
              : translate('cleanup.result.failed', { error: errorMessage(translate, result.error) }) + ' · ' + translate('cleanup.item.' + baseId(result.id)))),
      h('div', { style: { fontWeight: 650, fontSize: '13px', marginTop: '6px' } }, translate('cleanup.result.freed', { size: formatSize(results.reduce((sum, result) => sum + (Number(result.freedBytes) || 0), 0)) })),
      results.some((result) => !result.ok) ? h('p', { style: hint }, translate('cleanup.result.partial')) : null)

    const actionBar = scan.status !== 'ready' || !mainItems.length ? null : h('div', {
      'data-testid': 'cleanup-action-bar',
      style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', padding: '12px 14px', borderTop: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-raised-bg)' },
    },
      h('span', { 'data-testid': 'cleanup-selected', style: { fontSize: '13px', fontWeight: selectedItems.length ? 650 : 450, color: selectedItems.length ? 'var(--dsh-svc-text)' : 'var(--dsh-svc-text-muted)', fontVariantNumeric: 'tabular-nums' } },
        selectedItems.length ? translate('cleanup.selected', { count: selectedItems.length, size: formatSize(selectedBytes) }) : translate('cleanup.list.emptyHint')),
      h('button', { type: 'button', className: svcButtonClass('dangerGhost', 'sm'), 'data-testid': 'cleanup-preview', disabled: busy || selectedItems.length === 0, onClick: preview },
        busy && plan === null
          ? translate('cleanup.previewing')
          : selectedItems.length > 0
            ? translate('cleanup.preview') + '（' + formatSize(selectedBytes) + '）'
            : translate('cleanup.preview')))

    const cleanupListCard = scan.status !== 'ready' ? null : h('section', { 'data-testid': 'cleanup-list-card', style: { ...card, padding: 0, overflow: 'hidden' } },
      h('div', { style: { padding: '12px 14px', display: 'grid', gap: '8px' } },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
          h('div', { style: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' } },
            h('h3', { style: sectionTitle }, translate('cleanup.dash.list')),
            eligibleItems.length > 0 ? h('span', { style: { ...hint, margin: 0, fontVariantNumeric: 'tabular-nums' } }, translate('cleanup.list.summary', { count: eligibleItems.length, size: formatSize(eligibleTotalBytes) })) : null),
          eligibleItems.length > 0 ? h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
            lowRiskIds.length > 0 ? h('button', { type: 'button', className: svcButtonClass('ghost', 'xs'), 'data-testid': 'cleanup-select-low', disabled: busy, onClick: () => applyIds(lowRiskIds) }, translate('cleanup.selectLow')) : null,
            eligibleIds.length > 0 ? h('button', { type: 'button', className: svcButtonClass('ghost', 'xs'), 'data-testid': 'cleanup-select-all', disabled: busy || allEligibleSelected, onClick: () => applyIds(eligibleIds) }, translate('cleanup.selectAll')) : null,
            selectedItems.length > 0 ? h('button', { type: 'button', className: svcButtonClass('ghost', 'xs'), 'data-testid': 'cleanup-clear', disabled: busy, onClick: () => setSelected(new Set()) }, translate('cleanup.clearSelection')) : null) : null),
        eligibleTotalBytes > 0 ? bar([[selectedBytes, 'var(--dsh-svc-brand)']], eligibleTotalBytes, 4) : null),
      mainItems.length === 0
        ? h('p', { 'data-testid': 'cleanup-empty', role: 'status', style: { ...hint, padding: '12px 14px', margin: 0, borderTop: '1px solid var(--dsh-svc-border)' } }, translate('cleanup.empty'))
        : h('div', null, mainItems.map(renderCompactRow)),
      actionBar)

    const currentProjectAdvice = projectAdvice?.id === project?.jobId ? projectAdvice : null
    const projectAdviceResult = !currentProjectAdvice ? null : h('div', { 'data-testid': 'project-ai-result', role: 'status', style: { marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--dsh-svc-border)', display: 'grid', gap: 6 } },
      currentProjectAdvice.summary ? h('div', { style: { fontSize: 13, fontWeight: 600, lineHeight: 1.5, overflowWrap: 'anywhere' } }, currentProjectAdvice.summary) : null,
      h('div', { style: { ...hint, margin: 0, fontWeight: 550 } }, translate('cleanup.ai.projectResult')),
      currentProjectAdvice.suggestions?.length
        ? currentProjectAdvice.suggestions.map(entry => h('div', { key: entry.name, style: { padding: '8px 10px', borderRadius: 8, border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-page-bg)', fontSize: 12, overflowWrap: 'anywhere' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
              risk(translate, ['source', 'git', 'data', 'backup'].includes(entry.name) ? 'keep' : 'review'),
              h('strong', null, translate('project.category.' + entry.name), ' · ', formatSize(entry.bytes))),
            h('div', { style: { ...hint, marginTop: 3 } }, entry.note)))
        : h('p', { style: hint }, translate('cleanup.ai.empty')))

    const projectAiPanel = !project ? null : h('div', { 'data-testid': 'project-ai-panel', style: { marginTop: '10px' } },
      (project.incomplete ?? project.partial) ? h('p', { style: { ...hint, marginBottom: 6 } }, translate('cleanup.ai.partialProject')) : null,
      h(SpaceAdvisor, {
        key: project.jobId,
        project: true,
        scanId: project.jobId,
        hint,
        onResult: value => setProjectAdvice({ ...value, id: project.jobId }),
        resultContent: projectAdviceResult,
      }))

    const isSystem = target === 'system'
    const isScanning = isSystem ? scan.status === 'loading' : projectSpace.busy
    const scanButtonLabel = translate(isScanning ? 'cleanup.scan.loading' : 'cleanup.rescan')
    const scanButtonDisabled = isSystem
      ? (busy || plan !== null || scan.status === 'loading')
      : projectSpace.busy

    const toolbar = h('div', {
      'data-testid': 'cleanup-toolbar',
      style: { ...surface, padding: '10px 12px', marginTop: '8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' },
    },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', flex: '1 1 200px', minWidth: 0 } },
        h('select', {
          'aria-label': translate('cleanup.target.label'),
          'data-testid': 'cleanup-target',
          value: target,
          onChange: e => setTarget(e.target.value),
          style: { padding: '6px 10px', borderRadius: '8px', border: '1px solid var(--dsh-svc-border)', background: 'var(--dsh-svc-content-bg)', color: 'var(--dsh-svc-text)', fontSize: '13px', fontWeight: 550, maxWidth: '100%' },
        },
          h('option', { value: 'system' }, translate('cleanup.target.system')),
          h('option', { value: 'project' }, projectSpace.selected ? translate('cleanup.target.projectNamed', { name: projectSpace.selected.name }) : translate('cleanup.target.project'))),
        !isSystem ? h('button', {
          type: 'button',
          className: svcButtonClass('ghost', 'sm'),
          'data-testid': 'project-choose',
          disabled: projectSpace.busy,
          onClick: () => projectSpace.loadFolders(),
        }, translate(projectSpace.selected ? 'project.change' : 'project.choose')) : null),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', flex: '0 0 auto' } },
        isSystem && scan.scannedAt ? h('span', { 'data-testid': 'cleanup-scanned-at', style: { ...hint, margin: 0 } }, translate(scan.cached ? 'cleanup.scannedAtCached' : 'cleanup.scannedAt', { time: new Date(scan.scannedAt).toLocaleString() })) : null,
        h('button', {
          type: 'button',
          className: svcButtonClass('primary', 'sm'),
          'data-testid': 'cleanup-rescan',
          disabled: scanButtonDisabled,
          onClick: onPrimaryScanClick,
        }, scanButtonLabel)))

    const systemMainActionArea = h('div', null,
      error !== null ? h('p', { role: 'alert', 'data-testid': 'cleanup-error', style: { ...hint, margin: '0 0 8px', color: 'var(--dsh-svc-danger)' } }, error) : null,
      scan.warnings.map((warning, index) => h('p', { key: index, role: 'status', style: { ...hint, margin: '0 0 8px', color: 'var(--dsh-svc-warning)' }, 'data-testid': 'cleanup-warning-' + warning.code }, translate('cleanup.warning.' + warning.code, warning))),
      cleanupListCard,
      systemAdvisorBlock)

    return h('div', { 'data-testid': 'cleanup-root' },
      h(SvcSectionHeader, { title: translate('cleanup.title') }),
      toolbar,
      isSystem ? h('div', { 'data-testid': 'cleanup-system-view' },
        resultsBlock,
        scan.status === 'idle' ? h('p', { 'data-testid': 'cleanup-idle-hint', role: 'status', style: { ...hint, marginTop: '12px' } }, translate('cleanup.intro')) : null,
        scan.status === 'loading' ? h('div', { style: { ...surface, padding: '12px 14px', marginTop: '10px' } },
          h('p', { style: { ...hint, margin: '0 0 8px' } }, translate('cleanup.scan.loading')),
          h('progress', { 'aria-label': translate('cleanup.scan.loading'), style: { width: '100%', height: 6 } })) : null,
        scan.status === 'failed' ? h('p', { role: 'alert', style: { ...hint, marginTop: '10px', color: 'var(--dsh-svc-danger)' } }, error || translate('cleanup.scan.failed')) : null,
        scan.status === 'ready' && scan.system
          ? h(SystemDashboard, { system: scan.system, scannedAt: scan.scannedAt, items: mainItems, selectedItems, plugins, history, baselineIndex, onBaselineChange: setBaselineIndex, hint, middleSlot: systemMainActionArea })
          : null,
        scan.status === 'ready' && !scan.system ? h('div', { style: { marginTop: '10px' } },
          h('p', { role: 'status', style: { ...hint, margin: '0 0 8px' } }, translate('cleanup.disk.failed')),
          systemMainActionArea,
          plugins.length ? h('section', { style: { ...surface, padding: '4px 14px', marginTop: '10px', minWidth: 0 } }, h(PluginRanking, { plugins, items: mainItems, hint })) : null) : null,
        scan.status !== 'ready' && scan.status !== 'failed' && error !== null ? h('p', { role: 'alert', 'data-testid': 'cleanup-error', style: { ...hint, marginTop: '10px', color: 'var(--dsh-svc-danger)' } }, error) : null)
      : h('section', { className: 'dsh-project-space', 'data-testid': 'project-space' },
          projectSpace.pickerBlock,
          projectSpace.progressBlock,
          projectSpace.terminalBlock,
          projectSpace.reportView,
          projectAiPanel,
          !project && !projectSpace.picker.open && !projectSpace.busy && projectSpace.job.state === 'idle'
            ? h('p', { role: 'status', style: { ...hint, marginTop: '12px' } }, translate('cleanup.projectIntro'))
            : null),
      plan === null ? null : h(SvcConfirmModal, {
        testId: 'cleanup-confirm-modal',
        titleId: 'cleanup-confirm-title',
        title: translate('cleanup.confirm.title'),
        confirmLabel: translate('cleanup.confirm'),
        cancelLabel: translate('cleanup.cancel'),
        confirmTestId: 'cleanup-confirm',
        cancelTestId: 'cleanup-cancel',
        busy,
        onCancel: () => { if (!busy) setPlan(null) },
        onConfirm: commit,
        children: h('div', null,
          h('p', { style: hint }, translate('cleanup.confirm.body', { count: plan.items.length, size: formatSize(plan.totalBytes) })),
          h('ul', { style: { paddingLeft: '18px', margin: '4px 0', display: 'grid', gap: '6px' } }, plan.items.map((item) => h('li', { key: item.id, 'data-testid': 'cleanup-plan-' + item.id, style: { overflowWrap: 'anywhere' } },
            h('strong', null, translate('cleanup.item.' + baseId(item.id)), ' · ', formatSize(item.bytes)),
            h('div', { style: hint }, translate(item.consequence)))))),
      }))
  }

  return { CleanupSection }
}
