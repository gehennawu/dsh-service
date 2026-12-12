// 客户端半分片：「编辑」正文的行定位（v2.3，2026-12-12）。
//
// 只做一件事：把官方文件链接/右键菜单带来的 `line`（1-based）换算成编辑用 textarea 的
// scrollTop。分片不是模块——按 scripts/client-source.mjs 清单拼接，纯函数同处 factory
// 作用域，apply 与单测直接引用；不读 CodeMirror 实例、不读 DOM 之外的任何宿主状态。
//
// 边界（与 docs/planning/file-editor.md「预览行号带入编辑」一致）：
//   - 行号只来自本标签页最近一次导航参数；拿不到就没有行可跳，绝不猜（不按 scrollTop
//     反推行、不读 .cm-line、不读官方 2 秒即清的标记）。
//   - 越界行钳到末行；非法值（非安全整数/小于 1）视为没有行。
//   - 折行让每行高度不等（长行折成多行），所以先在离屏临时节点上用同一套排版参数量出
//     目标行的真实位置；量不到（无 DOM/未挂载）才回落到按内容高度等比估算。两者都留出
//     可视区上方的上下文，落点不贴顶。

/** 文本的物理行数（`\n` 计数 + 1）；空文本视为 0 行。 */
function editorLineCount(text) {
  if (typeof text !== 'string' || text === '') return 0
  let lines = 1
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) lines += 1
  }
  return lines
}

/** 1-based 目标行钳进 [1, totalLines]；非法行或空文本返回 null（= 不跳）。 */
function editorLineTarget(line, totalLines) {
  if (!Number.isSafeInteger(line) || line < 1) return null
  if (!Number.isSafeInteger(totalLines) || totalLines < 1) return null
  return Math.min(line, totalLines)
}

/**
 * 目标行在 textarea 里应滚到的位置（像素，已钳进 [0, scrollHeight - clientHeight]）。
 * 尺寸全部取自真实元素的 layout 读数，不另建镜像节点。
 * @param {{line: number, totalLines: number, wrap: boolean, scrollHeight: number, clientHeight: number}} metrics
 * @returns {number | null} 无有效行时为 null（调用方据此判定「没有行可跳」）
 */
function editorLineScrollTop(metrics) {
  const values = metrics === null || typeof metrics !== 'object' ? {} : metrics
  const totalLines = values.totalLines
  const target = editorLineTarget(values.line, totalLines)
  if (target === null) return null
  const content = Number.isFinite(values.scrollHeight) ? Math.max(0, values.scrollHeight) : 0
  const viewport = Number.isFinite(values.clientHeight) ? Math.max(0, values.clientHeight) : 0
  const maxScroll = Math.max(0, content - viewport)
  if (maxScroll === 0) return 0
  const rowHeight = content / totalLines
  const ratio = totalLines <= 1 ? 0 : (target - 1) / (totalLines - 1)
  const raw = values.wrap === true ? ratio * content : (target - 1) * rowHeight
  // 落点上方留白：折行留 20% 视口，不折行留两行上下文（都不越过滚动上限）。
  const lead = values.wrap === true ? viewport * 0.2 : rowHeight * 2
  return Math.max(0, Math.min(maxScroll, Math.round(raw - lead)))
}

/**
 * 目标行的真实纵向位置（相对未滚动的内容顶端，含 textarea 的 padding-top）。
 *
 * 为什么不按比例外推：折行后行高逐行不同，「前段全是超长行」的文件里等比位置会把目标行
 * 抛在视口外数千像素（无头浏览器实测：300 行文档前 150 行各折成十余行时，第 160 行的
 * 等比估值比真值少 14915px）。这里用与 textarea 同款的字体/行高/折行参数在离屏节点里
 * 排版到目标行为止，读它的 offsetTop——只读 textarea 的计算样式与尺寸，不碰 CodeMirror、
 * 不读 scrollTop、不改选区/草稿/内容。拿不到 DOM 时返回 null，由调用方回落。
 *
 * 只服务折行分支：只有折行时行高不等，`pre` 下按行数乘行高就够，不必排版。折行时目标行
 * 之前的内容压成**一个文本节点**（`pre-wrap` 自己保留换行、自己折行），目标行用 mark 单
 * 元素承接；因此大文件只多 2 个节点，不逐行建 DOM，也不整篇 split。
 * @param {object | null | undefined} node 已挂载的 textarea
 * @param {string} text 当前正文（草稿优先，与显示一致）
 * @param {number} target 已钳过的 1-based 目标行
 * @returns {number | null} 像素；无法测量时为 null
 */
function editorLineTop(node, text, target) {
  let host = null
  try {
    if (typeof text !== 'string' || text === '') return null
    const doc = node?.ownerDocument
    const view = doc?.defaultView
    if (doc === null || doc === undefined || typeof doc.createElement !== 'function') return null
    if (view === null || view === undefined || typeof view.getComputedStyle !== 'function') return null
    // 目标行起止：数一次换行，不 split 整篇（5 万行文件也不复制成数组）。
    let start = 0
    for (let count = 1; count < target; count += 1) {
      const found = text.indexOf('\n', start)
      if (found < 0) return null
      start = found + 1
    }
    const breakAt = text.indexOf('\n', start)
    const end = breakAt < 0 ? text.length : breakAt
    const style = view.getComputedStyle(node)
    const paddingTop = Number.parseFloat(style.paddingTop) || 0
    const width = node.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0)
    if (!(width > 0)) return null
    // 零尺寸 + overflow:hidden 的离屏宿主：节点参与排版但不进入绘制、不产生滚动条。
    host = doc.createElement('div')
    host.setAttribute('aria-hidden', 'true')
    host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none'
    const mirror = doc.createElement('div')
    mirror.style.cssText = [
      'box-sizing:content-box', `width:${width}px`, 'padding:0', 'margin:0', 'border:0',
      `font-family:${style.fontFamily}`, `font-size:${style.fontSize}`,
      `font-weight:${style.fontWeight}`, `font-style:${style.fontStyle}`,
      `font-variant:${style.fontVariant}`, `font-kerning:${style.fontKerning}`,
      `font-feature-settings:${style.fontFeatureSettings}`,
      `line-height:${style.lineHeight}`, `letter-spacing:${style.letterSpacing}`, `word-spacing:${style.wordSpacing}`,
      'white-space:pre-wrap', `overflow-wrap:${style.overflowWrap}`,
      `word-break:${style.wordBreak}`, `tab-size:${style.tabSize}`, `direction:${style.direction}`,
    ].join(';')
    // 前缀文本自带第 target 行之前的全部换行（pre-wrap 下等价于逐行建节点）。
    if (start > 0) mirror.appendChild(doc.createTextNode(text.slice(0, start)))
    const mark = doc.createElement('span')
    mark.textContent = start === end ? '\u200b' : text.slice(start, end)
    mirror.appendChild(mark)
    host.appendChild(mirror)
    doc.body.appendChild(host)
    const offset = mark.offsetTop
    return Number.isFinite(offset) ? paddingTop + offset : null
  } catch (_) {
    return null
  } finally {
    try { host?.remove() } catch (_) { /* 离屏节点移除失败不影响落点。 */ }
  }
}

/**
 * 把 textarea 滚到目标行。无元素（未挂载/无 DOM）、无有效行或文本为空时静默不动作。
 * 只写 scrollTop：不改选区、不聚焦、不动草稿，也不触发任何读取。
 * @param {{scrollHeight?: number, clientHeight?: number, scrollTop?: number} | null | undefined} node
 * @param {{line: number, text: string, wrap: boolean}} options
 * @returns {number | null} 实际写入的 scrollTop；未动作时为 null
 */
function scrollEditorToLine(node, options) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  const values = options === null || typeof options !== 'object' ? {} : options
  const totalLines = editorLineCount(values.text)
  const top = editorLineScrollTop({
    line: values.line,
    totalLines,
    wrap: values.wrap === true,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  })
  if (top === null) return null
  const target = editorLineTarget(values.line, totalLines)
  const content = Number.isFinite(node.scrollHeight) ? Math.max(0, node.scrollHeight) : 0
  const viewport = Number.isFinite(node.clientHeight) ? Math.max(0, node.clientHeight) : 0
  const maxScroll = Math.max(0, content - viewport)
  // 只有折行时行高不等：`pre` 走纯函数估算即可，不为不可变布局付排版代价。
  const measured = values.wrap === true ? editorLineTop(node, values.text, target) : null
  const lead = values.wrap === true ? viewport * 0.2 : (content / totalLines) * 2
  const destination = measured === null ? top : Math.max(0, Math.min(maxScroll, Math.round(measured - lead)))
  try {
    node.scrollTop = destination
  } catch (_) {
    return null
  }
  return destination
}
