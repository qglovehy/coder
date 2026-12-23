import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { once } from 'node:events'
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { WebSocket } from 'ws'
import { ActivityLogs } from '../src/services/ActivityLogs'
import { AgentGateway } from '../src/websocket/AgentGateway'
import {
  activityMetadata,
  sanitizeActivity,
} from '@coder/protocol/activityLogs'
import { installActivityDiagnostics } from '../src/services/ActivityDiagnostics'

test('设备码和一次性回填授权码不进入活动日志', () => {
  const result = JSON.stringify(
    sanitizeActivity(
      activityMetadata({
        authorizationCode: 'private-oauth-code',
        userCode: 'private-device-code',
        authorizationCodeRequired: true,
        callbackUrl:
          'http://127.0.0.1:1455/auth/callback?code=callback-secret&state=state-secret',
        authorizationCallbackRequired: true,
        error: new Error(
          'callback failed http://127.0.0.1:1455/auth/callback?code=url-code-secret&state=url-state-secret',
        ),
      }),
    ),
  )

  assert.equal(result.includes('private-oauth-code'), false)

  assert.equal(result.includes('private-device-code'), false)

  assert.equal(result.includes('authorizationCodeRequired'), true)

  for (const secret of [
    'callback-secret',
    'state-secret',
    'url-code-secret',
    'url-state-secret',
  ]) {
    assert.equal(result.includes(secret), false)
  }

  assert.equal(result.includes('authorizationCallbackRequired'), true)
})

/** 使用隔离日志根目录与可推进时钟，清理前核实目标位于测试临时目录。
 * @param context 当前测试。
 * @param time 初始电脑本地时间。
 */
async function fixture(
  context: TestContext,
  time = new Date(2026, 9, 31, 14, 46, 17, 123),
) {
  const directory = await mkdtemp(join(tmpdir(), 'coder-activity-test-'))
  let current = new Date(time.getTime())
  const logs = new ActivityLogs(
    join(directory, 'log'),
    () => new Date(current.getTime()),
  )

  context.after(async () => {
    await logs.dispose()

    assert.equal(dirname(resolve(directory)), resolve(tmpdir()))

    await rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 30,
    })
  })

  return {
    logs,
    directory,
    advance: (date: Date) => {
      current = date
    },
  }
}

test('连接日志记录元数据、耗时与错误，拒绝保存正文、工具输出、凭据和二进制', async (context) => {
  const { logs } = await fixture(context)
  const session = logs.start({ address: '127.0.0.1' })

  logs.protect({ token: 'connection-private-value' })

  session.request('request1', 'turn.start', {
    projectId: 'p1',
    threadId: 't1',
    text: 'USER_CHAT_CONTENT',
    attachments: [{ id: 'file1', name: 'document.pdf', data: 'BINARY_VALUE' }],
    apiKey: 'API_PRIVATE_VALUE',
  })

  session.response('request1', 'turn.start', {
    threadId: 't1',
    turn: {
      id: 'turn1',
      status: 'inProgress',
      items: [{ text: 'ASSISTANT_CHAT_CONTENT' }],
    },
  })

  session.record('event.turn.item', {
    item: {
      id: 'item1',
      type: 'commandExecution',
      output: 'TOOL_OUTPUT',
      command: 'COMMAND_CONTENT',
      text: 'REPLY_CONTENT',
    },
  })

  session.request('request2', 'thread.resume', { threadId: 'missing' })

  session.response(
    'request2',
    'thread.resume',
    undefined,
    new Error('会话不存在 connection-private-value API_PRIVATE_VALUE'),
  )

  session.end({ code: 1000 })

  session.end({ code: 1000 })
  const listing = await logs.list()
  const page = await logs.read({ id: listing.files[0].id })
  const lines = page.text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))

  assert.match(
    listing.files[0].name,
    new RegExp('^14-46-17-123-.*\\.log\\.txt$'),
  )

  assert.equal(lines.length, 7)

  assert.deepEqual(
    lines.map((line) => line.sequence),
    [1, 2, 3, 4, 5, 6, 7],
  )

  assert.ok(lines.every((line) => line.sessionId === session.id))

  assert.equal(
    lines[1].details.payload.text.characters,
    'USER_CHAT_CONTENT'.length,
  )

  assert.equal(lines[2].details.result.turn.status, 'inProgress')

  assert.equal(lines[5].level, 'error')

  assert.ok(lines[5].details.error.stack.includes('会话不存在'))

  assert.equal(typeof lines[2].details.durationMs, 'number')

  for (const privateValue of [
    'connection-private-value',
    'API_PRIVATE_VALUE',
    'USER_CHAT_CONTENT',
    'ASSISTANT_CHAT_CONTENT',
    'REPLY_CONTENT',
    'TOOL_OUTPUT',
    'COMMAND_CONTENT',
    'BINARY_VALUE',
  ]) {
    assert.equal(page.text.includes(privateValue), false, privateValue)
  }
})

test('整点主动创建新日志，跨天按当天目录续写，断开的连接不再轮转', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const { logs, advance } = await fixture(
    context,
    new Date(2026, 9, 31, 23, 59, 59),
  )
  const live = logs.start({ role: 'user' })
  const closed = logs.start({ role: 'closed' })

  closed.end({ code: 1000 })

  await logs.flush()

  advance(new Date(2026, 10, 1, 0, 0, 0))

  context.mock.timers.tick(1000)

  await logs.flush()
  const firstHour = await logs.list()

  assert.deepEqual(firstHour.days, ['2026-11-01', '2026-10-31'])

  assert.equal(firstHour.files.length, 1)

  assert.equal(firstHour.files[0].name, '00-00-00-000-' + live.id + '.log.txt')

  assert.ok(
    (await logs.read({ id: firstHour.files[0].id })).text.includes(
      'log.hour_started',
    ),
  )

  advance(new Date(2026, 10, 1, 1, 0, 0))

  context.mock.timers.tick(3600000)

  await logs.flush()
  const nextHour = await logs.list()

  assert.equal(nextHour.files.length, 2)

  assert.equal(nextHour.files[0].name, '01-00-00-000-' + live.id + '.log.txt')
})

test('仅保留今天和前六天，不删除无关目录或目录链接指向的文件', async (context) => {
  const { logs, directory } = await fixture(context)
  const outside = join(directory, 'outside')

  await mkdir(outside)

  await writeFile(join(outside, 'keep.txt'), 'keep')

  for (const day of [
    '2026-10-23',
    '2026-10-24',
    '2026-10-25',
    '2026-10-31',
    'manual-backup',
  ]) {
    await mkdir(join(logs.directory, day), { recursive: true })
  }

  await symlink(
    outside,
    join(logs.directory, '2026-10-22'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  await logs.list()
  const remaining = await readdir(logs.directory)

  assert.equal(remaining.includes('2026-10-23'), false)

  assert.equal(remaining.includes('2026-10-24'), false)

  assert.equal(remaining.includes('2026-10-25'), true)

  assert.equal(remaining.includes('manual-backup'), true)

  assert.equal(await readFile(join(outside, 'keep.txt'), 'utf8'), 'keep')

  await assert.rejects(
    logs.read({
      id: '2026-10-22/00-00-00-000-00000000-0000-0000-0000-000000000000.log.txt',
    }),
  )
})

test('并发连接不会覆盖，同一小时合并写入，列表分页和 UTF-8 读取完整', async (context) => {
  const { logs } = await fixture(context)
  const sessions = Array.from({ length: 61 }, (_, index) =>
    logs.start({ index }),
  )
  const session = sessions[0]

  for (let index = 0; index < 1000; index++) {
    session.record('operation.finished', {
      index,
      name: '中文项目😀',
      status: 'completed',
    })
  }
  const first = await logs.list()

  assert.equal(first.files.length, 50)

  assert.equal(first.hasMore, true)
  const second = await logs.list({ offset: 50 })

  assert.equal(second.files.length, 11)

  assert.equal(
    new Set([...first.files, ...second.files].map((file) => file.id)).size,
    61,
  )
  const file = [...first.files, ...second.files].find(
    (file) => file.name === session.name,
  )!
  const tail = await logs.read({ id: file.id })

  assert.ok(Buffer.byteLength(tail.text) <= 65536)

  assert.ok(tail.text.includes('"index":999'))

  assert.equal(tail.text.includes('�'), false)
  let offset = 0
  let content = ''

  while (offset < file.bytes) {
    const page = await logs.read({ id: file.id, offset })

    assert.ok(page.nextOffset > offset)

    content += page.text

    offset = page.nextOffset
  }

  assert.equal(content.split('\n').filter(Boolean).length, 1001)

  assert.equal(content.includes('�'), false)

  await assert.rejects(logs.read({ id: '../agent.env' }), new RegExp('标识'))

  await assert.rejects(
    logs.read({ id: file.id, offset: -1 }),
    new RegExp('位置'),
  )

  await assert.rejects(logs.list({ offset: -1 }), new RegExp('分页'))
})

test('脱敏兼容环境凭据、URL、Bearer 和嵌套对象，正文仅留下长度', () => {
  const result = JSON.stringify(
    sanitizeActivity(
      activityMetadata({
        SMTP_PASS: 'mail-password',
        secretId: 'cloud-id',
        secretKey: 'cloud-key',
        error: new Error(
          'request https://example.test/?api_key=url-private Bearer bearer-private password="quoted private"',
        ),
        customInstructions: 'CUSTOM_INSTRUCTIONS',
        input: 'INPUT_CONTENT',
        questions: [{ question: 'QUESTION_CONTENT' }],
        projectId: 'p1',
      }),
    ),
  )

  for (const value of [
    'mail-password',
    'cloud-id',
    'cloud-key',
    'url-private',
    'bearer-private',
    'quoted private',
    'CUSTOM_INSTRUCTIONS',
    'INPUT_CONTENT',
    'QUESTION_CONTENT',
  ]) {
    assert.equal(result.includes(value), false, value)
  }

  assert.ok(result.includes('p1'))

  const echoed = JSON.stringify(
    sanitizeActivity(
      new Error('请求失败 {"text":"CHAT_JSON_BODY"} input=CHAT_FLAT_BODY'),
    ),
  )

  assert.equal(echoed.includes('CHAT_JSON_BODY'), false)

  assert.equal(echoed.includes('CHAT_FLAT_BODY'), false)

  const circular: Record<string, unknown> = { id: 'error-context' }

  circular.self = circular

  assert.ok(JSON.stringify(activityMetadata(circular)).includes('不可展开'))
})

test('磁盘写入失败可见，日志不会阻断业务，恢复后客户端事件可以重试', async (context) => {
  const { logs, directory } = await fixture(context)
  const blocked = join(directory, 'blocked')

  await mkdir(blocked)

  await writeFile(join(blocked, 'keep.txt'), 'keep')

  await symlink(
    blocked,
    logs.directory,
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  const session = logs.start({ address: '127.0.0.1' })
  const entries = {
    entries: [
      {
        id: 'retry1',
        event: 'client.failure',
        at: new Date().toISOString(),
        level: 'error',
        details: { reason: 'isolated failure' },
      },
    ],
  }

  session.client(entries)

  await logs.flush()

  assert.ok(logs.failures > 0)

  assert.match(logs.error, new RegExp('链接'))

  session.retryClient(entries)

  await rm(logs.directory)

  session.client(entries)

  await logs.flush()

  assert.equal(logs.error, '')
  const listing = await logs.list()
  const page = await logs.read({ id: listing.files[0].id })

  assert.equal(page.text.split('isolated failure').length - 1, 1)

  assert.equal(await readFile(join(blocked, 'keep.txt'), 'utf8'), 'keep')
})

test('错误日志保持原控制台，致命异常同步落盘且不会替换 Node 的退出处理', async (context) => {
  const { logs } = await fixture(context)
  const original = console.error
  const count = process.listenerCount('uncaughtException')
  const restore = installActivityDiagnostics(logs)

  context.after(restore)

  console.error(new Error('isolated test failure'))

  logs.critical({ error: new Error('fatal diagnostic'), pid: 123 })
  const listing = await logs.list()
  const pages = await Promise.all(
    listing.files.map((file) => logs.read({ id: file.id })),
  )

  assert.ok(pages.some((page) => page.text.includes('isolated test failure')))

  assert.ok(pages.some((page) => page.text.includes('fatal diagnostic')))

  assert.equal(process.listenerCount('uncaughtException'), count)

  restore()

  assert.equal(console.error, original)
})

test('真实 WebSocket 从连接到关闭完整留痕，日志接口必须认证，客户端日志去重且不记录查询正文', async (context) => {
  const { logs } = await fixture(context)
  const gateway = new AgentGateway(0, 'private-token', async () => null, logs)

  gateway.listen(async (request, client) => {
    if (request.action === 'thread.archive') {
      gateway.send(client, {
        version: 1,
        type: 'event',
        action: 'thread.archived',
        payload: { threadId: 't1' },
      })

      return { archived: true }
    }

    throw new Error('测试失败 private-token')
  })

  context.after(() => gateway.close())

  await gateway.ready()
  const socket = new WebSocket('ws://127.0.0.1:' + gateway.port)

  context.after(() => socket.terminate())

  await once(socket, 'open')
  let sequence = 0

  /** 通过实际连接按请求 ID 获取响应。
   * @param action 远程动作。
   * @param payload 请求参数。
   */
  async function request(action: string, payload: unknown = {}) {
    const requestId = String(++sequence)
    const response = new Promise<Record<string, unknown>>((resolve) => {
      /** 忽略广播和其他请求的响应。
       * @param raw 原始 WebSocket 帧。
       */
      function receive(raw: Buffer) {
        const message = JSON.parse(raw.toString())

        if (message.requestId === requestId) {
          socket.off('message', receive)

          resolve(message)
        }
      }

      socket.on('message', receive)
    })

    socket.send(
      JSON.stringify({
        version: 1,
        type: 'request',
        requestId,
        action,
        payload,
      }),
    )

    return response
  }

  const auth = await request('device.auth', {
    token: 'private-token',
    runtime: { uniPlatform: 'app' },
  })

  assert.equal((auth.payload as { activityLogs: boolean }).activityLogs, true)

  const blockedWriter = context.mock.method(
    logs,
    'flush',
    () => new Promise<void>(() => {}),
  )
  const archived = await request('thread.archive', {
    projectId: 'p1',
    threadId: 't1',
  })

  assert.deepEqual(
    archived.payload,
    { archived: true },
    '日志写盘挂起不能阻塞业务响应',
  )

  blockedWriter.mock.restore()
  const error = await request('thread.resume', { threadId: 'missing' })

  assert.ok(error.error)
  const batch = {
    entries: [
      {
        id: 'client-event1',
        at: new Date().toISOString(),
        event: 'app.foreground',
        level: 'info',
        details: { source: 'native' },
      },
    ],
  }

  await request('logs.record', batch)

  await request('logs.record', batch)

  await request('logs.list')

  socket.close(1000, 'finished')

  await once(socket, 'close')
  const files = (await logs.list()).files
  const page = await logs.read({ id: files[0].id })
  const entries = page.text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))

  assert.equal(entries[0].event, 'connection.started')

  assert.equal(entries.at(-1).event, 'connection.ended')

  assert.equal(
    entries.filter((entry) => entry.event === 'client.app.foreground').length,
    1,
  )

  assert.ok(entries.some((entry) => entry.event === 'event.thread.archived'))

  assert.ok(entries.some((entry) => entry.event === 'request.failed'))

  assert.equal(page.text.includes('private-token'), false)

  assert.equal(page.text.includes('logs.list'), false)
  const stranger = new WebSocket('ws://127.0.0.1:' + gateway.port)

  await once(stranger, 'open')
  const rejected = once(stranger, 'message')

  stranger.send(
    JSON.stringify({
      version: 1,
      type: 'request',
      requestId: 'unauthorized',
      action: 'logs.list',
      payload: {},
    }),
  )
  const [raw] = await rejected

  assert.match(JSON.parse(raw.toString()).error.message, new RegExp('口令'))

  stranger.terminate()
})
