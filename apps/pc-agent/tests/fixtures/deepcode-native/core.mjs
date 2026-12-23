import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/** 提供隔离测试所需的原生会话接口，不调用真实模型。 */
class SessionManager {
  /** 保存调用方的真实进度回调。
   * @param options 原生引擎配置和回调。
   */
  constructor(options) {
    this.options = options

    this.directory = join(homedir(), '.deepcode/projects/fixture')

    mkdirSync(this.directory, { recursive: true })
    const file = join(this.directory, 'sessions-index.json')

    this.entries = existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8')).entries
      : []
  }

  /** 读取原生会话。
   * @param id 原生会话标识。
   */
  getSession(id) {
    return this.entries.find((entry) => entry.id === id)
  }

  /** 选择原生会话。
   * @param id 已验证的会话标识。
   */
  setActiveSessionId(id) {
    this.id = id
  }

  /** 返回当前会话标识。 */
  getActiveSessionId() {
    return this.id
  }

  /** 测试中不启动外部工具服务。 */
  async initMcpServers() {}

  /** 持久化原生索引。 */
  save() {
    writeFileSync(
      join(this.directory, 'sessions-index.json'),
      JSON.stringify({ entries: this.entries }),
    )
  }

  /** 追加完整原生消息。
   * @param message 需要持久化的会话消息。
   */
  append(message) {
    appendFileSync(
      join(this.directory, this.id + '.jsonl'),
      JSON.stringify({ id: randomUUID(), ...message }) + '\n',
    )
  }

  /** 执行一次任务，模拟引擎在任务内部压缩并继续。
   * @param prompt 用户任务。
   */
  async handleUserPrompt(prompt) {
    if (!this.id) {
      this.id = randomUUID()

      this.entries.push({ id: this.id, activeTokens: 32, status: 'pending' })
    }
    const entry = this.getSession(this.id)

    this.append({ role: 'user', content: prompt.text })

    if (prompt.text.includes('AUTO')) {
      await this.compactSession(this.id)
    }

    entry.status = prompt.text.includes('OVERFLOW') ? 'failed' : 'completed'

    entry.failReason =
      entry.status === 'failed'
        ? "This model's maximum context length is 1048576 tokens. However, you requested 1152365 tokens (1152365 in the messages, 0 in the completion)."
        : null

    this.append({ role: 'assistant', content: '任务完成' })

    this.save()
  }

  /** 模拟原生摘要成功与失败，不修改用户任务列表。
   * @param id 要压缩的原生会话。
   */
  async compactSession(id) {
    this.options.onAssistantMessage(
      { content: 'Compacting conversation...' },
      false,
    )

    await new Promise((done) => setTimeout(done, 40))

    if (process.env.DEEPCODE_TEST_COMPACT_FAIL === '1') {
      throw new Error('摘要服务不可用')
    }

    this.append({
      role: 'system',
      content: '原生摘要',
      meta: { isSummary: true },
    })

    this.getSession(id).activeTokens = 8

    this.save()

    return true
  }

  /** 模拟取消请求。 */
  interruptActiveSession() {}

  /** 测试引擎没有外部资源。 */
  dispose() {}
}

/** 返回隔离的测试模型工厂。 */
function createOpenAIClientFactory() {
  return () => ({})
}

/** 测试中不初始化外部服务。 */
function resolveCurrentSettings() {
  return { mcpServers: {} }
}

/** 测试中不修改系统 Shell。 */
function setShellIfWindows() {}

export {
  SessionManager,
  createOpenAIClientFactory,
  resolveCurrentSettings,
  setShellIfWindows,
}
