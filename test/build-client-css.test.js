import assert from 'node:assert/strict'
import test from 'node:test'

import { readClientSource } from '../scripts/client-source.mjs'
import { minifyCssText, minifyInlineCssInSource } from '../scripts/minify-inline-css.mjs'

test('minifyCssText strips comments and indentation while keeping calc, strings, urls and rule syntax intact', () => {
  const input = `
    /* 顶部中文注释 */
    @media (max-width: 560px) and (pointer: coarse) {
      .box > .item,
      .box :hover {
        width: calc(100vw - 215px);
        margin: calc(100% + 4px) 0;
        border: 1px/* inline comment */solid var(--line);
        content: "/* keep */ a  b ; }";
        background-image: url(data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>);
      }

      [class*="wSkVaW_tabs" i] { gap: 20px; }
    }
  `
  const actual = minifyCssText(input)
  assert.equal(actual.includes('顶部中文注释'), false, 'top comment is removed')
  assert.equal(actual.includes('inline comment'), false, 'inline comment is removed')
  assert.equal(actual.includes('\n\n'), false, 'blank lines are removed')
  assert.equal(actual.includes('calc(100vw - 215px)'), true, 'calc subtraction spaces stay intact')
  assert.equal(actual.includes('calc(100% + 4px)'), true, 'calc addition spaces stay intact')
  assert.equal(actual.includes('border: 1px solid var(--line);'), true, 'adjacent tokens across comment do not merge')
  assert.equal(actual.includes('content: "/* keep */ a  b ; }";'), true, 'quoted strings stay byte-identical')
  assert.equal(actual.includes('url(data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>)'), true, 'unquoted data url stays intact')
  assert.equal(actual.includes('@media (max-width: 560px) and (pointer: coarse) {'), true, 'media query syntax stays intact')
  assert.equal(actual.includes('.box :hover {'), true, 'descendant pseudo-class keeps leading space')
  assert.equal(actual.includes('\n[class*="wSkVaW_tabs" i] { gap: 20px; }'), true, 'leading indentation is trimmed')
  assert.equal(actual.includes('\n }\n'), true, 'nested closing brace keeps 1-space indent to distinguish outer @media close')
  assert.equal(actual.endsWith('\n}'), true, 'outer @media closing brace stays flush-left')
})

test('minifyInlineCssInSource targets explicit CSS carriers (including template interpolations) without touching ordinary copy', async () => {
  const sample = `
    const ATTR = 'data-x'
    const FOO_CSS = \`
      /* comment */
      html [\${ATTR}]::before {
        width: calc(100% - 8px);
        content: '';
      }
    \`
    const copy = { tip: '"Check & fix" requests {baseURL}/models once: see docs.' }
    function apply(el, styleTag) {
      styleTag.textContent = [
        \`/* rule */
        .a { display: flex; }\`,
      ].join('\\n')
      return el('style', null, \`
        /* inline */
        .b { color: red; }
      \`)
    }
  `
  const { code, stats } = await minifyInlineCssInSource(sample)
  assert.equal(stats.count, 3)
  assert.ok(stats.savedBytes > 30)
  assert.equal(code.includes('/* comment */'), false)
  const runtime = new Function(`${code}\nconst tag = {}; const styleNode = apply((t, p, c) => ({ t, c }), tag); return { FOO_CSS, copy, tagText: tag.textContent, styleCss: styleNode.c }`)()
  assert.equal(runtime.FOO_CSS, "html [data-x]::before {\nwidth: calc(100% - 8px);\ncontent: '';\n}")
  assert.equal(runtime.tagText, '.a { display: flex; }')
  assert.equal(runtime.styleCss, '.b { color: red; }')
  assert.equal(runtime.copy.tip, '"Check & fix" requests {baseURL}/models once: see docs.', 'ordinary copy untouched')
})

test('minifyInlineCssInSource strips at least 30 KiB of CSS comments and indentation from client source', async () => {
  const { source } = await readClientSource()
  const { stats } = await minifyInlineCssInSource(source)
  assert.ok(stats.savedBytes >= 30 * 1024, `expected >=30 KiB CSS savings, got ${stats.savedBytes}`)
})
