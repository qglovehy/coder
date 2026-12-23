import assert from 'node:assert/strict'
import test from 'node:test'
import { installAndroidNativeBridge } from '../src/services/nativeBridge'
import { applicationVisible } from '../src/services/platform'
import { createTurnCompletionNotifier } from '../src/services/turnNotifications'
import type { RemoteConversation, RemoteMessage } from '../src/types/protocol'
import { phoneNotificationResult } from '../src/services/phoneNotifications'

/** 模拟本机通知和持久化，保留真实通知服务的权限和发布逻辑。
 * @param context 当前测试生命周期。
 */
function environment(context: test.TestContext) {
  const descriptors = ['plus', 'uni'].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  const visible = applicationVisible.value
  const stored = new Map<string, string>()
  const state = {
    granted: true,
    defer: false,
    requested: 0,
    posted: [] as string[][],
    response: '{"ok":true}',
    complete: undefined as
      ((result: { granted: string[] }) => void) | undefined,
  }

  context.after(() => {
    installAndroidNativeBridge(undefined)

    applicationVisible.value = visible

    for (const [key, descriptor] of descriptors) {
      if (descriptor) {
        Object.defineProperty(globalThis, key, descriptor)
      } else {
        Reflect.deleteProperty(globalThis, key)
      }
    }
  })

  Object.defineProperty(globalThis, 'uni', {
    configurable: true,
    value: {
      getStorageSync: (key: string) => stored.get(key),
      setStorageSync: (key: string, value: string) => stored.set(key, value),
    },
  })

  Object.defineProperty(globalThis, 'plus', {
    configurable: true,
    value: {
      os: { name: 'Android' },
      android: {
        importClass: () => ({ SDK_INT: 33 }),
        runtimeMainActivity: () => 'activity',
        invoke: () => (state.granted ? 0 : -1),
        requestPermissions: (
          permissions: string[],
          done: (result: { granted: string[] }) => void,
        ) => {
          state.requested++

          state.complete = done

          if (!state.defer) {
            state.granted = true

            done({ granted: permissions })
          }
        },
      },
    },
  })

  const bridge = {
    startRecording: () => '',
    readRecording: () => '{}',
    stopRecording: () => '{}',
    pendingShares: () => '[]',
    acknowledgeShare: () => {},
    postNotification: (...args: string[]) => {
      state.posted.push(args)

      return state.response
    },
  }

  installAndroidNativeBridge(bridge)

  return Object.assign(state, { bridge, stored })
}

/** 创建包含服务端真实字段的实时事件。
 * @param action 事件名称。
 * @param status 本轮任务状态。
 * @param id 本轮任务标识。
 */
function event(
  action = 'turn.completed',
  status = 'completed',
  id = 'turn-1',
): RemoteMessage {
  return {
    version: 1,
    type: 'event',
    action,
    payload: { threadId: 'thread-1', turn: { id, status } },
  }
}

test('正常完成发送带会话名称的系统通知，同轮重复及重新创建处理器后不再提醒', async (context) => {
  const state = environment(context)
  const notifier = createTurnCompletionNotifier()

  await notifier.handle(event(), '测试会话')

  assert.deepEqual(state.posted, [
    [
      'turn:thread-1:turn-1',
      'CodeR · 会话已完成',
      '「测试会话」本轮任务已完成，点击查看结果。',
    ],
  ])

  await notifier.handle(event(), '测试会话')

  await createTurnCompletionNotifier().handle(event(), '测试会话')

  assert.equal(state.posted.length, 1)

  await notifier.handle(event('turn.completed', 'completed', 'turn-2'), '')

  assert.match(state.posted[1][2], new RegExp('未命名会话'))
})

test('历史快照、失败及手动停止不发送；仍保持连接的后台正常完成可发送', async (context) => {
  const state = environment(context)
  const notifier = createTurnCompletionNotifier()

  for (const item of [
    event('thread.read'),
    event('turn.completed', 'failed'),
    event('turn.completed', 'interrupted'),
  ]) {
    await notifier.handle(item, '会话')
  }

  assert.equal(state.posted.length, 0)

  applicationVisible.value = false

  await notifier.handle(event(), '后台会话')

  assert.equal(state.posted.length, 1)
})

test('前台任务开始提前申请一次权限；并发重复完成等待同一授权且只发布一次', async (context) => {
  const state = environment(context)
  const notifier = createTurnCompletionNotifier()

  state.granted = false

  state.defer = true

  applicationVisible.value = false

  await notifier.handle(event('turn.started', 'inProgress'), '会话')

  assert.equal(state.requested, 0)

  applicationVisible.value = true
  const started = notifier.handle(event('turn.started', 'inProgress'), '会话')
  const completed = notifier.handle(event(), '会话')
  const duplicate = notifier.handle(event(), '会话')

  assert.equal(state.requested, 1)

  assert.equal(state.posted.length, 0)

  state.granted = true

  state.complete!({ granted: ['android.permission.POST_NOTIFICATIONS'] })

  await Promise.all([started, completed, duplicate])

  assert.equal(state.posted.length, 1)
})

test('失败不记录为成功，修复渠道后同轮可重试；缺失原生插件明确报错', async (context) => {
  const state = environment(context)
  const notifier = createTurnCompletionNotifier()

  state.response = '{"ok":false,"error":"通知渠道已关闭"}'

  await assert.rejects(
    notifier.handle(event(), '会话'),
    new RegExp('渠道已关闭'),
  )

  assert.equal(state.stored.size, 0)

  assert.match(phoneNotificationResult.value.error, new RegExp('渠道已关闭'))

  state.response = '{"ok":true}'

  await notifier.handle(event(), '会话')

  await notifier.handle(event(), '会话')

  assert.equal(state.posted.length, 2)

  assert.equal(phoneNotificationResult.value.error, '')

  installAndroidNativeBridge(undefined)

  await notifier.handle(event('turn.started'), '会话')

  await assert.rejects(
    notifier.handle(event('turn.completed', 'completed', 'turn-2'), '会话'),
    new RegExp('完整打包'),
  )

  assert.equal(state.requested, 0)

  assert.equal(state.posted.length, 2)

  assert.match(phoneNotificationResult.value.error, new RegExp('完整打包'))
})

test('全局任务状态补齐完成通知，与完整完成事件并发仅发布一次', async (context) => {
  const state = environment(context)
  const notifier = createTurnCompletionNotifier()
  const status: RemoteMessage = {
    version: 1,
    type: 'event',
    action: 'thread.status',
    payload: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      running: true,
      status: 'inProgress',
    },
  }

  await notifier.handle(status, '会话')

  await Promise.all([
    notifier.handle(
      {
        ...status,
        payload: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          running: false,
          status: 'completed',
        },
      },
      '会话',
    ),
    notifier.handle(event(), '会话'),
  ])

  assert.equal(state.posted.length, 1)

  await notifier.handle(
    {
      ...status,
      payload: {
        threadId: 'other',
        turnId: 'history',
        running: false,
        status: 'completed',
      },
    },
    '历史',
  )

  assert.equal(state.posted.length, 1)
})

test('断线恢复仅补发此前观察过的活动任务，历史、失败、中断和更换电脑不补发', async (context) => {
  const state = environment(context)
  const notifier = createTurnCompletionNotifier()
  const thread: RemoteConversation = {
    id: 'thread-1',
    projectId: 'project',
    name: '恢复会话',
    updatedAt: 0,
    turns: [
      { id: 'history', status: 'completed', items: [] },
      { id: 'turn-1', status: 'inProgress', items: [] },
    ],
  }

  await notifier.observe(thread)

  assert.equal(state.posted.length, 0)

  thread.turns[1].status = 'completed'

  await notifier.observe(thread)

  await notifier.handle(event(), thread.name)

  assert.equal(state.posted.length, 1)

  for (const status of ['failed', 'interrupted']) {
    const next = {
      ...thread,
      turns: [{ id: status, status: 'inProgress', items: [] }],
    }

    await notifier.observe(next)

    next.turns[0].status = status

    await notifier.observe(next)
  }

  thread.turns[1] = { id: 'other-device', status: 'inProgress', items: [] }

  await notifier.observe(thread)

  notifier.reset()

  thread.turns[1].status = 'completed'

  await notifier.observe(thread)

  assert.equal(state.posted.length, 1)
})

test('旧版发送前写入的失败记录不会阻止新版发布', async (context) => {
  const state = environment(context)

  state.stored.set(
    'coder-completed-turn-notifications',
    '["turn:thread-1:turn-1"]',
  )

  await createTurnCompletionNotifier().handle(event(), '会话')

  assert.equal(state.posted.length, 1)

  assert.equal(
    JSON.parse(state.stored.get('coder-successful-turn-notifications-v2')!)[0],
    'turn:thread-1:turn-1',
  )
})

test('初次拒绝开始时的授权，不会永远跳过以后任务的权限准备', async (context) => {
  const state = environment(context)
  const notifier = createTurnCompletionNotifier()

  applicationVisible.value = true

  state.granted = false

  state.defer = true
  const first = notifier.handle(event('turn.started', 'inProgress'), '会话')

  state.complete!({ granted: [] })

  await assert.rejects(first, new RegExp('未获得手机通知权限'))

  state.defer = false

  await notifier.handle(event('turn.started', 'inProgress', 'next'), '会话')

  assert.equal(state.requested, 2)
})
