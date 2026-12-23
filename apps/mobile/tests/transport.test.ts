import assert from 'node:assert/strict'
import { test } from 'node:test'
import { transport } from '../src/services/transport'
import { applicationVisible } from '../src/services/platform'

test('后台挂起使恢复探测过期时，必须重新确认连接后才通知数据同步', async (context) => {
  setup(context)
  let now = 1000

  context.mock.method(Date, 'now', () => now)
  const socket = await connectSocket()
  const events: string[] = []
  const unsubscribe = transport.subscribe((event) => events.push(event.action))

  context.after(unsubscribe)

  socket.autoAuth = false
  const resume = transport.resume()

  applicationVisible.value = false

  now += 120000

  applicationVisible.value = true

  context.mock.timers.tick(5000)

  await settle()

  assert.equal(
    socket.sent.filter((request) => request.action === 'transport.ping').length,
    2,
  )

  assert.equal(events.includes('transport.resumed'), false)

  assert.equal(TestSocket.instances.length, 1)

  const probe = socket.sent.at(-1)!

  socket.onmessage?.({
    data: JSON.stringify({
      version: 1,
      type: 'response',
      action: probe.action,
      requestId: probe.requestId,
      payload: {},
    }),
  })

  assert.equal(await resume, true)

  assert.equal(
    events.filter((action) => action === 'transport.resumed').length,
    1,
  )
})

test('过期探测后的新探测确认失联时，重新认证后再发送等待中的读取', async (context) => {
  setup(context)
  let now = 1000

  context.mock.method(Date, 'now', () => now)
  const socket = await connectSocket()

  socket.autoAuth = false
  const resume = transport.resume()
  const read = transport.request('thread.list', { projectId: 'general-chat' })

  now += 120000

  context.mock.timers.tick(5000)

  await settle()

  assert.equal(
    socket.sent.some((request) => request.action === 'thread.list'),
    false,
  )

  now += 5000

  context.mock.timers.tick(5000)

  await settle()

  assert.equal(TestSocket.instances.length, 2)

  await TestSocket.instances[1].open()

  assert.equal(await resume, true)

  assert.deepEqual(await read, {})

  assert.deepEqual(
    TestSocket.instances[1].sent.map((request) => request.action),
    ['device.auth', 'thread.list'],
  )
})

test('探测在后台结束时不宣告恢复或发送业务请求，返回前台后重新检查', async (context) => {
  setup(context)
  const socket = await connectSocket()
  const events: string[] = []
  const unsubscribe = transport.subscribe((event) => events.push(event.action))

  context.after(unsubscribe)

  socket.autoAuth = false
  const resume = transport.resume()
  const read = assert.rejects(
    transport.request('thread.list'),
    new RegExp('连接尚未恢复'),
  )

  applicationVisible.value = false

  context.mock.timers.tick(5000)

  assert.equal(await resume, false)

  await read

  assert.equal(events.includes('transport.resumed'), false)

  assert.equal(
    socket.sent.some((request) => request.action === 'thread.list'),
    false,
  )

  applicationVisible.value = true

  socket.autoAuth = true

  assert.equal(await transport.resume(), true)

  assert.equal(
    events.filter((action) => action === 'transport.resumed').length,
    1,
  )
})

for (const action of ['device.status', 'thread.list', 'api.connections']) {
  test(`后台恢复时 ${action} 碰到旧连接关闭，认证后补取一次`, async (context) => {
    setup(context)
    const first = await connectSocket()

    first.autoAuth = false
    const pending = transport.request(action).catch((cause: unknown) => cause)

    await settle()

    first.close()

    await settle()

    assert.equal(TestSocket.instances.length, 2)

    await TestSocket.instances[1].open()

    assert.deepEqual(await pending, {})

    assert.equal(
      first.sent.filter((request) => request.action === action).length,
      1,
    )

    assert.equal(
      TestSocket.instances[1].sent.filter(
        (request) => request.action === action,
      ).length,
      1,
    )
  })
}

test('会话列表的业务错误不触发重连或自动补取', async (context) => {
  setup(context)
  const socket = await connectSocket()

  socket.autoAuth = false
  const failure = assert.rejects(
    transport.request('thread.list'),
    new RegExp('项目不存在'),
  )

  await settle()
  const request = socket.sent.at(-1)!

  socket.onmessage?.({
    data: JSON.stringify({
      version: 1,
      type: 'response',
      action: request.action,
      requestId: request.requestId,
      error: { message: '项目不存在' },
    }),
  })

  await failure

  assert.equal(TestSocket.instances.length, 1)

  assert.equal(
    socket.sent.filter((item) => item.action === 'thread.list').length,
    1,
  )
})

test('只读补取期间切换电脑，旧查询不会发往新电脑', async (context) => {
  setup(context)
  const first = await connectSocket()

  first.autoAuth = false
  const failure = assert.rejects(
    transport.request('thread.list'),
    new RegExp('连接已更换'),
  )

  await settle()

  first.close()

  await settle()
  const connected = transport.connect('ws://other-pc:8787', 'other')

  await TestSocket.instances.at(-1)!.open()

  await connected

  await failure

  assert.deepEqual(
    TestSocket.instances.at(-1)!.sent.map((item) => item.action),
    ['device.auth'],
  )
})

test('CLI 状态请求挂起时，连接探测独立返回，不误断线或阻塞其他读取', async (context) => {
  setup(context, true)
  const socket = await connectSocket()
  const send = socket.send.bind(socket)

  context.mock.method(socket, 'send', (data: string) => {
    const request = JSON.parse(data)

    if (request.action === 'device.status') {
      socket.sent.push(request)

      return
    }

    send(data)
  })
  const status = assert.rejects(
    transport.request('device.status'),
    new RegExp('请求超时'),
  )

  await settle()

  assert.equal(await transport.resume(), true)

  await transport.request('project.list')

  context.mock.timers.tick(35000)

  await status

  assert.equal(transport.status.value, 'connected')

  assert.equal(TestSocket.instances.length, 1)

  assert.ok(socket.sent.some((request) => request.action === 'transport.ping'))
})

test('旧代理用快速认证检查连接，不用 CLI 状态判断断线', async (context) => {
  setup(context)
  const opening = transport.connect('ws://localhost:8787', 'test')
  const socket = TestSocket.instances[0]

  socket.transportPing = false

  await socket.open()

  await opening

  assert.equal(await transport.resume(), true)

  assert.deepEqual(
    socket.sent.map((request) => request.action),
    ['device.auth', 'device.auth'],
  )
})

test('后台返回时项目读取碰到旧连接关闭，认证恢复后自动重读一次', async (context) => {
  setup(context)
  const first = await connectSocket()

  first.autoAuth = false
  const pending = transport.request('project.list')

  await settle()

  first.close()

  await settle()

  assert.equal(TestSocket.instances.length, 2)

  await TestSocket.instances[1].open()

  assert.deepEqual(await pending, {})

  assert.equal(
    first.sent.filter((request) => request.action === 'project.list').length,
    1,
  )

  assert.equal(
    TestSocket.instances[1].sent.filter(
      (request) => request.action === 'project.list',
    ).length,
    1,
  )
})

test('项目读取的真实业务错误不当作断线重试', async (context) => {
  setup(context)
  const socket = await connectSocket()

  socket.autoAuth = false
  const pending = assert.rejects(
    transport.request('project.list'),
    new RegExp('目录没有权限'),
  )

  await settle()
  const request = socket.sent.find((item) => item.action === 'project.list')!

  socket.onmessage?.({
    data: JSON.stringify({
      version: 1,
      type: 'response',
      action: request.action,
      requestId: request.requestId,
      error: { message: '目录没有权限' },
    }),
  })

  await pending

  assert.equal(TestSocket.instances.length, 1)

  assert.equal(
    socket.sent.filter((item) => item.action === 'project.list').length,
    1,
  )
})

test('项目读取恢复后再次断线就报错，不无限重放读取', async (context) => {
  setup(context)
  const first = await connectSocket()

  first.autoAuth = false
  const pending = assert.rejects(
    transport.request('project.list'),
    new RegExp('连接已断开'),
  )

  await settle()

  first.close()

  await settle()
  const second = TestSocket.instances[1]
  const send = second.send.bind(second)

  context.mock.method(second, 'send', (data: string) => {
    if (JSON.parse(data).action === 'project.list') {
      second.sent.push(JSON.parse(data))

      second.close()

      return
    }

    send(data)
  })

  await second.open()

  await pending

  assert.equal(TestSocket.instances.length, 2)

  assert.equal(
    second.sent.filter((item) => item.action === 'project.list').length,
    1,
  )
})

test('事件订阅者异常不会使认证成功的 WS 关闭，也不阻断其他订阅者', async (context) => {
  setup(context)
  const logged = context.mock.method(console, 'error', () => {})
  const events: string[] = []
  const unsubscribe = transport.subscribe(() => {
    throw new Error('UI failed')
  })
  const observe = transport.subscribe((event) => events.push(event.action))

  context.after(() => {
    unsubscribe()

    observe()
  })

  await connectSocket()

  assert.equal(transport.status.value, 'connected')

  assert.ok(events.includes('transport.connected'))

  assert.equal(logged.mock.callCount(), 1)
})

test('短暂重连后再次断线继续退避，稳定连接三十秒后恢复立即重试', async (context) => {
  setup(context)
  const first = await connectSocket()

  first.close()

  context.mock.timers.tick(0)

  await TestSocket.instances[1].open()

  await settle()

  TestSocket.instances[1].close()

  context.mock.timers.tick(1999)

  assert.equal(TestSocket.instances.length, 2)

  context.mock.timers.tick(1)

  await TestSocket.instances[2].open()

  await settle()

  context.mock.timers.tick(30000)

  TestSocket.instances[2].close()

  context.mock.timers.tick(0)

  assert.equal(TestSocket.instances.length, 4)
})

test('WS 没有报错或关闭事件时主动探测并重连，原生关闭失败不阻断重试', async (context) => {
  setup(context, true)
  const first = await connectSocket()

  first.autoAuth = false

  context.mock.method(first, 'close', () => {
    throw new Error('native socket released')
  })

  context.mock.timers.tick(20000)

  assert.equal(first.sent.at(-1)?.action, 'transport.ping')

  context.mock.timers.tick(8000)

  await settle()

  context.mock.timers.tick(0)

  assert.equal(TestSocket.instances.length, 2)

  await TestSocket.instances[1].open()

  assert.equal(transport.status.value, 'connected')

  first.onclose?.({ code: 1006 })

  assert.equal(transport.status.value, 'connected')
})

test('持续接收消息不重复探测，手动断开停止后台连接检查', async (context) => {
  setup(context, true)
  const socket = await connectSocket()

  socket.onmessage?.({
    data: JSON.stringify({
      version: 1,
      type: 'event',
      action: 'turn.delta',
      payload: {},
    }),
  })

  context.mock.timers.tick(20000)

  assert.deepEqual(
    socket.sent.map((request) => request.action),
    ['device.auth'],
  )

  transport.disconnect()

  context.mock.timers.tick(120000)

  assert.equal(TestSocket.instances.length, 1)

  assert.deepEqual(
    socket.sent.map((request) => request.action),
    ['device.auth'],
  )
})

test('长会话等待超过普通超时仍可返回，接收分块期间前台探测超时不切断连接', async (context) => {
  setup(context)
  const socket = await connectSocket()

  socket.autoAuth = false
  const pending = transport.request('thread.read')

  await settle()
  const request = socket.sent.at(-1)!
  const data = JSON.stringify({
    version: 1,
    type: 'response',
    requestId: request.requestId,
    action: request.action,
    payload: { text: '完整正文😀' },
  })

  context.mock.timers.tick(40000)
  const resumed = transport.resume()
  const frame = { type: 'transport.chunk', id: 'long', total: 2 }

  socket.onmessage?.({
    data: JSON.stringify({ ...frame, index: 0, data: data.slice(0, 20) }),
  })

  context.mock.timers.tick(5000)

  await resumed

  assert.equal(transport.status.value, 'connected')

  assert.equal(TestSocket.instances.length, 1)

  socket.onmessage?.({
    data: JSON.stringify({ ...frame, index: 1, data: data.slice(20) }),
  })

  assert.deepEqual(await pending, { text: '完整正文😀' })
})

class TestSocket {
  static OPEN = 1
  static instances: TestSocket[] = []
  readyState = 0
  autoAuth = true
  transportPing = true
  authError = false
  silentClose = false
  sent: { action: string; requestId: string }[] = []
  onopen?: () => Promise<void>
  onmessage?: (event: { data: string }) => void
  onclose?: (event: { code: number }) => void
  onerror?: () => void

  /** 创建可控制网络断开的浏览器 WebSocket 边界。
   * @param url 测试连接地址。
   */
  constructor(readonly url: string) {
    TestSocket.instances.push(this)
  }

  /** 打开连接，并按配置模拟认证响应。 */
  async open() {
    this.readyState = 1

    await this.onopen?.()
  }

  /** 返回认证响应；允许测试挂起认证以模拟断线竞争。
   * @param data 传输层发送的业务 JSON。
   */
  send(data: string) {
    const request = JSON.parse(data)

    this.sent.push(request)

    if (this.autoAuth) {
      this.onmessage?.({
        data: JSON.stringify({
          version: 1,
          type: 'response',
          action: request.action,
          requestId: request.requestId,
          payload:
            request.action === 'device.auth'
              ? { transportPing: this.transportPing }
              : {},
          ...(this.authError && request.action === 'device.auth'
            ? { error: { code: 'UNAUTHORIZED', message: '口令不正确' } }
            : {}),
        }),
      })
    }
  }

  /** 模拟连接关闭，测试不使用实际网络。 */
  close() {
    if (this.readyState === 3) {
      return
    }

    this.readyState = 3

    if (!this.silentClose) {
      this.onclose?.({ code: 1006 })
    }
  }
}

/** 等待异步认证及重连拒绝处理完毕，不等待真实时间。 */
async function settle() {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

/** 初始化可控制时钟与连接的测试边界。
 * @param context 当前测试上下文。
 * @param monitor 是否同时控制周期性连接探测计时器。
 */
function setup(context: import('node:test').TestContext, monitor = false) {
  const previousVisible = applicationVisible.value
  const previousSocket = Object.getOwnPropertyDescriptor(
    globalThis,
    'WebSocket',
  )
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')

  Object.defineProperty(globalThis, 'WebSocket', {
    configurable: true,
    value: TestSocket,
  })

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { protocol: 'http:' } },
  })

  context.mock.timers.enable({
    apis: monitor ? ['setTimeout', 'setInterval'] : ['setTimeout'],
  })

  context.after(() => {
    transport.disconnect()

    applicationVisible.value = previousVisible

    for (const [key, descriptor] of [
      ['WebSocket', previousSocket],
      ['window', previousWindow],
    ] as const) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  })

  TestSocket.instances = []
}

test('非主动断线立即重连一次，重复事件不并发重连，失败后退避，主动断开停止', async (context) => {
  setup(context)

  const connected = transport.connect('ws://localhost:8787', 'test')

  await TestSocket.instances[0].open()

  await connected

  TestSocket.instances[0].close()

  TestSocket.instances[0].onerror?.()

  TestSocket.instances[0].onclose?.({ code: 1006 })

  context.mock.timers.tick(0)

  assert.equal(TestSocket.instances.length, 2)

  TestSocket.instances[1].close()

  await settle()

  context.mock.timers.tick(0)

  assert.equal(TestSocket.instances.length, 2)

  context.mock.timers.tick(1999)

  assert.equal(TestSocket.instances.length, 2)

  context.mock.timers.tick(1)

  assert.equal(TestSocket.instances.length, 3)

  TestSocket.instances[2].autoAuth = false
  const authenticating = TestSocket.instances[2].open()

  TestSocket.instances[2].close()

  await authenticating

  await settle()

  context.mock.timers.tick(4000)

  assert.equal(TestSocket.instances.length, 4)

  await TestSocket.instances[3].open()

  await settle()

  assert.equal(transport.status.value, 'connected')

  transport.disconnect()

  context.mock.timers.tick(60000)

  assert.equal(TestSocket.instances.length, 4)
})

/** 创建一次完成认证的测试连接。 */
async function connectSocket() {
  const pending = transport.connect('ws://localhost:8787', 'test')
  const socket = TestSocket.instances.at(-1)!

  await socket.open()

  await pending

  return socket
}

for (const action of ['device.switchCli', 'thread.execution']) {
  test(
    action + ' 等待服务器冷启动超过普通请求时限，成功后不重发',
    async (context) => {
      setup(context)
      const socket = await connectSocket()

      socket.autoAuth = false
      const pending = transport.request(action)

      await settle()
      const request = socket.sent.at(-1)!

      context.mock.timers.tick(65000)

      socket.onmessage?.({
        data: JSON.stringify({
          version: 1,
          type: 'response',
          requestId: request.requestId,
          action,
          payload: { cliProvider: 'grok' },
        }),
      })

      assert.deepEqual(await pending, { cliProvider: 'grok' })

      assert.equal(
        socket.sent.filter((item) => item.action === action).length,
        1,
      )
    },
  )
}

test('目录选择允许用户操作超过普通超时，返回后正常结束且不重发', async (context) => {
  setup(context)
  const socket = await connectSocket()

  socket.autoAuth = false
  const pending = transport.request('directory.select')

  await settle()
  const request = socket.sent.at(-1)!

  context.mock.timers.tick(60000)

  socket.onmessage?.({
    data: JSON.stringify({
      version: 1,
      type: 'response',
      requestId: request.requestId,
      action: 'directory.select',
      payload: { path: '/Users/test/project', name: 'project' },
    }),
  })

  assert.deepEqual(await pending, {
    path: '/Users/test/project',
    name: 'project',
  })

  assert.equal(
    socket.sent.filter((item) => item.action === 'directory.select').length,
    1,
  )
})

test('前台恢复跳过退避等待，多次恢复与请求只打开一个连接', async (context) => {
  setup(context)
  const first = await connectSocket()

  first.close()
  const resume = transport.resume()
  const repeated = transport.resume()
  const read = transport.request('project.list')

  assert.equal(resume, repeated)

  assert.equal(TestSocket.instances.length, 2)

  await TestSocket.instances[1].open()

  assert.equal(await resume, true)

  await read

  context.mock.timers.tick(15000)

  assert.equal(TestSocket.instances.length, 2)

  assert.equal(transport.status.value, 'connected')
})

test('已认证在线的手动引导立即发送，不等待挂起的前台探测；自动排队仍等待恢复', async (context) => {
  setup(context)
  const socket = await connectSocket()

  socket.autoAuth = false
  const resume = transport.resume()
  const direct = transport.request('turn.steer', { expectedTurnId: 'active' })
  const queued = transport.request('promptQueue.steer', {
    expectedTurnId: 'active',
  })
  const automatic = transport.request('promptQueue.enqueue')

  assert.deepEqual(
    socket.sent.map((item) => item.action),
    ['device.auth', 'transport.ping', 'turn.steer', 'promptQueue.steer'],
  )

  for (const request of socket.sent.slice(2)) {
    socket.onmessage?.({
      data: JSON.stringify({
        version: 1,
        type: 'response',
        action: request.action,
        requestId: request.requestId,
        payload: { accepted: true },
      }),
    })
  }

  assert.deepEqual(await direct, { accepted: true })

  assert.deepEqual(await queued, { accepted: true })

  assert.equal(
    socket.sent.some((item) => item.action === 'promptQueue.enqueue'),
    false,
  )

  socket.autoAuth = true
  const probe = socket.sent[1]

  socket.onmessage?.({
    data: JSON.stringify({
      version: 1,
      type: 'response',
      action: probe.action,
      requestId: probe.requestId,
      payload: {},
    }),
  })

  await resume

  await automatic

  assert.equal(
    socket.sent.filter((item) => item.action === 'promptQueue.enqueue').length,
    1,
  )
})

test('手动引导不能绕过重连认证，发送后断线不会自动重发', async (context) => {
  setup(context)
  const first = await connectSocket()

  first.close()
  const resumed = transport.resume()
  const failure = assert.rejects(
    transport.request('turn.steer'),
    new RegExp('连接已断开'),
  )
  const socket = TestSocket.instances[1]

  socket.autoAuth = false
  const authenticating = socket.open()

  assert.deepEqual(
    socket.sent.map((item) => item.action),
    ['device.auth'],
  )
  const auth = socket.sent[0]

  socket.onmessage?.({
    data: JSON.stringify({
      version: 1,
      type: 'response',
      action: auth.action,
      requestId: auth.requestId,
      payload: {},
    }),
  })

  await authenticating

  await resumed

  await settle()

  assert.equal(
    socket.sent.filter((item) => item.action === 'turn.steer').length,
    1,
  )

  socket.close()

  await failure

  context.mock.timers.tick(2000)

  await TestSocket.instances[2].open()

  await settle()

  assert.deepEqual(
    TestSocket.instances[2].sent.map((item) => item.action),
    ['device.auth'],
  )
})

test('后台假在线探测超时后重连，恢复期间的新操作只发送一次', async (context) => {
  setup(context)
  const first = await connectSocket()

  first.autoAuth = false
  const resume = transport.resume()
  const write = transport.request('turn.start', { prompt: '只发送一次' })

  assert.deepEqual(
    first.sent.map((item) => item.action),
    ['device.auth', 'transport.ping'],
  )

  context.mock.timers.tick(5000)

  await settle()

  assert.equal(TestSocket.instances.length, 2)

  await TestSocket.instances[1].open()

  await resume

  await write

  assert.equal(
    first.sent.filter((item) => item.action === 'turn.start').length,
    0,
  )

  assert.equal(
    TestSocket.instances[1].sent.filter((item) => item.action === 'turn.start')
      .length,
    1,
  )
})

test('原生 error 不触发 close 事件时仍自动恢复，旧连接事件不影响新连接', async (context) => {
  setup(context)
  const first = await connectSocket()

  first.silentClose = true

  first.onerror?.()

  assert.equal(transport.status.value, 'reconnecting')

  context.mock.timers.tick(0)

  await TestSocket.instances[1].open()

  await settle()

  first.onerror?.()

  first.onclose?.({ code: 4001 })

  assert.equal(transport.status.value, 'connected')
})

test('重连认证超时继续退避，而明确口令错误停止重连', async (context) => {
  setup(context)
  const first = await connectSocket()

  first.close()

  context.mock.timers.tick(0)
  const retry = TestSocket.instances[1]

  retry.autoAuth = false
  const authenticating = retry.open()

  context.mock.timers.tick(10000)

  await authenticating

  await settle()

  assert.equal(transport.status.value, 'reconnecting')

  context.mock.timers.tick(2000)
  const rejected = TestSocket.instances[2]

  rejected.authError = true

  await rejected.open()

  await settle()

  assert.equal(transport.status.value, 'disconnected')

  assert.equal(await transport.resume(), false)

  context.mock.timers.tick(60000)

  assert.equal(TestSocket.instances.length, 3)
})

test('断线中的未确认写操作不会在重连后自动重发，主动断开不恢复', async (context) => {
  setup(context)
  const first = await connectSocket()

  first.autoAuth = false
  const pending = assert.rejects(
    transport.request('turn.start'),
    new RegExp('连接已断开'),
  )

  await settle()

  first.close()

  await pending

  context.mock.timers.tick(0)

  await TestSocket.instances[1].open()

  await settle()

  assert.deepEqual(
    TestSocket.instances[1].sent.map((item) => item.action),
    ['device.auth'],
  )

  transport.disconnect()

  assert.equal(await transport.resume(), false)

  context.mock.timers.tick(60000)

  assert.equal(TestSocket.instances.length, 2)
})

test('恢复期间切换电脑，旧页面等待的操作不会发给新的电脑', async (context) => {
  setup(context)
  const first = await connectSocket()

  first.autoAuth = false
  const resumed = transport.resume().catch(() => false)
  const pending = assert.rejects(
    transport.request('turn.start'),
    new RegExp('连接已更换'),
  )
  const connected = transport.connect('ws://other-pc:8787', 'other')

  await TestSocket.instances[1].open()

  await connected

  await resumed

  await pending

  assert.deepEqual(
    TestSocket.instances[1].sent.map((item) => item.action),
    ['device.auth'],
  )
})
