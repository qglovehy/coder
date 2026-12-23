import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { KnowledgeModels } from '../src/services/KnowledgeModels'
import { ApiConnectionStore } from '../src/api/ApiConnectionStore'
import { randomUUID } from 'node:crypto'
import { setImmediate as settle } from 'node:timers/promises'
import { PersonalAssistant } from '../src/services/PersonalAssistant'
import type { StoredAttachment } from '../src/services/AttachmentStore'
import type { AssistantOperation } from '@coder/protocol/assistant'

/** 隔离测试数据并记录模型调用。
 * @param t 当前用例。
 * @param knowledge 测试用的知识库服务。
 * @param contextWindow 测试模型声明的上下文窗口。
 */
function fixture(
  t: import('node:test').TestContext,
  knowledge?: ConstructorParameters<typeof PersonalAssistant>[5],
  contextWindow?: number,
) {
  const root = mkdtempSync(join(tmpdir(), 'assistant-'))
  const calls: string[] = []
  const requests: string[] = []
  const instructions: string[] = []
  const signals: (AbortSignal | undefined)[] = []
  let output = Promise.resolve('{"answer":"收到"}')
  /** 从同一目录启动助手服务。 */
  function start() {
    return new PersonalAssistant(
      join(root, 'state.json'),
      {
        list: () =>
          ['A', 'B'].map((id) => ({ id, label: id, efforts: ['low'] })),
        contextWindow: () => contextWindow,
        complete: async (id, _instruction, input, _effort, signal) => {
          instructions.push(_instruction)

          calls.push(id)

          requests.push(input)

          signals.push(signal)

          return _instruction.startsWith('将此前摘要')
            ? '保留最初目标和最近决定'
            : output
        },
      },
      () => {},
      undefined,
      undefined,
      knowledge,
    )
  }
  let service = start()

  t.after(() => {
    service.close()

    rmSync(root, { recursive: true, force: true })
  })

  return {
    path: join(root, 'state.json'),
    calls,
    requests,
    instructions,
    signals,
    output: (value: Promise<string>) => (output = value),
    restart: () => {
      service.close()

      service = start()
    },
    current: () => service,
    run: (input: AssistantOperation) =>
      service.apply({
        ...input,
        revision: service.state().revision,
        requestId: randomUUID(),
      }),
    runWithFiles: (input: AssistantOperation, files: StoredAttachment[]) =>
      service.apply(
        {
          ...input,
          revision: service.state().revision,
          requestId: randomUUID(),
        },
        undefined,
        undefined,
        undefined,
        files,
      ),
  }
}
const send = {
  kind: 'send',
  text: '你好',
  session: 'session-1',
  fallback: { id: 'A', effort: 'low' },
} as const

test('小R停止仅中断当前会话的思考，迟到回复不会覆盖停止状态', async (t) => {
  const f = fixture(t)
  const firstReply = Promise.withResolvers<string>()
  const secondReply = Promise.withResolvers<string>()

  f.output(firstReply.promise)
  const first = f.run(send).turns[0]

  await settle()

  f.output(secondReply.promise)
  const second = f.run({ ...send, session: 'session-2' }).turns[1]

  await settle()

  assert.throws(
    () => f.run({ kind: 'stop', session: second.session, target: first.id }),
    new RegExp('无法停止'),
  )

  const request = {
    kind: 'stop',
    session: first.session,
    target: first.id,
    requestId: randomUUID(),
    revision: f.current().state().revision,
  } as const
  const stopped = f.current().apply(request)

  assert.equal(f.signals[0]?.aborted, true)

  assert.equal(f.signals[1]?.aborted, false)

  assert.equal(stopped.turns[0].reply, '已停止')

  assert.equal(stopped.lastCompletion, undefined)

  assert.equal(f.current().state(first.session).guidingTurnId, undefined)

  assert.equal(f.current().apply(request).revision, stopped.revision)

  f.output(Promise.resolve('{"answer":"新消息已回复"}'))

  f.run({ ...send, text: '停止后继续发消息' })

  firstReply.resolve('{"answer":"不再展示的回复"}')

  secondReply.resolve('{"answer":"另一个会话完成"}')

  await settle()

  assert.equal(f.current().state(first.session).turns[0].reply, '已停止')

  assert.equal(f.current().state(first.session).turns[1].reply, '新消息已回复')

  assert.equal(f.current().state(second.session).turns[0].reply, '另一个会话完成')
})

test('小R可以在第二个会话发送新任务，两段会话各自保持状态和回执', async (t) => {
  const f = fixture(t)
  const firstReply = Promise.withResolvers<string>()

  f.output(firstReply.promise)
  const first = f.run({ ...send, text: '原任务' }).turns[0]

  await settle()

  assert.throws(() => f.run(send), new RegExp('正在回复'))
  const secondReply = Promise.withResolvers<string>()
  const secondSession = 'session-2'

  f.output(secondReply.promise)
  const second = f.run({ ...send, session: secondSession, text: '新任务' })
    .turns[1]

  await settle()

  assert.equal(f.current().state(first.session).guidingTurnId, first.id)

  assert.equal(f.current().state(secondSession).guidingTurnId, second.id)

  assert.deepEqual(
    f
      .current()
      .state(secondSession)
      .activeSessions?.map(({ id }) => id),
    [secondSession, first.session],
  )

  assert.equal(f.current().state('another-view').lastCompletion, undefined)

  secondReply.resolve('{"answer":"新任务已回复"}')

  await settle()

  assert.equal(f.current().state(first.session).turns[0].reply, undefined)

  assert.equal(f.current().state(secondSession).turns[0].reply, '新任务已回复')

  assert.equal(f.current().state(secondSession).guidingTurnId, undefined)

  const secondCompletion = f.current().state('another-view').lastCompletion

  assert.equal(secondCompletion?.session, secondSession)

  firstReply.resolve('{"answer":"原任务已回复"}')

  await settle()

  assert.equal(f.current().state(first.session).turns[0].reply, '原任务已回复')

  assert.equal(f.current().state(secondSession).turns[0].reply, '新任务已回复')

  const firstCompletion = f.current().state('another-view').lastCompletion

  assert.equal(firstCompletion?.session, first.session)

  assert.ok(firstCompletion!.revision > secondCompletion!.revision)

  const failedReply = Promise.withResolvers<string>()

  f.output(failedReply.promise)

  f.run({ ...send, text: '继续前一项任务' })

  assert.equal(f.current().state('another-view').lastCompletion, undefined)

  await settle()

  failedReply.reject(new Error('模型不可用'))

  await settle()

  assert.ok(f.current().state(first.session).turns.at(-1)?.error)

  assert.equal(f.current().state('another-view').lastCompletion, undefined)
})

test('小R在模型未报告上下文窗口时使用 256k', async (t) => {
  const f = fixture(t)

  f.run(send)

  await settle()

  assert.equal(
    f.current().state().contexts?.[send.session].contextWindow,
    256_000,
  )
})

test('小R引导只替换正在思考的回复，模型窗口不足时先整理原会话历史', async (t) => {
  const f = fixture(t, undefined, 4096)
  let firstReply!: (value: string) => void

  f.output(
    new Promise((resolve) => {
      firstReply = resolve
    }),
  )
  const first = f.run({ ...send, text: '前文'.repeat(850) }).turns[0]

  await settle()

  let nextReply!: (value: string) => void

  f.output(
    new Promise((resolve) => {
      nextReply = resolve
    }),
  )

  f.run({
    kind: 'steer',
    session: send.session,
    target: first.id,
    text: '补充要求',
  })

  firstReply('{"answer":"旧回复"}')

  nextReply(JSON.stringify({ answer: '详细回复'.repeat(500) }))

  await settle()

  assert.deepEqual(JSON.parse(f.requests.at(-1)!).guidance, ['补充要求'])

  assert.equal(f.current().state().turns[0].reply, '详细回复'.repeat(500))

  f.output(Promise.resolve('{"answer":"收到"}'))

  f.run({ ...send, text: '请继续' })

  await settle()

  const request = JSON.parse(f.requests.at(-1)!)

  assert.equal(request.historySummary, '保留最初目标和最近决定')

  assert.equal(f.current().state().contexts?.[send.session].contextWindow, 4096)

  assert.equal(f.current().state().turns[1].compacted, true)

  assert.equal(f.current().state().turns[0].text, first.text)
})

test('小R记住每个会话的知识库开关，检索失败仍可回复，关闭后不再检索', async (t) => {
  const histories: string[][] = []
  const f = fixture(t, {
    conversationScope: () => 'all',
    /** 模拟读取会话关联的知识上下文。
     * @param _text 用于检索的提问。
     * @param scope 允许检索的资料范围。
     * @param _report 检索进度回调。
     * @param _offset 引用编号偏移量。
     * @param history 提供给检索的会话历史。
     */
    async conversationContext(_text, scope, _report, _offset, history) {
      assert.equal(scope, 'all')

      histories.push([...(history ?? [])])
      throw new Error('检索失败')
    },
  })

  f.run({ ...send, session: 'session-2', text: '其他会话' })

  await settle()

  f.run({ ...send, text: '第一问' })

  await settle()

  f.run({ kind: 'knowledge', session: send.session, enabled: true })

  f.restart()

  assert.deepEqual(f.current().state().knowledgeSessions, [send.session])

  f.run({ ...send, knowledgeEnabled: true })

  await settle()
  const last = f.current().state().turns.at(-1)

  assert.equal(last?.knowledge?.stage, 'failed')

  assert.equal(last?.reply, '收到')

  assert.equal(JSON.parse(f.requests.at(-1)!).knowledgeContext, undefined)

  f.run({ kind: 'knowledge', session: send.session, enabled: false })

  f.run(send)

  await settle()

  assert.deepEqual(histories, [['第一问']])

  assert.deepEqual(f.current().state().knowledgeSessions, [])
})

test('向量模型不可用时不保存消息或启用知识库', (t) => {
  const f = fixture(t, {
    /** 模拟获取会话的资料范围。 */
    conversationScope() {
      throw new Error('请先安装向量检索模型')
    },
    /** 模拟读取会话关联的知识上下文。 */
    async conversationContext() {
      return undefined
    },
  })

  assert.throws(
    () => f.run({ ...send, knowledgeEnabled: true }),
    new RegExp('向量检索模型'),
  )

  assert.deepEqual(f.current().state().turns, [])

  assert.deepEqual(f.current().state().knowledgeSessions, [])
})

test('助手名称与模型一起保存，旧记录可读取，重启后保留并可清空', async (t) => {
  const f = fixture(t)
  const model = { id: 'A', effort: 'low' }

  assert.equal(f.current().state().displayName, undefined)

  assert.equal(
    f.run({ kind: 'model', model, displayName: '  星星助手  ' }).displayName,
    '星星助手',
  )

  assert.throws(
    () => f.run({ kind: 'model', model, displayName: '一行\n另一行' }),
    new RegExp('助手名称'),
  )

  assert.throws(
    () => f.run({ kind: 'model', model, displayName: '超'.repeat(25) }),
    new RegExp('助手名称'),
  )

  f.restart()

  assert.equal(f.current().state().displayName, '星星助手')

  assert.equal(f.run({ kind: 'model', model }).displayName, '星星助手')

  f.run(send)

  await settle()

  assert.equal(JSON.parse(f.requests[0]).assistantName, '星星助手')

  assert.equal(
    f.run({ kind: 'model', model, displayName: '' }).displayName,
    undefined,
  )
})

test('小R头像只接受已上传的图片，并在电脑端重启后保留', (t) => {
  const f = fixture(t)
  const id = randomUUID()
  const bytes = Buffer.from('GIF89a')
  const path = f.path + '.gif'

  writeFileSync(path, bytes)

  const image: StoredAttachment = {
    id,
    name: '小R头像.gif',
    size: bytes.length,
    mime: 'image/gif',
    kind: 'image',
    projectId: 'assistant',
    path,
  }

  assert.deepEqual(
    f.runWithFiles(
      { kind: 'model', model: { id: '', effort: '' }, avatarAttachmentId: id },
      [image],
    ).avatar,
    {
      id,
      name: image.name,
      size: image.size,
      mime: image.mime,
      kind: image.kind,
    },
  )

  f.restart()

  assert.equal(f.current().state().avatar?.id, id)

  assert.throws(
    () =>
      f.runWithFiles(
        {
          kind: 'model',
          model: { id: '', effort: '' },
          avatarAttachmentId: randomUUID(),
        },
        [{ ...image, mime: 'image/svg+xml', kind: 'file' }],
      ),
    new RegExp('头像格式不支持'),
  )
})

test('在途请求锁定模型，切换后重启仍用指定连接，失效配置不能覆盖', async (t) => {
  const f = fixture(t)
  let finish!: (value: string) => void

  f.output(new Promise((resolve) => (finish = resolve)))

  writeFileSync(
    f.path,
    JSON.stringify({
      ...f.current().state(),
      receipts: [],
      memory: '简短回答',
    }),
  )

  f.restart()

  assert.ok(!('memory' in f.current().state()))

  assert.ok(!('memory' in JSON.parse(readFileSync(f.path, 'utf8'))))

  f.run(send)

  assert.throws(() => f.run(send), new RegExp('回复'))

  f.run({ kind: 'model', model: { id: 'B', effort: 'low' } })

  finish('{"answer":"前一轮"}')

  await settle()

  const { startedAt, completedAt } = f.current().state().turns[0]

  assert.ok(completedAt && completedAt >= startedAt)

  f.restart()

  assert.equal(f.current().state().turns[0].completedAt, completedAt)

  assert.equal(f.current().state().turns[0].reply, '前一轮')

  assert.throws(() =>
    f.run({ kind: 'model', model: { id: 'B', effort: 'invalid' } }),
  )

  f.output(Promise.resolve('{"answer":"第二轮"}'))

  f.run(send)

  await settle()

  assert.deepEqual(f.calls, ['A', 'B'])

  assert.doesNotMatch(f.requests[0], new RegExp('简短回答|memory'))

  assert.doesNotMatch(f.requests[1], new RegExp('简短回答|前一轮'))

  assert.equal(f.current().state().turns[1].reply, '第二轮')

  assert.deepEqual(f.current().state().model, { id: 'B', effort: 'low' })

  f.run({ kind: 'model', model: { id: '', effort: '' } })

  f.restart()

  assert.deepEqual(f.current().state().model, { id: '', effort: '' })

  f.run(send)

  await settle()

  assert.deepEqual(f.calls, ['A', 'B', 'A'])
})

test('确认去重、旧修订、修改、暂停、补发、取消和重启不重复投递，零模型调用', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() })
  const f = fixture(t)
  const input = {
    kind: 'schedule',
    requestId: randomUUID(),
    revision: 0,
    reminder: { text: '吃饭', at: Date.now() + 4000 },
  } as const
  const first = f.current().apply(input)

  assert.deepEqual(f.current().apply(input), first)

  assert.throws(
    () => f.current().apply({ ...input, requestId: randomUUID() }),
    new RegExp('变化'),
  )

  assert.throws(
    () => f.current().apply({ ...input, revision: 1 }),
    new RegExp('已使用'),
  )
  const target = input.requestId

  f.run({
    kind: 'schedule',
    reminder: { text: '午饭', at: Date.now() + 9000 },
    target,
  })

  t.mock.timers.tick(5000)

  assert.equal(f.current().state().reminders[0].status, 'active')

  f.run({ kind: 'pause', target })

  t.mock.timers.tick(5000)

  assert.equal(f.current().state().reminders[0].status, 'paused')

  f.run({ kind: 'resume', target })

  f.restart()
  const delivered = f.current().state()

  assert.equal(delivered.reminders[0].status, 'done')

  f.restart()

  assert.deepEqual(delivered, f.current().state())
  const another = f.run({
    kind: 'schedule',
    reminder: { text: '取消', at: Date.now() + 1000 },
  })

  f.run({ kind: 'cancel', target: another.reminders[0].id })

  t.mock.timers.tick(10000)

  assert.equal(f.current().state().reminders[0].status, 'cancelled')

  assert.deepEqual(f.calls, [])
})

test('旧 API 设置重启后保留，小R仍使用选定 API，清除选择后解析默认 Codex', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'assistant-api-'))
  const calls: string[] = []
  const server = createServer(async (req, res) => {
    let data = ''

    for await (const chunk of req) {
      data += chunk
    }

    calls.push(JSON.parse(data).model)

    res.setHeader('Content-Type', 'application/json')

    res.end(
      JSON.stringify({
        choices: [
          { message: { content: JSON.stringify({ answer: '本机测试回复' }) } },
        ],
      }),
    )
  })

  server.listen(0, '127.0.0.1')

  await once(server, 'listening')
  const address = server.address()

  assert.ok(address && typeof address !== 'string')
  const store = new ApiConnectionStore(join(root, 'api.json'))

  store.save({
    type: 'deepseek',
    revision: 0,
    name: '本机测试',
    model: 'chosen-model',
    baseUrl: 'http://127.0.0.1:' + address.port,
    apiKey: 'fixture-only',
  })
  const models = new KnowledgeModels(store)
  const connection = store.list().connections[0].id
  const id = connection + ':chosen-model'

  assert.equal(models.list()[0].id, connection)

  assert.equal(models.list(true)[0].id, id)
  const path = join(root, 'assistant.json')
  let service = new PersonalAssistant(path, models, () => {})

  t.after(() => {
    service.close()

    server.close()

    rmSync(root, { recursive: true, force: true })
  })

  service.apply({
    kind: 'model',
    revision: 0,
    model: { id, effort: '' },
    requestId: randomUUID(),
  })

  service.close()
  let finish!: () => void
  const done = new Promise<void>((resolve) => (finish = resolve))
  const sessions: string[] = []
  const restarted = new KnowledgeModels(
    new ApiConnectionStore(join(root, 'api.json')),
    undefined,
    undefined,
    async ({ provider, model, effort }) => {
      sessions.push([provider, model, effort].join(':'))

      return JSON.stringify({ answer: '来自独立会话' })
    },
  )

  service = new PersonalAssistant(path, restarted, () => {
    if (service.state().turns[0]?.reply || service.state().turns[0]?.error) {
      finish()
    }
  })

  await restarted.refresh(async () => [
    {
      provider: 'codex',
      authentication: 'authenticated',
      models: [
        {
          id: 'available',
          name: 'available',
          isDefault: false,
          efforts: ['low'],
          defaultEffort: 'low',
        },
        {
          id: 'default',
          name: 'default',
          isDefault: true,
          efforts: ['medium'],
          defaultEffort: 'medium',
        },
      ],
    },
  ])

  service.apply({
    ...send,
    requestId: randomUUID(),
    revision: service.state().revision,
  })

  await done

  assert.deepEqual(calls, ['chosen-model'])

  assert.deepEqual(sessions, [])

  assert.equal(service.state().model.id, id)

  assert.equal(service.state().turns[0].reply, '本机测试回复')

  assert.equal(service.state().turns[0].cliWorkspace, undefined)
  const defaultModel = restarted.resolveAssistantModel({ id: '', effort: '' })

  assert.deepEqual(defaultModel, { id: 'cli:codex:default', effort: 'medium' })

  await restarted.executeAssistant(
    defaultModel.id,
    '指令',
    '内容',
    defaultModel.effort,
  )

  assert.deepEqual(sessions, ['codex:default:medium'])

  assert.equal(
    JSON.parse(await restarted.complete(id, '普通请求', '正文')).answer,
    '本机测试回复',
  )

  assert.deepEqual(calls, ['chosen-model', 'chosen-model'])
})

test('模型提议不直接生效，异常可重试，重启标记中断', async (t) => {
  const f = fixture(t)

  f.output(
    Promise.resolve(
      JSON.stringify({
        reminder: {
          text: '喝水',
          time: new Date(Date.now() + 60000).toISOString(),
        },
      }),
    ),
  )

  f.run(send)

  await settle()

  assert.equal(f.current().state().turns[0].proposal?.text, '喝水')

  assert.deepEqual(f.current().state().reminders, [])

  f.output(Promise.resolve('invalid'))

  f.run(send)

  await settle()

  assert.ok(f.current().state().turns[1].error)

  f.run(send)

  f.restart()

  assert.match(f.current().state().turns[2].error || '', new RegExp('重启'))
})

test('按本轮设置启用混排，重启可查看原文，答复内的提醒草稿不产生操作', async (t) => {
  const f = fixture(t)
  const answer = [
    '建议安排',
    '```coder-mixed-v1',
    JSON.stringify({
      type: 'reminder',
      time: '明天上午',
      text: '核对报告',
      action: 'create',
    }),
    '```',
  ].join('\n')

  f.output(Promise.resolve(JSON.stringify({ answer })))

  f.run({ ...send, presentationVersion: 1 })

  await settle()

  f.restart()
  const first = f.current().state().turns[0]

  assert.match(f.instructions[0], new RegExp('coder-mixed-v1'))

  assert.match(first.reply || '', new RegExp('核对报告'))

  assert.doesNotMatch(first.reply || '', new RegExp('coder-mixed-v1'))

  assert.deepEqual(first.presentation?.sections[0].blocks.at(-1), {
    type: 'reminder',
    time: '明天上午',
    text: '核对报告',
    citations: [],
  })

  assert.equal(first.proposal, undefined)

  assert.deepEqual(f.current().state().reminders, [])

  f.run(send)

  await settle()
  const second = f.current().state().turns[1]

  assert.doesNotMatch(f.instructions[1], new RegExp('coder-mixed-v1'))

  assert.equal(second.presentation, undefined)

  assert.match(second.reply || '', new RegExp('核对报告'))
})
