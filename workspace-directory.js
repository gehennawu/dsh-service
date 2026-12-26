import { isAbsolute, resolve } from 'node:path'

// 0.4 起仅使用默认环境的主目录。环境缺失时不得退回已失效的路径或扩大到附加目录。
export function workspaceDirectory(registry, workspace) {
  try {
    const id = workspace?.defaultEnvironmentId
    let path
    if (id === undefined && registry?.environments == null) {
      path = workspace?.path
    } else {
      if (typeof id !== 'string' || !id) return undefined
      path = registry.environments.mainDirectory(id)
    }
    if (typeof path === 'string' && isAbsolute(path) && !path.includes('\0')) return resolve(path)
  } catch {
    // 注册表变动时单个环境可能已撤销，不影响其他工作区。
  }
  return undefined
}
