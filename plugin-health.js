// Host deep module: plugin health check for the diagnostics feature (v1.3).
//
// 数据源（v1.3 真机探针核实，详见 KNOWLEDGE.md）：
//   - `ctx.get('loader').entries()` 返回全部已注册 Loader 条目（官方 @deepseek-ai/* 与第三方
//     自定义插件同列；group 条目是文件夹，跳过）。每条目：id / options.name（模块说明符）/
//     options.group / disabled（含祖先组禁用）/ fiber（启用时存在）。
//   - `fiber.state`：0 pending（等待依赖）/ 1 loading / 2 active / 3 failed / 4 disposed /
//     5 unloading；`fiber.inject` = 声明依赖的服务名 Dict；`fiber._error` = fail 原因。
//   - 依赖快照：0.2.2-alpha.3（Cordis 4.0.6-alpha.2）起 `store` 拆成 `committed`+`provisions`，
//     且 `committed` 只在依赖齐全、进入加载时才赋值 ⇒ 真正等待依赖的 pending fiber 上
//     `committed`/旧 `store` 都为 undefined，已满足的依赖只留在私有 `_store`。缺失依赖
//     改由公开 `fiber.ctx.get(name)` 判定（见 `missingPendingDeps`）。
//
// 口径（用户点名：只要「检查是否有插件异常」；官方设置页已有完整插件清单与开关，
// 本功能不做重复清单）：
//   - 停用条目（disabled，无论内置还是自定义）一律不算异常、不进任何统计文案；
//   - failed → error；pending（等待依赖）/ loading / unloading → warning；
//   - 只把「异常」条目下发（issues），正常插件客户端不渲染，也不需要版本/归属等元数据。
//
// 本模块只做数据收集与纯函数变换：不注册任何服务/事件，生命周期全部由 index.js 的
// RPC 装配层托管；无浏览器输入，entryId 只接受宿主 loader 列出的条目。

/** Cordis FiberState 数值常量（跨包 const enum 的运行时镜像；真机核实与 provider 一致）。 */
export const PLUGIN_FIBER_STATE = Object.freeze({
  PENDING: 0,
  LOADING: 1,
  ACTIVE: 2,
  FAILED: 3,
  DISPOSED: 4,
  UNLOADING: 5,
})

/** 异常相位 → 检查项等级：失败是真故障；启动中按 warning；已释放/未知按 info。 */
export function issueLevelOf(phase) {
  switch (phase) {
    case 'failed': return 'error'
    case 'pending':
    case 'loading':
    case 'unloading': return 'warning'
    case 'disposed':
    case 'unknown': return 'info'
    default: return null
  }
}

/** fiber.state 数值 → 相位串；无 fiber 是启动瞬态，未知数值明确标为 unknown。 */
function phaseOfState(state) {
  switch (state) {
    case PLUGIN_FIBER_STATE.PENDING: return 'pending'
    case PLUGIN_FIBER_STATE.LOADING: return 'loading'
    case PLUGIN_FIBER_STATE.ACTIVE: return 'active'
    case PLUGIN_FIBER_STATE.FAILED: return 'failed'
    case PLUGIN_FIBER_STATE.DISPOSED: return 'disposed'
    case PLUGIN_FIBER_STATE.UNLOADING: return 'unloading'
    default: return 'unknown'
  }
}

const DEFAULT_STARTUP_GRACE_MS = 5000
const MAX_PLUGIN_ERROR_LENGTH = 4096

function clipPluginError(value) {
  let message
  try {
    message = String(value?.message || value)
  } catch (_) {
    message = 'unknown plugin failure'
  }
  message = message
    .replace(/(Bearer\s+)[^\s]+/gi, '$1<redacted>')
    .replace(/([?&](?:api[_-]?key|token|access[_-]?token|secret|password)=)[^&\s]+/gi, '$1<redacted>')
    .replace(/((?:api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*)[^,;\s]+/gi, '$1<redacted>')
    .replace(/(?:[A-Za-z]:[\\/]|\/home\/|\/workspace\/)[^\s"'`]+/g, '<redacted-path>')
  return message.length > MAX_PLUGIN_ERROR_LENGTH ? `${message.slice(0, MAX_PLUGIN_ERROR_LENGTH - 1)}…` : message
}

function startupAgeMs(entry, now, options) {
  if (typeof options.ageOf === 'function') {
    const age = Number(options.ageOf(entry))
    return Number.isFinite(age) && age >= 0 ? age : Infinity
  }
  const startedAt = Number(entry?.fiber?.startedAt ?? entry?.startedAt)
  return Number.isFinite(startedAt) && startedAt >= 0 ? Math.max(0, now - startedAt) : 0
}

/**
 * pending fiber 未满足的 inject 依赖名。
 *   1. `committed`（0.2.2-alpha.3 起）只在依赖齐全、进入加载后赋值 ⇒ 真 pending 上通常为空；
 *      旧宿主的 `store` 同理。有公开快照时以它为准。
 *   2. 无快照时问 fiber 自己上下文的公开 `ctx.get(name)`（按该 context 的隔离解析、只认
 *      provider 已 ACTIVE 的实现）：只有 undefined 能确定缺失，返回可确定的缺失子集，
 *      false/0 服务值算存在。
 *   3. 无上下文 / get 抛错 / 全部可解析却仍 pending（可用性谓词不可见）⇒ undefined：只报
 *      pending 相位，不虚构缺失名。不读 `_store` 等私有字段。
 *
 * @returns 缺失依赖名数组（非空）；判据不可靠时为 undefined。
 */
function missingPendingDeps(fiber) {
  const inject = fiber?.inject
  if (inject === null || typeof inject !== 'object') return undefined
  const keys = Object.keys(inject)
  if (keys.length === 0) return []
  const snapshot = fiber.committed ?? fiber.store
  if (snapshot !== null && typeof snapshot === 'object') {
    const missing = keys.filter((key) => !snapshot[key])
    return missing.length > 0 ? missing : undefined
  }
  const fiberCtx = fiber.ctx
  if (fiberCtx === null || typeof fiberCtx !== 'object' || typeof fiberCtx.get !== 'function') return undefined
  const missing = []
  try {
    for (const key of keys) {
      if (fiberCtx.get(key) === undefined) missing.push(key)
    }
  } catch (_) {
    // 服务解析不可用或该上下文已失效：放弃点名，pending 相位本身照常上报。
    return undefined
  }
  return missing.length > 0 ? missing : undefined
}

/**
 * 收集插件健康体检结果。
 *
 * @param ctx 宿主插件上下文（供 `ctx.get('loader')`）
 * @param options 可选测试/运行时参数：`now`、`startupGraceMs`、`ageOf(entry)`
 * @returns {available: boolean, total: number, issues: PluginIssue[]}——loader 缺席时
 *   available=false（调用方降级为 info 检查项，不含任何插件数据）。启动中的 pending/loading 默认有 5 秒宽限。
 */
export async function collectPluginHealth(ctx, options = {}) {
  const loader = ctx.get('loader')
  if (loader === undefined) return { available: false, total: 0, issues: [] }
  const issues = []
  let total = 0
  const now = Number.isFinite(options.now) ? options.now : Date.now()
  const startupGraceMs = Number.isFinite(options.startupGraceMs) && options.startupGraceMs >= 0
    ? options.startupGraceMs
    : DEFAULT_STARTUP_GRACE_MS
  for (const entry of loader.entries()) {
    if (entry?.options?.group === true) continue
    const moduleName = entry?.options?.name
    if (typeof entry?.id !== 'string' || typeof moduleName !== 'string') continue
    // 停用是用户的显式选择（官方插件页的开关），无论内置还是自定义都不算异常。
    if (entry.disabled === true) continue
    total += 1
    const fiber = entry.fiber
    const phase = fiber === undefined ? 'loading' : phaseOfState(fiber.state)
    if (phase === 'active') continue
    if ((phase === 'pending' || phase === 'loading') && startupGraceMs > 0 && startupAgeMs(entry, now, options) < startupGraceMs) continue
    const error = phase === 'failed' && fiber?._error != null
      ? clipPluginError(fiber._error)
      : null
    let missingDeps
    if (phase === 'pending' && fiber !== undefined) {
      try {
        missingDeps = missingPendingDeps(fiber)
      } catch (_) {
        // 体检必须永不抛：读不到判据就当未知，不点名缺失依赖。
        missingDeps = undefined
      }
    }
    issues.push({
      entryId: entry.id,
      moduleName,
      phase,
      ...(error === null ? {} : { error }),
      ...(missingDeps !== undefined && missingDeps.length > 0 ? { missingDeps } : {}),
    })
  }
  return { available: true, total, issues }
}

/**
 * 聚合为一个诊断检查项（追加在 checks 尾部）。detail 四段 `total:failed:pending:informational`：
 * 客户端用它渲染「共 N 个插件，全部正常」或异常摘要；停用插件完全不进统计。
 * 旧客户端仍可读取前三段；failed 是 error，启动/卸载相位按 warning，disposed/unknown 单独作为 info。
 */
export function pluginCheckItem(report) {
  const failed = report.issues.filter((issue) => issue.phase === 'failed').length
  const pending = report.issues.filter((issue) => issue.phase === 'pending' || issue.phase === 'loading' || issue.phase === 'unloading').length
  const informational = report.issues.filter((issue) => issue.phase === 'disposed' || issue.phase === 'unknown').length
  return {
    id: 'plugins',
    status: failed > 0 ? 'error' : pending > 0 ? 'warning' : informational > 0 ? 'info' : 'ok',
    detail: `${report.total}:${failed}:${pending}:${informational}`,
  }
}

const MAX_SUMMARY_FAILED_NAMES = 3

/**
 * 概览用的轻量插件失败摘要：只读 Loader 条目与 fiber 状态，不构建错误详情。
 * 停用（含祖先停用）和 group 条目不算失败；同名插件只计一次，名称最多返回 3 个。
 * loader 缺席或枚举失败返回 null（健康轮询不能因插件数据不可用而失败）。
 *
 * @returns {{failed: number, names: string[]} | null}
 */
export function summarizePluginFailures(ctx) {
  let loader
  let entries
  try {
    loader = typeof ctx?.get === 'function' ? ctx.get('loader') : undefined
    if (loader === undefined || loader === null || typeof loader.entries !== 'function') return null
    entries = loader.entries()
  } catch (_) {
    return null
  }
  const seen = new Set()
  const names = []
  try {
    for (const entry of entries) {
      try {
        if (entry?.options?.group === true) continue
        if (entry?.disabled === true) continue
        if (entry?.fiber?.state !== PLUGIN_FIBER_STATE.FAILED) continue
        const moduleName = typeof entry?.options?.name === 'string' && entry.options.name !== '' ? entry.options.name : null
        const entryId = typeof entry?.id === 'string' && entry.id !== '' ? entry.id : null
        const name = moduleName ?? entryId
        if (name === null || seen.has(name)) continue
        seen.add(name)
        if (names.length < MAX_SUMMARY_FAILED_NAMES) names.push(name)
      } catch (_) {
        // 单条条目读取失败不拖垮整次健康摘要。
      }
    }
  } catch (_) {
    return null
  }
  return { failed: seen.size, names }
}

/**
 * 重新加载一个 failed 插件的 fiber（唯一的修复动作——只对已失败条目生效，绝不打扰
 * 正在运行/等待依赖的插件）。entryId 只接受宿主 loader 实际列出的条目 id；其余一律
 * 稳定错误码拒绝。
 *
 * @returns {ok: true} 或 {ok: false, code, error?}；code ∈
 *   unknown-plugin / loader-unavailable / plugin-disabled / not-failed / restart-failed。
 */
export async function restartPluginEntry(ctx, entryId) {
  if (typeof entryId !== 'string' || entryId.length === 0 || entryId.length > 256) return { ok: false, code: 'unknown-plugin' }
  const loader = ctx.get('loader')
  if (loader === undefined) return { ok: false, code: 'loader-unavailable' }
  let target
  for (const entry of loader.entries()) {
    if (entry?.options?.group === true) continue
    if (entry.id === entryId) {
      target = entry
      break
    }
  }
  if (target === undefined) return { ok: false, code: 'unknown-plugin' }
  if (target.disabled) return { ok: false, code: 'plugin-disabled' }
  const fiber = target.fiber
  if (fiber === undefined || fiber.state !== PLUGIN_FIBER_STATE.FAILED) return { ok: false, code: 'not-failed' }
  try {
    if (typeof loader.commit === 'function') {
      // DSH 0.2.2-alpha.3（Cordis 4.0.6-alpha.2）起 `Fiber._setEpoch` 对带 `_error` 的
      // fiber 直接 return，`restart()` 对 failed fiber 成为静默 no-op（只有 `update()`
      // 清 `_error`）——旧调用会假报成功。判据：新 Loader 根树有 `commit()`，旧 Loader
      // 没有。恢复走 `update(raw config, noSave)`：传原始 config（failed fiber 没有
      // effectiveConfig），noSave 抑制 internal/commit 持久化通知，恢复不改写 profile
      // 补丁；新版 entry.fiber 是 registry 包装，真身经 `ctx.fiber` 取。
      const live = fiber.ctx?.fiber
      if (live === undefined || typeof live.update !== 'function') throw new Error('fiber.update unavailable on this host')
      await live.update(fiber.config, true)
    } else {
      await fiber.restart()
    }
  } catch (error) {
    // 重启后仍失败；错误原文交给客户端透出，等待下一次「重新诊断」落定新状态。
    return { ok: false, code: 'restart-failed', error: String(error?.message || error) }
  }
  return { ok: true }
}
