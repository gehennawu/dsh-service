// 备份与恢复（backup）的 RPC 端点：从 apply 的端点表按功能域拆出。
// 依赖显式注入（工厂解构名单即本模块完整依赖面）；handler 体与拆分前逐字一致。
// 注意：客户端半有单产物约束，宿主半无此约束——兄弟 ESM 模块是本仓库既有惯例
// （quota-adapters.js / backup-integrity.js / plugin-health.js）。

import { createBackupIntegrity } from './backup-integrity.js'
import { join } from 'node:path'

export function createBackupRoutes({
  ctx,
  backupIntegrity,
  backupProgress,
  clearBackupProgress,
  downloadTokens,
  dshHome,
  dshVersion,
  setBackupProgress,
  withBackupLock,
  backupNameVersionSuffix,
  createBackup,
  deleteBackup,
  estimateBackup,
  exportBackup,
  formatBackupTimestamp,
  importBackup,
  inspectStoragesMeta,
  listBackups,
  listLocalProfiles,
  name,
  rpcFailure,
}) {
  return {
    'backup-list': { feature: 'backupMaintenance', handle: async (payload, rpcEndpoint) => {
      try {
        const value = await listBackups(dshHome)
        const restoreCleanupPending = await backupIntegrity.retryRestoreCleanup()
        const storageMeta = typeof inspectStoragesMeta === 'function' ? await inspectStoragesMeta(dshHome).catch(() => null) : null
        return {
          ok: true,
          value: {
            ...value,
            ...(restoreCleanupPending ? { restoreCleanupPending } : {}),
            ...(storageMeta !== null ? { storageMeta } : {}),
          },
        }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-progress': { feature: 'backupMaintenance', handle: async (payload, rpcEndpoint) => {
      return { ok: true, value: { ...backupProgress } }

    } },
    'backup-estimate': { feature: 'backupMaintenance', handle: async (payload, rpcEndpoint) => {
      try {
        return { ok: true, value: await estimateBackup(ctx, dshHome, dshVersion, { includeStorages: payload?.includeStorages }) }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-create': { feature: 'backupMaintenance', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        return { ok: true, value: await withBackupLock(() => {
          // 文件名带备份时的 DSH 版本（`-dsh<version>`）：版本号来自宿主进程而非浏览器，
          // 并且只接受通过字符集校验的值——读不出运行版本时省略该段，回落到老命名式。
          const name = `dsh-backup-${formatBackupTimestamp(new Date())}${backupNameVersionSuffix(dshVersion)}.tar.gz`
          const withValidator = async (source, task) => {
            const validator = createBackupIntegrity({ dshHome, resolveBackup: async () => source })
            try { return await task(validator) } finally { await validator.dispose() }
          }
          return createBackup(ctx, dshHome, join(dshHome, 'backups'), name, async (source) => {
            return withValidator(source, (validator) => validator.inspectBackup(source.id))
          }, setBackupProgress, async (source, root) => {
            return withValidator(source, (validator) => validator.verifyArchivedTree(source, root))
          }, { includeStorages: payload?.includeStorages }).finally(clearBackupProgress)
        }) }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-export': { feature: 'backupMaintenance', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        const value = await exportBackup(dshHome, downloadTokens, payload?.id)
        if (value === undefined) return rpcFailure(new Error('unknown-backup'))
        return { ok: true, value }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-delete': { feature: 'backupMaintenance', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        const value = await deleteBackup(dshHome, payload?.id)
        if (value === undefined) return rpcFailure(new Error('unknown-backup'))
        return { ok: true, value }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-inspect': { feature: 'backupMaintenance', handle: async (payload, rpcEndpoint) => {
      try {
        const value = await backupIntegrity.inspectBackup(payload?.id)
        if (value === undefined) return rpcFailure(new Error('unknown-backup'))
        return { ok: true, value }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-restore-prepare': { feature: 'backupMaintenance', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        // 可选的 profile 映射：省略即「逐条同名 + 覆盖 manifest」（与既有行为一致）。
        // 目标名只能是宿主清单里的名字或与源同名，判定都在宿主侧。
        return { ok: true, value: await backupIntegrity.prepareRestore(payload?.id, payload?.profiles) }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    // 目标 profile 清单（P1）：恢复要落到本机哪个 profile 由用户在**宿主给出的清单内**选，
    // 浏览器只回传名字、不传路径。本机没有 profiles 目录时返回空清单（仍可同名新建）。
    'backup-target-profiles': { feature: 'backupMaintenance', handle: async (payload, rpcEndpoint) => {
      try {
        const profiles = await listLocalProfiles(dshHome)
        const declared = process.env.DSH_PROFILE
        const active = typeof declared === 'string' && profiles.some((item) => item.name === declared) ? declared : null
        return { ok: true, value: { profiles, active } }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-restore-commit': { feature: 'backupMaintenance', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        return { ok: true, value: await backupIntegrity.commitRestore(payload?.planId) }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
    'backup-restore': { feature: 'backupMaintenance', handle: async (payload, rpcEndpoint) => {
      return rpcFailure(new Error('restore-preflight-required'))

    } },
    'backup-import': { feature: 'backupMaintenance', audit: true, handle: async (payload, rpcEndpoint) => {
      try {
        const value = await importBackup(dshHome, payload?.name, payload?.data, async (source) => {
          const validator = createBackupIntegrity({ dshHome, resolveBackup: async () => source })
          try { return await validator.inspectBackup(source.id) } finally { await validator.dispose() }
        })
        if (value === undefined) return rpcFailure(new Error('invalid-backup'))
        return { ok: true, value }
      } catch (error) {
        return rpcFailure(error)
      }

    } },
  }
}
