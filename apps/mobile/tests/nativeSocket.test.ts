import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import ts from 'typescript'
import type { transport as Transport } from '../src/services/transport'
import { connectionDiagnosticReport } from '../src/services/connectionDiagnostics'
import { applicationVisible } from '../src/services/platform'

test('APP 持续输出时多次前台恢复不发探测、不重连；真实断线仍恢复且不重发任务', async (context) => {
  context.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: 100000,
  })
  const tasks: NativeTask[] = []
  const uni = {
    connectSocket: () => {
      const task = new NativeTask()

      tasks.push(task)

      return task
    },
  }
  const socketModule = appService('socket', uni)
  const transport = appService('transport', uni, { './socket': socketModule })
    .transport as typeof Transport

  context.after(() => transport.disconnect())
  const opening = transport.connect('ws://pc:8787', 'fixture')

  tasks[0].open?.()

  await opening

  await transport.request('turn.start', { text: 'run once' })

  tasks[0].silent = true

  for (let index = 0; index < 8; index++) {
    tasks[0].message?.({
      data: JSON.stringify({
        version: 1,
        type: 'event',
        action: 'turn.delta',
        payload: { threadId: 'thread', delta: '正文' },
      }),
    })
    const before = tasks[0].sent.length
    const resumed = transport.resume()

    void resumed.catch(() => {})

    assert.equal(
      tasks[0].sent.length,
      before,
      '正在收取输出时不能再用探测超时判断断线',
    )

    assert.equal(await resumed, true)

    context.mock.timers.tick(4000)

    await new Promise<void>((resolve) => setImmediate(resolve))
  }

  assert.equal(tasks.length, 1)

  assert.equal(tasks[0].closeCount, 0)

  tasks[0].closed?.({ code: 1006, reason: 'network lost' })

  context.mock.timers.tick(0)

  assert.equal(tasks.length, 2)

  tasks[1].open?.()

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(transport.status.value, 'connected')

  assert.equal(
    tasks[1].sent.some((data) => JSON.parse(data).action === 'turn.start'),
    false,
  )
})

test('APP 探测期间进入后台或计时器被长时间挂起，不用过期探测关闭现有连接', async (context) => {
  context.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: 100000,
  })
  const task = new NativeTask()
  const uni = { connectSocket: () => task }
  const socketModule = appService('socket', uni)
  const transport = appService('transport', uni, { './socket': socketModule })
    .transport as typeof Transport
  const previousVisibility = applicationVisible.value

  context.after(() => {
    transport.disconnect()

    applicationVisible.value = previousVisibility
  })
  const opening = transport.connect('ws://pc:8787', 'fixture')

  task.open?.()

  await opening

  task.silent = true
  const resumed = transport.resume()

  applicationVisible.value = false

  context.mock.timers.tick(5000)

  assert.equal(await resumed, false)

  assert.equal(task.closeCount, 0)

  applicationVisible.value = true
  const delayed = transport.resume()

  task.silent = false

  context.mock.timers.tick(20000)

  assert.equal(await delayed, true)

  assert.equal(task.closeCount, 0)

  assert.ok(connectionDiagnosticReport().includes('connection.probe_deferred'))
})

/** 用真实 APP 条件编译加载模块，避免测试误走浏览器 WebSocket 分支。
 * @param name 服务模块文件名。
 * @param uni 原生 SocketTask 测试边界。
 * @param mocks 需复用的已编译服务模块。
 */
function appService(
  name: string,
  uni: unknown,
  mocks: Record<string, unknown> = {},
) {
  const path = new URL('../src/services/' + name + '.ts', import.meta.url)
  const require = createRequire(path)
  const {
    initPreContext,
    preJs,
  } = require('@dcloudio/uni-cli-shared/dist/preprocess')

  initPreContext('app')
  const source = ts.transpileModule(
    preJs(readFileSync(path, 'utf8'), path.pathname),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText
  const result = { exports: {} as Record<string, unknown> }

  new Script(source).runInNewContext({
    module: result,
    exports: result.exports,
    require: (id: string) => mocks[id] ?? require(id),
    uni,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    console,
  })

  return result.exports
}

class NativeTask {
  open?: () => void
  message?: (event: { data: unknown }) => void
  error?: (event: { errMsg: string }) => void
  closed?: (event: { code: number; reason: string }) => void
  sent: string[] = []
  closeCount = 0
  failSend = false
  silent = false

  /** 注册原生打开回调。
   * @param callback 原生事件处理器。
   */
  onOpen(callback: NonNullable<NativeTask['open']>) {
    this.open = callback
  }

  /** 注册原生消息回调。
   * @param callback 原生事件处理器。
   */
  onMessage(callback: NonNullable<NativeTask['message']>) {
    this.message = callback
  }

  /** 注册原生错误回调。
   * @param callback 原生事件处理器。
   */
  onError(callback: NonNullable<NativeTask['error']>) {
    this.error = callback
  }

  /** 注册原生关闭回调。
   * @param callback 原生事件处理器。
   */
  onClose(callback: NonNullable<NativeTask['closed']>) {
    this.closed = callback
  }

  /** 模拟原生发送成功、原生失败以及服务端业务响应。
   * @param options SocketTask.send 参数。
   */
  send(options: { data: string; fail: (error: { errMsg: string }) => void }) {
    this.sent.push(options.data)

    if (this.failSend) {
      options.fail({
        errMsg: 'sendSocketMessage:fail WebSocket is not connected',
      })

      return
    }

    if (this.silent) {
      return
    }
    const request = JSON.parse(options.data)

    this.message?.({
      data: JSON.stringify({
        version: 1,
        type: 'response',
        requestId: request.requestId,
        action: request.action,
        payload:
          request.action === 'device.auth'
            ? { transportPing: true }
            : { ready: true },
      }),
    })
  }

  /** 模拟原生关闭通知，观察重复关闭是否被抑制。 */
  close() {
    this.closeCount++

    this.closed?.({ code: 1000, reason: 'native close' })
  }
}

test('APP 原生 SocketTask 完成认证和轻量读取，保留原生发送失败并自动重连', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const tasks: NativeTask[] = []
  const uni = {
    connectSocket: () => {
      const task = new NativeTask()

      tasks.push(task)

      return task
    },
  }
  const socketModule = appService('socket', uni)
  const transport = appService('transport', uni, { './socket': socketModule })
    .transport as typeof Transport

  context.after(() => transport.disconnect())
  const opening = transport.connect('ws://pc:8787', 'native-private-token')

  tasks[0].open?.()

  await opening

  assert.equal(transport.status.value, 'connected')

  for (const action of ['project.list', 'model.list', 'usage.read']) {
    assert.equal(
      (await transport.request<{ ready: boolean }>(action)).ready,
      true,
    )
  }

  tasks[0].failSend = true

  await assert.rejects(
    transport.request('turn.start'),
    new RegExp('连接已断开'),
  )

  assert.equal(tasks[0].closeCount, 1)

  assert.equal(transport.status.value, 'reconnecting')
  const report = JSON.parse(connectionDiagnosticReport())

  assert.ok(
    report.events.some(
      (event: { event: string }) => event.event === 'native.send.fail',
    ),
  )

  assert.ok(
    report.events.some(
      (event: { event: string; details: { code?: number } }) =>
        event.event === 'native.close' && event.details.code === 1000,
    ),
  )

  assert.equal(JSON.stringify(report).includes('native-private-token'), false)

  context.mock.timers.tick(0)

  assert.equal(tasks.length, 2)

  tasks[1].open?.()

  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(transport.status.value, 'connected')
})

test('APP 请求无响应记录具体动作和耗时，非文本回包不会悄悄丢失诊断', async (context) => {
  context.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: 100000,
  })
  const task = new NativeTask()
  const uni = { connectSocket: () => task }
  const socketModule = appService('socket', uni)
  const transport = appService('transport', uni, { './socket': socketModule })
    .transport as typeof Transport

  context.after(() => transport.disconnect())
  const opening = transport.connect('ws://pc:8787', 'fixture')

  task.open?.()

  await opening

  task.silent = true
  const pending = assert.rejects(
    transport.request('project.list'),
    new RegExp('请求超时'),
  )

  await new Promise<void>((resolve) => setImmediate(resolve))

  task.message?.({ data: new ArrayBuffer(4) })

  context.mock.timers.tick(35000)

  await pending
  const report = JSON.parse(connectionDiagnosticReport())

  assert.ok(
    report.events.some(
      (event: { event: string }) =>
        event.event === 'native.message.unsupported',
    ),
  )

  assert.ok(
    report.events.some(
      (event: {
        event: string
        details: { action?: string; durationMs?: number }
      }) =>
        event.event === 'request.timeout' &&
        event.details.action === 'project.list' &&
        event.details.durationMs === 35000,
    ),
  )
})

test('APP 原生连接创建失败仍能记录实际原因，关闭连接只调用原生层一次', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const task = new NativeTask()
  const uni = {
    connectSocket: (options: { fail: (error: { errMsg: string }) => void }) => {
      options.fail({ errMsg: 'connectSocket:fail native plugin unavailable' })

      return task
    },
  }
  const socketModule = appService('socket', uni)
  const transport = appService('transport', uni, { './socket': socketModule })
    .transport as typeof Transport

  context.after(() => transport.disconnect())
  const failure = assert.rejects(
    transport.connect('ws://pc:8787', 'fixture'),
    new RegExp('无法连接'),
  )

  context.mock.timers.tick(0)

  await failure

  assert.equal(task.closeCount, 1)

  transport.disconnect()

  assert.equal(task.closeCount, 1)
  const report = JSON.parse(connectionDiagnosticReport())

  assert.ok(
    report.events.some(
      (event: { event: string; details: { reason?: string } }) =>
        event.event === 'native.connect.fail' &&
        event.details.reason?.includes('native plugin unavailable'),
    ),
  )
})
