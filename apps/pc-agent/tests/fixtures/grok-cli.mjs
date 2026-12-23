// 协议依据 xai-org/grok-build 2bdd1d6 的 ACP、session_config 和 ask_user_question 类型。
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

let authenticated = false
let statusLine = false
let session
let pending
const folder = process.env.GROK_TEST_STORE
const effortOptions = (model) =>
  model === 'grok-fast' ? ['low', 'high'] : ['low', 'high', 'xhigh']

/** 读取隔离测试目录，模拟 CLI 获取新模型和查询失败。 */
function modelCatalog() {
  return process.env.GROK_TEST_MODELS
    ? JSON.parse(readFileSync(process.env.GROK_TEST_MODELS, 'utf8'))
    : { models: ['grok-main', 'grok-fast'] }
}

/** 输出官方 JSON-RPC 行。
 * @param value 协议响应或通知。
 */
function send(value) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
}

/** 返回官方模型与推理档位配置形状。 */
function metadata() {
  const models = session.models || ['grok-main', 'grok-fast']

  return {
    models: {
      currentModelId: session.model,
      availableModels: models.map((modelId) => ({ modelId, name: modelId })),
    },
    configOptions: [
      {
        id: 'model',
        category: 'model',
        type: 'select',
        currentValue: session.model,
        options: models.map((value) => ({
          value,
          name: value,
        })),
      },
      {
        id: 'reasoning_effort',
        category: 'thought_level',
        type: 'select',
        currentValue: session.effort,
        options: effortOptions(session.model).map((value) => ({
          value,
          name: value,
        })),
      },
    ],
  }
}

/** 持久化原生夹具会话，进程退出后仍可恢复上下文。 */
function save() {
  writeFileSync(join(folder, session.id + '.json'), JSON.stringify(session))
}

/** 发送带会话标识的内容通知。
 * @param text 当前模型输出。
 * @param totalTokens 当前上下文占用。
 */
function message(text, totalTokens = session.history.length * 100) {
  send({
    method: 'session/update',
    params: {
      sessionId: session.id,
      _meta: { totalTokens },
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
      },
    },
  })
}

/** 发送官方扩展通知。
 * @param update 状态或自动压缩数据。
 */
function contextUpdate(update) {
  send({
    method: '_x.ai/session/update',
    params: { sessionId: session.id, update },
  })
}

/** 仅在客户端声明状态栏能力后推送窗口快照。 */
function status() {
  if (statusLine && !process.env.GROK_TEST_NO_STATUS) {
    contextUpdate({
      sessionUpdate: 'session_status',
      context_window: {
        context_tokens: session.history.length * 100,
        context_window_size: session.model === 'grok-fast' ? 128000 : 256000,
      },
    })
  }
}

/** 完成一轮并提交原生上下文。
 * @param text 模型文本。
 */
function finish(text) {
  message(text)

  save()

  send({
    id: pending,
    result: {
      stopReason: 'end_turn',
      _meta: { totalTokens: session.history.length * 100 },
    },
  })

  pending = undefined
}

mkdirSync(folder, { recursive: true })

appendFileSync(
  process.env.GROK_TEST_LOG,
  JSON.stringify({ launchArgs: process.argv.slice(2) }) + '\n',
)

createInterface({ input: process.stdin }).on('line', (line) => {
  const frame = JSON.parse(line)

  appendFileSync(process.env.GROK_TEST_LOG, JSON.stringify(frame) + '\n')
  const params = frame.params || {}

  if (frame.method === 'initialize') {
    statusLine = params.clientCapabilities?._meta?.['x.ai/statusLine'] === true

    send({
      id: frame.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: process.env.GROK_TEST_NO_LOAD !== '1',
          promptCapabilities: { image: true },
        },
        authMethods: process.env.GROK_TEST_NO_AUTH
          ? [{ id: 'grok.com' }]
          : [
              {
                id: process.env.GROK_TEST_API ? 'xai.api_key' : 'cached_token',
              },
            ],
      },
    })
  } else if (frame.method === 'authenticate') {
    authenticated =
      params._meta?.headless === true &&
      params.methodId ===
        (process.env.GROK_TEST_API ? 'xai.api_key' : 'cached_token')

    send(
      authenticated
        ? { id: frame.id, result: {} }
        : {
            id: frame.id,
            error: {
              code: -32000,
              message: 'headless authentication required',
            },
          },
    )
  } else if (!authenticated) {
    send({
      id: frame.id,
      error: { code: -32000, message: 'authentication required' },
    })
  } else if (frame.method === '_x.ai/billing') {
    send(
      process.env.GROK_TEST_NO_BILLING
        ? { id: frame.id, error: { code: -32601, message: 'Method not found' } }
        : {
            id: frame.id,
            result: {
              subscription_tier: 'SuperGrok',
              config: {
                creditUsagePercent: 23.5,
                currentPeriod: {
                  type: 'USAGE_PERIOD_TYPE_WEEKLY',
                  end: '2026-11-10T00:00:00Z',
                },
              },
            },
          },
    )
  } else if (
    frame.method === 'session/new' ||
    frame.method === 'session/load'
  ) {
    if (params._meta?.yoloMode !== false || params._meta?.autoMode !== false) {
      send({
        id: frame.id,
        error: { code: -32602, message: 'permission metadata missing' },
      })

      return
    }

    if (frame.method === 'session/load') {
      try {
        session = JSON.parse(
          readFileSync(join(folder, params.sessionId + '.json'), 'utf8'),
        )

        if (session.cwd !== params.cwd) {
          throw new Error('cwd mismatch')
        }
      } catch {
        send({
          id: frame.id,
          error: { code: -32000, message: 'Native Grok session not found' },
        })

        return
      }

      if (!params._meta?.noReplay) {
        message('replayed old history')
      }
    } else {
      session = {
        id: randomUUID(),
        cwd: params.cwd,
        model: 'grok-main',
        effort: 'high',
        history: [],
        models: modelCatalog().models,
      }

      save()
    }

    send({
      id: frame.id,
      result: {
        ...(frame.method === 'session/new' ? { sessionId: session.id } : {}),
        ...metadata(),
      },
    })

    status()

    send({
      method: 'session/update',
      params: {
        sessionId: session.id,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [
            { name: 'review', description: 'Review code' },
            { name: 'compact', description: 'Compact context' },
          ],
        },
      },
    })
  } else if (frame.method === 'session/set_config_option') {
    if (params.configId === 'model' && modelCatalog().fail === params.value) {
      send({
        id: frame.id,
        error: {
          code: -32000,
          message: 'Model catalog temporarily unavailable',
        },
      })

      return
    }

    if (params.configId === 'model') {
      session.model = params.value

      session.effort = 'high'
    } else if (
      params.configId === 'reasoning_effort' &&
      effortOptions(session.model).includes(params.value)
    ) {
      session.effort = params.value
    } else {
      send({
        id: frame.id,
        error: { code: -32602, message: 'unsupported config value' },
      })

      return
    }

    save()

    send({ id: frame.id, result: { configOptions: metadata().configOptions } })

    status()
  } else if (frame.method === 'session/prompt') {
    pending = frame.id
    const text = params.prompt
      .filter(
        (part) =>
          part.type === 'text' &&
          !part.text.startsWith('当前任务的偏好与可用能力：'),
      )
      .map((part) => part.text)
      .join('\n')

    session.history.push(text)

    save()

    if (text === 'wait') {
      return
    }

    if (text === 'stream-context') {
      message('first step', 12500)

      message('second step', 30000)

      message('same usage', 30000)

      return
    }

    if (text === 'compact-context') {
      contextUpdate({
        sessionUpdate: 'auto_compact_started',
        tokens_used: 206508,
        context_window: 256000,
        percentage: 81,
      })

      contextUpdate({
        sessionUpdate: 'auto_compact_completed',
        tokens_before: 206508,
        tokens_after: 19257,
      })

      return
    }

    if (text === 'crash') {
      process.exit(3)
    }

    if (text === 'question' || text === 'foreign-question') {
      send({
        id: 'grok-question',
        method: 'x.ai/ask_user_question',
        params: {
          sessionId: text === 'question' ? session.id : 'foreign-session',
          toolCallId: 'ask-tool',
          mode: 'default',
          questions: [
            {
              question: 'Select database?',
              options: [
                { label: 'SQLite', description: 'Local', preview: 'local.db' },
                { label: 'Postgres', description: 'Server' },
              ],
              multiSelect: false,
            },
          ],
        },
      })

      return
    }

    if (text === 'permission') {
      send({
        id: 'grok-permission',
        method: 'session/request_permission',
        params: {
          sessionId: session.id,
          toolCall: { toolCallId: 'tool', title: 'Run tests', kind: 'execute' },
          options: [
            { optionId: 'yes', kind: 'allow_once', name: 'Allow' },
            { optionId: 'no', kind: 'reject_once', name: 'Reject' },
          ],
        },
      })

      return
    }

    finish(text === 'recall' ? session.history.join('|') : 'Grok: ' + text)
  } else if (frame.method === 'session/cancel') {
    if (pending !== undefined) {
      send({ id: pending, result: { stopReason: 'cancelled' } })

      pending = undefined
    }
  } else if (frame.id === 'grok-question' || frame.id === 'grok-permission') {
    if (pending !== undefined) {
      finish(JSON.stringify(frame.result))
    }
  } else {
    send({ id: frame.id, error: { code: -32601, message: 'Method not found' } })
  }
})
