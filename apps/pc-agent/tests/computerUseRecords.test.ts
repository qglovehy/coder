import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { privateConfigDirectory } from '../../../config/local.mjs'
import type { RemoteItem, RemoteTurn } from '@coder/protocol/remote'
import { AttachmentStore } from '../src/services/AttachmentStore'
import { ActivityLogs } from '../src/services/ActivityLogs'
import {
  ComputerUseRecords,
  computerUseContent,
} from '../src/services/ComputerUseRecords'
import { AcpEvents } from '../src/acp/AcpEvents'
import { CodexRpcClient } from '../src/codex/CodexRpcClient'
import { CodexAdapter } from '../src/codex/CodexAdapter'
import { AgentRuntime } from '../src/services/AgentRuntime'
import { AgentGateway, type AgentClient } from '../src/websocket/AgentGateway'
import { ProjectRegistry } from '../src/project/ProjectRegistry'
import type { CodexThread, CodexItem } from '../src/codex/types'

class ComputerRpc extends CodexRpcClient {
  /** 提供隔离的原始工具会话，禁止调用真实模型。
   * @param thread 测试的原生历史。
   */
  constructor(readonly thread: CodexThread) {
    super()
  }

  /** 回应创建和历史查询。
   * @param method 原始 RPC 方法。
   */
  override async request<T>(method: string): Promise<T> {
    if (['thread/start', 'thread/read'].includes(method)) {
      return { thread: this.thread } as T
    }

    throw new Error('Unexpected RPC: ' + method)
  }
}

const image =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const content = [
  {
    type: 'text',
    text: JSON.stringify({
      computerOperation: {
        id: 'actual-action',
        action: 'click',
        parameters: { x: 12, y: 23 },
        startedAt: '2026-11-01T02:00:00Z',
        completedAt: '2026-11-01T02:00:01Z',
      },
    }),
  },
  { type: 'image', data: image, mimeType: 'image/png' },
]

/** 创建真实磁盘附件和现有日志模块，不发送桌面输入。
 * @param context 测试的清理生命周期。
 * @param provider 当前 CLI 或 API 接入。
 */
function fixture(context: TestContext, provider = 'codex') {
  const root = mkdtempSync(join(tmpdir(), 'coder-computer-records-'))
  const attachments = new AttachmentStore(join(root, 'attachments'))
  const logs = new ActivityLogs(join(root, 'log'))
  const records = new ComputerUseRecords(attachments, provider, logs)

  context.after(async () => {
    records.close()

    attachments.close()

    await logs.dispose()

    assert.equal(dirname(resolve(root)), resolve(tmpdir()))

    rmSync(root, { recursive: true, force: true })
  })

  return { root, attachments, logs, records }
}

test('提示层跨步骤保留，仅在所属轮次结束时关闭；历史重放不关闭新任务', (context) => {
  const { records } = fixture(context)
  const directory = privateConfigDirectory()

  mkdirSync(directory, { recursive: true })
  const first = randomUUID()
  const second = randomUUID()
  const history = randomUUID()
  const lease = (id: string) => join(directory, 'computer-use-indicator-' + id)

  for (const id of [first, second, history]) {
    writeFileSync(lease(id), 'active')
  }

  context.after(() => {
    for (const id of [first, second, history]) {
      rmSync(lease(id), { force: true })
    }
  })

  for (const [id, turnId, replay] of [
    [first, 'one', false],
    [second, 'two', false],
    [history, 'old', true],
  ] as const) {
    records.record({
      projectId: 'project',
      threadId: 'thread',
      turnId,
      replay,
      item: { id, type: 'mcpToolCall', text: '', status: 'completed' },
      name: 'coder_computer',
      content: {
        computerOperation: { id, action: 'screenshot', indicatorId: id },
      },
    })
  }

  assert.ok(existsSync(lease(first)), '单步结束不能关闭提示层')

  records.finish('other-thread', 'one')

  assert.ok(existsSync(lease(first)))

  records.finish('thread', 'one')

  assert.equal(existsSync(lease(first)), false)

  assert.ok(existsSync(lease(second)))

  records.finish('thread', 'old')

  assert.ok(existsSync(lease(history)))

  records.close()

  assert.equal(existsSync(lease(second)), false)
})

for (const provider of [
  'codex',
  'codex2',
  'codex3',
  'claude',
  'gemini',
  'kimi',
  'deepseek',
  'api-fixture',
]) {
  test(`${provider} 操作截图落盘、历史重放和重启仍可读，并进入现有日志系统`, async (context) => {
    const { records, attachments, logs } = fixture(context, provider)
    const item: RemoteItem = {
      id: 'step',
      type: 'mcpToolCall',
      text: '',
      status: 'inProgress',
    }
    const scope = {
      projectId: 'project',
      threadId: 'thread',
      turnId: 'turn',
      item,
      name: 'coder_computer',
      arguments: { action: 'click', x: 12, y: 23 },
    }

    records.record(scope)

    item.status = 'completed'

    records.record({ ...scope, content: { content } })

    records.record({ ...scope, content: { content } })
    const file = item.attachments![0]

    assert.equal(file.kind, 'image')

    assert.equal(
      attachments.read('project', { id: file.id, offset: 0 }).data,
      image,
    )

    assert.throws(() =>
      attachments.read('another-project', { id: file.id, offset: 0 }),
    )

    assert.match(item.text, new RegExp('坐标 \\(12, 23\\)'))

    assert.doesNotMatch(JSON.stringify(item), new RegExp(image.slice(0, 24)))
    const listing = await logs.list()
    const page = await logs.read({ id: listing.files[0].id })
    const events = page.text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    const operations = events.filter((entry) =>
      entry.event.startsWith('computer.'),
    )

    assert.deepEqual(
      operations.map((entry) => entry.event),
      ['computer.started', 'computer.completed'],
    )

    assert.equal(
      operations[0].details.operationId,
      operations[1].details.operationId,
    )

    assert.equal(operations[1].details.provider, provider)

    assert.equal(operations[1].details.threadId, 'thread')

    assert.equal(operations[1].details.turnId, 'turn')

    assert.equal(operations[1].details.screenshots[0].id, file.id)

    assert.equal(
      operations[1].details.screenshots[0].sha256,
      createHash('sha256').update(Buffer.from(image, 'base64')).digest('hex'),
    )

    assert.equal(
      readFileSync(operations[1].details.screenshots[0].path).toString(
        'base64',
      ),
      image,
    )
    const restored: RemoteItem = {
      id: 'step',
      type: 'mcpToolCall',
      text: '',
      status: 'completed',
    }
    const replacement = new ComputerUseRecords(attachments, provider, logs)

    replacement.record({
      ...scope,
      item: restored,
      content: undefined,
      replay: true,
    })

    assert.deepEqual(restored.attachments, item.attachments)

    assert.equal(restored.text, item.text)

    assert.equal(
      (await logs.read({ id: listing.files[0].id })).totalBytes,
      page.totalBytes,
    )
  })
}

test('输入正文脱敏、失败和未完成操作如实审计，不把缺失截图伪装成功', async (context) => {
  const { records, logs } = fixture(context)
  const item: RemoteItem = {
    id: 'input',
    type: 'mcpToolCall',
    text: '',
    status: 'failed',
  }

  records.record({
    projectId: 'project',
    threadId: 'thread',
    turnId: 'turn',
    item,
    name: 'computer',
    arguments: { action: 'type', text: 'PRIVATE_PASSWORD' },
    error: 'Windows rejected input',
  })

  records.record({
    projectId: 'project',
    threadId: 'thread',
    turnId: 'turn',
    item: {
      id: 'unfinished',
      type: 'mcpToolCall',
      text: '',
      status: 'inProgress',
    },
    name: 'computer',
    arguments: { action: 'click', x: 3, y: 4 },
  })

  records.close()
  const list = await logs.list()
  const page = await logs.read({ id: list.files[0].id })

  assert.doesNotMatch(page.text, new RegExp('PRIVATE_PASSWORD'))

  assert.match(page.text, new RegExp('computer.failed'))

  assert.match(page.text, new RegExp('Windows rejected input'))

  assert.match(page.text, new RegExp('computer.unresolved'))

  assert.equal(item.attachments, undefined)

  assert.match(item.text, new RegExp('输入 16 个字符'))
})

test('兼容 Claude base64 与 ACP 嵌套图像，普通工具和伪造图片不作为成功截图', (context) => {
  const { records } = fixture(context)
  const claude = [
    {
      type: 'image',
      source: { type: 'base64', data: image, media_type: 'image/png' },
    },
  ]

  assert.equal(computerUseContent(claude).images[0].data, image)

  assert.equal(
    computerUseContent({ content: [{ type: 'content', content: content[1] }] })
      .images[0].data,
    image,
  )

  assert.equal(
    computerUseContent(JSON.stringify({ content })).images[0].data,
    image,
  )
  const ordinary: RemoteItem = {
    id: 'read',
    type: 'toolCall',
    text: 'Read file',
  }

  records.record({
    projectId: 'project',
    threadId: 'thread',
    turnId: 'turn',
    item: ordinary,
    name: 'Read',
    content: claude,
  })

  assert.equal(ordinary.text, 'Read file')

  assert.equal(ordinary.attachments, undefined)
  const invalid: RemoteItem = {
    id: 'bad',
    type: 'mcpToolCall',
    text: '',
    status: 'completed',
  }

  records.record({
    projectId: 'project',
    threadId: 'thread',
    turnId: 'turn',
    item: invalid,
    name: 'computer',
    content: [{ type: 'image', data: 'not-image', mimeType: 'image/png' }],
  })

  assert.match(
    invalid.attachments![0].unavailableReason!,
    new RegExp('格式无效'),
  )

  const storageFailure: RemoteItem = {
    id: 'storage-failure',
    type: 'mcpToolCall',
    text: '',
    status: 'completed',
  }

  records.record({
    projectId: 'project',
    threadId: 'thread',
    turnId: 'turn',
    item: storageFailure,
    content: {
      computerOperation: {
        id: 'storage',
        action: 'screenshot',
        screenshotSaveError: '磁盘空间不足',
      },
    },
  })

  assert.equal(storageFailure.attachments![0].unavailableReason, '磁盘空间不足')
})

test('CLI 省略图片块时按真实截图标识恢复，不接受任意路径，截图缺失显示原因', (context) => {
  const { records, attachments } = fixture(context, 'deepseek')
  const directory = join(privateConfigDirectory(), 'computer-use-screenshots')
  const screenshotId = randomUUID()
  const bytes = Buffer.from([255, 216, 255, 217])

  mkdirSync(directory, { recursive: true })

  writeFileSync(join(directory, screenshotId + '.jpg'), bytes)
  const item: RemoteItem = {
    id: 'stripped-image',
    type: 'mcpToolCall',
    text: '',
    status: 'completed',
  }
  const scope = {
    projectId: 'project',
    threadId: 'thread',
    turnId: 'turn',
    item,
    content: {
      rawOutput: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              computerOperation: {
                id: 'operation',
                action: 'screenshot',
                screenshotId,
              },
            }),
          },
        ],
      },
    },
  }

  records.record(scope)

  assert.equal(
    attachments.read('project', { id: item.attachments![0].id, offset: 0 })
      .data,
    bytes.toString('base64'),
  )

  for (const id of ['../../outside', randomUUID()]) {
    const missing: RemoteItem = {
      id,
      type: 'mcpToolCall',
      text: '',
      status: 'completed',
    }

    records.record({
      ...scope,
      item: missing,
      content: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              computerOperation: {
                id: 'missing',
                action: 'screenshot',
                screenshotId: id,
              },
            }),
          },
        ],
      },
    })

    assert.ok(missing.attachments![0].unavailableReason)
  }
})

test('CLI 将图片中间截断后仍从真实截图恢复，历史重放不能覆盖有效附件', (context) => {
  const { records, attachments } = fixture(context)
  const directory = join(privateConfigDirectory(), 'computer-use-screenshots')
  const screenshotId = randomUUID()
  const path = join(directory, screenshotId + '.jpg')
  const bytes = Buffer.from([255, 216, 255, 217])

  mkdirSync(directory, { recursive: true })

  writeFileSync(path, bytes)

  context.after(() => rmSync(path, { force: true }))
  const operation = {
    id: 'operation',
    action: 'screenshot',
    screenshotId,
  }
  const scope = {
    projectId: 'project',
    threadId: 'thread',
    turnId: 'turn',
    name: 'coder_computer',
  }
  const item: RemoteItem = {
    id: 'truncated-image',
    type: 'mcpToolCall',
    text: '',
    status: 'completed',
  }
  const truncated = {
    computerOperation: operation,
    content: [
      {
        type: 'image',
        data: '/9j/… 235000 characters omitted …/2Q==',
        mimeType: 'image/jpeg',
      },
    ],
  }

  records.record({ ...scope, item, content: truncated })

  assert.equal(item.attachments![0].unavailableReason, undefined)

  assert.equal(
    attachments.read('project', { id: item.attachments![0].id, offset: 0 })
      .data,
    bytes.toString('base64'),
  )
  const saved = item.attachments
  const replay: RemoteItem = { ...item, attachments: undefined }

  records.record({ ...scope, item: replay, content: truncated, replay: true })

  assert.deepEqual(replay.attachments, saved)

  rmSync(path)
  const withoutCache: RemoteItem = { ...item, attachments: undefined }

  records.record({
    ...scope,
    item: withoutCache,
    content: truncated,
    replay: true,
  })

  assert.deepEqual(withoutCache.attachments, saved)
})

test('Claude 和 ACP 的真实事件转换在广播前关联截图，完成记录不携带 base64', (context) => {
  const { records } = fixture(context)

  for (const provider of ['claude', 'gemini', 'kimi']) {
    const turn: RemoteTurn = { id: provider, status: 'inProgress', items: [] }
    const emitted: unknown[] = []
    const capture = (
      item: RemoteItem,
      value: unknown,
      name: string,
      input: unknown,
    ) =>
      records.record({
        projectId: 'project',
        threadId: provider,
        turnId: turn.id,
        item,
        name,
        content: value,
        arguments: input,
      })

    {
      const events = new AcpEvents(
        provider,
        turn,
        (_action, payload) => emitted.push(payload),
        (item, update, name, input) => capture(item, update, name, input),
      )

      events.receive({
        sessionUpdate: 'tool_call',
        toolCallId: 'computer',
        title: 'coder_computer / computer',
        rawInput: { action: 'click', x: 12, y: 23 },
        status: 'in_progress',
      })

      events.receive({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'computer',
        status: 'completed',
        content: content.map((part) => ({ type: 'content', content: part })),
      })
    }

    assert.equal(turn.items[0].attachments?.[0].kind, 'image', provider)

    assert.equal(turn.items[0].status, 'completed', provider)

    assert.doesNotMatch(JSON.stringify(emitted), new RegExp(image.slice(0, 24)))
  }
})

test('Codex 实时事件、完成快照和重启历史均关联同一截图，最终快照不覆盖图片', async (context) => {
  const { root, attachments } = fixture(context)
  const native: CodexItem = {
    id: 'native-step',
    type: 'mcpToolCall',
    server: 'coder_computer',
    tool: 'computer',
    arguments: { action: 'click', x: 12, y: 23 },
    status: 'completed',
  }
  const thread: CodexThread = { id: 'native-thread', cwd: root, turns: [] }
  const rpc = new ComputerRpc(thread)
  const gateway = new AgentGateway(0, 'test-token')
  const registry = new ProjectRegistry([
    { id: 'project', name: 'test', path: root },
  ])
  const events: { action: string; payload: unknown }[] = []

  context.mock.method(
    gateway,
    'broadcast',
    (action: string, payload: unknown) => {
      events.push({ action, payload })
    },
  )

  context.after(() => gateway.close())

  await gateway.ready()
  const runtime = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    registry,
    gateway,
    undefined,
    attachments,
  )
  const client = { threads: new Set<string>() } as AgentClient

  await runtime.handle(
    {
      version: 1,
      type: 'request',
      action: 'thread.start',
      payload: { projectId: 'project' },
    },
    client,
  )

  rpc.emit('notification', 'item/completed', {
    threadId: thread.id,
    turnId: 'turn',
    item: { ...native, result: { content } },
  })
  const live = (
    events.find((entry) => entry.action === 'turn.item')!.payload as {
      item: RemoteItem
    }
  ).item

  assert.equal(live.attachments![0].kind, 'image')

  thread.turns = [{ id: 'turn', status: 'completed', items: [native] }]

  rpc.emit('notification', 'turn/completed', {
    threadId: thread.id,
    turn: thread.turns[0],
  })
  const completed = (
    events.find((entry) => entry.action === 'turn.completed')!.payload as {
      turn: RemoteTurn
    }
  ).turn

  assert.deepEqual(completed.items[0].attachments, live.attachments)
  const replacement = new AgentRuntime(
    new CodexAdapter(rpc),
    rpc,
    registry,
    gateway,
    undefined,
    attachments,
  )
  const history = (await replacement.handle(
    {
      version: 1,
      type: 'request',
      action: 'thread.read',
      payload: { projectId: 'project', threadId: thread.id },
    },
    client,
  )) as { thread: { turns: RemoteTurn[] } }

  assert.deepEqual(
    history.thread.turns[0].items[0].attachments,
    live.attachments,
  )

  assert.doesNotMatch(JSON.stringify(events), new RegExp(image.slice(0, 24)))
})
