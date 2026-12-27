import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/client/model-config.js', import.meta.url), 'utf8')
test('model configuration uses measured navigation with desktop auto-selection', () => {
  assert.match(source, /className: 'dsh-model-workspace'/)
  assert.match(source, /className: 'dsh-model-content'/)
  assert.match(source, /\.dsh-model-workspace\[data-narrow=true\]/)
  // fixed 帮助浮层按视口坐标定位：其任何祖先都不能声明容器查询，否则包含块变成该祖先。
  assert.doesNotMatch(source, /\[data-testid="model-providers"\]\s*\{[^}]*container/)
  assert.match(source, /const \[workspaceRef, workspaceWidth\] = useElementWidth\(\)/)
  assert.match(source, /const narrow = workspaceWidth > 0 && workspaceWidth <= 819/)
  assert.match(source, /grid-template-columns:clamp\(220px,25%,260px\) minmax\(0,1fr\)/)
  assert.match(source, /workspaceWidth <= 819 \|\| selected/)
  assert.match(source, /routes.find\(\(row\) => row.route === selected.route\)/)
  assert.match(source, /const active = selected \? .* : null/)
  assert.doesNotMatch(source, /if \(selected\) return el\(RouteDetail/)
})
test('provider selection guards drafts and reuses theme-aware channel icons', () => {
  assert.match(source, /const select = .*\{[^}]*if \(!canLeave\(\)\) return/)
  assert.match(source, /modelIconNode\(row.route, size/)
  assert.match(source, /features.modelProviderIcons !== false/)
  assert.match(source, /'aria-current': active\?\.route === row.route/)
  assert.match(source, /model-provider-fallback-/)
  assert.match(source, /id: 'model-routes-refresh'/)
  assert.equal((source.match(/id: 'model-add'/g) ?? []).length, 1)
})
test('model names show IDs on hover and capability controls use stable horizontal widths', () => {
  assert.match(source, /'data-testid': 'model-route-title'/)
  assert.match(source, /'data-testid': 'model-route-title', style: \{ minWidth: 0, maxWidth: '100%'/)
  assert.match(source, /String\(titleName \|\| ''\)\.toLowerCase\(\) !== String\(row\.route \|\| ''\)\.toLowerCase\(\) \? row\.route : undefined/)
  assert.doesNotMatch(source, /el\('code', \{ style: muted \}, row\.route\)/)
  assert.match(source, /className: 'dsh-model-row-name', title: item.id/)
  assert.match(source, /\.dsh-model-row-copy \{ flex:1 1 190px; min-width:0; overflow-wrap:anywhere; \}/)
  assert.match(source, /\.dsh-model-row-name \{ min-width:0; max-width:100%; overflow-wrap:anywhere;/)
  assert.match(source, /item.name.trim\(\) !== item.id/)
  assert.match(source, /REASONING_LEVELS = \['minimal', 'low', 'medium', 'high', 'xhigh', 'max'\]/)
  assert.match(source, /gridTemplateColumns: 'minmax\(0, 2fr\) minmax\(0, 1fr\)'/)
  assert.match(source, /flex: '1 1 0'/)
  assert.match(source, /border: '1px solid ' \+ \(checked/)
  assert.match(source, /margin: '36px 0 12px'/)
})
test('custom provider creation filters long candidate lists instead of making users scroll', () => {
  // 模板/在线发现一次可带回上百个候选（amazon-bedrock 模板实测 193 个）：候选区必须带搜索，
  // 且“选择所有”只看过滤后的可见项；空结果要落到可见提示上，不能留空白滚动区。
  assert.match(source, /modelFilter\(tr, 'model-create-search'/)
  assert.match(source, /const visibleModels = modelSearchTerm/)
  assert.match(source, /visibleModels\.length \? visibleModels\.map/)
  assert.match(source, /'data-testid': 'model-create-no-match'/)
  assert.match(source, /setPicked\(\[\.\.\.new Set\(\[\.\.\.picked, \.\.\.visibleModels\.map\(\(m\) => m\.id\)\]\)\]\)/)
  assert.match(source, /availableModels\.length > 5 \|\| modelSearch \? modelFilter/)
})
test('advanced editing stays out of the ordinary interface', () => {
  // 渠道与模型都不再提供高级参数入口；compat 编辑器整块移除。
  assert.doesNotMatch(source, /'data-testid': 'model-route-advanced'/)
  assert.doesNotMatch(source, /advancedRouteFields/)
  assert.doesNotMatch(source, /'data-testid': 'model-advanced-parameters'/)
  assert.doesNotMatch(source, /'data-testid': 'model-compat-editor'/)
  assert.doesNotMatch(source, /CompatEditor/)
  assert.doesNotMatch(source, /model-inherit-/)
  // 思考 wire 收在折叠区里，默认只显示档位按钮。
  assert.match(source, /'data-testid': 'model-reasoning-wire-editor'/)
  assert.match(source, /'data-testid': 'model-reasoning-wires'/)
  assert.match(source, /'data-testid': 'model-reasoning-mode'/)
  // 输入框只呈现草稿，不再渲染显式/继承/生效值说明。
  assert.match(source, /value: draft\.contextWindow,/)
  assert.match(source, /value: draft\.maxTokens,/)
  assert.doesNotMatch(source, /models\.smart\.explicitValue/)
  assert.doesNotMatch(source, /models\.smart\.effective/)
  assert.doesNotMatch(source, /models\.smart\.restoreInherited/)
  // 批选语义统一：全选并集可见项，筛选外选择显式摘要并可移除。
  assert.match(source, /'data-testid': 'model-discovery-selected'/)
  assert.match(source, /'data-testid': 'model-discovery-no-match'/)
  assert.match(source, /'data-testid': 'model-create-selected'/)
  // 停用只在有引用时确认；测试一律先确认。
  assert.match(source, /plan\?\.kind === 'availability' \? el\(Modal,/)
  assert.match(source, /'data-testid': 'model-availability-references'/)
  assert.match(source, /'data-testid': 'model-test-details'/)
})
test('new editing controls are localized in both languages', () => {
  const locale = readFileSync(new URL('../src/client/model-config-i18n.js', import.meta.url), 'utf8')
  for (const key of ['field.modelId', 'modality.textInput', 'modality.imageInput', 'modality.textOutput', 'wireValue', 'testMayCharge', 'testNeedsSaved', 'disableProvider', 'disableReferences', 'disableModel', 'disableModelBoundary', 'actionFailed', 'dismissAction', 'error.availability-references-changed', 'error.model-availability-preview-required', 'error.model-availability-preview-unsupported', 'selectedCount', 'hiddenPicks', 'removeHiddenPicks', 'wireEditor', 'maxTokensHelpLabel']) {
    assert.equal((locale.match(new RegExp(`'models\\.smart\\.${key.replaceAll('.', '\\.')}':`, 'g')) ?? []).length, 2, `${key} must exist in zh and en`)
  }
})
test('homepage copy is localized in both languages', () => {
  const locale = readFileSync(new URL('../src/client/model-config-i18n.js', import.meta.url), 'utf8')
  for (const key of ['homeTitle', 'homeDescription', 'providers', 'customProviders', 'refreshProviders', 'modelList', 'noModels', 'noSearchMatch', 'aliasIdentity']) {
    assert.equal((locale.match(new RegExp(`'models.smart.${key}':`, 'g')) ?? []).length, 2)
  }
})
test('version snapshot check swallows rejections instead of leaking unhandled promises', () => {
  assert.match(source, /Promise\.resolve\(fetchVersionSnapshot\?\.\(\)\)\.then\([\s\S]*?\)\.catch\(\(\) => \{\}\)/)
})
test('coarse-pointer touch target rule excludes role=switch pill toggles in model rows', () => {
  assert.match(source, /@media\(pointer:coarse\)\s*\{\s*\.dsh-model-provider,\s*\.dsh-model-row button:not\(\[role=switch\]\)\s*\{\s*min-height:44px;\s*min-width:44px;\s*\}\s*\}/)
  assert.doesNotMatch(source, /\.dsh-model-row button\s*\{/)
})
