// 插件自身兼容性自诊断（P1）：汇总宿主版本、插件版本、安装来源、构建标识、
// 已验证基线、计时器服务、请求事件模式、存储域版本与备份覆盖状态。
// 不依赖生产环境存在 git 可执行文件：优先读构建期生成的 build-meta.json，
// 开发期无该文件时只读解析 .git/HEAD（零子进程）。

import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const VERIFIED_DSH_BASELINE = '0.4.1-alpha.2'
export const BUILD_META_FILE = 'build-meta.json'
const BUILD_ID_RE = /^[0-9a-f]{7,40}$/i

/** 只读解析仓库 .git/HEAD 提取 10 位短提交号（零 spawn，适用于开发态与构建脚本）。 */
export function readGitShortHead(repoRoot) {
  if (typeof repoRoot !== 'string' || repoRoot === '') return null
  try {
    let gitDir = join(repoRoot, '.git')
    if (!existsSync(gitDir)) return null
    const stat = lstatSync(gitDir)
    if (stat.isFile()) {
      const pointer = readFileSync(gitDir, 'utf8').trim()
      const match = /^gitdir:\s*(.+)$/.exec(pointer)
      if (match === null) return null
      gitDir = resolve(repoRoot, match[1].trim())
    }
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim()
    if (BUILD_ID_RE.test(head)) return head.slice(0, 10)
    const refMatch = /^ref:\s*(.+)$/.exec(head)
    if (refMatch === null) return null
    const refName = refMatch[1].trim()
    const looseRef = join(gitDir, refName)
    if (existsSync(looseRef)) {
      const sha = readFileSync(looseRef, 'utf8').trim()
      if (BUILD_ID_RE.test(sha)) return sha.slice(0, 10)
    }
    const packed = join(gitDir, 'packed-refs')
    if (existsSync(packed)) {
      for (const line of readFileSync(packed, 'utf8').split(/\r?\n/)) {
        if (!line || line.startsWith('#') || line.startsWith('^')) continue
        const parts = line.split(' ')
        if (parts[1] === refName && BUILD_ID_RE.test(parts[0])) return parts[0].slice(0, 10)
      }
    }
    return null
  } catch (_) {
    return null
  }
}

export function readBuildMeta(pluginRoot) {
  if (typeof pluginRoot === 'string' && pluginRoot !== '') {
    try {
      const raw = JSON.parse(readFileSync(join(pluginRoot, BUILD_META_FILE), 'utf8'))
      if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
        const buildId = typeof raw.buildId === 'string' && BUILD_ID_RE.test(raw.buildId) ? raw.buildId.slice(0, 10) : null
        const verifiedBaseline = typeof raw.verifiedBaseline === 'string' && raw.verifiedBaseline.length > 0
          ? raw.verifiedBaseline
          : VERIFIED_DSH_BASELINE
        return { buildId, verifiedBaseline }
      }
    } catch (_) {}
  }
  return {
    buildId: readGitShortHead(pluginRoot),
    verifiedBaseline: VERIFIED_DSH_BASELINE,
  }
}

export function detectInstallSource({ dshHome, pluginRoot, packageName = '@gehennawu/dsh-service', activeProfile = process.env.DSH_PROFILE }) {
  const candidates = []
  if (typeof activeProfile === 'string' && activeProfile !== '') candidates.push(activeProfile)
  if (!candidates.includes('web')) candidates.push('web')
  if (!candidates.includes('desktop')) candidates.push('desktop')

  if (typeof dshHome === 'string' && dshHome !== '') {
    for (const profile of candidates) {
      const profileDir = join(dshHome, 'profiles', profile)
      try {
        const pkg = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
        const spec = pkg?.dependencies?.[packageName] ?? pkg?.devDependencies?.[packageName]
        if (typeof spec === 'string') {
          if (spec.startsWith('link:') || spec.startsWith('file:')) return 'link'
          return 'npm'
        }
      } catch (_) {}
      try {
        const installedPath = join(profileDir, 'node_modules', ...packageName.split('/'))
        const info = lstatSync(installedPath)
        if (info.isSymbolicLink()) return 'link'
        if (info.isDirectory()) return 'npm'
      } catch (_) {}
    }
  }
  if (typeof pluginRoot === 'string' && pluginRoot !== '' && existsSync(join(pluginRoot, '.git'))) {
    return 'link'
  }
  return 'unknown'
}

export function detectTimerService(ctx) {
  if (ctx === undefined || ctx === null || typeof ctx.get !== 'function') return 'fallback'
  try {
    if (ctx.get('std:timer') !== undefined) return 'std:timer'
    if (ctx.get('timer') !== undefined) return 'timer'
  } catch (_) {}
  return 'fallback'
}

export function collectCompatSelfCheck({
  ctx,
  dshHome,
  dshVersion,
  pluginVersion,
  pluginRoot,
  requestEventMode = 'dual',
  storageMeta = null,
}) {
  const meta = readBuildMeta(pluginRoot)
  const installSource = detectInstallSource({ dshHome, pluginRoot })
  const timerService = detectTimerService(ctx)
  const storageVersions = {
    workspace: Number.isInteger(storageMeta?.optional?.workspace?.version) ? storageMeta.optional.workspace.version : null,
    schedule: Number.isInteger(storageMeta?.optional?.schedule?.version) ? storageMeta.optional.schedule.version : null,
  }
  const hasUncoveredStorages = Boolean(
    storageMeta?.present
    || storageMeta?.optional?.workspace?.present
    || storageMeta?.optional?.schedule?.present
    || (storageMeta?.excludedCount ?? 0) > 0,
  )
  const backupCoverage = hasUncoveredStorages ? 'partial' : 'standard'
  const degraded = timerService === 'fallback'
  return {
    dshVersion: typeof dshVersion === 'string' && dshVersion !== '' ? dshVersion : 'unknown',
    pluginVersion: typeof pluginVersion === 'string' && pluginVersion !== '' ? pluginVersion : 'unknown',
    installSource,
    buildId: meta.buildId,
    verifiedBaseline: meta.verifiedBaseline,
    timerService,
    requestEventMode,
    storageVersions,
    backupCoverage,
    status: degraded ? 'warning' : 'ok',
  }
}
