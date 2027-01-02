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

      .card/**/.active, a/**/:hover, div/**/[data-x] { opacity: 1; }
      [class*="wSkVaW_tabs" i] { gap: 20px; }
    }
  `
  const actual = minifyCssText(input)
  assert.equal(actual.includes('顶部中文注释'), false, 'top comment is removed')
  assert.equal(actual.includes('inline comment'), false, 'inline comment is removed')
  assert.equal(actual.includes('\n\n'), false, 'blank lines are removed')
  assert.equal(actual.includes('calc(100vw - 215px)'), true, 'calc subtraction spaces stay intact')
  assert.equal(actual.includes('calc(100% + 4px)'), true, 'calc addition spaces stay intact')
  assert.equal(actual.includes('border: 1px/**/solid var(--line);'), true, 'adjacent tokens across comment do not merge')
  assert.equal(actual.includes('.card.active, a:hover, div[data-x] { opacity: 1; }'), true, 'selector boundary comments do not turn compound selectors into descendant selectors')
  assert.equal(actual.includes('content: "/* keep */ a  b ; }";'), true, 'quoted strings stay byte-identical')
  assert.equal(actual.includes('url(data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>)'), true, 'unquoted data url stays intact')
  assert.equal(actual.includes('@media (max-width: 560px) and (pointer: coarse) {'), true, 'media query syntax stays intact')
  assert.equal(actual.includes('.box :hover {'), true, 'descendant pseudo-class keeps leading space')
  assert.equal(actual.includes('\n[class*="wSkVaW_tabs" i] { gap: 20px; }'), true, 'leading indentation is trimmed')
  assert.equal(actual.includes('\n }\n'), true, 'nested closing brace keeps 1-space indent to distinguish outer @media close')
  assert.equal(actual.endsWith('\n}'), true, 'outer @media closing brace stays flush-left')
})

test('inline CSS keeps token boundaries without adding descendant whitespace', async () => {
  const cases = [
    ['padding:0/* gap */.5em', 'padding:0/**/.5em'],
    ['screen and/* gap */(min-width:1px)', 'screen and/**/(min-width:1px)'],
    ['color:#/* gap */fff', 'color:#/**/fff'],
    ['@/* gap */media', '@/**/media'],
    ['translate/* gap */(0)', 'translate/**/(0)'],
    ['0 /* gap */.5em', '0 .5em'],
    ['0/* gap */ .5em', '0 .5em'],
  ]
  for (const [input, expected] of cases) assert.equal(minifyCssText(input), expected)
  const { code } = await minifyInlineCssInSource('const BOX_CSS = ".box{padding:0/* gap */.5em}"')
  assert.ok(code.includes('padding:0/**/.5em'))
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

test('minifyInlineCssInSource preserves descendant combinator spaces across + concatenations and Array.join("")', async () => {
  const sample = `
    const SEL = '[data-dshsvc-main-panel]'
    const PANEL_CSS = [
      SEL + ' .dshsvc-brand-row{font-size:17px;font-weight:650}',
      SEL + ' .dshsvc-theme-btn{border:0;background:transparent}',
      SEL + ' .dshsvc-width-toggle{margin-inline-start:auto}',
      '[data-sidebar-drawer] ' + SEL + ' .dshsvc-page-header{padding-left:0}',
      SEL + ' .dshsvc-card {\\n  /* comment */\\n  max-width: 1200px;\\n}',
      ' .dshsvc-tail{color:red}',
    ].join('')
  `
  const { code } = await minifyInlineCssInSource(sample)
  const runtime = new Function(`${code}\nreturn PANEL_CSS`)()
  assert.ok(runtime.includes('[data-dshsvc-main-panel] .dshsvc-brand-row{font-size:17px;font-weight:650}'))
  assert.ok(runtime.includes('[data-dshsvc-main-panel] .dshsvc-theme-btn{border:0;background:transparent}'))
  assert.ok(runtime.includes('[data-dshsvc-main-panel] .dshsvc-width-toggle{margin-inline-start:auto}'))
  assert.ok(runtime.includes('[data-sidebar-drawer] [data-dshsvc-main-panel] .dshsvc-page-header{padding-left:0}'))
  assert.ok(runtime.includes('[data-dshsvc-main-panel] .dshsvc-card {\nmax-width: 1200px;\n}'))
  assert.ok(runtime.includes(' .dshsvc-tail{color:red}'))
  assert.equal(runtime.includes('/* comment */'), false)
})

test('joined CSS preserves a newline separating descendant selectors', async () => {
  const { code } = await minifyInlineCssInSource(String.raw`const PANEL_CSS = [".p", "\n.child{ /* trim */ color:red }"].join("")`)
  assert.match(new Function(code + ';return PANEL_CSS')(), /^\.p\s+\.child\{/)
})

test('minifyInlineCssInSource strips at least 30 KiB of CSS comments and indentation from client source', async () => {
  const { source } = await readClientSource()
  const { code, stats } = await minifyInlineCssInSource(source)
  assert.ok(stats.savedBytes >= 30 * 1024, `expected >=30 KiB CSS savings, got ${stats.savedBytes}`)
  // 真实主面板 CSS 拼接的后代选择器空格不得被裁掉（防止退化为复合选择器）。
  assert.match(code, /MAIN_PANEL_SELECTOR\+" \.dshsvc-brand-row\{/)
  assert.match(code, /MAIN_PANEL_SELECTOR\+" \.dshsvc-theme-btn\{/)
  assert.match(code, /MAIN_PANEL_SELECTOR\+" \.dshsvc-width-toggle\{/)
  assert.match(code, /MAIN_PANEL_SELECTOR\+" \.dshsvc-service-body > \*\{/)
  assert.doesNotMatch(code, /MAIN_PANEL_SELECTOR\+"\.dshsvc-/)
  assert.doesNotMatch(code, /MAIN_PANEL_SELECTOR\+"\[data-dshsvc-/)
})
