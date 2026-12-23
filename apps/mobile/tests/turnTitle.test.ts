import assert from 'node:assert/strict'
import test from 'node:test'
import { createTurnCompletionNotifier } from '../src/services/turnNotifications'
import { createTurnTitleNotifier } from '../src/services/turnTitle'
import type { RemoteConversation, RemoteMessage } from '../src/types/protocol'

/** 模拟浏览器标签及前后台事件，并在测试结束后释放监听。
 * @param context 当前测试生命周期。
 */
function browser(context: test.TestContext) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const page = Object.assign(new EventTarget(), {
    title: 'CodeR',
    visibilityState: 'visible',
    defaultView: new EventTarget(),
  })

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: page,
  })
  const title = createTurnTitleNotifier()
  const notifier = createTurnCompletionNotifier(title.notify)

  context.after(() => {
    title.dispose()

    if (descriptor) {
      Object.defineProperty(globalThis, 'document', descriptor)
    } else {
      Reflect.deleteProperty(globalThis, 'document')
    }
  })

  return { page, title, notifier }
}

/** 创建全局会话状态，覆盖非当前会话的完成路径。
 * @param threadId 会话标识。
 * @param status 当前任务状态。
 */
function statusEvent(threadId: string, status: string): RemoteMessage {
  return {
    version: 1,
    type: 'event',
    action: 'thread.status',
    payload: {
      threadId,
      turnId: 'turn-1',
      running: status === 'inProgress',
      status,
    },
  }
}

/** 创建当前订阅会话的完整任务事件。
 * @param status 当前任务状态。
 * @param threadId 会话标识。
 */
function completionEvent(
  status = 'completed',
  threadId = 'current-thread',
): RemoteMessage {
  return {
    version: 1,
    type: 'event',
    action: 'turn.completed',
    payload: { threadId, turn: { id: 'turn-1', status } },
  }
}

test('后台任意会话正常完成都更新标签，重复全局和完整事件不重复提示', async (context) => {
  const { page, notifier } = browser(context)

  page.visibilityState = 'hidden'

  await notifier.handle(statusEvent('other-thread', 'inProgress'), '其他会话')

  assert.equal(page.title, 'CodeR')

  await notifier.handle(statusEvent('other-thread', 'completed'), '其他会话')

  assert.equal(page.title, '【会话已完成】其他会话 - CodeR')

  page.visibilityState = 'visible'

  page.dispatchEvent(new Event('visibilitychange'))

  assert.equal(page.title, 'CodeR')

  await notifier.handle(statusEvent('other-thread', 'completed'), '其他会话')

  await notifier.handle(
    completionEvent('completed', 'other-thread'),
    '其他会话',
  )

  assert.equal(page.title, 'CodeR')

  await notifier.handle(statusEvent('another-thread', 'inProgress'), '另一会话')

  await notifier.handle(statusEvent('another-thread', 'completed'), '另一会话')

  assert.equal(page.title, '【会话已完成】另一会话 - CodeR')
})

test('前台完成也提示，返回焦点恢复标题；空名称有兜底', async (context) => {
  const { page, notifier } = browser(context)

  await notifier.handle(completionEvent(), '  当前会话  ')

  assert.equal(page.title, '【会话已完成】当前会话 - CodeR')

  page.visibilityState = 'hidden'

  page.dispatchEvent(new Event('visibilitychange'))

  assert.equal(page.title, '【会话已完成】当前会话 - CodeR')

  page.defaultView.dispatchEvent(new Event('focus'))

  assert.equal(page.title, 'CodeR')

  await notifier.handle(completionEvent('completed', 'unnamed'), ' ')

  assert.equal(page.title, '【会话已完成】未命名会话 - CodeR')
})

test('失败、停止、无效事件及未观察过的历史完成状态不显示成功提示', async (context) => {
  const { page, notifier } = browser(context)

  for (const status of ['failed', 'interrupted']) {
    await notifier.handle(statusEvent(status, 'inProgress'), '不成功会话')

    await notifier.handle(statusEvent(status, status), '不成功会话')

    await notifier.handle(completionEvent(status), '不成功会话')
  }

  await notifier.handle(statusEvent('history', 'completed'), '历史会话')

  await notifier.handle({ ...completionEvent(), payload: null }, '无效会话')

  await notifier.observe({
    id: 'history',
    projectId: 'project',
    name: '历史会话',
    updatedAt: 0,
    turns: [{ id: 'turn-1', status: 'completed', items: [] }],
  })

  assert.equal(page.title, 'CodeR')
})

test('恢复已观察过的活动任务会提示，切换电脑清除提示和观察记录', async (context) => {
  const { page, title, notifier } = browser(context)
  const thread: RemoteConversation = {
    id: 'recovering',
    projectId: 'project',
    name: '恢复会话',
    updatedAt: 0,
    turns: [{ id: 'turn-1', status: 'inProgress', items: [] }],
  }

  await notifier.observe(thread)

  thread.turns[0].status = 'completed'

  await notifier.observe(thread)

  assert.equal(page.title, '【会话已完成】恢复会话 - CodeR')

  await notifier.handle(statusEvent('old-device', 'inProgress'), '旧电脑会话')

  notifier.reset()

  title.reset()

  await notifier.handle(statusEvent('old-device', 'completed'), '旧电脑会话')

  assert.equal(page.title, 'CodeR')
})

test('释放监听恢复原始标题，且不覆盖其他功能写入的标题', (context) => {
  const { page, title } = browser(context)

  title.notify('first', '完成会话')

  title.dispose()

  assert.equal(page.title, 'CodeR')

  title.notify('after-dispose', '不再提示')

  assert.equal(page.title, 'CodeR')

  const another = createTurnTitleNotifier()

  another.notify('second', '完成会话')

  page.title = '其他页面标题'

  another.dispose()

  page.defaultView.dispatchEvent(new Event('focus'))

  page.dispatchEvent(new Event('visibilitychange'))

  assert.equal(page.title, '其他页面标题')
})

test('没有浏览器 document 时完成事件仍可安全处理', async () => {
  const title = createTurnTitleNotifier()
  const notifier = createTurnCompletionNotifier(title.notify)

  await notifier.handle(completionEvent(), '会话')

  title.reset()

  title.dispose()
})
