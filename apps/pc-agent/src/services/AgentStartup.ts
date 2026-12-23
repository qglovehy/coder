import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { AgentStartupStatus } from '@coder/protocol/agentStartup'
import {
  privateConfigAnchor,
  privateConfigDirectory,
  projectRoot,
} from '../../../../config/local.mjs'
import { resolveAgentCodexHome } from '../config/codex'
import { linuxAgentStartup } from '../../../../scripts/agent-startup-linux.mjs'

const execute = promisify(execFile)

/** 提取系统脚本的首行错误，避免向设置界面输出整条执行命令。
 * @param cause 系统调用返回的失败原因。
 */
function startupFailure(cause: unknown) {
  const stderr = (cause as { stderr?: unknown } | null)?.stderr

  return (
    typeof stderr === 'string' && stderr.trim()
      ? stderr.trim().split(new RegExp('\\r?\\n'))[0]
      : cause instanceof Error
        ? cause.message
        : '请检查启动目录权限或电脑上的管理员确认'
  ).slice(0, 200)
}

/** 读取操作系统自启动配置，并在后台完成可能需要桌面确认的修改。 */
export class AgentStartup {
  private revision = 0
  private operationError = ''
  private readonly platformSupported: boolean
  private state: AgentStartupStatus = {
    supported: ['win32', 'darwin'].includes(process.platform),
    enabled: false,
    busy: false,
    mode: 'boot',
    message: ['win32', 'darwin'].includes(process.platform)
      ? ''
      : '当前系统暂不支持设置开机自启动',
    error: '',
  }

  /** 执行固定脚本，允许测试替换系统调用而不修改本机自启动。
   * @param command 固定状态查询或启用、关闭操作。
   * @param platform 电脑操作系统，用于隔离不支持的平台和系统测试。
   * @param startServices 启用后并行启动或复用代理与网页，测试时替换为隔离操作。
   */
  constructor(
    private command: (action: string) => Promise<string> = async (action) => {
      if (process.platform === 'linux') {
        return JSON.stringify(
          await linuxAgentStartup(action, {
            workspace: projectRoot,
            directory: privateConfigDirectory(),
            runtime: process.execPath,
            codexHome: resolveAgentCodexHome(),
          }),
        )
      }

      if (process.platform === 'darwin') {
        const result = await execute(
          process.execPath,
          [
            join(projectRoot, 'scripts/agent-startup-mac.mjs'),
            action,
            '--workspace',
            projectRoot,
            '--directory',
            privateConfigDirectory(),
            '--node',
            process.execPath,
            '--codex-home',
            resolveAgentCodexHome(),
          ],
          { timeout: 120000 },
        )

        return result.stdout
      }

      const environment = Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => key.toUpperCase() !== 'PSMODULEPATH',
        ),
      )
      const result = await execute(
        join(
          process.env.SystemRoot || 'C:\\Windows',
          'System32/WindowsPowerShell/v1.0/powershell.exe',
        ),
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          join(projectRoot, 'scripts/agent-startup.ps1'),
          '-Action',
          action,
          '-NodePath',
          process.execPath,
          '-CodexHome',
          resolveAgentCodexHome(),
          '-ConfigDirectory',
          privateConfigAnchor(),
        ],
        {
          windowsHide: true,
          timeout: action === 'start' ? 195000 : 120000,
          env: environment,
        },
      )

      return result.stdout
    },
    platform: NodeJS.Platform = process.platform,
    private startServices: () => Promise<void> = async () => {
      if (process.platform === 'linux') {
        return
      }

      if (process.platform === 'win32') {
        await this.command('start')

        return
      }

      await execute(
        process.execPath,
        [join(projectRoot, 'scripts/first-start-mac.mjs'), '--services-only'],
        {
          cwd: projectRoot,
          windowsHide: true,
          timeout: 190000,
          env: {
            ...process.env,
            CODER_CONFIG_DIR: privateConfigDirectory(),
            CODER_CODEX_HOME: resolveAgentCodexHome(),
          },
        },
      )
    },
  ) {
    this.platformSupported =
      process.env.CODER_DOCKER !== '1' &&
      ['win32', 'darwin', 'linux'].includes(platform)

    this.state.supported = this.platformSupported

    this.state.message = this.state.supported
      ? ''
      : process.env.CODER_DOCKER === '1'
        ? '由 Docker 管理容器启动'
        : '当前系统暂不支持设置开机自启动'
  }

  /** 供重启流程同步检查是否仍有系统设置操作未完成。 */
  get busy() {
    return this.state.busy
  }

  /** 返回系统实际状态，修改期间保留已确认状态及忙碌标记。 */
  async status() {
    if (!this.platformSupported || this.state.busy) {
      return { ...this.state }
    }

    const ticket = this.revision
    let result: AgentStartupStatus

    try {
      result = JSON.parse(await this.command('status')) as AgentStartupStatus
    } catch (cause) {
      throw new Error('无法读取自启动状态：' + startupFailure(cause))
    }

    if (ticket !== this.revision) {
      return { ...this.state }
    }

    if (
      typeof result.enabled !== 'boolean' ||
      typeof result.supported !== 'boolean' ||
      !['boot', 'login'].includes(result.mode)
    ) {
      throw new Error('电脑未返回有效的自启动状态')
    }

    this.state = {
      ...result,
      busy: this.state.busy,
      error: this.operationError || result.error,
    }

    return { ...this.state }
  }

  /** 在后台切换系统配置，失败保留原状态并向轮询客户端返回错误。
   * @param enabled 是否自动启动，必须为明确的布尔值。
   */
  async set(enabled: unknown) {
    if (typeof enabled !== 'boolean') {
      throw new Error('自启动开关必须为布尔值')
    }

    if (this.state.busy) {
      throw new Error('自启动设置正在处理，请稍后重试')
    }

    if (!this.state.supported) {
      throw new Error(this.state.message || '当前电脑不支持设置自启动')
    }

    this.state.busy = true

    this.revision++

    this.state.error = ''

    this.operationError = ''

    void Promise.resolve()
      .then(() => this.command(enabled ? 'enable' : 'disable'))
      .then(async (output) => {
        const result = JSON.parse(output) as AgentStartupStatus

        if (result.enabled !== enabled) {
          throw new Error('系统自启动状态未生效，请在电脑检查权限')
        }

        this.state = { ...result, busy: true, error: '' }

        if (enabled) {
          try {
            await this.startServices()
          } catch (cause) {
            throw new Error(
              '自启动已开启，但相关服务未就绪：' + startupFailure(cause),
            )
          }
        }
      })
      .catch((cause) => {
        const detail = startupFailure(cause)

        this.operationError = detail.startsWith('自启动已开启')
          ? detail
          : '无法修改自启动：' + detail

        this.state.error = this.operationError
      })
      .finally(() => {
        this.revision++

        this.state.busy = false
      })

    return { ...this.state }
  }
}
