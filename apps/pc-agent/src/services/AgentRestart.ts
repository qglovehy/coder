import { fork } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
} from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { scheduleLinuxAgentRestart } from '../../../../scripts/linux-service.mjs'
import type {
  StorageBackupDeletionPlan,
  StorageMigrationPlan,
} from './storageMigration.mjs'
import {
  agentEnvironmentFile,
  privateConfigDirectory,
  projectRoot,
} from '../../../../config/local.mjs'

/** 保留外部环境覆盖，释放启动脚本从配置继承的值，让重启重新读取文件。
 * @param environment 加载代理配置前的进程环境。
 * @param file 本次启动使用的环境配置文件。
 */
export function agentRestartEnvironment(
  environment = process.env,
  file = agentEnvironmentFile(),
) {
  const result = { ...environment }

  const files = [file]

  if (file === agentEnvironmentFile()) {
    files.push(
      agentEnvironmentFile(
        new URL('../../.env.deepseek.local', import.meta.url),
      ),
    )
  }

  for (const configurationFile of files) {
    if (!existsSync(configurationFile)) {
      continue
    }

    const configured = parseEnv(readFileSync(configurationFile, 'utf8'))

    for (const [key, value] of Object.entries(configured)) {
      const resolved =
        ['CODEX_BIN', 'DEEPCODE_BIN', 'GROK_BIN'].includes(key) &&
        value &&
        !isAbsolute(value) &&
        new RegExp('[\\\\/]').test(value)
          ? resolve(projectRoot, value)
          : value

      if (result[key] === value || result[key] === resolved) {
        delete result[key]
      }
    }
  }

  return result
}

/** 预先启动独立接替进程，确认其就绪后才关闭当前代理。 */
export class AgentRestart {
  private pending?: Promise<{ restarting: true }>

  /** 保存启动环境和关闭流程，不把凭据写入接替脚本或命令行。
   * @param shutdown 关闭网关和子服务后退出当前进程的操作。
   * @param environment 重启时重新加载配置之前的环境。
   * @param directory 本机私有配置目录，用于保存重启日志。
   * @param linuxRestart 核实并安排 Linux 托管服务重启，独立安装返回 false。
   */
  constructor(
    private shutdown: () => Promise<void>,
    private environment: NodeJS.ProcessEnv,
    private directory = privateConfigDirectory(),
    private linuxRestart = scheduleLinuxAgentRestart,
  ) {}

  /** 合并重复请求，接替进程启动失败时允许再次尝试。
   * @param migration 可选的离线数据迁移计划。
   * @param deletion 可选的停机后旧资料删除计划。
   */
  restart(
    migration?: StorageMigrationPlan,
    deletion?: StorageBackupDeletionPlan,
  ) {
    if (!this.pending) {
      this.pending = this.prepare(migration, deletion).catch((cause) => {
        this.pending = undefined

        throw cause
      })
    }

    return this.pending
  }

  /** 等待接替进程确认，然后留出响应传输时间再清理当前服务。
   * @param migration 重启前执行的迁移计划。
   * @param deletion 重启前执行的删除计划。
   */
  private async prepare(
    migration?: StorageMigrationPlan,
    deletion?: StorageBackupDeletionPlan,
  ): Promise<{ restarting: true }> {
    if (process.env.CODER_DOCKER === '1') {
      if (!process.send) {
        throw new Error('容器进程管理通道不可用')
      }

      await new Promise<void>((ready, reject) => {
        process.send!({ type: 'coder.restart' }, (error: Error | null) =>
          error ? reject(error) : ready(),
        )
      })

      setTimeout(() => {
        void this.shutdown()
      }, 500)

      return { restarting: true }
    }

    if (
      process.platform === 'linux' &&
      (await this.linuxRestart(projectRoot, this.environment))
    ) {
      return { restarting: true }
    }

    let output: number | 'ignore' = 'ignore'

    if (!migration) {
      const logs = join(this.directory, 'logs')

      mkdirSync(logs, { recursive: true, mode: 0o700 })

      output = openSync(join(logs, 'agent-restart.log'), 'a', 0o600)
    }

    let child

    try {
      child = fork(new URL('./restartAgent.mjs', import.meta.url), [], {
        cwd: migration || deletion ? projectRoot : undefined,
        execArgv: migration ? ['--experimental-sqlite'] : [],
        detached: true,
        windowsHide: true,
        stdio: ['ignore', output, output, 'ipc'],
      })
    } finally {
      if (typeof output === 'number') {
        closeSync(output)
      }
    }

    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('重启准备超时，请检查电脑端重启日志')),
          5000,
        )

        child.once('error', reject)

        child.once('exit', () => reject(new Error('重启接替进程提前退出')))

        child.once('message', (value) => {
          if (
            value &&
            typeof value === 'object' &&
            'ready' in value &&
            value.ready === true
          ) {
            clearTimeout(timeout)

            resolve()
          } else {
            reject(new Error('重启接替进程未就绪'))
          }
        })

        child.send(
          {
            parentPid: process.pid,
            args: [...process.execArgv, ...process.argv.slice(1)],
            cwd: deletion ? projectRoot : process.cwd(),
            environment: this.environment,
            migration,
            deletion,
          },
          (cause) => {
            if (cause) {
              reject(cause)
            }
          },
        )

        child.once('disconnect', () => clearTimeout(timeout))
      })
    } catch (cause) {
      child.kill()

      throw new Error(
        '无法准备重启，当前代理继续运行：' +
          (cause instanceof Error ? cause.message : String(cause)),
      )
    }

    child.disconnect()

    child.unref()

    child.once('exit', () => {
      this.pending = undefined
    })

    setTimeout(() => {
      void this.shutdown().catch((cause) => {
        console.error('代理重启关闭失败：', cause)
      })
    }, 500)

    return { restarting: true }
  }
}
