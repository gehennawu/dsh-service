/**
 * 宿主升级自动化兼容检查（P2）：
 * 扫描客户端权威源码中的官方 CSS 哈希类名词干与 slots.inject 槽位键，对照已安装 DSH 产物，
 * 自动识别失效选择器、消失槽位与核心宿主契约漂移。
 *
 * 用法：
 *   npm run check:compat
 *   node scripts/check-host-compat.mjs [--dsh-dir /path/to/@deepseek-ai/dsh] [--json]
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { VERIFIED_DSH_BASELINE } from '../compat-self-check.js'
import { ROOT, readClientSource } from './client-source.mjs'

// 明确登记的老宿主兼容兜底词干（现行 0.4.x 已由语义属性或新版组件取代，仅留给老宿主回退）。
export const LEGACY_ONLY_STEMS = Object.freeze({
  NDN2W_root: '老宿主底部统计条（现行由 data-composer-stat 替代）',
  bOPqQW_root: '0.2.1-alpha.1 移除的 composer 统计行根（已由 data-composer-stat 替代）',
  Sh0Q9G_trigger: '0.1.6-alpha.1 漂移至 JObwrW_trigger 的旧触发钮',
  _7KE1Ra_groupTitle: '0.2.0-rc.2 移除的模型分组标题（已由 data-menu-group-heading 替代）',
  _7KE1Ra_triggerEffort: '旧版模型触发钮内独立思考等级节点（老宿主紧凑态回退）',
  nArs4W_panel: '旧宿主工作区侧板容器（现行已改为官方右栏体系）',
  nArs4W_panelHidden: '旧工作区侧板的隐藏状态，仅与 nArs4W_panel 配套使用',
  nArs4W_toggleButton: '旧宿主工作区侧板开关钮',
  QsffPG_activitySlot: '0.2.3-alpha.1 前头部任务芯片图标槽（现行并入会话面板 data-session-panel-toggle）',
  QsffPG_count: '0.2.3-alpha.1 前头部任务计数文本',
  QsffPG_menu: '0.2.3-alpha.1 前头部任务下拉菜单',
  QsffPG_root: '0.2.3-alpha.1 前头部任务芯片根',
  QsffPG_textModeActivity: '0.2.3-alpha.1 前头部任务运行 spinner',
  QsffPG_trigger: '0.2.3-alpha.1 前头部任务芯片触发钮',
  QsffPG_triggerDot: '0.2.3-alpha.1 前头部任务状态点',
  ZKlsPq_activitySlot: '0.2.3-alpha.1 前头部子代理芯片图标槽',
  ZKlsPq_count: '0.2.3-alpha.1 前头部子代理计数文本',
  ZKlsPq_menu: '0.2.3-alpha.1 前头部子代理下拉菜单',
  ZKlsPq_root: '0.2.3-alpha.1 前头部子代理芯片根',
  ZKlsPq_separator: '0.2.3-alpha.1 前头部子代理分隔符',
  ZKlsPq_switcherTrigger: '0.2.3-alpha.1 前头部子代理 lineage 切换器',
  ZKlsPq_trigger: '0.2.3-alpha.1 前头部子代理触发钮',
})

// 明确登记的历史无主槽位（0.1.6 起官方已改用 plugins.bundle.config，此键为无主 no-op 仅保老宿主兼容）。
export const LEGACY_ONLY_SLOTS = Object.freeze({
  'settings.plugin.item': '0.1.6 起已由 plugins.bundle.config 替代（保留老宿主兼容）',
})

export const REQUIRED_HOST_CONTRACTS = Object.freeze({
  services: ['std:timer', 'sessionPersistence', 'workspaceRegistry', 'subagents'],
  events: ['agent/request-finish'],
})

const SLOT_CONST_RE = /const\s+([A-Z0-9_]+)\s*=\s*['"]([a-z][a-z0-9.-]+)['"]/g

export function extractPluginContract(source) {
  const stems = new Set()
  // 同时覆盖带构建前缀的锚点、裸后缀和导航类名；排除 :not 的泛化反选条件。
  for (const match of source.matchAll(/\[class\*=["']([\w-]+)["'](?:\s+i)?\]/g)) {
    if (match[1] !== 'Slot') stems.add(match[1])
  }
  for (const match of source.matchAll(/\/([A-Za-z0-9_]{5,8}_[A-Za-z0-9]+)\/\.test\(/g)) {
    stems.add(match[1])
  }
  const constMap = new Map()
  for (const match of source.matchAll(SLOT_CONST_RE)) {
    constMap.set(match[1], match[2])
  }
  const slots = new Set()
  for (const match of source.matchAll(/slots\.inject\(\s*(?:['"]([a-z][a-z0-9.-]+)['"]|([A-Z0-9_]+))/g)) {
    const key = match[1] ?? constMap.get(match[2])
    if (key) slots.add(key)
  }
  return {
    stems: [...stems].sort(),
    slots: [...slots].sort(),
  }
}

function collectFilesRecursive(dir, extensions, out = []) {
  if (!existsSync(dir)) return out
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch (_) { return out }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectFilesRecursive(full, extensions, out)
    else if (extensions.some((ext) => entry.name.endsWith(ext))) out.push(full)
  }
  return out
}

export function resolveDefaultDshDir() {
  const candidates = [
    process.env.DSH_INSTALL_DIR,
    '/usr/local/lib/node_modules/@deepseek-ai/dsh',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'package.json'))) return candidate
  }
  return null
}

function readDshArtifacts(dshDir) {
  const pkgPath = join(dshDir, 'package.json')
  if (!existsSync(pkgPath)) {
    throw new Error(`DSH package.json not found under ${dshDir}`)
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  const scopeDir = join(dshDir, 'node_modules', '@deepseek-ai')
  let cssCorpus = ''
  if (existsSync(scopeDir)) {
    for (const entry of readdirSync(scopeDir)) {
      for (const file of collectFilesRecursive(join(scopeDir, entry, 'lib'), ['.js', '.css'])) {
        cssCorpus += '\n' + readFileSync(file, 'utf8')
      }
    }
  }
  const slotCatalogPath = join(scopeDir, 'dsh-cordis-client-runner', 'src', 'client', 'slot-catalog.ts')
  const slotCatalogAlt = join(scopeDir, 'dsh-cordis-client-runner', 'lib', 'client.js')
  const slotCatalogText = existsSync(slotCatalogPath)
    ? readFileSync(slotCatalogPath, 'utf8')
    : existsSync(slotCatalogAlt)
      ? readFileSync(slotCatalogAlt, 'utf8')
      : ''

  const hostApiCatalogPath = join(scopeDir, 'dsh-cordis-host-runner', 'src', 'api-catalog.ts')
  const hostApiCatalogAlt = join(scopeDir, 'dsh-cordis-host-runner', 'lib', 'index.js')
  const hostApiCatalogText = existsSync(hostApiCatalogPath)
    ? readFileSync(hostApiCatalogPath, 'utf8')
    : existsSync(hostApiCatalogAlt)
      ? readFileSync(hostApiCatalogAlt, 'utf8')
      : ''

  return {
    dshVersion: typeof pkg.version === 'string' ? pkg.version : 'unknown',
    cssCorpus,
    slotCatalogText,
    hostApiCatalogText,
  }
}

export function evaluateHostCompat({ contract, artifacts, pluginManifest }) {
  const activeStemsHit = []
  const activeStemsMissing = []
  const legacyStemsMissing = []
  const legacyStemsPresent = []

  for (const stem of contract.stems) {
    const present = artifacts.cssCorpus.includes(stem)
    const isLegacy = Object.hasOwn(LEGACY_ONLY_STEMS, stem)
    if (isLegacy) {
      if (present) legacyStemsPresent.push(stem)
      else legacyStemsMissing.push(stem)
    } else if (present) {
      activeStemsHit.push(stem)
    } else {
      activeStemsMissing.push(stem)
    }
  }

  const activeSlotsHit = []
  const activeSlotsMissing = []
  const legacySlots = []
  for (const slot of contract.slots) {
    const isLegacy = Object.hasOwn(LEGACY_ONLY_SLOTS, slot)
    if (isLegacy) {
      legacySlots.push(slot)
      continue
    }
    const present = artifacts.slotCatalogText.includes(`'${slot}'`)
      || artifacts.slotCatalogText.includes(`"${slot}"`)
      || artifacts.slotCatalogText.includes(`\`${slot}\``)
    if (present) activeSlotsHit.push(slot)
    else activeSlotsMissing.push(slot)
  }

  const missingHostServices = REQUIRED_HOST_CONTRACTS.services.filter((svc) =>
    !artifacts.hostApiCatalogText.includes(`'${svc}'`) && !artifacts.hostApiCatalogText.includes(`"${svc}"`),
  )
  const missingHostEvents = REQUIRED_HOST_CONTRACTS.events.filter((evt) =>
    !artifacts.hostApiCatalogText.includes(`'${evt}'`) && !artifacts.hostApiCatalogText.includes(`"${evt}"`),
  )

  const enginesDsh = pluginManifest?.engines?.dsh ?? null
  const openCeiling = typeof enginesDsh === 'string' && enginesDsh.startsWith('>=') && !enginesDsh.includes('<')

  const ok = activeStemsMissing.length === 0
    && activeSlotsMissing.length === 0
    && missingHostServices.length === 0
    && missingHostEvents.length === 0
    && openCeiling

  return {
    ok,
    dshVersion: artifacts.dshVersion,
    verifiedBaseline: VERIFIED_DSH_BASELINE,
    enginesDsh,
    openCeiling,
    stems: {
      total: contract.stems.length,
      activeHit: activeStemsHit,
      activeMissing: activeStemsMissing,
      legacyOnlyCount: legacyStemsMissing.length + legacyStemsPresent.length,
      legacyMissing: legacyStemsMissing,
      legacyPresent: legacyStemsPresent,
    },
    slots: {
      total: contract.slots.length,
      activeHit: activeSlotsHit,
      activeMissing: activeSlotsMissing,
      legacyOnly: legacySlots,
    },
    hostContracts: {
      missingServices: missingHostServices,
      missingEvents: missingHostEvents,
    },
  }
}

export async function runHostCompatCheck({ dshDir = resolveDefaultDshDir(), clientSource = null } = {}) {
  if (!dshDir) {
    return { ok: false, skipped: true, reason: 'DSH installation directory not found' }
  }
  const source = clientSource ?? (await readClientSource()).source
  const contract = extractPluginContract(source)
  const artifacts = readDshArtifacts(dshDir)
  const pluginManifest = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'))
  return evaluateHostCompat({ contract, artifacts, pluginManifest })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  const jsonOut = args.includes('--json')
  const dirFlagIdx = args.indexOf('--dsh-dir')
  const dshDir = dirFlagIdx >= 0 && args[dirFlagIdx + 1] ? args[dirFlagIdx + 1] : resolveDefaultDshDir()
  const report = await runHostCompatCheck({ dshDir })
  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2))
  } else if (report.skipped) {
    console.error(`check:compat skipped: ${report.reason}`)
  } else {
    console.log(
      `check:compat ${report.ok ? 'OK' : 'FAILED'} — DSH ${report.dshVersion} (baseline ${report.verifiedBaseline})\n` +
      `  CSS stems: ${report.stems.activeHit.length} active hit, ${report.stems.activeMissing.length} missing, ${report.stems.legacyOnlyCount} legacy fallbacks\n` +
      `  Client slots: ${report.slots.activeHit.length} active hit, ${report.slots.activeMissing.length} missing, ${report.slots.legacyOnly.length} legacy\n` +
      `  Host contracts: ${report.hostContracts.missingServices.length} missing services, ${report.hostContracts.missingEvents.length} missing events\n` +
      `  engines.dsh: ${report.enginesDsh} (openCeiling=${report.openCeiling})`,
    )
    if (report.stems.activeMissing.length > 0) console.error('  ✗ Missing active CSS stems:', report.stems.activeMissing.join(', '))
    if (report.slots.activeMissing.length > 0) console.error('  ✗ Missing active slots:', report.slots.activeMissing.join(', '))
    if (report.hostContracts.missingServices.length > 0) console.error('  ✗ Missing host services:', report.hostContracts.missingServices.join(', '))
    if (report.hostContracts.missingEvents.length > 0) console.error('  ✗ Missing host events:', report.hostContracts.missingEvents.join(', '))
  }
  process.exit(report.ok ? 0 : 1)
}
