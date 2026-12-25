import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PassThrough } from 'node:stream'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import type { CodexModelList } from '../src/codex/types'
import { JsonLineBuffer } from '../src/codex/JsonLineBuffer'

const sol = {
  model: 'gpt-6.1-sol',
  displayName: 'GPT-6.1 Sol',
  isDefault: true,
  defaultReasoningEffort: 'medium',
  supportedReasoningEfforts: [{ reasoningEffort: 'medium' }],
  serviceTiers: [{ id: 'priority', name: 'Fast' }],
}

test('独立 Key 接入只提供已配置的 Codex 模型，提交保留服务商模型名称', async (context) => {
  const previous = process.env.CODER_API_MODEL

  process.env.CODER_API_MODEL = 'gpt-vendor-custom'

  context.after(() => {
    if (previous === undefined) {
      delete process.env.CODER_API_MODEL
    } else {
      process.env.CODER_API_MODEL = previous
    }
  })
  const rpc = new CodexRpcClient()

  context.mock.method(
    rpc,
    'request',
    async (method: string, params: Record<string, unknown>) => {
      if (method === 'model/list') {
        return { data: [sol], nextCursor: null }
      }

      assert.equal(method, 'turn/start')

      assert.equal(params.model, 'gpt-vendor-custom')

      return { turn: { id: 'fixture-turn', status: 'inProgress', items: [] } }
    },
  )
  const adapter = new CodexAdapter(rpc)
  const models = await adapter.listModels()

  assert.deepEqual(models, [
    {
      id: 'gpt-vendor-custom',
      name: 'gpt-vendor-custom',
      isDefault: true,
      efforts: [],
      defaultEffort: '',
    },
  ])

  await adapter.startTurn('fixture-thread', 'test', 'gpt-vendor-custom', '')
})

test('M4 的 Responses 兼容会话保留模型名称和最高档位', async (context) => {
  const previous = process.env.CODER_API_MODEL
  const id = 'MiniMaxAI/MiniMax-M4'

  process.env.CODER_API_MODEL = id

  context.after(() => {
    if (previous === undefined) {
      delete process.env.CODER_API_MODEL
    } else {
      process.env.CODER_API_MODEL = previous
    }
  })
  const rpc = new CodexRpcClient()

  context.mock.method(rpc,'request', async (method: string, params: Record<string, unknown>) => {
    if (method === 'model/list') {
      return { data: [sol], nextCursor: null }
    }

    assert.equal(method, 'turn/start')

    assert.equal(params.model, id)

    assert.equal(params.effort, 'max')

    return { turn: { id: 'fixture-turn', status: 'inProgress', items: [] } }
  })
  const adapter = new CodexAdapter(rpc)
  const [model] = await adapter.listModels()

  assert.deepEqual(model.efforts, ['low','medium','high','xhigh','max'])

  await adapter.startTurn('fixture-thread', 'test', id, 'max')
})

test('模型完整分页合并去重、目录并发只查询一次，Fast 实际使用 priority，关闭恢复 default', async (context) => {
  const rpc = new CodexRpcClient()
  const requests: { method: string; params: Record<string, unknown> }[] = []

  context.mock.method(
    rpc,
    'request',
    async (method: string, params: Record<string, unknown>) => {
      requests.push({ method, params })

      if (method === 'model/list') {
        return params.cursor
          ? {
              data: [sol, { ...sol, model: 'limited', serviceTiers: [] }],
              nextCursor: null,
            }
          : {
              data: [sol, { ...sol, model: 'hidden', hidden: true }],
              nextCursor: 'page2',
            }
      }

      return { turn: { id: 'turn', status: 'inProgress', items: [] } }
    },
  )
  const adapter = new CodexAdapter(rpc)
  const first = adapter.listModels()

  assert.equal(first, adapter.listModels())

  const models = await first

  assert.deepEqual(
    models.map((item) => item.id),
    ['gpt-6.1-sol', 'limited'],
  )

  assert.equal(models[0].fastServiceTier, 'priority')

  await adapter.startTurn('thread', '任务', sol.model, 'medium', [], [], true)

  await adapter.startTurn('thread', '任务', sol.model, 'medium', [], [], false)

  await adapter.startTurn('thread', '兼容旧客户端')
  const turns = requests.filter((item) => item.method === 'turn/start')

  assert.equal(turns[0].params.serviceTierForTurn, 'priority')

  assert.equal(turns[1].params.serviceTierForTurn, 'default')

  assert.equal('serviceTierForTurn' in turns[2].params, false)

  assert.equal(
    requests.filter((item) => item.method === 'model/list').length,
    2,
  )

  await assert.rejects(
    adapter.startTurn('thread', '任务', 'limited', 'medium', [], [], true),
    new RegExp('不支持 Fast'),
  )
})

test('重复模型分页游标终止查询，失败请求可重新读取，不留下永久挂起缓存', async (context) => {
  const rpc = new CodexRpcClient()
  let broken = true
  const call = context.mock.method(
    rpc,
    'request',
    async (): Promise<CodexModelList> => ({
      data: [sol],
      nextCursor: broken ? 'repeat' : null,
    }),
  )
  const adapter = new CodexAdapter(rpc)

  await assert.rejects(adapter.listModels(), new RegExp('游标重复'))

  assert.equal(call.mock.callCount(), 2)

  broken = false

  assert.equal((await adapter.listModels()).length, 1)
})

test('JSON 行缓冲处理跨块中文、空行及批量行，长行只在完成时拼接并限制异常内存', () => {
  const received: string[] = []
  const buffer = new JsonLineBuffer((line) => {
    received.push(line)
  }, 20)

  buffer.push('{"text":"中')

  buffer.push('文"}\r\n\n{"ok":')

  assert.deepEqual(received, ['{"text":"中文"}\r'])

  buffer.push('true}\n')

  assert.equal(received[1], '{"ok":true}')

  assert.throws(() => buffer.push('x'.repeat(21)), new RegExp('缓冲上限'))
  const big = new JsonLineBuffer((line) => {
    assert.equal(line.length, 1_000_000)
  })

  for (let index = 0; index < 1000; index++) {
    big.push('x'.repeat(1000))
  }

  big.push('\n')
})

test('跨块超限响应只拒绝对应 RPC，同一进程的其他请求继续完成', async () => {
  const rpc = new CodexRpcClient()
  const input = new PassThrough()

  rpc.attachInput(input)
  const buffer = new JsonLineBuffer(
    (line) => rpc.handleLine(line),
    128,
    (head, tail) => rpc.rejectOversized(head, tail),
  )
  const oversized = assert.rejects(rpc.request('thread/read'), {
    name: 'CodexResponseTooLarge',
  })
  const other = rpc.request('thread/list')

  buffer.push('{"result":{"text":"')

  buffer.push('x'.repeat(512))

  buffer.push('"},"id":1}\n{"id":2,"result":{"ok":true}}\n')

  await oversized

  assert.deepEqual(await other, { ok: true })

  input.destroy()
})

test('长会话优先缩小页大小，单轮仍超限时保留游标并返回摘要', async () => {
  const calls: { limit: number; itemsView: string }[] = []
  const rpc = new CodexRpcClient()

  rpc.notify = () => {}

  rpc.request = async <T>(method: string, parameters?: unknown) => {
    if (method === 'initialize') {
      return {} as T
    }

    if (method === 'thread/read') {
      assert.deepEqual(parameters, {
        threadId: 'thread-1',
        includeTurns: false,
      })

      return { thread: { id: 'thread-1', cwd: 'project' } } as T
    }

    assert.equal(method, 'thread/turns/list')
    const { limit, itemsView } = parameters as {
      limit: number
      itemsView: string
    }

    calls.push({ limit, itemsView })

    if (itemsView === 'full') {
      const error = new Error('response too large')

      error.name = 'CodexResponseTooLarge'

      throw error
    }

    return {
      data: [{ id: 'turn-1', status: 'completed' }],
      nextCursor: 'previous',
    } as T
  }
  const adapter = new CodexAdapter(rpc)

  await adapter.initialize()
  const response = await adapter.readThread('thread-1', false, 80)

  assert.deepEqual(
    calls.map(({ limit }) => limit),
    [12, 6, 3, 1, 1],
  )

  assert.equal(calls.at(-1)?.itemsView, 'summary')

  assert.equal(response.historyCursor, 'previous')

  assert.equal(response.historyReduced, true)

  assert.equal(response.thread.turns?.[0].id, 'turn-1')
})

test('生成图片的字节不占会话正文分页的预算', async () => {
  const rpc = new CodexRpcClient()
  const item = {
    id: 'generated',
    type: 'imageGeneration',
    status: 'completed',
    result: 'A'.repeat(5 * 1024 * 1024),
  }

  rpc.notify = () => {}

  rpc.request = async <T>(method: string, parameters?: unknown) => {
    if (method === 'initialize') {
      return {} as T
    }

    if (method === 'thread/read') {
      return { thread: { id: 'thread-1', cwd: 'project' } } as T
    }

    assert.equal(method, 'thread/turns/list')

    assert.equal((parameters as { itemsView: string }).itemsView, 'full')

    return {
      data: [{ id: 'turn-1', status: 'completed', items: [item] }],
      nextCursor: null,
    } as T
  }
  const adapter = new CodexAdapter(rpc)

  await adapter.initialize()
  const response = await adapter.readThread('thread-1', false, 1)

  assert.equal(response.historyReduced, false)

  assert.equal(response.thread.turns?.[0].items?.[0], item)
})
