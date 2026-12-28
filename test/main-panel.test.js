import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { readClientSource } from '../scripts/client-source.mjs'

// P1 侧栏主面板的静态护栏（规格：docs/planning/main-panel.md）：
// 分片必须进清单且排在 apply.js 之前；卡片外观中和规则只能作用于本页壳之内；
// 构造与 sync/dispose 必须自带 try/catch 兜底（加载期异常会让活体客户端半整体失效）。

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFile(resolve(root, path), 'utf8')

test('the main panel fragment is in the client source manifest, before apply.js', async () => {
  const { files } = await readClientSource()
  const fragment = files.indexOf('src/client/main-panel.js')
  const apply = files.indexOf('src/client/apply.js')
  assert.notEqual(fragment, -1, 'src/client/main-panel.js must be part of the client source')
  assert.notEqual(apply, -1, 'apply.js must stay in the manifest')
  assert.ok(fragment < apply, 'the factory must be declared before apply() immediate call site')
  // 分片清单是拼接顺序的唯一事实源：构建与静态测试都读它，这里只断言新分片在场。
  const manifest = await read('scripts/client-source.mjs')
  assert.match(manifest, /'src\/client\/main-panel\.js',/)
})

test('the card-look neutralisation is scoped to the page shell, never the existing selector', async () => {
  const source = await read('src/client/main-panel.js')
  assert.match(source, /const MAIN_PANEL_SELECTOR = '\[data-dshsvc-main-panel\]'/)
  // 覆盖规则必须带页壳前缀（在本页壳之内生效）；既有 settings 卡片外观不动。
  assert.match(source, /MAIN_PANEL_SELECTOR \+ ' \[data-dshsvc-root\]\{background:transparent;border-radius:0;padding:0\}'/)
  const bareRootRule = source.split('\n').filter((line) => line.includes("'[data-dshsvc-root]"))
  assert.deepEqual(bareRootRule, [], 'no bare [data-dshsvc-root] rule may be introduced by this fragment')
})

test('only the standalone body scrolls below the brand and primary tabs', async () => {
  const shell = await read('src/client/main-panel.js')
  const source = await read('src/client/apply.js')
  assert.match(shell, /MAIN_PANEL_SELECTOR \+ '\{[^}]*flex-direction:column[^}]*overflow:clip/)
  assert.match(shell, /\.dshsvc-service-body\{[^}]*min-height:0;overflow-y:auto/)
  assert.match(source, /if \(settingsEntry\) return React.createElement\('div', rootProps, tabWarning, primaryNav, \.\.\.content\)/)
  assert.match(source, /primaryList, \.\.\.secondaryLists\)/)
  assert.match(source, /rootProps, primaryNav,\s*React.createElement\('div', \{ className: 'dshsvc-service-body', key: visiblePrimaryTab \+ ':' \+ subPage \}/)
})

test('desktop width and narrow scrollable tabs use the actual service container', async () => {
  const shell = await read('src/client/main-panel.js')
  const source = await read('src/client/apply.js')
  assert.match(shell, /--dshsvc-panel-max-width:clamp\(1320px,88vw,1920px\);--dshsvc-panel-pad-inline:clamp\(24px,3vw,40px\)/)
  assert.match(shell, /MAIN_PANEL_SELECTOR \+ ' \[data-dshsvc-main-panel-inner\]\{[^}]*width:100%;max-width:none;margin:0;padding:0\}'/)
  assert.match(shell, /MAIN_PANEL_SELECTOR \+ ' \[data-dshsvc-main-panel-inner\] > \[data-dshsvc-root\]\{[^}]*width:100%;max-width:none;margin:0\}'/)
  assert.match(shell, /MAIN_PANEL_SELECTOR \+ ' \[data-dshsvc-root\]\{--dsh-svc-content-max:var\(--dshsvc-panel-max-width\)\}'/)
  assert.match(shell, /MAIN_PANEL_SELECTOR \+ ' \[data-dshsvc-root\] > \.dshsvc-navigation\{[^}]*width:100%;max-width:var\(--dshsvc-panel-max-width\);margin-inline:auto;padding-inline:var\(--dshsvc-panel-pad-inline\)\}'/)
  assert.match(shell, /MAIN_PANEL_SELECTOR \+ ' \.dshsvc-brand-row\{[^}]*width:100%;max-width:var\(--dshsvc-panel-max-width\);margin-inline:auto;[^}]*padding-inline:var\(--dshsvc-panel-pad-inline\)/)
  assert.match(shell, /MAIN_PANEL_SELECTOR \+ ' \.dshsvc-service-body\{[^}]*overflow-y:auto;overflow-x:hidden;width:100%;padding:0 var\(--dshsvc-panel-pad-inline\) 32px\}'/)
  assert.match(shell, /MAIN_PANEL_SELECTOR \+ ' \.dshsvc-service-body > \*\{box-sizing:border-box;width:100%;max-width:calc\(var\(--dshsvc-panel-max-width\) - var\(--dshsvc-panel-pad-inline\) \* 2\);margin-inline:auto\}'/)
  assert.match(shell, /'@media \(min-width:1920px\)\{',\s*MAIN_PANEL_SELECTOR \+ '\{--dshsvc-panel-max-width:min\(90vw,2160px\);--dshsvc-panel-pad-inline:clamp\(32px,3vw,56px\)\}'/)
  assert.doesNotMatch(shell, /transform\s*:\s*scale|\bzoom\s*:/)
  assert.match(source, /--dsh-svc-content-max:1240px/)
  assert.match(source, /\[data-dshsvc-root\]\.dshsvc-page\{[^}]*max-width:var\(--dsh-svc-content-max\)/)
  assert.match(source, /@container dshsvc-nav \(max-width:767px\)/)
  assert.doesNotMatch(source, /dshsvc-nav-picker|service-nav-picker/)
  assert.match(source, /\.dshsvc-navigation \.dshsvc-tab\{[^}]*min-height:44px/)
  assert.match(source, /\.dshsvc-navigation \.dshsvc-subtabs\{[^}]*flex-wrap:nowrap[^}]*overflow-x:auto/)
  assert.match(source, /\[data-scroll-right="true"\]:not\(\[data-scroll-left="true"\]\)\{[^}]*mask-image:linear-gradient/)
  assert.match(source, /\.dshsvc-tab\[aria-selected="true"\]\{color:var\(--dsh-svc-brand\);border-bottom-color:currentColor/)
  assert.match(source, /\.dshsvc-subtabs\{[^}]*border-bottom:1px solid var\(--dsh-svc-border\)/)
  assert.match(source, /\.dshsvc-subtab\{[^}]*border-bottom:2px solid transparent;border-radius:0/)
  assert.match(source, /\.dshsvc-subtab\[aria-selected="true"\]\{color:var\(--dsh-svc-brand\);border-bottom-color:currentColor;font-weight:650\}/)
})

test('the narrow standalone page reserves safe areas and keeps the scrollable navigation swipeable', async () => {
  const source = await read('src/client/main-panel.js')
  const narrow = source.slice(source.indexOf("'@media (max-width:640px){'"), source.indexOf("  ].join('')"))
  assert.ok(narrow.length > 0)
  for (const side of ['top', 'right', 'bottom', 'left']) assert.ok(narrow.includes(`env(safe-area-inset-${side},`), side)
  assert.match(narrow, /MAIN_PANEL_SELECTOR \+ '\{--dshsvc-panel-pad-inline:0px;[^}]*height:auto;margin-block-start:var\(--dshsvc-panel-top-gap\);padding:0/)
  assert.match(narrow, /'\[data-sidebar-drawer\] ' \+ MAIN_PANEL_SELECTOR.*var\(--dshsvc-panel-drawer-offset/)
  assert.match(narrow, /MAIN_PANEL_SELECTOR \+ ' \.dshsvc-brand-row,' \+ MAIN_PANEL_SELECTOR \+ ' \[data-dshsvc-root\] > \.dshsvc-navigation\{padding-left:max\(16px,env\(safe-area-inset-left,0px\)\);padding-right:max\(16px,env\(safe-area-inset-right,0px\)\)\}'/)
  assert.match(narrow, /MAIN_PANEL_SELECTOR \+ ' \.dshsvc-service-body\{padding:0 max\(16px,env\(safe-area-inset-right,0px\)\) calc\(24px \+ env\(safe-area-inset-bottom,0px\)\) max\(16px,env\(safe-area-inset-left,0px\)\)\}'/)
  assert.match(source, /'\[data-sidebar-drawer\] \[data-global-panel\] ' \+ MAIN_PANEL_SELECTOR.*48px - var\(--dsh-frame-top-clearance/)
  assert.match(source, /'@media \(max-width:1023px\)\{',\s*'[^']*\[data-dshsvc-has-fab\]:not\(\[data-dshsvc-native-opener\]\)[^']*' \+ MAIN_PANEL_SELECTOR.* - var\(--dshsvc-panel-drawer-offset,0px\)/)
  assert.match(narrow, /\.dshsvc-tabs\{[^}]*scrollbar-width:none/)
  assert.match(narrow, /\.dshsvc-tabs::-webkit-scrollbar,[^}]*\.dshsvc-subtabs::-webkit-scrollbar\{display:none\}/)
  assert.match(narrow, /MAIN_PANEL_SELECTOR \+ ' \[data-dshsvc-root\] \.dshsvc-tabs\{flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden/)
  assert.match(narrow, /MAIN_PANEL_SELECTOR \+ ' \[data-dshsvc-root\] \.dshsvc-tabs > \.dshsvc-tab\{[^}]*min-height:44px/)
  assert.match(narrow, /MAIN_PANEL_SELECTOR \+ ' \[data-dshsvc-root\] \.dshsvc-subtabs\{flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden/)
  assert.match(narrow, /MAIN_PANEL_SELECTOR \+ ' \[data-dshsvc-root\] \.dshsvc-subtabs > \.dshsvc-subtab\{flex:none;white-space:nowrap/)
  assert.match(narrow, /MAIN_PANEL_SELECTOR \+ ' \.dshsvc-page-header\{padding-left:0!important\}/)
})

test('the factory guards construction, sync and dispose instead of throwing into apply()', async () => {
  const source = await read('src/client/main-panel.js')
  assert.match(source, /const guard = \(label, run\) => \(\.\.\.args\) => \{[\s\S]*?try \{[\s\S]*?\} catch \(error\) \{/)
  assert.match(source, /const sync = guard\('sidebar main panel sync'/)
  assert.match(source, /const dispose = guard\('sidebar main panel dispose'/)
  // 每次注销/样式移除都必须自带兜底：布局服务或 DOM 可能已被卸载。
  assert.match(source, /try \{ row\(\) \} catch \(_\) \{\}/)
  assert.match(source, /try \{ panel\(\) \} catch \(_\) \{\}/)
})

test('both halves default the sidebarPanel feature to true and translate it', async () => {
  const host = await read('index.js')
  assert.match(host, /DEFAULT_FEATURE_SETTINGS = Object\.freeze\(\{[\s\S]*?sidebarPanel: true,/)
  const apply = await read('src/client/apply.js')
  assert.match(apply, /const DEFAULT_FEATURES = \{[^}]*sidebarPanel: true \}/)
  assert.match(apply, /'fileEditor', 'sidebarPanel'\]/, 'the switch belongs to the interaction group')

  const dictionaries = await read('src/client.js')
  assert.match(dictionaries, /'features\.sidebarPanel': '侧栏运维面板',/)
  assert.match(dictionaries, /'features\.sidebarPanel': 'Sidebar ops panel',/)
})

test('the sidebar icon update dot stays scoped and checks plugin updates safely', async () => {
  const source = await read('src/client/main-panel.js')
  assert.match(source, /'\[data-dshsvc-panel-icon-wrap\]\{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:none\}'/)
  assert.match(source, /'\[data-dshsvc-panel-icon-wrap\] \[data-dshsvc-update-dot\]\{position:absolute;top:-2px;right:-3px;width:7px;height:7px;border-radius:50%;background:#ef4444;box-shadow:0 0 0 1\.5px var\(--dsw-alias-bg-layer-1,#18181b\);pointer-events:none\}'/)
  assert.match(source, /'data-dshsvc-panel-icon-wrap': ''/)
  assert.match(source, /'data-dshsvc-update-dot': ''/)
  assert.match(source, /'check-update'/)
  assert.match(source, /plugin\.upToDate === false/)
  assert.doesNotMatch(source, /\bsetInterval\b/, 'must not introduce unlisted global setInterval')
  const bareRootRule = source.split('\n').filter((line) => line.includes("'[data-dshsvc-root]"))
  assert.deepEqual(bareRootRule, [], 'no bare [data-dshsvc-root] rule may be introduced by this fragment')
})
