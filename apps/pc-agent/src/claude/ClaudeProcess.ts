import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { claudeBinary, type ClaudeConfiguration } from './config'
import { attachmentLimits } from '@coder/protocol/attachments'
import type { RemotePermissionMode } from '@coder/protocol/remote'
import {
  computerUseInstructions,
  computerUseServers,
} from '../config/computerUse'

const maximumFrameBytes =
  Math.ceil((attachmentLimits.totalBytes * 4) / 3) + 2 * 1024 * 1024

export type ClaudeFrame = Record<string, unknown>

export interface ClaudeLaunch {
  cwd: string
  sessionId?: string
  resume?: boolean
  model?: string
  effort?: string
  instructions?: string
  fast?: boolean
  permissionMode?: RemotePermissionMode
}

/** One Claude CLI process with newline JSON and the official SDK control protocol. */
export class ClaudeProcess extends EventEmitter {
  exited: Promise<void> = Promise.resolve()
  private child?: ChildProcessWithoutNullStreams
  private buffer = ''
  private bufferedBytes = 0
  private stderr = ''
  private stopped = false
  private pending = new Map<
    string,
    {
      resolve: (value: ClaudeFrame) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  /** 返回当前会话 CLI 的存活 PID。 */
  get pid() {
    const child = this.child

    return child?.exitCode === null && child.signalCode === null
      ? child.pid
      : undefined
  }

  /** Bind a process to the isolated Claude configuration.
   * @param configuration Executable, private directories, and child environment.
   */
  constructor(private configuration: ClaudeConfiguration) {
    super()
  }

  /** Start and initialize a CLI without sending a model prompt.
   * @param launch Verified working directory and conversation settings.
   */
  async start(launch: ClaudeLaunch): Promise<ClaudeFrame> {
    if (!this.configuration.binary) {
      this.configuration = {
        ...this.configuration,
        ...claudeBinary(this.configuration.environment),
      }
    }

    const args = [
      ...this.configuration.binaryArgs,
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--replay-user-messages',
      '--permission-prompt-tool',
      'stdio',
      ...(launch.permissionMode === 'ask'
        ? ['--permission-mode', 'default']
        : ['--dangerously-skip-permissions']),
      '--settings',
      JSON.stringify({ fastMode: launch.fast === true }),
    ]

    if (launch.sessionId) {
      args.push(launch.resume ? '--resume' : '--session-id', launch.sessionId)
    }

    if (launch.model) {
      args.push('--model', launch.model)
    }

    if (launch.effort) {
      args.push('--effort', launch.effort)
    }

    const servers = computerUseServers()

    if (Object.keys(servers).length) {
      args.push('--mcp-config', JSON.stringify({ mcpServers: servers }))
    }
    const instructions = computerUseInstructions(launch.instructions)
    let promptFile: string | undefined

    if (instructions) {
      if (
        process.platform === 'win32' &&
        JSON.stringify([...args, instructions]).length > 24000
      ) {
        mkdirSync(this.configuration.dataDirectory, {
          recursive: true,
          mode: 0o700,
        })

        promptFile = join(
          this.configuration.dataDirectory,
          'prompt-' + randomUUID() + '.txt',
        )

        writeFileSync(promptFile, instructions, {
          encoding: 'utf8',
          mode: 0o600,
          flag: 'wx',
        })

        args.push('--append-system-prompt-file', promptFile)
      } else {
        args.push('--append-system-prompt', instructions)
      }
    }

    /** 清理交给当前 CLI 进程的私有提示词文件。 */
    function removePromptFile() {
      if (promptFile) {
        try {
          rmSync(promptFile, { force: true })
        } catch {
          console.warn('Claude 临时提示词文件清理失败')
        }
      }
    }

    try {
      this.child = spawn(this.configuration.binary, args, {
        cwd: launch.cwd,
        env: this.configuration.environment,
        stdio: 'pipe',
        windowsHide: true,
        shell: false,
      })
    } catch (cause) {
      removePromptFile()

      throw cause
    }

    this.exited = new Promise((resolve) => {
      this.child!.once('close', () => {
        removePromptFile()

        resolve()
      })
    })

    this.child.stdout.setEncoding('utf8')

    this.child.stderr.setEncoding('utf8')

    this.child.stdout.on('data', (chunk: string) => {
      try {
        this.receive(chunk)
      } catch (cause) {
        this.fail(cause instanceof Error ? cause : new Error(String(cause)))
      }
    })

    this.child.stderr.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4000)
    })

    this.child.stdin.on('error', (error) => this.fail(error))

    this.child.on('error', (error) => this.fail(error))

    this.child.on('close', (code) => {
      if (!this.stopped) {
        this.fail(
          new Error(
            this.stderr.trim() || 'Claude CLI 提前退出，退出码：' + code,
          ),
        )
      }
    })

    return this.control(
      { subtype: 'initialize', hooks: null, systemPromptSnapshot: false },
      60000,
    )
  }

  /** Parse bounded JSON lines, preserving UTF-8 characters split across OS chunks.
   * @param chunk Decoded stdout data.
   */
  private receive(chunk: string) {
    const previousLength = this.buffer.length

    this.buffer += chunk

    this.bufferedBytes += Buffer.byteLength(chunk)
    let boundary = this.buffer.indexOf('\n', previousLength)

    while (boundary >= 0) {
      const rawLine = this.buffer.slice(0, boundary)
      const line = rawLine.trim()

      this.bufferedBytes -= Buffer.byteLength(rawLine) + 1

      if (Buffer.byteLength(line) > maximumFrameBytes) {
        throw new Error('Claude 输出单条消息超过附件传输上限')
      }

      this.buffer = this.buffer.slice(boundary + 1)

      if (line) {
        const frame: ClaudeFrame = JSON.parse(line)

        if (
          !frame ||
          typeof frame !== 'object' ||
          Array.isArray(frame) ||
          typeof frame.type !== 'string'
        ) {
          throw new Error('Claude 输出的消息格式无效')
        }

        if (frame.type === 'control_response') {
          const response = frame.response as ClaudeFrame | undefined
          const id = String(response?.request_id || '')
          const pending = this.pending.get(id)

          if (pending) {
            clearTimeout(pending.timer)

            this.pending.delete(id)

            if (response?.subtype === 'error') {
              pending.reject(
                new Error(String(response.error || 'Claude 控制请求失败')),
              )
            } else {
              pending.resolve((response?.response || {}) as ClaudeFrame)
            }
          }
        } else {
          this.emit('frame', frame)
        }
      }

      boundary = this.buffer.indexOf('\n')
    }

    if (this.bufferedBytes > maximumFrameBytes) {
      throw new Error('Claude 输出单条消息超过附件传输上限')
    }
  }

  /** Write JSON directly to stdin without shell interpolation.
   * @param frame User or control-protocol message.
   */
  async write(frame: ClaudeFrame) {
    const child = this.child

    if (this.stopped || !child || child.stdin.destroyed) {
      throw new Error('Claude CLI 已停止')
    }

    await new Promise<void>((resolve, reject) => {
      child.stdin.write(JSON.stringify(frame) + '\n', (error) =>
        error ? reject(error) : resolve(),
      )
    })
  }

  /** Request a CLI control operation with a bounded response timeout.
   * @param request Official SDK control request body.
   * @param timeout Maximum response wait in milliseconds.
   */
  control(request: ClaudeFrame, timeout = 10000): Promise<ClaudeFrame> {
    const id = randomUUID()

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)

        reject(new Error('Claude 控制请求超时：' + request.subtype))
      }, timeout)

      this.pending.set(id, { resolve, reject, timer })

      void this.write({
        type: 'control_request',
        request_id: id,
        request,
      }).catch((error: Error) => {
        clearTimeout(timer)

        this.pending.delete(id)

        reject(error)
      })
    })
  }

  /** Reject outstanding requests and stop only this process.
   * @param error Process or protocol failure.
   */
  private fail(error: Error) {
    if (this.stopped) {
      return
    }

    this.stop()

    this.emit('failure', error)
  }

  /** End this owned CLI and reject unresolved control requests. */
  stop() {
    if (this.stopped) {
      return
    }

    this.stopped = true

    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)

      pending.reject(new Error('Claude CLI 已停止'))
    }

    this.pending.clear()

    const child = this.child

    child?.stdin.end()

    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32') {
        const stopTree = spawn(
          'taskkill.exe',
          ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, shell: false, stdio: 'ignore' },
        )

        stopTree.on('error', () => child.kill())

        stopTree.on('exit', (code) => {
          if (
            code !== 0 &&
            child.exitCode === null &&
            child.signalCode === null
          ) {
            child.kill()
          }
        })
      } else {
        child.kill()
      }
    }
  }
}
