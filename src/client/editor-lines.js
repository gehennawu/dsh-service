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
//   - 折行时按整篇内容高度等比估算——长行会把内容撑高，等比位置跟着下移；不折行时
//     行高等距，直接按行数落位。两者都留出可视区上方的上下文，落点不贴顶。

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
  try {
    node.scrollTop = top
  } catch (_) {
    return null
  }
  return top
}
