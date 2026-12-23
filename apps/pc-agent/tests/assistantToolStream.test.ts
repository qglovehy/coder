import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { ApiConnectionStore } from '../src/api/ApiConnectionStore'
import { toolBuildExample } from '../src/services/AssistantWorkflow'
import { KnowledgeModels } from '../src/services/KnowledgeModels'
import { PersonalAssistant } from '../src/services/PersonalAssistant'

/** 用本地 HTTP 服务模拟模型，保留小R的真实请求、解析和进度保存流程。
 * @param t 当前测试。
 * @param names 要创建的工具名称。
 * @param generate 按请求次序返回工具定义或错误。
 */
async function start(
  t: TestContext,
  names: string[],
  generate: (res: ServerResponse, name: string, attempt: number) => void,
) {
  const root = mkdtempSync(join(tmpdir(), 'assistant-stream-'))
  const requests: { name?: string; stream?: boolean; input: string }[] = []
  const actions: string[] = []
  const server = createServer(async (req, res) => {
    let raw = ''

    for await (const chunk of req) {
      raw += chunk
    }
    const { messages, stream } = JSON.parse(raw)
    const input = messages[1].content
    const { name } = JSON.parse(input)

    requests.push({ name, stream, input })

    if (!name) {
      const buildTools = names.map((name) => ({
        name,
        requirements: name,
        run: { text: '甲\n乙' },
      }))

      res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ buildTools }) } }],
        }),
      )

      return
    }

    generate(res, name, requests.filter((item) => item.name === name).length)
  })

  server.listen(0, '127.0.0.1')

  await once(server, 'listening')
  const store = new ApiConnectionStore(join(root, 'connections.json'))

  store.save({
    name: '测试',
    type: 'deepseek',
    model: 'test-model',
    apiKey: 'test-key',
    revision: 0,
    baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
  })
  const models = new KnowledgeModels(store)
  const changes = new EventEmitter()
  const completed = once(changes, 'completed')
  const agent = new PersonalAssistant(
    join(root, 'state.json'),
    models,
    () => {
      if (agent.state().turns[0]?.completedAt) {
        changes.emit('completed')
      }
    },
    {
      request: async <T>(action: string, payload?: unknown) => {
        if (action === 'assistant.catalog') {
          return [] as T
        }

        if (action === 'assistant.toolCatalog') {
          return { tools: [], sources: [] } as T
        }

        if (action === 'assistant.createTool') {
          const { definition } = payload as typeof toolBuildExample

          actions.push('create ' + definition.name)

          return {
            ...definition,
            created: true,
            status: 'ready',
            pluginId: definition.name,
            version: '1.0.0',
            input: 'text',
          } as T
        }

        if (action === 'assistant.runTool') {
          actions.push('run')

          return { text: '甲\n乙' } as T
        }
        throw new Error(action)
      },
    },
  )

  t.after(() => {
    agent.close()

    server.close()

    server.closeAllConnections()

    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })

  agent.apply({
    kind: 'send',
    requestId: randomUUID(),
    revision: 0,
    session: randomUUID(),
    fallback: { id: models.list(true)[0].id, effort: '' },
    text: '创建工具并运行 ' + names.join('、') + '，输入为甲\n乙',
  })

  await completed

  return { requests, actions, jobs: agent.state().turns[0].toolCreations }
}

/** 返回分段的工具代码，模拟思考、心跳和中途断开。
 * @param res 模型响应。
 * @param name 工具名称。
 * @param finish 是否发送结束标记。
 */
function streamTool(res: ServerResponse, name: string, finish = true) {
  const content = JSON.stringify({
    ...toolBuildExample,
    definition: { ...toolBuildExample.definition, name },
  })
  const frame = (delta: object, finish_reason: string | null = null) =>
    'data: ' +
    JSON.stringify({ choices: [{ delta, finish_reason }] }) +
    '\r\n\r\n'

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')

  res.write(': ping\r\n\r\n' + frame({ reasoning_content: '仅供推理' }))

  res.write(frame({ content: content.slice(0, 30) }))

  res.write(frame({ content: content.slice(30) }))

  res.end(finish ? frame({}, 'stop') + 'data: [DONE]\n\n' : '')
}

test(
  '生成中遇到 524 或断流只重试当前工具，已执行的工具不会重复运行',
  { timeout: 12000 },
  async (t) => {
    const { requests, actions, jobs } = await start(
      t,
      ['标题去重', '天气查询', '摘要'],
      (res, name, attempt) => {
        if (name === '天气查询' && attempt === 1) {
          res.writeHead(524).end()

          return
        }

        streamTool(res, name, name !== '摘要' || attempt > 1)
      },
    )

    assert.deepEqual(
      requests.map((r) => r.name),
      [undefined, '标题去重', '天气查询', '天气查询', '摘要', '摘要'],
    )

    assert.ok(
      !requests[0].stream && requests.slice(1).every((r) => r.stream === true),
    )

    assert.equal(requests[2].input, requests[3].input)

    assert.deepEqual(actions, [
      'create 标题去重',
      'run',
      'create 天气查询',
      'run',
      'create 摘要',
      'run',
    ])

    assert.deepEqual(
      jobs?.map((job) => job.execution?.status),
      ['completed', 'completed', 'completed'],
    )
  },
)

test(
  '连续超时只重试一次，鉴权失败和截断不重试，未完成代码不会安装',
  { timeout: 10000 },
  async (t) => {
    const { requests, actions, jobs } = await start(
      t,
      ['超时', '无权限', '截断'],
      (res, name) => {
        if (name === '截断') {
          res.setHeader('Content-Type', 'text/event-stream')

          res.end(
            'data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"length"}]}\n\n',
          )

          return
        }

        res.writeHead(name === '超时' ? 524 : 401).end('private')
      },
    )

    assert.deepEqual(
      requests.map((r) => r.name),
      [undefined, '超时', '超时', '无权限', '截断'],
    )

    assert.deepEqual(actions, [])

    assert.match(jobs?.[0].error || '', new RegExp('524.*已自动重试一次'))

    assert.match(jobs?.[1].error || '', new RegExp('401'))

    assert.equal(jobs?.[2].errorCode, 'model-output-limit')

    assert.ok(!JSON.stringify(jobs).includes('private'))
  },
)

test(
  '兼容直接返回 JSON 的服务，流内报错或连续断流时丢弃不完整结果',
  { timeout: 10000 },
  async (t) => {
    const { requests, actions, jobs } = await start(
      t,
      ['标题去重', '报错', '中断'],
      (res, name) => {
        if (name === '标题去重') {
          res.setHeader('Content-Type', 'application/json')

          res.end(
            JSON.stringify({
              choices: [
                { message: { content: JSON.stringify(toolBuildExample) } },
              ],
            }),
          )

          return
        }

        if (name === '报错') {
          res.setHeader('Content-Type', 'text/event-stream')

          res.end('data: {"error":{"message":"private"}}\n\n')

          return
        }

        streamTool(res, name, false)
      },
    )

    assert.deepEqual(
      requests.map((r) => r.name),
      [undefined, '标题去重', '报错', '中断', '中断'],
    )

    assert.deepEqual(actions, ['create 标题去重', 'run'])

    assert.deepEqual(
      jobs?.map((job) => job.status),
      ['created', 'failed', 'failed'],
    )

    assert.ok(!JSON.stringify(jobs).includes('private'))
  },
)
