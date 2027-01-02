import { closeSync, constants as fsConstants, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { access, mkdir, open, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, relative, sep } from 'node:path'

/**
 * 宿主侧共享文件系统与路径安全底层原语。
 *
 * 收口全插件重复实现的临时文件 + 原子 rename 写入与路径包含校验：
 * - 统一以 `wx` 独占标志 + `0o600`（可覆写）创建同目录临时文件，避免预占符号链接或半截状态；
 * - 异常、取消或 rename 前守卫抛错时自动清理临时文件，绝不遗留孤儿 `.tmp`；
 * - 只用 Node 内建模块，零外部依赖。
 */

export async function writeFileAtomic(target, data, options = {}) {
  const {
    mode = 0o600,
    mkdirParent = true,
    encoding,
    beforeRename,
  } = options
  if (mkdirParent) await mkdir(dirname(target), { recursive: true })
  const temporary = `${target}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', mode)
  try {
    try {
      await handle.writeFile(data, encoding)
    } finally {
      await handle.close()
    }
    if (typeof beforeRename === 'function') await beforeRename()
    await rename(temporary, target)
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

export async function writeJsonAtomic(target, value, options = {}) {
  const { space, trailingNewline = false, ...rest } = options
  const serialized = JSON.stringify(value, null, space) + (trailingNewline ? '\n' : '')
  await writeFileAtomic(target, serialized, rest)
}

export function writeFileAtomicSync(target, data, options = {}) {
  const { mode = 0o600, flush = true } = options
  const temporary = `${target}.${randomUUID()}.tmp`
  const fd = openSync(temporary, 'wx', mode)
  try {
    try {
      writeFileSync(fd, data, { flush })
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, target)
  } catch (error) {
    try { unlinkSync(temporary) } catch {}
    throw error
  }
}

export function isAtOrUnderPath(ancestor, path, paths = { relative, isAbsolute, sep }) {
  const child = paths.relative(ancestor, path)
  return child === '' || (!paths.isAbsolute(child) && child !== '..' && !child.startsWith(`..${paths.sep}`))
}

export async function hasAgentAccess(path, directory) {
  try {
    await access(path, directory ? fsConstants.R_OK | fsConstants.W_OK | fsConstants.X_OK : fsConstants.R_OK | fsConstants.W_OK)
    return true
  } catch (_) {
    return false
  }
}
