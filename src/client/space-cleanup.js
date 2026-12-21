// 客户端半分片：空间清理页（维护子页）。只读扫描 → 用户逐条勾选（零默认）→ 预览后果 → 两段式确认 → 提交。
// 分片不是模块——按 scripts/client-source.mjs 清单拼接成同一个 factory 作用域；视觉基元
// （SvcConfirmModal / svcButtonClass / svcCardStyle / svcSurfaceStyle）直接引用 visual-primitives.js 的
// 工厂作用域声明，SvcPageHeader / SvcSectionHeader 定义在 apply.js 之后、经工厂参数传入。
// 规格：docs/planning/space-cleanup.md。
const SPACE_CLEANUP_I18N = {
  zh: {
    'tabs.cleanup': '空间清理',
    'cleanup.title': '空间清理',
    'cleanup.disk.title': 'DSH 数据目录所在文件系统', 'cleanup.disk.free': '可用 {free} / 总计 {total}',
    'cleanup.disk.used': '已使用 {size}', 'cleanup.disk.reserved': '预留 {size}', 'cleanup.disk.home': 'DSH 文件分配 {size}',
    'cleanup.disk.failed': '未能读取系统空间分布，仍可核对清理项目。', 'cleanup.disk.unavailable': '无法获取文件系统容量。',
    'cleanup.dash.title': '可清理空间分布', 'cleanup.dash.total': '可清理估算', 'cleanup.dash.selected': '已选（目录内）', 'cleanup.dash.after': '预计保留',
    'cleanup.dash.note': '仅统计 DSH 数据目录内可用项目，已排除重复项、受保护数据和外部记录。保留量按逻辑大小估算。',
    'cleanup.dash.partial': '扫描不完整，暂不估算保留量。', 'cleanup.dash.list': '清理项目', 'cleanup.dash.readonly': '无可清理项',
    'cleanup.rank.title': '第三方插件占用排行', 'cleanup.rank.byTotal': '按占用排序', 'cleanup.rank.byEligible': '按可清理容量排序',
    'cleanup.rank.install': '安装文件', 'cleanup.rank.data': '用户数据', 'cleanup.rank.cache': '可清缓存', 'cleanup.rank.history': '可选日志与备份',
    'cleanup.rank.note': '按已识别的逻辑大小展示，含外部 SSH 记录。共享依赖和链接可能导致插件合计与系统占用不同。',
    'cleanup.ai': 'AI 智能清理 · 可选',
    'cleanup.view.system': '系统空间清理', 'cleanup.view.project': '项目空间分析', 'cleanup.view.ai': 'AI 智能清理',
    'cleanup.ai.plugins': '第三方插件分析', 'cleanup.ai.project': '项目文件分析',
    'cleanup.ai.projectInfo': '只发送按类别汇总的大小和文件数，不发送目录、文件名或正文。模型建议仅供参考，不会删除项目文件。调用模型可能消耗额度。',
    'cleanup.ai.projectFirst': '请先在「项目空间分析」中选择目录并完成扫描。', 'cleanup.ai.pluginsFirst': '点击右上角「手动刷新」获取插件清单。',
    'cleanup.ai.projectResult': '项目建议 · 只读，容量不代表可释放空间', 'cleanup.ai.projectEmpty': '没有额外建议。',
    'cleanup.ai.review': '系统和插件勾选项将合并预览，项目文件不参与清理。', 'cleanup.ai.partialProject': '仅分析已扫描到的部分。',
    'cleanup.ai.force': '忽略缓存，重新分析全部', 'cleanup.ai.extra': '新增可选清理', 'cleanup.ai.count': '清理项目', 'cleanup.ai.scanned': '已分析插件',
    'cleanup.ai.files': '查看文件（{count}）', 'cleanup.ai.basis': '查看分析依据', 'cleanup.ai.unknown': '未确认归属 · 不可清理（{count}）',
    'cleanup.ai.keep': 'SSH 记录保留期限', 'cleanup.ai.none': '没有其他可操作项目的插件（{count}）',
    'cleanup.item.ssh-history': 'SSH · 已结束的历史会话', 'cleanup.hint.ssh-history': '只删除超过保留期限的终端日志和配套索引。删除后无法回放，不影响连接、传输记录及远程文件。',
    'cleanup.consequence.ssh-history': '永久删除下列已结束的 SSH 会话记录，无法恢复或回看。',
    'cleanup.item.skin-backup': '梦境皮肤 · 旧配置备份', 'cleanup.hint.skin-backup': '保留当前皮肤。删除后不能再用这份备份恢复旧设置。',
    'cleanup.consequence.skin-backup': '永久删除皮肤旧备份，失去这一恢复点。当前配置不变。',
    'cleanup.ai.level': '思考程度', 'cleanup.ai.default': '模型默认', 'cleanup.ai.again': '重新分析',
    'cleanup.ai.log': '分析日志', 'cleanup.ai.stats': '{seconds} 秒 · 思考 {reasoning} 字符 · 正文 {chars} 字符 · 输出上限 {budget} Token · {finish}',
    'cleanup.ai.collect': '正在提取存储特征', 'cleanup.ai.waiting': '等待模型响应', 'cleanup.ai.thinking': '模型正在思考', 'cleanup.ai.writing': '正在生成正文', 'cleanup.ai.parsing': '正在解析结果', 'cleanup.ai.complete': '分析完成',
    'cleanup.ai.error.effort': '模型不支持此思考程度，请刷新模型列表。', 'cleanup.ai.error.model': '模型不可用，请刷新模型列表。',
    'cleanup.ai.error.stale': '扫描已失效，请先手动刷新空间占用。', 'cleanup.ai.error.busy': '已有分析正在运行，请稍后再试。',
    'cleanup.ai.error.quota': '模型额度不足，请检查余额或更换模型。', 'cleanup.ai.error.limit': '模型服务限流，请稍后重试。', 'cleanup.ai.error.auth': '模型鉴权失败，请检查服务商配置。',
    'cleanup.ai.error.budget': '已达到输出上限，请降低思考程度或更换模型。', 'cleanup.ai.error.reasoning': '模型只返回了思考内容，请降低思考程度重试。',
    'cleanup.ai.error.empty': '模型没有返回正文。', 'cleanup.ai.error.format': '模型回复格式不完整，请重新分析。', 'cleanup.ai.error.timeout': '模型响应超时，请降低思考程度或稍后重试。', 'cleanup.ai.error.provider': '模型调用失败，请检查服务商状态或更换模型。',
    'cleanup.ai.info': '最多分析 40 个插件。仅发送名称、容量、数量和脱敏代码结构，不发送真实路径或记录正文。默认复用缓存；调用模型可能消耗额度。',
    'cleanup.ai.model': '选择分析模型', 'cleanup.ai.start': '开始分析', 'cleanup.ai.wait': '正在分析…',
    'cleanup.ai.fail': '分析暂不可用，可重试或继续常规清理。', 'cleanup.ai.retry': '重新获取模型',
    'cleanup.ai.done': '复用 {cached} 个插件的分析规则 · 不含常规清理项目', 'cleanup.ai.empty': '未发现额外可清理的文件。',
    'cleanup.risk.low': '低风险', 'cleanup.risk.review': '需核对', 'cleanup.risk.keep': '受保护', 'cleanup.risk.unknown': '未确认',
    'cleanup.other': '其他插件占用（{count}）',
    'cleanup.intro': '点击“手动刷新”查看空间占用。勾选项目并核对清单后，只有点击“确认清理”才会删除文件。显示的大小为估算值。',
    'cleanup.scope': '插件下载缓存统一统计。展开插件可查看占用，只有带复选框的项目可以清理。',
    'cleanup.plugins.title': '插件空间占用（{count}）',
    'cleanup.plugins.records': '默认位置的 SSH 会话和传输记录（默认保留）',
    'cleanup.plugins.chat': '聊天历史属于用户数据。同一份历史记录只统计一次。',
    'cleanup.plugins.skin': '皮肤设置受保护，旧备份默认保留。浏览器保存的壁纸不计入这里。',
    'cleanup.plugins.cards': '已保存的卡片属于用户数据，不会清理。',
    'cleanup.plugins.routing': '保留你的模型路由规则。',
    'cleanup.plugins.browser': '未发现可单独清理的本机缓存。浏览器和 DSH 共同管理的数据不在这里统计。',
    'cleanup.plugins.note': '按名称合并各环境的外部插件和本地作品。安装文件不含依赖和外部链接。仅统计能确认归属的本机数据，不包括浏览器存储。“未统计”不代表没有数据。',
    'cleanup.plugins.partial': '部分安装清单无法读取，以下列表可能不完整。',
    'cleanup.plugins.package': '安装包', 'cleanup.plugins.file': '本地安装', 'cleanup.plugins.link': '本地链接', 'cleanup.plugins.created': '本地作品',
    'cleanup.plugins.install': '安装文件', 'cleanup.plugins.data': '已识别数据（保留）', 'cleanup.plugins.cache': '可选缓存', 'cleanup.plugins.logs': '可选日志',
    'cleanup.plugins.unknown': '未统计', 'cleanup.plugins.none': '仅查看，未发现已确认可清理的文件。',
    'cleanup.plugins.available': '可选清理 {size}', 'cleanup.plugins.readonly': '仅查看',
    'cleanup.scan.loading': '正在扫描…',
    'cleanup.scan.failed': '扫描失败',
    'cleanup.scan.retry': '重试',
    'cleanup.rescan': '手动刷新',
    'cleanup.empty': '没有发现可清理的内容。',
    'cleanup.scannedAt': '扫描于 {time}',
    'cleanup.group.residue': '临时文件和旧记录',
    'cleanup.group.store': '插件安装文件',
    'cleanup.group.cache': '会话缓存',
    'cleanup.group.thirdparty': '插件市场（dshmarket）',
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
    'cleanup.unavailable.scan-only': '仅统计占用，不提供删除',
    'cleanup.error.item-changed': '目标已变化，请重新扫描。',
    'cleanup.error.cleanup-busy': '已有清理任务正在执行。',
    'cleanup.error.delete-failed': '删除未完成，请重新扫描。',
    'cleanup.error.pnpm-failed': '插件安装缓存未清理完，请重新扫描。',
    'cleanup.consequence.market-logs': '删除插件市场的历史操作记录和结果报告，保留设置和待处理任务。',
    'cleanup.consequence.tmp-repo-copies': '只统计开发副本占用的空间，不会删除。',
    'cleanup.consequence.tmp-script-residue': '只统计测试文件占用的空间，不会删除。',
    'cleanup.itemCount': '{count} 个文件',
    'cleanup.dirCount': '{count} 个文件夹',
    'cleanup.retention': '保留最近 {days} 天的记录',
    'cleanup.detail.store': '可清理缓存 {orphan} · 临时文件 {tmp} · 正在使用 {referenced}（保留，不计入清理量）',
    'cleanup.detail.profiles': '使用此缓存的环境：{profiles}',
    'cleanup.detail.skipped': '保留最近生成的 {count} 个文件',
    'cleanup.detail.dirs': '{count} 个文件夹 · 最早的副本距今 {hours} 小时',
    'cleanup.unavailable.active-work': '还有任务正在运行，请等任务结束后重新扫描。',
    'cleanup.unavailable.plugin-operation-running': '插件正在安装或更新，请等操作结束后重新扫描。',
    'cleanup.unavailable.pnpm-missing': '找不到插件安装工具 pnpm，暂时无法清理。',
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
    'cleanup.disk.title': 'Filesystem containing DSH data', 'cleanup.disk.free': '{free} available / {total} total',
    'cleanup.disk.used': '{size} used', 'cleanup.disk.reserved': '{size} reserved', 'cleanup.disk.home': '{size} allocated to DSH files',
    'cleanup.disk.failed': 'Storage breakdown unavailable. You can still review cleanup options.', 'cleanup.disk.unavailable': 'Filesystem capacity unavailable.',
    'cleanup.dash.title': 'Cleanup breakdown', 'cleanup.dash.total': 'Estimated eligible', 'cleanup.dash.selected': 'Selected in DSH', 'cleanup.dash.after': 'Est. remaining',
    'cleanup.dash.note': 'Eligible items in the DSH data directory only. Excludes overlaps, protected data and external records. Remaining size is a logical estimate.',
    'cleanup.dash.partial': 'Incomplete scan. Remaining size unavailable.', 'cleanup.dash.list': 'Cleanup options', 'cleanup.dash.readonly': 'No eligible items',
    'cleanup.rank.title': 'Plugin storage ranking', 'cleanup.rank.byTotal': 'Sort by size', 'cleanup.rank.byEligible': 'Sort by eligible size',
    'cleanup.rank.install': 'Installed', 'cleanup.rank.data': 'User data', 'cleanup.rank.cache': 'Eligible cache', 'cleanup.rank.history': 'Optional logs and backups',
    'cleanup.rank.note': 'Measured logical sizes including external SSH records. Shared dependencies and links can differ from system totals.',
    'cleanup.ai': 'AI smart cleanup · Optional',
    'cleanup.view.system': 'System cleanup', 'cleanup.view.project': 'Project storage', 'cleanup.view.ai': 'AI smart cleanup',
    'cleanup.ai.plugins': 'Third-party plugins', 'cleanup.ai.project': 'Project analysis',
    'cleanup.ai.projectInfo': 'Only category sizes and file counts are shared. No paths, file names or contents. Advice is read-only and cannot delete project files. Model calls may incur charges.',
    'cleanup.ai.projectFirst': 'Choose a folder and finish a scan under Project storage first.', 'cleanup.ai.pluginsFirst': 'Click Refresh above to list plugins.',
    'cleanup.ai.projectResult': 'Read-only suggestions · Sizes are not potential savings', 'cleanup.ai.projectEmpty': 'No additional suggestions.',
    'cleanup.ai.review': 'System and plugin selections are reviewed together. Project files are excluded.', 'cleanup.ai.partialProject': 'Only the scanned portion is analyzed.',
    'cleanup.ai.force': 'Ignore cache and reanalyze all', 'cleanup.ai.extra': 'Additional space', 'cleanup.ai.count': 'Cleanup options', 'cleanup.ai.scanned': 'Plugins analyzed',
    'cleanup.ai.files': 'Files ({count})', 'cleanup.ai.basis': 'View evidence', 'cleanup.ai.unknown': 'Unverified · not eligible ({count})',
    'cleanup.ai.keep': 'SSH history retention', 'cleanup.ai.none': 'Plugins without additional options ({count})',
    'cleanup.item.ssh-history': 'SSH · Closed sessions', 'cleanup.hint.ssh-history': 'Remove terminal logs and matching metadata older than the retention period. Replay is lost. Connections, transfers and remote files are unaffected.',
    'cleanup.consequence.ssh-history': 'Permanently remove the listed closed SSH session records. Replay cannot be restored.',
    'cleanup.item.skin-backup': 'Dream Skin · Previous settings backup', 'cleanup.hint.skin-backup': 'Keep current settings. This backup can no longer restore the previous skin.',
    'cleanup.consequence.skin-backup': 'Permanently remove the old restore point. Current settings are unaffected.',
    'cleanup.ai.level': 'Reasoning effort', 'cleanup.ai.default': 'Model default', 'cleanup.ai.again': 'Retry analysis',
    'cleanup.ai.log': 'Analysis log', 'cleanup.ai.stats': '{seconds}s · {reasoning} reasoning chars · {chars} text chars · {budget} token limit · {finish}',
    'cleanup.ai.collect': 'Extracting storage signals', 'cleanup.ai.waiting': 'Waiting for model', 'cleanup.ai.thinking': 'Reasoning', 'cleanup.ai.writing': 'Generating text', 'cleanup.ai.parsing': 'Parsing response', 'cleanup.ai.complete': 'Analysis complete',
    'cleanup.ai.error.effort': 'Unsupported reasoning effort. Reload models.', 'cleanup.ai.error.model': 'Model unavailable. Reload models.',
    'cleanup.ai.error.stale': 'Scan expired. Refresh disk usage first.', 'cleanup.ai.error.busy': 'Analysis already running. Try again later.',
    'cleanup.ai.error.quota': 'Insufficient quota. Check your balance or switch models.', 'cleanup.ai.error.limit': 'Rate limited. Retry later.', 'cleanup.ai.error.auth': 'Authentication failed. Check provider settings.',
    'cleanup.ai.error.budget': 'Output limit reached. Reduce reasoning effort or switch models.', 'cleanup.ai.error.reasoning': 'Only reasoning was returned. Try a lower effort.',
    'cleanup.ai.error.empty': 'No text returned.', 'cleanup.ai.error.format': 'Invalid response format. Retry analysis.', 'cleanup.ai.error.timeout': 'Model timed out. Reduce effort or retry later.', 'cleanup.ai.error.provider': 'Model request failed. Check provider status or switch models.',
    'cleanup.ai.info': 'Up to 40 plugins. Only names, sizes, counts and redacted code patterns are sent, never real paths or record contents. Cached rules are reused by default. Model calls may incur charges.',
    'cleanup.ai.model': 'Choose a model', 'cleanup.ai.start': 'Start analysis', 'cleanup.ai.wait': 'Analyzing…',
    'cleanup.ai.fail': 'Analysis unavailable. Retry or continue with regular cleanup.', 'cleanup.ai.retry': 'Reload models',
    'cleanup.ai.done': 'Reused {cached} plugin rules · Excludes regular cleanup', 'cleanup.ai.empty': 'No additional files eligible for cleanup.',
    'cleanup.risk.low': 'Low risk', 'cleanup.risk.review': 'Review', 'cleanup.risk.keep': 'Protected', 'cleanup.risk.unknown': 'Unverified',
    'cleanup.other': 'Other plugin storage ({count})',
    'cleanup.intro': 'Click Refresh to check disk usage. Select items and review the list. Files are deleted only when you choose Confirm cleanup. Sizes are estimates.',
    'cleanup.scope': 'Plugin downloads are counted together. Expand a plugin to see its storage. Only items with checkboxes can be cleaned.',
    'cleanup.plugins.title': 'Plugin storage ({count})',
    'cleanup.plugins.records': 'SSH sessions and transfers in the default location (kept by default)',
    'cleanup.plugins.chat': 'Chat history is user data. Shared history is counted only once.',
    'cleanup.plugins.skin': 'Settings are protected and old backups kept by default. Browser wallpapers are not counted.',
    'cleanup.plugins.cards': 'Saved cards are user data and are kept.',
    'cleanup.plugins.routing': 'Model routing rules are kept.',
    'cleanup.plugins.browser': 'No separate local cache was identified for cleanup. Browser storage and shared DSH data are not counted here.',
    'cleanup.plugins.note': 'External packages and local creations are grouped by name across profiles. Installation sizes exclude dependencies and external links. Only identified local data is counted, not browser storage. Unmeasured does not mean empty.',
    'cleanup.plugins.partial': 'Some manifests could not be read. The list may be incomplete.',
    'cleanup.plugins.package': 'Package', 'cleanup.plugins.file': 'Local install', 'cleanup.plugins.link': 'Local link', 'cleanup.plugins.created': 'Local creation',
    'cleanup.plugins.install': 'Installation files', 'cleanup.plugins.data': 'Identified data (kept)', 'cleanup.plugins.cache': 'Optional cache', 'cleanup.plugins.logs': 'Optional logs',
    'cleanup.plugins.unknown': 'Unmeasured', 'cleanup.plugins.none': 'View only. No files have been identified as safe to clean.',
    'cleanup.plugins.available': '{size} eligible', 'cleanup.plugins.readonly': 'View only',
    'cleanup.scan.loading': 'Scanning…',
    'cleanup.scan.failed': 'Scan failed',
    'cleanup.scan.retry': 'Retry',
    'cleanup.rescan': 'Refresh',
    'cleanup.empty': 'Nothing to clean up was found.',
    'cleanup.scannedAt': 'Scanned at {time}',
    'cleanup.group.residue': 'Temporary files and old records',
    'cleanup.group.store': 'Plugin installation files',
    'cleanup.group.cache': 'Session cache',
    'cleanup.group.thirdparty': 'Plugin market (dshmarket)',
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
    'cleanup.unavailable.scan-only': 'Size only; deletion not available',
    'cleanup.error.item-changed': 'Targets changed. Rescan before retrying.',
    'cleanup.error.cleanup-busy': 'Another cleanup is in progress.',
    'cleanup.error.delete-failed': 'Deletion incomplete. Rescan before retrying.',
    'cleanup.error.pnpm-failed': 'The installation cache was not fully cleaned. Rescan to check what remains.',
    'cleanup.consequence.market-logs': 'Deletes past market activity and reports. Settings and pending tasks are kept.',
    'cleanup.consequence.tmp-repo-copies': 'Development copies are measured only, never deleted.',
    'cleanup.consequence.tmp-script-residue': 'Test files are measured only, never deleted.',
    'cleanup.itemCount': '{count} files',
    'cleanup.dirCount': '{count} folders',
    'cleanup.retention': 'Keeping the last {days} days',
    'cleanup.detail.store': 'Unused cache: {orphan} · Temporary files: {tmp} · In use: {referenced} (kept, not included in estimate)',
    'cleanup.detail.profiles': 'Used by: {profiles}',
    'cleanup.detail.skipped': 'Keeping {count} newer files',
    'cleanup.detail.dirs': '{count} folders · Oldest copy: {hours} hours ago',
    'cleanup.unavailable.active-work': 'Wait for running tasks to finish, then scan again.',
    'cleanup.unavailable.plugin-operation-running': 'Wait for plugin installation or updates to finish, then rescan.',
    'cleanup.unavailable.pnpm-missing': 'The package manager (pnpm) is unavailable. This cache cannot be cleared now.',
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
  const { ProjectSpace, StorageReport } = createProjectSpace({ rpcCall, useTranslation })
  const { useState } = React
  const GROUP_ORDER = ['residue', 'store', 'cache', 'thirdparty', 'tmp']
  const baseId = (id) => String(id).replace(/:\d+$/, '')
  const formatSize = (bytes) => {
    const value = Number(bytes) || 0
    if (value >= 1024 ** 4) return (value / 1024 ** 4).toFixed(2) + ' TB'
    if (value < 1024) return value + ' B'
    if (value < 1024 * 1024) return (Math.round(value / 102.4) / 10) + ' KB'
    if (value < 1024 * 1024 * 1024) return (Math.round(value / (1024 * 1024) * 10) / 10) + ' MB'
    return (Math.round(value / (1024 * 1024 * 1024) * 10) / 10) + ' GB'
  }
  const errorMessage = (translate, code) => {
    const key = 'cleanup.error.' + String(code || '')
    const text = translate(key)
    return text === key ? translate('cleanup.error.generic') : text
  }

  const h = React.createElement
  const palette = { low: ['#159669', '✓'], review: ['#d68b12', '△'], keep: ['#dc5252', '◆'], unknown: ['#8994a4', '?'] }
  const itemRisk = item => item.available === false ? 'unknown' : ['modelsdev-cache', 'market-catalog-served', 'market-discovery-legacy', 'projcache-orphans'].includes(baseId(item.id)) ? 'low' : 'review'
  function risk(t, level) {
    const [color, symbol] = palette[level]
    return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 500, borderRadius: 12, padding: '1px 7px', background: color + '1c', whiteSpace: 'nowrap' } },
      h('b', { 'aria-hidden': true, style: { color, fontSize: 14 } }, symbol), t('cleanup.risk.' + level))
  }

  const sumBytes = rows => rows.reduce((sum, row) => sum + (row.bytes || 0), 0)
  const lineStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }
  function bar(parts, total, height = 8) {
    return h('div', { 'aria-hidden': true, style: { display: 'flex', height, overflow: 'hidden', borderRadius: height, background: 'var(--dsh-svc-border)' } },
      parts.map(([bytes, color], i) => h('span', { key: i, style: { width: (total ? 100 * bytes / total : 0) + '%', background: color } })))
  }

  function PluginRanking({ plugins, items, hint }) {
    const t = useTranslation()
    const [sort, setSort] = useState('byTotal')
    if (!plugins.length) return null
    const colors = ['#518ded', '#9775da', palette.low[0], palette.review[0]]
    const labels = ['install', 'data', 'cache', 'history'].map(key => t('cleanup.rank.' + key))
    const rows = plugins.map(row => {
      const related = items.filter(i => i.available !== false && row.cleanupIds.includes(i.id))
      const optional = sumBytes(items.filter(i => i.available !== false && ((row.name === 'dsh-ssh-ops' && baseId(i.id) === 'ssh-history') || (row.name === 'dsh-dream-skin' && i.id === 'skin-backup'))))
      const cache = sumBytes(related.filter(i => !i.id.endsWith('-logs')))
      const history = sumBytes(related) - cache + optional
      const measured = (row.dataBytes ?? 0) + (row.recordBytes ?? 0) + row.cacheBytes + row.logBytes
      const parts = [row.installBytes ?? 0, Math.max(0, measured - history - cache), cache, history]
      return { name: row.name, parts, total: parts.reduce((a, b) => a + b, 0), eligible: cache + history, linked: row.installBytes === null }
    }).sort((a, b) => (sort === 'byEligible' ? b.eligible - a.eligible : 0) || b.total - a.total || a.name.localeCompare(b.name))
    const max = rows.reduce((n, row) => Math.max(n, row.total), 0)
    return h('details', { style: svcSurfaceStyle({ marginTop: 10 }), 'data-testid': 'cleanup-plugin-ranking' },
      h('summary', { style: { cursor: 'pointer', fontWeight: 650 } }, t('cleanup.rank.title'), ' · ', rows.length),
      h('p', { style: hint }, t('cleanup.rank.note')),
      h('div', { style: { ...lineStyle, margin: '8px 0' } },
        h('div', { style: { ...lineStyle, ...hint } }, labels.map((label, i) => h('span', { key: label }, h('b', { style: { color: colors[i] } }, '● '), label))),
        h('select', { 'aria-label': t('cleanup.rank.title'), 'data-testid': 'cleanup-rank-sort', value: sort, onChange: e => setSort(e.target.value), style: { background: 'var(--dsh-svc-content-bg)', color: 'inherit', borderRadius: 6, padding: 5, border: '1px solid var(--dsh-svc-border)' } },
          ['byTotal', 'byEligible'].map(key => h('option', { key, value: key }, t('cleanup.rank.' + key))))),
      rows.map(row => h('div', { key: row.name, 'data-testid': 'cleanup-ranked-' + row.name, style: { padding: '8px 0', borderTop: '1px solid var(--dsh-svc-border)' } },
        h('div', { style: { ...lineStyle, fontSize: 13, marginBottom: 6, overflowWrap: 'anywhere' } },
          h('strong', null, row.name), h('span', null, row.total || !row.linked ? formatSize(row.total) : t('cleanup.plugins.unknown'), row.eligible ? ' · ' + t('cleanup.plugins.available', { size: formatSize(row.eligible) }) : '')),
        bar(row.parts.map((bytes, i) => [bytes, colors[i]]), max),
        h('div', { style: hint }, row.parts.map((bytes, i) => bytes ? labels[i] + ' ' + formatSize(bytes) : i === 0 && row.linked ? t('cleanup.plugins.unknown') : '').filter(Boolean).join(' · ')))))
  }

  function SystemDashboard({ system, items, selectedItems, plugins, hint }) {
    const t = useTranslation()
    if (!system) return h('p', { role: 'status', style: hint }, t('cleanup.disk.failed'))
    // 全部投影缓存已经覆盖孤儿部分。为保留风险分级，仅扣除重复的字节数。
    const inside = item => item.available !== false && item.group !== 'tmp' && !!item.folder
    const candidates = items.filter(inside)
    const orphans = candidates.find(item => item.id === 'projcache-orphans')?.bytes ?? 0
    const eligible = candidates.map(item => item.id === 'projcache-all' ? { ...item, bytes: Math.max(0, item.bytes - orphans) } : item)
    const total = sumBytes(eligible)
    const low = sumBytes(eligible.filter(item => itemRisk(item) === 'low'))
    const selected = sumBytes(selectedItems.filter(inside))
    const { disk } = system
    const remaining = system.incomplete || selected > system.bytes ? null : system.bytes - selected
    const used = disk ? Math.max(0, disk.total - disk.free) : 0
    const reserved = disk ? Math.max(0, disk.free - disk.available) : 0
    const fs = !disk?.total ? h('p', { style: hint }, t('cleanup.disk.unavailable')) : h('section', { style: svcSurfaceStyle({ marginTop: 12, padding: 14 }), 'data-testid': 'cleanup-filesystem' },
      h('div', { style: { ...lineStyle, fontSize: 13, marginBottom: 10 } }, h('strong', null, t('cleanup.disk.title')),
        t('cleanup.disk.free', { free: formatSize(disk.available), total: formatSize(disk.total) })),
      bar([[used, '#518ded'], [reserved, '#9b7bf5']], disk.total, 10),
      h('div', { style: { ...lineStyle, ...hint } }, h('span', null, t('cleanup.disk.used', { size: formatSize(used) }), ' · ', Math.round(100 * used / disk.total), '%'),
        reserved ? t('cleanup.disk.reserved', { size: formatSize(reserved) }) : null, t('cleanup.disk.home', { size: formatSize(system.allocated) })))
    const rightPanel = h('section', { style: svcSurfaceStyle({ display: 'flex', flex: 1, flexDirection: 'column', padding: 14, gap: 12 }), 'data-testid': 'cleanup-breakdown' },
      h('strong', { style: { fontSize: 13 } }, t('cleanup.dash.title')),
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 18, flexWrap: 'wrap', flex: 1 } },
        h('div', { style: { width: 148, height: 148, borderRadius: '50%', display: 'grid', placeItems: 'center', background: total ? `conic-gradient(${palette.low[0]} 0 ${100 * low / total}%, ${palette.review[0]} 0)` : 'var(--dsh-svc-border)' } },
          h('div', { style: { width: 112, height: 112, borderRadius: '50%', display: 'grid', placeContent: 'center', textAlign: 'center', background: 'var(--dsh-svc-surface-bg)' } }, h('strong', { style: { fontSize: 17 } }, formatSize(total)), h('span', { style: hint }, t('cleanup.dash.total')))),
        h('div', { style: { flex: '1 1 150px', display: 'grid', gap: 14 } }, ['low', 'review'].map(key => h('div', { key, style: lineStyle }, risk(t, key), h('strong', null, formatSize(key === 'low' ? low : total - low)))))),
      bar([[selected, '#518ded']], total),
      h('div', { style: { ...lineStyle, fontSize: 13 } }, t('cleanup.dash.selected'), h('strong', { 'data-testid': 'system-selected' }, formatSize(selected))),
      h('div', { style: { ...lineStyle, fontSize: 13 } }, t('cleanup.dash.after'), h('strong', { 'data-testid': 'system-after' }, remaining === null ? '—' : formatSize(remaining))),
      h('div', { style: hint }, t(remaining === null ? 'cleanup.dash.partial' : 'cleanup.dash.note')))
    const folderStatus = name => {
      const subset = eligible.filter(item => item.folder === name)
      const bytes = sumBytes(subset)
      return h('span', { style: hint }, bytes ? h('span', null, risk(t, subset.some(item => itemRisk(item) === 'review') ? 'review' : 'low'), ' ', t('cleanup.plugins.available', { size: formatSize(bytes) }))
        : ['sessions', 'attachments', 'backups'].includes(name) ? risk(t, 'keep') : t('cleanup.dash.readonly'))
    }
    return h('div', { 'data-testid': 'cleanup-dashboard' }, fs,
      h(StorageReport, { report: { ...system, eligible: total }, system: true, rightPanel, folderStatus }),
      h(PluginRanking, { plugins, items, hint }))
  }

  function Analysis({ scanId, hint, onResult, locked, project = false }) {
    const t = useTranslation()
    const [models, setModels] = useState([])
    const [choice, select] = useState('')
    const [effort, setEffort] = useState('')
    const [reason, setReason] = useState('')
    const [log, setLog] = useState(null)
    const levels = models[choice]?.reasoning?.efforts ?? []
    const [state, update] = useState('idle')
    const [force, setForce] = useState(false)
    const busy = state === 'loading' || state === 'running'
    const reset = () => { setEffort(''); setLog(null); setReason('') }
    React.useEffect(() => {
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
    const start = async () => {
      const model = models[choice]
      if (!model || busy) return
      update('running')
      setReason('')
      setLog(null)
      try {
        const res = await rpcCall('cleanup-analyze', { scanId, project, force, provider: model.provider, model: model.id, ...(effort ? { reasoningEffort: effort } : {}), en: t('cleanup.title') === SPACE_CLEANUP_I18N.en['cleanup.title'] })
        if (!res?.ok) throw new Error(res?.error)
        onResult(res.value)
        setForce(false)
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
    return h('details', { style: svcSurfaceStyle(), 'data-testid': project ? 'cleanup-ai-project' : 'cleanup-ai', onToggle: e => { if (e.currentTarget.open && state === 'idle') load() } },
      h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, '✦ ', t(project ? 'cleanup.ai.project' : 'cleanup.ai.plugins')),
      h('p', { style: hint }, t(project ? 'cleanup.ai.projectInfo' : 'cleanup.ai.info')),
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
        h('select', { 'aria-label': t('cleanup.ai.model'), 'data-testid': project ? 'project-ai-model' : 'cleanup-ai-model', disabled: busy, value: choice, style: { maxWidth: '100%', minWidth: 0, flex: '1 1 180px', padding: 6, borderRadius: 8, color: 'inherit', background: 'var(--dsw-alias-bg-primary)' }, onChange: e => { select(e.target.value); reset(); update('ready') } },
          h('option', { value: '', disabled: true }, t('cleanup.ai.model')), models.map((m, i) => h('option', { key: i, value: String(i) }, m.provider + ' / ' + m.id))),
        levels.length ? h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, maxWidth: '100%' } }, t('cleanup.ai.level'),
          h('select', { 'data-testid': project ? 'project-ai-effort' : 'cleanup-ai-effort', value: effort, disabled: busy, style: { minWidth: 0, padding: 6, borderRadius: 8, color: 'inherit', background: 'var(--dsw-alias-bg-primary)' }, onChange: e => { reset(); setEffort(e.target.value); update('ready') } },
            h('option', { value: '' }, t('cleanup.ai.default')), levels.map(level => h('option', { key: level.id, value: level.id }, level.name || level.id)))) : null,
        h('button', { type: 'button', className: svcButtonClass('brandGhost', 'sm'), disabled: busy || locked || !choice || reason === 'stale', onClick: start }, t(state === 'running' ? 'cleanup.ai.wait' : state === 'failed' ? 'cleanup.ai.again' : 'cleanup.ai.start'))),
      project ? null : h('label', { style: { ...hint, display: 'flex', gap: 5 } }, h('input', { type: 'checkbox', checked: force, disabled: busy, onChange: e => setForce(e.target.checked) }), t('cleanup.ai.force')),
      busy ? h('progress', { 'aria-label': t('cleanup.ai'), style: { width: '100%', height: 5 } }) : null,
      state === 'running' && log ? h('div', { role: 'status', style: hint }, t('cleanup.ai.' + log.phase), ' · ', log.seconds, 's') : null,
      state === 'failed' ? h('div', { role: 'alert', style: hint }, t(reason ? 'cleanup.ai.error.' + reason : 'cleanup.ai.fail'), !choice || ['model', 'effort'].includes(reason) ? h('button', { type: 'button', className: svcButtonClass('brandGhost', 'sm'), onClick: () => { select(''); setModels([]); load() } }, t('cleanup.ai.retry')) : null) : null,
      log ? h('details', { style: hint }, h('summary', { style: { cursor: 'pointer' } }, t('cleanup.ai.log')), t('cleanup.ai.stats', { ...log, finish: log.finish || '—' }), log.error ? ' · ' + log.error : null) : null)
  }

  function CleanupSection() {
    const translate = useTranslation()
    const [view, setView] = useState('system')
    const [project, setProject] = useState(null)
    const [advice, setAdvice] = useState(null)
    const [scan, setScan] = useState({ status: 'idle', items: [], warnings: [] })
    const [selected, setSelected] = useState(() => new Set())
    const [plan, setPlan] = useState(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState(null)
    const [results, setResults] = useState(null)
    const [days, setDays] = useState(30)
    const analysis = scan.analysis
    const extra = (analysis?.items ?? []).filter(item => baseId(item.id) !== 'ssh-history' || item.id === 'ssh-history:' + days)
    const allItems = [...scan.items, ...extra]
    const clearExtra = () => setSelected(prev => new Set([...prev].filter(id => scan.items.some(item => item.id === id))))

    const runScan = async () => {
      if (busy || plan || scan.status === 'loading') return
      setScan({ status: 'loading', items: [], warnings: [] })
      setError(null)
      try {
        const res = await rpcCall('cleanup-scan', {})
        if (!res || res.ok === false) throw new Error(res?.error || 'generic')
        setSelected(new Set())
        setPlan(null)
        setResults(null)
        setDays(30)
        setScan({ status: 'ready', items: Array.isArray(res.value?.items) ? res.value.items : [], warnings: Array.isArray(res.value?.warnings) ? res.value.warnings : [], scannedAt: res.value?.scannedAt, plugins: res.value?.plugins, scanId: res.value?.scanId, analysis: res.value?.analysis, system: res.value?.system })
      } catch (failure) {
        setScan({ status: 'failed', items: [], warnings: [] })
        setError(errorMessage(translate, failure?.message))
      }
    }

    const toggle = (id) => {
      setSelected((previous) => {
        const next = new Set(previous)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    }
    const selectedItems = allItems.filter((item) => selected.has(item.id) && item.available !== false && !(item.id === 'projcache-orphans' && selected.has('projcache-all')))
    const selectedBytes = selectedItems.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0)

    const preview = async () => {
      if (selectedItems.length === 0 || busy) return
      setBusy(true)
      setError(null)
      try {
        const res = await rpcCall('cleanup-plan', { ids: selectedItems.map((item) => item.id), ...(selectedItems.some(item => extra.includes(item)) ? { scanId: scan.scanId } : {}) })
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
    const hint = { color: 'var(--dsw-alias-label-secondary)', fontSize: '12px', marginTop: '4px', lineHeight: 1.5 }
    const rowBase = { display: 'flex', alignItems: 'flex-start', gap: '10px', padding: '9px 10px', borderBottom: '1px solid var(--dsh-svc-border)' }
    const sectionTitle = { fontSize: '14px', fontWeight: 700, margin: '0 0 8px', color: 'var(--dsw-alias-label-primary)' }
    const detailText = (item) => {
      const detail = item.detail ?? {}
      const parts = []
      if (item.kind === 'pnpm-prune') parts.push(translate('cleanup.detail.store', { orphan: formatSize(detail.orphanBytes), referenced: formatSize(detail.referencedBytes), tmp: formatSize(detail.tmpBytes) }))
      else if (item.id === 'restore-plan-orphans') parts.push(translate('cleanup.detail.dirs', { count: detail.directories ?? 0, hours: detail.oldestAgeHours ?? 0 }))
      else if (item.id === 'tmp-repo-copies') parts.push(translate('cleanup.dirCount', { count: detail.directories ?? 0 }))
      else parts.push(translate('cleanup.itemCount', { count: item.count ?? 0 }))
      if (typeof detail.retentionDays === 'number') parts.push(translate('cleanup.retention', { days: detail.retentionDays }))
      if (typeof detail.skipped === 'number' && detail.skipped > 0) parts.push(translate('cleanup.detail.skipped', { count: detail.skipped }))
      if (typeof detail.profiles === 'string' && detail.profiles !== '') parts.push(translate('cleanup.detail.profiles', { profiles: detail.profiles }))
      return parts.join(' · ')
    }
    const renderItem = (item) => {
      const disabled = item.available === false
      const checked = selected.has(item.id) && !disabled
      return React.createElement('div', { key: item.id, 'data-testid': 'cleanup-item-' + item.id, style: Object.assign({}, rowBase, disabled ? { opacity: 0.55 } : {}) },
        React.createElement('label', { style: { display: 'flex', alignItems: 'flex-start', gap: '10px', flex: '1 1 auto', minWidth: 0, cursor: disabled ? 'not-allowed' : 'pointer' } },
          React.createElement('input', { type: 'checkbox', 'data-testid': 'cleanup-check-' + item.id, checked, disabled: disabled || busy, onChange: () => toggle(item.id), style: { marginTop: '3px', flex: '0 0 auto' } }),
          React.createElement('span', { style: { minWidth: 0, flex: '1 1 auto', display: 'grid', gap: '4px', overflowWrap: 'anywhere' } },
            React.createElement('span', { style: { display: 'block', fontWeight: 600, overflowWrap: 'anywhere' } }, translate('cleanup.item.' + baseId(item.id)), ' ', risk(translate, itemRisk(item))),
            React.createElement('span', { style: Object.assign({}, hint, { margin: 0 }), 'data-testid': 'cleanup-hint-' + item.id }, translate('cleanup.hint.' + baseId(item.id))),
            React.createElement('span', { style: Object.assign({}, hint, { margin: 0 }), 'data-testid': 'cleanup-detail-' + item.id }, detailText(item)),
            item.detail?.displayPath ? React.createElement('code', { style: { fontSize: '11px', color: 'var(--dsh-svc-text-muted)', whiteSpace: 'normal' } }, item.detail.displayPath) : null,
            disabled ? React.createElement('span', { role: 'status', style: Object.assign({}, hint, { margin: 0, color: 'var(--dsh-svc-warning)' }) }, translate('cleanup.unavailable.' + (item.unavailableReason || 'active-work'))) : null)),
        React.createElement('span', { 'data-testid': 'cleanup-bytes-' + item.id, style: { flex: '0 0 auto', fontVariantNumeric: 'tabular-nums', fontWeight: 600 } }, formatSize(item.bytes)))
    }

    const plugins = scan.plugins?.rows ?? []
    const notes = new Map([
      ['dsh-acp-agy', 'chat'], ['dsh-dream-skin', 'skin'], ['@local/dsh-dynamic-card', 'cards'], ['@local/dsh-cline-1017-routing', 'routing'],
      ...['@anysearch/anysearch-dsh', '@dsh-external/dsh-web-search-tavily', '@dsh-external/dsh-web-tool-firecrawl', '@gehennawu/dsh-pwa', 'dsh-nas-oauth'].map(name => [name, 'browser']),
    ])
    const grouped = new Set(plugins.flatMap(row => row.cleanupIds))
    const renderPlugin = row => {
        const options = scan.items.filter(item => row.cleanupIds.includes(item.id))
        const metric = (key, value) => translate('cleanup.plugins.' + key) + ': ' + (value === null ? translate('cleanup.plugins.unknown') : formatSize(value))
        return React.createElement('details', { key: row.name, 'data-testid': 'cleanup-plugin-' + row.name, style: { ...surface, marginBottom: '6px', overflowWrap: 'anywhere' } },
          React.createElement('summary', { style: { cursor: 'pointer' } },
            React.createElement('strong', null, row.name), ' · ', options.length ? translate('cleanup.plugins.available', { size: formatSize(row.cacheBytes + row.logBytes) }) : risk(translate, row.dataBytes || row.recordBytes ? 'keep' : 'unknown'),
            React.createElement('span', { style: { ...hint, display: 'block' } }, metric('install', row.installBytes), ' · ', metric('data', row.dataBytes))),
          row.installs.map(inst => React.createElement('div', { key: inst.profile, style: hint }, [inst.profile, translate('cleanup.plugins.' + inst.source), inst.version, inst.bytes === null ? null : formatSize(inst.bytes)].filter(Boolean).join(' · '))),
          row.recordBytes !== undefined ? React.createElement('div', { style: hint }, metric('records', row.recordBytes)) : null,
          notes.has(row.name) ? React.createElement('div', { style: hint }, translate('cleanup.plugins.' + notes.get(row.name))) : null,
          React.createElement('div', { style: hint }, options.length ? [metric('cache', row.cacheBytes), metric('logs', row.logBytes)].join(' · ') : translate('cleanup.plugins.none')),
          options.map(renderItem))
    }
    const other = plugins.filter(row => !row.cleanupIds.length)
    const levels = [...allItems.map(itemRisk), ...other.map(row => row.dataBytes || row.recordBytes ? 'keep' : 'unknown')]
    const counts = Object.keys(palette).map(level => [level, levels.filter(x => x === level).length]).filter(([, n]) => n)
    const chart = !levels.length ? null : h('div', { 'data-testid': 'cleanup-risk-chart', style: { margin: '12px 0' } },
      h('div', { 'aria-hidden': true, style: { display: 'flex', height: 7, gap: 2, borderRadius: 6, overflow: 'hidden' } },
        counts.map(([level, n]) => h('span', { key: level, style: { flex: n, background: palette[level][0] } }))),
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8, fontSize: 12 } },
        counts.map(([level, n]) => h('span', { key: level }, risk(translate, level), ' × ', n))))
    const pluginList = !plugins.length && !scan.plugins?.partial ? null : h('section', { 'data-testid': 'cleanup-plugins', style: { marginTop: '12px' } },
      h('div', { style: sectionTitle }, translate('cleanup.plugins.title', { count: plugins.length })),
      h('p', { style: hint }, translate('cleanup.plugins.note')),
      scan.plugins.partial ? h('p', { role: 'status', style: hint }, translate('cleanup.plugins.partial')) : null,
      plugins.filter(row => row.cleanupIds.length).map(renderPlugin),
      other.length ? h('details', null, h('summary', { style: { cursor: 'pointer', ...hint } }, translate('cleanup.other', { count: other.length })), other.map(renderPlugin)) : null)
    const groups = GROUP_ORDER.map((group) => ({ group, items: scan.items.filter((item) => item.group === group && !grouped.has(item.id)) })).filter((entry) => entry.items.length > 0)
    const body = scan.status === 'idle' || scan.status === 'loading' ? null
      : scan.status === 'failed'
        ? React.createElement('div', { role: 'alert', style: hint }, translate('cleanup.scan.failed'))
        : allItems.length === 0
          ? React.createElement('p', { 'data-testid': 'cleanup-empty', role: 'status', style: hint }, translate('cleanup.empty'))
          : groups.map((entry) => React.createElement('section', { key: entry.group, 'data-testid': 'cleanup-group-' + entry.group, style: { marginTop: '12px' } },
              React.createElement('div', { style: sectionTitle }, translate('cleanup.group.' + entry.group)),
              React.createElement('div', { style: surface }, entry.items.map(renderItem))))

    const resultsBlock = results === null ? null : React.createElement('div', { 'data-testid': 'cleanup-result', role: 'status', style: Object.assign({}, surface, { marginTop: '12px' }) },
      React.createElement('div', { style: sectionTitle }, translate('cleanup.result.title')),
      results.length === 0
        ? React.createElement('p', { style: hint }, translate('cleanup.result.none'))
        : results.map((result) => React.createElement('div', { key: result.id, 'data-testid': 'cleanup-result-' + result.id, style: { padding: '3px 0', overflowWrap: 'anywhere' } },
            result.ok
              ? translate('cleanup.result.ok', { size: formatSize(result.freedBytes) }) + ' · ' + translate('cleanup.item.' + baseId(result.id))
              : translate('cleanup.result.failed', { error: errorMessage(translate, result.error) }) + ' · ' + translate('cleanup.item.' + baseId(result.id)))),
      React.createElement('div', { style: { fontWeight: 650, marginTop: '6px' } }, translate('cleanup.result.freed', { size: formatSize(results.reduce((sum, result) => sum + (Number(result.freedBytes) || 0), 0)) })),
      results.some((result) => !result.ok) ? React.createElement('p', { style: hint }, translate('cleanup.result.partial')) : null)

    const actionBar = scan.status !== 'ready' || !allItems.length ? null : React.createElement('div', { 'data-testid': 'cleanup-action-bar', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', marginTop: '12px' } },
      React.createElement('span', { 'data-testid': 'cleanup-selected', style: { fontSize: '13px' } }, translate('cleanup.selected', { count: selectedItems.length, size: formatSize(selectedBytes) })),
      React.createElement('div', { style: { display: 'flex', gap: '8px' } },
        React.createElement('button', { type: 'button', className: svcButtonClass('dangerGhost'), 'data-testid': 'cleanup-preview', disabled: busy || selectedItems.length === 0, onClick: preview }, busy && plan === null ? translate('cleanup.previewing') : translate('cleanup.preview'))))

    const refresh = React.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
      scan.scannedAt ? React.createElement('span', { style: hint }, translate('cleanup.scannedAt', { time: new Date(scan.scannedAt).toLocaleString() })) : null,
      React.createElement('button', { type: 'button', className: svcButtonClass('brandGhost', 'sm'), 'data-testid': 'cleanup-rescan', disabled: busy || plan !== null || scan.status === 'loading', onClick: runScan }, translate(scan.status === 'loading' ? 'cleanup.scan.loading' : 'cleanup.rescan')))
    const header = React.createElement(SvcSectionHeader, { title: translate('cleanup.title'), action: view === 'project' ? null : refresh })
    const filesBlock = files => Array.isArray(files) && files.length ? h('details', { style: hint },
      h('summary', { style: { cursor: 'pointer' } }, translate('cleanup.ai.files', { count: files.length })),
      h('div', { style: { maxHeight: 150, overflow: 'auto', overflowWrap: 'anywhere' } }, files.map(file => h('div', { key: file }, file)))) : null
    const available = extra.filter(item => item.available !== false)
    const extraBytes = available.reduce((sum, item) => sum + item.bytes, 0)
    const report = !analysis ? null : h('section', { style: { ...surface, marginTop: 8 }, 'data-testid': 'cleanup-extra' },
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', gap: 6, textAlign: 'center' } },
        [['scanned', analysis.count], ['count', available.length], ['extra', formatSize(extraBytes)]].map(([key, value]) => h('div', { key },
          h('div', { style: hint }, translate('cleanup.ai.' + key)), h('strong', { style: { fontSize: 17, overflowWrap: 'anywhere' } }, value)))),
      h('p', { style: hint }, translate('cleanup.ai.done', analysis)),
      analysis.items.some(item => baseId(item.id) === 'ssh-history') ? h('label', { style: hint }, translate('cleanup.ai.keep'), ' ',
        h('select', { disabled: busy || !!plan, value: days, 'data-testid': 'cleanup-ssh-days', onChange: e => {
          setDays(Number(e.target.value))
          setSelected(prev => new Set([...prev].filter(id => baseId(id) !== 'ssh-history')))
        } }, [30, 60, 90].map(n => h('option', { key: n, value: n }, translate('cleanup.retention', { days: n }))))) : null,
      extra.length ? extra.map(item => {
        const evidence = analysis.evidence.find(entry => entry.ids.includes(item.id))
        return h('div', { key: item.id }, renderItem(item), filesBlock(item.detail?.files),
          evidence ? h('details', { style: { ...hint, overflowWrap: 'anywhere' } }, h('summary', { style: { cursor: 'pointer' } }, translate('cleanup.ai.basis')),
            h('strong', null, evidence.name), evidence.note ? h('div', null, evidence.note) : null,
            evidence.snippets.map((snippet, i) => h('div', { key: i }, h('code', null, snippet)))) : null)
      }) : h('p', { role: 'status', style: hint }, translate('cleanup.ai.empty')),
      analysis.inactive?.length ? h('details', { style: hint }, h('summary', null, translate('cleanup.ai.none', { count: analysis.inactive.length })),
        h('div', { style: { overflowWrap: 'anywhere' } }, analysis.inactive.join(' · '))) : null,
      analysis.unknown.length ? h('details', { style: hint }, h('summary', null, translate('cleanup.ai.unknown', { count: analysis.unknown.length })),
        analysis.unknown.map((m, i) => h('div', { key: i, style: { overflowWrap: 'anywhere' } }, m.location, ' · ', formatSize(m.bytes), ' · ', translate('cleanup.itemCount', { count: m.count })))) : null)

    return React.createElement('div', { 'data-testid': 'cleanup-root' },
      header,
      h('div', { role: 'group', 'aria-label': translate('cleanup.title'), style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 4, padding: 4, borderRadius: 12, background: 'var(--dsw-alias-bg-secondary)', margin: '8px 0 14px' } },
        ['system', 'project', 'ai'].map(key => h('button', { key, type: 'button', 'aria-pressed': view === key, 'data-testid': 'cleanup-view-' + key,
          style: { border: '1px solid ' + (view === key ? 'var(--dsh-svc-border)' : 'transparent'), borderRadius: 9, padding: '9px 3px', fontSize: 13, lineHeight: 1.35, background: view === key ? 'var(--dsw-alias-bg-primary)' : 'transparent', boxShadow: view === key ? '0 1px 4px #0001' : 'none', color: view === key ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)', fontWeight: view === key ? 650 : 450, cursor: 'pointer' },
          onClick: () => setView(key) }, translate('cleanup.view.' + key)))),
      h(ProjectSpace, { hidden: view !== 'project', onReport: setProject, onOpenAI: () => setView('ai') }),
      h('div', { hidden: view !== 'system' },
        h('p', { style: hint }, translate('cleanup.intro')),
        h('p', { style: hint }, translate('cleanup.scope')),
        scan.status === 'loading' ? h('progress', { 'aria-label': translate('cleanup.scan.loading'), style: { width: '100%', height: 6 } }) : null,
        scan.status === 'ready' ? h(SystemDashboard, { system: scan.system, items: allItems, selectedItems, plugins, hint }) : null,
        scan.status === 'ready' ? h('h3', { style: { ...sectionTitle, marginTop: 18 } }, translate('cleanup.dash.list')) : null,
        chart,
        h('div', { style: card }, body, pluginList)),
      h('div', { hidden: view !== 'ai' },
        h('section', { style: { ...card, marginBottom: 10 } },
          project ? h('div', null,
            h('div', { style: { ...sectionTitle, overflowWrap: 'anywhere' } }, project.name, ' · ', formatSize(project.bytes)),
            (project.incomplete ?? project.partial) ? h('p', { style: hint }, translate('cleanup.ai.partialProject')) : null,
            h(Analysis, { key: project.jobId, project: true, scanId: project.jobId, hint, onResult: value => setAdvice({ ...value, id: project.jobId }) }),
            advice?.id === project.jobId ? h('div', { style: hint, role: 'status' }, translate('cleanup.ai.projectResult'),
              advice.suggestions.length ? advice.suggestions.map(entry => h('div', { key: entry.name, style: { marginTop: 8, overflowWrap: 'anywhere' } },
                risk(translate, ['source', 'git', 'data', 'backup'].includes(entry.name) ? 'keep' : 'review'), ' ',
                h('strong', null, translate('project.category.' + entry.name), ' · ', formatSize(entry.bytes)), h('div', null, entry.note))) : translate('cleanup.ai.projectEmpty')) : null)
            : h('div', null, h('div', { style: sectionTitle }, translate('cleanup.ai.project')), h('p', { style: hint }, translate('cleanup.ai.projectFirst')))),
        scan.scanId && plugins.length ? h(Analysis, { key: scan.scanId, scanId: scan.scanId, hint, locked: busy || !!plan, onResult: value => {
        setScan(prev => prev.scanId === scan.scanId ? { ...prev, analysis: value } : prev)
        clearExtra()
        setDays(30)
      } }) : h('p', { style: hint }, translate(scan.scanId ? 'cleanup.empty' : 'cleanup.ai.pluginsFirst')),
        report),
      h('div', { hidden: view === 'project' },
      error === null ? null : React.createElement('p', { role: 'alert', 'data-testid': 'cleanup-error', style: Object.assign({}, hint, { color: 'var(--dsh-svc-danger)' }) }, error),
      scan.warnings.map((warning, index) => React.createElement('p', { key: index, role: 'status', style: Object.assign({}, hint, { color: 'var(--dsh-svc-warning)' }), 'data-testid': 'cleanup-warning-' + warning.code }, translate('cleanup.warning.' + warning.code, warning))),
      analysis && selectedItems.length ? h('p', { style: hint }, translate('cleanup.ai.review')) : null,
      actionBar, resultsBlock),
      plan === null ? null : React.createElement(SvcConfirmModal, {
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
        children: React.createElement('div', null,
          React.createElement('p', { style: hint }, translate('cleanup.confirm.body', { count: plan.items.length, size: formatSize(plan.totalBytes) })),
          React.createElement('ul', { style: { paddingLeft: '18px', margin: '4px 0', display: 'grid', gap: '6px' } }, plan.items.map((item) => React.createElement('li', { key: item.id, 'data-testid': 'cleanup-plan-' + item.id, style: { overflowWrap: 'anywhere' } },
            React.createElement('strong', null, translate('cleanup.item.' + baseId(item.id)), ' · ', formatSize(item.bytes)),
            React.createElement('div', { style: hint }, translate(item.consequence)),
            baseId(item.id) === 'ssh-history' ? h('div', { style: hint }, translate('cleanup.retention', { days: item.id.split(':')[1] })) : null,
            filesBlock(item.files ?? item.detail?.files))))),
      }))
  }

  return { CleanupSection }
}
