import { spawn } from 'node:child_process'
import { mkdirSync, openSync, closeSync, writeSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  deleteMigrationBackup,
  discardStorageStage,
  migrateStoppedStorage,
  recordBackupDeletionFailure,
  recordStorageMigrationFailure,
} from './storageMigration.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { suspendReleaseWebForStorage } from '../../../../scripts/start-release-web.mjs'
import { stopDesktopPets } from '../../../../scripts/process-control.mjs'
import {
  privateConfigDirectory,
  privateConfigStoragePath,
  projectRoot,
} from '../../../../config/local.mjs'

const setupTimeout = setTimeout(() => process.exit(1), 5000)

/** 等待原代理完成清理并退出后，用相同入口和独立日志重新启动。
 * @param configuration 原进程通过私有 IPC 传递的启动参数与环境。
 */
async function restart(configuration) {
  clearTimeout(setupTimeout)

  process.send({ ready: true })
  const deadline = Date.now() + 20000

  while (true) {
    try {
      process.kill(configuration.parentPid, 0)
    } catch (cause) {
      if (cause.code === 'ESRCH') {
        break
      }

      throw cause
    }

    if (Date.now() >= deadline) {
      const cause = new Error('原代理未能退出，请关闭正在运行的会话后重试')

      if (configuration.migration) {
        await discardStorageStage(configuration.migration).catch(() => {})

        await recordStorageMigrationFailure(
          configuration.migration,
          '等待电脑代理退出',
          cause,
        )
      }

      if (configuration.deletion) {
        await recordBackupDeletionFailure(configuration.deletion, cause)
      }

      throw cause
    }

    await delay(100)
  }

  let output

  if (configuration.migration) {
    const { source, current, target } = configuration.migration
    let resumeWeb
    let phase = '关闭原目录桌宠'

    try {
      await stopDesktopPets(projectRoot, [current, source])

      phase = '准备网页服务切换'

      resumeWeb = await suspendReleaseWebForStorage(current)

      phase = '切换数据目录'

      await migrateStoppedStorage(configuration.migration)
    } catch (cause) {
      await discardStorageStage(configuration.migration).catch(() => {})

      await recordStorageMigrationFailure(configuration.migration, phase, cause)

      console.error('数据迁移失败：', cause.message)
    }

    const active = privateConfigStoragePath(
      privateConfigDirectory({ CODER_CONFIG_DIR: source }),
    )

    if (active !== current && active !== target) {
      throw new Error('迁移后无法确认数据目录，已保留现有副本')
    }

    try {
      const logs = join(active, 'logs')

      mkdirSync(logs, { recursive: true, mode: 0o700 })

      output = openSync(join(logs, 'agent-restart.log'), 'a', 0o600)
    } catch {
      // Restart even when the original disk has no room for another log file.
    }

    try {
      await resumeWeb?.(active)
    } catch (cause) {
      if (output !== undefined) {
        try {
          writeSync(output, '迁移后恢复网页服务失败：' + cause.message + '\n')
        } catch {
          // Even if logging is unavailable, continue restarting the agent.
        }
      }
    }
  }

  if (configuration.deletion) {
    const { current } = configuration.deletion
    let resumeWeb

    try {
      await deleteMigrationBackup(configuration.deletion, async (retained) => {
        if (existsSync(retained)) {
          try {
            resumeWeb = await suspendReleaseWebForStorage(retained)
          } catch (cause) {
            if (cause.code !== 'CODER_WEB_PORT_BUSY') {
              throw cause
            }
          }
        }
      })
    } catch (cause) {
      console.error('删除原资料失败：', cause.message)

      await recordBackupDeletionFailure(configuration.deletion, cause).catch(
        (failure) => console.error('保存删除结果失败：', failure.message),
      )
    } finally {
      try {
        await resumeWeb?.(current)
      } catch (cause) {
        console.error('删除后恢复网页服务失败：', cause.message)
      }
    }
  }

  let child

  try {
    child = spawn(process.execPath, configuration.args, {
      cwd: configuration.cwd,
      env: configuration.environment,
      detached: true,
      windowsHide: true,
      stdio: configuration.migration
        ? ['ignore', output ?? 'ignore', output ?? 'ignore']
        : ['ignore', 1, 2],
    })
  } finally {
    if (output !== undefined) {
      closeSync(output)
    }
  }

  await new Promise((resolve, reject) => {
    child.once('spawn', resolve)

    child.once('error', reject)
  })

  child.unref()

  process.exit(0)
}

process.once('message', (configuration) => {
  void restart(configuration).catch((cause) => {
    console.error('代理重启失败：', cause.message)

    process.exit(1)
  })
})
