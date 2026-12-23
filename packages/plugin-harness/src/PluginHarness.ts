import { fork, type ChildProcess } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import {
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import type { PluginContext, PluginInfo } from '../../plugin-sdk/src/index'
import type { RemoteExecution } from '@coder/protocol/remote'

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/** 插件明确返回的拒绝，与超时、进程退出等结果不确定的错误区分。 */
export class PluginRejectedError extends Error {}

export interface ConversationGrant {
  projectId: string
  threadId: string
  settings: Record<string, unknown>
  automation?: RemoteExecution
}

export interface PluginEnqueueInput {
  id: string
  text: string
  attachmentIds: string[]
  pluginId: string
  operationId: string
}

export interface HarnessOptions {
  directory: string
  worker?: string
  builtin?: string
  timeout?: number
  enqueue: (
    grant: ConversationGrant,
    input: PluginEnqueueInput,
  ) => Promise<unknown>
  startConversation?: (
    grant: ConversationGrant,
    input: { id: string; text: string },
  ) => Promise<unknown>
  changed: (pluginId?: string) => void
}

/** 只接受已由核心登记过的附件标识。
 * @param value 插件随入队请求提交的标识。
 */
function attachmentIds(value: unknown) {
  if (value === undefined) {
    return []
  }

  if (
    !Array.isArray(value) ||
    value.length > 8 ||
    new Set(value).size !== value.length ||
    value.some(
      (id) => typeof id !== 'string' || !new RegExp('^[a-f0-9-]{36}$').test(id),
    )
  ) {
    throw new Error('插件附件无效')
  }

  return value as string[]
}

/** 隔离插件进程；只通过签名会话授权和白名单能力与核心交互。 */
export class PluginHarness {
  private child?: ChildProcess
  private pending = new Map<string, Pending>()
  private opening?: Promise<void>
  private server?: Server
  private stopped = false
  private quarantine = false
  private token = randomBytes(32).toString('hex')
  private key: Buffer
  private endpoint: string

  /** 创建插件兼容边界，启动故障不向普通会话传播。
   * @param options 私有目录、核心能力回调和可替换的测试入口。
   */
  constructor(private options: HarnessOptions) {
    mkdirSync(options.directory, { recursive: true })
    const path = join(options.directory, 'ticket.key')

    if (!existsSync(path)) {
      writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' })
    }

    this.key = readFileSync(path)

    if (this.key.length !== 32) {
      throw new Error('插件会话授权密钥损坏，请恢复原文件')
    }

    this.endpoint = join(options.directory, 'mcp.json')
  }

  /** 签发已经由核心验证的会话上下文；插件只能携带此授权提交。
   * @param grant 核心确认的会话与发信设置。
   * @param draft 当前输入框文字，只用于插件表单预填。
   */
  context(grant: ConversationGrant, draft = ''): PluginContext {
    const body = Buffer.from(JSON.stringify(grant)).toString('base64url')
    const signature = createHmac('sha256', this.key)
      .update(body)
      .digest('base64url')

    return {
      projectId: grant.projectId,
      threadId: grant.threadId,
      ticket: body + '.' + signature,
      draft,
    }
  }

  /** 校验后台事件的会话授权，不信任插件传来的项目及会话字段。
   * @param ticket 核心签发并由插件保存的授权。
   */
  private verify(ticket: unknown): ConversationGrant {
    if (typeof ticket !== 'string' || ticket.length > 100000) {
      throw new Error('插件会话授权无效')
    }
    const [body, signature] = ticket.split('.')
    const expected = createHmac('sha256', this.key).update(body).digest()
    const actual = Buffer.from(signature || '', 'base64url')

    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      throw new Error('插件会话授权无效')
    }

    return JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8'),
    ) as ConversationGrant
  }

  /** 启动独立插件服务并发布仅本机可访问的工具入口。 */
  async start() {
    if (this.stopped) {
      throw new Error('插件宿主已关闭')
    }

    if (this.opening) {
      return this.opening
    }

    if (this.child?.connected) {
      return
    }

    this.opening = this.launch()
      .catch((error: unknown) => {
        this.child?.kill()

        throw error
      })
      .finally(() => {
        this.opening = undefined
      })

    return this.opening
  }

  /** 启动子进程并限制启动时间；IPC 不经过可执行字符串或 shell。 */
  private async launch() {
    const worker =
      this.options.worker ||
      fileURLToPath(
        new URL('../../../apps/plugin-host/src/main.mjs', import.meta.url),
      )
    const builtin =
      this.options.builtin ||
      fileURLToPath(new URL('../../../plugins', import.meta.url))
    const child = fork(
      worker,
      [this.options.directory, builtin, ...(this.quarantine ? ['--safe'] : [])],
      {
        execArgv: [],
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        windowsHide: true,
      },
    )

    this.child = child

    child.stderr?.on('data', (data) =>
      console.error('[plugin-host]', data.toString().slice(0, 2000)),
    )

    child.on('message', (raw) => {
      void this.receive(raw as Record<string, unknown>, child)
    })

    child.once('exit', () => {
      if (this.child === child) {
        this.child = undefined

        this.quarantine = !this.stopped

        this.fail(new Error('插件服务已退出，可重新打开插件重试'))

        this.options.changed()
      }
    })

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill()

        if (this.child === child) {
          this.child = undefined

          this.quarantine = true
        }

        reject(new Error('插件服务启动超时'))
      }, this.options.timeout || 15000)

      child.once('error', (error) => {
        clearTimeout(timer)

        reject(error)
      })

      child.once('exit', () => {
        clearTimeout(timer)

        reject(new Error('插件服务启动失败'))
      })

      child.on('message', (raw) => {
        if ((raw as { kind?: string }).kind === 'ready') {
          clearTimeout(timer)

          resolve()
        }
      })
    })

    this.quarantine = false

    if (this.stopped) {
      throw new Error('插件宿主已关闭')
    }

    if (!this.server) {
      await this.listenTools()
    }
  }

  /** 接收插件结果和能力事件；插件事件不直接执行核心代码。
   * @param message 独立进程发来的协议帧。
   * @param source 发出消息的进程，避免旧进程结果进入新实例。
   */
  private async receive(
    message: Record<string, unknown>,
    source: ChildProcess,
  ) {
    if (this.stopped || source !== this.child) {
      return
    }

    if (message.kind === 'result') {
      const pending = this.pending.get(String(message.id))

      if (pending) {
        clearTimeout(pending.timer)

        this.pending.delete(String(message.id))

        if (message.error) {
          pending.reject(new PluginRejectedError(String(message.error)))
        } else {
          pending.resolve(message.result)
        }
      }
    } else if (message.kind === 'changed') {
      this.options.changed(String(message.pluginId || ''))
    } else if (message.kind === 'capability') {
      try {
        const startConversation = message.capability === 'conversation.start'

        if (
          message.capability !== 'conversation.enqueue' &&
          !(
            startConversation &&
            message.pluginId === 'mcp-connector' &&
            this.options.startConversation
          )
        ) {
          throw new Error('未开放该插件能力')
        }
        const input = message.input as {
          ticket?: unknown
          id?: unknown
          text?: unknown
          attachmentIds?: unknown
        }
        const files = attachmentIds(input?.attachmentIds)

        if (
          !input ||
          typeof input.id !== 'string' ||
          !new RegExp('^[\\w-]{1,100}$').test(input.id) ||
          typeof input.text !== 'string' ||
          input.text.length > 50000 ||
          (!input.text.trim() && !files.length) ||
          (startConversation && files.length > 0)
        ) {
          throw new Error('插件排队消息无效')
        }
        // 不在这里反向请求 worker.list：worker 正在等待本能力结果。
        const grant = this.verify(input.ticket)

        if (Boolean(grant.automation) !== startConversation) {
          throw new Error('插件会话授权与操作不匹配')
        }

        const entry = {
          id: 'plugin-' + String(message.pluginId) + '-' + input.id,
          text: input.text,
          attachmentIds: files,
          pluginId: String(message.pluginId),
          operationId: input.id,
        }
        const result = startConversation
          ? await this.options.startConversation!(grant, entry)
          : await this.options.enqueue(grant, entry)

        if (source.connected) {
          source.send(
            { kind: 'capability.result', id: message.id, result },
            () => {},
          )
        }
      } catch (error) {
        if (source.connected) {
          source.send(
            {
              kind: 'capability.result',
              id: message.id,
              error: (error as Error).message,
            },
            () => {},
          )
        }
      }
    }
  }

  /** 将请求交给插件服务；超时终止失去响应的插件进程，普通会话不受影响。
   * @param action 插件管理或调用动作。
   * @param input JSON 业务参数。
   */
  async request<T = unknown>(
    action: string,
    input: Record<string, unknown> = {},
  ): Promise<T> {
    await this.start()
    const child = this.child

    if (!child?.connected || this.stopped) {
      throw new Error('插件服务未连接')
    }
    const id = randomUUID()

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(id)

          reject(new Error('插件响应超时，请核对操作结果后重试'))

          if (action === 'tool.call') {
            child.send(
              {
                id: randomUUID(),
                action: 'tool.cancel',
                input: { requestId: input.requestId },
              },
              () => {},
            )

            return
          }

          child.kill()

          if (this.child === child) {
            this.child = undefined

            this.quarantine = true

            this.fail(new Error('插件服务因超时退出'))

            this.options.changed()
          }
        },
        this.options.timeout || (action === 'tool.call' ? 650000 : 45000),
      )

      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      })

      child.send({ id, action, input }, (error) => {
        if (error) {
          clearTimeout(timer)

          this.pending.delete(id)

          reject(error)
        }
      })
    })
  }

  /** 为各 CLI 的 MCP 桥提供带认证的本机工具调用端点。 */
  private async listenTools() {
    const server = createServer(async (request, response) => {
      response.setHeader('Content-Type', 'application/json')

      if (
        request.method !== 'POST' ||
        request.url !== '/tools' ||
        request.headers.authorization !== 'Bearer ' + this.token
      ) {
        response.writeHead(403).end(JSON.stringify({ error: '插件访问未授权' }))

        return
      }

      try {
        let body = ''

        for await (const chunk of request) {
          body += chunk

          if (Buffer.byteLength(body) > 256 * 1024) {
            throw new Error('插件请求过大')
          }
        }
        const input = JSON.parse(body)

        if (!['tools', 'tool.call', 'tool.cancel'].includes(input.action)) {
          throw new Error('不支持的工具协议')
        }
        const result = await this.request(input.action, input.input)

        response.end(JSON.stringify({ result }))
      } catch (error) {
        response
          .writeHead(400)
          .end(JSON.stringify({ error: (error as Error).message }))
      }
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)

      server.listen(0, '127.0.0.1', resolve)
    })

    this.server = server
    const address = server.address() as { port: number }
    const temporary = this.endpoint + '.tmp'

    writeFileSync(
      temporary,
      JSON.stringify({
        url: 'http://127.0.0.1:' + address.port + '/tools',
        token: this.token,
      }),
      { mode: 0o600 },
    )

    renameSync(temporary, this.endpoint)
  }

  /** 列出插件，供接入层展示与权限检查。 */
  list() {
    return this.request<PluginInfo[]>('list')
  }

  /** 拒绝退出进程的全部请求，避免留下悬挂状态。
   * @param error 当前进程失效的原因。
   */
  private fail(error: Error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)

      pending.reject(error)
    }

    this.pending.clear()
  }

  /** 关闭插件进程和本机入口，不改变插件启用配置。 */
  close() {
    this.stopped = true

    const child = this.child

    if (child?.connected) {
      child.send({ action: 'shutdown' }, () => {})

      const timer = setTimeout(() => child.kill(), 2500)

      timer.unref()

      child.once('exit', () => clearTimeout(timer))
    } else {
      child?.kill()
    }

    this.server?.close()

    this.server?.closeAllConnections()

    this.fail(new Error('插件宿主已关闭'))

    if (existsSync(this.endpoint)) {
      const value = JSON.parse(readFileSync(this.endpoint, 'utf8'))

      if (value.token === this.token) {
        rmSync(this.endpoint, { force: true })
      }
    }
  }
}
