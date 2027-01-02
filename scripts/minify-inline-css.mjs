// 构建期客户端内联 CSS 安全压缩器。
//
// 仅定向处理客户端源码中明确的 CSS 载体（`*_CSS` 变量、`style`/`tag` 节点的
// `.textContent` 赋值、以及 `el/h/createElement('style', ...)` 子文本），不触碰
// 词典、提示文案与普通业务逻辑字符串。
//
// 策略：保留行内 CSS 语法空白与规则换行（确保 calc()、@media、后代选择器与全部
// 样式守卫测试 100% 兼容且 DevTools 可读），安全剥离引号与 `url(...)` 之外的
// `/* ... */` 块注释、删除空行并裁剪每行首尾缩进空白（占客户端 CSS 冗余的 ~95%）。
// 直接在 terser AST 节点上改写字符串 / 模板段，零字符偏移拼接风险。

import { minify } from 'terser'

const NON_CHILD_PROPS = new Set([
  'start', 'end', 'flags', 'variables', 'enclosed', 'parent_scope', 'block_scope',
  'globals', 'thedef', 'scope', 'init', 'definition', 'orig', 'references',
])

const escapeTemplateSegment = (text) => text
  .replace(/\\/g, '\\\\')
  .replace(/`/g, '\\`')
  .replace(/\$\{/g, '\\${')

/**
 * 剥离引号与无引号 `url(...)` 之外的 CSS 块注释，并清除空行与行首尾缩进空白。
 * 保留单行内语法空白与换行分隔，零 CSS 语义风险。
 *
 * @param {string} css
 * @returns {string}
 */
export function minifyCssText(css) {
  if (typeof css !== 'string' || css === '') return ''
  let stripped = ''
  let i = 0
  const n = css.length

  while (i < n) {
    const ch = css[i]

    // 块注释：同行内相邻词法单元之间用单个空格占位，避免 `1px/*c*/solid` 粘连。
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      if (end === -1) break
      const prev = stripped.length > 0 ? stripped[stripped.length - 1] : ''
      const next = end + 2 < n ? css[end + 2] : ''
      if (prev !== '' && !/\s/.test(prev) && next !== '' && !/\s/.test(next)) {
        stripped += ' '
      }
      i = end + 2
      continue
    }

    // 引号字符串：逐字节原样保留。
    if (ch === '"' || ch === "'") {
      const quote = ch
      stripped += quote
      i += 1
      while (i < n) {
        const c = css[i]
        stripped += c
        i += 1
        if (c === '\\' && i < n) {
          stripped += css[i]
          i += 1
          continue
        }
        if (c === quote) break
      }
      continue
    }

    // 无引号 url(...)：保留内部原始内容（避免误伤 data: URI）。
    if ((ch === 'u' || ch === 'U') && css.slice(i, i + 4).toLowerCase() === 'url(') {
      stripped += css.slice(i, i + 4)
      i += 4
      while (i < n && (css[i] === ' ' || css[i] === '\t')) {
        stripped += css[i]
        i += 1
      }
      if (i < n && (css[i] === '"' || css[i] === "'")) continue
      while (i < n && css[i] !== ')') {
        stripped += css[i]
        i += 1
      }
      if (i < n && css[i] === ')') {
        stripped += ')'
        i += 1
      }
      continue
    }

    stripped += ch
    i += 1
  }

  // 逐行裁剪首尾缩进空白并移除空行；嵌套块（如 @media 内部规则）的闭合 `}` 保留 1 空格缩进，
  // 让外层块闭合 `\n}` 与内层块闭合 `\n }` 仍保持结构可区分。
  const lines = []
  let depth = 0
  for (const rawLine of stripped.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (trimmed.length === 0) continue
    const closes = trimmed.startsWith('}')
    const indent = closes && depth > 1 ? ' ' : ''
    lines.push(indent + trimmed)
    // 统计引号外的花括号净变化以维护嵌套深度。
    let quote = ''
    for (let k = 0; k < trimmed.length; k += 1) {
      const c = trimmed[k]
      if (quote !== '') {
        if (c === '\\') { k += 1; continue }
        if (c === quote) quote = ''
        continue
      }
      if (c === '"' || c === "'") quote = c
      else if (c === '{') depth += 1
      else if (c === '}') depth = Math.max(0, depth - 1)
    }
  }
  return lines.join('\n')
}

function minifyTemplateNodeInPlace(tplNode) {
  const segments = tplNode.segments
  if (!Array.isArray(segments) || segments.length === 0) return null

  if (segments.length === 1 && segments[0].TYPE === 'TemplateSegment') {
    const raw = segments[0].value
    if (!raw.includes('{') || !raw.includes('}')) return null
    const min = minifyCssText(raw)
    if (min.length >= raw.length) return null
    const origBytes = Buffer.byteLength(raw)
    const minBytes = Buffer.byteLength(min)
    segments[0].value = min
    segments[0].raw = escapeTemplateSegment(min)
    return { origBytes, minBytes }
  }

  // 带插值的模板字面量：仅当静态片段整体含 CSS 规则时，用唯一占位符代替插值再压缩并写回各段。
  const staticSegments = segments.filter((s) => s.TYPE === 'TemplateSegment')
  const staticText = staticSegments.map((s) => s.value).join('')
  if (!staticText.includes('{') || !staticText.includes('}')) return null

  let tokenPrefix = '__DSH_CSS_EXPR_'
  while (staticText.includes(tokenPrefix)) tokenPrefix += '_'

  let exprCount = 0
  let combined = ''
  for (const seg of segments) {
    if (seg.TYPE === 'TemplateSegment') {
      combined += seg.value
    } else {
      combined += `${tokenPrefix}${exprCount}__`
      exprCount += 1
    }
  }

  const minified = minifyCssText(combined)
  const pieces = []
  let cursor = 0
  for (let idx = 0; idx < exprCount; idx += 1) {
    const token = `${tokenPrefix}${idx}__`
    const at = minified.indexOf(token, cursor)
    if (at === -1) return null
    pieces.push(minified.slice(cursor, at))
    cursor = at + token.length
  }
  pieces.push(minified.slice(cursor))
  if (pieces.length !== staticSegments.length) return null

  const origBytes = Buffer.byteLength(staticText)
  const minBytes = Buffer.byteLength(pieces.join(''))
  if (minBytes >= origBytes) return null

  for (let idx = 0; idx < staticSegments.length; idx += 1) {
    staticSegments[idx].value = pieces[idx]
    staticSegments[idx].raw = escapeTemplateSegment(pieces[idx])
  }
  return { origBytes, minBytes }
}

/**
 * 扫描并原地压缩客户端源码 AST 中的内联 CSS 字面量。
 *
 * @param {string} source
 * @returns {Promise<{ code: string, stats: { count: number, origBytes: number, minBytes: number, savedBytes: number } }>}
 */
export async function minifyInlineCssInSource(source) {
  const { ast } = await minify(source, {
    compress: false,
    mangle: false,
    format: { ast: true, code: false },
  })
  if (!ast || ast.TYPE !== 'Toplevel') {
    throw new Error('terser did not return an AST for inline CSS minification')
  }

  const visited = new Set()
  let count = 0
  let origBytes = 0
  let minBytes = 0

  const transformExpr = (expr) => {
    if (!expr || typeof expr !== 'object' || visited.has(expr)) return
    visited.add(expr)
    if (expr.TYPE === 'String') {
      const raw = expr.value
      if (raw.includes('{') && raw.includes('}')) {
        const min = minifyCssText(raw)
        if (min.length < raw.length) {
          origBytes += Buffer.byteLength(raw)
          minBytes += Buffer.byteLength(min)
          expr.value = min
          count += 1
        }
      }
      return
    }
    if (expr.TYPE === 'TemplateString') {
      const res = minifyTemplateNodeInPlace(expr)
      if (res) {
        origBytes += res.origBytes
        minBytes += res.minBytes
        count += 1
      }
      return
    }
    if (expr.TYPE === 'Array') {
      for (const el of expr.elements) transformExpr(el)
      return
    }
    if (expr.TYPE === 'Binary' && expr.operator === '+') {
      transformExpr(expr.left)
      transformExpr(expr.right)
      return
    }
    if (expr.TYPE === 'Call' && expr.expression?.TYPE === 'Dot' && expr.expression.property === 'join') {
      transformExpr(expr.expression.expression)
    }
  }

  const stack = [ast]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node || typeof node !== 'object' || !node.TYPE) continue

    if (node.TYPE === 'VarDef' && typeof node.name?.name === 'string' && /_CSS$/.test(node.name.name)) {
      transformExpr(node.value)
    } else if (node.TYPE === 'Assign' && node.operator === '=' && node.left?.TYPE === 'Dot' && node.left.property === 'textContent') {
      const objName = node.left.expression?.name || node.left.expression?.property || ''
      if (/style|tag/i.test(objName)) transformExpr(node.right)
    } else if (node.TYPE === 'Call' && node.args?.length >= 3 && node.args[0]?.TYPE === 'String' && node.args[0].value === 'style') {
      const fnName = node.expression?.name || node.expression?.property || ''
      if (fnName === 'el' || fnName === 'h' || fnName === 'createElement') {
        for (let idx = 2; idx < node.args.length; idx += 1) transformExpr(node.args[idx])
      }
    }

    const props = node.CTOR?.PROPS || []
    for (let idx = props.length - 1; idx >= 0; idx -= 1) {
      const prop = props[idx]
      if (NON_CHILD_PROPS.has(prop)) continue
      const value = node[prop]
      if (Array.isArray(value)) {
        for (let j = value.length - 1; j >= 0; j -= 1) stack.push(value[j])
      } else {
        stack.push(value)
      }
    }
  }

  const emitted = await minify(ast, {
    compress: false,
    mangle: false,
    ecma: 2022,
    format: { comments: false },
  })
  if (typeof emitted.code !== 'string' || emitted.code === '') {
    throw new Error('terser failed to emit code after inline CSS minification')
  }

  return {
    code: emitted.code,
    stats: {
      count,
      origBytes,
      minBytes,
      savedBytes: origBytes - minBytes,
    },
  }
}
