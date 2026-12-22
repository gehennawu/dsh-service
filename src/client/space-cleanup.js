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
    'cleanup.intro': '点击「开始扫描」查看空间占用与可清理项目。自动扫描默认关闭；开启后仅在宿主运行时按间隔扫描，不会自动勾选、删除文件或调用 AI。',
    'cleanup.introManual': '点击「开始扫描」查看空间占用与可清理项目。不会自动扫描；默认不勾选任何项目，核对清单并确认后才会删除文件。',
    'cleanup.projectIntro': '选择项目目录后点击「开始扫描」，只读查看目录容量与文件分布，不会修改或删除文件。',
    'cleanup.settings.title': '设置',
    'cleanup.settings.frequency': '每 {interval}',
    'cleanup.settings.keepCount': '保留 {value} 条',
    'cleanup.settings.keepDays': '保留 {value} 天',
    'cleanup.settings.on': '已开启',
    'cleanup.settings.off': '已关闭',
    'cleanup.settings.enabled': '定时扫描',
    'cleanup.settings.interval': '扫描间隔',
    'cleanup.settings.minutes': '分钟',
    'cleanup.settings.hours': '小时',
    'cleanup.settings.daysUnit': '天',
    'cleanup.settings.unit': '间隔单位',
    'cleanup.settings.start': '下次扫描时间',
    'cleanup.settings.next': '下次：{time}',
    'cleanup.settings.badTime': '请选择未来的扫描时间。',
    'cleanup.settings.retention': '历史保留',
    'cleanup.settings.mode.count': '按条数',
    'cleanup.settings.mode.days': '按天数',
    'cleanup.settings.count': '保留条数（1–{max} 条）',
    'cleanup.settings.days': '保留天数',
    'cleanup.settings.limit': '最多 1000 条',
    'cleanup.settings.estimate': '预计总占用约 {size}（含最新快照）',
    'cleanup.settings.capped': '预计达到 {size} 上限，将精简明细',
    'cleanup.settings.noSample': '首次扫描后可估算占用',
    'cleanup.settings.invalid': '扫描间隔须为整数，范围 15 分钟至 30 天；历史保留 1–1000 条或 1–365 天。',
    'cleanup.settings.error.bad-payload': '设置值无效，请检查范围和选项。',
    'cleanup.settings.error.cleanup-settings-write': '保存设置失败，请重试。',
    'cleanup.settings.saving': '正在保存…',
    'cleanup.settings.confirm.title': '定时扫描与历史保留',
    'cleanup.settings.confirm.enable': '确认开启',
    'cleanup.settings.confirm.disable': '确认关闭',
    'cleanup.settings.confirm.cancel': '取消',
    'cleanup.settings.confirm.save': '确认保存',
    'cleanup.settings.confirm.disabled': '保存后关闭定时扫描。',
    'cleanup.settings.confirm.every': '每 {interval} 只读扫描，不清理、不调用 AI。',
    'cleanup.settings.confirm.warning': '仅移除超限记录，不删文件。',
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
    'cleanup.ai.systemInfo': '仅发送系统总占用、实际分配、所在文件系统容量与可用空间、扫描是否完整、分类与扩展名汇总，以及可清理项的 ID、分组、数量、容量和风险标记；不发送路径、文件名或内容。不会自动删除文件；调用模型可能消耗额度。',
    'cleanup.ai.empty': '没有额外建议。',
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
    'cleanup.ai.error.stale': '当前记录已不可用，请加载最新结果或重新扫描。',
    'cleanup.newResult': '有新的扫描结果',
    'cleanup.loadLatest': '加载最新结果',
    'cleanup.noLatest': '暂无可用记录，请重新扫描。',
    'cleanup.reloadFailed': '加载失败，请重试。',
    'cleanup.ai.error.busy': '已有分析正在运行，请稍后再试。',
    'cleanup.ai.error.quota': '模型额度不足，请检查余额或更换模型。',
    'cleanup.ai.error.limit': '模型服务限流，请稍后重试。',
    'cleanup.ai.error.auth': '模型鉴权失败，请检查服务商配置。',
    'cleanup.ai.error.budget': '已达到输出上限，请降低思考程度或更换模型。',
    'cleanup.ai.error.reasoning': '模型只返回了思考内容，请降低思考程度重试。',
    'cleanup.ai.error.empty': '模型没有返回正文。',
    'cleanup.ai.error.no-data': '当前没有可解读的空间数据。',
    'cleanup.ai.error.format': '模型回复格式不完整，请重新解读。',
    'cleanup.ai.error.timeout': '模型响应超时，请降低思考程度或稍后重试。',
    'cleanup.ai.error.provider': '模型调用失败，请检查服务商状态或更换模型。',
    'cleanup.risk.low': '低风险',
    'cleanup.risk.review': '需核对',
    'cleanup.risk.keep': '受保护',
    'cleanup.risk.unknown': '未确认',
    'cleanup.scan.loading': '正在扫描…',
    'cleanup.scan.failed': '扫描失败',
    'cleanup.scan.background': '后台定时扫描中',
    'cleanup.scan.cancel': '取消扫描',
    'cleanup.scan.cancelling': '正在取消…',
    'cleanup.scan.cancellingHint': '已请求取消，等待当前读取结束，原报告会保留。',
    'cleanup.scan.cancelled': '已取消扫描，保留原报告。',
    'cleanup.scan.keepOld': '未更新报告，上次结果仍可使用。',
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
    'cleanup.history.trend': '空间占用趋势',
    'cleanup.history.trendCount': '最近 {count} 次扫描',
    'cleanup.history.trendHint': '点击历史节点切换对比基准；本次扫描固定为对比目标。悬停，或用 Tab 聚焦节点查看详情。',
    'cleanup.history.trendAria': '空间占用趋势折线图，包含最近 {count} 次扫描',
    'cleanup.history.selected': '对比基准',
    'cleanup.history.historyPoint': '历史记录',
    'cleanup.history.pointDetail': '{label} · {time} · {size}',
    'cleanup.history.legendBaseline': '对比基准',
    'cleanup.history.legendCurrent': '本次扫描',
    'cleanup.history.current': '本次',
    'cleanup.history.outsideTrend': '所选基准早于最近 30 次趋势范围',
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
    'cleanup.includedInAll': '已包含在全部会话缓存中',
    'cleanup.listSeparator': '、',
    'cleanup.preview': '查看清理清单',
    'cleanup.previewWithSize': '查看清理清单（{size}）',
    'cleanup.previewing': '正在核对文件…',
    'cleanup.confirm.title': '确认清理',
    'cleanup.confirm.body': '将清理以下 {count} 项，预计释放 {size}。删除后无法撤销，请先核对清单。',
    'cleanup.confirm.scanBusy': '扫描正在进行，请等待结束或取消扫描后再清理。',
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
    'cleanup.error.scan-cancelled': '已取消扫描，保留原报告。',
    'cleanup.error.scan-timeout': '扫描超时，已保留原报告。',
    'cleanup.error.scan-limit': '已达到扫描资源限制，已保留原报告。',
    'cleanup.error.scan-busy': '已有扫描或高负载任务，请稍后重试。',
    'cleanup.error.scan-incomplete': '扫描结果不完整，未更新原报告。',
  },
  en: {
    'tabs.cleanup': 'Space cleanup',
    'cleanup.title': 'Space cleanup',
    'cleanup.target.label': 'Scan target',
    'cleanup.target.system': 'DSH system space',
    'cleanup.target.project': 'Project folder',
    'cleanup.target.projectNamed': 'Project · {name}',
    'cleanup.intro': 'Click Start scan to inspect disk usage and eligible cleanup items. Scheduled scans are off by default; when enabled they run at the selected interval only while the host is running and never select or delete files or call AI.',
    'cleanup.introManual': 'Click Start scan to inspect disk usage and eligible cleanup items. Scans are never automatic. Nothing is selected by default; files are deleted only after confirmation.',
    'cleanup.projectIntro': 'Choose a project folder and click Start scan for a read-only storage breakdown. Nothing is modified or deleted.',
    'cleanup.settings.title': 'Settings',
    'cleanup.settings.frequency': 'Every {interval}',
    'cleanup.settings.keepCount': 'Keep {value} scans',
    'cleanup.settings.keepDays': 'Keep {value} days',
    'cleanup.settings.on': 'On',
    'cleanup.settings.off': 'Off',
    'cleanup.settings.enabled': 'Scheduled scans',
    'cleanup.settings.interval': 'Scan interval',
    'cleanup.settings.minutes': 'min',
    'cleanup.settings.hours': 'h',
    'cleanup.settings.daysUnit': 'd',
    'cleanup.settings.unit': 'Interval unit',
    'cleanup.settings.start': 'Next scan time',
    'cleanup.settings.next': 'Next: {time}',
    'cleanup.settings.badTime': 'Choose a future scan time.',
    'cleanup.settings.retention': 'History retention',
    'cleanup.settings.mode.count': 'By snapshot count',
    'cleanup.settings.mode.days': 'By age (days)',
    'cleanup.settings.count': 'Snapshots to keep (1–{max})',
    'cleanup.settings.days': 'Days to keep',
    'cleanup.settings.limit': 'Up to 1,000 records',
    'cleanup.settings.estimate': 'Estimated total: {size} including latest snapshot',
    'cleanup.settings.capped': 'Estimated to reach the {size} limit; details will be trimmed',
    'cleanup.settings.noSample': 'Estimate available after the first scan',
    'cleanup.settings.invalid': 'Use a whole-number interval from 15 minutes to 30 days. Keep 1–1,000 snapshots or 1–365 days.',
    'cleanup.settings.error.bad-payload': 'Invalid settings. Check the ranges and available options.',
    'cleanup.settings.error.cleanup-settings-write': 'Could not save settings; try again.',
    'cleanup.settings.saving': 'Saving…',
    'cleanup.settings.confirm.title': 'Scheduled scans & history retention',
    'cleanup.settings.confirm.enable': 'Confirm activation',
    'cleanup.settings.confirm.disable': 'Confirm deactivation',
    'cleanup.settings.confirm.cancel': 'Cancel',
    'cleanup.settings.confirm.save': 'Save',
    'cleanup.settings.confirm.disabled': 'Scheduled scans will be off.',
    'cleanup.settings.confirm.every': 'Read-only scan every {interval}. No cleanup or AI.',
    'cleanup.settings.confirm.warning': 'Only excess records are removed, not files.',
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
    'cleanup.ai.systemInfo': 'Only total and allocated storage, filesystem capacity and available space, whether the scan is incomplete, category and file-type summaries, and the IDs, groups, counts, sizes and risk flags of cleanable items are shared—never paths, filenames or contents. Nothing is deleted automatically; model calls may incur charges.',
    'cleanup.ai.empty': 'No additional suggestions.',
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
    'cleanup.ai.error.stale': 'This record is unavailable. Load the latest result or scan again.',
    'cleanup.newResult': 'A newer scan is available',
    'cleanup.loadLatest': 'Load latest result',
    'cleanup.noLatest': 'No saved result available. Run a new scan.',
    'cleanup.reloadFailed': 'Could not load the result. Try again.',
    'cleanup.ai.error.busy': 'Analysis already running. Try again later.',
    'cleanup.ai.error.quota': 'Insufficient quota. Check your balance or switch models.',
    'cleanup.ai.error.limit': 'Rate limited. Retry later.',
    'cleanup.ai.error.auth': 'Authentication failed. Check provider settings.',
    'cleanup.ai.error.budget': 'Output limit reached. Reduce reasoning effort or switch models.',
    'cleanup.ai.error.reasoning': 'Only reasoning was returned. Try a lower effort.',
    'cleanup.ai.error.empty': 'No text returned.',
    'cleanup.ai.error.no-data': 'No storage data is available for analysis.',
    'cleanup.ai.error.format': 'Invalid response format. Retry analysis.',
    'cleanup.ai.error.timeout': 'Model timed out. Reduce effort or retry later.',
    'cleanup.ai.error.provider': 'Model request failed. Check provider status or switch models.',
    'cleanup.risk.low': 'Low risk',
    'cleanup.risk.review': 'Review',
    'cleanup.risk.keep': 'Protected',
    'cleanup.risk.unknown': 'Unverified',
    'cleanup.scan.loading': 'Scanning…',
    'cleanup.scan.failed': 'Scan failed',
    'cleanup.scan.background': 'Background scheduled scan running',
    'cleanup.scan.cancel': 'Cancel scan',
    'cleanup.scan.cancelling': 'Cancelling…',
    'cleanup.scan.cancellingHint': 'Cancel requested. The current read is stopping; the previous report is retained.',
    'cleanup.scan.cancelled': 'Scan cancelled. Previous report retained.',
    'cleanup.scan.keepOld': 'The report was not updated; the previous result is still available.',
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
    'cleanup.history.trend': 'Storage trend',
    'cleanup.history.trendCount': 'Last {count} scans',
    'cleanup.history.trendHint': 'Click a history point to change the baseline; the current scan stays fixed as the comparison target. Hover, or focus a point with Tab, for details.',
    'cleanup.history.trendAria': 'Storage trend line chart with the last {count} scans',
    'cleanup.history.selected': 'Comparison baseline',
    'cleanup.history.historyPoint': 'History',
    'cleanup.history.pointDetail': '{label} · {time} · {size}',
    'cleanup.history.legendBaseline': 'Baseline',
    'cleanup.history.legendCurrent': 'Current scan',
    'cleanup.history.current': 'Current',
    'cleanup.history.outsideTrend': 'Selected baseline is older than the 30-scan trend window',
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
    'cleanup.includedInAll': 'Included in all-sessions cache',
    'cleanup.listSeparator': ', ',
    'cleanup.preview': 'Review cleanup',
    'cleanup.previewWithSize': 'Review cleanup ({size})',
    'cleanup.previewing': 'Checking files…',
    'cleanup.confirm.title': 'Confirm cleanup',
    'cleanup.confirm.body': 'Cleaning these {count} items could free about {size}. Check the list first. Deletion cannot be undone.',
    'cleanup.confirm.scanBusy': 'A scan is running. Wait for it to finish or cancel it before cleaning.',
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
    'cleanup.error.scan-cancelled': 'Scan cancelled. The previous report is retained.',
    'cleanup.error.scan-timeout': 'Scan timed out. The previous report is retained.',
    'cleanup.error.scan-limit': 'Scan resource limit reached. The previous report is retained.',
    'cleanup.error.scan-busy': 'A scan or heavy task is running. Try again later.',
    'cleanup.error.scan-incomplete': 'The scan was incomplete; the previous report was not replaced.',
  },
}

function createSpaceCleanup({ rpcCall, useTranslation, SvcPageHeader, SvcSectionHeader, ctx }) {
  const { StorageReport, useProjectSpace } = createProjectSpace({ rpcCall, useTranslation, ctx })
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
  const SYSTEM_CATEGORY_NAMES = ['plugins', 'store', 'sessions', 'backups', 'attachments', 'temp', 'pluginData', 'logs', 'other']
  const legacyEligibleTotal = (items) => {
    const candidates = (Array.isArray(items) ? items : []).filter(item => item && item.available !== false && item.group !== 'tmp' && !!item.folder)
    const orphans = candidates.find(item => item.id === 'projcache-orphans')?.bytes ?? 0
    return candidates.reduce((sum, item) => sum + (item.id === 'projcache-all'
      ? Math.max(0, (Number(item.bytes) || 0) - orphans)
      : (Number(item.bytes) || 0)), 0)
  }
  const resolveEligibleTotal = (scan) => Number.isSafeInteger(scan?.eligibleBytes) && scan.eligibleBytes >= 0
    ? scan.eligibleBytes
    : legacyEligibleTotal(scan?.items)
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
    const [hoveredTrend, setHoveredTrend] = useState(null)
    const trendScrollRef = React.useRef(null)
    const trendPointCount = Array.isArray(history) && history.length >= 2 ? Math.min(history.length, 30) + 1 : 0
    useEffect(() => {
      const el = trendScrollRef.current
      if (el && typeof el.scrollWidth === 'number') el.scrollLeft = el.scrollWidth
    }, [trendPointCount])
    if (!system || !Array.isArray(history) || history.length === 0) return null
    const safeIndex = baselineIndex >= 0 && baselineIndex < history.length ? baselineIndex : 0
    const baseline = history[safeIndex]
    if (!baseline) return null

    const currentBytes = Math.max(0, Number(system.bytes) || 0)
    const currentFiles = Math.max(0, Number(system.files) || 0)
    const bytesDelta = currentBytes - (Number(baseline.bytes) || 0)
    const pct = baseline.bytes > 0 && bytesDelta !== 0 ? Math.round((bytesDelta / baseline.bytes) * 100) : 0
    const pctText = pct !== 0 ? ` (${pct > 0 ? '+' : ''}${pct}%)` : ''
    const eligibleDelta = (Number(eligibleTotal) || 0) - (Number(baseline.eligibleBytes) || 0)
    const filesDelta = currentFiles - (Number(baseline.files) || 0)

    const asMap = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    const diffMaps = (current, previous, currentComplete, previousComplete) => {
      const names = new Set([...Object.keys(current), ...Object.keys(previous)])
      const rows = []
      for (const name of names) {
        const hasCurrent = Object.hasOwn(current, name)
        const hasPrevious = Object.hasOwn(previous, name)
        if (!hasCurrent && !currentComplete) continue
        if (!hasPrevious && !previousComplete) continue
        const after = hasCurrent ? Number(current[name]) || 0 : 0
        const before = hasPrevious ? Number(previous[name]) || 0 : 0
        if (after !== before) rows.push({ name, before, after, delta: after - before })
      }
      return rows.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 6)
    }

    const currentCategories = Object.create(null)
    const hasCategories = Array.isArray(system.categories)
    for (const entry of (hasCategories ? system.categories : [])) {
      if (entry && typeof entry.name === 'string') currentCategories[entry.name] = Number(entry.bytes) || 0
    }
    const currentCategoriesComplete = hasCategories && system.incomplete !== true && SYSTEM_CATEGORY_NAMES.every(name => Object.hasOwn(currentCategories, name))
    const categoryDiffs = diffMaps(currentCategories, asMap(baseline.categories), currentCategoriesComplete, baseline.categoriesComplete === true)

    const currentFolders = Object.create(null)
    const hasFolderTree = Array.isArray(system.tree?.children)
    for (const child of (hasFolderTree ? system.tree.children : [])) {
      if (child && typeof child.name === 'string') currentFolders[child.name] = Number(child.bytes) || 0
    }
    const folderDiffs = diffMaps(currentFolders, asMap(baseline.folders), hasFolderTree && system.treeTrimmed !== true && system.incomplete !== true, baseline.foldersComplete === true)

    const categoryLabel = (name) => {
      const key = 'project.category.' + name
      const text = t(key)
      return text === key ? name : text
    }
    const shortTime = (iso) => {
      const date = new Date(iso)
      return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleString()
    }

    // 折线图只展示最近 30 条历史与本次；下拉仍可选择全部历史作为基准。
    const showTrend = history.length >= 2
    const trendHistory = history.slice(0, 30).map((entry, idx) => ({ ...entry, historyIndex: idx })).reverse()
    const trendPoints = [...trendHistory, { scannedAt: scannedAt || '', bytes: currentBytes, current: true }]
    const pointBytes = point => Math.max(0, Number(point.bytes) || 0)
    const trendValues = trendPoints.map(pointBytes)
    const minTrendBytes = Math.min(...trendValues)
    const maxTrendBytes = Math.max(...trendValues)
    const trendSpread = maxTrendBytes - minTrendBytes
    const trendPadding = trendSpread > 0 ? trendSpread * 0.15 : Math.max(maxTrendBytes * 0.05, 1)
    const trendMin = Math.max(0, minTrendBytes - trendPadding)
    const trendMax = maxTrendBytes + trendPadding
    const trendRange = trendMax - trendMin || 1
    // 趋势详情的容量需要足够精度：例如 1.40 GiB 附近相差 5 MiB 仍要可区分。
    const formatTrendSize = value => {
      const abs = Math.max(0, Number(value) || 0)
      if (abs >= 1024 ** 4) return (abs / 1024 ** 4).toFixed(3) + ' TB'
      if (abs >= 1024 ** 3) return (abs / 1024 ** 3).toFixed(3) + ' GB'
      if (abs >= 1024 ** 2) return (abs / 1024 ** 2).toFixed(3) + ' MB'
      if (abs >= 1024) return (abs / 1024).toFixed(2) + ' KB'
      return (Math.round(abs * 10) / 10) + ' B'
    }
    const chartWidth = Math.max(420, Math.min(720, Math.round(160 + trendPoints.length * 22)))
    const chartHeight = 210
    const chartLeft = 78
    const chartRight = 28
    const chartTop = 18
    const chartBottom = 48
    const plotWidth = chartWidth - chartLeft - chartRight
    const plotHeight = chartHeight - chartTop - chartBottom
    const plotBottom = chartTop + plotHeight
    const xAt = index => chartLeft + (index / Math.max(1, trendPoints.length - 1)) * plotWidth
    const yAt = bytes => chartTop + ((trendMax - Math.max(trendMin, Math.min(trendMax, bytes))) / trendRange) * plotHeight
    const yTicks = [trendMax, (trendMax + trendMin) / 2, trendMin]
    const xLabelIndices = trendPoints.length <= 6
      ? trendPoints.map((_, index) => index)
      : [...new Set([0, Math.round((trendPoints.length - 1) * 0.25), Math.round((trendPoints.length - 1) * 0.5), Math.round((trendPoints.length - 1) * 0.75), trendPoints.length - 1])]
    const padTime = value => String(value).padStart(2, '0')
    const axisTime = iso => {
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return { date: String(iso).slice(0, 10), time: '' }
      return {
        date: `${date.getFullYear()}-${padTime(date.getMonth() + 1)}-${padTime(date.getDate())}`,
        time: `${padTime(date.getHours())}:${padTime(date.getMinutes())}`,
      }
    }
    const pointLabel = point => point.current
      ? t('cleanup.history.current')
      : point.historyIndex === safeIndex ? t('cleanup.history.selected') : t('cleanup.history.historyPoint')
    const pointLabelText = point => `${pointLabel(point)} · ${shortTime(point.scannedAt)} · ${formatTrendSize(pointBytes(point))}`
    const activeTrendIndex = Number.isInteger(hoveredTrend) && hoveredTrend >= 0 && hoveredTrend < trendPoints.length ? hoveredTrend : null
    const activeTrendPoint = activeTrendIndex === null ? null : trendPoints[activeTrendIndex]
    const trendDetail = activeTrendPoint
      ? t('cleanup.history.pointDetail', { label: pointLabel(activeTrendPoint), time: shortTime(activeTrendPoint.scannedAt), size: formatTrendSize(pointBytes(activeTrendPoint)) })
      : t('cleanup.history.trendHint')
    const linePath = trendPoints.map((point, index) => `${index === 0 ? 'M' : 'L'} ${xAt(index).toFixed(2)} ${yAt(pointBytes(point)).toFixed(2)}`).join(' ')
    const areaPath = `${linePath} L ${xAt(trendPoints.length - 1).toFixed(2)} ${plotBottom} L ${xAt(0).toFixed(2)} ${plotBottom} Z`

    const surface = svcSurfaceStyle()
    const metricCell = { padding: '8px 10px', borderRadius: 8, background: 'var(--dsh-svc-page-bg)', border: '1px solid var(--dsh-svc-border)', minWidth: 0, display: 'grid', gap: 3 }
    const diffList = (rows, labelFn, prefix) => h('div', { style: { display: 'grid', gap: 4, minWidth: 0 } },
      rows.map(row => h('div', { key: row.name, 'data-testid': prefix + row.name, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12, padding: '3px 0', borderBottom: '1px solid var(--dsh-svc-border)' } },
        h('span', { style: { minWidth: 0, overflowWrap: 'anywhere' } }, labelFn(row.name)),
        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, flex: '0 0 auto', fontVariantNumeric: 'tabular-nums' } },
          h('span', { style: { color: 'var(--dsh-svc-text-muted)', fontSize: 11 } }, formatSize(row.before), ' → ', formatSize(row.after)),
          deltaBadge(t, row.delta)))))

    return h('section', { 'data-testid': 'cleanup-history-compare', style: { ...surface, padding: '12px 14px', minWidth: 0 } },
      h('div', { style: { ...lineStyle, marginBottom: 10 } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
          h('strong', { style: { fontSize: 13 } }, t('cleanup.history.title')),
          h('span', { style: { ...hint, margin: 0 } }, t('cleanup.history.count', { count: history.length }))),
        history.length === 1 ? h('span', { style: { ...hint, margin: 0 } },
          t('cleanup.history.prev', { time: shortTime(baseline.scannedAt), size: formatTrendSize(baseline.bytes) })) : h('select', {
          'aria-label': t('cleanup.history.baseline'),
          'data-testid': 'cleanup-history-baseline',
          value: String(safeIndex),
          onChange: e => onBaselineChange(Number(e.target.value)),
          style: { maxWidth: '100%', background: 'var(--dsh-svc-content-bg)', color: 'inherit', borderRadius: 7, padding: '4px 8px', border: '1px solid var(--dsh-svc-border)', fontSize: 12 },
        }, history.map((entry, idx) => h('option', { key: entry.scannedAt + '-' + idx, value: String(idx) },
          t(idx === 0 ? 'cleanup.history.prev' : 'cleanup.history.entry', { time: shortTime(entry.scannedAt), size: formatTrendSize(entry.bytes) }))))),
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 8 } },
        h('div', { style: metricCell, 'data-testid': 'history-delta-bytes' },
          h('div', { style: { ...hint, margin: 0, fontSize: 11 } }, t('cleanup.history.total')),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            deltaBadge(t, bytesDelta, formatSignedSize, pctText),
            h('span', { style: { fontSize: 11, color: 'var(--dsh-svc-text-muted)', fontVariantNumeric: 'tabular-nums' } }, formatTrendSize(baseline.bytes), ' → ', formatTrendSize(currentBytes)))),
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
      showTrend ? h('div', { 'data-testid': 'cleanup-history-trend', style: { marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--dsh-svc-border)', minWidth: 0 } },
        h('div', { style: { ...lineStyle, alignItems: 'center', marginBottom: 5 } },
          h('strong', { style: { fontSize: 12, fontWeight: 650 } }, t('cleanup.history.trend')),
          h('span', { style: { ...hint, margin: 0, fontSize: 11 } }, t('cleanup.history.trendCount', { count: trendPoints.length }))),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', fontSize: 11, color: 'var(--dsh-svc-text-muted)', marginBottom: 5 } },
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
            h('span', { 'aria-hidden': true, style: { width: 8, height: 8, borderRadius: '50%', background: 'var(--dsh-svc-brand)', display: 'inline-block' } }),
            t('cleanup.history.legendBaseline')),
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
            h('span', { 'aria-hidden': true, style: { width: 8, height: 8, borderRadius: '50%', background: '#159669', display: 'inline-block' } }),
            t('cleanup.history.legendCurrent')),
          safeIndex >= 30 ? h('span', { 'data-testid': 'cleanup-history-outside-trend', style: { color: 'var(--dsh-svc-warning)' } }, t('cleanup.history.outsideTrend')) : null),
        h('div', {
          role: 'status',
          'aria-live': 'polite',
          'data-testid': 'cleanup-history-trend-detail',
          style: { ...hint, margin: '0 0 4px', minHeight: 17, fontSize: 11, color: activeTrendPoint ? 'var(--dsh-svc-text)' : 'var(--dsh-svc-text-muted)' },
        }, trendDetail),
        h('div', { ref: trendScrollRef, 'data-testid': 'cleanup-history-trend-scroll', style: { maxWidth: '100%', overflowX: 'auto', overflowY: 'hidden', WebkitOverflowScrolling: 'touch', paddingBottom: 2 } },
          h('svg', {
            'data-testid': 'history-trend-svg',
            viewBox: `0 0 ${chartWidth} ${chartHeight}`,
            role: 'group',
            'aria-label': t('cleanup.history.trendAria', { count: trendPoints.length }),
            style: { display: 'block', width: '100%', minWidth: chartWidth, height: 'auto', overflow: 'visible' },
          },
            h('g', { 'data-testid': 'history-trend-yaxis' },
              yTicks.map((tick, index) => {
                const y = yAt(tick)
                return h('g', { key: 'y-tick-' + index },
                  h('line', { x1: chartLeft, x2: chartLeft + plotWidth, y1: y, y2: y, style: { stroke: 'var(--dsh-svc-border)', strokeWidth: 1, strokeDasharray: index === 2 ? 'none' : '3 4' } }),
                  h('text', { x: chartLeft - 10, y: y + 3.5, textAnchor: 'end', style: { fill: 'var(--dsh-svc-text-muted)', fontSize: 10 } }, formatTrendSize(tick)))
              })),
            h('line', { x1: chartLeft, x2: chartLeft + plotWidth, y1: plotBottom, y2: plotBottom, style: { stroke: 'var(--dsh-svc-border)', strokeWidth: 1 } }),
            h('path', { d: areaPath, style: { fill: 'var(--dsh-svc-brand)', opacity: 0.08, pointerEvents: 'none' } }),
            h('path', { 'data-testid': 'history-trend-line', d: linePath, style: { fill: 'none', stroke: 'var(--dsh-svc-brand)', strokeWidth: 2.5, strokeLinecap: 'round', strokeLinejoin: 'round', pointerEvents: 'none' } }),
            h('g', { 'data-testid': 'history-trend-xaxis' },
              xLabelIndices.map(index => {
                const point = trendPoints[index]
                const isSelected = !point.current && point.historyIndex === safeIndex
                const parts = axisTime(point.scannedAt)
                const anchor = index === 0 ? 'start' : index === trendPoints.length - 1 ? 'end' : 'middle'
                const color = isSelected ? 'var(--dsh-svc-brand)' : 'var(--dsh-svc-text-muted)'
                const secondLine = point.current ? (parts.time ? `${parts.date} ${parts.time}` : parts.date) : parts.time
                return h('g', { key: 'x-label-' + index },
                  h('line', { x1: xAt(index), x2: xAt(index), y1: plotBottom, y2: plotBottom + 4, style: { stroke: 'var(--dsh-svc-border)', strokeWidth: 1 } }),
                  h('text', { x: xAt(index), y: chartHeight - 24, textAnchor: anchor, style: { fill: color, fontSize: 10, fontWeight: isSelected ? 700 : 400 } }, point.current ? t('cleanup.history.current') : parts.date),
                  secondLine ? h('text', { x: xAt(index), y: chartHeight - 10, textAnchor: anchor, style: { fill: color, fontSize: 10 } }, secondLine) : null)
              })),
            trendPoints.map((point, index) => {
              const px = xAt(index)
              const py = yAt(pointBytes(point))
              const isSelected = !point.current && point.historyIndex === safeIndex
              const isHovered = activeTrendIndex === index
              const label = pointLabelText(point)
              if (point.current) {
                return h('g', {
                  key: 'trend-current',
                  transform: `translate(${px},${py})`,
                  tabIndex: 0,
                  focusable: 'true',
                  'data-testid': 'history-trend-current',
                  'aria-label': label,
                  onMouseEnter: () => setHoveredTrend(index),
                  onMouseLeave: () => setHoveredTrend(previous => previous === index ? null : previous),
                  onFocus: () => setHoveredTrend(index),
                  onBlur: () => setHoveredTrend(previous => previous === index ? null : previous),
                  style: { cursor: 'default', outline: 'none' },
                },
                  h('circle', { r: 14, style: { fill: 'transparent' } }),
                  isHovered ? h('circle', { r: 9.5, style: { fill: 'none', stroke: '#159669', strokeWidth: 1.5, opacity: 0.55 } }) : null,
                  h('circle', { r: 6, style: { fill: '#159669', stroke: 'var(--dsh-svc-content-bg)', strokeWidth: 2, pointerEvents: 'none' } }),
                  h('circle', { r: 2.2, style: { fill: '#fff', pointerEvents: 'none' } }))
              }
              return h('g', {
                key: 'trend-point-' + point.historyIndex,
                transform: `translate(${px},${py})`,
                role: 'button',
                tabIndex: 0,
                focusable: 'true',
                'aria-label': label,
                'aria-pressed': isSelected,
                'data-testid': 'history-trend-' + point.historyIndex,
                onClick: () => onBaselineChange(point.historyIndex),
                onKeyDown: event => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  onBaselineChange(point.historyIndex)
                },
                onMouseEnter: () => setHoveredTrend(index),
                onMouseLeave: () => setHoveredTrend(previous => previous === index ? null : previous),
                onFocus: () => setHoveredTrend(index),
                onBlur: () => setHoveredTrend(previous => previous === index ? null : previous),
                style: { cursor: 'pointer', outline: 'none' },
              },
                h('circle', { r: 14, style: { fill: 'transparent' } }),
                isSelected || isHovered ? h('circle', { r: isSelected ? 9 : 7.5, style: { fill: 'none', stroke: 'var(--dsh-svc-brand)', strokeWidth: isSelected ? 1.5 : 1, opacity: isSelected ? 0.65 : 0.4 } }) : null,
                h('circle', { r: isSelected ? 5 : 3.5, style: { fill: isSelected ? 'var(--dsh-svc-brand)' : 'var(--dsh-svc-content-bg)', stroke: 'var(--dsh-svc-brand)', strokeWidth: 2, pointerEvents: 'none' } }))
            })))) : null)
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
      const userData = (row.dataBytes ?? 0) + (row.recordBytes ?? 0)
      const parts = [row.installBytes ?? 0, userData, cache, history]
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

  function SystemDashboard({ system, scannedAt, items, selectedItems, eligibleTotal, plugins, history, baselineIndex, onBaselineChange, hint, actionSlot, viewStateRef }) {
    const t = useTranslation()
    if (!system) return null
    const inside = item => item.available !== false && item.group !== 'tmp' && !!item.folder
    const candidates = items.filter(inside)
    const total = eligibleTotal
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
      const subset = candidates.filter(item => item.folder === name)
      const bytes = legacyEligibleTotal(subset)
      return h('span', { 'data-testid': 'cleanup-folder-status-' + name, style: { ...hint, margin: 0, display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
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
        actionSlot,
        middleSlot: h(HistoryCompare, { system, scannedAt, eligibleTotal: total, history, baselineIndex, onBaselineChange, hint }),
        extraDetails: plugins.length ? h(PluginRanking, { plugins, items, hint }) : null,
        viewStateRef,
      }),
      h('p', { style: { ...hint, marginTop: 6 } }, t(system.incomplete ? 'cleanup.dash.partial' : 'cleanup.dash.note')))
  }

  function SpaceAdvisor({ scanId, hint, onResult, loadLatest, locked, resultContent = null, memoryRef = null }) {
    const t = useTranslation()
    const mem = memoryRef?.current
    const [models, setModels] = useState(() => Array.isArray(mem?.models) ? mem.models : [])
    const [choice, select] = useState(() => mem?.choice ?? '')
    const [effort, setEffort] = useState(() => mem?.effort ?? '')
    const [reason, setReason] = useState('')
    const [log, setLog] = useState(null)
    const levels = models[choice]?.reasoning?.efforts ?? []
    const [state, update] = useState(() => (Array.isArray(mem?.models) && mem.models.length > 0 ? 'ready' : 'idle'))
    const mounted = React.useRef(true)
    useEffect(() => {
      mounted.current = true
      return () => { mounted.current = false }
    }, [])
    useEffect(() => {
      if (memoryRef) memoryRef.current = { ...(memoryRef.current || {}), models, choice, effort }
    }, [models, choice, effort])
    const busy = state === 'loading' || state === 'running'
    const reset = () => { setEffort(''); setLog(null); setReason('') }
    const load = async () => {
      reset()
      update('loading')
      try {
        const res = await rpcCall('cleanup-models', {})
        if (!mounted.current) return
        if (!res?.ok || !res.value?.models?.length) throw new Error()
        setModels(res.value.models)
        update('ready')
      } catch { if (mounted.current) update('failed') }
    }
    useEffect(() => {
      if (state !== 'running') return
      let stopped = false, cancel
      const poll = async () => {
        try {
          const res = await rpcCall('cleanup-analysis-status', { scanId })
          if (!stopped && mounted.current && res?.ok) setLog(res.value)
        } catch { /* Progress must not interrupt analysis. */ }
        if (!stopped && mounted.current) cancel = ctx.timer.timeout(poll, 1200)
      }
      cancel = ctx.timer.timeout(poll, 800)
      return () => { stopped = true; cancel?.() }
    }, [state, scanId])
    const start = async () => {
      const model = models[choice]
      if (!model || busy) return
      update('running')
      setReason('')
      setLog(null)
      try {
        const res = await rpcCall('cleanup-analyze', { scanId, provider: model.provider, model: model.id, ...(effort ? { reasoningEffort: effort } : {}), en: t('cleanup.title') === SPACE_CLEANUP_I18N.en['cleanup.title'] })
        if (!res?.ok) throw new Error(res?.error)
        onResult(res.value)
        if (mounted.current) update('ready')
      } catch (failure) {
        if (!mounted.current) return
        const code = failure?.message
        if (Object.hasOwn(SPACE_CLEANUP_I18N.en, 'cleanup.ai.error.' + code)) setReason(code)
        update('failed')
      }
      try {
        const res = await rpcCall('cleanup-analysis-status', { scanId })
        if (mounted.current && res?.ok && res.value?.ended) setLog(res.value)
      } catch { /* Best effort only. */ }
    }
    return h('details', {
      style: svcSurfaceStyle({ padding: '10px 12px' }),
      'data-testid': 'cleanup-ai',
      open: mem?.open || undefined,
      onToggle: e => {
        if (memoryRef) memoryRef.current = { ...(memoryRef.current || {}), open: Boolean(e.currentTarget.open) }
        if (e.currentTarget.open && state === 'idle') load()
      },
    },
      h('summary', { style: { cursor: 'pointer', fontWeight: 600, fontSize: 13 } }, '✦ ', t('cleanup.ai.systemTitle')),
      h('p', { style: { ...hint, margin: '6px 0 8px' } }, t('cleanup.ai.systemInfo')),
      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' } },
        h('select', { 'aria-label': t('cleanup.ai.model'), 'data-testid': 'cleanup-ai-model', disabled: busy, value: choice, style: { maxWidth: '100%', minWidth: 0, flex: '1 1 180px', padding: 6, borderRadius: 8, border: '1px solid var(--dsh-svc-border)', color: 'var(--dsh-svc-text)', background: 'var(--dsh-svc-content-bg)' }, onChange: e => { select(e.target.value); reset(); update('ready') } },
          h('option', { value: '', disabled: true }, t('cleanup.ai.model')), models.map((m, i) => h('option', { key: i, value: String(i) }, m.provider + ' / ' + m.id))),
        levels.length ? h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, maxWidth: '100%' } }, t('cleanup.ai.level'),
          h('select', { 'data-testid': 'cleanup-ai-effort', value: effort, disabled: busy, style: { minWidth: 0, padding: 6, borderRadius: 8, border: '1px solid var(--dsh-svc-border)', color: 'var(--dsh-svc-text)', background: 'var(--dsh-svc-content-bg)' }, onChange: e => { reset(); setEffort(e.target.value); update('ready') } },
            h('option', { value: '' }, t('cleanup.ai.default')), levels.map(level => h('option', { key: level.id, value: level.id }, level.name || level.id)))) : null,
        h('button', { type: 'button', className: svcButtonClass('brandGhost', 'sm'), disabled: busy || locked || !choice || reason === 'stale', onClick: start }, t(state === 'running' ? 'cleanup.ai.wait' : state === 'failed' ? 'cleanup.ai.again' : 'cleanup.ai.start'))),
      busy ? h('progress', { 'aria-label': t('cleanup.ai'), style: { width: '100%', height: 5, marginTop: 8 } }) : null,
      state === 'running' && log ? h('div', { role: 'status', style: hint }, t('cleanup.ai.' + log.phase), ' · ', log.seconds, 's') : null,
      state === 'failed' ? h('div', { role: 'alert', style: { ...hint, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', color: 'var(--dsh-svc-danger)' } },
        h('span', null, t(reason ? 'cleanup.ai.error.' + reason : 'cleanup.ai.fail')),
        reason === 'stale' ? h('button', { type: 'button', className: svcButtonClass('brandGhost', 'sm'), disabled: locked, onClick: loadLatest, 'data-testid': 'cleanup-ai-latest' }, t('cleanup.loadLatest')) : null,
        !choice || ['model', 'effort'].includes(reason) ? h('button', { type: 'button', className: svcButtonClass('brandGhost', 'sm'), onClick: () => { select(''); setModels([]); load() } }, t('cleanup.ai.retry')) : null) : null,
      log ? h('details', { style: hint }, h('summary', { style: { cursor: 'pointer' } }, t('cleanup.ai.log')), t('cleanup.ai.stats', { ...log, finish: log.finish || '—' }), log.error ? ' · ' + log.error : null) : null,
      resultContent)
  }

  const units = { minutes: 1, hours: 60, daysUnit: 1440 }
  const retentionLimit = mode => mode === 'days' ? 365 : 1000
  const localDate = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  const localTime = date => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  const upcoming = settings => {
    const period = Math.round(settings.intervalHours * 3600000)
    const start = settings.startAt
    const now = Date.now()
    return !start ? null : new Date(start > now ? start : start + (Math.floor((now - start) / period) + 1) * period)
  }
  const cleanupSettingsFrom = (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const interval = Number(value.intervalHours)
    const retentionMode = value.retentionMode === 'days' ? 'days' : 'count'
    const max = retentionLimit(retentionMode)
    const rawValue = Number(value.retentionValue)
    const retentionValue = Number.isInteger(rawValue) ? Math.min(max, Math.max(1, rawValue)) : retentionMode === 'days' ? 30 : 100
    return {
      enabled: value.enabled === true,
      intervalHours: interval >= 0.25 && interval <= 720 ? interval : 24,
      startAt: value.startAt,
      retentionMode,
      retentionValue,
    }
  }
  const fillNext = (draft, next) => {
    if (!next) {
      const minutes = Number(draft.interval) * units[draft.unit]
      if (!Number.isInteger(minutes) || minutes < 15 || minutes > 43200) return draft
      next = new Date((Math.floor(Date.now() / 60000) + minutes) * 60000)
    } else {
      // 分钟级输入会截断秒数；若已落在当前分钟内则向上取整至下一分钟，避免立即保存误触发过期校验。
      const minFuture = (Math.floor(Date.now() / 60000) + 1) * 60000
      if (next.getTime() < minFuture) next = new Date(minFuture)
    }
    return { ...draft, date: localDate(next), time: localTime(next), startAt: next.getTime() }
  }
  const cleanupSettingsDraft = settings => {
    const minutes = Math.round(settings.intervalHours * 60)
    const unit = minutes % 1440 === 0 ? 'daysUnit' : minutes % 60 === 0 ? 'hours' : 'minutes'
    return fillNext({ ...settings, unit, interval: String(minutes / units[unit]), retentionValue: String(settings.retentionValue) }, upcoming(settings))
  }
  const cleanupSettingsPayload = (draft) => {
    const intervalMinutes = Number(draft.interval) * units[draft.unit]
    if (!/^\d+$/.test(draft.interval) || !Number.isInteger(intervalMinutes) || intervalMinutes < 15 || intervalMinutes > 43200) return null
    const retentionMode = draft?.retentionMode
    if (retentionMode !== 'count' && retentionMode !== 'days') return null
    const raw = String(draft?.retentionValue ?? '').trim()
    if (!/^\d+$/.test(raw)) return null
    const retentionValue = Number(raw)
    const max = retentionLimit(retentionMode)
    if (!Number.isInteger(retentionValue) || retentionValue < 1 || retentionValue > max) return null
    if (!draft.enabled) return { enabled: false, intervalMinutes, retentionMode, retentionValue }
    const next = new Date(`${draft.date}T${draft.time}:00`)
    if (!Number.isFinite(next.getTime()) || next <= new Date() || localDate(next) !== draft.date || localTime(next) !== draft.time) return 'badTime'
    return { enabled: true, intervalMinutes, retentionMode, retentionValue, startAt: next.getTime() }
  }

  function CleanupSection() {
    const translate = useTranslation()
    const [target, setTarget] = useState('system')
    const [systemAdvice, setSystemAdvice] = useState(null)
    const [scan, setScan] = useState({ status: 'idle', items: [], warnings: [], cached: false })
    const [history, setHistory] = useState([])
    const [baselineIndex, setBaselineIndex] = useState(0)
    const [selected, setSelected] = useState(() => new Set())
    const [expanded, setExpanded] = useState(() => new Set())
    const [plan, setPlan] = useState(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState(null)
    const [results, setResults] = useState(null)
    const [settings, setSettings] = useState(null)
    const [settingsDraft, setSettingsDraft] = useState(null)
    const [estimate, setEstimate] = useState(null)
    const [settingsBusy, setSettingsBusy] = useState(false)
    const [settingsError, setSettingsError] = useState(null)
    const manualScanStarted = React.useRef(false)
    const [newResult, setNewResult] = useState(false)
    const [activeRun, setActiveRun] = useState(null)
    const [manualScanning, setManualScanning] = useState(false)
    const [cancelling, setCancelling] = useState(false)
    const [scanNotice, setScanNotice] = useState(null)
    const [serverNextAt, setServerNextAt] = useState(null)
    const mounted = React.useRef(true)
    const advisorMemoryRef = React.useRef({ models: [], choice: '', effort: '', open: false })
    const systemViewStateRef = React.useRef(null)
    const scanBusy = manualScanning || activeRun !== null

    const projectSpace = useProjectSpace()
    const project = projectSpace.report

    useEffect(() => {
      mounted.current = true
      return () => { mounted.current = false }
    }, [])

    const showSaved = value => {
      const latest = value.latest
      if (Object.hasOwn(value, 'nextAt')) setServerNextAt(Number.isFinite(value.nextAt) ? value.nextAt : null)
      setEstimate(value.estimate ?? null)
      setHistory(Array.isArray(value.history) ? value.history : [])
      setBaselineIndex(0)
      if (latest) setScan({ ...latest, status: 'ready', cached: true,
        items: Array.isArray(latest.items) ? latest.items : [], warnings: Array.isArray(latest.warnings) ? latest.warnings : [] })
    }
    const loadLatest = async () => {
      if (busy || plan || scanBusy) return
      setBusy(true)
      setError(null)
      setScanNotice(null)
      try {
        const res = await rpcCall('cleanup-history', {})
        if (!res?.ok || !res.value) throw new Error()
        if (!res.value.latest) { setError(translate('cleanup.noLatest')); return }
        setSelected(new Set())
        setExpanded(new Set())
        setSystemAdvice(null)
        setResults(null)
        setNewResult(false)
        showSaved(res.value)
      } catch { setError(translate('cleanup.reloadFailed')) }
      finally { setBusy(false) }
    }

    // 同一条轻量版本检查：手动启动先 150ms 查找运行标识，扫描中 700ms，
    // 空闲时沿用每分钟检查；页面不可见时停表，恢复可见立即补查一次。
    useEffect(() => {
      if (target !== 'system') return
      let stopped = false, timer, checking = false, unsupported = false, firstManual = true
      const currentRunId = activeRun?.id
      const delay = () => {
        if (activeRun?.id) return 700
        if (manualScanning) return firstManual ? 150 : 700
        // 临近计划时刻补查一次，否则短任务可能在两次分钟级检查之间已结束。
        const until = serverNextAt - Date.now()
        return until > 0 ? Math.min(60000, until + 500) : 60000
      }
      const arm = milliseconds => {
        if (stopped || unsupported) return
        timer?.()
        timer = ctx.timer.timeout(check, milliseconds)
      }
      const check = async () => {
        timer = undefined
        if (stopped || checking || unsupported || (typeof document !== 'undefined' && document.hidden)) return
        checking = true
        firstManual = false
        try {
          const res = await rpcCall('cleanup-scan-version', {})
          if (stopped) return
          if (res?.error === 'unknown-endpoint' || res?.error === 'unsupported') { unsupported = true; return }
          if (res?.ok) {
            if (Object.hasOwn(res.value ?? {}, 'nextAt')) setServerNextAt(Number.isFinite(res.value.nextAt) ? res.value.nextAt : null)
            if (res.value?.scanId && res.value.scanId !== scan.scanId) setNewResult(true)
            if (res.value?.running?.id) {
              setActiveRun(previous => previous?.id === res.value.running.id ? previous : res.value.running)
              if (res.value.running.id !== currentRunId) setCancelling(false)
            } else {
              setActiveRun(previous => previous?.id ? null : previous)
              setCancelling(false)
            }
          }
        } catch { /* 临时断线不影响当前报告 */ }
        finally { checking = false }
        if (!stopped && !unsupported && !(typeof document !== 'undefined' && document.hidden)) arm(delay())
      }
      const onVisibility = () => {
        if (typeof document !== 'undefined' && document.hidden) {
          timer?.()
          timer = undefined
        } else if (!checking && !timer) arm(0)
      }
      arm(delay())
      if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', onVisibility)
      return () => {
        stopped = true
        timer?.()
        if (typeof document !== 'undefined') document.removeEventListener?.('visibilitychange', onVisibility)
      }
    }, [target, scan.scanId, activeRun?.id, scanBusy, serverNextAt])

    useEffect(() => {
      setNewResult(false)
    }, [target])

    // 进入页面只读取本地已保存的最近扫描记录和历史列表，绝不自动触发磁盘扫描。
    useEffect(() => {
      let stopped = false
      const loadSaved = async () => {
        try {
          const res = await rpcCall('cleanup-history', {})
          if (stopped || !res?.ok || !res.value) return
          const loadedSettings = cleanupSettingsFrom(res.value.settings)
          if (loadedSettings && !loadedSettings.startAt && res.value.nextAt) loadedSettings.startAt = res.value.nextAt
          if (loadedSettings !== null) {
            setSettings(loadedSettings)
          }
          if (manualScanStarted.current) return
          if (res.value.running?.id) setActiveRun(res.value.running)
          showSaved(res.value)
        } catch { /* 旧宿主或无历史记录时保持空态 */ }
      }
      loadSaved()
      return () => { stopped = true }
    }, [])

    const changeSettingsDraft = (patch) => {
      setSettingsDraft(previous => {
        if (!previous) return null
        const draft = { ...previous, ...patch }
        return 'interval' in patch || 'unit' in patch ? fillNext(draft) : draft
      })
      setSettingsError(null)
    }
    const changeRetentionMode = (rawMode) => {
      const retentionMode = rawMode === 'days' ? 'days' : 'count'
      setSettingsDraft(previous => {
        if (previous === null) return previous
        const numeric = Number(previous.retentionValue)
        const max = retentionLimit(retentionMode)
        const retentionValue = Number.isInteger(numeric) && numeric >= 1 ? Math.min(max, numeric) : retentionMode === 'days' ? 30 : 100
        return { ...previous, retentionMode, retentionValue: String(retentionValue) }
      })
      setSettingsError(null)
    }
    const openSettings = enabled => {
      setSettingsError(null)
      setSettingsDraft(cleanupSettingsDraft({ ...settings, enabled }))
    }
    const saveSettings = async () => {
      if (!settingsDraft || settingsBusy) return
      const payload = cleanupSettingsPayload(settingsDraft)
      if (payload === 'badTime') return setSettingsError(translate('cleanup.settings.badTime'))
      if (!payload) return setSettingsError(translate('cleanup.settings.invalid'))
      setSettingsBusy(true)
      setSettingsError(null)
      try {
        const res = await rpcCall('cleanup-settings-save', payload)
        if (!res || res.ok === false) throw new Error(typeof res?.error === 'string' ? res.error : 'generic')
        setSettings(cleanupSettingsFrom(res.value?.settings) ?? { ...payload, intervalHours: payload.intervalMinutes / 60 })
        if (Object.hasOwn(res.value ?? {}, 'nextAt')) setServerNextAt(Number.isFinite(res.value.nextAt) ? res.value.nextAt : null)
        setEstimate(res.value?.estimate ?? null)
        if (Array.isArray(res.value?.history)) {
          // 页面打开期间可能已有新的定时快照，不能拿当前扫描自身或更晚的记录当基准。
          setHistory(res.value.history.filter(entry => !scan.scannedAt || Date.parse(entry.scannedAt) < Date.parse(scan.scannedAt)))
          setBaselineIndex(0)
        }
        setSettingsDraft(null)
      } catch (failure) {
        const key = 'cleanup.settings.error.' + String(failure?.message || '')
        const text = translate(key)
        setSettingsError(text === key ? errorMessage(translate, failure?.message) : text)
      } finally {
        setSettingsBusy(false)
      }
    }

    const runSystemScan = async () => {
      if (busy || plan || scanBusy) return
      manualScanStarted.current = true
      setManualScanning(true)
      setCancelling(false)
      setScanNotice(null)
      setNewResult(false)
      setError(null)
      let keepActiveRun = false
      try {
        const res = await rpcCall('cleanup-scan', {})
        if (!res || res.ok === false) throw new Error(res?.error || 'generic')
        if (!mounted.current) return
        setEstimate(res.value?.estimate ?? null)
        setSelected(new Set())
        setExpanded(new Set())
        setPlan(null)
        setResults(null)
        setActiveRun(null)
        setCancelling(false)
        setScanNotice(null)
        setNewResult(false)
        setSystemAdvice(null)
        if (Array.isArray(res.value?.history)) {
          setHistory(res.value.history)
          setBaselineIndex(0)
        }
        setScan({ status: 'ready', cached: false, items: Array.isArray(res.value?.items) ? res.value.items : [], warnings: Array.isArray(res.value?.warnings) ? res.value.warnings : [], scannedAt: res.value?.scannedAt, plugins: res.value?.plugins, scanId: res.value?.scanId, system: res.value?.system, eligibleBytes: res.value?.eligibleBytes })
      } catch (failure) {
        if (mounted.current) {
          const code = typeof failure?.message === 'string' && failure.message ? failure.message : 'generic'
          if (code === 'scan-busy') keepActiveRun = true
          setScanNotice({ code, kind: code === 'scan-cancelled' ? 'neutral' : 'danger' })
        }
      } finally {
        if (mounted.current) {
          setManualScanning(false)
          if (!keepActiveRun) {
            setActiveRun(null)
            setCancelling(false)
          }
        }
      }
    }

    const cancelSystemScan = async () => {
      const runId = activeRun?.id
      if (!runId || cancelling) return
      setCancelling(true)
      setScanNotice(null)
      try {
        const res = await rpcCall('cleanup-scan-cancel', { scanId: runId })
        if (!res || res.ok === false) throw new Error(res?.error || 'generic')
        if (mounted.current && !manualScanning) setScanNotice({ code: 'scan-cancelled', kind: 'neutral' })
      } catch (failure) {
        if (mounted.current) {
          setCancelling(false)
          const code = typeof failure?.message === 'string' && failure.message ? failure.message : 'generic'
          setScanNotice({ code, kind: 'danger' })
        }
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
      if (selectedItems.length === 0 || busy || scanBusy) return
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
      if (plan === null || busy || scanBusy) return
      setBusy(true)
      setError(null)
      try {
        const res = await rpcCall('cleanup-commit', { planId: plan.planId })
        if (!res || res.ok === false) throw new Error(res?.error || 'generic')
        const commitResults = res.value.results ?? []
        const allFailed = commitResults.length > 0 && commitResults.every((entry) => entry && entry.ok === false)
        setResults(commitResults)
        setEstimate(res.value.estimate ?? null)
        setPlan(null)
        if (!allFailed) {
          setSelected(new Set())
          setExpanded(new Set())
          setSystemAdvice(null)
          setScan({ status: 'idle', items: [], warnings: [] })
        }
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
    const eligibleTotalBytes = resolveEligibleTotal(scan)

    const renderCompactRow = (item) => {
      const disabled = item.available === false
      const checked = selected.has(item.id) && !disabled
      const coveredByAll = item.id === 'projcache-orphans' && selected.has('projcache-all') && !disabled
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
                categoryLabel ? tag(categoryLabel) : null,
                coveredByAll ? tag(translate('cleanup.includedInAll')) : null),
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
                names: recommendedItems.map(item => translate('cleanup.item.' + baseId(item.id))).join(translate('cleanup.listSeparator')),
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
      ? h('div', null,
          h(SpaceAdvisor, {
            key: scan.scanId,
            scanId: scan.scanId,
            loadLatest,
            hint,
            locked: busy || !!plan,
            memoryRef: advisorMemoryRef,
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
      h('button', { type: 'button', className: svcButtonClass('dangerGhost', 'sm'), 'data-testid': 'cleanup-preview', disabled: busy || scanBusy || selectedItems.length === 0, onClick: preview },
        busy && plan === null
          ? translate('cleanup.previewing')
          : selectedItems.length > 0
            ? translate('cleanup.previewWithSize', { size: formatSize(selectedBytes) })
            : translate('cleanup.preview')))

    const cleanupListCard = scan.status !== 'ready' ? null : h('section', { 'data-testid': 'cleanup-list-card', style: { ...surface, padding: 0, overflow: 'hidden' } },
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

    const isSystem = target === 'system'
    const scanActive = isSystem && scanBusy
    const backgroundScan = scanActive && activeRun?.background === true && !manualScanning
    const isScanning = isSystem ? scanActive : projectSpace.busy
    const scanButtonLabel = translate(isScanning ? 'cleanup.scan.loading' : 'cleanup.rescan')
    const scanButtonDisabled = isSystem
      ? (busy || plan !== null || scanActive)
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
          onChange: e => { setTarget(e.target.value); setNewResult(false) },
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

    const retentionMax = retentionLimit(settingsDraft?.retentionMode)
    const count = Number(settingsDraft?.retentionValue)
    const estimatedBytes = estimate && Math.round(estimate.baseBytes + count * estimate.entryBytes - 1)
    const settingsControl = {
      padding: '4px 8px',
      borderRadius: 6,
      border: '1px solid var(--dsh-svc-border)',
      background: 'var(--dsh-svc-content-bg)',
      color: 'var(--dsh-svc-text)',
      fontSize: 12,
      maxWidth: '100%',
    }
    const intervalLabel = draft => `${draft.interval} ${translate('cleanup.settings.' + draft.unit)}`
    const nextDate = settings?.enabled && (serverNextAt !== null ? new Date(serverNextAt) : upcoming(settings))
    const settingsLocked = settingsBusy || busy || !!plan
    const settingsButton = { display: 'flex', alignItems: 'center', minHeight: 32, background: 'transparent', border: 0, padding: 0, color: 'var(--dsh-svc-text)', cursor: settingsLocked ? 'default' : 'pointer', opacity: settingsLocked ? 0.6 : 1 }
    const settingsBlock = isSystem && settings !== null ? h('section', {
      'data-testid': 'cleanup-settings',
      style: { ...surface, display: 'flex', alignItems: 'center', gap: 10, padding: '6px 12px', marginTop: 8, minWidth: 0 },
    },
        h(SvcSwitch, {
          checked: settings.enabled,
          disabled: settingsLocked,
          testId: 'cleanup-settings-enabled',
          ariaLabel: translate('cleanup.settings.enabled'),
          ariaCheckedBoolean: true,
          onClick: () => openSettings(!settings.enabled),
        }),
        h('button', {
          type: 'button', 'aria-haspopup': 'dialog', disabled: settingsLocked, 'data-testid': 'cleanup-settings-summary',
          onClick: () => openSettings(settings.enabled),
          style: { ...settingsButton, flex: 1, minWidth: 0, textAlign: 'left', gap: 8, whiteSpace: 'normal' },
        },
          h('span', { 'data-testid': 'cleanup-settings-status', style: { flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 10px', lineHeight: 1.4 } },
            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
              h('strong', { style: { fontSize: 13 } }, translate('cleanup.settings.enabled')),
              h('span', { style: { fontSize: 11, fontWeight: 600, borderRadius: 99, padding: '1px 7px', color: settings.enabled ? 'var(--dsh-svc-text)' : 'var(--dsh-svc-text-muted)', background: settings.enabled ? 'rgba(21,150,105,.18)' : 'rgba(128,128,128,.14)' } },
                translate(settings.enabled ? 'cleanup.settings.on' : 'cleanup.settings.off'))),
            h('span', { style: { ...hint, margin: 0, display: 'inline-flex', flexWrap: 'wrap', gap: '2px 10px', fontVariantNumeric: 'tabular-nums' } },
              settings.enabled ? h('span', null, translate('cleanup.settings.frequency', { interval: intervalLabel(cleanupSettingsDraft(settings)) })) : null,
              nextDate ? h('span', { 'data-testid': 'cleanup-settings-next' }, translate('cleanup.settings.next', { time: `${localDate(nextDate)} ${localTime(nextDate)}` })) : null,
              h('span', null, translate(settings.retentionMode === 'days' ? 'cleanup.settings.keepDays' : 'cleanup.settings.keepCount', { value: settings.retentionValue })))),
          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 12, fontWeight: 600, color: 'var(--dsh-svc-brand)', flex: '0 0 auto' } },
            translate('cleanup.settings.title'), h('svg', { 'aria-hidden': true, width: 13, height: 13, viewBox: '0 0 16 16' },
              h('path', { d: 'M6 3l5 5-5 5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }))))) : null
    const settingsFields = settingsDraft && h('div', { 'data-testid': 'cleanup-settings-panel', style: { display: 'grid', gap: 12, margin: '8px 0', fontSize: 13 } },
        settingsDraft.enabled ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
          h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            translate('cleanup.settings.interval'),
            h('input', { type: 'number', min: settingsDraft.unit === 'minutes' ? 15 : 1, max: 43200 / units[settingsDraft.unit], step: 1,
              'data-testid': 'cleanup-settings-interval',
              value: settingsDraft.interval,
              disabled: settingsBusy,
              onChange: e => changeSettingsDraft({ interval: e.target.value }),
              style: { ...settingsControl, width: 82 },
            })),
          h('select', { 'aria-label': translate('cleanup.settings.unit'), 'data-testid': 'cleanup-settings-unit', style: settingsControl, value: settingsDraft.unit, disabled: settingsBusy,
            onChange: e => changeSettingsDraft({ unit: e.target.value }) }, Object.keys(units).map(unit => h('option', { key: unit, value: unit }, translate('cleanup.settings.' + unit))))) : null,
        settingsDraft.enabled ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
          h('label', { style: { display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } }, translate('cleanup.settings.start'),
            h('input', { type: 'time', 'data-testid': 'cleanup-settings-time', value: settingsDraft.time, disabled: settingsBusy, style: settingsControl, onChange: e => changeSettingsDraft({ time: e.target.value }) })),
          h('input', { type: 'date', min: localDate(new Date()), 'aria-label': translate('cleanup.settings.start'), 'data-testid': 'cleanup-settings-date', value: settingsDraft.date, disabled: settingsBusy, style: settingsControl, onChange: e => changeSettingsDraft({ date: e.target.value }) })) : null,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
          h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            translate('cleanup.settings.retention'),
            h('select', {
              'data-testid': 'cleanup-settings-retention-mode',
              value: settingsDraft.retentionMode,
              disabled: settingsBusy,
              onChange: e => changeRetentionMode(e.target.value),
              style: settingsControl,
            },
              h('option', { value: 'count' }, translate('cleanup.settings.mode.count')),
              h('option', { value: 'days' }, translate('cleanup.settings.mode.days'))))),
        h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          translate(settingsDraft.retentionMode === 'days' ? 'cleanup.settings.days' : 'cleanup.settings.count', { max: retentionMax }),
          h('input', {
            type: 'number',
            min: 1,
            max: retentionMax,
            step: 1,
            'data-testid': 'cleanup-settings-retention-value',
            value: settingsDraft.retentionValue,
            disabled: settingsBusy,
            onChange: e => changeSettingsDraft({ retentionValue: e.target.value }),
            style: { ...settingsControl, width: 88 },
          })),
        settingsDraft.retentionMode === 'days' ? h('span', { style: { ...hint, margin: 0 } }, translate('cleanup.settings.limit'))
          : Number.isInteger(count) && count >= 1 && count <= retentionMax ? h('span', {
            'data-testid': 'cleanup-settings-estimate', role: 'status', style: { ...hint, margin: 0 },
          }, estimate ? translate(estimatedBytes > estimate.maxBytes ? 'cleanup.settings.capped' : 'cleanup.settings.estimate', {
            size: formatSize(Math.min(estimatedBytes, estimate.maxBytes)),
          }) : translate('cleanup.settings.noSample')) : null)

    const systemMainActionArea = h('div', { style: { display: 'grid', gap: '10px' } },
      systemAdvisorBlock,
      cleanupListCard)

    const scanNoticeText = scanNotice === null ? null
      : scanNotice.code === 'scan-cancelled' ? translate('cleanup.scan.cancelled')
        : errorMessage(translate, scanNotice.code) + (scan.status === 'ready' && scanNotice.code === 'generic' ? ' ' + translate('cleanup.scan.keepOld') : '')
    const scanNoticeBlock = isSystem && scanNoticeText !== null ? h('p', {
      role: scanNotice.kind === 'danger' ? 'alert' : 'status',
      'data-testid': scanNotice.kind === 'danger' ? 'cleanup-scan-error' : 'cleanup-scan-cancelled',
      style: { ...hint, marginTop: '8px', color: scanNotice.kind === 'danger' ? 'var(--dsh-svc-danger)' : 'var(--dsh-svc-text-muted)' },
    }, scanNoticeText) : null
    const scanProgressBlock = scanActive ? h('section', {
      role: 'status',
      'aria-live': 'polite',
      'data-testid': 'cleanup-scan-progress',
      style: { ...surface, padding: '12px 14px', marginTop: '10px' },
    },
      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
        h('strong', { style: { fontSize: 13 } }, translate(backgroundScan ? 'cleanup.scan.background' : 'cleanup.scan.loading')),
        activeRun?.id ? h('button', {
          type: 'button',
          className: svcButtonClass('dangerGhost', 'sm'),
          'data-testid': 'cleanup-scan-cancel',
          disabled: cancelling,
          onClick: cancelSystemScan,
        }, translate(cancelling ? 'cleanup.scan.cancelling' : 'cleanup.scan.cancel')) : null),
      h('progress', { 'aria-label': translate('cleanup.scan.loading'), style: { width: '100%', height: 6, margin: '8px 0 0' } }),
      cancelling ? h('p', { style: hint }, translate('cleanup.scan.cancellingHint')) : null,
      scan.status === 'ready' ? h('p', { style: hint }, translate('cleanup.scan.keepOld')) : null) : null

    return h('div', { 'data-testid': 'cleanup-root' },
      h(SvcSectionHeader, { title: translate('cleanup.title') }),
      toolbar,
      settingsBlock,
      isSystem ? h('div', { 'data-testid': 'cleanup-system-view' },
        scanNoticeBlock,
        scanProgressBlock,
        newResult ? h('div', { role: 'status', style: { ...hint, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 8 } },
          translate('cleanup.newResult'),
          h('button', { type: 'button', 'data-testid': 'cleanup-load-latest', className: svcButtonClass('brandGhost', 'sm'), disabled: busy || !!plan || scanBusy, onClick: loadLatest }, translate('cleanup.loadLatest'))) : null,
        error !== null ? h('p', { role: 'alert', 'data-testid': 'cleanup-error', style: { ...hint, marginTop: '8px', color: 'var(--dsh-svc-danger)' } }, error) : null,
        scan.status === 'ready' ? scan.warnings.map((warning, index) => h('p', { key: index, role: 'status', style: { ...hint, marginTop: '8px', color: 'var(--dsh-svc-warning)' }, 'data-testid': 'cleanup-warning-' + warning.code }, translate('cleanup.warning.' + warning.code, warning))) : null,
        resultsBlock,
        scan.status === 'idle' ? h('p', { 'data-testid': 'cleanup-idle-hint', role: 'status', style: { ...hint, marginTop: '12px' } }, translate(settings === null ? 'cleanup.introManual' : 'cleanup.intro')) : null,
        scan.status === 'ready' && scan.system
          ? h(SystemDashboard, { system: scan.system, scannedAt: scan.scannedAt, items: mainItems, selectedItems, eligibleTotal: eligibleTotalBytes, plugins, history, baselineIndex, onBaselineChange: setBaselineIndex, hint, actionSlot: systemMainActionArea, viewStateRef: systemViewStateRef })
          : null,
        scan.status === 'ready' && !scan.system ? h('div', { style: { marginTop: '10px' } },
          h('p', { role: 'status', style: { ...hint, margin: '0 0 8px' } }, translate('cleanup.disk.failed')),
          systemMainActionArea,
          plugins.length ? h('section', { style: { ...surface, padding: '4px 14px', marginTop: '10px', minWidth: 0 } }, h(PluginRanking, { plugins, items: mainItems, hint })) : null) : null)
      : h('section', { className: 'dsh-project-space', 'data-testid': 'project-space' },
          projectSpace.pickerBlock,
          projectSpace.progressBlock,
          projectSpace.terminalBlock,
          projectSpace.reportView,
          !project && !projectSpace.picker.open && !projectSpace.busy && projectSpace.job.state === 'idle'
            ? h('p', { role: 'status', style: { ...hint, marginTop: '12px' } }, translate('cleanup.projectIntro'))
            : null),
      plan === null ? null : h(SvcConfirmModal, {
        testId: 'cleanup-confirm-modal',
        titleId: 'cleanup-confirm-title',
        title: translate('cleanup.confirm.title'),
        confirmLabel: translate(busy ? 'cleanup.committing' : 'cleanup.confirm'),
        cancelLabel: translate('cleanup.cancel'),
        confirmTestId: 'cleanup-confirm',
        cancelTestId: 'cleanup-cancel',
        busy,
        confirmDisabled: scanBusy,
        error: scanBusy ? translate('cleanup.confirm.scanBusy') : null,
        onCancel: () => { if (!busy) setPlan(null) },
        onConfirm: commit,
        children: h('div', null,
          h('p', { style: hint }, translate('cleanup.confirm.body', { count: plan.items.length, size: formatSize(plan.totalBytes) })),
          h('ul', { style: { paddingLeft: '18px', margin: '4px 0', display: 'grid', gap: '6px' } }, plan.items.map((item) => h('li', { key: item.id, 'data-testid': 'cleanup-plan-' + item.id, style: { overflowWrap: 'anywhere' } },
            h('strong', null, translate('cleanup.item.' + baseId(item.id)), ' · ', formatSize(item.bytes)),
            h('div', { style: hint }, translate(item.consequence)))))),
      }),
      settingsDraft === null ? null : h(SvcConfirmModal, {
        testId: 'cleanup-settings-confirm-modal',
        titleId: 'cleanup-settings-confirm-title',
        title: translate('cleanup.settings.confirm.title'),
        confirmLabel: translate(settingsBusy ? 'cleanup.settings.saving' : settingsDraft.enabled === settings.enabled ? 'cleanup.settings.confirm.save' : settingsDraft.enabled ? 'cleanup.settings.confirm.enable' : 'cleanup.settings.confirm.disable'),
        confirmVariant: 'primary',
        cancelLabel: translate('cleanup.settings.confirm.cancel'),
        confirmTestId: 'cleanup-settings-confirm',
        cancelTestId: 'cleanup-settings-cancel',
        busy: settingsBusy,
        error: settingsError,
        onCancel: () => { if (!settingsBusy) { setSettingsDraft(null); setSettingsError(null) } },
        onConfirm: saveSettings,
        children: h('div', { 'data-testid': 'cleanup-settings-confirm-body', style: { display: 'grid', gap: 6 } },
          h('p', { style: { ...hint, margin: 0 } }, settingsDraft.enabled
            ? translate('cleanup.settings.confirm.every', { interval: intervalLabel(settingsDraft) })
            : translate('cleanup.settings.confirm.disabled')),
          settingsFields,
          h('p', { style: { ...hint, margin: 0, color: 'var(--dsh-svc-warning)' } }, translate('cleanup.settings.confirm.warning'))),
      }))
  }

  return { CleanupSection }
}
